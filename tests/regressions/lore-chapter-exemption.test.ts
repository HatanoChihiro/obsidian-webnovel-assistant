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

		// When explicitly added to strictChapterExceptions, the lore file becomes eligible.
		settings.strictChapterExceptions = ['Book1/Lore/TeamA'];
		(cacheManager as unknown as { _normalizedStrictExceptions: null })._normalizedStrictExceptions = null;

		expect(cacheManager.isEligibleForChapterList(loreFile)).toBe(true);
		expect(ChapterSorter.getAllChapters(app, sorterCtx, 'Book1')).toContain(loreFile);
	});
});
