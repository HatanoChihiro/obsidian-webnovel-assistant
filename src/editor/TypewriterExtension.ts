import { ViewPlugin, type ViewUpdate, Decoration, type DecorationSet, EditorView } from '@codemirror/view';
import { Prec, RangeSetBuilder, StateEffect, Transaction, type Extension } from '@codemirror/state';
import { type App, type EventRef } from 'obsidian';
import type { ImmersiveModeSettings, EditorTypewriterSettings } from '../types/settings';

export interface TypewriterExtensionPlugin {
	app?: App;
	settings: {
		immersive: Pick<ImmersiveModeSettings, 'typewriterEnabled' | 'typewriterCenterOffset' | 'typewriterUnfocusedOpacity'>;
		editorTypewriter?: Pick<EditorTypewriterSettings, 'enabled' | 'centerOffset' | 'unfocusedOpacity'>;
	};
}

const ALLOWED_USER_EVENTS = /^(select|input|delete|undo|redo)(\..+)?$/;
const POINTER_SELECTION = /^(select\.pointer)$/;
const FLOATING_OVERLAY_SELECTOR = '.wn-lore-hover-popover, .webnovel-lore-popover, .wn-proofreading-popover, .wn-reference-popover, .wn-my-floating-sticky-note';

export const preserveTypewriterViewport = StateEffect.define<null>();

// 编辑器扩展重建时，可能仍沿用同一个 sizer 元素。
// 将样式归属和原始值保存在实例之外，避免扩展重建后丢失恢复依据。
const sizerPadding = new WeakMap<HTMLElement, {
	top: string; bottom: string; topPriority: string; bottomPriority: string;
	ownsTop: boolean;
	appliedTop: string; appliedBottom: string;
	appliedTopPriority: string; appliedBottomPriority: string;
}>();

function isUserEventAllowed(event: string): boolean {
	return ALLOWED_USER_EVENTS.test(event) && !POINTER_SELECTION.test(event);
}

function hasAllowedUserEvent(update: ViewUpdate): boolean {
	const transactions = update.transactions;
	if (!transactions || transactions.length === 0) {
		const isSelectionChanged = Boolean(
			update.selectionSet && update.startState && !update.startState.selection.eq(update.state.selection)
		);
		return Boolean(update.docChanged || isSelectionChanged);
	}
	let hasUserEvent = false;
	let allUserEventsAllowed = true;
	for (const tr of transactions) {
		const userEvent: unknown = tr.annotation(Transaction.userEvent);
		if (typeof userEvent === 'string') {
			hasUserEvent = true;
			allUserEventsAllowed = allUserEventsAllowed && isUserEventAllowed(userEvent);
		}
	}
	// 与 Typewriter Mode 一致：真实 CodeMirror 事务没有 userEvent 注解时，
	// 视为插件、设置或布局产生的非用户更新，绝不恢复自动跟随。
	return hasUserEvent && allUserEventsAllowed;
}

/**
 * 打字机 CodeMirror 6 扩展（支持沉浸模式与普通编辑模式）
 * 功能：
 * 1. 光标行精准居中滚动（动态算入基于实际视口高度与偏移量的留白与标题高度，保持设定位置可达并稳定视口锚点）
 * 2. 焦点行高亮与非焦点行平滑淡化
 */
export function createTypewriterExtension(plugin: TypewriterExtensionPlugin): Extension {
	class TypewriterPlugin {
		decorations: DecorationSet;
		private isPointerDown = false;
		private isManualScrolling = false;
		private gestureScrolled = false;
		private hasInitialCentered = false;
		private preserveViewportUntilInput = false;
		private rafId: number | null = null;
		private viewportRestoreRafId: number | null = null;
		private frozenScrollTop: number | null = null;
		private suppressUnfocusedFreeze = false;
		private cachedHeaderOffset = 0;
		private hasMeasuredHeaderOffset = false;
		private lastMeasuredScrollerHeight = -1;
		private lastMeasuredScroller: HTMLElement | null = null;
		private lastDecoratedActiveLineFrom = -1;
		private pendingCenterAfterComposition = false;
		private pendingPositioningRefresh = false;
		private positioningKey = '';
		private wasActive = false;
		private lastHasFocus = false;
		private lastKeepVisualFocus = false;
		private activeFloatingOverlayEl: Element | null = null;
		private view: EditorView;
		private ownerDocument: Document;
		private ownerWindow: Window;
		private leafChangeEventRef: EventRef | null = null;
		private fileOpenEventRef: EventRef | null = null;
		private boundScrollTarget: HTMLElement | null = null;
		private lastManuscriptScroller: HTMLElement | null = null;

		constructor(view: EditorView) {
			this.view = view;
			this.ownerDocument = view.scrollDOM.ownerDocument;
			this.ownerWindow = this.ownerDocument.defaultView ?? window;
			this.syncDomState();
			this.wasActive = this.isTypewriterActive();
			this.lastHasFocus = Boolean(view.hasFocus);
			this.decorations = this.buildDecorations(view);

			this.syncScrollListeners();
			this.ownerWindow.addEventListener('blur', this.onWindowBlur);
			this.ownerDocument.addEventListener('pointerdown', this.onDocumentPointerDown, true);
			this.ownerDocument.addEventListener('focusin', this.onDocumentFocusIn);
			this.ownerDocument.addEventListener('focusout', this.onDocumentFocusOut);
			this.view.dom?.addEventListener?.('blur', this.onViewBlurCapture, true);
			this.ownerDocument.addEventListener('pointerup', this.onPointerUp);
			this.ownerDocument.addEventListener('mouseup', this.onPointerUp);
			this.ownerDocument.addEventListener('touchend', this.onPointerUp);
			this.ownerDocument.addEventListener('pointercancel', this.onPointerUp);
			this.ownerDocument.addEventListener('touchcancel', this.onPointerUp);

			if (plugin.app?.workspace) {
				this.leafChangeEventRef = plugin.app.workspace.on('active-leaf-change', (leaf) => {
					if (!this.isTypewriterActive()) return;
					const leafEl = this.view.dom?.closest?.('.workspace-leaf');
					if (leaf && leafEl && (leaf as unknown as { containerEl?: HTMLElement }).containerEl === leafEl) {
						this.releaseViewportFreeze();
						this.isManualScrolling = false;
						if (this.isEditorActiveAndFocused(this.view)) {
							this.suppressUnfocusedFreeze = false;
						}
						this.syncDomState();
						if (!this.preserveViewportUntilInput) this.scheduleCenter(this.view);
					} else {
						this.activeFloatingOverlayEl = null;
						this.syncVisualFocusClass(false);
					}
				});

				this.fileOpenEventRef = plugin.app.workspace.on('file-open', () => {
					if (!this.isTypewriterActive()) return;
					const leafEl = this.view.dom?.closest?.('.workspace-leaf');
					if (leafEl) {
						const mostRecentLeaf = plugin.app?.workspace?.getMostRecentLeaf?.() as unknown as { containerEl?: HTMLElement } | null;
						const isModActive = Boolean(leafEl.classList?.contains?.('mod-active'));
						if (mostRecentLeaf && !isModActive && mostRecentLeaf.containerEl !== leafEl) {
							return;
						}
					}
					this.releaseViewportFreeze();
					this.cancelPendingCenter();
					this.isManualScrolling = false;
					this.suppressUnfocusedFreeze = true;
					this.hasMeasuredHeaderOffset = false;
					this.syncDomState({ forceMeasureHeader: true });
				});
			}
		}

		private getActiveConfig(): { isActive: boolean; centerOffset: number; unfocusedOpacity: number } {
			const isImmersive = this.ownerDocument.body.classList.contains('wn-immersive-mode-active');
			if (isImmersive) {
				return {
					isActive: Boolean(plugin.settings.immersive?.typewriterEnabled),
					centerOffset: plugin.settings.immersive?.typewriterCenterOffset ?? 0,
					unfocusedOpacity: plugin.settings.immersive?.typewriterUnfocusedOpacity ?? 0.4
				};
			}
			return {
				isActive: Boolean(plugin.settings.editorTypewriter?.enabled),
				centerOffset: plugin.settings.editorTypewriter?.centerOffset ?? 0,
				unfocusedOpacity: plugin.settings.editorTypewriter?.unfocusedOpacity ?? 0.4
			};
		}

		private isTypewriterActive(): boolean {
			return this.getActiveConfig().isActive;
		}

		private getManuscriptScroller(): HTMLElement | null {
			const closest = this.view.dom?.closest?.('.wn-manuscript-scroller');
			return (closest as HTMLElement | null) ?? null;
		}

		private getScrollRoot(): HTMLElement | null {
			return this.getManuscriptScroller() ?? this.view.scrollDOM ?? null;
		}

		private getViewportHeight(scroller: HTMLElement | null): number {
			if (!scroller) return 0;
			if (scroller.clientHeight > 0) return scroller.clientHeight;
			const fallbackSelectors = ['.view-content', '.workspace-leaf-content', '.workspace-leaf'];
			for (const selector of fallbackSelectors) {
				const ancestor = scroller.closest?.<HTMLElement>(selector);
				if (ancestor && ancestor.clientHeight > 0) {
					return ancestor.clientHeight;
				}
			}
			return 0;
		}

		private getHeaderOffset(scroller: HTMLElement | null, sizer: HTMLElement | null): number {
			if (!scroller || !sizer || !this.view.contentDOM) return 0;
			if (
				typeof scroller.getBoundingClientRect !== 'function' ||
				typeof sizer.getBoundingClientRect !== 'function' ||
				typeof this.view.contentDOM.getBoundingClientRect !== 'function'
			) {
				return 0;
			}
			// 虚拟滚动已远离文档开头时，复用顶部实测缓存，避免把下方虚拟行误当成第 1 行。
			if (this.view.viewport && this.view.viewport.from > 0) {
				return this.cachedHeaderOffset;
			}
			const scrollerRect = scroller.getBoundingClientRect();
			const sizerRect = sizer.getBoundingClientRect();
			const contentRect = this.view.contentDOM.getBoundingClientRect();
			if (scrollerRect.height === 0 || (sizerRect.height === 0 && contentRect.height === 0)) {
				return this.cachedHeaderOffset;
			}
			const computedSizerTop = Number.parseFloat(
				this.ownerWindow.getComputedStyle?.(sizer)?.paddingTop ?? sizer.style?.paddingTop ?? '0'
			);
			const currentPaddingTop = Number.isFinite(computedSizerTop) ? computedSizerTop : 0;

			const firstLineEl = this.view.contentDOM.querySelector?.<HTMLElement>('.cm-line') ?? null;
			const firstLineRect = firstLineEl && typeof firstLineEl.getBoundingClientRect === 'function'
				? firstLineEl.getBoundingClientRect()
				: null;

			let targetTop: number;
			if (firstLineEl && firstLineRect && firstLineRect.height > 0) {
				const computedFirstLineTop = Number.parseFloat(
					this.ownerWindow.getComputedStyle?.(firstLineEl)?.paddingTop ?? firstLineEl.style?.paddingTop ?? '0'
				);
				const firstLinePaddingTop = Number.isFinite(computedFirstLineTop) ? computedFirstLineTop : 0;
				targetTop = firstLineRect.top + firstLinePaddingTop;
			} else {
				const computedContentTop = Number.parseFloat(
					this.ownerWindow.getComputedStyle?.(this.view.contentDOM)?.paddingTop ?? this.view.contentDOM.style?.paddingTop ?? '0'
				);
				const contentPaddingTop = Number.isFinite(computedContentTop) ? computedContentTop : 0;
				targetTop = contentRect.top + contentPaddingTop;
			}

			const rawOffset = (targetTop - scrollerRect.top) + (scroller.scrollTop ?? 0) - currentPaddingTop;
			if (!Number.isFinite(rawOffset) || rawOffset <= 0) return 0;
			const rounded = Math.round(rawOffset);
			this.cachedHeaderOffset = rounded;
			this.hasMeasuredHeaderOffset = true;
			this.lastMeasuredScrollerHeight = scroller.clientHeight;
			this.lastMeasuredScroller = scroller;
			return rounded;
		}

		private detachScrollListeners(target: HTMLElement | null): void {
			if (!target || typeof target.removeEventListener !== 'function') return;
			target.removeEventListener('pointerdown', this.onPointerDown);
			target.removeEventListener('mousedown', this.onPointerDown);
			target.removeEventListener('wheel', this.onWheel);
			target.removeEventListener('touchstart', this.onTouchStart);
			target.removeEventListener('touchmove', this.onTouchMove);
			target.removeEventListener('scroll', this.onScroll);
			target.removeEventListener('focusout', this.onFocusLoss);
			target.removeEventListener('focusin', this.onFocusIn);
		}

		private syncScrollListeners(): void {
			const target = this.getScrollRoot();
			if (target === this.boundScrollTarget) return;
			this.detachScrollListeners(this.boundScrollTarget);
			this.boundScrollTarget = target;
			if (target && typeof target.addEventListener === 'function') {
				target.addEventListener('pointerdown', this.onPointerDown);
				target.addEventListener('mousedown', this.onPointerDown);
				target.addEventListener('wheel', this.onWheel, { passive: true });
				target.addEventListener('touchstart', this.onTouchStart, { passive: true });
				target.addEventListener('touchmove', this.onTouchMove, { passive: true });
				target.addEventListener('scroll', this.onScroll, { passive: true });
				target.addEventListener('focusout', this.onFocusLoss);
				target.addEventListener('focusin', this.onFocusIn);
			}
		}

		private clearManuscriptScrollerPadding(scroller: HTMLElement | null): boolean {
			if (!scroller) return false;
			let changed = false;
			if (scroller.classList?.contains('wn-manuscript-typewriter-active')) {
				scroller.classList.remove('wn-manuscript-typewriter-active');
			}
			if (scroller.style?.getPropertyValue?.('--wn-manuscript-typewriter-padding-top')) {
				scroller.style.removeProperty('--wn-manuscript-typewriter-padding-top');
				changed = true;
			}
			if (scroller.style?.getPropertyValue?.('--wn-manuscript-typewriter-padding-bottom')) {
				scroller.style.removeProperty('--wn-manuscript-typewriter-padding-bottom');
				changed = true;
			}
			return changed;
		}

		private restoreSizerPadding(sizer: HTMLElement | null): boolean {
			const owned = sizer && sizerPadding.get(sizer);
			if (!sizer || !owned) return false;
			let changed = false;
			// 仅恢复本扩展接管且仍与最近设置值一致的留白，避免覆盖其他组件后续的修改。
			for (const [key, property, original, priority, applied, appliedPriority] of [
				['paddingTop', 'padding-top', owned.top, owned.topPriority, owned.appliedTop, owned.appliedTopPriority],
				['paddingBottom', 'padding-bottom', owned.bottom, owned.bottomPriority, owned.appliedBottom, owned.appliedBottomPriority]
			] as const) {
				if (key === 'paddingTop' && !owned.ownsTop) continue;
				const currentPriority = sizer.style?.getPropertyPriority?.(property) ?? '';
				if (sizer.style[key] !== applied || currentPriority !== appliedPriority) continue;
				if (original && typeof sizer.style.setProperty === 'function') {
					sizer.style.setProperty(property, original, priority);
				} else {
					sizer.style.removeProperty(property);
					sizer.style[key] = original;
				}
				changed = true;
			}
			sizerPadding.delete(sizer);
			return changed;
		}

		private syncDomState(options?: { forceMeasureHeader?: boolean }): { spacerChanged: boolean; positioningChanged: boolean } {
			if (!this.view.dom) return { spacerChanged: false, positioningChanged: false };
			this.syncScrollListeners();
			const manuscriptScroller = this.getManuscriptScroller();
			const scroller = manuscriptScroller ?? this.view.scrollDOM;
			// 全屏尺寸可能分多帧到达。留白与滚动必须在同一帧补偿，不能等全屏结束后再回滚。
			// 读取正文子元素可同时覆盖 sizer 留白与 Banner 页的 content 留白。
			const viewportAnchor = (this.preserveViewportUntilInput || this.isManualScrolling) && scroller && scroller.scrollTop > 0
				? this.view.contentDOM.firstElementChild : null;
			const anchorTop = viewportAnchor?.getBoundingClientRect().top;
			const config = this.getActiveConfig();
			if (!config.isActive) {
				this.syncVisualFocusClass(false);
			} else {
				this.syncVisualFocusClass(this.shouldKeepVisualFocus(this.view));
			}
			let spacerChanged = false;
			const centerOffset = Math.max(-30, Math.min(30, config.centerOffset));
			const nextPositioningKey = `${config.isActive}:${centerOffset}:${manuscriptScroller ? 'manuscript' : 'single'}`;
			const positioningChanged = this.positioningKey !== '' && this.positioningKey !== nextPositioningKey;
			this.positioningKey = nextPositioningKey;

			const sizer = (this.view.scrollDOM?.querySelector<HTMLElement>('.cm-sizer') ?? this.view.dom?.querySelector<HTMLElement>('.cm-sizer')) ?? null;
			const hasBanner = !manuscriptScroller && Boolean(this.view.dom.closest?.('.pixel-banner'));

			if (this.lastManuscriptScroller && this.lastManuscriptScroller !== manuscriptScroller) {
				if (this.clearManuscriptScrollerPadding(this.lastManuscriptScroller)) spacerChanged = true;
				this.lastManuscriptScroller = null;
			}

			if (manuscriptScroller) {
				this.lastManuscriptScroller = manuscriptScroller;
				this.view.dom.classList.remove('wn-typewriter-banner');
				this.view.dom.style.removeProperty('--wn-typewriter-content-base-top');
				this.view.dom.style.removeProperty('--wn-typewriter-banner-base-top');
				if (this.view.dom.style.getPropertyValue('--wn-typewriter-padding-top')) {
					this.view.dom.style.removeProperty('--wn-typewriter-padding-top');
					spacerChanged = true;
				}
				if (this.view.dom.style.getPropertyValue('--wn-typewriter-padding-bottom')) {
					this.view.dom.style.removeProperty('--wn-typewriter-padding-bottom');
					spacerChanged = true;
				}
				if (this.restoreSizerPadding(sizer)) spacerChanged = true;

				if (config.isActive) {
					if (!this.view.dom.classList.contains('wn-typewriter-active')) {
						this.view.dom.classList.add('wn-typewriter-active');
					}
					if (!this.view.dom.classList.contains('wn-typewriter-manuscript')) {
						this.view.dom.classList.add('wn-typewriter-manuscript');
					}
					const currentOpacity = this.view.dom.style.getPropertyValue('--wn-typewriter-opacity');
					const targetOpacity = String(config.unfocusedOpacity);
					if (currentOpacity !== targetOpacity) {
						this.view.dom.style.setProperty('--wn-typewriter-opacity', targetOpacity);
					}

					const viewportHeight = this.getViewportHeight(manuscriptScroller);
					if (viewportHeight > 0) {
						const targetCenterRatio = 0.5 + (centerOffset / 100);
						const topPadding = Math.round(viewportHeight * targetCenterRatio);
						const bottomPadding = Math.max(0, viewportHeight - topPadding);
						const targetTop = `${topPadding}px`;
						const targetBottom = `${bottomPadding}px`;

						manuscriptScroller.classList?.add('wn-manuscript-typewriter-active');
						if (manuscriptScroller.style?.getPropertyValue?.('--wn-manuscript-typewriter-padding-top') !== targetTop) {
							manuscriptScroller.style?.setProperty?.('--wn-manuscript-typewriter-padding-top', targetTop);
							spacerChanged = true;
						}
						if (manuscriptScroller.style?.getPropertyValue?.('--wn-manuscript-typewriter-padding-bottom') !== targetBottom) {
							manuscriptScroller.style?.setProperty?.('--wn-manuscript-typewriter-padding-bottom', targetBottom);
							spacerChanged = true;
						}
					}
				} else {
					this.view.dom.classList.remove('wn-typewriter-active');
					this.view.dom.classList.remove('wn-typewriter-manuscript');
					this.view.dom.style.removeProperty('--wn-typewriter-opacity');
					if (this.clearManuscriptScrollerPadding(manuscriptScroller)) spacerChanged = true;
				}

				if (spacerChanged && viewportAnchor && anchorTop !== undefined && scroller) {
					scroller.scrollTop += viewportAnchor.getBoundingClientRect().top - anchorTop;
				}
				return { spacerChanged, positioningChanged };
			}

			this.view.dom.classList.remove('wn-typewriter-manuscript');
			if (config.isActive) {
				if (!this.view.dom.classList.contains('wn-typewriter-active')) {
					this.view.dom.classList.add('wn-typewriter-active');
				}
				const currentOpacity = this.view.dom.style.getPropertyValue('--wn-typewriter-opacity');
				const targetOpacity = String(config.unfocusedOpacity);
				if (currentOpacity !== targetOpacity) {
					this.view.dom.style.setProperty('--wn-typewriter-opacity', targetOpacity);
				}

				const viewportHeight = this.getViewportHeight(scroller);
				if (viewportHeight > 0) {
					const targetCenterRatio = 0.5 + (centerOffset / 100);
					const targetCenterPx = Math.round(viewportHeight * targetCenterRatio);
					const shouldMeasureHeader = Boolean(
						!hasBanner && (
							options?.forceMeasureHeader ||
							positioningChanged ||
							!this.hasMeasuredHeaderOffset ||
							viewportHeight !== this.lastMeasuredScrollerHeight ||
							scroller !== this.lastMeasuredScroller
						)
					);
					const headerOffset = hasBanner
						? 0
						: (shouldMeasureHeader ? this.getHeaderOffset(scroller, sizer) : this.cachedHeaderOffset);
					if (!hasBanner && shouldMeasureHeader && (!this.view.viewport || this.view.viewport.from === 0)) {
						this.hasMeasuredHeaderOffset = true;
						this.lastMeasuredScrollerHeight = viewportHeight;
						this.lastMeasuredScroller = scroller;
					}
					const topPadding = Math.max(0, targetCenterPx - headerOffset);
					const bottomPadding = Math.max(0, viewportHeight - targetCenterPx);

					const currentTop = this.view.dom.style.getPropertyValue('--wn-typewriter-padding-top');
					const targetTop = `${topPadding}px`;
					if (currentTop !== targetTop) {
						this.view.dom.style.setProperty('--wn-typewriter-padding-top', targetTop);
						spacerChanged = true;
					}

					const currentBottom = this.view.dom.style.getPropertyValue('--wn-typewriter-padding-bottom');
					const targetBottom = `${bottomPadding}px`;
					if (currentBottom !== targetBottom) {
						this.view.dom.style.setProperty('--wn-typewriter-padding-bottom', targetBottom);
						spacerChanged = true;
					}

					if (sizer) {
						let owned = sizerPadding.get(sizer);
						const currentTop = sizer.style?.paddingTop ?? '';
						const currentTopPriority = sizer.style?.getPropertyPriority?.('padding-top') ?? '';
						const currentBottom = sizer.style?.paddingBottom ?? '';
						const currentBottomPriority = sizer.style?.getPropertyPriority?.('padding-bottom') ?? '';

						if (!owned) {
							owned = {
								top: currentTop, bottom: currentBottom,
								ownsTop: !hasBanner,
								topPriority: currentTopPriority, bottomPriority: currentBottomPriority,
								appliedTop: targetTop, appliedBottom: targetBottom,
								appliedTopPriority: '', appliedBottomPriority: ''
							};
							sizerPadding.set(sizer, owned);
						} else {
							if (currentTop !== owned.appliedTop || currentTopPriority !== owned.appliedTopPriority) {
								owned.top = currentTop;
								owned.topPriority = currentTopPriority;
							}
							if (currentBottom !== owned.appliedBottom || currentBottomPriority !== owned.appliedBottomPriority) {
								owned.bottom = currentBottom;
								owned.bottomPriority = currentBottomPriority;
							}
						}

						if (hasBanner) {
							if (owned.ownsTop && currentTop === owned.appliedTop && currentTopPriority === owned.appliedTopPriority) {
								if (owned.top) sizer.style.setProperty('padding-top', owned.top, owned.topPriority);
								else sizer.style.removeProperty('padding-top');
							}
							owned.ownsTop = false;
							// Banner 保留 sizer 的留白和 CSS 变量；打字机只补充正文内不足的空间。
							const contentBase = this.view.dom.style.getPropertyValue('--wn-typewriter-content-base-top')
								|| this.ownerWindow.getComputedStyle?.(this.view.contentDOM).paddingTop || '0px';
							this.view.dom.style.setProperty('--wn-typewriter-content-base-top', contentBase);
							this.view.dom.style.setProperty('--wn-typewriter-banner-base-top', sizer.style.paddingTop || '0px');
							this.view.dom.classList.add('wn-typewriter-banner');
						} else {
							owned.ownsTop = true;
							this.view.dom.classList.remove('wn-typewriter-banner');
							this.view.dom.style.removeProperty('--wn-typewriter-content-base-top');
							this.view.dom.style.removeProperty('--wn-typewriter-banner-base-top');
						}
						if (owned.ownsTop && (sizer.style?.paddingTop !== targetTop || currentTopPriority !== '')) {
							if (currentTopPriority !== '') {
								sizer.style?.removeProperty?.('padding-top');
							}
							if (typeof sizer.setCssStyles === 'function') {
								sizer.setCssStyles({ paddingTop: targetTop });
							} else if (typeof sizer.style?.setProperty === 'function') {
								sizer.style.setProperty('padding-top', targetTop);
							} else if (sizer.style) {
								Reflect.set(sizer.style, 'paddingTop', targetTop);
							}
							spacerChanged = true;
						}
						if (sizer.style?.paddingBottom !== targetBottom || currentBottomPriority !== '') {
							if (currentBottomPriority !== '') {
								sizer.style?.removeProperty?.('padding-bottom');
							}
							if (typeof sizer.setCssStyles === 'function') {
								sizer.setCssStyles({ paddingBottom: targetBottom });
							} else if (typeof sizer.style?.setProperty === 'function') {
								sizer.style.setProperty('padding-bottom', targetBottom);
							} else if (sizer.style) {
								Reflect.set(sizer.style, 'paddingBottom', targetBottom);
							}
							spacerChanged = true;
						}
						owned.appliedTop = targetTop;
						owned.appliedTopPriority = sizer.style?.getPropertyPriority?.('padding-top') ?? '';
						owned.appliedBottom = targetBottom;
						owned.appliedBottomPriority = sizer.style?.getPropertyPriority?.('padding-bottom') ?? '';
					}
				}
			} else {
				this.view.dom.classList.remove('wn-typewriter-banner');
				this.view.dom.style.removeProperty('--wn-typewriter-content-base-top');
				this.view.dom.style.removeProperty('--wn-typewriter-banner-base-top');
				if (this.view.dom.classList.contains('wn-typewriter-active')) {
					this.view.dom.classList.remove('wn-typewriter-active');
				}
				this.view.dom.style.removeProperty('--wn-typewriter-opacity');
				if (this.view.dom.style.getPropertyValue('--wn-typewriter-padding-top')) {
					this.view.dom.style.removeProperty('--wn-typewriter-padding-top');
					spacerChanged = true;
				}
				if (this.view.dom.style.getPropertyValue('--wn-typewriter-padding-bottom')) {
					this.view.dom.style.removeProperty('--wn-typewriter-padding-bottom');
					spacerChanged = true;
				}
				if (this.restoreSizerPadding(sizer)) {
					spacerChanged = true;
				}
			}

			if (spacerChanged && viewportAnchor && anchorTop !== undefined && scroller) {
				scroller.scrollTop += viewportAnchor.getBoundingClientRect().top - anchorTop;
			}
			return { spacerChanged, positioningChanged };
		}

		private onWheel = (): void => {
			this.releaseViewportFreeze();
			this.isManualScrolling = true;
			this.gestureScrolled = true;
			this.cancelPendingCenter();
		};

		private onTouchStart = (): void => {
			this.releaseViewportFreeze();
			this.isPointerDown = true;
			this.gestureScrolled = false;
			this.cancelPendingCenter();
		};

		private onTouchMove = (): void => {
			this.releaseViewportFreeze();
			this.isManualScrolling = true;
			this.gestureScrolled = true;
			this.cancelPendingCenter();
		};

		private isHeaderOrMetadataElement = (el: Element | null): boolean => {
			if (!el) return false;
			return Boolean(el.closest?.('.inline-title, .metadata-container, .metadata-properties'));
		};

		private isFloatingOverlayElement = (el: Element | null): boolean => {
			if (!el) return false;
			return Boolean(el.closest?.(FLOATING_OVERLAY_SELECTOR));
		};

		private canKeepVisualFocusContext(view: EditorView): boolean {
			if (!this.isTypewriterActive()) return false;
			if (this.ownerDocument.hasFocus?.() === false) return false;
			if (this.isModalOpen()) return false;
			const leafEl = view.dom?.closest?.('.workspace-leaf');
			if (leafEl && !leafEl.classList?.contains?.('mod-active')) {
				return false;
			}
			return true;
		}

		private isFloatingOverlayHoldValid(): boolean {
			if (this.activeFloatingOverlayEl && this.activeFloatingOverlayEl.isConnected === false) {
				this.activeFloatingOverlayEl = null;
			}
			return Boolean(this.activeFloatingOverlayEl);
		}

		private shouldKeepVisualFocus(view: EditorView, target?: Element | null): boolean {
			if (!this.canKeepVisualFocusContext(view)) return false;
			const candidate = target ?? (this.ownerDocument.activeElement ?? null);
			if (this.isFloatingOverlayElement(candidate)) {
				return true;
			}
			if (target === undefined || target === null) {
				return this.isFloatingOverlayHoldValid();
			}
			return false;
		}

		private syncVisualFocusClass(keep: boolean): void {
			if (!this.view.dom?.classList) return;
			if (keep) {
				this.view.dom.classList.add('wn-typewriter-keep-focus');
			} else {
				this.view.dom.classList.remove('wn-typewriter-keep-focus');
			}
		}

		private onDocumentPointerDown = (evt?: Event): void => {
			const target = (evt?.target ?? null) as Element | null;
			const overlay = target?.closest?.(FLOATING_OVERLAY_SELECTOR) ?? null;
			if (overlay) {
				const hadVisualFocus = Boolean(
					this.view.hasFocus ||
					this.lastKeepVisualFocus ||
					this.view.dom?.classList?.contains?.('wn-typewriter-keep-focus')
				);
				if (this.canKeepVisualFocusContext(this.view) && hadVisualFocus) {
					this.activeFloatingOverlayEl = overlay;
					this.syncVisualFocusClass(true);
				}
				return;
			}
			this.activeFloatingOverlayEl = null;
			if (!this.view.hasFocus) {
				this.syncVisualFocusClass(false);
			}
		};

		private onViewBlurCapture = (evt?: Event): void => {
			const related = ((evt as FocusEvent | undefined)?.relatedTarget ?? null) as Element | null;
			const overlay = related?.closest?.(FLOATING_OVERLAY_SELECTOR) ?? null;
			if (overlay && this.canKeepVisualFocusContext(this.view)) {
				this.activeFloatingOverlayEl = overlay;
				this.syncVisualFocusClass(true);
			}
		};

		private onDocumentFocusIn = (evt?: Event): void => {
			const target = ((evt as FocusEvent | undefined)?.target ?? this.ownerDocument.activeElement ?? null) as Element | null;
			this.activeFloatingOverlayEl = null;
			if (this.isFloatingOverlayElement(target)) {
				this.syncVisualFocusClass(this.shouldKeepVisualFocus(this.view, target));
				return;
			}
			this.syncVisualFocusClass(false);
		};

		private onDocumentFocusOut = (evt?: Event): void => {
			const focusEvt = evt as FocusEvent | undefined;
			const target = (focusEvt?.target ?? null) as Element | null;
			const related = (focusEvt?.relatedTarget ?? null) as Element | null;
			if (related && !this.isFloatingOverlayElement(related)) {
				this.activeFloatingOverlayEl = null;
				this.syncVisualFocusClass(false);
				return;
			}
			if (this.isFloatingOverlayElement(target) && !related && !this.isFloatingOverlayHoldValid()) {
				this.activeFloatingOverlayEl = null;
				this.syncVisualFocusClass(false);
			}
		};

		private isDocumentSearchElement = (el: Element | null): boolean => {
			if (!el) return false;
			return Boolean(el.closest?.('.document-search-container, .document-search, .cm-search'));
		};

		private isDocumentSearchFocused = (target?: Element | null): boolean => {
			const activeEl = target ?? (this.ownerDocument ? this.ownerDocument.activeElement : null);
			if (!this.isDocumentSearchElement(activeEl)) return false;
			const leafEl = this.view.dom?.closest?.('.workspace-leaf');
			if (leafEl && activeEl) {
				return typeof leafEl.contains === 'function' ? leafEl.contains(activeEl) : true;
			}
			const viewContainer = this.view.dom?.closest?.('.view-content, .markdown-source-view');
			if (viewContainer && activeEl) {
				return typeof viewContainer.contains === 'function' ? viewContainer.contains(activeEl) : true;
			}
			return true;
		};

		private isAdvancedSearchOpen(): boolean {
			return Boolean(this.ownerDocument.body?.querySelector?.('.wn-advanced-search-modal'));
		}

		private isSearchNavigationActive(target?: Element | null): boolean {
			return this.isDocumentSearchFocused(target) || this.isAdvancedSearchOpen();
		}

		private isScrollbarTarget(evt?: Event): boolean {
			if (!evt) return false;
			const scroller = this.getScrollRoot();
			if (!scroller || typeof scroller.getBoundingClientRect !== 'function') return false;
			if (evt.target && evt.target !== scroller) return false;
			const mouseEvt = evt as { clientX?: unknown; clientY?: unknown; button?: unknown };
			if (typeof mouseEvt.button === 'number' && mouseEvt.button !== 0) return false;
			if (typeof mouseEvt.clientX !== 'number' || typeof mouseEvt.clientY !== 'number') return false;
			const rect = scroller.getBoundingClientRect();
			// 确定右侧垂直滚动条的起始横坐标：优先依据真实 clientWidth，无内嵌滚动条时以右侧边缘区域判定
			const scrollbarLeftEdge = typeof scroller.clientWidth === 'number' && scroller.clientWidth > 0 && scroller.clientWidth < rect.width
				? rect.left + scroller.clientWidth - 2
				: rect.right - 16;
			const isRightScrollbar = mouseEvt.clientX >= scrollbarLeftEdge && mouseEvt.clientX <= rect.right + 5;
			const isWithinVertical = mouseEvt.clientY >= rect.top && mouseEvt.clientY <= rect.bottom;
			return isRightScrollbar && isWithinVertical;
		}

		private onPointerDown = (evt?: Event): void => {
			const target = (evt?.target ?? null) as HTMLElement | null;
			if (this.isHeaderOrMetadataElement(target)) {
				this.cancelPendingCenter();
				return;
			}
			// 检查是否点击或拖拽右侧原生滚动条
			if (this.isScrollbarTarget(evt)) {
				this.releaseViewportFreeze();
				this.isPointerDown = true;
				this.isManualScrolling = true;
				this.gestureScrolled = true;
				this.cancelPendingCenter();
				return;
			}

			const manuscriptScroller = this.getManuscriptScroller();
			if (manuscriptScroller && target) {
				const insideView = typeof this.view.dom?.contains === 'function' ? this.view.dom.contains(target) : true;
				if (!insideView) {
					this.releaseViewportFreeze();
					this.isPointerDown = false;
					this.gestureScrolled = true;
					this.cancelPendingCenter();
					return;
				}
			}

			this.releaseViewportFreeze();
			this.isPointerDown = true;
			this.gestureScrolled = false;
			this.cancelPendingCenter();
		};

		private onScroll = (): void => {
			if (this.isSearchNavigationActive()) {
				this.releaseViewportFreeze();
				this.isManualScrolling = false;
				return;
			}
			if (this.isManualScrolling || this.isPointerDown) {
				this.releaseViewportFreeze();
				return;
			}
			if (this.frozenScrollTop !== null) {
				this.restoreFrozenViewport();
				return;
			}
			// 只有明确的滚轮 (wheel) 或触控滑动 (touchmove) 才属于用户手势滚动；
			// 指针按下或点击获得焦点时触发的轻微滚动不阻断居中调度
		};

		private onPointerUp = (): void => {
			if (this.view.hasFocus && this.activeFloatingOverlayEl) {
				this.activeFloatingOverlayEl = null;
				this.syncVisualFocusClass(false);
			}
			const wasPointerDown = this.isPointerDown;
			this.isPointerDown = false;

			if (!wasPointerDown) return;

			if (this.gestureScrolled) {
				return;
			}

			const activeEl = this.ownerDocument.activeElement;
			if (this.isHeaderOrMetadataElement(activeEl)) {
				return;
			}

			if (this.view.state.selection.main.empty && this.isTypewriterActive()) {
				this.preserveViewportUntilInput = false;
				this.suppressUnfocusedFreeze = false;
				this.releaseViewportFreeze();
				this.isManualScrolling = false;
				this.scheduleCenter(this.view);
			}
		};

		private onWindowBlur = (): void => {
			this.isPointerDown = false;
			this.activeFloatingOverlayEl = null;
			this.onFocusLoss(undefined, true);
		};

		private onFocusLoss = (evt?: FocusEvent, forceClearVisualFocus = false): void => {
			if (forceClearVisualFocus) {
				this.activeFloatingOverlayEl = null;
			}
			const related = (evt?.relatedTarget ?? null) as Element | null;
			const keepVisualFocus = !forceClearVisualFocus && this.shouldKeepVisualFocus(this.view, related);
			this.syncVisualFocusClass(keepVisualFocus);
			if (this.preserveViewportUntilInput) {
				this.releaseViewportFreeze();
				this.cancelPendingCenter();
				return;
			}
			if (this.suppressUnfocusedFreeze) {
				this.releaseViewportFreeze();
				this.cancelPendingCenter();
				return;
			}
			const scroller = this.getScrollRoot();
			if (!this.isTypewriterActive() || !scroller) return;
			if (this.isSearchNavigationActive(related)) return;
			if (this.isManualScrolling || this.isPointerDown) return;
			if (this.frozenScrollTop === null) {
				this.frozenScrollTop = scroller.scrollTop;
			}
			this.cancelPendingCenter();
			this.scheduleFrozenViewportRestore();
		};

		private onFocusIn = (evt?: FocusEvent): void => {
			this.activeFloatingOverlayEl = null;
			if (!this.isTypewriterActive()) return;
			const target = (evt?.target ?? this.ownerDocument.activeElement) as HTMLElement | null;
			if (this.isHeaderOrMetadataElement(target)) {
				this.cancelPendingCenter();
				return;
			}
			this.pendingPositioningRefresh = false;
			this.suppressUnfocusedFreeze = false;
			this.releaseViewportFreeze();
			this.hasInitialCentered = true;
			this.syncDomState();
			if (this.isManualScrolling || this.isPointerDown) {
				this.cancelPendingCenter();
				return;
			}
			this.isManualScrolling = false;
			if (!this.preserveViewportUntilInput) this.scheduleCenter(this.view);
		};

		private restoreFrozenViewport(): void {
			if (!this.isTypewriterActive()) {
				this.releaseViewportFreeze();
				return;
			}
			const scroller = this.getScrollRoot();
			if (this.frozenScrollTop === null || !scroller) return;
			if (Math.abs(scroller.scrollTop - this.frozenScrollTop) > 0.5) {
				scroller.scrollTop = this.frozenScrollTop;
			}
		}

		private scheduleFrozenViewportRestore(): void {
			if (this.viewportRestoreRafId !== null) {
				this.ownerWindow.cancelAnimationFrame(this.viewportRestoreRafId);
			}
			this.viewportRestoreRafId = this.ownerWindow.requestAnimationFrame(() => {
				this.viewportRestoreRafId = null;
				this.restoreFrozenViewport();
			});
		}

		private releaseViewportFreeze(): void {
			this.frozenScrollTop = null;
			if (this.viewportRestoreRafId !== null) {
				this.ownerWindow.cancelAnimationFrame(this.viewportRestoreRafId);
				this.viewportRestoreRafId = null;
			}
		}

		private isModalOpen(): boolean {
			const body = this.ownerDocument.body;
			if (!body) return false;
			const children = body.children;
			if (children && typeof children.length === 'number') {
				for (let i = 0; i < children.length; i++) {
					const cl = children[i].classList;
					if (!cl) continue;
					if (
						cl.contains('modal-container') ||
						cl.contains('modal-bg') ||
						cl.contains('vertical-tabs-container') ||
						(cl.contains('modal') && cl.contains('mod-settings'))
					) {
						return true;
					}
				}
				return false;
			}
			return Boolean(
				body.querySelector?.(
					'.modal-container, .modal.mod-settings, .vertical-tabs-container, .modal-bg'
				)
			);
		}

		private isEditorActiveAndFocused(view: EditorView): boolean {
			// Obsidian 1.13 可在独立窗口中打开设置。必须先检查所属窗口是否获焦
			if (this.ownerDocument.hasFocus?.() === false) {
				return false;
			}
			// 1. 模态弹窗（设置、搜索等）处于打开状态时，禁止任何打字机居中滚动
			if (this.isModalOpen()) {
				return false;
			}
			// 2. 焦点位于文档标题 (.inline-title) 或属性区 (.metadata-container) 时，禁止打字机正文定位
			const activeEl = this.ownerDocument.activeElement;
			if (this.isHeaderOrMetadataElement(activeEl)) {
				return false;
			}
			// 3. 检查编辑器正文是否真正获得焦点 (view.hasFocus 或焦点位于正文容器内)
			const hasDomFocus = Boolean(view.hasFocus || (activeEl && view.dom.contains(activeEl)));
			if (!hasDomFocus) {
				return false;
			}
			// 4. 所属 workspace-leaf 检查：如果属于某个叶子，且该叶子包含当前焦点或为 active
			const leafEl = view.dom?.closest?.('.workspace-leaf');
			if (leafEl) {
				const isModActive = Boolean(leafEl.classList?.contains?.('mod-active'));
				const leafContainsFocus = Boolean(activeEl && typeof leafEl.contains === 'function' && leafEl.contains(activeEl));
				if (!isModActive && !leafContainsFocus) {
					return false;
				}
			}
			return true;
		}

		private cancelPendingCenter(): void {
			if (this.rafId !== null) {
				this.ownerWindow.cancelAnimationFrame(this.rafId);
				this.rafId = null;
			}
		}

		private scheduleCenter(view: EditorView): void {
			this.cancelPendingCenter();
			this.rafId = this.ownerWindow.requestAnimationFrame(() => {
				this.rafId = null;
				this.centerCursorLine(view);
			});
		}

		destroy() {
			this.cancelPendingCenter();
			this.releaseViewportFreeze();
			if (this.leafChangeEventRef && plugin.app?.workspace) {
				plugin.app.workspace.offref(this.leafChangeEventRef);
				this.leafChangeEventRef = null;
			}
			if (this.fileOpenEventRef && plugin.app?.workspace) {
				plugin.app.workspace.offref(this.fileOpenEventRef);
				this.fileOpenEventRef = null;
			}
			// 与稳定的 Typewriter Mode 生命周期保持一致：销毁扩展实例时不重置
			// 布局留白。设置窗口和工作区焦点变化可能触发实例销毁，清除留白
			// 会让仍显示在后台的正文立即上跳。仅在功能明确关闭时由
			// syncDomState() 的 inactive 分支移除类名和内联变量。
			this.detachScrollListeners(this.boundScrollTarget);
			this.boundScrollTarget = null;
			this.lastManuscriptScroller = null;
			this.ownerWindow.removeEventListener('blur', this.onWindowBlur);
			this.ownerDocument.removeEventListener('pointerdown', this.onDocumentPointerDown, true);
			this.ownerDocument.removeEventListener('focusin', this.onDocumentFocusIn);
			this.ownerDocument.removeEventListener('focusout', this.onDocumentFocusOut);
			this.view.dom?.removeEventListener?.('blur', this.onViewBlurCapture, true);
			this.ownerDocument.removeEventListener('pointerup', this.onPointerUp);
			this.ownerDocument.removeEventListener('mouseup', this.onPointerUp);
			this.ownerDocument.removeEventListener('touchend', this.onPointerUp);
			this.ownerDocument.removeEventListener('pointercancel', this.onPointerUp);
			this.ownerDocument.removeEventListener('touchcancel', this.onPointerUp);
		}

		update(update: ViewUpdate) {
			const hasPreserveEffect = update.transactions?.some(transaction =>
				transaction.effects?.some(effect => effect.is(preserveTypewriterViewport))
			);
			if (hasPreserveEffect) {
				this.preserveViewportUntilInput = true;
				this.hasInitialCentered = true;
				this.pendingPositioningRefresh = false;
				this.cancelPendingCenter();
				this.releaseViewportFreeze();
			}
			// 仅在当前模式下打字机功能开启时生效；已清理完毕的关闭态直接早退
			if (!this.isTypewriterActive()) {
				if (!this.wasActive && this.decorations === Decoration.none) {
					return;
				}
				this.activeFloatingOverlayEl = null;
				const { positioningChanged } = this.syncDomState();
				this.wasActive = false;
				this.decorations = Decoration.none;
				this.lastDecoratedActiveLineFrom = -1;
				if (positioningChanged && !hasPreserveEffect) this.preserveViewportUntilInput = false;
				this.hasInitialCentered = false;
				this.pendingPositioningRefresh = false;
				this.pendingCenterAfterComposition = false;
				this.cancelPendingCenter();
				this.releaseViewportFreeze();
				return;
			}
			const wasPreviouslyActive = this.wasActive;
			const shouldForceMeasure = Boolean(
				!wasPreviouslyActive ||
				update.geometryChanged ||
				update.viewportChanged ||
				update.focusChanged
			);
			const { spacerChanged, positioningChanged } = this.syncDomState({ forceMeasureHeader: shouldForceMeasure });
			this.wasActive = true;
			const hasFocus = Boolean(update.view.hasFocus);
			const keepVisualFocus = this.shouldKeepVisualFocus(update.view);
			this.syncVisualFocusClass(keepVisualFocus);
			const focusChanged = Boolean(update.focusChanged) || hasFocus !== this.lastHasFocus || keepVisualFocus !== this.lastKeepVisualFocus;
			this.lastHasFocus = hasFocus;
			this.lastKeepVisualFocus = keepVisualFocus;
			if (
				!wasPreviouslyActive ||
				positioningChanged ||
				update.docChanged ||
				update.viewportChanged ||
				update.selectionSet ||
				focusChanged
			) {
				const canReuseDecorations = Boolean(
					wasPreviouslyActive &&
					!positioningChanged &&
					!update.viewportChanged &&
					!focusChanged &&
					this.decorations !== Decoration.none
				);
				if (canReuseDecorations && !update.docChanged && update.selectionSet) {
					const activeLineFrom = update.state.doc.lineAt(update.state.selection.main.head).from;
					if (activeLineFrom !== this.lastDecoratedActiveLineFrom) {
						this.decorations = this.buildDecorations(update.view);
					}
				} else if (
					canReuseDecorations &&
					update.docChanged &&
					update.changes &&
					update.startState &&
					update.startState.doc.lines === update.state.doc.lines &&
					update.state.doc.lineAt(update.state.selection.main.head).number === update.startState.doc.lineAt(update.startState.selection.main.head).number
				) {
					this.decorations = this.decorations.map(update.changes);
					this.lastDecoratedActiveLineFrom = update.state.doc.lineAt(update.state.selection.main.head).from;
				} else {
					this.decorations = this.buildDecorations(update.view);
				}
			}
			if (this.preserveViewportUntilInput) {
				this.pendingPositioningRefresh = false;
				this.cancelPendingCenter();
				this.releaseViewportFreeze();
				if (!hasAllowedUserEvent(update)) return;
				this.preserveViewportUntilInput = false;
			}
			const editorActiveAndFocused = this.isEditorActiveAndFocused(update.view);
			const isSearchNavigation = this.isSearchNavigationActive();
			if (positioningChanged || isSearchNavigation) {
				this.pendingPositioningRefresh = positioningChanged;
				this.releaseViewportFreeze();
				if (isSearchNavigation) {
					this.isManualScrolling = false;
				}
			} else if (this.isManualScrolling || this.isPointerDown) {
				this.releaseViewportFreeze();
			} else {
				const scroller = this.getScrollRoot();
				if (
					this.frozenScrollTop === null &&
					!this.suppressUnfocusedFreeze &&
					scroller &&
					!editorActiveAndFocused
				) {
					this.frozenScrollTop = scroller.scrollTop;
				}
				this.restoreFrozenViewport();
			}

			// 当前指针/触摸手势仍处于按住状态时，跳过自动居中
			// 必须在 isEditorActiveAndFocused 检查之前执行：从其他面板（如沉浸章节列表、侧栏）点击回编辑区时，
			// 在 pointerdown 事务发生的瞬间，Obsidian 尚未完成将本叶子置为 mod-active 的状态切换。
			if (this.isPointerDown) {
				return;
			}

			// 如果编辑器不在活动面板（如切换到侧栏）、失去焦点或有模态弹窗打开，
			// 只取消尚未执行的定位，不在失焦过程中主动写入 scrollTop。
			if (!editorActiveAndFocused) {
				this.cancelPendingCenter();
				return;
			}

			if (this.pendingPositioningRefresh) {
				this.pendingPositioningRefresh = false;
				this.isManualScrolling = false;
				this.hasInitialCentered = true;
				this.scheduleCenter(update.view);
				return;
			}

			// 借鉴 typewriter-mode：检查事务中是否有明确允许的用户交互事件（输入、删除、键盘光标导航）
			const isAllowedUserEvent = hasAllowedUserEvent(update);

			// 用户明确输入或移动光标时，结束手动滚动浏览状态，恢复打字机跟随
			if (isAllowedUserEvent) {
				this.suppressUnfocusedFreeze = false;
				this.releaseViewportFreeze();
				this.isManualScrolling = false;
			}

			// 如果用户正在手动滚动浏览，跳过自动居中
			if (this.isManualScrolling) {
				return;
			}

			// 如果处于文本选中状态（非单点光标），跳过自动居中以保障选中精准度
			if (!update.state.selection.main.empty) {
				return;
			}

			// 刚进入打字机模式时的初始化定位（仅限活动且获焦的叶子节点）
			if (!this.hasInitialCentered) {
				this.hasInitialCentered = true;
				if (update.view.composing) {
					this.pendingCenterAfterComposition = true;
					return;
				}
				this.scheduleCenter(update.view);
				return;
			}

			// 仅在明确的用户输入或键盘光标移动操作时，恢复跟随并触发居中滚动
			// 排除失焦、切换面板、打开设置等非用户输入事务
			if (isAllowedUserEvent) {
				if (update.view.composing) {
					this.pendingCenterAfterComposition = true;
					return;
				}
				this.pendingCenterAfterComposition = false;
				this.scheduleCenter(update.view);
				return;
			}

			if (!update.view.composing && this.pendingCenterAfterComposition) {
				this.pendingCenterAfterComposition = false;
				this.scheduleCenter(update.view);
				return;
			}

			// 视口几何尺寸或留白变化（如分屏调整）：仅在处于获焦活动叶子中重定位视口锚点
			if (update.geometryChanged || spacerChanged) {
				if (update.view.composing) {
					this.pendingCenterAfterComposition = true;
					return;
				}
				this.scheduleCenter(update.view);
			}
		}

		public handleCompositionEnd(view: EditorView): void {
			if (!this.pendingCenterAfterComposition) return;
			this.pendingCenterAfterComposition = false;
			if (!this.isTypewriterActive() || this.preserveViewportUntilInput || this.isManualScrolling || this.isPointerDown) return;
			this.scheduleCenter(view);
		}

		private centerCursorLine(view: EditorView) {
			if (this.preserveViewportUntilInput) return;
			const config = this.getActiveConfig();
			if (!config.isActive) return;
			if (this.frozenScrollTop !== null) return;
			if (!this.isEditorActiveAndFocused(view)) return;
			if (this.isManualScrolling || this.isPointerDown || !view.state.selection.main.empty) return;
			if (view.composing) {
				this.pendingCenterAfterComposition = true;
				return;
			}

			const head = view.state.selection.main.head;
			const manuscriptScroller = this.getManuscriptScroller();
			if (manuscriptScroller) {
				if (manuscriptScroller.clientHeight === 0) return;
				if (!this.hasMeasuredHeaderOffset || manuscriptScroller.clientHeight !== this.lastMeasuredScrollerHeight || manuscriptScroller !== this.lastMeasuredScroller) {
					this.syncDomState({ forceMeasureHeader: true });
				}

				const centerOffset = Math.max(-30, Math.min(30, config.centerOffset));
				const targetCenterPx = Math.round(manuscriptScroller.clientHeight * (0.5 + (centerOffset / 100)));
				const scrollerRect = manuscriptScroller.getBoundingClientRect();
				const coords = view.coordsAtPos?.(head) ?? null;
				let caretCenterInViewport: number | null = null;
				if (coords && (coords.bottom > coords.top || coords.top !== 0 || coords.bottom !== 0)) {
					caretCenterInViewport = (coords.top + coords.bottom) / 2;
				} else if (view.lineBlockAt && view.contentDOM) {
					const contentRect = view.contentDOM.getBoundingClientRect();
					if (contentRect.width !== 0 || contentRect.height !== 0) {
						const block = view.lineBlockAt(head);
						if (block.height > 0) {
							caretCenterInViewport = contentRect.top + block.top + (block.height / 2);
						}
					}
				}
				if (caretCenterInViewport === null) return;

				const delta = (caretCenterInViewport - scrollerRect.top) - targetCenterPx;
				if (Math.abs(delta) > 0.5) {
					const nextTop = Math.max(0, manuscriptScroller.scrollTop + delta);
					if (typeof manuscriptScroller.scrollTo === 'function') {
						manuscriptScroller.scrollTo({ top: nextTop, behavior: 'auto' });
					} else {
						manuscriptScroller.scrollTop = nextTop;
					}
				}
				(view as { requestMeasure?: () => void }).requestMeasure?.();
				return;
			}

			const scroller = view.scrollDOM;
			if (!scroller || scroller.clientHeight === 0) return;

			if (!this.hasMeasuredHeaderOffset || scroller.clientHeight !== this.lastMeasuredScrollerHeight || scroller !== this.lastMeasuredScroller) {
				this.syncDomState({ forceMeasureHeader: true });
			}

			const centerOffset = Math.max(-30, Math.min(30, config.centerOffset));
			const targetCenterPx = Math.round(scroller.clientHeight * (0.5 + (centerOffset / 100)));

			// 派发 CodeMirror 的 scrollIntoView effect，保证视口虚拟行与滚动锚点完全同步
			const scrollTopBeforeDispatch = scroller.scrollTop;
			const effect = EditorView.scrollIntoView(head, {
				y: 'start',
				yMargin: targetCenterPx
			});
			view.dispatch({ effects: effect });

			// CodeMirror 的 scrollIntoView effect 会延迟到下一测量帧才写入 scrollTop；
			// 若尚未同步滚动（真实浏览器场景），在当前帧 Paint 前直接补齐滚动位移，消除换行 1 帧跳屏。
			if (scroller.scrollTop === scrollTopBeforeDispatch && typeof scroller.getBoundingClientRect === 'function') {
				const coords = view.coordsAtPos?.(head) ?? null;
				if (coords && (coords.bottom > coords.top || coords.top !== 0 || coords.bottom !== 0)) {
					const scrollerRect = scroller.getBoundingClientRect();
					const delta = (coords.top - scrollerRect.top) - targetCenterPx;
					if (Math.abs(delta) > 0.5) {
						scroller.scrollTop = Math.max(0, scroller.scrollTop + delta);
					}
				}
			}
		}

		private buildDecorations(view: EditorView): DecorationSet {
			if (!this.isTypewriterActive() || (!view.hasFocus && !this.shouldKeepVisualFocus(view))) {
				this.lastDecoratedActiveLineFrom = -1;
				return Decoration.none;
			}

			const builder = new RangeSetBuilder<Decoration>();
			const head = view.state.selection.main.head;
			const activeLinePos = view.state.doc.lineAt(head).from;
			this.lastDecoratedActiveLineFrom = activeLinePos;

			for (const { from, to } of view.visibleRanges) {
				for (let pos = from; pos <= to; ) {
					const line = view.state.doc.lineAt(pos);
					if (line.from === activeLinePos) {
						builder.add(line.from, line.from, Decoration.line({ attributes: { class: 'wn-typewriter-current-line' } }));
					} else {
						builder.add(line.from, line.from, Decoration.line({ attributes: { class: 'wn-typewriter-dimmed-line' } }));
					}
					pos = line.to + 1;
				}
			}
			return builder.finish();
		}
	}

	return ViewPlugin.fromClass(TypewriterPlugin, {
		decorations: (v: TypewriterPlugin) => v.decorations,
		eventHandlers: {
			compositionend(_event, view) {
				this.handleCompositionEnd(view);
			}
		},
		// Native scrollPastEnd writes an inline content attribute. Override it through
		// the public facet while rehosted; normal editors keep their native setting.
		provide: () => Prec.highest(EditorView.contentAttributes.of(view =>
			view.dom.closest('.wn-manuscript-scroller') ? { style: 'padding-bottom: 0px' } : null
		))
	});
}
