import { describe, expect, it } from 'vitest';
import type { TFile } from 'obsidian';
import {
	analyzeLoreAppearances,
	buildLoreAppearanceBuckets,
	filterLoreAppearanceRecords,
	sortLoreAppearanceRecords
} from '../src/services/lore/LoreAppearanceAnalyzer';

function createMockChapter(index: number): TFile {
	return {
		path: `book/ch-${index}.md`,
		basename: `第${String(index).padStart(2, '0')}章`
	} as unknown as TFile;
}

describe('LoreAppearanceAnalyzer', () => {
	it('aggregates chapter appearances, merges duplicate chapter mentions, and flags all long-absent lore', () => {
		const chapters = Array.from({ length: 20 }, (_, i) => createMockChapter(i + 1));
		const mentionMap = new Map<string, Array<{ name: string; count: number }>>([
			['book/ch-1.md', [{ name: '甲角色', count: 3 }, { name: '甲角色', count: 2 }, { name: '乙角色', count: 4 }]],
			['book/ch-3.md', [{ name: '乙角色', count: 6 }]],
			['book/ch-20.md', [{ name: '甲角色', count: 9 }]]
		]);

		const result = analyzeLoreAppearances({
			orderedChapters: chapters,
			loreSources: [
				{ name: '甲角色', groupKey: 'chars', groupDisplayName: '人物', entry: { file: chapters[0], heading: '甲角色', important: true } },
				{ name: '乙角色', groupKey: 'chars', groupDisplayName: '人物', entry: { file: chapters[0], heading: '乙角色', important: false } },
				{ name: '丙道具', groupKey: 'items', groupDisplayName: '道具', entry: { file: chapters[0], heading: '丙道具', important: false } }
			],
			getChapterMentions: (chapter) => mentionMap.get(chapter.path) ?? [],
			absentThreshold: 15
		});

		expect(result.totalChapters).toBe(20);
		expect(result.latestChapter?.path).toBe('book/ch-20.md');

		const roleA = result.records.find(r => r.name === '甲角色')!;
		expect(roleA.chapterCount).toBe(2);
		expect(roleA.totalMentions).toBe(14);
		expect(roleA.firstAppearance?.chapterNumber).toBe(1);
		expect(roleA.lastAppearance?.chapterNumber).toBe(20);
		expect(roleA.chaptersSinceLast).toBe(0);
		expect(roleA.isLongAbsent).toBe(false);
		expect(roleA.hasPeak).toBe(true);
		expect(roleA.peakCount).toBe(9);

		// 普通（非重要）已出场角色同样触发久未出场阈值预警
		const roleB = result.records.find(r => r.name === '乙角色')!;
		expect(roleB.important).toBe(false);
		expect(roleB.chaptersSinceLast).toBe(17);
		expect(roleB.isLongAbsent).toBe(true);

		// 未出场词条保留且不误判为久未出场
		const itemC = result.records.find(r => r.name === '丙道具')!;
		expect(itemC.chapterCount).toBe(0);
		expect(itemC.totalMentions).toBe(0);
		expect(itemC.chaptersSinceLast).toBeNull();
		expect(itemC.isLongAbsent).toBe(false);
	});

	it('builds 1:1 buckets when total chapters <= maxBuckets and evenly grouped buckets otherwise', () => {
		const ch1 = createMockChapter(1);
		const ch3 = createMockChapter(3);
		const smallBuckets = buildLoreAppearanceBuckets(
			[
				{ chapter: ch1, chapterIndex: 0, chapterNumber: 1, count: 2 },
				{ chapter: ch3, chapterIndex: 2, chapterNumber: 3, count: 8 }
			],
			5,
			16
		);
		expect(smallBuckets).toHaveLength(5);
		expect(smallBuckets[0]).toMatchObject({ startChapterNumber: 1, endChapterNumber: 1, mentionCount: 2, level: 1 });
		expect(smallBuckets[1]).toMatchObject({ startChapterNumber: 2, endChapterNumber: 2, mentionCount: 0, level: 0 });
		expect(smallBuckets[2]).toMatchObject({ startChapterNumber: 3, endChapterNumber: 3, mentionCount: 8, level: 4 });

		const largeBuckets = buildLoreAppearanceBuckets(
			[{ chapter: ch1, chapterIndex: 0, chapterNumber: 1, count: 5 }],
			48,
			16
		);
		expect(largeBuckets).toHaveLength(16);
		expect(largeBuckets[0]).toMatchObject({ startChapterNumber: 1, endChapterNumber: 3, chapterCount: 1, mentionCount: 5, level: 4 });
		expect(largeBuckets[15]).toMatchObject({ startChapterNumber: 46, endChapterNumber: 48, chapterCount: 0, mentionCount: 0, level: 0 });
	});

	it('filters zero-appearance entries and sinks unappeared lore to bottom on chapter/gap sorts', () => {
		const chapters = Array.from({ length: 10 }, (_, i) => createMockChapter(i + 1));
		const result = analyzeLoreAppearances({
			orderedChapters: chapters,
			loreSources: [
				{ name: '早出', groupKey: 'a', groupDisplayName: 'A' },
				{ name: '晚出', groupKey: 'a', groupDisplayName: 'A' },
				{ name: '未出', groupKey: 'b', groupDisplayName: 'B' }
			],
			getChapterMentions: (chapter) => {
				if (chapter.path === 'book/ch-2.md') return [{ name: '早出', count: 3 }];
				if (chapter.path === 'book/ch-9.md') return [{ name: '晚出', count: 5 }];
				return [];
			}
		});

		expect(filterLoreAppearanceRecords(result.records, { includeZeroAppearance: false })).toHaveLength(2);
		expect(filterLoreAppearanceRecords(result.records, { activeGroupKey: 'b', includeZeroAppearance: true })).toHaveLength(1);

		const byFirstAsc = sortLoreAppearanceRecords(result.records, 'firstAppearance', 'asc', 'zh');
		expect(byFirstAsc.map(r => r.name)).toEqual(['早出', '晚出', '未出']);

		const byAbsentDesc = sortLoreAppearanceRecords(result.records, 'absentGap', 'desc', 'zh');
		expect(byAbsentDesc.map(r => r.name)).toEqual(['早出', '晚出', '未出']);

		const byMentionsDesc = sortLoreAppearanceRecords(result.records, 'totalMentions', 'desc', 'zh');
		expect(byMentionsDesc.map(r => r.name)).toEqual(['晚出', '早出', '未出']);

		// default sort keeps exact input order and does not sink zero-appearance entries
		const reorderedInput = [result.records[2], result.records[0], result.records[1]];
		const byDefault = sortLoreAppearanceRecords(reorderedInput, 'default', 'asc', 'zh');
		expect(byDefault.map(r => r.name)).toEqual(['未出', '早出', '晚出']);
	});
});
