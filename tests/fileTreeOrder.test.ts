import { describe, it, expect, vi } from 'vitest';
import { TFile, TFolder, type App } from 'obsidian';
import { createFileTreePathComparator } from '../src/utils/fileTreeOrder';

function createFolder(path: string, name?: string): TFolder {
	const folder = Object.create(TFolder.prototype) as TFolder;
	folder.path = path;
	folder.name = name ?? (path.split('/').pop() || '');
	folder.children = [];
	return folder;
}

function createFile(path: string, name?: string): TFile {
	const file = Object.create(TFile.prototype) as TFile;
	file.path = path;
	file.name = name ?? (path.split('/').pop() || '');
	file.extension = 'md';
	file.basename = file.name.replace(/\.md$/i, '');
	return file;
}

describe('createFileTreePathComparator', () => {
	it('prefers live file-explorer getSortedFolderItems order without mutating returned array', () => {
		const root = createFolder('/');
		const loreDir = createFolder('NovelA/设定');
		const subDir = createFolder('NovelA/设定/子目录');
		const fA = createFile('NovelA/设定/A人物.md');
		const fB = createFile('NovelA/设定/B地点.md');
		const fSub = createFile('NovelA/设定/子目录/Z词条.md');

		const byPath = new Map<string, TFile | TFolder>([
			[loreDir.path, loreDir],
			[subDir.path, subDir],
			[fA.path, fA],
			[fB.path, fB],
			[fSub.path, fSub]
		]);

		// Simulate file-explorer ordering: B地点 before 子目录 before A人物
		const returnedItems = [
			{ file: fB },
			{ file: subDir },
			{ file: fA }
		];
		const getSortedFolderItems = vi.fn().mockImplementation((folder: TFolder) => {
			if (folder.path === loreDir.path) return returnedItems;
			return [];
		});

		const mockApp = {
			vault: {
				getRoot: () => root,
				getAbstractFileByPath: (p: string) => byPath.get(p) ?? null
			},
			workspace: {
				getLeavesOfType: vi.fn().mockReturnValue([{ view: { getSortedFolderItems } }])
			}
		} as unknown as App;

		const cmp = createFileTreePathComparator(mockApp, {
			customSortOrder: {
				[fA.path]: 100,
				[fB.path]: 200
			}
		});

		const paths = [fA.path, fSub.path, fB.path];
		paths.sort(cmp);

		expect(paths).toEqual([fB.path, fSub.path, fA.path]);
		// Returned array must remain untouched
		expect(returnedItems.map(i => i.file.path)).toEqual([fB.path, subDir.path, fA.path]);
	});

	it('falls back to customSortOrder, folders-first, then natural name order when file-explorer is unavailable', () => {
		const folderZ = createFolder('NovelA/设定/Z目录');
		const folderA = createFolder('NovelA/设定/A目录');
		const file1 = createFile('NovelA/设定/1.md');
		const file2 = createFile('NovelA/设定/2.md');
		const file10 = createFile('NovelA/设定/10.md');
		const pinnedFile = createFile('NovelA/设定/置顶.md');
		const nestedInZ = createFile('NovelA/设定/Z目录/内层.md');
		const nestedInA = createFile('NovelA/设定/A目录/内层.md');

		const byPath = new Map<string, TFile | TFolder>([
			[folderZ.path, folderZ],
			[folderA.path, folderA],
			[file1.path, file1],
			[file2.path, file2],
			[file10.path, file10],
			[pinnedFile.path, pinnedFile],
			[nestedInZ.path, nestedInZ],
			[nestedInA.path, nestedInA]
		]);

		const mockApp = {
			vault: {
				getAbstractFileByPath: (p: string) => byPath.get(p) ?? null
			},
			workspace: {
				getLeavesOfType: vi.fn().mockReturnValue([])
			}
		} as unknown as App;

		const cmp = createFileTreePathComparator(mockApp, {
			customSortOrder: {
				[pinnedFile.path]: 1000,
				[folderZ.path]: 2000
			}
		});

		const paths = [file10.path, nestedInA.path, file2.path, nestedInZ.path, file1.path, pinnedFile.path];
		paths.sort(cmp);

		expect(paths).toEqual([
			pinnedFile.path,
			nestedInZ.path,
			nestedInA.path,
			file1.path,
			file2.path,
			file10.path
		]);
	});
});
