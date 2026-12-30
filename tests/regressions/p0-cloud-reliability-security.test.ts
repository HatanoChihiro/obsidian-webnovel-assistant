import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TFile } from 'obsidian';
import { OfficialCloudStorageAdapter, OfficialCloudError } from '../../src/services/cloud/OfficialCloudStorageAdapter';
import { cloudHttpRequest, CloudHttpTimeoutError, raceWithTimeout } from '../../src/services/cloud/cloudHttpRequest';
import { LocalCredentialStore, FAST_NOTE_SYNC_TOKEN_SECRET_ID } from '../../src/services/cloud/LocalCredentialStore';
import { CloudSnapshotService, CLOUD_RECENT_INDEX_KEY } from '../../src/services/cloud/CloudSnapshotService';
import { CloudDataBackupService } from '../../src/services/cloud/CloudDataBackupService';
import { CloudDataSyncService } from '../../src/services/cloud/CloudDataSyncService';
import { CloudChapterRelayService } from '../../src/services/cloud/CloudChapterRelayService';
import { S3StorageError } from '../../src/services/cloud/S3StorageAdapter';
import { encodeCloudPayload, decodeCloudText, sha256Hex } from '../../src/services/cloud/CloudCryptoHelper';
import { NativeSnapshotService } from '../../src/services/NativeSnapshotService';
import { resolveFastNoteSyncConfig } from '../../src/services/FastNoteSyncSnapshotClient';
import type { AccurateCountSettings } from '../../src/types/settings';
import { DEFAULT_CLOUD_DATA_SYNC_CONFIG, DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS } from '../../src/types/cloudSnapshot';

const API_BASE = 'https://cloud.example.com/api';

describe('P0 Cloud Reliability & Security Regressions', () => {
	let origWindow: unknown;

	beforeEach(() => {
		origWindow = (globalThis as Record<string, unknown>).window;
		(globalThis as Record<string, unknown>).window = {
			setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
			clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
			moment: () => ({ format: () => '2026-12-28' }),
		};
	});

	afterEach(() => {
		(globalThis as Record<string, unknown>).window = origWindow;
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	describe('OfficialCloudStorageAdapter.refreshAccessToken() 5xx/429 safety', () => {
		it('preserves session credentials on transient 500, 503 and 429 refresh errors', async () => {
			for (const status of [500, 503, 429]) {
				const creds = new LocalCredentialStore({} as never);
				creds.saveOfficialCloudCredentials({
					accessToken: 'old-access',
					refreshToken: 'old-refresh',
					deviceId: 'dev-1',
					uid: 'u1',
					email: 'a@example.com',
				});

				const adapter = new OfficialCloudStorageAdapter({
					apiBaseUrl: API_BASE,
					credentialStore: creds,
					requester: async (params) => {
						if (params.url.endsWith('/auth/refresh')) {
							return {
								status,
								headers: {},
								text: JSON.stringify({ error: { code: 'SERVER_BUSY', message: 'temporary failure' } }),
								arrayBuffer: new ArrayBuffer(0),
							};
						}
						return {
							status: 401,
							headers: {},
							text: JSON.stringify({ error: { code: 'TOKEN_EXPIRED', message: 'expired' } }),
							arrayBuffer: new ArrayBuffer(0),
						};
					},
				});

				await expect(adapter.headObject('test.bin')).rejects.toMatchObject({ status });
				const after = creds.getOfficialCloudCredentials();
				expect(after.accessToken).toBe('old-access');
				expect(after.refreshToken).toBe('old-refresh');
			}
		});

		it('still clears session credentials on 401 refresh error', async () => {
			const creds = new LocalCredentialStore({} as never);
			creds.saveOfficialCloudCredentials({
				accessToken: 'old-access',
				refreshToken: 'old-refresh',
				deviceId: 'dev-1',
			});

			const adapter = new OfficialCloudStorageAdapter({
				apiBaseUrl: API_BASE,
				credentialStore: creds,
				requester: async (params) => {
					if (params.url.endsWith('/auth/refresh')) {
						return {
							status: 401,
							headers: {},
							text: JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'revoked' } }),
							arrayBuffer: new ArrayBuffer(0),
						};
					}
					return {
						status: 401,
						headers: {},
						text: JSON.stringify({ error: { code: 'TOKEN_EXPIRED', message: 'expired' } }),
						arrayBuffer: new ArrayBuffer(0),
					};
				},
			});

			await expect(adapter.headObject('test.bin')).rejects.toBeInstanceOf(OfficialCloudError);
			const after = creds.getOfficialCloudCredentials();
			expect(after.accessToken).toBe('');
			expect(after.refreshToken).toBe('');
		});
	});

	describe('CloudSnapshotService recent index & shutdown timeout safety', () => {
		const makeSnapshotService = (adapter: Record<string, unknown>) => {
			const creds = new LocalCredentialStore({} as never);
			creds.saveCloudS3Credentials({
				accessKeyId: 'ak',
				secretAccessKey: 'sk',
				encryptionPassphrase: '',
			});
			const s3Settings = {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				mode: 'custom-s3' as const,
				endpoint: 'https://s3.example.com',
				bucket: 'b',
				encryptEnabled: false,
				vaultSalt: '00112233445566778899aabbccddeeff',
			};
			const svc = new CloudSnapshotService({
				app: { vault: { read: vi.fn(), getAbstractFileByPath: vi.fn(() => null) } } as never,
				credentialStore: creds,
				getSnapshotSettings: () => ({
					provider: 'cloud-s3',
					fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
					cloudS3: s3Settings,
				}),
				getDeviceId: () => 'devA',
				createAdapter: () => adapter as never,
			});
			return { svc, s3Settings };
		};

		it('re-reads remote meta/recent.wnc1 so updates from another device are not clobbered', async () => {
			const remoteStore = new Map<string, Uint8Array>();
			const adapter = {
				getObject: vi.fn(async (key: string) => {
					const data = remoteStore.get(key);
					return data ? { data, etag: 'e1' } : null;
				}),
				putObject: vi.fn(async (key: string, body: Uint8Array | string) => {
					const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
					remoteStore.set(key, bytes);
					return { etag: 'e2' };
				}),
				listAllObjects: vi.fn(async () => []),
				listObjects: vi.fn(async () => ({ objects: [], isTruncated: false })),
				headObject: vi.fn(async () => null),
				deleteObject: vi.fn(async () => undefined),
				buildFullKey: (k: string) => k,
				stripPrefix: (k: string) => k,
			};

			const { svc } = makeSnapshotService(adapter);

			await svc.upsertRecentChaptersIndex([{
				path: 'Novel/Ch1.md',
				objectKey: 'snapshots/a/1.wnc1',
				ts: 100,
				deviceTag: 'devA',
				digest: '1'.repeat(64),
				charCount: 10,
			}]);

			// Simulate Device B updating meta/recent.wnc1 remotely
			const devBPayload = await encodeCloudPayload(JSON.stringify({
				version: 1,
				updatedAt: 200,
				entries: [
					{ path: 'Novel/Ch1.md', objectKey: 'snapshots/a/1.wnc1', ts: 100, deviceTag: 'devA', digest: '1'.repeat(64), charCount: 10 },
					{ path: 'Novel/Ch2.md', objectKey: 'snapshots/b/2.wnc1', ts: 200, deviceTag: 'devB', digest: '2'.repeat(64), charCount: 20 },
				],
			}), { encrypt: false, compress: true });
			remoteStore.set(CLOUD_RECENT_INDEX_KEY, devBPayload);

			// Device A writes Ch3 — must preserve Device B's Ch2
			await svc.upsertRecentChaptersIndex([{
				path: 'Novel/Ch3.md',
				objectKey: 'snapshots/c/3.wnc1',
				ts: 300,
				deviceTag: 'devA',
				digest: '3'.repeat(64),
				charCount: 30,
			}]);

			const finalRaw = remoteStore.get(CLOUD_RECENT_INDEX_KEY)!;
			const finalJson = JSON.parse(await decodeCloudText(finalRaw)) as { entries: Array<{ path: string }> };
			const paths = finalJson.entries.map(e => e.path).sort();
			expect(paths).toEqual(['Novel/Ch1.md', 'Novel/Ch2.md', 'Novel/Ch3.md']);
		});

		it('rethrows transient HTTP errors on meta/recent.wnc1 GET without overwriting remote index', async () => {
			const putObject = vi.fn();
			const adapter = {
				getObject: vi.fn(async () => {
					throw new S3StorageError('Service Unavailable', 503, 'ServiceUnavailable');
				}),
				putObject,
				listAllObjects: vi.fn(async () => []),
				listObjects: vi.fn(async () => ({ objects: [], isTruncated: false })),
				headObject: vi.fn(async () => null),
				deleteObject: vi.fn(async () => undefined),
				buildFullKey: (k: string) => k,
				stripPrefix: (k: string) => k,
			};

			const { svc } = makeSnapshotService(adapter);

			await expect(svc.upsertRecentChaptersIndex([{
				path: 'Novel/Ch1.md',
				objectKey: 'snapshots/a/1.wnc1',
				ts: 100,
				deviceTag: 'devA',
				digest: '1'.repeat(64),
				charCount: 10,
			}])).rejects.toThrow();

			expect(putObject).not.toHaveBeenCalled();
		});
	});

	describe('CloudDataBackupService & CloudDataSyncService concurrency and atomicity', () => {
		const createBackupSyncRig = () => {
			const objects = new Map<string, Uint8Array>();
			const localStorage = new Map<string, unknown>();
			const app = {
				loadLocalStorage: (k: string) => localStorage.get(k) ?? null,
				saveLocalStorage: (k: string, v: unknown) => {
					if (v === null) localStorage.delete(k);
					else localStorage.set(k, v);
				},
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: vi.fn(() => null),
					read: vi.fn(async () => ''),
					modify: vi.fn(async () => undefined),
					create: vi.fn(async () => undefined),
					createFolder: vi.fn(async () => undefined),
				},
				fileManager: {
					processFrontMatter: vi.fn(async () => undefined),
				},
			};

			const creds = new LocalCredentialStore(app as never);
			creds.saveCloudS3Credentials({ accessKeyId: 'ak', secretAccessKey: 'sk', encryptionPassphrase: '' });

			const settings = {
				historyData: { '2026-12-01': { focusMs: 100, slackMs: 0, addedWords: 500 } },
				notesData: [],
				snapshot: {
					provider: 'cloud-s3' as const,
					cloudS3: {
						...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
						mode: 'custom-s3' as const,
						endpoint: 'https://s3.example.com',
						bucket: 'b',
						encryptEnabled: false,
						vaultSalt: '00112233445566778899aabbccddeeff',
						autoBackupEnabled: true,
						backupIncludeCoreDocs: true,
						backupIncludeOtherDocs: false,
					},
				},
			} as unknown as AccurateCountSettings;

			const adapter = {
				getObject: vi.fn(async (key: string) => {
					const d = objects.get(key);
					return d ? { data: d, etag: 'e' } : null;
				}),
				putObject: vi.fn(async (key: string, body: Uint8Array | string) => {
					const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
					objects.set(key, bytes);
					return { etag: 'e' };
				}),
				listAllObjects: vi.fn(async (prefix = '') =>
					Array.from(objects.entries())
						.filter(([k]) => k.startsWith(prefix))
						.map(([key, d]) => ({ key, size: d.byteLength, lastModified: 1000 }))
				),
				listObjects: vi.fn(async () => ({ objects: [], isTruncated: false })),
				headObject: vi.fn(async () => null),
				deleteObject: vi.fn(async (k: string) => { objects.delete(k); }),
				buildFullKey: (k: string) => k,
				stripPrefix: (k: string) => k,
			};

			const cloudSnapshotService = new CloudSnapshotService({
				app: app as never,
				credentialStore: creds,
				getSnapshotSettings: () => settings.snapshot,
				getDeviceId: () => 'devA',
				createAdapter: () => adapter as never,
			});

			let nowMs = 1000;
			const backupService = new CloudDataBackupService({
				app: app as never,
				cloudSnapshotService,
				getPluginVersion: () => '4.3.6',
				getDeviceId: () => 'devA',
				getSettings: () => settings,
				isSettingsHealthy: () => true,
				writeLocalRescueBackup: vi.fn(async () => 'rescue.bak'),
				applyRestoredData: vi.fn(async (patch) => {
					if (patch.historyData) settings.historyData = patch.historyData;
					if (patch.notesData) settings.notesData = patch.notesData;
				}),
				now: () => nowMs++,
			});

			const syncService = new CloudDataSyncService({
				app: app as never,
				cloudSnapshotService,
				cloudDataBackupService: backupService,
				getSnapshotSettings: () => settings.snapshot,
				getSettings: () => settings,
				isSettingsHealthy: () => true,
				writeLocalRescueBackup: vi.fn(async () => 'rescue.bak'),
				applySyncedData: vi.fn(async (patch) => {
					if (patch.historyData) settings.historyData = patch.historyData;
					if (patch.notesData) settings.notesData = patch.notesData;
				}),
				now: () => nowMs++,
			});
			syncService.setConfig({
				...DEFAULT_CLOUD_DATA_SYNC_CONFIG,
				enabled: true,
				syncHistory: true,
				syncNotes: true,
				syncCoreDocs: true,
				syncOtherDocs: false,
			});

			backupService.setBeforeAutoBackupHook(() => syncService.prepareForAutoBackup());
			backupService.setOnBackupUploadedHook((info) => syncService.recordLocalBackupUploaded(info));
			return { app, objects, settings, backupService, syncService, cloudSnapshotService };
		};

		it('serializes 3 concurrent createBackupNow calls with zero overlapping execution', async () => {
			const rig = createBackupSyncRig();
			let active = 0;
			let maxActive = 0;

			rig.backupService.setBeforeAutoBackupHook(async () => {
				active++;
				maxActive = Math.max(maxActive, active);
				await new Promise(r => setTimeout(r, 15));
				active--;
				return 'proceed';
			});

			await Promise.all([
				rig.backupService.createBackupNow({ force: false }),
				rig.backupService.createBackupNow({ force: false }),
				rig.backupService.createBackupNow({ force: false }),
			]);

			expect(maxActive).toBe(1);
		});

		it('re-fetches latest settings after readBackupPayload so in-flight history edits are not clobbered', async () => {
			const rig = createBackupSyncRig();
			// Seed a remote backup containing day 2026-12-02
			const remotePayload = await encodeCloudPayload(JSON.stringify({
				version: 1,
				createdAt: 5000,
				deviceId: 'devB',
				pluginVersion: '4.3.6',
				historyData: {
					'2026-12-01': { focusMs: 100, slackMs: 0, addedWords: 500 },
					'2026-12-02': { focusMs: 200, slackMs: 0, addedWords: 800 },
				},
				notesData: [],
				settingsData: {},
			}), { encrypt: false, compress: true });
			rig.objects.set('backups/5000_devB_2d_0n_0f.backup.wnc1', remotePayload);

			const origReadPayload = rig.backupService.readBackupPayload.bind(rig.backupService);
			vi.spyOn(rig.backupService, 'readBackupPayload').mockImplementation(async (key) => {
				const res = await origReadPayload(key);
				// Simulate active typing updating historyData WHILE downloading the backup
				rig.settings.historyData = {
					...rig.settings.historyData,
					'2026-12-03': { focusMs: 50, slackMs: 0, addedWords: 333 },
				};
				return res;
			});

			await rig.syncService.syncLatestBackup({ autoApplySafe: true, forceCheck: true });

			expect(rig.settings.historyData?.['2026-12-02']?.addedWords).toBe(800);
			expect(rig.settings.historyData?.['2026-12-03']?.addedWords).toBe(333);
		});
	});

	describe('CloudChapterRelayService TOCTOU protection', () => {
		it('refuses to overwrite live edits when local file changes during snapshot download', async () => {
			const file = Object.assign(new TFile(), { path: 'Novel/Ch1.md', name: 'Ch1.md', extension: 'md' });
			let diskContent = 'version 1';
			const modify = vi.fn(async (_f: TFile, next: string) => {
				diskContent = next;
			});
			const process = vi.fn(async (_f: TFile, updater: (d: string) => string) => {
				diskContent = updater(diskContent);
				return diskContent;
			});

			const app = {
				vault: {
					configDir: '.obsidian',
					getAbstractFileByPath: vi.fn(() => file),
					read: vi.fn(async () => diskContent),
					modify,
					process,
					create: vi.fn(),
					createFolder: vi.fn(),
				},
				workspace: {
					getLeavesOfType: vi.fn(() => []),
				},
			};

			const v1Digest = await sha256Hex('version 1');
			const v2Digest = await sha256Hex('version 2 from cloud');

			const mockSnapshotService = {
				readRecentChaptersIndex: vi.fn(async () => [{
					path: 'Novel/Ch1.md',
					objectKey: 'snapshots/a/2.wnc1',
					ts: 2000,
					deviceTag: 'devB',
					digest: v2Digest,
					charCount: 20,
				}]),
				readSnapshotByObjectKey: vi.fn(async () => {
					// User edits the chapter while download is in flight!
					diskContent = 'version 1 + live edit';
					return 'version 2 from cloud';
				}),
				markChapterSyncedFromCloud: vi.fn(async () => undefined),
				getCloudS3Settings: () => ({ ...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS }),
			};

			const relay = new CloudChapterRelayService({
				app: app as never,
				cloudSnapshotService: mockSnapshotService as never,
				getSnapshotSettings: () => undefined,
			});
			// Seed baseline matching 'version 1' so initial check sees auto-updatable
			(relay as unknown as { setBaseline: (p: string, d: string, ts: number) => void })
				.setBaseline('Novel/Ch1.md', v1Digest, 1000);

			const res = await relay.syncLatestChapters({ autoApplySafe: true });

			expect(diskContent).toBe('version 1 + live edit');
			expect(res.autoApplied).toHaveLength(0);
			expect(res.conflicts).toHaveLength(1);
		});
	});

	describe('LocalCredentialStore & FastNoteSync apiToken isolation', () => {
		it('stores Fast Note Sync token in LocalCredentialStore and migrates legacy plaintext apiToken', () => {
			const creds = new LocalCredentialStore({} as never);
			expect(FAST_NOTE_SYNC_TOKEN_SECRET_ID).toBe('webnovel-fast-note-sync-token');
			expect(typeof creds.saveFastNoteSyncApiToken).toBe('function');

			const legacySettings = {
				provider: 'fast-note-sync' as const,
				fastNoteSync: {
					serverUrl: 'https://fns.example.com',
					vaultName: 'MyNovel',
					apiToken: 'legacy-secret-token',
				},
			};

			const nativeSvc = new NativeSnapshotService(
				{ vault: { getName: () => 'MyNovel' } } as never,
				() => legacySettings,
				undefined,
				undefined,
				creds
			);

			const resolved = nativeSvc.getResolvedCloudConfig();
			expect(resolved?.apiToken).toBe('legacy-secret-token');
			expect(creds.getFastNoteSyncApiToken()).toBe('legacy-secret-token');
			expect(legacySettings.fastNoteSync.apiToken).toBe('');

			const direct = resolveFastNoteSyncConfig(legacySettings.fastNoteSync, 'MyNovel', 'secret-from-store');
			expect(direct?.apiToken).toBe('secret-from-store');
		});
	});

	describe('cloudHttpRequest timeout, retry & raceWithTimeout', () => {
		it('rejects a hung request with CloudHttpTimeoutError after timeoutMs', async () => {
			const hung = () => new Promise<{ status: number; text: string }>(() => undefined);
			await expect(
				cloudHttpRequest(hung, { url: 'https://s3.example.com/hung', method: 'GET' }, { timeoutMs: 25, maxRetries: 0 })
			).rejects.toBeInstanceOf(CloudHttpTimeoutError);
		});

		it('retries transient 502 on GET and succeeds on second attempt, but does not retry POST or STORAGE_NOT_CONFIGURED', async () => {
			let getCalls = 0;
			const getResp = await cloudHttpRequest(
				async () => {
					getCalls++;
					return getCalls === 1
						? { status: 502, text: 'Bad Gateway' }
						: { status: 200, text: 'ok' };
				},
				{ url: 'https://s3.example.com/obj', method: 'GET' },
				{ maxRetries: 2, baseDelayMs: 10 }
			);
			expect(getCalls).toBe(2);
			expect(getResp.status).toBe(200);

			let postCalls = 0;
			await cloudHttpRequest(
				async () => {
					postCalls++;
					return { status: 502, text: 'Bad Gateway' };
				},
				{ url: 'https://s3.example.com/obj', method: 'POST' },
				{ maxRetries: 2, baseDelayMs: 10 }
			);
			expect(postCalls).toBe(1);

			let bizCalls = 0;
			await cloudHttpRequest(
				async () => {
					bizCalls++;
					return { status: 503, text: JSON.stringify({ error: { code: 'STORAGE_NOT_CONFIGURED' } }) };
				},
				{ url: 'https://s3.example.com/obj', method: 'GET' },
				{ maxRetries: 2, baseDelayMs: 10 }
			);
			expect(bizCalls).toBe(1);
		});

		it('raceWithTimeout resolves to undefined when a promise stalls past shutdown budget', async () => {
			const result = await raceWithTimeout(new Promise<string>(() => undefined), 20);
			expect(result).toBeUndefined();
		});
	});
});
