import { describe, expect, it, vi } from 'vitest';
import { Text } from '@codemirror/state';
import type { DecorationSet, EditorView } from '@codemirror/view';
import type { App, TFile } from 'obsidian';
import { ForeshadowingStatus } from '../../src/types/foreshadowing';
import type { ChapterReferenceItem, ForeshadowingReferenceItem, ReferenceCluster, TimelineReferenceItem } from '../../src/types/reference';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';

const mockEditorInfoField = vi.hoisted(() => Symbol('editorInfo'));

vi.mock('obsidian', () => ({
	Component: class {},
	TFile: class {},
	MarkdownView: class {},
	editorInfoField: mockEditorInfoField,
	Platform: { isMobile: false }
}));
vi.mock('../../src/ui/LoreHoverPopover', () => ({
	LoreHoverPopover: class {
		static closeForDocument(): void {}
	}
}));
vi.mock('../../src/ui/ChapterReferencePopover', () => ({
	ChapterReferencePopover: class {
		hide(): void {}
	}
}));

import { buildChapterReferenceExtension, buildReferenceClusterAttributes } from '../../src/editor/ChapterReferenceExtension';

const mockSourceFile = { path: 'Book/Source.md' } as TFile;

function makeTimelineItem(overrides: Partial<TimelineReferenceItem> = {}): TimelineReferenceItem {
	return {
		id: 'tl-1',
		type: 'timeline',
		quote: '雨夜初逢',
		description: '主角初次相遇',
		sourceFile: mockSourceFile,
		...overrides
	};
}

function makeForeshadowingItem(overrides: Partial<ForeshadowingReferenceItem> = {}): ForeshadowingReferenceItem {
	return {
		id: 'fs-1',
		type: 'foreshadowing',
		kind: 'creation',
		status: ForeshadowingStatus.Pending,
		tags: [],
		quote: '雨夜初逢',
		description: '埋下旧玉佩线索',
		sourceFile: mockSourceFile,
		...overrides
	};
}

function makeCluster(items: ChapterReferenceItem[], from = 2, to = 6): ReferenceCluster {
	return { from, to, items };
}

describe('buildReferenceClusterAttributes', () => {
	it('emits timeline attributes for a single timeline item and omits empty/unrelated attributes', () => {
		const attrs = buildReferenceClusterAttributes(makeCluster([
			makeTimelineItem({ eventType: '主线', important: false })
		]));

		expect(attrs).toEqual({
			'data-reference-id': '2:6',
			'data-timeline-type': '主线'
		});
	});

	it('emits data-ref-important when important is true and omits whitespace-only eventType', () => {
		const attrs = buildReferenceClusterAttributes(makeCluster([
			makeTimelineItem({ eventType: '   ', important: true })
		]));

		expect(attrs).toEqual({
			'data-reference-id': '2:6',
			'data-ref-important': 'true'
		});
	});

	it('emits foreshadowing creation attributes and omits stageType when absent', () => {
		const attrs = buildReferenceClusterAttributes(makeCluster([
			makeForeshadowingItem({
				kind: 'creation',
				status: ForeshadowingStatus.Pending,
				tags: ['人物', '线索']
			})
		]));

		expect(attrs).toEqual({
			'data-reference-id': '2:6',
			'data-foreshadowing-status': 'pending',
			'data-foreshadowing-kind': 'creation',
			'data-foreshadowing-tags': '人物 线索'
		});
	});

	it('emits foreshadowing recovery final attributes and omits empty tags', () => {
		const attrs = buildReferenceClusterAttributes(makeCluster([
			makeForeshadowingItem({
				kind: 'recovery',
				status: ForeshadowingStatus.Recovered,
				stageType: 'final',
				tags: []
			})
		]));

		expect(attrs).toEqual({
			'data-reference-id': '2:6',
			'data-foreshadowing-status': 'recovered',
			'data-foreshadowing-kind': 'recovery',
			'data-foreshadowing-stage': 'final'
		});
	});

	it('deduplicates and preserves order for multi-item timeline eventTypes', () => {
		const attrs = buildReferenceClusterAttributes(makeCluster([
			makeTimelineItem({ id: 'tl-1', eventType: ' 支线 ', important: false }),
			makeTimelineItem({ id: 'tl-2', eventType: '主线', important: true }),
			makeTimelineItem({ id: 'tl-3', eventType: '支线', important: false }),
			makeTimelineItem({ id: 'tl-4', eventType: '  ', important: false })
		]));

		expect(attrs).toEqual({
			'data-reference-id': '2:6',
			'data-ref-important': 'true',
			'data-timeline-type': '支线 主线'
		});
	});

	it('orders merged foreshadowing statuses by priority so exact recovered does not falsely match mixed pending+recovered', () => {
		const attrs = buildReferenceClusterAttributes(makeCluster([
			makeForeshadowingItem({
				id: 'fs-1',
				kind: 'recovery',
				status: ForeshadowingStatus.Recovered,
				stageType: 'stage',
				tags: [' 道具 ', '线索']
			}),
			makeForeshadowingItem({
				id: 'fs-2',
				kind: 'creation',
				status: ForeshadowingStatus.Pending,
				tags: ['线索', '人物', '   ']
			})
		]));

		expect(attrs).toEqual({
			'data-reference-id': '2:6',
			'data-foreshadowing-status': 'pending recovered',
			'data-foreshadowing-kind': 'creation recovery',
			'data-foreshadowing-stage': 'stage',
			'data-foreshadowing-tags': '道具 线索 人物'
		});
		expect(attrs['data-foreshadowing-status'] === 'recovered').toBe(false);
		expect(attrs['data-foreshadowing-status'].split(' ')).toContain('pending');
	});

	it('combines timeline and foreshadowing attributes on a merged cluster', () => {
		const attrs = buildReferenceClusterAttributes(makeCluster([
			makeTimelineItem({ id: 'tl-1', eventType: '主线', important: false }),
			makeForeshadowingItem({
				id: 'fs-1',
				kind: 'recovery',
				status: ForeshadowingStatus.PartiallyRecovered,
				stageType: 'stage',
				important: true,
				tags: ['关键']
			})
		]));

		expect(attrs).toEqual({
			'data-reference-id': '2:6',
			'data-ref-important': 'true',
			'data-timeline-type': '主线',
			'data-foreshadowing-status': 'partially_recovered',
			'data-foreshadowing-kind': 'recovery',
			'data-foreshadowing-stage': 'stage',
			'data-foreshadowing-tags': '关键'
		});
	});
});

describe('buildChapterReferenceExtension decoration attributes', () => {
	it('attaches class and data-* attributes to rendered Decoration.mark entries', () => {
		const chapterFile = { path: 'Book/Chapter1.md' } as TFile;
		const items: ChapterReferenceItem[] = [
			makeTimelineItem({ id: 'tl-1', quote: '雨夜初逢', eventType: '主线', important: true }),
			makeForeshadowingItem({
				id: 'fs-1',
				quote: '旧玉佩',
				kind: 'recovery',
				status: ForeshadowingStatus.Recovered,
				stageType: 'final',
				tags: ['信物']
			}),
			makeTimelineItem({ id: 'tl-2', quote: '古钟鸣响', eventType: '支线' }),
			makeForeshadowingItem({
				id: 'fs-2',
				quote: '古钟鸣响',
				kind: 'creation',
				status: ForeshadowingStatus.Pending,
				tags: ['谜团']
			})
		];

		const plugin = {
			settings: {
				timeline: { showEditorReferences: true },
				foreshadowing: { showEditorReferences: true },
				proofreading: { enabled: false }
			},
			chapterReferenceService: {
				onRefresh: () => () => {},
				isAnyReferenceEnabled: () => true,
				getReferencesSync: () => items,
				prefetchReferences: async () => {}
			}
		} as unknown as WebNovelAssistantPlugin;

		const extension = buildChapterReferenceExtension({} as App, plugin) as unknown as {
			create(view: EditorView): { decorations: DecorationSet; destroy?(): void };
		};
		const docText = '雨夜初逢时，他摸到了旧玉佩，耳边传来古钟鸣响。';
		const doc = Text.of([docText]);
		const view = {
			state: {
				doc,
				field: (field: unknown) => (field === mockEditorInfoField ? { file: chapterFile } : null)
			},
			visibleRanges: [{ from: 0, to: doc.length }],
			composing: false,
			dom: { ownerDocument: { defaultView: null } },
			dispatch: vi.fn()
		} as unknown as EditorView;

		const instance = extension.create(view);
		try {
			const decorations: Array<{ class: string; attributes: Record<string, string> }> = [];
			const iter = instance.decorations.iter();
			while (iter.value) {
				decorations.push({
					class: iter.value.spec.class as string,
					attributes: iter.value.spec.attributes as Record<string, string>
				});
				iter.next();
			}

			expect(decorations).toEqual([
				{
					class: 'wn-reference-match wn-reference-timeline',
					attributes: {
						'data-reference-id': '0:4',
						'data-ref-important': 'true',
						'data-timeline-type': '主线'
					}
				},
				{
					class: 'wn-reference-match wn-reference-foreshadowing',
					attributes: {
						'data-reference-id': '10:13',
						'data-foreshadowing-status': 'recovered',
						'data-foreshadowing-kind': 'recovery',
						'data-foreshadowing-stage': 'final',
						'data-foreshadowing-tags': '信物'
					}
				},
				{
					class: 'wn-reference-match wn-reference-merged',
					attributes: {
						'data-reference-id': '18:22',
						'data-timeline-type': '支线',
						'data-foreshadowing-status': 'pending',
						'data-foreshadowing-kind': 'creation',
						'data-foreshadowing-tags': '谜团'
					}
				}
			]);
		} finally {
			instance.destroy?.();
		}
	});
});
