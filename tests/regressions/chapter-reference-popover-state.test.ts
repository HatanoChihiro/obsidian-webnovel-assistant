import { describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import { ForeshadowingStatus } from '../../src/types/foreshadowing';
import type { ChapterReferenceItem } from '../../src/types/reference';
import { getTimelineTypeColor } from '../../src/utils/timelineColors';

class MockElement extends EventTarget {
	className = '';
	children: MockElement[] = [];
	attributes = new Map<string, string>();
	cssProps = new Map<string, string>();
	parentNode: MockElement | null = null;
	isConnected = true;
	style = {
		setProperty: (key: string, value: string) => {
			this.cssProps.set(key, value);
		}
	};

	constructor(public tag: string, opts?: string | { cls?: string; text?: string }) {
		super();
		if (typeof opts === 'string') {
			this.className = opts;
		} else if (opts?.cls) {
			this.className = opts.cls;
		}
	}

	addClass(...classes: string[]): void {
		const set = new Set(this.className.split(/\s+/).filter(Boolean));
		for (const c of classes) {
			for (const token of c.split(/\s+/).filter(Boolean)) set.add(token);
		}
		this.className = [...set].join(' ');
	}

	hasClass(cls: string): boolean {
		return this.className.split(/\s+/).includes(cls);
	}

	setAttribute(name: string, value: string): void {
		this.attributes.set(name, value);
	}

	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}

	setCssProps(props: Record<string, string>): void {
		for (const [k, v] of Object.entries(props)) this.cssProps.set(k, v);
	}

	setCssStyles(): void {}

	createDiv(opts?: string | { cls?: string; text?: string }): MockElement {
		const child = new MockElement('div', opts);
		child.parentNode = this;
		this.children.push(child);
		return child;
	}

	createSpan(opts?: string | { cls?: string; text?: string }): MockElement {
		const child = new MockElement('span', opts);
		child.parentNode = this;
		this.children.push(child);
		return child;
	}

	createEl(tag: string, opts?: { cls?: string; type?: string; text?: string }): MockElement {
		const child = new MockElement(tag, opts);
		child.parentNode = this;
		this.children.push(child);
		return child;
	}

	appendChild(child: MockElement): MockElement {
		child.parentNode = this;
		this.children.push(child);
		return child;
	}

	remove(): void {
		if (!this.parentNode) return;
		this.parentNode.children = this.parentNode.children.filter(c => c !== this);
		this.parentNode = null;
	}

	contains(node: unknown): boolean {
		if (node === this) return true;
		return this.children.some(child => child.contains(node));
	}

	getBoundingClientRect() {
		return { top: 0, bottom: 160, left: 0, right: 320, width: 320, height: 160 };
	}

	matches(): boolean {
		return true;
	}

	queryAllByClass(cls: string): MockElement[] {
		const out: MockElement[] = [];
		if (this.hasClass(cls)) out.push(this);
		for (const child of this.children) out.push(...child.queryAllByClass(cls));
		return out;
	}
}

vi.mock('obsidian', () => ({
	Component: class {
		load(): void {}
		unload(): void {}
		registerDomEvent(): void {}
	},
	TFile: class {},
	TFolder: class {},
	Platform: { isMobile: false }
}));

vi.mock('../../src/ui/ProofreadingPopover', () => ({
	ProofreadingPopover: class {
		static closeForDocument(): void {}
	}
}));

import { ChapterReferencePopover } from '../../src/ui/ChapterReferencePopover';
import { ChapterReferenceService } from '../../src/services/ChapterReferenceService';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';

function createPopoverHost() {
	const ownerWindow = Object.assign(new EventTarget(), {
		setTimeout: (handler: () => void, timeout?: number) => globalThis.setTimeout(handler, timeout) as unknown as number,
		clearTimeout: (id: number) => globalThis.clearTimeout(id),
		innerWidth: 1200,
		innerHeight: 800,
		MutationObserver: class {
			observe(): void {}
			disconnect(): void {}
		}
	}) as unknown as Window;
	const body = new MockElement('body');
	const ownerDocument = { defaultView: ownerWindow, body } as unknown as Document;
	const anchor = new MockElement('span', 'wn-reference-match');
	Object.assign(anchor, {
		ownerDocument,
		getBoundingClientRect: () => ({ top: 100, bottom: 120, left: 40, right: 140, width: 100, height: 20 })
	});
	body.appendChild(anchor);
	return { body, anchor: anchor as unknown as HTMLElement };
}

describe('ChapterReferencePopover state-matched styling attributes', () => {
	const tlFile = { path: 'Book/Timeline.md' } as TFile;
	const fsFile = { path: 'Book/Foreshadowing.md' } as TFile;

	it('applies timeline eventType attribute, has-type-color class, and matching color variable', () => {
		const { body, anchor } = createPopoverHost();
		const timelineTypes = ['主线', '支线', '回忆'];
		const items: ChapterReferenceItem[] = [
			{ id: 'tl-1', type: 'timeline', quote: 'A', description: 'Main event', eventType: ' 主线 ', sourceFile: tlFile },
			{ id: 'tl-2', type: 'timeline', quote: 'B', description: 'Untyped event', sourceFile: tlFile }
		];

		const popover = new ChapterReferencePopover(anchor, items, {} as App, true, undefined, { timelineTypes });
		try {
			const cards = body.queryAllByClass('wn-reference-popover-item');
			expect(cards).toHaveLength(2);

			expect(cards[0].getAttribute('data-timeline-type')).toBe('主线');
			expect(cards[0].hasClass('has-type-color')).toBe(true);
			expect(cards[0].cssProps.get('--wn-timeline-type-color')).toBe(getTimelineTypeColor('主线', timelineTypes));

			expect(cards[1].getAttribute('data-timeline-type')).toBeNull();
			expect(cards[1].hasClass('has-type-color')).toBe(false);
			expect(cards[1].cssProps.get('--wn-timeline-type-color')).toBeUndefined();
		} finally {
			popover.hide();
		}
	});

	it('applies foreshadowing status, kind, stage, and deduplicated tags across all statuses', () => {
		const { body, anchor } = createPopoverHost();
		const statuses = [
			ForeshadowingStatus.Planned,
			ForeshadowingStatus.Pending,
			ForeshadowingStatus.PartiallyRecovered,
			ForeshadowingStatus.Recovered,
			ForeshadowingStatus.Deprecated
		];
		const items: ChapterReferenceItem[] = statuses.map((status, idx) => ({
			id: 'fs-' + idx,
			type: 'foreshadowing',
			quote: 'Q' + idx,
			description: 'D' + idx,
			kind: idx === 2 || idx === 3 ? 'recovery' : 'creation',
			status,
			stageType: idx === 2 ? 'stage' : idx === 3 ? 'final' : undefined,
			tags: idx === 1 ? [' 人物 ', '线索', '人物', '  '] : [],
			sourceFile: fsFile
		}));

		const popover = new ChapterReferencePopover(anchor, items, {} as App, true);
		try {
			const cards = body.queryAllByClass('wn-reference-popover-item');
			expect(cards).toHaveLength(5);

			statuses.forEach((status, idx) => {
				expect(cards[idx].getAttribute('data-foreshadowing-status')).toBe(status);
				expect(cards[idx].getAttribute('data-foreshadowing-kind')).toBe(idx === 2 || idx === 3 ? 'recovery' : 'creation');
			});
			expect(cards[0].getAttribute('data-foreshadowing-stage')).toBeNull();
			expect(cards[2].getAttribute('data-foreshadowing-stage')).toBe('stage');
			expect(cards[3].getAttribute('data-foreshadowing-stage')).toBe('final');
			expect(cards[1].getAttribute('data-foreshadowing-tags')).toBe('人物 线索');
			expect(cards[0].getAttribute('data-foreshadowing-tags')).toBeNull();
		} finally {
			popover.hide();
		}
	});
});

describe('ChapterReferenceService timeline item type resolution', () => {
	it('uses each matched timeline item type instead of node.type for multi-item nodes, and falls back for legacy nodes', async () => {
		const folder = { path: 'Book', isRoot: () => false, parent: null };
		const chapterFile = Object.assign(new TFile(), {
			path: 'Book/Chapter1.md',
			basename: 'Chapter1',
			name: 'Chapter1.md',
			extension: 'md',
			parent: folder,
			stat: { mtime: 100, size: 200 }
		}) as unknown as TFile;
		const timelineFile = Object.assign(new TFile(), {
			path: 'Book/Timeline.md',
			basename: 'Timeline',
			name: 'Timeline.md',
			extension: 'md',
			parent: folder,
			stat: { mtime: 100, size: 200 }
		}) as unknown as TFile;

		const multiEntry = {
			time: '进山第一日',
			type: '暗线',
			lores: ['角色甲'],
			rawBlock: '## 进山第一日',
			description: '节点描述',
			chapter: 'Chapter1',
			items: [
				{ description: '事件一', chapter: 'Chapter1', origin: '原文一', type: '暗线', lores: ['角色甲'] },
				{ description: '事件二', chapter: 'Chapter1', origin: '原文二', type: '主线', lores: ['角色乙'] },
				{ description: '事件三', chapter: 'Chapter1', origin: '原文三', type: undefined }
			]
		};
		const legacyEntry = {
			time: '进山第二日',
			type: '回忆',
			lores: ['角色丙'],
			rawBlock: '## 进山第二日',
			description: '旧格式节点',
			chapter: 'Chapter1',
			items: [
				{ description: '旧事件', chapter: 'Chapter1', origin: '旧原文' }
			]
		};

		const app = {
			vault: {
				read: vi.fn(async () => 'timeline content'),
				cachedRead: vi.fn(async () => 'timeline content'),
				getAbstractFileByPath: vi.fn((path: string) =>
					path === timelineFile.path ? timelineFile : path === chapterFile.path ? chapterFile : null
				),
				on: vi.fn(() => ({})),
				offref: vi.fn()
			},
			metadataCache: {
				getFileCache: vi.fn(() => null),
				on: vi.fn(() => ({})),
				offref: vi.fn()
			}
		} as unknown as App;

		const plugin = {
			settings: {
				workspaceFolders: ['Book'],
				timeline: { fileName: 'Timeline', showEditorReferences: true, defaultTypes: ['主线', '支线', '回忆', '暗线'] },
				foreshadowing: { fileName: 'Foreshadowing', showEditorReferences: false }
			},
			getTrackedMarkdownFiles: vi.fn(() => [chapterFile]),
			getVaultMarkdownFiles: vi.fn(() => [chapterFile]),
			isPluginGeneratedFile: vi.fn(() => false),
			timelineManager: {
				findTimelineFile: vi.fn(() => timelineFile),
				parseEntries: vi.fn(() => [multiEntry, legacyEntry]),
				getTimelineNodesForChapter: vi.fn(() => [
					{ time: multiEntry.time, type: multiEntry.type, lores: multiEntry.lores, items: multiEntry.items, entry: multiEntry },
					{ time: legacyEntry.time, type: legacyEntry.type, lores: legacyEntry.lores, items: legacyEntry.items, entry: legacyEntry }
				])
			},
			foreshadowingManager: {
				findForeshadowingFile: vi.fn(() => null),
				parseEntries: vi.fn(() => [])
			}
		} as unknown as WebNovelAssistantPlugin;

		const service = new ChapterReferenceService(app, plugin);
		await service.prefetchReferences(chapterFile);
		const refs = service.getReferencesSync(chapterFile);

		expect(refs).not.toBeNull();
		const timelineRefs = (refs ?? []).filter(item => item.type === 'timeline');
		expect(timelineRefs).toHaveLength(4);

		expect(timelineRefs[0].eventType).toBe('暗线');
		expect(timelineRefs[0].lores).toEqual(['角色甲']);

		expect(timelineRefs[1].eventType).toBe('主线');
		expect(timelineRefs[1].lores).toEqual(['角色乙']);

		expect(timelineRefs[2].eventType).toBeUndefined();
		expect(timelineRefs[2].lores).toBeUndefined();

		expect(timelineRefs[3].eventType).toBe('回忆');
		expect(timelineRefs[3].lores).toEqual(['角色丙']);
	});
});
