import { showPluginNotice } from '../../services/PluginNoticeService';
import type { App, TFile } from 'obsidian';
import { MarkdownRenderChild, setIcon, setTooltip } from 'obsidian';
import type { TaskEntry } from '../../types/task';
import type { NovelFolderInfo } from '../../types/homepage';
import type { AccurateCountSettings, DailyStat } from '../../types/settings';
import type { HistoryDataManager } from '../../services/HistoryDataManager';
import type { StatisticsManager } from '../../services/StatisticsManager';
import type { TaskManager } from '../../services/TaskManager';
import type { CacheManager } from '../../services/CacheManager';
import type { HomepageManager } from '../../services/HomepageManager';
import { getTaskStatusText, getNovelStatusText, getNovelInfoLabel } from '../../i18n/data-keys';
import { t } from '../../i18n';
import { NewNovelModal } from '../NewNovelModal';
import { ImportNovelModal, type ImportNovelModalPlugin } from '../ImportNovelModal';
import type { WorkbenchView } from '../WorkbenchView';
import { revealAndFocusLeaf } from '../../utils/leaf';
import { getHeatClass } from '../HistoryModal';
import { bindDailyStatsTrigger } from '../DailyStatsModal';

export type HomepageRendererSettings = Pick<
	AccurateCountSettings,
	'homepageWelcome' | 'heatmapStartDate' | 'heatmapEndDate' | 'chapterNamingRules' | 'workspaceFolders' | 'novelInfo'
>;

export type HomepageRendererHomepageManager = Pick<
	HomepageManager,
	'createNewNovel' | 'refreshHomepageViews' | 'getNovelFolders' | 'getNovelMetadata' | 'createNovelInfoFile' | 'getAllSeries'
>;

export type HomepageRendererHistoryManager = Pick<
	HistoryDataManager,
	'getHistory'
>;

export type HomepageRendererStatisticsManager = Pick<
	StatisticsManager,
	| 'calcStreak'
	| 'calcFocusRate'
	| 'calcActiveHours'
	| 'calcDailyAverage'
	| 'calcWritingSpeed'
	| 'calcTaskCompletion'
	| 'calcNovelCompletionRate'
	| 'getDailyStats'
>;

export type HomepageRendererTaskManager = Pick<
	TaskManager,
	'checkAndCloseExpired' | 'activatePendingTasks' | 'loadEntries' | 'calcProgress' | 'reconcileTasks'
>;

export type HomepageRendererCacheManager = Pick<
	CacheManager,
	'isEligibleForTotalWordCount' | 'getFileCache' | 'updateFileCache'
>;

export interface HomepageRendererPlugin
	extends Omit<ImportNovelModalPlugin, 'settings' | 'homepageManager'> {
	settings: HomepageRendererSettings;
	homepageManager?: HomepageRendererHomepageManager | null;
	historyManager: HomepageRendererHistoryManager;
	statisticsManager: HomepageRendererStatisticsManager;
	taskManager: HomepageRendererTaskManager;
	cacheManager: HomepageRendererCacheManager;
	calculateAccurateWords(content: string): number;
	getTrackedMarkdownFiles(): TFile[];
}

const previewPaddingGuards = new WeakMap<HTMLElement, { users: number; restore: () => void }>();

function suppressPreviewBottomPadding(sizer: HTMLElement, observerType: typeof MutationObserver): () => void {
	let guard = previewPaddingGuards.get(sizer);
	if (!guard) {
		let nativePadding = '';
		const clearPadding = () => {
			const { paddingBottom } = sizer.style;
			if (!paddingBottom) return;
			// Obsidian rewrites this inline padding when the reading view resizes.
			nativePadding = paddingBottom;
			sizer.setCssStyles({ paddingBottom: '' });
		};
		const observer = new observerType(clearPadding);
		clearPadding();
		observer.observe(sizer, { attributes: true, attributeFilter: ['style'] });
		guard = {
			users: 0,
			restore: () => {
				observer.disconnect();
				if (nativePadding && !sizer.style.paddingBottom) sizer.setCssStyles({ paddingBottom: nativePadding });
			}
		};
		previewPaddingGuards.set(sizer, guard);
	}
	guard.users++;
	return () => {
		if (--guard.users !== 0) return;
		previewPaddingGuards.delete(sizer);
		guard.restore();
	};
}

export class HomepageRenderChild extends MarkdownRenderChild {
	private observer: ResizeObserver | null = null;
	private restorePreviewPadding: (() => void) | null = null;
	private generation = 0;
	private disposed = false;
	private leafContent: Element | null = null;

	constructor(containerEl: HTMLElement, private renderer: HomepageRenderer, private onDispose: () => void) {
		super(containerEl);
	}

	onload(): void {
		if (this.disposed) return;
		this.containerEl.classList.add('webnovel-homepage-root');
		this.leafContent = this.containerEl.closest('.workspace-leaf-content');
		this.leafContent?.classList.add('is-webnovel-homepage');
	}

	onunload(): void {
		this.dispose();
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.observer?.disconnect();
		this.observer = null;
		this.restorePreviewPadding?.();
		this.restorePreviewPadding = null;
		this.containerEl.classList.remove('webnovel-homepage-root');
		if (this.leafContent && !this.leafContent.querySelector('.webnovel-homepage-root')) {
			this.leafContent.classList.remove('is-webnovel-homepage');
		}
		this.leafContent = null;
		this.onDispose();
	}

	async render(): Promise<void> {
		if (this.disposed) return;
		const generation = ++this.generation;
		const isCurrent = () => !this.disposed && this.generation === generation;
		this.observer?.disconnect();
		this.observer = null;
		const updateLayout = await this.renderer.renderHomepage(this.containerEl, isCurrent);
		if (!updateLayout || !isCurrent() || !this.containerEl.isConnected) return;
		const win = this.containerEl.ownerDocument.defaultView;
		if (!win) return;
		if (!this.restorePreviewPadding && !this.containerEl.closest('.markdown-embed')) {
			const sizer = this.containerEl.closest<HTMLElement>('.markdown-preview-sizer');
			if (sizer?.matches('.markdown-reading-view > .markdown-preview-view > .markdown-preview-sizer')) {
				this.restorePreviewPadding = suppressPreviewBottomPadding(sizer, win.MutationObserver);
			}
		}
		this.observer = new win.ResizeObserver(() => {
			if (isCurrent()) updateLayout();
		});
		this.observer.observe(this.containerEl);
	}
}

export class HomepageRenderer {
	private app: App;
	private plugin: HomepageRendererPlugin;

	constructor(app: App, plugin: HomepageRendererPlugin) {
		this.app = app;
		this.plugin = plugin;
	}

	/**
	 * 安全创建「标签 + 值」字段元素（替代 innerHTML，消除 XSS 风险）
	 */
	private createFieldEl(parent: HTMLElement, label: string, value: string): HTMLElement {
		const field = parent.createDiv({ cls: 'wn-homepage-completed-field' });
		field.createSpan({ cls: 'wn-homepage-field-label', text: label });
		field.createSpan({ cls: 'wn-homepage-field-value', text: value });
		return field;
	}

	// 主页整体网格布局：顶部(欢迎+连载中) + 左列(其他作品) + 右列(数据)
	async renderHomepage(container: HTMLElement, isCurrent = () => true): Promise<(() => void) | undefined> {
		container.empty();

		const grid = container.createDiv({ cls: 'wn-homepage-grid-container' });

		// 顶部行：欢迎语 + 今日字数 + 新增作品 + 连载中
		const topRow = grid.createDiv({ cls: 'wn-homepage-grid-top' });
		const welcomeCell = topRow.createDiv({ cls: 'wn-homepage-grid-cell' });
		try {
			await this.renderWelcome(welcomeCell, isCurrent);
		} catch (e) {
			console.error('[WebNovel] Error rendering welcome cell:', e);
		}

		if (!isCurrent()) return;
		const novelsPromise = this.getAllNovelsWithMetadata();
		const ongoingCell = topRow.createDiv({ cls: 'wn-homepage-grid-cell' });
		try {
			await this.renderOngoing(ongoingCell, novelsPromise);
		} catch (e) {
			console.error('[WebNovel] Error rendering ongoing cell:', e);
		}

		// 底部左列：其他作品区块（直接挂载为网格单元，双列模式下与右侧数据区块逐行对齐）
		if (!isCurrent()) return;
		const draftingCell = grid.createDiv({ cls: 'wn-homepage-grid-cell wn-homepage-cell-drafting' });
		try {
			await this.renderDrafting(draftingCell, novelsPromise);
		} catch (e) {
			console.error('[WebNovel] Error rendering drafting cell:', e);
		}

		if (!isCurrent()) return;
		const pausedCell = grid.createDiv({ cls: 'wn-homepage-grid-cell wn-homepage-cell-paused' });
		try {
			await this.renderPaused(pausedCell, novelsPromise);
		} catch (e) {
			console.error('[WebNovel] Error rendering paused cell:', e);
		}

		if (!isCurrent()) return;
		const completedCell = grid.createDiv({ cls: 'wn-homepage-grid-cell wn-homepage-cell-completed' });
		try {
			await this.renderCompleted(completedCell, novelsPromise);
		} catch (e) {
			console.error('[WebNovel] Error rendering completed cell:', e);
		}

		// 底部右列：数据区块
		if (!isCurrent()) return;
		const statsCell = grid.createDiv({ cls: 'wn-homepage-grid-cell wn-homepage-cell-stats' });
		try {
			await this.renderStatsSummary(statsCell, novelsPromise);
		} catch (e) {
			console.error('[WebNovel] Error rendering stats summary:', e);
		}

		if (!isCurrent()) return;
		const heatmapCell = grid.createDiv({ cls: 'wn-homepage-grid-cell wn-homepage-cell-heatmap' });

		const chartCell = grid.createDiv({ cls: 'wn-homepage-grid-cell wn-homepage-cell-chart' });
		try {
			this.renderBarChart(chartCell);
		} catch (e) {
			console.error('[WebNovel] Error rendering bar chart:', e);
		}

		if (!isCurrent()) return;
		let lastMaxWeeks: number | undefined | null = null;
		const updateLayout = () => {
			const width = container.clientWidth;
			const isSingleCol = width < 800;
			grid.classList.toggle('wn-homepage-single-column', isSingleCol);
			let nextMaxWeeks: number | undefined;
			if (!isSingleCol) {
				const colInnerWidth = Math.max(240, (width - 40) / 2);
				const targetWeeks = Math.max(24, Math.min(52, Math.round(colInnerWidth / 17.5)));
				nextMaxWeeks = targetWeeks >= 52 ? undefined : targetWeeks;
			} else if (width > 0) {
				const targetWeeks = Math.max(26, Math.min(52, Math.round(width / 11.5)));
				nextMaxWeeks = targetWeeks >= 52 ? undefined : targetWeeks;
			}
			if (nextMaxWeeks !== lastMaxWeeks) {
				lastMaxWeeks = nextMaxWeeks;
				try {
					this.renderHeatmap(heatmapCell, { maxWeeks: nextMaxWeeks });
				} catch (e) {
					console.error('[WebNovel] Error rendering heatmap:', e);
				}
			}
		};
		updateLayout();
		return updateLayout;
	}

	// 欢迎语 + 今日进度 + 新增作品按钮
	private openNewNovelModal(): void {
		void (async () => {
			let existingSeries: string[] = [];
			try {
				if (this.plugin.homepageManager?.getAllSeries) {
					existingSeries = await this.plugin.homepageManager.getAllSeries();
				}
			} catch (error) {
				console.error('[HomepageRenderer] 加载已有系列失败:', error);
			}
			new NewNovelModal(this.app, (result) => {
				void (async () => {
					try {
						const { folderPath } = await this.plugin.homepageManager!.createNewNovel(result.name, result.meta);
						showPluginNotice(t('notice.novel-created', { name: result.name }));
						void this.plugin.homepageManager!.refreshHomepageViews();

						// Open Workbench
						const viewType = 'webnovel-workbench';
						const { workspace } = this.app;
						const leaves = workspace.getLeavesOfType(viewType);
						let leaf = leaves.length > 0 ? leaves[0] : null;
						if (!leaf) {
							leaf = workspace.getLeaf(false);
							await leaf.setViewState({ type: viewType, active: true });
						}
						if (leaf && leaf.view && leaf.view.getViewType() === viewType) {
							(leaf.view as WorkbenchView).setBookPath(folderPath);
						}
						if (leaf) {
							await revealAndFocusLeaf(this.app, leaf);
						}
					} catch (e) { console.error(e); }
				})();
			}, existingSeries).open();
		})();
	}

	// 欢迎语 + 今日进度 + 新增作品按钮
	async renderWelcome(container: HTMLElement, isCurrent = () => true): Promise<void> {
		container.empty();

		const section = container.createDiv({ cls: 'wn-homepage-welcome-section' });

		// 欢迎语 + 桌面/平板端新增按钮
		const headerRow = section.createDiv({ cls: 'wn-homepage-welcome-header' });
		const title = headerRow.createDiv({ cls: 'wn-homepage-welcome-title' });

		if (this.plugin.settings.homepageWelcome) {
			title.textContent = this.plugin.settings.homepageWelcome;
		} else {
			const hour = window.moment().hour();
			let welcomeText = '';
			let iconName = '';
			if (hour < 6) { welcomeText = t('homepage.welcome-night'); iconName = 'moon'; }
			else if (hour < 9) { welcomeText = t('homepage.welcome-morning'); iconName = 'sun'; }
			else if (hour < 12) { welcomeText = t('homepage.welcome-forenoon'); iconName = 'coffee'; }
			else if (hour < 14) { welcomeText = t('homepage.welcome-noon'); iconName = 'utensils'; }
			else if (hour < 18) { welcomeText = t('homepage.welcome-afternoon'); iconName = 'rocket'; }
			else if (hour < 22) { welcomeText = t('homepage.welcome-evening'); iconName = 'moon-star'; }
			else { welcomeText = t('homepage.welcome-night'); iconName = 'moon'; }

			const iconEl = title.createSpan({ cls: 'wn-homepage-welcome-icon' });
			setIcon(iconEl, iconName);
			title.createSpan({ text: welcomeText });
		}

		const desktopActionsGroup = headerRow.createDiv({ cls: 'wn-homepage-desktop-actions' });

		const desktopAddBtn = desktopActionsGroup.createDiv({ cls: 'wn-homepage-add-novel-btn wn-desktop-add-btn' });
		desktopAddBtn.textContent = t('homepage.add-novel');
		desktopAddBtn.onclick = () => this.openNewNovelModal();

		const desktopImportBtn = desktopActionsGroup.createDiv({ cls: 'wn-homepage-add-novel-btn wn-desktop-add-btn' });
		desktopImportBtn.textContent = t('import-novel.title');
		desktopImportBtn.onclick = () => { new ImportNovelModal(this.app, this.plugin).open(); };

		// 今日进度与手机端新增按钮
		const history = this.plugin.historyManager.getHistory();
		const today = window.moment().format('YYYY-MM-DD');
		const todayWords = history[today]?.addedWords || 0;

		const progressRow = section.createDiv({ cls: 'wn-homepage-progress-row' });

		// 总字数：从缓存中仅统计当前工作区跟踪的有效 Markdown 文件实际字数
		let totalWords = 0;
		const trackedFiles = this.plugin.getTrackedMarkdownFiles()
			.filter(file => this.plugin.cacheManager.isEligibleForTotalWordCount(file));
		for (const file of trackedFiles) {
			let cached = this.plugin.cacheManager.getFileCache(file.path);
			if (cached === null) {
				try {
					const content = await this.app.vault.cachedRead(file);
					if (!isCurrent()) return;
					cached = this.plugin.calculateAccurateWords(content);
					this.plugin.cacheManager.updateFileCache(file, cached, this.app.vault);
				} catch {
					cached = 0;
				}
			}
			totalWords += cached;
		}
		const totalGroup = progressRow.createDiv({ cls: 'wn-homepage-progress-item' });
		totalGroup.createDiv({ cls: 'wn-homepage-progress-label', text: t('homepage.total-words') });
		totalGroup.createDiv({ cls: 'wn-homepage-progress-value', text: totalWords.toLocaleString() });

		progressRow.createDiv({ cls: 'wn-homepage-progress-separator' });

		const todayGroup = progressRow.createDiv({ cls: 'wn-homepage-progress-item' });
		todayGroup.createDiv({ cls: 'wn-homepage-progress-label', text: t('homepage.today-added') });
		todayGroup.createDiv({ cls: 'wn-homepage-progress-value', text: todayWords.toLocaleString() });

		const phoneActionsGroup = progressRow.createDiv({ cls: 'wn-homepage-phone-actions' });

		const phoneAddBtn = phoneActionsGroup.createDiv({ cls: 'wn-homepage-add-novel-btn wn-phone-add-btn' });
		phoneAddBtn.textContent = t('homepage.add-novel');
		phoneAddBtn.onclick = () => this.openNewNovelModal();

		const phoneImportBtn = phoneActionsGroup.createDiv({ cls: 'wn-homepage-add-novel-btn wn-phone-add-btn' });
		phoneImportBtn.textContent = t('import-novel.title');
		phoneImportBtn.onclick = () => { new ImportNovelModal(this.app, this.plugin).open(); };
	}

	private bindNovelCardNavigation(card: HTMLElement, folderPath: string, displayName: string): void {
		card.setAttribute('role', 'button');
		card.setAttribute('tabindex', '0');
		card.setAttribute('aria-label', displayName);
		card.onclick = () => void this.navigateToNovel(folderPath);
		card.onkeydown = (e: KeyboardEvent) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				void this.navigateToNovel(folderPath);
			}
		};
	}

	private bindHorizontalWheelScroll(grid: HTMLElement): void {
		grid.addEventListener('wheel', (e: WheelEvent) => {
			if (grid.scrollWidth <= grid.clientWidth) return;
			if (e.deltaX === 0 && e.deltaY === 0) return;
			e.preventDefault();
			e.stopPropagation();
			const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
			grid.scrollLeft += delta;
		}, { passive: false });
	}

	// 连载中作品列表（含任务信息）
	async renderOngoing(container: HTMLElement, novelsPromise?: Promise<NovelFolderInfo[]>): Promise<void> {
		const allNovels = await (novelsPromise ?? this.getAllNovelsWithMetadata());
		const ongoing = allNovels.filter(n => n.metadata?.status === 'ongoing');
		container.empty();
		container.createDiv({ cls: 'wn-homepage-section-label', text: getNovelStatusText('ongoing') });

		if (ongoing.length === 0) {
			container.createDiv({ cls: 'wn-stats-empty-msg', text: t('homepage.no-ongoing') });
			return;
		}

		const section = container.createDiv({ cls: 'wn-homepage-ongoing-section' });

		for (const novel of ongoing) {
			const displayName = novel.metadata?.name || novel.folderName;

			const item = section.createDiv({ cls: 'wn-homepage-ongoing-item' });
			this.bindNovelCardNavigation(item, novel.folderPath, displayName);

			// 名称 + 字数
			const header = item.createDiv({ cls: 'wn-homepage-ongoing-header' });
			const nameWrapper = header.createDiv({ cls: 'wn-homepage-ongoing-title-wrapper' });
			const nameEl = nameWrapper.createDiv({ cls: 'wn-homepage-ongoing-name' });
			nameEl.textContent = displayName;
			if (novel.metadata?.series?.trim()) {
				nameWrapper.createSpan({
					text: novel.metadata.series.trim(),
					cls: 'wn-badge wn-homepage-series-badge'
				});
			}
			const countEl = header.createDiv({ cls: 'wn-homepage-ongoing-count' });
			countEl.textContent = novel.wordCount.toLocaleString() + ' ' + t('common.word-char');

			// 任务信息（最近一条）
			const taskInfo = await this.getLatestTask(novel.folderPath);
			if (taskInfo) {
				const rankContainer = item.createDiv({ cls: 'wn-homepage-ongoing-task' });

				const isEventTask = taskInfo.entry.taskType === 'event';
				const progress = taskInfo.progress;
				const target = taskInfo.wordTarget;
				const statusText = taskInfo.statusText;
				const daysLeft = taskInfo.daysLeft;

				const topRow = rankContainer.createDiv({ cls: 'wn-homepage-task-row' });
				const leftWrapper = topRow.createDiv({ cls: 'wn-homepage-task-left-wrapper' });
				leftWrapper.createSpan({ cls: 'wn-homepage-task-title-inline', text: t('homepage.current-task') });
				const periodText = t('common.period-prefix', { period: taskInfo.period }) + ' ' + taskInfo.position;
				leftWrapper.createSpan({ cls: 'wn-homepage-task-period', text: periodText });
				
				if (isEventTask) {
					topRow.createSpan({ cls: 'wn-homepage-task-progress', text: '(' + statusText + ')' });
				} else {
					topRow.createSpan({ cls: 'wn-homepage-task-progress', text: progress.toLocaleString() + ' / ' + target.toLocaleString() + ' ' + t('common.word-char') + ' (' + statusText + ')' });

					// 动态进度条作为分割线
					const progressPercent = target > 0 ? Math.min(100, Math.max(0, (progress / target) * 100)) : 0;
					const progressBg = rankContainer.createDiv({ cls: 'wn-homepage-ongoing-progress-bar-bg' });
					const progressFill = progressBg.createDiv({ cls: 'wn-homepage-ongoing-progress-bar-fill' });
					progressFill.style.setProperty('--wn-progress-width', `${progressPercent}%`);
					// 进度条颜色区分状态
					if (progressPercent >= 100) progressFill.addClass('is-done');
				}

				if (daysLeft > 0 && taskInfo.entry.status === 'active') {
					const bottomRow = rankContainer.createDiv({ cls: 'wn-homepage-task-row wn-homepage-task-sub' });
					bottomRow.createSpan({ cls: 'wn-homepage-task-days', text: t('homepage.days-remaining', { days: daysLeft }) });
					if (!isEventTask) {
						const remaining = target - progress;
						if (remaining > 0) {
							const dailyNeeded = Math.round(remaining / daysLeft);
							bottomRow.createSpan({ cls: 'wn-homepage-task-daily', text: t('homepage.daily-needed', { words: dailyNeeded.toLocaleString() }) });
						} else {
							bottomRow.createSpan({ cls: 'wn-homepage-task-daily', text: t('homepage.goal-reached') });
						}
					}
				}
			}
		}
	}

	// 已完结作品卡片
	async renderCompleted(container: HTMLElement, novelsPromise?: Promise<NovelFolderInfo[]>): Promise<void> {
		const allNovels = await (novelsPromise ?? this.getAllNovelsWithMetadata());
		const completed = allNovels.filter(n => n.metadata?.status === 'completed');
		container.empty();
		container.createDiv({ cls: 'wn-homepage-section-label', text: getNovelStatusText('completed') });

		if (completed.length === 0) {
			container.createDiv({ cls: 'wn-stats-empty-msg', text: t('homepage.no-completed') });
			return;
		}

		const grid = container.createDiv({ cls: 'wn-homepage-completed-grid' });
		this.bindHorizontalWheelScroll(grid);

		for (const novel of completed) {
			const displayName = novel.metadata?.name || novel.folderName;
			const card = grid.createDiv({ cls: 'wn-homepage-completed-card' });
			this.bindNovelCardNavigation(card, novel.folderPath, displayName);

			const heading = card.createDiv({ cls: 'wn-homepage-card-heading' });
			const nameEl = heading.createDiv({ cls: 'wn-homepage-completed-name' });
			nameEl.textContent = displayName;
			heading.createSpan({ cls: 'wn-badge wn-homepage-series-badge', text: novel.metadata?.series?.trim() || t('homepage.no-series') });

			this.createFieldEl(card, t('homepage.field-total-words'), novel.wordCount.toLocaleString());
			this.createFieldEl(card, getNovelInfoLabel('genre'), novel.metadata?.genre || '--');

			if (novel.metadata?.synopsis) {
				card.createDiv({ cls: 'wn-homepage-completed-synopsis', text: novel.metadata.synopsis });
			}
		}
	}

	// 存稿中作品卡片
	async renderDrafting(container: HTMLElement, novelsPromise?: Promise<NovelFolderInfo[]>): Promise<void> {
		const allNovels = await (novelsPromise ?? this.getAllNovelsWithMetadata());
		const drafting = allNovels.filter(n => n.metadata?.status === 'stockpiling');
		container.empty();
		container.createDiv({ cls: 'wn-homepage-section-label', text: getNovelStatusText('stockpiling') });

		if (drafting.length === 0) {
			container.createDiv({ cls: 'wn-stats-empty-msg', text: t('homepage.no-drafting') });
			return;
		}

		const grid = container.createDiv({ cls: 'wn-homepage-completed-grid wn-homepage-drafting-grid' });
		this.bindHorizontalWheelScroll(grid);

		for (const novel of drafting) {
			const displayName = novel.metadata?.name || novel.folderName;
			const card = grid.createDiv({ cls: 'wn-homepage-completed-card wn-homepage-drafting-card' });
			this.bindNovelCardNavigation(card, novel.folderPath, displayName);

			const heading = card.createDiv({ cls: 'wn-homepage-card-heading' });
			const nameEl = heading.createDiv({ cls: 'wn-homepage-completed-name' });
			nameEl.textContent = displayName;
			heading.createSpan({ cls: 'wn-badge wn-homepage-series-badge', text: novel.metadata?.series?.trim() || t('homepage.no-series') });

			this.createFieldEl(card, t('homepage.field-total-words'), novel.wordCount.toLocaleString());
			this.createFieldEl(card, getNovelInfoLabel('genre'), novel.metadata?.genre || '--');

			if (novel.metadata?.synopsis) {
				card.createDiv({ cls: 'wn-homepage-completed-synopsis', text: novel.metadata.synopsis });
			}
		}
	}

	// 已暂停作品卡片
	async renderPaused(container: HTMLElement, novelsPromise?: Promise<NovelFolderInfo[]>): Promise<void> {
		const allNovels = await (novelsPromise ?? this.getAllNovelsWithMetadata());
		const paused = allNovels.filter(n => n.metadata?.status === 'paused');
		container.empty();
		container.createDiv({ cls: 'wn-homepage-section-label', text: getNovelStatusText('paused') });

		if (paused.length === 0) {
			container.createDiv({ cls: 'wn-stats-empty-msg', text: t('homepage.no-paused') });
			return;
		}

		const grid = container.createDiv({ cls: 'wn-homepage-completed-grid wn-homepage-paused-grid' });
		this.bindHorizontalWheelScroll(grid);

		for (const novel of paused) {
			const displayName = novel.metadata?.name || novel.folderName;
			const card = grid.createDiv({ cls: 'wn-homepage-completed-card wn-homepage-paused-card' });
			this.bindNovelCardNavigation(card, novel.folderPath, displayName);

			const heading = card.createDiv({ cls: 'wn-homepage-card-heading' });
			const nameEl = heading.createDiv({ cls: 'wn-homepage-completed-name' });
			nameEl.textContent = displayName;
			heading.createSpan({ cls: 'wn-badge wn-homepage-series-badge', text: novel.metadata?.series?.trim() || t('homepage.no-series') });

			this.createFieldEl(card, t('homepage.field-total-words'), novel.wordCount.toLocaleString());
			this.createFieldEl(card, getNovelInfoLabel('genre'), novel.metadata?.genre || '--');

			if (novel.metadata?.synopsis) {
				card.createDiv({ cls: 'wn-homepage-completed-synopsis', text: novel.metadata.synopsis });
			}
		}
	}

	// 效率总览 — 复用 HistoryModal 的 stats-efficiency-card
	async renderStatsSummary(container: HTMLElement, novelsPromise?: Promise<NovelFolderInfo[]>): Promise<void> {
		const history: Record<string, DailyStat> = this.plugin.historyManager ? this.plugin.historyManager.getHistory() : {};
		container.empty();
		container.createDiv({ cls: 'wn-homepage-section-label', text: t('homepage.efficiency-overview') });

		const rangeStart = this.plugin.settings.heatmapStartDate || window.moment().clone().startOf('year').format('YYYY-MM-DD');
		const rangeEnd = this.plugin.settings.heatmapEndDate || window.moment().format('YYYY-MM-DD');

		let streak = 0, focusRate = 0, activeHours = '--', dailyAvg = 0, totalWords = 0, speed = 0;
		try {
			streak = this.plugin.statisticsManager.calcStreak(history);
			focusRate = this.plugin.statisticsManager.calcFocusRate(history, rangeStart, rangeEnd);
			activeHours = this.plugin.statisticsManager.calcActiveHours(history, rangeStart, rangeEnd) || '--';
			dailyAvg = this.plugin.statisticsManager.calcDailyAverage(history, rangeStart, rangeEnd);
			totalWords = Object.values(history).reduce((sum, s) => sum + (s?.addedWords || 0), 0);
			speed = this.plugin.statisticsManager.calcWritingSpeed(history, rangeStart, rangeEnd);
		} catch (e) {
			console.error('[WebNovel] Error calculating stats metrics:', e);
		}

		let allNovels: NovelFolderInfo[] = [];
		let taskComp = { completed: 0, total: 0 };
		let novelRate = 0;

		try {
			allNovels = await (novelsPromise ?? this.getAllNovelsWithMetadata());
			if (this.plugin.taskManager) {
				taskComp = await this.plugin.statisticsManager.calcTaskCompletion(allNovels);
			}
			novelRate = this.plugin.statisticsManager.calcNovelCompletionRate(allNovels);
		} catch (e) {
			console.error('[WebNovel] Error calculating novel completion rates:', e);
		}

		const row = container.createDiv({ cls: 'wn-stats-efficiency-row' });
		const metrics = [
			{ label: t('common.consecutive-creation'), value: t('common.consecutive-days', { count: streak }) },
			{ label: t('common.active-period'), value: activeHours },
			{ label: t('common.focus-efficiency'), value: `${focusRate}%` },
			{ label: t('common.writing-speed'), value: speed > 0 ? speed.toLocaleString() : '--' },
			{ label: t('common.daily-word-average'), value: dailyAvg.toLocaleString() },
			{ label: t('common.accumulated-words'), value: totalWords.toLocaleString() },
			{ label: t('common.task-completion'), value: taskComp.total > 0 ? `${taskComp.completed}/${taskComp.total}` : '--' },
			{ label: t('common.novel-completion'), value: allNovels.length > 0 ? `${novelRate}%` : '--' },
		];

		for (const m of metrics) {
			const card = row.createDiv({ cls: 'wn-stats-efficiency-card' });
			card.createDiv({ cls: 'wn-stats-efficiency-label', text: m.label });
			card.createDiv({ cls: 'wn-stats-efficiency-value', text: m.value });
		}
	}

	// 热力图 — 与写作数据追踪面板时间同步（双列模式按可用宽度动态裁剪周数以保持方格清晰且与左侧卡片等高）
	renderHeatmap(container: HTMLElement, options?: { maxWeeks?: number }): void {
		const history: Record<string, DailyStat> = this.plugin.historyManager ? this.plugin.historyManager.getHistory() : {};
		container.empty();

		const now = window.moment();
		const rangeStart = this.plugin.settings.heatmapStartDate
			? window.moment(this.plugin.settings.heatmapStartDate)
			: now.clone().startOf('year');
		const rangeEnd = this.plugin.settings.heatmapEndDate
			? window.moment(this.plugin.settings.heatmapEndDate)
			: now.clone().endOf('year');

		const alignedStart = rangeStart.clone().isoWeekday(1);
		const alignedEnd = rangeEnd.clone().isoWeekday(7);

		const totalWeeks = Math.ceil(alignedEnd.diff(alignedStart, 'days') / 7) + 1;
		const maxWeeks = options?.maxWeeks;
		const isCompact = Boolean(maxWeeks && totalWeeks > maxWeeks);
		const displayWeeks = isCompact && maxWeeks ? maxWeeks : totalWeeks;
		const compactEnd = alignedEnd.isBefore(now, 'day') ? alignedEnd.clone() : now.clone().isoWeekday(7);
		const displayStart = isCompact ? compactEnd.clone().subtract(displayWeeks - 1, 'weeks').isoWeekday(1) : alignedStart;

		let activeDays = 0;
		for (let w = 0; w < displayWeeks; w++) {
			for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek++) {
				const cellDate = displayStart.clone().add(w, 'weeks').add(dayOfWeek, 'days');
				if (cellDate.isAfter(now, 'day')) continue;
				const stat = history[cellDate.format('YYYY-MM-DD')];
				if ((stat?.addedWords || 0) > 0) {
					activeDays++;
				}
			}
		}

		const header = container.createDiv({ cls: 'wn-homepage-section-header' });
		header.createDiv({ cls: 'wn-homepage-section-label', text: t('homepage.heatmap') });
		const meta = header.createDiv({ cls: 'wn-homepage-section-meta' });
		if (isCompact) {
			meta.createSpan({ text: t('homepage.heatmap-recent-weeks', { weeks: displayWeeks }) });
			meta.createSpan({ cls: 'wn-homepage-meta-sep', text: '·' });
		}
		meta.createSpan({ text: t('homepage.heatmap-active-days', { days: activeDays }) });
		const legend = meta.createDiv({ cls: 'wn-homepage-heatmap-legend' });
		for (let level = 0; level <= 4; level++) {
			legend.createSpan({ cls: `wn-homepage-heatmap-legend-dot wn-heat-${level}` });
		}

		const card = container.createDiv({ cls: 'wn-homepage-data-card wn-homepage-heatmap-card' });
		const displayEnd = displayStart.clone().add(displayWeeks - 1, 'weeks').isoWeekday(7);
		const labelEndDate = !isCompact && displayEnd.isAfter(rangeEnd, 'day') ? rangeEnd : displayEnd;
		const monthRow = card.createDiv({ cls: 'wn-stats-heatmap-months' });
		let lastLabelWeek = -Infinity;
		const monthCursor = displayStart.clone().startOf('month');
		const endMonth = labelEndDate.clone().startOf('month');
		while (!monthCursor.isAfter(endMonth, 'month')) {
			let labelWeek = -1;
			if (monthCursor.isBefore(displayStart, 'day')) {
				const nextMonthStart = monthCursor.clone().add(1, 'month').startOf('month');
				const nextMonthW = Math.floor(nextMonthStart.diff(displayStart, 'days') / 7);
				if (nextMonthW >= 2 && displayWeeks >= 2) labelWeek = 0;
			} else {
				const w = Math.floor(monthCursor.diff(displayStart, 'days') / 7);
				if (w >= 0 && w <= displayWeeks - 2 && w - lastLabelWeek >= 2) labelWeek = w;
			}
			if (labelWeek !== -1) {
				const labelEl = monthRow.createDiv({ cls: 'wn-stats-heatmap-month-label' });
				labelEl.setText(monthCursor.format('MMM'));
				labelEl.setCssProps({ left: `${(labelWeek / displayWeeks) * 100}%` });
				lastLabelWeek = labelWeek;
			}
			monthCursor.add(1, 'month');
		}
		const gridContainer = card.createDiv({ cls: 'wn-stats-heatmap-grid' });

		for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek++) {
			const row = gridContainer.createDiv({ cls: 'wn-stats-heatmap-row' });

			for (let w = 0; w < displayWeeks; w++) {
				const cellDate = displayStart.clone().add(w, 'weeks').add(dayOfWeek, 'days');
				const dateStr = cellDate.format('YYYY-MM-DD');
				const stat = history[dateStr];
				const cell = row.createDiv({ cls: 'wn-stats-heatmap-cell' });

				if (cellDate.isSame(now, 'day')) cell.addClass('wn-stats-heatmap-today');

				const isFuture = cellDate.isAfter(now, 'day');

				if (stat) {
					const words = stat.addedWords || 0;
					cell.addClass(getHeatClass(words));
					const details = `${words.toLocaleString()} ${t('common.word-char')}`;
					if (isFuture) {
						cell.addClass('wn-stats-heatmap-future');
						setTooltip(cell, `${dateStr}: ${details}`, { classes: ['wn-tooltip-left'] });
					} else {
						bindDailyStatsTrigger(cell, {
							app: this.app,
							plugin: this.plugin,
							date: dateStr,
							details
						});
					}
				} else if (isFuture) {
					cell.addClass('wn-stats-heatmap-future');
				} else {
					cell.addClass('wn-heat-0');
					bindDailyStatsTrigger(cell, {
						app: this.app,
						plugin: this.plugin,
						date: dateStr
					});
				}
			}
		}
	}

	// 30日柱状图（卡片式容器 + 总计/峰值摘要）
	renderBarChart(container: HTMLElement): void {
		const history: Record<string, DailyStat> = this.plugin.historyManager ? this.plugin.historyManager.getHistory() : {};
		container.empty();

		const now = window.moment();
		const days: { date: string; words: number }[] = [];
		for (let i = 29; i >= 0; i--) {
			const dateStr = now.clone().subtract(i, 'days').format('YYYY-MM-DD');
			const stat = history[dateStr];
			const words = stat?.addedWords || 0;
			days.push({ date: dateStr, words });
		}

		const totalWords = days.reduce((sum, d) => sum + d.words, 0);
		const peakWords = Math.max(...days.map(d => Math.max(0, d.words)), 0);

		const header = container.createDiv({ cls: 'wn-homepage-section-header' });
		header.createDiv({ cls: 'wn-homepage-section-label', text: t('homepage.trend-30days') });
		header.createDiv({
			cls: 'wn-homepage-section-meta',
			text: t('homepage.trend-summary', { total: totalWords.toLocaleString(), peak: peakWords.toLocaleString() })
		});

		const card = container.createDiv({ cls: 'wn-homepage-data-card wn-homepage-chart-card' });

		if (days.length === 0) {
			card.createDiv({ cls: 'wn-stats-empty-msg', text: t('common.no-data') });
			return;
		}

		const maxAbsValue = Math.max(...days.map(d => Math.abs(d.words)), 1);

		const chartArea = card.createDiv({ cls: 'wn-homepage-chart-container' });

		for (const day of days) {
			const val = day.words;
			const heightPercent = Math.max(4, (Math.abs(val) / maxAbsValue) * 100);
			const bar = chartArea.createDiv({ cls: 'wn-homepage-chart-bar' });
			bar.setCssProps({ height: `${heightPercent}%` });

			if (val < 0) {
				bar.addClass('wn-bar-negative');
			} else {
				const ratio = val / maxAbsValue;
				if (ratio >= 0.8) bar.addClass('wn-bar-high');
				else if (ratio >= 0.5) bar.addClass('wn-bar-medium');
				else if (ratio >= 0.2) bar.addClass('wn-bar-low');
				else bar.addClass('wn-bar-minimal');
			}
			bindDailyStatsTrigger(bar, {
				app: this.app,
				plugin: this.plugin,
				date: day.date,
				details: `${day.words.toLocaleString()} ${t('common.word-char')}`
			});
		}
	}

	// 辅助方法：获取所有小说及其异步元数据
	private async getAllNovelsWithMetadata(): Promise<NovelFolderInfo[]> {
		if (!this.plugin.homepageManager) return [];
		const folders = this.plugin.homepageManager.getNovelFolders() || [];
		for (const novel of folders) {
			if (!novel.metadata) {
				novel.metadata = await this.plugin.homepageManager.getNovelMetadata(novel.folderPath);
			}
		}
		return folders;
	}

	// 辅助方法：获取最近一条任务记录
	private async getLatestTask(folderPath: string): Promise<{
		period: number; position: string; wordTarget: number;
		progress: number; statusText: string; daysLeft: number;
		entry: TaskEntry;
	} | null> {
		const manager = this.plugin.taskManager;
		await manager.reconcileTasks(folderPath);
		const entries = await manager.loadEntries(folderPath);
		if (!entries || entries.length === 0) return null;

		// 优先显示进行中的任务，如果没有则显示最新添加的
		const entry = entries.find(e => e.status === 'active') || entries[entries.length - 1];

		const progress = manager.calcProgress(entry, folderPath) || entry.completedWords || 0;
		const now = window.moment();
		const daysLeft = Math.max(0, window.moment(entry.endDate).diff(now.clone().startOf('day'), 'days') + 1);

		let statusText = '';
		switch (entry.status) {
			case 'active': statusText = getTaskStatusText('active'); break;
			case 'completed': statusText = getTaskStatusText('completed') + '!'; break;
			case 'incomplete': statusText = getTaskStatusText('incomplete') + '!'; break;
			case 'notStarted': statusText = getTaskStatusText('notStarted'); break;
		}

		return {
			period: entry.period,
			position: entry.position,
			wordTarget: entry.wordTarget,
			progress,
			statusText,
			daysLeft,
			entry,
		};
	}

	async navigateToNovel(folderPath: string): Promise<void> {
		try {
			const viewType = 'webnovel-workbench';
			const { workspace } = this.app;
			const leaves = workspace.getLeavesOfType(viewType);
			let leaf = leaves.length > 0 ? leaves[0] : null;
			if (!leaf) {
				leaf = workspace.getLeaf('tab');
				await leaf.setViewState({ type: viewType, active: true });
			}
			if (leaf && leaf.view && leaf.view.getViewType() === viewType) {
				(leaf.view as WorkbenchView).setBookPath(folderPath);
			}
			if (leaf) {
				await revealAndFocusLeaf(this.app, leaf);
			}
		} catch (e) {
			console.error('[WebNovel Assistant] 导航到作品失败:', e);
		}
	}
}
