import { setIcon, type App, type Component, type TFile } from 'obsidian';
import type { ParsedForeshadowingEntry } from '../../types/foreshadowing';
import { getFileVolumePath } from '../../utils/chapterDisplayOrder';
import { runChunkedRender } from '../../utils/chunkedRender';
import { ChapterCard, type ChapterCardPlugin } from './ChapterCard';

export type CorkboardGridPlugin = ChapterCardPlugin;

export interface CorkboardGridOptions {
	app: App;
	plugin: ChapterCardPlugin;
	container: HTMLElement;
	files: TFile[];
	foreshadowingMap: Map<string, ParsedForeshadowingEntry[]>;
	draggable: boolean;
	currentBookPath: string;
	onSaveStateChange: (isSaving: boolean) => void;
	hideVolumeHeaders?: boolean;
	groupVolumeCards?: boolean;
	maxLoreLines?: number;
	ownerComponent?: Component;
	shouldContinue?: () => boolean;
	syncThreshold?: number;
	initialChunkSize?: number;
}

const DEFAULT_CORKBOARD_SYNC_THRESHOLD = 60;
const DEFAULT_CORKBOARD_INITIAL_CHUNK = 36;
const DEFAULT_CORKBOARD_MAX_PER_FRAME = 24;

interface VolumeGroupState {
	volume: string;
	totalCount: number;
	collapsed: boolean;
	cards: HTMLElement[];
	cardsContainer: HTMLElement | null;
	initialized: boolean;
	inBatchFragment: boolean;
}

export class CorkboardGridRenderer {
	static render(options: CorkboardGridOptions): void {
		const {
			app,
			plugin,
			container,
			files,
			foreshadowingMap,
			draggable,
			currentBookPath,
			onSaveStateChange,
			maxLoreLines,
			ownerComponent,
			shouldContinue,
			syncThreshold = DEFAULT_CORKBOARD_SYNC_THRESHOLD,
			initialChunkSize = DEFAULT_CORKBOARD_INITIAL_CHUNK
		} = options;
		const volumeCollapsedCardClass = 'is-volume-collapsed';
		const groupVolumeCards = Boolean(options.groupVolumeCards);

		// 按分卷分组（Map 保障 O(N) 插入顺序分组）
		const volumeGroupMap = new Map<string, { volume: string; files: TFile[] }>();
		const orderedGroups: Array<{ volume: string; files: TFile[] }> = [];

		for (const file of files) {
			const currentVolume = getFileVolumePath(file, currentBookPath);

			let group = volumeGroupMap.get(currentVolume);
			if (!group) {
				group = { volume: currentVolume, files: [] };
				volumeGroupMap.set(currentVolume, group);
				orderedGroups.push(group);
			}
			group.files.push(file);
		}

		const tasks: Array<{ groupState: VolumeGroupState; file: TFile }> = [];
		for (const group of orderedGroups) {
			const groupState: VolumeGroupState = {
				volume: group.volume,
				totalCount: group.files.length,
				collapsed: false,
				cards: [],
				cardsContainer: null,
				initialized: false,
				inBatchFragment: false
			};
			for (const file of group.files) {
				tasks.push({ groupState, file });
			}
		}

		const win = container.ownerDocument?.defaultView;
		const canCreateFragment = typeof win?.createFragment === 'function';
		let batchFragment: DocumentFragment | null = null;
		const perGroupFragments = new Map<HTMLElement, DocumentFragment>();

		const getBatchRoot = (): HTMLElement => {
			if (!canCreateFragment || !win) return container;
			if (!batchFragment) {
				batchFragment = win.createFragment();
			}
			return batchFragment as unknown as HTMLElement;
		};

		const getGroupCardTarget = (groupState: VolumeGroupState): HTMLElement => {
			if (!groupVolumeCards) {
				return getBatchRoot();
			}
			const cardsContainer = groupState.cardsContainer ?? container;
			if (!canCreateFragment || !win || groupState.inBatchFragment) {
				return cardsContainer;
			}
			let frag = perGroupFragments.get(cardsContainer);
			if (!frag) {
				frag = win.createFragment();
				perGroupFragments.set(cardsContainer, frag);
			}
			return frag as unknown as HTMLElement;
		};

		const initializedInCurrentBatch: VolumeGroupState[] = [];
		const ensureGroupInitialized = (groupState: VolumeGroupState): void => {
			if (groupState.initialized) return;
			groupState.initialized = true;
			if (canCreateFragment) {
				groupState.inBatchFragment = true;
				initializedInCurrentBatch.push(groupState);
			}

			const rootTarget = getBatchRoot();
			const hasVolumeHeader = groupState.volume !== '' && !options.hideVolumeHeaders;
			const volumeGroup = groupVolumeCards
				? rootTarget.createDiv('wn-corkboard-volume-group')
				: rootTarget;
			let header: HTMLElement | null = null;
			let iconSpan: HTMLElement | null = null;

			if (hasVolumeHeader) {
				header = volumeGroup.createDiv('wn-corkboard-volume-header wn-clickable');
				iconSpan = header.createSpan({ cls: 'wn-volume-header-icon' });
				setIcon(iconSpan, 'chevron-down');
				header.createSpan({ text: `${groupState.volume} (${groupState.totalCount})`, cls: 'wn-volume-header-title' });
			}

			const cardsContainer = groupVolumeCards
				? volumeGroup.createDiv('wn-corkboard-volume-cards')
				: rootTarget;
			groupState.cardsContainer = groupVolumeCards ? cardsContainer : null;

			if (header && iconSpan) {
				const groupHeader = header;
				const groupIcon = iconSpan;
				const groupCardsContainer = cardsContainer;
				groupHeader.onclick = () => {
					const isCollapsed = groupHeader.hasClass('is-collapsed');
					if (isCollapsed) {
						groupState.collapsed = false;
						groupHeader.removeClass('is-collapsed');
						setIcon(groupIcon, 'chevron-down');
						if (groupVolumeCards) {
							groupCardsContainer.removeClass('is-collapsed');
						} else {
							groupState.cards.forEach(card => card.removeClass(volumeCollapsedCardClass));
						}
					} else {
						groupState.collapsed = true;
						groupHeader.addClass('is-collapsed');
						setIcon(groupIcon, 'chevron-right');
						if (groupVolumeCards) {
							groupCardsContainer.addClass('is-collapsed');
						} else {
							groupState.cards.forEach(card => card.addClass(volumeCollapsedCardClass));
						}
					}
				};
			}
		};

		const flushBatch = (): void => {
			if (batchFragment) {
				container.appendChild(batchFragment);
				batchFragment = null;
			}
			for (const state of initializedInCurrentBatch) {
				state.inBatchFragment = false;
			}
			initializedInCurrentBatch.length = 0;
			if (perGroupFragments.size > 0) {
				for (const [cardsContainer, frag] of perGroupFragments.entries()) {
					cardsContainer.appendChild(frag);
				}
				perGroupFragments.clear();
			}
		};

		runChunkedRender({
			container,
			items: tasks,
			syncThreshold,
			initialChunkSize,
			maxItemsPerFrame: DEFAULT_CORKBOARD_MAX_PER_FRAME,
			ownerComponent,
			shouldContinue,
			renderItem: ({ groupState, file }) => {
				ensureGroupInitialized(groupState);
				const target = getGroupCardTarget(groupState);
				const card = ChapterCard.render(target, file, app, plugin, foreshadowingMap.get(file.path) || [], {
					draggable,
					onSaveStateChange,
					currentBookPath,
					maxLoreLines
				});
				if (!groupVolumeCards && groupState.collapsed) {
					card.addClass(volumeCollapsedCardClass);
				}
				groupState.cards.push(card);
			},
			onBatchComplete: flushBatch
		});
	}
}

