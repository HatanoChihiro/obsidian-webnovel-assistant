import { describe, expect, it, vi } from 'vitest';
import { EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { App, TFile } from 'obsidian';
import { buildCharacterHoverExtension, type CharacterHoverPlugin } from '../src/editor/CharacterHoverExtension';
import { compileReferencePlan, matchChapterReferences } from '../src/services/ChapterReferenceService';
import { buildChapterReferenceExtension } from '../src/editor/ChapterReferenceExtension';
import { buildProofreadingExtension } from '../src/editor/ProofreadingExtension';
import type { ChapterReferenceItem } from '../src/types/reference';
import type { WebNovelAssistantPlugin } from '../src/types/plugin';
import { ForeshadowingStatus } from '../src/types/foreshadowing';

vi.mock('obsidian', () => ({ Component: class {}, TFile: class {}, MarkdownView: class {}, editorInfoField: Symbol('editorInfo'), Platform: { isMobile: false } }));
const loreHoverMock = vi.fn();
const closeLoreMock = vi.fn();
const referencePopoverMock = vi.hoisted(() => ({ open: vi.fn(), hide: vi.fn() }));
vi.mock('../src/ui/LoreHoverPopover', () => ({
	LoreHoverPopover: class {
		static closeAll(): void {}
		static closeForDocument(document: Document): void { closeLoreMock(document); }
		constructor(...args: unknown[]) {
			loreHoverMock(...args);
		}
	}
}));
vi.mock('../src/ui/ChapterReferencePopover', () => ({ ChapterReferencePopover: class {
	constructor(...args: unknown[]) { referencePopoverMock.open(...args); }
	hide(): void { referencePopoverMock.hide(); }
} }));

it.each(['before', 'after'])('keeps inline WNA marks inside a dialogue registered %s them', position => {
	const app = {} as App;
	const plugin = {} as WebNovelAssistantPlugin;
	const marks = [
		[buildCharacterHoverExtension(app, plugin), 'character'],
		[buildProofreadingExtension(app, plugin), 'proofreading'],
		[buildChapterReferenceExtension(app, plugin), 'chapter-reference']
	] as const;
	const makeDecoration = (className: string, from: number, to: number) =>
		Decoration.set([Decoration.mark({ class: className }).range(from, to)]);
	const instances = new Map(marks.map(([extension, className]) =>
		[extension, { decorations: makeDecoration(className, 1, 4) }]));
	const view = { plugin: (extension: Extension) => instances.get(extension) } as unknown as EditorView;
	const dialogue = EditorView.decorations.of(() => makeDecoration('dialogue', 0, 7));
	const wna = marks.map(([extension]) => extension);
	const state = EditorState.create({
		doc: '“虚构对话。”',
		extensions: position === 'before' ? [dialogue, ...wna] : [...wna, dialogue]
	});
	const decorationOrder = state.facet(EditorView.decorations).map(source => {
		const set = typeof source === 'function' ? source(view) : source;
		return set.iter().value?.spec.class;
	});
	expect(decorationOrder).toEqual(['character', 'proofreading', 'chapter-reference', 'dialogue']);
});

describe('character highlight cache', () => {
	it('does not repeatedly compare long quote suffixes when compiling the match plan', () => {
		const quote = 'a'.repeat(2000) + 'b';
		let comparedCharacters = 0;
		const original = String.prototype.startsWith;
		const startsWith = vi.spyOn(String.prototype, 'startsWith').mockImplementation(function (this: string, value: string, position?: number) {
			if (String(this) === quote && (comparedCharacters += value.length) > quote.length * 4) {
				throw new Error('Quote plan compilation exceeded a linear prefix comparison budget');
			}
			return original.call(this, value, position);
		});
		try {
			expect(compileReferencePlan([{ id: 'record', type: 'timeline', quote, description: '', sourceFile: { path: 'Book/Timeline.md' } as TFile }]).entries).toHaveLength(1);
		} finally {
			startsWith.mockRestore();
		}
	});

	it.each([0, 150000, 299000])('bounds quote search to the visible neighborhood at offset %i', from => {
		const text = 'fictional-text '.repeat(22000);
		const references: ChapterReferenceItem[] = Array.from({ length: 100 }, (_, index) => ({
			id: String(index), type: 'timeline', quote: 'missingQuote' + index,
			description: '', sourceFile: { path: 'Book/Timeline.md' } as TFile,
		}));
		const originalExec = RegExp.prototype.exec;
		const originalIndexOf = String.prototype.indexOf;
		const exec = vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, value: string) {
			if (this.source.includes('missingQuote') && value.length > 5000) throw new Error('Quote regex searched beyond the visible neighborhood');
			return originalExec.call(this, value);
		});
		const indexOf = vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, value: string, position?: number) {
			if (value.includes('missingQuote') && String(this).length > 5000) throw new Error('Quote search searched beyond the visible neighborhood');
			return originalIndexOf.call(this, value, position);
		});
		try {
			expect(matchChapterReferences(text, references, [{ from, to: from + 800 }])).toEqual([]);
		} finally {
			exec.mockRestore();
			indexOf.mockRestore();
		}
	});

	it('matches complete multiline and repeated quotes, merges overlaps and ignores edited originals', () => {
		const file = { path: 'Book/Timeline.md' } as TFile;
		const references: ChapterReferenceItem[] = [
			{ id: 'a', type: 'timeline', quote: 'alpha beta', description: 'First event', sourceFile: file },
			{ id: 'b', type: 'timeline', quote: 'beta gamma', description: 'Second event', sourceFile: file },
			{ id: 'c', type: 'foreshadowing', kind: 'creation', status: ForeshadowingStatus.Pending, tags: [], quote: 'alpha beta', description: 'A clue', sourceFile: file },
			{ id: 'empty', type: 'timeline', quote: ' ', description: '', sourceFile: file }
		];
		const text = 'alpha\n  beta gamma\nalpha beta';
		const clusters = matchChapterReferences(text, references);
		expect(clusters).toHaveLength(2);
		expect(clusters[0]).toMatchObject({ from: 0, to: 18 });
		expect(clusters[0].items.map(item => item.id)).toEqual(['a', 'c', 'b']);
		expect(clusters[1].items.map(item => item.id)).toEqual(['a', 'c']);
		expect(matchChapterReferences('alpha changed beta', references)).toEqual([]);
		expect(matchChapterReferences('a.b[x]', [{ ...references[0], quote: 'a.b[x]' }])).toHaveLength(1);
	});

	it('preserves crossing matches through long whitespace and repeated quote alignment', () => {
		const sourceFile = { path: 'Book/Timeline.md' } as TFile;
		const quote: ChapterReferenceItem = { id: 'spaced', type: 'timeline', quote: 'start end', description: '', sourceFile };
		const spaced = 'prefix start' + '\n '.repeat(6000) + 'end suffix';
		expect(matchChapterReferences(spaced, [quote], [{ from: 6000, to: 6010 }])).toMatchObject([{ from: 7, to: 12015 }]);
		const repeated = { ...quote, quote: 'aaa' };
		expect(matchChapterReferences('a'.repeat(100000), [repeated], [{ from: 99997, to: 99998 }]))
			.toMatchObject([{ from: 99996, to: 99999 }]);
	});

	it('does not repeatedly flatten an unchanged document while scrolling', () => {
		const file = { path: 'Book/chapter.md' } as TFile;
		const references: ChapterReferenceItem[] = [{ id: 'record', type: 'timeline', quote: 'quote', description: '', sourceFile: file }];
		const service = { onRefresh: () => vi.fn(), isAnyReferenceEnabled: () => true, getReferencesSync: () => references };
		const extension = buildChapterReferenceExtension({ workspace: {} } as App, { chapterReferenceService: service } as unknown as WebNovelAssistantPlugin) as unknown as {
			create(view: EditorView): { update(update: ViewUpdate): void; destroy(): void };
		};
		const doc = EditorState.create({ doc: 'fictional quote '.repeat(2000) }).doc;
		const flatten = vi.spyOn(doc, 'toString');
		const viewData = { state: { doc, field: () => ({ file }) }, visibleRanges: [{ from: 0, to: 500 }], dispatch: vi.fn() };
		const view = viewData as unknown as EditorView;
		const instance = extension.create(view);
		try {
			for (let index = 1; index <= 20; index++) {
				viewData.visibleRanges = [{ from: index * 100, to: index * 100 + 500 }];
				instance.update({ view, transactions: [], viewportChanged: true } as unknown as ViewUpdate);
			}
			expect(flatten.mock.calls.length).toBe(0);
		} finally {
			instance.destroy();
			flatten.mockRestore();
		}
	});

	it('renders long cross-viewport references without refetching during typing, and clears on disable', () => {
		const file = { path: 'Book/chapter.md' } as TFile;
		const quote = 'Q'.repeat(2500);
		const text = 'prefix ' + quote + ' suffix';
		let enabled = true;
		let refresh: (() => void) | undefined;
		const unsubscribe = vi.fn();
		const service = {
			onRefresh: vi.fn((callback: () => void) => { refresh = callback; return unsubscribe; }),
			isAnyReferenceEnabled: () => enabled,
			getReferencesSync: vi.fn(() => [{ id: 'long', type: 'timeline', quote, description: 'Long quote', sourceFile: file }]),
			prefetchReferences: vi.fn()
		};
		const plugin = { chapterReferenceService: service } as unknown as WebNovelAssistantPlugin;
		const extension = buildChapterReferenceExtension({ workspace: {} } as App, plugin) as unknown as {
			create(view: EditorView): { decorations: DecorationSet; lastDoc: unknown; quotePlan: unknown; update(update: ViewUpdate): void; destroy(): void };
		};
		let instance: ReturnType<typeof extension.create>;
		const view = {
			state: { doc: EditorState.create({ doc: text }).doc, field: () => ({ file }) },
			visibleRanges: [{ from: 1000, to: 1100 }],
			dispatch: vi.fn((spec: { effects: import('@codemirror/state').StateEffect<null> }) => {
				instance.update({ view, transactions: [{ effects: [spec.effects] }] } as unknown as ViewUpdate);
			})
		} as unknown as EditorView;
		instance = extension.create(view);
		expect(instance.lastDoc).not.toBeNull();
		expect(instance.quotePlan).not.toBeNull();
		let count = 0;
		instance.decorations.between(1000, 1100, (from, to) => { count++; expect(from).toBe(7); expect(to).toBe(2507); });
		expect(count).toBe(1);
		for (let i = 0; i < 20; i++) instance.update({ view, transactions: [], docChanged: true } as unknown as ViewUpdate);
		expect(service.prefetchReferences).not.toHaveBeenCalled();
		enabled = false;
		refresh!();
		expect(instance.decorations.size).toBe(0);
		expect(instance.lastDoc).toBeNull();
		expect(instance.quotePlan).toBeNull();
		enabled = true;
		refresh!();
		expect(instance.lastDoc).not.toBeNull();
		instance.destroy();
		expect(instance.lastDoc).toBeNull();
		expect(instance.quotePlan).toBeNull();
		expect(unsubscribe).toHaveBeenCalledOnce();
	});

	it('ignores a late prefetch after the editor is destroyed', async () => {
		const file = { path: 'Book/chapter.md' } as TFile;
		let resolve!: () => void;
		const service = { onRefresh: () => vi.fn(), isAnyReferenceEnabled: () => true, getReferencesSync: () => null,
			prefetchReferences: vi.fn(() => new Promise<void>(done => { resolve = done; })) };
		const extension = buildChapterReferenceExtension({ workspace: {} } as App, { chapterReferenceService: service } as unknown as WebNovelAssistantPlugin) as unknown as {
			create(view: EditorView): { destroy(): void };
		};
		const view = { state: { doc: EditorState.create({ doc: 'quote' }).doc, field: () => ({ file }) }, visibleRanges: [{ from: 0, to: 5 }], dispatch: vi.fn() } as unknown as EditorView;
		const instance = extension.create(view);
		instance.destroy();
		resolve();
		await Promise.resolve();
		expect(view.dispatch).not.toHaveBeenCalled();
	});
	it('refreshes same-size names and book context while reusing names during typing', () => {
		let names = ['OldName'];
		const file = { path: 'Book/chapter.md' } as TFile;
		const manager = {
			cacheVersion: 1,
			getBookPathForFile: vi.fn(() => file.path.split('/')[0]),
			getCharactersForBook: vi.fn(() => names)
		};
		const extension = buildCharacterHoverExtension({ workspace: {} } as App,
			{ characterManager: manager } as unknown as CharacterHoverPlugin) as unknown as {
			create(view: EditorView): { decorations: DecorationSet; update(update: ViewUpdate): void };
		};
		const text = 'OldName NewName Other';
		const view = {
			state: { doc: EditorState.create({ doc: text }).doc, field: () => ({ file }) },
			visibleRanges: [{ from: 0, to: text.length }]
		} as unknown as EditorView;
		const instance = extension.create(view);
		const matches = () => {
			const result: string[] = [];
			instance.decorations.between(0, text.length, (_from, _to, decoration) => {
				result.push(decoration.spec.attributes['data-character'] as string);
			});
			return result;
		};
		expect(matches()).toEqual(['OldName']);
		names = ['NewName'];
		manager.cacheVersion++;
		instance.update({ view } as ViewUpdate);
		expect(matches()).toEqual(['NewName']);
		for (let i = 0; i < 60; i++) instance.update({ view, docChanged: true } as ViewUpdate);
		expect(manager.getCharactersForBook).toHaveBeenCalledTimes(2);
		names = ['Other'];
		file.path = 'OtherBook/chapter.md';
		instance.update({ view } as ViewUpdate);
		expect(matches()).toEqual(['Other']);
		names = [];
		manager.cacheVersion++;
		instance.update({ view } as ViewUpdate);
		expect(matches()).toEqual([]);
		instance.update({ view, viewportChanged: true } as ViewUpdate);
		expect(manager.getCharactersForBook).toHaveBeenCalledTimes(4);
	});

	it('prioritizes lore hover and click on a lore name inside a reference match', () => {
		loreHoverMock.mockClear();
		const file = { path: 'Book/chapter.md' } as TFile;
		const manager = {
			cacheVersion: 1,
			getBookPathForFile: vi.fn(() => 'Book'),
			getCharactersForBook: vi.fn(() => ['Hero']),
			getCharacterFile: vi.fn(() => ({ name: 'Hero' }))
		};
		const plugin = {
			characterManager: manager,
			settings: { enableLorePopover: true, lorePopoverCollapse: false }
		} as unknown as CharacterHoverPlugin;

		const extension = buildCharacterHoverExtension({ workspace: {} } as App, plugin) as unknown as {
			domEventHandlers: {
				mouseover(e: unknown, view: unknown): void;
				click(e: unknown, view: unknown): void;
				touchstart(e: unknown, view: unknown): void;
				touchend(e: unknown, view: unknown): void;
			};
		};

		// 1. Target inside .wn-reference-match
		const refElement = {
			closest: vi.fn((sel: string) => sel === '.wn-character-match' ? refElement : sel === '.wn-reference-match' ? {} : null),
			getAttribute: vi.fn((attr: string) => attr === 'data-character' ? 'Hero' : 'Book')
		};
		extension.domEventHandlers.mouseover({ target: refElement } as never, {} as never);
		extension.domEventHandlers.click({ target: refElement } as never, {} as never);
		expect(loreHoverMock).toHaveBeenCalledTimes(2);
		const view = {};
		extension.domEventHandlers.touchstart({ target: refElement, touches: [{ clientX: 10, clientY: 10 }] }, view);
		extension.domEventHandlers.touchend({ target: refElement, changedTouches: [{ clientX: 10, clientY: 10 }] }, view);
		expect(loreHoverMock).toHaveBeenCalledTimes(3);

		// 2. Target outside .wn-reference-match
		const normalElement = {
			closest: vi.fn((sel: string) => sel === '.wn-character-match' ? normalElement : null),
			getAttribute: vi.fn((attr: string) => attr === 'data-character' ? 'Hero' : 'Book')
		};
		extension.domEventHandlers.mouseover({ target: normalElement } as never, {} as never);
		expect(loreHoverMock).toHaveBeenCalledTimes(4);
	});

	it.each(['timeline', 'foreshadowing'] as const)('gives lore names priority over %s, while preserving reference access elsewhere and with lore disabled', type => {
		referencePopoverMock.open.mockClear();
		referencePopoverMock.hide.mockClear();
		closeLoreMock.mockClear();
		const file = { path: 'Book/chapter.md' } as TFile;
		const text = 'Hero found a clue';
		const item: ChapterReferenceItem = type === 'timeline'
			? { id: 'event', type, quote: text, description: 'An event', sourceFile: file }
			: { id: 'clue', type, quote: text, description: 'A clue', sourceFile: file, kind: 'creation', status: ForeshadowingStatus.Pending, tags: [] };
		const settings = { enableLorePopover: true };
		const service = { onRefresh: () => vi.fn(), isAnyReferenceEnabled: () => true, getReferencesSync: () => [item] };
		const extension = buildChapterReferenceExtension({ workspace: {} } as App, { settings, chapterReferenceService: service } as unknown as WebNovelAssistantPlugin) as unknown as {
			create(view: EditorView): { destroy(): void };
			domEventHandlers: {
				mouseover(event: unknown, view: EditorView): void;
				click(event: unknown, view: EditorView): void;
				touchstart(event: unknown, view: EditorView): void;
				touchmove(event: unknown, view: EditorView): void;
				touchend(event: unknown, view: EditorView): void;
			};
		};
		let instance: ReturnType<typeof extension.create>;
		const view = { state: { doc: EditorState.create({ doc: text }).doc, field: () => ({ file }) },
			visibleRanges: [{ from: 0, to: text.length }], plugin: () => instance } as unknown as EditorView;
		instance = extension.create(view);
		const ownerDocument = { getSelection: () => ({ isCollapsed: true }) };
		const referenceTarget = { ownerDocument, getAttribute: () => `0:${text.length}`,
			closest: (selector: string): unknown => selector === '.wn-reference-match' ? referenceTarget : null };
		const loreTarget = { ownerDocument,
			closest: (selector: string): unknown => selector === '.wn-character-match' ? loreTarget : selector === '.wn-reference-match' ? referenceTarget : null };
		extension.domEventHandlers.mouseover({ target: referenceTarget }, view);
		expect(referencePopoverMock.open).toHaveBeenCalledTimes(1);
		extension.domEventHandlers.mouseover({ target: loreTarget }, view);
		expect(referencePopoverMock.hide).toHaveBeenCalledTimes(1);
		extension.domEventHandlers.click({ target: loreTarget, detail: 1 }, view);
		expect(referencePopoverMock.open).toHaveBeenCalledTimes(1);
		expect(closeLoreMock).toHaveBeenCalledTimes(1);
		settings.enableLorePopover = false;
		extension.domEventHandlers.click({ target: loreTarget, detail: 1 }, view);
		expect(referencePopoverMock.open).toHaveBeenCalledTimes(2);
		const touch = { clientX: 10, clientY: 10 };
		settings.enableLorePopover = true;
		extension.domEventHandlers.touchstart({ target: loreTarget, touches: [touch] }, view);
		extension.domEventHandlers.touchend({ target: loreTarget, changedTouches: [touch] }, view);
		expect(referencePopoverMock.open).toHaveBeenCalledTimes(2);
		expect(referencePopoverMock.hide).toHaveBeenCalledTimes(2);
		settings.enableLorePopover = false;
		extension.domEventHandlers.touchstart({ target: loreTarget, touches: [touch] }, view);
		extension.domEventHandlers.touchend({ target: loreTarget, changedTouches: [touch] }, view);
		expect(referencePopoverMock.open).toHaveBeenCalledTimes(3);
		extension.domEventHandlers.touchstart({ target: referenceTarget, touches: [touch] }, view);
		extension.domEventHandlers.touchmove({ touches: [{ clientX: 50, clientY: 10 }] }, view);
		extension.domEventHandlers.touchend({ target: referenceTarget, changedTouches: [touch] }, view);
		expect(referencePopoverMock.open).toHaveBeenCalledTimes(3);
		instance.destroy();
	});

	it.each(['timeline', 'foreshadowing'] as const)('gives proofreading priority inside %s references', type => {
		referencePopoverMock.open.mockClear();
		referencePopoverMock.hide.mockClear();
		const file = { path: 'Book/chapter.md' } as TFile;
		const text = 'A lantern marked the trail';
		const item: ChapterReferenceItem = type === 'timeline'
			? { id: 'event', type, quote: text, description: 'An event', sourceFile: file }
			: { id: 'clue', type, quote: text, description: 'A clue', sourceFile: file, kind: 'creation', status: ForeshadowingStatus.Pending, tags: [] };
		const settings = { proofreading: { enabled: true } };
		const chapterReferenceService = { onRefresh: () => vi.fn(), isAnyReferenceEnabled: () => true, getReferencesSync: () => [item] };
		const extension = buildChapterReferenceExtension({} as App, { settings, chapterReferenceService } as unknown as WebNovelAssistantPlugin) as unknown as {
			create(view: EditorView): { destroy(): void };
			domEventHandlers: Record<'mouseover' | 'click' | 'touchstart' | 'touchend', (event: unknown, view: EditorView) => void>;
		};
		const view = {
			state: { doc: EditorState.create({ doc: text }).doc, field: () => ({ file }) },
			visibleRanges: [{ from: 0, to: text.length }],
			plugin: () => instance
		} as unknown as EditorView;
		const instance = extension.create(view);
		const ownerDocument = { getSelection: () => ({ isCollapsed: true }) };
		const referenceTarget = { ownerDocument, getAttribute: () => `0:${text.length}`,
			closest: (selector: string): unknown => selector === '.wn-reference-match' ? referenceTarget : null };
		const proofTarget = { ownerDocument,
			closest: (selector: string): unknown => selector === '.wn-proofreading-match' ? proofTarget : referenceTarget.closest(selector) };
		const handlers = extension.domEventHandlers;
		try {
			handlers.mouseover({ target: referenceTarget }, view);
			expect(referencePopoverMock.open).toHaveBeenCalledTimes(1);
			handlers.mouseover({ target: proofTarget }, view);
			expect(referencePopoverMock.hide).toHaveBeenCalledTimes(1);
			handlers.click({ target: proofTarget, detail: 1 }, view);
			const touch = { clientX: 10, clientY: 10 };
			handlers.touchstart({ target: proofTarget, touches: [touch] }, view);
			handlers.touchend({ target: proofTarget, changedTouches: [touch] }, view);
			expect(referencePopoverMock.open).toHaveBeenCalledTimes(1);

			handlers.mouseover({ target: referenceTarget }, view);
			expect(referencePopoverMock.open).toHaveBeenCalledTimes(2);
			settings.proofreading.enabled = false;
			handlers.touchstart({ target: proofTarget, touches: [touch] }, view);
			handlers.touchend({ target: proofTarget, changedTouches: [touch] }, view);
			expect(referencePopoverMock.open).toHaveBeenCalledTimes(3);
		} finally {
			instance.destroy();
		}
	});

	it('does not trigger lore popover on click or hover when enableLorePopover is false', () => {
		loreHoverMock.mockClear();
		const manager = {
			cacheVersion: 1,
			getBookPathForFile: vi.fn(() => 'Book'),
			getCharactersForBook: vi.fn(() => ['Hero']),
			getCharacterFile: vi.fn(() => ({ name: 'Hero' }))
		};
		const plugin = {
			characterManager: manager,
			settings: { enableLorePopover: false, lorePopoverCollapse: false }
		} as unknown as CharacterHoverPlugin;

		const extension = buildCharacterHoverExtension({ workspace: {} } as App, plugin) as unknown as {
			domEventHandlers: {
				mouseover(e: unknown, view: unknown): void;
				click(e: unknown, view: unknown): void;
			};
		};

		const normalElement = {
			closest: vi.fn((sel: string) => sel === '.wn-character-match' ? normalElement : null),
			getAttribute: vi.fn((attr: string) => attr === 'data-character' ? 'Hero' : 'Book')
		};
		extension.domEventHandlers.mouseover({ target: normalElement } as never, {} as never);
		extension.domEventHandlers.click({ target: normalElement } as never, {} as never);
		expect(loreHoverMock).not.toHaveBeenCalled();
	});

	it('defers refresh for this editor during own star interaction while refreshing other editors, and flushes via microtask on hide without reentrant dispatch', async () => {
		referencePopoverMock.open.mockClear();
		referencePopoverMock.hide.mockClear();
		const file = { path: 'Book/chapter.md' } as TFile;
		const text = 'Alpha quote';
		const item: ChapterReferenceItem = { id: 'timeline:Book/Timeline.md:0:0', type: 'timeline', quote: text, description: 'Event', sourceFile: file };
		const listeners = new Set<() => void>();
		let enabled = true;
		let cachedReferences: ChapterReferenceItem[] | null = [item];
		const prefetchReferences = vi.fn().mockResolvedValue([item]);
		const service = {
			onRefresh: vi.fn((cb: () => void) => {
				listeners.add(cb);
				return () => listeners.delete(cb);
			}),
			isAnyReferenceEnabled: () => enabled,
			getReferencesSync: () => cachedReferences,
			prefetchReferences,
			setReferenceImportance: vi.fn().mockResolvedValue(true)
		};
		const plugin = { settings: { enableLorePopover: false }, chapterReferenceService: service } as unknown as WebNovelAssistantPlugin;
		const extension = buildChapterReferenceExtension({ workspace: {} } as App, plugin) as unknown as {
			create(view: EditorView): { decorations: DecorationSet; update(update: ViewUpdate): void; destroy(): void };
			domEventHandlers: { click(event: unknown, view: EditorView): void };
		};

		let updatingA = false;
		let instanceA!: ReturnType<typeof extension.create>;
		const viewA = {
			state: { doc: EditorState.create({ doc: text }).doc, field: () => ({ file }) },
			visibleRanges: [{ from: 0, to: text.length }],
			plugin: () => instanceA,
			dispatch: vi.fn((spec: { effects: import('@codemirror/state').StateEffect<null> }) => {
				if (updatingA) throw new Error('Reentrant dispatch during EditorView.update');
				updatingA = true;
				try {
					instanceA.update({ view: viewA, transactions: [{ effects: [spec.effects] }] } as unknown as ViewUpdate);
				} finally {
					updatingA = false;
				}
			})
		} as unknown as EditorView;

		let instanceB!: ReturnType<typeof extension.create>;
		const viewB = {
			state: { doc: EditorState.create({ doc: text }).doc, field: () => ({ file }) },
			visibleRanges: [{ from: 0, to: text.length }],
			plugin: () => instanceB,
			dispatch: vi.fn((spec: { effects: import('@codemirror/state').StateEffect<null> }) => {
				instanceB.update({ view: viewB, transactions: [{ effects: [spec.effects] }] } as unknown as ViewUpdate);
			})
		} as unknown as EditorView;

		instanceA = extension.create(viewA);
		instanceB = extension.create(viewB);

		const ownerDocument = { getSelection: () => ({ isCollapsed: true }) };
		const target = {
			ownerDocument,
			getAttribute: () => `0:${text.length}`,
			closest: (sel: string): unknown => sel === '.wn-reference-match' ? target : null
		};
		extension.domEventHandlers.click({ target, detail: 1 }, viewA);
		expect(referencePopoverMock.open).toHaveBeenCalledTimes(1);

		const openArgs = referencePopoverMock.open.mock.calls[0];
		const onHide = openArgs[4] as () => void;
		const popoverOptions = openArgs[5] as {
			onToggleImportance?: (ref: ChapterReferenceItem, important: boolean) => Promise<void>;
			onImportanceWriteStart?: () => void;
			onImportanceWriteEnd?: (succeeded: boolean) => void;
		} | undefined;
		expect(popoverOptions?.onToggleImportance).toBeTypeOf('function');

		// Start star write -> own refresh is deferred in editor A, but editor B still refreshes
		popoverOptions?.onImportanceWriteStart?.();
		cachedReferences = null; // Simulate scoped cache invalidation on own source write
		for (const listener of listeners) listener();
		popoverOptions?.onImportanceWriteEnd?.(true);

		expect(viewA.dispatch).not.toHaveBeenCalled();
		expect(referencePopoverMock.hide).not.toHaveBeenCalled();
		expect(viewB.dispatch).toHaveBeenCalledTimes(1);

		// Ordinary viewport update during deferred refresh must keep existing decorations instead of emptying anchors
		prefetchReferences.mockClear();
		instanceA.update({ view: viewA, transactions: [], viewportChanged: true } as unknown as ViewUpdate);
		expect(instanceA.decorations.size).toBe(1);
		expect(prefetchReferences).not.toHaveBeenCalled();
		expect(referencePopoverMock.hide).not.toHaveBeenCalled();

		// Normal dismiss flushes editor A via microtask (not synchronously inside hide)
		cachedReferences = [item];
		onHide();
		expect(viewA.dispatch).not.toHaveBeenCalled();
		await Promise.resolve();
		expect(viewA.dispatch).toHaveBeenCalledTimes(1);

		// Open again, star write + docChanged during EditorView.update must close without reentrant dispatch
		extension.domEventHandlers.click({ target, detail: 1 }, viewA);
		const secondOptions = referencePopoverMock.open.mock.calls[1][5] as typeof popoverOptions;
		secondOptions?.onImportanceWriteStart?.();
		for (const listener of listeners) listener();
		secondOptions?.onImportanceWriteEnd?.(true);

		updatingA = true;
		try {
			instanceA.update({ view: viewA, transactions: [], docChanged: true } as unknown as ViewUpdate);
		} finally {
			updatingA = false;
		}
		expect(referencePopoverMock.hide).toHaveBeenCalledTimes(1);
		await Promise.resolve();
		expect(viewA.dispatch).toHaveBeenCalledTimes(2);

		// Turning settings off must immediately close popover even after a star write
		extension.domEventHandlers.click({ target, detail: 1 }, viewA);
		const thirdOptions = referencePopoverMock.open.mock.calls[2][5] as typeof popoverOptions;
		thirdOptions?.onImportanceWriteStart?.();
		thirdOptions?.onImportanceWriteEnd?.(true);
		enabled = false;
		for (const listener of listeners) listener();
		expect(viewA.dispatch).toHaveBeenCalledTimes(3);
		expect(referencePopoverMock.hide).toHaveBeenCalledTimes(2);

		// Failed star write must not block subsequent external refreshes
		enabled = true;
		for (const listener of listeners) listener();
		expect(viewA.dispatch).toHaveBeenCalledTimes(4);
		extension.domEventHandlers.click({ target, detail: 1 }, viewA);
		const fourthOptions = referencePopoverMock.open.mock.calls[3][5] as typeof popoverOptions;
		fourthOptions?.onImportanceWriteStart?.();
		fourthOptions?.onImportanceWriteEnd?.(false);
		for (const listener of listeners) listener();
		expect(viewA.dispatch).toHaveBeenCalledTimes(5);

		instanceA.destroy();
		instanceB.destroy();
	});

	it('early-exits CharacterHoverExtension.update without reading editorInfoField when lore popover is disabled', () => {
		const fieldSpy = vi.fn(() => ({ file: { path: 'Book/chapter.md' } as TFile }));
		const plugin = {
			app: {} as App,
			characterManager: {
				cacheVersion: 1,
				getBookPathForFile: vi.fn(() => 'Book'),
				getCharactersForBook: vi.fn(() => ['Alice']),
				getCharacterFile: vi.fn()
			},
			settings: {
				enableLorePopover: false,
				enableMobileLorePopover: false,
				lorePopoverCollapse: false
			}
		} as unknown as CharacterHoverPlugin;
		const extension = buildCharacterHoverExtension({ workspace: {} } as App, plugin) as unknown as {
			create(view: EditorView): { decorations: DecorationSet; update(update: ViewUpdate): void };
		};
		const view = {
			state: { doc: EditorState.create({ doc: 'Alice walked' }).doc, field: fieldSpy },
			visibleRanges: [{ from: 0, to: 12 }]
		} as unknown as EditorView;
		const instance = extension.create(view);
		fieldSpy.mockClear();

		instance.update({ view, docChanged: true, viewportChanged: false } as unknown as ViewUpdate);
		expect(fieldSpy).not.toHaveBeenCalled();
		expect(instance.decorations.size).toBe(0);
	});

	it('debounces ProofreadingExtension docChanged scans and ignores late onRefresh after destroy', () => {
		vi.useFakeTimers();
		try {
			const file = { path: 'Book/chapter.md' } as TFile;
			const listeners: Array<() => void> = [];
			const scan = vi.fn(() => []);
			const plugin = {
				settings: { proofreading: { enabled: true, enableGlobal: true } },
				proofreadingManager: {
					onRefresh: vi.fn((cb: () => void) => {
						listeners.push(cb);
						return () => {};
					}),
					isFileInsideDictionary: () => false,
					getMaxPatternLength: () => 4,
					scan,
					isIgnored: () => false
				}
			} as unknown as WebNovelAssistantPlugin;

			const extension = buildProofreadingExtension({ workspace: { iterateAllLeaves: vi.fn() } } as unknown as App, plugin) as unknown as {
				create(view: EditorView): { update(update: ViewUpdate): void; destroy(): void };
			};
			const doc = EditorState.create({ doc: 'hello world' }).doc;
			const dispatch = vi.fn();
			const view = {
				dom: { ownerDocument: { defaultView: { setTimeout, clearTimeout } } },
				state: { doc, field: () => ({ file }) },
				visibleRanges: [{ from: 0, to: 11 }],
				dispatch
			} as unknown as EditorView;

			const instance = extension.create(view);
			expect(scan).toHaveBeenCalledTimes(1);

			// docChanged should debounce instead of scanning immediately
			instance.update({ view, transactions: [], docChanged: true, viewportChanged: false } as unknown as ViewUpdate);
			expect(scan).toHaveBeenCalledTimes(1);
			expect(dispatch).not.toHaveBeenCalled();

			vi.advanceTimersByTime(200);
			expect(dispatch).toHaveBeenCalledTimes(1);

			// After destroy, late onRefresh must not dispatch
			instance.destroy();
			dispatch.mockClear();
			for (const listener of listeners) listener();
			expect(dispatch).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('attaches lore category, type, and important attributes when available on entry metadata', () => {
		const file = { path: 'Book/chapter.md' } as TFile;
		const entries: Record<string, { file: TFile; heading: string; category?: string; type?: string; important?: boolean }> = {
			Hero: { file, heading: 'Hero', category: '人物设定', type: '主角', important: true },
			Town: { file, heading: 'Town', category: '地点设定' }
		};
		const manager = {
			cacheVersion: 1,
			getBookPathForFile: vi.fn(() => 'Book'),
			getCharactersForBook: vi.fn(() => ['Hero', 'Town']),
			getCharacterFile: vi.fn((_bookPath: string, name: string) => entries[name] ?? null)
		};
		const extension = buildCharacterHoverExtension({ workspace: {} } as App,
			{ characterManager: manager } as unknown as CharacterHoverPlugin) as unknown as {
			create(view: EditorView): { decorations: DecorationSet };
		};
		const text = 'Hero visits Town';
		const view = {
			state: { doc: EditorState.create({ doc: text }).doc, field: () => ({ file }) },
			visibleRanges: [{ from: 0, to: text.length }]
		} as unknown as EditorView;
		const instance = extension.create(view);
		const attrsList: Array<Record<string, string>> = [];
		instance.decorations.between(0, text.length, (_from, _to, decoration) => {
			attrsList.push(decoration.spec.attributes as Record<string, string>);
		});
		expect(attrsList).toHaveLength(2);
		expect(attrsList[0]).toMatchObject({
			'data-character': 'Hero',
			'data-lore-category': '人物设定',
			'data-lore-type': '主角',
			'data-lore-important': 'true'
		});
		expect(attrsList[1]).toMatchObject({
			'data-character': 'Town',
			'data-lore-category': '地点设定'
		});
		expect(attrsList[1]['data-lore-type']).toBeUndefined();
		expect(attrsList[1]['data-lore-important']).toBeUndefined();
	});

	it('uses stable per-line occurrence indices and defers CharacterHover rebuilds during IME composing', () => {
		vi.useFakeTimers();
		try {
			const file = { path: 'Book/chapter.md' } as TFile;
			const manager = {
				cacheVersion: 1,
				getBookPathForFile: vi.fn(() => 'Book'),
				getCharactersForBook: vi.fn(() => ['Hero'])
			};
			const extension = buildCharacterHoverExtension({ workspace: {} } as App,
				{ characterManager: manager } as unknown as CharacterHoverPlugin) as unknown as {
				create(view: EditorView): {
					decorations: DecorationSet;
					update(update: ViewUpdate): void;
					handleCompositionEnd(view: EditorView): void;
					destroy(): void;
				};
			};
			const initialState = EditorState.create({ doc: 'Hero met Hero\nHero left' });
			const viewState = {
				state: { doc: initialState.doc, field: () => ({ file }) },
				visibleRanges: [{ from: 0, to: initialState.doc.length }],
				composing: false,
				dom: { ownerDocument: { defaultView: globalThis } },
				dispatch: vi.fn()
			};
			const view = viewState as unknown as EditorView;
			const instance = extension.create(view);
			const readOccurrences = () => {
				const list: string[] = [];
				instance.decorations.between(0, viewState.state.doc.length, (_f, _t, d) => {
					list.push(d.spec.attributes['data-character-occurrence'] as string);
				});
				return list;
			};
			expect(readOccurrences()).toEqual(['1', '2', '1']);

			// Insert text at the start while composing: must not rebuild or dispatch
			const tx = initialState.update({ changes: { from: 0, insert: 'Prefix ' } });
			viewState.state = { doc: tx.state.doc, field: () => ({ file }) };
			viewState.visibleRanges = [{ from: 0, to: tx.state.doc.length }];
			viewState.composing = true;
			instance.update({ view, docChanged: true, changes: tx.changes, transactions: [] } as unknown as ViewUpdate);
			vi.advanceTimersByTime(300);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			// Ending composition schedules the deferred rebuild past CM6's microtask flush
			viewState.composing = false;
			instance.handleCompositionEnd(view);
			expect(viewState.dispatch).not.toHaveBeenCalled();
			vi.advanceTimersByTime(180);
			expect(viewState.dispatch).toHaveBeenCalledTimes(1);
			// After rebuild, per-line occurrence indices remain unchanged despite shifted offsets
			const dispatchArg = viewState.dispatch.mock.calls[0][0] as { effects: import('@codemirror/state').StateEffect<null> };
			instance.update({ view, transactions: [{ effects: [dispatchArg.effects] }] } as unknown as ViewUpdate);
			expect(readOccurrences()).toEqual(['1', '2', '1']);
			instance.destroy();
		} finally {
			vi.useRealTimers();
		}
	});

	it('defers ProofreadingExtension and ChapterReferenceExtension dispatches while view.composing is true', () => {
		vi.useFakeTimers();
		try {
			const file = { path: 'Book/chapter.md' } as TFile;
			const proofPlugin = {
				settings: { proofreading: { enabled: true } },
				proofreadingManager: {
					onRefresh: () => vi.fn(),
					isFileInsideDictionary: () => false,
					getMaxPatternLength: () => 10,
					scan: () => []
				}
			} as unknown as WebNovelAssistantPlugin;
			const proofExt = buildProofreadingExtension({ workspace: {} } as App, proofPlugin) as unknown as {
				create(view: EditorView): { update(u: ViewUpdate): void; handleCompositionEnd(v: EditorView): void; destroy(): void };
			};
			const docState = EditorState.create({ doc: 'hello world' });
			const proofViewState = {
				state: { doc: docState.doc, field: () => ({ file }) },
				visibleRanges: [{ from: 0, to: docState.doc.length }],
				composing: true,
				dom: { ownerDocument: { defaultView: globalThis } },
				dispatch: vi.fn()
			};
			const proofInstance = proofExt.create(proofViewState as unknown as EditorView);
			const tx = docState.update({ changes: { from: 0, insert: 'a' } });
			proofViewState.state = { doc: tx.state.doc, field: () => ({ file }) };
			proofInstance.update({ view: proofViewState, docChanged: true, changes: tx.changes, transactions: [] } as unknown as ViewUpdate);
			vi.advanceTimersByTime(500);
			expect(proofViewState.dispatch).not.toHaveBeenCalled();
			proofViewState.composing = false;
			proofInstance.handleCompositionEnd(proofViewState as unknown as EditorView);
			expect(proofViewState.dispatch).not.toHaveBeenCalled();
			vi.advanceTimersByTime(200);
			expect(proofViewState.dispatch).toHaveBeenCalledTimes(1);
			proofInstance.destroy();

			const refPlugin = {
				chapterReferenceService: {
					onRefresh: () => vi.fn(),
					isAnyReferenceEnabled: () => true,
					getReferencesSync: () => [],
					prefetchReferences: vi.fn()
				}
			} as unknown as WebNovelAssistantPlugin;
			const refExt = buildChapterReferenceExtension({ workspace: {} } as App, refPlugin) as unknown as {
				create(view: EditorView): { update(u: ViewUpdate): void; handleCompositionEnd(v: EditorView): void; destroy(): void };
			};
			const refViewState = {
				state: { doc: docState.doc, field: () => ({ file }) },
				visibleRanges: [{ from: 0, to: docState.doc.length }],
				composing: true,
				dom: { ownerDocument: { defaultView: globalThis } },
				dispatch: vi.fn()
			};
			const refInstance = refExt.create(refViewState as unknown as EditorView);
			refViewState.state = { doc: tx.state.doc, field: () => ({ file }) };
			refInstance.update({ view: refViewState, docChanged: true, changes: tx.changes, transactions: [] } as unknown as ViewUpdate);
			vi.advanceTimersByTime(500);
			expect(refViewState.dispatch).not.toHaveBeenCalled();
			refViewState.composing = false;
			refInstance.handleCompositionEnd(refViewState as unknown as EditorView);
			expect(refViewState.dispatch).not.toHaveBeenCalled();
			vi.advanceTimersByTime(180);
			expect(refViewState.dispatch).toHaveBeenCalledTimes(1);
			refInstance.destroy();
		} finally {
			vi.useRealTimers();
		}
	});
});
