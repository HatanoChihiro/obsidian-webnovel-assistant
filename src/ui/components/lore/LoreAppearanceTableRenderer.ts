import { setIcon, setTooltip, type App, type Component, type TFile } from 'obsidian';
import { getLocale, t } from '../../../i18n';
import { cleanLoreHeading, type LoreEntry, type LoreSnapshot } from '../../../services/CharacterManager';
import {
	collectLoreChapterMarkers,
	type LoreChapterMarkerSummary
} from '../../../services/lore/LoreEvolutionService';
import {
	analyzeLoreAppearances,
	filterLoreAppearanceRecords,
	sortLoreAppearanceRecords,
	type LoreAppearanceBucket,
	type LoreAppearanceRecord,
	type LoreAppearanceSortDirection,
	type LoreAppearanceSortKey,
	type LoreAppearanceSourceItem
} from '../../../services/lore/LoreAppearanceAnalyzer';
import { getDeterministicChapterDisplayOrder } from '../../../utils/chapterDisplayOrder';
import { cancelChunkedRender, runChunkedRender } from '../../../utils/chunkedRender';
import { getLeafForFileNavigation, openFileAndFocus, smartLocateAndHighlight } from '../../../utils/leaf';
import { isLorePopoverEnabled, isMobile, resolveHoverCardDelay } from '../../../utils/platform';
import { isSingleFileLoreFrontmatter } from '../../../utils/validation';
import { LoreHoverPopover, type LoreHoverPopoverPlugin } from '../../LoreHoverPopover';
import { GraphRenderer } from '../GraphRenderer';
import { LORE_APPEARANCE_SORT_OPTIONS, renderLoreSortControls } from './LoreSortToolbar';

export interface LoreAppearanceGroupInfo {
	groupKey: string;
	displayName: string;
	isBorrowed?: boolean;
}

export interface LoreAppearanceTableOptions {
	container: HTMLElement;
	app: App;
	files: TFile[];
	currentBookPath: string;
	bookPath: string;
	allCharacters: string[];
	matchedLoreHeadings?: ReadonlySet<string>;
	ownerComponent?: Component;
	activeFilePath: string;
	initialSortKey?: LoreAppearanceSortKey;
	initialSortDir?: LoreAppearanceSortDirection;
	initialIncludeZeroAppearance?: boolean;
	enableSmartChapterSort: boolean;
	customSortOrder?: Record<string, number>;
	orderedLoreEntries?: readonly LoreEntry[];
	getCharacterFile: (bookPath: string, name: string) => LoreEntry | null | undefined;
	getLoreSnapshot?: (entry: LoreEntry, contextBookPath?: string) => Promise<LoreSnapshot | null>;
	describeLoreGroup: (entry: LoreEntry) => LoreAppearanceGroupInfo;
	onActiveFileChange: (nextPath: string) => void;
	popoverPlugin?: LoreHoverPopoverPlugin;
	onSortChange?: (nextKey: LoreAppearanceSortKey, nextDir: LoreAppearanceSortDirection) => void;
	onIncludeZeroAppearanceChange?: (includeZero: boolean) => void;
}

const LORE_TYPE_LINE_REGEX = /(?:\*\*|__)?(?:类型|類型|分類|Type)(?:\*\*|__)?\s*[:：]\s*([^\n]+)/i;
const SNAPSHOT_BATCH_SIZE = 16;
const APPEARANCE_SYNC_THRESHOLD = 50;
const APPEARANCE_INITIAL_CHUNK = 30;
const APPEARANCE_MAX_PER_FRAME = 25;

export class LoreAppearanceTableRenderer {
	public static async render(options: LoreAppearanceTableOptions): Promise<void> {
		const {
			container,
			app,
			files,
			currentBookPath,
			bookPath,
			allCharacters,
			matchedLoreHeadings,
			enableSmartChapterSort,
			customSortOrder,
			orderedLoreEntries,
			getCharacterFile,
			getLoreSnapshot,
			describeLoreGroup,
			onActiveFileChange
		} = options;

		const orderedChapters = getDeterministicChapterDisplayOrder(files, {
			currentBookPath: bookPath,
			isDescending: false,
			enableSmartChapterSort,
			customSortOrder
		});

		const loreSources: LoreAppearanceSourceItem[] = [];
		const seenHeadings = new Set<string>();
		const entriesToResolve: LoreEntry[] = [];
		const candidateEntries: Array<LoreEntry | null | undefined> = orderedLoreEntries
			? [...orderedLoreEntries]
			: allCharacters.map(key => getCharacterFile(currentBookPath, key));
		for (const entry of candidateEntries) {
			if (!entry || !entry.heading) continue;
			if (matchedLoreHeadings && !matchedLoreHeadings.has(entry.heading)) continue;
			if (seenHeadings.has(entry.heading)) continue;
			seenHeadings.add(entry.heading);
			entriesToResolve.push(entry);
			const groupInfo = describeLoreGroup(entry);
			loreSources.push({
				name: entry.heading,
				entry,
				groupKey: groupInfo.groupKey,
				groupDisplayName: groupInfo.displayName
			});
		}

		const loreTypeMap = new Map<string, string>();
		const chapterMarkersByLore = new Map<string, LoreChapterMarkerSummary>();
		const entriesMissingType: LoreEntry[] = [];
		if (getLoreSnapshot && entriesToResolve.length > 0) {
			const loadedSnapshots: Array<{ entry: LoreEntry; snap: LoreSnapshot } | null> = [];
			for (let i = 0; i < entriesToResolve.length; i += SNAPSHOT_BATCH_SIZE) {
				const batch = entriesToResolve.slice(i, i + SNAPSHOT_BATCH_SIZE);
				const batchResults = await Promise.all(
					batch.map(async (entry) => {
						try {
							const snap = await getLoreSnapshot(entry, currentBookPath);
							return snap ? { entry, snap } : null;
						} catch {
							return null;
						}
					})
				);
				loadedSnapshots.push(...batchResults);
			}
			const resolvedHeadings = new Set<string>();
			for (const item of loadedSnapshots) {
				if (!item) continue;
				resolvedHeadings.add(item.entry.heading);
				if (item.snap.type) {
					loreTypeMap.set(item.entry.heading, item.snap.type);
				} else {
					entriesMissingType.push(item.entry);
				}
				chapterMarkersByLore.set(item.entry.heading, collectLoreChapterMarkers(item.snap));
			}
			for (const entry of entriesToResolve) {
				if (!resolvedHeadings.has(entry.heading)) {
					entriesMissingType.push(entry);
				}
			}
		} else {
			entriesMissingType.push(...entriesToResolve);
		}

		if (entriesMissingType.length > 0) {
			const fallbackTypes = await this.resolveLoreTypes(app, entriesMissingType);
			for (const [heading, typeStr] of fallbackTypes.entries()) {
				loreTypeMap.set(heading, typeStr);
			}
		}
		for (const source of loreSources) {
			const resolvedType = loreTypeMap.get(source.name);
			if (resolvedType) source.loreType = resolvedType;
			const markerSummary = chapterMarkersByLore.get(source.name);
			if (markerSummary?.exited) source.exited = true;
		}

		const analysis = analyzeLoreAppearances({
			orderedChapters,
			loreSources,
			getChapterMentions: (chapter) => {
				const cache = app.metadataCache.getFileCache(chapter);
				const loreArray = cache?.frontmatter?.lore as unknown;
				if (!Array.isArray(loreArray)) return [];
				const mentions: Array<{ name: string; count: number }> = [];
				for (const item of loreArray) {
					if (typeof item !== 'string') continue;
					const parts = item.split('×');
					const rawName = parts[0].trim();
					if (!rawName) continue;
					const canonicalName = getCharacterFile(currentBookPath, rawName)?.heading ?? rawName;
					if (matchedLoreHeadings && !matchedLoreHeadings.has(canonicalName)) continue;
					const parsedCount = parts.length > 1 ? parseInt(parts[1], 10) : 1;
					mentions.push({
						name: canonicalName,
						count: Number.isNaN(parsedCount) || parsedCount <= 0 ? 1 : parsedCount
					});
				}
				return mentions;
			}
		});

		if (analysis.records.length === 0) {
			const emptyMsg = container.createDiv('wn-corkboard-empty-msg');
			emptyMsg.setText(t('corkboard.no-lore'));
			return;
		}

		let activeGroupKey = options.activeFilePath || '';
		let sortKey: LoreAppearanceSortKey = options.initialSortKey ?? 'totalMentions';
		let sortDir: LoreAppearanceSortDirection = options.initialSortDir ?? 'desc';
		let includeZeroAppearance = options.initialIncludeZeroAppearance ?? true;
		const expandedNames = new Set<string>();
		let activeSortDropdown: { close: () => void } | null = null;
		const ownerWin = container.ownerDocument?.defaultView ?? window;
		let renderGeneration = 0;
		const pendingHoverTimers = new Set<number>();
		const clearPendingHoverTimers = (): void => {
			for (const timerId of pendingHoverTimers) {
				ownerWin.clearTimeout(timerId);
			}
			pendingHoverTimers.clear();
		};
		options.ownerComponent?.register?.(() => clearPendingHoverTimers());

		const tabContainer = container.createDiv('wn-lore-appearance-tabs-host');
		const wrapper = container.createDiv('wn-lore-board-layout wn-lore-board-layout-table wn-lore-appearance');
		const graphThemeColors = GraphRenderer.getThemeColors(wrapper);
		const toolbarEl = wrapper.createDiv('wn-lore-appearance-toolbar');
		const listShell = wrapper.createDiv('wn-lore-appearance-shell');

		const openLoreEntry = (record: LoreAppearanceRecord): void => {
			const entry = record.entry ?? getCharacterFile(currentBookPath, record.name);
			if (!entry || !entry.file) return;
			const cache = app.metadataCache.getFileCache(entry.file);
			let fallbackLine: number | undefined;
			if (cache?.headings) {
				const headingInfo = cache.headings.find(
					h => cleanLoreHeading(h.heading) === cleanLoreHeading(entry.heading)
				);
				if (headingInfo) fallbackLine = headingInfo.position.start.line;
			}
			void smartLocateAndHighlight(
				app,
				entry.file,
				[`## ${entry.heading}`, `# ${entry.heading}`, entry.heading, record.name],
				{ splitIfNew: true, fallbackLine }
			);
		};

		const openChapter = (chapter: TFile): void => {
			void (async () => {
				const targetLeaf = getLeafForFileNavigation(app, chapter);
				await openFileAndFocus(app, targetLeaf, chapter);
			})();
		};

		const renderAll = (): void => {
			const currentGen = ++renderGeneration;
			cancelChunkedRender(listShell);
			clearPendingHoverTimers();
			// 1. 分类选项卡（按“包含未出场”过滤后的实时计数）
			const baseRecords = filterLoreAppearanceRecords(analysis.records, {
				activeGroupKey: '',
				includeZeroAppearance
			});
			const tabGroupMap = new Map<string, { displayName: string; count: number }>();
			for (const record of baseRecords) {
				if (!record.groupKey) continue;
				const bucket = tabGroupMap.get(record.groupKey) ?? {
					displayName: record.groupDisplayName || record.groupKey,
					count: 0
				};
				bucket.count += 1;
				tabGroupMap.set(record.groupKey, bucket);
			}
			if (activeGroupKey !== '' && !tabGroupMap.has(activeGroupKey)) {
				activeGroupKey = '';
			}
			const sortedTabGroups = Array.from(tabGroupMap.entries());

			tabContainer.empty();
			if (sortedTabGroups.length >= 2) {
				const tabBar = tabContainer.createDiv('wn-lore-file-tabs');
				const allTabs: Array<[string, { displayName: string; count: number }]> = [
					['', { displayName: t('lore.tab-all'), count: baseRecords.length }],
					...sortedTabGroups
				];
				for (const [path, group] of allTabs) {
					const isActive = path === activeGroupKey;
					const tabBtn = tabBar.createEl('button', {
						cls: isActive ? 'wn-lore-file-tab is-active' : 'wn-lore-file-tab',
						type: 'button'
					});
					tabBtn.setAttr('aria-pressed', isActive ? 'true' : 'false');
					tabBtn.createSpan({ cls: 'wn-lore-file-tab-label', text: group.displayName });
					tabBtn.createSpan({ cls: 'wn-lore-file-tab-count', text: String(group.count) });
					setTooltip(tabBtn, path ? `${group.displayName} (${group.count})` : group.displayName);
					tabBtn.addEventListener('click', () => {
						if (activeGroupKey === path) return;
						activeGroupKey = path;
						onActiveFileChange(path);
						renderAll();
					});
				}
			}

			// 2. 当前可见与已排序列表
			const filteredRecords = filterLoreAppearanceRecords(analysis.records, {
				activeGroupKey,
				includeZeroAppearance
			});
			const visibleRecords = sortLoreAppearanceRecords(filteredRecords, sortKey, sortDir, getLocale());
			const expandableRecords = visibleRecords.filter(r => r.chapterCount > 0);
			const allExpanded =
				expandableRecords.length > 0 &&
				expandableRecords.every(r => expandedNames.has(r.name));

			// 3. 顶部控制栏（桌面排序按钮组 + 手机端排序下拉 + 含未出场开关 + 全展/全收）
			activeSortDropdown?.close();
			activeSortDropdown = null;
			toolbarEl.empty();

			const leftControls = toolbarEl.createDiv('wn-lore-appearance-toolbar-left');
			if (analysis.totalChapters > 0) {
				const summaryEl = leftControls.createSpan({
					cls: 'wn-lore-appearance-summary',
					text: t('corkboard.lore-appearance-summary', { chapters: String(analysis.totalChapters) })
				});
				if (analysis.latestChapter) {
					setTooltip(summaryEl, analysis.latestChapter.basename);
				}
			}

			activeSortDropdown = renderLoreSortControls({
				container: leftControls,
				options: LORE_APPEARANCE_SORT_OPTIONS,
				sortKey,
				sortDir,
				ownerComponent: options.ownerComponent,
				onChange: (nextKey, nextDir) => {
					sortKey = nextKey;
					sortDir = nextDir;
					options.onSortChange?.(nextKey, nextDir);
					renderAll();
				}
			});

			// 右侧开关区
			const rightControls = toolbarEl.createDiv('wn-lore-appearance-toolbar-right');
			const zeroLabel = rightControls.createEl('label', { cls: 'wn-lore-appearance-zero-toggle' });
			const zeroCheckbox = zeroLabel.createEl('input', {
				type: 'checkbox',
				cls: 'wn-lore-appearance-zero-checkbox'
			});
			zeroCheckbox.checked = includeZeroAppearance;
			zeroLabel.createSpan({ text: t('corkboard.lore-appearance-include-zero') });
			zeroCheckbox.addEventListener('change', () => {
				includeZeroAppearance = zeroCheckbox.checked;
				options.onIncludeZeroAppearanceChange?.(includeZeroAppearance);
				renderAll();
			});

			const expandAllBtn = rightControls.createEl('button', {
				cls: 'wn-lore-appearance-expand-all-btn',
				type: 'button',
				text: allExpanded
					? t('corkboard.lore-appearance-collapse-all')
					: t('corkboard.lore-appearance-expand-all')
			});
			expandAllBtn.disabled = expandableRecords.length === 0;
			expandAllBtn.addEventListener('click', () => {
				if (allExpanded) {
					for (const rec of expandableRecords) expandedNames.delete(rec.name);
				} else {
					for (const rec of expandableRecords) expandedNames.add(rec.name);
				}
				renderAll();
			});

			// 4. 列表主体（桌面端 5 列 Grid 表格 / 手机端紧凑卡片流）
			listShell.empty();

			if (visibleRecords.length === 0) {
				const emptyEl = listShell.createDiv({
					cls: 'wn-lore-appearance-empty',
					text: t('corkboard.lore-appearance-empty-filtered')
				});
				emptyEl.setAttr('role', 'status');
				return;
			}

			const headerRow = listShell.createDiv('wn-lore-appearance-header');
			headerRow.createDiv({ cls: 'wn-lore-appearance-col-lore', text: t('corkboard.lore-appearance-col-lore') });
			headerRow.createDiv({ cls: 'wn-lore-appearance-col-stats', text: t('corkboard.lore-appearance-col-stats') });
			headerRow.createDiv({ cls: 'wn-lore-appearance-col-first', text: t('corkboard.lore-appearance-col-first') });
			headerRow.createDiv({ cls: 'wn-lore-appearance-col-last', text: t('corkboard.lore-appearance-col-last') });
			headerRow.createDiv({ cls: 'wn-lore-appearance-col-dist', text: t('corkboard.lore-appearance-col-dist') });

			const syncExpandAllButtonState = (): void => {
				const nextAllExpanded =
					expandableRecords.length > 0 &&
					expandableRecords.every(r => expandedNames.has(r.name));
				expandAllBtn.setText(
					nextAllExpanded
						? t('corkboard.lore-appearance-collapse-all')
						: t('corkboard.lore-appearance-expand-all')
				);
			};

			const renderDetailDrawer = (itemEl: HTMLElement, record: LoreAppearanceRecord): HTMLElement => {
				const detailEl = itemEl.createDiv('wn-lore-appearance-detail');
				const detailHeader = detailEl.createDiv('wn-lore-appearance-detail-header');
				detailHeader.createSpan({
					cls: 'wn-lore-appearance-detail-title',
					text: t('corkboard.lore-appearance-detail-title')
				});
				const loreMarkers = chapterMarkersByLore.get(record.name);
				if (loreMarkers?.exitScopeLabel || record.peakCount > 0) {
					const detailMeta = detailHeader.createDiv('wn-lore-appearance-detail-meta');
					if (loreMarkers?.exitScopeLabel) {
						detailMeta.createSpan({
							cls: 'wn-lore-appearance-detail-exit-scope',
							text: t('corkboard.lore-appearance-detail-exit-scope', { scope: loreMarkers.exitScopeLabel })
						});
					}
					if (record.peakCount > 0) {
						detailMeta.createSpan({
							cls: 'wn-lore-appearance-detail-peak',
							text: t('corkboard.lore-appearance-detail-peak', { count: String(record.peakCount) })
						});
					}
				}

				const cardsContainer = detailEl.createDiv('wn-lore-board-cards');
				record.appearances.forEach((appItem, index) => {
					const isFirstAppearance = index === 0;
					const isPeakAppearance = record.hasPeak && appItem.count === record.peakCount;
					const chapterKey = appItem.chapter.basename.trim().toLowerCase();
					const chMarker = loreMarkers?.byChapterName.get(chapterKey);
					const isExitChapter = Boolean(chMarker?.isExit);
					const hasEvolutionChanges = Boolean(chMarker && chMarker.changes.length > 0);

					const miniCard = cardsContainer.createEl('button', {
						cls: 'wn-lore-board-mini-card wn-lore-appearance-mini-card',
						type: 'button'
					});
					if (isFirstAppearance) miniCard.addClass('is-first-appearance');
					if (isPeakAppearance) miniCard.addClass('is-peak-appearance');
					if (hasEvolutionChanges) miniCard.addClass('is-evolution-chapter');
					if (isExitChapter) miniCard.addClass('is-exit-chapter');

					const tooltipParts: string[] = [];
					if (isFirstAppearance && isPeakAppearance) {
						tooltipParts.push(t('corkboard.lore-first-and-peak-appearance'));
					} else if (isFirstAppearance) {
						tooltipParts.push(t('corkboard.lore-first-appearance'));
					} else if (isPeakAppearance) {
						tooltipParts.push(t('corkboard.lore-peak-appearance'));
					}
					if (isExitChapter) {
						tooltipParts.push(t('corkboard.lore-appearance-chapter-exit-tip'));
					}
					if (hasEvolutionChanges && chMarker) {
						const cleanChanges = chMarker.changes
							.map(c => c.replace(/^~~|~~$/g, ''))
							.join('；');
						tooltipParts.push(
							t('corkboard.lore-appearance-chapter-changes-tip', { changes: cleanChanges })
						);
					}
					if (tooltipParts.length > 0) {
						setTooltip(miniCard, tooltipParts.join('\n'), { classes: ['wn-tooltip-left'] });
					}

					miniCard.addEventListener('click', (e) => {
						e.stopPropagation();
						openChapter(appItem.chapter);
					});

					if (isFirstAppearance) {
						const marker = miniCard.createSpan({ cls: 'wn-lore-board-mini-card-marker is-first' });
						marker.setAttr('aria-hidden', 'true');
						setIcon(marker, 'flag');
					}
					miniCard.createSpan({
						text: appItem.chapter.basename,
						cls: 'wn-lore-board-mini-card-title'
					});
					miniCard.createSpan({
						text: `×${appItem.count}`,
						cls: 'wn-lore-board-mini-card-count'
					});
					if (isPeakAppearance) {
						const marker = miniCard.createSpan({ cls: 'wn-lore-board-mini-card-marker is-peak' });
						marker.setAttr('aria-hidden', 'true');
						setIcon(marker, 'flame');
					}
					if (hasEvolutionChanges) {
						const marker = miniCard.createSpan({ cls: 'wn-lore-appearance-mini-card-marker is-evolution' });
						marker.setAttr('aria-hidden', 'true');
						setIcon(marker, 'sparkles');
					}
					if (isExitChapter) {
						const marker = miniCard.createSpan({ cls: 'wn-lore-appearance-mini-card-marker is-exit' });
						marker.setAttr('aria-hidden', 'true');
						setIcon(marker, 'log-out');
					}
				});

				return detailEl;
			};

			const isRowsDetached = typeof createDiv === 'function';
			const rowsContainer = isRowsDetached
				? createDiv('wn-lore-appearance-rows')
				: listShell.createDiv('wn-lore-appearance-rows');
			let rowsAttached = !isRowsDetached;

			const renderRecordRow = (target: HTMLElement, record: LoreAppearanceRecord): void => {
				const isZero = record.chapterCount === 0;
				const isExpanded = !isZero && expandedNames.has(record.name);

				const itemEl = target.createDiv('wn-lore-appearance-item');
				if (record.important) itemEl.addClass('is-important');
				if (isZero) itemEl.addClass('is-zero');
				if (isExpanded) itemEl.addClass('is-expanded');

				const rowEl = itemEl.createDiv('wn-lore-appearance-row');
				let expandBtn: HTMLButtonElement | null = null;
				let detailEl: HTMLElement | null = null;

				const toggleRow = (): void => {
					if (isZero) return;
					const nextExpanded = !expandedNames.has(record.name);
					if (nextExpanded) expandedNames.add(record.name);
					else expandedNames.delete(record.name);

					itemEl.toggleClass('is-expanded', nextExpanded);
					if (expandBtn) {
						const expandTip = nextExpanded
							? t('corkboard.lore-appearance-toggle-collapse-tooltip')
							: t('corkboard.lore-appearance-toggle-expand-tooltip');
						expandBtn.setAttr('aria-expanded', nextExpanded ? 'true' : 'false');
						expandBtn.setAttr('aria-label', expandTip);
						setTooltip(expandBtn, expandTip);
						setIcon(expandBtn, nextExpanded ? 'chevron-down' : 'chevron-right');
					}
					if (nextExpanded) {
						if (!detailEl) detailEl = renderDetailDrawer(itemEl, record);
					} else if (detailEl) {
						detailEl.remove();
						detailEl = null;
					}
					syncExpandAllButtonState();
				};

				if (!isZero) {
					rowEl.addEventListener('click', () => toggleRow());
				}

				// 列 1：设定词条（展开按钮 + 词条名 + 重要星标 + 所属分类徽章）
				const colLore = rowEl.createDiv('wn-lore-appearance-cell wn-lore-appearance-col-lore');
				if (isZero) {
					const dotEl = colLore.createSpan({ cls: 'wn-lore-appearance-expand-placeholder' });
					dotEl.setAttr('aria-hidden', 'true');
				} else {
					expandBtn = colLore.createEl('button', {
						cls: 'wn-lore-appearance-expand-btn clickable-icon',
						type: 'button'
					});
					const expandTip = isExpanded
						? t('corkboard.lore-appearance-toggle-collapse-tooltip')
						: t('corkboard.lore-appearance-toggle-expand-tooltip');
					expandBtn.setAttr('aria-expanded', isExpanded ? 'true' : 'false');
					expandBtn.setAttr('aria-label', expandTip);
					setTooltip(expandBtn, expandTip);
					setIcon(expandBtn, isExpanded ? 'chevron-down' : 'chevron-right');
					expandBtn.addEventListener('click', (e) => {
						e.stopPropagation();
						toggleRow();
					});
				}

				const targetEntry = record.entry ?? getCharacterFile(currentBookPath, record.name);
				const titleBtn = colLore.createEl('button', {
					cls: 'wn-lore-appearance-name-btn',
					type: 'button',
					text: record.name
				});
				setTooltip(titleBtn, t('corkboard.click-to-open-lore'));
				let hoverTimer: number | null = null;
				const clearRowHoverTimer = (): void => {
					if (hoverTimer !== null) {
						ownerWin.clearTimeout(hoverTimer);
						pendingHoverTimers.delete(hoverTimer);
						hoverTimer = null;
					}
				};
				titleBtn.addEventListener('click', (e) => {
					e.stopPropagation();
					clearRowHoverTimer();
					if (titleBtn.ownerDocument) {
						LoreHoverPopover.closeForDocument(titleBtn.ownerDocument);
					}
					openLoreEntry(record);
				});
				if (!isMobile() && options.popoverPlugin && targetEntry) {
					const popoverPlugin = options.popoverPlugin;
					titleBtn.addEventListener('mouseenter', () => {
						clearRowHoverTimer();
						if (!isLorePopoverEnabled(popoverPlugin.settings)) return;
						const delayMs = resolveHoverCardDelay(popoverPlugin.settings, 'boardLore');
						const openPopover = (): void => {
							const isHovered = typeof titleBtn.matches !== 'function' || titleBtn.matches(':hover');
							if (
								!titleBtn.isConnected
								|| !isHovered
								|| isMobile()
								|| !isLorePopoverEnabled(popoverPlugin.settings)
							) {
								return;
							}
							new LoreHoverPopover(
								titleBtn,
								targetEntry,
								popoverPlugin,
								true,
								options.bookPath || undefined
							);
						};
						if (delayMs <= 0) {
							openPopover();
							return;
						}
						hoverTimer = ownerWin.setTimeout(() => {
							if (hoverTimer !== null) {
								pendingHoverTimers.delete(hoverTimer);
								hoverTimer = null;
							}
							openPopover();
						}, delayMs);
						pendingHoverTimers.add(hoverTimer);
					});
					titleBtn.addEventListener('mouseleave', () => {
						clearRowHoverTimer();
					});
				}

				if (record.important) {
					const starEl = colLore.createSpan({ cls: 'wn-lore-appearance-important-mark' });
					starEl.setAttr('aria-hidden', 'true');
					setIcon(starEl, 'star');
				}

				if (record.loreType) {
					const typeBadge = colLore.createSpan({
						cls: 'wn-lore-appearance-type-badge',
						text: record.loreType
					});
					const typeColor = GraphRenderer.getNodeTypeColor(record.loreType, graphThemeColors);
					typeBadge.setCssProps({ '--wn-lore-type-color': typeColor });
				}

				// 列 2：出场 / 提及
				const colStats = rowEl.createDiv('wn-lore-appearance-cell wn-lore-appearance-col-stats');
				if (isZero) {
					colStats.createSpan({
						cls: 'wn-lore-appearance-zero-badge',
						text: t('corkboard.lore-appearance-never')
					});
				} else {
					colStats.createSpan({
						cls: 'wn-lore-appearance-stat-chapters',
						text: t('corkboard.lore-appearance-chapters-count', { count: String(record.chapterCount) })
					});
					colStats.createSpan({
						cls: 'wn-lore-appearance-stat-mentions',
						text: t('corkboard.lore-appearance-mentions-count', { count: String(record.totalMentions) })
					});
				}

				// 列 3：首次出场
				const colFirst = rowEl.createDiv('wn-lore-appearance-cell wn-lore-appearance-col-first');
				colFirst.createSpan({
					cls: 'wn-lore-appearance-mobile-label',
					text: t('corkboard.lore-appearance-col-first')
				});
				if (record.firstAppearance) {
					const firstChapter = record.firstAppearance.chapter;
					const firstBtn = colFirst.createEl('button', {
						cls: 'wn-lore-appearance-chapter-chip is-first',
						type: 'button'
					});
					const flagIcon = firstBtn.createSpan({ cls: 'wn-lore-appearance-chip-icon' });
					flagIcon.setAttr('aria-hidden', 'true');
					setIcon(flagIcon, 'flag');
					firstBtn.createSpan({
						cls: 'wn-lore-appearance-chip-text',
						text: firstChapter.basename
					});
					firstBtn.addEventListener('click', (e) => {
						e.stopPropagation();
						openChapter(firstChapter);
					});
				} else {
					colFirst.createSpan({ cls: 'wn-lore-appearance-dash', text: '—' });
				}

				// 列 4：最近出场 / 间隔
				const colLast = rowEl.createDiv('wn-lore-appearance-cell wn-lore-appearance-col-last');
				colLast.createSpan({
					cls: 'wn-lore-appearance-mobile-label',
					text: t('corkboard.lore-appearance-col-last')
				});
				if (record.lastAppearance) {
					const lastWrap = colLast.createDiv('wn-lore-appearance-last-wrap');
					const lastChapter = record.lastAppearance.chapter;
					const lastBtn = lastWrap.createEl('button', {
						cls: 'wn-lore-appearance-chapter-link',
						type: 'button',
						text: lastChapter.basename
					});
					lastBtn.addEventListener('click', (e) => {
						e.stopPropagation();
						openChapter(lastChapter);
					});

					this.renderGapBadge(lastWrap, record);
				} else if (record.exited) {
					const lastWrap = colLast.createDiv('wn-lore-appearance-last-wrap');
					this.renderGapBadge(lastWrap, record);
				} else {
					colLast.createSpan({ cls: 'wn-lore-appearance-dash', text: '—' });
				}

				// 列 5：全书出场分布热力轨
				const colDist = rowEl.createDiv('wn-lore-appearance-cell wn-lore-appearance-col-dist');
				if (record.buckets.length > 0) {
					const distMeta = colDist.createDiv('wn-lore-appearance-mobile-dist-meta');
					distMeta.createSpan({
						cls: 'wn-lore-appearance-mobile-label',
						text: t('corkboard.lore-appearance-col-dist')
					});
					const heatmapEl = colDist.createDiv('wn-lore-appearance-heatmap');
					heatmapEl.setAttr('aria-label', t('corkboard.lore-appearance-col-dist'));
					for (const bucket of record.buckets) {
						const cellEl = heatmapEl.createSpan({
							cls: `wn-lore-appearance-heat-cell is-level-${bucket.level}`
						});
						setTooltip(cellEl, this.formatBucketTooltip(bucket));
					}
				} else {
					colDist.createSpan({ cls: 'wn-lore-appearance-dash', text: '—' });
				}

				// 展开后的章节明细区（复用既有迷你卡片与首出/峰值标记）
				if (isExpanded) {
					detailEl = renderDetailDrawer(itemEl, record);
				}
			};

			const canCreateFragment = typeof ownerWin?.createFragment === 'function';
			let batchFragment: DocumentFragment | null = null;

			runChunkedRender({
				container: listShell,
				items: visibleRecords,
				syncThreshold: APPEARANCE_SYNC_THRESHOLD,
				initialChunkSize: APPEARANCE_INITIAL_CHUNK,
				maxItemsPerFrame: APPEARANCE_MAX_PER_FRAME,
				ownerComponent: options.ownerComponent,
				shouldContinue: () => renderGeneration === currentGen,
				renderItem: (record) => {
					if (!rowsAttached || !canCreateFragment) {
						renderRecordRow(rowsContainer, record);
						return;
					}
					if (!batchFragment) {
						batchFragment = ownerWin.createFragment();
					}
					renderRecordRow(batchFragment as unknown as HTMLElement, record);
				},
				onBatchComplete: () => {
					if (batchFragment) {
						rowsContainer.appendChild(batchFragment);
						batchFragment = null;
					}
					if (!rowsAttached) {
						listShell.appendChild(rowsContainer);
						rowsAttached = true;
					}
				}
			});
		};

		renderAll();
	}

	private static async resolveLoreTypes(
		app: App,
		entries: readonly LoreEntry[]
	): Promise<Map<string, string>> {
		const result = new Map<string, string>();
		const entriesByFile = new Map<TFile, LoreEntry[]>();
		for (const entry of entries) {
			if (!entry.file) continue;
			const list = entriesByFile.get(entry.file);
			if (list) list.push(entry);
			else entriesByFile.set(entry.file, [entry]);
		}

		const fileEntriesList = Array.from(entriesByFile.entries());
		for (let i = 0; i < fileEntriesList.length; i += SNAPSHOT_BATCH_SIZE) {
			const batch = fileEntriesList.slice(i, i + SNAPSHOT_BATCH_SIZE);
			await Promise.all(
				batch.map(async ([file, fileEntries]) => {
				const cache = app.metadataCache.getFileCache(file);
				const isExplicitSingle = isSingleFileLoreFrontmatter(cache?.frontmatter);
				const h2Headings = isExplicitSingle ? [] : (cache?.headings ?? []).filter(h => h.level === 2);
				const isMultiEntry = h2Headings.length > 0;

				if (!isMultiEntry) {
					const fm = cache?.frontmatter;
					const rawFmType: unknown = fm?.['type'] ?? fm?.['类型'] ?? fm?.['類型'] ?? fm?.['分類'];
					if (typeof rawFmType === 'string' || typeof rawFmType === 'number') {
						const trimmed = String(rawFmType).trim();
						if (trimmed) {
							for (const entry of fileEntries) result.set(entry.heading, trimmed);
							return;
						}
					}
				}

				let content = '';
				try {
					content = await app.vault.cachedRead(file);
				} catch {
					return;
				}
				if (!content) return;

				if (!isMultiEntry) {
					const match = content.match(LORE_TYPE_LINE_REGEX);
					const trimmed = match?.[1]?.trim();
					if (trimmed) {
						for (const entry of fileEntries) result.set(entry.heading, trimmed);
					}
					return;
				}

				const lines = content.split('\n');
				const allHeadings = cache?.headings ?? [];
				const sectionRanges = new Map<string, { start: number; end: number }>();
				let nextEnd = lines.length;
				for (let i = allHeadings.length - 1; i >= 0; i--) {
					const heading = allHeadings[i];
					if (heading.level > 2) continue;
					if (heading.level === 2) {
						sectionRanges.set(cleanLoreHeading(heading.heading), {
							start: heading.position.end.line + 1,
							end: nextEnd
						});
					}
					nextEnd = heading.position.start.line;
				}

				for (const entry of fileEntries) {
					const range = sectionRanges.get(cleanLoreHeading(entry.heading));
					if (!range) continue;
					const chunk = lines.slice(range.start, range.end).join('\n');
					const match = chunk.match(LORE_TYPE_LINE_REGEX);
					const trimmed = match?.[1]?.trim();
					if (trimmed) result.set(entry.heading, trimmed);
				}
			})
			);
		}

		return result;
	}

	private static renderGapBadge(container: HTMLElement, record: LoreAppearanceRecord): void {
		if (record.exited) {
			const badge = container.createSpan({
				cls: 'wn-lore-appearance-gap-badge is-exited'
			});
			const iconEl = badge.createSpan({ cls: 'wn-lore-appearance-gap-icon' });
			iconEl.setAttr('aria-hidden', 'true');
			setIcon(iconEl, 'log-out');
			badge.createSpan({
				text: t('corkboard.lore-appearance-exited')
			});
			return;
		}
		if (record.chaptersSinceLast === null) return;
		if (record.chaptersSinceLast === 0) {
			container.createSpan({
				cls: 'wn-lore-appearance-gap-badge is-active',
				text: t('corkboard.lore-appearance-latest-chapter')
			});
			return;
		}
		if (record.isLongAbsent) {
			const badge = container.createSpan({
				cls: 'wn-lore-appearance-gap-badge is-absent'
			});
			const iconEl = badge.createSpan({ cls: 'wn-lore-appearance-gap-icon' });
			iconEl.setAttr('aria-hidden', 'true');
			setIcon(iconEl, 'clock');
			badge.createSpan({
				text: t('corkboard.lore-appearance-absent-warning', {
					count: String(record.chaptersSinceLast)
				})
			});
			return;
		}
		container.createSpan({
			cls: 'wn-lore-appearance-gap-badge is-normal',
			text: t('corkboard.lore-appearance-absent-gap', {
				count: String(record.chaptersSinceLast)
			})
		});
	}

	private static formatBucketTooltip(bucket: LoreAppearanceBucket): string {
		const isSingle = bucket.startChapterNumber === bucket.endChapterNumber;
		if (bucket.mentionCount > 0) {
			if (isSingle) {
				return t('corkboard.lore-appearance-bucket-single-hit', {
					chapter: String(bucket.startChapterNumber),
					mentions: String(bucket.mentionCount)
				});
			}
			return t('corkboard.lore-appearance-bucket-range-hit', {
				start: String(bucket.startChapterNumber),
				end: String(bucket.endChapterNumber),
				chapters: String(bucket.chapterCount),
				mentions: String(bucket.mentionCount)
			});
		}
		if (isSingle) {
			return t('corkboard.lore-appearance-bucket-single-empty', {
				chapter: String(bucket.startChapterNumber)
			});
		}
		return t('corkboard.lore-appearance-bucket-range-empty', {
			start: String(bucket.startChapterNumber),
			end: String(bucket.endChapterNumber)
		});
	}
}
