import { TFile, TFolder, Vault, type TAbstractFile, type WorkspaceLeaf, ItemView, setIcon } from 'obsidian';
import type { ParsedForeshadowingEntry } from '../types/foreshadowing';
import { ChapterSorter } from '../services/ChapterSorter';
import { t } from '../i18n';
import { getCurrentBookContext, findBookRoot, isLoreFileExplicitlyInStrictException, type CurrentBookContextPlugin } from '../utils/path';
import { getDeterministicChapterDisplayOrder } from '../utils/chapterDisplayOrder';
import { CorkboardGridRenderer, type CorkboardGridPlugin } from './components/CorkboardGridRenderer';
import type { AccurateCountSettings } from '../types/settings';
import type { CacheManager } from '../services/CacheManager';
import type { AdaptiveDebounceManager } from '../services/AdaptiveDebounceManager';
import type { HomepageManager } from '../services/HomepageManager';
import type { ForeshadowingManager } from '../services/ForeshadowingManager';
import { WorkbenchFilterIndex, rememberWorkbenchSearchHistory } from '../services/WorkbenchFilterIndex';
import {
	appendUniqueSearchTag,
	getSearchEffectiveTokens,
	renderWorkbenchSearchBar
} from './components/WorkbenchSearchBar';

export const CORKBOARD_VIEW_TYPE = 'webnovel-corkboard';

export type ChapterOverviewSettings = Pick<
	AccurateCountSettings,
	| 'enableStrictChapterMode'
	| 'loreFolderName'
	| 'enableSmartChapterSort'
	| 'customSortOrder'
	| 'lorePopoverCollapse'
	| 'enableLorePopover'
	| 'enableMobileLorePopover'
	| 'workspaceFolders'
	| 'timeline'
	| 'foreshadowing'
	| 'novelInfo'
> & Partial<Pick<AccurateCountSettings, 'workbenchSearchHistory' | 'strictChapterExceptions'>>;

export type ChapterOverviewCacheManager = Pick<
	CacheManager,
	'isFileInWorkspace' | 'isEligibleForChapterList' | 'getFileCache'
>;

export type ChapterOverviewDebounceManager = Pick<
	AdaptiveDebounceManager,
	'debounceFixed' | 'cancel'
>;

export type ChapterOverviewHomepageManager = Pick<
	HomepageManager,
	'getHomepageFilePath' | 'getNovelFolders'
>;

export type ChapterOverviewForeshadowingManager = Pick<
	ForeshadowingManager,
	'buildChapterForeshadowingMap'
>;

export interface ChapterOverviewViewPlugin
	extends Omit<CorkboardGridPlugin, 'settings'>,
		Omit<CurrentBookContextPlugin, 'settings' | 'homepageManager'> {
	settings: ChapterOverviewSettings;
	cacheManager: ChapterOverviewCacheManager;
	adaptiveDebounceManager: ChapterOverviewDebounceManager;
	homepageManager?: ChapterOverviewHomepageManager;
	foreshadowingManager?: ChapterOverviewForeshadowingManager;
	getTrackedMarkdownFiles(): TFile[];
	isFileInStrictChapterException(file: TFile): boolean;
	saveSettings?: () => Promise<void>;
}

export class ChapterOverviewView extends ItemView {
    private static nextInstanceId: number = 1;
    private readonly instanceId: number = ChapterOverviewView.nextInstanceId++;
    private readonly refreshDebounceKey: string = `chapter-overview-refresh-${this.instanceId}`;

    private plugin: ChapterOverviewViewPlugin;
    private currentBookPath: string | null = null;
    private isSavingMetadata: boolean = false;
    private container!: HTMLElement;
    private readonly filterIndex: WorkbenchFilterIndex;
    private chapterFilterQuery: string = '';
    private chapterFilterTags: string[] = [];
    private isImportantOnly: boolean = false;
    private filterDebounceTimer: { win: Window; id: number } | null = null;
    private pendingFilterFocus: { start: number; end: number } | null = null;
    private pendingScrollRaf: { win: Window; id: number } | null = null;
    private pendingFocusRaf: { win: Window; id: number } | null = null;
    private isDescending: boolean = false;
    private currentRenderId: number = 0;
    private isClosed: boolean = false;

    private scheduleRefresh(delay: number): void {
        if (this.isClosed) return;
        const win = this.container?.ownerDocument?.defaultView ?? this.contentEl?.ownerDocument?.defaultView ?? window;
        this.plugin.adaptiveDebounceManager.debounceFixed(this.refreshDebounceKey, () => {
            if (this.isClosed) return;
            void this.reloadBoard();
        }, delay, win);
    }

    constructor(leaf: WorkspaceLeaf, plugin: ChapterOverviewViewPlugin) {
        super(leaf);
        this.plugin = plugin;
        this.filterIndex = new WorkbenchFilterIndex(this.app);

        // Listen to events for refresh and cache invalidation
        this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
            if (this.isSavingMetadata) return;
            this.filterIndex.invalidate(oldPath);
            this.filterIndex.invalidate(file.path);
            this.scheduleRefresh(500);
        }));
        this.registerEvent(this.app.vault.on('delete', (file) => {
            if (this.isSavingMetadata) return;
            this.filterIndex.invalidate(file.path);
            this.scheduleRefresh(500);
        }));
        this.registerEvent(this.app.metadataCache.on('changed', (file) => {
            if (this.isSavingMetadata) return;
            if (file instanceof TFile && !this.plugin.cacheManager.isFileInWorkspace(file)) return;
            if (file instanceof TFile) this.filterIndex.invalidate(file.path);
            this.scheduleRefresh(1000);
        }));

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
                this.filterIndex.clear();
                this.currentRenderId++;
                void this.reloadBoard();
            }
        }));

        this.registerEvent(this.app.workspace.on('webnovel-workbench-book-changed', (bookPath: string) => {
            const folderStr = bookPath === '/' ? '/' : bookPath;
            if (folderStr && folderStr !== this.currentBookPath) {
                this.currentBookPath = folderStr;
                this.filterIndex.clear();
                this.currentRenderId++;
                void this.reloadBoard();
            }
        }));
    }

    public setBookPath(path: string) {
        if (this.currentBookPath !== path) {
            this.currentBookPath = path;
            this.filterIndex.clear();
            this.currentRenderId++;
            void this.reloadBoard();
        }
    }

    getViewType(): string {
        return CORKBOARD_VIEW_TYPE;
    }

    getDisplayText(): string {
        return t('view.chapter-overview');
    }

    getIcon(): string {
        return 'library';
    }

    async onOpen() {
        this.isClosed = false;
        this.container = this.contentEl;
        this.container.empty();
        this.container.addClass('wn-corkboard-container');
        const bookPath = getCurrentBookContext(this.app, this.plugin) || null;
        if (this.currentBookPath !== bookPath) this.filterIndex.clear();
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
        const existingGrid = this.container.querySelector('.wn-corkboard-grid');
        if (existingGrid) scrollTop = existingGrid.scrollTop;

        if (!this.currentBookPath) {
            const emptyEl = buffer.createDiv('wn-corkboard-empty');
            emptyEl.setText(t('corkboard.no-book-open'));
            if (this.currentRenderId !== renderId || this.isClosed) return;
            this.swapBuffer(buffer);
            return;
        }

        const folderPath = this.currentBookPath === '/' ? '' : this.currentBookPath;
        const folder = this.app.vault.getAbstractFileByPath(folderPath || '/');

        if (!(folder instanceof TFolder)) {
            const emptyEl = buffer.createDiv('wn-corkboard-empty');
            emptyEl.setText(t('corkboard.folder-not-found'));
            if (this.currentRenderId !== renderId || this.isClosed) return;
            this.swapBuffer(buffer);
            return;
        }

        const isEligibleForList = (file: TFile): boolean =>
            typeof this.plugin.cacheManager?.isEligibleForChapterList === 'function'
                ? this.plugin.cacheManager.isEligibleForChapterList(file)
                : true;

        let bookFiles: TFile[];
        if (this.currentBookPath && this.currentBookPath !== '/') {
            const bookFolder = this.app.vault.getAbstractFileByPath(this.currentBookPath);
            if (bookFolder instanceof TFolder) {
                const list: TFile[] = [];
                Vault.recurseChildren(bookFolder, (child: TAbstractFile) => {
                    if (child instanceof TFile && child.extension === 'md' && isEligibleForList(child)) {
                        list.push(child);
                    }
                });
                bookFiles = list;
            } else {
                bookFiles = this.plugin.getTrackedMarkdownFiles().filter(
                    f => f.path.startsWith(this.currentBookPath + '/') && isEligibleForList(f)
                );
            }
        } else {
            bookFiles = this.plugin.getTrackedMarkdownFiles().filter(isEligibleForList);
        }

        const files = bookFiles.filter(file => {
            // 只有在开启严格章节模式时，才强制要求必须是章节命名格式
            // 排除设定文件夹（除非用户主动设为例外）
            const lorePath = this.plugin.settings.loreFolderName || t('common.default-lore-folder-name');
            if (file.path.includes(`/${lorePath}/`) || file.path.startsWith(`${lorePath}/`)) {
                return isLoreFileExplicitlyInStrictException(file.path, this.plugin.settings);
            }
            if (this.plugin.settings.enableStrictChapterMode
                && !ChapterSorter.isChapterFile(file.name)
                && !this.plugin.isFileInStrictChapterException(file)) {
                return false;
            }
            return true;
        });

        const displayFiles = getDeterministicChapterDisplayOrder(files, {
            currentBookPath: this.currentBookPath || '',
            isDescending: this.isDescending,
            enableSmartChapterSort: this.plugin.settings.enableSmartChapterSort,
            customSortOrder: this.plugin.settings.customSortOrder
        });

        const candidateFiles = this.isImportantOnly
            ? displayFiles.filter(file => {
                const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
                return Boolean(frontmatter?.important === true || frontmatter?.['重要'] === true);
            })
            : displayFiles;

        const effectiveTokens = getSearchEffectiveTokens(this.chapterFilterTags, this.chapterFilterQuery);
        const filteredFiles = await this.filterIndex.filterChapters(
            candidateFiles,
            effectiveTokens,
            (file) => {
                const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
                return frontmatter?.synopsis ?? frontmatter?.Synopsis ?? frontmatter?.['摘要'] ?? '';
            }
        );
        if (this.currentRenderId !== renderId || this.isClosed) return;

        this.renderFilterBar(buffer, filteredFiles.length, files.length);

        if (filteredFiles.length === 0 && (effectiveTokens.length > 0 || this.isImportantOnly)) {
            buffer.createDiv({ cls: 'wn-corkboard-empty-msg', text: t('corkboard.filter-no-results') });
        } else {
            const newGrid = buffer.createDiv('wn-corkboard-grid');

            // 解析伏笔
            const fmFolder = this.currentBookPath === '/' ? '' : (this.currentBookPath || '');
            const foreshadowingMap = this.plugin.foreshadowingManager
                ? await this.plugin.foreshadowingManager.buildChapterForeshadowingMap(fmFolder, filteredFiles, this.app.vault)
                : new Map<string, ParsedForeshadowingEntry[]>();
            if (this.currentRenderId !== renderId || this.isClosed) return;

            CorkboardGridRenderer.render({
                app: this.app,
                plugin: this.plugin,
                container: newGrid,
                files: filteredFiles,
                foreshadowingMap,
                draggable: false,
                currentBookPath: this.currentBookPath || '',
                onSaveStateChange: (isSaving) => { this.isSavingMetadata = isSaving; },
                maxLoreLines: 2,
                shouldContinue: () => !this.isClosed && this.currentRenderId === renderId
            });
        }

        if (this.currentRenderId !== renderId || this.isClosed) return;
        this.swapBuffer(buffer);
        this.restorePendingFilterFocus(renderId);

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
                const newGrid = this.container?.querySelector('.wn-corkboard-grid');
                if (newGrid && scrollTop > 0) newGrid.scrollTop = scrollTop;
            });
        }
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

        const input = this.container.querySelector<HTMLInputElement>('.wn-workbench-filter-input');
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
        this.chapterFilterTags = [];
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
            this.chapterFilterQuery = '';
            this.currentRenderId++;
            void this.reloadBoard();
        }
    }

    private addFilterTag(rawTag: string): void {
        const result = appendUniqueSearchTag(this.chapterFilterTags, rawTag);
        if (!result.added) return;
        this.chapterFilterTags = result.tags;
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
            query: this.chapterFilterQuery,
            tags: this.chapterFilterTags,
            placeholder: t('corkboard.filter-workbench-chapters-placeholder'),
            importantOnly: this.isImportantOnly,
            onToggleImportant: () => {
                this.isImportantOnly = !this.isImportantOnly;
                this.currentRenderId++;
                void this.reloadBoard();
            },
            onRenderActions: (filterActions) => {
                const sortToggle = filterActions.createDiv('clickable-icon wn-workbench-sort-toggle');
                sortToggle.setAttr('role', 'button');
                sortToggle.setAttr('tabindex', '0');
                const label = this.isDescending ? t('corkboard.sort-descending') : t('corkboard.sort-ascending');
                sortToggle.setAttr('aria-label', label);
                sortToggle.setAttr('aria-pressed', this.isDescending ? 'true' : 'false');
                setIcon(sortToggle, this.isDescending ? 'arrow-down-narrow-wide' : 'arrow-up-wide-narrow');

                const toggleSort = () => {
                    this.isDescending = !this.isDescending;
                    this.currentRenderId++;
                    void this.reloadBoard();
                };
                sortToggle.onclick = toggleSort;
                sortToggle.addEventListener('keydown', (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        toggleSort();
                    }
                });
            },
            onAddTag: (trimmed) => {
                this.addFilterTag(trimmed);
                this.chapterFilterQuery = '';
            },
            onRemoveTag: (index) => {
                if (index < 0 || index >= this.chapterFilterTags.length) return;
                const next = [...this.chapterFilterTags];
                next.splice(index, 1);
                this.chapterFilterTags = next;
                this.pendingFilterFocus = {
                    start: this.chapterFilterQuery.length,
                    end: this.chapterFilterQuery.length
                };
                this.currentRenderId++;
                void this.reloadBoard();
            },
            onClearAll: () => {
                this.chapterFilterTags = [];
                this.chapterFilterQuery = '';
            },
            onEscapeClearTags: () => {
                if (this.chapterFilterTags.length > 0) {
                    this.chapterFilterTags = [];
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
                    start: this.chapterFilterQuery.length,
                    end: this.chapterFilterQuery.length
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
        this.chapterFilterQuery = input.value;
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
