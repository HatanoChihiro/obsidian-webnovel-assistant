import { setIcon, setTooltip } from 'obsidian';
import { t } from '../../../i18n';
import { getLoreLabel } from '../../../i18n/data-keys';
import type { LoreSnapshot } from '../../../services/CharacterManager';
import type {
	EffectiveLoreState,
	LoreAttributeTimelineEntry,
	LoreRelationTimelineEntry
} from '../../../services/lore/LoreEvolutionService';

/**
 * Builds a clean Markdown chunk representing the resolved effective state (latest or at chapter),
 * excluding raw `### 演变` source blocks. Relations are emitted as list items so each relation
 * renders as an independent `<li>` for clean per-row inline evolution expansion.
 */
export function buildEffectiveMarkdownChunk(
	snapshot: LoreSnapshot,
	state: EffectiveLoreState
): string {
	const parts: string[] = [];
	const baseLines: string[] = [];

	if (snapshot.type.trim()) {
		baseLines.push(`**${getLoreLabel('type')}**：${snapshot.type.trim()}`);
	}

	if (state.effectiveBody.trim()) {
		baseLines.push(state.effectiveBody.trim());
	}

	if (baseLines.length > 0) {
		parts.push(baseLines.join('\n'));
	}

	if (state.effectiveRelations.length > 0 || state.endedRelationTargets.length > 0 || snapshot.relationProse) {
		const heading = snapshot.relationHeading || getLoreLabel('relation');
		const relLines: string[] = [`### ${heading}`];
		if (snapshot.relationProse) {
			relLines.push(snapshot.relationProse);
		}
		for (const rel of state.effectiveRelations) {
			const targetText = rel.rawTarget || rel.target;
			relLines.push(`**${rel.label}**：${targetText}`);
		}
		for (const ended of state.endedRelationTargets) {
			const targetText = ended.rawTarget || ended.target;
			relLines.push(`~~**${ended.lastLabel}**：${targetText}~~`);
		}
		parts.push(relLines.join('\n'));
	}

	return parts.join('\n\n').trim();
}

export function renderLoreEvolutionStatusBar(
	container: HTMLElement,
	params: {
		mode: 'chapter' | 'latest';
		chapterName: string;
		hasDifferencesFromLatest: boolean;
		onToggleMode: () => void;
	}
): void {
	const bar = container.createDiv({ cls: 'wn-lore-evo-status-bar' });
	const badge = bar.createSpan({ cls: 'wn-lore-evo-status-badge' });
	if (params.mode === 'chapter') {
		badge.setText(`${t('lore.hover-chapter-state')} · ${params.chapterName}`);
		badge.addClass('is-chapter');
	} else {
		badge.setText(t('lore.hover-latest-state'));
		badge.addClass('is-latest');
	}

	if (params.hasDifferencesFromLatest) {
		const toggleBtn = bar.createEl('button', {
			cls: 'wn-lore-evo-status-toggle',
			text: params.mode === 'chapter'
				? t('lore.hover-latest-state')
				: t('lore.hover-back-to-chapter')
		});
		toggleBtn.setAttr('type', 'button');
		toggleBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			params.onToggleMode();
		});
	}
}

function attachInlineToggleToElement(
	hostEl: HTMLElement,
	buildDrawerContent: (drawerEl: HTMLElement) => void
): void {
	hostEl.addClass('wn-lore-inline-evo-host');

	// Wrap original inline nodes so the expand button stays vertically centered with the row content
	const existingNodes = Array.from(hostEl.childNodes);
	const rowEl = hostEl.createDiv({ cls: 'wn-lore-inline-evo-row' });
	const contentEl = rowEl.createSpan({ cls: 'wn-lore-inline-evo-content' });
	for (const node of existingNodes) {
		contentEl.appendChild(node);
	}

	const toggleBtn = rowEl.createEl('button', { cls: 'wn-lore-inline-evo-btn' });
	toggleBtn.setAttr('type', 'button');
	toggleBtn.setAttr('aria-expanded', 'false');
	toggleBtn.setAttr('aria-label', t('lore.inline-expand-evolution'));
	setTooltip(toggleBtn, t('lore.inline-expand-evolution'));
	setIcon(toggleBtn, 'chevron-right');

	const drawerEl = hostEl.createDiv({ cls: 'wn-lore-inline-evo-drawer' });
	drawerEl.hide();
	buildDrawerContent(drawerEl);

	let expanded = false;
	toggleBtn.addEventListener('click', (e) => {
		e.stopPropagation();
		e.preventDefault();
		expanded = !expanded;
		hostEl.toggleClass('is-evo-expanded', expanded);
		toggleBtn.setAttr('aria-expanded', expanded ? 'true' : 'false');
		if (expanded) drawerEl.show();
		else drawerEl.hide();
	});
}

function renderAttributeTimelineDrawer(drawerEl: HTMLElement, timeline: LoreAttributeTimelineEntry[]): void {
	for (const step of timeline) {
		const item = drawerEl.createDiv({ cls: 'wn-lore-inline-evo-step' });
		const valSpan = item.createSpan({
			cls: `wn-lore-inline-evo-val${step.removed ? ' is-removed' : ''}`,
			text: step.removed ? step.key : step.value
		});
		if (step.removed) valSpan.addClass('is-removed');

		const tagText = step.isBase
			? t('lore.inline-base-label')
			: (step.scopeLabel || step.freeTitle || '');
		if (tagText) {
			item.createSpan({ cls: 'wn-lore-inline-evo-scope', text: tagText });
		}
	}
}

function renderRelationTimelineDrawer(drawerEl: HTMLElement, timeline: LoreRelationTimelineEntry[]): void {
	for (const step of timeline) {
		const item = drawerEl.createDiv({ cls: 'wn-lore-inline-evo-step' });
		const valSpan = item.createSpan({
			cls: `wn-lore-inline-evo-val${step.removed && !step.removedAtLabel ? ' is-removed' : ''}`,
			text: step.label
		});
		if (step.removed && !step.removedAtLabel) valSpan.addClass('is-removed');

		if (step.scopeLabel) {
			item.createSpan({ cls: 'wn-lore-inline-evo-scope', text: step.scopeLabel });
		}
		if (step.removedAtLabel) {
			item.createSpan({
				cls: 'wn-lore-inline-evo-scope is-removed',
				text: `${getLoreLabel('scopeRemoved')}：${step.removedAtLabel}`
			});
		}
	}
}

const RELATION_HEADING_TEXT_REGEX = /^(?:关系|關係|関係性?|relations?)$/i;

/**
 * Enhances rendered lore card Markdown in-place:
 * - Each attribute row with evolution history gets a right-side expand button revealing its timeline.
 * - Each relation row with evolution history gets a right-side expand button revealing its timeline.
 * - Rows without evolution history remain untouched with no extra controls.
 */
export function attachInlineEvolutionExpanders(
	markdownContainer: HTMLElement,
	state: EffectiveLoreState
): void {
	if (state.attributeTimelines.size === 0 && state.relationTimelines.size === 0) {
		return;
	}

	const children = Array.from(markdownContainer.children) as HTMLElement[];
	let inRelationSection = false;

	const tryAttachAttrExpander = (el: HTMLElement) => {
		const text = (el.textContent || '').trim();
		const match = text.match(/^([^\n:：]+?)\s*[:：]\s*(.*)$/);
		if (!match) return;
		const normKey = match[1].trim().toLowerCase();
		const timeline = state.attributeTimelines.get(normKey);
		if (!timeline || timeline.length === 0) return;
		attachInlineToggleToElement(el, (drawer) => renderAttributeTimelineDrawer(drawer, timeline));
	};

	const tryAttachRelExpander = (el: HTMLElement) => {
		const linkEl = el.querySelector<HTMLElement>('.internal-link');
		let targetName = linkEl?.textContent?.trim() || '';
		if (!targetName) {
			const text = (el.textContent || '').trim();
			const match = text.match(/^[^\n:：]+?\s*[:：]\s*(.+)$/);
			if (match) targetName = match[1].trim();
		}
		const normTarget = targetName.toLowerCase();
		if (!normTarget) return;
		const timeline = state.relationTimelines.get(normTarget);
		if (!timeline || timeline.length === 0) return;
		attachInlineToggleToElement(el, (drawer) => renderRelationTimelineDrawer(drawer, timeline));
	};

	const processParagraphWithLines = (
		pEl: HTMLElement,
		hasMatchOnLine: (lineNodes: ChildNode[]) => boolean,
		attachFn: (el: HTMLElement) => void
	) => {
		const hasBr = Boolean(pEl.querySelector('br'));
		if (!hasBr) {
			attachFn(pEl);
			return;
		}
		const rawNodes = Array.from(pEl.childNodes);
		const lines: ChildNode[][] = [[]];
		for (const node of rawNodes) {
			if (node.nodeType === 1 && (node as HTMLElement).tagName.toUpperCase() === 'BR') {
				lines.push([]);
			} else {
				lines[lines.length - 1].push(node);
			}
		}
		if (!lines.some(hasMatchOnLine)) return;
		pEl.addClass('wn-lore-inline-lines');
		pEl.empty();
		for (const lineNodes of lines) {
			const lineDiv = pEl.createDiv({ cls: 'wn-lore-inline-line' });
			for (const n of lineNodes) {
				lineDiv.appendChild(n);
			}
			attachFn(lineDiv);
		}
	};

	const hasAttrMatchOnLine = (lineNodes: ChildNode[]): boolean => {
		const lineText = lineNodes.map(n => n.textContent || '').join('').trim();
		const m = lineText.match(/^([^\n:：]+?)\s*[:：]\s*(.*)$/);
		return Boolean(m && state.attributeTimelines.has(m[1].trim().toLowerCase()));
	};

	const hasRelMatchOnLine = (lineNodes: ChildNode[]): boolean => {
		let targetName = '';
		for (const n of lineNodes) {
			if (n.nodeType === 1) {
				const el = n as HTMLElement;
				const link = el.hasClass('internal-link') ? el : el.querySelector<HTMLElement>('.internal-link');
				if (link?.textContent?.trim()) {
					targetName = link.textContent.trim();
					break;
				}
			}
		}
		if (!targetName) {
			const lineText = lineNodes.map(n => n.textContent || '').join('').trim();
			const m = lineText.match(/^[^\n:：]+?\s*[:：]\s*(.+)$/);
			if (m) targetName = m[1].trim();
		}
		return Boolean(targetName && state.relationTimelines.has(targetName.toLowerCase()));
	};

	for (const child of children) {
		const tag = child.tagName.toUpperCase();
		if (/^H[1-6]$/.test(tag)) {
			const headingText = (child.textContent || '').trim();
			inRelationSection = RELATION_HEADING_TEXT_REGEX.test(headingText);
			continue;
		}

		if (inRelationSection) {
			if (tag === 'UL' || tag === 'OL') {
				const listItems = Array.from(child.querySelectorAll<HTMLElement>(':scope > li'));
				for (const li of listItems) {
					tryAttachRelExpander(li);
				}
			} else if (tag === 'P') {
				processParagraphWithLines(child, hasRelMatchOnLine, tryAttachRelExpander);
			}
		} else {
			if (tag === 'UL' || tag === 'OL') {
				const listItems = Array.from(child.querySelectorAll<HTMLElement>(':scope > li'));
				for (const li of listItems) {
					tryAttachAttrExpander(li);
				}
			} else if (tag === 'P') {
				processParagraphWithLines(child, hasAttrMatchOnLine, tryAttachAttrExpander);
			}
		}
	}
}
