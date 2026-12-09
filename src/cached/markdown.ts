import type { App, TFile } from 'obsidian';
import type { AnkiClient } from '../anki-client';
import { advanceCardState, replayReviews, syncLocalProgress } from './engine';
import type { FsrsState } from './fsrs';
import { buildAnkiProgressMap, type ProgressMap } from './progress';
import type { QuizCard, QuizSource, QuizSyncResult } from './source';

/**
 * Vault-backed quiz source: the cards are the `> [!question]-` callouts already written by Komo
 * Quiz, so a deck needs no JSON snapshot. The shared `_data/quiz` review log is the schedule.
 *
 * Identity, ids and deck names mirror Komo exactly (same fallback hash, same `^q-…` ids, same
 * `Medical School::Class::Note` naming), so a card reviewed here and a card reviewed in Komo are
 * the same card and the same log line.
 */

export const KOMO_LOG_DIR = '_data/quiz';
export const KOMO_MODEL = 'Obsidian Quiz';

export interface MarkdownDeckConfig {
	/** Vault folder Komo scans, e.g. `Medical School/Preclinical Courses`. */
	root: string;
	/** Anki deck prefix, e.g. `Medical School`. */
	deckPrefix: string;
	/** Tag that marks a quiz note outside the root folder. */
	tag: string;
}

const cardKey = (path: string, q: string): string => path + '||' + q;

const fnv = (s: string, seed: number): number => {
	let h = seed >>> 0;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	return h >>> 0;
};

/** Same 64-bit base36 hash as Komo's `hash()`. */
export const komoHash = (s: string): string =>
	fnv(s, 2166136261).toString(36).padStart(7, '0') +
	fnv(s, 3735928559).toString(36).padStart(7, '0');

export const fallbackId = (path: string, q: string): string => 'c' + komoHash(cardKey(path, q));

export function cardId(path: string, q: string, explicit: string | null, aliases: Map<string, string>): string {
	const key = cardKey(path, q);
	return aliases.get(key) || (explicit ? explicit : fallbackId(path, q));
}

export interface ParsedCard {
	q: string;
	a: string;
	explicit: string | null;
	ankiNoteId?: number;
	subdeck?: string;
	sourcePath?: string;
}

/** Port of Komo's parser: `> [!question]- Q ^id` callouts (or trailing `^id` / `<!-- anki: id -->`) plus Take-Home Answers tables. */
export function parseKomoCards(text: string, path: string): ParsedCard[] {
	const cards: ParsedCard[] = [];
	const isDeckFile = path.startsWith('Quiz/Decks/');
	const headings: Array<{ index: number; subdeck: string; sourcePath: string }> = [];
	if (isDeckFile) {
		const hRe = /^##\s+\[\[([^\]|]+)(?:\|([^\]]+))?\]\]\s*$/gm;
		let hm: RegExpExecArray | null;
		while ((hm = hRe.exec(text))) {
			const rawPath = (hm[1] ?? '').trim();
			const label = (hm[2] ?? rawPath.split('/').pop() ?? '').trim();
			headings.push({
				index: hm.index,
				subdeck: label.replace(/ Quiz$/, ''),
				sourcePath: rawPath.endsWith('.md') ? rawPath : `${rawPath}.md`,
			});
		}
	}
	const sectionAt = (idx: number): { subdeck?: string; sourcePath?: string } => {
		let cur: { subdeck?: string; sourcePath?: string } = {};
		for (const h of headings) {
			if (h.index > idx) break;
			cur = { subdeck: h.subdeck, sourcePath: h.sourcePath };
		}
		return cur;
	};
	const re = /^> \[!question\]-\s*(.+)\n((?:>.*(?:\n|$))*)((?:\^[A-Za-z0-9_-]+\s*\n|<!--\s*anki:\s*\d+\s*-->\s*\n)*)/gm;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		let q = (m[1] ?? '').trim();
		let explicit: string | null = null;
		const bm = q.match(/\s+\^([A-Za-z0-9_-]+)$/);
		if (bm) {
			explicit = bm[1] ?? null;
			q = q.slice(0, bm.index).trim();
		}
		const meta = m[3] ?? '';
		if (!explicit) {
			const postId = meta.match(/^\^([A-Za-z0-9_-]+)/m);
			if (postId) explicit = postId[1] ?? null;
		}
		const ankiMatch = meta.match(/<!--\s*anki:\s*(\d+)\s*-->/);
		const ankiNoteId = ankiMatch?.[1] ? Number.parseInt(ankiMatch[1], 10) : undefined;
		const a = (m[2] ?? '')
			.split('\n')
			.map((l) => l.replace(/^>\s?/, ''))
			.join('\n')
			.trim();
		const sec = isDeckFile ? sectionAt(m.index) : {};
		cards.push({ q, a, explicit, ankiNoteId, ...sec });
	}
	// `$` under /m would stop at the first line end; anchor to the true end of the note.
	const th = text.match(/^##\s+.*Take-Home[^\n]*\n([\s\S]*?)(?=\n##\s|(?![\s\S]))/im);
	if (th) {
		let body = false;
		for (const ln of (th[1] ?? '').split('\n')) {
			const t = ln.trim();
			if (!t.startsWith('|')) continue;
			if (/^\|[\s:-]+\|[\s:-]+\|/.test(t)) {
				body = true;
				continue;
			}
			if (!body) continue;
			const cells = t
				.slice(1, -1)
				.split(/(?<!\\)\|/)
				.map((s) => s.replace(/\\\|/g, '|').trim());
			if (cells.length >= 2 && cells[0] && cells[1]) cards.push({ q: cells[0], a: cells[1], explicit: null });
		}
	}
	return cards;
}

const ankiSafe = (s: string): string =>
	String(s).replace(/::/g, '∶').replace(/["\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim() || 'Untitled';

/** Same deck derivation as Komo's `courseOf` + `nameOf` + `deckFor`. */
export function deckForNote(
	file: { path: string; basename: string },
	frontmatter: Record<string, unknown> | undefined,
	cfg: MarkdownDeckConfig
): string {
	if (typeof frontmatter?.deck === 'string' && frontmatter.deck.trim()) {
		return frontmatter.deck.trim().split('::').map(ankiSafe).join('::');
	}
	let course = frontmatter?.course ? String(frontmatter.course) : '';
	const parts = file.path.split('/');
	if (!course) {
		const r = (cfg.root || '').replace(/\/$/, '').split('/').pop();
		const i = r ? parts.indexOf(r) : -1;
		if (i >= 0 && parts[i + 1] && i + 1 < parts.length - 1) course = parts[i + 1] ?? '';
		else {
			const q = parts.lastIndexOf('Quizzes');
			course = q > 0 ? (parts[q - 1] ?? '') : parts.length > 1 ? (parts[parts.length - 2] ?? 'Other') : 'Other';
		}
	}
	const note = file.basename.replace(/ Quiz$/, '');
	return [cfg.deckPrefix, course, note].filter(Boolean).map(ankiSafe).join('::');
}

const esc = (s: string): string => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const markdownToHtml = (md: string): string =>
	esc(String(md))
		.replace(/!\[\[([^\]]+)\]\]|!\[[^\]]*\]\(([^)]+)\)/g, '[image]')
		.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
		.replace(/\[\[([^\]]+)\]\]/g, '$1')
		.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
		.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
		.replace(/`([^`]+)`/g, '<code>$1</code>')
		.replace(/^\s*[-*] /gm, '• ')
		.replace(/\n/g, '<br>');

export interface VaultCard {
	id: string;
	question: string;
	answer: string;
	source: string;
	deck: string;
}

interface ParsedFile {
	mtime: number;
	cards: ParsedCard[];
}

const fileCache = new Map<string, ParsedFile>();

const parseFile = async (app: App, file: TFile): Promise<ParsedCard[]> => {
	const hit = fileCache.get(file.path);
	if (hit && hit.mtime === file.stat.mtime) return hit.cards;
	const cards = parseKomoCards(await app.vault.cachedRead(file), file.path);
	fileCache.set(file.path, { mtime: file.stat.mtime, cards });
	return cards;
};

export const clearMarkdownCache = (): void => fileCache.clear();

const frontmatterTags = (app: App, file: TFile): string[] => {
	const cache = app.metadataCache.getFileCache(file);
	if (!cache) return [];
	const out: string[] = [];
	const add = (v: unknown): void => {
		if (typeof v === 'string') out.push(...v.split(/[,\s]+/).map((x) => x.replace(/^#/, '')).filter(Boolean));
		else if (Array.isArray(v)) v.forEach(add);
	};
	add(cache.frontmatter?.tags);
	add(cache.frontmatter?.tag);
	for (const t of cache.tags ?? []) out.push(String(t.tag).replace(/^#/, ''));
	return out;
};

export async function readAliases(app: App): Promise<{ byKey: Map<string, string>; fallback: Map<string, string> }> {
	const byKey = new Map<string, string>();
	const fallback = new Map<string, string>();
	let files: string[] = [];
	try {
		const listing = await app.vault.adapter.list(KOMO_LOG_DIR);
		files = (listing.files ?? []).filter((p) => /aliases-[^/]+\.jsonl$/.test(p));
	} catch {
		return { byKey, fallback };
	}
	for (const path of files) {
		let text = '';
		try {
			text = await app.vault.adapter.read(path);
		} catch {
			continue;
		}
		for (const line of text.split('\n')) {
			if (!line.trim()) continue;
			try {
				const row = JSON.parse(line) as { k?: string; i?: string };
				if (row.k && row.i) {
					byKey.set(String(row.k), String(row.i));
					fallback.set('c' + komoHash(String(row.k)), String(row.i));
				}
			} catch {
				/* torn line */
			}
		}
	}
	return { byKey, fallback };
}

/** Scan the vault and return cards for `deck` (a leaf deck or any parent of one). */
export async function scanVaultCards(
	app: App,
	cfg: MarkdownDeckConfig,
	deck: string,
	aliases: Map<string, string>
): Promise<VaultCard[]> {
	const out: VaultCard[] = [];
	const root = cfg.root.replace(/\/+$/, '');
	for (const file of app.vault.getMarkdownFiles()) {
		const inRoot = !!root && file.path.startsWith(root + '/');
		const inQuizDecks = file.path.startsWith('Quiz/Decks/');
		const tagged = frontmatterTags(app, file).includes(cfg.tag);
		if (!inRoot && !inQuizDecks && !tagged) continue;
		if (inRoot && (file.path.includes('/Quizzes/') || file.path.includes('/Handouts/'))) continue;
		const parsed = await parseFile(app, file);
		if (!parsed.length) continue;
		const fm = app.metadataCache.getFileCache(file)?.frontmatter;
		const deckName = deckForNote(file, fm, cfg);
		for (const c of parsed) {
			const cardDeck = c.subdeck ? `${deckName}::${ankiSafe(c.subdeck)}` : deckName;
			if (deck && cardDeck !== deck && !cardDeck.startsWith(deck + '::')) continue;
			out.push({
				id: cardId(c.sourcePath || file.path, c.q, c.explicit, aliases),
				question: markdownToHtml(c.q),
				answer: markdownToHtml(c.a),
				source: c.sourcePath || file.path,
				deck: cardDeck,
			});
		}
	}
	return out;
}

export async function listVaultDecks(app: App, cfg: MarkdownDeckConfig): Promise<string[]> {
	const aliases = new Map<string, string>();
	const cards = await scanVaultCards(app, cfg, '', aliases);
	return [...new Set(cards.map((c) => c.deck))].sort((a, b) => a.localeCompare(b));
}

const readSharedReviews = async (app: App): Promise<Array<{ i: string; t: number; r: number }>> => {
	const out: Array<{ i: string; t: number; r: number }> = [];
	let files: string[] = [];
	try {
		const listing = await app.vault.adapter.list(KOMO_LOG_DIR);
		files = (listing.files ?? []).filter((p) => /reviews-[^/]+\.jsonl$/.test(p));
	} catch {
		return out;
	}
	for (const path of files) {
		let text = '';
		try {
			text = await app.vault.adapter.read(path);
		} catch {
			continue;
		}
		for (const line of text.split('\n')) {
			if (!line.trim()) continue;
			try {
				const row = JSON.parse(line) as { i?: string; t?: number; r?: number };
				if (row.i && isFinite(Number(row.t)) && Number(row.r) >= 1 && Number(row.r) <= 4) {
					out.push({ i: String(row.i), t: Number(row.t), r: Number(row.r) });
				}
			} catch {
				/* torn line */
			}
		}
	}
	return out;
};

const appendSharedReview = async (
	app: App,
	device: string,
	entry: { i: string; t: number; r: number }
): Promise<void> => {
	const dir = KOMO_LOG_DIR;
	try {
		await app.vault.adapter.mkdir(dir);
	} catch {
		/* exists */
	}
	const path = `${dir}/reviews-anki-${device || 'dev'}.jsonl`;
	let text = '';
	try {
		if (await app.vault.adapter.exists(path)) text = await app.vault.adapter.read(path);
	} catch {
		text = '';
	}
	if (text && !text.endsWith('\n')) text += '\n';
	await app.vault.adapter.write(path, text + JSON.stringify(entry) + '\n');
};

const FLAGS_FILE = '_data/anki-quiz/quiz-flags.json';
const PROGRESS_FILE = '_data/anki-quiz/quiz-progress.json';

const readJson = async <T>(app: App, path: string, fallback: T): Promise<T> => {
	try {
		if (!(await app.vault.adapter.exists(path))) return fallback;
		return JSON.parse(await app.vault.adapter.read(path)) as T;
	} catch {
		return fallback;
	}
};

const writeJson = async (app: App, path: string, value: unknown): Promise<void> => {
	try {
		const dir = path.split('/').slice(0, -1).join('/');
		if (dir) {
			try {
				await app.vault.adapter.mkdir(dir);
			} catch {
				/* exists */
			}
		}
		await app.vault.adapter.write(path, JSON.stringify(value));
	} catch {
		/* best effort */
	}
};

export class MarkdownDeckSource implements QuizSource {
	readonly kind = 'markdown' as const;
	readonly capability = 'vault' as const;
	readonly title: string;
	private all: VaultCard[] = [];
	private states = new Map<string, FsrsState>();
	private due = new Map<string, number>();
	private flags = new Set<string>();
	private progress: ProgressMap = {};
	private idMap = new Map<string, number>();
	private fallbackIds = new Map<string, string>();

	constructor(
		private readonly app: App,
		private readonly client: AnkiClient | null,
		private readonly cfg: MarkdownDeckConfig,
		deck: string,
		private readonly device: string,
		private readonly online = false
	) {
		this.title = deck;
	}

	async load(dueOnly: boolean): Promise<QuizCard[]> {
		const { byKey, fallback } = await readAliases(this.app);
		this.fallbackIds = fallback;
		this.all = await scanVaultCards(this.app, this.cfg, this.title, byKey);
		this.states = replayReviews(await readSharedReviews(this.app), fallback);
		const flagged = await readJson<Record<string, boolean>>(this.app, FLAGS_FILE, {});
		this.flags = new Set(Object.entries(flagged).filter(([, on]) => on).map(([id]) => id));
		// Komo keeps flags in its own data.json; read them so a card flagged there is flagged here.
		const komo = await readJson<{ flags?: unknown[] }>(
			this.app,
			`${this.app.vault.configDir}/plugins/komo-quiz/data.json`,
			{}
		);
		for (const id of Array.isArray(komo.flags) ? komo.flags : []) this.flags.add(String(id));
		this.progress = await this.loadProgress();
		if (this.client && this.online) await this.resolveIds().catch(() => undefined);

		const now = Date.now();
		this.due = new Map();
		const out: QuizCard[] = [];
		for (const card of this.all) {
			const st = this.states.get(card.id);
			const dueAt = st ? st.due : 0;
			this.due.set(card.id, dueAt);
			if (dueOnly && dueAt > now) continue;
			out.push({
				id: card.id,
				cardId: this.idMap.get(card.id),
				question: card.question,
				answer: card.answer,
				source: card.source,
				tags: [],
				flagged: this.flags.has(card.id),
				due: dueAt,
			});
		}
		return out;
	}

	private async resolveIds(): Promise<void> {
		if (!this.client) return;
		const noteIds = await this.client.findNotes(`note:"${KOMO_MODEL}"`);
		for (let i = 0; i < noteIds.length; i += 400) {
			const infos = await this.client.getNotesInfo(noteIds.slice(i, i + 400));
			for (const n of infos) {
				const obs = n.fields?.ObsId?.value;
				const cardId = n.cards?.[0];
				if (obs && cardId) this.idMap.set(String(obs), cardId);
			}
		}
	}

	async rate(card: QuizCard, ease: 1 | 2 | 3 | 4): Promise<void> {
		const now = Date.now();
		await appendSharedReview(this.app, this.device, { i: card.id, t: now, r: ease });
		const st = advanceCardState(this.states, card.id, ease, now);
		this.due.set(card.id, st.due);
		// Answer straight away when Anki is open, then record the watermark so sync skips it.
		if (this.client && this.online && card.cardId) {
			try {
				await this.client.answerCard(card.cardId, ease);
				const prev = this.progress[String(card.cardId)];
				this.progress[String(card.cardId)] = { reps: (prev?.reps ?? 0) + 1, logT: now };
				await this.saveProgress();
			} catch {
				/* offline or not at top of queue: sync will push it */
			}
		}
	}

	async flag(card: QuizCard, on: boolean): Promise<void> {
		if (on) this.flags.add(card.id);
		else this.flags.delete(card.id);
		const all = await readJson<Record<string, boolean>>(this.app, FLAGS_FILE, {});
		all[card.id] = on;
		await writeJson(this.app, FLAGS_FILE, all);
	}

	async sync(): Promise<QuizSyncResult> {
		if (!this.client) throw new Error('AnkiConnect is not available');
		if (!this.idMap.size) await this.resolveIds();
		let added = 0;
		const unmappedCards = this.all.filter((c) => !this.idMap.has(c.id));
		if (unmappedCards.length) {
			const decks = new Set(unmappedCards.map((c) => c.deck).filter(Boolean));
			for (const d of decks) {
				await this.client.createDeck(d).catch(() => undefined);
			}
			for (const card of unmappedCards) {
				const noteTag =
					card.source
						.replace(/\.md$/i, '')
						.split('/')
						.map((s) => s.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || '_')
						.join('::');
				try {
					await this.client.addNote({
						deckName: card.deck,
						modelName: KOMO_MODEL,
						fields: {
							Front: card.question,
							Back: card.answer,
							ObsId: card.id,
							ObsHash: komoHash(card.question + '\u0001' + card.answer),
							Source: card.source,
						},
						options: { allowDuplicate: false },
						tags: ['obsidian-quiz', noteTag],
					});
					added++;
				} catch {
					/* duplicate or invalid note */
				}
			}
			if (added > 0) await this.resolveIds();
		}
		const local: Array<{ id: string; st: FsrsState }> = [];
		let unmapped = 0;
		for (const card of this.all) {
			const st = this.states.get(card.id);
			if (!st) continue;
			const cardId = this.idMap.get(card.id);
			if (!cardId) {
				unmapped++;
				continue;
			}
			local.push({ id: String(cardId), st });
		}
		const res = await syncLocalProgress(this.client, local, [...this.idMap.values()], this.progress, unmapped);
		// Pull any reviews made directly in Anki / DeckPlayer so the cached deck marks them done too.
		let pulled = 0;
		const akMap = await buildAnkiProgressMap(this.client, [...this.idMap.values()]);
		const now = Date.now();
		for (const card of this.all) {
			const cardId = this.idMap.get(card.id);
			if (!cardId) continue;
			const ak = akMap.get(String(cardId));
			if (!ak) continue;
			const prevReps = this.progress[String(cardId)]?.reps ?? 0;
			if (ak.reps > prevReps) {
				await appendSharedReview(this.app, this.device, { i: card.id, t: now, r: 3 });
				advanceCardState(this.states, card.id, 3, now);
				this.progress[String(cardId)] = { reps: ak.reps, logT: now };
				pulled++;
			}
		}
		await this.saveProgress();
		return { pushed: added + res.pushed + pulled, conflict: res.conflict, missing: res.missing };
	}

	private async loadProgress(): Promise<ProgressMap> {
		const raw = await readJson<Record<string, unknown>>(this.app, PROGRESS_FILE, {});
		const flat: ProgressMap = {};
		for (const [k, v] of Object.entries(raw)) {
			if (!v || typeof v !== 'object') continue;
			const rec = v as Record<string, unknown>;
			if (typeof rec.reps === 'number' && typeof rec.logT === 'number') {
				flat[k] = { reps: rec.reps, logT: rec.logT };
			} else {
				for (const [cid, entry] of Object.entries(rec)) {
					if (!entry || typeof entry !== 'object') continue;
					const e = entry as Record<string, unknown>;
					if (typeof e.reps === 'number' && typeof e.logT === 'number') {
						const prev = flat[cid];
						if (!prev || e.reps >= prev.reps) flat[cid] = { reps: e.reps, logT: e.logT };
					}
				}
			}
		}
		return flat;
	}

	private async saveProgress(): Promise<void> {
		const existing = await this.loadProgress();
		Object.assign(existing, this.progress);
		await writeJson(this.app, PROGRESS_FILE, existing);
	}
}
