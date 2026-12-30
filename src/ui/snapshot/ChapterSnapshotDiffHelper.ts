import { setIcon } from 'obsidian';
import { t } from '../../i18n';
import { isFormattingOnlyRow, type AlignedDiffRow, type ChapterDiffResult, type YamlDiffResult } from '../../services/ChapterDiffEngine';

export interface DiffPresentationState {
	isPhonePortrait: boolean;
	showOnlyDifferences: boolean;
	isSingleView: boolean;
}

export interface ChapterSnapshotDiffContext {
	win: Window;
	doc: Document;
	diffContainerEl: HTMLElement;
	isPhonePortrait: boolean;
	showOnlyDifferences: boolean;
	isSingleView: boolean;
	isDestroyed: boolean;
	diffGeneration: number;
	renderGeneration: number;
	boundYamlToggle: (() => void) | null;
	navigationTargets: HTMLElement[][];
	onYamlToggle: () => void;
	cancelScrollRaf: () => void;
	updateObservedContentRoot: (nextRoot: HTMLElement | null) => void;
	invalidateNavigationLayout: () => void;
	updateNavigationButtons: () => void;
	renderDiffRow: (
		container: HTMLElement,
		row: AlignedDiffRow,
		targets: HTMLElement[][],
		presentation: DiffPresentationState
	) => void;
}

export function renderYamlDiffDetailsOp(
	container: HTMLElement,
	yamlDiff: YamlDiffResult,
	targets: HTMLElement[][],
	options: {
		showOnlyDifferences: boolean;
		open?: boolean;
		onToggle?: (open: boolean) => void;
	}
): HTMLDetailsElement {
	const yamlDetails = container.createEl('details', { cls: 'wn-snapshot-yaml-details' });
	yamlDetails.open = Boolean(options.open);
	const summary = yamlDetails.createEl('summary', { cls: 'wn-snapshot-yaml-summary' });
	const yamlIcon = summary.createSpan('wn-snapshot-yaml-icon');
	setIcon(yamlIcon, 'code');
	summary.createSpan({ text: t('snapshot.yaml-attributes') });

	if (options.onToggle) {
		yamlDetails.addEventListener('toggle', () => options.onToggle?.(yamlDetails.open));
	}
	let yamlGroup: HTMLElement[] | null = null;
	const yamlBody = yamlDetails.createDiv('wn-snapshot-yaml-body');
	for (const change of yamlDiff.changes) {
		if (!change.added && !change.removed) {
			yamlGroup = null;
			if (options.showOnlyDifferences) continue;
		}
		const lineEl = yamlBody.createDiv('wn-snapshot-yaml-line');
		if (change.added) {
			lineEl.addClass('is-added');
			lineEl.createSpan({ cls: 'wn-snapshot-yaml-cue', text: '+' });
		} else if (change.removed) {
			lineEl.addClass('is-deleted');
			lineEl.createSpan({ cls: 'wn-snapshot-yaml-cue', text: '-' });
		} else {
			lineEl.addClass('is-unchanged');
			lineEl.createSpan({ cls: 'wn-snapshot-yaml-cue', text: ' ' });
		}
		lineEl.createSpan({ cls: 'wn-snapshot-yaml-text', text: change.value });
		if (change.added || change.removed) {
			if (!yamlGroup) {
				yamlGroup = [];
				targets.push(yamlGroup);
			}
			yamlGroup.push(lineEl);
		}
	}
	return yamlDetails;
}

export async function renderDiffDomOp(
	ctx: ChapterSnapshotDiffContext,
	generation: number,
	result: ChapterDiffResult | null
): Promise<void> {
	const renderGen = (ctx.renderGeneration = (ctx.renderGeneration ?? 0) + 1);
	const prevScrollTop = ctx.diffContainerEl.scrollTop ?? 0;
	const prevScrollLeft = ctx.diffContainerEl.scrollLeft ?? 0;

	const targets: HTMLElement[][] = [];
	const content = (ctx.win as Window & { createDiv: typeof createDiv }).createDiv();
	const yamlOpen = ctx.diffContainerEl.querySelector<HTMLDetailsElement>('details')?.open ?? false;

	if (!result) {
		return;
	}

	const isPhonePortrait = Boolean(ctx.isPhonePortrait);
	const showOnlyDifferences = Boolean(ctx.showOnlyDifferences);
	const isSingleView = Boolean(ctx.isSingleView);
	const presentation: DiffPresentationState = { isPhonePortrait, showOnlyDifferences, isSingleView };

	const onlyFormattingChanges = showOnlyDifferences
		&& !result.yamlDiff?.hasDifferences
		&& !result.rows.some(row => row.type !== 'unchanged' && !isFormattingOnlyRow(row));
	if (!result.hasDifferences || onlyFormattingChanges) {
		const emptyMsg = content.createDiv('wn-snapshot-empty-msg');
		const icon = emptyMsg.createSpan('wn-snapshot-empty-icon');
		setIcon(icon, 'check-circle');
		emptyMsg.createSpan({ text: t(result.hasDifferences ? 'snapshot.no-text-diff' : 'snapshot.no-diff') });
	}

	if (result.yamlDiff && result.yamlDiff.hasDifferences) {
		const onToggle = ctx.boundYamlToggle ?? (() => ctx.onYamlToggle());
		renderYamlDiffDetailsOp(content, result.yamlDiff, targets, {
			showOnlyDifferences,
			open: yamlOpen,
			onToggle: () => onToggle(),
		});
	}

	const rowsContainer = content.createDiv('wn-snapshot-rows-container');

	for (let index = 0; index < result.rows.length; index++) {
		if (index > 0 && index % 40 === 0) {
			await new Promise<void>(resolve => ctx.win.setTimeout(resolve, 0));
			if (generation !== ctx.diffGeneration || renderGen !== ctx.renderGeneration || ctx.isDestroyed) return;
		}
		ctx.renderDiffRow(rowsContainer, result.rows[index], targets, presentation);
	}
	if (generation !== ctx.diffGeneration || renderGen !== ctx.renderGeneration || ctx.isDestroyed) return;
	ctx.cancelScrollRaf();
	ctx.diffContainerEl.empty();
	ctx.diffContainerEl.appendChild(content);
	ctx.updateObservedContentRoot(content);
	ctx.diffContainerEl.scrollTop = prevScrollTop;
	ctx.diffContainerEl.scrollLeft = prevScrollLeft;
	ctx.navigationTargets = targets;
	ctx.invalidateNavigationLayout();
	ctx.updateNavigationButtons();
}

export function renderDiffRowOp(
	doc: Document,
	container: HTMLElement,
	row: AlignedDiffRow,
	targets: HTMLElement[][],
	presentation: DiffPresentationState
): void {
	const { isPhonePortrait, showOnlyDifferences, isSingleView } = presentation;
	const formattingOnly = isFormattingOnlyRow(row);
	if (showOnlyDifferences && (row.type === 'unchanged' || formattingOnly)) return;
	const single = isSingleView && !isPhonePortrait;
	if (single && row.leftLines.length === 0) return;
	const rowEl = container.createDiv(`wn-snapshot-row is-${row.type}`);
	const cueEl = rowEl.createSpan('wn-snapshot-row-cue');
	if (row.type === 'split') cueEl.setText(t('snapshot.split-cue'));
	else if (row.type === 'merge') cueEl.setText(t('snapshot.merge-cue'));
	else if (row.type === 'added') cueEl.setText('+');
	else if (row.type === 'deleted') cueEl.setText('-');
	else if (row.type === 'modified') cueEl.setText('~');
	const leftSide = rowEl.createDiv(isPhonePortrait ? 'wn-snapshot-side wn-snapshot-side-unified' : 'wn-snapshot-side wn-snapshot-side-left');
	const rightSide = isPhonePortrait ? leftSide : rowEl.createDiv('wn-snapshot-side wn-snapshot-side-right');
	if (single) {
		leftSide.setText(row.leftLines.join(''));
		return;
	}
	if (row.type === 'unchanged') {
		leftSide.appendChild(doc.createTextNode(row.leftLines.join('')));
		if (rightSide !== leftSide) rightSide.appendChild(doc.createTextNode(row.rightLines.join('')));
		return;
	}
	if (formattingOnly) {
		rowEl.addClass('is-format-only');
		cueEl.setText(t('snapshot.whitespace-cue'));
		cueEl.setAttribute('aria-label', t('snapshot.whitespace-description'));
		const leftLines = isPhonePortrait && row.rightLines.length > 0 ? row.rightLines : row.leftLines;
		leftSide.setText(leftLines.join(''));
		if (rightSide !== leftSide) rightSide.setText(row.rightLines.join(''));
		targets.push([cueEl]);
		return;
	}
	const register = (group: HTMLElement[]) => {
		if (group.some(el => /\S/u.test(el.textContent ?? ''))) targets.push(group);
	};
	if (row.type === 'deleted' || row.type === 'added') {
		const added = row.type === 'added';
		const el = (added ? rightSide : leftSide).createEl(added ? 'ins' : 'del', { cls: added ? 'wn-diff-ins' : 'wn-diff-del' });
		el.setText((added ? row.rightLines : row.leftLines).join(''));
		targets.push([el]);
		return;
	}
	const changes = row.charDiff;
	if (!changes) {
		rowEl.addClass('is-whole-rewrite');
		const del = leftSide.createEl('del', { cls: 'wn-diff-del', text: row.leftLines.join('') });
		const ins = rightSide.createEl('ins', { cls: 'wn-diff-ins', text: row.rightLines.join('') });
		targets.push([ins, del]);
	} else {
		const onlyWhitespace = changes.filter(change => change.added || change.removed).every(change => !/\S/u.test(change.value));
		let group: HTMLElement[] = [];
		for (const chunk of changes) {
			if (chunk.added || chunk.removed) {
				const el = (chunk.added ? rightSide : leftSide).createEl(chunk.added ? 'ins' : 'del', { cls: chunk.added ? 'wn-diff-ins' : 'wn-diff-del', text: chunk.value });
				group.push(el);
			} else {
				if (!onlyWhitespace) register(group);
				group = [];
				leftSide.appendChild(doc.createTextNode(chunk.value));
				if (rightSide !== leftSide) rightSide.appendChild(doc.createTextNode(chunk.value));
			}
		}
		if (onlyWhitespace) {
			targets.push([cueEl]);
		} else register(group);
	}
	if (row.exceedsLimit) rowEl.createSpan({ cls: 'wn-snapshot-limit-notice', text: t('snapshot.character-diff-limit') });
}
