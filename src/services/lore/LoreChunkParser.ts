import type { App, TFile } from 'obsidian';
import {
	hasExplicitSingleLoreProperty,
	hasMeaningfulSingleLoreBody,
	parseFrontmatterRecordFromContent
} from '../../utils/validation';
import {
	LORE_EVOLUTION_HEADING_REGEX,
	LORE_RELATION_HEADING_REGEX,
	cloneRelationItem,
	parseEvolutionSection,
	parseExitLine,
	parseRelationLine,
	type LoreEvolutionStage,
	type LoreExitInfo,
	type LoreRelationItem
} from './LoreEvolutionModel';
import {
	cleanLoreHeading,
	type IndexedLoreChunk,
	type IndexedLoreFile,
	type LoreEntry
} from './types';

export interface LocatedLoreChunk {
	isSingleFile: boolean;
	headingLineIndex: number;
	chunkStartLine: number;
	chunkEndLine: number;
	frontmatterEndLine: number;
	h1LineIndex: number;
	lines: string[];
	isDuplicate: boolean;
}

export interface ParsedChunkFields {
	aliases: string;
	type: string;
	body: string;
	relations: LoreRelationItem[];
	rawRelationItems: LoreRelationItem[];
	evolutions: LoreEvolutionStage[];
	evolutionHeading: string;
	evolutionProse: string;
	retainedTail: string;
	relationProse: string;
	relationHeading: string;
	exit?: LoreExitInfo;
	important: boolean;
}

export function buildIndexedLoreFile(
	file: TFile,
	content: string,
	isExplicitSingleFile: boolean
): IndexedLoreFile {
	const lines = content.split('\n');
	let frontmatterEndLine = -1;
	if (lines.length > 0 && (lines[0] === '---' || lines[0] === '---\r')) {
		for (let i = 1; i < lines.length; i++) {
			if (lines[i] === '---' || lines[i] === '---\r') {
				frontmatterEndLine = i;
				break;
			}
		}
	}

	let currentFence: { char: string; length: number } | null = null;
	let h1LineIndex = -1;
	const headings: Array<{ level: 1 | 2; heading: string; line: number }> = [];
	const startScanLine = frontmatterEndLine !== -1 ? frontmatterEndLine + 1 : 0;

	for (let i = startScanLine; i < lines.length; i++) {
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

		if (/^#\s+[^\n]*/.test(line)) {
			if (h1LineIndex === -1) h1LineIndex = i;
			headings.push({ level: 1, heading: line, line: i });
			continue;
		}

		if (!isExplicitSingleFile) {
			const h2Match = line.match(/^##\s+(.+)$/);
			if (h2Match) {
				headings.push({ level: 2, heading: cleanLoreHeading(h2Match[1]), line: i });
			}
		}
	}

	const h2Chunks = new Map<string, IndexedLoreChunk>();
	if (!isExplicitSingleFile) {
		for (let i = 0; i < headings.length; i++) {
			const h = headings[i];
			if (h.level !== 2) continue;
			const nextHeading = headings[i + 1];
			const chunkEndLine = nextHeading ? nextHeading.line : lines.length;
			const existing = h2Chunks.get(h.heading);
			if (!existing) {
				h2Chunks.set(h.heading, { headingLineIndex: h.line, chunkEndLine, isDuplicate: false });
			} else {
				existing.isDuplicate = true;
			}
		}
	}

	return {
		file,
		mtime: file.stat?.mtime ?? 0,
		size: file.stat?.size ?? 0,
		content,
		lines,
		frontmatterEndLine,
		h1LineIndex,
		h2Chunks,
		isExplicitSingleFile
	};
}

export function locateLoreChunkFromIndex(
	indexed: IndexedLoreFile,
	heading: string,
	file: TFile
): LocatedLoreChunk {
	const targetHeading = cleanLoreHeading(heading);
	if (!indexed.isExplicitSingleFile) {
		const h2Entry = indexed.h2Chunks.get(targetHeading);
		if (h2Entry) {
			return {
				isSingleFile: false,
				headingLineIndex: h2Entry.headingLineIndex,
				chunkStartLine: h2Entry.headingLineIndex + 1,
				chunkEndLine: h2Entry.chunkEndLine,
				frontmatterEndLine: indexed.frontmatterEndLine,
				h1LineIndex: indexed.h1LineIndex,
				lines: indexed.lines,
				isDuplicate: h2Entry.isDuplicate
			};
		}
	}

	const isSingle = indexed.isExplicitSingleFile || cleanLoreHeading(file.basename) === targetHeading;
	const startScanLine = indexed.frontmatterEndLine !== -1 ? indexed.frontmatterEndLine + 1 : 0;
	let singleStart = startScanLine;
	if (indexed.h1LineIndex !== -1 && indexed.h1LineIndex >= singleStart) {
		singleStart = indexed.h1LineIndex + 1;
	}

	return {
		isSingleFile: isSingle,
		headingLineIndex: isSingle ? indexed.h1LineIndex : -1,
		chunkStartLine: isSingle ? singleStart : -1,
		chunkEndLine: isSingle ? indexed.lines.length : -1,
		frontmatterEndLine: indexed.frontmatterEndLine,
		h1LineIndex: indexed.h1LineIndex,
		lines: indexed.lines,
		isDuplicate: false
	};
}

export function locateLoreChunk(
	content: string,
	heading: string,
	file: TFile,
	isExplicitSingleFile: boolean
): LocatedLoreChunk {
	return locateLoreChunkFromIndex(buildIndexedLoreFile(file, content, isExplicitSingleFile), heading, file);
}

export function extractRelationTargetName(rawTarget: string): string {
	const trimmed = rawTarget.trim();
	if (!trimmed) return '';
	const linkMatch = trimmed.match(/^\[\[(.*?)\]\]$/);
	if (!linkMatch) return trimmed;
	const inner = linkMatch[1];
	const targetPart = inner.includes('|') ? inner.split('|')[0].trim() : inner.trim();
	if (targetPart.includes('#')) {
		return targetPart.split('#').pop()?.trim() || targetPart;
	}
	if (targetPart.includes('/')) {
		return targetPart.split('/').pop()?.trim() || targetPart;
	}
	return targetPart;
}

export function parseChunkFields(lines: string[], start: number, end: number): ParsedChunkFields {
	if (start === -1 || end === -1 || start >= end) {
		return {
			aliases: '',
			type: '',
			body: '',
			relations: [],
			rawRelationItems: [],
			evolutions: [],
			evolutionHeading: '',
			evolutionProse: '',
			retainedTail: '',
			relationProse: '',
			relationHeading: '',
			important: false
		};
	}
	const chunkLines = lines.slice(start, end);
	let currentFence: { char: string; length: number } | null = null;
	let important = false;
	let aliases = '';
	let type = '';
	let exitInfo: LoreExitInfo | undefined;
	let relationHeading = '';
	let evolutionHeading = '';

	type ChunkSectionMode = 'body' | 'relation' | 'evolution' | 'tail';
	let mode: ChunkSectionMode = 'body';
	let evolutionSectionHeadingLevel = 3;

	const relations: LoreRelationItem[] = [];
	const rawRelationItems: LoreRelationItem[] = [];
	const relationProseLines: string[] = [];
	const evolutionLines: string[] = [];
	const bodyLines: string[] = [];
	const tailLines: string[] = [];

	for (let i = 0; i < chunkLines.length; i++) {
		const line = chunkLines[i];

		let isFenceLine = false;
		if (!currentFence) {
			const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
			if (m) {
				currentFence = { char: m[1][0], length: m[1].length };
				isFenceLine = true;
			}
		} else {
			isFenceLine = true;
			const m = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
			if (m && m[1][0] === currentFence.char && m[1].length >= currentFence.length) {
				currentFence = null;
			}
		}

		if (!isFenceLine) {
			if (/^<!--\s*wn-important\s*-->$/.test(line.trim())) {
				important = true;
				continue;
			}

			if (LORE_RELATION_HEADING_REGEX.test(line)) {
				mode = 'relation';
				relationHeading = line.trim().replace(/^#{2,3}\s+/, '');
				continue;
			}

			if (LORE_EVOLUTION_HEADING_REGEX.test(line)) {
				mode = 'evolution';
				const levelMatch = line.match(/^(#{2,3})\s+/);
				evolutionSectionHeadingLevel = levelMatch ? levelMatch[1].length : 3;
				evolutionHeading = line.trim().replace(/^#{2,3}\s+/, '');
				continue;
			}

			if (mode === 'relation' && /^#{1,3}\s+/.test(line)) {
				mode = 'tail';
				tailLines.push(line);
				continue;
			}

			if (mode === 'evolution') {
				const headingMatch = line.match(/^(#{1,6})\s+/);
				if (headingMatch && headingMatch[1].length <= evolutionSectionHeadingLevel) {
					mode = 'tail';
					tailLines.push(line);
					continue;
				}
				evolutionLines.push(line);
				continue;
			}

			if (mode === 'body') {
				const aliasMatch = line.match(/^(?:\*\*|__)?(?:别名|別名|Alias)(?:\*\*|__)?\s*[:：]\s*(.*)$/i);
				if (aliasMatch && !aliases) {
					aliases = aliasMatch[1].trim();
					continue;
				}

				const typeMatch = line.match(/^(?:\*\*|__)?(?:类型|類型|分類|Type)(?:\*\*|__)?\s*[:：]\s*(.*)$/i);
				if (typeMatch && !type) {
					type = typeMatch[1].trim();
					continue;
				}

				const parsedExit = !exitInfo ? parseExitLine(line) : null;
				if (parsedExit) {
					exitInfo = parsedExit;
					continue;
				}

				bodyLines.push(line);
				continue;
			}

			if (mode === 'relation') {
				const parsedItems = parseRelationLine(line, extractRelationTargetName);
				if (parsedItems && parsedItems.length > 0) {
					for (const item of parsedItems) {
						relations.push(cloneRelationItem({
							label: item.label,
							target: item.target,
							...(item.scope ? { scope: item.scope } : {}),
							...(item.removed ? { removed: true } : {}),
							...(item.removedAt ? { removedAt: item.removedAt } : {}),
							...(item.showOnTimeline !== undefined ? { showOnTimeline: item.showOnTimeline } : {}),
							...(item.showRemovedOnTimeline !== undefined ? { showRemovedOnTimeline: item.showRemovedOnTimeline } : {}),
							...(item.important ? { important: true } : {}),
							...(item.bidirectional ? { bidirectional: true } : {})
						}));
						rawRelationItems.push(item);
					}
				} else {
					relationProseLines.push(line);
				}
				continue;
			}

			if (mode === 'tail') {
				tailLines.push(line);
				continue;
			}
		} else {
			if (mode === 'relation') {
				relationProseLines.push(line);
			} else if (mode === 'evolution') {
				evolutionLines.push(line);
			} else if (mode === 'tail') {
				tailLines.push(line);
			} else {
				bodyLines.push(line);
			}
		}
	}

	const parsedEvolution = parseEvolutionSection(evolutionLines, evolutionHeading);

	return {
		aliases,
		type,
		body: bodyLines.join('\n').trim(),
		relations,
		rawRelationItems,
		evolutions: parsedEvolution.stages,
		evolutionHeading: evolutionHeading || '',
		evolutionProse: parsedEvolution.prose,
		retainedTail: tailLines.join('\n').trim(),
		relationProse: relationProseLines.join('\n').trim(),
		relationHeading,
		exit: exitInfo,
		important
	};
}

export function reorderLoreContent(
	file: TFile,
	data: string,
	fromHeading: string,
	toHeading: string,
	insertAfter: boolean,
	isExplicitSingleFile: boolean
): { changed: boolean; nextContent: string } {
	const eol = data.includes('\r\n') ? '\r\n' : '\n';
	const normalized = eol === '\r\n' ? data.replace(/\r\n/g, '\n') : data;
	const indexed = buildIndexedLoreFile(file, normalized, isExplicitSingleFile);
	const fromKey = cleanLoreHeading(fromHeading);
	const toKey = cleanLoreHeading(toHeading);
	const fromChunk = indexed.h2Chunks.get(fromKey);
	const toChunk = indexed.h2Chunks.get(toKey);
	if (!fromChunk || !toChunk || fromChunk.isDuplicate || toChunk.isDuplicate) {
		return { changed: false, nextContent: data };
	}

	const lines = [...indexed.lines];
	const fromStart = fromChunk.headingLineIndex;
	const fromEnd = fromChunk.chunkEndLine - 1;
	const toStart = toChunk.headingLineIndex;
	const toEnd = toChunk.chunkEndLine - 1;
	const fromLength = fromEnd - fromStart + 1;
	const toLength = toEnd - toStart + 1;

	const fromLines = lines.slice(fromStart, fromEnd + 1);
	lines.splice(fromStart, fromLength);

	let targetLine = toStart;
	if (fromStart < toStart) {
		targetLine -= fromLength;
	}
	if (insertAfter) {
		targetLine += toLength;
	}

	lines.splice(targetLine, 0, ...fromLines);
	return { changed: true, nextContent: lines.join(eol) };
}

export function parseLoreFileEntries(
	app: App,
	file: TFile,
	content: string,
	isExplicitSingle: boolean,
	onLegacySingleLoreCandidate?: (file: TFile) => void
): Array<{ key: string; entry: LoreEntry }> {
	const results: Array<{ key: string; entry: LoreEntry }> = [];
	const addEntry = (key: string, entry: LoreEntry) => {
		const cleanedKey = cleanLoreHeading(key);
		if (cleanedKey) {
			results.push({ key: cleanedKey, entry });
		}
	};

	const fileCache = app.metadataCache.getFileCache(file);
	const lines = content.split('\n');

	let headings: { level: number; heading: string; position: { start: { line: number }; end: { line: number } } }[] = [];
	if (fileCache && fileCache.headings) {
		headings = fileCache.headings;
	} else {
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			const match = line.match(/^##\s+(.+)$/);
			if (match) {
				headings.push({
					level: 2,
					heading: match[1],
					position: { start: { line: i }, end: { line: i } }
				});
			}
		}
	}

	const extractLoreType = (text: string): string | undefined => {
		let currentFence: { char: string; length: number } | null = null;
		for (const rawLine of text.split(/\r?\n/)) {
			if (!currentFence) {
				const fenceMatch = rawLine.match(/^ {0,3}(`{3,}|~{3,})/);
				if (fenceMatch) {
					currentFence = { char: fenceMatch[1][0], length: fenceMatch[1].length };
					continue;
				}
			} else {
				const fenceMatch = rawLine.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
				if (fenceMatch && fenceMatch[1][0] === currentFence.char && fenceMatch[1].length >= currentFence.length) {
					currentFence = null;
				}
				continue;
			}
			const typeMatch = rawLine.match(/^(?:\*\*|__)?(?:类型|類型|分類|Type)(?:\*\*|__)?\s*[:：]\s*(.*)$/i);
			if (typeMatch && typeMatch[1].trim()) {
				return typeMatch[1].trim();
			}
		}
		return undefined;
	};

	const level2Headings = isExplicitSingle ? [] : headings.filter(h => h.level === 2);

	if (level2Headings.length > 0) {
		const category = file.basename?.trim() || undefined;
		for (let i = 0; i < headings.length; i++) {
			const heading = headings[i];
			if (heading.level !== 2) continue;

			const rawHeading = heading.heading;
			if (!rawHeading) continue;

			const headingText = cleanLoreHeading(rawHeading);
			if (!headingText) continue;

			const startLine = heading.position.end.line + 1;
			let nextHeading = null;
			for (let j = i + 1; j < headings.length; j++) {
				if (headings[j].level <= 2) {
					nextHeading = headings[j];
					break;
				}
			}
			const endLine = nextHeading ? nextHeading.position.start.line : lines.length;

			const chunk = lines.slice(startLine, endLine).join('\n');
			const important = /<!--\s*wn-important\s*-->/.test(chunk) ? true : undefined;
			const type = extractLoreType(chunk);
			const entry: LoreEntry = { file, heading: headingText, important, category, type };
			addEntry(headingText, entry);

			const aliasMatch = chunk.match(/(?:\*\*|__)?(?:别名|別名|Alias)(?:\*\*|__)?\s*[:：]\s*([^\n]+)/);
			if (aliasMatch && aliasMatch[1]) {
				const rawAliases = aliasMatch[1].split(/[,，、/|;；]/);
				for (const a of rawAliases) {
					addEntry(a, entry);
				}
			}
		}
	} else {
		const fileEntryName = cleanLoreHeading(file.basename);
		if (fileEntryName) {
			const category = (file.parent?.name || file.basename)?.trim() || undefined;
			const important = /<!--\s*wn-important\s*-->/.test(content) ? true : undefined;
			const type = extractLoreType(content);
			const entry: LoreEntry = { file, heading: fileEntryName, important, category, type };
			addEntry(fileEntryName, entry);

			const fm = fileCache?.frontmatter;
			if (fm) {
				const rawAliases = (fm['aliases'] ?? fm['alias'] ?? fm['别名'] ?? fm['別名']) as unknown;
				if (Array.isArray(rawAliases)) {
					for (const a of rawAliases) {
						if (typeof a === 'string' || typeof a === 'number') {
							addEntry(String(a), entry);
						}
					}
				} else if (typeof rawAliases === 'string' && rawAliases.trim()) {
					const splitAliases = rawAliases.split(/[,，、/|;；]/);
					for (const a of splitAliases) {
						addEntry(a, entry);
					}
				}
			}

			const aliasMatches = content.matchAll(/(?:\*\*|__)?(?:别名|別名|Alias)(?:\*\*|__)?\s*[:：]\s*([^\n]+)/gi);
			for (const match of aliasMatches) {
				if (match[1]) {
					const rawAliases = match[1].split(/[,，、/|;；]/);
					for (const a of rawAliases) {
						addEntry(a, entry);
					}
				}
			}

			if (
				!isExplicitSingle
				&& !hasExplicitSingleLoreProperty(fm)
				&& !hasExplicitSingleLoreProperty(parseFrontmatterRecordFromContent(content))
				&& hasMeaningfulSingleLoreBody(content)
			) {
				onLegacySingleLoreCandidate?.(file);
			}
		}
	}

	return results;
}
