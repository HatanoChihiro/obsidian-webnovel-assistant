import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TypographyManager } from '../src/services/TypographyManager';
import type { App } from 'obsidian';
import type { WebNovelAssistantPlugin } from '../src/types/plugin';
import { TFile, MarkdownView } from 'obsidian';

describe('TypographyManager', () => {
	let mockPlugin: WebNovelAssistantPlugin;
	let manager: TypographyManager;

	beforeEach(() => {
		mockPlugin = {
			settings: {
				homepagePath: '创作主页.md',
				workspaceFolders: ['Work Novel'],
				typography: {
					enabled: true,
					applyToChapters: true,
					applyToLore: true,
					applyToNovelInfo: true,
					applyToTimeline: true,
					applyToForeshadowing: true,
					applyToTask: true,
					enableBodyFontSize: true,
					bodyFontSize: 20
				}
			},
			cacheManager: {
				isFileInWorkspace: vi.fn((file: TFile) => {
					return file.path.startsWith('Work Novel/');
				})
			}
		} as unknown as WebNovelAssistantPlugin;

		manager = new TypographyManager({ workspace: { getLeavesOfType: () => [] } } as any, mockPlugin);
	});

	it('applies body font size only through the typography variable on registered previews', () => {
		const setProperty = vi.fn();
		const removeProperty = vi.fn();
		const preview = {
			addClass: vi.fn(),
			removeClass: vi.fn(),
			style: { setProperty, removeProperty }
		} as unknown as HTMLElement;

		manager.registerPreviewElement(preview);
		expect(setProperty).toHaveBeenCalledWith('--wn-type-font-size', '20px');
		expect(setProperty).toHaveBeenCalledWith('--wn-type-para-before', '0em');

		mockPlugin.settings.typography.bodyFontSize = 24;
		mockPlugin.settings.typography.paragraphSpacingBefore = '1em';
		mockPlugin.settings.typography.paragraphSpacing = '0em';
		manager.updateTypography();
		expect(setProperty).toHaveBeenCalledWith('--wn-type-font-size', '24px');
		expect(setProperty).toHaveBeenCalledWith('--wn-type-para-before', '1em');
		expect(setProperty).toHaveBeenCalledWith('--wn-type-para-spacing', '0em');

		manager.unregisterPreviewElement(preview);
		expect(removeProperty).toHaveBeenCalledWith('--wn-type-font-size');
		expect(removeProperty).toHaveBeenCalledWith('--wn-type-para-before');
	});

	it('removes the custom font-size variable when body size control is disabled', () => {
		const removeProperty = vi.fn();
		const preview = {
			addClass: vi.fn(),
			removeClass: vi.fn(),
			style: { setProperty: vi.fn(), removeProperty }
		} as unknown as HTMLElement;

		mockPlugin.settings.typography.enableBodyFontSize = false;
		manager.registerPreviewElement(preview);

		expect(removeProperty).toHaveBeenCalledWith('--wn-type-font-size');
	});

	it('applies card indent to every workspace document and cleans it up', () => {
		const createDocumentMock = () => {
			const body = {
				addClass: vi.fn(),
				removeClass: vi.fn(),
				style: {
					setProperty: vi.fn(),
					removeProperty: vi.fn()
				}
			};
			return { body, document: { body } as unknown as Document };
		};
		const main = createDocumentMock();
		const secondary = createDocumentMock();
		const app = {
			workspace: {
				containerEl: { ownerDocument: main.document },
				getLeavesOfType: () => [],
				iterateAllLeaves: (callback: (leaf: { containerEl: { ownerDocument: Document } }) => void) => {
					callback({ containerEl: { ownerDocument: secondary.document } });
				}
			}
		} as unknown as App;
		const cardManager = new TypographyManager(app, mockPlugin);

		mockPlugin.settings.typography.applyToCards = true;
		mockPlugin.settings.typography.enableIndent = true;
		mockPlugin.settings.typography.enableReadingModeCompat = true;
		mockPlugin.settings.typography.indentSize = '3em';
		cardManager.updateCardTypography();

		expect(main.body.addClass).toHaveBeenCalledWith('wn-card-indent-active');
		expect(secondary.body.addClass).toHaveBeenCalledWith('wn-card-indent-active');
		expect(main.body.addClass).toHaveBeenCalledWith('wn-card-reading-compat-active');
		expect(main.body.style.setProperty).toHaveBeenCalledWith('--wn-card-indent', '3em');

		mockPlugin.settings.typography.enableIndent = false;
		cardManager.updateCardTypography();
		expect(main.body.removeClass).toHaveBeenCalledWith('wn-card-indent-active');
		expect(main.body.removeClass).toHaveBeenCalledWith('wn-card-reading-compat-active');
		expect(main.body.style.removeProperty).toHaveBeenCalledWith('--wn-card-indent');

		mockPlugin.settings.typography.enableIndent = true;
		cardManager.destroy();
		expect(secondary.body.removeClass).toHaveBeenCalledWith('wn-card-indent-active');
		expect(secondary.body.removeClass).toHaveBeenCalledWith('wn-card-reading-compat-active');
		expect(secondary.body.style.removeProperty).toHaveBeenCalledWith('--wn-card-indent');
	});

	it('should apply typography to chapter files INSIDE workspace', () => {
		const fileInWorkspace = new TFile();
		fileInWorkspace.path = 'Work Novel/第01章 测试.md';
		fileInWorkspace.name = '第01章 测试.md';

		expect(manager.shouldApplyTypography(fileInWorkspace)).toBe(true);
	});

	it('should NOT apply typography to chapter files OUTSIDE workspace', () => {
		const fileOutsideWorkspace = new TFile();
		fileOutsideWorkspace.path = 'Random Notes/第01章 日常笔记.md';
		fileOutsideWorkspace.name = '第01章 日常笔记.md';

		expect(manager.shouldApplyTypography(fileOutsideWorkspace)).toBe(false);
	});

	it('should handle applyToOther setting for non-chapter non-functional files inside workspace', () => {
		const outlineFile = new TFile();
		outlineFile.path = 'Work Novel/全书大纲.md';
		outlineFile.name = '全书大纲.md';

		// Default applyToOther is false/undefined in initial mock
		expect(manager.shouldApplyTypography(outlineFile)).toBe(false);

		// Enable applyToOther
		mockPlugin.settings.typography.applyToOther = true;
		expect(manager.shouldApplyTypography(outlineFile)).toBe(true);

		// Disable applyToOther
		mockPlugin.settings.typography.applyToOther = false;
		expect(manager.shouldApplyTypography(outlineFile)).toBe(false);
	});

	it('applies typography to ordinary files across the vault when enableGlobal is true', () => {
		const chapterOutside = new TFile();
		chapterOutside.path = 'Random Notes/第01章 日常笔记.md';
		chapterOutside.name = '第01章 日常笔记.md';

		const noteOutside = new TFile();
		noteOutside.path = 'Personal/灵感草稿.md';
		noteOutside.name = '灵感草稿.md';

		// When enableGlobal is false
		mockPlugin.settings.typography.enableGlobal = false;
		expect(manager.shouldApplyTypography(chapterOutside)).toBe(false);
		expect(manager.shouldApplyTypography(noteOutside)).toBe(false);

		// When enableGlobal is true
		mockPlugin.settings.typography.enableGlobal = true;
		mockPlugin.settings.typography.applyToChapters = false;
		mockPlugin.settings.typography.applyToOther = false;

		// Ordinary documents anywhere in vault receive typography
		expect(manager.shouldApplyTypography(chapterOutside)).toBe(true);
		expect(manager.shouldApplyTypography(noteOutside)).toBe(true);
	});

	it('preserves functional documents controls and homepage exclusion when enableGlobal is true', () => {
		mockPlugin.settings.typography.enableGlobal = true;

		// 1. Homepage remains excluded
		const homepage = new TFile();
		homepage.path = '创作主页.md';
		homepage.name = '创作主页.md';
		expect(manager.shouldApplyTypography(homepage)).toBe(false);

		// 2. Lore file obeys applyToLore
		const loreFile = new TFile();
		loreFile.path = 'Work Novel/设定/主角.md';
		loreFile.name = '主角.md';
		loreFile.parent = { name: '设定', isRoot: () => false, parent: null } as never;

		mockPlugin.settings.typography.applyToLore = false;
		expect(manager.shouldApplyTypography(loreFile)).toBe(false);
		mockPlugin.settings.typography.applyToLore = true;
		expect(manager.shouldApplyTypography(loreFile)).toBe(true);

		// 3. Novel info obeys applyToNovelInfo
		const novelInfo = new TFile();
		novelInfo.path = 'Work Novel/作品信息.md';
		novelInfo.name = '作品信息.md';
		mockPlugin.settings.typography.applyToNovelInfo = false;
		expect(manager.shouldApplyTypography(novelInfo)).toBe(false);
		mockPlugin.settings.typography.applyToNovelInfo = true;
		expect(manager.shouldApplyTypography(novelInfo)).toBe(true);

		// 4. Timeline obeys applyToTimeline
		const timeline = new TFile();
		timeline.path = 'Work Novel/时间线.md';
		timeline.name = '时间线.md';
		mockPlugin.settings.typography.applyToTimeline = false;
		expect(manager.shouldApplyTypography(timeline)).toBe(false);
		mockPlugin.settings.typography.applyToTimeline = true;
		expect(manager.shouldApplyTypography(timeline)).toBe(true);

		// 5. Foreshadowing obeys applyToForeshadowing
		const foreshadowing = new TFile();
		foreshadowing.path = 'Work Novel/伏笔.md';
		foreshadowing.name = '伏笔.md';
		mockPlugin.settings.typography.applyToForeshadowing = false;
		expect(manager.shouldApplyTypography(foreshadowing)).toBe(false);
		mockPlugin.settings.typography.applyToForeshadowing = true;
		expect(manager.shouldApplyTypography(foreshadowing)).toBe(true);

		// 6. Task obeys applyToTask
		const task = new TFile();
		task.path = 'Work Novel/限时任务.md';
		task.name = '限时任务.md';
		mockPlugin.settings.typography.applyToTask = false;
		expect(manager.shouldApplyTypography(task)).toBe(false);
		mockPlugin.settings.typography.applyToTask = true;
		expect(manager.shouldApplyTypography(task)).toBe(true);
	});

	it('treats outside-workspace files as ordinary notes regardless of functional names or lore folders', () => {
		const outsideLoreFile = new TFile();
		outsideLoreFile.path = 'Random Notes/设定/外部主角.md';
		outsideLoreFile.name = '外部主角.md';
		outsideLoreFile.parent = { name: '设定', isRoot: () => false, parent: null } as never;

		const outsideTimelineFile = new TFile();
		outsideTimelineFile.path = 'Random Notes/时间线.md';
		outsideTimelineFile.name = '时间线.md';

		const outsideTimelineKeywordFile = new TFile();
		outsideTimelineKeywordFile.path = 'Random Notes/多条时间线整理笔记.md';
		outsideTimelineKeywordFile.name = '多条时间线整理笔记.md';

		const outsideNovelInfoFile = new TFile();
		outsideNovelInfoFile.path = 'Random Notes/作品信息.md';
		outsideNovelInfoFile.name = '作品信息.md';

		// 1. When enableGlobal is false: outside-workspace files are always excluded
		mockPlugin.settings.typography.enableGlobal = false;
		mockPlugin.settings.typography.applyToLore = true;
		mockPlugin.settings.typography.applyToTimeline = true;
		mockPlugin.settings.typography.applyToNovelInfo = true;

		expect(manager.shouldApplyTypography(outsideLoreFile)).toBe(false);
		expect(manager.shouldApplyTypography(outsideTimelineFile)).toBe(false);
		expect(manager.shouldApplyTypography(outsideTimelineKeywordFile)).toBe(false);
		expect(manager.shouldApplyTypography(outsideNovelInfoFile)).toBe(false);

		// 2. When enableGlobal is true: outside-workspace files are treated as ordinary notes even if functional switches are false
		mockPlugin.settings.typography.enableGlobal = true;
		mockPlugin.settings.typography.applyToLore = false;
		mockPlugin.settings.typography.applyToTimeline = false;
		mockPlugin.settings.typography.applyToNovelInfo = false;
		mockPlugin.settings.typography.applyToForeshadowing = false;
		mockPlugin.settings.typography.applyToTask = false;

		expect(manager.shouldApplyTypography(outsideLoreFile)).toBe(true);
		expect(manager.shouldApplyTypography(outsideTimelineFile)).toBe(true);
		expect(manager.shouldApplyTypography(outsideTimelineKeywordFile)).toBe(true);
		expect(manager.shouldApplyTypography(outsideNovelInfoFile)).toBe(true);
	});

	it('treats files in strictChapterExceptions as chapters when strict chapter mode is enabled', () => {
		mockPlugin.settings.typography.enableGlobal = false;
		mockPlugin.settings.typography.applyToChapters = true;
		mockPlugin.settings.typography.applyToOther = false;
		mockPlugin.settings.enableStrictChapterMode = true;
		mockPlugin.isFileInStrictChapterException = (f: TFile) => f.path.startsWith('Work Novel/Extras/');

		const exceptionChapter = new TFile();
		exceptionChapter.path = 'Work Novel/Extras/SideStory.md';
		exceptionChapter.name = 'SideStory.md';

		expect(manager.shouldApplyTypography(exceptionChapter)).toBe(true);

		mockPlugin.settings.typography.applyToChapters = false;
		expect(manager.shouldApplyTypography(exceptionChapter)).toBe(false);
	});

	it('uses exact filename matching for timeline, foreshadowing, and task documents inside workspace', () => {
		mockPlugin.settings.typography.enableGlobal = false;
		mockPlugin.settings.typography.applyToChapters = true;
		mockPlugin.settings.typography.applyToOther = true;
		mockPlugin.settings.typography.applyToTimeline = false;
		mockPlugin.settings.typography.applyToForeshadowing = false;
		mockPlugin.settings.typography.applyToTask = false;

		const chapterWithTimelineWord = new TFile();
		chapterWithTimelineWord.path = 'Work Novel/第01章 时间线交汇.md';
		chapterWithTimelineWord.name = '第01章 时间线交汇.md';

		const noteWithForeshadowingWord = new TFile();
		noteWithForeshadowingWord.path = 'Work Novel/关于伏笔的构思.md';
		noteWithForeshadowingWord.name = '关于伏笔的构思.md';

		const noteWithTaskWord = new TFile();
		noteWithTaskWord.path = 'Work Novel/限时任务规则草稿.md';
		noteWithTaskWord.name = '限时任务规则草稿.md';

		const exactTimeline = new TFile();
		exactTimeline.path = 'Work Novel/时间线.md';
		exactTimeline.name = '时间线.md';

		const exactForeshadowing = new TFile();
		exactForeshadowing.path = 'Work Novel/伏笔.md';
		exactForeshadowing.name = '伏笔.md';

		const exactTask = new TFile();
		exactTask.path = 'Work Novel/限时任务.md';
		exactTask.name = '限时任务.md';

		// Notes whose titles merely contain keywords are not misclassified as functional files
		expect(manager.shouldApplyTypography(chapterWithTimelineWord)).toBe(true);
		expect(manager.shouldApplyTypography(noteWithForeshadowingWord)).toBe(true);
		expect(manager.shouldApplyTypography(noteWithTaskWord)).toBe(true);

		// Exact functional files still obey their dedicated switches
		expect(manager.shouldApplyTypography(exactTimeline)).toBe(false);
		expect(manager.shouldApplyTypography(exactForeshadowing)).toBe(false);
		expect(manager.shouldApplyTypography(exactTask)).toBe(false);
	});

	it('does not force preview rerender during routine lifecycle applyToLeaf unless forceRerender is true', () => {
		const rerenderMock = vi.fn();
		const setPropertyMock = vi.fn();
		const removePropertyMock = vi.fn();
		const addClassMock = vi.fn();
		const removeClassMock = vi.fn();

		const file = new TFile();
		file.path = 'Work Novel/第01章 测试.md';
		file.name = '第01章 测试.md';

		const mockView = Object.assign(Object.create(MarkdownView.prototype), {
			file,
			previewMode: {
				rerender: rerenderMock
			}
		});

		// Mock leaf
		const leaf = {
			view: mockView,
			containerEl: {
				addClass: addClassMock,
				removeClass: removeClassMock,
				style: {
					setProperty: setPropertyMock,
					removeProperty: removePropertyMock
				}
			}
		};

		// 1. Routine lifecycle applyToLeaf (forceRerender = false / default)
		manager.applyToLeaf(leaf as never, false);
		expect(addClassMock).toHaveBeenCalledWith('wn-typography-active');
		expect(rerenderMock).not.toHaveBeenCalled();

		// 2. Settings-driven call (forceRerender = true)
		manager.applyToLeaf(leaf as never, true);
		expect(rerenderMock).toHaveBeenCalledWith(true);
	});

	it('cleans up typography classes and inline variables on all open markdown leaves in destroy()', () => {
		const removeClass1 = vi.fn();
		const removeProperty1 = vi.fn();
		const leaf1 = {
			containerEl: {
				removeClass: removeClass1,
				style: { removeProperty: removeProperty1 }
			}
		};

		const removeClass2 = vi.fn();
		const removeProperty2 = vi.fn();
		const leaf2 = {
			containerEl: {
				removeClass: removeClass2,
				style: { removeProperty: removeProperty2 }
			}
		};

		const app = {
			workspace: {
				getLeavesOfType: vi.fn((type: string) => (type === 'markdown' ? [leaf1, leaf2] : [])),
				containerEl: null,
				iterateAllLeaves: vi.fn()
			}
		} as unknown as App;

		const leafManager = new TypographyManager(app, mockPlugin);
		leafManager.destroy();

		expect(removeClass1).toHaveBeenCalledWith('wn-typography-active');
		expect(removeProperty1).toHaveBeenCalledWith('--wn-type-font-size');
		expect(removeClass2).toHaveBeenCalledWith('wn-typography-active');
		expect(removeProperty2).toHaveBeenCalledWith('--wn-type-font-size');
	});
});
