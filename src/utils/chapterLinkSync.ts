import { TFolder, normalizePath, type App, type TFile } from 'obsidian';
import { ChapterSorter, type ChapterReferenceResolver, type ChapterSorterContext } from '../services/ChapterSorter';
import { findBookRoot, type FindBookRootPlugin } from './path';
import { getForeshadowingLabel } from '../i18n/data-keys';
import { escapeRegex } from './validation';

function normalizeSlashPath(rawPath: string): string {
	return normalizePath(rawPath).replace(/^\/+|\/+$/g, '');
}

export function getBasenameFromMarkdownPath(rawPath: string): string {
	const norm = normalizeSlashPath(rawPath);
	const slash = norm.lastIndexOf('/');
	const fileName = slash >= 0 ? norm.slice(slash + 1) : norm;
	return fileName.replace(/\.md$/i, '');
}

/**
 * 根据文件路径字符串反查作品根目录（兼容文件已改名、已删除或其原父目录已被删除的场景）。
 */
export function findBookRootByPath(
	app: App,
	plugin: FindBookRootPlugin,
	rawFilePath: string
): string | null {
	const norm = normalizeSlashPath(rawFilePath);
	if (!norm) return null;

	const workspaceFolders = plugin.settings?.workspaceFolders || [];
	if (workspaceFolders.length > 0) {
		const inWorkspace = workspaceFolders.some(ws => {
			const normWs = ws.replace(/^\/+|\/+$/g, '');
			return !normWs || norm === normWs || norm.startsWith(`${normWs}/`);
		});
		if (!inWorkspace) return null;
	}

	const slash = norm.lastIndexOf('/');
	if (slash < 0) {
		return '';
	}

	let dir = norm.slice(0, slash);
	while (dir) {
		const existing = app.vault.getAbstractFileByPath(dir);
		if (existing instanceof TFolder) {
			return findBookRoot(app, plugin, existing, false);
		}
		const prevSlash = dir.lastIndexOf('/');
		dir = prevSlash >= 0 ? dir.slice(0, prevSlash) : '';
	}

	return '';
}

function splitRawWikilinkParts(rawLink: string): {
	linkpath: string;
	subpath: string;
	alias?: string;
} {
	let clean = rawLink.trim();
	if (clean.startsWith('[[') && clean.endsWith(']]')) {
		clean = clean.slice(2, -2);
	}
	const pipeIdx = clean.indexOf('|');
	const targetPart = pipeIdx >= 0 ? clean.slice(0, pipeIdx) : clean;
	const alias = pipeIdx >= 0 ? clean.slice(pipeIdx + 1) : undefined;
	const hashIdx = targetPart.indexOf('#');
	const linkpath = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart).trim();
	const subpath = hashIdx >= 0 ? targetPart.slice(hashIdx) : '';
	return { linkpath, subpath, alias };
}

/**
 * 判断一条原始章节链接（不含外层 [[]]）是否明确指向 targetPath（用于改名/删除同步）。
 * 当同书内仍有其他章节与目标 basename 重名时，仅匹配带路径的显式链接，避免误伤无路径歧义链接。
 */
export function isRawLinkMatchingChapterPath(
	rawLink: string,
	targetPath: string,
	bookFolder: string,
	hasOtherChapterWithSameBasename: boolean
): boolean {
	const { linkpath } = splitRawWikilinkParts(rawLink);
	if (!linkpath) return false;

	const cleanLink = normalizeSlashPath(linkpath).replace(/\.md$/i, '').toLowerCase();
	if (!cleanLink) return false;

	const normTarget = normalizeSlashPath(targetPath);
	const targetNoExt = normTarget.replace(/\.md$/i, '').toLowerCase();
	const targetBasename = getBasenameFromMarkdownPath(normTarget).toLowerCase().trim();
	const normBook = normalizeSlashPath(bookFolder).toLowerCase();

	const hasPath = cleanLink.includes('/');
	if (hasPath) {
		if (cleanLink === targetNoExt) return true;
		if (normBook && targetNoExt.startsWith(`${normBook}/`)) {
			const relTarget = targetNoExt.slice(normBook.length + 1);
			if (cleanLink === relTarget) return true;
		}
		return targetNoExt.endsWith(`/${cleanLink}`);
	}

	if (hasOtherChapterWithSameBasename) {
		return false;
	}
	return cleanLink.trim() === targetBasename;
}

export interface RewriteChapterLinkOptions {
	app: App;
	plugin: ChapterSorterContext;
	eligibleChapters: TFile[];
	referenceIndex: ChapterReferenceResolver;
	useAlias: boolean;
	hasOtherChapterWithOldBasename: boolean;
}

/**
 * 将单条章节链接（不含外层 [[]]）针对 oldPath -> newFile 进行幂等更新：
 * 1. 若链接仍指向 oldPath（Obsidian 未自动更新或因多书同名跳过），更新为新章节规范链接；
 * 2. 若 Obsidian 已更新路径但保留了旧章节名作为 |alias，刷新/清理旧别名；
 * 3. 若已是正确链接，返回 changed: false（零多余写入）。
 */
export function rewriteChapterLinkForRename(
	rawLink: string,
	newFile: TFile,
	oldPath: string,
	bookFolder: string,
	targetDocPath: string,
	options: RewriteChapterLinkOptions
): { changed: boolean; value: string } {
	const parts = splitRawWikilinkParts(rawLink);
	if (!parts.linkpath) {
		return { changed: false, value: rawLink };
	}

	const oldBasename = getBasenameFromMarkdownPath(oldPath);
	const matchesOld = isRawLinkMatchingChapterPath(
		rawLink,
		oldPath,
		bookFolder,
		options.hasOtherChapterWithOldBasename
	);

	let hasStaleAliasOnNewTarget = false;
	if (!matchesOld && parts.alias !== undefined) {
		const resolved = options.referenceIndex.resolve(rawLink);
		if (
			resolved &&
			resolved.path === newFile.path &&
			parts.alias.trim().toLowerCase() === oldBasename.trim().toLowerCase() &&
			oldBasename.trim().toLowerCase() !== newFile.basename.trim().toLowerCase()
		) {
			hasStaleAliasOnNewTarget = true;
		}
	}

	if (!matchesOld && !hasStaleAliasOnNewTarget) {
		return { changed: false, value: rawLink };
	}

	const generated = ChapterSorter.generateChapterLinktext(
		options.app,
		options.plugin,
		newFile,
		bookFolder,
		{
			sourcePath: targetDocPath,
			eligibleChapters: options.eligibleChapters,
			useAlias: options.useAlias
		}
	);

	let nextValue = generated;
	if (parts.subpath) {
		const genPipeIdx = generated.indexOf('|');
		if (genPipeIdx >= 0) {
			nextValue = `${generated.slice(0, genPipeIdx)}${parts.subpath}${generated.slice(genPipeIdx)}`;
		} else {
			nextValue = `${generated}${parts.subpath}`;
		}
	}

	if (nextValue === rawLink) {
		return { changed: false, value: rawLink };
	}
	return { changed: true, value: nextValue };
}

/**
 * 精准改写伏笔文档中的结构化章节链接（旧标题、来源引用头、阶段/最终回收日志、旧版单章回收行），
 * 严禁修改正文摘录内容与无关条目排版。
 */
export function rewriteForeshadowingChapterLinks(
	content: string,
	rewriter: (rawLink: string) => { changed: boolean; value: string }
): { changed: boolean; content: string } {
	if (!content) return { changed: false, content };

	const recoveredLabel = escapeRegex(getForeshadowingLabel('recoveredAt'));
	const legacyHeadingRe = /^(## \[\[)([^\]]+)(\]\](?:\s*-\s*.*)?)$/;
	const sourceHeaderRe = /^(> \[\[)([^\]]+)(\]\](?:\s*-\s*.*)?)$/;
	const recoveryListRe = /^(- (?:\[[^\]]+\]\s+)?\[\[)([^\]]+)(\]\](?:.*)?)$/;
	const singleRecoveryRe = new RegExp(
		`^(\\*\\*(?:回收于|回收於|回收章|Recovered at|Resolved in|${recoveredLabel})\\*\\*[：:]\\s*\\[\\[)([^\\]]+)(\\]\\](?:.*)?)$`
	);

	const linePatterns = [legacyHeadingRe, sourceHeaderRe, recoveryListRe, singleRecoveryRe];
	const lines = content.split(/(\r?\n)/);
	let changed = false;

	for (let i = 0; i < lines.length; i += 2) {
		const line = lines[i];
		if (!line || !line.includes('[[')) continue;

		for (const pattern of linePatterns) {
			const match = line.match(pattern);
			if (!match) continue;
			const res = rewriter(match[2]);
			if (res.changed) {
				lines[i] = `${match[1]}${res.value}${match[3]}`;
				changed = true;
			}
			break;
		}
	}

	if (!changed) {
		return { changed: false, content };
	}
	return { changed: true, content: lines.join('') };
}
