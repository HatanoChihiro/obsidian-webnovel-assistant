import { describe, it, expect, vi } from 'vitest';
import { SettingsManager } from '../../src/core/SettingsManager';
import { DEFAULT_SETTINGS } from '../../src/constants';
import { CloudDataSyncService } from '../../src/services/cloud/CloudDataSyncService';
import type { CloudDataBackupService } from '../../src/services/cloud/CloudDataBackupService';
import type { CloudSnapshotService } from '../../src/services/cloud/CloudSnapshotService';
import type { App } from 'obsidian';
import type { AccurateCountSettings } from '../../src/types/settings';
import { DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS } from '../../src/types/cloudSnapshot';

function createSettingsManagerWithFs(nowRef: { value: number }) {
	const files = new Map<string, string>();
	const pluginDir = '.obsidian/plugins/webnovel-assistant';
	files.set(`${pluginDir}/data.json`, JSON.stringify(DEFAULT_SETTINGS));

	const adapter = {
		exists: vi.fn(async (p: string) => files.has(p)),
		read: vi.fn(async (p: string) => files.get(p) ?? ''),
		write: vi.fn(async (p: string, content: string) => {
			files.set(p, content);
		}),
		remove: vi.fn(async (p: string) => {
			files.delete(p);
		}),
		list: vi.fn(async (dir: string) => {
			const prefix = `${dir.replace(/\/+$/, '')}/`;
			return {
				files: Array.from(files.keys()).filter(k => k.startsWith(prefix)),
				folders: [],
			};
		}),
	};

	const plugin = {
		app: {
			vault: {
				configDir: '.obsidian',
				adapter,
			},
		},
		manifest: {
			dir: pluginDir,
			id: 'webnovel-assistant',
		},
		loadData: vi.fn(async () => JSON.parse(JSON.stringify(DEFAULT_SETTINGS))),
		saveData: vi.fn(async (data: unknown) => {
			files.set(`${pluginDir}/data.json`, JSON.stringify(data));
		}),
	};

	const manager = new SettingsManager(plugin as never, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), {
		now: () => nowRef.value,
	});

	return { manager, files, pluginDir, adapter };
}

describe('Cloud data sync rescue backup cleanup & rotation', () => {
	it('rotates manual cloud-restore rescue backups to keep latest 3 while preserving data.json.bak', async () => {
		const nowRef = { value: 1_700_000_000_000 };
		const { manager, files, pluginDir } = createSettingsManagerWithFs(nowRef);
		await manager.loadSettings();

		for (let i = 1; i <= 5; i++) {
			nowRef.value += 1000;
			await manager.writeLocalRescueBackup('cloud-restore');
		}

		const restoreBaks = Array.from(files.keys())
			.filter(k => k.startsWith(`${pluginDir}/data.json.cloud-restore-`) && k.endsWith('.bak'))
			.sort();
		expect(restoreBaks).toHaveLength(3);
		expect(restoreBaks[0]).toContain(String(1_700_000_003_000));
		expect(restoreBaks[2]).toContain(String(1_700_000_005_000));
		expect(files.has(`${pluginDir}/data.json.bak`)).toBe(true);
		expect(files.has(`${pluginDir}/data.json`)).toBe(true);
	});

	it('removes temporary cloud-data-sync rescue backups after successful sync and keeps them on write failure', async () => {
		const nowRef = { value: 1_700_000_000_000 };
		const { manager, files, pluginDir } = createSettingsManagerWithFs(nowRef);
		const loaded = await manager.loadSettings();

		// 模拟历史堆积的旧 cloud-data-sync 救援备份
		files.set(`${pluginDir}/data.json.cloud-data-sync-1699999990000.bak`, '{}');
		files.set(`${pluginDir}/data.json.cloud-data-sync-1699999995000.bak`, '{}');

		const localStorageMap = new Map<string, unknown>();
		const app = {
			vault: { configDir: '.obsidian' },
			loadLocalStorage: (k: string) => localStorageMap.get(k) ?? null,
			saveLocalStorage: (k: string, v: unknown) => localStorageMap.set(k, v),
		} as unknown as App;

		let shouldFailWrite = false;
		const backupPayload = {
			version: 1,
			createdAt: nowRef.value + 10_000,
			deviceId: 'remote-dev',
			pluginVersion: '4.3.7',
			historyData: {
				'2026-12-31': {
					dailyTotal: 1500,
					hourly: { '10': 1500 },
				},
			},
			notesData: [],
			settingsData: {},
		};

		const mockBackupService = {
			listBackups: vi.fn(async () => [{
				objectKey: 'backups/1700000010000_remote.bak.wnc1',
				ts: nowRef.value + 10_000,
				deviceTag: 'remote',
				historyDays: 1,
				notesCount: 0,
				coreDocsCount: 0,
				size: 512,
			}]),
			readBackupPayload: vi.fn(async () => backupPayload),
		} as unknown as CloudDataBackupService;

		const mockSnapshotService = {
			getAvailability: () => ({ ok: true }),
			getCloudS3Settings: () => ({ ...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS }),
		} as unknown as CloudSnapshotService;

		const syncService = new CloudDataSyncService({
			app,
			cloudSnapshotService: mockSnapshotService,
			cloudDataBackupService: mockBackupService,
			getSnapshotSettings: () => loaded.snapshot,
			getSettings: () => loaded as AccurateCountSettings,
			isSettingsHealthy: () => manager.isHealthy(),
			writeLocalRescueBackup: (tag?: string) => manager.writeLocalRescueBackup(tag),
			cleanupLocalRescueBackups: (tag: string, keepLatest?: number) =>
				manager.pruneLocalRescueBackups(tag, keepLatest),
			applySyncedData: async (patch) => {
				if (shouldFailWrite) {
					throw new Error('Disk write failed');
				}
				if (patch.historyData) {
					loaded.historyData = patch.historyData;
				}
			},
			now: () => nowRef.value,
		});

		syncService.setConfig({ enabled: true, syncHistory: true, syncNotes: false, syncCoreDocs: false, syncOtherDocs: false });

		// 1. 写入失败时：必须保留救援备份，绝不误删
		shouldFailWrite = true;
		nowRef.value += 1000;
		await expect(syncService.syncLatestBackup({ autoApplySafe: true })).rejects.toThrow('Disk write failed');
		const baksAfterFailure = Array.from(files.keys()).filter(k =>
			k.startsWith(`${pluginDir}/data.json.cloud-data-sync-`) && k.endsWith('.bak')
		);
		expect(baksAfterFailure.length).toBe(3);

		// 2. 写入成功后：自动清掉本次与历史堆积的所有 cloud-data-sync-*.bak，同时保留 data.json.bak
		shouldFailWrite = false;
		nowRef.value += 1000;
		const res = await syncService.syncLatestBackup({ autoApplySafe: true });
		expect(res.historyDaysMerged).toBe(1);

		const baksAfterSuccess = Array.from(files.keys()).filter(k =>
			k.startsWith(`${pluginDir}/data.json.cloud-data-sync-`) && k.endsWith('.bak')
		);
		expect(baksAfterSuccess).toHaveLength(0);
		expect(files.has(`${pluginDir}/data.json.bak`)).toBe(true);
		expect(files.has(`${pluginDir}/data.json`)).toBe(true);
	});
});
