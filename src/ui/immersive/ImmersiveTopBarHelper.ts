import { MarkdownView, ToggleComponent, setIcon, type App } from 'obsidian';
import { Logger } from '../../utils/Logger';
import { findBookRoot, type FindBookRootPlugin } from '../../utils/path';
import { t } from '../../i18n';
import type { TaskManager } from '../../services/TaskManager';
import type { StatisticsManager } from '../../services/StatisticsManager';
import type { AccurateCountSettings } from '../../types/settings';
import { ImmersivePomodoroModal } from '../ImmersivePomodoroModal';
import { ImmersiveManuscriptQuickModal } from '../ImmersiveManuscriptQuickModal';
import { ImmersiveTypewriterQuickModal } from '../ImmersiveTypewriterQuickModal';

export interface TopBarTaskCache {
	folder: string;
	entries: Awaited<ReturnType<TaskManager['loadEntries']>>;
	fetchedAt: number;
}

export interface ImmersiveTopBarPluginLike extends Omit<FindBookRootPlugin, 'settings'> {
	app: App;
	lastFilePath?: string | null;
	lastFileWords?: number;
	lastTaskFolder?: string;
	settings: Pick<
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
	statisticsManager: Pick<StatisticsManager, 'getCoreStats'> & Partial<Pick<StatisticsManager, 'getSessionSpeed' | 'withKnownChapterWords'>>;
	taskManager?: Pick<TaskManager, 'getTaskFile' | 'loadEntries' | 'parseEntries' | 'getActiveTask' | 'calcProgress'>;
	startTracking(): void;
	stopTracking(): void;
	saveSettings(): Promise<void>;
}

export interface ImmersiveTopBarContext {
	app: App;
	plugin: ImmersiveTopBarPluginLike;
	sessionDocument: Document;
	sessionMode: 'desktop' | 'mobile' | null;
	immersiveNovelTitle: string;
	isImmersiveActive: boolean;
	isExiting: boolean;
	isShuttingDownOrDestroyed: boolean;
	topBarEl: HTMLElement | null;
	topBarStatsEls: Record<string, HTMLElement>;
	topBarStatStates: Record<string, { shown: boolean; text: string }>;
	lastManuscriptControlShown: boolean | null;
	lastTypewriterControlsShown: boolean | null;
	taskProgressCache: TopBarTaskCache | null;
	taskProgressLoadPromise: Promise<Awaited<ReturnType<TaskManager['loadEntries']>>> | null;
	taskProgressLoadFolder: string | null;
	manuscriptControlsEl: HTMLElement | null;
	manuscriptToggle: ToggleComponent | null;
	manuscriptGearBtn: HTMLButtonElement | null;
	activeManuscriptQuickModal: ImmersiveManuscriptQuickModal | null;
	typewriterControlsEl: HTMLElement | null;
	typewriterToggle: ToggleComponent | null;
	typewriterGearBtn: HTMLButtonElement | null;
	activeTypewriterQuickModal: ImmersiveTypewriterQuickModal | null;
	lastTypewriterEnabled: boolean | null;
	updateInterval: number | null;
	updateIntervalWindow: Window | null;
	pomodoroDeadline: number | null;
	isPomodoroDismissed: boolean;
	activePomodoroModal: ImmersivePomodoroModal | null;
	isImmersiveSessionActive: () => boolean;
	exitImmersiveMode: () => Promise<void>;
	handleManuscriptModeSettingChanged: (enabled: boolean) => Promise<boolean>;
	handleManuscriptVisibleStatusesChanged: () => void;
	formatCurrentTime: () => string;
	startPomodoroRound: () => void;
	resetPomodoro: () => void;
	checkPomodoroReminder: () => void;
	startMobilePomodoroCheckTimer: (ownerDocument: Document) => void;
	stopMobilePomodoroCheckTimer: () => void;
	restoreMainEditorFocus: () => void;
	renderTopBarContent: (useCachedWordCount?: boolean) => Promise<void>;
}

export function createTopBarOp(ctx: ImmersiveTopBarContext): void {
	if (ctx.topBarEl) return;

	ctx.topBarEl = createDiv();
	ctx.topBarEl.id = 'immersive-top-bar';
	ctx.topBarEl.className = 'wn-immersive-top-bar';

	const leftDiv = ctx.topBarEl.createDiv({ cls: 'wn-immersive-top-bar-left' });
	leftDiv.createSpan({ cls: 'wn-novel-title', text: ctx.immersiveNovelTitle });

	const centerDiv = ctx.topBarEl.createDiv({ cls: 'wn-immersive-top-bar-center' });

	const rightDiv = ctx.topBarEl.createDiv({ cls: 'wn-immersive-top-bar-right' });
	const exitBtn = rightDiv.createEl('button', { cls: 'wn-immersive-exit-btn', text: t('immersive.exit-btn') });
	exitBtn.addEventListener('click', () => { void ctx.exitImmersiveMode(); });

	ctx.topBarStatsEls = {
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

	ctx.topBarStatStates = {};
	for (const [key, el] of Object.entries(ctx.topBarStatsEls)) {
		el.hide();
		ctx.topBarStatStates[key] = { shown: false, text: '' };
	}
	ctx.lastManuscriptControlShown = true;
	ctx.lastTypewriterControlsShown = true;

	const manuscriptWrapper = centerDiv.createDiv({ cls: 'wn-stat-item wn-immersive-manuscript-toggle' });
	const manuscriptLabel = t('immersive.manuscript-toggle-label');
	manuscriptWrapper.createSpan({ cls: 'wn-immersive-manuscript-toggle-label', text: manuscriptLabel });
	const manuscriptToggle = new ToggleComponent(manuscriptWrapper);
	manuscriptToggle.toggleEl.setAttribute('aria-label', manuscriptLabel);
	ctx.manuscriptControlsEl = manuscriptWrapper;
	ctx.manuscriptToggle = manuscriptToggle
		.setValue(Boolean(ctx.plugin.settings.immersive.manuscriptModeEnabled))
		.onChange(async (value) => {
			if (ctx.manuscriptToggle !== manuscriptToggle || !ctx.isImmersiveSessionActive()) return;
			manuscriptToggle.setDisabled(true);
			ctx.plugin.settings.immersive.manuscriptModeEnabled = value;
			try {
				await ctx.handleManuscriptModeSettingChanged(value);
				await ctx.plugin.saveSettings();
				if (!ctx.plugin.settings.immersive.manuscriptModeEnabled) {
					closeManuscriptQuickModalOp(ctx);
				}
			} catch (error) {
				Logger.error('[ImmersiveModeManager] Failed to change manuscript mode:', error);
			} finally {
				if (ctx.manuscriptToggle === manuscriptToggle) {
					manuscriptToggle.setValue(Boolean(ctx.plugin.settings.immersive.manuscriptModeEnabled));
					manuscriptToggle.setDisabled(false);
				}
				updateManuscriptGearVisibilityOp(ctx);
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
		openManuscriptQuickModalOp(ctx);
	});
	ctx.manuscriptGearBtn = manuscriptGearBtn;
	updateManuscriptGearVisibilityOp(ctx);

	const typewriterWrapper = centerDiv.createDiv({ cls: 'wn-stat-item wn-typewriter-toggle-container' });
	ctx.typewriterControlsEl = typewriterWrapper;
	typewriterWrapper.createSpan({ cls: 'wn-typewriter-toggle-label', text: t('setting.immersive-typewriter-title') });

	ctx.typewriterToggle = new ToggleComponent(typewriterWrapper)
		.setValue(ctx.plugin.settings.immersive.typewriterEnabled)
		.setTooltip(t('immersive.typewriter-toggle-tooltip'))
		.onChange(async (value) => {
			ctx.plugin.settings.immersive.typewriterEnabled = value;
			ctx.lastTypewriterEnabled = value;
			const doc = typewriterWrapper.ownerDocument;
			if (value) {
				doc.body.classList.add('wn-typewriter-active');
				doc.body.setCssProps({ '--wn-typewriter-opacity': String(ctx.plugin.settings.immersive.typewriterUnfocusedOpacity ?? 0.4) });
			} else {
				doc.body.classList.remove('wn-typewriter-active');
				closeTypewriterQuickModalOp(ctx);
			}
			updateTypewriterGearVisibilityOp(ctx);
			ctx.app.workspace.updateOptions();
			try {
				await ctx.plugin.saveSettings();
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
		openTypewriterQuickModalOp(ctx);
	});
	ctx.typewriterGearBtn = gearBtn;
	ctx.lastTypewriterEnabled = ctx.plugin.settings.immersive.typewriterEnabled;
	updateTypewriterGearVisibilityOp(ctx);

	ctx.sessionDocument.body.appendChild(ctx.topBarEl);
	void ctx.renderTopBarContent();

	const ownerWin = ctx.sessionDocument.defaultView ?? window;
	ctx.updateIntervalWindow = ownerWin;
	ctx.updateInterval = ownerWin.setInterval(() => {
		void ctx.renderTopBarContent(true);
	}, 1000);
}

export function removeTopBarOp(ctx: ImmersiveTopBarContext): void {
	closeManuscriptQuickModalOp(ctx);
	closeTypewriterQuickModalOp(ctx);
	if (ctx.updateInterval !== null) {
		const intervalWin = ctx.updateIntervalWindow ?? ctx.sessionDocument.defaultView ?? window;
		intervalWin.clearInterval(ctx.updateInterval);
		ctx.updateInterval = null;
		ctx.updateIntervalWindow = null;
	}
	if (ctx.topBarEl) {
		ctx.topBarEl.remove();
		ctx.topBarEl = null;
	}
	ctx.topBarStatsEls = {};
	ctx.topBarStatStates = {};
	ctx.lastManuscriptControlShown = null;
	ctx.lastTypewriterControlsShown = null;
	ctx.taskProgressCache = null;
	ctx.taskProgressLoadPromise = null;
	ctx.taskProgressLoadFolder = null;
	ctx.manuscriptControlsEl = null;
	ctx.manuscriptToggle = null;
	ctx.manuscriptGearBtn = null;
	ctx.typewriterControlsEl = null;
	ctx.typewriterToggle = null;
	ctx.typewriterGearBtn = null;
	ctx.lastTypewriterEnabled = null;
}

export async function renderTopBarContentOp(
	ctx: ImmersiveTopBarContext,
	useCachedWordCount: boolean = false
): Promise<void> {
	if (!ctx.topBarEl) return;
	const immersive = ctx.plugin.settings.immersive;
	const showManuscriptControl = immersive.immersiveShowManuscriptControl !== false;
	if (ctx.manuscriptControlsEl && ctx.lastManuscriptControlShown !== showManuscriptControl) {
		ctx.lastManuscriptControlShown = showManuscriptControl;
		if (showManuscriptControl) ctx.manuscriptControlsEl.show();
		else ctx.manuscriptControlsEl.hide();
	}
	const manuscriptEnabled = Boolean(immersive.manuscriptModeEnabled);
	if (ctx.manuscriptToggle && ctx.manuscriptToggle.getValue() !== manuscriptEnabled) {
		ctx.manuscriptToggle.setValue(manuscriptEnabled);
	}
	updateManuscriptGearVisibilityOp(ctx);
	if (!showManuscriptControl || !manuscriptEnabled) {
		closeManuscriptQuickModalOp(ctx);
	}

	const showTypewriterControls = immersive.immersiveShowTypewriterControls !== false;
	const controls = ctx.typewriterControlsEl;
	if (controls && ctx.lastTypewriterControlsShown !== showTypewriterControls) {
		ctx.lastTypewriterControlsShown = showTypewriterControls;
		if (showTypewriterControls) controls.show();
		else controls.hide();
	}
	const typewriterEnabled = !!immersive.typewriterEnabled;
	if (ctx.typewriterToggle && ctx.lastTypewriterEnabled !== typewriterEnabled) {
		ctx.typewriterToggle.setValue(typewriterEnabled);
		ctx.lastTypewriterEnabled = typewriterEnabled;
	}
	updateTypewriterGearVisibilityOp(ctx);
	if (!showTypewriterControls || !typewriterEnabled) {
		closeTypewriterQuickModalOp(ctx);
	}

	ctx.checkPomodoroReminder();

	try {
		const activeFile = useCachedWordCount
			? (ctx.plugin.app.workspace.getActiveViewOfType(MarkdownView)?.file ?? null)
			: null;
		const stats = (
			useCachedWordCount
			&& activeFile
			&& activeFile.path === ctx.plugin.lastFilePath
			&& typeof ctx.plugin.lastFileWords === 'number'
			&& typeof ctx.plugin.statisticsManager.withKnownChapterWords === 'function'
		)
			? ctx.plugin.statisticsManager.withKnownChapterWords(
				activeFile.path,
				ctx.plugin.lastFileWords,
				() => ctx.plugin.statisticsManager.getCoreStats()
			)
			: ctx.plugin.statisticsManager.getCoreStats();

		let taskWords = 0;
		let taskGoal = 0;
		if (immersive.immersiveShowTaskProgress) {
			let taskFolder = '';
			const view = ctx.plugin.app.workspace.getActiveViewOfType(MarkdownView);
			if (view?.file) {
				taskFolder = findBookRoot(ctx.plugin.app, ctx.plugin, view.file) || '';
				ctx.plugin.lastTaskFolder = taskFolder;
			} else if (ctx.plugin.lastTaskFolder) {
				taskFolder = ctx.plugin.lastTaskFolder;
			}
			if (taskFolder && ctx.plugin.taskManager) {
				try {
					const TASK_CACHE_TTL_MS = 5000;
					const now = Date.now();
					let entries: Awaited<ReturnType<TaskManager['loadEntries']>> | null = null;
					if (
						ctx.taskProgressCache
						&& ctx.taskProgressCache.folder === taskFolder
						&& now - ctx.taskProgressCache.fetchedAt < TASK_CACHE_TTL_MS
					) {
						entries = ctx.taskProgressCache.entries;
					} else if (ctx.taskProgressLoadPromise && ctx.taskProgressLoadFolder === taskFolder) {
						entries = ctx.taskProgressCache?.folder === taskFolder ? ctx.taskProgressCache.entries : null;
					} else {
						const folderAtStart = taskFolder;
						const loadTask = ctx.plugin.taskManager.loadEntries(folderAtStart);
						ctx.taskProgressLoadPromise = loadTask;
						ctx.taskProgressLoadFolder = folderAtStart;
						try {
							entries = await loadTask;
							if (ctx.topBarEl) {
								ctx.taskProgressCache = {
									folder: folderAtStart,
									entries,
									fetchedAt: Date.now()
								};
							}
						} finally {
							if (ctx.taskProgressLoadPromise === loadTask) {
								ctx.taskProgressLoadPromise = null;
								ctx.taskProgressLoadFolder = null;
							}
						}
					}
					if (!ctx.topBarEl) return;
					if (entries) {
						const active = ctx.plugin.taskManager.getActiveTask(entries);
						if (active) {
							taskWords = ctx.plugin.taskManager.calcProgress(active, taskFolder);
							taskGoal = active.wordTarget;
						}
					}
				} catch {
					// Ignored to allow topbar to render
				}
			}
		}

		if (!ctx.topBarEl) return;

		const updateStatEl = (key: string, show: boolean, text: string) => {
			const el = ctx.topBarStatsEls[key];
			if (!el) return;
			let state = ctx.topBarStatStates[key];
			if (!state) {
				state = { shown: false, text: '' };
				ctx.topBarStatStates[key] = state;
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
		updateStatEl('currentTime', showCurrentTime, showCurrentTime ? ctx.formatCurrentTime() : '');
	} catch (e) {
		Logger.error('[ImmersiveModeManager] renderTopBarContent failed:', e);
	}
}

export function updateManuscriptGearVisibilityOp(ctx: ImmersiveTopBarContext): void {
	if (!ctx.manuscriptGearBtn) return;
	const isEnabled = Boolean(ctx.plugin.settings.immersive.manuscriptModeEnabled);
	if (isEnabled) {
		ctx.manuscriptGearBtn.classList.remove('is-hidden');
	} else {
		ctx.manuscriptGearBtn.classList.add('is-hidden');
	}
}

export function openManuscriptQuickModalOp(ctx: ImmersiveTopBarContext): void {
	const immersive = ctx.plugin.settings.immersive;
	if (
		!ctx.topBarEl
		|| immersive.immersiveShowManuscriptControl === false
		|| !immersive.manuscriptModeEnabled
		|| ctx.activeManuscriptQuickModal
	) {
		return;
	}

	const modal = new ImmersiveManuscriptQuickModal(ctx.app, ctx.plugin, {
		onFilterChanged: () => {
			ctx.handleManuscriptVisibleStatusesChanged();
		},
		onClose: () => {
			if (ctx.activeManuscriptQuickModal === modal) {
				ctx.activeManuscriptQuickModal = null;
			}
		}
	});

	ctx.activeManuscriptQuickModal = modal;
	modal.open();
}

export function closeManuscriptQuickModalOp(ctx: ImmersiveTopBarContext): void {
	if (ctx.activeManuscriptQuickModal) {
		const modal = ctx.activeManuscriptQuickModal;
		ctx.activeManuscriptQuickModal = null;
		try {
			modal.close();
		} catch { /* ignored */ }
	}
}

export function updateTypewriterGearVisibilityOp(ctx: ImmersiveTopBarContext): void {
	if (!ctx.typewriterGearBtn) return;
	const isEnabled = !!ctx.plugin.settings.immersive.typewriterEnabled;
	if (isEnabled) {
		ctx.typewriterGearBtn.classList.remove('is-hidden');
	} else {
		ctx.typewriterGearBtn.classList.add('is-hidden');
	}
}

export function openTypewriterQuickModalOp(ctx: ImmersiveTopBarContext): void {
	const immersive = ctx.plugin.settings.immersive;
	if (!ctx.topBarEl || immersive.immersiveShowTypewriterControls === false || !immersive.typewriterEnabled || ctx.activeTypewriterQuickModal) return;

	const modal = new ImmersiveTypewriterQuickModal(ctx.app, ctx.plugin, {
		onClose: () => {
			if (ctx.activeTypewriterQuickModal === modal) {
				ctx.activeTypewriterQuickModal = null;
			}
		}
	});

	ctx.activeTypewriterQuickModal = modal;
	modal.open();
}

export function closeTypewriterQuickModalOp(ctx: ImmersiveTopBarContext): void {
	if (ctx.activeTypewriterQuickModal) {
		const modal = ctx.activeTypewriterQuickModal;
		ctx.activeTypewriterQuickModal = null;
		try {
			modal.close();
		} catch { /* ignored */ }
	}
}

export async function updatePomodoroSettingsOp(
	ctx: ImmersiveTopBarContext,
	patch: { pomodoroEnabled?: boolean; pomodoroInterval?: number }
): Promise<void> {
	const immersive = ctx.plugin.settings.immersive;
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

	if (!ctx.isShuttingDownOrDestroyed && ctx.isImmersiveActive && !ctx.isExiting) {
		if (!nextEnabled) {
			ctx.stopMobilePomodoroCheckTimer();
			ctx.resetPomodoro();
		} else if (enabledChanged || intervalChanged) {
			ctx.resetPomodoro();
			ctx.startPomodoroRound();
			if (ctx.sessionMode === 'mobile') {
				ctx.startMobilePomodoroCheckTimer(ctx.sessionDocument);
			}
		}
	}

	await ctx.plugin.saveSettings();
}

export function showPomodoroReminderOp(ctx: ImmersiveTopBarContext): void {
	if (ctx.activePomodoroModal) return;

	const modal = new ImmersivePomodoroModal(ctx.app, {
		onNextRound: () => {
			ctx.startPomodoroRound();
			ctx.plugin.startTracking();
		},
		onDismiss: () => {
			if (ctx.isImmersiveActive && !ctx.isExiting) {
				ctx.isPomodoroDismissed = true;
			}
			ctx.pomodoroDeadline = null;
		},
		onClose: () => {
			if (ctx.activePomodoroModal === modal) {
				ctx.activePomodoroModal = null;
			}
			ctx.restoreMainEditorFocus();
		}
	});

	ctx.activePomodoroModal = modal;
	modal.open();
}
