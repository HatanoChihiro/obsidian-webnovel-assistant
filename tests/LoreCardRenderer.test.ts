import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LoreCardRenderer, type LoreBodyReadCache } from '../src/ui/components/LoreCardRenderer';
import { MarkdownRenderer, Component, TFile } from 'obsidian';
import { injectSoftBreakIndentPlaceholders } from '../src/utils/softBreakIndent';

let animationFrameCallbacks: FrameRequestCallback[] = [];
let resizeObservers: MockResizeObserver[] = [];

class MockResizeObserver {
	private readonly callback: ResizeObserverCallback;
	disconnect = vi.fn();

	constructor(callback: ResizeObserverCallback) {
		this.callback = callback;
		resizeObservers.push(this);
	}

	observe = vi.fn();

	trigger(): void {
		this.callback([], this as unknown as ResizeObserver);
	}
}

const mockOwnerWindow = {
	requestAnimationFrame: vi.fn((callback: FrameRequestCallback) => {
		animationFrameCallbacks.push(callback);
		return animationFrameCallbacks.length;
	}),
	cancelAnimationFrame: vi.fn(),
	getComputedStyle: vi.fn(() => ({
		paddingLeft: '0',
		paddingRight: '0',
		columnGap: '6px',
		gap: '6px'
	})),
	ResizeObserver: MockResizeObserver
};

function flushAnimationFrames(): void {
	const callbacks = animationFrameCallbacks;
	animationFrameCallbacks = [];
	for (const callback of callbacks) callback(0);
}

function createMockComponent(): Component {
	return { register: vi.fn() } as unknown as Component;
}

async function flushMicrotasks(): Promise<void> {
	for (let i = 0; i < 4; i++) await Promise.resolve();
}

vi.mock('../src/utils/softBreakIndent', () => ({
	injectSoftBreakIndentPlaceholders: vi.fn()
}));

vi.mock('obsidian', async (importOriginal) => {
	const actual = await importOriginal<typeof import('obsidian')>();
	return {
		...actual,
		setIcon: vi.fn(),
		setTooltip: vi.fn(),
		MarkdownRenderer: {
			render: vi.fn((_app, markdown, container) => {
				const div = container.createDiv({ cls: 'rendered-markdown' });
				div.textContent = markdown;
				return Promise.resolve();
			})
		}
	};
});

function createMockEl(tag = 'div', cls = ''): any {
	const el: any = {
		tagName: tag.toUpperCase(),
		className: cls,
		children: [] as any[],
		textContent: '',
		attributes: new Map<string, string>(),
		style: {},
		hidden: false,
		title: '',
		clientWidth: 0,
		mockWidth: undefined as number | undefined,
		isConnected: true,
		ownerDocument: { defaultView: mockOwnerWindow },
		scrollTop: 0,
		clientHeight: 100,
		getBoundingClientRect: () => ({ width: el.mockWidth ?? el.textContent.length * 10 + 12 }),
		createDiv: (opts?: any) => {
			const child = createMockEl('div', typeof opts === 'string' ? opts : opts?.cls || '');
			if (opts?.text) child.textContent = opts.text;
			el.children.push(child);
			return child;
		},
		createSpan: (opts?: any) => {
			const child = createMockEl('span', typeof opts === 'string' ? opts : opts?.cls || '');
			if (opts?.text) child.textContent = opts.text;
			el.children.push(child);
			return child;
		},
		createEl: (t: string, opts?: any) => {
			const child = createMockEl(t, typeof opts === 'string' ? opts : opts?.cls || '');
			if (opts?.text) child.textContent = opts.text;
			if (opts?.attr) {
				for (const [k, v] of Object.entries(opts.attr)) {
					child.attributes.set(k, String(v));
				}
			}
			el.children.push(child);
			return child;
		},
		insertBefore: (newChild: any, refChild: any) => {
			const idx = el.children.indexOf(refChild);
			if (idx >= 0) {
				el.children.splice(idx, 0, newChild);
			} else {
				el.children.push(newChild);
			}
			return newChild;
		},
		querySelector: (sel: string) => {
			const match = (node: any): boolean => {
				if (sel.startsWith('.')) {
					const targetClass = sel.slice(1);
					return node.className.split(/\s+/).includes(targetClass);
				}
				if (/^[A-Za-z0-9]+$/.test(sel)) {
					return node.tagName.toLowerCase() === sel.toLowerCase();
				}
				return false;
			};
			const find = (node: any): any => {
				for (const c of node.children) {
					if (!c.isConnected) continue;
					if (match(c)) return c;
					const res = find(c);
					if (res) return res;
				}
				return null;
			};
			return find(el);
		},
		querySelectorAll: (sel: string) => {
			const results: any[] = [];
			const match = (node: any): boolean => {
				if (sel.startsWith('.')) {
					const targetClass = sel.slice(1);
					return node.className.split(/\s+/).includes(targetClass);
				}
				if (/^[A-Za-z0-9]+$/.test(sel)) {
					return node.tagName.toLowerCase() === sel.toLowerCase();
				}
				return false;
			};
			const collect = (node: any) => {
				for (const c of node.children) {
					if (!c.isConnected) continue;
					if (match(c)) results.push(c);
					collect(c);
				}
			};
			collect(el);
			return results;
		},
		setText: (text: string) => { el.textContent = text; },
		appendText: (text: string) => { el.textContent = (el.textContent || '') + text; return el; },
		setAttribute: (k: string, v: string) => { el.attributes.set(k, v); },
		getAttribute: (k: string) => el.attributes.get(k),
		setAttr: (k: string, v: string) => { el.attributes.set(k, v); },
		addClass: (c: string) => { el.className = (el.className + ' ' + c).trim(); },
		removeClass: (c: string) => { el.className = el.className.replace(c, '').trim(); },
		hasClass: (c: string) => el.className.split(/\s+/).includes(c),
		classList: {
			add: (c: string) => { el.addClass(c); },
			remove: (c: string) => { el.removeClass(c); },
			contains: (c: string) => el.hasClass(c),
			toggle: (c: string, force?: boolean) => {
				const shouldAdd = force !== undefined ? force : !el.hasClass(c);
				if (shouldAdd) el.addClass(c);
				else el.removeClass(c);
				return shouldAdd;
			}
		},
		toggleClass: (c: string, force?: boolean) => {
			const shouldAdd = force !== undefined ? force : !el.hasClass(c);
			if (shouldAdd) el.addClass(c);
			else el.removeClass(c);
			return shouldAdd;
		},
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		setCssStyles: vi.fn((styles: Record<string, string>) => {
			if (styles) Object.assign(el.style, styles);
		}),
		focus: vi.fn(),
		setSelectionRange: vi.fn(),
		remove: () => { el.isConnected = false; },
		empty: () => { el.children = []; }
	};
	let _scrollHeight = 100;
	Object.defineProperty(el, 'scrollHeight', {
		get: () => {
			const textarea = el.querySelector?.('textarea');
			if (textarea && textarea.style?.height) {
				const h = parseFloat(textarea.style.height);
				if (!isNaN(h) && h > 0) return h + 20;
			}
			return _scrollHeight;
		},
		set: (v: number) => { _scrollHeight = v; }
	});
	return el;
}

describe('LoreCardRenderer', () => {
	let mockApp: any;
	let mockPlugin: any;
	let container: any;

	beforeEach(() => {
		animationFrameCallbacks = [];
		resizeObservers = [];
		vi.clearAllMocks();
		// 正文解析缓存是模块级状态，需在用例间清空以保证隔离
		LoreCardRenderer.clearLoreBodyCache();
		container = createMockEl('div', 'test-container');
		mockApp = {
			vault: {
				cachedRead: vi.fn(),
				read: vi.fn(),
				process: vi.fn()
			},
			metadataCache: {
				getFileCache: vi.fn()
			}
		};
		mockPlugin = {
			app: mockApp,
			settings: {
				lorePopoverCollapse: false
			},
			characterManager: {
				getLoreContent: vi.fn(),
				updateLoreContent: vi.fn()
			}
		};
	});

	it('should replace only fully hidden aliases with a +n badge and restore them after resize', async () => {
		const mockFile = { basename: '人物', path: '设定/人物.md' };
		const entry = { file: mockFile as any, heading: '女主角' };
		mockApp.vault.cachedRead.mockResolvedValue('## 女主角\n**别名**：小美、月儿、阿雪');
		mockApp.metadataCache.getFileCache.mockReturnValue({
			headings: [{ heading: '女主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
		});

		await LoreCardRenderer.buildCardDOM(container, entry, mockPlugin, createMockComponent());
		const badgesContainer = container.querySelector('.wn-lore-card-badges');
		const aliasBadges = Array.from(badgesContainer.querySelectorAll('.wn-lore-card-badge')) as any[];
		const overflowBadge = badgesContainer.querySelector('.wn-lore-card-overflow-badge');
		aliasBadges.forEach(badge => { badge.mockWidth = 30; });
		badgesContainer.clientWidth = 70;
		resizeObservers[0].trigger();
		flushAnimationFrames();

		expect(aliasBadges.map(badge => badge.hidden)).toEqual([false, true, true]);
		expect(overflowBadge.hidden).toBe(false);
		expect(overflowBadge.textContent).toBe('+2');

		badgesContainer.clientWidth = 104;
		resizeObservers[0].trigger();
		flushAnimationFrames();
		expect(aliasBadges.map(badge => badge.hidden)).toEqual([false, false, false]);
		expect(overflowBadge.hidden).toBe(true);
	});

	it('should truncate a single overlong alias instead of replacing it with +1', async () => {
		const mockFile = { basename: '人物', path: '设定/人物.md' };
		const entry = { file: mockFile as any, heading: '女主角' };
		mockApp.vault.cachedRead.mockResolvedValue('## 女主角\n**别名**：非常非常长的别名');
		mockApp.metadataCache.getFileCache.mockReturnValue({
			headings: [{ heading: '女主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
		});

		await LoreCardRenderer.buildCardDOM(container, entry, mockPlugin, createMockComponent());
		const badgesContainer = container.querySelector('.wn-lore-card-badges');
		const aliasBadge = badgesContainer.querySelector('.wn-lore-card-badge');
		const overflowBadge = badgesContainer.querySelector('.wn-lore-card-overflow-badge');
		aliasBadge.mockWidth = 160;
		badgesContainer.clientWidth = 0;
		resizeObservers[0].trigger();
		flushAnimationFrames();
		expect(badgesContainer.hidden).toBe(true);

		badgesContainer.clientWidth = 32;
		resizeObservers[0].trigger();
		flushAnimationFrames();
		expect(badgesContainer.hidden).toBe(false);
		expect(aliasBadge.hidden).toBe(false);
		expect(aliasBadge.hasClass('is-truncated')).toBe(true);
		expect(overflowBadge.hidden).toBe(true);
	});

	it('should render outline lore entry correctly (with H2 headings)', async () => {
		const mockFile = { basename: '人物', path: '设定/人物.md' };
		const entry = { file: mockFile as any, heading: '女主角' };

		mockApp.vault.cachedRead.mockResolvedValue(`
# 角色列表
## 女主角
**别名**：小美、月儿
女主角是青云门弟子，精通剑术。
## 男主角
**别名**：阿明
男主角是热血少年。
`);
		mockApp.metadataCache.getFileCache.mockReturnValue({
			headings: [
				{ heading: '角色列表', level: 1, position: { start: { line: 1 }, end: { line: 1 } } },
				{ heading: '女主角', level: 2, position: { start: { line: 2 }, end: { line: 2 } } },
				{ heading: '男主角', level: 2, position: { start: { line: 5 }, end: { line: 5 } } }
			]
		});

		await LoreCardRenderer.buildCardDOM(container, entry, mockPlugin, createMockComponent());

		const card = container.querySelector('.wn-lore-card');
		expect(card).not.toBeNull();

		const title = card?.querySelector('.wn-lore-card-title');
		expect(title?.textContent).toBe('女主角');

		const badges = card?.querySelectorAll('.wn-lore-card-badge');
		expect(badges?.length).toBe(2);
		expect(badges?.[0].textContent).toBe('小美');
		expect(badges?.[1].textContent).toBe('月儿');

		expect(MarkdownRenderer.render).toHaveBeenCalledWith(
			mockApp,
			'女主角是青云门弟子，精通剑术。',
			expect.anything(),
			'设定/人物.md',
			expect.anything()
		);
	});

	it('should render single-file lore note correctly (without H2 headings)', async () => {
		const mockFile = { basename: '女主角', path: '设定/角色/女主角.md' };
		const entry = { file: mockFile as any, heading: '女主角' };

		mockApp.vault.cachedRead.mockResolvedValue(`---
aliases: [冰儿, 圣女]
type: 主要角色
---
# 女主角
**别名**：雪灵
女主角是九天圣地的传人，性格清冷孤傲。
### 经历
自幼在雪山长大。
`);
		mockApp.metadataCache.getFileCache.mockReturnValue({
			headings: [
				{ heading: '女主角', level: 1, position: { start: { line: 4 }, end: { line: 4 } } },
				{ heading: '经历', level: 3, position: { start: { line: 7 }, end: { line: 7 } } }
			],
			frontmatter: {
				aliases: ['冰儿', '圣女'],
				type: '主要角色'
			}
		});

		await LoreCardRenderer.buildCardDOM(container, entry, mockPlugin, createMockComponent());

		const card = container.querySelector('.wn-lore-card');
		expect(card).not.toBeNull();

		const title = card?.querySelector('.wn-lore-card-title');
		expect(title?.textContent).toBe('女主角');

		// Badges should combine Frontmatter and in-body aliases
		const badges = Array.from(card?.querySelectorAll('.wn-lore-card-badge') ?? []).map((el: any) => el.textContent);
		expect(badges).toContain('冰儿');
		expect(badges).toContain('圣女');
		expect(badges).toContain('雪灵');

		// Markdown render should receive the body without Frontmatter, without H1, and without alias declaration line
		expect(MarkdownRenderer.render).toHaveBeenCalledWith(
			mockApp,
			expect.stringContaining('女主角是九天圣地的传人，性格清冷孤傲。'),
			expect.anything(),
			'设定/角色/女主角.md',
			expect.anything()
		);
		expect(MarkdownRenderer.render).toHaveBeenCalledWith(
			mockApp,
			expect.stringContaining('### 经历\n自幼在雪山长大。'),
			expect.anything(),
			'设定/角色/女主角.md',
			expect.anything()
		);
	});

	it('should call injectSoftBreakIndentPlaceholders on the markdown container with false after rendering', async () => {
		const mockFile = { basename: '人物', path: '设定/人物.md' };
		const entry = { file: mockFile as unknown as import('obsidian').TFile, heading: '女主角' };
		mockApp.vault.cachedRead.mockResolvedValue('## 女主角\n第一行描述\n第二行描述');
		mockApp.metadataCache.getFileCache.mockReturnValue({
			headings: [{ heading: '女主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
		});

		await LoreCardRenderer.buildCardDOM(container, entry, mockPlugin, createMockComponent());

		const markdownContainer = container.querySelector('.wn-lore-markdown');
		expect(markdownContainer).not.toBeNull();
		expect(injectSoftBreakIndentPlaceholders).toHaveBeenCalledWith(markdownContainer, false);
	});

	it('should render is-important class and star button for important entry, and strip marker from rendered markdown', async () => {
		const mockFile = { basename: '人物', path: '设定/人物.md' };
		const entry = { file: mockFile as any, heading: '主角', important: true };
		mockApp.vault.cachedRead.mockResolvedValue('## 主角\n<!-- wn-important -->\n主角的背景描述。');
		mockApp.metadataCache.getFileCache.mockReturnValue({
			headings: [{ heading: '主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
		});
		mockPlugin.characterManager.toggleLoreImportance = vi.fn().mockResolvedValue(false);

		await LoreCardRenderer.buildCardDOM(container, entry, mockPlugin, createMockComponent());

		const card = container.querySelector('.wn-lore-card');
		expect(card.hasClass('is-important')).toBe(true);
		expect(card.hasClass('wn-card-is-important')).toBe(true);

		const starBtn = container.querySelector('.wn-card-importance-btn');
		expect(starBtn).not.toBeNull();
		expect(starBtn.hasClass('clickable-icon')).toBe(true);
		expect(starBtn.hasClass('is-important')).toBe(true);
		expect(starBtn.getAttribute('aria-pressed')).toBe('true');
		expect(starBtn.querySelector('.wn-card-importance-icon')).not.toBeNull();

		// MarkdownRenderer.render should receive clean markdown without <!-- wn-important -->
		expect(MarkdownRenderer.render).toHaveBeenCalledWith(
			expect.anything(),
			expect.not.stringContaining('<!-- wn-important -->'),
			expect.anything(),
			mockFile.path,
			expect.anything()
		);

		// Clicking star toggles importance
		await starBtn.onclick({ stopPropagation: vi.fn(), preventDefault: vi.fn() });
		expect(mockPlugin.characterManager.toggleLoreImportance).toHaveBeenCalledWith(entry);
		expect(starBtn.getAttribute('aria-pressed')).toBe('false');
	});

	it('should not render importance star button when hideImportanceButton is true', async () => {
		const mockFile = { basename: '人物', path: '设定/人物.md' };
		const entry = { file: mockFile as any, heading: '主角', important: true };
		mockApp.vault.cachedRead.mockResolvedValue('## 主角\n主角的背景描述。');
		mockApp.metadataCache.getFileCache.mockReturnValue({
			headings: [{ heading: '主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
		});

		await LoreCardRenderer.buildCardDOM(container, entry, mockPlugin, createMockComponent(), {
			hideImportanceButton: true
		});

		const card = container.querySelector('.wn-lore-card');
		expect(card.hasClass('is-important')).toBe(true);
		expect(container.querySelector('.wn-card-importance-btn')).toBeNull();
	});

	it('should render the expand button only when onExpand is provided and skip it in read-only mode', async () => {
		const mockFile = { basename: '人物', path: '设定/人物.md' };
		const entry = { file: mockFile as any, heading: '女主角' };
		mockApp.vault.cachedRead.mockResolvedValue('## 女主角\n正文内容');
		mockApp.metadataCache.getFileCache.mockReturnValue({
			headings: [{ heading: '女主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
		});

		const onExpand = vi.fn();
		await LoreCardRenderer.buildCardDOM(container, entry, mockPlugin, createMockComponent(), { onExpand });
		const expandBtn = container.querySelector('.wn-lore-card-expand-btn');
		expect(expandBtn).not.toBeNull();
		await expandBtn.onclick({ stopPropagation: vi.fn() });
		expect(onExpand).toHaveBeenCalledTimes(1);

		const readOnlyContainer = createMockEl('div', 'readonly-container');
		await LoreCardRenderer.buildCardDOM(readOnlyContainer, entry, mockPlugin, createMockComponent(), {
			onExpand,
			readOnly: true
		});
		expect(readOnlyContainer.querySelector('.wn-lore-card-expand-btn')).toBeNull();
		expect(readOnlyContainer.querySelector('.wn-lore-card-edit-btn')).toBeNull();
		expect(readOnlyContainer.querySelector('.wn-lore-card').hasClass('is-preview')).toBe(true);
	});

	describe('resolveLoreBody 与正文缓存', () => {
		beforeEach(() => {
			LoreCardRenderer.clearLoreBodyCache();
		});

		it('shares one file snapshot across sibling entries and refreshes it after file invalidation', async () => {
			const file = { basename: '人物', path: '设定/人物.md', stat: { mtime: 1 } } as TFile;
			const reads: LoreBodyReadCache = new Map();
			mockApp.vault.cachedRead.mockResolvedValue('## A\n**别名**：Alias\nAlpha\n## B\nBeta');
			mockApp.metadataCache.getFileCache.mockReturnValue({ headings: [
				{ heading: 'A', level: 2, position: { start: { line: 0 }, end: { line: 0 } } },
				{ heading: 'B', level: 2, position: { start: { line: 3 }, end: { line: 3 } } }
			] });
			const [a, b] = await Promise.all(['A', 'B'].map(heading => LoreCardRenderer.resolveLoreBody({ file, heading }, mockApp, reads)));
			expect(a).toEqual({ chunk: 'Alpha', aliases: ['Alias'] });
			expect(b).toEqual({ chunk: 'Beta', aliases: [] });
			expect(mockApp.vault.cachedRead).toHaveBeenCalledTimes(1);
			file.stat.mtime = 2;
			mockApp.vault.cachedRead.mockResolvedValue('## A\n**别名**：New\nUpdated\n## B\nNew Beta');
			expect((await LoreCardRenderer.resolveLoreBody({ file, heading: 'B' }, mockApp, reads)).chunk).toBe('New Beta');
			expect(mockApp.vault.cachedRead).toHaveBeenCalledTimes(2);
			LoreCardRenderer.clearLoreBodyCache(file);
			await LoreCardRenderer.resolveLoreBody({ file, heading: 'A' }, mockApp, reads);
			expect(mockApp.vault.cachedRead).toHaveBeenCalledTimes(3);
		});

		it('retries failed shared reads and keeps H1 boundaries and first duplicate headings', async () => {
			const file = { basename: '人物', path: '设定/人物.md', stat: { mtime: 1 } } as TFile;
			const reads: LoreBodyReadCache = new Map();
			mockApp.vault.cachedRead.mockRejectedValueOnce(new Error('read failed')).mockResolvedValue('## A\nFirst\n# End\nnot A\n## A\nSecond');
			mockApp.metadataCache.getFileCache.mockReturnValue({ headings: [
				{ heading: 'A', level: 2, position: { start: { line: 0 }, end: { line: 0 } } },
				{ heading: 'End', level: 1, position: { start: { line: 2 }, end: { line: 2 } } },
				{ heading: 'A', level: 2, position: { start: { line: 4 }, end: { line: 4 } } }
			] });
			await expect(LoreCardRenderer.resolveLoreBody({ file, heading: 'A' }, mockApp, reads)).rejects.toThrow('read failed');
			expect(reads.size).toBe(0);
			expect(await LoreCardRenderer.resolveLoreBody({ file, heading: 'A' }, mockApp, reads)).toEqual({ chunk: 'First', aliases: [] });
		});

		it('parses H2 sections directly from content even when metadataCache headings are null or stale and ignores fenced headings', async () => {
			const file = { basename: '人物', path: '设定/人物.md', stat: { mtime: 10 } } as TFile;
			mockApp.vault.cachedRead.mockResolvedValue([
				'---',
				'tags: [lore]',
				'---',
				'## 角色甲',
				'第一段描述',
				'```md',
				'## 代码块中的伪标题',
				'```',
				'## 角色乙',
				'角色乙的新内容'
			].join('\n'));
			// Simulate stale metadataCache lagging behind vault.cachedRead right after a save
			mockApp.metadataCache.getFileCache.mockReturnValue({
				headings: [
					{ heading: '角色甲', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }
				]
			});

			const resA = await LoreCardRenderer.resolveLoreBody({ file, heading: '角色甲' }, mockApp);
			const resB = await LoreCardRenderer.resolveLoreBody({ file, heading: '角色乙' }, mockApp);
			expect(resA.chunk).toContain('第一段描述');
			expect(resA.chunk).toContain('## 代码块中的伪标题');
			expect(resB.chunk).toBe('角色乙的新内容');

			// Also verify when metadataCache is completely null
			LoreCardRenderer.clearLoreBodyCache(file);
			mockApp.metadataCache.getFileCache.mockReturnValue(null);
			const resNull = await LoreCardRenderer.resolveLoreBody({ file, heading: '角色乙' }, mockApp);
			expect(resNull.chunk).toBe('角色乙的新内容');
		});

		it('should slice the H2 section and strip the alias declaration line', async () => {
			const mockFile = { basename: '人物', path: '设定/人物.md' };
			const entry = { file: mockFile as any, heading: '女主角' };
			mockApp.vault.cachedRead.mockResolvedValue([
				'# 角色列表',
				'## 女主角',
				'**别名**：小美、月儿',
				'女主角是青云门弟子。',
				'## 男主角',
				'男主角是热血少年。'
			].join('\n'));
			mockApp.metadataCache.getFileCache.mockReturnValue({
				headings: [
					{ heading: '角色列表', level: 1, position: { start: { line: 0 }, end: { line: 0 } } },
					{ heading: '女主角', level: 2, position: { start: { line: 1 }, end: { line: 1 } } },
					{ heading: '男主角', level: 2, position: { start: { line: 4 }, end: { line: 4 } } }
				]
			});

			const resolved = await LoreCardRenderer.resolveLoreBody(entry, mockApp);

			expect(resolved.aliases).toEqual(['小美', '月儿']);
			expect(resolved.chunk).toContain('女主角是青云门弟子。');
			expect(resolved.chunk).not.toContain('男主角是热血少年。');
			expect(resolved.chunk).not.toContain('别名');
		});

		it('should merge frontmatter and in-body aliases for the single-file mode', async () => {
			const mockFile = { basename: '女主角', path: '设定/角色/女主角.md' };
			const entry = { file: mockFile as any, heading: '女主角' };
			mockApp.vault.cachedRead.mockResolvedValue([
				'---',
				'aliases: [冰儿, 圣女]',
				'---',
				'# 女主角',
				'**别名**：雪灵',
				'女主角是九天圣地的传人。'
			].join('\n'));
			mockApp.metadataCache.getFileCache.mockReturnValue({
				headings: [{ heading: '女主角', level: 1, position: { start: { line: 3 }, end: { line: 3 } } }],
				frontmatter: { aliases: ['冰儿', '圣女'] }
			});

			const resolved = await LoreCardRenderer.resolveLoreBody(entry, mockApp);

			expect(resolved.aliases).toEqual(['冰儿', '圣女', '雪灵']);
			expect(resolved.chunk).toBe('女主角是九天圣地的传人。');
		});

		it('should serve repeated resolutions from cache without re-reading the file', async () => {
			const mockFile = { basename: '人物', path: '设定/人物.md', stat: { mtime: 1000 } };
			const entry = { file: mockFile as any, heading: '女主角' };
			mockApp.vault.cachedRead.mockResolvedValue('## 女主角\n正文内容');
			mockApp.metadataCache.getFileCache.mockReturnValue({
				headings: [{ heading: '女主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
			});

			const first = await LoreCardRenderer.resolveLoreBody(entry, mockApp);
			const second = await LoreCardRenderer.resolveLoreBody(entry, mockApp);

			expect(mockApp.vault.cachedRead).toHaveBeenCalledTimes(1);
			expect(second).toEqual(first);
		});

		it('should invalidate the cached entry when the file modification time changes', async () => {
			const mockFile = { basename: '人物', path: '设定/人物.md', stat: { mtime: 1000 } };
			const entry = { file: mockFile as any, heading: '女主角' };
			mockApp.vault.cachedRead.mockResolvedValue('## 女主角\n旧内容');
			mockApp.metadataCache.getFileCache.mockReturnValue({
				headings: [{ heading: '女主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
			});

			await LoreCardRenderer.resolveLoreBody(entry, mockApp);

			mockFile.stat.mtime = 2000;
			mockApp.vault.cachedRead.mockResolvedValue('## 女主角\n新内容');
			const refreshed = await LoreCardRenderer.resolveLoreBody(entry, mockApp);

			expect(mockApp.vault.cachedRead).toHaveBeenCalledTimes(2);
			expect(refreshed.chunk).toBe('新内容');
		});

		it('should not cache stale body if file modification time changes during cachedRead', async () => {
			const mockFile = { basename: '人物', path: '设定/人物.md', stat: { mtime: 1000 } };
			const entry = { file: mockFile as unknown as TFile, heading: '女主角' };
			mockApp.vault.cachedRead.mockImplementation(async () => {
				// 模拟读取期间外部文件写入，mtime 变为 2000
				mockFile.stat.mtime = 2000;
				return '## 女主角\n旧正文';
			});
			mockApp.metadataCache.getFileCache.mockReturnValue({
				headings: [{ heading: '女主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
			});

			const first = await LoreCardRenderer.resolveLoreBody(entry, mockApp);
			expect(first.chunk).toBe('旧正文');

			// 读取完成后 mtime 保持 2000，内容已更新为“新正文”
			mockApp.vault.cachedRead.mockResolvedValue('## 女主角\n新正文');
			const second = await LoreCardRenderer.resolveLoreBody(entry, mockApp);

			// 若存在竞态缺陷，第一次读取会把“旧正文”按新 mtime(2000) 写入缓存，导致第二次读取返回“旧正文”
			expect(second.chunk).toBe('新正文');
			expect(mockApp.vault.cachedRead).toHaveBeenCalledTimes(2);
		});

		it('should invalidate cache when card editing is saved so next read gets fresh content', async () => {
			const mockFile = { basename: '人物', path: '设定/人物.md', stat: { mtime: 1000 } };
			const entry = { file: mockFile as unknown as TFile, heading: '女主角' };
			mockApp.vault.cachedRead.mockResolvedValue('## 女主角\n原始内容');
			mockApp.metadataCache.getFileCache.mockReturnValue({
				headings: [{ heading: '女主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
			});

			const initial = await LoreCardRenderer.resolveLoreBody(entry, mockApp);
			expect(initial.chunk).toBe('原始内容');

			await LoreCardRenderer.buildCardDOM(container, entry, mockPlugin, createMockComponent(), {
				onEdit: async (targetEntry) => {
					mockApp.vault.cachedRead.mockResolvedValue('## 女主角\n已保存的新内容');
					LoreCardRenderer.clearLoreBodyCache(targetEntry.file);
				}
			});

			const editBtn = container.querySelector('.wn-lore-card-edit-btn');
			expect(editBtn).not.toBeNull();
			const clickCall = editBtn.addEventListener.mock.calls.find(
				(call: unknown) => Array.isArray(call) && call[0] === 'click'
			);
			const clickHandler = Array.isArray(clickCall) && typeof clickCall[1] === 'function'
				? (clickCall[1] as (e: unknown) => Promise<void> | void)
				: undefined;
			await clickHandler?.({ stopPropagation: vi.fn(), preventDefault: vi.fn() });
			await flushMicrotasks();

			// 验证再次解析时不走过期缓存，而是返回保存后的新内容
			const refreshed = await LoreCardRenderer.resolveLoreBody(entry, mockApp);
			expect(refreshed.chunk).toBe('已保存的新内容');
		});

		it('should miss cache when file object identity differs despite matching path and mtime', async () => {
			const fileA = { basename: '人物', path: '设定/人物.md', stat: { mtime: 1000 } } as unknown as TFile;
			const entryA = { file: fileA, heading: '女主角' };
			mockApp.vault.cachedRead.mockResolvedValueOnce('## 女主角\n来自旧文件对象的内容');
			mockApp.metadataCache.getFileCache.mockReturnValue({
				headings: [{ heading: '女主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
			});

			const first = await LoreCardRenderer.resolveLoreBody(entryA, mockApp);
			expect(first.chunk).toBe('来自旧文件对象的内容');
			expect(mockApp.vault.cachedRead).toHaveBeenCalledTimes(1);

			// 模拟同路径同修改时间但文件对象被重建（例如删除后重建或不同 App 实例上下文）
			const fileB = { basename: '人物', path: '设定/人物.md', stat: { mtime: 1000 } } as unknown as TFile;
			const entryB = { file: fileB, heading: '女主角' };
			mockApp.vault.cachedRead.mockResolvedValueOnce('## 女主角\n来自新文件对象的内容');

			const second = await LoreCardRenderer.resolveLoreBody(entryB, mockApp);
			expect(mockApp.vault.cachedRead).toHaveBeenCalledTimes(2);
			expect(second.chunk).toBe('来自新文件对象的内容');
		});

		it('should return defensive copies so callers cannot mutate the cache', async () => {
			const mockFile = { basename: '人物', path: '设定/人物.md', stat: { mtime: 1000 } };
			const entry = { file: mockFile as any, heading: '女主角' };
			mockApp.vault.cachedRead.mockResolvedValue('## 女主角\n**别名**：小美\n正文内容');
			mockApp.metadataCache.getFileCache.mockReturnValue({
				headings: [{ heading: '女主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
			});

			const first = await LoreCardRenderer.resolveLoreBody(entry, mockApp);
			first.aliases.push('污染');
			first.chunk = '污染';

			const second = await LoreCardRenderer.resolveLoreBody(entry, mockApp);
			expect(second.aliases).toEqual(['小美']);
			expect(second.chunk).toContain('正文内容');
		});

		it('prevents an in-flight read resolving after clearLoreBodyCache() from repopulating the cache', async () => {
			const mockFile = { basename: '人物', path: '设定/人物.md', stat: { mtime: 1000 } };
			const entry = { file: mockFile as unknown as TFile, heading: '女主角' };
			mockApp.metadataCache.getFileCache.mockReturnValue({
				headings: [{ heading: '女主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
			});

			let resolveRead!: (content: string) => void;
			mockApp.vault.cachedRead.mockImplementationOnce(() => new Promise(res => {
				resolveRead = res;
			}));

			// Start asynchronous resolveLoreBody
			const inFlightPromise = LoreCardRenderer.resolveLoreBody(entry, mockApp);

			// While parse is in flight, clearLoreBodyCache() is called (e.g. during unload)
			LoreCardRenderer.clearLoreBodyCache();

			// Finish reading
			resolveRead('## 女主角\n女主角正文');
			const resolved = await inFlightPromise;

			// Returns parsed result normally
			expect(resolved.chunk).toBe('女主角正文');

			// Cache must NOT have been repopulated by the late-resolving in-flight read
			mockApp.vault.cachedRead.mockClear();
			mockApp.vault.cachedRead.mockResolvedValueOnce('## 女主角\n女主角正文重新读取');

			const second = await LoreCardRenderer.resolveLoreBody(entry, mockApp);
			expect(mockApp.vault.cachedRead).toHaveBeenCalledTimes(1);
		});
	});

	describe('renderAliasBadges lifecycle & bounded component registration', () => {
		it('registers exactly one unload handler per component across repeated badge renders', () => {
			const component = createMockComponent();
			const header = createMockEl('div', 'header');

			for (let i = 0; i < 50; i++) {
				(LoreCardRenderer as unknown as { renderAliasBadges: (header: HTMLElement, aliases: string[], component: Component) => void }).renderAliasBadges(header, [`alias_${i}`], component);
			}

			expect(component.register).toHaveBeenCalledTimes(1);
		});

		it('releases previous resources and badges when aliases become empty', () => {
			const component = createMockComponent();
			const header = createMockEl('div', 'header');

			(LoreCardRenderer as unknown as { renderAliasBadges: (header: HTMLElement, aliases: string[], component: Component) => void }).renderAliasBadges(header, ['别名1', '别名2'], component);
			expect(header.querySelector('.wn-lore-card-badges')).not.toBeNull();

			(LoreCardRenderer as unknown as { renderAliasBadges: (header: HTMLElement, aliases: string[], component: Component) => void }).renderAliasBadges(header, [], component);
			expect(header.querySelector('.wn-lore-card-badges')).toBeNull();
		});

		it('executes active cleanups when component unload callback is invoked', () => {
			let registeredUnload: (() => void) | undefined;
			const component = {
				register: vi.fn((cb: () => void) => { registeredUnload = cb; })
			} as unknown as Component;
			const header = createMockEl('div', 'header');

			(LoreCardRenderer as unknown as { renderAliasBadges: (header: HTMLElement, aliases: string[], component: Component) => void }).renderAliasBadges(header, ['别名A'], component);
			expect(component.register).toHaveBeenCalledTimes(1);

			// Calling unload triggers cleanup
			registeredUnload?.();
			expect(mockOwnerWindow.cancelAnimationFrame).toHaveBeenCalled();
		});

		it('when onEdit option is provided, pencil button triggers onEdit modal callback with accessible attributes and without inline editor', async () => {
			const container = createMockEl('div', 'container');
			const file = { basename: '人物', path: '设定/人物.md', stat: { mtime: 100 } } as unknown as TFile;
			const entry = { file, heading: '主角' };
			mockApp.vault.cachedRead.mockResolvedValue('## 主角\n主角正文');
			mockApp.metadataCache.getFileCache.mockReturnValue({
				headings: [{ heading: '主角', level: 2, position: { start: { line: 0 }, end: { line: 0 } } }]
			});

			const onEditSpy = vi.fn();
			await LoreCardRenderer.buildCardDOM(container, entry, mockPlugin, createMockComponent(), {
				onEdit: onEditSpy
			});

			const editBtn = container.querySelector('.wn-lore-card-edit-btn');
			expect(editBtn).not.toBeNull();
			expect(editBtn.title).toBe('');
			expect(editBtn.getAttribute('aria-label')).toBeTruthy();
			expect(editBtn.getAttribute('tabindex')).toBe('0');

			const clickEvent = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
			const clickListener = editBtn.addEventListener.mock.calls.find(
				(call: unknown) => Array.isArray(call) && call[0] === 'click'
			);
			const clickHandler = Array.isArray(clickListener) && typeof clickListener[1] === 'function' ? clickListener[1] : editBtn.onclick;
			await clickHandler(clickEvent);

			expect(onEditSpy).toHaveBeenCalledWith(entry);
			const body = container.querySelector('.wn-lore-card-body');
			expect(body.querySelector('.wn-lore-card-textarea')).toBeNull();
		});

		it('locks body minHeight during async evolution mode toggle re-render and clears it afterward', async () => {
			const container = createMockEl('div', 'container');
			const file = { basename: '人物', path: '设定/主角演变测试.md', stat: { mtime: 999 } } as unknown as TFile;
			const chapterFile = { basename: '第01章', path: '第一卷/第01章.md' } as unknown as TFile;
			const entry = { file, heading: '主角' };
			const testPlugin = {
				...mockPlugin,
				characterManager: {
					...mockPlugin.characterManager,
					getLoreSnapshot: vi.fn().mockResolvedValue({
						file,
						heading: '主角',
						type: '人物',
						body: '- 身份：学徒',
						aliases: '',
						isBorrowed: false,
						relations: [],
						evolutions: [
							{
								title: '晋升',
								scope: { kind: 'chapter', start: '第03章' },
								attributes: [{ key: '身份', value: '守灯人' }],
								note: ''
							}
						]
					})
				}
			};

			await LoreCardRenderer.buildCardDOM(container, entry, testPlugin, createMockComponent(), {
				evolutionMode: 'chapter',
				chapterFile,
				progressContext: {
					orderedChapters: [
						{ file: chapterFile, path: '第一卷/第01章.md', basename: '第01章', index: 0, volumeKey: '第一卷' },
						{ file: { basename: '第03章', path: '第一卷/第03章.md' }, path: '第一卷/第03章.md', basename: '第03章', index: 1, volumeKey: '第一卷' }
					],
					chapterIndexByPath: new Map([
						['第一卷/第01章.md', 0],
						['第一卷/第03章.md', 1]
					]),
					chapterIndexByName: new Map([
						['第01章', 0],
						['第03章', 1]
					]),
					volumeBounds: new Map(),
					timelineNodes: [],
					timelineNodeById: new Map(),
					timelineNodeByName: new Map()
				} as never
			});

			const body = container.querySelector('.wn-lore-card-body');
			const setCssStyles = vi.fn((styles: Record<string, string>) => {
				Object.assign(body.style, styles);
			});
			body.setCssStyles = setCssStyles;
			body.getBoundingClientRect = () => ({ width: 240, height: 219.4 });

			let resolveRender!: () => void;
			vi.mocked(MarkdownRenderer.render).mockImplementationOnce(
				() => new Promise<void>(resolve => { resolveRender = resolve; })
			);

			const toggleBtn = container.querySelector('.wn-lore-evo-status-toggle');
			expect(toggleBtn).not.toBeNull();
			const clickEntry = toggleBtn.addEventListener.mock.calls.find(
				(call: unknown[]) => call[0] === 'click'
			);
			clickEntry[1]({ stopPropagation: vi.fn() });

			expect(body.style.minHeight).toBe('220px');

			resolveRender();
			await flushMicrotasks();

			expect(body.style.minHeight).toBe('');
		});
	});
});
