import { describe, it, expect, vi } from 'vitest';
import type { App } from 'obsidian';
import {
	CLOUD_VAULT_CANARY_KEY,
	CloudSnapshotService,
} from '../../src/services/cloud/CloudSnapshotService';
import {
	CloudDataBackupService,
	buildCloudBackupObjectKey,
} from '../../src/services/cloud/CloudDataBackupService';
import { LocalCredentialStore } from '../../src/services/cloud/LocalCredentialStore';
import { S3StorageAdapter } from '../../src/services/cloud/S3StorageAdapter';
import {
	createVaultCanary,
	sha256Hex,
	verifyVaultCanary,
} from '../../src/services/cloud/CloudCryptoHelper';
import {
	DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
	type CloudRetentionPolicy,
	type CloudS3ResolvedConfig,
} from '../../src/types/cloudSnapshot';
import type { AccurateCountSettings, SnapshotSettings } from '../../src/types/settings';
import { DEFAULT_SETTINGS } from '../../src/constants';

function createInMemoryS3Factory() {
	const store = new Map<string, Uint8Array>();
	const stats = { puts: 0, gets: 0, deletes: 0, getVaultCanary: 0 };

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
			if (key === CLOUD_VAULT_CANARY_KEY) {
				stats.getVaultCanary += 1;
			}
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

function makeDevice(options: {
	s3: ReturnType<typeof createInMemoryS3Factory>;
	nowRef: { value: number };
	maxSnapshotsPerChapter: number;
	retentionDays: number;
	maxBackups: number;
	retentionPolicyUpdatedAt?: number;
	retentionPolicyTtlMs?: number;
	onRetentionPolicySynced?: (policy: CloudRetentionPolicy) => Promise<void> | void;
}) {
	const local = new Map<string, unknown>();
	const app = {
		vault: { configDir: '.obsidian' },
		loadLocalStorage: (k: string) => local.get(k) ?? null,
		saveLocalStorage: (k: string, v: unknown) => {
			if (v === null || v === undefined) local.delete(k);
			else local.set(k, v);
		},
	} as unknown as App;

	const creds = new LocalCredentialStore(app);
	creds.saveCloudS3Credentials({
		accessKeyId: 'ak',
		secretAccessKey: 'sk',
		encryptionPassphrase: 'pw',
	});

	const snapshotSettings: SnapshotSettings = {
		provider: 'cloud-s3',
		fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
		cloudS3: {
			...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
			endpoint: 'https://r2.example.com',
			bucket: 'test-bucket',
			prefix: 'wna-test',
			encryptEnabled: true,
			maxSnapshotsPerChapter: options.maxSnapshotsPerChapter,
			retentionDays: options.retentionDays,
			maxBackups: options.maxBackups,
			...(options.retentionPolicyUpdatedAt !== undefined
				? { retentionPolicyUpdatedAt: options.retentionPolicyUpdatedAt }
				: {}),
		},
	};

	const settings: AccurateCountSettings = {
		...DEFAULT_SETTINGS,
		snapshot: snapshotSettings,
	};

	const snap = new CloudSnapshotService({
		app,
		credentialStore: creds,
		getSnapshotSettings: () => settings.snapshot,
		getDeviceId: () => 'dev',
		createAdapter: options.s3.factory,
		now: () => options.nowRef.value,
		retentionPolicyTtlMs: options.retentionPolicyTtlMs,
		onRetentionPolicySynced: options.onRetentionPolicySynced,
	});

	const backup = new CloudDataBackupService({
		app,
		cloudSnapshotService: snap,
		getPluginVersion: () => '4.3.6',
		getDeviceId: () => 'dev',
		getSettings: () => settings,
		isSettingsHealthy: () => true,
		writeLocalRescueBackup: async () => 'rescue.bak',
		applyRestoredData: async () => undefined,
		now: () => options.nowRef.value,
	});

	return { app, settings, snap, backup };
}

describe('Cloud bucket retention policy sync', () => {
	it('falls back to local settings for legacy meta/vault.json without retentionPolicy', async () => {
		const s3 = createInMemoryS3Factory();
		const nowRef = { value: 1_700_000_000_000 };
		const legacy = await createVaultCanary({ encrypt: true, passphrase: 'pw' });
		s3.store.set(CLOUD_VAULT_CANARY_KEY, new TextEncoder().encode(JSON.stringify(legacy.canary)));

		const dev = makeDevice({
			s3,
			nowRef,
			maxSnapshotsPerChapter: 42,
			retentionDays: 14,
			maxBackups: 7,
		});

		const eff = await dev.snap.getEffectiveRetentionPolicy();
		expect(eff).toEqual({
			maxSnapshotsPerChapter: 42,
			retentionDays: 14,
			maxBackups: 7,
			source: 'local',
		});
	});

	it('preserves salt and canary verbatim when saving retentionPolicy', async () => {
		const s3 = createInMemoryS3Factory();
		const nowRef = { value: 1_700_000_000_000 };
		const created = await createVaultCanary({ encrypt: true, passphrase: 'pw' });
		s3.store.set(CLOUD_VAULT_CANARY_KEY, new TextEncoder().encode(JSON.stringify(created.canary)));

		const dev = makeDevice({
			s3,
			nowRef,
			maxSnapshotsPerChapter: 100,
			retentionDays: 90,
			maxBackups: 30,
		});

		const saved = await dev.snap.saveVaultRetentionPolicy({
			maxSnapshotsPerChapter: 80,
			retentionDays: 60,
			maxBackups: 20,
		});
		expect(saved).toEqual({
			maxSnapshotsPerChapter: 80,
			retentionDays: 60,
			maxBackups: 20,
			updatedAt: 1_700_000_000_000,
		});

		const rawJson = JSON.parse(new TextDecoder().decode(s3.store.get(CLOUD_VAULT_CANARY_KEY)!)) as Record<string, unknown>;
		expect(rawJson.version).toBe(1);
		expect(rawJson.encrypted).toBe(true);
		expect(rawJson.salt).toBe(created.canary.salt);
		expect(rawJson.canary).toBe(created.canary.canary);
		expect(rawJson.createdAt).toBe(created.canary.createdAt);

		const verify = await verifyVaultCanary(rawJson as unknown as Parameters<typeof verifyVaultCanary>[0], 'pw');
		expect(verify.ok).toBe(true);
	});

	it('uses cloud retentionPolicy when pruning so a stricter device does not delete older history', async () => {
		const s3 = createInMemoryS3Factory();
		const nowRef = { value: 1_700_000_000_000 };

		const syncedSpy = vi.fn();
		const devA = makeDevice({
			s3,
			nowRef,
			maxSnapshotsPerChapter: 50,
			retentionDays: 90,
			maxBackups: 30,
		});
		const devB = makeDevice({
			s3,
			nowRef,
			maxSnapshotsPerChapter: 1,
			retentionDays: 1,
			maxBackups: 1,
			retentionPolicyUpdatedAt: 100,
			onRetentionPolicySynced: syncedSpy,
		});

		// A 创建 meta/vault.json 并写入宽松策略（50 份 / 90 天 / 30 备份）
		await devA.snap.saveVaultRetentionPolicy({
			maxSnapshotsPerChapter: 50,
			retentionDays: 90,
			maxBackups: 30,
			updatedAt: nowRef.value,
		});

		// 制造 3 份 5 天前的章节快照和 3 份备份
		const oldTs = nowRef.value - 5 * 86_400_000;
		const pathHash = await sha256Hex('book/ch1.md');
		s3.store.set(`snapshots/${pathHash}/${oldTs}_devA_aaaa1111_100.snap.wnc1`, new Uint8Array([1]));
		s3.store.set(`snapshots/${pathHash}/${oldTs + 1000}_devA_bbbb2222_120.snap.wnc1`, new Uint8Array([2]));
		s3.store.set(`snapshots/${pathHash}/${oldTs + 2000}_devA_cccc3333_140.snap.wnc1`, new Uint8Array([3]));

		s3.store.set(buildCloudBackupObjectKey(oldTs, 'devA', 1, 1, 0), new Uint8Array([1]));
		s3.store.set(buildCloudBackupObjectKey(oldTs + 1000, 'devA', 2, 1, 0), new Uint8Array([2]));
		s3.store.set(buildCloudBackupObjectKey(oldTs + 2000, 'devA', 3, 1, 0), new Uint8Array([3]));

		// B 本地虽然填了 1/1/1，但清理前应读取云端 50/90/30，故一份都不能删
		expect(await devB.snap.pruneChapterSnapshots('book/ch1.md')).toBe(0);
		expect(await devB.backup.pruneBackups()).toBe(0);
		expect(s3.stats.deletes).toBe(0);
		expect(syncedSpy).toHaveBeenCalledWith(expect.objectContaining({
			maxSnapshotsPerChapter: 50,
			retentionDays: 90,
			maxBackups: 30,
		}));
	});

	it('caches retention policy within TTL and refreshes after TTL expires or force=true', async () => {
		const s3 = createInMemoryS3Factory();
		const nowRef = { value: 1_700_000_000_000 };
		const dev = makeDevice({
			s3,
			nowRef,
			maxSnapshotsPerChapter: 100,
			retentionDays: 90,
			maxBackups: 30,
			retentionPolicyTtlMs: 60_000,
		});

		await dev.snap.saveVaultRetentionPolicy({
			maxSnapshotsPerChapter: 100,
			retentionDays: 90,
			maxBackups: 30,
			updatedAt: nowRef.value,
		});
		const getsAfterSave = s3.stats.getVaultCanary;

		// TTL 内不重复请求
		nowRef.value += 10_000;
		await dev.snap.refreshVaultRetentionPolicy();
		expect(s3.stats.getVaultCanary).toBe(getsAfterSave);

		// force=true 强制刷新
		await dev.snap.refreshVaultRetentionPolicy({ force: true });
		expect(s3.stats.getVaultCanary).toBe(getsAfterSave + 1);

		// TTL 过期后自动刷新
		nowRef.value += 61_000;
		await dev.snap.refreshVaultRetentionPolicy();
		expect(s3.stats.getVaultCanary).toBe(getsAfterSave + 2);
	});
});
