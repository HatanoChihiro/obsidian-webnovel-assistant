import { Logger } from '../utils/Logger';
import { MarkdownView, type TFile, type App } from 'obsidian';
import { t } from '../i18n';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import { isMobile, parseGoal } from '../utils';
import { REGEX_PATTERNS } from '../constants';

export interface EditorChangeOrigin {
	editor?: unknown;
	info?: unknown;
}

/**
 * 编辑器追踪服务
 * 负责监听编辑器变化、更新字数统计、管理状态栏显示
 */
export class EditorTracker {
	private fileChangeGeneration: number = 0;
	private pendingFileRead: { file: TFile } | null = null;

	constructor(
		private app: App,
		private plugin: WebNovelAssistantPlugin
	) {}

	private isMobileImmersiveActive(): boolean {
		const imm = this.plugin.immersiveModeManager;
		return imm?.isMobileDataIsolationActive() ?? false;
	}

	private resolveTrackedView(): MarkdownView | null {
		if (this.isMobileImmersiveActive()) {
			const imm = this.plugin.immersiveModeManager;
			return imm?.getDataScopedMainView() ?? null;
		}
		return this.app.workspace.getActiveViewOfType(MarkdownView);
	}

	/**
	 * 处理编辑器内容变化
	 * 更新字数统计和每日历史
	 */
	handleEditorChange(origin?: EditorChangeOrigin): void {
		if (this.isMobileImmersiveActive()) {
			const imm = this.plugin.immersiveModeManager;
			if (origin !== undefined) {
				if (!imm?.isMainEditorOrigin?.(origin.info, origin.editor)) {
					return;
				}
			} else {
				const mainView = imm?.getDataScopedMainView() ?? null;
				const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (!mainView || (activeView && activeView !== mainView)) {
					return;
				}
			}
		}

		this.fileChangeGeneration++;
		const view = this.resolveTrackedView();
		if (!view) return;

		// 非工作区文件只更新显示，保留已有的增量追踪边界。
		if (view.file && !this.plugin.cacheManager.isEligibleForWordCount(view.file)) {
			if (!this.plugin.settings.showGoal) {
				this.clearStatusBar();
				return;
			}
			const content = view.getViewData();
			this.displayWordCount(view, content, this.plugin.calculateAccurateWords(content));
			return;
		}

		// [BUGFIX] 如果当前文件与上次记录的文件不符，说明 active-leaf-change 还没来得及更新 lastFileWords
		// 此时不应计算 delta，而是应该先同步文件状态
		if (!view.file || view.file.path !== this.plugin.lastFilePath) {
			void this.handleFileChange();
			return;
		}

		const content = view.getViewData();
		const currentCount = this.plugin.calculateAccurateWords(content);

		const delta = currentCount - this.plugin.lastFileWords;

		// 只有符合字数统计资格的有效正文文档变化才更新写作历史。
		// 注意：不检查 lastFileWords > 0，因为这会导致第一个字不被记录
		if (delta !== 0) {
			this.plugin.app.workspace.trigger('webnovel:editor-word-count-updated', view.file, delta);
		}

		this.plugin.lastFileWords = currentCount;

		// [BUGFIX] 同步更新文件浏览器缓存
		// 极其重要：这确保了后续 modify 事件（由自动保存触发）计算出的 delta 为 0，防止重复统计。
		if (this.plugin.cacheManager.isEligibleForTotalWordCount(view.file)) {
			this.plugin.cacheManager.updateFileCache(view.file, currentCount, this.app.vault);
		}

		this.displayWordCount(view, content, currentCount);
		const refreshUi = () => {
			this.plugin.refreshStatusViews();
			this.plugin.mobileFloatingStats?.update();
			this.plugin.immersiveModeManager?.refreshMobileTopBar?.();
		};
		if (this.plugin.statisticsManager?.withKnownChapterWords) {
			this.plugin.statisticsManager.withKnownChapterWords(view.file.path, currentCount, refreshUi);
		} else {
			refreshUi();
		}
	}

	/**
	 * 结算尚未入账的真实编辑，并同步切分或恢复后的基线。
	 */
	handleStructuralEdit(file: TFile, previousContent: string, content: string): void {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const isActive = view?.file === file;
		const isTracked = this.plugin.lastFilePath === file.path;
		const isEligible = this.plugin.cacheManager.isEligibleForWordCount(file);
		const pendingDelta = isTracked && isEligible
			? this.plugin.calculateAccurateWords(previousContent) - this.plugin.lastFileWords
			: 0;
		const count = this.plugin.calculateAccurateWords(content);

		// 仅让此文件的旧读取失效，保留其他文件正在初始化的基线。
		if (this.pendingFileRead?.file === file) {
			this.fileChangeGeneration++;
		}
		if (isActive || isTracked) {
			this.plugin.lastFilePath = file.path;
			this.plugin.lastFileWords = isEligible ? count : 0;
		}
		if (this.plugin.cacheManager.isEligibleForTotalWordCount(file)) {
			this.plugin.cacheManager.updateFileCache(file, count, this.app.vault);
		}
		if (pendingDelta !== 0) {
			this.app.workspace.trigger('webnovel:editor-word-count-updated', file, pendingDelta);
		}
		if (isActive) {
			this.displayWordCount(view, content, count);
			const refreshUi = () => {
				this.plugin.refreshStatusViews();
				this.plugin.mobileFloatingStats?.update();
			};
			if (isEligible && this.plugin.statisticsManager?.withKnownChapterWords) {
				this.plugin.statisticsManager.withKnownChapterWords(file.path, count, refreshUi);
			} else {
				refreshUi();
			}
		}
	}

	/**
	 * 处理文件切换
	 * 重置字数统计
	 */
	async handleFileChange(showWhileLoading = false): Promise<void> {
		const reqGen = ++this.fileChangeGeneration;
		const view = this.resolveTrackedView();

		// 严格模式：必须符合字数统计条件
		if (view?.file && !this.plugin.cacheManager.isEligibleForWordCount(view.file)) {
			this.plugin.lastFileWords = 0;
			this.plugin.lastFilePath = view.file.path;
			this.refreshFileChangeViews();
			return;
		}

		if (!view?.file) {
			// 侧面板或 Modal 获得焦点时没有活动 Markdown Leaf，维持现有追踪基线并通知状态视图刷新。
			this.refreshFileChangeViews();
			return;
		}

		const targetView = view;
		const targetFile = view.file;
		const targetPath = targetFile.path;
		const targetMtime = targetFile.stat?.mtime;

		let currentWords = 0;

		const existingCache = this.plugin.cacheManager.getFileCache(targetPath);

		if (existingCache !== null) {
			currentWords = existingCache;
		} else {
			if (showWhileLoading) this.updateWordCount();
			// 先捕获当前作品，避免文件尚未读完就被关闭时丢失选择。
			this.plugin.refreshStatusViews();
			// 只有在缓存缺失时才去安全地读取实际文件内容（避免 active-leaf-change 瞬间 view.getViewData 数据陈旧）
			const pendingRead = { file: targetFile };
			this.pendingFileRead = pendingRead;
			try {
				const content = await this.app.vault.cachedRead(targetFile);
				if (this.fileChangeGeneration !== reqGen) {
					return;
				}
				if (targetFile.path !== targetPath) {
					return;
				}
				if (targetMtime !== undefined && targetFile.stat?.mtime !== undefined && targetFile.stat.mtime !== targetMtime) {
					return;
				}
				const currentActiveView = this.resolveTrackedView();
				if (currentActiveView && currentActiveView.file && currentActiveView.file.path !== targetPath) {
					return;
				}
				if (targetView.file && targetView.file.path !== targetPath) {
					return;
				}

				currentWords = this.plugin.calculateAccurateWords(content);
				if (this.plugin.cacheManager.isEligibleForTotalWordCount(targetFile)) {
					this.plugin.cacheManager.updateFileCache(targetFile, currentWords, this.app.vault);
				}
			} catch (e) {
				Logger.error('[EditorTracker] failed to read file on change', e);
				return;
			} finally {
				if (this.pendingFileRead === pendingRead) {
					this.pendingFileRead = null;
				}
			}
		}

		if (this.fileChangeGeneration !== reqGen) {
			return;
		}
		if (targetFile.path !== targetPath) {
			return;
		}
		if (targetMtime !== undefined && targetFile.stat?.mtime !== undefined && targetFile.stat.mtime !== targetMtime) {
			return;
		}

		const currentActiveView = this.resolveTrackedView();
		if (currentActiveView && currentActiveView.file && currentActiveView.file.path !== targetPath) {
			return;
		}

		this.plugin.lastFileWords = currentWords;
		this.plugin.lastFilePath = targetPath;

		this.refreshFileChangeViews();
	}

	private refreshFileChangeViews(): void {
		this.updateWordCount();
		this.plugin.refreshStatusViews();
		const imm = this.plugin.immersiveModeManager;
		if (imm?.isMobileDataIsolationActive()) imm.refreshMobileTopBar();
		else this.plugin.mobileFloatingStats?.update();
	}

	private clearStatusBar(): void {
		const el = this.plugin.statusBarItemEl;
		if (!el) return;
		el.setText('');
		el.toggleClass?.('wn-hidden', true);
	}

	private setStatusBarText(text: string): void {
		const el = this.plugin.statusBarItemEl;
		if (!el) return;
		el.setText(text);
		el.toggleClass?.('wn-hidden', text.length === 0);
	}

	/**
	 * 更新状态栏字数显示
	 */
	updateWordCount(): void {
		if (!this.plugin.settings.showGoal) {
			this.clearStatusBar();
			return;
		}

		const view = this.resolveTrackedView();
		if (!view) {
			this.clearStatusBar();
			return;
		}

		if (isMobile() && this.plugin.settings.showMobileFloatingStats
			&& (!view.file || this.plugin.cacheManager.isEligibleForWordCount(view.file))) {
			this.clearStatusBar();
			return;
		}

		const content = view.getViewData();
		const totalCount = this.plugin.calculateAccurateWords(content);
		this.displayWordCount(view, content, totalCount);
	}

	private displayWordCount(view: MarkdownView, content: string, totalCount: number): void {
		if (!this.plugin.settings.showGoal) {
			this.clearStatusBar();
			return;
		}

		// 非工作区/非章节文件：只显示基本字数，不显示追踪和进度
		if (view.file && !this.plugin.cacheManager.isEligibleForWordCount(view.file)) {
			const cnChars = (content.match(REGEX_PATTERNS.CHINESE()) || []).length;
			this.setStatusBarText(t('common.word-count-status', { count: String(totalCount), cnCount: String(cnChars) }));
			return;
		}

		// 移动端：如果启用了浮动字数统计窗口，则隐藏状态栏显示（避免重复）
		if (isMobile() && this.plugin.settings.showMobileFloatingStats) {
			this.clearStatusBar();
			return;
		}

		const displaySessionWords = Math.max(0, this.plugin.sessionAddedWords);
		const stateStr = this.plugin.isTracking ? t('status.tracking-active') : t('status.tracking-paused');

		if (view.file) {
			const cache = this.app.metadataCache.getFileCache(view.file);
			let targetGoal = this.plugin.settings.defaultGoal;
			const fmGoal = parseGoal(cache?.frontmatter?.['word-goal']);
			if (fmGoal > 0) targetGoal = fmGoal;

			if (targetGoal > 0) {
				const percent = Math.min(Math.round((totalCount / targetGoal) * 100), 100);
				const status = percent >= 100 ? t('status.completed') : '';
				this.setStatusBarText(t('common.status-bar-format', { state: stateStr, status: `${status} ${t('common.word-count-progress', { current: String(totalCount), target: String(targetGoal), percent: String(percent) })} | ${t('common.net-increase', { count: String(displaySessionWords) })}` }));
				return;
			}
		}

		const cnChars = (content.match(REGEX_PATTERNS.CHINESE()) || []).length;
		this.setStatusBarText(t('common.status-bar-format', { state: stateStr, status: `${t('common.word-count-status', { count: String(totalCount), cnCount: String(cnChars) })} | ${t('common.net-increase', { count: String(displaySessionWords) })}` }));
	}
}
