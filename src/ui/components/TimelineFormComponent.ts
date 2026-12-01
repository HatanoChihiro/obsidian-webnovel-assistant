import { showPluginNotice } from '../../services/PluginNoticeService';
import type { App } from 'obsidian';
import { Setting } from 'obsidian';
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

export type TimelineFormSettings = ChapterSorterSettings & Pick<AccurateCountSettings, 'timeline'>;

export interface TimelineFormContext extends ChapterSorterContext {
	settings: TimelineFormSettings;
	characterManager?: Pick<CharacterManager, 'getCharactersForBook' | 'getCharacterFile' | 'getLoreEntriesInFileOrder'>;
}

export interface TimelineFormOptions {
	container: HTMLElement;
	app: App;
	context: TimelineFormContext;
	folderPath: string;
	initialEntry?: Partial<TimelineEntry>;
	typeOptions: string[];
	existingNodes?: Array<string | TimelineNodeOption>;
	onCancel: () => void;
	onSubmit: (entry: TimelineEntry) => void | Promise<void>;
	submitText?: string;
	title?: string;
}

export interface TimelineNodeOption {
	time: string;
	type?: string;
	lores?: string[];
}

export class TimelineFormComponent {
	constructor(private options: TimelineFormOptions) {}

	render(): HTMLElement {
		const { container, app, context, folderPath, initialEntry, typeOptions, existingNodes, onCancel, onSubmit, submitText, title } = this.options;
		const form = container.createDiv({ cls: 'wn-timeline-edit-form wn-timeline-add-form' });

		if (title) {
			new Setting(form).setName(title).setHeading();
		}

		// 已有节点（可选选择器）
		let nodeSelect: HTMLSelectElement | null = null;
		let applySelectedNode: ((node: TimelineNodeOption | undefined, updateTime: boolean) => void) | undefined;
		const uniqueNodes: TimelineNodeOption[] = [];
		if (existingNodes && existingNodes.length > 0) {
			const seenNodes = new Set<string>();
			for (const node of existingNodes) {
				const option = typeof node === 'string'
					? { time: node.trim() }
					: { time: node.time?.trim() || '', type: node.type?.trim() || undefined, lores: node.lores };
				const key = timelineNodeKey(option);
				if (option.time && !seenNodes.has(key)) {
					seenNodes.add(key);
					uniqueNodes.push(option);
				}
			}
			if (uniqueNodes.length > 0) {
				form.createEl('label', { text: t('modal.existing-node-optional'), cls: 'wn-timeline-form-label' });
				nodeSelect = form.createEl('select', { cls: 'wn-timeline-form-input wn-timeline-node-select' });
				nodeSelect.createEl('option', { value: '', text: t('modal.select-existing-node') });
				for (const [index, node] of uniqueNodes.entries()) {
					const loreLabel = node.lores?.length ? node.lores.join(', ') : t('trajectory.unassociated');
					const label = `[${node.type || t('modal.no-type')}] [${loreLabel}] ${node.time}`;
					const value = String(index + 1);
					const option = nodeSelect.createEl('option', { value, text: label });
					option.setAttr('data-node-type', node.type || '');
				}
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
				nodeSelect.value = '';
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
					nodeSelect.value = String(uniqueNodes.indexOf(matches[0]) + 1);
					applySelectedNode?.(matches[0], false);
				} else {
					nodeSelect.value = '';
				}
			});
		}

		// 事件列表容器先准备数据
		const targetFiles = ChapterSorter.getAllChapters(app, context, folderPath);
		const chapterReferenceIndex = ChapterSorter.createReferenceIndex(app, context, folderPath, { eligibleChapters: targetFiles });
		const chapterOptions = targetFiles.map(file => {
			const value = ChapterSorter.generateChapterLinktext(app, context, file, folderPath, { eligibleChapters: targetFiles, useAlias: false });
			const volume = getFileVolumePath(file, folderPath);
			const label = volume ? `${file.basename} (${volume})` : file.basename;
			return { file, value, label };
		});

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
		if (nodeSelect) {
			nodeSelect.addEventListener('change', () => {
				const selected = uniqueNodes[Number(nodeSelect?.value) - 1];
				applySelectedNode?.(selected, true);
			});
		}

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
			const eventTypeSelect = eventTypeRow.createEl('select', { cls: 'wn-timeline-form-input wn-timeline-event-type-select' });
			eventTypeSelect.createEl('option', { value: '', text: t('modal.no-type') });
			const itemTypeVal = item.type?.trim() || '';
			const blockTypeOptions = [...new Set([...allTypes, ...(itemTypeVal ? [itemTypeVal] : [])])];
			blockTypeOptions.forEach(type => eventTypeSelect.createEl('option', { value: type, text: type }));
			eventTypeSelect.createEl('option', { value: '__custom__', text: t('modal.custom-type') });
			eventTypeSelect.value = itemTypeVal;
			const eventCustomTypeInput = eventTypeRow.createEl('input', {
				type: 'text',
				cls: 'wn-timeline-form-input wn-timeline-event-custom-type-input'
			});
			eventCustomTypeInput.placeholder = t('modal.custom-type-placeholder');
			eventCustomTypeInput.hidden = true;
			eventTypeSelect.addEventListener('change', () => {
				eventCustomTypeInput.hidden = eventTypeSelect.value !== '__custom__';
				if (!eventCustomTypeInput.hidden) eventCustomTypeInput.focus();
			});

			// 事件描述
			eventBlock.createEl('label', { text: t('modal.event-desc-label') || t('modal.event-description'), cls: 'wn-timeline-form-label' });
			const descInput = eventBlock.createEl('textarea', { cls: 'wn-timeline-form-textarea' });
			descInput.value = item.description;
			descInput.placeholder = t('modal.event-desc-placeholder') || t('modal.describe-event-placeholder');
			descInput.addClass('webnovel-tl-desc-input-edit');
			
			// 关联章节
			eventBlock.createEl('label', { text: t('modal.related-chapters-optional') || t('modal.related-chapters'), cls: 'wn-timeline-form-label' });
			const chapterListContainer = eventBlock.createDiv({ cls: 'wn-timeline-chapter-list' });
			
			const existingChapters = item.chapter ? parseTimelineChapterList(item.chapter) : [];
			
			const createChapterRow = (initialValue: string = '') => {
				const row = chapterListContainer.createDiv();
				row.addClass('webnovel-tl-chapter-row-sm');
				const select = row.createEl('select', { cls: 'wn-timeline-form-input' });
				select.createEl('option', { value: '', text: t('modal.select-chapter') });
				const initialFile = initialValue
					? chapterReferenceIndex.resolve(initialValue)
					: null;
				chapterOptions.forEach(opt => {
					const option = select.createEl('option', { value: opt.value, text: opt.label });
					if (opt.value === initialValue || initialFile?.path === opt.file.path) option.selected = true;
				});
				
				const removeBtn = row.createEl('button', { type: 'button', text: '−' });
				removeBtn.addClass('webnovel-tl-remove-btn-sm');
				removeBtn.setAttr('aria-label', t('modal.delete-this-chapter'));
				removeBtn.onclick = () => {
					row.remove();
					if (chapterListContainer.children.length === 1) createChapterRow();
				};
				return { row, select };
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
				const select = row.createEl('select', { cls: 'wn-timeline-form-input wn-timeline-lore-select' });
				select.createEl('option', { value: '', text: t('modal.select-lore') });

				if (initialValue && !canonicalLoreNames.includes(initialValue)) {
					const unresolvedOpt = select.createEl('option', {
						value: initialValue,
						text: `${initialValue} (${t('timeline.unresolved-lore')})`
					});
					unresolvedOpt.selected = true;
				}

				canonicalLoreNames.forEach(loreName => {
					const opt = select.createEl('option', { value: loreName, text: loreName });
					if (loreName === initialValue) opt.selected = true;
				});
				if (initialValue) select.value = initialValue;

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
			const lastSelect = lastBlock?.querySelector<HTMLSelectElement>('.wn-timeline-event-type-select');
			const lastCustom = lastBlock?.querySelector<HTMLInputElement>('.wn-timeline-event-custom-type-input');
			const inheritedType = lastSelect
				? (lastSelect.value === '__custom__' ? (lastCustom?.value.trim() || '') : lastSelect.value.trim())
				: '';
			const inheritedLores: string[] = [];
			lastBlock?.querySelectorAll<HTMLSelectElement>('.wn-timeline-lore-select').forEach(sel => {
				const val = sel.value.trim();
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
		const btnRow = form.createDiv({ cls: 'wn-base-button-container wn-timeline-form-btns' });
		const cancelBtn = btnRow.createEl('button', { type: 'button', text: t('common.cancel'), cls: 'wn-timeline-action-btn' });
		cancelBtn.onclick = () => {
			if (isSaving) return;
			form.remove();
			onCancel();
		};

		const saveBtn = btnRow.createEl('button', { type: 'button', text: submitText || t('common.add'), cls: 'wn-timeline-action-btn mod-cta' });
		saveBtn.onclick = () => {
			if (isSaving) return;
			const isTimePending = Boolean(timePendingCheckbox.checked);
			const time = isTimePending ? '' : timeInput.value.trim();
			if (!isTimePending && !time) {
				showPluginNotice(t('modal.please-fill-time-point'));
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
				const selects = htmlBlock.querySelectorAll<HTMLSelectElement>('.wn-timeline-chapter-list select');
				selects.forEach((select) => {
					const value = select.value.trim();
					if (value) chapters.push(value);
				});
				const chapter = serializeTimelineChapterList([...new Set(chapters)]);
				const originalItem = blockItemMap.get(htmlBlock);
				const important = originalItem?.important;
				const itemTypeSelect = htmlBlock.querySelector<HTMLSelectElement>('.wn-timeline-event-type-select');
				const itemCustomTypeInput = htmlBlock.querySelector<HTMLInputElement>('.wn-timeline-event-custom-type-input');
				const itemType = itemTypeSelect
					? (itemTypeSelect.value === '__custom__' ? (itemCustomTypeInput?.value.trim() || '') : itemTypeSelect.value.trim())
					: '';
				const itemLores: string[] = [];
				htmlBlock.querySelectorAll<HTMLSelectElement>('.wn-timeline-lore-select').forEach((select) => {
					const value = select.value.trim();
					if (value) {
						const canonical = context.characterManager?.getCharacterFile?.(folderPath, value)?.heading ?? value;
						if (!itemLores.includes(canonical)) itemLores.push(canonical);
					}
				});

				if (description || chapter || origin || itemType || itemLores.length > 0) {
					items.push({
						description,
						chapter,
						origin: origin || undefined,
						important: important ? true : undefined,
						type: itemType || undefined,
						lores: itemLores.length > 0 ? itemLores : undefined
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
						showPluginNotice(t('modal.save-failed', { error: msg }));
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
