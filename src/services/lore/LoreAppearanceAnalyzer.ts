import type { TFile } from 'obsidian';
import type { LoreEntry } from '../CharacterManager';

/** 默认久未出场预警阈值（距离最新章的间隔章数） */
export const DEFAULT_LORE_ABSENT_THRESHOLD = 15;

/** 默认全书出场分布最大分桶数 */
export const DEFAULT_LORE_DISTRIBUTION_BUCKETS = 16;

export type LoreAppearanceSortKey =
	| 'default'
	| 'totalMentions'
	| 'chapterCount'
	| 'firstAppearance'
	| 'lastAppearance'
	| 'absentGap';

export type LoreAppearanceSortDirection = 'asc' | 'desc';

export interface LoreAppearanceChapterItem {
	chapter: TFile;
	/** 0-based 章节顺序索引 */
	chapterIndex: number;
	/** 1-based 章节序位（用于展示与区间计算） */
	chapterNumber: number;
	count: number;
}

export interface LoreAppearanceBucket {
	startChapterNumber: number;
	endChapterNumber: number;
	chapterCount: number;
	mentionCount: number;
	/** 0 表示无出场，1-4 表示由浅到深的相对密度等级 */
	level: 0 | 1 | 2 | 3 | 4;
}

export interface LoreAppearanceRecord {
	name: string;
	entry?: LoreEntry;
	loreType?: string;
	important: boolean;
	groupKey: string;
	groupDisplayName: string;
	appearances: LoreAppearanceChapterItem[];
	chapterCount: number;
	totalMentions: number;
	firstAppearance: LoreAppearanceChapterItem | null;
	lastAppearance: LoreAppearanceChapterItem | null;
	peakCount: number;
	hasPeak: boolean;
	/** 距离最新章的间隔章数（0 表示最新章出场，null 表示尚未出场） */
	chaptersSinceLast: number | null;
	/** 是否触发久未出场提示（对所有已出场且未退场设定按阈值判定） */
	isLongAbsent: boolean;
	/** 是否已退场 */
	exited?: boolean;
	buckets: LoreAppearanceBucket[];
}

export interface LoreAppearanceSourceItem {
	name: string;
	entry?: LoreEntry;
	loreType?: string;
	exited?: boolean;
	groupKey: string;
	groupDisplayName: string;
}

export interface LoreAppearanceChapterMention {
	name: string;
	count: number;
}

export interface AnalyzeLoreAppearancesInput {
	orderedChapters: readonly TFile[];
	loreSources: readonly LoreAppearanceSourceItem[];
	/** 按 orderedChapters 同序提取每章的设定提及列表 */
	getChapterMentions: (chapter: TFile) => readonly LoreAppearanceChapterMention[];
	absentThreshold?: number;
	maxBuckets?: number;
}

export interface LoreAppearanceAnalysisResult {
	totalChapters: number;
	latestChapter: TFile | null;
	records: LoreAppearanceRecord[];
}

export interface LoreAppearanceFilterOptions {
	activeGroupKey?: string;
	includeZeroAppearance: boolean;
}

function quantizeBucketLevel(mentionCount: number, maxBucketMentions: number): 0 | 1 | 2 | 3 | 4 {
	if (mentionCount <= 0 || maxBucketMentions <= 0) return 0;
	const ratio = mentionCount / maxBucketMentions;
	if (ratio <= 0.25) return 1;
	if (ratio <= 0.5) return 2;
	if (ratio <= 0.75) return 3;
	return 4;
}

/**
 * 将词条在全书有序章节中的出场记录均匀分桶，用于渲染全书出场分布热力轨。
 * 当全书章数少于最大桶数时按 1:1 展示，避免出现空区间或重叠区间。
 */
export function buildLoreAppearanceBuckets(
	appearances: readonly LoreAppearanceChapterItem[],
	totalChapters: number,
	maxBuckets: number = DEFAULT_LORE_DISTRIBUTION_BUCKETS
): LoreAppearanceBucket[] {
	if (totalChapters <= 0 || maxBuckets <= 0) return [];

	const bucketCount = Math.min(totalChapters, maxBuckets);
	const rawBuckets: Array<{
		startChapterNumber: number;
		endChapterNumber: number;
		chapterCount: number;
		mentionCount: number;
	}> = [];

	for (let i = 0; i < bucketCount; i++) {
		const startChapterNumber = Math.floor((i * totalChapters) / bucketCount) + 1;
		const endChapterNumber = Math.floor(((i + 1) * totalChapters) / bucketCount);
		rawBuckets.push({
			startChapterNumber,
			endChapterNumber: Math.max(startChapterNumber, endChapterNumber),
			chapterCount: 0,
			mentionCount: 0
		});
	}

	for (const app of appearances) {
		if (app.chapterIndex < 0 || app.chapterIndex >= totalChapters) continue;
		const bucketIdx = Math.min(
			bucketCount - 1,
			Math.floor((app.chapterIndex * bucketCount) / totalChapters)
		);
		const bucket = rawBuckets[bucketIdx];
		if (!bucket) continue;
		bucket.chapterCount += 1;
		bucket.mentionCount += app.count;
	}

	const maxMentions = rawBuckets.reduce((max, b) => Math.max(max, b.mentionCount), 0);

	return rawBuckets.map(bucket => ({
		...bucket,
		level: quantizeBucketLevel(bucket.mentionCount, maxMentions)
	}));
}

/**
 * 汇总分析全部设定词条的出场、戏份峰值、最近出场间隔与全书分布。
 */
export function analyzeLoreAppearances(input: AnalyzeLoreAppearancesInput): LoreAppearanceAnalysisResult {
	const {
		orderedChapters,
		loreSources,
		getChapterMentions,
		absentThreshold = DEFAULT_LORE_ABSENT_THRESHOLD,
		maxBuckets = DEFAULT_LORE_DISTRIBUTION_BUCKETS
	} = input;

	const totalChapters = orderedChapters.length;
	const latestChapter = totalChapters > 0 ? orderedChapters[totalChapters - 1] : null;
	const sourceMap = new Map<string, LoreAppearanceSourceItem>();
	const appearancesMap = new Map<string, LoreAppearanceChapterItem[]>();

	for (const source of loreSources) {
		if (!source.name) continue;
		if (!sourceMap.has(source.name)) {
			sourceMap.set(source.name, source);
			appearancesMap.set(source.name, []);
		}
	}

	for (let chapterIndex = 0; chapterIndex < totalChapters; chapterIndex++) {
		const chapter = orderedChapters[chapterIndex];
		const mentions = getChapterMentions(chapter);
		if (!mentions || mentions.length === 0) continue;

		// 同一章若因别名/重复条目命中同一规范词条，合并累加次数
		const chapterCounts = new Map<string, number>();
		for (const mention of mentions) {
			if (!mention.name) continue;
			const safeCount = Number.isFinite(mention.count) && mention.count > 0 ? Math.floor(mention.count) : 1;
			chapterCounts.set(mention.name, (chapterCounts.get(mention.name) ?? 0) + safeCount);
		}

		for (const [name, count] of chapterCounts) {
			if (!appearancesMap.has(name)) {
				appearancesMap.set(name, []);
			}
			appearancesMap.get(name)!.push({
				chapter,
				chapterIndex,
				chapterNumber: chapterIndex + 1,
				count
			});
		}
	}

	const records: LoreAppearanceRecord[] = [];
	for (const [name, appearances] of appearancesMap) {
		const source = sourceMap.get(name);
		const chapterCount = appearances.length;
		const totalMentions = appearances.reduce((sum, item) => sum + item.count, 0);
		const firstAppearance = chapterCount > 0 ? appearances[0] : null;
		const lastAppearance = chapterCount > 0 ? appearances[chapterCount - 1] : null;
		const peakCount = appearances.reduce((max, item) => Math.max(max, item.count), 0);
		const minCount = appearances.reduce((min, item) => Math.min(min, item.count), Number.POSITIVE_INFINITY);
		const hasPeak = chapterCount > 1 && peakCount > minCount;
		const chaptersSinceLast = lastAppearance !== null ? Math.max(0, totalChapters - 1 - lastAppearance.chapterIndex) : null;
		const exited = Boolean(source?.exited);
		const isLongAbsent = !exited && chaptersSinceLast !== null && chaptersSinceLast >= absentThreshold;
		const buckets = buildLoreAppearanceBuckets(appearances, totalChapters, maxBuckets);

		records.push({
			name,
			entry: source?.entry,
			loreType: source?.loreType,
			important: Boolean(source?.entry?.important),
			groupKey: source?.groupKey ?? '',
			groupDisplayName: source?.groupDisplayName ?? '',
			appearances,
			chapterCount,
			totalMentions,
			firstAppearance,
			lastAppearance,
			peakCount,
			hasPeak,
			chaptersSinceLast,
			isLongAbsent,
			...(exited ? { exited: true } : {}),
			buckets
		});
	}

	return {
		totalChapters,
		latestChapter,
		records
	};
}

/**
 * 按分类选项卡与“是否包含未出场（0次）”过滤分析记录。
 */
export function filterLoreAppearanceRecords(
	records: readonly LoreAppearanceRecord[],
	options: LoreAppearanceFilterOptions
): LoreAppearanceRecord[] {
	const activeGroupKey = options.activeGroupKey ?? '';
	return records.filter(record => {
		if (!options.includeZeroAppearance && record.chapterCount === 0) return false;
		if (activeGroupKey !== '' && record.groupKey !== activeGroupKey) return false;
		return true;
	});
}

/**
 * 对出场分析记录进行排序。
 * 按首次出场、最近出场或久未出场排序时，尚未出场（0次）词条固定沉底。
 */
export function sortLoreAppearanceRecords(
	records: readonly LoreAppearanceRecord[],
	sortKey: LoreAppearanceSortKey,
	sortDir: LoreAppearanceSortDirection,
	locale: string = 'zh'
): LoreAppearanceRecord[] {
	if (sortKey === 'default') {
		return [...records];
	}
	const collator = new Intl.Collator(locale.startsWith('zh') ? 'zh' : 'en', {
		numeric: true,
		sensitivity: 'base'
	});
	const dir = sortDir === 'desc' ? -1 : 1;
	const sinkZeroToBottom =
		sortKey === 'firstAppearance' ||
		sortKey === 'lastAppearance' ||
		sortKey === 'absentGap';

	return [...records].sort((a, b) => {
		if (sinkZeroToBottom) {
			const zeroA = a.chapterCount === 0;
			const zeroB = b.chapterCount === 0;
			if (zeroA !== zeroB) return zeroA ? 1 : -1;
			if (zeroA && zeroB) return collator.compare(a.name, b.name);
		}

		let valA = 0;
		let valB = 0;
		switch (sortKey) {
			case 'totalMentions':
				valA = a.totalMentions;
				valB = b.totalMentions;
				break;
			case 'chapterCount':
				valA = a.chapterCount;
				valB = b.chapterCount;
				break;
			case 'firstAppearance':
				valA = a.firstAppearance?.chapterIndex ?? Number.MAX_SAFE_INTEGER;
				valB = b.firstAppearance?.chapterIndex ?? Number.MAX_SAFE_INTEGER;
				break;
			case 'lastAppearance':
				valA = a.lastAppearance?.chapterIndex ?? -1;
				valB = b.lastAppearance?.chapterIndex ?? -1;
				break;
			case 'absentGap':
				valA = a.chaptersSinceLast ?? -1;
				valB = b.chaptersSinceLast ?? -1;
				break;
		}

		if (valA !== valB) return (valA - valB) * dir;
		if (a.totalMentions !== b.totalMentions) return b.totalMentions - a.totalMentions;
		return collator.compare(a.name, b.name);
	});
}
