import { describe, expect, it } from 'vitest';
import type { TFile } from 'obsidian';
import {
	formatEvolutionSection,
	formatExitLine,
	formatRelationLine,
	formatScopeSuffix,
	parseEvolutionSection,
	parseExitLine,
	parseRelationLine,
	parseScopeSuffix
} from '../src/services/lore/LoreEvolutionModel';
import {
	collectLoreChapterMarkers,
	collectTimelineEvolutionCards,
	resolveEffectiveLoreState,
	resolveScopeInterval,
	type LoreProgressContext
} from '../src/services/lore/LoreEvolutionService';
import { analyzeLoreAppearances } from '../src/services/lore/LoreAppearanceAnalyzer';
import type { LoreEntry, LoreSnapshot } from '../src/services/CharacterManager';
import type { TimelineEntry } from '../src/services/timeline/TimelineModel';

function createMockProgressContext(): LoreProgressContext {
	const orderedChapters = [
		{ path: 'book/Vol1/Ch01.md', basename: 'Ch01', volumeName: 'Vol1', index: 0 },
		{ path: 'book/Vol1/Ch02.md', basename: 'Ch02', volumeName: 'Vol1', index: 1 },
		{ path: 'book/Vol1/Ch03.md', basename: 'Ch03', volumeName: 'Vol1', index: 2 },
		{ path: 'book/Vol2/Ch04.md', basename: 'Ch04', volumeName: 'Vol2', index: 3 },
		{ path: 'book/Vol2/Ch05.md', basename: 'Ch05', volumeName: 'Vol2', index: 4 }
	];
	const chapterIndexByPath = new Map(orderedChapters.map(c => [c.path, c.index]));
	const chapterIndexByName = new Map(orderedChapters.map(c => [c.basename.toLowerCase(), c.index]));
	const volumeBounds = new Map([
		['vol1', { start: 0, end: 2 }],
		['vol2', { start: 3, end: 4 }]
	]);
	const timelineNodes = [
		{ index: 0, time: 'Opening Arc', nodeId: 'nd_open', chapterIndices: [0], estimatedChapterIndex: 0 },
		{ index: 1, time: 'Tournament', nodeId: 'nd_tour', chapterIndices: [2], estimatedChapterIndex: 2 },
		{ index: 2, time: 'Finale', nodeId: 'nd_fin', chapterIndices: [4], estimatedChapterIndex: 4 }
	];
	return {
		orderedChapters,
		chapterIndexByPath,
		chapterIndexByName,
		volumeBounds,
		timelineNodes,
		timelineNodeById: new Map(timelineNodes.map(n => [n.nodeId!, n])),
		timelineNodeByName: new Map(timelineNodes.map(n => [n.time.toLowerCase(), n]))
	};
}

describe('LoreEvolutionModel', () => {
	it('parses and formats human-readable chapter, volume, and timeline scope suffixes', () => {
		const chRange = parseScopeSuffix('Stage A（章节：Ch01 ~ Ch03）');
		expect(chRange.text).toBe('Stage A');
		expect(chRange.scope).toEqual({ kind: 'chapter_range', start: 'Ch01', end: 'Ch03' });

		const tlNode = parseScopeSuffix('Breakthrough（时间线：Tournament）<!-- wn-node: nd_tour -->');
		expect(tlNode.text).toBe('Breakthrough');
		expect(tlNode.scope).toEqual({ kind: 'timeline', start: 'Tournament', nodeId: 'nd_tour' });

		const tlRange = parseScopeSuffix('Poisoned（时间线：Opening Arc ~ Tournament）<!-- wn-node: nd_open~nd_tour -->');
		expect(tlRange.text).toBe('Poisoned');
		expect(tlRange.scope).toEqual({
			kind: 'timeline_range',
			start: 'Opening Arc',
			end: 'Tournament',
			nodeId: 'nd_open',
			endNodeId: 'nd_tour'
		});

		const formatted = formatScopeSuffix(tlRange.scope);
		expect(formatted).toContain('Opening Arc ~ Tournament');
		expect(formatted).toContain('<!-- wn-node: nd_open~nd_tour -->');
	});

	it('parses and formats active and strikethrough-removed relations with scopes', () => {
		const extract = (raw: string) => raw.replace(/^\[\[|\]\]$/g, '');
		const active = parseRelationLine(
			'**Rival**：[[Beta]]（时间线：Tournament）<!-- wn-node: nd_tour -->',
			extract
		);
		expect(active).toHaveLength(1);
		expect(active?.[0]).toMatchObject({
			label: 'Rival',
			target: 'Beta',
			scope: { kind: 'timeline', start: 'Tournament', nodeId: 'nd_tour' }
		});
		expect(active?.[0].removed).toBeUndefined();

		const ended = parseRelationLine(
			'~~**Mentor**：[[Beta]]~~（时间线：Tournament）<!-- wn-node: nd_tour -->',
			extract
		);
		expect(ended).toHaveLength(1);
		expect(ended?.[0]).toMatchObject({
			label: 'Mentor',
			target: 'Beta',
			removed: true,
			scope: { kind: 'timeline', start: 'Tournament', nodeId: 'nd_tour' }
		});

		const line = formatRelationLine(ended![0], '[[Beta]]');
		expect(line.startsWith('~~**Mentor**：[[Beta]]~~')).toBe(true);
		expect(line).toContain('<!-- wn-node: nd_tour -->');
	});

	it('parses and formats unified ### 演变 + #### stage blocks with overrides and clearances', () => {
		const parsed = parseEvolutionSection([
			'#### Early Arc（章节：Ch01 ~ Ch02）',
			'- Rank：Novice',
			'- Title：Apprentice',
			'',
			'#### Breakthrough（时间线：Tournament）<!-- wn-node: nd_tour -->',
			'- Rank：Master',
			'- ~~Title~~',
			'Gained new sword.'
		]);

		expect(parsed.stages).toHaveLength(2);
		expect(parsed.stages[0].scope).toEqual({ kind: 'chapter_range', start: 'Ch01', end: 'Ch02' });
		expect(parsed.stages[1].attributes).toEqual([
			{ key: 'Rank', value: 'Master' },
			{ key: 'Title', value: '', removed: true }
		]);
		expect(parsed.stages[1].note).toBe('Gained new sword.');

		const serialized = formatEvolutionSection(parsed.stages, '演变');
		expect(serialized).toContain('### 演变');
		expect(serialized).toContain('#### Rank');
		expect(serialized).toContain('#### Title');
		expect(serialized).toContain('<!-- wn-node: nd_tour -->');
		expect(serialized).toContain('- ~~Title~~');

		// Round-trip attribute-grouped Markdown format
		const reparsed = parseEvolutionSection(serialized.split('\n').slice(1));
		expect(reparsed.stages.length).toBe(4);
		expect(reparsed.stages[0].attributes[0]).toEqual({ key: 'Rank', value: 'Novice' });
		expect(reparsed.stages[0].scope).toEqual({ kind: 'chapter_range', start: 'Ch01', end: 'Ch02' });
		expect(reparsed.stages[1].attributes[0]).toEqual({ key: 'Rank', value: 'Master' });
		expect(reparsed.stages[1].scope).toEqual({ kind: 'timeline', start: 'Tournament', nodeId: 'nd_tour' });
	});
});

describe('LoreEvolutionService', () => {
	it('resolves chapter-specific and latest effective states with range expiry and relation removal', () => {
		const ctx = createMockProgressContext();
		const baseBody = '- **Rank**：Novice\n- **Title**：Apprentice\n- **Status**：Healthy';
		const relations = [
			{ label: 'Mentor', target: 'Beta' },
			{ label: 'Mentor', target: 'Beta', removed: true, scope: { kind: 'timeline' as const, start: 'Tournament', nodeId: 'nd_tour' } },
			{ label: 'Rival', target: 'Beta', scope: { kind: 'timeline_range' as const, start: 'Tournament', nodeId: 'nd_tour', openEnd: true } }
		];
		const evolutions = [
			{
				id: 's1',
				title: 'Injured',
				scope: { kind: 'chapter_range' as const, start: 'Ch02', end: 'Ch03' },
				attributes: [{ key: 'Status', value: 'Poisoned' }]
			},
			{
				id: 's2',
				title: 'Breakthrough',
				scope: { kind: 'timeline' as const, start: 'Tournament', nodeId: 'nd_tour' },
				attributes: [
					{ key: 'Rank', value: 'Master' },
					{ key: 'Title', value: '', removed: true }
				]
			},
			{
				id: 's3',
				title: 'Unbound Future',
				attributes: [{ key: 'Faction', value: 'Shadow' }]
			}
		];

		// Ch01: base state + full-book attribute (Faction -> Shadow), Mentor active, Rival not active
		const atCh01 = resolveEffectiveLoreState({
			baseBody,
			relations,
			evolutions,
			mode: 'chapter',
			chapterPath: 'book/Vol1/Ch01.md',
			ctx
		});
		expect(atCh01.effectiveBody).toContain('Novice');
		expect(atCh01.effectiveBody).toContain('Healthy');
		expect(atCh01.effectiveBody).toContain('Shadow');
		expect(atCh01.effectiveRelations.map(r => r.label)).toEqual(['Mentor']);
		expect(atCh01.hasDifferencesFromLatest).toBe(true);

		// Ch03 (Tournament): Poisoned active, Rank -> Master, Title cleared, Mentor removed, Rival added
		const atCh03 = resolveEffectiveLoreState({
			baseBody,
			relations,
			evolutions,
			mode: 'chapter',
			chapterPath: 'book/Vol1/Ch03.md',
			ctx
		});
		expect(atCh03.effectiveBody).toContain('Master');
		expect(atCh03.effectiveBody).toContain('Poisoned');
		expect(atCh03.effectiveBody).not.toContain('Title');
		expect(atCh03.effectiveRelations.map(r => r.label)).toEqual(['Rival']);

		// Ch05 (after range Ch02~Ch03 expires): Status reverts to Healthy, Rank stays Master
		const atCh05 = resolveEffectiveLoreState({
			baseBody,
			relations,
			evolutions,
			mode: 'chapter',
			chapterPath: 'book/Vol2/Ch05.md',
			ctx
		});
		expect(atCh05.effectiveBody).toContain('Master');
		expect(atCh05.effectiveBody).toContain('Healthy');
		expect(atCh05.effectiveBody).not.toContain('Poisoned');

		// Latest mode includes unbound stage Faction -> Shadow
		const latest = resolveEffectiveLoreState({
			baseBody,
			relations,
			evolutions,
			mode: 'latest',
			ctx
		});
		expect(latest.effectiveBody).toContain('Master');
		expect(latest.effectiveBody).toContain('Shadow');
		expect(latest.effectiveRelations.map(r => r.label)).toEqual(['Rival']);
	});

	it('projects timeline-bound evolutions and relation changes onto start timeline node only', () => {
		const mockFile = { path: 'book/lore/chars.md', basename: 'chars' } as TFile;
		const entry: LoreEntry = { file: mockFile, heading: 'Alpha' };
		const snapshot: LoreSnapshot = {
			name: 'Alpha',
			category: 'chars',
			categoryDisplayName: 'chars',
			type: 'Character',
			aliases: '',
			body: '',
			relations: [
				{
					label: 'Mentor',
					target: 'Beta',
					removed: true,
					showOnTimeline: true,
					scope: { kind: 'timeline', start: 'Tournament', nodeId: 'nd_tour' }
				}
			],
			evolutions: [
				{
					id: 'e1',
					title: 'Poisoned',
					showOnTimeline: true,
					scope: {
						kind: 'timeline_range',
						start: 'Opening Arc',
						end: 'Tournament',
						nodeId: 'nd_open',
						endNodeId: 'nd_tour'
					},
					attributes: [{ key: 'Status', value: 'Poisoned' }]
				}
			],
			isBorrowed: false,
			isSingleFile: false,
			file: mockFile,
			filePath: mockFile.path,
			heading: 'Alpha',
			rawChunk: ''
		};

		const timelineEntries: TimelineEntry[] = [
			{ time: 'Opening Arc', nodeId: 'nd_open', description: '', chapter: '', rawBlock: '' },
			{ time: 'Tournament', nodeId: 'nd_tour', description: '', chapter: '', rawBlock: '' }
		];

		const projected = collectTimelineEvolutionCards([{ entry, snapshot }], timelineEntries);
		// Range evolution renders 1 card on start node (index 0) with endNodeLabel
		expect(projected.get(0)).toHaveLength(1);
		expect(projected.get(0)?.[0]).toMatchObject({
			loreName: 'Alpha',
			endNodeLabel: 'Tournament',
			targetTab: 'evolution',
			changes: [{ kind: 'attr_set', summary: 'Status：Poisoned' }]
		});
		// Relation removal renders on Tournament node (index 1) with target-prefixed summary
		expect(projected.get(1)).toHaveLength(1);
		expect(projected.get(1)?.[0]).toMatchObject({
			loreName: 'Alpha',
			targetTab: 'relations',
			changes: [{ kind: 'rel_remove', summary: 'Mentor：Beta' }]
		});
	});

	it('projects only change-point transitions (Strategy A) and merges same-node changes into one card', () => {
		const mockFile = { path: 'book/lore/chars.md', basename: 'chars' } as TFile;
		const entry: LoreEntry = { file: mockFile, heading: 'Alpha' };
		const snapshot: LoreSnapshot = {
			name: 'Alpha',
			category: 'chars',
			categoryDisplayName: 'chars',
			type: 'Character',
			aliases: '',
			body: '- **Rank**：Novice',
			relations: [
				{
					label: 'Stranger',
					target: 'Beta',
					scope: { kind: 'timeline_range', start: 'Day 1', end: 'Day 2', nodeId: 'nd_1', endNodeId: 'nd_2' }
				},
				{
					label: 'Friend',
					target: 'Beta',
					showOnTimeline: true,
					scope: { kind: 'timeline_range', start: 'Day 3', end: 'Day 4', nodeId: 'nd_3', endNodeId: 'nd_4' }
				},
				{
					label: 'Rival',
					target: 'Gamma',
					showOnTimeline: true,
					scope: { kind: 'timeline', start: 'Day 3', nodeId: 'nd_3' }
				}
			],
			evolutions: [
				{
					id: 'a1',
					title: '',
					showOnTimeline: true,
					scope: { kind: 'timeline', start: 'Day 3', nodeId: 'nd_3' },
					attributes: [{ key: 'Rank', value: 'Master' }]
				},
				{
					id: 'a2',
					title: '',
					scope: { kind: 'timeline_range', start: 'Day 1', end: 'Day 2', nodeId: 'nd_1', endNodeId: 'nd_2' },
					attributes: [{ key: 'Age', value: '20' }]
				},
				{
					id: 'a3',
					title: '',
					showOnTimeline: true,
					scope: { kind: 'timeline', start: 'Day 3', nodeId: 'nd_3' },
					attributes: [{ key: 'Age', value: '21' }]
				}
			],
			isBorrowed: false,
			isSingleFile: false,
			file: mockFile,
			filePath: mockFile.path,
			heading: 'Alpha',
			rawChunk: ''
		};

		const timelineEntries: TimelineEntry[] = [
			{ time: 'Day 1', nodeId: 'nd_1', description: '', chapter: '', rawBlock: '' },
			{ time: 'Day 2', nodeId: 'nd_2', description: '', chapter: '', rawBlock: '' },
			{ time: 'Day 3', nodeId: 'nd_3', description: '', chapter: '', rawBlock: '' },
			{ time: 'Day 4', nodeId: 'nd_4', description: '', chapter: '', rawBlock: '' }
		];

		const projected = collectTimelineEvolutionCards([{ entry, snapshot }], timelineEntries);
		// Strategy A: Day 1 initial baseline (Stranger, Age 20) does NOT emit cards
		expect(projected.get(0)).toBeUndefined();

		// Day 3 (index 2): 1 merged state card (Rank + Age) and 1 merged relation card (Beta + Gamma)
		const day3Cards = projected.get(2) ?? [];
		expect(day3Cards).toHaveLength(2);
		const stateCard = day3Cards.find(c => c.targetTab === 'evolution');
		const relCard = day3Cards.find(c => c.targetTab === 'relations');
		expect(stateCard?.changes.map(c => c.summary)).toEqual([
			'Rank：Novice › Master',
			'Age：20 › 21'
		]);
		expect(relCard?.changes.map(c => c.summary)).toEqual([
			'Stranger › Friend：Beta',
			'Rival：Gamma'
		]);
		expect(relCard?.endNodeLabel).toBe('Day 4');
	});

	it('supports independent removedAt end-node on a single relation lifecycle', () => {
		const extract = (raw: string) => raw.replace(/^\[\[|\]\]$/g, '');
		const rel = {
			label: 'Mentor',
			target: 'Beta',
			scope: { kind: 'timeline' as const, start: 'Opening Arc', nodeId: 'nd_open' },
			removed: true,
			removedAt: { kind: 'timeline' as const, start: 'Tournament', nodeId: 'nd_tour' }
		};

		const line = formatRelationLine(rel, '[[Beta]]');
		expect(line).toContain('~~**Mentor**：[[Beta]]~~');
		expect(line).toContain('<!-- wn-node: nd_open -->');
		expect(line).toContain('<!-- wn-end-node: nd_tour -->');

		const parsed = parseRelationLine(line, extract);
		expect(parsed).toHaveLength(1);
		expect(parsed?.[0]).toMatchObject({
			label: 'Mentor',
			target: 'Beta',
			removed: true,
			scope: { kind: 'timeline', start: 'Opening Arc', nodeId: 'nd_open' },
			removedAt: { kind: 'timeline', start: 'Tournament', nodeId: 'nd_tour' }
		});

		const ctx = createMockProgressContext();
		// Before Tournament (Ch02): relation is active
		const atCh02 = resolveEffectiveLoreState({
			baseBody: '',
			relations: parsed!,
			evolutions: [],
			mode: 'chapter',
			chapterPath: 'book/Vol1/Ch02.md',
			ctx
		});
		expect(atCh02.effectiveRelations.map(r => r.label)).toEqual(['Mentor']);

		// At Tournament (Ch03): relation is ended
		const atCh03 = resolveEffectiveLoreState({
			baseBody: '',
			relations: parsed!,
			evolutions: [],
			mode: 'chapter',
			chapterPath: 'book/Vol1/Ch03.md',
			ctx
		});
		expect(atCh03.effectiveRelations).toHaveLength(0);
	});

	it('round-trips showOnTimeline and important metadata comments on relations and attribute evolutions', () => {
		const extract = (raw: string) => raw.replace(/^\[\[|\]\]$/g, '');

		const relShown = formatRelationLine(
			{
				label: 'Ally',
				target: 'Beta',
				scope: { kind: 'timeline', start: 'Day 3', nodeId: 'nd_3' },
				showOnTimeline: true,
				important: true
			},
			'[[Beta]]'
		);
		expect(relShown).toContain('<!-- wn-tl:1 -->');
		expect(relShown).toContain('<!-- wn-important -->');
		const parsedRelShown = parseRelationLine(relShown, extract);
		expect(parsedRelShown?.[0]).toMatchObject({
			label: 'Ally',
			target: 'Beta',
			showOnTimeline: true,
			important: true
		});

		// Default (unchecked) omits wn-tl comment
		const relDefault = formatRelationLine(
			{
				label: 'Enemy',
				target: 'Gamma',
				scope: { kind: 'timeline', start: 'Day 3', nodeId: 'nd_3' }
			},
			'[[Gamma]]'
		);
		expect(relDefault).not.toContain('wn-tl');

		const evoSection = formatEvolutionSection([
			{
				id: 's1',
				title: '',
				scope: { kind: 'chapter', start: 'Ch03' },
				showOnTimeline: true,
				important: true,
				attributes: [{ key: 'Rank', value: 'Master' }]
			},
			{
				id: 's2',
				title: '',
				scope: { kind: 'timeline', start: 'Day 2', nodeId: 'nd_2' },
				showOnTimeline: false,
				attributes: [{ key: 'Rank', value: 'Adept' }]
			}
		]);
		expect(evoSection).toContain('<!-- wn-tl:1 -->');
		expect(evoSection).toContain('<!-- wn-important -->');
		expect(evoSection).not.toContain('<!-- wn-tl:0 -->');

		const parsedStages = parseEvolutionSection(evoSection.split('\n').slice(1)).stages;
		expect(parsedStages).toHaveLength(2);
		expect(parsedStages[0]).toMatchObject({
			showOnTimeline: true,
			important: true,
			attributes: [{ key: 'Rank', value: 'Master' }]
		});
		expect(parsedStages[1]).toMatchObject({
			attributes: [{ key: 'Rank', value: 'Adept' }]
		});
		expect(parsedStages[1].showOnTimeline).toBeUndefined();
	});

	it('respects showOnTimeline toggle and maps chapter/volume scopes to first linked timeline node', () => {
		const mockFile = { path: 'book/Lore/Characters.md', basename: 'Characters' } as TFile;
		const entry: LoreEntry = {
			file: mockFile,
			heading: 'Alpha'
		};
		const ctx = createMockProgressContext();
		const timelineEntries: TimelineEntry[] = [
			{ time: 'Opening Arc', nodeId: 'nd_open', description: '', chapter: '[[Ch01]]', rawBlock: '' },
			{ time: 'Tournament', nodeId: 'nd_tour', description: '', chapter: '[[Ch03]]', rawBlock: '' },
			{ time: 'Final Battle', nodeId: 'nd_final', description: '', chapter: '[[Ch04]]', rawBlock: '' }
		];

		const snapshot: LoreSnapshot = {
			name: 'Alpha',
			category: 'Characters',
			categoryDisplayName: 'Characters',
			type: 'Hero',
			aliases: '',
			body: '- **Rank**：Novice',
			relations: [
				// Timeline-bound but explicitly unchecked -> hidden
				{
					label: 'HiddenFriend',
					target: 'Beta',
					scope: { kind: 'timeline', start: 'Tournament', nodeId: 'nd_tour' },
					showOnTimeline: false
				},
				// Chapter-bound and explicitly checked -> maps to Tournament (index 1, linked to Ch03)
				{
					label: 'Rival',
					target: 'Gamma',
					scope: { kind: 'chapter', start: 'Ch03' },
					showOnTimeline: true,
					important: true
				},
				// Volume-bound and explicitly checked -> Vol2 starts at Ch04 -> maps to Final Battle (index 2)
				{
					label: 'Ally',
					target: 'Delta',
					scope: { kind: 'volume', start: 'Vol2' },
					showOnTimeline: true
				},
				// Chapter-bound with default (unchecked) -> hidden
				{
					label: 'DefaultHidden',
					target: 'Epsilon',
					scope: { kind: 'chapter', start: 'Ch03' }
				}
			],
			evolutions: [
				{
					id: 'e1',
					title: '',
					scope: { kind: 'chapter', start: 'Ch03' },
					showOnTimeline: true,
					important: true,
					attributes: [{ key: 'Rank', value: 'Master' }]
				},
				{
					id: 'e2',
					title: '',
					scope: { kind: 'timeline', start: 'Final Battle', nodeId: 'nd_final' },
					attributes: [{ key: 'Rank', value: 'Legend' }]
				},
				// Single state on chapter_range where start chapter (Ch02) has no timeline node,
				// should map to first linked timeline node in range (Ch03 -> Tournament, index 1)
				{
					id: 'e3',
					title: '',
					scope: { kind: 'chapter_range', start: 'Ch02', end: 'Ch04' },
					showOnTimeline: true,
					attributes: [{ key: 'Aura', value: 'Awakened' }]
				}
			],
			isBorrowed: false,
			isSingleFile: false,
			file: mockFile,
			filePath: mockFile.path,
			heading: 'Alpha',
			rawChunk: ''
		};

		const projected = collectTimelineEvolutionCards([{ entry, snapshot }], timelineEntries, ctx);

		// Tournament (index 1): Gamma relation (important) + Rank state evolution (important)
		const tourCards = projected.get(1) ?? [];
		expect(tourCards).toHaveLength(2);
		const tourRel = tourCards.find(c => c.targetTab === 'relations');
		const tourEvo = tourCards.find(c => c.targetTab === 'evolution');
		expect(tourRel?.changes.map(c => c.summary)).toEqual(['Rival：Gamma']);
		expect(tourRel?.important).toBe(true);
		expect(tourRel?.sourceIndices).toEqual([1]);
		expect(tourEvo?.changes.map(c => c.summary)).toEqual([
			'Rank：Novice › Master',
			'Aura：Awakened'
		]);
		expect(tourEvo?.important).toBe(true);
		expect(tourEvo?.sourceIndices).toEqual([0, 2]);

		// Final Battle (index 2): Vol2 Ally relation only (Legend state evolution was unchecked)
		const finalCards = projected.get(2) ?? [];
		expect(finalCards).toHaveLength(1);
		expect(finalCards[0].targetTab).toBe('relations');
		expect(finalCards[0].changes.map(c => c.summary)).toEqual(['Ally：Delta']);
		expect(finalCards[0].sourceIndices).toEqual([2]);
	});

	it('independently controls showOnTimeline for relation start and showRemovedOnTimeline for removedAt', () => {
		const extract = (raw: string) => raw.replace(/^\[\[|\]\]$/g, '');
		const rel = {
			label: 'Mentor',
			target: 'Beta',
			scope: { kind: 'timeline' as const, start: 'Opening Arc', nodeId: 'nd_open' },
			removed: true,
			removedAt: { kind: 'timeline' as const, start: 'Tournament', nodeId: 'nd_tour' },
			showOnTimeline: false,
			showRemovedOnTimeline: true
		};

		const line = formatRelationLine(rel, '[[Beta]]');
		expect(line).not.toContain('<!-- wn-tl:1 -->');
		expect(line).toContain('<!-- wn-end-tl:1 -->');

		const parsed = parseRelationLine(line, extract);
		expect(parsed?.[0]).toMatchObject({
			removed: true,
			showRemovedOnTimeline: true
		});
		expect(parsed?.[0].showOnTimeline).toBeUndefined();

		const mockFile = { path: 'book/Lore/Characters.md', basename: 'Characters' } as TFile;
		const entry: LoreEntry = { file: mockFile, heading: 'Alpha' };
		const timelineEntries: TimelineEntry[] = [
			{ time: 'Opening Arc', nodeId: 'nd_open', description: '', chapter: '', rawBlock: '' },
			{ time: 'Tournament', nodeId: 'nd_tour', description: '', chapter: '', rawBlock: '' }
		];
		const snapshot: LoreSnapshot = {
			name: 'Alpha',
			category: 'Characters',
			categoryDisplayName: 'Characters',
			type: 'Hero',
			aliases: '',
			body: '',
			relations: parsed!,
			evolutions: [],
			isBorrowed: false,
			isSingleFile: false,
			file: mockFile,
			filePath: mockFile.path,
			heading: 'Alpha',
			rawChunk: ''
		};

		const projected = collectTimelineEvolutionCards([{ entry, snapshot }], timelineEntries);
		// Opening Arc (index 0): unchecked -> not shown
		expect(projected.get(0)).toBeUndefined();
		// Tournament (index 1): showRemovedOnTimeline checked -> removal card shown
		expect(projected.get(1)).toHaveLength(1);
		expect(projected.get(1)?.[0].changes).toEqual([{ kind: 'rel_remove', summary: 'Mentor：Beta', target: 'Beta', toValue: 'Mentor' }]);
	});

	it('anchors chapter-bound evolution cards above the specific mid-node event item linked to that chapter', () => {
		const mockFile = { path: 'book/Lore/Characters.md', basename: 'Characters' } as TFile;
		const entry: LoreEntry = { file: mockFile, heading: 'Alpha' };
		const ctx = createMockProgressContext();
		// Node 0 has 3 events: item 0 -> Ch01 (idx 0), item 1 -> Ch02 (idx 1), item 2 -> Ch03 (idx 2)
		ctx.timelineNodes[0].chapterIndices = [0, 1, 2];
		ctx.timelineNodes[0].itemChapterIndices = [[0], [1], [2]];

		const timelineEntries: TimelineEntry[] = [
			{
				time: 'Opening Arc',
				nodeId: 'nd_open',
				description: '',
				chapter: '',
				rawBlock: '',
				items: [
					{ description: 'Event 1', chapter: '[[Ch01]]' },
					{ description: 'Event 2', chapter: '[[Ch02]]' },
					{ description: 'Event 3', chapter: '[[Ch03]]' }
				]
			}
		];

		const snapshot: LoreSnapshot = {
			name: 'Alpha',
			category: 'Characters',
			categoryDisplayName: 'Characters',
			type: 'Hero',
			aliases: '',
			body: '',
			relations: [],
			evolutions: [
				{
					id: 'e-top',
					title: '',
					scope: { kind: 'timeline', start: 'Opening Arc', nodeId: 'nd_open' },
					showOnTimeline: true,
					attributes: [{ key: 'Mood', value: 'Calm' }]
				},
				// Bound to Ch01 (item 0 -> top of node), should merge into the same top card as e-top
				{
					id: 'e-ch01',
					title: '',
					scope: { kind: 'chapter', start: 'Ch01' },
					showOnTimeline: true,
					attributes: [{ key: 'Title', value: 'Scout' }]
				},
				{
					id: 'e-mid',
					title: '',
					scope: { kind: 'chapter', start: 'Ch02' },
					showOnTimeline: true,
					attributes: [{ key: 'Rank', value: 'Adept' }]
				}
			],
			isBorrowed: false,
			isSingleFile: false,
			file: mockFile,
			filePath: mockFile.path,
			heading: 'Alpha',
			rawChunk: ''
		};

		const projected = collectTimelineEvolutionCards([{ entry, snapshot }], timelineEntries, ctx);
		const node0Cards = projected.get(0) ?? [];
		expect(node0Cards).toHaveLength(2);
		const topCard = node0Cards.find(c => c.beforeItemIndex === undefined);
		const midCard = node0Cards.find(c => c.beforeItemIndex === 1);
		expect(topCard?.changes).toEqual([
			{ kind: 'attr_set', summary: 'Mood：Calm', label: 'Mood', toValue: 'Calm' },
			{ kind: 'attr_set', summary: 'Title：Scout', label: 'Title', toValue: 'Scout' }
		]);
		expect(midCard?.changes).toEqual([{ kind: 'attr_set', summary: 'Rank：Adept', label: 'Rank', toValue: 'Adept' }]);
	});

	it('round-trips exit metadata, projects exit cards on timeline, and collects chapter-only appearance markers', () => {
		const exitLine = formatExitLine({
			exited: true,
			scope: { kind: 'chapter', start: 'Ch03' },
			showOnTimeline: true,
			important: true
		});
		expect(exitLine).toContain('<!-- wn-tl:1 -->');
		expect(exitLine).toContain('<!-- wn-important -->');

		const parsedExit = parseExitLine(exitLine);
		expect(parsedExit).toEqual({
			exited: true,
			scope: { kind: 'chapter', start: 'Ch03' },
			showOnTimeline: true,
			important: true
		});

		const mockFile = { path: 'book/Lore/Characters.md', basename: 'Characters' } as TFile;
		const entry: LoreEntry = { file: mockFile, heading: 'Alpha' };
		const ctx = createMockProgressContext();
		const timelineEntries: TimelineEntry[] = [
			{ time: 'Opening Arc', nodeId: 'nd_open', description: '', chapter: '[[Ch01]]', rawBlock: '' },
			{ time: 'Tournament', nodeId: 'nd_tour', description: '', chapter: '[[Ch03]]', rawBlock: '' }
		];

		const snapshot: LoreSnapshot = {
			name: 'Alpha',
			category: 'Characters',
			categoryDisplayName: 'Characters',
			type: 'Hero',
			aliases: '',
			body: '- **Rank**：Novice',
			exit: parsedExit!,
			relations: [
				{ label: 'Ally', target: 'Beta', scope: { kind: 'chapter', start: 'Ch03' } },
				// Timeline-bound relation should NOT appear in chapter-only appearance markers
				{ label: 'Rival', target: 'Gamma', scope: { kind: 'timeline', start: 'Tournament', nodeId: 'nd_tour' } }
			],
			evolutions: [
				{
					id: 'e1',
					title: '',
					scope: { kind: 'chapter', start: 'Ch03' },
					attributes: [{ key: 'Rank', value: 'Master' }]
				},
				{
					id: 'e2',
					title: '',
					scope: { kind: 'timeline', start: 'Tournament', nodeId: 'nd_tour' },
					attributes: [{ key: 'Title', value: 'Champion' }]
				}
			],
			isBorrowed: false,
			isSingleFile: false,
			file: mockFile,
			filePath: mockFile.path,
			heading: 'Alpha',
			rawChunk: ''
		};

		// 1. Timeline projection includes exit card at Tournament (index 1, linked to Ch03)
		const projected = collectTimelineEvolutionCards([{ entry, snapshot }], timelineEntries, ctx);
		const tourCards = projected.get(1) ?? [];
		expect(tourCards).toHaveLength(1);
		expect(tourCards[0]).toMatchObject({
			targetTab: 'base',
			important: true,
			loreName: 'Alpha'
		});

		// 2. Chapter markers only collect direct chapter-bound exit + changes (not timeline-bound entries)
		const markers = collectLoreChapterMarkers(snapshot);
		expect(markers.exited).toBe(true);
		expect(markers.exitScopeLabel).toBeUndefined();
		const ch03Marker = markers.byChapterName.get('ch03');
		expect(ch03Marker?.isExit).toBe(true);
		expect(ch03Marker?.changes).toEqual(['Rank：Novice › Master', 'Ally：Beta']);

		// 2b. Non-chapter exit scopes (volume / timeline) expose exitScopeLabel for detail header display
		const volExitMarkers = collectLoreChapterMarkers({
			body: '',
			relations: [],
			evolutions: [],
			exit: { exited: true, scope: { kind: 'volume', start: 'Vol2' } }
		});
		expect(volExitMarkers.exited).toBe(true);
		expect(volExitMarkers.exitScopeLabel).toContain('Vol2');
		expect(volExitMarkers.byChapterName.size).toBe(0);

		const tlExitMarkers = collectLoreChapterMarkers({
			body: '',
			relations: [],
			evolutions: [],
			exit: { exited: true, scope: { kind: 'timeline', start: 'Final Battle', nodeId: 'nd_final' } }
		});
		expect(tlExitMarkers.exited).toBe(true);
		expect(tlExitMarkers.exitScopeLabel).toContain('Final Battle');
		expect(tlExitMarkers.byChapterName.size).toBe(0);

		const globalExitMarkers = collectLoreChapterMarkers({
			body: '',
			relations: [],
			evolutions: [],
			exit: { exited: true, scope: { kind: 'global' } }
		});
		expect(globalExitMarkers.exited).toBe(true);
		expect(globalExitMarkers.exitScopeLabel).toBeUndefined();

		// 3. Appearance analyzer cancels long-absent warning for exited lore
		const chapters = Array.from({ length: 20 }, (_, i) => ({
			path: `book/Ch${i + 1}.md`,
			basename: `Ch${i + 1}`
		} as TFile));
		const analysis = analyzeLoreAppearances({
			orderedChapters: chapters,
			loreSources: [
				{ name: 'Alpha', entry, exited: true, groupKey: 'chars', groupDisplayName: 'chars' }
			],
			getChapterMentions: (ch) => (ch.basename === 'Ch1' ? [{ name: 'Alpha', count: 2 }] : [])
		});
		expect(analysis.records[0].exited).toBe(true);
		expect(analysis.records[0].isLongAbsent).toBe(false);
	});

	it('round-trips open-ended final-chapter and final-node ranges and keeps them active for future chapters', () => {
		const chRangeScope = { kind: 'chapter_range' as const, start: 'Ch02', openEnd: true };
		const chSuffix = formatScopeSuffix(chRangeScope);
		expect(chSuffix).toContain('Ch02 ~ ');
		const parsedCh = parseScopeSuffix(`境界${chSuffix}`);
		expect(parsedCh.scope).toEqual({ kind: 'chapter_range', start: 'Ch02', openEnd: true });
		expect(parseScopeSuffix('Stage (Chapter: Ch02 ~ Final chapter)').scope).toEqual({
			kind: 'chapter_range',
			start: 'Ch02',
			openEnd: true
		});

		const tlRangeScope = { kind: 'timeline_range' as const, start: 'Tournament', nodeId: 'nd_tour', openEnd: true };
		const tlSuffix = formatScopeSuffix(tlRangeScope);
		expect(tlSuffix).toContain('Tournament ~ ');
		expect(tlSuffix).toContain('<!-- wn-node: nd_tour -->');
		const parsedTl = parseScopeSuffix(`状态${tlSuffix}`);
		expect(parsedTl.scope).toEqual({
			kind: 'timeline_range',
			start: 'Tournament',
			nodeId: 'nd_tour',
			openEnd: true
		});
		expect(parseScopeSuffix('Stage (Timeline: Tournament ~ Final node)<!-- wn-node: nd_tour -->').scope).toEqual({
			kind: 'timeline_range',
			start: 'Tournament',
			nodeId: 'nd_tour',
			openEnd: true
		});

		// Verify open-ended ranges remain effective even after new future chapters are added
		const ctx = createMockProgressContext();
		const chInterval = resolveScopeInterval(chRangeScope, ctx);
		expect(chInterval).toEqual({ startIdx: 1, endIdx: Infinity, isRange: true, bound: true });
		const tlInterval = resolveScopeInterval(tlRangeScope, ctx);
		expect(tlInterval).toEqual({ startIdx: 2, endIdx: Infinity, isRange: true, bound: true });

		// Simulate a newly created future chapter appended at index 5
		ctx.orderedChapters.push({ path: 'book/Vol2/Ch06.md', basename: 'Ch06', volumeName: 'Vol2', index: 5 });
		ctx.chapterIndexByPath.set('book/Vol2/Ch06.md', 5);
		ctx.chapterIndexByName.set('ch06', 5);

		const stateAtFuture = resolveEffectiveLoreState({
			baseBody: '**Rank**：Novice',
			relations: [],
			evolutions: [
				{
					id: 's1',
					title: 'Master',
					scope: chRangeScope,
					attributes: [{ key: 'Rank', value: 'Grandmaster' }]
				}
			],
			mode: 'chapter',
			chapterPath: 'book/Vol2/Ch06.md',
			ctx
		});
		expect(stateAtFuture.effectiveBody).toContain('Grandmaster');
	});

	it('treats timeline nodes without linked chapters as not yet active in latest and chapter views', () => {
		const ctx = createMockProgressContext();
		// Append an unlinked future outline timeline node (no chapterIndices yet)
		const futureNode = {
			index: 3,
			time: 'Future War',
			nodeId: 'nd_future',
			chapterIndices: [] as number[],
			estimatedChapterIndex: 4
		};
		ctx.timelineNodes.push(futureNode);
		ctx.timelineNodeById.set('nd_future', futureNode);
		ctx.timelineNodeByName.set('future war', futureNode);

		const state = resolveEffectiveLoreState({
			baseBody: '**Rank**：Novice',
			relations: [
				// Bound to unlinked future node -> should NOT be active yet
				{ label: 'Enemy', target: 'Beta', scope: { kind: 'timeline', start: 'Future War', nodeId: 'nd_future' } },
				// Global relation with removal at unlinked future node -> should remain active
				{ label: 'Mentor', target: 'Beta', removed: true, removedAt: { kind: 'timeline', start: 'Future War', nodeId: 'nd_future' } },
				// Range starting at linked Opening Arc and ending at unlinked Future War -> should remain active
				{
					label: 'Companion',
					target: 'Gamma',
					scope: { kind: 'timeline_range', start: 'Opening Arc', end: 'Future War', nodeId: 'nd_open', endNodeId: 'nd_future' }
				}
			],
			evolutions: [
				{
					id: 'ev_future',
					title: 'Awakening',
					scope: { kind: 'timeline', start: 'Future War', nodeId: 'nd_future' },
					attributes: [{ key: 'Rank', value: 'Immortal' }]
				}
			],
			mode: 'latest',
			ctx
		});

		expect(state.effectiveBody).toContain('Novice');
		expect(state.effectiveBody).not.toContain('Immortal');
		expect(state.effectiveRelations.map(r => `${r.label}:${r.target}`)).toEqual([
			'Mentor:Beta',
			'Companion:Gamma'
		]);
	});

	it('uses timeline node order as progress coordinate during 0-chapter outline stage', () => {
		const outlineNodes = [
			{ index: 0, time: 'Arc 1', nodeId: 'nd_1', chapterIndices: [] as number[], estimatedChapterIndex: 0 },
			{ index: 1, time: 'Arc 2', nodeId: 'nd_2', chapterIndices: [] as number[], estimatedChapterIndex: 0 },
			{ index: 2, time: 'Arc 3', nodeId: 'nd_3', chapterIndices: [] as number[], estimatedChapterIndex: 0 }
		];
		const outlineCtx: LoreProgressContext = {
			orderedChapters: [],
			chapterIndexByPath: new Map(),
			chapterIndexByName: new Map(),
			volumeBounds: new Map(),
			timelineNodes: outlineNodes,
			timelineNodeById: new Map(outlineNodes.map(n => [n.nodeId, n])),
			timelineNodeByName: new Map(outlineNodes.map(n => [n.time.toLowerCase(), n]))
		};

		const state = resolveEffectiveLoreState({
			baseBody: '**Rank**：Novice',
			relations: [
				// Past single node & expired closed range -> hidden at latest outline node (Arc 3)
				{ label: 'Stranger', target: 'Beta', scope: { kind: 'timeline', start: 'Arc 1', nodeId: 'nd_1' } },
				{ label: 'Ally', target: 'Beta', scope: { kind: 'timeline_range', start: 'Arc 1', end: 'Arc 2', nodeId: 'nd_1', endNodeId: 'nd_2' } },
				// Removed at Arc 2 -> hidden
				{ label: 'Mentor', target: 'Gamma', removed: true, removedAt: { kind: 'timeline', start: 'Arc 2', nodeId: 'nd_2' } },
				// Active at Arc 3: global + open-ended range + latest single node
				{ label: 'Crush', target: 'Beta' },
				{ label: 'Rival', target: 'Beta', scope: { kind: 'timeline_range', start: 'Arc 2', nodeId: 'nd_2', openEnd: true } },
				{ label: 'Duel', target: 'Beta', scope: { kind: 'timeline', start: 'Arc 3', nodeId: 'nd_3' } }
			],
			evolutions: [
				{
					id: 'ev_arc2',
					title: 'Midgame',
					scope: { kind: 'timeline', start: 'Arc 2', nodeId: 'nd_2' },
					attributes: [{ key: 'Rank', value: 'Master' }]
				}
			],
			mode: 'latest',
			ctx: outlineCtx
		});

		expect(state.effectiveBody).toContain('Master');
		expect(state.effectiveRelations.map(r => `${r.label}:${r.target}`)).toEqual([
			'Crush:Beta',
			'Rival:Beta',
			'Duel:Beta'
		]);
	});
});
