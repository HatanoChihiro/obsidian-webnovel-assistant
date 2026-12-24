import { Component, setIcon, setTooltip } from 'obsidian';
import { t } from '../../i18n';
import type { AccurateCountSettings } from '../../types/settings';
import type { LoreEntry } from '../../services/CharacterManager';
import { isMobile, clampHoverCardDelay, resolveHoverCardDelay } from '../../utils/platform';
import { LoreCardRenderer, type LoreCardRendererPlugin } from './LoreCardRenderer';

export interface LoreCardPreviewPlugin extends Omit<LoreCardRendererPlugin, 'app'> {
	app: LoreCardRendererPlugin['app'];
	settings: LoreCardRendererPlugin['settings'] &
		Pick<AccurateCountSettings, 'loreCardPreviewEnabled' | 'loreCardHoverPreview' | 'loreCardPreviewPersistent' | 'loreCardPreviewMaxCount'> &
		Partial<Pick<AccurateCountSettings, 'hoverCardDelays'>>;
}

export interface LoreCardPreviewOptions {
	/** 悬停后延迟弹出的毫秒数（默认 400ms，避免划过误触） */
	showDelayMs?: number;
	/** 鼠标离开卡片与面板后的宽限毫秒数（默认 200ms，允许鼠标在两者间移动） */
	closeGraceMs?: number;
	/** 面板关闭后的回调（不用于重新触发） */
	onClose?: () => void;
}

/** 面板宽度上限（像素），同时受视口宽度约束 */
const PREVIEW_MAX_WIDTH = 680;
/** 面板高度上限（像素），同时受视口高度约束 */
const PREVIEW_MAX_HEIGHT = 720;
/** 面板与视口边缘、锚点之间的安全间距（像素） */
const VIEWPORT_PADDING = 16;
/** 锚点与面板之间的间距（像素） */
const ANCHOR_GAP = 10;
/** 面板占视口高度的比例上限 */
const VIEWPORT_HEIGHT_RATIO = 0.78;
/** 设定卡片外层容器类名（与 LoreBoardRenderer / LoreHoverPopover 保持一致） */
const LORE_CARD_WRAPPER_CLASS = 'wn-lore-card-wrapper';
/** 常驻面板数量上限的可接受范围 */
const MAX_OPEN_PREVIEWS_MIN = 1;
const MAX_OPEN_PREVIEWS_MAX = 10;
const MAX_OPEN_PREVIEWS_DEFAULT = 3;
/** 拖拽时面板与视口边缘保留的最小间距（像素） */
const DRAG_VIEWPORT_PADDING = 8;
/** 拖拽判定阈值：指针位移小于该值视为点击而非拖拽（像素） */
const DRAG_THRESHOLD = 3;
/** 置顶面板的起始层级：高于普通面板（样式中的 z-index: 1100），后置顶者压住先置顶者 */
const PINNED_Z_INDEX_BASE = 1200;
/** 拖拽期间挂在 body 上的类名（全局抓取光标、禁止选中文本） */
const DRAG_BODY_CLASS = 'wn-lore-preview-dragging';
/** 标题栏内不允许作为拖拽起点的交互元素 */
const DRAG_IGNORE_SELECTOR = '.clickable-icon, button, a, input, select, textarea';
/** 标题栏双击判定窗口：两次完成点击间隔小于该值且位移在阈值内，视为双击复位（毫秒） */
const HEADER_DOUBLE_TAP_MS = 400;

/**
 * 设定卡片悬停大预览面板。
 *
 * 卡片视图的紧凑卡片受 aspect-ratio 与宽度限制，长词条（尤其含 Markdown 表格、
 * 代码块）会被裁切。本组件在悬停或点击展开按钮时弹出大尺寸只读面板，
 * 复用 LoreCardRenderer 的渲染管线完整呈现词条内容。
 *
 * 设计要点：
 * - 延迟弹出：鼠标停留在卡片上超过 showDelayMs 才弹出，划过不触发。
 * - 鼠标可从卡片移入面板而不关闭（宽限计时器），移出后延迟关闭。
 * - 卡片被移除、面板滚动、窗口尺寸变化、Esc、点击面板外均立即关闭。
 * - 标题栏是拖拽把手：按住可移动面板，双击复位到卡片旁；拖拽只影响当前面板，不写回设置。
 * - 标题栏的置顶按钮把面板「钉」在屏幕上：置顶面板不因移开鼠标、外部滚动、窗口尺寸变化、
 *   点击外部而关闭，层级高于其它面板，也不参与「常驻数量上限」的自动淘汰。
 * - 移动端无 hover，仅由卡片头部的展开按钮触发。
 * - 该功能默认关闭（settings.loreCardHoverPreview），由用户在设置中主动开启。
 */
export class LoreCardPreview extends Component {
	private static readonly activePreviews = new WeakMap<HTMLElement, LoreCardPreview>();
	/** 当前已弹出的面板实例，按打开先后排序，用于常驻数量上限的淘汰 */
	private static readonly openPreviews: LoreCardPreview[] = [];
	private static readonly allInstances = new Set<LoreCardPreview>();
	/** 每个挂载容器共享单个 MutationObserver，避免每张卡片各自创建 observer 或监听无关编辑器所在的 document.body */
	private static readonly rootObservers = new WeakMap<
		Node,
		{ observer: MutationObserver; instances: Set<LoreCardPreview> }
	>();

	private readonly targetEl: HTMLElement;
	private readonly entry: LoreEntry;
	private readonly plugin: LoreCardPreviewPlugin;
	private readonly options: LoreCardPreviewOptions;
	private readonly ownerDocument: Document;
	private readonly ownerWindow: Window;
	private readonly overrideShowDelayMs?: number;
	private readonly closeGraceMs: number;

	private panelEl: HTMLElement | null = null;
	/** 面板内部卡片渲染所用的组件，随面板一同卸载以释放 Markdown 渲染注册的事件 */
	private cardComponent: Component | null = null;
	private showTimeout: number | null = null;
	private closeTimeout: number | null = null;
	private observedRoot: Node | null = null;
	private isDisposed = false;
	private isOpening = false;
	/** 面板渲染期间收到关闭请求（滚动/Esc），渲染完成后不再挂载 */
	private closeRequested = false;
	/** 重定位的 requestAnimationFrame 句柄（滚动/resize 合并到单帧） */
	private repositionFrame: number | null = null;
	/** 标记卡片是否曾挂载到 live DOM，避免卡片在离屏 buffer 构建阶段误判为销毁 */
	private hasBeenConnected = false;
	/** 标题栏元素（拖拽把手），随面板创建/销毁 */
	private headerEl: HTMLElement | null = null;
	/** 置顶按钮元素，随面板创建/销毁 */
	private pinBtnEl: HTMLElement | null = null;
	/** 是否已置顶：置顶面板只在手动关闭时消失，并压在其它预览之上 */
	private isPinned = false;
	/** 是否已被拖离锚点：为 true 时不再跟随卡片自动定位 */
	private isDetachedByDrag = false;
	/** 标题栏上一次完成点击（未发生拖拽）的时间/坐标，用于双击降级复位判定 */
	private lastHeaderClickAt = 0;
	private lastHeaderClickX = 0;
	private lastHeaderClickY = 0;
	/** 进行中的拖拽会话 */
	private dragState: {
		pointerId: number;
		startX: number;
		startY: number;
		originLeft: number;
		originTop: number;
		moved: boolean;
	} | null = null;
	/** 置顶面板的层级分配计数，保证后置顶者压住先置顶者 */
	private static pinnedZIndex = PINNED_Z_INDEX_BASE;

	/**
	 * 关闭当前所有已弹出或异步打开中的预览面板并清空静态登记（总开关关闭或视图重载时使用）
	 */
	static closeAll(): void {
		for (const preview of Array.from(LoreCardPreview.allInstances)) {
			preview.close();
		}
		LoreCardPreview.openPreviews.length = 0;
	}

	/**
	 * 为卡片挂载悬停预览（同一元素复用同一实例，避免重复注册监听）。
	 * 返回已挂载或新建的预览实例。
	 */
	static attach(
		targetEl: HTMLElement,
		entry: LoreEntry,
		plugin: LoreCardPreviewPlugin,
		options: LoreCardPreviewOptions = {}
	): LoreCardPreview {
		const existing = LoreCardPreview.activePreviews.get(targetEl);
		if (existing && !existing.isDisposed) return existing;

		const preview = new LoreCardPreview(targetEl, entry, plugin, options);
		LoreCardPreview.activePreviews.set(targetEl, preview);
		return preview;
	}

	constructor(
		targetEl: HTMLElement,
		entry: LoreEntry,
		plugin: LoreCardPreviewPlugin,
		options: LoreCardPreviewOptions = {}
	) {
		super();
		this.targetEl = targetEl;
		this.entry = entry;
		this.plugin = plugin;
		this.options = options;
		this.ownerDocument = targetEl.ownerDocument ?? activeDocument;
		this.ownerWindow = this.ownerDocument.defaultView ?? window;
		this.overrideShowDelayMs = options.showDelayMs;
		this.closeGraceMs = options.closeGraceMs ?? 200;
		this.hasBeenConnected = this.targetEl.isConnected;

		this.load();
		LoreCardPreview.allInstances.add(this);

		this.targetEl.addEventListener('mouseenter', this.onTargetEnter);
		this.targetEl.addEventListener('mouseleave', this.onTargetLeave);
		this.targetEl.addEventListener('focus', this.onTargetEnter);
		this.targetEl.addEventListener('blur', this.onTargetLeave);
	}

	/** 卡片头部的展开按钮入口：立即弹出（受总开关控制，移动端无 hover 时唯一入口） */
	open(): void {
		if (this.isDisposed || !this.plugin.settings.loreCardPreviewEnabled) return;
		if (!this.targetEl.isConnected) return;
		this.hasBeenConnected = true;
		this.observeTargetAncestors();
		this.clearShowTimeout();
		void this.show();
	}

	/** 关闭面板并释放内部组件，但保留悬停监听（卡片仍可再次触发预览） */
	close(): void {
		this.closeRequested = true;
		this.clearTimers();
		this.removePanel();
		this.disconnectDomObserver();
	}

	override onunload(): void {
		if (this.isDisposed) return;
		this.isDisposed = true;
		this.closeRequested = true;
		LoreCardPreview.allInstances.delete(this);
		if (LoreCardPreview.activePreviews.get(this.targetEl) === this) {
			LoreCardPreview.activePreviews.delete(this.targetEl);
		}
		this.clearTimers();
		this.cancelRepositionFrame();
		this.removePanel();
		this.disconnectDomObserver();
		this.targetEl.removeEventListener('mouseenter', this.onTargetEnter);
		this.targetEl.removeEventListener('mouseleave', this.onTargetLeave);
		this.targetEl.removeEventListener('focus', this.onTargetEnter);
		this.targetEl.removeEventListener('blur', this.onTargetLeave);
		super.onunload();
	}

	/**
	 * 将当前卡片注册到所属 Document 的共享 MutationObserver：卡片被看板重绘或移出文档时
	 * 统一结束预览生命周期，释放全部监听并卸载组件，避免每张卡片各自创建 observer。
	 * 使用 ownerWindow 的 MutationObserver 构造器以避免跨窗口多实例全局问题。
	 */
	private observeTargetAncestors(): void {
		const doc = this.targetEl.ownerDocument ?? this.ownerDocument;
		if (!doc) return;
		const scopedRoot: Node | null = typeof this.targetEl.closest === 'function'
			? this.targetEl.closest('.wn-workbench-body-scroll, .wn-lore-grid, .view-content, .workspace-leaf-content')
			: null;
		const observeRoot: Node | null = scopedRoot ?? doc.body ?? doc.documentElement ?? doc;
		if (!observeRoot) return;
		if (this.observedRoot === observeRoot) return;
		if (this.observedRoot) {
			this.disconnectDomObserver();
		}

		let shared = LoreCardPreview.rootObservers.get(observeRoot);
		if (!shared) {
			const win = (doc.defaultView ?? this.ownerWindow) as (Window & { MutationObserver?: typeof MutationObserver }) | null;
			const MutationObserverCtor = win?.MutationObserver ?? (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
			if (!MutationObserverCtor) return;

			const instances = new Set<LoreCardPreview>();
			const observer = new MutationObserverCtor((records: MutationRecord[]) => {
				if (!records.some(record => record.removedNodes.length > 0)) return;
				for (const instance of Array.from(instances)) {
					if (instance.hasBeenConnected && !instance.targetEl.isConnected) {
						instance.unload();
					}
				}
			});
			observer.observe(observeRoot, { childList: true, subtree: true });
			shared = { observer, instances };
			LoreCardPreview.rootObservers.set(observeRoot, shared);
		}

		shared.instances.add(this);
		this.observedRoot = observeRoot;
	}

	private disconnectDomObserver(): void {
		const root = this.observedRoot;
		if (!root) return;
		this.observedRoot = null;
		const shared = LoreCardPreview.rootObservers.get(root);
		if (!shared) return;
		shared.instances.delete(this);
		if (shared.instances.size === 0) {
			shared.observer.disconnect();
			LoreCardPreview.rootObservers.delete(root);
		}
	}

	private getShowDelayMs(): number {
		if (typeof this.overrideShowDelayMs === 'number' && Number.isFinite(this.overrideShowDelayMs)) {
			return clampHoverCardDelay(this.overrideShowDelayMs);
		}
		return resolveHoverCardDelay(this.plugin.settings, 'loreCardPreview');
	}

	private onTargetEnter = (): void => {
		this.clearCloseTimeout();
		if (this.panelEl || this.isDisposed) return;
		if (!this.canPreview()) return;
		if (!this.targetEl.isConnected) return;
		this.hasBeenConnected = true;
		this.observeTargetAncestors();
		if (this.showTimeout !== null) return;
		const delayMs = this.getShowDelayMs();
		if (delayMs <= 0) {
			void this.show();
			return;
		}
		this.showTimeout = this.ownerWindow.setTimeout(() => {
			this.showTimeout = null;
			if (this.isDisposed || this.panelEl) return;
			if (!this.targetEl.isConnected) return;
			void this.show();
		}, delayMs);
	};

	private onTargetLeave = (): void => {
		this.clearShowTimeout();
		if (!this.panelEl) {
			this.disconnectDomObserver();
		}
		// 拖拽时指针必然离开卡片，此时不能因此关闭
		if (this.dragState) return;
		// 常驻 / 置顶模式下不因鼠标移开而关闭，仅手动关闭
		if (this.isPersistent() || this.isPinned) return;
		if (!this.panelEl) return;
		this.scheduleClose();
	};

	private onPanelEnter = (): void => {
		this.clearCloseTimeout();
	};

	private onPanelLeave = (): void => {
		// 拖拽时指针离开面板是常态，不能因此关闭
		if (this.dragState) return;
		// 常驻 / 置顶模式下同样不因鼠标移开面板而关闭
		if (this.isPersistent() || this.isPinned) return;
		this.scheduleClose();
	};

	/**
	 * Esc 关闭：仅当焦点位于本面板（或其锚点卡片）内时响应。
	 * 避免在正文编辑器中按 Esc 时误关常驻面板。
	 */
	private onEscapeKey = (event: KeyboardEvent): void => {
		if (event.key !== 'Escape') return;
		if (!this.panelEl) return;
		const active = this.ownerDocument.activeElement as Node | null;
		if (!active || !(this.panelEl.contains(active) || this.targetEl.contains(active))) return;
		event.preventDefault();
		this.close();
	};

	/**
	 * 点击面板外关闭。
	 * 常驻模式下，「任意设定卡片」与「其它已打开的预览面板」都不算点击外部：
	 * - 点卡片 = 切换/打开另一个预览
	 * - 点另一个面板（含其关闭按钮）= 只操作那一个面板
	 * 若在此关闭自己，常驻数量上限将永远只能保留一个面板，且手动关闭会牵连其它窗口。
	 */
	private onGlobalPointerDown = (event: MouseEvent): void => {
		if (!this.panelEl) return;
		const target = event.target as Node | null;
		if (!target) return;
		// 置顶面板只在手动关闭（关闭按钮 / Esc）时消失，点击外部不关闭
		if (this.isPinned) return;
		if (this.panelEl.contains(target) || this.targetEl.contains(target)) return;
		if (this.isPersistent() && (this.isNodeInsideAnyCard(target) || this.isNodeInOtherPreviewPanel(target))) return;
		this.close();
	};

	/**
	 * 判断节点是否位于任意设定卡片容器内（用于常驻模式的“点击外部”判定）。
	 * 注意：必须从节点自身开始向上查找，卡片容器本身就是点击目标，
	 * 若先跳到 parentElement 会漏判。
	 */
	private isNodeInsideAnyCard(node: Node): boolean {
		const element = node.nodeType === 1 ? node as Element : node.parentElement;
		return Boolean(element?.closest?.(`.${LORE_CARD_WRAPPER_CLASS}`));
	}

	/** 判断节点是否位于其它已打开的预览面板内 */
	private isNodeInOtherPreviewPanel(node: Node): boolean {
		for (const other of LoreCardPreview.openPreviews) {
			if (other === this) continue;
			if (other.panelEl?.contains(node)) return true;
		}
		return false;
	}

	private onViewportChange = (): void => {
		// 置顶与常驻面板不因窗口尺寸变化而关闭：拖拽过的保持自身位置（仅更新尺寸上限并约束回视口），未拖拽的跟随卡片
		if ((this.isPinned || this.isPersistent()) && this.panelEl) {
			if (this.isDetachedByDrag) this.clampPanelIntoViewport(this.panelEl);
			else this.scheduleReposition();
			return;
		}
		this.close();
	};

	private onAncestorScroll = (event: Event): void => {
		// 面板自身滚动既不关闭面板也不重新定位
		const target = event.target as Node | null;
		if (target && this.panelEl && this.panelEl.contains(target)) return;
		// 置顶面板常显：手动摆放过的保持原地，未摆放过的仍跟随卡片
		if (this.isPinned) {
			if (!this.isDetachedByDrag) this.scheduleReposition();
			return;
		}
		if (this.isPersistent()) {
			this.scheduleReposition();
			return;
		}
		// 外部容器（网格/侧边栏）滚动导致错位时直接关闭
		this.close();
	};

	/** 将多次滚动/resize 合并到同一帧，避免高频重排 */
	private scheduleReposition(): void {
		if (this.isDisposed || this.repositionFrame !== null) return;
		if (typeof this.ownerWindow.requestAnimationFrame !== 'function') {
			this.repositionIfVisible();
			return;
		}
		this.repositionFrame = this.ownerWindow.requestAnimationFrame(() => {
			this.repositionFrame = null;
			this.repositionIfVisible();
		});
	}

	/** 锚点卡片完全离开视口时隐藏面板，回到视口时恢复并重新定位 */
	private repositionIfVisible(): void {
		const panelEl = this.panelEl;
		if (!panelEl || !this.targetEl.isConnected) return;
		// 置顶面板常显：锚点卡片滚出视口也不隐藏，只把面板约束回视口内
		if (this.isPinned) {
			panelEl.removeClass('is-anchor-offscreen');
			this.positionPanel(panelEl);
			this.clampPanelIntoViewport(panelEl);
			return;
		}
		const anchor = this.targetEl.getBoundingClientRect();
		const viewportHeight = this.ownerWindow.innerHeight;
		const viewportWidth = this.ownerWindow.innerWidth;
		const isOffscreen = anchor.bottom < 0
			|| anchor.top > viewportHeight
			|| anchor.right < 0
			|| anchor.left > viewportWidth;
		panelEl.toggleClass('is-anchor-offscreen', isOffscreen);
		if (isOffscreen) return;
		this.positionPanel(panelEl);
	}

	private scheduleClose(): void {
		if (this.closeTimeout !== null) return;
		this.closeTimeout = this.ownerWindow.setTimeout(() => {
			this.closeTimeout = null;
			this.close();
		}, this.closeGraceMs);
	}

	private clearShowTimeout(): void {
		if (this.showTimeout === null) return;
		this.ownerWindow.clearTimeout(this.showTimeout);
		this.showTimeout = null;
	}

	private clearCloseTimeout(): void {
		if (this.closeTimeout === null) return;
		this.ownerWindow.clearTimeout(this.closeTimeout);
		this.closeTimeout = null;
	}

	private clearTimers(): void {
		this.clearShowTimeout();
		this.clearCloseTimeout();
	}

	/** 是否处于常驻模式：面板仅在手动关闭时消失 */
	private isPersistent(): boolean {
		return Boolean(this.plugin.settings.loreCardPreviewPersistent);
	}

	/** 常驻数量上限（1-10，默认 3） */
	private getMaxOpenCount(): number {
		const raw = this.plugin.settings.loreCardPreviewMaxCount;
		const value = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : MAX_OPEN_PREVIEWS_DEFAULT;
		return Math.min(MAX_OPEN_PREVIEWS_MAX, Math.max(MAX_OPEN_PREVIEWS_MIN, value));
	}

	/** 登记为已弹出面板，并按上限淘汰最早打开的「非置顶」面板（置顶面板永不因数量上限被关闭） */
	private registerOpenPanel(): void {
		const list = LoreCardPreview.openPreviews;
		const index = list.indexOf(this);
		if (index >= 0) list.splice(index, 1);
		list.push(this);

		const limit = this.getMaxOpenCount();
		while (list.length > limit) {
			const evictIndex = list.findIndex(item => item !== this && !item.isPinned);
			if (evictIndex < 0) break;
			const [oldest] = list.splice(evictIndex, 1);
			oldest?.close();
		}
	}

	/** 从已弹出面板登记中移除 */
	private unregisterOpenPanel(): void {
		const list = LoreCardPreview.openPreviews;
		const index = list.indexOf(this);
		if (index >= 0) list.splice(index, 1);
	}

	private cancelRepositionFrame(): void {
		if (this.repositionFrame === null) return;
		this.ownerWindow.cancelAnimationFrame?.(this.repositionFrame);
		this.repositionFrame = null;
	}

	/** 判定当前平台与设置是否允许悬停预览 */
	private canPreview(): boolean {
		if (this.isDisposed) return false;
		if (!this.plugin.settings.loreCardPreviewEnabled) return false;
		if (!this.plugin.settings.loreCardHoverPreview) return false;
		// 移动端无 hover 语义，仅保留展开按钮入口，防止滑动误触
		if (isMobile()) return false;
		if (!this.entry || !this.entry.file) return false;
		return true;
	}

	/** 弹出预览面板：渲染完成后挂载、登记并按需定位 */
	private async show(): Promise<void> {
		if (this.isDisposed || this.isOpening) return;
		if (!this.entry || !this.entry.file) return;
		if (!this.plugin.settings.loreCardPreviewEnabled) return;
		if (!this.targetEl.isConnected) return;
		if (this.panelEl) return;

		this.hasBeenConnected = true;
		this.observeTargetAncestors();

		this.isOpening = true;
		this.closeRequested = false;
		const panelEl = this.ownerDocument.body.createDiv({ cls: 'wn-lore-preview-panel' });
		// 先脱离文档，待内容渲染完成后再挂载，避免渲染过程中的布局抖动
		panelEl.remove();
		panelEl.setAttr('tabindex', '-1');
		panelEl.addEventListener('mouseenter', this.onPanelEnter);
		panelEl.addEventListener('mouseleave', this.onPanelLeave);
		panelEl.addEventListener('keydown', this.onPanelKeyDown);
		this.panelEl = panelEl;

		const cardComponent = new Component();
		cardComponent.load();

		try {
			this.buildPanelHeader(panelEl);
			const cardContainer = panelEl.createDiv({ cls: 'wn-lore-card-wrapper' });
			await LoreCardRenderer.buildCardDOM(
				cardContainer,
				this.entry,
				this.plugin,
				cardComponent,
				{ readOnly: true, hideImportanceButton: true }
			);
		} catch (error) {
			this.isOpening = false;
			cardComponent.unload();
			this.removePanel();
			console.error(error);
			return;
		}

		this.isOpening = false;

		if (
			this.isDisposed ||
			this.closeRequested ||
			this.panelEl !== panelEl ||
			!this.targetEl.isConnected ||
			!this.plugin.settings.loreCardPreviewEnabled
		) {
			cardComponent.unload();
			this.removePanel();
			return;
		}

		this.cardComponent = cardComponent;
		this.ownerDocument.body.appendChild(panelEl);
		this.positionPanel(panelEl);
		this.bindOpenStateListeners();
		// 登记并按上限淘汰最早打开的面板
		this.registerOpenPanel();
		if (this.isPersistent()) {
			// 常驻模式下让面板取得焦点，使 Esc 关闭无需拦截全局按键
			panelEl.focus?.({ preventScroll: true });
		}
	}

	/** 面板内按键：Esc 手动关闭 */
	private onPanelKeyDown = (event: KeyboardEvent): void => {
		if (event.key !== 'Escape') return;
		event.preventDefault();
		this.close();
	};

	private buildPanelHeader(panelEl: HTMLElement): void {
		const header = panelEl.createDiv({ cls: 'wn-lore-preview-header' });
		// 标题栏同时是拖拽把手：按住可移动面板，双击复位到卡片旁
		this.headerEl = header;
		header.addEventListener('pointerdown', this.onHeaderPointerDown);
		header.addEventListener('dblclick', this.onHeaderDoubleClick);

		const heading = header.createDiv({ cls: 'wn-lore-preview-heading' });
		const badge = heading.createSpan({ cls: 'wn-lore-preview-badge', text: t('corkboard.lore-preview-title') });
		badge.setAttr('aria-hidden', 'true');
		const title = heading.createDiv({ cls: 'wn-lore-preview-title', text: this.entry.heading });
		setTooltip(title, this.entry.heading, { classes: ['wn-lore-preview-tooltip'] });

		// 置顶开关：置顶后不随鼠标移开 / 滚动 / 点击外部关闭，并压在其它预览之上
		const pinBtn = header.createDiv({ cls: 'wn-lore-preview-pin clickable-icon' });
		this.pinBtnEl = pinBtn;
		pinBtn.setAttr('role', 'button');
		pinBtn.setAttr('tabindex', '0');
		pinBtn.setAttr('aria-pressed', 'false');
		setIcon(pinBtn, 'pin');
		this.syncPinButton();
		pinBtn.onclick = (event) => {
			event?.stopPropagation();
			this.togglePin();
		};
		pinBtn.addEventListener('keydown', (event) => {
			const key = event.key;
			if (key !== 'Enter' && key !== ' ') return;
			event.preventDefault();
			this.togglePin();
		});

		const closeBtn = header.createDiv({ cls: 'wn-lore-preview-close clickable-icon' });
		closeBtn.setAttr('role', 'button');
		closeBtn.setAttr('tabindex', '0');
		closeBtn.setAttr('aria-label', t('corkboard.lore-preview-close'));
		setIcon(closeBtn, 'x');
		closeBtn.onclick = (event) => {
			event?.stopPropagation();
			this.close();
		};
		closeBtn.addEventListener('keydown', (event) => {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			this.close();
		});
	}

	/** 切换置顶状态（标题栏按钮 / 键盘触发） */
	private togglePin(): void {
		if (!this.panelEl) return;
		this.setPinned(!this.isPinned);
	}

	/**
	 * 应用置顶状态：更新按钮的图标语义、面板类名与层级，并切换关闭/定位策略。
	 * 置顶时清空所有延迟关闭计时器；取消置顶时回到「跟随卡片」的默认定位。
	 */
	private setPinned(pinned: boolean): void {
		this.isPinned = pinned;
		this.syncPinButton();
		const panelEl = this.panelEl;
		if (!panelEl) return;

		panelEl.toggleClass('is-pinned', pinned);
		if (pinned) {
			this.clearTimers();
			LoreCardPreview.pinnedZIndex += 1;
			panelEl.setCssStyles({ zIndex: String(LoreCardPreview.pinnedZIndex) });
			// 焦点留在面板内（置顶按钮本身可聚焦），否则 Esc 的「焦点在面板内才关闭」守卫会失效
			(this.pinBtnEl ?? panelEl).focus?.({ preventScroll: true });
			if (this.isDetachedByDrag) this.clampPanelIntoViewport(panelEl);
		} else {
			panelEl.setCssStyles({ zIndex: '' });
			this.isDetachedByDrag = false;
			panelEl.removeClass('is-anchor-offscreen');
			this.positionPanel(panelEl);
		}
	}

	/** 同步置顶按钮的可访问属性与提示文案 */
	private syncPinButton(): void {
		const pinBtn = this.pinBtnEl;
		if (!pinBtn) return;
		const label = this.isPinned ? t('corkboard.lore-preview-unpin') : t('corkboard.lore-preview-pin');
		pinBtn.toggleClass('is-active', this.isPinned);
		pinBtn.setAttr('aria-pressed', this.isPinned ? 'true' : 'false');
		pinBtn.setAttr('aria-label', label);
		setTooltip(pinBtn, label, { classes: ['wn-lore-preview-tooltip'] });
	}

	/**
	 * 标题栏按下：开启一次拖拽会话。
	 * 使用 Pointer Events，让鼠标 / 触控笔 / 手指共用一套逻辑；仅主键触发，
	 * 且不抢走按钮、链接等交互元素的点击。
	 */
	private onHeaderPointerDown = (event: PointerEvent): void => {
		const panelEl = this.panelEl;
		if (!panelEl || this.dragState) return;
		if (event.button !== 0) return;
		const target = event.target as Element | null;
		if (target?.closest?.(DRAG_IGNORE_SELECTOR)) return;

		const rect = panelEl.getBoundingClientRect();
		this.dragState = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			originLeft: rect.left,
			originTop: rect.top,
			moved: false
		};
		this.clearTimers();
		event.preventDefault?.();

		// 指针捕获让指针移出标题栏甚至窗口后仍能收到 move / up
		const header = this.headerEl;
		if (header && typeof header.setPointerCapture === 'function') {
			try {
				header.setPointerCapture(event.pointerId);
			} catch {
				// pointerId 已失效时退化为文档级监听
			}
		}
		this.ownerDocument.addEventListener('pointermove', this.onDragPointerMove, true);
		this.ownerDocument.addEventListener('pointerup', this.onDragPointerEnd, true);
		this.ownerDocument.addEventListener('pointercancel', this.onDragPointerEnd, true);
	};

	/** 拖拽移动：超过阈值后标记为手动摆放，并把面板约束在视口内 */
	private onDragPointerMove = (event: PointerEvent): void => {
		const drag = this.dragState;
		const panelEl = this.panelEl;
		if (!drag || !panelEl) return;
		if (event.pointerId !== drag.pointerId) return;

		const dx = event.clientX - drag.startX;
		const dy = event.clientY - drag.startY;
		if (!drag.moved && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
		if (!drag.moved) {
			drag.moved = true;
			this.isDetachedByDrag = true;
			panelEl.addClass('is-dragging');
			this.setBodyDragging(true);
		}

		const { left, top } = this.clampPanelPosition(drag.originLeft + dx, drag.originTop + dy, panelEl);
		panelEl.setCssStyles({ top: `${Math.round(top)}px`, left: `${Math.round(left)}px` });
		event.preventDefault?.();
	};

	/** 拖拽或点击结束：释放监听与指针捕获，处理双击降级复位或保留拖拽位置 */
	private onDragPointerEnd = (event: PointerEvent): void => {
		const drag = this.dragState;
		if (!drag) return;
		if (event?.pointerId !== undefined && event.pointerId !== drag.pointerId) return;
		const moved = drag.moved;
		this.endDragSession();
		// 拖拽期间指针停在面板内，取消可能已排队的一次延迟关闭
		if (moved) {
			this.clearCloseTimeout();
			this.clearDoubleTapCandidate();
			return;
		}

		if (event.type === 'pointercancel') {
			this.clearDoubleTapCandidate();
			return;
		}

		const now = Date.now();
		const isDoubleTap = now - this.lastHeaderClickAt < HEADER_DOUBLE_TAP_MS
			&& Math.abs(event.clientX - this.lastHeaderClickX) <= DRAG_THRESHOLD
			&& Math.abs(event.clientY - this.lastHeaderClickY) <= DRAG_THRESHOLD;

		if (isDoubleTap) {
			this.clearDoubleTapCandidate();
			this.resetPanelPosition();
		} else {
			this.lastHeaderClickAt = now;
			this.lastHeaderClickX = event.clientX;
			this.lastHeaderClickY = event.clientY;
		}
	};

	/** 结束拖拽会话：移除文档级监听、释放指针捕获、清理全局拖拽样式 */
	private endDragSession(): void {
		const drag = this.dragState;
		this.dragState = null;
		this.ownerDocument.removeEventListener('pointermove', this.onDragPointerMove, true);
		this.ownerDocument.removeEventListener('pointerup', this.onDragPointerEnd, true);
		this.ownerDocument.removeEventListener('pointercancel', this.onDragPointerEnd, true);
		this.setBodyDragging(false);
		this.panelEl?.removeClass('is-dragging');
		const header = this.headerEl;
		if (drag && header && typeof header.releasePointerCapture === 'function') {
			try {
				header.releasePointerCapture(drag.pointerId);
			} catch {
				// 指针已释放
			}
		}
	}

	/** 拖拽期间在 body 上切换全局样式类（抓取光标、禁止选中） */
	private setBodyDragging(active: boolean): void {
		const body = this.ownerDocument.body as HTMLElement | null;
		if (!body) return;
		if (active) body.addClass(DRAG_BODY_CLASS);
		else body.removeClass(DRAG_BODY_CLASS);
	}

	/** 双击标题栏：放弃拖拽位置，复位到卡片旁（置顶状态保持不变） */
	private onHeaderDoubleClick = (event: MouseEvent): void => {
		const target = event.target as Element | null;
		if (target?.closest?.(DRAG_IGNORE_SELECTOR)) return;
		this.clearDoubleTapCandidate();
		this.resetPanelPosition();
		event.preventDefault?.();
	};

	private clearDoubleTapCandidate(): void {
		this.lastHeaderClickAt = 0;
		this.lastHeaderClickX = 0;
		this.lastHeaderClickY = 0;
	}

	/** 放弃手动摆放的坐标，让面板重新贴回锚点卡片（置顶状态保持不变） */
	private resetPanelPosition(): void {
		const panelEl = this.panelEl;
		if (!panelEl || !this.isDetachedByDrag) return;
		this.isDetachedByDrag = false;
		panelEl.removeClass('is-anchor-offscreen');
		this.positionPanel(panelEl);
	}

	/** 把拖拽后的坐标约束在视口内 */
	private clampPanelPosition(left: number, top: number, panelEl: HTMLElement): { left: number; top: number } {
		const rect = panelEl.getBoundingClientRect();
		const maxLeft = Math.max(DRAG_VIEWPORT_PADDING, this.ownerWindow.innerWidth - rect.width - DRAG_VIEWPORT_PADDING);
		const maxTop = Math.max(DRAG_VIEWPORT_PADDING, this.ownerWindow.innerHeight - rect.height - DRAG_VIEWPORT_PADDING);
		return {
			left: Math.min(Math.max(left, DRAG_VIEWPORT_PADDING), maxLeft),
			top: Math.min(Math.max(top, DRAG_VIEWPORT_PADDING), maxTop)
		};
	}

	/** 视口变化后把已拖拽的面板拉回可视区域（未拖拽面板由 positionPanel 负责跟随） */
	private clampPanelIntoViewport(panelEl: HTMLElement): void {
		if (!this.isDetachedByDrag) return;
		this.applyPanelSizeCaps(panelEl);
		const rect = panelEl.getBoundingClientRect();
		const currentLeft = Number.parseFloat(panelEl.style.left) || rect.left;
		const currentTop = Number.parseFloat(panelEl.style.top) || rect.top;
		const { left, top } = this.clampPanelPosition(currentLeft, currentTop, panelEl);
		panelEl.setCssStyles({ left: `${Math.round(left)}px`, top: `${Math.round(top)}px` });
	}

	/** 计算并应用视口约束下的面板宽高上限 */
	private applyPanelSizeCaps(panelEl: HTMLElement): { panelWidth: number; heightCap: number } {
		const viewportWidth = this.ownerWindow.innerWidth;
		const viewportHeight = this.ownerWindow.innerHeight;
		const availableWidth = Math.max(0, viewportWidth - VIEWPORT_PADDING * 2);
		const availableHeight = Math.max(0, viewportHeight - VIEWPORT_PADDING * 2);
		const panelWidth = Math.min(PREVIEW_MAX_WIDTH, availableWidth);
		const heightCap = Math.min(PREVIEW_MAX_HEIGHT, Math.floor(viewportHeight * VIEWPORT_HEIGHT_RATIO), availableHeight);
		panelEl.setCssStyles({ width: `${panelWidth}px`, maxHeight: `${heightCap}px` });
		return { panelWidth, heightCap };
	}

	/**
	 * 定位面板：优先显示在卡片下方，下方空间不足时翻转至上方，
	 * 上下空间均不足时贴靠空间更大的一侧，由面板内部滚动承载剩余内容。
	 */
	private positionPanel(panelEl: HTMLElement): void {
		// 用户拖拽摆放后不再自动定位（取消置顶或双击标题栏会重新跟随）
		if (this.isDetachedByDrag) {
			this.clampPanelIntoViewport(panelEl);
			return;
		}
		const anchor = this.targetEl.getBoundingClientRect();
		const viewportWidth = this.ownerWindow.innerWidth;
		const viewportHeight = this.ownerWindow.innerHeight;

		const { panelWidth } = this.applyPanelSizeCaps(panelEl);

		const panelHeight = panelEl.getBoundingClientRect().height;
		const spaceBelow = viewportHeight - anchor.bottom - ANCHOR_GAP - VIEWPORT_PADDING;
		const spaceAbove = anchor.top - ANCHOR_GAP - VIEWPORT_PADDING;

		let top: number;
		if (panelHeight <= spaceBelow) {
			top = anchor.bottom + ANCHOR_GAP;
		} else if (panelHeight <= spaceAbove) {
			top = anchor.top - ANCHOR_GAP - panelHeight;
		} else if (spaceBelow >= spaceAbove) {
			top = anchor.bottom + ANCHOR_GAP;
		} else {
			top = anchor.top - ANCHOR_GAP - panelHeight;
		}

		const maxTop = Math.max(VIEWPORT_PADDING, viewportHeight - panelHeight - VIEWPORT_PADDING);
		top = Math.min(Math.max(top, VIEWPORT_PADDING), maxTop);

		let left = anchor.left + anchor.width / 2 - panelWidth / 2;
		left = Math.min(Math.max(left, VIEWPORT_PADDING), Math.max(VIEWPORT_PADDING, viewportWidth - panelWidth - VIEWPORT_PADDING));

		panelEl.setCssStyles({ top: `${Math.round(top)}px`, left: `${Math.round(left)}px` });
	}

	/** 面板挂载后绑定关闭相关的全局监听 */
	private bindOpenStateListeners(): void {
		this.ownerDocument.addEventListener('keydown', this.onEscapeKey, true);
		this.ownerDocument.addEventListener('mousedown', this.onGlobalPointerDown, true);
		// 捕获阶段监听整个文档：scroll 事件不冒泡，捕获阶段才能覆盖 Obsidian 内部滚动容器
		this.ownerDocument.addEventListener('scroll', this.onAncestorScroll, true);
		this.ownerWindow.addEventListener('resize', this.onViewportChange);
		this.ownerWindow.addEventListener('orientationchange', this.onViewportChange);
	}

	private unbindOpenStateListeners(): void {
		this.ownerDocument.removeEventListener('keydown', this.onEscapeKey, true);
		this.ownerDocument.removeEventListener('mousedown', this.onGlobalPointerDown, true);
		this.ownerDocument.removeEventListener('scroll', this.onAncestorScroll, true);
		this.ownerWindow.removeEventListener('resize', this.onViewportChange);
		this.ownerWindow.removeEventListener('orientationchange', this.onViewportChange);
	}

	private removePanel(): void {
		const panelEl = this.panelEl;
		const cardComponent = this.cardComponent;
		this.endDragSession();
		this.panelEl = null;
		this.cardComponent = null;
		this.cancelRepositionFrame();
		this.unregisterOpenPanel();
		this.unbindOpenStateListeners();
		if (panelEl) {
			panelEl.removeEventListener('mouseenter', this.onPanelEnter);
			panelEl.removeEventListener('mouseleave', this.onPanelLeave);
			panelEl.removeEventListener('keydown', this.onPanelKeyDown);
			panelEl.remove();
		}
		cardComponent?.unload();
		// 面板关闭后重置窗口状态，下次打开回到默认的跟随/悬停行为
		this.headerEl?.removeEventListener('pointerdown', this.onHeaderPointerDown);
		this.headerEl?.removeEventListener('dblclick', this.onHeaderDoubleClick);
		this.headerEl = null;
		this.pinBtnEl = null;
		this.isPinned = false;
		this.isDetachedByDrag = false;
		this.clearDoubleTapCandidate();
		if (this.showTimeout === null) {
			this.disconnectDomObserver();
		}
		if (panelEl) this.options.onClose?.();
	}
}
