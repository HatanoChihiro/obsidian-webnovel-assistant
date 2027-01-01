import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import { CloudSnapshotService } from '../../src/services/cloud/CloudSnapshotService';
import { CloudChapterRelayService } from '../../src/services/cloud/CloudChapterRelayService';
import { LocalCredentialStore } from '../../src/services/cloud/LocalCredentialStore';
import { S3StorageAdapter } from '../../src/services/cloud/S3StorageAdapter';
import { sha256Hex } from '../../src/services/cloud/CloudCryptoHelper';
import {
	DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
	type CloudS3ResolvedConfig,
} from '../../src/types/cloudSnapshot';
import type { SnapshotSettings } from '../../src/types/settings';

function makeTFile(path: string, mtime = Date.now()): TFile {
	const name = path.split('/').pop() ?? '';
	const extIdx = name.lastIndexOf('.');
	const extension = extIdx >= 0 ? name.slice(extIdx + 1) : '';
	const basename = extIdx >= 0 ? name.slice(0, extIdx) : name;
	return Object.assign(new TFile(), { path, name, extension, basename, stat: { mtime, ctime: mtime, size: 100 } });
}

function makeVaultApp(initialFiles: Record<string, string> = {}) {
	const files = new Map<string, string>(Object.entries(initialFiles));
	const folders = new Set<string>();
	const local = new Map<string, unknown>();
	const trashed: string[] = [];

	const appLike = {
		vault: {
			configDir: '.obsidian',
			getAbstractFileByPath: (p: string) => {
				if (files.has(p)) return makeTFile(p);
				if (folders.has(p)) return { path: p };
				return null;
			},
			read: async (file: { path: string }) => files.get(file.path) ?? '',
			create: async (p: string, content: string) => {
				files.set(p, content);
				return makeTFile(p);
			},
			modify: async (file: { path: string }, content: string) => {
				files.set(file.path, content);
			},
			createFolder: async (p: string) => {
				folders.add(p);
			},
			trash: async (file: { path: string }) => {
				trashed.push(file.path);
				files.delete(file.path);
			},
		},
		fileManager: {
			trashFile: async (file: { path: string }) => {
				trashed.push(file.path);
				files.delete(file.path);
			},
		},
		loadLocalStorage: (k: string) => local.get(k) ?? null,
		saveLocalStorage: (k: string, v: unknown) => {
			if (v === null || v === undefined) local.delete(k);
			else local.set(k, v);
		},
	};

	return { app: appLike as unknown as App, files, folders, local, trashed };
}

function createSharedCloudStore() {
	const store = new Map<string, Uint8Array>();

	const s3Factory = (config: CloudS3ResolvedConfig): S3StorageAdapter => {
		const adapter = new S3StorageAdapter(config);
		vi.spyOn(adapter, 'testConnection').mockResolvedValue({ ok: true, status: 200 });
		vi.spyOn(adapter, 'putObject').mockImplementation(async (key, body) => {
			const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
			store.set(key, bytes);
			return { etag: 'mock-etag' };
		});
		vi.spyOn(adapter, 'getObject').mockImplementation(async (key) => {
			const data = store.get(key);
			return data ? { data: new Uint8Array(data), etag: 'mock-etag' } : null;
		});
		vi.spyOn(adapter, 'listObjects').mockImplementation(async (prefix = '', opts) => {
			const objects = Array.from(store.entries())
				.filter(([k]) => !prefix || k.startsWith(prefix))
				.map(([k, v]) => ({ key: k, size: v.byteLength, lastModified: 1 }));
			const maxKeys = opts?.maxKeys ?? objects.length;
			return { objects: objects.slice(0, maxKeys), isTruncated: objects.length > maxKeys };
		});
		vi.spyOn(adapter, 'listAllObjects').mockImplementation(async (prefix = '') => {
			return Array.from(store.entries())
				.filter(([k]) => !prefix || k.startsWith(prefix))
				.map(([k, v]) => ({ key: k, size: v.byteLength, lastModified: 1 }));
		});
		vi.spyOn(adapter, 'deleteObjects').mockImplementation(async (keys) => {
			for (const k of keys) store.delete(k);
		});
		return adapter;
	};

	return { store, s3Factory };
}

function createDeviceNode(options: {
	deviceId: string;
	initialFiles?: Record<string, string>;
	s3Factory: (config: CloudS3ResolvedConfig) => S3StorageAdapter;
	nowRef: { value: number };
	retentionDays?: number;
}) {
	const vault = makeVaultApp(options.initialFiles ?? {});
	const creds = new LocalCredentialStore(vault.app);
	creds.saveCloudS3Credentials({
		accessKeyId: 'AK_TEST',
		secretAccessKey: 'SK_TEST',
		encryptionPassphrase: 'secret-passphrase-123',
	});

	const snapshotSettings: SnapshotSettings = {
		provider: 'cloud-s3',
		fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
		cloudS3: {
			...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
			mode: 'custom-s3',
			endpoint: 'https://s3.example.test',
			bucket: 'novel-bucket',
			prefix: 'vault',
			encryptEnabled: true,
			retentionDays: options.retentionDays ?? 90,
		},
	};

	let relay!: CloudChapterRelayService;
	const cloud = new CloudSnapshotService({
		app: vault.app,
		credentialStore: creds,
		getSnapshotSettings: () => snapshotSettings,
		getDeviceId: () => options.deviceId,
		createAdapter: options.s3Factory,
		now: () => options.nowRef.value,
		getRelayBaseDigests: (p) => relay.getUploadBaseDigests(p),
		getRelayKnownDigest: (p) => relay.getKnownChapterDigest(p),
		onChapterSnapshotsUploaded: (entries) => relay.recordLocalSnapshotsUploaded(entries),
		onChapterDeletedLocally: (entry) => relay.recordLocalChapterDeleted(entry.path, entry.deletedAt, entry.deletedDigest),
		onChapterCreatedLocally: (p) => relay.clearLocalChapterDeleted(p),
	});

	relay = new CloudChapterRelayService({
		app: vault.app,
		cloudSnapshotService: cloud,
		getSnapshotSettings: () => snapshotSettings,
		getLocalDeviceTag: () => options.deviceId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8),
		now: () => options.nowRef.value,
	});

	return { vault, cloud, relay, snapshotSettings };
}

describe('Cloud chapter delete sync, tombstones, and orphan snapshot cleanup', () => {
	it('does not resurrect locally deleted chapter and moves unmodified peer copy to Trash', async () => {
		const shared = createSharedCloudStore();
		const nowRef = { value: 1_700_000_000_000 };

		const devA = createDeviceNode({
			deviceId: 'pcA',
			initialFiles: { 'Vol1/Ch01.md': 'First chapter body' },
			s3Factory: shared.s3Factory,
			nowRef,
		});
		const devB = createDeviceNode({
			deviceId: 'phoneB',
			initialFiles: {},
			s3Factory: shared.s3Factory,
			nowRef,
		});

		// A 上传章节，B 拉取同步
		await devA.cloud.saveSnapshot('Vol1/Ch01.md', 'First chapter body');
		await devA.cloud.flushPendingRecentIndex();

		const pullB1 = await devB.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullB1.autoApplied.map(e => e.path)).toEqual(['Vol1/Ch01.md']);
		expect(devB.vault.files.get('Vol1/Ch01.md')).toBe('First chapter body');

		// A 删除章节
		nowRef.value += 10_000;
		devA.vault.files.delete('Vol1/Ch01.md');
		devA.cloud.notifyFileDeleted(makeTFile('Vol1/Ch01.md'));
		await devA.cloud.flushPendingRecentIndex();

		// 验证云端索引：entries 已移除，deleted 含墓碑
		const indexState = await devA.cloud.readRecentChaptersIndexState();
		expect(indexState.entries.map(e => e.path)).toEqual([]);
		expect(indexState.deleted).toHaveLength(1);
		expect(indexState.deleted[0].path).toBe('Vol1/Ch01.md');

		// A 再次同步不会复活已删章节
		const pullA = await devA.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullA.autoApplied).toHaveLength(0);
		expect(pullA.conflicts).toHaveLength(0);
		expect(devA.vault.files.has('Vol1/Ch01.md')).toBe(false);

		// B 未修改本地文件，同步时自动移入回收站
		nowRef.value += 5_000;
		const pullB2 = await devB.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullB2.autoDeleted.map(d => d.path)).toEqual(['Vol1/Ch01.md']);
		expect(pullB2.conflicts).toHaveLength(0);
		expect(devB.vault.files.has('Vol1/Ch01.md')).toBe(false);
		expect(devB.vault.trashed).toEqual(['Vol1/Ch01.md']);

		// 云端历史快照在宽限期内仍然保留作为保险箱
		const hash = await sha256Hex('Vol1/Ch01.md');
		const remainingSnaps = Array.from(shared.store.keys()).filter(k => k.startsWith(`snapshots/${hash}/`));
		expect(remainingSnaps.length).toBeGreaterThan(0);
	});

	it('prompts conflict when peer edited the deleted chapter locally, and supports keep-local or trash-local', async () => {
		const shared = createSharedCloudStore();
		const nowRef = { value: 1_700_000_000_000 };

		const devA = createDeviceNode({
			deviceId: 'pcA',
			initialFiles: { 'Vol1/Ch02.md': 'Original draft' },
			s3Factory: shared.s3Factory,
			nowRef,
		});
		const devB = createDeviceNode({
			deviceId: 'phoneB',
			initialFiles: {},
			s3Factory: shared.s3Factory,
			nowRef,
		});

		await devA.cloud.saveSnapshot('Vol1/Ch02.md', 'Original draft');
		await devA.cloud.flushPendingRecentIndex();
		await devB.relay.syncLatestChapters({ autoApplySafe: true });

		// A 删除，B 同时离线修改了正文
		nowRef.value += 10_000;
		devA.vault.files.delete('Vol1/Ch02.md');
		devA.cloud.notifyFileDeleted(makeTFile('Vol1/Ch02.md'));
		await devA.cloud.flushPendingRecentIndex();

		devB.vault.files.set('Vol1/Ch02.md', 'Original draft + local edits on B');

		// B 同步必须报冲突，绝不自动删除 B 的本地改动
		const pullB = await devB.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullB.autoDeleted).toHaveLength(0);
		expect(devB.vault.files.get('Vol1/Ch02.md')).toBe('Original draft + local edits on B');
		expect(pullB.conflicts).toHaveLength(1);
		expect(pullB.conflicts[0].conflictReason).toBe('deleted-remotely-modified-locally');

		// 用户在 B 上选择保留本地：重新上传覆盖远端墓碑
		nowRef.value += 5_000;
		await devB.relay.applyCloudEntry(pullB.conflicts[0].entry, 'keep-local', {
			deletedEntry: pullB.conflicts[0].deletedEntry,
		});

		// 此时 A 拉取，不会静默复活，而是报 deleted-locally-modified-remotely 冲突让 A 确认
		const pullA = await devA.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullA.autoApplied).toHaveLength(0);
		expect(pullA.conflicts).toHaveLength(1);
		expect(pullA.conflicts[0].conflictReason).toBe('deleted-locally-modified-remotely');

		// 若 A 选择恢复云端版本，文件回到本地
		await devA.relay.applyCloudEntry(pullA.conflicts[0].entry, 'overwrite');
		expect(devA.vault.files.get('Vol1/Ch02.md')).toBe('Original draft + local edits on B');
	});

	it('prevents offline-deleted chapter from resurrecting before tombstone reaches cloud, and lets user keep deleted on remote edit conflict', async () => {
		const shared = createSharedCloudStore();
		const nowRef = { value: 1_700_000_000_000 };

		const devA = createDeviceNode({
			deviceId: 'pcA',
			initialFiles: { 'Vol1/Ch05.md': 'Chapter 5 v1' },
			s3Factory: shared.s3Factory,
			nowRef,
		});
		const devB = createDeviceNode({
			deviceId: 'phoneB',
			initialFiles: {},
			s3Factory: shared.s3Factory,
			nowRef,
		});

		await devA.cloud.saveSnapshot('Vol1/Ch05.md', 'Chapter 5 v1');
		await devA.cloud.flushPendingRecentIndex();
		await devB.relay.syncLatestChapters({ autoApplySafe: true });

		// 模拟 A 离线（仅本机记录删除，未推墓碑到云端）
		nowRef.value += 10_000;
		devA.vault.files.delete('Vol1/Ch05.md');
		devA.relay.recordLocalChapterDeleted('Vol1/Ch05.md', nowRef.value);

		// A 联网拉取云端旧条目：绝不复活
		const pullA1 = await devA.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullA1.autoApplied).toHaveLength(0);
		expect(pullA1.conflicts).toHaveLength(0);
		expect(devA.vault.files.has('Vol1/Ch05.md')).toBe(false);

		// 之后 B 修改并上传了 v2：A 同步提示 deleted-locally-modified-remotely 冲突
		nowRef.value += 10_000;
		devB.vault.files.set('Vol1/Ch05.md', 'Chapter 5 v2 from B');
		await devB.cloud.saveSnapshot('Vol1/Ch05.md', 'Chapter 5 v2 from B');
		await devB.cloud.flushPendingRecentIndex();

		const pullA2 = await devA.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullA2.conflicts).toHaveLength(1);
		expect(pullA2.conflicts[0].conflictReason).toBe('deleted-locally-modified-remotely');

		// A 选择坚持删除（keep-local），推送更新墓碑，双方达成一致
		nowRef.value += 5_000;
		await devA.relay.applyCloudEntry(pullA2.conflicts[0].entry, 'keep-local');
		const pullA3 = await devA.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullA3.conflicts).toHaveLength(0);
		expect(devA.vault.files.has('Vol1/Ch05.md')).toBe(false);
	});

	it('handles chapter rename cleanly across devices without resurrecting the old filename', async () => {
		const shared = createSharedCloudStore();
		const nowRef = { value: 1_700_000_000_000 };

		const devA = createDeviceNode({
			deviceId: 'pcA',
			initialFiles: { 'Vol1/Ch03.md': 'Chapter three content' },
			s3Factory: shared.s3Factory,
			nowRef,
		});
		const devB = createDeviceNode({
			deviceId: 'phoneB',
			initialFiles: {},
			s3Factory: shared.s3Factory,
			nowRef,
		});

		await devA.cloud.saveSnapshot('Vol1/Ch03.md', 'Chapter three content');
		await devA.cloud.flushPendingRecentIndex();
		await devB.relay.syncLatestChapters({ autoApplySafe: true });
		expect(devB.vault.files.has('Vol1/Ch03.md')).toBe(true);

		// A 重命名老章节
		nowRef.value += 60_000;
		const content = devA.vault.files.get('Vol1/Ch03.md') ?? '';
		devA.vault.files.delete('Vol1/Ch03.md');
		devA.vault.files.set('Vol1/Ch03-Renamed.md', content);
		devA.cloud.notifyFileRenamed(makeTFile('Vol1/Ch03-Renamed.md'), 'Vol1/Ch03.md');
		// 等待 rename 触发的异步上传与索引刷新完成
		await new Promise(resolve => setTimeout(resolve, 20));
		await devA.cloud.flushPendingRecentIndex();

		// B 同步：拉回新文件名，并把未修改的旧文件名移入回收站
		const pullB = await devB.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullB.autoApplied.map(e => e.path)).toEqual(['Vol1/Ch03-Renamed.md']);
		expect(pullB.autoDeleted.map(d => d.path)).toEqual(['Vol1/Ch03.md']);
		expect(devB.vault.files.has('Vol1/Ch03.md')).toBe(false);
		expect(devB.vault.files.get('Vol1/Ch03-Renamed.md')).toBe('Chapter three content');
		expect(devB.vault.trashed).toEqual(['Vol1/Ch03.md']);

		// A 再次同步不会复活旧路径
		const pullA = await devA.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullA.autoApplied).toHaveLength(0);
		expect(devA.vault.files.has('Vol1/Ch03.md')).toBe(false);
	});

	it('clears tombstone when a chapter with the same path is recreated later', async () => {
		const shared = createSharedCloudStore();
		const nowRef = { value: 1_700_000_000_000 };

		const devA = createDeviceNode({
			deviceId: 'pcA',
			initialFiles: { 'Vol1/Ch04.md': 'Old version' },
			s3Factory: shared.s3Factory,
			nowRef,
		});
		const devB = createDeviceNode({
			deviceId: 'phoneB',
			initialFiles: {},
			s3Factory: shared.s3Factory,
			nowRef,
		});

		await devA.cloud.saveSnapshot('Vol1/Ch04.md', 'Old version');
		await devA.cloud.flushPendingRecentIndex();
		await devB.relay.syncLatestChapters({ autoApplySafe: true });

		// A 删除，B 同步删除
		nowRef.value += 10_000;
		devA.vault.files.delete('Vol1/Ch04.md');
		devA.cloud.notifyFileDeleted(makeTFile('Vol1/Ch04.md'));
		await devA.cloud.flushPendingRecentIndex();
		await devB.relay.syncLatestChapters({ autoApplySafe: true });
		expect(devB.vault.files.has('Vol1/Ch04.md')).toBe(false);

		// A 稍后重新创建同名章节
		nowRef.value += 30_000;
		devA.vault.files.set('Vol1/Ch04.md', 'Brand new chapter 4');
		devA.cloud.notifyFileCreated(makeTFile('Vol1/Ch04.md'), 'Brand new chapter 4');
		await devA.cloud.saveSnapshot('Vol1/Ch04.md', 'Brand new chapter 4');
		await devA.cloud.flushPendingRecentIndex();

		const state = await devA.cloud.readRecentChaptersIndexState();
		expect(state.deleted.find(d => d.path === 'Vol1/Ch04.md')).toBeUndefined();
		expect(state.entries.find(e => e.path === 'Vol1/Ch04.md')?.path).toBe('Vol1/Ch04.md');

		// B 之前仅被动跟随云端删除，现在云端重建了同名新章，B 可直接自动拉回
		const pullB2 = await devB.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullB2.conflicts).toHaveLength(0);
		expect(pullB2.autoApplied.map(e => e.path)).toEqual(['Vol1/Ch04.md']);
		expect(devB.vault.files.get('Vol1/Ch04.md')).toBe('Brand new chapter 4');
	});

	it('prunes expired deleted chapter snapshots after grace period and preserves within grace period', async () => {
		const shared = createSharedCloudStore();
		const nowRef = { value: 1_700_000_000_000 };
		const DAY = 86_400_000;

		const devA = createDeviceNode({
			deviceId: 'pcA',
			initialFiles: { 'Vol1/Expired.md': 'Soon to be deleted' },
			s3Factory: shared.s3Factory,
			nowRef,
			retentionDays: 90,
		});

		await devA.cloud.saveSnapshot('Vol1/Expired.md', 'Soon to be deleted');
		await devA.cloud.flushPendingRecentIndex();

		nowRef.value += 10_000;
		devA.vault.files.delete('Vol1/Expired.md');
		devA.cloud.notifyFileDeleted(makeTFile('Vol1/Expired.md'));
		await devA.cloud.flushPendingRecentIndex();

		const hash = await sha256Hex('Vol1/Expired.md');
		const countSnaps = () => Array.from(shared.store.keys()).filter(k => k.startsWith(`snapshots/${hash}/`)).length;
		expect(countSnaps()).toBe(1);

		// 10 天后：仍在 30 天宽限期内，不清理
		nowRef.value += 10 * DAY;
		const midRes = await devA.cloud.pruneExpiredDeletedSnapshots({ force: true });
		expect(midRes.deletedObjects).toBe(0);
		expect(countSnaps()).toBe(1);

		// 31 天后：超过 30 天宽限期，自动清理历史快照并移除过期墓碑
		nowRef.value += 21 * DAY;
		const finalRes = await devA.cloud.pruneExpiredDeletedSnapshots({ force: true });
		expect(finalRes.cleanedPaths).toEqual(['Vol1/Expired.md']);
		expect(finalRes.deletedObjects).toBe(1);
		expect(countSnaps()).toBe(0);

		const state = await devA.cloud.readRecentChaptersIndexState();
		expect(state.deleted).toHaveLength(0);
	});

	it('scans and cleans up legacy orphan snapshots while protecting active and recently updated folders', async () => {
		const shared = createSharedCloudStore();
		const DAY = 86_400_000;
		const nowRef = { value: 1_700_000_000_000 };

		const devA = createDeviceNode({
			deviceId: 'pcA',
			initialFiles: {
				'Vol1/Active.md': 'Active chapter',
				'Vol1/OldOrphan.md': 'Old deleted chapter',
				'Vol1/RecentPeerOnly.md': 'Recent chapter from another device',
			},
			s3Factory: shared.s3Factory,
			nowRef,
		});

		// 上传一个历史孤儿章节（15 天前）
		await devA.cloud.saveSnapshot('Vol1/OldOrphan.md', 'Old deleted chapter');
		await devA.cloud.flushPendingRecentIndex();

		// 推进 12 天，上传一个活跃章节和一个最近 3 天内有更新的非本地章节（假设未进 recent 索引）
		nowRef.value += 12 * DAY;
		await devA.cloud.saveSnapshot('Vol1/Active.md', 'Active chapter');
		await devA.cloud.saveSnapshot('Vol1/RecentPeerOnly.md', 'Recent chapter from another device', {
			skipRecentIndex: true,
		});
		await devA.cloud.flushPendingRecentIndex();

		// 再推进 3 天，从 recent.wnc1 清掉 OldOrphan 模拟历史遗留（无 recent 记录、无本地文件）
		nowRef.value += 3 * DAY;
		await devA.cloud.recordDeletedChaptersInIndex([{ path: 'Vol1/OldOrphan.md', deletedAt: nowRef.value - 10 * DAY }]);

		const scan = await devA.cloud.scanOrphanSnapshots(['Vol1/Active.md']);
		expect(scan.totalCloudChapters).toBe(3);
		expect(scan.protectedRecentGroups).toBe(1);
		expect(scan.orphanGroups).toHaveLength(1);
		expect(scan.orphanSnapshotCount).toBe(1);

		const oldHash = await sha256Hex('Vol1/OldOrphan.md');
		const activeHash = await sha256Hex('Vol1/Active.md');
		const recentHash = await sha256Hex('Vol1/RecentPeerOnly.md');
		expect(scan.orphanGroups[0].pathHash).toBe(oldHash);

		const cleaned = await devA.cloud.deleteOrphanSnapshots(scan.orphanGroups);
		expect(cleaned.deletedGroups).toBe(1);
		expect(cleaned.deletedObjects).toBe(1);
		expect(cleaned.freedBytes).toBeGreaterThan(0);

		const keys = Array.from(shared.store.keys());
		expect(keys.some(k => k.startsWith(`snapshots/${oldHash}/`))).toBe(false);
		expect(keys.some(k => k.startsWith(`snapshots/${activeHash}/`))).toBe(true);
		expect(keys.some(k => k.startsWith(`snapshots/${recentHash}/`))).toBe(true);
	});

	it('migrates cloud snapshot history seamlessly when renaming an existing chapter or a drafted untitled chapter', async () => {
		const shared = createSharedCloudStore();
		const nowRef = { value: 1_700_000_000_000 };

		const devA = createDeviceNode({
			deviceId: 'pcA',
			initialFiles: {
				'Vol1/Draft.md': 'Draft v1',
				'Vol1/未命名.md': 'Untitled v1',
			},
			s3Factory: shared.s3Factory,
			nowRef,
		});

		// 1. 老章节存两份历史快照后改名
		await devA.cloud.saveSnapshot('Vol1/Draft.md', 'Draft v1');
		nowRef.value += 5_000;
		devA.vault.files.set('Vol1/Draft.md', 'Draft v2');
		await devA.cloud.saveSnapshot('Vol1/Draft.md', 'Draft v2');
		await devA.cloud.flushPendingRecentIndex();

		nowRef.value += 5_000;
		devA.vault.files.delete('Vol1/Draft.md');
		devA.vault.files.set('Vol1/Ch10-Title.md', 'Draft v2');
		devA.cloud.notifyFileRenamed(makeTFile('Vol1/Ch10-Title.md'), 'Vol1/Draft.md');
		await devA.cloud.flushPendingRecentIndex();

		// 新路径可读取到改名前的 v1 与 v2 快照，且旧路径目录已清空无孤儿
		const migratedList = await devA.cloud.listSnapshotsForPath('Vol1/Ch10-Title.md');
		expect(migratedList.length).toBeGreaterThanOrEqual(2);
		const contents = await Promise.all(
			migratedList.map(m => devA.cloud.readSnapshotByKey(m.key, 'Vol1/Ch10-Title.md', m.ts))
		);
		expect(contents).toContain('Draft v1');
		expect(contents).toContain('Draft v2');

		const oldDraftHash = await sha256Hex('Vol1/Draft.md');
		expect(Array.from(shared.store.keys()).filter(k => k.startsWith(`snapshots/${oldDraftHash}/`))).toHaveLength(0);

		// 2. “未命名”先写了字并上传了快照，随后命名成正式章节：历史快照迁入新名，且“未命名”从 recent 移除不复活
		nowRef.value += 5_000;
		await devA.cloud.saveSnapshot('Vol1/未命名.md', 'Untitled v1');
		nowRef.value += 5_000;
		devA.vault.files.set('Vol1/未命名.md', 'Untitled v2');
		await devA.cloud.saveSnapshot('Vol1/未命名.md', 'Untitled v2');
		await devA.cloud.flushPendingRecentIndex();

		nowRef.value += 5_000;
		devA.vault.files.delete('Vol1/未命名.md');
		devA.vault.files.set('Vol1/Ch11-Named.md', 'Untitled v2');
		devA.cloud.notifyFileRenamed(makeTFile('Vol1/Ch11-Named.md'), 'Vol1/未命名.md');
		await devA.cloud.flushPendingRecentIndex();

		const namedList = await devA.cloud.listSnapshotsForPath('Vol1/Ch11-Named.md');
		expect(namedList.length).toBeGreaterThanOrEqual(2);
		const namedContents = await Promise.all(
			namedList.map(m => devA.cloud.readSnapshotByKey(m.key, 'Vol1/Ch11-Named.md', m.ts))
		);
		expect(namedContents).toContain('Untitled v1');
		expect(namedContents).toContain('Untitled v2');

		const untitledHash = await sha256Hex('Vol1/未命名.md');
		expect(Array.from(shared.store.keys()).filter(k => k.startsWith(`snapshots/${untitledHash}/`))).toHaveLength(0);

		const indexState = await devA.cloud.readRecentChaptersIndexState();
		expect(indexState.entries.some(e => e.path === 'Vol1/未命名.md')).toBe(false);
		expect(indexState.entries.some(e => e.path === 'Vol1/Ch11-Named.md')).toBe(true);
	});
});
