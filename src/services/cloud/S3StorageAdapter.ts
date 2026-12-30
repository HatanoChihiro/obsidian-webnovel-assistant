import { requestUrl, type RequestUrlParam, type RequestUrlResponse } from 'obsidian';
import type {
	CloudConnectionResult,
	CloudListResult,
	CloudObjectMeta,
	CloudS3Credentials,
	CloudS3ResolvedConfig,
	CloudS3SnapshotSettings,
} from '../../types/cloudSnapshot';
import { hmacSha256, sha256Hex, toArrayBuffer, uint8ArrayToHex } from './CloudCryptoHelper';
import type { CloudHttpRequester, CloudStorageAdapter } from './CloudStorageAdapter';
import { cloudHttpRequest, type CloudHttpRetryOptions } from './cloudHttpRequest';

export type S3Requester = CloudHttpRequester;

export interface S3SignRequestInput {
	method: 'GET' | 'PUT' | 'HEAD' | 'DELETE';
	endpoint: string;
	bucket: string;
	region: string;
	addressingStyle: 'path' | 'virtual-hosted';
	accessKeyId: string;
	secretAccessKey: string;
	objectKey?: string;
	query?: Record<string, string>;
	headers?: Record<string, string>;
	body?: Uint8Array | string;
	now?: Date;
}

export interface S3SignedRequest {
	url: string;
	headers: Record<string, string>;
	canonicalRequest: string;
	stringToSign: string;
	signature: string;
	amzDate: string;
	payloadHash: string;
}

const textEncoder = new TextEncoder();
const ALIYUN_OSS_HOST_REGEX = /^oss-([a-z0-9-]+?)(?:-internal)?\.aliyuncs\.com$/i;
const EMPTY_PAYLOAD_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/**
 * 从阿里云 OSS 域名提取地域（如 oss-cn-hangzhou.aliyuncs.com -> cn-hangzhou）
 */
export function extractAliyunOssRegion(host: string): string | null {
	const match = ALIYUN_OSS_HOST_REGEX.exec(host.trim());
	return match ? match[1].toLowerCase() : null;
}

export function normalizeS3Prefix(prefix: string): string {
	return prefix
		.trim()
		.replace(/\\/g, '/')
		.replace(/\/+/g, '/')
		.replace(/^\/+/, '')
		.replace(/\/+$/, '');
}

function normalizeEndpointUrl(rawEndpoint: string): URL | null {
	const trimmed = rawEndpoint.trim().replace(/\/+$/, '');
	if (!trimmed) return null;
	const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
	try {
		const parsed = new URL(withProtocol);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
			return null;
		}
		if (!parsed.hostname) {
			return null;
		}
		return parsed;
	} catch {
		return null;
	}
}

/**
 * 根据服务商预设清洗并校验 S3 配置，自动处理 Cloudflare R2 / 阿里云 OSS 差异
 */
export function resolveCloudS3Config(
	settings: Pick<
		CloudS3SnapshotSettings,
		'preset' | 'endpoint' | 'bucket' | 'region' | 'addressingStyle' | 'prefix'
	>,
	credentials: Pick<CloudS3Credentials, 'accessKeyId' | 'secretAccessKey'>
): CloudS3ResolvedConfig | null {
	const bucket = settings.bucket.trim();
	const accessKeyId = credentials.accessKeyId.trim();
	const secretAccessKey = credentials.secretAccessKey.trim();
	if (!bucket || !accessKeyId || !secretAccessKey) {
		return null;
	}

	const parsedUrl = normalizeEndpointUrl(settings.endpoint);
	if (!parsedUrl) {
		return null;
	}

	let host = parsedUrl.host;
	let region = '';
	let addressingStyle: 'path' | 'virtual-hosted' = 'path';

	let basePath = parsedUrl.pathname.replace(/\/+$/, '');
	if (settings.preset === 'cloudflare-r2') {
		region = 'auto';
		addressingStyle = 'path';
		const normalizedBucketPath = `/${bucket.toLowerCase()}`;
		if (basePath.toLowerCase() === normalizedBucketPath) {
			basePath = '';
		}
	} else if (settings.preset === 'aliyun-oss') {
		const bucketPrefix = `${bucket.toLowerCase()}.`;
		if (parsedUrl.hostname.toLowerCase().startsWith(bucketPrefix)) {
			const strippedHost = host.slice(bucketPrefix.length);
			if (strippedHost.length > 0) {
				host = strippedHost;
			}
		}
		const hostnameOnly = host.split(':')[0] ?? host;
		region = extractAliyunOssRegion(hostnameOnly) ?? settings.region.trim();
		if (!region) {
			return null;
		}
		addressingStyle = 'virtual-hosted';
	} else {
		region = settings.region.trim() || 'us-east-1';
		addressingStyle = settings.addressingStyle === 'virtual-hosted' ? 'virtual-hosted' : 'path';
	}

	const endpoint = `${parsedUrl.protocol}//${host}${basePath}`;

	return {
		preset: settings.preset,
		endpoint,
		bucket,
		region,
		addressingStyle,
		prefix: normalizeS3Prefix(settings.prefix),
		accessKeyId,
		secretAccessKey,
	};
}

/**
 * 严格遵循 RFC 3986 的 URI 段编码（含 ! ' ( ) *）
 */
export function encodeS3UriSegment(segment: string): string {
	return encodeURIComponent(segment).replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * 编码 S3 对象路径，保留斜杠分隔符
 */
export function encodeS3UriPath(path: string): string {
	if (!path) return '';
	return path.split('/').map(encodeS3UriSegment).join('/');
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
	const iso = date.toISOString(); // e.g. 2013-05-24T00:00:00.000Z
	const dateStamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
	const timeStamp = `${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
	return {
		amzDate: `${dateStamp}T${timeStamp}Z`,
		dateStamp,
	};
}

function buildCanonicalQueryString(query: Record<string, string> | undefined): string {
	if (!query) return '';
	const pairs: Array<{ key: string; value: string }> = [];
	for (const [k, v] of Object.entries(query)) {
		pairs.push({
			key: encodeS3UriSegment(k),
			value: encodeS3UriSegment(v),
		});
	}
	pairs.sort((a, b) => {
		if (a.key < b.key) return -1;
		if (a.key > b.key) return 1;
		if (a.value < b.value) return -1;
		if (a.value > b.value) return 1;
		return 0;
	});
	return pairs.map(p => `${p.key}=${p.value}`).join('&');
}

function normalizeHeaderValue(value: string): string {
	return value.trim().replace(/\s+/g, ' ');
}

/**
 * 计算标准 AWS Signature Version 4 请求头与最终 URL
 * 纯函数实现，支持通过 now 注入时间用于官方向量单元测试
 */
export async function signS3Request(input: S3SignRequestInput): Promise<S3SignedRequest> {
	const endpointUrl = new URL(input.endpoint);
	const basePath = endpointUrl.pathname.replace(/\/+$/, '');
	const cleanKey = (input.objectKey ?? '').replace(/^\/+/, '');
	const encodedKey = encodeS3UriPath(cleanKey);

	let hostHeader: string;
	let canonicalUri: string;

	if (input.addressingStyle === 'virtual-hosted') {
		hostHeader = `${input.bucket}.${endpointUrl.host}`;
		canonicalUri = `${basePath}/${encodedKey}`.replace(/\/+/g, '/');
		if (!canonicalUri.startsWith('/')) {
			canonicalUri = `/${canonicalUri}`;
		}
	} else {
		hostHeader = endpointUrl.host;
		const encodedBucket = encodeS3UriSegment(input.bucket);
		canonicalUri = cleanKey
			? `${basePath}/${encodedBucket}/${encodedKey}`.replace(/\/+/g, '/')
			: `${basePath}/${encodedBucket}`.replace(/\/+/g, '/');
		if (!canonicalUri.startsWith('/')) {
			canonicalUri = `/${canonicalUri}`;
		}
	}

	const canonicalQueryString = buildCanonicalQueryString(input.query);
	const url = canonicalQueryString
		? `${endpointUrl.protocol}//${hostHeader}${canonicalUri}?${canonicalQueryString}`
		: `${endpointUrl.protocol}//${hostHeader}${canonicalUri}`;

	const { amzDate, dateStamp } = formatAmzDate(input.now ?? new Date());

	let payloadHash = EMPTY_PAYLOAD_HASH;
	if (input.body !== undefined) {
		const isEmpty = typeof input.body === 'string' ? input.body.length === 0 : input.body.byteLength === 0;
		if (!isEmpty) {
			payloadHash = await sha256Hex(input.body);
		}
	}

	const headerMap = new Map<string, string>();
	headerMap.set('host', hostHeader);
	headerMap.set('x-amz-content-sha256', payloadHash);
	headerMap.set('x-amz-date', amzDate);

	if (input.headers) {
		for (const [rawKey, rawVal] of Object.entries(input.headers)) {
			const lowerKey = rawKey.trim().toLowerCase();
			if (!lowerKey || lowerKey === 'authorization') continue;
			headerMap.set(lowerKey, normalizeHeaderValue(rawVal));
		}
	}

	const sortedHeaderNames = Array.from(headerMap.keys()).sort();
	const canonicalHeaders = sortedHeaderNames.map(name => `${name}:${headerMap.get(name) ?? ''}\n`).join('');
	const signedHeaders = sortedHeaderNames.join(';');

	const canonicalRequest = [
		input.method,
		canonicalUri,
		canonicalQueryString,
		canonicalHeaders,
		signedHeaders,
		payloadHash,
	].join('\n');

	const scope = `${dateStamp}/${input.region}/s3/aws4_request`;
	const canonicalRequestHash = await sha256Hex(canonicalRequest);
	const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, canonicalRequestHash].join('\n');

	const kSecret = textEncoder.encode(`AWS4${input.secretAccessKey}`);
	const kDate = await hmacSha256(kSecret, dateStamp);
	const kRegion = await hmacSha256(kDate, input.region);
	const kService = await hmacSha256(kRegion, 's3');
	const kSigning = await hmacSha256(kService, 'aws4_request');
	const signature = uint8ArrayToHex(await hmacSha256(kSigning, stringToSign));

	const authorization = `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

	// requestUrl 由宿主自动生成 Host 头，不在请求头对象中显式重复传入 host（但参与签名）
	const outboundHeaders: Record<string, string> = {};
	for (const name of sortedHeaderNames) {
		if (name === 'host') continue;
		outboundHeaders[name] = headerMap.get(name) ?? '';
	}
	outboundHeaders.Authorization = authorization;

	return {
		url,
		headers: outboundHeaders,
		canonicalRequest,
		stringToSign,
		signature,
		amzDate,
		payloadHash,
	};
}

export function decodeXmlEntities(raw: string): string {
	return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
		if (entity === 'amp') return '&';
		if (entity === 'lt') return '<';
		if (entity === 'gt') return '>';
		if (entity === 'quot') return '"';
		if (entity === 'apos') return "'";
		if (entity.startsWith('#x')) {
			const code = Number.parseInt(entity.slice(2), 16);
			return Number.isFinite(code) ? String.fromCodePoint(code) : '';
		}
		if (entity.startsWith('#')) {
			const code = Number.parseInt(entity.slice(1), 10);
			return Number.isFinite(code) ? String.fromCodePoint(code) : '';
		}
		return '';
	});
}

function extractXmlTagText(xml: string, tagName: string): string | undefined {
	const regex = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, 'i');
	const match = regex.exec(xml);
	return match ? decodeXmlEntities(match[1]) : undefined;
}

/**
 * 纯 TS 解析 S3 ListObjectsV2 XML 响应（不依赖 DOMParser，全平台兼容）
 */
export function parseS3ListObjectsXml(xml: string): CloudListResult {
	const objects: CloudObjectMeta[] = [];
	const contentsRegex = /<Contents(?:\s[^>]*)?>([\s\S]*?)<\/Contents>/gi;
	let match: RegExpExecArray | null;

	while ((match = contentsRegex.exec(xml)) !== null) {
		const block = match[1];
		const key = extractXmlTagText(block, 'Key');
		if (!key) continue;

		const sizeStr = extractXmlTagText(block, 'Size');
		const size = sizeStr !== undefined ? Number.parseInt(sizeStr.trim(), 10) : 0;

		const lastModifiedStr = extractXmlTagText(block, 'LastModified');
		const parsedTime = lastModifiedStr ? Date.parse(lastModifiedStr.trim()) : 0;
		const lastModified = Number.isFinite(parsedTime) ? parsedTime : 0;

		const rawEtag = extractXmlTagText(block, 'ETag');
		const etag = rawEtag ? rawEtag.replace(/^"+|"+$/g, '') : undefined;

		objects.push({
			key,
			size: Number.isFinite(size) && size >= 0 ? size : 0,
			lastModified,
			...(etag ? { etag } : {}),
		});
	}

	const isTruncatedRaw = extractXmlTagText(xml, 'IsTruncated');
	const isTruncated = isTruncatedRaw?.trim().toLowerCase() === 'true';
	const nextContinuationToken = extractXmlTagText(xml, 'NextContinuationToken')?.trim() || undefined;

	return {
		objects,
		isTruncated,
		...(nextContinuationToken ? { nextContinuationToken } : {}),
	};
}

export function parseS3ErrorXml(xml: string): { code?: string; message?: string } {
	if (!xml) return {};
	const code = extractXmlTagText(xml, 'Code')?.trim() || undefined;
	const message = extractXmlTagText(xml, 'Message')?.trim() || undefined;
	return {
		...(code ? { code } : {}),
		...(message ? { message } : {}),
	};
}

function readResponseHeader(headers: Record<string, string> | undefined, name: string): string | undefined {
	if (!headers) return undefined;
	const lower = name.toLowerCase();
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === lower) {
			return v;
		}
	}
	return undefined;
}

export class S3StorageError extends Error {
	public readonly status: number;
	public readonly code?: string;

	constructor(message: string, status: number, code?: string) {
		super(message);
		this.name = 'S3StorageError';
		this.status = status;
		this.code = code;
	}
}

/**
 * 纯 TS 零依赖 S3 兼容存储适配器（通吃 Cloudflare R2 / 阿里云 OSS / 腾讯云 COS / MinIO）
 */
export class S3StorageAdapter implements CloudStorageAdapter {
	private config: CloudS3ResolvedConfig;
	private requester: S3Requester;
	private retryOptions: Pick<CloudHttpRetryOptions, 'timeoutMs' | 'maxRetries' | 'baseDelayMs'>;

	constructor(
		config: CloudS3ResolvedConfig,
		requester?: S3Requester,
		retryOptions?: Pick<CloudHttpRetryOptions, 'timeoutMs' | 'maxRetries' | 'baseDelayMs'>
	) {
		this.config = config;
		this.requester = requester ?? (params => requestUrl(params));
		this.retryOptions = {
			timeoutMs: retryOptions?.timeoutMs,
			maxRetries: retryOptions?.maxRetries ?? (requester ? 0 : 2),
			baseDelayMs: retryOptions?.baseDelayMs,
		};
	}

	public buildFullKey(relativeKey: string): string {
		const clean = relativeKey.replace(/^\/+/, '').replace(/\/+/g, '/');
		if (!this.config.prefix) return clean;
		if (!clean) return `${this.config.prefix}/`;
		return `${this.config.prefix}/${clean}`;
	}

	public stripPrefix(fullKey: string): string {
		if (!this.config.prefix) return fullKey;
		const prefixWithSlash = `${this.config.prefix}/`;
		if (fullKey.startsWith(prefixWithSlash)) {
			return fullKey.slice(prefixWithSlash.length);
		}
		return fullKey;
	}

	private async sendSigned(input: {
		method: 'GET' | 'PUT' | 'HEAD' | 'DELETE';
		objectKey?: string;
		query?: Record<string, string>;
		headers?: Record<string, string>;
		body?: Uint8Array | string;
	}): Promise<Pick<RequestUrlResponse, 'status' | 'headers' | 'text' | 'arrayBuffer'>> {
		const signed = await signS3Request({
			method: input.method,
			endpoint: this.config.endpoint,
			bucket: this.config.bucket,
			region: this.config.region,
			addressingStyle: this.config.addressingStyle,
			accessKeyId: this.config.accessKeyId,
			secretAccessKey: this.config.secretAccessKey,
			objectKey: input.objectKey,
			query: input.query,
			headers: input.headers,
			body: input.body,
		});

		const params: RequestUrlParam = {
			url: signed.url,
			method: input.method,
			headers: signed.headers,
			throw: false,
		};

		if (input.body !== undefined) {
			params.body = typeof input.body === 'string' ? input.body : toArrayBuffer(input.body);
		}

		return cloudHttpRequest(this.requester, params, this.retryOptions);
	}

	private buildHttpError(
		action: string,
		response: Pick<RequestUrlResponse, 'status' | 'text'>
	): S3StorageError {
		const parsed = parseS3ErrorXml(response.text ?? '');
		const detail = parsed.message || parsed.code || `HTTP ${response.status}`;
		return new S3StorageError(`S3 ${action} failed: ${detail}`, response.status, parsed.code);
	}

	public async putObject(
		relativeKey: string,
		body: Uint8Array | string,
		contentType = 'application/octet-stream'
	): Promise<{ etag?: string }> {
		const fullKey = this.buildFullKey(relativeKey);
		const response = await this.sendSigned({
			method: 'PUT',
			objectKey: fullKey,
			headers: { 'content-type': contentType },
			body,
		});
		if (response.status < 200 || response.status >= 300) {
			throw this.buildHttpError('PUT', response);
		}
		const etag = readResponseHeader(response.headers, 'etag')?.replace(/^"+|"+$/g, '');
		return etag ? { etag } : {};
	}

	public async getObject(relativeKey: string): Promise<{ data: Uint8Array; etag?: string } | null> {
		const fullKey = this.buildFullKey(relativeKey);
		const response = await this.sendSigned({
			method: 'GET',
			objectKey: fullKey,
		});
		if (response.status === 404) {
			return null;
		}
		if (response.status < 200 || response.status >= 300) {
			throw this.buildHttpError('GET', response);
		}
		const data = response.arrayBuffer
			? new Uint8Array(response.arrayBuffer)
			: textEncoder.encode(response.text ?? '');
		const etag = readResponseHeader(response.headers, 'etag')?.replace(/^"+|"+$/g, '');
		return etag ? { data, etag } : { data };
	}

	public async headObject(
		relativeKey: string
	): Promise<{ exists: boolean; size?: number; etag?: string; lastModified?: number }> {
		const fullKey = this.buildFullKey(relativeKey);
		const response = await this.sendSigned({
			method: 'HEAD',
			objectKey: fullKey,
		});
		if (response.status === 404) {
			return { exists: false };
		}
		if (response.status < 200 || response.status >= 300) {
			throw this.buildHttpError('HEAD', response);
		}
		const lenRaw = readResponseHeader(response.headers, 'content-length');
		const size = lenRaw !== undefined ? Number.parseInt(lenRaw, 10) : undefined;
		const etag = readResponseHeader(response.headers, 'etag')?.replace(/^"+|"+$/g, '');
		const lastModRaw = readResponseHeader(response.headers, 'last-modified');
		const lastModified = lastModRaw ? Date.parse(lastModRaw) : undefined;

		return {
			exists: true,
			...(size !== undefined && Number.isFinite(size) ? { size } : {}),
			...(etag ? { etag } : {}),
			...(lastModified !== undefined && Number.isFinite(lastModified) ? { lastModified } : {}),
		};
	}

	public async listObjects(
		relativePrefix = '',
		options?: { maxKeys?: number; continuationToken?: string }
	): Promise<CloudListResult> {
		const fullPrefix = this.buildFullKey(relativePrefix);
		const query: Record<string, string> = {
			'list-type': '2',
		};
		if (fullPrefix) {
			query.prefix = fullPrefix;
		}
		if (options?.maxKeys && options.maxKeys > 0) {
			query['max-keys'] = String(Math.floor(options.maxKeys));
		}
		if (options?.continuationToken) {
			query['continuation-token'] = options.continuationToken;
		}

		const response = await this.sendSigned({
			method: 'GET',
			query,
		});
		if (response.status < 200 || response.status >= 300) {
			throw this.buildHttpError('LIST', response);
		}

		const parsed = parseS3ListObjectsXml(response.text ?? '');
		return {
			objects: parsed.objects.map(obj => ({
				...obj,
				key: this.stripPrefix(obj.key),
			})),
			isTruncated: parsed.isTruncated,
			...(parsed.nextContinuationToken ? { nextContinuationToken: parsed.nextContinuationToken } : {}),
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
		const fullKey = this.buildFullKey(relativeKey);
		const response = await this.sendSigned({
			method: 'DELETE',
			objectKey: fullKey,
		});
		if (response.status === 404 || (response.status >= 200 && response.status < 300)) {
			return;
		}
		throw this.buildHttpError('DELETE', response);
	}

	/**
	 * 有界并发逐个删除对象（规避 S3 批量删除所需的 Content-MD5）
	 */
	public async deleteObjects(relativeKeys: readonly string[], concurrency = 4): Promise<void> {
		if (relativeKeys.length === 0) return;
		const workerCount = Math.max(1, Math.min(concurrency, relativeKeys.length));
		let nextIndex = 0;

		const runWorker = async (): Promise<void> => {
			while (nextIndex < relativeKeys.length) {
				const idx = nextIndex++;
				await this.deleteObject(relativeKeys[idx]);
			}
		};

		const workers: Array<Promise<void>> = [];
		for (let i = 0; i < workerCount; i++) {
			workers.push(runWorker());
		}
		await Promise.all(workers);
	}

	public async testConnection(): Promise<CloudConnectionResult> {
		try {
			await this.listObjects('', { maxKeys: 1 });
			return { ok: true, status: 200 };
		} catch (err) {
			if (err instanceof S3StorageError) {
				return {
					ok: false,
					status: err.status,
					code: err.code,
					error: err.message,
				};
			}
			const message = err instanceof Error ? err.message : String(err);
			return {
				ok: false,
				error: message,
			};
		}
	}
}
