import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	CLOUD_RECENT_INDEX_KEY,
	CloudSnapshotService,
} from '../../src/services/cloud/CloudSnapshotService';
import {
	CLOUD_RELAY_AUTO_ENABLED_KEY,
	CLOUD_RELAY_BASELINES_KEY,
	CloudChapterRelayService,
	validateRelayChapterPath,
} from '../../src/services/cloud/CloudChapterRelayService';
import { LocalCredentialStore } from '../../src/services/cloud/LocalCredentialStore';
import {
	OfficialCloudError,
	OfficialCloudStorageAdapter,
} from '../../src/services/cloud/OfficialCloudStorageAdapter';
import { S3StorageAdapter } from '../../src/services/cloud/S3StorageAdapter';
import { sha256Hex } from '../../src/services/cloud/CloudCryptoHelper';
import {
	DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
	type CloudOfficialResolvedConfig,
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
		},
		loadLocalStorage: (k: string) => local.get(k) ?? null,
		saveLocalStorage: (k: string, v: unknown) => {
			if (v === null || v === undefined) local.delete(k);
			else local.set(k, v);
		},
	};

	return { app: appLike as unknown as App, files, folders, local };
}

function createInMemoryStorage() {
	const store = new Map<string, Uint8Array>();
	const puts: string[] = [];

	const attachMocks = (adapter: S3StorageAdapter | OfficialCloudStorageAdapter): void => {
		const target = adapter as S3StorageAdapter;
		vi.spyOn(target, 'testConnection').mockResolvedValue({ ok: true, status: 200 });
		vi.spyOn(target, 'putObject').mockImplementation(async (key, body) => {
			puts.push(key);
			const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
			store.set(key, bytes);
			return { etag: 'mock-etag' };
		});
		vi.spyOn(target, 'getObject').mockImplementation(async (key) => {
			const data = store.get(key);
			return data ? { data: new Uint8Array(data), etag: 'mock-etag' } : null;
		});
		vi.spyOn(target, 'listObjects').mockImplementation(async (prefix = '', opts) => {
			const objects = Array.from(store.entries())
				.filter(([k]) => !prefix || k.startsWith(prefix))
				.map(([k, v]) => ({ key: k, size: v.byteLength, lastModified: 1 }));
			const maxKeys = opts?.maxKeys ?? objects.length;
			return { objects: objects.slice(0, maxKeys), isTruncated: objects.length > maxKeys };
		});
		vi.spyOn(target, 'listAllObjects').mockImplementation(async (prefix = '') => {
			return Array.from(store.entries())
				.filter(([k]) => !prefix || k.startsWith(prefix))
				.map(([k, v]) => ({ key: k, size: v.byteLength, lastModified: 1 }));
		});
		vi.spyOn(target, 'deleteObjects').mockImplementation(async (keys) => {
			for (const k of keys) store.delete(k);
		});
	};

	const s3Factory = (config: CloudS3ResolvedConfig): S3StorageAdapter => {
		const adapter = new S3StorageAdapter(config);
		attachMocks(adapter);
		return adapter;
	};
	const officialFactory = (
		config: CloudOfficialResolvedConfig,
		credentialStore: LocalCredentialStore
	): OfficialCloudStorageAdapter => {
		const adapter = new OfficialCloudStorageAdapter({
			apiBaseUrl: config.apiBaseUrl,
			prefix: config.prefix,
			credentialStore,
		});
		attachMocks(adapter);
		return adapter;
	};

	return { store, puts, s3Factory, officialFactory };
}

describe('Cloud recent chapters index & bulk initial backup', () => {
	it('encrypts meta/recent.wnc1, merges by path keeping newer ts, and caps at 20 entries', async () => {
		const { app } = makeVaultApp();
		const creds = new LocalCredentialStore(app);
		creds.saveCloudS3Credentials({
			accessKeyId: 'ak',
			secretAccessKey: 'sk',
			encryptionPassphrase: 'pass-recent-index',
		});

		const storage = createInMemoryStorage();
		let nowMs = 1_700_000_000_000;
		const settings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				mode: 'custom-s3',
				endpoint: 'https://acc.r2.cloudflarestorage.com',
				bucket: 'b',
				encryptEnabled: true,
			},
		};

		const service = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'pc01',
			createAdapter: storage.s3Factory,
			now: () => nowMs,
		});

		for (let i = 1; i <= 23; i++) {
			nowMs += 1_000;
			await service.saveSnapshot(`Book/Ch${i}.md`, `第 ${i} 章秘密正文`, { skipPrune: true });
		}
		await service.flushPendingRecentIndex();

		const rawIndex = storage.store.get(CLOUD_RECENT_INDEX_KEY);
		expect(rawIndex).toBeDefined();
		const rawText = new TextDecoder('utf-8', { fatal: false }).decode(rawIndex!);
		expect(rawText).not.toContain('Book/Ch23.md');
		expect(rawText).not.toContain('秘密正文');

		const entries = await service.readRecentChaptersIndex();
		expect(entries).toHaveLength(20);
		expect(entries[0].path).toBe('Book/Ch23.md');
		expect(entries[19].path).toBe('Book/Ch4.md');
	});

	it('bulk initial backup skips unchanged chapters, writes recent index once, supports cancel, 429 retry, and 402 abort', async () => {
		const { app } = makeVaultApp({
			'Book/Ch1.md': 'unchanged content',
			'Book/Ch2.md': 'new chapter two',
			'Book/Ch3.md': 'new chapter three',
		});
		const creds = new LocalCredentialStore(app);
		creds.saveOfficialCloudCredentials({
			accessToken: 'at-1',
			refreshToken: 'rt-1',
			uid: 'u_bulk',
			deviceId: 'dev-pc',
		});
		creds.saveCloudS3Credentials({ encryptionPassphrase: 'pass' });

		const storage = createInMemoryStorage();
		let nowMs = 1_700_000_000_000;
		const settings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				mode: 'official',
				prefix: 'vault_bulk',
				encryptEnabled: true,
			},
		};

		const service = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'pc01',
			createOfficialAdapter: (cfg) => storage.officialFactory(cfg, creds),
			now: () => nowMs,
		});

		// Pre-seed Ch1 so bulk init skips it
		await service.saveSnapshot('Book/Ch1.md', 'unchanged content', { skipPrune: true });
		await service.flushPendingRecentIndex();
		storage.puts.length = 0;

		const eligible = [
			makeTFile('Book/Ch1.md', 300),
			makeTFile('Book/Ch2.md', 200),
			makeTFile('Book/Ch3.md', 100),
		];

		const res1 = await service.backupAllChaptersInitial({
			getEligibleFiles: () => eligible,
			delayMs: 0,
		});
		expect(res1).toMatchObject({ total: 3, uploaded: 2, skipped: 1, failed: 0, cancelled: false });
		// meta/recent.wnc1 flushed once at the end, not per chapter
		expect(storage.puts.filter(k => k === CLOUD_RECENT_INDEX_KEY)).toHaveLength(1);

		// Cancel test
		const signal = { cancelled: true };
		const resCancel = await service.backupAllChaptersInitial({
			getEligibleFiles: () => eligible,
			signal,
			delayMs: 0,
		});
		expect(resCancel.cancelled).toBe(true);
		expect(resCancel.uploaded).toBe(0);

		// 429 retry then success + 402 fatal abort (use isolated storage so Ch2 is not skipped)
		const storage2 = createInMemoryStorage();
		const { app: app2 } = makeVaultApp({
			'Book/Ch2.md': 'new chapter two',
			'Book/Ch3.md': 'new chapter three',
			'Book/Ch4.md': 'should not run',
		});
		const service2 = new CloudSnapshotService({
			app: app2,
			credentialStore: creds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'pc01',
			createOfficialAdapter: (cfg) => storage2.officialFactory(cfg, creds),
			now: () => nowMs,
		});
		const saveSpy = vi.spyOn(service2, 'saveSnapshot');
		let ch2Attempt = 0;
		saveSpy.mockImplementation(async (p) => {
			if (p === 'Book/Ch2.md') {
				ch2Attempt += 1;
				if (ch2Attempt === 1) throw new OfficialCloudError(429, 'RATE_LIMITED', 'retry');
				return {
					provider: 'cloud-s3',
					bucket: 'official:u_bulk',
					prefix: 'vault_bulk',
					objectKey: 'snapshots/x/2.snap.wnc1',
					path: p,
					ts: nowMs++,
					digest: await sha256Hex('new chapter two'),
					snapshotKey: 2,
				};
			}
			throw new OfficialCloudError(402, 'PLAN_EXPIRED_GRACE', 'grace');
		});

		const resFatal = await service2.backupAllChaptersInitial({
			getEligibleFiles: () => [
				makeTFile('Book/Ch2.md', 300),
				makeTFile('Book/Ch3.md', 200),
				makeTFile('Book/Ch4.md', 100),
			],
			concurrency: 1,
			delayMs: 0,
			rateLimitRetryDelayMs: 0,
		});
		expect(ch2Attempt).toBe(2);
		expect(resFatal.uploaded).toBe(1);
		expect(resFatal.failed).toBe(1);
		expect(resFatal.errors[0].path).toBe('Book/Ch3.md');
	});
});

describe('CloudChapterRelayService (single-device safe auto-sync)', () => {
	it('validates chapter paths and keeps toggle/baselines strictly local', () => {
		expect(validateRelayChapterPath('Vol1/Ch01.md', '.obsidian')).toEqual({ ok: true, path: 'Vol1/Ch01.md' });
		expect(validateRelayChapterPath('../escape.md', '.obsidian').ok).toBe(false);
		expect(validateRelayChapterPath('/abs.md', '.obsidian').ok).toBe(false);
		expect(validateRelayChapterPath('.obsidian/data.md', '.obsidian').ok).toBe(false);
		expect(validateRelayChapterPath('.trash/old.md', '.obsidian').ok).toBe(false);
		expect(validateRelayChapterPath('notes.txt', '.obsidian').ok).toBe(false);

		const { app, local } = makeVaultApp();
		const creds = new LocalCredentialStore(app);
		const snap = new CloudSnapshotService({
			app,
			credentialStore: creds,
			getSnapshotSettings: () => ({
				provider: 'cloud-s3',
				fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
				cloudS3: { ...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS },
			}),
			getDeviceId: () => 'm1',
		});
		const relay = new CloudChapterRelayService({
			app,
			cloudSnapshotService: snap,
			getSnapshotSettings: () => ({
				provider: 'cloud-s3',
				fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
				cloudS3: { ...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS },
			}),
		});

		expect(relay.isAutoSyncEnabled()).toBe(false);
		relay.setAutoSyncEnabled(true);
		expect(relay.isAutoSyncEnabled()).toBe(true);
		relay.setBaseline('Book/Ch1.md', 'a'.repeat(64), 100);
		expect(local.has(CLOUD_RELAY_AUTO_ENABLED_KEY)).toBe(true);
		expect(local.has(CLOUD_RELAY_BASELINES_KEY)).toBe(true);
	});

	it('auto-applies new-file and unmodified updates, blocks conflicts, and supports save-copy / overwrite / keep-local', async () => {
		const storage = createInMemoryStorage();
		let nowMs = 1_700_000_000_000;

		const settings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				mode: 'custom-s3',
				endpoint: 'https://acc.r2.cloudflarestorage.com',
				bucket: 'b',
				encryptEnabled: true,
			},
		};

		// PC side uploads 3 chapters
		const pcVault = makeVaultApp();
		const pcCreds = new LocalCredentialStore(pcVault.app);
		pcCreds.saveCloudS3Credentials({ accessKeyId: 'ak', secretAccessKey: 'sk', encryptionPassphrase: 'shared-pass' });
		const pcSnap = new CloudSnapshotService({
			app: pcVault.app,
			credentialStore: pcCreds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'pc',
			createAdapter: storage.s3Factory,
			now: () => nowMs,
		});

		await pcSnap.saveSnapshot('Vol2/NewCh.md', '电脑新建章节', { skipPrune: true });
		nowMs += 1_000;
		const oldBase = '第一章初始内容';
		await pcSnap.saveSnapshot('Vol1/Ch1.md', oldBase, { skipPrune: true });
		nowMs += 1_000;
		await pcSnap.saveSnapshot('Vol1/Conflict.md', '电脑版本', { skipPrune: true });

		// Phone side has unmodified Ch1 (matching baseline) and locally-edited Conflict
		const phoneVault = makeVaultApp({
			'Vol1/Ch1.md': oldBase,
			'Vol1/Conflict.md': '手机本地改过的版本',
		});
		const phoneCreds = new LocalCredentialStore(phoneVault.app);
		phoneCreds.saveCloudS3Credentials({ accessKeyId: 'ak', secretAccessKey: 'sk', encryptionPassphrase: 'shared-pass' });
		const phoneSnap = new CloudSnapshotService({
			app: phoneVault.app,
			credentialStore: phoneCreds,
			getSnapshotSettings: () => settings,
			getDeviceId: () => 'phone',
			createAdapter: storage.s3Factory,
			now: () => nowMs,
		});
		const relay = new CloudChapterRelayService({
			app: phoneVault.app,
			cloudSnapshotService: phoneSnap,
			getSnapshotSettings: () => settings,
			now: () => nowMs,
		});

		relay.setBaseline('Vol1/Ch1.md', await sha256Hex(oldBase), nowMs - 10_000);
		nowMs += 2_000;
		await pcSnap.saveSnapshot('Vol1/Ch1.md', '电脑续写后的第一章', { skipPrune: true });
		await pcSnap.flushPendingRecentIndex();

		const syncRes = await relay.syncLatestChapters({ autoApplySafe: true });
		expect(syncRes.autoApplied.map(e => e.path).sort()).toEqual(['Vol1/Ch1.md', 'Vol2/NewCh.md']);
		expect(syncRes.conflicts.map(c => c.entry.path)).toEqual(['Vol1/Conflict.md']);
		expect(phoneVault.files.get('Vol2/NewCh.md')).toBe('电脑新建章节');
		expect(phoneVault.folders.has('Vol2')).toBe(true);
		expect(phoneVault.files.get('Vol1/Ch1.md')).toBe('电脑续写后的第一章');
		expect(phoneVault.files.get('Vol1/Conflict.md')).toBe('手机本地改过的版本');

		// Conflict resolution: save-copy preserves local file
		const conflictEntry = syncRes.conflicts[0].entry;
		const copyRes = await relay.applyCloudEntry(conflictEntry, 'save-copy');
		expect(copyRes.appliedPath).toContain('Vol1/Conflict (cloud ');
		expect(phoneVault.files.get(copyRes.appliedPath!)).toBe('电脑版本');
		expect(phoneVault.files.get('Vol1/Conflict.md')).toBe('手机本地改过的版本');

		// Conflict resolution: keep-local silences conflict for current cloud version
		await relay.applyCloudEntry(conflictEntry, 'keep-local');
		const recheck = await relay.checkRecentChapters();
		expect(recheck.find(i => i.entry.path === 'Vol1/Conflict.md')?.status).toBe('up-to-date');

		// Conflict resolution: overwrite replaces local content cleanly
		await relay.applyCloudEntry(conflictEntry, 'overwrite');
		expect(phoneVault.files.get('Vol1/Conflict.md')).toBe('电脑版本');
	});
});
