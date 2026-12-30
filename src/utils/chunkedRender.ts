import type { Component } from 'obsidian';

export type CancelChunkedRender = () => void;

export interface ChunkedRenderOptions<T> {
	container: HTMLElement;
	items: readonly T[];
	renderItem: (item: T, index: number) => void;
	syncThreshold?: number;
	initialChunkSize?: number;
	maxItemsPerFrame?: number;
	frameBudgetMs?: number;
	ownerComponent?: Component;
	shouldContinue?: () => boolean;
	onBatchComplete?: (renderedCount: number, isDone: boolean) => void;
}

const DEFAULT_SYNC_THRESHOLD = 60;
const DEFAULT_INITIAL_CHUNK_SIZE = 36;
const DEFAULT_MAX_ITEMS_PER_FRAME = 40;
const DEFAULT_FRAME_BUDGET_MS = 8;

const activeCancels = new WeakMap<HTMLElement, CancelChunkedRender>();

const noop: CancelChunkedRender = () => {};

/**
 * Cancel any in-flight progressive render scheduled for the given container.
 */
export function cancelChunkedRender(container: HTMLElement | null | undefined): void {
	if (!container) return;
	const existing = activeCancels.get(container);
	if (existing) {
		activeCancels.delete(container);
		existing();
	}
}

/**
 * Render items synchronously when below threshold (or without rAF), otherwise
 * render the initial batch synchronously and schedule remaining batches via
 * the container window's requestAnimationFrame with automatic cancellation.
 */
export function runChunkedRender<T>(options: ChunkedRenderOptions<T>): CancelChunkedRender {
	const {
		container,
		items,
		renderItem,
		syncThreshold = DEFAULT_SYNC_THRESHOLD,
		initialChunkSize = DEFAULT_INITIAL_CHUNK_SIZE,
		maxItemsPerFrame = DEFAULT_MAX_ITEMS_PER_FRAME,
		frameBudgetMs = DEFAULT_FRAME_BUDGET_MS,
		ownerComponent,
		shouldContinue,
		onBatchComplete
	} = options;

	cancelChunkedRender(container);

	const total = items.length;
	if (total === 0) {
		onBatchComplete?.(0, true);
		return noop;
	}

	const win = container.ownerDocument?.defaultView;
	const hasRaf = typeof win?.requestAnimationFrame === 'function'
		&& typeof win?.cancelAnimationFrame === 'function';

	if (total <= syncThreshold || !hasRaf || !win) {
		for (let i = 0; i < total; i++) {
			renderItem(items[i], i);
		}
		onBatchComplete?.(total, true);
		return noop;
	}

	const firstBatchEnd = Math.min(total, Math.max(1, initialChunkSize));
	let cursor = 0;
	while (cursor < firstBatchEnd) {
		renderItem(items[cursor], cursor);
		cursor++;
	}
	const doneAfterInitial = cursor >= total;
	onBatchComplete?.(cursor, doneAfterInitial);
	if (doneAfterInitial) {
		return noop;
	}

	let cancelled = false;
	let rafId: number | null = null;
	let seenConnected = (container as { isConnected?: boolean }).isConnected === true;

	const cancel: CancelChunkedRender = () => {
		if (cancelled) return;
		cancelled = true;
		if (rafId !== null) {
			win.cancelAnimationFrame(rafId);
			rafId = null;
		}
		if (activeCancels.get(container) === cancel) {
			activeCancels.delete(container);
		}
	};

	const now = (): number => {
		if (typeof win.performance?.now === 'function') {
			return win.performance.now();
		}
		return Date.now();
	};

	const step = (): void => {
		rafId = null;
		if (cancelled) return;

		const isConn = (container as { isConnected?: boolean }).isConnected;
		if (isConn === true) {
			seenConnected = true;
		} else if (seenConnected && isConn === false) {
			cancel();
			return;
		}

		if (shouldContinue && !shouldContinue()) {
			cancel();
			return;
		}

		const frameStart = now();
		let renderedInFrame = 0;
		while (cursor < total) {
			renderItem(items[cursor], cursor);
			cursor++;
			renderedInFrame++;
			if (renderedInFrame >= maxItemsPerFrame) break;
			if (now() - frameStart >= frameBudgetMs) break;
		}

		const isDone = cursor >= total;
		onBatchComplete?.(cursor, isDone);

		if (isDone) {
			cancelled = true;
			if (activeCancels.get(container) === cancel) {
				activeCancels.delete(container);
			}
			return;
		}

		if (!cancelled) {
			rafId = win.requestAnimationFrame(step);
		}
	};

	activeCancels.set(container, cancel);
	ownerComponent?.register?.(cancel);
	rafId = win.requestAnimationFrame(step);

	return cancel;
}
