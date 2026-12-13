import { setIcon } from 'obsidian';
import { t } from '../../i18n';
import { normalizeWorkbenchSearchText } from '../../services/WorkbenchFilterIndex';
import { bindFilterInputEvents } from './FilterInputBinding';

export interface WorkbenchSearchBarOptions {
	container: HTMLElement;
	barCls?: string;
	matchedCount: number;
	totalCount: number;
	query: string;
	tags: readonly string[];
	placeholder: string;
	filterModeAttr?: string;
	importantOnly?: boolean;
	onToggleImportant?: () => void;
	onRenderActions?: (actionsEl: HTMLElement) => void;
	onRenderTrailing?: (barEl: HTMLElement) => void;
	onAddTag: (rawTag: string) => void;
	onRemoveTag: (index: number) => void;
	onClearAll: () => void;
	onEscapeClearTags?: () => boolean;
	onCompositionStart: () => void;
	onRefresh: (input: HTMLInputElement, immediate: boolean) => void;
	historyList?: readonly string[];
	onSelectHistory?: (item: string) => void;
	onClearHistory?: () => void | Promise<void>;
}

export function getSearchEffectiveTokens(tags: readonly string[], draft: string): string[] {
	const draftTokens = draft.trim().split(/\s+/).filter(Boolean);
	return draftTokens.length > 0 ? [...tags, ...draftTokens] : [...tags];
}

export function appendUniqueSearchTag(
	tags: readonly string[],
	rawTag: string
): { tags: string[]; added: string | null } {
	const trimmed = rawTag.trim();
	if (!trimmed) return { tags: [...tags], added: null };
	const normalized = normalizeWorkbenchSearchText(trimmed);
	if (tags.some(existing => normalizeWorkbenchSearchText(existing) === normalized)) {
		return { tags: [...tags], added: null };
	}
	return { tags: [...tags, trimmed], added: trimmed };
}

/**
 * 工作台与三大侧面板（章节一览、设定一览、伏笔追踪）共用的搜索筛选栏组件：
 * 包含匹配计数、Enter 多关键词标签输入框、清空/Esc 快捷键、可选星标/排序操作区与最近搜索历史栏。
 */
export function renderWorkbenchSearchBar(options: WorkbenchSearchBarOptions): {
	bar: HTMLElement;
	input: HTMLInputElement;
} {
	const {
		container,
		barCls,
		matchedCount,
		totalCount,
		query,
		tags,
		placeholder,
		filterModeAttr,
		importantOnly = false,
		onToggleImportant,
		onRenderActions,
		onRenderTrailing,
		onAddTag,
		onRemoveTag,
		onClearAll,
		onEscapeClearTags,
		onCompositionStart,
		onRefresh,
		historyList,
		onSelectHistory,
		onClearHistory
	} = options;

	const bar = container.createDiv(barCls ? `wn-workbench-filter-bar ${barCls}` : 'wn-workbench-filter-bar');

	bar.createSpan({
		cls: 'wn-workbench-filter-count',
		text: t('corkboard.filter-result-count', {
			matched: matchedCount.toString(),
			total: totalCount.toString()
		})
	});

	const inputWrapper = bar.createDiv('wn-workbench-filter-input-wrapper wn-workbench-filter-tag-search');
	const searchIcon = inputWrapper.createSpan('wn-workbench-filter-icon');
	setIcon(searchIcon, 'search');

	if (tags.length > 0) {
		const tagsWrapper = inputWrapper.createSpan('wn-workbench-filter-tags');
		tags.forEach((tag, index) => {
			const tagEl = tagsWrapper.createSpan('wn-workbench-filter-tag');
			tagEl.createSpan({ cls: 'wn-workbench-filter-tag-text', text: tag });
			const removeBtn = tagEl.createEl('button', {
				type: 'button',
				cls: 'clickable-icon wn-workbench-filter-tag-remove'
			});
			removeBtn.setAttr('aria-label', t('corkboard.filter-tag-remove', { keyword: tag }));
			setIcon(removeBtn, 'x');
			removeBtn.onclick = (e) => {
				e?.stopPropagation?.();
				onRemoveTag(index);
			};
		});
	}

	const input = inputWrapper.createEl('input', {
		type: 'search',
		cls: 'wn-workbench-filter-input'
	});
	input.value = query;
	input.placeholder = placeholder;
	input.setAttr('aria-label', placeholder);
	input.setAttr('autocomplete', 'off');
	if (filterModeAttr) {
		input.setAttr('data-filter-mode', filterModeAttr);
	}
	input.spellcheck = false;

	const clearButton = inputWrapper.createDiv('clickable-icon wn-workbench-filter-clear');
	clearButton.setAttr('role', 'button');
	clearButton.setAttr('tabindex', '0');
	clearButton.setAttr('aria-label', t('corkboard.filter-clear'));
	setIcon(clearButton, 'x');

	if (onToggleImportant || onRenderActions) {
		const filterActions = bar.createDiv('wn-workbench-filter-actions');
		if (onToggleImportant) {
			const importantToggle = filterActions.createEl('button', {
				cls: `clickable-icon wn-workbench-sort-toggle wn-workbench-filter-important-toggle${importantOnly ? ' is-important' : ''}`
			});
			importantToggle.type = 'button';
			importantToggle.setAttr('aria-pressed', importantOnly ? 'true' : 'false');
			importantToggle.setAttr('aria-label', t('corkboard.filter-important-only'));
			const importantIcon = importantToggle.createSpan({ cls: 'wn-card-importance-icon' });
			importantIcon.setAttr('aria-hidden', 'true');
			setIcon(importantIcon, 'star');
			importantToggle.onclick = onToggleImportant;
		}
		if (onRenderActions) {
			onRenderActions(filterActions);
		}
	}

	if (onRenderTrailing) {
		onRenderTrailing(bar);
	}

	bindFilterInputEvents({
		input,
		inputWrapper,
		clearButton,
		hasActiveTags: () => tags.length > 0,
		onEnter: (draft) => {
			const trimmed = draft.trim();
			if (trimmed) {
				onAddTag(trimmed);
			}
			input.value = '';
			onRefresh(input, true);
		},
		onClear: () => {
			onClearAll();
		},
		onEscape: () => {
			if (onEscapeClearTags) {
				return onEscapeClearTags();
			}
			return false;
		},
		onCompositionStart,
		onRefresh: (immediate) => {
			onRefresh(input, immediate);
		}
	});

	if (historyList && historyList.length > 0 && onSelectHistory && onClearHistory) {
		const historyBar = container.createDiv('wn-workbench-filter-history');
		historyBar.createSpan({
			cls: 'wn-workbench-filter-history-label',
			text: t('corkboard.filter-history-label')
		});
		const itemsContainer = historyBar.createDiv('wn-workbench-filter-history-items');
		for (const item of historyList) {
			const btn = itemsContainer.createEl('button', {
				type: 'button',
				cls: 'wn-workbench-filter-history-item',
				text: item
			});
			btn.setAttr('aria-label', item);
			btn.onclick = () => {
				onSelectHistory(item);
			};
		}
		const clearHistoryBtn = historyBar.createEl('button', {
			type: 'button',
			cls: 'wn-workbench-filter-history-clear',
			text: t('corkboard.filter-history-clear')
		});
		clearHistoryBtn.setAttr('aria-label', t('corkboard.filter-history-clear'));
		clearHistoryBtn.onclick = () => {
			void onClearHistory();
		};
	}

	return { bar, input };
}
