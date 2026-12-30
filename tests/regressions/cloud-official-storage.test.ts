import { afterEach, describe, it, expect, vi } from 'vitest';
import type { App, RequestUrlParam } from 'obsidian';
import { setLocale } from '../../src/i18n';
import {
	formatOfficialCloudPlanName,
	resolveOfficialDisplayName,
} from '../../src/ui/cloud/CloudSnapshotSettingsRenderer';
import {
	CLOUD_OFFICIAL_CREDENTIAL_SECRET_ID,
	CLOUD_OFFICIAL_DEVICE_SECRET_ID,
	LocalCredentialStore,
} from '../../src/services/cloud/LocalCredentialStore';
import {
	OFFICIAL_CLOUD_DELETE_BATCH_SIZE,
	OfficialCloudError,
	OfficialCloudStorageAdapter,
	normalizeOfficialVaultPrefix,
} from '../../src/services/cloud/OfficialCloudStorageAdapter';
import { CloudSnapshotService } from '../../src/services/cloud/CloudSnapshotService';
import { sanitizeSettingsForCloudBackup } from '../../src/services/cloud/CloudDataBackupService';
import type { CloudHttpRequester } from '../../src/services/cloud/CloudStorageAdapter';
import {
	DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
	type OfficialCloudAccountStatusDto,
} from '../../src/types/cloudSnapshot';
import type { AccurateCountSettings, SnapshotSettings } from '../../src/types/settings';
import { DEFAULT_SETTINGS } from '../../src/constants';

const API_BASE = 'https://studio.chihirokk.online/api/v1';

function makeMockApp() {
	const local = new Map<string, unknown>();
	const appLike = {
		vault: {
			getAbstractFileByPath: () => null,
			read: async () => '',
		},
		loadLocalStorage: (k: string) => local.get(k) ?? null,
		saveLocalStorage: (k: string, v: unknown) => {
			if (v === null || v === undefined) local.delete(k);
			else local.set(k, v);
		},
	};
	return { app: appLike as unknown as App, local };
}

function makeAccountStatus(
	overrides: Partial<OfficialCloudAccountStatusDto> = {}
): OfficialCloudAccountStatusDto {
	return {
		status: 'trial',
		plan: 'trial',
		usedBytes: 1024,
		quotaBytes: 50 * 1024 * 1024,
		maxObjectBytes: 10 * 1024 * 1024,
		maxSnapshotBytes: 2 * 1024 * 1024,
		maxBackupBytes: 10 * 1024 * 1024,
		expiresAt: Date.now() + 15 * 86_400_000,
		graceUntil: Date.now() + 45 * 86_400_000,
		region: 'auto',
		...overrides,
	};
}

function jsonResp(status: number, body: unknown, headers: Record<string, string> = {}) {
	return {
		status,
		headers: { 'content-type': 'application/json', ...headers },
		text: JSON.stringify(body),
		arrayBuffer: new ArrayBuffer(0),
	};
}

function errorResp(status: number, code: string, message: string) {
	return jsonResp(status, { error: { code, message } });
}

describe('OfficialCloudStorageAdapter', () => {
	it('runs sign-put -> direct PUT -> confirm-put with exact headers, body, and ETag', async () => {
		const { app } = makeMockApp();
		const store = new LocalCredentialStore(app);
		store.saveOfficialCloudCredentials({
			accessToken: 'at-1',
			refreshToken: 'rt-1',
			uid: 'u_demo',
			email: 'author@example.com',
			deviceId: 'dev-1',
		});

		const calls: RequestUrlParam[] = [];
		const onUsageUpdated = vi.fn();
		const requester: CloudHttpRequester = async (params) => {
			calls.push(params);
			if (params.url === `${API_BASE}/wna/storage/sign-put`) {
				return jsonResp(200, {
					url: 'https://r2.example.invalid/signed-put',
					headers: {
						'content-type': 'application/octet-stream',
						'content-length': '5',
					},
					expiresIn: 60,
				});
			}
			if (params.url === 'https://r2.example.invalid/signed-put') {
				return {
					status: 200,
					headers: { ETag: '"abc123etag"' },
					text: '',
					arrayBuffer: new ArrayBuffer(0),
				};
			}
			if (params.url === `${API_BASE}/wna/storage/confirm-put`) {
				return jsonResp(200, {
					ok: true,
					key: 'my-vault/meta/vault.json',
					size: 5,
					etag: 'abc123etag',
					usedBytes: 5,
					quotaBytes: 5000,
				});
			}
			throw new Error(`Unexpected URL: ${params.url}`);
		};

		const adapter = new OfficialCloudStorageAdapter({
			apiBaseUrl: API_BASE,
			prefix: 'my-vault',
			credentialStore: store,
			requester,
			onUsageUpdated,
		});

		const payload = new Uint8Array([1, 2, 3, 4, 5]);
		const res = await adapter.putObject('meta/vault.json', payload, 'application/octet-stream');

		expect(res.etag).toBe('abc123etag');
		expect(calls).toHaveLength(3);
		expect(JSON.parse(calls[0].body as string)).toEqual({
			key: 'my-vault/meta/vault.json',
			size: 5,
			contentType: 'application/octet-stream',
		});
		expect(calls[1].method).toBe('PUT');
		expect(calls[1].headers).toEqual({
			'content-type': 'application/octet-stream',
			'content-length': '5',
		});
		expect(calls[1].body).toBeInstanceOf(ArrayBuffer);
		expect(new Uint8Array(calls[1].body as ArrayBuffer)).toEqual(payload);
		expect(JSON.parse(calls[2].body as string)).toEqual({
			key: 'my-vault/meta/vault.json',
			size: 5,
			etag: 'abc123etag',
		});
		expect(onUsageUpdated).toHaveBeenCalledWith(5, 5000);
	});

	it('handles getObject (hit, sign-get 404, direct GET 404) and headObject', async () => {
		const { app } = makeMockApp();
		const store = new LocalCredentialStore(app);
		store.saveOfficialCloudCredentials({
			accessToken: 'at-1',
			refreshToken: 'rt-1',
			uid: 'u_demo',
			deviceId: 'dev-1',
		});

		const sampleBytes = new Uint8Array([9, 8, 7]);
		const requester: CloudHttpRequester = async (params) => {
			if (params.url === `${API_BASE}/wna/storage/sign-get`) {
				const body = JSON.parse(params.body as string) as { key: string };
				if (body.key === 'missing.snap.wnc1') {
					return errorResp(404, 'NOT_FOUND', 'Object not found');
				}
				if (body.key === 'r2-miss.snap.wnc1') {
					return jsonResp(200, { url: 'https://r2.example.invalid/miss', expiresIn: 60 });
				}
				return jsonResp(200, { url: 'https://r2.example.invalid/hit', expiresIn: 60 });
			}
			if (params.url === 'https://r2.example.invalid/hit') {
				return {
					status: 200,
					headers: { etag: '"e1"' },
					text: '',
					arrayBuffer: sampleBytes.slice().buffer,
				};
			}
			if (params.url === 'https://r2.example.invalid/miss') {
				return { status: 404, headers: {} as Record<string, string>, text: '', arrayBuffer: new ArrayBuffer(0) };
			}
			if (params.url === `${API_BASE}/wna/storage/head`) {
				return jsonResp(200, { exists: true, size: 3, etag: 'e1', lastModified: 12345 });
			}
			throw new Error(`Unexpected URL: ${params.url}`);
		};

		const adapter = new OfficialCloudStorageAdapter({
			apiBaseUrl: API_BASE,
			prefix: '',
			credentialStore: store,
			requester,
		});

		const hit = await adapter.getObject('snapshots/abc/1.snap.wnc1');
		expect(hit?.etag).toBe('e1');
		expect(hit?.data).toEqual(sampleBytes);
		expect(await adapter.getObject('missing.snap.wnc1')).toBeNull();
		expect(await adapter.getObject('r2-miss.snap.wnc1')).toBeNull();
		expect(await adapter.headObject('snapshots/abc/1.snap.wnc1')).toEqual({
			exists: true,
			size: 3,
			etag: 'e1',
			lastModified: 12345,
		});
	});

	it('paginates listAllObjects and strips vaultPrefix from returned keys', async () => {
		const { app } = makeMockApp();
		const store = new LocalCredentialStore(app);
		store.saveOfficialCloudCredentials({
			accessToken: 'at-1',
			refreshToken: 'rt-1',
			uid: 'u_demo',
			deviceId: 'dev-1',
		});

		const requester: CloudHttpRequester = async (params) => {
			if (params.url === `${API_BASE}/wna/storage/list`) {
				const body = JSON.parse(params.body as string) as { prefix?: string; continuationToken?: string };
				expect(body.prefix).toBe('vaultA/snapshots/');
				if (!body.continuationToken) {
					return jsonResp(200, {
						objects: [{ key: 'vaultA/snapshots/a/1.snap.wnc1', size: 10, lastModified: 1 }],
						isTruncated: true,
						nextContinuationToken: 'cursor-2',
					});
				}
				return jsonResp(200, {
					objects: [{ key: 'vaultA/snapshots/a/2.snap.wnc1', size: 20, lastModified: 2 }],
					isTruncated: false,
				});
			}
			throw new Error(`Unexpected URL: ${params.url}`);
		};

		const adapter = new OfficialCloudStorageAdapter({
			apiBaseUrl: API_BASE,
			prefix: 'vaultA',
			credentialStore: store,
			requester,
		});

		const all = await adapter.listAllObjects('snapshots/');
		expect(all.map(o => o.key)).toEqual([
			'snapshots/a/1.snap.wnc1',
			'snapshots/a/2.snap.wnc1',
		]);
	});

	it('deduplicates and batches deleteObjects at 100 keys per request', async () => {
		const { app } = makeMockApp();
		const store = new LocalCredentialStore(app);
		store.saveOfficialCloudCredentials({
			accessToken: 'at-1',
			refreshToken: 'rt-1',
			uid: 'u_demo',
			deviceId: 'dev-1',
		});

		const batchSizes: number[] = [];
		const requester: CloudHttpRequester = async (params) => {
			if (params.url === `${API_BASE}/wna/storage/delete`) {
				const body = JSON.parse(params.body as string) as { keys: string[] };
				batchSizes.push(body.keys.length);
				return jsonResp(200, { ok: true, deletedCount: body.keys.length, usedBytes: 0 });
			}
			throw new Error(`Unexpected URL: ${params.url}`);
		};

		const adapter = new OfficialCloudStorageAdapter({
			apiBaseUrl: API_BASE,
			prefix: 'v1',
			credentialStore: store,
			requester,
		});

		const keys = Array.from({ length: 235 }, (_, i) => `backups/b_${i}.backup.wnc1`);
		keys.push('backups/b_0.backup.wnc1'); // duplicate should be deduped

		await adapter.deleteObjects(keys);
		expect(OFFICIAL_CLOUD_DELETE_BATCH_SIZE).toBe(100);
		expect(batchSizes).toEqual([100, 100, 35]);
	});

	it('performs single-flight silent refresh on concurrent 401 TOKEN_EXPIRED and retries once', async () => {
		const { app } = makeMockApp();
		const store = new LocalCredentialStore(app);
		store.saveOfficialCloudCredentials({
			accessToken: 'expired-at',
			refreshToken: 'rt-1',
			uid: 'u_demo',
			deviceId: 'dev-1',
		});

		let refreshCalls = 0;
		const requester: CloudHttpRequester = async (params) => {
			if (params.url === `${API_BASE}/auth/refresh`) {
				refreshCalls += 1;
				await new Promise(resolve => setTimeout(resolve, 10));
				const body = JSON.parse(params.body as string) as { refreshToken: string; deviceId: string };
				expect(body).toEqual({ refreshToken: 'rt-1', deviceId: 'dev-1' });
				return jsonResp(200, { accessToken: 'fresh-at', refreshToken: 'rt-2' });
			}
			if (params.url === `${API_BASE}/wna/account/status`) {
				const auth = params.headers?.authorization;
				if (auth === 'Bearer expired-at') {
					return errorResp(401, 'TOKEN_EXPIRED', 'Token expired');
				}
				expect(auth).toBe('Bearer fresh-at');
				return jsonResp(200, makeAccountStatus({ status: 'active', plan: 'wna_pro_1y' }));
			}
			throw new Error(`Unexpected URL: ${params.url}`);
		};

		const adapter = new OfficialCloudStorageAdapter({
			apiBaseUrl: API_BASE,
			credentialStore: store,
			requester,
		});

		const [s1, s2] = await Promise.all([
			adapter.getAccountStatus(),
			adapter.getAccountStatus(),
		]);

		expect(refreshCalls).toBe(1);
		expect(s1.status).toBe('active');
		expect(s2.status).toBe('active');
		expect(store.getOfficialCloudCredentials()).toMatchObject({
			accessToken: 'fresh-at',
			refreshToken: 'rt-2',
			deviceId: 'dev-1',
		});
	});

	it('syncs nickname and email from account status into LocalCredentialStore', async () => {
		const { app } = makeMockApp();
		const store = new LocalCredentialStore(app);
		store.saveOfficialCloudCredentials({
			accessToken: 'at-1',
			refreshToken: 'rt-1',
			uid: 'u_demo',
			deviceId: 'dev-1',
		});

		const adapter = new OfficialCloudStorageAdapter({
			apiBaseUrl: API_BASE,
			credentialStore: store,
			requester: async () => jsonResp(200, makeAccountStatus({
				nickname: '千寻作者',
				email: 'author@example.com',
			})),
		});

		const status = await adapter.getAccountStatus();
		expect(status.nickname).toBe('千寻作者');
		expect(store.getOfficialCloudCredentials()).toMatchObject({
			nickname: '千寻作者',
			email: 'author@example.com',
		});
	});

	it('clears official session on refresh failure while preserving deviceId and S3 credentials', async () => {
		const { app } = makeMockApp();
		const store = new LocalCredentialStore(app);
		store.saveCloudS3Credentials({
			accessKeyId: 's3-ak',
			secretAccessKey: 's3-sk',
			encryptionPassphrase: 'e2ee-pass',
		});
		store.saveOfficialCloudCredentials({
			accessToken: 'expired-at',
			refreshToken: 'revoked-rt',
			uid: 'u_demo',
			email: 'author@example.com',
			deviceId: 'dev-keep',
		});

		const requester: CloudHttpRequester = async (params) => {
			if (params.url === `${API_BASE}/auth/refresh`) {
				return errorResp(401, 'UNAUTHORIZED', 'Refresh token revoked');
			}
			return errorResp(401, 'TOKEN_EXPIRED', 'Token expired');
		};

		const adapter = new OfficialCloudStorageAdapter({
			apiBaseUrl: API_BASE,
			credentialStore: store,
			requester,
		});

		await expect(adapter.getAccountStatus()).rejects.toMatchObject({
			status: 401,
			code: 'UNAUTHORIZED',
		});

		expect(store.getOfficialCloudCredentials()).toEqual({
			accessToken: '',
			refreshToken: '',
			uid: '',
			email: '',
			nickname: '',
			deviceId: 'dev-keep',
		});
		expect(store.getCloudS3Credentials()).toEqual({
			accessKeyId: 's3-ak',
			secretAccessKey: 's3-sk',
			encryptionPassphrase: 'e2ee-pass',
		});
	});

	it('allows read/list/delete/testConnection in 402 grace period while rejecting putObject', async () => {
		const { app } = makeMockApp();
		const store = new LocalCredentialStore(app);
		store.saveOfficialCloudCredentials({
			accessToken: 'at-1',
			refreshToken: 'rt-1',
			uid: 'u_demo',
			deviceId: 'dev-1',
		});

		const requester: CloudHttpRequester = async (params) => {
			if (params.url === `${API_BASE}/wna/storage/sign-put`) {
				return errorResp(402, 'PLAN_EXPIRED_GRACE', 'Read-only grace period');
			}
			if (params.url === `${API_BASE}/wna/storage/sign-get`) {
				return jsonResp(200, { url: 'https://r2.example.invalid/get', expiresIn: 60 });
			}
			if (params.url === 'https://r2.example.invalid/get') {
				return { status: 200, headers: {}, text: 'ok', arrayBuffer: new Uint8Array([1]).buffer };
			}
			if (params.url === `${API_BASE}/wna/storage/head`) {
				return jsonResp(200, { exists: true, size: 1 });
			}
			if (params.url === `${API_BASE}/wna/storage/list`) {
				return jsonResp(200, { objects: [], isTruncated: false });
			}
			if (params.url === `${API_BASE}/wna/storage/delete`) {
				return jsonResp(200, { ok: true, deletedCount: 1, usedBytes: 0 });
			}
			if (params.url === `${API_BASE}/wna/account/status`) {
				return jsonResp(200, makeAccountStatus({ status: 'grace' }));
			}
			throw new Error(`Unexpected URL: ${params.url}`);
		};

		const adapter = new OfficialCloudStorageAdapter({
			apiBaseUrl: API_BASE,
			credentialStore: store,
			requester,
		});

		await expect(adapter.putObject('meta/vault.json', '{}')).rejects.toMatchObject({
			status: 402,
			code: 'PLAN_EXPIRED_GRACE',
		});
		expect(await adapter.getObject('meta/vault.json')).not.toBeNull();
		expect((await adapter.headObject('meta/vault.json')).exists).toBe(true);
		expect((await adapter.listObjects('')).objects).toEqual([]);
		await expect(adapter.deleteObject('meta/vault.json')).resolves.toBeUndefined();
		expect(await adapter.testConnection()).toEqual({ ok: true, status: 200 });
	});

	it('passes through 403/413/429/503 business errors accurately', async () => {
		const cases: Array<[number, string]> = [
			[403, 'PLAN_EXPIRED_HARD'],
			[413, 'OBJECT_TOO_LARGE'],
			[413, 'QUOTA_EXCEEDED'],
			[429, 'RATE_LIMITED'],
			[503, 'STORAGE_NOT_CONFIGURED'],
		];

		for (const [status, code] of cases) {
			const { app } = makeMockApp();
			const store = new LocalCredentialStore(app);
			store.saveOfficialCloudCredentials({
				accessToken: 'at-1',
				refreshToken: 'rt-1',
				uid: 'u_demo',
				deviceId: 'dev-1',
			});

			const adapter = new OfficialCloudStorageAdapter({
				apiBaseUrl: API_BASE,
				credentialStore: store,
				requester: async () => errorResp(status, code, `err-${code}`),
			});

			try {
				await adapter.getAccountStatus();
				expect.unreachable(`Expected error ${code}`);
			} catch (err) {
				expect(err).toBeInstanceOf(OfficialCloudError);
				expect((err as OfficialCloudError).status).toBe(status);
				expect((err as OfficialCloudError).code).toBe(code);
			}
		}
	});

	it('supports OTP request, connect-code / email login, redeem, and logout', async () => {
		const { app } = makeMockApp();
		const store = new LocalCredentialStore(app);

		const requester: CloudHttpRequester = async (params) => {
			if (params.url === `${API_BASE}/auth/otp/request`) {
				return jsonResp(200, { ok: true, expiresInSeconds: 600 });
			}
			if (params.url === `${API_BASE}/auth/exchange`) {
				const body = JSON.parse(params.body as string) as { email?: string; scope?: string; deviceId: string };
				expect(body.scope).toBe('wna:storage');
				expect(body.deviceId.startsWith('wna-')).toBe(true);
				return jsonResp(200, {
					accessToken: 'at-new',
					refreshToken: 'rt-new',
					uid: 'u_1',
					scope: 'wna:storage',
					account: makeAccountStatus({ status: 'trial' }),
				});
			}
			if (params.url === `${API_BASE}/billing/redeem`) {
				return jsonResp(200, {
					productId: 'webnovel',
					sku: 'wna_pro_1y',
					addedDays: 365,
					account: makeAccountStatus({ status: 'active', plan: 'wna_pro_1y' }),
				});
			}
			if (params.url === `${API_BASE}/auth/logout`) {
				return jsonResp(200, { ok: true });
			}
			throw new Error(`Unexpected URL: ${params.url}`);
		};

		const adapter = new OfficialCloudStorageAdapter({
			apiBaseUrl: API_BASE,
			credentialStore: store,
			requester,
		});

		expect(await adapter.requestEmailOtp('Author@Example.com', 'zh')).toEqual({
			ok: true,
			expiresInSeconds: 600,
		});
		const login = await adapter.exchangeLogin({
			email: 'Author@Example.com',
			code: '123456',
			deviceName: 'Obsidian Desktop',
		});
		expect(login.uid).toBe('u_1');
		const savedDeviceId = store.getOfficialCloudDeviceId();
		expect(savedDeviceId).toBeTruthy();

		const redeemed = await adapter.redeemLicenseCode('WNA-AAAA-BBBB');
		expect(redeemed.addedDays).toBe(365);
		expect(redeemed.account.status).toBe('active');

		await adapter.logout();
		expect(store.getOfficialCloudCredentials()).toEqual({
			accessToken: '',
			refreshToken: '',
			uid: '',
			email: '',
			nickname: '',
			deviceId: savedDeviceId,
		});
	});

	it('isolates official credentials in LocalCredentialStore and never touches data.json', () => {
		const { app, local } = makeMockApp();
		const store = new LocalCredentialStore(app);
		store.saveOfficialCloudCredentials({
			accessToken: 'secret-access-token',
			refreshToken: 'secret-refresh-token',
			uid: 'u_999',
			email: 'writer@example.com',
		});
		const deviceId = store.getOrCreateOfficialCloudDeviceId();

		const keys = Array.from(local.keys());
		expect(keys.some(k => k.includes(CLOUD_OFFICIAL_CREDENTIAL_SECRET_ID))).toBe(true);
		expect(keys.some(k => k.includes(CLOUD_OFFICIAL_DEVICE_SECRET_ID))).toBe(true);

		const settingsJson = JSON.stringify(DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS);
		expect(settingsJson).not.toContain('secret-access-token');
		expect(settingsJson).not.toContain('secret-refresh-token');
		expect(settingsJson).not.toContain(deviceId);

		const sanitized = sanitizeSettingsForCloudBackup(DEFAULT_SETTINGS as AccurateCountSettings);
		const backupJson = JSON.stringify(sanitized);
		expect(backupJson).not.toContain('secret-access-token');
		expect(backupJson).not.toContain('secret-refresh-token');
		expect(backupJson).not.toContain(deviceId);
	});

	it('validates official vaultPrefix and works end-to-end with CloudSnapshotService encryption', async () => {
		expect(normalizeOfficialVaultPrefix('')).toEqual({ ok: true, prefix: '' });
		expect(normalizeOfficialVaultPrefix('my_vault-01')).toEqual({ ok: true, prefix: 'my_vault-01' });
		expect(normalizeOfficialVaultPrefix('foo/bar').ok).toBe(false);
		expect(normalizeOfficialVaultPrefix('中文库').ok).toBe(false);

		const { app } = makeMockApp();
		const store = new LocalCredentialStore(app);
		store.saveOfficialCloudCredentials({
			accessToken: 'at-1',
			refreshToken: 'rt-1',
			uid: 'u_e2e',
			email: 'e2e@example.com',
			deviceId: 'dev-e2e',
		});
		store.saveCloudS3Credentials({
			encryptionPassphrase: 'strong-local-passphrase',
		});

		const memoryObjects = new Map<string, Uint8Array>();
		const snapshotSettings: SnapshotSettings = {
			provider: 'cloud-s3',
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				mode: 'official',
				prefix: 'vault_e2e',
				encryptEnabled: true,
			},
		};

		const requester: CloudHttpRequester = async (params) => {
			if (params.url === `${API_BASE}/wna/storage/sign-put`) {
				const body = JSON.parse(params.body as string) as { key: string };
				return jsonResp(200, {
					url: `https://r2.example.invalid/put/${encodeURIComponent(body.key)}`,
					headers: { 'content-type': 'application/octet-stream' },
					expiresIn: 60,
				});
			}
			if (params.url.startsWith('https://r2.example.invalid/put/')) {
				const key = decodeURIComponent(params.url.slice('https://r2.example.invalid/put/'.length));
				memoryObjects.set(key, new Uint8Array(params.body as ArrayBuffer));
				return { status: 200, headers: { etag: '"ok"' }, text: '', arrayBuffer: new ArrayBuffer(0) };
			}
			if (params.url === `${API_BASE}/wna/storage/confirm-put`) {
				const body = JSON.parse(params.body as string) as { key: string; size: number };
				return jsonResp(200, {
					ok: true,
					key: body.key,
					size: body.size,
					etag: 'ok',
					usedBytes: body.size,
					quotaBytes: 50 * 1024 * 1024,
				});
			}
			if (params.url === `${API_BASE}/wna/storage/sign-get`) {
				const body = JSON.parse(params.body as string) as { key: string };
				if (!memoryObjects.has(body.key)) {
					return errorResp(404, 'NOT_FOUND', 'missing');
				}
				return jsonResp(200, {
					url: `https://r2.example.invalid/get/${encodeURIComponent(body.key)}`,
					expiresIn: 60,
				});
			}
			if (params.url.startsWith('https://r2.example.invalid/get/')) {
				const key = decodeURIComponent(params.url.slice('https://r2.example.invalid/get/'.length));
				const data = memoryObjects.get(key);
				if (!data) {
					return { status: 404, headers: {} as Record<string, string>, text: '', arrayBuffer: new ArrayBuffer(0) };
				}
				return { status: 200, headers: { etag: '"ok"' }, text: '', arrayBuffer: data.slice().buffer };
			}
			throw new Error(`Unexpected URL: ${params.url}`);
		};

		const service = new CloudSnapshotService({
			app,
			credentialStore: store,
			getSnapshotSettings: () => snapshotSettings,
			getDeviceId: () => 'dev-e2e',
			createOfficialAdapter: (config) => new OfficialCloudStorageAdapter({
				apiBaseUrl: config.apiBaseUrl,
				prefix: config.prefix,
				credentialStore: store,
				requester,
			}),
		});

		const ref = await service.saveSnapshot('Chapters/Ch01.md', '第一章 黎明之前的寂静。', {
			skipPrune: true,
		});
		expect(ref.provider).toBe('cloud-s3');
		expect(ref.bucket).toBe('official:u_e2e');
		expect(ref.prefix).toBe('vault_e2e');
		expect(memoryObjects.has('vault_e2e/meta/vault.json')).toBe(true);

		service.clearCache();
		const restored = await service.readSnapshot(ref);
		expect(restored).toBe('第一章 黎明之前的寂静。');

		const badAvail = service.getAvailability({ prefix: 'bad/prefix' });
		expect(badAvail.ok).toBe(false);
	});
});

describe('Official cloud plan & account display helpers', () => {
	afterEach(async () => {
		await setLocale('zh-CN');
	});

	it('prefers server planLabel and falls back to localized names or raw string', async () => {
		await setLocale('zh-CN');
		expect(
			formatOfficialCloudPlanName('wna_pro_1y', { zh: '服务端自定义年付', en: 'Server Annual' })
		).toBe('服务端自定义年付');
		expect(
			formatOfficialCloudPlanName('wna_event_2027', { zh: '春日限定版 (2 GB)', en: 'Spring Promo (2 GB)' })
		).toBe('春日限定版 (2 GB)');
		expect(
			formatOfficialCloudPlanName('wna_pro_1y', { zh: '   ', en: 'Server Annual' })
		).toBe('小狗云存储年付版 (1 GB)');
		expect(formatOfficialCloudPlanName('trial')).toBe('免费试用 (15天 · 50 MB)');
		expect(formatOfficialCloudPlanName('wna_pro_1y')).toBe('小狗云存储年付版 (1 GB)');
		expect(formatOfficialCloudPlanName('wna_gift_1m')).toBe('小狗云存储月度赠送版 (30天 · 1 GB)');
		expect(formatOfficialCloudPlanName('wna_custom_2y')).toBe('wna_custom_2y');
		expect(formatOfficialCloudPlanName('')).toBe('');
		expect(formatOfficialCloudPlanName(undefined)).toBe('');

		await setLocale('en');
		expect(
			formatOfficialCloudPlanName('wna_event_2027', { zh: '春日限定版 (2 GB)', en: 'Spring Promo (2 GB)' })
		).toBe('Spring Promo (2 GB)');
		expect(formatOfficialCloudPlanName('trial')).toBe('Free Trial (15d · 50 MB)');
		expect(formatOfficialCloudPlanName('wna_pro_1y')).toBe('Koinu Cloud Annual (1 GB)');
		expect(formatOfficialCloudPlanName('wna_gift_1m')).toBe('Koinu Cloud 1-Month Gift (30d · 1 GB)');
		expect(formatOfficialCloudPlanName('WNA_PRO_1Y')).toBe('Koinu Cloud Annual (1 GB)');
		expect(formatOfficialCloudPlanName('wna_custom_2y')).toBe('wna_custom_2y');

		await setLocale('zh-TW');
		expect(
			formatOfficialCloudPlanName('wna_event_2027', { zh: '春日限定版 (2 GB)', en: 'Spring Promo (2 GB)' })
		).toBe('春日限定版 (2 GB)');
		expect(formatOfficialCloudPlanName('trial')).toBe('免費試用 (15天 · 50 MB)');
		expect(formatOfficialCloudPlanName('wna_pro_1y')).toBe('小狗雲端儲存年付版 (1 GB)');
		expect(formatOfficialCloudPlanName('wna_gift_1m')).toBe('小狗雲端儲存月度贈送版 (30天 · 1 GB)');

		await setLocale('ja');
		expect(
			formatOfficialCloudPlanName('wna_event_2027', { zh: '春日限定版 (2 GB)', en: 'Spring Promo (2 GB)' })
		).toBe('Spring Promo (2 GB)');
		expect(formatOfficialCloudPlanName('trial')).toBe('無料トライアル (15日 · 50 MB)');
		expect(formatOfficialCloudPlanName('wna_pro_1y')).toBe('Koinu クラウド年額プラン (1 GB)');
		expect(formatOfficialCloudPlanName('wna_gift_1m')).toBe('Koinu クラウド 1ヶ月ギフト版 (30日 · 1 GB)');
	});

	it('prefers nickname and appends email when both are present and distinct', () => {
		expect(
			resolveOfficialDisplayName(
				makeAccountStatus({ nickname: 'Nickname', email: 'a@example.com' }),
				undefined
			)
		).toBe('Nickname (a@example.com)');

		expect(
			resolveOfficialDisplayName(
				makeAccountStatus({ nickname: 'Nickname', email: undefined }),
				{ email: 'a@example.com' }
			)
		).toBe('Nickname (a@example.com)');

		expect(
			resolveOfficialDisplayName(
				makeAccountStatus({ nickname: 'A@EXAMPLE.COM', email: 'a@example.com' }),
				undefined
			)
		).toBe('A@EXAMPLE.COM');

		expect(
			resolveOfficialDisplayName(
				makeAccountStatus({ nickname: 'Nickname', email: undefined }),
				{ email: '' }
			)
		).toBe('Nickname');

		expect(
			resolveOfficialDisplayName(
				makeAccountStatus({ nickname: undefined, email: 'a@example.com' }),
				undefined
			)
		).toBe('a@example.com');

		expect(
			resolveOfficialDisplayName(
				makeAccountStatus({ nickname: undefined, email: undefined }),
				{ nickname: '', email: '' }
			)
		).toBe('小狗云账号');
	});

	it('enforces encryptEnabled and non-empty passphrase in official Koinu Cloud mode', () => {
		const credStore = new LocalCredentialStore(new Map<string, string>() as unknown as never);
		credStore.saveOfficialCloudCredentials({
			accessToken: 'at',
			refreshToken: 'rt',
			uid: 'u1',
			email: 'a@example.com',
			deviceId: 'd1',
		});

		const settings = {
			provider: 'cloud-s3' as const,
			fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
			cloudS3: {
				...DEFAULT_SETTINGS.snapshot!.cloudS3!,
				mode: 'official' as const,
				encryptEnabled: false,
			},
		};
		const service = new CloudSnapshotService({
			app: {} as never,
			credentialStore: credStore,
			getDeviceId: () => 'd1',
			getSnapshotSettings: () => settings,
		});

		// Empty passphrase rejected even when encryptEnabled is false in settings
		const withoutPassphrase = service.getAvailability();
		expect(withoutPassphrase.ok).toBe(false);

		// With passphrase, availability forces encryptEnabled to true
		credStore.saveCloudS3Credentials({ encryptionPassphrase: 'my-secret-passphrase' });
		const withPassphrase = service.getAvailability();
		expect(withPassphrase.ok).toBe(true);
		if (withPassphrase.ok) {
			expect(withPassphrase.settings.encryptEnabled).toBe(true);
			expect(withPassphrase.passphrase).toBe('my-secret-passphrase');
		}
	});
});
