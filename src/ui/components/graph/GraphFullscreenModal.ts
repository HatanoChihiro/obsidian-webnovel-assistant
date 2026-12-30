import { Modal, type App } from 'obsidian';

export interface GraphFullscreenModalOptions {
	onBeforeClose?: () => void;
	onEscape?: () => boolean;
	onLayoutChanged?: () => void;
	onModalClosed?: () => void;
}

/**
 * Mobile/tablet fullscreen host for the relation graph workspace.
 * Relocates the existing `.wn-lore-graph-container` DOM node in-place so
 * force-layout state, filters, and toolbar popovers stay intact without rebuilds.
 */
export class GraphFullscreenModal extends Modal {
	private placeholder: HTMLElement | null = null;
	private shell: HTMLElement | null = null;
	private isClosed = false;
	private isRestored = false;
	private resizeListener: (() => void) | null = null;
	private boundWin: Window | null = null;

	constructor(
		app: App,
		private readonly rootEl: HTMLElement,
		private readonly options: GraphFullscreenModalOptions = {}
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal');
	}

	onOpen(): void {
		const doc = this.rootEl.ownerDocument;
		const win = doc?.defaultView ?? window;

		this.containerEl?.addClass?.('wn-graph-modal-container');
		this.modalEl.addClass('wn-graph-fullscreen-modal');
		for (const selector of ['.modal-close-button', '.modal-header-button']) {
			this.containerEl?.querySelectorAll?.(selector).forEach(button => button.remove());
		}

		this.scope?.register?.([], 'Escape', () => {
			if (this.options.onEscape?.()) {
				return false;
			}
			this.close();
			return false;
		});

		const parent = this.rootEl.parentElement;
		if (parent) {
			this.placeholder = parent.createDiv('wn-graph-fullscreen-placeholder');
			parent.insertBefore(this.placeholder, this.rootEl);
		}

		this.shell = this.contentEl.createDiv('wn-graph-fullscreen-shell');
		this.shell.appendChild(this.rootEl);
		this.rootEl.addClass('is-fullscreen');

		const applyViewportSize = () => {
			if (this.isClosed || !this.shell) return;
			const vv = win.visualViewport;
			const visibleW = vv?.width ?? win.innerWidth;
			const visibleH = vv?.height ?? win.innerHeight;
			const offsetLeft = vv?.offsetLeft ?? 0;
			const offsetTop = vv?.offsetTop ?? 0;

			if (typeof this.shell.setCssStyles === 'function') {
				this.shell.setCssStyles({
					width: visibleW > 0 ? `${visibleW}px` : '100%',
					height: visibleH > 0 ? `${visibleH}px` : '100%',
					transform: offsetLeft !== 0 || offsetTop !== 0
						? `translate(${offsetLeft}px, ${offsetTop}px)`
						: ''
				});
			}
			this.options.onLayoutChanged?.();
		};

		applyViewportSize();

		this.resizeListener = () => {
			applyViewportSize();
		};
		this.boundWin = win;

		win.addEventListener?.('resize', this.resizeListener);
		win.visualViewport?.addEventListener?.('resize', this.resizeListener);
		win.visualViewport?.addEventListener?.('scroll', this.resizeListener);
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
		const win = this.boundWin ?? this.rootEl.ownerDocument?.defaultView ?? window;
		win.removeEventListener?.('resize', this.resizeListener);
		win.visualViewport?.removeEventListener?.('resize', this.resizeListener);
		win.visualViewport?.removeEventListener?.('scroll', this.resizeListener);
		this.resizeListener = null;
		this.boundWin = null;
	}

	private restoreLayout(): void {
		if (this.isRestored) return;
		this.isRestored = true;
		this.isClosed = true;

		this.options.onBeforeClose?.();
		this.detachResizeListeners();
		this.rootEl.removeClass('is-fullscreen');

		if (this.placeholder?.parentElement && this.placeholder.parentElement.isConnected !== false) {
			this.placeholder.parentElement.insertBefore(this.rootEl, this.placeholder);
		}
		this.placeholder?.remove();
		this.placeholder = null;
		this.shell = null;
		this.options.onModalClosed?.();
	}

	forceCloseWithoutRestore(): void {
		if (this.isRestored) return;
		this.isRestored = true;
		this.isClosed = true;

		this.detachResizeListeners();
		this.rootEl.removeClass('is-fullscreen');
		this.placeholder?.remove();
		this.placeholder = null;
		this.shell = null;
		super.close();
	}
}
