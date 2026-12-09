import type { DataAdapter } from 'obsidian';
import type { AnkiCardInfo } from '../types';

export const QUIZ_DIR = '_data/anki-quiz';

export interface ReviewEntry {
	i: string;
	t: number;
	r: number;
}

export interface StoredCard {
	cardId: number;
	noteId: number;
	question: string;
	answer: string;
	deckName: string;
	modelName: string;
	tags: string[];
	due?: number;
	type?: number;
	queue?: number;
	interval?: number;
	reps?: number;
	lapses?: number;
	dueNow?: boolean;
	css?: string;
	fields?: Record<string, { value: string }>;
}

export interface DeckFile {
	v: 1;
	deck: string;
	fetchedAt: number;
	cards: StoredCard[];
	progress: Record<string, { reps: number; logT: number }>;
	flags: string[];
}

export interface DeckMeta {
	deck: string;
	fetchedAt: number;
	count: number;
	file: string;
}

const fnv = (s: string): number => {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h >>> 0;
};

const slug = (deck: string): string => {
	const base = deck
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 60);
	return `${base || 'deck'}-${fnv(deck).toString(36)}`;
};

export function toStoredCard(card: AnkiCardInfo, dueNow?: boolean): StoredCard {
	return {
		cardId: card.cardId,
		noteId: card.note ?? 0,
		question: card.question ?? '',
		answer: card.answer ?? '',
		deckName: card.deckName ?? '',
		modelName: card.modelName ?? '',
		tags: card.tags ?? [],
		due: card.due,
		type: card.type,
		queue: card.queue,
		interval: card.interval,
		reps: card.reps ?? card.reviews ?? 0,
		lapses: card.lapses ?? 0,
		dueNow,
		css: card.css,
		fields: card.fields,
	};
}

/** File-backed offline deck cache + per-device review log. The cache is disposable; the log is not. */
export class OfflineQuizStore {
	constructor(
		private readonly adapter: DataAdapter,
		private readonly device: string
	) {}

	private fileFor(deck: string): string {
		return `${QUIZ_DIR}/decks/${slug(deck)}.json`;
	}
	private get reviewFile(): string {
		return `${QUIZ_DIR}/reviews-${this.device}.jsonl`;
	}

	async ensureDir(): Promise<void> {
		for (const dir of [QUIZ_DIR, `${QUIZ_DIR}/decks`]) {
			try {
				await this.adapter.mkdir(dir);
			} catch {
				/* exists */
			}
		}
	}

	async saveDeck(deck: string, cards: StoredCard[]): Promise<DeckFile> {
		await this.ensureDir();
		const previous = await this.loadDeck(deck).catch(() => null);
		const file: DeckFile = {
			v: 1,
			deck,
			fetchedAt: Date.now(),
			cards,
			progress: previous?.progress ?? {},
			flags: previous?.flags ?? [],
		};
		await this.adapter.write(this.fileFor(deck), JSON.stringify(file));
		return file;
	}

	async loadDeck(deck: string): Promise<DeckFile | null> {
		const path = this.fileFor(deck);
		if (!(await this.adapter.exists(path))) return null;
		const raw = await this.adapter.read(path);
		const parsed = JSON.parse(raw) as DeckFile;
		if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.cards)) return null;
		return parsed;
	}

	async saveDeckFile(file: DeckFile): Promise<void> {
		await this.ensureDir();
		await this.adapter.write(this.fileFor(file.deck), JSON.stringify(file));
	}

	async listDecks(): Promise<DeckMeta[]> {
		const dir = `${QUIZ_DIR}/decks`;
		if (!(await this.adapter.exists(dir))) return [];
		const listing = await this.adapter.list(dir);
		const out: DeckMeta[] = [];
		for (const path of listing.files) {
			if (!path.endsWith('.json')) continue;
			try {
				const parsed = JSON.parse(await this.adapter.read(path)) as DeckFile;
				if (parsed && parsed.v === 1) {
					out.push({ deck: parsed.deck, fetchedAt: parsed.fetchedAt, count: parsed.cards.length, file: path });
				}
			} catch {
				/* skip a torn file */
			}
		}
		return out.sort((a, b) => a.deck.localeCompare(b.deck));
	}

	async removeDeck(deck: string): Promise<void> {
		const path = this.fileFor(deck);
		if (await this.adapter.exists(path)) await this.adapter.remove(path);
	}

	async clear(): Promise<void> {
		const dir = `${QUIZ_DIR}/decks`;
		if (!(await this.adapter.exists(dir))) return;
		const listing = await this.adapter.list(dir);
		for (const path of listing.files) {
			try {
				await this.adapter.remove(path);
			} catch {
				/* best effort */
			}
		}
	}

	async appendReview(entry: ReviewEntry): Promise<void> {
		await this.ensureDir();
		let text = '';
		try {
			if (await this.adapter.exists(this.reviewFile)) text = await this.adapter.read(this.reviewFile);
		} catch {
			text = '';
		}
		if (text && !text.endsWith('\n')) text += '\n';
		await this.adapter.write(this.reviewFile, text + JSON.stringify(entry) + '\n');
	}

	async readReviews(): Promise<ReviewEntry[]> {
		const out: ReviewEntry[] = [];
		if (!(await this.adapter.exists(QUIZ_DIR))) return out;
		const listing = await this.adapter.list(QUIZ_DIR);
		for (const path of listing.files) {
			if (!/reviews-[^/]+\.jsonl$/.test(path)) continue;
			let text = '';
			try {
				text = await this.adapter.read(path);
			} catch {
				continue;
			}
			for (const line of text.split('\n')) {
				if (!line.trim()) continue;
				try {
					const entry = JSON.parse(line) as ReviewEntry;
					if (entry && entry.i && isFinite(entry.t) && entry.r >= 1 && entry.r <= 4) out.push(entry);
				} catch {
					/* skip a torn line */
				}
			}
		}
		return out;
	}
}
