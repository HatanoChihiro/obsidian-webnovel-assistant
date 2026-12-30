import { describe, it, expect, vi, afterEach } from 'vitest';
import { TFile, parseYaml, type App } from 'obsidian';
import {
	CloudSnapshotService,
	buildCloudSnapshotObjectKey,
	parseCloudSnapshotObjectKey,
} from '../../src/services/cloud/CloudSnapshotService';
import { LocalCredentialStore } from '../../src/services/cloud/LocalCredentialStore';
import { S3StorageAdapter } from '../../src/services/cloud/S3StorageAdapter';
import {
	NativeSnapshotService,
	getChapterSnapshotScopes,
	matchesSnapshotRefScope,
} from '../../src/services/NativeSnapshotService';
import { WritingJourneyService } from '../../src/services/WritingJourneyService';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';
import { DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS, type CloudS3ResolvedConfig } from '../../src/types/cloudSnapshot';
import type { SnapshotSettings } from '../../src/types/settings';
import {
	WRITING_JOURNEY_SCHEMA_VERSION_V2,
	computeCloudSnapshotKey,
	getSnapshotRefKey,
	parseWritingJourneyLog,
	type CloudS3SnapshotRef,
} from '../../src/types/writingJourney';

function createInMemoryS3Factory() {
	const store = new Map<string, Uint8Array>();
	const stats = { puts: 0, gets: 0, deletes: 0, lists: 0 };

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
		vi.spyOn(adapter, 'listObjects').mockImplementation(async (prefix = '', options) => {
			stats.lists += 1;
			const objects: Array<{ key: string; size: number; lastModified: number }> = [];
			for (const [k, v] of store.entries()) {
				if (!prefix || k.startsWith(prefix)) {
					objects.push({ key: k, size: v.byteLength, lastModified: 1 });
				}
			}
			const maxKeys = options?.maxKeys ?? objects.length;
			return {
				objects: objects.slice(0, maxKeys),
				isTruncated: objects.length > maxKeys,
			};
		});
		vi.spyOn(adapter, 'listAllObjects').mockImplementation(async (prefix = '') => {
			stats.lists += 1;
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
			for (const k of keys) {
				store.delete(k);
			}
		});
		return adapter;
	};

	return { store, stats, factory };
}

function makeTFile(path: string): TFile {
	const name = path.split('/').pop() ?? '';
	const extIdx = name.lastIndexOf('.');
	const extension = extIdx >= 0 ? name.slice(extIdx + 1) : '';
	const basename = extIdx >= 0 ? name.slice(0, extIdx) : name;
	return Object.assign(new TFile(), { path, name, extension, basename });
}

function makeMockApp(files: Map<string, string>): App {
	const local = new Map<string, unknown>();
	const appLike = {
		vault: {
			getAbstractFileByPath: (p: string) => (files.has(p) ? makeTFile(p) : null),
			read: async (file: { path: string }) => files.get(file.path) ?? '',
		},
		loadLocalStorage: (k: string) => local.get(k) ?? null,
		saveLocalStorage: (k: string, v: unknown) => {
			if (v === null || v === undefined) local.delete(k);
			else local.set(k, v);
		},
	};
	return appLike as unknown as App;
}

describe('CloudSnapshotService & NativeSnapshotService integration', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('builds, parses, and deterministically hashes snapshot object keys', () => {
		const pathHash = 'a'.repeat(64);
		const digest = '0123456789abcdef'.repeat(4);
		const key = buildCloudSnapshotObjectKey(pathHash, 1735090000123, 'pc-01_xyz', digest, 3456);
		expect(key).toBe(`snapshots/${pathHash}/1735090000123_pc01xyz_01234567_3456.snap.wnc1`);

		const parsed = parseCloudSnapshotObjectKey(key);
		expect(parsed).toEqual({
			pathHash,
			ts: 1735090000123,
			deviceTag: 'pc01xyz',
			digest8: '01234567',
			charCount: 3456,
		});
		expect(parseCloudSnapshotObjectKey('snapshots/bad/123.snap.wnc1')).toBeNull();

		const numericKey1 = computeCloudSnapshotKey(key);
		const numericKey2 = computeCloudSnapshotKey(key);
		expect(numericKey1).toBe(numericKey2);
		expect(Number.isSafeInteger(numericKey1) && numericKey1 > 0).toBe(true);
	});

	it('saves deduplicated encrypted snapshots, lists descending, reads via cache, and blocks wrong passphrase', async () => {
		let nowMs = 1_735_000_000_000;
		const files = new Map<string, string>([['novel/ch1.md', '第一章内容']]);
		const app = makeMockApp(files);
		const creds = new LocalCredentialStore(app);
		creds.saveCloudS3Credentials({
			accessKeyId: 'ak',
			secretAccessKey: 'sk',
			encryptionPassphrase: 'correct-pass',
		});

		const settings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				preset: 'cloudflare-r2',
				endpoint: 'https://acc.r2.cloudflarestorage.com',
				bucket: 'test-bucket',
				prefix: 'wna',
				encryptEnabled: true,
			},
		};

		const s3 = createInMemoryS3Factory();
		const service = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'device-pc-1',
			createAdapter: s3.factory,
			now: () => nowMs,
		});

		// 首次保存自动创建金丝雀 + 快照 + 异步最近章节索引
		const ref1 = await service.saveSnapshot('novel/ch1.md', '第一版正文内容');
		await service.flushPendingRecentIndex();
		expect(s3.store.has('meta/vault.json')).toBe(true);
		expect(s3.store.has('meta/recent.wnc1')).toBe(true);
		expect(ref1.provider).toBe('cloud-s3');
		expect(s3.stats.puts).toBe(3);

		// 相同内容自动去重，不新增 PUT
		nowMs += 60_000;
		const ref1Dup = await service.saveSnapshot('novel/ch1.md', '第一版正文内容');
		await service.flushPendingRecentIndex();
		expect(ref1Dup.objectKey).toBe(ref1.objectKey);
		expect(s3.stats.puts).toBe(3);

		// 不同内容生成新快照并更新最近章节索引
		nowMs += 60_000;
		const ref2 = await service.saveSnapshot('novel/ch1.md', '第二版正文内容，新增了一些情节描写。');
		await service.flushPendingRecentIndex();
		expect(ref2.objectKey).not.toBe(ref1.objectKey);
		expect(s3.stats.puts).toBe(5);

		// 列表按时间倒序并返回准确字符数
		const list = await service.listSnapshotsForPath('novel/ch1.md');
		expect(list.length).toBe(2);
		expect(list[0].ts).toBeGreaterThan(list[1].ts);
		expect(list[0].size).toBe('第二版正文内容，新增了一些情节描写。'.length);

		// 通过 ref 与 key 读取并命中 LRU 缓存
		const getsBefore = s3.stats.gets;
		expect(await service.readSnapshot(ref1)).toBe('第一版正文内容');
		expect(s3.stats.gets).toBe(getsBefore); // 保存时已写入 LRU 缓存

		service.clearCache();
		expect(await service.readSnapshotByKey(list[0].key, 'novel/ch1.md')).toBe('第二版正文内容，新增了一些情节描写。');
		expect(s3.stats.gets).toBeGreaterThan(getsBefore);

		// 错误口令拦截
		creds.saveCloudS3Credentials({ encryptionPassphrase: 'wrong-pass' });
		service.clearCache();
		await expect(service.readSnapshot(ref1)).rejects.toThrow(/passphrase/i);
		const badTest = await service.testConnection();
		expect(badTest.ok).toBe(false);

		await service.destroy();
	});

	it('prunes old snapshots by count and retention days while always keeping the newest snapshot', async () => {
		let nowMs = 1_735_000_000_000;
		const app = makeMockApp(new Map());
		const creds = new LocalCredentialStore(app);
		creds.saveCloudS3Credentials({
			accessKeyId: 'ak',
			secretAccessKey: 'sk',
			encryptionPassphrase: '',
		});

		const settings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				preset: 'cloudflare-r2',
				endpoint: 'https://acc.r2.cloudflarestorage.com',
				bucket: 'test-bucket',
				prefix: 'wna',
				encryptEnabled: false,
				maxSnapshotsPerChapter: 2,
				retentionDays: 10,
			},
		};

		const s3 = createInMemoryS3Factory();
		const service = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'pc',
			createAdapter: s3.factory,
			now: () => nowMs,
		});

		await service.saveSnapshot('novel/ch1.md', 'v1', { skipPrune: true });
		nowMs += 5 * 86_400_000;
		await service.saveSnapshot('novel/ch1.md', 'v2', { skipPrune: true });
		nowMs += 20 * 86_400_000;
		await service.saveSnapshot('novel/ch1.md', 'v3', { skipPrune: true });

		const deleted = await service.pruneChapterSnapshots('novel/ch1.md');
		expect(deleted).toBe(2);
		const remaining = await service.listSnapshotsForPath('novel/ch1.md');
		expect(remaining.length).toBe(1);
		expect(await service.readSnapshotByKey(remaining[0].key, 'novel/ch1.md')).toBe('v3');

		await service.destroy();
	});

	it('triggers auto snapshots on time/word thresholds with debounce and flushes on chapter switch', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('window', {
			setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
			clearTimeout: (id: number) => clearTimeout(id),
		});
		let nowMs = 1_735_000_000_000;
		const files = new Map<string, string>([
			['novel/ch1.md', '起始内容'],
			['novel/other.md', '无关文件'],
		]);
		const app = makeMockApp(files);
		const creds = new LocalCredentialStore(app);
		creds.saveCloudS3Credentials({
			accessKeyId: 'ak',
			secretAccessKey: 'sk',
			encryptionPassphrase: '',
		});

		const settings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				preset: 'cloudflare-r2',
				endpoint: 'https://acc.r2.cloudflarestorage.com',
				bucket: 'test-bucket',
				prefix: 'wna',
				encryptEnabled: false,
				autoSnapshotIntervalMinutes: 10,
				autoSnapshotWordDelta: 50,
				snapshotOnChapterSwitch: true,
			},
		};

		const s3 = createInMemoryS3Factory();
		const service = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'pc',
			isTrackedChapterFile: (f) => f.path.startsWith('novel/ch'),
			createAdapter: s3.factory,
			now: () => nowMs,
			debounceMs: 5000,
		});

		const ch1 = makeTFile('novel/ch1.md');
		const other = makeTFile('novel/other.md');

		service.notifyFileOpened(ch1, '起始内容');
		// 未达时间/字数阈值：不上传
		files.set(ch1.path, '起始内容+一点');
		service.notifyFileModified(ch1, '起始内容+一点');
		await vi.advanceTimersByTimeAsync(10_000);
		expect(s3.stats.puts).toBe(0);

		// 切章补存 dirty 文件
		service.notifyChapterSwitch(ch1);
		await vi.waitFor(async () => {
			expect((await service.listSnapshotsForPath(ch1.path)).length).toBe(1);
		});

		// 忽略非跟踪文件
		files.set(other.path, '长'.repeat(200));
		service.notifyFileModified(other, '长'.repeat(200));
		await vi.advanceTimersByTimeAsync(10_000);
		expect((await service.listSnapshotsForPath(other.path)).length).toBe(0);

		// 达到字数阈值，防抖后上传
		nowMs += 30_000;
		const longText = '字'.repeat(100);
		files.set(ch1.path, longText);
		service.notifyFileModified(ch1, longText);
		await vi.advanceTimersByTimeAsync(5000);
		await vi.waitFor(async () => {
			expect((await service.listSnapshotsForPath(ch1.path)).length).toBe(2);
		});

		// 连续高频输入超过 maxWaitMs (10s) 时，不等停笔即强制上传
		for (let i = 1; i <= 6; i++) {
			nowMs += 2000;
			const continuous = '字'.repeat(100 + i * 60);
			files.set(ch1.path, continuous);
			service.notifyFileModified(ch1, continuous);
		}
		await vi.waitFor(async () => {
			expect((await service.listSnapshotsForPath(ch1.path)).length).toBe(3);
		});

		await service.destroy();
	});

	it('routes NativeSnapshotService to cloud-s3, validates journey logs, and handles renames', async () => {
		const app = makeMockApp(new Map());
		const creds = new LocalCredentialStore(app);
		const settings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				preset: 'cloudflare-r2',
				endpoint: 'https://acc.r2.cloudflarestorage.com',
				bucket: 'test-bucket',
				prefix: 'wna',
				encryptEnabled: true,
			},
		};

		const s3 = createInMemoryS3Factory();
		const cloudService = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'pc',
			createAdapter: s3.factory,
		});
		const nativeService = new NativeSnapshotService(
			app,
			() => settings,
			undefined,
			cloudService
		);

		// 未填凭据与加密口令 -> not-configured
		expect(nativeService.checkStatus().status).toBe('not-configured');

		creds.saveCloudS3Credentials({
			accessKeyId: 'ak',
			secretAccessKey: 'sk',
			encryptionPassphrase: 'pw',
		});
		const status = nativeService.checkStatus();
		expect(status.status).toBe('available');
		if (status.status !== 'available') return;

		const ref = (await nativeService.saveSnapshot('book/ch1-old.md', '改名前正文')) as CloudS3SnapshotRef;
		expect(ref.provider).toBe('cloud-s3');
		expect(matchesSnapshotRefScope(ref, status)).toBe(true);
		expect(getSnapshotRefKey(ref)).toBe(ref.snapshotKey);
		expect(await nativeService.readSnapshot(ref)).toBe('改名前正文');

		// 写作历程 Schema 校验
		const parsed = parseWritingJourneyLog({
			version: WRITING_JOURNEY_SCHEMA_VERSION_V2,
			events: [
				{
					id: 'e1',
					type: 'chapter.status_changed',
					timestamp: '2026-12-25T00:00:00.000Z',
					path: 'book/ch1-old.md',
					chapterTitle: 'ch1-old',
					fromStatus: 'draft',
					toStatus: 'final',
					snapshot: ref,
				},
			],
		});
		expect(parsed.status).toBe('valid');

		// 章节改名跨路径溯源
		const scopes = getChapterSnapshotScopes(
			[
				{
					id: 'r1',
					type: 'chapter.renamed',
					timestamp: '2026-12-25T01:00:00.000Z',
					oldPath: 'book/ch1-old.md',
					newPath: 'book/ch1-new.md',
					oldTitle: 'ch1-old',
					newTitle: 'ch1-new',
				},
			],
			'book/ch1-new.md'
		);
		expect(scopes.map(s => s.path)).toEqual(['book/ch1-new.md', 'book/ch1-old.md']);

		await nativeService.destroy();
		await cloudService.destroy();
	});

	it('saves initial snapshot on new chapter creation with monotonic ts and skips when already present', async () => {
		const nowMs = 1_735_000_000_000;
		const files = new Map<string, string>([
			['novel/ch1.md', ''],
			['novel/ch2.md', '# 模板\n'],
		]);
		const app = makeMockApp(files);
		const creds = new LocalCredentialStore(app);
		creds.saveCloudS3Credentials({
			accessKeyId: 'ak',
			secretAccessKey: 'sk',
			encryptionPassphrase: '',
		});

		const settings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				preset: 'cloudflare-r2',
				endpoint: 'https://acc.r2.cloudflarestorage.com',
				bucket: 'test-bucket',
				prefix: 'wna',
				encryptEnabled: false,
			},
		};

		const s3 = createInMemoryS3Factory();
		const service = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'pc',
			isTrackedChapterFile: (f) => f.path.startsWith('novel/ch'),
			createAdapter: s3.factory,
			now: () => nowMs,
		});

		const ch1 = makeTFile('novel/ch1.md');
		const ch2 = makeTFile('novel/ch2.md');

		// 空内容新建自动存档，随后同毫秒保存第一版正文，ts 必须严格递增
		service.notifyFileCreated(ch1, '');
		await vi.waitFor(async () => {
			expect((await service.listSnapshotsForPath(ch1.path)).length).toBe(1);
		});
		const ref2 = await service.saveSnapshot(ch1.path, '第一章正文');
		const metas = await service.listSnapshotsForPath(ch1.path);
		expect(metas.length).toBe(2);
		expect(metas[0].ts).toBeGreaterThan(metas[1].ts);
		expect(await service.readSnapshotByKey(metas[1].key, ch1.path, metas[1].ts)).toBe('');
		expect(await service.readSnapshot(ref2)).toBe('第一章正文');

		// 云端已存在快照时不重复上传初始快照
		await service.flushPendingRecentIndex();
		const putsBeforeDup = s3.stats.puts;
		service.notifyFileCreated(ch1, '');
		await service.destroy();

		// 重建服务验证跨设备场景：远端已有 ch1 快照，新设备 notifyFileCreated 不应重复上传
		const service2 = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'mobile',
			isTrackedChapterFile: (f) => f.path.startsWith('novel/ch'),
			createAdapter: s3.factory,
			now: () => nowMs + 1000,
		});
		service2.notifyFileCreated(ch1, '');
		// 带模板内容的新建章节应正常保存模板初始快照
		service2.notifyFileCreated(ch2, '# 模板\n');
		await vi.waitFor(async () => {
			expect((await service2.listSnapshotsForPath(ch2.path)).length).toBe(1);
		});
		await service2.flushPendingRecentIndex();
		expect((await service2.listSnapshotsForPath(ch1.path)).length).toBe(2);
		expect(s3.stats.puts).toBe(putsBeforeDup + 2);
		const ch2Meta = (await service2.listSnapshotsForPath(ch2.path))[0];
		expect(await service2.readSnapshotByKey(ch2Meta.key, ch2.path, ch2Meta.ts)).toBe('# 模板\n');
		await service2.destroy();
	});

	it('buffers untitled file creation and flushes initial snapshot on rename or first edit', async () => {
		vi.useFakeTimers();
		const nowMs = 1_735_000_000_000;
		const files = new Map<string, string>([
			['novel/未命名.md', ''],
			['novel/ch2.md', ''],
			['novel/Untitled.md', ''],
		]);
		const app = makeMockApp(files);
		const creds = new LocalCredentialStore(app);
		creds.saveCloudS3Credentials({
			accessKeyId: 'ak',
			secretAccessKey: 'sk',
			encryptionPassphrase: '',
		});

		const settings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				preset: 'cloudflare-r2',
				endpoint: 'https://acc.r2.cloudflarestorage.com',
				bucket: 'test-bucket',
				prefix: 'wna',
				encryptEnabled: false,
				snapshotOnChapterSwitch: true,
			},
		};

		const s3 = createInMemoryS3Factory();
		const service = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'pc',
			isTrackedChapterFile: (f) => f.path.startsWith('novel/ch') || f.path.startsWith('novel/Untitled'),
			createAdapter: s3.factory,
			now: () => nowMs,
		});

		// 1) 未命名创建只缓冲不上传，改名为受跟踪章节后才上传初始 "" 快照到新路径
		const untitled = makeTFile('novel/未命名.md');
		const ch2 = makeTFile('novel/ch2.md');
		service.notifyFileCreated(untitled, '');
		await vi.advanceTimersByTimeAsync(100);
		expect(s3.stats.puts).toBe(0);

		service.notifyFileRenamed(ch2, untitled.path);
		await vi.waitFor(async () => {
			expect((await service.listSnapshotsForPath(ch2.path)).length).toBe(1);
		});
		expect((await service.listSnapshotsForPath(untitled.path)).length).toBe(0);
		const ch2Meta = (await service.listSnapshotsForPath(ch2.path))[0];
		expect(await service.readSnapshotByKey(ch2Meta.key, ch2.path, ch2Meta.ts)).toBe('');

		// 2) 未命名文件被直接编辑（且受跟踪）时先落盘初始 ""，并保持 dirty 以便切章补存正文
		const untitledEn = makeTFile('novel/Untitled.md');
		service.notifyFileCreated(untitledEn, '');
		files.set(untitledEn.path, '第一段正文');
		service.notifyFileModified(untitledEn, '第一段正文');
		await vi.waitFor(async () => {
			expect((await service.listSnapshotsForPath(untitledEn.path)).length).toBe(1);
		});
		service.notifyChapterSwitch(untitledEn);
		await vi.waitFor(async () => {
			expect((await service.listSnapshotsForPath(untitledEn.path)).length).toBe(2);
		});
		const enMetas = await service.listSnapshotsForPath(untitledEn.path);
		expect(enMetas[0].ts).toBeGreaterThan(enMetas[1].ts);
		expect(await service.readSnapshotByKey(enMetas[1].key, untitledEn.path, enMetas[1].ts)).toBe('');
		expect(await service.readSnapshotByKey(enMetas[0].key, untitledEn.path, enMetas[0].ts)).toBe('第一段正文');

		await service.destroy();
	});

	it('always saves a cloud-s3 snapshot on chapter status change', async () => {
		const chFile = makeTFile('novel/ch1.md');
		let fileContent = '---\nstatus: unwritten\n---\n第一章正文';
		chFile.stat = { ctime: 1, mtime: 1, size: fileContent.length };
		const savedSnapshots: Array<{ path: string; content: string }> = [];
		const mockRef: CloudS3SnapshotRef = {
			provider: 'cloud-s3',
			bucket: 'test-bucket',
			prefix: 'wna',
			objectKey: `snapshots/${'a'.repeat(64)}/1735000000000_pc_${'b'.repeat(8)}_5.snap.wnc1`,
			path: chFile.path,
			ts: 1_735_000_000_000,
			digest: 'b'.repeat(64),
			snapshotKey: computeCloudSnapshotKey(`snapshots/${'a'.repeat(64)}/1735000000000_pc_${'b'.repeat(8)}_5.snap.wnc1`),
		};

		const nativeMock = {
			getActiveProvider: () => 'cloud-s3',
			checkStatus: () => ({ status: 'available' as const, provider: 'cloud-s3' as const, bucket: 'test-bucket', prefix: 'wna' }),
			saveSnapshot: async (p: string, content: string) => {
				savedSnapshots.push({ path: p, content });
				return mockRef;
			},
		};

		const mockApp = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === chFile.path ? chFile : null),
				read: async () => fileContent,
			},
			workspace: {
				getLeavesOfType: () => [],
			},
			fileManager: {
				processFrontMatter: async (_f: TFile, updater: (fm: Record<string, unknown>) => void) => {
					const fm: Record<string, unknown> = { status: 'unwritten' };
					updater(fm);
					fileContent = `---\nstatus: ${String(fm.status)}\n---\n第一章正文`;
					chFile.stat = { ctime: 1, mtime: 2, size: fileContent.length };
				},
			},
		} as unknown as App;

		const mockPlugin = {
			settings: {
				snapshot: {
					provider: 'cloud-s3',
					fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
					cloudS3: {
						...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
					},
				},
			},
			services: {
				getOptional: (name: string) => (name === 'NativeSnapshotService' ? nativeMock : undefined),
			},
		} as unknown as WebNovelAssistantPlugin;

		vi.mocked(parseYaml).mockImplementationOnce((text: string) => ({
			status: /status:\s*([^\n]+)/.exec(text)?.[1]?.trim(),
		}));
		const journey = new WritingJourneyService(mockApp, mockPlugin);
		const result = await journey.changeChapterStatus({ file: chFile, toStatus: 'draft' });
		expect(result.success).toBe(true);
		expect(result.changed).toBe(true);
		expect(result.snapshotRef).toEqual(mockRef);
		expect(savedSnapshots.length).toBe(1);
		expect(savedSnapshots[0].path).toBe(chFile.path);
		await journey.destroy();
	});
});
