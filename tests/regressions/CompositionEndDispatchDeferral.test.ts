import { describe, expect, it, vi } from 'vitest';
import { EditorState, type StateEffect } from '@codemirror/state';
import { Decoration, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import type { App, TFile } from 'obsidian';
import { buildCharacterHoverExtension, type CharacterHoverPlugin } from '../../src/editor/CharacterHoverExtension';
import { buildProofreadingExtension } from '../../src/editor/ProofreadingExtension';
import { buildChapterReferenceExtension, forceReferenceUpdate } from '../../src/editor/ChapterReferenceExtension';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';

type CompositionPluginInstance = {
	decorations: DecorationSet;
	update(update: ViewUpdate): void;
	handleCompositionEnd(view: EditorView): void;
	destroy(): void;
};

type CompositionPluginExt = {
	create(view: EditorView): CompositionPluginInstance;
};

function createFakeView(docState: EditorState, file: TFile, composing = false) {
	const state = {
		state: { doc: docState.doc, field: () => ({ file }) },
		visibleRanges: [{ from: 0, to: docState.doc.length }],
		composing,
		dom: { ownerDocument: { defaultView: globalThis } },
		dispatch: vi.fn()
	};
	return state;
}

describe('compositionend dispatch deferral regressions', () => {
	it('defers CharacterHoverExtension dispatch until debounce elapses and re-arms on overlapping composition', () => {
		vi.useFakeTimers();
		try {
			const file = { path: 'Book/ch1.md' } as TFile;
			const ext = buildCharacterHoverExtension(
				{ workspace: {} } as App,
				{
					settings: { enableLorePopover: true, enableMobileLorePopover: true },
					characterManager: {
						cacheVersion: 1,
						getBookPathForFile: () => 'Book',
						getCharactersForBook: () => ['Hero']
					}
				} as unknown as CharacterHoverPlugin
			) as unknown as CompositionPluginExt;

			const docState = EditorState.create({ doc: 'Hero walks' });
			const viewState = createFakeView(docState, file, true);
			const view = viewState as unknown as EditorView;
			const instance = ext.create(view);

			const tx1 = docState.update({ changes: { from: 0, insert: 'a' } });
			viewState.state = { doc: tx1.state.doc, field: () => ({ file }) };
			instance.update({ view, docChanged: true, changes: tx1.changes, transactions: [] } as unknown as ViewUpdate);

			viewState.composing = false;
			instance.handleCompositionEnd(view);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			vi.advanceTimersByTime(179);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			// Start a second composition before the debounce fires
			viewState.composing = true;
			vi.advanceTimersByTime(1);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			// Ending the second composition dispatches once after the full debounce
			viewState.composing = false;
			instance.handleCompositionEnd(view);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			vi.advanceTimersByTime(180);
			expect(viewState.dispatch).toHaveBeenCalledTimes(1);

			instance.destroy();
		} finally {
			vi.useRealTimers();
		}
	});

	it('cancels pending CharacterHoverExtension post-composition dispatch on destroy', () => {
		vi.useFakeTimers();
		try {
			const file = { path: 'Book/ch1.md' } as TFile;
			const ext = buildCharacterHoverExtension(
				{ workspace: {} } as App,
				{
					settings: { enableLorePopover: true, enableMobileLorePopover: true },
					characterManager: {
						cacheVersion: 1,
						getBookPathForFile: () => 'Book',
						getCharactersForBook: () => ['Hero']
					}
				} as unknown as CharacterHoverPlugin
			) as unknown as CompositionPluginExt;

			const docState = EditorState.create({ doc: 'Hero walks' });
			const viewState = createFakeView(docState, file, true);
			const view = viewState as unknown as EditorView;
			const instance = ext.create(view);

			const tx1 = docState.update({ changes: { from: 0, insert: 'a' } });
			viewState.state = { doc: tx1.state.doc, field: () => ({ file }) };
			instance.update({ view, docChanged: true, changes: tx1.changes, transactions: [] } as unknown as ViewUpdate);

			viewState.composing = false;
			instance.handleCompositionEnd(view);
			instance.destroy();

			vi.advanceTimersByTime(500);
			expect(viewState.dispatch).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('defers ProofreadingExtension dispatch until debounce elapses, re-arms on overlap, and cancels on destroy', () => {
		vi.useFakeTimers();
		try {
			const file = { path: 'Book/ch1.md' } as TFile;
			const plugin = {
				settings: { proofreading: { enabled: true } },
				proofreadingManager: {
					onRefresh: () => vi.fn(),
					isFileInsideDictionary: () => false,
					getMaxPatternLength: () => 10,
					scan: () => []
				}
			} as unknown as WebNovelAssistantPlugin;
			const ext = buildProofreadingExtension({ workspace: {} } as App, plugin) as unknown as CompositionPluginExt;

			const docState = EditorState.create({ doc: 'hello world' });
			const viewState = createFakeView(docState, file, true);
			const view = viewState as unknown as EditorView;
			const instance = ext.create(view);

			const tx1 = docState.update({ changes: { from: 0, insert: 'x' } });
			viewState.state = { doc: tx1.state.doc, field: () => ({ file }) };
			instance.update({ view, docChanged: true, changes: tx1.changes, transactions: [] } as unknown as ViewUpdate);

			viewState.composing = false;
			instance.handleCompositionEnd(view);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			vi.advanceTimersByTime(199);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			// Overlap with a second composition
			viewState.composing = true;
			vi.advanceTimersByTime(1);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			viewState.composing = false;
			instance.handleCompositionEnd(view);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			vi.advanceTimersByTime(200);
			expect(viewState.dispatch).toHaveBeenCalledTimes(1);

			// Destroy cancels pending dispatch
			viewState.composing = true;
			const tx2 = tx1.state.update({ changes: { from: 0, insert: 'y' } });
			viewState.state = { doc: tx2.state.doc, field: () => ({ file }) };
			instance.update({ view, docChanged: true, changes: tx2.changes, transactions: [] } as unknown as ViewUpdate);
			viewState.composing = false;
			instance.handleCompositionEnd(view);
			instance.destroy();

			vi.advanceTimersByTime(500);
			expect(viewState.dispatch).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('defers ChapterReferenceExtension dispatch, guards onRefresh during composing, and preserves force effect', () => {
		vi.useFakeTimers();
		try {
			const file = { path: 'Book/ch1.md' } as TFile;
			let refreshCallback: (() => void) | null = null;
			const plugin = {
				settings: { timeline: { defaultTypes: [] } },
				chapterReferenceService: {
					onRefresh: (cb: () => void) => {
						refreshCallback = cb;
						return vi.fn();
					},
					isAnyReferenceEnabled: () => true,
					getReferencesSync: () => [],
					prefetchReferences: vi.fn()
				}
			} as unknown as WebNovelAssistantPlugin;
			const ext = buildChapterReferenceExtension({ workspace: {} } as App, plugin) as unknown as CompositionPluginExt;

			const docState = EditorState.create({ doc: 'hello world' });
			const viewState = createFakeView(docState, file, true);
			const view = viewState as unknown as EditorView;
			const instance = ext.create(view);

			// Trigger onRefresh while composing: must not dispatch synchronously
			expect(refreshCallback).not.toBeNull();
			refreshCallback!();
			expect(viewState.dispatch).not.toHaveBeenCalled();

			// Ending composition schedules debounced dispatch with forceReferenceUpdate
			viewState.composing = false;
			instance.handleCompositionEnd(view);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			vi.advanceTimersByTime(179);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			// Overlap with a second composition preserves forceReferenceUpdate
			viewState.composing = true;
			vi.advanceTimersByTime(1);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			viewState.composing = false;
			instance.handleCompositionEnd(view);
			vi.advanceTimersByTime(180);
			expect(viewState.dispatch).toHaveBeenCalledTimes(1);
			const arg = viewState.dispatch.mock.calls[0][0] as { effects: StateEffect<null> };
			expect(arg.effects.is(forceReferenceUpdate)).toBe(true);

			// Destroy cancels pending dispatch
			viewState.composing = true;
			const tx = docState.update({ changes: { from: 0, insert: 'z' } });
			viewState.state = { doc: tx.state.doc, field: () => ({ file }) };
			instance.update({ view, docChanged: true, changes: tx.changes, transactions: [] } as unknown as ViewUpdate);
			viewState.composing = false;
			instance.handleCompositionEnd(view);
			instance.destroy();

			vi.advanceTimersByTime(500);
			expect(viewState.dispatch).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('ProofreadingExtension skips timers and dispatches when disabled, and clears active decorations on toggle off', () => {
		vi.useFakeTimers();
		try {
			const file = { path: 'Book/ch1.md' } as TFile;
			let enabled = false;
			let refreshCallback: () => void = () => {
				throw new Error('onRefresh callback was not registered');
			};
			const scan = vi.fn(() => [{
				from: 0,
				to: 2,
				ruleId: 'test-rule',
				type: 'wrong' as const,
				original: '错词',
				suggestion: '正词',
				message: 'test'
			}]);
			const plugin = {
				settings: {
					proofreading: {
						get enabled() { return enabled; }
					}
				},
				proofreadingManager: {
					onRefresh: (cb: () => void) => {
						refreshCallback = cb;
						return vi.fn();
					},
					isFileInsideDictionary: () => false,
					getMaxPatternLength: () => 10,
					scan,
					isIgnored: () => false
				}
			} as unknown as WebNovelAssistantPlugin;
			const ext = buildProofreadingExtension({ workspace: {} } as App, plugin) as unknown as CompositionPluginExt;

			const docState = EditorState.create({ doc: '错词测试' });
			const viewState = createFakeView(docState, file, false);
			const view = viewState as unknown as EditorView;
			const instance = ext.create(view);

			// Disabled: composing edit, non-composing edit, viewport change, compositionend, and onRefresh do nothing
			viewState.composing = true;
			const tx1 = docState.update({ changes: { from: 0, insert: 'a' } });
			viewState.state = { doc: tx1.state.doc, field: () => ({ file }) };
			instance.update({ view, docChanged: true, viewportChanged: false, changes: tx1.changes, transactions: [] } as unknown as ViewUpdate);
			viewState.composing = false;
			instance.handleCompositionEnd(view);
			instance.update({ view, docChanged: true, viewportChanged: true, changes: tx1.changes, transactions: [] } as unknown as ViewUpdate);
			refreshCallback();
			vi.advanceTimersByTime(500);
			expect(viewState.dispatch).not.toHaveBeenCalled();
			expect(scan).not.toHaveBeenCalled();

			// Toggle ON: refresh populates decorations
			enabled = true;
			refreshCallback();
			expect(viewState.dispatch).toHaveBeenCalledTimes(1);
			const onEffect = (viewState.dispatch.mock.calls[0][0] as { effects: StateEffect<null> }).effects;
			instance.update({ view, docChanged: false, viewportChanged: false, transactions: [{ effects: [onEffect] }] } as unknown as ViewUpdate);
			expect(instance.decorations).not.toBe(Decoration.none);

			// Toggle OFF: refresh dispatches once so active decorations are cleared
			enabled = false;
			refreshCallback();
			expect(viewState.dispatch).toHaveBeenCalledTimes(2);
			const offEffect = (viewState.dispatch.mock.calls[1][0] as { effects: StateEffect<null> }).effects;
			instance.update({ view, docChanged: false, viewportChanged: false, transactions: [{ effects: [offEffect] }] } as unknown as ViewUpdate);
			expect(instance.decorations).toBe(Decoration.none);

			// Subsequent edits while disabled trigger zero further dispatches
			viewState.composing = true;
			const tx2 = tx1.state.update({ changes: { from: 0, insert: 'b' } });
			viewState.state = { doc: tx2.state.doc, field: () => ({ file }) };
			instance.update({ view, docChanged: true, viewportChanged: false, changes: tx2.changes, transactions: [] } as unknown as ViewUpdate);
			viewState.composing = false;
			instance.handleCompositionEnd(view);
			vi.advanceTimersByTime(500);
			expect(viewState.dispatch).toHaveBeenCalledTimes(2);

			instance.destroy();
		} finally {
			vi.useRealTimers();
		}
	});

	it('ChapterReferenceExtension skips timers and dispatches when disabled, and clears active decorations on toggle off', () => {
		vi.useFakeTimers();
		try {
			const file = { path: 'Book/ch1.md' } as TFile;
			let enabled = false;
			let refreshCallback: () => void = () => {
				throw new Error('onRefresh callback was not registered');
			};
			const refItem = {
				id: 'tl-1',
				type: 'timeline' as const,
				quote: 'hello',
				title: 'Event'
			};
			const plugin = {
				settings: { timeline: { defaultTypes: [] } },
				chapterReferenceService: {
					onRefresh: (cb: () => void) => {
						refreshCallback = cb;
						return vi.fn();
					},
					isAnyReferenceEnabled: () => enabled,
					getReferencesSync: () => (enabled ? [refItem] : []),
					prefetchReferences: vi.fn()
				}
			} as unknown as WebNovelAssistantPlugin;
			const ext = buildChapterReferenceExtension({ workspace: {} } as App, plugin) as unknown as CompositionPluginExt;

			const docState = EditorState.create({ doc: 'hello world' });
			const viewState = createFakeView(docState, file, false);
			const view = viewState as unknown as EditorView;
			const instance = ext.create(view);

			// Disabled: composing edit, non-composing edit, viewport change, compositionend, and onRefresh do nothing
			viewState.composing = true;
			const tx1 = docState.update({ changes: { from: 0, insert: 'a' } });
			viewState.state = { doc: tx1.state.doc, field: () => ({ file }) };
			instance.update({ view, docChanged: true, viewportChanged: false, changes: tx1.changes, transactions: [] } as unknown as ViewUpdate);
			viewState.composing = false;
			instance.handleCompositionEnd(view);
			instance.update({ view, docChanged: true, viewportChanged: true, changes: tx1.changes, transactions: [] } as unknown as ViewUpdate);
			refreshCallback();
			vi.advanceTimersByTime(500);
			expect(viewState.dispatch).not.toHaveBeenCalled();

			// Toggle ON: refresh populates decorations
			enabled = true;
			refreshCallback();
			expect(viewState.dispatch).toHaveBeenCalledTimes(1);
			const onEffect = (viewState.dispatch.mock.calls[0][0] as { effects: StateEffect<null> }).effects;
			instance.update({ view, docChanged: false, viewportChanged: false, transactions: [{ effects: [onEffect] }] } as unknown as ViewUpdate);
			expect(instance.decorations).not.toBe(Decoration.none);

			// Toggle OFF: refresh dispatches once so active decorations are cleared
			enabled = false;
			refreshCallback();
			expect(viewState.dispatch).toHaveBeenCalledTimes(2);
			const offEffect = (viewState.dispatch.mock.calls[1][0] as { effects: StateEffect<null> }).effects;
			instance.update({ view, docChanged: false, viewportChanged: false, transactions: [{ effects: [offEffect] }] } as unknown as ViewUpdate);
			expect(instance.decorations).toBe(Decoration.none);

			// Subsequent edits while disabled trigger zero further dispatches
			viewState.composing = true;
			const tx2 = tx1.state.update({ changes: { from: 0, insert: 'b' } });
			viewState.state = { doc: tx2.state.doc, field: () => ({ file }) };
			instance.update({ view, docChanged: true, viewportChanged: false, changes: tx2.changes, transactions: [] } as unknown as ViewUpdate);
			viewState.composing = false;
			instance.handleCompositionEnd(view);
			vi.advanceTimersByTime(500);
			expect(viewState.dispatch).toHaveBeenCalledTimes(2);

			instance.destroy();
		} finally {
			vi.useRealTimers();
		}
	});
});
