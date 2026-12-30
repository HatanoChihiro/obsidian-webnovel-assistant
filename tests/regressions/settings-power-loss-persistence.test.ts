import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('obsidian', async () => {
	const actual = await vi.importActual<typeof import('../mocks/obsidian')>('../mocks/obsidian');
	class PluginSettingTab {
		hide(): void {}
	}
	return {
		...actual,
		PluginSettingTab,
	};
});

import { SettingsManager } from '../../src/core/SettingsManager';
import { AccurateCountSettingTab } from '../../src/ui/SettingsTab';
import { DEFAULT_SETTINGS } from '../../src/constants';
import type { DesktopFsDeps } from '../../src/utils/atomicFileWrite';

beforeAll(() => {
	(globalThis as unknown as { window: typeof globalThis }).window = globalThis;
});

const cloneDefaults = () => JSON.parse(JSON.stringify(DEFAULT_SETTINGS));

function createInMemoryAdapter(files: Map<string, string>, basePath?: string) {
	return {
		getBasePath: basePath ? () => basePath : undefined,
		exists: vi.fn(async (p: string) => files.has(p)),
		read: vi.fn(async (p: string) => {
			const content = files.get(p);
			if (content === undefined) throw new Error('ENOENT');
			return content;
		}),
		write: vi.fn(async (p: string, content: string) => {
			files.set(p, content);
		})
	};
}

async function flushMicrotasks(turns = 10): Promise<void> {
	for (let i = 0; i < turns; i++) {
		await Promise.resolve();
	}
}

describe('SettingsManager power-loss safe persistence & single atomic backup', () => {
	it('writes data.json via plugin.saveData with desktop fsync, keeps only data.json.bak, and cleans orphan temp files on startup', async () => {
		const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-atomic-settings-'));
		try {
			const relDir = '.obsidian/plugins/webnovel-assistant';
			const absDir = path.join(tmpVault, relDir);
			fs.mkdirSync(absDir, { recursive: true });

			const dataRel = `${relDir}/data.json`;
			const dataAbs = path.join(tmpVault, dataRel);
			const orphanTmp = path.join(absDir, 'data.json.12345.tmp');
			fs.writeFileSync(orphanTmp, '{"partial":', 'utf8');

			const initial = cloneDefaults();
			initial.defaultGoal = 3200;
			initial.historyData = { '2026-12-20': { focusMs: 1000, slackMs: 0, addedWords: 500 } };
			fs.writeFileSync(dataAbs, JSON.stringify(initial, null, 2), 'utf8');

			const adapter = {
				getBasePath: () => tmpVault,
				exists: async (p: string) => fs.existsSync(path.join(tmpVault, p)),
				read: async (p: string) => fs.promises.readFile(path.join(tmpVault, p), 'utf8'),
				write: async (p: string, data: string) => {
					const full = path.join(tmpVault, p);
					await fs.promises.mkdir(path.dirname(full), { recursive: true });
					await fs.promises.writeFile(full, data, 'utf8');
				}
			};
			const saveData = vi.fn(async (snapshot: Record<string, unknown>) => {
				await fs.promises.writeFile(dataAbs, JSON.stringify(snapshot, null, 2), 'utf8');
			});
			const plugin = {
				app: { vault: { adapter, configDir: '.obsidian' } },
				manifest: { dir: relDir, id: 'webnovel-assistant' },
				loadData: async () => JSON.parse(await fs.promises.readFile(dataAbs, 'utf8')),
				saveData
			};

			const manager = new SettingsManager(plugin as never, cloneDefaults(), {
				desktopFsDeps: { fs, path }
			});
			const loaded = await manager.loadSettings();
			await flushMicrotasks(20);
			await new Promise<void>(resolve => setTimeout(resolve, 30));

			expect(fs.existsSync(orphanTmp)).toBe(false);

			loaded.defaultGoal = 4500;
			(plugin as { settings?: typeof loaded }).settings = loaded;
			await manager.saveSettings();
			await manager.flush();

			expect(saveData).toHaveBeenCalledTimes(1);
			const onDisk = JSON.parse(fs.readFileSync(dataAbs, 'utf8')) as { defaultGoal: number };
			expect(onDisk.defaultGoal).toBe(4500);
			expect(fs.existsSync(path.join(absDir, 'data.json.bak'))).toBe(true);
			expect(fs.existsSync(path.join(absDir, 'data.json.bak.1'))).toBe(false);
			expect(fs.existsSync(path.join(absDir, 'data.json.daily.bak'))).toBe(false);
			const leftoverTemps = fs.readdirSync(absDir).filter(name => name.endsWith('.tmp'));
			expect(leftoverTemps).toEqual([]);
		} finally {
			fs.rmSync(tmpVault, { recursive: true, force: true });
		}
	});

	it('calls fsync before close and rename on data.json.bak, fsyncs data.json via r+ after saveData, retries transient EBUSY/EPERM, and falls back after persistent failure', async () => {
		const callOrder: string[] = [];
		let renameAttempts = 0;
		const unlinkPaths: string[] = [];
		let renameMode: 'pass' | 'transient' | 'always-fail' = 'pass';
		let captureOrder = false;

		const createMockDeps = (): DesktopFsDeps => ({
			fs: {
				promises: {
					open: vi.fn(async (p: string, flags: string) => ({
						writeFile: vi.fn(async () => {
							if (captureOrder && flags === 'w') callOrder.push('writeFile');
						}),
						sync: vi.fn(async () => {
							if (captureOrder && flags === 'w') callOrder.push('sync');
							if (captureOrder && flags === 'r+' && p.endsWith('/data.json')) callOrder.push('fsync-data');
						}),
						close: vi.fn(async () => {
							if (captureOrder && flags === 'w') callOrder.push('close');
							if (captureOrder && flags === 'r+' && p.endsWith('/data.json')) callOrder.push('close-data');
						})
					})),
					rename: vi.fn(async () => {
						renameAttempts += 1;
						if (captureOrder) callOrder.push(`rename#${renameAttempts}`);
						if (renameMode === 'always-fail' || (renameMode === 'transient' && renameAttempts <= 2)) {
							const err = new Error('locked') as Error & { code: string };
							err.code = renameAttempts === 1 ? 'EBUSY' : 'EPERM';
							throw err;
						}
					}),
					unlink: vi.fn(async (p: string) => {
						unlinkPaths.push(p);
					}),
					mkdir: vi.fn(async () => undefined),
					readdir: vi.fn(async () => [])
				}
			},
			path: {
				join: (...parts: string[]) => parts.join('/'),
				dirname: (p: string) => p.slice(0, p.lastIndexOf('/')) || '/'
			}
		});

		const relDir = '.obsidian/plugins/webnovel-assistant';
		const dataPath = `${relDir}/data.json`;
		const initial = cloneDefaults();
		initial.defaultGoal = 2000;
		const files = new Map<string, string>([[dataPath, JSON.stringify(initial)]]);
		const adapter = createInMemoryAdapter(files, '/mock/vault');
		const saveData = vi.fn(async (snapshot: Record<string, unknown>) => {
			if (captureOrder) callOrder.push('saveData');
			files.set(dataPath, JSON.stringify(snapshot));
		});
		const plugin = {
			app: { vault: { adapter, configDir: '.obsidian' } },
			manifest: { dir: relDir, id: 'webnovel-assistant' },
			loadData: async () => JSON.parse(files.get(dataPath) ?? 'null'),
			saveData
		};

		// Case 1: backup retries transient EBUSY/EPERM and succeeds on 3rd rename; data.json uses saveData + r+ fsync
		const retryManager = new SettingsManager(plugin as never, cloneDefaults(), {
			backupIntervalMs: 0,
			desktopFsDeps: createMockDeps()
		});
		const loaded = await retryManager.loadSettings();
		await flushMicrotasks(20);
		await new Promise<void>(resolve => setTimeout(resolve, 20));

		loaded.defaultGoal = 2600;
		(plugin as { settings?: typeof loaded }).settings = loaded;
		await retryManager.saveSettings();
		await retryManager.flush();

		callOrder.length = 0;
		renameAttempts = 0;
		captureOrder = true;
		renameMode = 'transient';

		loaded.defaultGoal = 2700;
		await retryManager.saveSettings();
		await retryManager.flush();

		expect(callOrder.indexOf('writeFile')).toBeLessThan(callOrder.indexOf('sync'));
		expect(callOrder.indexOf('sync')).toBeLessThan(callOrder.indexOf('close'));
		expect(callOrder.indexOf('close')).toBeLessThan(callOrder.indexOf('rename#1'));
		expect(callOrder.indexOf('saveData')).toBeLessThan(callOrder.indexOf('fsync-data'));
		expect(callOrder.indexOf('fsync-data')).toBeLessThan(callOrder.indexOf('close-data'));
		expect(renameAttempts).toBe(3);
		expect(saveData).toHaveBeenCalledTimes(2);

		// Case 2: persistent EPERM on backup cleans up temp file and falls back to adapter.write
		captureOrder = false;
		renameMode = 'pass';
		const fallbackManager = new SettingsManager(plugin as never, cloneDefaults(), {
			backupIntervalMs: 0,
			desktopFsDeps: createMockDeps()
		});
		const loaded2 = await fallbackManager.loadSettings();
		await flushMicrotasks(20);
		await new Promise<void>(resolve => setTimeout(resolve, 20));
		loaded2.defaultGoal = 2800;
		(plugin as { settings?: typeof loaded2 }).settings = loaded2;
		await fallbackManager.saveSettings();
		await fallbackManager.flush();

		adapter.write.mockClear();
		saveData.mockClear();
		renameAttempts = 0;
		unlinkPaths.length = 0;
		renameMode = 'always-fail';

		loaded2.defaultGoal = 2900;
		await fallbackManager.saveSettings();
		await fallbackManager.flush();

		expect(unlinkPaths.some(p => p.endsWith('.tmp'))).toBe(true);
		expect(adapter.write).toHaveBeenCalled();
		expect(saveData).toHaveBeenCalledTimes(1);
		expect(JSON.parse(files.get(dataPath)!).defaultGoal).toBe(2900);
	});

	it('recovers from all-zero data.json using healthy data.json.bak and locks writes if both are all-zero', async () => {
		const relDir = '.obsidian/plugins/webnovel-assistant';
		const dataPath = `${relDir}/data.json`;
		const backupPath = `${relDir}/data.json.bak`;
		const zeroFilled = '\0'.repeat(4096);

		const healthyBackup = cloneDefaults();
		healthyBackup.defaultGoal = 4100;
		healthyBackup.historyData = { '2026-12-25': { focusMs: 2000, slackMs: 0, addedWords: 800 } };

		// Step 1: data.json is all-zero -> recovers from healthy data.json.bak
		const files = new Map<string, string>([
			[dataPath, zeroFilled],
			[backupPath, JSON.stringify(healthyBackup)]
		]);
		const adapter = createInMemoryAdapter(files);
		const plugin = {
			app: { vault: { adapter, configDir: '.obsidian' } },
			manifest: { dir: relDir, id: 'webnovel-assistant' },
			loadData: async () => JSON.parse(files.get(dataPath) ?? ''),
			saveData: async (snapshot: Record<string, unknown>) => {
				files.set(dataPath, JSON.stringify(snapshot));
			}
		};

		const recoveredManager = new SettingsManager(plugin as never, cloneDefaults());
		const recovered = await recoveredManager.loadSettings();
		expect(recoveredManager.hasLoadFailed()).toBe(false);
		expect(recovered.defaultGoal).toBe(4100);
		expect(recovered.historyData).toEqual(healthyBackup.historyData);

		// Step 2: both data.json and data.json.bak are all-zero -> locks writes without resetting
		files.set(dataPath, zeroFilled);
		files.set(backupPath, zeroFilled);
		const saveDataLocked = vi.fn().mockResolvedValue(undefined);
		const lockedPlugin = {
			app: { vault: { adapter, configDir: '.obsidian' } },
			manifest: { dir: relDir, id: 'webnovel-assistant' },
			loadData: async () => JSON.parse(files.get(dataPath) ?? ''),
			saveData: saveDataLocked
		};

		const lockedManager = new SettingsManager(lockedPlugin as never, cloneDefaults());
		await lockedManager.loadSettings();
		expect(lockedManager.hasLoadFailed()).toBe(true);
		await lockedManager.saveSettings();
		await lockedManager.flush();
		expect(saveDataLocked).not.toHaveBeenCalled();
	});

	it('throttles data.json.bak updates to once per 10 minutes during frequent saves', async () => {
		let currentTime = new Date(2026, 11, 26, 10, 0, 0).getTime();
		const relDir = '.obsidian/plugins/webnovel-assistant';
		const dataPath = `${relDir}/data.json`;
		const backupPath = `${relDir}/data.json.bak`;

		const initial = cloneDefaults();
		initial.defaultGoal = 1000;
		const files = new Map<string, string>([[dataPath, JSON.stringify(initial)]]);
		const writtenPaths: string[] = [];

		const adapter = {
			exists: vi.fn(async (p: string) => files.has(p)),
			read: vi.fn(async (p: string) => {
				const content = files.get(p);
				if (content === undefined) throw new Error('ENOENT');
				return content;
			}),
			write: vi.fn(async (p: string, content: string) => {
				writtenPaths.push(p);
				files.set(p, content);
			})
		};
		const plugin = {
			app: { vault: { adapter, configDir: '.obsidian' } },
			manifest: { dir: relDir, id: 'webnovel-assistant' },
			loadData: async () => JSON.parse(files.get(dataPath) ?? 'null'),
			saveData: async (snapshot: Record<string, unknown>) => {
				files.set(dataPath, JSON.stringify(snapshot));
			}
		};

		const manager = new SettingsManager(plugin as never, cloneDefaults(), {
			now: () => currentTime
		});
		const loaded = await manager.loadSettings();
		await flushMicrotasks(20);
		(plugin as { settings?: typeof loaded }).settings = loaded;

		expect(files.has(backupPath)).toBe(true);
		expect(Array.from(files.keys()).filter(k => k.includes('.bak'))).toEqual([backupPath]);

		// Rapid saves every 5 seconds within 10 minutes do NOT touch data.json.bak
		writtenPaths.length = 0;
		for (let i = 1; i <= 5; i++) {
			currentTime += 5 * 1000;
			loaded.defaultGoal = 1000 + i * 100;
			await manager.saveSettings();
			await manager.flush();
		}
		expect(writtenPaths).toEqual([]);

		// Advance 9 minutes (still <10m total) -> still throttled
		currentTime += 9 * 60 * 1000;
		loaded.defaultGoal = 1900;
		await manager.saveSettings();
		await manager.flush();
		expect(writtenPaths).toEqual([]);

		// Advance 1 more minute (>=10m) -> updates data.json.bak once with previous healthy snapshot
		currentTime += 60 * 1000;
		loaded.defaultGoal = 2000;
		await manager.saveSettings();
		await manager.flush();
		expect(writtenPaths).toEqual([backupPath]);
		expect(JSON.parse(files.get(backupPath)!).defaultGoal).toBe(1900);

		// Immediate save 5s later -> throttled again
		writtenPaths.length = 0;
		currentTime += 5 * 1000;
		loaded.defaultGoal = 2100;
		await manager.saveSettings();
		await manager.flush();
		expect(writtenPaths).toEqual([]);
	});

	it('self-heals an all-zero data.json.bak during healthy startup', async () => {
		const relDir = '.obsidian/plugins/webnovel-assistant';
		const dataPath = `${relDir}/data.json`;
		const backupPath = `${relDir}/data.json.bak`;

		const healthy = cloneDefaults();
		healthy.defaultGoal = 5500;
		healthy.historyData = { '2026-12-26': { focusMs: 3000, slackMs: 0, addedWords: 1200 } };

		const files = new Map<string, string>([
			[dataPath, JSON.stringify(healthy)],
			[backupPath, '\0'.repeat(1024)]
		]);
		const adapter = createInMemoryAdapter(files);
		const plugin = {
			app: { vault: { adapter, configDir: '.obsidian' } },
			manifest: { dir: relDir, id: 'webnovel-assistant' },
			loadData: async () => JSON.parse(files.get(dataPath) ?? 'null'),
			saveData: vi.fn().mockResolvedValue(undefined)
		};

		const manager = new SettingsManager(plugin as never, cloneDefaults());
		await manager.loadSettings();
		await flushMicrotasks(20);

		const repaired = JSON.parse(files.get(backupPath)!) as { defaultGoal: number };
		expect(repaired.defaultGoal).toBe(5500);
	});

	it('preserves expanded settings sections across display() refreshes and clears them on hide()', () => {
		const fakeTab = {
			expandedSections: new Set<string>(['obs::snapshots']),
			renderSettings: vi.fn(),
			cleanupSearchInputListeners: vi.fn(),
			clearSearchHighlight: vi.fn(),
			searchQuery: 'foo',
			isSearchComposing: true,
			searchComponent: null,
			searchResultsRegionEl: null,
		};

		AccurateCountSettingTab.prototype.display.call(fakeTab);
		expect(fakeTab.renderSettings).toHaveBeenCalledTimes(1);
		expect(fakeTab.expandedSections.has('obs::snapshots')).toBe(true);

		AccurateCountSettingTab.prototype.hide.call(fakeTab);
		expect(fakeTab.expandedSections.size).toBe(0);
	});
});
