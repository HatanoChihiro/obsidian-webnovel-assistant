import { describe, it, expect, vi, afterEach } from 'vitest';
import { LoreAppearanceTableRenderer } from '../../src/ui/components/lore/LoreAppearanceTableRenderer';
import { GraphRenderer } from '../../src/ui/components/GraphRenderer';
import type { LoreEntry, LoreSnapshot } from '../../src/services/CharacterManager';
import { Component, TFile } from '../mocks/obsidian';

interface FakeNode {
	className: string;
	textContent: string;
	attrs: Record<string, string>;
	children: FakeNode[];
	parent: FakeNode | null;
	checked: boolean;
	disabled: boolean;
	listeners: Map<string, Array<(e?: unknown) => void>>;
	addClass: (c: string) => void;
	removeClass: (c: string) => void;
	toggleClass: (c: string, force?: boolean) => void;
	hasClass: (c: string) => boolean;
	setAttr: (k: string, v: string) => void;
	setAttribute: (k: string, v: string) => void;
	getAttribute: (k: string) => string | null;
	setText: (t: string) => void;
	setCssProps: (p: Record<string, string>) => void;
	setCssStyles: (p: Record<string, string>) => void;
	addEventListener: (type: string, fn: (e?: unknown) => void) => void;
	dispatch: (type: string, event?: unknown) => void;
	empty: () => void;
	remove: () => void;
	createDiv: (arg?: string | { cls?: string; text?: string }) => FakeNode;
	createSpan: (arg?: string | { cls?: string; text?: string }) => FakeNode;
	createEl: (tag: string, arg?: { cls?: string; type?: string; text?: string }) => FakeNode;
	appendChild: (c: FakeNode) => FakeNode;
	querySelector: (sel: string) => FakeNode | null;
	querySelectorAll: (sel: string) => FakeNode[];
	ownerDocument: { defaultView: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } };
}

function createFakeEl(cls = '', text = '', parent: FakeNode | null = null): FakeNode {
	const ownerDocument = parent?.ownerDocument ?? {
		defaultView: {
			setTimeout: window.setTimeout.bind(window),
			clearTimeout: window.clearTimeout.bind(window),
		},
	};
	const el: FakeNode = {
		className: cls,
		textContent: text,
		attrs: {},
		children: [],
		parent,
		checked: false,
		disabled: false,
		listeners: new Map(),
		ownerDocument,
		addClass(c: string) {
			const parts = new Set(el.className.split(/\s+/).filter(Boolean));
			for (const p of c.split(/\s+/).filter(Boolean)) parts.add(p);
			el.className = Array.from(parts).join(' ');
		},
		removeClass(c: string) {
			const removeSet = new Set(c.split(/\s+/).filter(Boolean));
			el.className = el.className.split(/\s+/).filter(x => x && !removeSet.has(x)).join(' ');
		},
		toggleClass(c: string, force?: boolean) {
			if (force === true) el.addClass(c);
			else if (force === false) el.removeClass(c);
			else if (el.hasClass(c)) el.removeClass(c);
			else el.addClass(c);
		},
		hasClass(c: string) {
			return el.className.split(/\s+/).includes(c);
		},
		setAttr(k: string, v: string) { el.attrs[k] = v; },
		setAttribute(k: string, v: string) { el.attrs[k] = v; },
		getAttribute(k: string) { return el.attrs[k] ?? null; },
		setText(t: string) { el.textContent = t; },
		setCssProps: vi.fn(),
		setCssStyles: vi.fn(),
		addEventListener(type: string, fn: (e?: unknown) => void) {
			const list = el.listeners.get(type) ?? [];
			list.push(fn);
			el.listeners.set(type, list);
		},
		dispatch(type: string, event: unknown = { stopPropagation: () => {}, preventDefault: () => {} }) {
			for (const fn of el.listeners.get(type) ?? []) {
				fn(event);
			}
		},
		empty() {
			for (const child of el.children) child.parent = null;
			el.children = [];
		},
		remove() {
			if (el.parent) {
				el.parent.children = el.parent.children.filter(c => c !== el);
				el.parent = null;
			}
		},
		createDiv(arg) {
			const c = typeof arg === 'string'
				? createFakeEl(arg, '', el)
				: createFakeEl(arg?.cls || '', arg?.text || '', el);
			el.children.push(c);
			return c;
		},
		createSpan(arg) {
			const s = typeof arg === 'string'
				? createFakeEl(arg, '', el)
				: createFakeEl(arg?.cls || '', arg?.text || '', el);
			el.children.push(s);
			return s;
		},
		createEl(_tag, arg) {
			const e = createFakeEl(arg?.cls || '', arg?.text || '', el);
			el.children.push(e);
			return e;
		},
		appendChild(c: FakeNode) {
			c.parent = el;
			el.children.push(c);
			return c;
		},
		querySelector(sel: string) {
			return el.querySelectorAll(sel)[0] ?? null;
		},
		querySelectorAll(sel: string) {
			const classes = sel.split('.').filter(Boolean);
			const out: FakeNode[] = [];
			const walk = (node: FakeNode) => {
				if (classes.every(c => node.hasClass(c))) out.push(node);
				for (const child of node.children) walk(child);
			};
			for (const child of el.children) walk(child);
			return out;
		},
	};
	return el;
}

describe('LoreAppearanceTableRenderer (Batch 6 regressions)', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('batches getLoreSnapshot calls to <= 16 concurrent and isolates per-entry errors with fallback type resolution', async () => {
		vi.spyOn(GraphRenderer, 'getThemeColors').mockReturnValue({
			typePalette: ['#7f6df2', '#22c55e'],
			protagonistTypeColor: '#ef4444',
		} as never);

		const entries: LoreEntry[] = Array.from({ length: 25 }, (_, i) => ({
			file: new TFile(`角色${i + 1}.md`, `书/设定/角色${i + 1}.md`),
			heading: `角色${i + 1}`,
			type: '配角',
		}));
		const entryMap = new Map(entries.map(e => [e.heading, e]));
		const chapter = new TFile('第1章.md', '书/第1章.md');

		let inFlight = 0;
		let peakInFlight = 0;
		const getLoreSnapshot = vi.fn(async (entry: LoreEntry): Promise<LoreSnapshot | null> => {
			inFlight++;
			if (inFlight > peakInFlight) peakInFlight = inFlight;
			await new Promise(resolve => setTimeout(resolve, 4));
			inFlight--;
			if (entry.heading === '角色1') {
				throw new Error('transient snapshot error');
			}
			return {
				name: entry.heading,
				heading: entry.heading,
				type: '主角',
				category: 'default',
				categoryDisplayName: '人物',
				filePath: entry.file.path,
				rawChunk: '',
				aliases: '',
				body: '',
				relations: [],
				evolutions: [],
				isSingleFile: true,
				isBorrowed: false,
				file: entry.file,
			};
		});

		const app = {
			metadataCache: {
				getFileCache: vi.fn((f: TFile) => {
					if (f === chapter) return { frontmatter: { lore: ['角色1×2', '角色2×1'] } };
					return { frontmatter: { type: '回退类型' } };
				}),
			},
			vault: {
				cachedRead: vi.fn().mockResolvedValue(''),
			},
		};

		const container = createFakeEl('root');
		await LoreAppearanceTableRenderer.render({
			container: container as unknown as HTMLElement,
			app: app as never,
			files: [chapter] as never,
			currentBookPath: '书',
			bookPath: '书',
			allCharacters: entries.map(e => e.heading),
			orderedLoreEntries: entries,
			activeFilePath: '',
			enableSmartChapterSort: true,
			getCharacterFile: (_b, name) => entryMap.get(name) ?? null,
			getLoreSnapshot,
			describeLoreGroup: () => ({ groupKey: 'grp', displayName: '人物' }),
			onActiveFileChange: vi.fn(),
			ownerComponent: new Component() as never,
		});

		expect(getLoreSnapshot).toHaveBeenCalledTimes(25);
		expect(peakInFlight).toBeGreaterThan(1);
		expect(peakInFlight).toBeLessThanOrEqual(16);
		// Should still render all 25 rows despite entry 1 throwing
		expect(container.querySelectorAll('.wn-lore-appearance-item').length).toBe(25);
	});

	it('expands/collapses rows in-place without recreating sibling rows and resolves theme colors only once', async () => {
		const themeSpy = vi.spyOn(GraphRenderer, 'getThemeColors').mockReturnValue({
			typePalette: ['#7f6df2'],
			protagonistTypeColor: '#ef4444',
		} as never);

		const entry1: LoreEntry = { file: new TFile('林默.md', '书/设定/林默.md'), heading: '林默', type: '主角' };
		const entry2: LoreEntry = { file: new TFile('苏青.md', '书/设定/苏青.md'), heading: '苏青', type: '同伴' };
		const entry3: LoreEntry = { file: new TFile('陆离.md', '书/设定/陆离.md'), heading: '陆离', type: '配角' };
		const entryMap = new Map([
			['林默', entry1],
			['苏青', entry2],
			['陆离', entry3],
		]);
		const ch1 = new TFile('第1章.md', '书/第1章.md');

		const app = {
			metadataCache: {
				getFileCache: vi.fn((f: TFile) => {
					if (f === ch1) return { frontmatter: { lore: ['林默×3', '苏青×1'] } };
					return { frontmatter: {} };
				}),
			},
			vault: { cachedRead: vi.fn().mockResolvedValue('') },
		};

		const container = createFakeEl('root');
		await LoreAppearanceTableRenderer.render({
			container: container as unknown as HTMLElement,
			app: app as never,
			files: [ch1] as never,
			currentBookPath: '书',
			bookPath: '书',
			allCharacters: ['林默', '苏青', '陆离'],
			orderedLoreEntries: [entry1, entry2, entry3],
			activeFilePath: '',
			enableSmartChapterSort: true,
			getCharacterFile: (_b, name) => entryMap.get(name) ?? null,
			describeLoreGroup: () => ({ groupKey: 'grp', displayName: '人物' }),
			onActiveFileChange: vi.fn(),
			ownerComponent: new Component() as never,
		});

		expect(themeSpy).toHaveBeenCalledTimes(1);

		const items = container.querySelectorAll('.wn-lore-appearance-item');
		expect(items.length).toBe(3);
		const row1 = items[0].querySelector('.wn-lore-appearance-row')!;
		const row1Btn = items[0].querySelector('.wn-lore-appearance-expand-btn')!;
		const siblingItem2 = items[1];
		const expandAllBtn = container.querySelector('.wn-lore-appearance-expand-all-btn')!;

		expect(row1Btn.getAttribute('aria-expanded')).toBe('false');
		expect(items[0].querySelector('.wn-lore-appearance-detail')).toBeNull();

		// Expand row 1 in-place
		row1.dispatch('click');
		expect(row1Btn.getAttribute('aria-expanded')).toBe('true');
		expect(items[0].hasClass('is-expanded')).toBe(true);
		expect(items[0].querySelector('.wn-lore-appearance-detail')).not.toBeNull();
		// Sibling row DOM element identity MUST stay unchanged
		expect(container.querySelectorAll('.wn-lore-appearance-item')[1]).toBe(siblingItem2);
		expect(themeSpy).toHaveBeenCalledTimes(1);

		// Collapse row 1 in-place
		row1Btn.dispatch('click');
		expect(row1Btn.getAttribute('aria-expanded')).toBe('false');
		expect(items[0].hasClass('is-expanded')).toBe(false);
		expect(items[0].querySelector('.wn-lore-appearance-detail')).toBeNull();
		expect(container.querySelectorAll('.wn-lore-appearance-item')[1]).toBe(siblingItem2);

		// Toggle include-zero off -> hides '陆离' (0 appearances) and still reuses theme colors
		const zeroCheckbox = container.querySelector('.wn-lore-appearance-zero-checkbox')!;
		zeroCheckbox.checked = false;
		zeroCheckbox.dispatch('change');
		expect(container.querySelectorAll('.wn-lore-appearance-item').length).toBe(2);
		expect(themeSpy).toHaveBeenCalledTimes(1);

		// Expand all / collapse all
		expandAllBtn.dispatch('click');
		expect(container.querySelectorAll('.wn-lore-appearance-detail').length).toBe(2);
		expect(themeSpy).toHaveBeenCalledTimes(1);
	});
});
