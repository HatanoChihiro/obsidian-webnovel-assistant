import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('obsidian', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../mocks/obsidian')>();
	class PluginSettingTab {
		app: unknown;
		plugin: unknown;
		containerEl: HTMLElement = {} as HTMLElement;
		constructor(app: unknown, plugin: unknown) {
			this.app = app;
			this.plugin = plugin;
		}
		display(): void {}
		hide(): void {}
	}
	return {
		...actual,
		PluginSettingTab,
	};
});

import { CorkboardGridRenderer } from '../../src/ui/components/CorkboardGridRenderer';
import { ChapterCard } from '../../src/ui/components/ChapterCard';
import { AccurateCountSettingTab } from '../../src/ui/SettingsTab';
import * as effectsMod from '../../src/editor/proofreadingEffects';
import * as extMod from '../../src/editor/ProofreadingExtension';
import { TFile } from '../mocks/obsidian';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';

describe('Batch 5 architecture & DOM regressions', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('ProofreadingPopover <-> ProofreadingExtension circular dependency removed', () => {
		it('re-exports proofreading StateEffects from proofreadingEffects and ProofreadingPopover does not import ProofreadingExtension', () => {
			expect(extMod.forceProofreadingUpdate).toBe(effectsMod.forceProofreadingUpdate);
			expect(extMod.dismissProofreadingInstance).toBe(effectsMod.dismissProofreadingInstance);

			const popoverSource = fs.readFileSync(
				path.resolve(__dirname, '../../src/ui/ProofreadingPopover.ts'),
				'utf8'
			);
			expect(popoverSource).not.toContain('ProofreadingExtension');
			expect(popoverSource).toContain('proofreadingEffects');
		});
	});

	describe('CorkboardGridRenderer.render single-mount fragment', () => {
		it('groups volumes in insertion order and mounts once via createFragment', () => {
			vi.spyOn(ChapterCard, 'render').mockImplementation((parent, file) => {
				return parent.createDiv({ cls: 'wn-mock-card', text: file.basename });
			});

			const appendChild = vi.fn((node: unknown) => node);
			const makeNode = (cls?: string, text?: string) => {
				const children: unknown[] = [];
				const node = {
					className: cls || '',
					textContent: text || '',
					children,
					createDiv: (arg?: string | { cls?: string; text?: string }) => {
						const c = makeNode(typeof arg === 'string' ? arg : arg?.cls, typeof arg === 'string' ? undefined : arg?.text);
						children.push(c);
						return c;
					},
					createSpan: (arg?: { cls?: string; text?: string }) => {
						const s = makeNode(arg?.cls, arg?.text);
						children.push(s);
						return s;
					},
					setAttribute: vi.fn(),
					hasClass: () => false,
					addClass: vi.fn(),
					removeClass: vi.fn(),
					appendChild: (c: unknown) => { children.push(c); return c; },
				};
				return node;
			};

			const fragment = makeNode('fragment');
			const container = {
				...makeNode('container'),
				ownerDocument: {
					defaultView: {
						createFragment: vi.fn(() => fragment),
					},
				},
				appendChild,
			} as unknown as HTMLElement;

			const files = [
				new TFile('ch1.md', '书/第一卷/ch1.md'),
				new TFile('ch2.md', '书/第一卷/ch2.md'),
				new TFile('ch3.md', '书/第二卷/ch3.md'),
				new TFile('ch4.md', '书/第一卷/ch4.md'),
				new TFile('ch5.md', '书/第二卷/ch5.md'),
				new TFile('ch6.md', '书/第二卷/ch6.md'),
			];

			CorkboardGridRenderer.render({
				app: {} as never,
				plugin: {} as never,
				container,
				files: files as never,
				foreshadowingMap: new Map(),
				draggable: false,
				currentBookPath: '书',
				onSaveStateChange: vi.fn(),
				groupVolumeCards: true,
			});

			expect(appendChild).toHaveBeenCalledTimes(1);
			expect(appendChild).toHaveBeenCalledWith(fragment);
			expect(fragment.children.length).toBe(2);
			const titles = fragment.children.map((g: unknown) => {
				const header = (g as { children: Array<{ children: Array<{ textContent: string }> }> }).children[0];
				return header.children[1]?.textContent;
			});
			expect(titles).toEqual(['第一卷 (3)', '第二卷 (3)']);
		});

		it('falls back cleanly to mounting directly into container when createFragment is unavailable', () => {
			const cardRender = vi.spyOn(ChapterCard, 'render').mockImplementation((parent, file) => {
				return parent.createDiv({ cls: 'wn-mock-card', text: file.basename });
			});

			const makeNode = (cls?: string) => {
				const children: unknown[] = [];
				const node = {
					className: cls || '',
					children,
					createDiv: (arg?: string | { cls?: string; text?: string }) => {
						const c = makeNode(typeof arg === 'string' ? arg : arg?.cls);
						children.push(c);
						return c;
					},
					createSpan: () => makeNode(),
					hasClass: () => false,
					addClass: vi.fn(),
					removeClass: vi.fn(),
					appendChild: (c: unknown) => { children.push(c); return c; },
				};
				return node;
			};

			const container = {
				...makeNode('container'),
				ownerDocument: { defaultView: {} },
			} as unknown as HTMLElement;

			CorkboardGridRenderer.render({
				app: {} as never,
				plugin: {} as never,
				container,
				files: [new TFile('ch1.md', '书/ch1.md')] as never,
				foreshadowingMap: new Map(),
				draggable: false,
				currentBookPath: '书',
				onSaveStateChange: vi.fn(),
			});

			expect(cardRender).toHaveBeenCalledTimes(1);
			expect((container as unknown as { children: unknown[] }).children.length).toBe(1);
		});
	});

	describe('AccurateCountSettingTab.renderActiveTabContent preserves shell DOM identity', () => {
		it('reuses banner, search container, and tab bar when switching tabs', () => {
			type FakeEl = {
				className: string;
				children: FakeEl[];
				attrs: Record<string, string>;
				isConnected: boolean;
				scrollTop: number;
				hidden: boolean;
				onclick: (() => void) | null;
				value: string;
				addClass: (c: string) => void;
				removeClass: (c: string) => void;
				toggleClass: (c: string, force?: boolean) => void;
				hasClass: (c: string) => boolean;
				setAttribute: (k: string, v: string) => void;
				getAttribute: (k: string) => string | null;
				addEventListener: () => void;
				removeEventListener: () => void;
				empty: () => void;
				scrollTo: () => void;
				querySelector: (sel: string) => FakeEl | null;
				querySelectorAll: (sel: string) => FakeEl[];
				createDiv: (arg?: string | { cls?: string; text?: string; attr?: Record<string, string> }) => FakeEl;
				createSpan: (arg?: { cls?: string; text?: string }) => FakeEl;
				createEl: (_tag: string, arg?: { cls?: string; text?: string; href?: string }) => FakeEl;
				appendChild: (c: FakeEl) => FakeEl;
				focus: () => void;
			};

			const makeEl = (cls = '', attrs: Record<string, string> = {}): FakeEl => {
				const el: FakeEl = {
					className: cls,
					children: [],
					attrs: { ...attrs },
					isConnected: true,
					scrollTop: 0,
					hidden: false,
					onclick: null,
					value: '',
					addClass(c: string) {
						const list = new Set(el.className.split(/\s+/).filter(Boolean));
						list.add(c);
						el.className = Array.from(list).join(' ');
					},
					removeClass(c: string) {
						el.className = el.className.split(/\s+/).filter(x => x && x !== c).join(' ');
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
					setAttribute(k: string, v: string) { el.attrs[k] = v; },
					getAttribute(k: string) { return el.attrs[k] ?? null; },
					addEventListener: vi.fn(),
					removeEventListener: vi.fn(),
					empty() { el.children = []; },
					scrollTo: vi.fn(),
					querySelector(sel: string) {
						return el.querySelectorAll(sel)[0] ?? null;
					},
					querySelectorAll(sel: string) {
						const classes = sel.split('.').filter(Boolean);
						const out: FakeEl[] = [];
						const walk = (node: FakeEl) => {
							if (classes.every(c => node.hasClass(c))) out.push(node);
							for (const child of node.children) walk(child);
						};
						for (const child of el.children) walk(child);
						return out;
					},
					createDiv(arg) {
						const c = typeof arg === 'string'
							? makeEl(arg)
							: makeEl(arg?.cls || '', arg?.attr || {});
						el.children.push(c);
						return c;
					},
					createSpan(arg) {
						const s = makeEl(arg?.cls || '');
						el.children.push(s);
						return s;
					},
					createEl(_tag, arg) {
						const e = makeEl(arg?.cls || '');
						el.children.push(e);
						return e;
					},
					appendChild(c: FakeEl) { el.children.push(c); return c; },
					focus: vi.fn(),
				};
				return el;
			};

			const containerEl = makeEl('settings-root');
			(containerEl as unknown as { ownerDocument: { activeElement: null } }).ownerDocument = { activeElement: null };

			const plugin = {
				settings: { language: 'zh-CN' },
				saveSettings: vi.fn().mockResolvedValue(undefined),
			} as unknown as WebNovelAssistantPlugin;

			const tab = new AccurateCountSettingTab({} as never, plugin);
			tab.containerEl = containerEl as unknown as HTMLElement;

			// Stub tab body renderers so this test isolates shell DOM reuse
			const internal = tab as unknown as {
				displayGeneralSettings: (el: HTMLElement) => void;
				displayTypographySettings: (el: HTMLElement) => void;
				applyCollapsibleSections: (el: HTMLElement) => void;
				renderSearchSection: (el: HTMLElement) => void;
			};
			const generalSpy = vi.spyOn(internal, 'displayGeneralSettings').mockImplementation((el) => {
				el.createDiv({ cls: 'stub-general' });
			});
			const typographySpy = vi.spyOn(internal, 'displayTypographySettings').mockImplementation((el) => {
				el.createDiv({ cls: 'stub-typography' });
			});
			vi.spyOn(internal, 'applyCollapsibleSections').mockImplementation(() => {});
			vi.spyOn(internal, 'renderSearchSection').mockImplementation((el) => {
				el.createDiv({ cls: 'wn-settings-search-container' });
			});

			tab.display();
			const bannerBefore = containerEl.querySelector('.wn-settings-banner');
			const searchBefore = containerEl.querySelector('.wn-settings-search-container');
			const tabsBefore = containerEl.querySelector('.webnovel-settings-tabs');
			const tabItems = containerEl.querySelectorAll('.webnovel-tab-item');
			expect(generalSpy).toHaveBeenCalledTimes(1);
			expect(tabItems.length).toBeGreaterThan(1);

			// Switch to the second tab (typography)
			tabItems[1].onclick?.();

			const bannerAfter = containerEl.querySelector('.wn-settings-banner');
			const searchAfter = containerEl.querySelector('.wn-settings-search-container');
			const tabsAfter = containerEl.querySelector('.webnovel-settings-tabs');

			expect(bannerAfter).toBe(bannerBefore);
			expect(searchAfter).toBe(searchBefore);
			expect(tabsAfter).toBe(tabsBefore);
			expect(tabItems[0].hasClass('is-active')).toBe(false);
			expect(tabItems[0].getAttribute('aria-pressed')).toBe('false');
			expect(tabItems[1].hasClass('is-active')).toBe(true);
			expect(tabItems[1].getAttribute('aria-pressed')).toBe('true');
			expect(typographySpy).toHaveBeenCalledTimes(1);
			expect(containerEl.querySelector('.stub-typography')).not.toBeNull();
			expect(containerEl.querySelector('.stub-general')).toBeNull();
		});
	});
});
