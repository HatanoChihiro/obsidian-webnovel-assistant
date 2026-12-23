import { editorInfoField, type App, type TFile } from 'obsidian';
import { Prec, StateEffect, type Extension } from '@codemirror/state';
import { ViewPlugin, Decoration, EditorView, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import type { ChapterReferenceItem, ReferenceCluster } from '../types/reference';
import {
	compileReferencePlan,
	matchCompiledChapterReferencesInDoc,
	type CompiledReferencePlan
} from '../services/ChapterReferenceService';
import { ChapterReferencePopover } from '../ui/ChapterReferencePopover';
import { LoreHoverPopover } from '../ui/LoreHoverPopover';
import { isMobile, isLorePopoverEnabled, resolveHoverCardDelay } from '../utils/platform';

export const forceReferenceUpdate = StateEffect.define<null>();
const debouncedReferenceUpdate = StateEffect.define<null>();
const REFERENCE_DOC_CHANGE_DEBOUNCE_MS = 180;

export function buildChapterReferenceExtension(app: App, plugin: WebNovelAssistantPlugin): Extension {
	const referencePlugin = ViewPlugin.fromClass(class {
		decorations: DecorationSet = Decoration.none;
		private clusters: ReferenceCluster[] = [];
		private items: ChapterReferenceItem[] | null = null;
		private quotePlan: CompiledReferencePlan | null = null;
		private lastDoc: EditorView['state']['doc'] | null = null;
		private visibleKey = '';
		private file: TFile | null = null;
		private path = '';
		private request = 0;
		private pending = false;
		private destroyed = false;
		private unsubscribe: (() => void) | null = null;
		private popover: ChapterReferencePopover | null = null;
		private target: HTMLElement | null = null;
		private activeStarWrites = 0;
		private hasCompletedStarWrite = false;
		private deferredRefresh = false;
		private refreshMicrotaskQueued = false;
		private touch: { x: number; y: number; time: number } | null = null;
		private suppressClickUntil = 0;
		private debounceTimer: number | null = null;
		private ownerWindow: Window | null;
		private pendingUpdateAfterComposition = false;

		constructor(private view: EditorView) {
			this.ownerWindow = view.dom?.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
			this.unsubscribe = plugin.chapterReferenceService.onRefresh(() => {
				if (this.destroyed) return;
				if (this.shouldDeferRefresh()) {
					this.deferredRefresh = true;
					return;
				}
				view.dispatch({ effects: forceReferenceUpdate.of(null) });
			});
			this.render(view, true);
		}
		private clearDebounce(): void {
			if (this.debounceTimer !== null) {
				this.ownerWindow?.clearTimeout(this.debounceTimer);
				this.debounceTimer = null;
			}
		}
		private shouldDeferRefresh(): boolean {
			return Boolean(
				this.popover &&
				(this.activeStarWrites > 0 || this.hasCompletedStarWrite) &&
				plugin.chapterReferenceService.isAnyReferenceEnabled()
			);
		}
		private scheduleDeferredRefresh(): void {
			if (this.refreshMicrotaskQueued || this.destroyed) return;
			this.refreshMicrotaskQueued = true;
			queueMicrotask(() => {
				this.refreshMicrotaskQueued = false;
				if (this.destroyed) return;
				if (this.shouldDeferRefresh()) {
					this.deferredRefresh = true;
					return;
				}
				if (this.view.composing) {
					this.pendingUpdateAfterComposition = true;
					return;
				}
				this.view.dispatch({ effects: forceReferenceUpdate.of(null) });
			});
		}
		private getFile(view: EditorView): TFile | null {
			return view.state.field(editorInfoField, false)?.file ?? null;
		}
		update(update: ViewUpdate): void {
			const force = update.transactions.some(transaction => transaction.effects.some(effect => effect.is(forceReferenceUpdate)));
			const debounced = update.transactions.some(transaction => transaction.effects.some(effect => effect.is(debouncedReferenceUpdate)));
			const fileChanged = this.getFile(update.view)?.path !== this.path;
			if (force || update.docChanged) this.closePopover();
			if (force || debounced || update.viewportChanged || fileChanged) {
				if (update.view.composing) {
					if (update.docChanged && update.changes) {
						this.decorations = this.decorations.map(update.changes);
					}
					this.pendingUpdateAfterComposition = true;
					this.clearDebounce();
					return;
				}
				this.clearDebounce();
				this.pendingUpdateAfterComposition = false;
				this.render(update.view, force);
				return;
			}
			if (update.docChanged) {
				if (update.changes) {
					this.decorations = this.decorations.map(update.changes);
				}
				if (update.view.composing) {
					this.pendingUpdateAfterComposition = true;
					this.clearDebounce();
					return;
				}
				this.clearDebounce();
				if (this.ownerWindow) {
					this.debounceTimer = this.ownerWindow.setTimeout(() => {
						this.debounceTimer = null;
						if (this.destroyed) return;
						if (this.view.composing) {
							this.pendingUpdateAfterComposition = true;
							return;
						}
						this.view.dispatch({ effects: debouncedReferenceUpdate.of(null) });
					}, REFERENCE_DOC_CHANGE_DEBOUNCE_MS);
				} else {
					this.render(update.view, false);
				}
				return;
			}
			if (!update.view.composing && this.pendingUpdateAfterComposition) {
				this.pendingUpdateAfterComposition = false;
				this.render(update.view, false);
			}
		}
		public handleCompositionEnd(view: EditorView): void {
			if (this.destroyed || view.composing || !this.pendingUpdateAfterComposition) return;
			this.pendingUpdateAfterComposition = false;
			if (typeof view.dispatch === 'function') {
				view.dispatch({ effects: debouncedReferenceUpdate.of(null) });
			} else {
				this.render(view, false);
			}
		}
		private render(view: EditorView, force = false): void {
			const file = this.getFile(view);
			if (force || file !== this.file || file?.path !== this.path) {
				this.closePopover();
				this.request++;
				this.pending = false;
				this.file = file;
				this.path = file?.path ?? '';
				this.clearMatchCaches();
			}
			if (!file || !plugin.chapterReferenceService.isAnyReferenceEnabled()) {
				this.request++;
				this.pending = false;
				this.clearMatchCaches();
				this.decorations = Decoration.none;
				this.closePopover();
				return;
			}
			const syncedItems = plugin.chapterReferenceService.getReferencesSync(file);
			let items = syncedItems;
			if (items === null) {
				if (!force && this.shouldDeferRefresh() && this.items !== null) {
					this.deferredRefresh = true;
					items = this.items;
				} else {
					this.decorations = Decoration.none;
					this.clusters = [];
					if (!this.pending) {
						this.pending = true;
						const request = this.request;
						const path = this.path;
						void plugin.chapterReferenceService.prefetchReferences(file).then(() => {
							if (this.destroyed || request !== this.request || this.getFile(view) !== file || file.path !== path) return;
							this.pending = false;
							if (this.view.composing) {
								this.pendingUpdateAfterComposition = true;
								return;
							}
							view.dispatch({ effects: forceReferenceUpdate.of(null) });
						}).catch(error => {
							if (!this.destroyed && request === this.request) this.pending = false;
							console.error('[ChapterReferenceExtension] Could not read references:', error);
						});
					}
					return;
				}
			}
			const visibleKey = view.visibleRanges.map(range => range.from + ':' + range.to).join(',');
			if (items !== this.items || this.lastDoc !== view.state.doc || visibleKey !== this.visibleKey) {
				if (items !== this.items) {
					this.items = items;
					this.quotePlan = compileReferencePlan(items);
				}
				if (this.lastDoc !== view.state.doc) {
					this.lastDoc = view.state.doc;
				}
				this.visibleKey = visibleKey;
				if (!this.quotePlan || this.quotePlan.entries.length === 0) {
					this.clusters = [];
				} else {
					this.clusters = matchCompiledChapterReferencesInDoc(view.state.doc, this.quotePlan, view.visibleRanges);
				}
			}
			this.decorations = Decoration.set(this.clusters.map(cluster => {
				const kinds = new Set(cluster.items.map(item => item.type));
				const kind = kinds.size > 1 ? 'merged' : cluster.items[0].type;
				return Decoration.mark({ class: 'wn-reference-match wn-reference-' + kind,
					attributes: { 'data-reference-id': cluster.from + ':' + cluster.to } }).range(cluster.from, cluster.to);
			}));
		}
		private clearMatchCaches(): void {
			this.clusters = [];
			this.items = null;
			this.quotePlan = null;
			this.lastDoc = null;
			this.visibleKey = '';
		}
		private closePopover(): void {
			const popover = this.popover;
			this.popover = null;
			this.target = null;
			this.activeStarWrites = 0;
			this.hasCompletedStarWrite = false;
			const shouldFlush = this.deferredRefresh;
			this.deferredRefresh = false;
			popover?.hide();
			if (shouldFlush && !this.destroyed) {
				this.scheduleDeferredRefresh();
			}
		}
		private resolveTarget(event: Event): HTMLElement | null {
			const target = event.target as Element | null;
			const element = typeof target?.closest === 'function' ? target : target?.parentElement;
			if ((element?.closest('.wn-character-match') && isLorePopoverEnabled(plugin.settings))
				|| (element?.closest('.wn-proofreading-match') && plugin.settings.proofreading?.enabled)) {
				this.closePopover();
				return null;
			}
			return element?.closest<HTMLElement>('.wn-reference-match') ?? null;
		}
		public handleMouseOver(event: MouseEvent): void {
			const target = this.resolveTarget(event);
			if (target && !event.buttons && target.ownerDocument.getSelection()?.isCollapsed !== false) this.open(target, false);
		}
		open(target: HTMLElement, immediate: boolean): void {
			if (target === this.target && this.popover && !immediate) return;
			const id = target.getAttribute('data-reference-id');
			const cluster = this.clusters.find(item => item.from + ':' + item.to === id);
			if (!cluster || !plugin.chapterReferenceService.isAnyReferenceEnabled()) return;
			this.closePopover();
			LoreHoverPopover.closeForDocument(target.ownerDocument);
			let hidden = false;
			const popover = new ChapterReferencePopover(target, cluster.items, app, immediate, () => {
				hidden = true;
				if (this.popover === popover) {
					this.popover = null;
					this.target = null;
					this.activeStarWrites = 0;
					this.hasCompletedStarWrite = false;
					if (this.deferredRefresh && !this.destroyed) {
						this.deferredRefresh = false;
						this.scheduleDeferredRefresh();
					}
				}
			}, {
				hoverDelayMs: resolveHoverCardDelay(plugin.settings, 'editorLoreAndRef'),
				onToggleImportance: (item, important) => plugin.chapterReferenceService.setReferenceImportance(item, important),
				onImportanceWriteStart: () => {
					if (this.popover === popover) {
						this.activeStarWrites++;
					}
				},
				onImportanceWriteEnd: (succeeded) => {
					if (this.popover === popover) {
						this.activeStarWrites = Math.max(0, this.activeStarWrites - 1);
						if (succeeded) {
							this.hasCompletedStarWrite = true;
						}
					}
				}
			});
			if (!hidden) {
				this.popover = popover;
				this.target = target;
			}
		}
		handleTouchStart(event: TouchEvent): void {
			const touch = event.touches[0];
			this.touch = touch && event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY, time: Date.now() } : null;
		}
		handleTouchMove(event: TouchEvent): void {
			const touch = event.touches[0];
			if (!touch || !this.touch || Math.abs(touch.clientX - this.touch.x) > 10 || Math.abs(touch.clientY - this.touch.y) > 10) this.touch = null;
		}
		public handleTouchEnd(event: TouchEvent): void {
			const state = this.touch;
			this.touch = null;
			this.suppressClickUntil = Date.now() + 500;
			const touch = event.changedTouches[0];
			const target = this.resolveTarget(event);
			if (state && touch && target && Date.now() - state.time < 450 && Math.abs(touch.clientX - state.x) < 10 && Math.abs(touch.clientY - state.y) < 10
				&& target.ownerDocument.getSelection()?.isCollapsed !== false) this.open(target, true);
		}
		cancelTouch(): void { this.touch = null; }
		public handleClick(event: MouseEvent): void {
			const target = this.resolveTarget(event);
			if (target && Date.now() >= this.suppressClickUntil && event.detail < 2 && target.ownerDocument.getSelection()?.isCollapsed !== false) this.open(target, true);
		}
		destroy(): void { this.destroyed = true; this.clearDebounce(); this.request++; this.touch = null; this.unsubscribe?.(); this.closePopover(); this.clearMatchCaches(); }
	}, {
		provide: instance => Prec.high(EditorView.decorations.of(view => view.plugin(instance)?.decorations ?? Decoration.none)),
		eventHandlers: {
			compositionend(_event, view) { view.plugin(referencePlugin)?.handleCompositionEnd(view); },
			mouseover(event, view) {
				if (isMobile()) return;
				view.plugin(referencePlugin)?.handleMouseOver(event);
			},
			click(event, view) { view.plugin(referencePlugin)?.handleClick(event); },
			touchstart(event, view) { view.plugin(referencePlugin)?.handleTouchStart(event); },
			touchmove(event, view) { view.plugin(referencePlugin)?.handleTouchMove(event); },
			touchend(event, view) { view.plugin(referencePlugin)?.handleTouchEnd(event); },
			touchcancel(_event, view) { view.plugin(referencePlugin)?.cancelTouch(); }
		}
	});
	return referencePlugin;
}
