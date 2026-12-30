import { TFile, TFolder, normalizePath, type App } from 'obsidian';
import type { SeriesLoreRenameResult, WebNovelAssistantPlugin } from '../../types/plugin';
import { getDefaultFileName, getDefaultFileNameCandidates } from '../../i18n/data-keys';
import { t } from '../../i18n';
import type { LoreCategoryOption, LoreEntry } from './types';

export interface LoreDirectoryContext {
	app: App;
	plugin: WebNovelAssistantPlugin;
	bookToSeriesMap: Map<string, string>;
	fileContributions: Map<string, Map<string, Array<{ key: string; entry: LoreEntry }>>>;
	unmigratedSeriesLoreCandidates: Set<string>;
	isExplicitSingleFileLore: (file: TFile, content?: string) => boolean;
	isLorePath: (bookPath: string, parentPath: string) => boolean;
	isSeriesLorePath: (bookPath: string, parentPath: string) => boolean;
	findLoreFolder: (bookPath: string) => TFolder | null;
	findSeriesLoreFolders: (bookPath: string) => TFolder[];
	getNovelSeries: (bookPath: string) => Promise<string>;
	getBookPathForFile: (file: TFile | null) => string | null;
	getLoreFiles: (bookPath: string) => TFile[];
	getLoreEntriesInFileOrder: (bookPath: string) => LoreEntry[];
}

/**
 * 递归确保文件夹及其各层父文件夹均已创建
 */
export async function ensureFolderRecursiveOp(app: App, folderPath: string): Promise<void> {
	const normalized = folderPath.replace(/^\/+|\/+$/g, '');
	if (!normalized) return;

	const parts = normalized.split('/');
	let current = '';
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		const existing = app.vault.getAbstractFileByPath(current);
		if (!existing) {
			try {
				await app.vault.createFolder(current);
			} catch {
				// 文件夹可能已并发创建，忽略
			}
		}
	}
}

export async function getAvailableLoreCategoriesOp(
	ctx: LoreDirectoryContext,
	bookPath: string
): Promise<LoreCategoryOption[]> {
	const options: LoreCategoryOption[] = [];
	const normCurrentBook = (!bookPath || bookPath === '/') ? '' : bookPath.replace(/^\/+|\/+$/g, '');
	const currentBookName = normCurrentBook ? (normCurrentBook.split('/').pop() || normCurrentBook) : '';

	// 1. 本地分类（包括私有与本地公共）
	const localLoreFolder = ctx.findLoreFolder(bookPath);
	if (localLoreFolder) {
		const collectLocal = (folder: TFolder, prefix: string = '') => {
			const children = [...folder.children].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
			for (const child of children) {
				if (child instanceof TFile && child.extension === 'md') {
					if (ctx.isExplicitSingleFileLore(child)) continue;
					const rel = prefix ? `${prefix}/${child.basename}` : child.basename;
					options.push({
						id: child.path,
						displayName: rel,
						baseName: rel,
						file: child,
						isBorrowed: false,
						sourceBookPath: normCurrentBook || '/',
						sourceBookName: currentBookName,
						relPath: rel
					});
				} else if (child instanceof TFolder) {
					const nextPrefix = prefix ? `${prefix}/${child.name}` : child.name;
					collectLocal(child, nextPrefix);
				}
			}
		};
		collectLocal(localLoreFolder);
	}

	// 2. 同系列成员作品的公共系列分类
	const currentSeries = await ctx.getNovelSeries(bookPath);
	if (currentSeries) {
		const candidateSiblings = new Set<string>();
		if (ctx.plugin.homepageManager) {
			try {
				const folders = ctx.plugin.homepageManager.getNovelFolders();
				for (const f of folders) {
					const normF = (!f.folderPath || f.folderPath === '/') ? '/' : f.folderPath.replace(/^\/+|\/+$/g, '');
					if (normF !== (normCurrentBook || '/')) {
						candidateSiblings.add(normF);
					}
				}
			} catch {
				// ignore
			}
		}
		for (const b of ctx.bookToSeriesMap.keys()) {
			const normB = (!b || b === '/') ? '/' : b.replace(/^\/+|\/+$/g, '');
			if (normB !== (normCurrentBook || '/')) {
				candidateSiblings.add(normB);
			}
		}

		const verifiedSiblings: string[] = [];
		for (const siblingBook of candidateSiblings) {
			const freshSeries = await ctx.getNovelSeries(siblingBook);
			if (freshSeries === currentSeries) {
				verifiedSiblings.push(siblingBook);
			}
		}

		const sortedSiblings = verifiedSiblings.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

		for (const siblingBook of sortedSiblings) {
			const siblingSeriesFolders = ctx.findSeriesLoreFolders(siblingBook);
			if (siblingSeriesFolders.length === 0) continue;

			const normSibling = siblingBook === '/' ? '' : siblingBook.replace(/^\/+|\/+$/g, '');
			const siblingBookName = normSibling ? (normSibling.split('/').pop() || normSibling) : '';
			const siblingLoreFolder = ctx.findLoreFolder(siblingBook);
			const siblingLorePath = siblingLoreFolder ? siblingLoreFolder.path : '';

			const collectSiblingSeries = (folder: TFolder) => {
				const children = [...folder.children].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
				for (const child of children) {
					if (child instanceof TFile && child.extension === 'md') {
						if (ctx.isExplicitSingleFileLore(child)) continue;
						let rel = '';
						if (siblingLorePath && child.path.startsWith(`${siblingLorePath}/`)) {
							rel = child.path.slice(siblingLorePath.length + 1).replace(/\.md$/i, '');
						} else {
							const primarySeriesName = ctx.plugin.settings.seriesLoreFolderName || getDefaultFileName('seriesLoreFolderName');
							rel = `${primarySeriesName}/${child.basename}`;
						}

						options.push({
							id: child.path,
							displayName: rel,
							baseName: rel,
							file: child,
							isBorrowed: true,
							sourceBookPath: siblingBook,
							sourceBookName: siblingBookName,
							relPath: rel
						});
					} else if (child instanceof TFolder) {
						collectSiblingSeries(child);
					}
				}
			};
			for (const folder of siblingSeriesFolders) {
				collectSiblingSeries(folder);
			}
		}
	}

	// 3. 处理重名分类的显示标识（source identity / path when duplicate names）
	const relCount = new Map<string, number>();
	for (const opt of options) {
		relCount.set(opt.relPath, (relCount.get(opt.relPath) || 0) + 1);
	}

	for (const opt of options) {
		if ((relCount.get(opt.relPath) || 0) > 1) {
			opt.displayName = `${opt.relPath} (${opt.sourceBookName || opt.sourceBookPath})`;
		} else if (opt.isBorrowed) {
			opt.displayName = `${opt.relPath} (${opt.sourceBookName || opt.sourceBookPath})`;
		}
	}

	return options;
}

/**
 * 获取当前作品可供创建单文件设定的文件夹选项列表
 */
export async function getAvailableLoreFoldersOp(
	ctx: LoreDirectoryContext,
	bookPath: string
): Promise<LoreCategoryOption[]> {
	const options: LoreCategoryOption[] = [];
	const normCurrentBook = (!bookPath || bookPath === '/') ? '' : bookPath.replace(/^\/+|\/+$/g, '');
	const currentBookName = normCurrentBook ? (normCurrentBook.split('/').pop() || normCurrentBook) : '';
	const currentLoreName = ctx.plugin.settings.loreFolderName || getDefaultFileName('loreFolderName');
	const expectedLorePath = normCurrentBook ? `${normCurrentBook}/${currentLoreName}` : currentLoreName;

	// 1. 本地设定根目录及子文件夹
	const localLoreFolder = ctx.findLoreFolder(bookPath);
	if (localLoreFolder) {
		options.push({
			id: localLoreFolder.path,
			displayName: t('modal.lore-folder-root', { name: localLoreFolder.name }),
			baseName: '',
			folderPath: localLoreFolder.path,
			isFolder: true,
			isBorrowed: false,
			sourceBookPath: normCurrentBook || '/',
			sourceBookName: currentBookName,
			relPath: ''
		});
		const collectLocalFolders = (folder: TFolder, prefix: string = '') => {
			const children = [...folder.children].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
			for (const child of children) {
				if (child instanceof TFolder) {
					const nextPrefix = prefix ? `${prefix}/${child.name}` : child.name;
					options.push({
						id: child.path,
						displayName: nextPrefix,
						baseName: nextPrefix,
						folderPath: child.path,
						isFolder: true,
						isBorrowed: false,
						sourceBookPath: normCurrentBook || '/',
						sourceBookName: currentBookName,
						relPath: nextPrefix
					});
					collectLocalFolders(child, nextPrefix);
				}
			}
		};
		collectLocalFolders(localLoreFolder);
	} else {
		options.push({
			id: expectedLorePath,
			displayName: t('modal.lore-folder-root', { name: currentLoreName }),
			baseName: '',
			folderPath: expectedLorePath,
			isFolder: true,
			isBorrowed: false,
			sourceBookPath: normCurrentBook || '/',
			sourceBookName: currentBookName,
			relPath: ''
		});
	}

	// 2. 同系列成员作品的公共系列设定文件夹
	const currentSeries = await ctx.getNovelSeries(bookPath);
	if (currentSeries) {
		const candidateSiblings = new Set<string>();
		if (ctx.plugin.homepageManager) {
			try {
				const folders = ctx.plugin.homepageManager.getNovelFolders();
				for (const f of folders) {
					const normF = (!f.folderPath || f.folderPath === '/') ? '/' : f.folderPath.replace(/^\/+|\/+$/g, '');
					if (normF !== (normCurrentBook || '/')) {
						candidateSiblings.add(normF);
					}
				}
			} catch {
				// ignore
			}
		}
		for (const b of ctx.bookToSeriesMap.keys()) {
			const normB = (!b || b === '/') ? '/' : b.replace(/^\/+|\/+$/g, '');
			if (normB !== (normCurrentBook || '/')) {
				candidateSiblings.add(normB);
			}
		}

		const verifiedSiblings: string[] = [];
		for (const siblingBook of candidateSiblings) {
			const freshSeries = await ctx.getNovelSeries(siblingBook);
			if (freshSeries === currentSeries) {
				verifiedSiblings.push(siblingBook);
			}
		}

		const sortedSiblings = verifiedSiblings.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
		for (const siblingBook of sortedSiblings) {
			const siblingSeriesFolders = ctx.findSeriesLoreFolders(siblingBook);
			if (siblingSeriesFolders.length === 0) continue;
			const normSibling = siblingBook === '/' ? '' : siblingBook.replace(/^\/+|\/+$/g, '');
			const siblingBookName = normSibling ? (normSibling.split('/').pop() || normSibling) : '';
			const siblingLoreFolder = ctx.findLoreFolder(siblingBook);
			const siblingLorePath = siblingLoreFolder ? siblingLoreFolder.path : '';
			const primarySeriesName = ctx.plugin.settings.seriesLoreFolderName || getDefaultFileName('seriesLoreFolderName');

			const collectSiblingFolder = (folder: TFolder) => {
				const rel = siblingLorePath && folder.path.startsWith(`${siblingLorePath}/`)
					? folder.path.slice(siblingLorePath.length + 1)
					: primarySeriesName;
				options.push({
					id: folder.path,
					displayName: `${rel} (${siblingBookName || siblingBook})`,
					baseName: rel,
					folderPath: folder.path,
					isFolder: true,
					isBorrowed: true,
					sourceBookPath: siblingBook,
					sourceBookName: siblingBookName,
					relPath: rel
				});
				const children = [...folder.children].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
				for (const child of children) {
					if (child instanceof TFolder) {
						collectSiblingFolder(child);
					}
				}
			};
			for (const folder of siblingSeriesFolders) {
				collectSiblingFolder(folder);
			}
		}
	}

	return options;
}

/**
 * 在保存新设定前严格校验目标路径的合法性
 */
export async function validateLoreSaveDestinationOp(
	ctx: LoreDirectoryContext,
	bookPath: string,
	targetFilePath: string
): Promise<{ valid: boolean; reason?: string }> {
	if (!targetFilePath || typeof targetFilePath !== 'string') {
		return { valid: false, reason: 'Target path is empty' };
	}

	const normalized = normalizePath(targetFilePath).replace(/^\/+|\/+$/g, '');
	if (!normalized.endsWith('.md')) {
		return { valid: false, reason: 'Target file must be a Markdown file' };
	}

	const parentPath = normalized.substring(0, normalized.lastIndexOf('/'));
	const normCurrentBook = (!bookPath || bookPath === '/') ? '' : bookPath.replace(/^\/+|\/+$/g, '');

	if (ctx.isLorePath(normCurrentBook || '/', parentPath)) {
		return { valid: true };
	}

	const currentSeries = await ctx.getNovelSeries(bookPath);
	if (!currentSeries) {
		return { valid: false, reason: 'Current book does not belong to any series' };
	}

	const targetAbstract = ctx.app.vault.getAbstractFileByPath(normalized);
	let targetBook: string | null = null;
	if (targetAbstract instanceof TFile) {
		targetBook = ctx.getBookPathForFile(targetAbstract);
	} else {
		const allKnownBooks = new Set<string>();
		for (const b of ctx.bookToSeriesMap.keys()) allKnownBooks.add(b);
		for (const b of ctx.fileContributions.keys()) allKnownBooks.add(b);
		for (const b of allKnownBooks) {
			const nb = b === '/' ? '' : b;
			if (nb && (normalized === nb || normalized.startsWith(`${nb}/`))) {
				if (!targetBook || nb.length > targetBook.length) {
					targetBook = nb;
				}
			}
		}
	}

	if (!targetBook) {
		return { valid: false, reason: 'Could not determine novel book for target file' };
	}

	const targetSeries = await ctx.getNovelSeries(targetBook);
	if (!targetSeries || targetSeries !== currentSeries) {
		return { valid: false, reason: 'Target novel does not belong to the same series' };
	}

	if (!ctx.isSeriesLorePath(targetBook, parentPath)) {
		return { valid: false, reason: 'Target file is not in a public series lore folder' };
	}

	return { valid: true };
}

/**
 * 获取指定作品的全部有效设定文件列表（包含本地全部设定文件 + 同系列其他成员借用的公共系列设定文件）
 */
export function getEffectiveLoreFilesOp(
	ctx: LoreDirectoryContext,
	bookPath: string
): TFile[] {
	const results: TFile[] = [];
	const seenPaths = new Set<string>();

	const localFiles = ctx.getLoreFiles(bookPath);
	for (const file of localFiles) {
		if (!seenPaths.has(file.path)) {
			seenPaths.add(file.path);
			results.push(file);
		}
	}

	const normCurrentBook = (!bookPath || bookPath === '/') ? '/' : bookPath.replace(/^\/+|\/+$/g, '');
	const normLookup = normCurrentBook === '/' ? '' : normCurrentBook;
	const currentSeries = ctx.bookToSeriesMap.get(normCurrentBook) ?? ctx.bookToSeriesMap.get(normLookup) ?? '';

	if (currentSeries) {
		const siblings: string[] = [];
		for (const [b, s] of ctx.bookToSeriesMap.entries()) {
			const nb = (!b || b === '/') ? '/' : b.replace(/^\/+|\/+$/g, '');
			if (s === currentSeries && nb !== normCurrentBook) {
				if (!siblings.includes(nb)) {
					siblings.push(nb);
				}
			}
		}
		siblings.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

		for (const siblingBook of siblings) {
			const siblingSeriesFolders = ctx.findSeriesLoreFolders(siblingBook);
			if (siblingSeriesFolders.length === 0) continue;

			const collectFiles = (folder: TFolder) => {
				const children = [...folder.children].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
				for (const child of children) {
					if (child instanceof TFile && child.extension === 'md') {
						if (!seenPaths.has(child.path)) {
							seenPaths.add(child.path);
							results.push(child);
						}
					} else if (child instanceof TFolder) {
						collectFiles(child);
					}
				}
			};
			for (const folder of siblingSeriesFolders) {
				collectFiles(folder);
			}
		}
	}

	for (const entry of ctx.getLoreEntriesInFileOrder(bookPath)) {
		if (entry.file && !seenPaths.has(entry.file.path)) {
			seenPaths.add(entry.file.path);
			results.push(entry.file);
		}
	}

	return results;
}

/**
 * 安全递归合并源文件夹至目标文件夹路径
 */
async function mergeFolderRecursiveOp(
	app: App,
	sourceFolder: TFolder,
	targetFolderPath: string
): Promise<boolean> {
	const normTarget = normalizePath(targetFolderPath);
	if (normTarget.split('/').includes('..')) {
		console.error(`[CharacterManager] 合并路径安全校验失败，检测到非法路径: ${normTarget}`);
		return false;
	}

	let targetFolder = app.vault.getAbstractFileByPath(normTarget);
	if (!targetFolder) {
		try {
			await ensureFolderRecursiveOp(app, normTarget);
			targetFolder = app.vault.getAbstractFileByPath(normTarget);
		} catch (err) {
			console.error(`[CharacterManager] 创建目标文件夹失败: ${normTarget}`, err);
			return false;
		}
	}

	if (!(targetFolder instanceof TFolder)) {
		console.error(`[CharacterManager] 目标路径已存在且非文件夹: ${normTarget}`);
		return false;
	}

	let allSuccess = true;
	const children = [...sourceFolder.children];

	for (const child of children) {
		if (child.name.includes('/') || child.name.includes('\\') || child.name === '..' || child.name === '.') {
			allSuccess = false;
			continue;
		}

		const destPath = normalizePath(`${normTarget}/${child.name}`);
		if (!destPath.startsWith(normTarget + '/')) {
			console.error(`[CharacterManager] 路径遍历风险，跳过: ${destPath}`);
			allSuccess = false;
			continue;
		}

		const existing = app.vault.getAbstractFileByPath(destPath);

		if (child instanceof TFile) {
			if (!existing) {
				try {
					await app.fileManager.renameFile(child, destPath);
				} catch (err) {
					console.error(`[CharacterManager] 移动文件 ${child.path} 到 ${destPath} 失败:`, err);
					allSuccess = false;
				}
			} else {
				const ext = child.extension ? `.${child.extension}` : '';
				const base = child.basename || child.name.replace(/\.[^/.]+$/, '');
				let suffix = 1;
				let uniqueDestPath = normalizePath(`${normTarget}/${base} (${suffix})${ext}`);
				while (app.vault.getAbstractFileByPath(uniqueDestPath)) {
					suffix++;
					uniqueDestPath = normalizePath(`${normTarget}/${base} (${suffix})${ext}`);
				}
				try {
					await app.fileManager.renameFile(child, uniqueDestPath);
				} catch (err) {
					console.error(`[CharacterManager] 移动重名文件 ${child.path} 到 ${uniqueDestPath} 失败:`, err);
					allSuccess = false;
				}
			}
		} else if (child instanceof TFolder) {
			if (!existing) {
				try {
					await app.fileManager.renameFile(child, destPath);
				} catch (err) {
					console.error(`[CharacterManager] 移动子文件夹 ${child.path} 到 ${destPath} 失败:`, err);
					allSuccess = false;
				}
			} else if (existing instanceof TFolder) {
				const subSuccess = await mergeFolderRecursiveOp(app, child, destPath);
				if (!subSuccess) {
					allSuccess = false;
				}
				if (child.children.length === 0) {
					try {
						await app.fileManager.trashFile(child);
					} catch (err) {
						console.error(`[CharacterManager] 清理已空子文件夹 ${child.path} 失败:`, err);
						allSuccess = false;
					}
				} else {
					allSuccess = false;
				}
			} else {
				let suffix = 1;
				let uniqueFolderPath = normalizePath(`${normTarget}/${child.name} (${suffix})`);
				while (app.vault.getAbstractFileByPath(uniqueFolderPath)) {
					suffix++;
					uniqueFolderPath = normalizePath(`${normTarget}/${child.name} (${suffix})`);
				}
				try {
					await app.fileManager.renameFile(child, uniqueFolderPath);
				} catch (err) {
					console.error(`[CharacterManager] 移动冲突子文件夹 ${child.path} 到 ${uniqueFolderPath} 失败:`, err);
					allSuccess = false;
				}
			}
		}
	}

	return allSuccess;
}

/**
 * 在所有已识别的作品中安全重命名公共系列设定子文件夹
 */
export async function renameAllSeriesLoreFoldersOp(
	ctx: LoreDirectoryContext,
	oldName: string,
	newName: string
): Promise<SeriesLoreRenameResult> {
	const emptyResult: SeriesLoreRenameResult = { renamed: 0, failed: 0, total: 0 };
	if (!oldName || !newName || oldName === newName) return emptyResult;

	const cleanOld = oldName.trim();
	const cleanNew = newName.trim();
	if (!cleanOld || !cleanNew || cleanOld === cleanNew) return emptyResult;
	if (cleanNew.includes('..') || cleanNew.includes('/') || cleanNew.includes('\\')) {
		console.error(`[CharacterManager] 重命名目标名称非法: ${cleanNew}`);
		return emptyResult;
	}
	if (cleanOld.includes('..') || cleanOld.includes('/') || cleanOld.includes('\\')) {
		console.error(`[CharacterManager] 重命名源名称非法: ${cleanOld}`);
		return emptyResult;
	}

	const defaultCandidates = getDefaultFileNameCandidates('seriesLoreFolderName');
	const oldCandidates = new Set<string>();
	oldCandidates.add(cleanOld);
	if (defaultCandidates.includes(cleanOld)) {
		for (const cand of defaultCandidates) oldCandidates.add(cand);
	}

	const recognizedBooks = new Set<string>();
	if (ctx.plugin.homepageManager) {
		try {
			const folders = ctx.plugin.homepageManager.getNovelFolders();
			for (const f of folders) {
				const norm = (!f.folderPath || f.folderPath === '/') ? '/' : f.folderPath.replace(/^\/+|\/+$/g, '');
				if (norm) recognizedBooks.add(norm);
			}
		} catch {
			// ignore
		}
	}
	if (ctx.plugin.settings.workspaceFolders && ctx.plugin.settings.workspaceFolders.length > 0) {
		for (const wf of ctx.plugin.settings.workspaceFolders) {
			const normWf = wf.replace(/^\/+|\/+$/g, '');
			const folder = ctx.app.vault.getAbstractFileByPath(normWf);
			if (folder instanceof TFolder) {
				for (const child of folder.children) {
					if (child instanceof TFolder && !child.name.startsWith('.') && !child.name.startsWith('_')) {
						recognizedBooks.add(child.path);
					}
				}
			}
		}
	}
	for (const b of ctx.bookToSeriesMap.keys()) {
		const norm = (!b || b === '/') ? '/' : b.replace(/^\/+|\/+$/g, '');
		if (norm) recognizedBooks.add(norm);
	}
	for (const b of ctx.fileContributions.keys()) {
		const norm = (!b || b === '/') ? '/' : b.replace(/^\/+|\/+$/g, '');
		if (norm) recognizedBooks.add(norm);
	}
	if (recognizedBooks.size === 0) {
		const root = ctx.app.vault.getRoot();
		for (const child of root.children) {
			if (child instanceof TFolder && !child.name.startsWith('.') && !child.name.startsWith('_')) {
				recognizedBooks.add(child.path);
			}
		}
	}

	let totalCount = 0;
	let renamedCount = 0;
	let failedCount = 0;
	const unmigratedFound = new Set<string>();

	for (const bookPath of recognizedBooks) {
		const loreFolder = ctx.findLoreFolder(bookPath);
		if (!loreFolder || !(loreFolder instanceof TFolder)) {
			continue;
		}

		let oldFolder: TFolder | null = null;
		for (const cand of oldCandidates) {
			const targetSubPath = normalizePath(`${loreFolder.path}/${cand}`);
			const sub = ctx.app.vault.getAbstractFileByPath(targetSubPath);
			if (sub instanceof TFolder) {
				oldFolder = sub;
				break;
			}
		}

		if (!oldFolder) continue;
		if (oldFolder.name === cleanNew) continue;

		totalCount++;
		const newFolderPath = normalizePath(`${loreFolder.path}/${cleanNew}`);

		if (!newFolderPath.startsWith(loreFolder.path + '/') || newFolderPath.split('/').includes('..')) {
			console.error(`[CharacterManager] 路径安全校验失败，禁止逃逸作品设定目录: ${newFolderPath}`);
			failedCount++;
			unmigratedFound.add(oldFolder.name);
			continue;
		}

		let workSuccess = false;
		try {
			const existingTarget = ctx.app.vault.getAbstractFileByPath(newFolderPath);

			if (!existingTarget) {
				await ctx.app.fileManager.renameFile(oldFolder, newFolderPath);
				workSuccess = true;
			} else if (existingTarget instanceof TFolder) {
				const mergeSuccess = await mergeFolderRecursiveOp(ctx.app, oldFolder, newFolderPath);
				if (oldFolder.children.length === 0) {
					try {
						await ctx.app.fileManager.trashFile(oldFolder);
					} catch (err) {
						console.error(`[CharacterManager] 删除已空旧文件夹 ${oldFolder.path} 失败:`, err);
					}
					workSuccess = mergeSuccess;
				} else {
					workSuccess = false;
				}
			} else {
				console.warn(`[CharacterManager] 目标路径 ${newFolderPath} 已存在且非文件夹，跳过以避免数据损坏`);
				workSuccess = false;
			}
		} catch (err) {
			console.error(`[CharacterManager] 重命名公共设定子文件夹 ${oldFolder.path} 失败:`, err);
			workSuccess = false;
		}

		if (workSuccess) {
			renamedCount++;
		} else {
			failedCount++;
			unmigratedFound.add(oldFolder.name);
		}
	}

	if (unmigratedFound.size > 0) {
		for (const name of unmigratedFound) {
			ctx.unmigratedSeriesLoreCandidates.add(name);
		}
	} else if (failedCount === 0) {
		ctx.unmigratedSeriesLoreCandidates.delete(cleanOld);
		for (const cand of oldCandidates) {
			ctx.unmigratedSeriesLoreCandidates.delete(cand);
		}
	}

	return {
		renamed: renamedCount,
		failed: failedCount,
		total: totalCount
	};
}
