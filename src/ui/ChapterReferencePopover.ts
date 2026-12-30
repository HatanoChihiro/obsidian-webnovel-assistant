import { Component, type App } from 'obsidian';
import type { ChapterReferenceItem, ForeshadowingReferenceTarget } from '../types/reference';
import { t } from '../i18n';
import { getForeshadowingStatusText } from '../i18n/data-keys';
import { DEFAULT_HOVER_CARD_DELAYS } from '../constants';
import { isMobile, clampHoverCardDelay } from '../utils/platform';
import { smartLocateAndHighlight } from '../utils/leaf';
import { getTimelineTypeColor } from '../utils/timelineColors';
import { createCardImportanceButton } from './components/CardImportanceButton';
import { ProofreadingPopover } from './ProofreadingPopover';

export interface ChapterReferencePopoverOptions {
	onToggleImportance?: (item: ChapterReferenceItem, important: boolean) => Promise<void>;
	onImportanceWriteStart?: () => void;
	onImportanceWriteEnd?: (succeeded: boolean) => void;
	/** 悬停触发延迟（毫秒）；未传入时默认回退 DEFAULT_HOVER_CARD_DELAYS.editorLoreAndRef */
	hoverDelayMs?: number;
	/** 时间线类型配置顺序（用于与时间线视图保持一致的配色） */
	timelineTypes?: readonly string[];
}

export class ChapterReferencePopover extends Component {
	private static instances = new WeakMap<Document, ChapterReferencePopover>();
	private static nextId = 0;
	private ownerDocument: Document;
	private ownerWindow: Window;
	private element: HTMLElement | null = null;
	private showTimer: number | null = null;
	private closeTimer: number | null = null;
	private observer: MutationObserver | null = null;
	private disposed = false;

	constructor(private target: HTMLElement, private items: ChapterReferenceItem[], private app: App,
		immediate = false, private onHide?: () => void, private options?: ChapterReferencePopoverOptions) {
		super();
		this.ownerDocument = target.ownerDocument;
		this.ownerWindow = this.ownerDocument.defaultView!;
		ChapterReferencePopover.instances.get(this.ownerDocument)?.hide();
		ChapterReferencePopover.instances.set(this.ownerDocument, this);
		this.load();
		this.registerDomEvent(target, 'mouseleave', () => this.scheduleClose());
		this.registerDomEvent(target, 'mouseenter', () => this.cancelClose());
		this.registerDomEvent(this.ownerDocument, 'click', event => {
			if (!this.element?.contains(event.target as Node) && !this.target.contains(event.target as Node)) this.hide();
		});
		this.registerDomEvent(this.ownerDocument, 'keydown', event => { if (event.key === 'Escape') this.hide(); });
		this.registerDomEvent(this.ownerWindow, 'resize', () => this.position());
		this.registerDomEvent(this.ownerWindow, 'scroll', () => this.position(), true);
		const Observer = this.ownerDocument.defaultView!.MutationObserver;
		this.observer = new Observer(() => { if (!target.isConnected) this.hide(); });
		for (let parent = target.parentNode; parent; parent = parent.parentNode) this.observer.observe(parent, { childList: true });
		const delayMs = typeof options?.hoverDelayMs === 'number' && Number.isFinite(options.hoverDelayMs)
			? clampHoverCardDelay(options.hoverDelayMs)
			: DEFAULT_HOVER_CARD_DELAYS.editorLoreAndRef;
		if (immediate || isMobile() || delayMs <= 0) this.show();
		else this.showTimer = this.ownerWindow.setTimeout(() => {
			this.showTimer = null;
			if (target.matches(':hover')) this.show(); else this.hide();
		}, delayMs); // 与正文设定悬浮卡片保持相同的等待时间，避免快速划过时误触
	}
	private cancelClose(): void {
		if (this.closeTimer !== null) this.ownerWindow.clearTimeout(this.closeTimer);
		this.closeTimer = null;
	}
	private scheduleClose(): void {
		if (this.showTimer !== null) { this.hide(); return; }
		this.cancelClose();
		this.closeTimer = this.ownerWindow.setTimeout(() => this.hide(), 200);
	}
	private show(): void {
		if (this.disposed || !this.target.isConnected || this.element) return;
		ProofreadingPopover.closeForDocument(this.ownerDocument);
		const element = this.ownerDocument.body.createDiv({ cls: 'wn-reference-popover' });
		element.remove();
		element.setAttribute('role', 'dialog');
		element.setAttribute('tabindex', '-1');
		const title = element.createDiv({ cls: 'wn-reference-popover-title', text: t('reference.popover-aria-label') });
		title.id = 'wn-reference-title-' + ChapterReferencePopover.nextId++;
		element.setAttribute('aria-labelledby', title.id);
		this.element = element;
		this.registerDomEvent(element, 'mouseenter', () => this.cancelClose());
		this.registerDomEvent(element, 'mouseleave', () => this.scheduleClose());
		this.registerDomEvent(element, 'mousedown', (e: MouseEvent) => {
			const target = e.target as HTMLElement | null;
			if (target?.closest?.('button, a, .clickable-icon, .wn-reference-popover-title, .wn-reference-item-header')) {
				e.preventDefault();
			}
		});
		const list = element.createDiv({ cls: 'wn-reference-popover-list' });
		const recordBindings = new Map<string | ForeshadowingReferenceTarget, {
			important: boolean;
			saving: boolean;
			buttons: Array<(important: boolean) => void>;
		}>();
		const onToggleImportance = this.options?.onToggleImportance;
		for (const item of this.items) {
			const recordKey = item.type === 'foreshadowing' ? item.foreshadowingTarget : (item.timelineTarget && item.id);
			const card = list.createDiv({ cls: 'wn-reference-popover-item is-' + item.type });
			if (item.type === 'timeline') {
				const trimmedType = item.eventType?.trim();
				if (trimmedType) {
					card.setAttribute('data-timeline-type', trimmedType);
					const typeColor = getTimelineTypeColor(trimmedType, this.options?.timelineTypes ?? []);
					if (typeColor) {
						card.addClass('has-type-color');
						if (typeof card.setCssProps === 'function') {
							card.setCssProps({ '--wn-timeline-type-color': typeColor });
						} else {
							card.style?.setProperty?.('--wn-timeline-type-color', typeColor);
						}
					}
				}
			} else if (item.type === 'foreshadowing') {
				if (item.status) card.setAttribute('data-foreshadowing-status', item.status);
				if (item.kind) card.setAttribute('data-foreshadowing-kind', item.kind);
				if (item.stageType) card.setAttribute('data-foreshadowing-stage', item.stageType);
				const tags = [...new Set((item.tags ?? []).map(tag => tag.trim()).filter(Boolean))];
				if (tags.length > 0) card.setAttribute('data-foreshadowing-tags', tags.join(' '));
			}
			const header = card.createDiv({ cls: 'wn-reference-item-header' });
			header.createSpan({ cls: 'wn-reference-tag', text: t(item.type === 'timeline' ? 'reference.timeline-category' : 'reference.foreshadowing-category') });
			if (item.time) header.createSpan({ cls: 'wn-reference-time', text: item.time });
			if (item.type === 'timeline' && item.eventType) header.createSpan({ cls: 'wn-reference-type', text: item.eventType });
			if (item.type === 'foreshadowing') {
				header.createSpan({ cls: 'wn-reference-kind', text: t(item.kind === 'creation' ? 'reference.planted-quote' : 'reference.recovered-quote') });
				header.createSpan({ cls: 'wn-reference-status', text: getForeshadowingStatusText(item.status) });
			}
			if (onToggleImportance && recordKey) {
				const group = recordBindings.get(recordKey) ?? { important: Boolean(item.important), saving: false, buttons: [] };
				recordBindings.set(recordKey, group);

				createCardImportanceButton({
					container: header,
					isImportant: group.important,
					cardEl: card,
					canToggle: () => !group.saving,
					onSyncReady: (sync) => { group.buttons.push(sync); },
					onToggle: async (newImportant) => {
						group.saving = true;
						for (const sync of group.buttons) sync(newImportant);
						this.options?.onImportanceWriteStart?.();
						let succeeded = false;
						try {
							await onToggleImportance(item, newImportant);
							group.important = newImportant;
							succeeded = true;
						} catch (error) {
							for (const sync of group.buttons) sync(group.important);
							throw error;
						} finally {
							group.saving = false;
							this.options?.onImportanceWriteEnd?.(succeeded);
						}
					}
				});
			} else if (item.important) {
				card.addClass('is-important', 'wn-card-is-important');
			}
			if (item.description) card.createDiv({ cls: 'wn-reference-desc', text: item.description });
			if (item.type === 'foreshadowing' && item.note) card.createDiv({ cls: 'wn-reference-note', text: item.note });
			const button = card.createDiv({ cls: 'wn-reference-item-actions' }).createEl('button', {
				cls: 'wn-reference-action-link mod-cta', type: 'button',
				text: t(item.type === 'timeline' ? 'reference.view-timeline-record' : 'reference.view-foreshadowing-record')
			});
			this.registerDomEvent(button, 'click', event => {
				event.preventDefault();
				event.stopPropagation();
				void smartLocateAndHighlight(this.app, item.sourceFile,
					[item.recordText, item.description || item.quote, item.time], { splitIfNew: true })
					.catch(error => console.error('[ChapterReferencePopover] Could not locate reference:', error));
				this.hide();
			});
		}
		this.ownerDocument.body.appendChild(element);
		this.position();
	}
	private position(): void {
		if (!this.target.isConnected) { this.hide(); return; }
		if (!this.element) return;
		const target = this.target.getBoundingClientRect();
		const rect = this.element.getBoundingClientRect();
		const width = this.ownerWindow.innerWidth;
		const height = this.ownerWindow.innerHeight;
		const below = height - target.bottom - 16;
		const above = target.top - 16;
		const placeAbove = below < Math.min(rect.height, 360) && above > below;
		const maxHeight = Math.max(40, Math.min(360, placeAbove ? above : below));
		const top = placeAbove ? Math.max(8, target.top - Math.min(rect.height, maxHeight) - 8) : Math.max(8, target.bottom + 8);
		this.element.setCssStyles({
			top: top + 'px', left: Math.max(8, Math.min(target.left, width - rect.width - 8)) + 'px', maxHeight: maxHeight + 'px'
		});
	}
	public hide(): void {
		if (this.disposed) return;
		this.disposed = true;
		if (ChapterReferencePopover.instances.get(this.ownerDocument) === this) ChapterReferencePopover.instances.delete(this.ownerDocument);
		if (this.showTimer !== null) this.ownerWindow.clearTimeout(this.showTimer);
		this.cancelClose();
		this.observer?.disconnect();
		if (this.element) {
			const activeEl = this.ownerDocument.activeElement;
			if (activeEl && this.element.contains(activeEl) && typeof (activeEl as HTMLElement).blur === 'function') {
				(activeEl as HTMLElement).blur();
			}
		}
		this.element?.remove();
		this.element = null;
		this.unload();
		this.onHide?.();
		this.onHide = undefined;
	}
	onunload(): void { this.hide(); }
}
