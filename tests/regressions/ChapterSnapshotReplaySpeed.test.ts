import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { App } from 'obsidian';
import { TFile } from 'obsidian';
import {
	ChapterSnapshotReplayController,
	REPLAY_SPEEDS,
	isReplaySpeed,
	type ReplayState
} from '../../src/services/ChapterSnapshotReplayController';
import type { NativeSnapshotService } from '../../src/services/NativeSnapshotService';
import { SingleSelectDropdown } from '../../src/ui/components/SingleSelectDropdown';
import { ChapterSnapshotPanel } from '../../src/ui/ChapterSnapshotPanel';
import { MockElement } from '../mocks/MockElement';

vi.mock('obsidian', async (importOriginal) => {
	const actual = await importOriginal<typeof import('obsidian')>();
	class MockTFile {
		extension = 'md';
		basename: string;
		parent: unknown = null;
		constructor(public name: string, public path: string) {
			this.basename = name.replace(/\.md$/, '');
		}
	}
	return {
		...actual,
		TFile: MockTFile,
		setIcon: vi.fn(),
		MarkdownView: class {}
	};
});

vi.mock('../../src/i18n', () => ({
	t: (key: string) => key
}));

function createFakeTimers() {
	let nextId = 1;
	let now = 0;
	const timers = new Map<number, { fireAt: number; fn: () => Promise<void> | void }>();

	return {
		now: () => now,
		setTimeout(fn: () => Promise<void> | void, ms: number): number {
			const id = nextId++;
			timers.set(id, { fireAt: now + ms, fn });
			return id;
		},
		clearTimeout(id: number): void {
			timers.delete(id);
		},
		setNow(nextNow: number): void {
			now = nextNow;
		},
		async advanceBy(ms: number): Promise<void> {
			const target = now + ms;
			while (true) {
				let earliestId: number | null = null;
				let earliestFire = Infinity;
				for (const [id, entry] of timers.entries()) {
					if (entry.fireAt <= target && entry.fireAt < earliestFire) {
						earliestFire = entry.fireAt;
						earliestId = id;
					}
				}
				if (earliestId === null) break;
				const entry = timers.get(earliestId)!;
				timers.delete(earliestId);
				now = entry.fireAt;
				await entry.fn();
				await Promise.resolve();
			}
			if (now < target) now = target;
		}
	};
}

function createDomHost() {
	const body = new MockElement('body');
	const docListeners = new Map<string, Array<(e?: unknown) => void>>();
	const winListeners = new Map<string, Array<(e?: unknown) => void>>();
	const doc = {
		body,
		defaultView: {
			innerWidth: 1200,
			innerHeight: 800,
			setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
			clearTimeout: (id: number) => globalThis.clearTimeout(id),
			addEventListener: (ev: string, fn: (e?: unknown) => void) => {
				const arr = winListeners.get(ev) ?? [];
				arr.push(fn);
				winListeners.set(ev, arr);
			},
			removeEventListener: (ev: string, fn: (e?: unknown) => void) => {
				const arr = winListeners.get(ev);
				if (arr) {
					const idx = arr.indexOf(fn);
					if (idx !== -1) arr.splice(idx, 1);
				}
			},
			matchMedia: vi.fn(() => ({
				matches: false,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn()
			}))
		},
		createElement: () => new MockElement(),
		createTextNode: (text: string) => Object.assign(new MockElement(), { textContent: text }),
		addEventListener: (ev: string, fn: (e?: unknown) => void) => {
			const arr = docListeners.get(ev) ?? [];
			arr.push(fn);
			docListeners.set(ev, arr);
		},
		removeEventListener: (ev: string, fn: (e?: unknown) => void) => {
			const arr = docListeners.get(ev);
			if (arr) {
				const idx = arr.indexOf(fn);
				if (idx !== -1) arr.splice(idx, 1);
			}
		}
	};

	const origCreateElement = doc.createElement.bind(doc);
	const wireOwnerDoc = (el: MockElement) => {
		Object.defineProperty(el, 'ownerDocument', {
			value: doc,
			configurable: true
		});
		const origCreateDiv = el.createDiv.bind(el);
		el.createDiv = (opts?: string | { cls?: string; text?: string }) => {
			const child = origCreateDiv(opts);
			wireOwnerDoc(child);
			return child;
		};
		const origCreateSpan = el.createSpan.bind(el);
		el.createSpan = (opts?: string | { cls?: string; text?: string }) => {
			const child = origCreateSpan(opts);
			wireOwnerDoc(child);
			return child;
		};
		const origCreateEl = el.createEl.bind(el);
		el.createEl = (tag: string, opts?: { cls?: string; text?: string; type?: string; value?: string; attr?: Record<string, string> }) => {
			const child = origCreateEl(tag, opts);
			if (opts?.attr) {
				for (const [k, v] of Object.entries(opts.attr)) {
					child.setAttribute(k, v);
				}
			}
			wireOwnerDoc(child);
			return child;
		};
		return el;
	};
	doc.createElement = () => wireOwnerDoc(origCreateElement());
	wireOwnerDoc(body);

	return { doc: doc as unknown as Document, body };
}

describe('Chapter snapshot replay speed dropdown (1x / 3x / 5x / 10x)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('exports REPLAY_SPEEDS = [1, 3, 5, 10] and validates with isReplaySpeed', () => {
		expect(REPLAY_SPEEDS).toEqual([1, 3, 5, 10]);
		expect(isReplaySpeed(1)).toBe(true);
		expect(isReplaySpeed(3)).toBe(true);
		expect(isReplaySpeed(5)).toBe(true);
		expect(isReplaySpeed(10)).toBe(true);
		expect(isReplaySpeed(2)).toBe(false);
		expect(isReplaySpeed(0)).toBe(false);
		expect(isReplaySpeed(NaN)).toBe(false);
	});

	it('schedules 10x playback with 250ms frame cadence and reschedules immediately when switching speed', async () => {
		const fakeTimers = createFakeTimers();
		const frameModes: string[] = [];
		const nativeSvc = {
			checkStatus: vi.fn(() => ({ status: 'available' as const, deviceId: 'dev-1', dbName: 'db-1' })),
			readSnapshotByKey: vi.fn(async (key: number) => `虚构内容 ${key}`)
		} as unknown as NativeSnapshotService;

		const controller = new ChapterSnapshotReplayController({
			nativeSnapshotService: nativeSvc,
			snapshots: [
				{ key: 1, path: 'Book/Ch1.md', ts: 1000 },
				{ key: 2, path: 'Book/Ch1.md', ts: 2000 },
				{ key: 3, path: 'Book/Ch1.md', ts: 3000 }
			],
			getScopeList: () => ({ deviceId: 'dev-1', dbName: 'db-1' }),
			onFrame: (frame) => {
				frameModes.push(`${frame.index}:${frame.mode}`);
			},
			timerWindow: fakeTimers
		});

		await controller.startReplay();
		await controller.play();
		expect(controller.currentIndex).toBe(0);

		// Switching to 10x while playing reschedules timer to 250ms
		controller.setSpeed(10);
		expect(controller.speed).toBe(10);
		await fakeTimers.advanceBy(249);
		expect(controller.currentIndex).toBe(0);
		await fakeTimers.advanceBy(1);
		expect(controller.currentIndex).toBe(1);
		expect(frameModes).toEqual(['0:first', '1:transition']);

		// Non-final frame at 10x skips intermediate settled redraw and jumps straight to frame 2 at +250ms
		await fakeTimers.advanceBy(249);
		expect(controller.currentIndex).toBe(1);
		await fakeTimers.advanceBy(1);
		expect(controller.currentIndex).toBe(2);
		expect(frameModes).toEqual(['0:first', '1:transition', '2:transition']);

		// Final frame settles cleanly after 200ms and auto-stops
		await fakeTimers.advanceBy(199);
		expect(controller.isPlaying).toBe(true);
		await fakeTimers.advanceBy(1);
		expect(controller.isPlaying).toBe(false);
		expect(frameModes).toEqual(['0:first', '1:transition', '2:transition', '2:settled']);

		controller.destroy();
	});

	it('prefetches upcoming frames with bounded sliding window and concurrency <= 3 without duplicating reads', async () => {
		const fakeTimers = createFakeTimers();
		let activeReads = 0;
		let peakConcurrency = 0;
		const readCounts = new Map<number, number>();
		const deferreds = new Map<number, Array<() => void>>();

		const waitForKey = (key: number) => new Promise<void>((resolve) => {
			const list = deferreds.get(key) ?? [];
			list.push(resolve);
			deferreds.set(key, list);
		});
		const flushKey = (key: number) => {
			const list = deferreds.get(key) ?? [];
			deferreds.delete(key);
			for (const resolve of list) resolve();
		};
		const flushMicrotasks = async () => {
			for (let i = 0; i < 6; i++) await Promise.resolve();
		};

		const nativeSvc = {
			checkStatus: vi.fn(() => ({ status: 'available' as const, deviceId: 'dev-1', dbName: 'db-1' })),
			readSnapshotByKey: vi.fn(async (key: number) => {
				readCounts.set(key, (readCounts.get(key) ?? 0) + 1);
				if (key === 1) return '虚构内容 1';
				activeReads++;
				peakConcurrency = Math.max(peakConcurrency, activeReads);
				await waitForKey(key);
				activeReads--;
				return `虚构内容 ${key}`;
			})
		} as unknown as NativeSnapshotService;

		const snapshots = Array.from({ length: 8 }, (_, idx) => ({
			key: idx + 1,
			path: 'Book/Ch1.md',
			ts: (idx + 1) * 1000
		}));
		const controller = new ChapterSnapshotReplayController({
			nativeSnapshotService: nativeSvc,
			snapshots,
			getScopeList: () => ({ deviceId: 'dev-1', dbName: 'db-1' }),
			onFrame: vi.fn(),
			timerWindow: fakeTimers
		});

		await controller.startReplay();
		expect(readCounts.get(1)).toBe(1);
		expect(readCounts.size).toBe(1);

		await controller.play();
		await flushMicrotasks();

		// Window starts at index 0 -> keys 2..6 eligible, concurrency capped at 3 (keys 2, 3, 4)
		expect(peakConcurrency).toBe(3);
		expect(activeReads).toBe(3);
		expect(readCounts.has(2)).toBe(true);
		expect(readCounts.has(3)).toBe(true);
		expect(readCounts.has(4)).toBe(true);
		expect(readCounts.has(5)).toBe(false);
		expect(readCounts.has(7)).toBe(false);

		// Complete keys 2..6 one by one; prefetch stays within +5 ahead window (never pulls key 7 or 8)
		flushKey(2);
		await flushMicrotasks();
		expect(readCounts.has(5)).toBe(true);
		expect(readCounts.has(7)).toBe(false);

		flushKey(3);
		await flushMicrotasks();
		expect(readCounts.has(6)).toBe(true);
		expect(readCounts.has(7)).toBe(false);

		flushKey(4);
		flushKey(5);
		flushKey(6);
		await flushMicrotasks();
		expect(readCounts.has(7)).toBe(false);
		expect(controller.getCacheSize()).toBeLessThanOrEqual(2);

		// Advancing at 5x (normal window) to prefetched frame 1 (key 2) reuses prefetch without issuing a second read
		controller.setSpeed(5);
		await fakeTimers.advanceBy(500);
		expect(controller.currentIndex).toBe(1);
		expect(readCounts.get(2)).toBe(1);
		expect(controller.getCacheSize()).toBeLessThanOrEqual(2);

		// Window shifted to index 1 -> key 7 becomes eligible
		await flushMicrotasks();
		expect(readCounts.has(7)).toBe(true);
		expect(readCounts.has(8)).toBe(false);

		// Pause cancels further prefetching
		controller.pause();
		flushKey(7);
		await flushMicrotasks();
		expect(readCounts.has(8)).toBe(false);

		controller.destroy();
	});

	it('ignores background prefetch errors until playback actually reaches the failing frame', async () => {
		const fakeTimers = createFakeTimers();
		let attemptsForKey3 = 0;
		const errors: string[] = [];
		const frameModes: string[] = [];
		const nativeSvc = {
			checkStatus: vi.fn(() => ({ status: 'available' as const, deviceId: 'dev-1', dbName: 'db-1' })),
			readSnapshotByKey: vi.fn(async (key: number) => {
				if (key === 3) {
					attemptsForKey3++;
					throw new Error('temporary network error');
				}
				return `虚构内容 ${key}`;
			})
		} as unknown as NativeSnapshotService;

		const controller = new ChapterSnapshotReplayController({
			nativeSnapshotService: nativeSvc,
			snapshots: [
				{ key: 1, path: 'Book/Ch1.md', ts: 1000 },
				{ key: 2, path: 'Book/Ch1.md', ts: 2000 },
				{ key: 3, path: 'Book/Ch1.md', ts: 3000 }
			],
			getScopeList: () => ({ deviceId: 'dev-1', dbName: 'db-1' }),
			onFrame: (frame) => {
				frameModes.push(`${frame.index}:${frame.mode}`);
			},
			onError: (msg) => {
				errors.push(msg);
			},
			timerWindow: fakeTimers
		});

		await controller.startReplay();
		controller.setSpeed(10);
		await controller.play();
		await Promise.resolve();
		await Promise.resolve();

		// Key 3 prefetch failed in background, yet playback stays healthy
		expect(attemptsForKey3).toBe(1);
		expect(errors).toEqual([]);
		expect(controller.isPlaying).toBe(true);

		// Frame 1 (key 2) still plays cleanly
		await fakeTimers.advanceBy(250);
		expect(controller.currentIndex).toBe(1);
		expect(frameModes).toEqual(['0:first', '1:transition']);
		expect(errors).toEqual([]);

		// Reaching frame 2 (key 3) retries and surfaces error, pausing playback
		await fakeTimers.advanceBy(250);
		expect(controller.currentIndex).toBe(2);
		expect(attemptsForKey3).toBeGreaterThanOrEqual(2);
		expect(errors.length).toBe(1);
		expect(controller.isPlaying).toBe(false);

		controller.destroy();
	});

	it('excludes network read time from dwell timing and preserves 120ms floor at 10x', async () => {
		const fakeTimers = createFakeTimers();
		let readDelayMs = 0;
		let frameRenderDelayMs = 20;
		const nativeSvc = {
			checkStatus: vi.fn(() => ({ status: 'available' as const, deviceId: 'dev-1', dbName: 'db-1' })),
			readSnapshotByKey: vi.fn(async (key: number) => {
				if (key === 2 && readDelayMs > 0) {
					fakeTimers.setNow(fakeTimers.now() + readDelayMs);
				}
				return `虚构内容 ${key}`;
			})
		} as unknown as NativeSnapshotService;

		const controller = new ChapterSnapshotReplayController({
			nativeSnapshotService: nativeSvc,
			snapshots: [
				{ key: 1, path: 'Book/Ch1.md', ts: 1000 },
				{ key: 2, path: 'Book/Ch1.md', ts: 2000 },
				{ key: 3, path: 'Book/Ch1.md', ts: 3000 },
				{ key: 4, path: 'Book/Ch1.md', ts: 4000 }
			],
			getScopeList: () => ({ deviceId: 'dev-1', dbName: 'db-1' }),
			onFrame: (frame) => {
				if (frame.mode === 'transition' && frameRenderDelayMs > 0) {
					fakeTimers.setNow(fakeTimers.now() + frameRenderDelayMs);
				}
			},
			timerWindow: fakeTimers
		});

		await controller.startReplay();
		controller.setSpeed(10);
		// Frame 1 (key 2) simulates 600ms slow cloud read during playback + 20ms local render
		readDelayMs = 600;
		await controller.play();
		// Advance to t=250: key 2 finishes reading at t=850, renders in 20ms (t=870) -> must still dwell 230ms (next at t=1100)
		await fakeTimers.advanceBy(250);
		expect(controller.currentIndex).toBe(1);
		expect(fakeTimers.now()).toBe(870);

		frameRenderDelayMs = 100;
		await fakeTimers.advanceBy(229);
		expect(controller.currentIndex).toBe(1);
		await fakeTimers.advanceBy(1);
		expect(controller.currentIndex).toBe(2);
		// Frame 2 (local work 100ms, read 0ms) finishes at t=1200 -> next transition at +150ms (t=1350)
		expect(fakeTimers.now()).toBe(1200);

		frameRenderDelayMs = 300;
		await fakeTimers.advanceBy(149);
		expect(controller.currentIndex).toBe(2);
		await fakeTimers.advanceBy(1);
		expect(controller.currentIndex).toBe(3);
		// Frame 3 (local work 300ms > 250ms) finishes at t=1650 -> final frame settles after 200ms (t=1850)
		expect(fakeTimers.now()).toBe(1650);

		controller.destroy();

		// Verify 10x floor (120ms) when heavy local diff/render exceeds 250ms on a non-final frame
		const heavyTimers = createFakeTimers();
		const heavyController = new ChapterSnapshotReplayController({
			nativeSnapshotService: nativeSvc,
			snapshots: [
				{ key: 1, path: 'Book/Ch1.md', ts: 1000 },
				{ key: 2, path: 'Book/Ch1.md', ts: 2000 },
				{ key: 3, path: 'Book/Ch1.md', ts: 3000 }
			],
			getScopeList: () => ({ deviceId: 'dev-1', dbName: 'db-1' }),
			onFrame: (frame) => {
				if (frame.mode === 'transition') {
					heavyTimers.setNow(heavyTimers.now() + 300);
				}
			},
			timerWindow: heavyTimers
		});
		readDelayMs = 0;
		await heavyController.startReplay();
		heavyController.setSpeed(10);
		await heavyController.play();
		await heavyTimers.advanceBy(250);
		expect(heavyController.currentIndex).toBe(1);
		expect(heavyTimers.now()).toBe(550);
		await heavyTimers.advanceBy(119);
		expect(heavyController.currentIndex).toBe(1);
		await heavyTimers.advanceBy(1);
		expect(heavyController.currentIndex).toBe(2);
		heavyController.destroy();

		// Verify 1x post-settle remainder deducts only local work (100ms), never network read (400ms)
		const slowTimers = createFakeTimers();
		const slowSvc = {
			checkStatus: vi.fn(() => ({ status: 'available' as const, deviceId: 'dev-1', dbName: 'db-1' })),
			readSnapshotByKey: vi.fn(async (key: number) => {
				if (key === 2) {
					slowTimers.setNow(slowTimers.now() + 400);
				}
				return `虚构内容 ${key}`;
			})
		} as unknown as NativeSnapshotService;
		const slowController = new ChapterSnapshotReplayController({
			nativeSnapshotService: slowSvc,
			snapshots: [
				{ key: 1, path: 'Book/Ch1.md', ts: 1000 },
				{ key: 2, path: 'Book/Ch1.md', ts: 2000 },
				{ key: 3, path: 'Book/Ch1.md', ts: 3000 }
			],
			getScopeList: () => ({ deviceId: 'dev-1', dbName: 'db-1' }),
			onFrame: (frame) => {
				if (frame.mode === 'transition') {
					slowTimers.setNow(slowTimers.now() + 100);
				}
			},
			timerWindow: slowTimers
		});

		await slowController.startReplay();
		await slowController.play();
		// t=2500 transition: 400ms read (t=2900) + 100ms local work (t=3000); settle at +2000 (t=5000); remaining = 2500 - 2000 - 100 = 400 -> frame 2 at t=5400
		await slowTimers.advanceBy(2500);
		expect(slowController.currentIndex).toBe(1);
		expect(slowTimers.now()).toBe(3000);
		await slowTimers.advanceBy(2399);
		expect(slowController.currentIndex).toBe(1);
		await slowTimers.advanceBy(1);
		expect(slowController.currentIndex).toBe(2);

		slowController.destroy();
	});

	it('expands prefetch window to 10 ahead and concurrency to 6 when switching to 10x', async () => {
		const fakeTimers = createFakeTimers();
		let activeReads = 0;
		let peakConcurrency = 0;
		const readKeys = new Set<number>();
		const deferreds = new Map<number, Array<() => void>>();

		const waitForKey = (key: number) => new Promise<void>((resolve) => {
			const list = deferreds.get(key) ?? [];
			list.push(resolve);
			deferreds.set(key, list);
		});
		const flushKey = (key: number) => {
			const list = deferreds.get(key) ?? [];
			deferreds.delete(key);
			for (const resolve of list) resolve();
		};
		const flushMicrotasks = async () => {
			for (let i = 0; i < 8; i++) await Promise.resolve();
		};

		const nativeSvc = {
			checkStatus: vi.fn(() => ({ status: 'available' as const, deviceId: 'dev-1', dbName: 'db-1' })),
			readSnapshotByKey: vi.fn(async (key: number) => {
				readKeys.add(key);
				if (key === 1) return '虚构内容 1';
				activeReads++;
				peakConcurrency = Math.max(peakConcurrency, activeReads);
				await waitForKey(key);
				activeReads--;
				return `虚构内容 ${key}`;
			})
		} as unknown as NativeSnapshotService;

		const snapshots = Array.from({ length: 15 }, (_, idx) => ({
			key: idx + 1,
			path: 'Book/Ch1.md',
			ts: (idx + 1) * 1000
		}));
		const controller = new ChapterSnapshotReplayController({
			nativeSnapshotService: nativeSvc,
			snapshots,
			getScopeList: () => ({ deviceId: 'dev-1', dbName: 'db-1' }),
			onFrame: vi.fn(),
			timerWindow: fakeTimers
		});

		await controller.startReplay();
		await controller.play();
		await flushMicrotasks();

		// Starts at 1x -> concurrency 3 (keys 2, 3, 4)
		expect(activeReads).toBe(3);
		expect(peakConcurrency).toBe(3);

		// Switching to 10x while playing immediately expands concurrency to 6 (keys 2..7)
		controller.setSpeed(10);
		await flushMicrotasks();
		expect(activeReads).toBe(6);
		expect(peakConcurrency).toBe(6);
		expect(readKeys.has(7)).toBe(true);
		expect(readKeys.has(8)).toBe(false);

		// Completing keys 2..5 allows prefetch up to index 10 (key 11), never past +10 window (key 12)
		flushKey(2);
		flushKey(3);
		flushKey(4);
		flushKey(5);
		await flushMicrotasks();
		expect(readKeys.has(11)).toBe(true);
		expect(readKeys.has(12)).toBe(false);

		controller.pause();
		for (let k = 6; k <= 11; k++) flushKey(k);
		await flushMicrotasks();
		controller.destroy();
	});

	it('skips pending intermediate settle when switching from 1x to 10x mid-playback', async () => {
		const fakeTimers = createFakeTimers();
		const frameModes: string[] = [];
		const nativeSvc = {
			checkStatus: vi.fn(() => ({ status: 'available' as const, deviceId: 'dev-1', dbName: 'db-1' })),
			readSnapshotByKey: vi.fn(async (key: number) => `虚构内容 ${key}`)
		} as unknown as NativeSnapshotService;

		const controller = new ChapterSnapshotReplayController({
			nativeSnapshotService: nativeSvc,
			snapshots: [
				{ key: 1, path: 'Book/Ch1.md', ts: 1000 },
				{ key: 2, path: 'Book/Ch1.md', ts: 2000 },
				{ key: 3, path: 'Book/Ch1.md', ts: 3000 }
			],
			getScopeList: () => ({ deviceId: 'dev-1', dbName: 'db-1' }),
			onFrame: (frame) => {
				frameModes.push(`${frame.index}:${frame.mode}`);
			},
			timerWindow: fakeTimers
		});

		await controller.startReplay();
		await controller.play();
		await fakeTimers.advanceBy(2500);
		expect(controller.currentIndex).toBe(1);
		expect(frameModes).toEqual(['0:first', '1:transition']);

		// While waiting for 1x settle timer, switching to 10x cancels settle and advances in 250ms
		controller.setSpeed(10);
		await fakeTimers.advanceBy(249);
		expect(controller.currentIndex).toBe(1);
		expect(frameModes).toEqual(['0:first', '1:transition']);
		await fakeTimers.advanceBy(1);
		expect(controller.currentIndex).toBe(2);
		expect(frameModes).toEqual(['0:first', '1:transition', '2:transition']);

		controller.destroy();
	});

	it('SingleSelectDropdown.setDisabled disables button, closes open popover, and ignores clicks', () => {
		const { body } = createDomHost();
		const onChange = vi.fn();
		const dropdown = new SingleSelectDropdown({
			container: body as unknown as HTMLElement,
			ariaLabel: 'Speed',
			options: [
				{ value: '1', label: '1x' },
				{ value: '10', label: '10x' }
			],
			value: '1',
			onChange
		});

		dropdown.open();
		expect(dropdown.isDropdownOpen()).toBe(true);

		dropdown.setDisabled(true);
		expect(dropdown.buttonEl.disabled).toBe(true);
		expect(dropdown.isDropdownOpen()).toBe(false);

		dropdown.open();
		expect(dropdown.isDropdownOpen()).toBe(false);
		(dropdown.buttonEl as unknown as MockElement).dispatchEvent('click', { stopPropagation: vi.fn() });
		expect(dropdown.isDropdownOpen()).toBe(false);

		dropdown.setDisabled(false);
		expect(dropdown.buttonEl.disabled).toBe(false);
		dropdown.open();
		expect(dropdown.isDropdownOpen()).toBe(true);
		dropdown.close();
	});

	it('ChapterSnapshotPanel renders 1x/3x/5x/10x speed dropdown, updates controller speed, syncs state, and closes on exit/destroy', async () => {
		const { doc, body } = createDomHost();
		const nativeSvc = {
			getOrCreateDeviceId: vi.fn(() => 'dev-1'),
			listSnapshotsForPath: vi.fn(async () => [
				{ key: 1, path: 'Book/Ch1.md', ts: 1000 },
				{ key: 2, path: 'Book/Ch1.md', ts: 2000 }
			]),
			readSnapshotByKey: vi.fn(async (key: number) => `版本 ${key}`),
			checkStatus: vi.fn(() => ({ status: 'available' as const, dbName: 'db-1', deviceId: 'dev-1' }))
		} as unknown as NativeSnapshotService;

		const app = {
			workspace: { getLeavesOfType: vi.fn(() => []), on: vi.fn(() => ({})), offref: vi.fn() },
			vault: { on: vi.fn(() => ({})), offref: vi.fn(), read: vi.fn(async () => '版本 2') }
		} as unknown as App;

		const chapterFile = new (TFile as unknown as new (name: string, path: string) => TFile)('Ch1.md', 'Book/Ch1.md');

		const panel = new ChapterSnapshotPanel({
			app,
			nativeSnapshotService: nativeSvc,
			ownerDocument: doc,
			chapterFile,
			chapterPath: 'Book/Ch1.md',
			chapterTitle: 'Ch1',
			onClose: vi.fn()
		});
		await panel.readyPromise;

		const panelInternal = panel as unknown as {
			replaySpeedDropdown: SingleSelectDropdown;
			replayController: ChapterSnapshotReplayController | null;
			onReplayStateChange(state: ReplayState): void;
		};

		const dropdown = panelInternal.replaySpeedDropdown;
		expect(dropdown.getValue()).toBe('1');
		expect(dropdown.buttonEl.getAttribute('aria-label')).toBe('snapshot.replay-speed');
		expect(dropdown.buttonEl.getAttribute('aria-haspopup')).toBe('listbox');

		await panel.enterReplayMode();
		dropdown.open();
		expect(dropdown.isDropdownOpen()).toBe(true);

		const popover = body.querySelector('.wn-multiselect-popover');
		expect(popover).not.toBeNull();
		const optionBtns = popover!.querySelectorAll('.wn-multiselect-popover-item');
		expect(optionBtns.map((btn) => btn.getAttribute('data-option-value'))).toEqual(['1', '3', '5', '10']);

		optionBtns[3].dispatchEvent('click');
		expect(dropdown.isDropdownOpen()).toBe(false);
		expect(dropdown.getValue()).toBe('10');
		expect(panelInternal.replayController?.speed).toBe(10);

		panelInternal.onReplayStateChange({
			isPlaying: false,
			currentIndex: 0,
			total: 2,
			currentMeta: { key: 1, path: 'Book/Ch1.md', ts: 1000 },
			speed: 3,
			error: null
		});
		expect(dropdown.getValue()).toBe('3');

		dropdown.open();
		expect(dropdown.isDropdownOpen()).toBe(true);
		await panel.exitReplayMode({ restoreComparison: false });
		expect(dropdown.isDropdownOpen()).toBe(false);

		await panel.enterReplayMode();
		dropdown.open();
		expect(dropdown.isDropdownOpen()).toBe(true);
		panel.destroy();
		expect(dropdown.isDropdownOpen()).toBe(false);
	});
});
