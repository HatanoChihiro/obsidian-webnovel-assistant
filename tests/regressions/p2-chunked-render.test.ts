import { describe, it, expect, vi, afterEach } from 'vitest';
import { cancelChunkedRender, runChunkedRender } from '../../src/utils/chunkedRender';
import { CorkboardGridRenderer } from '../../src/ui/components/CorkboardGridRenderer';
import { LoreAppearanceTableRenderer } from '../../src/ui/components/lore/LoreAppearanceTableRenderer';
import { renderTrajectoryMode } from '../../src/ui/components/TrajectoryBoardRenderer';
import type { LoreEntry, LoreSnapshot } from '../../src/services/CharacterManager';
import type { TimelineEntry } from '../../src/services/TimelineManager';
import { TFile } from '../mocks/obsidian';
import type { App, Component as ObsidianComponent } from 'obsidian';

function createTestComponent(): ObsidianComponent & { unload: () => void } {
	const cleanups: Array<() => void> = [];
	return {
		register(fn: () => void) {
			cleanups.push(fn);
		},
		unload() {
			while (cleanups.length > 0) {
				cleanups.pop()?.();
			}
		}
	} as unknown as ObsidianComponent & { unload: () => void };
}

interface FakeRafController {
	requestAnimationFrame: (cb: FrameRequestCallback) => number;
	cancelAnimationFrame: (id: number) => void;
	flushNext: () => number;
	flushAll: (maxTicks?: number) => number;
	pendingCount: () => number;
	rafCalls: number;
	cancelCalls: number;
}

function createFakeRaf(): FakeRafController {
	let nextId = 1;
	const queue = new Map<number, FrameRequestCallback>();
	const ctrl: FakeRafController = {
		rafCalls: 0,
		cancelCalls: 0,
		requestAnimationFrame(cb: FrameRequestCallback) {
			ctrl.rafCalls++;
			const id = nextId++;
			queue.set(id, cb);
			return id;
		},
		cancelAnimationFrame(id: number) {
			if (queue.delete(id)) {
				ctrl.cancelCalls++;
			}
		},
		flushNext() {
			const entries = Array.from(queue.entries());
			queue.clear();
			for (const [, cb] of entries) {
				cb(performance.now());
			}
			return entries.length;
		},
		flushAll(maxTicks = 50) {
			let ticks = 0;
			while (queue.size > 0 && ticks < maxTicks) {
				ctrl.flushNext();
				ticks++;
			}
			return ticks;
		},
		pendingCount() {
			return queue.size;
		}
	};
	return ctrl;
}

interface MockNode {
	tagName: string;
	className: string;
	textContent: string;
	checked: boolean;
	disabled: boolean;
	tabIndex: number;
	attrs: Record<string, string>;
	children: MockNode[];
	parentElement: MockNode | null;
	parentNode: MockNode | null;
	isConnected: boolean;
	listeners: Map<string, Array<(e?: unknown) => void>>;
	onclick: ((e?: unknown) => void) | null;
	onkeydown: ((e?: unknown) => void) | null;
	ownerDocument: { defaultView: Record<string, unknown> };
	style: Record<string, string>;
	classList: {
		add: (...tokens: string[]) => void;
		remove: (...tokens: string[]) => void;
		contains: (token: string) => boolean;
		toggle: (token: string, force?: boolean) => boolean;
	};
	appendText: (text: string) => void;
	addClass: (c: string) => void;
	removeClass: (c: string) => void;
	toggleClass: (c: string, force?: boolean) => void;
	hasClass: (c: string) => boolean;
	setAttr: (k: string, v: string) => void;
	setAttribute: (k: string, v: string) => void;
	getAttribute: (k: string) => string | null;
	setText: (t: string) => void;
	setCssProps: (p: Record<string, string>) => void;
	setCssStyles: (p: Record<string, string>) => void;
	addEventListener: (type: string, fn: (e?: unknown) => void) => void;
	dispatch: (type: string, event?: unknown) => void;
	empty: () => void;
	remove: () => void;
	contains: (node: MockNode | null) => boolean;
	appendChild: (c: MockNode) => MockNode;
	insertBefore: (c: MockNode, ref: MockNode | null) => MockNode;
	createDiv: (arg?: string | { cls?: string; text?: string }) => MockNode;
	createSpan: (arg?: string | { cls?: string; text?: string }) => MockNode;
	createEl: (tag: string, arg?: { cls?: string; type?: string; text?: string }) => MockNode;
	querySelector: (sel: string) => MockNode | null;
	querySelectorAll: (sel: string) => MockNode[];
	getBoundingClientRect: () => DOMRect;
}

function createMockNode(
	tagName = 'div',
	cls = '',
	text = '',
	ownerDoc?: { defaultView: Record<string, unknown> },
	isConnected = false
): MockNode {
	const doc = ownerDoc ?? {
		defaultView: {
			setTimeout: window.setTimeout.bind(window),
			clearTimeout: window.clearTimeout.bind(window),
			performance: { now: () => performance.now() }
		}
	};
	const el: MockNode = {
		tagName: tagName.toUpperCase(),
		className: cls,
		textContent: text,
		checked: false,
		disabled: false,
		tabIndex: -1,
		attrs: {},
		children: [],
		parentElement: null,
		parentNode: null,
		isConnected,
		listeners: new Map(),
		onclick: null,
		onkeydown: null,
		ownerDocument: doc,
		style: {},
		classList: {
			add(...tokens: string[]) {
				for (const t of tokens) el.addClass(t);
			},
			remove(...tokens: string[]) {
				for (const t of tokens) el.removeClass(t);
			},
			contains(token: string) {
				return el.hasClass(token);
			},
			toggle(token: string, force?: boolean) {
				el.toggleClass(token, force);
				return el.hasClass(token);
			}
		},
		appendText(txt: string) {
			el.textContent += txt;
		},
		addClass(c: string) {
			const parts = new Set(el.className.split(/\s+/).filter(Boolean));
			for (const p of c.split(/\s+/).filter(Boolean)) parts.add(p);
			el.className = Array.from(parts).join(' ');
		},
		removeClass(c: string) {
			const removeSet = new Set(c.split(/\s+/).filter(Boolean));
			el.className = el.className.split(/\s+/).filter(x => x && !removeSet.has(x)).join(' ');
		},
		toggleClass(c: string, force?: boolean) {
			if (force === true) el.addClass(c);
			else if (force === false) el.removeClass(c);
			else if (el.hasClass(c)) el.removeClass(c);
			else el.addClass(c);
		},
		hasClass(c: string) {
			return el.className.split(/\s+/).includes(c);
		},
		setAttr(k: string, v: string) { el.attrs[k] = v; },
		setAttribute(k: string, v: string) { el.attrs[k] = v; },
		getAttribute(k: string) { return el.attrs[k] ?? null; },
		setText(t: string) { el.textContent = t; },
		setCssProps(p: Record<string, string>) { Object.assign(el.style, p); },
		setCssStyles(p: Record<string, string>) { Object.assign(el.style, p); },
		addEventListener(type: string, fn: (e?: unknown) => void) {
			const list = el.listeners.get(type) ?? [];
			list.push(fn);
			el.listeners.set(type, list);
		},
		dispatch(type: string, event: unknown = { stopPropagation() {}, preventDefault() {} }) {
			if (type === 'click' && el.onclick) el.onclick(event);
			const list = el.listeners.get(type) ?? [];
			for (const fn of list) fn(event);
		},
		empty() {
			for (const child of el.children) {
				child.parentElement = null;
				child.parentNode = null;
			}
			el.children = [];
		},
		remove() {
			if (!el.parentElement) return;
			const idx = el.parentElement.children.indexOf(el);
			if (idx >= 0) el.parentElement.children.splice(idx, 1);
			el.parentElement = null;
			el.parentNode = null;
		},
		contains(node: MockNode | null) {
			if (!node) return false;
			if (node === el) return true;
			return el.children.some(ch => ch.contains(node));
		},
		appendChild(c: MockNode) {
			if (c.tagName === '#FRAGMENT') {
				for (const sub of [...c.children]) {
					el.appendChild(sub);
				}
				c.children = [];
				return c;
			}
			if (c.parentElement) c.remove();
			c.parentElement = el;
			c.parentNode = el;
			el.children.push(c);
			return c;
		},
		insertBefore(c: MockNode, ref: MockNode | null) {
			if (!ref) return el.appendChild(c);
			const idx = el.children.indexOf(ref);
			if (idx < 0) return el.appendChild(c);
			if (c.parentElement) c.remove();
			c.parentElement = el;
			c.parentNode = el;
			el.children.splice(idx, 0, c);
			return c;
		},
		createDiv(arg?: string | { cls?: string; text?: string }) {
			const c = typeof arg === 'string' ? arg : (arg?.cls ?? '');
			const t = typeof arg === 'object' ? (arg?.text ?? '') : '';
			const child = createMockNode('div', c, t, doc, el.isConnected);
			return el.appendChild(child);
		},
		createSpan(arg?: string | { cls?: string; text?: string }) {
			const c = typeof arg === 'string' ? arg : (arg?.cls ?? '');
			const t = typeof arg === 'object' ? (arg?.text ?? '') : '';
			const child = createMockNode('span', c, t, doc, el.isConnected);
			return el.appendChild(child);
		},
		createEl(tag: string, arg?: { cls?: string; type?: string; text?: string }) {
			const child = createMockNode(tag, arg?.cls ?? '', arg?.text ?? '', doc, el.isConnected);
			if (arg?.type) child.setAttr('type', arg.type);
			return el.appendChild(child);
		},
		querySelector(sel: string) {
			return el.querySelectorAll(sel)[0] ?? null;
		},
		querySelectorAll(sel: string) {
			const results: MockNode[] = [];
			const cls = sel.startsWith('.') ? sel.slice(1) : null;
			const walk = (node: MockNode) => {
				for (const ch of node.children) {
					if (cls && ch.hasClass(cls)) results.push(ch);
					walk(ch);
				}
			};
			walk(el);
			return results;
		},
		getBoundingClientRect() {
			return { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() { return {}; } } as DOMRect;
		}
	};
	return el;
}

describe('P2 chunked rendering & cancellation', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('runChunkedRender', () => {
		it('uses sync fast path when items <= syncThreshold without calling rAF', () => {
			const raf = createFakeRaf();
			const container = createMockNode('div', 'root', '', {
				defaultView: {
					requestAnimationFrame: raf.requestAnimationFrame,
					cancelAnimationFrame: raf.cancelAnimationFrame
				}
			});
			const rendered: number[] = [];
			const batches: Array<[number, boolean]> = [];

			runChunkedRender({
				container: container as unknown as HTMLElement,
				items: [1, 2, 3, 4],
				syncThreshold: 10,
				renderItem: (n) => rendered.push(n),
				onBatchComplete: (count, done) => batches.push([count, done])
			});

			expect(rendered).toEqual([1, 2, 3, 4]);
			expect(batches).toEqual([[4, true]]);
			expect(raf.rafCalls).toBe(0);
		});

		it('falls back to sync when requestAnimationFrame is unavailable', () => {
			const container = createMockNode('div', 'root', '', { defaultView: {} });
			const rendered: number[] = [];

			runChunkedRender({
				container: container as unknown as HTMLElement,
				items: Array.from({ length: 100 }, (_, i) => i),
				syncThreshold: 10,
				initialChunkSize: 5,
				renderItem: (n) => rendered.push(n)
			});

			expect(rendered).toHaveLength(100);
		});

		it('renders initial chunk synchronously and completes remaining items over rAF ticks', () => {
			const raf = createFakeRaf();
			const container = createMockNode('div', 'root', '', {
				defaultView: {
					requestAnimationFrame: raf.requestAnimationFrame,
					cancelAnimationFrame: raf.cancelAnimationFrame,
					performance: { now: () => 0 }
				}
			});
			const items = Array.from({ length: 10 }, (_, i) => i);
			const rendered: number[] = [];
			const batches: Array<[number, boolean]> = [];

			runChunkedRender({
				container: container as unknown as HTMLElement,
				items,
				syncThreshold: 2,
				initialChunkSize: 3,
				maxItemsPerFrame: 4,
				renderItem: (n) => rendered.push(n),
				onBatchComplete: (count, done) => batches.push([count, done])
			});

			expect(rendered).toEqual([0, 1, 2]);
			expect(batches).toEqual([[3, false]]);
			expect(raf.pendingCount()).toBe(1);

			raf.flushNext();
			expect(rendered).toEqual([0, 1, 2, 3, 4, 5, 6]);
			expect(batches).toEqual([[3, false], [7, false]]);

			raf.flushNext();
			expect(rendered).toEqual(items);
			expect(batches).toEqual([[3, false], [7, false], [10, true]]);
			expect(raf.pendingCount()).toBe(0);
		});

		it('cancels prior render when re-rendering the same container', () => {
			const raf = createFakeRaf();
			const container = createMockNode('div', 'root', '', {
				defaultView: {
					requestAnimationFrame: raf.requestAnimationFrame,
					cancelAnimationFrame: raf.cancelAnimationFrame,
					performance: { now: () => 0 }
				}
			});
			const first: number[] = [];
			const second: number[] = [];

			runChunkedRender({
				container: container as unknown as HTMLElement,
				items: [1, 2, 3, 4, 5, 6],
				syncThreshold: 1,
				initialChunkSize: 2,
				maxItemsPerFrame: 2,
				renderItem: (n) => first.push(n)
			});
			expect(first).toEqual([1, 2]);
			expect(raf.pendingCount()).toBe(1);

			runChunkedRender({
				container: container as unknown as HTMLElement,
				items: [10, 20],
				syncThreshold: 10,
				renderItem: (n) => second.push(n)
			});
			expect(raf.cancelCalls).toBe(1);
			expect(raf.pendingCount()).toBe(0);
			raf.flushAll();
			expect(first).toEqual([1, 2]);
			expect(second).toEqual([10, 20]);
		});

		it('cancels on ownerComponent.unload, shouldContinue() === false, and disconnect after connect', () => {
			const raf = createFakeRaf();
			const doc = {
				defaultView: {
					requestAnimationFrame: raf.requestAnimationFrame,
					cancelAnimationFrame: raf.cancelAnimationFrame,
					performance: { now: () => 0 }
				}
			};

			// 1. ownerComponent.unload
			const c1 = createMockNode('div', 'c1', '', doc);
			const comp = createTestComponent();
			const r1: number[] = [];
			runChunkedRender({
				container: c1 as unknown as HTMLElement,
				items: [1, 2, 3, 4, 5],
				syncThreshold: 1,
				initialChunkSize: 1,
				ownerComponent: comp,
				renderItem: (n) => r1.push(n)
			});
			comp.unload();
			raf.flushAll();
			expect(r1).toEqual([1]);

			// 2. shouldContinue() === false
			const c2 = createMockNode('div', 'c2', '', doc);
			let allowed = true;
			const r2: number[] = [];
			runChunkedRender({
				container: c2 as unknown as HTMLElement,
				items: [1, 2, 3, 4, 5],
				syncThreshold: 1,
				initialChunkSize: 1,
				shouldContinue: () => allowed,
				renderItem: (n) => r2.push(n)
			});
			allowed = false;
			raf.flushAll();
			expect(r2).toEqual([1]);

			// 3. Disconnect after being connected
			const c3 = createMockNode('div', 'c3', '', doc, true);
			const r3: number[] = [];
			runChunkedRender({
				container: c3 as unknown as HTMLElement,
				items: [1, 2, 3, 4, 5],
				syncThreshold: 1,
				initialChunkSize: 1,
				renderItem: (n) => r3.push(n)
			});
			c3.isConnected = false;
			raf.flushAll();
			expect(r3).toEqual([1]);
			cancelChunkedRender(c3 as unknown as HTMLElement);
		});
	});

	describe('CorkboardGridRenderer.render', () => {
		it('chunks >60 cards, preserves collapsed state for late-arriving cards, and cancels stale renders', () => {
			const raf = createFakeRaf();
			const container = createMockNode('div', 'wn-corkboard-grid', '', {
				defaultView: {
					requestAnimationFrame: raf.requestAnimationFrame,
					cancelAnimationFrame: raf.cancelAnimationFrame,
					performance: { now: () => 0 }
				}
			});
			const files = Array.from({ length: 70 }, (_, i) => {
				const name = `Ch${String(i + 1).padStart(3, '0')}.md`;
				const f = new TFile(name, `Book/Vol1/${name}`);
				f.parent = { path: 'Book/Vol1' } as unknown as TFile['parent'];
				return f;
			});

			const mockApp = {
				metadataCache: { getFileCache: () => ({ frontmatter: {} }) },
				vault: { read: vi.fn().mockResolvedValue(''), cachedRead: vi.fn().mockResolvedValue('') },
				workspace: { openLinkText: vi.fn() }
			} as unknown as App;

			const mockPlugin = {
				settings: {
					enableWordCount: false,
					showChapterWordCount: false,
					showLoreOnCards: false,
					cardMaxLoreLines: 2
				},
				cacheManager: { getWordCount: () => 0, getCharCount: () => 0, getFileCache: () => 0 },
				calculateAccurateWords: () => 0,
				characterManager: { getBookPathForFile: () => 'Book', getCharacterFile: () => null },
				saveSettings: vi.fn()
			} as unknown as Parameters<typeof CorkboardGridRenderer.render>[0]['plugin'];

			CorkboardGridRenderer.render({
				app: mockApp,
				plugin: mockPlugin,
				container: container as unknown as HTMLElement,
				files: files as unknown as Parameters<typeof CorkboardGridRenderer.render>[0]['files'],
				foreshadowingMap: new Map(),
				draggable: false,
				currentBookPath: 'Book',
				onSaveStateChange: () => {},
				groupVolumeCards: false
			});

			const initialCards = container.querySelectorAll('.wn-corkboard-card');
			expect(initialCards.length).toBe(36);
			expect(raf.pendingCount()).toBe(1);

			// Collapse the volume before remaining frames render
			const header = container.querySelector('.wn-corkboard-volume-header');
			expect(header).not.toBeNull();
			header?.dispatch('click');
			expect(header?.hasClass('is-collapsed')).toBe(true);

			raf.flushAll();
			const allCards = container.querySelectorAll('.wn-corkboard-card');
			expect(allCards.length).toBe(70);
			// Every card (including late-arriving ones) must be marked collapsed
			expect(allCards.every(c => c.hasClass('is-volume-collapsed'))).toBe(true);

			// Expanding reveals all 70 cards
			header?.dispatch('click');
			expect(allCards.every(c => !c.hasClass('is-volume-collapsed'))).toBe(true);

			// Re-render cancels prior pending frames
			CorkboardGridRenderer.render({
				app: mockApp,
				plugin: mockPlugin,
				container: container as unknown as HTMLElement,
				files: files as unknown as Parameters<typeof CorkboardGridRenderer.render>[0]['files'],
				foreshadowingMap: new Map(),
				draggable: false,
				currentBookPath: 'Book',
				onSaveStateChange: () => {}
			});
			expect(raf.pendingCount()).toBe(1);
			CorkboardGridRenderer.render({
				app: mockApp,
				plugin: mockPlugin,
				container: container as unknown as HTMLElement,
				files: files.slice(0, 2) as unknown as Parameters<typeof CorkboardGridRenderer.render>[0]['files'],
				foreshadowingMap: new Map(),
				draggable: false,
				currentBookPath: 'Book',
				onSaveStateChange: () => {}
			});
			expect(raf.cancelCalls).toBeGreaterThanOrEqual(1);
			expect(raf.pendingCount()).toBe(0);
		});
	});

	describe('LoreAppearanceTableRenderer.render', () => {
		it('chunks >50 lore rows and cancels stale batches when toggling filter mid-render', async () => {
			const raf = createFakeRaf();
			const container = createMockNode('div', 'host', '', {
				defaultView: {
					requestAnimationFrame: raf.requestAnimationFrame,
					cancelAnimationFrame: raf.cancelAnimationFrame,
					setTimeout: window.setTimeout.bind(window),
					clearTimeout: window.clearTimeout.bind(window),
					performance: { now: () => 0 }
				}
			});
			const loreFile = new TFile('Book/Lore/Chars.md');
			const ch1 = new TFile('Book/Ch1.md');
			const entries: LoreEntry[] = Array.from({ length: 65 }, (_, i) => ({
				heading: `Char${String(i + 1).padStart(2, '0')}`,
				file: loreFile,
				content: '',
				aliases: [],
				important: false
			})) as unknown as LoreEntry[];
			const entryMap = new Map(entries.map(e => [e.heading, e]));
			const mockApp = {
				metadataCache: {
					getFileCache: (f: TFile) => {
						if (f.path === ch1.path) {
							return { frontmatter: { lore: ['Char01×2', 'Char02×1'] } };
						}
						return { frontmatter: {}, headings: [] };
					}
				},
				vault: { cachedRead: vi.fn().mockResolvedValue('') }
			} as unknown as App;

			await LoreAppearanceTableRenderer.render({
				container: container as unknown as HTMLElement,
				app: mockApp,
				files: [ch1] as unknown as Parameters<typeof LoreAppearanceTableRenderer.render>[0]['files'],
				currentBookPath: 'Book',
				bookPath: 'Book',
				allCharacters: entries.map(e => e.heading),
				orderedLoreEntries: entries,
				activeFilePath: '',
				enableSmartChapterSort: false,
				getCharacterFile: (_b, name) => entryMap.get(name) ?? null,
				getLoreSnapshot: async (entry) => ({
					name: entry.heading,
					type: '人物',
					relations: [],
					timelineEvents: []
				}) as unknown as LoreSnapshot,
				describeLoreGroup: () => ({ groupKey: 'g1', displayName: 'Group 1' }),
				onActiveFileChange: () => {}
			});

			// Initial chunk mounts synchronously
			expect(container.querySelectorAll('.wn-lore-appearance-item').length).toBe(30);
			expect(raf.pendingCount()).toBe(1);

			// Toggle "include zero appearance" mid-render -> cancels stale frames & renders only 2 appeared rows
			const checkbox = container.querySelector('.wn-lore-appearance-zero-checkbox');
			expect(checkbox).not.toBeNull();
			if (checkbox) {
				checkbox.checked = false;
				checkbox.dispatch('change');
			}
			expect(raf.cancelCalls).toBeGreaterThanOrEqual(1);
			raf.flushAll();
			expect(container.querySelectorAll('.wn-lore-appearance-item').length).toBe(2);
		});
	});

	describe('renderTrajectoryMode', () => {
		it('chunks >16 swimlanes, attaches grid before controlsBar on initial mount, and stops on ownerComponent.unload', () => {
			const raf = createFakeRaf();
			const container = createMockNode('div', 'traj-host', '', {
				defaultView: {
					requestAnimationFrame: raf.requestAnimationFrame,
					cancelAnimationFrame: raf.cancelAnimationFrame,
					performance: { now: () => 0 }
				}
			});
			const lores = Array.from({ length: 20 }, (_, i) => `Lore${String(i + 1).padStart(2, '0')}`);
			const entries: TimelineEntry[] = lores.map((lore, idx) => ({
				time: `T${idx + 1}`,
				description: `Event ${idx + 1}`,
				chapter: `Chapter ${idx + 1}`,
				lores: [lore],
				type: '主线',
				rawBlock: ''
			}));

			const comp = createTestComponent();
			const mockApp = {
				metadataCache: { getFileCache: () => ({ frontmatter: {} }) }
			} as unknown as App;

			renderTrajectoryMode({
				container: container as unknown as HTMLElement,
				app: mockApp,
				displayEntries: entries,
				allEntries: entries,
				configuredTypes: ['主线'],
				allLores: lores,
				typeFilter: [],
				loreFilter: [],
				resolveLinkToFile: () => null,
				onOpenEntry: async () => {},
				ownerComponent: comp,
				currentBookPath: 'Book',
				laneMode: 'lore'
			});

			const layout = container.querySelector('.wn-timeline-trajectory-layout');
			expect(layout).not.toBeNull();
			const grid = container.querySelector('.wn-trajectory-grid');
			const controls = container.querySelector('.wn-trajectory-controls');
			expect(grid).not.toBeNull();
			expect(controls).not.toBeNull();
			expect(layout!.children.indexOf(grid!)).toBeLessThan(layout!.children.indexOf(controls!));

			const isLoreHeader = (n: MockNode) => n.hasClass('wn-trajectory-lane-header') && n.hasClass('is-lore');
			const initialLaneHeaders = grid!.querySelectorAll('.wn-trajectory-lane-header').filter(isLoreHeader);
			expect(initialLaneHeaders.length).toBe(10);
			expect(raf.pendingCount()).toBe(1);

			// Flush all finishes all 20 swimlanes
			raf.flushAll();
			expect(grid!.querySelectorAll('.wn-trajectory-lane-header').filter(isLoreHeader).length).toBe(20);

			// Re-render and unload mid-flight cancels remaining swimlanes
			container.empty();
			const comp2 = createTestComponent();
			renderTrajectoryMode({
				container: container as unknown as HTMLElement,
				app: mockApp,
				displayEntries: entries,
				allEntries: entries,
				configuredTypes: ['主线'],
				allLores: lores,
				typeFilter: [],
				loreFilter: [],
				resolveLinkToFile: () => null,
				onOpenEntry: async () => {},
				ownerComponent: comp2,
				currentBookPath: 'Book',
				laneMode: 'lore'
			});
			const grid2 = container.querySelector('.wn-trajectory-grid')!;
			expect(grid2.querySelectorAll('.wn-trajectory-lane-header').filter(isLoreHeader).length).toBe(10);
			comp2.unload();
			raf.flushAll();
			expect(grid2.querySelectorAll('.wn-trajectory-lane-header').filter(isLoreHeader).length).toBe(10);
		});
	});
});
