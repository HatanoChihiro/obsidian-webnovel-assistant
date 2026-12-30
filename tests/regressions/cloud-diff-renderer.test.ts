import { describe, it, expect, vi } from 'vitest';
import { renderCloudDiff } from '../../src/ui/cloud/cloudDiffRenderer';
import { MockElement } from '../mocks/MockElement';

vi.mock('obsidian', async (importOriginal) => {
	const actual = await importOriginal<typeof import('obsidian')>();
	return {
		...actual,
		setIcon: vi.fn(),
		setTooltip: vi.fn(),
	};
});

vi.mock('../../src/i18n', () => ({
	t: (key: string, params?: Record<string, string>) => {
		if (!params) return key;
		return `${key}:${JSON.stringify(params)}`;
	},
}));

class DiffTestElement extends MockElement {
	tagName: string;
	open = false;
	clientWidth = 860;
	ownerDocument: {
		body: DiffTestElement;
		createTextNode: (text: string) => DiffTestElement;
	};
	scrollIntoView = vi.fn();

	constructor(
		cls = '',
		tag = 'div',
		doc?: { body: DiffTestElement; createTextNode: (text: string) => DiffTestElement }
	) {
		super(cls);
		this.tagName = tag.toUpperCase();
		this.ownerDocument = doc ?? {
			body: this,
			createTextNode: (text: string) => {
				const node = new DiffTestElement('', '#text', this.ownerDocument);
				node.textContent = text;
				return node;
			},
		};
	}

	private createChild(
		tag: string,
		o?: string | { cls?: string; text?: string; attr?: Record<string, string>; type?: string }
	): DiffTestElement {
		const cls = typeof o === 'string' ? o : (o?.cls ?? '');
		const child = new DiffTestElement(cls, tag, this.ownerDocument);
		if (typeof o === 'object' && o) {
			if (o.text !== undefined) child.textContent = o.text;
			if (o.type !== undefined) child.type = o.type;
			if (o.attr) {
				for (const [k, v] of Object.entries(o.attr)) {
					child.setAttribute(k, v);
				}
			}
		}
		this.appendChild(child);
		return child;
	}

	override createEl(
		tag: string,
		o?: string | { cls?: string; text?: string; attr?: Record<string, string>; type?: string; value?: string }
	): DiffTestElement {
		return this.createChild(tag, o);
	}

	override createDiv(
		o?: string | { cls?: string; text?: string; attr?: Record<string, string> }
	): DiffTestElement {
		return this.createChild('div', o);
	}

	override createSpan(
		o?: string | { cls?: string; text?: string; attr?: Record<string, string> }
	): DiffTestElement {
		return this.createChild('span', o);
	}

	closest(selector: string): DiffTestElement | null {
		const target = selector.toUpperCase();
		let curr: MockElement | null = this;
		while (curr) {
			if (curr instanceof DiffTestElement && curr.tagName === target) {
				return curr;
			}
			curr = curr.parentElement;
		}
		return null;
	}

	override click(): void {
		this.onclick?.();
		this.dispatchEvent('click');
	}
}

function createHost(opts?: { phone?: boolean; width?: number }) {
	const body = new DiffTestElement(opts?.phone ? 'is-phone' : '', 'body');
	const doc = {
		body,
		createTextNode: (text: string) => {
			const node = new DiffTestElement('', '#text', doc);
			node.textContent = text;
			return node;
		},
	};
	const el = new DiffTestElement('wn-cloud-relay-diff', 'div', doc);
	el.clientWidth = opts?.width ?? 860;
	body.appendChild(el);
	return { body, doc, el };
}

function collectByClass(root: MockElement, cls: string): DiffTestElement[] {
	const out: DiffTestElement[] = [];
	const visit = (node: MockElement) => {
		if (node instanceof DiffTestElement && node.hasClass(cls)) {
			out.push(node);
		}
		for (const child of node.children) {
			visit(child);
		}
	};
	visit(root);
	return out;
}

describe('renderCloudDiff', () => {
	it('renders identical notice without toolbar after CRLF normalization', async () => {
		const { el } = createHost();
		const result = await renderCloudDiff(el as unknown as HTMLElement, '甲\r\n乙\r\n', '甲\n乙\n');

		expect(result?.hasDifferences).toBe(false);
		expect(collectByClass(el, 'wn-cloud-diff-empty')).toHaveLength(1);
		expect(collectByClass(el, 'wn-cloud-diff-toolbar')).toHaveLength(0);
	});

	it('renders Chinese intra-paragraph char diffs with local/cloud column headers', async () => {
		const { el } = createHost();
		const local = '他轻轻叹了口气，转身走进了雨夜之中。';
		const cloud = '他重重叹了口气，转身走进了雨夜之中。';
		const result = await renderCloudDiff(el as unknown as HTMLElement, local, cloud);

		expect(result?.hasDifferences).toBe(true);
		expect(collectByClass(el, 'wn-cloud-diff-columns')).toHaveLength(1);
		const cols = collectByClass(el, 'wn-cloud-diff-col');
		expect(cols.map(c => c.textContent)).toEqual([
			'cloud.diff-side-local',
			'cloud.diff-side-cloud',
		]);
		expect(collectByClass(el, 'wn-snapshot-row').some(r => r.hasClass('is-modified'))).toBe(true);
		expect(collectByClass(el, 'wn-diff-del').map(n => n.textContent)).toContain('轻轻');
		expect(collectByClass(el, 'wn-diff-ins').map(n => n.textContent)).toContain('重重');
	});

	it('renders YAML frontmatter differences in collapsible details and expands on nav', async () => {
		const { el } = createHost();
		const local = '---\nstatus: draft\n---\n\n第一段正文。';
		const cloud = '---\nstatus: done\n---\n\n第一段正文。';

		await renderCloudDiff(el as unknown as HTMLElement, local, cloud);
		const details = collectByClass(el, 'wn-snapshot-yaml-details')[0];
		expect(details).toBeDefined();
		expect(details.open).toBe(false);

		const navBtns = collectByClass(el, 'wn-cloud-diff-nav-btn');
		const nextBtn = navBtns[1];
		nextBtn.click();

		expect(details.open).toBe(true);
		expect(collectByClass(el, 'wn-cloud-diff-counter')[0].textContent).toBe('1/1');
		expect(collectByClass(el, 'is-current-diff').length).toBeGreaterThan(0);
	});

	it('hides unchanged paragraphs by default and toggles full text view', async () => {
		const { el } = createHost();
		const local = '第一段未改。\n\n第二段旧文字。\n\n第三段未改。';
		const cloud = '第一段未改。\n\n第二段新文字。\n\n第三段未改。';

		await renderCloudDiff(el as unknown as HTMLElement, local, cloud);
		const toggleBtn = collectByClass(el, 'wn-cloud-diff-toggle')[0];
		expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
		expect(collectByClass(el, 'wn-snapshot-row').filter(r => r.hasClass('is-unchanged'))).toHaveLength(0);

		toggleBtn.click();
		expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');
		expect(collectByClass(el, 'wn-snapshot-row').filter(r => r.hasClass('is-unchanged')).length).toBeGreaterThan(0);
	});

	it('cycles through diff targets with prev/next buttons', async () => {
		const { el } = createHost();
		const local = '甲段。\n\n中间未改。\n\n乙段。';
		const cloud = '甲段修改。\n\n中间未改。\n\n乙段修改。';

		await renderCloudDiff(el as unknown as HTMLElement, local, cloud);
		const [prevBtn, nextBtn] = collectByClass(el, 'wn-cloud-diff-nav-btn');
		const counter = collectByClass(el, 'wn-cloud-diff-counter')[0];
		expect(counter.textContent).toBe('0/2');

		nextBtn.click();
		expect(counter.textContent).toBe('1/2');
		nextBtn.click();
		expect(counter.textContent).toBe('2/2');
		nextBtn.click();
		expect(counter.textContent).toBe('1/2');
		prevBtn.click();
		expect(counter.textContent).toBe('2/2');
	});

	it('uses unified view without column headers when unified option is true', async () => {
		const { el } = createHost();
		await renderCloudDiff(el as unknown as HTMLElement, '旧文本', '新文本', { unified: true });

		const host = collectByClass(el, 'wn-cloud-diff-host')[0];
		expect(host.hasClass('is-unified-view')).toBe(true);
		expect(collectByClass(el, 'wn-cloud-diff-columns')).toHaveLength(0);
		expect(collectByClass(el, 'wn-snapshot-side-unified').length).toBeGreaterThan(0);
	});

	it('does not touch container DOM when cancelled', async () => {
		const { el } = createHost();
		const marker = el.createDiv({ cls: 'keep-me', text: 'loading' });
		const result = await renderCloudDiff(el as unknown as HTMLElement, '旧文本', '新文本', {
			isCancelled: () => true,
		});

		expect(result).toBeNull();
		expect(el.children).toHaveLength(1);
		expect(el.children[0]).toBe(marker);
	});
});
