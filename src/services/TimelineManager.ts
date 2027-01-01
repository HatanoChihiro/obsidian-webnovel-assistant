import { showPluginNotice, showWarningNotice } from './PluginNoticeService';
import type { App } from 'obsidian';
import { TFile, normalizePath } from 'obsidian';
import { t } from '../i18n';

import type { WebNovelAssistantPlugin } from '../types/plugin';

import { getDefaultFileName, getDefaultFileNameCandidates } from '../i18n/data-keys';

import { SerializedWriter } from '../utils/SerializedWriter';
import {
	findBookRootByPath,
	getBasenameFromMarkdownPath,
	isRawLinkMatchingChapterPath,
	rewriteChapterLinkForRename
} from '../utils/chapterLinkSync';
import { ChapterSorter } from './ChapterSorter';
import {
	NODE_ID_COMMENT_REGEX,
	TIME_PENDING_COMMENT_REGEX,
	aggregateTimelineChapterLists,
	createTimelineEntityId,
	deepCloneEntry,
	deepCloneItem,
	deepClonePendingEvent,
	deepFreezeEntry,
	entryIdentityIgnoringImportance as computeEntryIdentityIgnoringImportance,
	getTimelineEntryLores,
	getTimelineEntryTypes,
	getTimelineItemLores,
	getTimelineItemType,
	isTimelineItemNonEmpty,
	parseTimelineChapterList,
	resolvePendingTimelineIndex,
	resolveTimelineNodeRefIndex,
	serializeTimelineChapterList,
	splitTimelineSections,
	timelineNodeKey,
	type ChapterTimelineNode,
	type PendingTimelineEvent,
	type TimelineDocument,
	type TimelineEntry,
	type TimelineInsertAnchor,
	type TimelineItem,
	type TimelineSourceLine,
	type TimelineSpan
} from './timeline/TimelineModel';
import {
	findTimelineEntryHeadingOffset,
	parseTimelineContent as parseTimelineContentCore,
	parseTimelinePendingEvents,
	parseTimelineSpans
} from './timeline/TimelineParser';
import {
	formatTimelineEntry,
	formatTimelinePendingSection,
	formatTimelineSpansSection,
	matchesTimelineEntry,
	patchTimelineItemImportance as patchTimelineItemImportanceCore,
	replaceTimelinePendingSection,
	replaceTimelineSpansSection,
	resolveTargetTimelineIndex,
	serializeTimelineDocument
} from './timeline/TimelineSerializer';
import {
	addSpanOp,
	deleteSpanOp,
	updateSpanOp,
	type TimelineSpanOpsContext
} from './timeline/TimelineSpanOperations';
import {
	buildChapterToTimelineNodesMap,
	getTimelineNodesForChapterFile
} from './timeline/TimelineChapterIndex';

export {
	createTimelineEntityId,
	getTimelineNodeDisplayTime,
	getTimelineNodeRef,
	resolveTimelineNodeRefIndex,
	getTimelineEntryLocateCandidates,
	getTimelineEntryItems,
	getTimelineItemType,
	getTimelineEntryTypes,
	getTimelineItemLores,
	getTimelineEntryLores,
	timelineNodeKey,
	filterTimelineEntries,
	filterTimelineSpans,
	parseTimelineChapterList,
	serializeTimelineChapterList,
	aggregateTimelineChapterLists,
	deepClonePendingEvent,
	deepCloneSpan,
	deepCloneEntry,
	type TimelineItem,
	type TimelineEntry,
	type PendingTimelineEvent,
	type TimelineSpan,
	type TimelineDocument,
	type TimelineInsertAnchor,
	type ChapterTimelineNode
} from './timeline/TimelineModel';

export interface BrokenTimelineChapterLinksReport {
	brokenLinks: string[];
	brokenLinkCount: number;
	affectedItemCount: number;
}

const CHAPTER_RENAME_SETTLE_MS = 120;
const CHAPTER_DELETE_SETTLE_MS = 150;

/**
 * 时间线管理服务
 * 负责时间线文件的读写、格式化、条目管理
 */
export class TimelineManager {

	private writer = new SerializedWriter();
	private destroyed = false;
	private contentReads = new Map<TFile, { path: string; mtime: number | undefined; size: number | undefined; promise: Promise<string> }>();
	private parsedEntries = new Map<string, { content: string; version: number; label: string; manager: WebNovelAssistantPlugin['characterManager']; entries: TimelineEntry[] }>();
	private pendingChapterRenames = new Map<string, { file: TFile; originalOldPath: string; currentPath: string; timer: number }>();
	private pendingChapterDeletes = new Map<string, { path: string; timer: number }>();

	async destroy(): Promise<void> {
		this.destroyed = true;
		for (const pending of this.pendingChapterRenames.values()) {
			window.clearTimeout(pending.timer);
		}
		this.pendingChapterRenames.clear();
		for (const pending of this.pendingChapterDeletes.values()) {
			window.clearTimeout(pending.timer);
		}
		this.pendingChapterDeletes.clear();
		this.contentReads.clear();
		this.parsedEntries.clear();
		await this.writer.flush();
		this.parsedEntries.clear();
	}



	constructor(

		private app: App,

		private plugin: WebNovelAssistantPlugin,

		public currentFolder: string = ''

	) {
		this.registerEvents();
	}

	private registerEvents(): void {
		if (typeof this.app?.vault?.on === 'function' && typeof this.plugin?.registerEvent === 'function') {
			this.plugin.registerEvent(
				this.app.vault.on('modify', (file) => {
					if (file instanceof TFile) this.contentReads.delete(file);
					if (this.destroyed) return;
					if (!(file instanceof TFile) || file.extension !== 'md') return;
					this.handleVaultModify(file);
				})
			);
			this.plugin.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
				if (file instanceof TFile) this.contentReads.delete(file);
				if (this.destroyed) return;
				if (!(file instanceof TFile) || file.extension !== 'md') return;
				if (this.app.workspace && this.app.workspace.layoutReady === false) return;
				this.scheduleChapterRenameSync(file, oldPath);
			}));
			this.plugin.registerEvent(this.app.vault.on('delete', (file) => {
				if (file instanceof TFile) this.contentReads.delete(file);
				if (this.destroyed) return;
				if (!(file instanceof TFile) || file.extension !== 'md') return;
				if (this.app.workspace && this.app.workspace.layoutReady === false) return;
				this.scheduleChapterDeleteSync(file.path);
			}));
			this.plugin.registerEvent(this.app.vault.on('create', (file) => {
				if (!(file instanceof TFile) || file.extension !== 'md') return;
				this.cancelPendingChapterDelete(file.path);
			}));
		}
	}

	private handleVaultModify(file: TFile): void {
		const folderPath = file.parent?.isRoot() ? '' : (file.parent?.path || '');
		const expectedFile = this.findTimelineFile(folderPath);
		if (!expectedFile || expectedFile.path !== file.path) return;

		// 检查 workspaceFolders 边界
		const workspaceFolders = this.plugin.settings.workspaceFolders || [];
		if (workspaceFolders.length > 0) {
			const inWorkspace = folderPath.length > 0 && workspaceFolders.some(ws => {
				const norm = ws.replace(/^\/+|\/+$/g, '');
				return folderPath === norm || folderPath.startsWith(norm + '/');
			});
			if (!inWorkspace) return;
		}

		// 防抖并触发幂等全量对账
		if (this.plugin.adaptiveDebounceManager) {
			this.plugin.adaptiveDebounceManager.debounceFixed(
				`timeline-reconcile-${file.path}`,
				() => {
					void (async () => {
						try {
							if (this.destroyed) return;
							const content = await this.readTimelineFile(file);
							if (this.destroyed) return;
							const entries = this.parseEntries(content, folderPath);
							await this.reconcileFrontmatter(folderPath, entries, file);
						} catch (err) {
							console.error(`[TimelineManager] 自动对账失败 ${file.path}:`, err);
						}
					})();
				},
				500
			);
		} else {
			void (async () => {
				try {
					const content = await this.readTimelineFile(file);
					if (this.destroyed) return;
					const entries = this.parseEntries(content, folderPath);
					await this.reconcileFrontmatter(folderPath, entries, file);
				} catch (err) {
					console.error(`[TimelineManager] 自动对账失败 ${file.path}:`, err);
				}
			})();
		}
	}

	normalizeFolderPath(folderPath?: string): string {
		const raw = folderPath !== undefined ? folderPath : this.currentFolder;
		if (!raw || raw === '/') return '';
		return normalizePath(raw).replace(/^\/+|\/+$/g, '');
	}

	getTimelineFilePath(folderPath?: string): string {
		const folder = this.normalizeFolderPath(folderPath);
		const fileName = (this.plugin.settings.timeline?.fileName || getDefaultFileName('timelineFileName')) + '.md';

		return normalizePath(folder ? `${folder}/${fileName}` : fileName);

	}




	findTimelineFile(folderPath?: string): TFile | null {
		const folder = this.normalizeFolderPath(folderPath);
		const candidates = new Set<string>();
		candidates.add(this.plugin.settings.timeline?.fileName || t('common.default-timeline-filename'));
		for (const name of getDefaultFileNameCandidates('timelineFileName')) candidates.add(name);
		for (const fileName of candidates) {
			const path = normalizePath(folder ? `${folder}/${fileName}.md` : `${fileName}.md`);
			const file = this.app.vault.getAbstractFileByPath(path);
			if (file instanceof TFile) return file;
		}
		return null;
	}

	getTimelineFile(folderPath?: string): TFile | null {
		return this.findTimelineFile(folderPath);
	}


	async createTimelineFile(folderPath?: string): Promise<TFile> {
		const folder = this.normalizeFolderPath(folderPath);
		// 检查是否已有时间线文件（多语言查找）
		const existing = this.findTimelineFile(folder);
		if (existing) {
			// 如果找到的文件名与当前设置不一致，自动重命名
			const expectedName = this.plugin.settings.timeline?.fileName || getDefaultFileName('timelineFileName');
			if (existing.name !== expectedName + '.md') {
				const newPath = normalizePath(folder ? folder + '/' + expectedName + '.md' : expectedName + '.md');
				try { await this.app.fileManager.renameFile(existing, newPath); } catch (e) { console.warn('[TimelineManager] 重命名时间线文件失败:', e); }
			}
			const foundPath = normalizePath(folder ? folder + '/' + expectedName + '.md' : expectedName + '.md');
			const found = this.app.vault.getAbstractFileByPath(foundPath);
				return found instanceof TFile ? found : existing;
		}

		const path = this.getTimelineFilePath(folder);
		return await this.app.vault.create(path, '');
	}



	async loadEntries(folderPath?: string): Promise<TimelineEntry[] | null> {
		const folder = this.normalizeFolderPath(folderPath);
		const content = await this.loadContent(folder);
		if (content === null) return null;
		if (!content || typeof content !== 'string') return [];
		return this.parseEntries(content, folder);
	}

	async loadDocument(folderPath?: string): Promise<TimelineDocument | null> {
		const folder = this.normalizeFolderPath(folderPath);
		const content = await this.loadContent(folder);
		if (content === null) return null;
		if (!content || typeof content !== 'string') return { entries: [], pendingEvents: [], spans: [] };
		return this.parseDocument(content, folder);
	}

	parseDocument(content: string, folderPath?: string): TimelineDocument {
		return {
			entries: this.parseEntries(content, folderPath),
			pendingEvents: this.parsePendingEvents(content, folderPath),
			spans: this.parseSpans(content)
		};
	}

	parsePendingEvents(content: string, folderPath?: string): PendingTimelineEvent[] {
		const bookFolder = folderPath !== undefined ? this.normalizeFolderPath(folderPath) : '';
		const canonicalizer = folderPath !== undefined
			? (rawLores: string[]) => this.canonicalizeLoreList(rawLores, bookFolder)
			: undefined;
		return parseTimelinePendingEvents(content, canonicalizer);
	}

	parseSpans(content: string): TimelineSpan[] {
		return parseTimelineSpans(content);
	}

	async loadContent(folderPath?: string): Promise<string | null> {
		if (this.destroyed) return null;
		const folder = this.normalizeFolderPath(folderPath);
		const file = this.getTimelineFile(folder);
		if (!file) return null;
		return this.readTimelineFile(file);
	}

	private readTimelineFile(file: TFile): Promise<string> {
		const cached = this.contentReads.get(file);
		const path = file.path;
		const mtime = file.stat?.mtime;
		const size = file.stat?.size;
		if (cached && cached.path === path && cached.mtime === mtime && cached.size === size) return cached.promise;
		const record = { path, mtime, size, promise: Promise.resolve().then(() => this.app.vault.cachedRead(file)) };
		this.contentReads.delete(file);
		this.contentReads.set(file, record);
		if (this.contentReads.size > 8) {
			const oldest = this.contentReads.keys().next().value;
			if (oldest) this.contentReads.delete(oldest);
		}
		record.promise = record.promise.then(content => {
			// 未知版本仅合并正在进行的读取；旧请求不得移除或覆盖后来的缓存。
			if (this.contentReads.get(file) === record && (!mtime || file.path !== path || file.stat?.mtime !== mtime || file.stat?.size !== size)) {
				this.contentReads.delete(file);
			}
			return content;
		}, (error: unknown) => {
			if (this.contentReads.get(file) === record) this.contentReads.delete(file);
			throw error;
		});
		return record.promise;
	}

	private async processTimelineFile(file: TFile, transform: (content: string) => string): Promise<string> {
		try {
			return await this.app.vault.process(file, transform);
		} finally {
			this.contentReads.delete(file);
		}
	}

	private canonicalizeLoreList(lores: string[], folderPath?: string): string[] {
		if (!lores || lores.length === 0) return [];
		const bookPath = this.normalizeFolderPath(folderPath);
		return lores.map(name => {
			const entry = this.plugin?.characterManager?.getCharacterFile?.(bookPath, name);
			return entry ? entry.heading : name;
		});
	}

	parseEntries(content: string, folderPath?: string): TimelineEntry[] {
		const folder = this.normalizeFolderPath(folderPath);
		const manager = this.plugin.characterManager;
		const version = manager ? manager.cacheVersion : 0;
		const label = t('timeline.type-label');
		const cached = this.parsedEntries.get(folder);
		if (!this.destroyed && typeof version === 'number' && cached?.content === content && cached.version === version && cached.label === label && cached.manager === manager) {
			return cached.entries.map(deepCloneEntry);
		}
		const entries = this.parseTimelineContent(content, folder);
		if (!this.destroyed && typeof version === 'number') {
			this.parsedEntries.delete(folder);
			this.parsedEntries.set(folder, { content, version, label, manager, entries });
			if (this.parsedEntries.size > 8) {
				const oldest = this.parsedEntries.keys().next().value;
				if (oldest !== undefined) this.parsedEntries.delete(oldest);
			}
		}
		return entries.map(deepCloneEntry);
	}

	private parseTimelineContent(
		content: string,
		folderPath: string,
		sourceSpans?: Map<TimelineItem, TimelineSourceLine[]>
	): TimelineEntry[] {
		return parseTimelineContentCore(
			content,
			(rawLores) => this.canonicalizeLoreList(rawLores, folderPath),
			sourceSpans
		);
	}

	formatEntry(entry: TimelineEntry): string {
		return formatTimelineEntry(entry);
	}

	formatPendingSection(pendingEvents: readonly PendingTimelineEvent[]): string {
		return formatTimelinePendingSection(pendingEvents);
	}

	formatSpansSection(spans: readonly TimelineSpan[]): string {
		return formatTimelineSpansSection(spans);
	}

	private replacePendingSection(content: string, pendingEvents: readonly PendingTimelineEvent[]): string {
		return replaceTimelinePendingSection(content, pendingEvents);
	}

	private replaceSpansSection(content: string, spans: readonly TimelineSpan[]): string {
		return replaceTimelineSpansSection(content, spans);
	}

	private serializeDocument(
		entries: readonly TimelineEntry[],
		pendingEvents: readonly PendingTimelineEvent[],
		spans: readonly TimelineSpan[] = []
	): string {
		return serializeTimelineDocument(entries, pendingEvents, spans);
	}

	private ensureStableNodeRef(entries: TimelineEntry[], ref: string): { resolvedRef: string; mutated: boolean } {
		const trimmed = ref.trim();
		if (!trimmed) return { resolvedRef: '', mutated: false };
		const idx = resolveTimelineNodeRefIndex(entries, trimmed);
		if (idx === -1) return { resolvedRef: trimmed, mutated: false };
		const target = entries[idx];
		if (!target.nodeId || target.nodeId.startsWith('nd_auto_')) {
			target.nodeId = createTimelineEntityId('nd');
			return { resolvedRef: target.nodeId, mutated: true };
		}
		return { resolvedRef: target.nodeId, mutated: false };
	}

	findEntryHeadingOffset(content: string, entryIndex: number, folderPath?: string): number | undefined {
		const folder = this.normalizeFolderPath(folderPath);
		return findTimelineEntryHeadingOffset(
			content,
			entryIndex,
			(rawLores) => this.canonicalizeLoreList(rawLores, folder)
		);
	}

	buildChapterToNodesMap(
		entries: TimelineEntry[],
		folderPath?: string,
		timelineFile?: TFile
	): { eligibleChapters: TFile[]; chapterPathToNodes: Map<string, string[]> } {
		const folder = this.normalizeFolderPath(folderPath);
		const tlFile = timelineFile || this.getTimelineFile(folder);
		const tlPath = tlFile ? tlFile.path : this.getTimelineFilePath(folder);
		return buildChapterToTimelineNodesMap(this.app, this.plugin, entries, folder, tlPath);
	}

	getTimelineNodesForChapter(
		chapterFile: TFile,
		entries: TimelineEntry[],
		folderPath?: string,
		timelineFile?: TFile
	): ChapterTimelineNode[] {
		const folder = this.normalizeFolderPath(folderPath);
		const tlFile = timelineFile || this.getTimelineFile(folder);
		const tlPath = tlFile ? tlFile.path : this.getTimelineFilePath(folder);
		return getTimelineNodesForChapterFile(this.app, this.plugin, chapterFile, entries, folder, tlPath);
	}

	isFrontMatterInSync(current: unknown, target: string[]): boolean {
		if (target.length === 0) {
			return current === undefined;
		}
		if (target.length === 1) {
			return typeof current === 'string' && current.trim() === target[0];
		}
		if (Array.isArray(current)) {
			if (current.length !== target.length) return false;
			return current.every((item, idx) => String(item).trim() === target[idx]);
		}
		return false;
	}

	async reconcileFrontmatter(
		folderPath?: string,
		entries?: TimelineEntry[] | null,
		timelineFile?: TFile
	): Promise<void> {
		const folder = this.normalizeFolderPath(folderPath);
		let currentEntries = entries;
		if (currentEntries === undefined) {
			currentEntries = await this.loadEntries(folder);
		}
		if (currentEntries === null) return;

		const { eligibleChapters, chapterPathToNodes } = this.buildChapterToNodesMap(
			currentEntries,
			folder,
			timelineFile
		);

		for (const file of eligibleChapters) {
			const targetNodes = chapterPathToNodes.get(file.path) || [];

			const cache = this.app.metadataCache?.getFileCache(file);
			const cachedTimeline: unknown = cache?.frontmatter ? (cache.frontmatter as Record<string, unknown>)['timeline'] : undefined;

			if (cache !== undefined && cache !== null && this.isFrontMatterInSync(cachedTimeline, targetNodes)) {
				continue;
			}

			await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
				const currentTimeline = fm['timeline'];
				if (this.isFrontMatterInSync(currentTimeline, targetNodes)) {
					return;
				}

				if (targetNodes.length === 0) {
					delete fm['timeline'];
				} else if (targetNodes.length === 1) {
					fm['timeline'] = targetNodes[0];
				} else {
					fm['timeline'] = targetNodes;
				}
			});
		}
	}

	private materializeEntryItemMetadata(entry: TimelineEntry): void {
		if (!entry.items || entry.items.length === 0) return;
		for (const it of entry.items) {
			it.type = getTimelineItemType(it, entry);
			it.lores = getTimelineItemLores(it, entry);
		}
	}

	private syncEntryAggregatesFromItems(entry: TimelineEntry): void {
		const items = entry.items || [];
		entry.description = items.map(it => it.description).filter(Boolean).join('\n');
		entry.chapter = aggregateTimelineChapterLists(items.map(it => it.chapter));
		if (items.length > 0) {
			const types = getTimelineEntryTypes(entry);
			entry.type = types[0] || '';
			const lores = getTimelineEntryLores(entry);
			entry.lores = lores.length > 0 ? lores : undefined;
		}
	}

	async appendEntry(entry: TimelineEntry, folderPath?: string): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const isTimePending = Boolean(entry.timePending);
		const canonicalEntry: TimelineEntry = {
			...entry,
			time: isTimePending ? '' : (entry.time || '').trim(),
			timePending: isTimePending ? true : undefined,
			nodeId: entry.nodeId?.trim() || (isTimePending ? createTimelineEntityId('nd') : undefined),
			lores: this.canonicalizeLoreList(entry.lores || [], folder),
			items: entry.items?.map(it => {
				const itemLores = this.canonicalizeLoreList(it.lores || [], folder);
				return {
					...deepCloneItem(it),
					lores: it.lores !== undefined ? (itemLores.length > 0 ? itemLores : undefined) : undefined
				};
			})
		};
		const frozenCanonicalEntry = deepFreezeEntry(deepCloneEntry(canonicalEntry));

		return this.writer.enqueue(async () => {
			let file = this.getTimelineFile(folder);
			if (!file) file = await this.createTimelineFile(folder);

			let finalContent = '';
			await this.processTimelineFile(file, (existing) => {
				const entryToAppend = deepCloneEntry(frozenCanonicalEntry);
				const hasEndNode = Boolean(entryToAppend.items?.some(it => it.endNode?.trim()));
				if (hasEndNode) {
					const latestEntries = this.parseEntries(existing, folder);
					let mutated = false;
					for (const it of entryToAppend.items || []) {
						if (it.endNode?.trim()) {
							const resolved = this.ensureStableNodeRef(latestEntries, it.endNode);
							it.endNode = resolved.resolvedRef || undefined;
							if (resolved.mutated) mutated = true;
						}
					}
					if (mutated) {
						if (!entryToAppend.timePending) {
							const match = latestEntries.find(candidate => !candidate.timePending && timelineNodeKey(candidate) === timelineNodeKey(entryToAppend));
							if (match) {
								const existingItems = (match.items || []).filter(isTimelineItemNonEmpty).map(it => {
									const resolvedLores = getTimelineItemLores(it, match);
									return {
										...it,
										type: getTimelineItemType(it, match) || undefined,
										lores: resolvedLores.length > 0 ? resolvedLores : undefined
									};
								});
								const incomingItems = (entryToAppend.items || []).map(it => {
									const resolvedLores = getTimelineItemLores(it, entryToAppend);
									return {
										...deepCloneItem(it),
										type: getTimelineItemType(it, entryToAppend) || undefined,
										lores: resolvedLores.length > 0 ? resolvedLores : undefined
									};
								});
								match.items = [...existingItems, ...incomingItems];
								match.type = getTimelineEntryTypes(match)[0] || '';
								const mergedLores = getTimelineEntryLores(match);
								match.lores = mergedLores.length > 0 ? mergedLores : undefined;
							} else {
								let lastSameTimeIdx = -1;
								for (let i = 0; i < latestEntries.length; i++) {
									if (!latestEntries[i].timePending && latestEntries[i].time.trim() === entryToAppend.time) {
										lastSameTimeIdx = i;
									}
								}
								if (lastSameTimeIdx >= 0) {
									latestEntries.splice(lastSameTimeIdx + 1, 0, entryToAppend);
								} else {
									latestEntries.push(entryToAppend);
								}
							}
						} else {
							latestEntries.push(entryToAppend);
						}
						finalContent = this.serializeDocument(latestEntries, this.parsePendingEvents(existing, folder), this.parseSpans(existing));
						return finalContent;
					}
				}

				const { mainContent, pendingRawBlock, spansRawBlock } = splitTimelineSections(existing);
				const appendPending = (body: string): string => {
					let out = body;
					if (pendingRawBlock) {
						const sep = out && !out.endsWith('\n') ? '\n' : '';
						out = out + sep + pendingRawBlock;
					}
					if (spansRawBlock) {
						const sep = out && !out.endsWith('\n') ? '\n' : '';
						out = out + sep + spansRawBlock;
					}
					return out;
				};

				if (!entryToAppend.timePending) {
					const headings = [...mainContent.matchAll(/^## (.+)$/gm)];
					let lastSameTimeEnd = -1;
					for (let i = 0; i < headings.length; i++) {
						const heading = headings[i];
						if (TIME_PENDING_COMMENT_REGEX.test(heading[1])) continue;
						if (heading[1].replace(NODE_ID_COMMENT_REGEX, '').trim() !== entryToAppend.time) continue;
						const start = heading.index;
						const nextHeading = headings[i + 1]?.index ?? mainContent.length;
						const separator = mainContent.indexOf('\n---\n', start);
						const end = separator >= 0 && separator < nextHeading ? separator + '\n---\n'.length : nextHeading;
						lastSameTimeEnd = end;
						const matchingEntries = this.parseEntries(mainContent.slice(start, end), folder);
						const match = matchingEntries.find(candidate => !candidate.timePending && timelineNodeKey(candidate) === timelineNodeKey(entryToAppend));
						if (!match) continue;

						const existingItems = (match.items || []).filter(isTimelineItemNonEmpty).map(it => {
							const resolvedLores = getTimelineItemLores(it, match);
							return {
								...it,
								type: getTimelineItemType(it, match) || undefined,
								lores: resolvedLores.length > 0 ? resolvedLores : undefined
							};
						});
						const incomingItems = entryToAppend.items !== undefined
							? entryToAppend.items.map(it => {
								const resolvedLores = getTimelineItemLores(it, entryToAppend);
								return {
									...deepCloneItem(it),
									type: getTimelineItemType(it, entryToAppend) || undefined,
									lores: resolvedLores.length > 0 ? resolvedLores : undefined
								};
							})
							: (isTimelineItemNonEmpty(entryToAppend)
								? [{
									description: entryToAppend.description,
									chapter: entryToAppend.chapter,
									origin: entryToAppend.origin,
									important: entryToAppend.important,
									type: entryToAppend.type?.trim() || undefined,
									lores: entryToAppend.lores && entryToAppend.lores.length > 0 ? [...entryToAppend.lores] : undefined
								}]
								: []);
						match.items = [...existingItems, ...incomingItems];
						match.type = getTimelineEntryTypes(match)[0] || '';
						const mergedLores = getTimelineEntryLores(match);
						match.lores = mergedLores.length > 0 ? mergedLores : undefined;
						finalContent = appendPending(mainContent.slice(0, start) + matchingEntries.map(candidate => this.formatEntry(candidate)).join('') + mainContent.slice(end));
						return finalContent;
					}
					const insertion = lastSameTimeEnd >= 0 ? lastSameTimeEnd : mainContent.length;
					const prefix = mainContent.slice(0, insertion);
					const separator = prefix && !prefix.endsWith('\n') ? '\n' : '';
					finalContent = appendPending(prefix + separator + this.formatEntry(deepCloneEntry(entryToAppend)) + mainContent.slice(insertion));
					return finalContent;
				}

				const prefix = mainContent;
				const separator = prefix && !prefix.endsWith('\n') ? '\n' : '';
				finalContent = appendPending(prefix + separator + this.formatEntry(deepCloneEntry(entryToAppend)));
				return finalContent;
			});
			const entries = this.parseEntries(finalContent, folder);
			await this.reconcileFrontmatter(folder, entries, file);
			return finalContent;
		});
	}

	private resolvePendingIndex(
		pendingEvents: PendingTimelineEvent[],
		pendingId: string,
		expectedEvent?: PendingTimelineEvent
	): number {
		return resolvePendingTimelineIndex(pendingEvents, pendingId, expectedEvent);
	}

	private matchesEntry(candidate: TimelineEntry, expected: TimelineEntry): boolean {
		return matchesTimelineEntry(candidate, expected);
	}

	private entryIdentityIgnoringImportance(entry: TimelineEntry): string {
		return computeEntryIdentityIgnoringImportance(entry);
	}

	private patchTimelineItemImportance(
		content: string,
		lineSpans: readonly TimelineSourceLine[],
		important: boolean
	): string {
		return patchTimelineItemImportanceCore(content, lineSpans, important);
	}

	async setItemImportance(
		itemIndex: number,
		important: boolean,
		folderPath: string,
		expectedEntry: TimelineEntry,
		source: { file: TFile; path: string }
	): Promise<void> {
		const folder = this.normalizeFolderPath(folderPath);
		const { file, path } = source;
		const conflict = (): never => {
			const message = t('timeline.conflict-notice');
			showPluginNotice(message);
			throw new Error(message);
		};
		const assertSource = (): void => {
			if (file.path !== path || this.getTimelineFile(folder) !== file) conflict();
		};
		const expectedIdentity = this.entryIdentityIgnoringImportance(expectedEntry);

		return this.writer.enqueue(async () => {
			assertSource();
			await this.processTimelineFile(file, (existing) => {
				assertSource();
				const sourceSpans = new Map<TimelineItem, TimelineSourceLine[]>();
				const latestEntries = this.parseTimelineContent(existing, folder, sourceSpans);
				const matches = latestEntries.filter(entry => this.entryIdentityIgnoringImportance(entry) === expectedIdentity);
				const item = matches.length === 1 ? matches[0].items?.[itemIndex] : undefined;
				if (!item) return conflict();
				if (Boolean(item.important) === important) return existing;
				const spans = sourceSpans.get(item);
				const updated = spans?.length ? this.patchTimelineItemImportance(existing, spans, important) : existing;
				return updated === existing ? conflict() : updated;
			});
		});
	}

	private resolveTargetIndex(
		entries: TimelineEntry[],
		index: number,
		expectedEntry?: TimelineEntry
	): number {
		return resolveTargetTimelineIndex(entries, index, expectedEntry);
	}

	private assertTimelineSource(folder: string, expectedSource?: { file: TFile; path: string }): void {
		const expectedFile = expectedSource?.file;
		const expectedPath = expectedSource?.path;
		if (expectedFile && (this.getTimelineFile(folder) !== expectedFile || expectedFile.path !== expectedPath)) {
			showWarningNotice(t('timeline.conflict-notice'));
			throw new Error(t('timeline.conflict-notice'));
		}
	}

	async updateEntry(index: number, updated: TimelineEntry, folderPath?: string, expectedEntry?: TimelineEntry, expectedSource?: { file: TFile; path: string }): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const canonicalUpdated: TimelineEntry = {
			...updated,
			lores: this.canonicalizeLoreList(updated.lores || [], folder),
			items: updated.items?.map(it => {
				const canonicalItemLores = this.canonicalizeLoreList(it.lores || [], folder);
				return {
					...deepCloneItem(it),
					lores: it.lores !== undefined ? (canonicalItemLores.length > 0 ? canonicalItemLores : []) : undefined
				};
			})
		};
		const frozenUpdated = deepFreezeEntry(deepCloneEntry(canonicalUpdated));
		const frozenExpected = expectedEntry ? deepFreezeEntry(deepCloneEntry(expectedEntry)) : undefined;
		const capturedSource = expectedSource ? { file: expectedSource.file, path: expectedSource.path } : undefined;

		return this.writer.enqueue(async () => {
			this.assertTimelineSource(folder, capturedSource);
			const file = this.getTimelineFile(folder);
			if (!file) return '';

			let finalContent = '';
			let writeSuccess = false;

			await this.processTimelineFile(file, (existing) => {
				this.assertTimelineSource(folder, capturedSource);
				const latestEntries = this.parseEntries(existing, folder);
				const pendingEvents = this.parsePendingEvents(existing, folder);
				const targetIndex = this.resolveTargetIndex(latestEntries, index, frozenExpected);

				if (targetIndex === -1) {
					if (frozenExpected) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
					finalContent = existing;
					return existing;
				}

				const previousEntry = latestEntries[targetIndex];
				const clonedPayload = deepCloneEntry(frozenUpdated);
				if (clonedPayload.timePending) {
					clonedPayload.time = '';
					clonedPayload.timePending = true;
					clonedPayload.nodeId = clonedPayload.nodeId?.trim() || previousEntry.nodeId || createTimelineEntityId('nd');
				} else {
					clonedPayload.time = (clonedPayload.time || '').trim();
					clonedPayload.timePending = undefined;
					clonedPayload.nodeId = previousEntry.nodeId;
				}
				latestEntries[targetIndex] = clonedPayload;

				if (!clonedPayload.timePending && !clonedPayload.nodeId) {
					const mergeIndex = latestEntries.findIndex((candidate, candidateIndex) =>
						candidateIndex !== targetIndex && !candidate.timePending && !candidate.nodeId &&
						timelineNodeKey(candidate) === timelineNodeKey(clonedPayload)
					);
					if (mergeIndex >= 0) {
						const target = latestEntries[mergeIndex];
						const targetItems = (target.items || []).filter(isTimelineItemNonEmpty);
						const updatedItems = (clonedPayload.items || []).filter(isTimelineItemNonEmpty);
						target.items = [...targetItems, ...updatedItems];
						latestEntries.splice(targetIndex, 1);
					}
				}

				if (clonedPayload.items) {
					for (const item of clonedPayload.items) {
						if (item.endNode?.trim()) {
							const { resolvedRef } = this.ensureStableNodeRef(latestEntries, item.endNode);
							item.endNode = resolvedRef || undefined;
						}
					}
				}

				const content = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
				finalContent = content;
				writeSuccess = true;
				return content;
			});

			if (writeSuccess) {
				const resultingEntries = this.parseEntries(finalContent, folder);
				await this.reconcileFrontmatter(folder, resultingEntries, file);
			}
			return finalContent;
		});
	}

	async deleteEntry(index: number, folderPath?: string, expectedEntry?: TimelineEntry, expectedSource?: { file: TFile; path: string }): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const frozenExpected = expectedEntry ? deepFreezeEntry(deepCloneEntry(expectedEntry)) : undefined;
		const capturedSource = expectedSource ? { file: expectedSource.file, path: expectedSource.path } : undefined;

		return this.writer.enqueue(async () => {
			this.assertTimelineSource(folder, capturedSource);
			const file = this.getTimelineFile(folder);
			if (!file) return '';

			let finalContent = '';
			let writeSuccess = false;

			await this.processTimelineFile(file, (existing) => {
				this.assertTimelineSource(folder, capturedSource);
				const latestEntries = this.parseEntries(existing, folder);
				const pendingEvents = this.parsePendingEvents(existing, folder);
				const targetIndex = this.resolveTargetIndex(latestEntries, index, frozenExpected);

				if (targetIndex === -1) {
					if (frozenExpected) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
					finalContent = existing;
					return existing;
				}

				latestEntries.splice(targetIndex, 1);

				const content = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
				finalContent = content;
				writeSuccess = true;
				return content;
			});

			if (writeSuccess) {
				const resultingEntries = this.parseEntries(finalContent, folder);
				await this.reconcileFrontmatter(folder, resultingEntries, file);
			}
			return finalContent;
		});
	}

	async moveEntry(
		fromIndex: number,
		toIndex: number,
		folderPath?: string,
		expectedEntry?: TimelineEntry,
		expectedTargetEntry?: TimelineEntry
	): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const frozenExpectedFrom = expectedEntry ? deepFreezeEntry(deepCloneEntry(expectedEntry)) : undefined;
		const frozenExpectedTo = expectedTargetEntry ? deepFreezeEntry(deepCloneEntry(expectedTargetEntry)) : undefined;

		return this.writer.enqueue(async () => {
			const file = this.getTimelineFile(folder);
			if (!file) return '';

			let finalContent = '';
			let writeSuccess = false;

			await this.processTimelineFile(file, (existing) => {
				const latestEntries = this.parseEntries(existing, folder);
				const pendingEvents = this.parsePendingEvents(existing, folder);
				const actualFromIndex = this.resolveTargetIndex(latestEntries, fromIndex, frozenExpectedFrom);
				if (actualFromIndex === -1) {
					if (frozenExpectedFrom) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
					finalContent = existing;
					return existing;
				}

				let actualToIndex = -1;
				if (frozenExpectedTo) {
					actualToIndex = this.resolveTargetIndex(latestEntries, toIndex, frozenExpectedTo);
					if (actualToIndex === -1) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
				} else {
					if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= latestEntries.length) {
						finalContent = existing;
						return existing;
					}
					actualToIndex = toIndex;
				}

				if (actualFromIndex === actualToIndex) {
					finalContent = existing;
					return existing;
				}

				const [moved] = latestEntries.splice(actualFromIndex, 1);
				latestEntries.splice(actualToIndex, 0, moved);

				const content = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
				finalContent = content;
				writeSuccess = true;
				return content;
			});

			if (writeSuccess) {
				const resultingEntries = this.parseEntries(finalContent, folder);
				await this.reconcileFrontmatter(folder, resultingEntries, file);
			}
			return finalContent;
		});
	}

	async moveEventItem(
		sourceNode: number | string,
		sourceItemIndex: number,
		targetNode: number | string,
		targetItemIndex?: number,
		folderPath?: string,
		expectedItem?: TimelineItem,
		expectedSourceEntry?: TimelineEntry,
		expectedTargetEntry?: TimelineEntry
	): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const frozenExpectedItem = expectedItem ? deepFreezeEntry(deepCloneItem(expectedItem)) : undefined;
		const frozenSourceEntry = expectedSourceEntry ? deepFreezeEntry(deepCloneEntry(expectedSourceEntry)) : undefined;
		const frozenTargetEntry = expectedTargetEntry ? deepFreezeEntry(deepCloneEntry(expectedTargetEntry)) : undefined;

		return this.writer.enqueue(async () => {
			const file = this.getTimelineFile(folder);
			if (!file) return '';

			let finalContent = '';
			let writeSuccess = false;

			await this.processTimelineFile(file, (existing) => {
				const latestEntries = this.parseEntries(existing, folder);
				const pendingEvents = this.parsePendingEvents(existing, folder);

				let sourceIndex = -1;
				if (typeof sourceNode === 'number') {
					sourceIndex = this.resolveTargetIndex(latestEntries, sourceNode, frozenSourceEntry);
				} else if (typeof sourceNode === 'string') {
					if (frozenSourceEntry) {
						const matches: number[] = [];
						for (let i = 0; i < latestEntries.length; i++) {
							if (this.matchesEntry(latestEntries[i], frozenSourceEntry)) {
								matches.push(i);
							}
						}
						if (matches.length === 1) sourceIndex = matches[0];
					} else {
						const matches = latestEntries
							.map((e, idx) => e.time === sourceNode ? idx : -1)
							.filter(idx => idx >= 0);
						if (matches.length === 1) sourceIndex = matches[0];
					}
				}

				if (sourceIndex === -1) {
					if (frozenSourceEntry || frozenExpectedItem) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
					finalContent = existing;
					return existing;
				}
				const sourceEntry = latestEntries[sourceIndex];

				let targetIndex = -1;
				if (typeof targetNode === 'number') {
					targetIndex = this.resolveTargetIndex(latestEntries, targetNode, frozenTargetEntry);
				} else if (typeof targetNode === 'string') {
					if (frozenTargetEntry) {
						const matches: number[] = [];
						for (let i = 0; i < latestEntries.length; i++) {
							if (this.matchesEntry(latestEntries[i], frozenTargetEntry)) {
								matches.push(i);
							}
						}
						if (matches.length === 1) targetIndex = matches[0];
					} else {
						const matches = latestEntries
							.map((e, idx) => e.time === targetNode ? idx : -1)
							.filter(idx => idx >= 0);
						if (matches.length === 1) targetIndex = matches[0];
					}
				}

				if (targetIndex === -1) {
					if (frozenTargetEntry || frozenExpectedItem) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
					finalContent = existing;
					return existing;
				}
				const targetEntry = latestEntries[targetIndex];

				if (!sourceEntry.items || sourceEntry.items.length === 0) {
					finalContent = existing;
					return existing;
				}

				let actualSourceItemIndex = -1;
				if (frozenExpectedItem) {
					const itemMatches: number[] = [];
					for (let i = 0; i < sourceEntry.items.length; i++) {
						const it = sourceEntry.items[i];
						if (
							it.description === frozenExpectedItem.description &&
							(it.chapter || '') === (frozenExpectedItem.chapter || '') &&
							it.origin === frozenExpectedItem.origin &&
							!!it.important === !!frozenExpectedItem.important
						) {
							itemMatches.push(i);
						}
					}
					if (Number.isInteger(sourceItemIndex) && sourceItemIndex >= 0 && itemMatches.includes(sourceItemIndex)) {
						actualSourceItemIndex = sourceItemIndex;
					} else if (itemMatches.length === 1) {
						actualSourceItemIndex = itemMatches[0];
					} else {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
				} else {
					if (!Number.isInteger(sourceItemIndex) || sourceItemIndex < 0 || sourceItemIndex >= sourceEntry.items.length) {
						finalContent = existing;
						return existing;
					}
					actualSourceItemIndex = sourceItemIndex;
				}

				let insertIndex = targetEntry.items ? targetEntry.items.length : 0;
				if (targetItemIndex !== undefined) {
					if (!Number.isInteger(targetItemIndex) || targetItemIndex < 0) {
						finalContent = existing;
						return existing;
					}
					insertIndex = targetItemIndex;
				}

				if (sourceEntry === targetEntry) {
					let adjustedInsert = insertIndex;
					if (actualSourceItemIndex < adjustedInsert) adjustedInsert--;
					if (actualSourceItemIndex === adjustedInsert) {
						const content = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
						finalContent = content;
						writeSuccess = true;
						return content;
					}
				}

				this.materializeEntryItemMetadata(sourceEntry);
				if (sourceEntry !== targetEntry) {
					this.materializeEntryItemMetadata(targetEntry);
				}

				const [movedItem] = sourceEntry.items.splice(actualSourceItemIndex, 1);

				// Preserve sourceEntry even when sourceEntry.items becomes empty (empty structural node).
				if (sourceEntry !== targetEntry) {
					this.syncEntryAggregatesFromItems(sourceEntry);
				}

				if (!targetEntry.items) targetEntry.items = [];
				if (sourceEntry === targetEntry && actualSourceItemIndex < insertIndex) {
					insertIndex--;
				}
				if (insertIndex > targetEntry.items.length) {
					insertIndex = targetEntry.items.length;
				}
				targetEntry.items.splice(insertIndex, 0, movedItem);
				this.syncEntryAggregatesFromItems(targetEntry);

				const content = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
				finalContent = content;
				writeSuccess = true;
				return content;
			});

			if (writeSuccess) {
				const resultingEntries = this.parseEntries(finalContent, folder);
				await this.reconcileFrontmatter(folder, resultingEntries, file);
			}
			return finalContent;
		});
	}

	async syncChapterToEventItem(
		chapterTarget: string | TFile,
		targetEvents: { time?: string, entryIndex?: number, itemIndex?: number, expectedEntry?: TimelineEntry }[],
		folderPath?: string,
		options?: { append?: boolean }
	): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const frozenTargetEvents = targetEvents.map(target => ({
			...target,
			expectedEntry: target.expectedEntry ? deepFreezeEntry(deepCloneEntry(target.expectedEntry)) : undefined
		}));

		return this.writer.enqueue(async () => {
			const file = this.getTimelineFile(folder);
			if (!file) return '';

			const eligibleChapters = ChapterSorter.getAllChapters(this.app, this.plugin, folder);
			const referenceIndex = ChapterSorter.createReferenceIndex(this.app, this.plugin, folder, {
				eligibleChapters,
				sourcePath: file.path
			});
			let targetFile: TFile | null = null;

			if (chapterTarget instanceof TFile) {
				targetFile = chapterTarget;
			} else if (typeof chapterTarget === 'string') {
				targetFile = referenceIndex.resolve(chapterTarget);
			}

			if (!targetFile) {
				return await this.app.vault.cachedRead(file);
			}

			const linkTextToAdd = ChapterSorter.generateChapterLinktext(
				this.app,
				this.plugin,
				targetFile,
				folder,
				{ sourcePath: file.path, eligibleChapters }
			);

			const isLinkMatching = (link: string): boolean => {
				const resolved = referenceIndex.resolve(link);
				return resolved !== null && resolved.path === targetFile.path;
			};

			let finalContent = '';
			let writeSuccess = false;

			await this.processTimelineFile(file, (existing) => {
				const latestEntries = this.parseEntries(existing, folder);
				const pendingEvents = this.parsePendingEvents(existing, folder);

				// STEP 1: If targetEvents is not empty, resolve and validate ALL targets BEFORE removing any links!
				interface ResolvedTarget {
					entry: TimelineEntry;
					itemIndex: number;
				}
				const resolvedTargets: ResolvedTarget[] = [];

				for (const target of frozenTargetEvents) {
					let matchedEntry: TimelineEntry | undefined;
					if (target.expectedEntry) {
						const resolvedIdx = this.resolveTargetIndex(
							latestEntries,
							target.entryIndex !== undefined ? target.entryIndex : -1,
							target.expectedEntry
						);
						if (resolvedIdx === -1) {
							showWarningNotice(t('timeline.conflict-notice'));
							throw new Error(t('timeline.conflict-notice'));
						}
						matchedEntry = latestEntries[resolvedIdx];
					} else {
						if (target.entryIndex !== undefined) {
							if (!Number.isInteger(target.entryIndex) || target.entryIndex < 0 || target.entryIndex >= latestEntries.length) {
								showWarningNotice(t('timeline.conflict-notice'));
								throw new Error(t('timeline.conflict-notice'));
							}
							matchedEntry = latestEntries[target.entryIndex];
						} else if (target.time) {
							const matches = latestEntries.filter(e => !e.timePending && e.time === target.time);
							if (matches.length === 1) {
								matchedEntry = matches[0];
							} else {
								showWarningNotice(t('timeline.conflict-notice'));
								throw new Error(t('timeline.conflict-notice'));
							}
						}
					}

					if (!matchedEntry) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}

					if (!matchedEntry.items || matchedEntry.items.length === 0) {
						matchedEntry.items = [{ description: matchedEntry.description, chapter: '' }];
					}

					let itemIdx = 0;
					if (target.itemIndex !== undefined) {
						if (!Number.isInteger(target.itemIndex) || target.itemIndex < 0 || target.itemIndex >= matchedEntry.items.length) {
							showWarningNotice(t('timeline.conflict-notice'));
							throw new Error(t('timeline.conflict-notice'));
						}
						itemIdx = target.itemIndex;
					}

					resolvedTargets.push({
						entry: matchedEntry,
						itemIndex: itemIdx
					});
				}

				// STEP 2: Only after all targets are verified, remove existing links from all entries (unless appending)
				if (!(options?.append && resolvedTargets.length > 0)) {
					for (const entry of latestEntries) {
						if (entry.items) {
							for (const item of entry.items) {
								if (item.chapter) {
									const chapters = parseTimelineChapterList(item.chapter);
									const newChapters = chapters.filter(c => !isLinkMatching(c));
									item.chapter = serializeTimelineChapterList(newChapters);
								}
							}
							entry.chapter = aggregateTimelineChapterLists(entry.items.map(it => it.chapter));
						} else if (entry.chapter) {
							const chapters = parseTimelineChapterList(entry.chapter);
							const newChapters = chapters.filter(c => !isLinkMatching(c));
							entry.chapter = serializeTimelineChapterList(newChapters);
						}
					}
				}

				// STEP 3: Add link to the validated targets
				for (const { entry, itemIndex } of resolvedTargets) {
					const item = entry.items![itemIndex];
					const chapters = item.chapter ? parseTimelineChapterList(item.chapter) : [];
					if (!chapters.some(c => isLinkMatching(c))) {
						chapters.push(linkTextToAdd);
					}
					item.chapter = serializeTimelineChapterList(chapters);
					entry.chapter = aggregateTimelineChapterLists(entry.items!.map(it => it.chapter));
				}

				const content = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
				finalContent = content;
				writeSuccess = true;
				return content;
			});

			if (writeSuccess) {
				const resultingEntries = this.parseEntries(finalContent, folder);
				await this.reconcileFrontmatter(folder, resultingEntries, file);
			}
			return finalContent;
		});
	}

	async addPendingEvent(
		input: { description: string; chapter?: string; origin?: string; important?: boolean; type?: string; lores?: string[]; endNode?: string },
		folderPath?: string
	): Promise<{ content: string; event: PendingTimelineEvent }> {
		const folder = this.normalizeFolderPath(folderPath);
		const description = (input.description || '').trim();
		const chapter = serializeTimelineChapterList(parseTimelineChapterList(input.chapter));
		const origin = input.origin?.trim() || undefined;
		const important = input.important ? true : undefined;
		const type = input.type?.trim() || undefined;
		const endNode = input.endNode?.trim() || undefined;
		const canonicalLores = this.canonicalizeLoreList(input.lores || [], folder);

		const createdEvent: PendingTimelineEvent = {
			id: createTimelineEntityId('pe'),
			description,
			chapter,
			origin,
			important,
			type,
			lores: canonicalLores.length > 0 ? canonicalLores : undefined,
			endNode
		};
		const frozenEvent = deepFreezeEntry(deepClonePendingEvent(createdEvent));

		return this.writer.enqueue(async () => {
			let file = this.getTimelineFile(folder);
			if (!file) file = await this.createTimelineFile(folder);

			let finalContent = '';
			let savedEvent = deepClonePendingEvent(frozenEvent);
			await this.processTimelineFile(file, (existing) => {
				const pendingEvents = this.parsePendingEvents(existing, folder);
				if (savedEvent.endNode?.trim()) {
					const latestEntries = this.parseEntries(existing, folder);
					const resolved = this.ensureStableNodeRef(latestEntries, savedEvent.endNode);
					savedEvent = { ...savedEvent, endNode: resolved.resolvedRef || undefined };
					pendingEvents.unshift(deepClonePendingEvent(savedEvent));
					if (resolved.mutated) {
						finalContent = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
						return finalContent;
					}
				} else {
					pendingEvents.unshift(deepClonePendingEvent(savedEvent));
				}
				finalContent = this.replacePendingSection(existing, pendingEvents);
				return finalContent;
			});
			return { content: finalContent, event: deepClonePendingEvent(savedEvent) };
		});
	}

	async updatePendingEvent(
		pendingId: string,
		patch: Partial<Pick<PendingTimelineEvent, 'description' | 'chapter' | 'origin' | 'important' | 'type' | 'lores' | 'endNode'>>,
		folderPath?: string,
		expectedEvent?: PendingTimelineEvent
	): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const frozenExpected = expectedEvent ? deepFreezeEntry(deepClonePendingEvent(expectedEvent)) : undefined;

		return this.writer.enqueue(async () => {
			const file = this.getTimelineFile(folder);
			if (!file) {
				showWarningNotice(t('timeline.conflict-notice'));
				throw new Error(t('timeline.conflict-notice'));
			}

			let finalContent = '';
			await this.processTimelineFile(file, (existing) => {
				const pendingEvents = this.parsePendingEvents(existing, folder);
				const targetIdx = this.resolvePendingIndex(pendingEvents, pendingId, frozenExpected);
				if (targetIdx === -1) {
					showWarningNotice(t('timeline.conflict-notice'));
					throw new Error(t('timeline.conflict-notice'));
				}
				const current = pendingEvents[targetIdx];
				const nextDesc = patch.description !== undefined ? patch.description.trim() : current.description;
				const nextChapter = patch.chapter !== undefined
					? serializeTimelineChapterList(parseTimelineChapterList(patch.chapter))
					: current.chapter;
				const nextOrigin = patch.origin !== undefined ? (patch.origin.trim() || undefined) : current.origin;
				const nextImportant = patch.important !== undefined ? (patch.important ? true : undefined) : current.important;
				const nextType = patch.type !== undefined ? (patch.type.trim() || undefined) : current.type;
				const nextEndNode = patch.endNode !== undefined ? (patch.endNode.trim() || undefined) : current.endNode;
				const nextLores = patch.lores !== undefined
					? this.canonicalizeLoreList(patch.lores, folder)
					: (current.lores ? [...current.lores] : []);

				let resolvedEndNode = nextEndNode;
				let endNodeMutated = false;
				let latestEntriesForWrite: TimelineEntry[] | null = null;
				if (resolvedEndNode) {
					latestEntriesForWrite = this.parseEntries(existing, folder);
					const resolved = this.ensureStableNodeRef(latestEntriesForWrite, resolvedEndNode);
					resolvedEndNode = resolved.resolvedRef || undefined;
					endNodeMutated = resolved.mutated;
				}

				const updatedEvent: PendingTimelineEvent = {
					id: current.id,
					description: nextDesc,
					chapter: nextChapter,
					origin: nextOrigin,
					important: nextImportant,
					type: nextType,
					lores: nextLores.length > 0 ? nextLores : undefined,
					endNode: resolvedEndNode
				};
				pendingEvents[targetIdx] = updatedEvent;
				if (endNodeMutated && latestEntriesForWrite) {
					finalContent = this.serializeDocument(latestEntriesForWrite, pendingEvents, this.parseSpans(existing));
				} else {
					finalContent = this.replacePendingSection(existing, pendingEvents);
				}
				return finalContent;
			});
			return finalContent;
		});
	}

	async deletePendingEvent(
		pendingId: string,
		folderPath?: string,
		expectedEvent?: PendingTimelineEvent
	): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const frozenExpected = expectedEvent ? deepFreezeEntry(deepClonePendingEvent(expectedEvent)) : undefined;

		return this.writer.enqueue(async () => {
			const file = this.getTimelineFile(folder);
			if (!file) {
				showWarningNotice(t('timeline.conflict-notice'));
				throw new Error(t('timeline.conflict-notice'));
			}

			let finalContent = '';
			await this.processTimelineFile(file, (existing) => {
				const pendingEvents = this.parsePendingEvents(existing, folder);
				const targetIdx = this.resolvePendingIndex(pendingEvents, pendingId, frozenExpected);
				if (targetIdx === -1) {
					showWarningNotice(t('timeline.conflict-notice'));
					throw new Error(t('timeline.conflict-notice'));
				}
				pendingEvents.splice(targetIdx, 1);
				finalContent = this.replacePendingSection(existing, pendingEvents);
				return finalContent;
			});
			return finalContent;
		});
	}

	async placePendingEventIntoNode(
		pendingId: string,
		targetEntryIndex: number,
		targetItemIndex?: number,
		folderPath?: string,
		expectedPending?: PendingTimelineEvent,
		expectedTargetEntry?: TimelineEntry
	): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const frozenPending = expectedPending ? deepFreezeEntry(deepClonePendingEvent(expectedPending)) : undefined;
		const frozenTarget = expectedTargetEntry ? deepFreezeEntry(deepCloneEntry(expectedTargetEntry)) : undefined;

		return this.writer.enqueue(async () => {
			const file = this.getTimelineFile(folder);
			if (!file) {
				showWarningNotice(t('timeline.conflict-notice'));
				throw new Error(t('timeline.conflict-notice'));
			}

			let finalContent = '';
			let writeSuccess = false;

			await this.processTimelineFile(file, (existing) => {
				const latestEntries = this.parseEntries(existing, folder);
				const pendingEvents = this.parsePendingEvents(existing, folder);

				const pendingIdx = this.resolvePendingIndex(pendingEvents, pendingId, frozenPending);
				if (pendingIdx === -1) {
					showWarningNotice(t('timeline.conflict-notice'));
					throw new Error(t('timeline.conflict-notice'));
				}

				const targetIdx = this.resolveTargetIndex(latestEntries, targetEntryIndex, frozenTarget);
				if (targetIdx === -1) {
					showWarningNotice(t('timeline.conflict-notice'));
					throw new Error(t('timeline.conflict-notice'));
				}

				const pendingEvent = pendingEvents[pendingIdx];
				if (!isTimelineItemNonEmpty(pendingEvent)) throw new Error(t('timeline.pending-empty-error'));
				pendingEvents.splice(pendingIdx, 1);
				const targetEntry = latestEntries[targetIdx];
				const existingItems = (targetEntry.items || []).filter(isTimelineItemNonEmpty);
				const insertIdx = targetItemIndex !== undefined && Number.isInteger(targetItemIndex)
					? Math.max(0, Math.min(targetItemIndex, existingItems.length))
					: existingItems.length;

				let resolvedEndNode = pendingEvent.endNode?.trim() || undefined;
				if (resolvedEndNode) {
					resolvedEndNode = this.ensureStableNodeRef(latestEntries, resolvedEndNode).resolvedRef || undefined;
				}
				const newItem: TimelineItem = {
					description: pendingEvent.description,
					chapter: pendingEvent.chapter,
					origin: pendingEvent.origin,
					important: pendingEvent.important,
					type: pendingEvent.type?.trim() || undefined,
					lores: pendingEvent.lores && pendingEvent.lores.length > 0 ? [...pendingEvent.lores] : undefined,
					endNode: resolvedEndNode
				};
				existingItems.splice(insertIdx, 0, newItem);
				targetEntry.items = existingItems;
				targetEntry.type = getTimelineEntryTypes(targetEntry)[0] || '';
				const nextLores = getTimelineEntryLores(targetEntry);
				targetEntry.lores = nextLores.length > 0 ? nextLores : undefined;
				targetEntry.description = existingItems.map(it => it.description).filter(Boolean).join('\n');
				targetEntry.chapter = aggregateTimelineChapterLists(existingItems.map(it => it.chapter));

				finalContent = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
				writeSuccess = true;
				return finalContent;
			});

			if (writeSuccess) {
				const resultingEntries = this.parseEntries(finalContent, folder);
				await this.reconcileFrontmatter(folder, resultingEntries, file);
			}
			return finalContent;
		});
	}

	async createNodeFromPendingEvent(
		pendingId: string,
		nodeSpec: { time: string; timePending?: boolean; type?: string; lores?: string[] },
		anchor: TimelineInsertAnchor,
		folderPath?: string,
		expectedPending?: PendingTimelineEvent
	): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const isTimePending = Boolean(nodeSpec.timePending);
		const trimmedTime = isTimePending ? '' : (nodeSpec.time || '').trim();
		if (!isTimePending && !trimmedTime) {
			showWarningNotice(t('modal.please-fill-time-point'));
			throw new Error(t('modal.please-fill-time-point'));
		}

		const canonicalLores = this.canonicalizeLoreList(nodeSpec.lores || [], folder);
		const frozenPending = expectedPending ? deepFreezeEntry(deepClonePendingEvent(expectedPending)) : undefined;
		const frozenAfter = anchor.expectedAfterEntry ? deepFreezeEntry(deepCloneEntry(anchor.expectedAfterEntry)) : undefined;
		const frozenBefore = anchor.expectedBeforeEntry ? deepFreezeEntry(deepCloneEntry(anchor.expectedBeforeEntry)) : undefined;

		return this.writer.enqueue(async () => {
			const file = this.getTimelineFile(folder);
			if (!file) {
				showWarningNotice(t('timeline.conflict-notice'));
				throw new Error(t('timeline.conflict-notice'));
			}

			let finalContent = '';
			let writeSuccess = false;

			await this.processTimelineFile(file, (existing) => {
				const latestEntries = this.parseEntries(existing, folder);
				const pendingEvents = this.parsePendingEvents(existing, folder);

				const pendingIdx = this.resolvePendingIndex(pendingEvents, pendingId, frozenPending);
				if (pendingIdx === -1) {
					showWarningNotice(t('timeline.conflict-notice'));
					throw new Error(t('timeline.conflict-notice'));
				}

				let resolvedAfter = -1;
				if (anchor.afterEntryIndex !== undefined || frozenAfter) {
					resolvedAfter = this.resolveTargetIndex(latestEntries, anchor.afterEntryIndex ?? -1, frozenAfter);
					if (resolvedAfter === -1) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
				}

				let resolvedBefore = -1;
				if (anchor.beforeEntryIndex !== undefined || frozenBefore) {
					resolvedBefore = this.resolveTargetIndex(latestEntries, anchor.beforeEntryIndex ?? -1, frozenBefore);
					if (resolvedBefore === -1) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
				}

				let insertIdx: number;
				if (resolvedAfter >= 0 && resolvedBefore >= 0) {
					if (resolvedAfter >= resolvedBefore) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
					insertIdx = resolvedAfter + 1;
				} else if (resolvedAfter >= 0) {
					insertIdx = resolvedAfter + 1;
				} else if (resolvedBefore >= 0) {
					insertIdx = resolvedBefore;
				} else {
					insertIdx = anchor.fallbackIndex !== undefined && Number.isInteger(anchor.fallbackIndex)
						? Math.max(0, Math.min(anchor.fallbackIndex, latestEntries.length))
						: latestEntries.length;
				}

				const pendingEvent = pendingEvents[pendingIdx];
				if (!isTimelineItemNonEmpty(pendingEvent)) throw new Error(t('timeline.pending-empty-error'));
				pendingEvents.splice(pendingIdx, 1);
				const resolvedItemType = nodeSpec.type?.trim() || pendingEvent.type?.trim() || undefined;
				const resolvedItemLores = canonicalLores.length > 0
					? canonicalLores
					: (pendingEvent.lores && pendingEvent.lores.length > 0 ? [...pendingEvent.lores] : []);
				let resolvedEndNode = pendingEvent.endNode?.trim() || undefined;
				if (resolvedEndNode) {
					resolvedEndNode = this.ensureStableNodeRef(latestEntries, resolvedEndNode).resolvedRef || undefined;
				}
				const item: TimelineItem = {
					description: pendingEvent.description,
					chapter: pendingEvent.chapter,
					origin: pendingEvent.origin,
					important: pendingEvent.important,
					type: resolvedItemType,
					lores: resolvedItemLores.length > 0 ? resolvedItemLores : undefined,
					endNode: resolvedEndNode
				};
				const newEntry: TimelineEntry = {
					time: trimmedTime,
					timePending: isTimePending ? true : undefined,
					nodeId: createTimelineEntityId('nd'),
					type: resolvedItemType || '',
					description: item.description,
					chapter: item.chapter,
					origin: item.origin,
					important: item.important,
					rawBlock: '',
					lores: resolvedItemLores.length > 0 ? resolvedItemLores : undefined,
					items: [item]
				};

				latestEntries.splice(insertIdx, 0, newEntry);
				finalContent = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
				writeSuccess = true;
				return finalContent;
			});

			if (writeSuccess) {
				const resultingEntries = this.parseEntries(finalContent, folder);
				await this.reconcileFrontmatter(folder, resultingEntries, file);
			}
			return finalContent;
		});
	}

	async moveEventToPending(
		sourceEntryIndex: number,
		sourceItemIndex: number,
		folderPath?: string,
		expectedItem?: TimelineItem,
		expectedSourceEntry?: TimelineEntry
	): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const frozenExpectedItem = expectedItem ? deepFreezeEntry(deepCloneItem(expectedItem)) : undefined;
		const frozenSourceEntry = expectedSourceEntry ? deepFreezeEntry(deepCloneEntry(expectedSourceEntry)) : undefined;

		return this.writer.enqueue(async () => {
			const file = this.getTimelineFile(folder);
			if (!file) {
				showWarningNotice(t('timeline.conflict-notice'));
				throw new Error(t('timeline.conflict-notice'));
			}

			let finalContent = '';
			let writeSuccess = false;

			await this.processTimelineFile(file, (existing) => {
				const latestEntries = this.parseEntries(existing, folder);
				const pendingEvents = this.parsePendingEvents(existing, folder);

				const sourceIndex = this.resolveTargetIndex(latestEntries, sourceEntryIndex, frozenSourceEntry);
				if (sourceIndex === -1) {
					showWarningNotice(t('timeline.conflict-notice'));
					throw new Error(t('timeline.conflict-notice'));
				}
				const sourceEntry = latestEntries[sourceIndex];
				if (!sourceEntry.items || sourceEntry.items.length === 0) {
					showWarningNotice(t('timeline.conflict-notice'));
					throw new Error(t('timeline.conflict-notice'));
				}

				let actualItemIdx = -1;
				if (frozenExpectedItem) {
					const itemMatches: number[] = [];
					for (let i = 0; i < sourceEntry.items.length; i++) {
						const it = sourceEntry.items[i];
						if (
							(it.description || '').trim() === (frozenExpectedItem.description || '').trim() &&
							serializeTimelineChapterList(parseTimelineChapterList(it.chapter)) === serializeTimelineChapterList(parseTimelineChapterList(frozenExpectedItem.chapter)) &&
							(it.origin?.trim() || undefined) === (frozenExpectedItem.origin?.trim() || undefined) &&
							!!it.important === !!frozenExpectedItem.important
						) {
							itemMatches.push(i);
						}
					}
					if (Number.isInteger(sourceItemIndex) && sourceItemIndex >= 0 && itemMatches.includes(sourceItemIndex)) {
						actualItemIdx = sourceItemIndex;
					} else if (itemMatches.length === 1) {
						actualItemIdx = itemMatches[0];
					} else {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
				} else {
					if (!Number.isInteger(sourceItemIndex) || sourceItemIndex < 0 || sourceItemIndex >= sourceEntry.items.length) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
					actualItemIdx = sourceItemIndex;
				}

				this.materializeEntryItemMetadata(sourceEntry);
				const [removedItem] = sourceEntry.items.splice(actualItemIdx, 1);
				this.syncEntryAggregatesFromItems(sourceEntry);
				// Preserve sourceEntry even when sourceEntry.items becomes empty (empty structural node).

				const removedLores = removedItem.lores ? [...removedItem.lores] : [];
				pendingEvents.unshift({
					id: createTimelineEntityId('pe'),
					description: removedItem.description || '',
					chapter: removedItem.chapter || '',
					origin: removedItem.origin,
					important: removedItem.important ? true : undefined,
					type: removedItem.type || undefined,
					lores: removedLores.length > 0 ? removedLores : undefined,
					endNode: removedItem.endNode?.trim() || undefined
				});

				finalContent = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
				writeSuccess = true;
				return finalContent;
			});

			if (writeSuccess) {
				const resultingEntries = this.parseEntries(finalContent, folder);
				await this.reconcileFrontmatter(folder, resultingEntries, file);
			}
			return finalContent;
		});
	}

	async createNodeFromEventItem(
		sourceEntryIndex: number,
		sourceItemIndex: number,
		nodeSpec: { time: string; timePending?: boolean; type?: string; lores?: string[] },
		anchor: TimelineInsertAnchor,
		folderPath?: string,
		expectedItem?: TimelineItem,
		expectedSourceEntry?: TimelineEntry
	): Promise<string> {
		const folder = this.normalizeFolderPath(folderPath);
		const isTimePending = Boolean(nodeSpec.timePending);
		const trimmedTime = isTimePending ? '' : (nodeSpec.time || '').trim();
		if (!isTimePending && !trimmedTime) {
			showWarningNotice(t('modal.please-fill-time-point'));
			throw new Error(t('modal.please-fill-time-point'));
		}

		const canonicalLores = this.canonicalizeLoreList(nodeSpec.lores || [], folder);
		const frozenExpectedItem = expectedItem ? deepFreezeEntry(deepCloneItem(expectedItem)) : undefined;
		const frozenSourceEntry = expectedSourceEntry ? deepFreezeEntry(deepCloneEntry(expectedSourceEntry)) : undefined;
		const frozenAfter = anchor.expectedAfterEntry ? deepFreezeEntry(deepCloneEntry(anchor.expectedAfterEntry)) : undefined;
		const frozenBefore = anchor.expectedBeforeEntry ? deepFreezeEntry(deepCloneEntry(anchor.expectedBeforeEntry)) : undefined;

		return this.writer.enqueue(async () => {
			const file = this.getTimelineFile(folder);
			if (!file) {
				showWarningNotice(t('timeline.conflict-notice'));
				throw new Error(t('timeline.conflict-notice'));
			}

			let finalContent = '';
			let writeSuccess = false;

			await this.processTimelineFile(file, (existing) => {
				const latestEntries = this.parseEntries(existing, folder);
				const pendingEvents = this.parsePendingEvents(existing, folder);

				const sourceIndex = this.resolveTargetIndex(latestEntries, sourceEntryIndex, frozenSourceEntry);
				if (sourceIndex === -1) {
					showWarningNotice(t('timeline.conflict-notice'));
					throw new Error(t('timeline.conflict-notice'));
				}
				const sourceEntry = latestEntries[sourceIndex];
				if (!sourceEntry.items || sourceEntry.items.length === 0) {
					showWarningNotice(t('timeline.conflict-notice'));
					throw new Error(t('timeline.conflict-notice'));
				}

				let actualItemIdx = -1;
				if (frozenExpectedItem) {
					const itemMatches: number[] = [];
					for (let i = 0; i < sourceEntry.items.length; i++) {
						const it = sourceEntry.items[i];
						if (
							(it.description || '').trim() === (frozenExpectedItem.description || '').trim() &&
							serializeTimelineChapterList(parseTimelineChapterList(it.chapter)) === serializeTimelineChapterList(parseTimelineChapterList(frozenExpectedItem.chapter)) &&
							(it.origin?.trim() || undefined) === (frozenExpectedItem.origin?.trim() || undefined) &&
							!!it.important === !!frozenExpectedItem.important
						) {
							itemMatches.push(i);
						}
					}
					if (Number.isInteger(sourceItemIndex) && sourceItemIndex >= 0 && itemMatches.includes(sourceItemIndex)) {
						actualItemIdx = sourceItemIndex;
					} else if (itemMatches.length === 1) {
						actualItemIdx = itemMatches[0];
					} else {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
				} else {
					if (!Number.isInteger(sourceItemIndex) || sourceItemIndex < 0 || sourceItemIndex >= sourceEntry.items.length) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
					actualItemIdx = sourceItemIndex;
				}

				let resolvedAfter = -1;
				if (anchor.afterEntryIndex !== undefined || frozenAfter) {
					resolvedAfter = this.resolveTargetIndex(latestEntries, anchor.afterEntryIndex ?? -1, frozenAfter);
					if (resolvedAfter === -1) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
				}

				let resolvedBefore = -1;
				if (anchor.beforeEntryIndex !== undefined || frozenBefore) {
					resolvedBefore = this.resolveTargetIndex(latestEntries, anchor.beforeEntryIndex ?? -1, frozenBefore);
					if (resolvedBefore === -1) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
				}

				let insertIdx: number;
				if (resolvedAfter >= 0 && resolvedBefore >= 0) {
					if (resolvedAfter >= resolvedBefore) {
						showWarningNotice(t('timeline.conflict-notice'));
						throw new Error(t('timeline.conflict-notice'));
					}
					insertIdx = resolvedAfter + 1;
				} else if (resolvedAfter >= 0) {
					insertIdx = resolvedAfter + 1;
				} else if (resolvedBefore >= 0) {
					insertIdx = resolvedBefore;
				} else {
					insertIdx = anchor.fallbackIndex !== undefined && Number.isInteger(anchor.fallbackIndex)
						? Math.max(0, Math.min(anchor.fallbackIndex, latestEntries.length))
						: latestEntries.length;
				}

				this.materializeEntryItemMetadata(sourceEntry);
				const [removedItem] = sourceEntry.items.splice(actualItemIdx, 1);
				const inheritedType = removedItem.type || '';
				const inheritedLores = removedItem.lores ? [...removedItem.lores] : [];
				this.syncEntryAggregatesFromItems(sourceEntry);

				const resolvedItemType = nodeSpec.type?.trim() || inheritedType || undefined;
				const resolvedItemLores = canonicalLores.length > 0 ? canonicalLores : inheritedLores;
				const item: TimelineItem = {
					description: removedItem.description || '',
					chapter: removedItem.chapter || '',
					origin: removedItem.origin,
					important: removedItem.important ? true : undefined,
					type: resolvedItemType,
					lores: resolvedItemLores.length > 0 ? resolvedItemLores : undefined,
					endNode: removedItem.endNode?.trim() || undefined
				};
				const newEntry: TimelineEntry = {
					time: trimmedTime,
					timePending: isTimePending ? true : undefined,
					nodeId: createTimelineEntityId('nd'),
					type: resolvedItemType || '',
					description: item.description,
					chapter: item.chapter,
					origin: item.origin,
					important: item.important,
					rawBlock: '',
					lores: resolvedItemLores.length > 0 ? resolvedItemLores : undefined,
					items: [item]
				};

				latestEntries.splice(insertIdx, 0, newEntry);
				finalContent = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
				writeSuccess = true;
				return finalContent;
			});

			if (writeSuccess) {
				const resultingEntries = this.parseEntries(finalContent, folder);
				await this.reconcileFrontmatter(folder, resultingEntries, file);
			}
			return finalContent;
		});
	}

	private getSpanOpsContext(): TimelineSpanOpsContext {
		return {
			enqueue: (task) => this.writer.enqueue(task),
			normalizeFolderPath: (folderPath) => this.normalizeFolderPath(folderPath),
			getTimelineFile: (folderPath) => this.getTimelineFile(folderPath),
			createTimelineFile: (folderPath) => this.createTimelineFile(folderPath),
			processTimelineFile: (file, transform) => this.processTimelineFile(file, transform),
			parseEntries: (content, folderPath) => this.parseEntries(content, folderPath),
			parsePendingEvents: (content, folderPath) => this.parsePendingEvents(content, folderPath),
			parseSpans: (content) => this.parseSpans(content),
			ensureStableNodeRef: (entries, ref) => this.ensureStableNodeRef(entries, ref),
			serializeDocument: (entries, pendingEvents, spans) => this.serializeDocument(entries, pendingEvents, spans),
			replaceSpansSection: (content, spans) => this.replaceSpansSection(content, spans)
		};
	}

	async addSpan(
		input: Omit<TimelineSpan, 'id'> & { id?: string },
		folderPath?: string
	): Promise<{ content: string; span: TimelineSpan }> {
		return addSpanOp(this.getSpanOpsContext(), input, folderPath);
	}

	async updateSpan(
		spanId: string,
		patch: Partial<Omit<TimelineSpan, 'id'>>,
		folderPath?: string,
		expectedSpan?: TimelineSpan
	): Promise<string> {
		return updateSpanOp(this.getSpanOpsContext(), spanId, patch, folderPath, expectedSpan);
	}

	async deleteSpan(
		spanId: string,
		folderPath?: string,
		expectedSpan?: TimelineSpan
	): Promise<string> {
		return deleteSpanOp(this.getSpanOpsContext(), spanId, folderPath, expectedSpan);
	}

	public notifyChapterRenamed(file: TFile, oldPath: string): void {
		if (this.destroyed || !file || file.extension !== 'md') return;
		this.contentReads.delete(file);
		this.scheduleChapterRenameSync(file, oldPath);
	}

	public notifyChapterDeleted(deletedPath: string): void {
		if (this.destroyed || !deletedPath) return;
		this.scheduleChapterDeleteSync(deletedPath);
	}

	private cancelPendingChapterDelete(path: string): void {
		const pending = this.pendingChapterDeletes.get(path);
		if (!pending) return;
		window.clearTimeout(pending.timer);
		this.pendingChapterDeletes.delete(path);
	}

	private scheduleChapterRenameSync(file: TFile, oldPath: string): void {
		if (!oldPath || file.path === oldPath) return;
		this.cancelPendingChapterDelete(file.path);
		this.cancelPendingChapterDelete(oldPath);

		let originalOldPath = oldPath;
		const chained = this.pendingChapterRenames.get(oldPath);
		if (chained) {
			window.clearTimeout(chained.timer);
			this.pendingChapterRenames.delete(oldPath);
			originalOldPath = chained.originalOldPath;
		}
		const existingForNew = this.pendingChapterRenames.get(file.path);
		if (existingForNew) {
			window.clearTimeout(existingForNew.timer);
			this.pendingChapterRenames.delete(file.path);
		}

		if (originalOldPath === file.path) return;

		const currentPath = file.path;
		const timer = window.setTimeout(() => {
			const record = this.pendingChapterRenames.get(currentPath);
			if (!record || record.timer !== timer) return;
			this.pendingChapterRenames.delete(currentPath);
			if (this.destroyed) return;
			void this.syncRenamedChapterLinks(record.file, record.originalOldPath).catch(err => {
				console.error(`[TimelineManager] 同步改名章节链接失败 (${record.originalOldPath} -> ${record.file.path}):`, err);
			});
		}, CHAPTER_RENAME_SETTLE_MS);

		this.pendingChapterRenames.set(currentPath, {
			file,
			originalOldPath,
			currentPath,
			timer
		});
	}

	private scheduleChapterDeleteSync(deletedPath: string): void {
		if (!deletedPath) return;
		const existing = this.pendingChapterDeletes.get(deletedPath);
		if (existing) {
			window.clearTimeout(existing.timer);
			this.pendingChapterDeletes.delete(deletedPath);
		}

		const timer = window.setTimeout(() => {
			const record = this.pendingChapterDeletes.get(deletedPath);
			if (!record || record.timer !== timer) return;
			this.pendingChapterDeletes.delete(deletedPath);
			if (this.destroyed) return;
			void this.removeDeletedChapterLinks(record.path).catch(err => {
				console.error(`[TimelineManager] 清理已删章节关联失败 (${record.path}):`, err);
			});
		}, CHAPTER_DELETE_SETTLE_MS);

		this.pendingChapterDeletes.set(deletedPath, { path: deletedPath, timer });
	}

	/**
	 * 章节改名后同步更新所属作品时间线文档中的章节关联（主节点 + 待定事件，幂等且兼容 Obsidian 自动更新）。
	 */
	async syncRenamedChapterLinks(file: TFile, oldPath: string): Promise<boolean> {
		if (this.destroyed || !file || !oldPath || file.path === oldPath) return false;
		const bookFolder = findBookRootByPath(this.app, this.plugin, oldPath);
		if (bookFolder === null) return false;

		const timelineFile = this.getTimelineFile(bookFolder);
		if (!timelineFile || timelineFile.path === file.path || timelineFile.path === oldPath) {
			return false;
		}

		return this.writer.enqueue(async () => {
			if (this.destroyed) return false;
			const tlFile = this.getTimelineFile(bookFolder);
			if (!tlFile || tlFile.path === file.path) return false;

			const eligibleChapters = ChapterSorter.getAllChapters(this.app, this.plugin, bookFolder);
			const referenceIndex = ChapterSorter.createReferenceIndex(this.app, this.plugin, bookFolder, {
				eligibleChapters,
				sourcePath: tlFile.path
			});
			const oldBasenameLower = getBasenameFromMarkdownPath(oldPath).toLowerCase().trim();
			const hasOtherChapterWithOldBasename = eligibleChapters.some(
				ch => ch.path !== file.path && ch.basename.toLowerCase().trim() === oldBasenameLower
			);

			const rewriteChapterStr = (rawChapter: string): { changed: boolean; value: string } => {
				if (!rawChapter) return { changed: false, value: rawChapter };
				const links = parseTimelineChapterList(rawChapter);
				if (links.length === 0) return { changed: false, value: rawChapter };
				let listChanged = false;
				const nextLinks: string[] = [];
				for (const link of links) {
					const res = rewriteChapterLinkForRename(link, file, oldPath, bookFolder, tlFile.path, {
						app: this.app,
						plugin: this.plugin,
						eligibleChapters,
						referenceIndex,
						useAlias: false,
						hasOtherChapterWithOldBasename
					});
					if (res.changed) listChanged = true;
					if (!nextLinks.includes(res.value)) {
						nextLinks.push(res.value);
					}
				}
				if (!listChanged) return { changed: false, value: rawChapter };
				return { changed: true, value: serializeTimelineChapterList(nextLinks) };
			};

			let finalContent = '';
			let mutated = false;

			await this.processTimelineFile(tlFile, (existing) => {
				const latestEntries = this.parseEntries(existing, bookFolder);
				const pendingEvents = this.parsePendingEvents(existing, bookFolder);

				for (const entry of latestEntries) {
					if (entry.items && entry.items.length > 0) {
						let entryChanged = false;
						for (const item of entry.items) {
							const res = rewriteChapterStr(item.chapter);
							if (res.changed) {
								item.chapter = res.value;
								entryChanged = true;
							}
						}
						if (entryChanged) {
							entry.chapter = aggregateTimelineChapterLists(entry.items.map(it => it.chapter));
							mutated = true;
						}
					} else if (entry.chapter) {
						const res = rewriteChapterStr(entry.chapter);
						if (res.changed) {
							entry.chapter = res.value;
							mutated = true;
						}
					}
				}

				for (const ev of pendingEvents) {
					const res = rewriteChapterStr(ev.chapter);
					if (res.changed) {
						ev.chapter = res.value;
						mutated = true;
					}
				}

				if (!mutated) return existing;
				finalContent = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
				return finalContent;
			});

			if (mutated) {
				const resultingEntries = this.parseEntries(finalContent, bookFolder);
				await this.reconcileFrontmatter(bookFolder, resultingEntries, tlFile);
			}
			return mutated;
		});
	}

	/**
	 * 运行时检测到章节删除时，移除所属作品时间线中指向该章节的关联（保留事件描述与节点本身）。
	 */
	async removeDeletedChapterLinks(deletedPath: string): Promise<boolean> {
		if (this.destroyed || !deletedPath) return false;
		// 若缓冲期内文件已被重新创建（例如外部原子覆盖），跳过清理
		if (this.app.vault.getAbstractFileByPath(deletedPath) instanceof TFile) {
			return false;
		}
		const bookFolder = findBookRootByPath(this.app, this.plugin, deletedPath);
		if (bookFolder === null) return false;

		const timelineFile = this.getTimelineFile(bookFolder);
		if (!timelineFile || timelineFile.path === deletedPath) {
			return false;
		}

		return this.writer.enqueue(async () => {
			if (this.destroyed) return false;
			if (this.app.vault.getAbstractFileByPath(deletedPath) instanceof TFile) {
				return false;
			}
			const tlFile = this.getTimelineFile(bookFolder);
			if (!tlFile || tlFile.path === deletedPath) return false;

			const eligibleChapters = ChapterSorter.getAllChapters(this.app, this.plugin, bookFolder);
			const deletedBasenameLower = getBasenameFromMarkdownPath(deletedPath).toLowerCase().trim();
			const hasOtherChapterWithSameBasename = eligibleChapters.some(
				ch => ch.basename.toLowerCase().trim() === deletedBasenameLower
			);

			const filterChapterStr = (rawChapter: string): { changed: boolean; value: string } => {
				if (!rawChapter) return { changed: false, value: rawChapter };
				const links = parseTimelineChapterList(rawChapter);
				if (links.length === 0) return { changed: false, value: rawChapter };
				const nextLinks = links.filter(
					link => !isRawLinkMatchingChapterPath(link, deletedPath, bookFolder, hasOtherChapterWithSameBasename)
				);
				if (nextLinks.length === links.length) return { changed: false, value: rawChapter };
				return { changed: true, value: serializeTimelineChapterList(nextLinks) };
			};

			let mutated = false;
			await this.processTimelineFile(tlFile, (existing) => {
				const latestEntries = this.parseEntries(existing, bookFolder);
				const pendingEvents = this.parsePendingEvents(existing, bookFolder);

				for (const entry of latestEntries) {
					if (entry.items && entry.items.length > 0) {
						let entryChanged = false;
						for (const item of entry.items) {
							const res = filterChapterStr(item.chapter);
							if (res.changed) {
								item.chapter = res.value;
								entryChanged = true;
							}
						}
						if (entryChanged) {
							entry.chapter = aggregateTimelineChapterLists(entry.items.map(it => it.chapter));
							mutated = true;
						}
					} else if (entry.chapter) {
						const res = filterChapterStr(entry.chapter);
						if (res.changed) {
							entry.chapter = res.value;
							mutated = true;
						}
					}
				}

				for (const ev of pendingEvents) {
					const res = filterChapterStr(ev.chapter);
					if (res.changed) {
						ev.chapter = res.value;
						mutated = true;
					}
				}

				if (!mutated) return existing;
				return this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
			});

			return mutated;
		});
	}

	/**
	 * 检测时间线文档中解析不到现存文件的失效章节关联（主节点 + 待定事件）。
	 */
	findBrokenChapterLinks(
		content: string,
		folderPath?: string,
		timelineFile?: TFile
	): BrokenTimelineChapterLinksReport {
		if (!content) {
			return { brokenLinks: [], brokenLinkCount: 0, affectedItemCount: 0 };
		}
		const folder = this.normalizeFolderPath(folderPath);
		const tlFile = timelineFile || this.getTimelineFile(folder);
		const sourcePath = tlFile ? tlFile.path : this.getTimelineFilePath(folder);
		const eligibleChapters = ChapterSorter.getAllChapters(this.app, this.plugin, folder);
		const referenceIndex = ChapterSorter.createReferenceIndex(this.app, this.plugin, folder, {
			eligibleChapters,
			sourcePath
		});

		const entries = this.parseEntries(content, folder);
		const pendingEvents = this.parsePendingEvents(content, folder);
		const brokenLinks: string[] = [];
		let brokenLinkCount = 0;
		let affectedItemCount = 0;

		const inspectChapterStr = (rawChapter: string) => {
			if (!rawChapter) return;
			const links = parseTimelineChapterList(rawChapter);
			let itemHasBroken = false;
			for (const link of links) {
				if (!referenceIndex.resolve(link)) {
					brokenLinkCount += 1;
					itemHasBroken = true;
					if (!brokenLinks.includes(link)) {
						brokenLinks.push(link);
					}
				}
			}
			if (itemHasBroken) affectedItemCount += 1;
		};

		for (const entry of entries) {
			if (entry.items && entry.items.length > 0) {
				for (const item of entry.items) {
					inspectChapterStr(item.chapter);
				}
			} else if (entry.chapter) {
				inspectChapterStr(entry.chapter);
			}
		}
		for (const ev of pendingEvents) {
			inspectChapterStr(ev.chapter);
		}

		return { brokenLinks, brokenLinkCount, affectedItemCount };
	}

	/**
	 * 一键清理时间线文档中所有解析不到现存文件的失效章节关联（保留事件描述与有效章节链接）。
	 */
	async pruneBrokenChapterLinks(
		folderPath?: string
	): Promise<{ removedLinks: number; affectedItems: number; content: string | null }> {
		const folder = this.normalizeFolderPath(folderPath);
		return this.writer.enqueue(async () => {
			const tlFile = this.getTimelineFile(folder);
			if (!tlFile) {
				return { removedLinks: 0, affectedItems: 0, content: null };
			}
			const eligibleChapters = ChapterSorter.getAllChapters(this.app, this.plugin, folder);
			const referenceIndex = ChapterSorter.createReferenceIndex(this.app, this.plugin, folder, {
				eligibleChapters,
				sourcePath: tlFile.path
			});

			let removedLinks = 0;
			let affectedItems = 0;
			let finalContent: string | null = null;

			const pruneChapterStr = (rawChapter: string): { changed: boolean; value: string } => {
				if (!rawChapter) return { changed: false, value: rawChapter };
				const links = parseTimelineChapterList(rawChapter);
				if (links.length === 0) return { changed: false, value: rawChapter };
				const validLinks = links.filter(link => referenceIndex.resolve(link) !== null);
				const removed = links.length - validLinks.length;
				if (removed === 0) return { changed: false, value: rawChapter };
				removedLinks += removed;
				affectedItems += 1;
				return { changed: true, value: serializeTimelineChapterList(validLinks) };
			};

			await this.processTimelineFile(tlFile, (existing) => {
				const latestEntries = this.parseEntries(existing, folder);
				const pendingEvents = this.parsePendingEvents(existing, folder);
				let mutated = false;

				for (const entry of latestEntries) {
					if (entry.items && entry.items.length > 0) {
						let entryChanged = false;
						for (const item of entry.items) {
							const res = pruneChapterStr(item.chapter);
							if (res.changed) {
								item.chapter = res.value;
								entryChanged = true;
							}
						}
						if (entryChanged) {
							entry.chapter = aggregateTimelineChapterLists(entry.items.map(it => it.chapter));
							mutated = true;
						}
					} else if (entry.chapter) {
						const res = pruneChapterStr(entry.chapter);
						if (res.changed) {
							entry.chapter = res.value;
							mutated = true;
						}
					}
				}

				for (const ev of pendingEvents) {
					const res = pruneChapterStr(ev.chapter);
					if (res.changed) {
						ev.chapter = res.value;
						mutated = true;
					}
				}

				if (!mutated) {
					finalContent = existing;
					return existing;
				}
				finalContent = this.serializeDocument(latestEntries, pendingEvents, this.parseSpans(existing));
				return finalContent;
			});

			if (removedLinks > 0 && finalContent !== null) {
				const resultingEntries = this.parseEntries(finalContent, folder);
				await this.reconcileFrontmatter(folder, resultingEntries, tlFile);
			}

			return { removedLinks, affectedItems, content: finalContent };
		});
	}
}
