import { configurePluginNotices, showPluginNotice, showWarningNotice } from '../services/PluginNoticeService';
import { TFile, type Plugin } from 'obsidian';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import type { ServiceRegistry } from './ServiceRegistry';
import { DEFAULT_SETTINGS, PLATFORM_DELAYS } from '../constants';
import { isMobile, getPlatformTier } from '../utils';
import { detectLocale, setLocale, t } from '../i18n';
import { CacheManager } from '../services/CacheManager';
import { AdaptiveDebounceManager } from '../services/AdaptiveDebounceManager';
import { SettingsManager } from './SettingsManager';
import { CharacterManager } from '../services/CharacterManager';
import { LoreSyncService } from '../services/LoreSyncService';
import { HistoryDataManager } from '../services/HistoryDataManager';
import { StickyNoteDataManager } from '../services/StickyNoteDataManager';
import { ChapterMergeManager } from '../services/ChapterMergeManager';
import { FileExplorerPatcher } from '../services/FileExplorerPatcher';
import { WordCounter } from '../services/WordCounter';
import { ImmersiveModeManager } from '../ui/ImmersiveModeManager';
import { CommandManager } from './CommandManager';
import { ViewManager } from './ViewManager';
import { MenuManager } from './MenuManager';
import { StatisticsManager } from '../services/StatisticsManager';
import { WorkerManager } from '../services/WorkerManager';
import { MarkdownPostProcessor } from '../services/MarkdownPostProcessor';
import { HomepageManager } from '../services/HomepageManager';
import { EditorTracker } from '../services/EditorTracker';
import { StyleManager } from '../services/StyleManager';
import { FileEventManager } from '../services/FileEventManager';
import { ForeshadowingManager } from '../services/ForeshadowingManager';
import { TaskManager } from '../services/TaskManager';
import { TimelineManager } from '../services/TimelineManager';
import { ChapterReferenceService } from '../services/ChapterReferenceService';
import { RelationGraphManager } from '../services/RelationGraphManager';
import { TypographyManager } from '../services/TypographyManager';
import { ChapterSorter } from '../services/ChapterSorter';
import { findBookRootByPath } from '../utils/chapterLinkSync';
import { getDefaultFileNameCandidates } from '../i18n/data-keys';
import { ObsOverlayServer } from '../services/ObsServer';
import { MobileFloatingStats } from '../ui/MobileFloatingStats';
import { DICT_FOLDER_NAME, DICT_FOLDER_NAME_EN, ProofreadingManager } from '../services/ProofreadingManager';
import { WritingJourneyService } from '../services/WritingJourneyService';
import { ImmersiveReferenceManager } from '../services/ImmersiveReferenceManager';
import { ImmersiveManuscriptManager } from '../services/ImmersiveManuscriptManager';
import { Logger } from '../utils/Logger';
import { LoreCardRenderer } from '../ui/components/LoreCardRenderer';
import { LoreCardPreview } from '../ui/components/LoreCardPreview';
import { LoreHoverPopover } from '../ui/LoreHoverPopover';
import { SingleSelectDropdown } from '../ui/components/SingleSelectDropdown';
import { MultiSelectDropdownPopover } from '../ui/components/MultiSelectDropdown';
import { SearchableSelect } from '../ui/components/SearchableSelect';
import { GraphRenderer } from '../ui/components/GraphRenderer';
import { NativeSnapshotService } from '../services/NativeSnapshotService';
import { ChapterSnapshotManager } from '../services/ChapterSnapshotManager';
import { LocalCredentialStore } from '../services/cloud/LocalCredentialStore';
import { CloudSnapshotService, sanitizeDeviceTag } from '../services/cloud/CloudSnapshotService';
import {
	CloudDataBackupService,
	shouldIncludeInCloudBackupCoreDocs,
	shouldIncludeInCloudBackupOtherDocs,
} from '../services/cloud/CloudDataBackupService';
import { CloudChapterRelayService } from '../services/cloud/CloudChapterRelayService';
import { CloudDataSyncService } from '../services/cloud/CloudDataSyncService';
import { CloudLatestChapterSyncModal } from '../ui/cloud/CloudLatestChapterSyncModal';
import { CloudDataSyncModal } from '../ui/cloud/CloudDataSyncModal';
import { ReleaseNoteModal } from '../ui/ReleaseNoteModal';
import {
	CURRENT_RELEASE_ANNOUNCEMENT,
	shouldShowReleaseAnnouncement,
} from '../services/ReleaseAnnouncementService';
import type { CloudBackupCoreDoc, CloudDataSyncResult } from '../types/cloudSnapshot';
import type { AccurateCountSettings } from '../types/settings';
import { getCandidateNames } from '../utils/path';

/**
 * 启动宿主插件类型
 * 插件主类同时继承自 Obsidian Plugin 并实现 WebNovelAssistantPlugin 门面
 * settings 使用插件自有声明，避免与 SDK 1.13 新增的同名字段合并。
 */
export type BootstrapperHost = Omit<Plugin, 'settings'> & WebNovelAssistantPlugin & {
	editorTracker: EditorTracker;
	setupModalObserver(): void;
	setupHomepage(): void;
	loadFloatingNotes(): Promise<void>;
	mountFloatingNotes?(): void;
	registerCommonRibbonIcons(): void;
	registerSettingsTab(): void;
	registerWordCountGutter(): void;
	registerEditorExtensions(): void;
	registerEditorContextMenu(): void;
	isLayoutReady: boolean;
};

/**
 * 插件服务启动器 (PluginBootstrapper)
 *
 * 负责分阶段构造并向 ServiceRegistry 注册插件的核心管理器与服务。
 * - 构造函数阶段：注册基础无设置依赖的服务。
 * - 运行时阶段：在设置与基础数据加载后注册依赖 settings/runtime 的服务。
 */
export class PluginBootstrapper {
	private shutdownPromise: Promise<void> | null = null;
	private releaseNotices: (() => void) | null = null;

	constructor(
		private plugin: BootstrapperHost,
		private services: ServiceRegistry
	) {}

	async bootstrap(): Promise<void> {
		try {
			this.releaseNotices = configurePluginNotices(
				() => !this.plugin.isUnloading && this.plugin.settings?.showNotices === true,
				() => !this.plugin.isUnloading
			);
			this.plugin.register(this.releaseNotices);
			const bootstrapStartTime = performance.now();
			const tSettingsStart = performance.now();
			await this.plugin.loadSettings();
			if (this.plugin.isUnloading) return;
			const settingsDuration = performance.now() - tSettingsStart;

			ChapterSorter.setCustomRules(this.plugin.settings.chapterNamingRules || []);

			const tLocaleStart = performance.now();
			const langSetting = this.plugin.settings.language || 'auto';
			const locale = langSetting === 'auto' ? detectLocale() : langSetting;
			await setLocale(locale);
			const localeDuration = performance.now() - tLocaleStart;

			if (this.plugin.settings.homepageWelcome === '欢迎回到创作中心' || this.plugin.settings.homepageWelcome === 'Welcome back to your creative space') {
				this.plugin.settings.homepageWelcome = '';
				void this.plugin.saveSettings();
			}

			// Migrate legacy plaintext Fast Note Sync apiToken from data.json into LocalCredentialStore
			if (this.plugin.settings?.snapshot?.fastNoteSync?.apiToken?.trim()) {
				const creds = this.services.getIfInstantiated('LocalCredentialStore')
					?? (this.services.has('LocalCredentialStore') ? this.services.get('LocalCredentialStore') : undefined);
				if (creds) {
					if (!creds.getFastNoteSyncApiToken()) {
						creds.saveFastNoteSyncApiToken(this.plugin.settings.snapshot.fastNoteSync.apiToken);
					}
					this.plugin.settings.snapshot.fastNoteSync.apiToken = '';
					void this.plugin.saveSettings();
				}
			}

			this.plugin.loreSyncService.initialize();

			let historyDuration = 0;
			const cacheDuration = 0;
			let notesDuration = 0;

			const historyPromise = (async () => {
				const start = performance.now();
				try {
					return await this.plugin.historyManager.loadHistory();
				} finally {
					historyDuration = performance.now() - start;
				}
			})();
			const notesPromise = (async () => {
				const start = performance.now();
				try {
					return await this.plugin.loadFloatingNotes();
				} finally {
					notesDuration = performance.now() - start;
				}
			})();

			await Promise.all([historyPromise, notesPromise]);
			if (this.plugin.isUnloading) return;

			const tSyncSetupStart = performance.now();

			if (this.plugin.settings.showFloatingNotes === false) {
				const mainDoc = this.plugin.app.workspace?.containerEl?.ownerDocument;
				mainDoc?.body?.classList?.add('webnovel-notes-hidden');
				if (typeof activeDocument !== 'undefined' && activeDocument !== mainDoc) {
					activeDocument.body?.classList?.add('webnovel-notes-hidden');
				}
			}

			this.registerCloudEventListeners();
			this.plugin.setupModalObserver();

			this.plugin.registerEvent(this.plugin.app.workspace.on('webnovel:notes-changed', () => {
				this.plugin.stickyNoteManager?.syncFloatingNotes();
			}));

			this.plugin.registerEvent(this.plugin.app.workspace.on('layout-change', () => {
				this.plugin.adaptiveDebounceManager.debounceFixed('folder-refresh', () => {
					this.plugin.refreshFolderCounts();
				}, 500);
			}));

			this.registerCoreRuntimeServices();

			const tFileEventsStart = performance.now();
			this.plugin.fileEventManager.setup();
			const fileEventsDuration = performance.now() - tFileEventsStart;
			this.plugin.statisticsManager.setup();
			this.plugin.workerManager.setup();

			this.plugin.registerMarkdownPostProcessor(this.plugin.markdownPostProcessor.getProcessor());

			if (this.plugin.settings.eyeCareEnabled) this.plugin.styleManager?.applyEyeCare();

			this.registerFeatureServices();

			const isColdStartup = this.plugin.app.workspace?.layoutReady === false;

			this.plugin.app.workspace.onLayoutReady(() => {
				if (this.plugin.isUnloading) return;
				const charTimer = window.setTimeout(() => {
					if (this.plugin.isUnloading) return;
					this.plugin.characterManager.initialize().catch(err => {
						console.error('[Plugin] characterManager 初始化失败:', err);
					});
				}, 150);
				const proofTimer = window.setTimeout(() => {
					if (this.plugin.isUnloading) return;
					this.plugin.proofreadingManager.initialize().catch(err => {
						console.error('[Plugin] proofreadingManager 初始化失败:', err);
					});
				}, 450);
				this.plugin.register(() => {
					window.clearTimeout(charTimer);
					window.clearTimeout(proofTimer);
				});
			});

			this.plugin.registerEvent(this.plugin.app.workspace.on('active-leaf-change', (leaf) => {
				if (leaf) {
					this.plugin.typographyManager.applyToLeaf(leaf, false);
				}
			}));

			this.plugin.registerEvent(this.plugin.app.workspace.on('layout-change', () => {
				this.plugin.typographyManager.updateTypography(false);
				this.plugin.homepageManager?.handleViewMode?.('layout-change');
			}));

			if (!isColdStartup) {
				this.plugin.typographyManager.updateTypography(false);
			}

			this.plugin.statusBarItemEl = this.plugin.addStatusBarItem();
			this.plugin.registerSettingsTab();

			this.plugin.registerWordCountGutter();

			this.plugin.commandManager.registerAllCommands();
			this.plugin.viewManager.registerAllViews();

			const tEditorExtStart = performance.now();
			this.plugin.registerEditorExtensions();
			const editorExtDuration = performance.now() - tEditorExtStart;

			this.plugin.menuManager.registerAllMenus();
			this.plugin.registerCommonRibbonIcons();

			this.plugin.registerEvent(this.plugin.app.workspace.on('editor-change', (editor, info) => {
				const imm = this.plugin.immersiveModeManager;
				const isMobileScoped = imm?.isMobileDataIsolationActive() ?? false;
				if (isMobileScoped && !imm.isMainEditorOrigin(info, editor)) {
					return;
				}
				const origin = { editor, info };
				this.plugin.workerManager.handleEditorChange(info.file, origin);
				this.plugin.adaptiveDebounceManager.debounce('editor-update', () => {
					this.plugin.editorTracker.handleEditorChange(origin);
				});
			}));
			this.plugin.registerEvent(this.plugin.app.workspace.on('webnovel-workbench-book-changed', () => {
				this.plugin.refreshStatusViews();
				void this.plugin.editorTracker.handleFileChange();
			}));
			this.plugin.registerEvent(this.plugin.app.workspace.on('webnovel:tasks-changed', () => {
				this.plugin.refreshStatusViews(false, true);
				if (this.plugin.settings.enableHomepage) {
					void this.plugin.homepageManager?.refreshHomepageViews();
				}
				const imm = this.plugin.immersiveModeManager;
				if (imm?.isMobileDataIsolationActive()) imm.refreshMobileTopBar();
				else this.plugin.mobileFloatingStats?.update();
			}));
			this.plugin.registerEvent(this.plugin.app.workspace.on('active-leaf-change', () => {
				const imm = this.plugin.immersiveModeManager;
				const scopedFile = imm?.isMobileDataIsolationActive()
					? imm.getDataScopedMainFile()
					: this.plugin.app.workspace.getActiveFile();
				this.plugin.workerManager.handleActiveFileChange(scopedFile);
				void this.plugin.editorTracker.handleFileChange();
				this.plugin.homepageManager?.handleViewMode?.('active-leaf-change');
			}));
			this.plugin.registerEvent(this.plugin.app.workspace.on('file-open', (file) => {
				const imm = this.plugin.immersiveModeManager;
				const isMobileScoped = imm?.isMobileDataIsolationActive() ?? false;
				const scopedFile = isMobileScoped
					? (imm?.getDataScopedMainFile() ?? null)
					: file;
				this.plugin.workerManager.handleActiveFileChange(scopedFile);
				void this.plugin.editorTracker.handleFileChange();
				this.plugin.homepageManager?.handleViewMode?.('file-open');
			}));
			this.plugin.registerEvent(this.plugin.app.metadataCache.on('changed', (file) => {
				if (file instanceof TFile && !this.plugin.cacheManager.isFileInWorkspace(file)) return;
				this.plugin.adaptiveDebounceManager.debounceFixed('word-count-update', () => {
					this.plugin.editorTracker.updateWordCount();
				}, 100);
			}));

			if (!isColdStartup) {
				void this.plugin.editorTracker.handleFileChange(true);
			}

			this.plugin.registerEditorContextMenu();

			this.plugin.setupHomepage();

			const platformTier = getPlatformTier();
			if (platformTier === 'tablet') {
				this.setupTabletFeatures();
			} else if (isMobile()) {
				this.setupMobileFeatures();
			} else {
				this.setupDesktopFeatures();
			}

			this.plugin.registerInterval(window.setInterval(() => {
				const historyIsDirty = this.plugin.historyManager.isDirty();
				if (historyIsDirty) {
					const historyVersion = this.plugin.historyManager.getMutationVersion?.();
					if (this.plugin.settings && typeof this.plugin.historyManager.getHistory === 'function') {
						this.plugin.settings.historyData = this.plugin.historyManager.getHistory();
					}
					this.plugin.saveSettings()
						.then(() => {
							if (typeof historyVersion === 'number' && this.plugin.historyManager.markCleanIfVersionUnchanged) {
								this.plugin.historyManager.markCleanIfVersionUnchanged(historyVersion);
							}
						})
						.catch(err => {
							console.error('[Plugin] 定期保存设置失败:', err);
						});
				} else if (this.plugin.isTracking) {
					this.plugin.saveSettings().catch(err => {
						console.error('[Plugin] 定期保存设置失败:', err);
					});
				}
				if (this.plugin.cacheManager.isDirty()) {
					this.plugin.cacheManager.saveCache().catch(err => {
						console.error('[Plugin] 定期保存缓存失败:', err);
					});
				}
			}, 60 * 1000));

			const syncSetupDuration = performance.now() - tSyncSetupStart;
			const totalBootstrapDuration = performance.now() - bootstrapStartTime;
			Logger.info(`[PluginBootstrapper] Startup timings: settings=${settingsDuration.toFixed(1)}ms, locale=${localeDuration.toFixed(1)}ms, history=${historyDuration.toFixed(1)}ms, cache=${cacheDuration.toFixed(1)}ms, notes=${notesDuration.toFixed(1)}ms, fileEvents=${fileEventsDuration.toFixed(1)}ms, editorExt=${editorExtDuration.toFixed(1)}ms, syncSetup=${syncSetupDuration.toFixed(1)}ms, totalBootstrap=${totalBootstrapDuration.toFixed(1)}ms`);

			this.plugin.app.workspace.onLayoutReady(() => {
				if (this.plugin.isUnloading) return;
				const layoutReadyDelay = performance.now() - bootstrapStartTime;
				Logger.info(`[PluginBootstrapper] Startup timings: layoutReadyDelay=${layoutReadyDelay.toFixed(1)}ms`);

				this.plugin.isLayoutReady = true;
				if (isColdStartup) {
					this.plugin.typographyManager.updateTypography(false);
					void this.plugin.editorTracker.handleFileChange(true);
				}
				if (this.plugin.settings?.snapshot?.provider === 'cloud-s3') {
					this.services.getOptional('CloudDataBackupService')?.startAutoBackupScheduler();
				}
				this.plugin.mountFloatingNotes?.();

				const restoreLayout = async () => {
					if (this.plugin.settings._savedImmersiveLayout) {
						try {
							const layout = JSON.parse(this.plugin.settings._savedImmersiveLayout) as Record<string, unknown>;
							const ws = this.plugin.app.workspace as unknown as {
								changeLayout?: (layout: Record<string, unknown>) => Promise<void>;
								setLayout?: (layout: Record<string, unknown>) => Promise<void>;
							};
							if (typeof ws.changeLayout === 'function') {
								await ws.changeLayout(layout);
							} else if (typeof ws.setLayout === 'function') {
								await ws.setLayout(layout);
							}
							showPluginNotice(t('immersive.recovered-from-crash'));
						} catch (err) {
							Logger.error('[Plugin] 恢复沉浸模式布局失败:', err);
						} finally {
							this.plugin.settings._savedImmersiveLayout = null;
							await this.plugin.saveSettings();
							await this.plugin.settingsManager.flush();
							const wsReq = this.plugin.app.workspace as unknown as { requestSaveLayout?: { run?: () => void } | (() => void) };
							if (typeof wsReq.requestSaveLayout === 'object' && wsReq.requestSaveLayout && typeof wsReq.requestSaveLayout.run === 'function') {
								wsReq.requestSaveLayout.run();
							} else if (typeof wsReq.requestSaveLayout === 'function') {
								wsReq.requestSaveLayout();
							}
						}
					}
					this.plugin.immersiveModeManager?.sanitizeNormalWorkspace();
				};
				void restoreLayout();

				const announcement = CURRENT_RELEASE_ANNOUNCEMENT;
				const isSettingsLoadFailed = () => this.plugin.settingsManager?.hasLoadFailed?.() === true;
				if (announcement && shouldShowReleaseAnnouncement(
					this.plugin.settings.lastSeenReleaseNoteVersion,
					announcement,
					{ loadFailed: isSettingsLoadFailed() }
				)) {
					let activeReleaseNoteModal: ReleaseNoteModal | null = null;
					const announcementTimer = window.setTimeout(() => {
						if (this.plugin.isUnloading) return;
						if (!shouldShowReleaseAnnouncement(
							this.plugin.settings.lastSeenReleaseNoteVersion,
							announcement,
							{ loadFailed: isSettingsLoadFailed() }
						)) {
							return;
						}
						const modal = new ReleaseNoteModal(this.plugin.app, announcement, () => {
							activeReleaseNoteModal = null;
							if (this.plugin.isUnloading || isSettingsLoadFailed()) return;
							this.plugin.settings.lastSeenReleaseNoteVersion = announcement.id;
							void this.plugin.saveSettings();
						});
						activeReleaseNoteModal = modal;
						modal.open();
					}, 700);
					this.plugin.register(() => {
						window.clearTimeout(announcementTimer);
						if (activeReleaseNoteModal) {
							activeReleaseNoteModal.closeWithoutAcknowledge();
							activeReleaseNoteModal = null;
						}
					});
				}
			});
		} catch (startupError) {
			Logger.error('[PluginBootstrapper] Startup failed, rolling back...', startupError);
			try {
				await this.rollback();
			} catch (rollbackError) {
				Logger.error('[PluginBootstrapper] Rollback cleanup failed:', rollbackError);
			}
			throw startupError;
		}
	}

	async rollback(): Promise<void> {
		await this._shutdownInternal(true);
	}

	/**
	 * 注册插件构造阶段的基础服务
	 * 对应原 main.ts 构造函数中初始化的服务批次
	 */
	registerConstructorServices(): void {
		this.services.register('CacheManager', new CacheManager(this.plugin));
		this.services.register('AdaptiveDebounceManager', new AdaptiveDebounceManager());
		this.services.register('SettingsManager', new SettingsManager(this.plugin, DEFAULT_SETTINGS));
		this.services.register('CharacterManager', new CharacterManager(this.plugin.app, this.plugin));
		this.services.register('LoreSyncService', new LoreSyncService(this.plugin));
		this.services.register('HistoryDataManager', new HistoryDataManager(this.plugin));
		this.services.register('StickyNoteDataManager', new StickyNoteDataManager(this.plugin));
		this.services.registerLazy('ChapterMergeManager', () => new ChapterMergeManager(this.plugin));
		this.services.register('FileExplorerPatcher', new FileExplorerPatcher(this.plugin.app, this.plugin));
		const wordCounter = new WordCounter();
		this.services.register('WordCounter', wordCounter);
		this.services.registerLazy('ImmersiveReferenceManager', () => new ImmersiveReferenceManager(this.plugin.app, this.plugin));
		this.services.registerLazy('ImmersiveManuscriptManager', () => new ImmersiveManuscriptManager(this.plugin.app, this.plugin));
		this.services.register('ImmersiveModeManager', new ImmersiveModeManager(this.plugin.app, this.plugin));
		this.services.register('CommandManager', new CommandManager(this.plugin));
		this.services.register('ViewManager', new ViewManager(this.plugin));
		this.services.register('MenuManager', new MenuManager(this.plugin));
		this.services.register('StatisticsManager', new StatisticsManager(this.plugin));
		this.services.register('WorkerManager', new WorkerManager(this.plugin));
		this.services.register('MarkdownPostProcessor', new MarkdownPostProcessor(this.plugin));
		this.services.register('HomepageManager', new HomepageManager(this.plugin.app, this.plugin));
		const credentialStore = new LocalCredentialStore(this.plugin.app);
		this.services.register('LocalCredentialStore', credentialStore);
		const getDeviceId = () => this.services.getOptional('NativeSnapshotService')?.getOrCreateDeviceId() ?? null;
		this.services.registerLazy('CloudSnapshotService', () => new CloudSnapshotService({
			app: this.plugin.app,
			credentialStore,
			getSnapshotSettings: () => this.plugin.settings?.snapshot,
			getDeviceId,
			countWords: (text: string) => {
				const wc = this.services.getOptional('WordCounter');
				return wc
					? wc.calculateAccurateWords(
						text,
						this.plugin.settings?.wordCountMethod ?? 'webnovel',
						this.plugin.settings?.includeFootnotes ?? false
					)
					: text.replace(/\s+/g, '').length;
			},
			isTrackedChapterFile: (file: TFile) => {
				if (file.extension !== 'md') return false;
				return this.plugin.cacheManager.isEligibleForChapterList(file);
			},
			onRetentionPolicySynced: async (policy) => {
				if (!this.plugin.settingsManager.isHealthy()) return;
				const cloud = this.plugin.settings?.snapshot?.cloudS3;
				if (!cloud) return;
				const localTs = cloud.retentionPolicyUpdatedAt ?? 0;
				if (
					localTs >= policy.updatedAt &&
					cloud.maxSnapshotsPerChapter === policy.maxSnapshotsPerChapter &&
					cloud.retentionDays === policy.retentionDays &&
					cloud.maxBackups === policy.maxBackups
				) {
					return;
				}
				if (localTs > policy.updatedAt) return;
				cloud.maxSnapshotsPerChapter = policy.maxSnapshotsPerChapter;
				cloud.retentionDays = policy.retentionDays;
				cloud.maxBackups = policy.maxBackups;
				cloud.retentionPolicyUpdatedAt = policy.updatedAt;
				await this.plugin.settingsManager.saveSettings();
			},
			getRelayBaseDigests: (path: string) =>
				this.services.get('CloudChapterRelayService').getUploadBaseDigests(path),
			getRelayKnownDigest: (path: string) =>
				this.services.get('CloudChapterRelayService').getKnownChapterDigest(path),
			onChapterSnapshotsUploaded: (entries) => {
				this.services.get('CloudChapterRelayService').recordLocalSnapshotsUploaded(entries);
			},
			onChapterDeletedLocally: (entry) => {
				this.services.get('CloudChapterRelayService').recordLocalChapterDeleted(
					entry.path,
					entry.deletedAt,
					entry.deletedDigest
				);
			},
			onChapterCreatedLocally: (path: string) => {
				this.services.get('CloudChapterRelayService').clearLocalChapterDeleted(path);
			},
		}));
		this.services.registerLazy('CloudChapterRelayService', () => new CloudChapterRelayService({
			app: this.plugin.app,
			cloudSnapshotService: this.services.get('CloudSnapshotService'),
			getSnapshotSettings: () => this.plugin.settings?.snapshot,
			getLocalDeviceTag: () => sanitizeDeviceTag(getDeviceId()),
			onBeforeCreateChapter: (path: string) => {
				this.services.getOptional('WritingJourneyService')?.markHandledCreate(path, 5000);
			},
		}));
		this.services.registerLazy('CloudDataBackupService', () => {
			const buildCoreDocCandidates = () => {
				const functionalNames = new Set<string>();
				for (const name of getCandidateNames(this.plugin.settings?.novelInfo?.fileName, 'novelInfoFileName')) functionalNames.add(name);
				for (const name of getCandidateNames(this.plugin.settings?.foreshadowing?.fileName, 'foreshadowingFileName')) functionalNames.add(name);
				for (const name of getCandidateNames(this.plugin.settings?.timeline?.fileName, 'timelineFileName')) functionalNames.add(name);
				for (const name of getCandidateNames(this.plugin.settings?.task?.fileName, 'taskFileName')) functionalNames.add(name);
				const loreNames = getCandidateNames(this.plugin.settings?.loreFolderName, 'loreFolderName');
				const dictExactPaths = new Set<string>();
				const configuredDictPath = this.plugin.settings?.proofreading?.dictionaryPath?.trim();
				if (configuredDictPath) dictExactPaths.add(configuredDictPath);
				const resolvedDictPath = this.plugin.proofreadingManager?.resolveDictionaryPath?.()?.trim();
				if (resolvedDictPath) dictExactPaths.add(resolvedDictPath);
				const dictFolderNames = new Set<string>([DICT_FOLDER_NAME, DICT_FOLDER_NAME_EN]);
				return { functionalNames, loreNames, dictExactPaths, dictFolderNames };
			};
			const service = new CloudDataBackupService({
				app: this.plugin.app,
				cloudSnapshotService: this.services.get('CloudSnapshotService'),
				getPluginVersion: () => this.plugin.manifest?.version ?? '',
				getDeviceId,
				getSettings: () => this.plugin.settings,
				isSettingsHealthy: () => this.plugin.settingsManager.isHealthy(),
				writeLocalRescueBackup: (tag?: string) => this.plugin.settingsManager.writeLocalRescueBackup(tag),
				applyRestoredData: async (patch) => {
					const currentSettings = this.plugin.settings;
					const preservedSnapshot = currentSettings.snapshot;
					const preservedHistory = currentSettings.historyData;
					const preservedNotes = currentSettings.notesData;

					if (patch.settingsData) {
						const merged = {
							...DEFAULT_SETTINGS,
							...(patch.settingsData as Partial<AccurateCountSettings>),
							snapshot: preservedSnapshot,
						};
						if (preservedHistory !== undefined) merged.historyData = preservedHistory;
						if (preservedNotes !== undefined) merged.notesData = preservedNotes;
						this.plugin.settings = merged;
					}
					if (patch.historyData !== undefined) {
						this.plugin.settings.historyData = patch.historyData;
						this.plugin.historyManager.reloadFromSettings();
					}
					if (patch.notesData !== undefined) {
						this.plugin.settings.notesData = patch.notesData;
						this.plugin.stickyNoteManager.reloadFromSettings();
					}
					await this.plugin.settingsManager.saveSettings();
					await this.plugin.settingsManager.flush();
				},
				collectCoreDocs: async (): Promise<CloudBackupCoreDoc[]> => {
					const maxDocs = 500;
					const maxDocBytes = 512 * 1024;
					const maxTotalBytes = 10 * 1024 * 1024;
					const candidates = buildCoreDocCandidates();

					const docs: CloudBackupCoreDoc[] = [];
					let totalBytes = 0;
					const mdFiles = this.plugin.getVaultMarkdownFiles();
					for (const file of mdFiles) {
						if (docs.length >= maxDocs || totalBytes >= maxTotalBytes) break;
						if (!shouldIncludeInCloudBackupCoreDocs(
							file.path,
							file.basename,
							this.plugin.cacheManager.isFileInWorkspace(file),
							candidates
						)) continue;
						const estimatedSize = file.stat?.size ?? 0;
						if (estimatedSize > maxDocBytes) continue;
						if (totalBytes + estimatedSize > maxTotalBytes) continue;
						try {
							const content = await this.plugin.app.vault.read(file);
							const contentBytes = estimatedSize || content.length * 3;
							if (totalBytes + contentBytes > maxTotalBytes) break;
							docs.push({ path: file.path, content });
							totalBytes += contentBytes;
						} catch (err) {
							Logger.warn(`[CloudDataBackupService] Failed to read core doc ${file.path}:`, err);
						}
					}
					return docs;
				},
				collectOtherDocs: async (): Promise<CloudBackupCoreDoc[]> => {
					const maxDocs = 500;
					const maxDocBytes = 512 * 1024;
					const maxTotalBytes = 10 * 1024 * 1024;
					const candidates = buildCoreDocCandidates();
					const homepagePath = this.plugin.homepageManager?.getHomepageFilePath?.() ?? null;
					const configDir = this.plugin.app.vault.configDir;

					const docs: CloudBackupCoreDoc[] = [];
					let totalBytes = 0;
					const mdFiles = this.plugin.getVaultMarkdownFiles();
					for (const file of mdFiles) {
						if (docs.length >= maxDocs || totalBytes >= maxTotalBytes) break;
						const isInWorkspace = this.plugin.cacheManager.isFileInWorkspace(file);
						const isChapterDoc = this.plugin.cacheManager.isEligibleForChapterList(file);
						const isCoreDoc = shouldIncludeInCloudBackupCoreDocs(
							file.path,
							file.basename,
							isInWorkspace,
							candidates
						);
						if (!shouldIncludeInCloudBackupOtherDocs(file.path, file.basename, {
							isInWorkspace,
							isChapterDoc,
							isCoreDoc,
							homepagePath,
							configDir,
						})) continue;
						const estimatedSize = file.stat?.size ?? 0;
						if (estimatedSize > maxDocBytes) continue;
						if (totalBytes + estimatedSize > maxTotalBytes) continue;
						try {
							const content = await this.plugin.app.vault.read(file);
							const contentBytes = estimatedSize || content.length * 3;
							if (totalBytes + contentBytes > maxTotalBytes) break;
							docs.push({ path: file.path, content });
							totalBytes += contentBytes;
						} catch (err) {
							Logger.warn(`[CloudDataBackupService] Failed to read other doc ${file.path}:`, err);
						}
					}
					return docs;
				},
			});
			service.setBeforeAutoBackupHook(() => this.services.get('CloudDataSyncService').prepareForAutoBackup());
			service.setOnBackupUploadedHook((info) => this.services.get('CloudDataSyncService').recordLocalBackupUploaded(info));
			service.setOnBackupRestoredHook((info) => this.services.get('CloudDataSyncService').recordLocalRestoreCompleted(info));
			return service;
		});
		this.services.registerLazy('CloudDataSyncService', () => new CloudDataSyncService({
			app: this.plugin.app,
			cloudSnapshotService: this.services.get('CloudSnapshotService'),
			cloudDataBackupService: this.services.get('CloudDataBackupService'),
			getSnapshotSettings: () => this.plugin.settings?.snapshot,
			getSettings: () => this.plugin.settings,
			isSettingsHealthy: () => this.plugin.settingsManager.isHealthy(),
			writeLocalRescueBackup: (tag?: string) => this.plugin.settingsManager.writeLocalRescueBackup(tag),
			cleanupLocalRescueBackups: (tag: string, keepLatest?: number) =>
				this.plugin.settingsManager.pruneLocalRescueBackups(tag, keepLatest),
			applySyncedData: async (patch) => {
				if (patch.historyData !== undefined) {
					this.plugin.settings.historyData = patch.historyData;
					this.plugin.historyManager.reloadFromSettings();
				}
				if (patch.notesData !== undefined) {
					this.plugin.settings.notesData = patch.notesData;
					this.plugin.stickyNoteManager.reloadFromSettings();
				}
				await this.plugin.settingsManager.saveSettings();
				await this.plugin.settingsManager.flush();
			},
		}));
		this.services.registerLazy('NativeSnapshotService', () => new NativeSnapshotService(
			this.plugin.app,
			() => this.plugin.settings?.snapshot,
			undefined,
			this.services.get('CloudSnapshotService'),
			this.services.get('LocalCredentialStore')
		));
		this.services.register('WritingJourneyService', new WritingJourneyService(this.plugin.app, this.plugin));
		this.services.registerLazy('ChapterSnapshotManager', () => new ChapterSnapshotManager(this.plugin.app, this.services.get('NativeSnapshotService')));
	}

	/**
	 * 注册云端快照/接力/备份同步的事件监听器（在 loadSettings 完成后调用，避免构造期副作用）
	 */
	private registerCloudEventListeners(): void {
		// 监听打开/切换与修改事件，驱动云端快照自动节流存档
		let lastOpenedMarkdownFile: TFile | null = null;
		if (typeof this.plugin.app.workspace?.on === 'function') {
			this.plugin.registerEvent(
				this.plugin.app.workspace.on('file-open', (file) => {
					if (this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return;
					const cloudSnapshotService = this.services.get('CloudSnapshotService');
					if (lastOpenedMarkdownFile && lastOpenedMarkdownFile.path !== file?.path) {
						cloudSnapshotService.notifyChapterSwitch(lastOpenedMarkdownFile);
					}
					if (file instanceof TFile && file.extension === 'md') {
						lastOpenedMarkdownFile = file;
						void this.plugin.app.vault.read(file).then(content => {
							cloudSnapshotService.notifyFileOpened(file, content);
						}).catch(err => {
							Logger.warn(`[CloudSnapshotService] Failed to read opened file ${file.path}:`, err);
						});
					} else {
						lastOpenedMarkdownFile = null;
					}
				})
			);
		}
		if (typeof this.plugin.app.vault?.on === 'function') {
			this.plugin.registerEvent(
				this.plugin.app.vault.on('create', (file) => {
					if (!this.plugin.app.workspace?.layoutReady) return;
					if (this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return;
					if (file instanceof TFile && file.extension === 'md') {
						const cloudSnapshotService = this.services.get('CloudSnapshotService');
						void this.plugin.app.vault.read(file).then(content => {
							cloudSnapshotService.notifyFileCreated(file, content);
						}).catch(err => {
							Logger.warn(`[CloudSnapshotService] Failed to read created file ${file.path}:`, err);
						});
					}
				})
			);
			this.plugin.registerEvent(
				this.plugin.app.vault.on('rename', (file, oldPath) => {
					if (!this.plugin.app.workspace?.layoutReady) return;
					if (this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return;
					if (file instanceof TFile && file.extension === 'md') {
						this.services.get('CloudSnapshotService').notifyFileRenamed(file, oldPath);
					}
				})
			);
			this.plugin.registerEvent(
				this.plugin.app.vault.on('delete', (file) => {
					if (!this.plugin.app.workspace?.layoutReady) return;
					if (this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return;
					if (file instanceof TFile && file.extension === 'md') {
						this.services.get('CloudSnapshotService').notifyFileDeleted(file);
					}
				})
			);
			this.plugin.registerEvent(
				this.plugin.app.vault.on('modify', (file) => {
					if (this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return;
					if (file instanceof TFile && file.extension === 'md') {
						const cloudSnapshotService = this.services.get('CloudSnapshotService');
						void this.plugin.app.vault.read(file).then(content => {
							cloudSnapshotService.notifyFileModified(file, content);
						}).catch(err => {
							Logger.warn(`[CloudSnapshotService] Failed to read modified file ${file.path}:`, err);
						});
					}
				})
			);

			let activeRelayModal: CloudLatestChapterSyncModal | null = null;
			const handleAutoRelayResult = (res: {
				autoApplied: unknown[];
				autoDeleted?: unknown[];
				conflicts: unknown[];
			}) => {
				if (this.plugin.isUnloading) return;
				if (res.conflicts.length > 0) {
					showWarningNotice(t('notice.cloud-relay-conflicts-found', { count: res.conflicts.length }));
					if (!activeRelayModal) {
						const modal = new CloudLatestChapterSyncModal(
							this.plugin.app,
							this.services.get('CloudSnapshotService'),
							this.services.get('CloudChapterRelayService')
						);
						const origOnClose = modal.onClose.bind(modal);
						modal.onClose = () => {
							origOnClose();
							if (activeRelayModal === modal) {
								activeRelayModal = null;
							}
						};
						activeRelayModal = modal;
						modal.open();
					}
				} else {
					const deletedCount = res.autoDeleted?.length ?? 0;
					if (res.autoApplied.length > 0 && deletedCount > 0) {
						showPluginNotice(t('notice.cloud-relay-auto-synced-with-deletes', {
							count: res.autoApplied.length,
							deleted: deletedCount,
						}));
					} else if (res.autoApplied.length > 0) {
						showPluginNotice(t('notice.cloud-relay-auto-synced', { count: res.autoApplied.length }));
					} else if (deletedCount > 0) {
						showPluginNotice(t('notice.cloud-relay-auto-trashed', { count: deletedCount }));
					}
				}
			};

			let activeDataSyncModal: CloudDataSyncModal | null = null;
			const handleAutoDataSyncResult = (res: CloudDataSyncResult) => {
				if (this.plugin.isUnloading) return;
				if (res.conflicts.length > 0) {
					showWarningNotice(t('notice.cloud-data-sync-conflicts-found', { count: res.conflicts.length }));
					if (!activeDataSyncModal) {
						const modal = new CloudDataSyncModal(
							this.plugin.app,
							this.services.get('CloudDataSyncService'),
							res
						);
						const origOnClose = modal.onClose.bind(modal);
						modal.onClose = () => {
							origOnClose();
							if (activeDataSyncModal === modal) {
								activeDataSyncModal = null;
							}
						};
						activeDataSyncModal = modal;
						modal.open();
					}
				} else {
					const notesChanged = res.notesAdded + res.notesUpdated + res.notesDeleted;
					const docsChanged = res.docsCreated + res.docsUpdated;
					if (res.historyDaysMerged > 0 || notesChanged > 0 || docsChanged > 0) {
						showPluginNotice(t('notice.cloud-data-sync-done', {
							history: res.historyDaysMerged,
							notes: notesChanged,
							docs: docsChanged,
						}));
					}
				}
			};

			this.plugin.app.workspace.onLayoutReady(() => {
				if (this.plugin.isUnloading) return;
				const relayTimer = window.setTimeout(() => {
					if (this.plugin.isUnloading || this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return;
					void this.services.get('CloudChapterRelayService').maybeRunAutoSync({ onResult: handleAutoRelayResult });
				}, 2500);
				const dataSyncTimer = window.setTimeout(() => {
					if (this.plugin.isUnloading || this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return;
					void this.services.get('CloudDataSyncService').maybeRunAutoSync({ onResult: handleAutoDataSyncResult });
				}, 3500);
				this.plugin.register(() => {
					window.clearTimeout(relayTimer);
					window.clearTimeout(dataSyncTimer);
				});
			});

			if (typeof this.plugin.registerDomEvent === 'function') {
				this.plugin.registerDomEvent(window, 'focus', () => {
					if (this.plugin.isUnloading || this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return;
					void this.services.get('CloudChapterRelayService').maybeRunAutoSync({ onResult: handleAutoRelayResult });
					void this.services.get('CloudDataSyncService').maybeRunAutoSync({ onResult: handleAutoDataSyncResult });
				});

				this.plugin.registerDomEvent(window, 'blur', () => {
					if (this.plugin.isUnloading || this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return;
					void this.services.get('CloudDataBackupService').maybeBackupOnBackground();
				});

				const mainDoc = this.plugin.app.workspace?.containerEl?.ownerDocument
					?? (typeof activeDocument !== 'undefined' ? activeDocument : null);
				if (mainDoc) {
					this.plugin.registerDomEvent(mainDoc, 'visibilitychange', () => {
						if (this.plugin.isUnloading || this.plugin.settings?.snapshot?.provider !== 'cloud-s3') return;
						if (mainDoc.visibilityState === 'hidden') {
							void this.services.get('CloudDataBackupService').maybeBackupOnBackground();
						}
					});
				}
			}
		}
	}

	/**
	 * 注册设置加载后的核心运行时服务
	 * 对应原 main.ts setupCoreFeatures 第一批次 (EditorTracker, StyleManager, FileEventManager)
	 */
	registerCoreRuntimeServices(): void {
		this.services.register('EditorTracker', new EditorTracker(this.plugin.app, this.plugin));
		this.services.register('StyleManager', new StyleManager(this.plugin.app, this.plugin.settings));
		this.services.register('FileEventManager', new FileEventManager(this.plugin));
	}

	/**
	 * 注册功能模块服务
	 * 对应原 main.ts setupCoreFeatures 第二批次 (ForeshadowingManager, TaskManager, TimelineManager, RelationGraphManager, TypographyManager)
	 */
	registerFeatureServices(): void {
		this.services.registerLazy('ForeshadowingManager', () => new ForeshadowingManager(this.plugin.app, this.plugin));
		this.services.registerLazy('TaskManager', () => new TaskManager(this.plugin.app, this.plugin));
		this.services.registerLazy('TimelineManager', () => new TimelineManager(this.plugin.app, this.plugin));
		this.services.registerLazy('ChapterReferenceService', () => new ChapterReferenceService(this.plugin.app, this.plugin));
		this.services.registerLazy('RelationGraphManager', () => new RelationGraphManager(this.plugin.app, this.plugin));
		this.services.register('TypographyManager', new TypographyManager(this.plugin.app, this.plugin));
		this.services.register('ProofreadingManager', new ProofreadingManager(this.plugin.app, this.plugin));

		if (typeof this.plugin.app?.vault?.on !== 'function' || typeof this.plugin.registerEvent !== 'function') {
			return;
		}

		// 懒加载路由：用户尚未打开时间线/伏笔视图前若直接改名或删除章节，按需唤醒对应服务同步章节关联
		const hasBookFeatureFile = (bookFolder: string, configuredName: string | undefined, key: 'timelineFileName' | 'foreshadowingFileName'): boolean => {
			const candidates = new Set<string>();
			if (configuredName?.trim()) candidates.add(configuredName.trim());
			for (const name of getDefaultFileNameCandidates(key)) candidates.add(name);
			for (const fileName of candidates) {
				const path = bookFolder ? `${bookFolder}/${fileName}.md` : `${fileName}.md`;
				if (this.plugin.app.vault.getAbstractFileByPath(path) instanceof TFile) {
					return true;
				}
			}
			return false;
		};

		this.plugin.registerEvent(
			this.plugin.app.vault.on('rename', (file, oldPath) => {
				if (this.plugin.isUnloading || !this.plugin.app.workspace?.layoutReady) return;
				if (!(file instanceof TFile) || file.extension !== 'md') return;
				const needTimeline = !this.services.getIfInstantiated('TimelineManager');
				const needForeshadowing = !this.services.getIfInstantiated('ForeshadowingManager');
				if (!needTimeline && !needForeshadowing) return;

				const bookFolder = findBookRootByPath(this.plugin.app, this.plugin, oldPath);
				if (bookFolder === null) return;

				if (needTimeline && hasBookFeatureFile(bookFolder, this.plugin.settings?.timeline?.fileName, 'timelineFileName')) {
					this.services.get('TimelineManager').notifyChapterRenamed(file, oldPath);
				}
				if (needForeshadowing && hasBookFeatureFile(bookFolder, this.plugin.settings?.foreshadowing?.fileName, 'foreshadowingFileName')) {
					this.services.get('ForeshadowingManager').notifyChapterRenamed(file, oldPath);
				}
			})
		);

		this.plugin.registerEvent(
			this.plugin.app.vault.on('delete', (file) => {
				if (this.plugin.isUnloading || !this.plugin.app.workspace?.layoutReady) return;
				if (!(file instanceof TFile) || file.extension !== 'md') return;
				if (this.services.getIfInstantiated('TimelineManager')) return;

				const bookFolder = findBookRootByPath(this.plugin.app, this.plugin, file.path);
				if (bookFolder === null) return;
				if (hasBookFeatureFile(bookFolder, this.plugin.settings?.timeline?.fileName, 'timelineFileName')) {
					this.services.get('TimelineManager').notifyChapterDeleted(file.path);
				}
			})
		);
	}

	/**
	 * 设置移动端功能 (Lite 模式)
	 */
	setupMobileFeatures(): void {
		// 移动端：根据设置决定是否启用浮动字数统计窗口
		this.setupFloatingStats();

		// 移动端：如果启用了智能章节排序或主页置顶，启用文件浏览器补丁
		if (this.plugin.settings.enableSmartChapterSort || this.plugin.settings.homepagePinPosition !== 'none') {
			this.plugin.app.workspace.onLayoutReady(() => {
				if (this.plugin.isUnloading) return;
				this.plugin.fileExplorerPatcher.enable();
			});
		}

		// 移动端：如果启用了文件浏览器字数统计，构建缓存
		if (this.plugin.settings.showExplorerCounts) {
			this.plugin.app.workspace.onLayoutReady(() => {
				if (this.plugin.isUnloading) return;
				// 移动端需要更长的延迟，确保文件浏览器完全加载
				const timer = window.setTimeout(() => {
					if (this.plugin.isUnloading) return;
					void this.plugin.cacheManager.buildFolderCache();
				}, PLATFORM_DELAYS.MOBILE_EXPLORER_DELAY);
				this.plugin.register(() => window.clearTimeout(timer));
			});
		}
	}

	/**
	 * 设置平板端中间模式
	 * 启用面板功能，但不启用重度功能（Worker、OBS、缓存）
	 */
	setupTabletFeatures(): void {
		if (this.plugin.settings.showMobileFloatingStats) {
			this.setupFloatingStats();
		}

		// 平板端：如果启用了智能章节排序或主页置顶，启用文件浏览器补丁
		if (this.plugin.settings.enableSmartChapterSort || this.plugin.settings.homepagePinPosition !== 'none') {
			this.plugin.app.workspace.onLayoutReady(() => {
				if (this.plugin.isUnloading) return;
				this.plugin.fileExplorerPatcher.enable();
			});
		}

		// 平板端：如果启用了文件浏览器字数统计，构建缓存
		if (this.plugin.settings.showExplorerCounts) {
			this.plugin.app.workspace.onLayoutReady(() => {
				if (this.plugin.isUnloading) return;
				// 平板端需要延迟，确保文件浏览器完全加载
				const timer = window.setTimeout(() => {
					if (this.plugin.isUnloading) return;
					void this.plugin.cacheManager.buildFolderCache();
				}, PLATFORM_DELAYS.TABLET_EXPLORER_DELAY);
				this.plugin.register(() => window.clearTimeout(timer));
			});
		}
	}

	/**
	 * 设置桌面端全功能完全体
	 */
	setupDesktopFeatures(): void {
		this.plugin.app.workspace.onLayoutReady(() => {
			if (this.plugin.isUnloading) return;
			// 延迟构建缓存，避免阻塞启动
			// 500ms 是一个平衡点：既不会阻塞启动，又能快速显示字数
			const timer = window.setTimeout(() => {
				if (this.plugin.isUnloading) return;
				void this.plugin.cacheManager.buildFolderCache();
			}, PLATFORM_DELAYS.DESKTOP_EXPLORER_DELAY);
			this.plugin.register(() => window.clearTimeout(timer));
		});

		this.plugin.addRibbonIcon('sticky-note', t('command.create-blank-sticky-note'), () => {
			this.plugin.createStickyNote({ content: '', title: t('notice.new-note-title') }).catch(console.error);
		});

		// 启动 OBS 叠加层 HTTP Server
		if (this.plugin.settings.obs.enableObs) {
			this.plugin.obsServer = new ObsOverlayServer(this.plugin, this.plugin.settings.obs.obsPort);
			this.plugin.obsServer.start();
		}

		// 启用文件浏览器补丁（智能章节排序 或 创作主页置顶）
		if (this.plugin.settings.enableSmartChapterSort || this.plugin.settings.homepagePinPosition !== 'none') {
			// 延迟设置，确保文件浏览器已加载
			this.plugin.app.workspace.onLayoutReady(() => {
				if (this.plugin.isUnloading) return;
				this.plugin.fileExplorerPatcher.enable();
			});
		}
	}

	/**
	 * 统一的浮动统计窗口设置
	 * 用于移动端和平板端
	 */
	private setupFloatingStats(): void {
		if (!this.plugin.settings.showMobileFloatingStats) return;

		this.plugin.mobileFloatingStats = new MobileFloatingStats(this.plugin.app, this.plugin);
		this.plugin.app.workspace.onLayoutReady(() => {
			if (this.plugin.isUnloading) return;
			this.plugin.mobileFloatingStats?.load();
		});
	}

	/**
	 * 卸载与收尾协调 (Shutdown Coordinator)
	 *
	 * 统一协调插件卸载时的同步视觉/DOM清理、资源释放、数据持久化及服务销毁。
	 * 具有幂等性：重复调用不会重复执行清理或持久化。
	 */
	shutdown(): Promise<void> {
		return this._shutdownInternal(false);
	}

	private _shutdownInternal(isRollback: boolean): Promise<void> {
		if (this.shutdownPromise) {
			return this.shutdownPromise;
		}

		// 1. 同步设置卸载状态、立即停产（Worker/防抖/定时备份）并执行视觉与 DOM 清理
		this.plugin.isUnloading = true;
		this.releaseNotices?.();
		this.releaseNotices = null;
		this.services.getIfInstantiated('WorkerManager')?.terminate?.();
		this.services.getIfInstantiated('AdaptiveDebounceManager')?.cancelAll?.();
		this.services.getIfInstantiated('CloudDataBackupService')?.stopAutoBackupScheduler?.();
		this.services.getIfInstantiated('ImmersiveModeManager')?.prepareShutdownCleanup?.();
		this.services.getIfInstantiated('TypographyManager')?.destroy();
		LoreHoverPopover.closeAll();
		LoreCardPreview.closeAll();
		SingleSelectDropdown.closeAll();
		MultiSelectDropdownPopover.closeAll();
		SearchableSelect.closeAll();
		GraphRenderer.cleanupColorProbes();
		LoreCardRenderer.clearLoreBodyCache();

		// 1.1 & 1.2 立即移除主窗口及当前活动独立窗口的全局样式类与浮动便签 DOM 元素
		const docsToClean = new Set<Document>();
		const mainDoc = this.plugin.app.workspace?.containerEl?.ownerDocument;
		if (mainDoc) docsToClean.add(mainDoc);
		if (typeof activeDocument !== 'undefined' && activeDocument) docsToClean.add(activeDocument);

		for (const doc of docsToClean) {
			if (doc.body?.classList) {
				doc.body.classList.remove(
					'webnovel-notes-hidden',
					'webnovel-custom-dragging',
					'webnovel-eye-care-enabled',
					'wn-immersive-mode-active',
					'wn-immersive-mobile-active',
					'wn-immersive-hide-properties'
				);
			}
			if (doc.body?.getElementsByClassName) {
				for (const el of Array.from(doc.body.getElementsByClassName('wn-my-floating-sticky-note'))) {
					el.remove();
				}
			}
		}

		// 1.3 卸载移动端浮窗
		if (this.plugin.mobileFloatingStats) {
			this.plugin.mobileFloatingStats.unload();
			this.plugin.mobileFloatingStats = null;
		}

		// 1.4 卸载所有活跃便签并同步最新内容到内存，随后销毁便签实例
		if (this.plugin.activeNotes) {
			[...this.plugin.activeNotes].forEach(note => {
				const currentContent = note.state.isEditing ? note.textareaEl?.value : note.state.content;
				if (currentContent !== undefined) note.state.content = currentContent;
				if (!isRollback) {
					this.plugin.stickyNoteManager.updateNote(note.state);
				}
				note.destroy();
			});
			this.plugin.activeNotes = [];
		}

		// 1.5 清理主页管理器状态与定时器
		this.services.getIfInstantiated('HomepageManager')?.cleanup();

		// 1.6 同步彻底销毁文件浏览器补丁并移除字数 DOM / 监听器 / 挂钩（避免等待异步持久化期间残留目录字数或被异步刷新重建）
		this.services.getIfInstantiated('FileExplorerPatcher')?.destroy();

		// 1.7 提取 OBS 服务引用并置空宿主引用，避免重复停止
		const obsServer = this.plugin.obsServer;
		this.plugin.obsServer = null;

		// 2. 异步收尾逻辑：停止服务、持久化落盘，并确保全部 settled 后再逆序销毁服务
		this.shutdownPromise = (async () => {
			const stopObs = async () => {
				if (obsServer) {
					try {
						await obsServer.stop();
					} catch (e) {
						Logger.error('[PluginBootstrapper] OBS 服务器停止失败:', e);
					}
				}
			};

			const flushHistory = async () => {
				try {
					let p: Promise<void>;
					try {
						p = this.plugin.historyManager.flush();
					} catch (e) {
						Logger.error('[WebNovel Assistant] 历史数据同步调用失败:', e);
						return;
					}
					await p;
				} catch (e) {
					Logger.error('[WebNovel Assistant] 历史数据落盘失败:', e);
				}
			};

			const flushSettings = async () => {
				try {
					await this.services.getIfInstantiated('ImmersiveManuscriptManager')?.flush();
					await this.plugin.settingsManager.flush();
				} catch (e) {
					Logger.error('[WebNovel Assistant] 卸载时数据刷新失败:', e);
				}
			};

			const saveStickyNotes = async () => {
				try {
					const notes = this.plugin.stickyNoteManager.getNotes();
					await this.plugin.stickyNoteManager.saveNotes(notes);
				} catch (e) {
					Logger.error('[WebNovel Assistant] 卸载时数据刷新失败:', e);
				}
			};

			const saveCache = async () => {
				try {
					await this.plugin.cacheManager.saveCache();
				} catch (e) {
					Logger.error('[WebNovel Assistant] 卸载时数据刷新失败:', e);
				}
			};

			const flushChapterMerge = async () => {
				try {
					const chapterMerge = this.services.has('ChapterMergeManager')
						? this.services.getIfInstantiated('ChapterMergeManager')
						: this.plugin.chapterMergeManager;
					await chapterMerge?.flush();
				} catch (e) {
					Logger.error('[WebNovel Assistant] 卸载时数据刷新失败:', e);
				}
			};

			try {
				// 等待所有异步停止与持久化任务执行完毕（使用 Promise.allSettled 确保所有操作都被尝试，单项失败不阻断其他操作）
				const tasks: Promise<unknown>[] = [stopObs()];
				if (!isRollback) {
					tasks.push(
						flushHistory(),
						flushSettings(),
						saveStickyNotes(),
						saveCache(),
						flushChapterMerge()
					);
				}
				await Promise.allSettled(tasks);

				// 2.5 若 history/sticky 等子持久化在首轮 flush 后再次标记 settings 脏状态，补做一次最终落盘
				if (!isRollback && (this.plugin.settingsManager.isDirty?.() || this.plugin.settingsManager.getIsWriting?.())) {
					try {
						await this.plugin.settingsManager.flush();
					} catch (e) {
						Logger.error('[WebNovel Assistant] 卸载时最终设置落盘失败:', e);
					}
				}

				// 3. 在所有持久化任务完成后，统一调用 ServiceRegistry 异步逆序清理所有 Manager
				try {
					await this.services.destroyAll();
				} catch (e) {
					Logger.error('[PluginBootstrapper] ServiceRegistry 销毁失败:', e);
				}
			} finally {
				Logger.release(this.plugin);
			}
		})();

		return this.shutdownPromise;
	}
}
