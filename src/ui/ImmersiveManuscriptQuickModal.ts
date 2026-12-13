import type { App } from 'obsidian';
import { Modal, Setting } from 'obsidian';
import { DEFAULT_MANUSCRIPT_VISIBLE_STATUSES } from '../constants';
import { t } from '../i18n';
import { getCorkboardStatusText } from '../i18n/data-keys';
import {
	sanitizeManuscriptVisibleStatuses,
	toggleManuscriptVisibleStatus
} from '../services/ImmersiveManuscriptManager';
import { showPluginNotice } from '../services/PluginNoticeService';
import type { ImmersiveModeSettings } from '../types/settings';
import { Logger } from '../utils/Logger';

export interface ImmersiveManuscriptQuickPlugin {
	settings: {
		immersive: Pick<ImmersiveModeSettings, 'manuscriptModeEnabled' | 'manuscriptVisibleStatuses'>;
	};
	saveSettings(): Promise<void>;
}

export interface ImmersiveManuscriptQuickModalOptions {
	onFilterChanged?: () => void;
	onClose?: () => void;
}

/**
 * 沉浸模式原稿快捷筛选 Modal
 * 由沉浸顶栏原稿模式齿轮按钮唤起，按章节状态快捷勾选原稿模式下显示的章节
 */
export class ImmersiveManuscriptQuickModal extends Modal {
	constructor(
		app: App,
		private plugin: ImmersiveManuscriptQuickPlugin,
		private options?: ImmersiveManuscriptQuickModalOptions
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading');
	}

	onOpen(): void {
		this.containerEl.addClass('wn-corner-modal-container');
		this.modalEl.addClass('wn-corner-modal');
		this.modalEl.addClass('wn-immersive-manuscript-modal');

		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl)
			.setName(t('immersive.manuscript-quick-title'))
			.setDesc(t('setting.immersive-manuscript-visible-statuses-desc'))
			.setHeading();

		const immersive = this.plugin.settings.immersive;
		const visibleStatuses = sanitizeManuscriptVisibleStatuses(immersive.manuscriptVisibleStatuses);

		for (const status of DEFAULT_MANUSCRIPT_VISIBLE_STATUSES) {
			new Setting(contentEl)
				.setName(getCorkboardStatusText(status))
				.addToggle(toggle => {
					toggle
						.setValue(visibleStatuses.includes(status))
						.onChange(async (value) => {
							const result = toggleManuscriptVisibleStatus(
								immersive.manuscriptVisibleStatuses,
								status,
								value
							);
							if (result.blockedByMinOne) {
								toggle.setValue(true);
								showPluginNotice(t('immersive.manuscript-status-min-one'));
								return;
							}
							immersive.manuscriptVisibleStatuses = result.next;
							if (!result.changed) return;

							this.options?.onFilterChanged?.();
							try {
								await this.plugin.saveSettings();
							} catch (error) {
								Logger.error('[ImmersiveManuscriptQuickModal] Failed to save settings:', error);
							}
						});
				});
		}
	}

	onClose(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.options?.onClose?.();
	}
}
