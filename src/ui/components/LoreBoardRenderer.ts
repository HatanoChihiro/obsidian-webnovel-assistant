import { showPluginNotice } from '../../services/PluginNoticeService';
import { TFile, setIcon, setTooltip, type Component, type App } from 'obsidian';
import { t, getLocale } from '../../i18n';
import { reconcileGraphData, type GraphEdge, type RelationGraphManager } from '../../services/RelationGraphManager';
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
import { DraggableListHelper } from '../../utils/DraggableListHelper';
import { openFileAndFocus, smartLocateAndHighlight, getLeafForFileNavigation } from '../../utils/leaf';
import { getDeterministicChapterDisplayOrder } from '../../utils/chapterDisplayOrder';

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
>;

export interface LoreBoardCardsPlugin {
    characterManager: LoreBoardCardsCharacterManager;
    settings: LoreBoardCardsSettings;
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
        const layoutMode = plugin.settings.loreBoardLayout || 'table';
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
            await this.renderCards(contentArea, app, plugin, normalizedBookPath, allCharacters, matchedLoreHeadings, reloadBoard, options.ownerComponent);
            return;
        }

        // Table layout (Legacy/Default)
        await this.renderTable(contentArea, app, plugin, files, normalizedBookPath, allCharacters, bookPath, matchedLoreHeadings);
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
        }
    ) {
        if (allCharacters.length === 0) {
            container.createDiv({ cls: 'wn-corkboard-empty-msg', text: t('corkboard.no-lore') });
            return;
        }

        const allEntries = plugin.characterManager
            .getLoreEntriesInFileOrder(currentBookPath)
            .filter(entry => !matchedLoreHeadings || matchedLoreHeadings.has(entry.heading));

        // 卡片视图下强制遵循文件本身的物理顺序，忽略 customSortOrder，确保拖拽修改文件后所见即所得
        const sortedEntries = allEntries;

        const renderedHeadings = new Set<string>();
        const fileGroups = new Map<string, { groupKey: string, displayName: string, entries: LoreEntry[], isBorrowed: boolean }>();
        const groupContext = this.createLoreGroupContext(plugin, currentBookPath);

        for (const entry of sortedEntries) {
            if (renderedHeadings.has(entry.heading)) continue;
            renderedHeadings.add(entry.heading);

            const { groupKey, displayName, isBorrowed } = this.describeLoreGroup(app, plugin, entry, groupContext);

            if (!fileGroups.has(groupKey)) {
                fileGroups.set(groupKey, { groupKey, displayName, entries: [], isBorrowed });
            }
            fileGroups.get(groupKey)!.entries.push(entry);
        }

        // 设定文件 tab 排序：拉丁字母开头的文件优先于汉字开头，组内按当前语言字母序（中文按拼音）与数字自然升序排列
        const groups = this.sortLoreFileGroups(Array.from(fileGroups.entries()));

        let activePath = plugin.settings.loreBoardActiveFile || '';
        if (!groups.some(([path]) => path === activePath)) activePath = '';

        const tabEls = options?.hideTabs ? [] : this.renderFileTabs(
            container,
            groups.map(([path, group]) => [path, { displayName: group.displayName, count: group.entries.length }]),
            allEntries.length
        );
        const boardLayout = container.createDiv('wn-lore-board-layout');

        // --- 各设定文件分组（DOM 常驻，仅切换显隐，保留卡片编辑与折叠状态） ---
        const panels: { path: string; panel: HTMLElement; header: HTMLElement; grid: HTMLElement; iconSpan: HTMLElement }[] = [];

        for (const [path, group] of groups) {
            const panel = boardLayout.createDiv('wn-lore-file-panel');
            const header = panel.createDiv('wn-corkboard-volume-header wn-clickable');
            const iconSpan = header.createSpan({ cls: 'wn-volume-header-icon' });
            setIcon(iconSpan, 'chevron-down');
            header.createSpan({
                text: `${group.displayName} ${t('lore.file-count', { count: group.entries.length.toString() }) || `(共 ${group.entries.length} 条)`}`,
                cls: 'wn-volume-header-title'
            });

            const grid = panel.createDiv('wn-lore-board-cards-grid');

            header.onclick = () => {
                const isCollapsed = grid.hasClass('is-collapsed');
                if (isCollapsed) {
                    grid.removeClass('is-collapsed');
                    header.removeClass('is-collapsed');
                    setIcon(iconSpan, 'chevron-down');
                } else {
                    grid.addClass('is-collapsed');
                    header.addClass('is-collapsed');
                    setIcon(iconSpan, 'chevron-right');
                }
            };

            // Unique mime type to restrict cross-file dragging
            const mimeType = `application/wn-lore-${path.replace(/[^a-z0-9]/gi, '').toLowerCase()}`;

            const isPreviewEnabled = Boolean(plugin.settings?.loreCardPreviewEnabled);

            const bodyReads: LoreBodyReadCache = new Map();
            try {
                for (const entry of group.entries) {
                    const cardContainer = grid.createDiv('wn-lore-card-wrapper');
                    let preview: LoreCardPreview | null = null;
                    if (isPreviewEnabled) {
                        preview = LoreCardPreview.attach(cardContainer, entry, {
                            app,
                            settings: plugin.settings,
                            characterManager: plugin.characterManager
                        });
                        ownerComponent.addChild(preview);
                    }

                    await LoreCardRenderer.buildCardDOM(cardContainer, entry, { app, settings: plugin.settings, characterManager: plugin.characterManager }, ownerComponent, {
                        draggable: !group.isBorrowed,
                        dragDataMimeType: mimeType,
                        hideEditButton: group.isBorrowed,
                        hideImportanceButton: group.isBorrowed,
                        onEdit: group.isBorrowed ? undefined : target => {
                            new LoreEditModal(app, { app, characterManager: plugin.characterManager }, target, currentBookPath).open();
                        },
                        // 卡片容器可聚焦，使键盘用户也能触发悬停大预览（与鼠标悬停同一路径）
                        focusable: isPreviewEnabled,
                        onExpand: isPreviewEnabled && preview ? () => { preview.open(); } : undefined
                    }, bodyReads);
                }
            } finally {
                bodyReads.clear();
            }

            if (!group.isBorrowed) {
                DraggableListHelper.init({
                    container: grid,
                    itemSelector: '.wn-lore-card',
                    dragDataMimeType: mimeType,
                    getDragData: (el) => el.getAttribute('data-lore-heading') || '',
                    onDrop: (fromName, toName, insertAfter) => {
                        if (fromName === toName) return;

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
            
            panels.push({ path, panel, header, grid, iconSpan });
        }

        const applyView = () => {
            if (options?.hideTabs) {
                for (const p of panels) {
                    p.panel.hidden = false;
                }
                return;
            }
            this.syncFileTabSelection(tabEls, activePath);
            for (const p of panels) {
                const visible = activePath === '' || p.path === activePath;
                p.panel.hidden = !visible;
                if (visible && activePath !== '') {
                    // 单文件视图下强制展开该文件分组
                    p.grid.removeClass('is-collapsed');
                    p.header.removeClass('is-collapsed');
                    setIcon(p.iconSpan, 'chevron-down');
                }
            }
        };

        if (!options?.hideTabs) {
            this.bindFileTabSwitching(tabEls, () => activePath, (nextPath) => { activePath = nextPath; }, plugin, applyView);
        }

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
        matchedLoreHeadings?: ReadonlySet<string>
    ) {
        const loreToChapters = new Map<string, { chapter: TFile, count: number }[]>();

        for (const key of allCharacters) {
            const entry = plugin.characterManager.getCharacterFile(currentBookPath, key);
            if (entry && entry.heading) {
                if (matchedLoreHeadings && !matchedLoreHeadings.has(entry.heading)) continue;
                if (!loreToChapters.has(entry.heading)) {
                    loreToChapters.set(entry.heading, []);
                }
            }
        }

        const orderedFiles = getDeterministicChapterDisplayOrder(files, {
            currentBookPath: bookPath,
            isDescending: false,
            enableSmartChapterSort: plugin.settings.enableSmartChapterSort ?? true,
            customSortOrder: plugin.settings.customSortOrder
        });

        for (const file of orderedFiles) {
            const cache = app.metadataCache.getFileCache(file);
            const loreArray = cache?.frontmatter?.lore as unknown;
            if (Array.isArray(loreArray)) {
                for (const item of loreArray) {
                    if (typeof item === 'string') {
                        const parts = item.split('×');
                        const name = parts[0].trim();
                        const canonicalName = plugin.characterManager.getCharacterFile(currentBookPath, name)?.heading ?? name;
                        if (matchedLoreHeadings && !matchedLoreHeadings.has(canonicalName)) continue;
                        const count = parts.length > 1 ? parseInt(parts[1], 10) : 1;
                        if (!loreToChapters.has(canonicalName)) loreToChapters.set(canonicalName, []);
                        loreToChapters.get(canonicalName)!.push({ chapter: file, count: isNaN(count) ? 1 : count });
                    }
                }
            }
        }

        if (loreToChapters.size === 0) {
            const emptyMsg = container.createDiv('wn-corkboard-empty-msg');
            emptyMsg.setText(t('corkboard.no-lore'));
            return;
        }

        const explicitEdgesBySource = new Map<string, GraphEdge[]>();
        try {
            const effectiveFiles = plugin.characterManager.getEffectiveLoreFiles(bookPath);
            if (effectiveFiles.length > 0) {
                const graphManager = plugin.relationGraphManager;
                const data = await graphManager.buildGraphData(effectiveFiles[0], { files: effectiveFiles, enableGlobal: false, autoLinkMentions: false });
                for (const edge of data.edges) {
                    if (edge.type !== 'explicit') continue;
                    const list = explicitEdgesBySource.get(edge.source);
                    if (list) list.push(edge);
                    else explicitEdgesBySource.set(edge.source, [edge]);
                }
            }
        } catch (e) { console.error(e); }

        const loreTotals = new Map<string, number>();
        for (const [loreName, chapters] of loreToChapters.entries()) {
            loreTotals.set(loreName, chapters.reduce((acc, curr) => acc + curr.count, 0));
        }
        const sortedLores = Array.from(loreToChapters.entries()).sort((a, b) => {
            return (loreTotals.get(b[0]) ?? 0) - (loreTotals.get(a[0]) ?? 0);
        });

        // --- 文件选项卡（与卡片模式同源：按词条所属设定文件分组，仅当存在 2 个及以上设定文件时渲染） ---
        const groupContext = this.createLoreGroupContext(plugin, currentBookPath);
        const loreGroupKeys = new Map<string, string>();
        const tabGroupMap = new Map<string, { displayName: string; count: number }>();
        for (const [loreName] of sortedLores) {
            const entry = plugin.characterManager.getCharacterFile(currentBookPath, loreName);
            if (!entry || !entry.file) continue;
            const info = this.describeLoreGroup(app, plugin, entry, groupContext);
            loreGroupKeys.set(loreName, info.groupKey);
            const bucket = tabGroupMap.get(info.groupKey) ?? { displayName: info.displayName, count: 0 };
            bucket.count += 1;
            tabGroupMap.set(info.groupKey, bucket);
        }
        const sortedTabGroups = this.sortLoreFileGroups(Array.from(tabGroupMap.entries()));

        let activePath = plugin.settings.loreBoardActiveFile || '';
        if (activePath !== '' && !tabGroupMap.has(activePath)) activePath = '';

        const tabEls = this.renderFileTabs(container, sortedTabGroups, sortedLores.length);
        const boardLayout = container.createDiv('wn-lore-board-layout wn-lore-board-layout-table');

        const groupRows: { groupKey: string; el: HTMLElement }[] = [];

        for (const [loreName, chapterList] of sortedLores) {
            const groupDiv = boardLayout.createDiv('wn-lore-board-group');
            groupRows.push({ groupKey: loreGroupKeys.get(loreName) ?? '', el: groupDiv });
            const headerRow = groupDiv.createDiv('wn-lore-board-group-header');
            const totalCount = chapterList.reduce((acc, curr) => acc + curr.count, 0);
            const leftContainer = headerRow.createSpan('wn-lore-board-group-left');
            const titleSpan = leftContainer.createSpan('wn-lore-board-group-title');
            titleSpan.setText(loreName);

            titleSpan.onclick = () => {
                if (currentBookPath !== null) {
                    const entry = plugin.characterManager.getCharacterFile(currentBookPath, loreName);
                    if (entry && entry.file) {
                        const cache = app.metadataCache.getFileCache(entry.file);
                        let fallbackLine: number | undefined;
                        if (cache?.headings) {
                            const headingInfo = cache.headings.find(h => cleanLoreHeading(h.heading) === cleanLoreHeading(entry.heading));
                            if (headingInfo) fallbackLine = headingInfo.position.start.line;
                        }
                        void smartLocateAndHighlight(app, entry.file, [`## ${entry.heading}`, `# ${entry.heading}`, entry.heading, loreName], {
                            splitIfNew: true,
                            fallbackLine
                        });
                    }
                }
            };

            const relationsSpan = leftContainer.createSpan('wn-lore-board-group-relations');
            const sourceEdges = explicitEdgesBySource.get(loreName) ?? [];
            if (sourceEdges.length > 0) {
                const groupedByLabel = new Map<string, string[]>();
                for (const edge of sourceEdges) {
                    if (!groupedByLabel.has(edge.label)) groupedByLabel.set(edge.label, []);
                    groupedByLabel.get(edge.label)!.push(edge.target);
                }
                for (const [label, targets] of groupedByLabel) {
                    const item = relationsSpan.createDiv('wn-lore-board-relation-item');
                    item.createSpan({ text: label, cls: 'wn-lore-board-relation-badge' });
                    item.createSpan({ text: targets.join('、'), cls: 'wn-lore-board-relation-targets' });
                }
            }

            const countSpan = headerRow.createSpan('wn-lore-board-group-count');
            countSpan.setText(t('corkboard.lore-total-count', { count: totalCount.toString() }) || `共出现 ${totalCount} 次`);

            const cardsContainer = groupDiv.createDiv('wn-lore-board-cards');
            const maxChapterCount = chapterList.reduce((max, curr) => Math.max(max, curr.count), 0);
            const minChapterCount = chapterList.reduce((min, curr) => Math.min(min, curr.count), Number.POSITIVE_INFINITY);
            const hasPeakChapter = chapterList.length > 1 && maxChapterCount > minChapterCount;

            chapterList.forEach((item, index) => {
                const isFirstAppearance = index === 0;
                const isPeakAppearance = hasPeakChapter && item.count === maxChapterCount;
                const miniCard = cardsContainer.createDiv('wn-lore-board-mini-card');
                if (isFirstAppearance) miniCard.addClass('is-first-appearance');
                if (isPeakAppearance) miniCard.addClass('is-peak-appearance');
                if (isFirstAppearance && isPeakAppearance) {
                    setTooltip(miniCard, t('corkboard.lore-first-and-peak-appearance'));
                } else if (isFirstAppearance) {
                    setTooltip(miniCard, t('corkboard.lore-first-appearance'));
                } else if (isPeakAppearance) {
                    setTooltip(miniCard, t('corkboard.lore-peak-appearance'));
                }

                miniCard.onclick = () => {
                    void (async () => {
                        const targetLeaf = getLeafForFileNavigation(app, item.chapter);
                        await openFileAndFocus(app, targetLeaf, item.chapter);
                    })();
                };

                if (isFirstAppearance) {
                    const marker = miniCard.createSpan({ cls: 'wn-lore-board-mini-card-marker is-first' });
                    marker.setAttr('aria-hidden', 'true');
                    setIcon(marker, 'flag');
                }
                miniCard.createDiv({ text: item.chapter.basename, cls: 'wn-lore-board-mini-card-title' });
                miniCard.createDiv({ text: `×${item.count}`, cls: 'wn-lore-board-mini-card-count' });
                if (isPeakAppearance) {
                    const marker = miniCard.createSpan({ cls: 'wn-lore-board-mini-card-marker is-peak' });
                    marker.setAttr('aria-hidden', 'true');
                    setIcon(marker, 'flame');
                }
            });
        }

        // 文件选项卡过滤：与卡片模式一致，DOM 常驻、仅切换显隐，激活项持久化到插件设置
        const applyView = () => {
            if (tabEls.length === 0) {
                for (const row of groupRows) row.el.hidden = false;
                return;
            }
            this.syncFileTabSelection(tabEls, activePath);
            for (const row of groupRows) {
                row.el.hidden = activePath !== '' && row.groupKey !== activePath;
            }
        };

        this.bindFileTabSwitching(tabEls, () => activePath, (nextPath) => { activePath = nextPath; }, plugin, applyView);

        applyView();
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
        onChanged: () => void
    ): void {
        for (const tab of tabEls) {
            tab.el.onclick = () => {
                if (tab.path === getActivePath()) return;
                setActivePath(tab.path);
                plugin.settings.loreBoardActiveFile = tab.path || undefined;
                if (plugin.saveSettings) {
                    void plugin.saveSettings();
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

                const hasHoverPulse = Boolean(state.hoveredNode);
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
