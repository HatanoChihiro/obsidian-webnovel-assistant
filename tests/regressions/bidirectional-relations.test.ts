import { describe, expect, it } from 'vitest';
import type { TFile } from 'obsidian';
import {
	formatRelationLine,
	parseRelationLine,
	type LoreRelationItem
} from '../../src/services/lore/LoreEvolutionModel';
import {
	applyMirrorRelationsForTarget,
	planBidirectionalTargets
} from '../../src/services/lore/LoreBidirectionalSyncService';
import { collectTimelineEvolutionCards } from '../../src/services/lore/LoreEvolutionService';
import {
	projectGraphSnapshot,
	type GraphDataset,
	type RawGraphNodeRecord
} from '../../src/services/lore/LoreGraphProjectionService';
import { buildBidirectionalEvolutionSteps } from '../../src/ui/components/graph/GraphEdgeEvolutionPopover';
import { CharacterManager, type LoreEntry, type LoreSnapshot } from '../../src/services/CharacterManager';
import { RelationGraphManager, type GraphEdge } from '../../src/services/RelationGraphManager';
import type { TimelineEntry } from '../../src/services/TimelineManager';

const extractName = (raw: string): string => {
	const m = raw.match(/\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/);
	if (m) return (m[3] || m[2] || m[1]).trim();
	return raw.trim();
};

const makeFile = (path: string): TFile => ({
	path,
	basename: path.split('/').pop()?.replace(/\.md$/i, '') || path,
	name: path.split('/').pop() || path,
	extension: 'md'
} as unknown as TFile);

const makeSnapshot = (name: string, file: TFile, relations: LoreRelationItem[]): { entry: LoreEntry; snapshot: LoreSnapshot } => {
	const entry: LoreEntry = { file, heading: name, type: '人物' };
	const snapshot: LoreSnapshot = {
		file,
		filePath: file.path,
		heading: name,
		name,
		category: 'characters',
		categoryDisplayName: 'Characters',
		type: '人物',
		aliases: '',
		body: '',
		relations,
		evolutions: [],
		rawChunk: '',
		isSingleFile: true,
		isBorrowed: false
	};
	return { entry, snapshot };
};

const makeNode = (id: string, relations: LoreRelationItem[]): RawGraphNodeRecord => ({
	id,
	file: makeFile(`lore/${id}.md`),
	sourcePath: `lore/${id}.md`,
	heading: id,
	categoryKey: 'dir:characters',
	categoryLabel: 'Characters',
	shape: 'circle',
	nodeType: '人物',
	relations,
	firstAppearanceIdx: 0,
	appearanceCount: 1,
	mentionTargets: []
});

describe('LoreEvolutionModel bidirectional comment round-trip', () => {
	it('parses and formats <!-- wn-bi --> with timeline, important, and removedAt metadata', () => {
		const item: LoreRelationItem = {
			label: '恋人',
			target: '林青',
			scope: { kind: 'timeline', start: '初遇', nodeId: 'nd_1' },
			removed: true,
			removedAt: { kind: 'timeline', start: '决裂', nodeId: 'nd_2' },
			showOnTimeline: true,
			showRemovedOnTimeline: true,
			important: true,
			bidirectional: true
		};

		const line = formatRelationLine(item, '[[林青]]');
		expect(line).toContain('<!-- wn-bi -->');
		expect(line).toContain('<!-- wn-tl:1 -->');
		expect(line).toContain('<!-- wn-end-tl:1 -->');
		expect(line).toContain('<!-- wn-important -->');

		const parsed = parseRelationLine(line, extractName);
		expect(parsed).toHaveLength(1);
		expect(parsed?.[0]).toMatchObject({
			label: '恋人',
			target: '林青',
			removed: true,
			showOnTimeline: true,
			showRemovedOnTimeline: true,
			important: true,
			bidirectional: true,
			scope: { kind: 'timeline', start: '初遇', nodeId: 'nd_1' },
			removedAt: { kind: 'timeline', start: '决裂', nodeId: 'nd_2' }
		});
	});

	it('parses <!-- wn-bi --> regardless of trailing comment order', () => {
		const line = '**母子**：[[陈远]]（时间线：幼年）<!-- wn-node: nd_1 --><!-- wn-tl:1 --><!-- wn-important --><!-- wn-bi -->';
		const parsed = parseRelationLine(line, extractName);
		expect(parsed?.[0]?.bidirectional).toBe(true);
		expect(parsed?.[0]?.showOnTimeline).toBe(true);
		expect(parsed?.[0]?.important).toBe(true);
	});
});

describe('LoreBidirectionalSyncService', () => {
	it('ignores self-references and skips unchanged targets in planning', () => {
		const unchanged: LoreRelationItem = {
			label: '夫妻',
			target: '苏晚',
			bidirectional: true
		};
		const selfRef: LoreRelationItem = {
			label: '自我',
			target: '顾辰',
			bidirectional: true
		};
		const plans = planBidirectionalTargets({
			sourceName: '顾辰',
			oldSourceName: '顾辰',
			previousRelations: [unchanged, selfRef],
			nextRelations: [unchanged, selfRef]
		});
		expect(plans).toHaveLength(0);
	});

	it('creates a mirrored relation when adding a bidirectional relation', () => {
		const nextItem: LoreRelationItem = {
			label: '恋人',
			target: '苏晚',
			scope: { kind: 'timeline', start: '初遇', nodeId: 'nd_1' },
			showOnTimeline: true,
			bidirectional: true
		};
		const res = applyMirrorRelationsForTarget([], {
			sourceName: '顾辰',
			oldSourceName: '顾辰',
			prevBiItems: [],
			nextBiItems: [nextItem]
		});
		expect(res.changed).toBe(true);
		expect(res.nextRelations).toHaveLength(1);
		expect(res.nextRelations[0]).toMatchObject({
			label: '恋人',
			target: '顾辰',
			scope: { kind: 'timeline', start: '初遇', nodeId: 'nd_1' },
			showOnTimeline: true,
			bidirectional: true
		});
	});

	it('upgrades legacy identical non-bi relation in place without duplicating', () => {
		const existing: LoreRelationItem[] = [
			{ label: '母子', target: '顾辰' }
		];
		const res = applyMirrorRelationsForTarget(existing, {
			sourceName: '顾辰',
			oldSourceName: '顾辰',
			prevBiItems: [],
			nextBiItems: [{ label: '母子', target: '周岚', bidirectional: true }]
		});
		expect(res.changed).toBe(true);
		expect(res.nextRelations).toHaveLength(1);
		expect(res.nextRelations[0]).toMatchObject({
			label: '母子',
			target: '顾辰',
			bidirectional: true
		});
	});

	it('syncs removal/end state to target mirror', () => {
		const prev: LoreRelationItem = {
			label: '夫妻',
			target: '苏晚',
			scope: { kind: 'timeline', start: '大婚', nodeId: 'nd_1' },
			bidirectional: true
		};
		const next: LoreRelationItem = {
			...prev,
			removed: true,
			removedAt: { kind: 'timeline', start: '和离', nodeId: 'nd_2' },
			showRemovedOnTimeline: true
		};
		const res = applyMirrorRelationsForTarget(
			[{ ...prev, target: '顾辰' }],
			{
				sourceName: '顾辰',
				oldSourceName: '顾辰',
				prevBiItems: [prev],
				nextBiItems: [next]
			}
		);
		expect(res.changed).toBe(true);
		expect(res.nextRelations).toHaveLength(1);
		expect(res.nextRelations[0]).toMatchObject({
			label: '夫妻',
			target: '顾辰',
			removed: true,
			removedAt: { kind: 'timeline', start: '和离', nodeId: 'nd_2' },
			showRemovedOnTimeline: true,
			bidirectional: true
		});
	});

	it('deletes mirror when deleting relation or unchecking bidirectional while keeping unrelated relations', () => {
		const mirror: LoreRelationItem = { label: '恋人', target: '顾辰', bidirectional: true };
		const unrelated: LoreRelationItem = { label: '师兄', target: '沈默' };
		const res = applyMirrorRelationsForTarget([mirror, unrelated], {
			sourceName: '顾辰',
			oldSourceName: '顾辰',
			prevBiItems: [{ label: '恋人', target: '苏晚', bidirectional: true }],
			nextBiItems: []
		});
		expect(res.changed).toBe(true);
		expect(res.nextRelations).toEqual([unrelated]);
	});

	it('matches oldSourceName when source lore is renamed', () => {
		const res = applyMirrorRelationsForTarget(
			[{ label: '恋人', target: '旧名', bidirectional: true }],
			{
				sourceName: '新名',
				oldSourceName: '旧名',
				prevBiItems: [{ label: '恋人', target: '苏晚', bidirectional: true }],
				nextBiItems: [{ label: '恋人', target: '苏晚', bidirectional: true }]
			}
		);
		expect(res.changed).toBe(true);
		expect(res.nextRelations).toHaveLength(1);
		expect(res.nextRelations[0].target).toBe('新名');
	});
});

describe('collectTimelineEvolutionCards bidirectional merging', () => {
	const timelineEntries: TimelineEntry[] = [
		{ time: '初遇', nodeId: 'nd_1', items: [] } as unknown as TimelineEntry,
		{ time: '大婚', nodeId: 'nd_2', items: [] } as unknown as TimelineEntry
	];

	it('merges explicit bidirectional pair into one card associating both lores', () => {
		const a = makeSnapshot('顾辰', makeFile('lore/a.md'), [
			{
				label: '恋人',
				target: '苏晚',
				scope: { kind: 'timeline', start: '初遇', nodeId: 'nd_1' },
				showOnTimeline: true,
				bidirectional: true
			}
		]);
		const b = makeSnapshot('苏晚', makeFile('lore/b.md'), [
			{
				label: '恋人',
				target: '顾辰',
				scope: { kind: 'timeline', start: '初遇', nodeId: 'nd_1' },
				showOnTimeline: true,
				important: true,
				bidirectional: true
			}
		]);

		const map = collectTimelineEvolutionCards([a, b], timelineEntries);
		const cards = map.get(0) ?? [];
		expect(cards).toHaveLength(1);
		expect(cards[0].isBidirectional).toBe(true);
		expect(cards[0].associatedLoreNames).toEqual(['顾辰', '苏晚']);
		expect(cards[0].important).toBe(true);
		expect(cards[0].changes).toHaveLength(1);
		expect(cards[0].changes[0].bidirectional).toBe(true);
		expect(cards[0].secondaryLoreEntry?.heading).toBe('苏晚');
	});

	it('auto-merges legacy symmetric pairs without <!-- wn-bi -->', () => {
		const a = makeSnapshot('顾辰', makeFile('lore/a.md'), [
			{
				label: '夫妻',
				target: '苏晚',
				scope: { kind: 'timeline', start: '大婚', nodeId: 'nd_2' },
				showOnTimeline: true
			}
		]);
		const b = makeSnapshot('苏晚', makeFile('lore/b.md'), [
			{
				label: '夫妻',
				target: '顾辰',
				scope: { kind: 'timeline', start: '大婚', nodeId: 'nd_2' },
				showOnTimeline: true
			}
		]);

		const map = collectTimelineEvolutionCards([a, b], timelineEntries);
		const cards = map.get(1) ?? [];
		expect(cards).toHaveLength(1);
		expect(cards[0].isBidirectional).toBe(true);
		expect(cards[0].associatedLoreNames).toEqual(['顾辰', '苏晚']);
	});

	it('associates both lores even when only one side carries <!-- wn-bi -->', () => {
		const a = makeSnapshot('顾辰', makeFile('lore/a.md'), [
			{
				label: '恋人',
				target: '苏晚',
				scope: { kind: 'timeline', start: '初遇', nodeId: 'nd_1' },
				showOnTimeline: true,
				bidirectional: true
			}
		]);
		const map = collectTimelineEvolutionCards([a], timelineEntries);
		const cards = map.get(0) ?? [];
		expect(cards).toHaveLength(1);
		expect(cards[0].isBidirectional).toBe(true);
		expect(cards[0].associatedLoreNames).toEqual(['顾辰', '苏晚']);
	});

	it('does not merge asymmetric one-way relations', () => {
		const a = makeSnapshot('顾辰', makeFile('lore/a.md'), [
			{
				label: '师父',
				target: '沈默',
				scope: { kind: 'timeline', start: '初遇', nodeId: 'nd_1' },
				showOnTimeline: true
			}
		]);
		const b = makeSnapshot('沈默', makeFile('lore/b.md'), [
			{
				label: '徒弟',
				target: '顾辰',
				scope: { kind: 'timeline', start: '初遇', nodeId: 'nd_1' },
				showOnTimeline: true
			}
		]);

		const map = collectTimelineEvolutionCards([a, b], timelineEntries);
		const cards = map.get(0) ?? [];
		expect(cards).toHaveLength(2);
		expect(cards.every(c => !c.isBidirectional)).toBe(true);
	});
});

describe('projectGraphSnapshot & buildBidirectionalEvolutionSteps', () => {
	it('marks both explicit and legacy matching mutual edges as bidirectional with reverse history', () => {
		const nodeA = makeNode('顾辰', [
			{ label: '暗恋', target: '苏晚', scope: { kind: 'chapter', start: '第1章' } },
			{ label: '恋人', target: '苏晚', scope: { kind: 'chapter', start: '第5章' } }
		]);
		const nodeB = makeNode('苏晚', [
			{ label: '同学', target: '顾辰', scope: { kind: 'chapter', start: '第1章' } },
			{ label: '恋人', target: '顾辰', scope: { kind: 'chapter', start: '第5章' } }
		]);
		const dataset: GraphDataset = {
			bookPath: 'book',
			nodes: [nodeA, nodeB],
			categories: [{ key: 'dir:characters', label: 'Characters', shape: 'circle' }],
			types: ['人物'],
			milestones: [],
			currentChapterIdx: null,
			currentChapterLabel: null,
			latestChapterIdx: 0,
			latestChapterLabel: null,
			hasChapters: false
		};

		const projected = projectGraphSnapshot(dataset, {
			timeMode: 'latest',
			milestoneId: null,
			selectedCategories: null,
			selectedTypes: null,
			hideUnappeared: false,
			hideExited: false,
			importantOnly: false,
			hideIsolated: false,
			showMentions: false
		});

		const edgeAB = projected.graphData.edges.find(e => e.source === '顾辰' && e.target === '苏晚' && e.label === '恋人');
		expect(edgeAB).toBeDefined();
		expect(edgeAB?.isBidirectional).toBe(true);
		expect(edgeAB?.evolutionHistory).toBeDefined();
		expect(edgeAB?.reverseEvolutionHistory).toBeDefined();

		const steps = buildBidirectionalEvolutionSteps(edgeAB as GraphEdge);
		expect(steps).toEqual(expect.arrayContaining([
			expect.objectContaining({ label: '暗恋', direction: 'forward' }),
			expect.objectContaining({ label: '同学', direction: 'reverse' }),
			expect.objectContaining({ label: '恋人', direction: 'both' })
		]));
		// Symmetric stage should be deduplicated into a single 'both' entry
		expect(steps.filter(s => s.label === '恋人')).toHaveLength(1);
	});

	it('preserves bidirectional flag in CharacterManager.getLoreSnapshot and RelationGraphManager.parseRawRelations', async () => {
		const md = [
			'## 顾辰',
			'**类型**：人物',
			'',
			'### 关系',
			'**恋人**：[[#苏晚]]（时间线：初遇）<!-- wn-node: nd_1 --><!-- wn-bi --><!-- wn-tl:1 -->'
		].join('\n');
		const file = makeFile('lore/characters.md');
		const mockApp = {
			vault: {
				read: async () => md,
				cachedRead: async () => md,
				getAbstractFileByPath: () => file
			}
		};
		const cm = new CharacterManager(mockApp as never, { settings: {} } as never);
		const snap = await cm.getLoreSnapshot({ file, heading: '顾辰' });
		expect(snap).not.toBeNull();
		expect(snap?.relations).toHaveLength(1);
		expect(snap?.relations[0]).toMatchObject({
			label: '恋人',
			target: '苏晚',
			bidirectional: true,
			showOnTimeline: true,
			scope: { kind: 'timeline', start: '初遇', nodeId: 'nd_1' }
		});

		const rgm = new RelationGraphManager(mockApp as never, {} as never);
		const lines = md.split('\n');
		const rawRels = (rgm as unknown as {
			parseRawRelations: (
				sourceName: string,
				lines: string[],
				startLine: number,
				endLine: number,
				validNodeIds: Set<string>
			) => LoreRelationItem[];
		}).parseRawRelations('顾辰', lines, 4, 5, new Set(['顾辰', '苏晚']));
		expect(rawRels).toHaveLength(1);
		expect(rawRels[0]).toMatchObject({
			label: '恋人',
			target: '苏晚',
			bidirectional: true,
			scope: { kind: 'timeline', start: '初遇', nodeId: 'nd_1' }
		});
	});
});
