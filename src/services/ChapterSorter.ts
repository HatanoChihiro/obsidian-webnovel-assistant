import { Logger } from '../utils/Logger';
import type { App, TAbstractFile } from 'obsidian';
import { normalizePath, TFile, TFolder, Vault } from 'obsidian';
import { CHINESE_NUMBERS } from '../constants';
import type { AccurateCountSettings, ChapterNamingRule } from '../types/settings';

import { getDefaultFileName, getDefaultFileNameCandidates } from '../i18n/data-keys';
import { isLoreFileExplicitlyInStrictException } from '../utils/path';

const ZH_NUMERIC_COLLATOR = new Intl.Collator('zh-CN', { numeric: true });

export type ChapterSorterSettings = Pick<
	AccurateCountSettings,
	'homepagePath' | 'loreFolderName' | 'enableStrictChapterMode' | 'customSortOrder'
> & Partial<Pick<AccurateCountSettings, 'strictChapterExceptions'>>;

export interface ChapterSorterContext {
	settings: ChapterSorterSettings;
	getVaultMarkdownFiles(): TFile[];
	getTrackedMarkdownFiles(includeLore?: boolean): TFile[];
	isFileInStrictChapterException(file: TFile): boolean;
	isPluginGeneratedFile(basename: string): boolean;
	homepageManager?: { getHomepageFilePath(): string } | null;
}

interface ChapterSorterFallbackContext {
	settings?: Partial<ChapterSorterSettings>;
	getVaultMarkdownFiles?: () => TFile[];
	getTrackedMarkdownFiles?: (includeLore?: boolean) => TFile[];
	isFileInStrictChapterException?: (file: TFile) => boolean;
	isPluginGeneratedFile?: (basename: string) => boolean;
	homepageManager?: { getHomepageFilePath(): string } | null;
}

export interface ChapterNumberExtraction {
	number: number;
	ruleIndex: number;
	numStr?: string;
	isChinese?: boolean;
	isDecimal?: boolean;
	rulePattern?: string;
}

interface CustomRuleMatch {
	rule: ChapterNamingRule;
	index: number;
	match: RegExpMatchArray;
	numStr?: string;
	structureLength: number;
}

/**
 * 章节排序服务
 * 
 * 提供智能数字排序功能，支持：
 * - 自定义章节命名规则（正则表达式）
 * - 阿拉伯数字：1, 01, 001
 * - 中文数字：一、二、三...九百九十九
 * - 混合格式：第1章、第一章、Chapter 01
 * - 小数点章节：1.1, 49.1
 */
export class ChapterSorter {
	// 中文数字映射表（从常量导入）
	private static readonly chineseToArabic = CHINESE_NUMBERS;

	// 自定义章节命名规则（由插件设置提供）
	private static customRules: ChapterNamingRule[] = [];
	private static _compiledRules: Array<{ rule: ChapterNamingRule; regex: RegExp; index: number }> = [];

	/**
	 * 判定文件是否为功能性文档（如作品信息、伏笔记录、时间线、限时任务、创作主页、设定集、合并章节产物等）
	 */
	static isFunctionalDoc(file: TFile, plugin: ChapterSorterContext): boolean {
		const basename = file.basename;
		if (basename.includes('_合并章节')) return true;

		if (plugin.isPluginGeneratedFile(basename)) return true;

		const homepagePath = plugin.settings.homepagePath || '创作主页.md';
		if (
			file.path === homepagePath ||
			file.name === '创作主页.md' ||
			basename === '创作主页' ||
			(plugin.homepageManager && file.path === plugin.homepageManager.getHomepageFilePath())
		) {
			return true;
		}

		// 检查是否在设定文件夹及其子文件夹中
		if (this.isInLoreFolder(file, plugin)) {
			return true;
		}

		return false;
	}

	private static buildLoreCandidates(plugin: ChapterSorterContext): Set<string> {
		const loreCandidates = new Set<string>();
		if (plugin.settings.loreFolderName) {
			loreCandidates.add(plugin.settings.loreFolderName);
		}
		loreCandidates.add(getDefaultFileName('loreFolderName'));
		for (const cand of getDefaultFileNameCandidates('loreFolderName')) {
			loreCandidates.add(cand);
		}
		return loreCandidates;
	}

	private static isInLoreFolder(
		file: TAbstractFile,
		plugin: ChapterSorterContext,
		precomputedCandidates?: Set<string>
	): boolean {
		const loreCandidates = precomputedCandidates ?? this.buildLoreCandidates(plugin);

		let parent: TFolder | null = file.parent;
		while (parent && !parent.isRoot()) {
			if (loreCandidates.has(parent.name)) {
				return true;
			}
			parent = parent.parent;
		}

		return false;
	}

	/**
	 * 统一获取指定文件夹下的所有章节文件，并按规则和自定义顺序排好序
	 */
	static getAllChapters(app: App, plugin: ChapterSorterContext, folderPath: string): TFile[] {
		let targetFiles: TFile[];
		if (folderPath && folderPath !== '/') {
			const folder = app.vault.getAbstractFileByPath(folderPath);
			if (folder instanceof TFolder) {
				const list: TFile[] = [];
				Vault.recurseChildren(folder, (file: TAbstractFile) => {
					if (file instanceof TFile && file.extension === 'md') {
						list.push(file);
					}
				});
				targetFiles = list;
			} else {
				targetFiles = plugin.getVaultMarkdownFiles().filter(f => f.path.startsWith(folderPath + '/'));
			}
		} else {
			targetFiles = plugin.getTrackedMarkdownFiles();
		}

		const loreCandidates = targetFiles.length > 0 ? this.buildLoreCandidates(plugin) : undefined;
		targetFiles = targetFiles.filter(f => {
			// 设定文件夹下的文件默认不认定为章节（也不受章节命名规则影响），仅当严格模式开启且例外目录显式指向设定目录或其子路径时才放行
			if (this.isInLoreFolder(f, plugin, loreCandidates)) {
				return isLoreFileExplicitlyInStrictException(f.path, plugin.settings);
			}
			// 功能性文档（作品信息、伏笔、时间线、任务、创作主页、合并章节产物等）始终不认定为章节
			if (this.isFunctionalDoc(f, plugin)) {
				return false;
			}
			const isChapter = this.isChapterFile(f.basename);
			if (plugin.settings.enableStrictChapterMode) {
				return isChapter || plugin.isFileInStrictChapterException(f);
			}
			return true;
		});

		const comparator = this.createFileComparator(plugin.settings.customSortOrder || {});
		targetFiles.sort(comparator);
		
		return targetFiles;
	}

	private static isFullChapterSorterContext(
		plugin?: ChapterSorterFallbackContext
	): plugin is ChapterSorterContext {
		return Boolean(
			plugin
			&& plugin.settings
			&& typeof plugin.getVaultMarkdownFiles === 'function'
			&& typeof plugin.getTrackedMarkdownFiles === 'function'
			&& typeof plugin.isFileInStrictChapterException === 'function'
			&& typeof plugin.isPluginGeneratedFile === 'function'
		);
	}

	private static collectFallbackChaptersFromVault(
		app: App,
		settings: Partial<ChapterSorterSettings> | undefined,
		folderPath: string
	): TFile[] {
		const rawFiles: TFile[] = [];
		if (folderPath) {
			const targetFolder = app.vault.getAbstractFileByPath(folderPath);
			if (targetFolder instanceof TFolder) {
				Vault.recurseChildren(targetFolder, (file: TAbstractFile) => {
					if (file instanceof TFile && file.extension === 'md') {
						rawFiles.push(file);
					}
				});
			} else if (typeof app.vault.getRoot === 'function') {
				const prefix = `${folderPath}/`;
				Vault.recurseChildren(app.vault.getRoot(), (file: TAbstractFile) => {
					if (file instanceof TFile && file.extension === 'md' && file.path.startsWith(prefix)) {
						rawFiles.push(file);
					}
				});
			}
		} else if (typeof app.vault.getRoot === 'function') {
			Vault.recurseChildren(app.vault.getRoot(), (file: TAbstractFile) => {
				if (file instanceof TFile && file.extension === 'md') {
					rawFiles.push(file);
				}
			});
		}

		const loreNames = new Set<string>([
			getDefaultFileName('loreFolderName'),
			...getDefaultFileNameCandidates('loreFolderName')
		]);
		if (settings?.loreFolderName) loreNames.add(settings.loreFolderName);

		const generatedBasenames = new Set<string>([
			'创作主页',
			...getDefaultFileNameCandidates('timelineFileName'),
			...getDefaultFileNameCandidates('foreshadowingFileName'),
			...getDefaultFileNameCandidates('novelInfoFileName'),
			...getDefaultFileNameCandidates('taskFileName')
		]);

		return rawFiles
			.filter((file) => {
				const basename = file.basename;
				if (basename.includes('_合并章节')) return false;
				if (generatedBasenames.has(basename)) return false;
				if (settings?.homepagePath && file.path === settings.homepagePath) return false;

				let parent: TFolder | null = file.parent;
				while (parent && !parent.isRoot()) {
					if (loreNames.has(parent.name)) return false;
					parent = parent.parent;
				}
				return true;
			})
			.sort((a, b) => this.compareFiles(a, b));
	}

	/**
	 * 获取指定文件夹下的有序章节列表；在完整上下文缺失、调用异常或可选空结果时降级为 Vault 扫描
	 */
	static getAllChaptersOrFallback(
		app: App,
		plugin: ChapterSorterFallbackContext | undefined,
		folderPath: string,
		options?: { fallbackWhenEmpty?: boolean }
	): TFile[] {
		if (this.isFullChapterSorterContext(plugin)) {
			try {
				const files = this.getAllChapters(app, plugin, folderPath);
				if (!options?.fallbackWhenEmpty || files.length > 0) {
					return files;
				}
			} catch {
				// Fall through to vault scan
			}
		}
		try {
			return this.collectFallbackChaptersFromVault(app, plugin?.settings, folderPath);
		} catch {
			return [];
		}
	}

	static stripWikilink(link: string): string {
		let clean = link.trim();
		if (clean.startsWith('[[') && clean.endsWith(']]')) {
			clean = clean.slice(2, -2).trim();
		}
		const pipeIndex = clean.indexOf('|');
		if (pipeIndex !== -1) clean = clean.slice(0, pipeIndex).trim();
		// Whitespace before an explicit extension belongs to the filename.
		return clean.replace(/\.md$/i, '');
	}

	static extractWikilinkDisplay(link: string): string {
		let clean = link.trim();
		if (clean.startsWith('[[') && clean.endsWith(']]')) {
			clean = clean.slice(2, -2).trim();
		}
		const pipeIndex = clean.indexOf('|');
		if (pipeIndex !== -1) return clean.slice(pipeIndex + 1).trim();

		clean = clean.replace(/\.md$/i, '').trim();
		const lastSlash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
		return lastSlash === -1 ? clean : clean.slice(lastSlash + 1);
	}

	static createReferenceIndex(
		app: App,
		plugin: ChapterSorterContext,
		folderPath: string,
		options?: ChapterReferenceIndexOptions
	): ChapterReferenceIndex {
		return new ChapterReferenceIndex(app, plugin, folderPath, options);
	}

	static resolveChapterFile(
		app: App,
		plugin: ChapterSorterContext,
		folderPath: string,
		rawLink: string,
		options?: ChapterReferenceIndexOptions
	): TFile | null {
		return this.createReferenceIndex(app, plugin, folderPath, options).resolve(rawLink);
	}

	static generateChapterLinktext(
		app: App,
		plugin: ChapterSorterContext,
		file: TFile,
		folderPath: string,
		options?: { sourcePath?: string; eligibleChapters?: TFile[]; useAlias?: boolean }
	): string {
		// Keep the extension so list/link trimming cannot erase filename whitespace.
		if (file.basename !== file.basename.trim()) {
			return options?.useAlias ? `${file.path}|${file.basename}` : file.path;
		}
		const chapters = options?.eligibleChapters ?? this.getAllChapters(app, plugin, folderPath);
		const sameNameCount = chapters.filter(
			chapter => chapter.basename.toLowerCase().trim() === file.basename.toLowerCase().trim()
		).length;
		if (sameNameCount <= 1) return file.basename;

		let linktext = options?.sourcePath
			? app.metadataCache.fileToLinktext(file, options.sourcePath, false)
			: '';
		linktext = this.stripWikilink(linktext);
		if (!linktext || linktext === file.basename) {
			const normalizedFolder = folderPath && folderPath !== '/'
				? normalizePath(folderPath).replace(/^\/+|\/+$/g, '')
				: '';
			linktext = normalizedFolder && file.path.startsWith(`${normalizedFolder}/`)
				? file.path.slice(normalizedFolder.length + 1).replace(/\.md$/i, '')
				: file.path.replace(/\.md$/i, '');
		}

		return options?.useAlias ? `${linktext}|${file.basename}` : linktext;
	}

	/**
	 * 设置自定义章节命名规则
	 * 会对用户输入的正则表达式进行预编译验证，过滤掉无效规则，
	 * 并限制模式长度，降低灾难性回溯（ReDoS）导致 UI 冻结的风险。
	 */
	static setCustomRules(rules: ChapterNamingRule[]) {
		this._compiledRules = [];
		this.customRules = rules.filter(rule => {
			if (!rule.enabled) return true;
			if (rule.pattern.length > 200) {
				Logger.warn(`[ChapterSorter] 正则表达式过长（>200字符），已跳过: "${rule.name}"`);
				return false;
			}
			try {
				const regex = new RegExp(rule.pattern, 'i');
				this._compiledRules.push({ rule, regex, index: this._compiledRules.length });
				return true;
			} catch {
				Logger.error(`[ChapterSorter] 无效的正则表达式，已跳过规则 "${rule.name}": ${rule.pattern}`);
				return false;
			}
		});
	}

	/**
	 * 解析中文数字（支持一到九百九十九）
	 */
	private static parseChineseNumber(str: string): number {
		let result = 0;
		let temp = 0;
		
		for (let i = 0; i < str.length; i++) {
			const char = str[i];
			const num = char in this.chineseToArabic ? this.chineseToArabic[char as keyof typeof this.chineseToArabic] : undefined;
			
			if (num !== undefined) {
				// 数字字符
				if (num === 0) {
					// 零：跳过
					continue;
				} else if (num < 10) {
					// 个位数字
					temp = num;
				} else if (num === 10) {
					// 十
					if (temp === 0) {
						// 单独的"十"或"十X"格式
						temp = 1;
					}
					result += temp * 10;
					temp = 0;
				} else if (num === 100) {
					// 百
					if (temp === 0) {
						temp = 1;
					}
					result += temp * 100;
					temp = 0;
				}
			}
		}
		
		// 加上剩余的个位数
		result += temp;
		
		return result;
	}

	private static getTitleSeparatorPrefix(value: string): string {
		return value.match(/^[\s\-–—_:：,，、.。·/\\|;；!！?？(（\u005B【「『《〈]+/)?.[0] ?? '';
	}

	/**
	 * 提取规则匹配中属于编号格式的后缀，并保留紧随其后的标题分隔符。
	 * 单位由用户规则本身定义。
	 */
	private static getRuleStructure(match: RegExpMatchArray, numStr: string): { suffix: string; length: number } {
		const matchStr = match[0];
		const numIndex = matchStr.indexOf(numStr);
		if (numIndex < 0) return { suffix: '', length: 0 };

		const numEnd = numIndex + numStr.length;
		const matchedSuffix = matchStr.slice(numEnd);
		const titleSeparatorIndex = matchedSuffix.search(/[\s\-–—_:：,，、.。·/\\|;；!！?？(（\u005B【「『《〈]/);
		const structureSuffix = titleSeparatorIndex >= 0
			? matchedSuffix.slice(0, titleSeparatorIndex)
			: matchedSuffix;
		const titleSeparator = titleSeparatorIndex >= 0
			? this.getTitleSeparatorPrefix(matchedSuffix.slice(titleSeparatorIndex))
			: '';

		return {
			suffix: structureSuffix + titleSeparator,
			length: numEnd + structureSuffix.length
		};
	}

	/**
	 * 返回所有从文件名开头命中的自定义规则。
	 * 匹配到更完整编号结构的规则优先；完整度相同时保持设置中的原有顺序。
	 */
	private static getCustomRuleMatches(basename: string): CustomRuleMatch[] {
		const matches: CustomRuleMatch[] = [];

		for (const { rule, regex, index } of this._compiledRules) {
			try {
				const match = basename.match(regex);
				if (!match || match.index !== 0) continue;

				const numStr = match.slice(1).find(value => value !== undefined && value !== '');
				const structureLength = numStr
					? this.getRuleStructure(match, numStr).length
					: match[0].length;
				matches.push({ rule, index, match, numStr, structureLength });
			} catch (error) {
				Logger.error(`[ChapterSorter] 自定义规则匹配失败: ${rule.pattern}`, error);
			}
		}

		return matches.sort((a, b) =>
			b.structureLength - a.structureLength || a.index - b.index
		);
	}


	/**
	 * 从文件名中提取章节编号（使用自定义规则）
	 * 
	 * @returns { number: 章节编号, ruleIndex: 规则索引, numStr: 数字字符串, isChinese: 是否中文, isDecimal: 是否小数, rulePattern: 规则正则 } 或 null
	 */
	static extractChapterNumber(filename: string): ChapterNumberExtraction | null {
		// 移除文件扩展名
		const basename = filename.replace(/\.md$/i, '');

		// 如果有自定义规则，优先使用
		if (this.customRules && this.customRules.length > 0) {
			const bestMatch = this.getCustomRuleMatches(basename)[0];
			if (bestMatch) {
				const { rule, index, numStr } = bestMatch;
				if (numStr) {
					// 检查是否是小数点格式
					if (numStr.includes('.')) {
						const num = parseFloat(numStr);
						if (!isNaN(num)) {
							return { number: num, ruleIndex: index, numStr, isDecimal: true, rulePattern: rule.pattern };
						}
					}

					// 检查是否是阿拉伯数字
					const arabicNum = parseInt(numStr, 10);
					if (!isNaN(arabicNum)) {
						return { number: arabicNum, ruleIndex: index, numStr, isDecimal: false, rulePattern: rule.pattern };
					}

					// 尝试解析中文数字
					const chineseNum = this.parseChineseNumber(numStr);
					if (chineseNum > 0) {
						return { number: chineseNum, ruleIndex: index, numStr, isChinese: true, isDecimal: false, rulePattern: rule.pattern };
					}
				}

				// 规则匹配但没有捕获组，或捕获组不是数字时，视为具名章节。
				return { number: -1, ruleIndex: index, rulePattern: rule.pattern };
			}
			// 如果启用了自定义规则但都不匹配，返回 null（不参与排序）
			return null;
		}

		// 没有自定义规则时，使用默认逻辑（向后兼容）
		// 尝试匹配阿拉伯数字格式（要求至少包含前缀或单位，避免把纯数字误判为章节）
		const arabicMatch = basename.match(/^(?:(?:第\s*|chapter\s*|ch\s*)(\d+(?:\.\d+)?)(?:[章节節回卷部册冊篇\s-]|$)|(?:第\s*|chapter\s*|ch\s*)?(\d+(?:\.\d+)?)(?:[章节節回卷部册冊篇]+))/i);
		if (arabicMatch) {
			const numStr = arabicMatch[1] || arabicMatch[2];
			const num = parseFloat(numStr);
			if (!isNaN(num)) {
				return { number: num, ruleIndex: 0, numStr, isDecimal: numStr.includes('.') };
			}
		}
		// 尝试匹配中文数字格式（要求至少包含前缀或单位，避免把纯数字误判为章节）
		const chineseMatch = basename.match(/^(?:第([零一二三四五六七八九十百千万萬壹贰貳叁參肆伍陆陸柒捌玖拾佰仟〇]+)(?:[章节節回卷部册冊篇]|$)|(?:第)?([零一二三四五六七八九十百千万萬壹贰貳叁參肆伍陆陸柒捌玖拾佰仟〇]+)[章节節回卷部册冊篇]+)/);
		if (chineseMatch) {
			const numStr = chineseMatch[1] || chineseMatch[2];
			const num = this.parseChineseNumber(numStr);
			if (num > 0) {
				return { number: num, ruleIndex: 1, numStr, isChinese: true, isDecimal: false };
			}
		}
		
		// 无法识别章节编号
		return null;
	}

	/**
	 * 私有智能排序比较逻辑（接收已预先解析的章节抽取结果，避免二次提取）
	 */
	private static compareParsedFiles(
		a: TAbstractFile,
		b: TAbstractFile,
		aChapter: ChapterNumberExtraction | null,
		bChapter: ChapterNumberExtraction | null
	): number {
		// 2. 都有章节编号：先按规则索引排序，再按编号排序
		if (aChapter !== null && bChapter !== null) {
			// 先按规则索引排序（规则顺序决定大块排序）
			if (aChapter.ruleIndex !== bChapter.ruleIndex) {
				return aChapter.ruleIndex - bChapter.ruleIndex;
			}
			// 同一规则内按编号排序
			if (aChapter.number !== bChapter.number) {
				return aChapter.number - bChapter.number;
			}
			
			// 编号和规则都相同，此时再判定文件夹优先
			const aIsFolder = a instanceof TFolder;
			const bIsFolder = b instanceof TFolder;
			if (aIsFolder && !bIsFolder) return -1;
			if (!aIsFolder && bIsFolder) return 1;
			
			// 最后按文件名排序
			return ZH_NUMERIC_COLLATOR.compare(a.name, b.name);
		}
		
		// 3. 只有一个有章节编号：有编号的排在前面
		if (aChapter !== null) return -1;
		if (bChapter !== null) return 1;
		
		// 4. 都没有章节编号：此时判定文件夹优先
		const aIsFolder = a instanceof TFolder;
		const bIsFolder = b instanceof TFolder;
		if (aIsFolder && !bIsFolder) return -1;
		if (!aIsFolder && bIsFolder) return 1;
		
		// 5. 保持原始顺序
		return ZH_NUMERIC_COLLATOR.compare(a.name, b.name);
	}

	/**
	 * 智能排序比较函数
	 *
	 * 排序规则：
	 * 1. 文件夹优先于文件
	 * 2. 按规则索引分组（规则顺序决定大块排序）
	 * 3. 同一规则内按章节编号排序
	 * 4. 无章节编号的文件保持原始顺序
	 */
	static compareFiles(a: TAbstractFile, b: TAbstractFile): number {
		const aChapter = ChapterSorter.extractChapterNumber(a.name);
		const bChapter = ChapterSorter.extractChapterNumber(b.name);
		return ChapterSorter.compareParsedFiles(a, b, aChapter, bChapter);
	}

	/**
	 * 私有自定义排序比较逻辑（接收已预先解析的章节抽取结果）
	 */
	private static compareParsedFilesWithCustomOrder(
		a: TAbstractFile,
		b: TAbstractFile,
		customOrder: Record<string, number>,
		aChapter: ChapterNumberExtraction | null,
		bChapter: ChapterNumberExtraction | null
	): number {
		// 如果两者都是章节，按照章节的内部智能规则对比
		if (aChapter !== null && bChapter !== null) {
			return this.compareParsedFiles(a, b, aChapter, bChapter);
		}

		const getSortData = (file: TAbstractFile, isChap: boolean) => {
			let pathForOrder = file.path;
			if (isChap) {
				const parentPath = file.parent ? file.parent.path : '/';
				pathForOrder = parentPath === '/' ? '/__CHAPTER_BLOCK__' : `${parentPath}/__CHAPTER_BLOCK__`;
			}
			const order = customOrder[pathForOrder];
			return { 
				hasOrder: order !== undefined, 
				order: order !== undefined ? order : (isChap ? 0 : 1) // 默认章节块优先级(0)高于普通文件(1)
			};
		};

		const aData = getSortData(a, aChapter !== null);
		const bData = getSortData(b, bChapter !== null);

		// 如果两者都被手动拖拽过，按拖拽顺序
		if (aData.hasOrder && bData.hasOrder) return aData.order - bData.order;
		// 如果只有一方被拖拽过，有明确顺序的优先
		if (aData.hasOrder) return -1;
		if (bData.hasOrder) return 1;

		// 都没有被拖拽过，比较默认优先级（章节块 0 vs 普通文件 1）
		if (aData.order !== bData.order) return aData.order - bData.order;

		// 如果是同类型（比如都是普通文件），按文件名拼音/数字排序
		return ZH_NUMERIC_COLLATOR.compare(a.name, b.name);
	}

	/**
	 * 创建单次排序通用的比较器工厂函数。
	 * 在该次排序过程中按文件名缓存 extractChapterNumber 提取结果，避免 O(N log N) 重复正则匹配。
	 */
	static createFileComparator(
		customOrder: Record<string, number> = {}
	): (a: TAbstractFile, b: TAbstractFile) => number {
		const cache = new Map<string, ChapterNumberExtraction | null>();
		const getExtraction = (name: string): ChapterNumberExtraction | null => {
			if (cache.has(name)) {
				return cache.get(name)!;
			}
			const parsed = ChapterSorter.extractChapterNumber(name);
			cache.set(name, parsed);
			return parsed;
		};

		return (a: TAbstractFile, b: TAbstractFile): number => {
			const aChapter = getExtraction(a.name);
			const bChapter = getExtraction(b.name);
			return ChapterSorter.compareParsedFilesWithCustomOrder(a, b, customOrder, aChapter, bChapter);
		};
	}

	/**
	 * 将数字转换为中文数字（支持 1-9999）
	 */
	static toChineseNumber(num: number, useUppercase: boolean = false, isTraditional: boolean = false): string {
		if (num === 0) return '零';
		const numStr = num.toString();
		const chars = useUppercase 
			? (isTraditional
				? ['零', '壹', '貳', '參', '肆', '伍', '陸', '柒', '捌', '玖']
				: ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'])
			: ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
		const units = useUppercase
			? (isTraditional
				? ['', '拾', '佰', '仟', '萬']
				: ['', '拾', '佰', '仟', '万'])
			: ['', '十', '百', '千', '万'];
		
		let result = '';
		for (let i = 0; i < numStr.length; i++) {
			const n = parseInt(numStr[i]);
			const unit = units[numStr.length - 1 - i];
			if (n === 0) {
				if (result.length > 0 && result[result.length - 1] !== '零' && i !== numStr.length - 1) {
					result += '零';
				}
			} else {
				// 处理 "一十" 为 "十" (e.g. 15 -> 十五)
				if (n === 1 && unit === '十' && i === 0 && numStr.length === 2) {
					result += unit;
				} else {
					result += chars[n] + unit;
				}
			}
		}
		if (result.endsWith('零') && result.length > 1) {
			result = result.slice(0, -1);
		}
		return result;
	}

	/**
	 * 根据匹配结果与数字文本生成下一章文件名
	 */
	private static generateNextFromMatch(
		basename: string,
		match: RegExpMatchArray,
		numStr: string,
		siblingNames: string[]
	): string | null {
		const matchStart = match.index ?? 0;
		const matchStr = match[0];
		const numIndexInMatch = matchStr.indexOf(numStr);
		const numStartInBasename = matchStart + (numIndexInMatch >= 0 ? numIndexInMatch : basename.indexOf(numStr));
		
		if (numStartInBasename < 0) return null;

		const prefix = basename.slice(0, numStartInBasename);
		const matchEndInBasename = matchStart + matchStr.length;
		const ruleStructure = this.getRuleStructure(match, numStr).suffix;
		const titleSeparatorAfterMatch = this.getTitleSeparatorPrefix(basename.slice(matchEndInBasename));
		const unitAndStructural = ruleStructure + titleSeparatorAfterMatch;

		// 1. 小数点数字格式 (如 1.1, 49.1)
		if (numStr.includes('.')) {
			const parts = numStr.split('.');
			if (parts.length === 2) {
				const mainNum = parseInt(parts[0], 10);
				const subNum = parseInt(parts[1], 10);
				if (!isNaN(mainNum) && !isNaN(subNum)) {
					const nextNumStr = subNum >= 9 ? `${mainNum + 1}.0` : `${mainNum}.${subNum + 1}`;
					return `${prefix}${nextNumStr}${unitAndStructural}.md`;
				}
			}
		}

		// 2. 阿拉伯数字格式 (如 1, 01, 001)
		const arabicNum = parseInt(numStr, 10);
		if (!isNaN(arabicNum) && /^\d+$/.test(numStr)) {
			const nextNum = arabicNum + 1;
			let paddingLength = numStr.length;
			const maxChapter = siblingNames.reduce((max, name) => {
				const m = name.match(/^([^0-9]*)(\d+)/);
				if (m && m[1].toLowerCase() === prefix.toLowerCase()) {
					return Math.max(max, parseInt(m[2], 10));
				}
				return max;
			}, 0);
			if (maxChapter >= 100 && paddingLength < 3) paddingLength = 3;
			else if (maxChapter >= 10 && paddingLength < 2) paddingLength = 2;

			const nextNumStr = nextNum.toString().padStart(paddingLength, '0');
			return `${prefix}${nextNumStr}${unitAndStructural}.md`;
		}

		// 3. 中文数字格式 (如 一, 二, 十, 第一)
		const chineseNum = this.parseChineseNumber(numStr);
		if (chineseNum > 0) {
			const useUppercase = /[壹贰貳叁參肆伍陆陸柒捌玖拾佰仟萬]/.test(numStr);
			const isTraditional = /[貳參陸萬]/.test(numStr);
			const nextNumStr = this.toChineseNumber(chineseNum + 1, useUppercase, isTraditional);
			return `${prefix}${nextNumStr}${unitAndStructural}.md`;
		}

		return null;
	}

	/**
	 * 根据当前文件名生成下一章的文件名
	 * 支持用户自定义章节规则（优先）及默认格式（阿拉伯数字、中文数字、小数点）
	 * @returns 新文件名（含 .md），或 null 表示无法识别
	 */
	static getNextChapterName(basename: string, siblingNames: string[]): string | null {
		// 1. 如果配置了用户自定义章节命名规则，优先使用自定义规则匹配生成，确保设置中的规则真正生效
		if (this._compiledRules && this._compiledRules.length > 0) {
			for (const { rule, match, numStr } of this.getCustomRuleMatches(basename)) {
				try {
					if (numStr) {
						const result = this.generateNextFromMatch(basename, match, numStr, siblingNames);
						if (result) return result;
					}
				} catch (e) {
					Logger.error(`[ChapterSorter] 自定义规则生成下一章失败: ${rule.pattern}`, e);
				}
			}
		}

		// 2. 没有匹配自定义规则时，使用默认正则表达式格式兜底
		// 优先尝试小数点格式：1.1、49.1 等（只计算小数点后一位）
		const decimalMatch = basename.match(/^([^0-9]*)(\d+)\.(\d+)(.*)$/);
		if (decimalMatch) {
			const prefix = decimalMatch[1];
			const mainNum = parseInt(decimalMatch[2], 10);
			const subNum = parseInt(decimalMatch[3], 10);
			const suffix = decimalMatch[4];
			
			// 小数点后一位到 9 就进位到下一个主章节
			if (subNum >= 9) {
				return `${prefix}${mainNum + 1}.0${suffix}.md`;
			} else {
				return `${prefix}${mainNum}.${subNum + 1}${suffix}.md`;
			}
		}

		// 尝试阿拉伯数字格式：第1章、第01章、Chapter 1 等
		const arabicMatch = basename.match(/^([^0-9]*)(\d+)([章节節回卷部册冊篇]?)(.*)$/);
		if (arabicMatch) {
			const prefix = arabicMatch[1];
			const currentNumStr = arabicMatch[2];
			const unit = arabicMatch[3];
			const suffix = arabicMatch[4];
			const nextNum = parseInt(currentNumStr, 10) + 1;

			// 提取结构性后缀（如闭合括号、空格、冒号、破折号等），丢弃具体的章节标题
			const structuralSuffixMatch = suffix.match(/^([ \-_:：，、.)）\]】]*)/);
			const structuralSuffix = structuralSuffixMatch ? structuralSuffixMatch[1] : '';

			// 智能补零：检测同级文件夹中的最大章节数
			let paddingLength = currentNumStr.length;
			const maxChapter = siblingNames.reduce((max, name) => {
				const m = name.match(/^([^0-9]*)(\d+)/);
				if (m && m[1].toLowerCase() === prefix.toLowerCase()) {
					return Math.max(max, parseInt(m[2], 10));
				}
				return max;
			}, 0);
			if (maxChapter >= 100 && paddingLength < 3) paddingLength = 3;
			else if (maxChapter >= 10 && paddingLength < 2) paddingLength = 2;

			const nextNumStr = nextNum.toString().padStart(paddingLength, '0');
			return `${prefix}${nextNumStr}${unit}${structuralSuffix}.md`;
		}

		// 尝试中文数字格式：第一章、第二十三章 等
		const chineseMatch = basename.match(/^([^零一二三四五六七八九十百千万萬壹贰貳叁參肆伍陆陸柒捌玖拾佰仟〇]*)([零一二三四五六七八九十百千万萬壹贰貳叁參肆伍陆陸柒捌玖拾佰仟〇]+)([章节節回卷部册冊篇]?)(.*)$/);
		if (chineseMatch) {
			const prefix = chineseMatch[1];
			const currentNumStr = chineseMatch[2];
			const unit = chineseMatch[3];
			const suffix = chineseMatch[4];
			const currentNum = this.parseChineseNumber(currentNumStr);
			if (currentNum === 0) return null;
			
			const useUppercase = /[壹贰貳叁參肆伍陆陸柒捌玖拾佰仟萬]/.test(currentNumStr);
			const isTraditional = /[貳參陸萬]/.test(currentNumStr);
			const nextNumStr = this.toChineseNumber(currentNum + 1, useUppercase, isTraditional);
			
			const structuralSuffixMatch = suffix.match(/^([ \-_:：，、.)）\]】]*)/);
			const structuralSuffix = structuralSuffixMatch ? structuralSuffixMatch[1] : '';
			
			return `${prefix}${nextNumStr}${unit}${structuralSuffix}.md`;
		}

		return null;
	}

	/**
	 * 将章节文件名（不含扩展名）中的章节编号替换为新整数编号，保留原有前缀、单位、分隔符、零填充与标题。
	 * 若文件名无法识别为整数章节编号（含小数章节或无编号章节），返回 null。
	 */
	static replaceChapterNumber(basename: string, newNumber: number): string | null {
		if (!Number.isInteger(newNumber) || newNumber < 0) return null;

		const formatReplacement = (numStr: string): string | null => {
			if (numStr.includes('.')) return null;

			if (/^\d+$/.test(numStr)) {
				const raw = newNumber.toString();
				if (numStr.startsWith('0') && raw.length < numStr.length) {
					return raw.padStart(numStr.length, '0');
				}
				return raw;
			}

			const chineseNum = this.parseChineseNumber(numStr);
			if (chineseNum > 0 && newNumber > 0) {
				const useUppercase = /[壹贰貳叁參肆伍陆陸柒捌玖拾佰仟萬]/.test(numStr);
				const isTraditional = /[貳參陸萬]/.test(numStr);
				return this.toChineseNumber(newNumber, useUppercase, isTraditional);
			}

			return null;
		};

		const applyMatch = (match: RegExpMatchArray, numStr: string): string | null => {
			const replacement = formatReplacement(numStr);
			if (!replacement) return null;

			const matchStart = match.index ?? 0;
			const matchStr = match[0];
			const numIndexInMatch = matchStr.indexOf(numStr);
			const numStart = matchStart + (numIndexInMatch >= 0 ? numIndexInMatch : basename.indexOf(numStr));
			if (numStart < 0) return null;

			return basename.slice(0, numStart) + replacement + basename.slice(numStart + numStr.length);
		};

		if (this.customRules && this.customRules.length > 0) {
			const bestMatch = this.getCustomRuleMatches(basename)[0];
			if (!bestMatch || !bestMatch.numStr) return null;
			return applyMatch(bestMatch.match, bestMatch.numStr);
		}

		const arabicMatch = basename.match(/^(?:(?:第\s*|chapter\s*|ch\s*)(\d+(?:\.\d+)?)(?:[章节節回卷部册冊篇\s-]|$)|(?:第\s*|chapter\s*|ch\s*)?(\d+(?:\.\d+)?)(?:[章节節回卷部册冊篇]+))/i);
		if (arabicMatch) {
			const numStr = arabicMatch[1] || arabicMatch[2];
			if (numStr) {
				return applyMatch(arabicMatch, numStr);
			}
		}

		const chineseMatch = basename.match(/^(?:第([零一二三四五六七八九十百千万萬壹贰貳叁參肆伍陆陸柒捌玖拾佰仟〇]+)(?:[章节節回卷部册冊篇]|$)|(?:第)?([零一二三四五六七八九十百千万萬壹贰貳叁參肆伍陆陸柒捌玖拾佰仟〇]+)[章节節回卷部册冊篇]+)/);
		if (chineseMatch) {
			const numStr = chineseMatch[1] || chineseMatch[2];
			if (numStr) {
				return applyMatch(chineseMatch, numStr);
			}
		}

		return null;
	}

	/**
	 * 测试文件名是否包含章节编号
	 */
	static isChapterFile(filename: string): boolean {
		return this.extractChapterNumber(filename) !== null;
	}
}

export interface ChapterReferenceIndexOptions {
	eligibleChapters?: TFile[];
	sourcePath?: string;
}

export interface ChapterReferenceResolver {
	resolve(rawLink: string): TFile | null;
}

export class ChapterReferenceIndex implements ChapterReferenceResolver {
	private readonly basenameMap = new Map<string, TFile[]>();
	private readonly pathMap = new Map<string, TFile[]>();
	private readonly filePathMap = new Map<string, TFile>();
	private readonly app: App;
	private readonly sourcePath?: string;

	constructor(
		app: App,
		plugin: ChapterSorterContext,
		folderPath: string,
		options?: ChapterReferenceIndexOptions
	) {
		this.app = app;
		this.sourcePath = options?.sourcePath;
		const chapters = options?.eligibleChapters ?? ChapterSorter.getAllChapters(app, plugin, folderPath);
		const normalizedFolder = folderPath && folderPath !== '/'
			? normalizePath(folderPath).replace(/^\/+|\/+$/g, '').toLowerCase()
			: '';

		for (const file of chapters) {
			this.filePathMap.set(file.path, file);

			const baseKey = file.basename.toLowerCase().trim();
			let baseList = this.basenameMap.get(baseKey);
			if (!baseList) {
				baseList = [];
				this.basenameMap.set(baseKey, baseList);
			}
			baseList.push(file);

			const normalizedPath = normalizePath(file.path).replace(/\.md$/i, '').toLowerCase();
			const pathKeys = new Set<string>();
			pathKeys.add(normalizedPath);

			if (normalizedFolder && normalizedPath.startsWith(normalizedFolder + '/')) {
				pathKeys.add(normalizedPath.slice(normalizedFolder.length + 1));
			}

			const segments = normalizedPath.split('/');
			for (let i = 1; i < segments.length; i++) {
				pathKeys.add(segments.slice(i).join('/'));
			}

			for (const key of pathKeys) {
				let pathList = this.pathMap.get(key);
				if (!pathList) {
					pathList = [];
					this.pathMap.set(key, pathList);
				}
				pathList.push(file);
			}
		}
	}

	resolve(rawLink: string): TFile | null {
		const linkpath = ChapterSorter.stripWikilink(rawLink);
		if (!linkpath) return null;

		const normalizedLink = normalizePath(linkpath).toLowerCase();
		const hasPath = linkpath.includes('/') || linkpath.includes('\\');

		if (hasPath) {
			const pathMatches = this.pathMap.get(normalizedLink);
			if (pathMatches && pathMatches.length === 1) {
				return pathMatches[0];
			}
			if (pathMatches && pathMatches.length > 1) {
				return null;
			}

			if (this.sourcePath) {
				const dest = this.app.metadataCache.getFirstLinkpathDest(linkpath, this.sourcePath);
				if (dest instanceof TFile) {
					return this.filePathMap.get(dest.path) ?? null;
				}
			}
			return null;
		}

		const basenameMatches = this.basenameMap.get(normalizedLink.trim());
		return basenameMatches && basenameMatches.length === 1 ? basenameMatches[0] : null;
	}
}
