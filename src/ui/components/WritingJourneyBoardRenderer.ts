import type { App } from 'obsidian';
import { TFile, setIcon, setTooltip } from 'obsidian';
import { getSnapshotRefKey, type WritingJourneyEvent } from '../../types/writingJourney';
import type { WritingJourneyService } from '../../services/WritingJourneyService';
import type { ChapterSnapshotManager } from '../../services/ChapterSnapshotManager';
import { buildChapterHistoryIndex, type ChapterHistoryLocation } from '../../services/NativeSnapshotService';
import { Logger } from '../../utils/Logger';
import { getCorkboardStatusText, getNovelStatusText } from '../../i18n/data-keys';
import { t } from '../../i18n';
import { openFileAndFocus, getLeafForFileNavigation } from '../../utils/leaf';
import {
	normalizeWorkbenchSearchText,
	resolveWorkbenchFilterTokens,
	matchesWorkbenchFilter
} from '../../services/WorkbenchFilterIndex';

export interface WritingJourneyBoardPlugin {
	writingJourneyService: WritingJourneyService;
	chapterSnapshotManager?: ChapterSnapshotManager;
	services?: {
		getOptional<T>(key: string): T | undefined;
	};
}

export interface WritingJourneyBoardOptions {
	app: App;
	plugin: WritingJourneyBoardPlugin;
	container: HTMLElement;
	currentBookPath: string;
	query: string | readonly string[];
	isDescending?: boolean;
}

interface EventDisplayInfo {
	typeText: string;
	typeClass: string;
	icon: string;
	titleText: string;
	detailText: string;
	chapterPath: string | null;
	isExplicitlyDeleted: boolean;
}

export class WritingJourneyBoardRenderer {
	public static async render(options: WritingJourneyBoardOptions): Promise<void> {
		const { app, plugin, container, currentBookPath, query, isDescending = true } = options;

		const boardContainer = container.createDiv('wn-writing-journey-board');

		if (!currentBookPath) {
			boardContainer.createDiv({
				cls: 'wn-corkboard-empty-msg',
				text: t('corkboard.please-open-file')
			});
			return;
		}

		const result = await plugin.writingJourneyService.getJourneyLog(currentBookPath);

		if (result.status === 'malformed') {
			const errorBox = boardContainer.createDiv('wn-writing-journey-malformed-box');
			const iconSpan = errorBox.createSpan('wn-writing-journey-malformed-icon');
			setIcon(iconSpan, 'alert-triangle');
			errorBox.createSpan({
				cls: 'wn-writing-journey-malformed-text',
				text: t('writing-journey.malformed-log')
			});
			return;
		}

		const rawEvents = result.log?.events || [];
		// 旧记录仍用于追踪章节当前路径，但纯粹清理标题尾部空格不作为创作历程展示。
		let displayEvents = rawEvents.filter(event => !this.isTrailingSpaceCleanup(event));
		if (displayEvents.length === 1 && displayEvents[0].type === 'tracking.started'
			&& rawEvents.some(event => this.isTrailingSpaceCleanup(event))) {
			displayEvents = [];
		}
		if (displayEvents.length === 0) {
			boardContainer.createDiv({
				cls: 'wn-corkboard-empty-msg',
				text: t('writing-journey.empty')
			});
			return;
		}
		// 排序：默认时间倒序（最新事件在最上方），可切换为时间正序（最早事件在最上方）
		const sortedEvents = this.sortEvents(displayEvents, isDescending);

		// 关键词与时间过滤
		const tokens = resolveWorkbenchFilterTokens(query);
		const filteredEvents = tokens.length > 0
			? sortedEvents.filter((ev) => this.matchesTokens(ev, tokens))
			: sortedEvents;

		if (filteredEvents.length === 0) {
			boardContainer.createDiv({
				cls: 'wn-corkboard-empty-msg',
				text: t('corkboard.filter-no-results')
			});
			return;
		}

		// 直接渲染通栏事件列表（移除日期分组与分组标题）
		const listEl = boardContainer.createDiv('wn-writing-journey-list');

		const pathIndex = buildChapterHistoryIndex(rawEvents);
		for (const event of filteredEvents) {
			this.renderEventRow(listEl, event, app, plugin, rawEvents, pathIndex);
		}
	}

	private static isTrailingSpaceCleanup(event: WritingJourneyEvent): boolean {
		if (event.type !== 'chapter.renamed') return false;
		if (!event.oldTitle.endsWith(' ') || event.oldTitle.trimEnd() !== event.newTitle) return false;
		const oldSlash = event.oldPath.lastIndexOf('/');
		const newSlash = event.newPath.lastIndexOf('/');
		const oldParent = oldSlash < 0 ? '' : event.oldPath.slice(0, oldSlash);
		const newParent = newSlash < 0 ? '' : event.newPath.slice(0, newSlash);
		return oldParent === newParent
			&& event.oldPath.slice(oldSlash + 1) === `${event.oldTitle}.md`
			&& event.newPath.slice(newSlash + 1) === `${event.newTitle}.md`;
	}

	public static getEventDisplayInfo(event: WritingJourneyEvent): EventDisplayInfo {
		switch (event.type) {
			case 'work.created':
				return {
					typeText: t('writing-journey.type-work-created'),
					typeClass: 'mod-work-created',
					icon: 'book-plus',
					titleText: event.workTitle,
					detailText: '',
					chapterPath: null,
					isExplicitlyDeleted: false
				};
			case 'work.imported':
				return {
					typeText: t('writing-journey.type-work-imported'),
					typeClass: 'mod-work-imported',
					icon: 'upload',
					titleText: event.workTitle,
					detailText: event.chapterCount ? `(${event.chapterCount} ${t('common.chapters')})` : '',
					chapterPath: null,
					isExplicitlyDeleted: false
				};
			case 'tracking.started':
				return {
					typeText: t('writing-journey.type-tracking-started'),
					typeClass: 'mod-tracking-started',
					icon: 'play',
					titleText: t('writing-journey.desc-tracking-started'),
					detailText: '',
					chapterPath: null,
					isExplicitlyDeleted: false
				};
			case 'chapter.created':
				return {
					typeText: t('writing-journey.type-chapter-created'),
					typeClass: 'mod-chapter-created',
					icon: 'file-plus',
					titleText: event.chapterTitle,
					detailText: '',
					chapterPath: event.path,
					isExplicitlyDeleted: false
				};
			case 'chapter.renamed':
				return {
					typeText: t('writing-journey.type-chapter-renamed'),
					typeClass: 'mod-chapter-renamed',
					icon: 'file-edit',
					titleText: `${event.oldTitle} › ${event.newTitle}`,
					detailText: '',
					chapterPath: event.newPath,
					isExplicitlyDeleted: false
				};
			case 'chapter.moved':
				return {
					typeText: t('writing-journey.type-chapter-moved'),
					typeClass: 'mod-chapter-moved',
					icon: 'move',
					titleText: event.chapterTitle,
					detailText: `${event.oldPath} › ${event.newPath}`,
					chapterPath: event.newPath,
					isExplicitlyDeleted: false
				};
			case 'chapter.deleted':
				return {
					typeText: t('writing-journey.type-chapter-deleted'),
					typeClass: 'mod-chapter-deleted',
					icon: 'file-x',
					titleText: event.chapterTitle,
					detailText: '',
					chapterPath: event.path,
					isExplicitlyDeleted: true
				};
			case 'chapter.status_changed': {
				const statusText = `${getCorkboardStatusText(event.fromStatus)} › ${getCorkboardStatusText(event.toStatus)}`;
				const countText = typeof event.wordCount === 'number' && Number.isFinite(event.wordCount) && event.wordCount >= 0
					? ` (${event.wordCount.toLocaleString()} ${t('common.word-char')})`
					: '';
				return {
					typeText: t('writing-journey.type-chapter-status'),
					typeClass: 'mod-chapter-status',
					icon: 'tag',
					titleText: event.chapterTitle,
					detailText: `${statusText}${countText}`,
					chapterPath: event.path,
					isExplicitlyDeleted: false
				};
			}
			case 'work.status_changed':
				return {
					typeText: t('writing-journey.type-work-status'),
					typeClass: 'mod-work-status',
					icon: 'bookmark',
					titleText: `${getNovelStatusText(event.fromStatus)} › ${getNovelStatusText(event.toStatus)}`,
					detailText: '',
					chapterPath: null,
					isExplicitlyDeleted: false
				};
		}
	}

	public static formatTimestamp(timestamp: string): string {
		if (typeof window !== 'undefined' && window.moment) {
			const m = window.moment(timestamp);
			if (m.isValid()) {
				return m.format('YYYY-MM-DD HH:mm');
			}
		}
		const d = new Date(timestamp);
		if (isNaN(d.getTime())) {
			return timestamp;
		}
		const year = d.getFullYear();
		const month = String(d.getMonth() + 1).padStart(2, '0');
		const day = String(d.getDate()).padStart(2, '0');
		const hours = String(d.getHours()).padStart(2, '0');
		const minutes = String(d.getMinutes()).padStart(2, '0');
		return `${year}-${month}-${day} ${hours}:${minutes}`;
	}

	public static getTimeSearchHaystack(timestamp: string): string {
		const parts: string[] = [];
		const formatted = this.formatTimestamp(timestamp);
		parts.push(formatted);
		parts.push(timestamp);

		if (typeof window !== 'undefined' && window.moment) {
			const m = window.moment(timestamp);
			if (m.isValid()) {
				parts.push(
					m.format('YYYY-MM-DD'),
					m.format('HH:mm'),
					m.format('YYYY/MM/DD'),
					m.format('YYYY.MM.DD'),
					m.format('L'),
					m.format('LL'),
					m.format('LLL'),
					m.format('LT')
				);
			}
		} else {
			const d = new Date(timestamp);
			if (!isNaN(d.getTime())) {
				const year = d.getFullYear();
				const month = String(d.getMonth() + 1).padStart(2, '0');
				const day = String(d.getDate()).padStart(2, '0');
				const hours = String(d.getHours()).padStart(2, '0');
				const minutes = String(d.getMinutes()).padStart(2, '0');
				parts.push(
					`${year}-${month}-${day}`,
					`${hours}:${minutes}`,
					`${year}/${month}/${day}`,
					`${year}.${month}.${day}`,
					d.toLocaleDateString(),
					d.toLocaleTimeString(),
					d.toLocaleString()
				);
			}
		}

		return parts.join(' ');
	}

	public static matchesTokens(event: WritingJourneyEvent, tokens: readonly string[]): boolean {
		if (tokens.length === 0) return true;
		const info = this.getEventDisplayInfo(event);
		const timeHaystack = this.getTimeSearchHaystack(event.timestamp);
		const haystack = normalizeWorkbenchSearchText(
			`${info.typeText} ${info.titleText} ${info.detailText} ${info.chapterPath || ''} ${timeHaystack}`
		);
		return matchesWorkbenchFilter(haystack, tokens);
	}

	public static matchesQuery(event: WritingJourneyEvent, query: string | readonly string[]): boolean {
		const tokens = resolveWorkbenchFilterTokens(query);
		return this.matchesTokens(event, tokens);
	}

	public static sortEvents(events: WritingJourneyEvent[], isDescending: boolean = true): WritingJourneyEvent[] {
		const effectiveTimes = events.map((event, index) => {
			const pairedEvent = event.type === 'tracking.started' ? events[index + 1] : undefined;
			return new Date(pairedEvent?.timestamp ?? event.timestamp).getTime();
		});

		return events
			.map((event, index) => ({ event, index }))
			.sort((a, b) => {
				const timeDiff = isDescending
					? effectiveTimes[b.index] - effectiveTimes[a.index]
					: effectiveTimes[a.index] - effectiveTimes[b.index];
				if (timeDiff !== 0) return timeDiff;
				if (a.event.type === 'tracking.started' && a.index + 1 === b.index) {
					return isDescending ? 1 : -1;
				}
				if (b.event.type === 'tracking.started' && b.index + 1 === a.index) {
					return isDescending ? -1 : 1;
				}
				return a.index - b.index;
			})
			.map(({ event }) => event);
	}

	/**
	 * 从事件标识和原始事件序列向前追踪文件生命周期（跟踪重命名与移动；删除或路径复用终止生命周期）
	 */
	public static resolveForwardChapterFile(
		targetEvent: WritingJourneyEvent,
		rawEvents: readonly WritingJourneyEvent[],
		app: App,
		pathIndex = buildChapterHistoryIndex(rawEvents)
	): { file: TFile | null; resolvedPath: string; isDeleted: boolean } {
		const identity = pathIndex.get(targetEvent.id);
		if (!identity) return { file: null, resolvedPath: '', isDeleted: true };
		const candidate = identity.deleted ? null : app.vault.getAbstractFileByPath(identity.path);
		const file = candidate instanceof TFile ? candidate : null;
		return { file, resolvedPath: identity.path, isDeleted: !file };
	}


	private static renderEventRow(
		container: HTMLElement,
		event: WritingJourneyEvent,
		app: App,
		plugin?: WritingJourneyBoardPlugin,
		rawEvents?: readonly WritingJourneyEvent[],
		pathIndex?: ReadonlyMap<string, ChapterHistoryLocation>
	): void {
		const info = this.getEventDisplayInfo(event);
		const resolved = this.resolveForwardChapterFile(event, rawEvents ?? [], app, pathIndex);
		const row = container.createDiv('wn-writing-journey-item');

		// 1. 本地完整时间显示 (YYYY-MM-DD HH:mm)
		const timeEl = row.createDiv('wn-writing-journey-time');
		timeEl.setText(this.formatTimestamp(event.timestamp));

		// 2. 类型徽标 (含图标与本地化文本)
		const typeEl = row.createDiv(`wn-writing-journey-type ${info.typeClass}`);
		const typeIcon = typeEl.createSpan('wn-writing-journey-type-icon');
		setIcon(typeIcon, info.icon);
		typeEl.createSpan({ text: info.typeText });

		// 3. 内容详情
		const contentEl = row.createDiv('wn-writing-journey-content');
		const titleSpan = contentEl.createSpan('wn-writing-journey-title');
		titleSpan.setText(info.titleText);

		if (info.detailText) {
			const detailSpan = contentEl.createSpan('wn-writing-journey-detail');
			detailSpan.setText(info.detailText);
		}

		if (event.type === 'chapter.status_changed') {
			row.addClass('wn-writing-journey-item-status');
			const actionsEl = contentEl.createDiv('wn-writing-journey-item-actions');
			const snapshotBtn = actionsEl.createEl('button', {
				cls: 'wn-writing-journey-btn-snapshot mod-cta',
				text: t('snapshot.open-snapshot')
			});
			snapshotBtn.onclick = (e: MouseEvent) => {
				e.stopPropagation();
				const chapterFile = resolved.file && app.vault.getAbstractFileByPath(resolved.file.path) === resolved.file ? resolved.file : null;

				const snapshotMgr = plugin?.chapterSnapshotManager
					?? (plugin?.services?.getOptional ? plugin.services.getOptional<ChapterSnapshotManager>('ChapterSnapshotManager') : undefined);

				if (snapshotMgr && typeof snapshotMgr.openComparison === 'function') {
					void snapshotMgr.openComparison({
						file: chapterFile,
						chapterPath: event.snapshot?.path ?? event.path,
						chapterTitle: event.chapterTitle,
						snapshotRef: event.snapshot,
						snapshotKey: getSnapshotRefKey(event.snapshot),
						journeyEvent: event,
						ownerDocument: container.ownerDocument,
						allJourneyEvents: rawEvents ?? []
					}).catch(err => Logger.error('[WritingJourneyBoardRenderer] Failed to open snapshot:', err));
				}
			};
		}

		// 4. 章节存在性与打开交互
		if (info.chapterPath) {
			if (info.isExplicitlyDeleted) {
				row.addClass('is-deleted');
				contentEl.createSpan({
					cls: 'wn-writing-journey-deleted-tag',
					text: t('writing-journey.deleted')
				});
			} else {
				const { file, isDeleted } = resolved;

				if (!isDeleted && file instanceof TFile) {
					row.addClass('wn-clickable');
					setTooltip(row, t('writing-journey.click-to-open'));
					row.onclick = () => {
						if (app.vault.getAbstractFileByPath(file.path) !== file) return;
						const targetLeaf = getLeafForFileNavigation(app, file);
						void openFileAndFocus(app, targetLeaf, file);
					};
				} else {
					row.addClass('is-deleted');
					contentEl.createSpan({
						cls: 'wn-writing-journey-deleted-tag',
						text: t('writing-journey.deleted')
					});
				}
			}
		}
	}
}
