import { describe, expect, it, vi } from 'vitest';
import { TFile, TFolder, type App } from 'obsidian';
import { CharacterManager } from '../../src/services/CharacterManager';
import {
	hasExplicitSingleLoreProperty,
	hasMeaningfulSingleLoreBody,
	isExplicitSingleFileLoreContent,
	isSingleFileLoreFrontmatter
} from '../../src/utils/validation';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';

function createFolder(path: string, parent: TFolder | null = null): TFolder {
	const folder = new TFolder();
	folder.path = path;
	folder.name = path === '/' ? '' : (path.split('/').pop() || path);
	folder.parent = parent;
	folder.children = [];
	folder.isRoot = () => path === '/';
	return folder;
}

function createFile(path: string, parent: TFolder): TFile {
	const file = new TFile();
	file.path = path;
	file.name = path.split('/').pop() || path;
	file.basename = file.name.replace(/\.md$/i, '');
	file.extension = 'md';
	file.parent = parent;
	return file;
}

describe('Single-file lore frontmatter, creation, and legacy migration', () => {
	it('recognizes single-lore property and ignores ## headings when flagged', () => {
		expect(isSingleFileLoreFrontmatter({ 'single-lore': true })).toBe(true);
		expect(isSingleFileLoreFrontmatter({ 'single-lore': false })).toBe(false);
		expect(hasExplicitSingleLoreProperty({ 'single-lore': false })).toBe(true);
		expect(isExplicitSingleFileLoreContent('---\nsingle-lore: true\n---\n\n# HeroA\n\n## Section\nBody', null)).toBe(true);
		expect(hasMeaningfulSingleLoreBody('---\naliases: [A]\n---\n\n# HeroA\n\n')).toBe(false);
		expect(hasMeaningfulSingleLoreBody('---\naliases: [A]\n---\n\n# HeroA\n\nReal bio text.')).toBe(true);
	});

	it('parses a file marked single-lore: true as a single entry even with ## headings inside', async () => {
		const root = createFolder('/');
		const loreFolder = createFolder('Book1/Lore', root);
		const file = createFile('Book1/Lore/HeroA.md', loreFolder);
		const content = '---\nsingle-lore: true\n---\n\n# HeroA\n\n## Background\nDetails.\n\n## Abilities\nSkill.\n';

		const app = {
			vault: {
				cachedRead: vi.fn().mockResolvedValue(content),
				getAbstractFileByPath: vi.fn().mockReturnValue(file)
			},
			metadataCache: {
				getFileCache: vi.fn().mockReturnValue({
					frontmatter: { 'single-lore': true },
					headings: [
						{ level: 1, heading: 'HeroA', position: { start: { line: 4 }, end: { line: 4 } } },
						{ level: 2, heading: 'Background', position: { start: { line: 6 }, end: { line: 6 } } },
						{ level: 2, heading: 'Abilities', position: { start: { line: 9 }, end: { line: 9 } } }
					]
				})
			}
		} as unknown as App;

		const plugin = {
			settings: { loreFolderName: 'Lore', seriesLoreFolderName: 'Series' },
			isUnloading: false
		} as unknown as WebNovelAssistantPlugin;

		const manager = new CharacterManager(app, plugin);
		const parsed = await (manager as unknown as {
			parseLoreFile(f: TFile): Promise<Array<{ key: string; entry: { heading: string } }>>;
		}).parseLoreFile(file);

		expect(parsed.map(p => p.entry.heading)).toEqual(['HeroA']);
	});

	it('creates single-file lore with single-lore frontmatter and preserves template ## headings', async () => {
		const root = createFolder('/');
		const bookFolder = createFolder('Book1', root);
		const loreFolder = createFolder('Book1/Lore', bookFolder);
		const createSpy = vi.fn().mockResolvedValue(undefined);
		const createdFolders: string[] = [];

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((p: string) => {
					if (p === 'Book1/Lore') return loreFolder;
					if (p === 'Book1') return bookFolder;
					return null;
				}),
				createFolder: vi.fn(async (p: string) => { createdFolders.push(p); }),
				create: createSpy
			},
			metadataCache: {
				getFileCache: vi.fn().mockReturnValue(null)
			}
		} as unknown as App;

		const plugin = {
			settings: { loreFolderName: 'Lore', seriesLoreFolderName: 'Series' },
			isUnloading: false
		} as unknown as WebNovelAssistantPlugin;

		const manager = new CharacterManager(app, plugin);
		vi.spyOn(manager, 'rebuildCache').mockResolvedValue(undefined);

		const ok = await manager.createLoreEntry(
			'Book1',
			'Factions/TeamA',
			'HeroB',
			'HB',
			'Mage',
			'Short description.',
			[],
			undefined,
			'## Template Section\nKeep this heading.',
			undefined,
			undefined,
			{ singleFile: true }
		);

		expect(ok).toBe(true);
		expect(createdFolders).toContain('Book1/Lore/Factions/TeamA');
		expect(createSpy).toHaveBeenCalledTimes(1);
		const [createdPath, createdContent] = createSpy.mock.calls[0] as [string, string];
		expect(createdPath).toBe('Book1/Lore/Factions/TeamA/HeroB.md');
		expect(createdContent).toContain('---\nsingle-lore: true\n---');
		expect(createdContent).toContain('# HeroB');
		expect(createdContent).toContain('## Template Section');
	});

	it('auto-migrates legacy single-file lore with meaningful body and respects explicit single-lore: false', async () => {
		const root = createFolder('/');
		const loreFolder = createFolder('Book1/Lore', root);
		const legacyFile = createFile('Book1/Lore/LegacyHero.md', loreFolder);
		const emptyFile = createFile('Book1/Lore/EmptyDraft.md', loreFolder);
		const optedOutFile = createFile('Book1/Lore/OptedOut.md', loreFolder);

		const fileContents: Record<string, string> = {
			[legacyFile.path]: '# LegacyHero\n\nSome real character lore.',
			[emptyFile.path]: '# EmptyDraft\n\n',
			[optedOutFile.path]: '---\nsingle-lore: false\n---\n\n# OptedOut\n\nSome body text.'
		};

		const migrated: Array<{ path: string; fm: Record<string, unknown> }> = [];
		const app = {
			vault: {
				cachedRead: vi.fn(async (f: TFile) => fileContents[f.path] ?? '')
			},
			metadataCache: {
				getFileCache: vi.fn((f: TFile) => {
					if (f === optedOutFile) {
						return { frontmatter: { 'single-lore': false }, headings: [] };
					}
					return { frontmatter: undefined, headings: [] };
				})
			},
			fileManager: {
				processFrontMatter: vi.fn(async (f: TFile, updater: (fm: Record<string, unknown>) => void) => {
					const fm: Record<string, unknown> = {};
					updater(fm);
					migrated.push({ path: f.path, fm });
				})
			}
		} as unknown as App;

		const plugin = {
			settings: { loreFolderName: 'Lore', seriesLoreFolderName: 'Series' },
			isUnloading: false
		} as unknown as WebNovelAssistantPlugin;

		const manager = new CharacterManager(app, plugin);
		const parse = (manager as unknown as { parseLoreFile(f: TFile): Promise<unknown> }).parseLoreFile.bind(manager);

		await parse(legacyFile);
		await parse(emptyFile);
		await parse(optedOutFile);
		await (manager as unknown as { singleLoreMigrationQueue: Promise<void> }).singleLoreMigrationQueue;

		expect(migrated).toEqual([{ path: legacyFile.path, fm: { 'single-lore': true } }]);
	});
});
