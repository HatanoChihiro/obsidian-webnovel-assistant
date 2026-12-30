import type { App } from 'obsidian';
import type { CloudOfficialCredentials, CloudS3Credentials } from '../../types/cloudSnapshot';

/**
 * Obsidian SecretStorage 要求 key 为小写字母、数字和连字符
 */
export const CLOUD_S3_CREDENTIAL_SECRET_ID = 'webnovel-cloud-s3-creds';
export const CLOUD_OFFICIAL_CREDENTIAL_SECRET_ID = 'webnovel-cloud-official-creds';
export const CLOUD_OFFICIAL_DEVICE_SECRET_ID = 'webnovel-cloud-official-device-id';
export const FAST_NOTE_SYNC_TOKEN_SECRET_ID = 'webnovel-fast-note-sync-token';

const LOCAL_STORAGE_KEY_PREFIX = 'webnovel-assistant:secret:';

interface ObsidianSecretStorageLike {
	getSecret?: (id: string) => string | null;
	setSecret?: (id: string, secret: string) => void;
}

interface ObsidianAppStorageLike {
	secretStorage?: ObsidianSecretStorageLike;
	loadLocalStorage?: (key: string) => unknown;
	saveLocalStorage?: (key: string, value: unknown) => void;
}

function emptyCloudS3Credentials(): CloudS3Credentials {
	return {
		accessKeyId: '',
		secretAccessKey: '',
		encryptionPassphrase: '',
	};
}

function normalizeCredentialString(value: unknown): string {
	return typeof value === 'string' ? value : '';
}

function parseCloudS3CredentialsJson(raw: string | null): CloudS3Credentials {
	if (!raw || raw.trim().length === 0) {
		return emptyCloudS3Credentials();
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return emptyCloudS3Credentials();
		}
		const record = parsed as Record<string, unknown>;
		return {
			accessKeyId: normalizeCredentialString(record.accessKeyId),
			secretAccessKey: normalizeCredentialString(record.secretAccessKey),
			encryptionPassphrase: normalizeCredentialString(record.encryptionPassphrase),
		};
	} catch {
		return emptyCloudS3Credentials();
	}
}

function emptyOfficialCloudCredentials(deviceId = ''): CloudOfficialCredentials {
	return {
		accessToken: '',
		refreshToken: '',
		uid: '',
		email: '',
		nickname: '',
		deviceId,
	};
}

function parseOfficialCloudCredentialsJson(raw: string | null, deviceId: string): CloudOfficialCredentials {
	if (!raw || raw.trim().length === 0) {
		return emptyOfficialCloudCredentials(deviceId);
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return emptyOfficialCloudCredentials(deviceId);
		}
		const record = parsed as Record<string, unknown>;
		return {
			accessToken: normalizeCredentialString(record.accessToken),
			refreshToken: normalizeCredentialString(record.refreshToken),
			uid: normalizeCredentialString(record.uid),
			email: normalizeCredentialString(record.email),
			nickname: normalizeCredentialString(record.nickname),
			deviceId,
		};
	} catch {
		return emptyOfficialCloudCredentials(deviceId);
	}
}

function generateOfficialDeviceId(): string {
	const winCrypto = typeof window !== 'undefined' ? window.crypto : undefined;
	const webCrypto = winCrypto ?? (typeof crypto !== 'undefined' ? crypto : undefined);
	if (webCrypto && typeof webCrypto.randomUUID === 'function') {
		return `wna-${webCrypto.randomUUID()}`;
	}
	if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
		const bytes = new Uint8Array(16);
		webCrypto.getRandomValues(bytes);
		let hex = '';
		for (let i = 0; i < bytes.length; i++) {
			hex += bytes[i].toString(16).padStart(2, '0');
		}
		return `wna-${hex}`;
	}
	return `wna-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 本机凭据隔离存储
 *
 * 存储优先级：
 * 1. Obsidian 原生 SecretStorage（经运行时特性探测）
 * 2. Obsidian 按当前库隔离的 app.loadLocalStorage / app.saveLocalStorage
 * 3. 实例内存 Map 回退（仅用于无宿主存储的测试环境）
 *
 * 绝不写入插件 data.json，也不直接访问全局 window.localStorage。
 */
export class LocalCredentialStore {
	private app: App;
	private memoryFallback = new Map<string, string>();

	constructor(app: App) {
		this.app = app;
	}

	private getAppStorage(): ObsidianAppStorageLike {
		return this.app;
	}

	private getLocalStorageKey(id: string): string {
		return `${LOCAL_STORAGE_KEY_PREFIX}${id}`;
	}

	private getSecretStorage(): ObsidianSecretStorageLike | null {
		const candidate = this.getAppStorage().secretStorage;
		if (
			candidate &&
			typeof candidate === 'object' &&
			typeof candidate.getSecret === 'function' &&
			typeof candidate.setSecret === 'function'
		) {
			return candidate;
		}
		return null;
	}

	public getSecret(id: string): string | null {
		const secretStorage = this.getSecretStorage();
		if (secretStorage && typeof secretStorage.getSecret === 'function') {
			try {
				const value = secretStorage.getSecret(id);
				if (typeof value === 'string' && value.length > 0) {
					return value;
				}
				return null;
			} catch {
				// 运行时不支持或读取失败时安全降级
			}
		}

		const appStorage = this.getAppStorage();
		if (typeof appStorage.loadLocalStorage === 'function') {
			try {
				const value = appStorage.loadLocalStorage(this.getLocalStorageKey(id));
				if (typeof value === 'string' && value.length > 0) {
					return value;
				}
				return null;
			} catch {
				// 读取失败时安全降级
			}
		}

		const memValue = this.memoryFallback.get(id);
		return memValue && memValue.length > 0 ? memValue : null;
	}

	public setSecret(id: string, value: string): void {
		const secretStorage = this.getSecretStorage();
		if (secretStorage && typeof secretStorage.setSecret === 'function') {
			try {
				secretStorage.setSecret(id, value);
				return;
			} catch {
				// 写入失败时安全降级
			}
		}

		const appStorage = this.getAppStorage();
		if (typeof appStorage.saveLocalStorage === 'function') {
			try {
				appStorage.saveLocalStorage(this.getLocalStorageKey(id), value);
				return;
			} catch {
				// 写入失败时安全降级
			}
		}

		this.memoryFallback.set(id, value);
	}

	public deleteSecret(id: string): void {
		const secretStorage = this.getSecretStorage();
		if (secretStorage && typeof secretStorage.setSecret === 'function') {
			try {
				secretStorage.setSecret(id, '');
				return;
			} catch {
				// 删除失败时安全降级
			}
		}

		const appStorage = this.getAppStorage();
		if (typeof appStorage.saveLocalStorage === 'function') {
			try {
				appStorage.saveLocalStorage(this.getLocalStorageKey(id), null);
				return;
			} catch {
				// 删除失败时安全降级
			}
		}

		this.memoryFallback.delete(id);
	}

	public getCloudS3Credentials(): CloudS3Credentials {
		const raw = this.getSecret(CLOUD_S3_CREDENTIAL_SECRET_ID);
		return parseCloudS3CredentialsJson(raw);
	}

	public saveCloudS3Credentials(creds: Partial<CloudS3Credentials>): void {
		const current = this.getCloudS3Credentials();
		const merged: CloudS3Credentials = {
			accessKeyId: creds.accessKeyId !== undefined ? creds.accessKeyId.trim() : current.accessKeyId,
			secretAccessKey: creds.secretAccessKey !== undefined ? creds.secretAccessKey.trim() : current.secretAccessKey,
			encryptionPassphrase:
				creds.encryptionPassphrase !== undefined ? creds.encryptionPassphrase : current.encryptionPassphrase,
		};
		if (!merged.accessKeyId && !merged.secretAccessKey && !merged.encryptionPassphrase) {
			this.deleteSecret(CLOUD_S3_CREDENTIAL_SECRET_ID);
			return;
		}
		this.setSecret(CLOUD_S3_CREDENTIAL_SECRET_ID, JSON.stringify(merged));
	}

	public clearCloudS3Credentials(): void {
		this.deleteSecret(CLOUD_S3_CREDENTIAL_SECRET_ID);
	}

	public getOfficialCloudDeviceId(): string {
		return this.getSecret(CLOUD_OFFICIAL_DEVICE_SECRET_ID) ?? '';
	}

	public getOrCreateOfficialCloudDeviceId(): string {
		const existing = this.getOfficialCloudDeviceId();
		if (existing) {
			return existing;
		}
		const created = generateOfficialDeviceId();
		this.setSecret(CLOUD_OFFICIAL_DEVICE_SECRET_ID, created);
		return created;
	}

	public getOfficialCloudCredentials(): CloudOfficialCredentials {
		const raw = this.getSecret(CLOUD_OFFICIAL_CREDENTIAL_SECRET_ID);
		const deviceId = this.getOfficialCloudDeviceId();
		return parseOfficialCloudCredentialsJson(raw, deviceId);
	}

	public saveOfficialCloudCredentials(creds: Partial<CloudOfficialCredentials>): void {
		if (creds.deviceId !== undefined && creds.deviceId.trim().length > 0) {
			this.setSecret(CLOUD_OFFICIAL_DEVICE_SECRET_ID, creds.deviceId.trim());
		}
		const current = this.getOfficialCloudCredentials();
		const merged = {
			accessToken: creds.accessToken !== undefined ? creds.accessToken.trim() : current.accessToken,
			refreshToken: creds.refreshToken !== undefined ? creds.refreshToken.trim() : current.refreshToken,
			uid: creds.uid !== undefined ? creds.uid.trim() : current.uid,
			email: creds.email !== undefined ? creds.email.trim() : current.email,
			nickname: creds.nickname !== undefined ? creds.nickname.trim() : current.nickname,
		};
		if (!merged.accessToken && !merged.refreshToken && !merged.uid && !merged.email && !merged.nickname) {
			this.deleteSecret(CLOUD_OFFICIAL_CREDENTIAL_SECRET_ID);
			return;
		}
		this.setSecret(CLOUD_OFFICIAL_CREDENTIAL_SECRET_ID, JSON.stringify(merged));
	}

	/**
	 * 退出官方云会话时仅清除令牌与账号信息，保留本机 deviceId 以便重新登录复用同一设备槽位。
	 * 绝不影响自建 S3 凭据。
	 */
	public clearOfficialCloudSession(): void {
		this.deleteSecret(CLOUD_OFFICIAL_CREDENTIAL_SECRET_ID);
	}

	public getFastNoteSyncApiToken(): string {
		return this.getSecret(FAST_NOTE_SYNC_TOKEN_SECRET_ID) ?? '';
	}

	public saveFastNoteSyncApiToken(token: string): void {
		const trimmed = token.trim();
		if (!trimmed) {
			this.deleteSecret(FAST_NOTE_SYNC_TOKEN_SECRET_ID);
			return;
		}
		this.setSecret(FAST_NOTE_SYNC_TOKEN_SECRET_ID, trimmed);
	}

	public clearFastNoteSyncApiToken(): void {
		this.deleteSecret(FAST_NOTE_SYNC_TOKEN_SECRET_ID);
	}
}
