import { describe, it, expect, beforeEach } from 'vitest';
import type { App, RequestUrlParam, RequestUrlResponse } from 'obsidian';
import {
	LocalCredentialStore,
	CLOUD_S3_CREDENTIAL_SECRET_ID,
} from '../../src/services/cloud/LocalCredentialStore';
import {
	CloudCryptoError,
	base64ToUint8Array,
	clearDerivedKeyCache,
	createVaultCanary,
	decodeCloudPayload,
	decodeCloudText,
	encodeCloudPayload,
	exportEncryptedConfigString,
	importEncryptedConfigString,
	toArrayBuffer,
	uint8ArrayToBase64,
	verifyVaultCanary,
} from '../../src/services/cloud/CloudCryptoHelper';
import {
	S3StorageAdapter,
	decodeXmlEntities,
	encodeS3UriSegment,
	extractAliyunOssRegion,
	parseS3ErrorXml,
	parseS3ListObjectsXml,
	resolveCloudS3Config,
	signS3Request,
} from '../../src/services/cloud/S3StorageAdapter';
import type { CloudConfigBundlePayload } from '../../src/types/cloudSnapshot';

type MockResponse = Pick<RequestUrlResponse, 'status' | 'headers' | 'text' | 'arrayBuffer'>;

function makeMockApp(options: {
	secretStorage?: {
		getSecret?: (id: string) => string | null;
		setSecret?: (id: string, secret: string) => void;
	};
	localStorage?: Map<string, unknown>;
	throwOnSecret?: boolean;
}): App {
	const store = options.localStorage ?? new Map<string, unknown>();
	const appLike = {
		...(options.secretStorage ? { secretStorage: options.secretStorage } : {}),
		loadLocalStorage: (key: string) => store.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => {
			if (value === null || value === undefined) {
				store.delete(key);
			} else {
				store.set(key, value);
			}
		},
	};
	return appLike as unknown as App;
}

describe('LocalCredentialStore', () => {
	it('prefers Obsidian SecretStorage when available', () => {
		const secrets = new Map<string, string>();
		const localMap = new Map<string, unknown>();
		const app = makeMockApp({
			secretStorage: {
				getSecret: (id) => secrets.get(id) ?? null,
				setSecret: (id, value) => {
					if (!value) secrets.delete(id);
					else secrets.set(id, value);
				},
			},
			localStorage: localMap,
		});

		const store = new LocalCredentialStore(app);
		store.saveCloudS3Credentials({
			accessKeyId: '  AK123  ',
			secretAccessKey: '  SK456  ',
			encryptionPassphrase: 'my secret',
		});

		expect(secrets.has(CLOUD_S3_CREDENTIAL_SECRET_ID)).toBe(true);
		expect(localMap.size).toBe(0);
		expect(store.getCloudS3Credentials()).toEqual({
			accessKeyId: 'AK123',
			secretAccessKey: 'SK456',
			encryptionPassphrase: 'my secret',
		});

		// 局部更新保留其余字段
		store.saveCloudS3Credentials({ accessKeyId: 'AK999' });
		expect(store.getCloudS3Credentials()).toEqual({
			accessKeyId: 'AK999',
			secretAccessKey: 'SK456',
			encryptionPassphrase: 'my secret',
		});

		store.clearCloudS3Credentials();
		expect(secrets.size).toBe(0);
		expect(store.getCloudS3Credentials()).toEqual({
			accessKeyId: '',
			secretAccessKey: '',
			encryptionPassphrase: '',
		});
	});

	it('falls back to app localStorage when SecretStorage throws or is unavailable', () => {
		const localMap = new Map<string, unknown>();
		const app = makeMockApp({
			secretStorage: {
				getSecret: () => {
					throw new Error('SecretStorage disabled');
				},
				setSecret: () => {
					throw new Error('SecretStorage disabled');
				},
			},
			localStorage: localMap,
		});

		const store = new LocalCredentialStore(app);
		store.saveCloudS3Credentials({
			accessKeyId: 'AK-FALLBACK',
			secretAccessKey: 'SK-FALLBACK',
		});

		expect(localMap.size).toBe(1);
		expect(store.getCloudS3Credentials()).toEqual({
			accessKeyId: 'AK-FALLBACK',
			secretAccessKey: 'SK-FALLBACK',
			encryptionPassphrase: '',
		});

		// 全空保存自动清理
		store.saveCloudS3Credentials({
			accessKeyId: '',
			secretAccessKey: '',
			encryptionPassphrase: '',
		});
		expect(localMap.size).toBe(0);
	});

	it('returns empty credentials when stored JSON is corrupted', () => {
		const localMap = new Map<string, unknown>();
		localMap.set(`webnovel-assistant:secret:${CLOUD_S3_CREDENTIAL_SECRET_ID}`, '{not-json');
		const app = makeMockApp({ localStorage: localMap });
		const store = new LocalCredentialStore(app);

		expect(store.getCloudS3Credentials()).toEqual({
			accessKeyId: '',
			secretAccessKey: '',
			encryptionPassphrase: '',
		});
	});
});

describe('CloudCryptoHelper', () => {
	beforeEach(() => {
		clearDerivedKeyCache();
	});

	it('round-trips base64 safely for arbitrary byte arrays', () => {
		const raw = new Uint8Array([0, 1, 2, 127, 128, 254, 255, 42, 99]);
		const b64 = uint8ArrayToBase64(raw);
		expect(Array.from(base64ToUint8Array(b64))).toEqual(Array.from(raw));
	});

	it('round-trips encrypted and plaintext payloads including Chinese novel text', async () => {
		const paragraph = '夜色如墨，青石板路上回响着细碎的脚步声。林舟握紧袖中的残卷，目光越过高墙望向灯火通明的藏书阁。\n';
		const chapter = paragraph.repeat(120); // 约 5000 字
		const rawBytes = new TextEncoder().encode(chapter);

		const encrypted = await encodeCloudPayload(chapter, {
			encrypt: true,
			passphrase: 'strong-passphrase-123',
			compress: true,
		});
		expect(encrypted.byteLength).toBeLessThan(rawBytes.byteLength * 0.6);
		expect(await decodeCloudText(encrypted, 'strong-passphrase-123')).toBe(chapter);

		const plaintext = await encodeCloudPayload(chapter, {
			encrypt: false,
			compress: true,
		});
		expect(plaintext.byteLength).toBeLessThan(rawBytes.byteLength * 0.6);
		expect(await decodeCloudText(plaintext)).toBe(chapter);

		// 空字符串
		const emptyEncoded = await encodeCloudPayload('', { encrypt: true, passphrase: 'pw' });
		expect(await decodeCloudText(emptyEncoded, 'pw')).toBe('');
	});

	it('rejects missing passphrase, wrong passphrase, tampered ciphertext, and invalid magic', async () => {
		const encoded = await encodeCloudPayload('秘密章节内容', {
			encrypt: true,
			passphrase: 'correct-password',
		});

		await expect(decodeCloudPayload(encoded, '')).rejects.toMatchObject({
			code: 'PASSPHRASE_REQUIRED',
		});
		await expect(decodeCloudPayload(encoded, 'wrong-password')).rejects.toMatchObject({
			code: 'DECRYPT_FAILED',
		});

		const tampered = new Uint8Array(encoded);
		tampered[tampered.byteLength - 1] ^= 0xff;
		await expect(decodeCloudPayload(tampered, 'correct-password')).rejects.toMatchObject({
			code: 'DECRYPT_FAILED',
		});

		const badMagic = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x00]);
		await expect(decodeCloudPayload(badMagic)).rejects.toBeInstanceOf(CloudCryptoError);
		await expect(decodeCloudPayload(badMagic)).rejects.toMatchObject({
			code: 'INVALID_FORMAT',
		});
	});

	it('creates and verifies vault canary for both encrypted and plaintext modes', async () => {
		const { canary: encCanary, saltBytes } = await createVaultCanary({
			encrypt: true,
			passphrase: 'vault-pass',
		});
		expect(saltBytes?.byteLength).toBe(16);

		const okRes = await verifyVaultCanary(encCanary, 'vault-pass');
		expect(okRes.ok).toBe(true);
		expect(okRes.ok && okRes.saltBytes ? Array.from(okRes.saltBytes) : []).toEqual(Array.from(saltBytes ?? []));

		expect(await verifyVaultCanary(encCanary, '')).toEqual({
			ok: false,
			errorCode: 'PASSPHRASE_REQUIRED',
		});
		expect(await verifyVaultCanary(encCanary, 'bad-pass')).toEqual({
			ok: false,
			errorCode: 'DECRYPT_FAILED',
		});

		const { canary: plainCanary } = await createVaultCanary({ encrypt: false });
		expect(await verifyVaultCanary(plainCanary)).toEqual({ ok: true });
		expect(await verifyVaultCanary(plainCanary, 'unexpected-pass')).toEqual({
			ok: false,
			errorCode: 'ENCRYPTION_MISMATCH',
		});
	});

	it('exports and imports encrypted config bundle string tolerating whitespace', async () => {
		const bundle: CloudConfigBundlePayload = {
			version: 1,
			settings: {
				preset: 'aliyun-oss',
				endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
				bucket: 'novel-snapshots',
				region: 'cn-hangzhou',
				addressingStyle: 'virtual-hosted',
				prefix: 'webnovel-assistant',
				encryptEnabled: true,
			},
			credentials: {
				accessKeyId: 'AK-DEMO',
				secretAccessKey: 'SK-DEMO',
				encryptionPassphrase: 'novel-encrypt-pass',
			},
		};

		const exported = await exportEncryptedConfigString(bundle, 'transfer-code-42');
		expect(exported.startsWith('WNA-CLOUD-1:')).toBe(true);

		const wrappedWithWhitespace = `  ${exported.slice(0, 40)}\n  ${exported.slice(40)} \r\n`;
		const imported = await importEncryptedConfigString(wrappedWithWhitespace, 'transfer-code-42');
		expect(imported).toEqual(bundle);

		await expect(importEncryptedConfigString(exported, 'wrong-transfer')).rejects.toMatchObject({
			code: 'DECRYPT_FAILED',
		});
		await expect(importEncryptedConfigString('BAD-PREFIX:abc', 'transfer-code-42')).rejects.toMatchObject({
			code: 'INVALID_FORMAT',
		});
	});
});

describe('S3StorageAdapter & SigV4', () => {
	it('matches AWS official SigV4 GET Object test vector exactly', async () => {
		const signed = await signS3Request({
			method: 'GET',
			endpoint: 'https://s3.amazonaws.com',
			bucket: 'examplebucket',
			region: 'us-east-1',
			addressingStyle: 'virtual-hosted',
			accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
			secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
			objectKey: 'test.txt',
			headers: {
				Range: 'bytes=0-9',
			},
			now: new Date('2013-05-24T00:00:00Z'),
		});

		expect(signed.url).toBe('https://examplebucket.s3.amazonaws.com/test.txt');
		expect(signed.amzDate).toBe('20130524T000000Z');
		expect(signed.signature).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
		expect(signed.headers.Authorization).toBe(
			'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
		);
	});

	it('encodes RFC 3986 URI characters properly', () => {
		expect(encodeS3UriSegment("a!b'c(d)e*f 1")).toBe('a%21b%27c%28d%29e%2Af%201');
	});

	it('normalizes provider presets for Cloudflare R2, Aliyun OSS, and custom S3', () => {
		expect(extractAliyunOssRegion('oss-cn-hangzhou.aliyuncs.com')).toBe('cn-hangzhou');
		expect(extractAliyunOssRegion('oss-cn-beijing-internal.aliyuncs.com')).toBe('cn-beijing');
		expect(extractAliyunOssRegion('example.com')).toBeNull();

		// Cloudflare R2: auto region + path style + strip trailing /<bucket> pasted from console
		const r2 = resolveCloudS3Config(
			{
				preset: 'cloudflare-r2',
				endpoint: 'abc123.r2.cloudflarestorage.com/my-bucket/',
				bucket: 'my-bucket',
				region: 'us-west-1',
				addressingStyle: 'virtual-hosted',
				prefix: '/webnovel/snapshots/',
			},
			{ accessKeyId: 'ak', secretAccessKey: 'sk' }
		);
		expect(r2).toEqual({
			preset: 'cloudflare-r2',
			endpoint: 'https://abc123.r2.cloudflarestorage.com',
			bucket: 'my-bucket',
			region: 'auto',
			addressingStyle: 'path',
			prefix: 'webnovel/snapshots',
			accessKeyId: 'ak',
			secretAccessKey: 'sk',
		});

		// Aliyun OSS: strip duplicated bucket prefix, extract region, force virtual-hosted
		const oss = resolveCloudS3Config(
			{
				preset: 'aliyun-oss',
				endpoint: 'https://my-novel.oss-cn-hangzhou.aliyuncs.com/',
				bucket: 'my-novel',
				region: '',
				addressingStyle: 'path',
				prefix: 'webnovel-assistant',
			},
			{ accessKeyId: 'ak', secretAccessKey: 'sk' }
		);
		expect(oss).toEqual({
			preset: 'aliyun-oss',
			endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
			bucket: 'my-novel',
			region: 'cn-hangzhou',
			addressingStyle: 'virtual-hosted',
			prefix: 'webnovel-assistant',
			accessKeyId: 'ak',
			secretAccessKey: 'sk',
		});

		// Custom S3 (local MinIO) keeps http://
		const minio = resolveCloudS3Config(
			{
				preset: 'custom-s3',
				endpoint: 'http://127.0.0.1:9000/',
				bucket: 'dev-bucket',
				region: '',
				addressingStyle: 'path',
				prefix: '',
			},
			{ accessKeyId: 'minioadmin', secretAccessKey: 'minioadmin' }
		);
		expect(minio?.endpoint).toBe('http://127.0.0.1:9000');
		expect(minio?.region).toBe('us-east-1');
		expect(minio?.addressingStyle).toBe('path');

		// Missing required fields returns null
		expect(
			resolveCloudS3Config(
				{
					preset: 'aliyun-oss',
					endpoint: 'https://custom.example.com',
					bucket: 'b',
					region: '',
					addressingStyle: 'virtual-hosted',
					prefix: '',
				},
				{ accessKeyId: 'ak', secretAccessKey: 'sk' }
			)
		).toBeNull();
	});

	it('decodes XML entities and parses ListObjectsV2 and error responses', () => {
		expect(decodeXmlEntities('a&amp;b &lt;c&gt; &quot;d&quot; &apos;e&apos; &#65; &#x42;')).toBe('a&b <c> "d" \'e\' A B');

		const listXml = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult>
  <IsTruncated>true</IsTruncated>
  <NextContinuationToken>tok&amp;2</NextContinuationToken>
  <Contents>
    <Key>webnovel/snapshots/a&amp;b.snap.enc</Key>
    <LastModified>2026-12-25T01:02:03.000Z</LastModified>
    <ETag>&quot;abc123&quot;</ETag>
    <Size>4096</Size>
  </Contents>
</ListBucketResult>`;
		const parsed = parseS3ListObjectsXml(listXml);
		expect(parsed.isTruncated).toBe(true);
		expect(parsed.nextContinuationToken).toBe('tok&2');
		expect(parsed.objects).toEqual([
			{
				key: 'webnovel/snapshots/a&b.snap.enc',
				lastModified: Date.parse('2026-12-25T01:02:03.000Z'),
				etag: 'abc123',
				size: 4096,
			},
		]);

		const errXml = `<Error><Code>SignatureDoesNotMatch</Code><Message>The request signature does not match.</Message></Error>`;
		expect(parseS3ErrorXml(errXml)).toEqual({
			code: 'SignatureDoesNotMatch',
			message: 'The request signature does not match.',
		});
	});

	it('performs PUT, GET, HEAD, LIST pagination, DELETE, and testConnection via mocked requester', async () => {
		const calls: RequestUrlParam[] = [];
		const objects = new Map<string, Uint8Array>();

		const config = resolveCloudS3Config(
			{
				preset: 'cloudflare-r2',
				endpoint: 'https://acc.r2.cloudflarestorage.com',
				bucket: 'novel-bucket',
				region: 'auto',
				addressingStyle: 'path',
				prefix: 'webnovel-assistant',
			},
			{ accessKeyId: 'ak', secretAccessKey: 'sk' }
		);
		expect(config).not.toBeNull();
		if (!config) return;

		let listCallCount = 0;
		const requester = async (params: RequestUrlParam): Promise<MockResponse> => {
			calls.push(params);
			const url = new URL(params.url);
			const method = params.method ?? 'GET';

			if (method === 'PUT') {
				expect(params.body).toBeInstanceOf(ArrayBuffer);
				objects.set(url.pathname, new Uint8Array(params.body as ArrayBuffer));
				return { status: 200, headers: { ETag: '"etag-1"' }, text: '', arrayBuffer: new ArrayBuffer(0) };
			}
			if (method === 'GET' && url.searchParams.get('list-type') === '2') {
				listCallCount += 1;
				if (url.searchParams.get('max-keys') === '1') {
					return {
						status: 200,
						headers: {},
						text: '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>',
						arrayBuffer: new ArrayBuffer(0),
					};
				}
				if (listCallCount === 1) {
					return {
						status: 200,
						headers: {},
						text: `<ListBucketResult>
							<IsTruncated>true</IsTruncated>
							<NextContinuationToken>page-2</NextContinuationToken>
							<Contents><Key>webnovel-assistant/snapshots/1.enc</Key><Size>10</Size><LastModified>2026-12-25T00:00:00Z</LastModified></Contents>
						</ListBucketResult>`,
						arrayBuffer: new ArrayBuffer(0),
					};
				}
				return {
					status: 200,
					headers: {},
					text: `<ListBucketResult>
						<IsTruncated>false</IsTruncated>
						<Contents><Key>webnovel-assistant/snapshots/2.enc</Key><Size>20</Size><LastModified>2026-12-25T00:01:00Z</LastModified></Contents>
					</ListBucketResult>`,
					arrayBuffer: new ArrayBuffer(0),
				};
			}
			if (method === 'GET') {
				const data = objects.get(url.pathname);
				if (!data) return { status: 404, headers: {}, text: '', arrayBuffer: new ArrayBuffer(0) };
				return { status: 200, headers: { etag: '"etag-1"' }, text: '', arrayBuffer: toArrayBuffer(data) };
			}
			if (method === 'HEAD') {
				const data = objects.get(url.pathname);
				if (!data) return { status: 404, headers: {}, text: '', arrayBuffer: new ArrayBuffer(0) };
				return {
					status: 200,
					headers: { 'content-length': String(data.byteLength), etag: '"etag-1"' },
					text: '',
					arrayBuffer: new ArrayBuffer(0),
				};
			}
			if (method === 'DELETE') {
				objects.delete(url.pathname);
				return { status: 204, headers: {}, text: '', arrayBuffer: new ArrayBuffer(0) };
			}
			return { status: 400, headers: {}, text: '', arrayBuffer: new ArrayBuffer(0) };
		};

		const adapter = new S3StorageAdapter(config, requester);

		const putRes = await adapter.putObject('snapshots/1.enc', new Uint8Array([1, 2, 3, 4]));
		expect(putRes.etag).toBe('etag-1');

		const got = await adapter.getObject('snapshots/1.enc');
		expect(Array.from(got?.data ?? [])).toEqual([1, 2, 3, 4]);
		expect(await adapter.getObject('snapshots/missing.enc')).toBeNull();

		const head = await adapter.headObject('snapshots/1.enc');
		expect(head).toMatchObject({ exists: true, size: 4, etag: 'etag-1' });
		expect(await adapter.headObject('snapshots/missing.enc')).toEqual({ exists: false });

		const all = await adapter.listAllObjects('snapshots');
		expect(all.map(o => o.key)).toEqual(['snapshots/1.enc', 'snapshots/2.enc']);

		await adapter.deleteObjects(['snapshots/1.enc', 'snapshots/missing.enc'], 2);
		expect(await adapter.getObject('snapshots/1.enc')).toBeNull();

		expect(await adapter.testConnection()).toEqual({ ok: true, status: 200 });

		// 确认所有请求均传 throw: false
		expect(calls.every(c => c.throw === false)).toBe(true);
	});

	it('returns parsed XML error info when testConnection fails with 403', async () => {
		const config = resolveCloudS3Config(
			{
				preset: 'aliyun-oss',
				endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
				bucket: 'novel-bucket',
				region: 'cn-hangzhou',
				addressingStyle: 'virtual-hosted',
				prefix: 'webnovel-assistant',
			},
			{ accessKeyId: 'bad', secretAccessKey: 'bad' }
		);
		expect(config).not.toBeNull();
		if (!config) return;

		const adapter = new S3StorageAdapter(config, async () => ({
			status: 403,
			headers: {},
			text: '<Error><Code>SignatureDoesNotMatch</Code><Message>Invalid signature</Message></Error>',
			arrayBuffer: new ArrayBuffer(0),
		}));

		const result = await adapter.testConnection();
		expect(result).toEqual({
			ok: false,
			status: 403,
			code: 'SignatureDoesNotMatch',
			error: 'S3 LIST failed: Invalid signature',
		});
	});
});
