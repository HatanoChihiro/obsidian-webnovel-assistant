import type { App } from 'obsidian';
import { Modal, Setting } from 'obsidian';
import type { NovelMetadata } from '../types/homepage';
import { t } from '../i18n';
import { SearchableSelect } from './components/SearchableSelect';

export class NewNovelModal extends Modal {
	private onSubmit: (result: { name: string; meta: Partial<NovelMetadata> }) => void;
	private existingSeries: string[] = [];

	private novelName: string = '';
	private series: string = '';
	private synopsis: string = '';
	private genre: string = '';
	private wordGoal: string = '';

	constructor(app: App, onSubmit: (result: { name: string; meta: Partial<NovelMetadata> }) => void, existingSeries?: string[]) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.onSubmit = onSubmit;
		this.existingSeries = existingSeries || [];
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		new Setting(contentEl).setName(t('modal.new-novel')).setHeading();

		const body = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });

		new Setting(body)
			.setName(t('modal.novel-name'))
			.setDesc(t('modal.novel-name-desc'))
			.addText(text => {
				text.setPlaceholder(t('modal.novel-name-placeholder'));
				text.onChange(value => { this.novelName = value; });
				text.inputEl.focus();
			});

		const seriesSetting = new Setting(body)
			.setName(t('modal.series'))
			.setDesc(t('modal.series-desc'));

		new SearchableSelect({
			container: seriesSetting.controlEl,
			ariaLabel: t('modal.series'),
			emptyOptionLabel: t('modal.series-none'),
			placeholder: t('modal.series-placeholder'),
			allowCustomValue: true,
			options: this.existingSeries.map(s => ({ value: s, label: s })),
			value: this.series,
			onChange: (val) => {
				this.series = val.trim();
			}
		});

		new Setting(body)
			.setName(t('modal.synopsis'))
			.setDesc(t('modal.synopsis-desc'))
			.addText(text => {
				text.setPlaceholder(t('modal.synopsis-placeholder'));
				text.onChange(value => { this.synopsis = value; });
			});

		new Setting(body)
			.setName(t('modal.genre'))
			.setDesc(t('modal.genre-desc'))
			.addText(text => {
				text.setPlaceholder(t('modal.genre-placeholder'));
				text.onChange(value => { this.genre = value; });
			});

		new Setting(body)
			.setName(t('modal.total-word-goal'))
			.setDesc(t('modal.total-word-goal-desc'))
			.addText(text => {
				text.setPlaceholder(t('modal.total-word-goal-placeholder'));
				text.onChange(value => { this.wordGoal = value; });
			});

		const footer = contentEl.createDiv({ cls: 'wn-modal-pinned-footer' });
		new Setting(footer)
			.addButton(btn => btn
				.setButtonText(t('common.create'))
				.setCta()
				.onClick(() => { this.submit(); })
			);

		// Enter 键提交
		contentEl.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && this.novelName.trim()) this.submit();
		});
	}

	private submit(): void {
		if (!this.novelName.trim()) return;

		const meta: Partial<NovelMetadata> = {
			name: this.novelName.trim(),
			synopsis: this.synopsis.trim(),
			genre: this.genre.trim(),
			wordGoal: parseInt(this.wordGoal) || 0,
		};
		if (this.series.trim()) {
			meta.series = this.series.trim();
		}

		this.onSubmit({ name: this.novelName.trim(), meta });
		this.close();
	}

	onClose() {
		this.contentEl.empty();
	}
}