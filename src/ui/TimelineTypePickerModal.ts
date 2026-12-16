import { Modal, Setting, type App, type TFile } from 'obsidian';
import { t } from '../i18n';
import { ChapterSorter, type ChapterSorterContext } from '../services/ChapterSorter';
import { parseTimelineChapterList } from '../services/TimelineManager';
import { getTimelineTypeColor } from '../utils/timelineColors';
import { SearchableSelect, type SearchableSelectOption } from './components/SearchableSelect';

export interface TimelineTypePickerModalOptions {
	title: string;
	typeOptions: readonly string[];
	configuredTypes?: readonly string[];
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

export interface TimelineChapterOption {
	id: string;
	label: string;
	linkText: string;
}

export interface TimelineChapterPickerModalOptions {
	title: string;
	chapterOptions: readonly TimelineChapterOption[];
	selectedIds?: readonly string[];
	onConfirm: (selectedLinkTexts: string[]) => void | Promise<void>;
	onCancel?: () => void;
}

export interface TimelineEndNodeOption {
	ref: string;
	label: string;
}

export interface TimelineEventMetaModalOptions {
	title: string;
	typeOptions: readonly string[];
	configuredTypes?: readonly string[];
	loreOptions: readonly string[];
	currentType?: string;
	selectedLores?: readonly string[];
	endNodeOptions?: readonly TimelineEndNodeOption[];
	currentEndNode?: string;
	showDescriptionInput?: boolean;
	initialDescription?: string;
	descriptionPlaceholder?: string;
	onConfirm: (result: { description?: string; type: string | undefined; lores: string[]; endNode?: string }) => void | Promise<void>;
	onCancel?: () => void;
}

interface SearchableMultiSelectOption {
	id: string;
	label: string;
}

function renderSearchableMultiSelectSection(options: {
	parent: HTMLElement;
	labelText: string;
	searchPlaceholder: string;
	emptyOptionsText: string;
	noMatchText: string;
	items: readonly SearchableMultiSelectOption[];
	selectedSet: Set<string>;
	autoFocusSearch?: boolean;
	multiTokenSearch?: boolean;
	chipOrder?: 'selection' | 'options';
}): (() => void) | undefined {
	const section = options.parent.createDiv('wn-timeline-lore-picker-section');
	section.createEl('label', {
		cls: 'wn-timeline-form-label',
		text: options.labelText
	});

	const allItems = options.items;
	const itemById = new Map(allItems.map(item => [item.id, item]));
	const selectedRow = section.createDiv('wn-timeline-lore-picker-selected');
	const searchInput = section.createEl('input', {
		type: 'text',
		cls: 'wn-timeline-form-input wn-timeline-lore-picker-search',
		placeholder: options.searchPlaceholder
	});
	const listEl = section.createDiv('wn-timeline-lore-picker-list');

	const renderSelectedChips = () => {
		selectedRow.empty();
		if (options.selectedSet.size === 0) {
			selectedRow.addClass('is-empty');
			return;
		}
		selectedRow.removeClass('is-empty');
		const chipItems = options.chipOrder === 'options'
			? allItems.filter(item => options.selectedSet.has(item.id))
			: Array.from(options.selectedSet)
				.map(id => itemById.get(id))
				.filter((item): item is SearchableMultiSelectOption => Boolean(item));
		for (const item of chipItems) {
			const chip = selectedRow.createEl('button', {
				type: 'button',
				cls: 'wn-timeline-lore-picker-selected-chip'
			});
			chip.createSpan({ text: item.label });
			chip.createSpan({ cls: 'wn-timeline-lore-picker-chip-remove', text: '×' });
			chip.onclick = () => {
				options.selectedSet.delete(item.id);
				renderSelectedChips();
				renderList();
			};
		}
	};

	const renderList = () => {
		listEl.empty();
		const query = searchInput.value.trim().toLowerCase();
		let matched: readonly SearchableMultiSelectOption[];
		if (!query) {
			matched = allItems;
		} else if (options.multiTokenSearch) {
			const tokens = query.split(/\s+/).filter(Boolean);
			matched = tokens.length > 0
				? allItems.filter(item => {
					const lower = item.label.toLowerCase();
					return tokens.every(tok => lower.includes(tok));
				})
				: allItems;
		} else {
			matched = allItems.filter(item => item.label.toLowerCase().includes(query));
		}

		if (matched.length === 0) {
			listEl.createDiv({
				cls: 'wn-timeline-lore-picker-empty',
				text: allItems.length === 0 ? options.emptyOptionsText : options.noMatchText
			});
			return;
		}

		for (const item of matched) {
			const isSelected = options.selectedSet.has(item.id);
			const itemBtn = listEl.createEl('button', {
				type: 'button',
				cls: `wn-timeline-lore-picker-option${isSelected ? ' is-selected' : ''}`
			});
			itemBtn.createSpan({
				cls: 'wn-timeline-lore-picker-check',
				text: isSelected ? '✓' : ''
			});
			itemBtn.createSpan({ text: item.label });
			itemBtn.onclick = () => {
				if (options.selectedSet.has(item.id)) {
					options.selectedSet.delete(item.id);
				} else {
					options.selectedSet.add(item.id);
				}
				renderSelectedChips();
				renderList();
			};
		}
	};

	searchInput.addEventListener('input', renderList);
	renderSelectedChips();
	renderList();

	if (options.autoFocusSearch) {
		const win = searchInput.ownerDocument?.defaultView ?? window;
		const timerId = win.setTimeout(() => {
			if (searchInput.isConnected !== false) {
				searchInput.focus();
			}
		}, 30);
		return () => win.clearTimeout?.(timerId);
	}
	return undefined;
}

export function renderSearchableLoreSection(
	parent: HTMLElement,
	loreOptions: readonly string[],
	selectedSet: Set<string>,
	autoFocusSearch = false
): (() => void) | undefined {
	const allLores = [...new Set([
		...loreOptions.map(l => l.trim()).filter(Boolean),
		...Array.from(selectedSet)
	])];
	return renderSearchableMultiSelectSection({
		parent,
		labelText: t('modal.related-lore-optional'),
		searchPlaceholder: t('timeline.search-lore-placeholder'),
		emptyOptionsText: t('timeline.no-lore-options'),
		noMatchText: t('timeline.no-matching-lore'),
		items: allLores.map(lore => ({ id: lore, label: lore })),
		selectedSet,
		autoFocusSearch,
		chipOrder: 'selection'
	});
}

interface TypePickerSectionOptions {
	typeOptions: readonly string[];
	configuredTypes?: readonly string[];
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

	const colorOrderedTypes = options.configuredTypes ?? orderedTypes;
	for (const typeName of orderedTypes) {
		const chip = grid.createEl('button', {
			type: 'button',
			cls: `wn-timeline-type-picker-chip${options.initialType === typeName ? ' is-selected' : ''}`
		});
		const color = getTimelineTypeColor(typeName, colorOrderedTypes, orderedTypes);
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
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell', 'wn-timeline-type-picker-modal');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(this.options.title).setHeading();

		const body = contentEl.createDiv('wn-modal-scroll-body');

		const currentClean = this.options.currentType?.trim() || '';

		const commit = (nextType: string | undefined) => {
			if (this.submitted) return;
			this.submitted = true;
			this.close();
			void this.options.onSelect(nextType);
		};

		renderTypePickerSection(body, {
			typeOptions: this.options.typeOptions,
			configuredTypes: this.options.configuredTypes,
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
	private cleanupFocusTimer: (() => void) | undefined;

	constructor(
		app: App,
		private readonly options: TimelineLorePickerModalOptions
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell', 'wn-timeline-type-picker-modal', 'wn-timeline-lore-picker-modal');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(this.options.title).setHeading();

		const body = contentEl.createDiv('wn-modal-scroll-body');

		const selectedSet = new Set(
			(this.options.selectedLores || []).map(l => l.trim()).filter(Boolean)
		);

		this.cleanupFocusTimer = renderSearchableLoreSection(body, this.options.loreOptions, selectedSet, true);

		const footer = contentEl.createDiv('wn-base-button-container wn-timeline-form-btns wn-modal-pinned-footer');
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
		this.cleanupFocusTimer?.();
		this.cleanupFocusTimer = undefined;
		this.contentEl.empty();
		if (!this.submitted) {
			this.options.onCancel?.();
		}
	}
}

export function buildTimelineChapterPickerData(
	app: App,
	plugin: ChapterSorterContext,
	bookFolder: string,
	chapters: readonly TFile[],
	rawChapterString?: string,
	timelineFilePath?: string
): { chapterOptions: TimelineChapterOption[]; selectedIds: string[] } {
	const eligibleChapters = [...chapters];
	const referenceIndex = ChapterSorter.createReferenceIndex(app, plugin, bookFolder, {
		eligibleChapters,
		sourcePath: timelineFilePath
	});

	const chapterOptions: TimelineChapterOption[] = [];
	const seenOptionIds = new Set<string>();
	for (const file of chapters) {
		if (seenOptionIds.has(file.path)) continue;
		seenOptionIds.add(file.path);
		const linkText = ChapterSorter.generateChapterLinktext(app, plugin, file, bookFolder, {
			sourcePath: timelineFilePath,
			eligibleChapters
		});
		const label = file.basename !== file.basename.trim()
			? file.basename
			: linkText;
		chapterOptions.push({
			id: file.path,
			label,
			linkText
		});
	}

	const selectedIds: string[] = [];
	const seenSelectedIds = new Set<string>();
	const existingLinks = parseTimelineChapterList(rawChapterString);
	for (const rawLink of existingLinks) {
		const resolved = referenceIndex.resolve(rawLink);
		if (resolved) {
			if (!seenOptionIds.has(resolved.path)) {
				seenOptionIds.add(resolved.path);
				const linkText = ChapterSorter.generateChapterLinktext(app, plugin, resolved, bookFolder, {
					sourcePath: timelineFilePath,
					eligibleChapters
				});
				const label = resolved.basename !== resolved.basename.trim()
					? resolved.basename
					: linkText;
				chapterOptions.push({
					id: resolved.path,
					label,
					linkText
				});
			}
			if (!seenSelectedIds.has(resolved.path)) {
				seenSelectedIds.add(resolved.path);
				selectedIds.push(resolved.path);
			}
		} else {
			const fallbackId = `raw:${rawLink}`;
			if (!seenOptionIds.has(fallbackId)) {
				seenOptionIds.add(fallbackId);
				chapterOptions.push({
					id: fallbackId,
					label: ChapterSorter.extractWikilinkDisplay(rawLink) || rawLink,
					linkText: rawLink
				});
			}
			if (!seenSelectedIds.has(fallbackId)) {
				seenSelectedIds.add(fallbackId);
				selectedIds.push(fallbackId);
			}
		}
	}

	return { chapterOptions, selectedIds };
}

/**
 * 带搜索框的章节多选弹窗（用于从时间线事件卡片直接勾选/取消关联多个章节）。
 */
export class TimelineChapterPickerModal extends Modal {
	private submitted = false;
	private cleanupFocusTimer: (() => void) | undefined;

	constructor(
		app: App,
		private readonly options: TimelineChapterPickerModalOptions
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell', 'wn-timeline-type-picker-modal', 'wn-timeline-lore-picker-modal');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(this.options.title).setHeading();

		const body = contentEl.createDiv('wn-modal-scroll-body');
		const allOptions = [...this.options.chapterOptions];
		const optionById = new Map(allOptions.map(opt => [opt.id, opt]));
		const selectedSet = new Set(
			(this.options.selectedIds || []).filter(id => optionById.has(id))
		);

		this.cleanupFocusTimer = renderSearchableMultiSelectSection({
			parent: body,
			labelText: t('modal.related-chapters-optional'),
			searchPlaceholder: t('timeline.search-chapter-placeholder'),
			emptyOptionsText: t('timeline.no-chapter-options'),
			noMatchText: t('timeline.no-matching-chapter'),
			items: allOptions,
			selectedSet,
			autoFocusSearch: true,
			multiTokenSearch: true,
			chipOrder: 'options'
		});

		const footer = contentEl.createDiv('wn-base-button-container wn-timeline-form-btns wn-modal-pinned-footer');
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
			const selectedLinkTexts = allOptions
				.filter(opt => selectedSet.has(opt.id))
				.map(opt => opt.linkText);
			this.close();
			void this.options.onConfirm(selectedLinkTexts);
		};
	}

	onClose(): void {
		this.cleanupFocusTimer?.();
		this.cleanupFocusTimer = undefined;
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
	private focusTimer: { win: Window; id: number } | null = null;

	constructor(
		app: App,
		private readonly options: TimelineEventMetaModalOptions
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell', 'wn-timeline-type-picker-modal', 'wn-timeline-event-meta-modal');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(this.options.title).setHeading();

		const body = contentEl.createDiv('wn-modal-scroll-body');

		let selectedType = this.options.currentType?.trim() || '';
		let selectedEndNode = this.options.currentEndNode?.trim() || '';
		const selectedLores = new Set(
			(this.options.selectedLores || []).map(l => l.trim()).filter(Boolean)
		);

		let descInput: HTMLInputElement | null = null;
		let customInput!: HTMLInputElement;
		const commit = () => {
			if (this.submitted) return;
			this.submitted = true;
			const finalType = (customInput.value.trim() || selectedType).trim() || undefined;
			const finalDescription = descInput ? descInput.value.trim() : undefined;
			this.close();
			void this.options.onConfirm({
				description: finalDescription,
				type: finalType,
				lores: Array.from(selectedLores),
				endNode: selectedEndNode || undefined
			});
		};

		// 0. 可选事件内容输入框（节点下直接新增事件卡片时显示，可留空创建空白卡）
		if (this.options.showDescriptionInput) {
			body.createEl('label', {
				cls: 'wn-timeline-form-label',
				text: t('modal.event-description')
			});
			descInput = body.createEl('input', {
				type: 'text',
				cls: 'wn-timeline-form-input wn-timeline-event-meta-desc-input',
				placeholder: this.options.descriptionPlaceholder || t('timeline.pending-quick-add-placeholder')
			});
			if (this.options.initialDescription) {
				descInput.value = this.options.initialDescription;
			}
			descInput.addEventListener('keydown', (e: KeyboardEvent) => {
				if (e.key === 'Enter' && !e.isComposing) {
					e.preventDefault();
					commit();
				}
			});
			const win = descInput.ownerDocument?.defaultView ?? window;
			const targetInput = descInput;
			this.focusTimer = {
				win,
				id: win.setTimeout(() => {
					this.focusTimer = null;
					if (targetInput.isConnected !== false) {
						targetInput.focus();
					}
				}, 30)
			};
		}

		// 1. 类型选择区
		body.createEl('label', {
			cls: 'wn-timeline-form-label',
			text: t('modal.type-optional')
		});
		const typePicker = renderTypePickerSection(body, {
			typeOptions: this.options.typeOptions,
			configuredTypes: this.options.configuredTypes,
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
			body.createEl('label', {
				cls: 'wn-timeline-form-label',
				text: t('timeline.end-node-optional')
			});
			const endOpts: SearchableSelectOption[] = [];
			const hasCurrent = selectedEndNode && endNodeOptions.some(opt => opt.ref === selectedEndNode);
			if (selectedEndNode && !hasCurrent) {
				endOpts.push({
					value: selectedEndNode,
					label: `${selectedEndNode} (${t('timeline.missing-end-node')})`
				});
			}
			for (const opt of endNodeOptions) {
				endOpts.push({ value: opt.ref, label: opt.label });
			}
			new SearchableSelect({
				container: body,
				cls: 'wn-timeline-end-node-select',
				inputCls: 'wn-timeline-form-input',
				ariaLabel: t('timeline.end-node-optional'),
				placeholder: t('modal.search-end-node'),
				emptyOptionLabel: t('timeline.no-end-node'),
				options: endOpts,
				value: selectedEndNode,
				onChange: (value) => {
					selectedEndNode = value.trim();
				}
			});
		}

		// 3. 可搜索设定多选区
		renderSearchableLoreSection(body, this.options.loreOptions, selectedLores, false);

		// 3. 底部确认/取消按钮
		const footer = contentEl.createDiv('wn-base-button-container wn-timeline-form-btns wn-modal-pinned-footer');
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
		if (this.focusTimer) {
			this.focusTimer.win.clearTimeout?.(this.focusTimer.id);
			this.focusTimer = null;
		}
		this.contentEl.empty();
		if (!this.submitted) {
			this.options.onCancel?.();
		}
	}
}
