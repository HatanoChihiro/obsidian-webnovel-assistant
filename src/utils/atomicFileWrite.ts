import type { DataAdapter } from 'obsidian';
import { Logger } from './Logger';

type AtomicAdapterLike = Pick<DataAdapter, 'exists' | 'read' | 'write'> & {
	rename?(oldPath: string, newPath: string): Promise<void>;
	list?(path: string): Promise<{ files: string[]; folders: string[] }>;
	remove?(path: string): Promise<void>;
};

const RENAME_RETRY_DELAYS_MS = [25, 50, 100, 150];
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
let tempFileSequence = 0;

function getErrorCode(error: unknown): string | undefined {
	if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
	const code = (error as { code?: unknown }).code;
	return typeof code === 'string' ? code : undefined;
}

function sleep(ms: number): Promise<void> {
	return new Promise<void>((resolve) => {
		window.setTimeout(resolve, ms);
	});
}

async function renameWithRetry(
	adapter: AtomicAdapterLike,
	tmpPath: string,
	targetPath: string
): Promise<void> {
	let lastError: unknown;
	for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt++) {
		try {
			if (typeof adapter.rename !== 'function') {
				throw new Error('Adapter rename is unavailable');
			}
			await adapter.rename(tmpPath, targetPath);
			return;
		} catch (error) {
			lastError = error;
			const code = getErrorCode(error);
			if (!code || !RETRYABLE_RENAME_CODES.has(code) || attempt === RENAME_RETRY_DELAYS_MS.length) {
				throw error;
			}
			await sleep(RENAME_RETRY_DELAYS_MS[attempt]);
		}
	}
	throw lastError;
}

export async function tryWriteVaultFileAtomically(
	adapter: AtomicAdapterLike,
	relativePath: string,
	content: string
): Promise<boolean> {
	if (typeof adapter.rename !== 'function') return false;
	tempFileSequence += 1;
	const tmpPath = `${relativePath}.${Date.now()}.${tempFileSequence}.tmp`;
	let renamed = false;
	try {
		await adapter.write(tmpPath, content);
		await renameWithRetry(adapter, tmpPath, relativePath);
		renamed = true;
		return true;
	} catch (error) {
		if (!renamed && typeof adapter.remove === 'function') {
			try {
				await adapter.remove(tmpPath);
			} catch {
				// Ignore cleanup errors when temp file does not exist or is locked.
			}
		}
		Logger.warn(`[atomicFileWrite] 原子写入失败，将回退常规写入 (${relativePath}):`, error);
		return false;
	}
}

export async function cleanupOrphanTempFiles(
	adapter: AtomicAdapterLike,
	dirRelativePath: string,
	namePattern: RegExp
): Promise<void> {
	if (typeof adapter.list !== 'function' || typeof adapter.remove !== 'function') return;
	try {
		const listed = await adapter.list(dirRelativePath);
		for (const filePath of listed.files) {
			const slashIdx = filePath.lastIndexOf('/');
			const fileName = slashIdx >= 0 ? filePath.slice(slashIdx + 1) : filePath;
			if (!namePattern.test(fileName)) continue;
			try {
				await adapter.remove(filePath);
			} catch (error) {
				Logger.warn(`[atomicFileWrite] 清理临时文件失败 (${filePath}):`, error);
			}
		}
	} catch {
		// Best-effort cleanup only.
	}
}
