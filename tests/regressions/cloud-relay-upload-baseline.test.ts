import { describe, it, expect, vi } from 'vitest';
import { TFile, type App } from 'obsidian';
import {
	CloudSnapshotService,
	sanitizeDeviceTag,
} from '../../src/services/cloud/CloudSnapshotService';
import { CloudChapterRelayService } from '../../src/services/cloud/CloudChapterRelayService';
import { LocalCredentialStore } from '../../src/services/cloud/LocalCredentialStore';
import { S3StorageAdapter } from '../../src/services/cloud/S3StorageAdapter';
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
			process: async (file: { path: string }, fn: (data: string) => string) => {
				const prev = files.get(file.path) ?? '';
				const next = fn(prev);
				files.set(file.path, next);
				return next;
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

function createSharedStorage() {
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

function createDevice(
	deviceId: string,
	storage: ReturnType<typeof createSharedStorage>,
	getNow: () => number,
	initialFiles: Record<string, string> = {}
) {
	const vault = makeVaultApp(initialFiles);
	const creds = new LocalCredentialStore(vault.app);
	creds.saveCloudS3Credentials({
		accessKeyId: 'ak',
		secretAccessKey: 'sk',
		encryptionPassphrase: 'shared-passphrase',
	});
	const settings: SnapshotSettings = {
		provider: 'cloud-s3',
		fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
		cloudS3: {
			...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
			mode: 'custom-s3',
			endpoint: 'https://acc.r2.cloudflarestorage.com',
			bucket: 'test-bucket',
			encryptEnabled: true,
		},
	};

	let relay!: CloudChapterRelayService;
	const snap = new CloudSnapshotService({
		app: vault.app,
		credentialStore: creds,
		getSnapshotSettings: () => settings,
		getDeviceId: () => deviceId,
		createAdapter: storage.s3Factory,
		now: getNow,
		getRelayBaseDigests: (path: string) => relay.getUploadBaseDigests(path),
		onChapterSnapshotsUploaded: (entries) => relay.recordLocalSnapshotsUploaded(entries),
	});
	relay = new CloudChapterRelayService({
		app: vault.app,
		cloudSnapshotService: snap,
		getSnapshotSettings: () => settings,
		getLocalDeviceTag: () => sanitizeDeviceTag(deviceId),
		now: getNow,
	});
	relay.setAutoSyncEnabled(true);

	const writeAndUpload = async (path: string, content: string) => {
		vault.files.set(path, content);
		await snap.saveSnapshot(path, content, { skipPrune: true });
		await snap.flushPendingRecentIndex();
	};

	return { vault, snap, relay, writeAndUpload };
}

describe('CloudChapterRelayService upload baseline & lineage auto-sync', () => {
	it('auto-syncs two-device ping-pong edits without conflict modal even after multiple saves on the peer', async () => {
		const storage = createSharedStorage();
		let nowMs = 1_700_000_000_000;

		const pc = createDevice('pc-device', storage, () => nowMs);
		const phone = createDevice('phone-device', storage, () => nowMs);

		// 1. PC writes v1 and uploads
		await pc.writeAndUpload('Book/Ch01.md', '第一章：初稿内容');

		// 2. Phone auto-syncs -> new file created silently
		nowMs += 1_000;
		const phonePull1 = await phone.relay.syncLatestChapters({ autoApplySafe: true });
		expect(phonePull1.conflicts).toHaveLength(0);
		expect(phonePull1.autoApplied.map(e => e.path)).toEqual(['Book/Ch01.md']);
		expect(phone.vault.files.get('Book/Ch01.md')).toBe('第一章：初稿内容');

		// 3. Phone edits multiple times (simulating multiple auto-snapshots in one session)
		nowMs += 1_000;
		await phone.writeAndUpload('Book/Ch01.md', '第一章：手机续写第一段');
		nowMs += 1_000;
		await phone.writeAndUpload('Book/Ch01.md', '第一章：手机续写第二段');
		nowMs += 1_000;
		await phone.writeAndUpload('Book/Ch01.md', '第一章：手机续写定稿');

		// 4. PC returns and auto-syncs -> should auto-apply silently without conflict!
		nowMs += 1_000;
		const pcPull1 = await pc.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pcPull1.conflicts).toHaveLength(0);
		expect(pcPull1.autoApplied.map(e => e.path)).toEqual(['Book/Ch01.md']);
		expect(pc.vault.files.get('Book/Ch01.md')).toBe('第一章：手机续写定稿');

		// 5. PC continues writing -> uploads -> Phone returns and auto-applies silently!
		nowMs += 1_000;
		await pc.writeAndUpload('Book/Ch01.md', '第一章：手机续写定稿\n电脑继续收尾');
		nowMs += 1_000;
		const phonePull2 = await phone.relay.syncLatestChapters({ autoApplySafe: true });
		expect(phonePull2.conflicts).toHaveLength(0);
		expect(phonePull2.autoApplied.map(e => e.path)).toEqual(['Book/Ch01.md']);
		expect(phone.vault.files.get('Book/Ch01.md')).toBe('第一章：手机续写定稿\n电脑继续收尾');
	});

	it('auto-syncs across a 3-device chain (A -> B -> C -> A) without conflict', async () => {
		const storage = createSharedStorage();
		let nowMs = 1_700_000_000_000;

		const devA = createDevice('dev-a', storage, () => nowMs);
		const devB = createDevice('dev-b', storage, () => nowMs);
		const devC = createDevice('dev-c', storage, () => nowMs);

		await devA.writeAndUpload('Book/Ch02.md', '版本A');
		nowMs += 1_000;
		await devB.relay.syncLatestChapters({ autoApplySafe: true });
		nowMs += 1_000;
		await devB.writeAndUpload('Book/Ch02.md', '版本A -> B');

		nowMs += 1_000;
		await devC.relay.syncLatestChapters({ autoApplySafe: true });
		nowMs += 1_000;
		await devC.writeAndUpload('Book/Ch02.md', '版本A -> B -> C');

		// Device A skipped B and only sees C -> C's baseDigests includes A's version
		nowMs += 1_000;
		const pullA = await devA.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pullA.conflicts).toHaveLength(0);
		expect(pullA.autoApplied.map(e => e.path)).toEqual(['Book/Ch02.md']);
		expect(devA.vault.files.get('Book/Ch02.md')).toBe('版本A -> B -> C');
	});

	it('still detects real concurrent offline conflicts and never silently overwrites diverged uploads', async () => {
		const storage = createSharedStorage();
		let nowMs = 1_700_000_000_000;

		const pc = createDevice('pc-device', storage, () => nowMs);
		const phone = createDevice('phone-device', storage, () => nowMs);

		// Shared base v1
		await pc.writeAndUpload('Book/Ch03.md', '共同基线 v1');
		nowMs += 1_000;
		await phone.relay.syncLatestChapters({ autoApplySafe: true });

		// Both devices edit independently without pulling each other's changes
		nowMs += 1_000;
		await pc.writeAndUpload('Book/Ch03.md', '电脑离线修改版 v2a');
		nowMs += 1_000;
		await phone.writeAndUpload('Book/Ch03.md', '手机离线修改版 v2b');

		// PC checks: phone's v2b was based on v1, NOT v2a -> MUST be conflict!
		nowMs += 1_000;
		const pcPull = await pc.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pcPull.autoApplied).toHaveLength(0);
		expect(pcPull.conflicts).toHaveLength(1);
		expect(pcPull.conflicts[0].entry.path).toBe('Book/Ch03.md');
		expect(pc.vault.files.get('Book/Ch03.md')).toBe('电脑离线修改版 v2a');
	});

	it('seeds baseline when identical files already exist on both devices and avoids false conflict later', async () => {
		const storage = createSharedStorage();
		let nowMs = 1_700_000_000_000;

		const pc = createDevice('pc-device', storage, () => nowMs, { 'Book/Ch04.md': '初始相同文本' });
		const phone = createDevice('phone-device', storage, () => nowMs, { 'Book/Ch04.md': '初始相同文本' });

		// PC uploads existing chapter; Phone checks and sees identical content (up-to-date)
		await pc.writeAndUpload('Book/Ch04.md', '初始相同文本');
		nowMs += 1_000;
		const phoneCheck = await phone.relay.syncLatestChapters({ autoApplySafe: true });
		expect(phoneCheck.conflicts).toHaveLength(0);
		expect(phoneCheck.upToDateCount).toBe(1);

		// Phone edits and uploads -> PC should silently auto-pull!
		nowMs += 1_000;
		await phone.writeAndUpload('Book/Ch04.md', '初始相同文本 + 手机追加');
		nowMs += 1_000;
		const pcPull = await pc.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pcPull.conflicts).toHaveLength(0);
		expect(pcPull.autoApplied.map(e => e.path)).toEqual(['Book/Ch04.md']);
		expect(pc.vault.files.get('Book/Ch04.md')).toBe('初始相同文本 + 手机追加');
	});

	it('handles cross-device clock skew when peer clock is behind uploader clock', async () => {
		const storage = createSharedStorage();
		let pcNow = 1_700_000_120_000;
		let phoneNow = 1_700_000_060_000; // Phone clock is 60s behind PC

		const pc = createDevice('pc-device', storage, () => pcNow);
		const phone = createDevice('phone-device', storage, () => phoneNow);

		await pc.writeAndUpload('Book/Ch05.md', '电脑高时钟版本');
		phoneNow += 1_000;
		await phone.relay.syncLatestChapters({ autoApplySafe: true });

		// Phone edits and uploads while its wall clock is still behind PC's previous ts
		phoneNow += 1_000;
		await phone.writeAndUpload('Book/Ch05.md', '手机低时钟续写版本');

		// PC checks and should see phone's newer logical ts and auto-apply cleanly
		pcNow += 1_000;
		const pcPull = await pc.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pcPull.conflicts).toHaveLength(0);
		expect(pcPull.autoApplied.map(e => e.path)).toEqual(['Book/Ch05.md']);
		expect(pc.vault.files.get('Book/Ch05.md')).toBe('手机低时钟续写版本');
	});

	it('preserves keep-local protection when remote advances further, and allows peer auto-pull once local uploads', async () => {
		const storage = createSharedStorage();
		let nowMs = 1_700_000_000_000;

		const pc = createDevice('pc-device', storage, () => nowMs, { 'Book/Ch06.md': '电脑保留版' });
		const phone = createDevice('phone-device', storage, () => nowMs, { 'Book/Ch06.md': '手机初始版' });

		await phone.writeAndUpload('Book/Ch06.md', '手机初始版');
		nowMs += 1_000;

		// PC sees conflict and chooses keep-local
		const pcConflict = await pc.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pcConflict.conflicts).toHaveLength(1);
		await pc.relay.applyCloudEntry(pcConflict.conflicts[0].entry, 'keep-local');

		// Phone advances without knowing PC kept local -> PC must still see conflict, not silently lose kept local file
		nowMs += 1_000;
		await phone.writeAndUpload('Book/Ch06.md', '手机再次修改版');
		nowMs += 1_000;
		const pcRecheck = await pc.relay.syncLatestChapters({ autoApplySafe: true });
		expect(pcRecheck.conflicts).toHaveLength(1);
		expect(pc.vault.files.get('Book/Ch06.md')).toBe('电脑保留版');

		// PC resolves again with keep-local, then edits & uploads -> Phone should auto-pull PC's version silently
		await pc.relay.applyCloudEntry(pcRecheck.conflicts[0].entry, 'keep-local');
		nowMs += 1_000;
		await pc.writeAndUpload('Book/Ch06.md', '电脑合并定稿版');
		nowMs += 1_000;
		const phonePull = await phone.relay.syncLatestChapters({ autoApplySafe: true });
		expect(phonePull.conflicts).toHaveLength(0);
		expect(phonePull.autoApplied.map(e => e.path)).toEqual(['Book/Ch06.md']);
		expect(phone.vault.files.get('Book/Ch06.md')).toBe('电脑合并定稿版');
	});
});
