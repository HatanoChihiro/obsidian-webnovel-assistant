import type { GraphNode, GraphEdge, GraphData } from '../../services/RelationGraphManager';
import type { GraphCategoryShape } from '../../services/lore/LoreGraphProjectionService';
import { getTimelineTypeThemeColors } from '../../utils/timelineColors';
import { t } from '../../i18n';

export type GraphMarkerStyle = 'ring' | 'dot' | 'arrow' | 'star' | 'heart' | 'none';
export type GraphImportantBadgeStyle = 'dot' | 'star' | 'heart';


export interface ThemeColors {
	isDark: boolean;
	accent: string;
	textNormal: string;
	textMuted: string;
	textFaint: string;
	bgPrimary: string;
	graphNode: string;
	graphLine: string;
	graphText: string;
	graphNodeFocused: string;
	protagonistOverlay: string;
	protagonistOverlayHover: string;
	protagonistShadow: string;
	protagonistTypeColor?: string;
	mentionLineColor: string;
	mentionTextColor: string;
	mentionBorderColor: string;
	mentionLineDash: number[];
	mentionLabelDash: number[];
	typePalette: string[];

	// 连线与端点样式配置（可由 CSS 变量覆盖）
	lineGradientStartAlpha: number;
	lineGradientEndAlpha: number;
	lineBidiMidAlpha: number;
	nodeGap: number;
	sourceMarker: GraphMarkerStyle;
	targetMarker: GraphMarkerStyle;
	sourceMarkerRadius: number;
	targetMarkerRadius: number;
	arrowLength: number;
	arrowAngleDeg: number;
	curveOffset: number;
	lineWidth: number;

	// 节点几何尺寸配置（可由 CSS 变量覆盖）
	nodeRadius: number;
	nodeHighlightRadius: number;
	nodeShadowBlurSelected: number;
	nodeShadowBlurHover: number;
	nodeFontSize: number;

	// 标签排版样式配置（可由 CSS 变量覆盖）
	labelFontSize: number;
	labelPaddingX: number;
	labelPaddingY: number;
	labelGap: number;
	fontFamily: string;

	// 聚焦流光光束样式配置（可由 CSS 变量覆盖）
	pulseColor: string;
	pulsePeriodMs: number;
	pulseTrailRatio: number;
	pulseGlowAlpha: number;
	pulseCoreAlpha: number;
	pulseGlowRatio: number;

	// 节点演变对比样式
	diffChangedColor?: string;
	diffRemovedColor?: string;
	importantBadgeColor?: string;
	importantBadgeStyle?: GraphImportantBadgeStyle;
	exitedRingColor?: string;
	exitedNodeAlpha?: number;

	// 可塑造性主题扩展（描边、字重、胶囊标签、线型虚线）
	nodeStrokeWidth?: number;
	nodeStrokeColor?: string;
	nodeHighlightStrokeColor?: string;
	nodeFontWeight?: string;
	nodeTextStrokeWidth?: number;
	nodeTextStrokeColor?: string;
	labelRadius?: number;
	labelBg?: string;
	labelBorderWidth?: number;
	labelFontWeight?: string;
	lineDash?: number[];
}

export const GRAPH_STYLE_DEFAULTS = {
	NODE_RADIUS: 3.5,
	NODE_HIGHLIGHT_RADIUS: 5.5,
	NODE_GAP: 3.5,
	START_DOT_RADIUS: 1.0,
	END_RING_RADIUS: 1.0,
	SOURCE_MARKER: 'ring' as GraphMarkerStyle,
	TARGET_MARKER: 'dot' as GraphMarkerStyle,
	ARROW_LENGTH: 2.6,
	ARROW_ANGLE_DEG: 26,
	LINE_GRADIENT_START_ALPHA: 0.25,
	LINE_GRADIENT_END_ALPHA: 0.95,
	LINE_BIDI_MID_ALPHA: 0.45,
	PULSE_PERIOD_MS: 2200,
	PULSE_TRAIL_RATIO: 0.35,
	PULSE_GLOW_ALPHA: 0.35,
	PULSE_CORE_ALPHA: 0.95,
	PULSE_GLOW_RATIO: 2.2,
	LABEL_FONT_SIZE: 6,
	NODE_FONT_SIZE: 10,
	LABEL_PADDING_X: 4,
	LABEL_PADDING_Y: 3,
	LABEL_GAP: 4,
	EXITED_NODE_ALPHA: 0.52,
	NODE_SHADOW_BLUR_SELECTED: 15,
	NODE_SHADOW_BLUR_HOVER: 10,
	CURVE_OFFSET: 20,
	LINE_WIDTH: 0.5,
	NODE_STROKE_WIDTH: 0,
	NODE_FONT_WEIGHT: '400',
	NODE_TEXT_STROKE_WIDTH: 0,
	LABEL_RADIUS: 0,
	LABEL_BORDER_WIDTH: 0.5,
	LABEL_FONT_WEIGHT: '400',
	IMPORTANT_BADGE_STYLE: 'dot' as GraphImportantBadgeStyle,
} as const;

export interface EdgeRenderTask {
	edge: GraphEdge;
	src: GraphNode;
	tgt: GraphNode;
	drawMode: string;
	offset: number;
	isHighlighted: boolean;
	isDimmed: boolean;
	isMention: boolean;
	showLabel: boolean;
	labelX: number;
	labelY: number;
	bgWidth: number;
	bgHeight: number;
	priority: number;
	isOverlapped: boolean;
}

export interface GraphRenderState {
	scale: number;
	panX: number;
	panY: number;
	selectedNode: GraphNode | null;
	hoveredNode: GraphNode | null;
	localFocusNode: GraphNode | null;
	edgeDrawModeMap: Map<GraphEdge, 'hide' | 'bidirectional'>;
	edgeOffsetMap: Map<GraphEdge, number>;
	combinedLabelMap: Map<GraphEdge, string>;
	graphData: GraphData;
	filterMatchNodeIds?: ReadonlySet<string>;
	animTime?: number;
	selectedEdgeKey?: string | null;
	lastEdgeTasks?: EdgeRenderTask[];
}

export class GraphRenderer {
	static readonly NODE_RADIUS = 3.5;
	static readonly NODE_HIGHLIGHT_RADIUS = 5.5;
	static readonly DPR = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;

	private static edgeCacheMap = new WeakMap<GraphData, { offsetMap: Map<GraphEdge, number>; drawModeMap: Map<GraphEdge, 'hide' | 'bidirectional'>; labelMap: Map<GraphEdge, string>; curveOffsetStep: number }>();

	private static edgeLayoutCache = new WeakMap<GraphData, {
		nodeCount: number;
		edgeCount: number;
		posHashA: number;
		posHashB: number;
		showLabelsGlobally: boolean;
		selectedNodeId: string | null;
		hoveredNodeId: string | null;
		selectedEdgeKey: string | null;
		filterMatchNodeIds: ReadonlySet<string> | undefined;
		filterMatchSize: number;
		edgeOffsetMap: Map<GraphEdge, number>;
		edgeDrawModeMap: Map<GraphEdge, 'hide' | 'bidirectional'>;
		combinedLabelMap: Map<GraphEdge, string>;
		fontSignature: string;
		labelWidths: Map<string, number>;
		edgeTasks: EdgeRenderTask[];
	}>();

	static buildEdgeOffsets(graphData: GraphData, state: GraphRenderState, curveOffsetStep: number = GRAPH_STYLE_DEFAULTS.CURVE_OFFSET, force: boolean = false): void {
		if (!graphData || !graphData.edges) return;

		// 拓扑结构缓存控制：当 graphData 缓存有效且不要求强制重建时，重用已知计算结果
		const cached = this.edgeCacheMap.get(graphData);
		if (!force && cached && cached.curveOffsetStep === curveOffsetStep) {
			state.edgeOffsetMap = cached.offsetMap;
			state.edgeDrawModeMap = cached.drawModeMap;
			state.combinedLabelMap = cached.labelMap;
			return;
		}

		state.edgeOffsetMap.clear();
		state.edgeDrawModeMap.clear();
		state.combinedLabelMap.clear();

		const pairMap = new Map<string, GraphEdge[]>();
		for (const edge of graphData.edges) {
			const id1 = edge.source < edge.target ? edge.source : edge.target;
			const id2 = edge.source < edge.target ? edge.target : edge.source;
			const key = `${id1}_${id2}`;
			if (!pairMap.has(key)) pairMap.set(key, []);
			pairMap.get(key)!.push(edge);
		}

		for (const edges of pairMap.values()) {
			const visualLines: GraphEdge[] = [];

			const forwards = edges.filter(e => e.source < e.target);
			const backwards = edges.filter(e => e.source > e.target);

			const forwardLabels = new Map<string, GraphEdge[]>();
			for (const e of forwards) {
				const k = `${e.label}|${e.type}`;
				if (!forwardLabels.has(k)) forwardLabels.set(k, []);
				forwardLabels.get(k)!.push(e);
			}

			const backwardLabels = new Map<string, GraphEdge[]>();
			for (const e of backwards) {
				const k = `${e.label}|${e.type}`;
				if (!backwardLabels.has(k)) backwardLabels.set(k, []);
				backwardLabels.get(k)!.push(e);
			}

			const bidirectionalKeys = new Set<string>();
			for (const k of forwardLabels.keys()) {
				if (backwardLabels.has(k)) {
					bidirectionalKeys.add(k);
				}
			}

			const addVisualLine = (group: GraphEdge[], mode: 'bidirectional' | 'normal') => {
				if (group.length === 0) return;

				let primary = group.find(e => e.type !== 'mention');
				if (!primary) primary = group[0];

				if (mode === 'bidirectional') {
					state.edgeDrawModeMap.set(primary, 'bidirectional');
				}

				const uniqueLabels = Array.from(new Set(group.map(e => e.label))).filter(Boolean);
				if (uniqueLabels.length > 0) {
					state.combinedLabelMap.set(primary, uniqueLabels.join('|'));
				}

				for (const e of group) {
					if (e !== primary) state.edgeDrawModeMap.set(e, 'hide');
				}

				visualLines.push(primary);
			};

			// 每组不同的关系（双向同名、正向、反向）各自绘制一条独立关系线，不合并为 label1|label2
			for (const k of bidirectionalKeys) {
				const group = [
					...(forwardLabels.get(k) || []),
					...(backwardLabels.get(k) || []),
				];
				addVisualLine(group, 'bidirectional');
			}
			for (const [k, group] of forwardLabels.entries()) {
				if (!bidirectionalKeys.has(k)) {
					addVisualLine(group, group.some(e => e.isBidirectional) ? 'bidirectional' : 'normal');
				}
			}
			for (const [k, group] of backwardLabels.entries()) {
				if (!bidirectionalKeys.has(k)) {
					addVisualLine(group, group.some(e => e.isBidirectional) ? 'bidirectional' : 'normal');
				}
			}

			if (visualLines.length === 1) {
				state.edgeOffsetMap.set(visualLines[0], 0);
			} else {
				const step = curveOffsetStep * 2;
				const baseOffset = -((visualLines.length - 1) * step) / 2;

				visualLines.forEach((edge, index) => {
					let offset = baseOffset + index * step;
					if (edge.source > edge.target) {
						offset = -offset;
					}
					state.edgeOffsetMap.set(edge, offset);
				});
			}
		}

		this.edgeCacheMap.set(graphData, {
			offsetMap: state.edgeOffsetMap,
			drawModeMap: state.edgeDrawModeMap,
			labelMap: state.combinedLabelMap,
			curveOffsetStep
		});
	}

	static render(
		ctx: CanvasRenderingContext2D,
		width: number,
		height: number,
		layout: GraphData,
		state: GraphRenderState,
		colors: ThemeColors,
		dpr?: number
	): void {
		const resolvedDpr = (typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0)
			? dpr
			: (ctx.canvas?.ownerDocument?.defaultView?.devicePixelRatio || GraphRenderer.DPR);
		ctx.clearRect(0, 0, width * resolvedDpr, height * resolvedDpr);

		ctx.save();
		ctx.scale(resolvedDpr, resolvedDpr);
		ctx.translate(width / 2 + state.panX, height / 2 + state.panY);
		ctx.scale(state.scale, state.scale);
		ctx.translate(-width / 2, -height / 2);

		state.graphData = layout;

		const edgeTasks = GraphRenderer.renderEdges(ctx, colors, state);
		state.lastEdgeTasks = edgeTasks;
		GraphRenderer.drawNodes(ctx, colors, edgeTasks, state);

		ctx.restore();
	}

	/**
	 * 计算适配容器尺寸并以主角（或图谱中心）为视觉中心的视口变换 (scale, panX, panY)
	 */
	static calculateProtagonistViewport(
		width: number,
		height: number,
		nodes: ReadonlyArray<GraphNode>,
		options?: { padding?: number }
	): { scale: number; panX: number; panY: number } {
		const nodeCount = nodes.length;
		if (nodeCount === 0 || width <= 0 || height <= 0) {
			return { scale: 1.0, panX: 0, panY: 0 };
		}

		let baseScale = 1.0;
		if (nodeCount <= 6) {
			baseScale = 2.2;
		} else if (nodeCount <= 12) {
			baseScale = 1.6;
		} else if (nodeCount <= 25) {
			baseScale = 1.2;
		}

		const protagonist = nodes.find(n =>
			n.isProtagonist || Boolean(n.nodeType && (n.nodeType.includes('主角') || n.nodeType.toLowerCase().includes('protagonist')))
		);

		let targetCenterX = width / 2;
		let targetCenterY = height / 2;

		if (protagonist) {
			targetCenterX = protagonist.x;
			targetCenterY = protagonist.y;
		} else {
			let minX = Infinity;
			let minY = Infinity;
			let maxX = -Infinity;
			let maxY = -Infinity;
			for (const node of nodes) {
				if (node.x < minX) minX = node.x;
				if (node.y < minY) minY = node.y;
				if (node.x > maxX) maxX = node.x;
				if (node.y > maxY) maxY = node.y;
			}
			if (minX !== Infinity && maxX !== -Infinity) {
				targetCenterX = (minX + maxX) / 2;
				targetCenterY = (minY + maxY) / 2;
			}
		}

		let maxDistX = 0;
		let maxDistY = 0;
		for (const node of nodes) {
			const dx = Math.abs(node.x - targetCenterX);
			const dy = Math.abs(node.y - targetCenterY);
			if (dx > maxDistX) maxDistX = dx;
			if (dy > maxDistY) maxDistY = dy;
		}

		const padding = options?.padding ?? 40;
		const availHalfW = Math.max(width / 2 - padding, 20);
		const availHalfH = Math.max(height / 2 - padding, 20);

		let fitScale = baseScale;
		if (maxDistX > 10) {
			fitScale = Math.min(fitScale, availHalfW / maxDistX);
		}
		if (maxDistY > 10) {
			fitScale = Math.min(fitScale, availHalfH / maxDistY);
		}
		const targetScale = Math.max(0.3, Math.min(baseScale, fitScale));

		const panX = targetScale * (width / 2 - targetCenterX);
		const panY = targetScale * (height / 2 - targetCenterY);

		return {
			scale: targetScale,
			panX,
			panY
		};
	}

	private static colorProbes = new WeakMap<HTMLElement, HTMLElement>();
	private static readonly colorProbeNodes = new Set<HTMLElement>();

	static cleanupColorProbes(): void {
		for (const probe of GraphRenderer.colorProbeNodes) {
			probe.remove();
		}
		GraphRenderer.colorProbeNodes.clear();
		GraphRenderer.colorProbes = new WeakMap<HTMLElement, HTMLElement>();
	}

	static releaseColorProbe(parent: HTMLElement | null | undefined): void {
		if (!parent) return;
		const probe = GraphRenderer.colorProbes.get(parent);
		if (probe) {
			probe.remove();
			GraphRenderer.colorProbeNodes.delete(probe);
			GraphRenderer.colorProbes.delete(parent);
		}
	}

	/**
	 * 将任意 CSS 颜色表达式（包括 var(--xxx)、color-mix(...)、HEX、RGB、HSL）通过 DOM 引擎安全解析为具体的 rgb/rgba 字符串
	 */
	static resolveCssColor(cssValue: string, el: HTMLElement | null, fallback: string): string {
		if (!cssValue || typeof cssValue !== 'string') return fallback;
		const trimmed = cssValue.trim();
		if (!trimmed) return fallback;

		if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) {
			return trimmed;
		}
		if (/^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*[\d.]+\s*)?\)$/.test(trimmed)) {
			return trimmed;
		}

		if (typeof document === 'undefined' && typeof activeDocument === 'undefined') {
			return fallback;
		}

		try {
			for (const existing of GraphRenderer.colorProbeNodes) {
				if (!existing.isConnected) {
					GraphRenderer.colorProbeNodes.delete(existing);
				}
			}
			const doc = el?.ownerDocument || (typeof activeDocument !== 'undefined' ? activeDocument : document);
			const parent = (el && el.isConnected) ? el : (doc.body || doc.documentElement);
			let probe = GraphRenderer.colorProbes.get(parent);

			if (!probe || !probe.isConnected) {
				if (probe) {
					GraphRenderer.colorProbeNodes.delete(probe);
					probe.remove();
				}
				probe = parent.createDiv({ cls: 'wn-graph-color-probe' });
				GraphRenderer.colorProbes.set(parent, probe);
				GraphRenderer.colorProbeNodes.add(probe);
			} else if (probe.parentElement !== parent && parent) {
				parent.appendChild(probe);
			}

			probe.setCssStyles({ color: trimmed });
			const getStyleFn = doc?.defaultView?.getComputedStyle ?? getComputedStyle;
			const computed = getStyleFn(probe).color;
			probe.setCssStyles({ color: '' });

			if (computed && computed !== 'transparent' && computed !== 'inherit' && computed !== 'initial') {
				return computed;
			}
		} catch {
			// fallback
		}

		return fallback;
	}

	static resolveCssColorsBatch(
		requests: Array<{ value: string; fallback: string }>,
		el: HTMLElement | null
	): string[] {
		const results = requests.map(req => req.fallback);
		const pending: Array<{ index: number; trimmed: string }> = [];

		for (let i = 0; i < requests.length; i++) {
			const { value, fallback } = requests[i];
			if (!value || typeof value !== 'string') {
				results[i] = fallback;
				continue;
			}
			const trimmed = value.trim();
			if (!trimmed) {
				results[i] = fallback;
				continue;
			}
			if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) {
				results[i] = trimmed;
				continue;
			}
			if (/^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*[\d.]+\s*)?\)$/.test(trimmed)) {
				results[i] = trimmed;
				continue;
			}
			pending.push({ index: i, trimmed });
		}

		if (pending.length === 0) return results;
		if (typeof document === 'undefined' && typeof activeDocument === 'undefined') {
			return results;
		}

		try {
			for (const existing of GraphRenderer.colorProbeNodes) {
				if (!existing.isConnected) {
					GraphRenderer.colorProbeNodes.delete(existing);
				}
			}
			const doc = el?.ownerDocument || (typeof activeDocument !== 'undefined' ? activeDocument : document);
			const parent = (el && el.isConnected) ? el : (doc.body || doc.documentElement);
			const getStyleFn = doc?.defaultView?.getComputedStyle ?? getComputedStyle;

			const probes: HTMLElement[] = [];
			for (let i = 0; i < pending.length; i++) {
				if (i === 0) {
					let probe = GraphRenderer.colorProbes.get(parent);
					if (!probe || !probe.isConnected) {
						if (probe) {
							GraphRenderer.colorProbeNodes.delete(probe);
							probe.remove();
						}
						probe = parent.createDiv({ cls: 'wn-graph-color-probe' });
						GraphRenderer.colorProbes.set(parent, probe);
						GraphRenderer.colorProbeNodes.add(probe);
					} else if (probe.parentElement !== parent && parent) {
						parent.appendChild(probe);
					}
					probes.push(probe);
				} else {
					const probe = parent.createDiv({ cls: 'wn-graph-color-probe' });
					probes.push(probe);
				}
			}

			// 单次写 -> 单次读 -> 单次清理，避免循环内交替读写触发多次样式重算
			for (let i = 0; i < pending.length; i++) {
				probes[i].setCssStyles({ color: pending[i].trimmed });
			}
			for (let i = 0; i < pending.length; i++) {
				const computed = getStyleFn(probes[i]).color;
				if (computed && computed !== 'transparent' && computed !== 'inherit' && computed !== 'initial') {
					results[pending[i].index] = computed;
				}
			}
			probes[0].setCssStyles({ color: '' });
			for (let i = 1; i < probes.length; i++) {
				probes[i].remove();
			}
		} catch {
			// fallback
		}

		return results;
	}

	static getThemeColors(el?: HTMLElement | null): ThemeColors {
		const doc = el?.ownerDocument || (typeof activeDocument !== 'undefined' ? activeDocument : null);
		const isDark = doc?.body?.classList?.contains?.('theme-dark') ?? true;

		const targetEl = (el && el.isConnected) ? el : (doc?.body || doc?.documentElement || null);
		const computedStyleFn = doc?.defaultView?.getComputedStyle
			?? (typeof getComputedStyle === 'function' ? getComputedStyle : null);
		const rootStyle = targetEl && computedStyleFn ? computedStyleFn(targetEl) : null;

		const parseNumber = (prop: string, fallback: number): number => {
			if (!rootStyle) return fallback;
			const raw = rootStyle.getPropertyValue(prop).trim();
			if (!raw) return fallback;
			const val = parseFloat(raw);
			return isNaN(val) ? fallback : val;
		};
		const parseMarker = (prop: string, fallback: GraphMarkerStyle): GraphMarkerStyle => {
			const raw = rootStyle?.getPropertyValue(prop).trim() || '';
			return GraphRenderer.parseMarkerStyle(raw, fallback);
		};

		const fontFamily = rootStyle?.getPropertyValue('--wna-rg-font-family').trim() || 'sans-serif';

		const readProp = (prop: string): string => (rootStyle ? rootStyle.getPropertyValue(prop).trim() : '');
		const resolveChain = (props: string[], fallback: string): { value: string; fallback: string } => {
			for (const prop of props) {
				const raw = readProp(prop);
				if (raw) return { value: raw, fallback };
			}
			return { value: fallback, fallback };
		};

		// 区分明暗主题的基准回退色
		const fallbackBgPrimary = isDark ? '#1e1e1e' : '#ffffff';
		const fallbackTextNormal = isDark ? '#dcddde' : '#2e3338';
		const fallbackTextMuted = isDark ? '#999999' : '#6c757d';
		const fallbackTextFaint = isDark ? '#666666' : '#9ca3af';
		const fallbackGraphNode = isDark ? '#999999' : '#6c757d';
		const fallbackGraphLine = isDark ? '#444444' : '#d0d7de';
		const fallbackGraphText = isDark ? '#dcddde' : '#2e3338';
		const fallbackAccent = '#7f6df2';

		const rawPulseColor = readProp('--wna-rg-pulse-color');
		const fallbackTypePalette = ['#7f6df2', '#22c55e', '#f97316', '#06b6d4', '#ec4899', '#eab308', '#3b82f6', '#a855f7'];
		const typePaletteRequests = getTimelineTypeThemeColors().map((expr, idx) => ({
			value: expr.startsWith('oklch(') ? `color-mix(in srgb, ${expr} 100%, transparent)` : expr,
			fallback: fallbackTypePalette[idx % fallbackTypePalette.length]
		}));

		const colorRequests: Array<{ value: string; fallback: string }> = [
			resolveChain(['--interactive-accent'], fallbackAccent), // 0: accent
			resolveChain(['--color-red'], '#ef4444'), // 1: protagonistRed
			resolveChain(['--text-normal'], fallbackTextNormal), // 2: textNormal
			resolveChain(['--text-muted'], fallbackTextMuted), // 3: textMuted
			resolveChain(['--text-faint'], fallbackTextFaint), // 4: textFaint
			resolveChain(['--background-primary'], fallbackBgPrimary), // 5: bgPrimary
			resolveChain(['--graph-node', '--text-muted'], fallbackGraphNode), // 6: graphNode
			resolveChain(['--wna-rg-line-color', '--graph-line', '--background-modifier-border'], fallbackGraphLine), // 7: graphLine
			resolveChain(['--graph-text', '--text-normal'], fallbackGraphText), // 8: graphText
			resolveChain(['--graph-node-focused', '--interactive-accent'], fallbackAccent), // 9: graphNodeFocused
			resolveChain(['--wna-rg-protagonist-overlay'], 'rgba(224, 108, 117, 0.5)'), // 10: protagonistOverlay
			resolveChain(['--wna-rg-protagonist-overlay-hover'], 'rgba(224, 108, 117, 0.8)'), // 11: protagonistOverlayHover
			resolveChain(['--wna-rg-protagonist-shadow'], 'rgba(224, 108, 117, 0.8)'), // 12: protagonistShadow
			resolveChain(['--wna-rg-mention-line-color', '--text-faint'], fallbackTextFaint), // 13: mentionLineColor
			resolveChain(['--wna-rg-mention-text-color', '--text-faint'], fallbackTextMuted), // 14: mentionTextColor
			resolveChain(['--wna-rg-mention-border-color', '--text-faint'], fallbackGraphLine), // 15: mentionBorderColor
			{ value: rawPulseColor, fallback: '' }, // 16: pulseColor
			resolveChain(['--wna-rg-diff-changed-color'], fallbackAccent), // 17: diffChangedColor (fallback overridden below if missing)
			resolveChain(['--wna-rg-diff-removed-color', '--wn-status-failed', '--text-error'], fallbackAccent), // 18: diffRemovedColor
			resolveChain(['--wna-rg-important-badge-color', '--text-warning'], fallbackAccent), // 19: importantBadgeColor
			resolveChain(['--wna-rg-exited-ring-color', '--text-muted'], fallbackTextMuted), // 20: exitedRingColor
			...typePaletteRequests
		];

		const resolved = GraphRenderer.resolveCssColorsBatch(colorRequests, targetEl);
		const resolvedAccent = resolved[0];
		const protagonistRed = resolved[1];
		const resolvedTypePalette = resolved.slice(21);
		const hasDiffChanged = Boolean(readProp('--wna-rg-diff-changed-color'));
		const hasImportantBadge = Boolean(readProp('--wna-rg-important-badge-color') || readProp('--text-warning'));

		const colors: ThemeColors = {
			isDark,
			accent: resolvedAccent,
			textNormal: resolved[2],
			textMuted: resolved[3],
			textFaint: resolved[4],
			bgPrimary: resolved[5],
			graphNode: resolved[6],
			graphLine: resolved[7],
			graphText: resolved[8],
			graphNodeFocused: resolved[9],

			// 设定图谱专属
			protagonistOverlay: resolved[10],
			protagonistOverlayHover: resolved[11],
			protagonistShadow: resolved[12],
			protagonistTypeColor: GraphRenderer.mixColors(resolvedAccent, protagonistRed, 0.8),
			mentionLineColor: resolved[13],
			mentionTextColor: resolved[14],
			mentionBorderColor: resolved[15],
			mentionLineDash: (readProp('--wna-rg-mention-line-dash') || '4, 4').split(',').map(n => parseFloat(n.trim())),
			mentionLabelDash: (readProp('--wna-rg-mention-label-dash') || '2, 2').split(',').map(n => parseFloat(n.trim())),
			typePalette: resolvedTypePalette,

			// 连线与端点样式
			lineGradientStartAlpha: parseNumber('--wna-rg-line-gradient-start-alpha', GRAPH_STYLE_DEFAULTS.LINE_GRADIENT_START_ALPHA),
			lineGradientEndAlpha: parseNumber('--wna-rg-line-gradient-end-alpha', GRAPH_STYLE_DEFAULTS.LINE_GRADIENT_END_ALPHA),
			lineBidiMidAlpha: parseNumber('--wna-rg-line-bidi-mid-alpha', GRAPH_STYLE_DEFAULTS.LINE_BIDI_MID_ALPHA),
			nodeGap: parseNumber('--wna-rg-node-gap', GRAPH_STYLE_DEFAULTS.NODE_GAP),
			sourceMarker: parseMarker('--wna-rg-source-marker', GRAPH_STYLE_DEFAULTS.SOURCE_MARKER),
			targetMarker: parseMarker('--wna-rg-target-marker', GRAPH_STYLE_DEFAULTS.TARGET_MARKER),
			sourceMarkerRadius: parseNumber('--wna-rg-source-marker-radius', parseNumber('--wna-rg-end-ring-radius', GRAPH_STYLE_DEFAULTS.END_RING_RADIUS)),
			targetMarkerRadius: parseNumber('--wna-rg-target-marker-radius', parseNumber('--wna-rg-start-dot-radius', GRAPH_STYLE_DEFAULTS.START_DOT_RADIUS)),
			arrowLength: parseNumber('--wna-rg-arrow-length', GRAPH_STYLE_DEFAULTS.ARROW_LENGTH),
			arrowAngleDeg: parseNumber('--wna-rg-arrow-angle-deg', GRAPH_STYLE_DEFAULTS.ARROW_ANGLE_DEG),
			curveOffset: parseNumber('--wna-rg-curve-offset', GRAPH_STYLE_DEFAULTS.CURVE_OFFSET),
			lineWidth: parseNumber('--wna-rg-line-width', GRAPH_STYLE_DEFAULTS.LINE_WIDTH),

			// 节点几何尺寸与排版
			nodeRadius: parseNumber('--wna-rg-node-radius', GRAPH_STYLE_DEFAULTS.NODE_RADIUS),
			nodeHighlightRadius: parseNumber('--wna-rg-node-highlight-radius', GRAPH_STYLE_DEFAULTS.NODE_HIGHLIGHT_RADIUS),
			nodeShadowBlurSelected: parseNumber('--wna-rg-node-shadow-blur-selected', GRAPH_STYLE_DEFAULTS.NODE_SHADOW_BLUR_SELECTED),
			nodeShadowBlurHover: parseNumber('--wna-rg-node-shadow-blur-hover', GRAPH_STYLE_DEFAULTS.NODE_SHADOW_BLUR_HOVER),
			nodeFontSize: parseNumber('--wna-rg-node-font-size', GRAPH_STYLE_DEFAULTS.NODE_FONT_SIZE),

			// 标签排版样式
			labelFontSize: parseNumber('--wna-rg-label-font-size', GRAPH_STYLE_DEFAULTS.LABEL_FONT_SIZE),
			labelPaddingX: parseNumber('--wna-rg-label-padding-x', GRAPH_STYLE_DEFAULTS.LABEL_PADDING_X),
			labelPaddingY: parseNumber('--wna-rg-label-padding-y', GRAPH_STYLE_DEFAULTS.LABEL_PADDING_Y),
			labelGap: parseNumber('--wna-rg-label-gap', GRAPH_STYLE_DEFAULTS.LABEL_GAP),
			fontFamily,

			// 聚焦流光光束样式
			pulseColor: rawPulseColor ? resolved[16] : '',
			pulsePeriodMs: parseNumber('--wna-rg-pulse-period-ms', GRAPH_STYLE_DEFAULTS.PULSE_PERIOD_MS),
			pulseTrailRatio: parseNumber('--wna-rg-pulse-trail-ratio', GRAPH_STYLE_DEFAULTS.PULSE_TRAIL_RATIO),
			diffChangedColor: hasDiffChanged ? resolved[17] : resolvedAccent,
			diffRemovedColor: resolved[18],
			importantBadgeColor: hasImportantBadge ? resolved[19] : resolvedAccent,
			importantBadgeStyle: GraphRenderer.parseImportantBadgeStyle(
				readProp('--wna-rg-important-badge-style'),
				GRAPH_STYLE_DEFAULTS.IMPORTANT_BADGE_STYLE
			),
			exitedRingColor: resolved[20],
			exitedNodeAlpha: Math.max(0.1, Math.min(1, parseNumber('--wna-rg-exited-node-alpha', GRAPH_STYLE_DEFAULTS.EXITED_NODE_ALPHA))),
			pulseGlowAlpha: parseNumber('--wna-rg-pulse-glow-alpha', GRAPH_STYLE_DEFAULTS.PULSE_GLOW_ALPHA),
			pulseCoreAlpha: parseNumber('--wna-rg-pulse-core-alpha', GRAPH_STYLE_DEFAULTS.PULSE_CORE_ALPHA),
			pulseGlowRatio: parseNumber('--wna-rg-pulse-glow-ratio', GRAPH_STYLE_DEFAULTS.PULSE_GLOW_RATIO),

			// 可塑造性主题扩展
			nodeStrokeWidth: Math.max(0, parseNumber('--wna-rg-node-stroke-width', GRAPH_STYLE_DEFAULTS.NODE_STROKE_WIDTH)),
			nodeStrokeColor: (() => {
				const raw = rootStyle?.getPropertyValue('--wna-rg-node-stroke-color').trim() || '';
				return raw ? GraphRenderer.resolveCssColor(raw, targetEl, '') : '';
			})(),
			nodeHighlightStrokeColor: (() => {
				const raw = rootStyle?.getPropertyValue('--wna-rg-node-highlight-stroke-color').trim() || '';
				return raw ? GraphRenderer.resolveCssColor(raw, targetEl, '') : '';
			})(),
			nodeFontWeight: GraphRenderer.parseFontWeight(
				rootStyle?.getPropertyValue('--wna-rg-node-font-weight').trim() || '',
				GRAPH_STYLE_DEFAULTS.NODE_FONT_WEIGHT
			),
			nodeTextStrokeWidth: Math.max(0, parseNumber('--wna-rg-node-text-stroke-width', GRAPH_STYLE_DEFAULTS.NODE_TEXT_STROKE_WIDTH)),
			nodeTextStrokeColor: (() => {
				const raw = rootStyle?.getPropertyValue('--wna-rg-node-text-stroke-color').trim() || '';
				return raw ? GraphRenderer.resolveCssColor(raw, targetEl, '') : '';
			})(),
			labelRadius: Math.max(0, parseNumber('--wna-rg-label-radius', GRAPH_STYLE_DEFAULTS.LABEL_RADIUS)),
			labelBg: (() => {
				const raw = rootStyle?.getPropertyValue('--wna-rg-label-bg').trim() || '';
				return raw ? GraphRenderer.resolveCssColor(raw, targetEl, '') : '';
			})(),
			labelBorderWidth: Math.max(0, parseNumber('--wna-rg-label-border-width', GRAPH_STYLE_DEFAULTS.LABEL_BORDER_WIDTH)),
			labelFontWeight: GraphRenderer.parseFontWeight(
				rootStyle?.getPropertyValue('--wna-rg-label-font-weight').trim() || '',
				GRAPH_STYLE_DEFAULTS.LABEL_FONT_WEIGHT
			),
			lineDash: GraphRenderer.parseDashPattern(rootStyle?.getPropertyValue('--wna-rg-line-dash').trim() || ''),
		};
		return colors;
	}

	static parseMarkerStyle(raw: string, fallback: GraphMarkerStyle): GraphMarkerStyle {
		return raw === 'ring' || raw === 'dot' || raw === 'arrow' || raw === 'star' || raw === 'heart' || raw === 'none'
			? raw
			: fallback;
	}

	static parseImportantBadgeStyle(raw: string, fallback: GraphImportantBadgeStyle): GraphImportantBadgeStyle {
		return raw === 'dot' || raw === 'star' || raw === 'heart' ? raw : fallback;
	}

	static parseDashPattern(raw: string): number[] {
		const trimmed = raw.trim();
		if (!trimmed || trimmed.toLowerCase() === 'none') return [];
		const nums = trimmed
			.split(',')
			.map(part => parseFloat(part.trim()))
			.filter(n => Number.isFinite(n) && n >= 0);
		if (nums.length === 0 || nums.every(n => n === 0)) return [];
		return nums;
	}

	static parseFontWeight(raw: string, fallback: string): string {
		const trimmed = raw.trim().toLowerCase();
		if (!trimmed) return fallback;
		if (trimmed === 'normal' || trimmed === 'bold' || trimmed === 'bolder' || trimmed === 'lighter') {
			return trimmed;
		}
		if (/^[1-9]00$/.test(trimmed)) return trimmed;
		return fallback;
	}

	static buildCanvasFont(fontSize: number, fontFamily: string, fontWeight?: string): string {
		const weight = fontWeight?.trim().toLowerCase();
		if (!weight || weight === '400' || weight === 'normal') {
			return `${fontSize}px ${fontFamily}`;
		}
		return `${weight} ${fontSize}px ${fontFamily}`;
	}

	static truncateNodeName(name: string): string {
		const parts = name.split('/');
		return parts[parts.length - 1] || name;
	}

	static distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
		const l2 = (x2 - x1) ** 2 + (y2 - y1) ** 2;
		if (l2 === 0) return Math.sqrt((px - x1) ** 2 + (py - y1) ** 2);
		let t = ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / l2;
		t = Math.max(0, Math.min(1, t));
		return Math.sqrt((px - (x1 + t * (x2 - x1))) ** 2 + (py - (y1 + t * (y2 - y1))) ** 2);
	}

	static renderEdges(ctx: CanvasRenderingContext2D, colors: ThemeColors, state: GraphRenderState): EdgeRenderTask[] {
		const showLabelsGlobally = state.scale >= 0.7;
		const labelFontSize = colors?.labelFontSize ?? GRAPH_STYLE_DEFAULTS.LABEL_FONT_SIZE;
		const fontFamily = colors?.fontFamily || 'sans-serif';
		const paddingX = colors?.labelPaddingX ?? GRAPH_STYLE_DEFAULTS.LABEL_PADDING_X;
		const paddingY = colors?.labelPaddingY ?? GRAPH_STYLE_DEFAULTS.LABEL_PADDING_Y;
		const gap = colors?.labelGap ?? GRAPH_STYLE_DEFAULTS.LABEL_GAP;
		const fontSignature = `${labelFontSize}|${fontFamily}|${colors?.labelFontWeight ?? ''}|${paddingX}|${paddingY}|${gap}`;

		// O(N) 位置指纹：图谱静止时复用上一帧排序与碰撞结果，跳过 O(E^2 + E*N) 检测与文本测量
		const nodes = state.graphData.nodes;
		const nodeCount = nodes.length;
		const edgeCount = state.graphData.edges.length;
		let posHashA = 0;
		let posHashB = 0;
		for (let i = 0; i < nodeCount; i++) {
			const n = nodes[i];
			const qx = Math.round(n.x * 10);
			const qy = Math.round(n.y * 10);
			posHashA = (Math.imul(posHashA, 31) + qx) | 0;
			posHashB = (Math.imul(posHashB, 37) + qy) | 0;
		}
		const selectedNodeId = state.selectedNode?.id ?? null;
		const hoveredNodeId = state.hoveredNode?.id ?? null;
		const selectedEdgeKey = state.selectedEdgeKey ?? null;
		const filterMatchNodeIds = state.filterMatchNodeIds;
		const filterMatchSize = filterMatchNodeIds?.size ?? -1;

		const cachedLayout = GraphRenderer.edgeLayoutCache.get(state.graphData);
		let edgeTasks: EdgeRenderTask[];
		let labelWidths: Map<string, number>;

		if (
			cachedLayout &&
			cachedLayout.nodeCount === nodeCount &&
			cachedLayout.edgeCount === edgeCount &&
			cachedLayout.posHashA === posHashA &&
			cachedLayout.posHashB === posHashB &&
			cachedLayout.showLabelsGlobally === showLabelsGlobally &&
			cachedLayout.selectedNodeId === selectedNodeId &&
			cachedLayout.hoveredNodeId === hoveredNodeId &&
			cachedLayout.selectedEdgeKey === selectedEdgeKey &&
			cachedLayout.filterMatchNodeIds === filterMatchNodeIds &&
			cachedLayout.filterMatchSize === filterMatchSize &&
			cachedLayout.edgeOffsetMap === state.edgeOffsetMap &&
			cachedLayout.edgeDrawModeMap === state.edgeDrawModeMap &&
			cachedLayout.combinedLabelMap === state.combinedLabelMap &&
			cachedLayout.fontSignature === fontSignature
		) {
			edgeTasks = cachedLayout.edgeTasks;
			labelWidths = cachedLayout.labelWidths;
		} else {
			edgeTasks = [];
			const nodesById = new Map<string, GraphNode>();
			for (const node of nodes) {
				const id = node.id;
				if (!nodesById.has(id)) nodesById.set(id, node);
			}
			// Only retain measurements for this layout/font signature, so font changes never reuse stale widths.
			labelWidths = new Map<string, number>();

			// 找出当前未被淡化的活跃节点
			const activeNodeIds = new Set<string>();
			const centerNode = state.selectedNode || state.hoveredNode;
			if (centerNode) {
				activeNodeIds.add(centerNode.id);
				for (const edge of state.graphData.edges) {
					if (edge.source === centerNode.id) activeNodeIds.add(edge.target);
					if (edge.target === centerNode.id) activeNodeIds.add(edge.source);
				}
			} else {
				for (const node of nodes) {
					activeNodeIds.add(node.id);
				}
			}

			ctx.save();
			ctx.font = GraphRenderer.buildCanvasFont(labelFontSize, fontFamily, colors?.labelFontWeight);

			// 第一遍：收集所有边的信息，计算标签的包围盒，并确定优先级
			for (const edge of state.graphData.edges) {
				const src = nodesById.get(edge.source);
				const tgt = nodesById.get(edge.target);
				if (!src || !tgt) continue;

				const drawMode = state.edgeDrawModeMap.get(edge);
				if (drawMode === 'hide') continue;

				const offset = state.edgeOffsetMap.get(edge) || 0;

				let isHighlighted = false;
				let isDimmed = false;
				if (state.selectedNode) {
					isHighlighted = edge.source === state.selectedNode.id || edge.target === state.selectedNode.id;
					isDimmed = !isHighlighted;
				} else if (state.hoveredNode) {
					isHighlighted = edge.source === state.hoveredNode.id || edge.target === state.hoveredNode.id;
					isDimmed = !isHighlighted;
				} else if (state.filterMatchNodeIds) {
					isHighlighted = state.filterMatchNodeIds.has(edge.source) && state.filterMatchNodeIds.has(edge.target);
					isDimmed = !isHighlighted;
				}

				const isMention = edge.type === 'mention';
				const edgeKey = `${edge.source}→${edge.target}|${edge.label}`;
				const isSelectedEdge = Boolean(state.selectedEdgeKey && state.selectedEdgeKey === edgeKey);
				const isDiffChanged = edge.diffStatus === 'changed';
				const isDiffRemoved = edge.diffStatus === 'removed_now';
				const showLabel = showLabelsGlobally || isHighlighted || isSelectedEdge || isDiffChanged || isDiffRemoved;

				const rawCombined = state.combinedLabelMap.get(edge) || edge.label;
				const displayLabel = isDiffChanged && edge.prevLabel
					? `${edge.prevLabel} › ${edge.label}`
					: (isDiffRemoved ? `${edge.label}（${t('relation-graph.edge-removed-suffix')}）` : rawCombined);

				let labelX = 0, labelY = 0, bgWidth = 0, bgHeight = 0;

				if (showLabel && displayLabel) {
					const dx = tgt.x - src.x;
					const dy = tgt.y - src.y;
					const dist = Math.sqrt(dx * dx + dy * dy);
					const unitX = dist > 0 ? dx / dist : 0;
					const unitY = dist > 0 ? dy / dist : 0;
					const normalX = -unitY;
					const normalY = unitX;

					labelX = (src.x + tgt.x) / 2 + normalX * offset * 0.5;
					labelY = (src.y + tgt.y) / 2 + normalY * offset * 0.5;

					// 测量文字宽度
					const labels = displayLabel.split('|');
					let totalWidth = 0;
					for (const l of labels) {
						totalWidth += GraphRenderer.measureLabel(ctx, l, labelWidths) + paddingX * 2;
					}
					bgWidth = totalWidth + gap * (labels.length - 1);
					bgHeight = labelFontSize + paddingY * 2;
				}

				// 计算优先级（越大越先占据空间，且画在最上层）
				let priority = 0;
				if (isHighlighted || isSelectedEdge) priority += 1000;
				if (isDiffChanged || isDiffRemoved) priority += 500;
				if (!isMention) priority += 100;
				// 用长度作微调，短边优先显示标签
				const dist = Math.sqrt(Math.pow(tgt.x - src.x, 2) + Math.pow(tgt.y - src.y, 2));
				priority -= dist / 1000;

				edgeTasks.push({
					edge, src, tgt, drawMode: drawMode || 'default', offset,
					isHighlighted, isDimmed, isMention, showLabel,
					labelX, labelY, bgWidth, bgHeight,
					priority, isOverlapped: false
				});
			}
			ctx.restore();

			// 第二遍：按优先级从高到低进行碰撞检测
			edgeTasks.sort((a, b) => b.priority - a.priority);

			const drawnBoxes: {x: number, y: number, w: number, h: number, srcId: string, tgtId: string}[] = [];
			const drawnLines: {x1: number, y1: number, x2: number, y2: number, srcId: string, tgtId: string}[] = [];

			for (const task of edgeTasks) {
				if (!task.showLabel || !task.edge.label) continue;

				// 1. 碰撞检测：与其他优先级更高的标签
				const isCollidingWithLabel = drawnBoxes.some(b => {
					// 如果是同一对节点之间的不同标签，允许它们在视觉上稍微靠得近一些甚至轻微重叠
					// 因为它们已经被物理引擎和弧线逻辑分开，如果依然判定重叠而导致一方透明，会损失重要信息
					if ((b.srcId === task.src.id && b.tgtId === task.tgt.id) ||
						(b.srcId === task.tgt.id && b.tgtId === task.src.id)) {
						return false;
					}
					return Math.abs(task.labelX - b.x) < (task.bgWidth + b.w) / 2 + 2 &&
						   Math.abs(task.labelY - b.y) < (task.bgHeight + b.h) / 2 + 2;
				});

				// 2. 碰撞检测：与其他优先级更高的连线（防止低优先级标签盖住高优先级线）
				const isCollidingWithLine = drawnLines.some(line => {
					// 如果是同一对节点之间的连线（双向关系或者多重边），由于会绘制为弧线，
					// 它们的标签偏离了中心直线，但不应被视为压住了对方的“直线路径”，否则会导致双方互相透明
					if ((line.srcId === task.src.id && line.tgtId === task.tgt.id) ||
						(line.srcId === task.tgt.id && line.tgtId === task.src.id)) {
						return false;
					}
					const dist = GraphRenderer.distToSegment(task.labelX, task.labelY, line.x1, line.y1, line.x2, line.y2);
					return dist < 8; // 8 像素以内认为标签压到了线
				});

				// 3. 碰撞检测：与活跃节点（排除起止节点）
				// 明确关系极为重要，不让步于节点；提及关系则主动让步于节点
				const shouldYieldToNode = !task.isHighlighted || task.isMention;
				const isCollidingWithNode = shouldYieldToNode && nodes.some(n =>
					n.id !== task.src.id && n.id !== task.tgt.id && activeNodeIds.has(n.id) && (
						(Math.abs(task.labelX - n.x) < task.bgWidth / 2 + 12 &&
						 Math.abs(task.labelY - n.y) < task.bgHeight / 2 + 12) ||
						(Math.abs(task.labelX - n.x) < task.bgWidth / 2 + 35 &&
						 Math.abs(task.labelY - (n.y + 15)) < task.bgHeight / 2 + 8)
					)
				);

				if (isCollidingWithLabel || isCollidingWithLine || isCollidingWithNode) {
					task.isOverlapped = true;
				} else {
					drawnBoxes.push({ x: task.labelX, y: task.labelY, w: task.bgWidth, h: task.bgHeight, srcId: task.src.id, tgtId: task.tgt.id });
					drawnLines.push({ x1: task.src.x, y1: task.src.y, x2: task.tgt.x, y2: task.tgt.y, srcId: task.src.id, tgtId: task.tgt.id });
				}
			}

			GraphRenderer.edgeLayoutCache.set(state.graphData, {
				nodeCount,
				edgeCount,
				posHashA,
				posHashB,
				showLabelsGlobally,
				selectedNodeId,
				hoveredNodeId,
				selectedEdgeKey,
				filterMatchNodeIds,
				filterMatchSize,
				edgeOffsetMap: state.edgeOffsetMap,
				edgeDrawModeMap: state.edgeDrawModeMap,
				combinedLabelMap: state.combinedLabelMap,
				fontSignature,
				labelWidths,
				edgeTasks
			});
		}

		// 第三遍：画线（由于之前从高到低排序，我们要从后往前画，让低优先级的在底层）
		for (let i = edgeTasks.length - 1; i >= 0; i--) {
			const task = edgeTasks[i];
			const { src, tgt, offset, isHighlighted, isDimmed, isMention, isOverlapped } = task;

			const baseLineWidth = colors?.lineWidth ?? GRAPH_STYLE_DEFAULTS.LINE_WIDTH;
			const isDiffChanged = task.edge.diffStatus === 'changed';
			const isDiffRemoved = task.edge.diffStatus === 'removed_now';
			const edgeKey = `${task.edge.source}→${task.edge.target}|${task.edge.label}`;
			const isSelectedEdge = Boolean(state.selectedEdgeKey && state.selectedEdgeKey === edgeKey);
			let lineWidth = baseLineWidth;
			let alpha = 0.5;

			if (isHighlighted || isSelectedEdge) {
				lineWidth = isMention ? baseLineWidth * 0.8 : baseLineWidth * (isSelectedEdge ? 2.4 : 1.2);
				alpha = isMention ? 0.6 : (isSelectedEdge ? 1.0 : 0.9);
			} else if (isDimmed) {
				lineWidth = isMention ? baseLineWidth * 0.3 : baseLineWidth * 0.4;
				alpha = isMention ? 0.1 : 0.15;
			} else if (isDiffChanged) {
				lineWidth = baseLineWidth * 2.1;
				alpha = 0.95;
			} else if (isDiffRemoved) {
				lineWidth = baseLineWidth * 1.5;
				alpha = 0.85;
			} else {
				lineWidth = isMention ? baseLineWidth * 0.5 : baseLineWidth * 0.7;
				alpha = isMention ? 0.35 : 0.5;
			}

			// 如果该边的标签被遮挡，连同整条线一起适度淡化
			if (isOverlapped && !isSelectedEdge) {
				alpha *= 0.35;
			}

			ctx.save();

			// 核心优化：挖空标签区域，防止半透明时连线穿过自己的文字
			const rawCombined = state.combinedLabelMap.get(task.edge) || task.edge.label;
			const displayLabel = isDiffChanged && task.edge.prevLabel
				? `${task.edge.prevLabel} › ${task.edge.label}`
				: (isDiffRemoved ? `${task.edge.label}（${t('relation-graph.edge-removed-suffix')}）` : rawCombined);
			if (task.showLabel && displayLabel) {
				ctx.beginPath();
				// 顺时针绘制无限大外围
				ctx.moveTo(-100000, -100000);
				ctx.lineTo(100000, -100000);
				ctx.lineTo(100000, 100000);
				ctx.lineTo(-100000, 100000);
				ctx.closePath();

				const dx = task.tgt.x - task.src.x;
				const dy = task.tgt.y - task.src.y;
				const dist = Math.sqrt(dx * dx + dy * dy);
				const unitX = dist > 0 ? dx / dist : 0;
				const unitY = dist > 0 ? dy / dist : 0;

				const padding = 0.5;
				const paddingX = colors?.labelPaddingX ?? GRAPH_STYLE_DEFAULTS.LABEL_PADDING_X;
				const paddingY = colors?.labelPaddingY ?? GRAPH_STYLE_DEFAULTS.LABEL_PADDING_Y;
				const gap = colors?.labelGap ?? GRAPH_STYLE_DEFAULTS.LABEL_GAP;
				const labels = displayLabel.split('|');
				const widths = labels.map(l => GraphRenderer.measureLabel(ctx, l, labelWidths) + paddingX * 2);
				const totalWidth = widths.reduce((a, b) => a + b, 0) + gap * (labels.length - 1);
				const bgHeight = labelFontSize + paddingY * 2;

				let currentOffset = -totalWidth / 2;

				for (let i = 0; i < labels.length; i++) {
					const w = widths[i];
					const cx = task.labelX + unitX * (currentOffset + w / 2);
					const cy = task.labelY + unitY * (currentOffset + w / 2);

					const lx = cx - w / 2 - padding;
					const ly = cy - bgHeight / 2 - padding;
					const lw = w + padding * 2;
					const lh = bgHeight + padding * 2;

					// 逆时针绘制内圈孔洞
					ctx.moveTo(lx, ly);
					ctx.lineTo(lx, ly + lh);
					ctx.lineTo(lx + lw, ly + lh);
					ctx.lineTo(lx + lw, ly);
					ctx.closePath();

					currentOffset += w + gap;
				}

				ctx.clip();
			}

			const isBidirectional = task.drawMode === 'bidirectional';
			const animTime = state.animTime ?? performance.now();
			const edgeColors = (isDiffChanged || isDiffRemoved)
				? {
					...colors,
					graphLine: isDiffRemoved
						? (colors.diffRemovedColor ?? colors.graphLine)
						: (colors.diffChangedColor ?? colors.accent),
					...(isDiffRemoved ? { mentionLineDash: [4, 3] } : {})
				}
				: colors;

			if (isDiffRemoved) {
				ctx.setLineDash([4, 3]);
			}

			if (offset !== 0) {
				GraphRenderer.drawCurvedArrow(ctx, src, tgt, offset, edgeColors, isBidirectional, isHighlighted || isSelectedEdge, isMention || isDiffRemoved, alpha, lineWidth, animTime);
			} else {
				GraphRenderer.drawStraightArrow(ctx, src, tgt, edgeColors, isBidirectional, isHighlighted || isSelectedEdge, isMention || isDiffRemoved, alpha, lineWidth, animTime);
			}
			ctx.restore();
		}

		// 第四遍：画标签（同样从低优先级到高优先级画，确保高优先级盖在最上层）
		for (let i = edgeTasks.length - 1; i >= 0; i--) {
			const task = edgeTasks[i];
			const isDiffChanged = task.edge.diffStatus === 'changed';
			const isDiffRemoved = task.edge.diffStatus === 'removed_now';
			const edgeKey = `${task.edge.source}→${task.edge.target}|${task.edge.label}`;
			const isSelectedEdge = Boolean(state.selectedEdgeKey && state.selectedEdgeKey === edgeKey);
			const rawCombined = state.combinedLabelMap.get(task.edge) || task.edge.label;
			const displayLabel = isDiffChanged && task.edge.prevLabel
				? `${task.edge.prevLabel} › ${task.edge.label}`
				: (isDiffRemoved ? `${task.edge.label}（${t('relation-graph.edge-removed-suffix')}）` : rawCombined);
			if (!task.showLabel || !displayLabel) continue;

			const { src, tgt, offset, isHighlighted, isDimmed, isMention, isOverlapped } = task;

			let labelAlpha = 1.0;
			if (isHighlighted || isSelectedEdge || isDiffChanged || isDiffRemoved) {
				labelAlpha = 1.0;
			} else if (isDimmed) {
				labelAlpha = 0.3;
			} else {
				labelAlpha = 0.65;
			}

			// 如果被重叠，适度淡化，但保持足够的区分度
			if (isOverlapped && !isSelectedEdge) {
				labelAlpha *= 0.35;
			}

			const labelColors = (isDiffChanged || isDiffRemoved)
				? {
					...colors,
					graphText: isDiffRemoved
						? (colors.diffRemovedColor ?? colors.textMuted)
						: (colors.diffChangedColor ?? colors.accent),
					graphLine: isDiffRemoved
						? (colors.diffRemovedColor ?? colors.graphLine)
						: (colors.diffChangedColor ?? colors.accent),
					mentionTextColor: isDiffRemoved
						? (colors.diffRemovedColor ?? colors.textMuted)
						: colors.mentionTextColor,
					mentionBorderColor: isDiffRemoved
						? (colors.diffRemovedColor ?? colors.graphLine)
						: colors.mentionBorderColor
				}
				: colors;

			GraphRenderer.drawEdgeLabel(ctx, src, tgt, displayLabel, offset, isMention || isDiffRemoved, labelColors, labelAlpha, isHighlighted || isSelectedEdge || isDiffChanged, labelWidths);
		}

		return edgeTasks;
	}

	static drawNodes(ctx: CanvasRenderingContext2D, colors: ThemeColors, edgeTasks: EdgeRenderTask[], state: GraphRenderState): void {
		const indexNeighbors = (focusId: string | undefined): Map<string, boolean> => {
			const neighbors = new Map<string, boolean>();
			if (focusId === undefined) return neighbors;
			for (const task of edgeTasks) {
				const id = task.src.id === focusId ? task.tgt.id : task.tgt.id === focusId ? task.src.id : undefined;
				if (id !== undefined) neighbors.set(id, (neighbors.get(id) ?? true) && task.isOverlapped);
			}
			return neighbors;
		};
		const selectedNeighbors = indexNeighbors(state.selectedNode?.id);
		const hoveredNeighbors = state.hoveredNode?.id === state.selectedNode?.id
			? selectedNeighbors : indexNeighbors(state.hoveredNode?.id);
		// 智能截断节点名称，按视觉宽度（中文字符算2，英文字母算1）
		const truncateNodeName = (name: string): string => {
			let len = 0;
			let result = '';
			for (let i = 0; i < name.length; i++) {
				const char = name[i];
				const code = char.charCodeAt(0);
				len += (code > 255) ? 2 : 1;
				if (len > 10) { // 限制视觉长度大约为 5个汉字 或 10个英文字母
					return result + '…';
				}
				result += char;
			}
			return result;
		};

		for (const node of state.graphData.nodes) {
			const isSelected = state.selectedNode?.id === node.id;
			const isHovered = state.hoveredNode?.id === node.id;
			const isFilterMatch = state.filterMatchNodeIds?.has(node.id) ?? false;
			const isProtagonistNode = node.isProtagonist || Boolean(node.nodeType && (node.nodeType.includes('主角') || node.nodeType.toLowerCase().includes('protagonist')));
			const isEmphasized = isSelected || isHovered || isFilterMatch;
			const defaultRadius = colors?.nodeRadius ?? GraphRenderer.NODE_RADIUS;
			const highlightRadius = colors?.nodeHighlightRadius ?? GraphRenderer.NODE_HIGHLIGHT_RADIUS;
			const importanceBump = (!isSelected && !isHovered && (isProtagonistNode || node.important)) ? 0.9 : 0;
			const radius = (isSelected || isHovered ? highlightRadius : defaultRadius) + importanceBump;
			const nodeShape: GraphCategoryShape = node.shape ?? 'circle';

			// 当有选中节点时，非关联节点大幅度淡出，模仿官方高对比度渐隐
			let nodeAlpha = 1.0;
			let isDimmed = false;
			if (state.selectedNode && !isSelected) {
				const isNeighbor = selectedNeighbors.has(node.id);
				// 如果该节点的所有关联边都被重叠淡化了，那么该节点也应跟随淡化
				const allEdgesOverlapped = selectedNeighbors.get(node.id) === true;

				nodeAlpha = isNeighbor ? (allEdgesOverlapped ? 0.35 : 1.0) : 0.15;
				isDimmed = !isNeighbor || allEdgesOverlapped;
			} else if (state.hoveredNode && !isHovered) {
				const isNeighbor = hoveredNeighbors.has(node.id);
				const allEdgesOverlapped = hoveredNeighbors.get(node.id) === true;

				nodeAlpha = isNeighbor ? (allEdgesOverlapped ? 0.35 : 1.0) : 0.3;
				isDimmed = !isNeighbor || allEdgesOverlapped;
			} else if (state.filterMatchNodeIds && !isFilterMatch) {
				nodeAlpha = 0.15;
				isDimmed = true;
			}

			if (node.isExited && !isSelected && !isHovered) {
				nodeAlpha *= colors.exitedNodeAlpha ?? GRAPH_STYLE_DEFAULTS.EXITED_NODE_ALPHA;
			}

			ctx.save();
			ctx.globalAlpha = nodeAlpha;

			// 已退场节点绘制外圈虚线环
			if (node.isExited) {
				ctx.save();
				ctx.beginPath();
				ctx.arc(node.x, node.y, radius + 2.4, 0, Math.PI * 2);
				ctx.strokeStyle = colors.exitedRingColor ?? colors.textMuted;
				ctx.lineWidth = 0.8;
				ctx.setLineDash([2, 2]);
				ctx.stroke();
				ctx.restore();
			}

			// 按分类绘制节点形状
			GraphRenderer.traceNodeShapePath(ctx, node.x, node.y, radius, nodeShape);

			let baseColor = colors.graphNode;
			let overlayColor: string | null = null;

			if (node.nodeType || isProtagonistNode) {
				baseColor = colors.accent; // 主题强调色打底
				overlayColor = isProtagonistNode
					? (isEmphasized ? colors.protagonistOverlayHover : colors.protagonistOverlay)
					: GraphRenderer.getNodeTypeColor(node.nodeType!, colors); // 原生变量池叠色
			}

			if (isDimmed) {
				baseColor = colors.textMuted;
				overlayColor = null; // 淡化节点时清除类型叠加色，彻底降低视觉权重
			} else if (isFilterMatch) {
				// 搜索命中时：对有类型颜色的节点保留 overlayColor（不清空），
				// 仅对无 nodeType 的普通节点才使用 graphNodeFocused 以强调命中状态。
				// 这样搜索高亮不会覆盖图谱本身渲染的类型颜色。
				if (!node.nodeType) {
					baseColor = colors.graphNodeFocused;
				}
				// overlayColor 已在上方 node.nodeType 分支中设置，此处保留不变
			} else if (!node.nodeType && (isSelected || isHovered)) {
				baseColor = colors.graphNodeFocused;
			}

			// 当有叠加类型颜色时，降低底色透明度以便类型颜色透出：
			// - hover/selected 已有此逻辑；
			// - isFilterMatch 也需要同等处理，避免底色遮挡类型叠加色
			let currentBaseAlpha = nodeAlpha;
			if (overlayColor && !isDimmed && (isSelected || isHovered || isFilterMatch)) {
				currentBaseAlpha = 0.3;
			}

			ctx.globalAlpha = currentBaseAlpha;
			ctx.fillStyle = baseColor;
			const shadowColor = isProtagonistNode ? colors.protagonistShadow : (overlayColor || baseColor);

			if (isSelected) {
				ctx.shadowColor = shadowColor;
				ctx.shadowBlur = colors?.nodeShadowBlurSelected ?? GRAPH_STYLE_DEFAULTS.NODE_SHADOW_BLUR_SELECTED;
			} else if (isHovered) {
				ctx.shadowColor = shadowColor;
				ctx.shadowBlur = colors?.nodeShadowBlurHover ?? GRAPH_STYLE_DEFAULTS.NODE_SHADOW_BLUR_HOVER;
			} else {
				ctx.shadowBlur = 0;
			}

			ctx.fill();

			// 叠加动态类型颜色
			if (overlayColor && !isDimmed) {
				const overlayAlphaMultiplier = isProtagonistNode ? 1 : (isEmphasized ? 0.8 : 0.5);
				ctx.globalAlpha = nodeAlpha * overlayAlphaMultiplier;
				ctx.fillStyle = overlayColor;
				ctx.shadowBlur = 0;
				ctx.fill();
			}

			// 恢复节点的整体透明度供后续使用
			ctx.globalAlpha = nodeAlpha;
			ctx.shadowBlur = 0; // 重置阴影防止影响其他元素

			// 节点描边（可塑造卡通/贴纸外框，默认宽度为 0 不绘制）
			const nodeStrokeWidth = colors?.nodeStrokeWidth ?? GRAPH_STYLE_DEFAULTS.NODE_STROKE_WIDTH;
			if (nodeStrokeWidth > 0) {
				GraphRenderer.traceNodeShapePath(ctx, node.x, node.y, radius, nodeShape);
				ctx.lineWidth = nodeStrokeWidth;
				ctx.lineJoin = 'round';
				ctx.strokeStyle = isEmphasized
					? (colors.nodeHighlightStrokeColor || colors.nodeStrokeColor || colors.bgPrimary)
					: (colors.nodeStrokeColor || colors.bgPrimary);
				ctx.stroke();
			}

			// 重要节点右上角微标
			if (node.important && !isDimmed) {
				const badgeX = node.x + radius + 1.2;
				const badgeY = node.y - radius - 0.5;
				const badgeStyle = colors.importantBadgeStyle ?? GRAPH_STYLE_DEFAULTS.IMPORTANT_BADGE_STYLE;
				ctx.fillStyle = colors.importantBadgeColor ?? colors.accent;
				if (badgeStyle === 'star') {
					GraphRenderer.traceStarPath(ctx, badgeX, badgeY, 2.2);
					ctx.fill();
				} else if (badgeStyle === 'heart') {
					GraphRenderer.traceHeartPath(ctx, badgeX, badgeY, 2.2);
					ctx.fill();
				} else {
					ctx.beginPath();
					ctx.arc(badgeX, badgeY, 1.35, 0, Math.PI * 2);
					ctx.fill();
				}
			}

			// 绘制标签文本
			const textY = node.y + radius + 5; // 稍微靠近节点一点
			const nodeFontSize = colors?.nodeFontSize ?? GRAPH_STYLE_DEFAULTS.NODE_FONT_SIZE;
			const nodeFontFamily = colors?.fontFamily || 'sans-serif';
			ctx.font = GraphRenderer.buildCanvasFont(nodeFontSize, nodeFontFamily, colors?.nodeFontWeight);
			ctx.textAlign = 'center';
			ctx.textBaseline = 'top';

			// 智能截断名称
			const baseDisplayName = truncateNodeName(node.id);
			const displayName = node.isExited ? `${baseDisplayName} · ${t('relation-graph.node-exited-suffix')}` : baseDisplayName;

			// 可选文字描边底衬（花纹/点阵背景防糊，自带贴纸白边效果）
			const nodeTextStrokeWidth = colors?.nodeTextStrokeWidth ?? GRAPH_STYLE_DEFAULTS.NODE_TEXT_STROKE_WIDTH;
			if (nodeTextStrokeWidth > 0) {
				ctx.save();
				ctx.lineJoin = 'round';
				ctx.miterLimit = 2;
				ctx.lineWidth = nodeTextStrokeWidth;
				ctx.strokeStyle = colors.nodeTextStrokeColor || colors.bgPrimary;
				ctx.strokeText(displayName, node.x, textY);
				ctx.restore();
			}

			// 文字实体
			ctx.fillStyle = isSelected || isHovered ? colors.graphText : (isDimmed ? colors.textFaint : colors.textNormal);
			ctx.fillText(displayName, node.x, textY);

			ctx.restore();
		}
	}

	static traceNodeShapePath(
		ctx: CanvasRenderingContext2D,
		x: number,
		y: number,
		r: number,
		shape: GraphCategoryShape
	): void {
		ctx.beginPath();
		if (shape === 'rounded-rect') {
			const size = r * 1.9;
			const half = size / 2;
			const corner = Math.min(2.2, half * 0.45);
			const left = x - half;
			const top = y - half;
			ctx.moveTo(left + corner, top);
			ctx.lineTo(left + size - corner, top);
			ctx.quadraticCurveTo(left + size, top, left + size, top + corner);
			ctx.lineTo(left + size, top + size - corner);
			ctx.quadraticCurveTo(left + size, top + size, left + size - corner, top + size);
			ctx.lineTo(left + corner, top + size);
			ctx.quadraticCurveTo(left, top + size, left, top + size - corner);
			ctx.lineTo(left, top + corner);
			ctx.quadraticCurveTo(left, top, left + corner, top);
			ctx.closePath();
			return;
		}
		if (shape === 'diamond') {
			const d = r * 1.25;
			ctx.moveTo(x, y - d);
			ctx.lineTo(x + d, y);
			ctx.lineTo(x, y + d);
			ctx.lineTo(x - d, y);
			ctx.closePath();
			return;
		}
		if (shape === 'triangle') {
			const d = r * 1.25;
			ctx.moveTo(x, y - d);
			ctx.lineTo(x + d * 0.95, y + d * 0.78);
			ctx.lineTo(x - d * 0.95, y + d * 0.78);
			ctx.closePath();
			return;
		}
		if (shape === 'hexagon') {
			const d = r * 1.15;
			for (let i = 0; i < 6; i++) {
				const angle = (Math.PI / 3) * i - Math.PI / 6;
				const px = x + Math.cos(angle) * d;
				const py = y + Math.sin(angle) * d;
				if (i === 0) ctx.moveTo(px, py);
				else ctx.lineTo(px, py);
			}
			ctx.closePath();
			return;
		}
		if (shape === 'inverted-triangle') {
			const d = r * 1.25;
			ctx.moveTo(x, y + d);
			ctx.lineTo(x - d * 0.95, y - d * 0.78);
			ctx.lineTo(x + d * 0.95, y - d * 0.78);
			ctx.closePath();
			return;
		}
		if (shape === 'plus') {
			const o = r * 1.18;
			const a = r * 0.48;
			ctx.moveTo(x - a, y - o);
			ctx.lineTo(x + a, y - o);
			ctx.lineTo(x + a, y - a);
			ctx.lineTo(x + o, y - a);
			ctx.lineTo(x + o, y + a);
			ctx.lineTo(x + a, y + a);
			ctx.lineTo(x + a, y + o);
			ctx.lineTo(x - a, y + o);
			ctx.lineTo(x - a, y + a);
			ctx.lineTo(x - o, y + a);
			ctx.lineTo(x - o, y - a);
			ctx.lineTo(x - a, y - a);
			ctx.closePath();
			return;
		}
		if (shape === 'spark') {
			const outer = r * 1.38;
			const diag = r * 0.50 * Math.SQRT1_2;
			ctx.moveTo(x, y - outer);
			ctx.lineTo(x + diag, y - diag);
			ctx.lineTo(x + outer, y);
			ctx.lineTo(x + diag, y + diag);
			ctx.lineTo(x, y + outer);
			ctx.lineTo(x - diag, y + diag);
			ctx.lineTo(x - outer, y);
			ctx.lineTo(x - diag, y - diag);
			ctx.closePath();
			return;
		}
		ctx.arc(x, y, r, 0, Math.PI * 2);
	}

	static parseRgb(str: string, defaultRgb: [number, number, number] = [127, 109, 242]): [number, number, number] {
		if (!str) return defaultRgb;
		let s = str.trim().toLowerCase();
		if (s.startsWith('var(')) return defaultRgb;
		if (s.startsWith('#')) {
			s = s.slice(1);
			if (s.length === 3) s = s.split('').map(c => c + c).join('');
			const num = parseInt(s, 16);
			if (!isNaN(num)) return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
		}
		const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(s);
		if (rgbMatch) return [parseInt(rgbMatch[1], 10), parseInt(rgbMatch[2], 10), parseInt(rgbMatch[3], 10)];
		const srgbMatch = /^color\(\s*srgb\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/.exec(s);
		if (srgbMatch) {
			return [
				Math.round(Math.max(0, Math.min(1, parseFloat(srgbMatch[1]))) * 255),
				Math.round(Math.max(0, Math.min(1, parseFloat(srgbMatch[2]))) * 255),
				Math.round(Math.max(0, Math.min(1, parseFloat(srgbMatch[3]))) * 255)
			];
		}
		return defaultRgb;
	}

	static toRgba(colorStr: string, alpha: number): string {
		const [r, g, b] = GraphRenderer.parseRgb(colorStr);
		const safeAlpha = Math.max(0, Math.min(1, alpha));
		return `rgba(${r}, ${g}, ${b}, ${safeAlpha.toFixed(3)})`;
	}

	static drawStartDot(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, alpha: number = 1.0, radius?: number): void {
		ctx.save();
		ctx.setLineDash([]);
		ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
		ctx.beginPath();
		ctx.arc(x, y, radius ?? GRAPH_STYLE_DEFAULTS.START_DOT_RADIUS, 0, Math.PI * 2);
		ctx.fillStyle = color;
		ctx.fill();
		ctx.restore();
	}

	static drawHollowRing(
		ctx: CanvasRenderingContext2D,
		x: number,
		y: number,
		color: string,
		alpha: number = 1.0,
		radius?: number,
		lineWidth: number = 0.5
	): void {
		if (alpha <= 0.01) return;
		ctx.save();
		ctx.setLineDash([]);
		ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
		ctx.strokeStyle = color;
		ctx.lineWidth = Math.max(0.35, lineWidth * 0.75);
		ctx.beginPath();
		ctx.arc(x, y, radius ?? GRAPH_STYLE_DEFAULTS.END_RING_RADIUS, 0, Math.PI * 2);
		ctx.stroke();
		ctx.restore();
	}

	static drawChevron(
		ctx: CanvasRenderingContext2D,
		x: number,
		y: number,
		directionX: number,
		directionY: number,
		color: string,
		alpha: number = 1.0,
		length: number = GRAPH_STYLE_DEFAULTS.ARROW_LENGTH,
		angleDeg: number = GRAPH_STYLE_DEFAULTS.ARROW_ANGLE_DEG,
		lineWidth: number = GRAPH_STYLE_DEFAULTS.LINE_WIDTH
	): void {
		if (alpha <= 0.01 || length <= 0) return;
		if (Math.hypot(directionX, directionY) === 0) return;

		const directionAngle = Math.atan2(directionY, directionX);
		const wingAngle = Math.max(0, Math.min(89, angleDeg)) * Math.PI / 180;
		const backAngle = directionAngle + Math.PI;
		const firstWingX = x + Math.cos(backAngle - wingAngle) * length;
		const firstWingY = y + Math.sin(backAngle - wingAngle) * length;
		const secondWingX = x + Math.cos(backAngle + wingAngle) * length;
		const secondWingY = y + Math.sin(backAngle + wingAngle) * length;

		ctx.save();
		ctx.setLineDash([]);
		ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
		ctx.strokeStyle = color;
		ctx.lineWidth = Math.max(0.35, lineWidth);
		ctx.beginPath();
		ctx.moveTo(firstWingX, firstWingY);
		ctx.lineTo(x, y);
		ctx.lineTo(secondWingX, secondWingY);
		ctx.stroke();
		ctx.restore();
	}

	static traceRoundedRectPath(
		ctx: CanvasRenderingContext2D,
		x: number,
		y: number,
		width: number,
		height: number,
		radius: number
	): void {
		const r = Math.max(0, Math.min(radius, width / 2, height / 2));
		ctx.beginPath();
		ctx.moveTo(x + r, y);
		ctx.lineTo(x + width - r, y);
		ctx.quadraticCurveTo(x + width, y, x + width, y + r);
		ctx.lineTo(x + width, y + height - r);
		ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
		ctx.lineTo(x + r, y + height);
		ctx.quadraticCurveTo(x, y + height, x, y + height - r);
		ctx.lineTo(x, y + r);
		ctx.quadraticCurveTo(x, y, x + r, y);
		ctx.closePath();
	}

	static traceStarPath(
		ctx: CanvasRenderingContext2D,
		cx: number,
		cy: number,
		outerRadius: number,
		innerRadius: number = outerRadius * 0.46,
		points: number = 5
	): void {
		ctx.beginPath();
		const total = points * 2;
		for (let i = 0; i < total; i++) {
			const r = i % 2 === 0 ? outerRadius : innerRadius;
			const angle = -Math.PI / 2 + (Math.PI * i) / points;
			const px = cx + Math.cos(angle) * r;
			const py = cy + Math.sin(angle) * r;
			if (i === 0) ctx.moveTo(px, py);
			else ctx.lineTo(px, py);
		}
		ctx.closePath();
	}

	static traceHeartPath(
		ctx: CanvasRenderingContext2D,
		cx: number,
		cy: number,
		size: number
	): void {
		const topCurveY = cy - size * 0.35;
		const bottomY = cy + size * 0.92;
		ctx.beginPath();
		ctx.moveTo(cx, bottomY);
		ctx.bezierCurveTo(
			cx - size * 1.18, cy + size * 0.25,
			cx - size * 1.12, cy - size * 0.95,
			cx, topCurveY
		);
		ctx.bezierCurveTo(
			cx + size * 1.12, cy - size * 0.95,
			cx + size * 1.18, cy + size * 0.25,
			cx, bottomY
		);
		ctx.closePath();
	}

	static drawStarMarker(
		ctx: CanvasRenderingContext2D,
		x: number,
		y: number,
		color: string,
		alpha: number = 1.0,
		radius?: number
	): void {
		if (alpha <= 0.01) return;
		const r = (radius ?? GRAPH_STYLE_DEFAULTS.START_DOT_RADIUS) * 1.45;
		ctx.save();
		ctx.setLineDash([]);
		ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
		GraphRenderer.traceStarPath(ctx, x, y, r);
		ctx.fillStyle = color;
		ctx.fill();
		ctx.restore();
	}

	static drawHeartMarker(
		ctx: CanvasRenderingContext2D,
		x: number,
		y: number,
		color: string,
		alpha: number = 1.0,
		radius?: number
	): void {
		if (alpha <= 0.01) return;
		const size = (radius ?? GRAPH_STYLE_DEFAULTS.START_DOT_RADIUS) * 1.45;
		ctx.save();
		ctx.setLineDash([]);
		ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
		GraphRenderer.traceHeartPath(ctx, x, y, size);
		ctx.fillStyle = color;
		ctx.fill();
		ctx.restore();
	}

	static drawMarker(
		ctx: CanvasRenderingContext2D,
		style: GraphMarkerStyle,
		x: number,
		y: number,
		directionX: number,
		directionY: number,
		color: string,
		alpha: number,
		radius: number,
		colors: ThemeColors,
		lineWidth: number
	): void {
		switch (style) {
			case 'ring':
				GraphRenderer.drawHollowRing(ctx, x, y, color, alpha, radius, lineWidth);
				break;
			case 'dot':
				GraphRenderer.drawStartDot(ctx, x, y, color, alpha, radius);
				break;
			case 'arrow':
				GraphRenderer.drawChevron(ctx, x, y, directionX, directionY, color, alpha, colors.arrowLength, colors.arrowAngleDeg, lineWidth);
				break;
			case 'star':
				GraphRenderer.drawStarMarker(ctx, x, y, color, alpha, radius);
				break;
			case 'heart':
				GraphRenderer.drawHeartMarker(ctx, x, y, color, alpha, radius);
				break;
			case 'none':
				break;
		}
	}

	static getMarkerLineInset(style: GraphMarkerStyle, radius: number): number {
		return style === 'ring' ? Math.max(0, radius) : 0;
	}


	static drawFlowPulseStraight(
		ctx: CanvasRenderingContext2D,
		startX: number,
		startY: number,
		endX: number,
		endY: number,
		colors: ThemeColors,
		baseColor: string,
		isBidirectional: boolean = false,
		alpha: number = 1.0,
		lineWidth: number = 0.5,
		animTime: number = performance.now()
	): void {
		if (alpha <= 0.01) return;
		if ((colors.pulseCoreAlpha ?? GRAPH_STYLE_DEFAULTS.PULSE_CORE_ALPHA) <= 0.001 && (colors.pulseGlowAlpha ?? GRAPH_STYLE_DEFAULTS.PULSE_GLOW_ALPHA) <= 0.001) return;

		const period = colors.pulsePeriodMs || GRAPH_STYLE_DEFAULTS.PULSE_PERIOD_MS;
		if (period <= 0) return;
		const trailRatio = colors.pulseTrailRatio ?? GRAPH_STYLE_DEFAULTS.PULSE_TRAIL_RATIO;
		const t = (animTime % period) / period;

		const isDark = colors.isDark ?? true;

		// 深色模式下混合白色产生柔和发光，浅色模式下保持饱和鲜明色与高透明度以确保白底清晰可见，且严格联动外部 alpha 与自定义变量
		const pulseBaseColor = colors.pulseColor || baseColor;
		const headColor = isDark ? GraphRenderer.mixColors(pulseBaseColor, '#ffffff', 0.45) : pulseBaseColor;
		const coreAlpha = colors.pulseCoreAlpha * (isDark ? 0.75 : 1.0) * alpha;
		const glowAlpha = colors.pulseGlowAlpha * (isDark ? 0.55 : 0.60) * alpha;
		const midAlpha = colors.pulseGlowAlpha * (isDark ? 0.45 : 0.60) * alpha;
		const coreLineWidth = isDark ? Math.max(0.6, lineWidth * 1.05) : Math.max(0.75, lineWidth * 1.25);

		if (coreAlpha <= 0.01 && glowAlpha <= 0.01) return;

		const drawBeam = (progress: number, reverse: boolean) => {
			const head = progress * (1 + trailRatio);
			const tail = head - trailRatio;

			const uStart = Math.max(0, tail);
			const uEnd = Math.min(1, head);

			if (uEnd <= uStart + 0.005) return;

			// reverse 模式下起点与终点对调
			const p0x = reverse ? endX : startX;
			const p0y = reverse ? endY : startY;
			const p1x = reverse ? startX : endX;
			const p1y = reverse ? startY : endY;

			const tailX = p0x + (p1x - p0x) * uStart;
			const tailY = p0y + (p1y - p0y) * uStart;
			const headX = p0x + (p1x - p0x) * uEnd;
			const headY = p0y + (p1y - p0y) * uEnd;

			const grad = ctx.createLinearGradient(tailX, tailY, headX, headY);
			grad.addColorStop(0, GraphRenderer.toRgba(pulseBaseColor, 0));
			grad.addColorStop(0.5, GraphRenderer.toRgba(pulseBaseColor, midAlpha));
			grad.addColorStop(1, GraphRenderer.toRgba(headColor, coreAlpha));

			ctx.save();
			ctx.setLineDash([]);
			ctx.lineCap = 'round';

			// 外层柔光晕光束
			ctx.beginPath();
			ctx.moveTo(tailX, tailY);
			ctx.lineTo(headX, headY);
			ctx.strokeStyle = grad;
			ctx.lineWidth = lineWidth * (colors?.pulseGlowRatio ?? GRAPH_STYLE_DEFAULTS.PULSE_GLOW_RATIO);
			ctx.globalAlpha = glowAlpha;
			ctx.stroke();

			// 核心清晰光束
			ctx.beginPath();
			ctx.moveTo(tailX, tailY);
			ctx.lineTo(headX, headY);
			ctx.strokeStyle = grad;
			ctx.lineWidth = coreLineWidth;
			ctx.globalAlpha = coreAlpha;
			ctx.stroke();

			ctx.restore();
		};

		drawBeam(t, false);
		if (isBidirectional) {
			drawBeam(t, true);
		}
	}

	static drawFlowPulseCurved(
		ctx: CanvasRenderingContext2D,
		startX: number,
		startY: number,
		midX: number,
		midY: number,
		endX: number,
		endY: number,
		colors: ThemeColors,
		baseColor: string,
		isBidirectional: boolean = false,
		alpha: number = 1.0,
		lineWidth: number = 0.5,
		animTime: number = performance.now()
	): void {
		if (alpha <= 0.01) return;
		if ((colors.pulseCoreAlpha ?? GRAPH_STYLE_DEFAULTS.PULSE_CORE_ALPHA) <= 0.001 && (colors.pulseGlowAlpha ?? GRAPH_STYLE_DEFAULTS.PULSE_GLOW_ALPHA) <= 0.001) return;

		const period = colors.pulsePeriodMs || GRAPH_STYLE_DEFAULTS.PULSE_PERIOD_MS;
		if (period <= 0) return;
		const trailRatio = colors.pulseTrailRatio ?? GRAPH_STYLE_DEFAULTS.PULSE_TRAIL_RATIO;
		const t = (animTime % period) / period;

		const isDark = colors.isDark ?? true;

		// 深色模式下混合白色产生柔和发光，浅色模式下保持饱和鲜明色与高透明度以确保白底清晰可见，且严格联动外部 alpha 与自定义变量
		const pulseBaseColor = colors.pulseColor || baseColor;
		const headColor = isDark ? GraphRenderer.mixColors(pulseBaseColor, '#ffffff', 0.45) : pulseBaseColor;
		const coreAlpha = colors.pulseCoreAlpha * (isDark ? 0.75 : 1.0) * alpha;
		const glowAlpha = colors.pulseGlowAlpha * (isDark ? 0.55 : 0.60) * alpha;
		const midAlpha = colors.pulseGlowAlpha * (isDark ? 0.45 : 0.60) * alpha;
		const coreLineWidth = isDark ? Math.max(0.6, lineWidth * 1.05) : Math.max(0.75, lineWidth * 1.25);

		if (coreAlpha <= 0.01 && glowAlpha <= 0.01) return;

		const drawBeam = (progress: number, reverse: boolean) => {
			const head = progress * (1 + trailRatio);
			const tail = head - trailRatio;

			const uStart = Math.max(0, tail);
			const uEnd = Math.min(1, head);

			if (uEnd <= uStart + 0.005) return;

			// reverse 模式下起点与终点对调
			const p0x = reverse ? endX : startX;
			const p0y = reverse ? endY : startY;
			const p1x = midX;
			const p1y = midY;
			const p2x = reverse ? startX : endX;
			const p2y = reverse ? startY : endY;

			// 精确贝塞尔曲线局部切割 (De Casteljau)
			const inv0 = 1 - uStart;
			const inv1 = 1 - uEnd;

			const tailX = inv0 * inv0 * p0x + 2 * inv0 * uStart * p1x + uStart * uStart * p2x;
			const tailY = inv0 * inv0 * p0y + 2 * inv0 * uStart * p1y + uStart * uStart * p2y;

			const headX = inv1 * inv1 * p0x + 2 * inv1 * uEnd * p1x + uEnd * uEnd * p2x;
			const headY = inv1 * inv1 * p0y + 2 * inv1 * uEnd * p1y + uEnd * uEnd * p2y;

			const subMidX = inv0 * inv1 * p0x + (uStart + uEnd - 2 * uStart * uEnd) * p1x + uStart * uEnd * p2x;
			const subMidY = inv0 * inv1 * p0y + (uStart + uEnd - 2 * uStart * uEnd) * p1y + uStart * uEnd * p2y;

			const grad = ctx.createLinearGradient(tailX, tailY, headX, headY);
			grad.addColorStop(0, GraphRenderer.toRgba(pulseBaseColor, 0));
			grad.addColorStop(0.5, GraphRenderer.toRgba(pulseBaseColor, midAlpha));
			grad.addColorStop(1, GraphRenderer.toRgba(headColor, coreAlpha));

			ctx.save();
			ctx.setLineDash([]);
			ctx.lineCap = 'round';

			// 外层柔光晕
			ctx.beginPath();
			ctx.moveTo(tailX, tailY);
			ctx.quadraticCurveTo(subMidX, subMidY, headX, headY);
			ctx.strokeStyle = grad;
			ctx.lineWidth = lineWidth * (colors?.pulseGlowRatio ?? GRAPH_STYLE_DEFAULTS.PULSE_GLOW_RATIO);
			ctx.globalAlpha = glowAlpha;
			ctx.stroke();

			// 核心清晰光束
			ctx.beginPath();
			ctx.moveTo(tailX, tailY);
			ctx.quadraticCurveTo(subMidX, subMidY, headX, headY);
			ctx.strokeStyle = grad;
			ctx.lineWidth = coreLineWidth;
			ctx.globalAlpha = coreAlpha;
			ctx.stroke();

			ctx.restore();
		};

		drawBeam(t, false);
		if (isBidirectional) {
			drawBeam(t, true);
		}
	}

	static drawStraightArrow(
		ctx: CanvasRenderingContext2D,
		src: GraphNode,
		tgt: GraphNode,
		colors: ThemeColors,
		isBidirectional: boolean = false,
		isHighlighted: boolean = false,
		isMention: boolean = false,
		alpha: number = 1.0,
		lineWidth: number = 0.5,
		animTime: number = performance.now()
	): void {
		const dx = tgt.x - src.x;
		const dy = tgt.y - src.y;
		const dist = Math.sqrt(dx * dx + dy * dy);
		if (dist === 0) return;

		// 呼吸感间距：从主题变量读取
		const nodeRadius = colors?.nodeRadius ?? GraphRenderer.NODE_RADIUS;
		const gap = nodeRadius + colors.nodeGap;
		if (dist < gap * 2 + 2) {
			ctx.beginPath();
			ctx.moveTo(src.x, src.y);
			ctx.lineTo(tgt.x, tgt.y);
			ctx.stroke();
			return;
		}

		const unitX = dx / dist;
		const unitY = dy / dist;
		const startX = src.x + unitX * gap;
		const startY = src.y + unitY * gap;
		const arrowTipX = tgt.x - unitX * gap;
		const arrowTipY = tgt.y - unitY * gap;

		const baseColor = isHighlighted ? colors.accent : (isMention ? colors.mentionLineColor : colors.graphLine);
		const startAlpha = isBidirectional ? alpha * colors.lineGradientEndAlpha : alpha * colors.lineGradientStartAlpha;
		const endAlpha = alpha * colors.lineGradientEndAlpha;
		const midAlpha = alpha * colors.lineBidiMidAlpha;

		const sourceMarkerRadius = Math.max(0, colors.sourceMarkerRadius * 0.8, lineWidth * (colors.sourceMarkerRadius / 0.8));
		const targetMarkerRadius = Math.max(0, colors.targetMarkerRadius * 0.8, lineWidth * (colors.targetMarkerRadius / 0.8));

		// 空心环从圆周连接，其他标记允许连线延伸到端点，由标记自身覆盖。
		const sourceStyle = isBidirectional ? colors.targetMarker : colors.sourceMarker;
		const sourceRadius = isBidirectional ? targetMarkerRadius : sourceMarkerRadius;
		const sourceInset = GraphRenderer.getMarkerLineInset(sourceStyle, sourceRadius);
		const targetInset = GraphRenderer.getMarkerLineInset(colors.targetMarker, targetMarkerRadius);
		const lineStartX = startX + unitX * sourceInset;
		const lineStartY = startY + unitY * sourceInset;
		const lineEndX = arrowTipX - unitX * targetInset;
		const lineEndY = arrowTipY - unitY * targetInset;

		// 创建流向色彩渐变
		const grad = ctx.createLinearGradient(lineStartX, lineStartY, lineEndX, lineEndY);
		if (isBidirectional) {
			grad.addColorStop(0, GraphRenderer.toRgba(baseColor, startAlpha));
			grad.addColorStop(0.5, GraphRenderer.toRgba(baseColor, midAlpha));
			grad.addColorStop(1, GraphRenderer.toRgba(baseColor, endAlpha));
		} else {
			grad.addColorStop(0, GraphRenderer.toRgba(baseColor, startAlpha));
			grad.addColorStop(1, GraphRenderer.toRgba(baseColor, endAlpha));
		}

		ctx.save();
		ctx.strokeStyle = grad;
		ctx.lineWidth = lineWidth;
		if (isMention) {
			ctx.setLineDash(colors.mentionLineDash);
		} else if (colors.lineDash && colors.lineDash.length > 0) {
			ctx.setLineDash(colors.lineDash);
		}

		ctx.beginPath();
		ctx.moveTo(lineStartX, lineStartY);
		ctx.lineTo(lineEndX, lineEndY);
		ctx.stroke();
		ctx.restore();

		GraphRenderer.drawMarker(ctx, sourceStyle, startX, startY, -unitX, -unitY, baseColor, startAlpha, sourceRadius, colors, lineWidth);
		GraphRenderer.drawMarker(ctx, colors.targetMarker, arrowTipX, arrowTipY, unitX, unitY, baseColor, endAlpha, targetMarkerRadius, colors, lineWidth);

		// 聚焦高亮时的流光脉冲（严格联动线段实际透明度 alpha）
		if (isHighlighted && ((colors.pulseCoreAlpha ?? GRAPH_STYLE_DEFAULTS.PULSE_CORE_ALPHA) > 0.001 || (colors.pulseGlowAlpha ?? GRAPH_STYLE_DEFAULTS.PULSE_GLOW_ALPHA) > 0.001) && (colors.pulsePeriodMs || GRAPH_STYLE_DEFAULTS.PULSE_PERIOD_MS) > 0) {
			GraphRenderer.drawFlowPulseStraight(ctx, lineStartX, lineStartY, lineEndX, lineEndY, colors, baseColor, isBidirectional, alpha, lineWidth, animTime);
		}
	}

	static drawCurvedArrow(
		ctx: CanvasRenderingContext2D,
		src: GraphNode,
		tgt: GraphNode,
		offset: number,
		colors: ThemeColors,
		isBidirectional: boolean = false,
		isHighlighted: boolean = false,
		isMention: boolean = false,
		alpha: number = 1.0,
		lineWidth: number = 0.5,
		animTime: number = performance.now()
	): void {
		const dx = tgt.x - src.x;
		const dy = tgt.y - src.y;
		const dist = Math.sqrt(dx * dx + dy * dy);
		if (dist === 0) return;

		const unitX = dx / dist;
		const unitY = dy / dist;

		// 法向量（垂直于连线方向，用于弧线偏移）
		const normalX = -unitY;
		const normalY = unitX;

		// 控制点：连线中点 + 法向偏移
		const midX = (src.x + tgt.x) / 2 + normalX * offset;
		const midY = (src.y + tgt.y) / 2 + normalY * offset;

		// 起止点缩进到节点边缘，并留出呼吸感间距
		const nodeRadius = colors?.nodeRadius ?? GraphRenderer.NODE_RADIUS;
		const gap = nodeRadius + colors.nodeGap;

		// 根据曲率偏移量，稍微沿法线分开起止点，避免多条不同关系线的端点和箭头完全交叠
		const spread = Math.sign(offset) * Math.min(Math.abs(offset * 0.15), 5);

		const startX = src.x + unitX * gap + normalX * spread;
		const startY = src.y + unitY * gap + normalY * spread;
		const endX = tgt.x - unitX * gap + normalX * spread;
		const endY = tgt.y - unitY * gap + normalY * spread;

		// 计算起点切线方向 (从 start指向 mid)
		const startAngle = Math.atan2(midY - startY, midX - startX);
		const startDirX = Math.cos(startAngle);
		const startDirY = Math.sin(startAngle);
		const endAngle = Math.atan2(endY - midY, endX - midX);
		const endDirX = Math.cos(endAngle);
		const endDirY = Math.sin(endAngle);

		const baseColor = isHighlighted ? colors.accent : (isMention ? colors.mentionLineColor : colors.graphLine);
		const startAlpha = isBidirectional ? alpha * colors.lineGradientEndAlpha : alpha * colors.lineGradientStartAlpha;
		const endAlpha = alpha * colors.lineGradientEndAlpha;
		const midAlpha = alpha * colors.lineBidiMidAlpha;

		const sourceMarkerRadius = Math.max(0, colors.sourceMarkerRadius * 0.8, lineWidth * (colors.sourceMarkerRadius / 0.8));
		const targetMarkerRadius = Math.max(0, colors.targetMarkerRadius * 0.8, lineWidth * (colors.targetMarkerRadius / 0.8));

		// 空心环从圆周连接，其他标记允许连线延伸到端点，由标记自身覆盖。
		const sourceStyle = isBidirectional ? colors.targetMarker : colors.sourceMarker;
		const sourceRadius = isBidirectional ? targetMarkerRadius : sourceMarkerRadius;
		const sourceInset = GraphRenderer.getMarkerLineInset(sourceStyle, sourceRadius);
		const targetInset = GraphRenderer.getMarkerLineInset(colors.targetMarker, targetMarkerRadius);
		const lineStartX = startX + startDirX * sourceInset;
		const lineStartY = startY + startDirY * sourceInset;
		const lineEndX = endX - endDirX * targetInset;
		const lineEndY = endY - endDirY * targetInset;

		// 创建弧线流向色彩渐变
		const grad = ctx.createLinearGradient(lineStartX, lineStartY, lineEndX, lineEndY);
		if (isBidirectional) {
			grad.addColorStop(0, GraphRenderer.toRgba(baseColor, startAlpha));
			grad.addColorStop(0.5, GraphRenderer.toRgba(baseColor, midAlpha));
			grad.addColorStop(1, GraphRenderer.toRgba(baseColor, endAlpha));
		} else {
			grad.addColorStop(0, GraphRenderer.toRgba(baseColor, startAlpha));
			grad.addColorStop(1, GraphRenderer.toRgba(baseColor, endAlpha));
		}

		ctx.save();
		ctx.strokeStyle = grad;
		ctx.lineWidth = lineWidth;
		if (isMention) {
			ctx.setLineDash(colors.mentionLineDash);
		} else if (colors.lineDash && colors.lineDash.length > 0) {
			ctx.setLineDash(colors.lineDash);
		}

		ctx.beginPath();
		ctx.moveTo(lineStartX, lineStartY);
		ctx.quadraticCurveTo(midX, midY, lineEndX, lineEndY);
		ctx.stroke();
		ctx.restore();

		GraphRenderer.drawMarker(ctx, sourceStyle, startX, startY, -startDirX, -startDirY, baseColor, startAlpha, sourceRadius, colors, lineWidth);
		GraphRenderer.drawMarker(ctx, colors.targetMarker, endX, endY, endDirX, endDirY, baseColor, endAlpha, targetMarkerRadius, colors, lineWidth);

		// 聚焦高亮时的流光脉冲（严格联动线段实际透明度 alpha）
		if (isHighlighted && ((colors.pulseCoreAlpha ?? GRAPH_STYLE_DEFAULTS.PULSE_CORE_ALPHA) > 0.001 || (colors.pulseGlowAlpha ?? GRAPH_STYLE_DEFAULTS.PULSE_GLOW_ALPHA) > 0.001) && (colors.pulsePeriodMs || GRAPH_STYLE_DEFAULTS.PULSE_PERIOD_MS) > 0) {
			GraphRenderer.drawFlowPulseCurved(ctx, lineStartX, lineStartY, midX, midY, lineEndX, lineEndY, colors, baseColor, isBidirectional, alpha, lineWidth, animTime);
		}
	}

	private static measureLabel(ctx: CanvasRenderingContext2D, text: string, widths?: Map<string, number>): number {
		const key = `${ctx.font}\u0000${text}`;
		const cached = widths?.get(key);
		if (cached !== undefined) return cached;
		const width = ctx.measureText(text).width;
		widths?.set(key, width);
		return width;
	}

	static drawEdgeLabel(ctx: CanvasRenderingContext2D, src: GraphNode, tgt: GraphNode, label: string, curveOffset: number, isMention: boolean, colors: ThemeColors, labelAlpha: number = 1.0, isHighlighted: boolean = false, labelWidths?: Map<string, number>): void {
		if (!label) return;

		// 计算标签位置：连线中点（弧线时加法向偏移）
		const dx = tgt.x - src.x;
		const dy = tgt.y - src.y;
		const dist = Math.sqrt(dx * dx + dy * dy);

		const unitX = dist > 0 ? dx / dist : 0;
		const unitY = dist > 0 ? dy / dist : 0;
		const normalX = -unitY;
		const normalY = unitX;

		// 恢复到最优雅的 50% 中心点。去除人工滑动的补丁，依靠物理引擎和弧线偏移自然避让
		const labelX = (src.x + tgt.x) / 2 + normalX * curveOffset * 0.5;
		const labelY = (src.y + tgt.y) / 2 + normalY * curveOffset * 0.5;

		ctx.save();
		const labelFontSize = colors?.labelFontSize ?? GRAPH_STYLE_DEFAULTS.LABEL_FONT_SIZE;
		const fontFamily = colors?.fontFamily || 'sans-serif';
		ctx.font = GraphRenderer.buildCanvasFont(labelFontSize, fontFamily, colors?.labelFontWeight);
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';

		ctx.globalAlpha = labelAlpha;

		// 测量文字宽度
		const paddingX = colors?.labelPaddingX ?? GRAPH_STYLE_DEFAULTS.LABEL_PADDING_X;
		const paddingY = colors?.labelPaddingY ?? GRAPH_STYLE_DEFAULTS.LABEL_PADDING_Y;
		const gap = colors?.labelGap ?? GRAPH_STYLE_DEFAULTS.LABEL_GAP;
		const labelRadius = colors?.labelRadius ?? GRAPH_STYLE_DEFAULTS.LABEL_RADIUS;
		const labelBg = colors?.labelBg || colors.bgPrimary;
		const labelBorderWidth = colors?.labelBorderWidth ?? GRAPH_STYLE_DEFAULTS.LABEL_BORDER_WIDTH;
		const labels = label.split('|');
		const widths = labels.map(l => GraphRenderer.measureLabel(ctx, l, labelWidths) + paddingX * 2);
		const totalWidth = widths.reduce((a, b) => a + b, 0) + gap * (labels.length - 1);
		const bgHeight = labelFontSize + paddingY * 2;

		let currentOffset = -totalWidth / 2;

		for (let i = 0; i < labels.length; i++) {
			const w = widths[i];
			const cx = labelX + unitX * (currentOffset + w / 2);
			const cy = labelY + unitY * (currentOffset + w / 2);
			const rx = cx - w / 2;
			const ry = cy - bgHeight / 2;

			// 绘制标签背景：支持圆角胶囊（labelRadius > 0）或默认直角矩形
			ctx.fillStyle = labelBg;
			if (labelRadius > 0) {
				GraphRenderer.traceRoundedRectPath(ctx, rx, ry, w, bgHeight, labelRadius);
				ctx.fill();
				if (labelBorderWidth > 0) {
					ctx.strokeStyle = isHighlighted ? colors.accent : (isMention ? colors.mentionBorderColor : colors.graphLine);
					ctx.lineWidth = labelBorderWidth;
					if (isMention) {
						ctx.setLineDash(colors.mentionLabelDash);
					}
					ctx.stroke();
					if (isMention) {
						ctx.setLineDash([]);
					}
				}
			} else {
				ctx.fillRect(rx, ry, w, bgHeight);
				if (labelBorderWidth > 0) {
					ctx.strokeStyle = isHighlighted ? colors.accent : (isMention ? colors.mentionBorderColor : colors.graphLine);
					ctx.lineWidth = labelBorderWidth;
					if (isMention) {
						ctx.setLineDash(colors.mentionLabelDash); // 提及类型的标签使用虚线边框
					}
					ctx.strokeRect(rx, ry, w, bgHeight);
					if (isMention) {
						ctx.setLineDash([]); // 恢复实线
					}
				}
			}

			// 绘制文字：高亮时使用主要文本色，普通情况使用淡色，提及类型且未高亮时使用更淡的 textFaint
			ctx.fillStyle = isHighlighted ? colors.textNormal : (isMention ? colors.mentionTextColor : colors.textMuted);
			ctx.fillText(labels[i], cx, cy);

			currentOffset += w + gap;
		}

		ctx.restore();
	}

	static mixColors(color1: string, color2: string, weight2 = 0.5): string {
		const c1 = GraphRenderer.parseRgb(color1);
		const c2 = GraphRenderer.parseRgb(color2);
		const w2 = Math.max(0, Math.min(1, weight2));
		const w1 = 1 - w2;
		const r = Math.round(c1[0] * w1 + c2[0] * w2);
		const g = Math.round(c1[1] * w1 + c2[1] * w2);
		const b = Math.round(c1[2] * w1 + c2[2] * w2);
		return `rgb(${r}, ${g}, ${b})`;
	}

	static getNodeTypeColor(typeStr: string, colors: ThemeColors): string {
		if (typeStr.includes('主角') || typeStr.toLowerCase().includes('protagonist')) {
			// 主角类型保持显著高亮，优先使用专属主角混色
			return colors.protagonistTypeColor || GraphRenderer.mixColors(colors.accent, '#ef4444', 0.8);
		}

		let hash = 0;
		for (let i = 0; i < typeStr.length; i++) {
			hash = typeStr.charCodeAt(i) + ((hash << 5) - hash);
		}
		const index = Math.abs(hash) % colors.typePalette.length;
		// typePalette 已基于 --interactive-accent 在 oklch 空间生成，直接使用避免 sRGB 二次混色发灰
		return colors.typePalette[index] || colors.accent;
	}
}
