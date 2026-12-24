import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockElement } from './mocks/MockElement';
import {
	GraphWorkspaceController,
	type GraphWorkspacePluginContext
} from '../src/ui/components/graph/GraphWorkspaceController';
import type { GraphData, GraphNode } from '../src/services/RelationGraphManager';
import { GraphRenderer, type GraphRenderState, type ThemeColors } from '../src/ui/components/GraphRenderer';
import { LoreCardRenderer } from '../src/ui/components/LoreCardRenderer';
import { LoreHoverPopover } from '../src/ui/LoreHoverPopover';

const { MockTFile } = vi.hoisted(() => {
	class HoistedMockTFile {
		extension = 'md';
		basename: string;
		stat = { mtime: 1 };
		parent: { path: string } | null = null;
		constructor(public name: string, public path: string, parentPath = '') {
			this.basename = name.replace(/\.md$/, '');
			if (parentPath) {
				this.parent = { path: parentPath };
			}
		}
	}
	return { MockTFile: HoistedMockTFile };
});

(MockElement.prototype as unknown as { getBoundingClientRect: () => unknown; getContext: () => unknown }).getBoundingClientRect = () => ({
	width: 800,
	height: 600,
	top: 0,
	left: 0,
	right: 800,
	bottom: 600
});
(MockElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ({
	clearRect: vi.fn(),
	save: vi.fn(),
	restore: vi.fn(),
	scale: vi.fn(),
	translate: vi.fn()
});

vi.stubGlobal('window', {
	requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
	setTimeout: (cb: () => void, ms?: number) => setTimeout(cb, ms),
	clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
});

vi.stubGlobal('ResizeObserver', class {
	observe = vi.fn();
	disconnect = vi.fn();
});

vi.mock('obsidian', () => {
	class MockComponent {
		private loaded = false;
		load(): void { this.loaded = true; }
		unload(): void {
			if (!this.loaded) return;
			this.loaded = false;
			this.onunload();
		}
		onunload(): void {}
		register(_cb: () => void): void {}
		registerEvent(): void {}
	}

	return {
		Component: MockComponent,
		Modal: class {
			modalEl = new MockElement('modal');
			contentEl = new MockElement('modal-content');
			open(): void {}
			close(): void {}
		},
		Setting: class {
			setName() { return this; }
			setHeading() { return this; }
		},
		MarkdownRenderer: { render: vi.fn() },
		Platform: { isMobile: false },
		TFile: MockTFile,
		Notice: class {},
		setIcon: vi.fn(),
		setTooltip: vi.fn()
	};
});

vi.mock('../src/services/ForceLayoutEngine', () => ({
	ForceLayoutEngine: class {
		nodes: unknown[] = [];
		edges: unknown[] = [];
		destroy = vi.fn();
		initNodes = vi.fn();
		initEdges = vi.fn();
		setDimensions = vi.fn();
		tick = vi.fn();
		isSettled = vi.fn().mockReturnValue(true);
		updateData = vi.fn();
		reheat = vi.fn();
		resize = vi.fn();
		reset = vi.fn();
	}
}));

vi.mock('../src/ui/components/GraphRenderer', () => ({
	GraphRenderer: {
		drawGraph: vi.fn(),
		computeThemeColors: vi.fn().mockReturnValue({}),
		getThemeColors: vi.fn().mockReturnValue({}),
		releaseColorProbe: vi.fn(),
		buildEdgeOffsets: vi.fn(),
		render: vi.fn()
	}
}));

const capturedGraphCallbacks: Array<Record<string, (...args: unknown[]) => unknown>> = [];

vi.mock('../src/ui/components/GraphInteractionController', () => ({
	GraphInteractionController: class {
		constructor(_canvas: unknown, _state: unknown, callbacks: Record<string, (...args: unknown[]) => unknown>) {
			capturedGraphCallbacks.push(callbacks);
		}
		bindEvents = vi.fn();
		unbindEvents = vi.fn();
		updateLayout = vi.fn();
	}
}));

vi.mock('../src/i18n', () => ({
	t: (key: string) => key
}));

describe('graph render work per frame', () => {
	const node = (id: string, x: number, y: number): GraphData['nodes'][number] => ({
		id, heading: id, x, y, vx: 0, vy: 0, pinned: false,
		file: new MockTFile('lore.md', 'Novel/lore.md') as unknown as import('obsidian').TFile
	});
	it('indexes focus neighbors while preserving overlap and simultaneous focus fading', async () => {
		const { GraphRenderer } = await vi.importActual<typeof import('../src/ui/components/GraphRenderer')>('../src/ui/components/GraphRenderer');
		const nodes = ['A', 'B', 'C', 'D', 'E'].map((id, i) => node(id, i * 100, 0));
		const data: GraphData = { nodes, edges: [] };
		const tasks = [[0, 1, true], [0, 1, false], [2, 0, true], [3, 4, false]].map(([src, tgt, overlap]) => ({
			src: nodes[Number(src)], tgt: nodes[Number(tgt)], isOverlapped: overlap
		})) as import('../src/ui/components/GraphRenderer').EdgeRenderTask[];
		const state = { graphData: data, selectedNode: nodes[0], hoveredNode: null } as GraphRenderState;
		let alpha = 1;
		const drawn: number[] = [];
		const ctx = new Proxy({}, {
			get: (_o, key) => key === 'fillText' ? () => { drawn.push(alpha); } : () => {},
			set: (_o, key, value: unknown) => { if (key === 'globalAlpha') alpha = Number(value); return true; }
		}) as CanvasRenderingContext2D;
		const filter = vi.spyOn(tasks, 'filter');
		GraphRenderer.drawNodes(ctx, {} as ThemeColors, tasks, state);
		expect(drawn.splice(0)).toEqual([1, 1, 0.35, 0.15, 0.15]);
		state.hoveredNode = nodes[3];
		GraphRenderer.drawNodes(ctx, {} as ThemeColors, tasks, state);
		expect(drawn.splice(0)).toEqual([0.3, 1, 0.35, 0.15, 0.15]);
		state.selectedNode = null;
		GraphRenderer.drawNodes(ctx, {} as ThemeColors, tasks, state);
		expect(drawn.splice(0)).toEqual([0.3, 0.3, 0.3, 1, 1]);
		tasks[3].isOverlapped = true;
		GraphRenderer.drawNodes(ctx, {} as ThemeColors, tasks, state);
		expect(drawn.splice(0)).toEqual([0.3, 0.3, 0.3, 1, 0.35]);
		expect(filter).not.toHaveBeenCalled();
	});
	it('indexes endpoints once, keeps first duplicate identity, and resolves replacement nodes on the next frame', async () => {
		const { GraphRenderer } = await vi.importActual<typeof import('../src/ui/components/GraphRenderer')>('../src/ui/components/GraphRenderer');
		const first = node('A', 0, 0);
		const target = node('B', 100, 100);
		const data: GraphData = { nodes: [first, target, node('A', 999, 999)],
			edges: [{ source: 'A', target: 'B', label: '', type: 'explicit' }] };
		const state = { graphData: data, scale: 1, edgeDrawModeMap: new Map(), edgeOffsetMap: new Map(), combinedLabelMap: new Map() } as GraphRenderState;
		const ctx = new Proxy({}, { get: (_o, key) => key === 'createLinearGradient' ? () => ({ addColorStop: () => {} }) : () => {}, set: () => true }) as CanvasRenderingContext2D;
		const find = vi.spyOn(data.nodes, 'find');
		const tasks = GraphRenderer.renderEdges(ctx, {} as ThemeColors, state);
		expect(tasks[0].src).toBe(first);
		expect(tasks[0].tgt).toBe(target);
		expect(find).not.toHaveBeenCalled();
		const replacement = { ...first, x: 50 };
		data.nodes[0] = replacement as GraphData['nodes'][number];
		expect(GraphRenderer.renderEdges(ctx, {} as ThemeColors, state)[0].src).toBe(replacement);
		find.mockRestore();
	});

	it('shares label measurements within one frame and refreshes them for changed typography', async () => {
		const { GraphRenderer } = await vi.importActual<typeof import('../src/ui/components/GraphRenderer')>('../src/ui/components/GraphRenderer');
		const data: GraphData = { nodes: [node('A', 0, 0), node('B', 100, 100)],
			edges: [{ source: 'A', target: 'B', label: 'shared|label', type: 'explicit' }] };
		const state = { graphData: data, scale: 1, edgeDrawModeMap: new Map(), edgeOffsetMap: new Map(), combinedLabelMap: new Map() } as GraphRenderState;
		let font = '12px serif';
		const fonts: string[] = [];
		const measureText = vi.fn(() => ({ width: Number.parseFloat(font) * 3 }));
		const ctx = new Proxy({}, {
			get: (_o, key) => {
				if (key === 'font') return font;
				if (key === 'measureText') return measureText;
				if (key === 'save') return () => { fonts.push(font); };
				if (key === 'restore') return () => { font = fonts.pop()!; };
				if (key === 'createLinearGradient') return () => ({ addColorStop: () => {} });
				return () => {};
			},
			set: (_o, key, value: unknown) => { if (key === 'font') font = String(value); return true; }
		}) as CanvasRenderingContext2D;
		const colors = { labelFontSize: 10, fontFamily: 'sans-serif' } as ThemeColors;
		GraphRenderer.renderEdges(ctx, colors, state);
		// Two labels measured once in the label font and once in the incoming clipping font.
		expect(measureText).toHaveBeenCalledTimes(4);
		expect(font).toBe('12px serif');
		colors.labelFontSize = 20;
		const tasks = GraphRenderer.renderEdges(ctx, colors, state);
		expect(measureText).toHaveBeenCalledTimes(8);
		expect(tasks[0].bgWidth).toBeGreaterThan(120);
	});
});

describe('GraphWorkspaceController reload stability & empty recovery', () => {
	let plugin: GraphWorkspacePluginContext;
	let mockApp: {
		vault: {
			getAbstractFileByPath: ReturnType<typeof vi.fn>;
		};
		metadataCache: {
			on: ReturnType<typeof vi.fn>;
		};
		workspace: {
			on: ReturnType<typeof vi.fn>;
		};
	};

	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		mockApp = {
			vault: {
				getAbstractFileByPath: vi.fn()
			},
			metadataCache: {
				on: vi.fn(() => ({ id: 'meta-evt' }))
			},
			workspace: {
				on: vi.fn(() => ({ id: 'ws-evt' }))
			}
		};
		plugin = {
			app: mockApp as never,
			settings: {
				enableLorePopover: false,
				enableMobileLorePopover: false,
				lorePopoverCollapse: false
			},
			characterManager: {
				ensureInitialized: vi.fn().mockResolvedValue(undefined),
				getBookPathForFile: vi.fn(() => 'BookA'),
				getCharacterFile: vi.fn(() => null),
				isLorePath: vi.fn(() => true)
			},
			relationGraphManager: {
				buildGraphData: vi.fn().mockResolvedValue({ nodes: [], edges: [] })
			}
		};
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('avoids stale graph result after switching file input during pending load', async () => {
		const fileA = new MockTFile('A.md', 'BookA/设定/A.md', 'BookA/设定') as unknown as import('obsidian').TFile;
		const fileB = new MockTFile('B.md', 'BookA/设定/B.md', 'BookA/设定') as unknown as import('obsidian').TFile;

		let resolveA!: (val: GraphData) => void;
		let resolveB!: (val: GraphData) => void;
		plugin.relationGraphManager.buildGraphData = vi.fn().mockImplementation((file: { path: string }) => {
			if (file.path === fileA.path) {
				return new Promise<GraphData>(r => { resolveA = r; });
			}
			return new Promise<GraphData>(r => { resolveB = r; });
		});

		const container = new MockElement('div');
		const controller = new GraphWorkspaceController({
			app: mockApp as never,
			plugin,
			container: container as never,
			bookPath: 'BookA'
		});

		const loadA = controller.load({ primaryFile: fileA, bookPath: 'BookA' });
		const loadB = controller.load({ primaryFile: fileB, bookPath: 'BookA' });

		expect(plugin.relationGraphManager.buildGraphData).toHaveBeenCalledWith(fileA);
		expect(plugin.relationGraphManager.buildGraphData).toHaveBeenCalledWith(fileB);

		resolveB({ nodes: [{ id: 'Bob', heading: 'Bob', file: fileB, x: 0, y: 0, vx: 0, vy: 0, pinned: false }], edges: [] });
		await loadB;

		resolveA({ nodes: [{ id: 'Alice', heading: 'Alice', file: fileA, x: 0, y: 0, vx: 0, vy: 0, pinned: false }], edges: [] });
		await loadA;

		expect(controller.getGraphData().nodes[0].id).toBe('Bob');
		controller.destroy();
	});

	it('keeps node coordinates, identity, viewport, selection, and converged physics stable across edge additions, label edits, and equivalent reloads', async () => {
		const loreFile = new MockTFile('Cast.md', 'BookA/设定/Cast.md', 'BookA/设定') as unknown as import('obsidian').TFile;
		const makeGraph = (edges: GraphData['edges']): GraphData => ({
			nodes: [
				{ id: 'NodeA', heading: 'NodeA', file: loreFile, sourcePath: loreFile.path, x: 0, y: 0, vx: 0, vy: 0, pinned: false },
				{ id: 'NodeB', heading: 'NodeB', file: loreFile, sourcePath: loreFile.path, x: 0, y: 0, vx: 0, vy: 0, pinned: false }
			],
			edges
		});

		let currentResult: GraphData = makeGraph([
			{ source: 'NodeA', target: 'NodeB', label: 'Ally', type: 'explicit' }
		]);
		plugin.relationGraphManager.buildGraphData = vi.fn(async () => currentResult);

		const container = new MockElement('div');
		const controller = new GraphWorkspaceController({
			app: mockApp as never,
			plugin,
			container: container as never,
			bookPath: 'BookA'
		});
		await controller.load({ primaryFile: loreFile, bookPath: 'BookA', forceResetPositions: true });

		// Flush initial rAF
		vi.advanceTimersByTime(20);

		const graphData = controller.getGraphData();
		const renderState = controller.getRenderState();
		const engine = controller.getEngine() as unknown as {
			updateData: ReturnType<typeof vi.fn>;
			reheat: ReturnType<typeof vi.fn>;
			tick: ReturnType<typeof vi.fn>;
		};

		// Set deterministic converged coordinates, pinned state, viewport pan/zoom, and selection
		const origNodeA = graphData.nodes[0];
		const origNodeB = graphData.nodes[1];
		origNodeA.x = 180;
		origNodeA.y = 210;
		origNodeA.pinned = true;
		origNodeB.x = 340;
		origNodeB.y = 290;
		renderState.scale = 1.75;
		renderState.panX = 42;
		renderState.panY = -18;
		renderState.selectedNode = origNodeA;
		engine.tick.mockReturnValue(false);

		const buildEdgeOffsetsSpy = vi.mocked(GraphRenderer.buildEdgeOffsets);
		const renderSpy = vi.mocked(GraphRenderer.render);
		buildEdgeOffsetsSpy.mockClear();
		renderSpy.mockClear();
		engine.updateData.mockClear();
		engine.reheat.mockClear();

		// 1. Equivalent reload: must be a complete no-op
		currentResult = makeGraph([
			{ source: 'NodeA', target: 'NodeB', label: 'Ally', type: 'explicit' }
		]);
		await controller.load({ primaryFile: loreFile, bookPath: 'BookA' });
		vi.advanceTimersByTime(20);

		expect(controller.getGraphData().nodes[0]).toBe(origNodeA);
		expect(controller.getGraphData().nodes[1]).toBe(origNodeB);
		expect(origNodeA.x).toBe(180);
		expect(origNodeA.y).toBe(210);
		expect(origNodeB.x).toBe(340);
		expect(origNodeB.y).toBe(290);
		expect(engine.reheat).not.toHaveBeenCalled();
		expect(engine.updateData).not.toHaveBeenCalled();
		expect(buildEdgeOffsetsSpy).not.toHaveBeenCalled();
		expect(renderSpy).not.toHaveBeenCalled();

		// 2. Label-only edit: rebuilds edge offsets with force=true and repaints without reheating
		currentResult = makeGraph([
			{ source: 'NodeA', target: 'NodeB', label: 'Mentor', type: 'explicit' }
		]);
		await controller.load({ primaryFile: loreFile, bookPath: 'BookA' });
		vi.advanceTimersByTime(20);

		expect(controller.getGraphData().nodes[0]).toBe(origNodeA);
		expect(origNodeA.x).toBe(180);
		expect(origNodeA.y).toBe(210);
		expect(origNodeA.pinned).toBe(true);
		expect(origNodeB.x).toBe(340);
		expect(origNodeB.y).toBe(290);
		expect(renderState.scale).toBe(1.75);
		expect(renderState.panX).toBe(42);
		expect(renderState.panY).toBe(-18);
		expect(renderState.selectedNode).toBe(origNodeA);
		expect(engine.reheat).not.toHaveBeenCalled();
		expect(engine.updateData).not.toHaveBeenCalled();
		expect(buildEdgeOffsetsSpy).toHaveBeenCalledWith(controller.getGraphData(), renderState, undefined, true);
		expect(renderSpy).toHaveBeenCalled();

		// 3. Adding a reverse edge between existing nodes: updates dormant engine without reheat, preserves coordinates
		buildEdgeOffsetsSpy.mockClear();
		renderSpy.mockClear();
		engine.updateData.mockClear();
		engine.reheat.mockClear();
		currentResult = makeGraph([
			{ source: 'NodeA', target: 'NodeB', label: 'Mentor', type: 'explicit' },
			{ source: 'NodeB', target: 'NodeA', label: 'Rival', type: 'explicit' }
		]);
		await controller.load({ primaryFile: loreFile, bookPath: 'BookA' });
		vi.advanceTimersByTime(20);

		expect(controller.getGraphData().nodes[0]).toBe(origNodeA);
		expect(controller.getGraphData().nodes[1]).toBe(origNodeB);
		expect(origNodeA.x).toBe(180);
		expect(origNodeA.y).toBe(210);
		expect(origNodeB.x).toBe(340);
		expect(origNodeB.y).toBe(290);
		expect(engine.updateData).toHaveBeenCalledTimes(1);
		expect(engine.reheat).not.toHaveBeenCalled();
		expect(buildEdgeOffsetsSpy).toHaveBeenCalledWith(controller.getGraphData(), renderState, undefined, true);
		expect(renderSpy).toHaveBeenCalled();

		// 4. Genuine new node receives initial position while retained nodes preserve coordinates, and removed selection clears
		engine.updateData.mockClear();
		engine.reheat.mockClear();
		renderState.selectedNode = origNodeB;
		currentResult = {
			nodes: [
				{ id: 'NodeA', heading: 'NodeA', file: loreFile, sourcePath: loreFile.path, x: 0, y: 0, vx: 0, vy: 0, pinned: false },
				{ id: 'NodeC', heading: 'NodeC', file: loreFile, sourcePath: loreFile.path, x: 0, y: 0, vx: 0, vy: 0, pinned: false }
			],
			edges: [{ source: 'NodeA', target: 'NodeC', label: 'Friend', type: 'explicit' }]
		};
		await controller.load({ primaryFile: loreFile, bookPath: 'BookA' });

		expect(controller.getGraphData().nodes).toHaveLength(2);
		expect(controller.getGraphData().nodes[0]).toBe(origNodeA);
		expect(origNodeA.x).toBe(180);
		expect(origNodeA.y).toBe(210);
		expect(controller.getGraphData().nodes[1].id).toBe('NodeC');
		expect(controller.getGraphData().nodes[1].x !== 0 || controller.getGraphData().nodes[1].y !== 0).toBe(true);
		expect(renderState.selectedNode).toBeNull();
		expect(engine.updateData).toHaveBeenCalledTimes(1);
		expect(engine.reheat).not.toHaveBeenCalled();

		controller.destroy();
	});

	it('restores canvas visibility and clears empty message when graph recovers from empty state', async () => {
		const loreFile = new MockTFile('Cast.md', 'BookA/设定/Cast.md', 'BookA/设定') as unknown as import('obsidian').TFile;

		let currentResult: GraphData = {
			nodes: [{ id: 'NodeA', heading: 'NodeA', file: loreFile, sourcePath: loreFile.path, x: 0, y: 0, vx: 0, vy: 0, pinned: false }],
			edges: []
		};
		plugin.relationGraphManager.buildGraphData = vi.fn(async () => currentResult);

		const container = new MockElement('div');
		const controller = new GraphWorkspaceController({
			app: mockApp as never,
			plugin,
			container: container as never,
			bookPath: 'BookA'
		});
		await controller.load({ primaryFile: loreFile, bookPath: 'BookA', forceResetPositions: true });

		// Transition to empty
		currentResult = { nodes: [], edges: [] };
		await controller.load({ primaryFile: loreFile, bookPath: 'BookA' });
		const canvas = controller.getCanvas() as unknown as { hidden?: boolean };
		expect(canvas.hidden).toBe(true);
		expect(container.querySelector('.wn-lore-graph-empty')).not.toBeNull();

		// Recover with restored data
		currentResult = {
			nodes: [{ id: 'NodeA', heading: 'NodeA', file: loreFile, sourcePath: loreFile.path, x: 0, y: 0, vx: 0, vy: 0, pinned: false }],
			edges: []
		};
		await controller.load({ primaryFile: loreFile, bookPath: 'BookA' });
		expect(canvas.hidden).toBe(false);
		expect(container.querySelector('.wn-lore-graph-empty')).toBeNull();

		controller.destroy();
	});

	it('toggles both legend and footer hints together and honors persisted showLegend=false', async () => {
		const container = new MockElement('div');
		const controller = new GraphWorkspaceController({
			app: mockApp as never,
			plugin,
			container: container as never,
			bookPath: 'BookA'
		});
		const legendEl = container.querySelector('.wn-graph-legend')!;
		const footerEl = container.querySelector('.wn-graph-footer-hint')!;
		const toggleBtn = container.querySelectorAll('.wn-graph-icon-btn')[0]!;

		const legendHide = vi.spyOn(legendEl, 'hide');
		const legendShow = vi.spyOn(legendEl, 'show');
		const footerHide = vi.spyOn(footerEl, 'hide');
		const footerShow = vi.spyOn(footerEl, 'show');

		toggleBtn.dispatchEvent('click', { stopPropagation: () => {} });
		expect(legendHide).toHaveBeenCalledTimes(1);
		expect(footerHide).toHaveBeenCalledTimes(1);
		expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');

		toggleBtn.dispatchEvent('click', { stopPropagation: () => {} });
		expect(legendShow).toHaveBeenCalledTimes(1);
		expect(footerShow).toHaveBeenCalledTimes(1);
		expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');

		controller.destroy();

		// Persisted showLegend=false hides both on initial build
		const persistedPlugin: GraphWorkspacePluginContext = {
			...plugin,
			settings: {
				...plugin.settings,
				loreGraphState: {
					BookB: {
						timeMode: 'latest',
						showLegend: false,
						hideUnappeared: false,
						hideExited: false,
						hideIsolated: false,
						showMentions: false
					}
				}
			}
		};
		const hideSpy = vi.spyOn(MockElement.prototype, 'hide');
		try {
			const persistedContainer = new MockElement('div');
			const persistedController = new GraphWorkspaceController({
				app: mockApp as never,
				plugin: persistedPlugin,
				container: persistedContainer as never,
				bookPath: 'BookB'
			});
			const pLegend = persistedContainer.querySelector('.wn-graph-legend')!;
			const pFooter = persistedContainer.querySelector('.wn-graph-footer-hint')!;
			const pToggle = persistedContainer.querySelectorAll('.wn-graph-icon-btn')[0]!;
			expect(hideSpy.mock.instances).toContain(pLegend);
			expect(hideSpy.mock.instances).toContain(pFooter);
			expect(pToggle.getAttribute('aria-pressed')).toBe('false');
			persistedController.destroy();
		} finally {
			hideSpy.mockRestore();
		}
	});

	it('renders up to 8 category legend items with +N overflow and persists cycled shape', async () => {
		const container = new MockElement('div');
		const file = new MockTFile('Lore.md', 'BookA/设定/Lore.md', 'BookA/设定');
		const cats = Array.from({ length: 9 }, (_, i) => ({
			key: `c${i + 1}`,
			label: `Cat${i + 1}`,
			shape: 'circle' as const
		}));
		const saveSettings = vi.fn().mockResolvedValue(undefined);
		const plugin: GraphWorkspacePluginContext = {
			settings: { loreGraphState: {} },
			saveSettings,
			characterManager: { getCharacterFile: () => null },
			relationGraphManager: {
				buildGraphData: vi.fn().mockResolvedValue({ nodes: [], edges: [] }),
				buildGraphDataset: vi.fn().mockResolvedValue({
					bookPath: 'BookA',
					nodes: cats.map((c, i) => ({
						id: `N${i + 1}`,
						file,
						sourcePath: file.path,
						heading: `N${i + 1}`,
						categoryKey: c.key,
						categoryLabel: c.label,
						shape: 'circle',
						relations: [],
						firstAppearanceIdx: null,
						appearanceCount: 0,
						mentionTargets: []
					})),
					categories: cats,
					types: [],
					milestones: [],
					currentChapterIdx: null,
					currentChapterLabel: null,
					latestChapterIdx: -1,
					latestChapterLabel: null,
					hasChapters: false
				})
			}
		};

		const controller = new GraphWorkspaceController({
			app: mockApp as never,
			plugin,
			container: container as never,
			bookPath: 'BookA'
		});
		await controller.load({ files: [file as never] });

		const legendEl = container.querySelector('.wn-graph-legend')!;
		expect(legendEl.querySelectorAll('.wn-graph-shape-glyph')).toHaveLength(8);
		expect(legendEl.querySelector('.wn-graph-legend-more')?.textContent).toBe('+1');

		const nextShape = (controller as unknown as { cycleCategoryShape: (k: string) => string }).cycleCategoryShape('c1');
		expect(nextShape).toBe('rounded-rect');
		expect(legendEl.querySelector('.wn-graph-shape-glyph')?.getAttribute('data-shape')).toBe('rounded-rect');

		vi.advanceTimersByTime(350);
		expect(saveSettings).toHaveBeenCalled();
		expect(plugin.settings?.loreGraphState?.BookA?.categoryShapes?.c1).toBe('rounded-rect');

		controller.destroy();
	});
});

describe('GraphWorkspaceController hover previews', () => {
	let ownerWindow: Window & EventTarget;
	let ownerDocument: Document & { visibilityState: string };
	let bodyEl: MockElement;
	let buildCardSpy: ReturnType<typeof vi.spyOn>;
	let originalCreateDiv: typeof MockElement.prototype.createDiv;
	let originalCreateEl: typeof MockElement.prototype.createEl;

	function setupHostDom() {
		bodyEl = new MockElement('body');
		ownerWindow = Object.assign(new EventTarget(), {
			setTimeout: (cb: () => void, ms?: number) => globalThis.setTimeout(cb, ms) as unknown as number,
			clearTimeout: (id: number) => globalThis.clearTimeout(id),
			requestAnimationFrame: (cb: () => void) => globalThis.setTimeout(cb, 0) as unknown as number,
			cancelAnimationFrame: (id: number) => globalThis.clearTimeout(id),
			innerWidth: 1200,
			innerHeight: 800
		}) as unknown as Window & EventTarget;

		ownerDocument = Object.assign(new EventTarget(), {
			defaultView: ownerWindow,
			visibilityState: 'visible',
			body: bodyEl,
			addEventListener: EventTarget.prototype.addEventListener,
			removeEventListener: EventTarget.prototype.removeEventListener
		}) as unknown as Document & { visibilityState: string };

		(bodyEl as unknown as { ownerDocument: Document }).ownerDocument = ownerDocument;
		(MockElement.prototype as unknown as { setCssStyles?: (s: Record<string, string>) => void }).setCssStyles = vi.fn();
		(MockElement.prototype as unknown as { matches?: (s: string) => boolean }).matches = () => false;

		originalCreateDiv = MockElement.prototype.createDiv;
		originalCreateEl = MockElement.prototype.createEl;
		MockElement.prototype.createDiv = function (this: MockElement, opts?: string | { cls?: string; text?: string }) {
			const child = originalCreateDiv.call(this, opts);
			(child as unknown as { ownerDocument: Document }).ownerDocument =
				(this as unknown as { ownerDocument?: Document }).ownerDocument ?? ownerDocument;
			return child;
		};
		MockElement.prototype.createEl = function (this: MockElement, tag: string, opts?: { cls?: string; text?: string; type?: string; value?: string }) {
			const child = originalCreateEl.call(this, tag, opts);
			(child as unknown as { ownerDocument: Document }).ownerDocument =
				(this as unknown as { ownerDocument?: Document }).ownerDocument ?? ownerDocument;
			return child;
		};
	}

	beforeEach(() => {
		vi.useFakeTimers();
		capturedGraphCallbacks.length = 0;
		setupHostDom();
		vi.stubGlobal('MutationObserver', class {
			observe = vi.fn();
			disconnect = vi.fn();
		});
		buildCardSpy = vi.spyOn(LoreCardRenderer, 'buildCardDOM').mockResolvedValue(undefined);
	});

	afterEach(() => {
		LoreHoverPopover.closeAll();
		buildCardSpy.mockRestore();
		MockElement.prototype.createDiv = originalCreateDiv;
		MockElement.prototype.createEl = originalCreateEl;
		delete (MockElement.prototype as unknown as { setCssStyles?: unknown }).setCssStyles;
		delete (MockElement.prototype as unknown as { matches?: unknown }).matches;
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.stubGlobal('window', {
			requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
			cancelAnimationFrame: (id: number) => clearTimeout(id),
			setTimeout: (cb: () => void, ms?: number) => setTimeout(cb, ms),
			clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
		});
		vi.stubGlobal('ResizeObserver', class {
			observe = vi.fn();
			disconnect = vi.fn();
		});
	});

	function createGraphTestFixture(overrides?: {
		enableLorePopover?: boolean;
		isBorrowed?: boolean;
		sameNameWrongFile?: InstanceType<typeof MockTFile>;
	}) {
		const nodeFile = new MockTFile('CastA.md', 'FictionA/Lore/CastA.md', 'FictionA/Lore');
		const secondFile = new MockTFile('CastB.md', 'FictionA/Lore/CastB.md', 'FictionA/Lore');
		const nodeA: GraphNode = {
			id: 'Rowan',
			heading: 'Rowan',
			file: nodeFile as unknown as import('obsidian').TFile,
			sourcePath: nodeFile.path,
			x: 200,
			y: 200,
			vx: 0,
			vy: 0,
			pinned: false
		};
		const nodeB: GraphNode = {
			id: 'Briar',
			heading: 'Briar',
			file: secondFile as unknown as import('obsidian').TFile,
			sourcePath: secondFile.path,
			x: 350,
			y: 260,
			vx: 0,
			vy: 0,
			pinned: false
		};

		const mockApp = {
			vault: {
				getAbstractFileByPath: vi.fn((path: string) => {
					if (path === nodeFile.path) return nodeFile;
					if (path === secondFile.path) return secondFile;
					return null;
				})
			},
			metadataCache: { on: vi.fn(() => ({ id: 'meta' })) },
			workspace: { on: vi.fn(() => ({ id: 'ws' })) }
		};

		const plugin = {
			app: mockApp,
			settings: {
				enableLorePopover: overrides?.enableLorePopover ?? true,
				enableMobileLorePopover: false,
				lorePopoverCollapse: false
			},
			characterManager: {
				ensureInitialized: vi.fn().mockResolvedValue(undefined),
				getBookPathForFile: vi.fn(() => 'FictionA'),
				getCharacterFile: vi.fn((_book: string, name: string) => {
					if (name === 'Rowan' && overrides?.sameNameWrongFile) {
						return { file: overrides.sameNameWrongFile, heading: 'Rowan' };
					}
					return null;
				}),
				getLoreEntriesInFileOrder: vi.fn(() => []),
				isLorePath: vi.fn(() => true),
				isBorrowedLoreEntry: vi.fn(() => overrides?.isBorrowed ?? false),
				updateLoreEntry: vi.fn()
			},
			relationGraphManager: {
				buildGraphData: vi.fn().mockResolvedValue({
					nodes: [nodeA, nodeB],
					edges: []
				})
			}
		} as unknown as GraphWorkspacePluginContext;

		const container = new MockElement('div');
		(container as unknown as { ownerDocument: Document }).ownerDocument = ownerDocument;
		const controller = new GraphWorkspaceController({
			app: mockApp as never,
			plugin,
			container: container as never,
			bookPath: 'FictionA'
		});
		return { controller, container, plugin, mockApp, nodeA, nodeB, nodeFile, secondFile };
	}

	it('opens one lore card after 500ms using real node file+heading identity, ignores repeated mousemove, and allows pointer entry into card', async () => {
		const wrongFile = new MockTFile('Other.md', 'FictionA/Lore/Other.md', 'FictionA/Lore');
		const { controller, nodeA, nodeFile } = createGraphTestFixture({ sameNameWrongFile: wrongFile });

		await controller.load({ primaryFile: nodeFile as never, bookPath: 'FictionA', forceResetPositions: true });

		const callbacks = capturedGraphCallbacks[capturedGraphCallbacks.length - 1];
		expect(callbacks).toBeDefined();

		// Hover nodeA -> repeated mousemove at 300ms must NOT restart the 500ms timer
		callbacks.onNodeHover(nodeA, { clientX: 200, clientY: 200 });
		vi.advanceTimersByTime(300);
		callbacks.onNodeHover(nodeA, { clientX: 202, clientY: 201 });
		vi.advanceTimersByTime(199);
		expect(buildCardSpy).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1);
		await Promise.resolve();
		await Promise.resolve();

		expect(buildCardSpy).toHaveBeenCalledTimes(1);
		const passedEntry = buildCardSpy.mock.calls[0][1] as { file: { path: string }; heading: string };
		expect(passedEntry.file.path).toBe(nodeFile.path);
		expect(passedEntry.heading).toBe('Rowan');
		expect(bodyEl.querySelectorAll('.wn-lore-hover-popover')).toHaveLength(1);

		// Moving pointer away onto empty canvas triggers 200ms grace; entering card keeps it open
		callbacks.onNodeHover(null, { clientX: 220, clientY: 220 });
		const popoverEl = bodyEl.querySelector('.wn-lore-hover-popover')!;
		popoverEl.dispatchEvent('mouseenter');
		vi.advanceTimersByTime(300);
		expect(bodyEl.querySelectorAll('.wn-lore-hover-popover')).toHaveLength(1);

		controller.destroy();
		expect(bodyEl.querySelectorAll('.wn-lore-hover-popover')).toHaveLength(0);
	});

	it('cancels stale previews and late async reattachment on node change, interaction, mouseleave, hidden view, reload, and destroy', async () => {
		const { controller, container, nodeA, nodeB, nodeFile } = createGraphTestFixture();
		await controller.load({ primaryFile: nodeFile as never, bookPath: 'FictionA', forceResetPositions: true });
		const callbacks = capturedGraphCallbacks[capturedGraphCallbacks.length - 1];

		// 1. Moving away before 500ms cancels pending timer
		callbacks.onNodeHover(nodeA, { clientX: 200, clientY: 200 });
		vi.advanceTimersByTime(300);
		callbacks.onNodeHover(null, { clientX: 50, clientY: 50 });
		vi.advanceTimersByTime(500);
		expect(buildCardSpy).not.toHaveBeenCalled();

		// 2. Changing nodes cancels previous pending preview
		callbacks.onNodeHover(nodeA, { clientX: 200, clientY: 200 });
		vi.advanceTimersByTime(350);
		callbacks.onNodeHover(nodeB, { clientX: 350, clientY: 260 });
		vi.advanceTimersByTime(250);
		expect(buildCardSpy).not.toHaveBeenCalled();
		vi.advanceTimersByTime(250);
		await Promise.resolve();
		await Promise.resolve();
		expect(buildCardSpy).toHaveBeenCalledTimes(1);
		expect((buildCardSpy.mock.calls[0][1] as { heading: string }).heading).toBe('Briar');

		// 3. Viewport interaction (drag/pan/zoom) cancels active preview
		callbacks.onViewportInteraction();
		expect(bodyEl.querySelectorAll('.wn-lore-hover-popover')).toHaveLength(0);

		// 4. Canvas mouseleave clears pending timer
		buildCardSpy.mockClear();
		callbacks.onNodeHover(nodeA, { clientX: 200, clientY: 200 });
		vi.advanceTimersByTime(250);
		callbacks.onCanvasMouseLeave({ relatedTarget: null });
		vi.advanceTimersByTime(500);
		expect(buildCardSpy).not.toHaveBeenCalled();

		// 5. Hidden view clears active/pending preview
		callbacks.onNodeHover(nodeA, { clientX: 200, clientY: 200 });
		vi.advanceTimersByTime(500);
		await Promise.resolve();
		await Promise.resolve();
		expect(bodyEl.querySelectorAll('.wn-lore-hover-popover')).toHaveLength(1);
		ownerDocument.visibilityState = 'hidden';
		ownerDocument.dispatchEvent(new Event('visibilitychange'));
		expect(bodyEl.querySelectorAll('.wn-lore-hover-popover')).toHaveLength(0);

		// 6. Late async buildCardDOM resolution after destroy must not attach card or leave anchor
		ownerDocument.visibilityState = 'visible';
		ownerDocument.dispatchEvent(new Event('visibilitychange'));
		let resolveBuild!: () => void;
		buildCardSpy.mockImplementationOnce(() => new Promise<void>(resolve => { resolveBuild = resolve; }));
		callbacks.onNodeHover(nodeA, { clientX: 200, clientY: 200 });
		vi.advanceTimersByTime(1000);
		controller.destroy();
		resolveBuild();
		await Promise.resolve();
		await Promise.resolve();
		expect(bodyEl.querySelectorAll('.wn-lore-hover-popover')).toHaveLength(0);
		expect(container.querySelectorAll('.wn-graph-hover-anchor')).toHaveLength(0);
	});

	it('respects enableLorePopover=false and hides edit button for borrowed entries', async () => {
		const disabledFixture = createGraphTestFixture({ enableLorePopover: false });
		await disabledFixture.controller.load({ primaryFile: disabledFixture.nodeFile as never, bookPath: 'FictionA', forceResetPositions: true });
		const disabledCb = capturedGraphCallbacks[capturedGraphCallbacks.length - 1];
		disabledCb.onNodeHover(disabledFixture.nodeA, { clientX: 200, clientY: 200 });
		vi.advanceTimersByTime(1200);
		expect(buildCardSpy).not.toHaveBeenCalled();
		disabledFixture.controller.destroy();

		const borrowedFixture = createGraphTestFixture({ enableLorePopover: true, isBorrowed: true });
		await borrowedFixture.controller.load({ primaryFile: borrowedFixture.nodeFile as never, bookPath: 'FictionA', forceResetPositions: true });
		const borrowedCb = capturedGraphCallbacks[capturedGraphCallbacks.length - 1];
		borrowedCb.onNodeHover(borrowedFixture.nodeA, { clientX: 200, clientY: 200 });
		vi.advanceTimersByTime(1000);
		await Promise.resolve();
		await Promise.resolve();
		expect(buildCardSpy).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ heading: 'Rowan' }),
			expect.anything(),
			expect.anything(),
			expect.objectContaining({ hideEditButton: true })
		);
		borrowedFixture.controller.destroy();
	});

	it('stops rAF loop after static highlight frame when only selectedNode is set and throttles hover pulse (~22fps)', async () => {
		const fixture = createGraphTestFixture({ enableLorePopover: false });
		let nextFrameId = 1;
		const scheduledFrames = new Map<number, FrameRequestCallback>();
		const ownerWin = ownerDocument.defaultView!;
		const origRaf = ownerWin.requestAnimationFrame;
		const origCancel = ownerWin.cancelAnimationFrame;
		ownerWin.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
			const id = nextFrameId++;
			scheduledFrames.set(id, cb);
			return id;
		});
		ownerWin.cancelAnimationFrame = vi.fn((id: number) => {
			scheduledFrames.delete(id);
		});
		const runNextFrame = () => {
			const first = scheduledFrames.entries().next().value as [number, FrameRequestCallback] | undefined;
			if (!first) return false;
			scheduledFrames.delete(first[0]);
			first[1](performance.now());
			return true;
		};

		try {
			await fixture.controller.load({ primaryFile: fixture.nodeFile as never, bookPath: 'FictionA', forceResetPositions: true });
			// Drain initial physics frames (mock engine tick returns false immediately)
			const renderSpy = vi.spyOn(GraphRenderer, 'render');
			renderSpy.mockClear();
			runNextFrame();
			expect(scheduledFrames.size).toBe(0);

			// Selecting a node renders the static highlight frame and stops rAF (0% idle CPU)
			let fakeNow = 1000;
			const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
			try {
				const renderState = fixture.controller.getRenderState();
				renderState.selectedNode = fixture.nodeA;
				fixture.controller.requestRender();
				expect(scheduledFrames.size).toBe(1);
				renderSpy.mockClear();
				runNextFrame();
				expect(renderSpy).toHaveBeenCalledTimes(1);
				expect(scheduledFrames.size).toBe(0);

				// Clearing selectedNode keeps rAF stopped after rendering once
				renderState.selectedNode = null;
				fixture.controller.requestRender();
				fakeNow += 50;
				runNextFrame();
				expect(scheduledFrames.size).toBe(0);

				// Hovering a node keeps rAF alive and throttles renders to >= 45ms
				fakeNow += 50;
				renderState.hoveredNode = fixture.nodeA;
				fixture.controller.requestRender();
				renderSpy.mockClear();

				// Initial hover frame renders immediately
				runNextFrame();
				expect(renderSpy).toHaveBeenCalledTimes(1);
				expect(scheduledFrames.size).toBe(1);

				// 16ms later (< 45ms): skips render but keeps rAF scheduled
				fakeNow += 16;
				runNextFrame();
				expect(renderSpy).toHaveBeenCalledTimes(1);
				expect(scheduledFrames.size).toBe(1);

				// Another 30ms later (total 46ms >= 45ms): renders pulse frame
				fakeNow += 30;
				runNextFrame();
				expect(renderSpy).toHaveBeenCalledTimes(2);
				expect(scheduledFrames.size).toBe(1);

				// When document becomes hidden (doc.hidden = true), loop stops immediately
				Object.defineProperty(ownerDocument, 'hidden', { value: true, configurable: true });
				fakeNow += 50;
				runNextFrame();
				expect(renderSpy).toHaveBeenCalledTimes(2);
				expect(scheduledFrames.size).toBe(0);
			} finally {
				perfSpy.mockRestore();
				Object.defineProperty(ownerDocument, 'hidden', { value: false, configurable: true });
			}
			fixture.controller.destroy();
		} finally {
			ownerWin.requestAnimationFrame = origRaf;
			ownerWin.cancelAnimationFrame = origCancel;
		}
	});
});
