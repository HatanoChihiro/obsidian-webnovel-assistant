import {
	resolveTimelineNodeRefIndex,
	type TimelineEntry
} from '../../../services/TimelineManager';

export interface PackedInterval<T> {
	start: number;
	end: number;
	track: number;
	data: T;
}

export interface ResolvedVisibleRange {
	startPos: number;
	endPos: number;
	clippedStart: boolean;
	clippedEnd: boolean;
}

/**
 * 贪心区间装箱：将闭区间 [start, end] 分配到互不重叠的最小轨道索引（0, 1, 2...）。
 */
export function packIntervalTracks<T>(
	intervals: ReadonlyArray<{ start: number; end: number; data: T }>
): { items: PackedInterval<T>[]; trackCount: number } {
	if (intervals.length === 0) {
		return { items: [], trackCount: 0 };
	}

	const normalized = intervals
		.map((item, order) => ({
			start: Math.min(item.start, item.end),
			end: Math.max(item.start, item.end),
			data: item.data,
			order
		}))
		.sort((a, b) => {
			if (a.start !== b.start) return a.start - b.start;
			const lenDiff = (b.end - b.start) - (a.end - a.start);
			if (lenDiff !== 0) return lenDiff;
			return a.order - b.order;
		});

	const trackEnd: number[] = [];
	const packed: PackedInterval<T>[] = [];

	for (const item of normalized) {
		let assigned = -1;
		for (let t = 0; t < trackEnd.length; t++) {
			if (trackEnd[t] < item.start) {
				assigned = t;
				trackEnd[t] = item.end;
				break;
			}
		}
		if (assigned === -1) {
			assigned = trackEnd.length;
			trackEnd.push(item.end);
		}
		packed.push({
			start: item.start,
			end: item.end,
			track: assigned,
			data: item.data
		});
	}

	return { items: packed, trackCount: trackEnd.length };
}

/**
 * 将基于全量时间节点索引的起止端点映射到当前可见位置（轨迹图列索引或瀑布流节点序号）。
 * 支持倒序显示与筛选后部分端点隐藏时的自动裁剪。
 */
export function resolveVisibleRangeFromIndices(
	origStartIndex: number,
	origEndIndex: number,
	visiblePosByOrigIndex: ReadonlyMap<number, number>
): ResolvedVisibleRange | null {
	if (origStartIndex < 0 && origEndIndex < 0) return null;
	const loOrig = origStartIndex >= 0 && origEndIndex >= 0
		? Math.min(origStartIndex, origEndIndex)
		: Math.max(origStartIndex, origEndIndex);
	const hiOrig = origStartIndex >= 0 && origEndIndex >= 0
		? Math.max(origStartIndex, origEndIndex)
		: loOrig;

	let minPos = Number.POSITIVE_INFINITY;
	let maxPos = Number.NEGATIVE_INFINITY;
	let hasLo = false;
	let hasHi = false;

	for (const [origIdx, pos] of visiblePosByOrigIndex.entries()) {
		if (origIdx >= loOrig && origIdx <= hiOrig) {
			if (pos < minPos) minPos = pos;
			if (pos > maxPos) maxPos = pos;
			if (origIdx === loOrig) hasLo = true;
			if (origIdx === hiOrig) hasHi = true;
		}
	}

	if (!Number.isFinite(minPos) || !Number.isFinite(maxPos)) {
		return null;
	}

	let isReversed = false;
	let firstOrig: number | undefined;
	let firstPos: number | undefined;
	for (const [origIdx, pos] of visiblePosByOrigIndex.entries()) {
		if (firstOrig === undefined) {
			firstOrig = origIdx;
			firstPos = pos;
		} else if (origIdx !== firstOrig && firstPos !== undefined) {
			isReversed = (origIdx > firstOrig) ? (pos < firstPos) : (pos > firstPos);
			break;
		}
	}

	return {
		startPos: minPos,
		endPos: maxPos,
		clippedStart: isReversed ? !hasHi : !hasLo,
		clippedEnd: isReversed ? !hasLo : !hasHi
	};
}

export function resolveSpanVisibleRange(
	startRef: string,
	endRef: string,
	allEntries: readonly TimelineEntry[],
	visiblePosByOrigIndex: ReadonlyMap<number, number>
): ResolvedVisibleRange | null {
	const startIdx = resolveTimelineNodeRefIndex(allEntries, startRef);
	const endIdx = resolveTimelineNodeRefIndex(allEntries, endRef || startRef);
	if (startIdx === -1 && endIdx === -1) return null;
	return resolveVisibleRangeFromIndices(startIdx, endIdx, visiblePosByOrigIndex);
}
