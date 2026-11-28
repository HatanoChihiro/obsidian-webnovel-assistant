import { showPluginNotice } from '../services/PluginNoticeService';
import type { TFile, WorkspaceLeaf } from 'obsidian';
import { setIcon } from 'obsidian';
import type { ForeshadowingSettings, ParsedForeshadowingEntry } from '../types/foreshadowing';
import { ForeshadowingStatus } from '../types/foreshadowing';
import { ForeshadowingRecoveryModal, type ForeshadowingRecoveryModalPlugin } from './ForeshadowingModal';
import { CreativeView } from './CreativeView';
import type { ForeshadowingManager } from '../services/ForeshadowingManager';
import { getForeshadowingStatusText, getDefaultFileName } from '../i18n/data-keys';
import { t } from '../i18n';
import { openFileAndFocus, smartLocateAndHighlight, getLeafForFileNavigation } from '../utils/leaf';
import type { ChapterSorterSettings } from '../services/ChapterSorter';
import { ChapterSorter } from '../services/ChapterSorter';
import type { CurrentBookContextPlugin } from '../utils/path';
import { MultiSelectFilterRow } from './components/MultiSelectFilterRow';

import type { AccurateCountSettings } from '../types/settings';
import type { HomepageManager } from '../services/HomepageManager';

export const FORESHADOWING_VIEW_TYPE = 'foreshadowing-view';

export type ForeshadowingViewManager = Pick<
	ForeshadowingManager,
	| 'getForeshadowingFileByFolder'
	| 'parseEntries'
	| 'markAsPartiallyRecovered'
	| 'markAsRecovered'
	| 'markAsDeprecated'
	| 'markAsPending'
	| 'toggleImportance'
>;

export type ForeshadowingViewSettings = ChapterSorterSettings &
	Pick<AccurateCountSettings, 'workspaceFolders' | 'loreFolderName' | 'timeline' | 'novelInfo'> & {
		foreshadowing: ForeshadowingSettings;
	};

export type ForeshadowingViewHomepageManager = Pick<HomepageManager, 'getNovelFolders'> & {
	getHomepageFilePath(): string;
};

export interface ForeshadowingViewPlugin
	extends Omit<CurrentBookContextPlugin, 'settings' | 'homepageManager'>,
		Omit<ForeshadowingRecoveryModalPlugin, 'settings' | 'homepageManager'> {
	settings: ForeshadowingViewSettings;
	homepageManager?: ForeshadowingViewHomepageManager;
	foreshadowingManager: ForeshadowingViewManager;
}

/**
 * 伏笔面板视图
 * 在侧边栏显示当前文件夹的伏笔列表，支持按状态筛选和直接回收操作
 */
export class ForeshadowingView extends CreativeView<ForeshadowingViewPlugin> {
	private filterStatus: 'all' | ForeshadowingStatus = 'all';
	private selectedTags: Set<string> = new Set();
	private pendingRefreshTimer: { win: Window; id: number } | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: ForeshadowingViewPlugin) {
		super(leaf, plugin);
	}

	getViewType() { return FORESHADOWING_VIEW_TYPE; }
	getDisplayText() { return t('view.foreshadowing'); }
	getIcon() { return 'bookmark'; }

	protected getWatchFileName(): string {
		return this.plugin.settings.foreshadowing?.fileName || getDefaultFileName('foreshadowingFileName');
	}

	protected async onFolderChange() {
		this.selectedTags.clear();
		this.app.workspace.trigger('foreshadowing-filter-changed', []);
		await super.onFolderChange();
	}

	private schedulePendingRefresh(delay = 100): void {
		this.cancelPendingRefresh();
		if (this.isViewClosed) return;
		const win = this.containerEl.ownerDocument?.defaultView;
		if (!win) return;
		const generation = this.refreshGeneration;
		const folder = this.currentFolder;
		const task = { win, id: 0 };
		this.pendingRefreshTimer = task;
		task.id = win.setTimeout(() => {
			if (this.pendingRefreshTimer !== task) return;
			this.pendingRefreshTimer = null;
			if (this.isRefreshCurrent(generation, folder)) void this.refresh();
		}, delay);
	}

	private cancelPendingRefresh(): void {
		if (this.pendingRefreshTimer) {
			this.pendingRefreshTimer.win.clearTimeout(this.pendingRefreshTimer.id);
			this.pendingRefreshTimer = null;
		}
	}

	async onClose() {
		this.cancelPendingRefresh();
		await super.onClose();
	}

	private getTagFilterOptions(entries: ParsedForeshadowingEntry[]): string[] {
		const fromSettings = this.plugin.settings.foreshadowing?.defaultTags || [];
		const fromEntries = entries.flatMap(e => e.tags);
		return [...new Set([...fromSettings, ...fromEntries])];
	}

	async refresh() {
		if (this.isViewClosed) return;
		const targetFolder = this.currentFolder;
		const reqGen = ++this.refreshGeneration;
		this.cancelPendingRefresh();

		// 读取伏笔文件
		const entries = await this.loadEntries(targetFolder);
		if (!this.isRefreshCurrent(reqGen, targetFolder)) {
			return;
		}

		const container = this.containerEl.children[1] as HTMLElement;
		if (!container) return;
		container.empty();
		container.addClass('wn-foreshadowing-view-container');

		// 标题栏
		const header = container.createDiv({ cls: 'wn-foreshadowing-view-header' });
		const titleRow = header.createDiv({ cls: 'wn-foreshadowing-view-title-row' });
		titleRow.createSpan({ text: t('view.foreshadowing'), cls: 'wn-foreshadowing-view-title' });

		// 当前文件夹标签
		const folderLabel = header.createDiv({ cls: 'wn-foreshadowing-view-folder' });
		folderLabel.setText(targetFolder || t('common.root-directory'));

		// 筛选按钮
		const filterRow = header.createDiv({ cls: 'wn-foreshadowing-view-filter-row' });
		const filters: { label: string; value: 'all' | ForeshadowingStatus }[] = [
			{ label: t('common.all'), value: 'all' },
			{ label: getForeshadowingStatusText('pending'), value: ForeshadowingStatus.Pending },
			{ label: getForeshadowingStatusText('partially_recovered'), value: ForeshadowingStatus.PartiallyRecovered },
			{ label: getForeshadowingStatusText('recovered'), value: ForeshadowingStatus.Recovered },
			{ label: getForeshadowingStatusText('deprecated'), value: ForeshadowingStatus.Deprecated },
		];
		filters.forEach(f => {
			const isSelected = this.filterStatus === f.value;
			const btn = filterRow.createEl('button', {
				type: 'button',
				text: f.label,
				cls: 'wn-foreshadowing-filter-btn',
				attr: { 'aria-pressed': String(isSelected) }
			});
			if (isSelected) btn.addClass('is-active');
			btn.onclick = () => {
				this.filterStatus = f.value;
				void this.refresh();
			};
		});

		if (entries === null) {
			const empty = container.createDiv({ cls: 'wn-foreshadowing-view-empty' });
			empty.createEl('p', { text: t('common.no-files-hint', { type: t('common.default-foreshadowing-filename') }) });
			const fileName = this.plugin.settings.foreshadowing?.fileName || getDefaultFileName('foreshadowingFileName');
			empty.createEl('p', { text: `（${fileName}.md）`, cls: 'wn-foreshadowing-view-hint' });
			return;
		}

		// 标签筛选行（多选）
		const tagOptions = this.getTagFilterOptions(entries);
		if (tagOptions.length > 0) {
			new MultiSelectFilterRow({
				container: header,
				cls: 'wn-foreshadowing-view-filter-row wn-foreshadowing-view-tag-filter-row',
				buttonCls: 'wn-foreshadowing-filter-btn',
				allLabel: t('common.all-tags'),
				options: tagOptions.map(tag => ({ value: tag, label: `#${tag}` })),
				selected: this.selectedTags,
				onChange: (selected) => {
					this.selectedTags = selected;
					this.app.workspace.trigger('foreshadowing-filter-changed', Array.from(selected));
					void this.refresh();
				}
			});
		}

		// 筛选
		let filtered = entries;
		if (this.filterStatus !== 'all') filtered = filtered.filter(e => e.status === this.filterStatus);
		if (this.selectedTags.size > 0) filtered = filtered.filter(e => e.tags.some(tag => this.selectedTags.has(tag)));

		if (filtered.length === 0) {
			container.createDiv({ cls: 'wn-foreshadowing-view-empty', text: t('common.no-matching-foreshadowing') });
			return;
		}

		// 按状态分组
		const groups: { status: ForeshadowingStatus; label: string; items: ParsedForeshadowingEntry[] }[] = [
			{ status: ForeshadowingStatus.Pending, label: getForeshadowingStatusText('pending'), items: [] },
			{ status: ForeshadowingStatus.PartiallyRecovered, label: getForeshadowingStatusText('partially_recovered'), items: [] },
			{ status: ForeshadowingStatus.Recovered, label: getForeshadowingStatusText('recovered'), items: [] },
			{ status: ForeshadowingStatus.Deprecated, label: getForeshadowingStatusText('deprecated'), items: [] },
		];
		filtered.forEach(e => {
			const g = groups.find(g => g.status === e.status);
			if (g) g.items.push(e);
		});

		// 已回收与阶段回收列表中，按最新回收时间戳倒序排列（最新回收在最上方）
		const getLatestRecoveryTime = (entry: ParsedForeshadowingEntry): string => {
			if (entry.recoveryLogs && entry.recoveryLogs.length > 0) {
				for (let i = entry.recoveryLogs.length - 1; i >= 0; i--) {
					const t = entry.recoveryLogs[i].time;
					if (t) return t;
				}
			}
			if (entry.recoveredAts && entry.recoveredAts.length > 0) {
				for (let i = entry.recoveredAts.length - 1; i >= 0; i--) {
					if (entry.recoveredAts[i]) return entry.recoveredAts[i];
				}
			}
			return entry.recoveredAt || entry.createdAt || '';
		};

		groups.forEach(g => {
			g.items.sort((a, b) => getLatestRecoveryTime(b).localeCompare(getLatestRecoveryTime(a)));
		});

		const list = container.createDiv({ cls: 'wn-foreshadowing-view-list' });

		groups.forEach(group => {
			if (group.items.length === 0) return;

			// 分组标题
			const groupHeader = list.createDiv({ cls: 'wn-foreshadowing-group-header' });
			groupHeader.createSpan({ text: `${group.label}`, cls: 'wn-foreshadowing-group-label' });
			groupHeader.createSpan({ text: `${group.items.length}`, cls: 'wn-foreshadowing-group-count' });

			// 条目列表
			group.items.forEach(entry => this.renderEntry(list, entry, targetFolder));
		});
	}

	private renderEntry(container: HTMLElement, entry: ParsedForeshadowingEntry, folder: string) {
		const generation = this.refreshGeneration;
		const statusCls = entry.status === ForeshadowingStatus.Pending
			? 'pending'
			: entry.status === ForeshadowingStatus.PartiallyRecovered
			? 'partially-recovered'
			: entry.status === ForeshadowingStatus.Recovered
			? 'recovered'
			: 'deprecated';
		const card = container.createDiv({ cls: `wn-foreshadowing-entry-card wn-status-${statusCls}` });

		// 说明（主标题 - 点击跳转到伏笔文件对应条目）
		const descRow = card.createDiv({ cls: 'wn-foreshadowing-entry-desc' });
		const descText = descRow.createSpan({ text: entry.description, cls: 'wn-foreshadowing-entry-desc-text' });
		descText.title = t('common.jump-to-entry');
		descText.onclick = async (e) => {
			e.stopPropagation();
			const foreshadowingFile = this.getForeshadowingFile(folder);
			if (!foreshadowingFile) {
				showPluginNotice(t('common.file-not-found', { name: this.getWatchFileName() }));
				return;
			}
			const fileCache = this.app.metadataCache.getFileCache(foreshadowingFile);
			if (this.isViewClosed) return;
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
				this.app,
				foreshadowingFile,
				[`## ${entry.description}`, `# ${entry.description}`, entry.description, `**说明**：${entry.description}`],
				{ sourceLeaf: this.leaf, splitIfNew: true, fallbackLine }
			);
		};

		// 动态多节点步进器组件（置于标题与标注内容之间）
		this.renderStageStepper(card, entry, folder);

		// 引用内容（可能多条）
		const quotesEl = card.createDiv({ cls: 'wn-foreshadowing-entry-quotes' });
		entry.contents.forEach(c => {
			const quoteEl = quotesEl.createDiv({ cls: 'wn-foreshadowing-entry-quote' });
			const target = c.source || entry.sourceFile;
			
			if (c.source || c.time) {
				const metaEl = quoteEl.createDiv({ cls: 'wn-foreshadowing-entry-quote-meta' });
				metaEl.createSpan({ cls: 'wn-card-source-tag', text: t('common.tag-source') });

				if (c.source) {
					const chapterLink = metaEl.createSpan({
						cls: 'wn-card-chapter-link wn-clickable-link',
						text: ` [[${ChapterSorter.extractWikilinkDisplay(c.source)}]]`
					});
					chapterLink.title = t('common.jump-to-reference');
					chapterLink.onclick = async (e) => {
						e.stopPropagation();
						const foreshadowingFile = this.getForeshadowingFile(folder);
						const sourcePath = foreshadowingFile?.path || (folder ? folder + '/foreshadowing.md' : '');
						const file = ChapterSorter.resolveChapterFile(this.app, this.plugin, folder, target, { sourcePath });
						if (this.isViewClosed) return;
						if (file) {
							await this.openFileWithSmartLocate(file, c.text);
						} else {
							showPluginNotice(t('common.file-not-found', { name: ChapterSorter.extractWikilinkDisplay(target) }));
						}
					};
				}

				if (c.time) {
					metaEl.createSpan({ cls: 'wn-card-source-time', text: ` - ${c.time}` });
				}
			}

			if (c.text) {
				const textEl = quoteEl.createDiv({ cls: 'wn-foreshadowing-entry-quote-text', text: c.text });
				textEl.title = t('common.jump-to-original');
				textEl.onclick = async () => {
					const foreshadowingFile = this.getForeshadowingFile(folder);
					const sourcePath = foreshadowingFile?.path || (folder ? folder + '/foreshadowing.md' : '');
					const file = ChapterSorter.resolveChapterFile(this.app, this.plugin, folder, target, { sourcePath });
					if (this.isViewClosed) return;
					if (file) {
						await this.openFileWithSmartLocate(file, c.text);
					} else {
						showPluginNotice(t('common.file-not-found', { name: ChapterSorter.extractWikilinkDisplay(target) }));
					}
				};
			}
		});

		// 回收轨迹与关联原文引用（样式与排版层级与上方“标注引用部分”保持完全一致）
		if (entry.recoveryLogs && entry.recoveryLogs.length > 0) {
			const recoveryLogsEl = card.createDiv({ cls: 'wn-foreshadowing-entry-quotes mod-recovery-logs' });
			entry.recoveryLogs.forEach(log => {
				const logItemEl = recoveryLogsEl.createDiv({ cls: `wn-foreshadowing-entry-quote mod-recovery mod-${log.stageType}` });

				// 元数据行 (样式与 foreshadowing-entry-quote-meta 一致)
				const metaEl = logItemEl.createDiv({ cls: 'wn-foreshadowing-entry-quote-meta' });

				const tag = log.stageType === 'stage' ? t('common.tag-stage-log') : t('common.tag-final-log');
				metaEl.createSpan({ cls: `wn-log-tag-label mod-${log.stageType}`, text: tag });

				const linkSpan = metaEl.createSpan({
					cls: 'wn-card-chapter-link wn-clickable-link',
					text: ` [[${ChapterSorter.extractWikilinkDisplay(log.file)}]]`
				});

				if (log.time) metaEl.createSpan({ cls: 'wn-log-time', text: ` · ${log.time}` });
				if (log.note) metaEl.createSpan({ cls: 'wn-log-note', text: `：${log.note}` });

				linkSpan.onclick = async () => {
					await this.openRecoveryLocation(log.file, [log.quote, log.note, entry.description], folder);
				};

				// 正文引用行 (样式与 foreshadowing-entry-quote-text 一致)
				if (log.quote) {
					const textEl = logItemEl.createDiv({
						cls: `wn-foreshadowing-entry-quote-text mod-recovery-quote mod-${log.stageType}`,
						text: log.quote
					});
					textEl.title = t('common.jump-to-original');
					textEl.onclick = async () => {
						await this.openRecoveryLocation(log.file, [log.quote, log.note, entry.description], folder);
					};
				}
			});
		}

		// 底部信息行
		const footer = card.createDiv({ cls: 'wn-foreshadowing-entry-footer' });

		// 标签
		if (entry.tags.length > 0) {
			const tagsEl = footer.createDiv({ cls: 'wn-foreshadowing-entry-tags' });
			entry.tags.forEach(tag => {
				tagsEl.createSpan({ text: `#${tag}`, cls: 'wn-foreshadowing-entry-tag' });
			});
		}

		// 操作按钮
		const actions = footer.createDiv({ cls: 'wn-foreshadowing-entry-actions' });

		// 回收按钮 (未回收 或 阶段回收中)
		if (entry.status === ForeshadowingStatus.Pending || entry.status === ForeshadowingStatus.PartiallyRecovered) {
			const recoverBtn = actions.createEl('button', { type: 'button', text: t('foreshadowing.action-recovery'), cls: 'wn-foreshadowing-action-btn wn-foreshadowing-recover-btn' });
			recoverBtn.onclick = () => {
				const actionFolder = folder;
				const foreshadowingFile = this.getForeshadowingFile(actionFolder);
				if (!foreshadowingFile) return;
				new ForeshadowingRecoveryModal(
					this.app,
					this.plugin,
					entry.description,
					actionFolder,
					(recoveryFileNames, isStage, note, quote) => {
						if (!this.plugin.foreshadowingManager) return;
						void (async () => {
							try {
								let success = false;
								if (isStage) {
									success = await this.plugin.foreshadowingManager.markAsPartiallyRecovered(
										foreshadowingFile, entry.description, recoveryFileNames[0] || '', note, quote
									);
								} else {
									success = await this.plugin.foreshadowingManager.markAsRecovered(
										foreshadowingFile, entry.description, recoveryFileNames, note, quote
									);
								}
								if (success) {
									showPluginNotice(isStage
										? t('common.status-updated', { status: getForeshadowingStatusText(ForeshadowingStatus.PartiallyRecovered) })
										: t('notice.foreshadowing-recovered', { links: recoveryFileNames.map(f => `[[${f}]]`).join('、') }));
									if (!this.isRefreshCurrent(generation, actionFolder)) return;
									this.schedulePendingRefresh();
								}
							} catch (err) {
								console.error('[ForeshadowingView] recovery failed:', err);
							}
						})();
					}
				).open();
			};

			const deprecateBtn = actions.createEl('button', { type: 'button', text: t('common.deprecate'), cls: 'wn-foreshadowing-action-btn wn-foreshadowing-deprecate-btn' });
			deprecateBtn.onclick = () => {
				const actionFolder = folder;
				const foreshadowingFile = this.getForeshadowingFile(actionFolder);
				if (!foreshadowingFile) return;
				if (!this.plugin.foreshadowingManager) return;
				void (async () => {
					try {
						const success = await this.plugin.foreshadowingManager.markAsDeprecated(
							foreshadowingFile, entry.description
						);
						if (success) {
							showPluginNotice(t('common.deprecated-marked'));
							if (!this.isRefreshCurrent(generation, actionFolder)) return;
							this.schedulePendingRefresh();
						}
					} catch (err) {
						console.error('[ForeshadowingView] markAsDeprecated failed:', err);
					}
				})();
			};
		}

		// 恢复按钮（已废弃状态显示）
		if (entry.status === ForeshadowingStatus.Deprecated) {
			const restoreBtn = actions.createEl('button', { type: 'button', text: t('common.restore'), cls: 'wn-foreshadowing-action-btn' });
			restoreBtn.onclick = async () => {
				const actionFolder = folder;
				const foreshadowingFile = this.getForeshadowingFile(actionFolder);
				if (!foreshadowingFile) return;
				if (!this.plugin.foreshadowingManager) return;
				const success = await this.plugin.foreshadowingManager.markAsPending(
					foreshadowingFile, entry.description
				);
				if (success) {
					showPluginNotice(t('common.restored-to-pending'));
					if (!this.isRefreshCurrent(generation, actionFolder)) return;
					this.schedulePendingRefresh();
				}
			};
		}
	}

	/**
	 * 渲染精简多节点推进器 (仅图标，悬浮 Tooltip 呈现完整详情)
	 */
	private renderStageStepper(container: HTMLElement, entry: ParsedForeshadowingEntry, folder: string) {
		const stepperEl = container.createDiv({ cls: 'wn-foreshadowing-stepper' });
		
		// 节点 1: 埋下伏笔 (源章节)
		const logs = entry.recoveryLogs || [];
		const hasLogs = logs.length > 0;
		const hasLegacyRecovered = entry.recoveryFiles && entry.recoveryFiles.length > 0;
		const isRecovered = entry.status === ForeshadowingStatus.Recovered;

		// 节点 1: 伏笔初始埋下节点 (首次标注)
		const sourceNode = stepperEl.createDiv({
			cls: `wn-foreshadowing-step-item is-source${!isRecovered && !hasLogs && !hasLegacyRecovered ? ' is-current' : ''}`
		});
		const sourceDot = sourceNode.createDiv({ cls: 'wn-foreshadowing-step-dot' });
		setIcon(sourceDot, 'bookmark');

		const firstContent = entry.contents[0];
		const firstSource = firstContent?.source || entry.sourceFile;
		const firstSourceName = ChapterSorter.extractWikilinkDisplay(firstSource);
		const firstTime = firstContent?.time || entry.createdAt || '';

		sourceNode.title = `${t('modal.first-marked-at', { name: firstSourceName })}${firstTime ? ' · ' + firstTime : ''}`;
		
		sourceNode.onclick = async () => {
			const foreshadowingFile = this.getForeshadowingFile(folder);
			const sourcePath = foreshadowingFile?.path || (folder ? folder + '/foreshadowing.md' : '');
			const file = ChapterSorter.resolveChapterFile(this.app, this.plugin, folder, firstSource, { sourcePath });
			if (this.isViewClosed) return;
			if (file) await openFileAndFocus(this.app, getLeafForFileNavigation(this.app, file, { sourceLeaf: this.leaf }), file);
		};

		// 阶段/终结节点
		if (hasLogs) {
			logs.forEach((log, index) => {
				stepperEl.createDiv({ cls: `wn-foreshadowing-step-line ${log.stageType === 'final' ? 'is-final' : 'is-stage'}` });

				const isCurrent = !isRecovered && index === logs.length - 1 && log.stageType !== 'final';
				const node = stepperEl.createDiv({ cls: `wn-foreshadowing-step-item ${log.stageType === 'final' ? 'is-final' : 'is-stage'}${isCurrent ? ' is-current' : ''}` });
				const dot = node.createDiv({ cls: 'wn-foreshadowing-step-dot' });
				setIcon(dot, 'circle');

				const fileName = ChapterSorter.extractWikilinkDisplay(log.file);
				const tooltip = `${fileName}${log.time ? ' · ' + log.time : ''}${log.note ? '\n' + log.note : ''}`;
				node.title = tooltip;
				node.onclick = async () => {
					const foreshadowingFile = this.getForeshadowingFile(folder);
					const sourcePath = foreshadowingFile?.path || (folder ? folder + '/foreshadowing.md' : '');
					const file = ChapterSorter.resolveChapterFile(this.app, this.plugin, folder, log.file, { sourcePath });
					if (this.isViewClosed) return;
					if (file) await openFileAndFocus(this.app, getLeafForFileNavigation(this.app, file, { sourceLeaf: this.leaf }), file);
				};
			});
		} else if (entry.recoveryFiles && entry.recoveryFiles.length > 0) {
			entry.recoveryFiles.forEach((file, index) => {
				stepperEl.createDiv({ cls: 'wn-foreshadowing-step-line is-final' });
				const node = stepperEl.createDiv({ cls: 'wn-foreshadowing-step-item is-final' });
				const dot = node.createDiv({ cls: 'wn-foreshadowing-step-dot' });
				setIcon(dot, 'circle');
				const fileName = ChapterSorter.extractWikilinkDisplay(file);
				const time = entry.recoveredAts && entry.recoveredAts[index] ? entry.recoveredAts[index] : '';
				node.title = `${fileName}${time ? ' · ' + time : ''}`;
				node.onclick = async () => {
					const foreshadowingFile = this.getForeshadowingFile(folder);
					const sourcePath = foreshadowingFile?.path || (folder ? folder + '/foreshadowing.md' : '');
					const targetFile = ChapterSorter.resolveChapterFile(this.app, this.plugin, folder, file, { sourcePath });
					if (this.isViewClosed) return;
					if (targetFile) await openFileAndFocus(this.app, getLeafForFileNavigation(this.app, targetFile, { sourceLeaf: this.leaf }), targetFile);
				};
			});
		}

		// 末尾待完成节点（若未彻底回收）
		if (entry.status !== ForeshadowingStatus.Recovered) {
			stepperEl.createDiv({ cls: 'wn-foreshadowing-step-line is-pending-tail' });
			const tailNode = stepperEl.createDiv({ cls: 'wn-foreshadowing-step-item is-pending-tail' });
			const tailDot = tailNode.createDiv({ cls: 'wn-foreshadowing-step-dot' });
			setIcon(tailDot, 'circle');
			tailNode.title = t('common.mark-final-recovered');
		}
	}

	private getForeshadowingFile(folder?: string): TFile | null {
		if (!this.plugin.foreshadowingManager) return null;
		return this.plugin.foreshadowingManager.getForeshadowingFileByFolder(folder ?? this.currentFolder);
	}

	private async loadEntries(folder?: string): Promise<ParsedForeshadowingEntry[] | null> {
		const file = this.getForeshadowingFile(folder);
		if (!file || !this.plugin.foreshadowingManager) return null;

		const content = await this.app.vault.read(file);
		// 使用 Manager 的统一解析逻辑
		return this.plugin.foreshadowingManager.parseEntries(content);
	}

	/**
	 * 使用智能文本匹配进行精准跳转
	 */
	private async openFileWithSmartLocate(file: TFile, searchText: string) {
		await smartLocateAndHighlight(this.app, file, [searchText], { sourceLeaf: this.leaf });
	}

	private async openRecoveryLocation(chapterName: string, searchTexts: (string | undefined)[], folder?: string) {
		const targetFolder = folder ?? this.currentFolder;
		const foreshadowingFile = this.getForeshadowingFile(targetFolder);
		const sourcePath = foreshadowingFile?.path || (targetFolder ? targetFolder + '/foreshadowing.md' : '');
		const file = ChapterSorter.resolveChapterFile(this.app, this.plugin, targetFolder, chapterName, { sourcePath });
		if (this.isViewClosed) return;
		if (!file) {
			showPluginNotice(t('common.file-not-found', { name: ChapterSorter.extractWikilinkDisplay(chapterName) }));
			return;
		}

		await smartLocateAndHighlight(this.app, file, searchTexts, { sourceLeaf: this.leaf });
	}
}
