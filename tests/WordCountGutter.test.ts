import { EditorState, StateField, type Extension, type RangeSet } from '@codemirror/state';
import type { Decoration, DecorationSet, EditorView, GutterMarker } from '@codemirror/view';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEditorInfo } = vi.hoisted(() => ({
	mockEditorInfo: { file: { path: 'Book/第1章.md' } as { path: string } | null }
}));

vi.mock('obsidian', async () => {
	const { StateField: MockStateField } = await import('@codemirror/state');
	return {
		editorInfoField: MockStateField.define({
			create: () => mockEditorInfo,
			update: (value) => value
		})
	};
});

import { editorInfoField } from 'obsidian';
import {
	createWordCountGutter,
	createWordCountInlineReminder,
	forceWordCountGutterUpdate,
	type WordCountGutterPlugin
} from '../src/editor/WordCountGutter';
import { WordCounter } from '../src/services/WordCounter';

function getMarkerPositions(markers: RangeSet<GutterMarker>): number[] {
	const positions: number[] = [];
	const cursor = markers.iter();
	while (cursor.value) {
		positions.push(cursor.from);
		cursor.next();
	}
	return positions;
}

describe('WordCountGutter', () => {
	beforeEach(() => {
		mockEditorInfo.file = { path: 'Book/第1章.md' };
	});
	it('keeps milestone positions and totals equal to a fresh count after incremental and Markdown edits', () => {
		const plugin: WordCountGutterPlugin = {
			settings: { enableWordCountGutter: true, wordCountInterval: 5, wordCountMethod: 'webnovel', includeFootnotes: false },
			cacheManager: { isEligibleForWordCount: () => true },
			wordCounter: new WordCounter()
		};
		const extensions = createWordCountGutter(plugin) as readonly Extension[];
		const markerField = extensions[0] as StateField<RangeSet<GutterMarker>>;
		let state = EditorState.create({ doc: '---\ntitle: 标题\n---\n正文内容\n后续内容\n结束', extensions: [editorInfoField, extensions] });
		for (const insertion of ['追加正文', '更多内容', '\n新增一行', '**强调**', '\n```\n忽略内容\n```']) {
			state = state.update({ changes: { from: state.doc.length, insert: insertion }, effects: forceWordCountGutterUpdate.of(null) }).state;
			const freshExtensions = createWordCountGutter({ ...plugin, wordCounter: new WordCounter() }) as readonly Extension[];
			const freshField = freshExtensions[0] as StateField<RangeSet<GutterMarker>>;
			const fresh = EditorState.create({ doc: state.doc, extensions: [editorInfoField, freshExtensions] });
			expect(getMarkerPositions(state.field(markerField))).toEqual(getMarkerPositions(fresh.field(freshField)));
			const totals = (markers: RangeSet<GutterMarker>) => {
				const counts: number[] = [];
				for (const cursor = markers.iter(); cursor.value; cursor.next()) counts.push((cursor.value as GutterMarker & { count: number }).count);
				return counts;
			};
			expect(totals(state.field(markerField))).toEqual(totals(fresh.field(freshField)));
		}
	});

	it('maps existing marker positions through document changes before the debounced recount', () => {
		const plugin: WordCountGutterPlugin = {
			settings: {
				enableWordCountGutter: true,
				wordCountInterval: 1,
				wordCountMethod: 'standard',
				includeFootnotes: false
			},
			cacheManager: {
				isEligibleForWordCount: vi.fn(() => true)
			},
			wordCounter: {
				calculateWordsPerLine: vi.fn(() => [1, 1])
			}
		};
		const gutterExtensions = createWordCountGutter(plugin) as readonly Extension[];
		const markerField = gutterExtensions[0] as StateField<RangeSet<GutterMarker>>;
		const state = EditorState.create({
			doc: '前文\n里程碑所在行',
			extensions: [editorInfoField, gutterExtensions]
		});

		const transaction = state.update({ changes: { from: 0, insert: '修改' } });

		expect(getMarkerPositions(state.field(markerField))).toEqual([0, 3]);
		expect(getMarkerPositions(transaction.state.field(markerField))).toEqual([0, 5]);
	});

	it('renders gutter marker DOM via owning window createDiv without Document.createDiv or createDocumentFragment', () => {
		const plugin: WordCountGutterPlugin = {
			settings: {
				enableWordCountGutter: true,
				wordCountInterval: 5,
				wordCountMethod: 'webnovel',
				includeFootnotes: false
			},
			cacheManager: {
				isEligibleForWordCount: () => true
			},
			wordCounter: new WordCounter()
		};
		const gutterExtensions = createWordCountGutter(plugin) as readonly Extension[];
		const markerField = gutterExtensions[0] as StateField<RangeSet<GutterMarker>>;
		const state = EditorState.create({
			doc: '一二三四五六',
			extensions: [editorInfoField, gutterExtensions]
		});

		const marker = state.field(markerField).iter().value;
		expect(marker).not.toBeNull();

		interface MockNode {
			nodeType: number;
			tagName?: string;
			className?: string;
			textContent: string;
			ownerDocument: unknown;
			parentNode: MockNode | null;
			children: MockNode[];
			appendChild: (child: MockNode) => MockNode;
			appendText: (text: string) => void;
			remove: () => void;
			createSpan?: (o?: { cls?: string; text?: string }) => MockNode;
		}

		const createMockElement = (doc: unknown, tagName: string, o?: { cls?: string; text?: string }): MockNode => {
			const el: MockNode = {
				nodeType: 1,
				tagName,
				className: o?.cls ?? '',
				textContent: o?.text ?? '',
				ownerDocument: doc,
				parentNode: null,
				children: [],
				appendChild(child: MockNode) {
					if (child.parentNode) child.remove();
					child.parentNode = el;
					el.children.push(child);
					return child;
				},
				appendText(text: string) {
					el.appendChild({
						nodeType: 3,
						textContent: text,
						ownerDocument: el.ownerDocument,
						parentNode: null,
						children: [],
						appendChild(child: MockNode) { return child; },
						appendText() {},
						remove() {}
					});
				},
				remove() {
					if (!el.parentNode) return;
					const idx = el.parentNode.children.indexOf(el);
					if (idx >= 0) el.parentNode.children.splice(idx, 1);
					el.parentNode = null;
				},
				createSpan(opts?: { cls?: string; text?: string }) {
					return el.appendChild(createMockElement(el.ownerDocument, 'SPAN', opts));
				}
			};
			return el;
		};

		const ownerWin = {
			createDiv: vi.fn((opts?: { cls?: string; text?: string }) => createMockElement(mockDoc, 'DIV', opts))
		};

		const mockDoc = {
			defaultView: ownerWin,
			// Mirrors Obsidian's Node.prototype.createDiv on Document, which calls
			// document.appendChild(div) and throws HierarchyRequestError.
			createDiv: vi.fn(() => {
				throw new Error("Failed to execute 'appendChild' on 'Document': Only one element on document allowed.");
			}),
			createDocumentFragment: vi.fn(() => {
				throw new Error('Should not call Document.createDocumentFragment');
			}),
			adoptNode: vi.fn((node: MockNode) => {
				node.ownerDocument = mockDoc;
				return node;
			})
		};

		const mockView = {
			dom: {
				ownerDocument: mockDoc
			}
		} as unknown as EditorView;

		const wrapper = marker!.toDOM!(mockView) as unknown as MockNode;
		expect(mockDoc.createDiv).not.toHaveBeenCalled();
		expect(mockDoc.createDocumentFragment).not.toHaveBeenCalled();
		expect(ownerWin.createDiv).toHaveBeenCalledTimes(1);
		expect(mockDoc.adoptNode).not.toHaveBeenCalled();
		expect(wrapper.ownerDocument).toBe(mockDoc);
		expect(wrapper.parentNode).toBeNull();
		expect(wrapper.className).toBe('webnovel-word-count-marker-wrapper');
		expect(wrapper.children).toHaveLength(2);
		expect(wrapper.children[0].textContent).toBe('\u200B');
		expect(wrapper.children[1].className).toBe('webnovel-word-count-marker');
		expect(wrapper.children[1].textContent).toContain('5');

		// Fallback to global createDiv + adoptNode when defaultView.createDiv is unavailable
		const otherDoc = { tag: 'other' };
		const globalCreateDiv = vi.fn((opts?: { cls?: string; text?: string }) => createMockElement(otherDoc, 'DIV', opts));
		vi.stubGlobal('createDiv', globalCreateDiv);
		try {
			const fallbackDoc = {
				defaultView: null,
				adoptNode: vi.fn((node: MockNode) => {
					node.ownerDocument = fallbackDoc;
					return node;
				})
			};
			const fallbackView = {
				dom: { ownerDocument: fallbackDoc }
			} as unknown as EditorView;

			const fallbackWrapper = marker!.toDOM!(fallbackView) as unknown as MockNode;
			expect(globalCreateDiv).toHaveBeenCalledTimes(1);
			expect(fallbackDoc.adoptNode).toHaveBeenCalledWith(fallbackWrapper);
			expect(fallbackWrapper.ownerDocument).toBe(fallbackDoc);
			expect(fallbackWrapper.children).toHaveLength(2);
			expect(fallbackWrapper.children[0].textContent).toBe('\u200B');
			expect(fallbackWrapper.children[1].className).toBe('webnovel-word-count-marker');
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('creates end-of-paragraph line decorations matching milestone lines on mobile/tablet', () => {
		const plugin: WordCountGutterPlugin = {
			settings: {
				enableWordCountGutter: true,
				wordCountInterval: 5,
				wordCountMethod: 'webnovel',
				includeFootnotes: false
			},
			cacheManager: {
				isEligibleForWordCount: () => true
			},
			wordCounter: new WordCounter()
		};
		const inlineExtensions = createWordCountInlineReminder(plugin) as readonly Extension[];
		const inlineField = inlineExtensions[0] as StateField<DecorationSet>;
		const state = EditorState.create({
			doc: '---\ntitle: 标题\n---\n一二三\n四五六\n七八九十一二',
			extensions: [editorInfoField, inlineExtensions]
		});

		const decorations = state.field(inlineField);
		const entries: Array<{ from: number; cls?: string; label?: string }> = [];
		for (const cursor = decorations.iter(); cursor.value; cursor.next()) {
			const spec = (cursor.value as Decoration & { spec: { class?: string; attributes?: Record<string, string> } }).spec;
			entries.push({
				from: cursor.from,
				cls: spec.class,
				label: spec.attributes?.['data-wn-word-count']
			});
		}

		const doc = state.doc;
		expect(entries).toHaveLength(2);
		expect(entries[0]).toMatchObject({
			from: doc.line(5).from,
			cls: 'wn-word-count-inline-line'
		});
		expect(entries[0].label).toContain('5');
		expect(entries[1]).toMatchObject({
			from: doc.line(6).from,
			cls: 'wn-word-count-inline-line'
		});
		expect(entries[1].label).toContain('10');
	});

	it('drops mid-line mapped line decorations when merging lines and restores them on forced recount', () => {
		const plugin: WordCountGutterPlugin = {
			settings: {
				enableWordCountGutter: true,
				wordCountInterval: 3,
				wordCountMethod: 'webnovel',
				includeFootnotes: false
			},
			cacheManager: {
				isEligibleForWordCount: () => true
			},
			wordCounter: new WordCounter()
		};
		const inlineExtensions = createWordCountInlineReminder(plugin) as readonly Extension[];
		const inlineField = inlineExtensions[0] as StateField<DecorationSet>;
		const state = EditorState.create({
			doc: '一二三\n四五六',
			extensions: [editorInfoField, inlineExtensions]
		});

		// Delete the newline between line 1 and line 2 without forcing recount yet.
		const merged = state.update({ changes: { from: 3, to: 4, insert: '' } }).state;
		const mergedPositions: number[] = [];
		for (const cursor = merged.field(inlineField).iter(); cursor.value; cursor.next()) {
			// Every remaining line decoration must sit strictly at a line start.
			expect(cursor.from).toBe(merged.doc.lineAt(cursor.from).from);
			mergedPositions.push(cursor.from);
		}
		expect(mergedPositions).toEqual([0]);

		// Forced recount updates the merged line's cumulative milestone to 6.
		const recounted = merged.update({ effects: forceWordCountGutterUpdate.of(null) }).state;
		const recountedLabels: string[] = [];
		for (const cursor = recounted.field(inlineField).iter(); cursor.value; cursor.next()) {
			const spec = (cursor.value as Decoration & { spec: { attributes?: Record<string, string> } }).spec;
			recountedLabels.push(spec.attributes?.['data-wn-word-count'] ?? '');
		}
		expect(recountedLabels).toHaveLength(1);
		expect(recountedLabels[0]).toContain('6');
	});

	it('recomputes gutter markers without editing when chapter file attaches after initial state creation', () => {
		mockEditorInfo.file = null;
		const plugin: WordCountGutterPlugin = {
			settings: {
				enableWordCountGutter: true,
				wordCountInterval: 5,
				wordCountMethod: 'webnovel',
				includeFootnotes: false
			},
			cacheManager: {
				isEligibleForWordCount: () => true
			},
			wordCounter: new WordCounter()
		};
		const gutterExtensions = createWordCountGutter(plugin) as readonly Extension[];
		const markerField = gutterExtensions[0] as StateField<RangeSet<GutterMarker>>;

		const initialState = EditorState.create({
			doc: '一二三\n四五六\n七八九十一二',
			extensions: [editorInfoField, gutterExtensions]
		});
		expect(getMarkerPositions(initialState.field(markerField))).toEqual([]);

		// Simulate Obsidian attaching the chapter file to MarkdownView without a document edit.
		mockEditorInfo.file = { path: 'Book/第2章.md' };
		const reloadedState = initialState.update({}).state;
		expect(getMarkerPositions(reloadedState.field(markerField))).toEqual([
			reloadedState.doc.line(2).from,
			reloadedState.doc.line(3).from
		]);
	});

	it('recomputes inline reminders without editing when chapter file or eligibility changes on reload', () => {
		let eligible = false;
		mockEditorInfo.file = null;
		const plugin: WordCountGutterPlugin = {
			settings: {
				enableWordCountGutter: true,
				wordCountInterval: 5,
				wordCountMethod: 'webnovel',
				includeFootnotes: false
			},
			cacheManager: {
				isEligibleForWordCount: () => eligible
			},
			wordCounter: new WordCounter()
		};
		const inlineExtensions = createWordCountInlineReminder(plugin) as readonly Extension[];
		const inlineField = inlineExtensions[0] as StateField<DecorationSet>;

		const initialState = EditorState.create({
			doc: '一二三\n四五六\n七八九十一二',
			extensions: [editorInfoField, inlineExtensions]
		});
		expect(getMarkerPositions(initialState.field(inlineField) as unknown as RangeSet<GutterMarker>)).toEqual([]);

		// File attaches while still ineligible (e.g. before metadata/eligibility resolves), then becomes eligible.
		mockEditorInfo.file = { path: 'Book/第2章.md' };
		const attachedState = initialState.update({}).state;
		expect(getMarkerPositions(attachedState.field(inlineField) as unknown as RangeSet<GutterMarker>)).toEqual([]);

		eligible = true;
		const eligibleState = attachedState.update({}).state;
		expect(getMarkerPositions(eligibleState.field(inlineField) as unknown as RangeSet<GutterMarker>)).toEqual([
			eligibleState.doc.line(2).from,
			eligibleState.doc.line(3).from
		]);
	});

	it('computes markers immediately when loading chapter text into an initially empty editor', () => {
		const plugin: WordCountGutterPlugin = {
			settings: {
				enableWordCountGutter: true,
				wordCountInterval: 5,
				wordCountMethod: 'webnovel',
				includeFootnotes: false
			},
			cacheManager: {
				isEligibleForWordCount: () => true
			},
			wordCounter: new WordCounter()
		};
		const gutterExtensions = createWordCountGutter(plugin) as readonly Extension[];
		const markerField = gutterExtensions[0] as StateField<RangeSet<GutterMarker>>;
		const inlineExtensions = createWordCountInlineReminder(plugin) as readonly Extension[];
		const inlineField = inlineExtensions[0] as StateField<DecorationSet>;

		const emptyGutterState = EditorState.create({
			doc: '',
			extensions: [editorInfoField, gutterExtensions]
		});
		const loadedGutterState = emptyGutterState.update({
			changes: { from: 0, to: 0, insert: '一二三\n四五六' }
		}).state;
		expect(getMarkerPositions(loadedGutterState.field(markerField))).toEqual([
			loadedGutterState.doc.line(2).from
		]);

		const emptyInlineState = EditorState.create({
			doc: '',
			extensions: [editorInfoField, inlineExtensions]
		});
		const loadedInlineState = emptyInlineState.update({
			changes: { from: 0, to: 0, insert: '一二三\n四五六' }
		}).state;
		expect(getMarkerPositions(loadedInlineState.field(inlineField) as unknown as RangeSet<GutterMarker>)).toEqual([
			loadedInlineState.doc.line(2).from
		]);
	});
});
