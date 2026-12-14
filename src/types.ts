export type AnkiCardFilter = 'all' | 'due' | 'new' | 'due+new';
export type AnkiCardOrder = 'reviews-first' | 'random' | 'default';
export type LearningOrder = 'due-new-future' | 'due-future-new';

export type RemoteAction =
	| 'flip_or_good'
	| 'flip_or_easy'
	| 'flip_or_hard'
	| 'flip_or_again'
	| 'again'
	| 'hard'
	| 'good'
	| 'easy'
	| 'flip'
	| 'undo'
	| 'suspend'
	| 'bury'
	| 'flag'
	| 'append_card_note'
	| 'create_card_note'
	| 'toggle_timer'
	| 'link_active_note'
	| 'unlink_active_note'
	| 'search_link_note'
	| 'create_link_note'
	| 'open_links_menu'
	| 'open_anki_browser'
	| 'sync_anki'
	| 'refresh_cards'
	| 'deck_picker'
	| 'none';

export const REMOTE_ACTION_LABELS: Record<RemoteAction, string> = {
	flip_or_good: 'Flip / Rate Good',
	flip_or_easy: 'Flip / Rate Easy',
	flip_or_hard: 'Flip / Rate Hard',
	flip_or_again: 'Flip / Rate Again',
	again: 'Rate Again (1)',
	hard: 'Rate Hard (2)',
	good: 'Rate Good (3)',
	easy: 'Rate Easy (4)',
	flip: 'Flip card / Reveal answer',
	undo: 'Undo last review',
	suspend: 'Suspend card',
	bury: 'Bury card',
	flag: 'Toggle flag (Red)',
	append_card_note: 'Append card Q&A to daily or target note',
	create_card_note: 'Create new note from card',
	toggle_timer: 'Pause / Resume timer',
	link_active_note: 'Link active note to card',
	unlink_active_note: 'Unlink active note from card',
	search_link_note: 'Search vault and link note',
	create_link_note: 'Create note from card and link',
	open_links_menu: 'Open linked notes menu',
	open_anki_browser: 'Open card in Anki desktop browser',
	sync_anki: 'Sync with AnkiWeb',
	refresh_cards: 'Refresh cards from Anki',
	deck_picker: 'Back to deck selection',
	none: 'Disabled / None',
};

export const GAMEPAD_BUTTON_NAMES: Record<number, string> = {
	0: 'Button 0 (A / Cross / South)',
	1: 'Button 1 (B / Circle / East)',
	2: 'Button 2 (X / Square / West)',
	3: 'Button 3 (Y / Triangle / North)',
	4: 'Button 4 (L1 / LB / Shoulder)',
	5: 'Button 5 (R1 / RB / Shoulder)',
	6: 'Button 6 (L2 / LT / Trigger)',
	7: 'Button 7 (R2 / RT / Trigger)',
	8: 'Button 8 (Select / Back / Share)',
	9: 'Button 9 (Start / Options / Menu)',
	10: 'Button 10 (L3 / Left Stick Click)',
	11: 'Button 11 (R3 / Right Stick Click)',
	12: 'Button 12 (D-Pad Up)',
	13: 'Button 13 (D-Pad Down)',
	14: 'Button 14 (D-Pad Left)',
	15: 'Button 15 (D-Pad Right)',
	16: 'Button 16 (Home / Guide)',
};

export const DEFAULT_GAMEPAD_MAPPING: Record<number, RemoteAction> = {
	0: 'flip_or_good',
	1: 'flip_or_easy',
	2: 'flip_or_hard',
	3: 'flip_or_again',
	4: 'undo',
	5: 'flip_or_good',
	6: 'suspend',
	7: 'bury',
	8: 'undo',
	9: 'suspend',
	10: 'append_card_note',
	11: 'create_card_note',
	12: 'flag',
	13: 'undo',
	14: 'flip_or_again',
	15: 'flip_or_good',
};

export const DEFAULT_KEYBOARD_MAPPING: Record<string, RemoteAction> = {
	' ': 'flip_or_good',
	'Enter': 'flip_or_good',
	'1': 'again',
	'2': 'hard',
	'3': 'good',
	'4': 'easy',
	'j': 'flip_or_again',
	'k': 'flip_or_hard',
	'l': 'flip_or_good',
	';': 'flip_or_easy',
	'z': 'undo',
	'u': 'undo',
	's': 'suspend',
	'@': 'suspend',
	'!': 'suspend',
	'b': 'bury',
	'-': 'bury',
	'f': 'flag',
	'*': 'flag',
	'c': 'create_card_note',
	'a': 'append_card_note',
	'Tab': 'toggle_timer',
};

export type AnkiAppendTarget = 'daily' | 'custom';

export interface AnkiEmbedSettings {
	ankiConnectUrl: string;
	apiKey: string;
	defaultLimit: number;
	defaultFilter: AnkiCardFilter;
	randomizeCards: boolean;
	minCardHeight: string;
	useCustomAnkiConnect: boolean;
	useCardStyles: boolean;
	liveSync: boolean;
	excludeSuspended: boolean;
	cardOrder: AnkiCardOrder;
	showCardCounts: boolean;
	showHeatmap: boolean;
	enableCardTimer: boolean;
	timerWarningSeconds: number;
	timerLimitSeconds: number;
	/** Show the running TaskNotes pomodoro (mode + remaining time) in the fullscreen review footer. */
	showTaskNotesPomodoro: boolean;
	enableRatingFlash: boolean;
	ratingFlashDurationMs: number;
	ratingFlashTransitionMs: number;
	cardAppendTarget: AnkiAppendTarget;
	cardAppendCustomPath: string;
	cardAppendHeading: string;
	cardFontScale: number;
	enableGamepad: boolean;
	gamepadMapping: Record<number, RemoteAction>;
	keyboardMapping: Record<string, RemoteAction>;
	cardLinks: Record<string, string[]>;
	enableCardLinks: boolean;
	enableBacklinks: boolean;
	enableTagLinks: boolean;
	autoLinkExportedCard: boolean;
	cardExportFolder: string;
	enableLearningMode: boolean;
	learningOrder: LearningOrder;
	/** Sync the Anki collection every this many minutes; 0 turns it off. */
	autoSyncIntervalMinutes: number;
	/** Sync the Anki collection before a deck session starts. */
	syncOnDeckOpen: boolean;
	/** Open notes created from a card side by side with the review instead of in a new tab. */
	openCreatedNoteSideBySide: boolean;
	/** Optional vault folder of markdown notes used as cached decks (also scans Quiz/Decks/ and #quiz). */
	markdownQuizRoot: string;
	/** Optional Anki deck prefix for markdown cached decks. */
	markdownQuizDeckPrefix: string;
	/** Stable per-install id for the offline review log file name. */
	deviceId: string;
}

export const DEFAULT_SETTINGS: AnkiEmbedSettings = {
	ankiConnectUrl: 'http://127.0.0.1:8765',
	apiKey: '',
	defaultLimit: 20,
	defaultFilter: 'all',
	randomizeCards: true,
	minCardHeight: '280px',
	useCustomAnkiConnect: false,
	useCardStyles: true,
	liveSync: false,
	excludeSuspended: true,
	cardOrder: 'reviews-first',
	showCardCounts: true,
	showHeatmap: true,
	enableCardTimer: false,
	timerWarningSeconds: 5,
	timerLimitSeconds: 10,
	showTaskNotesPomodoro: true,
	enableRatingFlash: true,
	ratingFlashDurationMs: 25,
	ratingFlashTransitionMs: 20,
	cardAppendTarget: 'daily',
	cardAppendCustomPath: 'Anki Notes.md',
	cardAppendHeading: '## Anki Reviews',
	cardFontScale: 1.0,
	enableGamepad: true,
	gamepadMapping: DEFAULT_GAMEPAD_MAPPING,
	keyboardMapping: DEFAULT_KEYBOARD_MAPPING,
	cardLinks: {},
	enableCardLinks: true,
	enableBacklinks: true,
	enableTagLinks: true,
	autoLinkExportedCard: true,
	cardExportFolder: '',
	enableLearningMode: true,
	learningOrder: 'due-new-future',
	autoSyncIntervalMinutes: 0,
	syncOnDeckOpen: false,
	openCreatedNoteSideBySide: false,
	markdownQuizRoot: '',
	markdownQuizDeckPrefix: '',
	deviceId: '',
};

export const VIEW_TYPE_ANKI_EMBED = 'anki-embed-view';

export interface DeckEmbedConfig {
	card?: number;
	cardId?: number;
	deck?: string;
	query?: string;
	limit?: number;
	filter?: AnkiCardFilter;
	randomize?: boolean;
	select?: boolean;
	styles?: boolean;
	live?: boolean;
	excludeSuspended?: boolean;
	order?: AnkiCardOrder;
	counts?: boolean;
	heatmap?: boolean;
	timer?: boolean;
	timerWarning?: number;
	timerLimit?: number;
	flash?: boolean;
	flashDuration?: number;
	flashTransition?: number;
	remote?: boolean;
	fontScale?: number;
	scale?: number;
	fontSize?: number;
	links?: boolean;
	backlinks?: boolean;
	tagLinks?: boolean;
	learning?: boolean;
	learningOrder?: LearningOrder;
	[key: string]: unknown;
}

export interface CardTagLink<T = unknown> {
	file: T;
	matchedTag: string;
}

export interface CardLinkedNotes<T = unknown> {
	explicit: T[];
	backlinks: T[];
	tagLinks: CardTagLink<T>[];
}

export interface AnkiCardField {
	value: string;
	order: number;
}

export interface AnkiCardInfo {
	cardId: number;
	fields: Record<string, AnkiCardField>;
	question: string;
	answer: string;
	deckName: string;
	modelName: string;
	css?: string;
	tags?: string[];
	ord?: number;
	due?: number;
	interval?: number;
	lapses?: number;
	reviews?: number;
	reps?: number;
	queue?: number;
	type?: number;
	left?: number;
	mod?: number;
	note?: number;
	flags?: number;
	buttons?: number[];
	nextReviews?: string[];
}

export interface AnkiFlagConfig {
	id: number;
	name: string;
	color: string;
	darkColor: string;
	shortcut: string;
}

export const ANKI_FLAG_CONFIGS: Record<number, AnkiFlagConfig> = {
	1: { id: 1, name: 'Red', color: '#e53935', darkColor: '#ff5252', shortcut: 'ctrl+1' },
	2: { id: 2, name: 'Orange', color: '#fb8c00', darkColor: '#ffa726', shortcut: 'ctrl+2' },
	3: { id: 3, name: 'Green', color: '#43a047', darkColor: '#66bb6a', shortcut: 'ctrl+3' },
	4: { id: 4, name: 'Blue', color: '#1e88e5', darkColor: '#42a5f5', shortcut: 'ctrl+4' },
	5: { id: 5, name: 'Pink', color: '#d81b60', darkColor: '#ec407a', shortcut: 'ctrl+5' },
	6: { id: 6, name: 'Turquoise', color: '#00acc1', darkColor: '#26c6da', shortcut: 'ctrl+6' },
	7: { id: 7, name: 'Purple', color: '#8e24aa', darkColor: '#ab47bc', shortcut: 'ctrl+7' },
};

export interface AnkiNoteMedia {
	url?: string;
	path?: string;
	data?: string;
	filename: string;
	skipHash?: string;
	fields: string[];
}

export interface AnkiNoteParam {
	deckName: string;
	modelName: string;
	fields: Record<string, string>;
	options?: {
		allowDuplicate?: boolean;
		duplicateScope?: string;
		duplicateScopeOptions?: {
			deckName?: string;
			checkChildren?: boolean;
			checkAllModels?: boolean;
		};
	};
	tags?: string[];
	audio?: AnkiNoteMedia[];
	video?: AnkiNoteMedia[];
	picture?: AnkiNoteMedia[];
}

export interface AnkiNoteInfo {
	noteId: number;
	profile: string;
	modelName: string;
	tags: string[];
	fields: Record<string, AnkiCardField>;
	cards: number[];
}

export interface AnkiDeckStats {
	deck_id: number;
	name: string;
	new_count: number;
	learn_count: number;
	review_count: number;
	total_in_deck: number;
}

export interface AnkiAnswerParam {
	cardId: number;
	ease: 1 | 2 | 3 | 4;
	time?: number;
}

export interface AnkiPermissionResult {
	permission: 'granted' | 'denied';
}

export interface AnkiResponse<T> {
	result: T | null;
	error: string | null;
}

