import { EditorState, StateField, type Extension, type RangeSet } from '@codemirror/state';
import type { Decoration, DecorationSet, EditorView, GutterMarker } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => {
	const { StateField: MockStateField } = await import('@codemirror/state');
	return {
		editorInfoField: MockStateField.define({
			create: () => ({ file: { path: 'Book/第1章.md' } }),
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

	it('renders gutter marker DOM via DocumentFragment instead of calling Document.createDiv', () => {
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
			remove: () => void;
			createDiv?: (o?: { cls?: string; text?: string }) => MockNode;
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
				remove() {
					if (!el.parentNode) return;
					const idx = el.parentNode.children.indexOf(el);
					if (idx >= 0) el.parentNode.children.splice(idx, 1);
					el.parentNode = null;
				},
				createSpan(opts?: { cls?: string; text?: string }) {
					return el.appendChild(createMockElement(doc, 'SPAN', opts));
				}
			};
			return el;
		};

		const mockDoc = {
			// Mirrors Obsidian's Node.prototype.createDiv on Document, which calls
			// document.appendChild(div) and throws HierarchyRequestError.
			createDiv: vi.fn(() => {
				throw new Error("Failed to execute 'appendChild' on 'Document': Only one element on document allowed.");
			}),
			createDocumentFragment: vi.fn(() => {
				const fragment: MockNode = {
					nodeType: 11,
					textContent: '',
					ownerDocument: mockDoc,
					parentNode: null,
					children: [],
					appendChild(child: MockNode) {
						child.parentNode = fragment;
						fragment.children.push(child);
						return child;
					},
					remove() {},
					createDiv(opts?: { cls?: string; text?: string }) {
						return fragment.appendChild(createMockElement(mockDoc, 'DIV', opts));
					}
				};
				return fragment;
			}),
			createTextNode: vi.fn((text: string): MockNode => ({
				nodeType: 3,
				textContent: text,
				ownerDocument: mockDoc,
				parentNode: null,
				children: [],
				appendChild(child: MockNode) {
					return child;
				},
				remove() {}
			}))
		};

		const mockView = {
			dom: {
				ownerDocument: mockDoc
			}
		} as unknown as EditorView;

		const wrapper = marker!.toDOM!(mockView) as unknown as MockNode;
		expect(mockDoc.createDiv).not.toHaveBeenCalled();
		expect(mockDoc.createDocumentFragment).toHaveBeenCalledTimes(1);
		expect(wrapper.ownerDocument).toBe(mockDoc);
		expect(wrapper.parentNode).toBeNull();
		expect(wrapper.className).toBe('webnovel-word-count-marker-wrapper');
		expect(wrapper.children).toHaveLength(2);
		expect(wrapper.children[0].textContent).toBe('\u200B');
		expect(wrapper.children[1].className).toBe('webnovel-word-count-marker');
		expect(wrapper.children[1].textContent).toContain('5');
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
});
