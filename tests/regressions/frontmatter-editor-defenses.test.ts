import { describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import type { DecorationSet, EditorView } from '@codemirror/view';
import type { App, TFile } from 'obsidian';
import { getDocumentBodyStartOffset } from '../../src/utils/leaf';
import { buildCharacterHoverExtension, type CharacterHoverPlugin } from '../../src/editor/CharacterHoverExtension';
import { buildProofreadingExtension } from '../../src/editor/ProofreadingExtension';
import { buildChapterReferenceExtension } from '../../src/editor/ChapterReferenceExtension';
import { ChapterCard, type ChapterCardPlugin } from '../../src/ui/components/ChapterCard';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';
import type { ChapterReferenceItem } from '../../src/types/reference';
import { createMockDom } from '../mocks/dom';

const leafNavMock = vi.hoisted(() => ({
	openFileAndFocus: vi.fn(async () => undefined),
	getLeafForFileNavigation: vi.fn(() => ({ id: 'mock-leaf' }))
}));

vi.mock('obsidian', () => ({
	Component: class {},
	TFile: class {},
	MarkdownView: class {},
	Menu: class {
		addItem() { return this; }
		showAtMouseEvent() {}
	},
	setIcon: () => undefined,
	setTooltip: () => undefined,
	editorInfoField: Symbol('editorInfo'),
	Platform: { isMobile: false }
}));

vi.mock('../../src/utils/leaf', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../src/utils/leaf')>();
	return {
		...actual,
		openFileAndFocus: leafNavMock.openFileAndFocus,
		getLeafForFileNavigation: leafNavMock.getLeafForFileNavigation
	};
});

vi.mock('../../src/ui/LoreHoverPopover', () => ({
	LoreHoverPopover: class {
		static closeAll(): void {}
		static closeForDocument(): void {}
	}
}));

vi.mock('../../src/ui/ChapterReferencePopover', () => ({
	ChapterReferencePopover: class {
		hide(): void {}
	}
}));

vi.mock('../../src/ui/ProofreadingPopover', () => ({
	ProofreadingPopover: class {
		hide(): void {}
	}
}));

vi.mock('../../src/ui/components/CardImportanceButton', () => ({
	createCardImportanceButton: () => undefined
}));

vi.mock('../../src/ui/components/StickyNoteParagraphEditor', () => ({
	createStickyNoteParagraphEditor: (container: { createDiv: (opts: { cls: string }) => Record<string, unknown> }, initial: string, cls: string) => {
		const editor = container.createDiv({ cls });
		editor.value = initial;
		return editor;
	}
}));

describe('getDocumentBodyStartOffset', () => {
	it('handles no frontmatter, standard frontmatter, BOM + ellipsis delimiter, frontmatter-only, and unclosed frontmatter', () => {
		const plain = EditorState.create({ doc: 'Body text only\nSecond line' }).doc;
		expect(getDocumentBodyStartOffset(plain)).toBe(0);

		const standardText = '---\nsynopsis: Hero appears\n---\nHero walked in.';
		const standard = EditorState.create({ doc: standardText }).doc;
		expect(getDocumentBodyStartOffset(standard)).toBe(standardText.indexOf('Hero walked in.'));

		const bomText = '\uFEFF---\nsynopsis: note\n...\nChapter body';
		const bom = EditorState.create({ doc: bomText }).doc;
		expect(getDocumentBodyStartOffset(bom)).toBe(bomText.indexOf('Chapter body'));

		const fmOnlyText = '---\nsynopsis: only metadata\n---';
		const fmOnly = EditorState.create({ doc: fmOnlyText }).doc;
		expect(getDocumentBodyStartOffset(fmOnly)).toBe(fmOnly.length);

		const unclosed = EditorState.create({ doc: '---\nsynopsis: missing close\nBody line' }).doc;
		expect(getDocumentBodyStartOffset(unclosed)).toBe(0);
	});
});

describe('editor extensions skip YAML frontmatter', () => {
	it('CharacterHoverExtension skips lore names in frontmatter and preserves body offsets & per-line occurrence', () => {
		const file = { path: 'Book/chapter.md' } as TFile;
		const manager = {
			cacheVersion: 1,
			getBookPathForFile: vi.fn(() => 'Book'),
			getCharactersForBook: vi.fn(() => ['Hero']),
			getCharacterFile: vi.fn(() => null)
		};
		const extension = buildCharacterHoverExtension({ workspace: {} } as App, {
			characterManager: manager,
			settings: { enableLorePopover: true, enableMobileLorePopover: true, lorePopoverCollapse: false }
		} as unknown as CharacterHoverPlugin) as unknown as {
			create(view: EditorView): { decorations: DecorationSet; destroy(): void };
		};

		const text = '---\nsynopsis: Hero\n---\nHero met Hero';
		const bodyStart = text.indexOf('Hero met Hero');
		const doc = EditorState.create({ doc: text }).doc;
		const view = {
			state: { doc, field: () => ({ file }) },
			visibleRanges: [{ from: 0, to: doc.length }]
		} as unknown as EditorView;

		const instance = extension.create(view);
		const matches: Array<{ from: number; to: number; occ: string }> = [];
		instance.decorations.between(0, doc.length, (from, to, dec) => {
			matches.push({ from, to, occ: dec.spec.attributes['data-character-occurrence'] as string });
		});
		expect(matches).toEqual([
			{ from: bodyStart, to: bodyStart + 4, occ: '1' },
			{ from: bodyStart + 9, to: bodyStart + 13, occ: '2' }
		]);
		instance.destroy();
	});

	it('ProofreadingExtension never scans frontmatter text even with expansion margin', () => {
		const file = { path: 'Book/chapter.md' } as TFile;
		const scannedSlices: string[] = [];
		const scan = vi.fn((slice: string) => {
			scannedSlices.push(slice);
			const idx = slice.indexOf('teh');
			if (idx === -1) return [];
			return [{
				from: idx,
				to: idx + 3,
				ruleId: 'user_wrong:teh',
				type: 'wrong_word',
				original: 'teh',
				suggestions: ['the'],
				message: ''
			}];
		});

		const plugin = {
			settings: { proofreading: { enabled: true, enableGlobal: true } },
			proofreadingManager: {
				onRefresh: () => () => undefined,
				isFileInsideDictionary: () => false,
				getMaxPatternLength: () => 20,
				scan,
				isIgnored: () => false
			}
		} as unknown as WebNovelAssistantPlugin;

		const extension = buildProofreadingExtension({ workspace: { iterateAllLeaves: vi.fn() } } as unknown as App, plugin) as unknown as {
			create(view: EditorView): { decorations: DecorationSet; destroy(): void };
		};

		const text = '---\nsynopsis: teh\n---\nteh body';
		const bodyStart = text.indexOf('teh body');
		const doc = EditorState.create({ doc: text }).doc;
		const view = {
			dom: { ownerDocument: { defaultView: null } },
			state: { doc, field: () => ({ file }) },
			visibleRanges: [{ from: 0, to: doc.length }]
		} as unknown as EditorView;

		const instance = extension.create(view);
		expect(scannedSlices).toEqual(['teh body']);
		const ranges: Array<{ from: number; to: number }> = [];
		instance.decorations.between(0, doc.length, (from, to) => { ranges.push({ from, to }); });
		expect(ranges).toEqual([{ from: bodyStart, to: bodyStart + 3 }]);
		instance.destroy();
	});

	it('ChapterReferenceExtension skips quote matches inside frontmatter while decorating body matches', () => {
		const file = { path: 'Book/chapter.md' } as TFile;
		const refs: ChapterReferenceItem[] = [{
			id: 'ref-1',
			type: 'timeline',
			quote: 'Secret phrase',
			description: 'desc',
			sourceFile: file
		}];
		const service = {
			onRefresh: () => () => undefined,
			isAnyReferenceEnabled: () => true,
			getReferencesSync: () => refs,
			prefetchReferences: vi.fn()
		};
		const extension = buildChapterReferenceExtension({ workspace: {} } as App, {
			chapterReferenceService: service
		} as unknown as WebNovelAssistantPlugin) as unknown as {
			create(view: EditorView): { decorations: DecorationSet; destroy(): void };
		};

		const text = '---\nsynopsis: Secret phrase\n---\nSecret phrase in body';
		const bodyStart = text.indexOf('Secret phrase in body');
		const doc = EditorState.create({ doc: text }).doc;
		const view = {
			state: { doc, field: () => ({ file }) },
			visibleRanges: [{ from: 0, to: doc.length }],
			dispatch: vi.fn()
		} as unknown as EditorView;

		const instance = extension.create(view);
		const ranges: Array<{ from: number; to: number }> = [];
		instance.decorations.between(0, doc.length, (from, to) => { ranges.push({ from, to }); });
		expect(ranges).toEqual([{ from: bodyStart, to: bodyStart + 'Secret phrase'.length }]);
		instance.destroy();
	});
});

describe('ChapterCard title navigation waits for pending synopsis write', () => {
	it('blurs active synopsis editor and awaits processFrontMatter before opening chapter', async () => {
		const dom = createMockDom();
		const prevDocument = (globalThis as unknown as { document?: Document }).document;
		const prevWindow = (globalThis as unknown as { window?: Window }).window;
		(globalThis as unknown as { document: Document }).document = dom.document as unknown as Document;
		(globalThis as unknown as { window: { setTimeout: () => number } }).window = { setTimeout: () => 0 };
		try {
		leafNavMock.openFileAndFocus.mockClear();
		leafNavMock.getLeafForFileNavigation.mockClear();

		let resolveWrite!: () => void;
		let writeCompleted = false;
		const processFrontMatter = vi.fn((_file: TFile, updater: (fm: Record<string, unknown>) => void) => {
			updater({});
			return new Promise<void>(resolve => {
				resolveWrite = () => {
					writeCompleted = true;
					resolve();
				};
			});
		});

		let openSawCompletedWrite: boolean | null = null;
		leafNavMock.openFileAndFocus.mockImplementation(async () => {
			openSawCompletedWrite = writeCompleted;
		});

		const file = { path: 'Book/01.md', basename: '01', name: '01.md', extension: 'md', parent: { path: 'Book' } } as unknown as TFile;
		const app = {
			metadataCache: { getFileCache: () => ({ frontmatter: {} }) },
			fileManager: { processFrontMatter },
			vault: { cachedRead: vi.fn(async () => '') },
			workspace: { trigger: vi.fn() }
		} as unknown as App;
		const plugin = {
			menuManager: { toggleExcludeFromWordCount: vi.fn() },
			cacheManager: { getFileCache: () => 0 },
			calculateAccurateWords: () => 0,
			writingJourneyService: { changeChapterStatus: vi.fn() }
		} as unknown as ChapterCardPlugin;

		const grid = dom.document.createDiv();
		const card = ChapterCard.render(grid as unknown as HTMLElement, file, app, plugin) as unknown as {
			querySelector: (selector: string) => unknown;
		};

		// Mock DOM's querySelector only supports a single selector token; bridge comma-separated lookup for the test.
		const origQuerySelector = card.querySelector.bind(card);
		card.querySelector = (selector: string) => {
			for (const part of selector.split(',')) {
				const found = origQuerySelector(part.trim());
				if (found) return found;
			}
			return null;
		};

		// Patch hide/show/appendText for minimal mock elements created during inline edit.
		const attachElementHelpers = (node: Record<string, unknown> | null) => {
			if (!node) return;
			node.hide ??= () => { node.hidden = true; };
			node.show ??= () => { node.hidden = false; };
			node.appendText ??= (t: string) => {
				node.textContent = `${String(node.textContent ?? '')}${t}`;
			};
			if (typeof node.createEl === 'function') {
				const origCreateEl = node.createEl as (...args: unknown[]) => Record<string, unknown>;
				node.createEl = (...args: unknown[]) => {
					const created = origCreateEl.apply(node, args);
					attachElementHelpers(created);
					return created;
				};
			}
			if (Array.isArray(node.children)) {
				for (const child of node.children) attachElementHelpers(child as Record<string, unknown>);
			}
		};
		attachElementHelpers(card as unknown as Record<string, unknown>);

		// Open inline synopsis editor
		const contentEl = card.querySelector('.wn-corkboard-card-content') as unknown as { onclick?: () => void };
		contentEl.onclick?.();
		const editor = card.querySelector('.wn-corkboard-textarea') as unknown as {
			value: string;
			blur: () => void;
			onblur?: () => void;
		};
		expect(editor).toBeTruthy();
		editor.value = 'Updated synopsis';
		editor.blur = () => {
			editor.onblur?.();
		};

		// Click title while synopsis editor is still open
		const titleEl = card.querySelector('.wn-corkboard-card-title') as unknown as { onclick?: () => void };
		titleEl.onclick?.();

		await Promise.resolve();
		await Promise.resolve();
		expect(processFrontMatter).toHaveBeenCalledTimes(1);
		expect(leafNavMock.openFileAndFocus).not.toHaveBeenCalled();

		// Finish processFrontMatter -> now openFileAndFocus should run
		resolveWrite();
		for (let i = 0; i < 10; i++) await Promise.resolve();
		expect(leafNavMock.openFileAndFocus).toHaveBeenCalledTimes(1);
		expect(openSawCompletedWrite).toBe(true);
		} finally {
			(globalThis as unknown as { document?: Document }).document = prevDocument;
			(globalThis as unknown as { window?: Window }).window = prevWindow;
		}
	});
});
