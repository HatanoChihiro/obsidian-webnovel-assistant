import { requestUrl, type App, type RequestUrlParam, type RequestUrlResponse } from 'obsidian';
import { cloudHttpRequest, type CloudHttpRetryOptions } from './cloud/cloudHttpRequest';
import type { FastNoteSyncSnapshotSettings } from '../types/settings';
import { Logger } from '../utils/Logger';

export interface FastNoteSyncResolvedConfig {
	serverUrl: string;
	vaultName: string;
	apiToken: string;
}

export interface FastNoteSyncHistoryMeta {
	key: number;
	path: string;
	ts: number;
	size?: number;
}

export interface FastNoteSyncConnectionResult {
	ok: boolean;
	error?: string;
}

export interface DetectedFastNoteSyncConfig {
	serverUrl?: string;
	vaultName?: string;
	apiToken?: string;
}

export type FastNoteSyncRequester = (
	params: RequestUrlParam
) => Promise<Pick<RequestUrlResponse, 'status' | 'text' | 'json'>>;

const MAX_CONTENT_CACHE_SIZE = 60;
const PAGE_SIZE = 50;
const MAX_PAGINATION_REQUESTS = 10;
const CANDIDATE_PLUGIN_IDS = ['fast-note-sync', 'obsidian-fast-note-sync'];

/**
 * 规范化 Fast Note Sync 服务端地址，确保为合法 http/https 且无末尾斜杠
 */
export function normalizeFastNoteSyncServerUrl(rawUrl: string): string | null {
	const trimmed = rawUrl.trim();
	if (!trimmed) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
			return null;
		}
		return parsed.toString().replace(/\/+$/, '');
	} catch {
		return null;
	}
}

/**
 * 将设置解析为可直接发起请求的完整配置
 */
export function resolveFastNoteSyncConfig(
	settings: FastNoteSyncSnapshotSettings | undefined,
	defaultVaultName: string,
	secretApiToken?: string
): FastNoteSyncResolvedConfig | null {
	if (!settings) return null;
	const serverUrl = normalizeFastNoteSyncServerUrl(settings.serverUrl ?? '');
	const apiToken = (secretApiToken ?? '').trim() || (settings.apiToken ?? '').trim();
	const vaultName = (settings.vaultName ?? '').trim() || defaultVaultName.trim();
	if (!serverUrl || !apiToken || !vaultName) {
		return null;
	}
	return { serverUrl, vaultName, apiToken };
}

function readFirstNonEmptyString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
	for (const key of keys) {
		const val = record[key];
		if (typeof val === 'string' && val.trim().length > 0) {
			return val.trim();
		}
	}
	return undefined;
}

/**
 * 安全探测当前 Obsidian 库中已安装的 Fast Note Sync 插件设置
 */
export function detectInstalledFastNoteSyncConfig(app: App): DetectedFastNoteSyncConfig | null {
	const appWithPlugins = app as unknown as {
		plugins?: {
			plugins?: Record<string, unknown>;
			getPlugin?: (id: string) => unknown;
		};
	};

	const pluginsObj = appWithPlugins.plugins;
	if (!pluginsObj || typeof pluginsObj !== 'object') {
		return null;
	}

	let targetPlugin: unknown = null;
	for (const id of CANDIDATE_PLUGIN_IDS) {
		if (typeof pluginsObj.getPlugin === 'function') {
			targetPlugin = pluginsObj.getPlugin(id);
			if (targetPlugin) break;
		}
		if (pluginsObj.plugins && typeof pluginsObj.plugins === 'object' && id in pluginsObj.plugins) {
			targetPlugin = pluginsObj.plugins[id];
			if (targetPlugin) break;
		}
	}

	if (!targetPlugin || typeof targetPlugin !== 'object') {
		return null;
	}

	const pluginRecord = targetPlugin as Record<string, unknown>;
	const rawSettings = pluginRecord.settings;
	if (!rawSettings || typeof rawSettings !== 'object') {
		return null;
	}

	const settingsRecord = rawSettings as Record<string, unknown>;
	const serverUrl = readFirstNonEmptyString(settingsRecord, [
		'api',
		'serverUrl',
		'server',
		'apiUrl',
		'url',
		'endpoint',
		'baseUrl'
	]);
	const apiToken = readFirstNonEmptyString(settingsRecord, [
		'apiToken',
		'token',
		'authToken',
		'accessToken'
	]);
	const vaultName = readFirstNonEmptyString(settingsRecord, [
		'vault',
		'vaultName',
		'remoteVault'
	]);

	if (!serverUrl && !apiToken && !vaultName) {
		return null;
	}

	return {
		...(serverUrl ? { serverUrl } : {}),
		...(vaultName ? { vaultName } : {}),
		...(apiToken ? { apiToken } : {})
	};
}

function parseTimestampMs(raw: unknown): number {
	if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
		// 兼容秒级时间戳与毫秒级时间戳
		return raw < 1e12 ? Math.trunc(raw * 1000) : Math.trunc(raw);
	}
	if (typeof raw === 'string' && raw.trim().length > 0) {
		const numeric = Number(raw.trim());
		if (Number.isFinite(numeric) && numeric > 0) {
			return numeric < 1e12 ? Math.trunc(numeric * 1000) : Math.trunc(numeric);
		}
		const parsed = Date.parse(raw.trim());
		if (Number.isFinite(parsed) && parsed > 0) {
			return parsed;
		}
	}
	return 0;
}

function parsePositiveId(raw: unknown): number | null {
	const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
	if (Number.isSafeInteger(num) && num > 0) {
		return num;
	}
	return null;
}

interface ParsedEnvelope {
	data: unknown;
}

function parseEnvelope(response: Pick<RequestUrlResponse, 'status' | 'text' | 'json'>): ParsedEnvelope {
	if (response.status < 200 || response.status >= 300) {
		throw new Error(`Fast Note Sync HTTP ${response.status}`);
	}

	let body: unknown = response.json;
	if (body === undefined && typeof response.text === 'string' && response.text.trim().length > 0) {
		try {
			body = JSON.parse(response.text) as unknown;
		} catch {
			throw new Error('Fast Note Sync returned invalid JSON');
		}
	}

	if (!body || typeof body !== 'object') {
		throw new Error('Fast Note Sync returned empty response');
	}

	const rec = body as Record<string, unknown>;
	if ('code' in rec) {
		const code = rec.code;
		// fast-note-sync-service 标准响应: code === 1（或部分代理/版本使用 0 / 200）表示成功
		const isSuccess = code === 1 || code === 0 || code === 200 || code === true;
		if (!isSuccess) {
			const msg = typeof rec.msg === 'string' && rec.msg.trim().length > 0
				? rec.msg.trim()
				: typeof rec.message === 'string' && rec.message.trim().length > 0
					? rec.message.trim()
					: `API error code ${String(code)}`;
			throw new Error(msg);
		}
		return { data: rec.data };
	}

	return { data: body };
}

export class FastNoteSyncSnapshotClient {
	private requester: FastNoteSyncRequester;
	private retryOptions: Pick<CloudHttpRetryOptions, 'timeoutMs' | 'maxRetries' | 'baseDelayMs'>;
	private contentCache = new Map<string, string>();

	constructor(
		requester?: FastNoteSyncRequester,
		retryOptions?: Pick<CloudHttpRetryOptions, 'timeoutMs' | 'maxRetries' | 'baseDelayMs'>
	) {
		this.requester = requester ?? ((params) => requestUrl(params));
		this.retryOptions = {
			timeoutMs: retryOptions?.timeoutMs,
			maxRetries: retryOptions?.maxRetries ?? (requester ? 0 : 2),
			baseDelayMs: retryOptions?.baseDelayMs,
		};
	}

	public clearCache(): void {
		this.contentCache.clear();
	}

	private buildCacheKey(config: FastNoteSyncResolvedConfig, historyId: number): string {
		return `${config.serverUrl}|${config.vaultName}|${historyId}`;
	}

	private setCachedContent(config: FastNoteSyncResolvedConfig, historyId: number, content: string): void {
		const cacheKey = this.buildCacheKey(config, historyId);
		if (this.contentCache.has(cacheKey)) {
			this.contentCache.delete(cacheKey);
		}
		this.contentCache.set(cacheKey, content);
		while (this.contentCache.size > MAX_CONTENT_CACHE_SIZE) {
			const oldestKey = this.contentCache.keys().next().value;
			if (oldestKey === undefined) break;
			this.contentCache.delete(oldestKey);
		}
	}

	private getHeaders(config: FastNoteSyncResolvedConfig): Record<string, string> {
		return {
			token: config.apiToken,
			Authorization: `Bearer ${config.apiToken}`,
			'X-Client': 'ObsidianPlugin',
			'X-Client-Name': 'Obsidian'
		};
	}

	public async listHistories(
		config: FastNoteSyncResolvedConfig,
		path: string,
		limit = 200
	): Promise<FastNoteSyncHistoryMeta[]> {
		const boundedLimit = Math.max(1, Math.min(limit, 500));
		const collected: FastNoteSyncHistoryMeta[] = [];
		const seenIds = new Set<number>();
		let page = 1;
		const maxPages = Math.min(MAX_PAGINATION_REQUESTS, Math.max(1, Math.ceil(boundedLimit / 10)));

		while (collected.length < boundedLimit && page <= maxPages) {
			const pageSize = Math.min(PAGE_SIZE, boundedLimit - collected.length);
			const query = new URLSearchParams({
				vault: config.vaultName,
				path,
				page: String(page),
				pageSize: String(pageSize)
			});
			const url = `${config.serverUrl}/api/note/histories?${query.toString()}`;
			const response = await cloudHttpRequest(this.requester, {
				url,
				method: 'GET',
				headers: this.getHeaders(config),
				throw: false
			}, this.retryOptions);

			let data: unknown;
			try {
				data = parseEnvelope(response).data;
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				// 笔记在云端尚未生成历史或旧路径已重命名/不存在时视为空列表，不中断同章其他路径查询
				if (response.status === 404 || /not\s*found|不存在|no\s*history/i.test(msg)) {
					break;
				}
				throw err;
			}
			if (!data) {
				break;
			}

			let rawList: unknown[] = [];
			let total: number | undefined;
			if (Array.isArray(data)) {
				rawList = data;
			} else if (typeof data === 'object') {
				const dataRec = data as Record<string, unknown>;
				if (Array.isArray(dataRec.list)) {
					rawList = dataRec.list;
				} else if (Array.isArray(dataRec.items)) {
					rawList = dataRec.items;
				} else if (Array.isArray(dataRec.records)) {
					rawList = dataRec.records;
				}
				const pager = dataRec.pager && typeof dataRec.pager === 'object'
					? (dataRec.pager as Record<string, unknown>)
					: null;
				const rawTotal = dataRec.total ?? dataRec.totalRows ?? pager?.totalRows ?? pager?.total;
				if (typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal >= 0) {
					total = rawTotal;
				}
			}

			if (rawList.length === 0) {
				break;
			}

			let addedOnThisPage = 0;
			for (const entry of rawList) {
				if (!entry || typeof entry !== 'object') continue;
				const rec = entry as Record<string, unknown>;
				const id = parsePositiveId(rec.id ?? rec.historyId);
				if (id === null || seenIds.has(id)) continue;
				seenIds.add(id);

				const entryPath = typeof rec.path === 'string' && rec.path.trim().length > 0 ? rec.path : path;
				const ts = parseTimestampMs(
					rec.createdAt ??
					rec.updatedAt ??
					rec.created_at ??
					rec.updated_at ??
					rec.createTime ??
					rec.updateTime ??
					rec.createdTime ??
					rec.updatedTime ??
					rec.ts ??
					rec.mtime ??
					rec.ctime ??
					rec.time
				);
				let size: number | undefined;
				if (typeof rec.content === 'string') {
					size = rec.content.length;
					this.setCachedContent(config, id, rec.content);
				} else if (typeof rec.size === 'number' && Number.isFinite(rec.size) && rec.size >= 0) {
					size = rec.size;
				}

				collected.push({ key: id, path: entryPath, ts, size });
				addedOnThisPage++;
				if (collected.length >= boundedLimit) {
					break;
				}
			}

			// 若整页都是重复 ID 说明服务端未翻页或已到末尾
			if (addedOnThisPage === 0) {
				break;
			}
			if (total !== undefined && collected.length >= total) {
				break;
			}
			if (total === undefined && rawList.length < pageSize) {
				break;
			}
			page++;
		}

		collected.sort((a, b) => {
			if (b.ts !== a.ts) return b.ts - a.ts;
			return b.key - a.key;
		});

		return collected.slice(0, boundedLimit);
	}

	public async getHistoryContent(
		config: FastNoteSyncResolvedConfig,
		historyId: number
	): Promise<string> {
		if (!Number.isSafeInteger(historyId) || historyId <= 0) {
			throw new Error(`Invalid Fast Note Sync history ID: ${historyId}`);
		}

		const cacheKey = this.buildCacheKey(config, historyId);
		const cached = this.contentCache.get(cacheKey);
		if (cached !== undefined) {
			return cached;
		}

		const query = new URLSearchParams({
			id: String(historyId),
			vault: config.vaultName
		});
		const url = `${config.serverUrl}/api/note/history?${query.toString()}`;
		const response = await cloudHttpRequest(this.requester, {
			url,
			method: 'GET',
			headers: this.getHeaders(config),
			throw: false
		}, this.retryOptions);

		const { data } = parseEnvelope(response);
		if (typeof data === 'string') {
			this.setCachedContent(config, historyId, data);
			return data;
		}
		if (data && typeof data === 'object') {
			const rec = data as Record<string, unknown>;
			const content = typeof rec.content === 'string'
				? rec.content
				: typeof rec.data === 'string'
					? rec.data
					: undefined;
			if (content !== undefined) {
				this.setCachedContent(config, historyId, content);
				return content;
			}
		}

		throw new Error(`Fast Note Sync history ${historyId} returned missing content`);
	}

	public async testConnection(
		config: FastNoteSyncResolvedConfig,
		samplePath = '__connection_test__.md'
	): Promise<FastNoteSyncConnectionResult> {
		try {
			const effectivePath = samplePath.trim() || '__connection_test__.md';
			const query = new URLSearchParams({
				vault: config.vaultName,
				path: effectivePath,
				page: '1',
				pageSize: '1'
			});
			const url = `${config.serverUrl}/api/note/histories?${query.toString()}`;
			const response = await cloudHttpRequest(this.requester, {
				url,
				method: 'GET',
				headers: this.getHeaders(config),
				throw: false
			}, this.retryOptions);
			parseEnvelope(response);
			return { ok: true };
		} catch (err) {
			Logger.warn('[FastNoteSyncSnapshotClient] Connection test failed:', err);
			return {
				ok: false,
				error: err instanceof Error ? err.message : String(err)
			};
		}
	}
}
