import type { StickyNoteState } from './settings';

/**
 * 云端快照存放与重要数据备份相关类型与默认值定义
 *
 * 注意：此文件仅定义类型与默认值常量，不引入运行期依赖。
 * 敏感凭据（accessKeyId / secretAccessKey / encryptionPassphrase）严禁写入 data.json。
 */

export type CloudS3ProviderPreset = 'cloudflare-r2' | 'aliyun-oss' | 'custom-s3';

export type CloudS3AddressingStyle = 'path' | 'virtual-hosted';

export type CloudStorageMode = 'official' | 'custom-s3';

export const DEFAULT_OFFICIAL_CLOUD_API_BASE_URL = 'https://studio.chihirokk.online/api/v1';
export const OFFICIAL_CLOUD_SITE_BASE_URL = 'https://studio.chihirokk.online';

export type OfficialCloudAccountStatus = 'trial' | 'active' | 'grace' | 'expired';

export interface OfficialCloudAccountStatusDto {
	status: OfficialCloudAccountStatus;
	plan: string;
	planLabel?: { zh: string; en: string };
	nickname?: string;
	email?: string;
	usedBytes: number;
	quotaBytes: number;
	maxObjectBytes: number;
	maxSnapshotBytes: number;
	maxBackupBytes: number;
	expiresAt: number;
	graceUntil: number;
	region: string;
}

/**
 * 仅存储在当前设备本机凭据层的官方云会话凭据（严禁写入 data.json）
 */
export interface CloudOfficialCredentials {
	accessToken: string;
	refreshToken: string;
	uid: string;
	email: string;
	nickname: string;
	deviceId: string;
}

/**
 * 可安全持久化到 data.json 的非敏感云端快照设置
 */
export interface CloudS3SnapshotSettings {
	/** 云存储模式：official（小狗工作室官方云）/ custom-s3（自建对象存储） */
	mode?: CloudStorageMode;
	/** 可选的官方云 API 根地址覆盖（默认 https://studio.chihirokk.online/api/v1） */
	officialApiBaseUrl?: string;
	/** 服务商预设 */
	preset: CloudS3ProviderPreset;
	/** 服务端点 URL（如 https://<account>.r2.cloudflarestorage.com 或 https://oss-cn-hangzhou.aliyuncs.com） */
	endpoint: string;
	/** 存储桶名称 */
	bucket: string;
	/** 签名地域（R2 自动固定为 auto；阿里云自动从 endpoint 提取） */
	region: string;
	/** URL 寻址风格（R2 默认 path；阿里云强制 virtual-hosted） */
	addressingStyle: CloudS3AddressingStyle;
	/** 存储对象前缀目录（默认 webnovel-assistant） */
	prefix: string;
	/** 是否启用端到端加密（E2EE） */
	encryptEnabled: boolean;
	/** 自动快照时间间隔（分钟，0 表示关闭） */
	autoSnapshotIntervalMinutes: number;
	/** 自动快照字数变动阈值（字，0 表示关闭） */
	autoSnapshotWordDelta: number;
	/** 切换章节时是否自动补存一版快照 */
	snapshotOnChapterSwitch: boolean;
	/** 单章最多保留快照份数（0 表示不限） */
	maxSnapshotsPerChapter: number;
	/** 快照保留天数（0 表示不限） */
	retentionDays: number;
	/** 是否启用重要数据自动备份 */
	autoBackupEnabled: boolean;
	/** 重要数据自动备份间隔（分钟） */
	autoBackupIntervalMinutes: number;
	/** 重要数据最多保留份数 */
	maxBackups: number;
	/** 备份时是否同时打包工作区核心功能文档 */
	backupIncludeCoreDocs: boolean;
	/** 备份时是否同时打包工作区内除章节与功能文档外的其他 Markdown 文档 */
	backupIncludeOtherDocs: boolean;
	/** 云端保留策略最后修改时间戳（用于多设备 LWW 对齐） */
	retentionPolicyUpdatedAt?: number;
}

/**
 * 仅存储在当前设备本机凭据层的敏感信息
 */
export interface CloudS3Credentials {
	accessKeyId: string;
	secretAccessKey: string;
	encryptionPassphrase: string;
}

/**
 * 规范化后可直接发起 S3 SigV4 请求的完整配置
 */
export interface CloudS3ResolvedConfig {
	preset: CloudS3ProviderPreset;
	endpoint: string;
	bucket: string;
	region: string;
	addressingStyle: CloudS3AddressingStyle;
	prefix: string;
	accessKeyId: string;
	secretAccessKey: string;
}

export interface CloudOfficialResolvedConfig {
	mode: 'official';
	apiBaseUrl: string;
	endpoint: string;
	bucket: string;
	prefix: string;
	uid: string;
	email: string;
	deviceId: string;
}

export type CloudResolvedStorageConfig =
	| (CloudS3ResolvedConfig & { mode?: 'custom-s3' })
	| CloudOfficialResolvedConfig;

export interface CloudObjectMeta {
	key: string;
	size: number;
	lastModified: number;
	etag?: string;
}

export interface CloudListResult {
	objects: CloudObjectMeta[];
	isTruncated: boolean;
	nextContinuationToken?: string;
}

export interface CloudConnectionResult {
	ok: boolean;
	error?: string;
	status?: number;
	code?: string;
}

export interface CloudRetentionPolicy {
	maxSnapshotsPerChapter: number;
	retentionDays: number;
	maxBackups: number;
	updatedAt: number;
}

export interface CloudVaultCanary {
	version: 1;
	encrypted: boolean;
	salt?: string;
	canary?: string;
	createdAt: number;
	retentionPolicy?: CloudRetentionPolicy;
}

export interface CloudConfigBundlePayload {
	version: 1;
	settings: Pick<
		CloudS3SnapshotSettings,
		'preset' | 'endpoint' | 'bucket' | 'region' | 'addressingStyle' | 'prefix' | 'encryptEnabled'
	>;
	credentials: CloudS3Credentials;
}

export const DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS: CloudS3SnapshotSettings = {
	mode: 'custom-s3',
	preset: 'cloudflare-r2',
	endpoint: '',
	bucket: '',
	region: '',
	addressingStyle: 'path',
	prefix: 'webnovel-assistant',
	encryptEnabled: true,
	autoSnapshotIntervalMinutes: 10,
	autoSnapshotWordDelta: 200,
	snapshotOnChapterSwitch: true,
	maxSnapshotsPerChapter: 100,
	retentionDays: 90,
	autoBackupEnabled: false,
	autoBackupIntervalMinutes: 60,
	maxBackups: 30,
	backupIncludeCoreDocs: false,
	backupIncludeOtherDocs: false,
};

export interface CloudBackupCoreDoc {
	path: string;
	content: string;
}

export interface CloudDataBackupPayload {
	version: 1;
	createdAt: number;
	deviceId: string;
	pluginVersion: string;
	historyData: Record<string, unknown>;
	notesData: unknown[];
	settingsData: Record<string, unknown>;
	coreDocs?: CloudBackupCoreDoc[];
	otherDocs?: CloudBackupCoreDoc[];
}

export interface CloudBackupMeta {
	objectKey: string;
	ts: number;
	deviceTag: string;
	historyDays: number;
	notesCount: number;
	coreDocsCount: number;
	otherDocsCount?: number;
	size: number;
}

export interface CloudBackupRestoreOptions {
	restoreHistory: boolean;
	restoreNotes: boolean;
	restoreSettings: boolean;
	exportCoreDocs: boolean;
	exportOtherDocs?: boolean;
}

export interface CloudBackupRestoreResult {
	rescueBackupPath: string | null;
	restoredHistoryDays?: number;
	restoredNotesCount?: number;
	restoredSettings: boolean;
	exportedCoreDocPaths: string[];
	exportedOtherDocPaths?: string[];
}

export interface CloudRecentChapterEntry {
	path: string;
	objectKey: string;
	ts: number;
	deviceTag: string;
	digest: string;
	charCount: number;
	baseDigests?: string[];
}

export interface CloudDeletedChapterEntry {
	path: string;
	pathHash: string;
	deletedAt: number;
	deviceTag: string;
	deletedDigest?: string;
}

export interface CloudRecentChaptersIndex {
	version: 1;
	updatedAt: number;
	entries: CloudRecentChapterEntry[];
	deleted?: CloudDeletedChapterEntry[];
}

export interface CloudRecentChaptersIndexState {
	entries: CloudRecentChapterEntry[];
	deleted: CloudDeletedChapterEntry[];
}

export interface CloudOrphanChapterGroup {
	pathHash: string;
	objectKeys: string[];
	snapshotCount: number;
	totalBytes: number;
	latestTs: number;
}

export interface CloudOrphanScanResult {
	totalCloudChapters: number;
	orphanGroups: CloudOrphanChapterGroup[];
	orphanSnapshotCount: number;
	orphanTotalBytes: number;
	protectedRecentGroups: number;
}

export interface CloudOrphanCleanupResult {
	deletedGroups: number;
	deletedObjects: number;
	freedBytes: number;
}

export interface CloudBulkInitProgress {
	total: number;
	processed: number;
	uploaded: number;
	skipped: number;
	failed: number;
	currentPath: string;
}

export interface CloudBulkInitResult {
	total: number;
	uploaded: number;
	skipped: number;
	failed: number;
	cancelled: boolean;
	errors: Array<{ path: string; error: string }>;
}

export type CloudRelayItemStatus =
	| 'new-file'
	| 'auto-updatable'
	| 'auto-deletable'
	| 'conflict'
	| 'up-to-date';

export type CloudRelayConflictReason =
	| 'both-modified'
	| 'deleted-locally-modified-remotely'
	| 'deleted-remotely-modified-locally';

export interface CloudRelayCheckItem {
	entry: CloudRecentChapterEntry;
	status: CloudRelayItemStatus;
	localExists: boolean;
	localDigest?: string;
	localCharCount?: number;
	deletedEntry?: CloudDeletedChapterEntry;
	conflictReason?: CloudRelayConflictReason;
}

export interface CloudRelaySyncResult {
	checked: number;
	autoApplied: CloudRecentChapterEntry[];
	autoDeleted: CloudDeletedChapterEntry[];
	conflicts: CloudRelayCheckItem[];
	upToDateCount: number;
	errors: Array<{ path: string; error: string }>;
}

/**
 * 仅存储在当前设备本机 app.saveLocalStorage 的自动同步重要数据配置（严禁写入 data.json）
 */
export interface CloudDataSyncConfig {
	enabled: boolean;
	syncHistory: boolean;
	syncNotes: boolean;
	syncCoreDocs: boolean;
	syncOtherDocs: boolean;
}

export const DEFAULT_CLOUD_DATA_SYNC_CONFIG: CloudDataSyncConfig = {
	enabled: false,
	syncHistory: true,
	syncNotes: true,
	syncCoreDocs: false,
	syncOtherDocs: false,
};

export interface CloudDataSyncNoteConflict {
	kind: 'note';
	noteId: string;
	title: string;
	reason:
		| 'both-modified'
		| 'deleted-remotely-modified-locally'
		| 'deleted-locally-modified-remotely'
		| 'editing-locally';
	localNote?: StickyNoteState;
	cloudNote?: StickyNoteState;
	backupTs: number;
	backupKey: string;
}

export interface CloudDataSyncDocConflict {
	kind: 'doc';
	docCategory?: 'core' | 'other';
	path: string;
	status: 'new-file' | 'auto-updatable' | 'conflict' | 'up-to-date';
	cloudContent: string;
	cloudDigest: string;
	localDigest?: string;
	localCharCount?: number;
	cloudCharCount: number;
	backupTs: number;
	backupKey: string;
}

export type CloudDataSyncConflictItem = CloudDataSyncNoteConflict | CloudDataSyncDocConflict;

export interface CloudDataSyncResult {
	backupKey: string | null;
	backupTs: number;
	skippedAlreadySynced: boolean;
	historyDaysMerged: number;
	notesAdded: number;
	notesUpdated: number;
	notesDeleted: number;
	docsCreated: number;
	docsUpdated: number;
	conflicts: CloudDataSyncConflictItem[];
	errors: Array<{ target: string; error: string }>;
}
