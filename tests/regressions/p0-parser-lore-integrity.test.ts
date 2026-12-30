import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import { parseTimelineContent, findTimelineEntryHeadingOffset } from '../../src/services/timeline/TimelineParser';
import { ForeshadowingParser } from '../../src/utils/ForeshadowingParser';
import { CharacterManager } from '../../src/services/CharacterManager';

describe('P0 Markdown Parser & Lore Integrity Regressions', () => {
	describe('TimelineParser CRLF handling', () => {
		it('parses all timeline nodes separately on CRLF files with accurate source spans', () => {
			const crlfContent = [
				'## Day 1',
				'- Arrival at harbor',
				'---',
				'## Day 2',
				'- Meet the captain',
				'---',
				'## Day 3',
				'- Sail north',
			].join('\r\n');

			const entries = parseTimelineContent(crlfContent);
			expect(entries).toHaveLength(3);
			expect(entries.map((e) => e.time)).toEqual(['Day 1', 'Day 2', 'Day 3']);
			expect(entries[0].description).toBe('Arrival at harbor');
			expect(entries[1].description).toBe('Meet the captain');
			expect(entries[2].description).toBe('Sail north');

			// Verify heading offsets match the exact CRLF string indices
			expect(findTimelineEntryHeadingOffset(crlfContent, 0)).toBe(crlfContent.indexOf('## Day 1'));
			expect(findTimelineEntryHeadingOffset(crlfContent, 1)).toBe(crlfContent.indexOf('## Day 2'));
			expect(findTimelineEntryHeadingOffset(crlfContent, 2)).toBe(crlfContent.indexOf('## Day 3'));
		});
	});

	describe('ForeshadowingParser CRLF, anchoring & colon consistency', () => {
		it('stops findEntryByDescription at CRLF --- separator without swallowing the next entry', () => {
			const crlf = [
				'## Broken Lantern',
				'**状态**：待回收',
				'---',
				'## Silver Key',
				'**状态**：待回收',
			].join('\r\n');

			const found = ForeshadowingParser.findEntryByDescription(crlf, 'Broken Lantern');
			expect(found.found).toBe(true);
			expect(found.matchedText).toContain('Broken Lantern');
			expect(found.matchedText).not.toContain('Silver Key');
			expect(crlf.slice(found.endPos)).toBe('## Silver Key\r\n**状态**：待回收');
		});

		it('does not false-match prefix collisions in old **说明** format and accepts ASCII colon', () => {
			const content = [
				'## [[Chapter 1]]',
				'**说明**: 钥匙下落',
				'---',
				'## [[Chapter 2]]',
				'**说明**: 钥匙',
			].join('\n');

			const found = ForeshadowingParser.findEntryByDescription(content, '钥匙');
			expect(found.found).toBe(true);
			expect(found.matchedText).toContain('Chapter 2');
			expect(found.matchedText).not.toContain('Chapter 1');
		});

		it('parses recovery lines with ASCII colon consistently in parseEntriesWithSpans', () => {
			const content = [
				'## Ancient Seal',
				'**状态**: 已回收',
				'**回收于**: [[Chapter 5]] - Seal cracked',
			].join('\n');

			const spans = ForeshadowingParser.parseEntriesWithSpans(content);
			expect(spans).toHaveLength(1);
			expect(spans[0].entry.recoveryFile).toBe('Chapter 5');
			expect(spans[0].entry.recoveredAt).toBe('Seal cracked');
		});
	});

	describe('CharacterManager multi-entry parsing, rebuild generation & atomic move', () => {
		beforeEach(() => {
			vi.restoreAllMocks();
		});

		const createLoreFile = (path: string, name: string, basename: string) =>
			Object.assign(new TFile(), {
				path,
				name,
				basename,
				extension: 'md',
				parent: Object.assign(new TFolder(), { path: 'Novel/设定', name: '设定', children: [] }),
				stat: { mtime: 100, size: 500 },
			});

		it('keeps ### subheadings inside owning ## lore chunk when parsing fields', async () => {
			const file = createLoreFile('Novel/设定/角色.md', '角色.md', '角色');
			const content = [
				'## Alice',
				'### 简介',
				'<!-- wn-important -->',
				'**类型**: 主角',
				'**别名**: Al, Ace',
				'## Bob',
				'**类型**: 配角',
			].join('\n');

			const mockApp = {
				vault: {
					cachedRead: vi.fn().mockResolvedValue(content),
					read: vi.fn().mockResolvedValue(content),
				},
				metadataCache: {
					getFileCache: vi.fn(() => ({
						headings: [
							{ level: 2, heading: 'Alice', position: { start: { line: 0 }, end: { line: 0 } } },
							{ level: 3, heading: '简介', position: { start: { line: 1 }, end: { line: 1 } } },
							{ level: 2, heading: 'Bob', position: { start: { line: 5 }, end: { line: 5 } } },
						],
					})),
				},
			};
			const mockPlugin = { settings: { workspaceFolders: ['Novel'] }, isUnloading: false };
			const mgr = new CharacterManager(mockApp as never, mockPlugin as never);

			const entries = await (mgr as unknown as {
				parseLoreFile: (f: TFile) => Promise<Array<{ key: string; entry: { important?: boolean; type?: string } }>>;
			}).parseLoreFile(file);

			const alice = entries.find((e) => e.key === 'Alice')?.entry;
			expect(alice?.important).toBe(true);
			expect(alice?.type).toBe('主角');
			expect(entries.some((e) => e.key === 'Al')).toBe(true);
			expect(entries.some((e) => e.key === 'Ace')).toBe(true);
		});

		it('ignores stale rebuildCache completion when a newer rebuildCache finishes first', async () => {
			const file = createLoreFile('Novel/设定/角色.md', '角色.md', '角色');
			let resolveFirst!: (val: Array<{ key: string; entry: unknown }>) => void;
			let signalFirstStarted!: () => void;
			const firstStarted = new Promise<void>((resolve) => {
				signalFirstStarted = resolve;
			});
			let callCount = 0;

			const mockApp = {
				vault: {
					getAbstractFileByPath: vi.fn(() => null),
					cachedRead: vi.fn().mockResolvedValue(''),
				},
				metadataCache: { getFileCache: vi.fn(() => ({})) },
				workspace: {
					iterateAllLeaves: vi.fn(),
					trigger: vi.fn(),
				},
			};
			const mockPlugin = {
				isUnloading: false,
				settings: { workspaceFolders: ['Novel'] },
				getTrackedMarkdownFiles: vi.fn(() => [file]),
				getVaultMarkdownFiles: vi.fn(() => [file]),
				homepageManager: null,
			};

			const mgr = new CharacterManager(mockApp as never, mockPlugin as never);
			const internal = mgr as unknown as {
				getBookPathForFile: () => string;
				isLorePath: () => boolean;
				getNovelSeries: () => Promise<string | null>;
				parseLoreFile: () => Promise<Array<{ key: string; entry: unknown }>>;
				fileContributions: Map<string, Map<string, Array<{ key: string; entry: unknown }>>>;
			};
			internal.getBookPathForFile = () => 'Novel';
			internal.isLorePath = () => true;
			internal.getNovelSeries = async () => null;
			internal.parseLoreFile = () => {
				callCount++;
				if (callCount === 1) {
					signalFirstStarted();
					return new Promise((resolve) => {
						resolveFirst = resolve;
					});
				}
				return Promise.resolve([{ key: 'FreshName', entry: { file, heading: 'FreshName' } }]);
			};

			const firstRebuild = mgr.rebuildCache();
			await firstStarted;
			const secondRebuild = mgr.rebuildCache();
			await secondRebuild;

			// Now the stale first rebuild resolves with obsolete data
			resolveFirst([{ key: 'StaleName', entry: { file, heading: 'StaleName' } }]);
			await firstRebuild;

			const stored = internal.fileContributions.get('Novel')?.get(file.path);
			expect(stored?.map((x) => x.key)).toEqual(['FreshName']);
		});

		it('moveLoreItem uses vault.process with fresh file text instead of stale metadataCache line numbers', async () => {
			const file = createLoreFile('Novel/设定/角色.md', '角色.md', '角色');
			const freshContent = [
				'## Intro',
				'Line 1',
				'Line 2',
				'## Alice',
				'Alice desc',
				'## Bob',
				'Bob desc',
			].join('\r\n');

			let written = '';
			const mockApp = {
				vault: {
					process: vi.fn(async (_f: TFile, fn: (data: string) => string) => {
						written = fn(freshContent);
						return written;
					}),
					read: vi.fn().mockRejectedValue(new Error('should prefer vault.process')),
					modify: vi.fn().mockRejectedValue(new Error('should prefer vault.process')),
				},
				metadataCache: {
					// Intentionally stale line numbers shifted by -2 lines
					getFileCache: vi.fn(() => ({
						headings: [
							{ level: 2, heading: 'Alice', position: { start: { line: 1 }, end: { line: 1 } } },
							{ level: 2, heading: 'Bob', position: { start: { line: 3 }, end: { line: 3 } } },
						],
					})),
				},
			};
			const mockPlugin = { settings: { workspaceFolders: ['Novel'] }, isUnloading: false };
			const mgr = new CharacterManager(mockApp as never, mockPlugin as never);

			const ok = await mgr.moveLoreItem(
				{ file, heading: 'Bob' } as never,
				{ file, heading: 'Alice' } as never,
				false
			);

			expect(ok).toBe(true);
			expect(mockApp.vault.process).toHaveBeenCalledTimes(1);
			expect(written).toBe([
				'## Intro',
				'Line 1',
				'Line 2',
				'## Bob',
				'Bob desc',
				'## Alice',
				'Alice desc',
			].join('\r\n'));
		});
	});
});
