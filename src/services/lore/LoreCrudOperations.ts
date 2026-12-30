import { TFile, TFolder, normalizePath, parseYaml, type App } from 'obsidian';
import type { WebNovelAssistantPlugin } from '../../types/plugin';
import { showPluginNotice, showWarningNotice } from '../PluginNoticeService';
import { getDefaultFileName, getLoreLabel } from '../../i18n/data-keys';
import { t } from '../../i18n';
import { SINGLE_LORE_FRONTMATTER_KEY } from '../../utils/validation';
import { trimBlankLines } from '../LoreTemplateService';
import {
	areScopesEqual,
	cloneEvolutionStage,
	cloneExitInfo,
	cloneRelationItem,
	formatEvolutionSection,
	formatExitLine,
	formatRelationLine,
	type LoreEvolutionStage,
	type LoreExitInfo,
	type LoreRelationItem
} from './LoreEvolutionModel';
import {
	applyMirrorRelationsForTarget,
	planBidirectionalTargets
} from './LoreBidirectionalSyncService';
import {
	locateLoreChunk,
	locateLoreChunkFromIndex,
	parseChunkFields,
	reorderLoreContent
} from './LoreChunkParser';
import {
	cleanLoreHeading,
	type CreateLoreEntryOptions,
	type IndexedLoreFile,
	type LoreEntry,
	type LoreSnapshot,
	type UpdateLoreInput
} from './types';

export interface LoreCrudContext {
	app: App;
	plugin: WebNovelAssistantPlugin;
	isExplicitSingleFileLore: (file: TFile, content?: string) => boolean;
	isSingleFileLoreEntry: (entry: LoreEntry) => boolean;
	isBorrowedLoreEntry: (entry: LoreEntry, contextBookPath?: string) => boolean;
	getBookPathForFile: (file: TFile | null) => string | null;
	getIndexedLoreFile: (file: TFile) => Promise<IndexedLoreFile>;
	invalidateFileIndex: (filePath: string) => void;
	getCharacterFile: (bookPath: string, characterName: string) => LoreEntry | null;
	getLoreFiles: (bookPath: string) => TFile[];
	findLoreFolder: (bookPath: string) => TFolder | null;
	validateLoreSaveDestination: (bookPath: string, targetFilePath: string) => Promise<{ valid: boolean; reason?: string }>;
	ensureFolderRecursive: (folderPath: string) => Promise<void>;
	getFileTreePathComparator: () => (pathA: string, pathB: string) => number;
	refreshFileTreeOrder: () => boolean;
	rebuildCache: () => Promise<void>;
	bumpCacheAndNotify: () => void;
}

export async function moveLoreItemOp(
	ctx: LoreCrudContext,
	fromEntry: LoreEntry,
	toEntry: LoreEntry,
	insertAfter: boolean
): Promise<boolean> {
	if (fromEntry.file.path !== toEntry.file.path) {
		showWarningNotice(t('character.cross-file-sort-not-supported'));
		return false;
	}

	const file = fromEntry.file;
	let moved = false;

	if (typeof ctx.app.vault.process === 'function') {
		await ctx.app.vault.process(file, (data) => {
			const result = reorderLoreContent(
				file,
				data,
				fromEntry.heading,
				toEntry.heading,
				insertAfter,
				ctx.isExplicitSingleFileLore(file, data)
			);
			moved = result.changed;
			return result.changed ? result.nextContent : data;
		});
		return moved;
	}

	const content = await ctx.app.vault.read(file);
	const result = reorderLoreContent(
		file,
		content,
		fromEntry.heading,
		toEntry.heading,
		insertAfter,
		ctx.isExplicitSingleFileLore(file, content)
	);
	if (!result.changed) return false;
	await ctx.app.vault.modify(file, result.nextContent);
	return true;
}

export async function moveSingleFileLoreItemOp(
	ctx: LoreCrudContext,
	fromEntry: LoreEntry,
	toEntry: LoreEntry,
	insertAfter: boolean
): Promise<boolean> {
	if (!fromEntry?.file || !toEntry?.file) return false;
	if (fromEntry.file.path === toEntry.file.path) return false;

	const fromParent = fromEntry.file.parent;
	const toParent = toEntry.file.parent;
	const fromParentPath = fromParent?.path ?? '';
	const toParentPath = toParent?.path ?? '';
	if (!fromParent || fromParentPath !== toParentPath) {
		showWarningNotice(t('error.cross-file-drag-not-supported'));
		return false;
	}
	if (!ctx.isSingleFileLoreEntry(fromEntry) || !ctx.isSingleFileLoreEntry(toEntry)) {
		showWarningNotice(t('error.cross-file-drag-not-supported'));
		return false;
	}

	const comparePaths = ctx.getFileTreePathComparator();
	const siblings = fromParent.children
		.map(child => child.path)
		.sort((a, b) => comparePaths(a, b));

	const fromIdx = siblings.indexOf(fromEntry.file.path);
	if (fromIdx === -1) return false;
	siblings.splice(fromIdx, 1);

	const toIdx = siblings.indexOf(toEntry.file.path);
	if (toIdx === -1) return false;
	siblings.splice(toIdx + (insertAfter ? 1 : 0), 0, fromEntry.file.path);

	const newOrder: Record<string, number> = { ...(ctx.plugin.settings?.customSortOrder || {}) };
	for (let i = 0; i < siblings.length; i++) {
		newOrder[siblings[i]] = (i + 1) * 1000;
	}

	ctx.plugin.settings.customSortOrder = newOrder;
	if (typeof ctx.plugin.saveSettings === 'function') {
		await ctx.plugin.saveSettings();
	}
	ctx.plugin.fileExplorerPatcher?.refreshAllExplorers?.();
	ctx.refreshFileTreeOrder();
	return true;
}

export async function getLoreContentOp(ctx: LoreCrudContext, entry: LoreEntry): Promise<string> {
	const fileCache = ctx.app.metadataCache.getFileCache(entry.file);
	const content = await ctx.app.vault.cachedRead(entry.file);
	const lines = content.split('\n');
	const isExplicitSingle = ctx.isExplicitSingleFileLore(entry.file, content);

	if (!isExplicitSingle && fileCache && fileCache.headings) {
		for (let i = 0; i < fileCache.headings.length; i++) {
			const h = fileCache.headings[i];
			if (h.level === 2 && cleanLoreHeading(h.heading) === cleanLoreHeading(entry.heading)) {
				const startLine = h.position.start.line;
				let nextLevelH = null;
				for (let j = i + 1; j < fileCache.headings.length; j++) {
					if (fileCache.headings[j].level <= h.level) {
						nextLevelH = fileCache.headings[j];
						break;
					}
				}
				const endLine = nextLevelH ? nextLevelH.position.start.line - 1 : lines.length - 1;
				const bodyLines = lines.slice(startLine + 1, endLine + 1);
				return bodyLines.join('\n').replace(/<!--\s*wn-important\s*-->\r?\n?/g, '').trim();
			}
		}
	}

	if (cleanLoreHeading(entry.heading) === cleanLoreHeading(entry.file.basename)) {
		let body = content;
		if (body.startsWith('---\n') || body.startsWith('---\r\n')) {
			const endMatch = body.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
			if (endMatch) {
				body = body.slice(endMatch[0].length);
			}
		}
		body = body.replace(/^\s*#\s+[^\n]*\r?\n/, '');
		return body.replace(/<!--\s*wn-important\s*-->\r?\n?/g, '').trim();
	}

	return '';
}

export async function updateLoreContentOp(
	ctx: LoreCrudContext,
	entry: LoreEntry,
	newContent: string
): Promise<boolean> {
	const file = entry.file;
	const fileCache = ctx.app.metadataCache.getFileCache(file);

	let updated = false;
	await ctx.app.vault.process(file, (data) => {
		const lines = data.split('\n');
		const isExplicitSingle = ctx.isExplicitSingleFileLore(file, data);
		if (!isExplicitSingle && fileCache && fileCache.headings) {
			for (let i = 0; i < fileCache.headings.length; i++) {
				const h = fileCache.headings[i];
				if (h.level === 2 && cleanLoreHeading(h.heading) === cleanLoreHeading(entry.heading)) {
					const startLine = h.position.start.line;
					let nextLevelH = null;
					for (let j = i + 1; j < fileCache.headings.length; j++) {
						if (fileCache.headings[j].level <= h.level) {
							nextLevelH = fileCache.headings[j];
							break;
						}
					}
					const endLine = nextLevelH ? nextLevelH.position.start.line - 1 : lines.length - 1;

					const oldBody = lines.slice(startLine + 1, endLine + 1).join('\n');
					const isImportant = entry.important ?? /<!--\s*wn-important\s*-->/.test(oldBody);

					const cleanNew = newContent.replace(/<!--\s*wn-important\s*-->\r?\n?/g, '').trim();
					const finalChunk = isImportant ? (cleanNew ? `<!-- wn-important -->\n${cleanNew}` : '<!-- wn-important -->') : cleanNew;
					const newLines = finalChunk ? finalChunk.split('\n') : [];
					lines.splice(startLine + 1, endLine - startLine, ...newLines);
					updated = true;
					return lines.join('\n');
				}
			}
		}

		if (cleanLoreHeading(entry.heading) === cleanLoreHeading(file.basename)) {
			let prefix = '';
			let rest = data;
			if (rest.startsWith('---\n') || rest.startsWith('---\r\n')) {
				const endMatch = rest.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
				if (endMatch) {
					prefix += endMatch[0];
					rest = rest.slice(endMatch[0].length);
				}
			}
			const h1Match = rest.match(/^\s*#\s+[^\n]*\r?\n/);
			if (h1Match) {
				prefix += h1Match[0];
				rest = rest.slice(h1Match[0].length);
			}
			const isImportant = entry.important ?? /<!--\s*wn-important\s*-->/.test(rest);
			const cleanNew = newContent.replace(/<!--\s*wn-important\s*-->\r?\n?/g, '').trim();
			const finalContent = isImportant ? (cleanNew ? `<!-- wn-important -->\n${cleanNew}` : '<!-- wn-important -->') : cleanNew;
			updated = true;
			return (prefix ? prefix + (prefix.endsWith('\n') ? '' : '\n') : '') + finalContent + '\n';
		}

		return data;
	});
	return updated;
}

export async function toggleLoreImportanceOp(ctx: LoreCrudContext, entry: LoreEntry): Promise<boolean> {
	const file = entry.file;
	const fileCache = ctx.app.metadataCache.getFileCache(file);
	let nextState = !entry.important;

	await ctx.app.vault.process(file, (data) => {
		const lines = data.split('\n');
		const isExplicitSingle = ctx.isExplicitSingleFileLore(file, data);
		if (!isExplicitSingle && fileCache && fileCache.headings) {
			for (let i = 0; i < fileCache.headings.length; i++) {
				const h = fileCache.headings[i];
				if (h.level === 2 && cleanLoreHeading(h.heading) === cleanLoreHeading(entry.heading)) {
					const startLine = h.position.start.line;
					let nextLevelH = null;
					for (let j = i + 1; j < fileCache.headings.length; j++) {
						if (fileCache.headings[j].level <= h.level) {
							nextLevelH = fileCache.headings[j];
							break;
						}
					}
					const endLine = nextLevelH ? nextLevelH.position.start.line - 1 : lines.length - 1;
					const bodyLines = lines.slice(startLine + 1, endLine + 1);
					const bodyText = bodyLines.join('\n');
					const hasMarker = /<!--\s*wn-important\s*-->/.test(bodyText);
					nextState = !hasMarker;

					const cleanBody = bodyText.replace(/<!--\s*wn-important\s*-->\r?\n?/g, '').trim();
					const finalChunk = nextState
						? (cleanBody ? `<!-- wn-important -->\n${cleanBody}` : '<!-- wn-important -->')
						: cleanBody;
					const newLines = finalChunk ? finalChunk.split('\n') : [];
					lines.splice(startLine + 1, endLine - startLine, ...newLines);
					return lines.join('\n');
				}
			}
		}

		if (cleanLoreHeading(entry.heading) === cleanLoreHeading(file.basename)) {
			const hasMarker = /<!--\s*wn-important\s*-->/.test(data);
			nextState = !hasMarker;

			let prefix = '';
			let rest = data;
			if (rest.startsWith('---\n') || rest.startsWith('---\r\n')) {
				const endMatch = rest.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
				if (endMatch) {
					prefix += endMatch[0];
					rest = rest.slice(endMatch[0].length);
				}
			}
			const h1Match = rest.match(/^\s*#\s+[^\n]*\r?\n/);
			if (h1Match) {
				prefix += h1Match[0];
				rest = rest.slice(h1Match[0].length);
			}

			const cleanRest = rest.replace(/<!--\s*wn-important\s*-->\r?\n?/g, '').trim();
			const finalContent = nextState
				? (cleanRest ? `<!-- wn-important -->\n${cleanRest}` : '<!-- wn-important -->')
				: cleanRest;
			return (prefix ? prefix + (prefix.endsWith('\n') ? '' : '\n') : '') + finalContent + '\n';
		}

		return data;
	});

	entry.important = nextState;
	ctx.bumpCacheAndNotify();
	return nextState;
}

export async function createLoreEntryOp(
	ctx: LoreCrudContext,
	bookPath: string,
	loreCategory: string,
	loreName: string,
	loreAliases: string,
	loreType: string,
	loreDescription: string,
	loreRelations: LoreRelationItem[],
	targetFilePath?: string,
	templateContent?: string,
	loreEvolutions?: LoreEvolutionStage[],
	loreExit?: LoreExitInfo,
	options?: CreateLoreEntryOptions
): Promise<boolean> {
	const isSingleFileMode = Boolean(options?.singleFile);
	const trimmedName = loreName.trim();
	let filePath: string;
	let targetFile: TFile | null = null;

	if (isSingleFileMode) {
		if (
			!trimmedName
			|| trimmedName === '.'
			|| trimmedName === '..'
			|| /[\\/:*?"<>|]/.test(trimmedName)
		) {
			showWarningNotice(t('notice.lore-name-invalid'));
			return false;
		}

		let targetDir = '';
		if (options?.targetFolderPath) {
			targetDir = normalizePath(options.targetFolderPath).replace(/^\/+|\/+$/g, '');
		} else {
			let loreFolder = ctx.findLoreFolder(bookPath);
			const currentLoreName = ctx.plugin.settings.loreFolderName || getDefaultFileName('loreFolderName');
			const norm = (!bookPath || bookPath === '/') ? '' : bookPath.replace(/^\/+|\/+$/g, '');
			const expectedLorePath = norm ? `${norm}/${currentLoreName}` : currentLoreName;

			if (!loreFolder) {
				try {
					await ctx.ensureFolderRecursive(expectedLorePath);
					const abstractFile = ctx.app.vault.getAbstractFileByPath(expectedLorePath);
					loreFolder = abstractFile instanceof TFolder ? abstractFile : null;
				} catch {
					const abstractFile = ctx.app.vault.getAbstractFileByPath(expectedLorePath);
					loreFolder = abstractFile instanceof TFolder ? abstractFile : null;
				}
				if (!loreFolder) {
					showWarningNotice(t('modal.lore-cannot-create-folder'));
					return false;
				}
			}

			const loreFolderPath = loreFolder instanceof Object && 'path' in loreFolder ? (loreFolder as { path: string }).path : expectedLorePath;
			const normalizedCategory = loreCategory.replace(/\.md$/i, '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
			if (normalizedCategory && normalizedCategory.split('/').some(seg => seg === '..' || seg === '.')) {
				showWarningNotice(t('notice.invalid-lore-destination'));
				return false;
			}
			targetDir = normalizedCategory ? `${loreFolderPath}/${normalizedCategory}` : loreFolderPath;
		}

		filePath = normalizePath(targetDir ? `${targetDir}/${trimmedName}.md` : `${trimmedName}.md`);
		const validation = await ctx.validateLoreSaveDestination(bookPath, filePath);
		if (!validation.valid) {
			showWarningNotice(t('notice.invalid-lore-destination'));
			return false;
		}

		const existing = ctx.app.vault.getAbstractFileByPath(filePath);
		if (existing) {
			showWarningNotice(t('notice.lore-name-exists', { name: trimmedName }));
			return false;
		}

		await ctx.ensureFolderRecursive(targetDir);
	} else if (targetFilePath) {
		const validation = await ctx.validateLoreSaveDestination(bookPath, targetFilePath);
		if (!validation.valid) {
			showWarningNotice(t('notice.invalid-lore-destination'));
			return false;
		}
		filePath = normalizePath(targetFilePath);
		const abstractFile = ctx.app.vault.getAbstractFileByPath(filePath);
		if (abstractFile instanceof TFile) {
			targetFile = abstractFile;
		} else {
			showWarningNotice(t('notice.invalid-lore-destination'));
			return false;
		}
	} else {
		let loreFolder = ctx.findLoreFolder(bookPath);
		const currentLoreName = ctx.plugin.settings.loreFolderName || getDefaultFileName('loreFolderName');
		const norm = (!bookPath || bookPath === '/') ? '' : bookPath.replace(/^\/+|\/+$/g, '');
		const expectedLorePath = norm ? `${norm}/${currentLoreName}` : currentLoreName;

		if (!loreFolder) {
			try {
				await ctx.ensureFolderRecursive(expectedLorePath);
				const abstractFile = ctx.app.vault.getAbstractFileByPath(expectedLorePath);
				loreFolder = abstractFile instanceof TFolder ? abstractFile : null;
			} catch {
				const abstractFile = ctx.app.vault.getAbstractFileByPath(expectedLorePath);
				loreFolder = abstractFile instanceof TFolder ? abstractFile : null;
			}
			if (!loreFolder) {
				showWarningNotice(t('modal.lore-cannot-create-folder'));
				return false;
			}
		}

		const loreFolderPath = loreFolder instanceof Object && 'path' in loreFolder ? (loreFolder as { path: string }).path : expectedLorePath;
		const normalizedCategory = loreCategory.replace(/\.md$/i, '').trim();
		filePath = `${loreFolderPath}/${normalizedCategory}.md`;

		const lastSlash = filePath.lastIndexOf('/');
		if (lastSlash !== -1) {
			const parentDirPath = filePath.substring(0, lastSlash);
			await ctx.ensureFolderRecursive(parentDirPath);
		}

		const abstractFile = ctx.app.vault.getAbstractFileByPath(filePath);
		if (abstractFile instanceof TFile) {
			targetFile = abstractFile;
		}
	}

	let contentToAppend = isSingleFileMode
		? `---\n${SINGLE_LORE_FRONTMATTER_KEY}: true\n---\n\n# ${trimmedName}\n\n`
		: `\n\n## ${trimmedName}\n\n`;
	if (loreAliases.trim()) {
		contentToAppend += `**${getLoreLabel('alias')}**：${loreAliases.trim()}\n`;
	}
	if (loreType.trim()) {
		contentToAppend += `**${getLoreLabel('type')}**：${loreType.trim()}\n`;
	}
	const exitLine = formatExitLine(loreExit);
	if (exitLine) {
		contentToAppend += `${exitLine}\n`;
	}
	if (loreDescription.trim()) {
		contentToAppend += `${loreDescription.trim()}\n`;
	}

	if (templateContent && templateContent.trim()) {
		const trimmedTemplate = trimBlankLines(templateContent);
		if (!contentToAppend.endsWith('\n\n')) {
			contentToAppend += '\n';
		}
		contentToAppend += `${trimmedTemplate}\n`;
	}

	const validRelations = loreRelations.filter(r => r.label.trim() && r.target.trim());
	if (validRelations.length > 0) {
		contentToAppend += `\n### ${getLoreLabel('relation')}\n`;
		for (const rel of validRelations) {
			const targetStrRaw = rel.target.trim();
			const rawTargets = targetStrRaw.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
			const formattedTargets = rawTargets.map(target => {
				if (target.startsWith('[[')) return target;
				const entry = ctx.getCharacterFile(bookPath, target);
				if (entry) {
					const normEntryPath = entry.file.path.replace(/\\/g, '/').replace(/^\/+/, '');
					const normCurrentPath = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
					const isSameFile = (targetFile && entry.file === targetFile) || normEntryPath === normCurrentPath;

					if (isSameFile) {
						return target === entry.heading ? `[[#${entry.heading}]]` : `[[#${entry.heading}|${target}]]`;
					}

					const linkPath = (ctx.app?.metadataCache?.fileToLinktext
						? ctx.app.metadataCache.fileToLinktext(entry.file, filePath, true)
						: entry.file.basename) || entry.file.basename;

					if (entry.file.basename === entry.heading) {
						return target === entry.heading ? `[[${linkPath}]]` : `[[${linkPath}|${target}]]`;
					}

					return `[[${linkPath}#${entry.heading}|${target}]]`;
				}
				return `[[#${target}]]`;
			});
			const targetStr = formattedTargets.join('、');
			contentToAppend += `${formatRelationLine(rel, targetStr)}\n`;
		}
	}

	if (loreEvolutions && loreEvolutions.length > 0) {
		const evolutionBlock = formatEvolutionSection(loreEvolutions);
		if (evolutionBlock) {
			contentToAppend += `\n${evolutionBlock}\n`;
		}
	}

	if (targetFile) {
		await ctx.app.vault.append(targetFile, contentToAppend);
	} else {
		await ctx.app.vault.create(filePath, contentToAppend.trimStart());
	}

	await ctx.rebuildCache();
	if (validRelations.some(r => r.bidirectional)) {
		await syncBidirectionalRelationsOp(ctx, {
			bookPath,
			contextBookPath: bookPath,
			sourceName: trimmedName,
			oldSourceName: trimmedName,
			previousRelations: [],
			nextRelations: validRelations
		});
	}
	showPluginNotice(t('modal.lore-saved'));
	return true;
}

export async function getLoreSnapshotOp(
	ctx: LoreCrudContext,
	entry: LoreEntry,
	contextBookPath?: string
): Promise<LoreSnapshot | null> {
	if (!entry || !entry.file) return null;

	const targetAbstract = ctx.app.vault.getAbstractFileByPath(entry.file.path);
	if (targetAbstract !== undefined && targetAbstract !== entry.file) {
		return null;
	}

	let indexed: IndexedLoreFile;
	try {
		indexed = await ctx.getIndexedLoreFile(entry.file);
	} catch {
		return null;
	}
	const content = indexed.content;

	const chunk = locateLoreChunkFromIndex(indexed, entry.heading, entry.file);
	if (chunk.isDuplicate || (chunk.headingLineIndex === -1 && !chunk.isSingleFile)) {
		return null;
	}

	const rawChunk = chunk.isSingleFile
		? content
		: chunk.lines.slice(chunk.headingLineIndex, chunk.chunkEndLine).join('\n');

	const parsed = parseChunkFields(chunk.lines, chunk.chunkStartLine, chunk.chunkEndLine);
	const bookPath = ctx.getBookPathForFile(entry.file) || '';
	const loreFolder = ctx.findLoreFolder(bookPath);
	const loreFolderPath = loreFolder ? loreFolder.path : '';
	let categoryDisplayName = entry.file.basename;
	let category = entry.file.basename;

	if (chunk.isSingleFile) {
		const parentFolder = entry.file.parent;
		if (parentFolder) {
			category = parentFolder.name;
			if (loreFolderPath && parentFolder.path.startsWith(`${loreFolderPath}/`)) {
				categoryDisplayName = parentFolder.path.slice(loreFolderPath.length + 1) || parentFolder.name;
			} else {
				categoryDisplayName = parentFolder.name;
			}
		}

		let frontmatter: unknown;
		try {
			frontmatter = chunk.frontmatterEndLine >= 0 ? parseYaml(chunk.lines.slice(1, chunk.frontmatterEndLine).join('\n')) : null;
		} catch {
			return null;
		}
		if (frontmatter && typeof frontmatter === 'object' && !Array.isArray(frontmatter)) {
			const fm = frontmatter as Record<string, unknown>;
			const rawFmAliases = fm['aliases'] ?? fm['alias'] ?? fm['别名'] ?? fm['別名'];
			const fmList: string[] = [];
			if (Array.isArray(rawFmAliases)) {
				for (const a of rawFmAliases) {
					if (typeof a === 'string' || typeof a === 'number') {
						const cleanA = String(a).trim();
						if (cleanA) fmList.push(cleanA);
					}
				}
			} else if (typeof rawFmAliases === 'string' && rawFmAliases.trim()) {
				for (const a of rawFmAliases.split(/[,，、/|;；]/)) {
					const cleanA = a.trim();
					if (cleanA) fmList.push(cleanA);
				}
			}
			if (fmList.length > 0) {
				const existingList = parsed.aliases ? parsed.aliases.split(/[,，、/|;；]/).map(s => s.trim()).filter(Boolean) : [];
				for (const fmA of fmList) {
					if (!existingList.includes(fmA)) {
						existingList.push(fmA);
					}
				}
				parsed.aliases = existingList.join(', ');
			}
		}
	} else if (loreFolderPath && entry.file.path.startsWith(`${loreFolderPath}/`)) {
		categoryDisplayName = entry.file.path.slice(loreFolderPath.length + 1).replace(/\.md$/i, '') || entry.file.basename;
	}

	const isBorrowed = ctx.isBorrowedLoreEntry(entry, contextBookPath);

	return {
		name: cleanLoreHeading(entry.heading),
		category,
		categoryDisplayName,
		type: parsed.type,
		aliases: parsed.aliases,
		body: [parsed.body, parsed.retainedTail].filter(Boolean).join('\n\n'),
		relations: parsed.relations,
		rawRelationItems: parsed.rawRelationItems,
		evolutions: parsed.evolutions,
		evolutionHeading: parsed.evolutionHeading,
		evolutionProse: parsed.evolutionProse,
		exit: parsed.exit,
		important: entry.important ?? parsed.important,
		isBorrowed,
		isSingleFile: chunk.isSingleFile,
		file: entry.file,
		filePath: entry.file.path,
		heading: entry.heading,
		rawChunk,
		retainedTail: parsed.retainedTail,
		relationProse: parsed.relationProse,
		relationHeading: parsed.relationHeading
	};
}

export async function updateScopedLoreRelationLinksOp(
	ctx: LoreCrudContext,
	bookPath: string,
	targetFile: TFile,
	oldName: string,
	newName: string
): Promise<boolean> {
	const cleanOld = cleanLoreHeading(oldName);
	const cleanNew = cleanLoreHeading(newName);
	if (!cleanOld || !cleanNew || cleanOld === cleanNew) return true;

	const loreFiles = ctx.getLoreFiles(bookPath);
	const ownedLoreFiles = loreFiles.filter(file => !ctx.isBorrowedLoreEntry({ file, heading: '' }, bookPath));

	let hadErrors = false;

	for (const file of ownedLoreFiles) {
		try {
			await ctx.app.vault.process(file, (data) => {
				const lines = data.split('\n');
				let fileModified = false;
				let currentFence: { char: string; length: number } | null = null;
				let inRelationSection = false;

				for (let i = 0; i < lines.length; i++) {
					const line = lines[i];

					if (!currentFence) {
						const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
						if (m) {
							currentFence = { char: m[1][0], length: m[1].length };
							continue;
						}
					} else {
						const m = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
						if (m && m[1][0] === currentFence.char && m[1].length >= currentFence.length) {
							currentFence = null;
						}
						continue;
					}

					if (/^###\s+(?:关系|關係|関係性?|Relations?)\s*$/i.test(line)) {
						inRelationSection = true;
						continue;
					}

					if (inRelationSection && /^#{1,3}\s+/.test(line)) {
						inRelationSection = false;
						continue;
					}

					if (!inRelationSection) {
						continue;
					}

					const relMatch = line.match(/^(\s*(?:[-*]\s+)?(?:\*\*|__)?([^\n*:]+?)(?:\*\*|__)?\s*[:：]\s*)(.*)$/);
					if (!relMatch) {
						continue;
					}

					const prefix = relMatch[1];
					const valuePart = relMatch[3];

					const updatedValuePart = valuePart.replace(/\[\[(.*?)\]\]/g, (fullMatch, inner: string) => {
						const pipeIndex = inner.indexOf('|');
						const targetPart = pipeIndex !== -1 ? inner.slice(0, pipeIndex).trim() : inner.trim();
						const aliasSuffix = pipeIndex !== -1 ? inner.slice(pipeIndex) : '';

						const hashIndex = targetPart.indexOf('#');
						if (hashIndex === -1) {
							return fullMatch;
						}

						const linkPath = targetPart.slice(0, hashIndex).trim();
						const heading = targetPart.slice(hashIndex + 1).trim();

						if (cleanLoreHeading(heading) !== cleanOld) {
							return fullMatch;
						}

						if (!linkPath) {
							if (file.path === targetFile.path) {
								fileModified = true;
								return `[[#${cleanNew}${aliasSuffix}]]`;
							}
							return fullMatch;
						}

						const destFile = ctx.app.metadataCache.getFirstLinkpathDest
							? ctx.app.metadataCache.getFirstLinkpathDest(linkPath, file.path)
							: null;
						if (destFile && destFile.path === targetFile.path) {
							fileModified = true;
							return `[[${linkPath}#${cleanNew}${aliasSuffix}]]`;
						}

						return fullMatch;
					});

					if (updatedValuePart !== valuePart) {
						lines[i] = prefix + updatedValuePart;
						fileModified = true;
					}
				}

				if (!fileModified) {
					return data;
				}
				return lines.join('\n');
			});
		} catch (err) {
			hadErrors = true;
			console.error(`Failed to update scoped relation links in ${file.path}:`, err);
		}
	}

	return !hadErrors;
}

async function syncBidirectionalRelationsOp(
	ctx: LoreCrudContext,
	params: {
		bookPath: string;
		contextBookPath?: string;
		sourceName: string;
		oldSourceName: string;
		previousRelations: readonly LoreRelationItem[];
		nextRelations: readonly LoreRelationItem[];
		skipRebuildCache?: boolean;
	}
): Promise<boolean> {
	const plans = planBidirectionalTargets({
		sourceName: params.sourceName,
		oldSourceName: params.oldSourceName,
		previousRelations: params.previousRelations,
		nextRelations: params.nextRelations
	});
	if (plans.length === 0) return false;

	const skippedTargets: string[] = [];
	let anyUpdated = false;

	for (const plan of plans) {
		const targetEntry = ctx.getCharacterFile(params.bookPath, plan.targetName);
		if (!targetEntry || ctx.isBorrowedLoreEntry(targetEntry, params.contextBookPath)) {
			if (plan.nextBiItems.length > 0) {
				skippedTargets.push(plan.targetName);
			}
			continue;
		}

		ctx.invalidateFileIndex(targetEntry.file.path);
		const targetSnap = await getLoreSnapshotOp(ctx, targetEntry, params.contextBookPath);
		if (!targetSnap || targetSnap.isBorrowed) {
			if (plan.nextBiItems.length > 0) {
				skippedTargets.push(plan.targetName);
			}
			continue;
		}

		const result = applyMirrorRelationsForTarget(targetSnap.relations, {
			sourceName: params.sourceName,
			oldSourceName: params.oldSourceName,
			prevBiItems: plan.prevBiItems,
			nextBiItems: plan.nextBiItems
		});
		if (!result.changed) continue;

		const ok = await updateLoreEntryOp(ctx, targetEntry, {
			oldHeading: targetSnap.heading,
			newHeading: targetSnap.name,
			type: targetSnap.type,
			aliases: targetSnap.aliases,
			body: targetSnap.body,
			relations: result.nextRelations,
			evolutions: targetSnap.evolutions,
			...(targetSnap.exit ? { exit: targetSnap.exit } : {}),
			contextBookPath: params.contextBookPath,
			expectedSnapshot: targetSnap,
			skipBidirectionalSync: true,
			silentNotice: true,
			skipRebuildCache: true
		});
		if (ok) {
			anyUpdated = true;
		} else if (plan.nextBiItems.length > 0) {
			skippedTargets.push(plan.targetName);
		}
	}

	if (anyUpdated && !params.skipRebuildCache) {
		await ctx.rebuildCache();
	}
	if (skippedTargets.length > 0) {
		showWarningNotice(t('notice.lore-bidirectional-sync-skipped', {
			targets: skippedTargets.join('、')
		}));
	}
	return anyUpdated;
}

export async function updateLoreEntryOp(
	ctx: LoreCrudContext,
	entry: LoreEntry,
	input: UpdateLoreInput
): Promise<boolean> {
	if (!entry || !entry.file) return false;

	if (ctx.isBorrowedLoreEntry(entry, input.contextBookPath)) {
		showWarningNotice(t('notice.lore-borrowed-readonly'));
		return false;
	}

	const capturedPath = input.expectedSnapshot?.filePath ?? entry.file.path;
	if (input.expectedSnapshot && input.expectedSnapshot.file !== entry.file) {
		showWarningNotice(t('notice.lore-save-failed'));
		return false;
	}
	const diskFile = ctx.app.vault.getAbstractFileByPath(capturedPath);
	if (diskFile !== undefined && (diskFile !== entry.file || entry.file.path !== capturedPath)) {
		showWarningNotice(t('notice.lore-save-failed'));
		return false;
	}

	const newName = cleanLoreHeading(input.newHeading);
	const oldName = cleanLoreHeading(input.oldHeading || entry.heading);
	if (!newName) {
		showWarningNotice(t('notice.lore-name-invalid'));
		return false;
	}

	const hasInjection = (str: string): boolean => /[\r\n]/.test(str) || /[#*_[\]<>]/.test(str);

	if (hasInjection(newName)) {
		showWarningNotice(t('notice.lore-name-invalid'));
		return false;
	}

	if (input.type && hasInjection(input.type)) {
		showWarningNotice(t('notice.lore-name-invalid'));
		return false;
	}

	const rawAliases = input.aliases.split(/[,，、/|;；]/).map(s => s.trim()).filter(Boolean);
	for (const a of rawAliases) {
		if (hasInjection(a)) {
			showWarningNotice(t('notice.lore-name-invalid'));
			return false;
		}
	}

	for (const rel of input.relations) {
		if (rel.label && (hasInjection(rel.label) || /[:：]/.test(rel.label))) {
			showWarningNotice(t('notice.lore-name-invalid'));
			return false;
		}
		if (rel.target && /[\r\n]/.test(rel.target)) {
			showWarningNotice(t('notice.lore-name-invalid'));
			return false;
		}
	}

	const bookPath = ctx.getBookPathForFile(entry.file) || '';

	const namesToCheck = [newName, ...rawAliases];
	for (const name of namesToCheck) {
		const existing = ctx.getCharacterFile(bookPath, name);
		if (existing) {
			const isSame = existing.file.path === entry.file.path && cleanLoreHeading(existing.heading) === cleanLoreHeading(oldName);
			if (!isSame) {
				showWarningNotice(t('notice.lore-name-exists', { name }));
				return false;
			}
		}
	}

	let latestContent = '';
	try {
		latestContent = await ctx.app.vault.read(entry.file);
	} catch {
		return false;
	}
	const initialContent = latestContent;

	const chunk = locateLoreChunk(latestContent, oldName, entry.file, ctx.isExplicitSingleFileLore(entry.file, latestContent));
	if (chunk.isDuplicate || (chunk.headingLineIndex === -1 && !chunk.isSingleFile)) {
		showWarningNotice(t('notice.lore-save-failed'));
		return false;
	}

	if (chunk.isSingleFile && newName !== oldName) {
		if (newName === '.' || newName === '..' || newName.startsWith('.') || /[\\/:*?"<>|]/.test(newName)) {
			showWarningNotice(t('notice.lore-name-invalid'));
			return false;
		}
		const parentPath = entry.file.parent ? entry.file.parent.path : '';
		const targetPath = parentPath ? `${parentPath}/${newName}.md` : `${newName}.md`;
		const fileOnDisk = ctx.app.vault.getAbstractFileByPath(targetPath);
		if (fileOnDisk && fileOnDisk.path !== entry.file.path) {
			showWarningNotice(t('notice.lore-name-exists', { name: newName }));
			return false;
		}
	}

	let finalAliases = input.aliases.trim();
	if (newName !== oldName) {
		const aliasList = finalAliases ? finalAliases.split(/[,，、/|;；]/).map(s => s.trim()).filter(Boolean) : [];
		if (oldName && !aliasList.some(a => cleanLoreHeading(a) === oldName)) {
			aliasList.push(oldName);
		}
		finalAliases = aliasList.join(', ');
	}

	const chunkFields = parseChunkFields(chunk.lines, chunk.chunkStartLine, chunk.chunkEndLine);
	const isImportant = entry.important ?? chunkFields.important;
	const bodyChangedWithTail = Boolean(input.expectedSnapshot?.retainedTail && input.body !== input.expectedSnapshot.body);
	const retainedTail = bodyChangedWithTail ? '' : chunkFields.retainedTail;
	const body = input.expectedSnapshot?.retainedTail && !bodyChangedWithTail ? chunkFields.body : input.body;
	const relationProse = input.expectedSnapshot?.relationProse ?? chunkFields.relationProse;
	const relationHeading = input.expectedSnapshot?.relationHeading || chunkFields.relationHeading || getLoreLabel('relation');
	const evolutions = input.evolutions !== undefined
		? input.evolutions
		: (input.expectedSnapshot?.evolutions ?? chunkFields.evolutions);
	const evolutionHeading = input.expectedSnapshot?.evolutionHeading || chunkFields.evolutionHeading || getLoreLabel('evolution');
	const evolutionProse = input.expectedSnapshot?.evolutionProse ?? chunkFields.evolutionProse;
	const exitInfo = input.exit !== undefined
		? cloneExitInfo(input.exit)
		: cloneExitInfo(input.expectedSnapshot?.exit ?? chunkFields.exit);

	const baseLines: string[] = [];
	if (isImportant) {
		baseLines.push('<!-- wn-important -->');
	}
	if (!chunk.isSingleFile || chunk.frontmatterEndLine === -1) {
		if (finalAliases) {
			baseLines.push(`**${getLoreLabel('alias')}**：${finalAliases}`);
		}
	}
	if (input.type.trim()) {
		baseLines.push(`**${getLoreLabel('type')}**：${input.type.trim()}`);
	}
	const formattedExit = formatExitLine(exitInfo);
	if (formattedExit) {
		baseLines.push(formattedExit);
	}
	if (body.trim()) {
		baseLines.push(body.trim());
	}

	const parts: string[] = [];
	if (baseLines.length > 0) {
		parts.push(baseLines.join('\n'));
	}

	const validRelations = input.relations.filter(r => r.label.trim() && r.target.trim());
	if (validRelations.length > 0 || relationProse) {
		let relationBlock = `### ${relationHeading}`;
		if (relationProse) {
			relationBlock += `\n${relationProse}`;
		}
		const snapshotRelations = input.expectedSnapshot?.rawRelationItems ?? input.expectedSnapshot?.relations ?? chunkFields.rawRelationItems ?? chunkFields.relations;
		for (const rel of validRelations) {
			const existingRel = snapshotRelations.find(
				r => r.label.trim() === rel.label.trim()
					&& cleanLoreHeading(r.target) === cleanLoreHeading(rel.target)
					&& Boolean(r.removed) === Boolean(rel.removed)
					&& Boolean(r.important) === Boolean(rel.important)
					&& Boolean(r.bidirectional) === Boolean(rel.bidirectional)
					&& r.showOnTimeline === rel.showOnTimeline
					&& r.showRemovedOnTimeline === rel.showRemovedOnTimeline
					&& areScopesEqual(r.scope, rel.scope)
					&& areScopesEqual(r.removedAt, rel.removedAt)
					&& (r.rawLine || r.rawTarget)
			);
			if (existingRel?.rawLine && snapshotRelations.filter(r => r.rawLine === existingRel.rawLine).length === 1) {
				relationBlock += `\n${existingRel.rawLine}`;
				continue;
			}
			if (existingRel?.rawTarget) {
				relationBlock += `\n${formatRelationLine(rel, existingRel.rawTarget)}`;
				continue;
			}

			const targetStrRaw = rel.target.trim();
			const rawTargets = targetStrRaw.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
			const formattedTargets = rawTargets.map(target => {
				if (target.startsWith('[[')) return target;
				const targetEntry = ctx.getCharacterFile(bookPath, target);
				if (targetEntry) {
					const normEntryPath = targetEntry.file.path.replace(/\\/g, '/').replace(/^\/+/, '');
					const normCurrentPath = entry.file.path.replace(/\\/g, '/').replace(/^\/+/, '');
					const isSameFile = (targetEntry.file === entry.file) || normEntryPath === normCurrentPath;

					if (isSameFile) {
						return target === targetEntry.heading ? `[[#${targetEntry.heading}]]` : `[[#${targetEntry.heading}|${target}]]`;
					}

					const linkPath = (ctx.app?.metadataCache?.fileToLinktext
						? ctx.app.metadataCache.fileToLinktext(targetEntry.file, entry.file.path, true)
						: targetEntry.file.basename) || targetEntry.file.basename;

					if (targetEntry.file.basename === targetEntry.heading) {
						return target === targetEntry.heading ? `[[${linkPath}]]` : `[[${linkPath}|${target}]]`;
					}

					return `[[${linkPath}#${targetEntry.heading}|${target}]]`;
				}
				return `[[#${target}]]`;
			});
			relationBlock += `\n${formatRelationLine(rel, formattedTargets.join('、'))}`;
		}
		parts.push(relationBlock);
	}

	const evolutionBlock = formatEvolutionSection(evolutions, evolutionHeading, evolutionProse);
	if (evolutionBlock) {
		parts.push(evolutionBlock);
	}

	if (retainedTail) {
		parts.push(retainedTail);
	}

	const formattedChunk = parts.join('\n\n');

	let updateSucceeded = false;
	let expectedWrittenContent = '';

	await ctx.app.vault.process(entry.file, (data) => {
		const currentFile = ctx.app.vault.getAbstractFileByPath(capturedPath);
		if (currentFile !== undefined && (currentFile !== entry.file || entry.file.path !== capturedPath)) return data;
		const currentChunk = locateLoreChunk(data, oldName, entry.file, ctx.isExplicitSingleFileLore(entry.file, data));
		if (currentChunk.isDuplicate) {
			return data;
		}
		if (currentChunk.headingLineIndex === -1 && !currentChunk.isSingleFile) {
			return data;
		}

		const currentRawChunk = currentChunk.isSingleFile
			? data
			: currentChunk.lines.slice(currentChunk.headingLineIndex, currentChunk.chunkEndLine).join('\n');

		const expectedRawChunk = input.expectedSnapshot?.rawChunk ?? (chunk.isSingleFile
			? latestContent
			: chunk.lines.slice(chunk.headingLineIndex, chunk.chunkEndLine).join('\n'));
		if (currentRawChunk !== expectedRawChunk) {
			return data;
		}

		if (currentChunk.isSingleFile) {
			let prefix = '';
			if (currentChunk.frontmatterEndLine !== -1) {
				const fmLines = currentChunk.lines.slice(1, currentChunk.frontmatterEndLine);
				const newFmLines: string[] = [];
				let inAliasBlock = false;
				let aliasReplaced = false;

				for (const fLine of fmLines) {
					const trimmed = fLine.trim();
					const isKeyLine = /^(?:aliases|alias|别名|別名|'(?:aliases|alias|别名|別名)'|"(?:aliases|alias|别名|別名)")\s*:/i.test(fLine);
					if (isKeyLine) {
						inAliasBlock = true;
						if (!aliasReplaced && finalAliases) {
							const aliasArr = finalAliases.split(/[,，、/|;；]/).map(s => s.trim()).filter(Boolean);
							newFmLines.push(`aliases: ${JSON.stringify(aliasArr)}`);
							aliasReplaced = true;
						}
						continue;
					}
					if (inAliasBlock) {
						if (!trimmed || trimmed.startsWith('#')) {
							newFmLines.push(fLine);
							continue;
						}
						if (trimmed.startsWith('- ') || (fLine.startsWith(' ') && !/^[^\s:]+:\s*/.test(fLine))) {
							continue;
						}
						inAliasBlock = false;
					}
					newFmLines.push(fLine);
				}

				if (!aliasReplaced && finalAliases) {
					const aliasArr = finalAliases.split(/[,，、/|;；]/).map(s => s.trim()).filter(Boolean);
					newFmLines.push(`aliases: ${JSON.stringify(aliasArr)}`);
				}

				prefix = '---\n' + newFmLines.join('\n') + (newFmLines.length > 0 ? '\n' : '') + '---\n';
			}

			let preH1 = '';
			const preH1Start = currentChunk.frontmatterEndLine !== -1 ? currentChunk.frontmatterEndLine + 1 : 0;
			const preH1End = currentChunk.h1LineIndex !== -1 ? currentChunk.h1LineIndex : preH1Start;
			if (preH1End > preH1Start) {
				preH1 = currentChunk.lines.slice(preH1Start, preH1End).join('\n');
				if (preH1.length > 0 && !preH1.endsWith('\n')) preH1 += '\n';
			}

			let h1Line = '';
			if (currentChunk.h1LineIndex !== -1) {
				const originalH1 = currentChunk.lines[currentChunk.h1LineIndex];
				const h1Match = originalH1.match(/^#\s+(.+)$/);
				if (h1Match && cleanLoreHeading(h1Match[1]) === oldName) {
					h1Line = `# ${newName}\n`;
				} else {
					h1Line = originalH1 + '\n';
				}
			}

			updateSucceeded = true;
			const fullResult = prefix + preH1 + h1Line + formattedChunk + '\n';
			expectedWrittenContent = fullResult;
			return fullResult;
		}

		const lines = currentChunk.lines;
		const replacement = `## ${newName}\n\n` + formattedChunk;
		lines.splice(currentChunk.headingLineIndex, currentChunk.chunkEndLine - currentChunk.headingLineIndex, replacement);
		updateSucceeded = true;
		const fullResult = lines.join('\n');
		expectedWrittenContent = fullResult;
		return fullResult;
	});

	if (!updateSucceeded) {
		showWarningNotice(t('notice.lore-save-failed'));
		return false;
	}

	if (chunk.isSingleFile && newName !== oldName) {
		const parentPath = entry.file.parent ? entry.file.parent.path : '';
		const targetPath = parentPath ? `${parentPath}/${newName}.md` : `${newName}.md`;
		try {
			await ctx.app.fileManager.renameFile(entry.file, targetPath);
		} catch (renameErr) {
			let rollbackFailed = false;
			try {
				await ctx.app.vault.process(entry.file, (currentData) => {
					if (currentData === expectedWrittenContent) {
						return initialContent;
					}
					rollbackFailed = true;
					return currentData;
				});
			} catch {
				rollbackFailed = true;
			}
			if (rollbackFailed) {
				console.error('Failed to rollback single-file content: concurrent external edits or process failure', renameErr);
			}
			throw renameErr;
		}
	}

	const linksUpdated = chunk.isSingleFile || newName === oldName
		? true
		: await updateScopedLoreRelationLinksOp(ctx, bookPath, entry.file, oldName, newName);

	ctx.invalidateFileIndex(entry.file.path);
	entry.heading = newName;
	if (!input.skipBidirectionalSync) {
		const previousRelations = input.expectedSnapshot?.relations ?? chunkFields.relations ?? [];
		await syncBidirectionalRelationsOp(ctx, {
			bookPath,
			contextBookPath: input.contextBookPath ?? bookPath,
			sourceName: newName,
			oldSourceName: oldName,
			previousRelations,
			nextRelations: validRelations,
			skipRebuildCache: true
		});
	}
	if (!input.skipRebuildCache) {
		await ctx.rebuildCache();
	}
	if (!input.silentNotice) {
		if (linksUpdated) {
			showPluginNotice(t('modal.lore-saved'));
		} else {
			showWarningNotice(t('notice.lore-links-update-failed'));
		}
	}
	return true;
}

export async function deleteLoreEntryOp(
	ctx: LoreCrudContext,
	entry: LoreEntry,
	options?: { contextBookPath?: string; expectedSnapshot?: LoreSnapshot }
): Promise<boolean> {
	if (!entry || !entry.file) return false;

	if (ctx.isBorrowedLoreEntry(entry, options?.contextBookPath)) {
		showWarningNotice(t('notice.lore-borrowed-readonly'));
		return false;
	}

	const capturedPath = options?.expectedSnapshot?.filePath ?? entry.file.path;
	if (options?.expectedSnapshot && options.expectedSnapshot.file !== entry.file) {
		showWarningNotice(t('notice.lore-delete-failed'));
		return false;
	}
	const diskFile = ctx.app.vault.getAbstractFileByPath(capturedPath);
	if (diskFile !== undefined && (diskFile !== entry.file || entry.file.path !== capturedPath)) {
		showWarningNotice(t('notice.lore-delete-failed'));
		return false;
	}

	let latestContent = '';
	try {
		latestContent = await ctx.app.vault.read(entry.file);
	} catch {
		showWarningNotice(t('notice.lore-delete-failed'));
		return false;
	}

	const targetName = cleanLoreHeading(options?.expectedSnapshot?.heading || entry.heading);
	const chunk = locateLoreChunk(latestContent, targetName, entry.file, ctx.isExplicitSingleFileLore(entry.file, latestContent));
	if (chunk.isDuplicate || (chunk.headingLineIndex === -1 && !chunk.isSingleFile)) {
		showWarningNotice(t('notice.lore-delete-failed'));
		return false;
	}

	try {
		if (chunk.isSingleFile) {
			await ctx.app.fileManager.trashFile(entry.file);
		} else {
			let removed = false;
			await ctx.app.vault.process(entry.file, (data) => {
				const currentChunk = locateLoreChunk(data, targetName, entry.file, ctx.isExplicitSingleFileLore(entry.file, data));
				if (currentChunk.isDuplicate || currentChunk.headingLineIndex === -1) {
					return data;
				}
				const before = currentChunk.lines.slice(0, currentChunk.headingLineIndex);
				const after = currentChunk.lines.slice(currentChunk.chunkEndLine);
				while (before.length > 0 && before[before.length - 1].trim() === '') {
					before.pop();
				}
				while (after.length > 0 && after[0].trim() === '') {
					after.shift();
				}
				removed = true;
				if (before.length === 0 && after.length === 0) {
					return '';
				}
				if (before.length === 0) {
					return after.join('\n') + '\n';
				}
				if (after.length === 0) {
					return before.join('\n') + '\n';
				}
				return `${before.join('\n')}\n\n${after.join('\n')}\n`;
			});
			if (!removed) {
				showWarningNotice(t('notice.lore-delete-failed'));
				return false;
			}
		}
	} catch {
		showWarningNotice(t('notice.lore-delete-failed'));
		return false;
	}

	await ctx.rebuildCache();
	showPluginNotice(t('notice.lore-deleted', { name: targetName || entry.file.basename }));
	return true;
}

export async function toggleLoreEvolutionCardImportanceOp(
	ctx: LoreCrudContext,
	entry: LoreEntry,
	targetTab: 'base' | 'relations' | 'evolution',
	sourceIndices: readonly number[],
	nextImportant: boolean,
	contextBookPath?: string,
	secondary?: { entry: LoreEntry; sourceIndices: readonly number[] }
): Promise<boolean> {
	if (!entry) return false;
	if (targetTab !== 'base' && sourceIndices.length === 0) return false;
	const snapshot = await getLoreSnapshotOp(ctx, entry, contextBookPath);
	if (!snapshot || snapshot.isBorrowed) return false;

	const indexSet = new Set(sourceIndices);
	const nextRelations = snapshot.relations.map((rel, idx) => {
		const cloned = cloneRelationItem(rel);
		if (targetTab === 'relations' && indexSet.has(idx)) {
			if (nextImportant) cloned.important = true;
			else delete cloned.important;
		}
		return cloned;
	});
	const nextEvolutions = snapshot.evolutions.map((stage, idx) => {
		const cloned = cloneEvolutionStage(stage);
		if (targetTab === 'evolution' && indexSet.has(idx)) {
			if (nextImportant) cloned.important = true;
			else delete cloned.important;
		}
		return cloned;
	});
	const nextExit = cloneExitInfo(snapshot.exit);
	if (targetTab === 'base' && nextExit) {
		if (nextImportant) nextExit.important = true;
		else delete nextExit.important;
	}

	const hasSecondaryLegacySync = targetTab === 'relations' && Boolean(secondary && secondary.sourceIndices.length > 0);
	const primaryOk = await updateLoreEntryOp(ctx, entry, {
		oldHeading: snapshot.heading,
		newHeading: snapshot.name,
		type: snapshot.type,
		aliases: snapshot.aliases,
		body: snapshot.body,
		relations: nextRelations,
		evolutions: nextEvolutions,
		...(nextExit ? { exit: nextExit } : {}),
		contextBookPath,
		expectedSnapshot: snapshot,
		...(hasSecondaryLegacySync ? { skipRebuildCache: true } : {})
	});

	let secondaryUpdated = false;
	if (primaryOk && hasSecondaryLegacySync && secondary) {
		ctx.invalidateFileIndex(secondary.entry.file.path);
		const secSnap = await getLoreSnapshotOp(ctx, secondary.entry, contextBookPath);
		if (secSnap && !secSnap.isBorrowed) {
			const secIndexSet = new Set(secondary.sourceIndices);
			let secChanged = false;
			const nextSecRelations = secSnap.relations.map((rel, idx) => {
				const cloned = cloneRelationItem(rel);
				if (secIndexSet.has(idx) && Boolean(cloned.important) !== nextImportant) {
					if (nextImportant) cloned.important = true;
					else delete cloned.important;
					secChanged = true;
				}
				return cloned;
			});
			if (secChanged) {
				secondaryUpdated = await updateLoreEntryOp(ctx, secondary.entry, {
					oldHeading: secSnap.heading,
					newHeading: secSnap.name,
					type: secSnap.type,
					aliases: secSnap.aliases,
					body: secSnap.body,
					relations: nextSecRelations,
					evolutions: secSnap.evolutions,
					...(secSnap.exit ? { exit: secSnap.exit } : {}),
					contextBookPath,
					expectedSnapshot: secSnap,
					skipBidirectionalSync: true,
					silentNotice: true
				});
			}
		}
	}
	if (primaryOk && hasSecondaryLegacySync && !secondaryUpdated) {
		await ctx.rebuildCache();
	}

	return primaryOk;
}
