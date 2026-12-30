import { Modal, Setting, type App } from 'obsidian';
import { t } from '../../i18n';
import { resolveChapterTemplate, type ChapterTemplateSettings } from '../../utils/template';
import { getDestructiveButtonClass } from '../../utils/ui';

export interface NewChapterModalPlugin {
	settings: ChapterTemplateSettings;
}

export class NewChapterModal extends Modal {
	constructor(
		app: App,
		private plugin: NewChapterModalPlugin,
		private defaultPrefix: string,
		private onSubmit: (title: string, templateContent: string) => void
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading');
	}

	onOpen(): void {
		const { contentEl } = this;
		new Setting(contentEl).setHeading().setName(t('corkboard.new-chapter'));
		const inputEl = contentEl.createEl('input', { type: 'text', cls: 'wn-new-chapter-input' });
		inputEl.value = this.defaultPrefix;

		const btn = contentEl.createEl('button', { text: t('common.confirm') });
		btn.onclick = () => {
			const title = inputEl.value.trim();
			if (title) {
				resolveChapterTemplate(this.app, this.plugin.settings, (templateContent) => {
					if (templateContent === null) {
						return;
					}
					this.onSubmit(title, templateContent);
					this.close();
				});
			}
		};
		inputEl.addEventListener('keypress', (e) => {
			if (e.key === 'Enter') btn.click();
		});
		const modalWin = inputEl.ownerDocument?.defaultView ?? window;
		modalWin.setTimeout(() => {
			if (inputEl.isConnected !== false) {
				inputEl.focus();
				inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
			}
		}, 50);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class ConfirmModal extends Modal {
	constructor(app: App, private message: string, private onConfirm: () => void) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading');
	}

	onOpen(): void {
		const { contentEl } = this;
		new Setting(contentEl).setHeading().setName(t('common.warning'));
		contentEl.createEl('p', { text: this.message });
		const btnContainer = contentEl.createDiv({ cls: 'wn-base-button-container' });

		const cancelBtn = btnContainer.createEl('button', { type: 'button', text: t('common.cancel') });
		cancelBtn.onclick = () => this.close();

		const confirmBtn = btnContainer.createEl('button', {
			type: 'button',
			text: t('common.confirm'),
			cls: getDestructiveButtonClass()
		});
		confirmBtn.onclick = () => {
			this.onConfirm();
			this.close();
		};
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
