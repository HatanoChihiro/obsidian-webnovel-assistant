import { Modal, Platform, setIcon, setTooltip, type App } from 'obsidian';
import { t } from '../../../i18n';

export class TrajectoryFullscreenModal extends Modal {
	private placeholder: HTMLElement | null = null;
	private shell: HTMLElement | null = null;
	private exitBtnEl: HTMLElement | null = null;
	private isClosed = false;
	private isRestored = false;
	private resizeListener: (() => void) | null = null;
	private boundWin: Window | null = null;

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

		this.boundWin = win;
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
		const win = this.boundWin ?? this.layoutEl.ownerDocument.defaultView ?? window;
		win.removeEventListener('resize', this.resizeListener);
		win.visualViewport?.removeEventListener('resize', this.resizeListener);
		win.visualViewport?.removeEventListener('scroll', this.resizeListener);
		this.resizeListener = null;
		this.boundWin = null;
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
