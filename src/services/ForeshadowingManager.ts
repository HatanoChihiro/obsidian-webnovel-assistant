import type { App, Editor } from 'obsidian';
import { TFile, normalizePath } from 'obsidian';
import type {
	ForeshadowingEntry,
	ParsedForeshadowingEntry,
	ForeshadowingExpectedRecovery
} from '../types/foreshadowing';
import { ForeshadowingStatus } from '../types/foreshadowing';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import { SerializedWriter } from '../utils/SerializedWriter';
import { getForeshadowingStatusText, getDefaultFileName, getDefaultFileNameCandidates } from '../i18n/data-keys';
import { findBookRoot } from '../utils/path';
import { ForeshadowingParser } from '../utils/ForeshadowingParser';
import { Logger } from '../utils/Logger';
import { ChapterSorter } from './ChapterSorter';
import {
	findBookRootByPath,
	getBasenameFromMarkdownPath,
	rewriteChapterLinkForRename,
	rewriteForeshadowingChapterLinks
} from '../utils/chapterLinkSync';

const FORESHADOWING_RENAME_SETTLE_MS = 120;

/**
 * 伏笔管理服务
 * 负责伏笔文件的读写、格式化、状态更新
 */
export class ForeshadowingManager {
	/** 串行写入器：确保对伏笔文件的读改写操作是原子的 [M-E4] */
	private writer = new SerializedWriter();
	/** 本次会话已完成旧标签格式升级检查的伏笔文件路径 */
	private normalizedTagFiles = new Set<string>();
	private destroyed = false;
	private pendingChapterRenames = new Map<string, { file: TFile; originalOldPath: string; currentPath: string; timer: number }>();

	constructor(
		private app: App,
		private plugin: WebNovelAssistantPlugin
	) {
		this.registerEvents();
	}

	async destroy(): Promise<void> {
		this.destroyed = true;
		for (const pending of this.pendingChapterRenames.values()) {
			window.clearTimeout(pending.timer);
		}
		this.pendingChapterRenames.clear();
		await this.writer.flush();
	}

	private registerEvents(): void {
		if (typeof this.app?.vault?.on !== 'function' || typeof this.plugin?.registerEvent !== 'function') {
			return;
		}
		this.plugin.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
			if (this.destroyed) return;
			if (!(file instanceof TFile) || file.extension !== 'md') return;
			if (this.app.workspace && this.app.workspace.layoutReady === false) return;
			this.scheduleChapterRenameSync(file, oldPath);
		}));
	}

	public notifyChapterRenamed(file: TFile, oldPath: string): void {
		if (this.destroyed || !file || file.extension !== 'md') return;
		this.scheduleChapterRenameSync(file, oldPath);
	}

	private scheduleChapterRenameSync(file: TFile, oldPath: string): void {
		if (!oldPath || file.path === oldPath) return;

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
				Logger.error(`[ForeshadowingManager] 同步改名章节链接失败 (${record.originalOldPath} -> ${record.file.path}):`, err);
			});
		}, FORESHADOWING_RENAME_SETTLE_MS);

		this.pendingChapterRenames.set(currentPath, {
			file,
			originalOldPath,
			currentPath,
			timer
		});
	}

	/**
	 * 章节改名后同步更新所属作品伏笔文档中的章节引用与回收记录链接（幂等，保留摘录正文与排版）。
	 */
	async syncRenamedChapterLinks(file: TFile, oldPath: string): Promise<boolean> {
		if (this.destroyed || !file || !oldPath || file.path === oldPath) return false;
		const bookFolder = findBookRootByPath(this.app, this.plugin, oldPath);
		if (bookFolder === null) return false;

		const foreshadowingFile = this.findForeshadowingFile(bookFolder);
		if (!foreshadowingFile || foreshadowingFile.path === file.path || foreshadowingFile.path === oldPath) {
			return false;
		}

		return this.writer.enqueue(async () => {
			if (this.destroyed) return false;
			const targetFile = this.findForeshadowingFile(bookFolder);
			if (!targetFile || targetFile.path === file.path) return false;

			const eligibleChapters = ChapterSorter.getAllChapters(this.app, this.plugin, bookFolder);
			const referenceIndex = ChapterSorter.createReferenceIndex(this.app, this.plugin, bookFolder, {
				eligibleChapters,
				sourcePath: targetFile.path
			});
			const oldBasenameLower = getBasenameFromMarkdownPath(oldPath).toLowerCase().trim();
			const hasOtherChapterWithOldBasename = eligibleChapters.some(
				ch => ch.path !== file.path && ch.basename.toLowerCase().trim() === oldBasenameLower
			);

			let updated = false;
			await this.app.vault.process(targetFile, (existing) => {
				const res = rewriteForeshadowingChapterLinks(existing, (rawLink) =>
					rewriteChapterLinkForRename(rawLink, file, oldPath, bookFolder, targetFile.path, {
						app: this.app,
						plugin: this.plugin,
						eligibleChapters,
						referenceIndex,
						useAlias: true,
						hasOtherChapterWithOldBasename
					})
				);
				if (!res.changed) return existing;
				updated = true;
				return res.content;
			});

			return updated;
		});
	}

	/**
	 * 获取伏笔文件路径（与来源文件同文件夹）
	 * 获取伏笔文件路径（新建时使用当前语言的文件名）
	 */
	getForeshadowingFilePath(sourceFile: TFile): string {
		const folder = findBookRoot(this.app, this.plugin, sourceFile);
		// 如果未找到任何语言的版本，使用用户设置或当前语言的默认文件名新建
		const expectedName = this.plugin.settings.foreshadowing?.fileName || getDefaultFileName('foreshadowingFileName');
		return normalizePath(folder ? `${folder}/${expectedName}.md` : `${expectedName}.md`);
	}

	/**
	 * 检查伏笔文件是否存在（支持多语言文件名查找）
	 */
	foreshadowingFileExists(sourceFile: TFile): boolean {
		const folder = findBookRoot(this.app, this.plugin, sourceFile);
		return !!this.findForeshadowingFile(folder);
	}

	/**
	 * 查找伏笔文件（支持多语言文件名 fallback）
	 */
	findForeshadowingFile(folderPath: string): TFile | null {
		const candidates = new Set<string>();
		candidates.add(this.plugin.settings.foreshadowing?.fileName || getDefaultFileName('foreshadowingFileName'));
		for (const name of getDefaultFileNameCandidates('foreshadowingFileName')) candidates.add(name);
		for (const fileName of candidates) {
			const path = normalizePath(folderPath ? `${folderPath}/${fileName}.md` : `${fileName}.md`);
			const file = this.app.vault.getAbstractFileByPath(path);
			if (file instanceof TFile) return file;
		}
		return null;
	}

	/**
	 * 按书籍文件夹路径创建或获取伏笔文件（供无正文规划场景直接创建）
	 */
	async ensureForeshadowingFileByFolder(folderPath: string): Promise<TFile> {
		const folder = folderPath === '/' ? '' : folderPath.replace(/^\/+|\/+$/g, '');
		const existing = this.findForeshadowingFile(folder);
		const expectedName = this.plugin.settings.foreshadowing?.fileName || getDefaultFileName('foreshadowingFileName');
		if (existing) {
			if (existing.name !== expectedName + '.md') {
				const newPath = normalizePath(folder ? `${folder}/${expectedName}.md` : `${expectedName}.md`);
				try { await this.app.fileManager.renameFile(existing, newPath); } catch (e) { console.warn('[ForeshadowingManager] 重命名伏笔文件失败:', e); }
			}
			const found = this.app.vault.getAbstractFileByPath(normalizePath(folder ? `${folder}/${expectedName}.md` : `${expectedName}.md`));
			return found instanceof TFile ? found : existing;
		}

		const path = normalizePath(folder ? `${folder}/${expectedName}.md` : `${expectedName}.md`);
		if (folder && !this.app.vault.getAbstractFileByPath(folder)) {
			await this.app.vault.createFolder(folder);
		}
		return await this.app.vault.create(path, '');
	}

	/**
	 * 创建伏笔文件（空文件，不添加标题）
	 * 如已有任何语言版本则直接返回
	 */
	async createForeshadowingFile(sourceFile: TFile): Promise<TFile> {
		const folder = findBookRoot(this.app, this.plugin, sourceFile);
		return this.ensureForeshadowingFileByFolder(folder);
	}

	/**
	 * 将伏笔条目格式化为 Markdown 字符串
	 */
	formatEntry(entry: ForeshadowingEntry): string {
		return ForeshadowingParser.formatEntry(entry);
	}

	private appendFormattedEntry(existingContent: string, formatted: string): string {
		const trimmedEnd = existingContent.trimEnd();
		if (!trimmedEnd) {
			return formatted;
		}
		const hasTrailingSeparator = /(?:^|\r?\n)---[ \t]*$/.test(trimmedEnd);
		const prefix = hasTrailingSeparator
			? `${trimmedEnd}\n\n`
			: `${trimmedEnd}\n\n---\n\n`;
		return prefix + formatted;
	}

	/**
	 * 将伏笔条目追加到伏笔文件末尾
	 */
	async appendEntry(targetFile: TFile, entry: ForeshadowingEntry): Promise<void> {
		const formatted = this.formatEntry(entry);
		await this.app.vault.process(targetFile, (existing) => {
			return this.appendFormattedEntry(existing, formatted);
		});
	}

	/**
	 * 在现有条目中查找相同说明的条目，返回其位置信息
	 * 用于判断是否需要合并
	 */
	private findEntryByDescription(content: string, description: string) {
		return ForeshadowingParser.findEntryByDescription(content, description);
	}

	/**
	 * 完整的标注伏笔流程：检查文件、必要时创建、追加条目
	 * 如果伏笔文件中已存在相同说明的条目，则将新引用追加到该条目（若原条目为「待埋设」则自动转为「未回收」）
	 * @returns 伏笔文件，供调用方决定是否打开
	 */
	async addForeshadowing(
		sourceFile: TFile,
		content: string,
		description: string,
		tags: string[],
		options?: {
			expectedRecovery?: ForeshadowingExpectedRecovery;
			important?: boolean;
		}
	): Promise<{ file: TFile; merged: boolean }> {
		return this.writer.enqueue(async () => {
			const folder = findBookRoot(this.app, this.plugin, sourceFile);
			const targetFile = await this.ensureForeshadowingFileByFolder(folder);

			const now = window.moment().format('YYYY-MM-DD HH:mm');
			const sourceLink = ChapterSorter.generateChapterLinktext(
				this.app,
				this.plugin,
				sourceFile,
				folder,
				{ sourcePath: targetFile.path, useAlias: true }
			);

			// 检查是否已存在相同说明的条目
			let merged = false;
			await this.app.vault.process(targetFile, (existingContent) => {
				const { found, startPos, endPos, matchedText } = this.findEntryByDescription(existingContent, description);

				if (found && startPos !== -1) {
					// 解析旧条目（无论是新旧格式，parseEntries 都能解析）
					const entries = this.parseEntries(matchedText);
					if (entries.length > 0) {
						const entry = entries[0];
						// 追加新引用内容
						entry.contents.push({
							source: sourceLink,
							time: now,
							text: content.trim()
						});
						// 若原条目处于「待埋设」规划状态，正文埋设后自动流转为「未回收」
						if (entry.status === ForeshadowingStatus.Planned) {
							entry.status = ForeshadowingStatus.Pending;
						}
						// 合并新增标签
						if (tags.length > 0) {
							entry.tags = [...new Set([...entry.tags, ...tags])];
						}
						// 若原条目尚未设定预计回收而本次传入了预计回收，则补充写入
						if (options?.expectedRecovery && !entry.expectedRecovery) {
							entry.expectedRecovery = options.expectedRecovery;
						}
						if (options?.important) {
							entry.important = true;
						}
						
						const formatted = ForeshadowingParser.formatParsedEntry(entry);
						merged = true;
						return existingContent.slice(0, startPos) + formatted + existingContent.slice(endPos);
					}
				}

				// 新建条目
				const entry: ForeshadowingEntry = {
					sourceFile: sourceLink,
					content: content.trim(),
					description,
					tags,
					status: ForeshadowingStatus.Pending,
					createdAt: now,
					expectedRecovery: options?.expectedRecovery,
					important: options?.important
				};
				
				const formatted = this.formatEntry(entry);
				return this.appendFormattedEntry(existingContent, formatted);
			});
			
			return { file: targetFile, merged };
		});
	}

	/**
	 * 在面板中直接新增规划伏笔（无正文出处，初始状态为「待埋设」）
	 */
	async addPlannedForeshadowing(
		folderPath: string,
		payload: {
			description: string;
			tags: string[];
			expectedRecovery?: ForeshadowingExpectedRecovery;
			important?: boolean;
		}
	): Promise<{ file: TFile; created: boolean }> {
		return this.writer.enqueue(async () => {
			const targetFile = await this.ensureForeshadowingFileByFolder(folderPath);
			const now = window.moment().format('YYYY-MM-DD HH:mm');
			const trimmedDesc = payload.description.trim();
			let created = false;

			await this.app.vault.process(targetFile, (existingContent) => {
				const existing = this.findEntryByDescription(existingContent, trimmedDesc);
				if (existing.found) {
					return existingContent;
				}
				const entry: ForeshadowingEntry = {
					sourceFile: '',
					content: '',
					description: trimmedDesc,
					tags: payload.tags,
					status: ForeshadowingStatus.Planned,
					createdAt: now,
					expectedRecovery: payload.expectedRecovery,
					important: payload.important
				};
				const formatted = this.formatEntry(entry);
				created = true;
				return this.appendFormattedEntry(existingContent, formatted);
			});

			return { file: targetFile, created };
		});
	}

	/**
	 * 编辑已有伏笔条目（支持修改说明、标签、状态、预计回收、重要标记及维护引用/回收记录）
	 */
	async updateForeshadowingEntry(
		targetFile: TFile,
		originalDescription: string,
		updates: {
			description: string;
			tags: string[];
			status: ForeshadowingStatus;
			expectedRecovery?: ForeshadowingExpectedRecovery;
			important?: boolean;
			contents?: ParsedForeshadowingEntry['contents'];
			recoveryLogs?: ParsedForeshadowingEntry['recoveryLogs'];
		}
	): Promise<{ success: boolean; conflict?: boolean }> {
		return this.writer.enqueue(async () => {
			let success = false;
			let conflict = false;
			const nextDesc = updates.description.trim();

			await this.app.vault.process(targetFile, (content) => {
				const foundOrigin = this.findEntryByDescription(content, originalDescription);
				if (!foundOrigin.found || foundOrigin.startPos === -1) return content;

				if (nextDesc !== originalDescription.trim()) {
					const dup = this.findEntryByDescription(content, nextDesc);
					if (dup.found && dup.startPos !== foundOrigin.startPos) {
						conflict = true;
						return content;
					}
				}

				const parsed = this.parseEntries(foundOrigin.matchedText);
				if (parsed.length === 0) return content;

				const entry = parsed[0];
				entry.description = nextDesc;
				entry.tags = updates.tags;
				entry.status = updates.status;
				entry.expectedRecovery = updates.expectedRecovery;
				if (updates.important !== undefined) {
					entry.important = updates.important;
				}
				if (updates.contents !== undefined) {
					entry.contents = updates.contents;
					if (entry.contents.length === 0) {
						entry.sourceFile = '';
					} else if (!entry.sourceFile) {
						entry.sourceFile = entry.contents[0].source;
					}
				}
				if (updates.recoveryLogs !== undefined) {
					entry.recoveryLogs = updates.recoveryLogs;
					if (entry.recoveryLogs.length === 0) {
						entry.recoveryFiles = undefined;
						entry.recoveredAts = undefined;
						entry.recoveryFile = undefined;
						entry.recoveredAt = undefined;
					}
				}

				const formatted = ForeshadowingParser.formatParsedEntry(entry);
				success = true;
				return content.slice(0, foundOrigin.startPos) + formatted + content.slice(foundOrigin.endPos);
			});

			return { success, conflict };
		});
	}

	/**
	 * 获取光标所在伏笔条目的信息（用于标记回收）
	 * 向上查找最近的 ## [[ 标题行
	 */
	getEntryAtCursor(editor: Editor, cursorLine: number): {
		sourceFile: string;
		createdAt: string;
		contentPreview: string;
		description: string;
	} | null {
		// 向上查找最近的 H2 标题
		let titleLine = -1;
		for (let i = cursorLine; i >= 0; i--) {
			const line = editor.getLine(i);
			if (/^## /.test(line)) {
				titleLine = i;
				break;
			}
		}
		if (titleLine === -1) return null;

		const titleText = editor.getLine(titleLine);
		let sourceFile = '';
		let createdAt = '';
		let description = '';

		// 提取来源文件名和时间戳
		const titleMatch = titleText.match(/^## \[\[(.+?)\]\](?:\s*-\s*(.+))?$/);
		if (titleMatch) {
			sourceFile = titleMatch[1];
			createdAt = titleMatch[2]?.trim() || '';
		} else {
			// 新格式，需要向下找第一条引用的来源标注
			for (let i = titleLine + 1; i < editor.lineCount(); i++) {
				const line = editor.getLine(i);
				if (line.startsWith('> [[')) {
					const sourceMatch = line.match(/^> \[\[(.+?)\]\](?:\s*-\s*(.+))?$/);
					if (sourceMatch) {
						sourceFile = sourceMatch[1];
						createdAt = sourceMatch[2]?.trim() || '';
						break;
					}
				}
				if (/^## /.test(line)) break;
			}
		}

		// 向下找第一个引用行作为内容预览
		let contentPreview = '';
		for (let i = titleLine + 1; i < editor.lineCount(); i++) {
			const line = editor.getLine(i);
			if (line.startsWith('> ')) {
				contentPreview = line.replace(/^> /, '');
				break;
			}
			if (/^## /.test(line)) break; // 到下一条了
		}

		if (!description && titleMatch) {
			for (let i = titleLine + 1; i < editor.lineCount(); i++) {
				const line = editor.getLine(i);
				const descMatch = line.match(/\*\*(?:说明|Description|.*?)\*\*：(.*)/);
				if (descMatch) {
					description = descMatch[1].trim();
					break;
				}
				if (/^## /.test(line)) break;
			}
		}
		return { sourceFile, createdAt, contentPreview, description };
	}

	async markAsPartiallyRecovered(
		targetFile: TFile,
		description: string,
		recoveryFile: string,
		note?: string,
		quote?: string
	): Promise<boolean> {
		return this.writer.enqueue(async () => {
			let found = false;
			const now = window.moment().format('YYYY-MM-DD HH:mm');

			await this.app.vault.process(targetFile, (content) => {
				const { found: isFound, startPos, endPos, matchedText } = this.findEntryByDescription(content, description);
				if (!isFound) return content;
				found = true;

				const entries = this.parseEntries(matchedText);
				if (entries.length === 0) return content;

				const entry = entries[0];
				entry.status = ForeshadowingStatus.PartiallyRecovered;
				if (!entry.recoveryLogs) entry.recoveryLogs = [];
				entry.recoveryLogs.push({
					stageType: 'stage',
					file: recoveryFile,
					time: now,
					note: note || undefined,
					quote: quote || undefined
				});

				const newText = ForeshadowingParser.formatParsedEntry(entry);

				return content.slice(0, startPos) + newText + content.slice(endPos);
			});

			return found;
		});
	}

	async markAsRecovered(
		targetFile: TFile,
		description: string,
		recoveryFiles: string[],
		note?: string,
		quote?: string
	): Promise<boolean> {
		return this.writer.enqueue(async () => {
			let found = false;
			const now = window.moment().format('YYYY-MM-DD HH:mm');

			await this.app.vault.process(targetFile, (content) => {
				const { found: isFound, startPos, endPos, matchedText } = this.findEntryByDescription(content, description);
				if (!isFound) return content;
				found = true;

				const entries = this.parseEntries(matchedText);
				if (entries.length === 0) return content;

				const entry = entries[0];
				entry.status = ForeshadowingStatus.Recovered;
				if (!entry.recoveryLogs) entry.recoveryLogs = [];

				recoveryFiles.forEach(file => {
					entry.recoveryLogs!.push({
						stageType: 'final',
						file,
						time: now,
						note: note || undefined,
						quote: quote || undefined
					});
				});

				const newText = ForeshadowingParser.formatParsedEntry(entry);

				return content.slice(0, startPos) + newText + content.slice(endPos);
			});

			return found;
		});
	}
	/**
	 * 将指定条目标记为已废弃
	 */
	async markAsDeprecated(
		targetFile: TFile,
		description: string
	): Promise<boolean> {
		return this.writer.enqueue(async () => {
			let found = false;
			await this.app.vault.process(targetFile, (content) => {
				const { found: isFound, startPos, endPos, matchedText } = this.findEntryByDescription(content, description);
				if (!isFound) return content;

				let newText = matchedText;
				const statusPattern = /(\*\*(?:状态|狀態|ステータス|Status)\*\*[：:])(待埋设|待埋設|設置予定|planned|Planned|未回收|未回収|pending|Pending|Unresolved|阶段回收中|階段回收中|段階的回収中|Resolution in Progress|Partially Recovered)/;
				if (statusPattern.test(newText)) {
					found = true;
					newText = newText.replace(statusPattern, (_match, p1: string) => {
						return `${p1}${getForeshadowingStatusText(ForeshadowingStatus.Deprecated)}`;
					});
				} else {
					return content;
				}

				return content.slice(0, startPos) + newText + content.slice(endPos);
			});
			return found;
		});
	}

	/**
	 * 将指定条目从已废弃恢复为待埋设（无正文出处）或未回收（已有正文出处）
	 */
	async markAsPending(
		targetFile: TFile,
		description: string
	): Promise<boolean> {
		return this.writer.enqueue(async () => {
			let found = false;
			await this.app.vault.process(targetFile, (content) => {
				const { found: isFound, startPos, endPos, matchedText } = this.findEntryByDescription(content, description);
				if (!isFound) return content;

				const parsed = this.parseEntries(matchedText);
				const hasSourceQuotes = parsed.length > 0 && (parsed[0].contents.length > 0 || Boolean(parsed[0].sourceFile));
				const restoreStatus = hasSourceQuotes ? ForeshadowingStatus.Pending : ForeshadowingStatus.Planned;

				let newText = matchedText;
				const statusPattern = /(\*\*(?:状态|狀態|ステータス|Status)\*\*[：:])(已废弃|已廢棄|破棄済み|deprecated|Deprecated|Abandoned)/;
				if (statusPattern.test(newText)) {
					found = true;
					newText = newText.replace(statusPattern, (_match, p1: string) => {
						return `${p1}${getForeshadowingStatusText(restoreStatus)}`;
					});
				} else {
					return content;
				}

				return content.slice(0, startPos) + newText + content.slice(endPos);
			});
			return found;
		});
	}

	/**
	 * 切换伏笔条目的重要状态
	 */
	async toggleImportance(
		targetFile: TFile,
		description: string
	): Promise<boolean> {
		return this.writer.enqueue(async () => {
			let newImportant = false;
			await this.app.vault.process(targetFile, (content) => {
				const { found, startPos, endPos, matchedText } = this.findEntryByDescription(content, description);
				if (!found || startPos === -1) return content;

				const entries = this.parseEntries(matchedText);
				if (entries.length === 0) return content;

				const entry = entries[0];
				entry.important = !entry.important;
				newImportant = Boolean(entry.important);

				const formatted = ForeshadowingParser.formatParsedEntry(entry);
				return content.slice(0, startPos) + formatted + content.slice(endPos);
			});
			return newImportant;
		});
	}

	/**
	 * 按精确记录身份设置伏笔条目重要状态（兼容新旧格式，仅修改重要标记，不重写无关元数据）
	 */
	async setEntryImportance(
		targetFile: TFile,
		important: boolean,
		expectedPath: string,
		expectedRaw: string
	): Promise<void> {
		const assertSource = (): void => {
			if (targetFile.path !== expectedPath || this.app.vault.getAbstractFileByPath(expectedPath) !== targetFile) {
				throw new Error('Foreshadowing source file no longer matches');
			}
		};

		return this.writer.enqueue(async () => {
			assertSource();
			await this.app.vault.process(targetFile, (content) => {
				assertSource();
				const spans = ForeshadowingParser.parseEntriesWithSpans(content);
				const matches = spans.filter(({ entry }) => entry.rawBlock && ForeshadowingParser.matchesRawBlockIgnoringImportance(entry.rawBlock, expectedRaw));
				if (matches.length !== 1) {
					throw new Error('Foreshadowing entry conflict');
				}
				const [targetSpan] = matches;
				const originalBlock = content.slice(targetSpan.startPos, targetSpan.endPos);
				const patchedBlock = ForeshadowingParser.patchBlockImportance(originalBlock, important);
				if (patchedBlock === originalBlock) return content;
				return content.slice(0, targetSpan.startPos) + patchedBlock + content.slice(targetSpan.endPos);
			});
		});
	}
	public ensureNormalizedTagFormat(file: TFile, content: string): void {
		if (this.normalizedTagFiles.has(file.path)) return;
		this.normalizedTagFiles.add(file.path);
		if (ForeshadowingParser.normalizeLegacyTagLines(content) === content) return;
		void this.writer.enqueue(async () => {
			if (typeof this.app.vault.process !== 'function') return;
			await this.app.vault.process(file, (current) => ForeshadowingParser.normalizeLegacyTagLines(current));
		}).catch(err => {
			this.normalizedTagFiles.delete(file.path);
			Logger.error('[ForeshadowingManager] 自动升级旧伏笔标签格式失败:', err);
		});
	}

	async getExistingTagsByFolder(folderPath: string): Promise<string[]> {
		const foreshadowFile = this.getForeshadowingFileByFolder(folderPath);
		if (!foreshadowFile) return [];
		const content = await this.app.vault.cachedRead(foreshadowFile);
		this.ensureNormalizedTagFormat(foreshadowFile, content);
		const entries = this.parseEntries(content);
		return [...new Set(entries.flatMap(e => e.tags))];
	}

	async getExistingTags(sourceFile: TFile): Promise<string[]> {
		const folder = findBookRoot(this.app, this.plugin, sourceFile) || '';
		return this.getExistingTagsByFolder(folder);
	}

	async getExistingDescriptionOptions(sourceFile: TFile): Promise<Array<{ description: string; status: ForeshadowingStatus }>> {
		const folder = findBookRoot(this.app, this.plugin, sourceFile) || '';
		const foreshadowFile = this.findForeshadowingFile(folder);
		if (!foreshadowFile) return [];
		const content = await this.app.vault.cachedRead(foreshadowFile);
		this.ensureNormalizedTagFormat(foreshadowFile, content);
		const entries = this.parseEntries(content);
		const options: Array<{ description: string; status: ForeshadowingStatus }> = [];
		const seen = new Set<string>();
		for (const entry of entries) {
			const desc = typeof entry.description === 'string' ? entry.description.trim() : '';
			if (desc && !seen.has(desc)) {
				seen.add(desc);
				options.push({ description: desc, status: entry.status });
			}
		}
		return options;
	}

	async getExistingDescriptions(sourceFile: TFile): Promise<string[]> {
		const options = await this.getExistingDescriptionOptions(sourceFile);
		return options.map(opt => opt.description);
	}

	async openForeshadowingFile(targetFile: TFile): Promise<void> {
		await this.app.workspace.getLeaf('tab').openFile(targetFile);
	}

	getForeshadowingFileByFolder(folderPath: string): TFile | null {
		return this.findForeshadowingFile(folderPath);
	}

	/**
	 * 解析伏笔文件内容为结构化数据
	 * 统一的解析逻辑，供 View 层调用
	 */
	parseEntries(content: string): ParsedForeshadowingEntry[] {
		return ForeshadowingParser.parseEntries(content);
	}

	/**
	 * 构建「章节路径 → 关联伏笔条目列表」映射表
	 *
	 * 将读取伏笔文件、解析条目、按章节路径安全匹配的三步逻辑统一封装，
	 * 避免在 WorkbenchView / ChapterOverviewView / ImmersiveChapterListView 中重复实现。
	 *
	 * @param folderPath 书籍根目录路径（根目录传 ''）
	 * @param files      需要匹配的章节文件列表
	 * @param vault      Obsidian Vault 实例，用于读取文件内容
	 */
	async buildChapterForeshadowingMap(
		folderPath: string,
		files: TFile[],
		vault: { cachedRead: (file: TFile) => Promise<string> }
	): Promise<Map<string, ParsedForeshadowingEntry[]>> {
		const map = new Map<string, ParsedForeshadowingEntry[]>();
		const fFile = this.findForeshadowingFile(folderPath);
		if (!fFile) return map;

		const content = await vault.cachedRead(fFile);
		this.ensureNormalizedTagFormat(fFile, content);
		const entries = this.parseEntries(content);
		const allChapters = ChapterSorter.getAllChapters(this.app, this.plugin, folderPath);
		const eligibleChapters = allChapters.length > 0 ? allChapters : files;
		const referenceIndex = ChapterSorter.createReferenceIndex(this.app, this.plugin, folderPath, {
			eligibleChapters,
			sourcePath: fFile.path
		});

		for (const entry of entries) {
			// 提取所有来源（可能跨多个章节）
			const targets: string[] = [];
			const sources = new Set<string>();
			if (entry.sourceFile) sources.add(entry.sourceFile);
			if (entry.contents) {
				entry.contents.forEach(c => {
					if (c.source) sources.add(c.source);
				});
			}

			if (entry.status === ForeshadowingStatus.Pending) {
				targets.push(...sources);
			} else if (entry.status === ForeshadowingStatus.PartiallyRecovered || entry.status === ForeshadowingStatus.Recovered) {
				targets.push(...sources);
				if (entry.recoveryLogs && entry.recoveryLogs.length > 0) {
					targets.push(...entry.recoveryLogs.map(l => l.file));
				} else {
					const recFiles = entry.recoveryFiles
						? [...entry.recoveryFiles]
						: (entry.recoveryFile ? [entry.recoveryFile] : []);
					targets.push(...recFiles);
				}
			}

			for (const target of targets) {
				if (!target) continue;
				const resolvedFile = referenceIndex.resolve(target);
				if (resolvedFile) {
					const list = map.get(resolvedFile.path) || [];
					if (!list.includes(entry)) {
						list.push(entry);
						map.set(resolvedFile.path, list);
					}
				}
			}
		}

		return map;
	}
}
