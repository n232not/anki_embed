import { App, Modal, Notice } from 'obsidian';
import type { AnkiClient } from './anki-client';
import type { AnkiCardInfo } from './types';

const RECENT_SUSPENDED_KEY = 'anki-embed-recent-suspended';
const MAX_LOCAL_HISTORY = 15;
const DISPLAY_LIMIT = 10;

interface LocalSuspendedEntry {
	cardId: number;
	at: number; // unix seconds
}

function readLocalSuspended(): LocalSuspendedEntry[] {
	try {
		const raw = localStorage.getItem(RECENT_SUSPENDED_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter((e): e is LocalSuspendedEntry =>
				typeof e === 'object' && e !== null && typeof (e as LocalSuspendedEntry).cardId === 'number'
			)
			.slice(0, MAX_LOCAL_HISTORY);
	} catch {
		return [];
	}
}

export function recordRecentlySuspendedCard(cardId: number): void {
	if (!cardId || typeof localStorage === 'undefined') return;
	const now = Math.floor(Date.now() / 1000);
	const prev = readLocalSuspended().filter((e) => e.cardId !== cardId);
	const next: LocalSuspendedEntry[] = [{ cardId, at: now }, ...prev].slice(0, MAX_LOCAL_HISTORY);
	try {
		localStorage.setItem(RECENT_SUSPENDED_KEY, JSON.stringify(next));
	} catch {
		// ignore storage quota errors
	}
}

function cleanCardPreview(html: string): string {
	let text = html || '';
	text = text.replace(/<style[\s\S]*?<\/style>/gi, ' ');
	text = text.replace(/<script[\s\S]*?<\/script>/gi, ' ');
	text = text.replace(/<[^>]+>/g, ' ');
	text = text.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
	text = text.replace(/\/\/\s*#{3,}[\s\S]*$/g, ''); // strip AnKing inline JS config comments
	text = text.replace(/\s+/g, ' ').trim();
	return text.length > 160 ? `${text.slice(0, 157)}…` : (text || '(empty card)');
}

function formatModTime(sec: number): string {
	if (!sec) return 'unknown time';
	const d = new Date(sec * 1000);
	const now = new Date();
	const sameDay =
		d.getFullYear() === now.getFullYear() &&
		d.getMonth() === now.getMonth() &&
		d.getDate() === now.getDate();
	if (sameDay) {
		return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
	}
	return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export class RecentlySuspendedModal extends Modal {
	private client: AnkiClient;
	private onUnsuspended?: (cardId: number) => void;
	private listEl!: HTMLElement;
	private statusEl!: HTMLElement;

	constructor(app: App, client: AnkiClient, onUnsuspended?: (cardId: number) => void) {
		super(app);
		this.client = client;
		this.onUnsuspended = onUnsuspended;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('anki-suspended-modal');

		contentEl.createEl('h3', { text: 'Recently suspended cards', cls: 'anki-suspended-title' });
		this.statusEl = contentEl.createDiv({ cls: 'anki-suspended-status', text: 'Loading suspended cards…' });
		this.listEl = contentEl.createDiv({ cls: 'anki-suspended-list' });

		const footer = contentEl.createDiv({ cls: 'anki-suspended-footer' });
		const refreshBtn = footer.createEl('button', { text: 'Refresh', cls: 'anki-suspended-btn' });
		refreshBtn.onclick = () => { void this.loadCards(); };
		const closeBtn = footer.createEl('button', { text: 'Close', cls: 'anki-suspended-btn' });
		closeBtn.onclick = () => this.close();

		void this.loadCards();
	}

	private async loadCards(): Promise<void> {
		this.listEl.empty();
		this.statusEl.setText('Loading suspended cards…');

		try {
			const modMap = new Map<number, number>();
			// 1. Seed from local history (cards suspended inside Anki Embed)
			const local = readLocalSuspended();
			if (local.length > 0) {
				try {
					const flags = await this.client.areSuspended(local.map((e) => e.cardId));
					local.forEach((e, i) => {
						if (flags[i]) modMap.set(e.cardId, e.at);
					});
				} catch {
					local.forEach((e) => modMap.set(e.cardId, e.at));
				}
			}

			// 2. Also query AnkiConnect for recently modified suspended cards (catches Anki desktop suspensions too)
			try {
				const allIds = await this.client.findCards('is:suspended');
				if (allIds.length > 0) {
					const mods = await this.client.cardsModTime(allIds);
					mods.sort((a, b) => (b.mod || 0) - (a.mod || 0));
					for (const item of mods.slice(0, DISPLAY_LIMIT * 2)) {
						const prev = modMap.get(item.cardId) ?? 0;
						if ((item.mod || 0) > prev) modMap.set(item.cardId, item.mod || 0);
					}
				}
			} catch {
				// cardsModTime may be unavailable on older AnkiConnect; fall back to local history only
			}

			const ordered = Array.from(modMap.entries())
				.sort((a, b) => b[1] - a[1])
				.slice(0, DISPLAY_LIMIT);

			if (ordered.length === 0) {
				this.statusEl.setText('No recently suspended cards found.');
				return;
			}

			const infos = await this.client.getCardsInfo(ordered.map(([id]) => id));
			const infoById = new Map<number, AnkiCardInfo>(infos.map((c) => [c.cardId, c]));

			this.statusEl.setText(`Showing last ${ordered.length} suspended card${ordered.length === 1 ? '' : 's'}.`);

			for (const [cardId, modSec] of ordered) {
				const info = infoById.get(cardId);
				if (!info) continue;
				const row = this.listEl.createDiv({ cls: 'anki-suspended-row' });
				const main = row.createDiv({ cls: 'anki-suspended-main' });
				main.createDiv({ cls: 'anki-suspended-q', text: cleanCardPreview(info.question) });
				main.createDiv({
					cls: 'anki-suspended-meta',
					text: `${info.deckName || 'Deck'} · ${formatModTime(modSec)} · #${cardId}`,
				});

				const btn = row.createEl('button', { text: 'Unsuspend', cls: 'anki-suspended-btn mod-cta' });
				btn.onclick = () => {
					void (async () => {
						btn.disabled = true;
						btn.setText('…');
						try {
							await this.client.unsuspendCards([cardId]);
							row.addClass('is-unsuspended');
							btn.removeClass('mod-cta');
							btn.setText('Unsuspended');
							new Notice(`Unsuspended card ${cardId}`);
							this.onUnsuspended?.(cardId);
						} catch (err: unknown) {
							btn.disabled = false;
							btn.setText('Unsuspend');
							const msg = err instanceof Error ? err.message : String(err);
							new Notice(`Failed to unsuspend card: ${msg}`);
						}
					})();
				};
			}
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err);
			this.statusEl.setText(`Could not load suspended cards: ${msg}`);
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
