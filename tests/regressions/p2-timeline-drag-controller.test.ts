import { describe, it, expect, vi, afterEach } from 'vitest';
import { createTimelineBoardDragController } from '../../src/ui/components/timeline/TimelineBoardDragController';
import { DRAG_MIME_NODE_INDEX } from '../../src/ui/components/timeline/TimelineBoardTypes';
import type { TimelineEntry } from '../../src/services/TimelineManager';
import type { Component } from 'obsidian';

function createFakeEl(cls = '') {
	const classes = new Set(cls.split(/\s+/).filter(Boolean));
	const listeners = new Map<string, Array<(e: unknown) => void>>();
	const attrs = new Map<string, string>();
	const cssProps = new Map<string, string>();
	const el = {
		isConnected: true,
		scrollTop: 0,
		clientHeight: 400,
		addClass: (c: string) => classes.add(c),
		removeClass: (c: string) => classes.delete(c),
		hasClass: (c: string) => classes.has(c),
		setAttribute: (k: string, v: string) => attrs.set(k, v),
		getAttribute: (k: string) => attrs.get(k) ?? null,
		setCssProps: (props: Record<string, string>) => {
			for (const [k, v] of Object.entries(props)) cssProps.set(k, v);
		},
		getCssProp: (k: string) => cssProps.get(k) ?? '',
		getBoundingClientRect: () => ({ top: 100, height: 40 }),
		addEventListener: (type: string, fn: (e: unknown) => void) => {
			const list = listeners.get(type) ?? [];
			list.push(fn);
			listeners.set(type, list);
		},
		dispatch: (type: string, event: unknown) => {
			for (const fn of listeners.get(type) ?? []) fn(event);
		},
	};
	return el;
}

function createFakeDocAndWin() {
	const docListeners = new Map<string, Array<(e: unknown) => void>>();
	const winListeners = new Map<string, Array<(e: unknown) => void>>();
	const fakeWin = {
		setTimeout: vi.fn((fn: () => void) => {
			fn();
			return 1;
		}),
		clearTimeout: vi.fn(),
		addEventListener: vi.fn((type: string, fn: (e: unknown) => void) => {
			const list = winListeners.get(type) ?? [];
			list.push(fn);
			winListeners.set(type, list);
		}),
		removeEventListener: vi.fn((type: string, fn: (e: unknown) => void) => {
			const list = (winListeners.get(type) ?? []).filter(f => f !== fn);
			winListeners.set(type, list);
		}),
		dispatch: (type: string, event: unknown = {}) => {
			for (const fn of winListeners.get(type) ?? []) fn(event);
		},
	};
	const fakeDoc = {
		defaultView: fakeWin,
		addEventListener: vi.fn((type: string, fn: (e: unknown) => void) => {
			const list = docListeners.get(type) ?? [];
			list.push(fn);
			docListeners.set(type, list);
		}),
		removeEventListener: vi.fn((type: string, fn: (e: unknown) => void) => {
			const list = (docListeners.get(type) ?? []).filter(f => f !== fn);
			docListeners.set(type, list);
		}),
		dispatch: (type: string, event: unknown = {}) => {
			for (const fn of docListeners.get(type) ?? []) fn(event);
		},
	};
	return { fakeDoc, fakeWin };
}

function makeDragEvent(sourceIndex: number, clientY = 100) {
	const store = new Map<string, string>();
	store.set(DRAG_MIME_NODE_INDEX, String(sourceIndex));
	return {
		clientY,
		button: 0,
		clientX: 10,
		preventDefault: vi.fn(),
		stopPropagation: vi.fn(),
		dataTransfer: {
			types: [DRAG_MIME_NODE_INDEX],
			effectAllowed: 'none',
			dropEffect: 'none',
			setData: (k: string, v: string) => store.set(k, v),
			getData: (k: string) => store.get(k) ?? '',
		},
	};
}

describe('TimelineBoardDragController (Batch 6 unit tests)', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function setup(options: { isDescending?: boolean; moveEntry?: ReturnType<typeof vi.fn> } = {}) {
		const { fakeDoc, fakeWin } = createFakeDocAndWin();
		const waterfallLayout = Object.assign(createFakeEl(), { ownerDocument: fakeDoc });
		const mainCol = Object.assign(createFakeEl(), { ownerDocument: fakeDoc });
		mainCol.scrollTop = 120;

		const allEntries: TimelineEntry[] = [
			{ time: '第1章', description: '', chapter: '', rawBlock: '', items: [] },
			{ time: '第2章', description: '', chapter: '', rawBlock: '', items: [] },
			{ time: '第3章', description: '', chapter: '', rawBlock: '', items: [] },
		];
		const displayEntries = options.isDescending ? [...allEntries].reverse() : [...allEntries];
		const displayPositionByEntryIndex = new Map<number, number>(
			options.isDescending
				? [[2, 0], [1, 1], [0, 2]]
				: [[0, 0], [1, 1], [2, 2]]
		);

		const moveEntry = options.moveEntry ?? vi.fn().mockResolvedValue('updated');
		const onSaveStateChange = vi.fn();
		const reloadBoard = vi.fn();
		const cleanups: Array<() => void> = [];
		const ownerComponent = {
			register: (fn: () => void) => { cleanups.push(fn); },
			unload: () => {
				for (const fn of cleanups.splice(0)) fn();
			},
		};

		const controller = createTimelineBoardDragController({
			app: {} as never,
			ownerComponent: ownerComponent as unknown as Component,
			timelineManager: { moveEntry } as never,
			bookFolder: '书',
			allEntries,
			displayEntries,
			displayPositionByEntryIndex,
			pendingEvents: [],
			isDescending: Boolean(options.isDescending),
			waterfallLayout: waterfallLayout as unknown as HTMLElement,
			mainCol: mainCol as unknown as HTMLElement,
			onSaveStateChange,
			reloadBoard,
		});

		return {
			controller,
			fakeDoc,
			fakeWin,
			waterfallLayout,
			mainCol,
			allEntries,
			moveEntry,
			onSaveStateChange,
			reloadBoard,
			ownerComponent,
		};
	}

	it('moves node with accurate indices in ascending order and calls save/reload callbacks', async () => {
		const ctx = setup({ isDescending: false });
		const handle0 = createFakeEl();
		const node0 = createFakeEl();
		const node2 = createFakeEl();

		ctx.controller.setupNodeHandle(handle0 as unknown as HTMLElement, node0 as unknown as HTMLElement, 0);
		ctx.controller.setupNodeDropzone(node2 as unknown as HTMLElement, 2, 'after');

		handle0.dispatch('dragstart', makeDragEvent(0));
		node2.dispatch('drop', makeDragEvent(0));
		await Promise.resolve();
		await Promise.resolve();

		expect(ctx.moveEntry).toHaveBeenCalledTimes(1);
		expect(ctx.moveEntry).toHaveBeenCalledWith(0, 2, '书', ctx.allEntries[0], ctx.allEntries[2]);
		expect(ctx.onSaveStateChange).toHaveBeenNthCalledWith(1, true);
		expect(ctx.onSaveStateChange).toHaveBeenNthCalledWith(2, false);
		expect(ctx.reloadBoard).toHaveBeenCalledTimes(1);
	});

	it('moves node with accurate indices in descending order', async () => {
		const ctx = setup({ isDescending: true });
		const handle2 = createFakeEl();
		const node2 = createFakeEl();
		const node0 = createFakeEl();

		ctx.controller.setupNodeHandle(handle2 as unknown as HTMLElement, node2 as unknown as HTMLElement, 2);
		ctx.controller.setupNodeDropzone(node0 as unknown as HTMLElement, 0, 'after');

		handle2.dispatch('dragstart', makeDragEvent(2));
		node0.dispatch('drop', makeDragEvent(2));
		await Promise.resolve();
		await Promise.resolve();

		expect(ctx.moveEntry).toHaveBeenCalledTimes(1);
		expect(ctx.moveEntry).toHaveBeenCalledWith(2, 0, '书', ctx.allEntries[2], ctx.allEntries[0]);
	});

	it('ignores adjacent no-op drops without calling moveEntry', async () => {
		const ctx = setup({ isDescending: false });
		const handle0 = createFakeEl();
		const node0 = createFakeEl();
		const node1 = createFakeEl();

		ctx.controller.setupNodeHandle(handle0 as unknown as HTMLElement, node0 as unknown as HTMLElement, 0);
		ctx.controller.setupNodeDropzone(node1 as unknown as HTMLElement, 1, 'before');

		handle0.dispatch('dragstart', makeDragEvent(0));
		node1.dispatch('drop', makeDragEvent(0));
		await Promise.resolve();

		expect(ctx.moveEntry).not.toHaveBeenCalled();
		expect(ctx.reloadBoard).not.toHaveBeenCalled();
	});

	it('waits for pending inline saves and aborts drop if an inline save fails', async () => {
		const ctx = setup({ isDescending: false });
		let resolveInline!: (ok: boolean) => void;
		const inlinePromise = new Promise<boolean>(resolve => { resolveInline = resolve; });
		ctx.controller.registerPendingInlineSave(inlinePromise);

		const handle0 = createFakeEl();
		const node0 = createFakeEl();
		const node2 = createFakeEl();

		ctx.controller.setupNodeHandle(handle0 as unknown as HTMLElement, node0 as unknown as HTMLElement, 0);
		ctx.controller.setupNodeDropzone(node2 as unknown as HTMLElement, 2, 'after');

		handle0.dispatch('dragstart', makeDragEvent(0));
		node2.dispatch('drop', makeDragEvent(0));
		await Promise.resolve();

		// Must wait while inline save is pending
		expect(ctx.moveEntry).not.toHaveBeenCalled();

		// Fail inline save -> must abort without calling moveEntry
		resolveInline(false);
		await inlinePromise;
		await Promise.resolve();
		await Promise.resolve();

		expect(ctx.moveEntry).not.toHaveBeenCalled();
		expect(ctx.reloadBoard).not.toHaveBeenCalled();
	});

	it('enters and exits sort mode cleanly on Escape, window blur, and component unload', () => {
		const ctx = setup({ isDescending: false });
		const handle0 = createFakeEl();
		const node0 = createFakeEl();
		ctx.controller.setupNodeHandle(handle0 as unknown as HTMLElement, node0 as unknown as HTMLElement, 0);

		// Enter via dragstart, exit via Escape
		handle0.dispatch('dragstart', makeDragEvent(0));
		expect(ctx.waterfallLayout.hasClass('is-node-sorting')).toBe(true);
		expect(node0.hasClass('is-node-dragging')).toBe(true);
		expect(ctx.mainCol.getCssProp('--wn-timeline-node-sort-buffer')).toBe('400px');

		ctx.fakeDoc.dispatch('keydown', { key: 'Escape' });
		expect(ctx.waterfallLayout.hasClass('is-node-sorting')).toBe(false);
		expect(node0.hasClass('is-node-dragging')).toBe(false);
		expect(ctx.mainCol.getCssProp('--wn-timeline-node-sort-buffer')).toBe('');
		expect(ctx.mainCol.scrollTop).toBe(120);

		// Enter again, exit via window blur
		handle0.dispatch('dragstart', makeDragEvent(0));
		expect(ctx.waterfallLayout.hasClass('is-node-sorting')).toBe(true);
		ctx.fakeWin.dispatch('blur');
		expect(ctx.waterfallLayout.hasClass('is-node-sorting')).toBe(false);

		// Enter again, exit via ownerComponent unload
		handle0.dispatch('dragstart', makeDragEvent(0));
		expect(ctx.waterfallLayout.hasClass('is-node-sorting')).toBe(true);
		ctx.ownerComponent.unload();
		expect(ctx.waterfallLayout.hasClass('is-node-sorting')).toBe(false);
		expect(ctx.fakeDoc.removeEventListener).toHaveBeenCalled();
		expect(ctx.fakeWin.removeEventListener).toHaveBeenCalled();
	});
});
