import { showWarningNotice } from '../services/PluginNoticeService';
import type { App } from 'obsidian';
import { Modal, Setting, type ButtonComponent } from 'obsidian';
import { t } from '../i18n';
import { applyDestructiveButtonStyle } from '../utils/ui';
import { SearchableSelect } from './components/SearchableSelect';

export interface SetSeriesModalOptions {
	currentSeries: string;
	existingSeries: string[];
	onSave: (series: string) => Promise<void>;
}

export class SetSeriesModal extends Modal {
	private currentSeries: string;
	private existingSeries: string[];
	private onSave: (series: string) => Promise<void>;

	private selectedSeries: string = '';
	private isSubmitting: boolean = false;
	private clearButton: ButtonComponent | null = null;
	private cancelButton: ButtonComponent | null = null;
	private saveButton: ButtonComponent | null = null;

	constructor(app: App, options: SetSeriesModalOptions) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading');
		this.currentSeries = options.currentSeries.trim();
		this.existingSeries = options.existingSeries;
		this.onSave = options.onSave;
		this.selectedSeries = this.currentSeries;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(t('modal.manage-series-title')).setHeading();

		if (this.currentSeries) {
			const currentHint = contentEl.createDiv({ cls: 'setting-item-description' });
			currentHint.setText(t('modal.current-series', { series: this.currentSeries }));
		}

		const seriesSetting = new Setting(contentEl)
			.setName(t('modal.series'))
			.setDesc(t('modal.series-desc'));

		const seriesSelect = new SearchableSelect({
			container: seriesSetting.controlEl,
			ariaLabel: t('modal.series'),
			emptyOptionLabel: t('modal.series-none'),
			placeholder: t('modal.series-placeholder'),
			allowCustomValue: true,
			options: this.existingSeries.map(s => ({ value: s, label: s })),
			value: this.selectedSeries,
			onChange: (val) => {
				this.selectedSeries = val.trim();
			}
		});
		if (this.existingSeries.length === 0) {
			seriesSelect.focus();
		}

		// 按钮容器
		const btnSetting = new Setting(contentEl);

		if (this.currentSeries) {
			btnSetting.addButton(btn => {
				this.clearButton = btn;
				btn.setButtonText(t('modal.clear-series'))
					.then(applyDestructiveButtonStyle)
					.onClick(() => {
						void this.handleSave('');
					});
			});
		}

		btnSetting.addButton(btn => {
			this.cancelButton = btn;
			btn.setButtonText(t('common.cancel'))
				.onClick(() => this.close());
		});

		btnSetting.addButton(btn => {
			this.saveButton = btn;
			btn.setButtonText(t('modal.save'))
				.setCta()
				.onClick(() => {
					void this.handleSave(this.selectedSeries.trim());
				});
		});

		contentEl.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && !e.defaultPrevented) {
				e.preventDefault();
				void this.handleSave(this.selectedSeries.trim());
			}
		});
	}

	private async handleSave(seriesToSave: string): Promise<void> {
		if (this.isSubmitting) return;
		this.isSubmitting = true;

		if (this.saveButton) this.saveButton.setDisabled(true);
		if (this.clearButton) this.clearButton.setDisabled(true);
		if (this.cancelButton) this.cancelButton.setDisabled(true);

		try {
			await this.onSave(seriesToSave);
			this.close();
		} catch (error) {
			console.error('[SetSeriesModal] 保存作品系列失败:', error);
			showWarningNotice(t('notice.series-update-failed'));
			this.isSubmitting = false;
			if (this.saveButton) this.saveButton.setDisabled(false);
			if (this.clearButton) this.clearButton.setDisabled(false);
			if (this.cancelButton) this.cancelButton.setDisabled(false);
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}
