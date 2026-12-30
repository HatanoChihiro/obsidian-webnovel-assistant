import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EditorTracker } from '../../src/services/EditorTracker';
import { TFile } from '../mocks/obsidian';
import { t } from '../../src/i18n';

describe('Status bar visibility toggle (showGoal)', () => {
	let mockApp: any;
	let mockPlugin: any;
	let mockView: any;
	let mockStatusBarEl: { setText: ReturnType<typeof vi.fn>; toggleClass: ReturnType<typeof vi.fn> };
	let testFile: any;

	beforeEach(() => {
		testFile = new TFile('Chapter01.md', 'Fiction/Chapter01.md');

		mockView = {
			file: testFile,
			getViewData: vi.fn().mockReturnValue('这是测试小说正文内容。'),
		};

		mockApp = {
			workspace: {
				getActiveViewOfType: vi.fn().mockReturnValue(mockView),
				trigger: vi.fn(),
			},
			vault: {
				cachedRead: vi.fn().mockResolvedValue('这是测试小说正文内容。'),
			},
			metadataCache: {
				getFileCache: vi.fn().mockReturnValue(null),
			},
		};

		mockStatusBarEl = {
			setText: vi.fn(),
			toggleClass: vi.fn(),
		};

		mockPlugin = {
			app: mockApp,
			lastEditTime: 0,
			lastFilePath: 'Fiction/Chapter01.md',
			lastFileWords: 10,
			sessionAddedWords: 5,
			isTracking: true,
			statusBarItemEl: mockStatusBarEl,
			settings: {
				showGoal: false,
				defaultGoal: 3000,
				showMobileFloatingStats: false,
				wordCountMethod: 'standard',
			},
			cacheManager: {
				isEligibleForWordCount: vi.fn().mockReturnValue(true),
				isEligibleForTotalWordCount: vi.fn().mockReturnValue(true),
				isFileInStrictChapterException: vi.fn().mockReturnValue(false),
				getFileCache: vi.fn().mockReturnValue(15),
				updateFileCache: vi.fn(),
			},
			calculateAccurateWords: vi.fn().mockReturnValue(15),
			refreshStatusViews: vi.fn(),
			mobileFloatingStats: {
				update: vi.fn(),
			},
		};
	});

	it('hides status bar and skips counting on updateWordCount when showGoal is false (tracking active)', () => {
		const tracker = new EditorTracker(mockApp, mockPlugin);
		mockPlugin.isTracking = true;

		tracker.updateWordCount();

		expect(mockStatusBarEl.setText).toHaveBeenCalledWith('');
		expect(mockStatusBarEl.toggleClass).toHaveBeenCalledWith('wn-hidden', true);
		expect(mockPlugin.calculateAccurateWords).not.toHaveBeenCalled();
	});

	it('hides status bar and skips counting on updateWordCount when showGoal is false (tracking paused)', () => {
		const tracker = new EditorTracker(mockApp, mockPlugin);
		mockPlugin.isTracking = false;

		tracker.updateWordCount();

		expect(mockStatusBarEl.setText).toHaveBeenCalledWith('');
		expect(mockStatusBarEl.toggleClass).toHaveBeenCalledWith('wn-hidden', true);
		expect(mockPlugin.calculateAccurateWords).not.toHaveBeenCalled();
	});

	it('keeps tracking stats but hides status bar on handleEditorChange for eligible file when showGoal is false', () => {
		const tracker = new EditorTracker(mockApp, mockPlugin);

		tracker.handleEditorChange();

		expect(mockApp.workspace.trigger).toHaveBeenCalledWith(
			'webnovel:editor-word-count-updated',
			testFile,
			5
		);
		expect(mockPlugin.cacheManager.updateFileCache).toHaveBeenCalledWith(testFile, 15, mockApp.vault);
		expect(mockPlugin.refreshStatusViews).toHaveBeenCalled();
		expect(mockStatusBarEl.setText).toHaveBeenCalledWith('');
		expect(mockStatusBarEl.toggleClass).toHaveBeenCalledWith('wn-hidden', true);
	});

	it('hides status bar on updateWordCount and handleEditorChange for ineligible file when showGoal is false', () => {
		mockPlugin.cacheManager.isEligibleForWordCount.mockReturnValue(false);
		mockPlugin.cacheManager.isEligibleForTotalWordCount.mockReturnValue(false);
		const tracker = new EditorTracker(mockApp, mockPlugin);

		tracker.updateWordCount();
		expect(mockStatusBarEl.setText).toHaveBeenCalledWith('');
		expect(mockStatusBarEl.toggleClass).toHaveBeenCalledWith('wn-hidden', true);
		expect(mockPlugin.calculateAccurateWords).not.toHaveBeenCalled();

		mockStatusBarEl.setText.mockClear();
		mockStatusBarEl.toggleClass.mockClear();

		tracker.handleEditorChange();
		expect(mockStatusBarEl.setText).toHaveBeenCalledWith('');
		expect(mockStatusBarEl.toggleClass).toHaveBeenCalledWith('wn-hidden', true);
		expect(mockPlugin.calculateAccurateWords).not.toHaveBeenCalled();
	});

	it('shows goal progress and tracking state on eligible file with defaultGoal when showGoal is true', () => {
		mockPlugin.settings.showGoal = true;
		mockPlugin.settings.defaultGoal = 3000;
		const tracker = new EditorTracker(mockApp, mockPlugin);

		tracker.updateWordCount();

		const expected = t('common.status-bar-format', {
			state: t('status.tracking-active'),
			status: ` ${t('common.word-count-progress', { current: '15', target: '3000', percent: '1' })} | ${t('common.net-increase', { count: '5' })}`,
		});
		expect(mockStatusBarEl.setText).toHaveBeenCalledWith(expected);
		expect(mockStatusBarEl.toggleClass).toHaveBeenCalledWith('wn-hidden', false);
	});

	it('shows word count and tracking state on eligible file without goal when showGoal is true', () => {
		mockPlugin.settings.showGoal = true;
		mockPlugin.settings.defaultGoal = 0;
		const tracker = new EditorTracker(mockApp, mockPlugin);

		tracker.updateWordCount();

		const expected = t('common.status-bar-format', {
			state: t('status.tracking-active'),
			status: `${t('common.word-count-status', { count: '15', cnCount: '10' })} | ${t('common.net-increase', { count: '5' })}`,
		});
		expect(mockStatusBarEl.setText).toHaveBeenCalledWith(expected);
		expect(mockStatusBarEl.toggleClass).toHaveBeenCalledWith('wn-hidden', false);
	});

	it('shows basic word count on ineligible file when showGoal is true', () => {
		mockPlugin.settings.showGoal = true;
		mockPlugin.cacheManager.isEligibleForWordCount.mockReturnValue(false);
		const tracker = new EditorTracker(mockApp, mockPlugin);

		tracker.updateWordCount();

		expect(mockStatusBarEl.setText).toHaveBeenCalledWith(
			t('common.word-count-status', { count: '15', cnCount: '10' })
		);
		expect(mockStatusBarEl.toggleClass).toHaveBeenCalledWith('wn-hidden', false);
	});

	it('immediately hides status bar when toggling showGoal from true to false', () => {
		mockPlugin.settings.showGoal = true;
		const tracker = new EditorTracker(mockApp, mockPlugin);

		tracker.updateWordCount();
		expect(mockStatusBarEl.toggleClass).toHaveBeenLastCalledWith('wn-hidden', false);

		mockPlugin.settings.showGoal = false;
		mockStatusBarEl.setText.mockClear();
		mockStatusBarEl.toggleClass.mockClear();

		tracker.updateWordCount();
		expect(mockStatusBarEl.setText).toHaveBeenCalledWith('');
		expect(mockStatusBarEl.toggleClass).toHaveBeenCalledWith('wn-hidden', true);
	});

	it('hides status bar when active view is null even when showGoal is true', () => {
		mockPlugin.settings.showGoal = true;
		mockApp.workspace.getActiveViewOfType.mockReturnValue(null);
		const tracker = new EditorTracker(mockApp, mockPlugin);

		tracker.updateWordCount();

		expect(mockStatusBarEl.setText).toHaveBeenCalledWith('');
		expect(mockStatusBarEl.toggleClass).toHaveBeenCalledWith('wn-hidden', true);
	});
});
