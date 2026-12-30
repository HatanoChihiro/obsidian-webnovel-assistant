import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import { JsonSnapshotStore } from '../../src/utils/JsonSnapshotStore';
import { SerializedWriter } from '../../src/utils/SerializedWriter';
import { StatisticsManager } from '../../src/services/StatisticsManager';
import { WorkerManager } from '../../src/services/WorkerManager';
import { PluginBootstrapper, type BootstrapperHost } from '../../src/core/PluginBootstrapper';
import { ServiceRegistry } from '../../src/core/ServiceRegistry';
import { StickyNoteDataManager } from '../../src/services/StickyNoteDataManager';
import { DEFAULT_SETTINGS } from '../../src/constants';
import { ImmersiveModeManager } from '../../src/ui/ImmersiveModeManager';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';

describe('P0 Persistence & Lifecycle Integrity Regressions', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	describe('JsonSnapshotStore', () => {
		it('does not advance lastPersistedContent or invoke onSuccess when write returns false', async () => {
			let shouldBlock = true;
			const onSuccess = vi.fn();
			const write = vi.fn(async (_content: string) => {
				if (shouldBlock) return false;
				return undefined;
			});

			const store = new JsonSnapshotStore<{ count: number }>({
				write,
				onSuccess,
			});

			store.markClean({ count: 1 });
			const savePromise = store.save({ count: 0 });
			await store.flush();
			await savePromise;

			expect(write).toHaveBeenCalledTimes(1);
			expect(onSuccess).not.toHaveBeenCalled();

			// Subsequent save of the exact same payload must NOT be suppressed as already persisted
			shouldBlock = false;
			await store.save({ count: 0 });
			await store.flush();
			expect(write).toHaveBeenCalledTimes(2);
			expect(onSuccess).toHaveBeenCalledTimes(1);
		});

		it('markCleanIfVersionUnchanged refuses to clear when a mutation occurred during save', () => {
			const data = { a: 1 };
			const store = new JsonSnapshotStore<typeof data>({
				write: vi.fn().mockResolvedValue(undefined),
				getSnapshot: () => data,
			});

			store.markClean(data);
			store.markDirty();
			const versionBeforeSave = store.getMutationVersion();

			// Simulate a concurrent edit while save is in flight
			data.a = 2;
			store.markDirty();

			expect(store.markCleanIfVersionUnchanged(versionBeforeSave, data)).toBe(false);
			expect(store.isDirty()).toBe(true);

			// When version matches, clearing succeeds
			const latestVersion = store.getMutationVersion();
			expect(store.markCleanIfVersionUnchanged(latestVersion, data)).toBe(true);
			expect(store.isDirty()).toBe(false);
		});
	});

	describe('SerializedWriter', () => {
		it('preserves dirty state when an enqueued operation throws', async () => {
			const writer = new SerializedWriter();
			writer.markDirty();

			await expect(
				writer.enqueue(async () => {
					throw new Error('disk write failed');
				})
			).rejects.toThrow('disk write failed');

			expect(writer.isDirty()).toBe(true);
		});

		it('preserves dirty state when markDirty is called while an operation is in flight', async () => {
			const writer = new SerializedWriter();
			writer.markDirty();

			let release!: () => void;
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});

			const op = writer.enqueue(async () => {
				await gate;
			});

			// Concurrent mutation arrives before the in-flight write completes
			writer.markDirty();
			release();
			await op;

			expect(writer.isDirty()).toBe(true);
		});
	});

	describe('StatisticsManager', () => {
		it('does not clear history dirty state if history changed while saveSettings was in flight', async () => {
			let resolveSave!: () => void;
			const savePromise = new Promise<void>((resolve) => {
				resolveSave = resolve;
			});

			let historyVersion = 1;
			let historyDirty = true;
			const markClean = vi.fn(() => {
				historyDirty = false;
			});
			const markCleanIfVersionUnchanged = vi.fn((expected: number) => {
				if (expected !== historyVersion) return false;
				historyDirty = false;
				return true;
			});

			const mockPlugin = {
				isLayoutReady: true,
				isTracking: true,
				sessionAddedWords: 0,
				app: {
					workspace: { on: vi.fn(() => ({})) },
					vault: { on: vi.fn(() => ({})) },
				},
				registerEvent: vi.fn(),
				historyManager: {
					addWords: vi.fn(() => {
						historyVersion++;
						historyDirty = true;
					}),
					getMutationVersion: vi.fn(() => historyVersion),
					markClean,
					markCleanIfVersionUnchanged,
				},
				adaptiveDebounceManager: {
					debounceFixed: vi.fn((_key: string, fn: () => void) => fn()),
				},
				saveSettings: vi.fn(() => savePromise),
			};

			const origWindow = (globalThis as Record<string, unknown>).window;
			(globalThis as Record<string, unknown>).window = {
				moment: () => ({ format: () => '2026-12-28' }),
			};
			try {
				const manager = new StatisticsManager(mockPlugin as unknown as WebNovelAssistantPlugin);
				const file = Object.assign(new TFile(), { path: 'Novel/ch1.md', name: 'ch1.md', basename: 'ch1', extension: 'md' });

				// Trigger word count update (fires saveSettings immediately via mock debounce)
				(manager as unknown as { handleWordCountUpdated: (f: TFile, delta: number) => void }).handleWordCountUpdated(file, 10);

				// Concurrent focus tick mutates history while saveSettings is still awaiting I/O
				historyVersion++;
				historyDirty = true;

				resolveSave();
				await Promise.resolve();
				await Promise.resolve();
				await Promise.resolve();

				expect(markCleanIfVersionUnchanged).toHaveBeenCalledWith(2);
				expect(markClean).not.toHaveBeenCalled();
				expect(historyDirty).toBe(true);
			} finally {
				(globalThis as Record<string, unknown>).window = origWindow;
			}
		});
	});

	describe('WorkerManager', () => {
		let origWindow: unknown;
		let origActiveDocument: unknown;
		let origWorker: unknown;
		let origURL: unknown;

		beforeEach(() => {
			origWindow = (globalThis as Record<string, unknown>).window;
			origActiveDocument = (globalThis as Record<string, unknown>).activeDocument;
			origWorker = (globalThis as Record<string, unknown>).Worker;
			origURL = (globalThis as Record<string, unknown>).URL;
		});

		afterEach(() => {
			(globalThis as Record<string, unknown>).window = origWindow;
			(globalThis as Record<string, unknown>).activeDocument = origActiveDocument;
			(globalThis as Record<string, unknown>).Worker = origWorker;
			(globalThis as Record<string, unknown>).URL = origURL;
		});

		it('does not restart worker or mutate history after destroy()', () => {
			vi.useFakeTimers();
			const workerCtor = vi.fn().mockImplementation(function () {
				return { postMessage: vi.fn(), terminate: vi.fn(), onerror: null, onmessage: null };
			});
			(globalThis as Record<string, unknown>).Worker = workerCtor;
			(globalThis as Record<string, unknown>).URL = {
				createObjectURL: vi.fn(() => 'blob:mock'),
				revokeObjectURL: vi.fn(),
			};
			(globalThis as Record<string, unknown>).window = {
				moment: () => ({ format: () => '2026-12-28' }),
				setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
				clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
			};
			const mainDoc = {
				visibilityState: 'visible',
				hasFocus: () => true,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
			};
			(globalThis as Record<string, unknown>).activeDocument = mainDoc;

			const addSlackTime = vi.fn();
			const addFocusTime = vi.fn();
			const mockPlugin = {
				isTracking: true,
				isUnloading: false,
				focusMs: 0,
				slackMs: 0,
				lastTickTime: Date.now() - 1000,
				lastEditTime: Date.now(),
				settings: { idleTimeoutThreshold: 60000, workspaceFolders: ['Novel'] },
				cacheManager: { isFileInWorkspace: () => true },
				app: { workspace: { getActiveFile: () => null, containerEl: { ownerDocument: mainDoc } } },
				historyManager: {
					addFocusTime,
					addSlackTime,
					addHourlyFocusTime: vi.fn(),
					addHourlySlackTime: vi.fn(),
				},
				refreshStatusViews: vi.fn(),
				refreshStatusTimers: vi.fn(),
			};

			const wm = new WorkerManager(mockPlugin as unknown as WebNovelAssistantPlugin);
			wm.setup();
			wm.destroy();

			(wm as unknown as { handleError: (e: { message: string }) => void }).handleError({ message: 'boom' });
			vi.advanceTimersByTime(6000);
			expect(workerCtor).not.toHaveBeenCalled();

			(wm as unknown as { handleMessage: () => void }).handleMessage();
			expect(addFocusTime).not.toHaveBeenCalled();
			expect(addSlackTime).not.toHaveBeenCalled();
		});

		it('accumulates focusMs when typing in a focused popout window while main window is unfocused', () => {
			const now = 100000;
			vi.spyOn(Date, 'now').mockReturnValue(now);

			const mainDoc = {
				visibilityState: 'visible',
				hasFocus: () => false,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
			};
			const popoutDoc = {
				visibilityState: 'visible',
				hasFocus: () => true,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
			};

			(globalThis as Record<string, unknown>).window = {
				moment: () => ({ format: () => '2026-12-28' }),
				setTimeout: vi.fn(),
				clearTimeout: vi.fn(),
			};
			(globalThis as Record<string, unknown>).activeDocument = popoutDoc;

			const addFocusTime = vi.fn();
			const addSlackTime = vi.fn();
			const activeFile = Object.assign(new TFile(), { path: 'Novel/ch1.md', name: 'ch1.md', extension: 'md' });
			const mockPlugin = {
				isTracking: true,
				isUnloading: false,
				focusMs: 0,
				slackMs: 0,
				lastTickTime: now - 1000,
				lastEditTime: now - 200,
				settings: { idleTimeoutThreshold: 60000, workspaceFolders: ['Novel'] },
				cacheManager: { isFileInWorkspace: () => true },
				app: { workspace: { getActiveFile: () => activeFile, containerEl: { ownerDocument: mainDoc } } },
				historyManager: {
					addFocusTime,
					addSlackTime,
					addHourlyFocusTime: vi.fn(),
					addHourlySlackTime: vi.fn(),
				},
				refreshStatusViews: vi.fn(),
				refreshStatusTimers: vi.fn(),
			};

			const wm = new WorkerManager(mockPlugin as unknown as WebNovelAssistantPlugin);
			wm.setup();
			(wm as unknown as { accumulateElapsedTime: (t: number) => void }).accumulateElapsedTime(now);

			expect(mockPlugin.focusMs).toBe(1000);
			expect(mockPlugin.slackMs).toBe(0);
			expect(addFocusTime).toHaveBeenCalledWith('2026-12-28', 1000);
			expect(addSlackTime).not.toHaveBeenCalled();
		});
	});

	describe('StickyNoteDataManager & PluginBootstrapper shutdown', () => {
		it('StickyNoteDataManager.updateNote skips saveNotes/syncFloatingNotes while isUnloading', () => {
			const saveSettings = vi.fn().mockResolvedValue(undefined);
			const mockPlugin = {
				isUnloading: true,
				settings: { notesData: [] },
				settingsManager: { saveSettings },
				adaptiveDebounceManager: { debounceFixed: vi.fn() },
				app: { vault: { adapter: { exists: vi.fn() } } },
				manifest: { dir: 'plugin' },
				register: vi.fn(),
			};
			const mgr = new StickyNoteDataManager(mockPlugin as unknown as WebNovelAssistantPlugin);
			const syncSpy = vi.spyOn(mgr, 'syncFloatingNotes');
			const saveSpy = vi.spyOn(mgr, 'saveNotes');

			mgr.updateNote({ id: 'n1', content: 'draft' } as never);

			expect(mgr.getNotes()[0].content).toBe('draft');
			expect(mgr.isDirty()).toBe(true);
			expect(syncSpy).not.toHaveBeenCalled();
			expect(saveSpy).not.toHaveBeenCalled();
		});

		it('registerConstructorServices does not attach vault/workspace/DOM listeners or onLayoutReady', () => {
			const registry = new ServiceRegistry();
			const workspaceOn = vi.fn(() => ({}));
			const vaultOn = vi.fn(() => ({}));
			const onLayoutReady = vi.fn();
			const registerDomEvent = vi.fn();

			const mockPlugin = {
				app: {
					vault: {
						on: vaultOn,
						adapter: { exists: vi.fn().mockResolvedValue(false), read: vi.fn(), write: vi.fn(), remove: vi.fn() },
					},
					workspace: {
						on: workspaceOn,
						onLayoutReady,
						getActiveFile: vi.fn(() => null),
					},
				},
				manifest: { dir: 'plugin', id: 'web-novel-assistant' },
				settings: { ...DEFAULT_SETTINGS },
				register: vi.fn(),
				registerEvent: vi.fn(),
				registerDomEvent,
			};

			const bootstrapper = new PluginBootstrapper(mockPlugin as unknown as BootstrapperHost, registry);
			bootstrapper.registerConstructorServices();

			expect(workspaceOn).not.toHaveBeenCalled();
			expect(onLayoutReady).not.toHaveBeenCalled();
			expect(registerDomEvent).not.toHaveBeenCalled();
		});

		it('shutdown cleans both popout activeDocument and main window document, stops producers synchronously, and runs final settings flush', async () => {
			const origActiveDoc = (globalThis as Record<string, unknown>).activeDocument;
			const createFakeDoc = () => {
				const noteEl = { remove: vi.fn() };
				return {
					noteEl,
					body: {
						classList: { remove: vi.fn(), add: vi.fn(), contains: vi.fn(() => false) },
						getElementsByClassName: vi.fn((cls: string) => (cls === 'wn-my-floating-sticky-note' ? [noteEl] : [])),
					},
				};
			};
			const mainDoc = createFakeDoc();
			const popoutDoc = createFakeDoc();
			(globalThis as Record<string, unknown>).activeDocument = popoutDoc;

			try {
				const registry = new ServiceRegistry();
				const workerTerminate = vi.fn();
				const cancelAllDebounces = vi.fn();
				const stopAutoBackup = vi.fn();

				registry.register('WorkerManager', { terminate: workerTerminate, destroy: vi.fn() } as never);
				registry.register('AdaptiveDebounceManager', { cancelAll: cancelAllDebounces, destroy: vi.fn() } as never);
				registry.register('CloudDataBackupService', { stopAutoBackupScheduler: stopAutoBackup } as never);

				let settingsDirtyAfterInitialFlush = false;
				const settingsFlush = vi.fn().mockImplementation(async () => {
					if (settingsFlush.mock.calls.length === 1) {
						return;
					}
					settingsDirtyAfterInitialFlush = false;
				});
				const historyFlush = vi.fn().mockImplementation(async () => {
					// Simulate history flush dirtying settings after the first flush started
					await Promise.resolve();
					settingsDirtyAfterInitialFlush = true;
				});

				const mockPlugin = {
					app: {
						workspace: { containerEl: { ownerDocument: mainDoc } },
					},
					isUnloading: false,
					activeNotes: [],
					obsServer: null,
					mobileFloatingStats: null,
					historyManager: { flush: historyFlush },
					settingsManager: {
						flush: settingsFlush,
						isDirty: () => settingsDirtyAfterInitialFlush,
						getIsWriting: () => false,
					},
					stickyNoteManager: {
						getNotes: () => [],
						saveNotes: vi.fn().mockResolvedValue(undefined),
						updateNote: vi.fn(),
					},
					cacheManager: { saveCache: vi.fn().mockResolvedValue(undefined) },
					chapterMergeManager: { flush: vi.fn().mockResolvedValue(undefined) },
				};

				const bootstrapper = new PluginBootstrapper(mockPlugin as unknown as BootstrapperHost, registry);
				const promise = bootstrapper.shutdown();

				expect(workerTerminate).toHaveBeenCalledTimes(1);
				expect(cancelAllDebounces).toHaveBeenCalledTimes(1);
				expect(stopAutoBackup).toHaveBeenCalledTimes(1);

				await promise;

				// Both main window doc and popout activeDocument cleaned
				expect(mainDoc.body.classList.remove).toHaveBeenCalledWith(
					'webnovel-notes-hidden',
					'webnovel-custom-dragging',
					'webnovel-eye-care-enabled',
					'wn-immersive-mode-active',
					'wn-immersive-mobile-active',
					'wn-immersive-hide-properties'
				);
				expect(popoutDoc.body.classList.remove).toHaveBeenCalledWith(
					'webnovel-notes-hidden',
					'webnovel-custom-dragging',
					'webnovel-eye-care-enabled',
					'wn-immersive-mode-active',
					'wn-immersive-mobile-active',
					'wn-immersive-hide-properties'
				);
				expect(mainDoc.noteEl.remove).toHaveBeenCalledTimes(1);
				expect(popoutDoc.noteEl.remove).toHaveBeenCalledTimes(1);

				// Final flush ran after historyFlush dirtied settings
				expect(settingsFlush).toHaveBeenCalledTimes(2);
			} finally {
				(globalThis as Record<string, unknown>).activeDocument = origActiveDoc;
			}
		});
	});

	describe('ImmersiveModeManager exit explorer restore & destroy timer cleanup', () => {
		it('runs post-exit explorer restore after cleanup() in fallback layout restore branch', async () => {
			vi.useFakeTimers();
			const origWindow = (globalThis as Record<string, unknown>).window;
			const fakeWin = {
				setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
				clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
				requestAnimationFrame: (cb: () => void) => {
					cb();
					return 1;
				},
				setInterval: vi.fn(),
				clearInterval: vi.fn(),
				dispatchEvent: vi.fn(),
				innerWidth: 1280,
				innerHeight: 800,
			};
			const fakeDoc = {
				defaultView: fakeWin,
				fullscreenElement: null,
				body: {
					classList: { add: vi.fn(), remove: vi.fn(), contains: vi.fn(() => false) },
					getElementsByClassName: vi.fn(() => []),
					setCssProps: vi.fn(),
				},
				querySelector: vi.fn(() => null),
				querySelectorAll: vi.fn(() => []),
			};
			(globalThis as Record<string, unknown>).window = fakeWin;

			try {
				const setCollapsed = vi.fn().mockResolvedValue(undefined);
				const refresh = vi.fn();
				const refreshAllExplorers = vi.fn();
				const mockApp = {
					workspace: {
						containerEl: { ownerDocument: fakeDoc },
						getLayout: vi.fn(() => ({ main: {} })),
						changeLayout: vi.fn().mockResolvedValue(undefined),
						getLeavesOfType: vi.fn((type: string) => {
							if (type === 'file-explorer') {
								return [{
									view: {
										fileItems: { 'Novel': { collapsed: true, setCollapsed } },
										refresh,
									},
								}];
							}
							return [{ id: 'main-1', view: { file: { path: 'Novel/ch1.md' } }, loadIfDeferred: vi.fn(), setViewState: vi.fn().mockResolvedValue(undefined) }];
						}),
						getLeaf: vi.fn(),
						updateOptions: vi.fn(),
						getActiveViewOfType: vi.fn(() => null),
						on: vi.fn(() => ({})),
						offref: vi.fn(),
					},
					commands: { executeCommandById: vi.fn() },
				};
				const mockPlugin = {
					settings: {
						immersive: { reuseWorkspace: false },
						_savedImmersiveLayout: { main: { id: 'saved' } },
					},
					stickyNoteManager: {
						syncActiveNotesToManager: vi.fn(),
						getNotes: () => [],
						saveNotes: vi.fn().mockResolvedValue(undefined),
						syncFloatingNotes: vi.fn(),
					},
					settingsManager: { flush: vi.fn().mockResolvedValue(undefined) },
					saveSettings: vi.fn().mockResolvedValue(undefined),
					stopTracking: vi.fn(),
					fileExplorerPatcher: { refreshAllExplorers },
					immersiveReferenceManager: { flush: vi.fn().mockResolvedValue(undefined) },
				};

				const mgr = new ImmersiveModeManager(mockApp as never, mockPlugin as never);
				const internal = mgr as unknown as {
					isImmersiveActive: boolean;
					immersiveDocument: unknown;
					savedLayout: unknown;
					savedFolderCollapsedState: Record<string, boolean>;
					updateLastReferenceFilePath: () => void;
					restoreNormalWorkspace: () => void;
					unregisterImmersiveEventListeners: () => void;
					exitImmersiveMode: () => Promise<void>;
				};
				internal.isImmersiveActive = true;
				internal.immersiveDocument = fakeDoc;
				internal.savedLayout = { main: { id: 'saved' } };
				internal.savedFolderCollapsedState = { Novel: false };
				internal.updateLastReferenceFilePath = vi.fn();
				internal.restoreNormalWorkspace = vi.fn();
				internal.unregisterImmersiveEventListeners = vi.fn();

				await internal.exitImmersiveMode();
				expect(mockApp.workspace.changeLayout).toHaveBeenCalledTimes(1);
				expect(internal.isImmersiveActive).toBe(false);
				vi.advanceTimersByTime(200);
				await Promise.resolve();

				expect(setCollapsed).toHaveBeenCalledWith(false);
				expect(refresh).toHaveBeenCalledTimes(1);
				expect(refreshAllExplorers).toHaveBeenCalledTimes(1);
			} finally {
				(globalThis as Record<string, unknown>).window = origWindow;
			}
		});

		it('destroy() clears armed postExitFullscreenTimer', async () => {
			const clearTimeoutSpy = vi.fn();
			const fakeWin = {
				setTimeout: vi.fn(() => 777),
				clearTimeout: clearTimeoutSpy,
				dispatchEvent: vi.fn(),
			};
			const fakeDoc = {
				defaultView: fakeWin,
				body: {
					classList: { add: vi.fn(), remove: vi.fn(), contains: vi.fn(() => false) },
					getElementsByClassName: vi.fn(() => []),
					setCssProps: vi.fn(),
				},
				querySelector: vi.fn(() => null),
			};
			const mockApp = {
				workspace: {
					containerEl: { ownerDocument: fakeDoc },
					getLeavesOfType: vi.fn(() => []),
					offref: vi.fn(),
				},
				commands: { executeCommandById: vi.fn() },
			};
			const mockPlugin = {
				settings: { immersive: {} },
				immersiveReferenceManager: { flush: vi.fn().mockResolvedValue(undefined) },
			};

			const mgr = new ImmersiveModeManager(mockApp as never, mockPlugin as never);
			(mgr as unknown as {
				immersiveDocument: unknown;
				postExitFullscreenTimer: { win: unknown; id: number } | null;
			}).immersiveDocument = fakeDoc;
			(mgr as unknown as {
				postExitFullscreenTimer: { win: unknown; id: number } | null;
			}).postExitFullscreenTimer = { win: fakeWin, id: 777 };

			await mgr.destroy();
			expect(clearTimeoutSpy).toHaveBeenCalledWith(777);
		});
	});
});
