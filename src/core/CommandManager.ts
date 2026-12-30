import { showPluginNotice, showWarningNotice } from '../services/PluginNoticeService';
import { MarkdownView, TFile, type WorkspaceLeaf } from 'obsidian';
import { isDesktop } from '../utils/platform';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import { copyDocumentContent } from '../utils/ui';
import { VIEW_TYPES } from '../constants';
import { ChapterSorter } from '../services/ChapterSorter';
import { ForeshadowingInputModal, ConfirmCreateForeshadowingFileModal, ForeshadowingRecoveryModal } from '../ui/ForeshadowingModal';
import { ForeshadowingStatus, type ForeshadowingExpectedRecovery } from '../types/foreshadowing';
import { findBookRoot } from '../utils/path';
import { TimelineAddModal } from '../ui/TimelineAddModal';
import type { TimelineEntry } from '../services/TimelineManager';
import { AdvancedSearchModal } from '../ui/AdvancedSearchModal';
import { WorkbenchView } from '../ui/WorkbenchView';
import { AddLoreModal } from '../ui/AddLoreModal';
import { t } from '../i18n';
import { CloudLatestChapterSyncModal } from '../ui/cloud/CloudLatestChapterSyncModal';
import { CloudDataSyncModal } from '../ui/cloud/CloudDataSyncModal';
import { getDefaultFileName, getForeshadowingStatusText } from '../i18n/data-keys';
import { GoalModal } from '../ui/GoalModal';
import { resolveChapterTemplateContent } from '../utils/template';
import { TypographyQuickModal } from '../ui/TypographyQuickModal';
import { Logger } from '../utils/Logger';
import { DailyStatsActionModal, type DailyStatsAction } from '../ui/DailyStatsActionModal';
import { AnnotateDictModal } from '../ui/AnnotateDictModal';
import { isSelectionEligibleForAnnotate } from '../utils/proofreadingHelpers';
import { splitChapterAtCursor } from '../services/ChapterSplitter';
import { ChapterSplitCollisionModal } from '../ui/ChapterSplitCollisionModal';

function getSelectedOrCursorWord(editor: {
	getSelection: () => string;
	getCursor: () => { line: number; ch: number };
	getRange: (from: { line: number; ch: number }, to: { line: number; ch: number }) => string;
	getWordAt?: (pos: { line: number; ch: number }) => { from: { line: number; ch: number }; to: { line: number; ch: number } } | null;
}): string {
	const sel = editor.getSelection().trim();
	if (sel) return sel;
	const wordRange = editor.getWordAt?.(editor.getCursor());
	if (wordRange) {
		return editor.getRange(wordRange.from, wordRange.to).trim();
	}
	return '';
}

interface ChapterCommandContext {
	view: MarkdownView;
	leaf: WorkspaceLeaf;
	file: TFile;
	sourcePath: string;
	immersiveActive: boolean;
}

export class CommandManager {
	private plugin: WebNovelAssistantPlugin;
	private chapterNavigationLeaves = new WeakSet<WorkspaceLeaf>();

	constructor(plugin: WebNovelAssistantPlugin) {
		this.plugin = plugin;
	}

	registerAllCommands() {
		this.registerViewCommands();
		this.registerTrackingCommands();
		this.registerStickyNoteCommands();
		this.registerChapterCommands();
		this.registerForeshadowingCommands();
		this.registerTimelineCommands();
		this.registerLoreCommands();
		this.registerMobileCommands();
		this.registerHomepageCommands();
		this.registerSearchCommands();
		this.registerTypographyCommands();
		this.registerProofreadingCommands();
		this.registerEditorTypewriterCommands();
	}

	private registerTypographyCommands() {
		this.plugin.addCommand({
			id: 'quick-typography-adjustment',
			name: t('command.quick-typography'),
			icon: 'align-left',
			callback: () => {
				new TypographyQuickModal(this.plugin.app, this.plugin).open();
			}
		});

		this.plugin.addCommand({
			id: 'increase-body-font-size',
			name: t('command.increase-body-font-size'),
			icon: 'zoom-in',
			callback: () => {
				this.adjustBodyFontSize(1);
			}
		});

		this.plugin.addCommand({
			id: 'decrease-body-font-size',
			name: t('command.decrease-body-font-size'),
			icon: 'zoom-out',
			callback: () => {
				this.adjustBodyFontSize(-1);
			}
		});
	}

	private adjustBodyFontSize(delta: number): void {
		const typography = this.plugin.settings.typography;
		if (!typography.enableBodyFontSize) {
			showWarningNotice(t('notice.body-font-size-disabled'));
			return;
		}
		const current = Number.isFinite(typography.bodyFontSize) && typography.bodyFontSize > 0
			? typography.bodyFontSize
			: 16;
		typography.bodyFontSize = Math.min(32, Math.max(12, current + delta));
		this.plugin.typographyManager.updateTypography();
		void this.plugin.saveSettings();
	}

	private registerViewCommands() {
		this.plugin.addCommand({
			id: 'toggle-writing-status-view',
			name: t('command.toggle-status-view'),
			icon: 'bar-chart-2',
			editorCallback: () => { void this.plugin.toggleStatusView(); }
		});

		this.plugin.addCommand({
			id: 'toggle-foreshadowing-view',
			name: t('command.toggle-foreshadowing-view'),
			icon: 'bookmark',
			editorCallback: () => { void this.plugin.toggleForeshadowingView(); }
		});

		this.plugin.addCommand({
			id: 'toggle-timeline-view',
			name: t('command.toggle-timeline-view'),
			icon: 'git-commit',
			editorCallback: () => { void this.plugin.toggleTimelineView(); }
		});

		this.plugin.addCommand({
			id: 'toggle-workbench-view',
			name: t('command.toggle-workbench-view'),
			icon: 'laptop',
			editorCallback: () => {
				void this.plugin.viewManager.toggleView('webnovel-workbench');
			}
		});

		this.plugin.addCommand({
			id: 'toggle-corkboard-view',
			name: t('command.open-corkboard'),
			icon: 'library',
			editorCallback: () => {
				void this.plugin.viewManager.toggleView('webnovel-corkboard');
			}
		});

		this.plugin.addCommand({
			id: 'toggle-lore-overview-view',
			name: t('command.open-lore-overview'),
			icon: 'book-marked',
			editorCallback: () => {
				void this.plugin.viewManager.toggleView('webnovel-lore-overview');
			}
		});

		this.plugin.addCommand({
			id: 'toggle-immersive-mode',
			name: t('command.toggle-immersive-mode'),
			icon: 'maximize-2',
			callback: () => { void this.plugin.immersiveModeManager.toggleImmersiveMode(); }
		});

		if (isDesktop()) { // Desktop-only four-region auxiliary toggle
			this.plugin.addCommand({
				id: 'toggle-immersive-auxiliary-regions',
				name: t('command.toggle-immersive-auxiliary-regions'),
				icon: 'panels-top-left',
				checkCallback: (checking: boolean) => {
					const canExecute = this.plugin.immersiveModeManager.canToggleAuxiliaryRegions();
					if (checking) {
						return canExecute;
					}
					if (canExecute) {
						void this.plugin.immersiveModeManager.toggleAllAuxiliaryRegions();
					}
					return canExecute;
				}
			});
		}
	}

	private registerTrackingCommands() {
		if (isDesktop()) {
			this.plugin.addCommand({
				id: 'toggle-tracking',
				name: t('command.toggle-tracking'),
				icon: 'timer',
				callback: () => {
					if (this.plugin.isTracking) this.plugin.stopTracking();
					else this.plugin.startTracking();
				}
			});
		}

		this.plugin.addCommand({
			id: 'reset-daily-stats',
			name: t('command.reset-daily-stats'),
			icon: 'trash-2',
			callback: () => {
				const today = window.moment().format('YYYY-MM-DD');
				const currentWords = this.plugin.historyManager.getDailyStat(today)?.addedWords ?? 0;
				new DailyStatsActionModal(
					this.plugin.app,
					currentWords,
					action => { void this.applyDailyStatsAction(action); }
				).open();
			}
		});
	}

	private async applyDailyStatsAction(action: DailyStatsAction): Promise<void> {
		const today = window.moment().format('YYYY-MM-DD');
		let successNotice: string;

		try {
			if (action.type === 'reset-all') {
				if (this.plugin.isTracking) {
					this.plugin.stopTracking();
				}
				this.plugin.historyManager.resetDailyStat(today);
				this.plugin.focusMs = 0;
				this.plugin.slackMs = 0;
				this.plugin.sessionAddedWords = 0;
				await this.plugin.editorTracker?.handleFileChange();
				successNotice = t('notice.daily-stats-reset');
			} else if (action.type === 'reset-words') {
				this.plugin.historyManager.setDailyWords(today, 0);
				this.plugin.sessionAddedWords = 0;
				successNotice = t('notice.daily-stats-words-cleared');
			} else {
				this.plugin.historyManager.setDailyWords(today, action.words);
				successNotice = t('notice.daily-stats-words-corrected', { count: String(action.words) });
			}

			await this.plugin.historyManager.saveHistory(true);
			this.plugin.refreshStatusViews();
			showPluginNotice(successNotice);
		} catch (error) {
			Logger.error('[CommandManager] 更新今日写作统计失败:', error);
			showWarningNotice(t('notice.daily-stats-update-failed'));
		}
	}

	private registerStickyNoteCommands() {
		this.plugin.addCommand({
			id: 'open-sticky-note-list',
			name: t('command.open-sticky-note-list'),
			icon: 'sticky-note',
			callback: () => {
				void this.plugin.viewManager.toggleView(VIEW_TYPES.STICKY_NOTE_LIST);
			}
		});

		if (isDesktop()) {
			this.plugin.addCommand({
				id: 'create-blank-sticky-note',
				name: t('command.create-blank-sticky-note'),
				icon: 'sticky-note',
				callback: () => {
					this.plugin.stickyNoteManager.createStickyNote({ content: '', title: t('notice.new-note-title') }).catch(console.error);
				}
			});

			this.plugin.addCommand({
				id: 'toggle-floating-notes',
				name: t('command.toggle-floating-notes'),
				icon: 'file-text',
				callback: () => {
					void this.plugin.toggleFloatingNotesVisibility();
				}
			});
		}
	}

	private registerChapterCommands() {
		this.plugin.addCommand({
			id: 'compare-chapter-snapshot',
			name: t('command.compare-chapter-snapshot'),
			icon: 'history',
			checkCallback: (checking: boolean) => {
				const snapshotMgr = this.plugin.services?.getOptional?.('ChapterSnapshotManager')
					?? (this.plugin as unknown as { chapterSnapshotManager?: { resolveCommandContext(): { file: TFile | null; ownerDocument: Document | null; sourceEditor: MarkdownView | null }; openComparison(opts: unknown): Promise<void> } }).chapterSnapshotManager;
				if (!snapshotMgr) return false;

				const ctx = snapshotMgr.resolveCommandContext();
				if (!ctx.file || !ctx.ownerDocument || !this.plugin.cacheManager.isEligibleForChapterList(ctx.file)) return false;

				const bookRoot = findBookRoot(this.plugin.app, this.plugin, ctx.file, true);

				if (checking) return true;

				const journeyService = this.plugin.services?.getOptional?.('WritingJourneyService')
					?? this.plugin.writingJourneyService;

				const ownerDocument = ctx.ownerDocument;
				void (async () => {
					const result = bookRoot ? await journeyService?.getJourneyLog(bookRoot) : null;
					await snapshotMgr.openComparison({
						file: ctx.file,
						ownerDocument,
						sourceEditor: ctx.sourceEditor,
						allJourneyEvents: result?.status === 'valid' ? result.log?.events : []
					});
				})().catch(err => Logger.error('[CommandManager] Failed to open snapshot comparison:', err));
				return true;
			}
		});

		this.plugin.addCommand({
			id: 'capture-cloud-chapter-snapshot',
			name: t('command.capture-cloud-chapter-snapshot'),
			icon: 'cloud-upload',
			checkCallback: (checking: boolean) => {
				if (this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return false;
				const cloudSnap = this.plugin.services?.getOptional?.('CloudSnapshotService');
				const snapshotMgr = this.plugin.services?.getOptional?.('ChapterSnapshotManager');
				if (!cloudSnap || !snapshotMgr) return false;
				const ctx = snapshotMgr.resolveCommandContext();
				if (!ctx.file || !this.plugin.cacheManager.isEligibleForChapterList(ctx.file)) return false;
				if (checking) return true;

				const targetFile = ctx.file;
				void (async () => {
					try {
						const res = await cloudSnap.captureSnapshotNow(targetFile);
						if (res.skippedUnchanged) {
							showPluginNotice(t('notice.cloud-s3-snapshot-unchanged'));
						} else {
							showPluginNotice(t('notice.cloud-s3-snapshot-saved'));
						}
					} catch (err) {
						showWarningNotice(t('notice.cloud-s3-snapshot-failed', {
							error: err instanceof Error ? err.message : String(err),
						}));
					}
				})();
				return true;
			}
		});

		this.plugin.addCommand({
			id: 'backup-important-data-to-cloud',
			name: t('command.backup-important-data-to-cloud'),
			icon: 'database-backup',
			checkCallback: (checking: boolean) => {
				if (this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return false;
				const backupService = this.plugin.services?.getOptional?.('CloudDataBackupService');
				if (!backupService) return false;
				if (checking) return true;

				void (async () => {
					try {
						await backupService.createBackupNow({ force: true });
						showPluginNotice(t('notice.cloud-backup-success'));
					} catch (err) {
						showWarningNotice(t('notice.cloud-backup-failed', {
							error: err instanceof Error ? err.message : String(err),
						}));
					}
				})();
				return true;
			}
		});

		this.plugin.addCommand({
			id: 'sync-latest-cloud-chapters',
			name: t('command.sync-latest-cloud-chapters'),
			icon: 'cloud-download',
			checkCallback: (checking: boolean) => {
				if (this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return false;
				const cloudSnap = this.plugin.services?.getOptional?.('CloudSnapshotService');
				const relayService = this.plugin.services?.getOptional?.('CloudChapterRelayService');
				if (!cloudSnap || !relayService) return false;
				if (checking) return true;
				new CloudLatestChapterSyncModal(this.plugin.app, cloudSnap, relayService).open();
				return true;
			}
		});

		this.plugin.addCommand({
			id: 'sync-cloud-important-data',
			name: t('command.sync-cloud-important-data'),
			icon: 'refresh-cw',
			checkCallback: (checking: boolean) => {
				if (this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return false;
				const dataSyncService = this.plugin.services?.getOptional?.('CloudDataSyncService');
				if (!dataSyncService) return false;
				if (checking) return true;
				new CloudDataSyncModal(this.plugin.app, dataSyncService).open();
				return true;
			}
		});

		this.plugin.addCommand({
			id: 'bulk-backup-chapters-to-cloud',
			name: t('command.bulk-backup-chapters-to-cloud'),
			icon: 'folder-up',
			checkCallback: (checking: boolean) => {
				if (this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return false;
				const cloudSnap = this.plugin.services?.getOptional?.('CloudSnapshotService');
				if (!cloudSnap) return false;
				if (checking) return true;

				void (async () => {
					try {
						const res = await cloudSnap.backupAllChaptersInitial({
							getEligibleFiles: () => this.plugin.app.vault
								.getMarkdownFiles()
								.filter(f => this.plugin.cacheManager.isEligibleForChapterList(f)),
						});
						showPluginNotice(t('notice.cloud-bulk-init-done', {
							uploaded: res.uploaded,
							skipped: res.skipped,
							failed: res.failed,
						}));
					} catch (err) {
						showWarningNotice(t('notice.cloud-bulk-init-failed', {
							error: err instanceof Error ? err.message : String(err),
						}));
					}
				})();
				return true;
			}
		});
		this.plugin.addCommand({
			id: 'set-chapter-word-goal',
			name: t('command.set-chapter-goal'),
			icon: 'target',
			editorCallback: (_editor, view) => {
				const currentFile = view.file;
				if (currentFile instanceof TFile) {
					new GoalModal(this.plugin.app, this.plugin, currentFile).open();
				}
			}
		});

		this.plugin.addCommand({
			id: 'go-to-previous-chapter',
			name: t('command.go-to-previous-chapter'),
			icon: 'arrow-left',
			checkCallback: (checking: boolean) => {
				const ctx = this.resolveChapterCommandContext();
				if (!ctx) return false;
				if (checking) return true;
				this.runChapterNavigation(ctx.leaf, () => this.goToPreviousChapter(ctx));
				return true;
			}
		});

		this.plugin.addCommand({
			id: 'create-next-chapter',
			name: t('command.create-next-chapter'),
			icon: 'file-plus',
			checkCallback: (checking: boolean) => {
				const ctx = this.resolveChapterCommandContext();
				if (!ctx) return false;
				if (checking) return true;
				this.runChapterNavigation(ctx.leaf, () => this.goToOrCreateNextChapter(ctx));
				return true;
			}
		});

		this.plugin.addCommand({
			id: 'split-chapter-at-cursor',
			name: t('command.split-chapter-at-cursor'),
			icon: 'scissors',
			editorCheckCallback: (checking, editor, view) => {
				if (!(view instanceof MarkdownView)) return false;
				if (checking) return true;

				void (async () => {
					try {
						await splitChapterAtCursor({
							app: this.plugin.app,
							view,
							editor,
							settings: this.plugin.settings,
							onRequestName: async (suggestedName, folder, reason, cascadePlan) => {
								return await ChapterSplitCollisionModal.promptResolution(
									this.plugin.app,
									suggestedName,
									folder,
									reason,
									cascadePlan ?? null
								);
							},
							onRefreshExplorer: () => {
								this.plugin.fileExplorerPatcher?.refreshManually();
							},
							writingJourneyService: this.plugin.writingJourneyService,
							plugin: this.plugin,
							onStructuralEdit: (file, preContent, postContent) => {
								this.plugin.editorTracker?.handleStructuralEdit(file, preContent, postContent);
							}
						});
					} catch (err) {
						Logger.error('[CommandManager] Unexpected error splitting chapter:', err);
						showWarningNotice(t('notice.split-chapter-create-failed', { error: String(err) }));
					}
				})();

				return true;
			}
		});

		this.plugin.addCommand({
			id: 'rebuild-folder-cache',
			name: t('command.rebuild-folder-cache'),
			icon: 'database',
			callback: async () => {
				if (!this.plugin.settings.showExplorerCounts) {
					showWarningNotice(t('notice.enable-explorer-counts-first'));
					return;
				}

				this.plugin.cacheManager.clearCache();
				const notice = showPluginNotice(t('notice.rebuilding-explorer-cache'), 0);
				try {
					await this.plugin.cacheManager.buildInitialCache(
						this.plugin.app.vault,
						this.plugin.calculateAccurateWords.bind(this.plugin),
						this.plugin.cacheManager.isEligibleForWordCount.bind(this.plugin.cacheManager)
					);
					notice?.hide();
					this.plugin.refreshFolderCounts();
					showPluginNotice(t('notice.cache-rebuild-complete'));
				} catch (error) {
					notice?.hide();
					showWarningNotice(t('notice.cache-rebuild-failed', { error: String(error) }));
					console.error('[Plugin] 缓存重建失败:', error);
				}
			}
		});

		this.plugin.addCommand({
			id: 'refresh-chapter-sort',
			name: t('command.refresh-chapter-sort'),
			icon: 'sort-asc',
			callback: () => {
				if (!this.plugin.settings.enableSmartChapterSort) {
					showWarningNotice(t('notice.enable-smart-sort-first'));
					return;
				}
				this.plugin.fileExplorerPatcher.refreshManually();
				showPluginNotice(t('notice.chapter-sort-refreshed'));
			}
		});
	}

	private resolveChapterCommandContext(): ChapterCommandContext | null {
		const immersiveManager = this.plugin.immersiveModeManager;
		const immersiveActive = immersiveManager.isImmersiveSessionActive();
		const view = immersiveActive
			? immersiveManager.getActiveSessionMainView()
			: this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
		const file = view?.file;
		if (!view || !file) {
			return null;
		}
		return { view, leaf: view.leaf, file, sourcePath: file.path, immersiveActive };
	}

	private isChapterContextStillCurrent(ctx: ChapterCommandContext): boolean {
		const current = this.resolveChapterCommandContext();
		return Boolean(
			current
			&& current.immersiveActive === ctx.immersiveActive
			&& current.view === ctx.view
			&& current.leaf === ctx.leaf
			&& current.file === ctx.file
			&& current.sourcePath === ctx.sourcePath
		);
	}

	private runChapterNavigation(leaf: WorkspaceLeaf, task: () => Promise<void>): void {
		if (this.chapterNavigationLeaves.has(leaf)) {
			return;
		}
		this.chapterNavigationLeaves.add(leaf);
		void (async () => {
			try {
				await task();
			} catch (error) {
				Logger.error('[CommandManager] Chapter navigation failed:', error);
			} finally {
				this.chapterNavigationLeaves.delete(leaf);
			}
		})();
	}

	private getCanonicalChapterNeighbor(file: TFile, offset: -1 | 1): TFile | null {
		const manager = this.plugin.immersiveManuscriptManager;
		const chapters = this.plugin.immersiveModeManager.isManuscriptModeActive() && manager.getVisibleBookChaptersForFile
			? manager.getVisibleBookChaptersForFile(file, file.path)
			: manager.getBookChaptersForFile(file);
		const currentIndex = chapters.findIndex(chapter => chapter.path === file.path);
		return currentIndex === -1 ? null : (chapters[currentIndex + offset] ?? null);
	}

	private async openChapter(file: TFile, ctx: ChapterCommandContext): Promise<void> {
		if (this.plugin.immersiveModeManager.isManuscriptModeActive()) {
			await this.plugin.immersiveModeManager.navigateManuscriptChapter(file);
			return;
		}
		await ctx.leaf.openFile(file, { active: true });
	}

	private async goToPreviousChapter(ctx: ChapterCommandContext): Promise<void> {
		const previousChapter = this.getCanonicalChapterNeighbor(ctx.file, -1);
		if (!previousChapter) return;
		await this.openChapter(previousChapter, ctx);
	}

	private async goToOrCreateNextChapter(ctx: ChapterCommandContext): Promise<void> {
		const nextChapter = this.getCanonicalChapterNeighbor(ctx.file, 1);
		if (nextChapter) {
			await this.openChapter(nextChapter, ctx);
			return;
		}

		const currentFile = ctx.file;
		const folder = currentFile.parent;
		const siblingNames = folder
			? folder.children
				.filter((f): f is TFile => f instanceof TFile && f.extension === 'md')
				.map(f => f.basename)
			: [];

		const suggestedFileName = ChapterSorter.getNextChapterName(currentFile.basename, siblingNames);
		if (!suggestedFileName) {
			showWarningNotice(t('notice.chapter-number-unrecognized'));
			return;
		}
		const newFileName = suggestedFileName.replace(/\.md$/i, '').trimEnd() + '.md';

		const newFilePath = folder && folder.path !== '/' ? `${folder.path}/${newFileName}` : newFileName;
		const existingFile = this.plugin.app.vault.getAbstractFileByPath(newFilePath);
		if (existingFile instanceof TFile) {
			await this.openChapter(existingFile, ctx);
			return;
		}

		let templateContent: string | null;
		try {
			templateContent = await resolveChapterTemplateContent(this.plugin.app, this.plugin.settings);
		} catch (error) {
			Logger.error('Failed to read chapter template:', error);
			templateContent = '';
		}
		if (templateContent === null || !this.isChapterContextStillCurrent(ctx)) {
			return;
		}

		const existingAfterTemplate = this.plugin.app.vault.getAbstractFileByPath(newFilePath);
		if (existingAfterTemplate instanceof TFile) {
			await this.openChapter(existingAfterTemplate, ctx);
			return;
		}

		let newFile: TFile;
		try {
			this.plugin.writingJourneyService?.markHandledCreate(newFilePath);
			newFile = await this.plugin.app.vault.create(newFilePath, templateContent);
		} catch (error) {
			Logger.error('[CommandManager] Failed to create next chapter:', error);
			showWarningNotice(t('notice.chapter-create-failed', { error: String(error) }));
			return;
		}

		const bookRoot = findBookRoot(this.plugin.app, this.plugin, currentFile, true);
		if (bookRoot && this.plugin.writingJourneyService) {
			try {
				await this.plugin.writingJourneyService.recordChapterCreated(bookRoot, newFilePath, newFile.basename, 'create-next');
			} catch (journeyErr) {
				Logger.error('[CommandManager] Failed to record writing journey event for create-next:', journeyErr);
			}
		}

		showPluginNotice(t('notice.chapter-created', { name: newFileName }));
		// 延迟触发文件树重排序，确保 DOM 挂载完成后自动恢复规则排序
		window.setTimeout(() => {
			this.plugin.fileExplorerPatcher?.refreshManually();
		}, 100);

		if (this.isChapterContextStillCurrent(ctx)) {
			await this.openChapter(newFile, ctx);
		}
	}

	private registerForeshadowingCommands() {
		this.plugin.addCommand({
			id: 'mark-as-foreshadowing',
			name: t('command.mark-as-foreshadowing'),
			icon: 'flag',
			editorCheckCallback: (checking, editor, view) => {
				const file = view.file;
				if (!file) return false;
				if (checking) return true;

				const initialText = getSelectedOrCursorWord(editor);

				if (!this.plugin.foreshadowingManager) return false;
				const fm = this.plugin.foreshadowingManager;
				const folderPath = findBookRoot(this.plugin.app, this.plugin, file) || '';
				const submitCallback = (
					description: string,
					tags: string[],
					expectedRecovery?: ForeshadowingExpectedRecovery
				) => {
					void (async () => {
						try {
							const { file: foreshadowFile, merged } = await fm.addForeshadowing(
								file,
								initialText,
								description,
								tags,
								expectedRecovery ? { expectedRecovery } : undefined
							);
							if (merged) {
								showPluginNotice(t('notice.foreshadowing-merged', { name: foreshadowFile.name }), 5000);
							} else {
								showPluginNotice(t('notice.foreshadowing-marked', { name: foreshadowFile.name }), 5000);
							}
							if (isDesktop()) {
								const notice = showPluginNotice(t('notice.foreshadowing-click-to-open'), 8000);
								if (notice) {
									notice.messageEl.addClass('wn-clickable');
									notice.messageEl.onclick = () => {
										void fm.openForeshadowingFile(foreshadowFile);
										notice.hide();
									};
								}
							}
						} catch (err) {
							console.error('[ForeshadowingManager] addForeshadowing failed:', err);
							showWarningNotice(t('notice.foreshadowing-mark-failed', { error: String(err) }));
						}
					})();
				};

				if (fm.foreshadowingFileExists(file)) {
					void (async () => {
						let extraTags: string[] = [];
						let existingDescriptions: Array<string | { description: string; status?: ForeshadowingStatus }> = [];
						try {
							extraTags = await fm.getExistingTags(file);
							existingDescriptions = typeof fm.getExistingDescriptionOptions === 'function'
								? await fm.getExistingDescriptionOptions(file)
								: await fm.getExistingDescriptions(file);
						} catch (err) {
							console.error('[CommandManager] load existing tags/descriptions failed:', err);
						}
						new ForeshadowingInputModal(this.plugin.app, this.plugin, file.basename, initialText, submitCallback, extraTags, existingDescriptions, folderPath).open();
					})();
				} else {
					const fileName = this.plugin.settings.foreshadowing?.fileName || getDefaultFileName('foreshadowingFileName');
					new ConfirmCreateForeshadowingFileModal(this.plugin.app, fileName, folderPath, () => {
						void (async () => {
							let extraTags: string[] = [];
							let existingDescriptions: Array<string | { description: string; status?: ForeshadowingStatus }> = [];
							try {
								extraTags = await fm.getExistingTags(file);
								existingDescriptions = typeof fm.getExistingDescriptionOptions === 'function'
									? await fm.getExistingDescriptionOptions(file)
									: await fm.getExistingDescriptions(file);
							} catch (err) {
								console.error('[CommandManager] load existing tags/descriptions failed:', err);
							}
							new ForeshadowingInputModal(this.plugin.app, this.plugin, file.basename, initialText, submitCallback, extraTags, existingDescriptions, folderPath).open();
						})();
					}).open();
				}
				return true;
			}
		});

		this.plugin.addCommand({
			id: 'mark-foreshadowing-recovered',
			name: t('command.mark-foreshadowing-recovered'),
			icon: 'check-circle',
			editorCheckCallback: (checking, editor, view) => {
				const file = view.file;
				if (!file) return false;

				const foreshadowingFileName = (this.plugin.settings.foreshadowing?.fileName || getDefaultFileName('foreshadowingFileName')) + '.md';
				if (file.name !== foreshadowingFileName) return false;
				if (checking) return true;
				if (!this.plugin.foreshadowingManager) return false;
				const fm = this.plugin.foreshadowingManager;

				const cursorLine = editor.getCursor().line;
				const entry = fm.getEntryAtCursor(editor, cursorLine);

				if (entry) {
					new ForeshadowingRecoveryModal(
						this.plugin.app,
						this.plugin,
						entry.contentPreview,
						findBookRoot(this.plugin.app, this.plugin, file) || '',
						(selectedChapters) => {
							void (async () => {
								try {
									const success = await fm.markAsRecovered(
										file, entry.description, selectedChapters
									);
									if (success) {
										const links = selectedChapters.map(c => `[[${c}]]`).join('、');
										showPluginNotice(t('notice.foreshadowing-recovered', { links }));
									} else {
										showWarningNotice(t('notice.foreshadowing-entry-not-found'));
									}
								} catch (err) {
									console.error('[CommandManager] markAsRecovered failed:', err);
									showWarningNotice(t('notice.foreshadowing-recovery-failed', { error: String(err) }));
								}
							})();
						},
						'final'
					).open();
					return true;
				} else {
					showPluginNotice(t('notice.foreshadowing-cursor-hint'));
					return true;
				}
			}
		});

		this.plugin.addCommand({
			id: 'recover-foreshadowing-here',
			name: t('command.recover-foreshadowing-here'),
			icon: 'bookmark-check',
			editorCheckCallback: (checking, editor, view) => {
				const file = view.file;
				if (!file || !this.plugin.foreshadowingManager) return false;
				if (checking) return true;

				const fm = this.plugin.foreshadowingManager;
				const selectedText = getSelectedOrCursorWord(editor);
				const folderPath = findBookRoot(this.plugin.app, this.plugin, file) || '';
				const foreshadowFile = fm.findForeshadowingFile(folderPath);
				if (!foreshadowFile) {
					showWarningNotice(t('notice.no-recoverable-foreshadowing'));
					return true;
				}

				void (async () => {
					try {
						const content = await this.plugin.app.vault.read(foreshadowFile);
						fm.ensureNormalizedTagFormat?.(foreshadowFile, content);
						const recoverableEntries = fm.parseEntries(content).filter(
							entry => entry.status === ForeshadowingStatus.Planned
								|| entry.status === ForeshadowingStatus.Pending
								|| entry.status === ForeshadowingStatus.PartiallyRecovered
						);
						if (recoverableEntries.length === 0) {
							showWarningNotice(t('notice.no-recoverable-foreshadowing'));
							return;
						}

						new ForeshadowingRecoveryModal(
							this.plugin.app,
							this.plugin,
							'',
							folderPath,
							() => {},
							'selectable',
							selectedText,
							{
								defaultChapterFile: file,
								selectableEntries: recoverableEntries,
								onSelectSubmit: (selectedDescription, recoveryFileNames, isStage, note, quote) => {
									void (async () => {
										try {
											const success = isStage
												? await fm.markAsPartiallyRecovered(
													foreshadowFile,
													selectedDescription,
													recoveryFileNames[0] || '',
													note,
													quote
												)
												: await fm.markAsRecovered(
													foreshadowFile,
													selectedDescription,
													recoveryFileNames,
													note,
													quote
												);
											if (success) {
												showPluginNotice(isStage
													? t('common.status-updated', { status: getForeshadowingStatusText(ForeshadowingStatus.PartiallyRecovered) })
													: t('notice.foreshadowing-recovered', { links: recoveryFileNames.map(c => `[[${c}]]`).join('、') }));
											} else {
												showWarningNotice(t('notice.foreshadowing-entry-not-found'));
											}
										} catch (err) {
											console.error('[CommandManager] recover-foreshadowing-here failed:', err);
											showWarningNotice(t('notice.foreshadowing-recovery-failed', { error: String(err) }));
										}
									})();
								}
							}
						).open();
					} catch (err) {
						console.error('[CommandManager] load foreshadowings for recovery failed:', err);
						showWarningNotice(t('notice.foreshadowing-recovery-failed', { error: String(err) }));
					}
				})();
				return true;
			}
		});
	}

	/**
	 * 注册“添加到时间线”命令面板命令
	 * 全平台通用（解决移动端无右键菜单导致无法快捷添加时间线的问题）
	 */
	private registerTimelineCommands() {
		this.plugin.addCommand({
			id: 'add-to-timeline',
			name: t('command.add-to-timeline'),
			icon: 'clock',
			editorCheckCallback: (checking, editor, view) => {
				const file = view.file;
				if (!file) return false;
				if (checking) return true;

				const initialText = getSelectedOrCursorWord(editor);

				const folderPath = findBookRoot(this.plugin.app, this.plugin, file) || '';
				const tlManager = this.plugin.timelineManager;
				const tlFile = tlManager.getTimelineFile(folderPath);
				const chapterRef = ChapterSorter.generateChapterLinktext(
					this.plugin.app,
					this.plugin,
					file,
					folderPath,
					{ sourcePath: tlFile?.path, useAlias: false }
				);

				// 读取已有条目中的类型与节点，传入 Modal 供下拉选择
				void (async () => {
					try {
						const localTypes: string[] = [];
						const existingNodes: Array<{ time: string; type?: string; lores?: string[] }> = [];
						if (tlFile) {
							const tlContent = await this.plugin.app.vault.read(tlFile);
							const tlEntries = tlManager.parseEntries(tlContent, folderPath);
							localTypes.push(
								...new Set(tlEntries.map((e: TimelineEntry) => e.type).filter((type): type is string => Boolean(type)))
							);
							for (const e of tlEntries) {
								const t = typeof e.time === 'string' ? e.time.trim() : '';
								const type = e.type?.trim() || undefined;
								if (t) existingNodes.push({ time: t, type, lores: e.lores });
							}
						}

						new TimelineAddModal(
							this.plugin.app,
							this.plugin,
							initialText,
							chapterRef,
							folderPath,
							(result) => {
								tlManager.appendEntry(result, folderPath).then(async () => {
									showPluginNotice(t('notice.timeline-added'));

									// 刷新已打开的时间线视图
									const leaves = this.plugin.app.workspace.getLeavesOfType(VIEW_TYPES.TIMELINE);
									if (leaves.length > 0) {
										// 给文件写入一点时间后再刷新视图
										await new Promise(resolve => window.setTimeout(resolve, 100));
										const refreshPromise = leaves[0].view.refresh?.();
										if (refreshPromise instanceof Promise) {
											await refreshPromise;
										}
									}
								}).catch(console.error);
							},
							false,
							localTypes,
							initialText,
							undefined,
							existingNodes
						).open();
					} catch (err) {
						console.error('[CommandManager] add-to-timeline failed:', err);
					}
				})();
				return true;
			}
		});
	}

	/**
	 * 注册“添加新设定”全平台命令面板命令
	 */
	private registerLoreCommands() {
		this.plugin.addCommand({
			id: 'add-new-lore',
			name: t('command.add-new-lore'),
			icon: 'book-plus',
			editorCallback: (editor, view) => {
				const activeFile = view.file;
				const folderPath = activeFile ? (findBookRoot(this.plugin.app, this.plugin, activeFile) || '') : '';
				const initialName = getSelectedOrCursorWord(editor);
				new AddLoreModal(this.plugin.app, this.plugin, initialName, folderPath).open();
			}
		});

		this.plugin.addCommand({
			id: 'refresh-lore-cache',
			name: t('command.refresh-lore-cache'),
			icon: 'refresh-cw',
			callback: async () => {
				const notice = showPluginNotice(t('notice.rebuilding-lore-cache'), 0);
				try {
					await this.plugin.characterManager.rebuildCache();
					const stats = await this.plugin.loreSyncService.bulkRefresh();
					notice?.hide();
					this.plugin.app.workspace.trigger('webnovel-workbench-lore-updated');
					showPluginNotice(t('notice.lore-cache-refreshed', {
						total: String(stats.total),
						success: String(stats.success),
						failed: String(stats.failed)
					}));
				} catch (error) {
					notice?.hide();
					console.error('[CommandManager] 重建设定缓存失败:', error);
					showWarningNotice(t('notice.lore-cache-refresh-failed', { error: String(error) }));
				}
			}
		});
	}

	private registerMobileCommands() {
		// 复制本文档：桌面端和移动端均生效（移动端无右键菜单，该命令尤为实用）
		this.plugin.addCommand({
			id: 'copy-full-content-mobile',
			name: t('command.copy-document'),
			icon: 'copy',
			editorCallback: (editor, view) => {
				void copyDocumentContent(view.file?.basename ?? '', editor.getValue(), { includeFootnotes: this.plugin.settings.includeFootnotes });
			}
		});
	}

	private registerHomepageCommands() {
		this.plugin.addCommand({
			id: 'open-creative-homepage',
			name: t('command.open-creative-homepage'),
			icon: 'home',
			editorCallback: () => {
				const file = this.plugin.homepageManager?.getHomepageFile();
				if (file) {
					void this.plugin.app.workspace.getLeaf(false).openFile(file);
				} else {
					showPluginNotice(t('notice.homepage-file-not-exist'));
				}
			}
		});
	}

	private registerSearchCommands() {
		this.plugin.addCommand({
			id: 'advanced-webnovel-search',
			name: t('command.advanced-search'),
			icon: 'search',
			callback: () => {
				const sourceLeaf = this.plugin.immersiveModeManager.getSearchSourceLeaf();
				new AdvancedSearchModal(this.plugin.app, this.plugin, sourceLeaf).open();
			}
		});

		this.plugin.addCommand({
			id: 'clear-workbench-filter',
			name: t('command.clear-workbench-filter'),
			icon: 'x-circle',
			checkCallback: (checking) => {
				const activeView = this.plugin.app.workspace.getActiveViewOfType(WorkbenchView);
				let targetView = activeView;
				if (!targetView) {
					const leaf = this.plugin.app.workspace.getLeavesOfType(VIEW_TYPES.WORKBENCH).find(l => l.view instanceof WorkbenchView);
					if (leaf && leaf.view instanceof WorkbenchView) {
						targetView = leaf.view;
					}
				}
				if (targetView) {
					if (!checking) {
						targetView.clearSearchInput();
					}
					return true;
				}
				return false;
			}
		});
	}

	private registerProofreadingCommands() {
		this.plugin.addCommand({
			id: 'annotate-to-dictionary',
			name: t('command.annotate-to-dictionary'),
			icon: 'spell-check',
			editorCheckCallback: (checking, editor, view) => {
				const file = view.file;
				const selection = editor.getSelection();
				const isEligible = isSelectionEligibleForAnnotate(
					selection,
					file,
					(p) => this.plugin.proofreadingManager?.isFileInsideDictionary(p) ?? false
				);

				if (!isEligible) {
					return false;
				}

				if (checking) {
					return true;
				}

				void (async () => {
					if (!this.plugin.proofreadingManager) return;
					try {
						await this.plugin.proofreadingManager.prepareDictionaryForEditing();
						new AnnotateDictModal(this.plugin.app, this.plugin, selection.trim()).open();
					} catch {
						showWarningNotice(t('notice.proofreading-prepare-failed'));
					}
				})();

				return true;
			}
		});
	}

	private registerEditorTypewriterCommands(): void {
		this.plugin.addCommand({
			id: 'toggle-editor-typewriter',
			name: t('command.toggle-editor-typewriter'),
			icon: 'align-center',
			callback: async () => {
				await this.toggleEditorTypewriter();
			}
		});
	}

	private async toggleEditorTypewriter(): Promise<void> {
		if (!this.plugin.settings.editorTypewriter) {
			this.plugin.settings.editorTypewriter = {
				enabled: false,
				centerOffset: 0,
				unfocusedOpacity: 0.4
			};
		}

		const previousState = this.plugin.settings.editorTypewriter.enabled;
		const nextState = !previousState;
		this.plugin.settings.editorTypewriter.enabled = nextState;

		try {
			await this.plugin.saveSettings();
		} catch (error) {
			this.plugin.settings.editorTypewriter.enabled = previousState;
			Logger.error('[CommandManager] 切换普通编辑打字机滚动失败:', error);
			showWarningNotice(t('notice.save-settings-failed'));
			return;
		}

		try {
			this.refreshOpenEditors();
		} catch (error) {
			Logger.error('[CommandManager] 刷新普通编辑打字机状态失败:', error);
		}
		showWarningNotice(
			nextState
				? t('notice.editor-typewriter-enabled')
				: t('notice.editor-typewriter-disabled')
		);
	}

	private refreshOpenEditors(): void {
		const leaves = this.plugin.app.workspace.getLeavesOfType('markdown');
		for (const leaf of leaves) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.editor) {
				const cm = (view.editor as unknown as { cm?: { dispatch: (tr: Record<string, unknown>) => void } }).cm;
				if (cm && typeof cm.dispatch === 'function') {
					cm.dispatch({});
				}
			}
		}
	}
}
