import type { App, TAbstractFile } from 'obsidian';
import { TFile, TFolder, type MarkdownView } from 'obsidian';
import type { WebNovelAssistantPlugin, SeriesLoreRenameResult } from '../types/plugin';
import { getDefaultFileName, getDefaultFileNameCandidates } from '../i18n/data-keys';
import { findBookRoot, getCandidateNames, isCandidateSubpath } from '../utils/path';
import { createFileTreePathComparator } from '../utils/fileTreeOrder';
import {
	SINGLE_LORE_FRONTMATTER_KEY,
	hasExplicitSingleLoreProperty,
	hasMeaningfulSingleLoreBody,
	isExplicitSingleFileLoreContent,
	isSingleFileLoreFrontmatter,
	parseFrontmatterRecordFromContent
} from '../utils/validation';
import { Logger } from '../utils/Logger';
import type {
	LoreEvolutionStage,
	LoreExitInfo,
	LoreRelationItem
} from './lore/LoreEvolutionModel';
import {
	LORE_FILE_INDEX_CACHE_LIMIT,
	cleanLoreHeading,
	collectExistingLoreTypes,
	hasLevel2HeadingOutsideFence,
	type CreateLoreEntryOptions,
	type IndexedLoreFile,
	type LoreCategoryOption,
	type LoreEntry,
	type LoreSnapshot,
	type UpdateLoreInput
} from './lore/types';
import {
	buildIndexedLoreFile,
	parseLoreFileEntries
} from './lore/LoreChunkParser';
import {
	ensureFolderRecursiveOp,
	getAvailableLoreCategoriesOp,
	getAvailableLoreFoldersOp,
	getEffectiveLoreFilesOp,
	renameAllSeriesLoreFoldersOp,
	validateLoreSaveDestinationOp,
	type LoreDirectoryContext
} from './lore/LoreDirectoryResolver';
import {
	createLoreEntryOp,
	deleteLoreEntryOp,
	getLoreContentOp,
	getLoreSnapshotOp,
	moveLoreItemOp,
	moveSingleFileLoreItemOp,
	toggleLoreEvolutionCardImportanceOp,
	toggleLoreImportanceOp,
	updateLoreContentOp,
	updateLoreEntryOp,
	updateScopedLoreRelationLinksOp,
	type LoreCrudContext
} from './lore/LoreCrudOperations';

export { cleanLoreHeading, collectExistingLoreTypes };
export type {
	CreateLoreEntryOptions,
	LoreCategoryOption,
	LoreEntry,
	LoreEvolutionStage,
	LoreExitInfo,
	LoreRelationItem,
	LoreSnapshot,
	UpdateLoreInput
};

/**
 * 设定管理器 (前身为角色管理器)
 * 负责解析和缓存各作品目录下 `loreFolderName` (例如 "设定") 文件夹中的设定文件。
 * 支持单文件模式以及字典大纲模式（按标题切分词条）。
 */
export class CharacterManager {
	private app: App;
	private plugin: WebNovelAssistantPlugin;

	// 例如： "小说A" -> "张三" -> { file: TFile, heading: '张三' }
	private characterCache: Map<string, Map<string, LoreEntry>> = new Map();

	private lowercaseKeyMap: Map<string, Map<string, string>> = new Map();

	// 增量贡献索引： "小说A" -> "小说A/设定/角色.md" -> [{ key: '张三', entry }, ...]
	private fileContributions: Map<string, Map<string, Array<{ key: string; entry: LoreEntry }>>> = new Map();

	// 文件路径到所属小说目录的快速反查映射："小说A/设定/角色.md" -> "小说A"
	private fileToBookMap: Map<string, string> = new Map();
	private bookToSeriesMap: Map<string, string> = new Map();
	private fileOrderCache: Map<string, LoreEntry[]> = new Map();
	private unmigratedSeriesLoreCandidates: Set<string> = new Set();
	private loreFileIndexCache: Map<string, IndexedLoreFile> = new Map();
	private loreFileIndexInFlight: Map<string, Promise<IndexedLoreFile>> = new Map();
	
	public cacheVersion: number = 0;
	private _initialized: boolean = false;
	private _eventsRegistered: boolean = false;
	private _initPromise: Promise<void> | null = null;
	private _destroyed: boolean = false;
	private rebuildGeneration: number = 0;
	private isRebuildingCache: boolean = false;
	private dirtyFilesDuringRebuild: Map<string, TFile | null> = new Map();
	private attemptedSingleLoreMigrations: Set<string> = new Set();
	private singleLoreMigrationQueue: Promise<void> = Promise.resolve();

	constructor(app: App, plugin: WebNovelAssistantPlugin) {
		this.app = app;
		this.plugin = plugin;
	}

	public ensureInitialized(): Promise<void> {
		if (this._initialized) return Promise.resolve();
		return this.initialize();
	}

	public destroy(): void {
		this._destroyed = true;
		this.attemptedSingleLoreMigrations.clear();
		this.characterCache.clear();
		this.lowercaseKeyMap.clear();
		this.fileContributions.clear();
		this.fileToBookMap.clear();
		this.bookToSeriesMap.clear();
		this.fileOrderCache.clear();
		this.unmigratedSeriesLoreCandidates.clear();
		this.loreFileIndexCache.clear();
		this.loreFileIndexInFlight.clear();
		this._initPromise = null;
		this._initialized = false;
	}

	public initialize(): Promise<void> {
		if (this._initialized) return Promise.resolve();
		if (this._initPromise) return this._initPromise;

		if (!this._eventsRegistered) {
			this._eventsRegistered = true;
			// 监听文件变化
			this.plugin.registerEvent(
				this.app.vault.on('create', (file) => this.handleFileChange(file, 'create'))
			);
			this.plugin.registerEvent(
				this.app.vault.on('delete', (file) => this.handleFileChange(file, 'delete'))
			);
			this.plugin.registerEvent(
				this.app.vault.on('rename', (file, oldPath) => {
					this.handleFileChange(file, 'rename', oldPath);
				})
			);
			this.plugin.registerEvent(
				this.app.metadataCache.on('changed', (file) => {
					this.handleFileChange(file, 'modify');
				})
			);
		}

		this._initPromise = (async () => {
			try {
				await this.rebuildCache();
				this._initialized = true;
			} finally {
				this._initPromise = null;
			}
		})();
		return this._initPromise;
	}

	/**
	 * 全量重建设定缓存
	 */
	public async rebuildCache(): Promise<void> {
		if (this.plugin.isUnloading) return;
		const gen = ++this.rebuildGeneration;
		this.isRebuildingCache = true;
		this.dirtyFilesDuringRebuild.clear();
		const newBookToSeriesMap = new Map<string, string>();

		try {
			const knownBooks = new Set<string>();
			if (this.plugin.settings.workspaceFolders) {
				for (const wf of this.plugin.settings.workspaceFolders) {
					const normWf = (!wf || wf === '/') ? '/' : wf.replace(/^\/+|\/+$/g, '');
					if (normWf) knownBooks.add(normWf);
				}
			}

			const candidateFolders: TFolder[] = [];
			const onFolder = (folder: TFolder) => {
				candidateFolders.push(folder);
			};

			const allMarkdownFiles: TFile[] = (this.plugin.settings.workspaceFolders && this.plugin.settings.workspaceFolders.length > 0)
				? this.plugin.getTrackedMarkdownFiles(true, onFolder)
				: this.plugin.getVaultMarkdownFiles(onFolder);

			if (this.plugin.homepageManager) {
				try {
					const folders = this.plugin.homepageManager.getNovelFolders(candidateFolders);
					for (const f of folders) {
						const normF = (!f.folderPath || f.folderPath === '/') ? '/' : f.folderPath.replace(/^\/+|\/+$/g, '');
						if (normF) knownBooks.add(normF);
					}
				} catch {
					// ignore
				}
			}

			const loreCandidates: Array<{ file: TFile; path: string; bookPath: string }> = [];
			const booksByParent = new Map<string, string | null>();
			for (const file of allMarkdownFiles) {
				try {
					const parentPath = file.parent?.path || '';
					let bookPath = booksByParent.get(parentPath);
					if (bookPath === undefined) {
						bookPath = this.getBookPathForFile(file);
						booksByParent.set(parentPath, bookPath);
					}
					if (!bookPath) continue;
					knownBooks.add(bookPath);
					if (this.isLorePath(bookPath, parentPath)) {
						loreCandidates.push({ file, path: file.path, bookPath });
					}
				} catch {
					// ignore
				}
			}

			const booksToLoad = Array.from(knownBooks);
			const seriesResults = await Promise.all(
				booksToLoad.map(async (bp) => ({ bp, series: await this.getNovelSeries(bp) }))
			);
			if (this.plugin.isUnloading || gen !== this.rebuildGeneration) return;
			for (const { bp, series } of seriesResults) {
				newBookToSeriesMap.set(bp, series);
			}

			if (this.unmigratedSeriesLoreCandidates.size > 0) {
				const loreCandidatesNames = this.getLoreCandidates();
				for (const unmigrated of [...this.unmigratedSeriesLoreCandidates]) {
					let stillExists = false;
					for (const bookPath of newBookToSeriesMap.keys()) {
						const norm = (!bookPath || bookPath === '/') ? '' : bookPath.replace(/^\/+|\/+$/g, '');
						for (const loreName of loreCandidatesNames) {
							const oldPath = norm ? `${norm}/${loreName}/${unmigrated}` : `${loreName}/${unmigrated}`;
							const folder = this.app.vault.getAbstractFileByPath(oldPath);
							if (folder instanceof TFolder && folder.children.length > 0) {
								stillExists = true;
								break;
							}
						}
						if (stillExists) break;
					}
					if (!stillExists) {
						this.unmigratedSeriesLoreCandidates.delete(unmigrated);
					}
				}
			}

			const BATCH_SIZE = 8;
			const newFileContributions = new Map<string, Map<string, Array<{ key: string; entry: LoreEntry }>>>();
			const newFileToBookMap = new Map<string, string>();

			for (let i = 0; i < loreCandidates.length; i += BATCH_SIZE) {
				if (this.plugin.isUnloading || gen !== this.rebuildGeneration) return;
				const batch = loreCandidates.slice(i, i + BATCH_SIZE);
				const results = await Promise.all(batch.map(async ({ file, path, bookPath }) => {
					if (file.path !== path) return null;
					try {
						const entries = await this.parseLoreFile(file);
						return { file, path, bookPath, entries };
					} catch (err) {
						console.error(`[CharacterManager] 解析设定文件 ${path} 失败:`, err);
						return null;
					}
				}));
				if (this.plugin.isUnloading || gen !== this.rebuildGeneration) return;
				for (const result of results) {
					if (!result || result.file.path !== result.path) continue;
					const { path, bookPath, entries } = result;
					let contributions = newFileContributions.get(bookPath);
					if (!contributions) {
						contributions = new Map();
						newFileContributions.set(bookPath, contributions);
					}
					contributions.set(path, entries);
					newFileToBookMap.set(path, bookPath);
				}
				if (i + BATCH_SIZE < loreCandidates.length) {
					await new Promise<void>(resolve => window.setTimeout(resolve, 0));
					if (this.plugin.isUnloading || gen !== this.rebuildGeneration) return;
				}
			}

			if (this.plugin.isUnloading || gen !== this.rebuildGeneration) return;

			this.bookToSeriesMap = newBookToSeriesMap;
			this.loreFileIndexCache.clear();
			this.fileContributions = newFileContributions;
			this.fileToBookMap = newFileToBookMap;

			this.recomputeEffectiveCaches(knownBooks);
			this.cacheVersion++;
			this.notifyCacheUpdated();

			if (this.dirtyFilesDuringRebuild.size > 0) {
				const pendingDirty = Array.from(this.dirtyFilesDuringRebuild.entries());
				this.dirtyFilesDuringRebuild.clear();
				this.isRebuildingCache = false;
				for (const [dirtyPath, dirtyFile] of pendingDirty) {
					if (this.plugin.isUnloading || gen !== this.rebuildGeneration) return;
					if (dirtyFile) {
						await this.updateFileCache(dirtyFile);
					} else {
						this.removeFileFromCache(dirtyPath);
					}
				}
			}
		} finally {
			if (gen === this.rebuildGeneration) {
				this.isRebuildingCache = false;
			}
		}
	}

	/**
	 * 刷新指定作品（或所有已知作品）的系列从属关系缓存
	 * 如果系列从属未发生变化，直接返回 false，避免重读设定文件和无谓触发更新
	 * 如果系列从属发生变化，更新 bookToSeriesMap 并基于现有的 fileContributions 重新计算生效设定缓存，触发一次通知
	 */
	public async refreshSeriesMembership(targetBooks?: string | string[]): Promise<boolean> {
		const booksToCheck = new Set<string>();
		if (targetBooks !== undefined) {
			const list = Array.isArray(targetBooks) ? targetBooks : [targetBooks];
			for (const b of list) {
				const norm = (!b || b === '/') ? '/' : b.replace(/^\/+|\/+$/g, '');
				if (norm) {
					booksToCheck.add(norm);
					const prefix = `${norm}/`;
					for (const known of this.bookToSeriesMap.keys()) {
						if (known.startsWith(prefix)) {
							booksToCheck.add(known);
						}
					}
				}
			}
		} else {
			for (const b of this.bookToSeriesMap.keys()) {
				const norm = (!b || b === '/') ? '/' : b.replace(/^\/+|\/+$/g, '');
				if (norm) booksToCheck.add(norm);
			}
			if (this.plugin.settings.workspaceFolders) {
				for (const wf of this.plugin.settings.workspaceFolders) {
					const normWf = (!wf || wf === '/') ? '/' : wf.replace(/^\/+|\/+$/g, '');
					if (normWf) booksToCheck.add(normWf);
				}
			}
			if (this.plugin.homepageManager) {
				try {
					const folders = this.plugin.homepageManager.getNovelFolders();
					for (const f of folders) {
						const normF = (!f.folderPath || f.folderPath === '/') ? '/' : f.folderPath.replace(/^\/+|\/+$/g, '');
						if (normF) booksToCheck.add(normF);
					}
				} catch {
					// ignore
				}
			}
		}

		let hasChanged = false;

		const freshSeriesList = await Promise.all(
			Array.from(booksToCheck).map(async (book) => ({
				book,
				freshSeries: await this.getNovelSeries(book)
			}))
		);
		if (this.plugin.isUnloading) return false;

		for (const { book, freshSeries } of freshSeriesList) {
			const normLookup = book === '/' ? '' : book;
			const oldSeries = this.bookToSeriesMap.get(book) ?? this.bookToSeriesMap.get(normLookup) ?? '';

			if (freshSeries !== oldSeries) {
				hasChanged = true;
				if (freshSeries) {
					this.bookToSeriesMap.set(book, freshSeries);
					if (normLookup) this.bookToSeriesMap.set(normLookup, freshSeries);
				} else {
					this.bookToSeriesMap.delete(book);
					if (normLookup) this.bookToSeriesMap.delete(normLookup);
				}
			}
		}

		if (hasChanged) {
			this.recomputeEffectiveCaches(booksToCheck);
			this.cacheVersion++;
			this.notifyCacheUpdated();
			return true;
		}

		return false;
	}

	/**
	 * 通知编辑器装饰器及工作台设定缓存已更新
	 */
	private notifyCacheUpdated(): void {
		try {
			this.app.workspace.iterateAllLeaves((leaf) => {
				const view = leaf.view;
				if (view && view.getViewType() === 'markdown') {
					const editor = (view as MarkdownView).editor;
					const editorView = (editor as unknown as { cm?: { dispatch: (tr: object) => void } })?.cm;
					if (editorView) {
						editorView.dispatch({});
					}
				}
			});
		} catch (err) {
			console.error('[CharacterManager] dispatch CM update 失败:', err);
		}

		try {
			this.app.workspace.trigger('webnovel-workbench-lore-updated');
		} catch (err) {
			console.error('[CharacterManager] trigger lore-updated 失败:', err);
		}
	}

	/**
	 * 从指定作品的文件贡献列表重新聚合内存索引
	 */
	private aggregateBookCache(_bookPath?: string): void {
		this.recomputeEffectiveCaches();
	}

	private getFileTreePathComparator(): (pathA: string, pathB: string) => number {
		return createFileTreePathComparator(this.app, {
			customSortOrder: this.plugin.settings?.customSortOrder,
			preferCustomSortOrder: this.plugin.settings?.enableSmartChapterSort === false
		});
	}

	public isExplicitSingleFileLore(file: TFile, content?: string): boolean {
		const fm = this.app?.metadataCache?.getFileCache?.(file)?.frontmatter;
		if (content !== undefined) {
			return isExplicitSingleFileLoreContent(content, fm);
		}
		return isSingleFileLoreFrontmatter(fm);
	}

	public isSingleFileLoreEntry(entry: LoreEntry): boolean {
		if (!entry?.file) return false;
		if (this.isExplicitSingleFileLore(entry.file)) return true;
		const cache = this.app?.metadataCache?.getFileCache?.(entry.file);
		return !(cache?.headings?.some(h => h.level === 2) ?? false);
	}

	private hasLevel2HeadingOutsideFence(content: string): boolean {
		return hasLevel2HeadingOutsideFence(content);
	}

	private scheduleLegacySingleLoreMigration(file: TFile): void {
		if (this._destroyed || this.plugin.isUnloading) return;
		if (!file?.path || this.attemptedSingleLoreMigrations.has(file.path)) return;
		if (typeof this.app?.fileManager?.processFrontMatter !== 'function') return;

		this.attemptedSingleLoreMigrations.add(file.path);
		this.singleLoreMigrationQueue = this.singleLoreMigrationQueue.then(async () => {
			if (this._destroyed || this.plugin.isUnloading) return;
			try {
				const latestContent = await this.app.vault.cachedRead(file);
				if (this._destroyed || this.plugin.isUnloading) return;
				const latestCache = this.app?.metadataCache?.getFileCache?.(file);
				const parsedFm = parseFrontmatterRecordFromContent(latestContent);
				if (hasExplicitSingleLoreProperty(latestCache?.frontmatter) || hasExplicitSingleLoreProperty(parsedFm)) {
					return;
				}
				if (this.hasLevel2HeadingOutsideFence(latestContent)) {
					return;
				}
				if (!hasMeaningfulSingleLoreBody(latestContent)) {
					return;
				}
				await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
					if (!hasExplicitSingleLoreProperty(fm)) {
						fm[SINGLE_LORE_FRONTMATTER_KEY] = true;
					}
				});
			} catch (err) {
				Logger.warn(`[CharacterManager] 自动补写 single-lore 属性失败 (${file.path}):`, err);
			}
		});
	}

	/**
	 * 重新计算所有作品的生效设定缓存（本地普通设定 → 本地系列设定 → 同系列其他作品系列设定，按文件树顺序与单文件内文档顺序）
	 */
	public recomputeEffectiveCaches(knownBooks?: Iterable<string>): void {
		const comparePaths = this.getFileTreePathComparator();
		const allBooks = new Set<string>();
		if (knownBooks) {
			for (const b of knownBooks) {
				const norm = (!b || b === '/') ? '/' : b.replace(/^\/+|\/+$/g, '');
				if (norm) allBooks.add(norm);
			}
		}
		for (const b of this.fileContributions.keys()) {
			const norm = (!b || b === '/') ? '/' : b.replace(/^\/+|\/+$/g, '');
			if (norm) allBooks.add(norm);
		}
		for (const b of this.bookToSeriesMap.keys()) {
			const norm = (!b || b === '/') ? '/' : b.replace(/^\/+|\/+$/g, '');
			if (norm) allBooks.add(norm);
		}

		// 构建 系列名称 -> 成员作品列表（按文件树顺序排序）
		const seriesMembersMap = new Map<string, string[]>();
		for (const book of allBooks) {
			const normLookup = book === '/' ? '' : book;
			const series = this.bookToSeriesMap.get(book) ?? this.bookToSeriesMap.get(normLookup) ?? '';
			if (series) {
				if (!seriesMembersMap.has(series)) {
					seriesMembersMap.set(series, []);
				}
				const list = seriesMembersMap.get(series)!;
				if (!list.includes(book)) {
					list.push(book);
				}
			}
		}

		// 对同系列所有成员按作品文件夹在文件树中的顺序排序
		for (const members of seriesMembersMap.values()) {
			members.sort(comparePaths);
		}

		const newCache = new Map<string, Map<string, LoreEntry>>();
		const newLowerMap = new Map<string, Map<string, string>>();
		const newFileOrderCache = new Map<string, LoreEntry[]>();

		for (const targetBook of allBooks) {
			const effectiveCache = new Map<string, LoreEntry>();
			const effectiveLower = new Map<string, string>();
			const effectiveOrder: LoreEntry[] = [];
			const seenHeadings = new Set<string>();

			// 优先级 1：当前作品自身的全部设定（本地普通设定 → 本地系列设定，各自按文件树顺序）
			const localFiles = this.fileContributions.get(targetBook) ?? (targetBook === '/' ? this.fileContributions.get('') : undefined);
			if (localFiles) {
				const localRegularPaths: string[] = [];
				const localSeriesPaths: string[] = [];
				for (const filePath of localFiles.keys()) {
					const parentPath = filePath.includes('/') ? filePath.substring(0, filePath.lastIndexOf('/')) : '';
					if (this.isSeriesLorePath(targetBook, parentPath)) {
						localSeriesPaths.push(filePath);
					} else {
						localRegularPaths.push(filePath);
					}
				}
				localRegularPaths.sort(comparePaths);
				localSeriesPaths.sort(comparePaths);
				const orderedLocalPaths = [...localRegularPaths, ...localSeriesPaths];

				for (const filePath of orderedLocalPaths) {
					const entries = localFiles.get(filePath) || [];
					for (const { key, entry } of entries) {
						const cleanedKey = cleanLoreHeading(key);
						if (cleanedKey) {
							if (!effectiveCache.has(cleanedKey)) {
								effectiveCache.set(cleanedKey, entry);
							}
							const lower = cleanedKey.toLowerCase();
							if (!effectiveLower.has(lower)) {
								effectiveLower.set(lower, cleanedKey);
							}
							if (!seenHeadings.has(entry.heading)) {
								seenHeadings.add(entry.heading);
								effectiveOrder.push(entry);
							}
						}
					}
				}
			}

			// 优先级 2：同系列其他成员作品的公共系列设定（作品与文件均按文件树顺序，绝不合并冲突，绝不共享私有）
			const normLookup = targetBook === '/' ? '' : targetBook;
			const targetSeries = this.bookToSeriesMap.get(targetBook) ?? this.bookToSeriesMap.get(normLookup) ?? '';
			if (targetSeries) {
				const members = seriesMembersMap.get(targetSeries) || [];
				for (const siblingBook of members) {
					if (siblingBook === targetBook) continue;

					const siblingFiles = this.fileContributions.get(siblingBook) ?? (siblingBook === '/' ? this.fileContributions.get('') : undefined);
					if (!siblingFiles) continue;

					// 严格校验：只有在 siblingBook 的公共系列设定子文件夹内的文件才会被借用共享，并按文件树顺序排列
					const sortedFilePaths = Array.from(siblingFiles.keys())
						.filter(filePath => {
							const parentPath = filePath.includes('/') ? filePath.substring(0, filePath.lastIndexOf('/')) : '';
							return this.isSeriesLorePath(siblingBook, parentPath);
						})
						.sort(comparePaths);

					for (const filePath of sortedFilePaths) {
						const entries = siblingFiles.get(filePath) || [];
						for (const { key, entry } of entries) {
							const cleanedKey = cleanLoreHeading(key);
							if (!cleanedKey) continue;

							// 冲突处理：若已有更高优先级的本地条目或更靠前的同系列成员条目，保留现有，绝不静默合并
							if (!effectiveCache.has(cleanedKey)) {
								effectiveCache.set(cleanedKey, entry);
							}
							const lower = cleanedKey.toLowerCase();
							if (!effectiveLower.has(lower)) {
								effectiveLower.set(lower, cleanedKey);
							}
							if (!seenHeadings.has(entry.heading)) {
								seenHeadings.add(entry.heading);
								effectiveOrder.push(entry);
							}
						}
					}
				}
			}

			if (effectiveCache.size > 0) {
				newCache.set(targetBook, effectiveCache);
				newLowerMap.set(targetBook, effectiveLower);
				newFileOrderCache.set(targetBook, effectiveOrder);
			}
		}

		this.characterCache = newCache;
		this.lowercaseKeyMap = newLowerMap;
		this.fileOrderCache = newFileOrderCache;
	}

	/**
	 * 当文件树顺序发生变化（如拖拽排序、file-explorer 就绪、重命名/删除清理 customSortOrder）时重算缓存。
	 * 仅在至少一本书的设定顺序实际变化时递增 cacheVersion 并触发看板刷新事件。
	 */
	public refreshFileTreeOrder(): boolean {
		if (this.fileContributions.size === 0) return false;

		const buildOrderSignature = (): Map<string, string> => {
			const sigs = new Map<string, string>();
			for (const [bookPath, entries] of this.fileOrderCache.entries()) {
				sigs.set(bookPath, entries.map(e => `${e.file.path}\0${e.heading}`).join('\n'));
			}
			return sigs;
		};

		const before = buildOrderSignature();
		this.recomputeEffectiveCaches();
		const after = buildOrderSignature();

		let changed = before.size !== after.size;
		if (!changed) {
			for (const [bookPath, sig] of after.entries()) {
				if (before.get(bookPath) !== sig) {
					changed = true;
					break;
				}
			}
		}

		if (!changed) return false;

		this.cacheVersion++;
		try {
			this.app.workspace.trigger('webnovel-workbench-lore-updated');
		} catch (err) {
			console.error('[CharacterManager] trigger lore-updated 失败:', err);
		}
		return true;
	}

	/**
	 * 增量更新单个设定文件的缓存条目
	 */
	public async updateFileCache(file: TFile): Promise<boolean> {
		this.loreFileIndexCache.delete(file.path);
		if (file.extension !== 'md') return false;
		if (this.isRebuildingCache) {
			this.dirtyFilesDuringRebuild.set(file.path, file);
		}

		const parentPath = file.parent?.path || '';
		const bookPath = this.getBookPathForFile(file);
		const isLore = Boolean(bookPath && this.isLorePath(bookPath, parentPath));

		const oldBookPath = this.fileToBookMap.get(file.path);

		if (!isLore) {
			// 如果该文件原本在设定缓存中，但现在已被移出或不再是有效设定，则移除其旧贡献
			if (oldBookPath) {
				const bookFiles = this.fileContributions.get(oldBookPath);
				if (bookFiles && bookFiles.has(file.path)) {
					bookFiles.delete(file.path);
					if (bookFiles.size === 0) {
						this.fileContributions.delete(oldBookPath);
					}
					this.fileToBookMap.delete(file.path);
					this.aggregateBookCache(oldBookPath);
					this.cacheVersion++;
					this.notifyCacheUpdated();
					return true;
				}
			}
			return false;
		}

		// 是有效设定文件，仅读取和解析该单个文件
		const entries = await this.parseLoreFile(file);

		// 如果之前归属在其他作品下，先从旧作品清理
		if (oldBookPath && oldBookPath !== bookPath) {
			const oldBookFiles = this.fileContributions.get(oldBookPath);
			if (oldBookFiles) {
				oldBookFiles.delete(file.path);
				if (oldBookFiles.size === 0) {
					this.fileContributions.delete(oldBookPath);
				}
				this.aggregateBookCache(oldBookPath);
			}
		}

		const normBook = (!bookPath || bookPath === "/") ? "/" : bookPath.replace(/^\/+|\/+$/g, "");
		if (!this.bookToSeriesMap.has(normBook)) {
			const series = await this.getNovelSeries(normBook);
			this.bookToSeriesMap.set(normBook, series);
		}

		if (!this.fileContributions.has(bookPath!)) {
			this.fileContributions.set(bookPath!, new Map());
		}
		this.fileContributions.get(bookPath!)!.set(file.path, entries);
		this.fileToBookMap.set(file.path, bookPath!);

		this.aggregateBookCache(bookPath!);
		this.cacheVersion++;
		this.notifyCacheUpdated();
		return true;
	}

	/**
	 * 从缓存中移除指定路径设定文件的全部贡献条目
	 */
	public removeFileFromCache(filePath: string): boolean {
		this.loreFileIndexCache.delete(filePath);
		if (this.isRebuildingCache) {
			this.dirtyFilesDuringRebuild.set(filePath, null);
		}
		const bookPath = this.fileToBookMap.get(filePath);
		if (!bookPath) {
			// 兜底：如果 fileToBookMap 未命中，遍历所有作品查找
			for (const [bp, bookFiles] of this.fileContributions.entries()) {
				if (bookFiles.has(filePath)) {
					bookFiles.delete(filePath);
					if (bookFiles.size === 0) {
						this.fileContributions.delete(bp);
					}
					this.aggregateBookCache(bp);
					this.cacheVersion++;
					this.notifyCacheUpdated();
					return true;
				}
			}
			return false;
		}

		const bookFiles = this.fileContributions.get(bookPath);
		if (bookFiles && bookFiles.has(filePath)) {
			bookFiles.delete(filePath);
			if (bookFiles.size === 0) {
				this.fileContributions.delete(bookPath);
			}
			this.fileToBookMap.delete(filePath);
			this.aggregateBookCache(bookPath);
			this.cacheVersion++;
			this.notifyCacheUpdated();
			return true;
		}

		return false;
	}

	/**
	 * 处理文件重命名/移动事件
	 */
	public async handleFileRename(file: TAbstractFile, oldPath: string): Promise<boolean> {
		if (file instanceof TFile) {
			this.loreFileIndexCache.delete(oldPath);
			this.loreFileIndexCache.delete(file.path);
			if (this.isRebuildingCache) {
				this.dirtyFilesDuringRebuild.set(oldPath, null);
				this.dirtyFilesDuringRebuild.set(file.path, file);
			}
			let oldRemoved = false;

			// 1. 清理旧路径的贡献
			const oldBookPath = this.fileToBookMap.get(oldPath);
			if (oldBookPath) {
				const oldBookFiles = this.fileContributions.get(oldBookPath);
				if (oldBookFiles && oldBookFiles.has(oldPath)) {
					oldBookFiles.delete(oldPath);
					if (oldBookFiles.size === 0) {
						this.fileContributions.delete(oldBookPath);
					}
					this.fileToBookMap.delete(oldPath);
					this.aggregateBookCache(oldBookPath);
					oldRemoved = true;
				}
			}

			// 2. 如果新路径是有效设定文件，解析并添加新贡献
			let newAdded = false;
			let parseError: Error | null = null;

			if (file.extension === 'md') {
				const parentPath = file.parent?.path || '';
				const newBookPath = this.getBookPathForFile(file);
				if (newBookPath && this.isLorePath(newBookPath, parentPath)) {
					try {
						const entries = await this.parseLoreFile(file);
						if (!this.fileContributions.has(newBookPath)) {
							this.fileContributions.set(newBookPath, new Map());
						}
						this.fileContributions.get(newBookPath)!.set(file.path, entries);
						this.fileToBookMap.set(file.path, newBookPath);
						this.aggregateBookCache(newBookPath);
						newAdded = true;
					} catch (err) {
						parseError = err instanceof Error ? err : new Error(String(err));
					}
				}
			}

			if (oldRemoved || newAdded) {
				this.cacheVersion++;
				this.notifyCacheUpdated();
			}

			if (parseError) {
				throw parseError;
			}

			return oldRemoved || newAdded;
		} else if (file instanceof TFolder) {
			// 文件夹重命名可能影响其内部全部设定文件，安全回退到防抖全量重构
			this.triggerDebouncedRebuild();
			return true;
		}
		return false;
	}

	/**
	 * 处理文件删除事件
	 */
	public handleFileDelete(file: TAbstractFile): boolean {
		if (file instanceof TFile) {
			return this.removeFileFromCache(file.path);
		} else if (file instanceof TFolder) {
			// 文件夹删除可能影响其内部全部设定文件，安全回退到防抖全量重构
			this.triggerDebouncedRebuild();
			return true;
		}
		return false;
	}

	/**
	 * 触发防抖全量重构（用于文件夹重命名/删除等 Obsidian 语义无法精准窄化的场景）
	 */
	public triggerDebouncedRebuild(): void {
		const runRebuild = () => {
			void (async () => {
				try {
					await this.rebuildCache();
					this.app.workspace.updateOptions();
				} catch (e) {
					console.error('[CharacterManager] 文件夹变更重构设定缓存失败:', e);
				}
			})();
		};

		if (this.plugin.adaptiveDebounceManager) {
			this.plugin.adaptiveDebounceManager.debounceFixed('rebuild-character-cache', runRebuild, 500);
		} else {
			runRebuild();
		}
	}

	/**
	 * 检查路径是否在设定文件夹内（支持多语言文件夹名）
	 */
	public getLoreCandidates(): Set<string> {
		return getCandidateNames(this.plugin.settings.loreFolderName, 'loreFolderName');
	}

	/**
	 * 检查路径是否在设定文件夹或其任意嵌套子文件夹内（支持多语言文件夹名）
	 */
	public isLorePath(bookPath: string, parentPath: string): boolean {
		return isCandidateSubpath(bookPath, parentPath, this.getLoreCandidates());
	}

	/**
	 * 获取同系列公共设定子文件夹的所有候选名称集合（包含用户配置名称与多语言默认/历史名称）
	 */
	public getSeriesLoreCandidates(): Set<string> {
		const configured = this.plugin.settings.seriesLoreFolderName?.trim();
		const defaultName = getDefaultFileName("seriesLoreFolderName");
		const defaultCandidates = getDefaultFileNameCandidates("seriesLoreFolderName");

		const candidates = new Set<string>();
		if (configured) {
			candidates.add(configured);
			// 仅当用户配置名称属于默认多语言名称之一时，才回退多语言 legacy 候选；
			// 一旦用户显式修改为自定义名称，不应再意外将无关的旧“系列”子目录永久当做系列设定暴露
			if (defaultCandidates.includes(configured)) {
				for (const cand of defaultCandidates) {
					if (cand) candidates.add(cand);
				}
			}
		} else {
			candidates.add(defaultName);
			for (const cand of defaultCandidates) {
				if (cand) candidates.add(cand);
			}
		}
		for (const cand of this.unmigratedSeriesLoreCandidates) {
			if (cand) candidates.add(cand);
		}

		return candidates;
	}

	/**
	 * 检查路径是否在指定作品的公共系列设定子文件夹（或其任意嵌套子文件夹）内
	 */
	public isSeriesLorePath(bookPath: string, parentPath: string): boolean {
		const normBook = (bookPath === "/" || bookPath === "") ? "" : bookPath.replace(/^\/+|\/+$/g, "");
		const normParent = parentPath.replace(/^\/+|\/+$/g, "");
		const loreCandidates = this.getLoreCandidates();
		const seriesCandidates = this.getSeriesLoreCandidates();

		for (const loreName of loreCandidates) {
			if (!loreName) continue;
			for (const seriesName of seriesCandidates) {
			if (!seriesName) continue;
				const expectedRoot = normBook
					? `${normBook}/${loreName}/${seriesName}`
					: `${loreName}/${seriesName}`;
				if (normParent === expectedRoot || normParent.startsWith(`${expectedRoot}/`)) {
					return true;
				}
			}
		}
		return false;
	}

	/**
	 * 查找并返回指定作品路径下的所有公共系列设定子文件夹（按优先级顺序返回）
	 */
	public findSeriesLoreFolders(bookPath: string): TFolder[] {
		const loreCandidates = this.getLoreCandidates();
		const seriesCandidates = this.getSeriesLoreCandidates();
		const norm = (!bookPath || bookPath === "/") ? "" : bookPath.replace(/^\/+|\/+$/g, "");
		const results: TFolder[] = [];
		const seenPaths = new Set<string>();

		for (const loreName of loreCandidates) {
			for (const seriesName of seriesCandidates) {
				const seriesPath = norm ? `${norm}/${loreName}/${seriesName}` : `${loreName}/${seriesName}`;
				const folder = this.app.vault.getAbstractFileByPath(seriesPath);
				if (folder instanceof TFolder && !seenPaths.has(folder.path)) {
					seenPaths.add(folder.path);
					results.push(folder);
				}
			}
		}
		return results;
	}

	/**
	 * 获取指定作品所属的系列名称（若未设置或未收录则返回空字符串）
	 */
	public async getNovelSeries(bookPath: string): Promise<string> {
		const norm = (!bookPath || bookPath === "/") ? "" : bookPath.replace(/^\/+|\/+$/g, "");
		if (this.plugin.homepageManager) {
			try {
				const meta = await this.plugin.homepageManager.getNovelMetadata(norm);
				if (meta?.series && typeof meta.series === "string") {
					return meta.series.trim();
				}
			} catch {
				// ignore
			}
		}
		return "";
	}

	/**
	 * 获取当前作品可供录入设定的所有分类选项列表
	 * 包含当前作品的本地全部设定分类，以及同系列成员作品的公共系列设定分类
	 * 当遇到重名时，为选项添加来源作品身份标注
	 */
	private getDirectoryContext(): LoreDirectoryContext {
		return {
			app: this.app,
			plugin: this.plugin,
			bookToSeriesMap: this.bookToSeriesMap,
			fileContributions: this.fileContributions,
			unmigratedSeriesLoreCandidates: this.unmigratedSeriesLoreCandidates,
			isExplicitSingleFileLore: (file, content) => this.isExplicitSingleFileLore(file, content),
			isLorePath: (bookPath, parentPath) => this.isLorePath(bookPath, parentPath),
			isSeriesLorePath: (bookPath, parentPath) => this.isSeriesLorePath(bookPath, parentPath),
			findLoreFolder: (bookPath) => this.findLoreFolder(bookPath),
			findSeriesLoreFolders: (bookPath) => this.findSeriesLoreFolders(bookPath),
			getNovelSeries: (bookPath) => this.getNovelSeries(bookPath),
			getBookPathForFile: (file) => this.getBookPathForFile(file),
			getLoreFiles: (bookPath) => this.getLoreFiles(bookPath),
			getLoreEntriesInFileOrder: (bookPath) => this.getLoreEntriesInFileOrder(bookPath)
		};
	}

	private getCrudContext(): LoreCrudContext {
		return {
			app: this.app,
			plugin: this.plugin,
			isExplicitSingleFileLore: (file, content) => this.isExplicitSingleFileLore(file, content),
			isSingleFileLoreEntry: (entry) => this.isSingleFileLoreEntry(entry),
			isBorrowedLoreEntry: (entry, contextBookPath) => this.isBorrowedLoreEntry(entry, contextBookPath),
			getBookPathForFile: (file) => this.getBookPathForFile(file),
			getIndexedLoreFile: (file) => this.getIndexedLoreFile(file),
			invalidateFileIndex: (filePath) => { this.loreFileIndexCache.delete(filePath); },
			getCharacterFile: (bookPath, name) => this.getCharacterFile(bookPath, name),
			getLoreFiles: (bookPath) => this.getLoreFiles(bookPath),
			findLoreFolder: (bookPath) => this.findLoreFolder(bookPath),
			validateLoreSaveDestination: (bookPath, targetFilePath) => this.validateLoreSaveDestination(bookPath, targetFilePath),
			ensureFolderRecursive: (folderPath) => ensureFolderRecursiveOp(this.app, folderPath),
			getFileTreePathComparator: () => this.getFileTreePathComparator(),
			refreshFileTreeOrder: () => this.refreshFileTreeOrder(),
			rebuildCache: () => this.rebuildCache(),
			bumpCacheAndNotify: () => {
				this.cacheVersion++;
				this.notifyCacheUpdated();
			}
		};
	}

	public async getAvailableLoreCategories(bookPath: string): Promise<LoreCategoryOption[]> {
		return getAvailableLoreCategoriesOp(this.getDirectoryContext(), bookPath);
	}

	public async getAvailableLoreFolders(bookPath: string): Promise<LoreCategoryOption[]> {
		return getAvailableLoreFoldersOp(this.getDirectoryContext(), bookPath);
	}

	public async validateLoreSaveDestination(
		bookPath: string,
		targetFilePath: string
	): Promise<{ valid: boolean; reason?: string }> {
		return validateLoreSaveDestinationOp(this.getDirectoryContext(), bookPath, targetFilePath);
	}

	public handleFileChange(file: TAbstractFile, eventType: 'create' | 'modify' | 'delete' | 'rename' = 'modify', oldPath?: string): void {
		if (file instanceof TFile) {
			if (eventType === 'delete') {
				this.handleFileDelete(file);
				return;
			}
			if (eventType === 'rename' && oldPath) {
				const runRename = () => {
					void (async () => {
						try {
							await this.handleFileRename(file, oldPath);
						} catch (e) {
							console.error(`[CharacterManager] 重命名处理设定文件 ${file.path} 失败:`, e);
						}
					})();
				};
				if (this.plugin.adaptiveDebounceManager) {
					this.plugin.adaptiveDebounceManager.debounceFixed(`lore-rename-${file.path}`, runRename, 300);
				} else {
					runRename();
				}
				return;
			}

			// create 或 modify
			if (file.extension !== 'md') return;

			const parentPath = file.parent?.path || '';
			const candidates = this.getLoreCandidates();
			let hasCandidate = false;
			for (const candidate of candidates) {
				if (parentPath.includes(candidate)) {
					hasCandidate = true;
					break;
				}
			}
			// 如果路径中既没有 candidate，此前也未曾被收录为设定文件，则直接跳过
			if (!hasCandidate && !this.fileToBookMap.has(file.path)) {
				return;
			}

			const runUpdate = () => {
				void (async () => {
					try {
						await this.updateFileCache(file);
					} catch (e) {
						console.error(`[CharacterManager] 增量更新设定文件 ${file.path} 失败:`, e);
					}
				})();
			};

			if (this.plugin.adaptiveDebounceManager) {
				this.plugin.adaptiveDebounceManager.debounceFixed(`lore-update-${file.path}`, runUpdate, 300);
			} else {
				runUpdate();
			}
		} else if (file instanceof TFolder) {
			// [BUGFIX] 新建文件夹时不要无脑重构缓存并触发全局 updateOptions()
			// 因为 updateOptions() 会强制文件树重新 sort，从而打断用户的重命名操作！
			if (eventType === 'create') return;

			this.triggerDebouncedRebuild();
		}
	}

	private getBookCache(bookPath: string): Map<string, LoreEntry> | undefined {
		const norm = (!bookPath || bookPath === '/') ? '/' : bookPath.replace(/^\/+|\/+$/g, '');
		return norm === '/'
			? this.characterCache.get('/') ?? this.characterCache.get('')
			: this.characterCache.get(norm);
	}

	private getLowerMap(bookPath: string): Map<string, string> | undefined {
		const norm = (!bookPath || bookPath === '/') ? '/' : bookPath.replace(/^\/+|\/+$/g, '');
		return norm === '/'
			? this.lowercaseKeyMap.get('/') ?? this.lowercaseKeyMap.get('')
			: this.lowercaseKeyMap.get(norm);
	}

	public getCharactersForBook(bookPath: string): string[] {
		const bookCache = this.getBookCache(bookPath);
		if (!bookCache) return [];
		// 按照长度降序排序，避免 "张三" 和 "张三丰" 匹配时被 "张三" 抢占
		return Array.from(bookCache.keys()).sort((a, b) => b.length - a.length);
	}

	private sortBookEntriesByFileTree(normBook: string, entries: readonly LoreEntry[]): LoreEntry[] {
		if (entries.length <= 1) return [...entries];
		const comparePaths = this.getFileTreePathComparator();
		const decorated = entries.map((entry, idx) => {
			const filePath = entry.file.path;
			const rawEntryBook = this.fileToBookMap.get(filePath) ?? this.getBookPathForFile(entry.file);
			const normEntryBook = (!rawEntryBook || rawEntryBook === '/') ? '/' : rawEntryBook.replace(/^\/+|\/+$/g, '');
			const parentPath = filePath.includes('/') ? filePath.substring(0, filePath.lastIndexOf('/')) : '';
			const bucket = normEntryBook !== normBook
				? 2
				: (this.isSeriesLorePath(normBook, parentPath) ? 1 : 0);
			return { entry, idx, bucket, normEntryBook, filePath };
		});

		decorated.sort((a, b) => {
			if (a.bucket !== b.bucket) return a.bucket - b.bucket;
			if (a.bucket === 2 && a.normEntryBook !== b.normEntryBook) {
				const bookCmp = comparePaths(a.normEntryBook, b.normEntryBook);
				if (bookCmp !== 0) return bookCmp;
			}
			if (a.filePath !== b.filePath) {
				const fileCmp = comparePaths(a.filePath, b.filePath);
				if (fileCmp !== 0) return fileCmp;
			}
			return a.idx - b.idx;
		});

		return decorated.map(item => item.entry);
	}

	/**
	 * 获取指定作品（bookPath）下的所有设定条目：
	 * 本地普通设定 → 本地系列设定 → 同系列其他作品系列设定（按文件树顺序），单文件内部保持严格的文件书写顺序。
	 */
	public getLoreEntriesInFileOrder(bookPath: string): LoreEntry[] {
		const norm = (!bookPath || bookPath === "/") ? "/" : bookPath.replace(/^\/+|\/+$/g, "");
		const cached = this.fileOrderCache.get(norm) ?? (norm === "/" ? this.fileOrderCache.get("") : undefined);
		if (cached) {
			return this.sortBookEntriesByFileTree(norm, cached);
		}

		const bookCache = this.getBookCache(bookPath);
		if (!bookCache) return [];

		const entries: LoreEntry[] = [];
		const seen = new Set<string>();

		for (const entry of bookCache.values()) {
			if (!seen.has(entry.heading)) {
				seen.add(entry.heading);
				entries.push(entry);
			}
		}

		return this.sortBookEntriesByFileTree(norm, entries);
	}

	/**
	 * 获取指定作品下，指定设定名对应的缓存条目
	 */
	public getCharacterFile(bookPath: string, characterName: string): LoreEntry | null {
		const bookCache = this.getBookCache(bookPath);
		if (!bookCache) return null;
		
		const entry = bookCache.get(characterName);
		if (entry) return entry;
		
		// Fallback: 忽略大小写查找 (O(1))
		const lowerMap = this.getLowerMap(bookPath);
		if (lowerMap) {
			const originalKey = lowerMap.get(characterName.toLowerCase());
			if (originalKey) {
				return bookCache.get(originalKey) || null;
			}
		}
		
		return null;
	}

	public async moveLoreItem(fromEntry: LoreEntry, toEntry: LoreEntry, insertAfter: boolean): Promise<boolean> {
		return moveLoreItemOp(this.getCrudContext(), fromEntry, toEntry, insertAfter);
	}

	public async moveSingleFileLoreItem(
		fromEntry: LoreEntry,
		toEntry: LoreEntry,
		insertAfter: boolean
	): Promise<boolean> {
		return moveSingleFileLoreItemOp(this.getCrudContext(), fromEntry, toEntry, insertAfter);
	}

	public async getLoreContent(entry: LoreEntry): Promise<string> {
		return getLoreContentOp(this.getCrudContext(), entry);
	}

	public async updateLoreContent(entry: LoreEntry, newContent: string): Promise<boolean> {
		return updateLoreContentOp(this.getCrudContext(), entry, newContent);
	}

	public async toggleLoreImportance(entry: LoreEntry): Promise<boolean> {
		return toggleLoreImportanceOp(this.getCrudContext(), entry);
	}

	public getBookPathForFile(file: TFile | null): string | null {
		if (!file) return null;
		
		const root = findBookRoot(this.app, this.plugin, file);
		return root === '' ? '/' : root;
	}

	/**
	 * 解析单个设定文件中的标题与别名（支持多词条大纲模式与单文件词条模式）
	 */
	private async parseLoreFile(file: TFile): Promise<Array<{ key: string; entry: LoreEntry }>> {
		const content = await this.app.vault.cachedRead(file);
		const isExplicitSingle = this.isExplicitSingleFileLore(file, content);
		return parseLoreFileEntries(this.app, file, content, isExplicitSingle, (candidate) => {
			this.scheduleLegacySingleLoreMigration(candidate);
		});
	}

	public getLoreFiles(bookPath: string): TFile[] {
		const loreFolder = this.findLoreFolder(bookPath);
		if (!loreFolder) return [];

		const results: TFile[] = [];
		const collect = (folder: TFolder) => {
			for (const child of folder.children) {
				if (child instanceof TFile && child.extension === 'md') {
					results.push(child);
				} else if (child instanceof TFolder) {
					collect(child);
				}
			}
		};
		collect(loreFolder);
		return results;
	}

	/**
	 * 查找并返回书籍路径下的设定文件夹（支持多语言候选文件夹名）
	 */
	public findLoreFolder(bookPath: string): TFolder | null {
		const candidates = this.getLoreCandidates();
		const norm = (!bookPath || bookPath === '/') ? '' : bookPath.replace(/^\/+|\/+$/g, '');
		for (const loreFolderName of candidates) {
			const lorePath = norm ? `${norm}/${loreFolderName}` : loreFolderName;
			const folder = this.app.vault.getAbstractFileByPath(lorePath);
			if (folder instanceof TFolder) return folder;
		}
		return null;
	}

	/**
	 * 获取指定作品的全部有效设定文件列表（包含本地全部设定文件 + 同系列其他成员借用的公共系列设定文件）
	 */
	public getEffectiveLoreFiles(bookPath: string): TFile[] {
		return getEffectiveLoreFilesOp(this.getDirectoryContext(), bookPath);
	}

	public async renameAllSeriesLoreFolders(oldName: string, newName: string): Promise<SeriesLoreRenameResult> {
		return renameAllSeriesLoreFoldersOp(this.getDirectoryContext(), oldName, newName);
	}

	public async createLoreEntry(
		bookPath: string,
		loreCategory: string,
		loreName: string,
		loreAliases: string,
		loreType: string,
		loreDescription: string,
		loreRelations: LoreRelationItem[],
		targetFilePath?: string,
		templateContent?: string,
		loreEvolutions?: LoreEvolutionStage[],
		loreExit?: LoreExitInfo,
		options?: CreateLoreEntryOptions
	): Promise<boolean> {
		return createLoreEntryOp(
			this.getCrudContext(),
			bookPath,
			loreCategory,
			loreName,
			loreAliases,
			loreType,
			loreDescription,
			loreRelations,
			targetFilePath,
			templateContent,
			loreEvolutions,
			loreExit,
			options
		);
	}

	public isBorrowedLoreEntry(entry: LoreEntry, contextBookPath?: string): boolean {
		if (!entry || !entry.file) return false;
		if (!contextBookPath) return false;
		const entryBook = this.getBookPathForFile(entry.file);
		const normContext = contextBookPath === '/' ? '' : contextBookPath.replace(/^\/+|\/+$/g, '');
		const normEntryBook = (!entryBook || entryBook === '/') ? '' : entryBook.replace(/^\/+|\/+$/g, '');
		return Boolean(normEntryBook && normContext !== normEntryBook);
	}

	private async getIndexedLoreFile(file: TFile): Promise<IndexedLoreFile> {
		const mtime = file.stat?.mtime ?? 0;
		const size = file.stat?.size ?? 0;
		const canPersist = mtime > 0 || size > 0;
		if (canPersist) {
			const cached = this.loreFileIndexCache.get(file.path);
			if (cached && cached.file === file && cached.mtime === mtime && cached.size === size) {
				this.loreFileIndexCache.delete(file.path);
				this.loreFileIndexCache.set(file.path, cached);
				return cached;
			}
		}

		const inFlight = this.loreFileIndexInFlight.get(file.path);
		if (inFlight) {
			return inFlight;
		}

		const promise = (async () => {
			const content = await this.app.vault.cachedRead(file);
			const indexed = buildIndexedLoreFile(file, content, this.isExplicitSingleFileLore(file, content));
			const latestMtime = file.stat?.mtime ?? 0;
			const latestSize = file.stat?.size ?? 0;
			if (canPersist && latestMtime === mtime && latestSize === size) {
				this.loreFileIndexCache.delete(file.path);
				this.loreFileIndexCache.set(file.path, indexed);
				while (this.loreFileIndexCache.size > LORE_FILE_INDEX_CACHE_LIMIT) {
					const oldest = this.loreFileIndexCache.keys().next();
					if (oldest.done) break;
					this.loreFileIndexCache.delete(oldest.value);
				}
			}
			return indexed;
		})();

		this.loreFileIndexInFlight.set(file.path, promise);
		try {
			return await promise;
		} finally {
			if (this.loreFileIndexInFlight.get(file.path) === promise) {
				this.loreFileIndexInFlight.delete(file.path);
			}
		}
	}

	public async getLoreSnapshot(entry: LoreEntry, contextBookPath?: string): Promise<LoreSnapshot | null> {
		return getLoreSnapshotOp(this.getCrudContext(), entry, contextBookPath);
	}

	public async updateLoreEntry(entry: LoreEntry, input: UpdateLoreInput): Promise<boolean> {
		return updateLoreEntryOp(this.getCrudContext(), entry, input);
	}

	public async deleteLoreEntry(
		entry: LoreEntry,
		options?: { contextBookPath?: string; expectedSnapshot?: LoreSnapshot }
	): Promise<boolean> {
		return deleteLoreEntryOp(this.getCrudContext(), entry, options);
	}

	private async updateScopedLoreRelationLinks(bookPath: string, targetFile: TFile, oldName: string, newName: string): Promise<boolean> {
		return updateScopedLoreRelationLinksOp(this.getCrudContext(), bookPath, targetFile, oldName, newName);
	}

	public async toggleLoreEvolutionCardImportance(
		entry: LoreEntry,
		targetTab: "base" | "relations" | "evolution",
		sourceIndices: readonly number[],
		nextImportant: boolean,
		contextBookPath?: string,
		secondary?: { entry: LoreEntry; sourceIndices: readonly number[] }
	): Promise<boolean> {
		return toggleLoreEvolutionCardImportanceOp(
			this.getCrudContext(),
			entry,
			targetTab,
			sourceIndices,
			nextImportant,
			contextBookPath,
			secondary
		);
	}
}
