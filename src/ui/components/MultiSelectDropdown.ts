import { t } from '../../i18n';

export interface MultiSelectDropdownOption {
	value: string;
	label: string;
}

export interface MultiSelectDropdownConfig {
	allLabel: string;
	options: readonly (string | MultiSelectDropdownOption)[];
	selected: readonly string[];
	searchThreshold?: number;
	searchPlaceholder?: string;
	noMatchText?: string;
	emptyText?: string;
	onChange: (selected: string[]) => void;
	onClose?: () => void;
}

export interface MountedAnchoredPopover {
	popoverEl: HTMLElement;
	listEl: HTMLElement;
	reposition: () => void;
	destroy: () => void;
}

/**
 * 挂载锚定浮层面板、可选搜索框以及文档/窗口全局关闭监听。
 * 供 MultiSelectDropdownPopover 与 SingleSelectDropdown 共用生命周期逻辑。
 */
export function mountAnchoredDropdownPopover(options: {
	initialAnchorEl: HTMLElement;
	getAnchorEl: () => HTMLElement | null;
	optionCount: number;
	searchThreshold?: number;
	searchPlaceholder?: string;
	multiSelectable?: boolean;
	onSearch: (query: string) => void;
	onCloseRequest: () => void;
}): MountedAnchoredPopover | null {
	const doc = options.initialAnchorEl.ownerDocument;
	const win = doc?.defaultView ?? window;
	if (!doc?.body) return null;

	const popover = doc.body.createDiv({ cls: 'wn-multiselect-popover' });
	options.initialAnchorEl.setAttribute('aria-expanded', 'true');

	const threshold = options.searchThreshold ?? 8;
	if (options.optionCount > threshold) {
		const placeholder = options.searchPlaceholder ?? t('common.searchable-select-placeholder');
		const searchWrap = popover.createDiv({ cls: 'wn-multiselect-popover-search-wrap' });
		const searchInput = searchWrap.createEl('input', {
			type: 'search',
			cls: 'wn-multiselect-popover-search',
			attr: {
				placeholder,
				'aria-label': placeholder
			}
		});
		searchInput.placeholder = placeholder;
		searchInput.addEventListener('input', () => {
			options.onSearch(searchInput.value.trim().toLowerCase());
		});
	}

	const listEl = popover.createDiv({ cls: 'wn-multiselect-popover-list' });
	listEl.setAttribute('role', 'listbox');
	if (options.multiSelectable) {
		listEl.setAttribute('aria-multiselectable', 'true');
	}

	const reposition = () => {
		const anchorEl = options.getAnchorEl();
		if (anchorEl && popover.isConnected !== false) {
			positionAnchoredPopover(anchorEl, popover);
		}
	};

	const onPointerDown = (event: PointerEvent) => {
		const anchorEl = options.getAnchorEl();
		if (anchorEl?.isConnected === false) {
			options.onCloseRequest();
			return;
		}
		const target = event.target && typeof event.target === 'object' && 'nodeType' in event.target
			? (event.target as Node)
			: null;
		if (target && (popover.contains(target) || anchorEl?.contains(target))) {
			return;
		}
		options.onCloseRequest();
	};
	const onKeyDown = (event: KeyboardEvent) => {
		const anchorEl = options.getAnchorEl();
		if (anchorEl?.isConnected === false) {
			options.onCloseRequest();
			return;
		}
		if (event.key === 'Escape') {
			event.preventDefault();
			options.onCloseRequest();
			anchorEl?.focus?.({ preventScroll: true });
		}
	};
	const onResize = () => {
		const anchorEl = options.getAnchorEl();
		if (anchorEl?.isConnected === false) {
			options.onCloseRequest();
			return;
		}
		reposition();
	};
	const onWindowUnload = () => {
		options.onCloseRequest();
	};

	doc.addEventListener('pointerdown', onPointerDown, true);
	doc.addEventListener('keydown', onKeyDown);
	win.addEventListener('resize', onResize);
	win.addEventListener('unload', onWindowUnload);

	const destroy = () => {
		doc.removeEventListener('pointerdown', onPointerDown, true);
		doc.removeEventListener('keydown', onKeyDown);
		win.removeEventListener('resize', onResize);
		win.removeEventListener('unload', onWindowUnload);
		const anchorEl = options.getAnchorEl();
		if (anchorEl && anchorEl.isConnected !== false) {
			anchorEl.setAttribute('aria-expanded', 'false');
		}
		popover.remove();
	};

	return {
		popoverEl: popover,
		listEl,
		reposition,
		destroy
	};
}

export function positionAnchoredPopover(anchorEl: HTMLElement, popoverEl: HTMLElement): void {
	const doc = anchorEl.ownerDocument;
	const win = doc?.defaultView ?? window;
	if (typeof anchorEl.getBoundingClientRect !== 'function') return;

	const rect = anchorEl.getBoundingClientRect();
	const viewportPadding = 8;
	const gap = 4;
	const minWidth = Math.max(Math.round(rect.width), 168);
	const maxWidth = Math.max(168, Math.min(280, win.innerWidth - viewportPadding * 2));
	const width = Math.min(minWidth, maxWidth);
	const left = Math.max(
		viewportPadding,
		Math.min(rect.left, win.innerWidth - width - viewportPadding)
	);

	const vv = win.visualViewport;
	const viewportTop = vv?.offsetTop ?? 0;
	const viewportHeight = vv?.height ?? win.innerHeight;
	const kbInsetRaw = parseFloat(doc?.body?.style?.getPropertyValue?.('--wn-modal-kb-inset') || '0');
	const kbInset = Number.isFinite(kbInsetRaw) ? Math.max(0, kbInsetRaw) : 0;
	const viewportBottom = Math.min(viewportTop + viewportHeight, win.innerHeight - kbInset);
	const spaceBelow = Math.max(0, viewportBottom - rect.bottom - gap - viewportPadding);
	const spaceAbove = Math.max(0, rect.top - viewportTop - gap - viewportPadding);
	const openBelow = spaceBelow >= 160 || spaceBelow >= spaceAbove;
	const availableHeight = Math.max(120, Math.min(280, openBelow ? spaceBelow : spaceAbove));

	const props: Record<string, string> = {
		'--wn-popover-left': `${Math.round(left)}px`,
		'--wn-popover-min-width': `${Math.round(width)}px`,
		'--wn-popover-max-width': `${Math.round(maxWidth)}px`,
		'--wn-popover-max-height': `${Math.round(availableHeight)}px`
	};
	if (openBelow) {
		props['--wn-popover-top'] = `${Math.round(rect.bottom + gap)}px`;
	} else {
		props['--wn-popover-bottom'] = `${Math.round(win.innerHeight - rect.top + gap)}px`;
	}
	popoverEl.toggleClass('is-dropup', !openBelow);
	popoverEl.setCssProps(props);
}

function normalizeOptions(options: readonly (string | MultiSelectDropdownOption)[]): MultiSelectDropdownOption[] {
	return options.map((opt) => (
		typeof opt === 'string'
			? { value: opt, label: opt }
			: { value: opt.value, label: opt.label || opt.value }
	));
}

/**
 * Lightweight anchored multi-select dropdown checklist popover.
 * Clicking an option immediately toggles selection and fires `onChange`
 * while keeping the popover open for rapid multi-selection.
 */
export class MultiSelectDropdownPopover {
	private static readonly openInstances = new Set<MultiSelectDropdownPopover>();

	public static closeAll(): void {
		for (const instance of Array.from(MultiSelectDropdownPopover.openInstances)) {
			instance.close();
		}
	}

	private anchorEl: HTMLElement | null = null;
	private popoverEl: HTMLElement | null = null;
	private listEl: HTMLElement | null = null;
	private config: MultiSelectDropdownConfig | null = null;
	private options: MultiSelectDropdownOption[] = [];
	private selectedSet = new Set<string>();
	private searchQuery = '';
	private cleanupPopover: (() => void) | null = null;
	private isClosing = false;

	public isDropdownOpen(): boolean {
		return Boolean(this.popoverEl?.isConnected);
	}

	public open(anchorEl: HTMLElement, config: MultiSelectDropdownConfig): void {
		this.close();

		this.anchorEl = anchorEl;
		this.config = config;
		this.options = normalizeOptions(config.options);
		this.selectedSet = new Set(config.selected);
		this.searchQuery = '';

		const mounted = mountAnchoredDropdownPopover({
			initialAnchorEl: anchorEl,
			getAnchorEl: () => this.anchorEl,
			optionCount: this.options.length,
			searchThreshold: config.searchThreshold,
			searchPlaceholder: config.searchPlaceholder,
			multiSelectable: true,
			onSearch: (query) => {
				this.searchQuery = query;
				this.renderList();
				this.positionPopover();
			},
			onCloseRequest: () => this.close()
		});
		if (!mounted) {
			this.anchorEl = null;
			this.config = null;
			return;
		}

		this.popoverEl = mounted.popoverEl;
		this.listEl = mounted.listEl;
		this.cleanupPopover = mounted.destroy;
		MultiSelectDropdownPopover.openInstances.add(this);

		this.renderList();
		mounted.reposition();
	}

	public reanchor(
		newAnchorEl: HTMLElement,
		nextSelected: readonly string[],
		nextOptions?: readonly (string | MultiSelectDropdownOption)[]
	): void {
		if (!this.popoverEl?.isConnected) return;
		this.anchorEl = newAnchorEl;
		newAnchorEl.setAttribute('aria-expanded', 'true');
		this.selectedSet = new Set(nextSelected);
		if (nextOptions) {
			this.options = normalizeOptions(nextOptions);
		}
		this.renderList();
		this.positionPopover();
	}

	public close(): void {
		if (this.isClosing) return;
		this.isClosing = true;
		MultiSelectDropdownPopover.openInstances.delete(this);
		try {
			this.cleanupPopover?.();
			this.cleanupPopover = null;

			const onClose = this.config?.onClose;
			this.anchorEl = null;
			this.popoverEl = null;
			this.listEl = null;
			this.config = null;
			this.searchQuery = '';
			onClose?.();
		} finally {
			this.isClosing = false;
		}
	}

	private renderList(): void {
		const listEl = this.listEl;
		const config = this.config;
		if (!listEl || !config) return;

		listEl.empty();

		const query = this.searchQuery;
		const filtered = query
			? this.options.filter(opt => opt.label.toLowerCase().includes(query) || opt.value.toLowerCase().includes(query))
			: this.options;

		if (!query) {
			const isAll = this.selectedSet.size === 0;
			const allBtn = listEl.createEl('button', {
				type: 'button',
				cls: isAll
					? 'wn-multiselect-popover-item wn-multiselect-popover-all is-selected'
					: 'wn-multiselect-popover-item wn-multiselect-popover-all'
			});
			allBtn.setAttr('role', 'option');
			allBtn.setAttr('aria-selected', isAll ? 'true' : 'false');
			allBtn.createSpan({
				cls: 'wn-multiselect-popover-check',
				text: isAll ? '✓' : ''
			});
			allBtn.createSpan({
				cls: 'wn-multiselect-popover-text',
				text: config.allLabel
			});
			allBtn.addEventListener('click', () => {
				if (this.selectedSet.size === 0) return;
				this.selectedSet.clear();
				this.renderList();
				config.onChange([]);
			});
		}

		if (filtered.length === 0) {
			listEl.createDiv({
				cls: 'wn-multiselect-popover-empty',
				text: this.options.length === 0
					? (config.emptyText ?? t('common.no-matching-entries'))
					: (config.noMatchText ?? t('common.searchable-select-no-match'))
			});
			return;
		}

		for (const opt of filtered) {
			const isSelected = this.selectedSet.has(opt.value);
			const itemBtn = listEl.createEl('button', {
				type: 'button',
				cls: isSelected
					? 'wn-multiselect-popover-item is-selected'
					: 'wn-multiselect-popover-item'
			});
			itemBtn.setAttr('role', 'option');
			itemBtn.setAttr('aria-selected', isSelected ? 'true' : 'false');
			itemBtn.createSpan({
				cls: 'wn-multiselect-popover-check',
				text: isSelected ? '✓' : ''
			});
			itemBtn.createSpan({
				cls: 'wn-multiselect-popover-text',
				text: opt.label
			});
			itemBtn.addEventListener('click', () => {
				if (this.selectedSet.has(opt.value)) {
					this.selectedSet.delete(opt.value);
				} else {
					this.selectedSet.add(opt.value);
				}
				this.renderList();
				config.onChange(Array.from(this.selectedSet));
			});
		}
	}

	private positionPopover(): void {
		if (!this.popoverEl || !this.anchorEl) return;
		positionAnchoredPopover(this.anchorEl, this.popoverEl);
	}
}
