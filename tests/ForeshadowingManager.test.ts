import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForeshadowingManager } from '../src/services/ForeshadowingManager';
import { ForeshadowingParser } from '../src/utils/ForeshadowingParser';
import { ForeshadowingStatus, type ParsedForeshadowingEntry } from '../src/types/foreshadowing';
import { matchExpectedRecoveryReminders } from '../src/services/ForeshadowingReminderService';
import type { TimelineEntry } from '../src/services/timeline/TimelineModel';
import { ChapterSorter } from '../src/services/ChapterSorter';
import { TFile } from 'obsidian';
import * as pathUtils from '../src/utils/path';

vi.mock('obsidian', () => ({
    normalizePath: (path: string) => path.replace(/\\/g, '/'),
    TFile: class {},
    TFolder: class {},
    Vault: {
        recurseChildren: vi.fn()
    }
}));

// Mock path utilities
vi.mock('../src/utils/path', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/utils/path')>();
    return {
        ...actual,
        findBookRoot: vi.fn(),
    };
});

(global as any).window = {
    moment: () => ({
        format: () => '2023-01-01 12:00'
    })
};

describe('ForeshadowingManager', () => {
    let mockApp: any;
    let mockPlugin: any;

    beforeEach(() => {
        vi.clearAllMocks();
        
        mockApp = {
            vault: {
                getAbstractFileByPath: vi.fn(),
                create: vi.fn(),
                process: vi.fn(),
                createFolder: vi.fn()
            },
            fileManager: {
                renameFile: vi.fn()
            }
        };

        mockPlugin = {
            settings: {
                enableStrictChapterMode: false,
                customSortOrder: {},
                foreshadowing: {
                    fileName: 'Foreshadowing'
                }
            },
            getVaultMarkdownFiles: vi.fn().mockReturnValue([]),
            getTrackedMarkdownFiles: vi.fn().mockReturnValue([]),
            isFileInStrictChapterException: vi.fn().mockReturnValue(false),
            isPluginGeneratedFile: vi.fn().mockReturnValue(false)
        };
    });

    describe('File Paths & Existence', () => {
        it('getForeshadowingFilePath should return correct path based on source file', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book 1');
            
            const dummyFile = new TFile();
            const path = manager.getForeshadowingFilePath(dummyFile);
            expect(path).toBe('Book 1/Foreshadowing.md');
        });

        it('getForeshadowingFilePath should fallback to root if book root not found', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('');
            
            const dummyFile = new TFile();
            const path = manager.getForeshadowingFilePath(dummyFile);
            expect(path).toBe('Foreshadowing.md');
        });

        it('foreshadowingFileExists should return true if file exists', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book 1');
            
            mockApp.vault.getAbstractFileByPath.mockImplementation((path: string) => {
                if (path === 'Book 1/Foreshadowing.md') return new TFile();
                return null;
            });
            
            const dummyFile = new TFile();
            expect(manager.foreshadowingFileExists(dummyFile)).toBe(true);
        });

        it('foreshadowingFileExists should return false if file does not exist', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book 1');
            mockApp.vault.getAbstractFileByPath.mockReturnValue(null);
            
            const dummyFile = new TFile();
            expect(manager.foreshadowingFileExists(dummyFile)).toBe(false);
        });
    });

    describe('createForeshadowingFile', () => {
        it('should return existing file if it exists and rename if name differs', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book 1');
            
            const existingFile = Object.assign(new TFile(), { name: '伏笔.md', path: 'Book 1/伏笔.md' });
            manager.findForeshadowingFile = vi.fn().mockReturnValue(existingFile);
            
            mockApp.vault.getAbstractFileByPath.mockImplementation((path: string) => {
                if (path === 'Book 1/伏笔.md') return existingFile;
                if (path === 'Book 1/Foreshadowing.md') return Object.assign(new TFile(), { name: 'Foreshadowing.md', path: 'Book 1/Foreshadowing.md' });
                return null;
            });
            
            // Should rename from 伏笔.md to Foreshadowing.md
            const dummyFile = Object.assign(new TFile(), { path: 'Book 1/Chapter 1.md', name: 'Chapter 1.md' });
            const file = await manager.createForeshadowingFile(dummyFile);
            
            expect(mockApp.fileManager.renameFile).toHaveBeenCalledWith(existingFile, 'Book 1/Foreshadowing.md');
            expect(file).toBeDefined();
        });

        it('should create new file and folder if neither exist', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book 1');
            
            mockApp.vault.getAbstractFileByPath.mockReturnValue(null);
            mockApp.vault.create.mockResolvedValue(Object.assign(new TFile(), { path: 'Book 1/Foreshadowing.md', name: 'Foreshadowing.md' }));
            
            const dummyFile = Object.assign(new TFile(), { path: 'Book 1/Chapter 1.md', name: 'Chapter 1.md' });
            const file = await manager.createForeshadowingFile(dummyFile);
            
            expect(mockApp.vault.createFolder).toHaveBeenCalledWith('Book 1');
            expect(mockApp.vault.create).toHaveBeenCalledWith('Book 1/Foreshadowing.md', '');
            expect(file.path).toBe('Book 1/Foreshadowing.md');
        });
    });

    describe('CRUD Operations', () => {
        it('appendEntry should process the target file', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            
            const targetFile = Object.assign(new TFile(), { path: 'Book 1/Foreshadowing.md', name: 'Foreshadowing.md' });
            
            const entry = {
                status: ForeshadowingStatus.Pending,
                description: 'Test entry',
                content: 'Test content',
                sourceFile: 'Chapter 1',
                tags: [],
                createdAt: '2023-01-01 12:00'
            };
            
            await manager.appendEntry(targetFile, entry);
            
            expect(mockApp.vault.process).toHaveBeenCalledWith(targetFile, expect.any(Function));
        });

        it('markAsRecovered should process existing file', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book 1');
            
            const existingFile = Object.assign(new TFile(), { path: 'Book 1/Foreshadowing.md', name: 'Foreshadowing.md' });
            manager.createForeshadowingFile = vi.fn().mockResolvedValue(existingFile);
            (manager as any).findEntryByDescription = vi.fn().mockReturnValue({
                found: true,
                startPos: 0,
                endPos: 10,
                matchedText: 'Test entry context'
            });
            
            const dummyFile = Object.assign(new TFile(), { path: 'Book 1/Chapter 1.md', name: 'Chapter 1.md' });
            await manager.markAsRecovered(existingFile, 'Test entry', ['Chapter 2']);
            
            expect(mockApp.vault.process).toHaveBeenCalledWith(existingFile, expect.any(Function));
        });

        it('markAsDeprecated should process existing file', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book 1');
            
            const existingFile = Object.assign(new TFile(), { path: 'Book 1/Foreshadowing.md' });
            mockApp.vault.getAbstractFileByPath.mockImplementation((path: string) => {
                if (path === 'Book 1/Foreshadowing.md') return existingFile;
                return null;
            });
            
            await manager.markAsDeprecated(existingFile, 'Test entry');
            
            expect(mockApp.vault.process).toHaveBeenCalledWith(existingFile, expect.any(Function));
        });
    });

    describe('formatEntry', () => {
        it('should format unresolved entries correctly', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            
            const formatted = manager.formatEntry({
                status: ForeshadowingStatus.Pending,
                description: 'Who is the hidden boss?',
                content: 'Some context here',
                sourceFile: 'Chapter 1',
                tags: ['Mystery'],
                createdAt: '2023-01-01 12:00'
            });
            
            expect(formatted).toContain('## Who is the hidden boss?');
            expect(formatted).toContain('> [[Chapter 1]]');
            expect(formatted).toContain('> Some context here');
            expect(formatted).toContain('**标签**：`Mystery`');
            expect(formatted).not.toContain('#Mystery');
        });

        it('should format resolved entries correctly', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            
            const formatted = manager.formatEntry({
                status: ForeshadowingStatus.Recovered,
                description: 'Found the sword',
                content: 'Sword is found',
                sourceFile: 'Chapter 5',
                tags: [],
                createdAt: '2023-01-02 12:00'
            });
            
            expect(formatted).toContain('## Found the sword');
            expect(formatted).toContain('**状态**：已回收');
        });

        it('should format partially recovered entries with stage logs correctly', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            
            const formatted = manager.formatEntry({
                status: ForeshadowingStatus.PartiallyRecovered,
                description: 'Jade pendant secret',
                content: 'Found half jade pendant',
                sourceFile: 'Chapter 1',
                tags: ['Clue'],
                createdAt: '2023-01-01 12:00',
                recoveryLogs: [
                    { stageType: 'stage', file: 'Chapter 15', time: '2023-01-02 14:00', note: 'Appraised at auction' }
                ]
            });
            
            expect(formatted).toContain('## Jade pendant secret');
            expect(formatted).toContain('**状态**：阶段回收中');
            expect(formatted).toContain('- [阶段] [[Chapter 15]] - 2023-01-02 14:00：Appraised at auction');
        });
    });

    describe('findEntryByDescription', () => {
        it('should accurately find an existing entry by description', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const content = `
## Who is the hidden boss?

> [[Chapter 1]]
> Some context here
            `;

            const match = manager['findEntryByDescription'](content, 'Who is the hidden boss?');
            expect(match.found).toBe(true);
        });

        it('should return found=false if description not found', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const content = `## Entry one`;
            
            const match = manager['findEntryByDescription'](content, 'Missing entry');
            expect(match.found).toBe(false);
        });
    });

    describe('Staged Recovery Parsing & Management', () => {
        it.each(['Staged Progress', 'Resolution in Progress'])('parses the English status %s as partially recovered', (status) => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const markdown = [
                '## Hidden Passage',
                '> [[Chapter 1]] - 2026-01-01 12:00',
                '> A draft moved the curtain.',
                '',
                '**Status**：' + status
            ].join('\n');

            const entries = manager.parseEntries(markdown);
            expect(entries).toHaveLength(1);
            expect(entries[0].status).toBe(ForeshadowingStatus.PartiallyRecovered);
        });

        it('parseEntries should correctly parse staged recovery entries', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const markdown = `
## Secret Map
> [[Chapter 1]] - 2023-01-01 10:00
> Found map fragment

**标签**：#Clue
**状态**：阶段回收中

**回收记录**：
- [阶段] [[Chapter 10]] - 2023-01-02 14:00：Found second piece
- [终结] [[Chapter 20]] - 2023-01-03 16:00：Combined whole map
---
`;
            const entries = manager.parseEntries(markdown);
            expect(entries).toHaveLength(1);
            expect(entries[0].status).toBe(ForeshadowingStatus.PartiallyRecovered);
            expect(entries[0].recoveryLogs).toBeDefined();
            expect(entries[0].recoveryLogs).toHaveLength(2);
            expect(entries[0].recoveryLogs![0]).toEqual({
                stageType: 'stage',
                file: 'Chapter 10',
                time: '2023-01-02 14:00',
                note: 'Found second piece'
            });
            expect(entries[0].recoveryLogs![1]).toEqual({
                stageType: 'final',
                file: 'Chapter 20',
                time: '2023-01-03 16:00',
                note: 'Combined whole map'
            });
        });

        it('addForeshadowing should preserve PartiallyRecovered status and recoveryLogs when merging a new quote', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book 1');

            const existingContent = `
## Secret Map
> [[Chapter 1]] - 2023-01-01 10:00
> Found map fragment

**标签**：#Clue
**状态**：阶段回收中

**回收记录**：
- [阶段] [[Chapter 10]] - 2023-01-02 14:00：Found second piece
---
`;

            const targetFile = new TFile();
            mockApp.vault.getAbstractFileByPath.mockReturnValue(targetFile);
            mockApp.vault.process.mockImplementation((file: any, cb: (content: string) => string) => {
                const updated = cb(existingContent);
                expect(updated).toContain('**状态**：阶段回收中');
                expect(updated).toContain('- [阶段] [[Chapter 10]] - 2023-01-02 14:00：Found second piece');
                expect(updated).toContain('> [[Chapter 2]]');
                expect(updated).toContain('> Found third piece');
                return Promise.resolve(updated);
            });

            const sourceFile = new TFile();
            sourceFile.basename = 'Chapter 2';

            const result = await manager.addForeshadowing(sourceFile, 'Found third piece', 'Secret Map', ['Clue']);
            expect(result.merged).toBe(true);
        });

        it('buildChapterForeshadowingMap correctly isolates entries by file.path across volumes with duplicate chapter names', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);

            const vol1Ch1 = Object.assign(new TFile(), { name: '第1章.md', path: 'Book 1/Vol 1/第1章.md', basename: '第1章', extension: 'md' });
            const vol2Ch1 = Object.assign(new TFile(), { name: '第1章.md', path: 'Book 1/Vol 2/第1章.md', basename: '第1章', extension: 'md' });
            const fFile = Object.assign(new TFile(), { name: 'Foreshadowing.md', path: 'Book 1/Foreshadowing.md', basename: 'Foreshadowing', extension: 'md' });

            mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) => {
                if (p === 'Book 1/Foreshadowing.md' || p === 'Book 1/Foreshadowing') return fFile;
                if (p === 'Book 1/Vol 1/第1章.md' || p === 'Book 1/Vol 1/第1章') return vol1Ch1;
                if (p === 'Book 1/Vol 2/第1章.md' || p === 'Book 1/Vol 2/第1章') return vol2Ch1;
                return null;
            });

            const markdown = `
## Vol 1 Foreshadowing
> [[Vol 1/第1章|第1章]] - 2023-01-01 10:00
> Quote for vol 1

**标签**：#Vol1
**状态**：未回收
---
## Vol 2 Foreshadowing
> [[Vol 2/第1章|第1章]] - 2023-01-02 10:00
> Quote for vol 2

**标签**：#Vol2
**状态**：已回收
**回收记录**：
- [终结] [[Vol 2/第1章|第1章]] - 2023-01-03 10:00：Recovered in vol 2
---
`;
            const fakeVault = {
                cachedRead: vi.fn().mockResolvedValue(markdown)
            };

			const map = await manager.buildChapterForeshadowingMap('Book 1', [vol1Ch1, vol2Ch1], fakeVault);

            expect(map.has(vol1Ch1.path)).toBe(true);
            expect(map.has(vol2Ch1.path)).toBe(true);

            const vol1Entries = map.get(vol1Ch1.path)!;
            expect(vol1Entries).toHaveLength(1);
			expect(vol1Entries[0].description).toBe('Vol 1 Foreshadowing');

            const vol2Entries = map.get(vol2Ch1.path)!;
            expect(vol2Entries).toHaveLength(1);
            expect(vol2Entries[0].description).toBe('Vol 2 Foreshadowing');
        });

        it('does not resolve an ambiguous legacy basename after the visible chapter list is filtered', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const vol1Ch1 = Object.assign(new TFile(), { name: '第1章.md', path: 'Book 1/Vol 1/第1章.md', basename: '第1章', extension: 'md' });
            const vol2Ch1 = Object.assign(new TFile(), { name: '第1章.md', path: 'Book 1/Vol 2/第1章.md', basename: '第1章', extension: 'md' });
            const fFile = Object.assign(new TFile(), { name: 'Foreshadowing.md', path: 'Book 1/Foreshadowing.md', basename: 'Foreshadowing', extension: 'md' });

            mockApp.vault.getAbstractFileByPath.mockImplementation((path: string) => path === 'Book 1/Foreshadowing.md' ? fFile : null);
            mockPlugin.getVaultMarkdownFiles.mockReturnValue([vol1Ch1, vol2Ch1]);
            const vault = {
                cachedRead: vi.fn().mockResolvedValue(`## Legacy\n> [[第1章]]\n> Quote\n\n**状态**：未回收\n---\n`)
            };

			const map = await manager.buildChapterForeshadowingMap('Book 1', [vol1Ch1], vault);

            expect(map.size).toBe(0);
        });

        it('buildChapterForeshadowingMap creates reference index once for many links across entries', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const vol1Ch1 = Object.assign(new TFile(), { name: '第1章.md', path: 'Book 1/Vol 1/第1章.md', basename: '第1章', extension: 'md' });
            const vol2Ch1 = Object.assign(new TFile(), { name: '第1章.md', path: 'Book 1/Vol 2/第1章.md', basename: '第1章', extension: 'md' });
            const ch2 = Object.assign(new TFile(), { name: '第2章.md', path: 'Book 1/第2章.md', basename: '第2章', extension: 'md' });
            const fFile = Object.assign(new TFile(), { name: 'Foreshadowing.md', path: 'Book 1/Foreshadowing.md', basename: 'Foreshadowing', extension: 'md' });

            mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) => {
                if (p === 'Book 1/Foreshadowing.md') return fFile;
                if (p === 'Book 1/Vol 1/第1章.md') return vol1Ch1;
                if (p === 'Book 1/Vol 2/第1章.md') return vol2Ch1;
                if (p === 'Book 1/第2章.md') return ch2;
                return null;
            });
            mockPlugin.getTrackedMarkdownFiles.mockReturnValue([vol1Ch1, vol2Ch1, ch2]);
            mockPlugin.getVaultMarkdownFiles.mockReturnValue([vol1Ch1, vol2Ch1, ch2]);

            const markdown = `
## Clue 1
> [[Vol 1/第1章|第1章]] - 2023-01-01
> Content 1

**状态**：已回收
**回收记录**：
- [回收] [[Vol 2/第1章|第1章]] - 2023-01-02：Log 1
- [回收] [[第2章]] - 2023-01-03：Log 2
---
## Clue 2
> [[Vol 2/第1章]] - 2023-01-04
> Content 2

**状态**：未回收
---
`;
            const fakeVault = {
                cachedRead: vi.fn().mockResolvedValue(markdown)
            };

            const createIndexSpy = vi.spyOn(ChapterSorter, 'createReferenceIndex');
            const map = await manager.buildChapterForeshadowingMap('Book 1', [vol1Ch1, vol2Ch1, ch2], fakeVault);

            expect(createIndexSpy).toHaveBeenCalledTimes(1);
            expect(map.get(vol1Ch1.path)).toHaveLength(1);
            expect(map.get(vol2Ch1.path)).toHaveLength(2); // Clue 1 recovery + Clue 2 source
            expect(map.get(ch2.path)).toHaveLength(1);

            createIndexSpy.mockRestore();
        });
    });

    describe('Important Marker Management', () => {
        it('should round-trip important marker in parseEntries and formatEntry', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const markdown = `## 重要线索\n<!-- wn-important -->\n> [[Chapter 1]]\n> 古龙印记\n\n**状态**：未回收\n---\n`;
            const entries = manager.parseEntries(markdown);
            expect(entries).toHaveLength(1);
            expect(entries[0].important).toBe(true);

            const formatted = manager.formatEntry({
                description: entries[0].description,
                content: '古龙印记',
                sourceFile: 'Chapter 1',
                tags: ['线索'],
                status: entries[0].status,
                important: true,
                createdAt: '2026-09-14 10:00'
            });
            expect(formatted).toContain('<!-- wn-important -->');

            const reparsed = manager.parseEntries(formatted);
            expect(reparsed[0].important).toBe(true);
        });

        it('should toggle importance atomically via toggleImportance', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const fFile = Object.assign(new TFile(), { name: 'Foreshadowing.md', path: 'Book 1/Foreshadowing.md', basename: 'Foreshadowing', extension: 'md' });
            let fileContent = `## 重要线索\n> [[Chapter 1]]\n> 古龙印记\n\n**状态**：未回收\n---\n`;

            mockApp.vault.process.mockImplementation(async (_file: TFile, callback: (data: string) => string) => {
                fileContent = callback(fileContent);
                return fileContent;
            });

            const state1 = await manager.toggleImportance(fFile, '重要线索');
            expect(state1).toBe(true);
            expect(fileContent).toContain('<!-- wn-important -->');

            const state2 = await manager.toggleImportance(fFile, '重要线索');
            expect(state2).toBe(false);
            expect(fileContent).not.toContain('<!-- wn-important -->');
        });

        it('setEntryImportance patches exact record across duplicate descriptions and legacy format without rewriting unrelated metadata', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const fFile = Object.assign(new TFile(), { name: 'Foreshadowing.md', path: 'Book 1/Foreshadowing.md', basename: 'Foreshadowing', extension: 'md' });
            mockApp.vault.getAbstractFileByPath.mockImplementation((path: string) => path === fFile.path ? fFile : null);

            let fileContent = [
                '## 同名伏笔',
                '> [[Chapter 1]] - 2026-01-01 10:00',
                '> 第一条原文',
                '',
                '**自定义**：KeepFirst',
                '**状态**：未回收',
                '',
                '---',
                '',
                '## [[Chapter 2]] - 2026-01-02 10:00',
                '> 第二条旧格式原文',
                '',
                '**说明**：同名伏笔',
                '**自定义**：KeepSecond',
                '**状态**：未回收',
                '',
                '---',
                ''
            ].join('\n');

            mockApp.vault.process.mockImplementation(async (_file: TFile, callback: (data: string) => string) => {
                fileContent = callback(fileContent);
                return fileContent;
            });

            const initialEntries = manager.parseEntries(fileContent);
            expect(initialEntries).toHaveLength(2);
            expect(initialEntries[1].rawBlock).toContain('第二条旧格式原文');
            const source = fileContent;
            const rawBlock = initialEntries[1].rawBlock ?? '';

            await manager.setEntryImportance(fFile, true, fFile.path, rawBlock);

            let reparsed = manager.parseEntries(fileContent);
            expect(reparsed[0].important).toBe(false);
            expect(reparsed[1].important).toBe(true);
            expect(fileContent).toContain('## [[Chapter 2]] - 2026-01-02 10:00\n<!-- wn-important -->');
            expect(fileContent).toContain('**自定义**：KeepFirst');
            expect(fileContent).toContain('**自定义**：KeepSecond');

            // Repeated toggle using original snapshot unmarks cleanly
            await manager.setEntryImportance(fFile, false, fFile.path, rawBlock);
            reparsed = manager.parseEntries(fileContent);
            expect(reparsed[1].important).toBe(false);
            expect(fileContent).toBe(source);

            // Deleting the target entry rejects instead of marking the first entry
            const beforeDelete = fileContent;
            fileContent = beforeDelete.slice(0, beforeDelete.indexOf('## [[Chapter 2]]'));
            await expect(manager.setEntryImportance(fFile, true, fFile.path, rawBlock)).rejects.toThrow();
            expect(manager.parseEntries(fileContent)[0].important).toBe(false);

            // Ambiguous exact duplicate blocks fail closed without marking either block
            const exactDuplicate = [
                '## Exact Dup',
                '> [[Chapter 1]] - 2026-01-01 10:00',
                '> Same quote',
                '',
                '**状态**：未回收',
                '',
                '---',
                '',
                '## Exact Dup',
                '> [[Chapter 1]] - 2026-01-01 10:00',
                '> Same quote',
                '',
                '**状态**：未回收',
                '',
                '---',
                ''
            ].join('\n');
            fileContent = exactDuplicate;
            const dupEntries = manager.parseEntries(fileContent);
            await expect(manager.setEntryImportance(fFile, true, fFile.path, dupEntries[0].rawBlock ?? '')).rejects.toThrow();
            expect(fileContent).toBe(exactDuplicate);
        });
    });

    describe('getExistingDescriptions and getExistingTags', () => {
        it('should extract unique descriptions and tags from foreshadowing file', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const sourceFile = Object.assign(new TFile(), { name: '第1章.md', path: 'Book 1/第1章.md', basename: '第1章', extension: 'md', parent: { path: 'Book 1' } });
            const fFile = Object.assign(new TFile(), { name: 'Foreshadowing.md', path: 'Book 1/Foreshadowing.md', basename: 'Foreshadowing', extension: 'md' });

            mockApp.vault.getAbstractFileByPath.mockImplementation((path: string) => path === 'Book 1/Foreshadowing.md' ? fFile : null);
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book 1');

            const content = `## 宝库钥匙下落\n> [[第1章]]\n> 线索文本\n\n**标签**：#线索, #重要\n**状态**：未回收\n---\n## 宝库钥匙下落\n> [[第2章]]\n> 追加线索\n\n**状态**：未回收\n---\n## 神秘老人身份\n> [[第3章]]\n> 老人说了一句话\n\n**标签**：#人物\n**状态**：未回收\n`;
            mockApp.vault.cachedRead = vi.fn().mockResolvedValue(content);

            const descriptions = await manager.getExistingDescriptions(sourceFile);
            expect(descriptions).toEqual(['宝库钥匙下落', '神秘老人身份']);

            const tags = await manager.getExistingTags(sourceFile);
            expect(tags).toEqual(['线索', '重要', '人物']);
        });

        it('should return empty array if foreshadowing file does not exist', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const sourceFile = Object.assign(new TFile(), { name: '第1章.md', path: 'Book 1/第1章.md', basename: '第1章', extension: 'md' });
            mockApp.vault.getAbstractFileByPath.mockReturnValue(null);
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book 1');

            const descriptions = await manager.getExistingDescriptions(sourceFile);
            expect(descriptions).toEqual([]);
        });

        it('parses recovery logs with quote and distinguishes them from records without quote', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const content = `## 宝库钥匙下落\n> [[第1章]]\n> 钥匙藏在后山古树下\n\n**状态**：阶段回收中\n**回收记录**：\n- [阶段] [[第2章]] - 2026-08-01：发现残片\n  > 树根下挖出半截青铜钥匙\n- [终结] [[第3章]] - 2026-08-02：彻底拼合\n---\n`;
            const entries = manager.parseEntries(content);
            expect(entries).toHaveLength(1);
            expect(entries[0].recoveryLogs).toHaveLength(2);
            expect(entries[0].recoveryLogs![0].quote).toBe('树根下挖出半截青铜钥匙');
            expect(entries[0].recoveryLogs![1].quote).toBeUndefined();
        });

        it('awaits pending writer operations on destroy()', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const targetFile = Object.assign(new TFile(), { name: '伏笔.md', path: 'Book 1/伏笔.md', basename: '伏笔', extension: 'md' });
            let releaseWrite!: () => void;
            let writeFinished = false;
            mockApp.vault.process.mockImplementationOnce(async () => {
                await new Promise<void>(resolve => { releaseWrite = resolve; });
                writeFinished = true;
            });

            const pendingToggle = manager.toggleImportance(targetFile, 'desc');
            const destroyPromise = manager.destroy();

            await Promise.resolve();
            expect(writeFinished).toBe(false);

            releaseWrite();
            await destroyPromise;
            await pendingToggle;
            expect(writeFinished).toBe(true);
        });
    });

    describe('Planned Foreshadowing, Editing, and Expected Recovery', () => {
        it('should add planned foreshadowing without quotes and transition to Pending when linked from text', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const fFile = Object.assign(new TFile(), {
                name: 'Foreshadowing.md',
                path: 'Book 1/Foreshadowing.md',
                basename: 'Foreshadowing',
                extension: 'md'
            });
            const chFile = Object.assign(new TFile(), {
                name: '第5章.md',
                path: 'Book 1/第5章.md',
                basename: '第5章',
                extension: 'md',
                parent: { path: 'Book 1' }
            });
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book 1');
            mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) =>
                p === fFile.path ? fFile : null
            );

            let fileContent = '';
            mockApp.vault.process.mockImplementation(async (_file: TFile, cb: (data: string) => string) => {
                fileContent = cb(fileContent);
                return fileContent;
            });

            const addRes = await manager.addPlannedForeshadowing('Book 1', {
                description: '星辰玉佩身世之谜',
                tags: ['身世'],
                expectedRecovery: { kind: 'chapter-range', startChapter: 45, endChapter: 55 },
                important: true
            });
            expect(addRes.created).toBe(true);
            expect(fileContent).toContain('<!-- wn-important -->');
            expect(fileContent).toContain('<!-- wn-created: 2023-01-01 12:00 -->');
            expect(fileContent).toContain('<!-- wn-expected-recovery: chapter-range:45-55 -->');
            expect(fileContent).not.toContain('> [[]]');

            const parsedPlanned = manager.parseEntries(fileContent);
            expect(parsedPlanned).toHaveLength(1);
            expect(parsedPlanned[0].status).toBe(ForeshadowingStatus.Planned);
            expect(parsedPlanned[0].contents).toEqual([]);
            expect(parsedPlanned[0].createdAt).toBe('2023-01-01 12:00');
            expect(parsedPlanned[0].expectedRecovery).toEqual({
                kind: 'chapter-range',
                startChapter: 45,
                endChapter: 55
            });

            // Duplicate planned description should be rejected
            const dupRes = await manager.addPlannedForeshadowing('Book 1', {
                description: '星辰玉佩身世之谜',
                tags: []
            });
            expect(dupRes.created).toBe(false);

            // Linking from chapter text merges quote and transitions Planned -> Pending
            const linkRes = await manager.addForeshadowing(chFile, '玉佩泛起微光', '星辰玉佩身世之谜', ['道具']);
            expect(linkRes.merged).toBe(true);
            const afterLink = manager.parseEntries(fileContent);
            expect(afterLink).toHaveLength(1);
            expect(afterLink[0].status).toBe(ForeshadowingStatus.Pending);
            expect(afterLink[0].contents).toHaveLength(1);
            expect(afterLink[0].contents[0].text).toBe('玉佩泛起微光');
            expect(afterLink[0].tags).toEqual(['身世', '道具']);
            expect(afterLink[0].expectedRecovery).toEqual({
                kind: 'chapter-range',
                startChapter: 45,
                endChapter: 55
            });
        });

        it('should round-trip all 4 expected recovery kinds and support full editing via updateForeshadowingEntry', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const fFile = Object.assign(new TFile(), {
                name: 'Foreshadowing.md',
                path: 'Book 1/Foreshadowing.md',
                basename: 'Foreshadowing',
                extension: 'md'
            });

            let fileContent = [
                manager.formatEntry({
                    sourceFile: '',
                    content: '',
                    description: '线索甲',
                    tags: ['主线'],
                    status: ForeshadowingStatus.Planned,
                    createdAt: '2026-01-01 09:00',
                    expectedRecovery: { kind: 'chapter', startChapter: 20 }
                }),
                manager.formatEntry({
                    sourceFile: '',
                    content: '',
                    description: '线索乙',
                    tags: [],
                    status: ForeshadowingStatus.Planned,
                    createdAt: '2026-01-01 09:05',
                    expectedRecovery: {
                        kind: 'timeline-range',
                        startNode: '初入山门',
                        startNodeId: 'nd_a',
                        endNode: '试炼大会',
                        endNodeId: 'nd_b'
                    }
                })
            ].join('');

            const parsed = manager.parseEntries(fileContent);
            expect(parsed).toHaveLength(2);
            expect(parsed[0].expectedRecovery).toEqual({ kind: 'chapter', startChapter: 20 });
            expect(parsed[1].expectedRecovery).toEqual({
                kind: 'timeline-range',
                startNode: '初入山门',
                startNodeId: 'nd_a',
                endNode: '试炼大会',
                endNodeId: 'nd_b'
            });

            mockApp.vault.process.mockImplementation(async (_file: TFile, cb: (data: string) => string) => {
                fileContent = cb(fileContent);
                return fileContent;
            });

            // Conflict check when renaming to existing description
            const conflictRes = await manager.updateForeshadowingEntry(fFile, '线索甲', {
                description: '线索乙',
                tags: ['主线'],
                status: ForeshadowingStatus.Planned
            });
            expect(conflictRes.success).toBe(false);
            expect(conflictRes.conflict).toBe(true);

            // Valid update: rename + change expected recovery + status
            const okRes = await manager.updateForeshadowingEntry(fFile, '线索甲', {
                description: '线索甲-修订',
                tags: ['主线', '高潮'],
                status: ForeshadowingStatus.Pending,
                expectedRecovery: {
                    kind: 'timeline-node',
                    startNode: '决战前夜',
                    startNodeId: 'nd_c'
                },
                important: true
            });
            expect(okRes.success).toBe(true);

            const reparsed = manager.parseEntries(fileContent);
            const updated = reparsed.find(e => e.description === '线索甲-修订');
            expect(updated).toBeDefined();
            expect(updated?.status).toBe(ForeshadowingStatus.Pending);
            expect(updated?.important).toBe(true);
            expect(updated?.tags).toEqual(['主线', '高潮']);
            expect(updated?.expectedRecovery).toEqual({
                kind: 'timeline-node',
                startNode: '决战前夜',
                startNodeId: 'nd_c'
            });
        });

        it('should restore deprecated planned foreshadowing back to Planned when it has no quotes', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const fFile = Object.assign(new TFile(), {
                name: 'Foreshadowing.md',
                path: 'Book 1/Foreshadowing.md',
                basename: 'Foreshadowing',
                extension: 'md'
            });
            let fileContent = manager.formatEntry({
                sourceFile: '',
                content: '',
                description: '待埋设条目',
                tags: [],
                status: ForeshadowingStatus.Planned,
                createdAt: '2026-01-01 10:00'
            });

            mockApp.vault.process.mockImplementation(async (_file: TFile, cb: (data: string) => string) => {
                fileContent = cb(fileContent);
                return fileContent;
            });

            expect(await manager.markAsDeprecated(fFile, '待埋设条目')).toBe(true);
            expect(manager.parseEntries(fileContent)[0].status).toBe(ForeshadowingStatus.Deprecated);

            expect(await manager.markAsPending(fFile, '待埋设条目')).toBe(true);
            expect(manager.parseEntries(fileContent)[0].status).toBe(ForeshadowingStatus.Planned);
        });

        it('should match upcoming, current, and overdue reminders for chapter and timeline expectations', () => {
            const timelineEntries: TimelineEntry[] = [
                { time: '春季启程', nodeId: 'nd_1', description: '', chapter: '', rawBlock: '' },
                { time: '夏季比武', nodeId: 'nd_2', description: '', chapter: '', rawBlock: '' },
                { time: '秋季秘境（改名后）', nodeId: 'nd_3', description: '', chapter: '', rawBlock: '' },
                { time: '冬季决战', nodeId: 'nd_4', description: '', chapter: '', rawBlock: '' }
            ];

            const makeEntry = (
                description: string,
                status: ForeshadowingStatus,
                expectedRecovery: ParsedForeshadowingEntry['expectedRecovery']
            ): ParsedForeshadowingEntry => ({
                sourceFile: '',
                createdAt: '',
                contents: [],
                description,
                tags: [],
                status,
                expectedRecovery
            });

            const entries: ParsedForeshadowingEntry[] = [
                makeEntry('单章超期', ForeshadowingStatus.Pending, { kind: 'chapter', startChapter: 10 }),
                makeEntry('单章当前', ForeshadowingStatus.Planned, { kind: 'chapter', startChapter: 12 }),
                makeEntry('单章即将到来', ForeshadowingStatus.Pending, { kind: 'chapter', startChapter: 15 }),
                makeEntry('单章太远不提醒', ForeshadowingStatus.Pending, { kind: 'chapter', startChapter: 20 }),
                makeEntry('区间当前', ForeshadowingStatus.PartiallyRecovered, { kind: 'chapter-range', startChapter: 11, endChapter: 14 }),
                makeEntry('已回收不提醒', ForeshadowingStatus.Recovered, { kind: 'chapter', startChapter: 12 }),
                makeEntry('时间节点即将到来', ForeshadowingStatus.Pending, { kind: 'timeline-node', startNode: '秋季秘境', startNodeId: 'nd_3' }),
                makeEntry('时间节点已超期', ForeshadowingStatus.Pending, { kind: 'timeline-node', startNode: '春季启程', startNodeId: 'nd_1' }),
                makeEntry('时间范围当前', ForeshadowingStatus.Planned, {
                    kind: 'timeline-range',
                    startNode: '夏季比武',
                    startNodeId: 'nd_2',
                    endNode: '秋季秘境',
                    endNodeId: 'nd_3'
                })
            ];

            const reminders = matchExpectedRecoveryReminders({
                entries,
                currentChapterNumber: 12,
                timelineEntries,
                currentTimelineNodeIndices: [1] // 夏季比武
            });

            const byDesc = new Map(reminders.map(r => [r.entry.description, r]));
            expect(byDesc.get('单章超期')?.urgency).toBe('overdue');
            expect(byDesc.get('单章当前')?.urgency).toBe('current');
            expect(byDesc.get('单章即将到来')?.urgency).toBe('upcoming');
            expect(byDesc.has('单章太远不提醒')).toBe(false);
            expect(byDesc.get('区间当前')?.urgency).toBe('current');
            expect(byDesc.has('已回收不提醒')).toBe(false);
            expect(byDesc.get('时间节点即将到来')?.urgency).toBe('upcoming');
            expect(byDesc.get('时间节点即将到来')?.targetLabel).toBe('秋季秘境（改名后）');
            expect(byDesc.get('时间节点已超期')?.urgency).toBe('overdue');
            expect(byDesc.get('时间范围当前')?.urgency).toBe('current');

            // Overdue items should be ordered before current and upcoming
            const urgencies = reminders.map(r => r.urgency);
            expect(urgencies.indexOf('overdue')).toBeLessThan(urgencies.indexOf('current'));
            expect(urgencies.lastIndexOf('current')).toBeLessThan(urgencies.indexOf('upcoming'));
        });
    });

    describe('inline code tag format and legacy migration', () => {
        it('round-trips multiple tags as inline code pills without hashtag prefix', () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const formatted = manager.formatEntry({
                status: ForeshadowingStatus.Pending,
                description: 'Encrypted letter',
                content: 'Hidden seal on envelope',
                sourceFile: 'Chapter 1',
                tags: ['Mystery', '#Clue', '`Prop`'],
                createdAt: '2026-01-01 12:00'
            });

            expect(formatted).toContain('**标签**：`Mystery` `Clue` `Prop`');
            expect(formatted).not.toContain('#Mystery');
            expect(formatted).not.toContain('#Clue');

            const parsed = manager.parseEntries(formatted);
            expect(parsed).toHaveLength(1);
            expect(parsed[0].tags).toEqual(['Mystery', 'Clue', 'Prop']);
        });

        it('parses legacy hashtag, spaced hashtag, plain text, and inline code tag formats', () => {
            const content = [
                '## Entry A',
                '**标签**：#Alpha, #Beta',
                '**状态**：未回收',
                '---',
                '## Entry B',
                '**标签**： #Gamma #Delta',
                '**状态**：未回收',
                '---',
                '## Entry C',
                '**标签**：Epsilon, Zeta',
                '**状态**：未回收',
                '---',
                '## Entry D',
                '**标签**：`Eta` `Theta`',
                '**状态**：未回收',
                '---'
            ].join('\n');

            const parsed = ForeshadowingParser.parseEntries(content);
            expect(parsed.map(e => e.tags)).toEqual([
                ['Alpha', 'Beta'],
                ['Gamma', 'Delta'],
                ['Epsilon', 'Zeta'],
                ['Eta', 'Theta']
            ]);
        });

        it('normalizes legacy tag lines idempotently and preserves CRLF line endings', () => {
            const legacyCrlf = [
                '## Entry A',
                '**标签**：#Alpha, #Beta',
                '**状态**：未回收',
                '## Entry B',
                '**标签**： #Gamma #Delta',
                '**状态**：未回收',
                '## Entry C',
                '**Tags**: #One, #Two',
                '**Status**: Pending'
            ].join('\r\n');

            const normalized = ForeshadowingParser.normalizeLegacyTagLines(legacyCrlf);
            expect(normalized).toBe([
                '## Entry A',
                '**标签**：`Alpha` `Beta`',
                '**状态**：未回收',
                '## Entry B',
                '**标签**：`Gamma` `Delta`',
                '**状态**：未回收',
                '## Entry C',
                '**Tags**: `One` `Two`',
                '**Status**: Pending'
            ].join('\r\n'));

            // Second pass is strictly idempotent
            expect(ForeshadowingParser.normalizeLegacyTagLines(normalized)).toBe(normalized);
        });

        it('ensureNormalizedTagFormat migrates once per session and skips already-normalized content', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const legacyFile = Object.assign(new TFile(), { path: 'Book/伏笔.md', basename: '伏笔' });
            const cleanFile = Object.assign(new TFile(), { path: 'Book2/伏笔.md', basename: '伏笔' });

            let diskContent = '## A\n**标签**：#Old1, #Old2\n**状态**：未回收\n';
            mockApp.vault.process.mockImplementation(async (_file: TFile, cb: (data: string) => string) => {
                diskContent = cb(diskContent);
                return diskContent;
            });

            manager.ensureNormalizedTagFormat(legacyFile, diskContent);
            manager.ensureNormalizedTagFormat(legacyFile, diskContent);
            manager.ensureNormalizedTagFormat(cleanFile, '## B\n**标签**：`Clean`\n**状态**：未回收\n');
            await manager.destroy();

            expect(mockApp.vault.process).toHaveBeenCalledTimes(1);
            expect(diskContent).toBe('## A\n**标签**：`Old1` `Old2`\n**状态**：未回收\n');
        });

        it('addPlannedForeshadowing inserts a missing --- separator before appending so entries stay separate', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const file = Object.assign(new TFile(), { path: 'Book/伏笔.md', basename: '伏笔' });
            manager.findForeshadowingFile = vi.fn().mockReturnValue(file);

            let diskContent = '## 既有伏笔\n\n**状态**：未回收';
            mockApp.vault.process.mockImplementation(async (_file: TFile, cb: (data: string) => string) => {
                diskContent = cb(diskContent);
                return diskContent;
            });

            const res = await manager.addPlannedForeshadowing('Book', {
                description: '新规划伏笔',
                tags: ['线索']
            });
            expect(res.created).toBe(true);
            const parsed = ForeshadowingParser.parseEntries(diskContent);
            expect(parsed).toHaveLength(2);
            expect(parsed[0].description).toBe('既有伏笔');
            expect(parsed[1].description).toBe('新规划伏笔');
            expect(parsed[1].status).toBe(ForeshadowingStatus.Planned);
        });

        it('addPlannedForeshadowing does not duplicate --- when file already ends with a separator', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const file = Object.assign(new TFile(), { path: 'Book/伏笔.md', basename: '伏笔' });
            manager.findForeshadowingFile = vi.fn().mockReturnValue(file);

            let diskContent = '## 既有伏笔\n\n**状态**：未回收\n\n---\n';
            mockApp.vault.process.mockImplementation(async (_file: TFile, cb: (data: string) => string) => {
                diskContent = cb(diskContent);
                return diskContent;
            });

            await manager.addPlannedForeshadowing('Book', {
                description: '新规划伏笔',
                tags: []
            });
            expect(diskContent).not.toMatch(/---\s*\n\s*---/);
            const parsed = ForeshadowingParser.parseEntries(diskContent);
            expect(parsed).toHaveLength(2);
        });

        it('addForeshadowing inserts a missing --- separator before appending', async () => {
            const manager = new ForeshadowingManager(mockApp, mockPlugin);
            const file = Object.assign(new TFile(), { path: 'Book/伏笔.md', basename: '伏笔' });
            const sourceFile = Object.assign(new TFile(), { path: 'Book/第01章.md', basename: '第01章' });
            vi.mocked(pathUtils.findBookRoot).mockReturnValue('Book');
            manager.findForeshadowingFile = vi.fn().mockReturnValue(file);
            vi.spyOn(ChapterSorter, 'generateChapterLinktext').mockReturnValue('第01章');

            let diskContent = '## 既有伏笔\n\n**状态**：未回收';
            mockApp.vault.process.mockImplementation(async (_file: TFile, cb: (data: string) => string) => {
                diskContent = cb(diskContent);
                return diskContent;
            });

            await manager.addForeshadowing(sourceFile, '正文摘录', '新埋设伏笔', []);
            const parsed = ForeshadowingParser.parseEntries(diskContent);
            expect(parsed).toHaveLength(2);
            expect(parsed[0].description).toBe('既有伏笔');
            expect(parsed[1].description).toBe('新埋设伏笔');
        });
    });
});
