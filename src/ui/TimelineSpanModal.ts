import { Modal, Setting, type App } from 'obsidian';
import { showPluginNotice } from '../services/PluginNoticeService';
import {
	getTimelineNodeDisplayTime,
	getTimelineNodeRef,
	type TimelineEntry,
	type TimelineSpan
} from '../services/TimelineManager';
import { t } from '../i18n';
import { getDestructiveButtonClass } from '../utils/ui';
import {
	renderTypePickerSection,
	type TimelineEndNodeOption
} from './TimelineTypePickerModal';

export function buildTimelineNodeRefOptions(entries: readonly TimelineEntry[]): TimelineEndNodeOption[] {
	const options: TimelineEndNodeOption[] = [];
	const seen = new Set<string>();
	entries.forEach((entry, idx) => {
		const ref = getTimelineNodeRef(entry);
		if (!ref || seen.has(ref)) return;
		seen.add(ref);
		const display = getTimelineNodeDisplayTime(entry);
		const label = entry.timePending
			? `${display} (#${idx + 1})`
			: display;
		options.push({ ref, label });
	});
	return options;
}

export interface TimelineSpanModalOptions {
	title?: string;
	initialSpan?: TimelineSpan;
	nodeOptions: readonly TimelineEndNodeOption[];
	typeOptions: readonly string[];
	onSubmit: (span: Omit<TimelineSpan, 'id'> & { id?: string }) => void | Promise<void>;
	onDelete?: () => void | Promise<void>;
	onCancel?: () => void;
}

export class TimelineSpanModal extends Modal {
	private isSaving = false;
	private submitted = false;

	constructor(
		app: App,
		private readonly options: TimelineSpanModalOptions
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-timeline-type-picker-modal', 'wn-timeline-span-modal');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		const initial = this.options.initialSpan;
		const isEdit = Boolean(initial);
		new Setting(contentEl)
			.setName(this.options.title || (isEdit ? t('timeline.edit-major-event') : t('timeline.new-major-event')))
			.setHeading();

		const form = contentEl.createDiv('wn-timeline-span-form');

		// 1. 标题
		form.createEl('label', { cls: 'wn-timeline-form-label', text: t('timeline.major-event-title') });
		const titleInput = form.createEl('input', {
			type: 'text',
			cls: 'wn-timeline-form-input',
			placeholder: t('timeline.major-event-title-placeholder')
		});
		titleInput.value = initial?.title || '';

		// 2. 起止节点
		const rangeRow = form.createDiv('wn-timeline-span-range-row');
		const startCol = rangeRow.createDiv('wn-timeline-span-range-col');
		startCol.createEl('label', { cls: 'wn-timeline-form-label', text: t('timeline.span-start-node') });
		const startSelect = startCol.createEl('select', { cls: 'wn-timeline-form-input' });

		const endCol = rangeRow.createDiv('wn-timeline-span-range-col');
		endCol.createEl('label', { cls: 'wn-timeline-form-label', text: t('timeline.span-end-node') });
		const endSelect = endCol.createEl('select', { cls: 'wn-timeline-form-input' });

		const nodeOptions = this.options.nodeOptions;
		const populateNodeSelect = (select: HTMLSelectElement, currentValue: string) => {
			if (nodeOptions.length === 0) {
				select.createEl('option', { value: '', text: t('timeline.no-nodes-available') });
			}
			if (currentValue && !nodeOptions.some(opt => opt.ref === currentValue)) {
				select.createEl('option', {
					value: currentValue,
					text: `${currentValue} (${t('timeline.missing-end-node')})`
				});
			}
			for (const opt of nodeOptions) {
				select.createEl('option', { value: opt.ref, text: opt.label });
			}
			if (currentValue) {
				select.value = currentValue;
			} else if (nodeOptions.length > 0) {
				select.value = nodeOptions[0].ref;
			}
		};

		const defaultStart = initial?.startNode || nodeOptions[0]?.ref || '';
		const defaultEnd = initial?.endNode || (nodeOptions.length > 1 ? nodeOptions[nodeOptions.length - 1].ref : defaultStart);
		populateNodeSelect(startSelect, defaultStart);
		populateNodeSelect(endSelect, defaultEnd);

		// 3. 描述（可选）
		form.createEl('label', { cls: 'wn-timeline-form-label', text: t('timeline.major-event-desc-optional') });
		const descInput = form.createEl('textarea', {
			cls: 'wn-timeline-form-textarea wn-timeline-span-desc-input',
			placeholder: t('timeline.major-event-desc-placeholder')
		});
		descInput.value = initial?.description || '';

		// 4. 事件类型（可选）
		let selectedType = initial?.type?.trim() || '';
		form.createEl('label', { cls: 'wn-timeline-form-label', text: t('modal.type-optional') });
		let customTypeInput!: HTMLInputElement;
		const typePicker = renderTypePickerSection(form, {
			typeOptions: this.options.typeOptions,
			initialType: selectedType,
			onChipSelect: (value) => {
				selectedType = value;
				customTypeInput.value = '';
				typePicker.syncSelection(selectedType);
			},
			onCustomInput: (value) => {
				if (value) {
					selectedType = value;
					typePicker.syncSelection(selectedType);
				}
			}
		});
		customTypeInput = typePicker.customInput;

		// 5. 底部按钮
		const footer = form.createDiv('wn-base-button-container wn-timeline-form-btns wn-timeline-span-footer');
		if (isEdit && this.options.onDelete) {
			const deleteBtn = footer.createEl('button', {
				type: 'button',
				cls: `${getDestructiveButtonClass()} wn-timeline-span-delete-btn`,
				text: t('common.delete')
			});
			deleteBtn.onclick = () => {
				if (this.isSaving) return;
				this.isSaving = true;
				deleteBtn.disabled = true;
				void Promise.resolve(this.options.onDelete?.())
					.then(() => {
						this.submitted = true;
						this.isSaving = false;
						this.close();
					})
					.catch((err: unknown) => {
						this.isSaving = false;
						deleteBtn.disabled = false;
						const msg = err instanceof Error ? err.message : String(err);
						showPluginNotice(t('modal.save-failed', { error: msg }));
					});
			};
		}

		const cancelBtn = footer.createEl('button', {
			type: 'button',
			cls: 'wn-timeline-action-btn',
			text: t('common.cancel')
		});
		cancelBtn.onclick = () => {
			if (this.isSaving) return;
			this.close();
		};

		const saveBtn = footer.createEl('button', {
			type: 'button',
			cls: 'mod-cta wn-timeline-action-btn',
			text: isEdit ? t('common.save') : t('common.add')
		});
		saveBtn.onclick = () => {
			if (this.isSaving) return;
			const title = titleInput.value.trim();
			if (!title) {
				showPluginNotice(t('timeline.please-fill-major-event-title'));
				titleInput.focus();
				return;
			}
			const startNode = startSelect.value.trim();
			const endNode = endSelect.value.trim() || startNode;
			if (!startNode) {
				showPluginNotice(t('timeline.no-nodes-available'));
				return;
			}
			const finalType = (customTypeInput.value.trim() || selectedType).trim() || undefined;
			const payload: Omit<TimelineSpan, 'id'> & { id?: string } = {
				id: initial?.id,
				title,
				description: descInput.value.trim() || undefined,
				startNode,
				endNode,
				type: finalType,
				important: initial?.important ? true : undefined
			};
			this.isSaving = true;
			saveBtn.disabled = true;
			cancelBtn.disabled = true;
			void Promise.resolve(this.options.onSubmit(payload))
				.then(() => {
					this.submitted = true;
					this.isSaving = false;
					this.close();
				})
				.catch((err: unknown) => {
					this.isSaving = false;
					saveBtn.disabled = false;
					cancelBtn.disabled = false;
					const msg = err instanceof Error ? err.message : String(err);
					showPluginNotice(t('modal.save-failed', { error: msg }));
				});
		};

		const win = titleInput.ownerDocument?.defaultView ?? window;
		win.setTimeout(() => {
			if (titleInput.isConnected !== false) {
				titleInput.focus();
			}
		}, 40);
	}

	override close(): void {
		if (this.isSaving) return;
		super.close();
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.submitted) {
			this.options.onCancel?.();
		}
	}
}

export interface TimelineEndNodePickerModalOptions {
	title: string;
	nodeOptions: readonly TimelineEndNodeOption[];
	currentEndNode?: string;
	onSelect: (endNode: string | undefined) => void | Promise<void>;
	onCancel?: () => void;
}

export class TimelineEndNodePickerModal extends Modal {
	private submitted = false;

	constructor(
		app: App,
		private readonly options: TimelineEndNodePickerModalOptions
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-timeline-end-node-picker-modal');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(this.options.title).setHeading();

		const current = this.options.currentEndNode?.trim() || '';
		const select = contentEl.createEl('select', { cls: 'wn-timeline-form-input wn-timeline-end-node-select' });
		select.createEl('option', { value: '', text: t('timeline.no-end-node') });
		if (current && !this.options.nodeOptions.some(opt => opt.ref === current)) {
			select.createEl('option', {
				value: current,
				text: `${current} (${t('timeline.missing-end-node')})`
			});
		}
		for (const opt of this.options.nodeOptions) {
			select.createEl('option', { value: opt.ref, text: opt.label });
		}
		select.value = current;

		const footer = contentEl.createDiv('wn-base-button-container wn-timeline-form-btns');
		const cancelBtn = footer.createEl('button', {
			type: 'button',
			cls: 'wn-timeline-action-btn',
			text: t('common.cancel')
		});
		cancelBtn.onclick = () => this.close();

		const confirmBtn = footer.createEl('button', {
			type: 'button',
			cls: 'mod-cta wn-timeline-action-btn',
			text: t('common.confirm')
		});
		confirmBtn.onclick = () => {
			if (this.submitted) return;
			this.submitted = true;
			const nextVal = select.value.trim() || undefined;
			this.close();
			void this.options.onSelect(nextVal);
		};
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.submitted) {
			this.options.onCancel?.();
		}
	}
}
