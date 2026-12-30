import { TFile, type App } from 'obsidian';
import {
	DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
	type CloudBulkInitProgress,
	type CloudBulkInitResult,
	type CloudConnectionResult,
	type CloudOfficialResolvedConfig,
	type CloudRecentChapterEntry,
	type CloudRecentChaptersIndex,
	type CloudResolvedStorageConfig,
	type CloudRetentionPolicy,
	type CloudS3Credentials,
	type CloudS3ResolvedConfig,
	type CloudS3SnapshotSettings,
	type CloudVaultCanary,
	type OfficialCloudAccountStatusDto,
} from '../../types/cloudSnapshot';
import type { SnapshotSettings } from '../../types/settings';
import { computeCloudSnapshotKey, type CloudS3SnapshotRef } from '../../types/writingJourney';
import type { NativeSnapshotMeta } from '../NativeSnapshotService';
import { DEFAULT_CLOUD_SHUTDOWN_TIMEOUT_MS, raceWithTimeout } from './cloudHttpRequest';
import type { LocalCredentialStore } from './LocalCredentialStore';
import {
	CloudCryptoError,
	clearDerivedKeyCache,
	createVaultCanary,
	decodeCloudText,
	encodeCloudPayload,
	sha256Hex,
	verifyVaultCanary,
} from './CloudCryptoHelper';
import type { CloudStorageAdapter } from './CloudStorageAdapter';
import {
	OfficialCloudError,
	OfficialCloudStorageAdapter,
	normalizeOfficialApiBaseUrl,
	normalizeOfficialVaultPrefix,
} from './OfficialCloudStorageAdapter';
import { S3StorageAdapter, resolveCloudS3Config } from './S3StorageAdapter';
import { Logger } from '../../utils/Logger';

export const CLOUD_VAULT_CANARY_KEY = 'meta/vault.json';
export const CLOUD_RECENT_INDEX_KEY = 'meta/recent.wnc1';
const RECENT_INDEX_MAX_ENTRIES = 20;
const RELAY_ECHO_SUPPRESS_MS = 5_000;
const CONTENT_CACHE_MAX_SIZE = 60;
const KEY_CACHE_MAX_SIZE = 500;
const DEFAULT_DEBOUNCE_MS = 3_000;
const DEFAULT_MAX_WAIT_MS = 10_000;
const TIME_MATCH_WINDOW_MS = 5 * 60 * 1000;
const SNAPSHOT_FILE_EXT = '.snap.wnc1';
const SNAPSHOT_FILENAME_REGEX = /^(\d+)_([a-zA-Z0-9]+)_([0-9a-f]{8})_(\d+)\.snap\.wnc1$/;
const RECENT_CREATE_TTL_MS = 10 * 60 * 1000;
const RECENT_CREATE_MAX_SIZE = 200;
const RETENTION_POLICY_CACHE_TTL_MS = 5 * 60_000;
const UNTITLED_BASENAME_REGEX = /^(untitled|未命名|無題|無標題)(\s+\d+)?$/i;

export interface ParsedCloudSnapshotObjectKey {
	pathHash: string;
	ts: number;
	deviceTag: string;
	digest8: string;
	charCount: number;
}

export function sanitizeDeviceTag(deviceId: string | null | undefined): string {
	const cleaned = (deviceId ?? '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8);
	return cleaned || 'dev';
}

export function buildCloudSnapshotObjectKey(
	pathHash: string,
	ts: number,
	deviceTag: string,
	digest: string,
	charCount: number
): string {
	const safeTs = Math.max(1, Math.trunc(ts));
	const safeTag = sanitizeDeviceTag(deviceTag);
	const digest8 = digest.slice(0, 8).toLowerCase();
	const safeChars = Math.max(0, Math.trunc(charCount));
	return `snapshots/${pathHash}/${safeTs}_${safeTag}_${digest8}_${safeChars}${SNAPSHOT_FILE_EXT}`;
}

export function parseCloudSnapshotObjectKey(objectKey: string): ParsedCloudSnapshotObjectKey | null {
	const normalized = objectKey.replace(/^\/+/, '');
	const parts = normalized.split('/');
	if (parts.length !== 3 || parts[0] !== 'snapshots') {
		return null;
	}
	const pathHash = parts[1];
	const filename = parts[2];
	if (!/^[0-9a-f]{64}$/i.test(pathHash)) {
		return null;
	}
	const match = SNAPSHOT_FILENAME_REGEX.exec(filename);
	if (!match) {
		return null;
	}
	const ts = Number.parseInt(match[1], 10);
	const charCount = Number.parseInt(match[4], 10);
	if (!Number.isSafeInteger(ts) || ts <= 0 || !Number.isFinite(charCount) || charCount < 0) {
		return null;
	}
	return {
		pathHash: pathHash.toLowerCase(),
		ts,
		deviceTag: match[2],
		digest8: match[3].toLowerCase(),
		charCount,
	};
}

export type CloudSnapshotAvailability =
	| {
			ok: true;
			mode: 'custom-s3';
			config: CloudS3ResolvedConfig;
			settings: CloudS3SnapshotSettings;
			passphrase: string;
	  }
	| {
			ok: true;
			mode: 'official';
			config: CloudOfficialResolvedConfig;
			settings: CloudS3SnapshotSettings;
			passphrase: string;
	  }
	| { ok: false; reason: string };

interface KeyCacheEntry {
	objectKey: string;
	path: string;
	ts: number;
	digest8: string;
	size: number;
}

interface ChapterTrackingState {
	lastSnapshotTs: number;
	lastSnapshotWordCount: number;
	lastDigest: string | null;
	lastRef: CloudS3SnapshotRef | null;
	dirty: boolean;
	modifySeq: number;
	debounceTimer: number | null;
	pendingSinceTs: number | null;
}

interface RecentCreateEntry {
	createdAt: number;
	initialContent: string;
	pendingInitialUpload: boolean;
}

interface CanaryCacheEntry {
	saltBytes?: Uint8Array;
	canary?: CloudVaultCanary;
	retentionPolicy?: CloudRetentionPolicy;
	fetchedAt: number;
}

export interface CloudSnapshotServiceDeps {
	app: App;
	credentialStore: LocalCredentialStore;
	getSnapshotSettings: () => SnapshotSettings | undefined;
	getDeviceId: () => string | null;
	countWords?: (text: string) => number;
	isTrackedChapterFile?: (file: TFile) => boolean;
	createAdapter?: (config: CloudS3ResolvedConfig) => CloudStorageAdapter;
	createOfficialAdapter?: (config: CloudOfficialResolvedConfig) => OfficialCloudStorageAdapter;
	now?: () => number;
	debounceMs?: number;
	maxWaitMs?: number;
	retentionPolicyTtlMs?: number;
	onRetentionPolicySynced?: (policy: CloudRetentionPolicy) => Promise<void> | void;
}

function defaultCountWords(text: string): number {
	return text.replace(/\s+/g, '').length;
}

function defaultIsTrackedChapterFile(file: TFile, configDir?: string): boolean {
	if (!file || file.extension !== 'md') return false;
	const p = file.path.replace(/\\/g, '/');
	const normalizedConfigDir = (configDir ?? '').replace(/^\/+|\/+$/g, '');
	if (normalizedConfigDir && p.startsWith(`${normalizedConfigDir}/`)) return false;
	return !p.startsWith('.trash/');
}

function normalizeTextContent(text: string): string {
	return text.replace(/\r\n/g, '\n');
}

function sleepMs(ms: number): Promise<void> {
	if (ms <= 0) return Promise.resolve();
	if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
		return new Promise(resolve => {
			window.setTimeout(resolve, ms);
		});
	}
	return Promise.resolve();
}

function parseRecentChaptersIndexJson(raw: string): CloudRecentChapterEntry[] {
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return [];
		}
		const rec = parsed as Record<string, unknown>;
		if (rec.version !== 1 || !Array.isArray(rec.entries)) {
			return [];
		}
		const result: CloudRecentChapterEntry[] = [];
		for (const item of rec.entries) {
			if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
			const e = item as Record<string, unknown>;
			if (
				typeof e.path === 'string' && e.path.length > 0 &&
				typeof e.objectKey === 'string' && e.objectKey.length > 0 &&
				typeof e.ts === 'number' && Number.isFinite(e.ts) && e.ts > 0 &&
				typeof e.digest === 'string' && /^[0-9a-f]{64}$/i.test(e.digest)
			) {
				result.push({
					path: e.path,
					objectKey: e.objectKey,
					ts: e.ts,
					deviceTag: typeof e.deviceTag === 'string' ? e.deviceTag : 'dev',
					digest: e.digest.toLowerCase(),
					charCount: typeof e.charCount === 'number' && Number.isFinite(e.charCount) ? Math.max(0, Math.trunc(e.charCount)) : 0,
				});
			}
		}
		result.sort((a, b) => b.ts - a.ts);
		return result.slice(0, RECENT_INDEX_MAX_ENTRIES);
	} catch {
		return [];
	}
}

function clampPolicyInt(value: unknown, max: number): number | null {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
	return Math.min(max, Math.floor(value));
}

function parseRetentionPolicy(raw: unknown): CloudRetentionPolicy | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return undefined;
	}
	const rec = raw as Record<string, unknown>;
	const maxSnapshotsPerChapter = clampPolicyInt(rec.maxSnapshotsPerChapter, 5000);
	const retentionDays = clampPolicyInt(rec.retentionDays, 3650);
	const maxBackups = clampPolicyInt(rec.maxBackups, 500);
	const updatedAt = rec.updatedAt;
	if (
		maxSnapshotsPerChapter === null ||
		retentionDays === null ||
		maxBackups === null ||
		typeof updatedAt !== 'number' ||
		!Number.isFinite(updatedAt) ||
		updatedAt <= 0
	) {
		return undefined;
	}
	return {
		maxSnapshotsPerChapter,
		retentionDays,
		maxBackups,
		updatedAt: Math.trunc(updatedAt),
	};
}

function parseVaultCanaryJson(raw: string): CloudVaultCanary | null {
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return null;
		}
		const rec = parsed as Record<string, unknown>;
		if (rec.version !== 1 || typeof rec.encrypted !== 'boolean' || typeof rec.createdAt !== 'number') {
			return null;
		}
		const retentionPolicy = parseRetentionPolicy(rec.retentionPolicy);
		return {
			version: 1,
			encrypted: rec.encrypted,
			...(typeof rec.salt === 'string' ? { salt: rec.salt } : {}),
			...(typeof rec.canary === 'string' ? { canary: rec.canary } : {}),
			createdAt: rec.createdAt,
			...(retentionPolicy ? { retentionPolicy } : {}),
		};
	} catch {
		return null;
	}
}

/**
 * 云端章节快照服务（Append-Only 单向归档 + 跨设备只读回放）
 *
 * 目录布局：
 *   meta/vault.json                                            # 加密模式与口令校验金丝雀
 *   snapshots/<pathHash>/<ts>_<device>_<digest8>_<chars>.snap.wnc1
 */
export class CloudSnapshotService {
	private app: App;
	private credentialStore: LocalCredentialStore;
	private getSnapshotSettings: () => SnapshotSettings | undefined;
	private getDeviceId: () => string | null;
	private countWords: (text: string) => number;
	private isTrackedChapterFile: (file: TFile) => boolean;
	private createAdapter: (config: CloudS3ResolvedConfig) => CloudStorageAdapter;
	private createOfficialAdapter: (config: CloudOfficialResolvedConfig) => OfficialCloudStorageAdapter;
	private cachedOfficialStatus: OfficialCloudAccountStatusDto | null = null;
	private now: () => number;
	private debounceMs: number;
	private maxWaitMs: number;
	private retentionPolicyTtlMs: number;
	private onRetentionPolicySynced?: (policy: CloudRetentionPolicy) => Promise<void> | void;

	private contentCache = new Map<string, string>();
	private keyToEntry = new Map<number, KeyCacheEntry>();
	private canaryCache = new Map<string, CanaryCacheEntry>();
	private chapterStates = new Map<string, ChapterTrackingState>();
	private recentCreates = new Map<string, RecentCreateEntry>();
	private saveQueues = new Map<string, Promise<unknown>>();
	private recentIndexQueue: Promise<unknown> = Promise.resolve();
	private cachedRecentEntries: Map<string, CloudRecentChapterEntry> | null = null;
	private pendingRecentEntries = new Map<string, CloudRecentChapterEntry>();
	private recentFlushPromise: Promise<void> | null = null;
	private suppressedUntilByPath = new Map<string, number>();
	private pendingWrites = new Set<Promise<unknown>>();
	private isDestroyed = false;

	constructor(deps: CloudSnapshotServiceDeps) {
		this.app = deps.app;
		this.credentialStore = deps.credentialStore;
		this.getSnapshotSettings = deps.getSnapshotSettings;
		this.getDeviceId = deps.getDeviceId;
		this.countWords = deps.countWords ?? defaultCountWords;
		this.isTrackedChapterFile = deps.isTrackedChapterFile ?? ((file: TFile) => defaultIsTrackedChapterFile(file, deps.app.vault?.configDir));
		this.createAdapter = deps.createAdapter ?? (config => new S3StorageAdapter(config));
		this.createOfficialAdapter = deps.createOfficialAdapter ?? (config => new OfficialCloudStorageAdapter({
			apiBaseUrl: config.apiBaseUrl,
			prefix: config.prefix,
			credentialStore: this.credentialStore,
			onStatusUpdated: status => {
				this.cachedOfficialStatus = status;
			},
			onUsageUpdated: (usedBytes, quotaBytes) => {
				if (this.cachedOfficialStatus) {
					this.cachedOfficialStatus = {
						...this.cachedOfficialStatus,
						usedBytes,
						...(quotaBytes !== undefined ? { quotaBytes } : {}),
					};
				}
			},
		}));
		this.now = deps.now ?? (() => Date.now());
		this.debounceMs = deps.debounceMs ?? DEFAULT_DEBOUNCE_MS;
		this.maxWaitMs = deps.maxWaitMs ?? Math.max(this.debounceMs, DEFAULT_MAX_WAIT_MS);
		this.retentionPolicyTtlMs = deps.retentionPolicyTtlMs ?? RETENTION_POLICY_CACHE_TTL_MS;
		this.onRetentionPolicySynced = deps.onRetentionPolicySynced;
	}

	public getCloudS3Settings(): CloudS3SnapshotSettings {
		const raw = this.getSnapshotSettings()?.cloudS3;
		return {
			...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
			...(raw ?? {}),
		};
	}

	public getCachedOfficialStatus(): OfficialCloudAccountStatusDto | null {
		return this.cachedOfficialStatus;
	}

	public clearOfficialStatusCache(): void {
		this.cachedOfficialStatus = null;
	}

	public getOfficialClient(): OfficialCloudStorageAdapter {
		const settings = this.getCloudS3Settings();
		const apiBaseUrl = normalizeOfficialApiBaseUrl(settings.officialApiBaseUrl);
		const prefixCheck = normalizeOfficialVaultPrefix(settings.prefix);
		const prefix = prefixCheck.ok ? prefixCheck.prefix : '';
		const officialCreds = this.credentialStore.getOfficialCloudCredentials();
		return this.createOfficialAdapter({
			mode: 'official',
			apiBaseUrl,
			endpoint: apiBaseUrl,
			bucket: officialCreds.uid ? `official:${officialCreds.uid}` : 'official-cloud',
			prefix,
			uid: officialCreds.uid,
			email: officialCreds.email,
			deviceId: officialCreds.deviceId,
		});
	}

	private resolveAdapter(
		availability: Extract<CloudSnapshotAvailability, { ok: true }>
	): CloudStorageAdapter {
		if (availability.mode === 'official') {
			return this.createOfficialAdapter(availability.config);
		}
		return this.createAdapter(availability.config);
	}

	public getAvailability(
		overrideSettings?: Partial<CloudS3SnapshotSettings>,
		overrideCreds?: Partial<CloudS3Credentials>
	): CloudSnapshotAvailability {
		const settings: CloudS3SnapshotSettings = {
			...this.getCloudS3Settings(),
			...(overrideSettings ?? {}),
		};
		if (settings.mode === 'official') {
			settings.encryptEnabled = true;
		}
		const storedCreds = this.credentialStore.getCloudS3Credentials();
		const creds: CloudS3Credentials = {
			accessKeyId: overrideCreds?.accessKeyId ?? storedCreds.accessKeyId,
			secretAccessKey: overrideCreds?.secretAccessKey ?? storedCreds.secretAccessKey,
			encryptionPassphrase: overrideCreds?.encryptionPassphrase ?? storedCreds.encryptionPassphrase,
		};

		if (settings.mode === 'official') {
			const prefixResult = normalizeOfficialVaultPrefix(settings.prefix);
			if (!prefixResult.ok) {
				return { ok: false, reason: prefixResult.reason };
			}
			const officialCreds = this.credentialStore.getOfficialCloudCredentials();
			if (!officialCreds.accessToken || !officialCreds.refreshToken) {
				return { ok: false, reason: 'Koinu Cloud account is not signed in' };
			}
			if (settings.encryptEnabled && creds.encryptionPassphrase.length === 0) {
				return { ok: false, reason: 'Encryption passphrase is required when encryption is enabled' };
			}
			const apiBaseUrl = normalizeOfficialApiBaseUrl(settings.officialApiBaseUrl);
			const config: CloudOfficialResolvedConfig = {
				mode: 'official',
				apiBaseUrl,
				endpoint: apiBaseUrl,
				bucket: officialCreds.uid ? `official:${officialCreds.uid}` : 'official-cloud',
				prefix: prefixResult.prefix,
				uid: officialCreds.uid,
				email: officialCreds.email,
				deviceId: officialCreds.deviceId,
			};
			return {
				ok: true,
				mode: 'official',
				config,
				settings,
				passphrase: settings.encryptEnabled ? creds.encryptionPassphrase : '',
			};
		}

		const config = resolveCloudS3Config(settings, creds);
		if (!config) {
			return { ok: false, reason: 'Cloud S3 endpoint, bucket, region, or credentials are not configured' };
		}
		if (settings.encryptEnabled && creds.encryptionPassphrase.length === 0) {
			return { ok: false, reason: 'Encryption passphrase is required when encryption is enabled' };
		}
		return {
			ok: true,
			mode: 'custom-s3',
			config,
			settings,
			passphrase: settings.encryptEnabled ? creds.encryptionPassphrase : '',
		};
	}

	private getCachedContent(objectKey: string): string | undefined {
		const hit = this.contentCache.get(objectKey);
		if (hit === undefined) return undefined;
		this.contentCache.delete(objectKey);
		this.contentCache.set(objectKey, hit);
		return hit;
	}

	private setCachedContent(objectKey: string, text: string): void {
		if (this.contentCache.has(objectKey)) {
			this.contentCache.delete(objectKey);
		} else if (this.contentCache.size >= CONTENT_CACHE_MAX_SIZE) {
			const oldest = this.contentCache.keys().next().value;
			if (oldest !== undefined) {
				this.contentCache.delete(oldest);
			}
		}
		this.contentCache.set(objectKey, text);
	}

	private registerKeyEntry(key: number, entry: KeyCacheEntry): void {
		if (this.keyToEntry.has(key)) {
			this.keyToEntry.delete(key);
		} else if (this.keyToEntry.size >= KEY_CACHE_MAX_SIZE) {
			const oldest = this.keyToEntry.keys().next().value;
			if (oldest !== undefined) {
				this.keyToEntry.delete(oldest);
			}
		}
		this.keyToEntry.set(key, entry);
	}

	private async buildCanaryCacheKey(
		config: CloudResolvedStorageConfig,
		encryptEnabled: boolean,
		passphrase: string
	): Promise<string> {
		const passHash = passphrase ? await sha256Hex(passphrase) : '';
		return `${config.endpoint}|${config.bucket}|${config.prefix}|${encryptEnabled ? '1' : '0'}|${passHash}`;
	}

	private buildPolicyFromSettings(settings: CloudS3SnapshotSettings, updatedAt?: number): CloudRetentionPolicy {
		return {
			maxSnapshotsPerChapter: Math.max(0, Math.min(5000, Math.floor(settings.maxSnapshotsPerChapter))),
			retentionDays: Math.max(0, Math.min(3650, Math.floor(settings.retentionDays))),
			maxBackups: Math.max(0, Math.min(500, Math.floor(settings.maxBackups))),
			updatedAt: updatedAt ?? settings.retentionPolicyUpdatedAt ?? this.now(),
		};
	}

	private async notifyRetentionPolicySynced(policy: CloudRetentionPolicy): Promise<void> {
		if (!this.onRetentionPolicySynced) return;
		const local = this.getCloudS3Settings();
		const localUpdatedAt = local.retentionPolicyUpdatedAt ?? 0;
		const sameValues =
			local.maxSnapshotsPerChapter === policy.maxSnapshotsPerChapter &&
			local.retentionDays === policy.retentionDays &&
			local.maxBackups === policy.maxBackups;
		if (localUpdatedAt >= policy.updatedAt && sameValues) {
			return;
		}
		if (localUpdatedAt > policy.updatedAt) {
			return;
		}
		try {
			await this.onRetentionPolicySynced(policy);
		} catch (err) {
			Logger.warn('[CloudSnapshotService] Failed to apply synced retention policy:', err);
		}
	}

	private async ensureVaultCanary(
		adapter: CloudStorageAdapter,
		config: CloudResolvedStorageConfig,
		encryptEnabled: boolean,
		passphrase: string,
		createIfMissing: boolean,
		options?: { forceRefresh?: boolean }
	): Promise<CanaryCacheEntry> {
		const cacheKey = await this.buildCanaryCacheKey(config, encryptEnabled, passphrase);
		const cached = this.canaryCache.get(cacheKey);
		if (cached && !options?.forceRefresh) {
			return cached;
		}

		const remote = await adapter.getObject(CLOUD_VAULT_CANARY_KEY);
		if (!remote) {
			if (!createIfMissing) {
				return { fetchedAt: this.now() };
			}
			const created = await createVaultCanary({
				encrypt: encryptEnabled,
				passphrase: encryptEnabled ? passphrase : undefined,
			});
			const initialPolicy = this.buildPolicyFromSettings(this.getCloudS3Settings());
			const nextCanary: CloudVaultCanary = {
				...created.canary,
				retentionPolicy: initialPolicy,
			};
			await adapter.putObject(CLOUD_VAULT_CANARY_KEY, JSON.stringify(nextCanary), 'application/json');
			const entry: CanaryCacheEntry = {
				...(created.saltBytes ? { saltBytes: created.saltBytes } : {}),
				canary: nextCanary,
				retentionPolicy: initialPolicy,
				fetchedAt: this.now(),
			};
			this.canaryCache.set(cacheKey, entry);
			return entry;
		}

		const rawText = new TextDecoder('utf-8', { fatal: false }).decode(remote.data);
		const canary = parseVaultCanaryJson(rawText);
		if (!canary) {
			throw new Error('Cloud vault canary metadata (meta/vault.json) is malformed');
		}
		if (canary.encrypted !== encryptEnabled) {
			throw new Error(
				canary.encrypted
					? 'Cloud vault is encrypted; please enable encryption and provide the matching passphrase'
					: 'Cloud vault is unencrypted; please disable encryption to match existing snapshots'
			);
		}

		const verified = await verifyVaultCanary(canary, encryptEnabled ? passphrase : undefined);
		if (!verified.ok) {
			throw new Error(`Cloud vault passphrase verification failed: ${verified.errorCode}`);
		}

		const entry: CanaryCacheEntry = {
			...(verified.saltBytes ? { saltBytes: verified.saltBytes } : {}),
			canary,
			...(canary.retentionPolicy ? { retentionPolicy: canary.retentionPolicy } : {}),
			fetchedAt: this.now(),
		};
		this.canaryCache.set(cacheKey, entry);
		if (canary.retentionPolicy) {
			void this.notifyRetentionPolicySynced(canary.retentionPolicy);
		}
		return entry;
	}

	/**
	 * 刷新云端 meta/vault.json 中存储的桶级保留策略（带 TTL 缓存）。
	 */
	public async refreshVaultRetentionPolicy(options?: { force?: boolean }): Promise<CloudRetentionPolicy | null> {
		if (this.isDestroyed) return null;
		const availability = this.getAvailability();
		if (!availability.ok) return null;

		const { config, settings, passphrase } = availability;
		const cacheKey = await this.buildCanaryCacheKey(config, settings.encryptEnabled, passphrase);
		const cached = this.canaryCache.get(cacheKey);
		if (!options?.force && cached && this.now() - cached.fetchedAt < this.retentionPolicyTtlMs) {
			return cached.retentionPolicy ?? null;
		}

		const adapter = this.resolveAdapter(availability);
		const refreshed = await this.ensureVaultCanary(
			adapter,
			config,
			settings.encryptEnabled,
			passphrase,
			false,
			{ forceRefresh: true }
		);
		if (refreshed.retentionPolicy) {
			await this.notifyRetentionPolicySynced(refreshed.retentionPolicy);
			return refreshed.retentionPolicy;
		}
		return null;
	}

	/**
	 * 获取清理旧版本时应遵循的有效保留策略：优先云端桶级策略，缺失或离线时回退本地设置。
	 */
	public async getEffectiveRetentionPolicy(options?: { forceRefresh?: boolean }): Promise<{
		maxSnapshotsPerChapter: number;
		retentionDays: number;
		maxBackups: number;
		source: 'cloud' | 'local';
	}> {
		try {
			const remotePolicy = await this.refreshVaultRetentionPolicy({ force: options?.forceRefresh });
			if (remotePolicy) {
				return {
					maxSnapshotsPerChapter: remotePolicy.maxSnapshotsPerChapter,
					retentionDays: remotePolicy.retentionDays,
					maxBackups: remotePolicy.maxBackups,
					source: 'cloud',
				};
			}
		} catch (err) {
			Logger.warn('[CloudSnapshotService] Failed to refresh cloud retention policy; falling back to local:', err);
		}
		const local = this.getCloudS3Settings();
		return {
			maxSnapshotsPerChapter: Math.max(0, Math.floor(local.maxSnapshotsPerChapter)),
			retentionDays: Math.max(0, Math.floor(local.retentionDays)),
			maxBackups: Math.max(0, Math.floor(local.maxBackups)),
			source: 'local',
		};
	}

	/**
	 * 将保留策略写入云端 meta/vault.json（严格 read-modify-write，保护原有 salt/canary）。
	 */
	public async saveVaultRetentionPolicy(
		policy: Omit<CloudRetentionPolicy, 'updatedAt'> & { updatedAt?: number }
	): Promise<CloudRetentionPolicy> {
		const ready = await this.ensureReadyForCloudOp(true);
		const remote = await ready.adapter.getObject(CLOUD_VAULT_CANARY_KEY);
		if (!remote) {
			throw new Error('Cloud vault canary metadata (meta/vault.json) is missing');
		}
		const rawText = new TextDecoder('utf-8', { fatal: false }).decode(remote.data);
		const existingCanary = parseVaultCanaryJson(rawText);
		if (!existingCanary) {
			throw new Error('Cloud vault canary metadata (meta/vault.json) is malformed');
		}
		if (existingCanary.encrypted !== ready.settings.encryptEnabled) {
			throw new Error('Cloud vault encryption mode mismatch');
		}
		const verified = await verifyVaultCanary(existingCanary, ready.settings.encryptEnabled ? ready.passphrase : undefined);
		if (!verified.ok) {
			throw new Error(`Cloud vault passphrase verification failed: ${verified.errorCode}`);
		}

		const nextPolicy: CloudRetentionPolicy = {
			maxSnapshotsPerChapter: Math.max(0, Math.min(5000, Math.floor(policy.maxSnapshotsPerChapter))),
			retentionDays: Math.max(0, Math.min(3650, Math.floor(policy.retentionDays))),
			maxBackups: Math.max(0, Math.min(500, Math.floor(policy.maxBackups))),
			updatedAt: Math.trunc(policy.updatedAt ?? this.now()),
		};
		const nextCanary: CloudVaultCanary = {
			...existingCanary,
			retentionPolicy: nextPolicy,
		};
		await ready.adapter.putObject(CLOUD_VAULT_CANARY_KEY, JSON.stringify(nextCanary), 'application/json');

		const cacheKey = await this.buildCanaryCacheKey(
			ready.config,
			ready.settings.encryptEnabled,
			ready.passphrase
		);
		this.canaryCache.set(cacheKey, {
			...(verified.saltBytes ? { saltBytes: verified.saltBytes } : {}),
			canary: nextCanary,
			retentionPolicy: nextPolicy,
			fetchedAt: this.now(),
		});
		return nextPolicy;
	}

	public async ensureReadyForCloudOp(createCanaryIfMissing: boolean): Promise<{
		adapter: CloudStorageAdapter;
		config: CloudResolvedStorageConfig;
		settings: CloudS3SnapshotSettings;
		passphrase: string;
		saltBytes?: Uint8Array;
	}> {
		if (this.isDestroyed) {
			throw new Error('CloudSnapshotService is destroyed or shutting down');
		}
		const availability = this.getAvailability();
		if (!availability.ok) {
			throw new Error(availability.reason);
		}
		const { config, settings, passphrase } = availability;
		const adapter = this.resolveAdapter(availability);
		const canary = await this.ensureVaultCanary(
			adapter,
			config,
			settings.encryptEnabled,
			passphrase,
			createCanaryIfMissing
		);
		return {
			adapter,
			config,
			settings,
			passphrase,
			...(canary.saltBytes ? { saltBytes: canary.saltBytes } : {}),
		};
	}

	public async testConnection(
		overrideSettings?: Partial<CloudS3SnapshotSettings>,
		overrideCreds?: Partial<CloudS3Credentials>
	): Promise<CloudConnectionResult> {
		const availability = this.getAvailability(overrideSettings, overrideCreds);
		if (!availability.ok) {
			return { ok: false, error: availability.reason };
		}

		const adapter = this.resolveAdapter(availability);
		const conn = await adapter.testConnection();
		if (!conn.ok) {
			return conn;
		}

		try {
			await this.ensureVaultCanary(
				adapter,
				availability.config,
				availability.settings.encryptEnabled,
				availability.passphrase,
				false
			);
			return { ok: true, status: 200 };
		} catch (err) {
			return {
				ok: false,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	}

	private getOrCreateChapterState(path: string): ChapterTrackingState {
		let state = this.chapterStates.get(path);
		if (!state) {
			state = {
				lastSnapshotTs: this.now(),
				lastSnapshotWordCount: 0,
				lastDigest: null,
				lastRef: null,
				dirty: false,
				modifySeq: 0,
				debounceTimer: null,
				pendingSinceTs: null,
			};
			this.chapterStates.set(path, state);
		}
		return state;
	}

	private pruneRecentCreates(): void {
		const nowMs = this.now();
		for (const [p, entry] of this.recentCreates) {
			if (nowMs - entry.createdAt > RECENT_CREATE_TTL_MS) {
				this.recentCreates.delete(p);
			}
		}
		while (this.recentCreates.size > RECENT_CREATE_MAX_SIZE) {
			const oldestKey = this.recentCreates.keys().next().value;
			if (oldestKey === undefined) break;
			this.recentCreates.delete(oldestKey);
		}
	}

	private clearDebounceTimer(state: ChapterTrackingState): void {
		if (state.debounceTimer !== null) {
			window.clearTimeout(state.debounceTimer);
			state.debounceTimer = null;
		}
	}

	private enqueueSave<T>(path: string, task: () => Promise<T>): Promise<T> {
		const previous = this.saveQueues.get(path) ?? Promise.resolve();
		const next = previous.catch(() => undefined).then(task);
		const tracked = next.finally(() => {
			this.pendingWrites.delete(tracked);
			if (this.saveQueues.get(path) === tracked) {
				this.saveQueues.delete(path);
			}
		});
		this.pendingWrites.add(tracked);
		this.saveQueues.set(path, tracked);
		return next;
	}

	private async writeSnapshotUnlocked(
		path: string,
		frozenContent: string,
		options?: {
			skipPrune?: boolean;
			skipRecentIndex?: boolean;
			onlyIfRemoteEmpty?: boolean;
			preserveDirty?: boolean;
		}
	): Promise<CloudS3SnapshotRef | null> {
		if (this.isDestroyed) {
			throw new Error('CloudSnapshotService is destroyed or shutting down');
		}
		const availability = this.getAvailability();
		if (!availability.ok) {
			throw new Error(availability.reason);
		}
		const { config, settings, passphrase } = availability;

		const normalized = normalizeTextContent(frozenContent);
		const digest = await sha256Hex(normalized);
		const state = this.getOrCreateChapterState(path);
		const seqBeforeSave = state.modifySeq;

		if (options?.onlyIfRemoteEmpty && state.lastDigest !== null) {
			return state.lastRef;
		}

		if (
			state.lastDigest === digest &&
			state.lastRef &&
			state.lastRef.bucket === config.bucket &&
			state.lastRef.prefix === config.prefix
		) {
			if (!options?.preserveDirty && state.modifySeq === seqBeforeSave) {
				state.dirty = false;
				state.pendingSinceTs = null;
			}
			return state.lastRef;
		}

		const adapter = this.resolveAdapter(availability);
		const pathHash = await sha256Hex(path);

		if (options?.onlyIfRemoteEmpty) {
			const existing = await adapter.listObjects(`snapshots/${pathHash}/`, { maxKeys: 1 });
			if (existing.objects.length > 0) {
				return null;
			}
		}

		const canary = await this.ensureVaultCanary(
			adapter,
			config,
			settings.encryptEnabled,
			passphrase,
			true
		);

		const ts = state.lastDigest !== null ? Math.max(this.now(), state.lastSnapshotTs + 1) : this.now();
		const deviceTag = sanitizeDeviceTag(this.getDeviceId());
		const objectKey = buildCloudSnapshotObjectKey(pathHash, ts, deviceTag, digest, normalized.length);

		const encoded = await encodeCloudPayload(normalized, {
			encrypt: settings.encryptEnabled,
			passphrase: settings.encryptEnabled ? passphrase : undefined,
			vaultSalt: canary.saltBytes,
			compress: true,
		});

		await adapter.putObject(objectKey, encoded, 'application/octet-stream');

		const snapshotKey = computeCloudSnapshotKey(objectKey);
		const ref: CloudS3SnapshotRef = {
			provider: 'cloud-s3',
			bucket: config.bucket,
			prefix: config.prefix,
			objectKey,
			path,
			ts,
			digest,
			snapshotKey,
		};

		this.registerKeyEntry(snapshotKey, {
			objectKey,
			path,
			ts,
			digest8: digest.slice(0, 8).toLowerCase(),
			size: normalized.length,
		});
		this.setCachedContent(objectKey, normalized);

		state.lastSnapshotTs = ts;
		state.lastSnapshotWordCount = this.countWords(normalized);
		state.lastDigest = digest;
		state.lastRef = ref;
		if (!options?.preserveDirty && state.modifySeq === seqBeforeSave) {
			state.dirty = false;
			state.pendingSinceTs = null;
		}

		if (!options?.skipRecentIndex) {
			this.scheduleRecentIndexUpdate({
				path,
				objectKey,
				ts,
				deviceTag,
				digest,
				charCount: normalized.length,
			});
		}

		if (!options?.skipPrune && (settings.maxSnapshotsPerChapter > 0 || settings.retentionDays > 0)) {
			try {
				await this.pruneChapterSnapshots(path);
			} catch (err) {
				Logger.warn(`[CloudSnapshotService] Prune failed for ${path}:`, err);
			}
		}

		return ref;
	}

	private async saveInitialSnapshotIfAbsent(
		path: string,
		initialContent: string,
		preserveDirty = false
	): Promise<CloudS3SnapshotRef | null> {
		if (this.isDestroyed) {
			return null;
		}
		return this.enqueueSave(path, async () => {
			if (this.isDestroyed) return null;
			const availability = this.getAvailability();
			if (!availability.ok) {
				return null;
			}
			return this.writeSnapshotUnlocked(path, initialContent, {
				skipPrune: true,
				onlyIfRemoteEmpty: true,
				preserveDirty,
			});
		});
	}

	public async saveSnapshot(
		path: string,
		frozenContent: string,
		options?: { skipPrune?: boolean; skipRecentIndex?: boolean }
	): Promise<CloudS3SnapshotRef> {
		if (this.isDestroyed) {
			throw new Error('CloudSnapshotService is destroyed or shutting down');
		}

		return this.enqueueSave(path, async () => {
			const ref = await this.writeSnapshotUnlocked(path, frozenContent, {
				skipPrune: options?.skipPrune,
				skipRecentIndex: options?.skipRecentIndex,
				onlyIfRemoteEmpty: false,
			});
			if (!ref) {
				throw new Error('Cloud snapshot save unexpectedly returned null');
			}
			return ref;
		});
	}

	private scheduleRecentIndexUpdate(entry: CloudRecentChapterEntry): void {
		if (this.isDestroyed) return;
		const prev = this.pendingRecentEntries.get(entry.path);
		if (!prev || entry.ts >= prev.ts) {
			this.pendingRecentEntries.set(entry.path, entry);
		}
		if (this.recentFlushPromise) {
			return;
		}

		const flushLoop = async (): Promise<void> => {
			while (!this.isDestroyed && this.pendingRecentEntries.size > 0) {
				const batch = Array.from(this.pendingRecentEntries.values());
				this.pendingRecentEntries.clear();
				try {
					await this.upsertRecentChaptersIndex(batch);
				} catch (err) {
					Logger.warn('[CloudSnapshotService] Failed to flush recent chapters index:', err);
				}
			}
		};

		const promise = flushLoop().finally(() => {
			if (this.recentFlushPromise === promise) {
				this.recentFlushPromise = null;
			}
		});
		this.recentFlushPromise = promise;
		this.pendingWrites.add(promise);
		void promise.finally(() => {
			this.pendingWrites.delete(promise);
		});
	}

	public async flushPendingRecentIndex(): Promise<void> {
		while (this.recentFlushPromise) {
			await this.recentFlushPromise;
		}
		await this.recentIndexQueue;
	}

	public async readRecentChaptersIndex(): Promise<CloudRecentChapterEntry[]> {
		if (this.isDestroyed) return [];
		await this.flushPendingRecentIndex();
		const ready = await this.ensureReadyForCloudOp(false);
		const remote = await ready.adapter.getObject(CLOUD_RECENT_INDEX_KEY);
		if (!remote) {
			this.cachedRecentEntries = new Map<string, CloudRecentChapterEntry>();
			return [];
		}
		const decoded = await decodeCloudText(remote.data, ready.settings.encryptEnabled ? ready.passphrase : undefined);
		const entries = parseRecentChaptersIndexJson(decoded);
		this.cachedRecentEntries = new Map(entries.map(item => [item.path, item]));
		return entries;
	}

	public async upsertRecentChaptersIndex(entries: readonly CloudRecentChapterEntry[]): Promise<void> {
		if (this.isDestroyed || entries.length === 0) return;

		const run = async (): Promise<void> => {
			if (this.isDestroyed) return;
			const ready = await this.ensureReadyForCloudOp(true);
			// 每次写入前重新拉取远端最新索引，避免多端并发时覆盖其他设备刚写入的章节
			let baseEntries = new Map<string, CloudRecentChapterEntry>();
			try {
				const remote = await ready.adapter.getObject(CLOUD_RECENT_INDEX_KEY);
				if (remote) {
					const decoded = await decodeCloudText(
						remote.data,
						ready.settings.encryptEnabled ? ready.passphrase : undefined
					);
					for (const item of parseRecentChaptersIndexJson(decoded)) {
						baseEntries.set(item.path, item);
					}
				}
			} catch (err) {
				// 仅在索引载荷损坏/解密格式异常时重建；网络/5xx/超时等瞬时故障必须抛出，禁止清空远端索引
				if (err instanceof CloudCryptoError || err instanceof SyntaxError) {
					baseEntries = new Map<string, CloudRecentChapterEntry>();
				} else {
					throw err;
				}
			}

			for (const item of entries) {
				const prev = baseEntries.get(item.path);
				if (!prev || item.ts >= prev.ts) {
					baseEntries.set(item.path, item);
				}
			}

			const sorted = Array.from(baseEntries.values())
				.sort((a, b) => b.ts - a.ts)
				.slice(0, RECENT_INDEX_MAX_ENTRIES);

			const payload: CloudRecentChaptersIndex = {
				version: 1,
				updatedAt: this.now(),
				entries: sorted,
			};

			const encoded = await encodeCloudPayload(JSON.stringify(payload), {
				encrypt: ready.settings.encryptEnabled,
				passphrase: ready.settings.encryptEnabled ? ready.passphrase : undefined,
				vaultSalt: ready.saltBytes,
				compress: true,
			});

			await ready.adapter.putObject(CLOUD_RECENT_INDEX_KEY, encoded, 'application/octet-stream');
			this.cachedRecentEntries = new Map(sorted.map(item => [item.path, item]));
		};

		const chained = this.recentIndexQueue.then(run, run);
		this.recentIndexQueue = chained.catch(() => undefined);
		this.pendingWrites.add(chained);
		try {
			await chained;
		} finally {
			this.pendingWrites.delete(chained);
		}
	}

	public async hasAnyRemoteSnapshots(): Promise<boolean> {
		if (this.isDestroyed) return false;
		const availability = this.getAvailability();
		if (!availability.ok) return false;
		const adapter = this.resolveAdapter(availability);
		const result = await adapter.listObjects('snapshots/', { maxKeys: 1 });
		return result.objects.length > 0;
	}

	public async readSnapshotByObjectKey(objectKey: string, expectedDigest?: string): Promise<string> {
		if (this.isDestroyed) {
			throw new Error('CloudSnapshotService is destroyed or shutting down');
		}
		const availability = this.getAvailability();
		if (!availability.ok) {
			throw new Error(availability.reason);
		}
		const adapter = this.resolveAdapter(availability);
		const text = await this.fetchAndDecodeObject(
			adapter,
			availability.config,
			availability.settings.encryptEnabled,
			availability.passphrase,
			objectKey
		);
		if (expectedDigest) {
			const digest = await sha256Hex(normalizeTextContent(text));
			if (digest.toLowerCase() !== expectedDigest.toLowerCase()) {
				this.contentCache.delete(objectKey);
				throw new Error(`Cloud snapshot content digest mismatch (expected ${expectedDigest}, got ${digest})`);
			}
		}
		return text;
	}

	public async markChapterSyncedFromCloud(path: string, content: string): Promise<void> {
		const normalized = normalizeTextContent(content);
		const digest = await sha256Hex(normalized);
		const state = this.getOrCreateChapterState(path);
		this.clearDebounceTimer(state);
		state.lastDigest = digest;
		state.lastSnapshotTs = this.now();
		state.lastSnapshotWordCount = this.countWords(normalized);
		state.dirty = false;
		state.pendingSinceTs = null;
		this.suppressedUntilByPath.set(path, this.now() + RELAY_ECHO_SUPPRESS_MS);
	}

	public async backupAllChaptersInitial(options: {
		getEligibleFiles: () => TFile[];
		signal?: { cancelled: boolean };
		onProgress?: (progress: CloudBulkInitProgress) => void;
		concurrency?: number;
		delayMs?: number;
		rateLimitRetryDelayMs?: number;
	}): Promise<CloudBulkInitResult> {
		if (this.isDestroyed) {
			throw new Error('CloudSnapshotService is destroyed or shutting down');
		}
		const availability = this.getAvailability();
		if (!availability.ok) {
			throw new Error(availability.reason);
		}
		const ready = await this.ensureReadyForCloudOp(true);
		const files = [...options.getEligibleFiles()].sort(
			(a, b) => (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0)
		);
		const total = files.length;
		const concurrency = Math.max(1, Math.min(5, Math.floor(options.concurrency ?? 3)));
		const delayMs = options.delayMs ?? 0;
		const retryDelayMs = options.rateLimitRetryDelayMs ?? 1500;

		const remoteLatestByPathHash = new Map<
			string,
			{ digest8: string; ts: number; objectKey: string; charCount: number; deviceTag: string }
		>();
		const existingObjects = await ready.adapter.listAllObjects('snapshots/');
		for (const obj of existingObjects) {
			const parsed = parseCloudSnapshotObjectKey(obj.key);
			if (!parsed) continue;
			const prev = remoteLatestByPathHash.get(parsed.pathHash);
			if (!prev || parsed.ts >= prev.ts) {
				remoteLatestByPathHash.set(parsed.pathHash, {
					digest8: parsed.digest8,
					ts: parsed.ts,
					objectKey: obj.key,
					charCount: parsed.charCount,
					deviceTag: parsed.deviceTag,
				});
			}
		}

		let nextIndex = 0;
		let uploaded = 0;
		let skipped = 0;
		let failed = 0;
		let cancelled = false;
		let fatalAbort = false;
		const errors: Array<{ path: string; error: string }> = [];
		const recentCandidates: CloudRecentChapterEntry[] = [];

		const emitProgress = (currentPath: string) => {
			options.onProgress?.({
				total,
				processed: uploaded + skipped + failed,
				uploaded,
				skipped,
				failed,
				currentPath,
			});
		};

		const runWorker = async (): Promise<void> => {
			while (true) {
				if (options.signal?.cancelled || this.isDestroyed) {
					cancelled = true;
					return;
				}
				if (fatalAbort) {
					return;
				}
				const index = nextIndex++;
				if (index >= total) {
					return;
				}

				const file = files[index];
				let didUpload = false;
				try {
					const content = await this.app.vault.read(file);
					const normalized = normalizeTextContent(content);
					const pathHash = await sha256Hex(file.path);
					const digest = await sha256Hex(normalized);
					const digest8 = digest.slice(0, 8).toLowerCase();
					const remoteLatest = remoteLatestByPathHash.get(pathHash);

					if (remoteLatest && remoteLatest.digest8 === digest8) {
						skipped += 1;
						recentCandidates.push({
							path: file.path,
							objectKey: remoteLatest.objectKey,
							ts: remoteLatest.ts,
							deviceTag: remoteLatest.deviceTag,
							digest,
							charCount: normalized.length,
						});
						emitProgress(file.path);
						continue;
					}

					let attempt = 0;
					let ref: CloudS3SnapshotRef | null = null;
					while (attempt < 3) {
						attempt += 1;
						try {
							ref = await this.saveSnapshot(file.path, content, {
								skipPrune: true,
								skipRecentIndex: true,
							});
							break;
						} catch (err) {
							if (err instanceof OfficialCloudError && err.status === 429 && attempt < 3) {
								await sleepMs(retryDelayMs * attempt);
								continue;
							}
							throw err;
						}
					}

					if (ref) {
						didUpload = true;
						uploaded += 1;
						recentCandidates.push({
							path: file.path,
							objectKey: ref.objectKey,
							ts: ref.ts,
							deviceTag: sanitizeDeviceTag(this.getDeviceId()),
							digest: ref.digest,
							charCount: normalized.length,
						});
					}
				} catch (err) {
					failed += 1;
					const msg = err instanceof Error ? err.message : String(err);
					errors.push({ path: file.path, error: msg });
					if (
						err instanceof OfficialCloudError &&
						(err.status === 401 ||
							err.status === 402 ||
							err.status === 403 ||
							(err.status === 413 && err.code === 'QUOTA_EXCEEDED'))
					) {
						fatalAbort = true;
					}
				}

				emitProgress(file.path);

				if (didUpload && delayMs > 0 && !fatalAbort && !options.signal?.cancelled && !this.isDestroyed) {
					await sleepMs(delayMs);
				}
			}
		};

		const workerCount = Math.min(concurrency, total);
		const workers: Array<Promise<void>> = [];
		for (let w = 0; w < workerCount; w++) {
			workers.push(runWorker());
		}
		await Promise.all(workers);

		if (recentCandidates.length > 0 && !this.isDestroyed) {
			recentCandidates.sort((a, b) => b.ts - a.ts);
			try {
				await this.upsertRecentChaptersIndex(recentCandidates.slice(0, RECENT_INDEX_MAX_ENTRIES));
			} catch (err) {
				Logger.warn('[CloudSnapshotService] Failed to flush recent index after bulk backup:', err);
			}
		}

		return { total, uploaded, skipped, failed, cancelled, errors };
	}

	public async listSnapshotsForPath(path: string, limit = 200): Promise<NativeSnapshotMeta[]> {
		if (this.isDestroyed) {
			return [];
		}
		const availability = this.getAvailability();
		if (!availability.ok) {
			return [];
		}

		const adapter = this.resolveAdapter(availability);
		const pathHash = await sha256Hex(path);
		const objects = await adapter.listAllObjects(`snapshots/${pathHash}/`);

		const metas: NativeSnapshotMeta[] = [];
		for (const obj of objects) {
			const parsed = parseCloudSnapshotObjectKey(obj.key);
			if (!parsed) continue;
			const key = computeCloudSnapshotKey(obj.key);
			this.registerKeyEntry(key, {
				objectKey: obj.key,
				path,
				ts: parsed.ts,
				digest8: parsed.digest8,
				size: parsed.charCount,
			});
			metas.push({
				key,
				path,
				ts: parsed.ts,
				size: parsed.charCount,
			});
		}

		metas.sort((a, b) => b.ts - a.ts);
		return limit > 0 ? metas.slice(0, limit) : metas;
	}

	private async fetchAndDecodeObject(
		adapter: CloudStorageAdapter,
		config: CloudResolvedStorageConfig,
		encryptEnabled: boolean,
		passphrase: string,
		objectKey: string
	): Promise<string> {
		const cached = this.getCachedContent(objectKey);
		if (cached !== undefined) {
			return cached;
		}

		await this.ensureVaultCanary(adapter, config, encryptEnabled, passphrase, false);
		const remote = await adapter.getObject(objectKey);
		if (!remote) {
			throw new Error(`Cloud snapshot object not found: ${objectKey}`);
		}
		const decoded = await decodeCloudText(remote.data, encryptEnabled ? passphrase : undefined);
		this.setCachedContent(objectKey, decoded);
		return decoded;
	}

	public async readSnapshot(ref: CloudS3SnapshotRef): Promise<string> {
		if (this.isDestroyed) {
			throw new Error('CloudSnapshotService is destroyed or shutting down');
		}
		if (typeof ref.ts !== 'number' || !Number.isFinite(ref.ts) || ref.ts <= 0) {
			throw new Error(`Invalid cloud-s3 snapshot timestamp: ${ref.ts}`);
		}
		if (!/^[0-9a-f]{64}$/i.test(ref.digest)) {
			throw new Error(`Invalid cloud-s3 snapshot digest format: ${ref.digest}`);
		}

		const availability = this.getAvailability();
		if (!availability.ok) {
			throw new Error(availability.reason);
		}
		const { config, settings, passphrase } = availability;
		if (config.bucket !== ref.bucket || config.prefix !== ref.prefix) {
			throw new Error(
				`Foreign cloud-s3 snapshot bucket/prefix mismatch (ref: ${ref.bucket}/${ref.prefix}, current: ${config.bucket}/${config.prefix})`
			);
		}

		const adapter = this.resolveAdapter(availability);
		const text = await this.fetchAndDecodeObject(
			adapter,
			config,
			settings.encryptEnabled,
			passphrase,
			ref.objectKey
		);
		const digest = await sha256Hex(normalizeTextContent(text));
		if (digest.toLowerCase() !== ref.digest.toLowerCase()) {
			this.contentCache.delete(ref.objectKey);
			throw new Error(`Cloud snapshot content digest mismatch (expected ${ref.digest}, got ${digest})`);
		}

		return text;
	}

	public async readSnapshotByKey(key: number, expectedPath: string, expectedTs?: number): Promise<string> {
		if (this.isDestroyed) {
			throw new Error('CloudSnapshotService is destroyed or shutting down');
		}
		const availability = this.getAvailability();
		if (!availability.ok) {
			throw new Error(availability.reason);
		}

		let entry = this.keyToEntry.get(key);
		if (!entry) {
			await this.listSnapshotsForPath(expectedPath, 0);
			entry = this.keyToEntry.get(key);
		}
		if (!entry) {
			throw new Error(`Cloud snapshot key ${key} not found for ${expectedPath}`);
		}
		if (entry.path !== expectedPath) {
			throw new Error(`Cloud snapshot path mismatch (expected ${expectedPath}, found ${entry.path})`);
		}
		if (expectedTs !== undefined && entry.ts !== expectedTs) {
			throw new Error(`Cloud snapshot timestamp mismatch (expected ${expectedTs}, found ${entry.ts})`);
		}

		const adapter = this.resolveAdapter(availability);
		return this.fetchAndDecodeObject(
			adapter,
			availability.config,
			availability.settings.encryptEnabled,
			availability.passphrase,
			entry.objectKey
		);
	}

	public async resolveSnapshotByTimeAndDigest(
		path: string,
		targetTs: number,
		targetDigest: string,
		preloadedList?: readonly NativeSnapshotMeta[]
	): Promise<{ meta: NativeSnapshotMeta; text: string; exactMatch: boolean } | null> {
		if (this.isDestroyed) return null;
		const availability = this.getAvailability();
		if (!availability.ok) return null;

		const list = preloadedList && preloadedList.length > 0
			? [...preloadedList]
			: await this.listSnapshotsForPath(path, 200);
		if (list.length === 0) return null;

		const normalizedTargetDigest = targetDigest.toLowerCase();
		const targetDigest8 = normalizedTargetDigest.slice(0, 8);

		const windowCandidates = list
			.filter(item => item.path === path && Math.abs(item.ts - targetTs) <= TIME_MATCH_WINDOW_MS)
			.sort((a, b) => Math.abs(a.ts - targetTs) - Math.abs(b.ts - targetTs));

		// 优先检查文件名 digest8 命中的候选
		const digestCandidates = list
			.filter(item => {
				if (item.path !== path) return false;
				const entry = this.keyToEntry.get(item.key);
				return entry?.digest8 === targetDigest8;
			})
			.sort((a, b) => Math.abs(a.ts - targetTs) - Math.abs(b.ts - targetTs));

		const checkedKeys = new Set<number>();
		for (const candidate of [...digestCandidates, ...windowCandidates]) {
			if (checkedKeys.has(candidate.key)) continue;
			checkedKeys.add(candidate.key);
			try {
				const text = await this.readSnapshotByKey(candidate.key, path);
				const computed = await sha256Hex(normalizeTextContent(text));
				if (computed.toLowerCase() === normalizedTargetDigest) {
					return { meta: candidate, text, exactMatch: true };
				}
			} catch {
				// 读取失败时继续尝试下一候选
			}
		}

		const closest = windowCandidates[0];
		if (!closest) return null;
		try {
			const text = await this.readSnapshotByKey(closest.key, path);
			return { meta: closest, text, exactMatch: false };
		} catch {
			return null;
		}
	}

	public async pruneChapterSnapshots(path: string): Promise<number> {
		const availability = this.getAvailability();
		if (!availability.ok) {
			return 0;
		}
		const policy = await this.getEffectiveRetentionPolicy();
		const maxCount = Math.max(0, Math.floor(policy.maxSnapshotsPerChapter));
		const retentionDays = Math.max(0, Math.floor(policy.retentionDays));
		if (maxCount === 0 && retentionDays === 0) {
			return 0;
		}

		const adapter = this.resolveAdapter(availability);
		const pathHash = await sha256Hex(path);
		const objects = await adapter.listAllObjects(`snapshots/${pathHash}/`);

		const parsed = objects
			.map(obj => {
				const info = parseCloudSnapshotObjectKey(obj.key);
				return info ? { objectKey: obj.key, ts: info.ts } : null;
			})
			.filter((item): item is { objectKey: string; ts: number } => item !== null)
			.sort((a, b) => b.ts - a.ts);

		if (parsed.length <= 1) {
			return 0;
		}

		const cutoffTs = retentionDays > 0 ? this.now() - retentionDays * 86_400_000 : 0;
		const toDelete: string[] = [];

		// 始终保留最新 1 份（index === 0）
		for (let i = 1; i < parsed.length; i++) {
			const item = parsed[i];
			const exceedsCount = maxCount > 0 && i >= maxCount;
			const exceedsAge = retentionDays > 0 && item.ts < cutoffTs;
			if (exceedsCount || exceedsAge) {
				toDelete.push(item.objectKey);
			}
		}

		if (toDelete.length === 0) {
			return 0;
		}

		await adapter.deleteObjects(toDelete);
		for (const objectKey of toDelete) {
			this.contentCache.delete(objectKey);
			this.keyToEntry.delete(computeCloudSnapshotKey(objectKey));
		}
		return toDelete.length;
	}

	private isAutoActiveForFile(file: TFile | null): file is TFile {
		if (this.isDestroyed || !file) return false;
		if (this.getSnapshotSettings()?.provider !== 'cloud-s3') return false;
		if (!this.isTrackedChapterFile(file)) return false;
		return this.getAvailability().ok;
	}

	public notifyFileOpened(file: TFile, content: string): void {
		if (this.isDestroyed || !file || !this.isTrackedChapterFile(file)) return;
		const normalized = normalizeTextContent(content);
		const state = this.getOrCreateChapterState(file.path);
		if (state.lastDigest === null) {
			state.lastSnapshotWordCount = this.countWords(normalized);
			state.lastSnapshotTs = this.now();
		}
	}

	public notifyFileCreated(file: TFile, content: string): void {
		if (this.isDestroyed || !file || file.extension !== 'md') return;
		if ((this.suppressedUntilByPath.get(file.path) ?? 0) > this.now()) return;
		if (this.getSnapshotSettings()?.provider !== 'cloud-s3') return;
		if (!this.getAvailability().ok) return;

		this.pruneRecentCreates();
		const initialContent = normalizeTextContent(content);
		if (UNTITLED_BASENAME_REGEX.test(file.basename.trim())) {
			this.recentCreates.set(file.path, {
				createdAt: this.now(),
				initialContent,
				pendingInitialUpload: true,
			});
			return;
		}
		if (!this.isTrackedChapterFile(file)) return;

		this.recentCreates.set(file.path, {
			createdAt: this.now(),
			initialContent,
			pendingInitialUpload: false,
		});
		void this.saveInitialSnapshotIfAbsent(file.path, initialContent, false).catch(err => {
			Logger.warn(`[CloudSnapshotService] Initial snapshot failed for ${file.path}:`, err);
		});
	}

	public notifyFileRenamed(file: TFile, oldPath: string): void {
		if (this.isDestroyed || !file || file.extension !== 'md') return;
		const oldState = this.chapterStates.get(oldPath);
		let wasDirty = false;
		if (oldState) {
			this.clearDebounceTimer(oldState);
			this.chapterStates.delete(oldPath);
			wasDirty = oldState.dirty;
		}

		const recent = this.recentCreates.get(oldPath);
		if (!recent) return;
		this.recentCreates.delete(oldPath);

		if (this.now() - recent.createdAt > RECENT_CREATE_TTL_MS) return;
		if (this.getSnapshotSettings()?.provider !== 'cloud-s3') return;
		if (!this.getAvailability().ok) return;

		if (UNTITLED_BASENAME_REGEX.test(file.basename.trim())) {
			this.recentCreates.set(file.path, recent);
			return;
		}
		if (!this.isTrackedChapterFile(file)) return;

		this.recentCreates.set(file.path, {
			...recent,
			pendingInitialUpload: false,
		});
		if (wasDirty) {
			const newState = this.getOrCreateChapterState(file.path);
			newState.dirty = true;
			newState.modifySeq += 1;
		}
		void this.saveInitialSnapshotIfAbsent(file.path, recent.initialContent, wasDirty).catch(err => {
			Logger.warn(`[CloudSnapshotService] Initial snapshot after rename failed for ${file.path}:`, err);
		});
	}

	public notifyFileModified(file: TFile, content: string): void {
		if (!this.isAutoActiveForFile(file)) return;
		if ((this.suppressedUntilByPath.get(file.path) ?? 0) > this.now()) return;
		const settings = this.getCloudS3Settings();
		const state = this.getOrCreateChapterState(file.path);
		const recent = this.recentCreates.get(file.path);
		if (recent?.pendingInitialUpload) {
			recent.pendingInitialUpload = false;
			void this.saveInitialSnapshotIfAbsent(file.path, recent.initialContent, true).catch(err => {
				Logger.warn(`[CloudSnapshotService] Initial snapshot before first edit failed for ${file.path}:`, err);
			});
		}
		state.modifySeq += 1;
		state.dirty = true;

		const intervalMs = settings.autoSnapshotIntervalMinutes > 0
			? settings.autoSnapshotIntervalMinutes * 60_000
			: 0;
		const wordDelta = settings.autoSnapshotWordDelta > 0
			? settings.autoSnapshotWordDelta
			: 0;
		if (intervalMs === 0 && wordDelta === 0) {
			return;
		}

		const nowMs = this.now();
		const currentWords = this.countWords(normalizeTextContent(content));
		const timeReached = intervalMs > 0 && nowMs - state.lastSnapshotTs >= intervalMs;
		const wordReached = wordDelta > 0 && Math.abs(currentWords - state.lastSnapshotWordCount) >= wordDelta;

		if (!timeReached && !wordReached) {
			return;
		}

		if (state.pendingSinceTs === null) {
			state.pendingSinceTs = nowMs;
		}
		const waited = nowMs - state.pendingSinceTs;
		const filePath = file.path;

		if (waited >= this.maxWaitMs) {
			this.clearDebounceTimer(state);
			state.pendingSinceTs = null;
			void this.readAndSaveFile(filePath).catch(err => {
				Logger.warn(`[CloudSnapshotService] Max-wait auto snapshot failed for ${filePath}:`, err);
			});
			return;
		}

		this.clearDebounceTimer(state);
		const delay = Math.max(0, Math.min(this.debounceMs, this.maxWaitMs - waited));
		state.debounceTimer = window.setTimeout(() => {
			state.debounceTimer = null;
			state.pendingSinceTs = null;
			if (this.isDestroyed) return;
			void this.readAndSaveFile(filePath).catch(err => {
				Logger.warn(`[CloudSnapshotService] Auto snapshot failed for ${filePath}:`, err);
			});
		}, delay);
	}

	public notifyChapterSwitch(previousFile: TFile | null): void {
		if (!this.isAutoActiveForFile(previousFile)) return;
		const settings = this.getCloudS3Settings();
		if (!settings.snapshotOnChapterSwitch) return;
		const state = this.chapterStates.get(previousFile.path);
		if (!state || !state.dirty) return;

		this.clearDebounceTimer(state);
		state.pendingSinceTs = null;
		const filePath = previousFile.path;
		void this.readAndSaveFile(filePath).catch(err => {
			Logger.warn(`[CloudSnapshotService] Chapter-switch snapshot failed for ${filePath}:`, err);
		});
	}

	private async readAndSaveFile(filePath: string): Promise<CloudS3SnapshotRef | null> {
		if (this.isDestroyed) return null;
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) {
			return null;
		}
		const content = await this.app.vault.read(file);
		return this.saveSnapshot(filePath, content);
	}

	public async captureSnapshotNow(
		file: TFile
	): Promise<{ saved: boolean; skippedUnchanged: boolean; ref?: CloudS3SnapshotRef }> {
		const content = await this.app.vault.read(file);
		const normalized = normalizeTextContent(content);
		const digest = await sha256Hex(normalized);
		const state = this.getOrCreateChapterState(file.path);
		const availability = this.getAvailability();
		if (!availability.ok) {
			throw new Error(availability.reason);
		}
		if (
			state.lastDigest === digest &&
			state.lastRef &&
			state.lastRef.bucket === availability.config.bucket &&
			state.lastRef.prefix === availability.config.prefix
		) {
			return { saved: false, skippedUnchanged: true, ref: state.lastRef };
		}
		const ref = await this.saveSnapshot(file.path, content);
		return { saved: true, skippedUnchanged: false, ref };
	}

	public clearCache(): void {
		this.contentCache.clear();
		this.keyToEntry.clear();
		this.canaryCache.clear();
		this.cachedOfficialStatus = null;
		this.cachedRecentEntries = null;
		clearDerivedKeyCache();
	}

	public async destroy(): Promise<void> {
		this.isDestroyed = true;
		for (const state of this.chapterStates.values()) {
			this.clearDebounceTimer(state);
		}
		this.chapterStates.clear();
		this.recentCreates.clear();
		this.suppressedUntilByPath.clear();
		if (this.pendingWrites.size > 0) {
			await raceWithTimeout(
				Promise.allSettled(Array.from(this.pendingWrites)),
				DEFAULT_CLOUD_SHUTDOWN_TIMEOUT_MS
			);
			this.pendingWrites.clear();
		}
		this.pendingRecentEntries.clear();
		this.clearCache();
	}
}
