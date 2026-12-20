import { configurePluginNotices } from '../src/services/PluginNoticeService';
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../src/ui/WorkbenchView', () => ({ WorkbenchView: class WorkbenchView {} }));
vi.mock('../src/ui/ForeshadowingModal', () => ({
    ForeshadowingInputModal: class ForeshadowingInputModal {},
    ConfirmCreateForeshadowingFileModal: class ConfirmCreateForeshadowingFileModal {},
    ForeshadowingRecoveryModal: class ForeshadowingRecoveryModal {}
}));
vi.mock('../src/ui/TimelineAddModal', () => ({ TimelineAddModal: class TimelineAddModal {} }));
vi.mock('../src/ui/AdvancedSearchModal', () => ({ AdvancedSearchModal: class AdvancedSearchModal {} }));
vi.mock('../src/ui/AddLoreModal', () => ({ AddLoreModal: class AddLoreModal {} }));
vi.mock('../src/ui/GoalModal', () => ({ GoalModal: class GoalModal {} }));
vi.mock('../src/ui/TypographyQuickModal', () => ({ TypographyQuickModal: class TypographyQuickModal {} }));
vi.mock('../src/ui/DailyStatsActionModal', () => ({ DailyStatsActionModal: class DailyStatsActionModal {} }));
export const mockAnnotateModalOpen = vi.fn();
vi.mock('../src/ui/AnnotateDictModal', () => ({
    AnnotateDictModal: class AnnotateDictModal {
        public app: unknown;
        public plugin: unknown;
        public text: string;
        constructor(app: unknown, plugin: unknown, text: string) {
            this.app = app;
            this.plugin = plugin;
            this.text = text;
        }
        open = mockAnnotateModalOpen;
    }
}));

vi.mock('../src/ui/ChapterSplitCollisionModal', () => ({
    ChapterSplitCollisionModal: {
        prompt: vi.fn().mockResolvedValue(null)
    }
}));

import { MarkdownView, TFile, type Editor } from 'obsidian';
import { mockNoticeMessages, resetNoticeMessages } from './mocks/obsidian';
import { CommandManager } from '../src/core/CommandManager';
import type { WebNovelAssistantPlugin } from '../src/types/plugin';
import * as ChapterSplitterModule from '../src/services/ChapterSplitter';
import * as TemplateModule from '../src/utils/template';

interface CommandManagerRegisteredCommand {
    id: string;
    name: string;
    icon?: string;
    editorCheckCallback?: (checking: boolean, editor: Editor, view: MarkdownView) => boolean | void;
    checkCallback?: (checking: boolean) => boolean | void;
    callback?: () => Promise<void> | void;
}

beforeEach(() => { configurePluginNotices(() => true); });

describe('CommandManager - refresh-lore-cache', () => {
    let mockApp: any;
    let mockPlugin: any;
    let registeredCommands: Map<string, any>;

    beforeEach(() => {
        vi.clearAllMocks();
        registeredCommands = new Map();

        mockApp = {
            workspace: {
                trigger: vi.fn(),
                getLeavesOfType: vi.fn().mockReturnValue([])
            },
            vault: {
                getAbstractFileByPath: vi.fn()
            }
        };

        mockPlugin = {
            app: mockApp,
            settings: {
                typography: {
                    enableBodyFontSize: false,
                    bodyFontSize: 16
                }
            },
            characterManager: {
                rebuildCache: vi.fn().mockResolvedValue(undefined)
            },
            loreSyncService: {
                bulkRefresh: vi.fn().mockResolvedValue({ total: 10, success: 9, failed: 1 })
            },
            addCommand: vi.fn().mockImplementation((cmd: any) => {
                registeredCommands.set(cmd.id, cmd);
            })
        };
    });

    it.each([true, false])('rebuilds and refreshes lore even when progress notices are disabled (notices=%s)', async enabled => {
        configurePluginNotices(() => enabled);
        resetNoticeMessages();
        const commandManager = new CommandManager(mockPlugin);
        commandManager.registerAllCommands();

        const refreshCommand = registeredCommands.get('refresh-lore-cache');
        expect(refreshCommand).toBeDefined();

        await refreshCommand.callback();

        // 1. Invoked both rebuildCache and bulkRefresh in sequence
        expect(mockPlugin.characterManager.rebuildCache).toHaveBeenCalledTimes(1);
        expect(mockPlugin.loreSyncService.bulkRefresh).toHaveBeenCalledTimes(1);

        // 2. Triggered workspace signal to refresh workbench and relation graph views
        expect(mockApp.workspace.trigger).toHaveBeenCalledWith('webnovel-workbench-lore-updated');
        if (!enabled) expect(mockNoticeMessages).toEqual([]);
    });

    it('should handle failure during rebuildCache or bulkRefresh gracefully', async () => {
        mockPlugin.characterManager.rebuildCache.mockRejectedValue(new Error('Rebuild failed'));

        const commandManager = new CommandManager(mockPlugin);
        commandManager.registerAllCommands();

        const refreshCommand = registeredCommands.get('refresh-lore-cache');
        expect(refreshCommand).toBeDefined();

        // Should not throw unhandled rejection
        await expect(refreshCommand.callback()).resolves.toBeUndefined();
        expect(mockPlugin.loreSyncService.bulkRefresh).not.toHaveBeenCalled();
    });

    it('should handle failure during bulkRefresh gracefully', async () => {
        mockPlugin.loreSyncService.bulkRefresh.mockRejectedValue(new Error('Bulk sync failed'));

        const commandManager = new CommandManager(mockPlugin);
        commandManager.registerAllCommands();

        const refreshCommand = registeredCommands.get('refresh-lore-cache');
        expect(refreshCommand).toBeDefined();

        // Should not throw unhandled rejection
        await expect(refreshCommand.callback()).resolves.toBeUndefined();
        expect(mockPlugin.characterManager.rebuildCache).toHaveBeenCalledTimes(1);
    });

    it('checks the trimmed next-chapter path before creating a file', async () => {
        const commands = new Map<string, CommandManagerRegisteredCommand>();
        const file = Object.assign(new TFile(), { name: '第1章 标题.md', basename: '第1章 标题', path: '第1章 标题.md', extension: 'md', parent: null });
        const getAbstractFileByPath = vi.fn().mockReturnValue(null);
        const activeView = Object.assign(Object.create(MarkdownView.prototype), {
            file,
            leaf: { openFile: vi.fn().mockResolvedValue(undefined) }
        }) as MarkdownView;
        const plugin = {
            app: {
                vault: { getAbstractFileByPath },
                workspace: { getActiveViewOfType: vi.fn().mockReturnValue(activeView) }
            },
            settings: {},
            immersiveManuscriptManager: { getBookChaptersForFile: vi.fn().mockReturnValue([]) },
            immersiveModeManager: {
                isImmersiveSessionActive: () => false,
                isManuscriptModeActive: () => false,
                getActiveSessionMainView: () => null,
                navigateManuscriptChapter: vi.fn()
            },
            addCommand: (command: CommandManagerRegisteredCommand) => commands.set(command.id, command)
        } as unknown as WebNovelAssistantPlugin;
        const templateSpy = vi.spyOn(TemplateModule, 'resolveChapterTemplateContent').mockResolvedValue(null);
        try {
            new CommandManager(plugin).registerAllCommands();
            expect(commands.get('create-next-chapter')?.checkCallback?.(false)).toBe(true);
            await vi.waitFor(() => {
                expect(getAbstractFileByPath).toHaveBeenCalledWith('第2章.md');
            });
        } finally {
            templateSpy.mockRestore();
        }
    });
});

describe('CommandManager - chapter navigation commands', () => {
    const makeFile = (path: string, parent: TFile['parent'] = null): TFile => {
        const name = path.split('/').pop() ?? path;
        const basename = name.replace(/\.[^/.]+$/, '');
        return Object.assign(new TFile(), { name, basename, path, extension: 'md', parent });
    };

    const makeView = (file: TFile | null) => {
        const openFile = vi.fn().mockResolvedValue(undefined);
        const leaf = { openFile };
        const view = Object.assign(Object.create(MarkdownView.prototype), { file, leaf }) as MarkdownView & {
            leaf: { openFile: ReturnType<typeof vi.fn> };
        };
        return { view, leaf, openFile };
    };

    const createDeferred = <T,>() => {
        let resolve!: (value: T) => void;
        const promise = new Promise<T>(r => { resolve = r; });
        return { promise, resolve };
    };

    const setupChapterCommands = (options: {
        activeView: MarkdownView | null;
        mainView?: MarkdownView | null;
        chapters?: TFile[];
        existingFile?: TFile | null;
        immersive?: boolean;
        manuscript?: boolean;
        createdFile?: TFile;
    }) => {
        const commands = new Map<string, CommandManagerRegisteredCommand>();
        const getAbstractFileByPath = vi.fn().mockReturnValue(options.existingFile ?? null);
        const create = vi.fn().mockResolvedValue(options.createdFile ?? makeFile('第2章.md'));
        const getActiveViewOfType = vi.fn().mockReturnValue(options.activeView);
        const getBookChaptersForFile = vi.fn().mockReturnValue(options.chapters ?? []);
        const getActiveSessionMainView = vi.fn().mockReturnValue(options.mainView ?? options.activeView);
        const navigateManuscriptChapter = vi.fn().mockResolvedValue(undefined);
        const markHandledCreate = vi.fn();
        const refreshManually = vi.fn();
        const plugin = {
            app: {
                vault: { getAbstractFileByPath, create },
                workspace: { getActiveViewOfType }
            },
            settings: {},
            immersiveManuscriptManager: { getBookChaptersForFile },
            immersiveModeManager: {
                isImmersiveSessionActive: () => Boolean(options.immersive),
                isManuscriptModeActive: () => Boolean(options.manuscript),
                getActiveSessionMainView,
                navigateManuscriptChapter
            },
            writingJourneyService: { markHandledCreate },
            fileExplorerPatcher: { refreshManually },
            addCommand: (command: CommandManagerRegisteredCommand) => commands.set(command.id, command)
        } as unknown as WebNovelAssistantPlugin;

        new CommandManager(plugin).registerAllCommands();
        return {
            prevCmd: commands.get('go-to-previous-chapter'),
            nextCmd: commands.get('create-next-chapter'),
            getAbstractFileByPath,
            create,
            getActiveViewOfType,
            getBookChaptersForFile,
            getActiveSessionMainView,
            navigateManuscriptChapter,
            markHandledCreate,
            refreshManually
        };
    };

    beforeEach(() => {
        vi.clearAllMocks();
        resetNoticeMessages();
    });

    it('registers both commands with side-effect-free checkCallback and honors immersive main view isolation', async () => {
        const ch1 = makeFile('Book/第1章.md');
        const ch2 = makeFile('Book/第2章.md');
        const main = makeView(ch2);
        const ref = makeView(makeFile('Book/设定/世界观.md'));
        const templateSpy = vi.spyOn(TemplateModule, 'resolveChapterTemplateContent').mockResolvedValue('');
        try {
            const normal = setupChapterCommands({ activeView: main.view, chapters: [ch1, ch2] });
            expect(normal.prevCmd?.name).toBe('跳转到上一章');
            expect(normal.nextCmd?.name).toBe('跳转到下一章（不存在时创建）');
            expect((normal.prevCmd as unknown as { hotkeys?: unknown }).hotkeys).toBeUndefined();
            expect((normal.nextCmd as unknown as { hotkeys?: unknown }).hotkeys).toBeUndefined();
            expect(normal.prevCmd?.checkCallback?.(true)).toBe(true);
            expect(normal.nextCmd?.checkCallback?.(true)).toBe(true);
            expect(normal.getBookChaptersForFile).not.toHaveBeenCalled();
            expect(main.openFile).not.toHaveBeenCalled();
            expect(normal.create).not.toHaveBeenCalled();
            expect(templateSpy).not.toHaveBeenCalled();

            normal.getActiveViewOfType.mockReturnValue(null);
            expect(normal.prevCmd?.checkCallback?.(true)).toBe(false);
            expect(normal.nextCmd?.checkCallback?.(true)).toBe(false);

            const immersive = setupChapterCommands({
                activeView: ref.view,
                mainView: main.view,
                chapters: [ch1, ch2],
                immersive: true
            });
            expect(immersive.prevCmd?.checkCallback?.(false)).toBe(true);
            await vi.waitFor(() => {
                expect(main.openFile).toHaveBeenCalledWith(ch1, { active: true });
            });
            expect(ref.openFile).not.toHaveBeenCalled();

            immersive.getActiveSessionMainView.mockReturnValue(null);
            expect(immersive.prevCmd?.checkCallback?.(true)).toBe(false);
            expect(immersive.nextCmd?.checkCallback?.(true)).toBe(false);
        } finally {
            templateSpy.mockRestore();
        }
    });

    it('navigates canonical cross-volume neighbors and no-ops on first chapter or non-canonical file', async () => {
        const vol1Last = makeFile('Book/卷一/第1章 起航.md');
        const vol2First = makeFile('Book/卷二/第3章 风暴.md');
        const looseNote = makeFile('Notes/草稿.md');
        const { view, openFile } = makeView(vol1Last);
        const templateSpy = vi.spyOn(TemplateModule, 'resolveChapterTemplateContent').mockResolvedValue('');
        try {
            const h = setupChapterCommands({ activeView: view, chapters: [vol1Last, vol2First] });

            // Previous on first chapter is a no-op
            expect(h.prevCmd?.checkCallback?.(false)).toBe(true);
            await Promise.resolve();
            expect(openFile).not.toHaveBeenCalled();

            // Next jumps to adjacent cross-volume chapter instead of creating
            expect(h.nextCmd?.checkCallback?.(false)).toBe(true);
            await vi.waitFor(() => expect(openFile).toHaveBeenCalledWith(vol2First, { active: true }));
            expect(h.create).not.toHaveBeenCalled();
            expect(templateSpy).not.toHaveBeenCalled();

            // Previous navigates back across volumes
            await Promise.resolve();
            await Promise.resolve();
            view.file = vol2First;
            expect(h.prevCmd?.checkCallback?.(false)).toBe(true);
            await vi.waitFor(() => expect(openFile).toHaveBeenCalledWith(vol1Last, { active: true }));

            // Non-canonical Markdown file does not invent a previous chapter
            await Promise.resolve();
            await Promise.resolve();
            openFile.mockClear();
            view.file = looseNote;
            expect(h.prevCmd?.checkCallback?.(false)).toBe(true);
            await Promise.resolve();
            expect(openFile).not.toHaveBeenCalled();
        } finally {
            templateSpy.mockRestore();
        }
    });

    it.each([
        { manuscript: true, exists: false },
        { manuscript: true, exists: true },
        { manuscript: false, exists: false },
        { manuscript: false, exists: true }
    ])('routes terminal creation and exact-path fallback (manuscript=$manuscript, exists=$exists)', async ({ manuscript, exists }) => {
        vi.useFakeTimers();
        const current = makeFile('第1章.md');
        const next = makeFile('第2章.md');
        const { view, openFile } = makeView(current);
        const templateSpy = vi.spyOn(TemplateModule, 'resolveChapterTemplateContent').mockResolvedValue('Fictional template');
        try {
            const h = setupChapterCommands({
                activeView: view,
                chapters: exists ? [] : [current],
                existingFile: exists ? next : null,
                immersive: manuscript,
                manuscript,
                createdFile: next
            });
            expect(h.nextCmd?.checkCallback?.(false)).toBe(true);
            await vi.waitFor(() => {
                if (manuscript) {
                    expect(h.navigateManuscriptChapter).toHaveBeenCalledWith(next);
                    expect(openFile).not.toHaveBeenCalled();
                } else {
                    expect(openFile).toHaveBeenCalledWith(next, { active: true });
                    expect(h.navigateManuscriptChapter).not.toHaveBeenCalled();
                }
            });
            if (exists) {
                expect(h.create).not.toHaveBeenCalled();
                expect(templateSpy).not.toHaveBeenCalled();
            } else {
                expect(h.markHandledCreate).toHaveBeenCalledWith('第2章.md');
                expect(h.create).toHaveBeenCalledWith('第2章.md', 'Fictional template');
                expect(mockNoticeMessages.some(msg => msg.includes('第2章.md'))).toBe(true);
                vi.advanceTimersByTime(100);
                expect(h.refreshManually).toHaveBeenCalledTimes(1);
            }
        } finally {
            templateSpy.mockRestore();
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it('guards duplicate in-flight work per leaf, supports cancellation, and rechecks target existence after template', async () => {
        const chA = makeFile('BookA/第1章.md');
        const chB = makeFile('BookB/第1章.md');
        const createdDuringModal = makeFile('BookA/第2章.md');
        const leafA = makeView(chA);
        const leafB = makeView(chB);
        const tplA = createDeferred<string | null>();
        const tplB = createDeferred<string | null>();
        let existingA: TFile | null = null;
        const templateSpy = vi.spyOn(TemplateModule, 'resolveChapterTemplateContent')
            .mockReturnValueOnce(tplA.promise)
            .mockReturnValueOnce(tplB.promise);
        try {
            const h = setupChapterCommands({ activeView: leafA.view, chapters: [chA] });
            h.getAbstractFileByPath.mockImplementation((path: string) => (path === '第2章.md' ? existingA : null));

            // Duplicate invocation on leafA is ignored while in flight
            expect(h.nextCmd?.checkCallback?.(false)).toBe(true);
            expect(h.nextCmd?.checkCallback?.(false)).toBe(true);
            expect(templateSpy).toHaveBeenCalledTimes(1);

            // Unrelated leafB is not blocked and cancellation aborts cleanly
            h.getActiveViewOfType.mockReturnValue(leafB.view);
            h.getBookChaptersForFile.mockReturnValue([chB]);
            expect(h.nextCmd?.checkCallback?.(false)).toBe(true);
            expect(templateSpy).toHaveBeenCalledTimes(2);
            tplB.resolve(null);
            await Promise.resolve();
            expect(h.create).not.toHaveBeenCalled();
            expect(leafB.openFile).not.toHaveBeenCalled();

            // Target appears before leafA template resolves -> opens existing file without creating
            h.getActiveViewOfType.mockReturnValue(leafA.view);
            existingA = createdDuringModal;
            tplA.resolve('Fictional template');
            await vi.waitFor(() => {
                expect(leafA.openFile).toHaveBeenCalledWith(createdDuringModal, { active: true });
            });
            expect(h.create).not.toHaveBeenCalled();
        } finally {
            templateSpy.mockRestore();
        }
    });

    it.each(['rename', 'switch'] as const)('aborts creation if source file mutates (%s) during async template selection', async (mutation) => {
        const current = makeFile('第1章.md');
        const { view, openFile } = makeView(current);
        const tpl = createDeferred<string | null>();
        const templateSpy = vi.spyOn(TemplateModule, 'resolveChapterTemplateContent').mockReturnValue(tpl.promise);
        try {
            const h = setupChapterCommands({ activeView: view, chapters: [current] });
            expect(h.nextCmd?.checkCallback?.(false)).toBe(true);

            if (mutation === 'rename') {
                current.path = '第1章-改名.md';
            } else {
                view.file = makeFile('第9章.md');
            }
            tpl.resolve('Fictional template');
            await Promise.resolve();
            await Promise.resolve();

            expect(h.create).not.toHaveBeenCalled();
            expect(openFile).not.toHaveBeenCalled();
        } finally {
            templateSpy.mockRestore();
        }
    });
});

interface MockEditor {
    getSelection: () => string;
}

interface MockView {
    file: TFile | null;
}

interface MockCommand {
    id: string;
    icon?: string;
    editorCheckCallback?: (checking: boolean, editor: MockEditor, view: MockView) => boolean | void;
}

describe('CommandManager - annotate-to-dictionary', () => {
    let mockApp: {
        workspace: {
            trigger: ReturnType<typeof vi.fn>;
            getLeavesOfType: ReturnType<typeof vi.fn>;
        };
        vault: {
            getAbstractFileByPath: ReturnType<typeof vi.fn>;
        };
    };
    let mockPlugin: {
        app: unknown;
        settings: Record<string, unknown>;
        proofreadingManager: {
            isFileInsideDictionary: ReturnType<typeof vi.fn>;
            prepareDictionaryForEditing: ReturnType<typeof vi.fn>;
        };
        addCommand: ReturnType<typeof vi.fn>;
    };
    let registeredCommands: Map<string, MockCommand>;
    const chapterFile = { name: 'Chapter1.md', path: 'NovelBook/Chapter1.md', basename: 'Chapter1', extension: 'md' } as unknown as TFile;
    const nonChapterFile = { name: 'Note.md', path: 'Other/Note.md', basename: 'Note', extension: 'md' } as unknown as TFile;
    const dictFile = { name: '错词.md', path: 'NovelBook/校对词典/错词.md', basename: '错词', extension: 'md' } as unknown as TFile;

    beforeEach(() => {
        vi.clearAllMocks();
        registeredCommands = new Map();

        mockApp = {
            workspace: {
                trigger: vi.fn(),
                getLeavesOfType: vi.fn().mockReturnValue([])
            },
            vault: {
                getAbstractFileByPath: vi.fn()
            }
        };

        mockPlugin = {
            app: mockApp,
            settings: {},
            proofreadingManager: {
                isFileInsideDictionary: vi.fn().mockImplementation((p: TFile | string) => {
                    const path = typeof p === 'string' ? p : p?.path;
                    return path?.startsWith('NovelBook/校对词典') ?? false;
                }),
                prepareDictionaryForEditing: vi.fn().mockResolvedValue('NovelBook/校对词典')
            },
            addCommand: vi.fn().mockImplementation((cmd: MockCommand) => {
                registeredCommands.set(cmd.id, cmd);
            })
        };
    });

    it('should register annotate-to-dictionary editor command with stable id and spell-check icon', () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('annotate-to-dictionary');
        expect(cmd).toBeDefined();
        expect(cmd?.id).toBe('annotate-to-dictionary');
        expect(cmd?.icon).toBe('spell-check');
        expect(cmd?.editorCheckCallback).toBeDefined();
        expect(registeredCommands.has('refresh-creative-homepage')).toBe(false);
        expect(registeredCommands.has('reset-stream-session')).toBe(false);
        expect(registeredCommands.has('reset-immersive-layout')).toBe(false);
    });

    it('should return true on checking when selection is valid single-line text in a Markdown file', () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('annotate-to-dictionary');
        const mockEditor: MockEditor = { getSelection: () => '迫不急待' };
        const mockView: MockView = { file: chapterFile };

        const available = cmd?.editorCheckCallback?.(true, mockEditor, mockView);
        expect(available).toBe(true);
    });

    it('should return false on checking when selection is empty (no fallback to cursor word)', () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('annotate-to-dictionary');
        const mockEditor: MockEditor = { getSelection: () => '' };
        const mockView: MockView = { file: chapterFile };

        const available = cmd?.editorCheckCallback?.(true, mockEditor, mockView);
        expect(available).toBe(false);
    });

    it('should return false on checking when selection is multiline or >= 50 characters', () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('annotate-to-dictionary');
        const multilineEditor: MockEditor = { getSelection: () => '第一行\n第二行' };
        const longEditor: MockEditor = { getSelection: () => '字'.repeat(50) };
        const mockView: MockView = { file: chapterFile };

        expect(cmd?.editorCheckCallback?.(true, multilineEditor, mockView)).toBe(false);
        expect(cmd?.editorCheckCallback?.(true, longEditor, mockView)).toBe(false);
    });

    it('should allow a non-chapter file but reject dictionary files and a missing file', () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('annotate-to-dictionary');
        const mockEditor: MockEditor = { getSelection: () => '迫不急待' };

        expect(cmd?.editorCheckCallback?.(true, mockEditor, { file: nonChapterFile })).toBe(true);
        expect(cmd?.editorCheckCallback?.(true, mockEditor, { file: dictFile })).toBe(false);
        expect(cmd?.editorCheckCallback?.(true, mockEditor, { file: null })).toBe(false);
    });

    it('should call prepareDictionaryForEditing and open AnnotateDictModal on execution', async () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('annotate-to-dictionary');
        const mockEditor: MockEditor = { getSelection: () => '  迫不急待  ' };
        const mockView: MockView = { file: chapterFile };

        const result = cmd?.editorCheckCallback?.(false, mockEditor, mockView);
        expect(result).toBe(true);

        // Allow async promise microtask to complete
        await Promise.resolve();

        expect(mockPlugin.proofreadingManager.prepareDictionaryForEditing).toHaveBeenCalledTimes(1);
        expect(mockAnnotateModalOpen).toHaveBeenCalledTimes(1);
    });

    it('should catch prepareDictionaryForEditing failure gracefully without throwing', async () => {
        mockPlugin.proofreadingManager.prepareDictionaryForEditing.mockRejectedValue(new Error('Permission denied'));

        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('annotate-to-dictionary');
        const mockEditor: MockEditor = { getSelection: () => '迫不急待' };
        const mockView: MockView = { file: chapterFile };

        const result = cmd?.editorCheckCallback?.(false, mockEditor, mockView);
        expect(result).toBe(true);

        // Allow async promise microtask to complete
        await Promise.resolve();

        expect(mockPlugin.proofreadingManager.prepareDictionaryForEditing).toHaveBeenCalledTimes(1);
        expect(mockAnnotateModalOpen).not.toHaveBeenCalled();
    });
});

describe('CommandManager - toggle-editor-typewriter', () => {
    let mockDispatch: ReturnType<typeof vi.fn>;
    let mockApp: {
        workspace: {
            trigger: ReturnType<typeof vi.fn>;
            updateOptions: ReturnType<typeof vi.fn>;
            getLeavesOfType: ReturnType<typeof vi.fn>;
        };
        vault: {
            getAbstractFileByPath: ReturnType<typeof vi.fn>;
        };
    };
    let mockPlugin: {
        app: unknown;
        settings: {
            editorTypewriter?: {
                enabled: boolean;
                centerOffset: number;
                unfocusedOpacity: number;
            };
            immersive?: {
                typewriterEnabled?: boolean;
            };
        };
        saveSettings: ReturnType<typeof vi.fn>;
        addCommand: ReturnType<typeof vi.fn>;
    };
    let registeredCommands: Map<string, { id: string; name: string; callback?: () => unknown }>;

    beforeEach(() => {
        vi.clearAllMocks();
        resetNoticeMessages();
        registeredCommands = new Map();

        mockDispatch = vi.fn();
        const mockView = Object.create(MarkdownView.prototype) as MarkdownView;
        (mockView as unknown as { editor: { cm: { dispatch: typeof mockDispatch } } }).editor = {
            cm: { dispatch: mockDispatch }
        };

        mockApp = {
            workspace: {
                trigger: vi.fn(),
                updateOptions: vi.fn(),
                getLeavesOfType: vi.fn().mockReturnValue([{ view: mockView }])
            },
            vault: {
                getAbstractFileByPath: vi.fn()
            }
        };

        mockPlugin = {
            app: mockApp,
            settings: {},
            saveSettings: vi.fn().mockResolvedValue(undefined),
            addCommand: vi.fn().mockImplementation((cmd: { id: string; name: string; callback?: () => unknown }) => {
                registeredCommands.set(cmd.id, cmd);
            })
        };
    });

    it('should register toggle-editor-typewriter with stable id and localized name', () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('toggle-editor-typewriter');
        expect(cmd).toBeDefined();
        expect(cmd?.id).toBe('toggle-editor-typewriter');
        expect(cmd?.name).toBe('启用/禁用普通编辑打字机滚动');
    });

    it('should initialize missing settings, toggle off to on, persist, refresh editors, and leave immersive isolated', async () => {
        mockPlugin.settings = {
            immersive: { typewriterEnabled: true }
        };

        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('toggle-editor-typewriter');
        await cmd?.callback?.();

        expect(mockPlugin.settings.editorTypewriter).toEqual({
            enabled: true,
            centerOffset: 0,
            unfocusedOpacity: 0.4
        });
        expect(mockPlugin.settings.immersive?.typewriterEnabled).toBe(true);
        expect(mockPlugin.saveSettings).toHaveBeenCalledTimes(1);
		expect(mockApp.workspace.updateOptions).not.toHaveBeenCalled();
        expect(mockDispatch).toHaveBeenCalledWith({});
        expect(mockNoticeMessages).toContain('[开启] 普通编辑打字机滚动已开启');
    });

    it('should toggle on to off, persist, refresh editors, and show disabled notice', async () => {
        mockPlugin.settings.editorTypewriter = {
            enabled: true,
            centerOffset: 5,
            unfocusedOpacity: 0.5
        };

        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('toggle-editor-typewriter');
        await cmd?.callback?.();

        expect(mockPlugin.settings.editorTypewriter?.enabled).toBe(false);
        expect(mockPlugin.settings.editorTypewriter?.centerOffset).toBe(5);
        expect(mockPlugin.saveSettings).toHaveBeenCalledTimes(1);
		expect(mockApp.workspace.updateOptions).not.toHaveBeenCalled();
        expect(mockDispatch).toHaveBeenCalledWith({});
        expect(mockNoticeMessages).toContain('[关闭] 普通编辑打字机滚动已关闭');
    });

    it('should rollback state, skip refresh, and show failure notice on save error', async () => {
        mockPlugin.settings.editorTypewriter = {
            enabled: false,
            centerOffset: 0,
            unfocusedOpacity: 0.4
        };
        mockPlugin.saveSettings.mockRejectedValue(new Error('Disk write error'));

        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('toggle-editor-typewriter');
        await expect(Promise.resolve(cmd?.callback?.())).resolves.toBeUndefined();

        expect(mockPlugin.settings.editorTypewriter.enabled).toBe(false);
        expect(mockApp.workspace.updateOptions).not.toHaveBeenCalled();
        expect(mockDispatch).not.toHaveBeenCalled();
        expect(mockNoticeMessages).toContain('保存设置失败，请检查磁盘空间和权限');
    });
});

describe('CommandManager - split-chapter-at-cursor', () => {
    let mockApp: {
        workspace: {
            trigger: ReturnType<typeof vi.fn>;
            getLeavesOfType: ReturnType<typeof vi.fn>;
        };
        vault: {
            getAbstractFileByPath: ReturnType<typeof vi.fn>;
        };
    };
    let mockPlugin: {
        app: unknown;
        settings: {
            enableChapterTemplate: boolean;
            chapterTemplatePaths: string[];
            chapterTemplatePath: string;
        };
        fileExplorerPatcher: {
            refreshManually: ReturnType<typeof vi.fn>;
        };
        addCommand: ReturnType<typeof vi.fn>;
        editorTracker?: {
            handleStructuralEdit: ReturnType<typeof vi.fn>;
        };
    };
    let registeredCommands: Map<string, CommandManagerRegisteredCommand>;

    beforeEach(() => {
        vi.clearAllMocks();
        resetNoticeMessages();
        registeredCommands = new Map();

        mockApp = {
            workspace: {
                trigger: vi.fn(),
                getLeavesOfType: vi.fn().mockReturnValue([])
            },
            vault: {
                getAbstractFileByPath: vi.fn()
            }
        };

        mockPlugin = {
            app: mockApp,
            settings: {
                enableChapterTemplate: false,
                chapterTemplatePaths: [],
                chapterTemplatePath: ''
            },
            fileExplorerPatcher: {
                refreshManually: vi.fn()
            },
            addCommand: vi.fn().mockImplementation((cmd: CommandManagerRegisteredCommand) => {
                registeredCommands.set(cmd.id, cmd);
            })
        };
    });

    it('should register split-chapter-at-cursor with bilingual name, scissors icon, and editorCheckCallback', () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('split-chapter-at-cursor');
        expect(cmd).toBeDefined();
        expect(cmd?.id).toBe('split-chapter-at-cursor');
        expect(cmd?.name).toBe('在光标处拆分章节');
        expect(cmd?.icon).toBe('scissors');
        expect(cmd?.editorCheckCallback).toBeDefined();
    });

    it('should only be available for full MarkdownView (checking=true)', () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('split-chapter-at-cursor');
        const notMarkdownView = {} as unknown as MarkdownView;
        const mockEditor = {} as unknown as Editor;
        expect(cmd?.editorCheckCallback?.(true, mockEditor, notMarkdownView)).toBe(false);

        const markdownView = Object.create(MarkdownView.prototype) as MarkdownView;
        expect(cmd?.editorCheckCallback?.(true, mockEditor, markdownView)).toBe(true);
    });

    it('should invoke splitChapterAtCursor and pass naming prompt and explorer refresh callbacks', async () => {
        const splitSpy = vi.spyOn(ChapterSplitterModule, 'splitChapterAtCursor').mockResolvedValue(true);

        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('split-chapter-at-cursor');
        const mockEditor = {} as unknown as Editor;
        const mockView = Object.create(MarkdownView.prototype) as MarkdownView;

        const checkRes = cmd?.editorCheckCallback?.(false, mockEditor, mockView);
        expect(checkRes).toBe(true);

        // Allow async invocation in editorCheckCallback to run
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(splitSpy).toHaveBeenCalledTimes(1);
        const options = splitSpy.mock.calls[0][0];
        expect(options.app).toBe(mockApp);
        expect(options.view).toBe(mockView);
        expect(options.editor).toBe(mockEditor);
        expect(options.settings).toBe(mockPlugin.settings);
        expect(options.onRequestName).toBeDefined();

        // Test onRefreshExplorer passes through to refreshManually
        options.onRefreshExplorer?.();
        expect(mockPlugin.fileExplorerPatcher.refreshManually).toHaveBeenCalledTimes(1);

        // Test onStructuralEdit passes through to editorTracker.handleStructuralEdit
        expect(options.onStructuralEdit).toBeDefined();
        mockPlugin.editorTracker = { handleStructuralEdit: vi.fn() };
        const dummyFile = new TFile();
        options.onStructuralEdit?.(dummyFile, 'before', 'after');
        expect(mockPlugin.editorTracker.handleStructuralEdit).toHaveBeenCalledWith(dummyFile, 'before', 'after');

        splitSpy.mockRestore();
    });

    it('should catch unexpected errors at the command boundary and show error notice', async () => {
        const splitSpy = vi.spyOn(ChapterSplitterModule, 'splitChapterAtCursor').mockRejectedValue(new Error('Fatal explosion'));

        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('split-chapter-at-cursor');
        const mockEditor = {} as unknown as Editor;
        const mockView = Object.create(MarkdownView.prototype) as MarkdownView;

        cmd?.editorCheckCallback?.(false, mockEditor, mockView);

        // Allow async invocation in editorCheckCallback to run
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(mockNoticeMessages).toContain('创建新章节失败: Error: Fatal explosion');
        splitSpy.mockRestore();
    });
});

describe('CommandManager - toggle-immersive-auxiliary-regions', () => {
    let mockApp: unknown;
    let mockPlugin: {
        app: unknown;
        settings: { typography: { enableBodyFontSize: boolean; bodyFontSize: number } };
        immersiveModeManager: {
            canToggleAuxiliaryRegions: ReturnType<typeof vi.fn>;
            toggleAllAuxiliaryRegions: ReturnType<typeof vi.fn>;
        };
        addCommand: ReturnType<typeof vi.fn>;
    };
    let registeredCommands: Map<string, CommandManagerRegisteredCommand>;

    beforeEach(() => {
        vi.clearAllMocks();
        registeredCommands = new Map();

        mockApp = {
            workspace: {
                trigger: vi.fn(),
                getLeavesOfType: vi.fn().mockReturnValue([])
            },
            vault: {
                getAbstractFileByPath: vi.fn()
            }
        };

        mockPlugin = {
            app: mockApp,
            settings: {
                typography: {
                    enableBodyFontSize: false,
                    bodyFontSize: 16
                }
            },
            immersiveModeManager: {
                canToggleAuxiliaryRegions: vi.fn().mockReturnValue(true),
                toggleAllAuxiliaryRegions: vi.fn().mockResolvedValue(undefined)
            },
            addCommand: vi.fn().mockImplementation((cmd: CommandManagerRegisteredCommand) => {
                registeredCommands.set(cmd.id, cmd);
            })
        };
    });

    it('should register toggle-immersive-auxiliary-regions with checkCallback on desktop', () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('toggle-immersive-auxiliary-regions');
        expect(cmd).toBeDefined();
        expect(cmd?.id).toBe('toggle-immersive-auxiliary-regions');
        expect(cmd?.name).toBe('沉浸模式：隐藏/恢复全部辅助区域');
        expect(cmd?.icon).toBe('panels-top-left');
        expect(cmd?.checkCallback).toBeDefined();
    });

    it('should query immersiveModeManager.canToggleAuxiliaryRegions in checkCallback when checking=true', () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('toggle-immersive-auxiliary-regions');

        mockPlugin.immersiveModeManager.canToggleAuxiliaryRegions.mockReturnValue(false);
        expect(cmd?.checkCallback?.(true)).toBe(false);

        mockPlugin.immersiveModeManager.canToggleAuxiliaryRegions.mockReturnValue(true);
        expect(cmd?.checkCallback?.(true)).toBe(true);
    });

    it('should invoke toggleAllAuxiliaryRegions when checking=false if eligible', () => {
        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('toggle-immersive-auxiliary-regions');

        mockPlugin.immersiveModeManager.canToggleAuxiliaryRegions.mockReturnValue(false);
        const res1 = cmd?.checkCallback?.(false);
        expect(res1).toBe(false);
        expect(mockPlugin.immersiveModeManager.toggleAllAuxiliaryRegions).not.toHaveBeenCalled();

        mockPlugin.immersiveModeManager.canToggleAuxiliaryRegions.mockReturnValue(true);
        const res2 = cmd?.checkCallback?.(false);
        expect(res2).toBe(true);
        expect(mockPlugin.immersiveModeManager.toggleAllAuxiliaryRegions).toHaveBeenCalledTimes(1);
    });

    it('registers toggle-immersive-mode on mobile while keeping toggle-immersive-auxiliary-regions desktop-only', async () => {
        const { Platform } = await import('obsidian');
        const originalIsMobile = Platform.isMobile;
        Platform.isMobile = true;
        try {
            registeredCommands.clear();
            const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
            commandManager.registerAllCommands();

            expect(registeredCommands.get('toggle-immersive-mode')).toBeDefined();
            expect(registeredCommands.get('toggle-immersive-auxiliary-regions')).toBeUndefined();
        } finally {
            Platform.isMobile = originalIsMobile;
        }
    });
});

describe('CommandManager - compare-chapter-snapshot', () => {
    it('allows opening snapshot comparison for eligible exception-directory chapters without a book landmark', async () => {
        const registeredCommands = new Map<string, CommandManagerRegisteredCommand>();
        const openComparison = vi.fn().mockResolvedValue(undefined);
        const getJourneyLog = vi.fn().mockResolvedValue({ status: 'valid', log: { events: [] } });
        const exceptionFile = Object.assign(new TFile(), {
            path: 'Extras/SideStory.md',
            name: 'SideStory.md',
            basename: 'SideStory',
            extension: 'md',
            parent: { path: 'Extras', isRoot: () => false, parent: { path: '', isRoot: () => true, parent: null } }
        });
        const ownerDocument = {} as Document;
        const sourceEditor = {} as MarkdownView;

        const mockPlugin = {
            app: {
                vault: {
                    getAbstractFileByPath: vi.fn().mockReturnValue(null)
                }
            },
            settings: {
                workspaceFolders: [],
                enableStrictChapterMode: true,
                strictChapterExceptions: ['Extras']
            },
            cacheManager: {
                isEligibleForChapterList: vi.fn().mockReturnValue(true)
            },
            services: {
                getOptional: vi.fn((key: string) => {
                    if (key === 'ChapterSnapshotManager') {
                        return {
                            resolveCommandContext: () => ({ file: exceptionFile, ownerDocument, sourceEditor }),
                            openComparison
                        };
                    }
                    if (key === 'WritingJourneyService') {
                        return { getJourneyLog };
                    }
                    return undefined;
                })
            },
            addCommand: vi.fn((cmd: CommandManagerRegisteredCommand) => {
                registeredCommands.set(cmd.id, cmd);
            })
        };

        const commandManager = new CommandManager(mockPlugin as unknown as WebNovelAssistantPlugin);
        commandManager.registerAllCommands();

        const cmd = registeredCommands.get('compare-chapter-snapshot');
        expect(cmd).toBeDefined();
        expect(cmd?.checkCallback?.(true)).toBe(true);
        expect(cmd?.checkCallback?.(false)).toBe(true);

        await vi.waitFor(() => {
            expect(openComparison).toHaveBeenCalledWith({
                file: exceptionFile,
                ownerDocument,
                sourceEditor,
                allJourneyEvents: []
            });
        });
        expect(getJourneyLog).not.toHaveBeenCalled();
    });
});
