import type { App, TFile } from 'obsidian';
import { Menu, setIcon, setTooltip } from 'obsidian';
import type { ParsedForeshadowingEntry } from '../../../types/foreshadowing';
import { showPluginNotice, showWarningNotice } from '../../../services/PluginNoticeService';
import {
	deepCloneEntry,
	deepClonePendingEvent,
	parseTimelineChapterList,
	serializeTimelineChapterList,
	type PendingTimelineEvent,
	type TimelineEntry,
	type TimelineItem
} from '../../../services/TimelineManager';
import { ChapterSorter } from '../../../services/ChapterSorter';
import { getDeterministicChapterDisplayOrder } from '../../../utils/chapterDisplayOrder';
import { getTimelineTypeColor } from '../../../utils/timelineColors';
import { renderLoreBadges } from '../../../utils/badge';
import { Logger } from '../../../utils/Logger';
import { t } from '../../../i18n';
import {
	TimelineEventMetaModal,
	type TimelineEndNodeOption
} from '../../TimelineTypePickerModal';
import { TimelineEndNodePickerModal } from '../../TimelineSpanModal';
import { CorkboardGridRenderer } from '../CorkboardGridRenderer';
import { createCardImportanceButton } from '../CardImportanceButton';
import { setStickyNoteEditorContent } from '../StickyNoteParagraphEditor';
import type { TimelineBoardDragController } from './TimelineBoardDragController';
import {
	ConfirmDeleteEventModal,
	DRAG_MIME_PENDING_ID,
	type TimelineBoardPlugin,
	type TimelineBoardTimelineManager
} from './TimelineBoardTypes';
import {
	addTimelineMoveToSubmenu,
	bindTimelineInlineDescriptionEditor,
	openTimelineChapterPickerModal,
	openTimelineLorePickerModal,
	openTimelineTypePickerModal,
	runTimelineCardAsyncAction
} from './TimelineEventCardActions';

export interface TimelineBoardSidebarParams {
	app: App;
	plugin: TimelineBoardPlugin;
	timelineManager: TimelineBoardTimelineManager;
	container: HTMLElement;
	waterfallLayout: HTMLElement;
	sideCol: HTMLElement;
	bookFolder: string;
	currentBookPath: string;
	allChapters?: TFile[];
	timelineFilePath?: string;
	unscheduled: TFile[];
	pendingEvents: PendingTimelineEvent[];
	foreshadowingMap: Map<string, ParsedForeshadowingEntry[]>;
	configuredTypes: string[];
	allTypeOptions: string[];
	allLoreOptions: string[];
	allEntries?: readonly TimelineEntry[];
	isDescending?: boolean;
	endNodeOptions?: readonly TimelineEndNodeOption[];
	hasActiveTypeFilter: boolean;
	hasActiveLoreFilter: boolean;
	matchesActiveItemFilters: (item: Pick<TimelineItem, 'type' | 'lores'>) => boolean;
	isSidebarCollapsed?: boolean;
	onToggleSidebarCollapse?: () => void;
	isUnscheduledDescending?: boolean;
	onToggleUnscheduledSort?: () => void;
	pendingInputDraft?: string;
	onPendingInputDraftChange?: (draft: string) => void;
	onRequestPendingInputFocus?: () => void;
	onSaveStateChange: (isSaving: boolean) => void;
	reloadBoard: () => void;
	dragController: TimelineBoardDragController;
	resolveLinkToFile?: (link: string) => TFile | null;
}

export function renderTimelineBoardSidebar(params: TimelineBoardSidebarParams): void {
	const {
		app,
		plugin,
		timelineManager,
		container,
		waterfallLayout,
		sideCol,
		bookFolder,
		currentBookPath,
		allChapters = [],
		timelineFilePath,
		unscheduled,
		pendingEvents,
		foreshadowingMap,
		configuredTypes,
		allTypeOptions,
		allLoreOptions,
		allEntries = [],
		isDescending = false,
		endNodeOptions = [],
		hasActiveTypeFilter,
		hasActiveLoreFilter,
		matchesActiveItemFilters,
		isSidebarCollapsed,
		onToggleSidebarCollapse,
		isUnscheduledDescending,
		onToggleUnscheduledSort,
		pendingInputDraft,
		onPendingInputDraftChange,
		onRequestPendingInputFocus,
		onSaveStateChange,
		reloadBoard,
		dragController,
		resolveLinkToFile
	} = params;

	const { pendingInlineSaves, registerPendingInlineSave, awaitPendingInlineSaves, setupDropzone } = dragController;

	const isPhoneSidebar = container.ownerDocument.body.classList.contains('is-phone');
	if (isSidebarCollapsed) {
		sideCol.addClass('is-collapsed');
		waterfallLayout.addClass('is-sidebar-collapsed');
	}
	if (unscheduled.length === 0) {
		sideCol.addClass('is-unscheduled-empty');
	}
	const visiblePendingEvents = (hasActiveTypeFilter || hasActiveLoreFilter)
		? pendingEvents.filter(ev => matchesActiveItemFilters(ev))
		: pendingEvents;
	const hasPendingEvents = visiblePendingEvents.length > 0;
	if (!hasPendingEvents) sideCol.addClass('is-pending-empty');

	const addSidebarToggle = (parent: HTMLElement, expanding: boolean) => {
		const cls = expanding ? 'wn-timeline-sidebar-expand-handle' : 'wn-timeline-sidebar-collapse-btn';
		const control = parent.createDiv('clickable-icon ' + cls);
		control.setAttr('role', 'button');
		control.setAttr('tabindex', '0');
		control.setAttr('aria-expanded', expanding ? 'false' : 'true');
		control.setAttr('aria-label', t(expanding ? 'corkboard.expand-sidebar' : 'corkboard.collapse-sidebar'));
		const icon = isPhoneSidebar
			? (expanding ? 'chevron-up' : 'chevron-down')
			: (expanding ? 'chevron-left' : 'chevron-right');
		setIcon(control, icon);

		const toggleCollapse = (event: Event) => {
			event.stopPropagation();
			onToggleSidebarCollapse?.();
		};
		control.onclick = toggleCollapse;
		control.addEventListener('keydown', (event) => {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			toggleCollapse(event);
		});
	};

	addSidebarToggle(sideCol, true);

	// Sidebar Dropzone: chapters return to unscheduled, scheduled events return to pending
	setupDropzone(sideCol, [], { acceptScheduledEventToPending: true });

	const panesContainer = sideCol.createDiv('wn-timeline-sidebar-panes');

	// Pane 1: Pending Events (Desktop Top / Mobile Left)
	const pendingPane = panesContainer.createDiv('wn-timeline-sidebar-pane wn-timeline-pending-pane');
	const pendingHeader = pendingPane.createDiv('wn-timeline-sidebar-header wn-timeline-pending-header');
	const pendingTitleGroup = pendingHeader.createDiv('wn-timeline-sidebar-title-group');
	if (!isPhoneSidebar) {
		addSidebarToggle(pendingTitleGroup, false);
	} else if (unscheduled.length === 0) {
		addSidebarToggle(pendingHeader, false);
	}
	pendingTitleGroup.createSpan({ text: t('timeline.pending-events') });
	pendingTitleGroup.createSpan({ text: ` (${visiblePendingEvents.length})`, cls: 'wn-timeline-sidebar-count' });

	const quickAddRow = pendingPane.createDiv('wn-timeline-pending-quick-add');
	const quickInput = quickAddRow.createEl('input', {
		type: 'text',
		cls: 'wn-timeline-pending-quick-input'
	});
	quickInput.placeholder = t('timeline.pending-quick-add-placeholder');
	quickInput.setAttr('aria-label', t('timeline.pending-quick-add-placeholder'));
	const quickAddButton = quickAddRow.createEl('button', {
		type: 'button',
		cls: 'wn-timeline-pending-quick-button',
		text: t('common.add')
	});
	if (pendingInputDraft) {
		quickInput.value = pendingInputDraft;
	}
	let isQuickComposing = false;
	let isQuickSubmitting = false;
	quickInput.addEventListener('input', () => {
		onPendingInputDraftChange?.(quickInput.value);
	});
	quickInput.addEventListener('compositionstart', () => {
		isQuickComposing = true;
	});
	quickInput.addEventListener('compositionend', () => {
		isQuickComposing = false;
	});
	const submitPendingEvent = (allowEmpty: boolean) => {
		if (isQuickComposing || isQuickSubmitting) return;
		const rawValue = quickInput.value;
		const trimmed = rawValue.trim();
		if (!trimmed && !allowEmpty) return;
		if (!timelineManager.addPendingEvent) return;

		isQuickSubmitting = true;
		quickAddButton.disabled = true;

		new TimelineEventMetaModal(app, {
			title: t('timeline.select-pending-type'),
			typeOptions: allTypeOptions,
			configuredTypes,
			loreOptions: allLoreOptions,
			endNodeOptions,
			onCancel: () => {
				isQuickSubmitting = false;
				quickAddButton.disabled = false;
			},
			onConfirm: async ({ type: selectedType, lores: selectedLores, endNode: selectedEndNode }) => {
				if (pendingInlineSaves.size > 0) {
					const inlineSaveOk = await awaitPendingInlineSaves();
					if (!inlineSaveOk) {
						isQuickSubmitting = false;
						quickAddButton.disabled = false;
						return;
					}
				}
				onSaveStateChange(true);
				let succeeded = false;
				try {
					await timelineManager.addPendingEvent!(
						{
							description: trimmed,
							type: selectedType,
							lores: selectedLores.length > 0 ? selectedLores : undefined,
							endNode: selectedEndNode
						},
						bookFolder
					);
					succeeded = true;
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					showWarningNotice(t('modal.save-failed', { error: msg }));
					Logger.error('[TimelineBoard] addPendingEvent 失败:', err);
				} finally {
					isQuickSubmitting = false;
					quickAddButton.disabled = false;
					onSaveStateChange(false);
					if (succeeded) {
						if (quickInput.value === rawValue) {
							quickInput.value = '';
							onPendingInputDraftChange?.('');
						}
						onRequestPendingInputFocus?.();
						reloadBoard();
					}
				}
			}
		}).open();
	};
	quickAddButton.onclick = () => submitPendingEvent(true);
	quickInput.addEventListener('keydown', (e: KeyboardEvent) => {
		if (e.key !== 'Enter' || isQuickComposing || e.isComposing || (e as { keyCode?: number }).keyCode === 229) return;
		e.preventDefault();
		submitPendingEvent(false);
	});

	if (hasPendingEvents) {
		const pendingList = pendingPane.createDiv('wn-timeline-pending-list');
		for (const pendingEvent of visiblePendingEvents) {
			const card = pendingList.createDiv('wn-timeline-pending-card');
			if (pendingEvent.important) {
				card.addClass('is-important');
			}
			card.setAttribute('draggable', 'true');
			card.setAttribute('data-pending-id', pendingEvent.id);
			const pendingType = pendingEvent.type?.trim() || '';
			const pendingLores = pendingEvent.lores || [];
			const pendingColor = getTimelineTypeColor(pendingType, configuredTypes, allTypeOptions);
			if (pendingColor) {
				card.addClass('has-type-color');
				card.setCssProps({ '--wn-timeline-type-color': pendingColor });
			}

			const openPendingTypePicker = (e?: MouseEvent) => {
				e?.stopPropagation();
				openTimelineTypePickerModal({
					app,
					typeOptions: allTypeOptions,
					configuredTypes,
					currentType: pendingType || undefined,
					pendingInlineSaves,
					awaitPendingInlineSaves,
					onSaveStateChange,
					reloadBoard,
					errorMessage: '[TimelineBoard] 更新待排事件类型失败:',
					onSave: (nextType) => {
						if (!timelineManager.updatePendingEvent) return null;
						return {
							promise: timelineManager.updatePendingEvent(
								pendingEvent.id,
								{ type: nextType || '' },
								bookFolder,
								deepClonePendingEvent(pendingEvent)
							),
							onCommitted: () => { pendingEvent.type = nextType; }
						};
					}
				});
			};

			const openPendingLorePicker = (e?: MouseEvent) => {
				e?.stopPropagation();
				openTimelineLorePickerModal({
					app,
					loreOptions: allLoreOptions,
					selectedLores: pendingLores,
					pendingInlineSaves,
					awaitPendingInlineSaves,
					onSaveStateChange,
					reloadBoard,
					errorMessage: '[TimelineBoard] 更新待排事件设定失败:',
					onSave: (nextLores) => {
						if (!timelineManager.updatePendingEvent) return null;
						return {
							promise: timelineManager.updatePendingEvent(
								pendingEvent.id,
								{ lores: nextLores },
								bookFolder,
								deepClonePendingEvent(pendingEvent)
							),
							onCommitted: () => {
								pendingEvent.lores = nextLores.length > 0 ? nextLores : undefined;
							}
						};
					}
				});
			};

			const openPendingChapterPicker = () => {
				openTimelineChapterPickerModal({
					app,
					plugin,
					bookFolder,
					chapterFiles: allChapters,
					currentChapterValue: pendingEvent.chapter,
					timelineFilePath,
					pendingInlineSaves,
					awaitPendingInlineSaves,
					onSaveStateChange,
					reloadBoard,
					errorMessage: '[TimelineBoard] 更新待排事件关联章节失败:',
					onSave: (selectedLinkTexts) => {
						if (!timelineManager.updatePendingEvent) return null;
						const nextChapterStr = serializeTimelineChapterList(selectedLinkTexts);
						return {
							promise: timelineManager.updatePendingEvent(
								pendingEvent.id,
								{ chapter: nextChapterStr },
								bookFolder,
								deepClonePendingEvent(pendingEvent)
							),
							onCommitted: () => { pendingEvent.chapter = nextChapterStr; }
						};
					}
				});
			};

			const openPendingEndNodePicker = () => {
				if (!timelineManager.updatePendingEvent) return;
				const expectedSnapshot = deepClonePendingEvent(pendingEvent);
				new TimelineEndNodePickerModal(app, {
					title: t('timeline.edit-end-node'),
					nodeOptions: endNodeOptions || [],
					currentEndNode: pendingEvent.endNode?.trim(),
					onSelect: async (nextEndNode) => {
						if (pendingInlineSaves.size > 0 && !await awaitPendingInlineSaves()) return;
						onSaveStateChange(true);
						try {
							await timelineManager.updatePendingEvent!(
								pendingEvent.id,
								{ endNode: nextEndNode },
								bookFolder,
								expectedSnapshot
							);
							reloadBoard();
						} catch (err) {
							Logger.error('[TimelineBoard] 更新待排事件结束节点失败:', err);
						} finally {
							onSaveStateChange(false);
						}
					}
				}).open();
			};

			card.addEventListener('dragstart', (e) => {
				if (e.dataTransfer) {
					e.dataTransfer.effectAllowed = 'move';
					e.dataTransfer.setData(DRAG_MIME_PENDING_ID, pendingEvent.id);
					e.dataTransfer.setData('text/plain', `PendingEvent: ${pendingEvent.description}`);
				}
				card.addClass('is-dragging');
			});
			card.addEventListener('dragend', () => {
				card.removeClass('is-dragging');
			});

			const pendingDescEl = card.createDiv({
				cls: pendingEvent.description.trim() ? 'wn-timeline-item-desc' : 'wn-timeline-item-desc is-empty'
			});
			if (pendingEvent.description.trim()) {
				setStickyNoteEditorContent(pendingDescEl, pendingEvent.description);
			} else {
				pendingDescEl.setText(t('modal.describe-event-placeholder'));
			}

			bindTimelineInlineDescriptionEditor({
				descEl: pendingDescEl,
				getCurrentDescription: () => pendingEvent.description || '',
				errorMessage: '[TimelineBoard] updatePendingEvent 失败:',
				onSaveStateChange,
				registerPendingInlineSave,
				reloadBoard,
				canSave: () => Boolean(timelineManager.updatePendingEvent),
				saveDescription: async (newVal) => {
					await timelineManager.updatePendingEvent!(
						pendingEvent.id,
						{ description: newVal },
						bookFolder,
						deepClonePendingEvent(pendingEvent)
					);
					pendingEvent.description = newVal;
				}
			});

			if (pendingType || pendingLores.length > 0) {
				const pendingTypeRow = card.createDiv('wn-timeline-item-type-row');
				if (pendingType) {
					const pendingTypeBadge = pendingTypeRow.createEl('button', {
						type: 'button',
						cls: 'wn-timeline-type-badge wn-timeline-pending-type-badge',
						text: pendingType
					});
					pendingTypeBadge.setAttr('aria-label', t('timeline.change-event-type'));
					setTooltip(pendingTypeBadge, t('timeline.change-event-type'));
					pendingTypeBadge.onclick = openPendingTypePicker;
				}
				if (pendingLores.length > 0) {
					renderLoreBadges(pendingTypeRow, pendingLores, bookFolder, plugin, true, 0, { colorizeByName: true });
				}
			}

			if (pendingEvent.chapter) {
				const chapters = parseTimelineChapterList(pendingEvent.chapter);
				if (chapters.length > 0) {
					const chapterBadges = card.createDiv('wn-timeline-pending-card-chapters');
					for (const ch of chapters) {
						const isBroken = Boolean(resolveLinkToFile && !resolveLinkToFile(ch));
						const pill = chapterBadges.createSpan({
							cls: isBroken ? 'wn-timeline-pending-chapter-pill is-broken' : 'wn-timeline-pending-chapter-pill',
							text: ChapterSorter.extractWikilinkDisplay(ch)
						});
						if (isBroken) {
							pill.createSpan({
								cls: 'wn-broken-link-tag',
								text: t('timeline.chapter-link-broken-badge')
							});
							setTooltip(pill, t('timeline.chapter-link-broken'));
						}
					}
				}
			}

			const pendingEndNode = pendingEvent.endNode?.trim();
			if (pendingEndNode) {
				card.addClass('has-continues-btn');
				const endLabel = endNodeOptions?.find(opt => opt.ref === pendingEndNode)?.label || pendingEndNode;
				const continuesLabel = t('timeline.continues-to', { node: endLabel });
				const continuesPendingBtn = card.createEl('button', {
					cls: 'clickable-icon wn-timeline-item-continues-btn',
					attr: { type: 'button', 'aria-label': continuesLabel, draggable: 'false' }
				});
				setTooltip(continuesPendingBtn, continuesLabel);
				setIcon(continuesPendingBtn, 'arrow-right-from-line');
				continuesPendingBtn.addEventListener('dragstart', (e) => {
					e.preventDefault();
					e.stopPropagation();
				});
				continuesPendingBtn.onclick = (e: MouseEvent) => {
					e.stopPropagation();
					openPendingEndNodePicker();
				};
			}

			const openPendingDeleteConfirm = () => {
				new ConfirmDeleteEventModal(app, t('modal.confirm-delete-event'), () => {
					void (async () => {
						if (!timelineManager.deletePendingEvent) return;
						if (pendingInlineSaves.size > 0) {
							const inlineSaveOk = await awaitPendingInlineSaves();
							if (!inlineSaveOk) return;
						}
						onSaveStateChange(true);
						try {
							await timelineManager.deletePendingEvent(
								pendingEvent.id,
								bookFolder,
								deepClonePendingEvent(pendingEvent)
							);
						} catch (err) {
							Logger.error('[TimelineBoard] deletePendingEvent 失败:', err);
						} finally {
							onSaveStateChange(false);
							reloadBoard();
						}
					})();
				}).open();
			};

			const buildPendingActionsMenu = (): Menu => {
				const menu = new Menu();
				menu.addItem((item) => {
					item.setTitle(t('timeline.link-chapters'))
						.setIcon('file-text')
						.onClick(() => {
							openPendingChapterPicker();
						});
				});
				menu.addItem((item) => {
					item.setTitle(t('timeline.edit-event-lore'))
						.setIcon('book-open')
						.onClick(() => {
							openPendingLorePicker();
						});
				});
				menu.addItem((item) => {
					item.setTitle(pendingType ? t('timeline.change-event-type') : t('timeline.set-event-type'))
						.setIcon('tag')
						.onClick(() => {
							openPendingTypePicker();
						});
				});
				menu.addItem((item) => {
					item.setTitle(t('timeline.edit-end-node'))
						.setIcon('arrow-right-from-line')
						.onClick(() => {
							openPendingEndNodePicker();
						});
				});
				if (timelineManager.placePendingEventIntoNode && allEntries.length > 0) {
					addTimelineMoveToSubmenu(menu, {
						allEntries,
						isDescending: Boolean(isDescending),
						onSelectNode: (targetEntryIndex) => runTimelineCardAsyncAction(
							{
								pendingInlineSaves,
								awaitPendingInlineSaves,
								onSaveStateChange,
								reloadBoard,
								errorMessage: '[TimelineBoard] placePendingEventIntoNode 失败:'
							},
							() => {
								const targetEntry = allEntries[targetEntryIndex];
								if (!targetEntry) return null;
								return timelineManager.placePendingEventIntoNode!(
									pendingEvent.id,
									targetEntryIndex,
									undefined,
									bookFolder,
									deepClonePendingEvent(pendingEvent),
									deepCloneEntry(targetEntry)
								).then(() => undefined);
							},
							(err) => {
								if (err instanceof Error && err.message === t('timeline.pending-empty-error')) {
									showPluginNotice(err.message);
								}
							}
						)
					});
				}
				menu.addSeparator();
				menu.addItem((item) => {
					item.setTitle(t('common.delete'))
						.setIcon('trash')
						.setWarning(true)
						.onClick(() => {
							openPendingDeleteConfirm();
						});
				});
				return menu;
			};

			const actions = card.createDiv('wn-timeline-item-actions');
			createCardImportanceButton({
				container: actions,
				isImportant: Boolean(pendingEvent.important),
				cardEl: pendingDescEl,
				onToggle: async (important) => {
					if (pendingInlineSaves.size > 0 && !await awaitPendingInlineSaves()) {
						throw new Error('Timeline inline save failed');
					}
					if (!timelineManager.updatePendingEvent) return;
					onSaveStateChange(true);
					try {
						const save = timelineManager.updatePendingEvent(
							pendingEvent.id, { important }, bookFolder, deepClonePendingEvent(pendingEvent)
						).then(() => {
							pendingEvent.important = important;
							if (important) {
								card.addClass('is-important');
							} else {
								card.removeClass('is-important');
							}
						});
						registerPendingInlineSave(save.then(() => true, () => false));
						await save;
					} finally {
						onSaveStateChange(false);
					}
				}
			});

			const morePendingBtn = actions.createEl('button', {
				type: 'button',
				cls: 'clickable-icon wn-timeline-item-more-btn',
				attr: {
					'aria-label': t('timeline.event-actions'),
					draggable: 'false'
				}
			});
			setTooltip(morePendingBtn, t('timeline.event-actions'));
			setIcon(morePendingBtn, 'more-horizontal');
			morePendingBtn.addEventListener('dragstart', (e) => {
				e.preventDefault();
				e.stopPropagation();
			});
			morePendingBtn.addEventListener('keydown', (e: KeyboardEvent) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.stopPropagation();
				}
			});
			morePendingBtn.onclick = (e: MouseEvent) => {
				e.stopPropagation();
				const menu = buildPendingActionsMenu();
				const rect = morePendingBtn.getBoundingClientRect();
				menu.showAtPosition({ x: rect.left, y: rect.bottom }, morePendingBtn.ownerDocument);
			};

			card.addEventListener('contextmenu', (e: MouseEvent) => {
				if (pendingDescEl.hasClass('is-editing')) return;
				e.preventDefault();
				e.stopPropagation();
				const menu = buildPendingActionsMenu();
				menu.showAtMouseEvent(e);
			});
		}
	}

	// Pane 2: Unscheduled Chapters (Desktop Bottom / Mobile Right)
	const unscheduledPane = panesContainer.createDiv({
		cls: unscheduled.length === 0
			? 'wn-timeline-sidebar-pane wn-timeline-unscheduled-pane is-empty'
			: 'wn-timeline-sidebar-pane wn-timeline-unscheduled-pane'
	});
	const unscheduledHeader = unscheduledPane.createDiv('wn-timeline-sidebar-header wn-timeline-unscheduled-header');
	const titleGroup = unscheduledHeader.createDiv('wn-timeline-sidebar-title-group');
	titleGroup.createSpan({ text: t('corkboard.unscheduled-chapters') });
	titleGroup.createSpan({ text: ` (${unscheduled.length})`, cls: 'wn-timeline-sidebar-count' });

	const headerActions = isPhoneSidebar && unscheduled.length > 0
		? unscheduledHeader.createDiv('wn-timeline-sidebar-header-actions')
		: unscheduledHeader;
	const sortToggle = headerActions.createDiv('clickable-icon wn-workbench-sort-toggle');
	sortToggle.setAttr('role', 'button');
	sortToggle.setAttr('tabindex', '0');
	const label = isUnscheduledDescending ? t('corkboard.sort-descending') : t('corkboard.sort-ascending');
	sortToggle.setAttr('aria-label', label);
	sortToggle.setAttr('aria-pressed', isUnscheduledDescending ? 'true' : 'false');
	setIcon(sortToggle, isUnscheduledDescending ? 'arrow-down-narrow-wide' : 'arrow-up-wide-narrow');

	const toggleSort = (event?: Event) => {
		if (event) {
			event.stopPropagation();
		}
		if (onToggleUnscheduledSort) {
			onToggleUnscheduledSort();
		}
	};
	sortToggle.onclick = (e) => toggleSort(e);
	sortToggle.addEventListener('keydown', (event) => {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			event.stopPropagation();
			toggleSort(event);
		}
	});

	if (headerActions !== unscheduledHeader) {
		addSidebarToggle(headerActions, false);
	}

	const unscheduledList = unscheduledPane.createDiv('wn-timeline-unscheduled-list');
	const sideGrid = unscheduledList.createDiv('wn-corkboard-grid');

	const displayUnscheduled = getDeterministicChapterDisplayOrder(unscheduled, {
		currentBookPath,
		isDescending: !!isUnscheduledDescending,
		enableSmartChapterSort: plugin.settings.enableSmartChapterSort,
		customSortOrder: plugin.settings.customSortOrder
	});

	CorkboardGridRenderer.render({
		app, plugin, container: sideGrid, files: displayUnscheduled, foreshadowingMap, draggable: true, currentBookPath, onSaveStateChange,
		groupVolumeCards: false
	});
	if (sideGrid.children[0]?.classList.contains('wn-corkboard-volume-header')) {
		unscheduledList.addClass('is-volume-first');
	}
}
