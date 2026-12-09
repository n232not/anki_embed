import type { AnkiClient } from '../anki-client';
import { extractAnswerHtml } from '../card-html';
import { advanceCardState, replayReviews, syncLocalProgress } from './engine';
import { intervalDays, next, type FsrsState } from './fsrs';
import type { DeckFile, OfflineQuizStore, StoredCard } from './store';

export interface QuizCard {
	id: string;
	cardId?: number;
	question: string;
	answer: string;
	source: string;
	tags: string[];
	flagged: boolean;
	due?: number;
}

export interface QuizSyncResult {
	pushed: number;
	conflict: number;
	missing: number;
}

export interface QuizSource {
	readonly kind: 'anki-live' | 'anki-offline' | 'notes' | 'markdown';
	readonly title: string;
	/** vault = markdown is the card source; cached = JSON snapshot; live = AnkiConnect only. */
	readonly capability: 'vault' | 'cached' | 'live';
	load(dueOnly: boolean): Promise<QuizCard[]>;
	rate(card: QuizCard, ease: 1 | 2 | 3 | 4): Promise<void>;
	flag(card: QuizCard, on: boolean): Promise<void>;
	sync?(): Promise<QuizSyncResult>;
}

export const stripCardHtml = (html: string): string =>
	(html || '')
		.replace(/<style[\s\S]*?<\/style>/gi, '')
		.replace(/<script[\s\S]*?<\/script>/gi, '')
		.replace(/\[sound:([^\]]+)\]/gi, '🔊 <i>$1</i>');

const answerOf = (html: string): string => stripCardHtml(extractAnswerHtml(html || ''));

export class LiveDeckSource implements QuizSource {
	readonly kind = 'anki-live' as const;
	readonly capability = 'live' as const;
	private states = new Map<string, FsrsState>();

	constructor(
		private readonly client: AnkiClient,
		readonly title: string,
		private readonly limit = 500,
		private readonly store?: OfflineQuizStore
	) {}

	async load(dueOnly: boolean): Promise<QuizCard[]> {
		// is:due alone skips new cards, which is most of a freshly cached deck.
		const query = `deck:"${this.title}"${dueOnly ? ' (is:due or is:new)' : ''}`;
		const ids = (await this.client.findCards(query)).slice(0, this.limit);
		if (!ids.length) return [];
		const out: QuizCard[] = [];
		for (let i = 0; i < ids.length; i += 500) {
			const infos = await this.client.getCardsInfo(ids.slice(i, i + 500));
			for (const info of infos) {
				out.push({
					id: String(info.cardId),
					cardId: info.cardId,
					question: stripCardHtml(info.question),
					answer: answerOf(info.answer),
					source: info.deckName || this.title,
					tags: info.tags ?? [],
					flagged: (info.flags ?? 0) > 0,
				});
			}
		}
		return out;
	}

	async rate(card: QuizCard, ease: 1 | 2 | 3 | 4): Promise<void> {
		if (card.cardId === undefined) throw new Error('card has no id');
		try {
			await this.client.answerCard(card.cardId, ease);
			return;
		} catch (e) {
			const msg = String((e as Error)?.message ?? e);
			// Anki refuses to grade a card that is not at the top of its learning queue. Answering
			// out of order is the widget's whole point, so fall back to a due date + local record.
			if (!/not at top of queue|Invalid input/i.test(msg)) {
				throw new Error('Anki is not reachable. Cache this deck to review it offline.');
			}
		}
		const now = Date.now();
		const st = next(this.states.get(card.id) ?? null, ease, now);
		this.states.set(card.id, st);
		await this.client.setDueDate([card.cardId], ease === 1 ? 0 : intervalDays(st.s));
		await this.store?.appendReview({ i: card.id, t: now, r: ease });
	}

	async flag(card: QuizCard, on: boolean): Promise<void> {
		if (card.cardId === undefined) throw new Error('card has no id');
		await this.client.setSpecificValueOfCard(card.cardId, ['flags'], [on ? 1 : 0], false);
	}
}

export class OfflineDeckSource implements QuizSource {
	readonly kind = 'anki-offline' as const;
	readonly capability = 'cached' as const;
	readonly title: string;
	private file: DeckFile | null = null;
	private states = new Map<string, FsrsState>();
	private due = new Map<string, number>();

	constructor(
		private readonly store: OfflineQuizStore,
		private readonly client: AnkiClient | null,
		deck: string
	) {
		this.title = deck;
	}

	async load(dueOnly: boolean): Promise<QuizCard[]> {
		const file = await this.store.loadDeck(this.title);
		this.file = file;
		if (!file) throw new Error(`Deck "${this.title}" is not cached for offline review`);
		const reviews = (await this.store.readReviews()).filter((r) => {
			const n = Number(r.i);
			return Number.isFinite(n) && file.cards.some((c) => c.cardId === n);
		});
		this.states = replayReviews(reviews);
		this.due = new Map();
		const now = Date.now();
		const cards: QuizCard[] = [];
		for (const card of file.cards) {
			const id = String(card.cardId);
			const st = this.states.get(id);
			const dueAt = st ? st.due : 0;
			this.due.set(id, dueAt);
			if (dueOnly && dueAt > now) continue;
			cards.push(this.toQuizCard(card, file.flags.includes(id)));
		}
		return cards;
	}

	private toQuizCard(card: StoredCard, flagged: boolean): QuizCard {
		return {
			id: String(card.cardId),
			cardId: card.cardId,
			question: stripCardHtml(card.question),
			answer: answerOf(card.answer),
			source: card.deckName || this.title,
			tags: card.tags ?? [],
			flagged,
			due: this.due.get(String(card.cardId)),
		};
	}

	async rate(card: QuizCard, ease: 1 | 2 | 3 | 4): Promise<void> {
		const now = Date.now();
		await this.store.appendReview({ i: card.id, t: now, r: ease });
		const st = advanceCardState(this.states, card.id, ease, now);
		this.due.set(card.id, st.due);
	}

	async flag(card: QuizCard, on: boolean): Promise<void> {
		if (!this.file) return;
		const set = new Set(this.file.flags);
		if (on) set.add(card.id);
		else set.delete(card.id);
		this.file.flags = [...set];
		await this.store.saveDeckFile(this.file);
	}

	async sync(): Promise<QuizSyncResult> {
		if (!this.client) throw new Error('AnkiConnect is not available');
		const file = this.file ?? (await this.store.loadDeck(this.title));
		if (!file) throw new Error(`Deck "${this.title}" is not cached`);
		const local: Array<{ id: string; st: FsrsState }> = [];
		for (const card of file.cards) {
			const st = this.states.get(String(card.cardId));
			if (st) local.push({ id: String(card.cardId), st });
		}
		const res = await syncLocalProgress(
			this.client,
			local,
			file.cards.map((c) => c.cardId),
			file.progress
		);
		await this.store.saveDeckFile(file);
		return res;
	}
}

/** Remaining interval in days, for the due chip label. */
export const dueInDays = (st: FsrsState | undefined): number => (st ? intervalDays(st.s) : 0);
