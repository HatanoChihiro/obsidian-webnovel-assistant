import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceRegistry } from '../../src/core/ServiceRegistry';
import { JsonSnapshotStore } from '../../src/utils/JsonSnapshotStore';
import { SettingsManager } from '../../src/core/SettingsManager';
import { FileEventManager } from '../../src/services/FileEventManager';
import { PluginBootstrapper, type BootstrapperHost } from '../../src/core/PluginBootstrapper';
import { DEFAULT_SETTINGS } from '../../src/constants';
import { TFile } from '../mocks/obsidian';
import { setLocale } from '../../src/i18n';

const cloneDefaults = () => JSON.parse(JSON.stringify(DEFAULT_SETTINGS));

describe('Startup performance optimizations', () => {
	beforeEach(() => {
		(globalThis as unknown as { window: typeof globalThis }).window = globalThis;
		(globalThis as unknown as { activeDocument: Document }).activeDocument = {
			body: {
				classList: {
					add: vi.fn(),
					remove: vi.fn(),
					contains: vi.fn(() => false),
				},
				getElementsByClassName: vi.fn(() => []),
				querySelector: vi.fn(() => null),
			},
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			visibilityState: 'visible',
		} as unknown as Document;
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	describe('ServiceRegistry lazy registration', () => {
		it('instantiates lazily only on first get/getOptional, caches singleton, and skips uninstantiated services on destroyAll', async () => {
			const registry = new ServiceRegistry();
			const destroyFn = vi.fn();
			const factory = vi.fn(() => ({ destroy: destroyFn }));

			registry.registerLazy('ChapterMergeManager', factory as never);
			expect(registry.has('ChapterMergeManager')).toBe(true);
			expect(registry.getIfInstantiated('ChapterMergeManager')).toBeUndefined();
			expect(factory).not.toHaveBeenCalled();

			await registry.destroyAll();
			expect(factory).not.toHaveBeenCalled();
			expect(destroyFn).not.toHaveBeenCalled();

			registry.registerLazy('ChapterMergeManager', factory as never);
			const first = registry.get('ChapterMergeManager');
			const second = registry.getOptional('ChapterMergeManager');
			expect(first).toBe(second);
			expect(factory).toHaveBeenCalledTimes(1);
			expect(registry.getIfInstantiated('ChapterMergeManager')).toBe(first);

			await registry.destroyAll();
			expect(destroyFn).toHaveBeenCalledTimes(1);
			expect(registry.has('ChapterMergeManager')).toBe(false);
		});
	});

	describe('JsonSnapshotStore markClean preSerialized', () => {
		it('reuses preSerialized string without invoking serialize again', () => {
			const serialize = vi.fn((data: { a: number }) => JSON.stringify(data));
			const store = new JsonSnapshotStore<{ a: number }>({
				write: vi.fn().mockResolvedValue(undefined),
				serialize,
			});

			store.markClean({ a: 1 }, '{"a":1}');
			expect(serialize).not.toHaveBeenCalled();
			expect(store.isDirty()).toBe(false);
		});
	});

	describe('SettingsManager deferred startup maintenance & lazy validation i18n', () => {
		it('defers orphan temp cleanup and backup health check until after onLayoutReady delay', async () => {
			const layoutReadyCallbacks: Array<() => void> = [];
			const registeredCleanups: Array<() => void> = [];
			const relDir = '.obsidian/plugins/webnovel-assistant';
			const dataPath = `${relDir}/data.json`;
			const backupPath = `${relDir}/data.json.bak`;

			const initial = cloneDefaults();
			initial.defaultGoal = 3500;
			const files = new Map<string, string>([[dataPath, JSON.stringify(initial)]]);
			const adapter = {
				exists: vi.fn(async (p: string) => files.has(p)),
				read: vi.fn(async (p: string) => files.get(p) ?? ''),
				write: vi.fn(async (p: string, content: string) => { files.set(p, content); }),
				list: vi.fn(async () => ({ files: [], folders: [] })),
				remove: vi.fn(async () => undefined),
			};

			const plugin = {
				app: {
					vault: { adapter, configDir: '.obsidian' },
					workspace: {
						onLayoutReady: vi.fn((cb: () => void) => layoutReadyCallbacks.push(cb)),
					},
				},
				manifest: { dir: relDir, id: 'webnovel-assistant' },
				loadData: vi.fn(async () => JSON.parse(files.get(dataPath) ?? 'null')),
				saveData: vi.fn().mockResolvedValue(undefined),
				register: vi.fn((cb: () => void) => registeredCleanups.push(cb)),
				isUnloading: false,
			};

			const manager = new SettingsManager(plugin as never, cloneDefaults());
			await manager.loadSettings();

			expect(adapter.list).not.toHaveBeenCalled();
			expect(adapter.exists).not.toHaveBeenCalledWith(backupPath);
			expect(layoutReadyCallbacks).toHaveLength(2);

			layoutReadyCallbacks.forEach(cb => cb());
			expect(adapter.list).not.toHaveBeenCalled();
			expect(adapter.exists).not.toHaveBeenCalledWith(backupPath);

			await vi.advanceTimersByTimeAsync(2000);
			expect(adapter.list).toHaveBeenCalledTimes(1);
			expect(adapter.exists).toHaveBeenCalledWith(backupPath);
			expect(registeredCleanups.length).toBeGreaterThan(0);
		});

		it('evaluates validation error messages lazily using the active locale', async () => {
			await setLocale('zh-CN');
			const manager = new SettingsManager({
				app: { vault: { adapter: {}, configDir: '.obsidian' } },
				manifest: { dir: 'plugin', id: 'webnovel-assistant' },
				loadData: vi.fn(),
				saveData: vi.fn(),
			} as never, cloneDefaults());

			await setLocale('en');
			const result = manager.validateSettings({ obs: { ...DEFAULT_SETTINGS.obs, obsPort: 1 } });
			expect(result.valid).toBe(false);
			expect(result.errors[0]).toMatch(/port|1024/i);
			await setLocale('zh-CN');
		});
	});

	describe('FileEventManager cold-startup scan deferral', () => {
		it('skips full vault scan during setup when layoutReady is false and initializes on onLayoutReady', () => {
			const layoutReadyCallbacks: Array<() => void> = [];
			const getVaultMarkdownFiles = vi.fn(() => [new TFile('ch1.md', 'Novel/ch1.md')]);
			const initializeStartupBaseline = vi.fn();
			const checkInitialMetadataReadiness = vi.fn().mockReturnValue(false);
			const markReady = vi.fn();
			const metadataHandlers: Record<string, () => void> = {};

			const plugin = {
				app: {
					vault: { on: vi.fn(() => ({})) },
					workspace: {
						layoutReady: false,
						onLayoutReady: vi.fn((cb: () => void) => layoutReadyCallbacks.push(cb)),
					},
					metadataCache: {
						on: vi.fn((name: string, fn: () => void) => {
							metadataHandlers[name] = fn;
							return {};
						}),
					},
				},
				settings: { workspaceFolders: [] },
				registerEvent: vi.fn(),
				getVaultMarkdownFiles,
				writingJourneyService: {
					initializeStartupBaseline,
					checkInitialMetadataReadiness,
					markReady,
				},
				isUnloading: false,
			};

			const manager = new FileEventManager(plugin as never);
			manager.setup();

			expect(getVaultMarkdownFiles).not.toHaveBeenCalled();
			expect(initializeStartupBaseline).not.toHaveBeenCalled();
			expect(checkInitialMetadataReadiness).not.toHaveBeenCalled();

			layoutReadyCallbacks.forEach(cb => cb());
			expect(getVaultMarkdownFiles).toHaveBeenCalledTimes(1);
			expect(initializeStartupBaseline).toHaveBeenCalledWith(['Novel/ch1.md']);

			metadataHandlers['resolved']?.();
			expect(getVaultMarkdownFiles).toHaveBeenCalledTimes(1);
			expect(markReady).toHaveBeenCalledTimes(1);
		});
	});

	describe('PluginBootstrapper startup path & cloud guard', () => {
		it('does not block bootstrap on cacheManager.loadCache and skips vault.read on file-open when cloud-s3 is disabled', async () => {
			const registry = new ServiceRegistry();
			const layoutReadyCallbacks: Array<() => void> = [];
			const workspaceEvents: Record<string, Array<(...args: unknown[]) => void>> = {};
			const vaultEvents: Record<string, Array<(...args: unknown[]) => void>> = {};
			const vaultRead = vi.fn().mockResolvedValue('content');
			const loadCache = vi.fn(() => new Promise<boolean>(() => {}));
			const charInit = vi.fn().mockResolvedValue(undefined);
			const proofInit = vi.fn().mockResolvedValue(undefined);

			const host = {
				app: {
					vault: {
						on: vi.fn((name: string, fn: (...args: unknown[]) => void) => {
							(vaultEvents[name] ??= []).push(fn);
							return {};
						}),
						read: vaultRead,
						getMarkdownFiles: vi.fn(() => []),
					},
					workspace: {
						layoutReady: false,
						on: vi.fn((name: string, fn: (...args: unknown[]) => void) => {
							(workspaceEvents[name] ??= []).push(fn);
							return {};
						}),
						onLayoutReady: vi.fn((cb: () => void) => layoutReadyCallbacks.push(cb)),
						getLeavesOfType: vi.fn(() => []),
						containerEl: { ownerDocument: (globalThis as unknown as { activeDocument: Document }).activeDocument },
					},
					metadataCache: { on: vi.fn(() => ({})) },
				},
				manifest: { version: '4.3.6', dir: '.obsidian/plugins/webnovel-assistant', id: 'webnovel-assistant' },
				settings: { ...cloneDefaults(), snapshot: { ...DEFAULT_SETTINGS.snapshot, provider: 'none' } },
				isUnloading: false,
				isLayoutReady: false,
				register: vi.fn(),
				registerEvent: vi.fn(),
				registerDomEvent: vi.fn(),
				registerInterval: vi.fn(),
				registerMarkdownPostProcessor: vi.fn(),
				addStatusBarItem: vi.fn(() => ({})),
				addRibbonIcon: vi.fn(),
				loadSettings: vi.fn().mockResolvedValue(undefined),
				saveSettings: vi.fn().mockResolvedValue(undefined),
				setupModalObserver: vi.fn(),
				setupHomepage: vi.fn(),
				loadFloatingNotes: vi.fn().mockResolvedValue(undefined),
				mountFloatingNotes: vi.fn(),
				registerCommonRibbonIcons: vi.fn(),
				registerSettingsTab: vi.fn(),
				registerWordCountGutter: vi.fn(),
				registerEditorExtensions: vi.fn(),
				registerEditorContextMenu: vi.fn(),
				refreshFolderCounts: vi.fn(),
				historyManager: { loadHistory: vi.fn().mockResolvedValue(undefined), isDirty: vi.fn(() => false) },
				cacheManager: { loadCache, isDirty: vi.fn(() => false), buildFolderCache: vi.fn().mockResolvedValue(undefined) },
				loreSyncService: { initialize: vi.fn() },
				characterManager: { initialize: charInit },
				proofreadingManager: { initialize: proofInit },
				fileEventManager: { setup: vi.fn() },
				statisticsManager: { setup: vi.fn() },
				workerManager: { setup: vi.fn(), handleEditorChange: vi.fn(), handleActiveFileChange: vi.fn(), handleFileRename: vi.fn() },
				markdownPostProcessor: { getProcessor: vi.fn() },
				typographyManager: { updateTypography: vi.fn(), applyToLeaf: vi.fn() },
				editorTracker: { handleFileChange: vi.fn().mockResolvedValue(undefined) },
				commandManager: { registerAllCommands: vi.fn() },
				viewManager: { registerAllViews: vi.fn() },
				menuManager: { registerAllMenus: vi.fn() },
				adaptiveDebounceManager: { debounceFixed: vi.fn(), debounce: vi.fn() },
				fileExplorerPatcher: { enable: vi.fn() },
				immersiveModeManager: { sanitizeNormalWorkspace: vi.fn(), isMobileDataIsolationActive: vi.fn(() => false) },
			} as unknown as BootstrapperHost;

			const bootstrapper = new PluginBootstrapper(host, registry);
			bootstrapper.registerConstructorServices();

			// Should resolve without waiting on never-resolving cacheManager.loadCache()
			await expect(bootstrapper.bootstrap()).resolves.toBeUndefined();
			expect(loadCache).not.toHaveBeenCalled();

			// Deferred cold-startup typography/editorTracker run on layoutReady
			expect(host.typographyManager.updateTypography).not.toHaveBeenCalled();
			expect(host.editorTracker.handleFileChange).not.toHaveBeenCalled();

			// Non-cloud-s3 file-open should neither read the file nor instantiate CloudSnapshotService
			const file = new TFile('ch1.md', 'Novel/ch1.md');
			for (const fn of workspaceEvents['file-open'] ?? []) {
				fn(file);
			}
			expect(vaultRead).not.toHaveBeenCalled();
			expect(registry.getIfInstantiated('CloudSnapshotService')).toBeUndefined();

			vi.mocked(host.editorTracker.handleFileChange).mockClear();
			layoutReadyCallbacks.forEach(cb => cb());
			expect(host.typographyManager.updateTypography).toHaveBeenCalledTimes(1);
			expect(host.editorTracker.handleFileChange).toHaveBeenCalledTimes(1);

			// Staggered initialization: CharacterManager at 150ms, ProofreadingManager at 450ms
			expect(charInit).not.toHaveBeenCalled();
			expect(proofInit).not.toHaveBeenCalled();
			vi.advanceTimersByTime(150);
			expect(charInit).toHaveBeenCalledTimes(1);
			expect(proofInit).not.toHaveBeenCalled();
			vi.advanceTimersByTime(300);
			expect(proofInit).toHaveBeenCalledTimes(1);
		});
	});
});
