import { TFile, type App } from 'obsidian';
import {
	DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
	type CloudBulkInitProgress,
	type CloudBulkInitResult,
	type CloudConnectionResult,
	type CloudDeletedChapterEntry,
	type CloudOfficialResolvedConfig,
	type CloudOrphanChapterGroup,
	type CloudOrphanCleanupResult,
	type CloudOrphanScanResult,
	type CloudRecentChapterEntry,
	type CloudRecentChaptersIndex,
	type CloudRecentChaptersIndexState,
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
const DELETED_INDEX_MAX_ENTRIES = 100;
const DEFAULT_DELETED_SNAPSHOT_GRACE_DAYS = 30;
const DELETED_PRUNE_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const ORPHAN_SCAN_RECENT_PROTECT_DAYS = 7;
const RECENT_ENTRY_MAX_BASE_DIGESTS = 16;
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
	getRelayBaseDigests?: (path: string) => string[];
	getRelayKnownDigest?: (path: string) => string | undefined;
	onChapterSnapshotsUploaded?: (entries: ReadonlyArray<{ path: string; digest: string; ts: number }>) => void;
	onChapterDeletedLocally?: (entry: { path: string; deletedAt: number; deletedDigest?: string }) => void;
	onChapterCreatedLocally?: (path: string) => void;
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

function normalizeBaseDigests(raw: unknown, excludeDigest?: string): string[] {
	if (!Array.isArray(raw)) return [];
	const excluded = excludeDigest?.toLowerCase();
	const seen = new Set<string>();
	const result: string[] = [];
	for (const item of raw) {
		if (typeof item !== 'string' || !/^[0-9a-f]{64}$/i.test(item)) continue;
		const lower = item.toLowerCase();
		if (lower === excluded || seen.has(lower)) continue;
		seen.add(lower);
		result.push(lower);
		if (result.length >= RECENT_ENTRY_MAX_BASE_DIGESTS) break;
	}
	return result;
}

function parseRecentChaptersIndexState(raw: string): CloudRecentChaptersIndexState {
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return { entries: [], deleted: [] };
		}
		const rec = parsed as Record<string, unknown>;
		if (rec.version !== 1 || !Array.isArray(rec.entries)) {
			return { entries: [], deleted: [] };
		}
		const entries: CloudRecentChapterEntry[] = [];
		for (const item of rec.entries) {
			if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
			const e = item as Record<string, unknown>;
			if (
				typeof e.path === 'string' && e.path.length > 0 &&
				typeof e.objectKey === 'string' && e.objectKey.length > 0 &&
				typeof e.ts === 'number' && Number.isFinite(e.ts) && e.ts > 0 &&
				typeof e.digest === 'string' && /^[0-9a-f]{64}$/i.test(e.digest)
			) {
				const digest = e.digest.toLowerCase();
				const baseDigests = normalizeBaseDigests(e.baseDigests, digest);
				entries.push({
					path: e.path,
					objectKey: e.objectKey,
					ts: e.ts,
					deviceTag: typeof e.deviceTag === 'string' ? e.deviceTag : 'dev',
					digest,
					charCount: typeof e.charCount === 'number' && Number.isFinite(e.charCount) ? Math.max(0, Math.trunc(e.charCount)) : 0,
					...(baseDigests.length > 0 ? { baseDigests } : {}),
				});
			}
		}
		const deleted: CloudDeletedChapterEntry[] = [];
		if (Array.isArray(rec.deleted)) {
			for (const item of rec.deleted) {
				if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
				const d = item as Record<string, unknown>;
				if (
					typeof d.path === 'string' && d.path.length > 0 &&
					typeof d.pathHash === 'string' && /^[0-9a-f]{64}$/i.test(d.pathHash) &&
					typeof d.deletedAt === 'number' && Number.isFinite(d.deletedAt) && d.deletedAt > 0
				) {
					const deletedDigest =
						typeof d.deletedDigest === 'string' && /^[0-9a-f]{64}$/i.test(d.deletedDigest)
							? d.deletedDigest.toLowerCase()
							: undefined;
					deleted.push({
						path: d.path,
						pathHash: d.pathHash.toLowerCase(),
						deletedAt: Math.trunc(d.deletedAt),
						deviceTag: typeof d.deviceTag === 'string' ? d.deviceTag : 'dev',
						...(deletedDigest ? { deletedDigest } : {}),
					});
				}
			}
		}
		entries.sort((a, b) => b.ts - a.ts);
		deleted.sort((a, b) => b.deletedAt - a.deletedAt);
		return {
			entries: entries.slice(0, RECENT_INDEX_MAX_ENTRIES),
			deleted: deleted.slice(0, DELETED_INDEX_MAX_ENTRIES),
		};
	} catch {
		return { entries: [], deleted: [] };
	}
}

function getBasenameFromPath(filePath: string): string {
	const normalized = filePath.replace(/\\/g, '/');
	const slash = normalized.lastIndexOf('/');
	const filename = slash >= 0 ? normalized.slice(slash + 1) : normalized;
	return filename.toLowerCase().endsWith('.md') ? filename.slice(0, -3) : filename;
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
	private getRelayBaseDigests?: (path: string) => string[];
	private getRelayKnownDigest?: (path: string) => string | undefined;
	private onChapterSnapshotsUploaded?: (entries: ReadonlyArray<{ path: string; digest: string; ts: number }>) => void;
	private onChapterDeletedLocally?: (entry: { path: string; deletedAt: number; deletedDigest?: string }) => void;
	private onChapterCreatedLocally?: (path: string) => void;

	private contentCache = new Map<string, string>();
	private keyToEntry = new Map<number, KeyCacheEntry>();
	private canaryCache = new Map<string, CanaryCacheEntry>();
	private chapterStates = new Map<string, ChapterTrackingState>();
	private recentCreates = new Map<string, RecentCreateEntry>();
	private saveQueues = new Map<string, Promise<unknown>>();
	private recentIndexQueue: Promise<unknown> = Promise.resolve();
	private cachedRecentEntries: Map<string, CloudRecentChapterEntry> | null = null;
	private cachedDeletedEntries: Map<string, CloudDeletedChapterEntry> | null = null;
	private pendingRecentEntries = new Map<string, CloudRecentChapterEntry>();
	private pendingRecentDeletions = new Map<string, CloudDeletedChapterEntry>();
	private pendingDeletionPrep = new Set<Promise<unknown>>();
	private pendingRenameTasks = new Set<Promise<unknown>>();
	private recentFlushPromise: Promise<void> | null = null;
	private suppressedUntilByPath = new Map<string, number>();
	private deleteSuppressedUntilByPath = new Map<string, number>();
	private lastDeletedPruneTs = 0;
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
		this.getRelayBaseDigests = deps.getRelayBaseDigests;
		this.getRelayKnownDigest = deps.getRelayKnownDigest;
		this.onChapterSnapshotsUploaded = deps.onChapterSnapshotsUploaded;
		this.onChapterDeletedLocally = deps.onChapterDeletedLocally;
		this.onChapterCreatedLocally = deps.onChapterCreatedLocally;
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
			let baseDigests: string[] = [];
			try {
				baseDigests = normalizeBaseDigests(this.getRelayBaseDigests?.(path), digest);
			} catch (err) {
				Logger.warn(`[CloudSnapshotService] Failed to read relay base digests for ${path}:`, err);
			}
			this.scheduleRecentIndexUpdate({
				path,
				objectKey,
				ts,
				deviceTag,
				digest,
				charCount: normalized.length,
				...(baseDigests.length > 0 ? { baseDigests } : {}),
			});
			try {
				this.onChapterSnapshotsUploaded?.([{ path, digest, ts }]);
			} catch (err) {
				Logger.warn(`[CloudSnapshotService] Failed to record local upload baseline for ${path}:`, err);
			}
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

	private startRecentIndexFlushLoop(): void {
		if (this.recentFlushPromise) {
			return;
		}

		const flushLoop = async (): Promise<void> => {
			while (
				!this.isDestroyed &&
				(this.pendingRecentEntries.size > 0 || this.pendingRecentDeletions.size > 0)
			) {
				const upsertBatch = Array.from(this.pendingRecentEntries.values());
				const deleteBatch = Array.from(this.pendingRecentDeletions.values());
				this.pendingRecentEntries.clear();
				this.pendingRecentDeletions.clear();
				try {
					await this.mutateRecentChaptersIndex({
						upserts: upsertBatch,
						deletions: deleteBatch,
					});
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

	private scheduleRecentIndexUpdate(entry: CloudRecentChapterEntry): void {
		if (this.isDestroyed) return;
		const pendingDel = this.pendingRecentDeletions.get(entry.path);
		if (pendingDel) {
			if (entry.ts <= pendingDel.deletedAt) {
				return;
			}
			this.pendingRecentDeletions.delete(entry.path);
		}
		const prev = this.pendingRecentEntries.get(entry.path);
		if (!prev || entry.ts >= prev.ts) {
			this.pendingRecentEntries.set(entry.path, entry);
		}
		this.startRecentIndexFlushLoop();
	}

	private scheduleRecentIndexDeletion(entry: CloudDeletedChapterEntry): void {
		if (this.isDestroyed) return;
		const pendingUpsert = this.pendingRecentEntries.get(entry.path);
		if (pendingUpsert && pendingUpsert.ts <= entry.deletedAt) {
			this.pendingRecentEntries.delete(entry.path);
		}
		const prev = this.pendingRecentDeletions.get(entry.path);
		if (!prev || entry.deletedAt >= prev.deletedAt) {
			this.pendingRecentDeletions.set(entry.path, entry);
		}
		this.startRecentIndexFlushLoop();
	}

	public async flushPendingRecentIndex(): Promise<void> {
		while (this.pendingRenameTasks.size > 0) {
			await Promise.allSettled(Array.from(this.pendingRenameTasks));
		}
		while (this.pendingDeletionPrep.size > 0) {
			await Promise.allSettled(Array.from(this.pendingDeletionPrep));
		}
		while (this.recentFlushPromise) {
			await this.recentFlushPromise;
		}
		await this.recentIndexQueue;
	}

	public async readRecentChaptersIndexState(): Promise<CloudRecentChaptersIndexState> {
		if (this.isDestroyed) return { entries: [], deleted: [] };
		await this.flushPendingRecentIndex();
		const ready = await this.ensureReadyForCloudOp(false);
		const remote = await ready.adapter.getObject(CLOUD_RECENT_INDEX_KEY);
		if (!remote) {
			this.cachedRecentEntries = new Map<string, CloudRecentChapterEntry>();
			this.cachedDeletedEntries = new Map<string, CloudDeletedChapterEntry>();
			return { entries: [], deleted: [] };
		}
		const decoded = await decodeCloudText(remote.data, ready.settings.encryptEnabled ? ready.passphrase : undefined);
		const state = parseRecentChaptersIndexState(decoded);
		this.cachedRecentEntries = new Map(state.entries.map(item => [item.path, item]));
		this.cachedDeletedEntries = new Map(state.deleted.map(item => [item.path, item]));
		return state;
	}

	public async readRecentChaptersIndex(): Promise<CloudRecentChapterEntry[]> {
		const state = await this.readRecentChaptersIndexState();
		return state.entries;
	}

	private async mutateRecentChaptersIndex(options: {
		upserts?: readonly CloudRecentChapterEntry[];
		deletions?: readonly CloudDeletedChapterEntry[];
		clearDeletedPaths?: ReadonlyMap<string, number>;
	}): Promise<void> {
		const upserts = options.upserts ?? [];
		const deletions = options.deletions ?? [];
		const clearDeletedPaths = options.clearDeletedPaths;
		if (
			this.isDestroyed ||
			(upserts.length === 0 && deletions.length === 0 && (!clearDeletedPaths || clearDeletedPaths.size === 0))
		) {
			return;
		}

		const run = async (): Promise<void> => {
			if (this.isDestroyed) return;
			const ready = await this.ensureReadyForCloudOp(true);
			// 每次写入前重新拉取远端最新索引，避免多端并发时覆盖其他设备刚写入的章节或墓碑
			let baseEntries = new Map<string, CloudRecentChapterEntry>();
			let baseDeleted = new Map<string, CloudDeletedChapterEntry>();
			try {
				const remote = await ready.adapter.getObject(CLOUD_RECENT_INDEX_KEY);
				if (remote) {
					const decoded = await decodeCloudText(
						remote.data,
						ready.settings.encryptEnabled ? ready.passphrase : undefined
					);
					const parsed = parseRecentChaptersIndexState(decoded);
					for (const item of parsed.entries) {
						baseEntries.set(item.path, item);
					}
					for (const item of parsed.deleted) {
						baseDeleted.set(item.path, item);
					}
				}
			} catch (err) {
				// 仅在索引载荷损坏/解密格式异常时重建；网络/5xx/超时等瞬时故障必须抛出，禁止清空远端索引
				if (err instanceof CloudCryptoError || err instanceof SyntaxError) {
					baseEntries = new Map<string, CloudRecentChapterEntry>();
					baseDeleted = new Map<string, CloudDeletedChapterEntry>();
				} else {
					throw err;
				}
			}

			for (const item of upserts) {
				const existingDeleted = baseDeleted.get(item.path);
				if (existingDeleted) {
					if (item.ts <= existingDeleted.deletedAt) {
						continue;
					}
					baseDeleted.delete(item.path);
				}
				const prev = baseEntries.get(item.path);
				if (!prev || item.ts > prev.ts) {
					baseEntries.set(item.path, item);
				} else if (item.ts === prev.ts) {
					if (item.digest === prev.digest) {
						const mergedBases = normalizeBaseDigests(
							[...(item.baseDigests ?? []), ...(prev.baseDigests ?? [])],
							item.digest
						);
						baseEntries.set(item.path, {
							...item,
							...(mergedBases.length > 0 ? { baseDigests: mergedBases } : {}),
						});
					} else {
						baseEntries.set(item.path, item);
					}
				}
			}

			for (const del of deletions) {
				const existingEntry = baseEntries.get(del.path);
				if (existingEntry && existingEntry.ts > del.deletedAt) {
					// 远端已有更新的写入，保留新写入而不回退为删除
					continue;
				}
				if (existingEntry && existingEntry.ts <= del.deletedAt) {
					baseEntries.delete(del.path);
				}
				const prevDel = baseDeleted.get(del.path);
				if (!prevDel || del.deletedAt >= prevDel.deletedAt) {
					baseDeleted.set(del.path, {
						...del,
						...(del.deletedDigest
							? { deletedDigest: del.deletedDigest }
							: prevDel?.deletedDigest
								? { deletedDigest: prevDel.deletedDigest }
								: {}),
					});
				}
			}

			if (clearDeletedPaths && clearDeletedPaths.size > 0) {
				for (const [path, maxCleanedDeletedAt] of clearDeletedPaths.entries()) {
					const currentDel = baseDeleted.get(path);
					if (currentDel && currentDel.deletedAt <= maxCleanedDeletedAt) {
						baseDeleted.delete(path);
					}
				}
			}

			// 交叉一致性校验：确保同一路径不会同时存在于 entries 与 deleted 中
			for (const [path, del] of Array.from(baseDeleted.entries())) {
				const entry = baseEntries.get(path);
				if (!entry) continue;
				if (entry.ts > del.deletedAt) {
					baseDeleted.delete(path);
				} else {
					baseEntries.delete(path);
				}
			}

			const sortedEntries = Array.from(baseEntries.values())
				.sort((a, b) => b.ts - a.ts)
				.slice(0, RECENT_INDEX_MAX_ENTRIES);
			const sortedDeleted = Array.from(baseDeleted.values())
				.sort((a, b) => b.deletedAt - a.deletedAt)
				.slice(0, DELETED_INDEX_MAX_ENTRIES);

			const payload: CloudRecentChaptersIndex = {
				version: 1,
				updatedAt: this.now(),
				entries: sortedEntries,
				...(sortedDeleted.length > 0 ? { deleted: sortedDeleted } : {}),
			};

			const encoded = await encodeCloudPayload(JSON.stringify(payload), {
				encrypt: ready.settings.encryptEnabled,
				passphrase: ready.settings.encryptEnabled ? ready.passphrase : undefined,
				vaultSalt: ready.saltBytes,
				compress: true,
			});

			await ready.adapter.putObject(CLOUD_RECENT_INDEX_KEY, encoded, 'application/octet-stream');
			this.cachedRecentEntries = new Map(sortedEntries.map(item => [item.path, item]));
			this.cachedDeletedEntries = new Map(sortedDeleted.map(item => [item.path, item]));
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

	public async upsertRecentChaptersIndex(entries: readonly CloudRecentChapterEntry[]): Promise<void> {
		await this.mutateRecentChaptersIndex({ upserts: entries });
	}

	public async recordDeletedChaptersInIndex(
		entries: ReadonlyArray<{ path: string; deletedAt?: number; deletedDigest?: string }>
	): Promise<void> {
		if (this.isDestroyed || entries.length === 0) return;
		const deviceTag = sanitizeDeviceTag(this.getDeviceId());
		const nowMs = this.now();
		const normalized: CloudDeletedChapterEntry[] = [];
		for (const item of entries) {
			const trimmed = item.path.replace(/\\/g, '/').trim();
			if (!trimmed) continue;
			const pathHash = await sha256Hex(trimmed);
			const deletedDigest =
				item.deletedDigest && /^[0-9a-f]{64}$/i.test(item.deletedDigest)
					? item.deletedDigest.toLowerCase()
					: undefined;
			normalized.push({
				path: trimmed,
				pathHash,
				deletedAt: Math.max(1, Math.trunc(item.deletedAt ?? nowMs)),
				deviceTag,
				...(deletedDigest ? { deletedDigest } : {}),
			});
		}
		if (normalized.length === 0) return;
		await this.mutateRecentChaptersIndex({ deletions: normalized });
	}

	public suppressDeleteEcho(path: string, durationMs = RELAY_ECHO_SUPPRESS_MS): void {
		this.deleteSuppressedUntilByPath.set(path, this.now() + Math.max(0, durationMs));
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

	public async markChapterSyncedFromCloud(path: string, content: string, syncedTs?: number): Promise<void> {
		const normalized = normalizeTextContent(content);
		const digest = await sha256Hex(normalized);
		const state = this.getOrCreateChapterState(path);
		this.clearDebounceTimer(state);
		state.lastDigest = digest;
		state.lastSnapshotTs = Math.max(this.now(), typeof syncedTs === 'number' && Number.isFinite(syncedTs) ? syncedTs : 0);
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
						let baseDigests: string[] = [];
						try {
							baseDigests = normalizeBaseDigests(this.getRelayBaseDigests?.(file.path), ref.digest);
						} catch {
							// 忽略本地基线读取异常
						}
						recentCandidates.push({
							path: file.path,
							objectKey: ref.objectKey,
							ts: ref.ts,
							deviceTag: sanitizeDeviceTag(this.getDeviceId()),
							digest: ref.digest,
							charCount: normalized.length,
							...(baseDigests.length > 0 ? { baseDigests } : {}),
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
			const topRecent = recentCandidates.slice(0, RECENT_INDEX_MAX_ENTRIES);
			try {
				await this.upsertRecentChaptersIndex(topRecent);
			} catch (err) {
				Logger.warn('[CloudSnapshotService] Failed to flush recent index after bulk backup:', err);
			}
			const localDeviceTag = sanitizeDeviceTag(this.getDeviceId());
			const localUploaded = topRecent
				.filter(entry => entry.deviceTag === localDeviceTag)
				.map(entry => ({ path: entry.path, digest: entry.digest, ts: entry.ts }));
			if (localUploaded.length > 0) {
				try {
					this.onChapterSnapshotsUploaded?.(localUploaded);
				} catch (err) {
					Logger.warn('[CloudSnapshotService] Failed to record bulk upload baselines:', err);
				}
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

	public async getDeletedSnapshotGraceDays(): Promise<number> {
		const policy = await this.getEffectiveRetentionPolicy();
		const retentionDays = Math.max(0, Math.floor(policy.retentionDays));
		if (retentionDays > 0) {
			return Math.max(1, Math.min(retentionDays, DEFAULT_DELETED_SNAPSHOT_GRACE_DAYS));
		}
		return DEFAULT_DELETED_SNAPSHOT_GRACE_DAYS;
	}

	/**
	 * 清理超过宽限期的已删除章节云端历史快照，并移除对应的过期墓碑。
	 */
	public async pruneExpiredDeletedSnapshots(options?: {
		force?: boolean;
		deletedEntries?: readonly CloudDeletedChapterEntry[];
	}): Promise<{ cleanedPaths: string[]; deletedObjects: number }> {
		if (this.isDestroyed) {
			return { cleanedPaths: [], deletedObjects: 0 };
		}
		const availability = this.getAvailability();
		if (!availability.ok) {
			return { cleanedPaths: [], deletedObjects: 0 };
		}
		const nowMs = this.now();
		if (!options?.force && nowMs - this.lastDeletedPruneTs < DELETED_PRUNE_COOLDOWN_MS) {
			return { cleanedPaths: [], deletedObjects: 0 };
		}
		this.lastDeletedPruneTs = nowMs;

		const deletedList = options?.deletedEntries
			? [...options.deletedEntries]
			: (await this.readRecentChaptersIndexState()).deleted;
		if (deletedList.length === 0) {
			return { cleanedPaths: [], deletedObjects: 0 };
		}

		const graceDays = await this.getDeletedSnapshotGraceDays();
		const cutoffTs = nowMs - graceDays * 86_400_000;
		const expired = deletedList.filter(item => item.deletedAt <= cutoffTs);
		if (expired.length === 0) {
			return { cleanedPaths: [], deletedObjects: 0 };
		}

		const adapter = this.resolveAdapter(availability);
		const cleanedPaths: string[] = [];
		const clearedMap = new Map<string, number>();
		let deletedObjects = 0;

		for (const item of expired) {
			if (this.isDestroyed) break;
			// 安全阀：如果本机当前存在该路径文件，绝不清理云端快照
			if (this.app.vault.getAbstractFileByPath(item.path) instanceof TFile) {
				continue;
			}
			try {
				const objects = await adapter.listAllObjects(`snapshots/${item.pathHash}/`);
				let hasNewerSnapshot = false;
				const keysToDelete: string[] = [];
				for (const obj of objects) {
					const parsed = parseCloudSnapshotObjectKey(obj.key);
					if (!parsed) continue;
					if (parsed.ts > item.deletedAt) {
						hasNewerSnapshot = true;
						break;
					}
					keysToDelete.push(obj.key);
				}
				if (hasNewerSnapshot) {
					// 该目录在删除时间后出现了更新快照（例如其他设备重建同名章），跳过清理并清掉过期墓碑
					clearedMap.set(item.path, item.deletedAt);
					continue;
				}
				if (keysToDelete.length > 0) {
					await adapter.deleteObjects(keysToDelete);
					for (const objectKey of keysToDelete) {
						this.contentCache.delete(objectKey);
						this.keyToEntry.delete(computeCloudSnapshotKey(objectKey));
					}
					deletedObjects += keysToDelete.length;
				}
				cleanedPaths.push(item.path);
				clearedMap.set(item.path, item.deletedAt);
			} catch (err) {
				Logger.warn(`[CloudSnapshotService] Failed to prune expired deleted snapshots for ${item.path}:`, err);
			}
		}

		if (clearedMap.size > 0 && !this.isDestroyed) {
			try {
				await this.mutateRecentChaptersIndex({ clearDeletedPaths: clearedMap });
			} catch (err) {
				Logger.warn('[CloudSnapshotService] Failed to clear pruned tombstones:', err);
			}
		}

		return { cleanedPaths, deletedObjects };
	}

	/**
	 * 扫描云端不再对应当前本地活跃章节的孤儿快照目录。
	 * 自动保护：
	 * 1. 所有本地活跃章节路径对应的 hash；
	 * 2. 云端 meta/recent.wnc1 中仍活跃的最近章节路径（防止误清他端刚创建的新章）；
	 * 3. 最近 recentProtectDays 天（默认 7 天）内仍有更新的云端目录。
	 */
	public async scanOrphanSnapshots(
		activeChapterPaths: readonly string[],
		options?: { recentProtectDays?: number }
	): Promise<CloudOrphanScanResult> {
		if (this.isDestroyed) {
			throw new Error('CloudSnapshotService is destroyed or shutting down');
		}
		const availability = this.getAvailability();
		if (!availability.ok) {
			throw new Error(availability.reason);
		}
		const adapter = this.resolveAdapter(availability);

		const protectedHashes = new Set<string>();
		for (const rawPath of activeChapterPaths) {
			const normalized = rawPath.replace(/\\/g, '/').trim();
			if (!normalized) continue;
			protectedHashes.add((await sha256Hex(normalized)).toLowerCase());
		}

		try {
			const recentState = await this.readRecentChaptersIndexState();
			for (const entry of recentState.entries) {
				const normalized = entry.path.replace(/\\/g, '/').trim();
				if (!normalized) continue;
				protectedHashes.add((await sha256Hex(normalized)).toLowerCase());
			}
		} catch (err) {
			Logger.warn('[CloudSnapshotService] Failed to read recent index during orphan scan:', err);
		}

		const objects = await adapter.listAllObjects('snapshots/');
		const grouped = new Map<string, CloudOrphanChapterGroup>();
		for (const obj of objects) {
			const parsed = parseCloudSnapshotObjectKey(obj.key);
			if (!parsed) continue;
			const existing = grouped.get(parsed.pathHash);
			const size = Math.max(0, Number.isFinite(obj.size) ? obj.size : 0);
			if (existing) {
				existing.objectKeys.push(obj.key);
				existing.snapshotCount += 1;
				existing.totalBytes += size;
				if (parsed.ts > existing.latestTs) {
					existing.latestTs = parsed.ts;
				}
			} else {
				grouped.set(parsed.pathHash, {
					pathHash: parsed.pathHash,
					objectKeys: [obj.key],
					snapshotCount: 1,
					totalBytes: size,
					latestTs: parsed.ts,
				});
			}
		}

		const protectDays = Math.max(0, Math.floor(options?.recentProtectDays ?? ORPHAN_SCAN_RECENT_PROTECT_DAYS));
		const protectCutoffTs = protectDays > 0 ? this.now() - protectDays * 86_400_000 : 0;

		const orphanGroups: CloudOrphanChapterGroup[] = [];
		let orphanSnapshotCount = 0;
		let orphanTotalBytes = 0;
		let protectedRecentGroups = 0;

		for (const group of grouped.values()) {
			if (protectedHashes.has(group.pathHash)) {
				continue;
			}
			if (protectDays > 0 && group.latestTs > protectCutoffTs) {
				protectedRecentGroups += 1;
				continue;
			}
			orphanGroups.push(group);
			orphanSnapshotCount += group.snapshotCount;
			orphanTotalBytes += group.totalBytes;
		}

		orphanGroups.sort((a, b) => a.latestTs - b.latestTs);

		return {
			totalCloudChapters: grouped.size,
			orphanGroups,
			orphanSnapshotCount,
			orphanTotalBytes,
			protectedRecentGroups,
		};
	}

	/**
	 * 批量删除 scanOrphanSnapshots 确认的孤儿快照目录。
	 */
	public async deleteOrphanSnapshots(
		groups: readonly CloudOrphanChapterGroup[]
	): Promise<CloudOrphanCleanupResult> {
		if (this.isDestroyed) {
			throw new Error('CloudSnapshotService is destroyed or shutting down');
		}
		if (groups.length === 0) {
			return { deletedGroups: 0, deletedObjects: 0, freedBytes: 0 };
		}
		const availability = this.getAvailability();
		if (!availability.ok) {
			throw new Error(availability.reason);
		}
		const adapter = this.resolveAdapter(availability);

		const allKeys: string[] = [];
		let freedBytes = 0;
		for (const group of groups) {
			for (const key of group.objectKeys) {
				if (parseCloudSnapshotObjectKey(key)) {
					allKeys.push(key);
				}
			}
			freedBytes += Math.max(0, group.totalBytes);
		}
		if (allKeys.length === 0) {
			return { deletedGroups: 0, deletedObjects: 0, freedBytes: 0 };
		}

		await adapter.deleteObjects(allKeys);
		for (const objectKey of allKeys) {
			this.contentCache.delete(objectKey);
			this.keyToEntry.delete(computeCloudSnapshotKey(objectKey));
		}

		// 若清理掉的孤儿哈希正好有对应墓碑，一并从索引中移除
		const deletedHashes = new Set(groups.map(g => g.pathHash.toLowerCase()));
		try {
			const state = await this.readRecentChaptersIndexState();
			const clearMap = new Map<string, number>();
			for (const del of state.deleted) {
				if (deletedHashes.has(del.pathHash.toLowerCase())) {
					clearMap.set(del.path, del.deletedAt);
				}
			}
			if (clearMap.size > 0) {
				await this.mutateRecentChaptersIndex({ clearDeletedPaths: clearMap });
			}
		} catch (err) {
			Logger.warn('[CloudSnapshotService] Failed to clear tombstones after orphan cleanup:', err);
		}

		return {
			deletedGroups: groups.length,
			deletedObjects: allKeys.length,
			freedBytes,
		};
	}

	/**
	 * 章节重命名时，将旧路径在云端的历史快照原样搬运到新路径目录下（密文不绑定路径，无需重新加解密），
	 * 分批迁完再删旧对象，确保快照历史不断档且不留改名孤儿。
	 */
	public async migrateChapterSnapshots(
		oldPath: string,
		newPath: string
	): Promise<{ migrated: number; deletedOld: number; failed: number }> {
		if (this.isDestroyed) {
			return { migrated: 0, deletedOld: 0, failed: 0 };
		}
		const normalizedOld = oldPath.replace(/\\/g, '/').trim();
		const normalizedNew = newPath.replace(/\\/g, '/').trim();
		if (!normalizedOld || !normalizedNew || normalizedOld === normalizedNew) {
			return { migrated: 0, deletedOld: 0, failed: 0 };
		}
		const availability = this.getAvailability();
		if (!availability.ok) {
			return { migrated: 0, deletedOld: 0, failed: 0 };
		}

		// 等待旧路径正在进行的上传落盘，避免漏迁最后一份快照
		const prevOldQueue = this.saveQueues.get(normalizedOld);
		if (prevOldQueue) {
			await prevOldQueue.catch(() => undefined);
		}
		if (this.isDestroyed) {
			return { migrated: 0, deletedOld: 0, failed: 0 };
		}

		const oldPathHash = await sha256Hex(normalizedOld);
		const newPathHash = await sha256Hex(normalizedNew);
		if (oldPathHash === newPathHash) {
			return { migrated: 0, deletedOld: 0, failed: 0 };
		}

		const adapter = this.resolveAdapter(availability);
		const oldObjects = await adapter.listAllObjects(`snapshots/${oldPathHash}/`);
		const validOldObjects = oldObjects.filter(obj => parseCloudSnapshotObjectKey(obj.key) !== null);
		if (validOldObjects.length === 0) {
			return { migrated: 0, deletedOld: 0, failed: 0 };
		}

		const existingNewObjects = await adapter.listAllObjects(`snapshots/${newPathHash}/`);
		const existingNewFilenames = new Set<string>();
		for (const obj of existingNewObjects) {
			const slash = obj.key.lastIndexOf('/');
			if (slash >= 0) {
				existingNewFilenames.add(obj.key.slice(slash + 1));
			}
		}

		const BATCH_SIZE = 10;
		const CONCURRENCY = 4;
		let migrated = 0;
		let deletedOld = 0;
		let failed = 0;

		for (let start = 0; start < validOldObjects.length; start += BATCH_SIZE) {
			if (this.isDestroyed) break;
			const batch = validOldObjects.slice(start, start + BATCH_SIZE);
			const batchDeletableOldKeys: string[] = [];
			let cursor = 0;

			const worker = async (): Promise<void> => {
				while (cursor < batch.length && !this.isDestroyed) {
					const obj = batch[cursor++];
					const slash = obj.key.lastIndexOf('/');
					if (slash < 0) continue;
					const filename = obj.key.slice(slash + 1);
					const newKey = `snapshots/${newPathHash}/${filename}`;

					if (existingNewFilenames.has(filename)) {
						batchDeletableOldKeys.push(obj.key);
						continue;
					}

					try {
						const remote = await adapter.getObject(obj.key);
						if (!remote) {
							continue;
						}
						await adapter.putObject(newKey, remote.data, 'application/octet-stream');
						const cachedText = this.contentCache.get(obj.key);
						if (cachedText !== undefined) {
							this.setCachedContent(newKey, cachedText);
						}
						existingNewFilenames.add(filename);
						batchDeletableOldKeys.push(obj.key);
						migrated += 1;
					} catch (err) {
						failed += 1;
						Logger.warn(
							`[CloudSnapshotService] Failed to migrate snapshot ${obj.key} -> ${newKey}:`,
							err
						);
					}
				}
			};

			const workerCount = Math.min(CONCURRENCY, batch.length);
			await Promise.all(Array.from({ length: workerCount }, () => worker()));

			if (batchDeletableOldKeys.length > 0 && !this.isDestroyed) {
				try {
					await adapter.deleteObjects(batchDeletableOldKeys);
					for (const oldKey of batchDeletableOldKeys) {
						this.contentCache.delete(oldKey);
						this.keyToEntry.delete(computeCloudSnapshotKey(oldKey));
					}
					deletedOld += batchDeletableOldKeys.length;
				} catch (err) {
					Logger.warn(
						`[CloudSnapshotService] Failed to delete migrated old snapshots for ${normalizedOld}:`,
						err
					);
				}
			}
		}

		return { migrated, deletedOld, failed };
	}

	private enqueueChapterDeletion(path: string, deletedDigest?: string): void {
		const normalizedPath = path.replace(/\\/g, '/').trim();
		if (!normalizedPath) return;
		const deletedAt = this.now();
		this.pendingRecentEntries.delete(normalizedPath);

		// 无论当前是否联网或配置就绪，先同步通知本机接力服务记录本地删除，防止断网场景下复活
		try {
			this.onChapterDeletedLocally?.({
				path: normalizedPath,
				deletedAt,
				...(deletedDigest ? { deletedDigest } : {}),
			});
		} catch (err) {
			Logger.warn(`[CloudSnapshotService] Failed to record local chapter deletion for ${normalizedPath}:`, err);
		}

		if (this.getSnapshotSettings()?.provider !== 'cloud-s3') return;
		if (!this.getAvailability().ok) return;

		const deviceTag = sanitizeDeviceTag(this.getDeviceId());
		const prepPromise = sha256Hex(normalizedPath)
			.then(pathHash => {
				if (this.isDestroyed) return;
				this.scheduleRecentIndexDeletion({
					path: normalizedPath,
					pathHash,
					deletedAt,
					deviceTag,
					...(deletedDigest ? { deletedDigest } : {}),
				});
			})
			.catch(err => {
				Logger.warn(`[CloudSnapshotService] Failed to schedule deletion tombstone for ${normalizedPath}:`, err);
			});

		this.pendingDeletionPrep.add(prepPromise);
		this.pendingWrites.add(prepPromise);
		void prepPromise.finally(() => {
			this.pendingDeletionPrep.delete(prepPromise);
			this.pendingWrites.delete(prepPromise);
		});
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
		this.onChapterCreatedLocally?.(file.path);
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

	public notifyFileDeleted(file: TFile): void {
		if (this.isDestroyed || !file || file.extension !== 'md') return;
		const oldState = this.chapterStates.get(file.path);
		if (oldState) {
			this.clearDebounceTimer(oldState);
			this.chapterStates.delete(file.path);
		}
		const recent = this.recentCreates.get(file.path);
		this.recentCreates.delete(file.path);
		this.pendingRecentEntries.delete(file.path);

		if ((this.deleteSuppressedUntilByPath.get(file.path) ?? 0) > this.now()) {
			return;
		}

		const knownDigest = oldState?.lastDigest ?? this.getRelayKnownDigest?.(file.path);
		// 从未上传过的临时未命名草稿被直接删除，不需要写云端墓碑
		if (recent?.pendingInitialUpload && !knownDigest) {
			return;
		}
		if (!this.isTrackedChapterFile(file) && !oldState && !knownDigest) {
			return;
		}
		if (UNTITLED_BASENAME_REGEX.test(file.basename.trim()) && !knownDigest) {
			return;
		}

		this.enqueueChapterDeletion(file.path, knownDigest ?? undefined);
	}

	public notifyFileRenamed(file: TFile, oldPath: string): void {
		if (this.isDestroyed || !file || file.extension !== 'md') return;
		if (file.path === oldPath) return;

		const oldState = this.chapterStates.get(oldPath);
		let wasDirty = false;
		if (oldState) {
			this.clearDebounceTimer(oldState);
			this.chapterStates.delete(oldPath);
			wasDirty = oldState.dirty;
		}
		this.pendingRecentEntries.delete(oldPath);

		const recent = this.recentCreates.get(oldPath);
		if (recent) {
			this.recentCreates.delete(oldPath);
		}

		const knownOldDigest = oldState?.lastDigest ?? this.getRelayKnownDigest?.(oldPath);
		const oldBasename = getBasenameFromPath(oldPath);
		const oldWasUnuploadedUntitled =
			Boolean(recent?.pendingInitialUpload) && !knownOldDigest;
		const oldHadUploadedActivity =
			Boolean(oldState) ||
			Boolean(knownOldDigest) ||
			Boolean(recent && !recent.pendingInitialUpload);
		const oldWasTracked =
			!oldWasUnuploadedUntitled &&
			(oldHadUploadedActivity ||
				(!UNTITLED_BASENAME_REGEX.test(oldBasename.trim()) && this.isTrackedChapterFile(file)));

		if (oldWasTracked && (this.deleteSuppressedUntilByPath.get(oldPath) ?? 0) <= this.now()) {
			this.enqueueChapterDeletion(oldPath, knownOldDigest ?? undefined);
		}

		this.onChapterCreatedLocally?.(file.path);

		if (this.getSnapshotSettings()?.provider !== 'cloud-s3') return;
		if (!this.getAvailability().ok) return;

		if (recent && this.now() - recent.createdAt <= RECENT_CREATE_TTL_MS && oldWasUnuploadedUntitled) {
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
			return;
		}

		// 重命名到新的追踪路径时：先迁移旧路径的历史快照保证历史不断档，再补存当前版本更新 recent 索引
		if (!UNTITLED_BASENAME_REGEX.test(file.basename.trim()) && this.isTrackedChapterFile(file)) {
			const targetPath = file.path;
			const renameTask = (async () => {
				try {
					await this.migrateChapterSnapshots(oldPath, targetPath);
				} catch (err) {
					Logger.warn(`[CloudSnapshotService] Snapshot migration after rename failed (${oldPath} -> ${targetPath}):`, err);
				}
				if (this.isDestroyed) return;
				try {
					await this.readAndSaveFile(targetPath);
				} catch (err) {
					Logger.warn(`[CloudSnapshotService] Snapshot after rename failed for ${targetPath}:`, err);
				}
			})();
			this.pendingRenameTasks.add(renameTask);
			this.pendingWrites.add(renameTask);
			void renameTask.finally(() => {
				this.pendingRenameTasks.delete(renameTask);
				this.pendingWrites.delete(renameTask);
			});
		}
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
		this.cachedDeletedEntries = null;
		this.lastDeletedPruneTs = 0;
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
		this.deleteSuppressedUntilByPath.clear();
		if (this.pendingWrites.size > 0) {
			await raceWithTimeout(
				Promise.allSettled(Array.from(this.pendingWrites)),
				DEFAULT_CLOUD_SHUTDOWN_TIMEOUT_MS
			);
			this.pendingWrites.clear();
		}
		this.pendingRecentEntries.clear();
		this.pendingRecentDeletions.clear();
		this.pendingDeletionPrep.clear();
		this.pendingRenameTasks.clear();
		this.clearCache();
	}
}
