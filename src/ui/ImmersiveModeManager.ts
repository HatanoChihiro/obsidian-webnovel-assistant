import { showPluginNotice, showWarningNotice } from '../services/PluginNoticeService';
import { Logger } from '../utils/Logger';
import type { App, WorkspaceLeaf, WorkspaceSplit, WorkspaceItem, EventRef } from 'obsidian';
import { MarkdownView, type ToggleComponent, TFile } from 'obsidian';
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
import type { ImmersivePomodoroModal } from './ImmersivePomodoroModal';
import type { ImmersiveReferenceManager } from '../services/ImmersiveReferenceManager';
import type { ImmersiveManuscriptManager } from '../services/ImmersiveManuscriptManager';
import type { CacheManager } from '../services/CacheManager';
import type { ImmersiveManuscriptController } from './ImmersiveManuscriptController';
import type { ImmersiveReferenceSearchModal } from './ImmersiveReferenceSearchModal';
import type { ImmersiveManuscriptQuickModal } from './ImmersiveManuscriptQuickModal';
import type { ImmersiveTypewriterQuickModal } from './ImmersiveTypewriterQuickModal';
import { preserveTypewriterViewport } from '../editor/TypewriterExtension';
import { VIEW_TYPES } from '../constants';
import { isMobile } from '../utils/platform';
import { MobileImmersiveController } from './MobileImmersiveController';
import type { MobileFloatingStats } from './MobileFloatingStats';
import type { StateEffect } from '@codemirror/state';
import type { CaretRestoreOptions, PreservedWorkspaceItem } from './immersive/types';
import {
	captureEditorScrollEffectOp,
	preserveNormalWorkspaceOp,
	rememberBackgroundScrollPositionsOp,
	restoreLogicalScrollOp,
	restoreNormalWorkspaceOp,
	type BackgroundScrollPosition,
	type EntryScrollAnchor,
	type ImmersiveScrollPreserveContext
} from './immersive/ImmersiveScrollPreserveHelper';
import {
	closeManuscriptQuickModalOp,
	closeTypewriterQuickModalOp,
	createTopBarOp,
	openManuscriptQuickModalOp,
	openTypewriterQuickModalOp,
	removeTopBarOp,
	renderTopBarContentOp,
	showPomodoroReminderOp,
	updateManuscriptGearVisibilityOp,
	updatePomodoroSettingsOp,
	updateTypewriterGearVisibilityOp,
	type ImmersiveTopBarContext,
	type TopBarTaskCache
} from './immersive/ImmersiveTopBarHelper';
import {
	attachReferenceToolbarOp,
	invalidateReferenceLeafOp,
	queueReferenceOpenOp,
	updateLastReferenceFilePathOp,
	type ImmersiveReferenceContext
} from './immersive/ImmersiveReferenceHelper';
import {
	applyAuxiliaryRegionsVisibilityOp,
	clearRegionControlsOp,
	normalizeVisibleSplitProportionsOp,
	resolveRegionBranchesOp,
	saveCurrentPanelSizesOp,
	type ImmersiveRegionContext
} from './immersive/ImmersiveRegionHelper';
import {
	handleManuscriptModeSettingChangedOp,
	mountManuscriptControllerOp,
	navigateManuscriptChapterOp,
	reconcileMainManuscriptStateOp,
	refreshImmersiveChapterListViewsOp,
	refreshImmersiveChapterStatusViewsOp,
	type ImmersiveManuscriptContext
} from './immersive/ImmersiveManuscriptHelper';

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
	private entryScrollAnchor: EntryScrollAnchor | null = null;
	private preservedBranches = new Set<HTMLElement>();
	private preservedDimensions = new Map<PreservedWorkspaceItem, {
		size: number | undefined;
		styles?: Record<string, string>;
	}>();
	private backgroundScrollPositions = new Map<WorkspaceLeaf, BackgroundScrollPosition>();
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
	private postExitExplorerRestoreTimer: { win: Window; id: number } | null = null;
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

	private getScrollPreserveContext(): ImmersiveScrollPreserveContext {
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- live getter/setter facade keeps private fields synced with tests
		const self = this;
		return {
			app: this.app,
			get isImmersiveActive() { return self.isImmersiveActive; },
			get isTransitioning() { return self.isTransitioning; },
			get entryScrollAnchor() { return self.entryScrollAnchor; },
			set entryScrollAnchor(v: EntryScrollAnchor | null) { self.entryScrollAnchor = v; },
			get preservedMainLeaf() { return self.preservedMainLeaf; },
			set preservedMainLeaf(v: WorkspaceLeaf | null) { self.preservedMainLeaf = v; },
			preservedBranches: this.preservedBranches,
			preservedDimensions: this.preservedDimensions,
			backgroundScrollPositions: this.backgroundScrollPositions,
			get backgroundScrollLeafRef() { return self.backgroundScrollLeafRef; },
			set backgroundScrollLeafRef(v: EventRef | null) { self.backgroundScrollLeafRef = v; },
			get backgroundScrollLayoutRef() { return self.backgroundScrollLayoutRef; },
			set backgroundScrollLayoutRef(v: EventRef | null) { self.backgroundScrollLayoutRef = v; },
			get backgroundScrollFrame() { return self.backgroundScrollFrame; },
			set backgroundScrollFrame(v) { self.backgroundScrollFrame = v; },
			createdImmersiveLeaves: this.createdImmersiveLeaves,
			discardBackgroundScroll: (leaf) => this.discardBackgroundScroll(leaf),
			pruneBackgroundScrollPositions: () => this.pruneBackgroundScrollPositions(),
			cancelBackgroundScrollFrame: (leaf) => this.cancelBackgroundScrollFrame(leaf)
		};
	}

	private getTopBarContext(): ImmersiveTopBarContext {
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- live getter/setter facade keeps private fields synced with tests
		const self = this;
		return {
			app: this.app,
			plugin: this.plugin,
			get sessionDocument() { return self.sessionDocument; },
			get sessionMode() { return self.sessionMode; },
			get immersiveNovelTitle() { return self.immersiveNovelTitle; },
			get isImmersiveActive() { return self.isImmersiveActive; },
			get isExiting() { return self.isExiting; },
			get isShuttingDownOrDestroyed() { return self.isShuttingDownOrDestroyed; },
			get topBarEl() { return self.topBarEl; },
			set topBarEl(v) { self.topBarEl = v; },
			get topBarStatsEls() { return self.topBarStatsEls; },
			set topBarStatsEls(v) { self.topBarStatsEls = v; },
			get topBarStatStates() { return self.topBarStatStates; },
			set topBarStatStates(v) { self.topBarStatStates = v; },
			get lastManuscriptControlShown() { return self.lastManuscriptControlShown; },
			set lastManuscriptControlShown(v) { self.lastManuscriptControlShown = v; },
			get lastTypewriterControlsShown() { return self.lastTypewriterControlsShown; },
			set lastTypewriterControlsShown(v) { self.lastTypewriterControlsShown = v; },
			get taskProgressCache() { return self.taskProgressCache; },
			set taskProgressCache(v: TopBarTaskCache | null) { self.taskProgressCache = v; },
			get taskProgressLoadPromise() { return self.taskProgressLoadPromise; },
			set taskProgressLoadPromise(v) { self.taskProgressLoadPromise = v; },
			get taskProgressLoadFolder() { return self.taskProgressLoadFolder; },
			set taskProgressLoadFolder(v) { self.taskProgressLoadFolder = v; },
			get manuscriptControlsEl() { return self.manuscriptControlsEl; },
			set manuscriptControlsEl(v) { self.manuscriptControlsEl = v; },
			get manuscriptToggle() { return self.manuscriptToggle; },
			set manuscriptToggle(v) { self.manuscriptToggle = v; },
			get manuscriptGearBtn() { return self.manuscriptGearBtn; },
			set manuscriptGearBtn(v) { self.manuscriptGearBtn = v; },
			get activeManuscriptQuickModal() { return self.activeManuscriptQuickModal; },
			set activeManuscriptQuickModal(v) { self.activeManuscriptQuickModal = v; },
			get typewriterControlsEl() { return self.typewriterControlsEl; },
			set typewriterControlsEl(v) { self.typewriterControlsEl = v; },
			get typewriterToggle() { return self.typewriterToggle; },
			set typewriterToggle(v) { self.typewriterToggle = v; },
			get typewriterGearBtn() { return self.typewriterGearBtn; },
			set typewriterGearBtn(v) { self.typewriterGearBtn = v; },
			get activeTypewriterQuickModal() { return self.activeTypewriterQuickModal; },
			set activeTypewriterQuickModal(v) { self.activeTypewriterQuickModal = v; },
			get lastTypewriterEnabled() { return self.lastTypewriterEnabled; },
			set lastTypewriterEnabled(v) { self.lastTypewriterEnabled = v; },
			get updateInterval() { return self.updateInterval; },
			set updateInterval(v) { self.updateInterval = v; },
			get updateIntervalWindow() { return self.updateIntervalWindow; },
			set updateIntervalWindow(v) { self.updateIntervalWindow = v; },
			get pomodoroDeadline() { return self.pomodoroDeadline; },
			set pomodoroDeadline(v) { self.pomodoroDeadline = v; },
			get isPomodoroDismissed() { return self.isPomodoroDismissed; },
			set isPomodoroDismissed(v) { self.isPomodoroDismissed = v; },
			get activePomodoroModal() { return self.activePomodoroModal; },
			set activePomodoroModal(v) { self.activePomodoroModal = v; },
			isImmersiveSessionActive: () => this.isImmersiveSessionActive(),
			exitImmersiveMode: () => this.exitImmersiveMode(),
			handleManuscriptModeSettingChanged: (enabled) => this.handleManuscriptModeSettingChanged(enabled),
			handleManuscriptVisibleStatusesChanged: () => this.handleManuscriptVisibleStatusesChanged(),
			formatCurrentTime: () => this.formatCurrentTime(),
			startPomodoroRound: () => this.startPomodoroRound(),
			resetPomodoro: () => this.resetPomodoro(),
			checkPomodoroReminder: () => this.checkPomodoroReminder(),
			startMobilePomodoroCheckTimer: (doc) => this.startMobilePomodoroCheckTimer(doc),
			stopMobilePomodoroCheckTimer: () => this.stopMobilePomodoroCheckTimer(),
			restoreMainEditorFocus: () => this.restoreMainEditorFocus(),
			renderTopBarContent: (cached) => this.renderTopBarContent(cached)
		};
	}

	private getReferenceContext(): ImmersiveReferenceContext {
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- live getter/setter facade keeps private fields synced with tests
		const self = this;
		return {
			app: this.app,
			getVaultMarkdownFiles: this.plugin.getVaultMarkdownFiles ? () => this.plugin.getVaultMarkdownFiles!() : undefined,
			referenceManager: this.referenceManager,
			get mobileController() { return self.mobileController; },
			get sessionMode() { return self.sessionMode; },
			get isImmersiveActive() { return self.isImmersiveActive; },
			get isExiting() { return self.isExiting; },
			get layoutGeneration() { return self.layoutGeneration; },
			get currentMainWorkPath() { return self.currentMainWorkPath; },
			get referenceSwitchSeq() { return self.referenceSwitchSeq; },
			get activeSearchModal() { return self.activeSearchModal; },
			set activeSearchModal(v) { self.activeSearchModal = v; },
			get activeSearchModalLeaf() { return self.activeSearchModalLeaf; },
			set activeSearchModalLeaf(v) { self.activeSearchModalLeaf = v; },
			get lastReferenceLeaf() { return self.lastReferenceLeaf; },
			set lastReferenceLeaf(v) { self.lastReferenceLeaf = v; },
			leafOperationQueues: this.leafOperationQueues,
			leafSwitchSeqs: this.leafSwitchSeqs,
			programmaticReferenceLeaves: this.programmaticReferenceLeaves,
			refToolbarCleanups: this.refToolbarCleanups,
			isReferenceSessionCurrent: (gen) => this.isReferenceSessionCurrent(gen),
			isOwnedReferenceLeaf: (leaf) => this.isOwnedReferenceLeaf(leaf),
			getMainEditorLeaf: () => this.getMainEditorLeaf(),
			getMainEditorFile: () => this.getMainEditorFile(),
			getReferenceLeaves: () => this.getReferenceLeaves(),
			restoreMainEditorFocus: (caret) => this.restoreMainEditorFocus(caret)
		};
	}

	private getRegionContext(): ImmersiveRegionContext {
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- live getter/setter facade keeps private fields synced with tests
		const self = this;
		return {
			app: this.app,
			immersive: this.plugin.settings.immersive,
			get sessionDocument() { return self.sessionDocument; },
			get activeTopLeaf() { return self.activeTopLeaf; },
			get activeBottomLeaf() { return self.activeBottomLeaf; },
			get activeLeftLeaf() { return self.activeLeftLeaf; },
			get activeRightLeaf() { return self.activeRightLeaf; },
			get searchSourceLeaf() { return self.searchSourceLeaf; },
			set searchSourceLeaf(v) { self.searchSourceLeaf = v; },
			regionBranches: this.regionBranches,
			regionCollapseBtns: this.regionCollapseBtns,
			regionRestoreBtns: this.regionRestoreBtns,
			getParentSplit: (leaf, dir) => this.getParentSplit(leaf, dir),
			getImmersiveSplitChildren: (split) => this.getImmersiveSplitChildren(split),
			getMainEditorLeaf: () => this.getMainEditorLeaf(),
			restoreMainEditorFocus: () => this.restoreMainEditorFocus(),
			updateLastReferenceFilePath: () => this.updateLastReferenceFilePath(),
			isRegionConfigured: (r) => this.isRegionConfigured(r),
			isRegionVisible: (r) => this.isRegionVisible(r),
			getCollapsedRegions: () => this.getCollapsedRegions(),
			getAllRegionsHidden: () => this.getAllRegionsHidden(),
			collapseRegion: (r) => this.collapseRegion(r),
			restoreRegion: (r) => this.restoreRegion(r)
		};
	}

	private getManuscriptContext(): ImmersiveManuscriptContext {
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- live getter/setter facade keeps private fields synced with tests
		const self = this;
		return {
			app: this.app,
			immersive: this.plugin.settings.immersive,
			cacheManager: this.plugin.cacheManager,
			referenceManager: this.referenceManager,
			manuscriptManager: this.manuscriptManager,
			get manuscriptController() { return self.manuscriptController; },
			set manuscriptController(v) { self.manuscriptController = v; },
			get mobileController() { return self.mobileController; },
			get sessionMode() { return self.sessionMode; },
			get isShuttingDownOrDestroyed() { return self.isShuttingDownOrDestroyed; },
			get isImmersiveActive() { return self.isImmersiveActive; },
			get isExiting() { return self.isExiting; },
			get layoutGeneration() { return self.layoutGeneration; },
			get currentMainWorkPath() { return self.currentMainWorkPath; },
			set currentMainWorkPath(v) { self.currentMainWorkPath = v; },
			get referenceSwitchSeq() { return self.referenceSwitchSeq; },
			set referenceSwitchSeq(v) { self.referenceSwitchSeq = v; },
			get isProgrammaticMainOpen() { return self.isProgrammaticMainOpen; },
			set isProgrammaticMainOpen(v) { self.isProgrammaticMainOpen = v; },
			get mainReconcilePromise() { return self.mainReconcilePromise; },
			set mainReconcilePromise(v) { self.mainReconcilePromise = v; },
			get manuscriptSettingGeneration() { return self.manuscriptSettingGeneration; },
			set manuscriptSettingGeneration(v) { self.manuscriptSettingGeneration = v; },
			get manuscriptSettingPromise() { return self.manuscriptSettingPromise; },
			set manuscriptSettingPromise(v) { self.manuscriptSettingPromise = v; },
			get pendingMainOpenPromise() { return self.pendingMainOpenPromise; },
			set pendingMainOpenPromise(v) { self.pendingMainOpenPromise = v; },
			createdImmersiveLeaves: this.createdImmersiveLeaves,
			isManuscriptModeActive: () => this.isManuscriptModeActive(),
			isReferenceSessionCurrent: (gen) => this.isReferenceSessionCurrent(gen),
			getMainEditorLeaf: () => this.getMainEditorLeaf(),
			getMainEditorFile: () => this.getMainEditorFile(),
			saveSettings: () => this.plugin.saveSettings(),
			updateImmersiveNovelTitle: (file) => this.updateImmersiveNovelTitle(file),
			switchWorkReference: (workPath) => this.switchWorkReference(workPath),
			scheduleManuscriptReconcile: (gen) => this.scheduleManuscriptReconcile(gen),
			triggerManuscriptExitAsync: (gen) => this.triggerManuscriptExitAsync(gen),
			refreshImmersiveChapterListViews: () => this.refreshImmersiveChapterListViews(),
			refreshImmersiveChapterStatusViews: () => this.refreshImmersiveChapterStatusViews()
		};
	}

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
		this.clearPostExitExplorerRestoreTimer();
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
		this.clearPostExitFullscreenTimer();
		this.clearPostExitExplorerRestoreTimer();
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
		this.clearPostExitExplorerRestoreTimer();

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
			showWarningNotice(t('immersive.please-open-chapter'));
			this.isTransitioning = false;
			return;
		}

		if (!entryFile) {
			showWarningNotice(t('immersive.please-open-chapter'));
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
			showWarningNotice(t('immersive.enter-failed'));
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

	private clearPostExitExplorerRestoreTimer(): void {
		if (!this.postExitExplorerRestoreTimer) return;
		const { win, id } = this.postExitExplorerRestoreTimer;
		this.postExitExplorerRestoreTimer = null;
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
			const stripClass = (cls: string) => {
				const found = ownerDocument.body.getElementsByClassName(cls);
				if (found.length === 0) return;
				Array.from(found).forEach(el => el.classList.remove(cls));
			};
			const removeByClass = (cls: string) => {
				const found = ownerDocument.body.getElementsByClassName(cls);
				if (found.length === 0) return;
				Array.from(found).forEach(el => el.remove());
			};
			stripClass('wn-immersive-main-editor');
			stripClass('wn-immersive-reference-view');
			stripClass('is-immersive-slot-pending');
			stripClass('wn-immersive-region-collapsed');
			stripClass('wn-immersive-handle-hidden');
			removeByClass('wn-immersive-restore-btn');
			removeByClass('wn-immersive-collapse-btn');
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
		this.clearPostExitExplorerRestoreTimer();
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
				showWarningNotice(t('immersive.exit-warning'));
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
		let pendingExplorerRestoreFolders: Record<string, boolean> | null = null;
		let shouldRestoreExplorerAfterCleanup = false;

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

				// 延后到 finally -> this.cleanup() 之后再调度，避免被 cleanup() 误取消
				pendingExplorerRestoreFolders = { ...this.savedFolderCollapsedState };
				shouldRestoreExplorerAfterCleanup = true;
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
			showWarningNotice(t('immersive.exit-warning'));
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
			if (shouldRestoreExplorerAfterCleanup && !this.isShuttingDownOrDestroyed && typeof ownerWindow.setTimeout === 'function') {
				const foldersToRestore = pendingExplorerRestoreFolders ?? {};
				this.clearPostExitExplorerRestoreTimer();
				const id = ownerWindow.setTimeout(() => {
					this.postExitExplorerRestoreTimer = null;
					if (this.isShuttingDownOrDestroyed || this.isImmersiveActive) return;
					const leaves = this.app.workspace.getLeavesOfType('file-explorer');
					leaves.forEach(leaf => {
						const view = leaf.view as unknown as {
							refresh?: () => void | Promise<void>;
							fileItems?: Record<string, { setCollapsed?: (collapsed: boolean) => Promise<void>; collapsed?: boolean }>;
						};
						if (view.fileItems && Object.keys(foldersToRestore).length > 0) {
							for (const [path, targetCollapsed] of Object.entries(foldersToRestore)) {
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
				this.postExitExplorerRestoreTimer = { win: ownerWindow, id };
			}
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
		return captureEditorScrollEffectOp(this.getScrollPreserveContext(), view);
	}

	private async restoreLogicalScroll(view: MarkdownView, logicalScroll: number, left: number): Promise<void> {
		return restoreLogicalScrollOp(view, logicalScroll, left);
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
		preserveNormalWorkspaceOp(this.getScrollPreserveContext(), mainLeaf);
	}

	private restoreNormalWorkspace(): void {
		restoreNormalWorkspaceOp(this.getScrollPreserveContext());
	}

	private getImmersiveSplitChildren(split: WorkspaceSplit): WorkspaceItem[] {
		return split.children.filter(child => !child.containerEl || !this.preservedBranches.has(child.containerEl));
	}

	/** 隐藏编辑器的 scrollTop 是 0，必须使用视图保存的正文位置，并保留到标签重新显示。 */
	private rememberBackgroundScrollPositions(mainLeaf: WorkspaceLeaf): void {
		rememberBackgroundScrollPositionsOp(this.getScrollPreserveContext(), mainLeaf);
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
		createTopBarOp(this.getTopBarContext());
	}

	private removeTopBar(): void {
		removeTopBarOp(this.getTopBarContext());
	}

	private async renderTopBarContent(useCachedWordCount: boolean = false): Promise<void> {
		return renderTopBarContentOp(this.getTopBarContext(), useCachedWordCount);
	}

	private updateManuscriptGearVisibility(): void {
		updateManuscriptGearVisibilityOp(this.getTopBarContext());
	}

	private openManuscriptQuickModal(): void {
		openManuscriptQuickModalOp(this.getTopBarContext());
	}

	private closeManuscriptQuickModal(): void {
		closeManuscriptQuickModalOp(this.getTopBarContext());
	}

	private updateTypewriterGearVisibility(): void {
		updateTypewriterGearVisibilityOp(this.getTopBarContext());
	}

	private openTypewriterQuickModal(): void {
		openTypewriterQuickModalOp(this.getTopBarContext());
	}

	private closeTypewriterQuickModal(): void {
		closeTypewriterQuickModalOp(this.getTopBarContext());
	}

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
		return updatePomodoroSettingsOp(this.getTopBarContext(), patch);
	}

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
		showPomodoroReminderOp(this.getTopBarContext());
	}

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
		return invalidateReferenceLeafOp(this.getReferenceContext(), leaf);
	}

	public attachReferenceToolbar(leaf: WorkspaceLeaf): void {
		attachReferenceToolbarOp(
			this.getReferenceContext(),
			leaf,
			(file, target, caret) => this.openReferenceFile(file, target, caret)
		);
	}

	public async openReferenceFile(
		file: TFile,
		leaf?: WorkspaceLeaf | null,
		caretRestore?: CaretRestoreOptions
	): Promise<void> {
		if (!this.isReferenceSessionCurrent(this.layoutGeneration)) return;
		const vaultFile = this.app.vault.getAbstractFileByPath(file.path);
		if (!(vaultFile instanceof TFile) || vaultFile.extension !== 'md') {
			showWarningNotice(t('immersive.reference-file-invalid'));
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
		return queueReferenceOpenOp(
			this.getReferenceContext(),
			leaf,
			file,
			workPath,
			persist,
			(target) => this.attachReferenceToolbar(target),
			caretRestore
		);
	}

	private async switchWorkReference(workPath: string): Promise<void> {
		const path = this.referenceManager.getReferenceFilePath(workPath);
		const candidate = path ? this.app.vault.getAbstractFileByPath(path) : null;
		const file = candidate instanceof TFile && candidate.extension === 'md' ? candidate : null;
		await Promise.all(this.getReferenceLeaves().map(leaf => this.queueReferenceOpen(leaf, file, workPath, false)));
	}

	/** 仅在参考叶子稳定且仍属于当前作品上下文时补存退出状态。 */
	private updateLastReferenceFilePath(): void {
		updateLastReferenceFilePathOp(this.getReferenceContext());
	}

	private saveCurrentPanelSizes(): void {
		saveCurrentPanelSizesOp(this.getRegionContext());
	}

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
		resolveRegionBranchesOp(this.getRegionContext());
	}

	private applyAuxiliaryRegionsVisibility(): void {
		applyAuxiliaryRegionsVisibilityOp(this.getRegionContext());
	}

	private normalizeVisibleSplitProportions(): void {
		normalizeVisibleSplitProportionsOp(this.getRegionContext());
	}

	private clearRegionControls(): void {
		clearRegionControlsOp(this.getRegionContext());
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
		return mountManuscriptControllerOp(this.getManuscriptContext(), mainLeaf, activeFile, restorePosition);
	}

	public async navigateManuscriptChapter(file: TFile): Promise<void> {
		return navigateManuscriptChapterOp(this.getManuscriptContext(), file);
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
		return handleManuscriptModeSettingChangedOp(this.getManuscriptContext(), enabled);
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
		return reconcileMainManuscriptStateOp(this.getManuscriptContext(), generation);
	}

	private refreshImmersiveChapterListViews(): number {
		return refreshImmersiveChapterListViewsOp(this.getManuscriptContext());
	}

	private refreshImmersiveChapterStatusViews(): void {
		refreshImmersiveChapterStatusViewsOp(this.getManuscriptContext());
	}
}
