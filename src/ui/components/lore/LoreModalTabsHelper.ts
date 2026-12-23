import { Setting, setIcon } from 'obsidian';
import { t } from '../../../i18n';
import {
	createEvolutionStageId,
	type LoreEvolutionStage,
	type LoreRelationItem
} from '../../../services/lore/LoreEvolutionModel';
import type { LoreEditTabId } from '../../LoreEditModal';
import { promoteEditedEvolutionGroups, renderLoreEvolutionEditor } from './LoreEvolutionEditor';
import { promoteEditedRelationGroups, renderLoreRelationsEditor } from './LoreRelationsEditor';
import type { LoreScopePickerData } from './LoreScopePicker';

export interface LoreModalTabsShell {
	panelsWrap: HTMLElement;
	basePanel: HTMLElement;
	relationsPanel: HTMLElement;
	evolutionPanel: HTMLElement;
	refreshTabLabels: () => void;
	setActiveTab: (tabId: LoreEditTabId) => void;
}

/**
 * 构建设定新建/编辑弹窗共用的三标签页骨架与切换逻辑
 */
export function createLoreModalTabsShell(
	contentEl: HTMLElement,
	options: {
		getRelationsCount: () => number;
		getEvolutionsCount: () => number;
		onTabChange: (tabId: LoreEditTabId) => void;
	}
): LoreModalTabsShell {
	const tabsBar = contentEl.createDiv({ cls: 'wn-lore-edit-tabs' });
	const tabButtons = new Map<LoreEditTabId, HTMLButtonElement>();
	const tabPanels = new Map<LoreEditTabId, HTMLElement>();

	const relCountBadge = () => {
		const count = options.getRelationsCount();
		return count > 0 ? ` (${count})` : '';
	};
	const evoCountBadge = () => {
		const count = options.getEvolutionsCount();
		return count > 0 ? ` (${count})` : '';
	};

	const refreshTabLabels = () => {
		const relBtn = tabButtons.get('relations');
		if (relBtn) relBtn.textContent = `${t('modal.lore-tab-relations')}${relCountBadge()}`;
		const evoBtn = tabButtons.get('evolution');
		if (evoBtn) evoBtn.textContent = `${t('modal.lore-tab-evolution')}${evoCountBadge()}`;
	};

	const setActiveTab = (tabId: LoreEditTabId) => {
		options.onTabChange(tabId);
		for (const [id, btn] of tabButtons.entries()) {
			btn.toggleClass('is-active', id === tabId);
			btn.setAttr('aria-selected', id === tabId ? 'true' : 'false');
		}
		for (const [id, panel] of tabPanels.entries()) {
			panel.toggleClass('is-active', id === tabId);
			if (id === tabId) panel.show();
			else panel.hide();
		}
	};

	const tabDefs: Array<{ id: LoreEditTabId; label: string }> = [
		{ id: 'base', label: t('modal.lore-tab-base') },
		{ id: 'evolution', label: `${t('modal.lore-tab-evolution')}${evoCountBadge()}` },
		{ id: 'relations', label: `${t('modal.lore-tab-relations')}${relCountBadge()}` }
	];

	for (const def of tabDefs) {
		const btn = tabsBar.createEl('button', {
			cls: 'wn-lore-edit-tab-btn',
			text: def.label
		});
		btn.setAttr('type', 'button');
		btn.setAttr('role', 'tab');
		btn.addEventListener('click', () => setActiveTab(def.id));
		tabButtons.set(def.id, btn);
	}

	const panelsWrap = contentEl.createDiv({ cls: 'wn-lore-edit-panels' });
	const basePanel = panelsWrap.createDiv({ cls: 'wn-lore-edit-panel' });
	const relationsPanel = panelsWrap.createDiv({ cls: 'wn-lore-edit-panel' });
	const evolutionPanel = panelsWrap.createDiv({ cls: 'wn-lore-edit-panel' });
	tabPanels.set('base', basePanel);
	tabPanels.set('relations', relationsPanel);
	tabPanels.set('evolution', evolutionPanel);

	return {
		panelsWrap,
		basePanel,
		relationsPanel,
		evolutionPanel,
		refreshTabLabels,
		setActiveTab
	};
}

function createLorePanelSearchBar(
	parent: HTMLElement,
	placeholder: string,
	onInput: (query: string) => void
): void {
	const row = parent.createDiv({ cls: 'wn-lore-panel-search-row' });
	const iconEl = row.createSpan({ cls: 'wn-lore-panel-search-icon' });
	iconEl.setAttr('aria-hidden', 'true');
	setIcon(iconEl, 'search');
	const inputEl = row.createEl('input', {
		type: 'search',
		cls: 'wn-lore-panel-search-input',
		placeholder
	});
	const clearBtn = row.createEl('button', {
		type: 'button',
		cls: 'wn-lore-panel-search-clear',
		text: '✕'
	});
	clearBtn.setAttr('aria-label', t('common.clear'));
	clearBtn.hide();
	const emit = () => {
		if (inputEl.value) clearBtn.show();
		else clearBtn.hide();
		onInput(inputEl.value);
	};
	inputEl.addEventListener('input', emit);
	clearBtn.addEventListener('click', () => {
		inputEl.value = '';
		emit();
		inputEl.focus();
	});
}

/**
 * 渲染设定弹窗的关系与状态演变标签页内容，并返回刷新演变列表的回调
 */
export function renderLoreModalRelationsAndEvolutionTabs(options: {
	relationsPanel: HTMLElement;
	evolutionPanel: HTMLElement;
	panelsWrap: HTMLElement;
	relations: LoreRelationItem[];
	evolutions: LoreEvolutionStage[];
	existingLoreNames: string[];
	scopePickerData: LoreScopePickerData;
	getAttributeSuggestions: () => string[];
	focusStageTitle?: string;
	onChanged: () => void;
}): { refreshEvolutionList: () => void; applyRecentEditOrder: () => void } {
	const editedRelationTargets: string[] = [];
	const editedEvolutionKeys: string[] = [];
	const recordEditedKey = (list: string[], nextKey: string, prevKey?: string) => {
		const prevNorm = (prevKey || '').trim().toLowerCase();
		const nextNorm = nextKey.trim().toLowerCase();
		if (prevNorm && prevNorm !== nextNorm) {
			const prevIdx = list.indexOf(prevNorm);
			if (prevIdx !== -1) list.splice(prevIdx, 1);
		}
		if (!nextNorm) return;
		const existingIdx = list.indexOf(nextNorm);
		if (existingIdx !== -1) list.splice(existingIdx, 1);
		list.push(nextNorm);
	};

	let relationsFilterQuery = '';
	const relationsStickyHeader = options.relationsPanel.createDiv({ cls: 'wn-lore-panel-sticky-header' });
	const relationSectionSetting = new Setting(relationsStickyHeader)
		.setName(t('modal.lore-relations'))
		.setDesc(t('modal.lore-relations-desc'));

	const relationsListContainer = options.relationsPanel.createDiv({ cls: 'wn-lore-relations-container' });

	const renderRelationsList = () => {
		renderLoreRelationsEditor(relationsListContainer, {
			relations: options.relations,
			existingLoreNames: options.existingLoreNames,
			scopePickerData: options.scopePickerData,
			showEmptyHint: true,
			filterQuery: relationsFilterQuery,
			onChanged: options.onChanged,
			onGroupEdited: (targetKey, prevTargetKey) => {
				recordEditedKey(editedRelationTargets, targetKey, prevTargetKey);
			}
		});
	};

	relationSectionSetting.addButton(btn => btn
		.setButtonText(t('modal.lore-add-relation'))
		.onClick(() => {
			options.relations.push({ label: '', target: '' });
			renderRelationsList();
			options.panelsWrap.scrollTop = 0;
		}));

	createLorePanelSearchBar(
		relationsStickyHeader,
		t('modal.lore-relations-search-placeholder'),
		(q) => {
			relationsFilterQuery = q;
			renderRelationsList();
		}
	);

	renderRelationsList();

	let evolutionFilterQuery = '';
	const evolutionStickyHeader = options.evolutionPanel.createDiv({ cls: 'wn-lore-panel-sticky-header' });
	const evolutionSectionSetting = new Setting(evolutionStickyHeader)
		.setName(t('modal.lore-evolution-heading'))
		.setDesc(t('modal.lore-evolution-desc'));

	const evolutionListContainer = options.evolutionPanel.createDiv({ cls: 'wn-lore-evolution-list' });

	const renderEvolutionList = () => {
		renderLoreEvolutionEditor(evolutionListContainer, {
			evolutions: options.evolutions,
			scopePickerData: options.scopePickerData,
			attributeSuggestions: options.getAttributeSuggestions(),
			focusStageTitle: options.focusStageTitle,
			filterQuery: evolutionFilterQuery,
			onChanged: options.onChanged,
			onGroupEdited: (groupKey, prevGroupKey) => {
				recordEditedKey(editedEvolutionKeys, groupKey, prevGroupKey);
			}
		});
	};

	evolutionSectionSetting.addButton(btn => btn
		.setButtonText(t('modal.lore-evolution-add-stage'))
		.onClick(() => {
			options.evolutions.push({
				id: createEvolutionStageId(),
				title: '',
				attributes: [{ key: '', value: '' }]
			});
			renderEvolutionList();
			options.panelsWrap.scrollTop = 0;
		}));

	createLorePanelSearchBar(
		evolutionStickyHeader,
		t('modal.lore-evolution-search-placeholder'),
		(q) => {
			evolutionFilterQuery = q;
			renderEvolutionList();
		}
	);

	renderEvolutionList();

	const applyRecentEditOrder = () => {
		promoteEditedRelationGroups(options.relations, editedRelationTargets);
		promoteEditedEvolutionGroups(options.evolutions, editedEvolutionKeys);
	};

	return { refreshEvolutionList: renderEvolutionList, applyRecentEditOrder };
}
