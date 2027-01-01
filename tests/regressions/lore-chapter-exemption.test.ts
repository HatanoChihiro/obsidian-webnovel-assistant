import { describe, expect, it, vi } from 'vitest';
import { TFile, TFolder, type App } from 'obsidian';
import { CacheManager } from '../../src/services/CacheManager';
import { ChapterSorter, type ChapterSorterContext } from '../../src/services/ChapterSorter';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';

function createFile(path: string, parent: TFolder): TFile {
	const f = new TFile();
	f.path = path;
	f.name = path.split('/').pop() || path;
	f.basename = f.name.replace(/\.md$/i, '');
	f.extension = 'md';
	f.parent = parent;
	return f;
}

function createFolder(path: string, parent: TFolder | null = null): TFolder {
	const folder = new TFolder();
	folder.path = path;
	folder.name = path === '/' ? '' : (path.split('/').pop() || path);
	folder.parent = parent;
	folder.children = [];
	folder.isRoot = () => path === '/';
	return folder;
}

describe('Lore folder chapter rule exemption', () => {
	it('excludes numbered files inside lore folder unless explicitly listed in strictChapterExceptions', () => {
		const root = createFolder('/');
		const bookFolder = createFolder('Book1', root);
		const loreFolder = createFolder('Book1/Lore', bookFolder);
		const teamFolder = createFolder('Book1/Lore/TeamA', loreFolder);
		const loreFile = createFile('Book1/Lore/TeamA/1-HeroA.md', teamFolder);
		const chapterFile = createFile('Book1/1-ChapterOne.md', bookFolder);

		teamFolder.children = [loreFile];
		loreFolder.children = [teamFolder];
		bookFolder.children = [loreFolder, chapterFile];
		root.children = [bookFolder];

		const settings = {
			workspaceFolders: [],
			loreFolderName: 'Lore',
			homepagePath: 'Home.md',
			enableStrictChapterMode: false,
			strictChapterExceptions: [] as string[],
			customSortOrder: {},
			novelInfo: { fileName: 'NovelInfo' },
			foreshadowing: { fileName: 'Foreshadowing' },
			timeline: { fileName: 'Timeline' },
			task: { fileName: 'Tasks' },
			proofreading: { dictionaryPath: 'Proofreading Dictionaries' }
		};

		const pluginMock = {
			manifest: { id: 'web-novel-assistant', dir: '.obsidian/plugins/web-novel-assistant' },
			register: vi.fn(),
			settings,
			homepageManager: { getHomepageFilePath: () => 'Home.md' },
			app: {
				vault: { getAbstractFileByPath: vi.fn(), configDir: '.obsidian' },
				metadataCache: { getFileCache: vi.fn().mockReturnValue(null) }
			}
		} as unknown as WebNovelAssistantPlugin;

		const cacheManager = new CacheManager(pluginMock);
		expect(cacheManager.isFileInLoreFolder(loreFile)).toBe(true);
		expect(cacheManager.isFileInLoreFolder(teamFolder)).toBe(true);
		expect(cacheManager.isFileInLoreFolder(chapterFile)).toBe(false);
		expect(cacheManager.isEligibleForChapterList(loreFile)).toBe(false);
		expect(cacheManager.isEligibleForChapterList(chapterFile)).toBe(true);

		const sorterCtx: ChapterSorterContext = {
			settings,
			getVaultMarkdownFiles: () => [loreFile, chapterFile],
			getTrackedMarkdownFiles: () => [loreFile, chapterFile],
			isFileInStrictChapterException: (f) => cacheManager.isFileInStrictChapterException(f),
			isPluginGeneratedFile: () => false,
			homepageManager: { getHomepageFilePath: () => 'Home.md' }
		};

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === 'Book1' ? bookFolder : null)
			}
		} as unknown as App;

		expect(ChapterSorter.getAllChapters(app, sorterCtx, 'Book1')).toEqual([chapterFile]);

		// When strict chapter mode is enabled and the lore subpath itself is explicitly listed, it becomes eligible.
		settings.enableStrictChapterMode = true;
		settings.strictChapterExceptions = ['Book1/Lore/TeamA'];
		cacheManager.resetLoreCache();

		expect(cacheManager.isEligibleForChapterList(loreFile)).toBe(true);
		expect(ChapterSorter.getAllChapters(app, sorterCtx, 'Book1')).toContain(loreFile);
	});

	it('does not include lore folder files when an ancestor work or category folder is in strictChapterExceptions', () => {
		const root = createFolder('/');
		const categoryFolder = createFolder('小説', root);
		const bookFolder = createFolder('小説/00_作品名', categoryFolder);
		const loreFolder = createFolder('小説/00_作品名/00_設定', bookFolder);
		const specialLoreFolder = createFolder('小説/00_作品名/00_設定/特別', loreFolder);

		const servantLore = createFile('小説/00_作品名/00_設定/サーヴァント.md', loreFolder);
		const masterLore = createFile('小説/00_作品名/00_設定/マスター.md', loreFolder);
		const specialLore = createFile('小説/00_作品名/00_設定/特別/番外.md', specialLoreFolder);
		const prologueChapter = createFile('小説/00_作品名/プロローグ.md', bookFolder);
		const numberedChapter = createFile('小説/00_作品名/01_第一章.md', bookFolder);

		specialLoreFolder.children = [specialLore];
		loreFolder.children = [servantLore, masterLore, specialLoreFolder];
		bookFolder.children = [loreFolder, prologueChapter, numberedChapter];
		categoryFolder.children = [bookFolder];
		root.children = [categoryFolder];

		const settings = {
			workspaceFolders: [],
			loreFolderName: '00_設定',
			homepagePath: 'Home.md',
			enableStrictChapterMode: true,
			strictChapterExceptions: ['小説/00_作品名'],
			customSortOrder: {},
			novelInfo: { fileName: '作品情報' },
			foreshadowing: { fileName: '伏線' },
			timeline: { fileName: 'タイムライン' },
			task: { fileName: 'タスク' },
			proofreading: { dictionaryPath: 'Proofreading Dictionaries' }
		};

		const pluginMock = {
			manifest: { id: 'web-novel-assistant', dir: '.obsidian/plugins/web-novel-assistant' },
			register: vi.fn(),
			settings,
			homepageManager: { getHomepageFilePath: () => 'Home.md' },
			app: {
				vault: { getAbstractFileByPath: vi.fn(), configDir: '.obsidian' },
				metadataCache: { getFileCache: vi.fn().mockReturnValue(null) }
			}
		} as unknown as WebNovelAssistantPlugin;

		const cacheManager = new CacheManager(pluginMock);
		const sorterCtx: ChapterSorterContext = {
			settings,
			getVaultMarkdownFiles: () => [servantLore, masterLore, specialLore, prologueChapter, numberedChapter],
			getTrackedMarkdownFiles: () => [servantLore, masterLore, specialLore, prologueChapter, numberedChapter],
			isFileInStrictChapterException: (f) => cacheManager.isFileInStrictChapterException(f),
			isPluginGeneratedFile: () => false,
			homepageManager: { getHomepageFilePath: () => 'Home.md' }
		};
		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === '小説/00_作品名' ? bookFolder : null)
			}
		} as unknown as App;

		// Work folder in strictChapterExceptions exempts non-numbered chapters, but never its lore subfolder.
		expect(cacheManager.isEligibleForChapterList(prologueChapter)).toBe(true);
		expect(cacheManager.isEligibleForWordCount(prologueChapter)).toBe(true);
		expect(cacheManager.isEligibleForChapterList(servantLore)).toBe(false);
		expect(cacheManager.isEligibleForWordCount(servantLore)).toBe(false);
		expect(cacheManager.isEligibleForChapterList(masterLore)).toBe(false);
		expect(ChapterSorter.getAllChapters(app, sorterCtx, '小説/00_作品名')).toEqual([
			numberedChapter,
			prologueChapter,
		]);

		// Ancestor category folder in strictChapterExceptions also must not leak into lore folder.
		settings.strictChapterExceptions = ['小説'];
		cacheManager.resetLoreCache();
		expect(cacheManager.isEligibleForChapterList(prologueChapter)).toBe(true);
		expect(cacheManager.isEligibleForChapterList(servantLore)).toBe(false);
		expect(ChapterSorter.getAllChapters(app, sorterCtx, '小説/00_作品名')).toEqual([
			numberedChapter,
			prologueChapter,
		]);

		// Explicit lore subpath in strictChapterExceptions only exempts that subpath when strict mode is ON.
		settings.strictChapterExceptions = ['小説/00_作品名/00_設定/特別'];
		cacheManager.resetLoreCache();
		expect(cacheManager.isEligibleForChapterList(specialLore)).toBe(true);
		expect(cacheManager.isEligibleForChapterList(servantLore)).toBe(false);
		expect(ChapterSorter.getAllChapters(app, sorterCtx, '小説/00_作品名')).toContain(specialLore);
		expect(ChapterSorter.getAllChapters(app, sorterCtx, '小説/00_作品名')).not.toContain(servantLore);

		// When strict chapter mode is OFF, stale strictChapterExceptions entries must never include lore files.
		settings.enableStrictChapterMode = false;
		settings.strictChapterExceptions = ['小説/00_作品名', '小説/00_作品名/00_設定', '小説/00_作品名/00_設定/特別'];
		cacheManager.resetLoreCache();
		expect(cacheManager.isEligibleForChapterList(servantLore)).toBe(false);
		expect(cacheManager.isEligibleForChapterList(specialLore)).toBe(false);
		expect(ChapterSorter.getAllChapters(app, sorterCtx, '小説/00_作品名')).not.toContain(servantLore);
		expect(ChapterSorter.getAllChapters(app, sorterCtx, '小説/00_作品名')).not.toContain(specialLore);
	});

	it('excludes numbered custom functional docs and volume-prefixed merged files in getAllChapters', () => {
		const root = createFolder('/');
		const bookFolder = createFolder('00_作品名', root);
		const numberedInfo = createFile('00_作品名/00_作品情報.md', bookFolder);
		const numberedTimeline = createFile('00_作品名/00_タイムライン.md', bookFolder);
		const mergedVolume = createFile('00_作品名/第1卷_合并章节.md', bookFolder);
		const chapterNamedInfo = createFile('00_作品名/第0章 作品信息.md', bookFolder);
		const normalChapter = createFile('00_作品名/第1章 序幕.md', bookFolder);

		bookFolder.children = [numberedInfo, numberedTimeline, mergedVolume, chapterNamedInfo, normalChapter];
		root.children = [bookFolder];

		const settings = {
			workspaceFolders: [],
			loreFolderName: '00_設定',
			homepagePath: 'Home.md',
			enableStrictChapterMode: true,
			strictChapterExceptions: ['00_作品名'],
			customSortOrder: {},
			novelInfo: { fileName: '00_作品情報' },
			foreshadowing: { fileName: '伏線' },
			timeline: { fileName: '00_タイムライン' },
			task: { fileName: 'タスク' },
			proofreading: { dictionaryPath: 'Proofreading Dictionaries' }
		};

		const pluginMock = {
			manifest: { id: 'web-novel-assistant', dir: '.obsidian/plugins/web-novel-assistant' },
			register: vi.fn(),
			settings,
			homepageManager: { getHomepageFilePath: () => 'Home.md' },
			app: {
				vault: { getAbstractFileByPath: vi.fn(), configDir: '.obsidian' },
				metadataCache: { getFileCache: vi.fn().mockReturnValue(null) }
			}
		} as unknown as WebNovelAssistantPlugin;

		const cacheManager = new CacheManager(pluginMock);
		ChapterSorter.setCustomRules([
			{ name: 'Underscore numeric', pattern: '^(\\d+)_', enabled: true },
			{ name: 'Chinese chapter/volume', pattern: '^第(\\d+)[章卷]', enabled: true },
		]);

		try {
			const sorterCtx: ChapterSorterContext = {
				settings,
				getVaultMarkdownFiles: () => [numberedInfo, numberedTimeline, mergedVolume, chapterNamedInfo, normalChapter],
				getTrackedMarkdownFiles: () => [numberedInfo, numberedTimeline, mergedVolume, chapterNamedInfo, normalChapter],
				isFileInStrictChapterException: (f) => cacheManager.isFileInStrictChapterException(f),
				isPluginGeneratedFile: (basename) => cacheManager.isPluginGeneratedFile(basename),
				homepageManager: { getHomepageFilePath: () => 'Home.md' }
			};
			const app = {
				vault: {
					getAbstractFileByPath: (p: string) => (p === '00_作品名' ? bookFolder : null)
				}
			} as unknown as App;

			const chapters = ChapterSorter.getAllChapters(app, sorterCtx, '00_作品名');
			expect(chapters).not.toContain(numberedInfo);
			expect(chapters).not.toContain(numberedTimeline);
			expect(chapters).not.toContain(mergedVolume);
			expect(chapters).toContain(chapterNamedInfo);
			expect(chapters).toContain(normalChapter);
		} finally {
			ChapterSorter.setCustomRules([]);
		}
	});
});
