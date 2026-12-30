import { setIcon } from 'obsidian';
import { t } from '../../i18n';
import { mountAnchoredDropdownPopover, positionAnchoredPopover } from './MultiSelectDropdown';

export interface SingleSelectDropdownOption {
	value: string;
	label: string;
	disabled?: boolean;
}

export interface SingleSelectDropdownConfig {
	container: HTMLElement;
	options: readonly SingleSelectDropdownOption[];
	value: string;
	placeholder?: string;
	cls?: string;
	id?: string;
	ariaLabel?: string;
	searchThreshold?: number;
	searchPlaceholder?: string;
	noMatchText?: string;
	emptyText?: string;
	onChange: (value: string) => void;
}

/**
 * Reusable anchored single-select dropdown button + floating option popover.
 * Avoids native `<select>` controls so Obsidian mobile does not open a
 * full-screen or bottom-sheet OS picker modal.
 */
export class SingleSelectDropdown {
	private static readonly openInstances = new Set<SingleSelectDropdown>();

	public static closeAll(): void {
		for (const instance of Array.from(SingleSelectDropdown.openInstances)) {
			instance.close();
		}
	}

	public static closeInside(container: HTMLElement): void {
		for (const instance of Array.from(SingleSelectDropdown.openInstances)) {
			if (container.contains(instance.buttonEl)) {
				instance.close();
			}
		}
	}

	public readonly buttonEl: HTMLButtonElement;
	private readonly labelEl: HTMLElement;
	private options: SingleSelectDropdownOption[];
	private currentValue: string;
	private readonly placeholder: string;
	private readonly searchThreshold: number;
	private readonly searchPlaceholder: string;
	private readonly noMatchText: string;
	private readonly emptyText: string;
	private readonly onChange: (value: string) => void;

	private popoverEl: HTMLElement | null = null;
	private listEl: HTMLElement | null = null;
	private searchQuery = '';
	private cleanupPopover: (() => void) | null = null;
	private isClosing = false;

	constructor(config: SingleSelectDropdownConfig) {
		this.options = [...config.options];
		this.currentValue = config.value;
		this.placeholder = config.placeholder ?? '';
		this.searchThreshold = config.searchThreshold ?? 8;
		this.searchPlaceholder = config.searchPlaceholder ?? t('common.searchable-select-placeholder');
		this.noMatchText = config.noMatchText ?? t('common.searchable-select-no-match');
		this.emptyText = config.emptyText ?? t('common.no-matching-entries');
		this.onChange = config.onChange;

		const triggerCls = config.cls
			? `wn-single-select-trigger ${config.cls}`
			: 'wn-single-select-trigger';
		const attrs: Record<string, string> = {
			type: 'button',
			'aria-haspopup': 'listbox',
			'aria-expanded': 'false'
		};
		if (config.id) attrs.id = config.id;
		if (config.ariaLabel) attrs['aria-label'] = config.ariaLabel;

		this.buttonEl = config.container.createEl('button', {
			cls: triggerCls,
			attr: attrs
		});
		this.labelEl = this.buttonEl.createSpan({ cls: 'wn-single-select-label' });
		const iconEl = this.buttonEl.createSpan({
			cls: 'wn-single-select-icon',
			attr: { 'aria-hidden': 'true' }
		});
		setIcon(iconEl, 'chevron-down');

		this.syncTriggerLabel();
		this.buttonEl.addEventListener('click', (event: MouseEvent) => {
			event.stopPropagation();
			if (this.buttonEl.disabled) return;
			if (this.isDropdownOpen()) {
				this.close();
			} else {
				this.open();
			}
		});
	}

	public getValue(): string {
		return this.currentValue;
	}

	public setValue(value: string): void {
		this.currentValue = value;
		this.syncTriggerLabel();
		if (this.isDropdownOpen()) {
			this.renderList();
		}
	}

	public setOptions(options: readonly SingleSelectDropdownOption[], nextValue?: string): void {
		this.options = [...options];
		if (nextValue !== undefined) {
			this.currentValue = nextValue;
		}
		this.syncTriggerLabel();
		if (this.isDropdownOpen()) {
			this.close();
		}
	}

	public setDisabled(disabled: boolean): void {
		this.buttonEl.disabled = disabled;
		if (disabled) {
			this.close();
		}
	}

	public isDropdownOpen(): boolean {
		if (!this.popoverEl) return false;
		if (this.popoverEl.isConnected !== undefined) {
			return this.popoverEl.isConnected;
		}
		return Boolean(this.popoverEl.parentElement);
	}

	public open(): void {
		if (this.buttonEl.disabled) return;
		this.close();

		this.searchQuery = '';
		const mounted = mountAnchoredDropdownPopover({
			initialAnchorEl: this.buttonEl,
			getAnchorEl: () => this.buttonEl,
			optionCount: this.options.length,
			searchThreshold: this.searchThreshold,
			searchPlaceholder: this.searchPlaceholder,
			onSearch: (query) => {
				this.searchQuery = query;
				this.renderList();
				if (this.popoverEl) {
					positionAnchoredPopover(this.buttonEl, this.popoverEl);
				}
			},
			onCloseRequest: () => this.close()
		});
		if (!mounted) return;

		this.popoverEl = mounted.popoverEl;
		this.listEl = mounted.listEl;
		this.cleanupPopover = mounted.destroy;
		SingleSelectDropdown.openInstances.add(this);

		this.renderList();
		mounted.reposition();
	}

	public close(): void {
		if (this.isClosing) return;
		this.isClosing = true;
		SingleSelectDropdown.openInstances.delete(this);
		try {
			this.cleanupPopover?.();
			this.cleanupPopover = null;
			this.popoverEl = null;
			this.listEl = null;
			this.searchQuery = '';
		} finally {
			this.isClosing = false;
		}
	}

	private syncTriggerLabel(): void {
		const matched = this.options.find(opt => opt.value === this.currentValue);
		const fallback = this.placeholder || this.options[0]?.label || '';
		this.labelEl.textContent = matched ? matched.label : fallback;
	}

	private renderList(): void {
		const listEl = this.listEl;
		if (!listEl) return;

		listEl.empty();

		const query = this.searchQuery;
		const filtered = query
			? this.options.filter(opt => opt.label.toLowerCase().includes(query) || opt.value.toLowerCase().includes(query))
			: this.options;

		if (filtered.length === 0) {
			listEl.createDiv({
				cls: 'wn-multiselect-popover-empty',
				text: this.options.length === 0 ? this.emptyText : this.noMatchText
			});
			return;
		}

		for (const opt of filtered) {
			const isSelected = opt.value === this.currentValue;
			const itemBtn = listEl.createEl('button', {
				cls: isSelected
					? 'wn-multiselect-popover-item is-selected'
					: 'wn-multiselect-popover-item',
				attr: {
					type: 'button',
					role: 'option',
					'aria-selected': isSelected ? 'true' : 'false',
					'data-option-value': opt.value
				}
			});
			if (opt.disabled) {
				itemBtn.disabled = true;
			}
			itemBtn.createSpan({
				cls: 'wn-multiselect-popover-check',
				text: isSelected ? '✓' : ''
			});
			itemBtn.createSpan({
				cls: 'wn-multiselect-popover-text',
				text: opt.label
			});
			itemBtn.addEventListener('click', () => {
				if (opt.disabled) return;
				const changed = this.currentValue !== opt.value;
				this.currentValue = opt.value;
				this.syncTriggerLabel();
				this.close();
				if (changed) {
					this.onChange(opt.value);
				}
			});
		}
	}
}
