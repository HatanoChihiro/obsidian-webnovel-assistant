import { setIcon, setTooltip, type Component } from 'obsidian';
import { t } from '../../../i18n';
import type { LoreAppearanceSortDirection, LoreAppearanceSortKey } from '../../../services/lore/LoreAppearanceAnalyzer';
import { SingleSelectDropdown } from '../SingleSelectDropdown';

export interface LoreSortOption<K extends string = string> {
	key: K;
	labelKey: string;
	defaultDir: LoreAppearanceSortDirection;
	/** 是否支持升降序切换（例如“默认顺序”为固定文档序，不需要方向切换） */
	supportsDirection?: boolean;
}

export type LoreCardSortKey = 'default' | LoreAppearanceSortKey;

export const LORE_APPEARANCE_SORT_OPTIONS: readonly LoreSortOption<LoreAppearanceSortKey>[] = [
	{ key: 'totalMentions', labelKey: 'corkboard.lore-appearance-sort-mentions', defaultDir: 'desc', supportsDirection: true },
	{ key: 'chapterCount', labelKey: 'corkboard.lore-appearance-sort-chapters', defaultDir: 'desc', supportsDirection: true },
	{ key: 'firstAppearance', labelKey: 'corkboard.lore-appearance-sort-first', defaultDir: 'asc', supportsDirection: true },
	{ key: 'lastAppearance', labelKey: 'corkboard.lore-appearance-sort-last', defaultDir: 'desc', supportsDirection: true },
	{ key: 'absentGap', labelKey: 'corkboard.lore-appearance-sort-absent', defaultDir: 'desc', supportsDirection: true }
];

export const LORE_CARD_SORT_OPTIONS: readonly LoreSortOption<LoreCardSortKey>[] = [
	{ key: 'default', labelKey: 'corkboard.lore-appearance-sort-default', defaultDir: 'asc', supportsDirection: false },
	...LORE_APPEARANCE_SORT_OPTIONS
];

export function normalizeLoreCardSortKey(value: unknown): LoreCardSortKey {
	if (typeof value === 'string' && LORE_CARD_SORT_OPTIONS.some(opt => opt.key === value)) {
		return value as LoreCardSortKey;
	}
	return 'default';
}

export function normalizeLoreAppearanceSortKey(value: unknown): LoreAppearanceSortKey {
	if (typeof value === 'string' && LORE_APPEARANCE_SORT_OPTIONS.some(opt => opt.key === value)) {
		return value as LoreAppearanceSortKey;
	}
	return 'totalMentions';
}

export function normalizeLoreSortDirection(
	value: unknown,
	fallback: LoreAppearanceSortDirection
): LoreAppearanceSortDirection {
	if (value === 'asc' || value === 'desc') return value;
	return fallback;
}

export interface RenderLoreSortControlsOptions<K extends string> {
	container: HTMLElement;
	options: readonly LoreSortOption<K>[];
	sortKey: K;
	sortDir: LoreAppearanceSortDirection;
	ownerComponent?: Component;
	onChange: (nextKey: K, nextDir: LoreAppearanceSortDirection) => void;
}

/**
 * 渲染桌面端排序按钮组与手机端紧凑下拉排序控件（出场统计与卡片总览共用）。
 */
export function renderLoreSortControls<K extends string>(
	params: RenderLoreSortControlsOptions<K>
): SingleSelectDropdown {
	const { container, options, sortKey, sortDir, ownerComponent, onChange } = params;
	const activeOpt = options.find(o => o.key === sortKey);
	const activeSupportsDir = activeOpt?.supportsDirection !== false;

	// 桌面端排序按钮组
	const sortPills = container.createDiv('wn-lore-appearance-sort-pills');
	sortPills.createSpan({
		cls: 'wn-lore-appearance-sort-label',
		text: t('corkboard.lore-appearance-sort-label')
	});

	for (const opt of options) {
		const isActive = sortKey === opt.key;
		const supportsDir = opt.supportsDirection !== false;
		const btn = sortPills.createEl('button', {
			cls: isActive ? 'wn-lore-appearance-sort-btn is-active' : 'wn-lore-appearance-sort-btn',
			type: 'button'
		});
		btn.setAttr('aria-pressed', isActive ? 'true' : 'false');
		btn.createSpan({ text: t(opt.labelKey) });
		if (isActive && supportsDir) {
			const dirIcon = btn.createSpan({ cls: 'wn-lore-appearance-sort-dir-icon' });
			dirIcon.setAttr('aria-hidden', 'true');
			setIcon(dirIcon, sortDir === 'desc' ? 'arrow-down' : 'arrow-up');
		}
		btn.addEventListener('click', () => {
			if (sortKey === opt.key) {
				if (!supportsDir) return;
				onChange(opt.key, sortDir === 'desc' ? 'asc' : 'desc');
			} else {
				onChange(opt.key, opt.defaultDir);
			}
		});
	}

	// 手机端紧凑排序下拉 + 升降序按钮
	const mobileSortGroup = container.createDiv('wn-lore-appearance-sort-mobile');
	const dropdown = new SingleSelectDropdown({
		container: mobileSortGroup,
		cls: 'wn-lore-appearance-sort-select',
		ariaLabel: t('corkboard.lore-appearance-sort-label'),
		options: options.map(opt => ({ value: opt.key, label: t(opt.labelKey) })),
		value: sortKey,
		onChange: (nextVal) => {
			const nextKey = nextVal as K;
			const matched = options.find(o => o.key === nextKey);
			onChange(nextKey, matched?.defaultDir ?? 'desc');
		}
	});
	ownerComponent?.register?.(() => dropdown.close());

	if (activeSupportsDir) {
		const mobileDirBtn = mobileSortGroup.createEl('button', {
			cls: 'wn-lore-appearance-sort-dir-btn',
			type: 'button'
		});
		mobileDirBtn.setAttr('aria-label', t('corkboard.lore-appearance-sort-dir-tooltip'));
		setTooltip(mobileDirBtn, t('corkboard.lore-appearance-sort-dir-tooltip'));
		setIcon(mobileDirBtn, sortDir === 'desc' ? 'arrow-down' : 'arrow-up');
		mobileDirBtn.addEventListener('click', () => {
			onChange(sortKey, sortDir === 'desc' ? 'asc' : 'desc');
		});
	}

	return dropdown;
}
