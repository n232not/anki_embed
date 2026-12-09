import type { AnkiClient } from './anki-client';

export interface AutoSyncOptions {
	/** Skip if the last successful sync finished less than this many milliseconds ago. */
	minGapMs?: number;
	/** Skip while Anki desktop's reviewer is showing a card, so a sync can't interrupt a review there. */
	skipIfReviewing?: boolean;
	/** Give up waiting after this many milliseconds (the sync itself keeps running in Anki). */
	timeoutMs?: number;
}

export type AutoSyncResult = 'synced' | 'skipped' | 'failed';

/**
 * Syncs the Anki collection with AnkiWeb through AnkiConnect. One instance is shared by the plugin's
 * interval timer and every deck player, so syncs never overlap and back-to-back requests collapse.
 */
export class AutoSync {
	private inFlight: Promise<AutoSyncResult> | null = null;
	private lastSyncAt = 0;
	public lastError: string | null = null;

	constructor(
		private readonly client: AnkiClient,
		private readonly now: () => number = Date.now,
		private readonly setTimer: (fn: () => void, ms: number) => void = (fn, ms) => window.setTimeout(fn, ms),
	) {}

	public sync(options: AutoSyncOptions = {}): Promise<AutoSyncResult> {
		if (this.inFlight) return this.inFlight;
		if (options.minGapMs && this.lastSyncAt > 0 && this.now() - this.lastSyncAt < options.minGapMs) {
			return Promise.resolve('skipped');
		}

		const run = async (): Promise<AutoSyncResult> => {
			try {
				if (options.skipIfReviewing && (await this.client.guiReviewActive())) {
					return 'skipped';
				}
				await this.client.sync();
				this.lastSyncAt = this.now();
				this.lastError = null;
				return 'synced';
			} catch (err: unknown) {
				this.lastError = err instanceof Error ? err.message : String(err);
				return 'failed';
			}
		};

		const work = run();
		this.inFlight = work;
		void work.finally(() => {
			if (this.inFlight === work) this.inFlight = null;
		});

		if (!options.timeoutMs) return work;
		const timeoutMs = options.timeoutMs;
		return Promise.race([
			work,
			new Promise<AutoSyncResult>((resolve) => this.setTimer(() => resolve('skipped'), timeoutMs)),
		]);
	}
}

const instances = new WeakMap<AnkiClient, AutoSync>();

/** The AutoSync shared by everything that uses this client. */
export function getAutoSync(client: AnkiClient): AutoSync {
	let instance = instances.get(client);
	if (!instance) {
		instance = new AutoSync(client);
		instances.set(client, instance);
	}
	return instance;
}
