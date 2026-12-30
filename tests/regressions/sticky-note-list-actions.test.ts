import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile } from 'obsidian';
import type { StickyNoteState, ThemeScheme } from '../../src/types/settings';

const { mockIsMobile, mockIsDesktop, saveModalCallbacks, MockComponent } = vi.hoisted(() => {
	class HoistedMockComponent {
		load = vi.fn();
		unload = vi.fn();
		register = vi.fn();
		registerEvent = vi.fn();
	}
	return {
		mockIsMobile: vi.fn(() => false),
		mockIsDesktop: vi.fn(() => true),
		saveModalCallbacks: [] as Array<(fileName: string, folderPath: string) => void | Promise<void>>,
		MockComponent: HoistedMockComponent
	};
});

vi.mock('../../src/utils/platform', async () => {
	const actual = await vi.importActual<typeof import('../../src/utils/platform')>('../../src/utils/platform');
	return {
		...actual,
		isMobile: mockIsMobile,
		isDesktop: mockIsDesktop
	};
});

vi.mock('../../src/ui/StickyNote', () => ({
	ConfirmCloseModal: class {
		constructor(_app: unknown, _onSubmit: unknown) {}
		open(): void {}
	},
	SaveStickyNoteModal: class {
		constructor(_app: unknown, onSubmit: (fileName: string, folderPath: string) => void | Promise<void>) {
			saveModalCallbacks.push(onSubmit);
		}
		open(): void {}
	}
}));

vi.mock('obsidian', async () => {
	const actual = await vi.importActual<typeof import('obsidian')>('obsidian');
	return {
		...actual,
		Component: MockComponent,
		setIcon: vi.fn((el: HTMLElement, icon: string) => {
			el.setAttribute('data-icon', icon);
		}),
		MarkdownRenderer: {
			render: vi.fn(() => Promise.resolve())
		},
		FuzzySuggestModal: class {
			setPlaceholder(): void {}
			open(): void {}
		},
		Notice: vi.fn()
	};
});

import {
	StickyNoteListRenderer,
	type StickyNoteListRendererPlugin
} from '../../src/ui/components/StickyNoteListRenderer';

class MockEl {
	tagName: string;
	parentElement: MockEl | null = null;
	children: MockEl[] = [];
	private _className = '';
	textContent = '';
	type = '';
	tabIndex = 0;
	dataset: Record<string, string> = {};
	onclick: ((e: MouseEvent) => void) | null = null;
	cssProps: Record<string, string> = {};
	ownerDocument: MockDoc;
	private classes = new Set<string>();
	private attrs = new Map<string, string>();
	private listeners = new Map<string, Array<(e?: unknown) => void>>();

	constructor(doc: MockDoc, tag = 'div', cls = '') {
		this.ownerDocument = doc;
		this.tagName = tag.toUpperCase();
		this.className = cls;
	}

	get className(): string {
		return this._className;
	}

	set className(cls: string) {
		this.classes = new Set((cls || '').split(/\s+/).filter(Boolean));
		this._className = Array.from(this.classes).join(' ');
	}

	get isConnected(): boolean {
		return this.parentElement ? this.parentElement.isConnected : this === this.ownerDocument.body;
	}

	get firstChild(): MockEl | null {
		return this.children[0] ?? null;
	}

	get classList() {
		return {
			add: (...tokens: string[]) => {
				tokens.forEach(t => this.classes.add(t));
				this.className = Array.from(this.classes).join(' ');
			},
			remove: (...tokens: string[]) => {
				tokens.forEach(t => this.classes.delete(t));
				this.className = Array.from(this.classes).join(' ');
			},
			contains: (token: string) => this.classes.has(token),
			toggle: (token: string, force?: boolean) => {
				const next = force !== undefined ? force : !this.classes.has(token);
				if (next) this.classes.add(token);
				else this.classes.delete(token);
				this.className = Array.from(this.classes).join(' ');
				return next;
			}
		};
	}

	addClass(...tokens: string[]) { this.classList.add(...tokens); return this; }
	removeClass(...tokens: string[]) { this.classList.remove(...tokens); return this; }
	toggleClass(token: string, force?: boolean) { return this.classList.toggle(token, force); }
	hasClass(token: string) { return this.classes.has(token); }

	setAttribute(k: string, v: string) { this.attrs.set(k, v); }
	setAttr(k: string, v: string) { this.attrs.set(k, v); }
	getAttribute(k: string) { return this.attrs.get(k) ?? null; }
	setCssStyles(_s: Record<string, string>) {}
	setCssProps(props: Record<string, string>) { Object.assign(this.cssProps, props); }
	getBoundingClientRect() { return { top: 40, bottom: 64, left: 200, right: 224, width: 24, height: 24 }; }
	focus = vi.fn();

	addEventListener(type: string, fn: (e?: unknown) => void) {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	removeEventListener(type: string, fn: (e?: unknown) => void) {
		const list = this.listeners.get(type);
		if (!list) return;
		this.listeners.set(type, list.filter(item => item !== fn));
	}
	dispatchEvent(event: { type: string }) {
		for (const fn of this.listeners.get(event.type) ?? []) {
			fn(event);
		}
	}

	empty() {
		this.children.forEach(c => { c.parentElement = null; });
		this.children = [];
		this.textContent = '';
	}

	appendChild(child: MockEl) {
		if (child.parentElement) {
			child.parentElement.children = child.parentElement.children.filter(c => c !== child);
		}
		child.parentElement = this;
		this.children.push(child);
		return child;
	}

	appendText(text: string) {
		this.textContent += text;
		return this;
	}

	remove() {
		if (this.parentElement) {
			this.parentElement.children = this.parentElement.children.filter(c => c !== this);
			this.parentElement = null;
		}
	}

	contains(target: unknown): boolean {
		if (target === this) return true;
		return this.children.some(child => child.contains(target));
	}

	createDiv(opts?: string | { cls?: string; text?: string; attr?: Record<string, string> }) {
		const cls = typeof opts === 'string' ? opts : opts?.cls ?? '';
		const el = new MockEl(this.ownerDocument, 'div', cls);
		if (typeof opts === 'object') {
			if (opts.text) el.textContent = opts.text;
			if (opts.attr) {
				for (const [k, v] of Object.entries(opts.attr)) el.setAttribute(k, v);
			}
		}
		return this.appendChild(el);
	}

	createSpan(opts?: string | { cls?: string; text?: string }) {
		const cls = typeof opts === 'string' ? opts : opts?.cls ?? '';
		const el = new MockEl(this.ownerDocument, 'span', cls);
		if (typeof opts === 'object' && opts.text) el.textContent = opts.text;
		return this.appendChild(el);
	}

	createEl(tag: string, opts?: { cls?: string; text?: string; attr?: Record<string, string> }) {
		const el = new MockEl(this.ownerDocument, tag, opts?.cls ?? '');
		if (opts?.text) el.textContent = opts.text;
		if (opts?.attr) {
			for (const [k, v] of Object.entries(opts.attr)) el.setAttribute(k, v);
		}
		return this.appendChild(el);
	}

	private matches(selector: string): boolean {
		return selector.split(',').some(part => {
			let rest = part.trim();
			if (!rest) return false;
			if (rest.includes(' ')) {
				const tokens = rest.split(/\s+/);
				const tail = tokens.pop()!;
				if (!this.matches(tail)) return false;
				let cur = this.parentElement;
				while (tokens.length > 0 && cur) {
					if (cur.matches(tokens[tokens.length - 1])) tokens.pop();
					cur = cur.parentElement;
				}
				return tokens.length === 0;
			}
			const attrMatches = Array.from(rest.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g));
			rest = rest.replace(/\[[^\]]+\]/g, '');
			const classMatches = Array.from(rest.matchAll(/\.([a-zA-Z0-9_-]+)/g));
			rest = rest.replace(/\.[a-zA-Z0-9_-]+/g, '');
			if (rest && this.tagName !== rest.toUpperCase()) return false;
			if (!classMatches.every(m => this.classes.has(m[1]))) return false;
			return attrMatches.every(m => {
				const key = m[1];
				const expected = m[2];
				const actual = key.startsWith('data-')
					? this.dataset[key.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())]
					: this.getAttribute(key);
				return expected === undefined ? actual !== null && actual !== undefined : actual === expected;
			});
		});
	}

	querySelector(selector: string): MockEl | null {
		for (const child of this.children) {
			if (child.matches(selector)) return child;
			const found = child.querySelector(selector);
			if (found) return found;
		}
		return null;
	}

	querySelectorAll(selector: string): MockEl[] {
		const out: MockEl[] = [];
		for (const child of this.children) {
			if (child.matches(selector)) out.push(child);
			out.push(...child.querySelectorAll(selector));
		}
		return out;
	}
}

class MockDoc {
	body: MockEl;
	activeElement: MockEl | null = null;
	defaultView = {
		innerWidth: 390,
		innerHeight: 844,
		requestAnimationFrame: vi.fn(() => 1),
		cancelAnimationFrame: vi.fn(),
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
	};
	private listeners = new Map<string, Array<(e?: unknown) => void>>();

	constructor() {
		this.body = new MockEl(this, 'body');
	}

	addEventListener(type: string, fn: (e?: unknown) => void) {
		const list = this.listeners.get(type) ?? [];
		list.push(fn);
		this.listeners.set(type, list);
	}
	removeEventListener(type: string, fn: (e?: unknown) => void) {
		const list = this.listeners.get(type);
		if (!list) return;
		this.listeners.set(type, list.filter(item => item !== fn));
	}
}

function createHarness(initialNotes: StickyNoteState[], themes: ThemeScheme[]) {
	const doc = new MockDoc();
	const container = doc.body.createDiv({ cls: 'host' });
	let notes = initialNotes.map(n => ({ ...n }));
	const files = new Map<string, TFile>();

	const makeFile = (path: string) => {
		const f = Object.create(TFile.prototype) as TFile;
		f.path = path;
		f.basename = path.split('/').pop()?.replace(/\.md$/, '') ?? path;
		return f;
	};

	const vaultProcess = vi.fn(async (_file: TFile, fn: (data: string) => string) => fn(''));
	const vaultCreate = vi.fn(async (path: string, _content: string) => {
		const f = makeFile(path);
		files.set(path, f);
		return f;
	});

	const linked = initialNotes.find(n => n.filePath);
	if (linked?.filePath) {
		files.set(linked.filePath, makeFile(linked.filePath));
	}

	const app = {
		vault: {
			getAbstractFileByPath: vi.fn((path: string) => files.get(path) ?? null),
			read: vi.fn(async () => 'Synced doc content'),
			process: vaultProcess,
			create: vaultCreate
		}
	};

	const saveNotes = vi.fn(async (next: StickyNoteState[]) => {
		notes = next.map(n => ({ ...n }));
	});
	const updateNote = vi.fn((next: StickyNoteState) => {
		const idx = notes.findIndex(n => n.id === next.id);
		if (idx >= 0) notes[idx] = { ...next };
		else notes.push({ ...next });
	});

	const plugin: StickyNoteListRendererPlugin = {
		settings: {
			noteThemes: themes,
			nextNoteThemeIndex: 0,
			immersive: { immersiveNoteFontSize: 14 },
			stickyNoteAutoSave: false
		},
		stickyNoteManager: {
			getNotes: () => notes,
			updateNote,
			saveNotes,
			removeNoteAndWait: vi.fn(async () => {})
		},
		adaptiveDebounceManager: {
			debounceFixed: vi.fn((_k, fn) => fn()),
			cancel: vi.fn()
		},
		getVaultMarkdownFiles: () => Array.from(files.values()),
		saveSettings: vi.fn(async () => {})
	};

	const renderer = new StickyNoteListRenderer(
		app as never,
		plugin,
		container as unknown as HTMLElement,
		{ mode: 'side-panel' }
	);

	return {
		doc,
		container,
		renderer,
		getNotes: () => notes,
		setNotes: (next: StickyNoteState[]) => { notes = next.map(n => ({ ...n })); },
		updateNote,
		saveNotes,
		vaultProcess,
		vaultCreate
	};
}

const SAMPLE_THEMES: ThemeScheme[] = [
	{ bg: '#FDF3B8', text: '#2C3E50' },
	{ bg: '#D4EDDA', text: '#155724' },
	{ bg: '#CCE5FF', text: '#004085' }
];

describe('StickyNoteListRenderer save, color, and sync actions', () => {
	beforeEach(() => {
		saveModalCallbacks.length = 0;
		mockIsMobile.mockReturnValue(true);
		mockIsDesktop.mockReturnValue(false);
	});

	it('renders save, sync, edit, palette, and close buttons on mobile for linked notes and saves frontmatter-preserving content', async () => {
		const harness = createHarness([
			{
				id: 'linked-1',
				title: 'Chapter Note',
				filePath: 'Notes/ChapterNote.md',
				content: '---\ntags: [idea]\n---\nOriginal body',
				top: '0px', left: '0px', width: '240px', height: '240px',
				color: '#FDF3B8', textColor: '#2C3E50', themeIndex: 0,
				isEditing: true
			}
		], SAMPLE_THEMES);

		harness.renderer.render();
		const card = harness.container.querySelector('[data-note-id="linked-1"]')!;
		expect(card.querySelector('[data-action="toggle-floating"]')).toBeNull();
		const saveBtn = card.querySelector('.wn-sticky-note-save')!;
		expect(saveBtn).not.toBeNull();
		expect(card.querySelector('.wn-sticky-note-sync')).not.toBeNull();
		expect(card.querySelector('.wn-sticky-note-edit-toggle')).not.toBeNull();
		expect(card.querySelector('.wn-sticky-note-palette')).not.toBeNull();
		expect(card.querySelector('.webnovel-immersive-note-close')).not.toBeNull();

		const editor = card.querySelector('.wn-sticky-note-paragraph-editor')!;
		const lineEl = editor.querySelector('.wn-sticky-note-editor-line')!;
		lineEl.textContent = 'Updated body';
		editor.dispatchEvent({ type: 'input' });
		expect(saveBtn.hasClass('is-active')).toBe(true);

		saveBtn.onclick?.({ stopPropagation: vi.fn() } as unknown as MouseEvent);
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();

		expect(harness.vaultProcess).toHaveBeenCalledTimes(1);
		expect(harness.getNotes()[0].content).toBe('---\ntags: [idea]\n---\nUpdated body');
		expect(saveBtn.hasClass('is-active')).toBe(false);
	});

	it('saves a blank note to a new file and immediately shows the sync button, and syncNotesFromManager reacts to external filePath changes', async () => {
		const harness = createHarness([
			{
				id: 'blank-1',
				title: 'New Note',
				content: 'Draft idea',
				top: '0px', left: '0px', width: '240px', height: '240px',
				color: '#FDF3B8', textColor: '#2C3E50', themeIndex: 0,
				isEditing: false
			}
		], SAMPLE_THEMES);

		harness.renderer.render();
		let card = harness.container.querySelector('[data-note-id="blank-1"]')!;
		expect(card.querySelector('.wn-sticky-note-sync')).toBeNull();

		card.querySelector('.wn-sticky-note-save')!.onclick?.({ stopPropagation: vi.fn() } as unknown as MouseEvent);
		await Promise.resolve();
		expect(saveModalCallbacks).toHaveLength(1);

		await saveModalCallbacks[0]('SavedIdea', 'Notes');
		await Promise.resolve();

		expect(harness.vaultCreate).toHaveBeenCalledWith('Notes/SavedIdea.md', 'Draft idea');
		expect(harness.getNotes()[0].filePath).toBe('Notes/SavedIdea.md');
		expect(harness.getNotes()[0].title).toBe('SavedIdea');

		card = harness.container.querySelector('[data-note-id="blank-1"]')!;
		expect(card.querySelector('.wn-sticky-note-sync')).not.toBeNull();

		// External link change on another blank note also reveals sync button on syncNotesFromManager
		harness.setNotes([{ ...harness.getNotes()[0], filePath: undefined }]);
		harness.renderer.syncNotesFromManager();
		card = harness.container.querySelector('[data-note-id="blank-1"]')!;
		expect(card.querySelector('.wn-sticky-note-sync')).toBeNull();

		harness.setNotes([{ ...harness.getNotes()[0], filePath: 'Notes/SavedIdea.md' }]);
		harness.renderer.syncNotesFromManager();
		card = harness.container.querySelector('[data-note-id="blank-1"]')!;
		expect(card.querySelector('.wn-sticky-note-sync')).not.toBeNull();
	});

	it('opens palette popover on body, updates note theme immutably, and cleans up popover on destroy', () => {
		const originalNote: StickyNoteState = {
			id: 'color-1',
			title: 'Color Note',
			content: 'Hello',
			top: '0px', left: '0px', width: '240px', height: '240px',
			color: '#FDF3B8', textColor: '#2C3E50', themeIndex: 0,
			isEditing: false
		};
		const harness = createHarness([originalNote], SAMPLE_THEMES);
		harness.renderer.render();

		const card = harness.container.querySelector('[data-note-id="color-1"]')!;
		const paletteBtn = card.querySelector('.wn-sticky-note-palette')!;
		paletteBtn.onclick?.({ stopPropagation: vi.fn() } as unknown as MouseEvent);

		const popup = harness.doc.body.querySelector('.wn-sticky-note-list-palette-popup');
		expect(popup).not.toBeNull();
		expect(paletteBtn.getAttribute('aria-expanded')).toBe('true');

		const swatches = popup!.querySelectorAll('.wn-sticky-note-list-swatch');
		expect(swatches).toHaveLength(3);
		expect(swatches[0].hasClass('is-selected')).toBe(true);

		swatches[2].onclick?.({ stopPropagation: vi.fn() } as unknown as MouseEvent);

		expect(harness.doc.body.querySelector('.wn-sticky-note-list-palette-popup')).toBeNull();
		expect(originalNote.color).toBe('#FDF3B8');
		expect(harness.getNotes()[0].color).toBe('#CCE5FF');
		expect(harness.getNotes()[0].textColor).toBe('#004085');
		expect(harness.getNotes()[0].themeIndex).toBe(2);
		expect(card.dataset.noteSlot).toBe('3');
		expect(harness.saveNotes).toHaveBeenCalled();

		// Open again and verify destroy removes it
		paletteBtn.onclick?.({ stopPropagation: vi.fn() } as unknown as MouseEvent);
		expect(harness.doc.body.querySelector('.wn-sticky-note-list-palette-popup')).not.toBeNull();
		harness.renderer.destroy();
		expect(harness.doc.body.querySelector('.wn-sticky-note-list-palette-popup')).toBeNull();
	});
});
