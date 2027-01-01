import { ItemView, TFile, TFolder, Vault, Component, type TAbstractFile, type WorkspaceLeaf } from 'obsidian';
import type { AdaptiveDebounceManager } from '../services/AdaptiveDebounceManager';
import type { CharacterManager } from '../services/CharacterManager';
import { ChapterSorter } from '../services/ChapterSorter';
import type { HomepageManager } from '../services/HomepageManager';
import type { LoreAppearanceSortDirection } from '../services/lore/LoreAppearanceAnalyzer';
import type { AccurateCountSettings } from '../types/settings';
import { VIEW_TYPES } from '../constants';
import { t } from '../i18n';
import type { CurrentBookContextPlugin } from '../utils/path';
import { getCurrentBookContext, findBookRoot, isLoreFileExplicitlyInStrictException } from '../utils/path';
import { LoreBoardRenderer, type LoreBoardCardsPlugin } from './components/LoreBoardRenderer';
import type { LoreCardSortKey } from './components/lore/LoreSortToolbar';
import { getLoreAliasesForBook, WorkbenchFilterIndex, rememberWorkbenchSearchHistory } from '../services/WorkbenchFilterIndex';
import {
	appendUniqueSearchTag,
	getSearchEffectiveTokens,
	renderWorkbenchSearchBar
} from './components/WorkbenchSearchBar';

export const LORE_OVERVIEW_VIEW_TYPE = VIEW_TYPES.LORE_OVERVIEW;

export type LoreOverviewCharacterManager = Pick<
	CharacterManager,
	| 'ensureInitialized'
	| 'getCharactersForBook'
	| 'getLoreEntriesInFileOrder'
	| 'findLoreFolder'
	| 'getCharacterFile'
	| 'moveLoreItem'
	| 'rebuildCache'
	| 'getLoreContent'
	| 'updateLoreContent'
	| 'getBookPathForFile'
> & Partial<Pick<CharacterManager, 'moveSingleFileLoreItem' | 'isSingleFileLoreEntry'>>;

export type LoreOverviewAdaptiveDebounceManager = Pick<AdaptiveDebounceManager, 'debounceFixed' | 'cancel'>;

export type LoreOverviewSettings = Pick<
	AccurateCountSettings,
	| 'workspaceFolders'
	| 'loreFolderName'
	| 'timeline'
	| 'foreshadowing'
	| 'novelInfo'
	| 'loreBoardActiveFile'
	| 'lorePopoverCollapse'
	| 'loreCardPreviewEnabled'
	| 'loreCardHoverPreview'
	| 'loreCardPreviewPersistent'
	| 'loreCardPreviewMaxCount'
> & Partial<Pick<AccurateCountSettings, 'enableStrictChapterMode' | 'strictChapterExceptions' | 'enableSmartChapterSort' | 'customSortOrder' | 'loreBoardState' | 'workbenchSearchHistory' | 'hoverCardDelays'>>;

export type LoreOverviewHomepageManager = Pick<HomepageManager, 'getNovelFolders' | 'getHomepageFilePath'>;

export interface LoreOverviewViewPlugin
	extends Omit<CurrentBookContextPlugin, 'settings' | 'homepageManager'>,
		LoreBoardCardsPlugin {
	characterManager: LoreOverviewCharacterManager;
	adaptiveDebounceManager: LoreOverviewAdaptiveDebounceManager;
	settings: LoreOverviewSettings;
	homepageManager?: LoreOverviewHomepageManager;
	saveSettings?: () => Promise<void>;
	getTrackedMarkdownFiles?: () => TFile[];
	isFileInStrictChapterException?: (file: TFile) => boolean;
}

/**
 * 设定一览侧面板视图
 * 将设定看板中的设定卡片原样抽出到侧边栏展示，支持分类 Tab/分组、卡片就地编辑与点击跳转定位
 */
export class LoreOverviewView extends ItemView {
	private static nextInstanceId: number = 1;
	private readonly instanceId: number = LoreOverviewView.nextInstanceId++;
	private readonly refreshDebounceKey: string = `lore-overview-refresh-${this.instanceId}`;

	private plugin: LoreOverviewViewPlugin;
	private currentBookPath: string | null = null;
	private container!: HTMLElement;
	private readonly filterIndex: WorkbenchFilterIndex;
	private loreFilterQuery: string = '';
	private loreFilterTags: string[] = [];
	private isImportantOnly: boolean = false;
	private activeFilePath: string = '';
	private sortKey: LoreCardSortKey = 'default';
	private sortDir: LoreAppearanceSortDirection = 'asc';
	private filterDebounceTimer: { win: Window; id: number } | null = null;
	private pendingFilterFocus: { start: number; end: number } | null = null;
	private pendingScrollRaf: { win: Window; id: number } | null = null;
	private pendingFocusRaf: { win: Window; id: number } | null = null;
	private currentRenderId: number = 0;
	private displayedComponent: Component | null = null;
	private isClosed: boolean = false;

	private scheduleRefresh(delay: number): void {
		if (this.isClosed) return;
		const win = this.container?.ownerDocument?.defaultView ?? this.contentEl?.ownerDocument?.defaultView ?? window;
		this.plugin.adaptiveDebounceManager.debounceFixed(this.refreshDebounceKey, () => {
			if (this.isClosed) return;
			void this.reloadBoard();
		}, delay, win);
	}

	constructor(leaf: WorkspaceLeaf, plugin: LoreOverviewViewPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.filterIndex = new WorkbenchFilterIndex(this.app);

		const isRelevantMarkdownPath = (path: string | undefined): boolean => {
			if (!path) return false;
			if (!this.currentBookPath || this.currentBookPath === '/') return true;
			const normBook = this.currentBookPath.replace(/^\/+|\/+$/g, '');
			if (path.startsWith(`${normBook}/`) || path === normBook) return true;
			const loreFolder = this.plugin.characterManager?.findLoreFolder?.(this.currentBookPath);
			if (loreFolder && path.startsWith(`${loreFolder.path}/`)) return true;
			return false;
		};

		// 监听 Vault 重命名与删除及元数据修改，失效缓存并刷新
		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
			this.filterIndex.invalidate(oldPath);
			this.filterIndex.invalidate(file.path);
			if (file instanceof TFile && file.extension === 'md' && (isRelevantMarkdownPath(file.path) || isRelevantMarkdownPath(oldPath))) {
				this.scheduleRefresh(500);
			}
		}));
		this.registerEvent(this.app.vault.on('delete', (file) => {
			this.filterIndex.invalidate(file.path);
			if (file instanceof TFile && file.extension === 'md' && isRelevantMarkdownPath(file.path)) {
				this.scheduleRefresh(500);
			}
		}));
		this.registerEvent(this.app.metadataCache.on('changed', (file) => {
			if (file instanceof TFile && file.extension === 'md') {
				this.filterIndex.invalidate(file.path);
			}
		}));

		// 监听设定缓存更新
		this.registerEvent(this.app.workspace.on('webnovel-workbench-lore-updated', () => {
			this.scheduleRefresh(300);
		}));

		// 监听活动文件变化，自动关联书籍目录
		this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => {
			const imm = this.plugin.immersiveModeManager;
			const isMobileImmersive = imm?.isMobileDataIsolationActive() ?? false;
			if (!isMobileImmersive && (!leaf || leaf.view.getViewType() !== 'markdown')) return;
			const file = isMobileImmersive
				? (imm?.getDataScopedMainFile() ?? null)
				: this.app.workspace.getActiveFile();
			if (!file) return;

			const homepagePath = this.plugin.homepageManager?.getHomepageFilePath();
			if (homepagePath && (file.path === homepagePath || file.name === '创作主页.md')) {
				return;
			}

			const bookRoot = findBookRoot(this.app, this.plugin, file, true);
			if (!bookRoot) return;
			if (bookRoot !== this.currentBookPath) {
				this.currentBookPath = bookRoot;
				this.activeFilePath = '';
				this.filterIndex.clear();
				this.currentRenderId++;
				void this.reloadBoard();
			}
		}));

		// 监听工作台书籍切换广播
		this.registerEvent(this.app.workspace.on('webnovel-workbench-book-changed', (bookPath: string) => {
			const folderStr = bookPath === '/' ? '/' : bookPath;
			if (folderStr && folderStr !== this.currentBookPath) {
				this.currentBookPath = folderStr;
				this.activeFilePath = '';
				this.filterIndex.clear();
				this.currentRenderId++;
				void this.reloadBoard();
			}
		}));
	}

	public async setBookPath(path: string): Promise<void> {
		if (this.currentBookPath !== path) {
			this.currentBookPath = path;
			this.activeFilePath = '';
			this.filterIndex.clear();
			this.currentRenderId++;
			await this.reloadBoard();
		}
	}

	getViewType(): string {
		return LORE_OVERVIEW_VIEW_TYPE;
	}

	getDisplayText(): string {
		return t('view.lore-overview');
	}

	getIcon(): string {
		return 'book-marked';
	}

	async onOpen() {
		this.isClosed = false;
		this.container = this.contentEl;
		this.container.empty();
		this.container.addClass('wn-lore-overview-container');
		this.container.addClass('wn-corkboard-container');
		const bookPath = getCurrentBookContext(this.app, this.plugin) || null;
		if (this.currentBookPath !== bookPath) {
			this.activeFilePath = '';
			this.filterIndex.clear();
		}
		this.currentBookPath = bookPath;
		await this.reloadBoard();
	}

	async onClose() {
		this.isClosed = true;
		this.currentRenderId++;
		this.plugin.adaptiveDebounceManager.cancel(this.refreshDebounceKey);
		this.clearFilterTimer();
		this.cancelPendingRafs();
		this.pendingFilterFocus = null;
		this.filterIndex.clear();
		if (this.displayedComponent) {
			this.displayedComponent.unload();
			this.displayedComponent = null;
		}
		this.contentEl.empty();
	}

	private clearFilterTimer(): void {
		if (this.filterDebounceTimer !== null) {
			this.filterDebounceTimer.win.clearTimeout(this.filterDebounceTimer.id);
			this.filterDebounceTimer = null;
		}
	}

	private cancelPendingRafs(): void {
		if (this.pendingScrollRaf !== null) {
			this.pendingScrollRaf.win.cancelAnimationFrame(this.pendingScrollRaf.id);
			this.pendingScrollRaf = null;
		}
		if (this.pendingFocusRaf !== null) {
			this.pendingFocusRaf.win.cancelAnimationFrame(this.pendingFocusRaf.id);
			this.pendingFocusRaf = null;
		}
	}

	public async reloadBoard(): Promise<void> {
		if (!this.container || this.isClosed) return;

		this.cancelPendingRafs();
		const renderId = ++this.currentRenderId;
		const win = this.container.ownerDocument.win as Window & typeof window;
		const buffer = win.createDiv();

		let scrollTop = 0;
		const boardLayout = this.container.querySelector('.wn-lore-board-layout');
		if (boardLayout) {
			scrollTop = (boardLayout as HTMLElement).scrollTop;
		} else {
			scrollTop = this.container.scrollTop;
		}

		if (!this.currentBookPath) {
			const emptyEl = buffer.createDiv('wn-corkboard-empty');
			emptyEl.setText(t('corkboard.no-book-open'));
			if (this.currentRenderId !== renderId || this.isClosed) return;
			const prevComponent = this.displayedComponent;
			this.swapBuffer(buffer);
			this.displayedComponent = null;
			prevComponent?.unload();
			return;
		}

		const normalizedBookPath = this.currentBookPath === '' ? '/' : this.currentBookPath;
		await this.plugin.characterManager.ensureInitialized();
		if (this.currentRenderId !== renderId || this.isClosed) return;
		const allCharacters = this.plugin.characterManager.getCharactersForBook(normalizedBookPath) || [];

		if (allCharacters.length === 0) {
			const emptyEl = buffer.createDiv('wn-corkboard-empty');
			emptyEl.setText(t('corkboard.no-lore'));
			if (this.currentRenderId !== renderId || this.isClosed) return;
			const prevComponent = this.displayedComponent;
			this.swapBuffer(buffer);
			this.displayedComponent = null;
			prevComponent?.unload();
			return;
		}

		let matchedLoreHeadings: ReadonlySet<string> | undefined;
		const effectiveTokens = getSearchEffectiveTokens(this.loreFilterTags, this.loreFilterQuery);
		const hasQuery = effectiveTokens.length > 0;
		const loreEntries = this.plugin.characterManager.getLoreEntriesInFileOrder(normalizedBookPath);
		const candidateEntries = this.isImportantOnly
			? loreEntries.filter(entry => Boolean(entry.important))
			: loreEntries;
		if (hasQuery) {
			matchedLoreHeadings = await this.filterIndex.filterLoreEntries(
				candidateEntries,
				getLoreAliasesForBook(this.plugin.characterManager, normalizedBookPath),
				effectiveTokens
			);
			if (this.currentRenderId !== renderId || this.isClosed) return;
		} else if (this.isImportantOnly) {
			matchedLoreHeadings = new Set(candidateEntries.map(entry => entry.heading));
		}

		this.renderFilterBar(
			buffer,
			matchedLoreHeadings?.size ?? loreEntries.length,
			loreEntries.length
		);

		const renderComponent = new Component();
		renderComponent.load();
		try {
			await LoreBoardRenderer.renderCards(
				buffer,
				this.app,
				this.plugin,
				normalizedBookPath,
				allCharacters,
				matchedLoreHeadings,
				() => { void this.reloadBoard(); },
				renderComponent,
				{
					getFiles: () => this.getEligibleChapterFiles(normalizedBookPath),
					bookPath: normalizedBookPath === '/' ? '' : normalizedBookPath,
					activeFilePath: this.activeFilePath,
					onActiveFileChange: (nextPath) => {
						this.activeFilePath = nextPath;
					},
					sortKey: this.sortKey,
					sortDir: this.sortDir,
					onSortChange: (nextKey, nextDir) => {
						this.sortKey = nextKey;
						this.sortDir = nextDir;
					}
				}
			);

			if (this.currentRenderId !== renderId || this.isClosed) {
				renderComponent.unload();
				return;
			}
			const prevComponent = this.displayedComponent;
			this.swapBuffer(buffer);
			this.displayedComponent = renderComponent;
			prevComponent?.unload();
			this.restorePendingFilterFocus(renderId);
		} catch (error) {
			renderComponent.unload();
			throw error;
		}

		if (this.pendingScrollRaf !== null) {
			this.pendingScrollRaf.win.cancelAnimationFrame(this.pendingScrollRaf.id);
			this.pendingScrollRaf = null;
		}

		const scrollWin = this.container?.ownerDocument?.defaultView ?? window;
		if (typeof scrollWin.requestAnimationFrame === 'function') {
			const rafEntry = { win: scrollWin, id: 0 };
			this.pendingScrollRaf = rafEntry;
			rafEntry.id = scrollWin.requestAnimationFrame(() => {
				if (this.pendingScrollRaf === rafEntry) {
					this.pendingScrollRaf = null;
				}
				if (this.isClosed || this.currentRenderId !== renderId) return;
				const newBoardLayout = this.container?.querySelector('.wn-lore-board-layout');
				if (newBoardLayout && scrollTop > 0) {
					(newBoardLayout as HTMLElement).scrollTop = scrollTop;
				} else if (scrollTop > 0 && this.container) {
					this.container.scrollTop = scrollTop;
				}
			});
		}
	}

	private getEligibleChapterFiles(normalizedBookPath: string): TFile[] {
		let bookFiles: TFile[] = [];
		const isEligibleForList = (file: TFile): boolean => {
			if (typeof this.plugin.cacheManager?.isEligibleForChapterList === 'function') {
				return this.plugin.cacheManager.isEligibleForChapterList(file);
			}
			return true;
		};

		if (normalizedBookPath && normalizedBookPath !== '/') {
			const bookFolder = typeof this.app.vault.getAbstractFileByPath === 'function'
				? this.app.vault.getAbstractFileByPath(normalizedBookPath)
				: null;
			if (bookFolder instanceof TFolder) {
				const list: TFile[] = [];
				Vault.recurseChildren(bookFolder, (child: TAbstractFile) => {
					if (child instanceof TFile && child.extension === 'md' && isEligibleForList(child)) {
						list.push(child);
					}
				});
				bookFiles = list;
			} else if (typeof this.plugin.getTrackedMarkdownFiles === 'function') {
				const prefix = `${normalizedBookPath}/`;
				bookFiles = this.plugin.getTrackedMarkdownFiles().filter(f => f.path.startsWith(prefix) && isEligibleForList(f));
			}
		} else if (typeof this.plugin.getTrackedMarkdownFiles === 'function') {
			bookFiles = this.plugin.getTrackedMarkdownFiles().filter(isEligibleForList);
		}

		const lorePath = this.plugin.settings?.loreFolderName || t('common.default-lore-folder-name');
		return bookFiles.filter(file => {
			if (file.path.includes(`/${lorePath}/`) || file.path.startsWith(`${lorePath}/`)) {
				return isLoreFileExplicitlyInStrictException(file.path, this.plugin.settings);
			}
			if (this.plugin.settings?.enableStrictChapterMode
				&& !ChapterSorter.isChapterFile(file.name)
				&& !this.plugin.isFileInStrictChapterException?.(file)) {
				return false;
			}
			return true;
		});
	}

	private swapBuffer(buffer: HTMLElement): void {
		const win = this.container.ownerDocument.win as Window & typeof window;
		const fragment = win.createFragment();
		while (buffer.firstChild) {
			fragment.appendChild(buffer.firstChild);
		}
		this.container.empty();
		this.container.appendChild(fragment);
	}

	private restorePendingFilterFocus(renderId: number): void {
		const pending = this.pendingFilterFocus;
		if (!pending) return;

		const input = this.container?.querySelector<HTMLInputElement>('.wn-workbench-filter-input');
		if (!input) return;

		this.pendingFilterFocus = null;

		if (this.pendingFocusRaf !== null) {
			this.pendingFocusRaf.win.cancelAnimationFrame(this.pendingFocusRaf.id);
			this.pendingFocusRaf = null;
		}

		const win = input.ownerDocument?.defaultView ?? this.container?.ownerDocument?.defaultView ?? window;
		if (typeof win.requestAnimationFrame === 'function') {
			const rafEntry = { win, id: 0 };
			this.pendingFocusRaf = rafEntry;
			rafEntry.id = win.requestAnimationFrame(() => {
				if (this.pendingFocusRaf === rafEntry) {
					this.pendingFocusRaf = null;
				}
				if (this.isClosed || this.currentRenderId !== renderId) return;
				if (!input.isConnected) return;
				input.focus({ preventScroll: true });
				const max = input.value.length;
				input.setSelectionRange(Math.min(pending.start, max), Math.min(pending.end, max));
			});
		}
	}

	public clearSearchInput(): void {
		this.loreFilterTags = [];
		const input = this.container?.querySelector<HTMLInputElement>('.wn-workbench-filter-input');
		if (input) {
			input.value = '';
			const clearButton = input.parentElement?.querySelector<HTMLElement>('.wn-workbench-filter-clear');
			if (clearButton) {
				clearButton.classList.remove('is-visible');
				clearButton.setAttribute('aria-hidden', 'true');
			}
			this.scheduleFilterRefresh(input, true);
		} else {
			this.loreFilterQuery = '';
			this.currentRenderId++;
			void this.reloadBoard();
		}
	}

	private addFilterTag(rawTag: string): void {
		const result = appendUniqueSearchTag(this.loreFilterTags, rawTag);
		if (!result.added) return;
		this.loreFilterTags = result.tags;
		if (this.plugin.settings) {
			this.plugin.settings.workbenchSearchHistory = rememberWorkbenchSearchHistory(
				this.plugin.settings.workbenchSearchHistory,
				result.added
			);
			if (typeof this.plugin.saveSettings === 'function') {
				void this.plugin.saveSettings();
			}
		}
	}

	private renderFilterBar(
		container: HTMLElement,
		matchedCount: number,
		totalCount: number
	): void {
		renderWorkbenchSearchBar({
			container,
			matchedCount,
			totalCount,
			query: this.loreFilterQuery,
			tags: this.loreFilterTags,
			placeholder: t('corkboard.filter-workbench-lore-placeholder'),
			importantOnly: this.isImportantOnly,
			onToggleImportant: () => {
				this.isImportantOnly = !this.isImportantOnly;
				this.currentRenderId++;
				void this.reloadBoard();
			},
			onAddTag: (trimmed) => {
				this.addFilterTag(trimmed);
				this.loreFilterQuery = '';
			},
			onRemoveTag: (index) => {
				if (index < 0 || index >= this.loreFilterTags.length) return;
				const next = [...this.loreFilterTags];
				next.splice(index, 1);
				this.loreFilterTags = next;
				this.pendingFilterFocus = {
					start: this.loreFilterQuery.length,
					end: this.loreFilterQuery.length
				};
				this.currentRenderId++;
				void this.reloadBoard();
			},
			onClearAll: () => {
				this.loreFilterTags = [];
				this.loreFilterQuery = '';
			},
			onEscapeClearTags: () => {
				if (this.loreFilterTags.length > 0) {
					this.loreFilterTags = [];
					const input = container.querySelector<HTMLInputElement>('.wn-workbench-filter-input');
					if (input) this.scheduleFilterRefresh(input, true);
					return true;
				}
				return false;
			},
			onCompositionStart: () => {
				this.currentRenderId++;
				this.clearFilterTimer();
			},
			onRefresh: (input, immediate) => {
				this.scheduleFilterRefresh(input, immediate);
			},
			historyList: this.plugin.settings?.workbenchSearchHistory ?? [],
			onSelectHistory: (item) => {
				this.addFilterTag(item);
				this.pendingFilterFocus = {
					start: this.loreFilterQuery.length,
					end: this.loreFilterQuery.length
				};
				this.currentRenderId++;
				void this.reloadBoard();
			},
			onClearHistory: async () => {
				if (this.plugin.settings) {
					this.plugin.settings.workbenchSearchHistory = [];
				}
				if (typeof this.plugin.saveSettings === 'function') {
					await this.plugin.saveSettings();
				}
				this.currentRenderId++;
				void this.reloadBoard();
			}
		});
	}

	private scheduleFilterRefresh(input: HTMLInputElement, immediate: boolean = false): void {
		if (this.isClosed) return;
		this.loreFilterQuery = input.value;
		this.pendingFilterFocus = {
			start: input.selectionStart ?? input.value.length,
			end: input.selectionEnd ?? input.value.length
		};

		const win = input.ownerDocument?.defaultView ?? this.container?.ownerDocument?.defaultView ?? window;
		this.currentRenderId++;
		this.clearFilterTimer();
		const timerEntry = { win, id: 0 };
		this.filterDebounceTimer = timerEntry;
		timerEntry.id = win.setTimeout(() => {
			if (this.filterDebounceTimer !== timerEntry || this.isClosed) return;
			this.filterDebounceTimer = null;
			void this.reloadBoard();
		}, immediate ? 0 : 200);
	}
}
