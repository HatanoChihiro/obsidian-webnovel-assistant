import type { App, TFile } from 'obsidian';
import type { WebNovelAssistantPlugin } from '../../types/plugin';
import { ChapterSorter } from '../ChapterSorter';
import { parseTimelineChapterList, type TimelineEntry } from '../timeline/TimelineModel';
import type { LoreEntry, LoreSnapshot } from '../CharacterManager';
import {
	formatScopeDisplayLabel,
	isBoundScope,
	resolveDefaultShowOnTimeline,
	type LoreEvolutionAttributeChange,
	type LoreEvolutionStage,
	type LoreRelationItem,
	type LoreScopeBinding
} from './LoreEvolutionModel';

export interface OrderedChapterInfo {
	path: string;
	basename: string;
	volumeName: string;
	index: number;
}

export interface IndexedTimelineNode {
	index: number;
	time: string;
	nodeId?: string;
	chapterIndices: number[];
	/** Per-event-item resolved chapter indices (parallel to `TimelineEntry.items`) */
	itemChapterIndices?: number[][];
	/** Estimated chapter order index for nodes without explicit chapter links */
	estimatedChapterIndex: number;
}

export interface LoreProgressContext {
	orderedChapters: OrderedChapterInfo[];
	chapterIndexByPath: Map<string, number>;
	chapterIndexByName: Map<string, number>;
	volumeBounds: Map<string, { start: number; end: number }>;
	timelineNodes: IndexedTimelineNode[];
	timelineNodeById: Map<string, IndexedTimelineNode>;
	timelineNodeByName: Map<string, IndexedTimelineNode>;
	referenceIndex?: ReturnType<typeof ChapterSorter.createReferenceIndex>;
}

export interface ResolvedScopeInterval {
	startIdx: number;
	endIdx: number;
	isRange: boolean;
	bound: boolean;
}

export interface EffectiveAttributeProvenance {
	key: string;
	stageTitle: string;
	changedAtCurrentChapter: boolean;
	removed: boolean;
}

export interface EffectiveLoreRelation extends LoreRelationItem {
	changedAtCurrentChapter?: boolean;
}

export interface LoreAttributeTimelineEntry {
	key: string;
	value: string;
	removed?: boolean;
	scopeLabel?: string;
	freeTitle?: string;
	isBase?: boolean;
}

export interface LoreRelationTimelineEntry {
	label: string;
	target: string;
	scopeLabel?: string;
	removed?: boolean;
	removedAtLabel?: string;
}

export interface EffectiveLoreState {
	effectiveBody: string;
	effectiveRelations: EffectiveLoreRelation[];
	attributeProvenance: Map<string, EffectiveAttributeProvenance>;
	/** Per-attribute evolution history (keyed by lowercase attribute name); only present for attributes with evolution history */
	attributeTimelines: Map<string, LoreAttributeTimelineEntry[]>;
	/** Per-target relation evolution history (keyed by lowercase target name); only present for targets with evolution history */
	relationTimelines: Map<string, LoreRelationTimelineEntry[]>;
	/** Targets whose relations have all ended in the current effective state */
	endedRelationTargets: Array<{ target: string; rawTarget?: string; lastLabel: string }>;
	activeStages: LoreEvolutionStage[];
	hasEvolutionData: boolean;
	hasDifferencesFromLatest: boolean;
}

export interface TimelineEvolutionCardChange {
	kind: 'attr_set' | 'attr_remove' | 'rel_add' | 'rel_remove' | 'exit';
	summary: string;
	label?: string;
	target?: string;
	fromValue?: string;
	toValue?: string;
	bidirectional?: boolean;
}

export interface TimelineEvolutionCard {
	loreEntry: LoreEntry;
	loreName: string;
	loreType: string;
	/** Associated lore names; for bidirectional relation cards contains both [loreA, loreB] */
	associatedLoreNames?: string[];
	/** True when this card represents a merged bidirectional relation change */
	isBidirectional?: boolean;
	/** Optional peer lore entry and source indices for syncing importance/navigation on bidirectional cards */
	secondaryLoreEntry?: LoreEntry;
	secondarySourceIndices?: number[];
	startNodeIndex: number;
	/** Optional event item index within `startNodeIndex`; when set, render directly above that event card */
	beforeItemIndex?: number;
	endNodeLabel?: string;
	endNodeId?: string;
	targetTab: 'base' | 'relations' | 'evolution';
	stageTitle?: string;
	important?: boolean;
	/** Indices into `snapshot.evolutions` or `snapshot.relations` that contributed to this card */
	sourceIndices: number[];
	changes: TimelineEvolutionCardChange[];
}

export interface LoreChapterEventMarker {
	isExit: boolean;
	changes: string[];
}

export interface LoreChapterMarkerSummary {
	exited: boolean;
	/** Non-chapter exit scope label (e.g. volume or timeline node) for display in detail header */
	exitScopeLabel?: string;
	/** Map keyed by normalized chapter basename (lowercase, without .md) */
	byChapterName: Map<string, LoreChapterEventMarker>;
}

function normalizeLookupName(name: string): string {
	return name.trim().replace(/\.md$/i, '').toLowerCase();
}

function extractVolumeName(chapterPath: string, bookPath: string): string {
	const normBook = bookPath && bookPath !== '/' ? bookPath.replace(/^\/+|\/+$/g, '') : '';
	const normPath = chapterPath.replace(/^\/+/, '');
	const rel = normBook && normPath.startsWith(`${normBook}/`)
		? normPath.slice(normBook.length + 1)
		: normPath;
	const parts = rel.split('/');
	if (parts.length <= 1) return '';
	return parts[0].trim();
}

export interface LoreProgressPluginLike {
	settings?: Partial<WebNovelAssistantPlugin['settings']>;
	cacheManager?: Partial<WebNovelAssistantPlugin['cacheManager']>;
	getVaultMarkdownFiles?: () => TFile[];
	getTrackedMarkdownFiles?: (includeLore?: boolean) => TFile[];
	isFileInStrictChapterException?: (file: TFile) => boolean;
	isPluginGeneratedFile?: (basename: string) => boolean;
	homepageManager?: { getHomepageFilePath(): string } | null;
}

function collectOrderedChapters(app: App, plugin: LoreProgressPluginLike, folder: string): TFile[] {
	return ChapterSorter.getAllChaptersOrFallback(app, plugin, folder);
}

/**
 * Builds a unified progress coordinate system mapping chapters, volumes, and timeline nodes
 * onto linear book chapter indices.
 */
export function buildLoreProgressContext(
	app: App,
	plugin: LoreProgressPluginLike,
	bookPath: string,
	timelineEntries: TimelineEntry[],
	timelineSourcePath: string = '',
	options?: {
		eligibleChapters?: TFile[];
		referenceIndex?: ReturnType<typeof ChapterSorter.createReferenceIndex>;
	}
): LoreProgressContext {
	const folder = bookPath === '/' ? '' : (bookPath || '').replace(/^\/+|\/+$/g, '');
	const eligibleChapters: TFile[] = options?.eligibleChapters && options.eligibleChapters.length > 0
		? [...options.eligibleChapters]
		: collectOrderedChapters(app, plugin, folder);
	const orderedChapters: OrderedChapterInfo[] = [];
	const chapterIndexByPath = new Map<string, number>();
	const chapterIndexByName = new Map<string, number>();
	const volumeBounds = new Map<string, { start: number; end: number }>();

	eligibleChapters.forEach((file, index) => {
		const volumeName = extractVolumeName(file.path, folder);
		orderedChapters.push({
			path: file.path,
			basename: file.basename,
			volumeName,
			index
		});
		chapterIndexByPath.set(file.path, index);
		const normName = normalizeLookupName(file.basename);
		if (!chapterIndexByName.has(normName)) {
			chapterIndexByName.set(normName, index);
		}
		if (volumeName) {
			const normVol = normalizeLookupName(volumeName);
			const existing = volumeBounds.get(normVol);
			if (!existing) {
				volumeBounds.set(normVol, { start: index, end: index });
			} else {
				existing.end = index;
			}
		}
	});

	const referenceIndex = options?.referenceIndex ?? ChapterSorter.createReferenceIndex(
		app,
		plugin as unknown as WebNovelAssistantPlugin,
		folder,
		{ eligibleChapters, sourcePath: timelineSourcePath }
	);

	const rawNodes: IndexedTimelineNode[] = timelineEntries.map((entry, index) => {
		const chapterIndices: number[] = [];
		const itemChapterIndices: number[][] = [];

		const resolveLinksToIndices = (rawChapter: string | undefined): number[] => {
			if (!rawChapter) return [];
			const resolved: number[] = [];
			for (const link of parseTimelineChapterList(rawChapter)) {
				const target = referenceIndex.resolve(link);
				if (target) {
					const idx = chapterIndexByPath.get(target.path);
					if (idx !== undefined) {
						if (!resolved.includes(idx)) resolved.push(idx);
						if (!chapterIndices.includes(idx)) chapterIndices.push(idx);
					}
				}
			}
			resolved.sort((a, b) => a - b);
			return resolved;
		};

		if (entry.items && entry.items.length > 0) {
			for (const item of entry.items) {
				itemChapterIndices.push(resolveLinksToIndices(item.chapter));
			}
		} else {
			itemChapterIndices.push(resolveLinksToIndices(entry.chapter));
		}
		chapterIndices.sort((a, b) => a - b);

		return {
			index,
			time: entry.time?.trim() || '',
			nodeId: entry.nodeId,
			chapterIndices,
			itemChapterIndices,
			estimatedChapterIndex: chapterIndices.length > 0 ? chapterIndices[0] : -1
		};
	});

	// Fill estimatedChapterIndex for timeline nodes without chapter links by nearest prior linked node
	let lastKnownChapterIdx = 0;
	for (const node of rawNodes) {
		if (node.estimatedChapterIndex >= 0) {
			lastKnownChapterIdx = node.estimatedChapterIndex;
		} else {
			node.estimatedChapterIndex = lastKnownChapterIdx;
		}
	}

	const timelineNodeById = new Map<string, IndexedTimelineNode>();
	const timelineNodeByName = new Map<string, IndexedTimelineNode>();
	for (const node of rawNodes) {
		if (node.nodeId) {
			timelineNodeById.set(node.nodeId, node);
		}
		if (node.time) {
			const normTime = normalizeLookupName(node.time);
			if (!timelineNodeByName.has(normTime)) {
				timelineNodeByName.set(normTime, node);
			}
		}
	}

	return {
		orderedChapters,
		chapterIndexByPath,
		chapterIndexByName,
		volumeBounds,
		timelineNodes: rawNodes,
		timelineNodeById,
		timelineNodeByName,
		referenceIndex
	};
}

function resolveChapterIndex(ref: string | undefined, ctx: LoreProgressContext): number | null {
	if (!ref) return null;
	const trimmed = ref.trim();
	if (!trimmed) return null;
	const exactPath = ctx.chapterIndexByPath.get(trimmed);
	if (exactPath !== undefined) return exactPath;
	const byName = ctx.chapterIndexByName.get(normalizeLookupName(trimmed));
	if (byName !== undefined) return byName;
	// Substring fallback (e.g. "第一卷/第12章" vs "第12章")
	const tail = trimmed.includes('/') ? trimmed.split('/').pop()?.trim() || trimmed : trimmed;
	const byTail = ctx.chapterIndexByName.get(normalizeLookupName(tail));
	return byTail !== undefined ? byTail : null;
}

function resolveTimelineNode(
	nodeId: string | undefined,
	nodeName: string | undefined,
	ctx: LoreProgressContext
): IndexedTimelineNode | null {
	if (nodeId) {
		const byId = ctx.timelineNodeById.get(nodeId.trim());
		if (byId) return byId;
	}
	if (nodeName) {
		const byName = ctx.timelineNodeByName.get(normalizeLookupName(nodeName));
		if (byName) return byName;
	}
	return null;
}

/**
 * Resolves a LoreScopeBinding into a linear chapter index interval `[startIdx, endIdx]`.
 * - Single-point bindings (`chapter`, `timeline`): `[startIdx, Infinity]`
 * - Range bindings (`volume`, `chapter_range`, `timeline_range`): `[startIdx, endIdx]`
 */
export function resolveScopeInterval(
	scope: LoreScopeBinding | undefined,
	ctx?: LoreProgressContext,
	options?: { singlePointPersistent?: boolean }
): ResolvedScopeInterval | null {
	const singlePointPersistent = options?.singlePointPersistent ?? true;
	if (!isBoundScope(scope)) {
		return { startIdx: -Infinity, endIdx: Infinity, isRange: false, bound: false };
	}
	if (!ctx) {
		return null;
	}

	if (scope.kind === 'volume') {
		const bounds = scope.start ? ctx.volumeBounds.get(normalizeLookupName(scope.start)) : undefined;
		if (!bounds) return null;
		return { startIdx: bounds.start, endIdx: bounds.end, isRange: true, bound: true };
	}

	if (scope.kind === 'chapter') {
		const startIdx = resolveChapterIndex(scope.start, ctx);
		if (startIdx === null) return null;
		return { startIdx, endIdx: singlePointPersistent ? Infinity : startIdx, isRange: false, bound: true };
	}

	if (scope.kind === 'chapter_range') {
		const startIdx = resolveChapterIndex(scope.start, ctx);
		if (startIdx === null) return null;
		if (scope.openEnd) {
			return { startIdx, endIdx: Infinity, isRange: true, bound: true };
		}
		const endIdx = scope.end ? resolveChapterIndex(scope.end, ctx) : null;
		if (endIdx !== null) {
			return {
				startIdx: Math.min(startIdx, endIdx),
				endIdx: Math.max(startIdx, endIdx),
				isRange: true,
				bound: true
			};
		}
		return { startIdx, endIdx: singlePointPersistent ? Infinity : startIdx, isRange: false, bound: true };
	}

	if (scope.kind === 'timeline' || scope.kind === 'timeline_range') {
		const startNode = resolveTimelineNode(scope.nodeId, scope.start, ctx);
		if (!startNode) return null;
		const isOutlineOnlyMode = ctx.orderedChapters.length === 0;
		// When chapters exist, a timeline node without linked chapters is treated as future / not yet active
		if (!isOutlineOnlyMode && startNode.chapterIndices.length === 0) {
			return {
				startIdx: Infinity,
				endIdx: Infinity,
				isRange: scope.kind === 'timeline_range',
				bound: true
			};
		}
		const startIdx = isOutlineOnlyMode ? startNode.index : startNode.chapterIndices[0];
		const startNodeLastIdx = isOutlineOnlyMode
			? startNode.index
			: startNode.chapterIndices[startNode.chapterIndices.length - 1];

		if (scope.kind === 'timeline_range' && scope.openEnd) {
			return { startIdx, endIdx: Infinity, isRange: true, bound: true };
		}

		if (scope.kind === 'timeline_range' && (scope.endNodeId || scope.end)) {
			const endNode = resolveTimelineNode(scope.endNodeId, scope.end, ctx);
			if (endNode) {
				// When chapters exist, an unlinked end node means the range has started and not yet ended
				if (!isOutlineOnlyMode && endNode.chapterIndices.length === 0) {
					return { startIdx, endIdx: Infinity, isRange: true, bound: true };
				}
				const endIdx = isOutlineOnlyMode
					? endNode.index
					: endNode.chapterIndices[endNode.chapterIndices.length - 1];
				return {
					startIdx: Math.min(startIdx, endIdx),
					endIdx: Math.max(startIdx, endIdx),
					isRange: true,
					bound: true
				};
			}
		}

		return { startIdx, endIdx: singlePointPersistent ? Infinity : startNodeLastIdx, isRange: false, bound: true };
	}

	return null;
}

function isIntervalActiveAt(
	interval: ResolvedScopeInterval | null,
	targetIdx: number,
	mode: 'latest' | 'chapter'
): boolean {
	if (interval && interval.bound && !Number.isFinite(interval.startIdx)) {
		return false;
	}
	if (mode === 'latest') {
		// In latest mode, when the book has chapters (`targetIdx >= 0`), finite-end ranges
		// that ended before the latest chapter have expired and are no longer active.
		if (interval && interval.bound && targetIdx >= 0 && interval.endIdx < targetIdx) {
			return false;
		}
		return true;
	}
	if (!interval) {
		return false;
	}
	if (!interval.bound) {
		return true;
	}
	return targetIdx >= interval.startIdx && targetIdx <= interval.endIdx;
}

/**
 * Applies attribute overrides and removals onto a base Markdown body while preserving
 * original formatting, non-attribute paragraphs, and code fences.
 */
export function applyAttributeChangesToBody(
	baseBody: string,
	changes: Array<{ attr: LoreEvolutionAttributeChange; stageTitle: string; changedAtCurrentChapter: boolean }>
): { body: string; provenance: Map<string, EffectiveAttributeProvenance> } {
	const provenance = new Map<string, EffectiveAttributeProvenance>();
	if (changes.length === 0) {
		return { body: baseBody, provenance };
	}

	// Merge changes in chronological order by normalized attribute key
	const finalAttrMap = new Map<string, {
		key: string;
		value: string;
		removed: boolean;
		stageTitle: string;
		changedAtCurrentChapter: boolean;
	}>();

	for (const { attr, stageTitle, changedAtCurrentChapter } of changes) {
		const normKey = attr.key.trim().toLowerCase();
		if (!normKey) continue;
		finalAttrMap.set(normKey, {
			key: attr.key.trim(),
			value: attr.value,
			removed: Boolean(attr.removed),
			stageTitle,
			changedAtCurrentChapter
		});
		provenance.set(attr.key.trim(), {
			key: attr.key.trim(),
			stageTitle,
			changedAtCurrentChapter,
			removed: Boolean(attr.removed)
		});
	}

	const lines = baseBody ? baseBody.split('\n') : [];
	const outputLines: string[] = [];
	const matchedKeys = new Set<string>();
	let currentFence: { char: string; length: number } | null = null;

	for (const line of lines) {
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

		if (isFenceLine) {
			outputLines.push(line);
			continue;
		}

		// Match `[-*] (**)?Key(**)? [:：] value`
		const match = line.match(/^([ \t]*(?:[-*]\s+)?)(\*\*|__)?([^\n:*_#]+?)(\*\*|__)?([ \t]*[:：][ \t]*)(.*)$/);
		if (match) {
			const [, prefix, openEm, rawKey, closeEm, colonPart] = match;
			const normKey = rawKey.trim().toLowerCase();
			const override = finalAttrMap.get(normKey);
			if (override) {
				matchedKeys.add(normKey);
				if (override.removed) {
					// Attribute cleared -> omit line
					continue;
				}
				outputLines.push(`${prefix}${openEm ?? ''}${rawKey}${closeEm ?? ''}${colonPart}${override.value}`);
				continue;
			}
		}

		outputLines.push(line);
	}

	// Prepend newly introduced attributes (after Type, before custom description) as plain lines
	const prependedLines: string[] = [];
	for (const [normKey, entry] of finalAttrMap.entries()) {
		if (matchedKeys.has(normKey) || entry.removed) continue;
		prependedLines.push(`**${entry.key}**：${entry.value}`);
	}

	const finalLines = prependedLines.length > 0
		? [...prependedLines, ...outputLines]
		: outputLines;

	return {
		body: finalLines.join('\n').trim(),
		provenance
	};
}

function extractBaseAttributesFromBody(baseBody: string): Map<string, { key: string; value: string }> {
	const result = new Map<string, { key: string; value: string }>();
	if (!baseBody) return result;
	let currentFence: { char: string; length: number } | null = null;
	for (const line of baseBody.split('\n')) {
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
		const match = line.match(/^[ \t]*(?:[-*]\s+)?(?:\*\*|__)?([^\n:*_#]+?)(?:\*\*|__)?[ \t]*[:：][ \t]*(.*)$/);
		if (match) {
			const key = match[1].trim();
			const value = match[2].trim();
			const norm = key.toLowerCase();
			if (norm && !result.has(norm)) {
				result.set(norm, { key, value });
			}
		}
	}
	return result;
}

function relationKey(rel: Pick<LoreRelationItem, 'label' | 'target'>): string {
	return `${rel.label.trim().toLowerCase()}\u0000${rel.target.trim().toLowerCase()}`;
}

function computeEffectiveSnapshot(
	baseBody: string,
	relations: LoreRelationItem[],
	evolutions: LoreEvolutionStage[],
	mode: 'latest' | 'chapter',
	targetIdx: number,
	ctx?: LoreProgressContext
): {
	effectiveBody: string;
	effectiveRelations: EffectiveLoreRelation[];
	attributeProvenance: Map<string, EffectiveAttributeProvenance>;
	attributeTimelines: Map<string, LoreAttributeTimelineEntry[]>;
	relationTimelines: Map<string, LoreRelationTimelineEntry[]>;
	endedRelationTargets: Array<{ target: string; rawTarget?: string; lastLabel: string }>;
	activeStages: LoreEvolutionStage[];
} {
	const baseAttrs = extractBaseAttributesFromBody(baseBody);
	const candidates: Array<{
		stage: LoreEvolutionStage;
		orderIdx: number;
		docOrder: number;
		changedAtCurrentChapter: boolean;
	}> = [];

	evolutions.forEach((stage, docOrder) => {
		if (!isBoundScope(stage.scope)) {
			// Full-book normal attribute: active across both chapter and latest views
			candidates.push({
				stage,
				orderIdx: -1,
				docOrder,
				changedAtCurrentChapter: false
			});
			return;
		}

		const interval = resolveScopeInterval(stage.scope, ctx);
		if (isIntervalActiveAt(interval, targetIdx, mode)) {
			const startIdx = interval ? interval.startIdx : docOrder;
			candidates.push({
				stage,
				orderIdx: startIdx,
				docOrder,
				changedAtCurrentChapter: mode === 'chapter' && interval !== null && interval.startIdx === targetIdx
			});
		}
	});

	candidates.sort((a, b) => (a.orderIdx !== b.orderIdx ? a.orderIdx - b.orderIdx : a.docOrder - b.docOrder));

	const activeStages = candidates.map(c => c.stage);
	const attrChanges: Array<{ attr: LoreEvolutionAttributeChange; stageTitle: string; changedAtCurrentChapter: boolean }> = [];
	for (const c of candidates) {
		for (const attr of c.stage.attributes) {
			attrChanges.push({
				attr,
				stageTitle: c.stage.title,
				changedAtCurrentChapter: c.changedAtCurrentChapter
			});
		}
	}

	const { body: effectiveBody, provenance: attributeProvenance } = applyAttributeChangesToBody(baseBody, attrChanges);

	// Build per-attribute evolution timelines (only for attributes that have evolution history)
	const attributeTimelines = new Map<string, LoreAttributeTimelineEntry[]>();
	const allStageEntriesSorted = evolutions
		.map((stage, docOrder) => {
			const interval = isBoundScope(stage.scope) ? resolveScopeInterval(stage.scope, ctx) : null;
			const orderIdx = !isBoundScope(stage.scope)
				? Number.MAX_SAFE_INTEGER - 10000 + docOrder
				: (interval && Number.isFinite(interval.startIdx)
					? interval.startIdx
					: Number.MAX_SAFE_INTEGER - 5000 + docOrder);
			return { stage, orderIdx, docOrder };
		})
		.sort((a, b) => (a.orderIdx !== b.orderIdx ? a.orderIdx - b.orderIdx : a.docOrder - b.docOrder));

	const attrHistoryBuilder = new Map<string, LoreAttributeTimelineEntry[]>();
	for (const { stage } of allStageEntriesSorted) {
		const scopeLabel = formatScopeDisplayLabel(stage.scope);
		const freeTitle = !isBoundScope(stage.scope) ? stage.title.trim() : '';
		for (const attr of stage.attributes) {
			const key = attr.key.trim();
			if (!key) continue;
			const normKey = key.toLowerCase();
			let list = attrHistoryBuilder.get(normKey);
			if (!list) {
				list = [];
				const base = baseAttrs.get(normKey);
				if (base) {
					list.push({ key: base.key, value: base.value, isBase: true });
				}
				attrHistoryBuilder.set(normKey, list);
			}
			list.push({
				key,
				value: attr.value.trim(),
				...(attr.removed ? { removed: true } : {}),
				...(scopeLabel ? { scopeLabel } : {}),
				...(freeTitle ? { freeTitle } : {})
			});
		}
	}
	for (const [normKey, list] of attrHistoryBuilder.entries()) {
		// Show inline expand button whenever there is an actual evolution process (>= 2 states, or a scoped/removed change)
		if (list.length >= 2 || list.some(item => item.scopeLabel || item.removed)) {
			attributeTimelines.set(normKey, list);
		}
	}

	// Resolve effective relations
	const relCandidates: Array<{
		rel: LoreRelationItem;
		isRemovalEvent: boolean;
		orderIdx: number;
		docOrder: number;
		changedAtCurrentChapter: boolean;
	}> = [];

	relations.forEach((rel, docOrder) => {
		if (rel.removed && isBoundScope(rel.removedAt)) {
			if (!isBoundScope(rel.scope)) {
				relCandidates.push({
					rel,
					isRemovalEvent: false,
					orderIdx: -1,
					docOrder,
					changedAtCurrentChapter: false
				});
			} else {
				const startInterval = resolveScopeInterval(rel.scope, ctx);
				if (isIntervalActiveAt(startInterval, targetIdx, mode)) {
					relCandidates.push({
						rel,
						isRemovalEvent: false,
						orderIdx: startInterval ? startInterval.startIdx : docOrder,
						docOrder,
						changedAtCurrentChapter: mode === 'chapter' && startInterval !== null && startInterval.startIdx === targetIdx
					});
				}
			}
			const rawEndInterval = resolveScopeInterval(rel.removedAt, ctx);
			const endInterval = rawEndInterval
				? { ...rawEndInterval, endIdx: Infinity }
				: null;
			if (isIntervalActiveAt(endInterval, targetIdx, mode)) {
				relCandidates.push({
					rel,
					isRemovalEvent: true,
					orderIdx: endInterval ? endInterval.startIdx : docOrder + 0.5,
					docOrder: docOrder + 0.5,
					changedAtCurrentChapter: mode === 'chapter' && endInterval !== null && endInterval.startIdx === targetIdx
				});
			}
			return;
		}

		if (!isBoundScope(rel.scope)) {
			relCandidates.push({
				rel,
				isRemovalEvent: Boolean(rel.removed),
				orderIdx: -1,
				docOrder,
				changedAtCurrentChapter: false
			});
			return;
		}
		const rawInterval = resolveScopeInterval(rel.scope, ctx, {
			singlePointPersistent: Boolean(rel.removed)
		});
		const interval = rel.removed && rawInterval
			? { ...rawInterval, endIdx: Infinity }
			: rawInterval;
		if (isIntervalActiveAt(interval, targetIdx, mode)) {
			relCandidates.push({
				rel,
				isRemovalEvent: Boolean(rel.removed),
				orderIdx: interval ? interval.startIdx : docOrder,
				docOrder,
				changedAtCurrentChapter: mode === 'chapter' && interval !== null && interval.startIdx === targetIdx
			});
		}
	});

	relCandidates.sort((a, b) => (a.orderIdx !== b.orderIdx ? a.orderIdx - b.orderIdx : a.docOrder - b.docOrder));

	// Pure time-interval semantics:
	// Every active relation is tracked independently by `(label, target)` so overlapping
	// relations (full-book, open-ended ranges, single-point starts) coexist in parallel.
	// Finite ranges naturally expire once progress passes `endIdx`, and removal events
	// explicitly end matching relations from their removal point onward.
	const activeRelMap = new Map<string, EffectiveLoreRelation>();
	const lastLabelByTarget = new Map<string, { target: string; rawTarget?: string; label: string }>();

	for (const c of relCandidates) {
		const normTarget = c.rel.target.trim().toLowerCase();
		const exactKey = relationKey(c.rel);

		lastLabelByTarget.set(normTarget, {
			target: c.rel.target,
			rawTarget: c.rel.rawTarget,
			label: c.rel.label
		});

		if (c.isRemovalEvent) {
			activeRelMap.delete(exactKey);
		} else {
			activeRelMap.set(exactKey, {
				...c.rel,
				removed: false,
				changedAtCurrentChapter: c.changedAtCurrentChapter
			});
		}
	}

	const effectiveRelations = Array.from(activeRelMap.values());
	const activeTargets = new Set(effectiveRelations.map(r => r.target.trim().toLowerCase()));

	// Build per-target relation evolution timelines
	const relationTimelines = new Map<string, LoreRelationTimelineEntry[]>();
	const relsByTarget = new Map<string, LoreRelationItem[]>();
	for (const rel of relations) {
		const normTarget = rel.target.trim().toLowerCase();
		if (!normTarget) continue;
		const list = relsByTarget.get(normTarget) || [];
		list.push(rel);
		relsByTarget.set(normTarget, list);
	}

	for (const [normTarget, list] of relsByTarget.entries()) {
		const hasEvolution = list.length >= 2 || list.some(r => isBoundScope(r.scope) || r.removed || isBoundScope(r.removedAt));
		if (!hasEvolution) continue;
		const sorted = [...list].sort((a, b) => {
			const intA = isBoundScope(a.scope) ? resolveScopeInterval(a.scope, ctx) : null;
			const intB = isBoundScope(b.scope) ? resolveScopeInterval(b.scope, ctx) : null;
			const idxA = !isBoundScope(a.scope)
				? -1
				: (intA && Number.isFinite(intA.startIdx) ? intA.startIdx : Number.MAX_SAFE_INTEGER);
			const idxB = !isBoundScope(b.scope)
				? -1
				: (intB && Number.isFinite(intB.startIdx) ? intB.startIdx : Number.MAX_SAFE_INTEGER);
			return idxA - idxB;
		});
		relationTimelines.set(
			normTarget,
			sorted.map(r => ({
				label: r.label,
				target: r.target,
				...(formatScopeDisplayLabel(r.scope) ? { scopeLabel: formatScopeDisplayLabel(r.scope) } : {}),
				...(r.removed ? { removed: true } : {}),
				...(formatScopeDisplayLabel(r.removedAt) ? { removedAtLabel: formatScopeDisplayLabel(r.removedAt) } : {})
			}))
		);
	}

	const endedRelationTargets: Array<{ target: string; rawTarget?: string; lastLabel: string }> = [];
	for (const [normTarget, info] of lastLabelByTarget.entries()) {
		if (!activeTargets.has(normTarget) && relationTimelines.has(normTarget)) {
			endedRelationTargets.push({
				target: info.target,
				rawTarget: info.rawTarget,
				lastLabel: info.label
			});
		}
	}

	return {
		effectiveBody,
		effectiveRelations,
		attributeProvenance,
		attributeTimelines,
		relationTimelines,
		endedRelationTargets,
		activeStages
	};
}

/**
 * Resolves the effective state of a lore entry either at the latest book progress
 * or at a specific chapter (`mode: 'chapter'`).
 */
export function resolveEffectiveLoreState(input: {
	baseBody: string;
	relations: LoreRelationItem[];
	evolutions: LoreEvolutionStage[];
	mode: 'latest' | 'chapter';
	chapterPath?: string;
	targetIndex?: number;
	ctx?: LoreProgressContext;
}): EffectiveLoreState {
	const { baseBody, relations, evolutions, mode, chapterPath, targetIndex, ctx } = input;
	const hasEvolutionData = evolutions.length > 0 || relations.some(r => isBoundScope(r.scope) || r.removed);

	const lastChapterIdx = ctx
		? (ctx.orderedChapters.length > 0
			? ctx.orderedChapters.length - 1
			: (ctx.timelineNodes.length > 0 ? ctx.timelineNodes.length - 1 : -1))
		: -1;

	let targetIdx = lastChapterIdx;
	if (mode === 'chapter') {
		if (typeof targetIndex === 'number') {
			targetIdx = targetIndex;
		} else if (chapterPath && ctx) {
			const resolvedIdx = ctx.chapterIndexByPath.get(chapterPath);
			if (resolvedIdx !== undefined) {
				targetIdx = resolvedIdx;
			}
		}
	}

	const current = computeEffectiveSnapshot(baseBody, relations, evolutions, mode, targetIdx, ctx);

	let hasDifferencesFromLatest = false;
	if (mode === 'chapter' && hasEvolutionData) {
		const latest = computeEffectiveSnapshot(baseBody, relations, evolutions, 'latest', lastChapterIdx, ctx);
		if (current.effectiveBody !== latest.effectiveBody) {
			hasDifferencesFromLatest = true;
		} else if (current.effectiveRelations.length !== latest.effectiveRelations.length) {
			hasDifferencesFromLatest = true;
		} else {
			const curKeys = current.effectiveRelations.map(relationKey).sort().join('|');
			const latestKeys = latest.effectiveRelations.map(relationKey).sort().join('|');
			hasDifferencesFromLatest = curKeys !== latestKeys;
		}
	}

	return {
		...current,
		hasEvolutionData,
		hasDifferencesFromLatest
	};
}

/**
 * Dynamically projects timeline-bound lore state changes and relation changes onto timeline nodes.
 * - Change-point rule (Strategy A): for a multi-step sequence of the same attribute or relation target,
 *   the initial baseline step is not projected; subsequent steps project `old → new` transitions at their
 *   change node. A standalone single-step bound to a timeline node projects directly as an onset change.
 * - Same-node merging: all state changes for the same lore at the same timeline node merge into 1 card,
 *   and all relation changes for the same lore at the same timeline node merge into 1 card.
 */
export function collectTimelineEvolutionCards(
	items: Array<{ entry: LoreEntry; snapshot: LoreSnapshot }>,
	timelineEntries: TimelineEntry[],
	progressCtx?: LoreProgressContext
): Map<number, TimelineEvolutionCard[]> {
	const result = new Map<number, TimelineEvolutionCard[]>();
	if (items.length === 0 || timelineEntries.length === 0) return result;

	const nodeIndexById = new Map<string, number>();
	const nodeIndexByName = new Map<string, number>();
	timelineEntries.forEach((entry, idx) => {
		if (entry.nodeId) nodeIndexById.set(entry.nodeId, idx);
		if (entry.time?.trim()) {
			const norm = normalizeLookupName(entry.time);
			if (!nodeIndexByName.has(norm)) nodeIndexByName.set(norm, idx);
		}
	});

	const matchNodeIndex = (nodeId?: string, name?: string): number | null => {
		if (nodeId && nodeIndexById.has(nodeId.trim())) {
			return nodeIndexById.get(nodeId.trim()) ?? null;
		}
		if (name && nodeIndexByName.has(normalizeLookupName(name))) {
			return nodeIndexByName.get(normalizeLookupName(name)) ?? null;
		}
		return null;
	};

	interface TimelineScopeAnchor {
		nodeIdx: number;
		beforeItemIndex?: number;
	}

	const firstAnchorByChapterIdx = new Map<number, TimelineScopeAnchor>();
	if (progressCtx) {
		for (const node of progressCtx.timelineNodes) {
			if (node.itemChapterIndices && node.itemChapterIndices.length > 0) {
				for (let itemIdx = 0; itemIdx < node.itemChapterIndices.length; itemIdx++) {
					const anchor: TimelineScopeAnchor = itemIdx > 0
						? { nodeIdx: node.index, beforeItemIndex: itemIdx }
						: { nodeIdx: node.index };
					for (const chIdx of node.itemChapterIndices[itemIdx]) {
						if (!firstAnchorByChapterIdx.has(chIdx)) {
							firstAnchorByChapterIdx.set(chIdx, anchor);
						}
					}
				}
			}
			for (const chIdx of node.chapterIndices) {
				if (!firstAnchorByChapterIdx.has(chIdx)) {
					firstAnchorByChapterIdx.set(chIdx, { nodeIdx: node.index });
				}
			}
		}
	}

	const findFirstTimelineAnchorForChapterIdx = (chIdx: number): TimelineScopeAnchor | null => {
		return firstAnchorByChapterIdx.get(chIdx) ?? null;
	};

	/**
	 * Resolves any bound scope (timeline / chapter / volume) to its target timeline node (and optional mid-node item index):
	 * - timeline / timeline_range: top of the start timeline node
	 * - chapter / chapter_range: directly above the first event card linked to the start (or earliest linked) chapter
	 * - volume: directly above the first event card linked to the volume's first (or earliest linked) chapter
	 */
	const resolveTimelineAnchorForScope = (scope?: LoreScopeBinding): TimelineScopeAnchor | null => {
		if (!isBoundScope(scope)) return null;
		if (scope.kind === 'timeline' || scope.kind === 'timeline_range') {
			const nodeIdx = matchNodeIndex(scope.nodeId, scope.start);
			return nodeIdx !== null ? { nodeIdx } : null;
		}
		if (!progressCtx) return null;
		if (scope.kind === 'chapter') {
			const chIdx = resolveChapterIndex(scope.start, progressCtx);
			return chIdx !== null ? findFirstTimelineAnchorForChapterIdx(chIdx) : null;
		}
		if (scope.kind === 'chapter_range') {
			const startIdx = resolveChapterIndex(scope.start, progressCtx);
			if (startIdx === null) return null;
			const endIdx = scope.end ? resolveChapterIndex(scope.end, progressCtx) : null;
			const hi = endIdx !== null && endIdx >= startIdx ? endIdx : startIdx;
			for (let chIdx = startIdx; chIdx <= hi; chIdx++) {
				const found = findFirstTimelineAnchorForChapterIdx(chIdx);
				if (found !== null) return found;
			}
			return null;
		}
		if (scope.kind === 'volume') {
			const bounds = scope.start ? progressCtx.volumeBounds.get(normalizeLookupName(scope.start)) : undefined;
			if (!bounds) return null;
			for (let chIdx = bounds.start; chIdx <= bounds.end; chIdx++) {
				const found = findFirstTimelineAnchorForChapterIdx(chIdx);
				if (found !== null) return found;
			}
			return null;
		}
		return null;
	};

	const resolveEndInfo = (scope?: LoreScopeBinding): { endNodeLabel?: string; endNodeId?: string; endIdx?: number } => {
		if (!scope) return {};
		if (scope.kind === 'timeline_range') {
			const endIdx = matchNodeIndex(scope.endNodeId, scope.end);
			const endNodeLabel = endIdx !== null
				? (timelineEntries[endIdx]?.time?.trim() || scope.end)
				: scope.end;
			return {
				...(endNodeLabel ? { endNodeLabel } : {}),
				...(scope.endNodeId ? { endNodeId: scope.endNodeId } : {}),
				...(endIdx !== null ? { endIdx } : {})
			};
		}
		if (scope.kind === 'chapter_range' && scope.end && progressCtx) {
			const endChIdx = resolveChapterIndex(scope.end, progressCtx);
			if (endChIdx !== null) {
				const endAnchor = findFirstTimelineAnchorForChapterIdx(endChIdx);
				if (endAnchor !== null) {
					const endEntry = timelineEntries[endAnchor.nodeIdx];
					return {
						endNodeLabel: endEntry?.time?.trim() || scope.end,
						...(endEntry?.nodeId ? { endNodeId: endEntry.nodeId } : {}),
						endIdx: endAnchor.nodeIdx
					};
				}
			}
		}
		return {};
	};

	const pushCard = (nodeIdx: number, card: TimelineEvolutionCard) => {
		const list = result.get(nodeIdx) || [];
		list.push(card);
		result.set(nodeIdx, list);
	};

	const entryByNormName = new Map<string, { entry: LoreEntry; snapshot: LoreSnapshot }>();
	for (const item of items) {
		if (item.snapshot.isBorrowed) continue;
		const norm = normalizeLookupName(item.snapshot.name);
		if (norm && !entryByNormName.has(norm)) {
			entryByNormName.set(norm, item);
		}
	}

	interface RelCandidateEvent {
		sourceEntry: LoreEntry;
		sourceName: string;
		sourceType: string;
		targetName: string;
		anchor: TimelineScopeAnchor;
		anchorKey: string;
		change: TimelineEvolutionCardChange;
		docOrder: number;
		important: boolean;
		endInfo?: { endNodeLabel?: string; endNodeId?: string; endIdx?: number };
		explicitBi: boolean;
	}

	const allRelCandidates: RelCandidateEvent[] = [];
	const relCandidateKeySet = new Set<string>();
	const buildCandidateMirrorKey = (
		srcNorm: string,
		tgtNorm: string,
		anchorKey: string,
		kind: string,
		labelNorm: string
	): string => `${srcNorm}→${tgtNorm}|${anchorKey}|${kind}|${labelNorm}`;

	for (const { entry, snapshot } of items) {
		if (snapshot.isBorrowed) continue;

		const baseAttrs = extractBaseAttributesFromBody(snapshot.body);

		// Helper to merge multiple changes for the same lore + (nodeIdx, beforeItemIndex) + tab into a single card
		interface MergedCardGroup {
			nodeIdx: number;
			beforeItemIndex?: number;
			changes: TimelineEvolutionCardChange[];
			sourceIndices: number[];
			important: boolean;
			endNodeLabel?: string;
			endNodeId?: string;
			maxEndIdx: number;
		}
		const mergedStateByAnchor = new Map<string, MergedCardGroup>();

		const addChangeToBucket = (
			bucket: Map<string, MergedCardGroup>,
			anchor: TimelineScopeAnchor,
			change: TimelineEvolutionCardChange,
			sourceIndex: number,
			isImportant: boolean,
			endInfo?: { endNodeLabel?: string; endNodeId?: string; endIdx?: number }
		) => {
			const bucketKey = `${anchor.nodeIdx}:${anchor.beforeItemIndex ?? 'top'}`;
			let group = bucket.get(bucketKey);
			if (!group) {
				group = {
					nodeIdx: anchor.nodeIdx,
					...(anchor.beforeItemIndex !== undefined ? { beforeItemIndex: anchor.beforeItemIndex } : {}),
					changes: [],
					sourceIndices: [],
					important: false,
					maxEndIdx: -1
				};
				bucket.set(bucketKey, group);
			}
			group.changes.push(change);
			if (!group.sourceIndices.includes(sourceIndex)) {
				group.sourceIndices.push(sourceIndex);
			}
			if (isImportant) {
				group.important = true;
			}
			if (endInfo?.endNodeLabel && (endInfo.endIdx ?? -1) > group.maxEndIdx && (endInfo.endIdx ?? -1) !== anchor.nodeIdx) {
				group.endNodeLabel = endInfo.endNodeLabel;
				group.endNodeId = endInfo.endNodeId;
				group.maxEndIdx = endInfo.endIdx ?? -1;
			}
		};

		const queueRelCandidate = (
			anchor: TimelineScopeAnchor,
			change: TimelineEvolutionCardChange,
			docOrder: number,
			isImportant: boolean,
			explicitBi: boolean,
			endInfo?: { endNodeLabel?: string; endNodeId?: string; endIdx?: number }
		) => {
			const targetName = change.target?.trim() || '';
			if (!targetName) return;
			const anchorKey = `${anchor.nodeIdx}:${anchor.beforeItemIndex ?? 'top'}`;
			allRelCandidates.push({
				sourceEntry: entry,
				sourceName: snapshot.name,
				sourceType: snapshot.type,
				targetName,
				anchor,
				anchorKey,
				change,
				docOrder,
				important: isImportant,
				endInfo,
				explicitBi
			});
			const key = buildCandidateMirrorKey(
				normalizeLookupName(snapshot.name),
				normalizeLookupName(targetName),
				anchorKey,
				change.kind,
				(change.toValue || '').trim().toLowerCase()
			);
			relCandidateKeySet.add(key);
		};

		// 1. State evolutions grouped by attribute key
		const attrSeqMap = new Map<string, Array<{
			key: string;
			value: string;
			removed?: boolean;
			scope?: LoreScopeBinding;
			showOnTimeline: boolean;
			important: boolean;
			anchor: TimelineScopeAnchor | null;
			docOrder: number;
		}>>();

		(snapshot.evolutions ?? []).forEach((stage, stageDocOrder) => {
			const anchor = resolveTimelineAnchorForScope(stage.scope);
			const showOnTimeline = resolveDefaultShowOnTimeline(stage.scope, stage.showOnTimeline);
			for (const attr of stage.attributes) {
				const key = attr.key.trim();
				if (!key) continue;
				const norm = key.toLowerCase();
				const list = attrSeqMap.get(norm) || [];
				list.push({
					key,
					value: attr.value.trim(),
					removed: attr.removed,
					scope: stage.scope,
					showOnTimeline,
					important: Boolean(stage.important),
					anchor,
					docOrder: stageDocOrder
				});
				attrSeqMap.set(norm, list);
			}
		});

		for (const [normKey, seq] of attrSeqMap.entries()) {
			seq.sort((a, b) => {
				const idxA = a.anchor?.nodeIdx ?? Number.MAX_SAFE_INTEGER;
				const idxB = b.anchor?.nodeIdx ?? Number.MAX_SAFE_INTEGER;
				if (idxA !== idxB) return idxA - idxB;
				const itemA = a.anchor?.beforeItemIndex ?? -1;
				const itemB = b.anchor?.beforeItemIndex ?? -1;
				return itemA !== itemB ? itemA - itemB : a.docOrder - b.docOrder;
			});

			const baseVal = baseAttrs.get(normKey)?.value;
			let prevVal: string | undefined = baseVal;

			seq.forEach((step) => {
				const endInfo = resolveEndInfo(step.scope);
				if (step.showOnTimeline && step.anchor !== null) {
					if (step.removed) {
						addChangeToBucket(mergedStateByAnchor, step.anchor, {
							kind: 'attr_remove',
							summary: `~~${step.key}~~`,
							label: step.key,
							...(prevVal ? { toValue: prevVal } : {})
						}, step.docOrder, step.important);
					} else if (prevVal !== undefined && prevVal !== '' && prevVal !== step.value) {
						addChangeToBucket(mergedStateByAnchor, step.anchor, {
							kind: 'attr_set',
							summary: `${step.key}：${prevVal} › ${step.value}`,
							label: step.key,
							fromValue: prevVal,
							toValue: step.value
						}, step.docOrder, step.important, endInfo);
					} else {
						addChangeToBucket(mergedStateByAnchor, step.anchor, {
							kind: 'attr_set',
							summary: `${step.key}：${step.value}`,
							label: step.key,
							toValue: step.value
						}, step.docOrder, step.important, endInfo);
					}
				}

				prevVal = step.removed ? undefined : step.value;
			});
		}

		// 2. Relation evolutions grouped by target lore
		const relSeqMap = new Map<string, Array<{
			rel: LoreRelationItem;
			anchor: TimelineScopeAnchor | null;
			isGlobal: boolean;
			docOrder: number;
		}>>();

		(snapshot.relations ?? []).forEach((rel, docOrder) => {
			const normTarget = rel.target.trim().toLowerCase();
			if (!normTarget) return;
			const isGlobal = !isBoundScope(rel.scope);
			const anchor = resolveTimelineAnchorForScope(rel.scope);
			const list = relSeqMap.get(normTarget) || [];
			list.push({ rel, anchor, isGlobal, docOrder });
			relSeqMap.set(normTarget, list);
		});

		for (const seq of relSeqMap.values()) {
			seq.sort((a, b) => {
				const idxA = a.isGlobal ? -1 : (a.anchor?.nodeIdx ?? Number.MAX_SAFE_INTEGER);
				const idxB = b.isGlobal ? -1 : (b.anchor?.nodeIdx ?? Number.MAX_SAFE_INTEGER);
				if (idxA !== idxB) return idxA - idxB;
				const itemA = a.anchor?.beforeItemIndex ?? -1;
				const itemB = b.anchor?.beforeItemIndex ?? -1;
				return itemA !== itemB ? itemA - itemB : a.docOrder - b.docOrder;
			});

			let prevLabel: string | undefined;

			seq.forEach((step) => {
				const { rel, anchor, isGlobal, docOrder } = step;
				const endInfo = resolveEndInfo(rel.scope);
				const isImp = Boolean(rel.important);
				const explicitBi = Boolean(rel.bidirectional);

				// Handle independent `removedAt` end node on any relation
				if (rel.removed && isBoundScope(rel.removedAt)) {
					const showStart = resolveDefaultShowOnTimeline(rel.scope, rel.showOnTimeline);
					const showEnd = resolveDefaultShowOnTimeline(rel.removedAt, rel.showRemovedOnTimeline);
					if (!isGlobal && showStart && anchor !== null) {
						const hasTransition = Boolean(prevLabel && prevLabel !== rel.label);
						const summary = hasTransition
							? `${prevLabel} › ${rel.label}：${rel.target}`
							: `${rel.label}：${rel.target}`;
						queueRelCandidate(anchor, {
							kind: 'rel_add',
							summary,
							target: rel.target,
							...(hasTransition ? { fromValue: prevLabel } : {}),
							toValue: rel.label
						}, docOrder, isImp, explicitBi, endInfo);
					}
					if (showEnd) {
						const remAnchor = resolveTimelineAnchorForScope(rel.removedAt);
						if (remAnchor !== null) {
							queueRelCandidate(remAnchor, {
								kind: 'rel_remove',
								summary: `${rel.label}：${rel.target}`,
								target: rel.target,
								toValue: rel.label
							}, docOrder, isImp, explicitBi);
						}
					}
					prevLabel = undefined;
					return;
				}

				if (isGlobal) {
					if (!rel.removed) {
						prevLabel = rel.label;
					}
					return;
				}

				const showOnTimeline = resolveDefaultShowOnTimeline(rel.scope, rel.showOnTimeline);
				if (showOnTimeline && anchor !== null) {
					if (rel.removed) {
						queueRelCandidate(anchor, {
							kind: 'rel_remove',
							summary: `${rel.label}：${rel.target}`,
							target: rel.target,
							toValue: rel.label
						}, docOrder, isImp, explicitBi);
						prevLabel = undefined;
					} else if (prevLabel && prevLabel !== rel.label) {
						queueRelCandidate(anchor, {
							kind: 'rel_add',
							summary: `${prevLabel} › ${rel.label}：${rel.target}`,
							target: rel.target,
							fromValue: prevLabel,
							toValue: rel.label
						}, docOrder, isImp, explicitBi, endInfo);
						prevLabel = rel.label;
					} else {
						queueRelCandidate(anchor, {
							kind: 'rel_add',
							summary: `${rel.label}：${rel.target}`,
							target: rel.target,
							toValue: rel.label
						}, docOrder, isImp, explicitBi, endInfo);
						prevLabel = rel.label;
					}
				} else if (!rel.removed) {
					prevLabel = rel.label;
				}
			});
		}

		for (const group of mergedStateByAnchor.values()) {
			if (group.changes.length === 0) continue;
			pushCard(group.nodeIdx, {
				loreEntry: entry,
				loreName: snapshot.name,
				loreType: snapshot.type,
				startNodeIndex: group.nodeIdx,
				...(group.beforeItemIndex !== undefined ? { beforeItemIndex: group.beforeItemIndex } : {}),
				...(group.endNodeLabel ? { endNodeLabel: group.endNodeLabel } : {}),
				...(group.endNodeId ? { endNodeId: group.endNodeId } : {}),
				targetTab: 'evolution',
				...(group.important ? { important: true } : {}),
				sourceIndices: group.sourceIndices,
				changes: group.changes
			});
		}

		// 3. Exit event card (when exited + bound scope + explicitly shown on timeline)
		if (snapshot.exit?.exited && resolveDefaultShowOnTimeline(snapshot.exit.scope, snapshot.exit.showOnTimeline)) {
			const exitAnchor = resolveTimelineAnchorForScope(snapshot.exit.scope);
			if (exitAnchor !== null) {
				const endInfo = resolveEndInfo(snapshot.exit.scope);
				const hasDistinctEnd = endInfo.endNodeLabel && endInfo.endIdx !== exitAnchor.nodeIdx;
				pushCard(exitAnchor.nodeIdx, {
					loreEntry: entry,
					loreName: snapshot.name,
					loreType: snapshot.type,
					startNodeIndex: exitAnchor.nodeIdx,
					...(exitAnchor.beforeItemIndex !== undefined ? { beforeItemIndex: exitAnchor.beforeItemIndex } : {}),
					...(hasDistinctEnd ? { endNodeLabel: endInfo.endNodeLabel } : {}),
					...(hasDistinctEnd && endInfo.endNodeId ? { endNodeId: endInfo.endNodeId } : {}),
					targetTab: 'base',
					...(snapshot.exit.important ? { important: true } : {}),
					sourceIndices: [0],
					changes: []
				});
			}
		}
	}

	// 4. Emit relation evolution cards: merge bidirectional (explicit wn-bi or legacy mirror pairs) into single dual-lore cards
	interface UnidirCardGroup {
		loreEntry: LoreEntry;
		loreName: string;
		loreType: string;
		nodeIdx: number;
		beforeItemIndex?: number;
		changes: TimelineEvolutionCardChange[];
		sourceIndices: number[];
		important: boolean;
		endNodeLabel?: string;
		endNodeId?: string;
		maxEndIdx: number;
	}
	interface BidirCardGroup {
		primaryEntry: LoreEntry;
		primaryName: string;
		primaryType: string;
		secondaryName: string;
		secondaryEntry?: LoreEntry;
		nodeIdx: number;
		beforeItemIndex?: number;
		changes: TimelineEvolutionCardChange[];
		changeIndexByKey: Map<string, number>;
		primarySourceIndices: number[];
		secondarySourceIndices: number[];
		important: boolean;
		endNodeLabel?: string;
		endNodeId?: string;
		maxEndIdx: number;
	}

	const unidirRelGroups = new Map<string, UnidirCardGroup>();
	const bidirRelGroups = new Map<string, BidirCardGroup>();

	for (const ev of allRelCandidates) {
		const srcNorm = normalizeLookupName(ev.sourceName);
		const tgtNorm = normalizeLookupName(ev.targetName);
		const labelNorm = (ev.change.toValue || '').trim().toLowerCase();
		const reverseKey = buildCandidateMirrorKey(tgtNorm, srcNorm, ev.anchorKey, ev.change.kind, labelNorm);
		const isBi = srcNorm !== tgtNorm && (ev.explicitBi || relCandidateKeySet.has(reverseKey));

		if (!isBi) {
			const groupKey = `${srcNorm}::${ev.anchorKey}`;
			let group = unidirRelGroups.get(groupKey);
			if (!group) {
				group = {
					loreEntry: ev.sourceEntry,
					loreName: ev.sourceName,
					loreType: ev.sourceType,
					nodeIdx: ev.anchor.nodeIdx,
					...(ev.anchor.beforeItemIndex !== undefined ? { beforeItemIndex: ev.anchor.beforeItemIndex } : {}),
					changes: [],
					sourceIndices: [],
					important: false,
					maxEndIdx: -1
				};
				unidirRelGroups.set(groupKey, group);
			}
			group.changes.push(ev.change);
			if (!group.sourceIndices.includes(ev.docOrder)) {
				group.sourceIndices.push(ev.docOrder);
			}
			if (ev.important) {
				group.important = true;
			}
			if (ev.endInfo?.endNodeLabel && (ev.endInfo.endIdx ?? -1) > group.maxEndIdx && (ev.endInfo.endIdx ?? -1) !== ev.anchor.nodeIdx) {
				group.endNodeLabel = ev.endInfo.endNodeLabel;
				group.endNodeId = ev.endInfo.endNodeId;
				group.maxEndIdx = ev.endInfo.endIdx ?? -1;
			}
			continue;
		}

		const [firstNorm, secondNorm] = srcNorm < tgtNorm ? [srcNorm, tgtNorm] : [tgtNorm, srcNorm];
		const pairKey = `${firstNorm}::${secondNorm}::${ev.anchorKey}`;
		let biGroup = bidirRelGroups.get(pairKey);
		if (!biGroup) {
			const resolvedPeer = entryByNormName.get(tgtNorm);
			biGroup = {
				primaryEntry: ev.sourceEntry,
				primaryName: ev.sourceName,
				primaryType: ev.sourceType,
				secondaryName: resolvedPeer?.snapshot.name || ev.targetName,
				...(resolvedPeer ? { secondaryEntry: resolvedPeer.entry } : {}),
				nodeIdx: ev.anchor.nodeIdx,
				...(ev.anchor.beforeItemIndex !== undefined ? { beforeItemIndex: ev.anchor.beforeItemIndex } : {}),
				changes: [],
				changeIndexByKey: new Map<string, number>(),
				primarySourceIndices: [],
				secondarySourceIndices: [],
				important: false,
				maxEndIdx: -1
			};
			bidirRelGroups.set(pairKey, biGroup);
		}

		const isPrimarySide = srcNorm === normalizeLookupName(biGroup.primaryName);
		if (isPrimarySide) {
			if (!biGroup.primarySourceIndices.includes(ev.docOrder)) {
				biGroup.primarySourceIndices.push(ev.docOrder);
			}
		} else {
			if (!biGroup.secondaryEntry) {
				biGroup.secondaryEntry = ev.sourceEntry;
				biGroup.secondaryName = ev.sourceName;
			}
			if (!biGroup.secondarySourceIndices.includes(ev.docOrder)) {
				biGroup.secondarySourceIndices.push(ev.docOrder);
			}
		}

		const dedupeKey = `${ev.change.kind}|${labelNorm}`;
		const existingIdx = biGroup.changeIndexByKey.get(dedupeKey);
		if (existingIdx !== undefined) {
			const existingChange = biGroup.changes[existingIdx];
			if (!existingChange.fromValue && ev.change.fromValue) {
				existingChange.fromValue = ev.change.fromValue;
				existingChange.summary = ev.change.summary;
			}
			existingChange.bidirectional = true;
		} else {
			biGroup.changeIndexByKey.set(dedupeKey, biGroup.changes.length);
			biGroup.changes.push({
				...ev.change,
				bidirectional: true
			});
		}

		if (ev.important) {
			biGroup.important = true;
		}
		if (ev.endInfo?.endNodeLabel && (ev.endInfo.endIdx ?? -1) > biGroup.maxEndIdx && (ev.endInfo.endIdx ?? -1) !== ev.anchor.nodeIdx) {
			biGroup.endNodeLabel = ev.endInfo.endNodeLabel;
			biGroup.endNodeId = ev.endInfo.endNodeId;
			biGroup.maxEndIdx = ev.endInfo.endIdx ?? -1;
		}
	}

	for (const group of unidirRelGroups.values()) {
		if (group.changes.length === 0) continue;
		pushCard(group.nodeIdx, {
			loreEntry: group.loreEntry,
			loreName: group.loreName,
			loreType: group.loreType,
			startNodeIndex: group.nodeIdx,
			...(group.beforeItemIndex !== undefined ? { beforeItemIndex: group.beforeItemIndex } : {}),
			...(group.endNodeLabel ? { endNodeLabel: group.endNodeLabel } : {}),
			...(group.endNodeId ? { endNodeId: group.endNodeId } : {}),
			targetTab: 'relations',
			...(group.important ? { important: true } : {}),
			sourceIndices: group.sourceIndices,
			changes: group.changes
		});
	}

	for (const biGroup of bidirRelGroups.values()) {
		if (biGroup.changes.length === 0) continue;
		pushCard(biGroup.nodeIdx, {
			loreEntry: biGroup.primaryEntry,
			loreName: biGroup.primaryName,
			loreType: biGroup.primaryType,
			associatedLoreNames: [biGroup.primaryName, biGroup.secondaryName],
			isBidirectional: true,
			...(biGroup.secondaryEntry ? { secondaryLoreEntry: biGroup.secondaryEntry } : {}),
			...(biGroup.secondarySourceIndices.length > 0 ? { secondarySourceIndices: biGroup.secondarySourceIndices } : {}),
			startNodeIndex: biGroup.nodeIdx,
			...(biGroup.beforeItemIndex !== undefined ? { beforeItemIndex: biGroup.beforeItemIndex } : {}),
			...(biGroup.endNodeLabel ? { endNodeLabel: biGroup.endNodeLabel } : {}),
			...(biGroup.endNodeId ? { endNodeId: biGroup.endNodeId } : {}),
			targetTab: 'relations',
			...(biGroup.important ? { important: true } : {}),
			sourceIndices: biGroup.primarySourceIndices,
			changes: biGroup.changes
		});
	}

	return result;
}

/**
 * Collects chapter-specific exit and evolution/relation change markers for appearance statistics.
 * Only inspects entries directly bound to a chapter (`chapter` or `chapter_range`), not timeline nodes.
 */
export function collectLoreChapterMarkers(snapshot: Pick<LoreSnapshot, 'body' | 'relations' | 'evolutions' | 'exit'>): LoreChapterMarkerSummary {
	const byChapterName = new Map<string, LoreChapterEventMarker>();
	const exited = Boolean(snapshot.exit?.exited);

	const getOrCreateMarker = (rawChapter: string): LoreChapterEventMarker | null => {
		const norm = normalizeLookupName(rawChapter);
		if (!norm) return null;
		let marker = byChapterName.get(norm);
		if (!marker) {
			marker = { isExit: false, changes: [] };
			byChapterName.set(norm, marker);
		}
		return marker;
	};

	const isDirectChapterScope = (scope?: LoreScopeBinding): scope is LoreScopeBinding =>
		Boolean(scope && (scope.kind === 'chapter' || scope.kind === 'chapter_range') && scope.start?.trim());

	const exitScope = snapshot.exit?.scope;
	let exitScopeLabel: string | undefined;
	if (exited && exitScope) {
		if (isDirectChapterScope(exitScope) && exitScope.start) {
			const marker = getOrCreateMarker(exitScope.start);
			if (marker) marker.isExit = true;
		} else if (isBoundScope(exitScope)) {
			const label = formatScopeDisplayLabel(exitScope);
			if (label) exitScopeLabel = label;
		}
	}

	// Attribute evolutions grouped by key
	const baseAttrs = extractBaseAttributesFromBody(snapshot.body || '');
	const attrSeqMap = new Map<string, Array<{ key: string; value: string; removed?: boolean; scope?: LoreScopeBinding }>>();
	for (const stage of snapshot.evolutions ?? []) {
		for (const attr of stage.attributes) {
			const key = attr.key.trim();
			if (!key) continue;
			const norm = key.toLowerCase();
			const list = attrSeqMap.get(norm) || [];
			list.push({ key, value: attr.value.trim(), removed: attr.removed, scope: stage.scope });
			attrSeqMap.set(norm, list);
		}
	}

	for (const [normKey, seq] of attrSeqMap.entries()) {
		let prevVal = baseAttrs.get(normKey)?.value;
		for (const step of seq) {
			if (isDirectChapterScope(step.scope)) {
				const marker = getOrCreateMarker(step.scope.start!);
				if (marker) {
					if (step.removed) {
						marker.changes.push(`~~${step.key}~~`);
					} else if (prevVal !== undefined && prevVal !== '' && prevVal !== step.value) {
						marker.changes.push(`${step.key}：${prevVal} › ${step.value}`);
					} else {
						marker.changes.push(`${step.key}：${step.value}`);
					}
				}
			}
			prevVal = step.removed ? undefined : step.value;
		}
	}

	// Relation changes grouped by target
	const relSeqMap = new Map<string, LoreRelationItem[]>();
	for (const rel of snapshot.relations ?? []) {
		const normTarget = rel.target.trim().toLowerCase();
		if (!normTarget) continue;
		const list = relSeqMap.get(normTarget) || [];
		list.push(rel);
		relSeqMap.set(normTarget, list);
	}

	for (const seq of relSeqMap.values()) {
		let prevLabel: string | undefined;
		for (const rel of seq) {
			if (rel.removed && isDirectChapterScope(rel.removedAt)) {
				if (isDirectChapterScope(rel.scope)) {
					const startMarker = getOrCreateMarker(rel.scope.start!);
					if (startMarker) {
						const summary = prevLabel && prevLabel !== rel.label
							? `${prevLabel} › ${rel.label}：${rel.target}`
							: `${rel.label}：${rel.target}`;
						startMarker.changes.push(summary);
					}
				}
				const endMarker = getOrCreateMarker(rel.removedAt.start!);
				if (endMarker) {
					endMarker.changes.push(`~~${rel.label}：${rel.target}~~`);
				}
				prevLabel = undefined;
				continue;
			}

			if (isDirectChapterScope(rel.scope)) {
				const marker = getOrCreateMarker(rel.scope.start!);
				if (marker) {
					if (rel.removed) {
						marker.changes.push(`~~${rel.label}：${rel.target}~~`);
					} else if (prevLabel && prevLabel !== rel.label) {
						marker.changes.push(`${prevLabel} › ${rel.label}：${rel.target}`);
					} else {
						marker.changes.push(`${rel.label}：${rel.target}`);
					}
				}
			}

			prevLabel = rel.removed ? undefined : rel.label;
		}
	}

	return { exited, ...(exitScopeLabel ? { exitScopeLabel } : {}), byChapterName };
}
