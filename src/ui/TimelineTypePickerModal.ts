import { Modal, Setting, type App } from 'obsidian';
import { t } from '../i18n';
import { getTimelineTypeColor } from '../utils/timelineColors';

export interface TimelineTypePickerModalOptions {
	title: string;
	typeOptions: readonly string[];
	currentType?: string;
	onSelect: (selectedType: string | undefined) => void | Promise<void>;
	onCancel?: () => void;
}

export interface TimelineLorePickerModalOptions {
	title: string;
	loreOptions: readonly string[];
	selectedLores?: readonly string[];
	onConfirm: (selectedLores: string[]) => void | Promise<void>;
	onCancel?: () => void;
}

export interface TimelineEndNodeOption {
	ref: string;
	label: string;
}

export interface TimelineEventMetaModalOptions {
	title: string;
	typeOptions: readonly string[];
	loreOptions: readonly string[];
	currentType?: string;
	selectedLores?: readonly string[];
	endNodeOptions?: readonly TimelineEndNodeOption[];
	currentEndNode?: string;
	onConfirm: (result: { type: string | undefined; lores: string[]; endNode?: string }) => void | Promise<void>;
	onCancel?: () => void;
}

export function renderSearchableLoreSection(
	parent: HTMLElement,
	loreOptions: readonly string[],
	selectedSet: Set<string>,
	autoFocusSearch = false
): void {
	const section = parent.createDiv('wn-timeline-lore-picker-section');
	section.createEl('label', {
		cls: 'wn-timeline-form-label',
		text: t('modal.related-lore-optional')
	});

	const allLores = [...new Set([
		...loreOptions.map(l => l.trim()).filter(Boolean),
		...Array.from(selectedSet)
	])];

	const selectedRow = section.createDiv('wn-timeline-lore-picker-selected');
	const searchInput = section.createEl('input', {
		type: 'text',
		cls: 'wn-timeline-form-input wn-timeline-lore-picker-search',
		placeholder: t('timeline.search-lore-placeholder')
	});
	const listEl = section.createDiv('wn-timeline-lore-picker-list');

	const renderSelectedChips = () => {
		selectedRow.empty();
		if (selectedSet.size === 0) {
			selectedRow.addClass('is-empty');
			return;
		}
		selectedRow.removeClass('is-empty');
		for (const lore of selectedSet) {
			const chip = selectedRow.createEl('button', {
				type: 'button',
				cls: 'wn-timeline-lore-picker-selected-chip'
			});
			chip.createSpan({ text: lore });
			chip.createSpan({ cls: 'wn-timeline-lore-picker-chip-remove', text: '×' });
			chip.onclick = () => {
				selectedSet.delete(lore);
				renderSelectedChips();
				renderLoreList();
			};
		}
	};

	const renderLoreList = () => {
		listEl.empty();
		const keyword = searchInput.value.trim().toLowerCase();
		const matched = keyword
			? allLores.filter(lore => lore.toLowerCase().includes(keyword))
			: allLores;

		if (matched.length === 0) {
			listEl.createDiv({
				cls: 'wn-timeline-lore-picker-empty',
				text: allLores.length === 0 ? t('timeline.no-lore-options') : t('timeline.no-matching-lore')
			});
			return;
		}

		for (const lore of matched) {
			const isSelected = selectedSet.has(lore);
			const itemBtn = listEl.createEl('button', {
				type: 'button',
				cls: `wn-timeline-lore-picker-option${isSelected ? ' is-selected' : ''}`
			});
			itemBtn.createSpan({
				cls: 'wn-timeline-lore-picker-check',
				text: isSelected ? '✓' : ''
			});
			itemBtn.createSpan({ text: lore });
			itemBtn.onclick = () => {
				if (selectedSet.has(lore)) {
					selectedSet.delete(lore);
				} else {
					selectedSet.add(lore);
				}
				renderSelectedChips();
				renderLoreList();
			};
		}
	};

	searchInput.addEventListener('input', renderLoreList);
	renderSelectedChips();
	renderLoreList();

	if (autoFocusSearch) {
		const win = searchInput.ownerDocument?.defaultView ?? window;
		win.setTimeout(() => {
			if (searchInput.isConnected !== false) {
				searchInput.focus();
			}
		}, 30);
	}
}

interface TypePickerSectionOptions {
	typeOptions: readonly string[];
	initialType: string;
	inlineConfirm?: boolean;
	onChipSelect: (value: string) => void;
	onCustomSubmit?: (value: string) => void;
	onCustomInput?: (value: string) => void;
}

interface TypePickerSectionResult {
	customInput: HTMLInputElement;
	syncSelection: (selectedType: string) => void;
}

export function renderTypePickerSection(
	parent: HTMLElement,
	options: TypePickerSectionOptions
): TypePickerSectionResult {
	const orderedTypes = [...new Set(options.typeOptions.map(x => x.trim()).filter(Boolean))];
	if (options.initialType && !orderedTypes.includes(options.initialType)) {
		orderedTypes.push(options.initialType);
	}

	const grid = parent.createDiv('wn-timeline-type-picker-grid');
	const chipButtons: Array<{ value: string; el: HTMLButtonElement }> = [];

	const syncSelection = (selectedType: string) => {
		for (const item of chipButtons) {
			if (item.value === selectedType) {
				item.el.addClass('is-selected');
			} else {
				item.el.removeClass('is-selected');
			}
		}
	};

	const noneBtn = grid.createEl('button', {
		type: 'button',
		cls: `wn-timeline-type-picker-chip is-untyped${options.initialType === '' ? ' is-selected' : ''}`,
		text: t('modal.no-type')
	});
	chipButtons.push({ value: '', el: noneBtn });
	noneBtn.onclick = () => options.onChipSelect('');

	for (const typeName of orderedTypes) {
		const chip = grid.createEl('button', {
			type: 'button',
			cls: `wn-timeline-type-picker-chip${options.initialType === typeName ? ' is-selected' : ''}`
		});
		const color = getTimelineTypeColor(typeName, orderedTypes);
		if (color) {
			chip.setCssProps({ '--wn-timeline-type-color': color });
		}
		chip.createSpan({ cls: 'wn-timeline-type-picker-dot' });
		chip.createSpan({ text: typeName });
		chipButtons.push({ value: typeName, el: chip });
		chip.onclick = () => options.onChipSelect(typeName);
	}

	const customSection = parent.createDiv('wn-timeline-type-picker-custom');
	customSection.createEl('label', {
		cls: 'wn-timeline-form-label',
		text: t('timeline.type-picker-custom-label')
	});
	const inputHost = options.inlineConfirm
		? customSection.createDiv('wn-timeline-type-picker-custom-row')
		: customSection;
	const customInput = inputHost.createEl('input', {
		type: 'text',
		cls: 'wn-timeline-form-input wn-timeline-type-picker-input',
		placeholder: t('modal.custom-type-placeholder')
	});

	if (options.inlineConfirm) {
		const confirmBtn = inputHost.createEl('button', {
			type: 'button',
			cls: 'mod-cta wn-timeline-type-picker-confirm-btn',
			text: t('common.confirm')
		});
		const submitCustom = () => {
			const value = customInput.value.trim();
			if (!value) {
				customInput.focus();
				return;
			}
			options.onCustomSubmit?.(value);
		};
		confirmBtn.onclick = submitCustom;
		customInput.addEventListener('keydown', (e: KeyboardEvent) => {
			if (e.key === 'Enter' && !e.isComposing) {
				e.preventDefault();
				submitCustom();
			}
		});
	} else {
		customInput.addEventListener('input', () => {
			options.onCustomInput?.(customInput.value.trim());
		});
		if (options.onCustomSubmit) {
			customInput.addEventListener('keydown', (e: KeyboardEvent) => {
				if (e.key === 'Enter' && !e.isComposing) {
					e.preventDefault();
					options.onCustomSubmit?.(customInput.value.trim());
				}
			});
		}
	}

	return { customInput, syncSelection };
}

/**
 * 轻量级事件类型选择/新增弹窗（单次点击即保存，用于点击卡片类型徽章快速切换）。
 */
export class TimelineTypePickerModal extends Modal {
	private submitted = false;

	constructor(
		app: App,
		private readonly options: TimelineTypePickerModalOptions
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-timeline-type-picker-modal');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(this.options.title).setHeading();

		const currentClean = this.options.currentType?.trim() || '';

		const commit = (nextType: string | undefined) => {
			if (this.submitted) return;
			this.submitted = true;
			this.close();
			void this.options.onSelect(nextType);
		};

		renderTypePickerSection(contentEl, {
			typeOptions: this.options.typeOptions,
			initialType: currentClean,
			inlineConfirm: true,
			onChipSelect: (value) => commit(value || undefined),
			onCustomSubmit: (value) => commit(value)
		});
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.submitted) {
			this.options.onCancel?.();
		}
	}
}

/**
 * 带搜索框的设定多选弹窗（用于点击瀑布流/待排卡片的设定区域快速增删关联设定）。
 */
export class TimelineLorePickerModal extends Modal {
	private submitted = false;

	constructor(
		app: App,
		private readonly options: TimelineLorePickerModalOptions
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-timeline-type-picker-modal', 'wn-timeline-lore-picker-modal');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(this.options.title).setHeading();

		const selectedSet = new Set(
			(this.options.selectedLores || []).map(l => l.trim()).filter(Boolean)
		);

		renderSearchableLoreSection(contentEl, this.options.loreOptions, selectedSet, true);

		const footer = contentEl.createDiv('wn-base-button-container wn-timeline-form-btns');
		const cancelBtn = footer.createEl('button', {
			type: 'button',
			cls: 'wn-timeline-action-btn',
			text: t('common.cancel')
		});
		cancelBtn.onclick = () => this.close();

		const confirmBtn = footer.createEl('button', {
			type: 'button',
			cls: 'mod-cta wn-timeline-action-btn wn-timeline-lore-picker-confirm-btn',
			text: t('common.confirm')
		});
		confirmBtn.onclick = () => {
			if (this.submitted) return;
			this.submitted = true;
			this.close();
			void this.options.onConfirm(Array.from(selectedSet));
		};
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.submitted) {
			this.options.onCancel?.();
		}
	}
}

/**
 * 合并类型选择/新增 + 可搜索设定多选的事件元信息弹窗（用于新增待排事件）。
 */
export class TimelineEventMetaModal extends Modal {
	private submitted = false;

	constructor(
		app: App,
		private readonly options: TimelineEventMetaModalOptions
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-timeline-type-picker-modal', 'wn-timeline-event-meta-modal');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(this.options.title).setHeading();

		let selectedType = this.options.currentType?.trim() || '';
		let selectedEndNode = this.options.currentEndNode?.trim() || '';
		const selectedLores = new Set(
			(this.options.selectedLores || []).map(l => l.trim()).filter(Boolean)
		);

		let customInput!: HTMLInputElement;
		const commit = () => {
			if (this.submitted) return;
			this.submitted = true;
			const finalType = (customInput.value.trim() || selectedType).trim() || undefined;
			this.close();
			void this.options.onConfirm({
				type: finalType,
				lores: Array.from(selectedLores),
				endNode: selectedEndNode || undefined
			});
		};

		// 1. 类型选择区
		contentEl.createEl('label', {
			cls: 'wn-timeline-form-label',
			text: t('modal.type-optional')
		});
		const typePicker = renderTypePickerSection(contentEl, {
			typeOptions: this.options.typeOptions,
			initialType: selectedType,
			onChipSelect: (value) => {
				selectedType = value;
				customInput.value = '';
				typePicker.syncSelection(selectedType);
			},
			onCustomInput: (value) => {
				if (value) {
					selectedType = value;
					typePicker.syncSelection(selectedType);
				}
			},
			onCustomSubmit: () => commit()
		});
		customInput = typePicker.customInput;

		// 2. 可选持续至结束节点
		const endNodeOptions = this.options.endNodeOptions || [];
		if (endNodeOptions.length > 0 || selectedEndNode) {
			contentEl.createEl('label', {
				cls: 'wn-timeline-form-label',
				text: t('timeline.end-node-optional')
			});
			const endNodeSelect = contentEl.createEl('select', {
				cls: 'wn-timeline-form-input wn-timeline-end-node-select'
			});
			endNodeSelect.createEl('option', { value: '', text: t('timeline.no-end-node') });
			const hasCurrent = selectedEndNode && endNodeOptions.some(opt => opt.ref === selectedEndNode);
			if (selectedEndNode && !hasCurrent) {
				endNodeSelect.createEl('option', {
					value: selectedEndNode,
					text: `${selectedEndNode} (${t('timeline.missing-end-node')})`
				});
			}
			for (const opt of endNodeOptions) {
				endNodeSelect.createEl('option', { value: opt.ref, text: opt.label });
			}
			endNodeSelect.value = selectedEndNode;
			endNodeSelect.addEventListener('change', () => {
				selectedEndNode = endNodeSelect.value.trim();
			});
		}

		// 3. 可搜索设定多选区
		renderSearchableLoreSection(contentEl, this.options.loreOptions, selectedLores, false);

		// 3. 底部确认/取消按钮
		const footer = contentEl.createDiv('wn-base-button-container wn-timeline-form-btns');
		const cancelBtn = footer.createEl('button', {
			type: 'button',
			cls: 'wn-timeline-action-btn',
			text: t('common.cancel')
		});
		cancelBtn.onclick = () => this.close();

		const confirmBtn = footer.createEl('button', {
			type: 'button',
			cls: 'mod-cta wn-timeline-action-btn wn-timeline-type-picker-confirm-btn',
			text: t('common.confirm')
		});
		confirmBtn.onclick = commit;
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.submitted) {
			this.options.onCancel?.();
		}
	}
}
