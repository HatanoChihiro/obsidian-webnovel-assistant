import { View, setIcon, type App, type WorkspaceItem, type WorkspaceLeaf, type WorkspaceSplit } from 'obsidian';
import type { AccurateCountSettings, ImmersiveAuxiliaryRegion } from '../../types/settings';
import { t } from '../../i18n';
import type { RegionBranchInfo } from './types';

export interface ImmersiveRegionContext {
	app: App;
	immersive: AccurateCountSettings['immersive'];
	sessionDocument: Document;
	activeTopLeaf: WorkspaceLeaf | null;
	activeBottomLeaf: WorkspaceLeaf | null;
	activeLeftLeaf: WorkspaceLeaf | null;
	activeRightLeaf: WorkspaceLeaf | null;
	searchSourceLeaf: WorkspaceLeaf | null;
	regionBranches: Map<ImmersiveAuxiliaryRegion, RegionBranchInfo>;
	regionCollapseBtns: Map<ImmersiveAuxiliaryRegion, HTMLElement>;
	regionRestoreBtns: Map<ImmersiveAuxiliaryRegion, HTMLElement>;
	getParentSplit: (leaf: WorkspaceLeaf, direction?: 'vertical' | 'horizontal') => WorkspaceSplit | null;
	getImmersiveSplitChildren: (split: WorkspaceSplit) => WorkspaceItem[];
	getMainEditorLeaf: () => WorkspaceLeaf | null;
	restoreMainEditorFocus: () => void;
	updateLastReferenceFilePath: () => void;
	isRegionConfigured: (region: ImmersiveAuxiliaryRegion) => boolean;
	isRegionVisible: (region: ImmersiveAuxiliaryRegion) => boolean;
	getCollapsedRegions: () => Record<ImmersiveAuxiliaryRegion, boolean>;
	getAllRegionsHidden: () => boolean;
	collapseRegion: (region: ImmersiveAuxiliaryRegion) => Promise<void>;
	restoreRegion: (region: ImmersiveAuxiliaryRegion) => Promise<void>;
}

export function saveCurrentPanelSizesOp(ctx: ImmersiveRegionContext): void {
	const immersive = ctx.immersive;

	const saveSize = (
		leaf: WorkspaceLeaf | null,
		direction: 'horizontal' | 'vertical',
		setter: (size: number) => void,
		internalSetter: (sizes: number[]) => void,
		slotCount: number,
		siblingRegion?: ImmersiveAuxiliaryRegion
	) => {
		if (leaf && leaf.containerEl && leaf.containerEl.offsetParent) {
			const split = ctx.getParentSplit(leaf, direction);
			if (split && split.direction === direction && split.containerEl && split.children) {
				const totalSize = direction === 'horizontal' ? split.containerEl.offsetHeight : split.containerEl.offsetWidth;
				if (totalSize > 0) {
					const child = split.children.find((c: WorkspaceItem) => c.containerEl && c.containerEl.contains(leaf.containerEl));
					if (child) {
						const size = direction === 'horizontal' ? child.containerEl!.offsetHeight : child.containerEl!.offsetWidth;
						const measuredPct = Math.round((size / totalSize) * 100);
						let siblingCollapsedShare = 0;
						if (siblingRegion && ctx.isRegionConfigured(siblingRegion) && !ctx.isRegionVisible(siblingRegion)) {
							if (siblingRegion === 'top') siblingCollapsedShare = immersive.immersiveTopSize ?? 0;
							else if (siblingRegion === 'bottom') siblingCollapsedShare = immersive.immersiveBottomSize ?? 0;
							else if (siblingRegion === 'left') siblingCollapsedShare = immersive.immersiveLeftSize ?? 0;
							else if (siblingRegion === 'right') siblingCollapsedShare = immersive.immersiveRightSize ?? 0;
						}
						const expandedFraction = Math.max(1, 100 - siblingCollapsedShare) / 100;
						const pct = Math.round(measuredPct * expandedFraction);
						if (pct > 0 && pct < 100) {
							setter(pct);
						}
					}
				}
			}

			if (slotCount > 1) {
				const internalDir = direction === 'vertical' ? 'horizontal' : 'vertical';
				const internalSplit = ctx.getParentSplit(leaf, internalDir);
				if (internalSplit && internalSplit.direction === internalDir && internalSplit.containerEl && internalSplit.children) {
					const totalIntSize = internalDir === 'horizontal' ? internalSplit.containerEl.offsetHeight : internalSplit.containerEl.offsetWidth;
					if (totalIntSize > 0 && internalSplit.children.length === slotCount) {
						const newSizes: number[] = [];
						for (const c of internalSplit.children) {
							const s = internalDir === 'horizontal' ? c.containerEl?.offsetHeight || 0 : c.containerEl?.offsetWidth || 0;
							newSizes.push(Math.round((s / totalIntSize) * 100));
						}
						internalSetter(newSizes);
					}
				}
			}
		}
	};

	ctx.updateLastReferenceFilePath();

	saveSize(ctx.activeTopLeaf, 'horizontal', s => immersive.immersiveTopSize = s, s => immersive.immersiveTopInternalSizes = s, (immersive.immersiveTopSlots || []).length, 'bottom');
	saveSize(ctx.activeBottomLeaf, 'horizontal', s => immersive.immersiveBottomSize = s, s => immersive.immersiveBottomInternalSizes = s, (immersive.immersiveBottomSlots || []).length, 'top');
	saveSize(ctx.activeLeftLeaf, 'vertical', s => immersive.immersiveLeftSize = s, s => immersive.immersiveLeftInternalSizes = s, (immersive.immersiveLeftSlots || []).length, 'right');
	saveSize(ctx.activeRightLeaf, 'vertical', s => immersive.immersiveRightSize = s, s => immersive.immersiveRightInternalSizes = s, (immersive.immersiveRightSlots || []).length, 'left');
}

export function resolveRegionBranchesOp(ctx: ImmersiveRegionContext): void {
	ctx.regionBranches.clear();
	const resolve = (
		region: ImmersiveAuxiliaryRegion,
		firstLeaf: WorkspaceLeaf | null,
		direction: 'horizontal' | 'vertical'
	) => {
		if (!firstLeaf || !ctx.isRegionConfigured(region)) return;
		const parentSplit = ctx.getParentSplit(firstLeaf, direction);
		if (!parentSplit || !parentSplit.children) return;

		let current: WorkspaceItem | null = firstLeaf as unknown as WorkspaceItem;
		while (current && current.parent && (current.parent as unknown as WorkspaceSplit) !== parentSplit) {
			current = current.parent;
		}
		const branchItem = (current && (current.parent as unknown as WorkspaceSplit) === parentSplit && parentSplit.children.includes(current))
			? current
			: null;
		if (!branchItem || !branchItem.containerEl) return;
		ctx.regionBranches.set(region, { region, branchItem, parentSplit, firstLeaf });
	};

	resolve('top', ctx.activeTopLeaf, 'horizontal');
	resolve('bottom', ctx.activeBottomLeaf, 'horizontal');
	resolve('left', ctx.activeLeftLeaf, 'vertical');
	resolve('right', ctx.activeRightLeaf, 'vertical');
}

function isItemInsideBranch(
	item: WorkspaceItem | WorkspaceLeaf | null | undefined,
	branchItem: WorkspaceItem
): boolean {
	if (!item) return false;
	let current: WorkspaceItem | null = item as unknown as WorkspaceItem;
	while (current) {
		if (current === branchItem) return true;
		if (!current.parent) break;
		current = current.parent;
	}
	if (item.containerEl && branchItem.containerEl && branchItem.containerEl.contains(item.containerEl)) {
		return true;
	}
	return false;
}

function getRegionResizeHandle(region: ImmersiveAuxiliaryRegion, branchEl: HTMLElement): HTMLElement | null {
	const sibling = (region === 'top' || region === 'left')
		? branchEl.nextElementSibling as HTMLElement | null
		: branchEl.previousElementSibling as HTMLElement | null;
	if (sibling?.classList?.contains('workspace-leaf-resize-handle')) {
		return sibling;
	}
	return null;
}

export function applyAuxiliaryRegionsVisibilityOp(ctx: ImmersiveRegionContext): void {
	const regions: ImmersiveAuxiliaryRegion[] = ['top', 'bottom', 'left', 'right'];
	const mainLeaf = ctx.getMainEditorLeaf();
	const isAllHidden = ctx.getAllRegionsHidden();
	const collapsedMap = ctx.getCollapsedRegions();

	let focusNeedsRestoration = false;
	const activeEl = ctx.sessionDocument.activeElement;
	const activeLeaf = ctx.app.workspace.getActiveViewOfType(View)?.leaf;

	for (const region of regions) {
		const info = ctx.regionBranches.get(region);
		if (!info?.branchItem.containerEl) continue;
		const willBeVisible = ctx.isRegionVisible(region);
		const disappearingButton = willBeVisible ? ctx.regionRestoreBtns.get(region) : ctx.regionCollapseBtns.get(region);
		if (activeEl && disappearingButton?.contains(activeEl)) {
			focusNeedsRestoration = true;
		}
		const isCurrentlyCollapsed = info.branchItem.containerEl.classList.contains('wn-immersive-region-collapsed');
		if (!willBeVisible && !isCurrentlyCollapsed) {
			const branchEl = info.branchItem.containerEl;
			if (
				(activeEl && branchEl.contains(activeEl))
				|| isItemInsideBranch(activeLeaf, info.branchItem)
				|| isItemInsideBranch(ctx.searchSourceLeaf, info.branchItem)
			) {
				focusNeedsRestoration = true;
			}
		}
	}

	for (const region of regions) {
		const info = ctx.regionBranches.get(region);
		if (!ctx.isRegionConfigured(region) || !info) {
			const colBtn = ctx.regionCollapseBtns.get(region);
			if (colBtn) {
				colBtn.remove();
				ctx.regionCollapseBtns.delete(region);
			}
			const resBtn = ctx.regionRestoreBtns.get(region);
			if (resBtn) {
				resBtn.remove();
				ctx.regionRestoreBtns.delete(region);
			}
			continue;
		}

		const visible = ctx.isRegionVisible(region);
		const branchEl = info.branchItem.containerEl;
		if (!branchEl) continue;
		const handle = getRegionResizeHandle(region, branchEl);

		if (visible) {
			branchEl.classList.remove('wn-immersive-region-collapsed');
			if (handle) {
				handle.classList.remove('wn-immersive-handle-hidden');
			}
			const resBtn = ctx.regionRestoreBtns.get(region);
			if (resBtn) {
				resBtn.remove();
				ctx.regionRestoreBtns.delete(region);
			}
			if (mainLeaf?.containerEl) {
				createRegionCollapseButton(ctx, region, mainLeaf.containerEl);
			}
		} else {
			branchEl.classList.add('wn-immersive-region-collapsed');
			if (handle) {
				handle.classList.add('wn-immersive-handle-hidden');
			}
			const colBtn = ctx.regionCollapseBtns.get(region);
			if (colBtn) {
				colBtn.remove();
				ctx.regionCollapseBtns.delete(region);
			}
			if (!isAllHidden && collapsedMap[region] && mainLeaf?.containerEl) {
				createRegionRestoreButton(ctx, region, mainLeaf.containerEl);
			} else {
				const resBtn = ctx.regionRestoreBtns.get(region);
				if (resBtn) {
					resBtn.remove();
					ctx.regionRestoreBtns.delete(region);
				}
			}
		}
	}

	if (focusNeedsRestoration && mainLeaf) {
		ctx.restoreMainEditorFocus();
		ctx.searchSourceLeaf = mainLeaf;
	}

	normalizeVisibleSplitProportionsOp(ctx);

	const ws = ctx.app.workspace as unknown as { onResize?: () => void };
	if (typeof ws.onResize === 'function') {
		ws.onResize();
	}
}

export function normalizeVisibleSplitProportionsOp(ctx: ImmersiveRegionContext): void {
	const immersive = ctx.immersive;

	const infoTop = ctx.regionBranches.get('top');
	const infoBottom = ctx.regionBranches.get('bottom');
	const hSplit = infoTop?.parentSplit || infoBottom?.parentSplit;
	if (hSplit?.children && hSplit.children.length > 0) {
		const topItem = infoTop?.branchItem;
		const bottomItem = infoBottom?.branchItem;
		const centerItem = ctx.getImmersiveSplitChildren(hSplit).find(c => c !== topItem && c !== bottomItem);

		const topStored = immersive.immersiveTopSize ?? 20;
		const bottomStored = immersive.immersiveBottomSize ?? 20;
		const centerStored = 100 - (infoTop ? topStored : 0) - (infoBottom ? bottomStored : 0);

		const topVis = ctx.isRegionVisible('top');
		const bottomVis = ctx.isRegionVisible('bottom');
		const totalVisible = (topVis ? topStored : 0) + centerStored + (bottomVis ? bottomStored : 0);

		if (totalVisible > 0) {
			if (topVis && topItem && typeof topItem.setDimension === 'function') {
				topItem.setDimension((topStored / totalVisible) * 100);
			}
			if (centerItem && typeof centerItem.setDimension === 'function') {
				centerItem.setDimension((centerStored / totalVisible) * 100);
			}
			if (bottomVis && bottomItem && typeof bottomItem.setDimension === 'function') {
				bottomItem.setDimension((bottomStored / totalVisible) * 100);
			}
		}
	}

	const infoLeft = ctx.regionBranches.get('left');
	const infoRight = ctx.regionBranches.get('right');
	const vSplit = infoLeft?.parentSplit || infoRight?.parentSplit;
	if (vSplit?.children && vSplit.children.length > 0) {
		const leftItem = infoLeft?.branchItem;
		const rightItem = infoRight?.branchItem;
		const mainItem = ctx.getImmersiveSplitChildren(vSplit).find(c => c !== leftItem && c !== rightItem);

		const leftStored = immersive.immersiveLeftSize ?? 20;
		const rightStored = immersive.immersiveRightSize ?? 20;
		const mainStored = 100 - (infoLeft ? leftStored : 0) - (infoRight ? rightStored : 0);

		const leftVis = ctx.isRegionVisible('left');
		const rightVis = ctx.isRegionVisible('right');
		const totalVisible = (leftVis ? leftStored : 0) + mainStored + (rightVis ? rightStored : 0);

		if (totalVisible > 0) {
			if (leftVis && leftItem && typeof leftItem.setDimension === 'function') {
				leftItem.setDimension((leftStored / totalVisible) * 100);
			}
			if (mainItem && typeof mainItem.setDimension === 'function') {
				mainItem.setDimension((mainStored / totalVisible) * 100);
			}
			if (rightVis && rightItem && typeof rightItem.setDimension === 'function') {
				rightItem.setDimension((rightStored / totalVisible) * 100);
			}
		}
	}
}

function createRegionCollapseButton(
	ctx: ImmersiveRegionContext,
	region: ImmersiveAuxiliaryRegion,
	mainEl: HTMLElement
): void {
	if (ctx.regionCollapseBtns.has(region)) return;
	const icons: Record<ImmersiveAuxiliaryRegion, string> = {
		top: 'chevron-up',
		bottom: 'chevron-down',
		left: 'chevron-left',
		right: 'chevron-right'
	};
	const label = t(`immersive.collapse-${region}`);
	const btn = mainEl.createEl('button', {
		cls: `clickable-icon wn-immersive-collapse-btn wn-immersive-collapse-btn-${region}`,
		type: 'button',
		attr: {
			'aria-label': label
		}
	});
	setIcon(btn, icons[region]);
	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		void ctx.collapseRegion(region);
	});
	ctx.regionCollapseBtns.set(region, btn);
}

function createRegionRestoreButton(
	ctx: ImmersiveRegionContext,
	region: ImmersiveAuxiliaryRegion,
	mainEl: HTMLElement
): void {
	if (ctx.regionRestoreBtns.has(region)) return;
	const icons: Record<ImmersiveAuxiliaryRegion, string> = {
		top: 'chevron-down',
		bottom: 'chevron-up',
		left: 'chevron-right',
		right: 'chevron-left'
	};
	const label = t(`immersive.restore-${region}`);
	const btn = mainEl.createEl('button', {
		cls: `clickable-icon wn-immersive-restore-btn wn-immersive-restore-btn-${region}`,
		type: 'button',
		attr: {
			'aria-label': label
		}
	});
	setIcon(btn, icons[region]);
	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		void ctx.restoreRegion(region);
	});
	ctx.regionRestoreBtns.set(region, btn);
}

export function clearRegionControlsOp(ctx: ImmersiveRegionContext): void {
	for (const btn of ctx.regionCollapseBtns.values()) {
		btn.remove();
	}
	ctx.regionCollapseBtns.clear();

	for (const btn of ctx.regionRestoreBtns.values()) {
		btn.remove();
	}
	ctx.regionRestoreBtns.clear();

	for (const info of ctx.regionBranches.values()) {
		const el = info.branchItem.containerEl;
		if (el) {
			el.classList.remove('wn-immersive-region-collapsed');
			const handle = getRegionResizeHandle(info.region, el);
			if (handle) {
				handle.classList.remove('wn-immersive-handle-hidden');
			}
		}
	}
	ctx.regionBranches.clear();
}
