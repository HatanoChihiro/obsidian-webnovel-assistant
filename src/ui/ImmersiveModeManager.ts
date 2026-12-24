import { showPluginNotice } from '../services/PluginNoticeService';
import { Logger } from '../utils/Logger';
import type { App, WorkspaceLeaf, WorkspaceSplit, WorkspaceItem, EventRef, EditorPosition, EditorSelection } from 'obsidian';
import { MarkdownView, View, ToggleComponent, setIcon, TFile } from 'obsidian';
import { findBookRoot, type FindBookRootPlugin } from '../utils/path';
import { t } from '../i18n';

import { lockKeyboardEscape, unlockKeyboardEscape } from '../services/ObsidianInternals';
import type {
	AccurateCountSettings,
	ImmersiveAuxiliaryRegion,
	MobileImmersiveAuxPanelState,
	MobileImmersiveAuxViewType,
	PersistedManuscriptPosition
} from '../types/settings';
import { sanitizeMobileAuxPanelState } from '../services/MobileImmersivePanelGeometry';
import type { StickyNoteDataManager } from '../services/StickyNoteDataManager';
import type { SettingsManager } from '../core/SettingsManager';
import type { FileExplorerPatcher } from '../services/FileExplorerPatcher';
import type { AdaptiveDebounceManager } from '../services/AdaptiveDebounceManager';
import type { StatisticsManager } from '../services/StatisticsManager';
import type { TaskManager } from '../services/TaskManager';
import { ImmersivePomodoroModal } from './ImmersivePomodoroModal';
import type { ImmersiveReferenceManager } from '../services/ImmersiveReferenceManager';
import type { ImmersiveManuscriptManager } from '../services/ImmersiveManuscriptManager';
import type { CacheManager } from '../services/CacheManager';
import { ImmersiveManuscriptController } from './ImmersiveManuscriptController';
import { ImmersiveReferenceSearchModal } from './ImmersiveReferenceSearchModal';
import { ImmersiveManuscriptQuickModal } from './ImmersiveManuscriptQuickModal';
import { ImmersiveTypewriterQuickModal } from './ImmersiveTypewriterQuickModal';
import { preserveTypewriterViewport } from '../editor/TypewriterExtension';
import { VIEW_TYPES } from '../constants';
import { isMobile } from '../utils/platform';
import { MobileImmersiveController } from './MobileImmersiveController';
import type { MobileFloatingStats } from './MobileFloatingStats';
import { EditorView } from '@codemirror/view';
import type { StateEffect } from '@codemirror/state';

interface CaretRestoreOptions {
	targetFilePath?: string;
	cursor?: EditorPosition | null;
	selections?: EditorSelection[] | null;
}

/** Obsidian 的内部 Tabs/Split 共享此结构；公开类型未暴露 Tabs.children。 */
interface PreservedWorkspaceItem {
	size?: number;
	containerEl?: HTMLElement;
	setDimension?(size: number): void;
	parent?: PreservedWorkspaceItem;
	children?: PreservedWorkspaceItem[];
}

export type ImmersiveModeManagerStickyNoteManager = Pick<
	StickyNoteDataManager,
	'syncActiveNotesToManager' | 'getNotes' | 'saveNotes' | 'syncFloatingNotes'
>;

export type ImmersiveModeManagerSettingsManager = Pick<
	SettingsManager,
	'flush'
>;

export type ImmersiveModeManagerFileExplorerPatcher = Pick<
	FileExplorerPatcher,
	'refreshAllExplorers'
>;

export type ImmersiveModeManagerDebounceManager = Pick<
	AdaptiveDebounceManager,
	'debounceFixed'
>;

export type ImmersiveModeManagerStatisticsManager = Pick<
	StatisticsManager,
	'getCoreStats'
> & Partial<Pick<StatisticsManager, 'getSessionSpeed' | 'withKnownChapterWords'>>;

export type ImmersiveModeManagerTaskManager = Pick<
	TaskManager,
	'getTaskFile' | 'loadEntries' | 'parseEntries' | 'getActiveTask' | 'calcProgress'
>;

export type ImmersiveModeManagerReferenceManager = Pick<
	ImmersiveReferenceManager,
	'getWorkPath' | 'getReferenceFilePath' | 'migrateLegacyReference' | 'setReferenceFilePath' | 'handleRename' | 'handleDelete' | 'save' | 'flush' | 'destroy'
>;

export type ImmersiveModeManagerSettings = Pick<
	AccurateCountSettings,
	| '_savedImmersiveLayout'
	| 'immersive'
	| 'editorTypewriter'
	| 'workspaceFolders'
	| 'loreFolderName'
	| 'timeline'
	| 'foreshadowing'
	| 'novelInfo'
>;

export interface ImmersiveModeManagerPlugin extends Omit<FindBookRootPlugin, 'settings'> {
	app: App;
	isTracking?: boolean;
	focusMs?: number;
	slackMs?: number;
	lastFilePath?: string | null;
	lastFileWords?: number;
	mobileFloatingStats?: Pick<MobileFloatingStats, 'update'> | null;
	settings: ImmersiveModeManagerSettings;
	stickyNoteManager: ImmersiveModeManagerStickyNoteManager;
	settingsManager: ImmersiveModeManagerSettingsManager;
	adaptiveDebounceManager: ImmersiveModeManagerDebounceManager;
	statisticsManager: ImmersiveModeManagerStatisticsManager;
	immersiveReferenceManager: ImmersiveModeManagerReferenceManager;
	immersiveManuscriptManager?: ImmersiveManuscriptManager;
	cacheManager?: Pick<CacheManager, 'getFileCache'>;
	fileExplorerPatcher?: ImmersiveModeManagerFileExplorerPatcher;
	taskManager?: ImmersiveModeManagerTaskManager;
	lastTaskFolder?: string;
	startTracking(): void;
	stopTracking(): void;
	saveSettings(): Promise<void>;
	getVaultMarkdownFiles?: () => TFile[];
}

/**
 * 沉浸模式管理器
 * 负责核心的工作区拆分、界面重构、顶栏注入和无痕还原
 */
export class ImmersiveModeManager {
	private app: App;
	private plugin: ImmersiveModeManagerPlugin;
	private isImmersiveActive: boolean = false;
	private sessionMode: 'desktop' | 'mobile' | null = null;
	private mobileController: MobileImmersiveController | null = null;
	private mobileShutdownPromise: Promise<void> | null = null;
	private savedLayout: Record<string, unknown> | null = null;
	private savedActiveFile: TFile | null = null;
	private savedFolderCollapsedState: Record<string, boolean> = {};
	private preservedMainLeaf: WorkspaceLeaf | null = null;
	private immersiveDocument: Document | null = null;
	private entryScrollAnchor: {
		view: EditorView; doc: EditorView['state']['doc']; position: number;
		yMargin: number; effect: StateEffect<unknown>;
	} | null = null;
	private preservedBranches = new Set<HTMLElement>();
	private preservedDimensions = new Map<PreservedWorkspaceItem, {
		size: number | undefined;
		styles?: Record<string, string>;
	}>();
	private backgroundScrollPositions = new Map<WorkspaceLeaf, {
		view: MarkdownView;
		filePath: string;
		scroll: number;
		ownerDocument: Document;
		cleanup?: () => void;
	}>();
	private backgroundScrollLeafRef: EventRef | null = null;
	private backgroundScrollLayoutRef: EventRef | null = null;
	private backgroundScrollFrame: { leaf: WorkspaceLeaf; ownerWindow: Window; id: number; timer?: number } | null = null;
	private immersiveActiveLeafRef: EventRef | null = null;
	private isRedirectingActiveLeaf: boolean = false;

	private topBarEl: HTMLElement | null = null;
	private updateInterval: number | null = null;
	private updateIntervalWindow: Window | null = null;
	private entryFailureRaf: { ownerWindow: Window; id: number } | null = null;
	private immersiveNovelTitle: string = '';

	// 追踪当前沉浸模式中的活跃叶子，用于精确抓取比例
	private activeTopLeaf: WorkspaceLeaf | null = null;
	private activeLeftLeaf: WorkspaceLeaf | null = null;
	private activeRightLeaf: WorkspaceLeaf | null = null;
	private activeBottomLeaf: WorkspaceLeaf | null = null;
	private activeMainLeaf: WorkspaceLeaf | null = null;

	// 番茄钟状态
	private pomodoroDeadline: number | null = null;
	private isPomodoroDismissed: boolean = false;
	private activePomodoroModal: ImmersivePomodoroModal | null = null;
	private mobilePomodoroInterval: number | null = null;
	private mobilePomodoroWindow: Window | null = null;
	
	private pendingTimers: Set<number> = new Set();
	private createdImmersiveLeaves: Set<WorkspaceLeaf> = new Set();
	private searchFocusCleanups: Array<() => void> = [];
	private searchSourceLeaf: WorkspaceLeaf | null = null;

	private isTransitioning: boolean = false;
	private isExiting: boolean = false;
	private layoutGeneration: number = 0;
	private fullscreenChangeHandler: ((evt: Event) => void) | null = null;
	private fullscreenDocument: Document | null = null;
	private postExitFullscreenTimer: { win: Window; id: number } | null = null;
	private resizePointerDownHandler: ((evt: Event) => void) | null = null;
	private resizePointerUpHandler: ((evt: Event) => void) | null = null;
	private isResizingSplit: boolean = false;
	// 沉浸模式屏蔽 Esc：不使用 keydownHandler，fullscreenchange 处理全屏恢复

	// 顶部栏元素缓存
	private topBarStatsEls: Record<string, HTMLElement> = {};
	private topBarStatStates: Record<string, { shown: boolean; text: string }> = {};
	private lastManuscriptControlShown: boolean | null = null;
	private lastTypewriterControlsShown: boolean | null = null;
	private taskProgressCache: {
		folder: string;
		entries: Awaited<ReturnType<TaskManager['loadEntries']>>;
		fetchedAt: number;
	} | null = null;
	private taskProgressLoadPromise: Promise<Awaited<ReturnType<TaskManager['loadEntries']>>> | null = null;
	private taskProgressLoadFolder: string | null = null;
	private manuscriptControlsEl: HTMLElement | null = null;
	private manuscriptToggle: ToggleComponent | null = null;
	private manuscriptGearBtn: HTMLButtonElement | null = null;
	private activeManuscriptQuickModal: ImmersiveManuscriptQuickModal | null = null;
	private typewriterControlsEl: HTMLElement | null = null;
	private typewriterToggle: ToggleComponent | null = null;
	private typewriterGearBtn: HTMLButtonElement | null = null;
	private activeTypewriterQuickModal: ImmersiveTypewriterQuickModal | null = null;
	private lastTypewriterEnabled: boolean | null = null;

	// 辅助区域分支与折叠状态管理
	private regionBranches = new Map<ImmersiveAuxiliaryRegion, {
		region: ImmersiveAuxiliaryRegion;
		branchItem: WorkspaceItem;
		parentSplit: WorkspaceSplit;
		firstLeaf: WorkspaceLeaf;
	}>();
	private regionCollapseBtns = new Map<ImmersiveAuxiliaryRegion, HTMLElement>();
	private regionRestoreBtns = new Map<ImmersiveAuxiliaryRegion, HTMLElement>();

	// 参考文档状态与搜索管理
	private referenceManager: ImmersiveModeManagerReferenceManager;
	private manuscriptManager?: ImmersiveManuscriptManager;
	private manuscriptController: ImmersiveManuscriptController | null = null;
	private manuscriptShutdownPromise: Promise<void> | null = null;
	private isProgrammaticMainOpen: boolean = false;
	private isShuttingDownOrDestroyed: boolean = false;
	private mainReconcilePromise: Promise<void> = Promise.resolve();
	private manuscriptExitPromise: Promise<void> | null = null;
	private manuscriptSettingGeneration: number = 0;
	private manuscriptSettingPromise: Promise<void> = Promise.resolve();
	private pendingMainOpenPromise: Promise<void> | null = null;
	private layoutChangeEventRef: EventRef | null = null;
	private currentMainWorkPath: string = '';
	private activeSearchModal: ImmersiveReferenceSearchModal | null = null;
	private activeSearchModalLeaf: WorkspaceLeaf | null = null;
	private referenceSwitchSeq: number = 0;
	private leafOperationQueues = new Map<WorkspaceLeaf, Promise<void>>();
	private leafSwitchSeqs = new WeakMap<WorkspaceLeaf, number>();
	private programmaticReferenceLeaves = new WeakSet<WorkspaceLeaf>();
	private refToolbarCleanups: Map<WorkspaceLeaf, { toolbarEl: HTMLElement; cleanup: () => void }> = new Map();
	private fileOpenEventRef: EventRef | null = null;
	private referenceRenameEventRef: EventRef | null = null;
	private lastReferenceLeaf: WorkspaceLeaf | null = null;

	constructor(app: App, plugin: ImmersiveModeManagerPlugin) {
		this.app = app;
		this.plugin = plugin;
		this.referenceManager = plugin.immersiveReferenceManager;
		this.manuscriptManager = plugin.immersiveManuscriptManager;
	}

	public isManuscriptModeActive(): boolean {
		return (
			!this.isShuttingDownOrDestroyed &&
			!this.isExiting &&
			this.isImmersiveActive &&
			Boolean(this.plugin.settings.immersive?.manuscriptModeEnabled && this.manuscriptManager)
		);
	}

	public isImmersiveSessionActive(): boolean {
		return !this.isShuttingDownOrDestroyed && !this.isExiting && this.isImmersiveActive;
	}

	public isMobileImmersiveSessionActive(): boolean {
		return this.isImmersiveSessionActive() && this.sessionMode === 'mobile';
	}

	/**
	 * 移动端数据隔离作用域：进入后直至退出流程完成参考叶子卸载并恢复主编辑器（含 isExiting 阶段）均保持激活，
	 * 避免退场异步收尾期间的统计、追踪或作品上下文回退到尚未卸载的参考文档。
	 */
	public isMobileDataIsolationActive(): boolean {
		return !this.isShuttingDownOrDestroyed && this.isImmersiveActive && this.sessionMode === 'mobile';
	}

	public getDataScopedMainLeaf(): WorkspaceLeaf | null {
		return (!this.isShuttingDownOrDestroyed && this.isImmersiveActive) ? this.activeMainLeaf : null;
	}

	public getDataScopedMainView(): MarkdownView | null {
		const mainLeaf = this.getDataScopedMainLeaf();
		if (!mainLeaf?.view) return null;
		const isMarkdown =
			mainLeaf.view instanceof MarkdownView ||
			mainLeaf.view.getViewType?.() === 'markdown';
		return isMarkdown ? (mainLeaf.view as MarkdownView) : null;
	}

	public getDataScopedMainFile(): TFile | null {
		if (this.isShuttingDownOrDestroyed || !this.isImmersiveActive) return null;
		const mainView = this.getDataScopedMainView();
		return mainView?.file ?? this.savedActiveFile ?? null;
	}

	public getActiveSessionMainLeaf(): WorkspaceLeaf | null {
		return this.isImmersiveSessionActive() ? this.activeMainLeaf : null;
	}

	public getActiveSessionMainView(): MarkdownView | null {
		const mainLeaf = this.getActiveSessionMainLeaf();
		if (!mainLeaf?.view) return null;
		const isMarkdown =
			mainLeaf.view instanceof MarkdownView ||
			mainLeaf.view.getViewType?.() === 'markdown';
		return isMarkdown ? (mainLeaf.view as MarkdownView) : null;
	}

	public getActiveSessionMainFile(): TFile | null {
		if (!this.isImmersiveSessionActive()) return null;
		const mainView = this.getActiveSessionMainView();
		return mainView?.file ?? this.savedActiveFile ?? null;
	}

	public isReferenceLeaf(leaf: WorkspaceLeaf | null | undefined): boolean {
		if (!leaf) return false;
		if (this.mobileController?.isReferenceLeaf(leaf)) return true;
		return Boolean(leaf.containerEl?.classList?.contains?.('wn-immersive-reference-view'));
	}

	/**
	 * 在移动端沉浸模式及退出收尾期间判定编辑器事件是否确切来源于主编辑器（即使主编辑器与参考文档打开了同一路径的文件）。
	 */
	public isMainEditorOrigin(info?: unknown, editor?: unknown): boolean {
		if (!this.isMobileDataIsolationActive()) return true;
		const mainLeaf = this.getDataScopedMainLeaf();
		const mainView = this.getDataScopedMainView();
		if (!mainLeaf || !mainView) return false;

		const refLeaf = this.mobileController?.getReferenceLeaf() ?? null;
		const refView = refLeaf?.view as MarkdownView | undefined;

		if (info && typeof info === 'object') {
			if (info === mainView) return true;
			if (refView && info === refView) return false;
			const infoObj = info as { leaf?: WorkspaceLeaf | null; editor?: unknown; containerEl?: HTMLElement | null };
			if (infoObj.leaf) {
				if (infoObj.leaf === mainLeaf) return true;
				if (infoObj.leaf === refLeaf || this.isReferenceLeaf(infoObj.leaf)) return false;
				return false;
			}
			if (editor !== undefined && editor !== null && mainView.editor) {
				if (editor === mainView.editor) return true;
				if (refView?.editor && editor === refView.editor) return false;
				return false;
			}
			if (infoObj.editor !== undefined && infoObj.editor !== null && mainView.editor) {
				return infoObj.editor === mainView.editor;
			}
			if (infoObj.containerEl && mainLeaf.containerEl) {
				return infoObj.containerEl === mainLeaf.containerEl
					|| (typeof mainLeaf.containerEl.contains === 'function' && mainLeaf.containerEl.contains(infoObj.containerEl));
			}
			return false;
		}

		if (editor !== undefined && editor !== null && mainView.editor) {
			return editor === mainView.editor;
		}

		return false;
	}

	public getMobileController(): MobileImmersiveController | null {
		return this.mobileController;
	}

	public refreshMobileTopBar(): void {
		this.mobileController?.refreshTopBar();
	}

	public refreshMobileTopBarTimer(): void {
		this.mobileController?.refreshTopBarTimer();
	}

	public onMobileDirectoryChapterSelected(): void {
		this.mobileController?.handleDirectoryChapterSelected();
	}

	public async updateMobileAuxPanelSettings(patch: {
		isOpen?: boolean;
		viewType?: MobileImmersiveAuxViewType;
		isLocked?: boolean;
	}): Promise<MobileImmersiveAuxPanelState> {
		if (
			!this.isShuttingDownOrDestroyed &&
			this.isImmersiveActive &&
			!this.isExiting &&
			this.sessionMode === 'mobile' &&
			this.mobileController
		) {
			const ctrl = this.mobileController;
			if (patch.isLocked !== undefined) {
				await ctrl.setAuxLocked(patch.isLocked);
			}
			if (patch.isOpen === false) {
				if (ctrl.getAuxState().isOpen) {
					await ctrl.setAuxOpen(false);
				}
				if (patch.viewType !== undefined) {
					await ctrl.setAuxViewType(patch.viewType);
				}
			} else if (patch.isOpen === true) {
				if (patch.viewType !== undefined && patch.viewType !== ctrl.getAuxState().viewType) {
					await ctrl.setAuxViewType(patch.viewType);
				}
				if (ctrl.getAuxState().isMinimized) {
					await ctrl.setAuxMinimized(false);
				}
				if (!ctrl.getAuxState().isOpen) {
					await ctrl.setAuxOpen(true);
				}
			} else if (patch.viewType !== undefined) {
				await ctrl.setAuxViewType(patch.viewType);
			}
			return ctrl.getAuxState();
		}

		const current = sanitizeMobileAuxPanelState(this.plugin.settings.immersive.mobileAuxPanel);
		const next = sanitizeMobileAuxPanelState({
			...current,
			...(patch.viewType !== undefined ? { viewType: patch.viewType } : {}),
			...(patch.isLocked !== undefined ? { isLocked: patch.isLocked } : {}),
			...(patch.isOpen !== undefined ? { isOpen: patch.isOpen } : {}),
			...(patch.isOpen === true ? { isMinimized: false } : {})
		});
		this.plugin.settings.immersive.mobileAuxPanel = next;
		await this.plugin.saveSettings();
		return next;
	}

	private get sessionDocument(): Document {
		return this.immersiveDocument || activeDocument;
	}

	public registerImmersiveLeaf(leaf: WorkspaceLeaf): void {
		this.createdImmersiveLeaves.add(leaf);
		this.trackSearchSourceLeaf(leaf);
	}

	/**
	 * 获取高级搜索应当使用的来源叶子。
	 * 沉浸模式下参考文档不会抢走主编辑器的活动状态，因此由叶子容器的
	 * pointer/focus 事件记录最近一次被用户聚焦的主编辑器或参考文档。
	 */
	public getSearchSourceLeaf(): WorkspaceLeaf | null {
		if (!this.isImmersiveActive && !this.sessionDocument.body.classList.contains('wn-immersive-mode-active')) {
			return this.app.workspace.getMostRecentLeaf();
		}

		return this.searchSourceLeaf || this.app.workspace.getMostRecentLeaf();
	}

	private trackSearchSourceLeaf(leaf: WorkspaceLeaf): void {
		const containerEl = leaf.containerEl;
		if (!containerEl || typeof containerEl.addEventListener !== 'function') return;

		const markAsSource = () => {
			this.searchSourceLeaf = leaf;
		};
		containerEl.addEventListener('pointerdown', markAsSource, true);
		containerEl.addEventListener('focusin', markAsSource, true);
		this.searchFocusCleanups.push(() => {
			containerEl.removeEventListener('pointerdown', markAsSource, true);
			containerEl.removeEventListener('focusin', markAsSource, true);
		});
	}

	private clearSearchSourceTracking(): void {
		for (const cleanup of this.searchFocusCleanups) cleanup();
		this.searchFocusCleanups = [];
		this.searchSourceLeaf = null;
	}

	private setTimeout(fn: () => void, ms: number): number {
		const timer = window.setTimeout(() => {
			this.pendingTimers.delete(timer);
			fn();
		}, ms);
		this.pendingTimers.add(timer);
		return timer;
	}

	/**
	 * 注册沉浸模式事件监听
	 * 设计原则：使用 Electron 原生全屏（app:toggle-full-screen），ESC 键无默认行为。
	 * 唯一退出途径：用户点击顶栏退出按钮 → exitImmersiveMode()。
	 * fullscreenchange 仅作兜底守卫：若用户通过系统手势/macOS 绿点退出了全屏，
	 * 检查 is-fullscreen 类名状态，若已丢失则重新进入。
	 * 同时监听用户显式拖拽 .workspace-leaf-resize-handle 手势，以在拖拽结束后持久化比例。
	 */
	private registerImmersiveEventListeners(): void {
		this.unregisterImmersiveEventListeners();

		const fullscreenDocument = this.sessionDocument;
		this.fullscreenDocument = fullscreenDocument;
		const isMobileSession = this.sessionMode === 'mobile';

		if (!isMobileSession) {
			this.fullscreenChangeHandler = () => {
				// 兜底守卫：若全屏被外部手势/系统的其他行为意外退出，重新全屏并锁定键盘；
				// 若已处于 Electron 原生全屏（is-fullscreen），不再叠套 HTML5 全屏，避免退出后标题栏状态错位。
				if (
					this.isImmersiveActive &&
					!this.isExiting &&
					!fullscreenDocument.fullscreenElement &&
					!fullscreenDocument.body.classList.contains('is-fullscreen')
				) {
					fullscreenDocument.documentElement.requestFullscreen().then(async () => {
						await lockKeyboardEscape();
					}).catch(() => {
						if (!fullscreenDocument.body.classList.contains('is-fullscreen')) {
							this.app.commands.executeCommandById('app:toggle-full-screen');
						}
					});
				}
			};

			this.resizePointerDownHandler = (evt: Event) => {
				const target = evt.target as Element | null;
				const handle = target?.closest?.('.workspace-leaf-resize-handle');
				if (handle && this.isImmersiveActive && !this.isExiting) {
					this.isResizingSplit = true;
				}
			};

			this.resizePointerUpHandler = () => {
				if (this.isResizingSplit) {
					this.isResizingSplit = false;
					if (this.isImmersiveActive && !this.isExiting) {
						this.saveCurrentPanelSizes();
						this.plugin.saveSettings().catch(() => {});
					}
				}
			};

			fullscreenDocument.addEventListener('fullscreenchange', this.fullscreenChangeHandler);
			fullscreenDocument.addEventListener('pointerdown', this.resizePointerDownHandler, true);
			fullscreenDocument.addEventListener('pointerup', this.resizePointerUpHandler, true);
			fullscreenDocument.addEventListener('pointercancel', this.resizePointerUpHandler, true);
		}

		const reconcileReference = (file: TFile | null) => {
			const generation = this.layoutGeneration;
			// 文件事件可能先于 MarkdownView 的状态更新；在当前调用栈结束后读取叶子的真实状态。
			void Promise.resolve().then(async () => {
				if (!this.isReferenceSessionCurrent(generation)) return;
				const mainFile = this.getMainEditorFile();
				const workPath = this.referenceManager.getWorkPath(mainFile);
				if (workPath !== this.currentMainWorkPath) {
					this.currentMainWorkPath = workPath;
					this.referenceSwitchSeq++;
					if (this.sessionMode === 'mobile') {
						await this.mobileController?.notifyMainChapterChanged(mainFile, true);
					} else {
						await this.switchWorkReference(workPath);
					}
					return;
				}
				if (this.sessionMode === 'mobile') {
					// 移动端参考文档严格遵守仅搜索切换策略：禁止把未经搜索打开的导航持久化为新参考，若发生偏移则还原。
					const refLeaf = this.mobileController?.getReferenceLeaf();
					if (refLeaf && !this.programmaticReferenceLeaves.has(refLeaf) && !this.leafOperationQueues.has(refLeaf)) {
						const expectedPath = this.mobileController?.getExpectedReferencePath() ?? null;
						const currentRefFile = refLeaf.view?.getViewType?.() === 'markdown'
							? (refLeaf.view as MarkdownView).file
							: null;
						const currentPath = currentRefFile?.path ?? null;
						if (currentPath !== expectedPath) {
							const expectedFile = expectedPath ? this.app.vault.getAbstractFileByPath(expectedPath) : null;
							const targetFile = expectedFile instanceof TFile && expectedFile.extension === 'md' ? expectedFile : null;
							await this.queueReferenceOpen(refLeaf, targetFile, workPath, false);
						}
					}
					await this.mobileController?.notifyMainChapterChanged(mainFile, false);
					return;
				}
				if (!file) return;
				for (const leaf of this.getReferenceLeaves()) {
					if (this.programmaticReferenceLeaves.has(leaf) || this.leafOperationQueues.has(leaf)) continue;
					const referenceFile = (leaf.view as MarkdownView).file;
					if (!(referenceFile instanceof TFile) || referenceFile.extension !== 'md' || referenceFile.path !== file.path) continue;
					await this.referenceManager.setReferenceFilePath(workPath, referenceFile.path);
					if (this.isReferenceSessionCurrent(generation)) {
						this.lastReferenceLeaf = leaf;
						this.attachReferenceToolbar(leaf);
						this.app.workspace.trigger('webnovel:immersive-reference-ready');
					}
				}
			}).catch(error => Logger.warn('[ImmersiveModeManager] 同步参考文档失败:', error));
		};
		this.fileOpenEventRef = this.app.workspace.on('file-open', (file) => {
			reconcileReference(file);
			if (
				!this.isShuttingDownOrDestroyed &&
				this.isManuscriptModeActive() &&
				!this.isExiting &&
				!this.isTransitioning &&
				!this.isProgrammaticMainOpen
			) {
				this.scheduleManuscriptReconcile(this.layoutGeneration);
			}
		});
		this.layoutChangeEventRef = this.app.workspace.on('layout-change', () => {
			if (
				!this.isShuttingDownOrDestroyed &&
				this.isManuscriptModeActive() &&
				!this.isExiting &&
				!this.isTransitioning &&
				!this.isProgrammaticMainOpen
			) {
				this.scheduleManuscriptReconcile(this.layoutGeneration);
			}
		});
		if (typeof this.app.vault.on === 'function') {
			this.referenceRenameEventRef = this.app.vault.on('rename', (renamedFile, oldPath) => {
				if (this.sessionMode === 'mobile' && renamedFile && typeof oldPath === 'string') {
					this.mobileController?.handleVaultRename(renamedFile, oldPath);
				}
				reconcileReference(null);
			});
		}
		this.immersiveActiveLeafRef = this.app.workspace.on('active-leaf-change', (leaf: WorkspaceLeaf | null) => {
			if (this.isShuttingDownOrDestroyed || !this.isImmersiveActive || this.isExiting || this.isTransitioning) return;
			if (!leaf || !leaf.containerEl) return;
			const main = this.activeMainLeaf;
			if (!main || !main.containerEl || leaf === main) return;
			if (!this.app.workspace.getLeavesOfType('markdown').includes(main)) return;
			if (main.containerEl.ownerDocument !== leaf.containerEl.ownerDocument) return;
			if (this.createdImmersiveLeaves.has(leaf)) return;
			if (this.mobileController?.ownsLeaf(leaf)) return;
			if (!this.isRetainedPreservedLeaf(leaf)) return;
			if (this.isRedirectingActiveLeaf) return;
			try {
				this.isRedirectingActiveLeaf = true;
				// 原生标签导航不会过滤 CSS 隐藏的普通分支，交还给仍存活的沉浸主编辑器。
				this.app.workspace.setActiveLeaf(main, { focus: true });
			} finally {
				this.isRedirectingActiveLeaf = false;
			}
		});
	}

	private isReferenceSessionCurrent(generation: number): boolean {
		return !this.isShuttingDownOrDestroyed && generation === this.layoutGeneration && this.isImmersiveActive && !this.isExiting;
	}

	private unregisterImmersiveEventListeners(): void {
		if (this.referenceRenameEventRef) {
			this.app.vault.offref(this.referenceRenameEventRef);
			this.referenceRenameEventRef = null;
		}
		if (this.fileOpenEventRef) {
			if (this.app?.workspace && typeof this.app.workspace.offref === 'function') {
				this.app.workspace.offref(this.fileOpenEventRef);
			}
			this.fileOpenEventRef = null;
		}
		if (this.layoutChangeEventRef) {
			if (this.app?.workspace && typeof this.app.workspace.offref === 'function') {
				this.app.workspace.offref(this.layoutChangeEventRef);
			}
			this.layoutChangeEventRef = null;
		}
		if (this.immersiveActiveLeafRef) {
			this.app.workspace.offref(this.immersiveActiveLeafRef);
			this.immersiveActiveLeafRef = null;
		}
		if (this.fullscreenDocument) {
			if (this.fullscreenChangeHandler) {
				this.fullscreenDocument.removeEventListener('fullscreenchange', this.fullscreenChangeHandler);
				this.fullscreenChangeHandler = null;
			}
			if (this.resizePointerDownHandler) {
				this.fullscreenDocument.removeEventListener('pointerdown', this.resizePointerDownHandler, true);
				this.resizePointerDownHandler = null;
			}
			if (this.resizePointerUpHandler) {
				this.fullscreenDocument.removeEventListener('pointerup', this.resizePointerUpHandler, true);
				this.fullscreenDocument.removeEventListener('pointercancel', this.resizePointerUpHandler, true);
				this.resizePointerUpHandler = null;
			}
			this.fullscreenDocument = null;
		}
		this.isResizingSplit = false;
	}

	/**
	 * 卸载开始时的同步 DOM 与状态清理（在首个 await 前调用）
	 */
	public prepareShutdownCleanup(): void {
		this.isShuttingDownOrDestroyed = true;
		this.isExiting = true;
		this.layoutGeneration++;
		this.manuscriptSettingGeneration++;
		if (this.manuscriptController) {
			// Keep an awaitable handle before detaching the DOM and dropping the controller.
			this.manuscriptShutdownPromise = this.manuscriptController.teardownAsync().catch((error) => {
				Logger.warn('[ImmersiveModeManager] 卸载原稿任务收尾失败:', error);
			});
			this.manuscriptController.unmountSync();
		}
		this.manuscriptController = null;
		if (this.mobileController) {
			this.mobileShutdownPromise = this.mobileController.teardownAsync().catch((error) => {
				Logger.warn('[ImmersiveModeManager] 卸载移动端沉浸控制器失败:', error);
			});
			this.mobileController.unmountSync();
			this.mobileController = null;
		}
		this.stopMobilePomodoroCheckTimer();
		this.cancelEntryFailureRaf();
		this.clearPostExitFullscreenTimer();
		this.resetPomodoro();
		this.unregisterImmersiveEventListeners();
	}

	private cancelEntryFailureRaf(): void {
		if (this.entryFailureRaf) {
			this.entryFailureRaf.ownerWindow.cancelAnimationFrame(this.entryFailureRaf.id);
			this.entryFailureRaf = null;
		}
	}

	/**
	 * 实现 Destroyable 接口，同步清理定时器与事件资源并异步等待在途原稿任务收尾
	 */
	public destroy(): Promise<void> {
		this.isShuttingDownOrDestroyed = true;
		this.layoutGeneration++;
		this.manuscriptSettingGeneration++;
		const controller = this.manuscriptController;
		const controllerTeardown = controller ? controller.teardownAsync().catch((err) => {
			Logger.warn('[ImmersiveModeManager] 销毁原稿控制器失败:', err);
		}) : null;
		this.manuscriptController = null;
		const mobileCtrl = this.mobileController;
		const mobileTeardown = mobileCtrl ? mobileCtrl.teardownAsync().catch((err) => {
			Logger.warn('[ImmersiveModeManager] 销毁移动端沉浸控制器失败:', err);
		}) : null;
		this.mobileController = null;
		this.cleanup();
		for (const leaf of Array.from(this.backgroundScrollPositions.keys())) {
			this.discardBackgroundScroll(leaf);
		}
		this.releaseBackgroundScrollTracking();
		const flushTask = this.manuscriptManager
			? this.manuscriptManager.flush().catch((err) => {
				Logger.warn('[ImmersiveModeManager] 销毁前持久化原稿位置失败:', err);
			})
			: null;
		return Promise.allSettled([
			controllerTeardown,
			mobileTeardown,
			this.manuscriptShutdownPromise,
			this.mobileShutdownPromise,
			this.pendingMainOpenPromise,
			this.mainReconcilePromise,
			this.manuscriptExitPromise,
			this.manuscriptSettingPromise,
			flushTask
		]).then(() => undefined);
	}

	/**
	 * 从 leaf 向上找到真正的 WorkspaceSplit（跳过 WorkspaceTabs）
	 * @param leaf 赴始叶子
	 * @param direction 可选，限定只返回指定方向的 split
	 */
	private getParentSplit(leaf: WorkspaceLeaf, direction?: 'vertical' | 'horizontal'): WorkspaceSplit | null {
		// Traverse up the parent chain; parent may be WorkspaceTabs or WorkspaceSplit
		let node: WorkspaceSplit | null = (leaf.parent as unknown as WorkspaceSplit) ?? null;
		while (node) {
			if (node.direction !== undefined) {
				if (!direction || node.direction === direction) return node;
			}
			if (!node.parent) break;
			node = (node.parent as unknown as WorkspaceSplit) ?? null;
		}
		return null;
	}

	/**
	 * 检验布局快照是否包含沉浸模式专属组件（如果是沉浸模式布局，绝不能作为普通模式快照保存或还原）
	 */
	private isImmersiveLayout(layout: unknown): boolean {
		if (!layout) return false;
		try {
			const json = typeof layout === 'string' ? layout : JSON.stringify(layout);
			return (
				json.includes('immersive-chapter-list') ||
				json.includes('immersive-chapter-list-view') ||
				json.includes(VIEW_TYPES.IMMERSIVE_CHAPTER_STATUS) ||
				json.includes('immersive-sticky-notes') ||
				json.includes('immersive-sticky-notes-view') ||
				json.includes('immersive-reference-view') ||
				json.includes('immersive-main-editor') ||
				json.includes('webnovel-immersive-slot')
			);
		} catch {
			return false;
		}
	}

	/**
	 * 切换沉浸模式状态（带并发互斥锁防刷）
	 */
	public async toggleImmersiveMode(): Promise<void> {
		if (this.isShuttingDownOrDestroyed || this.isTransitioning) {
			Logger.warn('[ImmersiveModeManager] 沉浸模式正在切换状态或正在卸载，忽略重复出入请求');
			return;
		}
		if (this.isImmersiveActive || this.sessionDocument.body.classList.contains('wn-immersive-mode-active')) {
			await this.exitImmersiveMode();
		} else {
			await this.enterImmersiveMode();
		}
	}

	/**
	 * 进入沉浸模式
	 */
	private async enterImmersiveMode(): Promise<void> {
		if (
			this.isShuttingDownOrDestroyed ||
			this.isTransitioning ||
			this.isImmersiveActive ||
			this.sessionDocument.body.classList.contains('wn-immersive-mode-active')
		) {
			return;
		}
		this.isTransitioning = true;
		this.clearPostExitFullscreenTimer();

		const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
		const wantsManuscript = Boolean(this.plugin.settings.immersive?.manuscriptModeEnabled && this.manuscriptManager);
		let entryFile: TFile | null = activeView?.file ?? null;
		let manuscriptRestorePos: PersistedManuscriptPosition | undefined;

		if (wantsManuscript && this.manuscriptManager) {
			const resolved = this.manuscriptManager.resolveEntryTarget(activeView?.file ?? null);
			if (!resolved) {
				showPluginNotice(t('immersive.manuscript-no-valid-chapter'));
				this.isTransitioning = false;
				return;
			}
			entryFile = resolved.file;
			manuscriptRestorePos = resolved.position;
		} else if (!activeView || !activeView.file) {
			showPluginNotice(t('immersive.please-open-chapter'));
			this.isTransitioning = false;
			return;
		}

		if (!entryFile) {
			showPluginNotice(t('immersive.please-open-chapter'));
			this.isTransitioning = false;
			return;
		}

		this.savedActiveFile = entryFile;
		const stayingOnSameViewFile = Boolean(activeView?.file && activeView.file.path === entryFile.path);
		const entryEditor = stayingOnSameViewFile ? activeView?.editor?.cm : undefined;
		const entryScrollSnapshot = stayingOnSameViewFile ? this.captureEditorScrollEffect(activeView ?? undefined) : undefined;
		const preserveTypewriter = Boolean(this.plugin.settings.immersive.typewriterEnabled || this.plugin.settings.editorTypewriter?.enabled);
		const ownerDocument = activeView?.containerEl?.ownerDocument || this.sessionDocument;
		this.immersiveDocument = ownerDocument;
		if (preserveTypewriter && stayingOnSameViewFile) entryEditor?.dispatch({ effects: preserveTypewriterViewport.of(null) });
		this.updateImmersiveNovelTitle(entryFile);

		const mobileMode = isMobile();
		this.sessionMode = mobileMode ? 'mobile' : 'desktop';

		try {
			// 0. 强制同步所有活跃悬浮便签到管理器，确保数据最新
			this.plugin.stickyNoteManager.syncActiveNotesToManager();
			await this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes());

			if (mobileMode) {
				this.currentMainWorkPath = this.referenceManager.getWorkPath(entryFile);
				this.referenceManager.migrateLegacyReference(entryFile);

				const mainLeaf = this.resolveMainEditorLeafForEntry(entryFile);
				this.activeMainLeaf = mainLeaf;
				this.preserveNormalWorkspace(mainLeaf);

				const currentState = typeof mainLeaf.getViewState === 'function' ? mainLeaf.getViewState() : null;
				const isAlreadyActiveSourceMarkdown =
					currentState?.type === 'markdown' &&
					currentState.state?.file === entryFile.path &&
					currentState.state?.mode === 'source';

				if (!isAlreadyActiveSourceMarkdown) {
					await mainLeaf.setViewState({
						type: 'markdown',
						state: { ...(currentState?.state || {}), file: entryFile.path, mode: 'source' },
						active: true
					});
				}
				mainLeaf.containerEl?.classList.add('wn-immersive-main-editor');
				this.searchSourceLeaf = mainLeaf;
				this.trackSearchSourceLeaf(mainLeaf);

				this.sessionDocument.body.classList.add('wn-immersive-mode-active', 'wn-immersive-mobile-active');
				if (this.plugin.settings.immersive.immersiveHideProperties) {
					this.sessionDocument.body.classList.add('wn-immersive-hide-properties');
				}
				if (this.plugin.settings.immersive.typewriterEnabled) {
					this.sessionDocument.body.classList.add('wn-typewriter-active');
					this.sessionDocument.body.setCssProps({ '--wn-typewriter-opacity': String(this.plugin.settings.immersive.typewriterUnfocusedOpacity ?? 0.4) });
				}

				if (this.isShuttingDownOrDestroyed) {
					throw new Error('Cancelled immersive entry during shutdown');
				}

				this.isImmersiveActive = true;
				const controller = new MobileImmersiveController({
					app: this.app,
					plugin: this.plugin,
					ownerDocument,
					getMainLeaf: () => this.getActiveSessionMainLeaf(),
					getMainView: () => this.getActiveSessionMainView(),
					getMainFile: () => this.getActiveSessionMainFile(),
					getCurrentWorkPath: () => this.currentMainWorkPath,
					onRequestExit: () => this.exitImmersiveMode(),
					onHandleManuscriptSettingChanged: enabled => this.handleManuscriptModeSettingChanged(enabled),
					onHandleManuscriptVisibleStatusesChanged: () => this.handleManuscriptVisibleStatusesChanged(),
					attachReferenceToolbar: (leaf) => this.attachReferenceToolbar(leaf),
					syncMobileWorkReference: (leaf, file, workPath) => this.queueReferenceOpen(leaf, file, workPath, false),
					invalidateReferenceLeaf: (leaf) => this.invalidateReferenceLeaf(leaf),
					restoreMainEditorFocus: () => this.restoreMainEditorFocus()
				});
				this.mobileController = controller;
				controller.mount();

				if (this.isShuttingDownOrDestroyed) {
					throw new Error('Cancelled immersive entry during shutdown');
				}

				const mainEditor = (this.activeMainLeaf?.view as MarkdownView | undefined)?.editor?.cm;
				if (mainEditor && mainEditor === entryEditor) {
					mainEditor.dispatch(entryScrollSnapshot ? { effects: entryScrollSnapshot } : {});
				} else {
					this.app.workspace.updateOptions();
					mainEditor?.dispatch({});
				}

				this.registerImmersiveEventListeners();

				if (wantsManuscript && this.activeMainLeaf) {
					if (this.isShuttingDownOrDestroyed) {
						throw new Error('Cancelled manuscript mount during shutdown');
					}
					const mounted = this.mountManuscriptController(this.activeMainLeaf, entryFile, manuscriptRestorePos);
					if (!mounted) {
						throw new Error('Failed to mount manuscript controller');
					}
					this.refreshImmersiveChapterListViews();
				}

				if (this.plugin.settings.immersive.pomodoroEnabled) {
					this.startPomodoroRound();
					this.startMobilePomodoroCheckTimer(ownerDocument);
				} else {
					this.resetPomodoro();
				}

				this.plugin.startTracking();
				controller.refreshTopBar();
				showPluginNotice(t('immersive.enter'));
				return;
			}

			// 1. 抓取当前整个工作区的快照（防污染：仅当当前布局非沉浸模式布局时保存）
			if (typeof this.app.workspace.getLayout === 'function') {
				const currentLayout = this.app.workspace.getLayout() as Record<string, unknown>;
				if (!this.isImmersiveLayout(currentLayout)) {
					this.savedLayout = currentLayout;
					// 持久化布局快照，防止异常退出导致不可恢复
					this.plugin.settings._savedImmersiveLayout = JSON.stringify(this.savedLayout);
					await this.plugin.saveSettings();
					await this.plugin.settingsManager.flush();
				} else {
					Logger.warn('[ImmersiveModeManager] 当前工作区已被沉浸模式污染，跳过快照抓取');
				}
			}

			// 1.1 显式抓取文件列表中所有文件夹当前的 collapsed 状态，防止被第三方插件重置
			this.savedFolderCollapsedState = {};
			const fileExplorerLeaf = this.app.workspace.getLeavesOfType('file-explorer')[0];
			if (fileExplorerLeaf && fileExplorerLeaf.view) {
				const view = fileExplorerLeaf.view as unknown as { fileItems?: Record<string, { collapsed?: boolean; file?: { path: string } }> };
				if (view.fileItems) {
					for (const [path, item] of Object.entries(view.fileItems)) {
						if (item && item.collapsed !== undefined) {
							this.savedFolderCollapsedState[path] = item.collapsed;
						}
					}
					Logger.info(`[ImmersiveModeManager] 已保存进入前的文件夹展开状态: ${Object.keys(this.savedFolderCollapsedState).length}`);
				}
			}

			// 2. 挂载全局沉浸 CSS 类名与 TopBar 顶栏（提前确定垂直高度空间，防止后续切分线下移）
			this.sessionDocument.body.classList.add('wn-immersive-mode-active');
			if (this.plugin.settings.immersive.immersiveHideProperties) {
				this.sessionDocument.body.classList.add('wn-immersive-hide-properties');
			}
			if (this.plugin.settings.immersive.typewriterEnabled) {
				this.sessionDocument.body.classList.add('wn-typewriter-active');
				this.sessionDocument.body.setCssProps({ '--wn-typewriter-opacity': String(this.plugin.settings.immersive.typewriterUnfocusedOpacity ?? 0.4) });
			}
			this.createTopBar();

			const fullscreenEntry = !ownerDocument.fullscreenElement
				? ownerDocument.documentElement.requestFullscreen().then(async () => {
					await lockKeyboardEscape();
				}).catch(() => {
					if (!ownerDocument.body.classList.contains('is-fullscreen')) {
						this.app.commands.executeCommandById('app:toggle-full-screen');
					}
				}) : lockKeyboardEscape();

			// 3. 在 100% 终态高度与宽度下构建 Leaf 排版（水平切分线直接 1:1 归位，零像素向下位移）
			await this.buildImmersiveLayout(this.savedActiveFile);

			// 4. 分屏重挂载可能清零滚动，必须在等待原生全屏之前恢复锚点，避免首屏闪回文首。
			const mainEditor = (this.activeMainLeaf?.view as MarkdownView | undefined)?.editor?.cm;
			if (mainEditor && mainEditor === entryEditor) {
				mainEditor.dispatch(entryScrollSnapshot ? { effects: entryScrollSnapshot } : {});
			} else {
				this.app.workspace.updateOptions();
				const currentActiveView = this.app.workspace.getActiveViewOfType(MarkdownView);
				currentActiveView?.editor?.cm?.dispatch({});
			}
			await fullscreenEntry;
			if (preserveTypewriter && mainEditor && mainEditor === entryEditor) {
				mainEditor.dispatch(entryScrollSnapshot ? { effects: entryScrollSnapshot } : {});
			}

			if (this.isShuttingDownOrDestroyed) {
				throw new Error('Cancelled immersive entry during shutdown');
			}

			this.registerImmersiveEventListeners();
			this.plugin.startTracking();

			this.isImmersiveActive = true;

			if (wantsManuscript && this.activeMainLeaf) {
				if (this.isShuttingDownOrDestroyed) {
					throw new Error('Cancelled manuscript mount during shutdown');
				}
				const mounted = this.mountManuscriptController(this.activeMainLeaf, entryFile, manuscriptRestorePos);
				if (!mounted) {
					throw new Error('Failed to mount manuscript controller');
				}
				this.refreshImmersiveChapterListViews();
			}

			if (this.plugin.settings.immersive.pomodoroEnabled) {
				this.startPomodoroRound();
			} else {
				this.resetPomodoro();
			}

			showPluginNotice(t('immersive.enter'));
		} catch (error) {
			Logger.error('[ImmersiveModeManager] 进入沉浸模式失败:', error);
			if (this.savedLayout && !this.preservedMainLeaf) {
				try {
					const ws = this.app.workspace as unknown as {
						changeLayout?: (layout: Record<string, unknown>) => Promise<void>;
						setLayout?: (layout: Record<string, unknown>) => Promise<void>;
					};
					if (typeof ws.changeLayout === 'function') {
						void ws.changeLayout(this.savedLayout);
					} else if (typeof ws.setLayout === 'function') {
						void ws.setLayout(this.savedLayout);
					}
				} catch (restoreErr) {
					Logger.error('[ImmersiveModeManager] 还原工作区失败:', restoreErr);
				}
			}
			this.cleanup();
			this.sanitizeNormalWorkspace(ownerDocument);
			const rafWin = ownerDocument.defaultView ?? window;
			this.cancelEntryFailureRaf();
			const rafId = rafWin.requestAnimationFrame(() => {
				if (this.entryFailureRaf?.id === rafId) {
					this.entryFailureRaf = null;
				}
				if (this.isShuttingDownOrDestroyed) return;
				this.app.workspace.updateOptions();
				const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (activeView?.editor?.cm) {
					activeView.editor.cm.dispatch({});
				}
			});
			this.entryFailureRaf = { ownerWindow: rafWin, id: rafId };
			showPluginNotice(t('immersive.enter-failed'));
		} finally {
			this.isTransitioning = false;
		}
	}

	/**
	 * 在非沉浸模式下，检测并兜底清理残留的沉浸专属视图（如工作区/侧边栏残留的沉浸章节列表）
	 */
	private clearPostExitFullscreenTimer(): void {
		if (!this.postExitFullscreenTimer) return;
		const { win, id } = this.postExitFullscreenTimer;
		this.postExitFullscreenTimer = null;
		if (typeof win.clearTimeout === 'function') {
			win.clearTimeout(id);
		}
	}

	private reconcilePostExitWindowFrame(
		ownerDocument: Document,
		ownerWindow: Window,
		hadDomFullscreen: boolean
	): void {
		// 强制刷新无边框标题栏布局与窗口控件绘制，避免开/关 DevTools 后退出全屏丢失右上角关闭按钮。
		const titlebar = ownerDocument.querySelector?.<HTMLElement>('.titlebar');
		if (titlebar) {
			void titlebar.offsetHeight;
		}
		if (typeof ownerWindow.dispatchEvent === 'function' && typeof Event === 'function') {
			ownerWindow.dispatchEvent(new Event('resize'));
		}
		if (!hadDomFullscreen || typeof ownerWindow.setTimeout !== 'function') return;
		this.clearPostExitFullscreenTimer();
		const id = ownerWindow.setTimeout(() => {
			this.postExitFullscreenTimer = null;
			if (
				!this.isImmersiveActive &&
				!this.isTransitioning &&
				!ownerDocument.fullscreenElement &&
				ownerDocument.body.classList.contains('is-fullscreen')
			) {
				this.app.commands.executeCommandById('app:toggle-full-screen');
				if (typeof ownerWindow.dispatchEvent === 'function' && typeof Event === 'function') {
					ownerWindow.dispatchEvent(new Event('resize'));
				}
			}
		}, 150);
		this.postExitFullscreenTimer = { win: ownerWindow, id };
	}

	public sanitizeNormalWorkspace(ownerDocument: Document = this.sessionDocument): void {
		if (this.isImmersiveActive) return;
		const immersiveViewTypes = [
			'immersive-chapter-list',
			'immersive-chapter-list-view',
			VIEW_TYPES.IMMERSIVE_CHAPTER_STATUS,
			'immersive-sticky-notes',
			'immersive-sticky-notes-view'
		];
		let detachedAny = false;
		for (const type of immersiveViewTypes) {
			const leaves = this.app.workspace.getLeavesOfType(type);
			for (const leaf of leaves) {
				try {
					leaf.detach();
					detachedAny = true;
				} catch (err) {
					Logger.error(`[ImmersiveModeManager] 清理残留沉浸视图 ${type} 失败:`, err);
				}
			}
		}

		// 深入检测所有 DOM 节点，拔除残存的沉浸布局标记
		if (ownerDocument.body && typeof ownerDocument.body.getElementsByClassName === 'function') {
			Array.from(ownerDocument.body.getElementsByClassName('wn-immersive-main-editor')).forEach(el => el.classList.remove('wn-immersive-main-editor'));
			Array.from(ownerDocument.body.getElementsByClassName('wn-immersive-reference-view')).forEach(el => el.classList.remove('wn-immersive-reference-view'));
			Array.from(ownerDocument.body.getElementsByClassName('is-immersive-slot-pending')).forEach(el => el.classList.remove('is-immersive-slot-pending'));
			Array.from(ownerDocument.body.getElementsByClassName('wn-immersive-region-collapsed')).forEach(el => el.classList.remove('wn-immersive-region-collapsed'));
			Array.from(ownerDocument.body.getElementsByClassName('wn-immersive-handle-hidden')).forEach(el => el.classList.remove('wn-immersive-handle-hidden'));
			Array.from(ownerDocument.body.getElementsByClassName('wn-immersive-restore-btn')).forEach(el => el.remove());
			Array.from(ownerDocument.body.getElementsByClassName('wn-immersive-collapse-btn')).forEach(el => el.remove());
		}

		if (detachedAny) {
			Logger.info('[ImmersiveModeManager] 已自动清理普通模式下的残留沉浸专属视图');
			const wsReq = this.app.workspace as unknown as { requestSaveLayout?: { run?: () => void } | (() => void) };
			if (typeof wsReq.requestSaveLayout === 'object' && wsReq.requestSaveLayout && typeof wsReq.requestSaveLayout.run === 'function') {
				wsReq.requestSaveLayout.run();
			} else if (typeof wsReq.requestSaveLayout === 'function') {
				wsReq.requestSaveLayout();
			}
		}
	}

	/**
	 * 退出沉浸模式并还原环境
	 */
	public async exitImmersiveMode(): Promise<void> {
		if (this.isTransitioning || (!this.isImmersiveActive && !this.sessionDocument.body.classList.contains('wn-immersive-mode-active'))) return;
		const wasMobileSession = this.sessionMode === 'mobile' || this.sessionDocument.body.classList.contains('wn-immersive-mobile-active');
		this.isTransitioning = true;
		this.isExiting = true;
		this.clearPostExitFullscreenTimer();
		this.layoutGeneration++;
		this.stopMobilePomodoroCheckTimer();

		if (this.manuscriptController) {
			await this.manuscriptController.teardownAsync().catch((err) => {
				Logger.warn('[ImmersiveModeManager] 退出沉浸模式时卸载原稿视图异常:', err);
			});
			this.manuscriptController = null;
		}
		await Promise.allSettled([this.mainReconcilePromise]);

		if (wasMobileSession) {
			const mainLeaf = this.getActiveSessionMainLeaf() ?? this.getMainEditorLeaf();
			const mainView = mainLeaf?.view as MarkdownView | undefined;
			const ownerDocument = mainLeaf?.containerEl?.ownerDocument || this.sessionDocument;
			const scrollSnapshot = this.captureEditorScrollEffect(mainView);
			const preserveTypewriter = Boolean(this.plugin.settings.immersive.typewriterEnabled || this.plugin.settings.editorTypewriter?.enabled);
			if (preserveTypewriter) {
				mainView?.editor?.cm?.dispatch({ effects: preserveTypewriterViewport.of(null) });
			}
			try {
				this.updateLastReferenceFilePath();
				if (this.mobileController) {
					await this.mobileController.teardownAsync();
					this.mobileController = null;
				}
				await this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes());
				this.plugin.stickyNoteManager.syncFloatingNotes();
			} catch (error) {
				Logger.error('[ImmersiveModeManager] 退出移动端沉浸模式时发生错误:', error);
				showPluginNotice(t('immersive.exit-warning'));
			} finally {
				this.plugin.stopTracking();
				await this.plugin.saveSettings().catch(() => {});
				await this.plugin.settingsManager.flush().catch(() => {});
				await this.referenceManager.flush().catch(() => {});
				// 在解除移动端数据隔离之前恢复主编辑器活动状态，防止 cleanup 后短暂回退到非主视图。
				const canRestoreMain = Boolean(mainLeaf && this.app.workspace.getLeavesOfType('markdown').includes(mainLeaf));
				if (canRestoreMain && mainLeaf) {
					this.app.workspace.setActiveLeaf(mainLeaf, { focus: false });
				}
				this.cleanup();
				this.sanitizeNormalWorkspace(ownerDocument);
				try {
					if (canRestoreMain && mainLeaf) {
						const editor = (mainLeaf.view as MarkdownView | undefined)?.editor;
						if (editor?.cm) {
							editor.cm.dispatch(scrollSnapshot ? { effects: scrollSnapshot } : {});
						}
					}
					this.app.workspace.updateOptions();
					this.plugin.mobileFloatingStats?.update();
				} finally {
					this.isTransitioning = false;
					this.isExiting = false;
				}
				showPluginNotice(t('immersive.exited'));
			}
			return;
		}

		// 布局还原会重建视图；在任何异步操作和 Leaf 卸载前保存主编辑区状态。
		// 活动视图可能是参考文档，不能据此选择退出后要恢复的章节。
		const mainLeaf = this.getMainEditorLeaf();
		const mainView = mainLeaf?.view as MarkdownView | undefined;
		const currentMainFile = mainView?.file || this.app.workspace.getActiveViewOfType(MarkdownView)?.file || this.savedActiveFile;
		const mainViewState = mainView?.getState?.() || {};
		const selections = mainView?.editor?.listSelections?.();
		const scroll = mainView?.editor?.getScrollInfo?.();
		const logicalScroll = mainView?.getEphemeralState?.().scroll;
		const ownerWindow = mainLeaf?.containerEl?.ownerDocument?.defaultView || window;
		const reuseWorkspace = !!mainLeaf && this.preservedMainLeaf === mainLeaf
			&& this.app.workspace.getLeavesOfType('markdown').includes(mainLeaf);
		const scrollSnapshot = reuseWorkspace ? this.captureEditorScrollEffect(mainView) : undefined;
		const preserveTypewriter = Boolean(this.plugin.settings.immersive.typewriterEnabled || this.plugin.settings.editorTypewriter?.enabled);
		if (reuseWorkspace && preserveTypewriter) {
			mainView?.editor?.cm?.dispatch({ effects: preserveTypewriterViewport.of(null) });
		}
		let restoredLeaf: WorkspaceLeaf | null = null;

		try {
			// 1. 记录参考文档区状态（普通退出不测量或覆盖面板尺寸，避免累积漂移）
			this.updateLastReferenceFilePath();
			await this.plugin.saveSettings();

			// 2. 卸载沉浸专属 Leaf 节点，避免残留在 DOM 中
			if (!reuseWorkspace && this.createdImmersiveLeaves.size > 0) {
				for (const leaf of this.createdImmersiveLeaves) {
					try {
						leaf.detach();
					} catch { /* ignored */ }
				}
				this.createdImmersiveLeaves.clear();
			}

			// 3. 还原普通模式布局快照
			let layoutToRestore = this.savedLayout;
			if (!layoutToRestore && this.plugin.settings._savedImmersiveLayout) {
				try {
					layoutToRestore = JSON.parse(this.plugin.settings._savedImmersiveLayout) as Record<string, unknown>;
				} catch {
					layoutToRestore = null;
				}
			}

			if (this.isImmersiveLayout(layoutToRestore)) {
				Logger.warn('[ImmersiveModeManager] 待还原的布局快照已被污染为沉浸布局，舍弃快照进行无痕清理');
				layoutToRestore = null;
			}

			if (layoutToRestore && !reuseWorkspace) {
				const ws = this.app.workspace as unknown as {
					changeLayout?: (layout: Record<string, unknown>) => Promise<void>;
					setLayout?: (layout: Record<string, unknown>) => Promise<void>;
				};
				if (typeof ws.changeLayout === 'function') {
					await ws.changeLayout(layoutToRestore);
				} else if (typeof ws.setLayout === 'function') {
					await ws.setLayout(layoutToRestore);
				}

				this.setTimeout(() => {
					const leaves = this.app.workspace.getLeavesOfType('file-explorer');
					leaves.forEach(leaf => {
						const view = leaf.view as unknown as {
							refresh?: () => void | Promise<void>;
							fileItems?: Record<string, { setCollapsed?: (collapsed: boolean) => Promise<void>; collapsed?: boolean }>;
						};
						if (view.fileItems && Object.keys(this.savedFolderCollapsedState).length > 0) {
							for (const [path, targetCollapsed] of Object.entries(this.savedFolderCollapsedState)) {
								const item = view.fileItems[path];
								if (item && item.setCollapsed && item.collapsed !== targetCollapsed) {
									void item.setCollapsed(targetCollapsed);
								}
							}
							Logger.info('[ImmersiveModeManager] 退出沉浸模式，已还原文件夹展开状态');
						}

						if (view && typeof view.refresh === 'function') {
							void Promise.resolve().then(() => view.refresh?.()).catch(() => {});
						}
					});

					if (this.plugin.fileExplorerPatcher) {
						this.plugin.fileExplorerPatcher.refreshAllExplorers();
					}
				}, 150);
			} else if (!reuseWorkspace) {
				Logger.warn('[ImmersiveModeManager] 退出时未找到保存的有效普通布局，跳过布局还原');
			}

			if (reuseWorkspace) {
				restoredLeaf = mainLeaf;
			} else if (currentMainFile) {
				const leaves = this.app.workspace.getLeavesOfType('markdown');
				restoredLeaf = leaves.find(leaf => mainLeaf?.id && leaf.id === mainLeaf.id)
					|| leaves.find(leaf => (leaf.view as MarkdownView).file?.path === currentMainFile.path)
					|| leaves.find(leaf => leaf.active) || leaves[0] || this.app.workspace.getLeaf(false);
				await restoredLeaf.loadIfDeferred?.();
				// 等待文件打开完成，避免异步 setViewState 在恢复光标/滚动后又将其重置。
				if (layoutToRestore || (restoredLeaf.view as MarkdownView).file?.path !== currentMainFile.path) {
					await restoredLeaf.setViewState({
						type: 'markdown',
						state: { ...mainViewState, file: currentMainFile.path },
						active: true
					});
				}
			}

			// 5. 反向同步便签
			await this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes());
			this.plugin.stickyNoteManager.syncFloatingNotes();
			this.plugin.stopTracking();

		} catch (error) {
			Logger.error('[ImmersiveModeManager] 退出沉浸模式时发生错误:', error);
			showPluginNotice(t('immersive.exit-warning'));
		} finally {
			this.plugin.settings._savedImmersiveLayout = null;
			await this.plugin.saveSettings().catch(() => {});
			await this.plugin.settingsManager.flush().catch(() => {});
			await this.referenceManager.flush().catch(() => {});
			// 同一任务中移除辅助区域、恢复原尺寸和普通样式，避免把中间布局绘制出来。
			unlockKeyboardEscape();
			const ownerDocument = mainLeaf?.containerEl?.ownerDocument || this.sessionDocument;
			const hadDomFullscreen = Boolean(ownerDocument.fullscreenElement);
			const fullscreenExit = hadDomFullscreen
				? ownerDocument.exitFullscreen().catch(() => {
					if (ownerDocument.body.classList.contains('is-fullscreen')) {
						this.app.commands.executeCommandById('app:toggle-full-screen');
					}
				}) : Promise.resolve();
			if (!hadDomFullscreen && ownerDocument.body.classList.contains('is-fullscreen')) {
				this.app.commands.executeCommandById('app:toggle-full-screen');
			}
			this.cleanup();
			const wsReq = this.app.workspace as unknown as { requestSaveLayout?: { run?: () => void } | (() => void) };
			if (typeof wsReq.requestSaveLayout === 'object' && wsReq.requestSaveLayout && typeof wsReq.requestSaveLayout.run === 'function') {
				wsReq.requestSaveLayout.run();
			} else if (typeof wsReq.requestSaveLayout === 'function') {
				wsReq.requestSaveLayout();
			}
			this.sanitizeNormalWorkspace(ownerDocument);
			if (reuseWorkspace && restoredLeaf) {
				try {
					const editor = (restoredLeaf.view as MarkdownView).editor;
					this.app.workspace.setActiveLeaf(restoredLeaf, { focus: false });
					if (editor.cm) {
						editor.cm.focus();
						// 同一个编辑器的滚动锚点随一次布局测量恢复，不再先回顶再反复修正。
						editor.cm.dispatch(scrollSnapshot ? { effects: scrollSnapshot } : {});
					} else {
						editor.focus();
					}
					await fullscreenExit;
					this.reconcilePostExitWindowFrame(ownerDocument, ownerWindow, hadDomFullscreen);
					if (editor.cm && scrollSnapshot) editor.cm.dispatch({ effects: scrollSnapshot });
				} finally {
					this.isTransitioning = false;
					this.isExiting = false;
				}
			} else {
				await fullscreenExit;
				this.reconcilePostExitWindowFrame(ownerDocument, ownerWindow, hadDomFullscreen);
				await new Promise<void>(resolve => ownerWindow.requestAnimationFrame(() => {
					this.app.workspace.updateOptions();
					const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
					if (activeView?.editor?.cm) {
						activeView.editor.cm.dispatch({});
					}
					resolve();
				}));
				try {
					if (restoredLeaf && (restoredLeaf.view as MarkdownView).file?.path === currentMainFile?.path) {
						const editor = (restoredLeaf.view as MarkdownView).editor;
						if (selections?.length) editor?.setSelections(selections);
						this.app.workspace.setActiveLeaf(restoredLeaf, { focus: true });
						editor?.focus();
						// 仅异常重建路径需要等待第三方内容加载后恢复正文位置。
						await new Promise<void>(resolve => ownerWindow.requestAnimationFrame(() => {
							if (scroll) editor?.scrollTo(scroll.left, scroll.top);
							resolve();
						}));
						if (typeof logicalScroll === 'number' && Number.isFinite(logicalScroll)) {
							await this.restoreLogicalScroll(restoredLeaf.view as MarkdownView, logicalScroll, scroll?.left ?? 0);
						}
					}
				} catch (error) {
					Logger.warn('[ImmersiveModeManager] 恢复退出后的编辑器状态失败:', error);
				} finally {
					this.isTransitioning = false;
					this.isExiting = false;
				}
			}
			showPluginNotice(t('immersive.exited'));
		}
	}

	/** 用屏幕上真实可见的文字和偏移量作锚点，避免留白变化或旧进度缓存带来累计偏移。 */
	private captureEditorScrollEffect(view: MarkdownView | undefined): StateEffect<unknown> | undefined {
		const cm = view?.editor?.cm;
		if (!this.isImmersiveActive) this.entryScrollAnchor = null;
		if (!cm) return undefined;
		if (cm.scrollDOM?.clientHeight && cm.scrollDOM.scrollTop > 0 && cm.posAtCoords && cm.coordsAtPos && cm.contentDOM) {
			const viewport = cm.scrollDOM.getBoundingClientRect();
			const entry = this.entryScrollAnchor;
			// 宽度变化可能把同一字符重排到更早的行首；未滚动或编辑时沿用原字符，避免往返累积偏移。
			if (this.isImmersiveActive && entry?.view === cm && cm.state?.doc === entry.doc) {
				const coords = cm.coordsAtPos(entry.position);
				if (coords && Math.abs(coords.top - viewport.top - entry.yMargin) <= 1) return entry.effect;
			}
			const position = cm.posAtCoords({
				x: Math.max(viewport.left, cm.contentDOM.getBoundingClientRect().left) + 2,
				y: viewport.top + Math.min(cm.defaultLineHeight || 24, cm.scrollDOM.clientHeight / 2)
			});
			const coords = position === null ? null : cm.coordsAtPos(position);
			if (position !== null && coords) {
				const yMargin = Math.max(0, coords.top - viewport.top);
				const effect = EditorView.scrollIntoView(position, { y: 'start', yMargin });
				if (!this.isImmersiveActive && cm.state?.doc) {
					this.entryScrollAnchor = { view: cm, doc: cm.state.doc, position, yMargin, effect };
				}
				return effect;
			}
		}
		return cm.scrollSnapshot?.();
	}

	/** 等 Banner 等异步内容排版稳定后，按正文位置恢复，避免首次测量的像素偏差。 */
	private async restoreLogicalScroll(view: MarkdownView, logicalScroll: number, left: number): Promise<void> {
		const cm = view.editor?.cm;
		if (!cm?.scrollDOM) return;
		const ownerWindow = cm.dom.ownerDocument?.defaultView || window;
		const filePath = view.file?.path;
		const doc = cm.state?.doc;
		let cancelled = false;
		const cancel = () => { cancelled = true; };
		const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
		for (const event of events) cm.dom.addEventListener(event, cancel, { capture: true, passive: true });
		try {
			let previousGeometry = '';
			let stableSamples = 0;
			// 连续 150ms 几何稳定再恢复；持续加载时最多等 1 秒，避免无限等待。
			for (let attempt = 0; attempt < 20 && stableSamples < 3; attempt++) {
				await new Promise<void>(resolve => ownerWindow.setTimeout(resolve, 50));
				if (cancelled || view.file?.path !== filePath || cm.state?.doc !== doc) return;
				const geometry = [cm.contentHeight, cm.scrollDOM.scrollHeight, cm.scrollDOM.clientWidth,
					cm.scrollDOM.clientHeight, cm.documentPadding.top, cm.documentPadding.bottom].join(',');
				stableSamples = geometry === previousGeometry ? stableSamples + 1 : 0;
				previousGeometry = geometry;
			}
			view.setEphemeralState({ scroll: logicalScroll });
			view.editor.scrollTo(left, null);
		} finally {
			for (const event of events) cm.dom.removeEventListener(event, cancel, true);
		}
	}

	private isRetainedPreservedLeaf(leaf: WorkspaceLeaf): boolean {
		let el: HTMLElement | null = leaf.containerEl;
		while (el) {
			if (this.preservedBranches.has(el)) return true;
			el = el.parentElement;
		}
		return false;
	}

	/** 暂时隐藏主编辑器之外的普通分支，沿用原 Leaf、编辑器和第三方插件 DOM。 */
	private preserveNormalWorkspace(mainLeaf: WorkspaceLeaf): void {
		this.restoreNormalWorkspace();
		this.rememberBackgroundScrollPositions(mainLeaf);
		this.preservedMainLeaf = mainLeaf;
		let item = mainLeaf as unknown as PreservedWorkspaceItem;
		let parent = item.parent;
		while (parent?.children) {
			for (const child of parent.children) {
				if (!this.preservedDimensions.has(child)) {
					const style = child.containerEl?.style;
					this.preservedDimensions.set(child, {
						size: child.size,
						styles: style ? { width: style.width || '', height: style.height || '', flex: style.flex || '',
							'flex-grow': style.flexGrow || '', 'flex-basis': style.flexBasis || '' } : undefined
					});
				}
				if (child !== item && child.containerEl) {
					child.containerEl.classList.add('wn-immersive-preserved-branch');
					this.preservedBranches.add(child.containerEl);
					for (const handle of [child.containerEl.previousElementSibling, child.containerEl.nextElementSibling]) {
						if (handle?.classList.contains('workspace-leaf-resize-handle')) {
							handle.classList.add('wn-immersive-preserved-branch');
							this.preservedBranches.add(handle as HTMLElement);
						}
					}
				}
			}
			if (parent === (this.app.workspace.rootSplit as unknown as PreservedWorkspaceItem)) break;
			item = parent;
			parent = parent.parent;
		}
	}

	private restoreNormalWorkspace(): void {
		for (const element of this.preservedBranches) element.classList.remove('wn-immersive-preserved-branch');
		this.preservedBranches.clear();
		for (const [item, state] of this.preservedDimensions) {
			item.size = state.size;
			if (typeof state.size === 'number') item.setDimension?.(state.size);
			if (state.styles) item.containerEl?.setCssProps(state.styles);
		}
		this.preservedDimensions.clear();
		this.preservedMainLeaf = null;
	}

	private getImmersiveSplitChildren(split: WorkspaceSplit): WorkspaceItem[] {
		return split.children.filter(child => !child.containerEl || !this.preservedBranches.has(child.containerEl));
	}

	/** 隐藏编辑器的 scrollTop 是 0，必须使用视图保存的正文位置，并保留到标签重新显示。 */
	private rememberBackgroundScrollPositions(mainLeaf: WorkspaceLeaf): void {
		const ownerDocument = mainLeaf.containerEl?.ownerDocument;
		for (const leaf of this.backgroundScrollPositions.keys()) {
			if (leaf.containerEl?.ownerDocument !== ownerDocument) this.discardBackgroundScroll(leaf);
		}
		this.pruneBackgroundScrollPositions();
		this.discardBackgroundScroll(mainLeaf);
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			if (leaf === mainLeaf || this.createdImmersiveLeaves.has(leaf) || this.backgroundScrollPositions.has(leaf)) continue;
			if (leaf.containerEl?.ownerDocument !== ownerDocument) continue;
			const view = leaf.view as MarkdownView;
			const scroll = view.getEphemeralState?.().scroll;
			if (view.file && typeof scroll === 'number' && Number.isFinite(scroll)) {
				const target = leaf.containerEl;
				const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
				const onUserIntent = () => {
					if (this.isImmersiveActive || this.isTransitioning) return;
					this.discardBackgroundScroll(leaf);
				};
				let cleanup: (() => void) | undefined;
				if (target && typeof target.addEventListener === 'function') {
					for (const event of events) target.addEventListener(event, onUserIntent, { capture: true, passive: true });
					cleanup = () => {
						for (const event of events) target.removeEventListener(event, onUserIntent, true);
					};
				}
				this.backgroundScrollPositions.set(leaf, { view, filePath: view.file.path, scroll, ownerDocument, cleanup });
			}
		}
		if (this.backgroundScrollPositions.size && !this.backgroundScrollLeafRef) {
			this.backgroundScrollLeafRef = this.app.workspace.on('active-leaf-change', leaf => {
				this.cancelBackgroundScrollFrame();
				if (!leaf || this.isImmersiveActive || this.isTransitioning) return;
				this.pruneBackgroundScrollPositions();
				const position = this.backgroundScrollPositions.get(leaf);
				if (!position) return;
				const ownerWindow = leaf.containerEl?.ownerDocument?.defaultView || window;
				const id = ownerWindow.requestAnimationFrame(() => {
					this.backgroundScrollFrame = null;
					if (this.isImmersiveActive || this.isTransitioning || this.app.workspace.getActiveViewOfType(MarkdownView) !== position.view) return;
					if (this.backgroundScrollPositions.get(leaf) !== position || leaf.view !== position.view || position.view.file?.path !== position.filePath) return;
					if (leaf.containerEl?.ownerDocument !== position.ownerDocument) {
						this.discardBackgroundScroll(leaf);
						return;
					}
					// 在原生标签切换和聚焦完成后恢复滚动，不改光标、不重新抢焦点。
					position.view.setEphemeralState({ scroll: position.scroll });
					// 阅读进度插件还可能延迟恢复旧值，短暂确认一次；用户操作立即放弃自动恢复。
					const timer = ownerWindow.setTimeout(() => {
						this.backgroundScrollFrame = null;
						if (this.isImmersiveActive || this.isTransitioning || this.app.workspace.getActiveViewOfType(MarkdownView) !== position.view) return;
						if (this.backgroundScrollPositions.get(leaf) !== position || leaf.view !== position.view || position.view.file?.path !== position.filePath) return;
						if (leaf.containerEl?.ownerDocument !== position.ownerDocument) {
							this.discardBackgroundScroll(leaf);
							return;
						}
						position.view.setEphemeralState({ scroll: position.scroll });
						this.discardBackgroundScroll(leaf);
					}, 60);
					this.backgroundScrollFrame = { leaf, ownerWindow, id: 0, timer };
				});
				this.backgroundScrollFrame = { leaf, ownerWindow, id };
			});
			this.backgroundScrollLayoutRef = this.app.workspace.on('layout-change', () => {
				if (!this.isTransitioning) this.pruneBackgroundScrollPositions();
			});
		}
	}

	private discardBackgroundScroll(leaf: WorkspaceLeaf): void {
		const position = this.backgroundScrollPositions.get(leaf);
		if (!position) return;
		position.cleanup?.();
		this.cancelBackgroundScrollFrame(leaf);
		this.backgroundScrollPositions.delete(leaf);
		if (!this.backgroundScrollPositions.size) this.releaseBackgroundScrollTracking();
	}

	private pruneBackgroundScrollPositions(): void {
		const leaves = new Set(this.app.workspace.getLeavesOfType('markdown'));
		for (const [leaf, position] of this.backgroundScrollPositions) {
			if (!leaves.has(leaf) || leaf.view !== position.view || position.view.file?.path !== position.filePath
				|| leaf.containerEl?.ownerDocument !== position.ownerDocument) {
				this.discardBackgroundScroll(leaf);
			}
		}
		if (!this.backgroundScrollPositions.size) this.releaseBackgroundScrollTracking();
	}

	private releaseBackgroundScrollTracking(): void {
		if (this.backgroundScrollLeafRef) this.app.workspace.offref(this.backgroundScrollLeafRef);
		if (this.backgroundScrollLayoutRef) this.app.workspace.offref(this.backgroundScrollLayoutRef);
		this.backgroundScrollLeafRef = null;
		this.backgroundScrollLayoutRef = null;
		this.cancelBackgroundScrollFrame();
	}

	private cancelBackgroundScrollFrame(forLeaf?: WorkspaceLeaf): void {
		if (this.backgroundScrollFrame) {
			if (forLeaf && this.backgroundScrollFrame.leaf !== forLeaf) return;
			this.backgroundScrollFrame.ownerWindow.cancelAnimationFrame(this.backgroundScrollFrame.id);
			if (this.backgroundScrollFrame.timer !== undefined) this.backgroundScrollFrame.ownerWindow.clearTimeout(this.backgroundScrollFrame.timer);
			this.backgroundScrollFrame = null;
		}
	}

	public cleanup(): void {
		const wasMobileSession = this.sessionMode === 'mobile';
		this.manuscriptController?.unmountSync();
		this.manuscriptController = null;
		this.mobileController?.unmountSync();
		this.mobileController = null;
		this.isProgrammaticMainOpen = false;
		this.closeTypewriterQuickModal();
		this.clearRegionControls();
		this.layoutGeneration++;
		this.referenceSwitchSeq++;
		this.leafOperationQueues.clear();
		this.lastReferenceLeaf = null;
		if (this.activeSearchModal) {
			try {
				this.activeSearchModal.close();
			} catch { /* ignored */ }
			this.activeSearchModal = null;
			this.activeSearchModalLeaf = null;
		}
		this.removeReferenceToolbars();
		this.clearSearchSourceTracking();

		this.unregisterImmersiveEventListeners();

		if (this.updateInterval !== null) {
			const intervalWin = this.updateIntervalWindow ?? this.sessionDocument.defaultView ?? window;
			intervalWin.clearInterval(this.updateInterval);
			this.updateInterval = null;
			this.updateIntervalWindow = null;
		}
		this.cancelEntryFailureRaf();
		for (const timer of this.pendingTimers) {
			window.clearTimeout(timer);
		}
		this.pendingTimers.clear();

		this.stopMobilePomodoroCheckTimer();
		this.resetPomodoro();
		this.activeMainLeaf = null;

		// 强制解绑并卸载沉浸专属 Leaf 节点
		for (const leaf of this.createdImmersiveLeaves) {
			try {
				leaf.detach();
			} catch { /* ignored */ }
		}
		this.createdImmersiveLeaves.clear();
		this.restoreNormalWorkspace();
		this.sessionDocument.body.classList.remove('wn-immersive-mode-active');
		this.sessionDocument.body.classList.remove('wn-immersive-mobile-active');
		this.sessionDocument.body.classList.remove('wn-immersive-hide-properties');
		this.sessionDocument.body.classList.remove('wn-typewriter-active');
		this.sessionDocument.body.setCssProps({ '--wn-typewriter-opacity': 'unset' });

		// 清除 DOM 中所有关联沉浸模式的类名残留
		if (this.sessionDocument.body && typeof this.sessionDocument.body.getElementsByClassName === 'function') {
			Array.from(this.sessionDocument.body.getElementsByClassName('wn-immersive-main-editor')).forEach(el => el.classList.remove('wn-immersive-main-editor'));
			Array.from(this.sessionDocument.body.getElementsByClassName('wn-immersive-reference-view')).forEach(el => el.classList.remove('wn-immersive-reference-view'));
			Array.from(this.sessionDocument.body.getElementsByClassName('is-immersive-slot-pending')).forEach(el => el.classList.remove('is-immersive-slot-pending'));
			Array.from(this.sessionDocument.body.getElementsByClassName('wn-immersive-region-collapsed')).forEach(el => el.classList.remove('wn-immersive-region-collapsed'));
			Array.from(this.sessionDocument.body.getElementsByClassName('wn-immersive-handle-hidden')).forEach(el => el.classList.remove('wn-immersive-handle-hidden'));
			Array.from(this.sessionDocument.body.getElementsByClassName('wn-immersive-restore-btn')).forEach(el => el.remove());
			Array.from(this.sessionDocument.body.getElementsByClassName('wn-immersive-collapse-btn')).forEach(el => el.remove());
		}

		this.removeTopBar();

		if (!wasMobileSession) {
			unlockKeyboardEscape();
		}

		this.isImmersiveActive = false;
		this.sessionMode = null;
		this.isExiting = false;
		this.savedLayout = null;
		this.savedActiveFile = null;
		this.entryScrollAnchor = null;

		this.activeTopLeaf = null;
		this.activeLeftLeaf = null;
		this.activeRightLeaf = null;
		this.activeBottomLeaf = null;
		// 后台视图仍可能不可测量：先恢复其原生滚动记录，激活时再确保最终位置。
		this.pruneBackgroundScrollPositions();
		for (const position of this.backgroundScrollPositions.values()) {
			position.view.setEphemeralState({ scroll: position.scroll });
		}
		this.immersiveDocument = null;
	}

	private resolveMainEditorLeafForEntry(activeFile: TFile): WorkspaceLeaf {
		const { workspace } = this.app;
		const markdownLeaves = workspace.getLeavesOfType('markdown');
		const activeMarkdownView = workspace.getActiveViewOfType(MarkdownView);
		const found = markdownLeaves.find(l => l.view === activeMarkdownView && activeMarkdownView?.file?.path === activeFile.path)
			|| markdownLeaves.find(l => (l.view as MarkdownView)?.file?.path === activeFile.path && l.active)
			|| markdownLeaves.find(l => (l.view as MarkdownView)?.file?.path === activeFile.path)
			|| markdownLeaves.find(l => l.active)
			|| markdownLeaves[0];
		return found ?? workspace.getLeaf(true);
	}

	/**
	 * 动态构建沉浸模式布局
	 */
	private async buildImmersiveLayout(activeFile: TFile): Promise<void> {
		const { workspace } = this.app;
		const immersive = this.plugin.settings.immersive;
		const currentGeneration = this.layoutGeneration;

		this.currentMainWorkPath = this.referenceManager.getWorkPath(activeFile);
		this.referenceManager.migrateLegacyReference(activeFile);

		// 1. 寻找当前主编辑器
		const mainLeaf = this.resolveMainEditorLeafForEntry(activeFile);
		this.activeMainLeaf = mainLeaf;

		// 1.1 保留普通工作区树，只隐藏其他分支，退出无需 changeLayout 重建编辑器。
		this.preserveNormalWorkspace(mainLeaf);

		// 1.2 检查主编辑器状态，若已是目标文件的源码 Markdown 视图则避免重复 setViewState
		const currentState = typeof mainLeaf.getViewState === 'function' ? mainLeaf.getViewState() : null;
		const isAlreadyActiveSourceMarkdown =
			currentState?.type === 'markdown' &&
			currentState.state?.file === activeFile.path &&
			currentState.state?.mode === 'source';

		if (!isAlreadyActiveSourceMarkdown) {
			await mainLeaf.setViewState({
				type: "markdown",
				state: { ...(currentState?.state || {}), file: activeFile.path, mode: 'source' },
				active: true
			});
		}
		mainLeaf.containerEl?.classList.add('wn-immersive-main-editor');
		this.searchSourceLeaf = mainLeaf;
		this.trackSearchSourceLeaf(mainLeaf);

		const pendingMounts: Array<{ leaf: WorkspaceLeaf; viewType: string }> = [];
		const pendingSizes: Array<{ split: WorkspaceSplit; sizes: number[] }> = [];

		const createSlotSkeleton = (
			slots: string[],
			direction: 'vertical' | 'horizontal',
			before: boolean,
			size: number,
			internalSizes: number[]
		): WorkspaceLeaf | null => {
			if (!slots || slots.length === 0) return null;
			const firstLeaf = workspace.createLeafBySplit(mainLeaf, direction, before);
			this.createdImmersiveLeaves.add(firstLeaf);

			const parentSplit = this.getParentSplit(mainLeaf);
			if (parentSplit && parentSplit.children) {
				const children = this.getImmersiveSplitChildren(parentSplit);
				// 获取同级 children 的数量并立即预设置 child.size，避免后续 Layout 二次重排卡顿
				const childCount = children.length;
				if (childCount === 2) {
					const size0 = before ? size : 100 - size;
					const size1 = before ? 100 - size : size;
					children[0].size = size0;
					children[1].size = size1;
					pendingSizes.push({ split: parentSplit, sizes: [size0, size1] });
				} else if (childCount === 3) {
					// 只有在左右两侧都有时才会出现 childCount 3
					let otherSize = 0;
					if (direction === 'horizontal') {
						otherSize = before ? immersive.immersiveBottomSize : immersive.immersiveTopSize;
					} else {
						otherSize = before ? immersive.immersiveRightSize : immersive.immersiveLeftSize;
					}
					const centerSize = 100 - size - otherSize;
					const sizes = before ? [size, centerSize, otherSize] : [otherSize, centerSize, size];
					for (let idx = 0; idx < children.length && idx < sizes.length; idx++) {
						children[idx].size = sizes[idx];
					}
					pendingSizes.push({ split: parentSplit, sizes });
				}
			}

			const slotOrientationClass = direction === 'horizontal'
				? 'webnovel-immersive-slot-horizontal'
				: 'webnovel-immersive-slot-vertical';
			let currentLeaf = firstLeaf;

			for (let i = 0; i < slots.length; i++) {
				const viewType = slots[i];
				if (i > 0) {
					// 内部切分使用与外部相反的切割方向
					const internalDir = direction === 'vertical' ? 'horizontal' : 'vertical';
					currentLeaf = workspace.createLeafBySplit(currentLeaf, internalDir, false);
					this.createdImmersiveLeaves.add(currentLeaf);
				}
				currentLeaf.containerEl?.classList.add(slotOrientationClass);
				currentLeaf.containerEl?.classList.add('is-immersive-slot-pending');
				if (viewType === 'reference-view') {
					currentLeaf.containerEl?.classList.add('wn-immersive-reference-view');
					this.trackSearchSourceLeaf(currentLeaf);
				}

				pendingMounts.push({ leaf: currentLeaf, viewType });
			}

			if (slots.length > 1) {
				const internalDir = direction === 'vertical' ? 'horizontal' : 'vertical';
				const internalSplit = this.getParentSplit(currentLeaf, internalDir);
				if (internalSplit && internalSplit.children && internalSplit.children.length === slots.length) {
					let finalInternalSizes = internalSizes;
					if (!finalInternalSizes || finalInternalSizes.length !== slots.length) {
						const avg = 100 / slots.length;
						finalInternalSizes = new Array<number>(slots.length).fill(avg);
					}
					for (let idx = 0; idx < internalSplit.children.length && idx < finalInternalSizes.length; idx++) {
						internalSplit.children[idx].size = finalInternalSizes[idx];
					}
					pendingSizes.push({ split: internalSplit, sizes: finalInternalSizes });
				}
			}

			return firstLeaf;
		};

		// 动态构建分屏骨架：空槽不创建，主编辑区自动贴边
		// 先切上下，再切左右
		this.activeTopLeaf = createSlotSkeleton(immersive.immersiveTopSlots, 'horizontal', true, immersive.immersiveTopSize, immersive.immersiveTopInternalSizes);
		this.activeBottomLeaf = createSlotSkeleton(immersive.immersiveBottomSlots, 'horizontal', false, immersive.immersiveBottomSize, immersive.immersiveBottomInternalSizes);
		this.activeLeftLeaf = createSlotSkeleton(immersive.immersiveLeftSlots, 'vertical', true, immersive.immersiveLeftSize, immersive.immersiveLeftInternalSizes);
		this.activeRightLeaf = createSlotSkeleton(immersive.immersiveRightSlots, 'vertical', false, immersive.immersiveRightSize, immersive.immersiveRightInternalSizes);

		// 1.3 解析各区域分支并应用初始折叠与隐藏状态
		this.resolveRegionBranches();

		// 2. 确定性应用并等待分屏尺寸固化（在视图挂载前完成外层几何稳定）
		await this.applySplitSizes(pendingSizes);

		this.applyAuxiliaryRegionsVisibility();

		// 3. 确保主编辑器聚焦
		workspace.setActiveLeaf(mainLeaf, { focus: true });
		this.searchSourceLeaf = mainLeaf;

		// 4. 在主编辑器就绪后，按代次异步分批挂载各辅助面板内容
		this.scheduleAuxiliaryMounts(pendingMounts, currentGeneration);
	}

	/**
	 * 确定性应用并固化分屏与面板比例（清除固定像素与 flex 残留，采用 Obsidian 原生 setDimension 百分比语义）
	 */
	private async applySplitSizes(pendingSizes: Array<{ split: WorkspaceSplit; sizes: number[] }>): Promise<void> {
		if (!pendingSizes.length) return;

		for (const { split, sizes } of pendingSizes) {
			if (!split || !split.children) continue;
			const children = this.getImmersiveSplitChildren(split);
			const childCount = Math.min(children.length, sizes.length);
			for (let i = 0; i < childCount; i++) {
				const child = children[i];
				if (!child) continue;

				const childEl = child.containerEl;
				if (childEl) {
					if (typeof split.unsetElSize === 'function') {
						split.unsetElSize(childEl);
					}
					if (typeof childEl.setCssStyles === 'function') {
						childEl.setCssStyles({ width: '', height: '', flex: '' });
					}
				}

				child.size = sizes[i];
				if (typeof child.setDimension === 'function') {
					child.setDimension(sizes[i]);
				}
			}
		}
	}

	private yieldToMain(): Promise<void> {
		return new Promise<void>((resolve) => {
			if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
				window.setTimeout(resolve, 0);
			} else {
				resolve();
			}
		});
	}

	/**
	 * 在主编辑区和分屏骨架就绪后，按代次以至多 2 个并发分批调度辅助视图挂载
	 */
	private scheduleAuxiliaryMounts(pendingMounts: Array<{ leaf: WorkspaceLeaf; viewType: string }>, generation: number): void {
		if (!pendingMounts.length) return;

		const mountAll = async () => {
			const BATCH_SIZE = 2;
			const includesReferenceView = pendingMounts.some(({ viewType }) => viewType === 'reference-view');

			const mountLeaf = async ({ leaf, viewType }: { leaf: WorkspaceLeaf; viewType: string }): Promise<void> => {
				if (generation !== this.layoutGeneration || this.isExiting || !this.createdImmersiveLeaves.has(leaf)) {
					return;
				}

				try {
					if (viewType === 'reference-view') {
						const state: Record<string, string> = { mode: 'preview' };
						const refPath = this.referenceManager.getReferenceFilePath(this.currentMainWorkPath);
						if (refPath) {
							state.file = refPath;
						}
						const sequence = (this.leafSwitchSeqs.get(leaf) ?? 0) + 1;
						this.leafSwitchSeqs.set(leaf, sequence);
						const previous = this.leafOperationQueues.get(leaf) ?? Promise.resolve();
						const restoration = previous.catch(() => {}).then(async () => {
							if (generation !== this.layoutGeneration || this.isExiting || sequence !== this.leafSwitchSeqs.get(leaf)) return;
							await leaf.setViewState(refPath ? { type: 'markdown', state } : { type: 'empty' });
							if (generation === this.layoutGeneration && !this.isExiting && sequence === this.leafSwitchSeqs.get(leaf)) {
								this.attachReferenceToolbar(leaf);
							}
						});
						this.leafOperationQueues.set(leaf, restoration);
						try {
							await restoration;
						} finally {
							if (this.leafOperationQueues.get(leaf) === restoration) this.leafOperationQueues.delete(leaf);
						}
					} else {
						await leaf.setViewState({ type: viewType });
						await leaf.loadIfDeferred?.();
					}
				} catch (mountErr) {
					Logger.error(`[ImmersiveModeManager] 挂载沉浸辅助视图 ${viewType} 失败:`, mountErr);
				} finally {
					if (generation === this.layoutGeneration && !this.isExiting && this.createdImmersiveLeaves.has(leaf)) {
						leaf.containerEl?.classList.remove('is-immersive-slot-pending');
					}
				}
			};

			for (let i = 0; i < pendingMounts.length; i += BATCH_SIZE) {
				// 批次间出让执行栈，确保主编辑器与用户交互获得响应窗口
				await this.yieldToMain();

				if (generation !== this.layoutGeneration || this.isExiting) {
					return;
				}

				const batch = pendingMounts.slice(i, i + BATCH_SIZE);
				await Promise.all(batch.map(item => mountLeaf(item)));

				if (generation !== this.layoutGeneration || this.isExiting) {
					return;
				}
			}

			if (includesReferenceView) {
				this.app.workspace.trigger('webnovel:immersive-reference-ready');
			}
		};

		void mountAll();
	}

	/**
	 * 创建顶部仪表盘
	 */
	private createTopBar(): void {
		if (this.topBarEl) return;

		this.topBarEl = createDiv();
		this.topBarEl.id = 'immersive-top-bar';
		this.topBarEl.className = 'wn-immersive-top-bar';

		const leftDiv = this.topBarEl.createDiv({ cls: 'wn-immersive-top-bar-left' });
		leftDiv.createSpan({ cls: 'wn-novel-title', text: this.immersiveNovelTitle });

		const centerDiv = this.topBarEl.createDiv({ cls: 'wn-immersive-top-bar-center' });

		const rightDiv = this.topBarEl.createDiv({ cls: 'wn-immersive-top-bar-right' });
		const exitBtn = rightDiv.createEl('button', { cls: 'wn-immersive-exit-btn', text: t('immersive.exit-btn') });
		exitBtn.addEventListener('click', () => { void this.exitImmersiveMode(); });

		this.topBarStatsEls = {
			totalTime: centerDiv.createSpan({ cls: 'wn-stat-item' }),
			focusTime: centerDiv.createSpan({ cls: 'wn-stat-item focus' }),
			slackTime: centerDiv.createSpan({ cls: 'wn-stat-item slack' }),
			chapterProgress: centerDiv.createSpan({ cls: 'wn-stat-item' }),
			dailyProgress: centerDiv.createSpan({ cls: 'wn-stat-item' }),
			taskProgress: centerDiv.createSpan({ cls: 'wn-stat-item' }),
			sessionWords: centerDiv.createSpan({ cls: 'wn-stat-item' }),
			sessionSpeed: centerDiv.createSpan({ cls: 'wn-stat-item' }),
			currentTime: centerDiv.createSpan({ cls: 'wn-stat-item' })
		};

		this.topBarStatStates = {};
		for (const [key, el] of Object.entries(this.topBarStatsEls)) {
			el.hide();
			this.topBarStatStates[key] = { shown: false, text: '' };
		}
		this.lastManuscriptControlShown = true;
		this.lastTypewriterControlsShown = true;

		const manuscriptWrapper = centerDiv.createDiv({ cls: 'wn-stat-item wn-immersive-manuscript-toggle' });
		const manuscriptLabel = t('immersive.manuscript-toggle-label');
		manuscriptWrapper.createSpan({ cls: 'wn-immersive-manuscript-toggle-label', text: manuscriptLabel });
		const manuscriptToggle = new ToggleComponent(manuscriptWrapper);
		manuscriptToggle.toggleEl.setAttribute('aria-label', manuscriptLabel);
		this.manuscriptControlsEl = manuscriptWrapper;
		this.manuscriptToggle = manuscriptToggle
			.setValue(Boolean(this.plugin.settings.immersive.manuscriptModeEnabled))
			.onChange(async (value) => {
				if (this.manuscriptToggle !== manuscriptToggle || !this.isImmersiveSessionActive()) return;
				manuscriptToggle.setDisabled(true);
				this.plugin.settings.immersive.manuscriptModeEnabled = value;
				try {
					await this.handleManuscriptModeSettingChanged(value);
					await this.plugin.saveSettings();
					if (!this.plugin.settings.immersive.manuscriptModeEnabled) {
						this.closeManuscriptQuickModal();
					}
				} catch (error) {
					Logger.error('[ImmersiveModeManager] Failed to change manuscript mode:', error);
				} finally {
					if (this.manuscriptToggle === manuscriptToggle) {
						manuscriptToggle.setValue(Boolean(this.plugin.settings.immersive.manuscriptModeEnabled));
						manuscriptToggle.setDisabled(false);
					}
					this.updateManuscriptGearVisibility();
				}
			});

		const manuscriptGearBtn = manuscriptWrapper.createEl('button', {
			cls: 'clickable-icon wn-immersive-manuscript-settings-btn',
			type: 'button',
			attr: {
				'aria-label': t('immersive.manuscript-settings-tooltip')
			}
		});
		setIcon(manuscriptGearBtn, 'settings');
		manuscriptGearBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.openManuscriptQuickModal();
		});
		this.manuscriptGearBtn = manuscriptGearBtn;
		this.updateManuscriptGearVisibility();

		// 在中间数据栏的最右侧嵌入打字机原生 Toggle 开关与设置齿轮
		const typewriterWrapper = centerDiv.createDiv({ cls: 'wn-stat-item wn-typewriter-toggle-container' });
		this.typewriterControlsEl = typewriterWrapper;
		typewriterWrapper.createSpan({ cls: 'wn-typewriter-toggle-label', text: t('setting.immersive-typewriter-title') });

		this.typewriterToggle = new ToggleComponent(typewriterWrapper)
			.setValue(this.plugin.settings.immersive.typewriterEnabled)
			.setTooltip(t('immersive.typewriter-toggle-tooltip'))
			.onChange(async (value) => {
				this.plugin.settings.immersive.typewriterEnabled = value;
				this.lastTypewriterEnabled = value;
				const doc = typewriterWrapper.ownerDocument;
				if (value) {
					doc.body.classList.add('wn-typewriter-active');
					doc.body.setCssProps({ '--wn-typewriter-opacity': String(this.plugin.settings.immersive.typewriterUnfocusedOpacity ?? 0.4) });
				} else {
					doc.body.classList.remove('wn-typewriter-active');
					this.closeTypewriterQuickModal();
				}
				this.updateTypewriterGearVisibility();
				this.app.workspace.updateOptions();
				try {
					await this.plugin.saveSettings();
				} catch (error) {
					Logger.error('[ImmersiveModeManager] Failed to save typewriter settings:', error);
				}
			});

		const gearBtn = typewriterWrapper.createEl('button', {
			cls: 'clickable-icon wn-immersive-typewriter-settings-btn',
			type: 'button',
			attr: {
				'aria-label': t('immersive.typewriter-settings-tooltip')
			}
		});
		setIcon(gearBtn, 'settings');
		gearBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.openTypewriterQuickModal();
		});
		this.typewriterGearBtn = gearBtn;
		this.lastTypewriterEnabled = this.plugin.settings.immersive.typewriterEnabled;
		this.updateTypewriterGearVisibility();

		this.sessionDocument.body.appendChild(this.topBarEl);
		void this.renderTopBarContent();

		const ownerWin = this.sessionDocument.defaultView ?? window;
		this.updateIntervalWindow = ownerWin;
		this.updateInterval = ownerWin.setInterval(() => {
			void this.renderTopBarContent(true);
		}, 1000);
	}

	private removeTopBar(): void {
		this.closeManuscriptQuickModal();
		this.closeTypewriterQuickModal();
		if (this.updateInterval !== null) {
			const intervalWin = this.updateIntervalWindow ?? this.sessionDocument.defaultView ?? window;
			intervalWin.clearInterval(this.updateInterval);
			this.updateInterval = null;
			this.updateIntervalWindow = null;
		}
		if (this.topBarEl) {
			this.topBarEl.remove();
			this.topBarEl = null;
		}
		this.topBarStatsEls = {};
		this.topBarStatStates = {};
		this.lastManuscriptControlShown = null;
		this.lastTypewriterControlsShown = null;
		this.taskProgressCache = null;
		this.taskProgressLoadPromise = null;
		this.taskProgressLoadFolder = null;
		this.manuscriptControlsEl = null;
		this.manuscriptToggle = null;
		this.manuscriptGearBtn = null;
		this.typewriterControlsEl = null;
		this.typewriterToggle = null;
		this.typewriterGearBtn = null;
		this.lastTypewriterEnabled = null;
	}

	private async renderTopBarContent(useCachedWordCount: boolean = false): Promise<void> {
		if (!this.topBarEl) return;
		const immersive = this.plugin.settings.immersive;
		const showManuscriptControl = immersive.immersiveShowManuscriptControl !== false;
		if (this.manuscriptControlsEl && this.lastManuscriptControlShown !== showManuscriptControl) {
			this.lastManuscriptControlShown = showManuscriptControl;
			if (showManuscriptControl) this.manuscriptControlsEl.show();
			else this.manuscriptControlsEl.hide();
		}
		const manuscriptEnabled = Boolean(immersive.manuscriptModeEnabled);
		if (this.manuscriptToggle && this.manuscriptToggle.getValue() !== manuscriptEnabled) {
			this.manuscriptToggle.setValue(manuscriptEnabled);
		}
		this.updateManuscriptGearVisibility();
		if (!showManuscriptControl || !manuscriptEnabled) {
			this.closeManuscriptQuickModal();
		}

		const showTypewriterControls = immersive.immersiveShowTypewriterControls !== false;
		const controls = this.typewriterControlsEl;
		if (controls && this.lastTypewriterControlsShown !== showTypewriterControls) {
			this.lastTypewriterControlsShown = showTypewriterControls;
			if (showTypewriterControls) controls.show();
			else controls.hide();
		}
		const typewriterEnabled = !!immersive.typewriterEnabled;
		if (this.typewriterToggle && this.lastTypewriterEnabled !== typewriterEnabled) {
			this.typewriterToggle.setValue(typewriterEnabled);
			this.lastTypewriterEnabled = typewriterEnabled;
		}
		this.updateTypewriterGearVisibility();
		if (!showTypewriterControls || !typewriterEnabled) {
			this.closeTypewriterQuickModal();
		}

		this.checkPomodoroReminder();

		try {
			const activeFile = useCachedWordCount
				? (this.plugin.app.workspace.getActiveViewOfType(MarkdownView)?.file ?? null)
				: null;
			const stats = (
				useCachedWordCount
				&& activeFile
				&& activeFile.path === this.plugin.lastFilePath
				&& typeof this.plugin.lastFileWords === 'number'
				&& typeof this.plugin.statisticsManager.withKnownChapterWords === 'function'
			)
				? this.plugin.statisticsManager.withKnownChapterWords(
					activeFile.path,
					this.plugin.lastFileWords,
					() => this.plugin.statisticsManager.getCoreStats()
				)
				: this.plugin.statisticsManager.getCoreStats();
			
			let taskWords = 0;
			let taskGoal = 0;
			if (immersive.immersiveShowTaskProgress) {
				let taskFolder = '';
				const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
				if (view?.file) {
					taskFolder = findBookRoot(this.plugin.app, this.plugin, view.file) || '';
					this.plugin.lastTaskFolder = taskFolder;
				} else if (this.plugin.lastTaskFolder) {
					taskFolder = this.plugin.lastTaskFolder;
				}
				if (taskFolder && this.plugin.taskManager) {
					try {
						const TASK_CACHE_TTL_MS = 5000;
						const now = Date.now();
						let entries: Awaited<ReturnType<TaskManager['loadEntries']>> | null = null;
						if (
							this.taskProgressCache &&
							this.taskProgressCache.folder === taskFolder &&
							now - this.taskProgressCache.fetchedAt < TASK_CACHE_TTL_MS
						) {
							entries = this.taskProgressCache.entries;
						} else if (this.taskProgressLoadPromise && this.taskProgressLoadFolder === taskFolder) {
							entries = this.taskProgressCache?.folder === taskFolder ? this.taskProgressCache.entries : null;
						} else {
							const folderAtStart = taskFolder;
							const loadTask = this.plugin.taskManager.loadEntries(folderAtStart);
							this.taskProgressLoadPromise = loadTask;
							this.taskProgressLoadFolder = folderAtStart;
							try {
								entries = await loadTask;
								if (this.topBarEl) {
									this.taskProgressCache = {
										folder: folderAtStart,
										entries,
										fetchedAt: Date.now()
									};
								}
							} finally {
								if (this.taskProgressLoadPromise === loadTask) {
									this.taskProgressLoadPromise = null;
									this.taskProgressLoadFolder = null;
								}
							}
						}
						if (!this.topBarEl) return;
						if (entries) {
							const active = this.plugin.taskManager.getActiveTask(entries);
							if (active) {
								taskWords = this.plugin.taskManager.calcProgress(active, taskFolder);
								taskGoal = active.wordTarget;
							}
						}
					} catch {
						// Ignored to allow topbar to render
					}
				}
			}

			if (!this.topBarEl) return;

			const updateStatEl = (key: string, show: boolean, text: string) => {
				const el = this.topBarStatsEls[key];
				if (!el) return;
				let state = this.topBarStatStates[key];
				if (!state) {
					state = { shown: false, text: '' };
					this.topBarStatStates[key] = state;
				}
				if (show) {
					if (!state.shown) {
						el.show();
						state.shown = true;
					}
					if (state.text !== text) {
						el.textContent = text;
						state.text = text;
					}
				} else if (state.shown) {
					el.hide();
					state.shown = false;
				}
			};

			updateStatEl('totalTime', !!immersive.immersiveShowTotalTime, `${t('immersive.total-time')} (${stats.totalTime})`);
			updateStatEl('focusTime', !!immersive.immersiveShowFocusTime, `${t('immersive.focus-time')} (${stats.focusTime})`);
			updateStatEl('slackTime', !!immersive.immersiveShowSlackTime, `${t('immersive.slack-time')} (${stats.slackTime})`);
			updateStatEl('chapterProgress', !!immersive.immersiveShowChapterProgress, `${t('immersive.chapter-progress')} (${stats.todayWords}/${stats.goal})`);
			updateStatEl('dailyProgress', !!immersive.immersiveShowDailyProgress, `${t('immersive.daily-progress')} (${stats.dailyWords}/${stats.dailyGoal})`);
			updateStatEl('taskProgress', !!immersive.immersiveShowTaskProgress, `${t('immersive.task-progress')} (${taskWords}/${taskGoal})`);
			updateStatEl('sessionWords', !!immersive.immersiveShowSessionWords, `${t('immersive.session-words')} (${stats.sessionWords})`);
			updateStatEl('sessionSpeed', !!immersive.immersiveShowSessionSpeed, `${t('immersive.session-speed')} (${stats.sessionSpeed} ${t('common.words-per-hour-unit')})`);

			const showCurrentTime = !!immersive.immersiveShowCurrentTime;
			updateStatEl('currentTime', showCurrentTime, showCurrentTime ? this.formatCurrentTime() : '');
		} catch (e) {
			Logger.error('[ImmersiveModeManager] renderTopBarContent failed:', e);
		}
	}

	private updateManuscriptGearVisibility(): void {
		if (!this.manuscriptGearBtn) return;
		const isEnabled = Boolean(this.plugin.settings.immersive.manuscriptModeEnabled);
		if (isEnabled) {
			this.manuscriptGearBtn.classList.remove('is-hidden');
		} else {
			this.manuscriptGearBtn.classList.add('is-hidden');
		}
	}

	private openManuscriptQuickModal(): void {
		const immersive = this.plugin.settings.immersive;
		if (
			!this.topBarEl ||
			immersive.immersiveShowManuscriptControl === false ||
			!immersive.manuscriptModeEnabled ||
			this.activeManuscriptQuickModal
		) {
			return;
		}

		const modal = new ImmersiveManuscriptQuickModal(this.app, this.plugin, {
			onFilterChanged: () => {
				this.handleManuscriptVisibleStatusesChanged();
			},
			onClose: () => {
				if (this.activeManuscriptQuickModal === modal) {
					this.activeManuscriptQuickModal = null;
				}
			}
		});

		this.activeManuscriptQuickModal = modal;
		modal.open();
	}

	private closeManuscriptQuickModal(): void {
		if (this.activeManuscriptQuickModal) {
			const modal = this.activeManuscriptQuickModal;
			this.activeManuscriptQuickModal = null;
			try {
				modal.close();
			} catch { /* ignored */ }
		}
	}

	private updateTypewriterGearVisibility(): void {
		if (!this.typewriterGearBtn) return;
		const isEnabled = !!this.plugin.settings.immersive.typewriterEnabled;
		if (isEnabled) {
			this.typewriterGearBtn.classList.remove('is-hidden');
		} else {
			this.typewriterGearBtn.classList.add('is-hidden');
		}
	}

	private openTypewriterQuickModal(): void {
		const immersive = this.plugin.settings.immersive;
		if (!this.topBarEl || immersive.immersiveShowTypewriterControls === false || !immersive.typewriterEnabled || this.activeTypewriterQuickModal) return;

		const modal = new ImmersiveTypewriterQuickModal(this.app, this.plugin, {
			onClose: () => {
				if (this.activeTypewriterQuickModal === modal) {
					this.activeTypewriterQuickModal = null;
				}
			}
		});

		this.activeTypewriterQuickModal = modal;
		modal.open();
	}

	private closeTypewriterQuickModal(): void {
		if (this.activeTypewriterQuickModal) {
			const modal = this.activeTypewriterQuickModal;
			this.activeTypewriterQuickModal = null;
			try {
				modal.close();
			} catch { /* ignored */ }
		}
	}

	/**
	 * 格式化当前本地时间为紧凑的时分秒格式
	 */
	private formatCurrentTime(date: Date = new Date()): string {
		return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
	}

	/**
	 * 开启新一轮番茄钟
	 */
	private startPomodoroRound(): void {
		this.isPomodoroDismissed = false;
		const intervalMinutes = this.plugin.settings.immersive.pomodoroInterval ?? 30;
		this.pomodoroDeadline = Date.now() + intervalMinutes * 60 * 1000;
	}

	private startMobilePomodoroCheckTimer(ownerDocument: Document = this.sessionDocument): void {
		this.stopMobilePomodoroCheckTimer();
		if (this.isShuttingDownOrDestroyed || !this.isImmersiveActive || this.isExiting || this.sessionMode !== 'mobile') {
			return;
		}
		if (!this.plugin.settings.immersive.pomodoroEnabled) {
			return;
		}
		const ownerWin = ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
		if (!ownerWin || typeof ownerWin.setInterval !== 'function') {
			return;
		}
		this.mobilePomodoroWindow = ownerWin;
		this.mobilePomodoroInterval = ownerWin.setInterval(() => {
			this.checkPomodoroReminder();
		}, 1000);
	}

	private stopMobilePomodoroCheckTimer(): void {
		if (this.mobilePomodoroInterval !== null) {
			const ownerWin = this.mobilePomodoroWindow ?? this.sessionDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
			if (ownerWin && typeof ownerWin.clearInterval === 'function') {
				ownerWin.clearInterval(this.mobilePomodoroInterval);
			}
			this.mobilePomodoroInterval = null;
		}
		this.mobilePomodoroWindow = null;
	}

	public async updatePomodoroSettings(patch: { pomodoroEnabled?: boolean; pomodoroInterval?: number }): Promise<void> {
		const immersive = this.plugin.settings.immersive;
		const prevEnabled = Boolean(immersive.pomodoroEnabled);
		const prevInterval = immersive.pomodoroInterval ?? 30;
		const nextEnabled = patch.pomodoroEnabled !== undefined ? Boolean(patch.pomodoroEnabled) : prevEnabled;
		const nextInterval = patch.pomodoroInterval !== undefined && Number.isFinite(patch.pomodoroInterval)
			? Math.min(180, Math.max(20, Math.round(patch.pomodoroInterval)))
			: prevInterval;

		const enabledChanged = nextEnabled !== prevEnabled;
		const intervalChanged = nextInterval !== prevInterval;

		immersive.pomodoroEnabled = nextEnabled;
		immersive.pomodoroInterval = nextInterval;

		if (!this.isShuttingDownOrDestroyed && this.isImmersiveActive && !this.isExiting) {
			if (!nextEnabled) {
				this.stopMobilePomodoroCheckTimer();
				this.resetPomodoro();
			} else if (enabledChanged || intervalChanged) {
				this.resetPomodoro();
				this.startPomodoroRound();
				if (this.sessionMode === 'mobile') {
					this.startMobilePomodoroCheckTimer(this.sessionDocument);
				}
			}
		}

		await this.plugin.saveSettings();
	}

	/**
	 * 重置番茄钟状态并静默关闭活跃弹窗
	 */
	private resetPomodoro(): void {
		this.pomodoroDeadline = null;
		this.isPomodoroDismissed = false;
		if (this.activePomodoroModal) {
			const modal = this.activePomodoroModal;
			this.activePomodoroModal = null;
			modal.dispose();
		}
	}

	/**
	 * 检查番茄钟是否到期
	 */
	private checkPomodoroReminder(): void {
		if (!this.isImmersiveActive || this.isExiting) return;
		if (!this.plugin.settings.immersive.pomodoroEnabled) return;
		if (this.isPomodoroDismissed || this.activePomodoroModal !== null) return;
		if (this.pomodoroDeadline === null) return;

		if (Date.now() >= this.pomodoroDeadline) {
			this.pomodoroDeadline = null;
			this.plugin.stopTracking();
			this.showPomodoroReminder();
		}
	}

	/**
	 * 弹出番茄钟到期提醒弹窗
	 */
	private showPomodoroReminder(): void {
		if (this.activePomodoroModal) return;

		const modal = new ImmersivePomodoroModal(this.app, {
			onNextRound: () => {
				this.startPomodoroRound();
				this.plugin.startTracking();
			},
			onDismiss: () => {
				if (this.isImmersiveActive && !this.isExiting) {
					this.isPomodoroDismissed = true;
				}
				this.pomodoroDeadline = null;
			},
			onClose: () => {
				if (this.activePomodoroModal === modal) {
					this.activePomodoroModal = null;
				}
				this.restoreMainEditorFocus();
			}
		});

		this.activePomodoroModal = modal;
		modal.open();
	}

	/** 弹窗关闭后恢复主编辑器，只有文件未切换时才恢复原选区。 */
	private restoreMainEditorFocus(caretRestore?: CaretRestoreOptions): void {
		if (!this.isImmersiveActive || this.isExiting) return;
		try {
			const targetLeaf = this.getMainEditorLeaf();
			if (!targetLeaf) return;
			this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });
			const view = targetLeaf.view as MarkdownView;
			const editor = view.editor;
			if (!editor?.focus) return;
			editor.focus();
			if (caretRestore?.targetFilePath !== view.file?.path) return;
			if (caretRestore?.selections?.length) {
				editor.setSelections(caretRestore.selections);
			} else if (caretRestore?.cursor) {
				editor.setCursor(caretRestore.cursor);
			}
		} catch (err) {
			Logger.warn('[ImmersiveModeManager] 恢复主编辑器焦点失败:', err);
		}
	}

	public getMainEditorLeaf(): WorkspaceLeaf | null {
		if (this.activeMainLeaf) {
			return this.activeMainLeaf;
		}
		let mainLeaf: WorkspaceLeaf | null = null;
		if (typeof this.app.workspace.iterateAllLeaves === 'function') {
			this.app.workspace.iterateAllLeaves(leaf => {
				if (leaf?.containerEl?.classList?.contains('wn-immersive-main-editor')) {
					mainLeaf = leaf;
				}
			});
			if (mainLeaf) return mainLeaf;

			this.app.workspace.iterateAllLeaves(leaf => {
				if (
					leaf?.view?.getViewType?.() === 'markdown' &&
					!leaf?.containerEl?.classList?.contains('wn-immersive-reference-view')
				) {
					mainLeaf = leaf;
				}
			});
			if (mainLeaf) return mainLeaf;
		}
		const mdLeaves = this.app.workspace.getLeavesOfType('markdown');
		return mdLeaves.find(l => l.containerEl?.classList?.contains('wn-immersive-main-editor')) || mdLeaves[0] || null;
	}

	public getMainEditorFile(): TFile | null {
		const mainLeaf = this.getMainEditorLeaf();
		if (mainLeaf?.view.getViewType() === 'markdown') {
			return (mainLeaf.view as MarkdownView).file;
		}
		return this.savedActiveFile;
	}

	public getReferenceLeaves(): WorkspaceLeaf[] {
		const leaves = new Set<WorkspaceLeaf>();
		const mobileRef = this.mobileController?.getReferenceLeaf();
		if (mobileRef) {
			leaves.add(mobileRef);
		}
		for (const leaf of this.createdImmersiveLeaves) {
			if (leaf.containerEl?.classList.contains('wn-immersive-reference-view')) leaves.add(leaf);
		}
		if (typeof this.app.workspace.iterateAllLeaves === 'function') {
			this.app.workspace.iterateAllLeaves(leaf => {
				if (leaf?.containerEl?.classList?.contains('wn-immersive-reference-view')) {
					leaves.add(leaf);
				}
			});
		}
		return [...leaves];
	}

	public removeReferenceToolbars(): void {
		for (const { cleanup } of this.refToolbarCleanups.values()) {
			cleanup();
		}
		this.refToolbarCleanups.clear();
	}

	private isOwnedReferenceLeaf(leaf: WorkspaceLeaf | null | undefined): boolean {
		if (!leaf) return false;
		if (this.sessionMode === 'mobile') {
			return this.mobileController?.isCurrentReferenceLeaf(leaf) === true;
		}
		return Boolean(leaf.containerEl?.classList?.contains('wn-immersive-reference-view'));
	}

	/**
	 * 立即失效并清理指定参考叶子的序列号、搜索弹窗与工具栏监听，并返回其尚未结束的原生打开队列。
	 */
	public invalidateReferenceLeaf(leaf: WorkspaceLeaf): Promise<void> {
		this.leafSwitchSeqs.set(leaf, (this.leafSwitchSeqs.get(leaf) ?? 0) + 1);
		const existingToolbar = this.refToolbarCleanups.get(leaf);
		if (existingToolbar) {
			try {
				existingToolbar.cleanup();
			} catch { /* ignored */ }
			this.refToolbarCleanups.delete(leaf);
		}
		if (this.activeSearchModal && this.activeSearchModalLeaf === leaf) {
			const modal = this.activeSearchModal;
			this.activeSearchModal = null;
			this.activeSearchModalLeaf = null;
			try {
				modal.close();
			} catch { /* ignored */ }
		}
		if (this.lastReferenceLeaf === leaf) {
			this.lastReferenceLeaf = null;
		}
		const pending = this.leafOperationQueues.get(leaf);
		return pending ? pending.catch(() => {}) : Promise.resolve();
	}

	public attachReferenceToolbar(leaf: WorkspaceLeaf): void {
		if (!leaf?.containerEl || !this.isImmersiveActive || this.isExiting) return;
		if (this.sessionMode === 'mobile' && !this.isOwnedReferenceLeaf(leaf)) return;
		if (!leaf.containerEl.classList?.contains('wn-immersive-reference-view')) return;

		const ownerDoc = leaf.containerEl.ownerDocument;
		if (!ownerDoc) return;

		const hostEl = leaf.containerEl.querySelector('.workspace-leaf-content') ?? leaf.containerEl;
		if (typeof hostEl.createDiv !== 'function') return;

		const existingToolbar = this.refToolbarCleanups.get(leaf);
		// 切换活动叶子可能在按下与点击之间触发 file-open，保留仍在当前宿主中的按钮。
		if (existingToolbar?.toolbarEl.parentElement === hostEl) return;
		if (existingToolbar) {
			existingToolbar.cleanup();
			this.refToolbarCleanups.delete(leaf);
		}

		const toolbarEl = hostEl.createDiv({ cls: 'wn-immersive-ref-toolbar' });

		const searchBtn = toolbarEl.createEl('button', {
			cls: 'clickable-icon',
			attr: {
				'aria-label': t('immersive.search-reference-tooltip'),
				type: 'button'
			}
		});
		setIcon(searchBtn, 'search');

		const openSearch = (evt: Event) => {
			evt.preventDefault();
			evt.stopPropagation();

			if (!this.isImmersiveActive || this.isExiting) return;

			const mainLeaf = this.getMainEditorLeaf();
			const mdView = mainLeaf?.view instanceof MarkdownView ? mainLeaf.view : null;
			const editor = mdView?.editor;
			const cursor = editor ? editor.getCursor() : null;
			const selections = editor ? editor.listSelections() : null;

			const generation = this.layoutGeneration;
			const caret = { cursor, selections, targetFilePath: mdView?.file?.path };
			const onCancel = () => {
				if (this.activeSearchModal !== modal) return;
				this.activeSearchModal = null;
				this.activeSearchModalLeaf = null;
				if (this.isReferenceSessionCurrent(generation) && this.sessionMode !== 'mobile') {
					this.restoreMainEditorFocus(caret);
				}
			};

			const onChoose = (file: TFile) => {
				if (this.activeSearchModal === modal) {
					this.activeSearchModal = null;
					this.activeSearchModalLeaf = null;
				}
				if (this.isReferenceSessionCurrent(generation) && this.isOwnedReferenceLeaf(leaf)) {
					void this.openReferenceFile(file, leaf, caret);
				}
			};

			const modal = new ImmersiveReferenceSearchModal(
				this.app,
				{
					getVaultMarkdownFiles: () =>
						typeof this.plugin.getVaultMarkdownFiles === 'function'
							? this.plugin.getVaultMarkdownFiles()
							: []
				},
				onChoose,
				onCancel
			);
			const previousModal = this.activeSearchModal;
			this.activeSearchModal = modal;
			this.activeSearchModalLeaf = leaf;
			previousModal?.close();
			modal.open();
		};

		searchBtn.addEventListener('click', openSearch);

		const cleanup = () => {
			searchBtn.removeEventListener('click', openSearch);
			toolbarEl.remove();
		};

		this.refToolbarCleanups.set(leaf, { toolbarEl, cleanup });
	}

	public async openReferenceFile(
		file: TFile,
		leaf?: WorkspaceLeaf | null,
		caretRestore?: CaretRestoreOptions
	): Promise<void> {
		if (!this.isReferenceSessionCurrent(this.layoutGeneration)) return;
		const vaultFile = this.app.vault.getAbstractFileByPath(file.path);
		if (!(vaultFile instanceof TFile) || vaultFile.extension !== 'md') {
			showPluginNotice(t('immersive.reference-file-invalid'));
			return;
		}
		const targetLeaf = leaf ?? this.getReferenceLeaves()[0];
		if (!this.isOwnedReferenceLeaf(targetLeaf)) return;
		const workPath = this.referenceManager.getWorkPath(this.getMainEditorFile());
		await this.queueReferenceOpen(targetLeaf, vaultFile, workPath, true, caretRestore);
	}

	/** 同一叶子的原生打开必须串行，旧请求不能在新请求之后覆盖真实 MarkdownView。 */
	private queueReferenceOpen(
		leaf: WorkspaceLeaf,
		file: TFile | null,
		workPath: string,
		persist: boolean,
		caretRestore?: CaretRestoreOptions
	): Promise<void> {
		const generation = this.layoutGeneration;
		const workSequence = this.referenceSwitchSeq;
		const sequence = (this.leafSwitchSeqs.get(leaf) ?? 0) + 1;
		this.leafSwitchSeqs.set(leaf, sequence);
		const isCurrent = () => this.isReferenceSessionCurrent(generation)
			&& workSequence === this.referenceSwitchSeq
			&& sequence === this.leafSwitchSeqs.get(leaf)
			&& this.isOwnedReferenceLeaf(leaf);
		const previous = this.leafOperationQueues.get(leaf) ?? Promise.resolve();
		const operation = previous.catch(() => {}).then(async () => {
			if (!isCurrent()) return;
			this.programmaticReferenceLeaves.add(leaf);
			try {
				if (file) {
					const currentFile = this.app.vault.getAbstractFileByPath(file.path);
					if (!(currentFile instanceof TFile) || currentFile.extension !== 'md') {
						showPluginNotice(t('immersive.reference-file-invalid'));
						return;
					}
					await leaf.openFile(currentFile, { active: false, state: { mode: 'preview' } });
				} else {
					await leaf.setViewState({ type: 'empty' });
				}
				await leaf.loadIfDeferred?.();
				if (!isCurrent()) return;
				leaf.containerEl.classList.add('wn-immersive-reference-view');
				if (this.sessionMode === 'mobile') {
					this.mobileController?.handleReferenceOpened(file, leaf);
				}
				this.attachReferenceToolbar(leaf);
				if (persist && file) {
					this.lastReferenceLeaf = leaf;
					if (this.sessionMode !== 'mobile') {
						this.restoreMainEditorFocus(caretRestore);
					}
					await this.referenceManager.setReferenceFilePath(workPath, file.path);
				}
				if (isCurrent()) {
					this.app.workspace.trigger('webnovel:immersive-reference-ready');
				}
			} catch (error) {
				Logger.warn('[ImmersiveModeManager] 打开参考文档失败:', error);
				if (isCurrent()) {
					showPluginNotice(t('immersive.reference-open-failed'));
					if (this.sessionMode !== 'mobile') {
						this.restoreMainEditorFocus(caretRestore);
					}
				}
			} finally {
				this.programmaticReferenceLeaves.delete(leaf);
			}
		});
		this.leafOperationQueues.set(leaf, operation);
		return operation.finally(() => {
			if (this.leafOperationQueues.get(leaf) === operation) this.leafOperationQueues.delete(leaf);
		});
	}

	private async switchWorkReference(workPath: string): Promise<void> {
		const path = this.referenceManager.getReferenceFilePath(workPath);
		const candidate = path ? this.app.vault.getAbstractFileByPath(path) : null;
		const file = candidate instanceof TFile && candidate.extension === 'md' ? candidate : null;
		await Promise.all(this.getReferenceLeaves().map(leaf => this.queueReferenceOpen(leaf, file, workPath, false)));
	}

	/** 仅在参考叶子稳定且仍属于当前作品上下文时补存退出状态。 */
	private updateLastReferenceFilePath(): void {
		const workPath = this.referenceManager.getWorkPath(this.getMainEditorFile());
		if (workPath !== this.currentMainWorkPath) return;
		const leaves = this.getReferenceLeaves();
		const leaf = this.lastReferenceLeaf && leaves.includes(this.lastReferenceLeaf) ? this.lastReferenceLeaf : leaves[0];
		if (!leaf || this.leafOperationQueues.has(leaf)) return;
		const file = (leaf.view as MarkdownView).file;
		if (file instanceof TFile && file.extension === 'md') {
			if (this.sessionMode === 'mobile' && file.path !== this.mobileController?.getExpectedReferencePath()) {
				return;
			}
			void this.referenceManager.setReferenceFilePath(workPath, file.path);
		}
	}

	/**
	 * 保存当前面板比例
	 */
	private saveCurrentPanelSizes(): void {
		const immersive = this.plugin.settings.immersive;

		const saveSize = (
			leaf: WorkspaceLeaf | null,
			direction: 'horizontal' | 'vertical',
			setter: (size: number) => void,
			internalSetter: (sizes: number[]) => void,
			slotCount: number,
			siblingRegion?: ImmersiveAuxiliaryRegion
		) => {
			if (leaf && leaf.containerEl && leaf.containerEl.offsetParent) {
				const split = this.getParentSplit(leaf, direction);
				if (split && split.direction === direction && split.containerEl && split.children) {
					const totalSize = direction === 'horizontal' ? split.containerEl.offsetHeight : split.containerEl.offsetWidth;
					if (totalSize > 0) {
						const child = split.children.find((c: WorkspaceItem) => c.containerEl && c.containerEl.contains(leaf.containerEl));
						if (child) {
							const size = direction === 'horizontal' ? child.containerEl!.offsetHeight : child.containerEl!.offsetWidth;
							const measuredPct = Math.round((size / totalSize) * 100);
							let siblingCollapsedShare = 0;
							if (siblingRegion && this.isRegionConfigured(siblingRegion) && !this.isRegionVisible(siblingRegion)) {
								if (siblingRegion === 'top') siblingCollapsedShare = immersive.immersiveTopSize ?? 0;
								else if (siblingRegion === 'bottom') siblingCollapsedShare = immersive.immersiveBottomSize ?? 0;
								else if (siblingRegion === 'left') siblingCollapsedShare = immersive.immersiveLeftSize ?? 0;
								else if (siblingRegion === 'right') siblingCollapsedShare = immersive.immersiveRightSize ?? 0;
							}
							const expandedFraction = Math.max(1, 100 - siblingCollapsedShare) / 100;
							const pct = Math.round(measuredPct * expandedFraction);
							if (pct > 0 && pct < 100) {
								setter(pct);
							}
						}
					}
				}

				if (slotCount > 1) {
					const internalDir = direction === 'vertical' ? 'horizontal' : 'vertical';
					const internalSplit = this.getParentSplit(leaf, internalDir);
					if (internalSplit && internalSplit.direction === internalDir && internalSplit.containerEl && internalSplit.children) {
						const totalIntSize = internalDir === 'horizontal' ? internalSplit.containerEl.offsetHeight : internalSplit.containerEl.offsetWidth;
						if (totalIntSize > 0 && internalSplit.children.length === slotCount) {
							const newSizes: number[] = [];
							for (const c of internalSplit.children) {
								const s = internalDir === 'horizontal' ? c.containerEl?.offsetHeight || 0 : c.containerEl?.offsetWidth || 0;
								newSizes.push(Math.round((s / totalIntSize) * 100));
							}
							internalSetter(newSizes);
						}
					}
				}
			}
		};

		this.updateLastReferenceFilePath();

		saveSize(this.activeTopLeaf, 'horizontal', s => immersive.immersiveTopSize = s, s => immersive.immersiveTopInternalSizes = s, (immersive.immersiveTopSlots || []).length, 'bottom');
		saveSize(this.activeBottomLeaf, 'horizontal', s => immersive.immersiveBottomSize = s, s => immersive.immersiveBottomInternalSizes = s, (immersive.immersiveBottomSlots || []).length, 'top');
		saveSize(this.activeLeftLeaf, 'vertical', s => immersive.immersiveLeftSize = s, s => immersive.immersiveLeftInternalSizes = s, (immersive.immersiveLeftSlots || []).length, 'right');
		saveSize(this.activeRightLeaf, 'vertical', s => immersive.immersiveRightSize = s, s => immersive.immersiveRightInternalSizes = s, (immersive.immersiveRightSlots || []).length, 'left');
	}

	/**
	 * 检查当前是否允许切换辅助区域折叠/显示
	 */
	public canToggleAuxiliaryRegions(): boolean {
		return (
			this.isImmersiveActive &&
			this.sessionMode !== 'mobile' &&
			!this.isTransitioning &&
			!this.isExiting &&
			this.hasConfiguredAuxiliaryRegions()
		);
	}

	/**
	 * 检查是否配置了至少一个辅助区域插槽
	 */
	private hasConfiguredAuxiliaryRegions(): boolean {
		const immersive = this.plugin.settings.immersive;
		return (
			(immersive.immersiveTopSlots?.length ?? 0) > 0 ||
			(immersive.immersiveBottomSlots?.length ?? 0) > 0 ||
			(immersive.immersiveLeftSlots?.length ?? 0) > 0 ||
			(immersive.immersiveRightSlots?.length ?? 0) > 0
		);
	}

	/**
	 * 全局切换所有辅助区域的隐藏/恢复状态
	 */
	public async toggleAllAuxiliaryRegions(): Promise<void> {
		if (!this.canToggleAuxiliaryRegions()) return;
		const immersive = this.plugin.settings.immersive;
		immersive.allRegionsHidden = !immersive.allRegionsHidden;
		this.applyAuxiliaryRegionsVisibility();
		try {
			await this.plugin.saveSettings();
		} catch (err) {
			Logger.warn('[ImmersiveModeManager] 保存沉浸辅助区域隐藏状态失败:', err);
		}
	}

	/**
	 * 设置辅助区域折叠状态并保存
	 */
	private async setRegionCollapsedState(region: ImmersiveAuxiliaryRegion, targetCollapsed: boolean): Promise<void> {
		if (!this.isImmersiveActive || this.isTransitioning || this.isExiting) return;
		const collapsed = this.getCollapsedRegions();
		if (collapsed[region] === targetCollapsed) return;
		collapsed[region] = targetCollapsed;
		this.applyAuxiliaryRegionsVisibility();
		try {
			await this.plugin.saveSettings();
		} catch (err) {
			Logger.warn(`[ImmersiveModeManager] 保存区域 ${region} 状态失败:`, err);
		}
	}

	/**
	 * 折叠指定辅助区域
	 */
	private async collapseRegion(region: ImmersiveAuxiliaryRegion): Promise<void> {
		await this.setRegionCollapsedState(region, true);
	}

	/**
	 * 展开指定辅助区域
	 */
	private async restoreRegion(region: ImmersiveAuxiliaryRegion): Promise<void> {
		await this.setRegionCollapsedState(region, false);
	}

	private isRegionConfigured(region: ImmersiveAuxiliaryRegion): boolean {
		const immersive = this.plugin.settings.immersive;
		let slots: string[] = [];
		if (region === 'top') slots = immersive.immersiveTopSlots;
		else if (region === 'bottom') slots = immersive.immersiveBottomSlots;
		else if (region === 'left') slots = immersive.immersiveLeftSlots;
		else if (region === 'right') slots = immersive.immersiveRightSlots;
		return (slots?.length ?? 0) > 0;
	}

	private isRegionVisible(region: ImmersiveAuxiliaryRegion): boolean {
		if (!this.isRegionConfigured(region)) return false;
		if (this.getAllRegionsHidden()) return false;
		return !this.getCollapsedRegions()[region];
	}

	private getCollapsedRegions(): Record<ImmersiveAuxiliaryRegion, boolean> {
		const s = this.plugin.settings.immersive;
		if (!s.collapsedRegions) {
			s.collapsedRegions = { top: false, bottom: false, left: false, right: false };
		}
		return s.collapsedRegions;
	}

	private getAllRegionsHidden(): boolean {
		return !!this.plugin.settings.immersive?.allRegionsHidden;
	}

	private resolveRegionBranches(): void {
		this.regionBranches.clear();
		const resolve = (
			region: ImmersiveAuxiliaryRegion,
			firstLeaf: WorkspaceLeaf | null,
			direction: 'horizontal' | 'vertical'
		) => {
			if (!firstLeaf || !this.isRegionConfigured(region)) return;
			const parentSplit = this.getParentSplit(firstLeaf, direction);
			if (!parentSplit || !parentSplit.children) return;

			let current: WorkspaceItem | null = firstLeaf as unknown as WorkspaceItem;
			while (current && current.parent && (current.parent as unknown as WorkspaceSplit) !== parentSplit) {
				current = current.parent;
			}
			const branchItem = (current && (current.parent as unknown as WorkspaceSplit) === parentSplit && parentSplit.children.includes(current))
				? current
				: null;
			if (!branchItem || !branchItem.containerEl) return;
			this.regionBranches.set(region, { region, branchItem, parentSplit, firstLeaf });
		};

		resolve('top', this.activeTopLeaf, 'horizontal');
		resolve('bottom', this.activeBottomLeaf, 'horizontal');
		resolve('left', this.activeLeftLeaf, 'vertical');
		resolve('right', this.activeRightLeaf, 'vertical');
	}

	private isItemInsideBranch(item: WorkspaceItem | WorkspaceLeaf | null | undefined, branchItem: WorkspaceItem): boolean {
		if (!item) return false;
		let current: WorkspaceItem | null = item as unknown as WorkspaceItem;
		while (current) {
			if (current === branchItem) return true;
			if (!current.parent) break;
			current = current.parent;
		}
		if (item.containerEl && branchItem.containerEl && branchItem.containerEl.contains(item.containerEl)) {
			return true;
		}
		return false;
	}

	private getRegionResizeHandle(region: ImmersiveAuxiliaryRegion, branchEl: HTMLElement): HTMLElement | null {
		let sibling: HTMLElement | null = null;
		if (region === 'top' || region === 'left') {
			sibling = branchEl.nextElementSibling as HTMLElement | null;
		} else {
			sibling = branchEl.previousElementSibling as HTMLElement | null;
		}
		if (sibling?.classList?.contains('workspace-leaf-resize-handle')) {
			return sibling;
		}
		return null;
	}

	private applyAuxiliaryRegionsVisibility(): void {
		const regions: ImmersiveAuxiliaryRegion[] = ['top', 'bottom', 'left', 'right'];
		const mainLeaf = this.getMainEditorLeaf();
		const isAllHidden = this.getAllRegionsHidden();
		const collapsedMap = this.getCollapsedRegions();

		let focusNeedsRestoration = false;
		const activeEl = this.sessionDocument.activeElement;
		const activeLeaf = this.app.workspace.getActiveViewOfType(View)?.leaf;

		// 1. 检查焦点是否在即将被折叠的区域内
		for (const region of regions) {
			const info = this.regionBranches.get(region);
			if (!info?.branchItem.containerEl) continue;
			const willBeVisible = this.isRegionVisible(region);
			const disappearingButton = willBeVisible ? this.regionRestoreBtns.get(region) : this.regionCollapseBtns.get(region);
			if (activeEl && disappearingButton?.contains(activeEl)) {
				focusNeedsRestoration = true;
			}
			const isCurrentlyCollapsed = info.branchItem.containerEl.classList.contains('wn-immersive-region-collapsed');
			if (!willBeVisible && !isCurrentlyCollapsed) {
				const branchEl = info.branchItem.containerEl;
				if (
					(activeEl && branchEl.contains(activeEl)) ||
					this.isItemInsideBranch(activeLeaf, info.branchItem) ||
					this.isItemInsideBranch(this.searchSourceLeaf, info.branchItem)
				) {
					focusNeedsRestoration = true;
				}
			}
		}

		// 2. 更新各区域的 DOM 类名与控制手柄
		for (const region of regions) {
			const info = this.regionBranches.get(region);
			if (!this.isRegionConfigured(region) || !info) {
				const colBtn = this.regionCollapseBtns.get(region);
				if (colBtn) {
					colBtn.remove();
					this.regionCollapseBtns.delete(region);
				}
				const resBtn = this.regionRestoreBtns.get(region);
				if (resBtn) {
					resBtn.remove();
					this.regionRestoreBtns.delete(region);
				}
				continue;
			}

			const visible = this.isRegionVisible(region);
			const branchEl = info.branchItem.containerEl;
			if (!branchEl) continue;
			const handle = this.getRegionResizeHandle(region, branchEl);

			if (visible) {
				branchEl.classList.remove('wn-immersive-region-collapsed');
				if (handle) {
					handle.classList.remove('wn-immersive-handle-hidden');
				}
				const resBtn = this.regionRestoreBtns.get(region);
				if (resBtn) {
					resBtn.remove();
					this.regionRestoreBtns.delete(region);
				}
				if (mainLeaf?.containerEl) {
					this.createRegionCollapseButton(region, mainLeaf.containerEl);
				}
			} else {
				branchEl.classList.add('wn-immersive-region-collapsed');
				if (handle) {
					handle.classList.add('wn-immersive-handle-hidden');
				}
				const colBtn = this.regionCollapseBtns.get(region);
				if (colBtn) {
					colBtn.remove();
					this.regionCollapseBtns.delete(region);
				}
				if (!isAllHidden && collapsedMap[region] && mainLeaf?.containerEl) {
					this.createRegionRestoreButton(region, mainLeaf.containerEl);
				} else {
					const resBtn = this.regionRestoreBtns.get(region);
					if (resBtn) {
						resBtn.remove();
						this.regionRestoreBtns.delete(region);
					}
				}
			}
		}

		// 3. 焦点回退保护
		if (focusNeedsRestoration && mainLeaf) {
			this.restoreMainEditorFocus();
			this.searchSourceLeaf = mainLeaf;
		}

		// 4. 规范化可见分屏比例（保持各轴内部比例与配置尺寸）
		this.normalizeVisibleSplitProportions();

		// 5. 触发工作区重排
		const ws = this.app.workspace as unknown as { onResize?: () => void };
		if (typeof ws.onResize === 'function') {
			ws.onResize();
		}
	}

	private normalizeVisibleSplitProportions(): void {
		const immersive = this.plugin.settings.immersive;

		// 水平切分轴（上下）
		const infoTop = this.regionBranches.get('top');
		const infoBottom = this.regionBranches.get('bottom');
		const hSplit = infoTop?.parentSplit || infoBottom?.parentSplit;
		if (hSplit?.children && hSplit.children.length > 0) {
			const topItem = infoTop?.branchItem;
			const bottomItem = infoBottom?.branchItem;
			const centerItem = this.getImmersiveSplitChildren(hSplit).find(c => c !== topItem && c !== bottomItem);

			const topStored = immersive.immersiveTopSize ?? 20;
			const bottomStored = immersive.immersiveBottomSize ?? 20;
			const centerStored = 100 - (infoTop ? topStored : 0) - (infoBottom ? bottomStored : 0);

			const topVis = this.isRegionVisible('top');
			const bottomVis = this.isRegionVisible('bottom');
			const totalVisible = (topVis ? topStored : 0) + centerStored + (bottomVis ? bottomStored : 0);

			if (totalVisible > 0) {
				if (topVis && topItem && typeof topItem.setDimension === 'function') {
					topItem.setDimension((topStored / totalVisible) * 100);
				}
				if (centerItem && typeof centerItem.setDimension === 'function') {
					centerItem.setDimension((centerStored / totalVisible) * 100);
				}
				if (bottomVis && bottomItem && typeof bottomItem.setDimension === 'function') {
					bottomItem.setDimension((bottomStored / totalVisible) * 100);
				}
			}
		}

		// 垂直切分轴（左右）
		const infoLeft = this.regionBranches.get('left');
		const infoRight = this.regionBranches.get('right');
		const vSplit = infoLeft?.parentSplit || infoRight?.parentSplit;
		if (vSplit?.children && vSplit.children.length > 0) {
			const leftItem = infoLeft?.branchItem;
			const rightItem = infoRight?.branchItem;
			const mainItem = this.getImmersiveSplitChildren(vSplit).find(c => c !== leftItem && c !== rightItem);

			const leftStored = immersive.immersiveLeftSize ?? 20;
			const rightStored = immersive.immersiveRightSize ?? 20;
			const mainStored = 100 - (infoLeft ? leftStored : 0) - (infoRight ? rightStored : 0);

			const leftVis = this.isRegionVisible('left');
			const rightVis = this.isRegionVisible('right');
			const totalVisible = (leftVis ? leftStored : 0) + mainStored + (rightVis ? rightStored : 0);

			if (totalVisible > 0) {
				if (leftVis && leftItem && typeof leftItem.setDimension === 'function') {
					leftItem.setDimension((leftStored / totalVisible) * 100);
				}
				if (mainItem && typeof mainItem.setDimension === 'function') {
					mainItem.setDimension((mainStored / totalVisible) * 100);
				}
				if (rightVis && rightItem && typeof rightItem.setDimension === 'function') {
					rightItem.setDimension((rightStored / totalVisible) * 100);
				}
			}
		}
	}

	private createRegionCollapseButton(region: ImmersiveAuxiliaryRegion, mainEl: HTMLElement): void {
		if (this.regionCollapseBtns.has(region)) return;
		const icons: Record<ImmersiveAuxiliaryRegion, string> = {
			top: 'chevron-up',
			bottom: 'chevron-down',
			left: 'chevron-left',
			right: 'chevron-right'
		};
		const label = t(`immersive.collapse-${region}`);
		const btn = mainEl.createEl('button', {
			cls: `clickable-icon wn-immersive-collapse-btn wn-immersive-collapse-btn-${region}`,
			type: 'button',
			attr: {
				'aria-label': label
			}
		});
		setIcon(btn, icons[region]);
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			void this.collapseRegion(region);
		});
		this.regionCollapseBtns.set(region, btn);
	}

	private createRegionRestoreButton(region: ImmersiveAuxiliaryRegion, mainEl: HTMLElement): void {
		if (this.regionRestoreBtns.has(region)) return;
		const icons: Record<ImmersiveAuxiliaryRegion, string> = {
			top: 'chevron-down',
			bottom: 'chevron-up',
			left: 'chevron-right',
			right: 'chevron-left'
		};
		const label = t(`immersive.restore-${region}`);
		const btn = mainEl.createEl('button', {
			cls: `clickable-icon wn-immersive-restore-btn wn-immersive-restore-btn-${region}`,
			type: 'button',
			attr: {
				'aria-label': label
			}
		});
		setIcon(btn, icons[region]);
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			void this.restoreRegion(region);
		});
		this.regionRestoreBtns.set(region, btn);
	}

	private clearRegionControls(): void {
		for (const btn of this.regionCollapseBtns.values()) {
			btn.remove();
		}
		this.regionCollapseBtns.clear();

		for (const btn of this.regionRestoreBtns.values()) {
			btn.remove();
		}
		this.regionRestoreBtns.clear();

		for (const info of this.regionBranches.values()) {
			const el = info.branchItem.containerEl;
			if (el) {
				el.classList.remove('wn-immersive-region-collapsed');
				const handle = this.getRegionResizeHandle(info.region, el);
				if (handle) {
					handle.classList.remove('wn-immersive-handle-hidden');
				}
			}
		}
		this.regionBranches.clear();
	}

	private updateImmersiveNovelTitle(file: TFile): void {
		const bookRootPath = findBookRoot(this.app, this.plugin, file);
		if (bookRootPath && bookRootPath !== '/') {
			this.immersiveNovelTitle = bookRootPath.split('/').pop() || t('common.unnamed-novel');
		} else if (bookRootPath === '/') {
			this.immersiveNovelTitle = this.app.vault.getName();
		} else {
			this.immersiveNovelTitle = file.parent?.isRoot() ? file.basename : (file.parent?.name || t('common.unnamed-novel'));
		}
		const titleEl = this.topBarEl?.querySelector?.('.wn-novel-title') as HTMLElement | null;
		if (titleEl) {
			titleEl.textContent = this.immersiveNovelTitle;
		}
	}

	private mountManuscriptController(
		mainLeaf: WorkspaceLeaf,
		activeFile: TFile,
		restorePosition?: PersistedManuscriptPosition
	): boolean {
		if (this.isShuttingDownOrDestroyed || !this.manuscriptManager) return false;
		if (this.manuscriptController) {
			this.manuscriptController.unmountSync();
			this.manuscriptController = null;
		}
		const controller = new ImmersiveManuscriptController({
			app: this.app,
			manuscriptManager: this.manuscriptManager,
			cacheManager: this.plugin.cacheManager,
			onProgrammaticOpenStart: () => {
				this.isProgrammaticMainOpen = true;
			},
			onProgrammaticOpenEnd: () => {
				this.isProgrammaticMainOpen = false;
			},
			onActiveChapterChanged: (file, workChanged) => {
				this.updateImmersiveNovelTitle(file);
				if (this.sessionMode === 'mobile') {
					if (workChanged) {
						const workPath = this.referenceManager.getWorkPath(file);
						if (workPath !== this.currentMainWorkPath) {
							this.currentMainWorkPath = workPath;
							this.referenceSwitchSeq++;
						}
					}
					void this.mobileController?.notifyMainChapterChanged(file, workChanged);
				} else if (workChanged) {
					const workPath = this.referenceManager.getWorkPath(file);
					if (workPath !== this.currentMainWorkPath) {
						this.currentMainWorkPath = workPath;
						this.referenceSwitchSeq++;
						void this.switchWorkReference(workPath);
					}
				}
				this.refreshImmersiveChapterListViews();
				this.refreshImmersiveChapterStatusViews();
			},
			onMainChapterInvalidated: () => {
				if (!this.isShuttingDownOrDestroyed && this.isManuscriptModeActive()) {
					this.scheduleManuscriptReconcile(this.layoutGeneration);
				}
			}
		});
		const mounted = controller.mount(mainLeaf, activeFile, restorePosition);
		if (!mounted) {
			return false;
		}
		this.manuscriptController = controller;
		return true;
	}

	public async navigateManuscriptChapter(file: TFile): Promise<void> {
		if (this.isShuttingDownOrDestroyed || !this.isManuscriptModeActive() || this.isExiting || !this.manuscriptManager) return;
		if (!this.manuscriptManager.isEligibleManuscriptChapter(file)) {
			showPluginNotice(t('immersive.manuscript-nonchapter-blocked'));
			return;
		}
		if (!this.manuscriptController) {
			const mainLeaf = this.getMainEditorLeaf();
			if (!mainLeaf) return;
			this.isProgrammaticMainOpen = true;
			const openOp = (async () => {
				await mainLeaf.openFile(file, { active: true, state: { mode: 'source' } });
			})();
			this.pendingMainOpenPromise = openOp;
			try {
				await openOp;
			} finally {
				if (this.pendingMainOpenPromise === openOp) {
					this.pendingMainOpenPromise = null;
				}
				this.isProgrammaticMainOpen = false;
			}
			if (this.isShuttingDownOrDestroyed || !this.isManuscriptModeActive() || this.isExiting) return;
			this.mountManuscriptController(mainLeaf, file);
			this.refreshImmersiveChapterListViews();
			return;
		}
		await this.manuscriptController.requestChapterSwitch({
			file,
			scrollMode: 'chapter-start'
		});
	}

	public handleManuscriptVisibleStatusesChanged(): void {
		if (this.isShuttingDownOrDestroyed || !this.isImmersiveActive || this.isExiting) {
			return;
		}
		if (!this.isManuscriptModeActive()) {
			return;
		}
		try {
			this.manuscriptController?.refreshChapterList();
		} catch (error) {
			Logger.error('[ImmersiveModeManager] 刷新原稿章节列表失败:', error);
		}
		const refreshed = this.refreshImmersiveChapterListViews();
		if (refreshed === 0 && typeof this.app.workspace.trigger === 'function') {
			this.app.workspace.trigger('webnovel:manuscript-filter-changed');
		}
	}

	public handleManuscriptModeSettingChanged(enabled: boolean): Promise<boolean> {
		if (this.isShuttingDownOrDestroyed) {
			return Promise.resolve(false);
		}
		const requestGen = ++this.manuscriptSettingGeneration;
		const run = this.manuscriptSettingPromise.catch(() => {}).then(async (): Promise<boolean> => {
			if (this.isShuttingDownOrDestroyed || requestGen !== this.manuscriptSettingGeneration) {
				return Boolean(this.plugin.settings.immersive?.manuscriptModeEnabled);
			}
			if (!this.isImmersiveActive || this.isExiting) {
				return Boolean(enabled && this.plugin.settings.immersive?.manuscriptModeEnabled);
			}

			await Promise.allSettled([this.mainReconcilePromise]);
			if (this.isShuttingDownOrDestroyed || !this.isImmersiveActive || this.isExiting || requestGen !== this.manuscriptSettingGeneration) {
				return Boolean(this.plugin.settings.immersive?.manuscriptModeEnabled);
			}

			if (!enabled) {
				if (this.manuscriptController) {
					await this.manuscriptController.teardownAsync();
					if (requestGen === this.manuscriptSettingGeneration) {
						this.manuscriptController = null;
					}
				}
				this.plugin.settings.immersive.manuscriptModeEnabled = false;
				this.refreshImmersiveChapterListViews();
				return false;
			}

			if (!this.manuscriptManager) {
				this.plugin.settings.immersive.manuscriptModeEnabled = false;
				await this.plugin.saveSettings();
				return false;
			}

			const mainLeaf = this.getMainEditorLeaf();
			if (!mainLeaf) {
				this.plugin.settings.immersive.manuscriptModeEnabled = false;
				await this.plugin.saveSettings();
				return false;
			}

			const currentFile = this.getMainEditorFile();
			const target = this.manuscriptManager.resolveEntryTarget(currentFile);
			if (!target) {
				if (requestGen === this.manuscriptSettingGeneration) {
					this.plugin.settings.immersive.manuscriptModeEnabled = false;
					await this.plugin.saveSettings();
					showPluginNotice(t('immersive.manuscript-no-valid-chapter'));
				}
				return false;
			}

			const previousFile = currentFile;
			const needsFileOpen = !currentFile || currentFile.path !== target.file.path || mainLeaf.view?.getViewType?.() !== 'markdown';
			if (needsFileOpen) {
				this.isProgrammaticMainOpen = true;
				const openOp = (async () => {
					await mainLeaf.openFile(target.file, { active: true, state: { mode: 'source' } });
				})();
				this.pendingMainOpenPromise = openOp;
				try {
					await openOp;
				} catch (openError) {
					Logger.error('[ImmersiveModeManager] 开启原稿模式打开目标章节失败:', openError);
					if (requestGen === this.manuscriptSettingGeneration && !this.isShuttingDownOrDestroyed) {
						this.plugin.settings.immersive.manuscriptModeEnabled = false;
						await this.plugin.saveSettings();
						showPluginNotice(t('immersive.manuscript-open-failed'));
						this.refreshImmersiveChapterListViews();
					}
					return false;
				} finally {
					if (this.pendingMainOpenPromise === openOp) {
						this.pendingMainOpenPromise = null;
					}
					this.isProgrammaticMainOpen = false;
				}
			}

			if (
				this.isShuttingDownOrDestroyed ||
				!this.isImmersiveActive ||
				this.isExiting ||
				requestGen !== this.manuscriptSettingGeneration ||
				!this.plugin.settings.immersive?.manuscriptModeEnabled
			) {
				return Boolean(this.plugin.settings.immersive?.manuscriptModeEnabled);
			}

			this.updateImmersiveNovelTitle(target.file);
			const mounted = this.mountManuscriptController(mainLeaf, target.file, target.position);
			if (!mounted) {
				if (requestGen === this.manuscriptSettingGeneration && !this.isShuttingDownOrDestroyed) {
					this.plugin.settings.immersive.manuscriptModeEnabled = false;
					await this.plugin.saveSettings();
					if (needsFileOpen && previousFile && (mainLeaf.view as MarkdownView | undefined)?.file?.path !== previousFile.path) {
						this.isProgrammaticMainOpen = true;
						try {
							await mainLeaf.openFile(previousFile, { active: true, state: { mode: 'source' } });
							this.updateImmersiveNovelTitle(previousFile);
						} catch (restoreErr) {
							Logger.warn('[ImmersiveModeManager] 挂载失败后恢复原非章节视图失败:', restoreErr);
						} finally {
							this.isProgrammaticMainOpen = false;
						}
					}
					showPluginNotice(t('immersive.manuscript-mount-failed'));
					this.refreshImmersiveChapterListViews();
				}
				return false;
			}

			this.refreshImmersiveChapterListViews();
			return true;
		});
		this.manuscriptSettingPromise = run.then(() => undefined, () => undefined);
		return run;
	}

	private triggerManuscriptExitAsync(generation: number): void {
		if (
			this.isShuttingDownOrDestroyed ||
			!this.isImmersiveActive ||
			this.isExiting ||
			generation !== this.layoutGeneration
		) {
			return;
		}
		if (!this.manuscriptExitPromise) {
			const task = Promise.resolve().then(async () => {
				await Promise.allSettled([this.mainReconcilePromise]);
				if (
					this.isShuttingDownOrDestroyed ||
					!this.isImmersiveActive ||
					this.isExiting ||
					generation !== this.layoutGeneration
				) {
					return;
				}
				await this.exitImmersiveMode();
			}).finally(() => {
				if (this.manuscriptExitPromise === task) {
					this.manuscriptExitPromise = null;
				}
			});
			this.manuscriptExitPromise = task;
		}
	}

	private scheduleManuscriptReconcile(generation: number): void {
		if (this.isShuttingDownOrDestroyed) return;
		const next = this.mainReconcilePromise.catch(() => {}).then(async () => {
			await Promise.resolve();
			await this.reconcileMainManuscriptState(generation);
		}).catch((error) => {
			Logger.warn('[ImmersiveModeManager] 同步原稿编辑区失败:', error);
		});
		this.mainReconcilePromise = next;
	}

	private async reconcileMainManuscriptState(generation: number): Promise<void> {
		if (this.isShuttingDownOrDestroyed || !this.isReferenceSessionCurrent(generation) || !this.isManuscriptModeActive() || !this.manuscriptManager) {
			return;
		}
		const mainLeaf = this.getMainEditorLeaf();
		if (!mainLeaf) return;

		// 检查主叶子是否仍在工作区（若被切为非 markdown 视图，恢复/回退）
		let mainLeafAttached = true;
		if (typeof this.app.workspace.iterateAllLeaves === 'function') {
			mainLeafAttached = false;
			this.app.workspace.iterateAllLeaves(leaf => {
				if (leaf === mainLeaf) mainLeafAttached = true;
			});
		}

		const viewType = mainLeaf.view?.getViewType?.();
		if (!mainLeafAttached || viewType !== 'markdown') {
			this.manuscriptController?.unmountSync();
			this.manuscriptController = null;
			if (!mainLeafAttached) return;

			const fallback = this.manuscriptManager.resolveNonChapterFallback(this.currentMainWorkPath);
			if (!fallback) {
				showPluginNotice(t('immersive.manuscript-no-valid-chapter'));
				this.triggerManuscriptExitAsync(generation);
				return;
			}
			showPluginNotice(t('immersive.manuscript-nonchapter-blocked'));
			this.isProgrammaticMainOpen = true;
			const openOp = (async () => {
				await mainLeaf.setViewState({
					type: 'markdown',
					state: { file: fallback.file.path, mode: 'source' },
					active: true
				});
			})();
			this.pendingMainOpenPromise = openOp;
			try {
				await openOp;
			} catch (err) {
				Logger.error('[ImmersiveModeManager] 恢复主编辑器 Markdown 视图失败:', err);
				showPluginNotice(t('immersive.manuscript-open-failed'));
				return;
			} finally {
				if (this.pendingMainOpenPromise === openOp) {
					this.pendingMainOpenPromise = null;
				}
				this.isProgrammaticMainOpen = false;
			}
			if (this.isShuttingDownOrDestroyed || !this.isReferenceSessionCurrent(generation)) return;
			this.updateImmersiveNovelTitle(fallback.file);
			this.mountManuscriptController(mainLeaf, fallback.file, fallback.position);
			this.refreshImmersiveChapterListViews();
			return;
		}

		const mainFile = (mainLeaf.view as MarkdownView).file;
		if (!this.manuscriptManager.isEligibleManuscriptChapter(mainFile)) {
			mainLeaf.containerEl?.classList?.add('wn-manuscript-redirecting');
			showPluginNotice(t('immersive.manuscript-nonchapter-blocked'));
			try {
				if (this.manuscriptController && this.manuscriptController.isMounted()) {
					const restored = await this.manuscriptController.restoreLastValidChapter();
					if (restored) return;
				}
				if (this.isShuttingDownOrDestroyed || !this.isReferenceSessionCurrent(generation)) return;
				const fallback = this.manuscriptManager.resolveNonChapterFallback(this.currentMainWorkPath);
				if (fallback) {
					this.isProgrammaticMainOpen = true;
					const openOp = (async () => {
						await mainLeaf.openFile(fallback.file, { active: true, state: { mode: 'source' } });
					})();
					this.pendingMainOpenPromise = openOp;
					try {
						await openOp;
					} catch (err) {
						Logger.error('[ImmersiveModeManager] 恢复原稿章节失败:', err);
						showPluginNotice(t('immersive.manuscript-open-failed'));
						return;
					} finally {
						if (this.pendingMainOpenPromise === openOp) {
							this.pendingMainOpenPromise = null;
						}
						this.isProgrammaticMainOpen = false;
					}
					if (this.isShuttingDownOrDestroyed || !this.isReferenceSessionCurrent(generation)) return;
					this.updateImmersiveNovelTitle(fallback.file);
					this.mountManuscriptController(mainLeaf, fallback.file, fallback.position);
					this.refreshImmersiveChapterListViews();
					this.refreshImmersiveChapterStatusViews();
				} else {
					showPluginNotice(t('immersive.manuscript-no-valid-chapter'));
					this.manuscriptController?.unmountSync();
					this.manuscriptController = null;
					this.triggerManuscriptExitAsync(generation);
				}
			} finally {
				mainLeaf.containerEl?.classList?.remove('wn-manuscript-redirecting');
			}
			return;
		}

		if (mainFile && mainFile.path !== this.manuscriptController?.getActiveFilePath()) {
			this.updateImmersiveNovelTitle(mainFile);
			if (this.manuscriptController && this.manuscriptController.isMounted()) {
				await this.manuscriptController.syncWithActiveChapter(mainFile);
			} else {
				this.mountManuscriptController(mainLeaf, mainFile);
			}
			this.refreshImmersiveChapterListViews();
			this.refreshImmersiveChapterStatusViews();
		}
	}

	private refreshImmersiveChapterListViews(): number {
		const seenLeaves = new Set<WorkspaceLeaf>();
		const views = new Set<{ refresh?: () => Promise<void> | void }>();
		let deferredScheduled = 0;
		const collectLeaf = (leaf: WorkspaceLeaf | null | undefined) => {
			if (!leaf || seenLeaves.has(leaf)) return;
			seenLeaves.add(leaf);
			const view = leaf.view as { refresh?: () => Promise<void> | void; getViewType?: () => string } | undefined;
			if (typeof view?.refresh === 'function') {
				views.add(view);
			} else if (typeof leaf.loadIfDeferred === 'function') {
				deferredScheduled++;
				void leaf.loadIfDeferred().then(() => {
					const loadedView = leaf.view as { refresh?: () => Promise<void> | void } | undefined;
					if (typeof loadedView?.refresh === 'function') {
						void loadedView.refresh();
					}
				}).catch(() => { /* ignored */ });
			}
		};

		const leaves = this.app.workspace.getLeavesOfType?.(VIEW_TYPES.IMMERSIVE_CHAPTER_LIST) ?? [];
		for (const leaf of leaves) {
			collectLeaf(leaf);
		}
		for (const leaf of this.createdImmersiveLeaves) {
			const viewType = leaf.view?.getViewType?.() ?? leaf.getViewState?.()?.type;
			if (viewType === VIEW_TYPES.IMMERSIVE_CHAPTER_LIST) {
				collectLeaf(leaf);
			}
		}
		collectLeaf(this.mobileController?.getDirectoryLeaf());

		for (const view of views) {
			void view.refresh?.();
		}
		return views.size + deferredScheduled;
	}

	private refreshImmersiveChapterStatusViews(): void {
		const leaves = this.app.workspace.getLeavesOfType?.(VIEW_TYPES.IMMERSIVE_CHAPTER_STATUS) ?? [];
		for (const leaf of leaves) {
			const view = leaf.view as { updateData?: (immediate?: boolean, force?: boolean) => Promise<void> | void } | undefined;
			if (typeof view?.updateData === 'function') {
				void view.updateData(true);
			}
		}
	}
}
