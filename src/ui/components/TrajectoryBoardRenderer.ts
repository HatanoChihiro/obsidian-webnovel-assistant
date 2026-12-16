import { showPluginNotice } from '../../services/PluginNoticeService';
import { Modal, Platform, setIcon, setTooltip, type App, type Component, type TFile, type WorkspaceLeaf } from 'obsidian';
import {
	deepCloneEntry,
	filterTimelineSpans,
	getTimelineEntryItems,
	getTimelineItemLores,
	getTimelineItemType,
	getTimelineNodeDisplayTime,
	parseTimelineChapterList,
	resolveTimelineNodeRefIndex,
	type TimelineEntry,
	type TimelineItem,
	type TimelineSpan
} from '../../services/TimelineManager';
import {
	packIntervalTracks,
	resolveSpanVisibleRange,
	resolveVisibleRangeFromIndices
} from './timeline/TimelineSpanLayout';
import { getTimelineEvolutionColor, getTimelineTypeColor } from '../../utils/timelineColors';
import { applyLoreBadgeColor, renderLoreBadges, type LoreBadgePlugin } from '../../utils/badge';
import { TimelineLorePickerModal, TimelineTypePickerModal } from '../TimelineTypePickerModal';
import { t } from '../../i18n';
import { setupStickyNoteParagraphEditor, teardownStickyNoteParagraphEditor, getStickyNoteEditorContent, setStickyNoteEditorContent } from './StickyNoteParagraphEditor';
import { openFileAndFocus, getLeafForFileNavigation } from '../../utils/leaf';
import { Logger } from '../../utils/Logger';
import type { TimelineEvolutionCard } from '../../services/lore/LoreEvolutionService';

export type TrajectoryLaneMode = 'lore' | 'type';

interface TrajectorySession {
	bookPath: string;
	panX: number;
	panY: number;
	scale: number;
	isFullscreen?: boolean;
	flushPending?: () => void;
	cancelPending?: () => void;
}

const ephemeralViewportCache = new WeakMap<object, TrajectorySession>();

export function clearTrajectoryViewport(key?: object, options?: { preserveFullscreen?: boolean }): void {
	if (key) {
		const session = ephemeralViewportCache.get(key);
		session?.cancelPending?.();
		if (options?.preserveFullscreen && session?.isFullscreen) {
			ephemeralViewportCache.set(key, {
				bookPath: session.bookPath,
				panX: 0,
				panY: 0,
				scale: 1,
				isFullscreen: true
			});
		} else {
			ephemeralViewportCache.delete(key);
		}
	}
}

export interface TrajectoryModeOptions {
	app: App;
	container: HTMLElement;
	displayEntries: TimelineEntry[];
	allTypes?: string[];
	configuredTypes?: string[];
	allLores?: string[];
	typeFilter?: readonly string[];
	loreFilter?: readonly string[] | ReadonlySet<string>;
	resolveLinkToFile: (link: string) => TFile | null;
	allEntries?: TimelineEntry[];
	onOpenEntry?: (entry: TimelineEntry, originalIndex: number) => Promise<void>;
	onUpdateEntry?: (originalIndex: number, entry: TimelineEntry, expectedEntry?: TimelineEntry) => Promise<void>;
	onSaveStateChange?: (saving: boolean) => void;
	reloadBoard?: () => void;
	sourceLeaf?: WorkspaceLeaf;
	ownerComponent: Component;
	currentBookPath?: string;
	bookFolder?: string;
	loreBadgePlugin?: LoreBadgePlugin;
	laneMode?: TrajectoryLaneMode;
	onToggleLaneMode?: () => void;
	showChapterSummary?: boolean;
	onToggleChapterSummary?: () => void;
	spans?: TimelineSpan[];
	onEditSpan?: (span: TimelineSpan) => void;
	evolutionCardsByNodeIdx?: Map<number, TimelineEvolutionCard[]>;
	onOpenEvolutionCard?: (card: TimelineEvolutionCard) => void;
}

class TrajectoryFullscreenModal extends Modal {
	private placeholder: HTMLElement | null = null;
	private shell: HTMLElement | null = null;
	private exitBtnEl: HTMLElement | null = null;
	private isClosed = false;
	private isRestored = false;
	private resizeListener: (() => void) | null = null;

	constructor(
		app: App,
		private readonly layoutEl: HTMLElement,
		private readonly onRotationChange: (rotated: boolean) => void,
		private readonly closeActiveEditors: () => Promise<void>,
		private readonly onModalClosed?: () => void
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal');
	}

	onOpen(): void {
		const doc = this.layoutEl.ownerDocument;
		const win = doc.defaultView ?? window;

		this.containerEl.addClass('wn-trajectory-modal-container');
		this.modalEl.addClass('wn-trajectory-fullscreen-modal');
		// Obsidian uses different native close-control classes across versions.
		for (const selector of ['.modal-close-button', '.modal-header-button']) {
			this.containerEl.querySelectorAll(selector).forEach(button => button.remove());
		}

		const parent = this.layoutEl.parentElement;
		if (parent) {
			this.placeholder = parent.createDiv('wn-trajectory-fullscreen-placeholder');
			parent.insertBefore(this.placeholder, this.layoutEl);
		}

		this.shell = this.contentEl.createDiv('wn-trajectory-fullscreen-shell');
		this.shell.appendChild(this.layoutEl);

		const controlsBar = this.layoutEl.querySelector<HTMLElement>('.wn-trajectory-controls');
		const exitBtn = (controlsBar ?? this.shell).createDiv('wn-trajectory-exit-btn');
		this.exitBtnEl = exitBtn;
		exitBtn.setAttribute('role', 'button');
		exitBtn.setAttribute('tabindex', '0');
		exitBtn.setAttribute('aria-label', t('trajectory.exit-fullscreen'));
		setIcon(exitBtn, 'minimize');
		setTooltip(exitBtn, t('trajectory.exit-fullscreen'));

		exitBtn.onclick = (e) => {
			e.stopPropagation();
			this.close();
		};
		exitBtn.onkeydown = (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				e.stopPropagation();
				this.close();
			}
		};

		const isMobileDevice = Platform.isMobile
			|| doc.body.classList.contains('is-mobile')
			|| doc.body.classList.contains('is-phone')
			|| doc.body.classList.contains('is-tablet');

		let lastWinWidth = win.innerWidth;
		let isPortrait = false;

		const checkPortrait = (): boolean => {
			if (!isMobileDevice) return false;
			const screenOri = win.screen?.orientation;
			if (screenOri?.type) {
				return screenOri.type.startsWith('portrait');
			}
			if (typeof screenOri?.angle === 'number') {
				return screenOri.angle === 0 || screenOri.angle === 180;
			}
			return win.innerWidth < win.innerHeight;
		};

		isPortrait = checkPortrait();

		const applyOrientation = () => {
			if (!this.shell) return;
			const vv = win.visualViewport;
			const visibleW = vv?.width ?? win.innerWidth;
			const visibleH = vv?.height ?? win.innerHeight;
			const offsetLeft = vv?.offsetLeft ?? 0;
			const offsetTop = vv?.offsetTop ?? 0;

			if (isPortrait) {
				this.onRotationChange(true);
				this.shell.addClass('is-rotated-90');
				this.shell.setCssStyles({
					width: `${visibleH}px`,
					height: `${visibleW}px`,
					transform: `translate(${visibleW + offsetLeft}px, ${offsetTop}px) rotate(90deg)`
				});
			} else {
				this.onRotationChange(false);
				this.shell.removeClass('is-rotated-90');
				this.shell.setCssStyles({
					width: `${visibleW}px`,
					height: `${visibleH}px`,
					transform: `translate(${offsetLeft}px, ${offsetTop}px)`,
					transformOrigin: ''
				});
			}
		};

		applyOrientation();

		this.resizeListener = () => {
			if (this.isClosed || !this.shell) return;
			const currW = win.innerWidth;
			if (currW !== lastWinWidth) {
				lastWinWidth = currW;
				isPortrait = checkPortrait();
			}
			applyOrientation();
		};

		win.addEventListener('resize', this.resizeListener);
		win.visualViewport?.addEventListener('resize', this.resizeListener);
		win.visualViewport?.addEventListener('scroll', this.resizeListener);
	}

	override close(): void {
		this.restoreLayout();
		super.close();
	}

	override onClose(): void {
		this.restoreLayout();
	}

	private detachResizeListeners(): void {
		if (!this.resizeListener) return;
		const win = this.layoutEl.ownerDocument.defaultView ?? window;
		win.removeEventListener('resize', this.resizeListener);
		win.visualViewport?.removeEventListener('resize', this.resizeListener);
		win.visualViewport?.removeEventListener('scroll', this.resizeListener);
		this.resizeListener = null;
	}

	private restoreLayout(): void {
		if (this.isRestored) return;
		this.isRestored = true;
		this.isClosed = true;

		void this.closeActiveEditors();
		this.detachResizeListeners();
		this.onRotationChange(false);
		this.exitBtnEl?.remove();
		this.exitBtnEl = null;

		if (this.placeholder?.parentElement && this.placeholder.parentElement.isConnected) {
			this.placeholder.parentElement.insertBefore(this.layoutEl, this.placeholder);
		}
		this.placeholder?.remove();
		this.placeholder = null;
		this.shell = null;
		this.onModalClosed?.();
	}

	forceCloseWithoutRestore(): void {
		if (this.isRestored) return;
		this.isRestored = true;
		this.isClosed = true;

		this.detachResizeListeners();
		this.onRotationChange(false);
		this.exitBtnEl?.remove();
		this.exitBtnEl = null;
		this.placeholder?.remove();
		this.placeholder = null;
		this.shell = null;
		super.close();
	}
}

export function renderTrajectoryMode(options: TrajectoryModeOptions): void {
	const {
		app,
		container,
		displayEntries,
		allTypes,
		configuredTypes: configuredTypesProp,
		allLores,
		typeFilter,
		loreFilter,
		resolveLinkToFile,
		allEntries,
		onOpenEntry,
		onUpdateEntry,
		onSaveStateChange,
		reloadBoard,
		sourceLeaf,
		ownerComponent,
		currentBookPath,
		bookFolder = '',
		loreBadgePlugin,
		laneMode = 'lore',
		onToggleLaneMode,
		showChapterSummary = false,
		onToggleChapterSummary,
		spans = [],
		onEditSpan,
		evolutionCardsByNodeIdx,
		onOpenEvolutionCard
	} = options;

	const layout = container.createDiv('wn-timeline-trajectory-layout');

	if (displayEntries.length === 0) {
		layout.createDiv({ cls: 'wn-trajectory-empty', text: t('trajectory.no-records') });
		return;
	}

	const MIN_SCALE = 0.5;
	const MAX_SCALE = 2.0;

	const cacheKey = (sourceLeaf ?? container) as object;
	const bookKey = currentBookPath || '';
	const cached = cacheKey ? ephemeralViewportCache.get(cacheKey) : undefined;
	cached?.flushPending?.();

	let currentPanX = 0;
	let currentPanY = 0;
	let currentScale = 1;

	if (cached && cached.bookPath === bookKey) {
		currentPanX = cached.panX;
		currentPanY = cached.panY;
		currentScale = cached.scale;
	}

	const session: TrajectorySession = {
		bookPath: bookKey, panX: currentPanX, panY: currentPanY, scale: currentScale,
		isFullscreen: cached?.bookPath === bookKey && cached.isFullscreen
	};
	ephemeralViewportCache.set(cacheKey, session);
	const ownsSession = () => ephemeralViewportCache.get(cacheKey) === session;
	const updateEphemeralCache = () => {
		if (!ownsSession()) return;
		session.panX = currentPanX;
		session.panY = currentPanY;
		session.scale = currentScale;
	};

	let isRotated = false;
	let activeModal: TrajectoryFullscreenModal | null = null;
	const win = layout.ownerDocument.defaultView ?? window;
	let frameId: number | null = null;
	let frameRect: DOMRect | null = null;
	let transformDirty = false;
	let disposed = false;

	const cancelPending = () => {
		if (frameId !== null) win.cancelAnimationFrame(frameId);
		frameId = null;
		frameRect = null;
		transformDirty = false;
	};
	const flushPending = () => {
		const dirty = transformDirty;
		cancelPending();
		if (!dirty || disposed || !ownsSession()) return;
		if (layout.isConnected) updateTransform();
		updateEphemeralCache();
	};
	const requestFrame = () => {
		if (frameId !== null || disposed || !ownsSession()) return;
		frameId = win.requestAnimationFrame(() => {
			frameId = null;
			flushPending();
		});
	};
	const requestTransform = () => {
		transformDirty = true;
		requestFrame();
	};
	session.flushPending = flushPending;
	session.cancelPending = cancelPending;
	ownerComponent.register(() => {
		updateEphemeralCache();
		disposed = true;
		cancelPending();
		delete session.flushPending;
		delete session.cancelPending;
	});

	const getCoords = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
		const rect = frameRect ?? (frameRect = layout.getBoundingClientRect());
		// Expire even below the drag threshold, so geometry never outlives a frame.
		requestFrame();
		if (isRotated) {
			return {
				x: e.clientY - rect.top,
				y: rect.right - e.clientX
			};
		}
		return {
			x: e.clientX - rect.left,
			y: e.clientY - rect.top
		};
	};

	let grid: HTMLElement;
	const updateTransform = () => {
		grid.setCssStyles({ transform: `translate3d(${currentPanX}px, ${currentPanY}px, 0) scale(${currentScale})` });
	};

	const activePointers = new Map<number, { x: number; y: number }>();
	let suppressClicksCount = 0;
	let isPanning = false;

	let dragPointerId: number | null = null;
	let startPointerX = 0;
	let startPointerY = 0;
	let startPanX = 0;
	let startPanY = 0;

	let pinchBaseDist = 0;
	let pinchBaseScale = 1;
	let pinchBasePanX = 0;
	let pinchBasePanY = 0;
	let pinchBaseMidX = 0;
	let pinchBaseMidY = 0;

	const rebasePinch = () => {
		if (activePointers.size >= 2) {
			const [p1, p2] = Array.from(activePointers.values());
			pinchBaseDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
			pinchBaseMidX = (p1.x + p2.x) / 2;
			pinchBaseMidY = (p1.y + p2.y) / 2;
			pinchBaseScale = currentScale;
			pinchBasePanX = currentPanX;
			pinchBasePanY = currentPanY;
			isPanning = true;
			layout.addClass('is-panning');
			suppressClicksCount = Math.max(suppressClicksCount, activePointers.size);
		}
	};

	layout.addEventListener('touchstart', (e: TouchEvent) => {
		e.stopPropagation();
	}, { passive: true });

	layout.addEventListener('touchmove', (e: TouchEvent) => {
		e.stopPropagation();
		if (layout.hasClass('is-panning') || activePointers.size >= 2) {
			const target = e.target as HTMLElement | null;
			if (!target?.closest?.('.wn-trajectory-event-text.is-editing, [contenteditable], input, textarea')) {
				e.preventDefault();
			}
		}
	}, { passive: false });

	layout.addEventListener('touchend', (e: TouchEvent) => {
		e.stopPropagation();
	}, { passive: true });

	layout.addEventListener('touchcancel', (e: TouchEvent) => {
		e.stopPropagation();
	}, { passive: true });

	layout.addEventListener('pointerdown', (e: PointerEvent) => {
		if (activePointers.size === 0) suppressClicksCount = 0;
		if (e.pointerType === 'mouse') {
			if (e.button !== 0) return;
			if (dragPointerId !== null) return;
		}

		const target = e.target as HTMLElement | null;
		if (target?.closest?.('.wn-trajectory-event-text.is-editing, [contenteditable], input, textarea')) {
			return;
		}

		if (e.pointerType === 'mouse') {
			if (target?.closest?.('button, .wn-trajectory-node, .wn-trajectory-span-bar, .wn-trajectory-event.is-lore-evolution, .wn-trajectory-event-text, .wn-trajectory-chapter-marker, .wn-trajectory-chapter-summary, .wn-trajectory-expand-btn, .wn-trajectory-summary-toggle-btn, .wn-trajectory-lane-toggle-btn, .wn-trajectory-exit-btn, .wn-badge')) {
				return;
			}
		}

		if (target?.closest?.('button, .wn-trajectory-span-bar, .wn-trajectory-event.is-lore-evolution, .wn-trajectory-expand-btn, .wn-trajectory-summary-toggle-btn, .wn-trajectory-lane-toggle-btn, .wn-trajectory-exit-btn, .wn-badge')) {
			return;
		}

		if (activePointers.size === 0) frameRect = null;
		const coords = getCoords(e);
		activePointers.set(e.pointerId, {
			x: coords.x,
			y: coords.y
		});

		if (activePointers.size === 1) {
			dragPointerId = e.pointerId;
			startPointerX = coords.x;
			startPointerY = coords.y;
			startPanX = currentPanX;
			startPanY = currentPanY;
			isPanning = false;

			if (e.pointerType === 'mouse') {
				try {
					layout.setPointerCapture(e.pointerId);
				} catch {
					// ignore
				}
			}
		} else if (activePointers.size >= 2) {
			rebasePinch();
			for (const pid of activePointers.keys()) {
				try {
					if (!layout.hasPointerCapture(pid)) {
						layout.setPointerCapture(pid);
					}
				} catch {
					// ignore
				}
			}
		}
	});

	layout.addEventListener('pointermove', (e: PointerEvent) => {
		const pointer = activePointers.get(e.pointerId);
		if (!pointer) return;

		const coords = getCoords(e);
		pointer.x = coords.x;
		pointer.y = coords.y;

		if (activePointers.size === 1 && e.pointerId === dragPointerId) {
			const distanceX = coords.x - startPointerX;
			const distanceY = coords.y - startPointerY;

			if (!isPanning) {
				if (Math.abs(distanceX) <= 3 && Math.abs(distanceY) <= 3) return;
				isPanning = true;
				layout.addClass('is-panning');
				suppressClicksCount = Math.max(suppressClicksCount, 1);
				try {
					layout.setPointerCapture(e.pointerId);
				} catch {
					// ignore
				}
			}

			e.preventDefault();
			currentPanX = Math.round((startPanX + distanceX) * 100) / 100;
			currentPanY = Math.round((startPanY + distanceY) * 100) / 100;
			requestTransform();
			suppressClicksCount = Math.max(suppressClicksCount, 1);
		} else if (activePointers.size >= 2) {
			const [p1, p2] = Array.from(activePointers.values());
			const currDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
			const currMidX = (p1.x + p2.x) / 2;
			const currMidY = (p1.y + p2.y) / 2;

			if (pinchBaseDist > 0) {
				e.preventDefault();
				const factor = currDist / pinchBaseDist;
				let targetScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, pinchBaseScale * factor));
				targetScale = Math.round(targetScale * 1000) / 1000;

				const scaleRatio = targetScale / pinchBaseScale;
				const newPanX = currMidX - (pinchBaseMidX - pinchBasePanX) * scaleRatio;
				const newPanY = currMidY - (pinchBaseMidY - pinchBasePanY) * scaleRatio;

				currentScale = targetScale;
				currentPanX = Math.round(newPanX * 100) / 100;
				currentPanY = Math.round(newPanY * 100) / 100;

				requestTransform();
				suppressClicksCount = Math.max(suppressClicksCount, activePointers.size);
			}
		}
	});

	const stopDrag = (e: PointerEvent) => {
		if (!activePointers.has(e.pointerId)) return;
		flushPending();

		activePointers.delete(e.pointerId);

		if (activePointers.size >= 2) {
			rebasePinch();
		} else if (activePointers.size === 1) {
			const [remainingId] = Array.from(activePointers.keys());
			const remaining = activePointers.get(remainingId)!;
			dragPointerId = remainingId;
			startPointerX = remaining.x;
			startPointerY = remaining.y;
			startPanX = currentPanX;
			startPanY = currentPanY;
			isPanning = true;
		} else if (activePointers.size === 0) {
			dragPointerId = null;
			isPanning = false;
			layout.removeClass('is-panning');
		}

		if (layout.hasPointerCapture && layout.hasPointerCapture(e.pointerId)) {
			try {
				layout.releasePointerCapture(e.pointerId);
			} catch {
				// ignore
			}
		}
	};

	layout.addEventListener('pointerup', stopDrag);
	layout.addEventListener('pointercancel', stopDrag);
	layout.addEventListener('lostpointercapture', (e) => {
		// Moving implicit touch capture from a card to the canvas emits a
		// bubbling loss event on the card; the canvas still owns the gesture.
		if (e.target && e.target !== layout) return;
		stopDrag(e);
	});

	layout.addEventListener('click', (e) => {
		if (suppressClicksCount > 0) {
			suppressClicksCount--;
			e.stopPropagation();
			e.stopImmediatePropagation();
			e.preventDefault();
		}
	}, true);

	interface TrajectoryItemRef {
		entry: TimelineEntry;
		item: TimelineItem;
		itemIndex: number;
		originalIndex: number;
	}

	interface TrajectoryColumn {
		time: string;
		timePending?: boolean;
		primaryEntry: TimelineEntry | null;
		items: TrajectoryItemRef[];
	}

	const entryIndexMap = new Map<TimelineEntry, number>();
	if (allEntries) {
		for (let i = 0; i < allEntries.length; i++) {
			const entry = allEntries[i];
			if (!entryIndexMap.has(entry)) {
				entryIndexMap.set(entry, i);
			}
		}
	}
	const getOriginalIndex = (entry: TimelineEntry): number => {
		if (!allEntries) return -1;
		return entryIndexMap.get(entry) ?? -1;
	};

	const columnMap = new Map<string, TrajectoryColumn>();
	const columns: TrajectoryColumn[] = [];
	const colIndexByOrigEntryIndex = new Map<number, number>();

	const allSourceEntries = allEntries && allEntries.length > 0 ? allEntries : displayEntries;
	const activeTypeSet = new Set(typeFilter || []);
	const hasTypeFilter = activeTypeSet.size > 0;
	const activeLoreSet = loreFilter instanceof Set
		? loreFilter
		: new Set(loreFilter || []);
	const hasLoreFilter = activeLoreSet.size > 0;

	// Retain columns spanned by matched multi-node events so their full duration remains visible.
	const spannedOrigIndices = new Set<number>();
	if (hasTypeFilter || hasLoreFilter) {
		for (const entry of displayEntries) {
			const origIdx = getOriginalIndex(entry);
			if (origIdx < 0) continue;
			const items = getTimelineEntryItems(entry);
			for (const item of items) {
				const rawItemType = getTimelineItemType(item, entry);
				if (hasTypeFilter && !activeTypeSet.has(rawItemType)) continue;
				if (hasLoreFilter) {
					const itemLores = getTimelineItemLores(item, entry);
					if (!itemLores.some(l => activeLoreSet.has(l))) continue;
				}
				const endRef = item.endNode?.trim();
				if (endRef) {
					const endOrigIdx = resolveTimelineNodeRefIndex(allSourceEntries, endRef);
					if (endOrigIdx >= 0) {
						const lo = Math.min(origIdx, endOrigIdx);
						const hi = Math.max(origIdx, endOrigIdx);
						for (let idx = lo; idx <= hi; idx++) {
							spannedOrigIndices.add(idx);
						}
					}
				}
			}
		}
	}

	for (const entry of displayEntries) {
		const originalIndex = getOriginalIndex(entry);
		const items = getTimelineEntryItems(entry);
		const matchedItems: Array<{ item: TimelineItem; itemIndex: number }> = [];

		for (let i = 0; i < items.length; i++) {
			const item = items[i];
			const rawItemType = getTimelineItemType(item, entry);
			if (hasTypeFilter && !activeTypeSet.has(rawItemType)) {
				continue;
			}
			if (hasLoreFilter) {
				const itemLores = getTimelineItemLores(item, entry);
				if (!itemLores.some(l => activeLoreSet.has(l))) {
					continue;
				}
			}
			matchedItems.push({ item, itemIndex: i });
		}

		if ((hasTypeFilter || hasLoreFilter) && matchedItems.length === 0 && !spannedOrigIndices.has(originalIndex)) {
			continue;
		}

		const colKey = entry.timePending
			? `__pending__:${entry.nodeId || originalIndex}:${columns.length}`
			: `time:${entry.time}`;
		let col = columnMap.get(colKey);
		let colIdx: number;
		if (!col) {
			col = {
				time: getTimelineNodeDisplayTime(entry),
				timePending: entry.timePending ? true : undefined,
				primaryEntry: entry,
				items: []
			};
			colIdx = columns.length;
			columnMap.set(colKey, col);
			columns.push(col);
		} else {
			colIdx = columns.indexOf(col);
			const primaryOriginalIndex = col.primaryEntry ? getOriginalIndex(col.primaryEntry) : -1;
			if (!col.primaryEntry || (allEntries && originalIndex >= 0 && (primaryOriginalIndex < 0 || primaryOriginalIndex > originalIndex))) {
				col.primaryEntry = entry;
			}
		}

		if (originalIndex >= 0) {
			colIndexByOrigEntryIndex.set(originalIndex, colIdx);
		}

		for (const { item, itemIndex } of matchedItems) {
			col.items.push({
				entry,
				item,
				itemIndex,
				originalIndex
			});
		}
	}

	const evoLoresInLoreMode: string[] = [];
	if (laneMode === 'lore' && evolutionCardsByNodeIdx && evolutionCardsByNodeIdx.size > 0) {
		for (const cards of evolutionCardsByNodeIdx.values()) {
			for (const c of cards) {
				if (c.loreName) evoLoresInLoreMode.push(c.loreName);
			}
		}
	}
	const lores = [...new Set([
		...columns.flatMap(col => col.items.flatMap(itemRef => getTimelineItemLores(itemRef.item, itemRef.entry))),
		...evoLoresInLoreMode
	])];
	grid = layout.createDiv('wn-trajectory-grid');
	updateTransform();
	grid.setCssStyles({ gridTemplateColumns: `max-content repeat(${columns.length}, 14rem)` });

	const controlsBar = layout.createDiv('wn-trajectory-controls');

	if (onToggleLaneMode) {
		const isTypeMode = laneMode === 'type';
		const laneBtn = controlsBar.createDiv(
			isTypeMode ? 'wn-trajectory-lane-toggle-btn is-active' : 'wn-trajectory-lane-toggle-btn'
		);
		laneBtn.setAttribute('role', 'button');
		laneBtn.setAttribute('tabindex', '0');
		laneBtn.setAttribute('aria-pressed', isTypeMode ? 'true' : 'false');
		const laneLabel = isTypeMode ? t('trajectory.switch-to-lore') : t('trajectory.switch-to-type');
		laneBtn.setAttribute('aria-label', laneLabel);
		setIcon(laneBtn, isTypeMode ? 'tags' : 'book-open');
		setTooltip(laneBtn, laneLabel);
		const toggleLane = (e: Event) => {
			e.stopPropagation();
			flushPending();
			onToggleLaneMode();
		};
		laneBtn.onclick = toggleLane;
		laneBtn.onkeydown = (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				toggleLane(e);
			}
		};
	}

	if (onToggleChapterSummary) {
		const summaryBtn = controlsBar.createDiv(
			showChapterSummary ? 'wn-trajectory-summary-toggle-btn is-active' : 'wn-trajectory-summary-toggle-btn'
		);
		summaryBtn.setAttribute('role', 'button');
		summaryBtn.setAttribute('tabindex', '0');
		summaryBtn.setAttribute('aria-pressed', showChapterSummary ? 'true' : 'false');
		const summaryLabel = showChapterSummary ? t('trajectory.hide-chapter-summary') : t('trajectory.show-chapter-summary');
		summaryBtn.setAttribute('aria-label', summaryLabel);
		setIcon(summaryBtn, 'file-text');
		setTooltip(summaryBtn, summaryLabel);
		const toggleSummary = (e: Event) => {
			e.stopPropagation();
			flushPending();
			onToggleChapterSummary();
		};
		summaryBtn.onclick = toggleSummary;
		summaryBtn.onkeydown = (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				toggleSummary(e);
			}
		};
	}

	const expandBtn = controlsBar.createDiv('wn-trajectory-expand-btn');
	expandBtn.setAttribute('role', 'button');
	expandBtn.setAttribute('tabindex', '0');
	expandBtn.setAttribute('aria-label', t('trajectory.enter-fullscreen'));
	setIcon(expandBtn, 'maximize');
	setTooltip(expandBtn, t('trajectory.enter-fullscreen'));

	let activeSavesCount = 0;
	const activeEdits = new Set<string>();
	const activeEditorBlurMap = new Map<string, () => Promise<void>>();
	const pendingSavePromises = new Set<Promise<void>>();
	let activeSaveChain: Promise<void> | null = null;

	const closeAllActiveEditors = async () => {
		const blurs = Array.from(activeEditorBlurMap.values());
		for (const blur of blurs) {
			await blur();
		}
		while (pendingSavePromises.size > 0) {
			await Promise.all(Array.from(pendingSavePromises));
		}
	};

	const openFullscreen = () => {
		if (activeModal) return;
		flushPending();
		void closeAllActiveEditors();
		if (cacheKey) {
			const s = ephemeralViewportCache.get(cacheKey) || { bookPath: bookKey, panX: currentPanX, panY: currentPanY, scale: currentScale };
			s.isFullscreen = true;
			ephemeralViewportCache.set(cacheKey, s);
		}
		activeModal = new TrajectoryFullscreenModal(
			app,
			layout,
			(rotated) => {
				flushPending();
				isRotated = rotated;
			},
			closeAllActiveEditors,
			() => {
				activeModal = null;
				if (cacheKey) {
					const s = ephemeralViewportCache.get(cacheKey);
					if (s) s.isFullscreen = false;
				}
			}
		);
		activeModal.open();
	};

	expandBtn.onclick = (e) => {
		e.stopPropagation();
		openFullscreen();
	};
	expandBtn.onkeydown = (e) => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			e.stopPropagation();
			openFullscreen();
		}
	};

	if (cached?.isFullscreen && cached.bookPath === bookKey) {
		const doc = container.ownerDocument;
		const win = doc.defaultView ?? window;
		const rafId = win.requestAnimationFrame(() => {
			if (!layout.isConnected) return;
			const currSession = cacheKey ? ephemeralViewportCache.get(cacheKey) : undefined;
			if (!currSession?.isFullscreen) return;
			openFullscreen();
		});
		if (ownerComponent) {
			ownerComponent.register(() => {
				win.cancelAnimationFrame(rafId);
			});
		}
	}

	if (ownerComponent) {
		ownerComponent.register(() => {
			void closeAllActiveEditors();
			if (activeModal) {
				activeModal.forceCloseWithoutRestore();
				activeModal = null;
			}
		});
	}

	layout.addEventListener('dblclick', (e: MouseEvent) => {
		const target = e.target as HTMLElement;
		if (e.button !== 0 || (target !== layout && target !== grid
			&& !target.hasClass('wn-trajectory-cell')
			&& !target.hasClass('wn-trajectory-divider')
			&& !target.hasClass('wn-trajectory-lane-bg')
			&& !target.closest?.('.wn-trajectory-lane-bg'))) return;
		if (currentScale === 1) return;
		currentScale = 1;
		transformDirty = true;
		flushPending();
	});

	layout.addEventListener('wheel', (e: WheelEvent) => {
		if (e.deltaY === 0) return;
		if ((e.target as HTMLElement)?.closest?.('.wn-trajectory-event-text.is-editing, [contenteditable]')) {
			return;
		}
		e.preventDefault();

		const factor = Math.pow(0.999, e.deltaY);
		let targetScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, currentScale * factor));
		targetScale = Math.round(targetScale * 1000) / 1000;
		if (targetScale === currentScale) return;

		const coords = getCoords(e);
		const px = coords.x;
		const py = coords.y;

		const newPanX = px - (px - currentPanX) * (targetScale / currentScale);
		const newPanY = py - (py - currentPanY) * (targetScale / currentScale);

		currentScale = targetScale;
		currentPanX = Math.round(newPanX * 100) / 100;
		currentPanY = Math.round(newPanY * 100) / 100;

		requestTransform();
	}, { passive: false });

	const place = (element: HTMLElement, rowStart: number, column: number, span = 1, rowSpan = 1): void => {
		element.setCssProps({
			'--traj-row': rowSpan === 1 ? String(rowStart) : `${rowStart} / span ${rowSpan}`,
			'--traj-col': span === 1 ? String(column) : `${column} / span ${span}`
		});
	};

	const renderChapters = (parent: HTMLElement, chapterText: string): void => {
		const references = parseTimelineChapterList(chapterText);
		if (references.length === 0) return;
		const list = parent.createDiv(showChapterSummary ? 'wn-trajectory-chapters is-with-summary' : 'wn-trajectory-chapters');
		for (const reference of references) {
			const file = resolveLinkToFile(reference);
			const name = file?.basename ?? reference;
			const frontmatter = file ? app.metadataCache.getFileCache(file)?.frontmatter : undefined;
			const rawSummary: unknown = frontmatter?.synopsis ?? frontmatter?.Synopsis ?? frontmatter?.['摘要'];
			const summaryText = typeof rawSummary === 'string' ? rawSummary.trim() : '';

			const itemContainer = showChapterSummary ? list.createDiv('wn-trajectory-chapter-item') : list;
			const marker = itemContainer.createSpan({ cls: 'wn-trajectory-chapter-marker', text: name });

			if (file) {
				marker.addClass('is-resolved');
				marker.setAttribute('role', 'button');
				marker.tabIndex = 0;
				marker.onclick = (e) => {
					e.stopPropagation();
					void (async () => {
						try {
							const targetLeaf = getLeafForFileNavigation(app, file, { sourceLeaf });
							await openFileAndFocus(app, targetLeaf, file);
						} catch (err) {
							Logger.error('[TrajectoryBoard] Failed to open chapter:', err);
						}
					})();
				};
				marker.onkeydown = (e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						e.stopPropagation();
						void (async () => {
							try {
								const targetLeaf = getLeafForFileNavigation(app, file, { sourceLeaf });
								await openFileAndFocus(app, targetLeaf, file);
							} catch (err) {
								Logger.error('[TrajectoryBoard] Failed to open chapter:', err);
							}
						})();
					}
				};
			}

			if (summaryText) {
				if (showChapterSummary) {
					const summaryEl = itemContainer.createDiv({
						cls: 'wn-trajectory-chapter-summary',
						text: summaryText
					});
					summaryEl.setAttribute('role', 'button');
					summaryEl.tabIndex = 0;
					const toggleExpand = (e: Event) => {
						e.stopPropagation();
						summaryEl.toggleClass('is-expanded', !summaryEl.hasClass('is-expanded'));
					};
					summaryEl.onclick = toggleExpand;
					summaryEl.onkeydown = (e) => {
						if (e.key === 'Enter' || e.key === ' ') {
							e.preventDefault();
							toggleExpand(e);
						}
					};
				} else {
					marker.tabIndex = 0;
					setTooltip(marker, summaryText, { classes: ['wn-tooltip-left'] });
				}
			}
		}
	};

	const configuredTypes = configuredTypesProp ?? (allTypes || []);
	const allPresentTypes: string[] = [];
	for (const col of columns) {
		for (const itemRef of col.items) {
			const rawItemType = getTimelineItemType(itemRef.item, itemRef.entry);
			if (rawItemType && !allPresentTypes.includes(rawItemType)) {
				allPresentTypes.push(rawItemType);
			}
		}
	}
	const typePaletteOptions = [...new Set([...configuredTypes, ...(allTypes || []), ...allPresentTypes])];
	const getTypeColor = (type: string) => {
		if (!type) return '';
		const palette = typePaletteOptions.includes(type) ? typePaletteOptions : [...typePaletteOptions, type];
		return getTimelineTypeColor(type, configuredTypes, palette);
	};

	const resolveNodeLabel = (ref?: string): string => {
		const trimmed = ref?.trim();
		if (!trimmed) return '';
		const idx = resolveTimelineNodeRefIndex(allSourceEntries, trimmed);
		if (idx !== -1) return getTimelineNodeDisplayTime(allSourceEntries[idx]);
		return trimmed;
	};

	const filteredSpans = filterTimelineSpans(spans, typeFilter);
	const spanIntervals: Array<{ start: number; end: number; data: { span: TimelineSpan; clippedStart: boolean; clippedEnd: boolean } }> = [];
	for (const span of filteredSpans) {
		const range = resolveSpanVisibleRange(span.startNode, span.endNode, allSourceEntries, colIndexByOrigEntryIndex);
		if (!range) continue;
		spanIntervals.push({
			start: range.startPos,
			end: range.endPos,
			data: { span, clippedStart: range.clippedStart, clippedEnd: range.clippedEnd }
		});
	}
	const packedSpans = packIntervalTracks(spanIntervals);

	let row = 1;
	if (packedSpans.items.length > 0 && columns.length > 0) {
		const spanTrackCount = packedSpans.trackCount;
		const spanHeaderCell = grid.createDiv({ cls: 'wn-trajectory-lane-header is-span', text: t('timeline.major-events-lane') });
		place(spanHeaderCell, row, 1, 1, spanTrackCount);

		const spanLaneBg = grid.createDiv('wn-trajectory-lane-bg is-span');
		place(spanLaneBg, row, 2, columns.length, spanTrackCount);

		for (const item of packedSpans.items) {
			const { span, clippedStart, clippedEnd } = item.data;
			const barCls = [
				'wn-trajectory-span-bar',
				span.important ? 'is-important' : '',
				clippedStart ? 'is-clipped-start' : '',
				clippedEnd ? 'is-clipped-end' : ''
			].filter(Boolean).join(' ');
			const bar = grid.createDiv({ cls: barCls });
			const spanColor = getTypeColor(span.type || '');
			if (spanColor) {
				bar.addClass('has-type-color');
				bar.setCssProps({ '--wn-trajectory-type-color': spanColor });
			}
			place(bar, row + item.track, item.start + 2, item.end - item.start + 1);

			bar.createSpan({ cls: 'wn-trajectory-span-title', text: span.title });
			if (span.description) {
				bar.createSpan({ cls: 'wn-trajectory-span-desc', text: span.description.replace(/\s+/g, ' ').trim() });
			}
			const startLabel = resolveNodeLabel(span.startNode);
			const endLabel = resolveNodeLabel(span.endNode);
			const rangeText = startLabel && endLabel && startLabel !== endLabel
				? `${startLabel} → ${endLabel}`
				: (startLabel || endLabel);
			if (rangeText) {
				bar.createSpan({ cls: 'wn-trajectory-span-range', text: rangeText });
			}
			const tooltipParts = [span.title];
			if (rangeText) tooltipParts.push(rangeText);
			if (span.description) tooltipParts.push(span.description);
			setTooltip(bar, tooltipParts.join('\n'), { classes: ['wn-tooltip-left'] });

			if (onEditSpan) {
				bar.setAttribute('role', 'button');
				bar.tabIndex = 0;
				const openEdit = (e: Event) => {
					e.stopPropagation();
					flushPending();
					onEditSpan(span);
				};
				bar.onclick = openEdit;
				bar.onkeydown = (e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						openEdit(e);
					}
				};
			}
		}

		row += spanTrackCount;
		place(grid.createDiv('wn-trajectory-divider is-span-divider'), row, 1, columns.length + 1);
		row++;
	}

	const timeLabelCell = grid.createDiv({ cls: 'wn-trajectory-lane-header is-time', text: t('trajectory.time-axis') });
	place(timeLabelCell, row, 1);

	if (columns.length > 0) {
		const timeLaneBg = grid.createDiv('wn-trajectory-lane-bg is-time');
		place(timeLaneBg, row, 2, columns.length);
	}

	columns.forEach((col, colIndex) => {
		const cell = grid.createDiv('wn-trajectory-cell is-time is-node');
		place(cell, row, colIndex + 2);

		const node = cell.createDiv({
			cls: col.timePending ? 'wn-trajectory-node is-time-pending' : 'wn-trajectory-node',
			text: col.time
		});
		const entry = col.primaryEntry;
		const originalIndex = entry ? getOriginalIndex(entry) : -1;
		if (entry && originalIndex >= 0 && onOpenEntry) {
			const jumpLabel = t('common.jump-to-entry');
			node.setAttribute('aria-label', jumpLabel);
			setTooltip(node, jumpLabel);
			node.setAttribute('role', 'button');
			node.tabIndex = 0;
			const openEntry = () => {
				void onOpenEntry(entry, originalIndex).catch(err => {
					Logger.error('[TrajectoryBoard] Failed to open timeline entry:', err);
				});
			};
			node.onclick = (e) => { e.stopPropagation(); openEntry(); };
			node.onkeydown = (e) => {
				if (e.key !== 'Enter' && e.key !== ' ') return;
				e.preventDefault();
				e.stopPropagation();
				openEntry();
			};
		}
	});
	row++;

	place(grid.createDiv('wn-trajectory-divider'), row, 1, columns.length + 1);
	row++;

	const itemTextElements = new Map<string, Set<HTMLElement>>();
	const itemCardElements = new Map<string, Set<{ cardEl: HTMLElement; typeBadgeEl?: HTMLButtonElement }>>();

	const registerItemTextEl = (editKey: string, el: HTMLElement) => {
		let set = itemTextElements.get(editKey);
		if (!set) {
			set = new Set<HTMLElement>();
			itemTextElements.set(editKey, set);
		}
		set.add(el);
	};

	const registerItemCardEl = (editKey: string, cardEl: HTMLElement, typeBadgeEl?: HTMLButtonElement) => {
		let set = itemCardElements.get(editKey);
		if (!set) {
			set = new Set();
			itemCardElements.set(editKey, set);
		}
		set.add({ cardEl, typeBadgeEl });
	};

	const applyCardTypeStyle = (cardEl: HTMLElement, rawType: string, typeBadgeEl?: HTMLButtonElement) => {
		const themeColor = getTypeColor(rawType);
		if (themeColor) {
			cardEl.removeClass('is-undefined-type');
			cardEl.setCssProps({ '--wn-trajectory-type-color': themeColor });
		} else {
			cardEl.addClass('is-undefined-type');
			cardEl.setCssProps({ '--wn-trajectory-type-color': '' });
		}
		if (typeBadgeEl) {
			typeBadgeEl.setText(rawType || t('trajectory.undefined-type'));
			if (rawType) {
				typeBadgeEl.removeClass('is-undefined-type');
			} else {
				typeBadgeEl.addClass('is-undefined-type');
			}
		}
	};

	const updateItemTextDom = (editKey: string, desc: string, targetOriginalIndex: number) => {
		const set = itemTextElements.get(editKey);
		if (!set) return;
		const trimmed = desc.trim();
		const hasDesc = trimmed.length > 0;

		for (const el of set) {
			teardownStickyNoteParagraphEditor(el);
			el.empty();
			el.removeClass('is-editing');
			if (hasDesc) {
				el.removeClass('is-empty');
				setStickyNoteEditorContent(el, desc);
			} else {
				el.addClass('is-empty');
				el.setText(t('trajectory.no-description'));
			}
			if (allEntries && onUpdateEntry && targetOriginalIndex !== -1) {
				el.setAttribute('role', 'button');
				el.tabIndex = 0;
				el.onkeydown = (e) => {
					if (e.key !== 'Enter' && e.key !== ' ') return;
					e.preventDefault();
					el.click();
				};
			}
		}
	};

	const enqueueSave = (executeTask: () => Promise<void>): Promise<void> => {
		let queuedPromise: Promise<void>;
		if (!activeSaveChain) {
			queuedPromise = executeTask();
		} else {
			const prev = activeSaveChain;
			queuedPromise = prev.then(executeTask, executeTask);
		}
		activeSaveChain = queuedPromise;
		pendingSavePromises.add(queuedPromise);
		void queuedPromise.finally(() => {
			pendingSavePromises.delete(queuedPromise);
			if (activeSaveChain === queuedPromise) {
				activeSaveChain = null;
			}
		}).catch(err => Logger.error('[TrajectoryBoard] Save cleanup failed:', err));
		return queuedPromise;
	};

	const availableLoreOptions = [...new Set([...(allLores || []), ...lores])];

	const renderEventCard = (
		cell: HTMLElement,
		itemRef: TrajectoryItemRef,
		cardOptions?: { isSpanning?: boolean; clippedStart?: boolean; clippedEnd?: boolean }
	): void => {
		const { entry, item, itemIndex, originalIndex } = itemRef;
		const canEdit = Boolean(allEntries && onUpdateEntry && originalIndex !== -1);
		const eventCls = [
			'wn-trajectory-event',
			item.important ? 'is-important' : '',
			cardOptions?.isSpanning ? 'is-spanning' : '',
			cardOptions?.clippedStart ? 'is-clipped-start' : '',
			cardOptions?.clippedEnd ? 'is-clipped-end' : ''
		].filter(Boolean).join(' ');
		const event = cell.createDiv(eventCls);
		const rawItemType = getTimelineItemType(item, entry);
		const itemLores = getTimelineItemLores(item, entry);

		const rawDesc = item.description || '';
		const hasDesc = Boolean(rawDesc.trim().length > 0);
		const textDiv = event.createDiv({
			cls: hasDesc ? 'wn-trajectory-event-text' : 'wn-trajectory-event-text is-empty'
		});
		if (hasDesc) {
			setStickyNoteEditorContent(textDiv, rawDesc);
		} else {
			textDiv.setText(t('trajectory.no-description'));
		}
		if (canEdit) {
			textDiv.setAttribute('role', 'button');
			textDiv.tabIndex = 0;
			textDiv.onkeydown = (e) => {
				if (e.key !== 'Enter' && e.key !== ' ') return;
				e.preventDefault();
				textDiv.click();
			};
		}
		renderChapters(event, item.chapter || '');

		const editKey = `${originalIndex}-${itemIndex}`;
		registerItemTextEl(editKey, textDiv);

		let typeBadgeEl: HTMLButtonElement | undefined;
		if (laneMode === 'lore') {
			const metaBar = event.createDiv('wn-trajectory-event-meta');
			typeBadgeEl = metaBar.createEl('button', {
				type: 'button',
				cls: rawItemType ? 'wn-trajectory-type-badge' : 'wn-trajectory-type-badge is-undefined-type',
				text: rawItemType || t('trajectory.undefined-type')
			});
			const changeTypeLabel = t('timeline.change-event-type');
			typeBadgeEl.setAttribute('aria-label', changeTypeLabel);
			setTooltip(typeBadgeEl, changeTypeLabel);
			if (canEdit) {
				typeBadgeEl.onclick = (e) => {
					e.stopPropagation();
					const currentType = getTimelineItemType(item, entry);
					new TimelineTypePickerModal(app, {
						title: changeTypeLabel,
						typeOptions: typePaletteOptions,
						configuredTypes,
						currentType: currentType || undefined,
						onSelect: async (nextType) => {
							await closeAllActiveEditors();
							const normalizedNextType = nextType?.trim() || '';
							if (normalizedNextType === currentType) return;

							activeSavesCount++;
							if (activeSavesCount === 1) {
								onSaveStateChange?.(true);
							}
							await enqueueSave(async () => {
								const targetEntry = allEntries![originalIndex] ?? entry;
								const expectedEntrySnapshot = deepCloneEntry(targetEntry);
								const currentItems = getTimelineEntryItems(targetEntry, { ensureNonEmpty: true });
								const updatedItems = currentItems.map((it, idx) => ({
									...it,
									type: idx === itemIndex ? normalizedNextType : (getTimelineItemType(it, targetEntry) || ''),
									lores: getTimelineItemLores(it, targetEntry)
								}));
								const entrySnapshot: TimelineEntry = {
									...targetEntry,
									items: updatedItems
								};
								try {
									await onUpdateEntry!(originalIndex, entrySnapshot, expectedEntrySnapshot);
									if (targetEntry.items && targetEntry.items[itemIndex]) {
										targetEntry.items[itemIndex].type = normalizedNextType;
									} else {
										targetEntry.type = normalizedNextType;
									}
									item.type = normalizedNextType;
									const cards = itemCardElements.get(editKey);
									if (cards) {
										for (const ref of cards) {
											applyCardTypeStyle(ref.cardEl, normalizedNextType, ref.typeBadgeEl);
										}
									}
									reloadBoard?.();
								} catch (err) {
									Logger.error('[TrajectoryBoard] Failed to update event type:', err);
									showPluginNotice(t('trajectory.save-failed'));
								} finally {
									activeSavesCount--;
									if (activeSavesCount === 0) {
										onSaveStateChange?.(false);
									}
								}
							});
						}
					}).open();
				};
			} else {
				typeBadgeEl.disabled = true;
			}
		} else {
			const metaBar = event.createDiv('wn-trajectory-event-meta');
			const loreContainer = metaBar.createSpan('wn-trajectory-lore-badges');
			const renderCardLores = (loresList: string[]) => {
				loreContainer.empty();
				if (loresList.length === 0) return;
				if (loreBadgePlugin) {
					renderLoreBadges(loreContainer, loresList, bookFolder, loreBadgePlugin, true, 0, { colorizeByName: true });
				} else {
					for (const lore of loresList) {
						const badgeEl = loreContainer.createSpan({ cls: 'wn-badge wn-badge-lore', text: lore });
						applyLoreBadgeColor(badgeEl, lore);
					}
				}
			};
			renderCardLores(itemLores);

			if (canEdit) {
				const editLoreBtn = metaBar.createEl('button', {
					type: 'button',
					cls: 'clickable-icon wn-trajectory-lore-btn'
				});
				const editLoreLabel = t('timeline.edit-event-lore');
				editLoreBtn.setAttribute('aria-label', editLoreLabel);
				setTooltip(editLoreBtn, editLoreLabel);
				setIcon(editLoreBtn, 'book-open');
				editLoreBtn.onclick = (e) => {
					e.stopPropagation();
					const currentLores = getTimelineItemLores(item, entry);
					new TimelineLorePickerModal(app, {
						title: editLoreLabel,
						loreOptions: availableLoreOptions,
						selectedLores: currentLores,
						onConfirm: async (nextLores) => {
							await closeAllActiveEditors();
							activeSavesCount++;
							if (activeSavesCount === 1) {
								onSaveStateChange?.(true);
							}
							await enqueueSave(async () => {
								const targetEntry = allEntries![originalIndex] ?? entry;
								const expectedEntrySnapshot = deepCloneEntry(targetEntry);
								const currentItems = getTimelineEntryItems(targetEntry, { ensureNonEmpty: true });
								const updatedItems = currentItems.map((it, idx) => ({
									...it,
									type: getTimelineItemType(it, targetEntry) || '',
									lores: idx === itemIndex ? [...nextLores] : getTimelineItemLores(it, targetEntry)
								}));
								const entrySnapshot: TimelineEntry = {
									...targetEntry,
									items: updatedItems
								};
								try {
									await onUpdateEntry!(originalIndex, entrySnapshot, expectedEntrySnapshot);
									if (targetEntry.items && targetEntry.items[itemIndex]) {
										targetEntry.items[itemIndex].lores = [...nextLores];
									} else {
										targetEntry.lores = [...nextLores];
									}
									item.lores = [...nextLores];
									renderCardLores(nextLores);
									reloadBoard?.();
								} catch (err) {
									Logger.error('[TrajectoryBoard] Failed to update event lore:', err);
									showPluginNotice(t('trajectory.save-failed'));
								} finally {
									activeSavesCount--;
									if (activeSavesCount === 0) {
										onSaveStateChange?.(false);
									}
								}
							});
						}
					}).open();
				};
			}
		}

		applyCardTypeStyle(event, rawItemType, typeBadgeEl);
		registerItemCardEl(editKey, event, typeBadgeEl);

		textDiv.onclick = (e) => {
			e.stopPropagation();
			if (textDiv.hasClass('is-editing') || !canEdit) return;

			if (activeEdits.has(editKey)) return;
			activeEdits.add(editKey);

			const currentDesc = item.description || '';
			textDiv.empty();
			textDiv.removeClass('is-empty');
			textDiv.addClass('is-editing');
			textDiv.onkeydown = null;
			setupStickyNoteParagraphEditor(textDiv, currentDesc);

			textDiv.focus({ preventScroll: true });
			const ownerDocument = textDiv.ownerDocument;
			const selection = ownerDocument.defaultView?.getSelection();
			if (selection) {
				const range = ownerDocument.createRange();
				range.selectNodeContents(textDiv);
				range.collapse(false);
				selection.removeAllRanges();
				selection.addRange(range);
			}

			let saveDone = false;
			const saveDesc = async () => {
				if (saveDone || !textDiv.hasClass('is-editing')) return;
				saveDone = true;
				activeEditorBlurMap.delete(editKey);

				const newVal = getStickyNoteEditorContent(textDiv).trim();

				if (newVal === currentDesc) {
					updateItemTextDom(editKey, currentDesc, originalIndex);
					activeEdits.delete(editKey);
					return;
				}

				updateItemTextDom(editKey, newVal, originalIndex);

				activeSavesCount++;
				if (activeSavesCount === 1) {
					onSaveStateChange?.(true);
				}

				const targetOriginalIndex = originalIndex;
				await enqueueSave(async () => {
					const targetEntry = allEntries![targetOriginalIndex] ?? entry;
					const originalItemDesc = currentDesc;

					const expectedEntrySnapshot: TimelineEntry = deepCloneEntry(targetEntry);

					const clonedItems = targetEntry.items && targetEntry.items.length > 0
						? targetEntry.items.map((it, idx) => ({
							...it,
							description: idx === itemIndex ? newVal : it.description
						}))
						: undefined;

					const entrySnapshot: TimelineEntry = {
						...targetEntry,
						lores: targetEntry.lores ? [...targetEntry.lores] : undefined,
						items: clonedItems,
						description: clonedItems ? targetEntry.description : newVal
					};

					try {
						await onUpdateEntry!(targetOriginalIndex, entrySnapshot, expectedEntrySnapshot);
						if (targetEntry.items && targetEntry.items[itemIndex]) {
							targetEntry.items[itemIndex].description = newVal;
						} else {
							targetEntry.description = newVal;
						}
						item.description = newVal;
					} catch (err) {
						Logger.error('[TrajectoryBoard] Failed to update description:', err);
						showPluginNotice(t('trajectory.save-failed'));
						if (targetEntry.items && targetEntry.items[itemIndex]) {
							targetEntry.items[itemIndex].description = originalItemDesc;
						} else {
							targetEntry.description = originalItemDesc;
						}
						item.description = originalItemDesc;
						updateItemTextDom(editKey, originalItemDesc, originalIndex);
					} finally {
						activeSavesCount--;
						if (activeSavesCount === 0) {
							onSaveStateChange?.(false);
						}
						activeEdits.delete(editKey);
					}
				});
			};

			activeEditorBlurMap.set(editKey, saveDesc);
			textDiv.onblur = () => { void saveDesc(); };
		};
	};

	const renderEvolutionCard = (
		cell: HTMLElement,
		evoCard: TimelineEvolutionCard,
		cardOptions?: { isSpanning?: boolean; clippedStart?: boolean; clippedEnd?: boolean }
	): void => {
		const isExitEvo = evoCard.targetTab === 'base';
		const isRelationEvo = evoCard.targetTab === 'relations';
		const evoTypeCls = isExitEvo
			? 'is-exit-evo'
			: (isRelationEvo ? 'is-relation-evo' : 'is-state-evo');
		const eventCls = [
			'wn-trajectory-event',
			'is-lore-evolution',
			'has-type-color',
			evoTypeCls,
			evoCard.important ? 'is-important' : '',
			cardOptions?.isSpanning ? 'is-spanning' : '',
			cardOptions?.clippedStart ? 'is-clipped-start' : '',
			cardOptions?.clippedEnd ? 'is-clipped-end' : ''
		].filter(Boolean).join(' ');
		const event = cell.createDiv(eventCls);
		if (!isExitEvo) {
			event.setCssProps({
				'--wn-trajectory-type-color': getTimelineEvolutionColor(isRelationEvo ? 'relation' : 'state')
			});
		}
		event.setAttribute('role', 'button');
		event.setAttribute('tabindex', '0');

		const metaBar = event.createDiv('wn-trajectory-event-meta is-evo-top');
		const evoBadgeBtn = metaBar.createEl('button', {
			type: 'button',
			cls: `wn-trajectory-type-badge wn-trajectory-evo-badge ${evoTypeCls}`,
			text: isExitEvo
				? t('timeline.lore-evolution-exit-badge')
				: (isRelationEvo
					? t('timeline.lore-evolution-relation-badge')
					: t('timeline.lore-evolution-state-badge'))
		});
		if (onOpenEvolutionCard) {
			evoBadgeBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				onOpenEvolutionCard(evoCard);
			});
		}

		if (evoCard.changes.length > 0) {
			const textDiv = event.createDiv({ cls: 'wn-trajectory-event-text is-lore-evolution' });
			const chipsWrap = textDiv.createDiv({ cls: 'wn-trajectory-evo-chips' });
			for (const ch of evoCard.changes) {
				const isRemoved = ch.kind === 'attr_remove' || ch.kind === 'rel_remove';
				chipsWrap.createSpan({
					cls: `wn-trajectory-evo-chip${isRemoved ? ' is-removed' : ''}`,
					text: ch.summary.replace(/^~~|~~$/g, '')
				});
			}
		}

		if (onOpenEvolutionCard) {
			const openHandler = (e: Event) => {
				e.stopPropagation();
				onOpenEvolutionCard(evoCard);
			};
			event.addEventListener('click', openHandler);
			event.addEventListener('keydown', (e: KeyboardEvent) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					openHandler(e);
				}
			});
		}
	};

	const renderSwimlane = (
		label: string,
		occupiedColsMap: Map<number, TrajectoryItemRef[]>,
		laneOptions?: { isUnassociated?: boolean; laneTypeColor?: string; evolutionCards?: TimelineEvolutionCard[] }
	): void => {
		const isUnassociated = Boolean(laneOptions?.isUnassociated);
		const laneTypeColor = laneOptions?.laneTypeColor || '';
		const laneEvoCards = laneOptions?.evolutionCards ?? [];
		const headerCls = [
			'wn-trajectory-lane-header',
			'is-lore',
			isUnassociated ? 'is-unassociated' : '',
			laneTypeColor ? 'has-type-color' : ''
		].filter(Boolean).join(' ');

		type SwimlaneSpanData =
			| { kind: 'event'; itemRef: TrajectoryItemRef; clippedStart: boolean; clippedEnd: boolean }
			| { kind: 'evolution'; evoCard: TimelineEvolutionCard; clippedStart: boolean; clippedEnd: boolean };

		const spanningIntervals: Array<{
			start: number;
			end: number;
			data: SwimlaneSpanData;
		}> = [];
		const pointColsMap = new Map<number, Array<{ kind: 'event'; itemRef: TrajectoryItemRef } | { kind: 'evolution'; evoCard: TimelineEvolutionCard }>>();

		// 1. Place lane evolution cards at their start node column only (no cross-column spanning)
		for (const evoCard of laneEvoCards) {
			const startCol = colIndexByOrigEntryIndex.get(evoCard.startNodeIndex);
			if (startCol !== undefined) {
				let list = pointColsMap.get(startCol);
				if (!list) {
					list = [];
					pointColsMap.set(startCol, list);
				}
				list.push({ kind: 'evolution', evoCard });
			}
		}

		// 2. Place regular timeline events
		occupiedColsMap.forEach((matchingItems, colIndex) => {
			for (const itemRef of matchingItems) {
				const endRef = itemRef.item.endNode?.trim();
				let placedAsSpan = false;
				if (endRef) {
					const endOrigIdx = resolveTimelineNodeRefIndex(allSourceEntries, endRef);
					if (endOrigIdx >= 0 && itemRef.originalIndex >= 0) {
						const range = resolveVisibleRangeFromIndices(itemRef.originalIndex, endOrigIdx, colIndexByOrigEntryIndex);
						if (range && range.endPos > range.startPos) {
							spanningIntervals.push({
								start: range.startPos,
								end: range.endPos,
								data: { kind: 'event', itemRef, clippedStart: range.clippedStart, clippedEnd: range.clippedEnd }
							});
							placedAsSpan = true;
						}
					}
				}
				if (!placedAsSpan) {
					let list = pointColsMap.get(colIndex);
					if (!list) {
						list = [];
						pointColsMap.set(colIndex, list);
					}
					list.push({ kind: 'event', itemRef });
				}
			}
		});

		const packedSpansInLane = packIntervalTracks(spanningIntervals);

		const occupiedTracksByCol = new Map<number, Set<number>>();
		for (const packedItem of packedSpansInLane.items) {
			for (let colIdx = packedItem.start; colIdx <= packedItem.end; colIdx++) {
				let tracks = occupiedTracksByCol.get(colIdx);
				if (!tracks) {
					tracks = new Set<number>();
					occupiedTracksByCol.set(colIdx, tracks);
				}
				tracks.add(packedItem.track);
			}
		}

		const pointPlacements: Array<{
			colIndex: number;
			matchingItems: Array<{ kind: 'event'; itemRef: TrajectoryItemRef } | { kind: 'evolution'; evoCard: TimelineEvolutionCard }>;
			startTrack: number;
			nextOccupiedTrack: number | null;
		}> = [];
		let maxRequiredTrack = packedSpansInLane.trackCount - 1;

		pointColsMap.forEach((matchingItems, colIndex) => {
			if (matchingItems.length === 0) return;
			const occupied = occupiedTracksByCol.get(colIndex);
			let startTrack = 0;
			if (occupied) {
				while (occupied.has(startTrack)) {
					startTrack++;
				}
			}
			let nextOccupiedTrack: number | null = null;
			if (occupied) {
				for (const track of occupied) {
					if (track > startTrack && (nextOccupiedTrack === null || track < nextOccupiedTrack)) {
						nextOccupiedTrack = track;
					}
				}
			}
			if (startTrack > maxRequiredTrack) {
				maxRequiredTrack = startTrack;
			}
			pointPlacements.push({ colIndex, matchingItems, startTrack, nextOccupiedTrack });
		});

		const totalLaneRows = Math.max(1, maxRequiredTrack + 1);

		const headerEl = grid.createDiv({ cls: headerCls, text: label });
		if (laneTypeColor) {
			headerEl.setCssProps({ '--wn-trajectory-type-color': laneTypeColor });
		}
		place(headerEl, row, 1, 1, totalLaneRows);

		if (columns.length > 0) {
			const laneBg = grid.createDiv('wn-trajectory-lane-bg is-lore');
			place(laneBg, row, 2, columns.length, totalLaneRows);
		}

		for (const packedItem of packedSpansInLane.items) {
			const cell = grid.createDiv('wn-trajectory-cell is-lore is-spanning');
			place(cell, row + packedItem.track, packedItem.start + 2, packedItem.end - packedItem.start + 1);
			if (packedItem.data.kind === 'evolution') {
				renderEvolutionCard(cell, packedItem.data.evoCard, {
					isSpanning: true,
					clippedStart: packedItem.data.clippedStart,
					clippedEnd: packedItem.data.clippedEnd
				});
			} else {
				renderEventCard(cell, packedItem.data.itemRef, {
					isSpanning: true,
					clippedStart: packedItem.data.clippedStart,
					clippedEnd: packedItem.data.clippedEnd
				});
			}
		}

		for (const { colIndex, matchingItems, startTrack, nextOccupiedTrack } of pointPlacements) {
			const cell = grid.createDiv('wn-trajectory-cell is-lore');
			const rowSpan = nextOccupiedTrack !== null
				? nextOccupiedTrack - startTrack
				: totalLaneRows - startTrack;
			place(cell, row + startTrack, colIndex + 2, 1, rowSpan);

			const eventEntries = matchingItems.filter(
				(e): e is { kind: 'event'; itemRef: TrajectoryItemRef } => e.kind === 'event'
			);
			const evoEntries = matchingItems.filter(
				(e): e is { kind: 'evolution'; evoCard: TimelineEvolutionCard } => e.kind === 'evolution'
			);
			const presentItemIndices = new Set(eventEntries.map(e => e.itemRef.itemIndex));
			const topEvos: TimelineEvolutionCard[] = [];
			const beforeEventEvos = new Map<number, TimelineEvolutionCard[]>();
			for (const { evoCard } of evoEntries) {
				if (evoCard.beforeItemIndex !== undefined && presentItemIndices.has(evoCard.beforeItemIndex)) {
					const list = beforeEventEvos.get(evoCard.beforeItemIndex) || [];
					list.push(evoCard);
					beforeEventEvos.set(evoCard.beforeItemIndex, list);
				} else {
					topEvos.push(evoCard);
				}
			}

			for (const evoCard of topEvos) {
				renderEvolutionCard(cell, evoCard);
			}
			for (const { itemRef } of eventEntries) {
				const anchored = beforeEventEvos.get(itemRef.itemIndex);
				if (anchored) {
					for (const evoCard of anchored) {
						renderEvolutionCard(cell, evoCard);
					}
				}
				renderEventCard(cell, itemRef);
			}
		}
		row += totalLaneRows;
	};

	if (laneMode === 'type') {
		const undefinedTypeColsMap = new Map<number, TrajectoryItemRef[]>();
		const typeColsMap = new Map<string, Map<number, TrajectoryItemRef[]>>();
		let hasUndefinedType = false;

		columns.forEach((col, colIndex) => {
			for (const itemRef of col.items) {
				const rawItemType = getTimelineItemType(itemRef.item, itemRef.entry);
				if (!rawItemType) {
					hasUndefinedType = true;
					let list = undefinedTypeColsMap.get(colIndex);
					if (!list) {
						list = [];
						undefinedTypeColsMap.set(colIndex, list);
					}
					list.push(itemRef);
				} else {
					let colMap = typeColsMap.get(rawItemType);
					if (!colMap) {
						colMap = new Map<number, TrajectoryItemRef[]>();
						typeColsMap.set(rawItemType, colMap);
					}
					let list = colMap.get(colIndex);
					if (!list) {
						list = [];
						colMap.set(colIndex, list);
					}
					list.push(itemRef);
				}
			}
		});

		const orderedPresentTypes = [
			...configuredTypes.filter(type => typeColsMap.has(type)),
			...allPresentTypes.filter(type => !configuredTypes.includes(type) && typeColsMap.has(type))
		];

		if (hasUndefinedType) {
			renderSwimlane(t('trajectory.undefined-type'), undefinedTypeColsMap, { isUnassociated: true });
		}
		for (const type of orderedPresentTypes) {
			const colMap = typeColsMap.get(type) ?? new Map<number, TrajectoryItemRef[]>();
			renderSwimlane(type, colMap, { laneTypeColor: getTypeColor(type) });
		}
	} else {
		const unassociatedColsMap = new Map<number, TrajectoryItemRef[]>();
		const loreColsMap = new Map<string, Map<number, TrajectoryItemRef[]>>();
		for (const lore of lores) {
			loreColsMap.set(lore, new Map<number, TrajectoryItemRef[]>());
		}

		let hasUnassociated = false;
		columns.forEach((col, colIndex) => {
			for (const itemRef of col.items) {
				const itemLores = getTimelineItemLores(itemRef.item, itemRef.entry);
				if (itemLores.length === 0) {
					hasUnassociated = true;
					let list = unassociatedColsMap.get(colIndex);
					if (!list) {
						list = [];
						unassociatedColsMap.set(colIndex, list);
					}
					list.push(itemRef);
				} else {
					for (const lore of new Set(itemLores)) {
						const colMap = loreColsMap.get(lore);
						if (colMap) {
							let list = colMap.get(colIndex);
							if (!list) {
								list = [];
								colMap.set(colIndex, list);
							}
							list.push(itemRef);
						}
					}
				}
			}
		});

		const evoCardsByLore = new Map<string, TimelineEvolutionCard[]>();
		if (evolutionCardsByNodeIdx && evolutionCardsByNodeIdx.size > 0) {
			for (const cards of evolutionCardsByNodeIdx.values()) {
				for (const card of cards) {
					const list = evoCardsByLore.get(card.loreName) || [];
					list.push(card);
					evoCardsByLore.set(card.loreName, list);
				}
			}
		}

		if (hasUnassociated) {
			renderSwimlane(t('trajectory.unassociated'), unassociatedColsMap, { isUnassociated: true });
		}
		for (const lore of lores) {
			const colMap = loreColsMap.get(lore) ?? new Map<number, TrajectoryItemRef[]>();
			renderSwimlane(lore, colMap, { evolutionCards: evoCardsByLore.get(lore) });
		}
	}
}
