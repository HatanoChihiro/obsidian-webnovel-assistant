import { TFile, type App } from 'obsidian';
import type {
	CloudDeletedChapterEntry,
	CloudRecentChapterEntry,
	CloudRelayCheckItem,
	CloudRelaySyncResult,
} from '../../types/cloudSnapshot';
import type { SnapshotSettings } from '../../types/settings';
import { sha256Hex } from './CloudCryptoHelper';
import type { CloudSnapshotService } from './CloudSnapshotService';
import { Logger } from '../../utils/Logger';

export const CLOUD_RELAY_AUTO_ENABLED_KEY = 'webnovel-assistant:cloud-relay:auto-enabled';
export const CLOUD_RELAY_BASELINES_KEY = 'webnovel-assistant:cloud-relay:baselines';
export const CLOUD_RELAY_LOCAL_DELETIONS_KEY = 'webnovel-assistant:cloud-relay:local-deletions';

const MAX_BASELINE_ENTRIES = 200;
const MAX_LOCAL_DELETION_ENTRIES = 200;
const MAX_SYNCED_ANCESTORS = 16;
const AUTO_SYNC_COOLDOWN_MS = 60_000;

interface ObsidianAppLocalStorageLike {
	loadLocalStorage?: (key: string) => unknown;
	saveLocalStorage?: (key: string, value: unknown) => void;
}

export type RelayBaselineSource = 'cloud-sync' | 'local-upload';

export interface RelayBaselineEntry {
	digest: string;
	ts: number;
	syncedAt: number;
	source?: RelayBaselineSource;
	syncedAncestors?: string[];
}

export type RelayDeletionSource = 'local-delete' | 'cloud-trash';

export interface RelayLocalDeletionEntry {
	deletedAt: number;
	digest?: string;
	source?: RelayDeletionSource;
}

function normalizeDigestList(...lists: Array<readonly string[] | undefined>): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const list of lists) {
		if (!Array.isArray(list)) continue;
		for (const item of list) {
			if (typeof item !== 'string' || !/^[0-9a-f]{64}$/i.test(item)) continue;
			const lower = item.toLowerCase();
			if (seen.has(lower)) continue;
			seen.add(lower);
			result.push(lower);
			if (result.length >= MAX_SYNCED_ANCESTORS) return result;
		}
	}
	return result;
}

function normalizeText(text: string): string {
	return text.replace(/\r\n/g, '\n');
}

function formatCopyTimestamp(ts: number): string {
	const d = new Date(ts);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function validateRelayChapterPath(
	rawPath: string,
	configDir?: string
): { ok: true; path: string } | { ok: false; reason: string } {
	if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
		return { ok: false, reason: 'Empty path' };
	}
	const path = rawPath.replace(/\\/g, '/').trim();
	if (path.startsWith('/') || path.endsWith('/')) {
		return { ok: false, reason: 'Path must be relative and not end with /' };
	}
	if (path.includes('..') || path.includes('//') || rawPath.includes('\\')) {
		return { ok: false, reason: 'Path contains forbidden sequence' };
	}
	for (let i = 0; i < path.length; i++) {
		const code = path.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) {
			return { ok: false, reason: 'Path contains control characters' };
		}
	}
	if (!path.toLowerCase().endsWith('.md')) {
		return { ok: false, reason: 'Only markdown chapter files are allowed' };
	}
	if (path.startsWith('.trash/')) {
		return { ok: false, reason: 'Trash path is forbidden' };
	}
	const normalizedConfigDir = (configDir ?? '').replace(/^\/+|\/+$/g, '');
	if (normalizedConfigDir && path.startsWith(`${normalizedConfigDir}/`)) {
		return { ok: false, reason: 'Obsidian config directory path is forbidden' };
	}
	return { ok: true, path };
}

export interface CloudChapterRelayServiceDeps {
	app: App;
	cloudSnapshotService: CloudSnapshotService;
	getSnapshotSettings: () => SnapshotSettings | undefined;
	getLocalDeviceTag?: () => string | null;
	onBeforeCreateChapter?: (path: string) => void;
	now?: () => number;
}

/**
 * 单端最新章节接力服务
 *
 * 所有状态（自动同步开关、已同步基线哈希）仅保存在当前设备本机 app.saveLocalStorage，
 * 绝不写入 data.json，确保电脑端与多端同步工具完全零干扰。
 */
export class CloudChapterRelayService {
	private app: App;
	private cloudSnapshotService: CloudSnapshotService;
	private getSnapshotSettings: () => SnapshotSettings | undefined;
	private getLocalDeviceTag?: () => string | null;
	private onBeforeCreateChapter?: (path: string) => void;
	private now: () => number;
	private memoryFallback = new Map<string, unknown>();
	private inFlightSync: Promise<CloudRelaySyncResult> | null = null;
	private lastAutoSyncTs = 0;
	private isDestroyed = false;

	constructor(deps: CloudChapterRelayServiceDeps) {
		this.app = deps.app;
		this.cloudSnapshotService = deps.cloudSnapshotService;
		this.getSnapshotSettings = deps.getSnapshotSettings;
		this.getLocalDeviceTag = deps.getLocalDeviceTag;
		this.onBeforeCreateChapter = deps.onBeforeCreateChapter;
		this.now = deps.now ?? (() => Date.now());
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

	public isAutoSyncEnabled(): boolean {
		return this.readLocal(CLOUD_RELAY_AUTO_ENABLED_KEY) === true || this.readLocal(CLOUD_RELAY_AUTO_ENABLED_KEY) === 'true';
	}

	public setAutoSyncEnabled(enabled: boolean): void {
		this.writeLocal(CLOUD_RELAY_AUTO_ENABLED_KEY, Boolean(enabled));
	}

	private loadBaselines(): Record<string, RelayBaselineEntry> {
		const raw = this.readLocal(CLOUD_RELAY_BASELINES_KEY);
		if (typeof raw !== 'string' || raw.trim().length === 0) {
			return {};
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				return {};
			}
			const result: Record<string, RelayBaselineEntry> = {};
			for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
				if (v && typeof v === 'object' && !Array.isArray(v)) {
					const rec = v as Record<string, unknown>;
					if (
						typeof rec.digest === 'string' &&
						typeof rec.ts === 'number' &&
						typeof rec.syncedAt === 'number'
					) {
						const source: RelayBaselineSource | undefined =
							rec.source === 'cloud-sync' || rec.source === 'local-upload'
								? rec.source
								: undefined;
						const syncedAncestors = normalizeDigestList(
							Array.isArray(rec.syncedAncestors) ? (rec.syncedAncestors as string[]) : undefined
						);
						result[k] = {
							digest: rec.digest.toLowerCase(),
							ts: rec.ts,
							syncedAt: rec.syncedAt,
							...(source ? { source } : {}),
							...(syncedAncestors.length > 0 ? { syncedAncestors } : {}),
						};
					}
				}
			}
			return result;
		} catch {
			return {};
		}
	}

	private saveBaselines(all: Record<string, RelayBaselineEntry>): void {
		const entries = Object.entries(all);
		if (entries.length > MAX_BASELINE_ENTRIES) {
			entries.sort((a, b) => b[1].syncedAt - a[1].syncedAt);
			const trimmed: Record<string, RelayBaselineEntry> = {};
			for (const [k, v] of entries.slice(0, MAX_BASELINE_ENTRIES)) {
				trimmed[k] = v;
			}
			this.writeLocal(CLOUD_RELAY_BASELINES_KEY, JSON.stringify(trimmed));
			return;
		}
		this.writeLocal(CLOUD_RELAY_BASELINES_KEY, JSON.stringify(all));
	}

	public getBaseline(path: string): RelayBaselineEntry | null {
		return this.loadBaselines()[path] ?? null;
	}

	public getKnownChapterDigest(path: string): string | undefined {
		const validation = validateRelayChapterPath(path, this.app.vault?.configDir);
		if (!validation.ok) return undefined;
		return this.getBaseline(validation.path)?.digest;
	}

	private loadLocalDeletions(): Record<string, RelayLocalDeletionEntry> {
		const raw = this.readLocal(CLOUD_RELAY_LOCAL_DELETIONS_KEY);
		if (typeof raw !== 'string' || raw.trim().length === 0) {
			return {};
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				return {};
			}
			const result: Record<string, RelayLocalDeletionEntry> = {};
			for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
				if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
				const rec = v as Record<string, unknown>;
				if (typeof rec.deletedAt === 'number' && Number.isFinite(rec.deletedAt) && rec.deletedAt > 0) {
					const digest =
						typeof rec.digest === 'string' && /^[0-9a-f]{64}$/i.test(rec.digest)
							? rec.digest.toLowerCase()
							: undefined;
					const source: RelayDeletionSource | undefined =
						rec.source === 'local-delete' || rec.source === 'cloud-trash'
							? rec.source
							: undefined;
					result[k] = {
						deletedAt: Math.trunc(rec.deletedAt),
						...(digest ? { digest } : {}),
						...(source ? { source } : {}),
					};
				}
			}
			return result;
		} catch {
			return {};
		}
	}

	private saveLocalDeletions(all: Record<string, RelayLocalDeletionEntry>): void {
		const entries = Object.entries(all);
		if (entries.length > MAX_LOCAL_DELETION_ENTRIES) {
			entries.sort((a, b) => b[1].deletedAt - a[1].deletedAt);
			const trimmed: Record<string, RelayLocalDeletionEntry> = {};
			for (const [k, v] of entries.slice(0, MAX_LOCAL_DELETION_ENTRIES)) {
				trimmed[k] = v;
			}
			this.writeLocal(CLOUD_RELAY_LOCAL_DELETIONS_KEY, JSON.stringify(trimmed));
			return;
		}
		this.writeLocal(CLOUD_RELAY_LOCAL_DELETIONS_KEY, JSON.stringify(all));
	}

	public recordLocalChapterDeleted(
		path: string,
		deletedAt?: number,
		digest?: string,
		source: RelayDeletionSource = 'local-delete'
	): void {
		if (this.isDestroyed) return;
		const validation = validateRelayChapterPath(path, this.app.vault?.configDir);
		if (!validation.ok) return;
		const baselines = this.loadBaselines();
		const prevBaseline = baselines[validation.path];
		const resolvedDigest =
			digest && /^[0-9a-f]{64}$/i.test(digest)
				? digest.toLowerCase()
				: prevBaseline?.digest;
		const deletions = this.loadLocalDeletions();
		const ts = Math.max(1, Math.trunc(deletedAt ?? this.now()));
		const prevDel = deletions[validation.path];
		if (!prevDel || ts >= prevDel.deletedAt) {
			deletions[validation.path] = {
				deletedAt: ts,
				...(resolvedDigest ? { digest: resolvedDigest } : prevDel?.digest ? { digest: prevDel.digest } : {}),
				source,
			};
			this.saveLocalDeletions(deletions);
		}
	}

	public clearLocalChapterDeleted(path: string): void {
		if (this.isDestroyed) return;
		const validation = validateRelayChapterPath(path, this.app.vault?.configDir);
		if (!validation.ok) return;
		const deletions = this.loadLocalDeletions();
		if (!(validation.path in deletions)) return;
		delete deletions[validation.path];
		this.saveLocalDeletions(deletions);
	}

	private deleteBaseline(path: string): void {
		const all = this.loadBaselines();
		if (!(path in all)) return;
		delete all[path];
		this.saveBaselines(all);
	}

	private async trashLocalChapterFile(file: TFile): Promise<void> {
		if (typeof this.app.fileManager?.trashFile === 'function') {
			await this.app.fileManager.trashFile(file);
			return;
		}
		throw new Error('FileManager.trashFile API is unavailable');
	}

	public setBaseline(
		path: string,
		digest: string,
		ts: number,
		options?: { source?: RelayBaselineSource; syncedAncestors?: string[] }
	): void {
		const all = this.loadBaselines();
		const syncedAncestors = normalizeDigestList(options?.syncedAncestors);
		all[path] = {
			digest: digest.toLowerCase(),
			ts,
			syncedAt: this.now(),
			...(options?.source ? { source: options.source } : {}),
			...(syncedAncestors.length > 0 ? { syncedAncestors } : {}),
		};
		this.saveBaselines(all);
	}

	public getUploadBaseDigests(path: string): string[] {
		const validation = validateRelayChapterPath(path, this.app.vault?.configDir);
		if (!validation.ok) return [];
		const baseline = this.getBaseline(validation.path);
		if (!baseline) return [];
		if (baseline.syncedAncestors && baseline.syncedAncestors.length > 0) {
			return [...baseline.syncedAncestors];
		}
		// 兼容旧版本已落盘的 cloud-sync 基线（未保存 syncedAncestors 字段）
		if (baseline.source !== 'local-upload') {
			return normalizeDigestList([baseline.digest]);
		}
		return [];
	}

	public recordLocalSnapshotsUploaded(
		entries: ReadonlyArray<{ path: string; digest: string; ts: number }>
	): void {
		if (this.isDestroyed || entries.length === 0) return;
		const configDir = this.app.vault?.configDir;
		const all = this.loadBaselines();
		const deletions = this.loadLocalDeletions();
		const nowMs = this.now();
		let dirty = false;
		let deletionsDirty = false;

		for (const entry of entries) {
			const validation = validateRelayChapterPath(entry.path, configDir);
			if (!validation.ok) continue;
			const prev = all[validation.path];
			const syncedAncestors = prev?.syncedAncestors && prev.syncedAncestors.length > 0
				? normalizeDigestList(prev.syncedAncestors)
				: (prev && prev.source !== 'local-upload' ? normalizeDigestList([prev.digest]) : []);
			all[validation.path] = {
				digest: entry.digest.toLowerCase(),
				ts: entry.ts,
				syncedAt: nowMs,
				source: 'local-upload',
				...(syncedAncestors.length > 0 ? { syncedAncestors } : {}),
			};
			dirty = true;
			const del = deletions[validation.path];
			if (del && entry.ts > del.deletedAt) {
				delete deletions[validation.path];
				deletionsDirty = true;
			}
		}

		if (dirty) {
			this.saveBaselines(all);
		}
		if (deletionsDirty) {
			this.saveLocalDeletions(deletions);
		}
	}

	private async ensureParentFolders(filePath: string): Promise<void> {
		const lastSlash = filePath.lastIndexOf('/');
		if (lastSlash <= 0) return;
		const segments = filePath.slice(0, lastSlash).split('/').filter(Boolean);
		let current = '';
		for (const seg of segments) {
			current = current ? `${current}/${seg}` : seg;
			const existing = this.app.vault.getAbstractFileByPath(current);
			if (!existing && typeof this.app.vault.createFolder === 'function') {
				try {
					await this.app.vault.createFolder(current);
				} catch {
					// 文件夹可能已被并发创建，忽略并继续
				}
			}
		}
	}

	private resolveNonCollidingCopyPath(originalPath: string): string {
		const lastSlash = originalPath.lastIndexOf('/');
		const dir = lastSlash >= 0 ? originalPath.slice(0, lastSlash + 1) : '';
		const filename = lastSlash >= 0 ? originalPath.slice(lastSlash + 1) : originalPath;
		const base = filename.endsWith('.md') ? filename.slice(0, -3) : filename;
		const tag = formatCopyTimestamp(this.now());

		let candidate = `${dir}${base} (cloud ${tag}).md`;
		let index = 1;
		while (this.app.vault.getAbstractFileByPath(candidate) !== null) {
			candidate = `${dir}${base} (cloud ${tag}-${index}).md`;
			index += 1;
		}
		return candidate;
	}

	public async checkRecentChapters(): Promise<CloudRelayCheckItem[]> {
		if (this.isDestroyed) return [];
		const { entries, deleted } =
			typeof this.cloudSnapshotService.readRecentChaptersIndexState === 'function'
				? await this.cloudSnapshotService.readRecentChaptersIndexState()
				: { entries: await this.cloudSnapshotService.readRecentChaptersIndex(), deleted: [] };
		const configDir = this.app.vault?.configDir;
		const items: CloudRelayCheckItem[] = [];
		const baselines = this.loadBaselines();
		const localDeletions = this.loadLocalDeletions();
		const localDeviceTag = this.getLocalDeviceTag?.() ?? null;
		const activeEntryByPath = new Map<string, CloudRecentChapterEntry>();
		let baselinesDirty = false;

		for (const entry of entries) {
			const validation = validateRelayChapterPath(entry.path, configDir);
			if (!validation.ok) {
				Logger.warn(`[CloudChapterRelayService] Skipping unsafe relay path: ${entry.path}`);
				continue;
			}
			activeEntryByPath.set(validation.path, { ...entry, path: validation.path });

			const existing = this.app.vault.getAbstractFileByPath(validation.path);
			const baseline = baselines[validation.path] ?? null;
			const localDeletion = localDeletions[validation.path] ?? null;
			const entryDigest = entry.digest.toLowerCase();

			if (!existing) {
				// 本机曾经主动删除过该章节：若云端条目不比本机删除更新或内容完全相同，绝不复活
				if (localDeletion) {
					const sameAsDeleted = Boolean(localDeletion.digest && localDeletion.digest === entryDigest);
					if (entry.ts <= localDeletion.deletedAt || sameAsDeleted) {
						continue;
					}
					// 若此前仅是被动跟随云端删除，而云端随后重建了同名新章节，允许直接作为新章拉回
					if (localDeletion.source === 'cloud-trash') {
						items.push({
							entry: { ...entry, path: validation.path },
							status: 'new-file',
							localExists: false,
						});
						continue;
					}
					// 另一设备在本机主动删除之后对同路径写入了新内容：升级为冲突由用户裁决
					items.push({
						entry: { ...entry, path: validation.path },
						status: 'conflict',
						conflictReason: 'deleted-locally-modified-remotely',
						localExists: false,
					});
					continue;
				}
				// 本机曾有该路径的同步基线但本地文件缺失（例如在插件外被删或重命名）：防旧章节复活
				if (baseline) {
					if (entry.ts <= baseline.ts || entryDigest === baseline.digest) {
						continue;
					}
					items.push({
						entry: { ...entry, path: validation.path },
						status: 'conflict',
						conflictReason: 'deleted-locally-modified-remotely',
						localExists: false,
					});
					continue;
				}

				items.push({
					entry: { ...entry, path: validation.path },
					status: 'new-file',
					localExists: false,
				});
				continue;
			}
			if (!(existing instanceof TFile)) {
				continue;
			}

			const localRaw = await this.app.vault.read(existing);
			const localNormalized = normalizeText(localRaw);
			const localDigest = await sha256Hex(localNormalized);

			let status: CloudRelayCheckItem['status'];
			let conflictReason: CloudRelayCheckItem['conflictReason'];
			if (localDigest === entryDigest) {
				status = 'up-to-date';
				if (baseline && baseline.digest === localDigest && baseline.source === 'local-upload') {
					const mergedAncestors = normalizeDigestList(entry.baseDigests, baseline.syncedAncestors);
					const nextTs = Math.max(baseline.ts, entry.ts);
					if (
						nextTs !== baseline.ts ||
						mergedAncestors.length !== (baseline.syncedAncestors?.length ?? 0)
					) {
						baselines[validation.path] = {
							...baseline,
							ts: nextTs,
							syncedAt: this.now(),
							...(mergedAncestors.length > 0 ? { syncedAncestors: mergedAncestors } : {}),
						};
						baselinesDirty = true;
					}
				} else if (localDeviceTag && entry.deviceTag === localDeviceTag) {
					const mergedAncestors = normalizeDigestList(entry.baseDigests, baseline?.syncedAncestors);
					baselines[validation.path] = {
						digest: localDigest,
						ts: Math.max(baseline?.ts ?? 0, entry.ts),
						syncedAt: this.now(),
						source: 'local-upload',
						...(mergedAncestors.length > 0 ? { syncedAncestors: mergedAncestors } : {}),
					};
					baselinesDirty = true;
				} else {
					const mergedAncestors = normalizeDigestList([entryDigest], entry.baseDigests, baseline?.syncedAncestors);
					if (
						!baseline ||
						baseline.digest !== localDigest ||
						baseline.source !== 'cloud-sync' ||
						entry.ts > baseline.ts ||
						mergedAncestors.length !== (baseline.syncedAncestors?.length ?? 0)
					) {
						baselines[validation.path] = {
							digest: localDigest,
							ts: Math.max(baseline?.ts ?? 0, entry.ts),
							syncedAt: this.now(),
							source: 'cloud-sync',
							...(mergedAncestors.length > 0 ? { syncedAncestors: mergedAncestors } : {}),
						};
						baselinesDirty = true;
					}
				}
			} else if (baseline && baseline.digest === localDigest) {
				if (entry.ts <= baseline.ts) {
					status = 'up-to-date';
				} else if (baseline.source === 'local-upload') {
					const entryBases = normalizeDigestList(entry.baseDigests);
					if (entryBases.includes(localDigest)) {
						status = 'auto-updatable';
					} else {
						status = 'conflict';
						conflictReason = 'both-modified';
					}
				} else {
					status = 'auto-updatable';
				}
			} else {
				status = 'conflict';
				conflictReason = 'both-modified';
			}

			items.push({
				entry: { ...entry, path: validation.path },
				status,
				...(conflictReason ? { conflictReason } : {}),
				localExists: true,
				localDigest,
				localCharCount: localNormalized.length,
			});
		}

		// 处理云端删除墓碑：仅当本机文件仍存在且未被本地修改时自动移入回收站，否则走冲突
		for (const del of deleted) {
			const validation = validateRelayChapterPath(del.path, configDir);
			if (!validation.ok) {
				continue;
			}
			const activeEntry = activeEntryByPath.get(validation.path);
			if (activeEntry && activeEntry.ts > del.deletedAt) {
				continue;
			}
			const existing = this.app.vault.getAbstractFileByPath(validation.path);
			if (!(existing instanceof TFile)) {
				continue;
			}

			const localRaw = await this.app.vault.read(existing);
			const localNormalized = normalizeText(localRaw);
			const localDigest = await sha256Hex(localNormalized);
			const baseline = baselines[validation.path] ?? null;

			const matchesBaseline = Boolean(
				baseline &&
				localDigest === baseline.digest &&
				del.deletedAt >= baseline.ts
			);
			const matchesDeletedDigest = Boolean(
				del.deletedDigest &&
				localDigest === del.deletedDigest.toLowerCase() &&
				(!baseline || del.deletedAt >= baseline.ts)
			);
			const safeAutoDelete = matchesBaseline || (matchesDeletedDigest && (!localDeviceTag || del.deviceTag !== localDeviceTag));

			const syntheticEntry: CloudRecentChapterEntry = {
				path: validation.path,
				objectKey: '',
				ts: del.deletedAt,
				deviceTag: del.deviceTag,
				digest: del.deletedDigest ?? '',
				charCount: 0,
			};

			items.push({
				entry: syntheticEntry,
				deletedEntry: { ...del, path: validation.path },
				status: safeAutoDelete ? 'auto-deletable' : 'conflict',
				...(safeAutoDelete ? {} : { conflictReason: 'deleted-remotely-modified-locally' }),
				localExists: true,
				localDigest,
				localCharCount: localNormalized.length,
			});
		}

		if (baselinesDirty) {
			this.saveBaselines(baselines);
		}

		return items;
	}

	public async applyCloudEntry(
		entry: CloudRecentChapterEntry,
		action: 'overwrite' | 'save-copy' | 'keep-local' | 'trash-local',
		options?: { expectedLocalDigest?: string; deletedEntry?: CloudDeletedChapterEntry }
	): Promise<{ appliedPath: string | null; conflicted?: boolean }> {
		const validation = validateRelayChapterPath(entry.path, this.app.vault?.configDir);
		if (!validation.ok) {
			throw new Error(`Invalid relay path: ${validation.reason}`);
		}
		const targetPath = validation.path;

		if (action === 'trash-local') {
			const existing = this.app.vault.getAbstractFileByPath(targetPath);
			const delTs = Math.max(this.now(), options?.deletedEntry?.deletedAt ?? entry.ts);
			if (!(existing instanceof TFile)) {
				this.recordLocalChapterDeleted(
					targetPath,
					delTs,
					options?.deletedEntry?.deletedDigest ?? entry.digest,
					'cloud-trash'
				);
				this.deleteBaseline(targetPath);
				return { appliedPath: null };
			}

			const currentDiskRaw = await this.app.vault.read(existing);
			const currentDiskNormalized = normalizeText(currentDiskRaw);
			const currentDiskDigest = await sha256Hex(currentDiskNormalized);
			if (options?.expectedLocalDigest && currentDiskDigest !== options.expectedLocalDigest) {
				return { appliedPath: null, conflicted: true };
			}

			this.cloudSnapshotService.suppressDeleteEcho(targetPath);
			await this.trashLocalChapterFile(existing);
			this.recordLocalChapterDeleted(targetPath, delTs, currentDiskDigest, 'cloud-trash');
			this.deleteBaseline(targetPath);
			return { appliedPath: targetPath };
		}

		if (action === 'keep-local') {
			const existing = this.app.vault.getAbstractFileByPath(targetPath);
			if (existing instanceof TFile) {
				const localRaw = await this.app.vault.read(existing);
				const localDigest = await sha256Hex(normalizeText(localRaw));
				if (options?.deletedEntry || !entry.objectKey) {
					// 远端已删除但用户选择保留本地：重新上传本地快照覆写远端墓碑
					this.clearLocalChapterDeleted(targetPath);
					await this.cloudSnapshotService.saveSnapshot(targetPath, localRaw);
					await this.cloudSnapshotService.flushPendingRecentIndex();
					return { appliedPath: targetPath };
				}
				const prev = this.getBaseline(targetPath);
				this.setBaseline(targetPath, localDigest, entry.ts, {
					source: 'local-upload',
					syncedAncestors: normalizeDigestList([entry.digest], entry.baseDigests, prev?.syncedAncestors),
				});
			} else {
				// 本地已删、云端有新改动，用户选择坚持删除：更新本机删除时间并推送最新墓碑到云端
				const nextDelTs = Math.max(this.now(), entry.ts + 1);
				this.recordLocalChapterDeleted(targetPath, nextDelTs, entry.digest);
				this.deleteBaseline(targetPath);
				await this.cloudSnapshotService.recordDeletedChaptersInIndex([{
					path: targetPath,
					deletedAt: nextDelTs,
					deletedDigest: entry.digest,
				}]);
			}
			return { appliedPath: null };
		}

		if (!entry.objectKey) {
			return { appliedPath: null };
		}

		const content = await this.cloudSnapshotService.readSnapshotByObjectKey(
			entry.objectKey,
			entry.digest
		);

		if (action === 'save-copy') {
			await this.ensureParentFolders(targetPath);
			const copyPath = this.resolveNonCollidingCopyPath(targetPath);
			await this.app.vault.create(copyPath, content);
			return { appliedPath: copyPath };
		}

		await this.ensureParentFolders(targetPath);
		const existing = this.app.vault.getAbstractFileByPath(targetPath);
		if (existing instanceof TFile && options?.expectedLocalDigest) {
			// Verify no concurrent edit arrived in open editor buffer or on disk while downloading
			const currentDiskRaw = await this.app.vault.read(existing);
			const currentDiskNormalized = normalizeText(currentDiskRaw);
			const currentDiskDigest = await sha256Hex(currentDiskNormalized);
			if (currentDiskDigest !== options.expectedLocalDigest) {
				return { appliedPath: null, conflicted: true };
			}

			await this.cloudSnapshotService.markChapterSyncedFromCloud(targetPath, content, entry.ts);
			if (typeof this.app.vault.process === 'function') {
				let abortedByConcurrentEdit = false;
				await this.app.vault.process(existing, (diskData) => {
					if (normalizeText(diskData) !== currentDiskNormalized) {
						abortedByConcurrentEdit = true;
						return diskData;
					}
					return content;
				});
				if (abortedByConcurrentEdit) {
					return { appliedPath: null, conflicted: true };
				}
			} else {
				await this.app.vault.modify(existing, content);
			}
		} else {
			await this.cloudSnapshotService.markChapterSyncedFromCloud(targetPath, content, entry.ts);
			if (existing instanceof TFile) {
				await this.app.vault.modify(existing, content);
			} else {
				this.onBeforeCreateChapter?.(targetPath);
				await this.app.vault.create(targetPath, content);
			}
		}
		this.clearLocalChapterDeleted(targetPath);
		this.setBaseline(targetPath, entry.digest, entry.ts, {
			source: 'cloud-sync',
			syncedAncestors: normalizeDigestList([entry.digest], entry.baseDigests),
		});
		return { appliedPath: targetPath };
	}

	public async syncLatestChapters(options?: {
		autoApplySafe?: boolean;
	}): Promise<CloudRelaySyncResult> {
		if (this.inFlightSync) {
			return this.inFlightSync;
		}

		const task = (async (): Promise<CloudRelaySyncResult> => {
			const items = await this.checkRecentChapters();
			const autoApplied: CloudRecentChapterEntry[] = [];
			const autoDeleted: CloudDeletedChapterEntry[] = [];
			const conflicts: CloudRelayCheckItem[] = [];
			const errors: Array<{ path: string; error: string }> = [];
			let upToDateCount = 0;

			for (const item of items) {
				if (item.status === 'up-to-date') {
					upToDateCount += 1;
					continue;
				}
				if (item.status === 'conflict') {
					conflicts.push(item);
					continue;
				}
				if (options?.autoApplySafe) {
					try {
						if (item.status === 'auto-deletable' && item.deletedEntry) {
							const trashRes = await this.applyCloudEntry(item.entry, 'trash-local', {
								expectedLocalDigest: item.localDigest,
								deletedEntry: item.deletedEntry,
							});
							if (trashRes.conflicted) {
								conflicts.push({
									...item,
									status: 'conflict',
									conflictReason: 'deleted-remotely-modified-locally',
								});
							} else if (trashRes.appliedPath) {
								autoDeleted.push(item.deletedEntry);
							}
							continue;
						}
						const applyRes = await this.applyCloudEntry(
							item.entry,
							'overwrite',
							item.status === 'auto-updatable' ? { expectedLocalDigest: item.localDigest } : undefined
						);
						if (applyRes.conflicted) {
							conflicts.push({ ...item, status: 'conflict', conflictReason: 'both-modified' });
						} else {
							autoApplied.push(item.entry);
						}
					} catch (err) {
						errors.push({
							path: item.entry.path,
							error: err instanceof Error ? err.message : String(err),
						});
					}
				}
			}

			// 低频顺手清理超过宽限期的已删章节云端快照（内部带 6h 冷却，不阻塞同步）
			if (typeof this.cloudSnapshotService.pruneExpiredDeletedSnapshots === 'function') {
				void this.cloudSnapshotService.pruneExpiredDeletedSnapshots().catch(err => {
					Logger.warn('[CloudChapterRelayService] Background expired tombstone prune failed:', err);
				});
			}

			return {
				checked: items.length,
				autoApplied,
				autoDeleted,
				conflicts,
				upToDateCount,
				errors,
			};
		})();

		this.inFlightSync = task;
		try {
			return await task;
		} finally {
			if (this.inFlightSync === task) {
				this.inFlightSync = null;
			}
		}
	}

	public async maybeRunAutoSync(options?: {
		force?: boolean;
		onResult?: (res: CloudRelaySyncResult) => void;
	}): Promise<CloudRelaySyncResult | null> {
		if (this.isDestroyed) return null;
		if (!this.isAutoSyncEnabled()) return null;
		if (this.getSnapshotSettings()?.provider !== 'cloud-s3') return null;
		if (!this.cloudSnapshotService.getAvailability().ok) return null;

		const nowMs = this.now();
		if (!options?.force && nowMs - this.lastAutoSyncTs < AUTO_SYNC_COOLDOWN_MS) {
			return null;
		}
		this.lastAutoSyncTs = nowMs;

		try {
			const res = await this.syncLatestChapters({ autoApplySafe: true });
			options?.onResult?.(res);
			return res;
		} catch (err) {
			Logger.warn('[CloudChapterRelayService] Auto sync failed:', err);
			return null;
		}
	}

	public destroy(): void {
		this.isDestroyed = true;
	}
}
