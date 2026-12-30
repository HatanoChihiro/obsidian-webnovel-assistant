import { describe, it, expect, vi, afterEach } from 'vitest';
import { TFile, parseYaml, stringifyYaml, type App } from 'obsidian';
import {
	CloudDataSyncService,
	CLOUD_DATA_SYNC_CONFIG_KEY,
	computeStickyNoteSemanticDigest,
	mergeHistoryDataThreeWay,
	mergeStickyNotesThreeWay,
	mergeWritingJourneyLogs,
	tryMergeWritingJourneyDoc,
} from '../../src/services/cloud/CloudDataSyncService';
import { CloudChapterRelayService } from '../../src/services/cloud/CloudChapterRelayService';
import {
	WRITING_JOURNEY_YAML_KEY,
	type WritingJourneyLog,
} from '../../src/types/writingJourney';
import {
	CloudDataBackupService,
	CLOUD_BACKUP_LOCAL_STATE_KEY,
} from '../../src/services/cloud/CloudDataBackupService';
import { CloudSnapshotService } from '../../src/services/cloud/CloudSnapshotService';
import { LocalCredentialStore } from '../../src/services/cloud/LocalCredentialStore';
import { S3StorageAdapter } from '../../src/services/cloud/S3StorageAdapter';
import {
	DEFAULT_CLOUD_DATA_SYNC_CONFIG,
	DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
	type CloudS3ResolvedConfig,
} from '../../src/types/cloudSnapshot';
import type { AccurateCountSettings, DailyStat, SnapshotSettings, StickyNoteState } from '../../src/types/settings';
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

function makeVaultApp(initialFiles?: Map<string, string>, local?: Map<string, unknown>) {
	const files = initialFiles ?? new Map<string, string>();
	const folders = new Set<string>();
	const localMap = local ?? new Map<string, unknown>();

	const appLike = {
		vault: {
			configDir: '.obsidian',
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
			read: async (file: TFile) => files.get(file.path) ?? '',
			modify: async (file: TFile, content: string) => {
				files.set(file.path, content);
			},
			createFolder: async (p: string) => {
				folders.add(p);
			},
			create: async (p: string, content: string) => {
				files.set(p, content);
				return Object.assign(new TFile(), { path: p });
			},
		},
		loadLocalStorage: (k: string) => localMap.get(k) ?? null,
		saveLocalStorage: (k: string, v: unknown) => {
			if (v === null || v === undefined) localMap.delete(k);
			else localMap.set(k, v);
		},
	};

	return { app: appLike as unknown as App, files, local: localMap };
}

function makeNote(overrides: Partial<StickyNoteState> & { id: string }): StickyNoteState {
	return {
		id: overrides.id,
		title: overrides.title ?? 'Note',
		content: overrides.content ?? 'Body',
		top: overrides.top ?? '100px',
		left: overrides.left ?? '120px',
		width: overrides.width ?? '240px',
		height: overrides.height ?? '180px',
		color: overrides.color ?? '#fff59d',
		isEditing: overrides.isEditing ?? false,
		isPinned: overrides.isPinned ?? false,
		isFloating: overrides.isFloating ?? true,
		zoomLevel: overrides.zoomLevel ?? 1,
		...(overrides.filePath !== undefined ? { filePath: overrides.filePath } : {}),
		...(overrides.textColor !== undefined ? { textColor: overrides.textColor } : {}),
		...(overrides.themeIndex !== undefined ? { themeIndex: overrides.themeIndex } : {}),
	};
}

function createStack(options?: {
	nowRef?: { value: number };
	sharedS3?: ReturnType<typeof createInMemoryS3Factory>;
	initialFiles?: Map<string, string>;
	local?: Map<string, unknown>;
	settingsOverrides?: Partial<AccurateCountSettings>;
	includeCoreDocs?: boolean;
	autoBackupEnabled?: boolean;
	backgroundCooldownMs?: number;
}) {
	const nowRef = options?.nowRef ?? { value: 1_700_000_000_000 };
	const s3 = options?.sharedS3 ?? createInMemoryS3Factory();
	const { app, files, local } = makeVaultApp(options?.initialFiles, options?.local);
	const credStore = new LocalCredentialStore(app);
	credStore.saveCloudS3Credentials({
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
			autoBackupEnabled: options?.autoBackupEnabled ?? true,
			backupIncludeCoreDocs: options?.includeCoreDocs ?? false,
		},
	};

	const settings: AccurateCountSettings = {
		...DEFAULT_SETTINGS,
		snapshot: snapshotSettings,
		historyData: {},
		notesData: [],
		...(options?.settingsOverrides ?? {}),
	};

	const rescueSpy = vi.fn(async () => 'backup.bak');
	let healthy = true;

	const cloudSnapshotService = new CloudSnapshotService({
		app,
		credentialStore: credStore,
		getSnapshotSettings: () => settings.snapshot,
		getDeviceId: () => 'dev-a',
		countWords: (s) => s.length,
		createAdapter: s3.factory,
		now: () => nowRef.value,
	});

	const backupService = new CloudDataBackupService({
		app,
		cloudSnapshotService,
		getPluginVersion: () => '4.3.6',
		getDeviceId: () => 'dev-a',
		getSettings: () => settings,
		isSettingsHealthy: () => healthy,
		writeLocalRescueBackup: rescueSpy,
		applyRestoredData: async (patch) => {
			if (patch.historyData !== undefined) settings.historyData = patch.historyData;
			if (patch.notesData !== undefined) settings.notesData = patch.notesData;
		},
		collectCoreDocs: async () => {
			const out: Array<{ path: string; content: string }> = [];
			for (const [p, c] of files.entries()) {
				out.push({ path: p, content: c });
			}
			return out;
		},
		now: () => nowRef.value,
		backgroundCooldownMs: options?.backgroundCooldownMs,
	});

	const syncService = new CloudDataSyncService({
		app,
		cloudSnapshotService,
		cloudDataBackupService: backupService,
		getSnapshotSettings: () => settings.snapshot,
		getSettings: () => settings,
		isSettingsHealthy: () => healthy,
		writeLocalRescueBackup: rescueSpy,
		applySyncedData: async (patch) => {
			if (patch.historyData !== undefined) settings.historyData = patch.historyData;
			if (patch.notesData !== undefined) settings.notesData = patch.notesData;
		},
		now: () => nowRef.value,
	});
	backupService.setBeforeAutoBackupHook(() => syncService.prepareForAutoBackup());
	backupService.setOnBackupUploadedHook((info) => syncService.recordLocalBackupUploaded(info));

	return {
		app,
		files,
		local,
		s3,
		settings,
		nowRef,
		rescueSpy,
		setHealthy: (v: boolean) => { healthy = v; },
		cloudSnapshotService,
		backupService,
		syncService,
	};
}

describe('mergeHistoryDataThreeWay', () => {
	it('adds cloud-only days, keeps local-only days, and delta-merges same-day edits with hourly clamp', () => {
		const base: Record<string, DailyStat> = {
			'2026-12-01': {
				focusMs: 1_000_000,
				slackMs: 200_000,
				addedWords: 500,
				hourlyFocus: Array.from({ length: 24 }, (_, i) => (i === 10 ? 1_000_000 : 0)),
			},
		};
		const local: Record<string, DailyStat> = {
			'2026-12-01': {
				focusMs: 2_500_000,
				slackMs: 200_000,
				addedWords: 900,
				hourlyFocus: Array.from({ length: 24 }, (_, i) => (i === 10 ? 2_500_000 : 0)),
			},
			'2026-12-02': { focusMs: 100_000, slackMs: 0, addedWords: 200 },
		};
		const cloud: Record<string, DailyStat> = {
			'2026-12-01': {
				focusMs: 3_000_000,
				slackMs: 500_000,
				addedWords: 800,
				hourlyFocus: Array.from({ length: 24 }, (_, i) => (i === 10 ? 3_000_000 : 0)),
			},
			'2026-12-03': { focusMs: 50_000, slackMs: 0, addedWords: 100 },
		};

		const res = mergeHistoryDataThreeWay(local, cloud, base);
		expect(res.merged['2026-12-01'].focusMs).toBe(4_500_000);
		expect(res.merged['2026-12-01'].slackMs).toBe(500_000);
		expect(res.merged['2026-12-01'].addedWords).toBe(1_200);
		expect(res.merged['2026-12-01'].hourlyFocus?.[10]).toBe(3_600_000);
		expect(res.merged['2026-12-02'].addedWords).toBe(200);
		expect(res.merged['2026-12-03'].addedWords).toBe(100);
		expect(res.changedDays).toBe(2);
		expect(res.hasLocalSuperset).toBe(true);
	});

	it('uses Math.max on first-sync collision without baseline', () => {
		const local = { '2026-12-01': { focusMs: 500, slackMs: 100, addedWords: 300 } };
		const cloud = { '2026-12-01': { focusMs: 900, slackMs: 50, addedWords: 200 } };
		const res = mergeHistoryDataThreeWay(local, cloud, {});
		expect(res.merged['2026-12-01']).toEqual({ focusMs: 900, slackMs: 100, addedWords: 300 });
	});
});

describe('mergeStickyNotesThreeWay', () => {
	it('preserves local geometry on remote update and auto-deletes unmodified local note removed remotely after baseline', async () => {
		const oldNote = makeNote({ id: 'n1', title: 'Old', content: 'Same', top: '10px', left: '20px', width: '300px' });
		const toDelete = makeNote({ id: 'n2', title: 'Removed', content: 'Bye' });
		const baseDigest1 = await computeStickyNoteSemanticDigest(oldNote);
		const baseDigest2 = await computeStickyNoteSemanticDigest(toDelete);

		const cloudUpdated = makeNote({ id: 'n1', title: 'New', content: 'Updated', top: '500px', left: '600px', width: '100px' });
		const cloudAdded = makeNote({ id: 'n3', title: 'Added', content: 'Hello' });

		const res = await mergeStickyNotesThreeWay(
			[oldNote, toDelete],
			[cloudUpdated, cloudAdded],
			{ n1: baseDigest1, n2: baseDigest2 },
			true,
			'backups/1.backup.wnc1',
			100
		);

		expect(res.added).toBe(1);
		expect(res.updated).toBe(1);
		expect(res.deleted).toBe(1);
		expect(res.conflicts).toHaveLength(0);
		const mergedN1 = res.mergedNotes.find(n => n.id === 'n1');
		expect(mergedN1?.title).toBe('New');
		expect(mergedN1?.content).toBe('Updated');
		expect(mergedN1?.top).toBe('10px');
		expect(mergedN1?.left).toBe('20px');
		expect(mergedN1?.width).toBe('300px');
		expect(res.mergedNotes.find(n => n.id === 'n2')).toBeUndefined();
		expect(res.mergedNotes.find(n => n.id === 'n3')).toBeDefined();
	});

	it('never deletes local-only notes on first sync without baseline', async () => {
		const localOnly = makeNote({ id: 'n-local', title: 'Local', content: 'Keep' });
		const res = await mergeStickyNotesThreeWay([localOnly], [], {}, false, 'backups/1.backup.wnc1', 100);
		expect(res.deleted).toBe(0);
		expect(res.mergedNotes).toHaveLength(1);
		expect(res.hasLocalSuperset).toBe(true);
	});

	it('surfaces conflicts when both modified, deleted remotely & modified locally, or editing locally', async () => {
		const baseNote = makeNote({ id: 'n1', title: 'Base', content: 'Base' });
		const baseDigest = await computeStickyNoteSemanticDigest(baseNote);

		const localMod = makeNote({ id: 'n1', title: 'Base', content: 'Local edit' });
		const cloudMod = makeNote({ id: 'n1', title: 'Base', content: 'Cloud edit' });
		const res1 = await mergeStickyNotesThreeWay([localMod], [cloudMod], { n1: baseDigest }, true, 'b1', 100);
		expect(res1.conflicts[0]?.reason).toBe('both-modified');

		const res2 = await mergeStickyNotesThreeWay([localMod], [], { n1: baseDigest }, true, 'b2', 200);
		expect(res2.conflicts[0]?.reason).toBe('deleted-remotely-modified-locally');

		const localEditing = makeNote({ id: 'n1', title: 'Base', content: 'Base', isEditing: true });
		const res3 = await mergeStickyNotesThreeWay([localEditing], [cloudMod], { n1: baseDigest }, true, 'b3', 300);
		expect(res3.conflicts[0]?.reason).toBe('editing-locally');
	});
});

describe('CloudDataSyncService & CloudDataBackupService persistence', () => {
	it('stores auto-sync config strictly in local storage with expected defaults', () => {
		const stack = createStack();
		expect(stack.syncService.getConfig()).toEqual(DEFAULT_CLOUD_DATA_SYNC_CONFIG);

		stack.syncService.setConfig({ enabled: true, syncCoreDocs: true });
		expect(stack.syncService.getConfig()).toEqual({
			enabled: true,
			syncHistory: true,
			syncNotes: true,
			syncCoreDocs: true,
			syncOtherDocs: false,
		});
		expect(stack.local.has(CLOUD_DATA_SYNC_CONFIG_KEY)).toBe(true);
		expect(JSON.stringify(stack.settings)).not.toContain('syncCoreDocs');
	});

	it('persists backup digest across service instances and flushes on background with cooldown', async () => {
		const sharedS3 = createInMemoryS3Factory();
		const nowRef = { value: 1_700_000_000_000 };
		const devA1 = createStack({
			sharedS3,
			nowRef,
			settingsOverrides: { historyData: { '2026-12-01': { focusMs: 100, slackMs: 0, addedWords: 50 } } },
			backgroundCooldownMs: 3 * 60_000,
		});

		const first = await devA1.backupService.createBackupNow({ force: false });
		expect(first.uploaded).toBe(true);
		expect(devA1.local.has(CLOUD_BACKUP_LOCAL_STATE_KEY)).toBe(true);
		const putsAfterFirst = sharedS3.stats.puts;

		// 模拟重启：新建服务实例共享同一 localStorage
		nowRef.value += 10 * 60_000;
		const devA2 = createStack({
			sharedS3,
			nowRef,
			local: devA1.local,
			settingsOverrides: { historyData: { '2026-12-01': { focusMs: 100, slackMs: 0, addedWords: 50 } } },
			backgroundCooldownMs: 3 * 60_000,
		});
		const bgUnchanged = await devA2.backupService.maybeBackupOnBackground();
		expect(bgUnchanged?.uploaded).toBe(false);
		expect(bgUnchanged?.skippedUnchanged).toBe(true);
		expect(sharedS3.stats.puts).toBe(putsAfterFirst);

		// 修改内容但在冷却期内不会立刻上传
		devA2.settings.historyData = { '2026-12-01': { focusMs: 200, slackMs: 0, addedWords: 120 } };
		nowRef.value += 60_000;
		expect(await devA2.backupService.maybeBackupOnBackground()).toBeNull();

		// 超过冷却期后切后台自动补传
		nowRef.value += 3 * 60_000;
		const bgChanged = await devA2.backupService.maybeBackupOnBackground();
		expect(bgChanged?.uploaded).toBe(true);
		expect(sharedS3.stats.puts).toBe(putsAfterFirst + 1);
	});

	it('syncs history, notes, and core docs safely, invokes rescue backup, and rejects unsafe paths', async () => {
		const sharedS3 = createInMemoryS3Factory();
		const nowRef = { value: 1_700_000_000_000 };

		const devAFiles = new Map<string, string>([
			['book/设定.md', '云端设定内容'],
			['../evil.md', 'should be ignored'],
			['.obsidian/secret.md', 'should be ignored'],
		]);
		const devA = createStack({
			sharedS3,
			nowRef,
			initialFiles: devAFiles,
			includeCoreDocs: true,
			settingsOverrides: {
				historyData: { '2026-12-05': { focusMs: 600_000, slackMs: 10_000, addedWords: 1200 } },
				notesData: [makeNote({ id: 'note-1', title: 'Idea', content: 'Plot twist' })],
			},
		});
		await devA.backupService.createBackupNow({ force: true });

		nowRef.value += 5_000;
		const devBFiles = new Map<string, string>([
			['book/local-only.md', 'keep me forever'],
		]);
		const devB = createStack({
			sharedS3,
			nowRef,
			initialFiles: devBFiles,
			includeCoreDocs: true,
		});
		devB.syncService.setConfig({ enabled: true, syncHistory: true, syncNotes: true, syncCoreDocs: true });

		const res = await devB.syncService.syncLatestBackup({ autoApplySafe: true });
		expect(res.historyDaysMerged).toBe(1);
		expect(res.notesAdded).toBe(1);
		expect(res.docsCreated).toBe(1);
		expect(res.conflicts).toHaveLength(0);
		expect(devB.rescueSpy).toHaveBeenCalledTimes(1);
		expect(devB.files.get('book/设定.md')).toBe('云端设定内容');
		expect(devB.files.get('book/local-only.md')).toBe('keep me forever');
		expect(devB.files.has('../evil.md')).toBe(false);
		expect(devB.files.has('.obsidian/secret.md')).toBe(false);

		// 再次同步应命中已同步键直接跳过下载
		const getsBefore = sharedS3.stats.gets;
		const res2 = await devB.syncService.syncLatestBackup({ autoApplySafe: true });
		expect(res2.skippedAlreadySynced).toBe(true);
		expect(sharedS3.stats.gets).toBe(getsBefore);
	});

	it('respects autoBackupEnabled gate and unhealthy settings guard', async () => {
		const sharedS3 = createInMemoryS3Factory();
		const stack = createStack({ sharedS3, autoBackupEnabled: false });
		stack.syncService.setConfig({ enabled: true });

		expect(await stack.syncService.maybeRunAutoSync({ force: true })).toBeNull();

		stack.settings.snapshot!.cloudS3!.autoBackupEnabled = true;
		stack.setHealthy(false);
		expect(await stack.syncService.maybeRunAutoSync({ force: true })).toBeNull();
	});

	it('resolves note and doc conflicts with overwrite, save-copy, and keep-local', async () => {
		const stack = createStack({
			initialFiles: new Map([['book/info.md', 'local text']]),
			settingsOverrides: {
				notesData: [makeNote({ id: 'n1', title: 'Local', content: 'Mine', top: '42px', left: '84px' })],
			},
		});

		await stack.syncService.resolveNoteConflict(
			{
				kind: 'note',
				noteId: 'n1',
				title: 'Cloud',
				reason: 'both-modified',
				localNote: stack.settings.notesData![0],
				cloudNote: makeNote({ id: 'n1', title: 'Cloud', content: 'Theirs', top: '999px', left: '999px' }),
				backupTs: 1000,
				backupKey: 'b1',
			},
			'save-copy'
		);
		expect(stack.settings.notesData).toHaveLength(2);
		expect(stack.settings.notesData![0].content).toBe('Mine');
		expect(stack.settings.notesData![1].content).toBe('Theirs');

		await stack.syncService.resolveNoteConflict(
			{
				kind: 'note',
				noteId: 'n1',
				title: 'Cloud',
				reason: 'both-modified',
				localNote: stack.settings.notesData![0],
				cloudNote: makeNote({ id: 'n1', title: 'Cloud', content: 'Overwritten', top: '999px', left: '999px' }),
				backupTs: 2000,
				backupKey: 'b2',
			},
			'overwrite'
		);
		expect(stack.settings.notesData![0].content).toBe('Overwritten');
		expect(stack.settings.notesData![0].top).toBe('42px');

		const docCopy = await stack.syncService.resolveDocConflict(
			{
				kind: 'doc',
				path: 'book/info.md',
				status: 'conflict',
				cloudContent: 'cloud text',
				cloudDigest: 'abc',
				cloudCharCount: 10,
				backupTs: 2000,
				backupKey: 'b2',
			},
			'save-copy'
		);
		expect(docCopy.appliedPath).toContain('book/info (cloud ');
		expect(stack.files.get('book/info.md')).toBe('local text');
		expect(stack.files.get(docCopy.appliedPath!)).toBe('cloud text');
	});

	it('pulls and merges remote backup before auto-backup upload (Pull-before-Push)', async () => {
		const sharedS3 = createInMemoryS3Factory();
		const nowRef = { value: 1_700_000_000_000 };

		const devA = createStack({
			sharedS3,
			nowRef,
			settingsOverrides: {
				historyData: { '2026-12-10': { focusMs: 1000, slackMs: 0, addedWords: 400 } },
				notesData: [makeNote({ id: 'note-a', title: 'From A', content: 'A body' })],
			},
		});
		const upA = await devA.backupService.createBackupNow({ force: true });
		expect(upA.uploaded).toBe(true);

		// B 同时开着、未曾拉取 A 的 B1，且本地有自己的新统计和新便签
		nowRef.value += 10_000;
		const devB = createStack({
			sharedS3,
			nowRef,
			settingsOverrides: {
				historyData: { '2026-12-11': { focusMs: 2000, slackMs: 0, addedWords: 800 } },
				notesData: [makeNote({ id: 'note-b', title: 'From B', content: 'B body' })],
			},
		});
		devB.syncService.setConfig({ enabled: true, syncHistory: true, syncNotes: true, syncCoreDocs: false });

		const upB = await devB.backupService.createBackupNow({ force: false });
		expect(upB.uploaded).toBe(true);
		expect(upB.deferredForConflict).toBeUndefined();

		// B 上传的 B2 应同时包含 A 与 B 的数据，而不是遮蔽 B1
		const payloadB2 = await devB.backupService.readBackupPayload(upB.meta!.objectKey);
		expect(Object.keys(payloadB2.historyData)).toEqual(expect.arrayContaining(['2026-12-10', '2026-12-11']));
		const noteIds = (payloadB2.notesData as StickyNoteState[]).map(n => n.id);
		expect(noteIds).toEqual(expect.arrayContaining(['note-a', 'note-b']));
	});

	it('defers auto-backup on conflict without overwriting cloud latest slot, while manual force still uploads', async () => {
		const sharedS3 = createInMemoryS3Factory();
		const nowRef = { value: 1_700_000_000_000 };

		const baseNote = makeNote({ id: 'n1', title: 'Base', content: 'v0' });
		const devA = createStack({ sharedS3, nowRef, settingsOverrides: { notesData: [baseNote] } });
		const devB = createStack({ sharedS3, nowRef, settingsOverrides: { notesData: [makeNote({ ...baseNote })] } });
		devA.syncService.setConfig({ enabled: true, syncHistory: true, syncNotes: true, syncCoreDocs: false });
		devB.syncService.setConfig({ enabled: true, syncHistory: true, syncNotes: true, syncCoreDocs: false });

		await devA.backupService.createBackupNow({ force: true });
		await devB.syncService.syncLatestBackup({ autoApplySafe: true });

		// A 修改并上传 B1
		nowRef.value += 5_000;
		devA.settings.notesData = [makeNote({ id: 'n1', title: 'Base', content: 'A edit' })];
		await devA.backupService.createBackupNow({ force: false });
		const putsAfterA = sharedS3.stats.puts;

		// B 也修改了同一条便签，触发自动备份应被延后
		nowRef.value += 5_000;
		devB.settings.notesData = [makeNote({ id: 'n1', title: 'Base', content: 'B edit' })];
		const deferred = await devB.backupService.createBackupNow({ force: false });
		expect(deferred.uploaded).toBe(false);
		expect(deferred.deferredForConflict).toBe(true);
		expect(sharedS3.stats.puts).toBe(putsAfterA);

		// 手动强制备份不受 Pull-before-Push 拦截
		const forced = await devB.backupService.createBackupNow({ force: true });
		expect(forced.uploaded).toBe(true);
		expect(sharedS3.stats.puts).toBe(putsAfterA + 1);
	});

	it('updates sync baseline after own upload so device never self-conflicts', async () => {
		const sharedS3 = createInMemoryS3Factory();
		const nowRef = { value: 1_700_000_000_000 };

		const devA = createStack({
			sharedS3,
			nowRef,
			settingsOverrides: { notesData: [makeNote({ id: 'n1', title: 'Note', content: 'v1' })] },
		});
		devA.syncService.setConfig({ enabled: true, syncHistory: true, syncNotes: true, syncCoreDocs: false });

		const up1 = await devA.backupService.createBackupNow({ force: false });
		expect(up1.uploaded).toBe(true);

		// 本地继续编辑后再自动备份，不应与自己刚才的 B1 冲突
		nowRef.value += 5_000;
		devA.settings.notesData = [makeNote({ id: 'n1', title: 'Note', content: 'v2' })];
		const up2 = await devA.backupService.createBackupNow({ force: false });
		expect(up2.uploaded).toBe(true);
		expect(up2.deferredForConflict).toBeUndefined();
	});
});

describe('WritingJourney frontmatter auto-merge & relay create suppression', () => {
	afterEach(() => {
		vi.mocked(parseYaml).mockImplementation(() => ({}));
		vi.mocked(stringifyYaml).mockImplementation((obj: unknown) => JSON.stringify(obj, null, 2));
	});

	it('unions journey events by id, prefers backfilled snapshot ref, and sorts deterministically', () => {
		const localLog: WritingJourneyLog = {
			version: 2,
			events: [
				{
					id: 'ev-create-14',
					type: 'chapter.created',
					timestamp: '2026-12-27T03:06:52.811Z',
					path: 'book/第14章.md',
					chapterTitle: '第14章',
					source: 'create-next',
				},
				{
					id: 'ev-status-1',
					type: 'chapter.status_changed',
					timestamp: '2026-12-25T05:00:00.000Z',
					path: 'book/第01章.md',
					chapterTitle: '第01章',
					fromStatus: '草稿',
					toStatus: '完成',
				},
			],
		};
		const cloudLog: WritingJourneyLog = {
			version: 2,
			events: [
				{
					id: 'ev-rename-06',
					type: 'chapter.renamed',
					timestamp: '2026-12-25T04:58:15.795Z',
					oldPath: 'book/第05章.md',
					newPath: 'book/第06章.md',
					oldTitle: '第05章',
					newTitle: '第06章',
				},
				{
					id: 'ev-status-1',
					type: 'chapter.status_changed',
					timestamp: '2026-12-25T05:00:00.000Z',
					path: 'book/第01章.md',
					chapterTitle: '第01章',
					fromStatus: '草稿',
					toStatus: '完成',
					snapshot: {
						provider: 'cloud-s3',
						bucket: 'b',
						prefix: 'p',
						objectKey: 'snapshots/abc/1.snap.wnc1',
						path: 'book/第01章.md',
						ts: 123,
						digest: 'd',
					},
				},
			],
		};

		const res = mergeWritingJourneyLogs(localLog, cloudLog);
		expect(res.addedFromCloud).toBe(true);
		expect(res.hasLocalSuperset).toBe(true);
		expect(res.mergedLog.events.map(e => e.id)).toEqual(['ev-rename-06', 'ev-status-1', 'ev-create-14']);
		const mergedStatus = res.mergedLog.events[1];
		expect(mergedStatus.type === 'chapter.status_changed' && Boolean(mergedStatus.snapshot)).toBe(true);
	});

	it('returns null when body, non-journey metadata, or malformed journey log differs', () => {
		const validFm = (journey: unknown, title = 'My Book') =>
			`---\n${JSON.stringify({ title, [WRITING_JOURNEY_YAML_KEY]: journey })}\n---\n# 简介\n内容`;
		const parser = (text: string) => JSON.parse(text) as unknown;

		const logA: WritingJourneyLog = { version: 2, events: [{ id: 'a', type: 'tracking.started', timestamp: '2026-12-25T00:00:00.000Z' }] };
		const logB: WritingJourneyLog = { version: 2, events: [{ id: 'b', type: 'tracking.started', timestamp: '2026-12-26T00:00:00.000Z' }] };

		// 仅 journey 不同 -> 允许无损合并
		const ok = tryMergeWritingJourneyDoc(validFm(logA), validFm(logB), parser);
		expect(ok).not.toBeNull();
		expect(ok?.mergedLog.events.map(e => e.id)).toEqual(['a', 'b']);

		// 正文不同 -> 真实冲突
		expect(tryMergeWritingJourneyDoc(validFm(logA) + 'x', validFm(logB), parser)).toBeNull();
		// 其他 frontmatter 不同 -> 真实冲突
		expect(tryMergeWritingJourneyDoc(validFm(logA, 'Book A'), validFm(logB, 'Book B'), parser)).toBeNull();
		// 损坏的 journey -> 拒绝自动合并
		expect(tryMergeWritingJourneyDoc(validFm({ version: 99, events: 'bad' }), validFm(logB), parser)).toBeNull();
	});

	it('auto-merges novel info journey events in syncLatestBackup without conflict and preserves local superset', async () => {
		vi.mocked(parseYaml).mockImplementation((text: string) => JSON.parse(text) as unknown);
		vi.mocked(stringifyYaml).mockImplementation((obj: unknown) => JSON.stringify(obj));

		const sharedS3 = createInMemoryS3Factory();
		const nowRef = { value: 1_700_000_000_000 };

		const cloudFm = {
			title: 'Test Novel',
			[WRITING_JOURNEY_YAML_KEY]: {
				version: 2,
				events: [
					{
						id: 'ev-rename',
						type: 'chapter.renamed',
						timestamp: '2026-12-25T04:58:15.795Z',
						oldPath: 'book/ch5.md',
						newPath: 'book/ch6.md',
						oldTitle: 'ch5',
						newTitle: 'ch6',
					},
				],
			},
		};
		const localFm = {
			title: 'Test Novel',
			[WRITING_JOURNEY_YAML_KEY]: {
				version: 2,
				events: [
					{
						id: 'ev-14',
						type: 'chapter.created',
						timestamp: '2026-12-27T03:06:52.811Z',
						path: 'book/ch14.md',
						chapterTitle: 'ch14',
						source: 'create-next',
					},
				],
			},
		};
		const cloudDoc = `---\n${JSON.stringify(cloudFm)}\n---\nBody`;
		const localDoc = `---\n${JSON.stringify(localFm)}\n---\nBody`;

		const devA = createStack({
			sharedS3,
			nowRef,
			includeCoreDocs: true,
			initialFiles: new Map([['book/作品信息.md', cloudDoc]]),
		});
		await devA.backupService.createBackupNow({ force: true });

		nowRef.value += 5_000;
		const devB = createStack({
			sharedS3,
			nowRef,
			includeCoreDocs: true,
			initialFiles: new Map([['book/作品信息.md', localDoc]]),
		});
		devB.syncService.setConfig({ enabled: true, syncHistory: false, syncNotes: false, syncCoreDocs: true });

		const res1 = await devB.syncService.syncLatestBackup({ autoApplySafe: true });
		expect(res1.conflicts).toHaveLength(0);
		expect(res1.docsUpdated).toBe(1);

		const mergedRaw = devB.files.get('book/作品信息.md') ?? '';
		const match = /^---\n([\s\S]*?)\n---\nBody$/.exec(mergedRaw);
		expect(match).not.toBeNull();
		const mergedFm = JSON.parse(match![1]) as Record<string, WritingJourneyLog>;
		expect(mergedFm[WRITING_JOURNEY_YAML_KEY].events.map(e => e.id)).toEqual(['ev-rename', 'ev-14']);

		// 再次以本地超集面对旧云端备份 -> 0 冲突、0 覆盖
		const res2 = await devB.syncService.syncLatestBackup({ autoApplySafe: true, forceCheck: true });
		expect(res2.conflicts).toHaveLength(0);
		expect(res2.docsUpdated).toBe(0);
	});

	it('notifies onBeforeCreateChapter before creating a newly relayed chapter file', async () => {
		const { app, files } = makeVaultApp();
		const beforeCreate = vi.fn();
		const mockCloudSnap = {
			readSnapshotByObjectKey: vi.fn(async () => '# New Chapter'),
			markChapterSyncedFromCloud: vi.fn(async () => undefined),
		} as unknown as CloudSnapshotService;

		const relay = new CloudChapterRelayService({
			app,
			cloudSnapshotService: mockCloudSnap,
			getSnapshotSettings: () => undefined,
			onBeforeCreateChapter: beforeCreate,
		});

		await relay.applyCloudEntry(
			{
				path: 'book/第14章.md',
				objectKey: 'snapshots/x/1.snap.wnc1',
				ts: 1000,
				deviceTag: 'pc',
				digest: 'abc',
				charCount: 13,
			},
			'overwrite'
		);

		expect(beforeCreate).toHaveBeenCalledTimes(1);
		expect(beforeCreate).toHaveBeenCalledWith('book/第14章.md');
		expect(files.get('book/第14章.md')).toBe('# New Chapter');
	});
});
