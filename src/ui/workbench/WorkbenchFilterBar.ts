import { setIcon, setTooltip } from 'obsidian';
import { t } from '../../i18n';
import type { AccurateCountSettings } from '../../types/settings';
import { renderWorkbenchSearchBar } from '../components/WorkbenchSearchBar';

export type WorkbenchFilterMode = 'default' | 'lore' | 'foreshadowing' | 'journey';

export interface WorkbenchFilterBarContext {
	isChapterImportantOnly: boolean;
	isForeshadowingImportantOnly: boolean;
	isLoreImportantOnly: boolean;
	isDescending: boolean;
	isJourneyDescending: boolean;
	currentRenderId: number;
	pendingFilterFocus: { mode: WorkbenchFilterMode; start: number; end: number } | null;
	settings: Pick<AccurateCountSettings, 'loreBoardState' | 'loreBoardLayout' | 'workbenchSearchHistory'>;
	saveSettings: () => Promise<void>;
	saveSearchHistory: () => Promise<void>;
	reloadBoard: () => Promise<void>;
	clearFilterTimer: () => void;
	getFilterDraft: (mode: WorkbenchFilterMode) => string;
	setFilterDraft: (mode: WorkbenchFilterMode, value: string) => void;
	getFilterTags: (mode: WorkbenchFilterMode) => string[];
	setFilterTags: (mode: WorkbenchFilterMode, tags: string[]) => void;
	addFilterTag: (mode: WorkbenchFilterMode, rawTag: string) => boolean;
	removeFilterTag: (mode: WorkbenchFilterMode, index: number) => void;
	clearFilterForMode: (mode: WorkbenchFilterMode) => void;
	scheduleFilterRefresh: (mode: WorkbenchFilterMode, input: HTMLInputElement, immediate?: boolean) => void;
}

export function renderWorkbenchFilterBarOp(
	ctx: WorkbenchFilterBarContext,
	container: HTMLElement,
	mode: WorkbenchFilterMode,
	matchedCount: number,
	totalCount: number
): void {
	const placeholder = mode === 'default'
		? t('corkboard.filter-workbench-chapters-placeholder')
		: (mode === 'lore'
			? t('corkboard.filter-workbench-lore-placeholder')
			: (mode === 'foreshadowing'
				? t('corkboard.filter-foreshadowing-placeholder')
				: t('corkboard.filter-journey-placeholder')));

	const hasImportantToggle = mode === 'default' || mode === 'foreshadowing' || mode === 'lore';
	const isImportantOnly = mode === 'default'
		? ctx.isChapterImportantOnly
		: mode === 'foreshadowing'
			? ctx.isForeshadowingImportantOnly
			: ctx.isLoreImportantOnly;

	renderWorkbenchSearchBar({
		container,
		barCls: mode === 'lore' ? 'wn-workbench-filter-bar-lore' : undefined,
		matchedCount,
		totalCount,
		query: ctx.getFilterDraft(mode),
		tags: ctx.getFilterTags(mode),
		placeholder,
		filterModeAttr: mode,
		importantOnly: isImportantOnly,
		onToggleImportant: hasImportantToggle ? () => {
			if (mode === 'default') {
				ctx.isChapterImportantOnly = !ctx.isChapterImportantOnly;
			} else if (mode === 'foreshadowing') {
				ctx.isForeshadowingImportantOnly = !ctx.isForeshadowingImportantOnly;
			} else {
				ctx.isLoreImportantOnly = !ctx.isLoreImportantOnly;
				ctx.settings.loreBoardState = {
					...ctx.settings.loreBoardState,
					importantOnly: ctx.isLoreImportantOnly
				};
				void ctx.saveSettings();
			}
			ctx.currentRenderId++;
			void ctx.reloadBoard();
		} : undefined,
		onRenderActions: (mode === 'default' || mode === 'journey') ? (filterActions) => {
			const sortToggle = filterActions.createDiv('clickable-icon wn-workbench-sort-toggle');
			sortToggle.setAttr('role', 'button');
			sortToggle.setAttr('tabindex', '0');
			const isDesc = mode === 'journey' ? ctx.isJourneyDescending : ctx.isDescending;
			const label = isDesc ? t('corkboard.sort-descending') : t('corkboard.sort-ascending');
			sortToggle.setAttr('aria-label', label);
			sortToggle.setAttr('aria-pressed', isDesc ? 'true' : 'false');
			setIcon(sortToggle, isDesc ? 'arrow-down-narrow-wide' : 'arrow-up-wide-narrow');

			const toggleSort = () => {
				if (mode === 'journey') {
					ctx.isJourneyDescending = !ctx.isJourneyDescending;
				} else {
					ctx.isDescending = !ctx.isDescending;
				}
				ctx.currentRenderId++;
				void ctx.reloadBoard();
			};
			sortToggle.onclick = toggleSort;
			sortToggle.addEventListener('keydown', (event) => {
				if (event.key === 'Enter' || event.key === ' ') {
					event.preventDefault();
					toggleSort();
				}
			});
		} : undefined,
		onRenderTrailing: mode === 'lore' ? (bar) => {
			const layoutSwitcher = bar.createDiv('wn-lore-board-layout-switcher');
			const layoutMode = ctx.settings.loreBoardLayout || 'cards';
			const modes = [
				{ id: 'cards', icon: 'layout-grid', label: t('lore.tab-card') },
				{ id: 'table', icon: 'bar-chart-2', label: t('lore.tab-table') },
				{ id: 'graph', icon: 'network', label: t('lore.tab-graph') }
			] as const;

			for (const m of modes) {
				const isSelected = layoutMode === m.id;
				const btn = layoutSwitcher.createDiv({
					cls: `wn-lore-board-switcher-btn ${isSelected ? 'is-active' : ''}`,
					attr: {
						role: 'button',
						tabindex: '0',
						'aria-pressed': String(isSelected),
						'aria-label': m.label
					}
				});
				setIcon(btn, m.icon);
				setTooltip(btn, m.label);
				const activateMode = async () => {
					if ((ctx.settings.loreBoardLayout || 'cards') === m.id) return;
					ctx.settings.loreBoardLayout = m.id;
					await ctx.saveSettings();
					void ctx.reloadBoard();
				};
				btn.onclick = () => { void activateMode(); };
				btn.addEventListener('keydown', (e: KeyboardEvent) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						void activateMode();
					}
				});
			}
		} : undefined,
		onAddTag: (trimmed) => {
			ctx.addFilterTag(mode, trimmed);
			ctx.setFilterDraft(mode, '');
		},
		onRemoveTag: (index) => {
			ctx.removeFilterTag(mode, index);
		},
		onClearAll: () => {
			ctx.clearFilterForMode(mode);
		},
		onEscapeClearTags: () => {
			if (ctx.getFilterTags(mode).length > 0) {
				ctx.setFilterTags(mode, []);
				const input = container.querySelector<HTMLInputElement>('.wn-workbench-filter-input');
				if (input) ctx.scheduleFilterRefresh(mode, input, true);
				return true;
			}
			return false;
		},
		onCompositionStart: () => {
			ctx.currentRenderId++;
			ctx.clearFilterTimer();
		},
		onRefresh: (input, immediate) => {
			ctx.scheduleFilterRefresh(mode, input, immediate);
		},
		historyList: ctx.settings.workbenchSearchHistory ?? [],
		onSelectHistory: (item) => {
			ctx.addFilterTag(mode, item);
			ctx.pendingFilterFocus = {
				mode,
				start: ctx.getFilterDraft(mode).length,
				end: ctx.getFilterDraft(mode).length
			};
			ctx.currentRenderId++;
			void ctx.reloadBoard();
		},
		onClearHistory: async () => {
			ctx.settings.workbenchSearchHistory = [];
			await ctx.saveSearchHistory();
			ctx.currentRenderId++;
			void ctx.reloadBoard();
		}
	});
}
