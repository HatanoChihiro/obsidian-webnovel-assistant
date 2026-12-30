import { setIcon, setTooltip } from 'obsidian';
import { t } from '../../../i18n';
import {
	formatScopeDisplayLabel,
	isBoundScope,
	resolveDefaultShowOnTimeline,
	type LoreRelationItem
} from '../../../services/lore/LoreEvolutionModel';
import { renderLoreScopePicker, type LoreScopePickerData } from './LoreScopePicker';
import { SearchableSelect } from '../SearchableSelect';

export interface LoreRelationsEditorOptions {
	relations: LoreRelationItem[];
	existingLoreNames: string[];
	scopePickerData: LoreScopePickerData;
	showEmptyHint?: boolean;
	filterQuery?: string;
	onChanged?: () => void;
	onGroupEdited?: (targetKey: string, previousTargetKey?: string) => void;
}

/**
 * Moves relation target groups edited during the current session to the end of `relations`
 * (which renders at the top on next open) in their most-recent-edit order.
 */
export function promoteEditedRelationGroups(
	relations: LoreRelationItem[],
	editedTargets: readonly string[]
): void {
	if (editedTargets.length === 0 || relations.length <= 1) return;

	const groups: Array<{ normTarget: string; items: LoreRelationItem[] }> = [];
	const byTarget = new Map<string, { normTarget: string; items: LoreRelationItem[] }>();

	for (const rel of relations) {
		const normTarget = rel.target.trim().toLowerCase();
		if (normTarget) {
			let group = byTarget.get(normTarget);
			if (!group) {
				group = { normTarget, items: [] };
				byTarget.set(normTarget, group);
				groups.push(group);
			}
			group.items.push(rel);
		} else {
			groups.push({ normTarget: '', items: [rel] });
		}
	}

	let changed = false;
	for (const rawTarget of editedTargets) {
		const normTarget = rawTarget.trim().toLowerCase();
		if (!normTarget) continue;
		const group = byTarget.get(normTarget);
		if (!group) continue;
		const idx = groups.indexOf(group);
		if (idx !== -1 && idx !== groups.length - 1) {
			groups.splice(idx, 1);
			groups.push(group);
			changed = true;
		}
	}

	if (!changed) return;
	const reorderedItems: LoreRelationItem[] = [];
	for (const group of groups) {
		reorderedItems.push(...group.items);
	}
	relations.splice(0, relations.length, ...reorderedItems);
}

interface RelationTargetGroup {
	id: string;
	target: string;
	items: LoreRelationItem[];
}

/**
 * Shared relation editor grouped by target lore entry.
 * Each card represents one related lore target and its 1..N relation changes across scopes.
 */
export function renderLoreRelationsEditor(
	container: HTMLElement,
	options: LoreRelationsEditorOptions
): void {
	const { relations, existingLoreNames, scopePickerData, showEmptyHint, onChanged, onGroupEdited } = options;
	const normQuery = (options.filterQuery || '').trim().toLowerCase();

	const matchesFilter = (group: RelationTargetGroup): boolean => {
		if (!normQuery) return true;
		// Always keep newly-added blank cards visible
		if (!group.target.trim() && group.items.every(it => !it.label.trim())) return true;
		if (group.target.toLowerCase().includes(normQuery)) return true;
		return group.items.some((it) => {
			if (it.label.toLowerCase().includes(normQuery)) return true;
			const scopeLabel = formatScopeDisplayLabel(it.scope);
			if (scopeLabel && scopeLabel.toLowerCase().includes(normQuery)) return true;
			const removedLabel = formatScopeDisplayLabel(it.removedAt);
			return removedLabel ? removedLabel.toLowerCase().includes(normQuery) : false;
		});
	};

	// Build grouped view from flat `relations` array
	const buildGroups = (): RelationTargetGroup[] => {
		const groups: RelationTargetGroup[] = [];
		const byTarget = new Map<string, RelationTargetGroup>();
		let emptySeq = 0;

		for (const rel of relations) {
			const cleanTarget = rel.target.trim();
			if (cleanTarget) {
				const norm = cleanTarget.toLowerCase();
				let group = byTarget.get(norm);
				if (!group) {
					group = { id: `t:${norm}`, target: cleanTarget, items: [] };
					byTarget.set(norm, group);
					groups.push(group);
				}
				group.items.push(rel);
			} else {
				emptySeq += 1;
				groups.push({ id: `empty:${emptySeq}`, target: '', items: [rel] });
			}
		}
		return groups;
	};

	const syncToFlatArray = (groups: RelationTargetGroup[]) => {
		const flattened: LoreRelationItem[] = [];
		for (const g of groups) {
			for (const item of g.items) {
				item.target = g.target;
				flattened.push(item);
			}
		}
		relations.splice(0, relations.length, ...flattened);
		onChanged?.();
	};

	const render = (focusItem?: LoreRelationItem) => {
		container.empty();
		const groups = buildGroups();
		onChanged?.();

		if (groups.length === 0) {
			if (showEmptyHint) {
				container.createDiv({
					cls: 'wn-lore-empty-hint',
					text: t('modal.lore-relations-empty')
				});
			}
			return;
		}

		// Render newest-added target groups at the top while keeping `groups` in document order
		let renderedCount = 0;
		const focusTarget: { input: HTMLInputElement | null } = { input: null };
		for (let groupIdx = groups.length - 1; groupIdx >= 0; groupIdx--) {
			const group = groups[groupIdx];
			if (!matchesFilter(group)) continue;
			renderedCount += 1;
			const cardEl = container.createDiv({ cls: 'wn-lore-relation-card wn-lore-group-card' });

			// Card header: Target lore picker + delete entire target group
			const headerEl = cardEl.createDiv({ cls: 'wn-lore-group-header' });
			headerEl.createSpan({
				cls: 'wn-lore-group-label',
				text: t('modal.lore-relation-target-label')
			});

			const targetWrapperEl = headerEl.createDiv({ cls: 'wn-lore-relation-target-wrapper' });
			new SearchableSelect({
				container: targetWrapperEl,
				cls: 'wn-lore-relation-target-select',
				inputCls: 'wn-lore-relation-target-input',
				ariaLabel: t('modal.lore-relation-target-label'),
				placeholder: existingLoreNames.length > 0
					? t('modal.search-or-input-lore')
					: t('modal.lore-relation-target-placeholder'),
				noMatchText: t('timeline.no-matching-lore'),
				options: existingLoreNames.map(name => ({ value: name, label: name })),
				value: group.target,
				allowCustomValue: true,
				onChange: (value) => {
					const prevTarget = group.target;
					group.target = value;
					onGroupEdited?.(value, prevTarget);
					syncToFlatArray(groups);
				}
			});

			const delGroupBtn = headerEl.createEl('button', {
				cls: 'wn-lore-relation-remove-btn',
				text: '✕'
			});
			delGroupBtn.setAttr('type', 'button');
			delGroupBtn.setAttr('aria-label', t('modal.lore-remove-relation'));
			setTooltip(delGroupBtn, t('modal.lore-remove-relation'));
			delGroupBtn.addEventListener('click', (e) => {
				e.preventDefault();
				const curIdx = groups.indexOf(group);
				if (curIdx !== -1) groups.splice(curIdx, 1);
				syncToFlatArray(groups);
				render();
			});

			// Steps list for this target
			const stepsWrap = cardEl.createDiv({ cls: 'wn-lore-group-steps' });
			const addStepBtn = cardEl.createEl('button', {
				cls: 'wn-lore-evolution-add-attr-btn',
				text: `+ ${t('modal.lore-relation-add-change')}`
			});
			addStepBtn.setAttr('type', 'button');

			group.items.forEach((rel, stepIdx) => {
				const stepEl = stepsWrap.createDiv({ cls: 'wn-lore-group-step' });
				stepEl.toggleClass('is-removed', Boolean(rel.removed));

				const rowEl = stepEl.createDiv({ cls: 'wn-lore-relation-row' });

				const labelInputEl = rowEl.createEl('input', {
					type: 'text',
					cls: 'wn-lore-relation-label-input',
					value: rel.label,
					placeholder: t('modal.lore-relation-label-placeholder')
				});
				if (focusItem && rel === focusItem) {
					focusTarget.input = labelInputEl;
				}
				labelInputEl.addEventListener('input', (e) => {
					rel.label = (e.target as HTMLInputElement).value;
					onGroupEdited?.(group.target);
					syncToFlatArray(groups);
				});

				// 双向关系开关按钮
				const biBtn = rowEl.createEl('button', {
					cls: 'wn-lore-relation-bi-btn'
				});
				biBtn.setAttr('type', 'button');
				setIcon(biBtn, 'arrow-left-right');
				biBtn.setAttr('aria-label', t('modal.lore-relation-bidirectional'));
				setTooltip(biBtn, t('modal.lore-relation-bidirectional-tooltip'));
				const syncBiState = () => {
					const active = Boolean(rel.bidirectional);
					biBtn.toggleClass('is-active', active);
					biBtn.setAttr('aria-pressed', active ? 'true' : 'false');
				};
				syncBiState();
				biBtn.addEventListener('click', (e) => {
					e.preventDefault();
					if (rel.bidirectional) {
						delete rel.bidirectional;
					} else {
						rel.bidirectional = true;
					}
					syncBiState();
					onGroupEdited?.(group.target);
					syncToFlatArray(groups);
				});

				// 解除关系按钮（删除线标记）
				const strikeBtn = rowEl.createEl('button', {
					cls: 'wn-lore-relation-strike-btn'
				});
				strikeBtn.setAttr('type', 'button');

				if (group.items.length > 1) {
					const removeStepBtn = rowEl.createEl('button', {
						cls: 'wn-lore-relation-remove-btn',
						text: '✕'
					});
					removeStepBtn.setAttr('type', 'button');
					removeStepBtn.setAttr('aria-label', t('modal.lore-remove-relation'));
					setTooltip(removeStepBtn, t('modal.lore-remove-relation'));
					removeStepBtn.addEventListener('click', (e) => {
						e.preventDefault();
						group.items.splice(stepIdx, 1);
						onGroupEdited?.(group.target);
						syncToFlatArray(groups);
						render();
					});
				}

				const scopeRowEl = stepEl.createDiv({ cls: 'wn-lore-relation-scope-row' });
				const timelineToggleRow = stepEl.createDiv({ cls: 'wn-lore-timeline-toggle-row' });
				const timelineLabelEl = timelineToggleRow.createEl('label', { cls: 'wn-lore-timeline-toggle' });
				const timelineCheckbox = timelineLabelEl.createEl('input', { type: 'checkbox' });
				timelineLabelEl.createSpan({ text: t('modal.lore-show-on-timeline') });

				const removedAtRowEl = stepEl.createDiv({ cls: 'wn-lore-relation-removed-at-row' });
				const removedTimelineToggleRow = stepEl.createDiv({ cls: 'wn-lore-timeline-toggle-row' });
				const removedTimelineLabelEl = removedTimelineToggleRow.createEl('label', { cls: 'wn-lore-timeline-toggle' });
				const removedTimelineCheckbox = removedTimelineLabelEl.createEl('input', { type: 'checkbox' });
				removedTimelineLabelEl.createSpan({ text: t('modal.lore-show-on-timeline') });

				const syncTimelineToggle = () => {
					if (!isBoundScope(rel.scope)) {
						timelineToggleRow.hide();
						return;
					}
					timelineToggleRow.show();
					timelineCheckbox.checked = resolveDefaultShowOnTimeline(rel.scope, rel.showOnTimeline);
				};

				const syncRemovedTimelineToggle = () => {
					if (!rel.removed || !isBoundScope(rel.removedAt)) {
						removedTimelineToggleRow.hide();
						return;
					}
					removedTimelineToggleRow.show();
					removedTimelineCheckbox.checked = resolveDefaultShowOnTimeline(rel.removedAt, rel.showRemovedOnTimeline);
				};

				timelineCheckbox.addEventListener('change', () => {
					rel.showOnTimeline = timelineCheckbox.checked;
					onGroupEdited?.(group.target);
					syncToFlatArray(groups);
				});

				removedTimelineCheckbox.addEventListener('change', () => {
					rel.showRemovedOnTimeline = removedTimelineCheckbox.checked;
					onGroupEdited?.(group.target);
					syncToFlatArray(groups);
				});

				renderLoreScopePicker(scopeRowEl, rel.scope, scopePickerData, {
					globalLabel: t('modal.lore-scope-global'),
					fieldLabel: t('modal.lore-scope-label'),
					onChange: (nextScope) => {
						rel.scope = nextScope;
						if (!isBoundScope(nextScope)) {
							rel.showOnTimeline = undefined;
						}
						syncTimelineToggle();
						onGroupEdited?.(group.target);
						syncToFlatArray(groups);
					}
				});

				const syncRemovedState = () => {
					const active = Boolean(rel.removed);
					strikeBtn.toggleClass('is-active', active);
					stepEl.toggleClass('is-removed', active);
					strikeBtn.empty();
					setIcon(strikeBtn, 'strikethrough');
					strikeBtn.setAttr('aria-label', t('modal.lore-relation-end'));
					strikeBtn.setAttr('aria-pressed', active ? 'true' : 'false');
					setTooltip(strikeBtn, t('modal.lore-relation-end-tooltip'));

					if (active) {
						removedAtRowEl.show();
						renderLoreScopePicker(removedAtRowEl, rel.removedAt, scopePickerData, {
							globalLabel: t('modal.lore-relation-end-node-none'),
							fieldLabel: t('modal.lore-relation-end-node-label'),
							allowedKinds: ['global', 'chapter', 'volume', 'timeline'],
							onChange: (nextRemovedAt) => {
								rel.removedAt = nextRemovedAt;
								if (!isBoundScope(nextRemovedAt)) {
									rel.showRemovedOnTimeline = undefined;
								}
								syncRemovedTimelineToggle();
								onGroupEdited?.(group.target);
								syncToFlatArray(groups);
							}
						});
					} else {
						removedAtRowEl.hide();
						removedAtRowEl.empty();
						rel.showRemovedOnTimeline = undefined;
					}
					syncTimelineToggle();
					syncRemovedTimelineToggle();
				};
				syncRemovedState();

				strikeBtn.addEventListener('click', (e) => {
					e.preventDefault();
					rel.removed = !rel.removed;
					if (!rel.removed) {
						rel.removedAt = undefined;
						rel.showRemovedOnTimeline = undefined;
					}
					syncRemovedState();
					onGroupEdited?.(group.target);
					syncToFlatArray(groups);
				});
			});

			addStepBtn.addEventListener('click', (e) => {
				e.preventDefault();
				const newItem: LoreRelationItem = { label: '', target: group.target };
				group.items.push(newItem);
				onGroupEdited?.(group.target);
				syncToFlatArray(groups);
				render(newItem);
			});
		}

		if (renderedCount === 0 && normQuery) {
			container.createDiv({
				cls: 'wn-lore-empty-hint',
				text: t('modal.lore-filter-empty')
			});
		}

		focusTarget.input?.focus();
	};

	render();
}
