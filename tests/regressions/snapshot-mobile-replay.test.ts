import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChapterDiffEngine } from '../../src/services/ChapterDiffEngine';
import {
	ChapterSnapshotReplayController,
	getReplayTextChanges,
	type TimerWindow
} from '../../src/services/ChapterSnapshotReplayController';
import type { NativeSnapshotService } from '../../src/services/NativeSnapshotService';

interface ScheduledTimer {
	id: number;
	dueAt: number;
	fn: () => Promise<void> | void;
}

function createFakeTimers() {
	let nowMs = 0;
	let nextId = 1;
	const timers = new Map<number, ScheduledTimer>();

	const timerWin: TimerWindow & {
		advanceBy: (ms: number) => Promise<void>;
	} = {
		now: () => nowMs,
		setTimeout(fn, ms) {
			const id = nextId++;
			timers.set(id, { id, dueAt: nowMs + Math.max(0, ms), fn });
			return id;
		},
		clearTimeout(id) {
			timers.delete(id);
		},
		async advanceBy(ms: number) {
			const target = nowMs + ms;
			while (true) {
				let earliest: ScheduledTimer | null = null;
				for (const timer of timers.values()) {
					if (timer.dueAt <= target && (!earliest || timer.dueAt < earliest.dueAt)) {
						earliest = timer;
					}
				}
				if (!earliest) break;
				timers.delete(earliest.id);
				nowMs = earliest.dueAt;
				await earliest.fn();
				await Promise.resolve();
			}
			nowMs = target;
		}
	};

	return timerWin;
}

describe('Mobile snapshot z-index and fast replay optimizations', () => {
	beforeEach(() => {
		if (typeof window === 'undefined') {
			vi.stubGlobal('window', {
				setTimeout: (cb: () => void, ms?: number) => setTimeout(cb, ms),
				clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
			});
		}
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('raises phone snapshot panel z-index to --layer-modal so mobile navbars cannot overlap it', () => {
		const cssPath = resolve(process.cwd(), 'src/styles/responsive/phone-snapshot.css');
		const css = readFileSync(cssPath, 'utf8');
		const panelRule = css.match(/body\.is-phone\s+\.wn-snapshot-panel\s*\{[\s\S]*?\}/);
		expect(panelRule).not.toBeNull();
		expect(panelRule![0]).toMatch(/z-index:\s*var\(--layer-modal,\s*50\)/);
	});

	it('short-circuits identical body in fastReplay and coalesces unchanged paragraphs to minimal replay chunks', async () => {
		const unchangedBody = Array.from({ length: 120 }, (_, i) => `第${i + 1}段测试正文内容。`).join('\n\n');
		const leftYamlOnly = `---\nwordCount: 100\n---\n${unchangedBody}`;
		const rightYamlOnly = `---\nwordCount: 200\n---\n${unchangedBody}`;

		const sameBodyResult = await ChapterDiffEngine.computeDiff(leftYamlOnly, rightYamlOnly, {
			skipYamlDiff: true,
			fastReplay: true
		});
		expect(sameBodyResult.hasDifferences).toBe(false);
		expect(sameBodyResult.yamlDiff).toBeUndefined();
		expect(getReplayTextChanges(sameBodyResult)).toEqual([{ value: unchangedBody }]);

		// Single paragraph modified in the middle of a 120-paragraph chapter
		const editedLines = Array.from({ length: 120 }, (_, i) =>
			i === 60 ? `第61段修改后的测试正文内容。` : `第${i + 1}段测试正文内容。`
		);
		const editedBody = editedLines.join('\n\n');
		const editResult = await ChapterDiffEngine.computeDiff(unchangedBody, editedBody, {
			skipYamlDiff: true,
			fastReplay: true
		});
		expect(editResult.hasDifferences).toBe(true);
		const changes = getReplayTextChanges(editResult);
		// Unchanged prefix & suffix paragraphs coalesce into very few chunks instead of 120+ nodes
		expect(changes.length).toBeLessThanOrEqual(8);
		expect(changes.filter(c => !c.removed).map(c => c.value).join('')).toBe(editedBody);
		expect(changes.some(c => c.added && c.value.includes('修改后的'))).toBe(true);
	});

	it('precomputes upcoming replay diffs in the background and reuses them without recomputing', async () => {
		const fakeTimers = createFakeTimers();
		const computeSpy = vi.spyOn(ChapterDiffEngine, 'computeDiff');
		const nativeSvc = {
			checkStatus: vi.fn(() => ({ status: 'available' as const, deviceId: 'dev-1', dbName: 'db-1' })),
			readSnapshotByKey: vi.fn(async (key: number) => `段落一\n\n第${key}版正文`)
		} as unknown as NativeSnapshotService;

		const frames: Array<{ index: number; mode: string; hasDiff: boolean }> = [];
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
				frames.push({ index: frame.index, mode: frame.mode, hasDiff: Boolean(frame.diffResult?.hasDifferences) });
			},
			timerWindow: fakeTimers
		});

		await controller.startReplay();
		controller.setSpeed(10);
		await controller.play();
		// Flush microtasks so prefetched texts & background precomputed diffs complete before first tick
		for (let i = 0; i < 12; i++) await Promise.resolve();

		const precomputedCalls = computeSpy.mock.calls.length;
		expect(precomputedCalls).toBeGreaterThanOrEqual(1);

		await fakeTimers.advanceBy(250);
		await fakeTimers.advanceBy(250);
		await fakeTimers.advanceBy(250);

		// 3 transitions total -> never recomputed more than once per pair
		expect(computeSpy.mock.calls.length).toBe(3);
		expect(frames.filter(f => f.mode === 'transition').every(f => f.hasDiff)).toBe(true);

		controller.destroy();
	});

	it('reuses already-prefetched frames across pause and resume without duplicate fetches', async () => {
		const fakeTimers = createFakeTimers();
		const readCounts = new Map<number, number>();
		const nativeSvc = {
			checkStatus: vi.fn(() => ({ status: 'available' as const, deviceId: 'dev-1', dbName: 'db-1' })),
			readSnapshotByKey: vi.fn(async (key: number) => {
				readCounts.set(key, (readCounts.get(key) ?? 0) + 1);
				return `虚构正文 ${key}`;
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
			onFrame: vi.fn(),
			timerWindow: fakeTimers
		});

		await controller.startReplay();
		controller.setSpeed(10);
		await controller.play();
		for (let i = 0; i < 8; i++) await Promise.resolve();
		expect(readCounts.get(2)).toBe(1);
		expect(readCounts.get(3)).toBe(1);

		// Pause and immediately resume: already-prefetched keys 2 & 3 should be reused without re-fetching
		controller.pause();
		await controller.play();
		await fakeTimers.advanceBy(250);
		await fakeTimers.advanceBy(250);

		expect(controller.currentIndex).toBe(2);
		expect(readCounts.get(2)).toBe(1);
		expect(readCounts.get(3)).toBe(1);

		controller.destroy();
	});

	it('skips heavy bigram DP on large multi-paragraph rewrites in fastReplay while preserving exact body text', async () => {
		const leftBody = Array.from({ length: 12 }, (_, i) => `旧段落 ${i + 1}：内容甲`).join('\n\n');
		const rightBody = Array.from({ length: 12 }, (_, i) => `新段落 ${i + 1}：完全重写内容乙`).join('\n\n');

		const result = await ChapterDiffEngine.computeDiff(leftBody, rightBody, {
			skipYamlDiff: true,
			fastReplay: true
		});
		expect(result.hasDifferences).toBe(true);
		expect(result.rows.every(r => r.type === 'deleted' || r.type === 'added')).toBe(true);
		const changes = getReplayTextChanges(result);
		expect(changes.filter(c => !c.removed).map(c => c.value).join('')).toBe(rightBody);
	});

	it('defines full-viewport phone modal host classes in phone-snapshot.css', () => {
		const cssPath = resolve(process.cwd(), 'src/styles/responsive/phone-snapshot.css');
		const css = readFileSync(cssPath, 'utf8');
		expect(css).toContain('.modal-container.wn-snapshot-phone-modal-container');
		expect(css).toContain('.wn-snapshot-phone-modal-shell');
		expect(css).toContain('body.is-phone .wn-snapshot-panel.is-modal-hosted');
	});
});
