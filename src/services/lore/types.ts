import type { TFile, Vault } from 'obsidian';
import type {
	LoreEvolutionStage,
	LoreExitInfo,
	LoreRelationItem
} from './LoreEvolutionModel';

export type {
	LoreEvolutionStage,
	LoreExitInfo,
	LoreRelationItem
};

export interface LoreEntry {
	file: TFile;
	heading: string;
	important?: boolean;
	category?: string;
	type?: string;
}

export interface LoreCategoryOption {
	id: string;
	displayName: string;
	baseName: string;
	file?: TFile;
	folderPath?: string;
	isFolder?: boolean;
	isBorrowed?: boolean;
	sourceBookPath: string;
	sourceBookName: string;
	relPath: string;
}

export interface CreateLoreEntryOptions {
	singleFile?: boolean;
	targetFolderPath?: string;
}

export interface LoreSnapshot {
	name: string;
	category: string;
	categoryDisplayName: string;
	type: string;
	aliases: string;
	body: string;
	relations: LoreRelationItem[];
	rawRelationItems?: LoreRelationItem[];
	evolutions: LoreEvolutionStage[];
	evolutionHeading?: string;
	evolutionProse?: string;
	exit?: LoreExitInfo;
	important?: boolean;
	isBorrowed: boolean;
	isSingleFile: boolean;
	readonly file: TFile;
	readonly filePath: string;
	readonly heading: string;
	readonly rawChunk: string;
	retainedTail?: string;
	relationProse?: string;
	relationHeading?: string;
}

export interface IndexedLoreChunk {
	headingLineIndex: number;
	chunkEndLine: number;
	isDuplicate: boolean;
}

export interface IndexedLoreFile {
	file: TFile;
	mtime: number;
	size: number;
	content: string;
	lines: string[];
	frontmatterEndLine: number;
	h1LineIndex: number;
	h2Chunks: Map<string, IndexedLoreChunk>;
	isExplicitSingleFile: boolean;
}

export const LORE_FILE_INDEX_CACHE_LIMIT = 200;

export interface UpdateLoreInput {
	oldHeading: string;
	newHeading: string;
	type: string;
	aliases: string;
	body: string;
	relations: LoreRelationItem[];
	evolutions?: LoreEvolutionStage[];
	exit?: LoreExitInfo;
	contextBookPath?: string;
	expectedSnapshot?: LoreSnapshot;
	skipBidirectionalSync?: boolean;
	silentNotice?: boolean;
	skipRebuildCache?: boolean;
}

export async function collectExistingLoreTypes(vault: Pick<Vault, 'cachedRead'>, files: readonly TFile[]): Promise<string[]> {
	const types = new Set<string>();
	for (const file of files) {
		try {
			const content = await vault.cachedRead(file);
			for (const match of content.matchAll(/^(?:\*\*|__)?(?:类型|類型|Type|分類)(?:\*\*|__)?[ \t]*[:：]([^\r\n]*)/gim)) {
				const type = match[1].trim();
				if (type) types.add(type);
			}
		} catch {
			// A category that cannot be read does not prevent using other types.
		}
	}
	return Array.from(types);
}

/**
 * 清理设定标题文本，去除 Obsidian 双向链接、Markdown 格式标记、Hashtag 及多余空格
 */
export function cleanLoreHeading(rawHeading: string): string {
	if (!rawHeading) return '';

	return rawHeading
		.trim()
		.replace(/^#{1,6}\s+/, '')
		.replace(/<!--\s*wn-important\s*-->/g, '')
		.replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1')
		.replace(/(^|\s)#[^\s#]+/g, '')
		.replace(/\*\*|__/g, '')
		.replace(/\*|_/g, '')
		.replace(/`/g, '')
		.trim();
}

export function hasLevel2HeadingOutsideFence(content: string): boolean {
	let startLine = 0;
	const lines = content.split('\n');
	if (lines.length > 0 && (lines[0] === '---' || lines[0] === '---\r')) {
		for (let i = 1; i < lines.length; i++) {
			if (lines[i] === '---' || lines[i] === '---\r') {
				startLine = i + 1;
				break;
			}
		}
	}
	let currentFence: { char: string; length: number } | null = null;
	for (let i = startLine; i < lines.length; i++) {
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
		if (/^##\s+.+$/.test(line)) {
			return true;
		}
	}
	return false;
}
