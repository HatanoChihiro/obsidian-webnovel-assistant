import { setIcon, type App, type TFile } from 'obsidian';
import { t } from '../../../i18n';
import { ChapterSorter } from '../../../services/ChapterSorter';
import type { LoreScopeBinding, LoreScopeKind } from '../../../services/lore/LoreEvolutionModel';
import type { TimelineEntry } from '../../../services/timeline/TimelineModel';
import type { AccurateCountSettings } from '../../../types/settings';
import { SearchableSelect, type SearchableSelectOption } from '../SearchableSelect';
import { SingleSelectDropdown } from '../SingleSelectDropdown';

export interface LoreScopeTimelineOption {
	time: string;
	nodeId?: string;
}

export interface LoreScopePickerData {
	chapters: string[];
	volumes: string[];
	timelineNodes: LoreScopeTimelineOption[];
}

export interface LoreScopePickerConfig {
	/** Label shown for the unbound / global option */
	globalLabel: string;
	/** Prefix label before the scope controls (e.g. "生效范围" / "解除节点") */
	fieldLabel: string;
	/** Optional whitelist of scope kinds to display */
	allowedKinds?: readonly LoreScopeKind[];
	onChange: (next?: LoreScopeBinding) => void;
}

export interface LoreScopeDataPluginLike {
	settings?: Partial<AccurateCountSettings>;
	timelineManager?: {
		loadEntries?: (bookFolder: string) => Promise<TimelineEntry[] | null>;
	};
	getVaultMarkdownFiles?: () => TFile[];
	getTrackedMarkdownFiles?: (includeLore?: boolean) => TFile[];
	isFileInStrictChapterException?: (file: TFile) => boolean;
	isPluginGeneratedFile?: (basename: string) => boolean;
	homepageManager?: { getHomepageFilePath(): string } | null;
}

/**
 * Loads ordered chapter names, volume names, and timeline nodes for scope pickers.
 * Works reliably with both full plugin instances and trimmed UI plugin contexts.
 */
export async function loadLoreScopePickerData(
	app: App,
	plugin: LoreScopeDataPluginLike | undefined,
	bookPath: string
): Promise<LoreScopePickerData> {
	const folder = bookPath === '/' ? '' : (bookPath || '').replace(/^\/+|\/+$/g, '');
	const chapters: string[] = [];
	const volumesSet = new Set<string>();

	const files = ChapterSorter.getAllChaptersOrFallback(app, plugin, folder, { fallbackWhenEmpty: true });

	for (const f of files) {
		chapters.push(f.basename);
		const normPath = f.path.replace(/^\/+/, '');
		const rel = folder && normPath.startsWith(`${folder}/`)
			? normPath.slice(folder.length + 1)
			: normPath;
		const parts = rel.split('/');
		if (parts.length > 1 && parts[0].trim()) {
			volumesSet.add(parts[0].trim());
		}
	}

	const timelineNodes: LoreScopeTimelineOption[] = [];
	if (plugin?.timelineManager?.loadEntries) {
		try {
			const entries = await plugin.timelineManager.loadEntries(folder);
			if (entries) {
				for (const e of entries) {
					const label = e.time?.trim();
					if (label) {
						timelineNodes.push({ time: label, nodeId: e.nodeId });
					}
				}
			}
		} catch {
			// Graceful fallback
		}
	}

	return {
		chapters,
		volumes: Array.from(volumesSet),
		timelineNodes
	};
}

const OPEN_END_OPTION_VALUE = '__WN_OPEN_END__';

function buildPreservedSearchableOptions(
	options: readonly SearchableSelectOption[],
	currentValue: string
): SearchableSelectOption[] {
	const result = [...options];
	if (currentValue && !result.some(opt => opt.value === currentValue)) {
		const fallbackLabel = currentValue.startsWith('name:') ? currentValue.slice(5) : currentValue;
		result.push({ value: currentValue, label: fallbackLabel });
	}
	return result;
}

function encodeTimelineOption(opt: LoreScopeTimelineOption): string {
	return opt.nodeId ? `id:${opt.nodeId}` : `name:${opt.time}`;
}

function findTimelineOptionValue(
	nodes: LoreScopeTimelineOption[],
	nodeId?: string,
	name?: string
): string {
	if (nodeId) {
		const byId = nodes.find(n => n.nodeId === nodeId);
		if (byId) return encodeTimelineOption(byId);
	}
	if (name) {
		const byName = nodes.find(n => n.time === name);
		if (byName) return encodeTimelineOption(byName);
		return `name:${name}`;
	}
	return '';
}

function decodeTimelineSelection(
	encoded: string,
	nodes: LoreScopeTimelineOption[]
): { time: string; nodeId?: string } {
	if (!encoded) return { time: '' };
	if (encoded.startsWith('id:')) {
		const id = encoded.slice(3);
		const matched = nodes.find(n => n.nodeId === id);
		return { time: matched?.time ?? '', nodeId: id };
	}
	if (encoded.startsWith('name:')) {
		const name = encoded.slice(5);
		const matched = nodes.find(n => n.time === name);
		return { time: name, nodeId: matched?.nodeId };
	}
	return { time: encoded };
}

/**
 * Renders a reusable human-readable scope picker for Lore relations and evolution stages.
 * Supports: global/unbound, chapter, chapter_range, volume, timeline, timeline_range.
 */
export function renderLoreScopePicker(
	container: HTMLElement,
	initialScope: LoreScopeBinding | undefined,
	data: LoreScopePickerData,
	config: LoreScopePickerConfig
): void {
	container.empty();
	container.addClass('wn-lore-scope-picker');

	let current: LoreScopeBinding = initialScope
		? { ...initialScope }
		: { kind: 'global' };

	container.createSpan({ cls: 'wn-lore-scope-label', text: config.fieldLabel });

	const allKindOptions: Array<{ value: LoreScopeKind; label: string }> = [
		{ value: 'global', label: config.globalLabel },
		{ value: 'chapter', label: t('modal.lore-scope-chapter') },
		{ value: 'chapter_range', label: t('modal.lore-scope-chapter-range') },
		{ value: 'volume', label: t('modal.lore-scope-volume') },
		{ value: 'timeline', label: t('modal.lore-scope-timeline') },
		{ value: 'timeline_range', label: t('modal.lore-scope-timeline-range') }
	];
	const allowedSet = config.allowedKinds ? new Set(config.allowedKinds) : null;
	const kindOptions = allowedSet
		? allKindOptions.filter(opt => allowedSet.has(opt.value) || opt.value === current.kind)
		: allKindOptions;

	const valuesWrap = container.createDiv({ cls: 'wn-lore-scope-values' });
	let activeVolumeDropdown: SingleSelectDropdown | null = null;

	const emit = () => {
		if (current.kind === 'global') {
			config.onChange(undefined);
			return;
		}
		config.onChange({ ...current });
	};

	const renderValueControls = () => {
		activeVolumeDropdown?.close();
		activeVolumeDropdown = null;
		valuesWrap.empty();
		valuesWrap.toggleClass('is-hidden', current.kind === 'global');
		if (current.kind === 'global') {
			return;
		}

		if (current.kind === 'volume') {
			const volumeOptions: Array<{ value: string; label: string }> = [
				{ value: '', label: t('modal.lore-scope-select-volume') },
				...data.volumes.map(v => ({ value: v, label: v }))
			];
			const currentVol = current.start || '';
			if (currentVol && !volumeOptions.some(o => o.value === currentVol)) {
				volumeOptions.push({ value: currentVol, label: currentVol });
			}
			activeVolumeDropdown = new SingleSelectDropdown({
				container: valuesWrap,
				cls: 'wn-lore-scope-value-select',
				ariaLabel: t('modal.lore-scope-select-volume'),
				placeholder: t('modal.lore-scope-select-volume'),
				options: volumeOptions,
				value: currentVol,
				onChange: (nextVol) => {
					current = { kind: 'volume', start: nextVol || undefined };
					emit();
				}
			});
			return;
		}

		if (current.kind === 'chapter' || current.kind === 'chapter_range') {
			const chapterOpts: SearchableSelectOption[] = data.chapters.map(c => ({ value: c, label: c }));
			const startPlaceholder = current.kind === 'chapter_range'
				? t('modal.lore-scope-select-start-chapter')
				: t('modal.lore-scope-select-chapter');
			new SearchableSelect({
				container: valuesWrap,
				cls: 'wn-lore-scope-value-select',
				compact: true,
				ariaLabel: startPlaceholder,
				placeholder: startPlaceholder,
				emptyOptionLabel: startPlaceholder,
				options: buildPreservedSearchableOptions(chapterOpts, current.start || ''),
				value: current.start || '',
				onChange: (value) => {
					current = {
						...current,
						start: value || undefined
					};
					emit();
				}
			});

			if (current.kind === 'chapter_range') {
				const sep = valuesWrap.createSpan({ cls: 'wn-lore-scope-tilde' });
				sep.setAttr('aria-hidden', 'true');
				setIcon(sep, 'chevron-right');
				const endChapterOpts: SearchableSelectOption[] = [
					{ value: OPEN_END_OPTION_VALUE, label: t('modal.lore-scope-final-chapter') },
					...chapterOpts
				];
				const endVal = current.openEnd ? OPEN_END_OPTION_VALUE : (current.end || '');
				new SearchableSelect({
					container: valuesWrap,
					cls: 'wn-lore-scope-value-select',
					compact: true,
					ariaLabel: t('modal.lore-scope-select-end-chapter'),
					placeholder: t('modal.lore-scope-select-end-chapter'),
					emptyOptionLabel: t('modal.lore-scope-select-end-chapter'),
					options: buildPreservedSearchableOptions(endChapterOpts, endVal),
					value: endVal,
					onChange: (value) => {
						if (value === OPEN_END_OPTION_VALUE) {
							current = {
								...current,
								end: undefined,
								openEnd: true
							};
						} else {
							current = {
								...current,
								end: value || undefined,
								openEnd: undefined
							};
						}
						emit();
					}
				});
			}
			return;
		}

		if (current.kind === 'timeline' || current.kind === 'timeline_range') {
			const tlOpts: SearchableSelectOption[] = data.timelineNodes.map(n => ({
				value: encodeTimelineOption(n),
				label: n.time
			}));

			const startVal = findTimelineOptionValue(data.timelineNodes, current.nodeId, current.start);
			const startPlaceholder = current.kind === 'timeline_range'
				? t('modal.lore-scope-select-start-node')
				: t('modal.lore-scope-select-node');
			new SearchableSelect({
				container: valuesWrap,
				cls: 'wn-lore-scope-value-select',
				compact: true,
				ariaLabel: startPlaceholder,
				placeholder: startPlaceholder,
				emptyOptionLabel: startPlaceholder,
				options: buildPreservedSearchableOptions(tlOpts, startVal),
				value: startVal,
				onChange: (value) => {
					const decoded = decodeTimelineSelection(value, data.timelineNodes);
					current = {
						...current,
						start: decoded.time || undefined,
						nodeId: decoded.nodeId
					};
					emit();
				}
			});

			if (current.kind === 'timeline_range') {
				const sep = valuesWrap.createSpan({ cls: 'wn-lore-scope-tilde' });
				sep.setAttr('aria-hidden', 'true');
				setIcon(sep, 'chevron-right');
				const endTlOpts: SearchableSelectOption[] = [
					{ value: OPEN_END_OPTION_VALUE, label: t('modal.lore-scope-final-node') },
					...tlOpts
				];
				const endVal = current.openEnd
					? OPEN_END_OPTION_VALUE
					: findTimelineOptionValue(data.timelineNodes, current.endNodeId, current.end);
				new SearchableSelect({
					container: valuesWrap,
					cls: 'wn-lore-scope-value-select',
					compact: true,
					ariaLabel: t('modal.lore-scope-select-end-node'),
					placeholder: t('modal.lore-scope-select-end-node'),
					emptyOptionLabel: t('modal.lore-scope-select-end-node'),
					options: buildPreservedSearchableOptions(endTlOpts, endVal),
					value: endVal,
					onChange: (value) => {
						if (value === OPEN_END_OPTION_VALUE) {
							current = {
								...current,
								end: undefined,
								endNodeId: undefined,
								openEnd: true
							};
						} else {
							const decoded = decodeTimelineSelection(value, data.timelineNodes);
							current = {
								...current,
								end: decoded.time || undefined,
								endNodeId: decoded.nodeId,
								openEnd: undefined
							};
						}
						emit();
					}
				});
			}
		}
	};

	new SingleSelectDropdown({
		container,
		cls: 'wn-lore-scope-kind-select',
		ariaLabel: config.fieldLabel,
		options: kindOptions,
		value: current.kind,
		onChange: (nextVal) => {
			const nextKind = nextVal as LoreScopeKind;
			if (nextKind === 'global') {
				current = { kind: 'global' };
			} else {
				current = { kind: nextKind };
			}
			renderValueControls();
			emit();
		}
	});
	// Keep fieldLabel -> kindSelect -> valuesWrap DOM order
	container.appendChild(valuesWrap);

	renderValueControls();
}
