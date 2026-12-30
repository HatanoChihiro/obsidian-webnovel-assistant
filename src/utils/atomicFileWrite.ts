import type { DataAdapter } from 'obsidian';
import { Logger } from './Logger';
import { isDesktop } from './platform';

export interface DesktopFsFileHandle {
	writeFile(data: string, encoding?: 'utf8'): Promise<void>;
	sync(): Promise<void>;
	close(): Promise<void>;
}

export interface DesktopFsPromises {
	open(path: string, flags: string): Promise<DesktopFsFileHandle>;
	rename(oldPath: string, newPath: string): Promise<void>;
	unlink(path: string): Promise<void>;
	mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>;
	readdir(path: string): Promise<string[]>;
}

export interface DesktopFsModule {
	promises: DesktopFsPromises;
}

export interface DesktopPathModule {
	join(...paths: string[]): string;
	dirname(path: string): string;
}

export interface DesktopFsDeps {
	fs: DesktopFsModule;
	path: DesktopPathModule;
}

type AtomicAdapterLike = Pick<DataAdapter, 'exists' | 'read' | 'write'> & {
	getBasePath?(): string;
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

function isDesktopFsModule(value: unknown): value is DesktopFsModule {
	if (!value || typeof value !== 'object' || !('promises' in value)) return false;
	const promises = (value as { promises?: unknown }).promises;
	if (!promises || typeof promises !== 'object') return false;
	const p = promises as Record<string, unknown>;
	return (
		typeof p.open === 'function' &&
		typeof p.rename === 'function' &&
		typeof p.unlink === 'function' &&
		typeof p.mkdir === 'function' &&
		typeof p.readdir === 'function'
	);
}

function isDesktopPathModule(value: unknown): value is DesktopPathModule {
	if (!value || typeof value !== 'object') return false;
	const p = value as Record<string, unknown>;
	return typeof p.join === 'function' && typeof p.dirname === 'function';
}

function resolveDesktopFsDeps(): DesktopFsDeps | null {
	if (!isDesktop()) return null;
	if (typeof window === 'undefined' || typeof window.require !== 'function') return null;
	try {
		const fsMod = window.require('fs');
		const pathMod = window.require('path');
		if (!isDesktopFsModule(fsMod) || !isDesktopPathModule(pathMod)) return null;
		return { fs: fsMod, path: pathMod };
	} catch {
		return null;
	}
}

function resolveAdapterAbsolutePath(
	adapter: AtomicAdapterLike,
	relativePath: string,
	pathMod: DesktopPathModule
): string | null {
	if (typeof adapter.getBasePath !== 'function') return null;
	try {
		const basePath = adapter.getBasePath();
		if (typeof basePath !== 'string' || basePath.length === 0) return null;
		const segments = relativePath.split('/').filter(Boolean);
		return pathMod.join(basePath, ...segments);
	} catch {
		return null;
	}
}

function sleep(ms: number): Promise<void> {
	return new Promise<void>((resolve) => {
		window.setTimeout(resolve, ms);
	});
}

async function renameWithRetry(
	fsMod: DesktopFsModule,
	tmpPath: string,
	targetAbsPath: string
): Promise<void> {
	let lastError: unknown;
	for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt++) {
		try {
			await fsMod.promises.rename(tmpPath, targetAbsPath);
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

async function syncDirectoryBestEffort(fsMod: DesktopFsModule, dirAbsPath: string): Promise<void> {
	let dirHandle: DesktopFsFileHandle | null = null;
	try {
		dirHandle = await fsMod.promises.open(dirAbsPath, 'r');
		await dirHandle.sync();
	} catch {
		// Directory fsync is unsupported on Windows (EPERM/EINVAL/EISDIR) and safe to ignore.
	} finally {
		if (dirHandle) {
			try {
				await dirHandle.close();
			} catch {
				// Best-effort close.
			}
		}
	}
}

async function writeFileAtomically(
	targetAbsPath: string,
	content: string,
	deps: DesktopFsDeps
): Promise<void> {
	const dirAbsPath = deps.path.dirname(targetAbsPath);
	await deps.fs.promises.mkdir(dirAbsPath, { recursive: true });
	tempFileSequence += 1;
	const tmpPath = `${targetAbsPath}.${Date.now()}.${tempFileSequence}.tmp`;
	let handle: DesktopFsFileHandle | null = null;
	let renamed = false;
	try {
		handle = await deps.fs.promises.open(tmpPath, 'w');
		try {
			await handle.writeFile(content, 'utf8');
			await handle.sync();
		} finally {
			await handle.close();
			handle = null;
		}
		await renameWithRetry(deps.fs, tmpPath, targetAbsPath);
		renamed = true;
		await syncDirectoryBestEffort(deps.fs, dirAbsPath);
	} catch (error) {
		if (!renamed) {
			try {
				await deps.fs.promises.unlink(tmpPath);
			} catch {
				// Ignore cleanup errors when temp file does not exist or is locked.
			}
		}
		throw error;
	}
}

export async function tryWriteVaultFileAtomically(
	adapter: AtomicAdapterLike,
	relativePath: string,
	content: string,
	depsOverride?: DesktopFsDeps
): Promise<boolean> {
	const deps = depsOverride ?? resolveDesktopFsDeps();
	if (!deps) return false;
	const absPath = resolveAdapterAbsolutePath(adapter, relativePath, deps.path);
	if (!absPath) return false;
	try {
		await writeFileAtomically(absPath, content, deps);
		return true;
	} catch (error) {
		Logger.warn(`[atomicFileWrite] 原子写入失败，将回退常规写入 (${relativePath}):`, error);
		return false;
	}
}

export async function tryFsyncVaultFile(
	adapter: AtomicAdapterLike,
	relativePath: string,
	depsOverride?: DesktopFsDeps
): Promise<boolean> {
	const deps = depsOverride ?? resolveDesktopFsDeps();
	if (!deps) return false;
	const absPath = resolveAdapterAbsolutePath(adapter, relativePath, deps.path);
	if (!absPath) return false;
	let handle: DesktopFsFileHandle | null = null;
	try {
		handle = await deps.fs.promises.open(absPath, 'r+');
		await handle.sync();
		return true;
	} catch (error) {
		Logger.warn(`[atomicFileWrite] 文件刷盘失败 (${relativePath}):`, error);
		return false;
	} finally {
		if (handle) {
			try {
				await handle.close();
			} catch {
				// Best-effort close.
			}
		}
	}
}

export async function cleanupOrphanTempFiles(
	adapter: AtomicAdapterLike,
	dirRelativePath: string,
	namePattern: RegExp,
	depsOverride?: DesktopFsDeps
): Promise<void> {
	const deps = depsOverride ?? resolveDesktopFsDeps();
	const absDir = deps ? resolveAdapterAbsolutePath(adapter, dirRelativePath, deps.path) : null;
	if (deps && absDir) {
		try {
			const entries = await deps.fs.promises.readdir(absDir);
			for (const entry of entries) {
				if (!namePattern.test(entry)) continue;
				try {
					await deps.fs.promises.unlink(deps.path.join(absDir, entry));
				} catch (error) {
					Logger.warn(`[atomicFileWrite] 清理临时文件失败 (${entry}):`, error);
				}
			}
		} catch {
			// Directory may not exist yet or cannot be read; safe to skip.
		}
		return;
	}

	if (typeof adapter.list === 'function' && typeof adapter.remove === 'function') {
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
}
