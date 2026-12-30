import { setIcon, setTooltip, TFile, type App, type WorkspaceLeaf } from 'obsidian';
import { t } from '../../../i18n';
import { ForceLayoutEngine } from '../../../services/ForceLayoutEngine';
import { showWarningNotice } from '../../../services/PluginNoticeService';
import {
	cleanLoreHeading,
	type CharacterManager
} from '../../../services/CharacterManager';
import {
	reconcileGraphData,
	type GraphData,
	type GraphEdge,
	type GraphNode,
	type RelationGraphManager
} from '../../../services/RelationGraphManager';
import {
	assignCategoryShapes,
	buildEdgeIdentityKey,
	getNextCategoryShape,
	isGraphCategoryShape,
	projectGraphSnapshot,
	resolveCategoryShape,
	type GraphCategoryOption,
	type GraphCategoryShape,
	type GraphDataset,
	type GraphFilterState,
	type GraphTimeMode,
	type ProjectedGraphResult,
	type RawGraphNodeRecord
} from '../../../services/lore/LoreGraphProjectionService';
import type { AccurateCountSettings, LoreGraphBookPersistState } from '../../../types/settings';
import { smartLocateAndHighlight } from '../../../utils/leaf';
import { isMobile } from '../../../utils/platform';
import { LoreEditModal, type LoreEditPlugin } from '../../LoreEditModal';
import { GraphHoverAdapter, resolveGraphNodeLoreEntry, type GraphHoverPluginContext } from '../GraphHoverAdapter';
import { GraphInteractionController } from '../GraphInteractionController';
import { GraphRenderer, type GraphRenderState, type ThemeColors } from '../GraphRenderer';
import type { MountedAnchoredPopover } from '../MultiSelectDropdown';
import { GraphEdgeEvolutionPopover } from './GraphEdgeEvolutionPopover';
import { GraphFullscreenModal } from './GraphFullscreenModal';
import { openFilterPopover, openMilestonePopover, renderGraphCategoryShapeIcon } from './GraphToolbarPopover';

const HOVER_PULSE_FRAME_INTERVAL_MS = 45;

export interface GraphWorkspacePluginContext extends GraphHoverPluginContext {
	app?: App;
	settings?: Partial<AccurateCountSettings>;
	saveSettings?: () => Promise<void>;
	lastFilePath?: string;
	characterManager: Pick<
		CharacterManager,
		'getCharacterFile'
	> & Partial<Pick<
		CharacterManager,
		| 'ensureInitialized'
		| 'getBookPathForFile'
		| 'isLorePath'
		| 'getLoreEntriesInFileOrder'
		| 'getLoreSnapshot'
		| 'updateLoreEntry'
		| 'deleteLoreEntry'
		| 'toggleLoreImportance'
		| 'isBorrowedLoreEntry'
		| 'findLoreFolder'
		| 'getAvailableLoreCategories'
	>>;
	relationGraphManager: Pick<RelationGraphManager, 'buildGraphData'> & Partial<Pick<RelationGraphManager, 'buildGraphDataset'>>;
}

export interface GraphWorkspaceOptions {
	app: App;
	plugin: GraphWorkspacePluginContext;
	container: HTMLElement;
	bookPath: string;
	files?: TFile[];
	primaryFile?: TFile | null;
	matchedLoreHeadings?: ReadonlySet<string>;
	sourceLeaf?: WorkspaceLeaf;
	onEmptyStateChange?: (isEmpty: boolean) => void;
}

export class GraphWorkspaceController {
	private readonly options: GraphWorkspaceOptions;
	private readonly app: App;
	private readonly plugin: GraphWorkspacePluginContext;
	private readonly rootEl: HTMLElement;
	private readonly doc: Document | undefined;
	private readonly win: Window;

	private toolbarEl!: HTMLElement;
	private statusStripEl!: HTMLElement;
	private graphWrapperEl!: HTMLElement;
	private canvasEl!: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D | null = null;
	private legendEl!: HTMLElement;
	private footerEl!: HTMLElement;
	private emptyEl: HTMLElement | null = null;

	private segButtons = new Map<Exclude<GraphTimeMode, 'milestone'>, HTMLButtonElement>();
	private milestoneBtnEl!: HTMLButtonElement;
	private milestoneBtnLabelEl!: HTMLElement;
	private contextPillEl!: HTMLElement;
	private filterBtnEl!: HTMLButtonElement;
	private filterBadgeEl!: HTMLElement;
	private legendToggleBtnEl!: HTMLButtonElement;
	private fullscreenBtnEl!: HTMLButtonElement;
	private fullscreenModal: GraphFullscreenModal | null = null;
	private paneFullscreenHostEl: HTMLElement | null = null;
	private boundPaneFullscreenKeydown: ((ev: KeyboardEvent) => void) | null = null;
	private fullscreenResizeRafId = 0;

	private dataset: GraphDataset | null = null;
	private projected: ProjectedGraphResult | null = null;
	private graphData: GraphData = { nodes: [], edges: [] };
	private engine: ForceLayoutEngine | null = null;
	private controller: GraphInteractionController | null = null;
	private hoverAdapter: GraphHoverAdapter | null = null;
	private edgePopover = new GraphEdgeEvolutionPopover();
	private activeToolbarPopover: MountedAnchoredPopover | null = null;
	private activeToolbarPopoverKind: 'milestone' | 'filter' | null = null;

	private filterState: GraphFilterState;
	private categoryShapes: Record<string, GraphCategoryShape> = {};
	private showLegend = true;
	private positionCache = new Map<string, { x: number; y: number; pinned: boolean }>();

	private renderState: GraphRenderState = {
		scale: 1.0,
		panX: 0,
		panY: 0,
		selectedNode: null,
		hoveredNode: null,
		localFocusNode: null,
		edgeDrawModeMap: new Map(),
		edgeOffsetMap: new Map(),
		combinedLabelMap: new Map(),
		graphData: { nodes: [], edges: [] },
		animTime: 0,
		selectedEdgeKey: null
	};

	private cachedThemeMode: boolean | null = null;
	private cachedColorsConnected = false;
	private currentColors: ThemeColors | null = null;
	private animationFrameId = 0;
	private currentAnimationToken = 0;
	private needsRender = true;
	private isDisposed = false;
	private loadToken = 0;
	private isFirstValidResize = true;
	private hasMeasuredVisibleSize = false;
	private hasAppliedInitialScale = false;
	private datasetHasMentions = false;
	private lastLoadParams: {
		primaryFile?: TFile | null;
		files?: TFile[];
		bookPath?: string;
		matchedLoreHeadings?: ReadonlySet<string>;
	} | null = null;
	private lastWidth = 600;
	private lastHeight = 400;
	private resizeObserver: ResizeObserver | null = null;
	private boundVisibilityChange: (() => void) | null = null;
	private saveSettingsTimer: number | null = null;
	private bookKey: string;
	private matchedLoreHeadings?: ReadonlySet<string>;

	constructor(options: GraphWorkspaceOptions) {
		this.options = options;
		this.app = options.app;
		this.plugin = options.plugin;
		this.rootEl = options.container;
		this.doc = options.container.ownerDocument ?? (typeof activeDocument !== 'undefined' ? activeDocument : undefined);
		this.win = this.doc?.defaultView ?? window;
		this.bookKey = options.bookPath || '__root__';
		this.matchedLoreHeadings = options.matchedLoreHeadings;
		this.renderState.filterMatchNodeIds = options.matchedLoreHeadings;

		const persisted = this.plugin.settings?.loreGraphState?.[this.bookKey];
		this.showLegend = persisted?.showLegend ?? true;
		this.categoryShapes = {};
		if (persisted?.categoryShapes) {
			for (const [key, val] of Object.entries(persisted.categoryShapes)) {
				if (isGraphCategoryShape(val)) {
					this.categoryShapes[key] = val;
				}
			}
		}
		this.filterState = {
			timeMode: persisted?.timeMode ?? 'latest',
			milestoneId: null,
			selectedCategories: persisted?.selectedCategories ? [...persisted.selectedCategories] : null,
			selectedTypes: null,
			hideUnappeared: persisted?.hideUnappeared ?? false,
			hideExited: persisted?.hideExited ?? false,
			importantOnly: false,
			hideIsolated: persisted?.hideIsolated ?? false,
			showMentions: persisted?.showMentions ?? false
		};

		this.buildDom();
		this.bindLifecycle();
	}

	private buildDom(): void {
		this.rootEl.empty();
		this.rootEl.addClass('wn-lore-graph-container');

		// Toolbar
		this.toolbarEl = this.rootEl.createDiv({ cls: 'wn-graph-toolbar' });
		const leftGroup = this.toolbarEl.createDiv({ cls: 'wn-graph-toolbar-left' });

		// Segmented switcher: 初始 | 当前 | 最新
		const segGroup = leftGroup.createDiv({
			cls: 'wn-graph-segmented',
			attr: {
				role: 'tablist',
				'aria-label': t('relation-graph.mode-group-label')
			}
		});
		const modes: Array<{ mode: Exclude<GraphTimeMode, 'milestone'>; labelKey: string }> = [
			{ mode: 'initial', labelKey: 'relation-graph.mode-initial' },
			{ mode: 'current', labelKey: 'relation-graph.mode-current' },
			{ mode: 'latest', labelKey: 'relation-graph.mode-latest' }
		];
		for (const item of modes) {
			const btn = segGroup.createEl('button', {
				cls: 'wn-graph-seg-btn clickable-icon',
				text: t(item.labelKey),
				attr: {
					type: 'button',
					role: 'tab',
					'aria-selected': 'false'
				}
			});
			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				this.closeToolbarPopover();
				this.setTimeMode(item.mode);
			});
			this.segButtons.set(item.mode, btn);
		}

		// Milestone dropdown trigger
		this.milestoneBtnEl = leftGroup.createEl('button', {
			cls: 'wn-graph-trigger-btn clickable-icon',
			attr: {
				type: 'button',
				'aria-haspopup': 'listbox',
				'aria-expanded': 'false'
			}
		});
		const msIcon = this.milestoneBtnEl.createSpan({
			cls: 'wn-graph-trigger-icon',
			attr: { 'aria-hidden': 'true' }
		});
		setIcon(msIcon, 'git-commit-horizontal');
		this.milestoneBtnLabelEl = this.milestoneBtnEl.createSpan({
			cls: 'wn-graph-trigger-label',
			text: t('relation-graph.mode-milestone')
		});
		const msChevron = this.milestoneBtnEl.createSpan({
			cls: 'wn-graph-trigger-chevron',
			attr: { 'aria-hidden': 'true' }
		});
		setIcon(msChevron, 'chevron-down');
		this.milestoneBtnEl.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.toggleMilestonePopover();
		});

		this.contextPillEl = leftGroup.createSpan({ cls: 'wn-graph-context-pill' });

		// Right controls
		const rightGroup = this.toolbarEl.createDiv({ cls: 'wn-graph-toolbar-right' });
		this.filterBtnEl = rightGroup.createEl('button', {
			cls: 'wn-graph-trigger-btn clickable-icon',
			attr: {
				type: 'button',
				'aria-haspopup': 'listbox',
				'aria-expanded': 'false'
			}
		});
		const filterIcon = this.filterBtnEl.createSpan({
			cls: 'wn-graph-trigger-icon',
			attr: { 'aria-hidden': 'true' }
		});
		setIcon(filterIcon, 'filter');
		this.filterBtnEl.createSpan({
			cls: 'wn-graph-trigger-label',
			text: t('relation-graph.filter-btn')
		});
		this.filterBadgeEl = this.filterBtnEl.createSpan({ cls: 'wn-graph-filter-badge' });
		this.filterBadgeEl.hide();
		this.filterBtnEl.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.toggleFilterPopover();
		});

		this.legendToggleBtnEl = rightGroup.createEl('button', {
			cls: 'wn-graph-icon-btn clickable-icon',
			attr: {
				type: 'button',
				'aria-label': t('relation-graph.legend-toggle')
			}
		});
		setTooltip(this.legendToggleBtnEl, t('relation-graph.legend-toggle'));
		setIcon(this.legendToggleBtnEl, 'info');
		this.legendToggleBtnEl.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.showLegend = !this.showLegend;
			this.syncLegendVisibility();
			this.schedulePersistState();
		});

		const fitBtn = rightGroup.createEl('button', {
			cls: 'wn-graph-icon-btn clickable-icon',
			attr: {
				type: 'button',
				'aria-label': t('relation-graph.reset-view')
			}
		});
		setTooltip(fitBtn, t('relation-graph.reset-view'));
		setIcon(fitBtn, 'rotate-ccw');
		fitBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.resetViewport();
		});

		this.fullscreenBtnEl = rightGroup.createEl('button', {
			cls: 'wn-graph-icon-btn wn-graph-fullscreen-btn clickable-icon',
			attr: {
				type: 'button',
				'aria-label': t('relation-graph.enter-fullscreen'),
				'aria-pressed': 'false'
			}
		});
		this.syncFullscreenButtonUi();
		this.fullscreenBtnEl.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.toggleFullscreen();
		});

		// Secondary status strip (auto-hidden when empty)
		this.statusStripEl = this.rootEl.createDiv({ cls: 'wn-graph-status-strip' });
		this.statusStripEl.hide();

		// Canvas wrapper
		this.graphWrapperEl = this.rootEl.createDiv({ cls: 'wn-lore-graph-wrapper' });
		this.canvasEl = this.graphWrapperEl.createEl('canvas', { cls: 'wn-lore-graph-canvas' });
		this.ctx = typeof this.canvasEl.getContext === 'function' ? this.canvasEl.getContext('2d') : null;

		const rect = typeof this.graphWrapperEl.getBoundingClientRect === 'function'
			? this.graphWrapperEl.getBoundingClientRect()
			: { width: 600, height: 400 };
		this.lastWidth = rect.width || 600;
		this.lastHeight = rect.height || 400;
		const dpr = this.win.devicePixelRatio || 1;
		this.canvasEl.width = this.lastWidth * dpr;
		this.canvasEl.height = this.lastHeight * dpr;

		const bottomOverlaysEl = this.graphWrapperEl.createDiv({ cls: 'wn-graph-bottom-overlays' });

		// Collapsible bottom-left legend
		this.legendEl = bottomOverlaysEl.createDiv({ cls: 'wn-graph-legend' });
		this.buildLegendContent();

		// Bottom-right footer stats & hint
		this.footerEl = bottomOverlaysEl.createDiv({ cls: 'wn-graph-footer-hint' });
		this.syncLegendVisibility();

		// Hover & Interaction
		this.hoverAdapter = new GraphHoverAdapter({
			app: this.app,
			canvas: this.canvasEl,
			anchorParent: this.graphWrapperEl,
			state: this.renderState,
			characterManager: this.plugin.characterManager,
			pluginContext: this.plugin,
			getSettings: () => ({
				enableLorePopover: this.plugin.settings?.enableLorePopover,
				enableMobileLorePopover: this.plugin.settings?.enableMobileLorePopover ?? false,
				lorePopoverCollapse: this.plugin.settings?.lorePopoverCollapse ?? false,
				hoverCardDelays: this.plugin.settings?.hoverCardDelays
			}),
			getBookPath: () => this.dataset?.bookPath || this.options.bookPath,
			isHidden: () => this.isHidden()
		});

		this.controller = new GraphInteractionController(
			this.canvasEl,
			this.renderState,
			{
				requestRender: () => this.requestRender(),
				onNodeDoubleClick: (node) => {
					this.resetHoverState();
					this.closeEdgePopover();
					this.openNodeDocument(node);
				},
				onBackgroundDoubleClick: () => {
					this.resetHoverState();
					this.closeEdgePopover();
					this.renderState.localFocusNode = null;
					this.renderState.selectedNode = null;
					this.requestRender();
				},
				onBackgroundClick: () => {
					this.closeEdgePopover();
				},
				onEdgeClick: (edge, screenX, screenY) => {
					this.resetHoverState();
					this.openEdgeEvolution(edge, screenX, screenY);
				},
				onNodeHover: (node, e) => {
					this.renderState.hoveredNode = node;
					this.hoverAdapter?.handleNodeHover(node, e);
				},
				onCanvasMouseLeave: (e) => {
					this.hoverAdapter?.handleCanvasMouseLeave(e);
				},
				onViewportInteraction: () => {
					this.hoverAdapter?.cancel();
					this.closeEdgePopover();
				},
				onNodeDragStart: (node) => {
					this.closeEdgePopover();
					const ln = this.engine?.nodes.find(n => n.id === node.id);
					if (ln) {
						ln.pinned = true;
						ln.fx = node.x;
						ln.fy = node.y;
					}
					node.pinned = true;
					this.positionCache.set(node.id, { x: node.x, y: node.y, pinned: true });
					this.renderState.selectedNode = node;
				},
				onNodeDrag: (node, x, y) => {
					const ln = this.engine?.nodes.find(n => n.id === node.id);
					if (ln) {
						ln.fx = x;
						ln.fy = y;
						ln.x = x;
						ln.y = y;
					}
					node.x = x;
					node.y = y;
					this.positionCache.set(node.id, { x, y, pinned: true });
					if (this.engine) {
						this.engine.reheat();
						if (this.engine.isConverged) {
							this.startAnimationLoop(false);
						}
					}
					this.requestRender();
				},
				onNodeDragEnd: (node) => {
					const ln = this.engine?.nodes.find(n => n.id === node.id);
					if (ln) {
						ln.pinned = true;
						ln.fx = node.x;
						ln.fy = node.y;
					}
					node.pinned = true;
					this.positionCache.set(node.id, { x: node.x, y: node.y, pinned: true });
				}
			},
			{ zoomSensitivity: 0.001 }
		);
		this.controller.bindEvents();
	}

	private bindLifecycle(): void {
		const onVisibilityChange = () => {
			if (this.isHidden()) {
				this.resetHoverState();
				this.closeEdgePopover();
				if (this.animationFrameId) {
					this.win.cancelAnimationFrame(this.animationFrameId);
					this.animationFrameId = 0;
				}
			} else if (this.engine && !this.animationFrameId) {
				this.requestRender();
			}
		};
		this.boundVisibilityChange = onVisibilityChange;
		this.doc?.addEventListener?.('visibilitychange', onVisibilityChange);

		const ResizeObserverCtor = (this.win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
			?? (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined);
		if (ResizeObserverCtor) {
			this.resizeObserver = new ResizeObserverCtor(() => {
				this.handleResize();
			});
			this.resizeObserver.observe(this.graphWrapperEl);
		}
	}

	private handleResize(): void {
		const rect = typeof this.graphWrapperEl.getBoundingClientRect === 'function'
			? this.graphWrapperEl.getBoundingClientRect()
			: { width: 0, height: 0 };
		if (
			this.isDisposed
			|| !this.canvasEl.isConnected
			|| (this.doc && (this.doc.hidden || this.doc.visibilityState === 'hidden'))
			|| rect.width === 0
			|| rect.height === 0
		) {
			this.hasMeasuredVisibleSize = false;
			if (this.animationFrameId) {
				this.win.cancelAnimationFrame(this.animationFrameId);
				this.animationFrameId = 0;
			}
			this.resetHoverState();
			return;
		}
		this.hasMeasuredVisibleSize = true;
		if (!this.isFirstValidResize && rect.width === this.lastWidth && rect.height === this.lastHeight) return;

		const dpr = this.win.devicePixelRatio || 1;
		this.canvasEl.width = rect.width * dpr;
		this.canvasEl.height = rect.height * dpr;

		const dx = (rect.width - this.lastWidth) / 2;
		const dy = (rect.height - this.lastHeight) / 2;
		this.lastWidth = rect.width;
		this.lastHeight = rect.height;

		if (dx !== 0 || dy !== 0) {
			for (const node of this.graphData.nodes) {
				node.x += dx;
				node.y += dy;
			}
			for (const pos of this.positionCache.values()) {
				pos.x += dx;
				pos.y += dy;
			}
		}

		if (this.engine) {
			this.engine.resize(rect.width, rect.height);
			if (this.isFirstValidResize && !this.hasAppliedInitialScale && this.graphData.nodes.length > 0) {
				this.renderState.panX = 0;
				this.renderState.panY = 0;
				const nodeCount = this.graphData.nodes.length;
				this.renderState.scale = nodeCount <= 6 ? 2.2 : (nodeCount <= 12 ? 1.6 : (nodeCount <= 25 ? 1.2 : 1.0));
				this.hasAppliedInitialScale = true;
			}
		}
		this.isFirstValidResize = false;
		this.requestRender();
	}

	public onActiveFileChange(file: TFile | null): void {
		if (this.isDisposed || !this.dataset?.progressCtx || !file) return;
		const nextIdx = this.dataset.progressCtx.chapterIndexByPath.get(file.path);
		if (nextIdx === undefined) return;
		if (this.dataset.currentChapterIdx === nextIdx) return;

		this.dataset.currentChapterIdx = nextIdx;
		this.dataset.currentChapterLabel =
			this.dataset.progressCtx.orderedChapters[nextIdx]?.basename ?? file.basename;

		if (this.filterState.timeMode === 'current') {
			this.closeEdgePopover();
			this.applyProjection(false);
			this.requestRender();
		}
	}

	private syncCurrentChapterFromWorkspace(): void {
		if (!this.dataset?.progressCtx) return;
		const ctx = this.dataset.progressCtx;
		const resolvePath = (candidatePath: string | null | undefined): number | null => {
			if (!candidatePath) return null;
			const idx = ctx.chapterIndexByPath.get(candidatePath);
			return idx !== undefined ? idx : null;
		};

		let nextIdx = resolvePath(this.app.workspace?.getActiveFile?.()?.path);
		if (nextIdx === null && this.plugin.lastFilePath) {
			nextIdx = resolvePath(this.plugin.lastFilePath);
		}
		if (nextIdx === null || nextIdx === this.dataset.currentChapterIdx) return;

		this.dataset.currentChapterIdx = nextIdx;
		this.dataset.currentChapterLabel = ctx.orderedChapters[nextIdx]?.basename ?? null;
		if (this.filterState.timeMode === 'current') {
			this.closeEdgePopover();
			this.applyProjection(false);
		}
	}

	public getCanvas(): HTMLCanvasElement | null {
		return this.canvasEl ?? null;
	}

	public getGraphData(): GraphData {
		return this.graphData;
	}

	public getRenderState(): GraphRenderState {
		return this.renderState;
	}

	public getEngine(): ForceLayoutEngine | null {
		return this.engine;
	}

	public requestRender(): void {
		this.needsRender = true;
		if (!this.animationFrameId && this.engine && !this.isHidden()) {
			this.startAnimationLoop(false);
		}
	}

	public onThemeChange(): void {
		this.cachedThemeMode = null;
		this.cachedColorsConnected = false;
		this.currentColors = null;
		if (this.graphData.edges.length > 0) {
			const colors = this.ensureThemeColors();
			GraphRenderer.buildEdgeOffsets(this.graphData, this.renderState, colors.curveOffset, true);
		}
		if (this.dataset) {
			this.syncLegendContent(this.dataset.categories, this.dataset.types);
		}
		this.requestRender();
	}

	public onVisibilityCheck(): void {
		if (this.isHidden()) {
			this.resetHoverState();
			if (this.animationFrameId) {
				this.win.cancelAnimationFrame(this.animationFrameId);
				this.animationFrameId = 0;
			}
		} else {
			this.syncCurrentChapterFromWorkspace();
			if (this.engine && !this.animationFrameId) {
				this.requestRender();
			}
		}
	}

	public async load(params?: {
		primaryFile?: TFile | null;
		files?: TFile[];
		bookPath?: string;
		matchedLoreHeadings?: ReadonlySet<string>;
		forceResetPositions?: boolean;
	}): Promise<boolean> {
		if (this.isDisposed) return false;
		const token = ++this.loadToken;
		this.lastLoadParams = {
			primaryFile: params?.primaryFile ?? this.options.primaryFile ?? null,
			files: params?.files ?? this.options.files,
			bookPath: params?.bookPath ?? this.options.bookPath,
			matchedLoreHeadings: params?.matchedLoreHeadings ?? this.matchedLoreHeadings
		};
		if (params?.bookPath !== undefined) {
			this.bookKey = params.bookPath || '__root__';
		}
		if (params?.matchedLoreHeadings !== undefined) {
			this.matchedLoreHeadings = params.matchedLoreHeadings;
			this.renderState.filterMatchNodeIds = params.matchedLoreHeadings;
		}
		if (params?.forceResetPositions) {
			this.positionCache.clear();
		}

		const files = params?.files ?? this.options.files;
		const primaryFile = params?.primaryFile ?? this.options.primaryFile ?? files?.[0] ?? null;
		const includeMentions = this.filterState.showMentions;
		const dataset = await this.fetchDataset(primaryFile, files, includeMentions);
		if (this.isDisposed || token !== this.loadToken) return false;

		this.datasetHasMentions = includeMentions || typeof this.plugin.relationGraphManager.buildGraphDataset !== 'function';
		this.dataset = dataset;
		if (this.applyCategoryShapesToDataset(dataset)) {
			this.schedulePersistState();
		}
		this.syncLegendContent(dataset.categories, dataset.types);

		if (dataset.nodes.length === 0) {
			this.showEmptyState(t('relation-graph.no-data'));
			return false;
		}

		this.applyProjection(params?.forceResetPositions ?? !this.engine);
		return true;
	}

	public updateFilterMatches(nextMatches?: ReadonlySet<string>): void {
		this.matchedLoreHeadings = nextMatches;
		this.renderState.filterMatchNodeIds = nextMatches;
		this.requestRender();
	}

	private async fetchDataset(primaryFile: TFile | null, files?: TFile[], includeMentions: boolean = true): Promise<GraphDataset> {
		if (typeof this.plugin.relationGraphManager.buildGraphDataset === 'function') {
			return this.plugin.relationGraphManager.buildGraphDataset(primaryFile, {
				files,
				includeMentions
			});
		}

		// Backward-compatible fallback for legacy mocks implementing only buildGraphData
		const fallbackData = files !== undefined
			? await this.plugin.relationGraphManager.buildGraphData(primaryFile, { files })
			: await this.plugin.relationGraphManager.buildGraphData(primaryFile);
		const categoryMap = new Map<string, GraphCategoryOption>();
		const typeSet = new Set<string>();
		const rawNodes: RawGraphNodeRecord[] = fallbackData.nodes.map((node) => {
			const catKey = node.categoryKey ?? node.sourcePath ?? node.file?.path ?? 'default';
			const catLabel = node.categoryLabel ?? node.file?.basename ?? 'Lore';
			let cat = categoryMap.get(catKey);
			if (!cat) {
				cat = {
					key: catKey,
					label: catLabel,
					shape: node.shape ?? resolveCategoryShape(catLabel, categoryMap.size)
				};
				categoryMap.set(catKey, cat);
			}
			if (node.nodeType?.trim()) typeSet.add(node.nodeType.trim());
			const outgoing = fallbackData.edges.filter(e => e.source === node.id);
			return {
				id: node.id,
				file: node.file,
				sourcePath: node.sourcePath ?? node.file?.path ?? '',
				heading: node.heading,
				categoryKey: cat.key,
				categoryLabel: cat.label,
				shape: cat.shape,
				nodeType: node.nodeType,
				isProtagonist: node.isProtagonist,
				important: node.important,
				aliases: node.aliases,
				relations: outgoing.filter(e => e.type === 'explicit').map(e => ({
					label: e.label,
					target: e.target
				})),
				firstAppearanceIdx: null,
				appearanceCount: 0,
				mentionTargets: outgoing.filter(e => e.type === 'mention').map(e => e.target),
				originalNode: node
			};
		});

		return {
			bookPath: this.options.bookPath,
			nodes: rawNodes,
			categories: Array.from(categoryMap.values()),
			types: Array.from(typeSet),
			milestones: [],
			currentChapterIdx: null,
			currentChapterLabel: null,
			latestChapterIdx: -1,
			latestChapterLabel: null,
			hasChapters: false
		};
	}

	private applyProjection(isInitialLayout: boolean): void {
		if (!this.dataset || this.isDisposed) return;

		// Sanitize persisted category keys against current dataset
		if (this.filterState.selectedCategories !== null && this.dataset.categories.length > 0) {
			const validKeys = new Set(this.dataset.categories.map(c => c.key));
			const retained = this.filterState.selectedCategories.filter(k => validKeys.has(k));
			this.filterState.selectedCategories =
				retained.length === 0 || retained.length === this.dataset.categories.length ? null : retained;
		}

		// Snapshot current positions before reconciling
		for (const node of this.graphData.nodes) {
			this.positionCache.set(node.id, { x: node.x, y: node.y, pinned: node.pinned });
		}

		const projected = projectGraphSnapshot(this.dataset, this.filterState, {
			mentionLabel: t('relation-graph.edge-mention')
		});
		this.projected = projected;

		this.syncToolbarUi();
		this.syncStatusStrip();
		this.syncFooter();

		if (projected.graphData.nodes.length === 0) {
			this.showEmptyState(t('relation-graph.filtered-empty'), true);
			return;
		}

		this.clearEmptyState();

		const width = this.lastWidth || 600;
		const height = this.lastHeight || 400;
		const cx = width / 2;
		const cy = height / 2;
		const radius = Math.min(cx, cy) * 0.8;

		// Restore cached coordinates for existing nodes so switching perspectives keeps positions stable
		let hasAnyUncached = false;
		const cachedIds = new Set<string>();
		projected.graphData.nodes.forEach((node, idx) => {
			const cached = this.positionCache.get(node.id);
			if (cached) {
				cachedIds.add(node.id);
				node.x = cached.x;
				node.y = cached.y;
				node.pinned = cached.pinned;
				node.vx = 0;
				node.vy = 0;
			} else {
				hasAnyUncached = true;
				const angle = (idx / projected.graphData.nodes.length) * Math.PI * 2;
				node.x = cx + radius * Math.cos(angle);
				node.y = cy + radius * Math.sin(angle);
				node.vx = 0;
				node.vy = 0;
				node.pinned = false;
			}
		});

		if (!this.engine || isInitialLayout) {
			this.graphData = projected.graphData;
			this.renderState.graphData = this.graphData;
			this.renderState.selectedNode = null;
			this.renderState.selectedEdgeKey = null;
			this.controller?.updateLayout(this.graphData);

			this.engine?.destroy();
			this.engine = new ForceLayoutEngine(this.graphData.nodes, this.graphData.edges, width, height);
			const colors = this.ensureThemeColors();
			GraphRenderer.buildEdgeOffsets(this.graphData, this.renderState, colors.curveOffset, true);
			this.startAnimationLoop(isInitialLayout);
			return;
		}

		const prevNodeIds = new Set(this.graphData.nodes.map(n => n.id));
		const { nodesChanged, edgesChanged, physicsChanged } = reconcileGraphData(
			this.graphData,
			projected.graphData,
			width,
			height,
			cachedIds
		);
		const hadNewNodes = hasAnyUncached || this.graphData.nodes.some(n => !prevNodeIds.has(n.id));

		if (!nodesChanged && !edgesChanged) {
			return;
		}

		if (nodesChanged) {
			if (this.renderState.selectedNode && !this.graphData.nodes.includes(this.renderState.selectedNode)) {
				this.renderState.selectedNode = null;
			}
			if (this.renderState.hoveredNode && !this.graphData.nodes.includes(this.renderState.hoveredNode)) {
				this.resetHoverState();
			}
			this.controller?.updateLayout(this.graphData);
		}
		if (edgesChanged) {
			const colors = this.ensureThemeColors();
			GraphRenderer.buildEdgeOffsets(this.graphData, this.renderState, colors.curveOffset, true);
		}

		if (physicsChanged && hadNewNodes) {
			this.engine.updateData(this.graphData.nodes, this.graphData.edges);
			this.startAnimationLoop(false);
		} else {
			if (physicsChanged) {
				this.engine.updateData(this.graphData.nodes, this.graphData.edges);
			}
			this.requestRender();
		}
	}

	private setTimeMode(mode: Exclude<GraphTimeMode, 'milestone'>): void {
		this.filterState.timeMode = mode;
		this.filterState.milestoneId = null;
		if (mode === 'current') {
			this.syncCurrentChapterFromWorkspace();
		}
		this.closeEdgePopover();
		this.applyProjection(false);
		this.schedulePersistState();
	}

	private toggleMilestonePopover(): void {
		if (this.activeToolbarPopoverKind === 'milestone') {
			this.closeToolbarPopover();
			return;
		}
		this.closeToolbarPopover();
		this.activeToolbarPopoverKind = 'milestone';
		this.activeToolbarPopover = openMilestonePopover({
			anchorEl: this.milestoneBtnEl,
			milestones: this.dataset?.milestones ?? [],
			activeMilestoneId: this.filterState.timeMode === 'milestone' ? this.filterState.milestoneId : null,
			onSelect: (milestone) => {
				this.filterState.timeMode = 'milestone';
				this.filterState.milestoneId = milestone.id;
				this.closeEdgePopover();
				this.applyProjection(false);
			},
			onClose: () => {
				this.activeToolbarPopover = null;
				this.activeToolbarPopoverKind = null;
				this.milestoneBtnEl.setAttribute('aria-expanded', 'false');
			}
		});
	}

	private toggleFilterPopover(): void {
		if (this.activeToolbarPopoverKind === 'filter') {
			this.closeToolbarPopover();
			return;
		}
		this.closeToolbarPopover();
		this.activeToolbarPopoverKind = 'filter';
		this.activeToolbarPopover = openFilterPopover({
			anchorEl: this.filterBtnEl,
			categories: this.dataset?.categories ?? [],
			types: this.dataset?.types ?? [],
			filter: this.filterState,
			getTypeColor: (type) => GraphRenderer.getNodeTypeColor(type, this.ensureThemeColors()),
			onCycleCategoryShape: (key) => this.cycleCategoryShape(key),
			onUpdate: (patch) => {
				Object.assign(this.filterState, patch);
				this.closeEdgePopover();
				this.schedulePersistState();
				if (patch.showMentions === true && !this.datasetHasMentions && this.lastLoadParams) {
					void this.load({ ...this.lastLoadParams, forceResetPositions: false });
					return;
				}
				this.applyProjection(false);
			},
			onClose: () => {
				this.activeToolbarPopover = null;
				this.activeToolbarPopoverKind = null;
				this.filterBtnEl.setAttribute('aria-expanded', 'false');
			}
		});
	}

	private closeToolbarPopover(): void {
		if (this.activeToolbarPopover) {
			this.activeToolbarPopover.destroy();
			this.activeToolbarPopover = null;
		}
		this.activeToolbarPopoverKind = null;
		this.milestoneBtnEl?.setAttribute('aria-expanded', 'false');
		this.filterBtnEl?.setAttribute('aria-expanded', 'false');
	}

	private syncToolbarUi(): void {
		const effectiveMode = this.projected?.effectiveTimeMode ?? this.filterState.timeMode;
		for (const [mode, btn] of this.segButtons.entries()) {
			const isActive = effectiveMode === mode;
			btn.toggleClass('is-active', isActive);
			btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
		}

		const activeMs = this.projected?.activeMilestone;
		const isMsActive = effectiveMode === 'milestone' && Boolean(activeMs);
		this.milestoneBtnEl.toggleClass('is-active', isMsActive);
		this.milestoneBtnLabelEl.setText(activeMs ? activeMs.label : t('relation-graph.mode-milestone'));

		this.contextPillEl.setText(this.buildContextLabel());

		// Active filter count badge
		let count = 0;
		if (this.filterState.selectedCategories !== null) count += 1;
		if (this.filterState.selectedTypes !== null) count += 1;
		if (this.filterState.hideUnappeared) count += 1;
		if (this.filterState.hideExited) count += 1;
		if (this.filterState.hideIsolated) count += 1;
		if (this.filterState.showMentions) count += 1;

		if (count > 0) {
			this.filterBadgeEl.setText(String(count));
			this.filterBadgeEl.show();
		} else {
			this.filterBadgeEl.hide();
		}
	}

	private buildContextLabel(): string {
		if (!this.projected || !this.dataset) return '';
		const mode = this.projected.effectiveTimeMode;
		if (mode === 'initial') {
			return this.dataset.hasChapters
				? t('relation-graph.context-initial-with-ch')
				: t('relation-graph.context-initial-global');
		}
		if (mode === 'current') {
			if (this.projected.currentFallbackToLatest) {
				return t('relation-graph.context-current-fallback');
			}
			return t('relation-graph.context-current', {
				chapter: this.dataset.currentChapterLabel ?? ''
			});
		}
		if (mode === 'milestone' && this.projected.activeMilestone) {
			return this.projected.activeMilestone.label;
		}
		if (this.dataset.latestChapterLabel) {
			return t('relation-graph.context-latest', {
				chapter: this.dataset.latestChapterLabel
			});
		}
		return t('relation-graph.mode-latest');
	}

	private syncStatusStrip(): void {
		this.statusStripEl.empty();
		if (!this.projected) {
			this.statusStripEl.hide();
			return;
		}

		const { changedEdgeCount, removedEdgeCount, exitedNowCount } = this.projected;
		const filterChips: string[] = [];
		if (this.filterState.hideUnappeared) filterChips.push(t('relation-graph.chip-hide-unappeared'));
		if (this.filterState.hideExited) filterChips.push(t('relation-graph.chip-hide-exited'));
		if (this.filterState.hideIsolated) filterChips.push(t('relation-graph.chip-hide-isolated'));
		if (this.filterState.showMentions) filterChips.push(t('relation-graph.chip-show-mentions'));
		if (this.filterState.selectedCategories !== null) filterChips.push(t('relation-graph.chip-category-filtered'));
		if (this.filterState.selectedTypes !== null) filterChips.push(t('relation-graph.chip-type-filtered'));

		if (changedEdgeCount === 0 && removedEdgeCount === 0 && exitedNowCount === 0 && filterChips.length === 0) {
			this.statusStripEl.hide();
			return;
		}

		const left = this.statusStripEl.createDiv({ cls: 'wn-graph-status-left' });
		if (changedEdgeCount > 0) {
			left.createSpan({
				cls: 'wn-graph-diff-badge is-changed',
				text: t('relation-graph.summary-evolved', { count: changedEdgeCount })
			});
		}
		if (removedEdgeCount > 0) {
			left.createSpan({
				cls: 'wn-graph-diff-badge is-removed',
				text: t('relation-graph.summary-removed', { count: removedEdgeCount })
			});
		}
		if (exitedNowCount > 0) {
			left.createSpan({
				cls: 'wn-graph-diff-badge is-exited',
				text: t('relation-graph.summary-exited', { count: exitedNowCount })
			});
		}

		if (filterChips.length > 0) {
			const right = this.statusStripEl.createDiv({ cls: 'wn-graph-status-right' });
			for (const text of filterChips) {
				right.createSpan({ cls: 'wn-graph-filter-chip', text });
			}
		}

		this.statusStripEl.show();
	}

	private buildLegendContent(): void {
		this.syncLegendContent([], []);
	}

	private applyCategoryShapesToDataset(dataset: GraphDataset): boolean {
		const resolved = assignCategoryShapes(dataset.categories, this.categoryShapes);
		dataset.categories = resolved.categories;
		for (const node of dataset.nodes) {
			const assigned = resolved.shapeMap[node.categoryKey];
			if (assigned) {
				node.shape = assigned;
			}
		}
		this.categoryShapes = resolved.shapeMap;
		return resolved.changed;
	}

	private cycleCategoryShape(categoryKey: string): GraphCategoryShape | undefined {
		const current = this.categoryShapes[categoryKey]
			?? this.dataset?.categories.find(c => c.key === categoryKey)?.shape
			?? 'circle';
		const next = getNextCategoryShape(current);
		this.categoryShapes[categoryKey] = next;

		if (this.dataset) {
			const cat = this.dataset.categories.find(c => c.key === categoryKey);
			if (cat) cat.shape = next;
			for (const rec of this.dataset.nodes) {
				if (rec.categoryKey === categoryKey) {
					rec.shape = next;
				}
			}
			this.syncLegendContent(this.dataset.categories, this.dataset.types);
		}
		for (const node of this.graphData.nodes) {
			if (node.categoryKey === categoryKey) {
				node.shape = next;
			}
		}
		this.requestRender();
		this.schedulePersistState();
		return next;
	}

	private syncLegendContent(categories: readonly GraphCategoryOption[], types: readonly string[]): void {
		this.legendEl.empty();
		if (categories.length > 0) {
			const catRow = this.legendEl.createDiv({ cls: 'wn-graph-legend-row' });
			for (const cat of categories.slice(0, 8)) {
				const item = catRow.createSpan({ cls: 'wn-graph-legend-item' });
				renderGraphCategoryShapeIcon(item, cat.shape);
				item.createSpan({ text: cat.label });
			}
			if (categories.length > 8) {
				catRow.createSpan({ cls: 'wn-graph-legend-more', text: `+${categories.length - 8}` });
			}
		}
		if (types.length > 0) {
			const colors = this.ensureThemeColors();
			const typeRow = this.legendEl.createDiv({ cls: 'wn-graph-legend-row is-types' });
			for (const tp of types.slice(0, 10)) {
				const item = typeRow.createSpan({ cls: 'wn-graph-legend-item' });
				const dot = item.createSpan({ cls: 'wn-graph-type-dot' });
				dot.setCssProps({ '--wn-graph-dot-color': GraphRenderer.getNodeTypeColor(tp, colors) });
				item.createSpan({ text: tp });
			}
		}
		const statusRow = this.legendEl.createDiv({ cls: 'wn-graph-legend-row is-status' });
		const evolved = statusRow.createSpan({ cls: 'wn-graph-legend-item' });
		evolved.createSpan({ cls: 'wn-graph-legend-line is-changed' });
		evolved.createSpan({ text: t('relation-graph.legend-evolved') });

		const removed = statusRow.createSpan({ cls: 'wn-graph-legend-item' });
		removed.createSpan({ cls: 'wn-graph-legend-line is-removed' });
		removed.createSpan({ text: t('relation-graph.legend-removed') });

		const exited = statusRow.createSpan({ cls: 'wn-graph-legend-item' });
		exited.createSpan({ cls: 'wn-graph-legend-ring is-exited' });
		exited.createSpan({ text: t('relation-graph.node-exited-suffix') });
	}

	private syncLegendVisibility(): void {
		if (this.showLegend) {
			this.legendEl.show();
			this.footerEl.show();
		} else {
			this.legendEl.hide();
			this.footerEl.hide();
		}
		this.legendToggleBtnEl.toggleClass('is-active', this.showLegend);
		this.legendToggleBtnEl.setAttribute('aria-pressed', this.showLegend ? 'true' : 'false');
	}

	private syncFooter(): void {
		if (!this.projected) {
			this.footerEl.setText('');
			return;
		}
		const statsText = t('relation-graph.footer-stats', {
			visible: this.projected.visibleNodeCount,
			total: this.projected.totalNodeCount,
			edges: this.projected.graphData.edges.length
		});
		const hintText = t('relation-graph.footer-hint');
		this.footerEl.setText(`${statsText} · ${hintText}`);
	}

	private openEdgeEvolution(edge: GraphEdge, screenX: number, screenY: number): void {
		this.renderState.selectedEdgeKey = buildEdgeIdentityKey(edge);
		this.edgePopover.open({
			parentEl: this.graphWrapperEl,
			edge,
			clientX: screenX,
			clientY: screenY,
			onClose: () => {
				this.renderState.selectedEdgeKey = null;
				this.requestRender();
			},
			onEditRelation: (sourceNodeId) => {
				this.openEditModalForNode(sourceNodeId);
			}
		});
		this.requestRender();
	}

	private closeEdgePopover(): void {
		if (this.edgePopover.isVisible() || this.renderState.selectedEdgeKey) {
			this.edgePopover.close();
			this.renderState.selectedEdgeKey = null;
			this.requestRender();
		}
	}

	private openEditModalForNode(nodeId: string): void {
		const bookPath = this.dataset?.bookPath || this.options.bookPath;
		const graphNode = this.graphData.nodes.find(n => n.id === nodeId);
		const rawRec = this.dataset?.nodes.find(n => n.id === nodeId);
		const loreEntry = graphNode
			? resolveGraphNodeLoreEntry(graphNode, this.app, this.plugin.characterManager, bookPath)
			: (rawRec?.file ? { file: rawRec.file, heading: rawRec.heading } : null);
		const fallbackEntry = this.plugin.characterManager.getCharacterFile(bookPath, nodeId);
		const finalEntry = loreEntry ?? fallbackEntry;
		if (!finalEntry) {
			showWarningNotice(t('relation.character-not-found', { id: nodeId }));
			return;
		}
		const basePlugin = this.plugin;
		const modalPlugin: LoreEditPlugin = {
			app: this.app,
			settings: basePlugin.settings,
			cacheManager: basePlugin.cacheManager,
			timelineManager: basePlugin.timelineManager,
			characterManager: basePlugin.characterManager,
			...(basePlugin.homepageManager !== undefined ? { homepageManager: basePlugin.homepageManager } : {}),
			...(typeof basePlugin.getVaultMarkdownFiles === 'function'
				? { getVaultMarkdownFiles: () => basePlugin.getVaultMarkdownFiles!() }
				: {}),
			...(typeof basePlugin.getTrackedMarkdownFiles === 'function'
				? { getTrackedMarkdownFiles: (includeLore?: boolean) => basePlugin.getTrackedMarkdownFiles!(includeLore) }
				: {}),
			...(typeof basePlugin.isFileInStrictChapterException === 'function'
				? { isFileInStrictChapterException: (file: TFile) => basePlugin.isFileInStrictChapterException!(file) }
				: {}),
			...(typeof basePlugin.isPluginGeneratedFile === 'function'
				? { isPluginGeneratedFile: (basename: string) => basePlugin.isPluginGeneratedFile!(basename) }
				: {})
		};
		new LoreEditModal(this.app, modalPlugin, finalEntry, bookPath, { initialTab: 'relations' }).open();
	}

	private openNodeDocument(node: GraphNode): void {
		const bookPath = this.dataset?.bookPath || this.options.bookPath;
		const entry = this.plugin.characterManager.getCharacterFile(bookPath, node.id);
		const targetFile = entry?.file ?? node.file ?? (node.sourcePath ? this.app.vault.getAbstractFileByPath(node.sourcePath) : null);
		if (targetFile instanceof TFile) {
			if (this.fullscreenModal) {
				this.exitFullscreen();
			}
			const cache = this.app.metadataCache.getFileCache(targetFile);
			let fallbackLine: number | undefined;
			const headingToFind = entry?.heading ?? node.heading ?? node.id;
			if (cache?.headings) {
				const headingInfo = cache.headings.find(h => cleanLoreHeading(h.heading) === cleanLoreHeading(headingToFind));
				if (headingInfo) fallbackLine = headingInfo.position.start.line;
			}
			void smartLocateAndHighlight(this.app, targetFile, [`## ${headingToFind}`, `# ${headingToFind}`, headingToFind, node.id], {
				...(this.options.sourceLeaf ? { sourceLeaf: this.options.sourceLeaf } : {}),
				splitIfNew: true,
				fallbackLine
			});
		} else {
			showWarningNotice(t('relation.character-not-found', { id: node.id }));
		}
	}

	private showEmptyState(message: string, keepToolbarVisible = false): void {
		this.resetHoverState();
		this.closeEdgePopover();
		if (this.animationFrameId) {
			this.win.cancelAnimationFrame(this.animationFrameId);
			this.animationFrameId = 0;
		}
		this.engine?.destroy();
		this.engine = null;
		this.graphData = { nodes: [], edges: [] };
		this.renderState.graphData = this.graphData;
		this.renderState.selectedNode = null;
		this.renderState.localFocusNode = null;
		this.renderState.edgeOffsetMap.clear();
		this.renderState.edgeDrawModeMap.clear();
		this.renderState.combinedLabelMap.clear();
		this.controller?.updateLayout(this.graphData);

		this.canvasEl.hidden = true;
		if (!keepToolbarVisible) {
			if (this.isFullscreenActive()) {
				this.exitFullscreen();
			}
			this.toolbarEl.hide();
			this.statusStripEl.hide();
			this.legendEl.hide();
			this.footerEl.hide();
		} else {
			this.toolbarEl.show();
			this.syncLegendVisibility();
		}

		if (!this.emptyEl) {
			this.emptyEl = this.graphWrapperEl.createDiv({ cls: 'wn-lore-graph-empty' });
		}
		this.emptyEl.setText(message);
		this.options.onEmptyStateChange?.(true);
	}

	private clearEmptyState(): void {
		this.canvasEl.hidden = false;
		this.toolbarEl.show();
		this.syncLegendVisibility();
		if (this.emptyEl) {
			this.emptyEl.remove();
			this.emptyEl = null;
		}
		this.options.onEmptyStateChange?.(false);
	}

	private isMobileViewport(): boolean {
		const body = this.doc?.body;
		if (body?.classList) {
			return body.classList.contains('is-phone')
				|| body.classList.contains('is-tablet')
				|| body.classList.contains('is-mobile');
		}
		return isMobile();
	}

	private isFullscreenActive(): boolean {
		return this.fullscreenModal !== null || this.paneFullscreenHostEl !== null;
	}

	private findPaneFullscreenHost(): HTMLElement | null {
		if (typeof this.rootEl.closest === 'function') {
			const matched = this.rootEl.closest<HTMLElement>('.wn-workbench-container')
				?? this.rootEl.closest<HTMLElement>('.view-content');
			if (matched) return matched;
		}
		let curr: HTMLElement | null = this.rootEl.parentElement;
		while (curr) {
			if (curr.classList?.contains('wn-workbench-container') || curr.classList?.contains('view-content')) {
				return curr;
			}
			curr = curr.parentElement;
		}
		return this.rootEl.parentElement;
	}

	private detachPaneFullscreenKeydown(): void {
		if (!this.boundPaneFullscreenKeydown) return;
		this.doc?.removeEventListener?.('keydown', this.boundPaneFullscreenKeydown);
		this.boundPaneFullscreenKeydown = null;
	}

	private syncFullscreenButtonUi(): void {
		if (!this.fullscreenBtnEl) return;
		const isFullscreen = this.isFullscreenActive();
		const label = t(isFullscreen ? 'relation-graph.exit-fullscreen' : 'relation-graph.enter-fullscreen');
		this.fullscreenBtnEl.setAttribute('aria-label', label);
		this.fullscreenBtnEl.setAttribute('aria-pressed', String(isFullscreen));
		this.fullscreenBtnEl.toggleClass('is-active', isFullscreen);
		setIcon(this.fullscreenBtnEl, isFullscreen ? 'minimize' : 'maximize');
		setTooltip(this.fullscreenBtnEl, label);
	}

	private scheduleFullscreenResize(): void {
		if (this.fullscreenResizeRafId) {
			this.win.cancelAnimationFrame(this.fullscreenResizeRafId);
			this.fullscreenResizeRafId = 0;
		}
		this.fullscreenResizeRafId = this.win.requestAnimationFrame(() => {
			this.fullscreenResizeRafId = 0;
			if (this.isDisposed) return;
			this.handleResize();
		});
	}

	private toggleFullscreen(): void {
		if (this.isFullscreenActive()) {
			this.exitFullscreen();
		} else {
			this.enterFullscreen();
		}
	}

	private enterFullscreen(): void {
		if (this.isDisposed || this.isFullscreenActive()) return;
		this.closeToolbarPopover();
		this.closeEdgePopover();
		this.resetHoverState();

		if (!this.isMobileViewport()) {
			const paneHost = this.findPaneFullscreenHost();
			if (paneHost) {
				this.paneFullscreenHostEl = paneHost;
				paneHost.addClass('is-graph-pane-fullscreen');
				this.rootEl.addClass('is-fullscreen');
				const onKeyDown = (ev: KeyboardEvent) => {
					if (ev.key !== 'Escape' || !this.paneFullscreenHostEl) return;
					if (this.doc?.body?.querySelector?.('.modal-container')) return;
					if (this.activeToolbarPopover || this.edgePopover.isVisible()) return;
					const activeEl = this.doc?.activeElement as HTMLElement | null | undefined;
					if (activeEl && !this.rootEl.contains(activeEl)) {
						const tag = activeEl.tagName?.toUpperCase();
						if (tag === 'INPUT' || tag === 'TEXTAREA' || activeEl.isContentEditable) {
							return;
						}
					}
					ev.preventDefault();
					this.exitFullscreen();
				};
				this.boundPaneFullscreenKeydown = onKeyDown;
				this.doc?.addEventListener?.('keydown', onKeyDown);
				this.syncFullscreenButtonUi();
				this.handleResize();
				this.scheduleFullscreenResize();
				return;
			}
		}

		const modal = new GraphFullscreenModal(this.app, this.rootEl, {
			onBeforeClose: () => {
				this.closeToolbarPopover();
				this.closeEdgePopover();
				this.resetHoverState();
			},
			onEscape: () => {
				if (this.activeToolbarPopover) {
					this.closeToolbarPopover();
					return true;
				}
				if (this.edgePopover.isVisible()) {
					this.closeEdgePopover();
					return true;
				}
				return false;
			},
			onLayoutChanged: () => {
				if (!this.isDisposed) {
					this.handleResize();
				}
			},
			onModalClosed: () => {
				this.fullscreenModal = null;
				this.syncFullscreenButtonUi();
				if (!this.isDisposed) {
					this.handleResize();
					this.scheduleFullscreenResize();
				}
			}
		});

		this.fullscreenModal = modal;
		this.syncFullscreenButtonUi();
		modal.open();
		this.scheduleFullscreenResize();
	}

	private exitFullscreen(): void {
		if (this.fullscreenModal) {
			const modal = this.fullscreenModal;
			modal.close();
			return;
		}
		if (!this.paneFullscreenHostEl) return;
		this.closeToolbarPopover();
		this.closeEdgePopover();
		this.resetHoverState();
		this.detachPaneFullscreenKeydown();
		this.paneFullscreenHostEl.removeClass('is-graph-pane-fullscreen');
		this.paneFullscreenHostEl = null;
		this.rootEl.removeClass('is-fullscreen');
		this.syncFullscreenButtonUi();
		if (!this.isDisposed) {
			this.handleResize();
			this.scheduleFullscreenResize();
		}
	}

	private resetViewport(): void {
		this.closeEdgePopover();
		const width = this.lastWidth || 600;
		const height = this.lastHeight || 400;
		const viewport = GraphRenderer.calculateProtagonistViewport(width, height, this.graphData.nodes);
		this.renderState.scale = viewport.scale;
		this.renderState.panX = viewport.panX;
		this.renderState.panY = viewport.panY;
		this.requestRender();
	}

	private resetHoverState(): void {
		this.hoverAdapter?.cancel();
		this.renderState.hoveredNode = null;
	}

	private isHidden(measureLayout: boolean = true): boolean {
		if (this.isDisposed || !this.canvasEl.isConnected) return true;
		if (this.doc && (this.doc.hidden || this.doc.visibilityState === 'hidden')) return true;
		if (!measureLayout && this.hasMeasuredVisibleSize) return false;
		const rect = typeof this.graphWrapperEl.getBoundingClientRect === 'function'
			? this.graphWrapperEl.getBoundingClientRect()
			: { width: 0, height: 0 };
		const visible = rect.width > 0 && rect.height > 0;
		this.hasMeasuredVisibleSize = visible;
		return !visible;
	}

	private ensureThemeColors(): ThemeColors {
		const isDark = this.doc?.body ? this.doc.body.classList.contains('theme-dark') : true;
		const isConnected = Boolean(this.canvasEl.isConnected);
		if (!this.currentColors || this.cachedThemeMode !== isDark || (!this.cachedColorsConnected && isConnected)) {
			this.cachedThemeMode = isDark;
			this.cachedColorsConnected = isConnected;
			this.currentColors = GraphRenderer.getThemeColors(this.canvasEl.parentElement || this.doc?.body || null);
		}
		return this.currentColors;
	}

	private startAnimationLoop(isFirstLoad: boolean): void {
		if (this.animationFrameId) {
			this.win.cancelAnimationFrame(this.animationFrameId);
			this.animationFrameId = 0;
		}
		if (this.isHidden(true) || !this.engine || !this.ctx) return;

		const token = ++this.currentAnimationToken;
		if (isFirstLoad) {
			this.renderState.panX = 0;
			this.renderState.panY = 0;
			const nodeCount = this.graphData.nodes.length;
			this.renderState.scale = nodeCount <= 6 ? 2.2 : (nodeCount <= 12 ? 1.6 : (nodeCount <= 25 ? 1.2 : 1.0));
			this.hasAppliedInitialScale = true;
		}

		let lastPulseRenderTime = 0;
		const loop = () => {
			if (this.isDisposed || this.currentAnimationToken !== token) return;
			if (this.isHidden(false) || !this.engine || !this.ctx) {
				this.animationFrameId = 0;
				return;
			}

			let physicsRunning = false;
			for (let i = 0; i < 3; i++) {
				if (this.engine.tick()) physicsRunning = true;
			}

			const hasHoverPulse = Boolean(this.renderState.hoveredNode);
			const now = performance.now();
			const shouldRenderHoverPulse = hasHoverPulse && (now - lastPulseRenderTime >= HOVER_PULSE_FRAME_INTERVAL_MS);
			if (physicsRunning || this.needsRender || shouldRenderHoverPulse) {
				const colors = this.ensureThemeColors();
				const dpr = this.win.devicePixelRatio || GraphRenderer.DPR;
				const w = this.canvasEl.width / dpr;
				const h = this.canvasEl.height / dpr;
				this.renderState.animTime = now;
				GraphRenderer.render(this.ctx, w, h, this.graphData, this.renderState, colors, dpr);
				this.needsRender = false;
				if (hasHoverPulse) lastPulseRenderTime = now;
			}

			if (physicsRunning || hasHoverPulse) {
				this.animationFrameId = this.win.requestAnimationFrame(loop);
			} else {
				this.animationFrameId = 0;
			}
		};

		this.animationFrameId = this.win.requestAnimationFrame(loop);
	}

	private persistStateNow(): void {
		if (!this.plugin.settings) return;
		const persist: LoreGraphBookPersistState = {
			timeMode: this.filterState.timeMode === 'milestone' ? 'latest' : this.filterState.timeMode,
			...(this.filterState.selectedCategories !== null
				? { selectedCategories: [...this.filterState.selectedCategories] }
				: {}),
			hideUnappeared: this.filterState.hideUnappeared,
			hideExited: this.filterState.hideExited,
			hideIsolated: this.filterState.hideIsolated,
			showMentions: this.filterState.showMentions,
			showLegend: this.showLegend,
			...(Object.keys(this.categoryShapes).length > 0
				? { categoryShapes: { ...this.categoryShapes } }
				: {})
		};
		this.plugin.settings.loreGraphState = {
			...(this.plugin.settings.loreGraphState ?? {}),
			[this.bookKey]: persist
		};
		void this.plugin.saveSettings?.();
	}

	private schedulePersistState(): void {
		if (!this.plugin.settings || typeof this.plugin.saveSettings !== 'function') return;
		if (this.saveSettingsTimer !== null) {
			this.win.clearTimeout(this.saveSettingsTimer);
		}
		this.saveSettingsTimer = this.win.setTimeout(() => {
			this.saveSettingsTimer = null;
			if (this.isDisposed) return;
			this.persistStateNow();
		}, 300);
	}

	public destroy(): void {
		if (this.isDisposed) return;
		if (this.saveSettingsTimer !== null) {
			this.win.clearTimeout(this.saveSettingsTimer);
			this.saveSettingsTimer = null;
			this.persistStateNow();
		}
		this.isDisposed = true;
		if (this.fullscreenResizeRafId) {
			this.win.cancelAnimationFrame(this.fullscreenResizeRafId);
			this.fullscreenResizeRafId = 0;
		}
		if (this.fullscreenModal) {
			const modal = this.fullscreenModal;
			this.fullscreenModal = null;
			modal.forceCloseWithoutRestore();
		}
		if (this.paneFullscreenHostEl) {
			this.detachPaneFullscreenKeydown();
			this.paneFullscreenHostEl.removeClass('is-graph-pane-fullscreen');
			this.paneFullscreenHostEl = null;
			this.rootEl.removeClass('is-fullscreen');
		}
		this.closeToolbarPopover();
		this.edgePopover.close();
		this.hoverAdapter?.dispose();
		this.hoverAdapter = null;
		this.renderState.hoveredNode = null;
		GraphRenderer.releaseColorProbe?.(this.graphWrapperEl);
		if (this.canvasEl.parentElement && this.canvasEl.parentElement !== this.graphWrapperEl) {
			GraphRenderer.releaseColorProbe?.(this.canvasEl.parentElement);
		}
		if (this.animationFrameId) {
			this.win.cancelAnimationFrame(this.animationFrameId);
			this.animationFrameId = 0;
		}
		if (this.boundVisibilityChange) {
			this.doc?.removeEventListener?.('visibilitychange', this.boundVisibilityChange);
			this.boundVisibilityChange = null;
		}
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.engine?.destroy();
		this.engine = null;
		this.controller?.unbindEvents();
		this.controller = null;
	}
}
