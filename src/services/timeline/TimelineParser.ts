import { t } from '../../i18n';
import { escapeRegex } from '../../utils/validation';
import {
	END_NODE_COMMENT_REGEX,
	NODE_ID_COMMENT_REGEX,
	PENDING_ID_COMMENT_REGEX,
	SPAN_META_COMMENT_REGEX,
	TIME_PENDING_COMMENT_REGEX,
	TYPE_COMMENT_REGEX,
	aggregateTimelineChapterLists,
	deepClonePendingEvent,
	deepCloneSpan,
	getTimelineEntryLores,
	parseLoreComment,
	serializeTimelineChapterList,
	splitTimelineSections,
	stableShortHash,
	type PendingTimelineEvent,
	type TimelineEntry,
	type TimelineItem,
	type TimelineSourceLine,
	type TimelineSpan
} from './TimelineModel';

export type LoreCanonicalizer = (lores: string[]) => string[];

const defaultCanonicalizeLores: LoreCanonicalizer = (lores: string[]) =>
	[...new Set(lores.map(l => l.trim()).filter(Boolean))];

export function parseTimelinePendingEvents(
	content: string,
	canonicalizeLores?: LoreCanonicalizer
): PendingTimelineEvent[] {
	if (!content || typeof content !== 'string') return [];
	const { pendingSectionContent } = splitTimelineSections(content);
	if (!pendingSectionContent.trim()) return [];
	const canonicalize = canonicalizeLores ?? defaultCanonicalizeLores;

	const lines = pendingSectionContent.split(/\r?\n/);
	const events: PendingTimelineEvent[] = [];
	const seenIds = new Set<string>();
	const typeLabel = t('timeline.type-label');
	const typeRegex = new RegExp(`^\\*\\*(?:Type|类型|類型|分類|${escapeRegex(typeLabel)})\\*\\*[:：]\\s*(.*)$`);
	let currentType = '';
	let i = 0;

	while (i < lines.length) {
		const line = lines[i];
		const trimmedLine = line.trim();
		if (!trimmedLine || trimmedLine.startsWith('#')) {
			i++;
			continue;
		}
		const typeMatch = trimmedLine.match(typeRegex);
		if (typeMatch) {
			currentType = typeMatch[1].trim();
			i++;
			continue;
		}
		if (line.startsWith('- ')) {
			let desc = line.slice(2);
			i++;
			while (i < lines.length && lines[i].startsWith('  ') && !lines[i].startsWith('- ')) {
				const continuationLine = lines[i].slice(2);
				if (continuationLine.trim()) {
					desc += '\n' + continuationLine;
				}
				i++;
			}

			let pendingId: string | undefined;
			const idMatch = desc.match(PENDING_ID_COMMENT_REGEX);
			if (idMatch) {
				pendingId = idMatch[1];
				desc = desc.replace(new RegExp(PENDING_ID_COMMENT_REGEX.source, 'g'), '').trim();
			}

			let important = false;
			if (/<!--\s*wn-important\s*-->/.test(desc)) {
				important = true;
				desc = desc.replace(/<!--\s*wn-important\s*-->/g, '').trim();
			}

			let inlineType: string | undefined;
			const inlineTypeMatch = desc.match(TYPE_COMMENT_REGEX);
			if (inlineTypeMatch) {
				inlineType = inlineTypeMatch[1].trim() || undefined;
				desc = desc.replace(new RegExp(TYPE_COMMENT_REGEX.source, 'g'), '').trim();
			}

			let itemLores: string[] = [];
			const loreMatch = desc.match(/<!--\s*(?:wn-lore|lore):\s*([\s\S]+?)\s*-->/);
			if (loreMatch) {
				const rawLores = parseLoreComment(loreMatch[1]);
				itemLores = canonicalize(rawLores);
				desc = desc.replace(/<!--\s*(?:wn-lore|lore):\s*[\s\S]+?\s*-->/g, '').trim();
			}

			let origin: string | undefined;
			const originMatch = desc.match(/<!--\s*origin:\s*([\s\S]+?)\s*-->/);
			if (originMatch) {
				origin = originMatch[1];
				desc = desc.replace(/<!--\s*origin:\s*[\s\S]+?\s*-->/g, '').trim();
			}

			let endNode: string | undefined;
			const endNodeMatch = desc.match(END_NODE_COMMENT_REGEX);
			if (endNodeMatch) {
				endNode = endNodeMatch[1].trim() || undefined;
				desc = desc.replace(new RegExp(END_NODE_COMMENT_REGEX.source, 'g'), '').trim();
			}

			const chapterMatches = desc.matchAll(/\[\[(.+?)\]\]/g);
			const chapters: string[] = [];
			for (const match of chapterMatches) {
				chapters.push(match[1]);
			}

			desc = desc
				.replace(/\[\[.+?\]\]/g, '')
				.split('\n')
				.map(text => text.trimEnd())
				.join('\n')
				.trim();

			const chapter = serializeTimelineChapterList(chapters);
			if (!pendingId && !desc && !chapter && !origin && !important && !endNode && !inlineType) {
				continue;
			}

			const resolvedType = inlineType ?? (currentType || undefined);
			let resolvedId = pendingId;
			if (!resolvedId || seenIds.has(resolvedId)) {
				resolvedId = `pe_auto_${events.length}_${stableShortHash(`${desc}|${chapter}|${origin || ''}|${important ? '1' : '0'}|${resolvedType || ''}|${endNode || ''}`)}`;
				while (seenIds.has(resolvedId)) {
					resolvedId += '_x';
				}
			}
			seenIds.add(resolvedId);

			events.push({
				id: resolvedId,
				description: desc,
				chapter,
				origin,
				important: important ? true : undefined,
				type: resolvedType,
				lores: itemLores.length > 0 ? itemLores : undefined,
				endNode
			});
			continue;
		}
		i++;
	}

	return events.map(deepClonePendingEvent);
}

export function parseTimelineSpans(
	content: string
): TimelineSpan[] {
	if (!content || typeof content !== 'string') return [];
	const { spansSectionContent } = splitTimelineSections(content);
	if (!spansSectionContent.trim()) return [];

	const lines = spansSectionContent.split(/\r?\n/);
	const spans: TimelineSpan[] = [];
	const seenIds = new Set<string>();
	const typeLabel = t('timeline.type-label');
	const typeRegex = new RegExp(`^\\*\\*(?:Type|类型|類型|分類|${escapeRegex(typeLabel)})\\*\\*[:：]\\s*(.*)$`);
	let currentType = '';
	let i = 0;

	while (i < lines.length) {
		const line = lines[i];
		const trimmedLine = line.trim();
		if (!trimmedLine || trimmedLine.startsWith('#')) {
			i++;
			continue;
		}
		const typeMatch = trimmedLine.match(typeRegex);
		if (typeMatch) {
			currentType = typeMatch[1].trim();
			i++;
			continue;
		}
		if (line.startsWith('- ')) {
			let rawFirstLine = line.slice(2);
			const descLines: string[] = [];
			i++;
			while (i < lines.length && lines[i].startsWith('  ') && !lines[i].startsWith('- ')) {
				const continuationLine = lines[i].slice(2);
				if (continuationLine.trim()) {
					descLines.push(continuationLine.trimEnd());
				}
				i++;
			}

			let spanId: string | undefined;
			let startNode = '';
			let endNode = '';
			const metaMatch = rawFirstLine.match(SPAN_META_COMMENT_REGEX);
			if (metaMatch) {
				const rawMeta = metaMatch[1].trim();
				try {
					const parsed = JSON.parse(rawMeta) as unknown;
					if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
						const record = parsed as Record<string, unknown>;
						if (typeof record.id === 'string') spanId = record.id.trim() || undefined;
						if (typeof record.start === 'string') startNode = record.start.trim();
						if (typeof record.end === 'string') endNode = record.end.trim();
					}
				} catch {
					// Fallback ignored for malformed JSON comment
				}
				rawFirstLine = rawFirstLine.replace(new RegExp(SPAN_META_COMMENT_REGEX.source, 'g'), '').trim();
			}

			let important = false;
			if (/<!--\s*wn-important\s*-->/.test(rawFirstLine)) {
				important = true;
				rawFirstLine = rawFirstLine.replace(/<!--\s*wn-important\s*-->/g, '').trim();
			}

			let inlineType: string | undefined;
			const inlineTypeMatch = rawFirstLine.match(TYPE_COMMENT_REGEX);
			if (inlineTypeMatch) {
				inlineType = inlineTypeMatch[1].trim() || undefined;
				rawFirstLine = rawFirstLine.replace(new RegExp(TYPE_COMMENT_REGEX.source, 'g'), '').trim();
			}

			// Silently strip legacy inline lore comments from span titles for backward compatibility
			rawFirstLine = rawFirstLine.replace(/<!--\s*(?:wn-lore|lore):\s*[\s\S]+?\s*-->/g, '').trim();

			const title = rawFirstLine.trim();
			const description = descLines.join('\n').trim() || undefined;
			if (!title && !startNode && !endNode) {
				continue;
			}

			const resolvedType = inlineType ?? (currentType || undefined);
			let resolvedId = spanId;
			if (!resolvedId || seenIds.has(resolvedId)) {
				resolvedId = `sp_auto_${spans.length}_${stableShortHash(`${title}|${startNode}|${endNode}|${resolvedType || ''}`)}`;
				while (seenIds.has(resolvedId)) {
					resolvedId += '_x';
				}
			}
			seenIds.add(resolvedId);

			spans.push({
				id: resolvedId,
				title,
				description,
				startNode,
				endNode: endNode || startNode,
				type: resolvedType,
				important: important ? true : undefined
			});
			continue;
		}
		i++;
	}

	return spans.map(deepCloneSpan);
}

export function parseTimelineContent(
	content: string,
	canonicalizeLores: LoreCanonicalizer = defaultCanonicalizeLores,
	sourceSpans?: Map<TimelineItem, TimelineSourceLine[]>
): TimelineEntry[] {
	if (!content || typeof content !== 'string') return [];
	const { mainContent, removedRanges } = splitTimelineSections(content);
	if (!mainContent.trim()) return [];
	const mapMainOffsetToOriginal = (offset: number): number => {
		let orig = offset;
		for (const range of removedRanges) {
			if (orig >= range.start) {
				orig += range.end - range.start;
			} else {
				break;
			}
		}
		return orig;
	};
	const toOrigLineSpan = (start: number, end: number): TimelineSourceLine => ({
		start: mapMainOffsetToOriginal(start),
		end: mapMainOffsetToOriginal(end)
	});
	const entries: TimelineEntry[] = [];
	const segments: Array<{ start: number; end: number }> = [];
	const separatorRegex = /\r?\n---[ \t]*(?:\r?\n|$)/g;
	let segStart = 0;
	let sepMatch: RegExpExecArray | null;
	while ((sepMatch = separatorRegex.exec(mainContent)) !== null) {
		segments.push({ start: segStart, end: sepMatch.index });
		segStart = sepMatch.index + sepMatch[0].length;
	}
	if (segStart <= mainContent.length) {
		segments.push({ start: segStart, end: mainContent.length });
	}
	const seenNodeIds = new Set<string>();
	const typeLabel = t('timeline.type-label');
	const typeRegex = new RegExp(`^\\*\\*(?:Type|类型|類型|分類|${escapeRegex(typeLabel)})\\*\\*[:：]\\s*(.*)$`);

	for (let blockIdx = 0; blockIdx < segments.length; blockIdx++) {
		const segment = segments[blockIdx];
		const block = mainContent.slice(segment.start, segment.end);
		const currentBlockOffset = segment.start;
		const trimmed = block.trim();
		if (!trimmed.startsWith('## ')) continue;

		const lines = trimmed.split('\n');
		const lineSpans: TimelineSourceLine[] = [];
		if (sourceSpans) {
			let cursor = currentBlockOffset + block.length - block.trimStart().length;
			for (const line of lines) {
				lineSpans.push(toOrigLineSpan(cursor, cursor + line.length - (line.endsWith('\r') ? 1 : 0)));
				cursor += line.length + 1;
			}
		}
		let headingRaw = lines[0].replace(/\r$/, '').replace(/^## /, '');
		let timePending = false;
		let nodeId: string | undefined;

		if (TIME_PENDING_COMMENT_REGEX.test(headingRaw)) {
			timePending = true;
			headingRaw = headingRaw.replace(new RegExp(TIME_PENDING_COMMENT_REGEX.source, 'g'), '');
		}
		const headingNodeMatch = headingRaw.match(NODE_ID_COMMENT_REGEX);
		if (headingNodeMatch) {
			nodeId = headingNodeMatch[1];
			headingRaw = headingRaw.replace(new RegExp(NODE_ID_COMMENT_REGEX.source, 'g'), '');
		}

		const items: TimelineItem[] = [];
		const nodeLores: string[] = [];
		const blockTypes: string[] = [];
		let currentType: string = '';
		let firstTypeLineIndex = -1;
		let lastItemLineIndex = -1;

		let i = 1;
		while (i < lines.length) {
			const line = lines[i];
			const trimmedLine = line.trim();

			if (!trimmedLine) {
				i++;
				continue;
			}

			if (/^<!--\s*wn-time-pending\s*-->$/.test(trimmedLine)) {
				timePending = true;
				i++;
				continue;
			}
			const blockNodeMatch = trimmedLine.match(/^<!--\s*wn-node:\s*([a-zA-Z0-9_-]+)\s*-->$/);
			if (blockNodeMatch) {
				if (!nodeId) nodeId = blockNodeMatch[1];
				i++;
				continue;
			}

			const blockTypeMatch = trimmedLine.match(/^<!--\s*wn-type:\s*([\s\S]+?)\s*-->$/);
			if (blockTypeMatch) {
				const typeVal = blockTypeMatch[1].trim();
				if (typeVal && !blockTypes.includes(typeVal)) {
					blockTypes.push(typeVal);
				}
				i++;
				continue;
			}

			const blockLoreMatch = trimmedLine.match(/^<!--\s*(?:wn-lore|lore):\s*([\s\S]+?)\s*-->$/);
			if (blockLoreMatch) {
				const rawLores = parseLoreComment(blockLoreMatch[1]);
				nodeLores.push(...canonicalizeLores(rawLores));
				i++;
				continue;
			}

			const typeMatch = trimmedLine.match(typeRegex);
			if (typeMatch) {
				if (firstTypeLineIndex === -1) firstTypeLineIndex = i;
				let typeVal = typeMatch[1].trim();
				const lineLoreMatch = typeVal.match(/<!--\s*(?:wn-lore|lore):\s*([\s\S]+?)\s*-->/);
				if (lineLoreMatch) {
					const rawLores = parseLoreComment(lineLoreMatch[1]);
					nodeLores.push(...canonicalizeLores(rawLores));
					typeVal = typeVal.replace(/<!--\s*(?:wn-lore|lore):\s*[\s\S]+?\s*-->/g, '').trim();
				}
				currentType = typeVal;
				if (typeVal && !blockTypes.includes(typeVal)) {
					blockTypes.push(typeVal);
				}
				i++;
				continue;
			}

			if (line.startsWith('**')) {
				const lineLoreMatch = line.match(/<!--\s*(?:wn-lore|lore):\s*([\s\S]+?)\s*-->/);
				if (lineLoreMatch) {
					const rawLores = parseLoreComment(lineLoreMatch[1]);
					nodeLores.push(...canonicalizeLores(rawLores));
				}
				i++;
				continue;
			}

			if (line.startsWith('- ')) {
				const itemStartLine = i;
				lastItemLineIndex = i;
				let desc = line.slice(2);

				i++;
				while (i < lines.length && lines[i].startsWith('  ') && !lines[i].startsWith('- ')) {
					lastItemLineIndex = i;
					const continuationLine = lines[i].slice(2);
					if (continuationLine.trim()) {
						desc += '\n' + continuationLine;
					}
					i++;
				}

				let important = false;
				if (/<!--\s*wn-blank\s*-->/.test(desc)) {
					desc = desc.replace(/<!--\s*wn-blank\s*-->/g, '').trim();
				}
				if (/<!--\s*wn-important\s*-->/.test(desc)) {
					important = true;
					desc = desc.replace(/<!--\s*wn-important\s*-->/g, '').trim();
				}

				let inlineType: string | undefined;
				const inlineTypeMatch = desc.match(TYPE_COMMENT_REGEX);
				if (inlineTypeMatch) {
					inlineType = inlineTypeMatch[1].trim() || undefined;
					desc = desc.replace(new RegExp(TYPE_COMMENT_REGEX.source, 'g'), '').trim();
				}

				let itemLores: string[] | undefined;
				const loreMatch = desc.match(/<!--\s*(?:wn-lore|lore):\s*([\s\S]+?)\s*-->/);
				if (loreMatch) {
					const rawLores = parseLoreComment(loreMatch[1]);
					const canonical = canonicalizeLores(rawLores);
					if (canonical.length > 0) {
						itemLores = canonical;
					}
					desc = desc.replace(/<!--\s*(?:wn-lore|lore):\s*[\s\S]+?\s*-->/g, '').trim();
				}

				let origin: string | undefined;
				const originMatch = desc.match(/<!--\s*origin:\s*([\s\S]+?)\s*-->/);
				if (originMatch) {
					origin = originMatch[1];
					desc = desc.replace(/<!--\s*origin:\s*[\s\S]+?\s*-->/g, '').trim();
				}

				let endNode: string | undefined;
				const endNodeMatch = desc.match(END_NODE_COMMENT_REGEX);
				if (endNodeMatch) {
					endNode = endNodeMatch[1].trim() || undefined;
					desc = desc.replace(new RegExp(END_NODE_COMMENT_REGEX.source, 'g'), '').trim();
				}

				const chapterMatches = desc.matchAll(/\[\[(.+?)\]\]/g);
				const chapters: string[] = [];
				for (const match of chapterMatches) {
					chapters.push(match[1]);
				}

				desc = desc
					.replace(/\[\[.+?\]\]/g, '')
					.split('\n')
					.map(text => text.trimEnd())
					.join('\n')
					.trim();

				const chapter = serializeTimelineChapterList(chapters);

				const item: TimelineItem = {
					description: desc,
					chapter,
					origin,
					important,
					type: inlineType !== undefined ? inlineType : (firstTypeLineIndex >= 0 ? currentType : undefined),
					lores: itemLores,
					endNode
				};
				items.push(item);
				sourceSpans?.set(item, lineSpans.slice(itemStartLine, i));
				continue;
			}

			i++;
		}

		const isBottomLegacyType = firstTypeLineIndex !== -1 && (lastItemLineIndex === -1 || firstTypeLineIndex > lastItemLineIndex);
		const primaryType = blockTypes[0] || '';

		if (isBottomLegacyType && primaryType) {
			for (const it of items) {
				if (!it.type) it.type = primaryType;
			}
		} else if (firstTypeLineIndex !== -1) {
			for (const it of items) {
				if (it.type === undefined) it.type = '';
			}
		}

		if (items.length === 0) {
			const descLines: string[] = [];
			const descLineIndices: number[] = [];
			let j = 1;
			while (j < lines.length && !lines[j].startsWith('**') && !lines[j].startsWith('- ')) {
				const l = lines[j].trim();
				if (l) {
					if (/^<!--\s*wn-time-pending\s*-->$/.test(l)) {
						timePending = true;
					} else if (/^<!--\s*wn-node:\s*([a-zA-Z0-9_-]+)\s*-->$/.test(l)) {
						const match = l.match(/^<!--\s*wn-node:\s*([a-zA-Z0-9_-]+)\s*-->$/);
						if (match && !nodeId) nodeId = match[1];
					} else if (/^<!--\s*wn-type:\s*([\s\S]+?)\s*-->$/.test(l)) {
						// Already collected in blockTypes above
					} else {
						const blockLoreMatch = l.match(/^<!--\s*(?:wn-lore|lore):\s*([\s\S]+?)\s*-->$/);
						if (blockLoreMatch) {
							const rawLores = parseLoreComment(blockLoreMatch[1]);
							nodeLores.push(...canonicalizeLores(rawLores));
						} else {
							descLines.push(l);
							descLineIndices.push(j);
						}
					}
				}
				j++;
			}
			let description = descLines.join('\n');
			if (description) {
				let important = false;
				if (/<!--\s*wn-important\s*-->/.test(description)) {
					important = true;
					description = description.replace(/<!--\s*wn-important\s*-->/g, '').trim();
				}

				const loreMatch = description.match(/<!--\s*(?:wn-lore|lore):\s*([\s\S]+?)\s*-->/);
				if (loreMatch) {
					const rawLores = parseLoreComment(loreMatch[1]);
					nodeLores.push(...canonicalizeLores(rawLores));
					description = description.replace(/<!--\s*(?:wn-lore|lore):\s*[\s\S]+?\s*-->/g, '').trim();
				}

				let origin: string | undefined;
				const originMatch = description.match(/<!--\s*origin:\s*([\s\S]+?)\s*-->/);
				if (originMatch) {
					origin = originMatch[1];
					description = description.replace(/<!--\s*origin:\s*[\s\S]+?\s*-->/g, '').trim();
				}

				const chapterMatches = description.matchAll(/\[\[(.+?)\]\]/g);
				const chapters: string[] = [];
				for (const match of chapterMatches) {
					chapters.push(match[1]);
				}
				if (chapters.length > 0) {
					description = description.replace(/\[\[.+?\]\]/g, '').trim();
				}

				const item: TimelineItem = {
					description,
					chapter: serializeTimelineChapterList(chapters),
					origin,
					important,
					type: primaryType || undefined
				};
				items.push(item);
				sourceSpans?.set(item, descLineIndices.map(lineIdx => lineSpans[lineIdx]));
			}
		}

		const time = timePending ? '' : headingRaw.trim();
		let resolvedNodeId = nodeId;
		if (timePending || resolvedNodeId) {
			if (!resolvedNodeId || seenNodeIds.has(resolvedNodeId)) {
				resolvedNodeId = `nd_auto_${blockIdx}_${stableShortHash(trimmed)}`;
				while (seenNodeIds.has(resolvedNodeId)) {
					resolvedNodeId += '_x';
				}
			}
			seenNodeIds.add(resolvedNodeId);
		}

		const uniqueLores = [...new Set(nodeLores)];
		if (items.length === 0) {
			entries.push({
				time,
				timePending: timePending ? true : undefined,
				nodeId: resolvedNodeId,
				type: primaryType,
				description: '',
				chapter: '',
				rawBlock: trimmed,
				items: [],
				lores: uniqueLores.length > 0 ? uniqueLores : undefined
			});
			continue;
		}

		const normalizedItems: TimelineItem[] = items.map(item => {
			const cleanType = item.type?.trim() || undefined;
			const resolvedItemLores = item.lores && item.lores.length > 0
				? [...new Set(item.lores)]
				: (uniqueLores.length > 0 ? [...uniqueLores] : undefined);
			const nextItem: TimelineItem = {
				description: item.description,
				chapter: item.chapter,
				origin: item.origin,
				important: item.important,
				type: cleanType,
				lores: resolvedItemLores,
				endNode: item.endNode?.trim() || undefined
			};
			if (sourceSpans) {
				const spans = sourceSpans.get(item);
				if (spans) sourceSpans.set(nextItem, spans);
				sourceSpans.delete(item);
			}
			return nextItem;
		});
		const itemTypes = [...new Set(normalizedItems.map(it => it.type).filter((type): type is string => Boolean(type)))];
		const aggregatedLores = getTimelineEntryLores({ items: normalizedItems, lores: uniqueLores });
		entries.push({
			time,
			timePending: timePending ? true : undefined,
			nodeId: resolvedNodeId,
			type: itemTypes[0] || primaryType,
			description: normalizedItems.map(it => it.description).filter(Boolean).join('\n'),
			chapter: aggregateTimelineChapterLists(normalizedItems.map(it => it.chapter)),
			rawBlock: trimmed,
			items: normalizedItems,
			lores: aggregatedLores.length > 0 ? aggregatedLores : undefined
		});
	}

	return entries;
}

export function findTimelineEntryHeadingOffset(
	content: string,
	entryIndex: number,
	canonicalizeLores: LoreCanonicalizer = defaultCanonicalizeLores
): number | undefined {
	const { removedRanges } = splitTimelineSections(content);
	const headings = [...content.matchAll(/^## .+$/gm)].filter(h =>
		!removedRanges.some(range => h.index >= range.start && h.index < range.end)
	);
	let index = 0;
	for (let i = 0; i < headings.length; i++) {
		const start = headings[i].index;
		let limit = headings[i + 1]?.index ?? content.length;
		for (const range of removedRanges) {
			if (start < range.start && range.start < limit) {
				limit = range.start;
			}
		}
		const sepRegex = /\r?\n---[ \t]*(?:\r?\n|$)/g;
		sepRegex.lastIndex = start;
		const sepMatch = sepRegex.exec(content);
		const end = sepMatch && sepMatch.index < limit ? sepMatch.index + sepMatch[0].length : limit;
		const count = parseTimelineContent(content.slice(start, end), canonicalizeLores).length;
		if (entryIndex < index + count) return start;
		index += count;
	}
	return undefined;
}
