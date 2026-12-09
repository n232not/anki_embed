import type { AnkiClient } from '../anki-client';
import type { FsrsState } from './fsrs';

const DAY = 864e5;

export interface AnkiProgressInfo {
	cardId: number;
	reps: number;
	type: number;
	queue: number;
}

export interface ProgressPush {
	id: string;
	cardId: number;
	ease: 1 | 2 | 3 | 4;
	days: number;
	wasNew: boolean;
	ankiReps: number;
	logT: number;
}

export interface ProgressPlan {
	push: ProgressPush[];
	conflict: string[];
	unchanged: string[];
	missing: string[];
	total: number;
}

export interface ProgressMap {
	[x: string]: { reps: number; logT: number };
}

/**
 * Local FSRS state -> Anki. Anki is canonical: a card with more Anki reviews than we pushed is a
 * conflict and is never overwritten. `now` is injected so tests are deterministic.
 */
export function planProgress(
	local: Array<{ id: string; st: FsrsState }>,
	ankiByCard: Map<string, AnkiProgressInfo>,
	prev: ProgressMap,
	now: number
): ProgressPlan {
	const push: ProgressPush[] = [];
	const conflict: string[] = [];
	const unchanged: string[] = [];
	const missing: string[] = [];
	for (const { id, st } of local) {
		const ak = ankiByCard.get(id);
		if (!ak) {
			missing.push(id);
			continue;
		}
		const p = prev[id];
		if (p && p.logT === st.last) {
			unchanged.push(id);
			continue;
		}
		const prevReps = p && Number.isFinite(p.reps) ? p.reps : 0;
		if (ak.reps > prevReps) {
			console.debug('[anki-embed] sync conflict', { cardId: id, ankiReps: ak.reps, prevReps, localLogT: st.last });
			conflict.push(id);
			continue;
		}
		const days = Math.max(0, Math.min(36500, Math.round(((st.due || 0) - now) / DAY)));
		const ease = (st.r && st.r >= 1 && st.r <= 4 ? st.r : 3) as 1 | 2 | 3 | 4;
		push.push({ id, cardId: ak.cardId, ease, days, wasNew: ak.type === 0 || ak.queue === 0, ankiReps: ak.reps, logT: st.last });
	}
	return { push, conflict, unchanged, missing, total: local.length };
}

export interface ProgressResult {
	pushed: number;
	answered: number;
	failed: number;
	conflicts: number;
	unchanged: number;
	missing: number;
}

export async function applyProgress(
	client: AnkiClient,
	plan: ProgressPlan,
	progress: ProgressMap
): Promise<ProgressResult> {
	const out: ProgressResult = {
		pushed: 0,
		answered: 0,
		failed: 0,
		conflicts: plan.conflict.length,
		unchanged: plan.unchanged.length,
		missing: plan.missing.length,
	};
	for (const p of plan.push) {
		try {
			let reps = p.ankiReps;
			if (p.wasNew) {
				try {
					await client.answerCard(p.cardId, p.ease);
					reps = p.ankiReps + 1;
					out.answered++;
					// Mark "answered, due not set yet" so a failed setDueDate retries instead of
					// looking like an Anki-side review.
					progress[p.id] = { reps, logT: -1 };
				} catch (e) {
					if (!/not at top of queue|Invalid input/i.test(String(e))) throw e;
				}
			}
			await client.setDueDate([p.cardId], p.days);
			progress[p.id] = { reps, logT: p.logT };
			out.pushed++;
		} catch {
			out.failed++;
		}
	}
	return out;
}

export async function buildAnkiProgressMap(client: AnkiClient, cards: number[]): Promise<Map<string, AnkiProgressInfo>> {
	const map = new Map<string, AnkiProgressInfo>();
	if (!cards.length) return map;
	for (let i = 0; i < cards.length; i += 500) {
		const infos = await client.getCardsInfo(cards.slice(i, i + 500));
		for (const info of infos) {
			map.set(String(info.cardId), {
				cardId: info.cardId,
				reps: info.reps ?? info.reviews ?? 0,
				type: info.type ?? 0,
				queue: info.queue ?? 0,
			});
		}
	}
	return map;
}
