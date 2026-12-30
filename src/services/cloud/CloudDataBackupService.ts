import type { App } from 'obsidian';
import type {
	CloudBackupCoreDoc,
	CloudBackupMeta,
	CloudBackupRestoreOptions,
	CloudBackupRestoreResult,
	CloudDataBackupPayload,
} from '../../types/cloudSnapshot';
import type { AccurateCountSettings, DailyStat, StickyNoteState } from '../../types/settings';
import { decodeCloudText, encodeCloudPayload, sha256Hex } from './CloudCryptoHelper';
import { sanitizeDeviceTag, type CloudSnapshotService } from './CloudSnapshotService';
import { DEFAULT_CLOUD_SHUTDOWN_TIMEOUT_MS, raceWithTimeout } from './cloudHttpRequest';
import { Logger } from '../../utils/Logger';

const BACKUP_FILE_EXT = '.backup.wnc1';
const BACKUP_FILENAME_REGEX = /^(\d+)_([a-zA-Z0-9]+)_(\d+)d_(\d+)n_(\d+)f(?:_(\d+)o)?\.backup\.wnc1$/;
const RESTORE_EXPORT_PREFIX = '_cloud-backup-restore-';
const SCHEDULER_TICK_MS = 60_000;
export const CLOUD_BACKUP_LOCAL_STATE_KEY = 'webnovel-assistant:cloud-backup:last-state';
const BACKGROUND_BACKUP_COOLDOWN_MS = 3 * 60_000;

interface ObsidianAppLocalStorageLike {
	loadLocalStorage?: (key: string) => unknown;
	saveLocalStorage?: (key: string, value: unknown) => void;
}

interface CloudBackupLocalState {
	digest: string;
	ts: number;
	targetKey: string;
}

export function buildCloudBackupObjectKey(
	ts: number,
	deviceTag: string,
	historyDays: number,
	notesCount: number,
	coreDocsCount: number,
	otherDocsCount = 0
): string {
	const safeTs = Math.max(1, Math.trunc(ts));
	const safeTag = sanitizeDeviceTag(deviceTag);
	const safeDays = Math.max(0, Math.trunc(historyDays));
	const safeNotes = Math.max(0, Math.trunc(notesCount));
	const safeDocs = Math.max(0, Math.trunc(coreDocsCount));
	const safeOther = Math.max(0, Math.trunc(otherDocsCount));
	const otherSuffix = safeOther > 0 ? `_${safeOther}o` : '';
	return `backups/${safeTs}_${safeTag}_${safeDays}d_${safeNotes}n_${safeDocs}f${otherSuffix}${BACKUP_FILE_EXT}`;
}

export function parseCloudBackupObjectKey(objectKey: string, size = 0): CloudBackupMeta | null {
	const normalized = objectKey.replace(/^\/+/, '');
	const parts = normalized.split('/');
	if (parts.length !== 2 || parts[0] !== 'backups') {
		return null;
	}
	const match = BACKUP_FILENAME_REGEX.exec(parts[1]);
	if (!match) {
		return null;
	}
	const ts = Number.parseInt(match[1], 10);
	const historyDays = Number.parseInt(match[3], 10);
	const notesCount = Number.parseInt(match[4], 10);
	const coreDocsCount = Number.parseInt(match[5], 10);
	const otherDocsCount = match[6] !== undefined ? Number.parseInt(match[6], 10) : undefined;
	if (!Number.isSafeInteger(ts) || ts <= 0) {
		return null;
	}
	return {
		objectKey: normalized,
		ts,
		deviceTag: match[2],
		historyDays,
		notesCount,
		coreDocsCount,
		...(otherDocsCount !== undefined ? { otherDocsCount } : {}),
		size,
	};
}

function deepCloneJson<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeFolderRulePath(raw: string): string {
	return raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
}

export function isCloudBackupProofreadingDictDoc(
	filePath: string,
	options: {
		exactPaths?: ReadonlySet<string>;
		folderNames?: ReadonlySet<string>;
	}
): boolean {
	const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
	const lastSlash = normalized.lastIndexOf('/');
	if (lastSlash === -1) {
		return false;
	}
	const parentPath = normalized.slice(0, lastSlash);
	const parentSegments = parentPath.split('/');

	if (options.exactPaths) {
		for (const rawDictPath of options.exactPaths) {
			const dictPath = normalizeFolderRulePath(rawDictPath);
			if (!dictPath) continue;
			if (parentPath === dictPath || parentPath.startsWith(`${dictPath}/`)) {
				return true;
			}
		}
	}

	if (options.folderNames) {
		for (const rawFolderName of options.folderNames) {
			const folderName = normalizeFolderRulePath(rawFolderName);
			if (!folderName) continue;
			if (folderName.includes('/')) {
				if (parentPath === folderName || parentPath.startsWith(`${folderName}/`)) {
					return true;
				}
			} else if (parentSegments.includes(folderName)) {
				return true;
			}
		}
	}

	return false;
}

export function isCloudBackupCoreDoc(
	filePath: string,
	basename: string,
	candidates: {
		functionalNames: ReadonlySet<string>;
		loreNames: ReadonlySet<string>;
		dictExactPaths?: ReadonlySet<string>;
		dictFolderNames?: ReadonlySet<string>;
	}
): boolean {
	if (candidates.functionalNames.has(basename)) {
		return true;
	}
	if (candidates.loreNames.has(basename)) {
		return true;
	}
	const normalized = filePath.replace(/\\/g, '/');
	for (const loreName of candidates.loreNames) {
		if (!loreName) continue;
		if (normalized.includes(`/${loreName}/`) || normalized.startsWith(`${loreName}/`)) {
			return true;
		}
	}
	if (
		(candidates.dictExactPaths || candidates.dictFolderNames) &&
		isCloudBackupProofreadingDictDoc(filePath, {
			exactPaths: candidates.dictExactPaths,
			folderNames: candidates.dictFolderNames,
		})
	) {
		return true;
	}
	return false;
}

export function shouldIncludeInCloudBackupCoreDocs(
	filePath: string,
	basename: string,
	isInWorkspace: boolean,
	candidates: {
		functionalNames: ReadonlySet<string>;
		loreNames: ReadonlySet<string>;
		dictExactPaths?: ReadonlySet<string>;
		dictFolderNames?: ReadonlySet<string>;
	}
): boolean {
	if (
		candidates.dictExactPaths &&
		isCloudBackupProofreadingDictDoc(filePath, { exactPaths: candidates.dictExactPaths })
	) {
		return true;
	}
	if (!isInWorkspace) {
		return false;
	}
	return isCloudBackupCoreDoc(filePath, basename, {
		functionalNames: candidates.functionalNames,
		loreNames: candidates.loreNames,
		dictFolderNames: candidates.dictFolderNames,
	});
}

export function shouldIncludeInCloudBackupOtherDocs(
	filePath: string,
	basename: string,
	options: {
		isInWorkspace: boolean;
		isChapterDoc: boolean;
		isCoreDoc: boolean;
		homepagePath?: string | null;
		configDir?: string;
	}
): boolean {
	if (!options.isInWorkspace || options.isChapterDoc || options.isCoreDoc) {
		return false;
	}
	const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
	if (!normalized) {
		return false;
	}
	const normalizedConfigDir = options.configDir
		? options.configDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
		: '';
	if (normalizedConfigDir && (normalized === normalizedConfigDir || normalized.startsWith(`${normalizedConfigDir}/`))) {
		return false;
	}
	const segments = normalized.split('/');
	if (segments.some(seg => seg.startsWith(RESTORE_EXPORT_PREFIX))) {
		return false;
	}
	if (basename.includes('_合并章节')) {
		return false;
	}
	const normalizedHomepage = options.homepagePath?.replace(/\\/g, '/').replace(/^\/+/, '').trim();
	if (normalizedHomepage && normalized === normalizedHomepage) {
		return false;
	}
	return true;
}

/**
 * 深拷贝并剥离敏感/易变字段，防止即使关闭加密也在云端备份中泄漏 Token
 */
export function sanitizeSettingsForCloudBackup(settings: AccurateCountSettings): Record<string, unknown> {
	const cloned = deepCloneJson(settings) as unknown as Record<string, unknown>;
	delete cloned.historyData;
	delete cloned.notesData;
	delete cloned._savedImmersiveLayout;

	const snapshotObj = cloned.snapshot;
	if (snapshotObj && typeof snapshotObj === 'object' && !Array.isArray(snapshotObj)) {
		const fns = (snapshotObj as Record<string, unknown>).fastNoteSync;
		if (fns && typeof fns === 'object' && !Array.isArray(fns)) {
			delete (fns as Record<string, unknown>).apiToken;
		}
	}

	return cloned;
}

function formatRestoreTimestamp(ts: number): string {
	const d = new Date(ts);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function validateBackupPayload(raw: unknown): CloudDataBackupPayload {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new Error('Cloud backup payload is not a valid object');
	}
	const rec = raw as Record<string, unknown>;
	if (rec.version !== 1) {
		throw new Error(`Unsupported cloud backup version: ${String(rec.version)}`);
	}
	if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) {
		throw new Error('Cloud backup payload has invalid createdAt');
	}
	if (!rec.historyData || typeof rec.historyData !== 'object' || Array.isArray(rec.historyData)) {
		throw new Error('Cloud backup payload has invalid historyData');
	}
	if (!Array.isArray(rec.notesData)) {
		throw new Error('Cloud backup payload has invalid notesData');
	}
	if (!rec.settingsData || typeof rec.settingsData !== 'object' || Array.isArray(rec.settingsData)) {
		throw new Error('Cloud backup payload has invalid settingsData');
	}

	let coreDocs: CloudBackupCoreDoc[] | undefined;
	if (rec.coreDocs !== undefined) {
		if (!Array.isArray(rec.coreDocs)) {
			throw new Error('Cloud backup payload has invalid coreDocs');
		}
		coreDocs = [];
		for (const item of rec.coreDocs) {
			if (
				item &&
				typeof item === 'object' &&
				!Array.isArray(item) &&
				typeof (item as Record<string, unknown>).path === 'string' &&
				typeof (item as Record<string, unknown>).content === 'string'
			) {
				coreDocs.push({
					path: (item as Record<string, unknown>).path as string,
					content: (item as Record<string, unknown>).content as string,
				});
			}
		}
	}

	let otherDocs: CloudBackupCoreDoc[] | undefined;
	if (rec.otherDocs !== undefined) {
		if (!Array.isArray(rec.otherDocs)) {
			throw new Error('Cloud backup payload has invalid otherDocs');
		}
		otherDocs = [];
		for (const item of rec.otherDocs) {
			if (
				item &&
				typeof item === 'object' &&
				!Array.isArray(item) &&
				typeof (item as Record<string, unknown>).path === 'string' &&
				typeof (item as Record<string, unknown>).content === 'string'
			) {
				otherDocs.push({
					path: (item as Record<string, unknown>).path as string,
					content: (item as Record<string, unknown>).content as string,
				});
			}
		}
	}

	return {
		version: 1,
		createdAt: rec.createdAt,
		deviceId: typeof rec.deviceId === 'string' ? rec.deviceId : 'unknown',
		pluginVersion: typeof rec.pluginVersion === 'string' ? rec.pluginVersion : '',
		historyData: rec.historyData as Record<string, unknown>,
		notesData: rec.notesData,
		settingsData: rec.settingsData as Record<string, unknown>,
		...(coreDocs ? { coreDocs } : {}),
		...(otherDocs ? { otherDocs } : {}),
	};
}

export interface CloudBackupRestorePatch {
	historyData?: Record<string, DailyStat>;
	notesData?: StickyNoteState[];
	settingsData?: Record<string, unknown>;
}

export interface CloudDataBackupServiceDeps {
	app: App;
	cloudSnapshotService: CloudSnapshotService;
	getPluginVersion: () => string;
	getDeviceId: () => string | null;
	getSettings: () => AccurateCountSettings | undefined;
	isSettingsHealthy: () => boolean;
	writeLocalRescueBackup: (tag?: string) => Promise<string | null>;
	applyRestoredData: (patch: CloudBackupRestorePatch) => Promise<void>;
	collectCoreDocs?: () => Promise<CloudBackupCoreDoc[]>;
	collectOtherDocs?: () => Promise<CloudBackupCoreDoc[]>;
	now?: () => number;
	backgroundCooldownMs?: number;
	beforeAutoBackup?: () => Promise<'proceed' | 'defer-conflict'>;
	onBackupUploaded?: (info: {
		objectKey: string;
		ts: number;
		payload: CloudDataBackupPayload;
	}) => Promise<void> | void;
}

/**
 * 重要数据云端自动备份与分块安全恢复服务
 */
export class CloudDataBackupService {
	private app: App;
	private cloudSnapshotService: CloudSnapshotService;
	private getPluginVersion: () => string;
	private getDeviceId: () => string | null;
	private getSettings: () => AccurateCountSettings | undefined;
	private isSettingsHealthy: () => boolean;
	private writeLocalRescueBackup: (tag?: string) => Promise<string | null>;
	private applyRestoredData: (patch: CloudBackupRestorePatch) => Promise<void>;
	private collectCoreDocs?: () => Promise<CloudBackupCoreDoc[]>;
	private collectOtherDocs?: () => Promise<CloudBackupCoreDoc[]>;
	private now: () => number;
	private backgroundCooldownMs: number;
	private beforeAutoBackup?: () => Promise<'proceed' | 'defer-conflict'>;
	private onBackupUploaded?: (info: {
		objectKey: string;
		ts: number;
		payload: CloudDataBackupPayload;
	}) => Promise<void> | void;
	private onBackupRestored?: (info: {
		objectKey: string;
		payload: CloudDataBackupPayload;
		options: CloudBackupRestoreOptions;
	}) => Promise<void> | void;
	private memoryFallback = new Map<string, unknown>();

	private lastUploadedDigest: string | null = null;
	private lastUploadedTargetKey: string | null = null;
	private lastAutoBackupTs = 0;
	private lastBackgroundCheckTs = 0;
	private opQueue: Promise<void> = Promise.resolve();
	private schedulerTimer: number | null = null;
	private isDestroyed = false;

	constructor(deps: CloudDataBackupServiceDeps) {
		this.app = deps.app;
		this.cloudSnapshotService = deps.cloudSnapshotService;
		this.getPluginVersion = deps.getPluginVersion;
		this.getDeviceId = deps.getDeviceId;
		this.getSettings = deps.getSettings;
		this.isSettingsHealthy = deps.isSettingsHealthy;
		this.writeLocalRescueBackup = deps.writeLocalRescueBackup;
		this.applyRestoredData = deps.applyRestoredData;
		this.collectCoreDocs = deps.collectCoreDocs;
		this.collectOtherDocs = deps.collectOtherDocs;
		this.now = deps.now ?? (() => Date.now());
		this.backgroundCooldownMs = deps.backgroundCooldownMs ?? BACKGROUND_BACKUP_COOLDOWN_MS;
		this.beforeAutoBackup = deps.beforeAutoBackup;
		this.onBackupUploaded = deps.onBackupUploaded;
		this.hydrateLocalState();
	}

	public setBeforeAutoBackupHook(hook?: () => Promise<'proceed' | 'defer-conflict'>): void {
		this.beforeAutoBackup = hook;
	}

	public setOnBackupUploadedHook(
		hook?: (info: {
			objectKey: string;
			ts: number;
			payload: CloudDataBackupPayload;
		}) => Promise<void> | void
	): void {
		this.onBackupUploaded = hook;
	}

	public setOnBackupRestoredHook(
		hook?: (info: {
			objectKey: string;
			payload: CloudDataBackupPayload;
			options: CloudBackupRestoreOptions;
		}) => Promise<void> | void
	): void {
		this.onBackupRestored = hook;
	}

	/**
	 * Shared single-flight async mutex coordinating cloud backup, restore, sync, and conflict resolution.
	 */
	public runExclusive<T>(task: () => Promise<T>): Promise<T> {
		const run = async (): Promise<T> => task();
		const result = this.opQueue.then(run, run);
		this.opQueue = result.then(() => undefined, () => undefined);
		return result;
	}

	private readLocal(key: string): unknown {
		const storage = this.app as unknown as ObsidianAppLocalStorageLike;
		if (typeof storage.loadLocalStorage === 'function') {
			try {
				return storage.loadLocalStorage(key);
			} catch {
				// 降级到实例内存
			}
		}
		return this.memoryFallback.get(key) ?? null;
	}

	private writeLocal(key: string, value: unknown): void {
		const storage = this.app as unknown as ObsidianAppLocalStorageLike;
		if (typeof storage.saveLocalStorage === 'function') {
			try {
				storage.saveLocalStorage(key, value);
				return;
			} catch {
				// 降级到实例内存
			}
		}
		if (value === null || value === undefined) {
			this.memoryFallback.delete(key);
		} else {
			this.memoryFallback.set(key, value);
		}
	}

	private hydrateLocalState(): void {
		const raw = this.readLocal(CLOUD_BACKUP_LOCAL_STATE_KEY);
		if (typeof raw !== 'string' || raw.trim().length === 0) return;
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
			const rec = parsed as Record<string, unknown>;
			if (
				typeof rec.digest === 'string' &&
				rec.digest.length > 0 &&
				typeof rec.ts === 'number' &&
				Number.isFinite(rec.ts) &&
				typeof rec.targetKey === 'string'
			) {
				this.lastUploadedDigest = rec.digest;
				this.lastAutoBackupTs = rec.ts;
				this.lastUploadedTargetKey = rec.targetKey;
			}
		} catch {
			// 损坏的本地状态忽略即可
		}
	}

	private persistLocalState(state: CloudBackupLocalState): void {
		this.lastUploadedDigest = state.digest;
		this.lastAutoBackupTs = state.ts;
		this.lastUploadedTargetKey = state.targetKey;
		this.writeLocal(CLOUD_BACKUP_LOCAL_STATE_KEY, JSON.stringify(state));
	}

	private buildTargetKey(): string {
		const s = this.cloudSnapshotService.getCloudS3Settings();
		return `${s.mode ?? 'custom-s3'}|${s.endpoint}|${s.bucket}|${s.prefix}|${s.encryptEnabled ? '1' : '0'}`;
	}

	private async computeCurrentBackupSnapshot(settings: AccurateCountSettings): Promise<{
		historyData: Record<string, DailyStat>;
		notesData: StickyNoteState[];
		settingsData: Record<string, unknown>;
		coreDocs?: CloudBackupCoreDoc[];
		otherDocs?: CloudBackupCoreDoc[];
		digest: string;
		targetKey: string;
	}> {
		const cloudSettings = this.cloudSnapshotService.getCloudS3Settings();
		const historyData = settings.historyData ? deepCloneJson(settings.historyData) : {};
		const notesData = Array.isArray(settings.notesData) ? deepCloneJson(settings.notesData) : [];
		const settingsData = sanitizeSettingsForCloudBackup(settings);
		const coreDocs =
			cloudSettings.backupIncludeCoreDocs && this.collectCoreDocs
				? await this.collectCoreDocs()
				: undefined;
		const otherDocs =
			cloudSettings.backupIncludeOtherDocs && this.collectOtherDocs
				? await this.collectOtherDocs()
				: undefined;

		const contentForDigest = JSON.stringify({
			historyData,
			notesData,
			settingsData,
			...(coreDocs ? { coreDocs } : {}),
			...(otherDocs ? { otherDocs } : {}),
		});
		const digest = await sha256Hex(contentForDigest);
		return {
			historyData,
			notesData,
			settingsData,
			...(coreDocs ? { coreDocs } : {}),
			...(otherDocs ? { otherDocs } : {}),
			digest,
			targetKey: this.buildTargetKey(),
		};
	}

	/**
	 * 供 CloudDataSyncService 在拉取并完全对齐云端备份后调用，抑制立即重复上传回声
	 */
	public async markCurrentDataAsSynced(backupTs?: number): Promise<void> {
		if (this.isDestroyed || !this.isSettingsHealthy()) return;
		const settings = this.getSettings();
		if (!settings || typeof settings !== 'object' || Object.keys(settings).length === 0) return;
		const snapshot = await this.computeCurrentBackupSnapshot(settings);
		this.persistLocalState({
			digest: snapshot.digest,
			ts: backupTs ?? this.now(),
			targetKey: snapshot.targetKey,
		});
	}

	public async createBackupNow(options?: {
		force?: boolean;
	}): Promise<{ uploaded: boolean; skippedUnchanged: boolean; deferredForConflict?: boolean; meta?: CloudBackupMeta }> {
		if (this.isDestroyed) {
			throw new Error('CloudDataBackupService is destroyed or shutting down');
		}
		return this.runExclusive(async () => {
			if (this.isDestroyed) {
				throw new Error('CloudDataBackupService is destroyed or shutting down');
			}
			return this.executeCreateBackup(options?.force === true);
		});
	}

	private async executeCreateBackup(
		force: boolean
	): Promise<{ uploaded: boolean; skippedUnchanged: boolean; deferredForConflict?: boolean; meta?: CloudBackupMeta }> {
		if (!this.isSettingsHealthy()) {
			throw new Error('Refusing to upload cloud backup while settings are not healthy or failed to load');
		}
		const settings = this.getSettings();
		if (!settings || typeof settings !== 'object' || Object.keys(settings).length === 0) {
			throw new Error('Refusing to upload empty settings backup');
		}

		if (!force && this.beforeAutoBackup) {
			const decision = await this.beforeAutoBackup();
			if (decision === 'defer-conflict') {
				return { uploaded: false, skippedUnchanged: false, deferredForConflict: true };
			}
		}

		const latestSettings = this.getSettings();
		if (!latestSettings || typeof latestSettings !== 'object' || Object.keys(latestSettings).length === 0) {
			throw new Error('Refusing to upload empty settings backup');
		}

		const snapshot = await this.computeCurrentBackupSnapshot(latestSettings);
		const { historyData, notesData, settingsData, coreDocs, otherDocs, digest, targetKey } = snapshot;
		if (!force && this.lastUploadedDigest === digest && this.lastUploadedTargetKey === targetKey) {
			this.persistLocalState({ digest, ts: this.now(), targetKey });
			return { uploaded: false, skippedUnchanged: true };
		}

		const ready = await this.cloudSnapshotService.ensureReadyForCloudOp(true);
		const ts = this.now();
		const deviceId = this.getDeviceId() ?? 'dev';
		const deviceTag = sanitizeDeviceTag(deviceId);

		const payload: CloudDataBackupPayload = {
			version: 1,
			createdAt: ts,
			deviceId,
			pluginVersion: this.getPluginVersion(),
			historyData,
			notesData,
			settingsData,
			...(coreDocs ? { coreDocs } : {}),
			...(otherDocs ? { otherDocs } : {}),
		};

		const encoded = await encodeCloudPayload(JSON.stringify(payload), {
			encrypt: ready.settings.encryptEnabled,
			passphrase: ready.settings.encryptEnabled ? ready.passphrase : undefined,
			vaultSalt: ready.saltBytes,
			compress: true,
		});

		const historyDays = Object.keys(historyData).length;
		const notesCount = notesData.length;
		const coreDocsCount = coreDocs?.length ?? 0;
		const otherDocsCount = otherDocs?.length ?? 0;
		const objectKey = buildCloudBackupObjectKey(ts, deviceTag, historyDays, notesCount, coreDocsCount, otherDocsCount);

		await ready.adapter.putObject(objectKey, encoded, 'application/octet-stream');

		this.persistLocalState({ digest, ts, targetKey });

		if (this.onBackupUploaded) {
			try {
				await this.onBackupUploaded({ objectKey, ts, payload });
			} catch (err) {
				Logger.warn('[CloudDataBackupService] Failed to notify sync service after upload:', err);
			}
		}

		if (ready.settings.maxBackups > 0) {
			try {
				await this.pruneBackups();
			} catch (err) {
				Logger.warn('[CloudDataBackupService] Failed to prune old backups:', err);
			}
		}

		return {
			uploaded: true,
			skippedUnchanged: false,
			meta: {
				objectKey,
				ts,
				deviceTag,
				historyDays,
				notesCount,
				coreDocsCount,
				...(otherDocsCount > 0 ? { otherDocsCount } : {}),
				size: encoded.byteLength,
			},
		};
	}

	public async listBackups(limit = 50): Promise<CloudBackupMeta[]> {
		if (this.isDestroyed) return [];
		const ready = await this.cloudSnapshotService.ensureReadyForCloudOp(false);
		const objects = await ready.adapter.listAllObjects('backups/');
		const metas: CloudBackupMeta[] = [];

		for (const obj of objects) {
			const parsed = parseCloudBackupObjectKey(obj.key, obj.size);
			if (parsed) {
				metas.push(parsed);
			}
		}

		metas.sort((a, b) => b.ts - a.ts);
		return limit > 0 ? metas.slice(0, limit) : metas;
	}

	public async readBackupPayload(objectKey: string): Promise<CloudDataBackupPayload> {
		if (this.isDestroyed) {
			throw new Error('CloudDataBackupService is destroyed or shutting down');
		}
		const ready = await this.cloudSnapshotService.ensureReadyForCloudOp(false);
		const remote = await ready.adapter.getObject(objectKey);
		if (!remote) {
			throw new Error(`Cloud backup object not found: ${objectKey}`);
		}
		const text = await decodeCloudText(remote.data, ready.settings.encryptEnabled ? ready.passphrase : undefined);
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			throw new Error('Cloud backup payload is not valid JSON');
		}
		return validateBackupPayload(parsed);
	}

	private async ensureParentFolders(filePath: string): Promise<void> {
		const segments = filePath.split('/');
		if (segments.length <= 1) return;
		let current = '';
		for (let i = 0; i < segments.length - 1; i++) {
			current = current ? `${current}/${segments[i]}` : segments[i];
			const existing = this.app.vault.getAbstractFileByPath(current);
			if (!existing) {
				try {
					await this.app.vault.createFolder(current);
				} catch {
					// 目录可能已被并发创建，继续后续写入
				}
			}
		}
	}

	private async exportDocsCopies(docs: readonly CloudBackupCoreDoc[], rootDir: string): Promise<string[]> {
		const createdPaths: string[] = [];

		for (const doc of docs) {
			const cleanRelative = doc.path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.\.\//g, '');
			if (!cleanRelative) continue;
			let targetPath = `${rootDir}/${cleanRelative}`;
			let suffix = 1;
			while (this.app.vault.getAbstractFileByPath(targetPath)) {
				const dotIdx = cleanRelative.lastIndexOf('.');
				if (dotIdx > 0) {
					targetPath = `${rootDir}/${cleanRelative.slice(0, dotIdx)}-${suffix}${cleanRelative.slice(dotIdx)}`;
				} else {
					targetPath = `${rootDir}/${cleanRelative}-${suffix}`;
				}
				suffix += 1;
			}
			await this.ensureParentFolders(targetPath);
			await this.app.vault.create(targetPath, doc.content);
			createdPaths.push(targetPath);
		}

		return createdPaths;
	}

	public async restoreBackup(
		objectKey: string,
		options: CloudBackupRestoreOptions
	): Promise<CloudBackupRestoreResult> {
		if (this.isDestroyed) {
			throw new Error('CloudDataBackupService is destroyed or shutting down');
		}
		if (
			!options.restoreHistory &&
			!options.restoreNotes &&
			!options.restoreSettings &&
			!options.exportCoreDocs &&
			!options.exportOtherDocs
		) {
			return {
				rescueBackupPath: null,
				restoredSettings: false,
				exportedCoreDocPaths: [],
				exportedOtherDocPaths: [],
			};
		}

		return this.runExclusive(async () => {
			if (this.isDestroyed) {
				throw new Error('CloudDataBackupService is destroyed or shutting down');
			}
			const payload = await this.readBackupPayload(objectKey);
			let rescueBackupPath: string | null = null;
			let restoredHistoryDays: number | undefined;
			let restoredNotesCount: number | undefined;
			let restoredSettings = false;

			if (options.restoreHistory || options.restoreNotes || options.restoreSettings) {
				// 强制先写本地救援备份；若抛错则中止恢复，防止覆盖作者数据
				rescueBackupPath = await this.writeLocalRescueBackup('cloud-restore');

				const patch: CloudBackupRestorePatch = {};
				if (options.restoreHistory) {
					patch.historyData = deepCloneJson(payload.historyData) as Record<string, DailyStat>;
					restoredHistoryDays = Object.keys(patch.historyData).length;
				}
				if (options.restoreNotes) {
					patch.notesData = deepCloneJson(payload.notesData) as StickyNoteState[];
					restoredNotesCount = patch.notesData.length;
				}
				if (options.restoreSettings) {
					patch.settingsData = deepCloneJson(payload.settingsData);
					restoredSettings = true;
				}

				await this.applyRestoredData(patch);
				await this.markCurrentDataAsSynced(payload.createdAt).catch(() => undefined);
				if (this.onBackupRestored) {
					try {
						await this.onBackupRestored({ objectKey, payload, options });
					} catch (err) {
						Logger.warn('[CloudDataBackupService] onBackupRestored hook failed:', err);
					}
				}
			}

			const shouldExportCore = Boolean(options.exportCoreDocs && payload.coreDocs && payload.coreDocs.length > 0);
			const shouldExportOther = Boolean(options.exportOtherDocs && payload.otherDocs && payload.otherDocs.length > 0);
			const exportRootDir =
				shouldExportCore || shouldExportOther
					? `${RESTORE_EXPORT_PREFIX}${formatRestoreTimestamp(this.now())}`
					: '';

			const exportedCoreDocPaths = shouldExportCore
				? await this.exportDocsCopies(payload.coreDocs!, exportRootDir)
				: [];
			const exportedOtherDocPaths = shouldExportOther
				? await this.exportDocsCopies(payload.otherDocs!, exportRootDir)
				: [];

			return {
				rescueBackupPath,
				...(restoredHistoryDays !== undefined ? { restoredHistoryDays } : {}),
				...(restoredNotesCount !== undefined ? { restoredNotesCount } : {}),
				restoredSettings,
				exportedCoreDocPaths,
				exportedOtherDocPaths,
			};
		});
	}

	public async pruneBackups(): Promise<number> {
		const policy = await this.cloudSnapshotService.getEffectiveRetentionPolicy();
		const maxBackups = Math.max(0, Math.floor(policy.maxBackups));
		if (maxBackups <= 0) {
			return 0;
		}
		const ready = await this.cloudSnapshotService.ensureReadyForCloudOp(false);
		const objects = await ready.adapter.listAllObjects('backups/');
		const parsed = objects
			.map(obj => parseCloudBackupObjectKey(obj.key, obj.size))
			.filter((item): item is CloudBackupMeta => item !== null)
			.sort((a, b) => b.ts - a.ts);

		if (parsed.length <= 1 || parsed.length <= maxBackups) {
			return 0;
		}

		const toDelete = parsed.slice(maxBackups).map(item => item.objectKey);
		await ready.adapter.deleteObjects(toDelete);
		return toDelete.length;
	}

	public startAutoBackupScheduler(): void {
		if (this.isDestroyed || this.schedulerTimer !== null) return;
		this.schedulerTimer = window.setInterval(() => {
			void this.tickAutoBackup();
		}, SCHEDULER_TICK_MS);
	}

	public stopAutoBackupScheduler(): void {
		if (this.schedulerTimer !== null) {
			window.clearInterval(this.schedulerTimer);
			this.schedulerTimer = null;
		}
	}

	private async tickAutoBackup(): Promise<void> {
		if (this.isDestroyed || !this.isSettingsHealthy()) return;
		const settings = this.getSettings();
		if (settings?.snapshot?.provider !== 'cloud-s3') return;
		const cloudSettings = this.cloudSnapshotService.getCloudS3Settings();
		if (!cloudSettings.autoBackupEnabled) return;
		const intervalMs = Math.max(1, cloudSettings.autoBackupIntervalMinutes) * 60_000;
		if (this.now() - this.lastAutoBackupTs < intervalMs) return;
		if (!this.cloudSnapshotService.getAvailability().ok) return;

		try {
			await this.createBackupNow({ force: false });
		} catch (err) {
			Logger.warn('[CloudDataBackupService] Scheduled auto backup failed:', err);
		}
	}

	/**
	 * 窗口失焦 / 切入后台时按冷却时间补传一次变更数据，减少跨端切换等待
	 */
	public async maybeBackupOnBackground(): Promise<{
		uploaded: boolean;
		skippedUnchanged: boolean;
		deferredForConflict?: boolean;
	} | null> {
		if (this.isDestroyed || !this.isSettingsHealthy()) return null;
		const settings = this.getSettings();
		if (settings?.snapshot?.provider !== 'cloud-s3') return null;
		const cloudSettings = this.cloudSnapshotService.getCloudS3Settings();
		if (!cloudSettings.autoBackupEnabled) return null;
		if (!this.cloudSnapshotService.getAvailability().ok) return null;

		const nowMs = this.now();
		const lastActivityTs = Math.max(this.lastAutoBackupTs, this.lastBackgroundCheckTs);
		if (lastActivityTs > 0 && nowMs - lastActivityTs < this.backgroundCooldownMs) {
			return null;
		}
		this.lastBackgroundCheckTs = nowMs;

		try {
			return await this.createBackupNow({ force: false });
		} catch (err) {
			Logger.warn('[CloudDataBackupService] Background auto backup failed:', err);
			return null;
		}
	}

	public async destroy(): Promise<void> {
		this.isDestroyed = true;
		this.stopAutoBackupScheduler();
		await raceWithTimeout(this.opQueue, DEFAULT_CLOUD_SHUTDOWN_TIMEOUT_MS);
	}
}
