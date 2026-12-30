import { setIcon, setTooltip } from 'obsidian';
import { t } from '../../i18n';
import {
	ChapterDiffEngine,
	isFormattingOnlyRow,
	type ChapterDiffResult,
} from '../../services/ChapterDiffEngine';
import {
	renderDiffRowOp,
	renderYamlDiffDetailsOp,
} from '../snapshot/ChapterSnapshotDiffHelper';

export interface CloudDiffRenderOptions {
	isCancelled?: () => boolean;
	unified?: boolean;
	initialOnlyDifferences?: boolean;
	leftLabel?: string;
	rightLabel?: string;
}

const UNIFIED_BREAKPOINT_PX = 560;

export async function renderCloudDiff(
	diffEl: HTMLElement,
	localText: string,
	cloudText: string,
	options?: CloudDiffRenderOptions
): Promise<ChapterDiffResult | null> {
	const localNormalized = localText.replace(/\r\n/g, '\n');
	const cloudNormalized = cloudText.replace(/\r\n/g, '\n');

	if (options?.isCancelled?.() || !diffEl.isConnected) {
		return null;
	}

	let result: ChapterDiffResult;
	try {
		result = await ChapterDiffEngine.computeDiff(localNormalized, cloudNormalized, {
			isCancelled: options?.isCancelled,
		});
	} catch (err) {
		if (options?.isCancelled?.() || (err instanceof Error && err.message === 'Diff computation cancelled')) {
			return null;
		}
		throw err;
	}

	if (options?.isCancelled?.() || !diffEl.isConnected) {
		return null;
	}

	const doc = diffEl.ownerDocument ?? activeDocument;
	const isUnified =
		options?.unified ??
		(Boolean(doc.body?.classList.contains('is-phone')) ||
			(diffEl.clientWidth > 0 && diffEl.clientWidth < UNIFIED_BREAKPOINT_PX));

	diffEl.empty();
	const host = diffEl.createDiv({ cls: 'wn-cloud-diff-host' });
	if (isUnified) {
		host.addClass('is-unified-view');
	}

	if (!result.hasDifferences) {
		const emptyEl = host.createDiv({ cls: 'wn-cloud-diff-empty' });
		const iconEl = emptyEl.createSpan({ cls: 'wn-snapshot-empty-icon' });
		setIcon(iconEl, 'check-circle');
		emptyEl.createSpan({ text: t('cloud.relay-diff-identical') });
		return result;
	}

	let showOnlyDifferences = options?.initialOnlyDifferences ?? true;
	let yamlOpen = false;
	let targets: HTMLElement[][] = [];
	let currentDiffIndex = -1;

	const toolbar = host.createDiv({ cls: 'wn-cloud-diff-toolbar' });
	const summaryEl = toolbar.createSpan({ cls: 'wn-cloud-diff-summary' });

	const controls = toolbar.createDiv({ cls: 'wn-cloud-diff-controls' });
	const toggleBtn = controls.createEl('button', {
		type: 'button',
		cls: 'wn-cloud-diff-toggle',
		text: t('snapshot.only-differences'),
	});

	const prevBtn = controls.createEl('button', {
		type: 'button',
		cls: 'clickable-icon wn-cloud-diff-nav-btn',
		attr: { 'aria-label': t('snapshot.prev-diff') },
	});
	setIcon(prevBtn, 'chevron-up');
	setTooltip(prevBtn, t('snapshot.prev-diff'));

	const counterEl = controls.createSpan({ cls: 'wn-cloud-diff-counter' });

	const nextBtn = controls.createEl('button', {
		type: 'button',
		cls: 'clickable-icon wn-cloud-diff-nav-btn',
		attr: { 'aria-label': t('snapshot.next-diff') },
	});
	setIcon(nextBtn, 'chevron-down');
	setTooltip(nextBtn, t('snapshot.next-diff'));

	if (!isUnified) {
		const columnsEl = host.createDiv({ cls: 'wn-cloud-diff-columns' });
		columnsEl.createSpan({ cls: 'wn-cloud-diff-col-cue' });
		columnsEl.createSpan({
			cls: 'wn-cloud-diff-col',
			text: options?.leftLabel ?? t('cloud.diff-side-local'),
		});
		columnsEl.createSpan({
			cls: 'wn-cloud-diff-col',
			text: options?.rightLabel ?? t('cloud.diff-side-cloud'),
		});
	}

	const bodyEl = host.createDiv({ cls: 'wn-cloud-diff-body' });

	const clearCurrentHighlight = () => {
		if (currentDiffIndex < 0 || currentDiffIndex >= targets.length) return;
		for (const el of targets[currentDiffIndex]) {
			el.classList.remove('is-current-diff');
		}
	};

	const updateToolbarState = () => {
		summaryEl.setText(t('cloud.diff-count', { count: String(targets.length) }));
		toggleBtn.classList.toggle('is-active', showOnlyDifferences);
		toggleBtn.setAttribute('aria-pressed', String(showOnlyDifferences));
		const hasTargets = targets.length > 0;
		prevBtn.disabled = !hasTargets;
		nextBtn.disabled = !hasTargets;
		const displayIdx = hasTargets && currentDiffIndex >= 0 ? currentDiffIndex + 1 : 0;
		counterEl.setText(`${displayIdx}/${targets.length}`);
	};

	const navigateDiff = (delta: -1 | 1) => {
		if (targets.length === 0) return;
		clearCurrentHighlight();
		if (currentDiffIndex < 0) {
			currentDiffIndex = delta > 0 ? 0 : targets.length - 1;
		} else {
			currentDiffIndex = (currentDiffIndex + delta + targets.length) % targets.length;
		}
		const group = targets[currentDiffIndex];
		const anchor = group[0];
		if (anchor) {
			const parentDetails = anchor.closest('details');
			if (parentDetails && !parentDetails.open) {
				parentDetails.open = true;
				yamlOpen = true;
			}
			for (const el of group) {
				el.classList.add('is-current-diff');
			}
			anchor.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
		}
		counterEl.setText(`${currentDiffIndex + 1}/${targets.length}`);
	};

	const renderBody = () => {
		targets = [];
		currentDiffIndex = -1;
		bodyEl.empty();

		const onlyFormattingChanges =
			showOnlyDifferences &&
			!result.yamlDiff?.hasDifferences &&
			!result.rows.some(row => row.type !== 'unchanged' && !isFormattingOnlyRow(row));

		if (onlyFormattingChanges) {
			const emptyMsg = bodyEl.createDiv('wn-snapshot-empty-msg');
			const icon = emptyMsg.createSpan('wn-snapshot-empty-icon');
			setIcon(icon, 'check-circle');
			emptyMsg.createSpan({ text: t('snapshot.no-text-diff') });
		}

		if (result.yamlDiff?.hasDifferences) {
			renderYamlDiffDetailsOp(bodyEl, result.yamlDiff, targets, {
				showOnlyDifferences,
				open: yamlOpen,
				onToggle: open => {
					yamlOpen = open;
				},
			});
		}

		const rowsContainer = bodyEl.createDiv('wn-snapshot-rows-container');
		const presentation = {
			isPhonePortrait: isUnified,
			showOnlyDifferences,
			isSingleView: false,
		};
		for (const row of result.rows) {
			renderDiffRowOp(doc, rowsContainer, row, targets, presentation);
		}

		updateToolbarState();
	};

	toggleBtn.addEventListener('click', () => {
		showOnlyDifferences = !showOnlyDifferences;
		renderBody();
	});

	prevBtn.addEventListener('click', () => {
		navigateDiff(-1);
	});

	nextBtn.addEventListener('click', () => {
		navigateDiff(1);
	});

	renderBody();
	return result;
}
