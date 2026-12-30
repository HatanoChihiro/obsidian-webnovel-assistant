import { setTooltip, type Component } from 'obsidian';
import {
	getTimelineNodeDisplayTime,
	resolveTimelineNodeRefIndex,
	type TimelineEntry,
	type TimelineItem,
	type TimelineSpan
} from '../../../services/TimelineManager';
import {
	packIntervalTracks,
	resolveSpanVisibleRange,
	resolveVisibleRangeFromIndices
} from './TimelineSpanLayout';

export interface WaterfallSpanningItem {
	entry: TimelineEntry;
	entryIndex: number;
	item: TimelineItem;
	itemIndex: number;
	type: string;
}

export interface WaterfallSpanGutterParams {
	mainCol: HTMLElement;
	ownerComponent?: Component;
	allEntries: readonly TimelineEntry[];
	displayPositionByEntryIndex: ReadonlyMap<number, number>;
	nodeElByDisplayPos: ReadonlyMap<number, HTMLElement>;
	spans: readonly TimelineSpan[];
	spanningItems: readonly WaterfallSpanningItem[];
	getTypeColor: (type: string) => string;
	onEditSpan?: (span: TimelineSpan) => void;
	onEditItemEndNode?: (entry: TimelineEntry, entryIndex: number, itemIndex: number) => void;
}

type GutterTrackEntry =
	| {
		kind: 'major';
		span: TimelineSpan;
		clippedStart: boolean;
		clippedEnd: boolean;
	}
	| {
		kind: 'item';
		ref: WaterfallSpanningItem;
		clippedStart: boolean;
		clippedEnd: boolean;
	};

const TRACK_STEP_PX = 24;
const GUTTER_BASE_PAD_PX = 8;
const CAP_CENTER_OFFSET_PX = 4;

export function renderWaterfallSpanGutter(params: WaterfallSpanGutterParams): () => void {
	const {
		mainCol,
		ownerComponent,
		allEntries,
		displayPositionByEntryIndex,
		nodeElByDisplayPos,
		spans,
		spanningItems,
		getTypeColor,
		onEditSpan,
		onEditItemEndNode
	} = params;

	const intervals: Array<{ start: number; end: number; data: GutterTrackEntry }> = [];

	for (const span of spans) {
		const range = resolveSpanVisibleRange(span.startNode, span.endNode, allEntries, displayPositionByEntryIndex);
		if (!range) continue;
		intervals.push({
			start: range.startPos,
			end: range.endPos,
			data: {
				kind: 'major',
				span,
				clippedStart: range.clippedStart,
				clippedEnd: range.clippedEnd
			}
		});
	}

	for (const ref of spanningItems) {
		const endRef = ref.item.endNode?.trim();
		if (!endRef) continue;
		const endOrigIdx = resolveTimelineNodeRefIndex(allEntries, endRef);
		if (endOrigIdx < 0) continue;
		const range = resolveVisibleRangeFromIndices(ref.entryIndex, endOrigIdx, displayPositionByEntryIndex);
		if (!range || range.endPos <= range.startPos) continue;
		intervals.push({
			start: range.startPos,
			end: range.endPos,
			data: {
				kind: 'item',
				ref,
				clippedStart: range.clippedStart,
				clippedEnd: range.clippedEnd
			}
		});
	}

	const packed = packIntervalTracks(intervals);
	if (packed.items.length === 0) {
		return () => {};
	}

	const gutterWidth = packed.trackCount * TRACK_STEP_PX + GUTTER_BASE_PAD_PX;
	mainCol.addClass('has-span-gutter');
	mainCol.setCssProps({ '--wn-timeline-span-gutter-width': `${gutterWidth}px` });

	const gutterEl = mainCol.createDiv('wn-timeline-span-gutter');

	const resolveNodeLabel = (ref?: string): string => {
		const trimmed = ref?.trim();
		if (!trimmed) return '';
		const idx = resolveTimelineNodeRefIndex(allEntries, trimmed);
		if (idx !== -1) return getTimelineNodeDisplayTime(allEntries[idx]);
		return trimmed;
	};

	const railRefs: Array<{
		el: HTMLElement;
		startPos: number;
		endPos: number;
		track: number;
	}> = [];

	const setNodesHighlighted = (startPos: number, endPos: number, active: boolean) => {
		for (let pos = startPos; pos <= endPos; pos++) {
			const nodeEl = nodeElByDisplayPos.get(pos);
			if (nodeEl) {
				nodeEl.toggleClass('is-span-highlighted', active);
			}
		}
	};

	for (const item of packed.items) {
		const entryData = item.data;
		const isMajor = entryData.kind === 'major';
		const railCls = [
			'wn-timeline-span-rail',
			isMajor ? 'is-major' : 'is-item-span',
			entryData.clippedStart ? 'is-clipped-start' : '',
			entryData.clippedEnd ? 'is-clipped-end' : ''
		].filter(Boolean).join(' ');

		const railEl = gutterEl.createDiv({ cls: railCls });
		const typeName = isMajor ? (entryData.span.type || '') : entryData.ref.type;
		const typeColor = getTypeColor(typeName);
		if (typeColor) {
			railEl.addClass('has-type-color');
			railEl.setCssProps({ '--wn-timeline-span-color': typeColor });
		}

		railEl.createSpan({ cls: 'wn-timeline-span-rail-cap is-start' });
		railEl.createSpan({ cls: 'wn-timeline-span-rail-line is-before-label' });

		if (isMajor) {
			const { span } = entryData;
			const labelEl = railEl.createSpan({ cls: 'wn-timeline-span-rail-label' });
			labelEl.createSpan({ cls: 'wn-timeline-span-rail-label-text', text: span.title });
			const startLabel = resolveNodeLabel(span.startNode);
			const endLabel = resolveNodeLabel(span.endNode);
			const rangeText = startLabel && endLabel && startLabel !== endLabel
				? `${startLabel} › ${endLabel}`
				: (startLabel || endLabel);
			const tooltipLines = [span.title];
			if (rangeText) tooltipLines.push(rangeText);
			if (span.description) tooltipLines.push(span.description);
			setTooltip(labelEl, tooltipLines.join('\n'), { classes: ['wn-tooltip-left'] });

			if (onEditSpan) {
				railEl.setAttribute('role', 'button');
				railEl.tabIndex = 0;
				railEl.onclick = (e) => {
					e.stopPropagation();
					onEditSpan(span);
				};
				railEl.onkeydown = (e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						e.stopPropagation();
						onEditSpan(span);
					}
				};
			}
		} else {
			const { ref } = entryData;
			const startLabel = getTimelineNodeDisplayTime(ref.entry);
			const endLabel = resolveNodeLabel(ref.item.endNode);
			const descPreview = (ref.item.description || '').split('\n')[0].trim();
			const labelText = descPreview || `${startLabel} › ${endLabel}`;
			const labelEl = railEl.createSpan({ cls: 'wn-timeline-span-rail-label' });
			labelEl.createSpan({ cls: 'wn-timeline-span-rail-label-text', text: labelText });
			const tooltipLines = [descPreview || startLabel, `${startLabel} › ${endLabel}`];
			setTooltip(labelEl, tooltipLines.join('\n'), { classes: ['wn-tooltip-left'] });

			if (onEditItemEndNode) {
				railEl.setAttribute('role', 'button');
				railEl.tabIndex = 0;
				railEl.onclick = (e) => {
					e.stopPropagation();
					onEditItemEndNode(ref.entry, ref.entryIndex, ref.itemIndex);
				};
				railEl.onkeydown = (e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						e.stopPropagation();
						onEditItemEndNode(ref.entry, ref.entryIndex, ref.itemIndex);
					}
				};
			}
		}

		railEl.createSpan({ cls: 'wn-timeline-span-rail-line is-after-label' });
		railEl.createSpan({ cls: 'wn-timeline-span-rail-cap is-end' });

		railEl.addEventListener('mouseenter', () => {
			railEl.addClass('is-hovered');
			setNodesHighlighted(item.start, item.end, true);
		});
		railEl.addEventListener('mouseleave', () => {
			railEl.removeClass('is-hovered');
			setNodesHighlighted(item.start, item.end, false);
		});

		railRefs.push({
			el: railEl,
			startPos: item.start,
			endPos: item.end,
			track: item.track
		});
	}

	const win = mainCol.ownerDocument?.defaultView ?? window;
	let rafId: number | null = null;
	let lastLayoutSignature = '';

	const dotByNodeEl = new WeakMap<HTMLElement, HTMLElement | null>();
	const getNodeDotCenterY = (nodeEl: HTMLElement, mainRect: DOMRect | undefined, mainClientTop: number, mainScrollTop: number): number | null => {
		let dotEl = dotByNodeEl.get(nodeEl);
		if (dotEl === undefined) {
			dotEl = nodeEl.querySelector<HTMLElement>('.wn-timeline-node-handle, .wn-timeline-dot');
			dotByNodeEl.set(nodeEl, dotEl);
		}
		if (!dotEl) return null;
		const dotRect = dotEl.getBoundingClientRect?.();
		if (mainRect && dotRect && dotRect.height > 0) {
			return (dotRect.top - mainRect.top - mainClientTop) + mainScrollTop + dotRect.height / 2;
		}
		return null;
	};

	const syncRailPositions = () => {
		if (!mainCol.isConnected) return;

		const mainRect = mainCol.getBoundingClientRect?.();
		const mainClientTop = mainCol.clientTop || 0;
		const mainScrollTop = mainCol.scrollTop || 0;

		const geometries: Array<{ el: HTMLElement; top: number; height: number; left: number }> = [];
		const parts: number[] = [];

		for (const ref of railRefs) {
			const startNodeEl = nodeElByDisplayPos.get(ref.startPos);
			const endNodeEl = nodeElByDisplayPos.get(ref.endPos);
			if (!startNodeEl || !endNodeEl) continue;

			const startDotCenterY = getNodeDotCenterY(startNodeEl, mainRect, mainClientTop, mainScrollTop);
			const top = startDotCenterY !== null
				? Math.round(startDotCenterY - CAP_CENTER_OFFSET_PX)
				: Math.round(startNodeEl.offsetTop + 4);
			const bottom = Math.round(endNodeEl.offsetTop + endNodeEl.offsetHeight - 4);
			const height = Math.max(24, bottom - top);
			const left = GUTTER_BASE_PAD_PX + ref.track * TRACK_STEP_PX;

			geometries.push({ el: ref.el, top, height, left });
			parts.push(top, height, left);
		}

		const signature = parts.join(',');
		if (signature === lastLayoutSignature) return;
		lastLayoutSignature = signature;

		for (const geo of geometries) {
			geo.el.setCssStyles({
				top: `${geo.top}px`,
				height: `${geo.height}px`,
				left: `${geo.left}px`
			});
		}
	};

	const scheduleSync = () => {
		if (rafId !== null) return;
		rafId = win.requestAnimationFrame(() => {
			rafId = null;
			syncRailPositions();
		});
	};

	scheduleSync();

	const ResizeObserverCtor = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
		?? (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined);
	const resizeObserver = ResizeObserverCtor
		? new ResizeObserverCtor(() => scheduleSync())
		: null;
	if (resizeObserver) {
		resizeObserver.observe(mainCol);
		const observedEndpoints = new Set<HTMLElement>();
		for (const ref of railRefs) {
			const startNodeEl = nodeElByDisplayPos.get(ref.startPos);
			if (startNodeEl && !observedEndpoints.has(startNodeEl)) {
				observedEndpoints.add(startNodeEl);
				resizeObserver.observe(startNodeEl);
			}
			const endNodeEl = nodeElByDisplayPos.get(ref.endPos);
			if (endNodeEl && !observedEndpoints.has(endNodeEl)) {
				observedEndpoints.add(endNodeEl);
				resizeObserver.observe(endNodeEl);
			}
		}
	}

	const cleanup = () => {
		if (rafId !== null) {
			win.cancelAnimationFrame(rafId);
			rafId = null;
		}
		if (resizeObserver) {
			resizeObserver.disconnect();
		}
	};

	ownerComponent?.register(cleanup);
	return cleanup;
}
