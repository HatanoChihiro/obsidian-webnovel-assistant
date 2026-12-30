import { describe, expect, it, vi } from 'vitest';
import { TFile, TFolder, type App } from 'obsidian';
import { CharacterManager } from '../../src/services/CharacterManager';
import { createFileTreePathComparator } from '../../src/utils/fileTreeOrder';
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

describe('Single-file lore drag reorder and customSortOrder sync', () => {
	it('prefers customSortOrder when preferCustomSortOrder is true even if file-explorer returns a different order', () => {
		const root = createFolder('/');
		const teamFolder = createFolder('Book1/Lore/TeamA', root);
		const fileA = createFile('Book1/Lore/TeamA/HeroA.md', teamFolder);
		const fileB = createFile('Book1/Lore/TeamA/HeroB.md', teamFolder);
		teamFolder.children = [fileA, fileB];

		const app = {
			vault: {
				getRoot: () => root,
				getAbstractFileByPath: (p: string) => {
					if (p === 'Book1/Lore/TeamA') return teamFolder;
					if (p === fileA.path) return fileA;
					if (p === fileB.path) return fileB;
					return null;
				}
			},
			workspace: {
				getLeavesOfType: () => [
					{
						view: {
							getSortedFolderItems: () => [{ file: fileA }, { file: fileB }]
						}
					}
				]
			}
		} as unknown as App;

		const defaultCmp = createFileTreePathComparator(app, {
			customSortOrder: { [fileA.path]: 2000, [fileB.path]: 1000 }
		});
		expect(defaultCmp(fileA.path, fileB.path)).toBeLessThan(0);

		const customFirstCmp = createFileTreePathComparator(app, {
			customSortOrder: { [fileA.path]: 2000, [fileB.path]: 1000 },
			preferCustomSortOrder: true
		});
		expect(customFirstCmp(fileA.path, fileB.path)).toBeGreaterThan(0);
	});

	it('updates customSortOrder and triggers explorer + cache refresh on moveSingleFileLoreItem', async () => {
		const root = createFolder('/');
		const bookFolder = createFolder('Book1', root);
		const loreFolder = createFolder('Book1/Lore', bookFolder);
		const teamFolder = createFolder('Book1/Lore/TeamA', loreFolder);
		const heroA = createFile('Book1/Lore/TeamA/HeroA.md', teamFolder);
		const heroB = createFile('Book1/Lore/TeamA/HeroB.md', teamFolder);
		teamFolder.children = [heroA, heroB];

		const saveSettings = vi.fn().mockResolvedValue(undefined);
		const refreshAllExplorers = vi.fn();

		const app = {
			vault: {
				getRoot: () => root,
				getAbstractFileByPath: (p: string) => {
					if (p === teamFolder.path) return teamFolder;
					if (p === heroA.path) return heroA;
					if (p === heroB.path) return heroB;
					return null;
				}
			},
			workspace: {
				getLeavesOfType: () => [],
				trigger: vi.fn()
			},
			metadataCache: {
				getFileCache: (f: TFile) => ({
					frontmatter: { 'single-lore': true },
					headings: [{ level: 2, heading: 'Background', position: { start: { line: 4 }, end: { line: 4 } } }]
				})
			}
		} as unknown as App;

		const plugin = {
			settings: {
				loreFolderName: 'Lore',
				enableSmartChapterSort: false,
				customSortOrder: {}
			},
			saveSettings,
			fileExplorerPatcher: { refreshAllExplorers }
		} as unknown as WebNovelAssistantPlugin;

		const manager = new CharacterManager(app, plugin);
		const moved = await manager.moveSingleFileLoreItem(
			{ file: heroA, heading: 'HeroA' },
			{ file: heroB, heading: 'HeroB' },
			true
		);

		expect(moved).toBe(true);
		expect(plugin.settings.customSortOrder[heroB.path]).toBe(1000);
		expect(plugin.settings.customSortOrder[heroA.path]).toBe(2000);
		expect(saveSettings).toHaveBeenCalledTimes(1);
		expect(refreshAllExplorers).toHaveBeenCalledTimes(1);
	});
});
