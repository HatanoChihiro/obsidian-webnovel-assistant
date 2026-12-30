import type { TFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { GraphRenderer, GRAPH_STYLE_DEFAULTS, type GraphRenderState, type ThemeColors } from '../../src/ui/components/GraphRenderer';
import { GraphInteractionController } from '../../src/ui/components/GraphInteractionController';
import type { GraphNode } from '../../src/services/RelationGraphManager';

function createNode(id: string, x: number, y: number, extra?: Partial<GraphNode>): GraphNode {
	return {
		id,
		file: {} as TFile,
		heading: '',
		x,
		y,
		vx: 0,
		vy: 0,
		pinned: false,
		...extra,
	};
}

function createMockCanvasContext() {
	const calls: Array<{ name: string; args: unknown[] }> = [];
	const record = (name: string) => vi.fn((...args: unknown[]) => {
		calls.push({ name, args });
	});

	const ctx = {
		font: '',
		fillStyle: '',
		strokeStyle: '',
		lineWidth: 1,
		lineJoin: 'miter',
		miterLimit: 10,
		globalAlpha: 1,
		shadowColor: '',
		shadowBlur: 0,
		textAlign: 'left',
		textBaseline: 'alphabetic',
		save: record('save'),
		restore: record('restore'),
		beginPath: record('beginPath'),
		closePath: record('closePath'),
		moveTo: record('moveTo'),
		lineTo: record('lineTo'),
		quadraticCurveTo: record('quadraticCurveTo'),
		bezierCurveTo: record('bezierCurveTo'),
		arc: record('arc'),
		fill: record('fill'),
		stroke: record('stroke'),
		fillRect: record('fillRect'),
		strokeRect: record('strokeRect'),
		fillText: record('fillText'),
		strokeText: record('strokeText'),
		setLineDash: record('setLineDash'),
		measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
		createLinearGradient: vi.fn(() => ({
			addColorStop: vi.fn(),
		})),
	} as unknown as CanvasRenderingContext2D;

	return { ctx, calls };
}

function createMockThemeElement(vars: Record<string, string>, isDark = false): HTMLElement {
	const mockWin = {
		getComputedStyle: () => ({
			getPropertyValue: (name: string) => vars[name] ?? '',
		}),
	};
	return {
		ownerDocument: {
			body: { classList: { contains: (cls: string) => (isDark ? cls === 'theme-dark' : cls === 'theme-light') } },
			defaultView: mockWin,
		},
	} as unknown as HTMLElement;
}

describe('GraphRenderer customizable theme tokens', () => {
	it('parses all new customizable CSS variables in getThemeColors', () => {
		const el = createMockThemeElement({
			'--wna-rg-source-marker': 'star',
			'--wna-rg-target-marker': 'heart',
			'--wna-rg-important-badge-style': 'star',
			'--wna-rg-node-stroke-width': '1.6',
			'--wna-rg-node-stroke-color': '#5c3d34',
			'--wna-rg-node-highlight-stroke-color': '#ec6b8b',
			'--wna-rg-node-font-weight': '600',
			'--wna-rg-node-text-stroke-width': '2.4',
			'--wna-rg-node-text-stroke-color': '#fff9f5',
			'--wna-rg-label-radius': '999',
			'--wna-rg-label-bg': '#fff1ea',
			'--wna-rg-label-border-width': '1.2',
			'--wna-rg-label-font-weight': '700',
			'--wna-rg-line-dash': '4, 2',
		});

		const colors = GraphRenderer.getThemeColors(el);
		expect(colors.sourceMarker).toBe('star');
		expect(colors.targetMarker).toBe('heart');
		expect(colors.importantBadgeStyle).toBe('star');
		expect(colors.nodeStrokeWidth).toBeCloseTo(1.6, 5);
		expect(colors.nodeStrokeColor).toBe('#5c3d34');
		expect(colors.nodeHighlightStrokeColor).toBe('#ec6b8b');
		expect(colors.nodeFontWeight).toBe('600');
		expect(colors.nodeTextStrokeWidth).toBeCloseTo(2.4, 5);
		expect(colors.nodeTextStrokeColor).toBe('#fff9f5');
		expect(colors.labelRadius).toBe(999);
		expect(colors.labelBg).toBe('#fff1ea');
		expect(colors.labelBorderWidth).toBeCloseTo(1.2, 5);
		expect(colors.labelFontWeight).toBe('700');
		expect(colors.lineDash).toEqual([4, 2]);
	});

	it('falls back safely for missing or invalid token values', () => {
		const el = createMockThemeElement({
			'--wna-rg-source-marker': 'invalid-marker',
			'--wna-rg-target-marker': 'nope',
			'--wna-rg-important-badge-style': 'triangle',
			'--wna-rg-node-stroke-width': '-3',
			'--wna-rg-node-text-stroke-width': '-1',
			'--wna-rg-node-font-weight': 'superbold',
			'--wna-rg-label-radius': '-5',
			'--wna-rg-label-border-width': '-2',
			'--wna-rg-label-font-weight': '999',
			'--wna-rg-line-dash': 'none',
		});

		const colors = GraphRenderer.getThemeColors(el);
		expect(colors.sourceMarker).toBe(GRAPH_STYLE_DEFAULTS.SOURCE_MARKER);
		expect(colors.targetMarker).toBe(GRAPH_STYLE_DEFAULTS.TARGET_MARKER);
		expect(colors.importantBadgeStyle).toBe('dot');
		expect(colors.nodeStrokeWidth).toBe(0);
		expect(colors.nodeTextStrokeWidth).toBe(0);
		expect(colors.nodeFontWeight).toBe('400');
		expect(colors.labelRadius).toBe(0);
		expect(colors.labelBorderWidth).toBe(0);
		expect(colors.labelFontWeight).toBe('400');
		expect(colors.lineDash).toEqual([]);

		expect(GraphRenderer.parseDashPattern('0, 0')).toEqual([]);
		expect(GraphRenderer.parseDashPattern('abc, 3')).toEqual([3]);
		expect(GraphRenderer.buildCanvasFont(10, 'sans-serif', '400')).toBe('10px sans-serif');
		expect(GraphRenderer.buildCanvasFont(10, 'sans-serif', '600')).toBe('600 10px sans-serif');
	});

	it('renders node stroke, text stroke, and star/heart important badges in drawNodes', () => {
		const { ctx, calls } = createMockCanvasContext();
		const node = createNode('小莓', 50, 50, { important: true });
		const state: GraphRenderState = {
			scale: 1,
			panX: 0,
			panY: 0,
			selectedNode: null,
			hoveredNode: null,
			localFocusNode: null,
			edgeDrawModeMap: new Map(),
			edgeOffsetMap: new Map(),
			combinedLabelMap: new Map(),
			graphData: { nodes: [node], edges: [] },
		};
		const baseColors: ThemeColors = {
			...GraphRenderer.getThemeColors(createMockThemeElement({})),
			nodeStrokeWidth: 1.5,
			nodeStrokeColor: '#5c3d34',
			nodeTextStrokeWidth: 2.5,
			nodeTextStrokeColor: '#fff9f5',
			nodeFontWeight: '600',
			importantBadgeStyle: 'star',
		};

		GraphRenderer.drawNodes(ctx, baseColors, [], state);
		expect(calls.some(c => c.name === 'stroke')).toBe(true);
		expect(calls.some(c => c.name === 'strokeText')).toBe(true);
		expect(calls.some(c => c.name === 'lineTo')).toBe(true);

		const heartCtx = createMockCanvasContext();
		GraphRenderer.drawNodes(heartCtx.ctx, { ...baseColors, importantBadgeStyle: 'heart' }, [], state);
		expect(heartCtx.calls.some(c => c.name === 'bezierCurveTo')).toBe(true);
	});

	it('renders pill edge labels when labelRadius > 0 and uses custom background/border', () => {
		const { ctx, calls } = createMockCanvasContext();
		const src = createNode('A', 0, 0);
		const tgt = createNode('B', 100, 0);
		const colors: ThemeColors = {
			...GraphRenderer.getThemeColors(createMockThemeElement({})),
			labelRadius: 999,
			labelBg: '#fff1ea',
			labelBorderWidth: 1.2,
			labelFontWeight: '700',
		};

		GraphRenderer.drawEdgeLabel(ctx, src, tgt, '搭档', 0, false, colors, 1, false);
		expect(calls.some(c => c.name === 'quadraticCurveTo')).toBe(true);
		expect(calls.some(c => c.name === 'fill')).toBe(true);
		expect(calls.some(c => c.name === 'stroke')).toBe(true);
		expect(calls.some(c => c.name === 'fillRect')).toBe(false);
		expect(calls.some(c => c.name === 'strokeRect')).toBe(false);
	});

	it('applies custom lineDash and renders star/heart markers on straight and curved edges', () => {
		const src = createNode('A', 0, 0);
		const tgt = createNode('B', 120, 0);
		const colors: ThemeColors = {
			...GraphRenderer.getThemeColors(createMockThemeElement({})),
			sourceMarker: 'star',
			targetMarker: 'heart',
			lineDash: [3, 2],
		};

		const straight = createMockCanvasContext();
		GraphRenderer.drawStraightArrow(straight.ctx, src, tgt, colors, false, false, false, 1, 1, 0);
		expect(straight.calls.some(c => c.name === 'setLineDash' && JSON.stringify(c.args[0]) === '[3,2]')).toBe(true);
		expect(straight.calls.some(c => c.name === 'bezierCurveTo')).toBe(true);

		const curved = createMockCanvasContext();
		GraphRenderer.drawCurvedArrow(curved.ctx, src, tgt, 20, colors, false, false, false, 1, 1, 0);
		expect(curved.calls.some(c => c.name === 'setLineDash' && JSON.stringify(c.args[0]) === '[3,2]')).toBe(true);
		expect(curved.calls.some(c => c.name === 'bezierCurveTo')).toBe(true);
	});
});

describe('GraphInteractionController semantic cursor classes', () => {
	it('toggles is-pointer and is-grabbing classes without writing inline style.cursor', () => {
		const classSet = new Set<string>();
		const listeners = new Map<string, Array<(e: unknown) => void>>();
		const setCssStyles = vi.fn();
		const canvas = {
			width: 400,
			height: 300,
			classList: {
				toggle: (cls: string, force?: boolean) => {
					const shouldAdd = force ?? !classSet.has(cls);
					if (shouldAdd) classSet.add(cls);
					else classSet.delete(cls);
					return shouldAdd;
				},
				remove: (...classes: string[]) => {
					for (const cls of classes) classSet.delete(cls);
				},
				contains: (cls: string) => classSet.has(cls),
			},
			setCssStyles,
			getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
			addEventListener: (type: string, fn: (e: unknown) => void) => {
				const arr = listeners.get(type) ?? [];
				arr.push(fn);
				listeners.set(type, arr);
			},
			removeEventListener: (type: string, fn: (e: unknown) => void) => {
				const arr = listeners.get(type) ?? [];
				listeners.set(type, arr.filter(item => item !== fn));
			},
			ownerDocument: {
				defaultView: {
					addEventListener: (type: string, fn: (e: unknown) => void) => {
						const arr = listeners.get(`win:${type}`) ?? [];
						arr.push(fn);
						listeners.set(`win:${type}`, arr);
					},
					removeEventListener: (type: string, fn: (e: unknown) => void) => {
						const arr = listeners.get(`win:${type}`) ?? [];
						listeners.set(`win:${type}`, arr.filter(item => item !== fn));
					},
				},
			},
		} as unknown as HTMLCanvasElement;

		const node = createNode('A', 200, 150);
		const state: GraphRenderState = {
			scale: 1,
			panX: 0,
			panY: 0,
			selectedNode: null,
			hoveredNode: null,
			localFocusNode: null,
			edgeDrawModeMap: new Map(),
			edgeOffsetMap: new Map(),
			combinedLabelMap: new Map(),
			graphData: { nodes: [node], edges: [] },
		};

		const controller = new GraphInteractionController(canvas, state, {
			requestRender: vi.fn(),
			onNodeDoubleClick: vi.fn(),
			onBackgroundDoubleClick: vi.fn(),
			onNodeHover: vi.fn(),
			onNodeDragStart: vi.fn(),
			onNodeDrag: vi.fn(),
			onNodeDragEnd: vi.fn(),
		});
		controller.updateLayout(state.graphData);
		controller.bindEvents();

		const emit = (key: string, event: unknown) => {
			for (const fn of listeners.get(key) ?? []) fn(event);
		};

		// Hover node -> is-pointer
		emit('mousemove', { clientX: 200, clientY: 150 });
		expect(classSet.has('is-pointer')).toBe(true);
		expect(setCssStyles).not.toHaveBeenCalled();

		// Leave canvas -> removes is-pointer
		emit('mouseleave', {});
		expect(classSet.has('is-pointer')).toBe(false);

		// Press background -> is-grabbing, mouseup -> clears is-grabbing
		emit('mousedown', { clientX: 10, clientY: 10, button: 0, preventDefault: vi.fn() });
		expect(classSet.has('is-grabbing')).toBe(true);
		emit('win:mouseup', { clientX: 10, clientY: 10, button: 0 });
		expect(classSet.has('is-grabbing')).toBe(false);

		// Press node and unbind -> cleans up both classes
		emit('mousemove', { clientX: 200, clientY: 150 });
		emit('mousedown', { clientX: 200, clientY: 150, button: 0, preventDefault: vi.fn() });
		expect(classSet.has('is-grabbing')).toBe(true);
		controller.unbindEvents();
		expect(classSet.has('is-pointer')).toBe(false);
		expect(classSet.has('is-grabbing')).toBe(false);
		expect(setCssStyles).not.toHaveBeenCalled();
	});
});
