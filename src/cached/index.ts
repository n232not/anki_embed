import type { App, DataAdapter } from 'obsidian';
import type { AnkiClient } from '../anki-client';
import {
	MarkdownDeckSource,
	listVaultDecks,
	scanVaultCards,
	type MarkdownDeckConfig,
} from './markdown';
import { OfflineDeckSource, type QuizSource, type QuizSyncResult } from './source';
import { OfflineQuizStore, toStoredCard } from './store';

export { MarkdownDeckSource, listVaultDecks, type MarkdownDeckConfig } from './markdown';
export { OfflineDeckSource, type QuizCard, type QuizSource, type QuizSyncResult } from './source';
export { OfflineQuizStore, toStoredCard } from './store';

export function createCacheStore(adapter: DataAdapter, deviceId: string): OfflineQuizStore {
	return new OfflineQuizStore(adapter, deviceId || 'anki');
}

export function isVaultDeck(deck: string, vault: string[]): boolean {
	return !!deck && (vault.includes(deck) || vault.some((v) => v.startsWith(deck + '::')));
}

function withParentDecks(decks: string[]): string[] {
	const set = new Set<string>();
	for (const d of decks) {
		const parts = d.split('::').filter(Boolean);
		for (let i = 1; i <= parts.length; i++) {
			set.add(parts.slice(0, i).join('::'));
		}
	}
	return [...set].sort((a, b) => a.localeCompare(b));
}

export async function listCachedDecks(
	app: App,
	store: OfflineQuizStore,
	cfg: MarkdownDeckConfig
): Promise<{ all: string[]; vault: string[]; json: string[] }> {
	const vault = await listVaultDecks(app, cfg).catch(() => []);
	const json = (await store.listDecks()).map((d) => d.deck);
	const all = withParentDecks([...vault, ...json]);
	return { all, vault, json };
}

export async function cacheDeck(
	app: App,
	client: AnkiClient,
	store: OfflineQuizStore,
	cfg: MarkdownDeckConfig,
	deck: string,
	limit = 2000
): Promise<{ count: number; isMarkdown: boolean }> {
	const vault = await listVaultDecks(app, cfg).catch(() => []);
	if (isVaultDeck(deck, vault)) {
		const count = (await scanVaultCards(app, cfg, deck, new Map())).length;
		return { count, isMarkdown: true };
	}
	const ids = (await client.findCards(`deck:"${deck}"`)).slice(0, limit);
	const infos = [];
	for (let i = 0; i < ids.length; i += 500) {
		infos.push(...(await client.getCardsInfo(ids.slice(i, i + 500))));
	}
	await store.saveDeck(
		deck,
		infos.map((info) => toStoredCard(info))
	);
	return { count: infos.length, isMarkdown: false };
}

export async function getCachedDeckSource(
	app: App,
	client: AnkiClient,
	store: OfflineQuizStore,
	cfg: MarkdownDeckConfig,
	deck: string,
	deviceId: string,
	online = false
): Promise<QuizSource> {
	const vault = await listVaultDecks(app, cfg).catch(() => []);
	const prefix = (cfg.deckPrefix || '').trim();
	const markdownBacked = isVaultDeck(deck, vault) || (!!prefix && (deck === prefix || deck.startsWith(prefix + '::')));
	if (markdownBacked) {
		return new MarkdownDeckSource(app, client, cfg, deck, deviceId || 'anki', online);
	}
	return new OfflineDeckSource(store, client, deck);
}

export async function syncCachedDeck(
	app: App,
	client: AnkiClient,
	store: OfflineQuizStore,
	cfg: MarkdownDeckConfig,
	deck: string,
	deviceId: string
): Promise<QuizSyncResult> {
	const src = await getCachedDeckSource(app, client, store, cfg, deck, deviceId, true);
	await src.load(false);
	if (!src.sync) return { pushed: 0, conflict: 0, missing: 0 };
	return await src.sync();
}

export async function clearCachedDecks(store: OfflineQuizStore): Promise<void> {
	await store.clear();
}
