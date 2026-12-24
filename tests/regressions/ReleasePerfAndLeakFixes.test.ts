import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';

const { MockTFile, mockEditorInfo } = vi.hoisted(() => {
	class HoistedMockTFile {
		extension = 'md';
		basename: string;
		stat = { mtime: 1 };
		parent: { path: string; name?: string; isRoot?: () => boolean } | null = null;
		constructor(public name: string, public path: string, parentPath = '') {
			this.basename = name.replace(/\.md$/, '');
			if (parentPath) {
				this.parent = { path: parentPath, name: parentPath.split('/').pop() || parentPath, isRoot: () => false };
			}
		}
	}
	return {
		MockTFile: HoistedMockTFile,
		mockEditorInfo: { file: { path: 'Book/第1章.md' } as { path: string } | null }
	};
});

vi.mock('obsidian', async () => {
	const { StateField: MockStateField } = await import('@codemirror/state');
	class MockComponent {
		load(): void {}
		unload(): void { this.onunload(); }
		onunload(): void {}
		register(_cb: () => void): void {}
		registerEvent(): void {}
	}
	return {
		Component: MockComponent,
		TFile: MockTFile,
		Platform: { isMobile: false },
		setIcon: vi.fn(),
		setTooltip: vi.fn(),
		editorInfoField: MockStateField.define({
			create: () => mockEditorInfo,
			update: (value) => value
		})
	};
});

import { GraphRenderer, type GraphRenderState, type ThemeColors } from '../../src/ui/components/GraphRenderer';
import { reconcileGraphData, type GraphData, type GraphNode } from '../../src/services/RelationGraphManager';
import { LoreCardRenderer } from '../../src/ui/components/LoreCardRenderer';
import { LoreCardPreview } from '../../src/ui/components/LoreCardPreview';
import { StatisticsManager } from '../../src/services/StatisticsManager';
import { createWordCountGutter, forceWordCountGutterUpdate, type WordCountGutterPlugin } from '../../src/editor/WordCountGutter';
import { WordCounter } from '../../src/services/WordCounter';
import { MockElement } from '../mocks/MockElement';
import { editorInfoField } from 'obsidian';

describe('Plan B release perf and memory-leak regressions', () => {
	beforeEach(() => {
		vi.useRealTimers();
	});

	afterEach(() => {
		GraphRenderer.cleanupColorProbes();
		vi.unstubAllGlobals();
	});

	it('GraphRenderer.releaseColorProbe removes detached container probe from static tracking set', () => {
		const fakeDoc = {
			defaultView: {
				getComputedStyle: () => ({ color: 'rgb(10, 20, 30)' })
			},
			body: new MockElement('div')
		};
		vi.stubGlobal('activeDocument', fakeDoc);
		const parent = new MockElement('div') as unknown as HTMLElement;
		Object.assign(parent, { ownerDocument: fakeDoc });
		Object.defineProperty(parent, 'isConnected', { value: true, configurable: true });
		const origCreateDiv = (parent as unknown as MockElement).createDiv.bind(parent);
		(parent as unknown as { createDiv: (opts?: unknown) => MockElement }).createDiv = (opts?: unknown) => {
			const probe = origCreateDiv(opts as never);
			Object.defineProperty(probe, 'isConnected', { value: true, configurable: true });
			return probe;
		};

		const resolved = GraphRenderer.resolveCssColor('var(--test-color)', parent, '#000000');
		expect(resolved).toBe('rgb(10, 20, 30)');

		const internal = GraphRenderer as unknown as {
			colorProbeNodes: Set<HTMLElement>;
			colorProbes: WeakMap<HTMLElement, HTMLElement>;
		};
		expect(internal.colorProbeNodes.size).toBe(1);
		expect(internal.colorProbes.has(parent)).toBe(true);

		GraphRenderer.releaseColorProbe(parent);
		expect(internal.colorProbeNodes.size).toBe(0);
		expect(internal.colorProbes.has(parent)).toBe(false);
	});

	it('GraphRenderer.render applies explicit dynamic DPR to clearRect and ctx.scale', () => {
		const clearRect = vi.fn();
		const scale = vi.fn();
		const ctx = {
			canvas: { ownerDocument: { defaultView: { devicePixelRatio: 1 } } },
			clearRect,
			save: vi.fn(),
			restore: vi.fn(),
			scale,
			translate: vi.fn(),
			beginPath: vi.fn(),
			stroke: vi.fn(),
			fill: vi.fn(),
			arc: vi.fn(),
			fillText: vi.fn()
		} as unknown as CanvasRenderingContext2D;

		const emptyLayout: GraphData = { nodes: [], edges: [] };
		const state = {
			scale: 1,
			panX: 0,
			panY: 0,
			selectedNode: null,
			hoveredNode: null,
			localFocusNode: null,
			edgeDrawModeMap: new Map(),
			edgeOffsetMap: new Map(),
			combinedLabelMap: new Map(),
			graphData: emptyLayout
		} as GraphRenderState;

		GraphRenderer.render(ctx, 400, 300, emptyLayout, state, {} as ThemeColors, 2.5);
		expect(clearRect).toHaveBeenCalledWith(0, 0, 1000, 750);
		expect(scale).toHaveBeenNthCalledWith(1, 2.5, 2.5);
	});

	it('reconcileGraphData preserves cached coordinates for reappearing nodes in preservedPositionIds', () => {
		const mkNode = (id: string, x: number, y: number, pinned = false): GraphNode => ({
			id,
			heading: id,
			x,
			y,
			vx: 0,
			vy: 0,
			pinned,
			file: new MockTFile(`${id}.md`, `Book/设定/${id}.md`) as unknown as import('obsidian').TFile
		});

		const current: GraphData = { nodes: [mkNode('A', 100, 100)], edges: [] };
		const incoming: GraphData = { nodes: [mkNode('A', 100, 100), mkNode('B', 222, 333, true)], edges: [] };

		const result = reconcileGraphData(current, incoming, 800, 600, new Set(['B']));
		expect(result.nodesChanged).toBe(true);
		const nodeB = current.nodes.find(n => n.id === 'B');
		expect(nodeB?.x).toBe(222);
		expect(nodeB?.y).toBe(333);
		expect(nodeB?.pinned).toBe(true);
	});

	it('LoreCardRenderer removes popout ownerWindow from trackedAliasWindows after last header cleanup', () => {
		const observerDisconnect = vi.fn();
		const observerUnobserve = vi.fn();
		const observerObserve = vi.fn();
		class FakeResizeObserver {
			observe = observerObserve;
			unobserve = observerUnobserve;
			disconnect = observerDisconnect;
			constructor(_cb: ResizeObserverCallback) {}
		}
		const popoutWin = {
			ResizeObserver: FakeResizeObserver,
			getComputedStyle: () => ({ paddingLeft: '0', paddingRight: '0', columnGap: '0', gap: '0' }),
			requestAnimationFrame: vi.fn(() => 1),
			cancelAnimationFrame: vi.fn()
		} as unknown as Window;

		const header = new MockElement('div');
		Object.assign(header, {
			clientWidth: 200,
			ownerDocument: { defaultView: popoutWin },
			querySelector: () => null,
			querySelectorAll: () => []
		});
		Object.defineProperty(header, 'isConnected', { value: true, configurable: true });
		const aliasesWrap = header.createDiv({ cls: 'wn-lore-aliases-wrap' });
		aliasesWrap.createSpan({ cls: 'wn-lore-alias-badge', text: '别名' });

		const cleanups: Array<() => void> = [];
		const fakeComponent = {
			register: (fn: () => void) => { cleanups.push(fn); }
		} as unknown as import('obsidian').Component;
		(LoreCardRenderer as unknown as {
			renderAliasBadges: (h: HTMLElement, aliases: string[], comp: import('obsidian').Component) => void;
		}).renderAliasBadges(header as unknown as HTMLElement, ['别名'], fakeComponent);

		const internal = LoreCardRenderer as unknown as {
			trackedAliasWindows: Set<Window>;
		};
		expect(internal.trackedAliasWindows.has(popoutWin)).toBe(true);

		cleanups.forEach(fn => fn());
		expect(observerDisconnect).toHaveBeenCalledTimes(1);
		expect(internal.trackedAliasWindows.has(popoutWin)).toBe(false);
	});

	it('LoreCardPreview scopes MutationObserver to closest leaf container instead of document.body', () => {
		const observedTargets: Node[] = [];
		const disconnect = vi.fn();
		vi.stubGlobal('MutationObserver', class {
			observe(target: Node): void {
				observedTargets.push(target);
			}
			disconnect(): void {
				disconnect();
			}
		});

		const body = new MockElement('div');
		const leafContent = body.createDiv({ cls: 'workspace-leaf-content' });
		const target = leafContent.createDiv({ cls: 'wn-lore-card-wrapper' });
		const fakeDoc = {
			body,
			documentElement: body,
			defaultView: { MutationObserver, removeEventListener: vi.fn(), addEventListener: vi.fn() },
			addEventListener: vi.fn(),
			removeEventListener: vi.fn()
		};
		Object.assign(target, {
			ownerDocument: fakeDoc,
			closest: (sel: string) => sel.includes('.workspace-leaf-content') ? leafContent : null
		});
		Object.defineProperty(target, 'isConnected', { value: true, configurable: true });

		const preview = LoreCardPreview.attach(
			target as unknown as HTMLElement,
			{ file: new MockTFile('role.md', 'Book/设定/role.md'), heading: 'Hero' } as never,
			{
				app: {},
				settings: {
					lorePopoverCollapse: false,
					loreCardPreviewEnabled: true,
					loreCardHoverPreview: true,
					loreCardPreviewPersistent: false,
					loreCardPreviewMaxCount: 3
				},
				characterManager: {}
			} as never
		);

		// Simulate entering card to attach observer
		(preview as unknown as { observeTargetAncestors: () => void }).observeTargetAncestors();
		expect(observedTargets).toHaveLength(1);
		expect(observedTargets[0]).toBe(leafContent);
		expect(observedTargets[0]).not.toBe(body);

		preview.unload();
		expect(disconnect).toHaveBeenCalledTimes(1);
	});

	it('StatisticsManager debounces typing saves at 5000ms without double-calling saveHistory', async () => {
		const eventHandlers: Record<string, (...args: unknown[]) => void> = {};
		const markClean = vi.fn();
		const saveHistory = vi.fn().mockResolvedValue(undefined);
		const saveSettings = vi.fn().mockResolvedValue(undefined);
		let capturedDelay = -1;
		let capturedFn: (() => void) | null = null;

		vi.stubGlobal('window', {
			moment: () => ({ format: () => '2026-12-24' })
		});

		const mockPlugin = {
			app: {
				workspace: {
					on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
						eventHandlers[event] = cb;
						return { event };
					})
				}
			},
			registerEvent: vi.fn(),
			isLayoutReady: true,
			isTracking: false,
			sessionAddedWords: 0,
			historyManager: {
				addWords: vi.fn(),
				saveHistory,
				markClean
			},
			adaptiveDebounceManager: {
				debounceFixed: vi.fn((_key: string, fn: () => void, delay: number) => {
					capturedFn = fn;
					capturedDelay = delay;
				})
			},
			saveSettings
		};

		const mgr = new StatisticsManager(mockPlugin as never);
		mgr.setup();
		eventHandlers['webnovel:editor-word-count-updated']({ path: 'Book/ch1.md' }, 12);

		expect(capturedDelay).toBe(5000);
		expect(capturedFn).not.toBeNull();
		capturedFn!();
		await Promise.resolve();

		expect(saveSettings).toHaveBeenCalledTimes(1);
		expect(saveHistory).not.toHaveBeenCalled();
		expect(markClean).toHaveBeenCalledTimes(1);
	});

	it('desktop WordCountGutter defers recount while IME composing and flushes after compositionend', () => {
		vi.useFakeTimers();
		const plugin: WordCountGutterPlugin = {
			settings: {
				enableWordCountGutter: true,
				wordCountInterval: 5,
				wordCountMethod: 'webnovel',
				includeFootnotes: false
			},
			cacheManager: { isEligibleForWordCount: () => true },
			wordCounter: new WordCounter()
		};

		const extensions = createWordCountGutter(plugin) as readonly unknown[];
		const viewPlugin = extensions[2] as {
			create: (view: EditorView) => {
				update: (u: ViewUpdate) => void;
				handleCompositionEnd: (v: EditorView) => void;
				destroy: () => void;
			};
		};

		const dispatch = vi.fn();
		const viewDom = new MockElement('div');
		const fakeView = {
			dom: Object.assign(viewDom, {
				ownerDocument: {
					defaultView: {
						setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
						clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
					}
				}
			}),
			state: EditorState.create({ doc: '测试正文内容', extensions: [editorInfoField, extensions as never] }),
			composing: true,
			dispatch
		} as unknown as EditorView;

		const instance = viewPlugin.create(fakeView);
		instance.update({
			view: fakeView,
			docChanged: true,
			viewportChanged: false,
			focusChanged: false,
			transactions: []
		} as unknown as ViewUpdate);

		vi.advanceTimersByTime(300);
		expect(dispatch).not.toHaveBeenCalled();

		(fakeView as { composing: boolean }).composing = false;
		instance.handleCompositionEnd(fakeView);
		vi.advanceTimersByTime(150);
		expect(dispatch).toHaveBeenCalledTimes(1);
		expect(dispatch).toHaveBeenCalledWith({ effects: forceWordCountGutterUpdate.of(null) });

		instance.destroy();
		vi.useRealTimers();
	});
});
