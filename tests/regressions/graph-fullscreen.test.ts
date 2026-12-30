import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockElement } from '../mocks/MockElement';
import {
	GraphWorkspaceController,
	type GraphWorkspacePluginContext
} from '../../src/ui/components/graph/GraphWorkspaceController';
import type { GraphData, GraphNode } from '../../src/services/RelationGraphManager';

const {
	MockTFile,
	mockSetIcon,
	mockSetTooltip,
	mockSmartLocateAndHighlight,
	openedModals
} = vi.hoisted(() => {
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

	const modals: Array<{
		instance: {
			close: () => void;
			onOpen?: () => void;
			onClose?: () => void;
			containerEl: MockElement;
			modalEl: MockElement;
			contentEl: MockElement;
			triggerEscape: () => boolean | undefined;
		};
		superCloseCalls: number;
	}> = [];

	return {
		MockTFile: HoistedMockTFile,
		mockSetIcon: vi.fn((el: MockElement, icon: string) => {
			el.setAttribute('data-icon', icon);
		}),
		mockSetTooltip: vi.fn((el: MockElement, text: string) => {
			el.setAttribute('data-tooltip', text);
		}),
		mockSmartLocateAndHighlight: vi.fn(),
		openedModals: modals
	};
});

(MockElement.prototype as unknown as { getBoundingClientRect: () => unknown; getContext: () => unknown }).getBoundingClientRect = () => ({
	width: 390,
	height: 844,
	top: 0,
	left: 0,
	right: 390,
	bottom: 844
});
(MockElement.prototype as unknown as { getContext: () => unknown }).getContext = () => ({
	clearRect: vi.fn(),
	save: vi.fn(),
	restore: vi.fn(),
	scale: vi.fn(),
	translate: vi.fn()
});

vi.mock('obsidian', () => {
	class MockModal {
		app: unknown;
		containerEl = new MockElement('modal-container');
		modalEl = new MockElement('modal');
		contentEl = new MockElement('modal-content');
		private escapeHandlers: Array<() => boolean | void> = [];
		scope = {
			register: (_mods: string[], key: string, cb: () => boolean | void) => {
				if (key === 'Escape') {
					this.escapeHandlers.push(cb);
				}
			}
		};
		private record: (typeof openedModals)[number] | null = null;

		constructor(app: unknown) {
			this.app = app;
			this.containerEl.appendChild(this.modalEl);
			this.modalEl.appendChild(this.contentEl);
		}

		onOpen(): void {}

		onClose(): void {}

		open(): void {
			this.record = {
				instance: this as unknown as (typeof openedModals)[number]['instance'],
				superCloseCalls: 0
			};
			openedModals.push(this.record);
			this.onOpen();
		}

		close(): void {
			if (this.record) {
				this.record.superCloseCalls += 1;
			}
			this.onClose();
		}

		triggerEscape(): boolean | undefined {
			const handler = this.escapeHandlers[this.escapeHandlers.length - 1];
			return handler ? (handler() as boolean | undefined) : undefined;
		}
	}

	return {
		Component: class {
			load(): void {}
			unload(): void {}
			register(_cb: () => void): void {}
			registerEvent(): void {}
		},
		Modal: MockModal,
		Setting: class {
			setName() { return this; }
			setHeading() { return this; }
		},
		Platform: { isMobile: true },
		TFile: MockTFile,
		Notice: class {},
		setIcon: mockSetIcon,
		setTooltip: mockSetTooltip
	};
});

vi.mock('../../src/utils/leaf', () => ({
	smartLocateAndHighlight: mockSmartLocateAndHighlight
}));

vi.mock('../../src/services/ForceLayoutEngine', () => ({
	ForceLayoutEngine: class {
		nodes: unknown[] = [];
		edges: unknown[] = [];
		destroy = vi.fn();
		tick = vi.fn().mockReturnValue(false);
		updateData = vi.fn();
		reheat = vi.fn();
		resize = vi.fn();
		isConverged = true;
	}
}));

vi.mock('../../src/ui/components/GraphRenderer', () => ({
	GraphRenderer: {
		DPR: 1,
		getThemeColors: vi.fn().mockReturnValue({ curveOffset: 20 }),
		getNodeTypeColor: vi.fn().mockReturnValue('var(--interactive-accent)'),
		releaseColorProbe: vi.fn(),
		buildEdgeOffsets: vi.fn(),
		calculateProtagonistViewport: vi.fn().mockReturnValue({ scale: 1, panX: 0, panY: 0 }),
		render: vi.fn()
	}
}));

const capturedCallbacks: Array<Record<string, (...args: unknown[]) => unknown>> = [];

vi.mock('../../src/ui/components/GraphInteractionController', () => ({
	GraphInteractionController: class {
		constructor(
			_canvas: HTMLCanvasElement,
			_state: unknown,
			callbacks: Record<string, (...args: unknown[]) => unknown>
		) {
			capturedCallbacks.push(callbacks);
		}
		bindEvents = vi.fn();
		unbindEvents = vi.fn();
		updateLayout = vi.fn();
	}
}));

function createMockDocAndWindow(bodyClass = 'is-phone') {
	const body = new MockElement(bodyClass);
	const winListeners = new Map<string, Set<() => void>>();
	const docListeners = new Map<string, Set<(ev?: unknown) => void>>();
	const vvListeners = new Map<string, Set<() => void>>();
	const visualViewport = {
		width: 390,
		height: 844,
		offsetLeft: 0,
		offsetTop: 0,
		addEventListener: vi.fn((type: string, cb: () => void) => {
			if (!vvListeners.has(type)) vvListeners.set(type, new Set());
			vvListeners.get(type)!.add(cb);
		}),
		removeEventListener: vi.fn((type: string, cb: () => void) => {
			vvListeners.get(type)?.delete(cb);
		})
	};
	const win = {
		innerWidth: 390,
		innerHeight: 844,
		devicePixelRatio: 2,
		visualViewport,
		requestAnimationFrame: vi.fn((cb: () => void) => {
			cb();
			return 1;
		}),
		cancelAnimationFrame: vi.fn(),
		setTimeout: vi.fn((cb: () => void, ms?: number) => setTimeout(cb, ms)),
		clearTimeout: vi.fn((id: ReturnType<typeof setTimeout>) => clearTimeout(id)),
		addEventListener: vi.fn((type: string, cb: () => void) => {
			if (!winListeners.has(type)) winListeners.set(type, new Set());
			winListeners.get(type)!.add(cb);
		}),
		removeEventListener: vi.fn((type: string, cb: () => void) => {
			winListeners.get(type)?.delete(cb);
		})
	};
	const doc = {
		body,
		hidden: false,
		visibilityState: 'visible',
		activeElement: null as MockElement | null,
		defaultView: win,
		addEventListener: vi.fn((type: string, cb: (ev?: unknown) => void) => {
			if (!docListeners.has(type)) docListeners.set(type, new Set());
			docListeners.get(type)!.add(cb);
		}),
		removeEventListener: vi.fn((type: string, cb: (ev?: unknown) => void) => {
			docListeners.get(type)?.delete(cb);
		}),
		dispatchDocEvent: (type: string, ev: unknown) => {
			for (const cb of Array.from(docListeners.get(type) ?? [])) {
				cb(ev);
			}
		}
	};

	const attachOwnerDocument = (el: MockElement) => {
		Object.defineProperty(el, 'ownerDocument', {
			value: doc,
			configurable: true
		});
		const origCreateEl = el.createEl.bind(el);
		el.createEl = (tag: string, o?: unknown) => {
			const child = origCreateEl(tag, o as never);
			attachOwnerDocument(child);
			return child;
		};
		const origCreateDiv = el.createDiv.bind(el);
		el.createDiv = (o?: unknown) => {
			const child = origCreateDiv(o as never);
			attachOwnerDocument(child);
			return child;
		};
		const origCreateSpan = el.createSpan.bind(el);
		el.createSpan = (o?: unknown) => {
			const child = origCreateSpan(o as never);
			attachOwnerDocument(child);
			return child;
		};
	};

	attachOwnerDocument(body);
	return { doc, win, body, attachOwnerDocument };
}

function createHarness(options?: { desktop?: boolean }) {
	const { doc, win, body, attachOwnerDocument } = createMockDocAndWindow(options?.desktop ? '' : 'is-phone');
	const workbenchEl = body.createDiv('view-content wn-corkboard-container wn-workbench-container is-graph-mode');
	const parentEl = workbenchEl.createDiv('wn-workbench-body-scroll is-graph-mode');
	const rootEl = parentEl.createDiv('wn-lore-board-content');
	attachOwnerDocument(workbenchEl);
	attachOwnerDocument(parentEl);
	attachOwnerDocument(rootEl);

	const loreFile = new MockTFile('characters.md', 'book/lore/characters.md', 'book/lore');
	const nodeA: GraphNode = {
		id: 'Hero',
		file: loreFile as never,
		heading: 'Hero',
		nodeType: 'protagonist',
		categoryKey: 'file:characters',
		categoryLabel: 'characters',
		x: 100,
		y: 100,
		vx: 0,
		vy: 0,
		pinned: false
	};
	const graphData: GraphData = {
		nodes: [nodeA],
		edges: []
	};

	const app = {
		vault: {
			getAbstractFileByPath: vi.fn().mockReturnValue(loreFile)
		},
		metadataCache: {
			getFileCache: vi.fn().mockReturnValue({ headings: [] })
		},
		workspace: {
			getActiveFile: vi.fn().mockReturnValue(null)
		}
	};

	const plugin: GraphWorkspacePluginContext = {
		settings: {},
		saveSettings: vi.fn().mockResolvedValue(undefined),
		characterManager: {
			getCharacterFile: vi.fn().mockReturnValue({ file: loreFile, heading: 'Hero' })
		},
		relationGraphManager: {
			buildGraphData: vi.fn().mockResolvedValue(graphData)
		}
	};

	const controller = new GraphWorkspaceController({
		app: app as never,
		plugin,
		container: rootEl as unknown as HTMLElement,
		bookPath: 'book',
		files: [loreFile as never],
		primaryFile: loreFile as never
	});

	return { controller, workbenchEl, parentEl, rootEl, body, win, doc, loreFile, nodeA };
}

describe('GraphWorkspaceController mobile/tablet fullscreen', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		openedModals.length = 0;
		capturedCallbacks.length = 0;
		vi.stubGlobal('window', {
			innerWidth: 390,
			innerHeight: 844,
			devicePixelRatio: 2,
			requestAnimationFrame: (cb: () => void) => {
				cb();
				return 1;
			},
			cancelAnimationFrame: vi.fn(),
			setTimeout: (cb: () => void, ms?: number) => setTimeout(cb, ms),
			clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
		});
		vi.stubGlobal('ResizeObserver', class {
			observe = vi.fn();
			disconnect = vi.fn();
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('uses rotate-ccw for reset view and places the fullscreen toggle button immediately to its right', () => {
		const { controller, rootEl } = createHarness();
		const rightGroup = rootEl.querySelector('.wn-graph-toolbar-right')!;
		const buttons = rightGroup.children;

		const resetBtn = buttons[buttons.length - 2];
		const fullscreenBtn = buttons[buttons.length - 1];

		expect(resetBtn.getAttribute('data-icon')).toBe('rotate-ccw');
		expect(fullscreenBtn.hasClass('wn-graph-fullscreen-btn')).toBe(true);
		expect(fullscreenBtn.getAttribute('data-icon')).toBe('maximize');
		expect(fullscreenBtn.getAttribute('aria-pressed')).toBe('false');

		controller.destroy();
	});

	it('relocates the graph container into fullscreen modal and restores it synchronously on exit', async () => {
		const { controller, parentEl, rootEl, loreFile } = createHarness();
		await controller.load({
			primaryFile: loreFile as never,
			files: [loreFile as never],
			bookPath: 'book'
		});

		const fullscreenBtn = rootEl.querySelector('.wn-graph-fullscreen-btn')!;
		fullscreenBtn.dispatchEvent('click', { stopPropagation: vi.fn() });

		expect(openedModals).toHaveLength(1);
		const shell = rootEl.parentElement!;
		expect(shell.hasClass('wn-graph-fullscreen-shell')).toBe(true);
		expect(rootEl.hasClass('is-fullscreen')).toBe(true);
		expect(parentEl.querySelector('.wn-graph-fullscreen-placeholder')).not.toBeNull();
		expect(fullscreenBtn.getAttribute('data-icon')).toBe('minimize');
		expect(fullscreenBtn.getAttribute('aria-pressed')).toBe('true');
		expect(fullscreenBtn.hasClass('is-active')).toBe(true);

		// Exit via the same toolbar button
		fullscreenBtn.dispatchEvent('click', { stopPropagation: vi.fn() });

		expect(rootEl.parentElement).toBe(parentEl);
		expect(rootEl.hasClass('is-fullscreen')).toBe(false);
		expect(parentEl.querySelector('.wn-graph-fullscreen-placeholder')).toBeNull();
		expect(fullscreenBtn.getAttribute('data-icon')).toBe('maximize');
		expect(fullscreenBtn.getAttribute('aria-pressed')).toBe('false');
		expect(fullscreenBtn.hasClass('is-active')).toBe(false);
		expect(openedModals[0].superCloseCalls).toBe(1);

		controller.destroy();
	});

	it('keeps filter popover usable in fullscreen and consumes Escape for popover before closing fullscreen', async () => {
		const { controller, parentEl, rootEl, body, loreFile } = createHarness();
		await controller.load({
			primaryFile: loreFile as never,
			files: [loreFile as never],
			bookPath: 'book'
		});

		const fullscreenBtn = rootEl.querySelector('.wn-graph-fullscreen-btn')!;
		fullscreenBtn.dispatchEvent('click', { stopPropagation: vi.fn() });

		const rightGroup = rootEl.querySelector('.wn-graph-toolbar-right')!;
		const filterBtn = rightGroup.querySelector('.wn-graph-trigger-btn')!;
		filterBtn.dispatchEvent('click', { stopPropagation: vi.fn() });

		expect(body.querySelector('.wn-graph-filter-popover')).not.toBeNull();

		// First Escape closes filter popover while staying in fullscreen
		openedModals[0].instance.triggerEscape();
		expect(body.querySelector('.wn-graph-filter-popover')).toBeNull();
		expect(rootEl.hasClass('is-fullscreen')).toBe(true);
		expect(openedModals[0].superCloseCalls).toBe(0);

		// Second Escape exits fullscreen
		openedModals[0].instance.triggerEscape();
		expect(rootEl.parentElement).toBe(parentEl);
		expect(rootEl.hasClass('is-fullscreen')).toBe(false);
		expect(openedModals[0].superCloseCalls).toBe(1);

		controller.destroy();
	});

	it('exits fullscreen automatically before navigating to a double-clicked node document', async () => {
		const { controller, parentEl, rootEl, loreFile, nodeA } = createHarness();
		await controller.load({
			primaryFile: loreFile as never,
			files: [loreFile as never],
			bookPath: 'book'
		});

		const fullscreenBtn = rootEl.querySelector('.wn-graph-fullscreen-btn')!;
		fullscreenBtn.dispatchEvent('click', { stopPropagation: vi.fn() });
		expect(rootEl.hasClass('is-fullscreen')).toBe(true);

		const callbacks = capturedCallbacks[capturedCallbacks.length - 1];
		callbacks.onNodeDoubleClick(nodeA);

		expect(rootEl.hasClass('is-fullscreen')).toBe(false);
		expect(rootEl.parentElement).toBe(parentEl);
		expect(mockSmartLocateAndHighlight).toHaveBeenCalledTimes(1);

		controller.destroy();
	});

	it('force-closes the active fullscreen modal when controller is destroyed', () => {
		const { controller, rootEl } = createHarness();
		const fullscreenBtn = rootEl.querySelector('.wn-graph-fullscreen-btn')!;
		fullscreenBtn.dispatchEvent('click', { stopPropagation: vi.fn() });

		expect(openedModals).toHaveLength(1);
		expect(rootEl.hasClass('is-fullscreen')).toBe(true);

		controller.destroy();

		expect(rootEl.hasClass('is-fullscreen')).toBe(false);
		expect(openedModals[0].superCloseCalls).toBe(1);
	});

	it('clamps fullscreen filter popover inside mobile safe-area insets for notch and system navbar', async () => {
		const { controller, rootEl, body, loreFile } = createHarness();
		body.setCssProps({
			'--safe-area-inset-top': '44px',
			'--safe-area-inset-right': '36px',
			'--safe-area-inset-bottom': '28px',
			'--safe-area-inset-left': '36px'
		});
		await controller.load({
			primaryFile: loreFile as never,
			files: [loreFile as never],
			bookPath: 'book'
		});

		const fullscreenBtn = rootEl.querySelector('.wn-graph-fullscreen-btn')!;
		fullscreenBtn.dispatchEvent('click', { stopPropagation: vi.fn() });

		const rightGroup = rootEl.querySelector('.wn-graph-toolbar-right')!;
		const filterBtn = rightGroup.querySelector('.wn-graph-trigger-btn')!;
		(filterBtn as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({
			width: 72,
			height: 28,
			top: 50,
			left: 310,
			right: 382,
			bottom: 78
		});
		filterBtn.dispatchEvent('click', { stopPropagation: vi.fn() });

		const popover = body.querySelector('.wn-graph-filter-popover')!;
		expect(popover).not.toBeNull();
		const leftPx = Number.parseFloat(popover.style['--wn-popover-left']);
		const widthPx = Number.parseFloat(popover.style['--wn-popover-min-width']);
		const maxWidthPx = Number.parseFloat(popover.style['--wn-popover-max-width']);
		// Available width = 390 - (8+36) - (8+36) = 302; popover right edge stays <= 390 - 44 = 346
		expect(maxWidthPx).toBeLessThanOrEqual(302);
		expect(leftPx).toBeGreaterThanOrEqual(44);
		expect(leftPx + widthPx).toBeLessThanOrEqual(346);

		controller.destroy();
	});

	it('expands only within the current workbench pane on desktop without opening a global modal', async () => {
		const { controller, workbenchEl, parentEl, rootEl, body, doc, loreFile, nodeA } = createHarness({ desktop: true });
		await controller.load({
			primaryFile: loreFile as never,
			files: [loreFile as never],
			bookPath: 'book'
		});

		const fullscreenBtn = rootEl.querySelector('.wn-graph-fullscreen-btn')!;
		fullscreenBtn.dispatchEvent('click', { stopPropagation: vi.fn() });

		expect(openedModals).toHaveLength(0);
		expect(rootEl.parentElement).toBe(parentEl);
		expect(workbenchEl.hasClass('is-graph-pane-fullscreen')).toBe(true);
		expect(rootEl.hasClass('is-fullscreen')).toBe(true);
		expect(fullscreenBtn.getAttribute('data-icon')).toBe('minimize');
		expect(fullscreenBtn.getAttribute('aria-pressed')).toBe('true');

		// Double-clicking a node opens it in a split pane while keeping desktop pane-fullscreen active
		const callbacks = capturedCallbacks[capturedCallbacks.length - 1];
		callbacks.onNodeDoubleClick(nodeA);
		expect(mockSmartLocateAndHighlight).toHaveBeenCalledTimes(1);
		expect(workbenchEl.hasClass('is-graph-pane-fullscreen')).toBe(true);

		// Escape while a filter popover is open closes only the popover, keeping pane-fullscreen
		const rightGroup = rootEl.querySelector('.wn-graph-toolbar-right')!;
		const filterBtn = rightGroup.querySelector('.wn-graph-trigger-btn')!;
		filterBtn.dispatchEvent('click', { stopPropagation: vi.fn() });
		expect(body.querySelector('.wn-graph-filter-popover')).not.toBeNull();

		const preventDefault = vi.fn();
		doc.dispatchDocEvent('keydown', { key: 'Escape', preventDefault });
		expect(body.querySelector('.wn-graph-filter-popover')).toBeNull();
		expect(workbenchEl.hasClass('is-graph-pane-fullscreen')).toBe(true);

		// Escape when no popover/modal is open exits desktop pane-fullscreen
		doc.dispatchDocEvent('keydown', { key: 'Escape', preventDefault });
		expect(workbenchEl.hasClass('is-graph-pane-fullscreen')).toBe(false);
		expect(rootEl.hasClass('is-fullscreen')).toBe(false);
		expect(fullscreenBtn.getAttribute('data-icon')).toBe('maximize');

		// Re-enter and verify destroy cleans up host pane class
		fullscreenBtn.dispatchEvent('click', { stopPropagation: vi.fn() });
		expect(workbenchEl.hasClass('is-graph-pane-fullscreen')).toBe(true);
		controller.destroy();
		expect(workbenchEl.hasClass('is-graph-pane-fullscreen')).toBe(false);
		expect(rootEl.hasClass('is-fullscreen')).toBe(false);
	});

	it('exposes the fullscreen button on desktop CSS and defines pane-scoped fullscreen layout rules', () => {
		const controlsCss = readFileSync(
			resolve(process.cwd(), 'src/styles/features/relation-graph-controls.css'),
			'utf8'
		);
		const workbenchCss = readFileSync(
			resolve(process.cwd(), 'src/styles/views/workbench.css'),
			'utf8'
		);
		expect(controlsCss).not.toContain('body:not(.is-phone):not(.is-tablet) .wn-lore-graph-container button.wn-graph-fullscreen-btn');
		expect(workbenchCss).toContain('.wn-workbench-container.is-graph-pane-fullscreen');
		expect(workbenchCss).toContain('.wn-workbench-container.is-graph-pane-fullscreen > .wn-corkboard-header');
	});
});
