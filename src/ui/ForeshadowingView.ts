import { showPluginNotice, showWarningNotice } from '../services/PluginNoticeService';
import type { TFile, WorkspaceLeaf } from 'obsidian';
import { setIcon, setTooltip } from 'obsidian';
import type { ForeshadowingSettings, ParsedForeshadowingEntry } from '../types/foreshadowing';
import { ForeshadowingStatus } from '../types/foreshadowing';
import { ForeshadowingRecoveryModal, type ForeshadowingRecoveryModalPlugin } from './ForeshadowingModal';
import { ForeshadowingEditModal } from './ForeshadowingEditModal';
import {
	executeForeshadowingRecovery,
	type ForeshadowingModalPlugin
} from './components/ForeshadowingModalHelpers';
import { CreativeView } from './CreativeView';
import type { ForeshadowingManager } from '../services/ForeshadowingManager';
import { ForeshadowingParser } from '../utils/ForeshadowingParser';
import { getForeshadowingStatusText, getDefaultFileName } from '../i18n/data-keys';
import { getLocale, t } from '../i18n';
import { openFileAndFocus, smartLocateAndHighlight, getLeafForFileNavigation } from '../utils/leaf';
import type { ChapterSorterSettings } from '../services/ChapterSorter';
import { ChapterSorter, type ChapterReferenceResolver } from '../services/ChapterSorter';
import type { CurrentBookContextPlugin } from '../utils/path';
import { MultiSelectFilterRow } from './components/MultiSelectFilterRow';
import { ForeshadowingBoardRenderer } from './components/ForeshadowingBoardRenderer';
import { createCardImportanceButton } from './components/CardImportanceButton';
import { rememberWorkbenchSearchHistory } from '../services/WorkbenchFilterIndex';
import {
	appendUniqueSearchTag,
	getSearchEffectiveTokens,
	renderWorkbenchSearchBar
} from './components/WorkbenchSearchBar';

import type { AccurateCountSettings } from '../types/settings';
import type { HomepageManager } from '../services/HomepageManager';

export const FORESHADOWING_VIEW_TYPE = 'foreshadowing-view';

export type ForeshadowingViewManager = Pick<
	ForeshadowingManager,
	| 'getForeshadowingFileByFolder'
	| 'parseEntries'
	| 'markAsPartiallyRecovered'
	| 'markAsRecovered'
	| 'markAsDeprecated'
	| 'markAsPending'
	| 'toggleImportance'
> & Partial<Pick<
	ForeshadowingManager,
	| 'addPlannedForeshadowing'
	| 'updateForeshadowingEntry'
	| 'getExistingTagsByFolder'
	| 'ensureNormalizedTagFormat'
>>;

export type ForeshadowingViewSettings = ChapterSorterSettings &
	Pick<AccurateCountSettings, 'workspaceFolders' | 'loreFolderName' | 'timeline' | 'novelInfo'> &
	Partial<Pick<AccurateCountSettings, 'workbenchSearchHistory'>> & {
		foreshadowing: ForeshadowingSettings;
	};

export type ForeshadowingViewHomepageManager = Pick<HomepageManager, 'getNovelFolders'> & {
	getHomepageFilePath(): string;
};

export interface ForeshadowingViewPlugin
	extends Omit<CurrentBookContextPlugin, 'settings' | 'homepageManager'>,
		Omit<ForeshadowingRecoveryModalPlugin, 'settings' | 'homepageManager'> {
	settings: ForeshadowingViewSettings;
	homepageManager?: ForeshadowingViewHomepageManager;
	foreshadowingManager: ForeshadowingViewManager;
	timelineManager?: ForeshadowingModalPlugin['timelineManager'];
	saveSettings?: () => Promise<void>;
}

/**
 * 伏笔面板视图
 * 在侧边栏显示当前文件夹的伏笔列表，支持按状态筛选和直接回收操作
 */
export class ForeshadowingView extends CreativeView<ForeshadowingViewPlugin> {
	private filterStatus: 'all' | ForeshadowingStatus = 'all';
	private selectedTags: Set<string> = new Set();
	private searchQuery: string = '';
	private searchTags: string[] = [];
	private isImportantOnly: boolean = false;
	private filterDebounceTimer: { win: Window; id: number } | null = null;
	private pendingFilterFocus: { start: number; end: number } | null = null;
	private pendingFocusRaf: { win: Window; id: number } | null = null;
	private pendingRefreshTimer: { win: Window; id: number } | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: ForeshadowingViewPlugin) {
		super(leaf, plugin);
	}

	getViewType() { return FORESHADOWING_VIEW_TYPE; }
	getDisplayText() { return t('view.foreshadowing'); }
	getIcon() { return 'bookmark'; }

	protected getWatchFileName(): string {
		return this.plugin.settings.foreshadowing?.fileName || getDefaultFileName('foreshadowingFileName');
	}

	protected async onFolderChange() {
		this.selectedTags.clear();
		await super.onFolderChange();
	}

	private schedulePendingRefresh(delay = 100): void {
		this.cancelPendingRefresh();
		if (this.isViewClosed) return;
		const win = this.containerEl.ownerDocument?.defaultView;
		if (!win) return;
		const generation = this.refreshGeneration;
		const folder = this.currentFolder;
		const task = { win, id: 0 };
		this.pendingRefreshTimer = task;
		task.id = win.setTimeout(() => {
			if (this.pendingRefreshTimer !== task) return;
			this.pendingRefreshTimer = null;
			if (this.isRefreshCurrent(generation, folder)) void this.refresh();
		}, delay);
	}

	private cancelPendingRefresh(): void {
		if (this.pendingRefreshTimer) {
			this.pendingRefreshTimer.win.clearTimeout(this.pendingRefreshTimer.id);
			this.pendingRefreshTimer = null;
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

	private getEffectiveSearchTokens(): string[] {
		return getSearchEffectiveTokens(this.searchTags, this.searchQuery);
	}

	private addSearchTag(rawTag: string): void {
		const result = appendUniqueSearchTag(this.searchTags, rawTag);
		if (!result.added) return;
		this.searchTags = result.tags;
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

	private removeSearchTag(index: number): void {
		if (index < 0 || index >= this.searchTags.length) return;
		const next = [...this.searchTags];
		next.splice(index, 1);
		this.searchTags = next;
		this.pendingFilterFocus = {
			start: this.searchQuery.length,
			end: this.searchQuery.length
		};
		void this.refresh();
	}

	private clearSearch(): void {
		this.searchTags = [];
		this.searchQuery = '';
	}

	private scheduleFilterRefresh(input: HTMLInputElement, immediate: boolean = false): void {
		if (this.isViewClosed) return;
		this.searchQuery = input.value;
		this.pendingFilterFocus = {
			start: input.selectionStart ?? input.value.length,
			end: input.selectionEnd ?? input.value.length
		};

		const win = input.ownerDocument?.defaultView ?? this.containerEl?.ownerDocument?.defaultView ?? window;
		this.clearFilterTimer();
		const timerEntry = { win, id: 0 };
		this.filterDebounceTimer = timerEntry;
		timerEntry.id = win.setTimeout(() => {
			if (this.filterDebounceTimer !== timerEntry || this.isViewClosed) return;
			this.filterDebounceTimer = null;
			void this.refresh();
		}, immediate ? 0 : 200);
	}

	private restorePendingFilterFocus(generation: number, folder: string): void {
		const pending = this.pendingFilterFocus;
		if (!pending) return;

		const container = this.containerEl.children[1] as HTMLElement | undefined;
		const input = container?.querySelector<HTMLInputElement>('.wn-workbench-filter-input');
		if (!input) return;

		this.pendingFilterFocus = null;
		this.cancelPendingFocusRaf();

		const win = input.ownerDocument?.defaultView ?? this.containerEl?.ownerDocument?.defaultView ?? window;
		if (typeof win.requestAnimationFrame === 'function') {
			const rafEntry = { win, id: 0 };
			this.pendingFocusRaf = rafEntry;
			rafEntry.id = win.requestAnimationFrame(() => {
				if (this.pendingFocusRaf === rafEntry) {
					this.pendingFocusRaf = null;
				}
				if (!this.isRefreshCurrent(generation, folder)) return;
				if (!input.isConnected) return;
				input.focus({ preventScroll: true });
				const max = input.value.length;
				input.setSelectionRange(Math.min(pending.start, max), Math.min(pending.end, max));
			});
		}
	}

	private renderFilterBar(container: HTMLElement, matchedCount: number, totalCount: number): void {
		renderWorkbenchSearchBar({
			container,
			barCls: 'wn-foreshadowing-view-search-bar',
			matchedCount,
			totalCount,
			query: this.searchQuery,
			tags: this.searchTags,
			placeholder: t('corkboard.filter-foreshadowing-placeholder'),
			importantOnly: this.isImportantOnly,
			onToggleImportant: () => {
				this.isImportantOnly = !this.isImportantOnly;
				void this.refresh();
			},
			onAddTag: (trimmed) => {
				this.addSearchTag(trimmed);
				this.searchQuery = '';
			},
			onRemoveTag: (index) => {
				this.removeSearchTag(index);
			},
			onClearAll: () => {
				this.clearSearch();
			},
			onEscapeClearTags: () => {
				if (this.searchTags.length > 0) {
					this.searchTags = [];
					const input = container.querySelector<HTMLInputElement>('.wn-workbench-filter-input');
					if (input) this.scheduleFilterRefresh(input, true);
					return true;
				}
				return false;
			},
			onCompositionStart: () => {
				this.refreshGeneration++;
				this.clearFilterTimer();
			},
			onRefresh: (input, immediate) => {
				this.scheduleFilterRefresh(input, immediate);
			},
			historyList: this.plugin.settings?.workbenchSearchHistory ?? [],
			onSelectHistory: (item) => {
				this.addSearchTag(item);
				this.pendingFilterFocus = {
					start: this.searchQuery.length,
					end: this.searchQuery.length
				};
				void this.refresh();
			},
			onClearHistory: async () => {
				if (this.plugin.settings) {
					this.plugin.settings.workbenchSearchHistory = [];
				}
				if (typeof this.plugin.saveSettings === 'function') {
					await this.plugin.saveSettings();
				}
				void this.refresh();
			}
		});
	}

	async onClose() {
		this.cancelPendingRefresh();
		this.clearFilterTimer();
		this.cancelPendingFocusRaf();
		this.pendingFilterFocus = null;
		await super.onClose();
	}

	private getTagFilterOptions(entries: ParsedForeshadowingEntry[]): string[] {
		const fromSettings = this.plugin.settings.foreshadowing?.defaultTags || [];
		const fromEntries = entries.flatMap(e => e.tags);
		return [...new Set([...fromSettings, ...fromEntries])];
	}

	async refresh() {
		if (this.isViewClosed) return;
		const targetFolder = this.currentFolder;
		const reqGen = ++this.refreshGeneration;
		this.cancelPendingRefresh();

		// 读取伏笔文件
		const entries = await this.loadEntries(targetFolder);
		if (!this.isRefreshCurrent(reqGen, targetFolder)) {
			return;
		}

		const container = this.containerEl.children[1] as HTMLElement;
		if (!container) return;
		container.empty();
		container.addClass('wn-foreshadowing-view-container');

		// 标题栏
		const header = container.createDiv({ cls: 'wn-foreshadowing-view-header' });
		const titleRow = header.createDiv({ cls: 'wn-foreshadowing-view-title-row' });
		titleRow.createSpan({ text: t('view.foreshadowing'), cls: 'wn-foreshadowing-view-title' });

		if (typeof this.plugin.foreshadowingManager?.addPlannedForeshadowing === 'function') {
			const addBtn = titleRow.createEl('button', {
				type: 'button',
				cls: 'clickable-icon wn-foreshadowing-add-btn',
				attr: { 'aria-label': t('modal.add-foreshadowing') }
			});
			setIcon(addBtn, 'plus');
			setTooltip(addBtn, t('modal.add-foreshadowing'));
			addBtn.onclick = () => {
				void this.openCreateForeshadowingModal(targetFolder);
			};
		}

		// 当前文件夹标签
		const folderLabel = header.createDiv({ cls: 'wn-foreshadowing-view-folder' });
		folderLabel.setText(targetFolder || t('common.root-directory'));

		// 预先按关键词、标签与状态筛选，便于顶部搜索栏展示匹配总数
		let filtered: ParsedForeshadowingEntry[] = [];
		if (entries !== null) {
			const statusFiltered = this.filterStatus === 'all'
				? entries
				: entries.filter(e => e.status === this.filterStatus);
			filtered = ForeshadowingBoardRenderer.filterEntries(statusFiltered, {
				query: this.getEffectiveSearchTokens(),
				selectedTags: this.selectedTags,
				onlyImportant: this.isImportantOnly
			});
			this.renderFilterBar(header, filtered.length, entries.length);
		}

		// 筛选按钮
		const filterRow = header.createDiv({ cls: 'wn-foreshadowing-view-filter-row' });
		const filters: { label: string; value: 'all' | ForeshadowingStatus }[] = [
			{ label: t('common.all'), value: 'all' },
			{ label: getForeshadowingStatusText('planned'), value: ForeshadowingStatus.Planned },
			{ label: getForeshadowingStatusText('pending'), value: ForeshadowingStatus.Pending },
			{ label: getForeshadowingStatusText('partially_recovered'), value: ForeshadowingStatus.PartiallyRecovered },
			{ label: getForeshadowingStatusText('recovered'), value: ForeshadowingStatus.Recovered },
			{ label: getForeshadowingStatusText('deprecated'), value: ForeshadowingStatus.Deprecated },
		];
		filters.forEach(f => {
			const isSelected = this.filterStatus === f.value;
			const btn = filterRow.createEl('button', {
				type: 'button',
				text: f.label,
				cls: 'wn-foreshadowing-filter-btn',
				attr: { 'aria-pressed': String(isSelected) }
			});
			if (isSelected) btn.addClass('is-active');
			btn.onclick = () => {
				this.filterStatus = f.value;
				void this.refresh();
			};
		});

		if (entries === null) {
			const empty = container.createDiv({ cls: 'wn-foreshadowing-view-empty' });
			empty.createEl('p', { text: t('common.no-files-hint', { type: t('common.default-foreshadowing-filename') }) });
			const fileName = this.plugin.settings.foreshadowing?.fileName || getDefaultFileName('foreshadowingFileName');
			empty.createEl('p', { text: `（${fileName}.md）`, cls: 'wn-foreshadowing-view-hint' });
			return;
		}

		// 标签筛选行（多选）
		const tagOptions = this.getTagFilterOptions(entries);
		if (tagOptions.length > 0) {
			new MultiSelectFilterRow({
				container: header,
				cls: 'wn-foreshadowing-view-filter-row wn-foreshadowing-view-tag-filter-row',
				buttonCls: 'wn-foreshadowing-filter-btn',
				allLabel: t('common.all-tags'),
				options: tagOptions.map(tag => ({ value: tag, label: `#${tag}` })),
				selected: this.selectedTags,
				onChange: (selected) => {
					this.selectedTags = selected;
					void this.refresh();
				}
			});
		}

		if (filtered.length === 0) {
			container.createDiv({ cls: 'wn-foreshadowing-view-empty', text: t('common.no-matching-foreshadowing') });
			this.restorePendingFilterFocus(reqGen, targetFolder);
			return;
		}

		// 按状态分组
		const groups: { status: ForeshadowingStatus; label: string; items: ParsedForeshadowingEntry[] }[] = [
			{ status: ForeshadowingStatus.Planned, label: getForeshadowingStatusText('planned'), items: [] },
			{ status: ForeshadowingStatus.Pending, label: getForeshadowingStatusText('pending'), items: [] },
			{ status: ForeshadowingStatus.PartiallyRecovered, label: getForeshadowingStatusText('partially_recovered'), items: [] },
			{ status: ForeshadowingStatus.Recovered, label: getForeshadowingStatusText('recovered'), items: [] },
			{ status: ForeshadowingStatus.Deprecated, label: getForeshadowingStatusText('deprecated'), items: [] },
		];
		filtered.forEach(e => {
			const g = groups.find(g => g.status === e.status);
			if (g) g.items.push(e);
		});

		// 已回收与阶段回收列表中，按最新回收时间戳倒序排列（最新回收在最上方）
		const getLatestRecoveryTime = (entry: ParsedForeshadowingEntry): string => {
			if (entry.recoveryLogs && entry.recoveryLogs.length > 0) {
				for (let i = entry.recoveryLogs.length - 1; i >= 0; i--) {
					const t = entry.recoveryLogs[i].time;
					if (t) return t;
				}
			}
			if (entry.recoveredAts && entry.recoveredAts.length > 0) {
				for (let i = entry.recoveredAts.length - 1; i >= 0; i--) {
					if (entry.recoveredAts[i]) return entry.recoveredAts[i];
				}
			}
			return entry.recoveredAt || entry.createdAt || '';
		};

		groups.forEach(g => {
			g.items.sort((a, b) => getLatestRecoveryTime(b).localeCompare(getLatestRecoveryTime(a)));
		});

		const list = container.createDiv({ cls: 'wn-foreshadowing-view-list' });
		const foreshadowingFile = this.getForeshadowingFile(targetFolder);
		const chapterRefIndex = typeof this.app?.vault?.getAbstractFileByPath === 'function'
			? ChapterSorter.createReferenceIndex(this.app, this.plugin, targetFolder, {
				sourcePath: foreshadowingFile?.path || ''
			})
			: undefined;

		groups.forEach(group => {
			if (group.items.length === 0) return;

			// 分组标题
			const groupHeader = list.createDiv({ cls: 'wn-foreshadowing-group-header' });
			groupHeader.createSpan({ text: `${group.label}`, cls: 'wn-foreshadowing-group-label' });
			groupHeader.createSpan({ text: `${group.items.length}`, cls: 'wn-foreshadowing-group-count' });

			// 条目列表
			group.items.forEach(entry => this.renderEntry(list, entry, targetFolder, chapterRefIndex));
		});

		this.restorePendingFilterFocus(reqGen, targetFolder);
	}

	private renderEntry(container: HTMLElement, entry: ParsedForeshadowingEntry, folder: string, chapterRefIndex?: ChapterReferenceResolver) {
		const generation = this.refreshGeneration;
		const statusCls = entry.status === ForeshadowingStatus.Planned
			? 'planned'
			: entry.status === ForeshadowingStatus.Pending
			? 'pending'
			: entry.status === ForeshadowingStatus.PartiallyRecovered
			? 'partially-recovered'
			: entry.status === ForeshadowingStatus.Recovered
			? 'recovered'
			: 'deprecated';
		const isImportant = Boolean(entry.important);
		const card = container.createDiv({ cls: `wn-foreshadowing-entry-card wn-status-${statusCls}${isImportant ? ' is-important' : ''}` });

		// 说明（主标题 - 点击跳转到伏笔文件对应条目）
		const descRow = card.createDiv({ cls: 'wn-foreshadowing-entry-desc' });
		const descText = descRow.createSpan({ text: entry.description, cls: 'wn-foreshadowing-entry-desc-text' });
		setTooltip(descText, t('common.jump-to-entry'));
		descText.onclick = async (e) => {
			e.stopPropagation();
			const foreshadowingFile = this.getForeshadowingFile(folder);
			if (!foreshadowingFile) {
				showWarningNotice(t('common.file-not-found', { name: this.getWatchFileName() }));
				return;
			}
			const fileCache = this.app.metadataCache.getFileCache(foreshadowingFile);
			if (this.isViewClosed) return;
			let fallbackLine: number | undefined;
			if (fileCache?.headings) {
				for (const h of fileCache.headings) {
					if (h.heading.trim() === entry.description.trim()) {
						fallbackLine = h.position.start.line;
						break;
					}
				}
			}
			await smartLocateAndHighlight(
				this.app,
				foreshadowingFile,
				[`## ${entry.description}`, `# ${entry.description}`, entry.description, `**说明**：${entry.description}`],
				{ sourceLeaf: this.leaf, splitIfNew: true, fallbackLine }
			);
		};

		if (typeof this.plugin.foreshadowingManager?.toggleImportance === 'function') {
			createCardImportanceButton({
				container: descRow,
				isImportant,
				cardEl: card,
				onToggle: async () => {
					const foreshadowingFile = this.getForeshadowingFile(folder);
					if (!foreshadowingFile) return;
					const newImportant = await this.plugin.foreshadowingManager.toggleImportance(
						foreshadowingFile,
						entry.description
					);
					entry.important = newImportant;
					if (this.isImportantOnly && !newImportant && this.isRefreshCurrent(generation, folder)) {
						this.schedulePendingRefresh();
					}
				}
			});
		}

		// 动态多节点步进器组件（置于标题与标注内容之间）
		this.renderStageStepper(card, entry, folder);

		// 预计回收位置徽章
		const expectedText = ForeshadowingParser.formatExpectedRecoveryText(entry.expectedRecovery);
		if (expectedText) {
			const expectedRow = card.createDiv({ cls: 'wn-foreshadowing-expected-row' });
			const expectedBadge = expectedRow.createSpan({ cls: 'wn-foreshadowing-expected-badge' });
			const iconEl = expectedBadge.createSpan({ cls: 'wn-foreshadowing-expected-icon' });
			setIcon(iconEl, 'target');
			const colon = getLocale() === 'en' ? ': ' : '：';
			expectedBadge.createSpan({
				text: `${t('foreshadowing.expected-recovery-short')}${colon}${expectedText}`
			});
		}

		// 引用内容（可能多条；无正文规划伏笔显示待埋设提示）
		if (entry.contents.length === 0) {
			card.createDiv({
				cls: 'wn-foreshadowing-planned-hint',
				text: t('foreshadowing.planned-no-source-hint')
			});
		} else {
			const quotesEl = card.createDiv({ cls: 'wn-foreshadowing-entry-quotes' });
			entry.contents.forEach(c => {
				const quoteEl = quotesEl.createDiv({ cls: 'wn-foreshadowing-entry-quote' });
				const target = c.source || entry.sourceFile;

				if (c.source || c.time) {
					const metaEl = quoteEl.createDiv({ cls: 'wn-foreshadowing-entry-quote-meta' });
					metaEl.createSpan({ cls: 'wn-card-source-tag', text: t('common.tag-source') });

					if (c.source) {
						const isBroken = Boolean(chapterRefIndex && !chapterRefIndex.resolve(target));
						const chapterLink = metaEl.createSpan({
							cls: isBroken ? 'wn-card-chapter-link wn-clickable-link is-broken' : 'wn-card-chapter-link wn-clickable-link',
							text: ` [[${ChapterSorter.extractWikilinkDisplay(c.source)}]]`
						});
						if (isBroken) {
							chapterLink.createSpan({
								cls: 'wn-broken-link-tag',
								text: t('timeline.chapter-link-broken-badge')
							});
							setTooltip(chapterLink, t('foreshadowing.chapter-link-broken'));
						} else {
							setTooltip(chapterLink, t('common.jump-to-reference'));
						}
						chapterLink.onclick = async (e) => {
							e.stopPropagation();
							const foreshadowingFile = this.getForeshadowingFile(folder);
							const sourcePath = foreshadowingFile?.path || (folder ? folder + '/foreshadowing.md' : '');
							const file = ChapterSorter.resolveChapterFile(this.app, this.plugin, folder, target, { sourcePath });
							if (this.isViewClosed) return;
							if (file) {
								await this.openFileWithSmartLocate(file, c.text);
							} else {
								showWarningNotice(t('common.file-not-found', { name: ChapterSorter.extractWikilinkDisplay(target) }));
							}
						};
					}

					if (c.time) {
						metaEl.createSpan({ cls: 'wn-card-source-time', text: ` - ${c.time}` });
					}
				}

				if (c.text) {
					const textEl = quoteEl.createDiv({ cls: 'wn-foreshadowing-entry-quote-text', text: c.text });
					setTooltip(textEl, t('common.jump-to-original'));
					textEl.onclick = async () => {
						const foreshadowingFile = this.getForeshadowingFile(folder);
						const sourcePath = foreshadowingFile?.path || (folder ? folder + '/foreshadowing.md' : '');
						const file = ChapterSorter.resolveChapterFile(this.app, this.plugin, folder, target, { sourcePath });
						if (this.isViewClosed) return;
						if (file) {
							await this.openFileWithSmartLocate(file, c.text);
						} else {
							showWarningNotice(t('common.file-not-found', { name: ChapterSorter.extractWikilinkDisplay(target) }));
						}
					};
				}
			});
		}

		// 回收轨迹与关联原文引用（样式与排版层级与上方“标注引用部分”保持完全一致）
		if (entry.recoveryLogs && entry.recoveryLogs.length > 0) {
			const recoveryLogsEl = card.createDiv({ cls: 'wn-foreshadowing-entry-quotes mod-recovery-logs' });
			entry.recoveryLogs.forEach(log => {
				const logItemEl = recoveryLogsEl.createDiv({ cls: `wn-foreshadowing-entry-quote mod-recovery mod-${log.stageType}` });

				// 元数据行 (样式与 foreshadowing-entry-quote-meta 一致)
				const metaEl = logItemEl.createDiv({ cls: 'wn-foreshadowing-entry-quote-meta' });

				const tag = log.stageType === 'stage' ? t('common.tag-stage-log') : t('common.tag-final-log');
				metaEl.createSpan({ cls: `wn-log-tag-label mod-${log.stageType}`, text: tag });

				const isLogBroken = Boolean(chapterRefIndex && !chapterRefIndex.resolve(log.file));
				const linkSpan = metaEl.createSpan({
					cls: isLogBroken ? 'wn-card-chapter-link wn-clickable-link is-broken' : 'wn-card-chapter-link wn-clickable-link',
					text: ` [[${ChapterSorter.extractWikilinkDisplay(log.file)}]]`
				});
				if (isLogBroken) {
					linkSpan.createSpan({
						cls: 'wn-broken-link-tag',
						text: t('timeline.chapter-link-broken-badge')
					});
					setTooltip(linkSpan, t('foreshadowing.chapter-link-broken'));
				}

				if (log.time) metaEl.createSpan({ cls: 'wn-log-time', text: ` · ${log.time}` });
				const noteColon = getLocale() === 'en' ? ': ' : '：';
				if (log.note) metaEl.createSpan({ cls: 'wn-log-note', text: `${noteColon}${log.note}` });

				linkSpan.onclick = async () => {
					await this.openRecoveryLocation(log.file, [log.quote, log.note, entry.description], folder);
				};

				// 正文引用行 (样式与 foreshadowing-entry-quote-text 一致)
				if (log.quote) {
					const textEl = logItemEl.createDiv({
						cls: `wn-foreshadowing-entry-quote-text mod-recovery-quote mod-${log.stageType}`,
						text: log.quote
					});
					setTooltip(textEl, t('common.jump-to-original'));
					textEl.onclick = async () => {
						await this.openRecoveryLocation(log.file, [log.quote, log.note, entry.description], folder);
					};
				}
			});
		}

		// 底部信息行
		const footer = card.createDiv({ cls: 'wn-foreshadowing-entry-footer' });

		// 标签
		if (entry.tags.length > 0) {
			const tagsEl = footer.createDiv({ cls: 'wn-foreshadowing-entry-tags' });
			entry.tags.forEach(tag => {
				tagsEl.createSpan({ text: `#${tag}`, cls: 'wn-foreshadowing-entry-tag' });
			});
		}

		// 操作按钮
		const actions = footer.createDiv({ cls: 'wn-foreshadowing-entry-actions' });

		// 编辑按钮（所有状态均可用）
		if (typeof this.plugin.foreshadowingManager?.updateForeshadowingEntry === 'function') {
			const editBtn = actions.createEl('button', {
				type: 'button',
				text: t('common.edit'),
				cls: 'wn-foreshadowing-action-btn wn-foreshadowing-edit-btn'
			});
			editBtn.onclick = () => {
				void this.openEditForeshadowingModal(entry, folder, generation);
			};
		}

		// 回收按钮 (待埋设、未回收 或 阶段回收中)
		if (
			entry.status === ForeshadowingStatus.Planned
			|| entry.status === ForeshadowingStatus.Pending
			|| entry.status === ForeshadowingStatus.PartiallyRecovered
		) {
			const recoverBtn = actions.createEl('button', { type: 'button', text: t('foreshadowing.action-recovery'), cls: 'wn-foreshadowing-action-btn wn-foreshadowing-recover-btn' });
			recoverBtn.onclick = () => {
				const actionFolder = folder;
				const foreshadowingFile = this.getForeshadowingFile(actionFolder);
				if (!foreshadowingFile) return;
				new ForeshadowingRecoveryModal(
					this.app,
					this.plugin,
					entry.description,
					actionFolder,
					(recoveryFileNames, isStage, note, quote) => {
						void executeForeshadowingRecovery({
							manager: this.plugin.foreshadowingManager,
							foreshadowingFile,
							description: entry.description,
							recoveryFileNames,
							isStage,
							note,
							quote,
							logTag: '[ForeshadowingView]',
							onSuccess: () => {
								if (!this.isRefreshCurrent(generation, actionFolder)) return;
								this.schedulePendingRefresh();
							}
						});
					}
				).open();
			};

			const deprecateBtn = actions.createEl('button', { type: 'button', text: t('common.deprecate'), cls: 'wn-foreshadowing-action-btn wn-foreshadowing-deprecate-btn' });
			deprecateBtn.onclick = () => {
				const actionFolder = folder;
				const foreshadowingFile = this.getForeshadowingFile(actionFolder);
				if (!foreshadowingFile) return;
				if (!this.plugin.foreshadowingManager) return;
				void (async () => {
					try {
						const success = await this.plugin.foreshadowingManager.markAsDeprecated(
							foreshadowingFile, entry.description
						);
						if (success) {
							showPluginNotice(t('common.deprecated-marked'));
							if (!this.isRefreshCurrent(generation, actionFolder)) return;
							this.schedulePendingRefresh();
						}
					} catch (err) {
						console.error('[ForeshadowingView] markAsDeprecated failed:', err);
					}
				})();
			};
		}

		// 恢复按钮（已废弃状态显示）
		if (entry.status === ForeshadowingStatus.Deprecated) {
			const restoreBtn = actions.createEl('button', { type: 'button', text: t('common.restore'), cls: 'wn-foreshadowing-action-btn wn-foreshadowing-restore-btn' });
			restoreBtn.onclick = async () => {
				const actionFolder = folder;
				const foreshadowingFile = this.getForeshadowingFile(actionFolder);
				if (!foreshadowingFile) return;
				if (!this.plugin.foreshadowingManager) return;
				const success = await this.plugin.foreshadowingManager.markAsPending(
					foreshadowingFile, entry.description
				);
				if (success) {
					showPluginNotice(t('common.restored-to-pending'));
					if (!this.isRefreshCurrent(generation, actionFolder)) return;
					this.schedulePendingRefresh();
				}
			};
		}
	}

	/**
	 * 渲染精简多节点推进器 (仅图标，悬浮 Tooltip 呈现完整详情)
	 */
	private renderStageStepper(container: HTMLElement, entry: ParsedForeshadowingEntry, folder: string) {
		const stepperEl = container.createDiv({ cls: 'wn-foreshadowing-stepper' });
		
		// 节点 1: 埋下伏笔 (源章节)
		const logs = entry.recoveryLogs || [];
		const hasLogs = logs.length > 0;
		const hasLegacyRecovered = entry.recoveryFiles && entry.recoveryFiles.length > 0;
		const isRecovered = entry.status === ForeshadowingStatus.Recovered;

		// 节点 1: 伏笔初始埋下节点 (首次标注)
		const sourceNode = stepperEl.createDiv({
			cls: `wn-foreshadowing-step-item is-source${!isRecovered && !hasLogs && !hasLegacyRecovered ? ' is-current' : ''}`
		});
		const sourceDot = sourceNode.createDiv({ cls: 'wn-foreshadowing-step-dot' });
		setIcon(sourceDot, 'bookmark');

		const firstContent = entry.contents[0];
		const firstSource = firstContent?.source || entry.sourceFile;
		const firstSourceName = firstSource ? ChapterSorter.extractWikilinkDisplay(firstSource) : '';
		const firstTime = firstContent?.time || entry.createdAt || '';

		if (firstSourceName) {
			setTooltip(sourceNode, `${t('modal.first-marked-at', { name: firstSourceName })}${firstTime ? ' · ' + firstTime : ''}`, { classes: ['wn-tooltip-left'] });
			sourceNode.onclick = async () => {
				const foreshadowingFile = this.getForeshadowingFile(folder);
				const sourcePath = foreshadowingFile?.path || (folder ? folder + '/foreshadowing.md' : '');
				const file = ChapterSorter.resolveChapterFile(this.app, this.plugin, folder, firstSource, { sourcePath });
				if (this.isViewClosed) return;
				if (file) await openFileAndFocus(this.app, getLeafForFileNavigation(this.app, file, { sourceLeaf: this.leaf }), file);
			};
		} else {
			sourceNode.addClass('is-planned');
			setTooltip(sourceNode, `${getForeshadowingStatusText('planned')}${firstTime ? ' · ' + firstTime : ''}`, { classes: ['wn-tooltip-left'] });
		}

		// 阶段/终结节点
		if (hasLogs) {
			logs.forEach((log, index) => {
				stepperEl.createDiv({ cls: `wn-foreshadowing-step-line ${log.stageType === 'final' ? 'is-final' : 'is-stage'}` });

				const isCurrent = !isRecovered && index === logs.length - 1 && log.stageType !== 'final';
				const node = stepperEl.createDiv({ cls: `wn-foreshadowing-step-item ${log.stageType === 'final' ? 'is-final' : 'is-stage'}${isCurrent ? ' is-current' : ''}` });
				const dot = node.createDiv({ cls: 'wn-foreshadowing-step-dot' });
				setIcon(dot, 'circle');

				const fileName = ChapterSorter.extractWikilinkDisplay(log.file);
				const tooltip = `${fileName}${log.time ? ' · ' + log.time : ''}${log.note ? '\n' + log.note : ''}`;
				setTooltip(node, tooltip, { classes: ['wn-tooltip-left'] });
				node.onclick = async () => {
					const foreshadowingFile = this.getForeshadowingFile(folder);
					const sourcePath = foreshadowingFile?.path || (folder ? folder + '/foreshadowing.md' : '');
					const file = ChapterSorter.resolveChapterFile(this.app, this.plugin, folder, log.file, { sourcePath });
					if (this.isViewClosed) return;
					if (file) await openFileAndFocus(this.app, getLeafForFileNavigation(this.app, file, { sourceLeaf: this.leaf }), file);
				};
			});
		} else if (entry.recoveryFiles && entry.recoveryFiles.length > 0) {
			entry.recoveryFiles.forEach((file, index) => {
				stepperEl.createDiv({ cls: 'wn-foreshadowing-step-line is-final' });
				const node = stepperEl.createDiv({ cls: 'wn-foreshadowing-step-item is-final' });
				const dot = node.createDiv({ cls: 'wn-foreshadowing-step-dot' });
				setIcon(dot, 'circle');
				const fileName = ChapterSorter.extractWikilinkDisplay(file);
				const time = entry.recoveredAts && entry.recoveredAts[index] ? entry.recoveredAts[index] : '';
				setTooltip(node, `${fileName}${time ? ' · ' + time : ''}`, { classes: ['wn-tooltip-left'] });
				node.onclick = async () => {
					const foreshadowingFile = this.getForeshadowingFile(folder);
					const sourcePath = foreshadowingFile?.path || (folder ? folder + '/foreshadowing.md' : '');
					const targetFile = ChapterSorter.resolveChapterFile(this.app, this.plugin, folder, file, { sourcePath });
					if (this.isViewClosed) return;
					if (targetFile) await openFileAndFocus(this.app, getLeafForFileNavigation(this.app, targetFile, { sourceLeaf: this.leaf }), targetFile);
				};
			});
		}

		// 末尾待完成节点（若未彻底回收）
		if (entry.status !== ForeshadowingStatus.Recovered) {
			stepperEl.createDiv({ cls: 'wn-foreshadowing-step-line is-pending-tail' });
			const tailNode = stepperEl.createDiv({ cls: 'wn-foreshadowing-step-item is-pending-tail' });
			const tailDot = tailNode.createDiv({ cls: 'wn-foreshadowing-step-dot' });
			setIcon(tailDot, 'circle');
			setTooltip(tailNode, t('common.mark-final-recovered'));
		}
	}

	private async openCreateForeshadowingModal(folder: string): Promise<void> {
		const fm = this.plugin.foreshadowingManager;
		if (!fm?.addPlannedForeshadowing) return;
		const generation = this.refreshGeneration;
		let extraTags: string[] = [];
		try {
			if (fm.getExistingTagsByFolder) {
				extraTags = await fm.getExistingTagsByFolder(folder);
			}
		} catch {
			// Graceful fallback
		}
		if (!this.isRefreshCurrent(generation, folder)) return;

		new ForeshadowingEditModal({
			app: this.app,
			plugin: this.plugin,
			folderPath: folder,
			mode: 'create',
			extraTags,
			onSubmit: async (data) => {
				const res = await fm.addPlannedForeshadowing!(folder, {
					description: data.description,
					tags: data.tags,
					expectedRecovery: data.expectedRecovery
				});
				if (!res.created) {
					showWarningNotice(t('notice.foreshadowing-duplicate'));
					return false;
				}
				showPluginNotice(t('notice.foreshadowing-added'));
				if (this.isRefreshCurrent(generation, folder)) {
					this.schedulePendingRefresh();
				}
				return true;
			}
		}).open();
	}

	private async openEditForeshadowingModal(
		entry: ParsedForeshadowingEntry,
		folder: string,
		generation: number
	): Promise<void> {
		const fm = this.plugin.foreshadowingManager;
		const foreshadowingFile = this.getForeshadowingFile(folder);
		if (!fm?.updateForeshadowingEntry || !foreshadowingFile) return;

		let extraTags: string[] = [];
		try {
			if (fm.getExistingTagsByFolder) {
				extraTags = await fm.getExistingTagsByFolder(folder);
			}
		} catch {
			// Graceful fallback
		}
		if (!this.isRefreshCurrent(generation, folder)) return;

		new ForeshadowingEditModal({
			app: this.app,
			plugin: this.plugin,
			folderPath: folder,
			mode: 'edit',
			entry,
			extraTags,
			onSubmit: async (data) => {
				const res = await fm.updateForeshadowingEntry!(foreshadowingFile, entry.description, {
					description: data.description,
					tags: data.tags,
					status: data.status,
					expectedRecovery: data.expectedRecovery,
					contents: data.contents,
					recoveryLogs: data.recoveryLogs
				});
				if (res.conflict) {
					showWarningNotice(t('notice.foreshadowing-duplicate'));
					return false;
				}
				if (res.success) {
					showPluginNotice(t('notice.foreshadowing-updated'));
					if (this.isRefreshCurrent(generation, folder)) {
						this.schedulePendingRefresh();
					}
					return true;
				}
				return false;
			}
		}).open();
	}

	private getForeshadowingFile(folder?: string): TFile | null {
		if (!this.plugin.foreshadowingManager) return null;
		return this.plugin.foreshadowingManager.getForeshadowingFileByFolder(folder ?? this.currentFolder);
	}

	private async loadEntries(folder?: string): Promise<ParsedForeshadowingEntry[] | null> {
		const file = this.getForeshadowingFile(folder);
		if (!file || !this.plugin.foreshadowingManager) return null;

		const content = await this.app.vault.read(file);
		this.plugin.foreshadowingManager.ensureNormalizedTagFormat?.(file, content);
		// 使用 Manager 的统一解析逻辑
		return this.plugin.foreshadowingManager.parseEntries(content);
	}

	/**
	 * 使用智能文本匹配进行精准跳转
	 */
	private async openFileWithSmartLocate(file: TFile, searchText: string) {
		await smartLocateAndHighlight(this.app, file, [searchText], { sourceLeaf: this.leaf });
	}

	private async openRecoveryLocation(chapterName: string, searchTexts: (string | undefined)[], folder?: string) {
		const targetFolder = folder ?? this.currentFolder;
		const foreshadowingFile = this.getForeshadowingFile(targetFolder);
		const sourcePath = foreshadowingFile?.path || (targetFolder ? targetFolder + '/foreshadowing.md' : '');
		const file = ChapterSorter.resolveChapterFile(this.app, this.plugin, targetFolder, chapterName, { sourcePath });
		if (this.isViewClosed) return;
		if (!file) {
			showWarningNotice(t('common.file-not-found', { name: ChapterSorter.extractWikilinkDisplay(chapterName) }));
			return;
		}

		await smartLocateAndHighlight(this.app, file, searchTexts, { sourceLeaf: this.leaf });
	}
}
