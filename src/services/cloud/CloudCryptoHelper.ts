import type { CloudConfigBundlePayload, CloudVaultCanary } from '../../types/cloudSnapshot';

export type CloudCryptoErrorCode =
	| 'INVALID_FORMAT'
	| 'PASSPHRASE_REQUIRED'
	| 'DECRYPT_FAILED'
	| 'CRYPTO_UNAVAILABLE';

export class CloudCryptoError extends Error {
	public readonly code: CloudCryptoErrorCode;

	constructor(code: CloudCryptoErrorCode, message: string) {
		super(message);
		this.name = 'CloudCryptoError';
		this.code = code;
	}
}

const ENVELOPE_MAGIC = new Uint8Array([0x57, 0x4e, 0x43, 0x31]); // "WNC1"
const FLAG_COMPRESSED = 0x01;
const FLAG_ENCRYPTED = 0x02;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const PBKDF2_ITERATIONS = 100_000;
const KEY_CACHE_MAX_SIZE = 8;
const VAULT_CANARY_TOKEN = 'webnovel-assistant-vault-canary-v1';
const CONFIG_BUNDLE_PREFIX = 'WNA-CLOUD-1:';

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i++) {
	BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

/** 进程内有界 LRU 派生密钥缓存，避免回放多份快照时重复计算 PBKDF2 */
const derivedKeyCache = new Map<string, CryptoKey>();

function getWebCrypto(): Crypto {
	const winCrypto = typeof window !== 'undefined' ? window.crypto : undefined;
	const webCrypto = winCrypto?.subtle ? winCrypto : (typeof crypto !== 'undefined' ? crypto : undefined);
	if (!webCrypto || !webCrypto.subtle || typeof webCrypto.getRandomValues !== 'function') {
		throw new CloudCryptoError('CRYPTO_UNAVAILABLE', 'Web Cryptography API (crypto.subtle) is unavailable');
	}
	return webCrypto;
}

function toBytes(data: Uint8Array | string): Uint8Array {
	return typeof data === 'string' ? textEncoder.encode(data) : data;
}

/**
 * 将 Uint8Array 精确切片为独立的 ArrayBuffer
 * 避免 Node 22 / TS 5.8 BufferSource 严格类型问题及 requestUrl 对 ArrayBuffer 的要求
 */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy.buffer;
}

export function uint8ArrayToHex(bytes: Uint8Array): string {
	let result = '';
	for (let i = 0; i < bytes.length; i++) {
		result += bytes[i].toString(16).padStart(2, '0');
	}
	return result;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
	let output = '';
	const len = bytes.length;
	for (let i = 0; i < len; i += 3) {
		const b0 = bytes[i];
		const hasB1 = i + 1 < len;
		const hasB2 = i + 2 < len;
		const b1 = hasB1 ? bytes[i + 1] : 0;
		const b2 = hasB2 ? bytes[i + 2] : 0;

		const triple = (b0 << 16) | (b1 << 8) | b2;
		output += BASE64_ALPHABET[(triple >> 18) & 0x3f];
		output += BASE64_ALPHABET[(triple >> 12) & 0x3f];
		output += hasB1 ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : '=';
		output += hasB2 ? BASE64_ALPHABET[triple & 0x3f] : '=';
	}
	return output;
}

export function base64ToUint8Array(input: string): Uint8Array {
	const cleaned = input.replace(/\s+/g, '');
	if (cleaned.length === 0) {
		return new Uint8Array(0);
	}
	if (cleaned.length % 4 !== 0) {
		throw new CloudCryptoError('INVALID_FORMAT', 'Invalid base64 length');
	}

	let padding = 0;
	if (cleaned.endsWith('==')) padding = 2;
	else if (cleaned.endsWith('=')) padding = 1;

	const outputLength = (cleaned.length / 4) * 3 - padding;
	const output = new Uint8Array(outputLength);
	let outIdx = 0;

	for (let i = 0; i < cleaned.length; i += 4) {
		const c0 = cleaned.charCodeAt(i);
		const c1 = cleaned.charCodeAt(i + 1);
		const c2 = cleaned.charCodeAt(i + 2);
		const c3 = cleaned.charCodeAt(i + 3);

		const v0 = c0 < 128 ? BASE64_LOOKUP[c0] : -1;
		const v1 = c1 < 128 ? BASE64_LOOKUP[c1] : -1;
		const v2 = cleaned[i + 2] === '=' ? 0 : (c2 < 128 ? BASE64_LOOKUP[c2] : -1);
		const v3 = cleaned[i + 3] === '=' ? 0 : (c3 < 128 ? BASE64_LOOKUP[c3] : -1);

		if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
			throw new CloudCryptoError('INVALID_FORMAT', 'Invalid base64 character');
		}

		const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
		if (outIdx < outputLength) output[outIdx++] = (triple >> 16) & 0xff;
		if (outIdx < outputLength) output[outIdx++] = (triple >> 8) & 0xff;
		if (outIdx < outputLength) output[outIdx++] = triple & 0xff;
	}

	return output;
}

export async function sha256Bytes(data: Uint8Array | string): Promise<Uint8Array> {
	const webCrypto = getWebCrypto();
	const digest = await webCrypto.subtle.digest('SHA-256', toArrayBuffer(toBytes(data)));
	return new Uint8Array(digest);
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
	return uint8ArrayToHex(await sha256Bytes(data));
}

export async function hmacSha256(key: Uint8Array, data: Uint8Array | string): Promise<Uint8Array> {
	const webCrypto = getWebCrypto();
	const cryptoKey = await webCrypto.subtle.importKey(
		'raw',
		toArrayBuffer(key),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const signature = await webCrypto.subtle.sign('HMAC', cryptoKey, toArrayBuffer(toBytes(data)));
	return new Uint8Array(signature);
}

export function clearDerivedKeyCache(): void {
	derivedKeyCache.clear();
}

async function deriveAesKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
	const webCrypto = getWebCrypto();
	const passHash = await sha256Hex(passphrase);
	const cacheKey = `${passHash}:${uint8ArrayToHex(salt)}`;

	const cached = derivedKeyCache.get(cacheKey);
	if (cached) {
		// LRU 刷新顺序
		derivedKeyCache.delete(cacheKey);
		derivedKeyCache.set(cacheKey, cached);
		return cached;
	}

	const keyMaterial = await webCrypto.subtle.importKey(
		'raw',
		toArrayBuffer(textEncoder.encode(passphrase)),
		'PBKDF2',
		false,
		['deriveKey']
	);
	const aesKey = await webCrypto.subtle.deriveKey(
		{
			name: 'PBKDF2',
			salt: toArrayBuffer(salt),
			iterations: PBKDF2_ITERATIONS,
			hash: 'SHA-256',
		},
		keyMaterial,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);

	if (derivedKeyCache.size >= KEY_CACHE_MAX_SIZE) {
		const oldestKey = derivedKeyCache.keys().next().value;
		if (oldestKey !== undefined) {
			derivedKeyCache.delete(oldestKey);
		}
	}
	derivedKeyCache.set(cacheKey, aesKey);
	return aesKey;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
	let total = 0;
	for (const part of parts) total += part.byteLength;
	const merged = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		merged.set(part, offset);
		offset += part.byteLength;
	}
	return merged;
}

async function readStreamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	try {
		while (true) {
			const result = await reader.read();
			if (result.done) break;
			if (result.value) {
				chunks.push(result.value);
			}
		}
	} finally {
		reader.releaseLock();
	}
	return concatBytes(chunks);
}

async function tryGzipCompress(bytes: Uint8Array): Promise<Uint8Array | null> {
	if (typeof CompressionStream !== 'function') {
		return null;
	}
	try {
		const cs = new CompressionStream('gzip');
		const writer = cs.writable.getWriter();
		const writePromise = writer.write(new Uint8Array(bytes)).then(() => writer.close());
		const readPromise = readStreamBytes(cs.readable);
		const [, compressed] = await Promise.all([writePromise, readPromise]);
		return compressed;
	} catch {
		return null;
	}
}

async function gzipDecompress(bytes: Uint8Array): Promise<Uint8Array> {
	if (typeof DecompressionStream !== 'function') {
		throw new CloudCryptoError('INVALID_FORMAT', 'DecompressionStream (gzip) is unavailable in current runtime');
	}
	try {
		const ds = new DecompressionStream('gzip');
		const writer = ds.writable.getWriter();
		const writePromise = writer.write(new Uint8Array(bytes)).then(() => writer.close());
		const readPromise = readStreamBytes(ds.readable);
		const [, decompressed] = await Promise.all([writePromise, readPromise]);
		return decompressed;
	} catch {
		throw new CloudCryptoError('INVALID_FORMAT', 'Failed to decompress gzip cloud payload');
	}
}

export interface EncodeCloudPayloadOptions {
	encrypt: boolean;
	passphrase?: string;
	vaultSalt?: Uint8Array;
	compress?: boolean;
}

/**
 * 将文本或二进制编码为 WNC1 信封格式（可选 gzip 压缩 + 可选 AES-256-GCM 加密）
 */
export async function encodeCloudPayload(
	data: Uint8Array | string,
	options: EncodeCloudPayloadOptions
): Promise<Uint8Array> {
	let body = toBytes(data);
	let flags = 0;

	if (options.compress !== false) {
		const compressed = await tryGzipCompress(body);
		if (compressed) {
			body = compressed;
			flags |= FLAG_COMPRESSED;
		}
	}

	if (!options.encrypt) {
		const header = new Uint8Array(ENVELOPE_MAGIC.length + 1);
		header.set(ENVELOPE_MAGIC, 0);
		header[ENVELOPE_MAGIC.length] = flags;
		return concatBytes([header, body]);
	}

	const passphrase = options.passphrase ?? '';
	if (passphrase.length === 0) {
		throw new CloudCryptoError('PASSPHRASE_REQUIRED', 'Encryption passphrase is required');
	}

	const webCrypto = getWebCrypto();
	let salt: Uint8Array;
	if (options.vaultSalt) {
		if (options.vaultSalt.byteLength !== SALT_LENGTH) {
			throw new CloudCryptoError('INVALID_FORMAT', `Vault salt must be ${SALT_LENGTH} bytes`);
		}
		salt = new Uint8Array(options.vaultSalt);
	} else {
		salt = new Uint8Array(SALT_LENGTH);
		webCrypto.getRandomValues(salt);
	}

	const iv = new Uint8Array(IV_LENGTH);
	webCrypto.getRandomValues(iv);

	const aesKey = await deriveAesKey(passphrase, salt);
	const cipherBuffer = await webCrypto.subtle.encrypt(
		{ name: 'AES-GCM', iv: toArrayBuffer(iv) },
		aesKey,
		toArrayBuffer(body)
	);

	flags |= FLAG_ENCRYPTED;
	const header = new Uint8Array(ENVELOPE_MAGIC.length + 1);
	header.set(ENVELOPE_MAGIC, 0);
	header[ENVELOPE_MAGIC.length] = flags;

	return concatBytes([header, salt, iv, new Uint8Array(cipherBuffer)]);
}

/**
 * 解码 WNC1 信封格式并按标志解密 / 解压
 */
export async function decodeCloudPayload(payload: Uint8Array, passphrase?: string): Promise<Uint8Array> {
	const headerSize = ENVELOPE_MAGIC.length + 1;
	if (payload.byteLength < headerSize) {
		throw new CloudCryptoError('INVALID_FORMAT', 'Cloud payload is too short');
	}
	for (let i = 0; i < ENVELOPE_MAGIC.length; i++) {
		if (payload[i] !== ENVELOPE_MAGIC[i]) {
			throw new CloudCryptoError('INVALID_FORMAT', 'Invalid cloud payload magic header');
		}
	}

	const flags = payload[ENVELOPE_MAGIC.length];
	const isCompressed = (flags & FLAG_COMPRESSED) !== 0;
	const isEncrypted = (flags & FLAG_ENCRYPTED) !== 0;

	let body: Uint8Array;
	if (isEncrypted) {
		if (!passphrase || passphrase.length === 0) {
			throw new CloudCryptoError('PASSPHRASE_REQUIRED', 'Encryption passphrase is required to decrypt');
		}
		const minEncryptedLength = headerSize + SALT_LENGTH + IV_LENGTH + 16;
		if (payload.byteLength < minEncryptedLength) {
			throw new CloudCryptoError('INVALID_FORMAT', 'Encrypted cloud payload is truncated');
		}
		const salt = payload.subarray(headerSize, headerSize + SALT_LENGTH);
		const iv = payload.subarray(headerSize + SALT_LENGTH, headerSize + SALT_LENGTH + IV_LENGTH);
		const cipher = payload.subarray(headerSize + SALT_LENGTH + IV_LENGTH);

		const webCrypto = getWebCrypto();
		const aesKey = await deriveAesKey(passphrase, salt);
		try {
			const plainBuffer = await webCrypto.subtle.decrypt(
				{ name: 'AES-GCM', iv: toArrayBuffer(iv) },
				aesKey,
				toArrayBuffer(cipher)
			);
			body = new Uint8Array(plainBuffer);
		} catch {
			throw new CloudCryptoError('DECRYPT_FAILED', 'Failed to decrypt payload (wrong passphrase or corrupted data)');
		}
	} else {
		body = payload.subarray(headerSize);
	}

	if (isCompressed) {
		body = await gzipDecompress(body);
	}

	return body;
}

export async function decodeCloudText(payload: Uint8Array, passphrase?: string): Promise<string> {
	const bytes = await decodeCloudPayload(payload, passphrase);
	return textDecoder.decode(bytes);
}

/**
 * 创建云端校验金丝雀元数据，用于新设备接入时校验加密模式与口令
 */
export async function createVaultCanary(options: {
	encrypt: boolean;
	passphrase?: string;
}): Promise<{ canary: CloudVaultCanary; saltBytes?: Uint8Array }> {
	if (!options.encrypt) {
		return {
			canary: {
				version: 1,
				encrypted: false,
				createdAt: Date.now(),
			},
		};
	}

	const passphrase = options.passphrase ?? '';
	if (passphrase.length === 0) {
		throw new CloudCryptoError('PASSPHRASE_REQUIRED', 'Encryption passphrase is required');
	}

	const webCrypto = getWebCrypto();
	const saltBytes = new Uint8Array(SALT_LENGTH);
	webCrypto.getRandomValues(saltBytes);

	const encoded = await encodeCloudPayload(VAULT_CANARY_TOKEN, {
		encrypt: true,
		passphrase,
		vaultSalt: saltBytes,
		compress: false,
	});

	return {
		canary: {
			version: 1,
			encrypted: true,
			salt: uint8ArrayToBase64(saltBytes),
			canary: uint8ArrayToBase64(encoded),
			createdAt: Date.now(),
		},
		saltBytes,
	};
}

export type VerifyVaultCanaryResult =
	| { ok: true; saltBytes?: Uint8Array }
	| { ok: false; errorCode: 'PASSPHRASE_REQUIRED' | 'DECRYPT_FAILED' | 'ENCRYPTION_MISMATCH' | 'INVALID_CANARY' };

export async function verifyVaultCanary(
	canary: CloudVaultCanary,
	passphrase?: string
): Promise<VerifyVaultCanaryResult> {
	if (!canary || canary.version !== 1 || typeof canary.encrypted !== 'boolean') {
		return { ok: false, errorCode: 'INVALID_CANARY' };
	}

	if (!canary.encrypted) {
		if (passphrase && passphrase.length > 0) {
			return { ok: false, errorCode: 'ENCRYPTION_MISMATCH' };
		}
		return { ok: true };
	}

	if (!passphrase || passphrase.length === 0) {
		return { ok: false, errorCode: 'PASSPHRASE_REQUIRED' };
	}

	if (!canary.salt || !canary.canary) {
		return { ok: false, errorCode: 'INVALID_CANARY' };
	}

	try {
		const saltBytes = base64ToUint8Array(canary.salt);
		if (saltBytes.byteLength !== SALT_LENGTH) {
			return { ok: false, errorCode: 'INVALID_CANARY' };
		}
		const decoded = await decodeCloudText(base64ToUint8Array(canary.canary), passphrase);
		if (decoded !== VAULT_CANARY_TOKEN) {
			return { ok: false, errorCode: 'DECRYPT_FAILED' };
		}
		return { ok: true, saltBytes };
	} catch (err) {
		if (err instanceof CloudCryptoError && err.code === 'PASSPHRASE_REQUIRED') {
			return { ok: false, errorCode: 'PASSPHRASE_REQUIRED' };
		}
		if (err instanceof CloudCryptoError && err.code === 'DECRYPT_FAILED') {
			return { ok: false, errorCode: 'DECRYPT_FAILED' };
		}
		return { ok: false, errorCode: 'INVALID_CANARY' };
	}
}

/**
 * 将云端配置与本机凭据打包为一次性口令加密的导出字符串（便于手机端粘贴免手打）
 */
export async function exportEncryptedConfigString(
	bundle: CloudConfigBundlePayload,
	transferPassphrase: string
): Promise<string> {
	if (!transferPassphrase || transferPassphrase.length === 0) {
		throw new CloudCryptoError('PASSPHRASE_REQUIRED', 'Transfer passphrase is required');
	}
	const json = JSON.stringify(bundle);
	const encoded = await encodeCloudPayload(json, {
		encrypt: true,
		passphrase: transferPassphrase,
		compress: true,
	});
	return `${CONFIG_BUNDLE_PREFIX}${uint8ArrayToBase64(encoded)}`;
}

function isValidPreset(value: unknown): value is CloudConfigBundlePayload['settings']['preset'] {
	return value === 'cloudflare-r2' || value === 'aliyun-oss' || value === 'custom-s3';
}

function isValidAddressingStyle(value: unknown): value is CloudConfigBundlePayload['settings']['addressingStyle'] {
	return value === 'path' || value === 'virtual-hosted';
}

export async function importEncryptedConfigString(
	encoded: string,
	transferPassphrase: string
): Promise<CloudConfigBundlePayload> {
	if (!transferPassphrase || transferPassphrase.length === 0) {
		throw new CloudCryptoError('PASSPHRASE_REQUIRED', 'Transfer passphrase is required');
	}
	const compact = encoded.replace(/\s+/g, '');
	if (!compact.startsWith(CONFIG_BUNDLE_PREFIX)) {
		throw new CloudCryptoError('INVALID_FORMAT', 'Invalid config bundle prefix');
	}
	const base64Body = compact.slice(CONFIG_BUNDLE_PREFIX.length);
	const payload = base64ToUint8Array(base64Body);
	const text = await decodeCloudText(payload, transferPassphrase);

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new CloudCryptoError('INVALID_FORMAT', 'Decoded config bundle is not valid JSON');
	}

	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new CloudCryptoError('INVALID_FORMAT', 'Invalid config bundle structure');
	}

	const root = parsed as Record<string, unknown>;
	if (root.version !== 1 || !root.settings || typeof root.settings !== 'object' || !root.credentials || typeof root.credentials !== 'object') {
		throw new CloudCryptoError('INVALID_FORMAT', 'Unsupported config bundle version or missing fields');
	}

	const s = root.settings as Record<string, unknown>;
	const c = root.credentials as Record<string, unknown>;

	if (
		!isValidPreset(s.preset) ||
		typeof s.endpoint !== 'string' ||
		typeof s.bucket !== 'string' ||
		typeof s.region !== 'string' ||
		!isValidAddressingStyle(s.addressingStyle) ||
		typeof s.prefix !== 'string' ||
		typeof s.encryptEnabled !== 'boolean' ||
		typeof c.accessKeyId !== 'string' ||
		typeof c.secretAccessKey !== 'string' ||
		typeof c.encryptionPassphrase !== 'string'
	) {
		throw new CloudCryptoError('INVALID_FORMAT', 'Config bundle contains invalid field types');
	}

	return {
		version: 1,
		settings: {
			preset: s.preset,
			endpoint: s.endpoint,
			bucket: s.bucket,
			region: s.region,
			addressingStyle: s.addressingStyle,
			prefix: s.prefix,
			encryptEnabled: s.encryptEnabled,
		},
		credentials: {
			accessKeyId: c.accessKeyId,
			secretAccessKey: c.secretAccessKey,
			encryptionPassphrase: c.encryptionPassphrase,
		},
	};
}
