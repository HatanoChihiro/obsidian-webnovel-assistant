import { TFile, type App } from 'obsidian';
import type {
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

const MAX_BASELINE_ENTRIES = 200;
const AUTO_SYNC_COOLDOWN_MS = 60_000;

interface ObsidianAppLocalStorageLike {
	loadLocalStorage?: (key: string) => unknown;
	saveLocalStorage?: (key: string, value: unknown) => void;
}

export interface RelayBaselineEntry {
	digest: string;
	ts: number;
	syncedAt: number;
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
						result[k] = { digest: rec.digest, ts: rec.ts, syncedAt: rec.syncedAt };
					}
				}
			}
			return result;
		} catch {
			return {};
		}
	}

	public getBaseline(path: string): RelayBaselineEntry | null {
		return this.loadBaselines()[path] ?? null;
	}

	public setBaseline(path: string, digest: string, ts: number): void {
		const all = this.loadBaselines();
		all[path] = {
			digest: digest.toLowerCase(),
			ts,
			syncedAt: this.now(),
		};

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
		const entries = await this.cloudSnapshotService.readRecentChaptersIndex();
		const configDir = this.app.vault?.configDir;
		const items: CloudRelayCheckItem[] = [];

		for (const entry of entries) {
			const validation = validateRelayChapterPath(entry.path, configDir);
			if (!validation.ok) {
				Logger.warn(`[CloudChapterRelayService] Skipping unsafe relay path: ${entry.path}`);
				continue;
			}
			const existing = this.app.vault.getAbstractFileByPath(validation.path);
			if (!existing) {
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
			const baseline = this.getBaseline(validation.path);

			let status: CloudRelayCheckItem['status'];
			if (localDigest === entry.digest.toLowerCase()) {
				status = 'up-to-date';
			} else if (baseline && baseline.digest === localDigest) {
				status = entry.ts > baseline.ts ? 'auto-updatable' : 'up-to-date';
			} else {
				status = 'conflict';
			}

			items.push({
				entry: { ...entry, path: validation.path },
				status,
				localExists: true,
				localDigest,
				localCharCount: localNormalized.length,
			});
		}

		return items;
	}

	public async applyCloudEntry(
		entry: CloudRecentChapterEntry,
		action: 'overwrite' | 'save-copy' | 'keep-local',
		options?: { expectedLocalDigest?: string }
	): Promise<{ appliedPath: string | null; conflicted?: boolean }> {
		const validation = validateRelayChapterPath(entry.path, this.app.vault?.configDir);
		if (!validation.ok) {
			throw new Error(`Invalid relay path: ${validation.reason}`);
		}
		const targetPath = validation.path;

		if (action === 'keep-local') {
			const existing = this.app.vault.getAbstractFileByPath(targetPath);
			if (existing instanceof TFile) {
				const localRaw = await this.app.vault.read(existing);
				const localDigest = await sha256Hex(normalizeText(localRaw));
				this.setBaseline(targetPath, localDigest, entry.ts);
			}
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

			await this.cloudSnapshotService.markChapterSyncedFromCloud(targetPath, content);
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
			await this.cloudSnapshotService.markChapterSyncedFromCloud(targetPath, content);
			if (existing instanceof TFile) {
				await this.app.vault.modify(existing, content);
			} else {
				this.onBeforeCreateChapter?.(targetPath);
				await this.app.vault.create(targetPath, content);
			}
		}
		this.setBaseline(targetPath, entry.digest, entry.ts);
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
						const applyRes = await this.applyCloudEntry(
							item.entry,
							'overwrite',
							item.status === 'auto-updatable' ? { expectedLocalDigest: item.localDigest } : undefined
						);
						if (applyRes.conflicted) {
							conflicts.push({ ...item, status: 'conflict' });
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

			return {
				checked: items.length,
				autoApplied,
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
