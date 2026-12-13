import { Modal, Setting, type App, type TFolder } from 'obsidian';
import { t } from '../i18n';
import {
	validateChapterBasename,
	type ChapterCascadePlan,
	type ChapterSplitCollisionResult
} from '../services/ChapterSplitter';

export class ChapterSplitCollisionModal extends Modal {
	private readonly suggestedName: string;
	private readonly folder: TFolder | null;
	private readonly reason: 'unrecognized' | 'collision';
	private readonly cascadePlan: ChapterCascadePlan | null;
	private readonly resolvePromise: (value: ChapterSplitCollisionResult | null) => void;
	private currentInput: string;
	private isResolved = false;
	private errorEl: HTMLElement | null = null;

	constructor(
		app: App,
		suggestedName: string,
		folder: TFolder | null,
		reason: 'unrecognized' | 'collision',
		resolve: (value: ChapterSplitCollisionResult | null) => void,
		cascadePlan: ChapterCascadePlan | null = null
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.suggestedName = suggestedName;
		this.folder = folder;
		this.reason = reason;
		this.cascadePlan = cascadePlan;
		this.resolvePromise = resolve;
		this.currentInput = suggestedName;
	}

	static prompt(
		app: App,
		suggestedName: string,
		folder: TFolder | null,
		reason: 'unrecognized' | 'collision'
	): Promise<string | null> {
		return this.promptResolution(app, suggestedName, folder, reason, null).then((res) =>
			res && res.action === 'rename' ? res.basename : null
		);
	}

	static promptResolution(
		app: App,
		suggestedName: string,
		folder: TFolder | null,
		reason: 'unrecognized' | 'collision',
		cascadePlan: ChapterCascadePlan | null = null
	): Promise<ChapterSplitCollisionResult | null> {
		return new Promise<ChapterSplitCollisionResult | null>((resolve) => {
			const modal = new ChapterSplitCollisionModal(app, suggestedName, folder, reason, resolve, cascadePlan);
			modal.open();
		});
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('wn-chapter-split-collision-modal');

		new Setting(contentEl)
			.setName(t('modal.split-chapter-name-title'))
			.setHeading();

		const body = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });
		const canCascade = this.reason === 'collision' && Boolean(this.cascadePlan?.canCascade && this.cascadePlan.operations.length > 0);

		new Setting(body)
			.setDesc(this.reason === 'collision'
				? t('modal.split-chapter-desc', { name: this.suggestedName })
				: t('modal.split-chapter-unrecognized-desc'));

		if (canCascade && this.cascadePlan) {
			const ops = this.cascadePlan.operations;
			const firstOp = ops[0];
			const lastOp = ops[ops.length - 1];
			const previewText = ops.length === 1
				? `${firstOp.oldBasename} → ${firstOp.newBasename}`
				: `${firstOp.oldBasename} → ${firstOp.newBasename} … ${lastOp.oldBasename} → ${lastOp.newBasename}`;

			new Setting(body)
				.setName(t('modal.split-chapter-cascade-title'))
				.setDesc(t('modal.split-chapter-cascade-desc', {
					name: this.cascadePlan.targetBaseName,
					count: ops.length,
					preview: previewText
				}))
				.addButton((btn) => {
					btn.setButtonText(t('modal.split-chapter-cascade-confirm'))
						.setCta()
						.onClick(() => {
							this.handleCascade();
						});
				});
		}

		new Setting(body)
			.setName(t('modal.split-chapter-new-name'))
			.addText((text) => {
				text.setValue(this.currentInput);
				text.setPlaceholder(t('modal.split-chapter-name-placeholder'));
				text.inputEl.focus();
				text.onChange((value) => {
					this.currentInput = value;
					if (this.errorEl) {
						this.errorEl.setText('');
					}
				});
				text.inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
					if (e.key === 'Enter' && !e.isComposing) {
						e.preventDefault();
						this.handleConfirm();
					}
				});
			});

		this.errorEl = body.createDiv({ cls: 'setting-item-description' });

		const footer = contentEl.createDiv({ cls: 'wn-modal-pinned-footer' });
		new Setting(footer)
			.addButton((btn) => {
				btn.setButtonText(t('modal.split-chapter-cancel'))
					.onClick(() => {
						this.handleCancel();
					});
			})
			.addButton((btn) => {
				btn.setButtonText(t('modal.split-chapter-confirm'));
				if (!canCascade) {
					btn.setCta();
				}
				btn.onClick(() => {
					this.handleConfirm();
				});
			});
	}

	private handleCascade(): void {
		if (!this.isResolved) {
			this.isResolved = true;
			this.resolvePromise({ action: 'cascade' });
		}
		this.close();
	}

	private handleConfirm(): void {
		const validation = validateChapterBasename(this.currentInput, this.app, this.folder);
		if (!validation.valid) {
			if (this.errorEl && validation.errorKey) {
				this.errorEl.setText(t(validation.errorKey));
			}
			return;
		}

		if (!this.isResolved) {
			this.isResolved = true;
			this.resolvePromise(validation.basename ? { action: 'rename', basename: validation.basename } : null);
		}
		this.close();
	}

	private handleCancel(): void {
		if (!this.isResolved) {
			this.isResolved = true;
			this.resolvePromise(null);
		}
		this.close();
	}

	onClose(): void {
		if (!this.isResolved) {
			this.isResolved = true;
			this.resolvePromise(null);
		}
		this.contentEl.empty();
	}
}
