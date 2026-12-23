import { setIcon } from 'obsidian';
import type { TimelineEvolutionCardChange } from '../../../services/lore/LoreEvolutionService';

function appendTransitionFlow(
	parent: HTMLElement,
	fromValue: string | undefined,
	toValue: string | undefined,
	fallbackText: string
): void {
	const flowEl = parent.createSpan({ cls: 'wn-evo-flow' });
	if (fromValue && toValue) {
		flowEl.createSpan({ cls: 'wn-evo-old', text: fromValue });
		const newEl = flowEl.createSpan({ cls: 'wn-evo-new' });
		const chars = Array.from(toValue);
		const firstChar = chars[0] ?? '';
		const restText = chars.slice(1).join('');
		// 将右尖角与新值首字绑定为不可拆组，其余文字自然行内换行
		const leadEl = newEl.createSpan({ cls: 'wn-evo-lead' });
		const chevronEl = leadEl.createSpan({ cls: 'wn-evo-chevron' });
		chevronEl.setAttr('aria-hidden', 'true');
		setIcon(chevronEl, 'chevron-right');
		if (firstChar) {
			leadEl.appendText(firstChar);
		}
		if (restText) {
			newEl.appendText(restText);
		}
	} else {
		flowEl.createSpan({ cls: 'wn-evo-new', text: toValue || fallbackText });
	}
}

/**
 * 渲染设定演变卡片内容列表（方案 B+C：满宽柔底无边框条 + 语义文字层级 + 纤细右尖角）。
 * 时间线瀑布与设定轨迹泳道共用同一渲染结构。
 */
export function renderLoreEvolutionChanges(
	container: HTMLElement,
	changes: readonly TimelineEvolutionCardChange[],
	options: { wrapCls: string; rowCls: string }
): void {
	const chipsWrap = container.createDiv({ cls: options.wrapCls });
	for (const ch of changes) {
		const isRemoved = ch.kind === 'attr_remove' || ch.kind === 'rel_remove';
		const isRel = ch.kind === 'rel_add' || ch.kind === 'rel_remove';
		const plainSummary = ch.summary.replace(/^~~|~~$/g, '');
		const rowEl = chipsWrap.createDiv({
			cls: `${options.rowCls}${isRemoved ? ' is-removed' : ''}${isRel ? ' is-rel' : ''}`
		});

		if (isRel && ch.target) {
			rowEl.createSpan({ cls: 'wn-evo-anchor', text: ch.target });
			if (isRemoved) {
				rowEl.createSpan({ cls: 'wn-evo-removed', text: ch.toValue || plainSummary });
			} else {
				appendTransitionFlow(rowEl, ch.fromValue, ch.toValue, plainSummary);
			}
		} else if (!isRel && ch.label) {
			rowEl.createSpan({ cls: 'wn-evo-key', text: ch.label });
			if (isRemoved) {
				if (ch.toValue) {
					rowEl.createSpan({ cls: 'wn-evo-removed', text: ch.toValue });
				}
			} else {
				appendTransitionFlow(rowEl, ch.fromValue, ch.toValue, plainSummary);
			}
		} else if (isRemoved) {
			rowEl.createSpan({ cls: 'wn-evo-removed', text: plainSummary });
		} else {
			const flowEl = rowEl.createSpan({ cls: 'wn-evo-flow' });
			flowEl.createSpan({ cls: 'wn-evo-new', text: plainSummary });
		}
	}
}
