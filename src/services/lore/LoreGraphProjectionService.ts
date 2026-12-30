import type { TFile } from 'obsidian';
import type { GraphData, GraphEdge, GraphNode } from '../RelationGraphManager';
import {
	formatScopeDisplayLabel,
	isBoundScope,
	type LoreExitInfo,
	type LoreRelationItem,
	type LoreScopeBinding
} from './LoreEvolutionModel';
import {
	resolveEffectiveLoreState,
	resolveScopeInterval,
	type EffectiveLoreState,
	type LoreProgressContext,
	type LoreRelationTimelineEntry
} from './LoreEvolutionService';

export type GraphTimeMode = 'initial' | 'current' | 'latest' | 'milestone';

export type GraphCategoryShape =
	| 'circle'
	| 'rounded-rect'
	| 'diamond'
	| 'triangle'
	| 'hexagon'
	| 'inverted-triangle'
	| 'plus'
	| 'spark';

export const GRAPH_CATEGORY_SHAPES: readonly GraphCategoryShape[] = [
	'circle',
	'rounded-rect',
	'diamond',
	'triangle',
	'hexagon',
	'inverted-triangle',
	'plus',
	'spark'
];

const GRAPH_CATEGORY_SHAPE_SET: ReadonlySet<string> = new Set(GRAPH_CATEGORY_SHAPES);

export function isGraphCategoryShape(val: unknown): val is GraphCategoryShape {
	return typeof val === 'string' && GRAPH_CATEGORY_SHAPE_SET.has(val);
}

export function getNextCategoryShape(shape: GraphCategoryShape): GraphCategoryShape {
	const idx = GRAPH_CATEGORY_SHAPES.indexOf(shape);
	return GRAPH_CATEGORY_SHAPES[(idx + 1) % GRAPH_CATEGORY_SHAPES.length];
}

export type GraphEdgeDiffStatus = 'normal' | 'changed' | 'removed_now';

export interface GraphMilestone {
	id: string;
	targetIdx: number;
	kind: 'chapter' | 'volume' | 'timeline';
	label: string;
	evolutionCount: number;
	important: boolean;
}

export interface GraphFilterState {
	timeMode: GraphTimeMode;
	milestoneId: string | null;
	/** null means all categories selected */
	selectedCategories: string[] | null;
	/** null means all types selected */
	selectedTypes: string[] | null;
	hideUnappeared: boolean;
	hideExited: boolean;
	importantOnly: boolean;
	hideIsolated: boolean;
	showMentions: boolean;
}

export interface RawGraphNodeRecord {
	id: string;
	file: TFile;
	sourcePath: string;
	heading: string;
	categoryKey: string;
	categoryLabel: string;
	shape: GraphCategoryShape;
	nodeType?: string;
	isProtagonist?: boolean;
	important?: boolean;
	aliases?: string[];
	relations: LoreRelationItem[];
	exit?: LoreExitInfo;
	firstAppearanceIdx: number | null;
	appearanceCount: number;
	mentionTargets: string[];
	/** Preserves original object identity for legacy buildGraphData callers */
	originalNode?: GraphNode;
}

export interface GraphCategoryOption {
	key: string;
	label: string;
	shape: GraphCategoryShape;
}

export interface GraphDataset {
	bookPath: string;
	nodes: RawGraphNodeRecord[];
	categories: GraphCategoryOption[];
	types: string[];
	milestones: GraphMilestone[];
	progressCtx?: LoreProgressContext;
	currentChapterIdx: number | null;
	currentChapterLabel: string | null;
	latestChapterIdx: number;
	latestChapterLabel: string | null;
	hasChapters: boolean;
}

export interface ProjectedGraphResult {
	graphData: GraphData;
	targetIdx: number;
	effectiveTimeMode: GraphTimeMode;
	currentFallbackToLatest: boolean;
	activeChapterLabel?: string | null;
	activeMilestone: GraphMilestone | null;
	totalNodeCount: number;
	visibleNodeCount: number;
	changedEdgeCount: number;
	removedEdgeCount: number;
	exitedNowCount: number;
}

export function resolveCategoryShape(_categoryLabel: string, fallbackIndex: number): GraphCategoryShape {
	return GRAPH_CATEGORY_SHAPES[Math.abs(fallbackIndex) % GRAPH_CATEGORY_SHAPES.length];
}

export function resolveLoreFileCategory(params: {
	filePath: string;
	basename: string;
	parentName?: string;
	hasLevel2Headings: boolean;
	loreFolderPath?: string;
	loreCandidates?: ReadonlySet<string>;
	seriesCandidates?: ReadonlySet<string>;
}): { key: string; label: string } {
	const {
		filePath,
		basename,
		parentName,
		hasLevel2Headings,
		loreFolderPath,
		loreCandidates,
		seriesCandidates
	} = params;

	const normPath = filePath.replace(/^\/+|\/+$/g, '');
	const normLoreRoot = (loreFolderPath ?? '').replace(/^\/+|\/+$/g, '');
	let relParts: string[] | null = null;

	if (normLoreRoot && normPath.startsWith(`${normLoreRoot}/`)) {
		relParts = normPath.slice(normLoreRoot.length + 1).split('/').filter(Boolean);
		if (relParts.length > 1 && seriesCandidates?.has(relParts[0])) {
			relParts = relParts.slice(1);
		}
	} else if (loreCandidates && loreCandidates.size > 0) {
		const segs = normPath.split('/').filter(Boolean);
		for (let i = 0; i <= segs.length - 2; i++) {
			if (!loreCandidates.has(segs[i])) continue;
			if (i + 1 < segs.length - 1 && seriesCandidates?.has(segs[i + 1])) {
				relParts = segs.slice(i + 2);
			} else {
				relParts = segs.slice(i + 1);
			}
			break;
		}
	}

	if (relParts && relParts.length > 0) {
		if (relParts.length > 1) {
			return { key: `dir:${relParts[0]}`, label: relParts[0] };
		}
		const base = relParts[0].replace(/\.md$/i, '') || basename;
		return { key: `file:${base}`, label: base };
	}

	if (!hasLevel2Headings) {
		const segs = normPath.split('/').filter(Boolean);
		const parent = parentName?.trim() || (segs.length >= 2 ? segs[segs.length - 2] : '');
		if (parent) {
			return { key: `dir:${parent}`, label: parent };
		}
	}

	return { key: `file:${basename}`, label: basename };
}

export function assignCategoryShapes(
	categories: readonly { key: string; label: string; shape?: GraphCategoryShape }[],
	persistedShapes?: Readonly<Record<string, GraphCategoryShape>>
): { categories: GraphCategoryOption[]; shapeMap: Record<string, GraphCategoryShape>; changed: boolean } {
	const shapeMap: Record<string, GraphCategoryShape> = {};
	let changed = false;

	if (persistedShapes) {
		for (const [key, val] of Object.entries(persistedShapes)) {
			if (isGraphCategoryShape(val)) {
				shapeMap[key] = val;
			}
		}
	}

	const used = new Set<GraphCategoryShape>();
	for (const cat of categories) {
		const existing = shapeMap[cat.key];
		if (existing) {
			used.add(existing);
		}
	}

	categories.forEach((cat, idx) => {
		if (shapeMap[cat.key]) return;
		const unused = GRAPH_CATEGORY_SHAPES.find(s => !used.has(s));
		const chosen = unused ?? GRAPH_CATEGORY_SHAPES[idx % GRAPH_CATEGORY_SHAPES.length];
		shapeMap[cat.key] = chosen;
		used.add(chosen);
		changed = true;
	});

	return {
		categories: categories.map(cat => ({
			key: cat.key,
			label: cat.label,
			shape: shapeMap[cat.key]
		})),
		shapeMap,
		changed
	};
}

function scopeKindToMilestoneKind(scope: LoreScopeBinding): 'chapter' | 'volume' | 'timeline' {
	if (scope.kind === 'timeline' || scope.kind === 'timeline_range') return 'timeline';
	if (scope.kind === 'volume') return 'volume';
	return 'chapter';
}

function formatMilestonePointLabel(scope: LoreScopeBinding, kind: 'chapter' | 'volume' | 'timeline'): string {
	const rawStart = scope.start?.trim();
	if (rawStart) {
		return rawStart;
	}
	const fallback = formatScopeDisplayLabel(scope);
	if (fallback) return fallback;
	return kind === 'timeline' ? 'Timeline' : (kind === 'volume' ? 'Volume' : 'Chapter');
}

function milestoneKindOrder(kind: 'chapter' | 'volume' | 'timeline'): number {
	if (kind === 'timeline') return 0;
	if (kind === 'volume') return 1;
	return 2;
}

/**
 * Collects discrete relation/exit evolution milestones ordered by book progress.
 * Index 0 is included only when there is an explicit removal or exit event at index 0,
 * because the baseline `initial` view already evaluates at index 0.
 */
export function collectGraphMilestones(
	nodes: readonly RawGraphNodeRecord[],
	ctx?: LoreProgressContext
): GraphMilestone[] {
	if (!ctx) return [];
	const byKey = new Map<string, GraphMilestone>();

	const registerPoint = (
		scope: LoreScopeBinding | undefined,
		important: boolean,
		allowZero: boolean
	): void => {
		if (!isBoundScope(scope)) return;
		const interval = resolveScopeInterval(scope, ctx);
		if (!interval || !Number.isFinite(interval.startIdx)) return;
		if (interval.startIdx < 0) return;
		if (interval.startIdx === 0 && !allowZero) return;

		const kind = scopeKindToMilestoneKind(scope);
		const label = formatMilestonePointLabel(scope, kind);
		const key = `${interval.startIdx}:${label}`;
		const existing = byKey.get(key);
		if (existing) {
			existing.evolutionCount += 1;
			if (important) existing.important = true;
			if (milestoneKindOrder(kind) < milestoneKindOrder(existing.kind)) {
				existing.kind = kind;
			}
		} else {
			byKey.set(key, {
				id: key,
				targetIdx: interval.startIdx,
				kind,
				label,
				evolutionCount: 1,
				important
			});
		}
	};

	for (const node of nodes) {
		for (const rel of node.relations) {
			if (rel.scope && isBoundScope(rel.scope)) {
				registerPoint(rel.scope, Boolean(rel.important), Boolean(rel.removed && !isBoundScope(rel.removedAt)));
			}
			if (rel.removed && rel.removedAt && isBoundScope(rel.removedAt)) {
				registerPoint(rel.removedAt, Boolean(rel.important), true);
			}
		}
		if (node.exit?.exited && node.exit.scope && isBoundScope(node.exit.scope)) {
			registerPoint(node.exit.scope, Boolean(node.exit.important), true);
		}
	}

	return Array.from(byKey.values()).sort((a, b) => {
		if (a.targetIdx !== b.targetIdx) return a.targetIdx - b.targetIdx;
		const kindDiff = milestoneKindOrder(a.kind) - milestoneKindOrder(b.kind);
		if (kindDiff !== 0) return kindDiff;
		return a.label.localeCompare(b.label);
	});
}

function findPrevRelationLabel(
	history: readonly LoreRelationTimelineEntry[] | undefined,
	currentLabel: string
): string | undefined {
	if (!history || history.length < 2) return undefined;
	const idx = history.findIndex(entry => entry.label === currentLabel && !entry.removed);
	const searchFrom = idx > 0 ? idx - 1 : history.length - 2;
	for (let i = searchFrom; i >= 0; i--) {
		const candidate = history[i];
		if (candidate && candidate.label && candidate.label !== currentLabel) {
			return candidate.label;
		}
	}
	return undefined;
}

export function buildEdgeIdentityKey(edge: Pick<GraphEdge, 'source' | 'target' | 'label'>): string {
	return `${edge.source}→${edge.target}|${edge.label}`;
}

export function projectGraphSnapshot(
	dataset: GraphDataset,
	filter: GraphFilterState,
	options?: { mentionLabel?: string }
): ProjectedGraphResult {
	const hasAnyCoordinate = Boolean(
		dataset.progressCtx && (
			dataset.progressCtx.orderedChapters.length > 0 ||
			dataset.progressCtx.timelineNodes.length > 0
		)
	);

	let effectiveTimeMode: GraphTimeMode = filter.timeMode;
	let currentFallbackToLatest = false;
	let activeChapterLabel: string | null = null;
	let activeMilestone: GraphMilestone | null = null;
	let resolveMode: 'latest' | 'chapter' = 'latest';
	let targetIdx = dataset.latestChapterIdx;

	if (filter.timeMode === 'initial') {
		resolveMode = 'chapter';
		targetIdx = hasAnyCoordinate ? 0 : -1;
	} else if (filter.timeMode === 'current') {
		if (dataset.currentChapterIdx !== null) {
			resolveMode = 'chapter';
			targetIdx = dataset.currentChapterIdx;
			activeChapterLabel =
				dataset.progressCtx?.orderedChapters[dataset.currentChapterIdx]?.basename ??
				dataset.currentChapterLabel;
		} else {
			currentFallbackToLatest = true;
			resolveMode = 'latest';
			targetIdx = dataset.latestChapterIdx;
		}
	} else if (filter.timeMode === 'milestone') {
		const matched = filter.milestoneId
			? dataset.milestones.find(m => m.id === filter.milestoneId) ?? null
			: null;
		if (matched) {
			activeMilestone = matched;
			resolveMode = 'chapter';
			targetIdx = matched.targetIdx;
		} else {
			effectiveTimeMode = 'latest';
			resolveMode = 'latest';
			targetIdx = dataset.latestChapterIdx;
		}
	} else {
		resolveMode = 'latest';
		targetIdx = dataset.latestChapterIdx;
	}

	const isDiffMode =
		(effectiveTimeMode === 'current' && !currentFallbackToLatest) ||
		effectiveTimeMode === 'milestone';

	const selectedCategorySet = filter.selectedCategories !== null
		? new Set(filter.selectedCategories)
		: null;
	const selectedTypeSet = filter.selectedTypes !== null
		? new Set(filter.selectedTypes)
		: null;
	const filterByType = selectedTypeSet !== null && selectedTypeSet.size < dataset.types.length;

	const visibleNodeMap = new Map<string, GraphNode>();
	const visibleRecords: RawGraphNodeRecord[] = [];
	const candidateNodes: GraphNode[] = [];
	let exitedNowCount = 0;

	for (const rec of dataset.nodes) {
		if (selectedCategorySet !== null && !selectedCategorySet.has(rec.categoryKey)) {
			continue;
		}
		if (filterByType) {
			const nodeType = rec.nodeType?.trim() || '';
			if (!selectedTypeSet.has(nodeType)) {
				continue;
			}
		}
		if (filter.importantOnly && !rec.important) {
			continue;
		}
		// Strict per-node unappeared filtering when chapters exist
		if (filter.hideUnappeared && dataset.hasChapters) {
			if (targetIdx < 0) {
				if (rec.firstAppearanceIdx === null) continue;
			} else if (rec.firstAppearanceIdx === null || rec.firstAppearanceIdx > targetIdx) {
				continue;
			}
		}

		let isExited = false;
		let exitedAtNode = false;
		if (rec.exit?.exited) {
			if (isBoundScope(rec.exit.scope)) {
				const exitInterval = resolveScopeInterval(rec.exit.scope, dataset.progressCtx);
				if (exitInterval && Number.isFinite(exitInterval.startIdx)) {
					isExited = targetIdx >= exitInterval.startIdx;
					exitedAtNode = isDiffMode && targetIdx === exitInterval.startIdx;
				}
			} else {
				isExited = resolveMode === 'latest';
			}
		}

		if (filter.hideExited && isExited) {
			continue;
		}
		if (exitedAtNode) {
			exitedNowCount += 1;
		}

		const graphNode: GraphNode = rec.originalNode
			? Object.assign(rec.originalNode, {
				categoryKey: rec.categoryKey,
				categoryLabel: rec.categoryLabel,
				shape: rec.shape,
				important: rec.important,
				isExited,
				exitedAtNode,
				appearanceCount: rec.appearanceCount
			})
			: {
				id: rec.id,
				file: rec.file,
				sourcePath: rec.sourcePath,
				heading: rec.heading,
				x: 0,
				y: 0,
				vx: 0,
				vy: 0,
				pinned: false,
				isProtagonist: rec.isProtagonist,
				nodeType: rec.nodeType,
				aliases: rec.aliases,
				categoryKey: rec.categoryKey,
				categoryLabel: rec.categoryLabel,
				shape: rec.shape,
				important: rec.important,
				isExited,
				exitedAtNode,
				appearanceCount: rec.appearanceCount
			};
		candidateNodes.push(graphNode);
		visibleRecords.push(rec);
		visibleNodeMap.set(rec.id, graphNode);
	}

	const allEdges: GraphEdge[] = [];
	const directedPairs = new Set<string>();
	const uniqueExplicitEdges = new Set<string>();
	const effectiveByNodeId = new Map<string, EffectiveLoreState>();
	let changedEdgeCount = 0;
	let removedEdgeCount = 0;

	for (const rec of visibleRecords) {
		if (rec.relations.length === 0) continue;

		const effective = resolveEffectiveLoreState({
			baseBody: '',
			relations: rec.relations,
			evolutions: [],
			mode: resolveMode,
			targetIndex: targetIdx,
			ctx: dataset.progressCtx
		});
		effectiveByNodeId.set(rec.id, effective);

		for (const rel of effective.effectiveRelations) {
			if (!visibleNodeMap.has(rel.target) || rel.target === rec.id) continue;
			const pairKey = `${rec.id}→${rel.target}`;
			const uniqueKey = `${pairKey}|${rel.label}`;
			if (uniqueExplicitEdges.has(uniqueKey)) continue;

			const history = effective.relationTimelines.get(rel.target.trim().toLowerCase());
			const isChangedNow = isDiffMode && Boolean(rel.changedAtCurrentChapter);
			const prevLabel = isChangedNow ? findPrevRelationLabel(history, rel.label) : undefined;
			if (isChangedNow) changedEdgeCount += 1;

			uniqueExplicitEdges.add(uniqueKey);
			directedPairs.add(pairKey);
			allEdges.push({
				source: rec.id,
				target: rel.target,
				label: rel.label,
				type: 'explicit',
				...(isChangedNow ? { diffStatus: 'changed' as const } : {}),
				...(prevLabel ? { prevLabel } : {}),
				...(history && history.length > 0 ? { evolutionHistory: history } : {}),
				...(rel.bidirectional ? { isBidirectional: true } : {})
			});
		}

		// Show relations that were explicitly removed at this exact node in diff modes
		if (isDiffMode) {
			for (const rel of rec.relations) {
				if (!rel.removed) continue;
				if (!visibleNodeMap.has(rel.target) || rel.target === rec.id) continue;
				const removalScope = isBoundScope(rel.removedAt)
					? rel.removedAt
					: (isBoundScope(rel.scope) ? rel.scope : undefined);
				if (!removalScope) continue;
				const removalInterval = resolveScopeInterval(removalScope, dataset.progressCtx, {
					singlePointPersistent: true
				});
				if (!removalInterval || !Number.isFinite(removalInterval.startIdx) || removalInterval.startIdx !== targetIdx) {
					continue;
				}
				const pairKey = `${rec.id}→${rel.target}`;
				const uniqueKey = `${pairKey}|${rel.label}`;
				if (uniqueExplicitEdges.has(uniqueKey)) continue;

				const history = effective.relationTimelines.get(rel.target.trim().toLowerCase());
				uniqueExplicitEdges.add(uniqueKey);
				directedPairs.add(pairKey);
				removedEdgeCount += 1;
				allEdges.push({
					source: rec.id,
					target: rel.target,
					label: rel.label,
					type: 'explicit',
					diffStatus: 'removed_now',
					...(history && history.length > 0 ? { evolutionHistory: history } : {}),
					...(rel.bidirectional ? { isBidirectional: true } : {})
				});
			}
		}
	}

	// Detect bidirectional edges (explicit wn-bi or legacy matching reverse edge with same label)
	// and attach reverse-side evolution history for the graph popover.
	const explicitByDirectedLabel = new Set<string>();
	for (const edge of allEdges) {
		if (edge.type === 'explicit') {
			explicitByDirectedLabel.add(`${edge.source}→${edge.target}|${edge.label}`);
		}
	}
	for (const edge of allEdges) {
		if (edge.type !== 'explicit') continue;
		const reverseKey = `${edge.target}→${edge.source}|${edge.label}`;
		if (explicitByDirectedLabel.has(reverseKey)) {
			edge.isBidirectional = true;
		}
		if (edge.isBidirectional) {
			const reverseEffective = effectiveByNodeId.get(edge.target);
			const reverseHistory = reverseEffective?.relationTimelines.get(edge.source.trim().toLowerCase());
			if (reverseHistory && reverseHistory.length > 0) {
				edge.reverseEvolutionHistory = reverseHistory;
			}
		}
	}

	if (filter.showMentions) {
		const mentionLabel = options?.mentionLabel ?? 'mention';
		for (const rec of visibleRecords) {
			for (const targetId of rec.mentionTargets) {
				if (targetId === rec.id || !visibleNodeMap.has(targetId)) continue;
				const pairKey = `${rec.id}→${targetId}`;
				if (directedPairs.has(pairKey)) continue;
				directedPairs.add(pairKey);
				allEdges.push({
					source: rec.id,
					target: targetId,
					label: mentionLabel,
					type: 'mention'
				});
			}
		}
	}

	let finalNodes = candidateNodes;
	if (filter.hideIsolated) {
		const connected = new Set<string>();
		for (const edge of allEdges) {
			connected.add(edge.source);
			connected.add(edge.target);
		}
		finalNodes = candidateNodes.filter(node => connected.has(node.id));
	}

	return {
		graphData: {
			nodes: finalNodes,
			edges: allEdges
		},
		targetIdx,
		effectiveTimeMode,
		currentFallbackToLatest,
		activeChapterLabel,
		activeMilestone,
		totalNodeCount: dataset.nodes.length,
		visibleNodeCount: finalNodes.length,
		changedEdgeCount,
		removedEdgeCount,
		exitedNowCount
	};
}
