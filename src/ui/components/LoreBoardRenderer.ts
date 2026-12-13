import { showPluginNotice } from '../../services/PluginNoticeService';
import { TFile, type Component, type App } from 'obsidian';
import { t, getLocale } from '../../i18n';
import { reconcileGraphData, type RelationGraphManager } from '../../services/RelationGraphManager';
import { ForceLayoutEngine } from '../../services/ForceLayoutEngine';
import type { CharacterManager, LoreEntry } from '../../services/CharacterManager';
import { cleanLoreHeading } from '../../services/CharacterManager';
import type { AccurateCountSettings } from '../../types/settings';
import { GRAPH_STYLE_DEFAULTS, GraphRenderer, type GraphRenderState, type ThemeColors } from './GraphRenderer';
import { GraphInteractionController } from './GraphInteractionController';
import { GraphHoverAdapter } from './GraphHoverAdapter';
import { LoreCardRenderer, type LoreBodyReadCache } from './LoreCardRenderer';
import { LoreCardPreview } from './LoreCardPreview';
import { LoreEditModal, type LoreEditPlugin } from '../LoreEditModal';
import { buildLoreProgressContext, type LoreProgressContext } from '../../services/lore/LoreEvolutionService';
import type { TimelineManager } from '../../services/TimelineManager';
import type { TimelineEntry } from '../../services/timeline/TimelineModel';
import type { WebNovelAssistantPlugin } from '../../types/plugin';
import { DraggableListHelper } from '../../utils/DraggableListHelper';
import { smartLocateAndHighlight } from '../../utils/leaf';
import { getDeterministicChapterDisplayOrder } from '../../utils/chapterDisplayOrder';
import {
    analyzeLoreAppearances,
    sortLoreAppearanceRecords,
    type LoreAppearanceRecord,
    type LoreAppearanceSortDirection
} from '../../services/lore/LoreAppearanceAnalyzer';
import { LoreAppearanceTableRenderer } from './lore/LoreAppearanceTableRenderer';
import {
    LORE_APPEARANCE_SORT_OPTIONS,
    LORE_CARD_SORT_OPTIONS,
    normalizeLoreAppearanceSortKey,
    normalizeLoreCardSortKey,
    normalizeLoreSortDirection,
    renderLoreSortControls,
    type LoreCardSortKey
} from './lore/LoreSortToolbar';

export type LoreBoardCardsCharacterManager = Pick<
    CharacterManager,
    | 'getLoreEntriesInFileOrder'
    | 'findLoreFolder'
    | 'getCharacterFile'
    | 'moveLoreItem'
    | 'rebuildCache'
    | 'getBookPathForFile'
> & LoreEditPlugin['characterManager'] & Partial<Pick<CharacterManager, 'toggleLoreImportance'>>;

export type LoreBoardCardsSettings = Pick<
    AccurateCountSettings,
    'loreBoardActiveFile' | 'lorePopoverCollapse' | 'loreCardPreviewEnabled' | 'loreCardHoverPreview' | 'loreCardPreviewPersistent' | 'loreCardPreviewMaxCount'
> & Partial<Pick<AccurateCountSettings, 'enableSmartChapterSort' | 'customSortOrder' | 'loreBoardState'>>;

export interface LoreBoardCardsPlugin {
    characterManager: LoreBoardCardsCharacterManager;
    settings: LoreBoardCardsSettings;
    cacheManager?: Partial<WebNovelAssistantPlugin['cacheManager']>;
    timelineManager?: Partial<Pick<TimelineManager, 'loadEntries' | 'getTimelineFile'>>;
    saveSettings?: () => Promise<void>;
}

export type LoreBoardCharacterManager = LoreBoardCardsCharacterManager &
    Pick<CharacterManager, 'ensureInitialized' | 'getCharactersForBook' | 'getEffectiveLoreFiles'>;

export type LoreBoardRelationGraphManager = Pick<
    RelationGraphManager,
    'buildGraphData'
>;

export type LoreBoardSettings = LoreBoardCardsSettings &
    Pick<AccurateCountSettings, 'loreBoardLayout'> &
    Partial<Pick<AccurateCountSettings, 'enableLorePopover' | 'enableMobileLorePopover' | 'enableSmartChapterSort' | 'customSortOrder'>>;

export interface LoreBoardPlugin extends LoreBoardCardsPlugin {
    characterManager: LoreBoardCharacterManager;
    relationGraphManager: LoreBoardRelationGraphManager;
    settings: LoreBoardSettings;
}

export interface LoreBoardOptions {
    ownerComponent: Component;
    app: App;
    plugin: LoreBoardPlugin;
    container: HTMLElement;
    files: TFile[];
    getChapterFiles?: () => TFile[];
    currentBookPath: string;
    matchedLoreHeadings?: ReadonlySet<string>;
    reloadBoard?: () => void;
}

export type LoreBoardGraphRefresh = (
    matchedLoreHeadings: ReadonlySet<string> | undefined,
    isStale: () => boolean
) => Promise<boolean>;

export class LoreBoardRenderer {
    static async render(options: LoreBoardOptions): Promise<LoreBoardGraphRefresh | void> {
        const { app, plugin, container, files, currentBookPath, matchedLoreHeadings, reloadBoard } = options;
        const bookPath = currentBookPath === '/' ? '' : currentBookPath;
        const layoutMode = plugin.settings.loreBoardLayout || 'cards';
        const contentArea = container.createDiv('wn-lore-board-content');

        // --- Data Extraction ---
        await plugin.characterManager.ensureInitialized();
        const normalizedBookPath = currentBookPath === '' ? '/' : currentBookPath;
        const allCharacters = plugin.characterManager.getCharactersForBook(normalizedBookPath) || [];

        if (matchedLoreHeadings && matchedLoreHeadings.size === 0) {
            contentArea.createDiv({ cls: 'wn-corkboard-empty-msg', text: t('corkboard.filter-no-results') });
            return;
        }

        if (layoutMode === 'graph') {
            return this.renderGraph(contentArea, app, plugin, bookPath, options.ownerComponent, matchedLoreHeadings);
        }

        if (layoutMode === 'cards') {
            await this.renderCards(contentArea, app, plugin, normalizedBookPath, allCharacters, matchedLoreHeadings, reloadBoard, options.ownerComponent, {
                getFiles: options.getChapterFiles ?? (() => files),
                bookPath
            });
            return;
        }

        // Table layout (Appearance & screen-time analysis)
        await this.renderTable(contentArea, app, plugin, files, normalizedBookPath, allCharacters, bookPath, matchedLoreHeadings, options.ownerComponent);
    }

    public static async renderCards(
        container: HTMLElement,
        app: App,
        plugin: LoreBoardCardsPlugin,
        currentBookPath: string,
        allCharacters: string[],
        matchedLoreHeadings: ReadonlySet<string> | undefined,
        reloadBoard: (() => void) | undefined,
        ownerComponent: Component,
        options?: {
            hideTabs?: boolean;
            getFiles?: () => TFile[];
            bookPath?: string;
            activeFilePath?: string;
            onActiveFileChange?: (nextPath: string) => void;
            sortKey?: LoreCardSortKey;
            sortDir?: LoreAppearanceSortDirection;
            onSortChange?: (nextKey: LoreCardSortKey, nextDir: LoreAppearanceSortDirection) => void;
        }
    ) {
        if (allCharacters.length === 0) {
            container.createDiv({ cls: 'wn-corkboard-empty-msg', text: t('corkboard.no-lore') });
            return;
        }

        const allEntries = plugin.characterManager
            .getLoreEntriesInFileOrder(currentBookPath)
            .filter(entry => !matchedLoreHeadings || matchedLoreHeadings.has(entry.heading));

        const renderedHeadings = new Set<string>();
        const fileGroups = new Map<string, { groupKey: string; displayName: string; entries: LoreEntry[]; isBorrowed: boolean }>();
        const orderedItems: Array<{
            entry: LoreEntry;
            groupKey: string;
            groupDisplayName: string;
            isBorrowed: boolean;
            initialOrder: number;
        }> = [];
        const groupContext = this.createLoreGroupContext(plugin, currentBookPath);

        for (const entry of allEntries) {
            if (renderedHeadings.has(entry.heading)) continue;
            renderedHeadings.add(entry.heading);

            const { groupKey, displayName, isBorrowed } = this.describeLoreGroup(app, plugin, entry, groupContext);

            if (!fileGroups.has(groupKey)) {
                fileGroups.set(groupKey, { groupKey, displayName, entries: [], isBorrowed });
            }
            fileGroups.get(groupKey)!.entries.push(entry);
            orderedItems.push({
                entry,
                groupKey,
                groupDisplayName: displayName,
                isBorrowed,
                initialOrder: orderedItems.length
            });
        }

        // 设定文件 tab 排序：拉丁字母开头的文件优先于汉字开头，组内按当前语言字母序（中文按拼音）与数字自然升序排列
        const groups = this.sortLoreFileGroups(Array.from(fileGroups.entries()));

        let activePath = options?.activeFilePath !== undefined
            ? options.activeFilePath
            : (plugin.settings?.loreBoardActiveFile || '');
        if (!groups.some(([path]) => path === activePath)) activePath = '';

        const tabEls = options?.hideTabs ? [] : this.renderFileTabs(
            container,
            groups.map(([path, group]) => [path, { displayName: group.displayName, count: group.entries.length }]),
            orderedItems.length
        );

        const enableAppearanceSort = !options?.hideTabs && typeof options?.getFiles === 'function';
        const hasControlledSort = options?.sortKey !== undefined || typeof options?.onSortChange === 'function';
        const savedCardState = enableAppearanceSort && !hasControlledSort ? plugin.settings?.loreBoardState : undefined;
        let sortKey: LoreCardSortKey = enableAppearanceSort
            ? normalizeLoreCardSortKey(hasControlledSort ? options?.sortKey : savedCardState?.cardSortKey)
            : 'default';
        const defaultCardDir = LORE_CARD_SORT_OPTIONS.find(opt => opt.key === sortKey)?.defaultDir ?? 'asc';
        let sortDir: LoreAppearanceSortDirection = enableAppearanceSort
            ? normalizeLoreSortDirection(hasControlledSort ? options?.sortDir : savedCardState?.cardSortDir, defaultCardDir)
            : 'asc';
        let cachedAppearanceRecords: LoreAppearanceRecord[] | null = null;

        let sortToolbarEl: HTMLElement | null = null;
        if (enableAppearanceSort) {
            const sortHost = container.createDiv('wn-lore-appearance wn-lore-appearance-cards-sort');
            sortToolbarEl = sortHost.createDiv('wn-lore-appearance-toolbar');
        }

        const boardLayout = container.createDiv('wn-lore-board-layout');
        const grid = boardLayout.createDiv('wn-lore-board-cards-grid');

        const dragMimeType = 'application/wn-lore-cards-board';
        const isPreviewEnabled = Boolean(plugin.settings?.loreCardPreviewEnabled);

        const renderedCards: Array<{
            name: string;
            groupKey: string;
            isBorrowed: boolean;
            initialOrder: number;
            wrapper: HTMLElement;
        }> = [];

        const bookFolder = currentBookPath === '/' ? '' : (currentBookPath || '');
        let progressCtxPromise: Promise<LoreProgressContext | undefined> | null = null;
        const getSharedProgressContext = (): Promise<LoreProgressContext | undefined> => {
            if (progressCtxPromise) return progressCtxPromise;
            if (!plugin.cacheManager || !plugin.settings) {
                progressCtxPromise = Promise.resolve(undefined);
                return progressCtxPromise;
            }
            progressCtxPromise = (async () => {
                let tlEntries: TimelineEntry[] = [];
                if (plugin.timelineManager?.loadEntries) {
                    try {
                        tlEntries = (await plugin.timelineManager.loadEntries(bookFolder)) ?? [];
                    } catch {
                        tlEntries = [];
                    }
                }
                return buildLoreProgressContext(app, plugin, bookFolder, tlEntries);
            })();
            return progressCtxPromise;
        };

        const bodyReads: LoreBodyReadCache = new Map();
        try {
            for (const item of orderedItems) {
                const cardContainer = grid.createDiv('wn-lore-card-wrapper');
                let preview: LoreCardPreview | null = null;
                if (isPreviewEnabled) {
                    preview = LoreCardPreview.attach(cardContainer, item.entry, {
                        app,
                        settings: plugin.settings,
                        cacheManager: plugin.cacheManager,
                        timelineManager: plugin.timelineManager,
                        characterManager: plugin.characterManager
                    });
                    ownerComponent.addChild(preview);
                }

                await LoreCardRenderer.buildCardDOM(
                    cardContainer,
                    item.entry,
                    {
                        app,
                        settings: plugin.settings,
                        cacheManager: plugin.cacheManager,
                        timelineManager: plugin.timelineManager,
                        characterManager: plugin.characterManager
                    },
                    ownerComponent,
                    {
                        draggable: !item.isBorrowed,
                        dragDataMimeType: dragMimeType,
                        hideEditButton: item.isBorrowed,
                        hideImportanceButton: item.isBorrowed,
                        evolutionMode: 'latest',
                        contextBookPath: currentBookPath,
                        getProgressContext: getSharedProgressContext,
                        onEdit: item.isBorrowed ? undefined : (target, initialTab, focusStageTitle) => {
                            new LoreEditModal(
                                app,
                                {
                                    app,
                                    settings: plugin.settings,
                                    cacheManager: plugin.cacheManager,
                                    timelineManager: plugin.timelineManager,
                                    characterManager: plugin.characterManager
                                },
                                target,
                                currentBookPath,
                                initialTab || focusStageTitle ? { initialTab, focusStageTitle } : undefined
                            ).open();
                        },
                        // 卡片容器可聚焦，使键盘用户也能触发悬停大预览（与鼠标悬停同一路径）
                        focusable: isPreviewEnabled,
                        onExpand: isPreviewEnabled && preview ? () => { preview.open(); } : undefined
                    },
                    bodyReads
                );

                renderedCards.push({
                    name: item.entry.heading,
                    groupKey: item.groupKey,
                    isBorrowed: item.isBorrowed,
                    initialOrder: item.initialOrder,
                    wrapper: cardContainer
                });
            }
        } finally {
            bodyReads.clear();
        }

        const hasLocalCards = renderedCards.some(c => !c.isBorrowed);
        if (hasLocalCards) {
            DraggableListHelper.init({
                container: grid,
                itemSelector: '.wn-lore-card',
                dragDataMimeType: dragMimeType,
                getDragData: (el) => el.getAttribute('data-lore-heading') || '',
                onDrop: (fromName, toName, insertAfter) => {
                    if (sortKey !== 'default' || fromName === toName) return;

                    void (async () => {
                        const fromEntry = plugin.characterManager.getCharacterFile(currentBookPath, fromName);
                        const toEntry = plugin.characterManager.getCharacterFile(currentBookPath, toName);

                        if (fromEntry && toEntry) {
                            if (fromEntry.file.path !== toEntry.file.path) {
                                showPluginNotice(t('error.cross-file-drag-not-supported'));
                                return;
                            }
                            const moved = await plugin.characterManager.moveLoreItem(fromEntry, toEntry, insertAfter);
                            if (moved) {
                                // 强制重新构建缓存，避免 500ms 异步防抖导致刚重绘时读取的还是旧数据
                                await plugin.characterManager.rebuildCache();
                                if (reloadBoard) reloadBoard();
                            }
                        }
                    })();
                },
            });
        }

        const ensureAppearanceRecords = (): LoreAppearanceRecord[] => {
            if (cachedAppearanceRecords) return cachedAppearanceRecords;
            const chapterFiles = options?.getFiles ? options.getFiles() : [];
            const orderedChapters = getDeterministicChapterDisplayOrder(chapterFiles, {
                currentBookPath: options?.bookPath ?? (currentBookPath === '/' ? '' : currentBookPath),
                isDescending: false,
                enableSmartChapterSort: plugin.settings.enableSmartChapterSort ?? true,
                customSortOrder: plugin.settings.customSortOrder
            });
            const analysis = analyzeLoreAppearances({
                orderedChapters,
                loreSources: orderedItems.map(item => ({
                    name: item.entry.heading,
                    entry: item.entry,
                    groupKey: item.groupKey,
                    groupDisplayName: item.groupDisplayName
                })),
                getChapterMentions: (chapter) => {
                    const cache = app.metadataCache.getFileCache(chapter);
                    const loreArray = cache?.frontmatter?.lore as unknown;
                    if (!Array.isArray(loreArray)) return [];
                    const mentions: Array<{ name: string; count: number }> = [];
                    for (const raw of loreArray) {
                        if (typeof raw !== 'string') continue;
                        const parts = raw.split('×');
                        const rawName = parts[0].trim();
                        if (!rawName) continue;
                        const canonicalName = plugin.characterManager.getCharacterFile(currentBookPath, rawName)?.heading ?? rawName;
                        if (matchedLoreHeadings && !matchedLoreHeadings.has(canonicalName)) continue;
                        const parsedCount = parts.length > 1 ? parseInt(parts[1], 10) : 1;
                        mentions.push({
                            name: canonicalName,
                            count: Number.isNaN(parsedCount) || parsedCount <= 0 ? 1 : parsedCount
                        });
                    }
                    return mentions;
                },
                maxBuckets: 0
            });
            cachedAppearanceRecords = analysis.records;
            return cachedAppearanceRecords;
        };

        let activeSortDropdown: { close: () => void } | null = null;
        const renderSortToolbar = (): void => {
            if (!sortToolbarEl) return;
            activeSortDropdown?.close();
            activeSortDropdown = null;
            sortToolbarEl.empty();
            const leftControls = sortToolbarEl.createDiv('wn-lore-appearance-toolbar-left');
            activeSortDropdown = renderLoreSortControls({
                container: leftControls,
                options: LORE_CARD_SORT_OPTIONS,
                sortKey,
                sortDir,
                ownerComponent,
                onChange: (nextKey, nextDir) => {
                    sortKey = nextKey;
                    sortDir = nextDir;
                    if (options?.onSortChange) {
                        options.onSortChange(nextKey, nextDir);
                    } else {
                        plugin.settings.loreBoardState = {
                            ...plugin.settings.loreBoardState,
                            cardSortKey: nextKey,
                            cardSortDir: nextDir
                        };
                        if (typeof plugin.saveSettings === 'function') {
                            void plugin.saveSettings();
                        }
                    }
                    renderSortToolbar();
                    applyView();
                }
            });
        };

        const applyView = () => {
            if (!options?.hideTabs) {
                this.syncFileTabSelection(tabEls, activePath);
            }

            let orderedWrappers = renderedCards;
            if (sortKey !== 'default' && enableAppearanceSort) {
                const sortedRecords = sortLoreAppearanceRecords(
                    ensureAppearanceRecords(),
                    sortKey,
                    sortDir,
                    getLocale()
                );
                const rankMap = new Map<string, number>();
                sortedRecords.forEach((rec, idx) => rankMap.set(rec.name, idx));
                orderedWrappers = [...renderedCards].sort((a, b) => {
                    const rankA = rankMap.get(a.name) ?? Number.MAX_SAFE_INTEGER;
                    const rankB = rankMap.get(b.name) ?? Number.MAX_SAFE_INTEGER;
                    if (rankA !== rankB) return rankA - rankB;
                    return a.initialOrder - b.initialOrder;
                });
            }

            const canDrag = sortKey === 'default';
            for (const card of orderedWrappers) {
                const visible = Boolean(options?.hideTabs) || activePath === '' || card.groupKey === activePath;
                card.wrapper.hidden = !visible;
                const cardEl = card.wrapper.querySelector<HTMLElement>('.wn-lore-card');
                if (cardEl && !card.isBorrowed) {
                    cardEl.setAttr('draggable', canDrag ? 'true' : 'false');
                }
                grid.appendChild(card.wrapper);
            }
        };

        if (!options?.hideTabs) {
            this.bindFileTabSwitching(
                tabEls,
                () => activePath,
                (nextPath) => { activePath = nextPath; },
                plugin,
                applyView,
                options?.onActiveFileChange
            );
        }

        renderSortToolbar();
        applyView();
    }

    /**
     * 计算「设定文件分组」所需的公共上下文（设定目录、当前书目归一化路径）。
     * 卡片模式与表格模式共用，避免两处各写一套相对路径换算。
     */
    private static createLoreGroupContext(
        plugin: LoreBoardCardsPlugin,
        currentBookPath: string
    ): { normCurrentBook: string; loreFolderName: string; loreFolderPath: string } {
        const loreFolder = plugin.characterManager.findLoreFolder(currentBookPath);
        return {
            normCurrentBook: (!currentBookPath || currentBookPath === '/') ? '' : currentBookPath.replace(/^\/+|\/+$/g, ''),
            loreFolderName: loreFolder ? loreFolder.name : '',
            loreFolderPath: loreFolder ? loreFolder.path : ''
        };
    }

    /**
     * 求单条设定词条所属的文件分组：分组键 + 展示名 + 是否借自其它书。
     * 展示名规则：大纲多词条文件用文件相对路径；单文件独立词条用所在文件夹。
     */
    private static describeLoreGroup(
        app: App,
        plugin: LoreBoardCardsPlugin,
        entry: LoreEntry,
        context: { normCurrentBook: string; loreFolderName: string; loreFolderPath: string }
    ): { groupKey: string; displayName: string; isBorrowed: boolean } {
        const { normCurrentBook, loreFolderName, loreFolderPath } = context;
        const fileCache = app.metadataCache.getFileCache(entry.file);
        const hasH2 = fileCache?.headings?.some(h => h.level === 2) ?? false;

        const entryBookPath = plugin.characterManager.getBookPathForFile(entry.file);
        const normEntryBook = (!entryBookPath || entryBookPath === '/') ? '' : entryBookPath.replace(/^\/+|\/+$/g, '');
        const isBorrowed = Boolean(normEntryBook && normEntryBook !== normCurrentBook);

        let groupKey = entry.file.path;
        let displayName = entry.file.basename;

        if (isBorrowed) {
            const entryBookName = normEntryBook ? (normEntryBook.split('/').pop() || normEntryBook) : '';
            const siblingLoreFolder = plugin.characterManager.findLoreFolder(entryBookPath || '');
            const siblingLorePath = siblingLoreFolder ? siblingLoreFolder.path : '';

            if (hasH2) {
                let rel = entry.file.basename;
                if (siblingLorePath && entry.file.path.startsWith(`${siblingLorePath}/`)) {
                    rel = entry.file.path.slice(siblingLorePath.length + 1).replace(/\.md$/i, '');
                }
                displayName = `${rel} (${entryBookName})`;
            } else {
                const parentFolder = entry.file.parent;
                groupKey = parentFolder ? parentFolder.path : entry.file.path;
                let rel = parentFolder?.name || entry.file.basename;
                if (parentFolder && siblingLorePath && parentFolder.path.startsWith(`${siblingLorePath}/`)) {
                    rel = parentFolder.path.slice(siblingLorePath.length + 1) || parentFolder.name;
                }
                displayName = `${rel} (${entryBookName})`;
            }
        } else if (hasH2) {
            // 大纲多词条文件模式：以文件相对路径作为分类
            if (loreFolderPath && entry.file.path.startsWith(`${loreFolderPath}/`)) {
                const rel = entry.file.path.slice(loreFolderPath.length + 1).replace(/\.md$/i, '');
                if (rel) displayName = rel;
            }
        } else {
            // 单文件独立词条模式：以该文件所在的文件夹作为分类
            const parentFolder = entry.file.parent;
            if (parentFolder) {
                groupKey = parentFolder.path;
                if (loreFolderPath && parentFolder.path.startsWith(`${loreFolderPath}/`)) {
                    const rel = parentFolder.path.slice(loreFolderPath.length + 1);
                    displayName = rel || loreFolderName || parentFolder.name;
                } else {
                    displayName = parentFolder.isRoot() ? (loreFolderName || parentFolder.name) : parentFolder.name;
                }
            } else {
                displayName = loreFolderName || entry.file.basename;
            }
        }

        return { groupKey, displayName, isBorrowed };
    }

    /**
     * 文件选项卡排序：拉丁字母开头的文件优先于汉字开头，组内按当前语言字母序（中文按拼音）与数字自然升序。
     */
    private static sortLoreFileGroups<T extends { displayName: string }>(groups: [string, T][]): [string, T][] {
        const locale = getLocale().startsWith('zh') ? 'zh' : 'en';
        const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
        const isLatinStart = (name: string): boolean => /^[A-Za-z]/.test(name);
        return groups.sort((a, b) => {
            const nameA = a[1].displayName;
            const nameB = b[1].displayName;
            const latinA = isLatinStart(nameA) ? 1 : 0;
            const latinB = isLatinStart(nameB) ? 1 : 0;
            if (latinA !== latinB) return latinB - latinA;
            return collator.compare(nameA, nameB);
        });
    }

    private static renderFileTabs(
        container: HTMLElement,
        groups: [string, { displayName: string; count: number }][],
        totalCount: number
    ): { path: string; el: HTMLButtonElement }[] {
        if (groups.length < 2) return [];

        const tabBar = container.createDiv('wn-lore-file-tabs');
        const entries: typeof groups = [['', { displayName: t('lore.tab-all'), count: totalCount }], ...groups];
        return entries.map(([path, group]) => {
            const el = tabBar.createEl('button', { cls: 'wn-lore-file-tab', type: 'button' });
            el.createSpan({ cls: 'wn-lore-file-tab-label', text: group.displayName });
            el.createSpan({ cls: 'wn-lore-file-tab-count', text: String(group.count) });
            el.title = path ? group.displayName + ' (' + group.count + ')' : group.displayName;
            return { path, el };
        });
    }

    private static async renderTable(
        container: HTMLElement,
        app: App,
        plugin: LoreBoardPlugin,
        files: TFile[],
        currentBookPath: string,
        allCharacters: string[],
        bookPath: string,
        matchedLoreHeadings?: ReadonlySet<string>,
        ownerComponent?: Component
    ): Promise<void> {
        const groupContext = this.createLoreGroupContext(plugin, currentBookPath);

        const savedState = plugin.settings.loreBoardState;
        const initialSortKey = normalizeLoreAppearanceSortKey(savedState?.appearanceSortKey);
        const defaultAppearanceDir =
            LORE_APPEARANCE_SORT_OPTIONS.find(opt => opt.key === initialSortKey)?.defaultDir ?? 'desc';
        const initialSortDir = normalizeLoreSortDirection(savedState?.appearanceSortDir, defaultAppearanceDir);
        const initialIncludeZeroAppearance = savedState?.includeZeroAppearance ?? true;

        await LoreAppearanceTableRenderer.render({
            container,
            app,
            files,
            currentBookPath,
            bookPath,
            allCharacters,
            matchedLoreHeadings,
            ownerComponent,
            activeFilePath: plugin.settings.loreBoardActiveFile || '',
            initialSortKey,
            initialSortDir,
            initialIncludeZeroAppearance,
            enableSmartChapterSort: plugin.settings.enableSmartChapterSort ?? true,
            customSortOrder: plugin.settings.customSortOrder,
            getCharacterFile: (targetBookPath, name) => plugin.characterManager.getCharacterFile(targetBookPath, name),
            getLoreSnapshot: plugin.characterManager.getLoreSnapshot
                ? (entry, targetBookPath) => plugin.characterManager.getLoreSnapshot!(entry, targetBookPath)
                : undefined,
            describeLoreGroup: (entry) => this.describeLoreGroup(app, plugin, entry, groupContext),
            sortLoreFileGroups: (groups) => this.sortLoreFileGroups(groups),
            onActiveFileChange: (nextPath) => {
                plugin.settings.loreBoardActiveFile = nextPath;
                if (typeof plugin.saveSettings === 'function') {
                    void plugin.saveSettings();
                }
            },
            onEditLore: (target) => {
                new LoreEditModal(
                    app,
                    {
                        app,
                        settings: plugin.settings,
                        cacheManager: plugin.cacheManager,
                        timelineManager: plugin.timelineManager,
                        characterManager: plugin.characterManager
                    },
                    target,
                    currentBookPath
                ).open();
            },
            onSortChange: (nextKey, nextDir) => {
                plugin.settings.loreBoardState = {
                    ...plugin.settings.loreBoardState,
                    appearanceSortKey: nextKey,
                    appearanceSortDir: nextDir
                };
                if (typeof plugin.saveSettings === 'function') {
                    void plugin.saveSettings();
                }
            },
            onIncludeZeroAppearanceChange: (includeZero) => {
                plugin.settings.loreBoardState = {
                    ...plugin.settings.loreBoardState,
                    includeZeroAppearance: includeZero
                };
                if (typeof plugin.saveSettings === 'function') {
                    void plugin.saveSettings();
                }
            }
        });
    }

    private static syncFileTabSelection(
        tabEls: Array<{ path: string; el: HTMLButtonElement }>,
        activePath: string
    ): void {
        for (const tab of tabEls) {
            const selected = tab.path === activePath;
            tab.el.toggleClass('is-active', selected);
            tab.el.setAttr('aria-pressed', selected ? 'true' : 'false');
        }
    }

    private static bindFileTabSwitching(
        tabEls: Array<{ path: string; el: HTMLButtonElement }>,
        getActivePath: () => string,
        setActivePath: (nextPath: string) => void,
        plugin: Pick<LoreBoardPlugin, 'settings' | 'saveSettings'>,
        onChanged: () => void,
        onActiveFileChange?: (nextPath: string) => void
    ): void {
        for (const tab of tabEls) {
            tab.el.onclick = () => {
                if (tab.path === getActivePath()) return;
                setActivePath(tab.path);
                if (onActiveFileChange) {
                    onActiveFileChange(tab.path);
                } else {
                    plugin.settings.loreBoardActiveFile = tab.path || undefined;
                    if (plugin.saveSettings) {
                        void plugin.saveSettings();
                    }
                }
                onChanged();
            };
        }
    }

    private static getInitialGraphScale(nodeCount: number): number {
        if (nodeCount <= 6) return 2.2;
        if (nodeCount <= 12) return 1.6;
        if (nodeCount <= 25) return 1.2;
        return 1.0;
    }

    private static async renderGraph(
        container: HTMLElement,
        app: App,
        plugin: LoreBoardPlugin,
        bookPath: string,
        ownerComponent: Component,
        matchedLoreHeadings?: ReadonlySet<string>
    ): Promise<LoreBoardGraphRefresh | void> {
        let isDisposed = false;
        ownerComponent.register(() => {
            isDisposed = true;
        });

        container.empty();
        container.addClass('wn-lore-graph-container');

        const effectiveFiles = plugin.characterManager.getEffectiveLoreFiles(bookPath);
        if (effectiveFiles.length === 0) {
            container.createDiv({ cls: 'wn-corkboard-empty-msg', text: t('corkboard.no-lore') });
            return;
        }

        const graphManager = plugin.relationGraphManager;
        const data = await graphManager.buildGraphData(effectiveFiles[0], { files: effectiveFiles, enableGlobal: false });
        if (isDisposed) return;

        if (data.nodes.length === 0) {
            container.createDiv({ cls: 'wn-corkboard-empty-msg', text: t('corkboard.no-lore') });
            return;
        }

        const graphWrapper = container.createDiv('wn-lore-graph-wrapper');
        const canvas = graphWrapper.createEl('canvas', { cls: 'wn-lore-graph-canvas' });

        // 获取并计算 Canvas 实际物理与设备像素尺寸
        const rect = graphWrapper.getBoundingClientRect();
        const initialWidth = rect.width || 600;
        const initialHeight = rect.height || 400;
        const DPR = window.devicePixelRatio || 1;
        canvas.width = initialWidth * DPR;
        canvas.height = initialHeight * DPR;
        // 不在 canvas 上设置固定 css width/height 内联样式，由 CSS .wn-lore-graph-canvas (width: 100%; height: 100%) 自适应填充容器

        // 像 RelationGraphView 一样，在力导向引擎启动前将节点在大圆上均匀分布，避免中心重叠或初始暴弹
        const cx = initialWidth / 2;
        const cy = initialHeight / 2;
        const radius = Math.min(cx, cy) * 0.8;

        data.nodes.forEach((node, i) => {
            const angle = (i / data.nodes.length) * Math.PI * 2;
            node.x = cx + radius * Math.cos(angle);
            node.y = cy + radius * Math.sin(angle);
            node.vx = 0;
            node.vy = 0;
            node.pinned = false;
        });

        const engine = new ForceLayoutEngine(data.nodes, data.edges, initialWidth, initialHeight);

        const nodeCount = data.nodes.length;
        const initialScale = this.getInitialGraphScale(nodeCount);

        const state: GraphRenderState = {
            graphData: data,
            scale: initialScale,
            panX: 0,
            panY: 0,
            selectedNode: null,
            hoveredNode: null,
            localFocusNode: null,
            edgeDrawModeMap: new Map(),
            edgeOffsetMap: new Map(),
            combinedLabelMap: new Map(),
            filterMatchNodeIds: matchedLoreHeadings
        };

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        let cachedThemeMode: boolean | null = null;
        let currentColors: ThemeColors | null = null;

        const HOVER_PULSE_FRAME_INTERVAL_MS = 45;
        let animationFrameId = 0;
        let currentAnimationToken = 0;
        let needsRender = true;

        const isHidden = () => {
            if (isDisposed || !canvas.isConnected) return true;
            const doc = canvas.ownerDocument;
            if (doc && (doc.hidden || doc.visibilityState === 'hidden')) return true;
            const rect = graphWrapper.getBoundingClientRect();
            return rect.width === 0 || rect.height === 0;
        };

        const requestRender = () => {
            needsRender = true;
            if (!animationFrameId && !isHidden()) {
                startAnimationLoop(false);
            }
        };

        const ownerWin = canvas.ownerDocument.defaultView ?? window;

        const startAnimationLoop = (isFirstLoad: boolean = false) => {
            if (animationFrameId) {
                ownerWin.cancelAnimationFrame(animationFrameId);
                animationFrameId = 0;
            }

            if (isHidden()) return;

            const token = ++currentAnimationToken;

            if (isFirstLoad) {
                state.panX = 0;
                state.panY = 0;
                state.scale = this.getInitialGraphScale(nodeCount);
            }

            let lastPulseRenderTime = 0;

            const loop = () => {
                if (currentAnimationToken !== token) return;
                if (isHidden()) {
                    animationFrameId = 0;
                    return;
                }

                const ticksPerFrame = 3;
                let physicsRunning = false;
                for (let i = 0; i < ticksPerFrame; i++) {
                    const running = engine.tick();
                    if (running) physicsRunning = true;
                }

                const hasHoverPulse = Boolean(state.hoveredNode || state.selectedNode);
                const now = performance.now();
                const shouldRenderHoverPulse = hasHoverPulse && (now - lastPulseRenderTime >= HOVER_PULSE_FRAME_INTERVAL_MS);
                if (physicsRunning || needsRender || shouldRenderHoverPulse) {
                    const isDark = canvas.ownerDocument.body.classList.contains('theme-dark');
                    if (!currentColors || cachedThemeMode !== isDark) {
                        cachedThemeMode = isDark;
                        currentColors = GraphRenderer.getThemeColors(canvas.parentElement || canvas.ownerDocument.body);
                        GraphRenderer.buildEdgeOffsets(data, state, currentColors.curveOffset, true);
                    }
                    const w = canvas.width / GraphRenderer.DPR;
                    const h = canvas.height / GraphRenderer.DPR;
                    state.animTime = now;
                    GraphRenderer.render(ctx, w, h, data, state, currentColors);
                    needsRender = false;
                    if (hasHoverPulse) {
                        lastPulseRenderTime = now;
                    }
                }

                if (physicsRunning || hasHoverPulse) {
                    animationFrameId = ownerWin.requestAnimationFrame(loop);
                } else {
                    animationFrameId = 0;
                }
            };

            animationFrameId = ownerWin.requestAnimationFrame(loop);
        };

        const hoverAdapter = new GraphHoverAdapter({
            app,
            canvas,
            anchorParent: graphWrapper,
            state,
            characterManager: plugin.characterManager,
            pluginContext: plugin,
            getSettings: () => ({
                enableLorePopover: plugin.settings.enableLorePopover,
                enableMobileLorePopover: plugin.settings.enableMobileLorePopover ?? false,
                lorePopoverCollapse: plugin.settings.lorePopoverCollapse
            }),
            getBookPath: () => bookPath,
            isHidden
        });

        const doc = canvas.ownerDocument;
        const onVisibilityChange = () => {
            if (isHidden()) {
                hoverAdapter.cancel();
                state.hoveredNode = null;
                if (animationFrameId) ownerWin.cancelAnimationFrame(animationFrameId);
                animationFrameId = 0;
            } else if (!animationFrameId) {
                requestRender();
            }
        };
        doc.addEventListener('visibilitychange', onVisibilityChange);

        ownerComponent.registerEvent(app.workspace.on('layout-change', onVisibilityChange));
        ownerComponent.registerEvent(app.workspace.on('active-leaf-change', onVisibilityChange));

        ownerComponent.registerEvent(app.workspace.on('css-change', () => {
            cachedThemeMode = null;
            currentColors = null;
            requestRender();
        }));

        let isFirstValidResize = true;
        let lastWidth = initialWidth;
        let lastHeight = initialHeight;

        const resizeCanvas = () => {
            if (isHidden()) {
                hoverAdapter.cancel();
                state.hoveredNode = null;
                return;
            }
            const rect = graphWrapper.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) return;
            if (!isFirstValidResize && rect.width === lastWidth && rect.height === lastHeight) return;

            const DPR = ownerWin.devicePixelRatio || 1;
            canvas.width = rect.width * DPR;
            canvas.height = rect.height * DPR;

            if (isFirstValidResize) {
                isFirstValidResize = false;
                // 如果初次渲染发生在离屏 buffer 中 (600x400)，DOM 挂载后根据真实容器尺寸平移节点至真实居中点
                const dx = (rect.width - initialWidth) / 2;
                const dy = (rect.height - initialHeight) / 2;
                if (dx !== 0 || dy !== 0) {
                    data.nodes.forEach(node => {
                        node.x += dx;
                        node.y += dy;
                    });
                }
                lastWidth = rect.width;
                lastHeight = rect.height;
                engine.resize(rect.width, rect.height);
                if (engine.isConverged) {
                    engine.reset();
                    startAnimationLoop(false);
                }
                requestRender();
                return;
            }

            // 容器尺寸发生实质变化（例如双击词条分屏打开文档后工作台宽度减半）
            hoverAdapter.cancel();
            const dx = (rect.width - lastWidth) / 2;
            const dy = (rect.height - lastHeight) / 2;
            lastWidth = rect.width;
            lastHeight = rect.height;

            if (dx !== 0 || dy !== 0) {
                data.nodes.forEach(node => {
                    node.x += dx;
                    node.y += dy;
                });
            }

            engine.resize(rect.width, rect.height);

            const viewport = GraphRenderer.calculateProtagonistViewport(rect.width, rect.height, data.nodes);
            state.scale = viewport.scale;
            state.panX = viewport.panX;
            state.panY = viewport.panY;

            if (engine.isConverged) {
                engine.reset();
                startAnimationLoop(false);
            }
            requestRender();
        };

        const ro = new ResizeObserver(() => {
            resizeCanvas();
        });
        ro.observe(graphWrapper);

        // 启动初次布局动画
        startAnimationLoop(true);

        const controller = new GraphInteractionController(canvas, state, {
            requestRender: () => requestRender(),
            onNodeDoubleClick: (node) => {
                hoverAdapter.cancel();
                // 高亮选中双击的节点
                state.selectedNode = node;
                requestRender();

                // 双击节点：打开对应设定文档并精准定位至标题行
                const entry = plugin.characterManager.getCharacterFile(bookPath, node.id);
                const targetFile = entry?.file ?? node.file ?? (node.sourcePath ? app.vault.getAbstractFileByPath(node.sourcePath) : null);
                if (targetFile instanceof TFile) {
                    const cache = app.metadataCache.getFileCache(targetFile);
                    let fallbackLine: number | undefined;
                    const headingToFind = entry?.heading ?? node.heading ?? node.id;
                    if (cache?.headings) {
                        for (const h of cache.headings) {
                            const rawHeading = cleanLoreHeading(h.heading);
                            if (rawHeading === cleanLoreHeading(headingToFind)) {
                                fallbackLine = h.position.start.line;
                                break;
                            }
                        }
                    }
                    void smartLocateAndHighlight(app, targetFile, [`## ${headingToFind}`, `# ${headingToFind}`, headingToFind, node.id], {
                        splitIfNew: true,
                        fallbackLine
                    });
                } else {
                    showPluginNotice(t('relation.character-not-found', { id: node.id }) || `未找到设定 ${node.id} 的设定文件`);
                }
            },
            onBackgroundDoubleClick: () => {
                hoverAdapter.cancel();
                state.localFocusNode = null;
                state.selectedNode = null;
                requestRender();
            },
            onNodeHover: (node, e) => {
                state.hoveredNode = node;
                hoverAdapter.handleNodeHover(node, e);
            },
            onCanvasMouseLeave: (e) => {
                hoverAdapter.handleCanvasMouseLeave(e);
            },
            onViewportInteraction: () => {
                hoverAdapter.cancel();
            },
            onNodeDragStart: (node) => {
                const ln = engine.nodes.find(n => n.id === node.id);
                if (ln) {
                    ln.pinned = true;
                    ln.fx = node.x;
                    ln.fy = node.y;
                }
                node.pinned = true;
                // 注意：单击节点选中时不触发 engine.reheat()，防止图谱因为节点选中而重新打乱跳动
            },
            onNodeDrag: (node, x, y) => {
                const ln = engine.nodes.find(n => n.id === node.id);
                if (ln) {
                    ln.fx = x;
                    ln.fy = y;
                    ln.x = x;
                    ln.y = y;
                }
                node.x = x;
                node.y = y;

                if (engine.isConverged) {
                    engine.reheat();
                    startAnimationLoop(false);
                } else {
                    engine.reheat();
                }
                requestRender();
            },
            onNodeDragEnd: (node) => {
                const ln = engine.nodes.find(n => n.id === node.id);
                if (ln) {
                    ln.pinned = true;
                    ln.fx = node.x;
                    ln.fy = node.y;
                }
                node.pinned = true;
            }
        });

        controller.updateLayout(data);
        controller.bindEvents();

        ownerComponent.register(() => {
            isDisposed = true;
            hoverAdapter.dispose();
            state.hoveredNode = null;
            if (animationFrameId) {
                ownerWin.cancelAnimationFrame(animationFrameId);
                animationFrameId = 0;
            }
            doc.removeEventListener('visibilitychange', onVisibilityChange);
            engine.destroy();
            controller.unbindEvents();
            ro.disconnect();
        });

        return async (nextMatches, isStale) => {
            if (isDisposed || isStale()) return false;
            const nextFiles = plugin.characterManager.getEffectiveLoreFiles(bookPath);
            if (nextFiles.length === 0 || nextMatches?.size === 0) return false;

            const nextData = await graphManager.buildGraphData(nextFiles[0], { files: nextFiles, enableGlobal: false });
            if (isDisposed || isStale()) return false;
            if (nextData.nodes.length === 0) return false;

            const { nodesChanged, edgesChanged, physicsChanged } = reconcileGraphData(data, nextData, lastWidth, lastHeight);
            const currentMatches = state.filterMatchNodeIds;
            const filterChanged = currentMatches?.size !== nextMatches?.size ||
                (nextMatches !== undefined && [...nextMatches].some(id => !currentMatches?.has(id)));
            if (!nodesChanged && !edgesChanged && !filterChanged) return true;

            if (filterChanged) state.filterMatchNodeIds = nextMatches;
            if (nodesChanged) {
                if (state.selectedNode && !data.nodes.includes(state.selectedNode)) state.selectedNode = null;
                hoverAdapter.cancel();
                state.hoveredNode = null;
                controller.updateLayout(data);
            }
            if (edgesChanged) {
                GraphRenderer.buildEdgeOffsets(data, state, currentColors?.curveOffset ?? GRAPH_STYLE_DEFAULTS.CURVE_OFFSET, true);
            }
            if (physicsChanged) engine.updateData(data.nodes, data.edges);
            requestRender();
            return true;
        };
    }
}
