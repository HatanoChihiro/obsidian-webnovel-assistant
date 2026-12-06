import { t } from '../../i18n';
import { getTimelineLabel } from '../../i18n/data-keys';

export interface TimelineItem {
	description: string;
	chapter: string;
	origin?: string;
	important?: boolean;
	type?: string;
	lores?: string[];
	endNode?: string;
}

export interface TimelineEntry {
	time: string;
	timePending?: boolean;
	nodeId?: string;
	type?: string;
	description: string;
	chapter: string;
	rawBlock: string;
	origin?: string;
	important?: boolean;
	lores?: string[];
	items?: TimelineItem[];
}

export interface PendingTimelineEvent {
	id: string;
	description: string;
	chapter: string;
	origin?: string;
	important?: boolean;
	type?: string;
	lores?: string[];
	endNode?: string;
}

export interface TimelineSpan {
	id: string;
	title: string;
	description?: string;
	startNode: string;
	endNode: string;
	type?: string;
	important?: boolean;
}

export interface TimelineDocument {
	entries: TimelineEntry[];
	pendingEvents: PendingTimelineEvent[];
	spans?: TimelineSpan[];
}

export interface TimelineInsertAnchor {
	afterEntryIndex?: number;
	expectedAfterEntry?: TimelineEntry;
	beforeEntryIndex?: number;
	expectedBeforeEntry?: TimelineEntry;
	fallbackIndex?: number;
}

export interface ChapterTimelineNode {
	time: string;
	timePending?: boolean;
	nodeId?: string;
	type?: string;
	lores?: string[];
	items: TimelineItem[];
	entry: TimelineEntry;
}

export interface TimelineSourceLine {
	start: number;
	end: number;
}

export const PENDING_SECTION_START_MARKER = '<!-- wn-pending-events:start -->';
export const PENDING_SECTION_END_MARKER = '<!-- wn-pending-events:end -->';
export const PENDING_SECTION_MARKER_REGEX = /^<!--[ \t]*wn-pending-events:(start|end)[ \t]*-->[ \t]*\r?$/gm;
export const SPANS_SECTION_START_MARKER = '<!-- wn-timeline-spans:start -->';
export const SPANS_SECTION_END_MARKER = '<!-- wn-timeline-spans:end -->';
export const SPANS_SECTION_MARKER_REGEX = /^<!--[ \t]*wn-timeline-spans:(start|end)[ \t]*-->[ \t]*\r?$/gm;
export const TIME_PENDING_COMMENT_REGEX = /<!--\s*wn-time-pending\s*-->/;
export const NODE_ID_COMMENT_REGEX = /<!--\s*wn-node:\s*([a-zA-Z0-9_-]+)\s*-->/;
export const PENDING_ID_COMMENT_REGEX = /<!--\s*wn-pending-id:\s*([a-zA-Z0-9_-]+)\s*-->/;
export const TYPE_COMMENT_REGEX = /<!--\s*wn-type:\s*([\s\S]+?)\s*-->/;
export const END_NODE_COMMENT_REGEX = /<!--\s*wn-end:\s*([\s\S]+?)\s*-->/;
export const SPAN_META_COMMENT_REGEX = /<!--\s*wn-span:\s*([\s\S]+?)\s*-->/;

let timelineEntityIdCounter = 0;

export function createTimelineEntityId(prefix: 'nd' | 'pe' | 'sp'): string {
	timelineEntityIdCounter += 1;
	const ts = Date.now().toString(36);
	const seq = timelineEntityIdCounter.toString(36);
	const rand = Math.random().toString(36).slice(2, 6);
	return `${prefix}_${ts}_${seq}_${rand}`;
}

export function getTimelineNodeRef(node: Pick<TimelineEntry, 'nodeId' | 'time' | 'timePending'>): string {
	const id = node.nodeId?.trim();
	if (id) return id;
	if (!node.timePending && node.time?.trim()) return node.time.trim();
	return '';
}

export function resolveTimelineNodeRefIndex(
	entries: readonly Pick<TimelineEntry, 'nodeId' | 'time' | 'timePending'>[],
	ref?: string
): number {
	const trimmed = ref?.trim();
	if (!trimmed) return -1;
	const byId = entries.findIndex(e => e.nodeId?.trim() === trimmed);
	if (byId !== -1) return byId;
	return entries.findIndex(e => !e.timePending && e.time.trim() === trimmed);
}

export function getTimelineNodeDisplayTime(node: Pick<TimelineEntry, 'time' | 'timePending'>): string {
	return node.timePending ? t('timeline.time-pending') : node.time;
}

export function getTimelineEntryLocateCandidates(entry: Pick<TimelineEntry, 'time' | 'timePending' | 'nodeId'>): string[] {
	const nodeMarker = entry.nodeId ? 'wn-node: ' + entry.nodeId : '';
	if (entry.timePending) {
		const displayLabel = getTimelineNodeDisplayTime(entry);
		const fileLabel = getTimelineLabel('timePending');
		return [
			nodeMarker,
			`## ${fileLabel}`,
			`## ${displayLabel}`,
			displayLabel
		].filter(Boolean);
	}
	return [nodeMarker, `## ${entry.time}`, `# ${entry.time}`, entry.time].filter(Boolean);
}

export function stableShortHash(input: string): string {
	let hash = 2166136261;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return (hash >>> 0).toString(36);
}

function extractMarkedSection(
	content: string,
	markerRegex: RegExp
): { sectionContent: string; rawBlock: string; start: number; end: number } {
	let startMarker: RegExpExecArray | undefined;
	for (const marker of content.matchAll(markerRegex)) {
		if (marker[1] === 'start') {
			startMarker = marker;
		} else if (startMarker) {
			const start = startMarker.index;
			const endPos = marker.index + marker[0].length;
			const end = endPos + (content[endPos] === '\n' ? 1 : 0);
			return {
				sectionContent: content.slice(start + startMarker[0].length, marker.index),
				rawBlock: content.slice(start, end),
				start,
				end
			};
		}
	}
	return { sectionContent: '', rawBlock: '', start: -1, end: -1 };
}

export function splitTimelineSections(content: string): {
	mainContent: string;
	pendingSectionContent: string;
	pendingRawBlock: string;
	pendingStart: number;
	pendingEnd: number;
	spansSectionContent: string;
	spansRawBlock: string;
	spansStart: number;
	spansEnd: number;
	removedRanges: Array<{ start: number; end: number }>;
} {
	const pending = extractMarkedSection(content, PENDING_SECTION_MARKER_REGEX);
	const spans = extractMarkedSection(content, SPANS_SECTION_MARKER_REGEX);

	const removedRanges: Array<{ start: number; end: number }> = [];
	if (pending.start >= 0) removedRanges.push({ start: pending.start, end: pending.end });
	if (spans.start >= 0) removedRanges.push({ start: spans.start, end: spans.end });
	removedRanges.sort((a, b) => a.start - b.start);

	let mainContent = content;
	if (removedRanges.length > 0) {
		const parts: string[] = [];
		let cursor = 0;
		for (const range of removedRanges) {
			if (range.start > cursor) {
				parts.push(content.slice(cursor, range.start));
			}
			cursor = Math.max(cursor, range.end);
		}
		if (cursor < content.length) {
			parts.push(content.slice(cursor));
		}
		mainContent = parts.join('');
	}

	return {
		mainContent,
		pendingSectionContent: pending.sectionContent,
		pendingRawBlock: pending.rawBlock,
		pendingStart: pending.start,
		pendingEnd: pending.end,
		spansSectionContent: spans.sectionContent,
		spansRawBlock: spans.rawBlock,
		spansStart: spans.start,
		spansEnd: spans.end,
		removedRanges
	};
}

export function getTimelineEntryItems(
	entry: Pick<Partial<TimelineEntry>, 'items' | 'description' | 'chapter' | 'origin' | 'important' | 'type' | 'lores'> | undefined,
	options?: { ensureNonEmpty?: boolean }
): TimelineItem[] {
	if (!entry) {
		return options?.ensureNonEmpty
			? [{ description: '', chapter: '', origin: '' }]
			: [];
	}
	if (entry.items !== undefined) {
		if (entry.items.length > 0 || !options?.ensureNonEmpty) {
			return entry.items;
		}
	}
	const hasContent = Boolean(entry.description || entry.chapter || entry.origin || entry.important);
	if (hasContent || options?.ensureNonEmpty) {
		return [{
			description: entry.description || '',
			chapter: entry.chapter || '',
			origin: entry.origin,
			important: entry.important,
			type: entry.type,
			lores: entry.lores ? [...entry.lores] : undefined
		}];
	}
	return [];
}

export function getTimelineItemType(
	item: Pick<TimelineItem, 'type'>,
	entry?: Pick<TimelineEntry, 'type' | 'items'>
): string {
	if (item.type !== undefined) return item.type.trim();
	if (entry?.items?.some(it => it.type !== undefined)) return '';
	return entry?.type?.trim() || '';
}

export function getTimelineEntryTypes(
	entry: Pick<TimelineEntry, 'type' | 'items'>
): string[] {
	const types: string[] = [];
	const pushType = (raw?: string) => {
		const trimmed = raw?.trim() || '';
		if (trimmed && !types.includes(trimmed)) {
			types.push(trimmed);
		}
	};
	if (entry.items && entry.items.length > 0) {
		for (const item of entry.items) {
			pushType(getTimelineItemType(item, entry));
		}
	} else {
		pushType(entry.type);
	}
	return types;
}

export function getTimelineItemLores(
	item: Pick<TimelineItem, 'lores'>,
	entry?: Pick<TimelineEntry, 'lores' | 'items'>
): string[] {
	if (item.lores !== undefined) {
		return [...new Set(item.lores.map(l => l.trim()).filter(Boolean))];
	}
	if (entry?.items?.some(it => it.lores !== undefined)) {
		return [];
	}
	return [...new Set((entry?.lores || []).map(l => l.trim()).filter(Boolean))];
}

export function getTimelineEntryLores(
	entry: Pick<TimelineEntry, 'lores' | 'items'>
): string[] {
	const lores: string[] = [];
	const pushLore = (raw?: string) => {
		const trimmed = raw?.trim() || '';
		if (trimmed && !lores.includes(trimmed)) {
			lores.push(trimmed);
		}
	};
	if (entry.items && entry.items.length > 0) {
		for (const item of entry.items) {
			for (const lore of getTimelineItemLores(item, entry)) {
				pushLore(lore);
			}
		}
	} else {
		for (const lore of entry.lores || []) {
			pushLore(lore);
		}
	}
	return lores;
}

export function timelineNodeKey(node: Pick<TimelineEntry, 'time' | 'timePending' | 'nodeId' | 'type' | 'lores'>): string {
	if (node.timePending) {
		return JSON.stringify(['__wn_time_pending__', node.nodeId?.trim() || '']);
	}
	return JSON.stringify([node.time.trim()]);
}

export function filterTimelineEntries<T extends Pick<TimelineEntry, 'type' | 'lores' | 'items' | 'time' | 'timePending' | 'nodeId'>>(
	entries: readonly T[],
	selectedTypes: readonly string[] | ReadonlySet<string> = [],
	selectedLores: readonly string[] | ReadonlySet<string> = []
): T[] {
	const typeSet = selectedTypes instanceof Set
		? selectedTypes
		: new Set(selectedTypes);
	const loreSet = selectedLores instanceof Set
		? selectedLores
		: new Set(selectedLores);

	const hasTypeFilter = typeSet.size > 0;
	const hasLoreFilter = loreSet.size > 0;

	if (!hasTypeFilter && !hasLoreFilter) {
		return [...entries];
	}

	const keepIndices = new Set<number>();

	entries.forEach((entry, entryIndex) => {
		let matched = false;
		if (entry.items && entry.items.length > 0) {
			for (const item of entry.items) {
				if (hasTypeFilter) {
					const itemType = getTimelineItemType(item, entry);
					if (!itemType || !typeSet.has(itemType)) continue;
				}
				if (hasLoreFilter) {
					const itemLores = getTimelineItemLores(item, entry);
					if (!itemLores.some(lore => loreSet.has(lore))) continue;
				}
				matched = true;
				const endRef = item.endNode?.trim();
				if (endRef) {
					const endIdx = resolveTimelineNodeRefIndex(entries, endRef);
					if (endIdx !== -1) {
						const lo = Math.min(entryIndex, endIdx);
						const hi = Math.max(entryIndex, endIdx);
						for (let idx = lo; idx <= hi; idx++) {
							keepIndices.add(idx);
						}
					}
				}
			}
		} else {
			let entryOk = true;
			if (hasTypeFilter) {
				const entryTypes = getTimelineEntryTypes(entry);
				if (!entryTypes.some(type => typeSet.has(type))) {
					entryOk = false;
				}
			}
			if (entryOk && hasLoreFilter) {
				const entryLores = getTimelineEntryLores(entry);
				if (!entryLores.some(lore => loreSet.has(lore))) {
					entryOk = false;
				}
			}
			matched = entryOk;
		}
		if (matched) {
			keepIndices.add(entryIndex);
		}
	});

	return entries.filter((_, idx) => keepIndices.has(idx));
}

export function parseLoreComment(raw: string): string[] {
	const trimmed = raw.trim();
	if (!trimmed) return [];
	if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (Array.isArray(parsed)) {
				return parsed.map(x => String(x).trim()).filter(Boolean);
			}
		} catch {
			// Fallback to delimiter splitting
		}
	}
	return trimmed.split(/[,，;；]/).map(s => s.trim()).filter(Boolean);
}

export function formatLoreComment(lores: string[]): string {
	const clean = lores.map(l => l.trim()).filter(Boolean);
	if (clean.length === 0) return '';
	const needsJson = clean.some(l => l.includes(',') || l.includes('，') || l.includes(';') || l.includes('；'));
	const serialized = needsJson ? JSON.stringify(clean) : clean.join(', ');
	return `<!-- wn-lore: ${serialized} -->`;
}

export function parseTimelineChapterList(raw?: string | null): string[] {
	if (!raw || typeof raw !== 'string') return [];
	const trimmed = raw.trim();
	if (!trimmed) return [];
	if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) {
				return parsed.map(x => x.trim()).filter(Boolean);
			}
		} catch {
			// Fallback to delimiter splitting
		}
	}
	return trimmed.split(/[,，]/).map(s => s.trim()).filter(Boolean);
}

export function serializeTimelineChapterList(chapters: string[]): string {
	const clean = chapters.map(chapter => chapter.trim()).filter(Boolean);
	if (clean.length === 0) return '';
	const needsJson = clean.some(c =>
		c.includes(',') ||
		c.includes('，') ||
		(c.startsWith('[') && c.endsWith(']'))
	);
	return needsJson ? JSON.stringify(clean) : clean.join(', ');
}

export function aggregateTimelineChapterLists(chapterLists: Array<string | undefined | null>): string {
	const chapters: string[] = [];
	for (const list of chapterLists) {
		if (!list) continue;
		chapters.push(...parseTimelineChapterList(list));
	}
	return serializeTimelineChapterList(chapters);
}

export function deepCloneItem(item: TimelineItem): TimelineItem {
	return {
		description: item.description,
		chapter: item.chapter,
		origin: item.origin,
		important: item.important,
		type: item.type,
		lores: item.lores ? [...item.lores] : undefined,
		endNode: item.endNode
	};
}

export function deepClonePendingEvent(event: PendingTimelineEvent): PendingTimelineEvent {
	return {
		id: event.id,
		description: event.description,
		chapter: event.chapter,
		origin: event.origin,
		important: event.important,
		type: event.type,
		lores: event.lores ? [...event.lores] : undefined,
		endNode: event.endNode
	};
}

export function deepCloneSpan(span: TimelineSpan): TimelineSpan {
	return {
		id: span.id,
		title: span.title,
		description: span.description,
		startNode: span.startNode,
		endNode: span.endNode,
		type: span.type,
		important: span.important
	};
}

export function deepCloneEntry(entry: TimelineEntry): TimelineEntry {
	return {
		time: entry.time,
		timePending: entry.timePending ? true : undefined,
		nodeId: entry.nodeId,
		type: entry.type,
		description: entry.description,
		chapter: entry.chapter,
		rawBlock: entry.rawBlock,
		origin: entry.origin,
		important: entry.important,
		lores: entry.lores ? [...entry.lores] : undefined,
		items: entry.items ? entry.items.map(deepCloneItem) : undefined
	};
}

export function deepFreezeEntry<T extends TimelineEntry | TimelineItem | PendingTimelineEvent | TimelineSpan>(obj: T): Readonly<T> {
	if (!obj || typeof obj !== 'object') return obj;
	Object.freeze(obj);
	if ('items' in obj && Array.isArray(obj.items)) {
		obj.items?.forEach(it => {
			if (it && typeof it === 'object') {
				if (Array.isArray(it.lores)) Object.freeze(it.lores);
				Object.freeze(it);
			}
		});
		Object.freeze(obj.items);
	}
	if ('lores' in obj && Array.isArray(obj.lores)) {
		Object.freeze(obj.lores);
	}
	return obj;
}

export function isTimelineItemNonEmpty(item: Pick<TimelineItem, 'description' | 'chapter' | 'origin' | 'important' | 'endNode'>): boolean {
	return Boolean(item.description?.trim() || item.chapter?.trim() || item.origin?.trim() || item.important || item.endNode?.trim());
}

export function normalizeTimelineEntryForSnapshot(entry: TimelineEntry): TimelineEntry {
	const lores = entry.lores && entry.lores.length > 0
		? [...new Set(entry.lores.map(l => l.trim()).filter(Boolean))].sort()
		: undefined;

	let items: TimelineItem[];
	if (entry.items !== undefined) {
		items = entry.items
			.map(it => {
				const itemLores = getTimelineItemLores(it, entry).sort();
				return {
					description: (it.description || '').trim(),
					chapter: serializeTimelineChapterList(parseTimelineChapterList(it.chapter)),
					origin: it.origin?.trim() || undefined,
					important: !!it.important,
					type: getTimelineItemType(it, entry) || undefined,
					lores: itemLores.length > 0 ? itemLores : undefined,
					endNode: it.endNode?.trim() || undefined
				};
			})
			.filter(isTimelineItemNonEmpty);
	} else if (isTimelineItemNonEmpty(entry)) {
		items = [{
			description: (entry.description || '').trim(),
			chapter: serializeTimelineChapterList(parseTimelineChapterList(entry.chapter)),
			origin: entry.origin?.trim() || undefined,
			important: !!entry.important,
			type: (entry.type || '').trim() || undefined,
			lores
		}];
	} else {
		items = [];
	}

	const isTimePending = Boolean(entry.timePending);
	return {
		time: isTimePending ? '' : (entry.time || '').trim(),
		timePending: isTimePending ? true : undefined,
		nodeId: entry.nodeId?.trim() || undefined,
		type: (entry.type || '').trim() || undefined,
		description: (entry.description || '').trim(),
		chapter: serializeTimelineChapterList(parseTimelineChapterList(entry.chapter)),
		rawBlock: '',
		origin: entry.origin?.trim() || undefined,
		important: !!entry.important,
		lores,
		items
	};
}

export function matchesPendingTimelineEvent(candidate: PendingTimelineEvent, expected: PendingTimelineEvent): boolean {
	const candLores = [...new Set((candidate.lores || []).map(l => l.trim()).filter(Boolean))].sort();
	const expLores = [...new Set((expected.lores || []).map(l => l.trim()).filter(Boolean))].sort();
	return candidate.id === expected.id &&
		(candidate.description || '').trim() === (expected.description || '').trim() &&
		serializeTimelineChapterList(parseTimelineChapterList(candidate.chapter)) === serializeTimelineChapterList(parseTimelineChapterList(expected.chapter)) &&
		(candidate.origin?.trim() || undefined) === (expected.origin?.trim() || undefined) &&
		Boolean(candidate.important) === Boolean(expected.important) &&
		(candidate.type?.trim() || undefined) === (expected.type?.trim() || undefined) &&
		(candidate.endNode?.trim() || undefined) === (expected.endNode?.trim() || undefined) &&
		JSON.stringify(candLores) === JSON.stringify(expLores);
}

export function matchesTimelineSpan(candidate: TimelineSpan, expected: TimelineSpan): boolean {
	return candidate.id === expected.id &&
		(candidate.title || '').trim() === (expected.title || '').trim() &&
		(candidate.description?.trim() || undefined) === (expected.description?.trim() || undefined) &&
		(candidate.startNode || '').trim() === (expected.startNode || '').trim() &&
		(candidate.endNode || '').trim() === (expected.endNode || '').trim() &&
		Boolean(candidate.important) === Boolean(expected.important) &&
		(candidate.type?.trim() || undefined) === (expected.type?.trim() || undefined);
}

export function resolveTimelineSpanIndex(
	spans: TimelineSpan[],
	spanId: string,
	expectedSpan?: TimelineSpan
): number {
	const idx = spans.findIndex(sp => sp.id === spanId);
	if (idx === -1) return -1;
	if (expectedSpan && !matchesTimelineSpan(spans[idx], expectedSpan)) {
		return -1;
	}
	return idx;
}

export function filterTimelineSpans<T extends Pick<TimelineSpan, 'type'>>(
	spans: readonly T[],
	selectedTypes: readonly string[] | ReadonlySet<string> = []
): T[] {
	const typeSet = selectedTypes instanceof Set ? selectedTypes : new Set(selectedTypes);
	if (typeSet.size === 0) {
		return [...spans];
	}
	return spans.filter(span => {
		const spanType = span.type?.trim() || '';
		if (spanType && !typeSet.has(spanType)) {
			return false;
		}
		return true;
	});
}

export function resolvePendingTimelineIndex(
	pendingEvents: PendingTimelineEvent[],
	pendingId: string,
	expectedEvent?: PendingTimelineEvent
): number {
	const idx = pendingEvents.findIndex(ev => ev.id === pendingId);
	if (idx === -1) return -1;
	if (expectedEvent && !matchesPendingTimelineEvent(pendingEvents[idx], expectedEvent)) {
		return -1;
	}
	return idx;
}

export function entryIdentityIgnoringImportance(entry: TimelineEntry): string {
	const normalized = normalizeTimelineEntryForSnapshot(entry);
	const rawItems: TimelineItem[] = entry.items !== undefined
		? entry.items
		: (isTimelineItemNonEmpty(entry)
			? [{ description: entry.description, chapter: entry.chapter, origin: entry.origin, important: entry.important }]
			: []);
	const items = rawItems.map(it => ({
		description: (it.description || '').trim(),
		chapter: serializeTimelineChapterList(parseTimelineChapterList(it.chapter)),
		origin: it.origin?.trim() || '',
		type: getTimelineItemType(it, entry),
		lores: getTimelineItemLores(it, entry).sort(),
		endNode: it.endNode?.trim() || ''
	}));
	const stableNodeId = normalized.nodeId?.startsWith('nd_auto_')
		? ''
		: (normalized.nodeId ?? '');
	return JSON.stringify([
		normalized.time,
		Boolean(normalized.timePending),
		stableNodeId,
		normalized.type ?? '',
		normalized.lores ?? [],
		items
	]);
}
