import { requestUrl, type RequestUrlParam } from 'obsidian';
import {
	DEFAULT_OFFICIAL_CLOUD_API_BASE_URL,
	OFFICIAL_CLOUD_SITE_BASE_URL,
	type CloudConnectionResult,
	type CloudListResult,
	type CloudObjectMeta,
	type OfficialCloudAccountStatusDto,
} from '../../types/cloudSnapshot';
import { toArrayBuffer } from './CloudCryptoHelper';
import type { CloudHttpRequester, CloudStorageAdapter } from './CloudStorageAdapter';
import type { LocalCredentialStore } from './LocalCredentialStore';
import { cloudHttpRequest, type CloudHttpRetryOptions } from './cloudHttpRequest';

export const OFFICIAL_CLOUD_DELETE_BATCH_SIZE = 100;

const OFFICIAL_VAULT_PREFIX_RE = /^[A-Za-z0-9_-]{1,64}$/;
const textEncoder = new TextEncoder();

/**
 * 按 credentialStore + apiBaseUrl 隔离的 single-flight refresh 表：
 * 后端每次 /auth/refresh 都会轮换 refreshToken，并发遇到 401 TOKEN_EXPIRED 必须共用同一个刷新 Promise。
 */
const activeRefreshFlights = new WeakMap<LocalCredentialStore, Map<string, Promise<string>>>();

export class OfficialCloudError extends Error {
	public readonly status: number;
	public readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.name = 'OfficialCloudError';
		this.status = status;
		this.code = code;
	}
}

export function normalizeOfficialApiBaseUrl(raw?: string): string {
	const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
	return trimmed || DEFAULT_OFFICIAL_CLOUD_API_BASE_URL;
}

export function normalizeOfficialVaultPrefix(
	raw: string
): { ok: true; prefix: string } | { ok: false; reason: string } {
	const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
	if (!cleaned) {
		return { ok: true, prefix: '' };
	}
	if (!OFFICIAL_VAULT_PREFIX_RE.test(cleaned)) {
		return {
			ok: false,
			reason: 'Koinu Cloud vault prefix must be 1-64 characters using only letters, digits, hyphens, or underscores',
		};
	}
	return { ok: true, prefix: cleaned };
}

export function getOfficialCloudUrls(locale: string): {
	intro: string;
	privacy: string;
	account: string;
} {
	const lang = locale.toLowerCase().startsWith('zh') ? 'zh' : 'en';
	return {
		intro: `${OFFICIAL_CLOUD_SITE_BASE_URL}/${lang}/webnovel/`,
		privacy: `${OFFICIAL_CLOUD_SITE_BASE_URL}/${lang}/webnovel/privacy/`,
		account: `${OFFICIAL_CLOUD_SITE_BASE_URL}/${lang}/account/`,
	};
}

function readResponseHeader(
	headers: Record<string, string> | undefined,
	targetName: string
): string | undefined {
	if (!headers) return undefined;
	const lower = targetName.toLowerCase();
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === lower) {
			return v;
		}
	}
	return undefined;
}

function parseApiError(text: string | undefined, status: number): { code: string; message: string } {
	if (text) {
		try {
			const parsed: unknown = JSON.parse(text);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				const errObj = (parsed as Record<string, unknown>).error;
				if (errObj && typeof errObj === 'object' && !Array.isArray(errObj)) {
					const rec = errObj as Record<string, unknown>;
					const code = typeof rec.code === 'string' && rec.code ? rec.code : 'INTERNAL_ERROR';
					const message =
						typeof rec.message === 'string' && rec.message
							? rec.message
							: `Koinu Cloud error (${status})`;
					return { code, message };
				}
			}
		} catch {
			// 非 JSON 错误体按状态码兜底
		}
	}
	if (status === 401) return { code: 'UNAUTHORIZED', message: 'Authentication required' };
	if (status === 404) return { code: 'NOT_FOUND', message: 'Resource not found' };
	if (status === 429) return { code: 'RATE_LIMITED', message: 'Too many requests' };
	return { code: 'INTERNAL_ERROR', message: `HTTP ${status}` };
}

function parseJsonResponse<T>(text: string | undefined, action: string): T {
	if (!text || text.trim().length === 0) {
		throw new OfficialCloudError(500, 'INTERNAL_ERROR', `Empty response body from ${action}`);
	}
	try {
		return JSON.parse(text) as T;
	} catch {
		throw new OfficialCloudError(500, 'INTERNAL_ERROR', `Malformed JSON response from ${action}`);
	}
}

export interface OfficialCloudAdapterOptions {
	apiBaseUrl?: string;
	prefix?: string;
	credentialStore: LocalCredentialStore;
	requester?: CloudHttpRequester;
	retryOptions?: Pick<CloudHttpRetryOptions, 'timeoutMs' | 'maxRetries' | 'baseDelayMs'>;
	onStatusUpdated?: (status: OfficialCloudAccountStatusDto) => void;
	onUsageUpdated?: (usedBytes: number, quotaBytes?: number) => void;
}

interface SignPutResponse {
	url: string;
	headers: Record<string, string>;
	expiresIn: number;
}

interface ConfirmPutResponse {
	ok: true;
	key: string;
	size: number;
	etag: string;
	usedBytes: number;
	quotaBytes: number;
}

interface SignGetResponse {
	url: string;
	expiresIn: number;
}

interface DeleteResponse {
	ok: true;
	deletedCount: number;
	usedBytes: number;
}

interface ExchangeResponse {
	accessToken: string;
	refreshToken: string;
	uid: string;
	scope: string;
	account: OfficialCloudAccountStatusDto;
}

interface RedeemResponse {
	productId: string;
	sku: string;
	addedDays: number;
	account: OfficialCloudAccountStatusDto;
}

export class OfficialCloudStorageAdapter implements CloudStorageAdapter {
	private apiBaseUrl: string;
	private prefix: string;
	private credentialStore: LocalCredentialStore;
	private requester: CloudHttpRequester;
	private retryOptions: Pick<CloudHttpRetryOptions, 'timeoutMs' | 'maxRetries' | 'baseDelayMs'>;
	private onStatusUpdated?: (status: OfficialCloudAccountStatusDto) => void;
	private onUsageUpdated?: (usedBytes: number, quotaBytes?: number) => void;

	constructor(options: OfficialCloudAdapterOptions) {
		this.apiBaseUrl = normalizeOfficialApiBaseUrl(options.apiBaseUrl);
		const normalized = normalizeOfficialVaultPrefix(options.prefix ?? '');
		this.prefix = normalized.ok ? normalized.prefix : '';
		this.credentialStore = options.credentialStore;
		this.requester = options.requester ?? (params => requestUrl(params));
		this.retryOptions = {
			timeoutMs: options.retryOptions?.timeoutMs,
			maxRetries: options.retryOptions?.maxRetries ?? (options.requester ? 0 : 2),
			baseDelayMs: options.retryOptions?.baseDelayMs,
		};
		this.onStatusUpdated = options.onStatusUpdated;
		this.onUsageUpdated = options.onUsageUpdated;
	}

	private sendHttp(params: RequestUrlParam, retryable?: boolean): ReturnType<CloudHttpRequester> {
		return cloudHttpRequest(this.requester, params, {
			...this.retryOptions,
			...(retryable !== undefined ? { retryable } : {}),
		});
	}

	public buildFullKey(relativeKey: string): string {
		const clean = relativeKey.replace(/^\/+/, '').replace(/\/+/g, '/');
		if (!this.prefix) return clean;
		if (!clean) return `${this.prefix}/`;
		return `${this.prefix}/${clean}`;
	}

	public stripPrefix(fullKey: string): string {
		if (!this.prefix) return fullKey;
		const prefixWithSlash = `${this.prefix}/`;
		if (fullKey.startsWith(prefixWithSlash)) {
			return fullKey.slice(prefixWithSlash.length);
		}
		return fullKey;
	}

	private getRefreshFlightMap(): Map<string, Promise<string>> {
		let map = activeRefreshFlights.get(this.credentialStore);
		if (!map) {
			map = new Map<string, Promise<string>>();
			activeRefreshFlights.set(this.credentialStore, map);
		}
		return map;
	}

	private async refreshAccessToken(): Promise<string> {
		const flightMap = this.getRefreshFlightMap();
		const existing = flightMap.get(this.apiBaseUrl);
		if (existing) {
			return existing;
		}

		const promise = (async (): Promise<string> => {
			const creds = this.credentialStore.getOfficialCloudCredentials();
			if (!creds.refreshToken || !creds.deviceId) {
				this.credentialStore.clearOfficialCloudSession();
				throw new OfficialCloudError(401, 'UNAUTHORIZED', 'Session expired. Please sign in again.');
			}

			const response = await this.sendHttp({
				url: `${this.apiBaseUrl}/auth/refresh`,
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					refreshToken: creds.refreshToken,
					deviceId: creds.deviceId,
				}),
				throw: false,
			}, false);

			if (response.status < 200 || response.status >= 300) {
				const parsed = parseApiError(response.text, response.status);
				if (response.status === 401 || response.status === 403) {
					this.credentialStore.clearOfficialCloudSession();
					throw new OfficialCloudError(response.status, parsed.code || 'UNAUTHORIZED', parsed.message);
				}
				throw new OfficialCloudError(response.status, parsed.code, parsed.message);
			}

			const data = parseJsonResponse<{ accessToken: string; refreshToken: string }>(
				response.text,
				'/auth/refresh'
			);
			if (!data.accessToken || !data.refreshToken) {
				this.credentialStore.clearOfficialCloudSession();
				throw new OfficialCloudError(401, 'UNAUTHORIZED', 'Invalid token refresh response');
			}

			this.credentialStore.saveOfficialCloudCredentials({
				accessToken: data.accessToken,
				refreshToken: data.refreshToken,
			});
			return data.accessToken;
		})();

		flightMap.set(this.apiBaseUrl, promise);
		try {
			return await promise;
		} finally {
			if (flightMap.get(this.apiBaseUrl) === promise) {
				flightMap.delete(this.apiBaseUrl);
			}
		}
	}

	private async apiJsonRequest<T>(
		path: string,
		options: {
			method: 'GET' | 'POST';
			body?: unknown;
			auth?: boolean;
			allowRetry?: boolean;
		}
	): Promise<T> {
		const needsAuth = options.auth !== false;
		const allowRetry = options.allowRetry !== false;

		const headers: Record<string, string> = {};
		if (options.body !== undefined) {
			headers['content-type'] = 'application/json';
		}

		if (needsAuth) {
			const creds = this.credentialStore.getOfficialCloudCredentials();
			if (!creds.accessToken) {
				throw new OfficialCloudError(401, 'UNAUTHORIZED', 'Koinu Cloud account is not signed in');
			}
			headers.authorization = `Bearer ${creds.accessToken}`;
		}

		const params: RequestUrlParam = {
			url: `${this.apiBaseUrl}${path}`,
			method: options.method,
			headers,
			throw: false,
		};
		if (options.body !== undefined) {
			params.body = JSON.stringify(options.body);
		}

		const response = await this.sendHttp(params);
		if (response.status >= 200 && response.status < 300) {
			return parseJsonResponse<T>(response.text, path);
		}

		const parsed = parseApiError(response.text, response.status);
		if (needsAuth && response.status === 401 && parsed.code === 'TOKEN_EXPIRED' && allowRetry) {
			await this.refreshAccessToken();
			return this.apiJsonRequest<T>(path, { ...options, allowRetry: false });
		}

		if (needsAuth && response.status === 401 && parsed.code === 'UNAUTHORIZED') {
			this.credentialStore.clearOfficialCloudSession();
		}

		throw new OfficialCloudError(response.status, parsed.code, parsed.message);
	}

	public async requestEmailOtp(
		email: string,
		locale: 'zh' | 'en'
	): Promise<{ ok: true; expiresInSeconds: number }> {
		return this.apiJsonRequest<{ ok: true; expiresInSeconds: number }>('/auth/otp/request', {
			method: 'POST',
			body: { email: email.trim().toLowerCase(), locale },
			auth: false,
		});
	}

	public async exchangeLogin(params: {
		code: string;
		deviceName: string;
		email?: string;
	}): Promise<{ uid: string; account: OfficialCloudAccountStatusDto }> {
		const deviceId = this.credentialStore.getOrCreateOfficialCloudDeviceId();
		const normalizedEmail = params.email?.trim().toLowerCase();
		const payload: Record<string, string> = {
			code: params.code.trim(),
			deviceId,
			deviceName: params.deviceName.trim() || 'Obsidian',
			scope: 'wna:storage',
		};
		if (normalizedEmail) {
			payload.email = normalizedEmail;
		}

		const res = await this.apiJsonRequest<ExchangeResponse>('/auth/exchange', {
			method: 'POST',
			body: payload,
			auth: false,
		});

		this.credentialStore.saveOfficialCloudCredentials({
			accessToken: res.accessToken,
			refreshToken: res.refreshToken,
			uid: res.uid,
			email: normalizedEmail || res.account.email || '',
			nickname: res.account.nickname ?? '',
			deviceId,
		});
		this.onStatusUpdated?.(res.account);
		return { uid: res.uid, account: res.account };
	}

	public async logout(): Promise<void> {
		try {
			const creds = this.credentialStore.getOfficialCloudCredentials();
			if (creds.accessToken) {
				await this.apiJsonRequest<{ ok: boolean }>('/auth/logout', {
					method: 'POST',
					auth: true,
					allowRetry: false,
				});
			}
		} catch {
			// 远端撤销失败（如令牌已失效）仍必须清理本机会话
		} finally {
			this.credentialStore.clearOfficialCloudSession();
		}
	}

	public async getAccountStatus(): Promise<OfficialCloudAccountStatusDto> {
		const status = await this.apiJsonRequest<OfficialCloudAccountStatusDto>('/wna/account/status', {
			method: 'GET',
			auth: true,
		});
		const current = this.credentialStore.getOfficialCloudCredentials();
		const nextNickname = status.nickname?.trim();
		const nextEmail = status.email?.trim();
		if (
			(nextNickname && nextNickname !== current.nickname) ||
			(nextEmail && nextEmail !== current.email)
		) {
			this.credentialStore.saveOfficialCloudCredentials({
				...(nextNickname ? { nickname: nextNickname } : {}),
				...(nextEmail ? { email: nextEmail } : {}),
			});
		}
		this.onStatusUpdated?.(status);
		return status;
	}

	public async redeemLicenseCode(licenseCode: string): Promise<RedeemResponse> {
		const res = await this.apiJsonRequest<RedeemResponse>('/billing/redeem', {
			method: 'POST',
			body: { licenseCode: licenseCode.trim() },
			auth: true,
		});
		this.onStatusUpdated?.(res.account);
		return res;
	}

	public async putObject(
		relativeKey: string,
		body: Uint8Array | string,
		contentType = 'application/octet-stream'
	): Promise<{ etag?: string }> {
		const fullKey = this.buildFullKey(relativeKey);
		const bytes = typeof body === 'string' ? textEncoder.encode(body) : body;
		const size = bytes.byteLength;

		const signed = await this.apiJsonRequest<SignPutResponse>('/wna/storage/sign-put', {
			method: 'POST',
			body: { key: fullKey, size, contentType },
			auth: true,
		});

		const putResponse = await this.sendHttp({
			url: signed.url,
			method: 'PUT',
			headers: signed.headers,
			body: toArrayBuffer(bytes),
			throw: false,
		});
		if (putResponse.status < 200 || putResponse.status >= 300) {
			throw new OfficialCloudError(
				putResponse.status,
				'INTERNAL_ERROR',
				`Direct upload failed (HTTP ${putResponse.status})`
			);
		}

		const rawEtag = readResponseHeader(putResponse.headers, 'etag')?.replace(/^"+|"+$/g, '');
		const confirmed = await this.apiJsonRequest<ConfirmPutResponse>('/wna/storage/confirm-put', {
			method: 'POST',
			body: {
				key: fullKey,
				size,
				...(rawEtag ? { etag: rawEtag } : {}),
			},
			auth: true,
		});

		this.onUsageUpdated?.(confirmed.usedBytes, confirmed.quotaBytes);
		const finalEtag = confirmed.etag || rawEtag;
		return finalEtag ? { etag: finalEtag } : {};
	}

	public async getObject(relativeKey: string): Promise<{ data: Uint8Array; etag?: string } | null> {
		const fullKey = this.buildFullKey(relativeKey);
		let signed: SignGetResponse;
		try {
			signed = await this.apiJsonRequest<SignGetResponse>('/wna/storage/sign-get', {
				method: 'POST',
				body: { key: fullKey },
				auth: true,
			});
		} catch (err) {
			if (err instanceof OfficialCloudError && err.status === 404) {
				return null;
			}
			throw err;
		}

		const getResponse = await this.sendHttp({
			url: signed.url,
			method: 'GET',
			throw: false,
		});
		if (getResponse.status === 404) {
			return null;
		}
		if (getResponse.status < 200 || getResponse.status >= 300) {
			throw new OfficialCloudError(
				getResponse.status,
				'INTERNAL_ERROR',
				`Direct download failed (HTTP ${getResponse.status})`
			);
		}

		const data = getResponse.arrayBuffer
			? new Uint8Array(getResponse.arrayBuffer)
			: textEncoder.encode(getResponse.text ?? '');
		const etag = readResponseHeader(getResponse.headers, 'etag')?.replace(/^"+|"+$/g, '');
		return etag ? { data, etag } : { data };
	}

	public async headObject(
		relativeKey: string
	): Promise<{ exists: boolean; size?: number; etag?: string; lastModified?: number }> {
		const fullKey = this.buildFullKey(relativeKey);
		return this.apiJsonRequest<{
			exists: boolean;
			size?: number;
			etag?: string;
			lastModified?: number;
		}>('/wna/storage/head', {
			method: 'POST',
			body: { key: fullKey },
			auth: true,
		});
	}

	public async listObjects(
		relativePrefix = '',
		options?: { maxKeys?: number; continuationToken?: string }
	): Promise<CloudListResult> {
		const fullPrefix = this.buildFullKey(relativePrefix);
		const body: Record<string, string | number> = {};
		if (fullPrefix) {
			body.prefix = fullPrefix;
		}
		if (options?.maxKeys && options.maxKeys > 0) {
			body.maxKeys = Math.floor(options.maxKeys);
		}
		if (options?.continuationToken) {
			body.continuationToken = options.continuationToken;
		}

		const result = await this.apiJsonRequest<CloudListResult>('/wna/storage/list', {
			method: 'POST',
			body,
			auth: true,
		});
		return {
			objects: result.objects.map(obj => ({
				...obj,
				key: this.stripPrefix(obj.key),
			})),
			isTruncated: result.isTruncated,
			...(result.nextContinuationToken ? { nextContinuationToken: result.nextContinuationToken } : {}),
		};
	}

	public async listAllObjects(relativePrefix = '', maxPages = 20): Promise<CloudObjectMeta[]> {
		const all: CloudObjectMeta[] = [];
		let continuationToken: string | undefined;
		let page = 0;

		while (page < maxPages) {
			page += 1;
			const result = await this.listObjects(relativePrefix, {
				maxKeys: 1000,
				...(continuationToken ? { continuationToken } : {}),
			});
			all.push(...result.objects);
			if (!result.isTruncated || !result.nextContinuationToken) {
				break;
			}
			continuationToken = result.nextContinuationToken;
		}

		return all;
	}

	public async deleteObject(relativeKey: string): Promise<void> {
		await this.deleteObjects([relativeKey]);
	}

	public async deleteObjects(relativeKeys: readonly string[]): Promise<void> {
		if (relativeKeys.length === 0) return;

		const uniqueFullKeys = Array.from(
			new Set(relativeKeys.map(key => this.buildFullKey(key)).filter(Boolean))
		);
		for (let i = 0; i < uniqueFullKeys.length; i += OFFICIAL_CLOUD_DELETE_BATCH_SIZE) {
			const batch = uniqueFullKeys.slice(i, i + OFFICIAL_CLOUD_DELETE_BATCH_SIZE);
			const res = await this.apiJsonRequest<DeleteResponse>('/wna/storage/delete', {
				method: 'POST',
				body: { keys: batch },
				auth: true,
			});
			this.onUsageUpdated?.(res.usedBytes);
		}
	}

	public async testConnection(): Promise<CloudConnectionResult> {
		try {
			const status = await this.getAccountStatus();
			if (status.status === 'expired') {
				return {
					ok: false,
					status: 403,
					code: 'PLAN_EXPIRED_HARD',
					error: 'Your Koinu Cloud grace period has ended.',
				};
			}
			return { ok: true, status: 200 };
		} catch (err) {
			if (err instanceof OfficialCloudError) {
				return {
					ok: false,
					status: err.status,
					code: err.code,
					error: err.message,
				};
			}
			return {
				ok: false,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	}
}
