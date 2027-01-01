import { showWarningNotice } from '../../services/PluginNoticeService';
import type { App } from 'obsidian';
import { FuzzySuggestModal, Setting } from 'obsidian';
import {
	createTimelineEntityId,
	getTimelineEntryItems,
	getTimelineEntryLores,
	getTimelineEntryTypes,
	getTimelineItemLores,
	getTimelineItemType,
	timelineNodeKey,
	parseTimelineChapterList,
	serializeTimelineChapterList,
	aggregateTimelineChapterLists,
	type TimelineEntry,
	type TimelineItem
} from '../../services/TimelineManager';
import type { AccurateCountSettings } from '../../types/settings';
import type { ChapterSorterContext, ChapterSorterSettings } from '../../services/ChapterSorter';
import { ChapterSorter } from '../../services/ChapterSorter';
import { getFileVolumePath } from '../../utils/chapterDisplayOrder';
import { t } from '../../i18n';
import { getLocalizedDefaults } from '../../i18n/data-keys';
import type { CharacterManager } from '../../services/CharacterManager';
import { SearchableSelect, type SearchableSelectOption } from './SearchableSelect';

export type TimelineFormSettings = ChapterSorterSettings & Pick<AccurateCountSettings, 'timeline'>;

export interface TimelineFormContext extends ChapterSorterContext {
	settings: TimelineFormSettings;
	characterManager?: Pick<CharacterManager, 'getCharactersForBook' | 'getCharacterFile' | 'getLoreEntriesInFileOrder'>;
	timelineManager?: { getTimelineFile?: (folderPath?: string) => { path: string } | null };
}

export interface TimelineFormOptions {
	container: HTMLElement;
	app: App;
	context: TimelineFormContext;
	folderPath: string;
	initialEntry?: Partial<TimelineEntry>;
	typeOptions: string[];
	existingNodes?: Array<string | TimelineNodeOption>;
	endNodeOptions?: Array<{ ref: string; label: string }>;
	onCancel: () => void;
	onSubmit: (entry: TimelineEntry) => void | Promise<void>;
	submitText?: string;
	title?: string;
	layout?: 'inline' | 'modal';
}

export interface TimelineNodeOption {
	time: string;
	nodeId?: string;
	timePending?: boolean;
	type?: string;
	lores?: string[];
}

export interface TimelineChapterPickerOption {
	value: string;
	label: string;
	path?: string;
}

export class TimelineChapterSuggestModal extends FuzzySuggestModal<TimelineChapterPickerOption> {
	constructor(
		app: App,
		private readonly options: TimelineChapterPickerOption[],
		private readonly onChoose: (option: TimelineChapterPickerOption) => void
	) {
		super(app);
		this.setPlaceholder(t('modal.select-chapter'));
	}

	getItems(): TimelineChapterPickerOption[] {
		return this.options;
	}

	getItemText(item: TimelineChapterPickerOption): string {
		return item.label;
	}

	onChooseItem(item: TimelineChapterPickerOption): void {
		this.onChoose(item);
	}
}

export class TimelineFormComponent {
	constructor(private options: TimelineFormOptions) {}

	render(): HTMLElement {
		const { container, app, context, folderPath, initialEntry, typeOptions, existingNodes, endNodeOptions, onCancel, onSubmit, submitText, title, layout = 'inline' } = this.options;
		const isModalLayout = layout === 'modal';

		if (isModalLayout && title) {
			new Setting(container).setName(title).setHeading();
		}

		const form = container.createDiv({
			cls: isModalLayout
				? 'wn-modal-scroll-body wn-timeline-modal-body wn-timeline-add-form'
				: 'wn-timeline-edit-form wn-timeline-add-form'
		});

		if (!isModalLayout && title) {
			new Setting(form).setName(title).setHeading();
		}

		// 已有节点（可选选择器）
		let nodeSelect: SearchableSelect | null = null;
		let applySelectedNode: ((node: TimelineNodeOption | undefined, updateTime: boolean) => void) | undefined;
		const uniqueNodes: TimelineNodeOption[] = [];
		const endNodePickerOptions: Array<{ ref: string; label: string }> = [];
		const seenEndRefs = new Set<string>();
		if (endNodeOptions && endNodeOptions.length > 0) {
			for (const opt of endNodeOptions) {
				const ref = opt.ref.trim();
				if (ref && !seenEndRefs.has(ref)) {
					seenEndRefs.add(ref);
					endNodePickerOptions.push({ ref, label: opt.label });
				}
			}
		}
		if (existingNodes && existingNodes.length > 0) {
			const seenNodes = new Set<string>();
			existingNodes.forEach((node, rawIndex) => {
				const option: TimelineNodeOption = typeof node === 'string'
					? { time: node.trim() }
					: {
						time: node.time?.trim() || '',
						nodeId: node.nodeId?.trim() || undefined,
						timePending: node.timePending ? true : undefined,
						type: node.type?.trim() || undefined,
						lores: node.lores
					};
				const key = timelineNodeKey(option);
				if (option.time && !option.timePending && !seenNodes.has(key)) {
					seenNodes.add(key);
					uniqueNodes.push(option);
				}
				const ref = option.nodeId || (!option.timePending ? option.time : '');
				if (ref && !seenEndRefs.has(ref)) {
					seenEndRefs.add(ref);
					const label = option.timePending
						? `${t('timeline.time-pending')} (#${rawIndex + 1})`
						: option.time;
					endNodePickerOptions.push({ ref, label });
				}
			});
			if (uniqueNodes.length > 0) {
				form.createEl('label', { text: t('modal.existing-node-optional'), cls: 'wn-timeline-form-label' });
				nodeSelect = new SearchableSelect({
					container: form,
					cls: 'wn-timeline-node-select',
					inputCls: 'wn-timeline-form-input',
					ariaLabel: t('modal.existing-node-optional'),
					placeholder: t('modal.search-existing-node'),
					emptyOptionLabel: t('modal.select-existing-node'),
					options: uniqueNodes.map((node, index) => ({
						value: String(index + 1),
						label: node.time
					})),
					onChange: (value) => {
						const selected = value ? uniqueNodes[Number(value) - 1] : undefined;
						applySelectedNode?.(selected, true);
					}
				});
			}
		}

		// 时间点
		form.createEl('label', { text: t('modal.time-point'), cls: 'wn-timeline-form-label' });
		const timeInput = form.createEl('input', { type: 'text', cls: 'wn-timeline-form-input' });
		timeInput.placeholder = t('modal.time-point-desc');
		if (initialEntry?.time && !initialEntry?.timePending) timeInput.value = initialEntry.time;

		const timePendingRow = form.createDiv({ cls: 'wn-timeline-time-pending-row' });
		const timePendingLabel = timePendingRow.createEl('label', { cls: 'wn-timeline-time-pending-label' });
		const timePendingCheckbox = timePendingLabel.createEl('input', {
			type: 'checkbox',
			cls: 'wn-timeline-time-pending-checkbox'
		});
		timePendingCheckbox.checked = Boolean(initialEntry?.timePending);
		timePendingLabel.createSpan({ text: t('timeline.time-pending') });

		const syncTimePendingInput = (focusOnEnable = false) => {
			const isPending = Boolean(timePendingCheckbox.checked);
			timeInput.disabled = isPending;
			if (isPending) {
				timeInput.addClass('is-disabled');
			} else {
				timeInput.removeClass('is-disabled');
			}
			if (isPending && nodeSelect) {
				nodeSelect.setValue('', { silent: true });
			} else if (!isPending && focusOnEnable) {
				timeInput.focus();
			}
		};
		syncTimePendingInput(false);
		timePendingCheckbox.addEventListener('change', () => syncTimePendingInput(true));

		if (nodeSelect) {
			timeInput.addEventListener('input', () => {
				const val = timeInput.value.trim();
				const matches = uniqueNodes.filter(node => node.time === val);
				if (matches.length === 1) {
					nodeSelect.setValue(String(uniqueNodes.indexOf(matches[0]) + 1), { silent: true });
					applySelectedNode?.(matches[0], false);
				} else {
					nodeSelect.setValue('', { silent: true });
				}
			});
		}

		// 事件列表容器先准备数据
		const timelineSourcePath = context.timelineManager?.getTimelineFile?.(folderPath)?.path;
		const targetFiles = ChapterSorter.getAllChapters(app, context, folderPath);
		const chapterReferenceIndex = ChapterSorter.createReferenceIndex(app, context, folderPath, {
			eligibleChapters: targetFiles,
			sourcePath: timelineSourcePath
		});
		const chapterOptions = targetFiles.map(file => {
			const value = ChapterSorter.generateChapterLinktext(app, context, file, folderPath, {
				sourcePath: timelineSourcePath,
				eligibleChapters: targetFiles,
				useAlias: false
			});
			const volume = getFileVolumePath(file, folderPath);
			const label = volume ? `${file.basename} (${volume})` : file.basename;
			return { file, value, label };
		});
		const chapterPickerOptions: TimelineChapterPickerOption[] = [
			{ value: '', label: t('modal.select-chapter') },
			...chapterOptions.map(opt => ({ value: opt.value, label: opt.label, path: opt.file.path }))
		];

		const loreEntries = context.characterManager?.getLoreEntriesInFileOrder?.(folderPath) || [];
		const canonicalLoreNames = loreEntries.map(e => e.heading);
		if (canonicalLoreNames.length === 0 && context.characterManager?.getCharactersForBook) {
			canonicalLoreNames.push(...context.characterManager.getCharactersForBook(folderPath));
		}

		const existingItems: TimelineItem[] = getTimelineEntryItems(initialEntry, { ensureNonEmpty: true }).map(it => {
			const resolvedLores = getTimelineItemLores(it, initialEntry);
			return {
				...it,
				origin: it.origin ?? '',
				type: getTimelineItemType(it, initialEntry) || undefined,
				lores: resolvedLores.length > 0 ? resolvedLores : undefined
			};
		});

		const globalTypes = context.settings.timeline?.defaultTypes || getLocalizedDefaults().defaultTypes;
		const allTypes = [...new Set([
			...globalTypes,
			...typeOptions,
			...(initialEntry ? getTimelineEntryTypes(initialEntry) : [])
		])];

		// 事件列表标题
		form.createEl('label', { text: t('modal.event-list') || t('modal.event-description'), cls: 'wn-timeline-form-label' });
		form.createDiv({ cls: 'wn-timeline-form-hint', text: t('modal.event-list-hint') || '' });

		// 事件列表容器
		const eventsContainer = form.createDiv({ cls: 'wn-timeline-event-list' });

		const blockItemMap = new WeakMap<HTMLElement, TimelineItem>();

		const createEventBlock = (item: TimelineItem = { description: '', chapter: '', origin: '' }) => {
			const eventBlock = eventsContainer.createDiv({ cls: 'wn-timeline-event-block' });
			eventBlock.addClass('webnovel-modal-event-block');
			blockItemMap.set(eventBlock, item);

			// 事件类型
			eventBlock.createEl('label', { text: t('modal.type-optional'), cls: 'wn-timeline-form-label' });
			const eventTypeRow = eventBlock.createDiv({ cls: 'webnovel-tl-chapter-row-sm wn-timeline-event-type-row' });
			const itemTypeVal = item.type?.trim() || '';
			const blockTypeOptions = [...new Set([...allTypes, ...(itemTypeVal ? [itemTypeVal] : [])])];
			new SearchableSelect({
				container: eventTypeRow,
				inputCls: 'wn-timeline-form-input wn-timeline-event-type-select',
				ariaLabel: t('modal.type-optional'),
				emptyOptionLabel: t('modal.no-type'),
				placeholder: t('modal.custom-type-placeholder'),
				allowCustomValue: true,
				options: blockTypeOptions.map(type => ({ value: type, label: type })),
				value: itemTypeVal
			});

			// 事件描述
			eventBlock.createEl('label', { text: t('modal.event-desc-label') || t('modal.event-description'), cls: 'wn-timeline-form-label' });
			const descInput = eventBlock.createEl('textarea', { cls: 'wn-timeline-form-textarea' });
			descInput.value = item.description;
			descInput.placeholder = t('modal.event-desc-placeholder') || t('modal.describe-event-placeholder');
			descInput.addClass('webnovel-tl-desc-input-edit');

			// 持续至结束节点（可选）
			const currentEndNode = item.endNode?.trim() || '';
			if (endNodePickerOptions.length > 0 || currentEndNode) {
				eventBlock.createEl('label', { text: t('timeline.end-node-optional'), cls: 'wn-timeline-form-label' });
				const endOpts: SearchableSelectOption[] = [];
				if (currentEndNode && !endNodePickerOptions.some(opt => opt.ref === currentEndNode)) {
					endOpts.push({
						value: currentEndNode,
						label: `${currentEndNode} (${t('timeline.missing-end-node')})`
					});
				}
				for (const opt of endNodePickerOptions) {
					endOpts.push({ value: opt.ref, label: opt.label });
				}
				new SearchableSelect({
					container: eventBlock,
					cls: 'wn-timeline-end-node-select',
					inputCls: 'wn-timeline-form-input',
					ariaLabel: t('timeline.end-node-optional'),
					placeholder: t('modal.search-end-node'),
					emptyOptionLabel: t('timeline.no-end-node'),
					options: endOpts,
					value: currentEndNode
				});
			}
			
			// 关联章节
			eventBlock.createEl('label', { text: t('modal.related-chapters-optional') || t('modal.related-chapters'), cls: 'wn-timeline-form-label' });
			const chapterListContainer = eventBlock.createDiv({ cls: 'wn-timeline-chapter-list' });
			
			const existingChapters = item.chapter ? parseTimelineChapterList(item.chapter) : [];
			
			const createChapterRow = (initialValue: string = '') => {
				const row = chapterListContainer.createDiv();
				row.addClass('webnovel-tl-chapter-row-sm');
				const initialFile = initialValue
					? chapterReferenceIndex.resolve(initialValue)
					: null;
				const matched = initialValue
					? chapterOptions.find(opt => opt.value === initialValue || (initialFile !== null && initialFile.path === opt.file.path))
					: undefined;
				let selectedValue = matched ? matched.value : initialValue;
				let selectedLabel = matched ? matched.label : (initialValue || t('modal.select-chapter'));

				const pickerBtn = row.createEl('button', {
					type: 'button',
					text: selectedLabel,
					cls: 'wn-timeline-form-input wn-timeline-chapter-picker-btn'
				});
				const syncPickerButton = () => {
					pickerBtn.setAttr('data-chapter-value', selectedValue);
					pickerBtn.textContent = selectedValue ? selectedLabel : t('modal.select-chapter');
					if (!selectedValue) {
						pickerBtn.addClass('is-placeholder');
					} else {
						pickerBtn.removeClass('is-placeholder');
					}
				};
				syncPickerButton();
				pickerBtn.setAttr('aria-label', t('modal.select-chapter'));
				pickerBtn.onclick = () => {
					const modal = new TimelineChapterSuggestModal(app, chapterPickerOptions, (chosen) => {
						selectedValue = chosen.value;
						selectedLabel = chosen.value ? chosen.label : t('modal.select-chapter');
						syncPickerButton();
					});
					modal.open();
				};

				const removeBtn = row.createEl('button', { type: 'button', text: '−' });
				removeBtn.addClass('webnovel-tl-remove-btn-sm');
				removeBtn.setAttr('aria-label', t('modal.delete-this-chapter'));
				removeBtn.onclick = () => {
					row.remove();
					if (chapterListContainer.querySelectorAll('.wn-timeline-chapter-picker-btn').length === 0) {
						const { row: blankRow } = createChapterRow();
						chapterListContainer.insertBefore(blankRow, addChapterBtn);
					}
				};
				return { row, pickerBtn };
			};
			
			if (existingChapters.length > 0) {
				existingChapters.forEach(chapter => createChapterRow(chapter));
			} else {
				createChapterRow();
			}
			
			const addChapterBtn = chapterListContainer.createEl('button', { type: 'button', text: t('modal.add-chapter') });
			addChapterBtn.addClass('webnovel-tl-add-btn-sm');
			addChapterBtn.onclick = () => {
				const { row } = createChapterRow();
				chapterListContainer.insertBefore(row, addChapterBtn);
			};

			// 关联设定（事件级别）
			eventBlock.createEl('label', { text: t('modal.related-lore-optional'), cls: 'wn-timeline-form-label' });
			const itemLoreListContainer = eventBlock.createDiv({ cls: 'wn-timeline-lore-list' });
			const createItemLoreRow = (initialValue: string = '') => {
				const row = itemLoreListContainer.createDiv();
				row.addClass('webnovel-tl-chapter-row-sm');
				const loreOpts: SearchableSelectOption[] = [];
				if (initialValue && !canonicalLoreNames.includes(initialValue)) {
					loreOpts.push({
						value: initialValue,
						label: `${initialValue} (${t('timeline.unresolved-lore')})`
					});
				}
				canonicalLoreNames.forEach(loreName => {
					loreOpts.push({ value: loreName, label: loreName });
				});
				const select = new SearchableSelect({
					container: row,
					cls: 'wn-timeline-lore-select',
					inputCls: 'wn-timeline-form-input',
					ariaLabel: t('modal.related-lore-optional'),
					placeholder: t('timeline.search-lore-placeholder'),
					emptyOptionLabel: t('modal.select-lore'),
					noMatchText: t('timeline.no-matching-lore'),
					options: loreOpts,
					value: initialValue
				});

				const removeBtn = row.createEl('button', { type: 'button', text: '−' });
				removeBtn.addClass('webnovel-tl-remove-btn-sm');
				removeBtn.setAttr('aria-label', t('modal.delete-this-lore'));
				removeBtn.onclick = () => {
					row.remove();
					if (itemLoreListContainer.querySelectorAll('.wn-timeline-lore-select').length === 0) {
						const { row: blankRow } = createItemLoreRow();
						itemLoreListContainer.insertBefore(blankRow, addItemLoreBtn);
					}
				};
				return { row, select };
			};
			const existingItemLores = item.lores || [];
			if (existingItemLores.length > 0) {
				existingItemLores.forEach(lore => createItemLoreRow(lore));
			} else {
				createItemLoreRow();
			}
			const addItemLoreBtn = itemLoreListContainer.createEl('button', { type: 'button', text: t('modal.add-lore') });
			addItemLoreBtn.addClass('webnovel-tl-add-btn-sm');
			addItemLoreBtn.onclick = () => {
				const { row } = createItemLoreRow();
				itemLoreListContainer.insertBefore(row, addItemLoreBtn);
			};

			// 关联原文（可选）
			eventBlock.createEl('label', { text: t('modal.associated-quote'), cls: 'wn-timeline-form-label' });
			const quoteInput = eventBlock.createEl('textarea', { cls: 'wn-timeline-form-textarea wn-associated-quote-input' });
			quoteInput.value = item.origin || '';
			quoteInput.placeholder = t('modal.associated-quote-placeholder');
			quoteInput.addClass('webnovel-tl-desc-input-edit');
			
			const deleteEventBtn = eventBlock.createEl('button', { type: 'button', text: t('modal.delete-this-event') });
			deleteEventBtn.addClass('webnovel-tl-delete-event-btn');
			deleteEventBtn.onclick = () => {
				eventBlock.remove();
				if (eventsContainer.querySelectorAll('.webnovel-modal-event-block').length === 0) {
					createEventBlock();
				}
			};
			
			return { eventBlock, descInput, chapterListContainer, quoteInput };
		};

		existingItems.forEach(item => createEventBlock(item));

		const addEventBtn = eventsContainer.createEl('button', { type: 'button', text: t('modal.add-event') });
		addEventBtn.addClass('webnovel-tl-add-event-btn');
		addEventBtn.onclick = () => {
			const lastBlock = eventsContainer.querySelector<HTMLElement>('.webnovel-modal-event-block:last-of-type');
			const lastSelect = lastBlock?.querySelector<HTMLInputElement>('.wn-timeline-event-type-select');
			const inheritedType = lastSelect?.value.trim() || '';
			const inheritedLores: string[] = [];
			lastBlock?.querySelectorAll<HTMLElement>('.wn-timeline-lore-select').forEach(sel => {
				const val = sel.getAttribute('data-value')?.trim() || '';
				if (val && !inheritedLores.includes(val)) inheritedLores.push(val);
			});
			const { eventBlock } = createEventBlock({
				description: '',
				chapter: '',
				origin: '',
				type: inheritedType || undefined,
				lores: inheritedLores.length > 0 ? inheritedLores : undefined
			});
			eventsContainer.insertBefore(eventBlock, addEventBtn);
		};

		applySelectedNode = (selected, updateTime) => {
			if (updateTime) {
				if (selected?.time) {
					timePendingCheckbox.checked = false;
					syncTimePendingInput(false);
				}
				timeInput.value = selected?.time || '';
			}
		};

		// 按钮
		let isSaving = false;
		const btnParent = isModalLayout ? container : form;
		const btnRow = btnParent.createDiv({
			cls: isModalLayout
				? 'wn-base-button-container wn-timeline-form-btns wn-modal-pinned-footer'
				: 'wn-base-button-container wn-timeline-form-btns'
		});
		const cancelBtn = btnRow.createEl('button', {
			type: 'button',
			text: t('common.cancel'),
			cls: 'wn-timeline-action-btn'
		});
		cancelBtn.onclick = () => {
			if (isSaving) return;
			if (!isModalLayout) {
				form.remove();
			}
			onCancel();
		};

		const saveBtn = btnRow.createEl('button', {
			type: 'button',
			text: submitText || t('common.add'),
			cls: 'wn-timeline-action-btn mod-cta'
		});
		saveBtn.onclick = () => {
			if (isSaving) return;
			const isTimePending = Boolean(timePendingCheckbox.checked);
			const time = isTimePending ? '' : timeInput.value.trim();
			if (!isTimePending && !time) {
				showWarningNotice(t('modal.please-fill-time-point'));
				timeInput.focus();
				return;
			}

			const items: TimelineItem[] = [];
			const eventBlocks = eventsContainer.querySelectorAll('.webnovel-modal-event-block');
			
			eventBlocks.forEach((block) => {
				const htmlBlock = block as HTMLElement;
				const textareas = htmlBlock.querySelectorAll('textarea');
				const descInput = textareas[0] as HTMLTextAreaElement | undefined;
				const quoteInput = textareas[1] as HTMLTextAreaElement | undefined;
				const description = descInput ? descInput.value.trim() : '';
				const origin = quoteInput ? quoteInput.value.trim() : '';
				
				const chapters: string[] = [];
				const chapterPickers = htmlBlock.querySelectorAll<HTMLButtonElement>('.wn-timeline-chapter-picker-btn');
				chapterPickers.forEach((picker) => {
					const value = picker.getAttribute('data-chapter-value')?.trim() || '';
					if (value) chapters.push(value);
				});
				const chapter = serializeTimelineChapterList([...new Set(chapters)]);
				const originalItem = blockItemMap.get(htmlBlock);
				const important = originalItem?.important;
				const itemTypeSelect = htmlBlock.querySelector<HTMLInputElement>('.wn-timeline-event-type-select');
				const itemType = itemTypeSelect?.value.trim() || '';
				const itemLores: string[] = [];
				htmlBlock.querySelectorAll<HTMLElement>('.wn-timeline-lore-select').forEach((select) => {
					const value = select.getAttribute('data-value')?.trim() || '';
					if (value) {
						const canonical = context.characterManager?.getCharacterFile?.(folderPath, value)?.heading ?? value;
						if (!itemLores.includes(canonical)) itemLores.push(canonical);
					}
				});
				const endNodeSelect = htmlBlock.querySelector<HTMLElement>('.wn-timeline-end-node-select');
				const endNode = endNodeSelect ? (endNodeSelect.getAttribute('data-value')?.trim() || undefined) : (originalItem?.endNode?.trim() || undefined);

				if (description || chapter || origin || itemType || itemLores.length > 0 || endNode) {
					items.push({
						description,
						chapter,
						origin: origin || undefined,
						important: important ? true : undefined,
						type: itemType || undefined,
						lores: itemLores.length > 0 ? itemLores : undefined,
						endNode
					});
				}
			});

			if (items.length === 0) {
				items.push({ description: '', chapter: '' });
			}

			const aggregatedLores = getTimelineEntryLores({ items });

			const entry: TimelineEntry = {
				time,
				timePending: isTimePending ? true : undefined,
				nodeId: isTimePending ? (initialEntry?.nodeId || createTimelineEntityId('nd')) : undefined,
				type: items.map(it => it.type?.trim()).find((type): type is string => Boolean(type)) || '',
				description: items.map(it => it.description).filter(Boolean).join('\n'),
				chapter: aggregateTimelineChapterLists(items.map(it => it.chapter)),
				rawBlock: initialEntry?.rawBlock || '',
				origin: items.find(it => it.origin)?.origin || (items.length > 0 ? initialEntry?.origin : undefined),
				important: items.some(it => it.important) || (items.length > 0 ? initialEntry?.important : undefined),
				lores: aggregatedLores.length > 0 ? aggregatedLores : undefined,
				items: items
			};
			
			void (async () => {
				try {
					isSaving = true;
					saveBtn.disabled = true;
					cancelBtn.disabled = true;
					await onSubmit(entry);
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					if (!msg.includes(t('timeline.conflict-notice')) && !msg.includes(t('common.no-files-hint', { type: t('setting.timeline') }))) {
						showWarningNotice(t('modal.save-failed', { error: msg }));
					}
				} finally {
					isSaving = false;
					saveBtn.disabled = false;
					cancelBtn.disabled = false;
				}
			})();
		};

		const formWin = timeInput.ownerDocument?.defaultView ?? window;
		formWin.setTimeout(() => {
			if (!timePendingCheckbox.checked && timeInput.isConnected !== false) {
				timeInput.focus();
			}
		}, 50);
		return form;
	}
}
