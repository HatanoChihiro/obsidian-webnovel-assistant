import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	CloudDataBackupService,
	buildCloudBackupObjectKey,
	isCloudBackupCoreDoc,
	isCloudBackupProofreadingDictDoc,
	parseCloudBackupObjectKey,
	sanitizeSettingsForCloudBackup,
	shouldIncludeInCloudBackupCoreDocs,
	type CloudBackupRestorePatch,
} from '../../src/services/cloud/CloudDataBackupService';
import { CloudSnapshotService } from '../../src/services/cloud/CloudSnapshotService';
import { LocalCredentialStore } from '../../src/services/cloud/LocalCredentialStore';
import { S3StorageAdapter } from '../../src/services/cloud/S3StorageAdapter';
import { DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS, type CloudS3ResolvedConfig } from '../../src/types/cloudSnapshot';
import type { AccurateCountSettings, SnapshotSettings } from '../../src/types/settings';
import { DEFAULT_SETTINGS } from '../../src/constants';

function createInMemoryS3Factory() {
	const store = new Map<string, Uint8Array>();
	const stats = { puts: 0, gets: 0, deletes: 0 };

	const factory = (config: CloudS3ResolvedConfig): S3StorageAdapter => {
		const adapter = new S3StorageAdapter(config);
		vi.spyOn(adapter, 'testConnection').mockResolvedValue({ ok: true, status: 200 });
		vi.spyOn(adapter, 'putObject').mockImplementation(async (key, body) => {
			stats.puts += 1;
			const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
			store.set(key, bytes);
			return { etag: 'mock-etag' };
		});
		vi.spyOn(adapter, 'getObject').mockImplementation(async (key) => {
			stats.gets += 1;
			const data = store.get(key);
			return data ? { data: new Uint8Array(data), etag: 'mock-etag' } : null;
		});
		vi.spyOn(adapter, 'listAllObjects').mockImplementation(async (prefix = '') => {
			const objects: Array<{ key: string; size: number; lastModified: number }> = [];
			for (const [k, v] of store.entries()) {
				if (!prefix || k.startsWith(prefix)) {
					objects.push({ key: k, size: v.byteLength, lastModified: 1 });
				}
			}
			return objects;
		});
		vi.spyOn(adapter, 'deleteObjects').mockImplementation(async (keys) => {
			stats.deletes += keys.length;
			for (const k of keys) store.delete(k);
		});
		return adapter;
	};

	return { store, stats, factory };
}

function makeVaultApp(initialFiles?: Map<string, string>) {
	const files = initialFiles ?? new Map<string, string>();
	const folders = new Set<string>();
	const local = new Map<string, unknown>();

	const appLike = {
		vault: {
			getAbstractFileByPath: (p: string) => {
				if (files.has(p)) {
					const name = p.split('/').pop() ?? '';
					return Object.assign(new TFile(), { path: p, name, extension: 'md', basename: name.replace(/\.md$/, '') });
				}
				if (folders.has(p)) {
					return { path: p };
				}
				return null;
			},
			createFolder: async (p: string) => {
				folders.add(p);
			},
			create: async (p: string, content: string) => {
				files.set(p, content);
				return Object.assign(new TFile(), { path: p });
			},
		},
		loadLocalStorage: (k: string) => local.get(k) ?? null,
		saveLocalStorage: (k: string, v: unknown) => {
			if (v === null || v === undefined) local.delete(k);
			else local.set(k, v);
		},
	};

	return { app: appLike as unknown as App, files };
}

function makeSettings(snapshot: SnapshotSettings): AccurateCountSettings {
	return {
		...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as AccurateCountSettings,
		defaultGoal: 3500,
		snapshot,
		historyData: {
			'2026-12-25': { focusMs: 120_000, slackMs: 5_000, addedWords: 1200 },
		},
		notesData: [
			{
				id: 'note-1',
				content: '重要便签内容',
				top: '10px',
				left: '10px',
				width: '200px',
				height: '150px',
				color: '#fff',
				isEditing: false,
			},
		],
		_savedImmersiveLayout: '{"left":1}',
	};
}

describe('CloudDataBackupService', () => {
	it('builds and parses backup object keys safely', () => {
		const key = buildCloudBackupObjectKey(1735090000123, 'pc-01_dev', 12, 3, 4);
		expect(key).toBe('backups/1735090000123_pc01dev_12d_3n_4f.backup.wnc1');
		expect(parseCloudBackupObjectKey(key, 512)).toEqual({
			objectKey: key,
			ts: 1735090000123,
			deviceTag: 'pc01dev',
			historyDays: 12,
			notesCount: 3,
			coreDocsCount: 4,
			size: 512,
		});
		expect(parseCloudBackupObjectKey('backups/invalid.backup.wnc1')).toBeNull();
		expect(parseCloudBackupObjectKey('other/1735090000123_pc_1d_1n_0f.backup.wnc1')).toBeNull();
	});

	it('identifies functional docs, nested lore files, and single-file lore docs as core backup docs', () => {
		const candidates = {
			functionalNames: new Set(['作品信息', '伏笔', '时间线', '限时任务']),
			loreNames: new Set(['设定', 'Lore']),
		};

		expect(isCloudBackupCoreDoc('BookA/伏笔.md', '伏笔', candidates)).toBe(true);
		expect(isCloudBackupCoreDoc('BookB/作品信息.md', '作品信息', candidates)).toBe(true);
		expect(isCloudBackupCoreDoc('BookA/设定/人物/林舟.md', '林舟', candidates)).toBe(true);
		expect(isCloudBackupCoreDoc('BookA/设定/系列/世界观.md', '世界观', candidates)).toBe(true);
		expect(isCloudBackupCoreDoc('BookA/Lore/magic.md', 'magic', candidates)).toBe(true);
		expect(isCloudBackupCoreDoc('BookA/设定.md', '设定', candidates)).toBe(true);
		expect(isCloudBackupCoreDoc('设定/全局设定.md', '全局设定', candidates)).toBe(true);
		expect(isCloudBackupCoreDoc('BookA/第1章.md', '第1章', candidates)).toBe(false);
	});

	it('identifies custom proofreading dictionaries inside exact paths and workspace default folders', () => {
		expect(
			isCloudBackupProofreadingDictDoc('MyDicts/Custom/错词.md', {
				exactPaths: new Set(['MyDicts/Custom']),
			})
		).toBe(true);
		expect(
			isCloudBackupProofreadingDictDoc('MyDicts/Custom/sub/方言.md', {
				exactPaths: new Set(['MyDicts/Custom/']),
			})
		).toBe(true);
		expect(
			isCloudBackupProofreadingDictDoc('校对词典/敏感词.md', {
				exactPaths: new Set(['校对词典']),
			})
		).toBe(true);
		expect(
			isCloudBackupProofreadingDictDoc('Archive/校对词典/old.md', {
				exactPaths: new Set(['校对词典']),
			})
		).toBe(false);
		expect(
			isCloudBackupProofreadingDictDoc('校对词典.md', {
				exactPaths: new Set(['校对词典']),
				folderNames: new Set(['校对词典', 'Proofreading Dictionaries']),
			})
		).toBe(false);
		expect(
			isCloudBackupProofreadingDictDoc('BookA/第1章.md', {
				exactPaths: new Set(['MyDicts/Custom']),
				folderNames: new Set(['校对词典', 'Proofreading Dictionaries']),
			})
		).toBe(false);

		const candidates = {
			functionalNames: new Set(['作品信息', '伏笔', '时间线', '限时任务']),
			loreNames: new Set(['设定', 'Lore']),
			dictExactPaths: new Set(['MyDicts']),
			dictFolderNames: new Set(['校对词典', 'Proofreading Dictionaries']),
		};
		expect(shouldIncludeInCloudBackupCoreDocs('MyDicts/错词.md', '错词', false, candidates)).toBe(true);
		expect(shouldIncludeInCloudBackupCoreDocs('Archive/校对词典/old.md', 'old', false, {
			...candidates,
			dictExactPaths: new Set(['校对词典']),
		})).toBe(false);
		expect(shouldIncludeInCloudBackupCoreDocs('BookA/Proofreading Dictionaries/Typos.md', 'Typos', true, candidates)).toBe(true);
		expect(shouldIncludeInCloudBackupCoreDocs('BookA/校对词典/近义词.md', '近义词', true, candidates)).toBe(true);
		expect(shouldIncludeInCloudBackupCoreDocs('Other/设定/人物.md', '人物', false, candidates)).toBe(false);
		expect(shouldIncludeInCloudBackupCoreDocs('Other/第1章.md', '第1章', false, candidates)).toBe(false);
	});

	it('strips sensitive and transient fields in sanitizeSettingsForCloudBackup', () => {
		const settings = makeSettings({
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: 'https://fns.example.com', vaultName: 'v', apiToken: 'secret-token' },
			cloudS3: { ...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS },
		});

		const sanitized = sanitizeSettingsForCloudBackup(settings);
		expect('historyData' in sanitized).toBe(false);
		expect('notesData' in sanitized).toBe(false);
		expect('_savedImmersiveLayout' in sanitized).toBe(false);
		const fns = (sanitized.snapshot as Record<string, unknown>).fastNoteSync as Record<string, unknown>;
		expect('apiToken' in fns).toBe(false);
		expect(fns.serverUrl).toBe('https://fns.example.com');
	});

	it('refuses to upload backup when settings are unhealthy', async () => {
		const { app } = makeVaultApp();
		const creds = new LocalCredentialStore(app);
		creds.saveCloudS3Credentials({ accessKeyId: 'ak', secretAccessKey: 'sk', encryptionPassphrase: 'pw' });
		const snapshotSettings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				endpoint: 'https://acc.r2.cloudflarestorage.com',
				bucket: 'b',
				encryptEnabled: true,
			},
		};
		const s3 = createInMemoryS3Factory();
		const cloudSnap = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => snapshotSettings,
			getDeviceId: () => 'pc',
			createAdapter: s3.factory,
		});
		const backup = new CloudDataBackupService({
			app,
			cloudSnapshotService: cloudSnap,
			getPluginVersion: () => '4.3.6',
			getDeviceId: () => 'pc',
			getSettings: () => makeSettings(snapshotSettings),
			isSettingsHealthy: () => false,
			writeLocalRescueBackup: async () => 'rescue.bak',
			applyRestoredData: async () => undefined,
		});

		await expect(backup.createBackupNow()).rejects.toThrow(/healthy/i);
		expect(s3.stats.puts).toBe(0);
	});

	it('deduplicates unchanged backups, enforces maxBackups, and isolates selective restores with rescue backup', async () => {
		let nowMs = 1_735_000_000_000;
		const { app, files } = makeVaultApp(new Map([['BookA/伏笔.md', '原始伏笔文件']]));
		const creds = new LocalCredentialStore(app);
		creds.saveCloudS3Credentials({ accessKeyId: 'ak', secretAccessKey: 'sk', encryptionPassphrase: 'pw' });
		const snapshotSettings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				endpoint: 'https://acc.r2.cloudflarestorage.com',
				bucket: 'b',
				encryptEnabled: true,
				maxBackups: 2,
				backupIncludeCoreDocs: true,
			},
		};
		let currentSettings = makeSettings(snapshotSettings);
		const s3 = createInMemoryS3Factory();
		const rescueCalls: string[] = [];
		const appliedPatches: CloudBackupRestorePatch[] = [];

		const cloudSnap = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => snapshotSettings,
			getDeviceId: () => 'pc-1',
			createAdapter: s3.factory,
			now: () => nowMs,
		});
		const backup = new CloudDataBackupService({
			app,
			cloudSnapshotService: cloudSnap,
			getPluginVersion: () => '4.3.6',
			getDeviceId: () => 'pc-1',
			getSettings: () => currentSettings,
			isSettingsHealthy: () => true,
			writeLocalRescueBackup: async (tag) => {
				const path = `.obsidian/plugins/web-novel-assistant/data.json.${tag}.bak`;
				rescueCalls.push(path);
				return path;
			},
			applyRestoredData: async (patch) => {
				appliedPatches.push(patch);
			},
			collectCoreDocs: async () => [
				{ path: 'BookA/伏笔.md', content: '备份时刻的伏笔内容' },
				{ path: 'CustomDicts/错词.md', content: '| 错词 | 正词 |' },
			],
			now: () => nowMs,
		});

		// 首次备份
		const b1 = await backup.createBackupNow();
		expect(b1.uploaded).toBe(true);
		expect(b1.meta?.historyDays).toBe(1);
		expect(b1.meta?.notesCount).toBe(1);
		expect(b1.meta?.coreDocsCount).toBe(2);

		// 内容未变自动跳过
		const b1Dup = await backup.createBackupNow();
		expect(b1Dup).toEqual({ uploaded: false, skippedUnchanged: true });

		// 强制上传 2 次触发 maxBackups=2 清理
		nowMs += 60_000;
		const b2 = await backup.createBackupNow({ force: true });
		expect(b2.uploaded).toBe(true);
		nowMs += 60_000;
		const b3 = await backup.createBackupNow({ force: true });
		expect(b3.uploaded).toBe(true);

		const list = await backup.listBackups();
		expect(list.length).toBe(2);
		expect(list[0].objectKey).toBe(b3.meta?.objectKey);

		// 仅勾选恢复便签：不应包含 historyData 与 settingsData
		const resNotes = await backup.restoreBackup(list[0].objectKey, {
			restoreHistory: false,
			restoreNotes: true,
			restoreSettings: false,
			exportCoreDocs: false,
		});
		expect(resNotes.rescueBackupPath).toBeTruthy();
		expect(rescueCalls.length).toBe(1);
		expect(appliedPatches[0].notesData?.length).toBe(1);
		expect(appliedPatches[0].historyData).toBeUndefined();
		expect(appliedPatches[0].settingsData).toBeUndefined();

		// 仅勾选恢复统计 + 导出核心文档副本（原文件完好无损）
		const resHistory = await backup.restoreBackup(list[0].objectKey, {
			restoreHistory: true,
			restoreNotes: false,
			restoreSettings: false,
			exportCoreDocs: true,
		});
		expect(resHistory.restoredHistoryDays).toBe(1);
		expect(appliedPatches[1].historyData).toBeDefined();
		expect(appliedPatches[1].notesData).toBeUndefined();
		expect(appliedPatches[1].settingsData).toBeUndefined();
		expect(resHistory.exportedCoreDocPaths.length).toBe(2);
		expect(files.get('BookA/伏笔.md')).toBe('原始伏笔文件');
		expect(resHistory.exportedCoreDocPaths[0]).toMatch(/^_cloud-backup-restore-.*\/BookA\/伏笔\.md$/);
		expect(resHistory.exportedCoreDocPaths[1]).toMatch(/^_cloud-backup-restore-.*\/CustomDicts\/错词\.md$/);
		expect(files.get(resHistory.exportedCoreDocPaths[0])).toBe('备份时刻的伏笔内容');
		expect(files.get(resHistory.exportedCoreDocPaths[1])).toBe('| 错词 | 正词 |');

		// 更改当前设置验证后续失败救援备份中止恢复
		currentSettings = { ...currentSettings, defaultGoal: 9999 };
		const failingBackup = new CloudDataBackupService({
			app,
			cloudSnapshotService: cloudSnap,
			getPluginVersion: () => '4.3.6',
			getDeviceId: () => 'pc-1',
			getSettings: () => currentSettings,
			isSettingsHealthy: () => true,
			writeLocalRescueBackup: async () => {
				throw new Error('Disk full');
			},
			applyRestoredData: async () => {
				throw new Error('Should not be called when rescue backup fails');
			},
		});
		await expect(
			failingBackup.restoreBackup(list[0].objectKey, {
				restoreHistory: true,
				restoreNotes: false,
				restoreSettings: false,
				exportCoreDocs: false,
			})
		).rejects.toThrow('Disk full');

		await backup.destroy();
		await cloudSnap.destroy();
	});
});
