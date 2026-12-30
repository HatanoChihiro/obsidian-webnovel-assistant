import { TFile, TFolder, normalizePath, type App, type EventRef, type TAbstractFile } from 'obsidian';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import type {
	ProofreadingDiagnostic,
	ParsedDictData,
	WrongWordEntry,
	SensitiveWordEntry,
	SynonymGroup,
	BasicDictInfo,
	DictUpdateResult
} from '../types/proofreading';
import { ACMatcher, resolveOverlaps } from './proofreading/AhoCorasick';
import { extractMarkdownExclusions } from './proofreading/MarkdownExclusion';
import { DeDiDeScanner } from './proofreading/DeDiDeRule';
import { PunctuationScanner } from './proofreading/PunctuationRule';
import {
	resolveCategoryFileName,
	validateBasicWrongWordsJson,
	validateDeDiDeLexiconJson
} from './proofreading/DictionaryValidators';
import {
	executeClearIgnoredOp,
	executeIgnoreInstanceOp,
	executeIgnoreWordOp,
	executeUnignoreInstanceOp,
	executeUnignoreWordOp,
	getIgnoredInstancesOp,
	isDiagnosticIgnoredOp,
	syncIgnoredSetsOp,
	type IgnoredRulesContext
} from './proofreading/IgnoredRulesStore';
import {
	ensureDictDirOp,
	executeUpdateBasicDictionaryOp,
	executeUpdateDeDiDeLexiconOp,
	loadBasicWrongWordsCacheOp,
	loadDeDiDeLexiconCacheOp,
	type RemoteDictUpdaterContext
} from './proofreading/RemoteDictionaryUpdater';

export { validateBasicWrongWordsJson, validateDeDiDeLexiconJson };
import type { DeDiDeLexicon } from '../types/proofreading';
import {
	parseWrongWordsTable,
	parseSynonymsTable,
	parseSensitiveWordsTable,
	updateTableInMarkdown,
	WRONG_WORDS_TEMPLATE,
	SYNONYMS_TEMPLATE,
	SENSITIVE_WORDS_TEMPLATE,
	WRONG_WORDS_TEMPLATE_EN,
	SYNONYMS_TEMPLATE_EN,
	SENSITIVE_WORDS_TEMPLATE_EN
} from './proofreading/tableParser';
import { Logger } from '../utils/Logger';
import { getPluginDir } from '../utils/platform';
import { computeDiagnosticContextFingerprint, type IgnoredContextDetails } from '../utils/proofreadingHelpers';
import { getLocale, t } from '../i18n';

export const DICT_FOLDER_NAME = '校对词典';
export const DICT_FOLDER_NAME_EN = 'Proofreading Dictionaries';
export const WRONG_WORDS_FILE = '错词.md';
export const WRONG_WORDS_FILE_EN = 'Typos.md';
export const SYNONYMS_FILE = '近义词.md';
export const SYNONYMS_FILE_EN = 'Synonyms.md';
export const SENSITIVE_WORDS_FILE = '敏感词.md';
export const SENSITIVE_WORDS_FILE_EN = 'Sensitive Words.md';

/**
 * 校对管理器 (ProofreadingManager)
 *
 * 核心功能：
 * 1. 词典存储与多表解析（严格唯一标准 Markdown 表，Last-Known-Good 容错）
 * 2. 多模式匹配引擎（Aho-Corasick、Markdown 语法排除、冲突合并与优先级决议）
 * 3. 完整生命周期自管（只读初始化，增删改移监听，Last-Known-Good 维护）
 * 4. 基础错词库独立远程更新与本地可恢复缓存
 */
export class ProofreadingManager {
	private app: App;
	private plugin: WebNovelAssistantPlugin;

	/** 活动词典运行时解析数据 */
	private dictData: ParsedDictData = {
		builtinWrongWords: new Map(),
		userWrongWords: new Map(),
		synonyms: new Map(),
		sensitiveWords: new Map()
	};

	/** Last-Known-Good (LKG) 容错缓存，用于在用户编辑出格式错误或读取异常时保留可用状态 */
	private lkgData: {
		userWrongWords: Map<string, WrongWordEntry>;
		synonyms: Map<string, { group: SynonymGroup; suggestions: string[] }>;
		sensitiveWords: Map<string, SensitiveWordEntry>;
	} = {
		userWrongWords: new Map(),
		synonyms: new Map(),
		sensitiveWords: new Map()
	};

	private eventRefs: EventRef[] = [];
	private acMatcher: ACMatcher | null = null;
	private initialized = false;
	private cacheVersion = 0;
	private debounceTimer: number | null = null;
	private refreshListeners = new Set<(version: number) => void>();
	private isDisposed = false;
	private pendingJobs = new Set<Promise<unknown>>();
	private reloadGeneration = 0;
	private initializationPromise: Promise<void> | null = null;

	private trackPendingJob<T>(promise: Promise<T>): Promise<T> {
		this.pendingJobs.add(promise);
		const remove = () => { this.pendingJobs.delete(promise); };
		void promise.then(remove, remove);
		return promise;
	}

	/** 基础错词库是否正在更新中（防重入锁） */
	private isUpdatingDict = false;
	/** 基础错词库元数据信息 */
	private basicDictInfo: BasicDictInfo = {
		source: 'not_downloaded',
		version: '',
		count: 0,
		isLarge: false
	};

	private dedideScanner: DeDiDeScanner | null = null;
	private punctuationScanner: PunctuationScanner = new PunctuationScanner();
	private isUpdatingDeDiDe = false;
	private dedideDictInfo: BasicDictInfo = {
		source: 'not_downloaded',
		version: '',
		count: 0,
		isLarge: false
	};
	private cachedMaxPatternLength = 50;

	private ignoredWordsSet = new Set<string>();
	private ignoredContextsSet = new Set<string>();
	private ignoredContextEntriesByOriginal = new Map<string, Array<{
		original: string;
		ruleId?: string;
		prefix?: string;
		suffix?: string;
	}>>();

	constructor(app: App, plugin: WebNovelAssistantPlugin) {
		this.app = app;
		this.plugin = plugin;
	}

	/**
	 * 订阅词典缓存刷新事件（返回取消订阅函数）
	 */
	public onRefresh(listener: (version: number) => void): () => void {
		if (this.isDisposed) return () => {};
		this.refreshListeners.add(listener);
		return () => {
			this.refreshListeners.delete(listener);
		};
	}

	public notifyRefresh(): void {
		if (this.isDisposed) return;
		this.cacheVersion++;
		for (const listener of this.refreshListeners) {
			try {
				listener(this.cacheVersion);
			} catch (e) {
				Logger.error('[ProofreadingManager] 刷新监听回调异常:', e);
			}
		}
		try {
			this.app.workspace.trigger('webnovel:proofreading-refreshed', this.cacheVersion);
		} catch {
			// Workspace trigger safe
		}
	}

	/**
	 * 获取当前在内存中的词典快照（只读）
	 */
	public getDictSnapshot(): {
		userWrongWords: Map<string, WrongWordEntry>;
		builtinWrongWords: Map<string, WrongWordEntry>;
		wrongWords: Map<string, WrongWordEntry>;
		synonyms: Map<string, { group: SynonymGroup; suggestions: string[] }>;
		sensitiveWords: Map<string, SensitiveWordEntry>;
	} {
		const mergedWrong = new Map<string, WrongWordEntry>();
		for (const [w, e] of this.dictData.builtinWrongWords) mergedWrong.set(w, e);
		for (const [w, e] of this.dictData.userWrongWords) mergedWrong.set(w, e);

		return {
			userWrongWords: new Map(this.dictData.userWrongWords),
			builtinWrongWords: new Map(this.dictData.builtinWrongWords),
			wrongWords: mergedWrong,
			synonyms: new Map(this.dictData.synonyms),
			sensitiveWords: new Map(this.dictData.sensitiveWords)
		};
	}

	/**
	 * 同步设置中的已忽略词汇与上下文指纹至运行时内存 Set
	 */
	private getIgnoredRulesContext(): IgnoredRulesContext {
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- live facade keeps ignored rules state synced
		const self = this;
		return {
			get isDisposed() { return self.isDisposed; },
			ignoredWordsSet: this.ignoredWordsSet,
			ignoredContextsSet: this.ignoredContextsSet,
			ignoredContextEntriesByOriginal: this.ignoredContextEntriesByOriginal,
			settings: this.plugin.settings,
			saveSettings: () => this.plugin.saveSettings(),
			notifyRefresh: () => this.notifyRefresh()
		};
	}

	public syncIgnoredSets(): void {
		syncIgnoredSetsOp(this.getIgnoredRulesContext());
	}

	public getIgnoredWords(): string[] {
		return Array.from(this.ignoredWordsSet);
	}

	public getIgnoredWordsCount(): number {
		return this.ignoredWordsSet.size;
	}

	public getIgnoredContextsCount(): number {
		return this.ignoredContextsSet.size;
	}

	public isIgnored(
		diag: ProofreadingDiagnostic,
		contextFingerprint?: string,
		contextDetails?: IgnoredContextDetails
	): boolean {
		return isDiagnosticIgnoredOp(this.getIgnoredRulesContext(), diag, contextFingerprint, contextDetails);
	}

	public async ignoreWord(word: string): Promise<void> {
		if (this.isDisposed) return;
		return this.trackPendingJob(executeIgnoreWordOp(this.getIgnoredRulesContext(), word));
	}

	public async unignoreWord(word: string): Promise<void> {
		if (this.isDisposed) return;
		return this.trackPendingJob(executeUnignoreWordOp(this.getIgnoredRulesContext(), word));
	}

	public async ignoreInstance(fingerprint: string, original: string, contextSnippet: string, details?: { ruleId?: string; prefix?: string; suffix?: string }): Promise<void> {
		if (this.isDisposed) return;
		return this.trackPendingJob(executeIgnoreInstanceOp(this.getIgnoredRulesContext(), fingerprint, original, contextSnippet, details));
	}

	public getIgnoredInstances(): Array<{
		fingerprint: string;
		original: string;
		context: string;
		timestamp: number;
		ruleId?: string;
	}> {
		return getIgnoredInstancesOp(this.getIgnoredRulesContext());
	}

	public async unignoreInstance(fingerprint: string): Promise<void> {
		if (this.isDisposed) return;
		return this.trackPendingJob(executeUnignoreInstanceOp(this.getIgnoredRulesContext(), fingerprint));
	}

	public async clearIgnored(scope: 'all' | 'words' | 'contexts' = 'all'): Promise<void> {
		if (this.isDisposed) return;
		return this.trackPendingJob(executeClearIgnoredOp(this.getIgnoredRulesContext(), scope));
	}

	public async initialize(): Promise<void> {
		if (this.isDisposed || this.initialized) return;
		if (!this.initializationPromise) {
			this.initializationPromise = this.trackPendingJob(this.executeInitialize());
		}
		try {
			await this.initializationPromise;
		} finally {
			this.initializationPromise = null;
		}
	}

	private async executeInitialize(): Promise<void> {
		if (this.isDisposed || this.initialized) return;

		this.syncIgnoredSets();
		this.registerEvents();

		if (this.plugin.settings.proofreading?.enabled) {
			await this.loadDictionaries();
		}

		if (this.isDisposed) {
			this.initialized = false;
			return;
		}

		this.initialized = true;
	}

	/**
	 * 销毁服务：注销监听器并清空全部内存结构
	 */
	public async destroy(): Promise<void> {
		this.isDisposed = true;
		this.initialized = false;
		this.reloadGeneration++;

		for (const ref of this.eventRefs) {
			this.app.vault.offref(ref);
		}
		this.eventRefs = [];

		if (this.debounceTimer !== null) {
			window.clearTimeout(this.debounceTimer);
			this.debounceTimer = null;
		}

		this.refreshListeners.clear();

		while (this.pendingJobs.size > 0) {
			await Promise.allSettled(Array.from(this.pendingJobs));
		}
		this.acMatcher = null;
		this.dictData = {
			userWrongWords: new Map(),
			builtinWrongWords: new Map(),
			synonyms: new Map(),
			sensitiveWords: new Map()
		};
		this.lkgData = {
			userWrongWords: new Map(),
			synonyms: new Map(),
			sensitiveWords: new Map()
		};
		this.initialized = false;
		this.isUpdatingDict = false;
		this.basicDictInfo = {
			source: 'not_downloaded',
			version: '',
			count: 0,
			isLarge: false
		};
		this.dedideScanner = null;
		this.isUpdatingDeDiDe = false;
		this.dedideDictInfo = {
			source: 'not_downloaded',
			version: '',
			count: 0,
			isLarge: false
		};
		this.cachedMaxPatternLength = 50;
		this.ignoredWordsSet.clear();
		this.ignoredContextsSet.clear();
		this.ignoredContextEntriesByOriginal.clear();
	}

	private getPrimaryWorkspaceFolder(): string {
		const workspaceFolders = this.plugin.settings.workspaceFolders;
		const rawFirst = workspaceFolders && workspaceFolders.length > 0 ? workspaceFolders[0] : '';
		const trimmed = rawFirst.replace(/^\/+|\/+$/g, '');
		return trimmed ? normalizePath(trimmed) : '';
	}

	private getDefaultDictionaryBasename(dictPath: string): string | null {
		const normalized = normalizePath(dictPath);
		const lastSlash = normalized.lastIndexOf('/');
		const basename = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
		if (basename === DICT_FOLDER_NAME || basename === DICT_FOLDER_NAME_EN) {
			return basename;
		}
		return null;
	}

	private resolveDefaultDictionaryPathForWorkspace(): string {
		const baseFolder = this.getPrimaryWorkspaceFolder();

		const zhFolderPath = normalizePath(baseFolder ? `${baseFolder}/${DICT_FOLDER_NAME}` : DICT_FOLDER_NAME);
		const enFolderPath = normalizePath(baseFolder ? `${baseFolder}/${DICT_FOLDER_NAME_EN}` : DICT_FOLDER_NAME_EN);

		const hasZhFolder = !!this.app.vault.getAbstractFileByPath(zhFolderPath);
		const hasEnFolder = !!this.app.vault.getAbstractFileByPath(enFolderPath);

		if (hasZhFolder && !hasEnFolder) return zhFolderPath;
		if (hasEnFolder && !hasZhFolder) return enFolderPath;

		const folderName = getLocale().startsWith('zh') ? DICT_FOLDER_NAME : DICT_FOLDER_NAME_EN;
		return normalizePath(baseFolder ? `${baseFolder}/${folderName}` : folderName);
	}

	/**
	 * 获取或初始化词典根路径（若未配置，推断已有默认目录或依 locale 创建）
	 */
	public resolveDictionaryPath(customPath?: string): string {
		const dictPath = customPath || this.plugin.settings.proofreading?.dictionaryPath;
		if (dictPath && dictPath.trim() !== '') {
			return normalizePath(dictPath);
		}

		return this.resolveDefaultDictionaryPathForWorkspace();
	}

	/**
	 * 根据词典目录中已有的已知文件名推断 established scheme，并返回具体的 3 个文件路径及模板
	 * - 不重命名任何已有路径/文件
	 * - 重用已建立的 scheme（中文或英文）补全缺失模板
	 * - 当同一个类别两者同时存在时，采用确定的 established/current-locale 偏好，不无声合并
	 */
	public getResolvedDictFilePaths(dictPath: string): {
		wrongFilePath: string;
		wrongFileName: string;
		wrongTemplate: string;
		synonymFilePath: string;
		synonymFileName: string;
		synonymTemplate: string;
		sensitiveFilePath: string;
		sensitiveFileName: string;
		sensitiveTemplate: string;
	} {
		const normalizedDict = normalizePath(dictPath);

		const wrongZhPath = normalizePath(`${normalizedDict}/${WRONG_WORDS_FILE}`);
		const wrongEnPath = normalizePath(`${normalizedDict}/${WRONG_WORDS_FILE_EN}`);
		const synZhPath = normalizePath(`${normalizedDict}/${SYNONYMS_FILE}`);
		const synEnPath = normalizePath(`${normalizedDict}/${SYNONYMS_FILE_EN}`);
		const senZhPath = normalizePath(`${normalizedDict}/${SENSITIVE_WORDS_FILE}`);
		const senEnPath = normalizePath(`${normalizedDict}/${SENSITIVE_WORDS_FILE_EN}`);

		const hasWrongZh = !!(this.app.vault.getAbstractFileByPath(wrongZhPath) instanceof TFile);
		const hasWrongEn = !!(this.app.vault.getAbstractFileByPath(wrongEnPath) instanceof TFile);
		const hasSynZh = !!(this.app.vault.getAbstractFileByPath(synZhPath) instanceof TFile);
		const hasSynEn = !!(this.app.vault.getAbstractFileByPath(synEnPath) instanceof TFile);
		const hasSenZh = !!(this.app.vault.getAbstractFileByPath(senZhPath) instanceof TFile);
		const hasSenEn = !!(this.app.vault.getAbstractFileByPath(senEnPath) instanceof TFile);

		const zhCount = (hasWrongZh ? 1 : 0) + (hasSynZh ? 1 : 0) + (hasSenZh ? 1 : 0);
		const enCount = (hasWrongEn ? 1 : 0) + (hasSynEn ? 1 : 0) + (hasSenEn ? 1 : 0);

		let establishedScheme: 'zh' | 'en';
		if (zhCount > 0 && enCount === 0) {
			establishedScheme = 'zh';
		} else if (enCount > 0 && zhCount === 0) {
			establishedScheme = 'en';
		} else if (zhCount > 0 && enCount > 0) {
			establishedScheme = getLocale() === 'en' ? 'en' : 'zh';
		} else {
			const folderName = normalizedDict.split('/').pop();
			if (folderName === DICT_FOLDER_NAME) {
				establishedScheme = 'zh';
			} else if (folderName === DICT_FOLDER_NAME_EN) {
				establishedScheme = 'en';
			} else {
				establishedScheme = getLocale().startsWith('zh') ? 'zh' : 'en';
			}
		}

		const wrongFileName = resolveCategoryFileName(hasWrongZh, hasWrongEn, WRONG_WORDS_FILE, WRONG_WORDS_FILE_EN, establishedScheme);
		const synonymFileName = resolveCategoryFileName(hasSynZh, hasSynEn, SYNONYMS_FILE, SYNONYMS_FILE_EN, establishedScheme);
		const sensitiveFileName = resolveCategoryFileName(hasSenZh, hasSenEn, SENSITIVE_WORDS_FILE, SENSITIVE_WORDS_FILE_EN, establishedScheme);

		return {
			wrongFilePath: normalizePath(`${normalizedDict}/${wrongFileName}`),
			wrongFileName,
			wrongTemplate: wrongFileName === WRONG_WORDS_FILE_EN ? WRONG_WORDS_TEMPLATE_EN : WRONG_WORDS_TEMPLATE,
			synonymFilePath: normalizePath(`${normalizedDict}/${synonymFileName}`),
			synonymFileName,
			synonymTemplate: synonymFileName === SYNONYMS_FILE_EN ? SYNONYMS_TEMPLATE_EN : SYNONYMS_TEMPLATE,
			sensitiveFilePath: normalizePath(`${normalizedDict}/${sensitiveFileName}`),
			sensitiveFileName,
			sensitiveTemplate: sensitiveFileName === SENSITIVE_WORDS_FILE_EN ? SENSITIVE_WORDS_TEMPLATE_EN : SENSITIVE_WORDS_TEMPLATE
		};
	}

	/**
	 * 显式启用校对功能 API
	 *
	 * 规则：在首个 workspaceFolders/校对词典或Proofreading Dictionaries（无则根目录）创建标准模板文件，
	 * 保留已有文件，持久化实际 path；失败时不启用且不删除已创建内容。
	 */
	public async enable(): Promise<boolean> {
		if (this.isDisposed) return false;
		return this.trackPendingJob(this.executeEnable());
	}

	private async executeEnable(): Promise<boolean> {
		const dictPath = this.resolveDictionaryPath();

		try {
			// 1. 确保目录存在
			const folder = this.app.vault.getAbstractFileByPath(dictPath);
			if (!folder) {
				await this.app.vault.createFolder(dictPath);
			}

			// 2. 确保模板文件存在（保留已有）
			const paths = this.getResolvedDictFilePaths(dictPath);
			await this.ensureTemplateFile(paths.wrongFilePath, paths.wrongTemplate);
			await this.ensureTemplateFile(paths.synonymFilePath, paths.synonymTemplate);
			await this.ensureTemplateFile(paths.sensitiveFilePath, paths.sensitiveTemplate);

			// 3. 持久化设置并启用
			this.plugin.settings.proofreading.dictionaryPath = dictPath;
			this.plugin.settings.proofreading.enabled = true;
			this.plugin.cacheManager?.resetLoreCache();
			await this.plugin.saveSettings();

			// 4. 加载词典数据
			await this.loadDictionaries();
			return true;
		} catch (error) {
			Logger.error('[ProofreadingManager] 启用校对功能失败:', error);
			this.plugin.settings.proofreading.enabled = false;
			return false;
		}
	}

	/**
	 * 显式禁用校对功能 API
	 */
	public async disable(): Promise<void> {
		if (this.isDisposed) return;
		return this.trackPendingJob(this.executeDisable());
	}

	private async executeDisable(): Promise<void> {
		this.reloadGeneration++;
		this.plugin.settings.proofreading.enabled = false;
		await this.plugin.saveSettings();
		this.acMatcher = null;
		this.notifyRefresh();
	}

	/**
	 * 显式补全缺失的模板文件
	 */
	public async regenerateMissingTemplates(specifiedDictPath?: string): Promise<void> {
		if (this.isDisposed) return;
		return this.trackPendingJob(this.executeRegenerateMissingTemplates(specifiedDictPath));
	}

	private async executeRegenerateMissingTemplates(specifiedDictPath?: string): Promise<void> {
		let dictPath = this.resolveDictionaryPath(specifiedDictPath);

		// 若未显式指定路径，且当前配置为默认词典目录但仍指向旧工作区，则对齐到当前主工作区
		if (!specifiedDictPath) {
			const currentDictPath = this.plugin.settings.proofreading?.dictionaryPath;
			if (currentDictPath && currentDictPath.trim() !== '' && this.getDefaultDictionaryBasename(currentDictPath)) {
				const normalizedCurrent = normalizePath(currentDictPath);
				const lastSlash = normalizedCurrent.lastIndexOf('/');
				const currentParent = lastSlash === -1 ? '' : normalizedCurrent.slice(0, lastSlash);
				if (currentParent !== this.getPrimaryWorkspaceFolder()) {
					dictPath = this.resolveDefaultDictionaryPathForWorkspace();
				}
			}
		}

		// 先成功创建/补齐目录和 3 个模板文件
		await this.ensureParentFolderExists(dictPath);
		const folder = this.app.vault.getAbstractFileByPath(dictPath);
		if (!folder) {
			await this.app.vault.createFolder(dictPath);
		}

		const paths = this.getResolvedDictFilePaths(dictPath);
		await this.ensureTemplateFile(paths.wrongFilePath, paths.wrongTemplate);
		await this.ensureTemplateFile(paths.synonymFilePath, paths.synonymTemplate);
		await this.ensureTemplateFile(paths.sensitiveFilePath, paths.sensitiveTemplate);

		// 成功后再持久化路径
		if (this.plugin.settings.proofreading.dictionaryPath !== dictPath) {
			this.plugin.settings.proofreading.dictionaryPath = dictPath;
			this.plugin.cacheManager?.resetLoreCache();
			await this.plugin.saveSettings();
		}

		await this.loadDictionaries();
	}

	/**
	 * 为标注/编辑准备词典文件
	 * 确保目录与 3 个模板文件存在，并持久化 dictionaryPath，但不更改 enabled 状态
	 */
	public async prepareDictionaryForEditing(): Promise<string> {
		if (this.isDisposed) return '';
		return this.trackPendingJob(this.executePrepareDictionaryForEditing());
	}

	private async executePrepareDictionaryForEditing(): Promise<string> {
		const dictPath = this.resolveDictionaryPath();

		// 先成功创建/补齐目录和 3 个模板文件
		const folder = this.app.vault.getAbstractFileByPath(dictPath);
		if (!folder) {
			await this.app.vault.createFolder(dictPath);
		}

		const paths = this.getResolvedDictFilePaths(dictPath);
		await this.ensureTemplateFile(paths.wrongFilePath, paths.wrongTemplate);
		await this.ensureTemplateFile(paths.synonymFilePath, paths.synonymTemplate);
		await this.ensureTemplateFile(paths.sensitiveFilePath, paths.sensitiveTemplate);

		// 创建成功后再持久化路径
		if (this.plugin.settings.proofreading.dictionaryPath !== dictPath) {
			this.plugin.settings.proofreading.dictionaryPath = dictPath;
			this.plugin.cacheManager?.resetLoreCache();
			await this.plugin.saveSettings();
		}

		// 每次 prepare 后都无条件加载词典，确保内存快照完整（即使 proofreading 处于 disabled）
		await this.loadDictionaries();

		return dictPath;
	}

	/**
	 * 更新当前词典中最大词条长度缓存（最小 50）
	 */
	private updateCachedMaxPatternLength(): void {
		let maxLen = 50;
		for (const w of this.dictData.userWrongWords.keys()) {
			if (w.length > maxLen) maxLen = w.length;
		}
		for (const w of this.dictData.builtinWrongWords.keys()) {
			if (w.length > maxLen) maxLen = w.length;
		}
		for (const w of this.dictData.synonyms.keys()) {
			if (w.length > maxLen) maxLen = w.length;
		}
		for (const w of this.dictData.sensitiveWords.keys()) {
			if (w.length > maxLen) maxLen = w.length;
		}
		this.cachedMaxPatternLength = maxLen;
	}

	/**
	 * 获取当前词典中最大词条长度（用于视口扩展扫描，最小 50）
	 */
	public getMaxPatternLength(): number {
		return this.cachedMaxPatternLength;
	}

	/**
	 * 重命名校对词典目录 API
	 * 使用 app.fileManager.renameFile，同父 basename，校验非法名/冲突
	 */
	public async renameDictionaryFolder(newBasename: string): Promise<boolean> {
		if (this.isDisposed) return false;
		return this.trackPendingJob(this.executeRenameDictionaryFolder(newBasename));
	}

	private async executeRenameDictionaryFolder(newBasename: string): Promise<boolean> {
		const currentPath = this.plugin.settings.proofreading.dictionaryPath;
		if (!currentPath) return false;

		const trimmedName = newBasename.trim();
		if (!trimmedName || /[\\/:*?"<>|]/.test(trimmedName)) {
			Logger.warn('[ProofreadingManager] 重命名失败：目录名包含非法字符或为空', trimmedName);
			return false;
		}

		const folder = this.app.vault.getAbstractFileByPath(currentPath);
		if (!(folder instanceof TFolder)) {
			Logger.warn('[ProofreadingManager] 重命名失败：当前词典目录不存在', currentPath);
			return false;
		}

		// 计算同父级的新路径
		const parentPath = folder.parent ? folder.parent.path : '';
		const newPath = normalizePath(parentPath && parentPath !== '/' ? `${parentPath}/${trimmedName}` : trimmedName);

		if (newPath === currentPath) return true;

		const existing = this.app.vault.getAbstractFileByPath(newPath);
		if (existing) {
			Logger.warn('[ProofreadingManager] 重命名失败：目标路径已存在同名文件或目录', newPath);
			return false;
		}

		try {
			await this.app.fileManager.renameFile(folder, newPath);
			this.plugin.settings.proofreading.dictionaryPath = newPath;
			this.plugin.cacheManager?.resetLoreCache();
			await this.plugin.saveSettings();
			await this.loadDictionaries();
			return true;
		} catch (error) {
			Logger.error('[ProofreadingManager] 词典目录重命名失败:', error);
			return false;
		}
	}

	private async ensureParentFolderExists(filePath: string): Promise<void> {
		const lastSlash = filePath.lastIndexOf('/');
		if (lastSlash === -1) return;
		const parentPath = filePath.slice(0, lastSlash);
		const parts = parentPath.split('/');
		let current = '';
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			const exists = this.app.vault.getAbstractFileByPath(current);
			if (!exists) {
				try {
					await this.app.vault.createFolder(current);
				} catch {
					// Folder may already exist or be concurrently created
				}
			}
		}
	}

	/**
	 * 当首个工作区目录变更时，自动平移默认管理的校对词典目录
	 *
	 * 规则：
	 * 1. 仅当 dictionaryPath 完全等于原首个工作区下的默认目录名（校对词典 或 Proofreading Dictionaries，包括原工作区为空时的根目录默认路径）时才执行迁移；
	 * 2. 用户自定义词典路径/名称必须保持原样，不予迁移；
	 * 3. 通过 Obsidian 公开 API (app.fileManager.renameFile) 进行迁移；
	 * 4. 目标路径已存在同名文件/目录或移动失败时，保持原路径不丢数据，不指向缺失路径；
	 * 5. 迁移成功后更新 dictionaryPath、刷新排除缓存并重新加载词典。
	 */
	public async relocateDefaultDictionary(oldFirst: string, newFirst: string): Promise<boolean> {
		if (this.isDisposed) return false;
		return this.trackPendingJob(this.executeRelocateDefaultDictionary(oldFirst, newFirst));
	}

	private async executeRelocateDefaultDictionary(oldFirst: string, newFirst: string): Promise<boolean> {
		const rawDictPath = this.plugin.settings.proofreading?.dictionaryPath;
		if (!rawDictPath || rawDictPath.trim() === '') {
			return false;
		}

		const currentDictPath = normalizePath(rawDictPath);
		const normOldFirst = oldFirst ? normalizePath(oldFirst) : '';
		const normNewFirst = newFirst ? normalizePath(newFirst) : '';

		const expectedZhOld = normalizePath(normOldFirst ? `${normOldFirst}/${DICT_FOLDER_NAME}` : DICT_FOLDER_NAME);
		const expectedEnOld = normalizePath(normOldFirst ? `${normOldFirst}/${DICT_FOLDER_NAME_EN}` : DICT_FOLDER_NAME_EN);

		let matchedBasename: string | null = null;
		let matchedOldFirst = false;
		if (currentDictPath === expectedZhOld) {
			matchedBasename = DICT_FOLDER_NAME;
			matchedOldFirst = true;
		} else if (currentDictPath === expectedEnOld) {
			matchedBasename = DICT_FOLDER_NAME_EN;
			matchedOldFirst = true;
		} else {
			matchedBasename = this.getDefaultDictionaryBasename(currentDictPath);
		}

		if (!matchedBasename) {
			return false;
		}

		const targetPath = normalizePath(normNewFirst ? `${normNewFirst}/${matchedBasename}` : matchedBasename);
		if (currentDictPath === targetPath) {
			return false;
		}

		const oldFolder = this.app.vault.getAbstractFileByPath(currentDictPath);
		if (!matchedOldFirst) {
			// 非原首个工作区下的旧默认目录：仅在磁盘目录已不存在时同步逻辑路径，不擅自移动其他目录
			if (!oldFolder) {
				this.plugin.settings.proofreading.dictionaryPath = targetPath;
				this.plugin.cacheManager?.resetLoreCache();
				return true;
			}
			return false;
		}

		if (oldFolder instanceof TFolder) {
			const destExists = this.app.vault.getAbstractFileByPath(targetPath);
			if (destExists) {
				Logger.warn(`[ProofreadingManager] 词典目录迁移失败：目标路径 "${targetPath}" 已存在同名文件或目录`);
				return false;
			}

			try {
				await this.ensureParentFolderExists(targetPath);
				await this.app.fileManager.renameFile(oldFolder, targetPath);
				this.plugin.settings.proofreading.dictionaryPath = targetPath;
				this.plugin.cacheManager?.resetLoreCache();
				await this.loadDictionaries();
				return true;
			} catch (error) {
				Logger.error('[ProofreadingManager] 词典目录迁移异常:', error);
				return false;
			}
		} else if (!oldFolder) {
			// 旧目录在物理磁盘上尚不存在（如尚未启用或未创建），同步更新逻辑路径
			this.plugin.settings.proofreading.dictionaryPath = targetPath;
			this.plugin.cacheManager?.resetLoreCache();
			return true;
		}

		return false;
	}

	/**
	 * 注册 Vault 事件监听
	 */
	private registerEvents(): void {
		if (this.isDisposed) return;
		this.eventRefs.push(
			this.app.vault.on('create', (file) => {
				if (this.isDisposed) return;
				if (this.isDictionaryFile(file) || (file instanceof TFolder && this.isFileInsideDictionary(file))) {
					this.scheduleReload();
				}
			}),
			this.app.vault.on('modify', (file) => {
				if (this.isDisposed) return;
				if (this.isDictionaryFile(file)) {
					this.scheduleReload();
				}
			}),
			this.app.vault.on('delete', (file) => {
				if (this.isDisposed) return;
				const currentDict = this.plugin.settings.proofreading?.dictionaryPath;
				if (!currentDict) return;
				const normalizedCurrent = normalizePath(currentDict);
				const normalizedDeleted = normalizePath(file.path);

				// 检查是否为词典目录或其祖先目录被删除
				if (normalizedCurrent === normalizedDeleted || normalizedCurrent.startsWith(normalizedDeleted + '/')) {
					// 仅内存清理并视为空，不自动重建
					this.dictData.userWrongWords.clear();
					this.dictData.synonyms.clear();
					this.dictData.sensitiveWords.clear();
					this.lkgData.userWrongWords.clear();
					this.lkgData.synonyms.clear();
					this.lkgData.sensitiveWords.clear();
					this.buildAhoCorasick();
					this.notifyRefresh();
				} else if (this.isDictionaryFile(file)) {
					this.scheduleReload();
				}
			}),
			this.app.vault.on('rename', (file, oldPath) => {
				if (this.isDisposed) return;
				void this.trackPendingJob((async () => {
					const currentDict = this.plugin.settings.proofreading?.dictionaryPath;
					if (!currentDict) return;
					const normalizedCurrent = normalizePath(currentDict);
					const normalizedOld = normalizePath(oldPath);
					const normalizedNew = normalizePath(file.path);

					// 1. 检查是否为词典目录或其祖先目录移动/重命名
					if (normalizedCurrent === normalizedOld) {
						try {
							this.plugin.settings.proofreading.dictionaryPath = normalizedNew;
							this.plugin.cacheManager?.resetLoreCache();
							await this.plugin.saveSettings();
						} catch (err) {
							Logger.error('[ProofreadingManager] 保存词典重命名设置失败:', err);
						}
						this.scheduleReload();
					} else if (normalizedCurrent.startsWith(normalizedOld + '/')) {
						const suffix = normalizedCurrent.substring(normalizedOld.length);
						try {
							this.plugin.settings.proofreading.dictionaryPath = normalizePath(normalizedNew + suffix);
							this.plugin.cacheManager?.resetLoreCache();
							await this.plugin.saveSettings();
						} catch (err) {
							Logger.error('[ProofreadingManager] 保存词典祖先重命名设置失败:', err);
						}
						this.scheduleReload();
					} else {
						// 2. 检查普通文件是否移入、移出或在词典目录内重命名
						const wasInsideDict = this.isInsideDictionaryPath(normalizedOld);
						const isNowInsideDict = this.isInsideDictionaryPath(normalizedNew);
						if (wasInsideDict || isNowInsideDict) {
							this.scheduleReload();
						}
					}
				})()).catch(error => Logger.error('[ProofreadingManager] 词典重命名处理失败:', error));
			})
		);
	}

	private scheduleReload(): void {
		if (this.isDisposed) return;
		if (this.debounceTimer !== null) {
			window.clearTimeout(this.debounceTimer);
		}
		this.debounceTimer = window.setTimeout(() => {
			this.debounceTimer = null;
			if (!this.isDisposed) {
				void this.loadDictionaries().catch(error => Logger.error('[ProofreadingManager] 词典重载失败:', error));
			}
		}, 200);
	}

	private isDictionaryFile(file: unknown): boolean {
		if (!(file instanceof TFile)) return false;
		const dictPath = this.plugin.settings.proofreading?.dictionaryPath;
		if (!dictPath) return false;
		const normalizedDict = normalizePath(dictPath);
		const normalizedFile = normalizePath(file.path);
		if (!normalizedFile.startsWith(normalizedDict + '/')) return false;

		const name = file.name;
		return (
			name === WRONG_WORDS_FILE ||
			name === WRONG_WORDS_FILE_EN ||
			name === SYNONYMS_FILE ||
			name === SYNONYMS_FILE_EN ||
			name === SENSITIVE_WORDS_FILE ||
			name === SENSITIVE_WORDS_FILE_EN
		);
	}

	public isFileInsideDictionary(fileOrPath: TAbstractFile | string | null | undefined): boolean {
		if (!fileOrPath) return false;
		const path = typeof fileOrPath === 'string' ? fileOrPath : fileOrPath.path;
		return this.isInsideDictionaryPath(path);
	}

	private isInsideDictionaryPath(path: string): boolean {
		const dictPath = this.plugin.settings.proofreading?.dictionaryPath;
		if (!dictPath) return false;
		const normalizedDict = normalizePath(dictPath);
		const normalized = normalizePath(path);
		return normalized === normalizedDict || normalized.startsWith(normalizedDict + '/');
	}

	private async ensureTemplateFile(path: string, defaultContent: string): Promise<void> {
		if (this.isDisposed) return;
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!file) {
			await this.app.vault.create(path, defaultContent);
		}
	}

	/**
	 * 加载并解析所有词典文件（容错机制：格式错误或读取抛错时保留 last-known-good，文件确实缺失时视为空）
	 */
	public async loadDictionaries(): Promise<void> {
		if (this.isDisposed) return;
		return this.trackPendingJob(this.executeLoadDictionaries());
	}

	private async executeLoadDictionaries(): Promise<void> {
		const currentGen = ++this.reloadGeneration;
		if (this.isDisposed) return;
		this.syncIgnoredSets();
		const settings = { ...this.plugin.settings.proofreading };
		const dictPath = settings?.dictionaryPath;
		const dictFilePaths = dictPath ? this.getResolvedDictFilePaths(dictPath) : null;

		let nextBuiltinWords = new Map<string, WrongWordEntry>();
		let nextUserWrongWords = new Map<string, WrongWordEntry>();
		let nextSynonyms = new Map<string, { group: SynonymGroup; suggestions: string[] }>();
		let nextSensitiveWords = new Map<string, SensitiveWordEntry>();
		let nextBasicDictInfo = this.basicDictInfo;
		let nextLkgUserWrongWords = this.lkgData.userWrongWords;
		let nextLkgSynonyms = this.lkgData.synonyms;
		let nextLkgSensitiveWords = this.lkgData.sensitiveWords;

		// 并行加载 5 项独立词典（基础错词、DeDiDe 词典、用户错词、近义词、敏感词）
		const wrongFile = dictPath && dictFilePaths && settings?.enableUserDict !== false
			? this.app.vault.getAbstractFileByPath(dictFilePaths.wrongFilePath)
			: null;
		const synFile = dictPath && dictFilePaths && settings?.enableSynonyms !== false
			? this.app.vault.getAbstractFileByPath(dictFilePaths.synonymFilePath)
			: null;
		const senFile = dictPath && dictFilePaths && settings?.enableSensitive !== false
			? this.app.vault.getAbstractFileByPath(dictFilePaths.sensitiveFilePath)
			: null;

		const [cachedBasic, cachedDeDiDe, wrongContent, synContent, senContent] = await Promise.all([
			settings?.enableBuiltin !== false ? this.loadBasicWrongWordsCache() : Promise.resolve(null),
			this.loadDeDiDeLexiconCache(),
			wrongFile instanceof TFile
				? this.app.vault.read(wrongFile).catch((e: unknown) => {
					Logger.error('[ProofreadingManager] 读取错词文件失败，沿用 Last-Known-Good 缓存:', e);
					return null;
				})
				: Promise.resolve(undefined),
			synFile instanceof TFile
				? this.app.vault.read(synFile).catch((e: unknown) => {
					Logger.error('[ProofreadingManager] 读取近义词文件失败，沿用 Last-Known-Good 缓存:', e);
					return null;
				})
				: Promise.resolve(undefined),
			senFile instanceof TFile
				? this.app.vault.read(senFile).catch((e: unknown) => {
					Logger.error('[ProofreadingManager] 读取敏感词文件失败，沿用 Last-Known-Good 缓存:', e);
					return null;
				})
				: Promise.resolve(undefined)
		]);
		if (this.isDisposed || currentGen !== this.reloadGeneration) return;

		// 1. 基础错词
		if (settings?.enableBuiltin !== false) {
			if (cachedBasic) {
				nextBuiltinWords = cachedBasic.entries;
				nextBasicDictInfo = cachedBasic.info;
			} else {
				nextBuiltinWords = new Map();
				nextBasicDictInfo = {
					source: 'not_downloaded',
					version: '',
					count: 0,
					isLarge: false
				};
			}
		} else {
			nextBuiltinWords = new Map();
		}

		// 1.5. DeDiDe 词典
		let nextDedideDictInfo: BasicDictInfo;
		let nextDedideScanner: DeDiDeScanner | null;
		if (cachedDeDiDe) {
			nextDedideDictInfo = cachedDeDiDe.info;
			nextDedideScanner = settings?.enableDeDiDe ? new DeDiDeScanner(cachedDeDiDe.lexicon) : null;
		} else {
			nextDedideDictInfo = {
				source: 'not_downloaded',
				version: '',
				count: 0,
				isLarge: false
			};
			nextDedideScanner = null;
		}

		// 2. 用户错词
		if (dictPath && dictFilePaths && settings?.enableUserDict !== false) {
			if (!wrongFile) {
				nextUserWrongWords = new Map();
				nextLkgUserWrongWords = new Map();
			} else if (wrongFile instanceof TFile) {
				if (wrongContent === null) {
					nextUserWrongWords = new Map(nextLkgUserWrongWords);
				} else if (typeof wrongContent === 'string') {
					const parseRes = parseWrongWordsTable(wrongContent);
					if (parseRes.success) {
						nextUserWrongWords = parseRes.data;
						nextLkgUserWrongWords = new Map(parseRes.data);
					} else {
						Logger.warn('[ProofreadingManager] 错词词典解析失败，沿用 Last-Known-Good 缓存:', parseRes.reason);
						nextUserWrongWords = new Map(nextLkgUserWrongWords);
					}
				}
			}
		} else {
			nextUserWrongWords = new Map();
		}

		// 3. 近义词组
		if (dictPath && dictFilePaths && settings?.enableSynonyms !== false) {
			if (!synFile) {
				nextSynonyms = new Map();
				nextLkgSynonyms = new Map();
			} else if (synFile instanceof TFile) {
				if (synContent === null) {
					nextSynonyms = new Map(nextLkgSynonyms);
				} else if (typeof synContent === 'string') {
					const parseRes = parseSynonymsTable(synContent);
					if (parseRes.success) {
						nextSynonyms = parseRes.data;
						nextLkgSynonyms = new Map(parseRes.data);
					} else {
						Logger.warn('[ProofreadingManager] 近义词词典解析失败，沿用 Last-Known-Good 缓存:', parseRes.reason);
						nextSynonyms = new Map(nextLkgSynonyms);
					}
				}
			}
		} else {
			nextSynonyms = new Map();
		}

		// 4. 敏感词
		if (dictPath && dictFilePaths && settings?.enableSensitive !== false) {
			if (!senFile) {
				nextSensitiveWords = new Map();
				nextLkgSensitiveWords = new Map();
			} else if (senFile instanceof TFile) {
				if (senContent === null) {
					nextSensitiveWords = new Map(nextLkgSensitiveWords);
				} else if (typeof senContent === 'string') {
					const parseRes = parseSensitiveWordsTable(senContent);
					if (parseRes.success) {
						nextSensitiveWords = parseRes.data;
						nextLkgSensitiveWords = new Map(parseRes.data);
					} else {
						Logger.warn('[ProofreadingManager] 敏感词词典解析失败，沿用 Last-Known-Good 缓存:', parseRes.reason);
						nextSensitiveWords = new Map(nextLkgSensitiveWords);
					}
				}
			}
		} else {
			nextSensitiveWords = new Map();
		}

		if (this.isDisposed || currentGen !== this.reloadGeneration) {
			return;
		}

		this.basicDictInfo = nextBasicDictInfo;
		this.dedideDictInfo = nextDedideDictInfo;
		this.dedideScanner = nextDedideScanner;
		this.lkgData = {
			userWrongWords: nextLkgUserWrongWords,
			synonyms: nextLkgSynonyms,
			sensitiveWords: nextLkgSensitiveWords
		};
		this.dictData = {
			builtinWrongWords: nextBuiltinWords,
			userWrongWords: nextUserWrongWords,
			synonyms: nextSynonyms,
			sensitiveWords: nextSensitiveWords
		};

		// 5. 构建 Aho-Corasick 自动机
		this.buildAhoCorasick();
		this.notifyRefresh();
	}

	/**
	 * 构建多模匹配 Aho-Corasick 自动机
	 * 用户错词覆盖内置错词时，source 确定为 user_wrong
	 */
	private buildAhoCorasick(): void {
		const matcher = new ACMatcher();

		// 用户错词（最高错词优先级）
		for (const [word, entry] of this.dictData.userWrongWords.entries()) {
			matcher.insert(word, 'user_wrong', `user_wrong_${word}`, entry);
		}

		// 内置错词：若用户错词未定义同字面词条，则插入为 builtin
		for (const [word, entry] of this.dictData.builtinWrongWords.entries()) {
			if (!this.dictData.userWrongWords.has(word)) {
				matcher.insert(word, 'builtin', `builtin_wrong_${word}`, entry);
			}
		}

		// 敏感词
		for (const [word, entry] of this.dictData.sensitiveWords.entries()) {
			matcher.insert(word, 'user_sensitive', `sensitive_${word}`, entry);
		}

		// 近义词
		for (const [word, entry] of this.dictData.synonyms.entries()) {
			matcher.insert(word, 'user_synonym', `synonym_${word}`, entry);
		}

		matcher.build();
		this.acMatcher = matcher;
		this.updateCachedMaxPatternLength();
	}

	/**
	 * 统一扫描入口
	 *
	 * @param target 文本字符串或 TFile 对象
	 * @param maybeFile 当 target 为字符串时可选关联的 TFile 文件对象
	 */
	public scan(target: string | TFile, maybeFile?: TFile): ProofreadingDiagnostic[] {
		if (!this.plugin.settings.proofreading?.enabled) {
			return [];
		}

		let text = '';
		let file: TFile | undefined;

		if (typeof target === 'string') {
			text = target;
			file = maybeFile;
		} else if (target instanceof TFile) {
			file = target;
		}

		// 如果提供了 TFile，默认限制在工作区；开启全局后仅保留词典目录排除。
		if (file) {
			if (!this.plugin.settings.proofreading?.enableGlobal) {
				if (typeof this.plugin.isFileInWorkspace === 'function' && !this.plugin.isFileInWorkspace(file)) {
					return [];
				}
			}
			if (this.isInsideDictionaryPath(file.path)) {
				return [];
			}
		}

		if (!text || !this.acMatcher) {
			return [];
		}

		// 1. 提取 Markdown 语法排除区间
		const excludedRanges = extractMarkdownExclusions(text);

		// 2. Aho-Corasick 扫描
		const rawMatches = this.acMatcher.match(text, excludedRanges);

		// 3. 保守“的/地/得”语法检测（若启用）
		if (this.plugin.settings.proofreading?.enableDeDiDe && this.dedideScanner) {
			const dedideMatches = this.dedideScanner.scan(text, excludedRanges);
			rawMatches.push(...dedideMatches);
		}

		// 3.5. 标点符号诊断（仅在显式启用时运行，旧设置缺失时默认关闭）
		if (this.plugin.settings.proofreading?.enablePunctuation === true) {
			const punctuationMatches = this.punctuationScanner.scan(text, excludedRanges);
			rawMatches.push(...punctuationMatches);
		}

		// 4. 重叠冲突决议与优先级排序
		const resolved = resolveOverlaps(rawMatches);
		if (this.ignoredWordsSet.size === 0 && this.ignoredContextsSet.size === 0) {
			return resolved;
		}

		return resolved.filter(diag => {
			let fingerprint: string | undefined;
			let details: IgnoredContextDetails | undefined;
			if (text && this.ignoredContextsSet.size > 0) {
				fingerprint = computeDiagnosticContextFingerprint(text, diag.from, diag.to, diag.ruleId, diag.original);
				const prefix = text.slice(Math.max(0, diag.from - 12), diag.from);
				const suffix = text.slice(diag.to, Math.min(text.length, diag.to + 12));
				details = { ruleId: diag.ruleId, prefix, suffix };
			}
			return !this.isIgnored(diag, fingerprint, details);
		});
	}

	/**
	 * 增量/修改写入表格条目 API
	 * 必须使用 vault.process，保留表外 Markdown；无唯一标准表时拒写
	 */
	public async updateTableEntry(
		fileType: 'wrong' | 'synonym' | 'sensitive',
		keyWord: string,
		rowData: string[]
	): Promise<boolean> {
		if (this.isDisposed) return false;
		return this.trackPendingJob(this.executeUpdateTableEntry(fileType, keyWord, rowData));
	}

	private async executeUpdateTableEntry(
		fileType: 'wrong' | 'synonym' | 'sensitive',
		keyWord: string,
		rowData: string[]
	): Promise<boolean> {
		const dictPath = this.plugin.settings.proofreading?.dictionaryPath;
		if (!dictPath || this.isDisposed) return false;

		const paths = this.getResolvedDictFilePaths(dictPath);
		let targetFilePath = paths.wrongFilePath;
		let targetTemplate = paths.wrongTemplate;

		if (fileType === 'synonym') {
			targetFilePath = paths.synonymFilePath;
			targetTemplate = paths.synonymTemplate;
		} else if (fileType === 'sensitive') {
			targetFilePath = paths.sensitiveFilePath;
			targetTemplate = paths.sensitiveTemplate;
		}

		let file = this.app.vault.getAbstractFileByPath(targetFilePath);
		if (!file) {
			await this.ensureTemplateFile(targetFilePath, targetTemplate);
			file = this.app.vault.getAbstractFileByPath(targetFilePath);
		}

		if (!(file instanceof TFile) || this.isDisposed) return false;

		let writeSuccess = false;

		await this.app.vault.process(file, (content) => {
			const updateRes = updateTableInMarkdown(content, fileType, keyWord, rowData);
			if (updateRes.success) {
				writeSuccess = true;
				return updateRes.newContent;
			}
			Logger.warn('[ProofreadingManager] 写入表格条目失败:', updateRes.reason);
			return content;
		});

		if (writeSuccess && !this.isDisposed) {
			await this.loadDictionaries();
		}

		return writeSuccess;
	}

	/**
	 * 获取当前基础错词库状态与元数据信息
	 */
	public getBasicDictInfo(): BasicDictInfo {
		return { ...this.basicDictInfo };
	}

	private getDictDir(): string {
		return `${getPluginDir(this.plugin)}/dict`;
	}

	private getRemoteDictContext(): RemoteDictUpdaterContext {
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- live getter/setter facade keeps ProofreadingManager fields synced
		const self = this;
		return {
			app: this.app,
			getDictDir: () => this.getDictDir(),
			get isDisposed() { return self.isDisposed; },
			get isUpdatingDict() { return self.isUpdatingDict; },
			set isUpdatingDict(v) { self.isUpdatingDict = v; },
			get isUpdatingDeDiDe() { return self.isUpdatingDeDiDe; },
			set isUpdatingDeDiDe(v) { self.isUpdatingDeDiDe = v; },
			dictData: this.dictData,
			get acMatcher() { return self.acMatcher; },
			set acMatcher(v) { self.acMatcher = v; },
			get dedideScanner() { return self.dedideScanner; },
			set dedideScanner(v) { self.dedideScanner = v; },
			get basicDictInfo() { return self.basicDictInfo; },
			set basicDictInfo(v) { self.basicDictInfo = v; },
			get dedideDictInfo() { return self.dedideDictInfo; },
			set dedideDictInfo(v) { self.dedideDictInfo = v; },
			settings: this.plugin.settings,
			saveSettings: () => this.plugin.saveSettings(),
			updateCachedMaxPatternLength: () => this.updateCachedMaxPatternLength(),
			notifyRefresh: () => this.notifyRefresh()
		};
	}

	private async ensureDictDir(): Promise<void> {
		return ensureDictDirOp(this.getRemoteDictContext());
	}

	private async loadBasicWrongWordsCache(): Promise<{ entries: Map<string, WrongWordEntry>; info: BasicDictInfo } | null> {
		return loadBasicWrongWordsCacheOp(this.getRemoteDictContext());
	}

	public async updateBasicDictionary(): Promise<DictUpdateResult> {
		if (this.isDisposed) {
			return {
				status: 'failed',
				failureReason: 'concurrent_error',
				errorMessage: t('common.operation-failed')
			};
		}
		return this.trackPendingJob(executeUpdateBasicDictionaryOp(this.getRemoteDictContext()));
	}

	public getDeDiDeDictInfo(): BasicDictInfo {
		return { ...this.dedideDictInfo };
	}

	private async loadDeDiDeLexiconCache(): Promise<{ lexicon: DeDiDeLexicon; info: BasicDictInfo } | null> {
		return loadDeDiDeLexiconCacheOp(this.getRemoteDictContext());
	}

	public async updateDeDiDeLexicon(): Promise<DictUpdateResult> {
		if (this.isDisposed) {
			return {
				status: 'failed',
				failureReason: 'concurrent_error',
				errorMessage: t('common.operation-failed')
			};
		}
		return this.trackPendingJob(executeUpdateDeDiDeLexiconOp(this.getRemoteDictContext()));
	}
}
