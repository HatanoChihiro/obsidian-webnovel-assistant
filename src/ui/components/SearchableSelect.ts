import { t } from '../../i18n';

export interface SearchableSelectOption {
	value: string;
	label: string;
	/** Optional text used for keyword matching (defaults to label) */
	searchText?: string;
	/** Optional text displayed in the input when selected (defaults to label) */
	displayText?: string;
}

export interface SearchableSelectConfig {
	container: HTMLElement;
	options: readonly SearchableSelectOption[];
	value?: string;
	/** Label for the blank/reset option shown at top of dropdown when empty selection is allowed */
	emptyOptionLabel?: string;
	placeholder?: string;
	noMatchText?: string;
	ariaLabel?: string;
	/** Extra CSS classes on the root wrapper */
	cls?: string;
	/** Extra CSS classes on the text input */
	inputCls?: string;
	/** Compact styling for inline flex rows (e.g. LoreScopePicker) */
	compact?: boolean;
	/**
	 * When true (combobox mode), typing arbitrary text directly updates the value
	 * instead of reverting on blur.
	 */
	allowCustomValue?: boolean;
	onChange?: (value: string, option?: SearchableSelectOption) => void;
}

interface RenderedOption {
	value: string;
	label: string;
	option?: SearchableSelectOption;
	isEmptyOption?: boolean;
}

function setClassState(el: HTMLElement, cls: string, enabled: boolean): void {
	if (enabled) {
		el.addClass(cls);
	} else {
		el.removeClass(cls);
	}
}

function tokenizeQuery(query: string): string[] {
	return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesTokens(text: string, tokens: readonly string[]): boolean {
	if (tokens.length === 0) return true;
	const lower = text.toLowerCase();
	return tokens.every(tok => lower.includes(tok));
}

function renderHighlightedText(container: HTMLElement, text: string, tokens: readonly string[]): void {
	if (tokens.length === 0 || !text) {
		container.textContent = text;
		return;
	}
	const lower = text.toLowerCase();
	const ranges: Array<[number, number]> = [];
	for (const tok of tokens) {
		let startIdx = 0;
		while (startIdx < lower.length) {
			const idx = lower.indexOf(tok, startIdx);
			if (idx === -1) break;
			ranges.push([idx, idx + tok.length]);
			startIdx = idx + tok.length;
		}
	}
	if (ranges.length === 0) {
		container.textContent = text;
		return;
	}
	ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
	const merged: Array<[number, number]> = [];
	for (const [s, e] of ranges) {
		const last = merged[merged.length - 1];
		if (last && s <= last[1]) {
			if (e > last[1]) last[1] = e;
		} else {
			merged.push([s, e]);
		}
	}

	let cursor = 0;
	for (const [s, e] of merged) {
		if (s > cursor) {
			container.createSpan({ text: text.slice(cursor, s) });
		}
		container.createEl('mark', {
			cls: 'wn-searchable-select-match',
			text: text.slice(s, e)
		});
		cursor = e;
	}
	if (cursor < text.length) {
		container.createSpan({ text: text.slice(cursor) });
	}
}

/**
 * Shared searchable select / combobox component for large option lists
 * (existing foreshadowings, timeline nodes, chapters, lore entries).
 */
export class SearchableSelect {
	private static readonly openInstances = new Set<SearchableSelect>();

	public static closeAll(): void {
		for (const instance of Array.from(SearchableSelect.openInstances)) {
			instance.close();
		}
	}

	readonly rootEl: HTMLElement;
	readonly inputEl: HTMLInputElement;
	private readonly clearBtn: HTMLButtonElement;
	private readonly dropdownEl: HTMLElement;

	private options: SearchableSelectOption[];
	private currentValue: string;
	private readonly emptyOptionLabel?: string;
	private readonly noMatchText: string;
	private readonly allowCustomValue: boolean;
	private readonly onChange?: (value: string, option?: SearchableSelectOption) => void;

	private isOpen = false;
	private isPortaled = false;
	private isFiltering = false;
	private isDisabled = false;
	private activeIndex = -1;
	private visibleItems: RenderedOption[] = [];
	private portalCleanupFns: Array<() => void> = [];

	constructor(config: SearchableSelectConfig) {
		this.options = [...config.options];
		this.emptyOptionLabel = config.emptyOptionLabel;
		this.noMatchText = config.noMatchText || t('common.searchable-select-no-match');
		this.allowCustomValue = Boolean(config.allowCustomValue);
		this.onChange = config.onChange;
		this.currentValue = config.value ?? '';

		const rootClasses = ['wn-searchable-select'];
		if (config.compact) rootClasses.push('is-compact');
		if (config.cls) rootClasses.push(...config.cls.split(/\s+/).filter(Boolean));
		this.rootEl = config.container.createDiv({ cls: rootClasses.join(' ') });

		const inputWrap = this.rootEl.createDiv({ cls: 'wn-searchable-select-input-wrap' });
		const inputClasses = ['wn-searchable-select-input'];
		if (config.inputCls) inputClasses.push(...config.inputCls.split(/\s+/).filter(Boolean));

		this.inputEl = inputWrap.createEl('input', {
			type: 'text',
			cls: inputClasses.join(' ')
		});
		this.inputEl.placeholder = config.placeholder || t('common.searchable-select-placeholder');
		this.inputEl.setAttr('autocomplete', 'off');
		this.inputEl.setAttr('role', 'combobox');
		this.inputEl.setAttr('aria-expanded', 'false');
		this.inputEl.setAttr('aria-autocomplete', 'list');
		if (config.ariaLabel) {
			this.inputEl.setAttr('aria-label', config.ariaLabel);
		}

		this.clearBtn = inputWrap.createEl('button', {
			type: 'button',
			cls: 'wn-searchable-select-clear',
			text: '×'
		});
		this.clearBtn.setAttr('aria-label', t('common.searchable-select-clear'));
		this.clearBtn.setAttr('tabindex', '-1');

		inputWrap.createSpan({
			cls: 'wn-searchable-select-chevron',
			text: '▾'
		});

		this.dropdownEl = this.rootEl.createDiv({ cls: 'wn-searchable-select-dropdown' });
		this.dropdownEl.setAttr('role', 'listbox');
		this.dropdownEl.hidden = true;

		this.syncInputFromValue();
		this.bindEvents();
	}

	private findOptionByValue(value: string): SearchableSelectOption | undefined {
		if (!value) return undefined;
		return this.options.find(opt => opt.value === value);
	}

	private getDisplayTextForValue(value: string): string {
		if (!value) return '';
		const matched = this.findOptionByValue(value);
		return matched ? (matched.displayText ?? matched.label) : value;
	}

	private syncInputFromValue(): void {
		this.inputEl.value = this.getDisplayTextForValue(this.currentValue);
		this.rootEl.setAttr('data-value', this.currentValue);
		this.syncClearButton();
	}

	private syncClearButton(): void {
		const canClearValue = Boolean(this.currentValue) && (this.allowCustomValue || this.emptyOptionLabel !== undefined);
		const hasFilterText = this.isFiltering && this.inputEl.value.length > 0;
		const showClear = !this.isDisabled && (canClearValue || hasFilterText);
		this.clearBtn.hidden = !showClear;
		setClassState(this.rootEl, 'has-clear', showClear);
		setClassState(this.rootEl, 'has-value', Boolean(this.currentValue));
	}

	private bindEvents(): void {
		this.inputEl.addEventListener('focus', () => {
			if (this.isDisabled) return;
			this.isFiltering = false;
			this.openDropdown();
			if (!this.allowCustomValue && this.inputEl.value) {
				this.inputEl.select?.();
			}
		});

		this.inputEl.addEventListener('click', () => {
			if (this.isDisabled) return;
			if (!this.isOpen) {
				this.isFiltering = false;
				this.openDropdown();
			}
		});

		this.inputEl.addEventListener('input', () => {
			if (this.isDisabled) return;
			this.isFiltering = true;
			if (this.allowCustomValue) {
				this.currentValue = this.inputEl.value;
				this.rootEl.setAttr('data-value', this.currentValue);
				const exact = this.findOptionByValue(this.currentValue);
				this.onChange?.(this.currentValue, exact);
			}
			if (!this.isOpen) {
				this.openDropdown();
			} else {
				this.renderDropdown();
			}
			this.syncClearButton();
		});

		this.inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
			if (this.isDisabled) return;
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				if (!this.isOpen) {
					this.isFiltering = false;
					this.openDropdown();
				}
				if (this.visibleItems.length > 0) {
					this.activeIndex = (this.activeIndex + 1) % this.visibleItems.length;
					this.syncActiveOption();
				}
				return;
			}
			if (e.key === 'ArrowUp') {
				e.preventDefault();
				if (!this.isOpen) {
					this.isFiltering = false;
					this.openDropdown();
				}
				if (this.visibleItems.length > 0) {
					this.activeIndex = this.activeIndex <= 0
						? this.visibleItems.length - 1
						: this.activeIndex - 1;
					this.syncActiveOption();
				}
				return;
			}
			if (e.key === 'Enter' && !e.isComposing) {
				if (this.isOpen && this.visibleItems.length > 0) {
					const idx = this.activeIndex >= 0 ? this.activeIndex : (this.isFiltering ? 0 : -1);
					if (idx >= 0 && idx < this.visibleItems.length) {
						e.preventDefault();
						this.selectRenderedItem(this.visibleItems[idx]);
					}
				}
				return;
			}
			if (e.key === 'Escape') {
				if (this.isOpen) {
					e.preventDefault();
					e.stopPropagation();
					this.closeDropdown(true);
				}
			}
		});

		// Prevent dropdown scrollbar/item mousedown from blurring the input before click fires
		this.dropdownEl.addEventListener('mousedown', (e: MouseEvent) => {
			e.preventDefault();
		});

		this.clearBtn.addEventListener('mousedown', (e: MouseEvent) => {
			e.preventDefault();
		});

		this.clearBtn.onclick = () => {
			if (this.isDisabled) return;
			if (this.isFiltering && this.inputEl.value && !this.allowCustomValue) {
				this.inputEl.value = '';
				this.isFiltering = true;
				this.renderDropdown();
				this.syncClearButton();
				this.inputEl.focus();
				return;
			}
			this.commitValue('', undefined);
			this.closeDropdown(false);
		};

		this.rootEl.addEventListener('focusout', (e: FocusEvent) => {
			const related = e.relatedTarget as Node | null;
			if (related && (this.rootEl.contains(related) || this.dropdownEl.contains(related))) {
				return;
			}
			if (this.isOpen) {
				this.closeDropdown(true);
			} else if (!this.allowCustomValue) {
				this.syncInputFromValue();
			}
		});

		// Fallback for environments (like MockElement) that dispatch blur on input directly
		this.inputEl.addEventListener('blur', () => {
			if (!this.isOpen) return;
			const doc = this.rootEl.ownerDocument;
			const active = doc?.activeElement ?? null;
			if (active && (this.rootEl.contains(active) || this.dropdownEl.contains(active))) return;
			this.closeDropdown(true);
		});
	}

	private getAnchorRect(): DOMRect | null {
		if (typeof this.inputEl.getBoundingClientRect === 'function') {
			return this.inputEl.getBoundingClientRect();
		}
		if (typeof this.rootEl.getBoundingClientRect === 'function') {
			return this.rootEl.getBoundingClientRect();
		}
		return null;
	}

	private positionPortalDropdown(rectArg?: DOMRect | null): void {
		const doc = this.rootEl.ownerDocument;
		const win = doc?.defaultView ?? window;
		const rect = rectArg ?? this.getAnchorRect();
		if (!doc || !rect) return;

		const vv = win.visualViewport;
		const viewportTop = vv?.offsetTop ?? 0;
		const viewportHeight = vv?.height ?? win.innerHeight;
		const kbInsetRaw = parseFloat(doc.body?.style?.getPropertyValue?.('--wn-modal-kb-inset') || '0');
		const kbInset = Number.isFinite(kbInsetRaw) ? Math.max(0, kbInsetRaw) : 0;
		const viewportBottom = Math.min(viewportTop + viewportHeight, win.innerHeight - kbInset);
		const viewportPadding = 8;
		const gap = 2;

		const spaceBelow = Math.max(0, viewportBottom - rect.bottom - gap - viewportPadding);
		const spaceAbove = Math.max(0, rect.top - viewportTop - gap - viewportPadding);
		const openBelow = spaceBelow >= 160 || spaceBelow >= spaceAbove;
		const availableHeight = Math.max(100, Math.min(240, openBelow ? spaceBelow : spaceAbove));

		const maxWidth = Math.max(160, Math.min(380, win.innerWidth - viewportPadding * 2));
		const width = Math.min(Math.max(Math.round(rect.width), 160), maxWidth);
		const left = Math.max(
			viewportPadding,
			Math.min(rect.left, win.innerWidth - width - viewportPadding)
		);

		const props: Record<string, string> = {
			'--wn-select-left': `${Math.round(left)}px`,
			'--wn-select-min-width': `${Math.round(width)}px`,
			'--wn-select-max-width': `${Math.round(maxWidth)}px`,
			'--wn-select-max-height': `${Math.round(availableHeight)}px`
		};
		if (openBelow) {
			props['--wn-select-top'] = `${Math.round(rect.bottom + gap)}px`;
		} else {
			props['--wn-select-bottom'] = `${Math.round(win.innerHeight - rect.top + gap)}px`;
		}
		this.dropdownEl.setCssProps(props);
		setClassState(this.dropdownEl, 'is-dropup', !openBelow);
		setClassState(this.rootEl, 'is-dropup', !openBelow);
	}

	private updateDropDirection(): void {
		const rect = this.getAnchorRect();
		if (!rect) {
			this.rootEl.removeClass('is-dropup');
			return;
		}
		const doc = this.rootEl.ownerDocument;
		const win = doc?.defaultView ?? window;
		const vv = win.visualViewport;
		const kbInsetRaw = parseFloat(doc?.body?.style?.getPropertyValue?.('--wn-modal-kb-inset') || '0');
		const kbInset = Number.isFinite(kbInsetRaw) ? Math.max(0, kbInsetRaw) : 0;
		let boundTop = vv?.offsetTop ?? 0;
		let boundBottom = Math.min(boundTop + (vv?.height ?? win.innerHeight), win.innerHeight - kbInset);
		if (typeof win.getComputedStyle === 'function') {
			let parent = this.rootEl.parentElement;
			while (parent && parent.tagName !== 'BODY' && parent.tagName !== 'HTML') {
				const overflowY = win.getComputedStyle(parent).overflowY;
				if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'hidden' || overflowY === 'clip') {
					const parentRect = parent.getBoundingClientRect();
					boundTop = Math.max(boundTop, parentRect.top);
					boundBottom = Math.min(boundBottom, parentRect.bottom);
					break;
				}
				parent = parent.parentElement;
			}
		}
		const spaceBelow = boundBottom - rect.bottom;
		const spaceAbove = rect.top - boundTop;
		const shouldDropUp = spaceBelow < 160 && spaceAbove > spaceBelow;
		setClassState(this.rootEl, 'is-dropup', shouldDropUp);
	}

	private mountPortalListeners(): void {
		this.cleanupPortalListeners();
		const doc = this.rootEl.ownerDocument;
		const win = doc?.defaultView ?? window;
		if (!doc) return;

		const onPointerDown = (event: PointerEvent) => {
			if (this.rootEl.isConnected === false) {
				this.closeDropdown(true);
				return;
			}
			const target = event.target && typeof event.target === 'object' && 'nodeType' in event.target
				? (event.target as Node)
				: null;
			if (target && (this.rootEl.contains(target) || this.dropdownEl.contains(target))) {
				return;
			}
			this.closeDropdown(true);
		};
		const onScroll = (event: Event) => {
			const target = event.target && typeof event.target === 'object' && 'nodeType' in event.target
				? (event.target as Node)
				: null;
			if (target && (target === this.dropdownEl || this.dropdownEl.contains(target))) {
				return;
			}
			if (this.rootEl.isConnected === false) {
				this.closeDropdown(false);
				return;
			}
			this.positionPortalDropdown();
		};
		const onResize = () => {
			if (this.rootEl.isConnected === false) {
				this.closeDropdown(false);
				return;
			}
			this.positionPortalDropdown();
		};
		const onUnload = () => {
			this.closeDropdown(false);
		};

		doc.addEventListener('pointerdown', onPointerDown, true);
		doc.addEventListener('scroll', onScroll, true);
		win.addEventListener('resize', onResize);
		win.addEventListener('unload', onUnload);

		this.portalCleanupFns.push(
			() => doc.removeEventListener('pointerdown', onPointerDown, true),
			() => doc.removeEventListener('scroll', onScroll, true),
			() => win.removeEventListener('resize', onResize),
			() => win.removeEventListener('unload', onUnload)
		);
	}

	private cleanupPortalListeners(): void {
		for (const cleanup of this.portalCleanupFns) {
			cleanup();
		}
		this.portalCleanupFns = [];
	}

	private unmountPortal(): void {
		this.cleanupPortalListeners();
		if (!this.isPortaled) return;
		this.isPortaled = false;
		this.dropdownEl.removeClass('is-portal');
		this.dropdownEl.removeClass('is-dropup');
		if (this.rootEl.isConnected !== false) {
			this.rootEl.appendChild(this.dropdownEl);
		} else {
			this.dropdownEl.remove();
		}
	}

	private openDropdown(): void {
		this.isOpen = true;
		SearchableSelect.openInstances.add(this);
		this.rootEl.addClass('is-open');
		this.inputEl.setAttr('aria-expanded', 'true');
		this.dropdownEl.hidden = false;

		const doc = this.rootEl.ownerDocument;
		const rect = this.getAnchorRect();
		if (doc?.body && typeof doc.body.appendChild === 'function' && rect && (rect.width > 0 || rect.height > 0)) {
			if (!this.isPortaled) {
				doc.body.appendChild(this.dropdownEl);
				this.dropdownEl.addClass('is-portal');
				this.isPortaled = true;
			}
			this.positionPortalDropdown(rect);
			this.mountPortalListeners();
		} else {
			this.updateDropDirection();
		}

		this.renderDropdown();
		this.syncClearButton();
	}

	private closeDropdown(restoreInput: boolean): void {
		this.isOpen = false;
		this.isFiltering = false;
		this.activeIndex = -1;
		SearchableSelect.openInstances.delete(this);
		this.unmountPortal();
		this.rootEl.removeClass('is-open');
		this.rootEl.removeClass('is-dropup');
		this.inputEl.setAttr('aria-expanded', 'false');
		this.dropdownEl.hidden = true;
		if (restoreInput && !this.allowCustomValue) {
			this.syncInputFromValue();
		} else {
			this.syncClearButton();
		}
	}

	close(): void {
		if (this.isOpen || this.isPortaled) {
			this.closeDropdown(false);
		} else {
			this.cleanupPortalListeners();
		}
	}

	private renderDropdown(): void {
		this.dropdownEl.empty();
		const query = this.isFiltering ? this.inputEl.value : '';
		const tokens = tokenizeQuery(query);
		const items: RenderedOption[] = [];

		if (this.emptyOptionLabel !== undefined && (!this.isFiltering || tokens.length === 0 || matchesTokens(this.emptyOptionLabel, tokens))) {
			items.push({
				value: '',
				label: this.emptyOptionLabel,
				isEmptyOption: true
			});
		}

		for (const opt of this.options) {
			const haystack = opt.searchText ?? opt.label;
			if (matchesTokens(haystack, tokens)) {
				items.push({
					value: opt.value,
					label: opt.label,
					option: opt
				});
			}
		}

		this.visibleItems = items;

		if (items.length === 0) {
			this.activeIndex = -1;
			this.dropdownEl.createDiv({
				cls: 'wn-searchable-select-empty',
				text: this.noMatchText
			});
			return;
		}

		if (this.isFiltering && tokens.length > 0) {
			this.activeIndex = 0;
		} else {
			const selectedIdx = items.findIndex(item => item.value === this.currentValue);
			this.activeIndex = selectedIdx;
		}

		items.forEach((item, index) => {
			const isSelected = item.value === this.currentValue;
			const isActive = index === this.activeIndex;
			const cls = ['wn-searchable-select-option'];
			if (item.isEmptyOption) cls.push('is-empty-option');
			if (isSelected) cls.push('is-selected');
			if (isActive) cls.push('is-active');

			const optEl = this.dropdownEl.createEl('button', {
				type: 'button',
				cls: cls.join(' ')
			});
			optEl.setAttr('role', 'option');
			optEl.setAttr('aria-selected', isSelected ? 'true' : 'false');
			optEl.setAttr('data-option-value', item.value);

			const labelEl = optEl.createSpan({ cls: 'wn-searchable-select-option-label' });
			renderHighlightedText(labelEl, item.label, tokens);

			optEl.addEventListener('mouseenter', () => {
				this.activeIndex = index;
				this.syncActiveOption(false);
			});
			optEl.onclick = () => {
				this.selectRenderedItem(item);
			};
		});
	}

	private syncActiveOption(scrollIntoView = true): void {
		const optionEls = this.dropdownEl.querySelectorAll<HTMLElement>('.wn-searchable-select-option');
		optionEls.forEach((el, idx) => {
			const active = idx === this.activeIndex;
			setClassState(el, 'is-active', active);
			if (active && scrollIntoView && typeof el.scrollIntoView === 'function') {
				el.scrollIntoView({ block: 'nearest' });
			}
		});
	}

	private selectRenderedItem(item: RenderedOption): void {
		this.commitValue(item.value, item.option);
		this.closeDropdown(false);
	}

	private commitValue(nextValue: string, option: SearchableSelectOption | undefined): void {
		const changed = this.currentValue !== nextValue;
		this.currentValue = nextValue;
		this.isFiltering = false;
		this.syncInputFromValue();
		if (changed) {
			this.onChange?.(this.currentValue, option);
		}
	}

	getValue(): string {
		return this.currentValue;
	}

	setValue(value: string, opts?: { silent?: boolean }): void {
		const changed = this.currentValue !== value;
		this.currentValue = value;
		this.isFiltering = false;
		this.syncInputFromValue();
		if (this.isOpen) {
			this.renderDropdown();
		}
		if (changed && !opts?.silent) {
			this.onChange?.(this.currentValue, this.findOptionByValue(this.currentValue));
		}
	}

	setOptions(options: readonly SearchableSelectOption[]): void {
		this.options = [...options];
		if (!this.isFiltering) {
			this.syncInputFromValue();
		}
		if (this.isOpen) {
			this.renderDropdown();
		}
	}

	setDisabled(disabled: boolean): void {
		this.isDisabled = disabled;
		this.inputEl.disabled = disabled;
		setClassState(this.rootEl, 'is-disabled', disabled);
		if (disabled && this.isOpen) {
			this.closeDropdown(true);
		} else {
			this.syncClearButton();
		}
	}

	focus(): void {
		this.inputEl.focus();
	}
}
