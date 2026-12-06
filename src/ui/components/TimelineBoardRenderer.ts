import { showPluginNotice } from '../../services/PluginNoticeService';
import type { TFile } from 'obsidian';
import { setIcon, setTooltip, Menu } from 'obsidian';
import {
	deepCloneEntry,
	deepClonePendingEvent,
	deepCloneSpan,
	filterTimelineEntries,
	filterTimelineSpans,
	getTimelineEntryItems,
	getTimelineEntryLocateCandidates,
	getTimelineEntryLores,
	getTimelineEntryTypes,
	getTimelineItemLores,
	getTimelineItemType,
	getTimelineNodeDisplayTime,
	parseTimelineChapterList,
	resolveTimelineNodeRefIndex,
	type PendingTimelineEvent,
	type TimelineEntry,
	type TimelineItem,
	type TimelineSpan
} from '../../services/TimelineManager';
import { CorkboardGridRenderer } from './CorkboardGridRenderer';
import { TimelineAddModal } from '../TimelineAddModal';
import { TimelineEditModal } from '../TimelineEditModal';
import { TimelineLorePickerModal, TimelineTypePickerModal } from '../TimelineTypePickerModal';
import { TimelineEndNodePickerModal, TimelineSpanModal, buildTimelineNodeRefOptions } from '../TimelineSpanModal';
import type { TimelineNodeOption } from './TimelineFormComponent';
import { t } from '../../i18n';
import { Logger } from '../../utils/Logger';
import { smartLocateAndHighlight } from '../../utils/leaf';
import { ChapterSorter } from '../../services/ChapterSorter';
import { collectTimelineTypeOptions, getTimelineTypeColor } from '../../utils/timelineColors';
import { createCardImportanceButton } from './CardImportanceButton';
import { setupStickyNoteParagraphEditor, teardownStickyNoteParagraphEditor, setStickyNoteEditorContent } from './StickyNoteParagraphEditor';
import { renderLoreBadges } from '../../utils/badge';
import { renderTrajectoryMode } from './TrajectoryBoardRenderer';
import {
	ConfirmDeleteEventModal,
	DRAG_MIME_ENTRY_INDEX,
	DRAG_MIME_EVENT_INDEX,
	DRAG_MIME_EVENT_TIME,
	focusTimelineDescriptionEnd,
	getPlaintextContent,
	type TimelineBoardOptions,
	type TimelineEventRef,
	type TimelineInsertAnchorProvider
} from './timeline/TimelineBoardTypes';
import { createTimelineBoardDragController } from './timeline/TimelineBoardDragController';
import { eventRefKey as eventKey, groupTimelineChapters } from './timeline/TimelineBoardGrouping';
import { renderTimelineBoardSidebar } from './timeline/TimelineBoardSidebar';
import { renderWaterfallSpanGutter, type WaterfallSpanningItem } from './timeline/TimelineWaterfallSpans';

export type {
	TimelineBoardTimelineManager,
	TimelineBoardCharacterManager,
	TimelineBoardSettings,
	TimelineBoardPlugin,
	TimelineBoardOptions
} from './timeline/TimelineBoardTypes';

export class TimelineBoardRenderer {
	static async render(options: TimelineBoardOptions): Promise<void> {
		const {
			app,
			plugin,
			container,
			files,
			foreshadowingMap,
			currentBookPath,
			currentTimelineFilter = [],
			currentTimelineLoreFilter,
			onSaveStateChange,
			reloadBoard,
			getChapterEvents,
			isDescending = false,
			isUnscheduledDescending,
			onToggleUnscheduledSort,
			isSidebarCollapsed,
			onToggleSidebarCollapse,
			pendingInputDraft = '',
			onPendingInputDraftChange,
			onRequestPendingInputFocus,
			isTrajectoryMode
		} = options;

		const tStart = performance.now();
		const timelineManager = plugin.timelineManager;
		const bookFolder = currentBookPath === '/' ? '' : (currentBookPath || '');
		let entries: TimelineEntry[] | null;
		let pendingEvents: PendingTimelineEvent[] = options.loadedPendingEvents ? options.loadedPendingEvents.map(deepClonePendingEvent) : [];
		let spans: TimelineSpan[] = options.loadedSpans ? options.loadedSpans.map(deepCloneSpan) : [];
		if (options.loadedEntries !== undefined) {
			entries = options.loadedEntries;
		} else if (timelineManager.loadDocument) {
			const loadedDoc = await timelineManager.loadDocument(bookFolder);
			entries = loadedDoc ? loadedDoc.entries : null;
			if (options.loadedPendingEvents === undefined) {
				pendingEvents = loadedDoc ? loadedDoc.pendingEvents : [];
			}
			if (options.loadedSpans === undefined) {
				spans = loadedDoc ? (loadedDoc.spans || []) : [];
			}
		} else {
			entries = await timelineManager.loadEntries(bookFolder);
		}
		const tEntries = performance.now();
		Logger.info(`[Perf Phase] Timeline.loadEntries: ${(tEntries - tStart).toFixed(2)}ms`);

		const allEntries = entries ? [...entries] : [];
		const configuredTypes = plugin.settings.timeline?.defaultTypes || [];
		const allTypeOptions = collectTimelineTypeOptions(configuredTypes, allEntries, [...pendingEvents, ...spans]);
		const loreEntries = plugin.characterManager?.getLoreEntriesInFileOrder?.(bookFolder) || [];
		const canonicalBookLores = loreEntries.length > 0
			? loreEntries.map(e => e.heading)
			: (plugin.characterManager?.getCharactersForBook?.(bookFolder) || []);
		const allLoreOptions = [...new Set([
			...canonicalBookLores,
			...allEntries.flatMap(e => getTimelineEntryLores(e)),
			...pendingEvents.flatMap(p => p.lores || [])
		])];
		const nodeRefOptions = buildTimelineNodeRefOptions(allEntries);
		const existingNodeOptions: TimelineNodeOption[] = allEntries.map(e => ({
			time: e.time,
			nodeId: e.nodeId,
			timePending: e.timePending,
			type: e.type,
			lores: getTimelineEntryLores(e)
		}));
		const openCreateSpanModal = (beforeSave?: () => Promise<boolean>): void => {
			if (!timelineManager.addSpan) return;
			if (nodeRefOptions.length === 0) {
				showPluginNotice(t('timeline.no-nodes-available'));
				return;
			}
			new TimelineSpanModal(app, {
				nodeOptions: nodeRefOptions,
				typeOptions: allTypeOptions,
				onSubmit: async (payload) => {
					if (beforeSave && !(await beforeSave())) return;
					onSaveStateChange(true);
					try {
						await timelineManager.addSpan!(payload, bookFolder);
					} finally {
						onSaveStateChange(false);
						reloadBoard();
					}
				}
			}).open();
		};
		const openEditSpanModal = (targetSpan: TimelineSpan, beforeSave?: () => Promise<boolean>): void => {
			if (!timelineManager.updateSpan) return;
			const expectedSnapshot = deepCloneSpan(targetSpan);
			new TimelineSpanModal(app, {
				initialSpan: expectedSnapshot,
				nodeOptions: nodeRefOptions,
				typeOptions: allTypeOptions,
				onSubmit: async (payload) => {
					if (beforeSave && !(await beforeSave())) return;
					onSaveStateChange(true);
					try {
						await timelineManager.updateSpan!(targetSpan.id, payload, bookFolder, expectedSnapshot);
					} finally {
						onSaveStateChange(false);
						reloadBoard();
					}
				},
				onDelete: timelineManager.deleteSpan
					? async () => {
						if (beforeSave && !(await beforeSave())) return;
						onSaveStateChange(true);
						try {
							await timelineManager.deleteSpan!(targetSpan.id, bookFolder, expectedSnapshot);
						} finally {
							onSaveStateChange(false);
							reloadBoard();
						}
					}
					: undefined
			}).open();
		};
		const openEditItemEndNodeModal = (
			targetEntry: TimelineEntry,
			targetOriginalIndex: number,
			targetItemIdx: number,
			beforeSave?: () => Promise<boolean>
		): void => {
			const entryItems = getTimelineEntryItems(targetEntry, { ensureNonEmpty: true });
			const currentItem = entryItems[targetItemIdx];
			if (!currentItem) return;
			new TimelineEndNodePickerModal(app, {
				title: t('timeline.edit-end-node'),
				nodeOptions: nodeRefOptions,
				currentEndNode: currentItem.endNode,
				onSelect: async (nextEndNode) => {
					if (beforeSave && !(await beforeSave())) return;
					const originalEntry = deepCloneEntry(targetEntry);
					const updatedItems = entryItems.map((it, idx) => ({
						...it,
						type: getTimelineItemType(it, targetEntry) || '',
						lores: getTimelineItemLores(it, targetEntry),
						endNode: idx === targetItemIdx ? nextEndNode : it.endNode
					}));
					const updatedEntry: TimelineEntry = {
						...targetEntry,
						items: updatedItems
					};
					onSaveStateChange(true);
					try {
						await timelineManager.updateEntry(targetOriginalIndex, updatedEntry, bookFolder, originalEntry);
					} catch (err) {
						Logger.error('[TimelineBoard] 更新事件结束节点失败:', err);
					} finally {
						onSaveStateChange(false);
						reloadBoard();
					}
				}
			}).open();
		};
		const activeTypeFilterSet = new Set(currentTimelineFilter);
		const hasActiveTypeFilter = activeTypeFilterSet.size > 0;
		const activeLoreFilterSet = currentTimelineLoreFilter instanceof Set
			? currentTimelineLoreFilter
			: new Set(currentTimelineLoreFilter || []);
		const hasActiveLoreFilter = activeLoreFilterSet.size > 0;
		const matchesActiveItemFilters = (item: Pick<TimelineItem, 'type' | 'lores'>, entry?: Pick<TimelineEntry, 'type' | 'lores' | 'items'>): boolean => {
			if (hasActiveTypeFilter && !activeTypeFilterSet.has(getTimelineItemType(item, entry))) {
				return false;
			}
			if (hasActiveLoreFilter) {
				const itemLores = getTimelineItemLores(item, entry);
				if (!itemLores.some(l => activeLoreFilterSet.has(l))) {
					return false;
				}
			}
			return true;
		};

		if (entries) {
			entries = filterTimelineEntries(entries, currentTimelineFilter, currentTimelineLoreFilter);
		}

		const displayEntries = (entries && isDescending) ? [...entries].reverse() : (entries ? [...entries] : []);
		const entryIndexByEntry = new Map<TimelineEntry, number>(
			allEntries.map((entry, index) => [entry, index])
		);

		const timelineFile = timelineManager.getTimelineFile(bookFolder);
		const timelineSource = timelineFile ? { file: timelineFile, path: timelineFile.path } : undefined;
		const chapterIndex = ChapterSorter.createReferenceIndex(
			app,
			plugin,
			bookFolder,
			{ eligibleChapters: files, sourcePath: timelineFile?.path }
		);

		const resolveLinkToFile = (link: string): TFile | null => {
			return chapterIndex.resolve(link);
		};

		const openTimelineEntry = async (entry: TimelineEntry, entryIndex: number): Promise<void> => {
			if (!timelineFile) {
				showPluginNotice(t('common.file-not-found', { name: t('common.default-timeline-filename') }));
				return;
			}
			const content = await app.vault.cachedRead(timelineFile);
			const matchStartGlobal = timelineManager.findEntryHeadingOffset(content, entryIndex, bookFolder);
			const fallbackLine = matchStartGlobal === undefined ? undefined : content.slice(0, matchStartGlobal).split('\n').length - 1;
			await smartLocateAndHighlight(
				app,
				timelineFile,
				getTimelineEntryLocateCandidates(entry),
				{ splitIfNew: true, fallbackLine, matchStartGlobal }
			);
		};

		if (isTrajectoryMode) {
			renderTrajectoryMode({
				ownerComponent: options.ownerComponent,
				sourceLeaf: options.sourceLeaf,
				currentBookPath: options.currentBookPath,
				bookFolder,
				loreBadgePlugin: plugin,
				app,
				container,
				displayEntries,
				allTypes: allTypeOptions,
				allLores: allLoreOptions,
				resolveLinkToFile,
				allEntries,
				onUpdateEntry: async (index: number, entry: TimelineEntry, expectedEntry?: TimelineEntry) => {
					await timelineManager.updateEntry(index, entry, bookFolder, expectedEntry);
				},
				onOpenEntry: openTimelineEntry,
				onSaveStateChange,
				reloadBoard,
				typeFilter: currentTimelineFilter,
				loreFilter: currentTimelineLoreFilter,
				laneMode: options.trajectoryLaneMode,
				onToggleLaneMode: options.onToggleTrajectoryLaneMode,
				showChapterSummary: options.showTrajectoryChapterSummary,
				onToggleChapterSummary: options.onToggleTrajectoryChapterSummary,
				spans,
				onEditSpan: timelineManager.updateSpan ? (span) => openEditSpanModal(span) : undefined
			});
			const tTraj = performance.now();
			Logger.info(`[Perf Phase] Timeline.trajectoryMode: ${(tTraj - tEntries).toFixed(2)}ms`);
			return;
		}

		const displayPositionByEntryIndex = new Map<number, number>();
		displayEntries.forEach((entry, position) => {
			const entryIndex = entryIndexByEntry.get(entry);
			if (entryIndex !== undefined) displayPositionByEntryIndex.set(entryIndex, position);
		});
		// Find chapters mapped to each event -> itemIndex. Keys are file.path.
		const chapterToEventMap = new Map<string, TimelineEventRef[]>();

		for (const entry of displayEntries) {
			const entryIndex = entryIndexByEntry.get(entry);
			if (entryIndex === undefined) continue;
			const entryItems = getTimelineEntryItems(entry);
			for (let i = 0; i < entryItems.length; i++) {
				const item = entryItems[i];
				if (!matchesActiveItemFilters(item, entry)) {
					continue;
				}
				const chaps = parseTimelineChapterList(item.chapter);
				for (const c of chaps) {
					const matchedFile = resolveLinkToFile(c);
					const mapKey = matchedFile ? matchedFile.path : c;
					if (!chapterToEventMap.has(mapKey)) {
						chapterToEventMap.set(mapKey, []);
					}
					const list = chapterToEventMap.get(mapKey)!;
					if (!list.find(m => m.entryIndex === entryIndex && m.itemIndex === i)) {
						list.push({ time: entry.time, itemIndex: i, entryIndex });
					}
				}
			}
		}

		const tLinkResolve = performance.now();
		Logger.info(`[Perf Phase] Timeline.linkResolution: ${(tLinkResolve - tEntries).toFixed(2)}ms`);

		// Waterfall Layout
		const waterfallLayout = container.createDiv('wn-timeline-waterfall-layout');
		const mainCol = waterfallLayout.createDiv('wn-timeline-waterfall-main');
		const sideCol = waterfallLayout.createDiv('wn-timeline-waterfall-sidebar');

		const dragController = createTimelineBoardDragController({
			app,
			ownerComponent: options.ownerComponent,
			timelineManager,
			bookFolder,
			allEntries,
			displayEntries,
			displayPositionByEntryIndex,
			pendingEvents,
			isDescending: Boolean(isDescending),
			waterfallLayout,
			mainCol,
			onSaveStateChange,
			reloadBoard
		});
		const {
			canSortNodes,
			pendingInlineSaves,
			registerPendingInlineSave,
			awaitPendingInlineSaves,
			setupNodeDropzone,
			setupNodeHandle,
			setupPendingSlotDropzone,
			setupDropzone
		} = dragController;
		let isNodeActionLaunching = false;

		const { unscheduled, fileGroups } = groupTimelineChapters({
			files,
			timelineFile,
			displayEntries,
			entryIndexByEntry,
			displayPositionByEntryIndex,
			chapterToEventMap,
			getChapterEvents
		});

		const nodeElByDisplayPos = new Map<number, HTMLElement>();
		const waterfallSpanningItems: WaterfallSpanningItem[] = [];
		const flushInlineSavesIfNeeded = async (): Promise<boolean> => {
			if (pendingInlineSaves.size > 0) {
				return await awaitPendingInlineSaves();
			}
			return true;
		};

		if (displayEntries.length > 0) {
			if (timelineManager.addSpan && nodeRefOptions.length > 0) {
				const addSpanRow = mainCol.createDiv('wn-timeline-add-span-row');
				const addSpanBtn = addSpanRow.createDiv({ cls: 'wn-timeline-add-node-btn wn-timeline-add-span-btn' });
				addSpanBtn.setAttribute('role', 'button');
				addSpanBtn.tabIndex = 0;
				addSpanBtn.textContent = t('timeline.new-major-event');
				const launchCreateSpan = () => openCreateSpanModal(flushInlineSavesIfNeeded);
				addSpanBtn.onclick = launchCreateSpan;
				addSpanBtn.onkeydown = (e: KeyboardEvent) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						launchCreateSpan();
					}
				};
			}

			const firstDisplayEntry = displayEntries[0];
			const firstEntryIndex = entryIndexByEntry.get(firstDisplayEntry);
			if (firstEntryIndex !== undefined) {
				const startSlot = mainCol.createDiv('wn-timeline-node-slot is-start');
				setupPendingSlotDropzone(
					startSlot,
					() => (!isDescending
						? { beforeEntryIndex: firstEntryIndex, expectedBeforeEntry: deepCloneEntry(firstDisplayEntry) }
						: { afterEntryIndex: firstEntryIndex, expectedAfterEntry: deepCloneEntry(firstDisplayEntry) })
				);
				if (canSortNodes) {
					setupNodeDropzone(startSlot, firstEntryIndex, 'before');
				}
			}

			for (let i = 0; i < displayEntries.length; i++) {
				const entry = displayEntries[i];
				const entryIndex = entryIndexByEntry.get(entry);
				if (entryIndex === undefined) continue;

				// 1. The main node container
				const nodeDiv = mainCol.createDiv('wn-timeline-node');
				nodeElByDisplayPos.set(i, nodeDiv);
				if (canSortNodes) {
					setupNodeDropzone(nodeDiv, entryIndex);
				}
				const titleDiv = nodeDiv.createDiv({ cls: 'wn-timeline-node-title' });
				const nodeHandle = titleDiv.createSpan({
					cls: canSortNodes ? 'wn-timeline-node-handle is-sortable' : 'wn-timeline-node-handle'
				});
				if (canSortNodes) {
					setupNodeHandle(nodeHandle, nodeDiv, entryIndex);
				}
				if (entry.type && (!entry.items || entry.items.length === 0)) {
					const emptyNodeBadge = titleDiv.createSpan({ text: entry.type, cls: 'wn-timeline-type-badge' });
					const emptyNodeColor = getTimelineTypeColor(entry.type, configuredTypes, allTypeOptions);
					if (emptyNodeColor) {
						emptyNodeBadge.setCssProps({ '--wn-timeline-type-color': emptyNodeColor });
					}
				}
				if (entry.lores && entry.lores.length > 0 && (!entry.items || entry.items.length === 0)) {
					const loreContainer = titleDiv.createSpan({ cls: 'wn-timeline-node-lore-badges' });
					renderLoreBadges(loreContainer, entry.lores, bookFolder, plugin, true, 0, { colorizeByName: true });
				}
				const displayTime = getTimelineNodeDisplayTime(entry);
				const timeSpan = titleDiv.createSpan({
					cls: entry.timePending ? 'wn-timeline-node-time-text is-time-pending' : 'wn-timeline-node-time-text',
					text: displayTime
				});
				timeSpan.title = t('common.jump-to-entry');
				timeSpan.onclick = async (e) => {
					e.stopPropagation();
					await openTimelineEntry(entry, entryIndex);
				};
				setupDropzone(titleDiv, [], {
					pendingInsertTarget: { entryIndex, itemIndex: 0 },
					allowChapterDrop: false
				});

				const actionsBtn = titleDiv.createEl('button', {
					cls: 'clickable-icon wn-timeline-node-actions-btn'
				});
				actionsBtn.setAttr('type', 'button');
				actionsBtn.setAttr('aria-label', t('timeline.node-actions'));
				actionsBtn.setAttr('aria-haspopup', 'menu');
				setTooltip(actionsBtn, t('timeline.node-actions'));
				setIcon(actionsBtn, 'ellipsis');
				actionsBtn.addEventListener('dragstart', (e) => e.stopPropagation());

				const launchEditNodeModal = (): void => {
					if (isNodeActionLaunching) {
						return;
					}
					isNodeActionLaunching = true;
					const targetBookFolder = bookFolder;
					void (async () => {
						try {
							if (pendingInlineSaves.size > 0) {
								const inlineSaveOk = await awaitPendingInlineSaves();
								if (!inlineSaveOk) {
									return;
								}
							}

							const targetIndex = entryIndex;
							const originalEntrySnapshot = deepCloneEntry(entry);

							new TimelineEditModal({
								app,
								context: plugin,
								folderPath: targetBookFolder,
								initialEntry: originalEntrySnapshot,
								typeOptions: allTypeOptions,
								endNodeOptions: nodeRefOptions,
								onSubmit: async (updated: TimelineEntry) => {
									onSaveStateChange(true);
									try {
										if (!timelineSource) {
											const message = t('common.no-files-hint', { type: t('setting.timeline') });
											showPluginNotice(message);
											throw new Error(message);
										}
										const result = await timelineManager.updateEntry(targetIndex, updated, targetBookFolder, originalEntrySnapshot, timelineSource);
										if (!result) {
											const hasFile = Boolean(timelineManager.getTimelineFile(targetBookFolder));
											const msg = !hasFile
												? t('common.no-files-hint', { type: t('setting.timeline') })
												: t('timeline.conflict-notice');
											showPluginNotice(msg);
											throw new Error(msg);
										}
										reloadBoard();
									} finally {
										onSaveStateChange(false);
									}
								}
							}).open();
						} catch (err) {
							Logger.error('[TimelineBoard] 打开节点编辑对话框失败:', err);
						} finally {
							isNodeActionLaunching = false;
						}
					})();
				};

				const launchDeleteNodeConfirm = (): void => {
					if (isNodeActionLaunching) {
						return;
					}
					isNodeActionLaunching = true;
					const targetBookFolder = bookFolder;
					void (async () => {
						try {
							if (pendingInlineSaves.size > 0) {
								const inlineSaveOk = await awaitPendingInlineSaves();
								if (!inlineSaveOk) {
									return;
								}
							}

							const targetIndex = entryIndex;
							const originalEntrySnapshot = deepCloneEntry(entry);
							const snapshotDisplayTime = getTimelineNodeDisplayTime(originalEntrySnapshot);
							const eventCount = getTimelineEntryItems(originalEntrySnapshot).length;
							const confirmTitle = t('timeline.confirm-delete-node', { time: snapshotDisplayTime });
							const confirmDesc = t('timeline.confirm-delete-node-desc', { count: eventCount });

							new ConfirmDeleteEventModal(app, confirmTitle, () => {
								void (async () => {
									if (pendingInlineSaves.size > 0) {
										const inlineSaveOk = await awaitPendingInlineSaves();
										if (!inlineSaveOk) {
											return;
										}
									}
									onSaveStateChange(true);
									let shouldReload = false;
									try {
										if (!timelineSource) {
											const message = t('common.no-files-hint', { type: t('setting.timeline') });
											showPluginNotice(message);
											return;
										}
										await timelineManager.deleteEntry(targetIndex, targetBookFolder, originalEntrySnapshot, timelineSource);
										shouldReload = true;
									} catch (err) {
										Logger.error('[TimelineBoard] 删除时间节点失败:', err);
										const msg = err instanceof Error ? err.message : String(err);
										if (msg !== t('timeline.conflict-notice')) {
											showPluginNotice(t('modal.save-failed', { error: msg }));
										}
										shouldReload = true;
									} finally {
										onSaveStateChange(false);
										if (shouldReload) {
											reloadBoard();
										}
									}
								})();
							}, confirmDesc).open();
						} catch (err) {
							Logger.error('[TimelineBoard] 打开节点删除确认对话框失败:', err);
						} finally {
							isNodeActionLaunching = false;
						}
					})();
				};

				const openNodeActionsMenu = (): void => {
					const menu = new Menu();
					menu.addItem((item) => {
						item.setTitle(t('timeline.edit-node'))
							.setIcon('pencil')
							.onClick(() => {
								launchEditNodeModal();
							});
					});
					menu.addItem((item) => {
						item.setTitle(t('timeline.delete-node'))
							.setIcon('trash')
							.setWarning(true)
							.onClick(() => {
								launchDeleteNodeConfirm();
							});
					});
					const rect = actionsBtn.getBoundingClientRect();
					menu.showAtPosition({ x: rect.left, y: rect.bottom }, actionsBtn.ownerDocument);
				};

				actionsBtn.addEventListener('keydown', (e: KeyboardEvent) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.stopPropagation();
					}
				});
				actionsBtn.onclick = (e: MouseEvent) => {
					e.stopPropagation();
					openNodeActionsMenu();
				};

				// 2. Render each item row (sub-lane) or empty structural node dropzone
				const items: TimelineItem[] = getTimelineEntryItems(entry);
				const visibleItemIndices = items
					.map((item, index) => ({ item, index }))
					.filter(({ item }) => matchesActiveItemFilters(item, entry))
					.map(({ index }) => index);

				if (visibleItemIndices.length === 0) {
					const emptyNodeZone = nodeDiv.createDiv({
						cls: 'wn-timeline-empty-node-dropzone',
						text: t('timeline.empty-node-hint')
					});
					setupDropzone(
						emptyNodeZone,
						[{ time: entry.time, entryIndex, itemIndex: 0 }],
						{ pendingInsertTarget: { entryIndex, itemIndex: 0 } }
					);
				}

				for (let visibleIndex = 0; visibleIndex < visibleItemIndices.length; visibleIndex++) {
					const itemIdx = visibleItemIndices[visibleIndex];
					const itemRow = nodeDiv.createDiv('wn-timeline-item-row');
					itemRow.setAttribute('draggable', 'true');
					itemRow.addEventListener('dragstart', (e) => {
						if (e.dataTransfer) {
							e.dataTransfer.effectAllowed = 'move';
							e.dataTransfer.setData(DRAG_MIME_EVENT_TIME, entry.time);
							e.dataTransfer.setData(DRAG_MIME_ENTRY_INDEX, String(entryIndex));
							e.dataTransfer.setData(DRAG_MIME_EVENT_INDEX, itemIdx.toString());
							e.dataTransfer.setData('text/plain', `Event: ${displayTime}`);
						}
						const dragWin = itemRow.ownerDocument?.defaultView ?? window;
						dragWin.setTimeout(() => {
							if (itemRow.isConnected !== false) {
								itemRow.addClass('is-dragging');
							}
						}, 0);
					});
					itemRow.addEventListener('dragend', () => {
						itemRow.removeClass('is-dragging');
					});

					// Description box
					const descShell = itemRow.createDiv('wn-timeline-item-desc-shell');
					const itemType = getTimelineItemType(items[itemIdx], entry);
					const itemLores = getTimelineItemLores(items[itemIdx], entry);
					const itemTypeColor = getTimelineTypeColor(itemType, configuredTypes, allTypeOptions);
					if (itemTypeColor) {
						descShell.addClass('has-type-color');
						descShell.setCssProps({ '--wn-timeline-type-color': itemTypeColor });
					}

					const openItemTypePicker = (e: MouseEvent) => {
						e.stopPropagation();
						new TimelineTypePickerModal(app, {
							title: t('timeline.change-event-type'),
							typeOptions: allTypeOptions,
							currentType: itemType || undefined,
							onSelect: async (nextType) => {
								if (pendingInlineSaves.size > 0 && !await awaitPendingInlineSaves()) {
									return;
								}
								const originalIndex = entryIndex;
								const currentItems = entry.items?.length ? entry.items : items;
								const originalEntry = deepCloneEntry(entry);
								const updatedItems = currentItems.map((it, idx) => ({
									...it,
									type: idx === itemIdx ? (nextType || '') : (getTimelineItemType(it, entry) || ''),
									lores: getTimelineItemLores(it, entry)
								}));
								const updatedEntry: TimelineEntry = {
									...entry,
									items: updatedItems
								};
								onSaveStateChange(true);
								try {
									await timelineManager.updateEntry(originalIndex, updatedEntry, bookFolder, originalEntry);
								} catch (err) {
									Logger.error('[TimelineBoard] 更新事件类型失败:', err);
								} finally {
									onSaveStateChange(false);
									reloadBoard();
								}
							}
						}).open();
					};

					const openItemLorePicker = (e: MouseEvent) => {
						e.stopPropagation();
						new TimelineLorePickerModal(app, {
							title: t('timeline.edit-event-lore'),
							loreOptions: allLoreOptions,
							selectedLores: itemLores,
							onConfirm: async (nextLores) => {
								if (pendingInlineSaves.size > 0 && !await awaitPendingInlineSaves()) {
									return;
								}
								const originalIndex = entryIndex;
								const currentItems = entry.items?.length ? entry.items : items;
								const originalEntry = deepCloneEntry(entry);
								const updatedItems = currentItems.map((it, idx) => ({
									...it,
									type: getTimelineItemType(it, entry) || '',
									lores: idx === itemIdx ? nextLores : getTimelineItemLores(it, entry)
								}));
								const updatedEntry: TimelineEntry = {
									...entry,
									items: updatedItems
								};
								onSaveStateChange(true);
								try {
									await timelineManager.updateEntry(originalIndex, updatedEntry, bookFolder, originalEntry);
								} catch (err) {
									Logger.error('[TimelineBoard] 更新事件设定失败:', err);
								} finally {
									onSaveStateChange(false);
									reloadBoard();
								}
							}
						}).open();
					};

					let descEl: HTMLElement;
					const rawDesc = items[itemIdx].description || '';
					const hasDesc = Boolean(rawDesc.trim().length > 0);
					const isImportant = Boolean(items[itemIdx].important);
					if (isImportant) {
						descShell.addClass('is-important');
					}
					const descCls = `${hasDesc ? 'wn-timeline-item-desc' : 'wn-timeline-item-desc is-empty'}${isImportant ? ' is-important' : ''}`;
					if (hasDesc) {
						descEl = descShell.createDiv({ cls: descCls });
						setStickyNoteEditorContent(descEl, rawDesc);
					} else if (itemIdx === 0) {
						descEl = descShell.createDiv({
							text: t('modal.describe-event-placeholder'),
							cls: descCls
						});
					} else {
						descEl = descShell.createDiv({ text: '', cls: descCls });
					}

					// Bottom-left metadata bar on the card (outside the scrollable text region)
					const typeRow = descShell.createDiv('wn-timeline-item-type-row');
					if (itemType) {
						const typeBadge = typeRow.createEl('button', {
							type: 'button',
							cls: 'wn-timeline-type-badge wn-timeline-item-type-badge',
							text: itemType
						});
						typeBadge.setAttr('aria-label', t('timeline.change-event-type'));
						setTooltip(typeBadge, t('timeline.change-event-type'));
						typeBadge.onclick = openItemTypePicker;
					}
					if (itemLores.length > 0) {
						renderLoreBadges(typeRow, itemLores, bookFolder, plugin, true, 0, { colorizeByName: true });
					}
					const editLoreBtn = typeRow.createEl('button', {
						type: 'button',
						cls: 'clickable-icon wn-timeline-item-lore-btn'
					});
					editLoreBtn.setAttr('aria-label', t('timeline.edit-event-lore'));
					setTooltip(editLoreBtn, t('timeline.edit-event-lore'));
					setIcon(editLoreBtn, 'book-open');
					editLoreBtn.onclick = openItemLorePicker;

					const itemEndNode = items[itemIdx].endNode?.trim();
					let continuesTargetEndIdx = -1;
					if (itemEndNode) {
						waterfallSpanningItems.push({
							entry,
							entryIndex,
							item: items[itemIdx],
							itemIndex: itemIdx,
							type: itemType
						});
						continuesTargetEndIdx = resolveTimelineNodeRefIndex(allEntries, itemEndNode);
					}

					// Action rail is outside the scrolling description so it remains fixed.
					const actionRail = descShell.createDiv({ cls: 'wn-timeline-item-actions' });
					createCardImportanceButton({
						container: actionRail,
						isImportant,
						cardEl: descEl,
						onToggle: async (newImportant) => {
							if (pendingInlineSaves.size > 0) {
								const inlineSaveOk = await awaitPendingInlineSaves();
								if (!inlineSaveOk) {
									throw new Error('Timeline inline save failed');
								}
							}
							const originalIndex = entryIndex;
							const currentItems = entry.items?.length ? entry.items : items;
							const previousImportant = currentItems[itemIdx].important;
							const originalEntry = deepCloneEntry(entry);
							currentItems[itemIdx].important = newImportant;
							if (newImportant) {
								descShell.addClass('is-important');
							} else {
								descShell.removeClass('is-important');
							}
							onSaveStateChange(true);
							try {
								await timelineManager.updateEntry(originalIndex, entry, bookFolder, originalEntry);
							} catch (err) {
								currentItems[itemIdx].important = previousImportant;
								if (previousImportant) {
									descShell.addClass('is-important');
								} else {
									descShell.removeClass('is-important');
								}
								Logger.error('[TimelineBoard] 更新事件重要状态失败:', err);
								throw err;
							} finally {
								onSaveStateChange(false);
							}
						}
					});

					// Delete button (在竖向单列中位于星标下方)
					const deleteBtn = actionRail.createDiv({ cls: 'wn-timeline-item-delete-btn' });
					setIcon(deleteBtn, 'trash');
					deleteBtn.onclick = (e) => {
						e.stopPropagation();
						new ConfirmDeleteEventModal(app, t('modal.confirm-delete-event'), () => {
							void (async () => {
								if (pendingInlineSaves.size > 0) {
									const inlineSaveOk = await awaitPendingInlineSaves();
									if (!inlineSaveOk) {
										return;
									}
								}
								onSaveStateChange(true);
								try {
									const originalIndex = entryIndex;
									const originalEntry = deepCloneEntry(entry);
									const currentItems = entry.items?.length ? entry.items : items;
									if (currentItems.length <= 1) {
										await timelineManager.deleteEntry(originalIndex, bookFolder, originalEntry);
									} else {
										const materializedItems = currentItems.map(it => ({
											...it,
											type: getTimelineItemType(it, entry),
											lores: getTimelineItemLores(it, entry)
										}));
										const updatedItems = materializedItems.filter((_, idx) => idx !== itemIdx);
										const remainingTypes = getTimelineEntryTypes({ type: '', items: updatedItems });
										const remainingLores = getTimelineEntryLores({ lores: undefined, items: updatedItems });
										const updatedEntry: TimelineEntry = {
											...entry,
											type: remainingTypes[0] || '',
											lores: remainingLores.length > 0 ? remainingLores : undefined,
											items: updatedItems
										};
										await timelineManager.updateEntry(originalIndex, updatedEntry, bookFolder, originalEntry);
									}
								} catch (err) {
									Logger.error('[TimelineBoard] 删除事件失败:', err);
								} finally {
									onSaveStateChange(false);
									reloadBoard();
								}
							})();
						}).open();
					};

					if (!itemType) {
						const setTypeBtn = actionRail.createEl('button', {
							type: 'button',
							cls: 'clickable-icon wn-timeline-item-type-btn'
						});
						setTypeBtn.setAttr('aria-label', t('timeline.set-event-type'));
						setTooltip(setTypeBtn, t('timeline.set-event-type'));
						setIcon(setTypeBtn, 'tag');
						setTypeBtn.onclick = openItemTypePicker;
					}

					if (itemEndNode && continuesTargetEndIdx !== entryIndex) {
						descShell.addClass('has-continues-btn');
						const endLabel = continuesTargetEndIdx !== -1 ? getTimelineNodeDisplayTime(allEntries[continuesTargetEndIdx]) : itemEndNode;
						const continuesLabel = t('timeline.continues-to', { node: endLabel });
						const continuesBtn = actionRail.createEl('button', {
							type: 'button',
							cls: 'clickable-icon wn-timeline-item-continues-btn'
						});
						continuesBtn.setAttr('aria-label', continuesLabel);
						setTooltip(continuesBtn, continuesLabel);
						setIcon(continuesBtn, 'arrow-right-from-line');
						continuesBtn.onclick = (e: MouseEvent) => {
							e.stopPropagation();
							openEditItemEndNodeModal(entry, entryIndex, itemIdx, flushInlineSavesIfNeeded);
						};
					}

					// Inline edit logic
					descEl.onclick = (e: MouseEvent) => {
						e.stopPropagation();
						if (descEl.hasClass('is-editing') || descEl.getAttribute('contenteditable') === 'plaintext-only') return;
						const currentDesc = items[itemIdx].description || '';
						const prevScrollTop = descEl.scrollTop ?? 0;
						const prevScrollHeight = descEl.scrollHeight ?? 0;
						const clientHeight = descEl.clientHeight ?? 0;
						const maxScrollBefore = Math.max(0, prevScrollHeight - clientHeight);
						const wasNearBottom = maxScrollBefore <= 0 || prevScrollTop >= maxScrollBefore - 8;

						descEl.empty();
						descEl.removeClass('is-empty');
						descEl.addClass('is-editing');
						setupStickyNoteParagraphEditor(descEl, currentDesc);

						focusTimelineDescriptionEnd(descEl);

						const applyScroll = () => {
							const newMaxScroll = Math.max(0, (descEl.scrollHeight ?? 0) - (descEl.clientHeight ?? 0));
							if (wasNearBottom) {
								descEl.scrollTop = newMaxScroll;
							} else {
								descEl.scrollTop = Math.min(prevScrollTop, newMaxScroll);
							}
						};

						applyScroll();

						const ownerWindow = descEl.ownerDocument?.defaultView;
						if (ownerWindow?.requestAnimationFrame) {
							ownerWindow.requestAnimationFrame(() => {
								if (descEl.isConnected === false) return;
								applyScroll();
							});
						}


						let currentSavePromise: Promise<boolean> | null = null;
						const saveDesc = (): Promise<boolean> => {
							if (currentSavePromise) return currentSavePromise;

							const savePromise = (async (): Promise<boolean> => {
								const newVal = getPlaintextContent(descEl).trim();
								if (newVal === currentDesc) {
									teardownStickyNoteParagraphEditor(descEl);
									descEl.removeClass('is-editing');
									if (!currentDesc) {
										descEl.addClass('is-empty');
									}
									return true;
								}

								onSaveStateChange(true);
								try {
									const originalIndex = entryIndex;
									const originalEntry = deepCloneEntry(entry);
									const updatedItems = items.map((it, idx) =>
										idx === itemIdx ? { ...it, description: newVal } : { ...it }
									);
									const updatedEntry: TimelineEntry = {
										...entry,
										items: updatedItems,
										description: updatedItems.length > 0 ? entry.description : newVal
									};
									await timelineManager.updateEntry(originalIndex, updatedEntry, bookFolder, originalEntry);
									items[itemIdx].description = newVal;
									if (!entry.items) {
										entry.description = newVal;
									}
									teardownStickyNoteParagraphEditor(descEl);
									descEl.removeClass('is-editing');
									if (!newVal) {
										descEl.addClass('is-empty');
									}
									return true;
								} catch (err) {
									currentSavePromise = null;
									Logger.error('[TimelineBoard] 更新描述失败:', err);
									return false;
								} finally {
									onSaveStateChange(false);
								}
							})();

							const trackedPromise: Promise<boolean> = savePromise.finally(() => {
								if (currentSavePromise === trackedPromise) {
									currentSavePromise = null;
								}
							});

							currentSavePromise = trackedPromise;
							registerPendingInlineSave(currentSavePromise);

							void currentSavePromise.then((success) => {
								if (success) {
									reloadBoard();
								}
							});

							return currentSavePromise;
						};

						descEl.onblur = () => saveDesc();

					};

					// Cards container
					const cardsContainer = itemRow.createDiv('wn-timeline-cards-container');

					const key = `${entryIndex}|${itemIdx}`;
					const filesInItem = fileGroups.get(key) || [];
					CorkboardGridRenderer.render({
						app, plugin, container: cardsContainer, files: filesInItem, foreshadowingMap, draggable: true, currentBookPath, onSaveStateChange, hideVolumeHeaders: true, maxLoreLines: 1
					});

					// Setup dropzone for this itemRow
					setupDropzone(itemRow, [{ time: entry.time, entryIndex, itemIndex: itemIdx }]);
					itemRow.setAttribute('data-entry-index', String(entryIndex));
					itemRow.setAttribute('data-item-index', String(itemIdx));
					// Render sub-gap (gap between events in the same time node)
					if (visibleIndex < visibleItemIndices.length - 1) {
						const nextItemIdx = visibleItemIndices[visibleIndex + 1];
						const subGapKey = `GAP|${entryIndex}|${itemIdx}|${nextItemIdx}`;
						const subGapDiv = nodeDiv.createDiv('wn-timeline-gap wn-timeline-sub-gap');
						const subCardsContainer = subGapDiv.createDiv('wn-timeline-cards-container');
						setupDropzone(
							subGapDiv,
							[{ time: entry.time, entryIndex, itemIndex: itemIdx }, { time: entry.time, entryIndex, itemIndex: nextItemIdx }],
							{ pendingInsertTarget: { entryIndex, itemIndex: nextItemIdx } }
						);

						const filesInSubGap = fileGroups.get(subGapKey) || [];
						CorkboardGridRenderer.render({
							app, plugin, container: subCardsContainer, files: filesInSubGap, foreshadowingMap, draggable: true, currentBookPath, onSaveStateChange, hideVolumeHeaders: true, maxLoreLines: 1
						});
					}
				}

				// 3. Render Gap to next event if exists
				if (i < displayEntries.length - 1) {
					const nextEntry = displayEntries[i + 1];
					const nextEntryIndex = entryIndexByEntry.get(nextEntry);
					const gapKey = `GAP|${entryIndex}|${nextEntryIndex ?? -1}`;

					const gapDiv = mainCol.createDiv('wn-timeline-gap');
					const cardsContainer = gapDiv.createDiv('wn-timeline-cards-container');
					const betweenAnchor: TimelineInsertAnchorProvider | undefined = nextEntryIndex !== undefined
						? () => (!isDescending
							? {
								afterEntryIndex: entryIndex,
								expectedAfterEntry: deepCloneEntry(entry),
								beforeEntryIndex: nextEntryIndex,
								expectedBeforeEntry: deepCloneEntry(nextEntry)
							}
							: {
								afterEntryIndex: nextEntryIndex,
								expectedAfterEntry: deepCloneEntry(nextEntry),
								beforeEntryIndex: entryIndex,
								expectedBeforeEntry: deepCloneEntry(entry)
							})
						: undefined;
					const lastItemIdx = Math.max(0, items.length - 1);
					setupDropzone(
						gapDiv,
						[{ time: entry.time, entryIndex, itemIndex: lastItemIdx }, { time: nextEntry.time, entryIndex: nextEntryIndex ?? -1, itemIndex: 0 }],
						{ pendingInsertAnchor: betweenAnchor }
					);
					if (canSortNodes) {
						setupNodeDropzone(gapDiv, entryIndex, 'after');
					}

					const filesInGap = fileGroups.get(gapKey) || [];
					CorkboardGridRenderer.render({
						app, plugin, container: cardsContainer, files: filesInGap, foreshadowingMap, draggable: true, currentBookPath, onSaveStateChange, hideVolumeHeaders: true, maxLoreLines: 1
					});
				}
			}

			const lastDisplayEntry = displayEntries[displayEntries.length - 1];
			const lastEntryIndex = entryIndexByEntry.get(lastDisplayEntry);
			if (lastEntryIndex !== undefined) {
				const endSlot = mainCol.createDiv('wn-timeline-node-slot is-end');
				setupPendingSlotDropzone(
					endSlot,
					() => (!isDescending
						? { afterEntryIndex: lastEntryIndex, expectedAfterEntry: deepCloneEntry(lastDisplayEntry) }
						: { beforeEntryIndex: lastEntryIndex, expectedBeforeEntry: deepCloneEntry(lastDisplayEntry) })
				);
				if (canSortNodes) {
					setupNodeDropzone(endSlot, lastEntryIndex, 'after');
				}
			}
		} else {
			mainCol.addClass('is-empty');
			const emptyMsg = mainCol.createDiv('wn-timeline-empty-msg');
			emptyMsg.setText(t('corkboard.no-timeline'));
			setupPendingSlotDropzone(emptyMsg, { fallbackIndex: allEntries.length });
		}

		// Check if any multi-event links exist (chapter mapped to 2+ events)
		let hasMultiEventLinks = false;
		for (const events of chapterToEventMap.values()) {
			if (events.length > 1) {
				hasMultiEventLinks = true;
				break;
			}
		}

		if (hasMultiEventLinks) {
			// --- SVG Link Layer (Background) ---
			const doc = waterfallLayout.ownerDocument;
			const win = doc.defaultView || window;
			const bgSvgLayer = win.createSvg('svg');
			bgSvgLayer.classList.add('wn-timeline-svg-layer');
			waterfallLayout.appendChild(bgSvgLayer);

			// --- SVG Link Layer (Foreground) ---
			const fgSvgLayer = win.createSvg('svg');
			fgSvgLayer.classList.add('wn-timeline-svg-layer-fg');
			waterfallLayout.appendChild(fgSvgLayer);

			let lastLinksHash = '';
			// 一次性缓存静态 DOM 索引，避免每次滚动/重绘重复 querySelectorAll / closest / querySelector
			const cardElMap = new Map<string, HTMLElement>();
			const gapSkipped = new Set<string>();
			mainCol.querySelectorAll('.wn-corkboard-card').forEach(el => {
				const dp = el.getAttribute('data-path');
				if (dp) {
					const cardEl = el as HTMLElement;
					cardElMap.set(dp, cardEl);
					if (cardEl.closest('.wn-timeline-gap')) {
						gapSkipped.add(dp);
					}
				}
			});
			const rowElMap = new Map<string, HTMLElement>();
			const rowDescElMap = new Map<string, HTMLElement>();
			mainCol.querySelectorAll('[data-entry-index][data-item-index]').forEach(el => {
				const entryIdx = el.getAttribute('data-entry-index');
				const itemIdx = el.getAttribute('data-item-index');
				if (entryIdx !== null && itemIdx !== null) {
					const rowKey = `${entryIdx}|${itemIdx}`;
					const rowEl = el as HTMLElement;
					rowElMap.set(rowKey, rowEl);
					const descEl = rowEl.querySelector<HTMLElement>('.wn-timeline-item-desc');
					if (descEl) {
						rowDescElMap.set(rowKey, descEl);
					}
				}
			});

			const drawLinks = () => {
				// 剪枝 1：若容器尚未插回 Live DOM 或宽度为 0，跳过昂贵的 reflow 计算
				if (!waterfallLayout.isConnected || waterfallLayout.clientWidth === 0) return;

				// ===== Phase 1: 纯读取阶段 =====
				// 在任何 DOM 写入操作之前，批量收集所有布局数据（getBoundingClientRect）。
				// 避免"写→读→写→读"交替模式触发的 forced layout reflow，
				// 将多次昂贵的强制布局计算合并为一次自然的批量读取。

				// 一次性读取容器 rect（单次 reflow，所有后续计算基于此快照）
				const layoutRect = waterfallLayout.getBoundingClientRect();

				// 收集所有待绘制连线的数据（纯读，不写 DOM）
				type LinkData = { startX: number; startY: number; endX: number; endY: number; isHovered: boolean; };
				const links: LinkData[] = [];

				for (const [key, events] of chapterToEventMap.entries()) {
					if (events.length <= 1) continue;
					// 处于间隔区的卡片自然桥接相邻事件，无需连线
					if (gapSkipped.has(key)) continue;

					const cardEl = cardElMap.get(key);
					if (!cardEl) continue;

					const cardRect = cardEl.getBoundingClientRect();
					const startX = cardRect.left - layoutRect.left;
					const startY = cardRect.top + cardRect.height / 2 - layoutRect.top;

					// 检查 hover 状态（仅读取 DOM 状态，不写入）
					let isHovered = cardEl.matches(':hover');
					if (!isHovered) {
						for (let i = 1; i < events.length; i++) {
							const targetEvt = events[i];
							const rowKey = eventKey(targetEvt);
							const targetRowEl = rowElMap.get(rowKey);
							if (targetRowEl && targetRowEl.matches(':hover')) {
								isHovered = true;
								break;
							}
						}
					}

					for (let i = 1; i < events.length; i++) {
						const targetEvt = events[i];
						const rowKey = eventKey(targetEvt);
						const targetDescEl = rowDescElMap.get(rowKey);
						if (!targetDescEl) continue;

						const targetRect = targetDescEl.getBoundingClientRect();
						links.push({
							startX: Math.round(startX),
							startY: Math.round(startY),
							endX: Math.round(targetRect.right - layoutRect.left + 5),
							endY: Math.round(targetRect.top + targetRect.height / 2 - layoutRect.top),
							isHovered
						});
					}
				}

				// 剪枝 2：若连线数据及坐标与上一帧完全相同，直接 return，避免无意义的 SVG DOM 清空与重建
				const currentHash = JSON.stringify(links);
				if (currentHash === lastLinksHash) return;
				lastLinksHash = currentHash;

				// ===== Phase 2: 纯写入阶段 =====
				// 所有 rect 数据已收集完毕，现在统一清空旧 SVG 并批量写入新元素。
				// 使用 DocumentFragment 将多次 appendChild 合并为单次 DOM 插入，
				// 消除每次 appendChild 触发的中间 reflow。
				bgSvgLayer.empty();
				fgSvgLayer.empty();

				const bgFrag = win.createFragment();
				const fgFrag = win.createFragment();

				for (const { startX, startY, endX, endY, isHovered } of links) {
					const targetFrag = isHovered ? fgFrag : bgFrag;

					const path = win.createSvg('path');
					path.setAttribute('d', `M ${endX} ${endY} C ${endX + 50} ${endY}, ${startX - 50} ${startY}, ${startX} ${startY}`);
					path.setAttribute('fill', 'none');
					path.setAttribute('class', isHovered ? 'wn-timeline-svg-path is-hovered' : 'wn-timeline-svg-path');

					const arrow = win.createSvg('polygon');
					arrow.setAttribute('points', '-6,-3 0,0 -6,3');
					arrow.setAttribute('transform', `translate(${startX}, ${startY})`);
					arrow.setAttribute('class', isHovered ? 'wn-timeline-svg-arrow is-hovered' : 'wn-timeline-svg-arrow');

					const dot = win.createSvg('circle');
					dot.setAttribute('cx', `${endX}`);
					dot.setAttribute('cy', `${endY}`);
					dot.setAttribute('r', '3');
					dot.setAttribute('class', isHovered ? 'wn-timeline-svg-dot is-hovered' : 'wn-timeline-svg-dot');

					targetFrag.appendChild(path);
					targetFrag.appendChild(arrow);
					targetFrag.appendChild(dot);
				}

				bgSvgLayer.appendChild(bgFrag);
				fgSvgLayer.appendChild(fgFrag);
			};

			let scheduled = false;
			let rafId: number | null = null;
			const scheduleDrawLinks = () => {
				if (scheduled) return;
				scheduled = true;
				rafId = win.requestAnimationFrame(() => {
					scheduled = false;
					rafId = null;
					const tDrawStart = performance.now();
					drawLinks();
					Logger.info(`[Perf Phase] Timeline.RAF.drawLinks: ${(performance.now() - tDrawStart).toFixed(2)}ms`);
				});
			};

			// 初次挂载后异步计算一次位置
			scheduleDrawLinks();

			// 为存在跨事件关联的卡片和事件节点绑定精准的 mouseenter / mouseleave 监听 (恢复 hover 高亮与置顶，无全局 mouseover 性能开销)
			const hoverCleanups: Array<() => void> = [];
			const bindHoverListeners = () => {
				// 清理上一次绑定的 hover 监听器
				while (hoverCleanups.length > 0) {
					const fn = hoverCleanups.pop();
					if (fn) fn();
				}

				for (const [key, events] of chapterToEventMap.entries()) {
					if (events.length <= 1) continue;
					const cardEl = cardElMap.get(key);

					const targetEls: HTMLElement[] = [];
					if (cardEl) targetEls.push(cardEl);

					for (let i = 1; i < events.length; i++) {
						const targetEvt = events[i];
						const targetDescEl = rowDescElMap.get(eventKey(targetEvt));
						if (targetDescEl) targetEls.push(targetDescEl);
					}

					for (const el of targetEls) {
						const onEnter = () => scheduleDrawLinks();
						const onLeave = () => scheduleDrawLinks();
						el.addEventListener('mouseenter', onEnter);
						el.addEventListener('mouseleave', onLeave);
						hoverCleanups.push(() => {
							el.removeEventListener('mouseenter', onEnter);
							el.removeEventListener('mouseleave', onLeave);
						});
					}
				}
			};

			bindHoverListeners();

			// 监听容器滚动以按需绘制 SVG 连线
			mainCol.addEventListener('scroll', scheduleDrawLinks, { passive: true });
			sideCol.addEventListener('scroll', scheduleDrawLinks, { passive: true });

			let lastObservedWidth = 0;
			let lastObservedHeight = 0;
			let resizeObserver: ResizeObserver | null = typeof ResizeObserver !== 'undefined'
				? new ResizeObserver((entries) => {
					for (const entry of entries) {
						const { width, height } = entry.contentRect;
						if (Math.abs(width - lastObservedWidth) > 1 || Math.abs(height - lastObservedHeight) > 1) {
							lastObservedWidth = width;
							lastObservedHeight = height;
							scheduleDrawLinks();
						}
					}
				})
				: null;
			if (resizeObserver) {
				resizeObserver.observe(waterfallLayout);
			}

			const cleanup = () => {
				if (rafId !== null) {
					win.cancelAnimationFrame(rafId);
					rafId = null;
				}
				mainCol.removeEventListener('scroll', scheduleDrawLinks);
				sideCol.removeEventListener('scroll', scheduleDrawLinks);
				while (hoverCleanups.length > 0) {
					const fn = hoverCleanups.pop();
					if (fn) fn();
				}
				if (resizeObserver) {
					resizeObserver.disconnect();
					resizeObserver = null;
				}
			};

			options.ownerComponent.register(cleanup);
		}

		const filteredSpans = filterTimelineSpans(spans, currentTimelineFilter);
		renderWaterfallSpanGutter({
			mainCol,
			ownerComponent: options.ownerComponent,
			allEntries,
			displayPositionByEntryIndex,
			nodeElByDisplayPos,
			spans: filteredSpans,
			spanningItems: waterfallSpanningItems,
			getTypeColor: (type) => getTimelineTypeColor(type, configuredTypes, allTypeOptions) || '',
			onEditSpan: timelineManager.updateSpan
				? (span) => openEditSpanModal(span, flushInlineSavesIfNeeded)
				: undefined,
			onEditItemEndNode: (entry, entryIdx, itemIdx) =>
				openEditItemEndNodeModal(entry, entryIdx, itemIdx, flushInlineSavesIfNeeded)
		});

		// Add Timeline Node & Major Event Buttons
		const addNodeRow = mainCol.createDiv('wn-timeline-add-node-row');
		const addNodeBtn = addNodeRow.createDiv({ cls: 'wn-timeline-add-node-btn' });
		addNodeBtn.textContent = t('corkboard.new-timeline-node');
		addNodeBtn.onclick = async () => {
			let tlFile = timelineManager.getTimelineFile(bookFolder);
			if (!tlFile) {
				// 自动创建时间线.md
				try {
					tlFile = await timelineManager.createTimelineFile(bookFolder);
					if (tlFile) {
						const msg = t('notice.timeline-file-created');
						showPluginNotice(msg.replace('{name}', tlFile.path));
					}
				} catch (e) {
					console.error('[TimelineBoardRenderer] 创建时间线文件失败:', e);
					showPluginNotice(t('notice.timeline-file-create-failed'));
					return;
				}
			}
			const modal = new TimelineAddModal(
				app,
				plugin,
				'',
				'',
				bookFolder,
				(entry) => {
					void (async () => {
						if (pendingInlineSaves.size > 0) {
							const inlineSaveOk = await awaitPendingInlineSaves();
							if (!inlineSaveOk) {
								return;
							}
						}
						onSaveStateChange(true);
						try {
							await timelineManager.appendEntry(entry, bookFolder);
							showPluginNotice(t('notice.timeline-added'));
						} catch (e) {
							console.error('[TimelineBoardRenderer] 写入记录失败:', e);
						} finally {
							onSaveStateChange(false);
							reloadBoard();
						}
					})();
				},
				true,
				allTypeOptions,
				undefined,
				t('modal.new-event'),
				existingNodeOptions
			);
			modal.open();
		};

		renderTimelineBoardSidebar({
			app,
			plugin,
			timelineManager,
			container,
			waterfallLayout,
			sideCol,
			bookFolder,
			currentBookPath,
			unscheduled,
			pendingEvents,
			foreshadowingMap,
			configuredTypes,
			allTypeOptions,
			allLoreOptions,
			endNodeOptions: nodeRefOptions,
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
			dragController
		});

		Logger.info(`[Perf] TimelineBoardRenderer.render completed in ${(performance.now() - tStart).toFixed(2)}ms (${displayEntries.length} entries, ${pendingEvents.length} pending, ${files.length} total files, ${unscheduled.length} unscheduled)`);
	}
}
