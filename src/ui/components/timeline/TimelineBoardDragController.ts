import type { App, Component } from 'obsidian';
import { TFile } from 'obsidian';
import { showPluginNotice, showWarningNotice } from '../../../services/PluginNoticeService';
import {
	deepCloneEntry,
	deepClonePendingEvent,
	type PendingTimelineEvent,
	type TimelineEntry,
	type TimelineInsertAnchor,
	type TimelineItem
} from '../../../services/TimelineManager';
import { t } from '../../../i18n';
import { Logger } from '../../../utils/Logger';
import {
	DRAG_MIME_CHAPTER,
	DRAG_MIME_ENTRY_INDEX,
	DRAG_MIME_EVENT_INDEX,
	DRAG_MIME_NODE_INDEX,
	DRAG_MIME_PENDING_ID,
	getTimelineDragKind,
	type TimelineBoardTimelineManager,
	type TimelineDragKind,
	type TimelineDropzoneConfig,
	type TimelineInsertAnchorProvider
} from './TimelineBoardTypes';

export interface TimelineBoardDragControllerParams {
	app: App;
	ownerComponent: Component;
	timelineManager: TimelineBoardTimelineManager;
	bookFolder: string;
	allEntries: TimelineEntry[];
	displayEntries: TimelineEntry[];
	displayPositionByEntryIndex: Map<number, number>;
	pendingEvents: PendingTimelineEvent[];
	isDescending: boolean;
	waterfallLayout: HTMLElement;
	mainCol: HTMLElement;
	onSaveStateChange: (isSaving: boolean) => void;
	reloadBoard: () => void;
}

export interface TimelineBoardDragController {
	canSortNodes: boolean;
	pendingInlineSaves: Set<Promise<boolean>>;
	registerPendingInlineSave: (promise: Promise<boolean>) => void;
	awaitPendingInlineSaves: () => Promise<boolean>;
	setupNodeDropzone: (el: HTMLElement, targetEntryIndex: number, atGap?: 'before' | 'after') => void;
	setupNodeHandle: (handleEl: HTMLElement, nodeEl: HTMLElement, entryIndex: number) => void;
	setupPendingSlotDropzone: (el: HTMLElement, anchor: TimelineInsertAnchorProvider) => void;
	setupDropzone: (
		el: HTMLElement,
		targetEvents: { time: string; entryIndex: number; itemIndex?: number }[],
		config?: TimelineDropzoneConfig
	) => void;
}

type InlineNewNodeSource =
	| { kind: 'pending'; pendingEvent: PendingTimelineEvent }
	| { kind: 'event'; sourceEntryIndex: number; sourceItemIndex: number; item: TimelineItem; sourceEntry: TimelineEntry };

export function createTimelineBoardDragController(
	params: TimelineBoardDragControllerParams
): TimelineBoardDragController {
	const {
		app,
		ownerComponent,
		timelineManager,
		bookFolder,
		allEntries,
		displayEntries,
		displayPositionByEntryIndex,
		pendingEvents,
		isDescending,
		waterfallLayout,
		mainCol,
		onSaveStateChange,
		reloadBoard
	} = params;

	const boardDoc = waterfallLayout.ownerDocument;
	const boardWin = boardDoc.defaultView || window;
	const canSortNodes = Boolean(timelineManager.moveEntry) && displayEntries.length > 0;
	let activeDraggingNodeEl: HTMLElement | null = null;
	let activeNodeDragIndex: number | null = null;
	let nodeSortScrollTop: number | null = null;
	let activeNodeDropTarget: HTMLElement | null = null;
	let activeNodeDropClass: string | null = null;
	let nodeHoldTimer: number | null = null;
	let nodeHoldCleanup: (() => void) | null = null;
	let nodeDragKeyCleanup: (() => void) | null = null;

	const clearNodeDropIndicator = (): void => {
		if (activeNodeDropTarget && activeNodeDropClass) {
			activeNodeDropTarget.removeClass(activeNodeDropClass);
		}
		activeNodeDropTarget = null;
		activeNodeDropClass = null;
	};

	const setNodeDropIndicator = (targetEl: HTMLElement, cls: string): void => {
		if (activeNodeDropTarget === targetEl && activeNodeDropClass === cls) return;
		clearNodeDropIndicator();
		activeNodeDropTarget = targetEl;
		activeNodeDropClass = cls;
		targetEl.addClass(cls);
	};

	const clearNodeHoldState = (): void => {
		if (nodeHoldTimer !== null) {
			boardWin.clearTimeout(nodeHoldTimer);
			nodeHoldTimer = null;
		}
		if (nodeHoldCleanup) {
			nodeHoldCleanup();
			nodeHoldCleanup = null;
		}
	};

	const exitNodeSortMode = (): void => {
		clearNodeHoldState();
		activeNodeDragIndex = null;
		if (nodeDragKeyCleanup) {
			nodeDragKeyCleanup();
			nodeDragKeyCleanup = null;
		}
		clearNodeDropIndicator();
		waterfallLayout.removeClass('is-node-sorting');
		if (nodeSortScrollTop !== null) {
			mainCol.setCssProps({ '--wn-timeline-node-sort-buffer': '' });
			mainCol.scrollTop = nodeSortScrollTop;
			nodeSortScrollTop = null;
		}
		if (activeDraggingNodeEl) {
			activeDraggingNodeEl.removeClass('is-node-dragging');
			activeDraggingNodeEl = null;
		}
	};

	const observeNodeSortCancellation = (): void => {
		if (nodeDragKeyCleanup) return;

		const onEscape = (event: KeyboardEvent) => {
			if (event.key === 'Escape') exitNodeSortMode();
		};
		boardDoc.addEventListener('keydown', onEscape);
		boardWin.addEventListener?.('blur', exitNodeSortMode);
		nodeDragKeyCleanup = () => {
			boardDoc.removeEventListener('keydown', onEscape);
			boardWin.removeEventListener?.('blur', exitNodeSortMode);
		};
	};

	const enterNodeSortMode = (nodeEl: HTMLElement, handleEl: HTMLElement): void => {
		if (nodeSortScrollTop === null) {
			const handleTop = handleEl.getBoundingClientRect().top;
			nodeSortScrollTop = mainCol.scrollTop;
			// Reserve space on both ends so the collapsed list can scroll to the pressed dot.
			mainCol.setCssProps({ '--wn-timeline-node-sort-buffer': mainCol.clientHeight + 'px' });
			waterfallLayout.addClass('is-node-sorting');
			mainCol.scrollTop += handleEl.getBoundingClientRect().top - handleTop;
		}
		if (activeDraggingNodeEl && activeDraggingNodeEl !== nodeEl) {
			activeDraggingNodeEl.removeClass('is-node-dragging');
		}
		activeDraggingNodeEl = nodeEl;
		nodeEl.addClass('is-node-dragging');
		observeNodeSortCancellation();
	};

	ownerComponent.register(exitNodeSortMode);

	// Track in-flight inline editor saves for this rendered board to preserve interaction ordering
	const pendingInlineSaves = new Set<Promise<boolean>>();
	let activeInlineNodeForm: HTMLElement | null = null;

	const registerPendingInlineSave = (promise: Promise<boolean>): void => {
		pendingInlineSaves.add(promise);
		void promise.finally(() => {
			pendingInlineSaves.delete(promise);
		});
	};

	const awaitPendingInlineSaves = async (): Promise<boolean> => {
		let allOk = true;
		while (pendingInlineSaves.size > 0) {
			const batch = Array.from(pendingInlineSaves);
			const results = await Promise.all(batch);
			if (results.some(res => !res)) {
				allOk = false;
			}
		}
		return allOk;
	};

	const findPendingById = (pendingId: string): PendingTimelineEvent | undefined => {
		return pendingEvents.find(ev => ev.id === pendingId);
	};

	const handleMoveNodeDrop = async (
		sourceEntryIndex: number,
		targetEntryIndex: number,
		position: 'before' | 'after'
	): Promise<void> => {
		if (!timelineManager.moveEntry) return;
		if (!Number.isInteger(sourceEntryIndex) || sourceEntryIndex < 0 || sourceEntryIndex >= allEntries.length) return;
		if (!Number.isInteger(targetEntryIndex) || targetEntryIndex < 0 || targetEntryIndex >= allEntries.length) return;

		const sourcePosition = displayPositionByEntryIndex.get(sourceEntryIndex);
		const targetPosition = displayPositionByEntryIndex.get(targetEntryIndex);
		if (sourcePosition === undefined || targetPosition === undefined) return;
		const visibleInsertAt = targetPosition + (position === 'after' ? 1 : 0);
		if (visibleInsertAt === sourcePosition || visibleInsertAt === sourcePosition + 1) return;

		const insertAt = !isDescending
			? (position === 'before' ? targetEntryIndex : targetEntryIndex + 1)
			: (position === 'before' ? targetEntryIndex + 1 : targetEntryIndex);
		if (insertAt === sourceEntryIndex || insertAt === sourceEntryIndex + 1) {
			return;
		}

		const finalIndex = insertAt > sourceEntryIndex ? insertAt - 1 : insertAt;
		if (finalIndex < 0 || finalIndex >= allEntries.length || finalIndex === sourceEntryIndex) {
			return;
		}

		if (pendingInlineSaves.size > 0) {
			const inlineSaveOk = await awaitPendingInlineSaves();
			if (!inlineSaveOk) {
				return;
			}
		}

		const sourceEntry = allEntries[sourceEntryIndex];
		const targetEntry = allEntries[finalIndex];
		if (!sourceEntry || !targetEntry) return;

		const expectedFromEntry = deepCloneEntry(sourceEntry);
		const expectedTargetEntry = deepCloneEntry(targetEntry);
		onSaveStateChange(true);
		let succeeded = false;
		try {
			const content = await timelineManager.moveEntry(
				sourceEntryIndex,
				finalIndex,
				bookFolder,
				expectedFromEntry,
				expectedTargetEntry
			);
			succeeded = Boolean(content);
		} catch (err) {
			Logger.error('[TimelineBoard] moveEntry 失败:', err);
		} finally {
			onSaveStateChange(false);
			if (succeeded) {
				reloadBoard();
			}
		}
	};

	const setupNodeDropzone = (el: HTMLElement, targetEntryIndex: number, atGap?: 'before' | 'after'): void => {
		let dragCounter = 0;
		const isLocalNodeDrag = (event: DragEvent) =>
			activeNodeDragIndex !== null && getTimelineDragKind(event.dataTransfer) === 'node';
		const getPosition = (event: DragEvent): 'before' | 'after' => {
			if (atGap) return atGap;
			const rect = el.getBoundingClientRect();
			return event.clientY >= rect.top + rect.height / 2 ? 'after' : 'before';
		};

		el.addEventListener('dragenter', (event) => {
			if (!isLocalNodeDrag(event)) return;
			event.preventDefault();
			dragCounter++;
		});
		el.addEventListener('dragover', (event) => {
			if (!isLocalNodeDrag(event)) return;
			event.preventDefault();
			event.stopPropagation();
			if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
			const isAfter = getPosition(event) === 'after';
			setNodeDropIndicator(el, atGap ? 'drag-over-node' : (isAfter ? 'drag-over-node-bottom' : 'drag-over-node-top'));
		});
		el.addEventListener('dragleave', (event) => {
			if (getTimelineDragKind(event.dataTransfer) !== 'node') return;
			dragCounter = Math.max(0, dragCounter - 1);
			if (dragCounter === 0 && activeNodeDropTarget === el) clearNodeDropIndicator();
		});
		el.addEventListener('drop', (event) => {
			const sourceIndex = activeNodeDragIndex;
			if (sourceIndex === null || !isLocalNodeDrag(event)) return;
			dragCounter = 0;
			event.preventDefault();
			event.stopPropagation();
			const position = getPosition(event);
			const rawSource = event.dataTransfer?.getData(DRAG_MIME_NODE_INDEX);
			exitNodeSortMode();
			if (rawSource !== String(sourceIndex)) return;
			void handleMoveNodeDrop(sourceIndex, targetEntryIndex, position);
		});
	};

	const setupNodeHandle = (handleEl: HTMLElement, nodeEl: HTMLElement, entryIndex: number): void => {
		handleEl.setAttribute('draggable', 'true');
		handleEl.setAttribute('aria-label', t('timeline.drag-to-reorder-node'));
		handleEl.addEventListener('click', (e) => e.stopPropagation());
		handleEl.addEventListener('mousedown', (e: MouseEvent) => {
			if (e.button !== 0) return;
			e.stopPropagation();
			exitNodeSortMode();
			observeNodeSortCancellation();
			const startX = e.clientX;
			const startY = e.clientY;
			nodeHoldTimer = boardWin.setTimeout(() => {
				nodeHoldTimer = null;
				if (!waterfallLayout.isConnected) {
					exitNodeSortMode();
					return;
				}
				enterNodeSortMode(nodeEl, handleEl);
			}, 220);

			if (typeof boardDoc.addEventListener === 'function') {
				const onMouseMove = (ev: MouseEvent) => {
					if (nodeHoldTimer !== null) {
						if (Math.abs(ev.clientX - startX) > 6 || Math.abs(ev.clientY - startY) > 6) {
							exitNodeSortMode();
						}
					}
				};
				const onMouseUp = () => {
					exitNodeSortMode();
				};
				boardDoc.addEventListener('mousemove', onMouseMove);
				boardDoc.addEventListener('mouseup', onMouseUp);
				nodeHoldCleanup = () => {
					boardDoc.removeEventListener?.('mousemove', onMouseMove);
					boardDoc.removeEventListener?.('mouseup', onMouseUp);
				};
			}
		});
		handleEl.addEventListener('dragstart', (e: DragEvent) => {
			e.stopPropagation();
			clearNodeHoldState();
			if (!waterfallLayout.isConnected) {
				exitNodeSortMode();
				return;
			}
			if (!e.dataTransfer) return;
			e.dataTransfer.effectAllowed = 'move';
			e.dataTransfer.setData(DRAG_MIME_NODE_INDEX, String(entryIndex));
			activeNodeDragIndex = entryIndex;
			enterNodeSortMode(nodeEl, handleEl);
		});
		handleEl.addEventListener('dragend', () => {
			exitNodeSortMode();
		});
	};

	const handlePlacePendingIntoNode = async (
		pendingId: string,
		targetEntryIndex: number,
		targetItemIndex?: number
	): Promise<void> => {
		if (!timelineManager.placePendingEventIntoNode) return;
		const pendingEvent = findPendingById(pendingId);
		const targetEntry = allEntries[targetEntryIndex];
		if (!pendingEvent || !targetEntry) return;
		if (pendingInlineSaves.size > 0) {
			const inlineSaveOk = await awaitPendingInlineSaves();
			if (!inlineSaveOk) return;
		}
		onSaveStateChange(true);
		let succeeded = false;
		try {
			await timelineManager.placePendingEventIntoNode(
				pendingId,
				targetEntryIndex,
				targetItemIndex,
				bookFolder,
				deepClonePendingEvent(pendingEvent),
				deepCloneEntry(targetEntry)
			);
			succeeded = true;
		} catch (err) {
			if (err instanceof Error && err.message === t('timeline.pending-empty-error')) showPluginNotice(err.message);
			Logger.error('[TimelineBoard] placePendingEventIntoNode 失败:', err);
		} finally {
			onSaveStateChange(false);
			if (succeeded) {
				reloadBoard();
			}
		}
	};

	const handleReturnEventToPending = async (
		sourceEntryIndex: number,
		sourceItemIndex: number
	): Promise<void> => {
		if (!timelineManager.moveEventToPending) return;
		const sourceEntry = allEntries[sourceEntryIndex];
		const sourceItems = sourceEntry?.items?.length
			? sourceEntry.items
			: (sourceEntry && (sourceEntry.description || sourceEntry.chapter || sourceEntry.origin || sourceEntry.important)
				? [{ description: sourceEntry.description, chapter: sourceEntry.chapter, origin: sourceEntry.origin, important: sourceEntry.important }]
				: []);
		if (!sourceEntry || !sourceItems[sourceItemIndex]) return;

		if (pendingInlineSaves.size > 0) {
			const inlineSaveOk = await awaitPendingInlineSaves();
			if (!inlineSaveOk) return;
		}
		const expectedItem = sourceEntry.items?.[sourceItemIndex] ?? sourceItems[sourceItemIndex];
		if (!expectedItem) return;
		onSaveStateChange(true);
		let succeeded = false;
		try {
			await timelineManager.moveEventToPending(
				sourceEntryIndex,
				sourceItemIndex,
				bookFolder,
				{ ...expectedItem },
				deepCloneEntry(sourceEntry)
			);
			succeeded = true;
		} catch (err) {
			Logger.error('[TimelineBoard] moveEventToPending 失败:', err);
		} finally {
			onSaveStateChange(false);
			if (succeeded) {
				reloadBoard();
			}
		}
	};

	const openInlineNewNodeForm = (
		slotEl: HTMLElement,
		source: InlineNewNodeSource,
		anchor: TimelineInsertAnchor
	): void => {
		if (activeInlineNodeForm) {
			activeInlineNodeForm.remove();
			activeInlineNodeForm = null;
		}

		const form = slotEl.createDiv({ cls: 'wn-timeline-inline-node-form' });
		activeInlineNodeForm = form;

		const sourceItem = source.kind === 'pending' ? source.pendingEvent : source.item;

		const previewRow = form.createDiv({ cls: 'wn-timeline-inline-node-preview' });
		previewRow.createSpan({ cls: 'wn-timeline-inline-node-preview-label', text: t('timeline.inline-create-node-title') });
		const previewText = sourceItem.description.trim() || sourceItem.chapter || t('trajectory.no-description');
		previewRow.createSpan({ cls: 'wn-timeline-inline-node-preview-text', text: previewText });

		const fieldsRow = form.createDiv({ cls: 'wn-timeline-inline-node-fields' });
		const timeInput = fieldsRow.createEl('input', {
			type: 'text',
			cls: 'wn-timeline-form-input wn-timeline-inline-time-input'
		});
		timeInput.placeholder = t('modal.time-point-desc');
		timeInput.setAttr('aria-label', t('modal.time-point'));

		const pendingLabel = fieldsRow.createEl('label', { cls: 'wn-timeline-time-pending-label' });
		const pendingCheckbox = pendingLabel.createEl('input', {
			type: 'checkbox',
			cls: 'wn-timeline-time-pending-checkbox'
		});
		pendingCheckbox.checked = false;
		pendingLabel.createSpan({ text: t('timeline.time-pending') });

		const actionsRow = form.createDiv({ cls: 'wn-timeline-inline-node-actions' });
		const cancelBtn = actionsRow.createEl('button', {
			type: 'button',
			cls: 'wn-timeline-action-btn wn-timeline-inline-cancel-btn',
			text: t('common.cancel')
		});
		const confirmBtn = actionsRow.createEl('button', {
			type: 'button',
			cls: 'wn-timeline-action-btn mod-cta wn-timeline-inline-confirm-btn',
			text: t('common.confirm')
		});

		let isSaving = false;
		let isComposing = false;

		const closeForm = () => {
			if (isSaving) return;
			form.remove();
			if (activeInlineNodeForm === form) {
				activeInlineNodeForm = null;
			}
		};

		const syncCheckbox = () => {
			const isPending = Boolean(pendingCheckbox.checked);
			timeInput.disabled = isPending;
			if (isPending) {
				timeInput.addClass('is-disabled');
			} else {
				timeInput.removeClass('is-disabled');
			}
			if (!isPending) {
				timeInput.focus();
			}
		};
		pendingCheckbox.addEventListener('change', syncCheckbox);

		const submitForm = () => {
			if (isSaving) return;
			if (source.kind === 'pending' && !timelineManager.createNodeFromPendingEvent) return;
			if (source.kind === 'event' && !timelineManager.createNodeFromEventItem) return;
			const isTimePending = Boolean(pendingCheckbox.checked);
			const time = isTimePending ? '' : timeInput.value.trim();
			if (!isTimePending && !time) {
				showWarningNotice(t('modal.please-fill-time-point'));
				timeInput.focus();
				return;
			}

			void (async () => {
				if (pendingInlineSaves.size > 0) {
					const inlineSaveOk = await awaitPendingInlineSaves();
					if (!inlineSaveOk) return;
				}
				isSaving = true;
				confirmBtn.disabled = true;
				cancelBtn.disabled = true;
				onSaveStateChange(true);
				let succeeded = false;
				try {
					if (source.kind === 'pending') {
						await timelineManager.createNodeFromPendingEvent!(
							source.pendingEvent.id,
							{ time, timePending: isTimePending },
							anchor,
							bookFolder,
							deepClonePendingEvent(source.pendingEvent)
						);
					} else {
						await timelineManager.createNodeFromEventItem!(
							source.sourceEntryIndex,
							source.sourceItemIndex,
							{ time, timePending: isTimePending },
							anchor,
							bookFolder,
							{ ...source.item, lores: source.item.lores ? [...source.item.lores] : undefined },
							deepCloneEntry(source.sourceEntry)
						);
					}
					succeeded = true;
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					if (!msg.includes(t('timeline.conflict-notice')) && !msg.includes(t('modal.please-fill-time-point'))) {
						showWarningNotice(t('modal.save-failed', { error: msg }));
					}
					Logger.error('[TimelineBoard] inline createNode 失败:', err);
				} finally {
					isSaving = false;
					confirmBtn.disabled = false;
					cancelBtn.disabled = false;
					onSaveStateChange(false);
					if (succeeded) {
						closeForm();
						reloadBoard();
					}
				}
			})();
		};

		cancelBtn.onclick = (e: MouseEvent) => {
			e.stopPropagation();
			closeForm();
		};
		confirmBtn.onclick = (e: MouseEvent) => {
			e.stopPropagation();
			submitForm();
		};

		timeInput.addEventListener('compositionstart', () => { isComposing = true; });
		timeInput.addEventListener('compositionend', () => { isComposing = false; });
		timeInput.addEventListener('keydown', (e: KeyboardEvent) => {
			if (e.key === 'Enter') {
				if (isComposing || e.isComposing || (e as { keyCode?: number }).keyCode === 229) return;
				e.preventDefault();
				e.stopPropagation();
				submitForm();
			}
		});

		form.addEventListener('keydown', (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				closeForm();
			}
		});

		form.addEventListener('click', (e: MouseEvent) => e.stopPropagation());
		timeInput.focus();
	};

	const isAppendChapterModifier = (e: DragEvent): boolean => Boolean(e.ctrlKey || e.metaKey);

	const handleDrop = async (
		e: DragEvent,
		targetEvents: { time: string; entryIndex: number; itemIndex?: number }[],
		append = false
	) => {
		e.preventDefault();
		e.stopPropagation();
		const path = e.dataTransfer?.getData(DRAG_MIME_CHAPTER) || e.dataTransfer?.getData('text/plain');
		if (!path) return;
		const targetFile = app.vault.getAbstractFileByPath(path);
		if (targetFile instanceof TFile) {
			if (pendingInlineSaves.size > 0) {
				const inlineSaveOk = await awaitPendingInlineSaves();
				if (!inlineSaveOk) {
					return;
				}
			}
			onSaveStateChange(true);
			try {
				const enrichedTargetEvents = targetEvents.map(target => {
					const ent = allEntries[target.entryIndex];
					const expectedEntry: TimelineEntry | undefined = ent ? deepCloneEntry(ent) : undefined;
					return {
						...target,
						expectedEntry
					};
				});
				await timelineManager.syncChapterToEventItem(
					targetFile,
					enrichedTargetEvents,
					bookFolder,
					append ? { append: true } : undefined
				);
				if (append) {
					showPluginNotice(t('timeline.chapter-appended-notice'));
				}
			} catch (err) {
				Logger.error('[TimelineBoard] syncChapterToEventItem 失败:', err);
			} finally {
				onSaveStateChange(false);
				reloadBoard();
			}
		}
	};

	const resolveInsertAnchor = (anchor: TimelineInsertAnchorProvider): TimelineInsertAnchor =>
		typeof anchor === 'function' ? anchor() : anchor;

	const setupPendingSlotDropzone = (el: HTMLElement, anchor: TimelineInsertAnchorProvider) => {
		let dragCounter = 0;
		const acceptsSlotDrop = (dt: DataTransfer | null): boolean => {
			const kind = getTimelineDragKind(dt);
			return kind === 'pending' || kind === 'event';
		};
		el.addEventListener('dragenter', (e) => {
			if (!acceptsSlotDrop(e.dataTransfer)) return;
			e.preventDefault();
			dragCounter++;
		});
		el.addEventListener('dragover', (e) => {
			if (!acceptsSlotDrop(e.dataTransfer)) return;
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
			el.addClass('drag-over-event');
		});
		el.addEventListener('dragleave', (e) => {
			if (!acceptsSlotDrop(e.dataTransfer)) return;
			dragCounter--;
			if (dragCounter <= 0) {
				dragCounter = 0;
				el.removeClass('drag-over-event');
			}
		});
		el.addEventListener('drop', (e) => {
			const kind = getTimelineDragKind(e.dataTransfer);
			if (kind !== 'pending' && kind !== 'event') return;
			dragCounter = 0;
			el.removeClass('drag-over-event');
			e.preventDefault();
			e.stopPropagation();
			if (kind === 'pending') {
				const pendingId = e.dataTransfer?.getData(DRAG_MIME_PENDING_ID);
				if (!pendingId) return;
				const pendingEvent = findPendingById(pendingId);
				if (!pendingEvent) return;
				openInlineNewNodeForm(el, { kind: 'pending', pendingEvent }, resolveInsertAnchor(anchor));
				return;
			}
			const sourceEntryIndex = Number(e.dataTransfer?.getData(DRAG_MIME_ENTRY_INDEX));
			const sourceIdxStr = e.dataTransfer?.getData(DRAG_MIME_EVENT_INDEX);
			if (!Number.isInteger(sourceEntryIndex) || sourceEntryIndex < 0 || !sourceIdxStr) return;
			const sourceItemIndex = parseInt(sourceIdxStr, 10);
			const sourceEntry = allEntries[sourceEntryIndex];
			const item = sourceEntry?.items?.[sourceItemIndex];
			if (!sourceEntry || !item) return;
			openInlineNewNodeForm(el, { kind: 'event', sourceEntryIndex, sourceItemIndex, item, sourceEntry }, resolveInsertAnchor(anchor));
		});
	};

	const setupDropzone = (
		el: HTMLElement,
		targetEvents: { time: string; entryIndex: number; itemIndex?: number }[],
		config: TimelineDropzoneConfig = {}
	) => {
		let dragCounter = 0;
		let isInsertAfter = false;
		const isBetweenNodeGap = el.hasClass('wn-timeline-gap') && !el.hasClass('wn-timeline-sub-gap');
		const allowChapterDrop = config.allowChapterDrop !== false;
		const allowAppendChapter = allowChapterDrop && targetEvents.length > 0;

		const canAcceptDragKind = (kind: TimelineDragKind): boolean => {
			if (kind === 'node') {
				return false;
			}
			if (kind === 'pending') {
				return Boolean(config.pendingInsertAnchor || config.pendingInsertTarget || el.hasClass('wn-timeline-item-row'));
			}
			if (kind === 'event') {
				if (config.acceptScheduledEventToPending) return true;
				if (isBetweenNodeGap) return Boolean(config.pendingInsertAnchor);
				return targetEvents.length > 0 || Boolean(config.pendingInsertTarget);
			}
			if (kind === 'chapter') {
				return allowChapterDrop;
			}
			return allowChapterDrop;
		};

		const clearDragClasses = () => {
			el.removeClass('drag-over-event');
			el.removeClass('drag-over-event-top');
			el.removeClass('drag-over-event-bottom');
			el.removeClass('drag-over-chapter');
			el.removeClass('drag-over-chapter-append');
			el.removeAttribute('data-append-hint');
			el.removeClass('drag-over');
		};

		el.addEventListener('dragenter', (e) => {
			const kind = getTimelineDragKind(e.dataTransfer);
			if (!canAcceptDragKind(kind)) return;
			e.preventDefault();
			dragCounter++;
		});
		el.addEventListener('dragover', (e) => {
			const kind = getTimelineDragKind(e.dataTransfer);
			if (!canAcceptDragKind(kind)) return;
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';

			if (kind === 'event' || kind === 'pending') {
				if (el.hasClass('wn-timeline-item-row')) {
					const rect = el.getBoundingClientRect();
					const midY = rect.top + rect.height / 2;
					isInsertAfter = e.clientY >= midY;
					if (isInsertAfter) {
						el.removeClass('drag-over-event-top');
						el.addClass('drag-over-event-bottom');
					} else {
						el.removeClass('drag-over-event-bottom');
						el.addClass('drag-over-event-top');
					}
				} else {
					el.addClass('drag-over-event');
				}
			} else if (kind === 'chapter') {
				if (allowAppendChapter && isAppendChapterModifier(e)) {
					if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
					el.addClass('drag-over-chapter');
					el.addClass('drag-over-chapter-append');
					el.setAttribute('data-append-hint', t('timeline.drop-append-chapter-hint'));
				} else {
					el.addClass('drag-over-chapter');
					el.removeClass('drag-over-chapter-append');
					el.removeAttribute('data-append-hint');
				}
			} else {
				el.addClass('drag-over');
			}
		});
		el.addEventListener('dragleave', (e) => {
			const kind = getTimelineDragKind(e.dataTransfer);
			if (!canAcceptDragKind(kind)) return;
			dragCounter--;
			if (dragCounter <= 0) {
				dragCounter = 0;
				clearDragClasses();
			}
		});

		el.addEventListener('drop', (e) => {
			const kind = getTimelineDragKind(e.dataTransfer);
			if (!canAcceptDragKind(kind)) return;
			dragCounter = 0;
			clearDragClasses();

			if (kind === 'pending') {
				e.preventDefault();
				e.stopPropagation();
				const pendingId = e.dataTransfer?.getData(DRAG_MIME_PENDING_ID);
				if (!pendingId) return;
				if (config.pendingInsertAnchor) {
					const pendingEvent = findPendingById(pendingId);
					if (!pendingEvent) return;
					openInlineNewNodeForm(el, { kind: 'pending', pendingEvent }, resolveInsertAnchor(config.pendingInsertAnchor));
					return;
				}
				if (config.pendingInsertTarget) {
					void handlePlacePendingIntoNode(
						pendingId,
						config.pendingInsertTarget.entryIndex,
						config.pendingInsertTarget.itemIndex
					);
					return;
				}
				if (el.hasClass('wn-timeline-item-row') && targetEvents.length > 0) {
					let targetIdx = targetEvents[0].itemIndex ?? 0;
					if (isInsertAfter) targetIdx += 1;
					void handlePlacePendingIntoNode(pendingId, targetEvents[0].entryIndex, targetIdx);
				}
				return;
			}

			if (kind === 'event') {
				const sourceEntryIndex = Number(e.dataTransfer?.getData(DRAG_MIME_ENTRY_INDEX));
				const sourceIdxStr = e.dataTransfer?.getData(DRAG_MIME_EVENT_INDEX);
				if (Number.isInteger(sourceEntryIndex) && sourceEntryIndex >= 0 && sourceIdxStr) {
					e.preventDefault();
					e.stopPropagation();
					const sourceIdx = parseInt(sourceIdxStr, 10);

					if (config.acceptScheduledEventToPending) {
						void handleReturnEventToPending(sourceEntryIndex, sourceIdx);
						return;
					}

					if (isBetweenNodeGap && config.pendingInsertAnchor) {
						const sourceEntry = allEntries[sourceEntryIndex];
						const item = sourceEntry?.items?.[sourceIdx];
						if (!sourceEntry || !item) return;
						openInlineNewNodeForm(
							el,
							{ kind: 'event', sourceEntryIndex, sourceItemIndex: sourceIdx, item, sourceEntry },
							resolveInsertAnchor(config.pendingInsertAnchor)
						);
						return;
					}

					const targetEntryIdx = config.pendingInsertTarget?.entryIndex ?? targetEvents[0]?.entryIndex;
					if (targetEntryIdx === undefined) return;
					let targetIdx = config.pendingInsertTarget?.itemIndex ?? (targetEvents[0]?.itemIndex ?? 0);
					if (el.hasClass('wn-timeline-item-row') && isInsertAfter) {
						targetIdx += 1;
					}

					if (sourceEntryIndex === targetEntryIdx &&
						(sourceIdx === targetIdx || sourceIdx === targetIdx - 1)) {
						return;
					}

					void (async () => {
						if (pendingInlineSaves.size > 0) {
							const inlineSaveOk = await awaitPendingInlineSaves();
							if (!inlineSaveOk) {
								return;
							}
						}
						onSaveStateChange(true);
						try {
							const sourceEntry = allEntries[sourceEntryIndex];
							const targetEntry = allEntries[targetEntryIdx];
							const expectedItem = sourceEntry?.items?.[sourceIdx] ? { ...sourceEntry.items[sourceIdx] } : undefined;
							const expectedSourceEntry: TimelineEntry | undefined = sourceEntry ? deepCloneEntry(sourceEntry) : undefined;
							const expectedTargetEntry: TimelineEntry | undefined = targetEntry ? deepCloneEntry(targetEntry) : undefined;

							await timelineManager.moveEventItem(
								sourceEntryIndex,
								sourceIdx,
								targetEntryIdx,
								targetIdx,
								bookFolder,
								expectedItem,
								expectedSourceEntry,
								expectedTargetEntry
							);
						} catch (err) {
							Logger.error('[TimelineBoard] moveEventItem 失败:', err);
						} finally {
							onSaveStateChange(false);
							reloadBoard();
						}
					})();
				}
				return;
			}

			if (allowChapterDrop) {
				const append = allowAppendChapter && isAppendChapterModifier(e);
				void handleDrop(e, targetEvents, append);
			}
		});
	};

	return {
		canSortNodes,
		pendingInlineSaves,
		registerPendingInlineSave,
		awaitPendingInlineSaves,
		setupNodeDropzone,
		setupNodeHandle,
		setupPendingSlotDropzone,
		setupDropzone
	};
}
