import { showPluginNotice } from '../services/PluginNoticeService';
import { Component } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import type { ProofreadingDiagnostic } from '../types/proofreading';
import { t } from '../i18n';
import { getProofreadingTypeLabel } from '../i18n/data-keys';
import { isMobile, getPlatformTier, resolveHoverCardDelay } from '../utils/platform';
import { isReplacementStale, computeDiagnosticContextFingerprint } from '../utils/proofreadingHelpers';
import { forceProofreadingUpdate, dismissProofreadingInstance } from '../editor/ProofreadingExtension';

export function getProofreadingDiagnosticDisplayMessage(diag: ProofreadingDiagnostic): string {
	if (diag.source === 'builtin') {
		const suggestion = diag.suggestions[0] || '';
		return t('proofreading.basic-suggestion-hint', { suggestion });
	}

	if (diag.message && diag.message.trim() !== '') {
		return diag.message;
	}

	if (diag.type === 'sensitive') {
		return t('proofreading.sensitive-hint', { word: diag.original });
	}
	if (diag.type === 'wrong_word') {
		const suggestion = diag.suggestions[0] || '';
		return t('proofreading.wrong-word-hint', { suggestion });
	}
	if (diag.type === 'synonym') {
		return t('proofreading.synonym-hint');
	}
	if (diag.type === 'grammar') {
		return t('proofreading.grammar-hint');
	}
	if (diag.type === 'punctuation') {
		return t('proofreading.punctuation-hint');
	}

	return '';
}

export interface ProofreadingPopoverPositionOptions {
	targetRect: { top: number; bottom: number; left: number; width?: number; right?: number };
	popoverWidth: number;
	popoverHeight: number;
	naturalHeight?: number;
	windowWidth: number;
	windowHeight: number;
	platformMaxHeight: number;
	verticalPadding?: number;
	horizontalPadding?: number;
	gap?: number;
}

export interface ProofreadingPopoverPositionResult {
	top: number;
	left: number;
	maxHeight: number;
	placement: 'above' | 'below';
}

export function computeProofreadingPopoverPosition(
	options: ProofreadingPopoverPositionOptions
): ProofreadingPopoverPositionResult {
	const {
		targetRect,
		popoverWidth,
		popoverHeight,
		naturalHeight = popoverHeight,
		windowWidth,
		windowHeight,
		platformMaxHeight,
		verticalPadding = 10,
		horizontalPadding = 10,
		gap = 6
	} = options;

	const effectiveNaturalHeight = naturalHeight > 0 ? naturalHeight : popoverHeight;
	const desiredHeight = effectiveNaturalHeight > 0
		? Math.min(effectiveNaturalHeight, platformMaxHeight)
		: platformMaxHeight;

	// 水平防溢出（保持既有水平边界行为）
	let left = targetRect.left;
	if (left + popoverWidth > windowWidth - horizontalPadding) {
		left = windowWidth - popoverWidth - horizontalPadding;
	}
	if (left < horizontalPadding) {
		left = horizontalPadding;
	}

	// 计算目标文字上下两侧在视口内可用的实际空间
	const spaceBelow = (windowHeight - verticalPadding) - (targetRect.bottom + gap);
	const spaceAbove = (targetRect.top - gap) - verticalPadding;

	// 若受限的目标高度可在下方完整容纳，则优先展示在下方；
	// 否则若上方空间比下方更大，则翻转展示在上方；两者皆不足时选可用空间更大的一侧并严格约束在该侧
	const fitsBelow = spaceBelow >= desiredHeight;
	const chooseAbove = !fitsBelow && spaceAbove > spaceBelow;

	let top: number;
	let maxAllowedHeight: number;

	if (chooseAbove) {
		maxAllowedHeight = Math.max(0, Math.min(platformMaxHeight, spaceAbove));
		const actualHeight = Math.min(desiredHeight, maxAllowedHeight);
		top = targetRect.top - gap - actualHeight;
		if (top < verticalPadding) {
			top = verticalPadding;
		}
	} else {
		maxAllowedHeight = Math.max(0, Math.min(platformMaxHeight, spaceBelow));
		top = targetRect.bottom + gap;
		if (top < verticalPadding) {
			top = verticalPadding;
		}
		if (top + maxAllowedHeight > windowHeight - verticalPadding) {
			top = Math.max(verticalPadding, windowHeight - verticalPadding - maxAllowedHeight);
		}
	}

	return {
		top,
		left,
		maxHeight: maxAllowedHeight,
		placement: chooseAbove ? 'above' : 'below'
	};
}

export class ProofreadingPopover extends Component {
	private static activePopoversByDoc = new WeakMap<Document, ProofreadingPopover>();

	public static closeForDocument(document: Document): void {
		ProofreadingPopover.activePopoversByDoc.get(document)?.hide();
	}

	private targetEl: HTMLElement;
	private diag: ProofreadingDiagnostic;
	private view: EditorView;
	private plugin: WebNovelAssistantPlugin;
	private popoverEl: HTMLElement | null = null;
	private showTimeout: number | null = null;
	private closeTimeout: number | null = null;
	private globalClickTimeout: number | null = null;
	private disconnectObserver: MutationObserver | null = null;
	private isShowing = false;
	private isDisposed = false;
	private immediate: boolean = false;
	private onHideCallback?: () => void;
	private readonly ownerDocument: Document;
	private readonly ownerWindow: Window;

	constructor(
		targetEl: HTMLElement,
		diag: ProofreadingDiagnostic,
		view: EditorView,
		plugin: WebNovelAssistantPlugin,
		immediate: boolean = false,
		onHide?: () => void
	) {
		super();
		this.targetEl = targetEl;
		this.diag = diag;
		this.view = view;
		this.plugin = plugin;
		this.immediate = immediate;
		this.onHideCallback = onHide;
		this.ownerDocument = targetEl.ownerDocument;
		this.ownerWindow = targetEl.ownerDocument.defaultView ?? window;

		if (isMobile()) {
			this.immediate = true;
		}

		this.load();

		if (this.immediate) {
			this.show();
		} else {
			const delayMs = resolveHoverCardDelay(this.plugin.settings, 'proofreading');
			if (delayMs <= 0) {
				this.show();
			} else {
				// 桌面端鼠标悬停防抖
				this.showTimeout = this.ownerWindow.setTimeout(() => {
					this.showTimeout = null;
					if (this.isDisposed) return;
					if (!this.targetEl.isConnected || !this.targetEl.matches(':hover')) {
						this.hide();
						return;
					}
					this.show();
				}, delayMs);
			}
		}

		this.targetEl.addEventListener('mouseleave', this.onMouseLeaveTarget);
		this.targetEl.addEventListener('mouseenter', this.onMouseEnterTarget);

		if (this.immediate) {
			this.globalClickTimeout = this.ownerWindow.setTimeout(() => {
				this.globalClickTimeout = null;
				if (this.isDisposed) return;
				this.ownerDocument.addEventListener('click', this.onGlobalClick);
			}, 0);
		}

		const MutationObserverCtor = (this.ownerWindow as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver ?? (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
		if (MutationObserverCtor) {
			this.disconnectObserver = new MutationObserverCtor(records => {
				if (!records.some(record => record.removedNodes.length > 0)) return;
				if (!this.targetEl.isConnected) this.hide();
				else this.observeTargetAncestors(true);
			});
			this.observeTargetAncestors();
		}
	}

	private observeTargetAncestors(reset: boolean = false): void {
		if (reset) this.disconnectObserver?.disconnect();
		for (let parent = this.targetEl.parentNode; parent; parent = parent.parentNode) {
			this.disconnectObserver?.observe(parent, { childList: true });
		}
	}

	private onMouseEnterTarget = () => {
		if (this.closeTimeout !== null) {
			this.ownerWindow.clearTimeout(this.closeTimeout);
			this.closeTimeout = null;
		}
	};

	private onMouseLeaveTarget = () => {
		if (this.showTimeout !== null) {
			this.ownerWindow.clearTimeout(this.showTimeout);
			this.showTimeout = null;
		}
		if (!this.immediate) {
			if (this.isShowing) {
				this.scheduleClose();
			} else {
				this.hide();
			}
		}
	};

	private onMouseEnterPopover = () => {
		if (this.closeTimeout !== null) {
			this.ownerWindow.clearTimeout(this.closeTimeout);
			this.closeTimeout = null;
		}
	};

	private onMouseLeavePopover = () => {
		if (!this.immediate && this.isShowing) {
			this.scheduleClose();
		}
	};

	private onMouseDownPopover = (e: MouseEvent) => {
		const target = e.target as HTMLElement | null;
		if (target?.closest?.('button, a, .clickable-icon, .wn-proofreading-popover-header, .wn-proofreading-popover-actions')) {
			e.preventDefault();
		}
	};

	private scheduleClose(): void {
		if (this.closeTimeout !== null) {
			this.ownerWindow.clearTimeout(this.closeTimeout);
		}
		// 给予 200ms 的移动过渡保护期，避免从 target 移向 popover 时瞬间销毁
		this.closeTimeout = this.ownerWindow.setTimeout(() => {
			this.closeTimeout = null;
			if (!this.isShowing || this.isDisposed) return;

			const isTargetHover = this.targetEl.isConnected && this.targetEl.matches(':hover');
			const isPopoverHover = this.popoverEl && this.popoverEl.isConnected && this.popoverEl.matches(':hover');

			if (!isTargetHover && !isPopoverHover) {
				this.hide();
			}
		}, 200);
	}

	private onGlobalClick = (e: MouseEvent) => {
		const target = e.target as HTMLElement;
		if (this.popoverEl && !this.popoverEl.contains(target) && !this.targetEl.contains(target)) {
			this.hide();
		}
	};

	public show(): void {
		if (this.isDisposed || this.isShowing) return;

		// 保证单 Document 范围内最多只有一个活动的 Popover Component
		const currentActive = ProofreadingPopover.activePopoversByDoc.get(this.ownerDocument);
		if (currentActive && currentActive !== this) {
			currentActive.hide();
		}
		ProofreadingPopover.activePopoversByDoc.set(this.ownerDocument, this);

		this.isShowing = true;
		const popover = this.ownerDocument.body.createDiv({
			cls: `wn-proofreading-popover wn-proofreading-popover-${this.diag.type}`
		});
		this.popoverEl = popover;
		popover.setAttribute?.('tabindex', '-1');
		popover.addEventListener('mouseenter', this.onMouseEnterPopover);
		popover.addEventListener('mouseleave', this.onMouseLeavePopover);
		popover.addEventListener('mousedown', this.onMouseDownPopover);

		// 头部徽标与原文展示
		const header = popover.createDiv({ cls: 'wn-proofreading-popover-header' });
		const typeBadge = header.createSpan({ cls: `wn-proofreading-badge wn-proofreading-badge-${this.diag.type}` });
		typeBadge.setText(getProofreadingTypeLabel(this.diag.type));

		const origSpan = header.createSpan({ cls: 'wn-proofreading-popover-orig' });
		origSpan.setText(this.diag.original);

		// 提示说明文案
		const messageText = getProofreadingDiagnosticDisplayMessage(this.diag);
		if (messageText) {
			const msgDiv = popover.createDiv({ cls: 'wn-proofreading-popover-msg' });
			msgDiv.setText(messageText);
		}

		// 建议与应用选项
		const actionsDiv = popover.createDiv({ cls: 'wn-proofreading-popover-actions' });
		const preventFocusSteal = (e: MouseEvent) => {
			e.preventDefault();
		};
		actionsDiv.addEventListener('mousedown', preventFocusSteal);

		if (this.diag.suggestions && this.diag.suggestions.length > 0) {
			for (const s of this.diag.suggestions) {
				const btn = actionsDiv.createEl('button', {
					cls: 'wn-proofreading-action-btn',
					text: `${t('proofreading.btn-apply')}: ${s}`
				});
				btn.addEventListener('mousedown', preventFocusSteal);
				btn.addEventListener('click', (e) => {
					e.stopPropagation();
					this.applySuggestion(s);
				});
			}
		}

		// 忽略按钮
		const isWordType = this.diag.type === 'wrong_word' || this.diag.type === 'sensitive' || this.diag.type === 'synonym';
		if (isWordType) {
			const dismissInstBtn = actionsDiv.createEl('button', {
				cls: 'wn-proofreading-dismiss-btn',
				text: t('proofreading.btn-dismiss-instance')
			});
			dismissInstBtn.addEventListener('mousedown', preventFocusSteal);
			dismissInstBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				void this.dismissInstance();
			});

			const dismissWordBtn = actionsDiv.createEl('button', {
				cls: 'wn-proofreading-dismiss-btn wn-proofreading-dismiss-word-btn',
				text: t('proofreading.btn-dismiss-word')
			});
			dismissWordBtn.addEventListener('mousedown', preventFocusSteal);
			dismissWordBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				void this.dismissWord();
			});
		} else {
			const dismissBtn = actionsDiv.createEl('button', {
				cls: 'wn-proofreading-dismiss-btn',
				text: t('proofreading.btn-dismiss')
			});
			dismissBtn.addEventListener('mousedown', preventFocusSteal);
			dismissBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				void this.dismissInstance();
			});
		}

		this.updatePosition();
	}

	private applySuggestion(replacement: string): void {
		const docText = this.view.state.doc.toString();
		const isStale = isReplacementStale(docText, this.diag.from, this.diag.to, this.diag.original);

		if (isStale) {
			showPluginNotice(t('notice.proofreading-stale'));
			this.hide();
			return;
		}

		const newPos = this.diag.from + replacement.length;
		this.view.dispatch({
			changes: {
				from: this.diag.from,
				to: this.diag.to,
				insert: replacement
			},
			selection: { anchor: newPos, head: newPos },
			userEvent: 'input.proofreading'
		});

		this.view.focus();

		showPluginNotice(t('notice.proofreading-applied', {
			original: this.diag.original,
			replacement
		}));

		this.hide();
	}

	private async dismissInstance(): Promise<void> {
		if (!this.plugin.proofreadingManager) {
			this.hide();
			return;
		}

		const doc = this.view.state.doc;
		const safeFrom = Math.max(0, Math.min(this.diag.from, doc.length));
		const safeTo = Math.max(safeFrom, Math.min(this.diag.to, doc.length));
		const prefix = doc.sliceString(Math.max(0, safeFrom - 12), safeFrom);
		const suffix = doc.sliceString(safeTo, Math.min(doc.length, safeTo + 12));
		const fingerprint = computeDiagnosticContextFingerprint(doc, this.diag.from, this.diag.to, this.diag.ruleId, this.diag.original);
		const contextSnippet = `${prefix}[${this.diag.original}]${suffix}`;

		// 1. 通过 CodeMirror 事务分发 dismissProofreadingInstance，立即建立会话级实时抗漂移映射
		this.view.dispatch({
			effects: [
				dismissProofreadingInstance.of({
					from: this.diag.from,
					to: this.diag.to,
					ruleId: this.diag.ruleId,
					original: this.diag.original
				}),
				forceProofreadingUpdate.of(null)
			]
		});

		this.view.focus();

		// 2. 持久化至设置
		await this.plugin.proofreadingManager.ignoreInstance(fingerprint, this.diag.original, contextSnippet, {
			ruleId: this.diag.ruleId,
			prefix,
			suffix
		});

		showPluginNotice(t('notice.proofreading-ignored-instance'));
		this.hide();
	}

	private async dismissWord(): Promise<void> {
		if (!this.plugin.proofreadingManager) {
			this.hide();
			return;
		}

		await this.plugin.proofreadingManager.ignoreWord(this.diag.original);
		this.view.dispatch({ effects: forceProofreadingUpdate.of(null) });
		this.view.focus();
		showPluginNotice(t('notice.proofreading-ignored-word', { word: this.diag.original }));
		this.hide();
	}

	private updatePosition(): void {
		if (!this.popoverEl || !this.targetEl) return;

		const isPhone = this.ownerDocument.body.classList.contains('is-phone') || getPlatformTier() === 'mobile';
		const platformMaxHeight = isPhone ? 240 : 350;

		// 先清除可能残留的内联高度约束，测量真实内容所需高度
		this.popoverEl.setCssStyles({ maxHeight: '' });

		const targetRect = this.targetEl.getBoundingClientRect();
		const popoverRect = this.popoverEl.getBoundingClientRect();
		const naturalHeight = this.popoverEl.scrollHeight || popoverRect.height;

		const pos = computeProofreadingPopoverPosition({
			targetRect,
			popoverWidth: popoverRect.width,
			popoverHeight: popoverRect.height,
			naturalHeight,
			windowWidth: this.ownerWindow.innerWidth,
			windowHeight: this.ownerWindow.innerHeight,
			platformMaxHeight
		});

		this.popoverEl.setCssStyles({
			top: `${pos.top}px`,
			left: `${pos.left}px`,
			maxHeight: `${pos.maxHeight}px`
		});
	}

	public hide(): void {
		if (this.isDisposed && !this.isShowing && !this.popoverEl && !this.onHideCallback) {
			return;
		}
		this.disconnectObserver?.disconnect();
		this.disconnectObserver = null;
		if (ProofreadingPopover.activePopoversByDoc.get(this.ownerDocument) === this) {
			ProofreadingPopover.activePopoversByDoc.delete(this.ownerDocument);
		}

		if (this.popoverEl) {
			const activeEl = this.ownerDocument.activeElement;
			if (activeEl && this.popoverEl.contains(activeEl) && typeof (activeEl as HTMLElement).blur === 'function') {
				(activeEl as HTMLElement).blur();
			}
			this.popoverEl.removeEventListener('mouseenter', this.onMouseEnterPopover);
			this.popoverEl.removeEventListener('mouseleave', this.onMouseLeavePopover);
			this.popoverEl.removeEventListener('mousedown', this.onMouseDownPopover);
			this.popoverEl.remove();
			this.popoverEl = null;
		}
		this.isShowing = false;
		if (this.onHideCallback) {
			this.onHideCallback();
			this.onHideCallback = undefined;
		}
		this.unload();
	}

	override onunload(): void {
		this.isDisposed = true;
		this.disconnectObserver?.disconnect();
		this.disconnectObserver = null;
		if (ProofreadingPopover.activePopoversByDoc.get(this.ownerDocument) === this) {
			ProofreadingPopover.activePopoversByDoc.delete(this.ownerDocument);
		}

		if (this.showTimeout !== null) {
			this.ownerWindow.clearTimeout(this.showTimeout);
			this.showTimeout = null;
		}
		if (this.closeTimeout !== null) {
			this.ownerWindow.clearTimeout(this.closeTimeout);
			this.closeTimeout = null;
		}
		if (this.globalClickTimeout !== null) {
			this.ownerWindow.clearTimeout(this.globalClickTimeout);
			this.globalClickTimeout = null;
		}
		this.targetEl.removeEventListener('mouseleave', this.onMouseLeaveTarget);
		this.targetEl.removeEventListener('mouseenter', this.onMouseEnterTarget);
		this.ownerDocument.removeEventListener('click', this.onGlobalClick);

		if (this.popoverEl) {
			const activeEl = this.ownerDocument.activeElement;
			if (activeEl && this.popoverEl.contains(activeEl) && typeof (activeEl as HTMLElement).blur === 'function') {
				(activeEl as HTMLElement).blur();
			}
			this.popoverEl.removeEventListener('mouseenter', this.onMouseEnterPopover);
			this.popoverEl.removeEventListener('mouseleave', this.onMouseLeavePopover);
			this.popoverEl.removeEventListener('mousedown', this.onMouseDownPopover);
			this.popoverEl.remove();
			this.popoverEl = null;
		}
	}
}
