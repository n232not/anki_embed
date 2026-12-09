import type { AnkiClient } from '../anki-client';
import { next, type FsrsState } from './fsrs';
import { applyProgress, buildAnkiProgressMap, planProgress, type ProgressMap } from './progress';
import type { QuizSyncResult } from './source';

export interface ReviewEntry {
	i: string;
	t: number;
	r: number;
}

/** Replays append-only review entries into deterministic per-card FSRS states. */
export function replayReviews(
	reviews: ReviewEntry[],
	fallbackIds?: Map<string, string>
): Map<string, FsrsState> {
	const sorted = reviews
		.map((r) => ({ ...r, i: fallbackIds?.get(r.i) ?? r.i }))
		.sort((a, b) => a.t - b.t || a.i.localeCompare(b.i));
	const seen = new Set<string>();
	const states = new Map<string, FsrsState>();
	for (const r of sorted) {
		const key = `${r.i}|${r.t}|${r.r}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const st = next(states.get(r.i) ?? null, r.r, r.t);
		st.r = r.r;
		states.set(r.i, st);
	}
	return states;
}

/** Applies a single rating to the in-memory FSRS map and returns the new state. */
export function advanceCardState(
	states: Map<string, FsrsState>,
	id: string,
	ease: 1 | 2 | 3 | 4,
	now = Date.now()
): FsrsState {
	const st = next(states.get(id) ?? null, ease, now);
	st.r = ease;
	states.set(id, st);
	return st;
}

/** Pushes local FSRS progress to Anki without overwriting Anki-side reviews. */
export async function syncLocalProgress(
	client: AnkiClient,
	local: Array<{ id: string; st: FsrsState }>,
	cardIds: number[],
	progress: ProgressMap,
	unmappedCount = 0
): Promise<QuizSyncResult> {
	const map = await buildAnkiProgressMap(client, cardIds);
	const plan = planProgress(local, map, progress, Date.now());
	const res = await applyProgress(client, plan, progress);
	return {
		pushed: res.pushed,
		conflict: res.conflicts,
		missing: plan.missing.length + unmappedCount,
	};
}
