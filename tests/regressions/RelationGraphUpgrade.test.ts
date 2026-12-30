import { describe, expect, it, vi } from 'vitest';
import type { TFile } from 'obsidian';
import {
	GRAPH_CATEGORY_SHAPES,
	assignCategoryShapes,
	collectGraphMilestones,
	getNextCategoryShape,
	projectGraphSnapshot,
	resolveCategoryShape,
	resolveLoreFileCategory,
	type GraphDataset,
	type GraphFilterState,
	type RawGraphNodeRecord
} from '../../src/services/lore/LoreGraphProjectionService';
import type { LoreProgressContext } from '../../src/services/lore/LoreEvolutionService';
import {
	RelationGraphManager,
	reconcileGraphData,
	type GraphData,
	type GraphEdge,
	type GraphNode
} from '../../src/services/RelationGraphManager';
import { GraphInteractionController, type GraphInteractionCallbacks } from '../../src/ui/components/GraphInteractionController';
import { GraphRenderer, type EdgeRenderTask, type GraphRenderState } from '../../src/ui/components/GraphRenderer';

function makeFile(path: string): TFile {
	return {
		path,
		name: path.split('/').pop() || path,
		basename: (path.split('/').pop() || path).replace(/\.md$/i, ''),
		extension: 'md',
		stat: { mtime: 1, ctime: 1, size: 1 }
	} as unknown as TFile;
}

function makeProgressCtx(): LoreProgressContext {
	const orderedChapters = [
		{ path: 'book/第1章.md', basename: '第1章', volumeName: '第一卷', index: 0 },
		{ path: 'book/第2章.md', basename: '第2章', volumeName: '第一卷', index: 1 },
		{ path: 'book/第3章.md', basename: '第3章', volumeName: '第二卷', index: 2 },
		{ path: 'book/第4章.md', basename: '第4章', volumeName: '第二卷', index: 3 }
	];
	return {
		orderedChapters,
		chapterIndexByPath: new Map(orderedChapters.map(c => [c.path, c.index])),
		chapterIndexByName: new Map(orderedChapters.map(c => [c.basename.toLowerCase(), c.index])),
		volumeBounds: new Map([
			['第一卷', { start: 0, end: 1 }],
			['第二卷', { start: 2, end: 3 }]
		]),
		timelineNodes: [
			{ index: 0, time: '开篇', nodeId: 'tl_start', chapterIndices: [0], estimatedChapterIndex: 0 },
			{ index: 1, time: '大变', nodeId: 'tl_turn', chapterIndices: [2], estimatedChapterIndex: 2 }
		],
		timelineNodeById: new Map([
			['tl_start', { index: 0, time: '开篇', nodeId: 'tl_start', chapterIndices: [0], estimatedChapterIndex: 0 }],
			['tl_turn', { index: 1, time: '大变', nodeId: 'tl_turn', chapterIndices: [2], estimatedChapterIndex: 2 }]
		]),
		timelineNodeByName: new Map([
			['开篇', { index: 0, time: '开篇', nodeId: 'tl_start', chapterIndices: [0], estimatedChapterIndex: 0 }],
			['大变', { index: 1, time: '大变', nodeId: 'tl_turn', chapterIndices: [2], estimatedChapterIndex: 2 }]
		])
	};
}

function makeDataset(): GraphDataset {
	const ctx = makeProgressCtx();
	const charFile = makeFile('book/设定/人物.md');
	const factionFile = makeFile('book/设定/势力.md');
	const itemFile = makeFile('book/设定/物品.md');

	const nodes: RawGraphNodeRecord[] = [
		{
			id: '林栖',
			file: charFile,
			sourcePath: charFile.path,
			heading: '林栖',
			categoryKey: 'file:人物',
			categoryLabel: '人物',
			shape: resolveCategoryShape('人物', 0),
			nodeType: '主角',
			isProtagonist: true,
			important: true,
			firstAppearanceIdx: 0,
			appearanceCount: 4,
			mentionTargets: ['赤霄剑'],
			relations: [
				// Global relation
				{ label: '同门', target: '沈砚' },
				// Chapter 1 bound relation (should be included in initial!)
				{ label: '外门弟子', target: '青云宗', scope: { kind: 'chapter', start: '第1章' } },
				// Volume 1 bound relation starting at Ch1 (should be included in initial!)
				{ label: '同行', target: '苏明月', scope: { kind: 'volume', start: '第一卷' } },
				// Ch1 timeline-bound relation (should be included in initial!)
				{ label: '誓约', target: '沈砚', scope: { kind: 'timeline', start: '开篇', nodeId: 'tl_start' } },
				// Later relation at Ch3 (index 2)
				{ label: '挚友', target: '沈砚', scope: { kind: 'chapter', start: '第3章' }, important: true },
				// Removal event at Ch4 (index 3)
				{ label: '外门弟子', target: '青云宗', removed: true, removedAt: { kind: 'chapter', start: '第4章' } }
			]
		},
		{
			id: '沈砚',
			file: charFile,
			sourcePath: charFile.path,
			heading: '沈砚',
			categoryKey: 'file:人物',
			categoryLabel: '人物',
			shape: resolveCategoryShape('人物', 0),
			nodeType: '配角',
			important: true,
			firstAppearanceIdx: 0,
			appearanceCount: 3,
			mentionTargets: [],
			relations: []
		},
		{
			id: '苏明月',
			file: charFile,
			sourcePath: charFile.path,
			heading: '苏明月',
			categoryKey: 'file:人物',
			categoryLabel: '人物',
			shape: resolveCategoryShape('人物', 0),
			nodeType: '配角',
			important: false,
			firstAppearanceIdx: 2,
			appearanceCount: 2,
			mentionTargets: [],
			exit: { exited: true, scope: { kind: 'chapter', start: '第4章' } },
			relations: []
		},
		{
			id: '青云宗',
			file: factionFile,
			sourcePath: factionFile.path,
			heading: '青云宗',
			categoryKey: 'file:势力',
			categoryLabel: '势力',
			shape: resolveCategoryShape('势力', 1),
			nodeType: '宗门',
			important: true,
			firstAppearanceIdx: 0,
			appearanceCount: 2,
			mentionTargets: [],
			relations: []
		},
		{
			id: '赤霄剑',
			file: itemFile,
			sourcePath: itemFile.path,
			heading: '赤霄剑',
			categoryKey: 'file:物品',
			categoryLabel: '物品',
			shape: resolveCategoryShape('物品', 2),
			nodeType: '法宝',
			important: false,
			firstAppearanceIdx: null,
			appearanceCount: 0,
			mentionTargets: [],
			relations: []
		}
	];

	return {
		bookPath: 'book',
		nodes,
		categories: [
			{ key: 'file:人物', label: '人物', shape: 'circle' },
			{ key: 'file:势力', label: '势力', shape: 'rounded-rect' },
			{ key: 'file:物品', label: '物品', shape: 'triangle' }
		],
		types: ['主角', '配角', '宗门', '法宝'],
		milestones: collectGraphMilestones(nodes, ctx),
		progressCtx: ctx,
		currentChapterIdx: 2,
		currentChapterLabel: '第3章',
		latestChapterIdx: 3,
		latestChapterLabel: '第4章',
		hasChapters: true
	};
}

function baseFilter(overrides: Partial<GraphFilterState> = {}): GraphFilterState {
	return {
		timeMode: 'latest',
		milestoneId: null,
		selectedCategories: null,
		selectedTypes: null,
		hideUnappeared: false,
		hideExited: false,
		importantOnly: false,
		hideIsolated: false,
		showMentions: false,
		...overrides
	};
}

describe('LoreGraphProjectionService', () => {
	it('initial mode includes global, Ch1, Vol1-from-Ch1, and Ch1-bound timeline relations only', () => {
		const dataset = makeDataset();
		const res = projectGraphSnapshot(dataset, baseFilter({ timeMode: 'initial' }));

		expect(res.targetIdx).toBe(0);
		const labels = res.graphData.edges.map(e => `${e.source}:${e.label}:${e.target}`);
		expect(labels).toContain('林栖:同门:沈砚');
		expect(labels).toContain('林栖:外门弟子:青云宗');
		expect(labels).toContain('林栖:同行:苏明月');
		expect(labels).toContain('林栖:誓约:沈砚');
		expect(labels).not.toContain('林栖:挚友:沈砚');
	});

	it('current and milestone modes highlight evolved and removed_now edges', () => {
		const dataset = makeDataset();
		const currentRes = projectGraphSnapshot(dataset, baseFilter({ timeMode: 'current' }));
		expect(currentRes.changedEdgeCount).toBeGreaterThanOrEqual(1);
		const evolved = currentRes.graphData.edges.find(e => e.label === '挚友' && e.target === '沈砚');
		expect(evolved?.diffStatus).toBe('changed');
		expect(evolved?.prevLabel).toBeTruthy();

		const ms4 = dataset.milestones.find(m => m.targetIdx === 3);
		expect(ms4).toBeDefined();
		const msRes = projectGraphSnapshot(dataset, baseFilter({
			timeMode: 'milestone',
			milestoneId: ms4!.id
		}));
		const removedEdge = msRes.graphData.edges.find(e => e.label === '外门弟子' && e.target === '青云宗');
		expect(removedEdge?.diffStatus).toBe('removed_now');
		expect(msRes.removedEdgeCount).toBe(1);
		expect(msRes.exitedNowCount).toBe(1);
	});

	it('hideUnappeared strictly filters nodes relative to the selected node', () => {
		const dataset = makeDataset();
		const atInitial = projectGraphSnapshot(dataset, baseFilter({ timeMode: 'initial', hideUnappeared: true }));
		const initIds = atInitial.graphData.nodes.map(n => n.id);
		expect(initIds).toContain('林栖');
		expect(initIds).not.toContain('苏明月'); // firstAppearanceIdx = 2 > 0
		expect(initIds).not.toContain('赤霄剑'); // never appeared

		const atCurrent = projectGraphSnapshot(dataset, baseFilter({ timeMode: 'current', hideUnappeared: true }));
		const curIds = atCurrent.graphData.nodes.map(n => n.id);
		expect(curIds).toContain('苏明月'); // firstAppearanceIdx = 2 <= 2
		expect(curIds).not.toContain('赤霄剑'); // never appeared
	});

	it('supports hideExited, category/type filtering, importantOnly, hideIsolated, and showMentions', () => {
		const dataset = makeDataset();
		const withMentions = projectGraphSnapshot(dataset, baseFilter({ showMentions: true }));
		expect(withMentions.graphData.edges.some(e => e.type === 'mention' && e.target === '赤霄剑')).toBe(true);

		const noMentionsNoIsolated = projectGraphSnapshot(dataset, baseFilter({ showMentions: false, hideIsolated: true }));
		expect(noMentionsNoIsolated.graphData.nodes.map(n => n.id)).not.toContain('赤霄剑');

		const noExited = projectGraphSnapshot(dataset, baseFilter({ timeMode: 'latest', hideExited: true }));
		expect(noExited.graphData.nodes.map(n => n.id)).not.toContain('苏明月');

		const onlyFaction = projectGraphSnapshot(dataset, baseFilter({ selectedCategories: ['file:势力'] }));
		expect(onlyFaction.graphData.nodes.map(n => n.id)).toEqual(['青云宗']);

		const onlyImportant = projectGraphSnapshot(dataset, baseFilter({ importantOnly: true }));
		expect(onlyImportant.graphData.nodes.map(n => n.id)).not.toContain('赤霄剑');
	});

	it('collectGraphMilestones deduplicates, propagates important flags, and sorts ascending', () => {
		const dataset = makeDataset();
		expect(dataset.milestones.length).toBe(2);
		expect(dataset.milestones[0].targetIdx).toBe(2);
		expect(dataset.milestones[0].important).toBe(true);
		expect(dataset.milestones[1].targetIdx).toBe(3);
		expect(dataset.milestones[1].evolutionCount).toBe(2); // relation removal + exit
	});

	it('reconcileGraphData preserves existing node coordinates while updating new metadata', () => {
		const file = makeFile('book/设定/人物.md');
		const current: GraphData = {
			nodes: [{
				id: '林栖',
				file,
				heading: '林栖',
				x: 123,
				y: 456,
				vx: 0,
				vy: 0,
				pinned: true,
				categoryKey: 'file:人物',
				shape: 'circle',
				isExited: false
			}],
			edges: []
		};
		const incoming: GraphData = {
			nodes: [{
				id: '林栖',
				file,
				heading: '林栖',
				x: 0,
				y: 0,
				vx: 0,
				vy: 0,
				pinned: false,
				categoryKey: 'file:人物',
				shape: 'diamond',
				isExited: true,
				important: true
			}],
			edges: []
		};

		const result = reconcileGraphData(current, incoming, 600, 400);
		expect(result.nodesChanged).toBe(true);
		expect(current.nodes[0].x).toBe(123);
		expect(current.nodes[0].y).toBe(456);
		expect(current.nodes[0].pinned).toBe(true);
		expect(current.nodes[0].shape).toBe('diamond');
		expect(current.nodes[0].isExited).toBe(true);
		expect(current.nodes[0].important).toBe(true);
	});

	it('current mode updates when active chapter changes and stays distinct from latest', () => {
		const dataset = makeDataset();
		dataset.currentChapterIdx = 1;
		dataset.currentChapterLabel = '第2章';
		const atCh2 = projectGraphSnapshot(dataset, baseFilter({ timeMode: 'current' }));
		expect(atCh2.effectiveTimeMode).toBe('current');
		expect(atCh2.currentFallbackToLatest).toBe(false);
		expect(atCh2.targetIdx).toBe(1);
		expect(atCh2.activeChapterLabel).toBe('第2章');
		expect(atCh2.graphData.edges.some(e => e.label === '挚友' && e.target === '沈砚')).toBe(false);
		expect(atCh2.graphData.edges.some(e => e.label === '外门弟子' && e.target === '青云宗')).toBe(true);

		dataset.currentChapterIdx = 2;
		dataset.currentChapterLabel = '第3章';
		const atCh3 = projectGraphSnapshot(dataset, baseFilter({ timeMode: 'current' }));
		expect(atCh3.targetIdx).toBe(2);
		expect(atCh3.activeChapterLabel).toBe('第3章');
		expect(atCh3.graphData.edges.some(e => e.label === '挚友' && e.target === '沈砚')).toBe(true);
		expect(atCh3.graphData.edges.some(e => e.label === '外门弟子' && e.target === '青云宗')).toBe(true);

		const atLatest = projectGraphSnapshot(dataset, baseFilter({ timeMode: 'latest' }));
		expect(atLatest.targetIdx).toBe(3);
		expect(atLatest.graphData.edges.some(e => e.label === '外门弟子' && e.target === '青云宗')).toBe(false);
	});
});

describe('GraphInteractionController focus lock & edge label priority', () => {
	function createMockCanvas(width = 600, height = 400) {
		const listeners = new Map<string, Set<(e: unknown) => void>>();
		const windowListeners = new Map<string, Set<(e: unknown) => void>>();
		const mockWindow = {
			addEventListener: vi.fn((type: string, fn: (e: unknown) => void) => {
				if (!windowListeners.has(type)) windowListeners.set(type, new Set());
				windowListeners.get(type)!.add(fn);
			}),
			removeEventListener: vi.fn((type: string, fn: (e: unknown) => void) => {
				windowListeners.get(type)?.delete(fn);
			})
		};

		return {
			ownerDocument: { defaultView: mockWindow as unknown as Window },
			getBoundingClientRect: () => ({
				left: 0,
				top: 0,
				right: width,
				bottom: height,
				width,
				height,
				x: 0,
				y: 0,
				toJSON: () => {}
			}),
			addEventListener: vi.fn((type: string, fn: (e: unknown) => void) => {
				if (!listeners.has(type)) listeners.set(type, new Set());
				listeners.get(type)!.add(fn);
			}),
			removeEventListener: vi.fn((type: string, fn: (e: unknown) => void) => {
				listeners.get(type)?.delete(fn);
			}),
			classList: {
				toggle: vi.fn(),
				remove: vi.fn(),
				add: vi.fn(),
				contains: vi.fn(() => false)
			},
			setCssStyles: vi.fn(),
			dispatch: (type: string, event: unknown) => {
				listeners.get(type)?.forEach(fn => fn(event));
			},
			dispatchWindow: (type: string, event: unknown) => {
				windowListeners.get(type)?.forEach(fn => fn(event));
			}
		};
	}

	function setupFixture() {
		const canvas = createMockCanvas();
		const file = makeFile('book/设定/人物.md');
		const hero: GraphNode = { id: 'Hero', heading: 'Hero', file, x: 100, y: 200, vx: 0, vy: 0, pinned: false };
		const ally: GraphNode = { id: 'Ally', heading: 'Ally', file, x: 300, y: 200, vx: 0, vy: 0, pinned: false };
		const rival: GraphNode = { id: 'Rival', heading: 'Rival', file, x: 100, y: 360, vx: 0, vy: 0, pinned: false };
		// Dimmed unrelated node placed directly under the Hero -> Ally label pill
		const dimmed: GraphNode = { id: 'Dimmed', heading: 'Dimmed', file, x: 200, y: 200, vx: 0, vy: 0, pinned: false };

		const edgeAlly: GraphEdge = { source: 'Hero', target: 'Ally', label: '挚友', type: 'explicit' };
		const edgeRival: GraphEdge = { source: 'Hero', target: 'Rival', label: '宿敌', type: 'explicit' };
		const layout: GraphData = { nodes: [hero, ally, rival, dimmed], edges: [edgeAlly, edgeRival] };

		const edgeTasks: EdgeRenderTask[] = [
			{
				edge: edgeAlly,
				src: hero,
				tgt: ally,
				drawMode: 'default',
				offset: 0,
				isHighlighted: true,
				isDimmed: false,
				isMention: false,
				showLabel: true,
				labelX: 200,
				labelY: 200,
				bgWidth: 30,
				bgHeight: 14,
				priority: 1100,
				isOverlapped: false
			},
			{
				edge: edgeRival,
				src: hero,
				tgt: rival,
				drawMode: 'default',
				offset: 0,
				isHighlighted: true,
				isDimmed: false,
				isMention: false,
				showLabel: true,
				labelX: 100,
				labelY: 280,
				bgWidth: 30,
				bgHeight: 14,
				priority: 1100,
				isOverlapped: true
			}
		];

		const state: GraphRenderState = {
			scale: 1,
			panX: 0,
			panY: 0,
			selectedNode: hero,
			hoveredNode: null,
			localFocusNode: null,
			edgeOffsetMap: new Map(),
			edgeDrawModeMap: new Map(),
			combinedLabelMap: new Map(),
			graphData: layout,
			lastEdgeTasks: edgeTasks
		};

		const callbacks: GraphInteractionCallbacks = {
			requestRender: vi.fn(),
			onNodeDoubleClick: vi.fn(),
			onBackgroundDoubleClick: vi.fn(),
			onNodeHover: vi.fn(),
			onNodeDragStart: vi.fn(),
			onNodeDrag: vi.fn(),
			onNodeDragEnd: vi.fn(),
			onEdgeClick: vi.fn(),
			onBackgroundClick: vi.fn()
		};

		const controller = new GraphInteractionController(canvas as unknown as HTMLCanvasElement, state, callbacks);
		controller.updateLayout(layout);
		controller.bindEvents();

		return { canvas, state, callbacks, controller, hero, ally, rival, dimmed, edgeAlly, edgeRival };
	}

	it('preserves selectedNode and opens edge when clicking a highlighted label over a dimmed node', () => {
		const { canvas, state, callbacks, controller, hero, edgeAlly } = setupFixture();

		canvas.dispatch('mousemove', { clientX: 200, clientY: 200, preventDefault: vi.fn() });
		expect(state.hoveredNode).toBeNull();
		expect(callbacks.onNodeHover).not.toHaveBeenCalled();
		expect(canvas.classList.toggle).toHaveBeenCalledWith('is-pointer', true);

		canvas.dispatch('mousedown', { button: 0, clientX: 200, clientY: 200, preventDefault: vi.fn() });
		expect(state.selectedNode).toBe(hero);
		expect(callbacks.onNodeDragStart).not.toHaveBeenCalled();

		canvas.dispatchWindow('mouseup', { clientX: 200, clientY: 200, preventDefault: vi.fn() });
		expect(state.selectedNode).toBe(hero);
		expect(callbacks.onEdgeClick).toHaveBeenCalledWith(edgeAlly, 200, 200);
		expect(callbacks.onBackgroundClick).not.toHaveBeenCalled();

		controller.unbindEvents();
	});

	it('allows quickly clicking multiple highlighted labels (including overlapped) without clearing focus or double-clicking background', () => {
		const { canvas, state, callbacks, controller, hero, edgeAlly, edgeRival } = setupFixture();

		canvas.dispatch('mousedown', { button: 0, clientX: 200, clientY: 200, preventDefault: vi.fn() });
		canvas.dispatchWindow('mouseup', { clientX: 200, clientY: 200, preventDefault: vi.fn() });

		canvas.dispatch('mousedown', { button: 0, clientX: 100, clientY: 280, preventDefault: vi.fn() });
		canvas.dispatchWindow('mouseup', { clientX: 100, clientY: 280, preventDefault: vi.fn() });

		expect(state.selectedNode).toBe(hero);
		expect(callbacks.onEdgeClick).toHaveBeenNthCalledWith(1, edgeAlly, 200, 200);
		expect(callbacks.onEdgeClick).toHaveBeenNthCalledWith(2, edgeRival, 100, 280);
		expect(callbacks.onBackgroundDoubleClick).not.toHaveBeenCalled();

		controller.unbindEvents();
	});

	it('ignores hover on dimmed background nodes and only clears focus on background click, not pan drag', () => {
		const { canvas, state, callbacks, controller, hero, dimmed } = setupFixture();
		dimmed.x = 450;
		dimmed.y = 320;

		// Hovering dimmed node does nothing
		canvas.dispatch('mousemove', { clientX: 450, clientY: 320, preventDefault: vi.fn() });
		expect(state.hoveredNode).toBeNull();
		expect(callbacks.onNodeHover).not.toHaveBeenCalled();

		// Panning from empty background preserves focus
		canvas.dispatch('mousedown', { button: 0, clientX: 50, clientY: 50, preventDefault: vi.fn() });
		canvas.dispatch('mousemove', { clientX: 80, clientY: 70, preventDefault: vi.fn() });
		canvas.dispatchWindow('mouseup', { clientX: 80, clientY: 70, preventDefault: vi.fn() });
		expect(state.selectedNode).toBe(hero);
		expect(callbacks.onBackgroundClick).not.toHaveBeenCalled();

		// Clicking empty/dimmed area clears focus and notifies background click
		canvas.dispatch('mousedown', { button: 0, clientX: 450, clientY: 320, preventDefault: vi.fn() });
		canvas.dispatchWindow('mouseup', { clientX: 450, clientY: 320, preventDefault: vi.fn() });
		expect(state.selectedNode).toBeNull();
		expect(callbacks.onBackgroundClick).toHaveBeenCalledTimes(1);

		controller.unbindEvents();
	});

	it('keeps active neighbor hover, click switch, and double-click working in focus mode', () => {
		const { canvas, state, callbacks, controller, ally } = setupFixture();

		canvas.dispatch('mousemove', { clientX: 300, clientY: 200, preventDefault: vi.fn() });
		expect(state.hoveredNode).toBe(ally);
		expect(callbacks.onNodeHover).toHaveBeenCalledWith(ally, expect.anything());

		canvas.dispatch('mousedown', { button: 0, clientX: 300, clientY: 200, preventDefault: vi.fn() });
		expect(state.selectedNode).toBe(ally);
		canvas.dispatchWindow('mouseup', { clientX: 300, clientY: 200, preventDefault: vi.fn() });

		canvas.dispatch('mousedown', { button: 0, clientX: 300, clientY: 200, preventDefault: vi.fn() });
		expect(callbacks.onNodeDoubleClick).toHaveBeenCalledWith(ally);

		controller.unbindEvents();
	});

	it('supports touch tap on highlighted label without losing focus and clears focus on background tap', () => {
		const { canvas, state, callbacks, controller, hero, edgeAlly } = setupFixture();

		canvas.dispatch('touchstart', { touches: [{ clientX: 200, clientY: 200 }], preventDefault: vi.fn() });
		expect(state.selectedNode).toBe(hero);
		canvas.dispatch('touchend', { touches: [], changedTouches: [{ clientX: 200, clientY: 200 }], preventDefault: vi.fn() });
		expect(state.selectedNode).toBe(hero);
		expect(callbacks.onEdgeClick).toHaveBeenCalledWith(edgeAlly, 200, 200);

		canvas.dispatch('touchstart', { touches: [{ clientX: 50, clientY: 50 }], preventDefault: vi.fn() });
		canvas.dispatch('touchend', { touches: [], changedTouches: [{ clientX: 50, clientY: 50 }], preventDefault: vi.fn() });
		expect(state.selectedNode).toBeNull();
		expect(callbacks.onBackgroundClick).toHaveBeenCalledTimes(1);

		controller.unbindEvents();
	});
});

describe('GraphInteractionController touch pinch-to-zoom', () => {
	function setupPinchFixture(initial?: { scale?: number; panX?: number; panY?: number; selectedNode?: GraphNode | null }) {
		const listeners = new Map<string, Set<(e: unknown) => void>>();
		const mockWindow = {
			addEventListener: vi.fn(),
			removeEventListener: vi.fn()
		};
		const canvas = {
			ownerDocument: { defaultView: mockWindow as unknown as Window },
			getBoundingClientRect: () => ({
				left: 100,
				top: 80,
				right: 700,
				bottom: 480,
				width: 600,
				height: 400,
				x: 100,
				y: 80,
				toJSON: () => {}
			}),
			addEventListener: vi.fn((type: string, fn: (e: unknown) => void) => {
				if (!listeners.has(type)) listeners.set(type, new Set());
				listeners.get(type)!.add(fn);
			}),
			removeEventListener: vi.fn((type: string, fn: (e: unknown) => void) => {
				listeners.get(type)?.delete(fn);
			}),
			classList: {
				toggle: vi.fn(),
				remove: vi.fn(),
				add: vi.fn(),
				contains: vi.fn(() => false)
			},
			setCssStyles: vi.fn(),
			dispatch: (type: string, event: unknown) => {
				listeners.get(type)?.forEach(fn => fn(event));
			}
		};

		const file = makeFile('book/设定/人物.md');
		const hero: GraphNode = { id: 'Hero', heading: 'Hero', file, x: 300, y: 200, vx: 0, vy: 0, pinned: false };
		const layout: GraphData = { nodes: [hero], edges: [] };
		const state: GraphRenderState = {
			scale: initial?.scale ?? 1,
			panX: initial?.panX ?? 0,
			panY: initial?.panY ?? 0,
			selectedNode: initial?.selectedNode ?? null,
			hoveredNode: null,
			localFocusNode: null,
			edgeOffsetMap: new Map(),
			edgeDrawModeMap: new Map(),
			combinedLabelMap: new Map(),
			graphData: layout,
			lastEdgeTasks: []
		};
		const callbacks: GraphInteractionCallbacks = {
			requestRender: vi.fn(),
			onNodeDoubleClick: vi.fn(),
			onBackgroundDoubleClick: vi.fn(),
			onNodeHover: vi.fn(),
			onNodeDragStart: vi.fn(),
			onNodeDrag: vi.fn(),
			onNodeDragEnd: vi.fn(),
			onEdgeClick: vi.fn(),
			onBackgroundClick: vi.fn()
		};
		const controller = new GraphInteractionController(canvas as unknown as HTMLCanvasElement, state, callbacks);
		controller.updateLayout(layout);
		controller.bindEvents();
		return { canvas, state, callbacks, controller, hero };
	}

	it('keeps canvas center pinned when pinching at the center', () => {
		const { canvas, state, controller } = setupPinchFixture({ scale: 1, panX: 0, panY: 0 });

		// Canvas center in client coordinates is (100 + 300, 80 + 200) = (400, 280)
		canvas.dispatch('touchstart', {
			touches: [{ clientX: 350, clientY: 280 }, { clientX: 450, clientY: 280 }],
			preventDefault: vi.fn()
		});
		canvas.dispatch('touchmove', {
			touches: [{ clientX: 300, clientY: 280 }, { clientX: 500, clientY: 280 }],
			preventDefault: vi.fn()
		});

		expect(state.scale).toBeCloseTo(2, 5);
		expect(state.panX).toBeCloseTo(0, 5);
		expect(state.panY).toBeCloseTo(0, 5);

		controller.unbindEvents();
	});

	it('locks the graph point under fingers during off-center pinch with midpoint pan', () => {
		const { canvas, state, controller } = setupPinchFixture({ scale: 1, panX: 20, panY: -10 });

		// Start pinch at canvas-local (450, 140) => client (550, 220), distance 100
		canvas.dispatch('touchstart', {
			touches: [{ clientX: 500, clientY: 220 }, { clientX: 600, clientY: 220 }],
			preventDefault: vi.fn()
		});
		// Move midpoint to canvas-local (480, 160) => client (580, 240), distance 200
		canvas.dispatch('touchmove', {
			touches: [{ clientX: 480, clientY: 240 }, { clientX: 680, clientY: 240 }],
			preventDefault: vi.fn()
		});

		expect(state.scale).toBeCloseTo(2, 5);
		expect(state.panX).toBeCloseTo(-80, 5);
		expect(state.panY).toBeCloseTo(60, 5);

		controller.unbindEvents();
	});

	it('guards against zero initial pinch distance and does not clear selectedNode on pinch release', () => {
		const { canvas, state, callbacks, controller, hero } = setupPinchFixture({ scale: 1, panX: 15, panY: -5 });
		state.selectedNode = hero;

		// Zero initial distance
		canvas.dispatch('touchstart', {
			touches: [{ clientX: 400, clientY: 280 }, { clientX: 400, clientY: 280 }],
			preventDefault: vi.fn()
		});
		canvas.dispatch('touchmove', {
			touches: [{ clientX: 350, clientY: 280 }, { clientX: 450, clientY: 280 }],
			preventDefault: vi.fn()
		});

		expect(Number.isFinite(state.scale)).toBe(true);
		expect(Number.isFinite(state.panX)).toBe(true);
		expect(Number.isFinite(state.panY)).toBe(true);
		expect(state.scale).toBe(1);
		expect(state.panX).toBe(15);
		expect(state.panY).toBe(-5);

		// Valid pinch then 2 -> 1 -> 0 release without moving the remaining finger
		canvas.dispatch('touchstart', {
			touches: [{ clientX: 350, clientY: 280 }, { clientX: 450, clientY: 280 }],
			preventDefault: vi.fn()
		});
		canvas.dispatch('touchmove', {
			touches: [{ clientX: 300, clientY: 280 }, { clientX: 500, clientY: 280 }],
			preventDefault: vi.fn()
		});
		canvas.dispatch('touchend', {
			touches: [{ clientX: 300, clientY: 280 }],
			changedTouches: [{ clientX: 500, clientY: 280 }],
			preventDefault: vi.fn()
		});
		canvas.dispatch('touchend', {
			touches: [],
			changedTouches: [{ clientX: 300, clientY: 280 }],
			preventDefault: vi.fn()
		});

		expect(state.selectedNode).toBe(hero);
		expect(callbacks.onBackgroundClick).not.toHaveBeenCalled();

		controller.unbindEvents();
	});
});

describe('Category shapes (8 options, language-agnostic Option B) & v4.3.5 graph theme vars', () => {
	it('defines 8 unique category shapes and draws all 8 in traceNodeShapePath without throwing', () => {
		expect(GRAPH_CATEGORY_SHAPES).toHaveLength(8);
		expect(new Set(GRAPH_CATEGORY_SHAPES).size).toBe(8);

		const ctx = {
			beginPath: vi.fn(),
			moveTo: vi.fn(),
			lineTo: vi.fn(),
			quadraticCurveTo: vi.fn(),
			closePath: vi.fn(),
			arc: vi.fn()
		} as unknown as CanvasRenderingContext2D;

		for (const shape of GRAPH_CATEGORY_SHAPES) {
			expect(() => GraphRenderer.traceNodeShapePath(ctx, 50, 50, 4, shape)).not.toThrow();
		}
		expect(getNextCategoryShape('spark')).toBe('circle');
	});

	it('assigns 8 distinct shapes across arbitrary names with zero collisions and preserves persisted shapes', () => {
		const cats = [
			{ key: 'c1', label: '妖兽' },
			{ key: 'c2', label: '境界' },
			{ key: 'c3', label: 'Magia' },
			{ key: 'c4', label: '神器' },
			{ key: 'c5', label: 'ダンジョン' },
			{ key: 'c6', label: '조직' },
			{ key: 'c7', label: 'Chronicle' },
			{ key: 'c8', label: '秘术' }
		];

		const first = assignCategoryShapes(cats);
		expect(first.changed).toBe(true);
		expect(new Set(first.categories.map(c => c.shape)).size).toBe(8);

		// Reorder categories and add a custom override + new category
		const reordered = [
			{ key: 'c3', label: 'Magia' },
			{ key: 'c1', label: '妖兽' },
			{ key: 'c9', label: 'Extra' }
		];
		const persisted = { ...first.shapeMap, c1: 'spark' as const };
		const second = assignCategoryShapes(reordered, persisted);
		expect(second.categories.find(c => c.key === 'c1')?.shape).toBe('spark');
		expect(second.categories.find(c => c.key === 'c3')?.shape).toBe(first.shapeMap.c3);
		expect(second.categories.find(c => c.key === 'c9')?.shape).toBeTruthy();
		expect(second.changed).toBe(true);
	});

	it('reads v4.3.5 graph evolution and exited theme CSS variables in getThemeColors', () => {
		const vars: Record<string, string> = {
			'--wna-rg-diff-changed-color': '#112233',
			'--wna-rg-diff-removed-color': '#445566',
			'--wna-rg-important-badge-color': '#778899',
			'--wna-rg-exited-ring-color': '#aaaaaa',
			'--wna-rg-exited-node-alpha': '0.35'
		};
		const mockWin = {
			getComputedStyle: () => ({
				getPropertyValue: (name: string) => vars[name] ?? ''
			})
		};
		const mockEl = {
			ownerDocument: {
				body: { classList: { contains: (cls: string) => cls === 'theme-dark' } },
				defaultView: mockWin
			}
		} as unknown as HTMLElement;

		const colors = GraphRenderer.getThemeColors(mockEl);
		expect(colors.diffChangedColor).toBe('#112233');
		expect(colors.diffRemovedColor).toBe('#445566');
		expect(colors.importantBadgeColor).toBe('#778899');
		expect(colors.exitedRingColor).toBe('#aaaaaa');
		expect(colors.exitedNodeAlpha).toBeCloseTo(0.35, 5);
	});
});

describe('Folder-as-category resolution across local and series-shared lore', () => {
	const loreCandidates = new Set(['设定', 'Lore']);
	const seriesCandidates = new Set(['系列设定', 'Series']);

	it('unifies local subfolder single-file entries under their top-level category folder', () => {
		const a = resolveLoreFileCategory({
			filePath: 'BookA/设定/人物/张三.md',
			basename: '张三',
			hasLevel2Headings: false,
			loreFolderPath: 'BookA/设定',
			loreCandidates,
			seriesCandidates
		});
		const b = resolveLoreFileCategory({
			filePath: 'BookA/设定/人物/主角团/李四.md',
			basename: '李四',
			hasLevel2Headings: false,
			loreFolderPath: 'BookA/设定',
			loreCandidates,
			seriesCandidates
		});
		expect(a).toEqual({ key: 'dir:人物', label: '人物' });
		expect(b).toEqual({ key: 'dir:人物', label: '人物' });
	});

	it('strips series-shared wrapper folder for both local and sibling borrowed lore', () => {
		expect(resolveLoreFileCategory({
			filePath: 'BookA/设定/系列设定/人物/赵六.md',
			basename: '赵六',
			hasLevel2Headings: false,
			loreFolderPath: 'BookA/设定',
			loreCandidates,
			seriesCandidates
		})).toEqual({ key: 'dir:人物', label: '人物' });

		expect(resolveLoreFileCategory({
			filePath: 'BookA/设定/系列设定/势力.md',
			basename: '势力',
			hasLevel2Headings: true,
			loreFolderPath: 'BookA/设定',
			loreCandidates,
			seriesCandidates
		})).toEqual({ key: 'file:势力', label: '势力' });

		expect(resolveLoreFileCategory({
			filePath: 'BookB/设定/系列设定/人物/王五.md',
			basename: '王五',
			hasLevel2Headings: false,
			loreFolderPath: 'BookA/设定',
			loreCandidates,
			seriesCandidates
		})).toEqual({ key: 'dir:人物', label: '人物' });

		expect(resolveLoreFileCategory({
			filePath: 'BookB/设定/系列设定/势力.md',
			basename: '势力',
			hasLevel2Headings: true,
			loreFolderPath: 'BookA/设定',
			loreCandidates,
			seriesCandidates
		})).toEqual({ key: 'file:势力', label: '势力' });
	});

	it('falls back to parent folder for unmatched single-file entries and basename for multi-entry files', () => {
		expect(resolveLoreFileCategory({
			filePath: 'CustomRoot/妖兽/白泽.md',
			basename: '白泽',
			hasLevel2Headings: false,
			loreFolderPath: 'BookA/设定',
			loreCandidates,
			seriesCandidates
		})).toEqual({ key: 'dir:妖兽', label: '妖兽' });

		expect(resolveLoreFileCategory({
			filePath: 'CustomRoot/人物.md',
			basename: '人物',
			hasLevel2Headings: true,
			loreFolderPath: 'BookA/设定',
			loreCandidates,
			seriesCandidates
		})).toEqual({ key: 'file:人物', label: '人物' });
	});

	it('merges local and sibling series-shared single-file entries into one dir category in buildGraphDataset', async () => {
		const localHero = makeFile('BookA/设定/人物/林渊.md');
		const borrowedAlly = makeFile('BookB/设定/系列设定/人物/苏清.md');
		const fileContents = new Map<string, string>([
			[localHero.path, '---\n类型: 主角\n---\n描述'],
			[borrowedAlly.path, '---\n类型: 队友\n---\n描述']
		]);

		const mockApp = {
			vault: {
				cachedRead: vi.fn(async (f: TFile) => fileContents.get(f.path) ?? '')
			},
			metadataCache: {
				getFileCache: vi.fn(() => ({ headings: [], frontmatter: {} }))
			}
		};
		const mockPlugin = {
			settings: { workspaceFolders: [''] },
			characterManager: {
				findLoreFolder: vi.fn(() => ({ path: 'BookA/设定' })),
				getLoreCandidates: vi.fn(() => loreCandidates),
				getSeriesLoreCandidates: vi.fn(() => seriesCandidates),
				getCharacterFile: vi.fn(() => null)
			}
		};

		const manager = new RelationGraphManager(mockApp as never, mockPlugin as never);
		const dataset = await manager.buildGraphDataset(localHero, { files: [localHero, borrowedAlly] });

		expect(dataset.categories).toHaveLength(1);
		expect(dataset.categories[0].key).toBe('dir:人物');
		expect(dataset.categories[0].label).toBe('人物');
		expect(dataset.nodes.map(n => n.categoryKey)).toEqual(['dir:人物', 'dir:人物']);
		expect(dataset.nodes[0].shape).toBe(dataset.nodes[1].shape);
	});
});
