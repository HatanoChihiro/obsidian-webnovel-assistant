import type { TFile } from 'obsidian';
import type { ParsedForeshadowingEntry, ForeshadowingExpectedRecovery } from '../types/foreshadowing';
import { ForeshadowingStatus } from '../types/foreshadowing';
import { parseTimelineChapterList, resolveTimelineNodeRefIndex, type TimelineEntry, type ChapterTimelineNode } from './timeline/TimelineModel';
import { ForeshadowingParser } from '../utils/ForeshadowingParser';
import { ChapterSorter } from './ChapterSorter';

export const DEFAULT_CHAPTER_REMINDER_LEAD = 3;
export const DEFAULT_TIMELINE_REMINDER_LEAD = 1;

export type ForeshadowingReminderUrgency = 'upcoming' | 'current' | 'overdue';

export interface ForeshadowingReminderMatch {
	entry: ParsedForeshadowingEntry;
	urgency: ForeshadowingReminderUrgency;
	/** 预计回收位置的用户可读标签（如 "第50章"、"第45~55章"、"宗门大比"） */
	targetLabel: string;
	/** 距离预计位置的差值：负数表示超期，0 表示正好命中，正数表示提前量 */
	delta: number;
}

export interface ForeshadowingReminderOptions {
	chapterLead?: number;
	timelineLead?: number;
}

const ACTIVE_REMINDER_STATUSES = new Set<ForeshadowingStatus>([
	ForeshadowingStatus.Planned,
	ForeshadowingStatus.Pending,
	ForeshadowingStatus.PartiallyRecovered
]);

interface TimelineNodeLookup {
	idToIndex: Map<string, number>;
	timeToIndex: Map<string, number>;
}

function buildTimelineNodeLookup(timelineEntries: readonly TimelineEntry[]): TimelineNodeLookup {
	const idToIndex = new Map<string, number>();
	const timeToIndex = new Map<string, number>();
	for (let i = 0; i < timelineEntries.length; i++) {
		const entry = timelineEntries[i];
		const id = entry.nodeId?.trim();
		if (id && !idToIndex.has(id)) {
			idToIndex.set(id, i);
		}
		if (!entry.timePending) {
			const tm = entry.time?.trim();
			if (tm && !timeToIndex.has(tm)) {
				timeToIndex.set(tm, i);
			}
		}
	}
	return { idToIndex, timeToIndex };
}

function resolveExpectedTimelineIndex(
	lookup: TimelineNodeLookup,
	nodeId?: string,
	nodeName?: string
): number {
	const trimmedId = nodeId?.trim();
	if (trimmedId) {
		const idx = lookup.idToIndex.get(trimmedId);
		if (idx !== undefined) return idx;
	}
	const trimmedName = nodeName?.trim();
	if (trimmedName) {
		const idx = lookup.timeToIndex.get(trimmedName);
		if (idx !== undefined) return idx;
	}
	return -1;
}

function resolveExpectedLabel(
	expected: ForeshadowingExpectedRecovery,
	timelineEntries: readonly TimelineEntry[],
	lookup: TimelineNodeLookup
): string {
	if (expected.kind === 'timeline-node') {
		const idx = resolveExpectedTimelineIndex(lookup, expected.startNodeId, expected.startNode);
		if (idx !== -1 && timelineEntries[idx]?.time?.trim()) {
			return timelineEntries[idx].time.trim();
		}
		return ForeshadowingParser.formatExpectedRecoveryText(expected);
	}
	if (expected.kind === 'timeline-range') {
		const startIdx = resolveExpectedTimelineIndex(lookup, expected.startNodeId, expected.startNode);
		const endIdx = resolveExpectedTimelineIndex(lookup, expected.endNodeId, expected.endNode);
		const startName = (startIdx !== -1 ? timelineEntries[startIdx]?.time?.trim() : '') || expected.startNode?.trim() || '';
		const endName = (endIdx !== -1 ? timelineEntries[endIdx]?.time?.trim() : '') || expected.endNode?.trim() || '';
		if (startName && endName) return `${startName} ~ ${endName}`;
		return startName || endName;
	}
	return ForeshadowingParser.formatExpectedRecoveryText(expected);
}

/**
 * 提取当前章节用于预计回收比对的章号：
 * 优先从章节名中提取数字（含中文数字、自定义规则）；若无数字则回退为在全书排序章节中的 1-based 序号。
 */
export function resolveCurrentChapterNumber(
	file: TFile,
	allChapters: readonly TFile[]
): number | null {
	const extracted = ChapterSorter.extractChapterNumber(file.basename);
	if (extracted && Number.isFinite(extracted.number) && extracted.number > 0) {
		return extracted.number;
	}
	const idx = allChapters.findIndex(ch => ch.path === file.path);
	return idx >= 0 ? idx + 1 : null;
}

/**
 * 推导当前章节在时间线中的节点序位列表。
 * 若当前章节尚未绑定时间节点，则向前查找最近一个已绑定时间节点的章节作为参考位置。
 */
export function resolveCurrentChapterTimelineIndices(
	file: TFile,
	folderPath: string,
	allChapters: readonly TFile[],
	timelineEntries: readonly TimelineEntry[],
	directChapterNodes: readonly ChapterTimelineNode[],
	getNodesForChapter?: (
		chapterFile: TFile,
		entries: TimelineEntry[],
		bookFolder: string,
		timelineFile?: TFile | null
	) => ChapterTimelineNode[],
	timelineFile?: TFile | null,
	chapterReferenceIndex?: { resolve(link: string): TFile | null }
): number[] {
	if (timelineEntries.length === 0) return [];

	const collectIndices = (nodes: readonly ChapterTimelineNode[]): number[] => {
		const indices: number[] = [];
		for (const node of nodes) {
			const idx = resolveTimelineNodeRefIndex(timelineEntries, node.nodeId || node.time);
			if (idx !== -1 && !indices.includes(idx)) {
				indices.push(idx);
			}
		}
		return indices;
	};

	const directIndices = collectIndices(directChapterNodes);
	if (directIndices.length > 0) {
		return directIndices;
	}

	const currentIdx = allChapters.findIndex(ch => ch.path === file.path);
	if (currentIdx <= 0) return [];

	// Fast O(C + T) path when a pre-built ChapterReferenceIndex is provided
	if (chapterReferenceIndex) {
		const chapterMaxNodeIdx = new Map<string, number>();
		const recordLinks = (rawChapter: string | undefined, nodeIdx: number) => {
			if (!rawChapter) return;
			for (const link of parseTimelineChapterList(rawChapter)) {
				const resolved = chapterReferenceIndex.resolve(link);
				if (resolved) {
					const prev = chapterMaxNodeIdx.get(resolved.path);
					if (prev === undefined || nodeIdx > prev) {
						chapterMaxNodeIdx.set(resolved.path, nodeIdx);
					}
				}
			}
		};

		for (let nodeIdx = 0; nodeIdx < timelineEntries.length; nodeIdx++) {
			const entry = timelineEntries[nodeIdx];
			const nodeTime = entry.time?.trim() || '';
			if (!entry.timePending && !nodeTime) continue;
			if (entry.items && entry.items.length > 0) {
				for (const item of entry.items) {
					recordLinks(item.chapter, nodeIdx);
				}
			} else if (entry.chapter) {
				recordLinks(entry.chapter, nodeIdx);
			}
		}

		for (let i = currentIdx - 1; i >= 0; i--) {
			const maxIdx = chapterMaxNodeIdx.get(allChapters[i].path);
			if (maxIdx !== undefined) {
				return [maxIdx];
			}
		}
		return [];
	}

	if (!getNodesForChapter) return [];

	// 向前查找最近一个绑定了时间节点的章节
	const mutableEntries = [...timelineEntries];
	for (let i = currentIdx - 1; i >= 0; i--) {
		const prevChapter = allChapters[i];
		const prevNodes = getNodesForChapter(prevChapter, mutableEntries, folderPath, timelineFile);
		const prevIndices = collectIndices(prevNodes);
		if (prevIndices.length > 0) {
			return [Math.max(...prevIndices)];
		}
	}

	return [];
}

/**
 * 计算当前章节命中的伏笔预计回收提醒（含临近预警、当前命中与已超期）。
 */
export function matchExpectedRecoveryReminders(params: {
	entries: readonly ParsedForeshadowingEntry[];
	currentChapterNumber: number | null;
	timelineEntries: readonly TimelineEntry[];
	currentTimelineNodeIndices: readonly number[];
	options?: ForeshadowingReminderOptions;
}): ForeshadowingReminderMatch[] {
	const {
		entries,
		currentChapterNumber,
		timelineEntries,
		currentTimelineNodeIndices,
		options
	} = params;

	const chapterLead = Math.max(0, options?.chapterLead ?? DEFAULT_CHAPTER_REMINDER_LEAD);
	const timelineLead = Math.max(0, options?.timelineLead ?? DEFAULT_TIMELINE_REMINDER_LEAD);
	const currentTimelineIdx = currentTimelineNodeIndices.length > 0
		? Math.max(...currentTimelineNodeIndices)
		: -1;

	const nodeLookup = buildTimelineNodeLookup(timelineEntries);
	const matches: ForeshadowingReminderMatch[] = [];

	for (const entry of entries) {
		if (!ACTIVE_REMINDER_STATUSES.has(entry.status)) continue;
		const expected = entry.expectedRecovery;
		if (!expected) continue;

		let urgency: ForeshadowingReminderUrgency | null = null;
		let delta = 0;

		if (expected.kind === 'chapter' && expected.startChapter !== undefined) {
			if (currentChapterNumber === null) continue;
			const target = expected.startChapter;
			if (currentChapterNumber > target) {
				urgency = 'overdue';
				delta = target - currentChapterNumber;
			} else if (currentChapterNumber === target) {
				urgency = 'current';
				delta = 0;
			} else if (currentChapterNumber >= target - chapterLead) {
				urgency = 'upcoming';
				delta = target - currentChapterNumber;
			}
		} else if (
			expected.kind === 'chapter-range'
			&& expected.startChapter !== undefined
			&& expected.endChapter !== undefined
		) {
			if (currentChapterNumber === null) continue;
			const start = Math.min(expected.startChapter, expected.endChapter);
			const end = Math.max(expected.startChapter, expected.endChapter);
			if (currentChapterNumber > end) {
				urgency = 'overdue';
				delta = end - currentChapterNumber;
			} else if (currentChapterNumber >= start && currentChapterNumber <= end) {
				urgency = 'current';
				delta = 0;
			} else if (currentChapterNumber >= start - chapterLead) {
				urgency = 'upcoming';
				delta = start - currentChapterNumber;
			}
		} else if (expected.kind === 'timeline-node') {
			if (currentTimelineIdx === -1) continue;
			const targetIdx = resolveExpectedTimelineIndex(nodeLookup, expected.startNodeId, expected.startNode);
			if (targetIdx === -1) continue;
			if (currentTimelineIdx > targetIdx) {
				urgency = 'overdue';
				delta = targetIdx - currentTimelineIdx;
			} else if (currentTimelineIdx === targetIdx) {
				urgency = 'current';
				delta = 0;
			} else if (currentTimelineIdx >= targetIdx - timelineLead) {
				urgency = 'upcoming';
				delta = targetIdx - currentTimelineIdx;
			}
		} else if (expected.kind === 'timeline-range') {
			if (currentTimelineIdx === -1) continue;
			const startIdx = resolveExpectedTimelineIndex(nodeLookup, expected.startNodeId, expected.startNode);
			const endIdx = resolveExpectedTimelineIndex(nodeLookup, expected.endNodeId, expected.endNode);
			if (startIdx === -1 && endIdx === -1) continue;
			const lo = startIdx !== -1 && endIdx !== -1 ? Math.min(startIdx, endIdx) : (startIdx !== -1 ? startIdx : endIdx);
			const hi = startIdx !== -1 && endIdx !== -1 ? Math.max(startIdx, endIdx) : lo;
			if (currentTimelineIdx > hi) {
				urgency = 'overdue';
				delta = hi - currentTimelineIdx;
			} else if (currentTimelineIdx >= lo && currentTimelineIdx <= hi) {
				urgency = 'current';
				delta = 0;
			} else if (currentTimelineIdx >= lo - timelineLead) {
				urgency = 'upcoming';
				delta = lo - currentTimelineIdx;
			}
		}

		if (urgency) {
			matches.push({
				entry,
				urgency,
				targetLabel: resolveExpectedLabel(expected, timelineEntries, nodeLookup),
				delta
			});
		}
	}

	const urgencyRank: Record<ForeshadowingReminderUrgency, number> = {
		overdue: 0,
		current: 1,
		upcoming: 2
	};

	matches.sort((a, b) => {
		const rankDiff = urgencyRank[a.urgency] - urgencyRank[b.urgency];
		if (rankDiff !== 0) return rankDiff;
		const impDiff = Number(Boolean(b.entry.important)) - Number(Boolean(a.entry.important));
		if (impDiff !== 0) return impDiff;
		return a.delta - b.delta; // 超期越久 / 即将到来越近越靠前
	});

	return matches;
}
