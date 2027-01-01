import { showPluginNotice, showWarningNotice } from '../../services/PluginNoticeService';
import { setIcon, setTooltip } from 'obsidian';
import type { App, Component, TFile } from 'obsidian';
import { ForeshadowingStatus, type ParsedForeshadowingEntry } from '../../types/foreshadowing';
import { ForeshadowingRecoveryModal, type ForeshadowingRecoveryModalPlugin } from '../ForeshadowingModal';
import { ForeshadowingEditModal } from '../ForeshadowingEditModal';
import {
	executeForeshadowingRecovery,
	type ForeshadowingModalPlugin
} from './ForeshadowingModalHelpers';
import { getLocale, t } from '../../i18n';
import { getForeshadowingStatusText } from '../../i18n/data-keys';
import type { ChapterSorterContext, ChapterReferenceResolver } from '../../services/ChapterSorter';
import { ChapterSorter } from '../../services/ChapterSorter';
import { ForeshadowingParser } from '../../utils/ForeshadowingParser';
import { smartLocateAndHighlight } from '../../utils/leaf';
import type { ForeshadowingViewManager } from '../ForeshadowingView';
import { createCardImportanceButton } from './CardImportanceButton';
import { normalizeWorkbenchSearchText, resolveWorkbenchFilterTokens } from '../../services/WorkbenchFilterIndex';

export type ForeshadowingBoardStatusManager = Pick<
	ForeshadowingViewManager,
	'markAsPartiallyRecovered' | 'markAsRecovered' | 'markAsDeprecated' | 'markAsPending' | 'toggleImportance'
> & Partial<Pick<
	ForeshadowingViewManager,
	'updateForeshadowingEntry' | 'getExistingTagsByFolder'
>>;

export interface ForeshadowingBoardPlugin extends ForeshadowingRecoveryModalPlugin {
	foreshadowingManager: ForeshadowingBoardStatusManager;
	timelineManager?: ForeshadowingModalPlugin['timelineManager'];
}

export interface ForeshadowingFilterOptions {
	query?: string | readonly string[];
	selectedTags?: readonly string[] | ReadonlySet<string>;
	onlyImportant?: boolean;
}

export interface ForeshadowingBoardOptions {
	app: App;
	plugin: ForeshadowingBoardPlugin;
	ownerComponent: Component;
	container: HTMLElement;
	entries: ParsedForeshadowingEntry[];
	foreshadowingFile: TFile | null;
	query: string | readonly string[];
	selectedTags?: readonly string[] | ReadonlySet<string>;
	onlyImportant?: boolean;
	currentBookPath: string;
	reloadBoard: () => void;
	onSelectedTagsChange?: (nextTags: string[]) => void;
}

export class ForeshadowingBoardRenderer {
	static filterEntries(
		entries: ParsedForeshadowingEntry[],
		options: ForeshadowingFilterOptions = {}
	): ParsedForeshadowingEntry[] {
		const { query = '', selectedTags, onlyImportant = false } = options;
		const tags = selectedTags instanceof Set ? [...selectedTags] : [...(selectedTags ?? [])];
		const normalizeText = typeof query === 'string'
			? (text: string) => text.toLowerCase()
			: normalizeWorkbenchSearchText;
		const tokens = typeof query === 'string'
			? [query.trim().toLowerCase()].filter(Boolean)
			: resolveWorkbenchFilterTokens(query);

		const matchesEntry = (entry: ParsedForeshadowingEntry, term: string): boolean => {
			if (!term) return true;
			// 匹配标题/说明
			if (normalizeText(entry.description).includes(term)) return true;

			// 匹配标签
			if (entry.tags.some(t => normalizeText(t).includes(term))) return true;

			// 匹配引用原文
			if (entry.contents.some(c => normalizeText(c.text).includes(term) || (c.source && normalizeText(c.source).includes(term)))) return true;

			// 匹配预计回收位置
			const expectedText = ForeshadowingParser.formatExpectedRecoveryText(entry.expectedRecovery);
			if (expectedText && normalizeText(expectedText).includes(term)) return true;

			// 匹配回收记录说明及章节
			if (entry.recoveryLogs && entry.recoveryLogs.some(l => (l.note && normalizeText(l.note).includes(term)) || (l.quote && normalizeText(l.quote).includes(term)) || normalizeText(l.file).includes(term))) return true;

			return false;
		};

		return entries.filter((entry) => {
			if (onlyImportant && !entry.important) {
				return false;
			}
			if (tags.length > 0 && !entry.tags.some(t => tags.includes(t))) {
				return false;
			}
			return tokens.every(token => matchesEntry(entry, token));
		});
	}

	static async render(options: ForeshadowingBoardOptions): Promise<void> {
		const {
			app,
			plugin,
			container,
			entries,
			foreshadowingFile,
			query,
			selectedTags,
			onlyImportant,
			currentBookPath,
			reloadBoard,
			onSelectedTagsChange
		} = options;

		const tags: string[] = selectedTags ? Array.from(selectedTags) : [];
		const selectedTagSet = new Set<string>(tags);

		// 按关键词和重要标记过滤出基准集合，用于统计各标签计数并渲染顶部标签筛选栏
		const baseEntries = ForeshadowingBoardRenderer.filterEntries(entries, {
			query,
			onlyImportant
		});

		const tagCounts = new Map<string, number>();
		const allKnownTags = new Set<string>();
		for (const entry of entries) {
			for (const tag of entry.tags) {
				if (tag) allKnownTags.add(tag);
			}
		}
		for (const entry of baseEntries) {
			for (const tag of entry.tags) {
				if (!tag) continue;
				tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
			}
		}

		const orderedTags = Array.from(allKnownTags).sort((a, b) => a.localeCompare(b, 'zh'));
		if (foreshadowingFile && orderedTags.length > 0 && onSelectedTagsChange) {
			const tagsHost = container.createDiv('wn-foreshadowing-board-tags-host');
			const tabBar = tagsHost.createDiv('wn-lore-file-tabs');

			const isAllActive = selectedTagSet.size === 0;
			const allBtn = tabBar.createEl('button', {
				cls: isAllActive ? 'wn-lore-file-tab is-active' : 'wn-lore-file-tab',
				type: 'button'
			});
			allBtn.setAttr('aria-pressed', isAllActive ? 'true' : 'false');
			allBtn.createSpan({ cls: 'wn-lore-file-tab-label', text: t('common.all-tags') });
			allBtn.createSpan({ cls: 'wn-lore-file-tab-count', text: String(baseEntries.length) });
			setTooltip(allBtn, t('common.all-tags'));
			allBtn.addEventListener('click', () => {
				if (selectedTagSet.size === 0) return;
				onSelectedTagsChange([]);
			});

			for (const tag of orderedTags) {
				const count = tagCounts.get(tag) ?? 0;
				const isSelected = selectedTagSet.has(tag);
				const tagLabel = `#${tag}`;
				const tabBtn = tabBar.createEl('button', {
					cls: isSelected ? 'wn-lore-file-tab is-active' : 'wn-lore-file-tab',
					type: 'button'
				});
				tabBtn.setAttr('aria-pressed', isSelected ? 'true' : 'false');
				tabBtn.createSpan({ cls: 'wn-lore-file-tab-label', text: tagLabel });
				tabBtn.createSpan({ cls: 'wn-lore-file-tab-count', text: String(count) });
				setTooltip(tabBtn, `${tagLabel} (${count})`);
				tabBtn.addEventListener('click', () => {
					const nextSet = new Set(selectedTagSet);
					if (nextSet.has(tag)) nextSet.delete(tag);
					else nextSet.add(tag);
					onSelectedTagsChange(Array.from(nextSet));
				});
			}
		}

		const boardContainer = container.createDiv('wn-foreshadowing-board-container');

		const hasActiveQuery = typeof query === 'string'
			? query.trim().length > 0
			: query.some(t => t.trim().length > 0);
		const hasActiveFilter = Boolean(hasActiveQuery || tags.length > 0 || onlyImportant);
		if (!foreshadowingFile || entries.length === 0) {
			boardContainer.createDiv({
				cls: 'wn-corkboard-empty-msg',
				text: hasActiveFilter ? t('corkboard.filter-no-results') : t('corkboard.no-foreshadowing')
			});
			return;
		}

		// 按搜索关键词、标签和重要标记过滤
		const filteredEntries = ForeshadowingBoardRenderer.filterEntries(entries, {
			query,
			selectedTags: tags,
			onlyImportant
		});

		if (filteredEntries.length === 0) {
			boardContainer.createDiv({
				cls: 'wn-corkboard-empty-msg',
				text: t('corkboard.filter-no-results')
			});
			return;
		}

		// 4 大分类归组（待埋设 / 待回收 / 已回收 / 已废弃）
		const plannedEntries = filteredEntries.filter(
			e => e.status === ForeshadowingStatus.Planned
		);
		const pendingEntries = filteredEntries.filter(
			e => e.status === ForeshadowingStatus.Pending || e.status === ForeshadowingStatus.PartiallyRecovered
		);
		const recoveredEntries = filteredEntries.filter(
			e => e.status === ForeshadowingStatus.Recovered
		);
		const deprecatedEntries = filteredEntries.filter(
			e => e.status === ForeshadowingStatus.Deprecated
		);

		// 按最新时间戳倒序排列（最新在最上方，与侧边栏规则保持一致）
		const getEntrySortTime = (entry: ParsedForeshadowingEntry): string => {
			if (entry.recoveryLogs && entry.recoveryLogs.length > 0) {
				for (let i = entry.recoveryLogs.length - 1; i >= 0; i--) {
					if (entry.recoveryLogs[i].time) return entry.recoveryLogs[i].time;
				}
			}
			if (entry.recoveredAts && entry.recoveredAts.length > 0) {
				for (let i = entry.recoveredAts.length - 1; i >= 0; i--) {
					if (entry.recoveredAts[i]) return entry.recoveredAts[i];
				}
			}
			if (entry.recoveredAt) return entry.recoveredAt;

			if (entry.contents && entry.contents.length > 0) {
				for (let i = entry.contents.length - 1; i >= 0; i--) {
					if (entry.contents[i].time) return entry.contents[i].time;
				}
			}

			return entry.createdAt || '';
		};

		plannedEntries.sort((a, b) => getEntrySortTime(b).localeCompare(getEntrySortTime(a)));
		pendingEntries.sort((a, b) => getEntrySortTime(b).localeCompare(getEntrySortTime(a)));
		recoveredEntries.sort((a, b) => getEntrySortTime(b).localeCompare(getEntrySortTime(a)));
		deprecatedEntries.sort((a, b) => getEntrySortTime(b).localeCompare(getEntrySortTime(a)));

		// 折叠状态记忆
		const collapsedGroups = new Set<string>();

		// 渲染 4 个分组
		ForeshadowingBoardRenderer.renderGroupSection({
			app,
			plugin,
			container: boardContainer,
			groupId: 'planned',
			title: getForeshadowingStatusText('planned'),
			entries: plannedEntries,
			statusType: 'planned',
			foreshadowingFile,
			currentBookPath,
			collapsedGroups,
			reloadBoard
		});

		ForeshadowingBoardRenderer.renderGroupSection({
			app,
			plugin,
			container: boardContainer,
			groupId: 'pending',
			title: t('foreshadowing.group-pending') || '待回收',
			entries: pendingEntries,
			statusType: 'pending',
			foreshadowingFile,
			currentBookPath,
			collapsedGroups,
			reloadBoard
		});

		ForeshadowingBoardRenderer.renderGroupSection({
			app,
			plugin,
			container: boardContainer,
			groupId: 'recovered',
			title: t('foreshadowing.group-recovered') || '已回收',
			entries: recoveredEntries,
			statusType: 'recovered',
			foreshadowingFile,
			currentBookPath,
			collapsedGroups,
			reloadBoard
		});

		ForeshadowingBoardRenderer.renderGroupSection({
			app,
			plugin,
			container: boardContainer,
			groupId: 'deprecated',
			title: t('foreshadowing.group-deprecated') || '已废弃',
			entries: deprecatedEntries,
			statusType: 'deprecated',
			foreshadowingFile,
			currentBookPath,
			collapsedGroups,
			reloadBoard
		});
	}

	private static renderGroupSection(opts: {
		app: App;
		plugin: ForeshadowingBoardPlugin;
		container: HTMLElement;
		groupId: string;
		title: string;
		entries: ParsedForeshadowingEntry[];
		statusType: 'planned' | 'pending' | 'recovered' | 'deprecated';
		foreshadowingFile: TFile;
		currentBookPath: string;
		collapsedGroups: Set<string>;
		reloadBoard: () => void;
	}): void {
		const { app, plugin, container, groupId, title, entries, statusType, foreshadowingFile, currentBookPath, collapsedGroups, reloadBoard } = opts;

		if (entries.length === 0) return;

		const section = container.createDiv(`wn-foreshadowing-group-section wn-group-${statusType}`);
		
		// 分组标题栏 (完全复用全章节/分卷 and 设定卡片标准的 wn-corkboard-volume-header 结构)
		const header = section.createDiv('wn-corkboard-volume-header wn-clickable');
		const iconSpan = header.createSpan({ cls: 'wn-volume-header-icon' });
		setIcon(iconSpan, 'chevron-down');

		header.createSpan({
			cls: 'wn-volume-header-title',
			text: `${title} (${entries.length})`
		});

		const listContainer = section.createDiv('wn-foreshadowing-card-list');

		let isCollapsed = collapsedGroups.has(groupId);
		if (isCollapsed) {
			section.addClass('is-collapsed');
			setIcon(iconSpan, 'chevron-right');
		}

		header.onclick = () => {
			isCollapsed = !isCollapsed;
			if (isCollapsed) {
				collapsedGroups.add(groupId);
				section.addClass('is-collapsed');
				setIcon(iconSpan, 'chevron-right');
			} else {
				collapsedGroups.delete(groupId);
				section.removeClass('is-collapsed');
				setIcon(iconSpan, 'chevron-down');
			}
		};

		const chapterRefIndex = typeof app?.vault?.getAbstractFileByPath === 'function'
			? ChapterSorter.createReferenceIndex(app, plugin, currentBookPath === '/' ? '' : currentBookPath, {
				sourcePath: foreshadowingFile.path
			})
			: undefined;

		// 渲染卡片列表
		for (const entry of entries) {
			ForeshadowingBoardRenderer.renderCardItem({
				app,
				plugin,
				container: listContainer,
				entry,
				foreshadowingFile,
				currentBookPath,
				reloadBoard,
				chapterRefIndex
			});
		}
	}

	private static renderCardItem(opts: {
		app: App;
		plugin: ForeshadowingBoardPlugin;
		container: HTMLElement;
		entry: ParsedForeshadowingEntry;
		foreshadowingFile: TFile;
		currentBookPath: string;
		reloadBoard: () => void;
		chapterRefIndex?: ChapterReferenceResolver;
	}): void {
		const { app, plugin, container, entry, foreshadowingFile, currentBookPath, reloadBoard, chapterRefIndex } = opts;
		const fm = plugin.foreshadowingManager;

		const isImportant = Boolean(entry.important);
		const card = container.createDiv(`wn-foreshadowing-board-card wn-card-status-${entry.status}${isImportant ? ' is-important' : ''}`);

		// ─────────────────────────────────────────────
		// 第 1 行：伏笔标题 + 状态徽章 + 标签
		// ─────────────────────────────────────────────
		const line1 = card.createDiv('wn-foreshadowing-card-line1');
		
		const isPhone = container.ownerDocument.body.classList.contains('is-phone');
		const headerGroup = line1.createDiv(isPhone ? 'wn-foreshadowing-card-meta' : 'wn-card-title-wrapper');
		headerGroup.createSpan({
			cls: `wn-badge wn-foreshadowing-status-badge wn-status-${entry.status}`,
			text: getForeshadowingStatusText(entry.status)
		});
		
		const titleSpan = (isPhone ? line1 : headerGroup).createSpan({
			cls: 'wn-card-description-title',
			text: entry.description
		});
		setTooltip(titleSpan, entry.description, { classes: ['wn-tooltip-left'] });
		titleSpan.onclick = async (e) => {
			e.stopPropagation();
			if (!foreshadowingFile) {
				showWarningNotice(t('common.file-not-found', { name: t('common.default-foreshadowing-filename') }));
				return;
			}
			const fileCache = app.metadataCache.getFileCache(foreshadowingFile);
			let fallbackLine: number | undefined;
			if (fileCache?.headings) {
				for (const h of fileCache.headings) {
					if (h.heading.trim() === entry.description.trim()) {
						fallbackLine = h.position.start.line;
						break;
					}
				}
			}
			await smartLocateAndHighlight(
				app,
				foreshadowingFile,
				[`## ${entry.description}`, `# ${entry.description}`, entry.description, `**说明**：${entry.description}`],
				{ splitIfNew: true, fallbackLine }
			);
		};

		// 预计回收位置徽章（有配置时展示在行 1 标签旁）
		const expectedText = ForeshadowingParser.formatExpectedRecoveryText(entry.expectedRecovery);
		if (expectedText) {
			const expectedBadge = (isPhone ? headerGroup : line1).createSpan({
				cls: 'wn-foreshadowing-expected-badge'
			});
			const iconEl = expectedBadge.createSpan({ cls: 'wn-foreshadowing-expected-icon' });
			setIcon(iconEl, 'target');
			const colon = getLocale() === 'en' ? ': ' : '：';
			expectedBadge.createSpan({ text: `${t('foreshadowing.expected-recovery-short')}${colon}${expectedText}` });
		}

		if (entry.tags && entry.tags.length > 0) {
			const tagsWrapper = (isPhone ? headerGroup : line1).createDiv('wn-card-tags-wrapper');
			for (const tag of entry.tags) {
				tagsWrapper.createSpan({ cls: 'wn-card-tag-badge', text: `#${tag}` });
			}
		}

		createCardImportanceButton({
			container: line1,
			isImportant,
			cardEl: card,
			onToggle: async () => {
				if (fm && foreshadowingFile) {
					const newImportant = await fm.toggleImportance(foreshadowingFile, entry.description);
					entry.important = newImportant;
				}
			}
		});

		// ─────────────────────────────────────────────
		// 第 2 行：微型连线步进器 (左) + 快捷操作按钮 (右)
		// ─────────────────────────────────────────────
		const line2 = card.createDiv('wn-foreshadowing-card-line2');

		// 左侧：步进器
		const stepperEl = line2.createDiv('wn-foreshadowing-stepper');
		ForeshadowingBoardRenderer.renderStepperNodes(stepperEl, entry);

		// 右侧：操作按钮组
		const actionsEl = line2.createDiv('wn-card-actions-wrapper');

		// 编辑按钮（所有状态均可用）
		if (typeof fm?.updateForeshadowingEntry === 'function') {
			const editBtn = actionsEl.createEl('button', {
				type: 'button',
				cls: 'wn-card-action-btn mod-edit',
				text: t('common.edit')
			});
			editBtn.onclick = (e) => {
				e.stopPropagation();
				void (async () => {
					let extraTags: string[] = [];
					try {
						if (fm.getExistingTagsByFolder) {
							extraTags = await fm.getExistingTagsByFolder(currentBookPath);
						}
					} catch {
						// Graceful fallback
					}
					new ForeshadowingEditModal({
						app,
						plugin: plugin as unknown as ForeshadowingModalPlugin,
						folderPath: currentBookPath,
						mode: 'edit',
						entry,
						extraTags,
						onSubmit: async (data) => {
							const res = await fm.updateForeshadowingEntry!(foreshadowingFile, entry.description, {
								description: data.description,
								tags: data.tags,
								status: data.status,
								expectedRecovery: data.expectedRecovery,
								contents: data.contents,
								recoveryLogs: data.recoveryLogs
							});
							if (res.conflict) {
								showWarningNotice(t('notice.foreshadowing-duplicate'));
								return false;
							}
							if (res.success) {
								showPluginNotice(t('notice.foreshadowing-updated'));
								reloadBoard();
								return true;
							}
							return false;
						}
					}).open();
				})();
			};
		}

		if (
			entry.status === ForeshadowingStatus.Planned
			|| entry.status === ForeshadowingStatus.Pending
			|| entry.status === ForeshadowingStatus.PartiallyRecovered
		) {
			// 回收按钮
			const recoverBtn = actionsEl.createEl('button', {
				cls: 'wn-card-action-btn mod-stage',
				text: t('foreshadowing.action-recovery') || '回收'
			});
			recoverBtn.onclick = (e) => {
				e.stopPropagation();
				new ForeshadowingRecoveryModal(
					app,
					plugin,
					entry.description,
					currentBookPath,
					(recoveryFileNames, isStage, note, quote) => {
						void executeForeshadowingRecovery({
							manager: fm,
							foreshadowingFile,
							description: entry.description,
							recoveryFileNames,
							isStage,
							note,
							quote,
							logTag: '[ForeshadowingBoardRenderer]',
							onSuccess: reloadBoard
						});
					}
				).open();
			};

			// 废弃按钮
			const abandonBtn = actionsEl.createEl('button', {
				cls: 'wn-card-action-btn mod-abandon',
				text: t('foreshadowing.action-deprecate') || '废弃'
			});
			abandonBtn.onclick = (e) => {
				e.stopPropagation();
				void (async () => {
					if (!fm) return;
					const success = await fm.markAsDeprecated(foreshadowingFile, entry.description);
					if (success) {
						showPluginNotice(t('status.deprecated') || '已标记废弃');
						reloadBoard();
					}
				})();
			};
		} else if (entry.status === ForeshadowingStatus.Deprecated) {
			// 恢复按钮
			const restoreBtn = actionsEl.createEl('button', {
				cls: 'wn-card-action-btn mod-restore',
				text: t('foreshadowing.action-restore') || '恢复'
			});
			restoreBtn.onclick = (e) => {
				e.stopPropagation();
				void (async () => {
					if (!fm) return;
					const success = await fm.markAsPending(foreshadowingFile, entry.description);
					if (success) {
						showPluginNotice(t('common.status-updated', { status: getForeshadowingStatusText(ForeshadowingStatus.Pending) }) || '已恢复待回收');
						reloadBoard();
					}
				})();
			};
		}

		// ─────────────────────────────────────────────
		// 第 3 行：关联出处章节与原文引用片段（完整渲染多条标注引用；规划伏笔无正文时展示待埋设提示）
		// ─────────────────────────────────────────────
		const line3 = card.createDiv('wn-foreshadowing-card-line3');
		const hasSourceContent = Boolean(
			(entry.contents && entry.contents.some(c => c.source || c.text))
			|| entry.sourceFile
		);
		if (!hasSourceContent) {
			line3.createDiv({
				cls: 'wn-foreshadowing-planned-hint',
				text: t('foreshadowing.planned-no-source-hint')
			});
		} else {
			const contentsList = (entry.contents && entry.contents.length > 0)
				? entry.contents
				: [{ source: entry.sourceFile || '', time: entry.createdAt || '', text: '' }];

			for (const contentItem of contentsList) {
				const sourceChapterName = contentItem.source || entry.sourceFile || '';
				const sourceTime = contentItem.time || entry.createdAt || '';
				const quoteText = contentItem.text || '';

				if (!sourceChapterName && !quoteText) continue;

				const quoteItemBox = line3.createDiv('wn-card-source-quote-item');

				const sourceHeader = quoteItemBox.createDiv('wn-card-source-header');
				sourceHeader.createSpan({ cls: 'wn-card-source-tag', text: t('common.tag-source') });

				if (sourceChapterName) {
					const isSourceBroken = Boolean(chapterRefIndex && !chapterRefIndex.resolve(sourceChapterName));
					const chapterLink = sourceHeader.createSpan({
						cls: isSourceBroken ? 'wn-card-chapter-link wn-clickable-link is-broken' : 'wn-card-chapter-link wn-clickable-link',
						text: `[[${ChapterSorter.extractWikilinkDisplay(sourceChapterName)}]]`
					});
					if (isSourceBroken) {
						chapterLink.createSpan({
							cls: 'wn-broken-link-tag',
							text: t('timeline.chapter-link-broken-badge')
						});
						setTooltip(chapterLink, t('foreshadowing.chapter-link-broken'));
					}

					chapterLink.onclick = (e) => {
						e.stopPropagation();
						void ForeshadowingBoardRenderer.jumpToChapterLocation(
							app,
							plugin,
							currentBookPath,
							sourceChapterName,
							quoteText,
							entry.description
						);
					};
				}

				if (sourceTime) {
					sourceHeader.createSpan({ cls: 'wn-card-source-time', text: ` - ${sourceTime}` });
				}

				if (quoteText) {
					const quoteBox = quoteItemBox.createDiv('wn-card-quote-box');
					quoteBox.createDiv({ cls: 'wn-card-quote-text', text: quoteText });
				}
			}
		}

		// ─────────────────────────────────────────────
		// 第 4 行：回收阶段轨迹及关联回收原文
		// ─────────────────────────────────────────────
		if (entry.recoveryLogs && entry.recoveryLogs.length > 0) {
			const line4 = card.createDiv('wn-foreshadowing-card-line4');
			const headerEl = line4.createDiv({ cls: 'wn-card-recovery-logs-header' });
			headerEl.createSpan({ text: t('foreshadowing.recovery-trail') });
			headerEl.createDiv({ cls: 'wn-card-recovery-logs-divider' });

			const logsList = line4.createDiv('wn-card-recovery-logs-list');
			for (const log of entry.recoveryLogs) {
				const logRow = logsList.createDiv('wn-card-recovery-log-row');
				
				const tagLabel = log.stageType === 'stage' ? t('common.tag-stage-log') : t('common.tag-final-log');
				logRow.createSpan({ cls: `wn-log-tag-label mod-${log.stageType}`, text: tagLabel });

				const isLogBroken = Boolean(chapterRefIndex && !chapterRefIndex.resolve(log.file));
				const logChapterLink = logRow.createSpan({
					cls: isLogBroken ? 'wn-card-chapter-link wn-clickable-link is-broken' : 'wn-card-chapter-link wn-clickable-link',
					text: `[[${ChapterSorter.extractWikilinkDisplay(log.file)}]]`
				});
				if (isLogBroken) {
					logChapterLink.createSpan({
						cls: 'wn-broken-link-tag',
						text: t('timeline.chapter-link-broken-badge')
					});
					setTooltip(logChapterLink, t('foreshadowing.chapter-link-broken'));
				}

				if (log.time) {
					logRow.createSpan({ cls: 'wn-log-time', text: ` - ${log.time}` });
				}

				if (log.note) {
					const noteColon = getLocale() === 'en' ? ': ' : '：';
					logRow.createSpan({ cls: 'wn-log-note', text: `${noteColon}${log.note}` });
				}

				logChapterLink.onclick = (e) => {
					e.stopPropagation();
					void ForeshadowingBoardRenderer.jumpToChapterLocation(
						app,
						plugin,
						currentBookPath,
						log.file,
						log.quote,
						log.note,
						entry.description
					);
				};

				if (log.quote) {
					const logQuoteBox = logRow.createDiv('wn-card-quote-box mod-recovery-quote');
					logQuoteBox.createDiv({ cls: 'wn-card-quote-text', text: log.quote });
				}
			}
		}
	}

	private static renderStepperNodes(container: HTMLElement, entry: ParsedForeshadowingEntry): void {
		container.empty();

		const logs = entry.recoveryLogs || [];
		const hasLogs = logs.length > 0;
		const hasLegacyRecovered = entry.recoveryFiles && entry.recoveryFiles.length > 0;
		const isRecovered = entry.status === ForeshadowingStatus.Recovered;

		// 节点 1: 伏笔初始埋下节点 (首次标注)
		const sourceNode = container.createDiv({
			cls: `wn-foreshadowing-step-item is-source${!isRecovered && !hasLogs && !hasLegacyRecovered ? ' is-current' : ''}`
		});
		const sourceDot = sourceNode.createDiv({ cls: 'wn-foreshadowing-step-dot' });
		setIcon(sourceDot, 'bookmark');

		const firstContent = entry.contents && entry.contents.length > 0 ? entry.contents[0] : null;
		const firstSource = firstContent?.source || entry.sourceFile || '';
		const firstSourceName = firstSource ? ChapterSorter.extractWikilinkDisplay(firstSource) : '';
		const firstTime = firstContent?.time || entry.createdAt || '';

		if (firstSourceName) {
			setTooltip(sourceNode, `${t('modal.first-marked-at', { name: firstSourceName }) || `首次标注于 ${firstSourceName}`}${firstTime ? ' · ' + firstTime : ''}`, { classes: ['wn-tooltip-left'] });
		} else {
			sourceNode.addClass('is-planned');
			setTooltip(sourceNode, `${getForeshadowingStatusText('planned')}${firstTime ? ' · ' + firstTime : ''}`, { classes: ['wn-tooltip-left'] });
		}

		// 阶段/终结节点
		if (hasLogs) {
			logs.forEach((log, index) => {
				container.createDiv({ cls: `wn-foreshadowing-step-line ${log.stageType === 'final' ? 'is-final' : 'is-stage'}` });

				const isCurrent = !isRecovered && index === logs.length - 1 && log.stageType !== 'final';
				const node = container.createDiv({ cls: `wn-foreshadowing-step-item ${log.stageType === 'final' ? 'is-final' : 'is-stage'}${isCurrent ? ' is-current' : ''}` });
				const dot = node.createDiv({ cls: 'wn-foreshadowing-step-dot' });
				setIcon(dot, 'circle');

				const fileName = ChapterSorter.extractWikilinkDisplay(log.file);
				const tooltip = `${fileName}${log.time ? ' · ' + log.time : ''}${log.note ? '\n' + log.note : ''}`;
				setTooltip(node, tooltip, { classes: ['wn-tooltip-left'] });
			});
		} else if (hasLegacyRecovered) {
			entry.recoveryFiles!.forEach((file, index) => {
				container.createDiv({ cls: 'wn-foreshadowing-step-line is-final' });
				const node = container.createDiv({ cls: 'wn-foreshadowing-step-item is-final' });
				const dot = node.createDiv({ cls: 'wn-foreshadowing-step-dot' });
				setIcon(dot, 'circle');
				const fileName = ChapterSorter.extractWikilinkDisplay(file);
				const time = entry.recoveredAts && entry.recoveredAts[index] ? entry.recoveredAts[index] : '';
				setTooltip(node, `${fileName}${time ? ' · ' + time : ''}`, { classes: ['wn-tooltip-left'] });
			});
		}

		// 末尾待完成节点（若未彻底回收）
		if (entry.status !== ForeshadowingStatus.Recovered) {
			container.createDiv({ cls: 'wn-foreshadowing-step-line is-pending-tail' });
			const tailNode = container.createDiv({ cls: 'wn-foreshadowing-step-item is-pending-tail' });
			const tailDot = tailNode.createDiv({ cls: 'wn-foreshadowing-step-dot' });
			setIcon(tailDot, 'circle');
			setTooltip(tailNode, t('common.mark-final-recovered') || '待彻底回收');
		}
	}

	/**
	 * 点击章节链接分屏打开文件并高亮跳转目标行
	 */
	public static async jumpToChapterLocation(
		app: App,
		plugin: ChapterSorterContext,
		currentBookPath: string,
		chapterName: string,
		quoteText?: string,
		noteText?: string,
		titleText?: string
	): Promise<void> {
		if (!chapterName) return;

		const file = ChapterSorter.resolveChapterFile(app, plugin, currentBookPath, chapterName);

		if (!file) {
			showWarningNotice(t('corkboard.lore-not-found') || `未找到章节「${ChapterSorter.extractWikilinkDisplay(chapterName)}」`);
			return;
		}

		await smartLocateAndHighlight(app, file, [quoteText, noteText, titleText], { splitIfNew: true });
	}
}
