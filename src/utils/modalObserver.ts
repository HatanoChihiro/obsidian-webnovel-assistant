const MODAL_SELECTOR = '.modal-container, .modal.mod-settings, .vertical-tabs-container, .modal-bg';
const KEYBOARD_INSET_THRESHOLD_PX = 80;

type CapacitorKeyboardEvent = Event & {
	keyboardHeight?: number;
	detail?: { keyboardHeight?: number };
};

function extractKeyboardHeight(evt: Event): number {
	const capEvt = evt as CapacitorKeyboardEvent;
	const raw = capEvt.keyboardHeight ?? capEvt.detail?.keyboardHeight;
	return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
}

/** Ignore ordinary editor mutations and coalesce modal changes into one layout update. */
export function observeModalState(doc: Document): () => void {
	const win = doc.defaultView;
	const vv = win?.visualViewport ?? null;
	const hasViewportSupport = Boolean(win && (vv || typeof win.addEventListener === 'function'));
	let frame: number | null = null;
	let viewportFrame: number | null = null;
	let focusScrollFrame: number | null = null;
	let disposed = false;
	let popout = doc.body.classList.contains('is-popout-modal');
	let viewportBound = false;
	let baselineWidth = 0;
	let baselineHeight = 0;
	let capacitorKbHeight = 0;
	let lastVvTop: number | null = null;
	let lastVvHeight: number | null = null;
	let lastKbInset: number | null = null;
	let lastKeyboardOpen: boolean | null = null;
	let lastScrolledEl: HTMLElement | null = null;

	const cancelFocusScroll = () => {
		if (focusScrollFrame !== null && win) {
			win.cancelAnimationFrame(focusScrollFrame);
		}
		focusScrollFrame = null;
	};

	const cancelViewportSync = () => {
		if (viewportFrame !== null && win) {
			win.cancelAnimationFrame(viewportFrame);
		}
		viewportFrame = null;
	};

	const resetViewportBaseline = () => {
		if (!win) return;
		baselineWidth = win.innerWidth;
		baselineHeight = Math.max(win.innerHeight, Math.round(vv?.height ?? win.innerHeight));
	};

	const clearKeyboardViewport = () => {
		cancelViewportSync();
		cancelFocusScroll();
		baselineWidth = 0;
		baselineHeight = 0;
		capacitorKbHeight = 0;
		lastVvTop = null;
		lastVvHeight = null;
		lastKbInset = null;
		lastKeyboardOpen = null;
		lastScrolledEl = null;
		doc.body.classList.remove('wn-modal-keyboard-open');
		doc.body.style?.removeProperty('--wn-modal-vv-top');
		doc.body.style?.removeProperty('--wn-modal-vv-height');
		doc.body.style?.removeProperty('--wn-modal-kb-inset');
	};

	const resolveViewportMetrics = () => {
		if (!win) return null;
		const currentHeight = Math.round(vv?.height ?? win.innerHeight);
		if (baselineWidth === 0 || win.innerWidth !== baselineWidth) {
			resetViewportBaseline();
		} else {
			baselineHeight = Math.max(baselineHeight, win.innerHeight, currentHeight);
		}
		const vvTop = Math.max(0, Math.round(vv?.offsetTop ?? 0));
		const vvKbInset = vv
			? Math.max(0, Math.round(Math.max(win.innerHeight, baselineHeight) - currentHeight - vvTop))
			: 0;
		let cssKbHeight = 0;
		if (vvKbInset === 0 && capacitorKbHeight === 0 && typeof win.getComputedStyle === 'function') {
			const cssKbRaw = parseFloat(win.getComputedStyle(doc.body).getPropertyValue('--keyboard-height') || '0');
			cssKbHeight = Number.isFinite(cssKbRaw) ? Math.max(0, Math.round(cssKbRaw)) : 0;
		}
		const kbInset = Math.max(vvKbInset, capacitorKbHeight, cssKbHeight);
		const usableHeight = Math.max(
			200,
			Math.round(Math.min(currentHeight, Math.max(win.innerHeight, baselineHeight) - kbInset - vvTop))
		);
		return { vvTop, vvHeight: usableHeight, kbInset, isKeyboardOpen: kbInset > KEYBOARD_INSET_THRESHOLD_PX };
	};

	const scrollFocusedInputIntoView = () => {
		if (!win) return;
		const isKeyboardOpen = lastKeyboardOpen ?? resolveViewportMetrics()?.isKeyboardOpen ?? false;
		if (!isKeyboardOpen) return;
		const activeEl = doc.activeElement as HTMLElement | null;
		if (!activeEl || activeEl === lastScrolledEl || typeof activeEl.closest !== 'function') return;
		if (!activeEl.closest('.modal.wn-plugin-modal')) return;
		cancelFocusScroll();
		focusScrollFrame = win.requestAnimationFrame(() => {
			focusScrollFrame = null;
			if (disposed || !activeEl.isConnected) return;
			lastScrolledEl = activeEl;
			activeEl.scrollIntoView?.({ block: 'center', behavior: 'auto' });
		});
	};

	const syncKeyboardViewport = () => {
		const metrics = resolveViewportMetrics();
		if (!metrics) return;
		if (metrics.vvTop !== lastVvTop) {
			lastVvTop = metrics.vvTop;
			doc.body.style?.setProperty('--wn-modal-vv-top', `${metrics.vvTop}px`);
		}
		if (metrics.vvHeight !== lastVvHeight) {
			lastVvHeight = metrics.vvHeight;
			doc.body.style?.setProperty('--wn-modal-vv-height', `${metrics.vvHeight}px`);
		}
		if (metrics.kbInset !== lastKbInset) {
			lastKbInset = metrics.kbInset;
			doc.body.style?.setProperty('--wn-modal-kb-inset', `${metrics.kbInset}px`);
		}
		if (metrics.isKeyboardOpen !== lastKeyboardOpen) {
			lastKeyboardOpen = metrics.isKeyboardOpen;
			doc.body.classList.toggle('wn-modal-keyboard-open', metrics.isKeyboardOpen);
		}
		if (metrics.isKeyboardOpen) {
			scrollFocusedInputIntoView();
		} else {
			lastScrolledEl = null;
			cancelFocusScroll();
		}
	};

	const onViewportChange = () => {
		if (disposed || !win || viewportFrame !== null) return;
		viewportFrame = win.requestAnimationFrame(() => {
			viewportFrame = null;
			if (!disposed) syncKeyboardViewport();
		});
	};

	const onKeyboardShow = (evt: Event) => {
		if (disposed) return;
		const nextHeight = extractKeyboardHeight(evt);
		if (nextHeight > 0) {
			capacitorKbHeight = nextHeight;
			syncKeyboardViewport();
		}
	};

	const onKeyboardHide = () => {
		if (disposed) return;
		capacitorKbHeight = 0;
		syncKeyboardViewport();
	};

	const onFocusIn = () => {
		if (disposed) return;
		scrollFocusedInputIntoView();
	};

	const bindViewportListeners = () => {
		if (!hasViewportSupport || !win || viewportBound) return;
		viewportBound = true;
		resetViewportBaseline();
		win.addEventListener('resize', onViewportChange);
		win.addEventListener('keyboardWillShow', onKeyboardShow);
		win.addEventListener('keyboardDidShow', onKeyboardShow);
		win.addEventListener('keyboardWillHide', onKeyboardHide);
		win.addEventListener('keyboardDidHide', onKeyboardHide);
		vv?.addEventListener('resize', onViewportChange);
		doc.addEventListener('focusin', onFocusIn);
	};

	const unbindViewportListeners = () => {
		if (!win || !viewportBound) return;
		viewportBound = false;
		cancelViewportSync();
		win.removeEventListener('resize', onViewportChange);
		win.removeEventListener('keyboardWillShow', onKeyboardShow);
		win.removeEventListener('keyboardDidShow', onKeyboardShow);
		win.removeEventListener('keyboardWillHide', onKeyboardHide);
		win.removeEventListener('keyboardDidHide', onKeyboardHide);
		vv?.removeEventListener('resize', onViewportChange);
		doc.removeEventListener('focusin', onFocusIn);
	};

	const update = () => {
		frame = null;
		if (disposed) return;
		const hasModal = !!doc.body.querySelector(MODAL_SELECTOR) || popout;
		if (hasViewportSupport) {
			if (hasModal) {
				bindViewportListeners();
				syncKeyboardViewport();
			} else {
				unbindViewportListeners();
				clearKeyboardViewport();
			}
		}
		doc.body.classList.toggle('webnovel-modal-active', hasModal);
	};
	const schedule = () => {
		if (disposed || frame !== null) return;
		if (win) frame = win.requestAnimationFrame(update);
		else update();
	};
	const containsModal = (node: Node): boolean => {
		if (node.nodeType !== 1) return false;
		const element = node as Element;
		return element.matches(MODAL_SELECTOR)
			|| (element.childElementCount > 0 && !!element.querySelector(MODAL_SELECTOR));
	};
	const MutationObserverCtor = (win as (Window & { MutationObserver?: typeof MutationObserver }) | null | undefined)?.MutationObserver
		?? MutationObserver;
	const observer = new MutationObserverCtor(records => {
		if (records.some(record => Array.from(record.addedNodes).some(containsModal)
			|| Array.from(record.removedNodes).some(containsModal))) schedule();
	});
	// Modal containers are mounted directly under doc.body; containsModal checks nested elements within added/removed roots.
	observer.observe(doc.body, { childList: true });
	const bodyObserver = new MutationObserverCtor(() => {
		const nextPopout = doc.body.classList.contains('is-popout-modal');
		if (nextPopout === popout) return;
		popout = nextPopout;
		schedule();
	});
	bodyObserver.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
	update();
	return () => {
		disposed = true;
		observer.disconnect();
		bodyObserver.disconnect();
		unbindViewportListeners();
		clearKeyboardViewport();
		if (frame !== null && win) win.cancelAnimationFrame(frame);
		frame = null;
		doc.body.classList.remove('webnovel-modal-active');
	};
}
