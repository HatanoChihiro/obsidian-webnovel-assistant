import { showPluginNotice, showWarningNotice } from '../services/PluginNoticeService';
import type { App, WorkspaceLeaf, TFile } from 'obsidian';
import { setIcon, setTooltip } from 'obsidian';
import {
	deepCloneEntry,
	deepCloneSpan,
	filterTimelineEntries,
	filterTimelineSpans,
	getTimelineEntryItems,
	getTimelineEntryLocateCandidates,
	getTimelineEntryLores,
	getTimelineItemLores,
	getTimelineItemType,
	getTimelineNodeDisplayTime,
	parseTimelineChapterList,
	resolveTimelineNodeRefIndex,
	type TimelineEntry,
	type TimelineItem,
	type TimelineManager,
	type TimelineSpan
} from '../services/TimelineManager';
import { collectTimelineTypeOptions, getTimelineTypeColor } from '../utils/timelineColors';
import { CreativeView } from './CreativeView';
import { rafThrottle } from '../utils/dom';
import { t } from '../i18n';
import { getDefaultFileName } from '../i18n/data-keys';
import { ChapterSorter, type ChapterReferenceResolver } from '../services/ChapterSorter';
import { TimelineAddModal } from './TimelineAddModal';
import { TimelineSpanModal, buildTimelineNodeRefOptions } from './TimelineSpanModal';
import { renderWaterfallSpanGutter } from './components/timeline/TimelineWaterfallSpans';
import { smartLocateAndHighlight } from '../utils/leaf';
import type { CurrentBookContextPlugin } from '../utils/path';
import { TimelineFormComponent, type TimelineFormContext, type TimelineFormSettings, type TimelineNodeOption } from './components/TimelineFormComponent';
import { MultiSelectFilterRow } from './components/MultiSelectFilterRow';
import { renderLoreBadges, type LoreBadgePlugin } from '../utils/badge';

import type { AccurateCountSettings } from '../types/settings';
import type { HomepageManager } from '../services/HomepageManager';
import type { CharacterManager } from '../services/CharacterManager';

export const TIMELINE_VIEW_TYPE = 'wn-timeline-view';

export type TimelineViewManager = Pick<
	TimelineManager,
	| 'getTimelineFile'
	| 'loadContent'
	| 'createTimelineFile'
	| 'parseEntries'
	| 'findEntryHeadingOffset'
	| 'appendEntry'
	| 'updateEntry'
	| 'deleteEntry'
	| 'moveEntry'
> & Partial<Pick<
	TimelineManager,
	| 'parseSpans'
	| 'parsePendingEvents'
	| 'addSpan'
	| 'updateSpan'
	| 'deleteSpan'
	| 'findBrokenChapterLinks'
	| 'pruneBrokenChapterLinks'
>>;

export type TimelineViewSettings = TimelineFormSettings &
	Pick<AccurateCountSettings, 'workspaceFolders' | 'loreFolderName' | 'foreshadowing' | 'novelInfo' | 'enableLorePopover' | 'enableMobileLorePopover' | 'lorePopoverCollapse'>;

export type TimelineViewHomepageManager = Pick<HomepageManager, 'getNovelFolders'> & {
	getHomepageFilePath(): string;
};

export type TimelineViewCharacterManager = Pick<
	CharacterManager,
	| 'getCharactersForBook'
	| 'getCharacterFile'
	| 'getLoreEntriesInFileOrder'
	| 'findLoreFolder'
	| 'createLoreEntry'
	| 'getLoreContent'
	| 'updateLoreContent'
> & Partial<Pick<CharacterManager, 'ensureInitialized'>>;

export interface TimelineViewPlugin
	extends Omit<CurrentBookContextPlugin, 'settings' | 'homepageManager'>,
		Omit<TimelineFormContext, 'settings' | 'homepageManager' | 'characterManager'>,
		Omit<LoreBadgePlugin, 'app' | 'settings' | 'characterManager'> {
	app: App;
	settings: TimelineViewSettings;
	homepageManager?: TimelineViewHomepageManager;
	timelineManager: TimelineViewManager;
	characterManager: TimelineViewCharacterManager;
}

/**
 * 时间线视图
 * 在侧边栏显示当前文件夹的时间线，支持内联编辑和从正文添加
 */
export class TimelineView extends CreativeView<TimelineViewPlugin> {
	private manager!: TimelineViewManager;
	private editingIndex: number = -1;
	private selectedTypes: Set<string> = new Set();
	private selectedLores: Set<string> = new Set();
	private isDescending: boolean = false;
	private dragTimeout: { win: Window; id: number } | null = null;
	private dragFrameCleanups = new Set<() => void>();
	private spanGutterCleanup: (() => void) | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: TimelineViewPlugin) {
		super(leaf, plugin);
		this.manager = this.plugin.timelineManager;
	}

	getViewType() { return TIMELINE_VIEW_TYPE; }
	getDisplayText() { return t('view.timeline'); }
	getIcon() { return 'calendar-clock'; }

	protected getWatchFileName(): string {
		return this.plugin.settings.timeline?.fileName || getDefaultFileName('timelineFileName');
	}

	protected async onFolderChange() {
		this.editingIndex = -1;
		this.selectedTypes.clear();
		this.selectedLores.clear();
		await this.refresh();
	}

	private cancelDragTimeout(): void {
		if (this.dragTimeout !== null) {
			this.dragTimeout.win.clearTimeout(this.dragTimeout.id);
			this.dragTimeout = null;
		}
	}

	private cancelDragFrames(): void {
		for (const cancel of this.dragFrameCleanups) cancel();
		this.dragFrameCleanups.clear();
	}

	async onClose() {
		this.cancelDragFrames();
		this.cancelDragTimeout();
		this.spanGutterCleanup?.();
		this.spanGutterCleanup = null;
		await super.onClose();
	}

	/**
	 * 使用智能文本匹配进行精准跳转
	 */
	private async openFileWithSmartLocate(file: TFile, searchText: string) {
		await smartLocateAndHighlight(this.app, file, [searchText], { sourceLeaf: this.leaf });
	}

	private getTypeFilterOptions(entries: TimelineEntry[], spans: readonly TimelineSpan[] = []): string[] {
		const fromSettings = this.plugin.settings.timeline?.defaultTypes || [];
		return collectTimelineTypeOptions(fromSettings, entries, spans);
	}

	private getLoreFilterOptions(entries: TimelineEntry[]): string[] {
		const lores: string[] = [];
		for (const entry of entries) {
			for (const lore of getTimelineEntryLores(entry)) {
				if (!lores.includes(lore)) {
					lores.push(lore);
				}
			}
		}
		return lores;
	}

	async refresh() {
		if (this.isViewClosed) return;
		const targetFolder = this.currentFolder;
		const reqGen = ++this.refreshGeneration;
		const file = this.manager.getTimelineFile(targetFolder);
		const filePath = file?.path;
		const ensureLoreReady = this.plugin.characterManager?.ensureInitialized
			? this.plugin.characterManager.ensureInitialized().catch((e) => {
				console.error('[TimelineView] 初始化设定缓存失败:', e);
			})
			: Promise.resolve();
		const [content] = await Promise.all([
			file ? this.manager.loadContent(targetFolder) : Promise.resolve(null),
			ensureLoreReady
		]);
		if (!this.isRefreshCurrent(reqGen, targetFolder) || file?.path !== filePath) {
			return;
		}
		await this.renderFromContent(content, targetFolder);
	}

	async renderFromContent(content: string | null, targetFolder?: string) {
		if (this.isViewClosed) return;
		const folder = targetFolder ?? this.currentFolder;
		if (targetFolder !== undefined && this.currentFolder !== targetFolder) return;
		const generation = ++this.refreshGeneration;
		this.cancelDragFrames();
		this.cancelDragTimeout();
		this.spanGutterCleanup?.();
		this.spanGutterCleanup = null;
		const container = this.containerEl.children[1] as HTMLElement;
		container.empty();
		container.addClass('wn-timeline-view-container');

		// 标题栏
		const header = container.createDiv({ cls: 'wn-timeline-view-header' });
		const titleRow = header.createDiv({ cls: 'wn-timeline-view-title-row' });
		titleRow.createSpan({ text: t('view.timeline'), cls: 'wn-timeline-view-title' });

		const actionRow = titleRow.createDiv({ cls: 'wn-timeline-view-actions' });

		const sortToggle = actionRow.createEl('button', { cls: 'clickable-icon wn-timeline-toolbar-button wn-timeline-sort-toggle' });
		sortToggle.setAttr('role', 'button');
		sortToggle.setAttr('tabindex', '0');
		const sortLabel = this.isDescending ? t('corkboard.sort-descending') : t('corkboard.sort-ascending');
		sortToggle.setAttr('aria-label', sortLabel);
		sortToggle.setAttr('aria-pressed', this.isDescending ? 'true' : 'false');
		setIcon(sortToggle, this.isDescending ? 'arrow-down-narrow-wide' : 'arrow-up-wide-narrow');

		const toggleSort = () => {
			this.isDescending = !this.isDescending;
			void this.refresh();
		};
		sortToggle.onclick = toggleSort;
		sortToggle.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' || event.key === ' ') {
				event.preventDefault();
				toggleSort();
			}
		});

		const entries = content !== null ? this.manager.parseEntries(content, folder) : [];
		const spans: TimelineSpan[] = (content !== null && this.manager.parseSpans)
			? this.manager.parseSpans(content)
			: [];
		const typeOptions = this.getTypeFilterOptions(entries, spans);
		const loreOptions = this.getLoreFilterOptions(entries);
		const nodeRefOptions = buildTimelineNodeRefOptions(entries);
		const existingNodeOptions: TimelineNodeOption[] = entries.map(e => ({
			time: e.time,
			nodeId: e.nodeId,
			timePending: e.timePending,
			type: e.type,
			lores: getTimelineEntryLores(e)
		}));

		const addBtn = actionRow.createEl('button', { cls: 'clickable-icon wn-timeline-toolbar-button wn-timeline-add-btn' });
		addBtn.setAttr('aria-label', t('modal.new-event'));
		setIcon(addBtn, 'plus');
		addBtn.onclick = () => {
			const actionFolder = folder;
			const modal = new TimelineAddModal(
				this.app,
				this.plugin,
				'',
				'',
				actionFolder,
				(entry) => {
					void (async () => {
						try {
							const newContent = await this.manager.appendEntry(entry, actionFolder);
							if (!this.isRefreshCurrent(generation, actionFolder)) return;
							await this.renderFromContent(newContent, actionFolder);
						} catch (e) { console.error(e); }
					})();
				},
				true,
				typeOptions,
				undefined,
				t('modal.new-event'),
				existingNodeOptions
			);
			modal.open();
		};

		header.createDiv({ cls: 'wn-timeline-view-folder', text: folder || t('common.root-directory') });

		// 用传入的 content，或者文件不存在时显示空状态
		if (content === null) {
			const empty = container.createDiv({ cls: 'wn-timeline-view-empty' });
			const fileName = this.plugin.settings.timeline?.fileName || getDefaultFileName('timelineFileName');
			empty.createEl('p', { text: t('common.no-files-hint', { type: t('common.default-timeline-filename') }) });
			empty.createEl('p', { text: `（${fileName}.md）`, cls: 'wn-timeline-view-hint' });
			const createBtn = empty.createEl('button', { text: t('common.create-timeline-file'), cls: 'mod-cta wn-timeline-create-btn' });
			createBtn.onclick = () => {
				const actionFolder = folder;
				void (async () => {
					try {
						await this.manager.createTimelineFile(actionFolder);
						if (!this.isRefreshCurrent(generation, actionFolder)) return;
						await this.refresh();
					} catch (e) { console.error(e); }
				})();
			};
			return;
		}

		// 类型筛选
		if (typeOptions.length > 0) {
			new MultiSelectFilterRow({
				container: header,
				cls: 'wn-timeline-view-filter-row wn-timeline-view-type-filter-row',
				buttonCls: 'wn-timeline-filter-btn',
				allLabel: t('common.all-types'),
				options: typeOptions.map(type => ({ value: type, label: type })),
				selected: this.selectedTypes,
				onChange: (selected) => {
					this.selectedTypes = selected;
					void this.refresh();
				}
			});
		}

		// 设定多选筛选
		if (loreOptions.length > 0) {
			new MultiSelectFilterRow({
				container: header,
				cls: 'wn-timeline-view-filter-row wn-timeline-view-lore-filter-row',
				buttonCls: 'wn-timeline-filter-btn',
				allLabel: t('common.all-lore'),
				options: loreOptions.map(lore => ({ value: lore, label: lore })),
				selected: this.selectedLores,
				onChange: (selected) => {
					this.selectedLores = selected;
					void this.refresh();
				}
			});
		}

		const timelineFile = this.manager.getTimelineFile(folder);
		const canResolveChapters = typeof this.app?.vault?.getAbstractFileByPath === 'function';
		const chapterRefIndex = canResolveChapters
			? ChapterSorter.createReferenceIndex(this.app, this.plugin, folder, {
				sourcePath: timelineFile?.path || ''
			})
			: undefined;

		const brokenReport = !canResolveChapters
			? { brokenLinkCount: 0 }
			: (this.manager.findBrokenChapterLinks
				? this.manager.findBrokenChapterLinks(content, folder, timelineFile || undefined)
				: (() => {
					let brokenLinkCount = 0;
					const inspect = (raw?: string) => {
						if (!raw) return;
						for (const link of parseTimelineChapterList(raw)) {
							if (chapterRefIndex && !chapterRefIndex.resolve(link)) brokenLinkCount += 1;
						}
					};
					for (const entry of entries) {
						if (entry.items && entry.items.length > 0) {
							entry.items.forEach(it => inspect(it.chapter));
						} else {
							inspect(entry.chapter);
						}
					}
					return { brokenLinkCount };
				})());

		if (brokenReport.brokenLinkCount > 0) {
			const banner = header.createDiv({ cls: 'wn-timeline-broken-banner' });
			const bannerMain = banner.createDiv({ cls: 'wn-timeline-broken-banner-main' });
			const iconEl = bannerMain.createSpan({ cls: 'wn-timeline-broken-banner-icon' });
			iconEl.setAttr('aria-hidden', 'true');
			setIcon(iconEl, 'alert-triangle');
			bannerMain.createSpan({
				cls: 'wn-timeline-broken-banner-text',
				text: t('timeline.broken-chapters-banner', { count: brokenReport.brokenLinkCount })
			});
			if (this.manager.pruneBrokenChapterLinks) {
				const cleanBtn = banner.createEl('button', {
					type: 'button',
					cls: 'wn-timeline-broken-banner-btn',
					text: t('timeline.clean-broken-chapters')
				});
				let isCleaning = false;
				cleanBtn.onclick = () => {
					if (isCleaning) return;
					isCleaning = true;
					cleanBtn.disabled = true;
					const actionFolder = folder;
					void (async () => {
						try {
							const res = await this.manager.pruneBrokenChapterLinks!(actionFolder);
							if (res.removedLinks > 0) {
								showPluginNotice(t('timeline.clean-broken-chapters-done', { count: res.removedLinks }));
							}
							if (!this.isRefreshCurrent(generation, actionFolder)) return;
							await this.renderFromContent(res.content ?? content, actionFolder);
						} catch (e) {
							console.error('[TimelineView] 清理失效章节关联失败:', e);
							cleanBtn.disabled = false;
						} finally {
							isCleaning = false;
						}
					})();
				};
			}
		}

		// 筛选后渲染
		const filtered = filterTimelineEntries(entries, this.selectedTypes, this.selectedLores);

		if (filtered.length === 0) {
			container.createDiv({ cls: 'wn-timeline-view-empty' }).createEl('p', { text: t('common.no-matching-entries') });
			return;
		}

		const displayEntries = this.isDescending ? [...filtered].reverse() : filtered;

		const timeline = container.createDiv({ cls: 'wn-timeline-list' });
		if (this.isDescending) {
			timeline.addClass('is-descending');
		}
		const entryIndexMap = new Map<TimelineEntry, number>();
		entries.forEach((entry, idx) => {
			entryIndexMap.set(entry, idx);
		});
		const displayPositionByEntryIndex = new Map<number, number>();
		const itemElByDisplayPos = new Map<number, HTMLElement>();
		displayEntries.forEach((entry, displayIndex) => {
			const originalIndex = entryIndexMap.get(entry) ?? -1;
			if (originalIndex >= 0) {
				displayPositionByEntryIndex.set(originalIndex, displayIndex);
			}
			const isLast = displayIndex === displayEntries.length - 1;
			if (this.editingIndex === originalIndex) {
				const formEl = this.renderEditForm(timeline, entry, originalIndex, entries, folder);
				itemElByDisplayPos.set(displayIndex, formEl);
			} else {
				const itemEl = this.renderEntry(timeline, entry, originalIndex, entries, folder, isLast, typeOptions, chapterRefIndex);
				itemElByDisplayPos.set(displayIndex, itemEl);
			}
		});

		const filteredSpans = filterTimelineSpans(spans, this.selectedTypes);
		if (filteredSpans.length > 0) {
			const configuredTypes = this.plugin.settings.timeline?.defaultTypes || [];
			this.spanGutterCleanup = renderWaterfallSpanGutter({
				mainCol: timeline,
				allEntries: entries,
				displayPositionByEntryIndex,
				nodeElByDisplayPos: itemElByDisplayPos,
				spans: filteredSpans,
				spanningItems: [],
				getTypeColor: (type) => getTimelineTypeColor(type, configuredTypes, typeOptions) || '',
				onEditSpan: this.manager.updateSpan
					? (span) => {
						const expected = deepCloneSpan(span);
						const actionFolder = folder;
						new TimelineSpanModal(this.app, {
							initialSpan: expected,
							nodeOptions: nodeRefOptions,
							typeOptions,
							configuredTypes,
							onSubmit: async (payload) => {
								const nextContent = await this.manager.updateSpan!(span.id, payload, actionFolder, expected);
								if (!this.isRefreshCurrent(generation, actionFolder)) return;
								await this.renderFromContent(nextContent, actionFolder);
							},
							onDelete: this.manager.deleteSpan
								? async () => {
									const nextContent = await this.manager.deleteSpan!(span.id, actionFolder, expected);
									if (!this.isRefreshCurrent(generation, actionFolder)) return;
									await this.renderFromContent(nextContent, actionFolder);
								}
								: undefined
						}).open();
					}
					: undefined
			});
		}
	}

	private renderEntry(container: HTMLElement, entry: TimelineEntry, index: number, allEntries: TimelineEntry[], folder: string, isLast?: boolean, precomputedTypeOptions?: string[], chapterRefIndex?: ChapterReferenceResolver): HTMLElement {
		const generation = this.refreshGeneration;
		const ownerWindow = this.containerEl.ownerDocument?.defaultView ?? null;
		const item = container.createDiv({ cls: 'wn-timeline-item' });
		if (this.isDescending) {
			item.addClass('is-descending');
		}
		item.setAttribute('data-index', String(index));
		item.setAttribute('draggable', this.isDescending ? 'false' : 'true');

		// 拖拽事件
		const onDrag = rafThrottle((e: DragEvent) => {
			if (!e.clientX && !e.clientY) return; // 拖拽结束瞬间可能为 0
			const pointerX = e.clientX;
			const pointerY = e.clientY;
			const target = this.containerEl.ownerDocument?.elementFromPoint(pointerX, pointerY) as HTMLElement | null;
			if (!target) return;
			const targetItem = target.closest('.wn-timeline-item') as HTMLElement;

			container.querySelectorAll('.wn-timeline-drag-over-top, .wn-timeline-drag-over-bottom').forEach(el => {
				if (el !== targetItem) {
					el.removeClass('wn-timeline-drag-over-top');
					el.removeClass('wn-timeline-drag-over-bottom');
				}
			});

			if (!targetItem) return;

			const rect = targetItem.getBoundingClientRect();
			const midY = rect.top + rect.height / 2;
			if (pointerY < midY) {
				targetItem.removeClass('wn-timeline-drag-over-bottom');
				targetItem.addClass('wn-timeline-drag-over-top');
			} else {
				targetItem.removeClass('wn-timeline-drag-over-top');
				targetItem.addClass('wn-timeline-drag-over-bottom');
			}
		}, ownerWindow);
		this.dragFrameCleanups.add(onDrag.cancel);

		item.addEventListener('dragstart', (e) => {
			if (this.isDescending) {
				e.preventDefault();
				return;
			}
			e.dataTransfer?.setData('text/plain', String(index));
			this.cancelDragTimeout();
			if (!ownerWindow) return;
			const task = { win: ownerWindow, id: 0 };
			this.dragTimeout = task;
			task.id = ownerWindow.setTimeout(() => {
				if (this.dragTimeout !== task || !this.isRefreshCurrent(generation, folder)) return;
				this.dragTimeout = null;
				item.addClass('wn-timeline-dragging');
			}, 0);
		});

		item.addEventListener('drag', onDrag);

		item.addEventListener('dragend', () => {
			onDrag.cancel();
			this.cancelDragTimeout();
			item.removeClass('wn-timeline-dragging');
			container.querySelectorAll('.wn-timeline-drag-over-top, .wn-timeline-drag-over-bottom').forEach(el => {
				el.removeClass('wn-timeline-drag-over-top');
				el.removeClass('wn-timeline-drag-over-bottom');
			});
		});

		// 仅用于允许放下（防止原生拦截）
		item.addEventListener('dragover', (e) => {
			if (this.isDescending) return;
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		});

		item.addEventListener('drop', (e) => {
			if (this.isDescending) return;
			e.preventDefault();
			const data = e.dataTransfer?.getData('text/plain');
			container.querySelectorAll('.wn-timeline-drag-over-top, .wn-timeline-drag-over-bottom').forEach(el => {
				el.removeClass('wn-timeline-drag-over-top');
				el.removeClass('wn-timeline-drag-over-bottom');
			});
			if (!data) return;
			const fromIndex = parseInt(data, 10);
			if (isNaN(fromIndex)) return;
			const rect = item.getBoundingClientRect();
			const midY = rect.top + rect.height / 2;
			let toIndex = e.clientY < midY ? index : index + 1;
			if (fromIndex < toIndex) toIndex -= 1;
			if (fromIndex !== -1 && fromIndex !== toIndex) {
				const actionFolder = folder;
				void (async () => {
					try {
						const fromTarget = allEntries[fromIndex];
						const originalEntry: TimelineEntry | undefined = fromTarget ? deepCloneEntry(fromTarget) : undefined;
						const toTarget = allEntries[toIndex];
						const targetEntry: TimelineEntry | undefined = toTarget ? deepCloneEntry(toTarget) : undefined;
						const newContent = await this.manager.moveEntry(fromIndex, toIndex, actionFolder, originalEntry, targetEntry);
						if (!this.isRefreshCurrent(generation, actionFolder)) return;
						await this.renderFromContent(newContent || null, actionFolder);
					} catch (e) {
						console.error('[TimelineView] 移动记录失败:', e);
					}
				})();
			}
		});

		// 时间轴线
		const line = item.createDiv({ cls: 'wn-timeline-line' });
		line.createDiv({ cls: 'wn-timeline-dot' });
		const shouldRenderConnector = isLast !== undefined ? !isLast : (index < allEntries.length - 1);
		if (shouldRenderConnector) {
			line.createDiv({ cls: 'wn-timeline-connector' });
		}

		// 内容区
		const content = item.createDiv({ cls: 'wn-timeline-content' });

		// 拖拽手柄
		if (!this.isDescending) {
			content.createDiv({ cls: 'wn-timeline-drag-handle', text: '⠿' });
		}

		// 时间点（标题 - 点击直接跳转到时间线文件对应条目）
		const timeEl = content.createDiv({
			cls: entry.timePending ? 'wn-timeline-time is-time-pending' : 'wn-timeline-time',
			text: getTimelineNodeDisplayTime(entry)
		});
		setTooltip(timeEl, t('common.jump-to-entry'));
		timeEl.onclick = async (e) => {
			e.stopPropagation();
			const timelineFile = this.manager.getTimelineFile(folder);
			if (!timelineFile) {
				showWarningNotice(t('common.file-not-found', { name: this.getWatchFileName() }));
				return;
			}
			const fileContent = await this.app.vault.cachedRead(timelineFile);
			if (this.isViewClosed) return;
			const matchStartGlobal = this.manager.findEntryHeadingOffset(fileContent, index, folder);
			const fallbackLine = matchStartGlobal === undefined ? undefined : fileContent.slice(0, matchStartGlobal).split('\n').length - 1;
			await smartLocateAndHighlight(
				this.app,
				timelineFile,
				getTimelineEntryLocateCandidates(entry),
				{ sourceLeaf: this.leaf, splitIfNew: true, fallbackLine, matchStartGlobal }
			);
		};

		// 列表项（描述 + 章节链接）
		const rawItems: TimelineItem[] = getTimelineEntryItems(entry);
		const itemsToRender = rawItems.filter(it => {
			if (this.selectedTypes.size > 0 && !this.selectedTypes.has(getTimelineItemType(it, entry))) {
				return false;
			}
			if (this.selectedLores.size > 0) {
				const itemLores = getTimelineItemLores(it, entry);
				if (!itemLores.some(l => this.selectedLores.has(l))) return false;
			}
			return true;
		});
		const configuredTypes = this.plugin.settings.timeline?.defaultTypes || [];
		const allTypeOptions = precomputedTypeOptions ?? this.getTypeFilterOptions(allEntries);

		for (const it of itemsToRender) {
			if (!it.description && !it.chapter && !it.endNode) continue;
			const itemEl = content.createDiv({ cls: 'wn-timeline-list-item' });
			const itemType = getTimelineItemType(it, entry);
			const itemLores = getTimelineItemLores(it, entry);
			const itemTypeColor = getTimelineTypeColor(itemType, configuredTypes, allTypeOptions);
			if (itemTypeColor) {
				itemEl.addClass('has-type-color');
				itemEl.setCssProps({ '--wn-timeline-type-color': itemTypeColor });
			}
			if (itemType || itemLores.length > 0) {
				const metaRow = itemEl.createDiv({ cls: 'wn-timeline-list-item-meta' });
				if (itemType) {
					const tagEl = metaRow.createSpan({ text: itemType, cls: 'wn-timeline-type-tag wn-timeline-item-type-tag' });
					if (itemTypeColor) {
						tagEl.setCssProps({ '--wn-timeline-type-color': itemTypeColor });
					}
				}
				if (itemLores.length > 0) {
					const loreWrap = metaRow.createSpan({ cls: 'wn-timeline-view-lore-badges' });
					renderLoreBadges(loreWrap, itemLores, folder, this.plugin, true, 0, { colorizeByName: true });
				}
			}
			const endNodeRef = it.endNode?.trim();
			if (it.description || endNodeRef) {
				const descEl = itemEl.createDiv({ cls: 'wn-timeline-desc' });
				const descTextEl = descEl.createSpan({ cls: 'wn-timeline-desc-text' });
				if (it.description) {
					// 支持多行描述：将换行符转换为 <br> 标签
					const lines = it.description.split('\n');
					lines.forEach((line, lineIndex) => {
						descTextEl.appendText(line);
						if (lineIndex < lines.length - 1) {
							descTextEl.createEl('br');
						}
					});
				}
				if (endNodeRef) {
					const targetIdx = resolveTimelineNodeRefIndex(allEntries, endNodeRef);
					const endLabel = targetIdx !== -1 ? getTimelineNodeDisplayTime(allEntries[targetIdx]) : endNodeRef;
					const continuesIcon = descTextEl.createSpan({ cls: 'wn-timeline-view-continues-icon' });
					setIcon(continuesIcon, 'arrow-right-from-line');
					setTooltip(continuesIcon, t('timeline.continues-to', { node: endLabel }));
				}
			}

			// 按完整章节引用显示多个链接，保留名称中的逗号
			if (it.chapter) {
				const chapters = parseTimelineChapterList(it.chapter);
				const linksContainer = itemEl.createDiv({ cls: 'wn-timeline-chapter-links' });

				chapters.forEach((chapterName, index) => {
					const resolved = chapterRefIndex ? chapterRefIndex.resolve(chapterName) : null;
					const isBroken = Boolean(chapterRefIndex && !resolved);
					const link = linksContainer.createEl('a', {
						text: ChapterSorter.extractWikilinkDisplay(chapterName),
						cls: isBroken ? 'wn-timeline-chapter-link is-broken' : 'wn-timeline-chapter-link'
					});
					if (isBroken) {
						link.createSpan({
							cls: 'wn-broken-link-tag',
							text: t('timeline.chapter-link-broken-badge')
						});
						setTooltip(link, t('timeline.chapter-link-broken'));
					}
					link.onclick = () => {
						void (async () => {
							try {
								const timelineFile = this.manager.getTimelineFile(folder);
								const sourcePath = timelineFile?.path || '';
								const file = ChapterSorter.resolveChapterFile(
									this.app,
									this.plugin,
									folder,
									chapterName,
									{ sourcePath }
								);
								if (this.isViewClosed) return;
								if (file) {
									// 优先使用 origin 提供精确高亮，否则降级使用 description
									const searchText = it.origin || it.description || '';
									await this.openFileWithSmartLocate(file, searchText);
								}
								else showWarningNotice(t('common.file-not-found', { name: ChapterSorter.extractWikilinkDisplay(chapterName) }));
							} catch (e) { console.error(e); }
						})();
					};

					// 在链接之间添加分隔符
					if (index < chapters.length - 1) {
						linksContainer.createSpan({ text: ', ', cls: 'wn-timeline-chapter-separator' });
					}
				});
			}
		}

		// 底部信息行（空节点类型标签 + 关联设定）
		const footer = content.createDiv({ cls: 'wn-timeline-footer' });
		if (entry.type && itemsToRender.length === 0) {
			const tagEl = footer.createSpan({ text: entry.type, cls: 'wn-timeline-type-tag' });
			const tagColor = getTimelineTypeColor(entry.type, configuredTypes, allTypeOptions);
			if (tagColor) {
				tagEl.setCssProps({ '--wn-timeline-type-color': tagColor });
			}
		}
		if (entry.lores && entry.lores.length > 0 && itemsToRender.length === 0) {
			const loreContainer = footer.createSpan({ cls: 'wn-timeline-view-lore-badges' });
			renderLoreBadges(loreContainer, entry.lores, folder, this.plugin, true, 0, { colorizeByName: true });
		}

		// 操作按钮（悬停显示）
		const actions = content.createDiv({ cls: 'wn-timeline-actions' });

		const editBtn = actions.createEl('button', { type: 'button', text: t('common.edit'), cls: 'wn-timeline-action-btn' });
		editBtn.onclick = () => {
			this.editingIndex = index;
			void this.refresh();
		};

		const deleteBtn = actions.createEl('button', { type: 'button', text: t('common.delete'), cls: 'wn-timeline-action-btn wn-timeline-delete-btn' });
		deleteBtn.onclick = () => {
			const actionFolder = folder;
			void (async () => {
				try {
					const target = allEntries[index] ? allEntries[index] : entry;
					const originalEntry: TimelineEntry = deepCloneEntry(target);
					const newContent = await this.manager.deleteEntry(index, actionFolder, originalEntry);
					if (!this.isRefreshCurrent(generation, actionFolder)) return;
					await this.renderFromContent(newContent || null, actionFolder);
				} catch (e) { console.error(e); }
			})();
		};

		return item;
	}

	private renderEditForm(container: HTMLElement, entry: TimelineEntry, index: number, allEntries: TimelineEntry[], folder: string): HTMLElement {
		const generation = this.refreshGeneration;
		const originalEntrySnapshot: TimelineEntry = deepCloneEntry(entry);
		const actionFolder = folder;
		const component = new TimelineFormComponent({
			container,
			app: this.app,
			context: this.plugin,
			folderPath: actionFolder,
			initialEntry: entry,
			typeOptions: this.getTypeFilterOptions(allEntries),
			endNodeOptions: buildTimelineNodeRefOptions(allEntries),
			submitText: t('common.save'),
			onCancel: () => {
				if (this.isViewClosed) return;
				this.editingIndex = -1;
				void this.refresh();
			},
			onSubmit: (updated: TimelineEntry) => {
				void (async () => {
					try {
						const newContent = await this.manager.updateEntry(index, updated, actionFolder, originalEntrySnapshot);
						if (!this.isRefreshCurrent(generation, actionFolder)) return;
						this.editingIndex = -1;
						await this.renderFromContent(newContent, actionFolder);
					} catch (e) { console.error(e); }
				})();
			}
		});
		return component.render();
	}

	// ─── 文件操作 ───────────────────────────────────────

	async appendEntry(entry: TimelineEntry): Promise<string> {
		return await this.manager.appendEntry(entry, this.currentFolder);
	}
}
