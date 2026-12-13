import { setIcon, setTooltip } from 'obsidian';
import { t } from '../../../i18n';
import {
	createEvolutionStageId,
	formatScopeDisplayLabel,
	isBoundScope,
	resolveDefaultShowOnTimeline,
	type LoreEvolutionStage,
	type LoreScopeBinding
} from '../../../services/lore/LoreEvolutionModel';
import { renderLoreScopePicker, type LoreScopePickerData } from './LoreScopePicker';
import { SearchableSelect } from '../SearchableSelect';

export interface LoreEvolutionEditorOptions {
	evolutions: LoreEvolutionStage[];
	scopePickerData: LoreScopePickerData;
	attributeSuggestions: readonly string[];
	focusStageTitle?: string;
	filterQuery?: string;
	onChanged?: () => void;
}

interface AttributeStepDraft {
	id: string;
	value: string;
	removed?: boolean;
	scope?: LoreScopeBinding;
	showOnTimeline?: boolean;
	important?: boolean;
}

interface AttributeGroupDraft {
	key: string;
	steps: AttributeStepDraft[];
}

/**
 * Shared state evolution editor grouped by attribute name.
 * Each card tracks one attribute's changes across different scopes/stages.
 */
export function renderLoreEvolutionEditor(
	container: HTMLElement,
	options: LoreEvolutionEditorOptions
): void {
	const { evolutions, scopePickerData, attributeSuggestions, onChanged } = options;
	const normQuery = (options.filterQuery || '').trim().toLowerCase();

	const matchesFilter = (group: AttributeGroupDraft): boolean => {
		if (!normQuery) return true;
		// Always keep newly-added blank cards visible
		if (!group.key.trim() && group.steps.every(s => !s.value.trim())) return true;
		if (group.key.toLowerCase().includes(normQuery)) return true;
		return group.steps.some((s) => {
			if (s.value.toLowerCase().includes(normQuery)) return true;
			const scopeLabel = formatScopeDisplayLabel(s.scope);
			return scopeLabel ? scopeLabel.toLowerCase().includes(normQuery) : false;
		});
	};

	const buildGroups = (): AttributeGroupDraft[] => {
		const groups: AttributeGroupDraft[] = [];
		const byKey = new Map<string, AttributeGroupDraft>();

		for (const stage of evolutions) {
			if (stage.attributes.length === 0) {
				groups.push({
					key: '',
					steps: [{
						id: stage.id,
						value: '',
						scope: stage.scope,
						showOnTimeline: stage.showOnTimeline,
						important: stage.important
					}]
				});
				continue;
			}
			for (const attr of stage.attributes) {
				const cleanKey = attr.key.trim();
				const step: AttributeStepDraft = {
					id: createEvolutionStageId(),
					value: attr.value,
					removed: attr.removed,
					scope: stage.scope,
					showOnTimeline: stage.showOnTimeline,
					important: stage.important
				};
				if (cleanKey) {
					const norm = cleanKey.toLowerCase();
					let group = byKey.get(norm);
					if (!group) {
						group = { key: cleanKey, steps: [] };
						byKey.set(norm, group);
						groups.push(group);
					}
					group.steps.push(step);
				} else {
					groups.push({ key: '', steps: [step] });
				}
			}
		}
		return groups;
	};

	const syncToEvolutions = (groups: AttributeGroupDraft[]) => {
		const nextStages: LoreEvolutionStage[] = [];
		for (const group of groups) {
			for (const step of group.steps) {
				nextStages.push({
					id: step.id,
					title: '',
					...(step.scope ? { scope: step.scope } : {}),
					...(step.showOnTimeline !== undefined ? { showOnTimeline: step.showOnTimeline } : {}),
					...(step.important ? { important: true } : {}),
					attributes: [{
						key: group.key,
						value: step.value,
						...(step.removed ? { removed: true } : {})
					}]
				});
			}
		}
		evolutions.splice(0, evolutions.length, ...nextStages);
		onChanged?.();
	};

	const render = () => {
		container.empty();
		const groups = buildGroups();
		onChanged?.();

		if (groups.length === 0) {
			container.createDiv({
				cls: 'wn-lore-empty-hint',
				text: t('modal.lore-evolution-empty')
			});
			return;
		}

		const promoteGroupToLatest = (targetGroup: AttributeGroupDraft) => {
			const idx = groups.indexOf(targetGroup);
			if (idx !== -1 && idx !== groups.length - 1) {
				groups.splice(idx, 1);
				groups.push(targetGroup);
			}
		};

		// Render newest-added / most-recently-edited attribute groups at the top while keeping `groups` in document order
		let renderedCount = 0;
		for (let groupIdx = groups.length - 1; groupIdx >= 0; groupIdx--) {
			const group = groups[groupIdx];
			if (!matchesFilter(group)) continue;
			renderedCount += 1;
			const groupCard = container.createDiv({ cls: 'wn-lore-evolution-stage-card wn-lore-group-card' });

			// Group header: Attribute key input + delete entire attribute group
			const headerEl = groupCard.createDiv({ cls: 'wn-lore-group-header' });
			headerEl.createSpan({
				cls: 'wn-lore-group-label',
				text: t('modal.lore-evolution-attr-label')
			});
			new SearchableSelect({
				container: headerEl,
				cls: 'wn-lore-evolution-attr-group-select',
				inputCls: 'wn-lore-evolution-attr-group-key',
				ariaLabel: t('modal.lore-evolution-attr-label'),
				placeholder: t('modal.lore-evolution-attr-key-placeholder'),
				options: attributeSuggestions.map(key => ({ value: key, label: key })),
				value: group.key,
				allowCustomValue: true,
				onChange: (value) => {
					group.key = value;
					promoteGroupToLatest(group);
					syncToEvolutions(groups);
				}
			});

			const delGroupBtn = headerEl.createEl('button', {
				cls: 'wn-lore-evolution-icon-btn is-danger',
				text: '✕'
			});
			delGroupBtn.setAttr('type', 'button');
			delGroupBtn.setAttr('aria-label', t('modal.lore-evolution-delete-stage'));
			setTooltip(delGroupBtn, t('modal.lore-evolution-delete-stage'));
			delGroupBtn.addEventListener('click', () => {
				const curIdx = groups.indexOf(group);
				if (curIdx !== -1) groups.splice(curIdx, 1);
				syncToEvolutions(groups);
				render();
			});

			// Steps list for this attribute
			const stepsWrap = groupCard.createDiv({ cls: 'wn-lore-group-steps' });
			const addStepBtn = groupCard.createEl('button', {
				cls: 'wn-lore-evolution-add-attr-btn',
				text: `+ ${t('modal.lore-evolution-add-change')}`
			});
			addStepBtn.setAttr('type', 'button');

			group.steps.forEach((step, stepIdx) => {
				const stepEl = stepsWrap.createDiv({ cls: 'wn-lore-group-step' });
				stepEl.toggleClass('is-removed', Boolean(step.removed));

				const valRow = stepEl.createDiv({ cls: 'wn-lore-evolution-attr-row' });
				const valInput = valRow.createEl('input', {
					type: 'text',
					cls: 'wn-lore-evolution-attr-val',
					value: step.value,
					placeholder: step.removed
						? t('modal.lore-evolution-attr-cleared-placeholder')
						: t('modal.lore-evolution-attr-val-placeholder')
				});
				valInput.disabled = Boolean(step.removed);
				valInput.addEventListener('input', () => {
					step.value = valInput.value;
					promoteGroupToLatest(group);
					syncToEvolutions(groups);
				});

				if (group.steps.length > 1) {
					const moveUpBtn = valRow.createEl('button', { cls: 'wn-lore-evolution-icon-btn' });
					moveUpBtn.setAttr('type', 'button');
					moveUpBtn.disabled = stepIdx === 0;
					setIcon(moveUpBtn, 'arrow-up');
					moveUpBtn.setAttr('aria-label', t('modal.lore-evolution-move-up'));
					setTooltip(moveUpBtn, t('modal.lore-evolution-move-up'));
					moveUpBtn.addEventListener('click', () => {
						if (stepIdx <= 0) return;
						const [moved] = group.steps.splice(stepIdx, 1);
						group.steps.splice(stepIdx - 1, 0, moved);
						promoteGroupToLatest(group);
						syncToEvolutions(groups);
						render();
					});

					const moveDownBtn = valRow.createEl('button', { cls: 'wn-lore-evolution-icon-btn' });
					moveDownBtn.setAttr('type', 'button');
					moveDownBtn.disabled = stepIdx === group.steps.length - 1;
					setIcon(moveDownBtn, 'arrow-down');
					moveDownBtn.setAttr('aria-label', t('modal.lore-evolution-move-down'));
					setTooltip(moveDownBtn, t('modal.lore-evolution-move-down'));
					moveDownBtn.addEventListener('click', () => {
						if (stepIdx >= group.steps.length - 1) return;
						const [moved] = group.steps.splice(stepIdx, 1);
						group.steps.splice(stepIdx + 1, 0, moved);
						promoteGroupToLatest(group);
						syncToEvolutions(groups);
						render();
					});

					const delStepBtn = valRow.createEl('button', {
						cls: 'wn-lore-relation-remove-btn',
						text: '✕'
					});
					delStepBtn.setAttr('type', 'button');
					delStepBtn.setAttr('aria-label', t('modal.lore-evolution-remove-attr'));
					setTooltip(delStepBtn, t('modal.lore-evolution-remove-attr'));
					delStepBtn.addEventListener('click', () => {
						group.steps.splice(stepIdx, 1);
						promoteGroupToLatest(group);
						syncToEvolutions(groups);
						render();
					});
				}

				const scopeRowEl = stepEl.createDiv({ cls: 'wn-lore-evolution-scope-row' });

				const timelineToggleRow = stepEl.createDiv({ cls: 'wn-lore-timeline-toggle-row' });
				const timelineLabelEl = timelineToggleRow.createEl('label', { cls: 'wn-lore-timeline-toggle' });
				const timelineCheckbox = timelineLabelEl.createEl('input', { type: 'checkbox' });
				timelineLabelEl.createSpan({ text: t('modal.lore-show-on-timeline') });

				const syncTimelineToggle = () => {
					if (!isBoundScope(step.scope)) {
						timelineToggleRow.hide();
						return;
					}
					timelineToggleRow.show();
					timelineCheckbox.checked = resolveDefaultShowOnTimeline(step.scope, step.showOnTimeline);
				};

				timelineCheckbox.addEventListener('change', () => {
					step.showOnTimeline = timelineCheckbox.checked;
					promoteGroupToLatest(group);
					syncToEvolutions(groups);
				});

				syncTimelineToggle();

				renderLoreScopePicker(scopeRowEl, step.scope, scopePickerData, {
					globalLabel: t('modal.lore-scope-global'),
					fieldLabel: t('modal.lore-scope-label'),
					onChange: (nextScope) => {
						step.scope = nextScope;
						if (!isBoundScope(nextScope)) {
							step.showOnTimeline = undefined;
						}
						syncTimelineToggle();
						promoteGroupToLatest(group);
						syncToEvolutions(groups);
					}
				});
			});

			addStepBtn.addEventListener('click', () => {
				group.steps.push({
					id: createEvolutionStageId(),
					value: ''
				});
				promoteGroupToLatest(group);
				syncToEvolutions(groups);
				render();
			});
		}

		if (renderedCount === 0 && normQuery) {
			container.createDiv({
				cls: 'wn-lore-empty-hint',
				text: t('modal.lore-filter-empty')
			});
		}
	};

	render();
}
