import type { App } from 'obsidian';
import { Modal, Setting, setIcon, setTooltip } from 'obsidian';
import { showPluginNotice, showWarningNotice } from '../services/PluginNoticeService';
import type {
	ForeshadowingExpectedRecovery,
	ForeshadowingRecoveryLog,
	ParsedForeshadowingEntry
} from '../types/foreshadowing';
import { ForeshadowingStatus } from '../types/foreshadowing';
import { t } from '../i18n';
import { ChapterSorter } from '../services/ChapterSorter';
import { ForeshadowingExpectedRecoveryPicker } from './components/ForeshadowingExpectedRecoveryPicker';
import {
	loadForeshadowingTimelineNodes,
	parseForeshadowingTagsInput,
	renderForeshadowingTagInput,
	type ForeshadowingModalPlugin
} from './components/ForeshadowingModalHelpers';

export interface ForeshadowingEditSubmitData {
	description: string;
	tags: string[];
	status: ForeshadowingStatus;
	expectedRecovery?: ForeshadowingExpectedRecovery;
	contents?: ParsedForeshadowingEntry['contents'];
	recoveryLogs?: ForeshadowingRecoveryLog[];
}

export interface ForeshadowingEditModalOptions {
	app: App;
	plugin: ForeshadowingModalPlugin;
	folderPath: string;
	mode: 'create' | 'edit';
	entry?: ParsedForeshadowingEntry;
	extraTags?: string[];
	onSubmit: (data: ForeshadowingEditSubmitData) => Promise<boolean> | boolean;
}

/**
 * 伏笔新增（规划）与编辑弹窗
 * - create 模式：无正文直接新增规划伏笔（初始状态为「待埋设」）
 * - edit 模式：编辑已有伏笔的说明、状态、标签、预计回收位置及已有引用/回收记录
 */
export class ForeshadowingEditModal extends Modal {
	private plugin: ForeshadowingModalPlugin;
	private folderPath: string;
	private mode: 'create' | 'edit';
	private entry?: ParsedForeshadowingEntry;
	private extraTags: string[];
	private onSubmit: (data: ForeshadowingEditSubmitData) => Promise<boolean> | boolean;

	private descriptionEl!: HTMLTextAreaElement;
	private focusTimer: { win: Window; id: number } | null = null;
	private tagsEl!: HTMLInputElement;
	private expectedPicker!: ForeshadowingExpectedRecoveryPicker;
	private editableContents: ParsedForeshadowingEntry['contents'] = [];
	private editableRecoveryLogs: ForeshadowingRecoveryLog[] = [];
	private isSubmitting = false;

	constructor(options: ForeshadowingEditModalOptions) {
		super(options.app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.plugin = options.plugin;
		this.folderPath = options.folderPath;
		this.mode = options.mode;
		this.entry = options.entry;
		this.extraTags = options.extraTags ?? [];
		this.onSubmit = options.onSubmit;

		if (this.entry) {
			this.editableContents = (this.entry.contents ?? []).map(c => ({ ...c }));
			this.editableRecoveryLogs = (this.entry.recoveryLogs ?? []).map(l => ({ ...l }));
		}
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('wn-foreshadowing-edit-modal');

		new Setting(contentEl)
			.setName(this.mode === 'create' ? t('modal.add-foreshadowing') : t('modal.edit-foreshadowing'))
			.setHeading();

		const body = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });

		if (this.mode === 'create') {
			body.createEl('p', {
				text: t('modal.add-foreshadowing-hint'),
				cls: 'setting-item-description wn-foreshadowing-edit-hint'
			});
		}

		// 1. 伏笔说明（必填）
		new Setting(body)
			.setName(t('modal.supplementary-note'))
			.setDesc(t('modal.supplementary-note-desc'));

		this.descriptionEl = body.createEl('textarea', {
			cls: 'wn-foreshadowing-description webnovel-modal-textarea',
			placeholder: t('modal.supplementary-note-placeholder')
		});
		this.descriptionEl.value = this.entry?.description ?? '';
		this.descriptionEl.addEventListener('input', () => {
			this.descriptionEl.removeClass('wn-border-error');
		});

		// 2. 标签（可选）
		this.tagsEl = renderForeshadowingTagInput(body, this.plugin, this.extraTags, this.entry?.tags);

		// 4. 预计回收位置（可选）
		new Setting(body)
			.setName(t('foreshadowing.expected-recovery'))
			.setDesc(t('foreshadowing.expected-recovery-desc'));

		this.expectedPicker = new ForeshadowingExpectedRecoveryPicker({
			container: body,
			initialValue: this.entry?.expectedRecovery,
			timelineNodes: []
		});
		void this.loadTimelineNodes();

		// 5. 编辑模式下的正文埋设引用与回收日志维护
		if (this.mode === 'edit' && this.editableContents.length > 0) {
			this.renderEditableContentsSection(body);
		}
		if (this.mode === 'edit' && this.editableRecoveryLogs.length > 0) {
			this.renderEditableRecoveryLogsSection(body);
		}

		// 7. 按钮区
		const btnContainer = contentEl.createDiv({ cls: 'wn-base-button-container wn-modal-pinned-footer' });
		const cancelBtn = btnContainer.createEl('button', { type: 'button', text: t('common.cancel') });
		cancelBtn.onclick = () => this.close();

		const confirmBtn = btnContainer.createEl('button', {
			type: 'button',
			text: this.mode === 'create' ? t('modal.confirm-add-foreshadowing') : t('common.save'),
			cls: 'mod-cta'
		});
		confirmBtn.onclick = () => void this.submit();

		const focusWin = this.descriptionEl.ownerDocument?.defaultView ?? window;
		this.focusTimer = {
			win: focusWin,
			id: focusWin.setTimeout(() => {
				this.focusTimer = null;
				if (this.descriptionEl.isConnected !== false) {
					this.descriptionEl.focus();
				}
			}, 50)
		};

		contentEl.addEventListener('keydown', (e) => {
			if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
				e.preventDefault();
				void this.submit();
			}
		});
	}

	private loadTimelineNodes(): Promise<void> {
		return loadForeshadowingTimelineNodes(
			this.plugin,
			this.folderPath,
			this.expectedPicker,
			() => this.contentEl.isConnected
		);
	}

	private renderEditableContentsSection(container: HTMLElement): void {
		const section = container.createDiv({ cls: 'wn-foreshadowing-edit-list-section' });
		new Setting(section).setName(t('modal.foreshadowing-source-quotes'));
		const listEl = section.createDiv({ cls: 'wn-foreshadowing-edit-items' });

		const rerender = () => {
			listEl.empty();
			if (this.editableContents.length === 0) {
				section.hide();
				return;
			}
			this.editableContents.forEach((item, index) => {
				const row = listEl.createDiv({ cls: 'wn-foreshadowing-edit-item' });
				const head = row.createDiv({ cls: 'wn-foreshadowing-edit-item-head' });
				const sourceLabel = item.source
					? `[[${ChapterSorter.extractWikilinkDisplay(item.source)}]]${item.time ? ` · ${item.time}` : ''}`
					: (item.time || '');
				head.createSpan({ cls: 'wn-foreshadowing-edit-item-meta', text: sourceLabel });

				const removeBtn = head.createEl('button', {
					type: 'button',
					cls: 'clickable-icon wn-foreshadowing-edit-remove-btn',
					attr: { 'aria-label': t('common.delete') }
				});
				setIcon(removeBtn, 'trash-2');
				setTooltip(removeBtn, t('common.delete'));
				removeBtn.onclick = () => {
					this.editableContents.splice(index, 1);
					rerender();
				};

				const textInput = row.createEl('textarea', {
					cls: 'webnovel-modal-textarea wn-foreshadowing-edit-quote-input'
				});
				textInput.value = item.text;
				textInput.addEventListener('input', () => {
					item.text = textInput.value;
				});
			});
		};
		rerender();
	}

	private renderEditableRecoveryLogsSection(container: HTMLElement): void {
		const section = container.createDiv({ cls: 'wn-foreshadowing-edit-list-section' });
		new Setting(section).setName(t('foreshadowing.recovery-trail'));
		const listEl = section.createDiv({ cls: 'wn-foreshadowing-edit-items' });

		const rerender = () => {
			listEl.empty();
			if (this.editableRecoveryLogs.length === 0) {
				section.hide();
				return;
			}
			this.editableRecoveryLogs.forEach((log, index) => {
				const row = listEl.createDiv({ cls: 'wn-foreshadowing-edit-item' });
				const head = row.createDiv({ cls: 'wn-foreshadowing-edit-item-head' });
				const tagText = log.stageType === 'stage' ? t('common.tag-stage-log') : t('common.tag-final-log');
				const metaText = `${tagText} [[${ChapterSorter.extractWikilinkDisplay(log.file)}]]${log.time ? ` · ${log.time}` : ''}`;
				head.createSpan({ cls: 'wn-foreshadowing-edit-item-meta', text: metaText });

				const removeBtn = head.createEl('button', {
					type: 'button',
					cls: 'clickable-icon wn-foreshadowing-edit-remove-btn',
					attr: { 'aria-label': t('common.delete') }
				});
				setIcon(removeBtn, 'trash-2');
				setTooltip(removeBtn, t('common.delete'));
				removeBtn.onclick = () => {
					this.editableRecoveryLogs.splice(index, 1);
					rerender();
				};

				const noteInput = row.createEl('input', {
					type: 'text',
					cls: 'webnovel-modal-input',
					placeholder: t('common.stage-note-placeholder')
				});
				noteInput.value = log.note ?? '';
				noteInput.addEventListener('input', () => {
					const val = noteInput.value.trim();
					log.note = val || undefined;
				});
			});
		};
		rerender();
	}

	private async submit(): Promise<void> {
		if (this.isSubmitting) return;
		const description = this.descriptionEl.value.trim();
		if (!description) {
			this.descriptionEl.addClass('wn-border-error');
			showWarningNotice(t('modal.please-fill-note'));
			this.descriptionEl.focus();
			return;
		}

		const expectedErr = this.expectedPicker.validate();
		if (expectedErr) {
			showPluginNotice(expectedErr);
			return;
		}

		const tags = parseForeshadowingTagsInput(this.tagsEl.value);
		const status = this.mode === 'create'
			? ForeshadowingStatus.Planned
			: (this.entry?.status ?? ForeshadowingStatus.Pending);
		const expectedRecovery = this.expectedPicker.getValue();

		this.isSubmitting = true;
		try {
			const ok = await this.onSubmit({
				description,
				tags,
				status,
				expectedRecovery,
				contents: this.mode === 'edit' ? this.editableContents : undefined,
				recoveryLogs: this.mode === 'edit' ? this.editableRecoveryLogs : undefined
			});
			if (ok !== false) {
				this.close();
			}
		} finally {
			this.isSubmitting = false;
		}
	}

	onClose(): void {
		if (this.focusTimer) {
			this.focusTimer.win.clearTimeout?.(this.focusTimer.id);
			this.focusTimer = null;
		}
		this.expectedPicker?.close();
		this.contentEl.empty();
	}
}
