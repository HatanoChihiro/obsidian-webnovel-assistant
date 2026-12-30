import { Modal, type App } from 'obsidian';

/**
 * Phone-only Obsidian Modal host for `ChapterSnapshotPanel`.
 * Using Obsidian's native Modal lifecycle ensures the panel sits above
 * Obsidian Mobile's top view header and floating bottom navbar, and closes
 * cleanly on hardware Back / Escape.
 */
export class ChapterSnapshotPhoneModal extends Modal {
	private shellEl: HTMLElement | null = null;
	private resizeListener: (() => void) | null = null;
	private boundWin: Window | null = null;
	private isClosed = false;
	private suppressExternalClose = false;

	constructor(
		app: App,
		private readonly panelEl: HTMLElement,
		private readonly onExternalClose: () => void
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal');
	}

	onOpen(): void {
		const doc = this.panelEl.ownerDocument;
		const win = doc?.defaultView ?? window;

		this.containerEl?.addClass?.('wn-snapshot-phone-modal-container');
		this.modalEl.addClass('wn-snapshot-phone-modal');
		for (const selector of ['.modal-close-button', '.modal-header-button']) {
			this.containerEl?.querySelectorAll?.(selector).forEach(button => button.remove());
		}

		this.shellEl = this.contentEl.createDiv({ cls: 'wn-snapshot-phone-modal-shell' });
		this.panelEl.addClass('is-modal-hosted');
		this.shellEl.appendChild(this.panelEl);

		const applyViewportSize = () => {
			if (this.isClosed || !this.shellEl) return;
			const vv = win.visualViewport;
			const visibleW = vv?.width ?? win.innerWidth;
			const visibleH = vv?.height ?? win.innerHeight;
			const offsetLeft = vv?.offsetLeft ?? 0;
			const offsetTop = vv?.offsetTop ?? 0;

			if (typeof this.shellEl.setCssStyles === 'function') {
				this.shellEl.setCssStyles({
					width: visibleW > 0 ? `${visibleW}px` : '100%',
					height: visibleH > 0 ? `${visibleH}px` : '100%',
					transform: offsetLeft !== 0 || offsetTop !== 0
						? `translate(${offsetLeft}px, ${offsetTop}px)`
						: ''
				});
			}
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

	override onClose(): void {
		if (this.isClosed) return;
		this.isClosed = true;
		this.detachResizeListeners();
		this.panelEl.removeClass('is-modal-hosted');
		this.shellEl = null;

		if (!this.suppressExternalClose) {
			this.onExternalClose();
		}
	}

	closeSilently(): void {
		this.suppressExternalClose = true;
		if (!this.isClosed) {
			this.close();
		}
	}

	private detachResizeListeners(): void {
		if (!this.resizeListener) return;
		const win = this.boundWin ?? this.panelEl.ownerDocument?.defaultView ?? window;
		win.removeEventListener?.('resize', this.resizeListener);
		win.visualViewport?.removeEventListener?.('resize', this.resizeListener);
		win.visualViewport?.removeEventListener?.('scroll', this.resizeListener);
		this.resizeListener = null;
		this.boundWin = null;
	}
}
