import { t } from '../../../i18n';
import {
	cloneExitInfo,
	isBoundScope,
	resolveDefaultShowOnTimeline,
	type LoreExitInfo
} from '../../../services/lore/LoreEvolutionModel';
import { renderLoreScopePicker, type LoreScopePickerData } from './LoreScopePicker';

export interface LoreExitEditorOptions {
	exit?: LoreExitInfo;
	scopePickerData: LoreScopePickerData;
	onChange: (nextExit: LoreExitInfo | undefined) => void;
}

/**
 * Shared "Exit" (退场) control section rendered at the bottom of the Base Profile tab
 * in both AddLoreModal and LoreEditModal.
 */
export function renderLoreExitEditor(
	container: HTMLElement,
	options: LoreExitEditorOptions
): void {
	const { scopePickerData, onChange } = options;
	let currentExit: LoreExitInfo | undefined = cloneExitInfo(options.exit);

	container.empty();
	const sectionEl = container.createDiv({ cls: 'wn-lore-exit-section' });

	const toggleRow = sectionEl.createDiv({ cls: 'wn-lore-exit-toggle-row' });
	const toggleLabel = toggleRow.createEl('label', { cls: 'wn-lore-timeline-toggle wn-lore-exit-toggle' });
	const exitCheckbox = toggleLabel.createEl('input', { type: 'checkbox' });
	exitCheckbox.checked = Boolean(currentExit?.exited);
	toggleLabel.createSpan({ text: t('modal.lore-exit-label') });

	const detailsEl = sectionEl.createDiv({ cls: 'wn-lore-exit-details' });
	const scopeRowEl = detailsEl.createDiv({ cls: 'wn-lore-exit-scope-row' });
	const timelineToggleRow = detailsEl.createDiv({ cls: 'wn-lore-timeline-toggle-row' });
	const timelineLabel = timelineToggleRow.createEl('label', { cls: 'wn-lore-timeline-toggle' });
	const timelineCheckbox = timelineLabel.createEl('input', { type: 'checkbox' });
	timelineLabel.createSpan({ text: t('modal.lore-show-on-timeline') });

	const syncTimelineToggle = () => {
		if (!currentExit?.exited || !isBoundScope(currentExit.scope)) {
			timelineToggleRow.hide();
			return;
		}
		timelineToggleRow.show();
		timelineCheckbox.checked = resolveDefaultShowOnTimeline(currentExit.scope, currentExit.showOnTimeline);
	};

	const emitChange = () => {
		onChange(currentExit?.exited ? cloneExitInfo(currentExit) : undefined);
	};

	const syncDetails = () => {
		if (!currentExit?.exited) {
			detailsEl.hide();
			scopeRowEl.empty();
			timelineToggleRow.hide();
			return;
		}
		detailsEl.show();
		renderLoreScopePicker(scopeRowEl, currentExit.scope, scopePickerData, {
			globalLabel: t('modal.lore-exit-scope-none'),
			fieldLabel: t('modal.lore-exit-scope-label'),
			allowedKinds: ['global', 'chapter', 'volume', 'timeline'],
			onChange: (nextScope) => {
				if (!currentExit) currentExit = { exited: true };
				currentExit.scope = nextScope;
				if (!isBoundScope(nextScope)) {
					currentExit.showOnTimeline = undefined;
				}
				syncTimelineToggle();
				emitChange();
			}
		});
		syncTimelineToggle();
	};

	exitCheckbox.addEventListener('change', () => {
		if (exitCheckbox.checked) {
			currentExit = currentExit ? { ...currentExit, exited: true } : { exited: true };
		} else {
			currentExit = undefined;
		}
		syncDetails();
		emitChange();
	});

	timelineCheckbox.addEventListener('change', () => {
		if (!currentExit) return;
		currentExit.showOnTimeline = timelineCheckbox.checked;
		emitChange();
	});

	syncDetails();
}
