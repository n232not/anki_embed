// FSRS-5 for the offline quiz widget. Pure functions, no Obsidian imports.
export interface FsrsState {
	s: number;
	d: number;
	reps: number;
	lapses: number;
	last: number;
	due: number;
	state: 'new' | 'learning' | 'review' | 'relearning';
	ivl?: number;
	r?: number;
}

const DAY = 864e5;
const TEN_MIN = 6e5;
const W: number[] = [
	0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
	1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
];
const DECAY = -0.5;
const FACTOR = 19 / 81;
const MIN_S = 0.1;
const MAX_S = 36500;

const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
const num = (x: unknown, d: number): number => (typeof x === 'number' && isFinite(x) ? x : d);

export const retrievability = (t: number, s: number): number =>
	Math.pow(1 + (FACTOR * Math.max(0, t)) / Math.max(MIN_S, s), DECAY);

const initS = (g: number): number => Math.max(MIN_S, W[g - 1] ?? 1);
const initD = (g: number): number => clamp((W[4] ?? 5) - (g - 3) * (W[5] ?? 0), 1, 10);
const nextD = (d: number, g: number): number =>
	clamp((W[7] ?? 0.1) * initD(4) + (1 - (W[7] ?? 0.1)) * (d - (W[6] ?? 0) * (g - 3)), 1, 10);
const recallS = (d: number, s: number, r: number, g: number): number =>
	clamp(
		s *
			(1 +
				Math.exp(W[8] ?? 0) *
					(11 - d) *
					Math.pow(s, -(W[9] ?? 0)) *
					(Math.exp((W[10] ?? 0) * (1 - r)) - 1) *
					(g === 2 ? (W[15] ?? 1) : 1) *
					(g === 4 ? (W[16] ?? 1) : 1)),
		MIN_S,
		MAX_S
	);
const forgetS = (d: number, s: number, r: number): number =>
	clamp(
		(W[11] ?? 0) *
			Math.pow(d, -(W[12] ?? 0)) *
			(Math.pow(s + 1, W[13] ?? 0) - 1) *
			Math.exp((W[14] ?? 0) * (1 - r)),
		MIN_S,
		MAX_S
	);

export function intervalDays(s: number, retention = 0.9): number {
	const ret = clamp(num(retention, 0.9), 0.7, 0.97);
	return clamp(Math.round((s / FACTOR) * (Math.pow(ret, 1 / DECAY) - 1)), 1, 36500);
}

/** prev: null for a new card. g: 1 Again, 2 Hard, 3 Good, 4 Easy. */
export function next(prev: FsrsState | null, g: number, now: number, retention = 0.9): FsrsState {
	const t = num(now, Date.now());
	const grade = clamp(Math.round(num(g, 3)), 1, 4) as 1 | 2 | 3 | 4;
	if (!prev || !num(prev.reps, 0)) {
		const s = initS(grade);
		const d = initD(grade);
		const ivl = grade === 1 ? 0 : intervalDays(s, retention);
		return {
			s,
			d,
			reps: 1,
			lapses: grade === 1 ? 1 : 0,
			last: t,
			state: grade === 1 ? 'learning' : 'review',
			ivl,
			due: t + (grade === 1 ? TEN_MIN : ivl * DAY),
			r: grade,
		};
	}
	const last = num(prev.last, t);
	const elapsed = Math.max(0, (t - last) / DAY);
	const r = retrievability(elapsed, Math.max(MIN_S, num(prev.s, 1)));
	const d = nextD(clamp(num(prev.d, 5), 1, 10), grade);
	const s =
		grade === 1
			? forgetS(d, Math.max(MIN_S, num(prev.s, 1)), r)
			: recallS(d, Math.max(MIN_S, num(prev.s, 1)), r, grade);
	const ivl = grade === 1 ? 0 : intervalDays(s, retention);
	return {
		s,
		d,
		reps: num(prev.reps, 0) + 1,
		lapses: num(prev.lapses, 0) + (grade === 1 ? 1 : 0),
		last: t,
		state: grade === 1 ? 'relearning' : 'review',
		ivl,
		due: t + (grade === 1 ? TEN_MIN : ivl * DAY),
		r: grade,
	};
}
