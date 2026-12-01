import { DEFAULT_MANUSCRIPT_VISIBLE_STATUSES } from '../../constants';
import { t } from '../../i18n';
import { getCorkboardStatusText } from '../../i18n/data-keys';
import {
	sanitizeManuscriptVisibleStatuses,
	toggleManuscriptVisibleStatus
} from '../../services/ImmersiveManuscriptManager';
import { showPluginNotice } from '../../services/PluginNoticeService';
import type { ManuscriptChapterStatusKey } from '../../types/settings';
import { Logger } from '../../utils/Logger';

export interface ManuscriptStatusCheckboxesOptions {
	containerEl: HTMLElement;
	getVisibleStatuses: () => ManuscriptChapterStatusKey[] | undefined;
	setVisibleStatuses: (next: ManuscriptChapterStatusKey[]) => void;
	onChanged: () => void;
	saveSettings: () => Promise<void>;
	logPrefix: string;
	isActive?: () => boolean;
}

export function renderManuscriptStatusCheckboxes(options: ManuscriptStatusCheckboxesOptions): HTMLElement {
	const {
		containerEl,
		getVisibleStatuses,
		setVisibleStatuses,
		onChanged,
		saveSettings,
		logPrefix,
		isActive
	} = options;

	const statusGroupEl = containerEl.createDiv({
		cls: 'wn-manuscript-status-checkboxes'
	});
	const initialStatuses = sanitizeManuscriptVisibleStatuses(getVisibleStatuses());

	for (const status of DEFAULT_MANUSCRIPT_VISIBLE_STATUSES) {
		const labelEl = statusGroupEl.createEl('label', { cls: 'wn-manuscript-status-option' });
		const checkbox = labelEl.createEl('input', {
			type: 'checkbox',
			cls: 'wn-manuscript-status-checkbox'
		});
		checkbox.checked = initialStatuses.includes(status);
		labelEl.createSpan({ text: getCorkboardStatusText(status) });

		if (typeof checkbox.addEventListener === 'function') {
			checkbox.addEventListener('change', () => {
				if (isActive && !isActive()) return;
				const result = toggleManuscriptVisibleStatus(
					getVisibleStatuses(),
					status,
					checkbox.checked
				);
				if (result.blockedByMinOne) {
					checkbox.checked = true;
					showPluginNotice(t('immersive.manuscript-status-min-one'));
					return;
				}
				setVisibleStatuses(result.next);
				if (!result.changed) return;
				onChanged();
				void saveSettings().catch((error) => {
					Logger.error(`${logPrefix} Failed to save manuscript visible statuses:`, error);
				});
			});
		}
	}

	return statusGroupEl;
}
