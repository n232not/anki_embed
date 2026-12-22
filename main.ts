import { App, Editor, MarkdownRenderChild, Notice, Plugin, PluginSettingTab, SuggestModal, TFile, WorkspaceLeaf } from 'obsidian';
import type { SettingDefinitionItem } from 'obsidian';
import { AnkiClient } from './src/anki-client';
import { AnkiView } from './src/anki-view';
import { DeckPlayer } from './src/deck-player';
import { DeckSelectModal } from './src/deck-modal';
import { TagSelectModal } from './src/tag-modal';
import { LinkedCardsManageModal } from './src/linked-cards-modal';
import { AnkiImportModal } from './src/import-modal';
import { AnkiRemoteConfigModal } from './src/remote-modal';
import { RecentlySuspendedModal } from './src/suspended-modal';
import { parseDeckConfig, parsePastedAnkiText } from './src/parser';
import { buildAnkiTagQuery } from './src/card-html';
import { getAutoSync } from './src/auto-sync';
import {
	cacheDeck,
	clearCachedDecks,
	createCacheStore,
	getCachedDeckSource,
	isVaultDeck,
	listCachedDecks,
	syncCachedDeck,
	type MarkdownDeckConfig,
	type OfflineQuizStore,
	type QuizSource,
	type QuizSyncResult,
} from './src/cached';
import {
	findLinkedNotesForCard,
	getLinkedCardIdsForNote,
	linkTagToNote,
	syncNoteLinksWithSettings,
	unlinkAllCardsFromNote,
	unlinkCardFromNote,
} from './src/link-service';
import {
	AnkiEmbedSettings,
	DEFAULT_GAMEPAD_MAPPING,
	DEFAULT_KEYBOARD_MAPPING,
	DEFAULT_SETTINGS,
	DeckEmbedConfig,
	VIEW_TYPE_ANKI_EMBED,
} from './src/types';

export default class AnkiEmbedPlugin extends Plugin {
	settings!: AnkiEmbedSettings;
	client!: AnkiClient;

	async onload() {
		await this.loadSettings();

		this.client = new AnkiClient(this.settings.ankiConnectUrl, this.settings.apiKey);
		this.restartAutoSyncTimer();

		this.registerView(
			VIEW_TYPE_ANKI_EMBED,
			(leaf) =>
				new AnkiView(
					leaf,
					this.client,
					() => this.settings,
					async (updated) => {
						await this.saveData(updated);
					}
				)
		);

		this.addSettingTab(new AnkiEmbedSettingTab(this.app, this));

		// Left Ribbon Action
		this.addRibbonIcon('layers', 'Open Anki review in full view', () => {
			const view = this.app.workspace.activeEditor;
			if (view && view.editor) {
				new DeckSelectModal(this.app, this.client, (deckName: string) => {
					const cursor = view.editor?.getCursor();
					if (cursor) {
						const codeBlock = `\`\`\`anki\ndeck: ${deckName}\n\`\`\`\n`;
						view.editor?.replaceRange(codeBlock, cursor);
					}
				}).open();
			} else {
				void this.activateView();
			}
		});

		// On paste: wrap anki:// links in an ```anki code block
		this.addCommand({
			id: 'cache-deck-offline',
			name: 'Cache Anki deck for offline use',
			callback: () => {
				new DeckSelectModal(this.app, this.client, (deck) => {
					void (async () => {
						new Notice(`Caching "${deck}"…`);
						try {
							const res = await cacheDeck(this.app, this.client, this.cacheStore(), this.markdownCacheConfig(), deck);
							new Notice(
								res.isMarkdown
									? `"${deck}" is already a markdown cached deck (${res.count} cards)`
									: `Cached ${res.count} cards from "${deck}"`
							);
						} catch (e) {
							new Notice(`Could not cache deck: ${(e as Error).message}`);
						}
					})();
				}).open();
			},
		});

		this.addCommand({
			id: 'sync-cached-deck',
			name: 'Sync cached deck with Anki',
			callback: () => {
				void (async () => {
					const { all } = await listCachedDecks(this.app, this.cacheStore(), this.markdownCacheConfig());
					if (!all.length) {
						new Notice('No cached decks yet — run "Cache deck for offline review" or add markdown cards');
						return;
					}
					const syncOne = async (deck: string) => {
						try {
							const res = await this.syncCachedDeck(deck);
							new Notice(`Synced "${deck}": ${res.pushed} pushed${res.conflict ? `, ${res.conflict} conflict(s)` : ''}`);
						} catch (e) {
							new Notice(`Sync failed: ${(e as Error).message}`);
						}
					};
					if (all.length === 1 && all[0]) {
						await syncOne(all[0]);
						return;
					}
					class CachedDeckPickModal extends SuggestModal<string> {
						constructor(app: App, private readonly items: string[], private readonly onPick: (d: string) => void) {
							super(app);
							this.setPlaceholder('Choose a cached deck to sync…');
						}
						getSuggestions(q: string): string[] {
							const l = q.toLowerCase();
							return this.items.filter((d) => d.toLowerCase().includes(l));
						}
						renderSuggestion(d: string, el: HTMLElement): void {
							el.createDiv({ text: d });
						}
						onChooseSuggestion(d: string): void {
							this.onPick(d);
						}
					}
					new CachedDeckPickModal(this.app, all, (deck) => {
						void syncOne(deck);
					}).open();
				})();
			},
		});

		this.addCommand({
			id: 'clear-cached-decks',
			name: 'Clear cached Anki decks',
			callback: () => {
				void (async () => {
					await clearCachedDecks(this.cacheStore());
					new Notice('Cached decks cleared');
				})();
			},
		});

		this.registerEvent(
			this.app.workspace.on('editor-paste', (evt: ClipboardEvent, editor: Editor) => {
				if (evt.defaultPrevented) return;

				const line = editor.getCursor().line;
				const lineText = editor.getLine(line).trim();
				if (lineText !== '') return;

				const pastedTextRaw = evt.clipboardData?.getData('text/plain') ?? '';
				const parsed = parsePastedAnkiText(pastedTextRaw);
				if (!parsed) return;

				evt.preventDefault();

				const codeBlock = `\`\`\`anki\ndeck: ${parsed.deckName}\n\`\`\``;
				editor.replaceRange(codeBlock, { line, ch: 0 }, { line, ch: lineText.length });
				editor.setCursor({ line: line + 2, ch: 3 });
			})
		);

		// Register Code Block Processors: ```anki and ```anki-embed
		const renderCodeBlock = (source: string, el: HTMLElement) => {
			const config = parseDeckConfig(source);
			const player = new DeckPlayer(
				el,
				config,
				this.client,
				this.settings,
				(cfg) => {
					void this.activateView(cfg);
				},
				false,
				undefined,
				this.app,
				async (updated) => {
					await this.saveData(updated);
				}
			);
			void player.init();
		};

		this.registerMarkdownCodeBlockProcessor('anki', renderCodeBlock);
		this.registerMarkdownCodeBlockProcessor('anki-embed', renderCodeBlock);

		// Register obsidian:// protocol handlers for clickable card links
		this.registerObsidianProtocolHandler('anki-card', (params) => {
			const cardId = params['cardId'] || params['card'] || params['cid'];
			const action = params['action'];
			if (cardId) {
				const num = Number.parseInt(cardId, 10);
				if (!Number.isNaN(num) && num > 0) {
					if (action === 'unlink') {
						const filePath = params['file'];
						const target = filePath ? this.app.vault.getAbstractFileByPath(filePath) : this.app.workspace.getActiveFile();
						if (target instanceof TFile) {
							void this.unlinkCardFromNote(target, num);
							return;
						}
					}
					void this.activateView({ card: num, cardId: num, query: `cid:${num}`, select: false, live: false });
				}
			}
		});

		this.registerObsidianProtocolHandler('anki-embed', (params) => {
			const cardId = params['cardId'] || params['card'] || params['cid'];
			if (cardId) {
				const num = Number.parseInt(cardId, 10);
				if (!Number.isNaN(num) && num > 0) {
					void this.activateView({ card: num, cardId: num, query: `cid:${num}`, select: false, live: false });
				}
			} else if (params['deck']) {
				void this.activateView({ deck: params['deck'], select: false });
			}
		});

		// Commands
		this.addCommand({
			id: 'open-anki-review-in-full-view',
			name: 'Open Anki review in full view',
			callback: () => {
				void this.activateView();
			},
		});

		this.addCommand({
			id: 'toggle-anki-fullscreen-review',
			name: 'Toggle Anki fullscreen review mode',
			callback: () => {
				const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_ANKI_EMBED);
				for (const leaf of leaves) {
					if (leaf.view instanceof AnkiView) {
						leaf.view.toggleAnkiFullscreen();
						return;
					}
				}
				void this.activateView().then(() => {
					const activeLeaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_ANKI_EMBED);
					for (const leaf of activeLeaves) {
						if (leaf.view instanceof AnkiView) {
							leaf.view.toggleAnkiFullscreen(true);
						}
					}
				});
			},
		});

		this.addCommand({
			id: 'open-anki-deck-in-full-view',
			name: 'Open Anki deck in full view',
			callback: () => {
				new DeckSelectModal(this.app, this.client, (deckName: string) => {
					void this.activateView({ deck: deckName });
				}).open();
			},
		});

		this.addCommand({
			id: 'reset-anki-view-to-deck-selection',
			name: 'Reset Anki view to deck selection',
			callback: () => {
				const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_ANKI_EMBED);
				for (const leaf of leaves) {
					if (leaf.view instanceof AnkiView) {
						leaf.view.resetView();
					}
				}
			},
		});

		this.addCommand({
			id: 'insert-anki-deck-embed',
			name: 'Insert Anki deck embed',
			editorCallback: (editor: Editor) => {
				new DeckSelectModal(this.app, this.client, (deckName: string) => {
					const cursor = editor.getCursor();
					const codeBlock = `\`\`\`anki\ndeck: ${deckName}\n\`\`\`\n`;
					editor.replaceRange(codeBlock, cursor);
				}).open();
			},
		});

		this.addCommand({
			id: 'insert-interactive-anki-picker',
			name: 'Insert interactive Anki deck picker',
			editorCallback: (editor: Editor) => {
				const cursor = editor.getCursor();
				const codeBlock = '```anki\nselect: true\n```\n';
				editor.replaceRange(codeBlock, cursor);
			},
		});

		this.addCommand({
			id: 'sync-anki-collection',
			name: 'Sync Anki with AnkiWeb',
			callback: async () => {
				try {
					await this.client.sync();
					new Notice('✅ Anki collection synchronized successfully');
				} catch (err: unknown) {
					const msg = err instanceof Error ? err.message : String(err);
					new Notice(`❌ Anki sync error: ${msg}`);
				}
			},
		});

		this.addCommand({
			id: 'test-ankiconnect-connection',
			name: 'Test AnkiConnect connection',
			callback: async () => {
				try {
					const version = await this.client.testConnection();
					new Notice(`✅ Connected to ankiconnect (v${version})`);
				} catch (err: unknown) {
					const msg = err instanceof Error ? err.message : String(err);
					new Notice(`❌ AnkiConnect error: ${msg}`);
				}
			},
		});

		this.addCommand({
			id: 'import-anki-notes',
			name: 'Import Anki notes from CSV/tsv',
			callback: () => {
				new AnkiImportModal(this.app, this.client).open();
			},
		});

		this.addCommand({
			id: 'customize-anki-remote',
			name: 'Customize Anki remote and controller buttons',
			callback: () => {
				new AnkiRemoteConfigModal(this.app, this).open();
			},
		});

		this.addCommand({
			id: 'link-anki-tag-to-current-note',
			name: 'Link Anki tag to current note',
			callback: () => {
				const activeFile = this.app.workspace.getActiveFile();
				if (!activeFile) {
					new Notice('Please open a note first to link an Anki tag.');
					return;
				}
				new TagSelectModal(this.app, this.client, (tag: string) => {
					void this.linkTagToNote(activeFile, tag);
				}).open();
			},
		});

		this.addCommand({
			id: 'insert-anki-tag-at-cursor',
			name: 'Insert Anki tag into editor',
			editorCallback: (editor: Editor) => {
				new TagSelectModal(this.app, this.client, (tag: string) => {
					const cursor = editor.getCursor();
					editor.replaceRange(`#anki/${tag} `, cursor);
				}).open();
			},
		});

		this.addCommand({
			id: 'search-and-copy-anki-tag',
			name: 'Search and copy Anki tag',
			callback: () => {
				new TagSelectModal(this.app, this.client, (tag: string) => {
					void navigator.clipboard.writeText(`anki-tags: ["${tag}"]`).then(() => {
						new Notice(`Copied "anki-tags: ["${tag}"]" to clipboard`);
					});
				}).open();
			},
		});

		this.addCommand({
			id: 'manage-linked-anki-cards',
			name: 'Manage linked Anki cards for active note',
			callback: () => {
				const activeFile = this.app.workspace.getActiveFile();
				if (!activeFile) {
					new Notice('Please open a note first to manage linked Anki cards.');
					return;
				}
				void this.openLinkedCardsModal(activeFile);
			},
		});

		this.addCommand({
			id: 'recently-suspended-cards',
			name: 'Recently suspended cards (unsuspend)',
			callback: () => {
				new RecentlySuspendedModal(this.app, this.client).open();
			},
		});

		this.addCommand({
			id: 'unlink-anki-cards-from-note',
			name: 'Unlink Anki cards from active note',
			callback: () => {
				const activeFile = this.app.workspace.getActiveFile();
				if (!activeFile) {
					new Notice('Please open a note first to unlink Anki cards.');
					return;
				}
				void this.openLinkedCardsModal(activeFile);
			},
		});

		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file) => {
				if (file instanceof TFile && file.extension === 'md') {
					menu.addItem((item) => {
						item.setTitle('Manage linked Anki cards')
							.setIcon('link')
							.onClick(() => {
								void this.openLinkedCardsModal(file);
							});
					});
				}
			})
		);

		this.registerEvent(
			this.app.workspace.on('editor-menu', (menu, _editor, info) => {
				const file = info.file;
				if (file instanceof TFile && file.extension === 'md') {
					menu.addItem((item) => {
						item.setTitle('Manage linked Anki cards')
							.setIcon('link')
							.onClick(() => {
								void this.openLinkedCardsModal(file);
							});
					});
				}
			})
		);

		this.registerEvent(
			this.app.metadataCache.on('changed', (file) => {
				if (file instanceof TFile && file.extension === 'md') {
					void this.handleNoteMetadataChanged(file);
				}
			})
		);

		// Click on a linked card chip in Properties to open that card in Anki review
		this.registerDomEvent(document, 'click', (evt: MouseEvent) => {
			const target = evt.target as HTMLElement | null;
			if (!target) return;

			// Strictly only trigger when clicking directly on the pill content (avoid remove button)
			if (target.closest('.multi-select-pill-remove-button')) return;
			const pill = target.closest<HTMLElement>('.multi-select-pill');
			const pillContent = target.closest<HTMLElement>('.multi-select-pill-content') ?? pill?.querySelector<HTMLElement>('.multi-select-pill-content');
			if (!pillContent) return;

			// Ensure it is inside a card-linking property
			const propEl = pillContent.closest<HTMLElement>('.metadata-property');
			if (!propEl) return;

			const key = propEl.getAttribute('data-property-key');
			const cardKeys = [
				'linked-cards',
				'linked-card',
				'linkedCards',
				'linkedCard',
				'linked_cards',
				'linked_card',
				'anki-cards',
				'anki-card-id',
				'anki-card',
			];
			const tagKeys = [
				'anki-tags',
				'anki-tag',
				'anki_tags',
				'anki_tag',
				'ankitags',
				'ankitag',
			];
			if (!key) return;

			const normKey = key.toLowerCase().trim();
			const isTagKey = tagKeys.includes(normKey);
			const isNativeTagKey = normKey === 'tags' || normKey === 'tag';

			if (cardKeys.includes(normKey)) {
				const match = pillContent.textContent?.match(/\b(\d{8,})\b/);
				if (match?.[1]) {
					const cardId = Number.parseInt(match[1], 10);
					if (!Number.isNaN(cardId) && cardId > 0) {
						evt.preventDefault();
						evt.stopPropagation();
						void this.activateView({ card: cardId, cardId, query: `cid:${cardId}`, select: false, live: false });
					}
				}
			} else if (isTagKey || isNativeTagKey) {
				const inputEl = pillContent.querySelector<HTMLInputElement>('input');
				const rawTag = (inputEl ? inputEl.value : pillContent.textContent)?.trim() ?? '';
				if (isNativeTagKey && !/^(?:#?\s*anki[-_/::])/i.test(rawTag)) {
					return;
				}
				const query = buildAnkiTagQuery(rawTag);
				if (query) {
					evt.preventDefault();
					evt.stopPropagation();
					void this.activateView({ query, select: false, live: false, excludeSuspended: false });
				}
			}
		});
	}

	private async handleNoteMetadataChanged(file: TFile): Promise<void> {
		const modified = await syncNoteLinksWithSettings(this.app, file, this.settings, async (s) => {
			await this.saveData(s);
		});
		if (modified) {
			const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_ANKI_EMBED);
			for (const leaf of leaves) {
				if (leaf.view instanceof AnkiView) {
					leaf.view.invalidateLinksCache();
				}
			}
		}
	}

	async getLinkedCardIdsForNote(file: TFile): Promise<number[]> {
		return getLinkedCardIdsForNote(this.app, file, this.settings, async (s) => {
			await this.saveData(s);
		});
	}

	async unlinkCardFromNote(file: TFile, cardId: number): Promise<void> {
		await unlinkCardFromNote(this.app, file, cardId, this.settings, async (s) => {
			await this.saveData(s);
		});
		new Notice(`Unlinked card ${cardId} from "${file.basename}"`);
	}

	async unlinkAllCardsFromNote(file: TFile): Promise<void> {
		const cardIds = await this.getLinkedCardIdsForNote(file);
		await unlinkAllCardsFromNote(this.app, file, cardIds, this.settings, async (s) => {
			await this.saveData(s);
		});
		new Notice(`Unlinked ${cardIds.length} card(s) from "${file.basename}"`);
	}

	async openLinkedCardsModal(file: TFile): Promise<void> {
		const cardIds = await this.getLinkedCardIdsForNote(file);
		if (cardIds.length === 0) {
			new Notice(`No Anki cards linked to "${file.basename}".`);
			return;
		}

		new LinkedCardsManageModal(
			this.app,
			this.client,
			file,
			cardIds,
			(cardId) => {
				void this.activateView({ card: cardId, cardId, query: `cid:${cardId}`, select: false, live: false });
			},
			async (cardId) => {
				await this.unlinkCardFromNote(file, cardId);
			},
			async () => {
				await this.unlinkAllCardsFromNote(file);
			}
		).open();
	}

	async linkTagToNote(file: TFile, tag: string): Promise<void> {
		try {
			await linkTagToNote(this.app, file, tag);
			new Notice(`Linked Anki tag "${tag}" to "${file.basename}"`);
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err);
			new Notice(`Failed to link tag: ${msg}`);
		}
	}

	async activateView(config?: DeckEmbedConfig, newTab: boolean = true): Promise<AnkiView> {
		if (config && (config.card !== undefined || config.cardId !== undefined || config.query !== undefined) && config.live === undefined) {
			config.live = false;
		}
		let leaf: WorkspaceLeaf | null = null;
		if (!newTab) {
			const existingLeaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_ANKI_EMBED);
			if (existingLeaves.length > 0 && existingLeaves[0]) {
				leaf = existingLeaves[0];
			}
		}

		if (!leaf) {
			leaf = this.app.workspace.getLeaf('tab');
		}

		await leaf.setViewState({
			type: VIEW_TYPE_ANKI_EMBED,
			active: true,
			state: config ?? { select: true },
		});

		await this.app.workspace.revealLeaf(leaf);
		return leaf.view as AnkiView;
	}

	private autoSyncTimer: number | null = null;
	private autoSyncFailureShown = false;

	/** (Re)start the interval sync from the current setting. */
	restartAutoSyncTimer(): void {
		if (this.autoSyncTimer !== null) {
			window.clearInterval(this.autoSyncTimer);
			this.autoSyncTimer = null;
		}
		const minutes = this.settings.autoSyncIntervalMinutes;
		if (!minutes || minutes <= 0) return;
		this.autoSyncTimer = window.setInterval(() => {
			void (async () => {
				const sync = getAutoSync(this.client);
				const result = await sync.sync({ skipIfReviewing: true });
				if (result === 'failed' && !this.autoSyncFailureShown) {
					// Once per run of failures, so an offline Anki doesn't spam notices.
					this.autoSyncFailureShown = true;
					new Notice(`Anki auto-sync failed: ${sync.lastError ?? 'unknown error'}`);
				} else if (result === 'synced') {
					this.autoSyncFailureShown = false;
				}
			})();
		}, minutes * 60_000);
		this.registerInterval(this.autoSyncTimer);
	}

	markdownCacheConfig(): MarkdownDeckConfig {
		return {
			root: this.settings.markdownQuizRoot || '',
			deckPrefix: this.settings.markdownQuizDeckPrefix || '',
			tag: 'quiz',
		};
	}

	cacheStore(): OfflineQuizStore {
		if (!this.settings.deviceId) {
			this.settings.deviceId = `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
			void this.saveData(this.settings);
		}
		return createCacheStore(this.app.vault.adapter, this.settings.deviceId);
	}

	async listCachedDecks(): Promise<string[]> {
		return (await listCachedDecks(this.app, this.cacheStore(), this.markdownCacheConfig())).all;
	}

	async listVaultCachedDecks(): Promise<string[]> {
		return (await listCachedDecks(this.app, this.cacheStore(), this.markdownCacheConfig())).vault;
	}

	async isVaultCachedDeck(deck: string): Promise<boolean> {
		const vault = await this.listVaultCachedDecks();
		const prefix = (this.settings.markdownQuizDeckPrefix || '').trim();
		return isVaultDeck(deck, vault) || (!!prefix && (deck === prefix || deck.startsWith(prefix + '::')));
	}

	async getCachedDeckSource(deck: string, online = false): Promise<QuizSource> {
		return await getCachedDeckSource(
			this.app,
			this.client,
			this.cacheStore(),
			this.markdownCacheConfig(),
			deck,
			this.settings.deviceId || 'anki',
			online
		);
	}

	async syncCachedDeck(deck: string): Promise<QuizSyncResult> {
		return await syncCachedDeck(
			this.app,
			this.client,
			this.cacheStore(),
			this.markdownCacheConfig(),
			deck,
			this.settings.deviceId || 'anki'
		);
	}

	/** Public helper for external plugins/scripts to resolve linked notes for a card. */
	getLinkedNotesForCard(opts: { cardId?: number; cardTags: string[]; sourcePath?: string }): TFile[] {
		const linked = findLinkedNotesForCard(this.app, this.settings, {
			...opts,
			scanBacklinks: Boolean(this.settings.enableBacklinks && this.settings.enableCardLinks),
			scanTagLinks: Boolean(this.settings.enableTagLinks && this.settings.enableCardLinks),
		});
		return [...linked.explicit, ...linked.tagLinks.map((t) => t.file), ...linked.backlinks];
	}

	async loadSettings() {
		const storedSettings = (await this.loadData()) as Partial<AnkiEmbedSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, storedSettings ?? {});
		let repaired = false;

		if (typeof this.settings.ankiConnectUrl !== 'string') {
			this.settings.ankiConnectUrl = DEFAULT_SETTINGS.ankiConnectUrl;
			repaired = true;
		}
		if (typeof this.settings.apiKey !== 'string') {
			this.settings.apiKey = DEFAULT_SETTINGS.apiKey;
			repaired = true;
		}
		if (!Number.isInteger(this.settings.defaultLimit) || this.settings.defaultLimit <= 0) {
			this.settings.defaultLimit = DEFAULT_SETTINGS.defaultLimit;
			repaired = true;
		}
		if (!['all', 'due', 'new', 'due+new'].includes(this.settings.defaultFilter)) {
			this.settings.defaultFilter = DEFAULT_SETTINGS.defaultFilter;
			repaired = true;
		}
		if (typeof this.settings.randomizeCards !== 'boolean') {
			this.settings.randomizeCards = DEFAULT_SETTINGS.randomizeCards;
			repaired = true;
		}
		if (typeof this.settings.minCardHeight !== 'string') {
			this.settings.minCardHeight = DEFAULT_SETTINGS.minCardHeight;
			repaired = true;
		}
		if (typeof this.settings.useCustomAnkiConnect !== 'boolean') {
			this.settings.useCustomAnkiConnect = DEFAULT_SETTINGS.useCustomAnkiConnect;
			repaired = true;
		}
		if (typeof this.settings.useCardStyles !== 'boolean') {
			this.settings.useCardStyles = DEFAULT_SETTINGS.useCardStyles;
			repaired = true;
		}
		if (typeof this.settings.liveSync !== 'boolean') {
			this.settings.liveSync = DEFAULT_SETTINGS.liveSync;
			repaired = true;
		}
		if (typeof this.settings.excludeSuspended !== 'boolean') {
			this.settings.excludeSuspended = DEFAULT_SETTINGS.excludeSuspended;
			repaired = true;
		}
		if (!['reviews-first', 'random', 'default'].includes(this.settings.cardOrder)) {
			this.settings.cardOrder = DEFAULT_SETTINGS.cardOrder;
			repaired = true;
		}
		if (typeof this.settings.showCardCounts !== 'boolean') {
			this.settings.showCardCounts = DEFAULT_SETTINGS.showCardCounts;
			repaired = true;
		}
		if (typeof this.settings.showHeatmap !== 'boolean') {
			this.settings.showHeatmap = DEFAULT_SETTINGS.showHeatmap;
			repaired = true;
		}
		if (typeof this.settings.enableCardTimer !== 'boolean') {
			this.settings.enableCardTimer = DEFAULT_SETTINGS.enableCardTimer;
			repaired = true;
		}
		if (typeof this.settings.timerWarningSeconds !== 'number' || this.settings.timerWarningSeconds <= 0) {
			this.settings.timerWarningSeconds = DEFAULT_SETTINGS.timerWarningSeconds;
			repaired = true;
		}
		if (typeof this.settings.showTaskNotesPomodoro !== 'boolean') {
			this.settings.showTaskNotesPomodoro = DEFAULT_SETTINGS.showTaskNotesPomodoro;
			repaired = true;
		}
		if (typeof this.settings.timerLimitSeconds !== 'number' || this.settings.timerLimitSeconds <= 0) {
			this.settings.timerLimitSeconds = DEFAULT_SETTINGS.timerLimitSeconds;
			repaired = true;
		}
		if (typeof this.settings.enableRatingFlash !== 'boolean') {
			this.settings.enableRatingFlash = DEFAULT_SETTINGS.enableRatingFlash;
			repaired = true;
		}
		if (typeof this.settings.ratingFlashDurationMs !== 'number' || this.settings.ratingFlashDurationMs < 0) {
			this.settings.ratingFlashDurationMs = DEFAULT_SETTINGS.ratingFlashDurationMs;
			repaired = true;
		}
		if (typeof this.settings.ratingFlashTransitionMs !== 'number' || this.settings.ratingFlashTransitionMs < 0) {
			this.settings.ratingFlashTransitionMs = DEFAULT_SETTINGS.ratingFlashTransitionMs;
			repaired = true;
		}
		if (!['daily', 'custom'].includes(this.settings.cardAppendTarget)) {
			this.settings.cardAppendTarget = DEFAULT_SETTINGS.cardAppendTarget;
			repaired = true;
		}
		if (typeof this.settings.cardAppendCustomPath !== 'string') {
			this.settings.cardAppendCustomPath = DEFAULT_SETTINGS.cardAppendCustomPath;
			repaired = true;
		}
		if (typeof this.settings.cardAppendHeading !== 'string') {
			this.settings.cardAppendHeading = DEFAULT_SETTINGS.cardAppendHeading;
			repaired = true;
		}
		if (typeof this.settings.cardFontScale !== 'number' || this.settings.cardFontScale <= 0) {
			this.settings.cardFontScale = DEFAULT_SETTINGS.cardFontScale;
			repaired = true;
		}
		if (typeof this.settings.autoSyncIntervalMinutes !== 'number' || !(this.settings.autoSyncIntervalMinutes >= 0)) {
			this.settings.autoSyncIntervalMinutes = DEFAULT_SETTINGS.autoSyncIntervalMinutes;
			repaired = true;
		}
		if (typeof this.settings.syncOnDeckOpen !== 'boolean') {
			this.settings.syncOnDeckOpen = DEFAULT_SETTINGS.syncOnDeckOpen;
			repaired = true;
		}
		if (typeof this.settings.openCreatedNoteSideBySide !== 'boolean') {
			this.settings.openCreatedNoteSideBySide = DEFAULT_SETTINGS.openCreatedNoteSideBySide;
			repaired = true;
		}
		if (typeof this.settings.enableGamepad !== 'boolean') {
			this.settings.enableGamepad = DEFAULT_SETTINGS.enableGamepad;
			repaired = true;
		}
		if (typeof this.settings.enableCardLinks !== 'boolean') {
			this.settings.enableCardLinks = DEFAULT_SETTINGS.enableCardLinks;
			repaired = true;
		}
		if (typeof this.settings.enableBacklinks !== 'boolean') {
			this.settings.enableBacklinks = DEFAULT_SETTINGS.enableBacklinks;
			repaired = true;
		}
		if (typeof this.settings.enableTagLinks !== 'boolean') {
			this.settings.enableTagLinks = DEFAULT_SETTINGS.enableTagLinks;
			repaired = true;
		}
		if (typeof this.settings.autoLinkExportedCard !== 'boolean') {
			this.settings.autoLinkExportedCard = DEFAULT_SETTINGS.autoLinkExportedCard;
			repaired = true;
		}
		if (typeof this.settings.cardExportFolder !== 'string') {
			this.settings.cardExportFolder = DEFAULT_SETTINGS.cardExportFolder;
			repaired = true;
		}
		if (typeof this.settings.enableLearningMode !== 'boolean') {
			this.settings.enableLearningMode = DEFAULT_SETTINGS.enableLearningMode;
			repaired = true;
		}
		if (!['due-new-future', 'due-future-new'].includes(this.settings.learningOrder)) {
			this.settings.learningOrder = DEFAULT_SETTINGS.learningOrder;
			repaired = true;
		}
		if (!this.settings.gamepadMapping || typeof this.settings.gamepadMapping !== 'object') {
			this.settings.gamepadMapping = Object.assign({}, DEFAULT_GAMEPAD_MAPPING);
			repaired = true;
		}
		if (!this.settings.keyboardMapping || typeof this.settings.keyboardMapping !== 'object') {
			this.settings.keyboardMapping = Object.assign({}, DEFAULT_KEYBOARD_MAPPING);
			repaired = true;
		} else if (!('Tab' in this.settings.keyboardMapping)) {
			// existing installs predate the Tab shortcut: pause/resume the card timer
			this.settings.keyboardMapping.Tab = 'toggle_timer';
			repaired = true;
		}

		if (repaired) {
			await this.saveData(this.settings);
		}
	}
}

class AnkiEmbedSettingTab extends PluginSettingTab {
	plugin: AnkiEmbedPlugin;

	constructor(app: App, plugin: AnkiEmbedPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				type: 'group',
				heading: 'Deck display',
				items: [
					{
						name: 'AnkiConnect URL',
						desc: 'The AnkiConnect endpoint address.',
						control: {
							type: 'text',
							key: 'ankiConnectUrl',
							placeholder: 'http://127.0.0.1:8765',
						},
					},
					{
						name: 'Use custom AnkiConnect',
						desc: 'Enable this if you are using the devsdocs/anki-connect fork. Enables time-tracking for answers.',
						control: {
							type: 'toggle',
							key: 'useCustomAnkiConnect',
							defaultValue: DEFAULT_SETTINGS.useCustomAnkiConnect,
						},
					},
					{
						name: 'API key',
						desc: 'Set this if you configured an API key in AnkiConnect.',
						control: {
							type: 'text',
							key: 'apiKey',
							placeholder: 'Leave blank if none',
						},
					},
					{
						name: 'Auto-sync interval (minutes)',
						desc: 'Sync your Anki collection with AnkiWeb every this many minutes. Skipped while Anki desktop is in the middle of a review. Set to 0 to turn off.',
						control: {
							type: 'number',
							key: 'autoSyncIntervalMinutes',
							defaultValue: DEFAULT_SETTINGS.autoSyncIntervalMinutes,
							placeholder: '0',
							min: 0,
							step: 1,
							validate: (value: number) =>
								Number.isInteger(value) && value >= 0 ? undefined : 'Enter 0 or a positive whole number.',
						},
					},
					{
						name: 'Sync when opening a deck',
						desc: 'Sync your Anki collection with AnkiWeb before a deck session starts, so you review the latest cards.',
						control: {
							type: 'toggle',
							key: 'syncOnDeckOpen',
							defaultValue: DEFAULT_SETTINGS.syncOnDeckOpen,
						},
					},
					{
						name: 'Default card limit',
						desc: 'Maximum number of cards to load per session if not specified in code block.',
						control: {
							type: 'number',
							key: 'defaultLimit',
							defaultValue: DEFAULT_SETTINGS.defaultLimit,
							placeholder: String(DEFAULT_SETTINGS.defaultLimit),
							min: 1,
							step: 1,
							validate: (value: number) =>
								Number.isInteger(value) && value > 0 ? undefined : 'Enter a positive whole number.',
						},
					},
					{
						name: 'Default card filter',
						desc: 'Which cards to show by default.',
						control: {
							type: 'dropdown',
							key: 'defaultFilter',
							defaultValue: DEFAULT_SETTINGS.defaultFilter,
							options: {
								all: 'All cards',
								'due+new': 'Due and new cards',
								due: 'Due cards only',
								new: 'New cards only',
							},
						},
					},
					{
						name: 'Card study order',
						desc: 'Determine which cards appear first in review sessions.',
						control: {
							type: 'dropdown',
							key: 'cardOrder',
							defaultValue: DEFAULT_SETTINGS.cardOrder,
							options: {
								'reviews-first': 'Reviews first (due reviews before new cards)',
								random: 'Randomized mix',
								default: 'Deck order',
							},
						},
					},
					{
						name: 'Enable learning mode',
						desc: 'Actively re-queue learning cards on rating and prioritize cards by Anki due status.',
						control: {
							type: 'toggle',
							key: 'enableLearningMode',
							defaultValue: DEFAULT_SETTINGS.enableLearningMode,
						},
					},
					{
						name: 'Learning mode card order',
						desc: 'Choose whether new cards or future review cards are presented after due cards in learning mode.',
						control: {
							type: 'dropdown',
							key: 'learningOrder',
							defaultValue: DEFAULT_SETTINGS.learningOrder,
							options: {
								'due-new-future': 'Due > New > Future reviews (Default)',
								'due-future-new': 'Due > Future reviews > New',
							},
						},
					},
					{
						name: 'Exclude suspended cards',
						desc: 'Automatically exclude suspended cards (-is:suspended) from study sessions.',
						control: {
							type: 'toggle',
							key: 'excludeSuspended',
							defaultValue: DEFAULT_SETTINGS.excludeSuspended,
						},
					},
					{
						name: 'Show card counts (New, Learn, Review)',
						desc: 'Display the remaining new, learning, and review card counts at the bottom of the card like in Anki desktop.',
						control: {
							type: 'toggle',
							key: 'showCardCounts',
							defaultValue: DEFAULT_SETTINGS.showCardCounts,
						},
					},
					{
						name: 'Show review heatmap',
						desc: 'Display an Anki review activity heatmap on the deck selection screen.',
						control: {
							type: 'toggle',
							key: 'showHeatmap',
							defaultValue: DEFAULT_SETTINGS.showHeatmap,
						},
					},
					{
						name: 'Enable card timer',
						desc: 'Show a timer on the review card tracking time spent, with warning and overtime states.',
						control: {
							type: 'toggle',
							key: 'enableCardTimer',
							defaultValue: DEFAULT_SETTINGS.enableCardTimer,
						},
					},
					{
						name: 'Show TaskNotes pomodoro timer',
						desc: 'Show the running TaskNotes pomodoro (focus/break and remaining time) in the fullscreen review footer. Notifications and the status bar are hidden in Anki fullscreen, so this keeps the timer visible while reviewing.',
						control: {
							type: 'toggle',
							key: 'showTaskNotesPomodoro',
							defaultValue: DEFAULT_SETTINGS.showTaskNotesPomodoro,
						},
					},
					{
						name: 'Timer warning threshold (seconds)',
						desc: 'Time at which the timer turns yellow as a warning (default: 5s).',
						control: {
							type: 'slider',
							key: 'timerWarningSeconds',
							defaultValue: DEFAULT_SETTINGS.timerWarningSeconds,
							min: 1,
							max: 60,
							step: 1,
						},
					},
					{
						name: 'Timer limit threshold (seconds)',
						desc: 'Time at which the timer turns red and resets your streak (default: 10s).',
						control: {
							type: 'slider',
							key: 'timerLimitSeconds',
							defaultValue: DEFAULT_SETTINGS.timerLimitSeconds,
							min: 2,
							max: 120,
							step: 1,
						},
					},
					{
						name: 'Flash rating button on selection',
						desc: 'Briefly flash the selected rating button (Again, Hard, Good, Easy) for visual feedback when clicking, using keyboard, or using remote controls.',
						control: {
							type: 'toggle',
							key: 'enableRatingFlash',
							defaultValue: DEFAULT_SETTINGS.enableRatingFlash,
						},
					},
					{
						name: 'Rating button flash duration (ms)',
						desc: 'Duration to hold the button flash effect before advancing to the next card (default: 25ms). Set to 0 for no delay.',
						control: {
							type: 'slider',
							key: 'ratingFlashDurationMs',
							defaultValue: DEFAULT_SETTINGS.ratingFlashDurationMs,
							min: 0,
							max: 200,
							step: 5,
						},
					},
					{
						name: 'Rating button transition time (ms)',
						desc: 'Animation transition duration for the button flash effect (default: 20ms).',
						control: {
							type: 'slider',
							key: 'ratingFlashTransitionMs',
							defaultValue: DEFAULT_SETTINGS.ratingFlashTransitionMs,
							min: 0,
							max: 100,
							step: 5,
						},
					},
					{
						name: 'Card append destination',
						desc: 'Choose whether appending a card adds it to today\'s daily note or a specific custom note.',
						control: {
							type: 'dropdown',
							key: 'cardAppendTarget',
							defaultValue: DEFAULT_SETTINGS.cardAppendTarget,
							options: {
								daily: 'Today\'s daily note',
								custom: 'Custom note',
							},
						},
					},
					{
						name: 'Custom note path for appending',
						desc: 'Relative path in your vault where cards will be appended when target is set to custom (default: Anki Notes.md).',
						control: {
							type: 'text',
							key: 'cardAppendCustomPath',
							placeholder: 'Anki Notes.md',
						},
					},
					{
						name: 'Heading for appended cards',
						desc: 'Heading in the target note under which cards will be appended (leave blank to append at the end).',
						control: {
							type: 'text',
							key: 'cardAppendHeading',
							placeholder: '## Anki Reviews',
						},
					},
					{
						name: 'Card export folder',
						desc: 'Folder where newly created notes from Anki cards will be saved (leave blank to save in vault root).',
						control: {
							type: 'text',
							key: 'cardExportFolder',
							placeholder: 'e.g. Cards or Anki/Exported',
						},
					},
					{
						name: 'Enable card note linking',
						desc: 'Display the link button in card headers to link cards with Obsidian notes.',
						control: {
							type: 'toggle',
							key: 'enableCardLinks',
							defaultValue: DEFAULT_SETTINGS.enableCardLinks,
						},
					},
					{
						name: 'Enable backlinks detection',
						desc: 'Scan the vault for notes that mention or embed this card (backlinks). Requires card note linking to be enabled.',
						control: {
							type: 'toggle',
							key: 'enableBacklinks',
							defaultValue: DEFAULT_SETTINGS.enableBacklinks,
						},
					},
					{
						name: 'Enable tag-based note linking',
						desc: 'Automatically link cards to notes in your vault that share matching Anki tags (via anki-tags frontmatter or #anki/... tags).',
						control: {
							type: 'toggle',
							key: 'enableTagLinks',
							defaultValue: DEFAULT_SETTINGS.enableTagLinks,
						},
					},
					{
						name: 'Cached deck folder',
						desc: 'Optional folder of markdown notes used as cached decks (also scans Quiz/Decks/ and #quiz notes).',
						control: {
							type: 'text',
							key: 'markdownQuizRoot',
							placeholder: 'e.g. Courses',
						},
					},
					{
						name: 'Cached deck prefix',
						desc: 'Optional Anki deck prefix for markdown cached decks: folder course -> prefix::Course::Note.',
						control: {
							type: 'text',
							key: 'markdownQuizDeckPrefix',
							placeholder: 'e.g. Study',
						},
					},
					{
						name: 'Automatically link exported card notes',
						desc: 'Automatically link notes created or exported from Anki cards so they appear in backlinks and the links menu (enabled by default).',
						control: {
							type: 'toggle',
							key: 'autoLinkExportedCard',
							defaultValue: DEFAULT_SETTINGS.autoLinkExportedCard,
						},
					},
					{
						name: 'Open created notes side by side',
						desc: 'Open a note created from a card next to your review (in the side panel in Anki fullscreen) instead of in a new tab.',
						control: {
							type: 'toggle',
							key: 'openCreatedNoteSideBySide',
							defaultValue: DEFAULT_SETTINGS.openCreatedNoteSideBySide,
						},
					},
					{
						name: 'Enable Anki Remote and controller support',
						desc: 'Support gamepads, 8BitDo Micro/Zero 2, and Bluetooth remotes (ContAnki style) for rating, flipping, undoing, and suspending.',
						control: {
							type: 'toggle',
							key: 'enableGamepad',
							defaultValue: DEFAULT_SETTINGS.enableGamepad,
						},
					},
					{
						name: 'Customize remote controls and test buttons',
						desc: 'Test your connected gamepad or remote buttons in real time and customize review actions for each button.',
						action: () => {
							new AnkiRemoteConfigModal(this.app, this.plugin).open();
						},
					},
					{
						name: 'Randomize cards',
						desc: 'Shuffle card order for review sessions.',
						control: {
							type: 'toggle',
							key: 'randomizeCards',
							defaultValue: DEFAULT_SETTINGS.randomizeCards,
						},
					},
					{
						name: 'Use original Anki card styles',
						desc: 'Display cards using the original CSS styling from your Anki note types.',
						control: {
							type: 'toggle',
							key: 'useCardStyles',
							defaultValue: DEFAULT_SETTINGS.useCardStyles,
						},
					},
					{
						name: 'Card font size scale',
						desc: 'Scale card font size relative to the original Anki note styling (e.g. x1.1, x1.2 up to x2.5).',
						control: {
							type: 'dropdown',
							key: 'cardFontScale',
							defaultValue: '1',
							options: {
								'0.8': 'x0.8 (Smaller)',
								'0.9': 'x0.9',
								'1': 'x1.0 (Original size)',
								'1.1': 'x1.1',
								'1.2': 'x1.2',
								'1.3': 'x1.3',
								'1.4': 'x1.4',
								'1.5': 'x1.5',
								'1.6': 'x1.6',
								'1.7': 'x1.7',
								'1.8': 'x1.8',
								'1.9': 'x1.9',
								'2': 'x2.0 (Double)',
								'2.2': 'x2.2',
								'2.5': 'x2.5',
							},
						},
					},
					{
						name: 'Live mirror with Anki desktop reviewer',
						desc: 'Mirror the active review screen from the Anki desktop app. Answering in Obsidian advances Anki, and answering in Anki advances Obsidian.',
						control: {
							type: 'toggle',
							key: 'liveSync',
							defaultValue: DEFAULT_SETTINGS.liveSync,
						},
					},
					{
						name: 'Minimum card height',
						desc: 'Minimum height for the flashcard display area.',
						control: {
							type: 'text',
							key: 'minCardHeight',
							placeholder: DEFAULT_SETTINGS.minCardHeight,
						},
					},
				],
			},
		];
	}

	getControlValue(key: string): unknown {
		if (key === 'cardFontScale') {
			const val = this.plugin.settings.cardFontScale ?? 1.0;
			return String(val);
		}
		return super.getControlValue(key);
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		if (key === 'cardFontScale') {
			const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value));
			this.plugin.settings.cardFontScale = Number.isNaN(parsed) || parsed <= 0 ? 1.0 : parsed;
			await this.plugin.saveData(this.plugin.settings);
			return;
		}
		await super.setControlValue(key, value);
		if (key === 'ankiConnectUrl' || key === 'apiKey') {
			this.plugin.client.setConfig(this.plugin.settings.ankiConnectUrl, this.plugin.settings.apiKey);
		}
		if (key === 'autoSyncIntervalMinutes') {
			this.plugin.restartAutoSyncTimer();
		}
	}
}
