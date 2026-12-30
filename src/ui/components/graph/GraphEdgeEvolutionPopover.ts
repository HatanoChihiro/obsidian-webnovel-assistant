import { setIcon, setTooltip } from 'obsidian';
import { t } from '../../../i18n';
import type { GraphEdge } from '../../../services/RelationGraphManager';
import type { LoreRelationTimelineEntry } from '../../../services/lore/LoreEvolutionService';

export interface BidirectionalEvolutionStep extends LoreRelationTimelineEntry {
	direction: 'both' | 'forward' | 'reverse';
}

function buildHistoryStepKey(step: LoreRelationTimelineEntry): string {
	return `${(step.scopeLabel ?? '').trim()}|${step.label.trim()}|${step.removed ? '1' : '0'}|${(step.removedAtLabel ?? '').trim()}`;
}

/**
 * Merges `source → target` and `target → source` evolution histories for bidirectional edges.
 * Identical symmetric stages are deduplicated with `direction: 'both'`, while asymmetric stages
 * preserve their direction (`'forward'` or `'reverse'`).
 */
export function buildBidirectionalEvolutionSteps(edge: GraphEdge): BidirectionalEvolutionStep[] {
	const forward = edge.evolutionHistory ?? [];
	const reverse = edge.reverseEvolutionHistory ?? [];
	if (reverse.length === 0) {
		return forward.map(step => ({ ...step, direction: 'both' }));
	}
	if (forward.length === 0) {
		return reverse.map(step => ({ ...step, direction: 'reverse' }));
	}

	const reverseMap = new Map<string, LoreRelationTimelineEntry>();
	for (const step of reverse) {
		const key = buildHistoryStepKey(step);
		if (!reverseMap.has(key)) reverseMap.set(key, step);
	}

	const matchedReverseKeys = new Set<string>();
	const merged: BidirectionalEvolutionStep[] = [];
	for (const step of forward) {
		const key = buildHistoryStepKey(step);
		if (reverseMap.has(key)) {
			matchedReverseKeys.add(key);
			merged.push({ ...step, direction: 'both' });
		} else {
			merged.push({ ...step, direction: 'forward' });
		}
	}
	for (const step of reverse) {
		const key = buildHistoryStepKey(step);
		if (!matchedReverseKeys.has(key)) {
			merged.push({ ...step, direction: 'reverse' });
		}
	}
	return merged;
}

export interface GraphEdgeEvolutionPopoverOptions {
	parentEl: HTMLElement;
	edge: GraphEdge;
	clientX: number;
	clientY: number;
	onClose: () => void;
	onEditRelation: (sourceNodeId: string) => void;
}

/**
 * Floating evolution timeline popover shown inside the graph wrapper when an explicit edge is clicked.
 */
export class GraphEdgeEvolutionPopover {
	private popoverEl: HTMLElement | null = null;
	private cleanupListeners: (() => void) | null = null;

	public isVisible(): boolean {
		return this.popoverEl !== null && this.popoverEl.isConnected !== false;
	}

	public open(options: GraphEdgeEvolutionPopoverOptions): void {
		this.close();
		const { parentEl, edge, clientX, clientY, onClose, onEditRelation } = options;
		const doc = parentEl.ownerDocument;
		const win = doc?.defaultView ?? window;

		const pop = parentEl.createDiv({ cls: 'wn-graph-evo-popover' });
		this.popoverEl = pop;

		// Header: source › target (or ⇄ for bidirectional) + close button
		const isBi = Boolean(edge.isBidirectional);
		const header = pop.createDiv({ cls: 'wn-graph-evo-header' });
		const title = header.createDiv({ cls: 'wn-graph-evo-title' });
		title.createSpan({ cls: 'wn-graph-evo-node-name', text: edge.source });
		const arrowIcon = title.createSpan({
			cls: 'wn-graph-evo-chevron',
			attr: { 'aria-hidden': 'true' }
		});
		setIcon(arrowIcon, isBi ? 'arrow-left-right' : 'chevron-right');
		title.createSpan({ cls: 'wn-graph-evo-node-name', text: edge.target });
		if (isBi) {
			title.createSpan({
				cls: 'wn-graph-evo-bi-badge',
				text: t('relation-graph.evo-bidirectional-badge')
			});
		}

		const closeBtn = header.createEl('button', {
			cls: 'wn-graph-evo-close-btn clickable-icon',
			attr: {
				type: 'button',
				'aria-label': t('common.close')
			}
		});
		setTooltip(closeBtn, t('common.close'));
		setIcon(closeBtn, 'x');
		closeBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.close();
			onClose();
		});

		// Body: chronological evolution steps
		const body = pop.createDiv({ cls: 'wn-graph-evo-body' });
		const renderSteps = isBi
			? buildBidirectionalEvolutionSteps(edge)
			: (edge.evolutionHistory ?? []).map(step => ({ ...step, direction: 'both' as const }));
		if (renderSteps.length > 0) {
			for (const step of renderSteps) {
				const isCurrent = !step.removed && step.label === edge.label && edge.diffStatus !== 'removed_now';
				const isRemoved = Boolean(step.removed || (edge.diffStatus === 'removed_now' && step.label === edge.label));
				const row = body.createDiv({ cls: 'wn-graph-evo-row' });
				if (isCurrent) row.addClass('is-current');
				if (isRemoved) row.addClass('is-removed');

				const left = row.createDiv({ cls: 'wn-graph-evo-step-main' });
				const head = left.createDiv({ cls: 'wn-graph-evo-step-head' });
				if (isBi && step.direction !== 'both') {
					const dirText = step.direction === 'forward'
						? `${edge.source} › ${edge.target}`
						: `${edge.target} › ${edge.source}`;
					head.createSpan({ cls: 'wn-graph-evo-direction-tag', text: dirText });
				}
				head.createSpan({ cls: 'wn-graph-evo-label', text: step.label });

				if (isRemoved && step.removedAtLabel) {
					left.createSpan({
						cls: 'wn-graph-evo-badge is-removed',
						text: `${step.removedAtLabel} ${t('relation-graph.edge-removed-suffix')}`
					});
				} else if (isRemoved) {
					left.createSpan({
						cls: 'wn-graph-evo-badge is-removed',
						text: t('relation-graph.edge-removed-suffix')
					});
				} else if (isCurrent) {
					left.createSpan({
						cls: 'wn-graph-evo-badge is-current',
						text: t('relation-graph.evo-active-badge')
					});
				}

				const scopeText = step.scopeLabel?.trim() || t('relation-graph.mode-initial');
				row.createDiv({ cls: 'wn-graph-evo-scope', text: scopeText });
			}
		} else {
			const row = body.createDiv({ cls: 'wn-graph-evo-row is-current' });
			const left = row.createDiv({ cls: 'wn-graph-evo-step-main' });
			const head = left.createDiv({ cls: 'wn-graph-evo-step-head' });
			head.createSpan({ cls: 'wn-graph-evo-label', text: edge.label });
			if (edge.diffStatus === 'removed_now') {
				row.addClass('is-removed');
				left.createSpan({
					cls: 'wn-graph-evo-badge is-removed',
					text: t('relation-graph.edge-removed-suffix')
				});
			} else {
				left.createSpan({
					cls: 'wn-graph-evo-badge is-current',
					text: t('relation-graph.evo-active-badge')
				});
			}
		}

		// Footer: quick jump to LoreEditModal relations tab
		const footer = pop.createDiv({ cls: 'wn-graph-evo-footer' });
		footer.createSpan({
			cls: 'wn-graph-evo-footer-hint',
			text: t('relation-graph.evo-edit-hint')
		});
		const editBtn = footer.createEl('button', {
			cls: 'wn-graph-evo-edit-btn clickable-icon',
			text: t('relation-graph.evo-edit-btn'),
			attr: { type: 'button' }
		});
		editBtn.addEventListener('click', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			const sourceId = edge.source;
			this.close();
			onClose();
			onEditRelation(sourceId);
		});

		// Clamp position inside parentEl
		const parentRect = parentEl.getBoundingClientRect();
		const popWidth = Math.min(288, Math.max(220, parentRect.width - 24));
		const popHeight = Math.min(240, Math.max(120, parentRect.height - 24));
		const rawLeft = clientX - parentRect.left - popWidth / 2;
		const rawTop = clientY - parentRect.top + 14;
		const maxLeft = Math.max(8, parentRect.width - popWidth - 8);
		const maxTop = Math.max(8, parentRect.height - popHeight - 8);
		const clampedLeft = Math.min(Math.max(8, rawLeft), maxLeft);
		const clampedTop = Math.min(Math.max(8, rawTop), maxTop);

		pop.setCssProps({
			'--wn-graph-evo-left': `${Math.round(clampedLeft)}px`,
			'--wn-graph-evo-top': `${Math.round(clampedTop)}px`,
			'--wn-graph-evo-width': `${Math.round(popWidth)}px`
		});

		pop.addEventListener('mousedown', (ev) => ev.stopPropagation());
		pop.addEventListener('pointerdown', (ev) => ev.stopPropagation());
		pop.addEventListener('touchstart', (ev) => ev.stopPropagation());
		pop.addEventListener('wheel', (ev) => ev.stopPropagation());
		pop.addEventListener('click', (ev) => ev.stopPropagation());

		const onKeyDown = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') {
				this.close();
				onClose();
			}
		};
		doc?.addEventListener('keydown', onKeyDown);

		this.cleanupListeners = () => {
			doc?.removeEventListener('keydown', onKeyDown);
			void win;
		};
	}

	public close(): void {
		if (this.cleanupListeners) {
			this.cleanupListeners();
			this.cleanupListeners = null;
		}
		if (this.popoverEl) {
			this.popoverEl.remove();
			this.popoverEl = null;
		}
	}
}
