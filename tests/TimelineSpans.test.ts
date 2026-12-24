import { describe, it, expect, vi } from 'vitest';
import { Component, type App } from 'obsidian';
import {
	filterTimelineSpans,
	resolveTimelineNodeRefIndex,
	splitTimelineSections,
	type TimelineEntry,
	type TimelineSpan
} from '../src/services/timeline/TimelineModel';
import {
	findTimelineEntryHeadingOffset,
	parseTimelineContent,
	parseTimelinePendingEvents,
	parseTimelineSpans
} from '../src/services/timeline/TimelineParser';
import {
	matchesTimelineEntry,
	serializeTimelineDocument
} from '../src/services/timeline/TimelineSerializer';
import {
	packIntervalTracks,
	resolveSpanVisibleRange,
	resolveVisibleRangeFromIndices
} from '../src/ui/components/timeline/TimelineSpanLayout';
import { renderTrajectoryMode } from '../src/ui/components/TrajectoryBoardRenderer';
import { renderWaterfallSpanGutter } from '../src/ui/components/timeline/TimelineWaterfallSpans';
import { TimelineFormComponent, type TimelineFormContext } from '../src/ui/components/TimelineFormComponent';
import { MockElement } from './mocks/MockElement';

function createMockOwnerComponent(): Component & { unload: () => void } {
	const cleanups: Array<() => void> = [];
	return {
		register: (cb: () => void) => { cleanups.push(cb); },
		unload: () => { while (cleanups.length > 0) cleanups.pop()?.(); }
	} as unknown as Component & { unload: () => void };
}

function createMockContainer(): MockElement {
	const container = new MockElement('div');
	const fakeWin = {
		requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
		cancelAnimationFrame: () => {},
		setTimeout: globalThis.setTimeout.bind(globalThis),
		clearTimeout: globalThis.clearTimeout.bind(globalThis)
	};
	const fakeDoc = {
		defaultView: fakeWin,
		body: { classList: { contains: () => false } }
	};
	const attachDoc = (el: MockElement) => {
		(el as unknown as { ownerDocument: unknown }).ownerDocument = fakeDoc;
		const origCreateEl = el.createEl.bind(el);
		el.createEl = ((...args: Parameters<MockElement['createEl']>) => {
			const child = origCreateEl(...args);
			attachDoc(child);
			return child;
		}) as MockElement['createEl'];
		const origCreateDiv = el.createDiv.bind(el);
		el.createDiv = ((...args: Parameters<MockElement['createDiv']>) => {
			const child = origCreateDiv(...args);
			attachDoc(child);
			return child;
		}) as MockElement['createDiv'];
	};
	attachDoc(container);
	return container;
}

describe('Timeline major event spans and spanning items', () => {
	it('serializes and parses TimelineSpan and item/pending endNode round-trip without interfering with headings', () => {
		const entries: TimelineEntry[] = [
			{
				time: '第一年春',
				nodeId: 'nd_spring',
				type: '主线',
				description: '主角闭关',
				chapter: '第1章',
				rawBlock: '',
				items: [
					{
						description: '主角闭关',
						chapter: '第1章',
						type: '主线',
						lores: ['甲角色'],
						endNode: 'nd_autumn'
					}
				]
			},
			{
				time: '第一年夏',
				nodeId: 'nd_summer',
				type: '支线',
				description: '边关告急',
				chapter: '第2章',
				rawBlock: '',
				items: [
					{ description: '边关告急', chapter: '第2章', type: '支线', lores: ['乙角色'] }
				]
			},
			{
				time: '第一年秋',
				nodeId: 'nd_autumn',
				type: '主线',
				description: '破关而出',
				chapter: '第3章',
				rawBlock: '',
				items: [
					{ description: '破关而出', chapter: '第3章', type: '主线', lores: ['甲角色'] }
				]
			}
		];

		const pendingEvents = [
			{
				id: 'pe_1',
				description: '暗线伏笔持续发酵',
				chapter: '',
				type: '支线',
				lores: ['乙角色'],
				endNode: 'nd_autumn'
			}
		];

		const spans: TimelineSpan[] = [
			{
				id: 'sp_war',
				title: '北方战事',
				description: '贯穿全年春夏秋的核心战役',
				startNode: 'nd_spring',
				endNode: 'nd_autumn',
				type: '主线',
				important: true
			},
			{
				id: 'sp_bg',
				title: '大旱之年',
				startNode: 'nd_summer',
				endNode: 'nd_autumn'
			}
		];

		const md = serializeTimelineDocument(entries, pendingEvents, spans);

		const sections = splitTimelineSections(md);
		expect(sections.pendingStart).toBeGreaterThan(-1);
		expect(sections.spansStart).toBeGreaterThan(-1);
		expect(sections.mainContent).not.toContain('北方战事');
		expect(sections.mainContent).not.toContain('暗线伏笔持续发酵');

		const parsedEntries = parseTimelineContent(md);
		expect(parsedEntries).toHaveLength(3);
		expect(parsedEntries[0].items?.[0].endNode).toBe('nd_autumn');
		expect(parsedEntries[1].items?.[0].endNode).toBeUndefined();

		const parsedPending = parseTimelinePendingEvents(md);
		expect(parsedPending).toHaveLength(1);
		expect(parsedPending[0].endNode).toBe('nd_autumn');

		const parsedSpans = parseTimelineSpans(md);
		expect(parsedSpans).toHaveLength(2);
		const bgSpan = parsedSpans.find(s => s.id === 'sp_bg');
		const warSpan = parsedSpans.find(s => s.id === 'sp_war');
		expect(bgSpan).toMatchObject({
			title: '大旱之年',
			startNode: 'nd_summer',
			endNode: 'nd_autumn'
		});
		expect(warSpan).toMatchObject({
			title: '北方战事',
			description: '贯穿全年春夏秋的核心战役',
			startNode: 'nd_spring',
			endNode: 'nd_autumn',
			type: '主线',
			important: true
		});

		// Heading offset lookup ignores headings inside pending/spans sections
		const secondOffset = findTimelineEntryHeadingOffset(md, 1);
		expect(secondOffset).toBe(md.indexOf('## 第一年夏'));
		expect(resolveTimelineNodeRefIndex(parsedEntries, 'nd_autumn')).toBe(2);
		expect(resolveTimelineNodeRefIndex(parsedEntries, '第一年夏')).toBe(1);
	});

	it('filters spans by type while keeping untyped global spans as background context', () => {
		const spans: TimelineSpan[] = [
			{ id: 'sp1', title: '全局背景', startNode: 'n1', endNode: 'n3' },
			{ id: 'sp2', title: '主线战役', startNode: 'n1', endNode: 'n2', type: '主线' },
			{ id: 'sp3', title: '支线暗查', startNode: 'n2', endNode: 'n3', type: '支线' }
		];

		const byType = filterTimelineSpans(spans, ['主线']);
		expect(byType.map(s => s.id)).toEqual(['sp1', 'sp2']);
	});

	it('retains intermediate and end-node columns spanned by matched multi-node events under lore filter', () => {
		const entries: TimelineEntry[] = [
			{
				time: '第一天',
				nodeId: 'n1',
				description: '事件1',
				chapter: '',
				rawBlock: '',
				items: [{ description: '事件1', chapter: '', type: '主线', lores: ['甲角色'], endNode: 'n2' }]
			},
			{
				time: '第二天',
				nodeId: 'n2',
				description: '事件2',
				chapter: '',
				rawBlock: '',
				items: [{ description: '事件2', chapter: '', type: '主线' }]
			},
			{
				time: '第三天',
				nodeId: 'n3',
				description: '事件4',
				chapter: '',
				rawBlock: '',
				items: [{ description: '事件4', chapter: '', type: '主线', lores: ['甲角色'] }]
			}
		];

		const container = createMockContainer();
		const ownerComponent = createMockOwnerComponent();

		renderTrajectoryMode({
			app: {} as App,
			container: container as unknown as HTMLElement,
			displayEntries: entries,
			allEntries: entries,
			allTypes: ['主线'],
			allLores: ['甲角色'],
			loreFilter: ['甲角色'],
			spans: [{ id: 'sp1', title: '主线大事件', startNode: 'n1', endNode: 'n2', type: '主线' }],
			resolveLinkToFile: () => null,
			ownerComponent,
			laneMode: 'type'
		});

		const timeNodes = container.querySelectorAll('.wn-trajectory-node').map(el => el.textContent);
		expect(timeNodes).toEqual(['第一天', '第二天', '第三天']);
		const spanBar = container.querySelector('.wn-trajectory-span-bar');
		expect(spanBar?.style['--traj-col']).toBe('2 / span 2');
		const spanningCell = container.querySelectorAll('.wn-trajectory-cell').find(el => el.hasClass('is-spanning'));
		expect(spanningCell?.style['--traj-col']).toBe('2 / span 2');

		ownerComponent.unload();
	});

	it('packs overlapping intervals into minimal tracks and clips ranges across filters and reversed order', () => {
		const packed = packIntervalTracks([
			{ start: 0, end: 2, data: 'A' },
			{ start: 1, end: 3, data: 'B' },
			{ start: 3, end: 4, data: 'C' }
		]);
		expect(packed.trackCount).toBe(2);
		const trackByData = new Map(packed.items.map(i => [i.data, i.track]));
		expect(trackByData.get('A')).toBe(0);
		expect(trackByData.get('B')).toBe(1);
		expect(trackByData.get('C')).toBe(0);

		// Reversed display (orig 0 -> pos 2, orig 2 -> pos 0), with orig 1 filtered out
		const visibleMap = new Map<number, number>([
			[0, 2],
			[2, 0]
		]);
		const range = resolveVisibleRangeFromIndices(0, 3, visibleMap);
		expect(range).toEqual({
			startPos: 0,
			endPos: 2,
			clippedStart: true,
			clippedEnd: false
		});

		const entries: TimelineEntry[] = [
			{ time: 'T1', nodeId: 'n1', description: '', chapter: '', rawBlock: '', items: [] },
			{ time: 'T2', nodeId: 'n2', description: '', chapter: '', rawBlock: '', items: [] },
			{ time: 'T3', nodeId: 'n3', description: '', chapter: '', rawBlock: '', items: [] }
		];
		const forwardMap = new Map<number, number>([[1, 0]]);
		expect(resolveSpanVisibleRange('n1', 'n3', entries, forwardMap)).toEqual({
			startPos: 0,
			endPos: 0,
			clippedStart: true,
			clippedEnd: true
		});
	});

	it('renders major event track at the topmost row above time axis and spans multi-column events in swimlanes', () => {
		const entries: TimelineEntry[] = [
			{
				time: 'T1',
				nodeId: 'n1',
				description: '长期闭关',
				chapter: '',
				rawBlock: '',
				items: [
					{ description: '长期闭关', chapter: '', type: '主线', lores: ['甲角色'], endNode: 'n3' },
					{ description: '单点触发', chapter: '', type: '支线', lores: ['甲角色'] }
				]
			},
			{
				time: 'T2',
				nodeId: 'n2',
				description: '中途插曲',
				chapter: '',
				rawBlock: '',
				items: [
					{ description: '中途插曲', chapter: '', type: '支线', lores: ['甲角色'] }
				]
			},
			{
				time: 'T3',
				nodeId: 'n3',
				description: '出关收尾',
				chapter: '',
				rawBlock: '',
				items: [
					{ description: '出关收尾', chapter: '', type: '主线', lores: ['甲角色'] }
				]
			}
		];

		const spans: TimelineSpan[] = [
			{ id: 'sp1', title: '全域大事件', description: '贯穿整卷的背景说明', startNode: 'n1', endNode: 'n3', type: '主线' }
		];

		const container = createMockContainer();
		const ownerComponent = createMockOwnerComponent();

		renderTrajectoryMode({
			app: {} as App,
			container: container as unknown as HTMLElement,
			displayEntries: entries,
			allEntries: entries,
			allTypes: ['主线', '支线'],
			allLores: ['甲角色'],
			spans,
			resolveLinkToFile: () => null,
			ownerComponent,
			laneMode: 'lore',
			onEditSpan: () => {}
		});

		const laneHeaders = container.querySelectorAll('.wn-trajectory-lane-header');
		const spanHeader = laneHeaders.find(el => el.hasClass('is-span'));
		const timeHeader = laneHeaders.find(el => el.hasClass('is-time'));
		const spanBar = container.querySelector('.wn-trajectory-span-bar');
		expect(spanHeader).toBeTruthy();
		expect(timeHeader).toBeTruthy();
		expect(spanBar).toBeTruthy();
		// Topmost row is major events (row 1), followed by divider (row 2), then time axis (row 3)
		expect(spanHeader?.style['--traj-row']).toBe('1');
		expect(timeHeader?.style['--traj-row']).toBe('3');
		expect(spanBar?.style['--traj-col']).toBe('2 / span 3');
		expect(spanBar?.querySelector('.wn-trajectory-span-desc')?.textContent).toBe('贯穿整卷的背景说明');

		// Swimlane spanning card occupies 3 columns above point cards (without redundant badge)
		const spanningCell = container.querySelectorAll('.wn-trajectory-cell').find(el => el.hasClass('is-spanning'));
		expect(spanningCell).toBeTruthy();
		expect(spanningCell?.style['--traj-col']).toBe('2 / span 3');
		expect(spanningCell?.querySelector('.wn-trajectory-end-node-badge')).toBeNull();

		ownerComponent.unload();
	});

	it('backfills uncovered columns on spanning rows and spans free height in trajectory swimlanes', () => {
		// Case 1: Single span [0, 1] + uncovered point card at col 2 -> lane stays 1 row, both on row 3
		const singleRowEntries: TimelineEntry[] = [
			{
				time: 'T1',
				nodeId: 'n1',
				description: '跨节点事件',
				chapter: '',
				rawBlock: '',
				items: [{ description: '跨节点事件', chapter: '', type: '主线', lores: ['甲角色'], endNode: 'n2' }]
			},
			{ time: 'T2', nodeId: 'n2', description: '', chapter: '', rawBlock: '', items: [] },
			{
				time: 'T3',
				nodeId: 'n3',
				description: '普通事件',
				chapter: '',
				rawBlock: '',
				items: [{ description: '普通事件', chapter: '', type: '主线', lores: ['甲角色'] }]
			}
		];

		const container1 = createMockContainer();
		const owner1 = createMockOwnerComponent();
		renderTrajectoryMode({
			app: {} as App,
			container: container1 as unknown as HTMLElement,
			displayEntries: singleRowEntries,
			allEntries: singleRowEntries,
			allTypes: ['主线'],
			allLores: ['甲角色'],
			resolveLinkToFile: () => null,
			ownerComponent: owner1,
			laneMode: 'lore'
		});

		// Row 1: time axis, Row 2: divider, Row 3: swimlane (only 1 row needed)
		const laneHeader1 = container1.querySelectorAll('.wn-trajectory-lane-header').find(el => el.hasClass('is-lore'));
		expect(laneHeader1?.style['--traj-row']).toBe('3');
		const loreCells1 = container1.querySelectorAll('.wn-trajectory-cell').filter(el => el.hasClass('is-lore'));
		const spanCell1 = loreCells1.find(el => el.hasClass('is-spanning'));
		const pointCell1 = loreCells1.find(el => !el.hasClass('is-spanning'));
		expect(spanCell1?.style['--traj-row']).toBe('3');
		expect(spanCell1?.style['--traj-col']).toBe('2 / span 2');
		expect(pointCell1?.style['--traj-row']).toBe('3');
		expect(pointCell1?.style['--traj-col']).toBe('4');
		owner1.unload();

		// Case 2: Staggered spans [0, 2] (track 0) and [1, 3] (track 1), with point cards in col 0, col 3, col 4
		const staggeredEntries: TimelineEntry[] = [
			{
				time: 'T1',
				nodeId: 'n1',
				description: '跨度A',
				chapter: '',
				rawBlock: '',
				items: [
					{ description: '跨度A', chapter: '', type: '主线', lores: ['甲角色'], endNode: 'n3' },
					{ description: '列0单点', chapter: '', type: '主线', lores: ['甲角色'] }
				]
			},
			{
				time: 'T2',
				nodeId: 'n2',
				description: '跨度B',
				chapter: '',
				rawBlock: '',
				items: [{ description: '跨度B', chapter: '', type: '主线', lores: ['甲角色'], endNode: 'n4' }]
			},
			{ time: 'T3', nodeId: 'n3', description: '', chapter: '', rawBlock: '', items: [] },
			{
				time: 'T4',
				nodeId: 'n4',
				description: '列3单点',
				chapter: '',
				rawBlock: '',
				items: [{ description: '列3单点', chapter: '', type: '主线', lores: ['甲角色'] }]
			},
			{
				time: 'T5',
				nodeId: 'n5',
				description: '列4单点',
				chapter: '',
				rawBlock: '',
				items: [{ description: '列4单点', chapter: '', type: '主线', lores: ['甲角色'] }]
			}
		];

		const container2 = createMockContainer();
		const owner2 = createMockOwnerComponent();
		renderTrajectoryMode({
			app: {} as App,
			container: container2 as unknown as HTMLElement,
			displayEntries: staggeredEntries,
			allEntries: staggeredEntries,
			allTypes: ['主线'],
			allLores: ['甲角色'],
			resolveLinkToFile: () => null,
			ownerComponent: owner2,
			laneMode: 'lore'
		});

		// Total lane rows = 2 (rows 3 and 4)
		const laneHeader2 = container2.querySelectorAll('.wn-trajectory-lane-header').find(el => el.hasClass('is-lore'));
		expect(laneHeader2?.style['--traj-row']).toBe('3 / span 2');
		const pointCells2 = container2.querySelectorAll('.wn-trajectory-cell').filter(el => el.hasClass('is-lore') && !el.hasClass('is-spanning'));
		const rowByCol2 = new Map(pointCells2.map(cell => [cell.style['--traj-col'], cell.style['--traj-row']]));
		// Col 0 (grid col 2): track 0 occupied by Span A, track 1 free -> row 4
		expect(rowByCol2.get('2')).toBe('4');
		// Col 3 (grid col 5): track 0 free above Span B on track 1 -> row 3 (span 1)
		expect(rowByCol2.get('5')).toBe('3');
		// Col 4 (grid col 6): completely uncovered -> starts at row 3 and spans both lane rows
		expect(rowByCol2.get('6')).toBe('3 / span 2');
		owner2.unload();
	});

	it('renders waterfall left span gutter for both major spans and spanning event items', () => {
		const entries: TimelineEntry[] = [
			{
				time: 'T1',
				nodeId: 'n1',
				description: '持续行动',
				chapter: '',
				rawBlock: '',
				items: [{ description: '持续行动', chapter: '', endNode: 'n3' }]
			},
			{ time: 'T2', nodeId: 'n2', description: '中段', chapter: '', rawBlock: '', items: [] },
			{ time: 'T3', nodeId: 'n3', description: '终段', chapter: '', rawBlock: '', items: [] }
		];

		const mainCol = createMockContainer();
		const nodeEls = new Map<number, HTMLElement>();
		entries.forEach((_, idx) => {
			const node = mainCol.createDiv('wn-timeline-node');
			nodeEls.set(idx, node as unknown as HTMLElement);
		});

		const ownerComponent = createMockOwnerComponent();

		renderWaterfallSpanGutter({
			mainCol: mainCol as unknown as HTMLElement,
			ownerComponent,
			allEntries: entries,
			displayPositionByEntryIndex: new Map([[0, 0], [1, 1], [2, 2]]),
			nodeElByDisplayPos: nodeEls,
			spans: [{ id: 'sp1', title: '主线战役', startNode: 'n1', endNode: 'n3' }],
			spanningItems: [{
				entry: entries[0],
				entryIndex: 0,
				item: entries[0].items![0],
				itemIndex: 0,
				type: ''
			}],
			getTypeColor: () => ''
		});

		expect(mainCol.hasClass('has-span-gutter')).toBe(true);
		const rails = mainCol.querySelectorAll('.wn-timeline-span-rail');
		const majorRails = rails.filter(el => el.hasClass('is-major'));
		const itemSpanRails = rails.filter(el => el.hasClass('is-item-span'));
		expect(majorRails).toHaveLength(1);
		expect(itemSpanRails).toHaveLength(1);

		for (const rail of [...majorRails, ...itemSpanRails]) {
			const children = rail.children;
			expect(children).toHaveLength(5);
			expect(children[0].hasClass('wn-timeline-span-rail-cap')).toBe(true);
			expect(children[0].hasClass('is-start')).toBe(true);
			expect(children[1].hasClass('wn-timeline-span-rail-line')).toBe(true);
			expect(children[1].hasClass('is-before-label')).toBe(true);
			expect(children[2].hasClass('wn-timeline-span-rail-label')).toBe(true);
			expect(children[3].hasClass('wn-timeline-span-rail-line')).toBe(true);
			expect(children[3].hasClass('is-after-label')).toBe(true);
			expect(children[4].hasClass('wn-timeline-span-rail-cap')).toBe(true);
			expect(children[4].hasClass('is-end')).toBe(true);
		}

		ownerComponent.unload();
	});

	it('renders end-node selector in TimelineFormComponent and submits selected endNode', async () => {
		const container = createMockContainer();
		const onSubmit = vi.fn();
		const context = {
			settings: {
				timeline: { defaultTypes: ['主线'] }
			},
			getTrackedMarkdownFiles: () => []
		} as unknown as TimelineFormContext;

		const form = new TimelineFormComponent({
			container: container as unknown as HTMLElement,
			app: { vault: { getMarkdownFiles: () => [] }, metadataCache: {} } as unknown as App,
			context,
			folderPath: '',
			initialEntry: { time: 'T1', description: '持续事件', chapter: '' },
			typeOptions: ['主线'],
			endNodeOptions: [
				{ ref: 'n1', label: 'T1' },
				{ ref: 'n2', label: 'T2' }
			],
			onCancel: vi.fn(),
			onSubmit
		});

		form.render();
		const endSelect = container.querySelector('.wn-timeline-end-node-select');
		expect(endSelect).toBeTruthy();
		const endInput = endSelect?.querySelector('.wn-searchable-select-input');
		endInput?.dispatchEvent('focus');
		const endOpt = endSelect
			?.querySelectorAll('.wn-searchable-select-option')
			.find(opt => opt.getAttribute('data-option-value') === 'n2');
		expect(endOpt).toBeDefined();
		endOpt?.click();

		const saveBtn = container.querySelector('.mod-cta') as unknown as { onclick?: () => void } | null;
		expect(saveBtn).toBeTruthy();
		saveBtn?.onclick?.();
		await Promise.resolve();

		expect(onSubmit).toHaveBeenCalledTimes(1);
		const submitted = onSubmit.mock.calls[0][0] as TimelineEntry;
		expect(submitted.items?.[0].endNode).toBe('n2');
	});

	it('matches identical timePending entries without nodeId deterministically', () => {
		const a: TimelineEntry = {
			time: '',
			timePending: true,
			type: '',
			description: '待定事件',
			chapter: '',
			rawBlock: '',
			items: [{ description: '待定事件', chapter: '' }]
		};
		const b: TimelineEntry = {
			...a,
			items: [{ description: '待定事件', chapter: '' }]
		};
		expect(matchesTimelineEntry(a, b)).toBe(true);
	});
});
