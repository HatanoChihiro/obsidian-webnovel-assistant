import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MultiTermMatcher } from '../../src/utils/MultiTermMatcher';
import { RelationGraphManager } from '../../src/services/RelationGraphManager';
import { LoreSyncService } from '../../src/services/LoreSyncService';
import { CacheManager } from '../../src/services/CacheManager';
import { renderWaterfallSpanGutter } from '../../src/ui/components/timeline/TimelineWaterfallSpans';
import { WritingStatusView } from '../../src/ui/StatusView';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';
import type { TFile, Vault } from 'obsidian';

describe('Batch 3b perf & safety regressions', () => {
	describe('MultiTermMatcher', () => {
		it('matches leftmost-longest non-overlapping terms accurately', () => {
			const matcher = new MultiTermMatcher<string>();
			matcher.insert('李逍遥', '李逍遥');
			matcher.insert('李逍', '李逍');
			matcher.insert('逍遥', '逍遥');
			matcher.insert('林月如', '林月如');
			matcher.build();

			const counts = matcher.countLeftmostLongest('李逍遥和李逍还有逍遥，以及李逍遥的林月如');
			expect(counts.get('李逍遥')).toBe(2);
			expect(counts.get('李逍')).toBe(1);
			expect(counts.get('逍遥')).toBe(1);
			expect(counts.get('林月如')).toBe(1);
		});

		it('resolves overlapping shifted matches with leftmost-longest priority', () => {
			const matcher = new MultiTermMatcher<string>();
			matcher.insert('ABA', 'ABA');
			matcher.insert('BAB', 'BAB');
			matcher.build();

			const counts = matcher.countLeftmostLongest('ABAB');
			expect(counts.get('ABA')).toBe(1);
			expect(counts.get('BAB')).toBeUndefined();
		});

		it('prefers longer term at the same start offset and handles scanUnique with multiple values', () => {
			const matcher = new MultiTermMatcher<string>();
			matcher.insert('阿离', 'id-ali');
			matcher.insert('离', 'id-li');
			matcher.insert('小离', 'id-ali');
			matcher.insert('赵灵儿', 'id-zhao');
			matcher.build();

			const found = matcher.scanUnique('阿离与小离见到了赵灵儿');
			expect(found).toContain('id-ali');
			expect(found).toContain('id-li');
			expect(found).toContain('id-zhao');
			expect(found.size).toBe(3);

			// Leftmost-longest non-overlapping prefers '阿离' and '小离' over '离'
			const llCounts = matcher.countLeftmostLongest('阿离与小离见到了赵灵儿');
			expect(llCounts.get('id-ali')).toBe(2);
			expect(llCounts.get('id-li')).toBeUndefined();
			expect(llCounts.get('id-zhao')).toBe(1);

			const foundWithExclude = matcher.scanUnique('阿离与小离见到了赵灵儿', 'id-ali');
			expect(foundWithExclude.has('id-ali')).toBe(false);
			expect(foundWithExclude.has('id-zhao')).toBe(true);
		});

		it('handles empty matcher and UTF-16 surrogate pairs safely', () => {
			const empty = new MultiTermMatcher<string>();
			empty.build();
			expect(empty.countLeftmostLongest('hello').size).toBe(0);
			expect(empty.scanUnique('hello').size).toBe(0);

			const emojiMatcher = new MultiTermMatcher<string>();
			emojiMatcher.insert('🔥剑仙', 'fire-sword');
			emojiMatcher.build();
			expect(emojiMatcher.countLeftmostLongest('他是🔥剑仙，真正的🔥剑仙').get('fire-sword')).toBe(2);
		});
	});

	describe('RelationGraphManager.scanMentions', () => {
		it('scans canonical and alias mentions, skips relation block and self-mentions', () => {
			const app = {} as never;
			const plugin = {} as WebNovelAssistantPlugin;
			const manager = new RelationGraphManager(app, plugin);

			const lines = [
				'## 林默',
				'他曾与阿青并肩作战，也记得林默自己的誓言。',
				'### 关系',
				'- 师兄：陈玄',
				'### 备注',
				'后来又听说陆离归来。',
			];

			const matcher = new MultiTermMatcher<string>();
			matcher.insert('林默', '林默');
			matcher.insert('阿青', '苏青');
			matcher.insert('陈玄', '陈玄');
			matcher.insert('陆离', '陆离');
			matcher.build();

			const scanMentions = (manager as unknown as {
				scanMentions: (
					sourceName: string,
					lines: string[],
					sectionStart: number,
					sectionEnd: number,
					relationSection: { startLine: number; endLine: number } | null,
					target: unknown
				) => Array<{ source: string; target: string; type: string }>;
			}).scanMentions.bind(manager);

			const edges = scanMentions('林默', lines, 1, lines.length, { startLine: 2, endLine: 4 }, matcher);
			const targets = edges.map(e => e.target).sort();
			expect(targets).toEqual(['苏青', '陆离']);

			// Backward compatibility with Set<string>
			const setEdges = scanMentions('林默', lines, 1, lines.length, { startLine: 2, endLine: 4 }, new Set(['林默', '陆离', '陈玄']));
			expect(setEdges.map(e => e.target)).toEqual(['陆离']);
		});
	});

	describe('LoreSyncService', () => {
		it('writes descending "名称×次数" frontmatter using MultiTermMatcher and aggregates aliases', async () => {
			const mockFile = { path: '书/第001章.md', extension: 'md', parent: { path: '书' } } as TFile;
			let updatedLore: string[] | null = null;
			const entries: Record<string, { heading: string }> = {
				'李逍遥': { heading: '李逍遥' },
				'逍遥': { heading: '李逍遥' },
				'林月如': { heading: '林月如' },
			};

			const plugin = {
				app: {
					vault: {
						cachedRead: vi.fn().mockResolvedValue('---\ntitle: 测试\n---\n李逍遥遇见李逍遥，逍遥和林月如笑了。'),
					},
					metadataCache: {
						getFileCache: vi.fn().mockReturnValue({ frontmatter: {} }),
					},
					fileManager: {
						processFrontMatter: vi.fn().mockImplementation(async (_f: TFile, fn: (fm: Record<string, unknown>) => void) => {
							const fm: Record<string, unknown> = {};
							fn(fm);
							updatedLore = fm.lore as string[];
						}),
					},
				},
				characterManager: {
					cacheVersion: 1,
					getBookPathForFile: vi.fn().mockReturnValue('书'),
					getCharactersForBook: vi.fn().mockReturnValue(['李逍遥', '逍遥', '林月如']),
					getCharacterFile: vi.fn((_book: string, name: string) => entries[name] ?? null),
				},
			} as unknown as WebNovelAssistantPlugin;

			const service = new LoreSyncService(plugin);
			await (service as unknown as { _performSync: (f: TFile) => Promise<void> })._performSync(mockFile);

			expect(updatedLore).toEqual(['李逍遥×3', '林月如×1']);
		});
	});

	describe('CacheManager.invalidateFolderEntries', () => {
		it('removes target folder and nested subfolder entries while keeping siblings', () => {
			const plugin = {
				manifest: { dir: '.obsidian/plugins/test' },
				register: vi.fn(),
				app: { vault: { adapter: { write: vi.fn().mockResolvedValue(undefined) } } },
			} as unknown as WebNovelAssistantPlugin;

			const manager = new CacheManager(plugin);
			const internal = manager as unknown as {
				cache: Map<string, { path: string; wordCount: number; lastModified: number; isFolder?: boolean }>;
				invalidateFolderEntries: (folderPath: string) => number;
			};

			internal.cache.set('书A', { path: '书A', wordCount: 1000, lastModified: 1, isFolder: true });
			internal.cache.set('书A/第一卷', { path: '书A/第一卷', wordCount: 500, lastModified: 1, isFolder: true });
			internal.cache.set('书A/第一卷/ch1.md', { path: '书A/第一卷/ch1.md', wordCount: 500, lastModified: 1, isFolder: false });
			internal.cache.set('书B', { path: '书B', wordCount: 200, lastModified: 1, isFolder: true });

			const removed = internal.invalidateFolderEntries('书A');
			expect(removed).toBe(2);
			expect(internal.cache.has('书A')).toBe(false);
			expect(internal.cache.has('书A/第一卷')).toBe(false);
			expect(internal.cache.has('书A/第一卷/ch1.md')).toBe(true);
			expect(internal.cache.has('书B')).toBe(true);

			// Verify no error if called with non-matching folder
			expect(internal.invalidateFolderEntries('书C')).toBe(0);
			void ({} as Vault);
		});
	});

	describe('TimelineWaterfallSpans', () => {
		const observed: Element[] = [];
		let usedWinRO = false;

		beforeEach(() => {
			observed.length = 0;
			usedWinRO = false;
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('observes only mainCol and unique span endpoint nodes using owning window ResizeObserver', () => {
			class MockWinRO {
				constructor(_cb: ResizeObserverCallback) {
					usedWinRO = true;
				}
				observe(el: Element) {
					observed.push(el);
				}
				disconnect() {}
			}

			const fakeWin = {
				ResizeObserver: MockWinRO,
				requestAnimationFrame: (cb: FrameRequestCallback) => {
					cb(0);
					return 1;
				},
				cancelAnimationFrame: vi.fn(),
			};

			const createNodeEl = (top: number) => {
				const dot = {
					getBoundingClientRect: () => ({ top: top + 6, height: 10 }),
				};
				const el = {
					offsetTop: top,
					offsetHeight: 40,
					querySelector: () => dot,
					addClass: vi.fn(),
					removeClass: vi.fn(),
					setCssStyles: vi.fn(),
				} as unknown as HTMLElement;
				return el;
			};

			const node1 = createNodeEl(0);
			const node2 = createNodeEl(50);
			const node3 = createNodeEl(100);
			const node4 = createNodeEl(150);

			const nodeMap = new Map<number, HTMLElement>([
				[1, node1],
				[2, node2],
				[3, node3],
				[4, node4],
			]);

			const makeChild = () => ({
				createDiv: () => makeChild(),
				createSpan: () => makeChild(),
				setAttribute: vi.fn(),
				setCssStyles: vi.fn(),
				setCssProps: vi.fn(),
				addClass: vi.fn(),
				removeClass: vi.fn(),
				addEventListener: vi.fn(),
				appendChild: vi.fn(),
			}) as unknown as HTMLElement;

			const gutterLayer = makeChild();
			const mainCol = {
				isConnected: true,
				clientTop: 0,
				scrollTop: 0,
				ownerDocument: { defaultView: fakeWin },
				getBoundingClientRect: () => ({ top: 0, height: 500 }),
				createDiv: () => gutterLayer,
				createSpan: () => makeChild(),
				appendChild: vi.fn(),
				setCssStyles: vi.fn(),
				setCssProps: vi.fn(),
				addClass: vi.fn(),
				removeClass: vi.fn(),
			} as unknown as HTMLElement;

			const entries = [
				{ id: 'e1', title: '节点1', content: '', date: '1', time: '第1章', items: [] },
				{ id: 'e2', title: '节点2', content: '', date: '2', time: '第2章', items: [] },
				{ id: 'e3', title: '节点3', content: '', date: '3', time: '第3章', items: [] },
				{ id: 'e4', title: '节点4', content: '', date: '4', time: '第4章', items: [] },
			];

			const cleanup = renderWaterfallSpanGutter({
				mainCol,
				allEntries: entries as never,
				displayPositionByEntryIndex: new Map([[0, 1], [1, 2], [2, 3], [3, 4]]),
				nodeElByDisplayPos: nodeMap,
				spans: [
					{ id: 's1', title: '跨度1', startNode: '第1章', endNode: '第3章' },
					{ id: 's2', title: '跨度2', startNode: '第1章', endNode: '第4章' },
				] as never,
				spanningItems: [],
				getTypeColor: () => '',
			});

			expect(usedWinRO).toBe(true);
			expect(observed).toContain(mainCol);
			expect(observed).toContain(node1);
			expect(observed).toContain(node3);
			expect(observed).toContain(node4);
			// node2 is an intermediate non-endpoint node and should NOT be observed
			expect(observed).not.toContain(node2);
			expect(observed.length).toBe(4);
			cleanup();
		});
	});

	describe('WritingStatusView.updateWordStats', () => {
		it('computes week/month/year/total without per-day window.moment parsing', () => {
			const makeFakeMoment = (input?: string) => {
				const date = input ? new Date(`${input}T00:00:00Z`) : new Date('2026-06-10T12:00:00Z'); // Wednesday
				const pad = (n: number) => String(n).padStart(2, '0');
				const fmt = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
				const api = {
					format: (pattern: string) => {
						if (pattern === 'YYYY-MM-DD') return fmt(date);
						if (pattern === 'YYYY-MM') return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
						if (pattern === 'YYYY') return `${date.getUTCFullYear()}`;
						return fmt(date);
					},
					clone: () => makeFakeMoment(fmt(date)),
					startOf: (unit: string) => {
						if (unit === 'isoWeek') {
							const day = date.getUTCDay() || 7;
							date.setUTCDate(date.getUTCDate() - (day - 1));
						}
						return api;
					},
					endOf: (unit: string) => {
						if (unit === 'isoWeek') {
							const day = date.getUTCDay() || 7;
							date.setUTCDate(date.getUTCDate() + (7 - day));
						}
						return api;
					},
					isSame: () => false,
				};
				return api;
			};

			const momentSpy = vi.fn((input?: string) => makeFakeMoment(input));
			const prevMoment = (window as unknown as { moment?: unknown }).moment;
			(window as unknown as { moment?: unknown }).moment = momentSpy;

			try {
				const history: Record<string, { addedWords: number }> = {
					'2025-12-31': { addedWords: 100 }, // previous year
					'2026-01-15': { addedWords: 200 }, // same year
					'2026-06-01': { addedWords: 300 }, // same month
					'2026-06-08': { addedWords: 400 }, // same isoWeek (Mon)
					'2026-06-10': { addedWords: 500 }, // today (Wed)
					'2026-06-14': { addedWords: 600 }, // same isoWeek (Sun)
				};

				const fakeThis = {
					plugin: {
						historyManager: {
							getWordRevision: () => 1,
							getHistory: () => history,
						},
					},
					lastWordStatsRevision: null,
					lastWordStatsDate: '',
					weekWordEl: { innerText: '' },
					monthWordEl: { innerText: '' },
					yearWordEl: { innerText: '' },
					historyTotalWordEl: { innerText: '' },
				};

				(WritingStatusView.prototype as unknown as { updateWordStats: (force?: boolean) => void })
					.updateWordStats.call(fakeThis, true);

				expect(fakeThis.weekWordEl.innerText).toBe((1500).toLocaleString());
				expect(fakeThis.monthWordEl.innerText).toBe((1800).toLocaleString());
				expect(fakeThis.yearWordEl.innerText).toBe((2000).toLocaleString());
				expect(fakeThis.historyTotalWordEl.innerText).toBe((2100).toLocaleString());
				// Only called for "today" / "now", NOT once per history entry
				expect(momentSpy.mock.calls.length).toBeLessThanOrEqual(2);
			} finally {
				(window as unknown as { moment?: unknown }).moment = prevMoment;
			}
		});
	});
});
