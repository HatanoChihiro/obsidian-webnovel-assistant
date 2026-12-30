import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { TFile } from 'obsidian';
import {
	buildCloudBackupObjectKey,
	CloudDataBackupService,
	parseCloudBackupObjectKey,
	shouldIncludeInCloudBackupOtherDocs,
} from '../../src/services/cloud/CloudDataBackupService';
import {
	CloudDataSyncService,
	CLOUD_DATA_SYNC_STATE_KEY,
} from '../../src/services/cloud/CloudDataSyncService';
import { CloudSnapshotService } from '../../src/services/cloud/CloudSnapshotService';
import { LocalCredentialStore } from '../../src/services/cloud/LocalCredentialStore';
import type { CloudStorageAdapter } from '../../src/services/cloud/CloudStorageAdapter';
import {
	DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
	type CloudBackupCoreDoc,
	type CloudListResult,
	type CloudObjectMeta,
	type CloudS3SnapshotSettings,
} from '../../src/types/cloudSnapshot';
import type { AccurateCountSettings } from '../../src/types/settings';

vi.mock('obsidian', async (importOriginal) => {
	const actual = await importOriginal<typeof import('obsidian')>();
	class MockTFile {
		extension = 'md';
		basename: string;
		stat = { size: 0, mtime: 0, ctime: 0 };
		constructor(public path: string) {
			const fileName = path.split('/').pop() ?? path;
			this.basename = fileName.replace(/\.md$/i, '');
		}
	}
	return {
		...actual,
		TFile: MockTFile,
	};
});

function createInMemoryAdapter(): CloudStorageAdapter & { store: Map<string, Uint8Array> } {
	const store = new Map<string, Uint8Array>();
	const toBytes = (body: Uint8Array | string): Uint8Array =>
		typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);

	return {
		store,
		async testConnection() {
			return { ok: true };
		},
		async putObject(key: string, body: Uint8Array | string) {
			store.set(key, toBytes(body));
			return { etag: `"etag-${key}"` };
		},
		async getObject(key: string) {
			const data = store.get(key);
			return data ? { data: new Uint8Array(data) } : null;
		},
		async headObject(key: string) {
			const data = store.get(key);
			return data ? { exists: true, size: data.byteLength } : { exists: false };
		},
		async listObjects(prefix = ''): Promise<CloudListResult> {
			const objects: CloudObjectMeta[] = [];
			for (const [key, data] of store.entries()) {
				if (key.startsWith(prefix)) {
					objects.push({ key, size: data.byteLength, lastModified: 1 });
				}
			}
			return { objects, isTruncated: false };
		},
		async listAllObjects(prefix = ''): Promise<CloudObjectMeta[]> {
			const res = await this.listObjects(prefix);
			return res.objects;
		},
		async deleteObject(key: string) {
			store.delete(key);
		},
		async deleteObjects(keys: readonly string[]) {
			for (const key of keys) store.delete(key);
		},
	};
}

function createFakeVault(initialFiles: Record<string, string>) {
	const contents = new Map<string, string>(Object.entries(initialFiles));
	const fileObjs = new Map<string, TFile>();
	const ensureFileObj = (path: string): TFile => {
		let obj = fileObjs.get(path);
		if (!obj) {
			obj = new (TFile as unknown as new (p: string) => TFile)(path);
			fileObjs.set(path, obj);
		}
		return obj;
	};
	for (const path of contents.keys()) {
		ensureFileObj(path);
	}
	const vault = {
		configDir: '.obsidian',
		getAbstractFileByPath: (path: string) => (contents.has(path) ? ensureFileObj(path) : null),
		getMarkdownFiles: () => Array.from(contents.keys()).map(ensureFileObj),
		read: vi.fn(async (file: TFile) => contents.get(file.path) ?? ''),
		create: vi.fn(async (path: string, data: string) => {
			contents.set(path, data);
			return ensureFileObj(path);
		}),
		modify: vi.fn(async (file: TFile, data: string) => {
			contents.set(file.path, data);
		}),
		createFolder: vi.fn(async () => undefined),
	};
	return { contents, vault };
}

function createCloudStack(options: {
	adapter: CloudStorageAdapter;
	files: Record<string, string>;
	cloudSettings?: Partial<CloudS3SnapshotSettings>;
	collectCoreDocs?: () => Promise<CloudBackupCoreDoc[]>;
	collectOtherDocs?: () => Promise<CloudBackupCoreDoc[]>;
	nowRef?: { value: number };
	deviceId?: string;
}) {
	const nowRef = options.nowRef ?? { value: 1_735_000_000_000 };
	const local = new Map<string, unknown>();
	const { contents, vault } = createFakeVault(options.files);
	const app = {
		vault,
		loadLocalStorage: (k: string) => local.get(k),
		saveLocalStorage: (k: string, v: unknown) => {
			if (v === null || v === undefined) local.delete(k);
			else local.set(k, v);
		},
	} as unknown as App;

	const settings = {
		historyData: {
			'2026-12-01': { focusMs: 1000, slackMs: 0, addedWords: 500 },
		},
		notesData: [],
		snapshot: {
			provider: 'cloud-s3' as const,
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				mode: 'custom-s3' as const,
				endpoint: 'https://s3.example.com',
				bucket: 'fiction-bucket',
				prefix: 'vault-a',
				encryptEnabled: false,
				autoBackupEnabled: true,
				backupIncludeCoreDocs: true,
				backupIncludeOtherDocs: true,
				...options.cloudSettings,
			},
		},
	} as unknown as AccurateCountSettings;

	const credStore = new LocalCredentialStore(app);
	credStore.saveCloudS3Credentials({
		accessKeyId: 'ak',
		secretAccessKey: 'sk',
		encryptionPassphrase: '',
	});

	const snapshotService = new CloudSnapshotService({
		app,
		credentialStore: credStore,
		getSnapshotSettings: () => settings.snapshot,
		getDeviceId: () => options.deviceId ?? 'dev-1',
		countWords: (s) => s.length,
		createAdapter: () => options.adapter,
		now: () => nowRef.value,
	});
	const markChapterSyncedSpy = vi.spyOn(snapshotService, 'markChapterSyncedFromCloud').mockResolvedValue(undefined);

	const backupService = new CloudDataBackupService({
		app,
		cloudSnapshotService: snapshotService,
		getPluginVersion: () => '4.3.6',
		getDeviceId: () => options.deviceId ?? 'dev-1',
		getSettings: () => settings,
		isSettingsHealthy: () => true,
		writeLocalRescueBackup: vi.fn(async () => '_rescue.json'),
		applyRestoredData: vi.fn(async () => undefined),
		collectCoreDocs: options.collectCoreDocs,
		collectOtherDocs: options.collectOtherDocs,
		now: () => nowRef.value,
	});

	const syncService = new CloudDataSyncService({
		app,
		cloudSnapshotService: snapshotService,
		cloudDataBackupService: backupService,
		getSnapshotSettings: () => settings.snapshot,
		getSettings: () => settings,
		isSettingsHealthy: () => true,
		writeLocalRescueBackup: vi.fn(async () => '_rescue.json'),
		applySyncedData: vi.fn(async () => undefined),
		now: () => nowRef.value,
	});

	backupService.setOnBackupUploadedHook(info => syncService.recordLocalBackupUploaded(info));

	return {
		app,
		contents,
		vault,
		local,
		settings,
		nowRef,
		snapshotService,
		backupService,
		syncService,
		markChapterSyncedSpy,
	};
}

describe('cloud otherDocs backup and sync', () => {
	it('classifies other workspace markdown docs strictly without overlapping chapters, core docs, or system paths', () => {
		const base = {
			isInWorkspace: true,
			isChapterDoc: false,
			isCoreDoc: false,
			homepagePath: 'BookA/创作主页.md',
			configDir: '.obsidian',
		};

		expect(shouldIncludeInCloudBackupOtherDocs('BookA/大纲/卷一细纲.md', '卷一细纲', base)).toBe(true);
		expect(shouldIncludeInCloudBackupOtherDocs('BookA/灵感笔记.md', '灵感笔记', base)).toBe(true);

		expect(shouldIncludeInCloudBackupOtherDocs('Outside/草稿.md', '草稿', { ...base, isInWorkspace: false })).toBe(false);
		expect(shouldIncludeInCloudBackupOtherDocs('BookA/第001章.md', '第001章', { ...base, isChapterDoc: true })).toBe(false);
		expect(shouldIncludeInCloudBackupOtherDocs('BookA/伏笔.md', '伏笔', { ...base, isCoreDoc: true })).toBe(false);
		expect(shouldIncludeInCloudBackupOtherDocs('.obsidian/plugins/note.md', 'note', base)).toBe(false);
		expect(shouldIncludeInCloudBackupOtherDocs('_cloud-backup-restore-20261228-100000/BookA/细纲.md', '细纲', base)).toBe(false);
		expect(shouldIncludeInCloudBackupOtherDocs('BookA/卷一_合并章节.md', '卷一_合并章节', base)).toBe(false);
		expect(shouldIncludeInCloudBackupOtherDocs('BookA/创作主页.md', '创作主页', base)).toBe(false);
	});

	it('encodes and parses optional otherDocs suffix while preserving legacy backup object keys', () => {
		const legacyKey = buildCloudBackupObjectKey(1735090000123, 'pc-1', 10, 2, 3);
		expect(legacyKey).toBe('backups/1735090000123_pc1_10d_2n_3f.backup.wnc1');
		expect(parseCloudBackupObjectKey(legacyKey, 256)).toEqual({
			objectKey: legacyKey,
			ts: 1735090000123,
			deviceTag: 'pc1',
			historyDays: 10,
			notesCount: 2,
			coreDocsCount: 3,
			size: 256,
		});

		const withOtherKey = buildCloudBackupObjectKey(1735090000123, 'pc-1', 10, 2, 3, 7);
		expect(withOtherKey).toBe('backups/1735090000123_pc1_10d_2n_3f_7o.backup.wnc1');
		expect(parseCloudBackupObjectKey(withOtherKey, 512)).toEqual({
			objectKey: withOtherKey,
			ts: 1735090000123,
			deviceTag: 'pc1',
			historyDays: 10,
			notesCount: 2,
			coreDocsCount: 3,
			otherDocsCount: 7,
			size: 512,
		});
	});

	it('backs up otherDocs when enabled, skips when disabled, deduplicates unchanged, and exports separate copies on restore', async () => {
		const adapter = createInMemoryAdapter();
		const otherDocContent = { value: '第一版细纲' };
		const collectOtherDocs = vi.fn(async () => [
			{ path: 'BookA/细纲/卷一.md', content: otherDocContent.value },
		]);
		const collectCoreDocs = vi.fn(async () => [
			{ path: 'BookA/伏笔.md', content: '伏笔原文' },
		]);

		const stackDisabled = createCloudStack({
			adapter,
			files: {},
			cloudSettings: { backupIncludeOtherDocs: false },
			collectCoreDocs,
			collectOtherDocs,
		});
		const disabledRes = await stackDisabled.backupService.createBackupNow({ force: true });
		expect(disabledRes.uploaded).toBe(true);
		expect(disabledRes.meta?.otherDocsCount).toBeUndefined();
		expect(collectOtherDocs).not.toHaveBeenCalled();

		const stack = createCloudStack({
			adapter,
			files: { 'BookA/细纲/卷一.md': '本地当前版本' },
			cloudSettings: { backupIncludeOtherDocs: true },
			collectCoreDocs,
			collectOtherDocs,
		});
		const b1 = await stack.backupService.createBackupNow({ force: true });
		expect(b1.uploaded).toBe(true);
		expect(b1.meta?.otherDocsCount).toBe(1);
		expect(b1.meta?.objectKey).toContain('_1f_1o.backup.wnc1');

		const b1Dup = await stack.backupService.createBackupNow();
		expect(b1Dup).toEqual({ uploaded: false, skippedUnchanged: true });

		otherDocContent.value = '第二版细纲';
		stack.nowRef.value += 1000;
		const b2 = await stack.backupService.createBackupNow();
		expect(b2.uploaded).toBe(true);
		expect(b2.meta?.otherDocsCount).toBe(1);

		const restoreRes = await stack.backupService.restoreBackup(b2.meta!.objectKey, {
			restoreHistory: false,
			restoreNotes: false,
			restoreSettings: false,
			exportCoreDocs: true,
			exportOtherDocs: true,
		});
		expect(restoreRes.exportedCoreDocPaths.length).toBe(1);
		expect(restoreRes.exportedOtherDocPaths?.length).toBe(1);
		expect(restoreRes.exportedOtherDocPaths?.[0]).toMatch(/^_cloud-backup-restore-.*\/BookA\/细纲\/卷一\.md$/);
		expect(stack.contents.get(restoreRes.exportedOtherDocPaths![0])).toBe('第二版细纲');
		expect(stack.contents.get('BookA/细纲/卷一.md')).toBe('本地当前版本');
	});

	it('syncs otherDocs safely, isolates baselines from coreDocs, handles conflicts without auto-deleting, and suppresses echo', async () => {
		const adapter = createInMemoryAdapter();
		const nowRef = { value: 1_735_000_000_000 };

		const docsA: CloudBackupCoreDoc[] = [
			{ path: 'BookA/细纲/卷一.md', content: '云端初版细纲' },
		];
		const deviceA = createCloudStack({
			adapter,
			files: { 'BookA/细纲/卷一.md': '云端初版细纲' },
			nowRef,
			deviceId: 'dev-a',
			collectOtherDocs: async () => docsA,
		});
		deviceA.syncService.setConfig({ enabled: true, syncHistory: false, syncNotes: false, syncCoreDocs: false, syncOtherDocs: true });
		await deviceA.backupService.createBackupNow({ force: true });

		// Verify deviceA recorded baseline & backup key to suppress echo conflicts
		const stateA = JSON.parse(String(deviceA.local.get(CLOUD_DATA_SYNC_STATE_KEY)));
		expect(stateA.otherDocsBaseline['BookA/细纲/卷一.md']).toBeTruthy();
		expect(stateA.lastSyncedBackupKeyByCategory.otherDocs).toBeTruthy();

		// Device B: starts with no local other doc and an unrelated local file (must never be auto-deleted)
		const deviceB = createCloudStack({
			adapter,
			files: { 'BookA/本地独有灵感.md': '保留我' },
			nowRef,
			deviceId: 'dev-b',
			collectOtherDocs: async () => [],
		});
		deviceB.syncService.setConfig({ enabled: true, syncHistory: false, syncNotes: false, syncCoreDocs: false, syncOtherDocs: true });

		// First sync creates missing other doc and keeps unrelated local file
		const res1 = await deviceB.syncService.syncLatestBackup({ autoApplySafe: true });
		expect(res1.docsCreated).toBe(1);
		expect(deviceB.contents.get('BookA/细纲/卷一.md')).toBe('云端初版细纲');
		expect(deviceB.contents.get('BookA/本地独有灵感.md')).toBe('保留我');

		// Device A updates doc -> Device B has unchanged baseline -> auto-updates cleanly
		docsA[0] = { path: 'BookA/细纲/卷一.md', content: '云端二版细纲' };
		nowRef.value += 5000;
		await deviceA.backupService.createBackupNow({ force: true });

		const res2 = await deviceB.syncService.syncLatestBackup({ autoApplySafe: true });
		expect(res2.docsUpdated).toBe(1);
		expect(deviceB.contents.get('BookA/细纲/卷一.md')).toBe('云端二版细纲');

		// Both edit -> conflict marked with docCategory: 'other'
		deviceB.contents.set('BookA/细纲/卷一.md', '设备B修改');
		docsA[0] = { path: 'BookA/细纲/卷一.md', content: '设备A三版修改' };
		nowRef.value += 5000;
		await deviceA.backupService.createBackupNow({ force: true });

		const res3 = await deviceB.syncService.syncLatestBackup({ autoApplySafe: true });
		expect(res3.conflicts.length).toBe(1);
		const conflict = res3.conflicts[0];
		expect(conflict.kind).toBe('doc');
		if (conflict.kind !== 'doc') return;
		expect(conflict.docCategory).toBe('other');
		expect(conflict.status).toBe('conflict');

		// save-copy writes copy without touching original
		const copyRes = await deviceB.syncService.resolveDocConflict(conflict, 'save-copy');
		expect(copyRes.appliedPath).toBeTruthy();
		expect(deviceB.contents.get(copyRes.appliedPath!)).toBe('设备A三版修改');
		expect(deviceB.contents.get('BookA/细纲/卷一.md')).toBe('设备B修改');

		// overwrite applies cloud content and does NOT call markChapterSyncedFromCloud
		deviceB.markChapterSyncedSpy.mockClear();
		await deviceB.syncService.resolveDocConflict(conflict, 'overwrite');
		expect(deviceB.contents.get('BookA/细纲/卷一.md')).toBe('设备A三版修改');
		expect(deviceB.markChapterSyncedSpy).not.toHaveBeenCalled();

		// keep-local advances otherDocsBaseline without modifying coreDocsBaseline
		deviceB.contents.set('BookA/细纲/卷一.md', '设备B最终保留');
		await deviceB.syncService.resolveDocConflict(conflict, 'keep-local');
		const stateB = JSON.parse(String(deviceB.local.get(CLOUD_DATA_SYNC_STATE_KEY)));
		expect(stateB.otherDocsBaseline['BookA/细纲/卷一.md']).toBeTruthy();
		expect(stateB.coreDocsBaseline['BookA/细纲/卷一.md']).toBeUndefined();
	});
});
