import { showPluginNotice } from '../services/PluginNoticeService';
import { TFile, TFolder, Vault, Component, type TAbstractFile, type WorkspaceLeaf, ItemView, Menu, Modal, Setting, setIcon, setTooltip } from 'obsidian';
import type { App, ViewStateResult } from 'obsidian';
import type { ParsedForeshadowingEntry } from '../types/foreshadowing';
import type { AccurateCountSettings } from '../types/settings';
import type { TaskSettings } from '../types/task';
import { ChapterSorter } from '../services/ChapterSorter';
import { getCurrentBookContext, findBookRoot, getLatestChapterFolderPath, type CurrentBookContextPlugin } from '../utils/path';
import { getDeterministicChapterDisplayOrder, sortNovelFoldersForSwitchMenu } from '../utils/chapterDisplayOrder';
import { collectTimelineTypeOptions } from '../utils/timelineColors';
import { t } from '../i18n';
import { getNovelStatusText, getNovelInfoLabel } from '../i18n/data-keys';
import { CorkboardGridRenderer, type CorkboardGridPlugin } from './components/CorkboardGridRenderer';
import { ChapterCard } from './components/ChapterCard';
import { TimelineBoardRenderer, type TimelineBoardPlugin, type TimelineBoardTimelineManager } from './components/TimelineBoardRenderer';
import { clearTrajectoryViewport, type TrajectoryLaneMode } from './components/TrajectoryBoardRenderer';
import { getTimelineEntryLores, type PendingTimelineEvent, type TimelineEntry, type TimelineSpan } from '../services/TimelineManager';
import {
	LoreBoardRenderer,
	type LoreBoardPlugin,
	type LoreBoardRelationGraphManager,
	type LoreBoardCharacterManager,
	type LoreBoardGraphRefresh
} from './components/LoreBoardRenderer';
import { AddLoreModal, type AddLorePlugin } from './AddLoreModal';
import { DraggableListHelper } from '../utils/DraggableListHelper';
import { TouchDragPolyfill } from '../utils/TouchDragPolyfill';
import { TaskBoardRenderer, type TaskBoardPlugin, type TaskBoardManager } from './components/TaskBoardRenderer';
import type { WorkbenchBoardId } from '../types/settings';
import { ForeshadowingBoardRenderer, type ForeshadowingBoardPlugin, type ForeshadowingBoardStatusManager } from './components/ForeshadowingBoardRenderer';
import { ForeshadowingEditModal } from './ForeshadowingEditModal';
import { TaskAddModal } from './TaskModal';
import { WritingJourneyBoardRenderer } from './components/WritingJourneyBoardRenderer';
import type { WritingJourneyService } from '../services/WritingJourneyService';

import {
	WORKBENCH_BOARD_IDS,
	getWorkbenchBoardLabel
} from './workbenchBoards';

export {
	WORKBENCH_BOARD_IDS,
	getWorkbenchBoardLabel
};
import { Logger } from '../utils/Logger';
import { getDestructiveButtonClass } from '../utils/ui';
import {
	getLoreAliasesForBook,
	WorkbenchFilterIndex,
	rememberWorkbenchSearchHistory,
	normalizeWorkbenchSearchText
} from '../services/WorkbenchFilterIndex';
import { renderWorkbenchSearchBar } from './components/WorkbenchSearchBar';
import { MultiSelectFilterRow } from './components/MultiSelectFilterRow';
import { MultiSelectDropdownPopover } from './components/MultiSelectDropdown';
import { resolveChapterTemplate, type ChapterTemplateSettings } from '../utils/template';
import type { CacheManager } from '../services/CacheManager';
import type { AdaptiveDebounceManager } from '../services/AdaptiveDebounceManager';
import type { HomepageManager } from '../services/HomepageManager';
import type { CharacterManager } from '../services/CharacterManager';
import type { ForeshadowingManager } from '../services/ForeshadowingManager';
import type { TaskManager } from '../services/TaskManager';
import type { MenuManager } from '../core/MenuManager';
import type { FileExplorerPatcher } from '../services/FileExplorerPatcher';

export type WorkbenchViewSettings = Pick<
	AccurateCountSettings,
	| 'enableStrictChapterMode'
	| 'loreFolderName'
	| 'customSortOrder'
	| 'corkboardSortMode'
	| 'workbenchBoardVisibility'
	| 'loreBoardLayout'
	| 'enableSmartChapterSort'
	| 'enableChapterTemplate'
	| 'chapterTemplatePath'
	| 'chapterTemplatePaths'
	| 'workspaceFolders'
	| 'timeline'
	| 'foreshadowing'
	| 'novelInfo'
	| 'enableLorePopover'
	| 'enableMobileLorePopover'
	| 'lorePopoverCollapse'
	| 'loreCardPreviewEnabled'
	| 'loreCardHoverPreview'
	| 'loreCardPreviewPersistent'
	| 'loreCardPreviewMaxCount'
	| 'loreBoardActiveFile'
	| 'loreBoardState'
	| 'immersive'
	| 'homepagePath'
	| 'loreTemplateHistory'
	| 'workbenchSearchHistory'
> & {
	task?: Pick<TaskSettings, 'fileName'>;
};

export type WorkbenchCacheManager = Pick<
	CacheManager,
	'isFileInWorkspace' | 'isEligibleForChapterList' | 'getFileCache'
>;

export type WorkbenchDebounceManager = Pick<
	AdaptiveDebounceManager,
	'debounceFixed' | 'cancel'
>;

export type WorkbenchHomepageManager = Pick<
	HomepageManager,
	'getHomepageFilePath' | 'getNovelFolders' | 'findNovelInfoFile' | 'getNovelMetadata'
>;

export type WorkbenchCharacterManager = LoreBoardCharacterManager &
	Pick<CharacterManager, 'createLoreEntry' | 'getAvailableLoreCategories' | 'getLoreContent' | 'updateLoreContent'>;

export type WorkbenchForeshadowingManager = ForeshadowingBoardStatusManager &
	Pick<ForeshadowingManager, 'findForeshadowingFile' | 'parseEntries' | 'buildChapterForeshadowingMap'> &
	Partial<Pick<ForeshadowingManager, 'addPlannedForeshadowing' | 'ensureNormalizedTagFormat'>>;

export type WorkbenchTimelineManager = TimelineBoardTimelineManager;

export type WorkbenchTaskManager = TaskBoardManager &
	Pick<TaskManager, 'loadEntries' | 'getNextPeriod' | 'addEntry' | 'getChapterWordCount' | 'reconcileTasks'>;

export type WorkbenchMenuManager = Pick<
	MenuManager,
	'openChapterMerge' | 'toggleExcludeFromWordCount'
>;

export type WorkbenchFileExplorerPatcher = Pick<
	FileExplorerPatcher,
	'refreshAllExplorers'
>;

export type NewChapterModalSettings = ChapterTemplateSettings;

export interface NewChapterModalPlugin {
	settings: NewChapterModalSettings;
}

export interface WorkbenchViewPlugin
	extends Omit<CorkboardGridPlugin, 'settings'>,
		Omit<TimelineBoardPlugin, 'settings' | 'timelineManager' | 'characterManager' | 'cacheManager' | 'menuManager'>,
		Omit<LoreBoardPlugin, 'settings' | 'characterManager' | 'relationGraphManager' | 'saveSettings'>,
		Omit<TaskBoardPlugin, 'settings' | 'taskManager'>,
		Omit<ForeshadowingBoardPlugin, 'settings' | 'foreshadowingManager' | 'homepageManager'>,
		Omit<AddLorePlugin, 'characterManager' | 'settings'>,
		Omit<CurrentBookContextPlugin, 'settings' | 'homepageManager'>,
		Omit<NewChapterModalPlugin, 'settings'> {
	settings: WorkbenchViewSettings;
	cacheManager: WorkbenchCacheManager;
	adaptiveDebounceManager: WorkbenchDebounceManager;
	homepageManager?: WorkbenchHomepageManager;
	characterManager: WorkbenchCharacterManager;
	foreshadowingManager: WorkbenchForeshadowingManager;
	timelineManager: WorkbenchTimelineManager;
	taskManager: WorkbenchTaskManager;
	menuManager: WorkbenchMenuManager;
	relationGraphManager: LoreBoardRelationGraphManager;
	fileExplorerPatcher: WorkbenchFileExplorerPatcher;
	writingJourneyService: WritingJourneyService;
	saveSettings(): Promise<void>;
	getTrackedMarkdownFiles(includeLore?: boolean): TFile[];
	getVaultMarkdownFiles(): TFile[];
	isFileInStrictChapterException(file: TFile): boolean;
	isPluginGeneratedFile(basename: string): boolean;
	calculateAccurateWords(content: string): number;
}

class NewChapterModal extends Modal {
    constructor(
        app: App, 
        private plugin: NewChapterModalPlugin,
        private defaultPrefix: string, 
        private onSubmit: (title: string, templateContent: string) => void
    ) {
        super(app);
        this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading');
    }
    onOpen() {
        const { contentEl } = this;
        new Setting(contentEl).setHeading().setName(t('corkboard.new-chapter'));
        const inputEl = contentEl.createEl('input', { type: 'text', cls: 'wn-new-chapter-input' });
        inputEl.value = this.defaultPrefix;

        const btn = contentEl.createEl('button', { text: t('common.confirm') });
        btn.onclick = () => {
            const title = inputEl.value.trim();
            if (title) {
                resolveChapterTemplate(this.app, this.plugin.settings, (templateContent) => {
                    if (templateContent === null) {
                        return;
                    }
                    this.onSubmit(title, templateContent);
                    this.close();
                });
            }
        };
        inputEl.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') btn.click();
        });
        const modalWin = inputEl.ownerDocument?.defaultView ?? window;
        modalWin.setTimeout(() => {
            if (inputEl.isConnected !== false) {
                inputEl.focus();
                inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
            }
        }, 50);
    }
    onClose() { this.contentEl.empty(); }
}

class ConfirmModal extends Modal {
    constructor(app: App, private message: string, private onConfirm: () => void) {
        super(app);
        this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading');
    }
    onOpen() {
        const { contentEl } = this;
        new Setting(contentEl).setHeading().setName(t('common.warning'));
        contentEl.createEl('p', { text: this.message });
        const btnContainer = contentEl.createDiv({ cls: 'wn-base-button-container' });
        
        const cancelBtn = btnContainer.createEl('button', { type: 'button', text: t('common.cancel') });
        cancelBtn.onclick = () => this.close();
        
        const confirmBtn = btnContainer.createEl('button', {
            type: 'button',
            text: t('common.confirm'),
            cls: getDestructiveButtonClass()
        });
        confirmBtn.onclick = () => {
            this.onConfirm();
            this.close();
        };
    }
    onClose() { this.contentEl.empty(); }
}

export const WORKBENCH_VIEW_TYPE = 'webnovel-workbench';

export class WorkbenchView extends ItemView {
    private static readonly FORESHADOWING_REFRESH_DEBOUNCE_MS = 150;
    private static readonly LORE_GRAPH_REFRESH_DEBOUNCE_MS = 500;
    private plugin: WorkbenchViewPlugin;
    public currentBookPath: string | null = null;
    private isSavingMetadata: boolean = false;
    private isReorderingChapters: boolean = false;
    private sortMode: WorkbenchBoardId | null = 'default';
    private container!: HTMLElement;
    private currentTimelineFilter: string[] = [];
    private currentTimelineLoreFilter: string[] = [];
    private activeTimelineFilterDropdown: {
        key: 'type' | 'lore';
        popover: MultiSelectDropdownPopover;
    } | null = null;
    private currentForeshadowingSelectedTags: string[] = [];
    private currentRenderId: number = 0;
    private draggableListCleanup: (() => void) | null = null;
    private touchPolyfillCleanup: (() => void) | null = null;
    private isReloadingBoard: boolean = false;
    private isClosed: boolean = false;
    private hasPendingReload: boolean = false;
    private currentBoardComponent: Component | null = null;
    private mountedLoreGraph: {
        bookPath: string;
        renderId: number;
        refresh: LoreBoardGraphRefresh;
    } | null = null;
    private loreGraphRefreshGeneration: number = 0;
    private isRefreshingLoreGraph: boolean = false;
    private hasPendingLoreGraphRefresh: boolean = false;
    private loreGraphFilterCacheDirty: boolean = false;
    private cachedForeshadowingMap: Map<string, ParsedForeshadowingEntry[]> | null = null;
    private cachedForeshadowingBookPath: string | null = null;
    private cachedForeshadowingKey: string | null = null;
    private chapterMetadataSnapshots = new WeakMap<TFile, string>();
    private readonly pendingCardUpdates = new Set<string>();
    private hasPendingDeferredFullReload: boolean = false;
    private readonly deferredCardUpdatePaths = new Set<string>();
    private readonly deferredEditorCleanups = new Map<HTMLElement, { bookPath: string | null; renderId: number; win: Window; listener: () => void }>();
    private readonly deferredTimerEntries = new Set<{ win: Window; id: number }>();
    private chapterFilterQuery: string = '';
    private chapterFilterTags: string[] = [];
    private loreFilterQuery: string = '';
    private loreFilterTags: string[] = [];
    private foreshadowingFilterQuery: string = '';
    private foreshadowingFilterTags: string[] = [];
    private journeyFilterQuery: string = '';
    private journeyFilterTags: string[] = [];
    private pendingHistorySave: Promise<void> | null = null;

    private async saveSearchHistory(): Promise<void> {
        const previousSave = this.pendingHistorySave;
        const currentSave = (async () => {
            try {
                if (previousSave) {
                    await previousSave.catch(() => {});
                }
                await this.plugin.saveSettings();
            } catch (error) {
                console.error('[WorkbenchView] Failed to save search history:', error);
            }
        })();

        this.pendingHistorySave = currentSave;
        try {
            await currentSave;
        } finally {
            if (this.pendingHistorySave === currentSave) {
                this.pendingHistorySave = null;
            }
        }
    }

    private getFilterDraft(mode: 'default' | 'lore' | 'foreshadowing' | 'journey'): string {
        if (mode === 'default') return this.chapterFilterQuery;
        if (mode === 'lore') return this.loreFilterQuery;
        if (mode === 'foreshadowing') return this.foreshadowingFilterQuery;
        return this.journeyFilterQuery;
    }

    private setFilterDraft(mode: 'default' | 'lore' | 'foreshadowing' | 'journey', value: string): void {
        if (mode === 'default') this.chapterFilterQuery = value;
        else if (mode === 'lore') this.loreFilterQuery = value;
        else if (mode === 'foreshadowing') this.foreshadowingFilterQuery = value;
        else this.journeyFilterQuery = value;
    }

    private getFilterTags(mode: 'default' | 'lore' | 'foreshadowing' | 'journey'): string[] {
        if (mode === 'default') return this.chapterFilterTags;
        if (mode === 'lore') return this.loreFilterTags;
        if (mode === 'foreshadowing') return this.foreshadowingFilterTags;
        return this.journeyFilterTags;
    }

    private setFilterTags(mode: 'default' | 'lore' | 'foreshadowing' | 'journey', tags: string[]): void {
        if (mode === 'default') this.chapterFilterTags = tags;
        else if (mode === 'lore') this.loreFilterTags = tags;
        else if (mode === 'foreshadowing') this.foreshadowingFilterTags = tags;
        else this.journeyFilterTags = tags;
    }

    private getEffectiveTokens(mode: 'default' | 'lore' | 'foreshadowing' | 'journey'): string[] {
        const tags = this.getFilterTags(mode);
        const draft = this.getFilterDraft(mode).trim();
        return draft.length > 0 ? [...tags, draft] : [...tags];
    }

    private hasActiveFilter(mode: 'default' | 'lore' | 'foreshadowing' | 'journey'): boolean {
        return this.getFilterTags(mode).length > 0 || this.getFilterDraft(mode).trim().length > 0;
    }

    private addFilterTag(mode: 'default' | 'lore' | 'foreshadowing' | 'journey', rawTag: string): boolean {
        const trimmed = rawTag.trim();
        if (!trimmed) return false;
        const normalized = normalizeWorkbenchSearchText(trimmed);
        const currentTags = this.getFilterTags(mode);
        if (currentTags.some(t => normalizeWorkbenchSearchText(t) === normalized)) {
            return false;
        }
        this.setFilterTags(mode, [...currentTags, trimmed]);
        const history = this.plugin.settings.workbenchSearchHistory ?? [];
        this.plugin.settings.workbenchSearchHistory = rememberWorkbenchSearchHistory(history, trimmed);
        void this.saveSearchHistory();
        return true;
    }

    private removeFilterTag(mode: 'default' | 'lore' | 'foreshadowing' | 'journey', index: number): void {
        const currentTags = [...this.getFilterTags(mode)];
        if (index >= 0 && index < currentTags.length) {
            currentTags.splice(index, 1);
            this.setFilterTags(mode, currentTags);
            this.pendingFilterFocus = {
                mode,
                start: this.getFilterDraft(mode).length,
                end: this.getFilterDraft(mode).length
            };
            this.currentRenderId++;
            void this.reloadBoard();
        }
    }

    private clearFilterForMode(mode: 'default' | 'lore' | 'foreshadowing' | 'journey'): void {
        this.setFilterTags(mode, []);
        this.setFilterDraft(mode, '');
    }
    private filterDebounceTimer: { win: Window; id: number } | null = null;
    private pendingFilterFocus: { mode: 'default' | 'lore' | 'foreshadowing' | 'journey'; start: number; end: number } | null = null;
    private pendingFocusRaf: { win: Window; id: number } | null = null;
    private pendingTimelineScrollRaf: { win: Window; id: number; resolve: () => void } | null = null;
    private readonly filterIndex: WorkbenchFilterIndex;
    private isDescending: boolean = false;
    private isChapterImportantOnly: boolean = false;
    private isForeshadowingImportantOnly: boolean = false;
    private isLoreImportantOnly: boolean = false;
    private isTimelineUnscheduledDescending: boolean = false;
    private isJourneyDescending: boolean = true;
    private isTimelineSidebarCollapsed: boolean = false;
    private isTimelineTrajectoryMode: boolean = false;
    private trajectoryLaneMode: TrajectoryLaneMode = 'lore';
    private showTrajectoryChapterSummary: boolean = false;
    private pendingTimelineQuickAddFocus: boolean = false;
    private timelinePendingInputDraft: string = '';
    private static nextInstanceId: number = 1;
    private readonly instanceId: number = WorkbenchView.nextInstanceId++;
    private readonly refreshDebounceKey: string = `workbench-refresh-${this.instanceId}`;
    private readonly cardRefreshDebounceKey: string = `workbench-card-refresh-${this.instanceId}`;
    private readonly loreGraphRefreshDebounceKey: string = `workbench-lore-graph-refresh-${this.instanceId}`;

    private scheduleRefresh(delay: number): void {
        this.cancelPendingCardUpdates();
        const win = this.container?.ownerDocument?.defaultView ?? window;
        this.plugin.adaptiveDebounceManager.debounceFixed(this.refreshDebounceKey, () => {
            void this.reloadBoard();
        }, delay, win);
    }

    private cancelPendingCardUpdates(): void {
        this.pendingCardUpdates.clear();
        this.plugin.adaptiveDebounceManager.cancel(this.cardRefreshDebounceKey);
    }

    private isLoreGraphMode(): boolean {
        return this.sortMode === 'lore' && this.plugin.settings.loreBoardLayout === 'graph';
    }

    private scheduleLoreFileRefresh(file: TAbstractFile, oldPath?: string): boolean {
        if (!this.isLoreGraphMode() || !this.currentBookPath || !(file instanceof TFile) || file.extension !== 'md') return false;

        const bookPath = this.currentBookPath === '/' ? '' : this.currentBookPath;
        const isLocalLore = this.isFileOrPathRelevant(file, oldPath) &&
            (this.isLoreFile(file) || (oldPath !== undefined && this.isLorePathString(oldPath)));
        if (!isLocalLore && !this.plugin.characterManager.getEffectiveLoreFiles(bookPath).some(candidate =>
            candidate === file || candidate.path === file.path || candidate.path === oldPath
        )) return false;

        this.filterIndex.invalidate(file.path);
        if (oldPath !== undefined) this.filterIndex.invalidate(oldPath);
        this.scheduleMountedLoreGraphRefresh();
        return true;
    }

    private cancelPendingLoreGraphRefresh(): void {
        this.plugin.adaptiveDebounceManager.cancel(this.loreGraphRefreshDebounceKey);
        this.loreGraphRefreshGeneration++;
        this.hasPendingLoreGraphRefresh = false;
    }

    private scheduleMountedLoreGraphRefresh(): void {
        if (this.isClosed) return;
        this.loreGraphRefreshGeneration++;
        this.hasPendingLoreGraphRefresh = false;
        const win = this.container?.ownerDocument?.defaultView ?? window;
        this.plugin.adaptiveDebounceManager.debounceFixed(
            this.loreGraphRefreshDebounceKey,
            () => { void this.refreshMountedLoreGraph(); },
            WorkbenchView.LORE_GRAPH_REFRESH_DEBOUNCE_MS,
            win
        );
    }

    private handleLoreUpdated(): void {
        if (this.isClosed) return;
        if (this.isLoreGraphMode() && this.currentBookPath) {
            this.loreGraphFilterCacheDirty = true;
            this.scheduleMountedLoreGraphRefresh();
            return;
        }
        if (this.sortMode === 'task' || this.sortMode === 'foreshadowing' || this.sortMode === 'journey') {
            return;
        }
        void this.reloadBoard();
    }

    private async refreshMountedLoreGraph(): Promise<void> {
        if (this.isClosed || !this.container || !this.isLoreGraphMode()) return;
        if (this.isReloadingBoard || this.isRefreshingLoreGraph) {
            this.hasPendingLoreGraphRefresh = true;
            return;
        }

        this.isRefreshingLoreGraph = true;
        const mounted = this.mountedLoreGraph;
        const refreshGeneration = this.loreGraphRefreshGeneration;
        try {
            if (!mounted || mounted.bookPath !== this.currentBookPath) {
                await this.reloadBoard();
                return;
            }
            const isStale = () => this.isClosed ||
                this.loreGraphRefreshGeneration !== refreshGeneration ||
                this.currentRenderId !== mounted.renderId ||
                this.currentBookPath !== mounted.bookPath ||
                !this.isLoreGraphMode() ||
                this.mountedLoreGraph !== mounted;

            const { matchedLoreHeadings, totalCount } = await this.getLoreFilterResults(mounted.bookPath, isStale);
            if (isStale()) return;

            const handled = await mounted.refresh(matchedLoreHeadings, isStale);
            if (isStale()) return;
            if (!handled) {
                await this.reloadBoard();
                return;
            }

            const countEl = this.container.querySelector('.wn-workbench-filter-count');
            const countText = t('corkboard.filter-result-count', {
                matched: String(matchedLoreHeadings?.size ?? totalCount),
                total: String(totalCount)
            });
            if (countEl && countEl.textContent !== countText) countEl.textContent = countText;
        } catch (error) {
            console.error('[WorkbenchView] Failed to refresh mounted lore graph:', error);
        } finally {
            this.isRefreshingLoreGraph = false;
            if (this.hasPendingLoreGraphRefresh) {
                this.hasPendingLoreGraphRefresh = false;
                void this.refreshMountedLoreGraph();
            }
        }
    }

    constructor(leaf: WorkspaceLeaf, plugin: WorkbenchViewPlugin) {
        super(leaf);
        this.plugin = plugin;
        this.isLoreImportantOnly = Boolean(plugin.settings.loreBoardState?.importantOnly);
        this.filterIndex = new WorkbenchFilterIndex(this.app);

        // 监听文件或元数据变化以刷新视图
        this.registerEvent(this.app.vault.on('create', (file) => {
            if (this.isSavingMetadata) return;
            if (this.scheduleLoreFileRefresh(file)) return;
            if (!this.isFileOrPathRelevant(file)) return;
            this.filterIndex.invalidate(file.path);
            this.invalidateForeshadowingCache();
            this.scheduleRefresh(500);
        }));
        this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
            if (this.isSavingMetadata) return;
            if (!this.isFileOrPathRelevant(file, oldPath)) {
                this.scheduleLoreFileRefresh(file, oldPath);
                return;
            }

            if (this.currentBookPath !== null) {
                if (oldPath === this.currentBookPath) {
                    this.setBookPath(file.path);
                    return;
                }
                if (oldPath.length > 0 && this.currentBookPath.startsWith(oldPath + '/')) {
                    const newBookPath = file.path + this.currentBookPath.slice(oldPath.length);
                    this.setBookPath(newBookPath);
                    return;
                }
            }

            if (this.scheduleLoreFileRefresh(file, oldPath)) return;

            this.filterIndex.invalidate(oldPath);
            this.filterIndex.invalidate(file.path);
            this.invalidateForeshadowingCache();
            this.scheduleRefresh(500);
        }));
        this.registerEvent(this.app.vault.on('delete', (file) => {
            if (this.isSavingMetadata) return;
            if (this.scheduleLoreFileRefresh(file)) return;
            if (!this.isFileOrPathRelevant(file)) return;
            this.filterIndex.invalidate(file.path);
            this.invalidateForeshadowingCache();
            this.scheduleRefresh(500);
        }));
        this.registerEvent(this.app.vault.on('modify', (file) => {
            this.handleMarkdownFileChanged(file);
        }));
        this.registerEvent(this.app.metadataCache.on('changed', (file) => {
            this.handleMarkdownFileChanged(file);
        }));
        this.registerEvent(this.app.workspace.on('active-leaf-change', (leaf) => {
            if (!leaf || leaf.view.getViewType() !== 'markdown') return;
            const file = this.app.workspace.getActiveFile();
            if (!file) return;

            // 1. 如果焦点切换到了创作主页 (Homepage)，直接 return 忽略！保持在上一本作品
            const homepagePath = this.plugin.homepageManager?.getHomepageFilePath();
            if (homepagePath && (file.path === homepagePath || file.name === '创作主页.md')) {
                return;
            }

            // 2. 严格检索该文件是否属于某部小说作品根目录（非作品文件/独立笔记返回 ''）
            const bookRoot = findBookRoot(this.app, this.plugin, file, true);

            // 3. 如果该文件不属于任何小说作品（如点出了工作区、打开了独立笔记/草稿），
            // 行为同切换到创作主页/其他侧边栏视图一致：直接 return，不改变 currentBookPath，保持在上一本作品
            if (!bookRoot) return;

            // 4. 只有当确定属于新作品目录时，才进行工作台跟随切换
            if (bookRoot !== this.currentBookPath) {
                this.currentBookPath = bookRoot;
                clearTrajectoryViewport(this.leaf);
                this.filterIndex.clear();
                this.invalidateForeshadowingCache();
                this.cancelPendingCardUpdates();
                this.clearDeferredEditorState();
                this.currentTimelineLoreFilter = [];
                this.currentForeshadowingSelectedTags = [];
                this.currentTimelineFilter = [];
                this.timelinePendingInputDraft = '';
                this.pendingTimelineQuickAddFocus = false;
                void this.reloadBoard();
            }
        }));
        this.registerEvent(
            this.app.workspace.on('webnovel-workbench-lore-updated', () => {
                this.handleLoreUpdated();
            })
        );
        this.registerEvent(
            this.app.workspace.on('webnovel-workbench-boards-changed', () => {
                void this.reloadBoard();
            })
        );
        this.registerEvent(
            this.app.workspace.on('webnovel:tasks-changed', (folderPath?: string) => {
                if (this.sortMode === 'task') {
                    if (folderPath !== undefined) {
                        const target = !folderPath || folderPath === '/' ? '' : folderPath.replace(/^\/+|\/+$/g, '');
                        const current = !this.currentBookPath || this.currentBookPath === '/' ? '' : this.currentBookPath.replace(/^\/+|\/+$/g, '');
                        if (target !== current) return;
                    }
                    void this.reloadBoard();
                }
            })
        );
        this.registerEvent(
            this.app.workspace.on('webnovel-workbench-journey-updated', (bookPath?: string) => {
                if (this.sortMode === 'journey') {
                    if (bookPath !== undefined) {
                        const target = !bookPath || bookPath === '/' ? '' : bookPath.replace(/^\/+|\/+$/g, '');
                        const current = !this.currentBookPath || this.currentBookPath === '/' ? '' : this.currentBookPath.replace(/^\/+|\/+$/g, '');
                        if (target !== current) return;
                    }
                    void this.reloadBoard();
                }
            })
        );
    }

    private getVisibleBoards(): WorkbenchBoardId[] {
        const visibility = this.plugin.settings.workbenchBoardVisibility;
        return WORKBENCH_BOARD_IDS.filter(id => {
            if (!visibility) return true;
            return visibility[id] !== false;
        });
    }

    private resolveActiveSortMode(candidateMode: string | null | undefined): WorkbenchBoardId | null {
        const visibleBoards = this.getVisibleBoards();
        if (visibleBoards.length === 0) {
            return null;
        }
        if (candidateMode && visibleBoards.some(id => id === candidateMode)) {
            return candidateMode as WorkbenchBoardId;
        }
        return visibleBoards[0];
    }

    private invalidateForeshadowingCache(): void {
        this.cachedForeshadowingMap = null;
        this.cachedForeshadowingBookPath = null;
        this.cachedForeshadowingKey = null;
    }

    private getForeshadowingCacheKey(bookPath: string, files: TFile[]): string {
        const fmFolder = bookPath === '/' ? '' : (bookPath || '');
        const fFile = this.plugin.foreshadowingManager?.findForeshadowingFile(fmFolder);
        const fStat = fFile ? `${fFile.path}:${fFile.stat?.mtime ?? 0}` : 'none';
        const chaptersPart = files.map(f => {
            const cache = this.app.metadataCache?.getFileCache(f);
            const mtime = f.stat?.mtime ?? 0;
            const fm = cache?.frontmatter;
            const rawAliases: unknown = fm?.aliases;
            const aliases = rawAliases ? JSON.stringify(rawAliases) : '';
            const rawTitle: unknown = fm?.title;
            const title = typeof rawTitle === 'string' ? rawTitle : JSON.stringify(rawTitle ?? '');
            return `${f.path}:${mtime}:${aliases}:${title}`;
        }).join('|');
        return `${bookPath}::${fStat}::${chaptersPart}`;
    }

    private isFileOrPathRelevant(file: TAbstractFile, extraPath?: string): boolean {
        if (this.currentBookPath === null) return true;
        const currentBook = this.currentBookPath;
        const rootPrefix = (currentBook === '/' || currentBook === '') ? '' : currentBook + '/';
        if (rootPrefix === '') return true;

        if (file.path.startsWith(rootPrefix) || (extraPath && extraPath.startsWith(rootPrefix))) {
            return true;
        }
        if (file.path === currentBook || (extraPath !== undefined && extraPath === currentBook)) {
            return true;
        }
        if (file.path.length > 0 && currentBook.startsWith(file.path + '/')) {
            return true;
        }
        if (extraPath && extraPath.length > 0 && currentBook.startsWith(extraPath + '/')) {
            return true;
        }
        if (file instanceof TFile) {
            if (!this.plugin.cacheManager.isFileInWorkspace(file)) return false;
            const fileBookRoot = findBookRoot(this.app, this.plugin, file, true) || '';
            if (fileBookRoot === currentBook) return true;
        }
        if (extraPath) {
            const extraAbstract = this.app.vault.getAbstractFileByPath(extraPath);
            if (extraAbstract instanceof TFile) {
                if (!this.plugin.cacheManager.isFileInWorkspace(extraAbstract)) return false;
                const extraBookRoot = findBookRoot(this.app, this.plugin, extraAbstract, true) || '';
                if (extraBookRoot === currentBook) return true;
            }
        }
        return false;
    }

    private isCurrentBookForeshadowingFile(file: TFile): boolean {
        if (!this.currentBookPath || !this.plugin.foreshadowingManager) {
            return false;
        }
        const fmFolder = this.currentBookPath === '/' ? '' : this.currentBookPath.replace(/^\/+|\/+$/g, '');
        const currentForeshadowingFile = this.plugin.foreshadowingManager.findForeshadowingFile(fmFolder);
        return currentForeshadowingFile !== null && currentForeshadowingFile.path === file.path;
    }

    private isCurrentBookTimelineFile(file: TFile): boolean {
        if (!this.currentBookPath || !this.plugin.timelineManager) return false;
        const folder = this.currentBookPath === '/' ? '' : this.currentBookPath.replace(/^\/+|\/+$/g, '');
        const timelineFile = this.plugin.timelineManager.getTimelineFile(folder);
        return timelineFile !== null && timelineFile.path === file.path;
    }

    private isCurrentBookNovelInfoFile(file: TFile): boolean {
        if (!this.currentBookPath || !this.plugin.homepageManager) return false;
        const infoFile = this.plugin.homepageManager.findNovelInfoFile(this.currentBookPath);
        return infoFile !== null && infoFile.path === file.path;
    }

    private isLoreFile(file: TFile): boolean {
        return this.isLorePathString(file.path);
    }

    private isLorePathString(path: string): boolean {
        const lorePath = this.plugin.settings.loreFolderName || t('common.default-lore-folder-name');
        return path.includes(`/${lorePath}/`) || path.startsWith(`${lorePath}/`);
    }

    private isEligibleChapterFile(file: TFile): boolean {
        if (this.plugin.settings.enableStrictChapterMode
            && !ChapterSorter.isChapterFile(file.name)
            && !this.plugin.isFileInStrictChapterException(file)) {
            return false;
        }
        const lorePath = this.plugin.settings.loreFolderName || t('common.default-lore-folder-name');
        if (file.path.includes(`/${lorePath}/`) || file.path.startsWith(`${lorePath}/`)) {
            return false;
        }
        return true;
    }

    private getEligibleChapterFiles(): TFile[] {
        const rawFiles = this.getBookMarkdownFiles().filter((file: TFile) => this.isEligibleChapterFile(file));

        const files = rawFiles;
        if (this.plugin.settings.enableSmartChapterSort) {
            const customOrder = this.plugin.settings.customSortOrder || {};
            const comparator = ChapterSorter.createFileComparator(customOrder);
            files.sort(comparator);
        } else {
            files.sort((a: TFile, b: TFile) => a.basename.localeCompare(b.basename));
        }
        return files;
    }

    private canIncrementallyRefresh(file: TFile): boolean {
        if (this.sortMode !== 'default') return false;
        if (this.hasActiveFilter('default') || this.isChapterImportantOnly) return false;
        if (!this.container || !this.container.querySelector('.wn-corkboard-grid')) return false;
        if (!this.isEligibleChapterFile(file)) return false;
        if (!this.findCardElement(file.path)) return false;
        return true;
    }

    private findCardElement(filePath: string): HTMLElement | null {
        if (!this.container) return null;
        const cards = this.container.querySelectorAll('.wn-corkboard-card');
        for (let i = 0; i < cards.length; i++) {
            const card = cards[i] as HTMLElement;
            if (card.getAttribute('data-path') === filePath) {
                return card;
            }
        }
        return null;
    }

    private getCardEditorElement(card: HTMLElement): HTMLElement | null {
        const editor = card.querySelector(
            'input, textarea, [contenteditable="true"], .wn-corkboard-title-input, .wn-corkboard-textarea, .wn-sticky-note-paragraph-editor'
        );
        if (editor) return editor as HTMLElement;
        const doc = card.ownerDocument ?? this.container?.ownerDocument;
        const activeEl = doc?.activeElement as HTMLElement | null;
        if (activeEl && card.contains?.(activeEl)) {
            const tagName = activeEl.tagName?.toUpperCase?.();
            const isContentEditable = Boolean(activeEl.isContentEditable || activeEl.getAttribute?.('contenteditable') === 'true');
            if (tagName === 'INPUT' || tagName === 'TEXTAREA' || isContentEditable) {
                return activeEl;
            }
        }
        return null;
    }

    private getActiveCardEditor(): HTMLElement | null {
        if (!this.container) return null;
        const editor = this.container.querySelector(
            '.wn-corkboard-title-input, .wn-corkboard-textarea, .wn-sticky-note-paragraph-editor, .wn-corkboard-card input, .wn-corkboard-card textarea, .wn-corkboard-card [contenteditable="true"]'
        );
        if (editor) return editor as HTMLElement;
        const doc = this.container.ownerDocument;
        const activeEl = doc?.activeElement as HTMLElement | null;
        if (activeEl && this.container.contains?.(activeEl)) {
            const card = activeEl.closest?.('.wn-corkboard-card') ?? (activeEl.classList?.contains?.('wn-corkboard-card') ? activeEl : null);
            if (card) {
                const tagName = activeEl.tagName?.toUpperCase?.();
                const isContentEditable = Boolean(activeEl.isContentEditable || activeEl.getAttribute?.('contenteditable') === 'true');
                if (tagName === 'INPUT' || tagName === 'TEXTAREA' || isContentEditable) {
                    return activeEl;
                }
            }
        }
        return null;
    }

    private setTrackedTimeout(win: Window, callback: () => void, delay: number): number {
        const entry = { win, id: 0 };
        entry.id = win.setTimeout(() => {
            this.deferredTimerEntries.delete(entry);
            callback();
        }, delay);
        this.deferredTimerEntries.add(entry);
        return entry.id;
    }

    private clearDeferredTimers(): void {
        for (const entry of this.deferredTimerEntries) {
            entry.win.clearTimeout(entry.id);
        }
        this.deferredTimerEntries.clear();
    }

    private clearDeferredEditorListeners(): void {
        for (const [el, reg] of this.deferredEditorCleanups) {
            el.removeEventListener('blur', reg.listener);
        }
        this.deferredEditorCleanups.clear();
    }

    private clearDeferredEditorState(): void {
        this.clearDeferredTimers();
        this.clearDeferredEditorListeners();
        this.hasPendingDeferredFullReload = false;
        this.deferredCardUpdatePaths.clear();
    }

    private handleSaveStateChange(isSaving: boolean): void {
        this.isSavingMetadata = isSaving;
        if (!isSaving && (this.hasPendingDeferredFullReload || this.deferredCardUpdatePaths.size > 0)) {
            const currentBook = this.currentBookPath;
            const currentId = this.currentRenderId;
            const win = this.container?.ownerDocument?.defaultView ?? window;
            this.setTrackedTimeout(win, () => {
                if (this.isClosed || this.currentBookPath !== currentBook || this.currentRenderId !== currentId) {
                    return;
                }
                if (!this.isSavingMetadata) {
                    this.resumeDeferredRefresh(currentBook, currentId);
                }
            }, 0);
        }
    }

    private registerEditorDeferredListener(editorEl: HTMLElement): void {
        if (this.deferredEditorCleanups.has(editorEl)) return;

        const doc = editorEl.ownerDocument ?? this.container?.ownerDocument;
        const win = doc?.defaultView ?? window;
        const registeredBookPath = this.currentBookPath;
        const registeredRenderId = this.currentRenderId;

        const onBlur = () => {
            editorEl.removeEventListener('blur', onBlur);
            this.deferredEditorCleanups.delete(editorEl);

            if (this.isClosed || this.currentBookPath !== registeredBookPath || this.currentRenderId !== registeredRenderId) {
                return;
            }

            if (this.isSavingMetadata) {
                return;
            }

            this.setTrackedTimeout(win, () => {
                if (this.isClosed || this.currentBookPath !== registeredBookPath || this.currentRenderId !== registeredRenderId) {
                    return;
                }
                if (!this.isSavingMetadata) {
                    this.resumeDeferredRefresh(registeredBookPath, registeredRenderId);
                }
            }, 0);
        };

        editorEl.addEventListener('blur', onBlur);
        this.deferredEditorCleanups.set(editorEl, {
            bookPath: registeredBookPath,
            renderId: registeredRenderId,
            win,
            listener: onBlur
        });
    }

    private deferCardUpdateUntilBlur(filePath: string, editorEl: HTMLElement): void {
        this.deferredCardUpdatePaths.add(filePath);
        this.registerEditorDeferredListener(editorEl);
    }

    private resumeDeferredRefresh(expectedBookPath?: string | null, expectedRenderId?: number): void {
        if (this.isClosed) return;
        if (expectedBookPath !== undefined && this.currentBookPath !== expectedBookPath) return;
        if (expectedRenderId !== undefined && this.currentRenderId !== expectedRenderId) return;

        if (this.hasPendingDeferredFullReload) {
            this.hasPendingDeferredFullReload = false;
            this.deferredCardUpdatePaths.clear();
            this.pendingCardUpdates.clear();
            void this.reloadBoard();
            return;
        }

        if (this.deferredCardUpdatePaths.size > 0) {
            for (const path of this.deferredCardUpdatePaths) {
                this.pendingCardUpdates.add(path);
            }
            this.deferredCardUpdatePaths.clear();
            void this.flushPendingCardUpdates();
        }
    }

    private scheduleIncrementalCardRefresh(filePath: string): void {
        this.pendingCardUpdates.add(filePath);
        const win = this.container?.ownerDocument?.defaultView ?? window;
        this.plugin.adaptiveDebounceManager.debounceFixed(this.cardRefreshDebounceKey, () => {
            void this.flushPendingCardUpdates();
        }, 1000, win);
    }

    private async flushPendingCardUpdates(): Promise<void> {
        if (this.isClosed || !this.container) {
            this.pendingCardUpdates.clear();
            return;
        }

        if (this.isReloadingBoard) {
            this.pendingCardUpdates.clear();
            this.hasPendingReload = true;
            return;
        }

        if (this.sortMode !== 'default' || this.hasActiveFilter('default') || this.isChapterImportantOnly) {
            this.pendingCardUpdates.clear();
            void this.reloadBoard();
            return;
        }

        const pathsToProcess = Array.from(this.pendingCardUpdates);
        this.pendingCardUpdates.clear();

        const bookPathAtStart = this.currentBookPath;
        const renderIdAtStart = this.currentRenderId;

        let cardElMap: Map<string, HTMLElement> | null = null;
        if (pathsToProcess.length > 1) {
            cardElMap = new Map<string, HTMLElement>();
            const cards = this.container.querySelectorAll('.wn-corkboard-card');
            for (let i = 0; i < cards.length; i++) {
                const card = cards[i] as HTMLElement;
                const dp = card.getAttribute('data-path');
                if (dp) cardElMap.set(dp, card);
            }
        }

        for (const filePath of pathsToProcess) {
            if (this.isClosed || this.currentBookPath !== bookPathAtStart || this.currentRenderId !== renderIdAtStart) {
                return;
            }

            const oldCard = cardElMap ? (cardElMap.get(filePath) ?? null) : this.findCardElement(filePath);
            if (!oldCard) {
                void this.reloadBoard();
                return;
            }

            const editorEl = this.getCardEditorElement(oldCard);
            if (editorEl) {
                this.deferCardUpdateUntilBlur(filePath, editorEl);
                continue;
            }

            const file = this.app.vault.getAbstractFileByPath(filePath);
            if (!(file instanceof TFile)) {
                void this.reloadBoard();
                return;
            }

            const doc = this.container.ownerDocument;
            const detached = (doc.win as unknown as Window & { createDiv(cls?: string): HTMLDivElement }).createDiv();
            const cardForeshadowings = this.cachedForeshadowingMap?.get(filePath) || [];

            const newCard = ChapterCard.render(
                detached,
                file,
                this.app,
                this.plugin,
                cardForeshadowings,
                {
                    draggable: !this.isDescending,
                    currentBookPath: this.currentBookPath || '',
                    onSaveStateChange: (isSaving) => { this.handleSaveStateChange(isSaving); },
                }
            );

            if (this.isClosed || this.currentBookPath !== bookPathAtStart || this.currentRenderId !== renderIdAtStart) {
                return;
            }

            if (oldCard.hasClass('is-volume-collapsed')) {
                newCard.addClass('is-volume-collapsed');
            }
            oldCard.replaceWith(newCard);
            if (cardElMap) {
                cardElMap.set(filePath, newCard);
            }
        }
    }

    private getChapterMetadataKey(file: TFile): string | undefined {
        const cache = this.app.metadataCache.getFileCache(file);
        if (!cache) return undefined;
        try {
            return JSON.stringify(cache.frontmatter ?? null);
        } catch {
            return undefined;
        }
    }

    private getLoreGraphChapterMetadataKey(file: TFile): string | undefined {
        const cache = this.app.metadataCache.getFileCache(file);
        if (!cache) return undefined;
        try {
            const fm = cache.frontmatter;
            if (!fm) return 'null';
            const normalized: Record<string, unknown> = { ...fm };
            if (Array.isArray(fm.lore)) {
                const names = new Set<string>();
                for (const item of fm.lore) {
                    if (typeof item !== 'string') continue;
                    const cleaned = item.replace(/\s*[×x]\s*\d+$/i, '').trim();
                    if (cleaned) names.add(cleaned);
                }
                normalized.lore = Array.from(names).sort();
            }
            return JSON.stringify(normalized);
        } catch {
            return undefined;
        }
    }

    private handleMarkdownFileChanged(file: TAbstractFile): void {
        if (this.isSavingMetadata) return;
        if (!(file instanceof TFile) || file.extension !== 'md') return;

        if (this.isCurrentBookForeshadowingFile(file)) {
            this.invalidateForeshadowingCache();
            this.scheduleRefresh(WorkbenchView.FORESHADOWING_REFRESH_DEBOUNCE_MS);
            return;
        }

        if (!this.plugin.cacheManager.isFileInWorkspace(file)) return;

        if (this.scheduleLoreFileRefresh(file)) return;

        if (!this.isFileOrPathRelevant(file)) return;

        this.filterIndex.invalidate(file.path);

        // Functional documents or non-chapter files always trigger full refresh
        if (
            this.isCurrentBookTimelineFile(file) ||
            this.isCurrentBookNovelInfoFile(file) ||
            this.isLoreFile(file) ||
            ChapterSorter.isFunctionalDoc(file, this.plugin)
        ) {
            this.scheduleRefresh(1000);
            return;
        }

        // In mounted Lore Graph mode, ignore lore mention count-only churn (e.g. `角色A×3` -> `角色A×4`)
        // and refresh in-place when lore membership actually changes instead of rebuilding the whole board.
        if (this.isLoreGraphMode() && this.mountedLoreGraph && this.isEligibleChapterFile(file)) {
            const key = this.getLoreGraphChapterMetadataKey(file);
            if (key !== undefined) {
                const previous = this.chapterMetadataSnapshots.get(file);
                this.chapterMetadataSnapshots.set(file, key);
                if (previous === key) return;
                this.scheduleMountedLoreGraphRefresh();
                return;
            }
        }

        // Chapter cards and waterfall cards display word counts; other boards only
        // depend on chapter metadata. Unknown metadata still takes the safe full refresh.
        if (this.sortMode !== null && this.sortMode !== 'default'
            && !(this.sortMode === 'timeline' && !this.isTimelineTrajectoryMode)
            && this.isEligibleChapterFile(file)) {
            const key = this.getChapterMetadataKey(file);
            if (key !== undefined) {
                const previous = this.chapterMetadataSnapshots.get(file);
                this.chapterMetadataSnapshots.set(file, key);
                if (previous === key) return;
            }
        }

        if (this.canIncrementallyRefresh(file)) {
            this.scheduleIncrementalCardRefresh(file.path);
        } else {
            this.scheduleRefresh(1000);
        }
    }

    public setBookPath(path: string) {
        if (this.currentBookPath !== path) {
            this.currentBookPath = path;
            clearTrajectoryViewport(this.leaf);
            this.filterIndex.clear();
            this.invalidateForeshadowingCache();
            this.cancelPendingCardUpdates();
            this.clearDeferredEditorState();
            this.currentTimelineLoreFilter = [];
            this.currentForeshadowingSelectedTags = [];
            this.currentTimelineFilter = [];
            this.timelinePendingInputDraft = '';
            this.pendingTimelineQuickAddFocus = false;
            void this.reloadBoard();
            this.app.workspace.trigger('webnovel-workbench-book-changed', path);
        }
    }

    private async handleChapterDrop(fromPath: string, toPath: string, insertAfter: boolean) {
        if (this.isReorderingChapters) return;
        if (fromPath === toPath) return;

        // 【限制】：为了防止跨卷拖拽产生重命名的bug，默认拖拽只能在同一文件夹下进行
        const fromFolder = fromPath.substring(0, fromPath.lastIndexOf('/'));
        const toFolder = toPath.substring(0, toPath.lastIndexOf('/'));
        if (fromFolder !== toFolder) {
            showPluginNotice(t('error.cross-volume-drag-not-supported'));
            return;
        }

        const rawFiles = this.getBookMarkdownFiles().filter((file: TFile) => this.isEligibleChapterFile(file));
        
        const files = getDeterministicChapterDisplayOrder(rawFiles, {
            currentBookPath: this.currentBookPath || '',
            isDescending: false,
            enableSmartChapterSort: this.plugin.settings.enableSmartChapterSort,
            customSortOrder: this.plugin.settings.customSortOrder
        });

        const fromIdx = files.findIndex((f: TFile) => f.path === fromPath);
        const toIdx = files.findIndex((f: TFile) => f.path === toPath);
        if (fromIdx === -1 || toIdx === -1) return;

        let targetIdx = insertAfter ? toIdx + 1 : toIdx;
        if (fromIdx < targetIdx) targetIdx--; 

        if (fromIdx === targetIdx) return;

        const movedFile = files[fromIdx];
        const newFiles = [...files];
        newFiles.splice(fromIdx, 1);
        newFiles.splice(targetIdx, 0, movedFile);

        const startIdx = Math.min(fromIdx, targetIdx);
        const endIdx = Math.max(fromIdx, targetIdx);
        const affectedFiles = newFiles.slice(startIdx, endIdx + 1);

        const renameOperations: { file: TFile, oldName: string, newName: string, newPath: string }[] = [];
        const customOrderUpdates: Record<string, number> = { ...this.plugin.settings.customSortOrder };

        const originalSlots = files.slice(startIdx, endIdx + 1).map((f: TFile) => ({
            file: f,
            ext: ChapterSorter.extractChapterNumber(f.name)
        }));

        const isMainSequenceDecimal = originalSlots.every(s => Boolean(s.ext?.isDecimal));

        const mainSlots = originalSlots.filter(s => {
            if (!s.ext || s.ext.number === -1) return false;
            if (s.ext.isDecimal && !isMainSequenceDecimal) return false;
            return true;
        });

        const mainFiles = affectedFiles.filter(f => {
            const ext = ChapterSorter.extractChapterNumber(f.name);
            if (!ext || ext.number === -1) return false;
            if (ext.isDecimal && !isMainSequenceDecimal) return false;
            return true;
        });

        if (mainSlots.length === mainFiles.length && mainSlots.length > 0) {
            for (let i = 0; i < mainFiles.length; i++) {
                const file = mainFiles[i];
                const targetSlot = mainSlots[i];
                
                if (file.path === targetSlot.file.path) continue;
                
                const ext = ChapterSorter.extractChapterNumber(file.name);
                if (!ext || !ext.numStr || !ext.rulePattern) continue;

                const targetExt = targetSlot.ext;
                if (!targetExt) continue;

                let newNumStr = targetExt.number.toString();
                if (ext.isChinese) {
                    newNumStr = ChapterSorter.toChineseNumber(targetExt.number);
                } else {
                    if (ext.numStr.startsWith('0') && !newNumStr.startsWith('0')) {
                        newNumStr = newNumStr.padStart(ext.numStr.length, '0');
                    }
                }

                const numStr = ext.numStr;
                const regex = new RegExp(ext.rulePattern, 'i');
                const newBasename = file.basename.replace(regex, (match: string, p1: string, p2: string) => {
                    if (p1 === numStr) return match.replace(p1, newNumStr);
                    if (p2 === numStr) return match.replace(p2, newNumStr);
                    return match.replace(numStr, newNumStr);
                });
                
                const newName = `${newBasename}.md`;
                const newPath = file.parent && file.parent.path !== '/' ? `${file.parent.path}/${newName}` : newName;
                
                if (newPath !== file.path) {
                    renameOperations.push({ file, oldName: file.name, newName, newPath });
                }
            }
        }

        let hasCollision = false;
        let collisionMsg = '';
        for (const op of renameOperations) {
            const existing = this.app.vault.getAbstractFileByPath(op.newPath);
            if (existing && !renameOperations.some(o => o.file.path === op.newPath)) {
                hasCollision = true;
                collisionMsg = op.newPath;
                break;
            }
        }

        const executeRenames = async () => {
            this.isReorderingChapters = true;
            this.isSavingMetadata = true;
            try {
                // Step 1: Rename to temporary paths (preserving .md extension) to avoid collisions
                const timestamp = Date.now();
                const tempOps = renameOperations.map((op, idx) => {
                    const originalPath = op.file.path;
                    const baseWithoutExt = op.newPath.replace(/\.md$/i, '');
                    const tempPath = `${baseWithoutExt}_temp_${timestamp}_${idx}.md`;
                    return { ...op, originalPath, tempPath };
                });
                
                const completedStep1: Array<{ file: TFile; originalPath: string }> = [];
                try {
                    for (let i = 0; i < tempOps.length; i++) {
                        const op = tempOps[i];
                        this.plugin.writingJourneyService?.markHandledRename(op.originalPath, op.tempPath);
                        await this.app.fileManager.renameFile(op.file, op.tempPath);
                        completedStep1.push({ file: op.file, originalPath: op.originalPath });
                        if ((i + 1) % 5 === 0) {
                            await new Promise<void>(resolve => window.setTimeout(resolve, 0));
                        }
                    }
                } catch (step1Err) {
                    for (const { file, originalPath } of completedStep1.reverse()) {
                        try {
                            this.plugin.writingJourneyService?.markHandledRename(file.path, originalPath);
                            await this.app.fileManager.renameFile(file, originalPath);
                        } catch { /* rollback best effort */ }
                    }
                    throw step1Err;
                }

                // Step 2: Rename from temporary paths to final paths
                const completedStep2: Array<{ file: TFile; tempPath: string }> = [];
                try {
                    for (let i = 0; i < tempOps.length; i++) {
                        const op = tempOps[i];
                        this.plugin.writingJourneyService?.markHandledRename(op.tempPath, op.newPath);
                        await this.app.fileManager.renameFile(op.file, op.newPath);
                        completedStep2.push({ file: op.file, tempPath: op.tempPath });
                        if ((i + 1) % 5 === 0) {
                            await new Promise<void>(resolve => window.setTimeout(resolve, 0));
                        }
                    }
                } catch (step2Err) {
                    for (const { file, tempPath } of completedStep2.reverse()) {
                        try {
                            this.plugin.writingJourneyService?.markHandledRename(file.path, tempPath);
                            await this.app.fileManager.renameFile(file, tempPath);
                        } catch { /* rollback best effort */ }
                    }
                    for (const { file, originalPath } of completedStep1.reverse()) {
                        try {
                            this.plugin.writingJourneyService?.markHandledRename(file.path, originalPath);
                            await this.app.fileManager.renameFile(file, originalPath);
                        } catch { /* rollback best effort */ }
                    }
                    throw step2Err;
                }

                if (this.currentBookPath && this.plugin.writingJourneyService) {
                    for (const op of tempOps) {
                        const oldTitle = op.oldName.replace(/\.md$/, '');
                        const newTitle = op.newName.replace(/\.md$/, '');
                        try {
                            await this.plugin.writingJourneyService.recordChapterRenamed(
                                this.currentBookPath,
                                op.originalPath,
                                op.newPath,
                                oldTitle,
                                newTitle
                            );
                        } catch (journeyErr) {
                            Logger.error('[WorkbenchView] Failed to record chapter rename journey event:', journeyErr);
                        }
                    }
                }
                
                newFiles.forEach((f, idx) => {
                    const finalPath = renameOperations.find(op => op.file === f)?.newPath || f.path;
                    customOrderUpdates[finalPath] = idx;
                });
                
                this.plugin.settings.customSortOrder = customOrderUpdates;
                await this.plugin.saveSettings();
                this.plugin.fileExplorerPatcher.refreshAllExplorers();
                this.isSavingMetadata = false;
                await this.reloadBoard();
            } catch (e) {
                showPluginNotice(t('workbench.rename-failed', { error: String(e) }) || ('重命名失败: ' + String(e)));
            } finally {
                this.isReorderingChapters = false;
                const win = this.containerEl.ownerDocument?.defaultView ?? window;
                this.setTrackedTimeout(win, () => { this.isSavingMetadata = false; }, 500);
            }
        };

        if (hasCollision) {
            new ConfirmModal(this.app, t('workbench.confirm-overwrite-rename', { name: collisionMsg }) || `目标文件 ${collisionMsg} 已存在，是否强制覆盖重命名？`, () => {
                void executeRenames();
            }).open();
        } else {
            void executeRenames();
        }
    }
    getState(): Record<string, unknown> {
        return {
            ...super.getState(),
            currentBookPath: this.currentBookPath
        };
    }

    async setState(state: Record<string, unknown>, result: ViewStateResult): Promise<void> {
        await super.setState(state, result);
        if (state.currentBookPath) {
            const nextBookPath = state.currentBookPath as string;
            if (this.currentBookPath !== nextBookPath) {
                this.filterIndex.clear();
                clearTrajectoryViewport(this.leaf);
            }
            this.currentBookPath = nextBookPath;
            this.currentTimelineLoreFilter = [];
            this.currentForeshadowingSelectedTags = [];
            this.currentTimelineFilter = [];
            this.timelinePendingInputDraft = '';
            this.pendingTimelineQuickAddFocus = false;
            void this.reloadBoard();
            this.app.workspace.trigger('webnovel-workbench-book-changed', this.currentBookPath);
        }
    }
    getViewType(): string {
        return WORKBENCH_VIEW_TYPE;
    }

    getDisplayText(): string {
        return t('view.workbench');
    }

    getIcon(): string {
        return 'laptop';
    }

    private readonly scrollWorkbenchHorizontally = (event: WheelEvent): void => {
        if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey || event.shiftKey || event.deltaX || !event.deltaY) return;
        const win = this.container.ownerDocument.defaultView;
        const target = event.target as Element | null;
        if (!win || target?.nodeType !== 1) return;

        for (let el: Element | null = target; el && this.container.contains(el); el = el.parentElement) {
            const overflowsX = el.scrollWidth > el.clientWidth;
            const overflowsY = el.scrollHeight > el.clientHeight;
            if (!overflowsX && !overflowsY) continue;

            const style = win.getComputedStyle(el);
            if (overflowsY && (style.overflowY === 'auto' || style.overflowY === 'scroll')) return;
            if (!overflowsX || (style.overflowX !== 'auto' && style.overflowX !== 'scroll')) continue;

            const scale = event.deltaMode === 2 ? el.clientWidth : event.deltaMode === 1 ? (parseFloat(style.lineHeight) || 16) : 1;
            const before = el.scrollLeft;
            el.scrollLeft += event.deltaY * scale;
            if (el.scrollLeft !== before) event.preventDefault();
            return;
        }
    };

    async onOpen(): Promise<void> {
        this.isClosed = false;
        this.sortMode = this.resolveActiveSortMode(this.plugin.settings.corkboardSortMode);
        this.container = this.contentEl;
        this.container.empty();
        this.container.addClass('wn-corkboard-container', 'wn-workbench-container');
        this.container.addEventListener('wheel', this.scrollWorkbenchHorizontally, { passive: false });
        
        if (this.touchPolyfillCleanup) {
            this.touchPolyfillCleanup();
        }
        this.touchPolyfillCleanup = TouchDragPolyfill.register(this.containerEl);

        if (this.draggableListCleanup) {
            this.draggableListCleanup();
        }
        this.draggableListCleanup = DraggableListHelper.init({
            container: this.container,
            itemSelector: '.wn-corkboard-card',
            dragDataMimeType: 'application/wn-chapter-path',
            getDragData: (el) => el.getAttribute('data-path') || '',
            canDrag: () => this.sortMode === 'default' && !this.isDescending,
            onDrop: (fromPath, toPath, insertAfter) => {
                if (this.sortMode !== 'default' || this.isDescending) return;
                void this.handleChapterDrop(fromPath, toPath, insertAfter);
            }
        });

        // 确定当前所处的作品目录
        if (!this.currentBookPath) {
            const context = getCurrentBookContext(this.app, this.plugin, { preferStatusViewContext: true });
            this.currentBookPath = (context === '' || context === null) ? '/' : context;
        }
        if (this.currentBookPath) {
            this.app.workspace.trigger('webnovel-workbench-book-changed', this.currentBookPath);
        }

        await this.renderBoard();
    }

    private closeTimelineFilterDropdown(): void {
        if (!this.activeTimelineFilterDropdown) return;
        const active = this.activeTimelineFilterDropdown;
        this.activeTimelineFilterDropdown = null;
        active.popover.close();
    }

    private toggleTimelineFilterDropdown(
        key: 'type' | 'lore',
        anchorBtn: HTMLButtonElement,
        config: {
            allLabel: string;
            options: readonly string[];
            selected: readonly string[];
            onChange: (next: string[]) => void;
        }
    ): void {
        if (this.activeTimelineFilterDropdown?.key === key && this.activeTimelineFilterDropdown.popover.isDropdownOpen()) {
            this.closeTimelineFilterDropdown();
            return;
        }
        this.closeTimelineFilterDropdown();
        const popover = new MultiSelectDropdownPopover();
        this.activeTimelineFilterDropdown = { key, popover };
        popover.open(anchorBtn, {
            allLabel: config.allLabel,
            options: config.options,
            selected: config.selected,
            onChange: config.onChange,
            onClose: () => {
                if (this.activeTimelineFilterDropdown?.popover === popover) {
                    this.activeTimelineFilterDropdown = null;
                }
            }
        });
    }

    async onClose(): Promise<void> {
        this.isClosed = true;
        this.closeTimelineFilterDropdown();
        this.contentEl.removeEventListener('wheel', this.scrollWorkbenchHorizontally);
        this.chapterMetadataSnapshots = new WeakMap();
        clearTrajectoryViewport(this.leaf);
        this.hasPendingReload = false;
        this.currentRenderId++;
        this.plugin.adaptiveDebounceManager.cancel(this.refreshDebounceKey);
        this.invalidateForeshadowingCache();
        this.cancelPendingCardUpdates();
        this.cancelPendingLoreGraphRefresh();
        this.loreGraphFilterCacheDirty = false;
        this.clearDeferredEditorState();
        this.mountedLoreGraph = null;
        if (this.currentBoardComponent) {
            this.currentBoardComponent.unload();
            this.currentBoardComponent = null;
        }
        this.clearFilterTimer();
        this.cancelPendingFocusRaf();
        this.cancelPendingTimelineScrollRaf();
        this.pendingFilterFocus = null;
        this.pendingTimelineQuickAddFocus = false;
        this.filterIndex.clear();
        if (this.touchPolyfillCleanup) {
            this.touchPolyfillCleanup();
            this.touchPolyfillCleanup = null;
        }
        if (this.draggableListCleanup) {
            this.draggableListCleanup();
            this.draggableListCleanup = null;
        }
        this.container.empty();

        if (this.pendingHistorySave) {
            try {
                await this.pendingHistorySave;
            } catch {
                // Ignore errors during view close
            }
        }
    }

    private clearFilterTimer(): void {
        if (this.filterDebounceTimer !== null) {
            this.filterDebounceTimer.win.clearTimeout(this.filterDebounceTimer.id);
            this.filterDebounceTimer = null;
        }
    }

    private cancelPendingFocusRaf(): void {
        if (this.pendingFocusRaf !== null) {
            this.pendingFocusRaf.win.cancelAnimationFrame(this.pendingFocusRaf.id);
            this.pendingFocusRaf = null;
        }
    }

    private cancelPendingTimelineScrollRaf(): void {
        if (this.pendingTimelineScrollRaf !== null) {
            const { win, id, resolve } = this.pendingTimelineScrollRaf;
            this.pendingTimelineScrollRaf = null;
            win.cancelAnimationFrame(id);
            resolve();
        }
    }


    private renderFilterBar(
        container: HTMLElement,
        mode: 'default' | 'lore' | 'foreshadowing' | 'journey',
        matchedCount: number,
        totalCount: number
    ): void {
        const placeholder = mode === 'default'
            ? t('corkboard.filter-workbench-chapters-placeholder')
            : (mode === 'lore'
                ? t('corkboard.filter-workbench-lore-placeholder')
                : (mode === 'foreshadowing'
                    ? t('corkboard.filter-foreshadowing-placeholder')
                    : t('corkboard.filter-journey-placeholder')));

        const hasImportantToggle = mode === 'default' || mode === 'foreshadowing' || mode === 'lore';
        const isImportantOnly = mode === 'default'
            ? this.isChapterImportantOnly
            : mode === 'foreshadowing'
                ? this.isForeshadowingImportantOnly
                : this.isLoreImportantOnly;

        renderWorkbenchSearchBar({
            container,
            barCls: mode === 'lore' ? 'wn-workbench-filter-bar-lore' : undefined,
            matchedCount,
            totalCount,
            query: this.getFilterDraft(mode),
            tags: this.getFilterTags(mode),
            placeholder,
            filterModeAttr: mode,
            importantOnly: isImportantOnly,
            onToggleImportant: hasImportantToggle ? () => {
                if (mode === 'default') {
                    this.isChapterImportantOnly = !this.isChapterImportantOnly;
                } else if (mode === 'foreshadowing') {
                    this.isForeshadowingImportantOnly = !this.isForeshadowingImportantOnly;
                } else {
                    this.isLoreImportantOnly = !this.isLoreImportantOnly;
                    this.plugin.settings.loreBoardState = {
                        ...this.plugin.settings.loreBoardState,
                        importantOnly: this.isLoreImportantOnly
                    };
                    void this.plugin.saveSettings();
                }
                this.currentRenderId++;
                void this.reloadBoard();
            } : undefined,
            onRenderActions: (mode === 'default' || mode === 'journey') ? (filterActions) => {
                const sortToggle = filterActions.createDiv('clickable-icon wn-workbench-sort-toggle');
                sortToggle.setAttr('role', 'button');
                sortToggle.setAttr('tabindex', '0');
                const isDesc = mode === 'journey' ? this.isJourneyDescending : this.isDescending;
                const label = isDesc ? t('corkboard.sort-descending') : t('corkboard.sort-ascending');
                sortToggle.setAttr('aria-label', label);
                sortToggle.setAttr('aria-pressed', isDesc ? 'true' : 'false');
                setIcon(sortToggle, isDesc ? 'arrow-down-narrow-wide' : 'arrow-up-wide-narrow');

                const toggleSort = () => {
                    if (mode === 'journey') {
                        this.isJourneyDescending = !this.isJourneyDescending;
                    } else {
                        this.isDescending = !this.isDescending;
                    }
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
            } : undefined,
            onRenderTrailing: mode === 'lore' ? (bar) => {
                const layoutSwitcher = bar.createDiv('wn-lore-board-layout-switcher');
                const layoutMode = this.plugin.settings.loreBoardLayout || 'cards';
                const modes = [
                    { id: 'cards', icon: 'layout-grid', label: t('lore.tab-card') },
                    { id: 'table', icon: 'bar-chart-2', label: t('lore.tab-table') },
                    { id: 'graph', icon: 'network', label: t('lore.tab-graph') }
                ] as const;

                for (const m of modes) {
                    const isSelected = layoutMode === m.id;
                    const btn = layoutSwitcher.createDiv({
                        cls: `wn-lore-board-switcher-btn ${isSelected ? 'is-active' : ''}`,
                        attr: {
                            role: 'button',
                            tabindex: '0',
                            'aria-pressed': String(isSelected),
                            'aria-label': m.label
                        }
                    });
                    setIcon(btn, m.icon);
                    setTooltip(btn, m.label);
                    const activateMode = async () => {
                        if ((this.plugin.settings.loreBoardLayout || 'cards') === m.id) return;
                        this.plugin.settings.loreBoardLayout = m.id;
                        await this.plugin.saveSettings();
                        void this.reloadBoard();
                    };
                    btn.onclick = () => { void activateMode(); };
                    btn.addEventListener('keydown', (e: KeyboardEvent) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            void activateMode();
                        }
                    });
                }
            } : undefined,
            onAddTag: (trimmed) => {
                this.addFilterTag(mode, trimmed);
                this.setFilterDraft(mode, '');
            },
            onRemoveTag: (index) => {
                this.removeFilterTag(mode, index);
            },
            onClearAll: () => {
                this.clearFilterForMode(mode);
            },
            onEscapeClearTags: () => {
                if (this.getFilterTags(mode).length > 0) {
                    this.setFilterTags(mode, []);
                    const input = container.querySelector<HTMLInputElement>('.wn-workbench-filter-input');
                    if (input) this.scheduleFilterRefresh(mode, input, true);
                    return true;
                }
                return false;
            },
            onCompositionStart: () => {
                // Do not allow a previous query render to replace the input during IME composition.
                this.currentRenderId++;
                this.clearFilterTimer();
            },
            onRefresh: (input, immediate) => {
                this.scheduleFilterRefresh(mode, input, immediate);
            },
            historyList: this.plugin.settings.workbenchSearchHistory ?? [],
            onSelectHistory: (item) => {
                this.addFilterTag(mode, item);
                this.pendingFilterFocus = {
                    mode,
                    start: this.getFilterDraft(mode).length,
                    end: this.getFilterDraft(mode).length
                };
                this.currentRenderId++;
                void this.reloadBoard();
            },
            onClearHistory: async () => {
                this.plugin.settings.workbenchSearchHistory = [];
                await this.saveSearchHistory();
                this.currentRenderId++;
                void this.reloadBoard();
            }
        });
    }

    private scheduleFilterRefresh(mode: 'default' | 'lore' | 'foreshadowing' | 'journey', input: HTMLInputElement, immediate: boolean = false): void {
        if (this.isClosed) return;
        this.setFilterDraft(mode, input.value);

        this.pendingFilterFocus = {
            mode,
            start: input.selectionStart ?? input.value.length,
            end: input.selectionEnd ?? input.value.length
        };

        const win = input.ownerDocument?.defaultView ?? this.container.ownerDocument.win;
        // Cancel any in-flight render so an older query can never replace newer input.
        this.currentRenderId++;
        this.clearFilterTimer();
        const timerEntry = { win, id: 0 };
        this.filterDebounceTimer = timerEntry;
        timerEntry.id = win.setTimeout(() => {
            if (this.filterDebounceTimer !== timerEntry) return;
            this.filterDebounceTimer = null;
            if (this.isClosed) return;
            void this.reloadBoard();
        }, immediate ? 0 : 200);
    }

    private restorePendingFilterFocus(renderId: number = this.currentRenderId): void {
        const pending = this.pendingFilterFocus;
        if (!pending || this.sortMode !== pending.mode) return;

        const input = this.container.querySelector<HTMLInputElement>(
            `.wn-workbench-filter-input[data-filter-mode="${pending.mode}"]`
        );
        if (!input) return;

        this.pendingFilterFocus = null;
        this.cancelPendingFocusRaf();

        const win = input.ownerDocument?.defaultView ?? this.container.ownerDocument.win;
        const rafEntry = { win, id: 0 };
        this.pendingFocusRaf = rafEntry;
        rafEntry.id = win.requestAnimationFrame(() => {
            if (this.pendingFocusRaf !== rafEntry) return;
            this.pendingFocusRaf = null;
            if (this.isClosed || this.currentRenderId !== renderId) return;
            if (!input.isConnected) return;
            input.focus({ preventScroll: true });
            const max = input.value.length;
            input.setSelectionRange(Math.min(pending.start, max), Math.min(pending.end, max));
        });
    }

    private restorePendingTimelineQuickAddFocus(renderId: number = this.currentRenderId): void {
        if (!this.pendingTimelineQuickAddFocus || this.sortMode !== 'timeline' || this.isTimelineTrajectoryMode) return;
        const input = this.container.querySelector<HTMLInputElement>('.wn-timeline-pending-quick-input');
        if (!input) return;

        this.pendingTimelineQuickAddFocus = false;
        this.cancelPendingFocusRaf();

        const win = input.ownerDocument?.defaultView ?? this.container.ownerDocument.win;
        const rafEntry = { win, id: 0 };
        this.pendingFocusRaf = rafEntry;
        rafEntry.id = win.requestAnimationFrame(() => {
            if (this.pendingFocusRaf !== rafEntry) return;
            this.pendingFocusRaf = null;
            if (this.isClosed || this.currentRenderId !== renderId) return;
            if (!input.isConnected) return;
            input.focus({ preventScroll: true });
        });
    }

    public clearSearchInput(): void {
        const mode = (this.sortMode === 'lore')
            ? 'lore'
            : (this.sortMode === 'foreshadowing'
                ? 'foreshadowing'
                : (this.sortMode === 'journey' ? 'journey' : 'default'));
        this.clearFilterForMode(mode);
        const input = this.container.querySelector<HTMLInputElement>(
            `.wn-workbench-filter-input[data-filter-mode="${mode}"]`
        );
        if (input) {
            input.value = '';
            const clearButton = input.parentElement?.querySelector<HTMLElement>('.wn-workbench-filter-clear');
            if (clearButton) {
                clearButton.classList.remove('is-visible');
                clearButton.setAttribute('aria-hidden', 'true');
            }
            this.scheduleFilterRefresh(mode, input, true);
        } else {
            void this.reloadBoard();
        }
    }

    public async reloadBoard(): Promise<void> {
        this.cancelPendingCardUpdates();
        this.cancelPendingLoreGraphRefresh();
        if (!this.container || this.isClosed) return;
        if (this.isReloadingBoard) {
            this.hasPendingReload = true;
            return;
        }

        const activeEditor = this.getActiveCardEditor();
        if (activeEditor) {
            this.hasPendingDeferredFullReload = true;
            this.registerEditorDeferredListener(activeEditor);
            return;
        }

        this.isReloadingBoard = true;

        try {
            let timelineScrollTop = 0;
            let sidebarScrollTop = 0;
            let pendingListScrollTop = 0;
            let unscheduledListScrollTop = 0;
            let defaultScrollTop = 0;
            if (this.sortMode === 'timeline') {
                const mainCol = this.container.querySelector('.wn-timeline-waterfall-main') as HTMLElement;
                if (mainCol) timelineScrollTop = mainCol.scrollTop;
                const sideCol = this.container.querySelector('.wn-timeline-waterfall-sidebar') as HTMLElement;
                if (sideCol) sidebarScrollTop = sideCol.scrollTop;
                const pendingList = this.container.querySelector('.wn-timeline-pending-list') as HTMLElement;
                if (pendingList) pendingListScrollTop = pendingList.scrollTop;
                const unscheduledList = this.container.querySelector('.wn-timeline-unscheduled-list') as HTMLElement;
                if (unscheduledList) unscheduledListScrollTop = unscheduledList.scrollTop;
                const doc = this.container.ownerDocument;
                const activeEl = doc?.activeElement as HTMLElement | null;
                if (activeEl?.classList?.contains?.('wn-timeline-pending-quick-input')) {
                    this.pendingTimelineQuickAddFocus = true;
                }
            } else {
                const bodyScroll = this.container.querySelector<HTMLElement>('.wn-workbench-body-scroll');
                defaultScrollTop = bodyScroll ? bodyScroll.scrollTop : this.container.scrollTop;
            }

            if (this.currentBookPath) {
                await this.renderBoard();
                if (this.isClosed) return;
            } else {
                const prevComponent = this.currentBoardComponent;
                this.container.empty();
                const header = this.container.createDiv('wn-corkboard-header');
                header.createDiv({ text: t('view.workbench'), cls: 'wn-corkboard-title' });
                header.createEl('p', {
                    text: t('corkboard.please-open-file'),
                    cls: 'wn-corkboard-hint'
                });
                this.mountedLoreGraph = null;
                this.currentBoardComponent = null;
                prevComponent?.unload();
            }

            const renderId = this.currentRenderId;

            if (this.sortMode === 'timeline') {
                await new Promise<void>((resolve) => {
                    this.cancelPendingTimelineScrollRaf();
                    const win = this.container.ownerDocument.defaultView ?? this.container.ownerDocument.win;
                    const rafEntry = { win, id: 0, resolve };
                    this.pendingTimelineScrollRaf = rafEntry;
                    rafEntry.id = win.requestAnimationFrame(() => {
                        if (this.pendingTimelineScrollRaf !== rafEntry) {
                            return;
                        }
                        this.pendingTimelineScrollRaf = null;
                        try {
                            if (!this.isClosed && this.currentRenderId === renderId && this.container && this.sortMode === 'timeline') {
                                const mainCol = this.container.querySelector('.wn-timeline-waterfall-main') as HTMLElement;
                                if (mainCol) mainCol.scrollTop = timelineScrollTop;
                                const sideCol = this.container.querySelector('.wn-timeline-waterfall-sidebar') as HTMLElement;
                                if (sideCol) sideCol.scrollTop = sidebarScrollTop;
                                const pendingList = this.container.querySelector('.wn-timeline-pending-list') as HTMLElement;
                                if (pendingList) pendingList.scrollTop = pendingListScrollTop;
                                const unscheduledList = this.container.querySelector('.wn-timeline-unscheduled-list') as HTMLElement;
                                if (unscheduledList) unscheduledList.scrollTop = unscheduledListScrollTop;
                            }
                        } finally {
                            resolve();
                        }
                    });
                });
            } else {
                const bodyScroll = this.container.querySelector<HTMLElement>('.wn-workbench-body-scroll');
                if (bodyScroll) bodyScroll.scrollTop = defaultScrollTop;
                else this.container.scrollTop = defaultScrollTop;
            }
        } finally {
            this.isReloadingBoard = false;
            if (this.hasPendingReload && !this.isClosed) {
                this.hasPendingReload = false;
                void this.reloadBoard();
            } else if (this.hasPendingLoreGraphRefresh && !this.isRefreshingLoreGraph) {
                this.hasPendingLoreGraphRefresh = false;
                void this.refreshMountedLoreGraph();
            }
        }
    }

    private async getLoreFilterResults(bookPath: string, isStale: () => boolean): Promise<{
        matchedLoreHeadings?: ReadonlySet<string>;
        totalCount: number;
    }> {
        await this.plugin.characterManager.ensureInitialized();
        if (isStale()) return { totalCount: 0 };

        if (this.loreGraphFilterCacheDirty && this.isLoreGraphMode()) {
            this.loreGraphFilterCacheDirty = false;
            for (const file of this.plugin.characterManager.getEffectiveLoreFiles(bookPath === '/' ? '' : bookPath)) {
                this.filterIndex.invalidate(file.path);
            }
        }
        const entries = this.plugin.characterManager.getLoreEntriesInFileOrder(bookPath || '/');
        const candidateEntries = this.isLoreImportantOnly
            ? entries.filter(entry => Boolean(entry.important))
            : entries;
        const tokens = this.getEffectiveTokens('lore');
        let matchedLoreHeadings: ReadonlySet<string> | undefined;
        if (tokens.length > 0) {
            matchedLoreHeadings = await this.filterIndex.filterLoreEntries(
                candidateEntries,
                getLoreAliasesForBook(this.plugin.characterManager, bookPath || '/'),
                tokens,
                isStale
            );
        } else if (this.isLoreImportantOnly) {
            matchedLoreHeadings = new Set(candidateEntries.map(entry => entry.heading));
        }
        return { matchedLoreHeadings, totalCount: entries.length };
    }

    private async renderBoard(): Promise<void> {
        const tStart = performance.now();
        this.cancelPendingFocusRaf();
        this.cancelPendingTimelineScrollRaf();
        const renderId = ++this.currentRenderId;
        const win = this.container.ownerDocument.win as Window & typeof window;
        const buffer = win.createDiv();

        const header = buffer.createDiv('wn-corkboard-header');
        const titleEl = header.createDiv({ cls: 'wn-corkboard-title' });
        titleEl.createSpan({ text: t('view.workbench') });

        if (!this.currentBookPath) {
            header.createEl('p', {
                text: t('corkboard.please-open-file'),
                cls: 'wn-corkboard-hint'
            });
            if (this.currentRenderId !== renderId || this.isClosed) return;
            const prevComponent = this.currentBoardComponent;
            const fragment = win.createFragment();
            while (buffer.firstChild) fragment.appendChild(buffer.firstChild);
            this.container.empty();
            this.container.appendChild(fragment);
            if (this.sortMode !== 'timeline') {
                this.closeTimelineFilterDropdown();
            } else if (this.activeTimelineFilterDropdown?.popover.isDropdownOpen()) {
                const activeKey = this.activeTimelineFilterDropdown.key;
                const nextAnchor = this.container.querySelector<HTMLElement>(`.wn-timeline-mobile-filter-btn[data-timeline-filter-dropdown="${activeKey}"]`);
                if (nextAnchor) {
                    const nextSelected = activeKey === 'type'
                        ? this.currentTimelineFilter
                        : this.currentTimelineLoreFilter;
                    this.activeTimelineFilterDropdown.popover.reanchor(nextAnchor, nextSelected);
                } else {
                    this.closeTimelineFilterDropdown();
                }
            }
            this.currentBoardComponent = null;
            prevComponent?.unload();
            return;
        }

        let displayBookName = t('corkboard.vault-root');
        if (this.currentBookPath && this.currentBookPath !== '/') {
            const parts = this.currentBookPath.split('/');
            displayBookName = parts[parts.length - 1];
        }

        const hintEl = header.createEl('p', { cls: 'wn-corkboard-hint' });
        hintEl.appendText(t('corkboard.current-novel', { name: displayBookName }) + ' ');
        const switchSpan = hintEl.createSpan({ text: t('corkboard.click-to-switch'), cls: 'wn-corkboard-switch-novel' });

        switchSpan.onclick = (e) => {
            const menu = new Menu();
            const rawNovels = this.plugin.homepageManager!.getNovelFolders();
            const novels = sortNovelFoldersForSwitchMenu(rawNovels, {
                enableSmartChapterSort: this.plugin.settings.enableSmartChapterSort,
                customSortOrder: this.plugin.settings.customSortOrder
            });
            for (const novel of novels) {
                menu.addItem((item) => {
                    item.setTitle(novel.metadata?.name || novel.folderName)
                        .setIcon('book')
                        .onClick(() => {
                            this.setBookPath(novel.folderPath);
                        });
                });
            }
            menu.showAtMouseEvent(e);
        };

        this.sortMode = this.resolveActiveSortMode(this.sortMode ?? this.plugin.settings.corkboardSortMode);

        const capturedSortMode = this.sortMode;
        const capturedTrajectoryMode = this.isTimelineTrajectoryMode;
        const capturedLoreLayout = this.plugin.settings.loreBoardLayout || 'cards';
        const capturedBookPath = this.currentBookPath;
        const capturedRenderId = renderId;

        const isRenderStale = () => (
            this.isClosed ||
            this.currentRenderId !== capturedRenderId ||
            this.currentBookPath !== capturedBookPath ||
            this.sortMode !== capturedSortMode ||
            this.isTimelineTrajectoryMode !== capturedTrajectoryMode ||
            (this.plugin.settings.loreBoardLayout || 'cards') !== capturedLoreLayout
        );

        const loreLayout = this.plugin.settings.loreBoardLayout || 'cards';
        const isTrajectory = this.sortMode === 'timeline' && this.isTimelineTrajectoryMode;

        let needsChapters = false;
        let needsForeshadowing = false;

        if (this.sortMode === 'default') {
            needsChapters = true;
            needsForeshadowing = true;
        } else if (this.sortMode === 'timeline') {
            needsChapters = true;
            if (!isTrajectory) {
                needsForeshadowing = true;
            }
        } else if (this.sortMode === 'lore') {
            if (loreLayout === 'table') {
                needsChapters = true;
            }
        }

        let files: TFile[] = [];
        if (needsChapters) {
            files = this.getEligibleChapterFiles();
            if (this.sortMode !== 'default' && !(this.sortMode === 'timeline' && !this.isTimelineTrajectoryMode)) {
                for (const file of files) {
                    const key = this.getChapterMetadataKey(file);
                    if (key !== undefined) this.chapterMetadataSnapshots.set(file, key);
                }
            }
        }
        const tFiles = performance.now();
        Logger.info(`[Perf Phase] Workbench.getFiles & sort: ${(tFiles - tStart).toFixed(2)}ms`);

        // 解析伏笔（获取待回收列表并构建映射表，带内存 Cache 防重复建模）
        let foreshadowingMap = new Map<string, ParsedForeshadowingEntry[]>();

        if (needsForeshadowing) {
            const cacheKey = this.getForeshadowingCacheKey(this.currentBookPath, files);
            if (this.cachedForeshadowingMap && this.cachedForeshadowingBookPath === this.currentBookPath && this.cachedForeshadowingKey === cacheKey) {
                foreshadowingMap = this.cachedForeshadowingMap;
            } else {
                const fmFolder = this.currentBookPath === '/' ? '' : (this.currentBookPath || '');
                const targetBookPath = this.currentBookPath;
                const computedMap = this.plugin.foreshadowingManager
                    ? await this.plugin.foreshadowingManager.buildChapterForeshadowingMap(fmFolder, files, this.app.vault)
                    : new Map<string, ParsedForeshadowingEntry[]>();

                if (isRenderStale()) {
                    return;
                }
                foreshadowingMap = computedMap;
                this.cachedForeshadowingMap = computedMap;
                this.cachedForeshadowingBookPath = targetBookPath;
                this.cachedForeshadowingKey = cacheKey;
            }
        }

        const tForeshadowing = performance.now();
        Logger.info(`[Perf Phase] Workbench.foreshadowingMap: ${(tForeshadowing - tFiles).toFixed(2)}ms`);

        // 头部按钮容器（样式由 .wn-corkboard-header-buttons 管理）
        const buttonsContainer = header.createDiv('wn-corkboard-header-buttons');
        let triggerTimelineAddNode: (() => Promise<void>) | null = null;

        const infoFile = this.plugin.homepageManager?.findNovelInfoFile(this.currentBookPath || '');
        if (infoFile) {
            const meta = await this.plugin.homepageManager?.getNovelMetadata(this.currentBookPath || '');
            if (isRenderStale()) return;
            if (meta?.series?.trim()) {
                titleEl.createSpan({
                    text: ` · ${meta.series.trim()}`,
                    cls: 'wn-workbench-series-subtitle'
                });
            }
            let currentStatus = meta?.status || 'ongoing';

            const statusBtn = buttonsContainer.createDiv({ cls: 'wn-corkboard-novel-status-btn' });
            statusBtn.textContent = getNovelStatusText(currentStatus);
            statusBtn.onclick = (e: MouseEvent) => {
                const menu = new Menu();
                const statuses = ['ongoing', 'stockpiling', 'paused', 'completed'] as const;
                for (const st of statuses) {
                    menu.addItem((item) => {
                        item.setTitle(getNovelStatusText(st))
                            .setChecked(currentStatus === st)
                            .onClick(async () => {
                                if (currentStatus === st) return;
                                const oldStatus = currentStatus;
                                currentStatus = st;
                                statusBtn.setText(getNovelStatusText(st));
                                await this.app.vault.process(infoFile, (data) => {
                                    return data.split(/\r?\n/).map(line => {
                                        const match = line.match(/\*\*(.+?)\*\*[：:]\s*(.*)/);
                                        if (match) {
                                            const label = match[1];
                                            if (label === getNovelInfoLabel('status') || label === '状态' || label === 'Status') {
                                                return `**${label}**：${getNovelStatusText(st)}`;
                                            }
                                        }
                                        return line;
                                    }).join('\n');
                                });
                                if (this.currentBookPath && this.plugin.writingJourneyService) {
                                    try {
                                        await this.plugin.writingJourneyService.recordWorkStatusChanged(
                                            this.currentBookPath,
                                            oldStatus,
                                            st
                                        );
                                    } catch (journeyErr) {
                                        Logger.error('[WorkbenchView] Failed to record work status journey event:', journeyErr);
                                    }
                                }
                                showPluginNotice(t('corkboard.status-updated', { status: getNovelStatusText(st) }) || `状态已更新：${getNovelStatusText(st)}`);
                            });
                    });
                }
                menu.showAtMouseEvent(e);
            };
        }

        if (this.sortMode === 'default') {
            const bookFolderPath = this.currentBookPath === '/' ? '/' : (this.currentBookPath || '');
            const bookFolder = this.app.vault.getAbstractFileByPath(bookFolderPath || '/');
            if (bookFolder instanceof TFolder) {
                const mergeChaptersBtn = buttonsContainer.createDiv({ cls: 'wn-corkboard-merge-chapters-btn' });
                mergeChaptersBtn.textContent = t('menu.merge-chapters');
                mergeChaptersBtn.onclick = () => {
                    void this.plugin.menuManager.openChapterMerge(bookFolder).catch(console.error);
                };
            }
        }

        if (this.sortMode === 'timeline') {
            const newTimelineNodeBtn = buttonsContainer.createDiv({ cls: 'wn-corkboard-new-timeline-node-btn' });
            newTimelineNodeBtn.textContent = t('corkboard.new-timeline-node');
            newTimelineNodeBtn.onclick = () => {
                void triggerTimelineAddNode?.();
            };
        }

        if (this.sortMode === 'lore') {
            const newLoreBtn = buttonsContainer.createDiv({ cls: 'wn-corkboard-new-lore-btn' });
            newLoreBtn.textContent = t('modal.add-new-lore');
            newLoreBtn.onclick = () => {
                new AddLoreModal(this.app, this.plugin, '', this.currentBookPath || '').open();
            };
        } else if (this.sortMode === 'foreshadowing') {
            if (typeof this.plugin.foreshadowingManager?.addPlannedForeshadowing === 'function') {
                const newForeshadowingBtn = buttonsContainer.createDiv({ cls: 'wn-corkboard-new-foreshadowing-btn' });
                newForeshadowingBtn.textContent = t('modal.add-foreshadowing');
                newForeshadowingBtn.onclick = () => {
                    const fm = this.plugin.foreshadowingManager;
                    if (!fm?.addPlannedForeshadowing) return;
                    const bookFolder = this.currentBookPath === '/' ? '' : (this.currentBookPath || '');
                    void (async () => {
                        let extraTags: string[] = [];
                        try {
                            if (fm.getExistingTagsByFolder) {
                                extraTags = await fm.getExistingTagsByFolder(bookFolder);
                            }
                        } catch {
                            // Graceful fallback
                        }
                        new ForeshadowingEditModal({
                            app: this.app,
                            plugin: this.plugin,
                            folderPath: bookFolder,
                            mode: 'create',
                            extraTags,
                            onSubmit: async (data) => {
                                const res = await fm.addPlannedForeshadowing!(bookFolder, {
                                    description: data.description,
                                    tags: data.tags,
                                    expectedRecovery: data.expectedRecovery
                                });
                                if (!res.created) {
                                    showPluginNotice(t('notice.foreshadowing-duplicate'));
                                    return false;
                                }
                                showPluginNotice(t('notice.foreshadowing-added'));
                                this.invalidateForeshadowingCache();
                                void this.reloadBoard();
                                return true;
                            }
                        }).open();
                    })();
                };
            }
        } else if (this.sortMode === 'task') {
            const newTaskBtn = buttonsContainer.createDiv({ cls: 'wn-corkboard-new-task-btn mod-cta' });
            newTaskBtn.textContent = t('modal.new-task') || '添加任务';
            newTaskBtn.onclick = async () => {
                const bookFolder = this.currentBookPath === '/' ? '' : (this.currentBookPath || '');
                const manager = this.plugin.taskManager;

                await manager.reconcileTasks(bookFolder);
                const existingEntries = await manager.loadEntries(bookFolder);
                const nextPeriod = manager.getNextPeriod(existingEntries || []);
                const lastPlatform = existingEntries && existingEntries.length > 0
                    ? existingEntries[existingEntries.length - 1].platform
                    : '';

                new TaskAddModal(
                    this.app,
                    manager,
                    nextPeriod,
                    lastPlatform,
                    async (entry) => {
                        await manager.addEntry(entry, bookFolder);
                        showPluginNotice(t('notice.task-added') || '任务已添加');
                    },
                    bookFolder
                ).open();
            };
        } else if (this.sortMode === 'default' || (this.sortMode === 'timeline' && !this.isTimelineTrajectoryMode)) {
            // 右上角：新增章节按钮（仅全章节看板与时间线瀑布流显示）
            const newChapterBtn = buttonsContainer.createDiv({ cls: 'wn-corkboard-new-chapter-btn' });
            newChapterBtn.textContent = t('corkboard.new-chapter');
            newChapterBtn.onclick = () => {
                const resolvedFiles = needsChapters ? files : this.getEligibleChapterFiles();
                const creationFiles = getDeterministicChapterDisplayOrder(resolvedFiles, {
                    currentBookPath: this.currentBookPath || '',
                    isDescending: false,
                    // Creation needs semantic volume/chapter order even when the board follows native file ordering.
                    enableSmartChapterSort: true,
                    customSortOrder: this.plugin.settings.customSortOrder
                });
                const chapterFolder = getLatestChapterFolderPath(this.currentBookPath || '/', creationFiles);
                const normalizedTarget = chapterFolder === '/' ? '/' : chapterFolder.replace(/\/+$/, '');
                const siblingFiles = creationFiles.filter((file: TFile) => {
                    const parentPath = (!file.parent?.path || file.parent.path === '/') ? '/' : file.parent.path.replace(/\/+$/, '');
                    return parentPath === normalizedTarget;
                });
                let defaultPrefix = '01 ';
                if (siblingFiles.length > 0) {
                    const siblingNames = siblingFiles.map((f: TFile) => f.basename);
                    for (let i = siblingFiles.length - 1; i >= 0; i--) {
                        const nextName = ChapterSorter.getNextChapterName(siblingFiles[i].basename, siblingNames);
                        if (nextName) {
                            defaultPrefix = nextName.replace(/\.md$/, '').trimEnd() + ' ';
                            break;
                        }
                    }
                }

                new NewChapterModal(this.app, this.plugin, defaultPrefix, (title, templateContent) => {
                    const folder = chapterFolder === '/' ? '' : (chapterFolder + '/');
                    const newPath = folder + title + '.md';
                    this.isSavingMetadata = true;
                    this.plugin.writingJourneyService?.markHandledCreate(newPath);
                    this.app.vault.create(newPath, templateContent).then(async (_file) => {
                        if (this.currentBookPath && this.plugin.writingJourneyService) {
                            try {
                                await this.plugin.writingJourneyService.recordChapterCreated(
                                    this.currentBookPath,
                                    newPath,
                                    title,
                                    'workbench'
                                );
                            } catch (journeyErr) {
                                Logger.error('[WorkbenchView] Failed to record chapter create journey event:', journeyErr);
                            }
                        }
                        showPluginNotice((t('corkboard.new-chapter-success')) + title);
                        // 留在工作台，仅刷新面板
                        void this.reloadBoard();
                        const win = this.containerEl.ownerDocument?.defaultView ?? window;
                        this.setTrackedTimeout(win, () => {
                            this.isSavingMetadata = false;
                        }, 1500); // 避免 metadataCache changed 事件引发的二次刷新跳动
                    }).catch(e => {
                        this.isSavingMetadata = false;
                        console.error(e);
                        showPluginNotice(t('corkboard.new-chapter-failed'));
                    });
                }).open();
            };
        }

        // 渲染顶部的多个 Toggle 切换按钮
        const toggleGroup = header.createDiv('wn-corkboard-toggle-group');
        const visibleBoards = this.getVisibleBoards();

        const saveSortMode = () => {
            this.plugin.adaptiveDebounceManager.debounceFixed('save-corkboard-sort-mode', () => {
                void this.plugin.saveSettings();
            }, 2000);
        };

        const updateButtonActive = (activeBtn: HTMLElement) => {
            toggleGroup.querySelectorAll('.wn-corkboard-toggle-btn').forEach(b => {
                b.removeClass('active');
                b.setAttribute('aria-pressed', 'false');
            });
            activeBtn.addClass('active');
            activeBtn.setAttribute('aria-pressed', 'true');
        };

        visibleBoards.forEach((boardId) => {
            const label = getWorkbenchBoardLabel(boardId);
            const isSelected = this.sortMode === boardId;

            const btn = toggleGroup.createSpan({
                text: label,
                cls: `wn-corkboard-toggle-btn ${isSelected ? 'active' : ''}`,
                attr: {
                    role: 'button',
                    tabindex: '0',
                    'aria-pressed': String(isSelected)
                }
            });

            const selectBoard = () => {
                if (this.sortMode === boardId) return;
                updateButtonActive(btn);
                this.sortMode = boardId;
                clearTrajectoryViewport(this.leaf);
                this.plugin.settings.corkboardSortMode = boardId;
                saveSortMode();
                void this.reloadBoard();
            };
            btn.onclick = selectBoard;
            btn.addEventListener('keydown', (e: KeyboardEvent) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectBoard();
                }
            });
        });

        let loadedTimelineEntries: TimelineEntry[] | null | undefined;
        let loadedPendingEvents: PendingTimelineEvent[] | undefined;
        let loadedSpans: TimelineSpan[] | undefined;
        if (this.sortMode === 'timeline') {
            const bar = header.createDiv('wn-workbench-filter-bar wn-workbench-timeline-layout-bar');

            const filterContainer = bar.createDiv('wn-timeline-workbench-filters');

            const timelineManager = this.plugin.timelineManager;
            const bookFolder = this.currentBookPath === '/' ? '' : (this.currentBookPath || '');
            if (timelineManager.loadDocument) {
                const loadedDoc = await timelineManager.loadDocument(bookFolder);
                loadedTimelineEntries = loadedDoc ? loadedDoc.entries : null;
                loadedPendingEvents = loadedDoc ? loadedDoc.pendingEvents : [];
                loadedSpans = loadedDoc ? (loadedDoc.spans || []) : [];
            } else {
                loadedTimelineEntries = await timelineManager.loadEntries(bookFolder);
                loadedPendingEvents = [];
                loadedSpans = [];
            }
            const allEntries = loadedTimelineEntries || [];

            // 1. Type Filter (multi-select)
            const typeOptions = collectTimelineTypeOptions(
                this.plugin.settings.timeline?.defaultTypes || [],
                allEntries,
                [...loadedPendingEvents, ...loadedSpans]
            );

            if (typeOptions.length > 0) {
                new MultiSelectFilterRow({
                    container: filterContainer,
                    cls: 'wn-lore-file-tabs wn-timeline-type-filter-row',
                    buttonCls: 'wn-lore-file-tab',
                    allLabel: t('common.all-types'),
                    options: typeOptions,
                    selected: this.currentTimelineFilter,
                    onChange: (selected) => {
                        this.currentTimelineFilter = Array.from(selected);
                        void this.reloadBoard();
                    }
                });
            }

            // 2. Lore Filter (multi-select)
            const loreOptionsSet = new Set<string>();
            allEntries.forEach(e => {
                getTimelineEntryLores(e).forEach(l => loreOptionsSet.add(l));
            });
            loadedPendingEvents.forEach(p => {
                (p.lores || []).forEach(l => loreOptionsSet.add(l));
            });
            const loreOptions = Array.from(loreOptionsSet);

            if (loreOptions.length > 0) {
                new MultiSelectFilterRow({
                    container: filterContainer,
                    cls: 'wn-lore-file-tabs wn-timeline-lore-filter-row',
                    buttonCls: 'wn-lore-file-tab',
                    allLabel: t('common.all-lore'),
                    options: loreOptions,
                    selected: this.currentTimelineLoreFilter,
                    onChange: (selected) => {
                        this.currentTimelineLoreFilter = Array.from(selected);
                        void this.reloadBoard();
                    }
                });
            }

            if (typeOptions.length > 0 || loreOptions.length > 0) {
                const mobileFilters = filterContainer.createDiv('wn-timeline-mobile-filters');
                const formatCompactFilterText = (selected: string[], allLabel: string): string => {
                    if (selected.length === 0) return allLabel;
                    if (selected.length === 1) return selected[0];
                    return `${selected[0]} +${selected.length - 1}`;
                };

                if (typeOptions.length > 0) {
                    const typeSelected = this.currentTimelineFilter.filter(v => typeOptions.includes(v));
                    const isTypeDropdownOpen = this.activeTimelineFilterDropdown?.key === 'type'
                        && this.activeTimelineFilterDropdown.popover.isDropdownOpen();
                    const typeBtn = mobileFilters.createEl('button', {
                        type: 'button',
                        cls: typeSelected.length > 0
                            ? 'wn-timeline-mobile-filter-btn is-active'
                            : 'wn-timeline-mobile-filter-btn'
                    });
                    typeBtn.setAttr('data-timeline-filter-dropdown', 'type');
                    typeBtn.setAttr('aria-haspopup', 'listbox');
                    typeBtn.setAttr('aria-expanded', isTypeDropdownOpen ? 'true' : 'false');
                    typeBtn.setAttr('aria-pressed', typeSelected.length > 0 ? 'true' : 'false');
                    typeBtn.createSpan({
                        cls: 'wn-timeline-mobile-filter-label',
                        text: formatCompactFilterText(typeSelected, t('common.all-types'))
                    });
                    const chevron = typeBtn.createSpan({ cls: 'wn-timeline-mobile-filter-icon' });
                    chevron.setAttr('aria-hidden', 'true');
                    setIcon(chevron, 'chevron-down');
                    typeBtn.addEventListener('click', () => {
                        this.toggleTimelineFilterDropdown('type', typeBtn, {
                            allLabel: t('common.all-types'),
                            options: typeOptions,
                            selected: this.currentTimelineFilter.filter(v => typeOptions.includes(v)),
                            onChange: (nextSelected) => {
                                this.currentTimelineFilter = nextSelected;
                                void this.reloadBoard();
                            }
                        });
                    });
                }

                if (loreOptions.length > 0) {
                    const loreSelected = this.currentTimelineLoreFilter.filter(v => loreOptions.includes(v));
                    const isLoreDropdownOpen = this.activeTimelineFilterDropdown?.key === 'lore'
                        && this.activeTimelineFilterDropdown.popover.isDropdownOpen();
                    const loreBtn = mobileFilters.createEl('button', {
                        type: 'button',
                        cls: loreSelected.length > 0
                            ? 'wn-timeline-mobile-filter-btn is-active'
                            : 'wn-timeline-mobile-filter-btn'
                    });
                    loreBtn.setAttr('data-timeline-filter-dropdown', 'lore');
                    loreBtn.setAttr('aria-haspopup', 'listbox');
                    loreBtn.setAttr('aria-expanded', isLoreDropdownOpen ? 'true' : 'false');
                    loreBtn.setAttr('aria-pressed', loreSelected.length > 0 ? 'true' : 'false');
                    loreBtn.createSpan({
                        cls: 'wn-timeline-mobile-filter-label',
                        text: formatCompactFilterText(loreSelected, t('common.all-lore'))
                    });
                    const chevron = loreBtn.createSpan({ cls: 'wn-timeline-mobile-filter-icon' });
                    chevron.setAttr('aria-hidden', 'true');
                    setIcon(chevron, 'chevron-down');
                    loreBtn.addEventListener('click', () => {
                        this.toggleTimelineFilterDropdown('lore', loreBtn, {
                            allLabel: t('common.all-lore'),
                            options: loreOptions,
                            selected: this.currentTimelineLoreFilter.filter(v => loreOptions.includes(v)),
                            onChange: (nextSelected) => {
                                this.currentTimelineLoreFilter = nextSelected;
                                void this.reloadBoard();
                            }
                        });
                    });
                }

                if (this.currentTimelineFilter.length > 0 || this.currentTimelineLoreFilter.length > 0) {
                    const clearBtn = mobileFilters.createEl('button', {
                        type: 'button',
                        cls: 'wn-timeline-mobile-filter-clear'
                    });
                    clearBtn.setAttr('aria-label', t('corkboard.filter-clear'));
                    setTooltip(clearBtn, t('corkboard.filter-clear'));
                    setIcon(clearBtn, 'x');
                    clearBtn.addEventListener('click', () => {
                        this.closeTimelineFilterDropdown();
                        this.currentTimelineFilter = [];
                        this.currentTimelineLoreFilter = [];
                        void this.reloadBoard();
                    });
                }
            }

            const layoutSwitcher = bar.createDiv('wn-lore-board-layout-switcher');
            const modes = [
                { trajectory: false, icon: 'list', label: t('trajectory.tab-waterfall') },
                { trajectory: true, icon: 'route', label: t('trajectory.tab-trajectory') }
            ];
            for (const mode of modes) {
                const btn = layoutSwitcher.createDiv(`wn-lore-board-switcher-btn ${this.isTimelineTrajectoryMode === mode.trajectory ? 'is-active' : ''}`);
                btn.setAttr('role', 'button');
                btn.setAttr('tabindex', '0');
                btn.setAttr('aria-pressed', this.isTimelineTrajectoryMode === mode.trajectory ? 'true' : 'false');
                setIcon(btn, mode.icon);
                setTooltip(btn, mode.label);
                const selectMode = () => {
                    if (this.isTimelineTrajectoryMode === mode.trajectory) return;
                    this.isTimelineTrajectoryMode = mode.trajectory;
                    clearTrajectoryViewport(this.leaf);
                    void this.reloadBoard();
                };
                btn.onclick = selectMode;
                btn.addEventListener('keydown', (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        selectMode();
                    }
                });
            }
        }

        let filteredChapterFiles = files;
        let matchedLoreHeadings: ReadonlySet<string> | undefined;
        let foreshadowingEntriesList: ParsedForeshadowingEntry[] = [];
        let foreshadowingFileObj: TFile | null = null;

        if (this.sortMode === 'default') {
            const displayFiles = getDeterministicChapterDisplayOrder(files, {
                currentBookPath: this.currentBookPath || '',
                isDescending: this.isDescending,
                enableSmartChapterSort: this.plugin.settings.enableSmartChapterSort,
                customSortOrder: this.plugin.settings.customSortOrder
            });
            const candidateFiles = this.isChapterImportantOnly
                ? displayFiles.filter(file => {
                    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
                    return Boolean(frontmatter?.important === true || frontmatter?.['重要'] === true);
                })
                : displayFiles;
            filteredChapterFiles = await this.filterIndex.filterChapters(
                candidateFiles,
                this.getEffectiveTokens('default'),
                (file) => {
                    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
                    return frontmatter?.synopsis ?? frontmatter?.Synopsis ?? frontmatter?.['摘要'] ?? '';
                },
                (file) => {
                    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
                    return frontmatter?.status || frontmatter?.Status || frontmatter?.['状态'] || 'unwritten';
                },
                () => this.currentRenderId !== renderId || this.isClosed
            );
            if (this.currentRenderId !== renderId) return;
            this.renderFilterBar(header, 'default', filteredChapterFiles.length, files.length);
        } else if (this.sortMode === 'lore') {
            const loreFilter = await this.getLoreFilterResults(capturedBookPath, isRenderStale);
            if (isRenderStale()) return;
            matchedLoreHeadings = loreFilter.matchedLoreHeadings;
            this.renderFilterBar(header, 'lore', matchedLoreHeadings?.size ?? loreFilter.totalCount, loreFilter.totalCount);
        } else if (this.sortMode === 'foreshadowing') {
            if (this.currentBookPath && this.plugin.foreshadowingManager) {
                const fmFolder = this.currentBookPath === '/' ? '' : this.currentBookPath;
                foreshadowingFileObj = this.plugin.foreshadowingManager.findForeshadowingFile(fmFolder);
                if (foreshadowingFileObj) {
                    const content = await this.app.vault.cachedRead(foreshadowingFileObj);
                    this.plugin.foreshadowingManager.ensureNormalizedTagFormat?.(foreshadowingFileObj, content);
                    foreshadowingEntriesList = this.plugin.foreshadowingManager.parseEntries(content);
                }
            }
            if (isRenderStale()) return;

            const fTokens = this.getEffectiveTokens('foreshadowing');
            const selectedTags = this.currentForeshadowingSelectedTags;
            const onlyImportant = this.isForeshadowingImportantOnly;
            const hasFilter = Boolean(fTokens.length > 0 || selectedTags.length > 0 || onlyImportant);
            const matchedForeshadowingCount = hasFilter
                ? ForeshadowingBoardRenderer.filterEntries(foreshadowingEntriesList, {
                    query: this.getEffectiveTokens('foreshadowing'),
                    selectedTags,
                    onlyImportant
                }).length
                : foreshadowingEntriesList.length;

            this.renderFilterBar(
                header,
                'foreshadowing',
                matchedForeshadowingCount,
                foreshadowingEntriesList.length
            );
        } else if (this.sortMode === 'journey') {
            const journeyResult = this.currentBookPath
                ? await this.plugin.writingJourneyService?.getJourneyLog(this.currentBookPath)
                : null;
            const rawEvents = journeyResult?.status === 'valid' ? (journeyResult.log?.events || []) : [];
            const jTokens = this.getEffectiveTokens('journey');
            const jMatchedCount = jTokens.length > 0
                ? rawEvents.filter(ev => WritingJourneyBoardRenderer.matchesQuery(ev, jTokens)).length
                : rawEvents.length;
            if (isRenderStale()) return;
            this.renderFilterBar(
                header,
                'journey',
                jMatchedCount,
                rawEvents.length
            );
        }

        const renderComponent = new Component();
        renderComponent.load();
        let refreshLoreGraph: LoreBoardGraphRefresh | void = undefined;
        try {
            if (this.sortMode === 'timeline') {
                await TimelineBoardRenderer.render({
                    app: this.app,
                    plugin: this.plugin,
                    ownerComponent: renderComponent,
                    sourceLeaf: this.leaf,
                    container: buffer,
                    files,
                    foreshadowingMap,
                    currentBookPath: this.currentBookPath || '',
                    loadedEntries: loadedTimelineEntries,
                    loadedPendingEvents,
                    loadedSpans,
                    currentTimelineFilter: this.currentTimelineFilter,
                    currentTimelineLoreFilter: this.currentTimelineLoreFilter,
                    onSaveStateChange: (isSaving) => { this.handleSaveStateChange(isSaving); },
                    reloadBoard: () => { void this.reloadBoard(); },
                    getChapterEvents: (file, fallbackMap) => this.getChapterEvents(file, fallbackMap),
                    isUnscheduledDescending: this.isTimelineUnscheduledDescending,
                    onToggleUnscheduledSort: () => {
                        this.isTimelineUnscheduledDescending = !this.isTimelineUnscheduledDescending;
                        this.currentRenderId++;
                        void this.reloadBoard();
                    },
                    isTrajectoryMode: this.isTimelineTrajectoryMode,
                    trajectoryLaneMode: this.trajectoryLaneMode,
                    onToggleTrajectoryLaneMode: () => {
                        this.trajectoryLaneMode = this.trajectoryLaneMode === 'lore' ? 'type' : 'lore';
                        clearTrajectoryViewport(this.leaf, { preserveFullscreen: true });
                        void this.reloadBoard();
                    },
                    showTrajectoryChapterSummary: this.showTrajectoryChapterSummary,
                    onToggleTrajectoryChapterSummary: () => {
                        this.showTrajectoryChapterSummary = !this.showTrajectoryChapterSummary;
                        void this.reloadBoard();
                    },
                    isSidebarCollapsed: this.isTimelineSidebarCollapsed,
                    onToggleSidebarCollapse: () => {
                        this.isTimelineSidebarCollapsed = !this.isTimelineSidebarCollapsed;
                        this.currentRenderId++;
                        void this.reloadBoard();
                    },
                    pendingInputDraft: this.timelinePendingInputDraft,
                    onPendingInputDraftChange: (draft: string) => {
                        this.timelinePendingInputDraft = draft;
                    },
                    onRequestPendingInputFocus: () => {
                        this.pendingTimelineQuickAddFocus = true;
                    },
                    onRegisterAddNodeAction: (handler) => {
                        triggerTimelineAddNode = handler;
                    }
                });
            } else {
                const bodyScroll = buffer.createDiv(
                    this.sortMode === 'lore' && loreLayout === 'graph'
                        ? 'wn-workbench-body-scroll is-graph-mode'
                        : 'wn-workbench-body-scroll'
                );
                if (this.sortMode === 'lore') {
                    refreshLoreGraph = await LoreBoardRenderer.render({
                        ownerComponent: renderComponent,
                        app: this.app,
                        plugin: this.plugin,
                        container: bodyScroll,
                        files,
                        getChapterFiles: () => this.getEligibleChapterFiles(),
                        currentBookPath: this.currentBookPath || '',
                        matchedLoreHeadings,
                        reloadBoard: () => { void this.reloadBoard(); }
                    });
                } else if (this.sortMode === 'foreshadowing') {
                    await ForeshadowingBoardRenderer.render({
                        app: this.app,
                        plugin: this.plugin,
                        ownerComponent: renderComponent,
                        container: bodyScroll,
                        entries: foreshadowingEntriesList,
                        foreshadowingFile: foreshadowingFileObj,
                        query: this.getEffectiveTokens('foreshadowing'),
                        selectedTags: this.currentForeshadowingSelectedTags,
                        onlyImportant: this.isForeshadowingImportantOnly,
                        currentBookPath: this.currentBookPath || '',
                        reloadBoard: () => { void this.reloadBoard(); },
                        onSelectedTagsChange: (nextTags: string[]) => {
                            this.currentForeshadowingSelectedTags = [...nextTags];
                            this.currentRenderId++;
                            void this.reloadBoard();
                        }
                    });
                } else if (this.sortMode === 'task') {
                    await TaskBoardRenderer.render({
                        app: this.app,
                        plugin: this.plugin,
                        container: bodyScroll,
                        currentBookPath: this.currentBookPath || '',
                        reloadBoard: () => { void this.reloadBoard(); }
                    });
                } else if (this.sortMode === 'journey') {
                    await WritingJourneyBoardRenderer.render({
                        app: this.app,
                        plugin: this.plugin,
                        container: bodyScroll,
                        currentBookPath: this.currentBookPath || '',
                        query: this.getEffectiveTokens('journey'),
                        isDescending: this.isJourneyDescending
                    });
                } else if (this.sortMode === 'default') {
                    if (filteredChapterFiles.length === 0 && (this.hasActiveFilter('default') || this.isChapterImportantOnly)) {
                        bodyScroll.createDiv({ cls: 'wn-corkboard-empty-msg', text: t('corkboard.filter-no-results') });
                    } else {
                        this.renderOrderedBoard(bodyScroll, filteredChapterFiles, foreshadowingMap);
                    }
                } else {
                    bodyScroll.createDiv({ cls: 'wn-corkboard-empty-msg', text: t('corkboard.no-boards-enabled') });
                }
            }

            if (isRenderStale()) {
                renderComponent.unload();
                return;
            }
            const activeEditor = this.getActiveCardEditor();
            if (activeEditor) {
                this.hasPendingDeferredFullReload = true;
                this.registerEditorDeferredListener(activeEditor);
                renderComponent.unload();
                return;
            }
            this.clearDeferredTimers();
            this.clearDeferredEditorListeners();
            const prevComponent = this.currentBoardComponent;
            const tSwapStart = performance.now();
            const fragment = win.createFragment();
            while (buffer.firstChild) {
                fragment.appendChild(buffer.firstChild);
            }
            const activeElement = this.container.ownerDocument.activeElement;
            const activeInBoard = activeElement && this.container.contains(activeElement) ? activeElement : null;
            const restoreBoardFocus = activeInBoard?.matches?.('.wn-corkboard-toggle-btn:focus-visible');
            const restoreLayoutFocus = activeInBoard?.matches?.('.wn-lore-board-switcher-btn:focus-visible');
            const restoreSidebarFocus = this.sortMode === 'timeline' && activeElement && this.container.contains(activeElement)
                && (activeElement.classList.contains('wn-timeline-sidebar-collapse-btn')
                    || activeElement.classList.contains('wn-timeline-sidebar-expand-handle'));
            this.container.empty();
            this.container.toggleClass('is-timeline-mode', this.sortMode === 'timeline');
            this.container.toggleClass('is-graph-mode', this.sortMode === 'lore' && loreLayout === 'graph');
            this.container.appendChild(fragment);
            if (this.sortMode !== 'timeline') {
                this.closeTimelineFilterDropdown();
            } else if (this.activeTimelineFilterDropdown?.popover.isDropdownOpen()) {
                const activeKey = this.activeTimelineFilterDropdown.key;
                const nextAnchor = this.container.querySelector<HTMLElement>(`.wn-timeline-mobile-filter-btn[data-timeline-filter-dropdown="${activeKey}"]`);
                if (nextAnchor) {
                    const nextSelected = activeKey === 'type'
                        ? this.currentTimelineFilter
                        : this.currentTimelineLoreFilter;
                    this.activeTimelineFilterDropdown.popover.reanchor(nextAnchor, nextSelected);
                } else {
                    this.closeTimelineFilterDropdown();
                }
            }
            this.currentBoardComponent = renderComponent;
            this.mountedLoreGraph = refreshLoreGraph ? {
                bookPath: capturedBookPath,
                renderId: capturedRenderId,
                refresh: refreshLoreGraph
            } : null;
            prevComponent?.unload();
            this.restorePendingFilterFocus(renderId);
            this.restorePendingTimelineQuickAddFocus(renderId);
            if (restoreBoardFocus) {
                this.container.querySelector<HTMLElement>('.wn-corkboard-toggle-btn.active')?.focus({ preventScroll: true });
            } else if (restoreLayoutFocus) {
                this.container.querySelector<HTMLElement>('.wn-lore-board-switcher-btn.is-active')?.focus({ preventScroll: true });
            }
            if (restoreSidebarFocus) {
                const selector = this.isTimelineSidebarCollapsed
                    ? '.wn-timeline-sidebar-expand-handle'
                    : '.wn-timeline-sidebar-collapse-btn';
                this.container.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
            }
            const tSwap = performance.now();
            Logger.info(`[Perf Phase] Workbench.bufferSwap: ${(tSwap - tSwapStart).toFixed(2)}ms`);
            Logger.info(`[Perf] Workbench renderBoard completed in ${(tSwap - tStart).toFixed(2)}ms (mode=${this.sortMode}, files=${files.length})`);
        } catch (error) {
            renderComponent.unload();
            throw error;
        }
    }


    private renderOrderedBoard(container: HTMLElement, files: TFile[], foreshadowingMap: Map<string, ParsedForeshadowingEntry[]>): void {
        const grid = container.createDiv('wn-corkboard-grid');
        this.renderCards(grid, files, foreshadowingMap, !this.isDescending);
    }

    private renderCards(container: HTMLElement, files: TFile[], foreshadowingMap: Map<string, ParsedForeshadowingEntry[]>, draggable: boolean): void {
        CorkboardGridRenderer.render({
            app: this.app,
            plugin: this.plugin,
            container,
            files,
            foreshadowingMap,
            draggable,
            currentBookPath: this.currentBookPath || '',
            onSaveStateChange: (isSaving) => { this.handleSaveStateChange(isSaving); }
        });
    }

    private getBookMarkdownFiles(): TFile[] {
        if (this.currentBookPath && this.currentBookPath !== '/') {
            const bookFolder = this.app.vault.getAbstractFileByPath(this.currentBookPath);
            if (bookFolder instanceof TFolder) {
                const list: TFile[] = [];
                Vault.recurseChildren(bookFolder, (child: TAbstractFile) => {
                    if (child instanceof TFile && child.extension === 'md' && this.plugin.cacheManager.isEligibleForChapterList(child)) {
                        list.push(child);
                    }
                });
                return list;
            }
        }
        return this.plugin.getTrackedMarkdownFiles();
    }

    private getChapterEvents(file: TFile, fallbackMap: Map<string, string[]>): string[] {
        const cache = this.app.metadataCache.getFileCache(file);
        const fm = cache?.frontmatter;
        if (fm && fm.timeline) {
            if (Array.isArray(fm.timeline)) return fm.timeline.map(String);
            if (typeof fm.timeline === 'string') return [String(fm.timeline)];
        }
		return fallbackMap.get(file.path) || [];
    }
}
