import { getTimelineLabel } from '../../i18n/data-keys';
import {
	PENDING_SECTION_END_MARKER,
	PENDING_SECTION_START_MARKER,
	SPANS_SECTION_END_MARKER,
	SPANS_SECTION_START_MARKER,
	createTimelineEntityId,
	formatLoreComment,
	getTimelineItemLores,
	getTimelineItemType,
	isTimelineItemNonEmpty,
	normalizeTimelineEntryForSnapshot,
	parseTimelineChapterList,
	splitTimelineSections,
	type PendingTimelineEvent,
	type TimelineEntry,
	type TimelineItem,
	type TimelineSourceLine,
	type TimelineSpan
} from './TimelineModel';

export function formatBulletItemLines(
	item: Pick<TimelineItem, 'description' | 'chapter' | 'origin' | 'important' | 'lores' | 'endNode' | 'type'>,
	pendingId?: string,
	resolvedLores?: readonly string[],
	resolvedType?: string,
	allowBlankItem = false
): string[] {
	const result: string[] = [];
	const descriptions = item.description ? item.description.split('\n').filter(line => line.trim()) : [];
	const chapters = item.chapter ? parseTimelineChapterList(item.chapter) : [];
	const chapterLinks = chapters.map(c => `[[${c}]]`).join(' ');
	const loreList = resolvedLores !== undefined ? [...resolvedLores] : (item.lores || []);
	const loreComment = loreList.length > 0 ? formatLoreComment(loreList) : '';
	const effectiveType = (resolvedType !== undefined ? resolvedType : (item.type || '')).trim();
	const typeComment = effectiveType ? `<!-- wn-type: ${effectiveType.replace(/\n/g, ' ')} -->` : '';
	const endNodeTrimmed = item.endNode?.trim() || '';
	const endNodeComment = endNodeTrimmed ? `<!-- wn-end: ${endNodeTrimmed.replace(/\n/g, ' ')} -->` : '';
	const idComment = pendingId ? `<!-- wn-pending-id: ${pendingId} -->` : '';

	if (descriptions.length > 0) {
		const firstLineParts: string[] = [descriptions[0]];
		if (chapterLinks) firstLineParts.push(chapterLinks);
		if (item.important) firstLineParts.push('<!-- wn-important -->');
		if (typeComment) firstLineParts.push(typeComment);
		if (endNodeComment) firstLineParts.push(endNodeComment);
		if (loreComment) firstLineParts.push(loreComment);
		if (item.origin) firstLineParts.push(`<!-- origin: ${item.origin.replace(/\n/g, ' ')} -->`);
		if (idComment) firstLineParts.push(idComment);
		result.push(`- ${firstLineParts.join(' ')}`);

		for (let i = 1; i < descriptions.length; i++) {
			result.push(`  ${descriptions[i]}`);
		}
	} else if (chapterLinks || item.origin || item.important || typeComment || loreComment || endNodeComment || idComment) {
		const parts: string[] = [];
		if (chapterLinks) parts.push(chapterLinks);
		if (item.important) parts.push('<!-- wn-important -->');
		if (typeComment) parts.push(typeComment);
		if (endNodeComment) parts.push(endNodeComment);
		if (loreComment) parts.push(loreComment);
		if (item.origin) parts.push(`<!-- origin: ${item.origin.replace(/\n/g, ' ')} -->`);
		if (idComment) parts.push(idComment);
		if (parts.length > 0) result.push(`- ${parts.join(' ')}`);
	} else if (allowBlankItem) {
		result.push('- <!-- wn-blank -->');
	}
	return result;
}

export function formatTimelineEntry(
	entry: TimelineEntry,
	options?: { allowAutoNodeId?: boolean }
): string {
	const lines: string[] = [];
	const heading = entry.timePending ? getTimelineLabel('timePending') + ' <!-- wn-time-pending -->' : entry.time;
	const allowAutoNodeId = options?.allowAutoNodeId !== false;
	const nodeId = entry.nodeId?.trim() || (entry.timePending && allowAutoNodeId ? createTimelineEntityId('nd') : '');
	const nodeMarker = nodeId ? ` <!-- wn-node: ${nodeId} -->` : '';
	lines.push(`## ${heading}${nodeMarker}`);
	lines.push('');

	const items = entry.items !== undefined
		? entry.items
		: (isTimelineItemNonEmpty(entry)
			? [{
				description: entry.description,
				chapter: entry.chapter,
				origin: entry.origin,
				important: entry.important,
				type: entry.type?.trim() || undefined,
				lores: entry.lores ? [...entry.lores] : undefined
			}]
			: []);

	if (items.length === 0) {
		if (entry.type?.trim()) {
			lines.push(`<!-- wn-type: ${entry.type.trim().replace(/\n/g, ' ')} -->`);
		}
		if (entry.lores && entry.lores.length > 0) {
			const comment = formatLoreComment(entry.lores);
			if (comment) {
				lines.push(comment);
			}
		}
	} else {
		for (const it of items) {
			lines.push(
				...formatBulletItemLines(
					it,
					undefined,
					getTimelineItemLores(it, entry),
					getTimelineItemType(it, entry),
					true
				)
			);
		}
	}

	lines.push('');
	lines.push('---');
	lines.push('');
	lines.push('');

	return lines.join('\n');
}

export function formatTimelinePendingSection(pendingEvents: readonly PendingTimelineEvent[]): string {
	if (!pendingEvents || pendingEvents.length === 0) return '';
	const lines: string[] = [
		PENDING_SECTION_START_MARKER,
		`## ${getTimelineLabel('pendingSection')}`,
		''
	];
	for (const event of pendingEvents) {
		const resolvedId = event.id?.trim() || createTimelineEntityId('pe');
		lines.push(...formatBulletItemLines(event, resolvedId, undefined, event.type?.trim() || ''));
	}
	lines.push(PENDING_SECTION_END_MARKER);
	lines.push('');
	return lines.join('\n');
}

export function replaceTimelinePendingSection(
	content: string,
	pendingEvents: readonly PendingTimelineEvent[]
): string {
	const { pendingStart, pendingEnd } = splitTimelineSections(content);
	const section = formatTimelinePendingSection(pendingEvents);
	if (pendingStart >= 0) {
		return content.slice(0, pendingStart) + section + content.slice(pendingEnd);
	}
	const separator = section && content && !content.endsWith('\n') ? '\n' : '';
	return content + separator + section;
}

function formatSpanItemLines(span: TimelineSpan): string[] {
	const result: string[] = [];
	const resolvedId = span.id?.trim() || createTimelineEntityId('sp');
	const metaPayload = JSON.stringify({
		id: resolvedId,
		start: span.startNode.trim(),
		end: (span.endNode || span.startNode).trim()
	});
	const title = (span.title || '').replace(/\r?\n/g, ' ').trim();
	const parts: string[] = [];
	if (title) parts.push(title);
	parts.push(`<!-- wn-span: ${metaPayload} -->`);
	if (span.important) parts.push('<!-- wn-important -->');
	const spanType = span.type?.trim() || '';
	if (spanType) parts.push(`<!-- wn-type: ${spanType.replace(/\n/g, ' ')} -->`);
	result.push(`- ${parts.join(' ')}`);

	if (span.description) {
		const descLines = span.description.split(/\r?\n/).filter(line => line.trim());
		for (const line of descLines) {
			result.push(`  ${line}`);
		}
	}
	return result;
}

export function formatTimelineSpansSection(spans: readonly TimelineSpan[]): string {
	if (!spans || spans.length === 0) return '';
	const lines: string[] = [
		SPANS_SECTION_START_MARKER,
		`## ${getTimelineLabel('spansSection')}`,
		''
	];
	for (const span of spans) {
		lines.push(...formatSpanItemLines(span));
	}
	lines.push(SPANS_SECTION_END_MARKER);
	lines.push('');
	return lines.join('\n');
}

export function replaceTimelineSpansSection(
	content: string,
	spans: readonly TimelineSpan[]
): string {
	const { spansStart, spansEnd } = splitTimelineSections(content);
	const section = formatTimelineSpansSection(spans);
	if (spansStart >= 0) {
		return content.slice(0, spansStart) + section + content.slice(spansEnd);
	}
	const separator = section && content && !content.endsWith('\n') ? '\n' : '';
	return content + separator + section;
}

export function serializeTimelineDocument(
	entries: readonly TimelineEntry[],
	pendingEvents: readonly PendingTimelineEvent[],
	spans: readonly TimelineSpan[] = []
): string {
	let content = '';
	for (const entry of entries) {
		content += formatTimelineEntry(entry);
	}
	const pendingSection = formatTimelinePendingSection(pendingEvents);
	if (pendingSection) {
		if (content && !content.endsWith('\n')) content += '\n';
		content += pendingSection;
	}
	const spansSection = formatTimelineSpansSection(spans);
	if (spansSection) {
		if (content && !content.endsWith('\n')) content += '\n';
		content += spansSection;
	}
	return content;
}

export function matchesTimelineEntry(candidate: TimelineEntry, expected: TimelineEntry): boolean {
	return formatTimelineEntry(normalizeTimelineEntryForSnapshot(candidate), { allowAutoNodeId: false }).trim() ===
		formatTimelineEntry(normalizeTimelineEntryForSnapshot(expected), { allowAutoNodeId: false }).trim();
}

export function resolveTargetTimelineIndex(
	entries: TimelineEntry[],
	index: number,
	expectedEntry?: TimelineEntry
): number {
	if (expectedEntry) {
		if (Number.isInteger(index) && index >= 0 && index < entries.length && matchesTimelineEntry(entries[index], expectedEntry)) {
			return index;
		}
		const matchingIndices: number[] = [];
		for (let i = 0; i < entries.length; i++) {
			if (matchesTimelineEntry(entries[i], expectedEntry)) {
				matchingIndices.push(i);
			}
		}

		if (matchingIndices.length === 1) {
			return matchingIndices[0];
		}

		return -1;
	}

	if (!Number.isInteger(index) || index < 0 || index >= entries.length) {
		return -1;
	}
	return index;
}

export function patchTimelineItemImportance(
	content: string,
	lineSpans: readonly TimelineSourceLine[],
	important: boolean
): string {
	if (lineSpans.length === 0) return content;
	const markerRegex = /<!--\s*wn-important\s*-->/;
	const hasMarker = lineSpans.some(span => markerRegex.test(content.slice(span.start, span.end)));
	if (important) {
		if (hasMarker) return content;
		const first = lineSpans[0];
		const lineText = content.slice(first.start, first.end);
		const originMatch = lineText.match(/<!--\s*origin:/);
		let patchedLine: string;
		if (originMatch && originMatch.index !== undefined) {
			const beforeOrigin = lineText.slice(0, originMatch.index);
			const prefixSpace = beforeOrigin.length > 0 && !/[ \t]$/.test(beforeOrigin) ? ' ' : '';
			patchedLine = `${beforeOrigin}${prefixSpace}<!-- wn-important --> ${lineText.slice(originMatch.index)}`;
		} else {
			const prefixSpace = lineText.length > 0 && !/[ \t]$/.test(lineText) ? ' ' : '';
			patchedLine = `${lineText}${prefixSpace}<!-- wn-important -->`;
		}
		return content.slice(0, first.start) + patchedLine + content.slice(first.end);
	}
	if (!hasMarker) return content;
	let result = content;
	for (let idx = lineSpans.length - 1; idx >= 0; idx--) {
		const span = lineSpans[idx];
		const lineText = result.slice(span.start, span.end);
		if (!markerRegex.test(lineText)) continue;
		let nextLine = lineText.replace(/([ \t]?)<!--\s*wn-important\s*-->([ \t]?)/g, (_m, before: string, after: string) =>
			after ? before : ''
		);
		if (idx > 0 && nextLine.trim() === '') {
			let removeStart = span.start;
			if (removeStart >= 2 && result[removeStart - 2] === '\r' && result[removeStart - 1] === '\n') {
				removeStart -= 2;
			} else if (removeStart >= 1 && result[removeStart - 1] === '\n') {
				removeStart -= 1;
			}
			result = result.slice(0, removeStart) + result.slice(span.end);
		} else {
			if (lineText.startsWith('- ') && !nextLine.startsWith('- ')) {
				nextLine = `- ${nextLine.trimStart()}`;
			}
			result = result.slice(0, span.start) + nextLine + result.slice(span.end);
		}
	}
	return result;
}
