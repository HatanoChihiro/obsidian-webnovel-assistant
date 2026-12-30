/**
 * Obsidian API 的最小 Mock
 * 仅提供测试所需的类型桩，避免测试依赖完整的 Obsidian 运行环境
 */

import { vi } from 'vitest';

const mockWindow = {
	setTimeout: (handler: () => void, timeout?: number) => globalThis.setTimeout(handler, timeout),
	clearTimeout: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
	setInterval: (handler: () => void, timeout?: number) => globalThis.setInterval(handler, timeout),
	clearInterval: (id: ReturnType<typeof setInterval>) => globalThis.clearInterval(id),
	console: globalThis.console
};

Object.assign(globalThis, { window: mockWindow });

export class TAbstractFile {
	name: string = '';
	path: string = '';
	vault: any = {};
	parent: TFolder | null = null;

	constructor(name: string = '', path: string = '') {
		this.name = name;
		this.path = path;
	}
}

export class TFile extends TAbstractFile {
	extension: string = 'md';
	basename: string = '';
	stat: any = {};

	constructor(name: string = '', path: string = '') {
		super(name, path);
		this.basename = name ? name.replace(/\.[^/.]+$/, '') : '';
		this.extension = name && name.includes('.') ? name.split('.').pop() || 'md' : 'md';
	}
}

export class TFolder extends TAbstractFile {
	children: (TFile | TFolder)[] = [];

	constructor(name: string = '', path: string = '') {
		super(name, path);
	}

	isRoot(): boolean {
		return this.path === '/' || this.path === '';
	}
}

export class Vault {
	static recurseChildren(folder: TFolder, fn: (file: any) => void): void {
		if (!folder || !folder.children) return;
		for (const child of folder.children) {
			fn(child);
			if (child instanceof TFolder) {
				Vault.recurseChildren(child, fn);
			}
		}
	}
}

export class Platform {
	static isMobile = false;
}

export class Component {
	registerEvent(eventRef: unknown): unknown {
		return eventRef;
	}
}

export class MarkdownRenderChild extends Component {
	containerEl: HTMLElement;
	constructor(containerEl: HTMLElement) {
		super();
		this.containerEl = containerEl;
	}
	load(): void {
		this.onload();
	}
	onload(): void {}
	unload(): void {
		this.onunload();
	}
	onunload(): void {}
}

export const mockNoticeMessages: string[] = [];

export function resetNoticeMessages(): void {
	mockNoticeMessages.length = 0;
}

export class Notice {
	message: string | DocumentFragment;
	timeout?: number;

	constructor(message: string | DocumentFragment = '', timeout?: number) {
		this.message = message;
		this.timeout = timeout;
		if (typeof message === 'string') {
			mockNoticeMessages.push(message);
		}
	}

	hide(): void {}
}

export function normalizePath(path: string): string {
	return path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '');
}

if (typeof Element !== 'undefined') {
	const proto = Element.prototype as any;
	if (!proto.addClass) {
		proto.addClass = function (...classes: string[]) {
			this.classList.add(...classes);
			return this;
		};
	}
	if (!proto.removeClass) {
		proto.removeClass = function (...classes: string[]) {
			this.classList.remove(...classes);
			return this;
		};
	}
	if (!proto.empty) {
		proto.empty = function () {
			this.innerHTML = '';
		};
	}
	if (!proto.createDiv) {
		proto.createDiv = function (o?: any) {
			const div = document.createElement('div');
			if (o?.cls) div.className = o.cls;
			if (o?.text) div.textContent = o.text;
			this.appendChild(div);
			return div;
		};
	}
	if (!proto.createSpan) {
		proto.createSpan = function (o?: any) {
			const span = document.createElement('span');
			if (o?.cls) span.className = o.cls;
			if (o?.text) span.textContent = o.text;
			this.appendChild(span);
			return span;
		};
	}
	if (!proto.createEl) {
		proto.createEl = function (tag: string, o?: any) {
			const el = document.createElement(tag);
			if (o?.cls) el.className = o.cls;
			if (o?.text) el.textContent = o.text;
			if (o?.type) (el as HTMLInputElement).type = o.type;
			this.appendChild(el);
			return el;
		};
	}
}

export class Modal {
	app: any;
	modalEl: any;
	contentEl: any;

	constructor(app: any) {
		this.app = app;
		const createMockEl = () => ({
			empty: () => {},
			addClass: function() { return this; },
			removeClass: function() { return this; },
			setAttribute: () => {},
			style: { setProperty: () => {} },
			setText: () => {},
			createDiv: function(o?: any) { return createMockEl(); },
			createSpan: function(o?: any) { return createMockEl(); },
			createEl: function(tag?: string, o?: any) { return createMockEl(); },
			appendChild: () => {}
		});
		this.modalEl = typeof document !== 'undefined' ? document.createElement('div') : createMockEl();
		this.contentEl = typeof document !== 'undefined' ? document.createElement('div') : createMockEl();
	}
	open() {
		if (typeof (this as any).onOpen === 'function') {
			(this as any).onOpen();
		}
	}
	close() {
		if (typeof (this as any).onClose === 'function') {
			(this as any).onClose();
		}
	}
}

export class FuzzySuggestModal<T = unknown> extends Modal {
	placeholder = '';
	setPlaceholder(placeholder: string): void {
		this.placeholder = placeholder;
	}
	getItems(): T[] {
		return [];
	}
	getItemText(_item: T): string {
		return '';
	}
	onChooseItem(_item: T, _evt?: MouseEvent | KeyboardEvent): void {}
}

type SettingElementStub = {
	addClass: (...tokens: string[]) => SettingElementStub;
	removeClass: (...tokens: string[]) => SettingElementStub;
	querySelector: (selector: string) => unknown;
	createDiv: (options?: unknown) => SettingElementStub;
};

type SettingContainer =
	| HTMLElement
	| { createDiv?: (options?: { cls?: string }) => SettingElementStub }
	| null
	| undefined;

function createSettingElementStub(): SettingElementStub {
	const stub: SettingElementStub = {
		addClass: () => stub,
		removeClass: () => stub,
		querySelector: () => null,
		createDiv: () => createSettingElementStub()
	};
	return stub;
}

export class Setting {
	settingEl: HTMLElement | SettingElementStub;
	infoEl: HTMLElement | SettingElementStub;
	nameEl: HTMLElement | SettingElementStub;
	controlEl: HTMLElement | SettingElementStub;
	constructor(containerEl?: SettingContainer) {
		if (containerEl && typeof containerEl === 'object' && 'createDiv' in containerEl && typeof containerEl.createDiv === 'function') {
			this.settingEl = containerEl.createDiv({ cls: 'setting-item' });
			this.infoEl = this.settingEl.createDiv({ cls: 'setting-item-info' });
			this.nameEl = this.infoEl.createDiv({ cls: 'setting-item-name' });
			this.controlEl = this.settingEl.createDiv({ cls: 'setting-item-control' });
		} else {
			this.settingEl = createSettingElementStub();
			this.infoEl = createSettingElementStub();
			this.nameEl = createSettingElementStub();
			this.controlEl = createSettingElementStub();
		}
	}
	setHeading() { return this; }
	setName(name: any) { return this; }
	setDesc(desc: any) { return this; }
	addToggle(cb: any) { return this; }
	addButton(cb: any) { return this; }
	addExtraButton(cb: any) { return this; }
}

export interface TooltipOptions {
	placement?: 'top' | 'bottom' | 'left' | 'right';
	delay?: number;
	classes?: string[];
}

export function setIcon(el: any, iconId: string) {}
export function requireApiVersion(_version: string): boolean {
	return false;
}
export function setTooltip(el: HTMLElement, tooltip: string, _options?: TooltipOptions): void {
	el.setAttribute('aria-label', tooltip);
}

export class MarkdownView {
	file?: any;
	editor?: any;
	containerEl?: any;
	getMode?(): string {
		return 'source';
	}
}

export class WorkspaceLeaf {
	view?: any;
	parent?: any;
	openFile(file: any, options?: any): Promise<void> {
		return Promise.resolve();
	}
	getViewState(): any {
		return {};
	}
}

export class ItemView extends Component {
	leaf: WorkspaceLeaf;
	containerEl: unknown;
	app: unknown;
	constructor(leaf: WorkspaceLeaf) {
		super();
		this.leaf = leaf;
		this.app = (leaf as unknown as { app?: unknown }).app ?? {};
		type MockElement = {
			empty: () => void;
			addClass: () => MockElement;
			removeClass: () => MockElement;
			setAttribute: () => void;
			removeAttribute: () => void;
			addEventListener: () => void;
			setCssProps: () => MockElement;
			style: { setProperty: () => void };
			setText: () => void;
			createDiv: () => MockElement;
			createSpan: () => MockElement;
			createEl: () => MockElement;
			appendChild: () => void;
			children: MockElement[];
		};
		const createMockEl = (withChildren = false): MockElement => {
			const el: MockElement = {
				empty: () => {},
				addClass: () => el,
				removeClass: () => el,
				setAttribute: () => {},
				removeAttribute: () => {},
				addEventListener: () => {},
				setCssProps: () => el,
				style: { setProperty: () => {} },
				setText: () => {},
				createDiv: () => createMockEl(false),
				createSpan: () => createMockEl(false),
				createEl: () => createMockEl(false),
				appendChild: () => {},
				children: []
			};
			if (withChildren) {
				el.children = [createMockEl(false), createMockEl(false)];
			}
			return el;
		};
		if (typeof document !== 'undefined') {
			const containerEl = document.createElement('div');
			containerEl.createDiv({ cls: 'view-header' });
			containerEl.createDiv({ cls: 'view-content' });
			this.containerEl = containerEl;
		} else {
			this.containerEl = createMockEl(true);
		}
	}
	getViewType(): string { return ''; }
	getDisplayText(): string { return ''; }
	getIcon(): string { return ''; }
	getState(): Record<string, unknown> { return {}; }
	setState(_state: unknown, _result: { history: boolean }): Promise<void> { return Promise.resolve(); }
	onOpen(): Promise<void> { return Promise.resolve(); }
	onClose(): Promise<void> { return Promise.resolve(); }
}

export class Menu {
	addItem(cb: (item: {
		setTitle: () => unknown;
		setIcon: () => unknown;
		setChecked: () => unknown;
		setWarning?: () => unknown;
		onClick: () => unknown;
	}) => void) {
		const item = {
			setTitle: () => item,
			setIcon: () => item,
			setChecked: () => item,
			setWarning: () => item,
			onClick: () => item,
		};
		cb(item);
		return this;
	}
	addSeparator() { return this; }
	showAtMouseEvent(_evt: unknown) {}
	showAtPosition(_position: { x: number; y: number }, _doc?: Document) { return this; }
}

export async function requestUrl(_params: unknown): Promise<{
	status: number;
	headers: Record<string, string>;
	arrayBuffer: ArrayBuffer;
	text: string;
	json: unknown;
}> {
	return { status: 200, headers: {}, arrayBuffer: new ArrayBuffer(0), text: '', json: {} };
}

export const parseYaml = vi.fn((_text: string): unknown => ({}));
export const stringifyYaml = vi.fn((obj: unknown): string => JSON.stringify(obj, null, 2));
