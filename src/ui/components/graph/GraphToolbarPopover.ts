import { setIcon, setTooltip } from 'obsidian';
import { t } from '../../../i18n';
import type {
	GraphCategoryOption,
	GraphCategoryShape,
	GraphFilterState,
	GraphMilestone
} from '../../../services/lore/LoreGraphProjectionService';
import { getTimelineTypeThemeColors } from '../../../utils/timelineColors';
import { mountAnchoredDropdownPopover, type MountedAnchoredPopover } from '../MultiSelectDropdown';

const SHAPE_FALLBACK_GLYPHS: Readonly<Record<GraphCategoryShape, string>> = {
	'circle': '●',
	'rounded-rect': '■',
	'diamond': '◆',
	'triangle': '▲',
	'hexagon': '⬢',
	'inverted-triangle': '▼',
	'plus': '✚',
	'spark': '✦'
};

export function renderGraphCategoryShapeIcon(parentEl: HTMLElement, shape: GraphCategoryShape): HTMLElement {
	const wrap = parentEl.createSpan({
		cls: 'wn-graph-shape-glyph'
	});
	wrap.setAttribute('data-shape', shape);
	wrap.setAttribute('aria-hidden', 'true');
	if (typeof wrap.createSvg === 'function') {
		const svg = wrap.createSvg('svg', {
			attr: {
				viewBox: '0 0 12 12',
				width: '11',
				height: '11',
				'aria-hidden': 'true'
			}
		});
		switch (shape) {
			case 'circle':
				svg.createSvg('circle', { attr: { cx: '6', cy: '6', r: '4.5', fill: 'currentColor' } });
				break;
			case 'rounded-rect':
				svg.createSvg('rect', { attr: { x: '1.75', y: '1.75', width: '8.5', height: '8.5', rx: '1.8', fill: 'currentColor' } });
				break;
			case 'diamond':
				svg.createSvg('polygon', { attr: { points: '6,1 11,6 6,11 1,6', fill: 'currentColor' } });
				break;
			case 'triangle':
				svg.createSvg('polygon', { attr: { points: '6,1.3 11,10.2 1,10.2', fill: 'currentColor' } });
				break;
			case 'hexagon':
				svg.createSvg('polygon', { attr: { points: '6,1.1 10.2,3.55 10.2,8.45 6,10.9 1.8,8.45 1.8,3.55', fill: 'currentColor' } });
				break;
			case 'inverted-triangle':
				svg.createSvg('polygon', { attr: { points: '1,1.8 11,1.8 6,10.7', fill: 'currentColor' } });
				break;
			case 'plus':
				svg.createSvg('polygon', { attr: { points: '4.3,1.2 7.7,1.2 7.7,4.3 10.8,4.3 10.8,7.7 7.7,7.7 7.7,10.8 4.3,10.8 4.3,7.7 1.2,7.7 1.2,4.3 4.3,4.3', fill: 'currentColor' } });
				break;
			case 'spark':
				svg.createSvg('polygon', { attr: { points: '6,0.8 7.8,4.2 11.2,6 7.8,7.8 6,11.2 4.2,7.8 0.8,6 4.2,4.2', fill: 'currentColor' } });
				break;
		}
	} else {
		wrap.setText(SHAPE_FALLBACK_GLYPHS[shape]);
	}
	return wrap;
}

function readSafeAreaInsetsPx(anchorEl: HTMLElement): { top: number; right: number; bottom: number; left: number } {
	const doc = anchorEl.ownerDocument;
	const win = doc?.defaultView ?? window;
	const getComputed = typeof win.getComputedStyle === 'function' ? win.getComputedStyle.bind(win) : null;
	const parsePx = (value: string | null | undefined): number => {
		if (!value) return 0;
		const parsed = Number.parseFloat(value);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
	};
	const readVar = (el: HTMLElement | null | undefined, varName: string): number => {
		if (!el) return 0;
		const computed = getComputed ? parsePx(getComputed(el)?.getPropertyValue?.(varName)) : 0;
		const styleObj = el.style as unknown as ({ getPropertyValue?: (n: string) => string } & Record<string, unknown>) | undefined;
		const inlineVal = typeof styleObj?.getPropertyValue === 'function'
			? styleObj.getPropertyValue(varName)
			: styleObj?.[varName];
		const inline = typeof inlineVal === 'string' ? parsePx(inlineVal) : 0;
		return Math.max(computed, inline);
	};

	const shellEl = typeof anchorEl.closest === 'function'
		? anchorEl.closest<HTMLElement>('.wn-graph-fullscreen-shell')
		: null;
	const shellStyle = shellEl && getComputed ? getComputed(shellEl) : null;
	const bodyEl = doc?.body ?? null;
	const rootEl = doc?.documentElement ?? null;

	return {
		top: Math.max(parsePx(shellStyle?.paddingTop), readVar(bodyEl, '--safe-area-inset-top'), readVar(rootEl, '--safe-area-inset-top')),
		right: Math.max(parsePx(shellStyle?.paddingRight), readVar(bodyEl, '--safe-area-inset-right'), readVar(rootEl, '--safe-area-inset-right')),
		bottom: Math.max(parsePx(shellStyle?.paddingBottom), readVar(bodyEl, '--safe-area-inset-bottom'), readVar(rootEl, '--safe-area-inset-bottom')),
		left: Math.max(parsePx(shellStyle?.paddingLeft), readVar(bodyEl, '--safe-area-inset-left'), readVar(rootEl, '--safe-area-inset-left'))
	};
}

function clampGraphPopoverToViewport(
	anchorEl: HTMLElement,
	popoverEl: HTMLElement,
	opts: { minWidth: number; maxWidth: number; maxHeight: number; alignRight?: boolean }
): void {
	const doc = anchorEl.ownerDocument;
	const win = doc?.defaultView ?? window;
	if (typeof anchorEl.getBoundingClientRect !== 'function') return;

	const anchorRect = anchorEl.getBoundingClientRect();
	const safe = readSafeAreaInsetsPx(anchorEl);
	const viewportPadding = 8;
	const gap = 4;
	const leftEdge = viewportPadding + safe.left;
	const rightEdge = viewportPadding + safe.right;
	const availableWidth = Math.max(180, win.innerWidth - leftEdge - rightEdge);
	const maxWidth = Math.min(opts.maxWidth, availableWidth);
	const minWidth = Math.min(opts.minWidth, maxWidth);
	const measuredWidth = popoverEl.getBoundingClientRect?.().width || 0;
	const width = Math.min(maxWidth, Math.max(minWidth, Math.round(measuredWidth || minWidth)));

	const rawLeft = opts.alignRight ? anchorRect.right - width : anchorRect.left;
	const left = Math.max(
		leftEdge,
		Math.min(rawLeft, win.innerWidth - width - rightEdge)
	);

	const vv = win.visualViewport;
	const viewportTop = (vv?.offsetTop ?? 0) + safe.top;
	const viewportHeight = vv?.height ?? win.innerHeight;
	const viewportBottom = Math.min((vv?.offsetTop ?? 0) + viewportHeight, win.innerHeight) - safe.bottom;
	const spaceBelow = Math.max(0, viewportBottom - anchorRect.bottom - gap - viewportPadding);
	const spaceAbove = Math.max(0, anchorRect.top - viewportTop - gap - viewportPadding);
	const openBelow = spaceBelow >= 180 || spaceBelow >= spaceAbove;
	const maxHeight = Math.max(140, Math.min(opts.maxHeight, openBelow ? spaceBelow : spaceAbove));

	const props: Record<string, string> = {
		'--wn-popover-left': `${Math.round(left)}px`,
		'--wn-popover-min-width': `${Math.round(width)}px`,
		'--wn-popover-max-width': `${Math.round(maxWidth)}px`,
		'--wn-popover-max-height': `${Math.round(maxHeight)}px`
	};
	if (openBelow) {
		props['--wn-popover-top'] = `${Math.round(anchorRect.bottom + gap)}px`;
	} else {
		props['--wn-popover-bottom'] = `${Math.round(win.innerHeight - anchorRect.top + gap)}px`;
	}
	popoverEl.toggleClass('is-dropup', !openBelow);
	popoverEl.setCssProps(props);
}

function attachViewportResizeClamp(
	anchorEl: HTMLElement,
	mounted: MountedAnchoredPopover,
	clampFn: () => void
): MountedAnchoredPopover {
	const win = anchorEl.ownerDocument?.defaultView ?? window;
	const onResize = () => clampFn();
	win.addEventListener?.('resize', onResize);
	const originalDestroy = mounted.destroy;
	return {
		...mounted,
		reposition: clampFn,
		destroy: () => {
			win.removeEventListener?.('resize', onResize);
			originalDestroy();
		}
	};
}

export interface OpenMilestonePopoverOptions {
	anchorEl: HTMLElement;
	milestones: readonly GraphMilestone[];
	activeMilestoneId: string | null;
	onSelect: (milestone: GraphMilestone) => void;
	onClose: () => void;
}

export function openMilestonePopover(options: OpenMilestonePopoverOptions): MountedAnchoredPopover | null {
	const { anchorEl, milestones, activeMilestoneId, onSelect, onClose } = options;
	let onlyImportant = false;
	let mounted: MountedAnchoredPopover | null = null;

	const renderList = (): void => {
		if (!mounted) return;
		const listEl = mounted.listEl;
		listEl.empty();

		const filtered = onlyImportant ? milestones.filter(m => m.important) : milestones;
		if (filtered.length === 0) {
			listEl.createDiv({
				cls: 'wn-graph-popover-empty',
				text: t('relation-graph.milestones-empty')
			});
			return;
		}

		for (const ms of filtered) {
			const isSelected = activeMilestoneId === ms.id;
			const row = listEl.createEl('button', {
				cls: 'wn-graph-milestone-item clickable-icon',
				attr: {
					type: 'button',
					role: 'option',
					'aria-selected': isSelected ? 'true' : 'false'
				}
			});
			if (isSelected) row.addClass('is-selected');

			const left = row.createSpan({ cls: 'wn-graph-milestone-item-left' });
			if (ms.important) {
				const star = left.createSpan({
					cls: 'wn-graph-milestone-star',
					attr: { 'aria-hidden': 'true' }
				});
				setIcon(star, 'star');
			} else {
				left.createSpan({ cls: 'wn-graph-milestone-dot', text: '•' });
			}
			left.createSpan({ cls: 'wn-graph-milestone-label', text: ms.label });

			row.createSpan({
				cls: 'wn-graph-milestone-count',
				text: t('relation-graph.milestone-evolution-count', { count: ms.evolutionCount })
			});

			row.addEventListener('click', (ev) => {
				ev.stopPropagation();
				onSelect(ms);
				mounted?.destroy();
				onClose();
			});
		}
	};

	const rawMounted = mountAnchoredDropdownPopover({
		initialAnchorEl: anchorEl,
		getAnchorEl: () => anchorEl,
		optionCount: 0,
		onSearch: () => {},
		onCloseRequest: () => {
			mounted?.destroy();
			onClose();
		}
	});
	if (!rawMounted) return null;

	rawMounted.popoverEl.addClass('wn-graph-popover');

	const clamp = () => clampGraphPopoverToViewport(anchorEl, rawMounted.popoverEl, {
		minWidth: 260,
		maxWidth: 310,
		maxHeight: 380,
		alignRight: false
	});
	mounted = attachViewportResizeClamp(anchorEl, rawMounted, clamp);

	const header = mounted.popoverEl.createDiv({ cls: 'wn-graph-popover-header' });
	mounted.popoverEl.insertBefore(header, mounted.listEl);
	header.createSpan({
		cls: 'wn-graph-popover-title',
		text: t('relation-graph.milestones-title')
	});

	const importantToggle = header.createEl('label', { cls: 'wn-graph-popover-inline-toggle' });
	const importantCheckbox = importantToggle.createEl('input', {
		cls: 'wn-graph-checkbox',
		attr: { type: 'checkbox' }
	});
	importantToggle.createSpan({ text: t('relation-graph.milestones-important-only') });
	importantCheckbox.addEventListener('change', () => {
		onlyImportant = importantCheckbox.checked;
		renderList();
		clamp();
	});

	renderList();
	clamp();
	return mounted;
}

export interface OpenFilterPopoverOptions {
	anchorEl: HTMLElement;
	categories: readonly GraphCategoryOption[];
	types: readonly string[];
	filter: GraphFilterState;
	getTypeColor?: (type: string) => string;
	onCycleCategoryShape?: (categoryKey: string) => GraphCategoryShape | void;
	onUpdate: (patch: Partial<GraphFilterState>) => void;
	onClose: () => void;
}

export function openFilterPopover(options: OpenFilterPopoverOptions): MountedAnchoredPopover | null {
	const { anchorEl, types, onUpdate, onClose } = options;
	const categoryList: GraphCategoryOption[] = options.categories.map(c => ({ ...c }));
	const state: GraphFilterState = {
		...options.filter,
		selectedCategories: options.filter.selectedCategories ? [...options.filter.selectedCategories] : null,
		selectedTypes: options.filter.selectedTypes ? [...options.filter.selectedTypes] : null
	};
	let mounted: MountedAnchoredPopover | null = null;

	const renderContent = (): void => {
		if (!mounted) return;
		const body = mounted.listEl;
		body.empty();
		body.addClass('wn-graph-filter-popover-body');

		// 1. Categories section
		if (categoryList.length > 0) {
			const catSection = body.createDiv({ cls: 'wn-graph-filter-section' });
			const catHeader = catSection.createDiv({ cls: 'wn-graph-filter-section-header' });
			catHeader.createSpan({ cls: 'wn-graph-popover-title', text: t('relation-graph.filter-categories') });
			const catAllBtn = catHeader.createEl('button', {
				cls: 'wn-graph-filter-link-btn clickable-icon',
				text: t('relation-graph.filter-select-all'),
				attr: { type: 'button' }
			});
			catAllBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				state.selectedCategories = null;
				onUpdate({ selectedCategories: null });
				renderContent();
			});

			const catGrid = catSection.createDiv({ cls: 'wn-graph-filter-chip-grid' });
			for (const cat of categoryList) {
				const isSelected = state.selectedCategories === null || state.selectedCategories.includes(cat.key);
				const chip = catGrid.createDiv({ cls: 'wn-graph-filter-category-chip' });
				if (isSelected) chip.addClass('is-selected');

				const shapeBtn = chip.createEl('button', {
					cls: 'wn-graph-category-shape-btn clickable-icon',
					attr: {
						type: 'button',
						'aria-label': t('relation-graph.cycle-category-shape-aria', { category: cat.label })
					}
				});
				setTooltip(shapeBtn, t('relation-graph.cycle-category-shape'));
				renderGraphCategoryShapeIcon(shapeBtn, cat.shape);
				shapeBtn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					const next = options.onCycleCategoryShape?.(cat.key);
					if (next) {
						cat.shape = next;
					}
					renderContent();
				});

				const toggleBtn = chip.createEl('button', {
					cls: 'wn-graph-category-toggle-btn clickable-icon',
					text: cat.label,
					attr: {
						type: 'button',
						'aria-pressed': isSelected ? 'true' : 'false'
					}
				});
				toggleBtn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					const current = state.selectedCategories === null
						? categoryList.map(c => c.key)
						: [...state.selectedCategories];
					const idx = current.indexOf(cat.key);
					if (idx >= 0) {
						if (current.length > 1) {
							current.splice(idx, 1);
						}
					} else {
						current.push(cat.key);
					}
					const next = current.length === categoryList.length ? null : current;
					state.selectedCategories = next;
					onUpdate({ selectedCategories: next ? [...next] : null });
					renderContent();
				});
			}
		}

		// 2. Types section
		if (types.length > 0) {
			const typeSection = body.createDiv({ cls: 'wn-graph-filter-section' });
			const typeHeader = typeSection.createDiv({ cls: 'wn-graph-filter-section-header' });
			typeHeader.createSpan({ cls: 'wn-graph-popover-title', text: t('relation-graph.filter-types') });
			const typeAllBtn = typeHeader.createEl('button', {
				cls: 'wn-graph-filter-link-btn clickable-icon',
				text: t('relation-graph.filter-select-all'),
				attr: { type: 'button' }
			});
			typeAllBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				state.selectedTypes = null;
				onUpdate({ selectedTypes: null });
				renderContent();
			});

			const palette = getTimelineTypeThemeColors();
			const typeGrid = typeSection.createDiv({ cls: 'wn-graph-filter-chip-grid' });
			types.forEach((tp, index) => {
				const isSelected = state.selectedTypes === null || state.selectedTypes.includes(tp);
				const chip = typeGrid.createEl('button', {
					cls: 'wn-graph-filter-option-chip clickable-icon',
					attr: {
						type: 'button',
						'aria-pressed': isSelected ? 'true' : 'false'
					}
				});
				if (isSelected) chip.addClass('is-selected');
				const dot = chip.createSpan({ cls: 'wn-graph-type-dot' });
				const dotColor = options.getTypeColor
					? options.getTypeColor(tp)
					: palette[index % palette.length];
				dot.setCssProps({ '--wn-graph-dot-color': dotColor });
				chip.createSpan({ text: tp });
				chip.addEventListener('click', (ev) => {
					ev.stopPropagation();
					const current = state.selectedTypes === null
						? [...types]
						: [...state.selectedTypes];
					const idx = current.indexOf(tp);
					if (idx >= 0) {
						if (current.length > 1) {
							current.splice(idx, 1);
						}
					} else {
						current.push(tp);
					}
					const next = current.length === types.length ? null : current;
					state.selectedTypes = next;
					onUpdate({ selectedTypes: next ? [...next] : null });
					renderContent();
				});
			});
		}

		// 3. Display & filter switches
		const optSection = body.createDiv({ cls: 'wn-graph-filter-section' });
		optSection.createSpan({
			cls: 'wn-graph-popover-title',
			text: t('relation-graph.filter-display-title')
		});

		const addToggle = (
			label: string,
			sub: string | null,
			checked: boolean,
			onToggle: (next: boolean) => void
		): void => {
			const row = optSection.createEl('label', { cls: 'wn-graph-filter-toggle-row' });
			const textWrap = row.createSpan({ cls: 'wn-graph-filter-toggle-text' });
			textWrap.createSpan({ text: label });
			if (sub) {
				textWrap.createSpan({ cls: 'wn-graph-filter-toggle-sub', text: `（${sub}）` });
			}
			const checkbox = row.createEl('input', {
				cls: 'wn-graph-checkbox',
				attr: { type: 'checkbox' }
			});
			checkbox.checked = checked;
			checkbox.addEventListener('change', () => {
				onToggle(checkbox.checked);
			});
		};

		addToggle(
			t('relation-graph.filter-hide-unappeared'),
			t('relation-graph.filter-hide-unappeared-hint'),
			state.hideUnappeared,
			(next) => {
				state.hideUnappeared = next;
				onUpdate({ hideUnappeared: next });
			}
		);
		addToggle(
			t('relation-graph.filter-hide-exited'),
			t('relation-graph.filter-hide-exited-hint'),
			state.hideExited,
			(next) => {
				state.hideExited = next;
				onUpdate({ hideExited: next });
			}
		);
		addToggle(
			t('relation-graph.filter-hide-isolated'),
			null,
			state.hideIsolated,
			(next) => {
				state.hideIsolated = next;
				onUpdate({ hideIsolated: next });
			}
		);
		addToggle(
			t('relation-graph.filter-show-mentions'),
			null,
			state.showMentions,
			(next) => {
				state.showMentions = next;
				onUpdate({ showMentions: next });
			}
		);
	};

	const rawMounted = mountAnchoredDropdownPopover({
		initialAnchorEl: anchorEl,
		getAnchorEl: () => anchorEl,
		optionCount: 0,
		onSearch: () => {},
		onCloseRequest: () => {
			mounted?.destroy();
			onClose();
		}
	});
	if (!rawMounted) return null;

	rawMounted.popoverEl.addClass('wn-graph-popover', 'wn-graph-filter-popover');

	const clamp = () => clampGraphPopoverToViewport(anchorEl, rawMounted.popoverEl, {
		minWidth: 268,
		maxWidth: 320,
		maxHeight: 460,
		alignRight: true
	});
	mounted = attachViewportResizeClamp(anchorEl, rawMounted, clamp);

	renderContent();
	clamp();
	return mounted;
}
