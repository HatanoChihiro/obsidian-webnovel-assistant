import type { RequestUrlParam } from 'obsidian';

export const DEFAULT_CLOUD_HTTP_TIMEOUT_MS = 25000;
export const DEFAULT_CLOUD_SHUTDOWN_TIMEOUT_MS = 5000;
const MAX_RETRY_AFTER_MS = 3000;

export class CloudHttpTimeoutError extends Error {
	public readonly timeoutMs: number;

	constructor(timeoutMs: number, url?: string) {
		super(`Cloud HTTP request timed out after ${timeoutMs}ms${url ? ` (${url})` : ''}`);
		this.name = 'CloudHttpTimeoutError';
		this.timeoutMs = timeoutMs;
	}
}

export interface CloudHttpRetryOptions {
	timeoutMs?: number;
	maxRetries?: number;
	baseDelayMs?: number;
	retryable?: boolean;
	isAborted?: () => boolean;
}

const NON_TRANSIENT_BUSINESS_ERROR_CODES = new Set([
	'STORAGE_NOT_CONFIGURED',
	'QUOTA_EXCEEDED',
	'ACCOUNT_EXPIRED',
	'UNAUTHORIZED',
	'FORBIDDEN',
	'INVALID_TOKEN',
]);

function isNonTransientBusinessError(text?: string): boolean {
	if (!text) return false;
	for (const code of NON_TRANSIENT_BUSINESS_ERROR_CODES) {
		if (text.includes(code)) return true;
	}
	return false;
}

function isRetryableStatus(status: number, text?: string): boolean {
	if (status === 502 || status === 504) return true;
	if (status === 503 || status === 429) {
		return !isNonTransientBusinessError(text);
	}
	return false;
}

function parseRetryAfterMs(headers?: Record<string, string>): number | null {
	if (!headers) return null;
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === 'retry-after') {
			const seconds = Number(String(v).trim());
			if (Number.isFinite(seconds) && seconds > 0) {
				return Math.min(Math.round(seconds * 1000), MAX_RETRY_AFTER_MS);
			}
		}
	}
	return null;
}

function sleepMs(ms: number): Promise<void> {
	return new Promise<void>((resolve) => {
		window.setTimeout(resolve, ms);
	});
}

/**
 * Race a promise against a bounded timeout (cleared cleanly on settlement).
 * Resolves to `undefined` if the timeout expires first.
 */
export async function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
	let timer: number | null = null;
	const timeoutPromise = new Promise<undefined>((resolve) => {
		timer = window.setTimeout(() => resolve(undefined), Math.max(0, timeoutMs));
	});
	try {
		return await Promise.race([promise, timeoutPromise]);
	} finally {
		if (timer !== null) {
			window.clearTimeout(timer);
		}
	}
}

/**
 * Shared HTTP wrapper adding bounded timeout and transient retry/backoff
 * (only for idempotent requests or explicit opt-in) on top of Obsidian's `requestUrl`.
 */
export async function cloudHttpRequest<
	TResp extends { status: number; headers?: Record<string, string>; text?: string }
>(
	requester: (params: RequestUrlParam) => Promise<TResp>,
	params: RequestUrlParam,
	options?: CloudHttpRetryOptions
): Promise<TResp> {
	const method = (params.method ?? 'GET').toUpperCase();
	const idempotent = method === 'GET' || method === 'HEAD' || method === 'PUT' || method === 'DELETE';
	const allowRetry = options?.retryable ?? idempotent;
	const maxRetries = allowRetry ? Math.max(0, options?.maxRetries ?? 0) : 0;
	const baseDelayMs = Math.max(10, options?.baseDelayMs ?? 300);
	const timeoutMs = Math.max(1, options?.timeoutMs ?? DEFAULT_CLOUD_HTTP_TIMEOUT_MS);

	for (let attempt = 0; ; attempt++) {
		if (options?.isAborted?.()) {
			throw new Error('Cloud HTTP request aborted');
		}

		let timer: number | null = null;
		let response: TResp;
		try {
			const timeoutPromise = new Promise<never>((_resolve, reject) => {
				timer = window.setTimeout(() => reject(new CloudHttpTimeoutError(timeoutMs, params.url)), timeoutMs);
			});
			response = await Promise.race([requester(params), timeoutPromise]);
		} catch (err) {
			if (attempt < maxRetries && !options?.isAborted?.()) {
				const jitter = Math.floor(Math.random() * 100);
				await sleepMs(Math.min(baseDelayMs * Math.pow(2, attempt) + jitter, MAX_RETRY_AFTER_MS));
				continue;
			}
			throw err;
		} finally {
			if (timer !== null) {
				window.clearTimeout(timer);
			}
		}

		if (
			attempt < maxRetries &&
			!options?.isAborted?.() &&
			isRetryableStatus(response.status, response.text)
		) {
			const retryAfterMs = parseRetryAfterMs(response.headers);
			const jitter = Math.floor(Math.random() * 100);
			const delayMs = retryAfterMs ?? Math.min(baseDelayMs * Math.pow(2, attempt) + jitter, MAX_RETRY_AFTER_MS);
			await sleepMs(delayMs);
			continue;
		}

		return response;
	}
}
