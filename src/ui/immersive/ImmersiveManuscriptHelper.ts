import type { App, MarkdownView, TFile, WorkspaceLeaf } from 'obsidian';
import { Logger } from '../../utils/Logger';
import { t } from '../../i18n';
import { VIEW_TYPES } from '../../constants';
import { showPluginNotice, showWarningNotice } from '../../services/PluginNoticeService';
import type { ImmersiveManuscriptManager } from '../../services/ImmersiveManuscriptManager';
import type { ImmersiveReferenceManager } from '../../services/ImmersiveReferenceManager';
import type { CacheManager } from '../../services/CacheManager';
import type { AccurateCountSettings, PersistedManuscriptPosition } from '../../types/settings';
import { ImmersiveManuscriptController } from '../ImmersiveManuscriptController';
import type { MobileImmersiveController } from '../MobileImmersiveController';

export interface ImmersiveManuscriptContext {
	app: App;
	immersive: AccurateCountSettings['immersive'];
	cacheManager?: Pick<CacheManager, 'getFileCache'>;
	referenceManager: Pick<ImmersiveReferenceManager, 'getWorkPath'>;
	manuscriptManager?: ImmersiveManuscriptManager;
	manuscriptController: ImmersiveManuscriptController | null;
	mobileController: MobileImmersiveController | null;
	sessionMode: 'desktop' | 'mobile' | null;
	isShuttingDownOrDestroyed: boolean;
	isImmersiveActive: boolean;
	isExiting: boolean;
	layoutGeneration: number;
	currentMainWorkPath: string;
	referenceSwitchSeq: number;
	isProgrammaticMainOpen: boolean;
	mainReconcilePromise: Promise<void>;
	manuscriptSettingGeneration: number;
	manuscriptSettingPromise: Promise<void>;
	pendingMainOpenPromise: Promise<void> | null;
	createdImmersiveLeaves: Set<WorkspaceLeaf>;
	isManuscriptModeActive: () => boolean;
	isReferenceSessionCurrent: (generation: number) => boolean;
	getMainEditorLeaf: () => WorkspaceLeaf | null;
	getMainEditorFile: () => TFile | null;
	saveSettings: () => Promise<void>;
	updateImmersiveNovelTitle: (file: TFile) => void;
	switchWorkReference: (workPath: string) => Promise<void>;
	scheduleManuscriptReconcile: (generation: number) => void;
	triggerManuscriptExitAsync: (generation: number) => void;
	refreshImmersiveChapterListViews: () => number;
	refreshImmersiveChapterStatusViews: () => void;
}

export function mountManuscriptControllerOp(
	ctx: ImmersiveManuscriptContext,
	mainLeaf: WorkspaceLeaf,
	activeFile: TFile,
	restorePosition?: PersistedManuscriptPosition
): boolean {
	if (ctx.isShuttingDownOrDestroyed || !ctx.manuscriptManager) return false;
	if (ctx.manuscriptController) {
		ctx.manuscriptController.unmountSync();
		ctx.manuscriptController = null;
	}
	const controller = new ImmersiveManuscriptController({
		app: ctx.app,
		manuscriptManager: ctx.manuscriptManager,
		cacheManager: ctx.cacheManager,
		onProgrammaticOpenStart: () => {
			ctx.isProgrammaticMainOpen = true;
		},
		onProgrammaticOpenEnd: () => {
			ctx.isProgrammaticMainOpen = false;
		},
		onActiveChapterChanged: (file, workChanged) => {
			ctx.updateImmersiveNovelTitle(file);
			if (ctx.sessionMode === 'mobile') {
				if (workChanged) {
					const workPath = ctx.referenceManager.getWorkPath(file);
					if (workPath !== ctx.currentMainWorkPath) {
						ctx.currentMainWorkPath = workPath;
						ctx.referenceSwitchSeq++;
					}
				}
				void ctx.mobileController?.notifyMainChapterChanged(file, workChanged);
			} else if (workChanged) {
				const workPath = ctx.referenceManager.getWorkPath(file);
				if (workPath !== ctx.currentMainWorkPath) {
					ctx.currentMainWorkPath = workPath;
					ctx.referenceSwitchSeq++;
					void ctx.switchWorkReference(workPath);
				}
			}
			ctx.refreshImmersiveChapterListViews();
			ctx.refreshImmersiveChapterStatusViews();
		},
		onMainChapterInvalidated: () => {
			if (!ctx.isShuttingDownOrDestroyed && ctx.isManuscriptModeActive()) {
				ctx.scheduleManuscriptReconcile(ctx.layoutGeneration);
			}
		}
	});
	const mounted = controller.mount(mainLeaf, activeFile, restorePosition);
	if (!mounted) {
		return false;
	}
	ctx.manuscriptController = controller;
	return true;
}

export async function navigateManuscriptChapterOp(
	ctx: ImmersiveManuscriptContext,
	file: TFile
): Promise<void> {
	if (ctx.isShuttingDownOrDestroyed || !ctx.isManuscriptModeActive() || ctx.isExiting || !ctx.manuscriptManager) return;
	if (!ctx.manuscriptManager.isEligibleManuscriptChapter(file)) {
		showPluginNotice(t('immersive.manuscript-nonchapter-blocked'));
		return;
	}
	if (!ctx.manuscriptController) {
		const mainLeaf = ctx.getMainEditorLeaf();
		if (!mainLeaf) return;
		ctx.isProgrammaticMainOpen = true;
		const openOp = (async () => {
			await mainLeaf.openFile(file, { active: true, state: { mode: 'source' } });
		})();
		ctx.pendingMainOpenPromise = openOp;
		try {
			await openOp;
		} finally {
			if (ctx.pendingMainOpenPromise === openOp) {
				ctx.pendingMainOpenPromise = null;
			}
			ctx.isProgrammaticMainOpen = false;
		}
		if (ctx.isShuttingDownOrDestroyed || !ctx.isManuscriptModeActive() || ctx.isExiting) return;
		mountManuscriptControllerOp(ctx, mainLeaf, file);
		ctx.refreshImmersiveChapterListViews();
		return;
	}
	await ctx.manuscriptController.requestChapterSwitch({
		file,
		scrollMode: 'chapter-start'
	});
}

export function handleManuscriptModeSettingChangedOp(
	ctx: ImmersiveManuscriptContext,
	enabled: boolean
): Promise<boolean> {
	if (ctx.isShuttingDownOrDestroyed) {
		return Promise.resolve(false);
	}
	const requestGen = ++ctx.manuscriptSettingGeneration;
	const run = ctx.manuscriptSettingPromise.catch(() => {}).then(async (): Promise<boolean> => {
		if (ctx.isShuttingDownOrDestroyed || requestGen !== ctx.manuscriptSettingGeneration) {
			return Boolean(ctx.immersive?.manuscriptModeEnabled);
		}
		if (!ctx.isImmersiveActive || ctx.isExiting) {
			return Boolean(enabled && ctx.immersive?.manuscriptModeEnabled);
		}

		await Promise.allSettled([ctx.mainReconcilePromise]);
		if (ctx.isShuttingDownOrDestroyed || !ctx.isImmersiveActive || ctx.isExiting || requestGen !== ctx.manuscriptSettingGeneration) {
			return Boolean(ctx.immersive?.manuscriptModeEnabled);
		}

		if (!enabled) {
			if (ctx.manuscriptController) {
				await ctx.manuscriptController.teardownAsync();
				if (requestGen === ctx.manuscriptSettingGeneration) {
					ctx.manuscriptController = null;
				}
			}
			ctx.immersive.manuscriptModeEnabled = false;
			ctx.refreshImmersiveChapterListViews();
			return false;
		}

		if (!ctx.manuscriptManager) {
			ctx.immersive.manuscriptModeEnabled = false;
			await ctx.saveSettings();
			return false;
		}

		const mainLeaf = ctx.getMainEditorLeaf();
		if (!mainLeaf) {
			ctx.immersive.manuscriptModeEnabled = false;
			await ctx.saveSettings();
			return false;
		}

		const currentFile = ctx.getMainEditorFile();
		const target = ctx.manuscriptManager.resolveEntryTarget(currentFile);
		if (!target) {
			if (requestGen === ctx.manuscriptSettingGeneration) {
				ctx.immersive.manuscriptModeEnabled = false;
				await ctx.saveSettings();
				showPluginNotice(t('immersive.manuscript-no-valid-chapter'));
			}
			return false;
		}

		const previousFile = currentFile;
		const needsFileOpen = !currentFile || currentFile.path !== target.file.path || mainLeaf.view?.getViewType?.() !== 'markdown';
		if (needsFileOpen) {
			ctx.isProgrammaticMainOpen = true;
			const openOp = (async () => {
				await mainLeaf.openFile(target.file, { active: true, state: { mode: 'source' } });
			})();
			ctx.pendingMainOpenPromise = openOp;
			try {
				await openOp;
			} catch (openError) {
				Logger.error('[ImmersiveModeManager] 开启原稿模式打开目标章节失败:', openError);
				if (requestGen === ctx.manuscriptSettingGeneration && !ctx.isShuttingDownOrDestroyed) {
					ctx.immersive.manuscriptModeEnabled = false;
					await ctx.saveSettings();
					showWarningNotice(t('immersive.manuscript-open-failed'));
					ctx.refreshImmersiveChapterListViews();
				}
				return false;
			} finally {
				if (ctx.pendingMainOpenPromise === openOp) {
					ctx.pendingMainOpenPromise = null;
				}
				ctx.isProgrammaticMainOpen = false;
			}
		}

		if (
			ctx.isShuttingDownOrDestroyed
			|| !ctx.isImmersiveActive
			|| ctx.isExiting
			|| requestGen !== ctx.manuscriptSettingGeneration
			|| !ctx.immersive?.manuscriptModeEnabled
		) {
			return Boolean(ctx.immersive?.manuscriptModeEnabled);
		}

		ctx.updateImmersiveNovelTitle(target.file);
		const mounted = mountManuscriptControllerOp(ctx, mainLeaf, target.file, target.position);
		if (!mounted) {
			if (requestGen === ctx.manuscriptSettingGeneration && !ctx.isShuttingDownOrDestroyed) {
				ctx.immersive.manuscriptModeEnabled = false;
				await ctx.saveSettings();
				if (needsFileOpen && previousFile && (mainLeaf.view as MarkdownView | undefined)?.file?.path !== previousFile.path) {
					ctx.isProgrammaticMainOpen = true;
					try {
						await mainLeaf.openFile(previousFile, { active: true, state: { mode: 'source' } });
						ctx.updateImmersiveNovelTitle(previousFile);
					} catch (restoreErr) {
						Logger.warn('[ImmersiveModeManager] 挂载失败后恢复原非章节视图失败:', restoreErr);
					} finally {
						ctx.isProgrammaticMainOpen = false;
					}
				}
				showWarningNotice(t('immersive.manuscript-mount-failed'));
				ctx.refreshImmersiveChapterListViews();
			}
			return false;
		}

		ctx.refreshImmersiveChapterListViews();
		return true;
	});
	ctx.manuscriptSettingPromise = run.then(() => undefined, () => undefined);
	return run;
}

export async function reconcileMainManuscriptStateOp(
	ctx: ImmersiveManuscriptContext,
	generation: number
): Promise<void> {
	if (ctx.isShuttingDownOrDestroyed || !ctx.isReferenceSessionCurrent(generation) || !ctx.isManuscriptModeActive() || !ctx.manuscriptManager) {
		return;
	}
	const mainLeaf = ctx.getMainEditorLeaf();
	if (!mainLeaf) return;

	let mainLeafAttached = true;
	if (typeof ctx.app.workspace.iterateAllLeaves === 'function') {
		mainLeafAttached = false;
		ctx.app.workspace.iterateAllLeaves(leaf => {
			if (leaf === mainLeaf) mainLeafAttached = true;
		});
	}

	const viewType = mainLeaf.view?.getViewType?.();
	if (!mainLeafAttached || viewType !== 'markdown') {
		ctx.manuscriptController?.unmountSync();
		ctx.manuscriptController = null;
		if (!mainLeafAttached) return;

		const fallback = ctx.manuscriptManager.resolveNonChapterFallback(ctx.currentMainWorkPath);
		if (!fallback) {
			showPluginNotice(t('immersive.manuscript-no-valid-chapter'));
			ctx.triggerManuscriptExitAsync(generation);
			return;
		}
		showPluginNotice(t('immersive.manuscript-nonchapter-blocked'));
		ctx.isProgrammaticMainOpen = true;
		const openOp = (async () => {
			await mainLeaf.setViewState({
				type: 'markdown',
				state: { file: fallback.file.path, mode: 'source' },
				active: true
			});
		})();
		ctx.pendingMainOpenPromise = openOp;
		try {
			await openOp;
		} catch (err) {
			Logger.error('[ImmersiveModeManager] 恢复主编辑器 Markdown 视图失败:', err);
			showWarningNotice(t('immersive.manuscript-open-failed'));
			return;
		} finally {
			if (ctx.pendingMainOpenPromise === openOp) {
				ctx.pendingMainOpenPromise = null;
			}
			ctx.isProgrammaticMainOpen = false;
		}
		if (ctx.isShuttingDownOrDestroyed || !ctx.isReferenceSessionCurrent(generation)) return;
		ctx.updateImmersiveNovelTitle(fallback.file);
		mountManuscriptControllerOp(ctx, mainLeaf, fallback.file, fallback.position);
		ctx.refreshImmersiveChapterListViews();
		return;
	}

	const mainFile = (mainLeaf.view as MarkdownView).file;
	if (!ctx.manuscriptManager.isEligibleManuscriptChapter(mainFile)) {
		mainLeaf.containerEl?.classList?.add('wn-manuscript-redirecting');
		showPluginNotice(t('immersive.manuscript-nonchapter-blocked'));
		try {
			if (ctx.manuscriptController && ctx.manuscriptController.isMounted()) {
				const restored = await ctx.manuscriptController.restoreLastValidChapter();
				if (restored) return;
			}
			if (ctx.isShuttingDownOrDestroyed || !ctx.isReferenceSessionCurrent(generation)) return;
			const fallback = ctx.manuscriptManager.resolveNonChapterFallback(ctx.currentMainWorkPath);
			if (fallback) {
				ctx.isProgrammaticMainOpen = true;
				const openOp = (async () => {
					await mainLeaf.openFile(fallback.file, { active: true, state: { mode: 'source' } });
				})();
				ctx.pendingMainOpenPromise = openOp;
				try {
					await openOp;
				} catch (err) {
					Logger.error('[ImmersiveModeManager] 恢复原稿章节失败:', err);
					showWarningNotice(t('immersive.manuscript-open-failed'));
					return;
				} finally {
					if (ctx.pendingMainOpenPromise === openOp) {
						ctx.pendingMainOpenPromise = null;
					}
					ctx.isProgrammaticMainOpen = false;
				}
				if (ctx.isShuttingDownOrDestroyed || !ctx.isReferenceSessionCurrent(generation)) return;
				ctx.updateImmersiveNovelTitle(fallback.file);
				mountManuscriptControllerOp(ctx, mainLeaf, fallback.file, fallback.position);
				ctx.refreshImmersiveChapterListViews();
				ctx.refreshImmersiveChapterStatusViews();
			} else {
				showPluginNotice(t('immersive.manuscript-no-valid-chapter'));
				ctx.manuscriptController?.unmountSync();
				ctx.manuscriptController = null;
				ctx.triggerManuscriptExitAsync(generation);
			}
		} finally {
			mainLeaf.containerEl?.classList?.remove('wn-manuscript-redirecting');
		}
		return;
	}

	if (mainFile && mainFile.path !== ctx.manuscriptController?.getActiveFilePath()) {
		ctx.updateImmersiveNovelTitle(mainFile);
		if (ctx.manuscriptController && ctx.manuscriptController.isMounted()) {
			await ctx.manuscriptController.syncWithActiveChapter(mainFile);
		} else {
			mountManuscriptControllerOp(ctx, mainLeaf, mainFile);
		}
		ctx.refreshImmersiveChapterListViews();
		ctx.refreshImmersiveChapterStatusViews();
	}
}

export function refreshImmersiveChapterListViewsOp(ctx: ImmersiveManuscriptContext): number {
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

	const leaves = ctx.app.workspace.getLeavesOfType?.(VIEW_TYPES.IMMERSIVE_CHAPTER_LIST) ?? [];
	for (const leaf of leaves) {
		collectLeaf(leaf);
	}
	for (const leaf of ctx.createdImmersiveLeaves) {
		const viewType = leaf.view?.getViewType?.() ?? leaf.getViewState?.()?.type;
		if (viewType === VIEW_TYPES.IMMERSIVE_CHAPTER_LIST) {
			collectLeaf(leaf);
		}
	}
	collectLeaf(ctx.mobileController?.getDirectoryLeaf());

	for (const view of views) {
		void view.refresh?.();
	}
	return views.size + deferredScheduled;
}

export function refreshImmersiveChapterStatusViewsOp(ctx: ImmersiveManuscriptContext): void {
	const leaves = ctx.app.workspace.getLeavesOfType?.(VIEW_TYPES.IMMERSIVE_CHAPTER_STATUS) ?? [];
	for (const leaf of leaves) {
		const view = leaf.view as { updateData?: (immediate?: boolean, force?: boolean) => Promise<void> | void } | undefined;
		if (typeof view?.updateData === 'function') {
			void view.updateData(true);
		}
	}
}
