import { describe, expect, it, vi, beforeEach } from 'vitest';
import { WorkspaceLeaf, TFile, TFolder, MarkdownView, Menu, Platform } from './mocks/obsidian';
import { MockElement } from './mocks/MockElement';
import { WritingStatusView, type WritingStatusViewPlugin } from '../src/ui/StatusView';
import { ForeshadowingRecoveryModal } from '../src/ui/ForeshadowingModal';
import { ImmersiveChapterStatusView } from '../src/ui/ImmersiveChapterStatusView';
import { VIEW_TYPES } from '../src/constants';
import { t } from '../src/i18n';
import { ChapterCard, type ChapterCardPlugin } from '../src/ui/components/ChapterCard';
import type { TaskManager } from '../src/services/TaskManager';
import { ChapterSorter } from '../src/services/ChapterSorter';
import { ForeshadowingStatus, type ParsedForeshadowingEntry } from '../src/types/foreshadowing';
import { getTimelineTypeColor } from '../src/utils/timelineColors';
import moment from 'moment';
import { StatisticsManager } from '../src/services/StatisticsManager';
import { DailyStatsModal } from '../src/ui/DailyStatsModal';
import { HistoryStatsModal } from '../src/ui/HistoryModal';
import type { DailyStat } from '../src/types/settings';
import { getCurrentBookContext } from '../src/utils/path';
import type { TaskEntry } from '../src/types/task';
import { CacheManager } from '../src/services/CacheManager';
import * as LeafUtils from '../src/utils/leaf';

describe('WritingStatusView task lifecycle gating', () => {
	type TaskLifecycleGate = {
		reconcileTaskLifecycleForFolder(taskFolder: string, generation?: number, currentDate?: string): Promise<boolean>;
		updateGeneration: number;
	};
	type ChapterReferenceMatcherHarness = {
		createChapterReferenceMatcher(
			file: import('obsidian').TFile,
			folderPath: string,
			sourcePath: string
		): (target: string | undefined) => boolean;
	};

	let view: WritingStatusView;
	let taskLifecycleGate: TaskLifecycleGate;
	let mockTaskManager: {
		reconcileTasks: ReturnType<typeof vi.fn>;
		getTaskFile: ReturnType<typeof vi.fn>;
		loadEntries: ReturnType<typeof vi.fn>;
		parseEntries: ReturnType<typeof vi.fn>;
		getActiveTask: ReturnType<typeof vi.fn>;
		calcProgress: ReturnType<typeof vi.fn>;
		updateProgress: ReturnType<typeof vi.fn>;
		updateEntryStatus: ReturnType<typeof vi.fn>;
	};
	let mockPlugin: WritingStatusViewPlugin;
	let mockLeaf: WorkspaceLeaf;

	beforeEach(() => {
		ChapterSorter.setCustomRules([]);
		const taskFile = new TFile('限时任务.md', '作品A/限时任务.md');
		mockTaskManager = {
			reconcileTasks: vi.fn().mockResolvedValue(true),
			getTaskFile: vi.fn((_folder: string) => taskFile as unknown as import('obsidian').TFile),
			loadEntries: vi.fn().mockResolvedValue([]),
			parseEntries: vi.fn().mockReturnValue([]),
			getActiveTask: vi.fn().mockReturnValue(null),
			calcProgress: vi.fn().mockReturnValue(0),
			updateProgress: vi.fn().mockResolvedValue(undefined),
			updateEntryStatus: vi.fn().mockResolvedValue(undefined)
		};

		mockPlugin = {
			taskManager: mockTaskManager as unknown as TaskManager,
			settings: {},
			isTracking: false,
			focusMs: 0,
			slackMs: 0,
			startTracking: vi.fn(),
			stopTracking: vi.fn(),
			refreshStatusViews: vi.fn(),
			cacheManager: {
				getFolderWordCount: vi.fn(() => 0),
				isEligibleForWordCount: vi.fn(() => true)
			},
			characterManager: {
				getBookPathForFile: vi.fn(() => '作品A'),
				isLorePath: vi.fn(() => false)
			},
			getVaultMarkdownFiles: vi.fn(() => []),
			getTrackedMarkdownFiles: vi.fn(() => []),
			isFileInStrictChapterException: vi.fn(() => false),
			isPluginGeneratedFile: vi.fn(() => false),
			statisticsManager: {
				getCoreStats: vi.fn(() => ({
					dailyWords: 0,
					dailyGoal: 0,
					rawDailyWords: 0,
					dailyPercent: 0,
					todayWords: 0,
					goal: 0,
					percent: 0,
					sessionSpeed: 0
				})),
				getSessionSpeed: vi.fn(() => 0),
				calcStreak: vi.fn(() => 0),
				calcFocusRate: vi.fn(() => 0),
				calcActiveHours: vi.fn(() => 0),
				calcDailyAverage: vi.fn(() => 0),
				calcWritingSpeed: vi.fn(() => 0),
				calcTaskCompletion: vi.fn(() => 0),
				calcNovelCompletionRate: vi.fn(() => 0),
				aggregateHistoryData: vi.fn(() => ({}))
			},
			historyManager: {
				getHistory: vi.fn(() => ({})),
				getWordRevision: vi.fn(() => 0),
				wordRevision: 0
			}
		} as unknown as WritingStatusViewPlugin;

		mockLeaf = new WorkspaceLeaf();
		view = new WritingStatusView(mockLeaf as unknown as import('obsidian').WorkspaceLeaf, mockPlugin);
		taskLifecycleGate = view as unknown as TaskLifecycleGate;
	});

	it('isolates path-qualified duplicate chapter references and rejects ambiguous legacy basenames', () => {
		const book = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
		const volume1 = Object.assign(new TFolder(), { name: '第一卷', path: '作品A/第一卷', parent: book });
		const volume2 = Object.assign(new TFolder(), { name: '第二卷', path: '作品A/第二卷', parent: book });
		const createChapter = (parent: TFolder, basename: string): TFile => Object.assign(new TFile(), {
			name: `${basename}.md`,
			path: `${parent.path}/${basename}.md`,
			basename,
			extension: 'md',
			parent
		});
		const v1c1 = createChapter(volume1, '第一章');
		const v1c2 = createChapter(volume1, '第二章');
		const v2c1 = createChapter(volume2, '第一章');
		volume1.children = [v1c1, v1c2];
		volume2.children = [v2c1];
		book.children = [volume2, volume1];

		(view as unknown as { app: { vault: { getAbstractFileByPath(path: string): TFolder | null } } }).app = {
			vault: { getAbstractFileByPath: (path: string) => path === book.path ? book : null }
		};
		const harness = view as unknown as ChapterReferenceMatcherHarness;
		const matchesV1C1 = harness.createChapterReferenceMatcher(
			v1c1 as unknown as import('obsidian').TFile,
			book.path,
			'作品A/伏笔.md'
		);

		expect(matchesV1C1('第一卷/第一章|第一章')).toBe(true);
		expect(matchesV1C1('第二卷/第一章|第一章')).toBe(false);
		expect(matchesV1C1('第一章')).toBe(false);

		const matchesUniqueV1C2 = harness.createChapterReferenceMatcher(
			v1c2 as unknown as import('obsidian').TFile,
			book.path,
			'作品A/伏笔.md'
		);
		expect(matchesUniqueV1C2('第二章')).toBe(true);
	});

	it('reconciles on the first call for a folder and gates subsequent calls on the same date', async () => {
		// 第一次调用（同日）：应触发 reconcileTasks
		const result1 = await taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 0, '2026-09-03');
		expect(result1).toBe(true);
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(1);
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledWith('作品A', true);

		// 第二次调用（模拟连续打字/刷新）：同文件夹同日，不再调用底层写入/调和
		const result2 = await taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 0, '2026-09-03');
		expect(result2).toBe(false);
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(1);

		// 第三次调用（模拟更多按键）：依然被门禁拦截
		const result3 = await taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 0, '2026-09-03');
		expect(result3).toBe(false);
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(1);
	});

	it('reconciles on the first refresh after calendar day changes', async () => {
		// Day 1
		await taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 0, '2026-09-03');
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(1);

		// 跨日后第一次刷新 (Day 2)：应再次触发调和
		const resultDay2 = await taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 0, '2026-09-04');
		expect(resultDay2).toBe(true);
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(2);

		// Day 2 后续打字刷新：被门禁拦截
		const resultDay2Second = await taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 0, '2026-09-04');
		expect(resultDay2Second).toBe(false);
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(2);
	});

	it('maintains independent gating per folder context and normalizes root folder', async () => {
		// Folder A
		await taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 0, '2026-09-03');
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(1);

		// Folder B
		await taskLifecycleGate.reconcileTaskLifecycleForFolder('作品B', 0, '2026-09-03');
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(2);
		expect(mockTaskManager.reconcileTasks).toHaveBeenLastCalledWith('作品B', true);

		// Root folder with '/'
		await taskLifecycleGate.reconcileTaskLifecycleForFolder('/', 0, '2026-09-03');
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(3);

		// Root folder with '' on same day should be recognized as same root folder and gated
		await taskLifecycleGate.reconcileTaskLifecycleForFolder('', 0, '2026-09-03');
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(3);
	});

	it('deduplicates concurrent in-flight reconciliation calls', async () => {
		let resolveReconcile!: (val: boolean) => void;
		const delayedPromise = new Promise<boolean>((resolve) => {
			resolveReconcile = resolve;
		});
		mockTaskManager.reconcileTasks.mockReturnValue(delayedPromise);

		// 同时触发两次调和
		const call1 = taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 0, '2026-09-03');
		const call2 = taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 0, '2026-09-03');

		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(1);

		resolveReconcile(true);
		const [res1, res2] = await Promise.all([call1, call2]);

		expect(res1).toBe(true);
		expect(res2).toBe(false);
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(1);
	});

	it('handles generation mismatch safely when update generation changes during in-flight reconciliation', async () => {
		let resolveReconcile!: (val: boolean) => void;
		const delayedPromise = new Promise<boolean>((resolve) => {
			resolveReconcile = resolve;
		});
		mockTaskManager.reconcileTasks.mockReturnValue(delayedPromise);

		// generation 1 开始
		const call = taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 1, '2026-09-03');

		// 模拟外部触发了新的更新，generation 变更为 2
		taskLifecycleGate.updateGeneration = 2;

		resolveReconcile(true);
		const result = await call;

		// 旧 generation 检测到世代不一致，安全返回 false
		expect(result).toBe(false);
	});

	it('recovers safely if reconciliation throws an error, allowing subsequent retry', async () => {
		const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		mockTaskManager.reconcileTasks.mockRejectedValueOnce(new Error('Disk read error'));

		const failResult = await taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 0, '2026-09-03');
		expect(failResult).toBe(false);
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(1);

		// 失败后不应永久锁死门禁，重试应再次尝试
		mockTaskManager.reconcileTasks.mockResolvedValueOnce(true);
		const retryResult = await taskLifecycleGate.reconcileTaskLifecycleForFolder('作品A', 0, '2026-09-03');
		expect(retryResult).toBe(true);
		expect(mockTaskManager.reconcileTasks).toHaveBeenCalledTimes(2);

		consoleSpy.mockRestore();
	});
});

describe('WritingStatusView work retention and context isolation', () => {
	let view: WritingStatusView;
	let mockPlugin: WritingStatusViewPlugin;
	let mockLeaf: WorkspaceLeaf;
	let mockTaskManager: {
		reconcileTasks: ReturnType<typeof vi.fn>;
		getTaskFile: ReturnType<typeof vi.fn>;
		loadEntries: ReturnType<typeof vi.fn>;
		parseEntries: ReturnType<typeof vi.fn>;
		getActiveTask: ReturnType<typeof vi.fn>;
		calcProgress: ReturnType<typeof vi.fn>;
		updateProgress: ReturnType<typeof vi.fn>;
		updateEntryStatus: ReturnType<typeof vi.fn>;
	};

	function createTestEl(): HTMLElement {
		const children: HTMLElement[] = [];
		const el = {
			innerText: '',
			textContent: '',
			hidden: false,
			className: '',
			title: '',
			style: { display: '' },
			setText(t: string) { el.innerText = t; el.textContent = t; return el; },
			empty() { el.innerText = ''; el.textContent = ''; children.length = 0; },
			addClass(...cls: string[]) {
				const set = new Set((el.className || '').split(' ').filter(Boolean));
				cls.forEach(c => set.add(c));
				el.className = Array.from(set).join(' ');
				return el;
			},
			removeClass(...cls: string[]) {
				el.className = (el.className || '').split(' ').filter((c: string) => !cls.includes(c)).join(' ');
				return el;
			},
			toggleClass(c: string, force?: boolean) {
				const has = force !== undefined ? force : !(el.className || '').includes(c);
				if (has) el.addClass(c); else el.removeClass(c);
				return has;
			},
			show() { el.hidden = false; el.style.display = ''; },
			hide() { el.hidden = true; el.style.display = 'none'; },
			createDiv: vi.fn((options?: string | { cls?: string; text?: string }) => {
				const child = createTestEl();
				if (typeof options === 'string') child.className = options;
				else if (options) {
					child.className = options.cls ?? '';
					if (options.text !== undefined) child.setText(options.text);
				}
				children.push(child);
				return child;
			}),
			createSpan: vi.fn(() => { const child = createTestEl(); children.push(child); return child; }),
			createEl: vi.fn(() => { const child = createTestEl(); children.push(child); return child; }),
			setCssProps: vi.fn(),
			setAttribute: vi.fn(),
			getAttribute: vi.fn(),
			removeAttribute: vi.fn(),
			addEventListener: vi.fn(),
			children
		};
		return el as unknown as HTMLElement;
	}

	function attachMockElements(v: WritingStatusView) {
		v.workNameEl = createTestEl();
		v.workWordCountEl = createTestEl();
		v.workGoalEl = createTestEl();
		v.dailyWordEl = createTestEl();
		v.dailyGoalEl = createTestEl();
		v.dailyPercentEl = createTestEl();
		v.dailyProgressFillEl = createTestEl();
		v.todayWordEl = createTestEl();
		v.goalWordEl = createTestEl();
		v.percentEl = createTestEl();
		v.progressFillEl = createTestEl();
		v.chapterSectionEls = [createTestEl(), createTestEl(), createTestEl()];
		v.chapterStatusCardEl = createTestEl();
		v.chapterTitleEl = createTestEl();
		v.chapterStatusBadgeEl = createTestEl();
		v.chapterBadgesContainer = createTestEl();
		v.chapterSubInfoEl = createTestEl();
		v.taskRowEl = createTestEl();
		v.taskWordEl = createTestEl();
		v.taskSeparatorEl = createTestEl();
		v.taskTargetEl = createTestEl();
		v.taskPercentEl = createTestEl();
		v.taskProgressFillEl = createTestEl();
		v.taskEventCompleteBtn = createTestEl();
		v.taskSectionEls = [createTestEl()];
		v.taskTimeDescEl = createTestEl();
		v.focusTimeEl = createTestEl();
		v.slackTimeEl = createTestEl();
		v.totalTimeEl = createTestEl();
		v.sessionSpeedEl = createTestEl();
		v.weekWordEl = createTestEl();
		v.monthWordEl = createTestEl();
		v.yearWordEl = createTestEl();
		v.historyTotalWordEl = createTestEl();
		v.miniChartEl = createTestEl();
		v.efficiencySummaryEl = createTestEl();
	}

	beforeEach(() => {
		ChapterSorter.setCustomRules([]);
		interface TestMoment {
			format(fmt?: string): string;
			diff(): number;
			startOf(): TestMoment;
			isSame(): boolean;
			isAfter(): boolean;
			isBefore(): boolean;
			subtract(): TestMoment;
			add(): TestMoment;
			clone(): TestMoment;
		}
		const mockMoment = (): TestMoment => {
			return {
				format: (fmt?: string) => '2026-10-17',
				diff: () => 1,
				startOf: () => mockMoment(),
				isSame: () => false,
				isAfter: () => false,
				isBefore: () => false,
				subtract: () => mockMoment(),
				add: () => mockMoment(),
				clone: () => mockMoment()
			};
		};
		Object.assign(window, { moment: mockMoment });
		mockTaskManager = {
			reconcileTasks: vi.fn().mockResolvedValue(true),
			getTaskFile: vi.fn(),
			loadEntries: vi.fn().mockResolvedValue([]),
			parseEntries: vi.fn().mockReturnValue([]),
			getActiveTask: vi.fn().mockReturnValue(null),
			calcProgress: vi.fn().mockReturnValue(0),
			updateProgress: vi.fn().mockResolvedValue(undefined),
			updateEntryStatus: vi.fn().mockResolvedValue(undefined)
		};

		mockPlugin = {
			taskManager: mockTaskManager as unknown as TaskManager,
			settings: {
				workspaceFolders: ['作品A', '作品B', '作品C'],
				loreFolderName: '设定',
				timeline: { fileName: '时间线' },
				foreshadowing: { fileName: '伏笔' },
				novelInfo: { fileName: '作品信息' }
			},
			isTracking: false,
			focusMs: 0,
			slackMs: 0,
			startTracking: vi.fn(),
			stopTracking: vi.fn(),
			refreshStatusViews: vi.fn(),
			cacheManager: {
				getFolderWordCount: vi.fn((folder: string) => folder === '作品B' ? 50000 : 10000),
				isEligibleForWordCount: vi.fn((file: import('obsidian').TFile) => {
					return file.path.endsWith('第1章.md') || file.path.endsWith('第2章.md');
				})
			},
			characterManager: {
				getBookPathForFile: vi.fn((file: import('obsidian').TFile | null) => {
					if (!file) return null;
					if (file.path.startsWith('作品B/')) return '作品B';
					if (file.path.startsWith('作品A/')) return '作品A';
					if (file.path.startsWith('作品C/')) return '作品C';
					return null;
				}),
				isLorePath: vi.fn(() => false)
			},
			getVaultMarkdownFiles: vi.fn(() => []),
			getTrackedMarkdownFiles: vi.fn(() => []),
			isFileInStrictChapterException: vi.fn(() => false),
			isPluginGeneratedFile: vi.fn(() => false),
			statisticsManager: {
				getCoreStats: vi.fn(() => ({
					dailyWords: 1500,
					dailyGoal: 2000,
					rawDailyWords: 1500,
					dailyPercent: 75,
					todayWords: 2000,
					goal: 2000,
					percent: 100,
					sessionSpeed: 0
				})),
				getSessionSpeed: vi.fn(() => 0),
				calcStreak: vi.fn(() => 0),
				calcFocusRate: vi.fn(() => 0),
				calcActiveHours: vi.fn(() => 0),
				calcDailyAverage: vi.fn(() => 0),
				calcWritingSpeed: vi.fn(() => 0),
				calcTaskCompletion: vi.fn(() => 0),
				calcNovelCompletionRate: vi.fn(() => 0),
				aggregateHistoryData: vi.fn(() => ({}))
			},
			historyManager: {
				getHistory: vi.fn(() => ({})),
				getWordRevision: vi.fn(() => 0),
				wordRevision: 0
			},
			homepageManager: {
				findNovelInfoFile: vi.fn(),
				getHomepageFilePath: vi.fn(() => '创作主页.md'),
				getNovelFolders: vi.fn(() => [
					{ folderPath: '作品A', folderName: '作品A' },
					{ folderPath: '作品B', folderName: '作品B' },
					{ folderPath: '作品C', folderName: '作品C' }
				]),
				getNovelMetadata: vi.fn(),
				refreshHomepageViews: vi.fn()
			}
		} as unknown as WritingStatusViewPlugin;

		mockLeaf = new WorkspaceLeaf();
		view = new WritingStatusView(mockLeaf as unknown as import('obsidian').WorkspaceLeaf, mockPlugin);
		attachMockElements(view);
	});

	type VaultListener = (file: import('obsidian').TAbstractFile, oldPath?: string) => void;
	type MetadataListener = (file: import('obsidian').TFile) => void;

	type TestAppEnvironment = {
		app: import('obsidian').App;
		vaultFiles: Map<string, TFile | TFolder>;
		setActiveMarkdown(file: TFile | null): void;
		setActiveWorkbench(bookPath: string): void;
		setActiveSidebar(viewType?: string): void;
		setMostRecentRoot(viewType: string | null, currentBookPath?: string, file?: TFile | null): void;
		closeAllDocuments(): void;
		setDelayedCachedRead(predicate: (file: TFile) => boolean): {
			promise: Promise<string>;
			resolve: (content: string) => void;
		};
		triggerVaultEvent?(event: string, file: import('obsidian').TAbstractFile, oldPath?: string): void;
		triggerMetadataEvent?(event: string, file: import('obsidian').TFile): void;
	};

	function createTestEnvironment(
		initialFiles: Array<TFile | TFolder> = [],
		options?: { disableSynthesizedNovelInfo?: boolean }
	): TestAppEnvironment {
		const vaultFiles = new Map<string, TFile | TFolder>();
		for (const f of initialFiles) {
			vaultFiles.set(f.path, f);
			if (f.parent instanceof TFolder && !f.parent.children.includes(f)) {
				f.parent.children.push(f);
			}
		}

		const vaultListeners = new Map<string, Set<VaultListener>>();
		const metadataListeners = new Map<string, Set<MetadataListener>>();

		let activeFile: TFile | null = null;
		let activeItemView: { getViewType(): string; file?: TFile | null; currentBookPath?: string } | null = null;
		let mostRecentRootLeaf: { view: { getViewType(): string; file?: TFile | null; currentBookPath?: string } } | null = null;
		let delayedReadPredicate: ((file: TFile) => boolean) | null = null;
		let delayedReadResolve: ((content: string) => void) | null = null;
		let delayedReadPromise: Promise<string> | null = null;

		const app = {
			vault: {
				getAbstractFileByPath: vi.fn((path: string) => {
					const f = vaultFiles.get(path);
					if (f) return f;
					if (!options?.disableSynthesizedNovelInfo && path.endsWith('/作品信息.md')) {
						const parent = path.slice(0, path.lastIndexOf('/'));
						const parentFile = vaultFiles.get(parent);
						if (!parent.includes('/') && parentFile instanceof TFolder) {
							return Object.assign(new TFile(), { name: '作品信息.md', path });
						}
					}
					return null;
				}),
				read: vi.fn().mockResolvedValue(''),
				cachedRead: vi.fn((file: TFile) => {
					if (delayedReadPredicate && delayedReadPredicate(file) && delayedReadPromise) {
						return delayedReadPromise;
					}
					return Promise.resolve('');
				}),
				on: vi.fn((event: string, fn: VaultListener) => {
					if (!vaultListeners.has(event)) vaultListeners.set(event, new Set());
					vaultListeners.get(event)!.add(fn);
					return { fn };
				})
			},
			metadataCache: {
				getFileCache: vi.fn((file: TFile) => ({
					frontmatter: (file as unknown as { frontmatter?: Record<string, unknown> }).frontmatter ?? { status: 'writing' }
				})),
				on: vi.fn((event: string, fn: MetadataListener) => {
					if (!metadataListeners.has(event)) metadataListeners.set(event, new Set());
					metadataListeners.get(event)!.add(fn);
					return { fn };
				})
			},
			workspace: {
				requestSaveLayout: Object.assign(vi.fn(), { run: vi.fn().mockResolvedValue(undefined) }),
				getActiveViewOfType: vi.fn((type: unknown) => {
					if (!activeItemView) return null;
					if (type === MarkdownView) {
						return activeItemView.getViewType() === 'markdown' ? activeItemView : null;
					}
					return activeItemView;
				}),
				getActiveFile: vi.fn(() => activeFile),
				getMostRecentLeaf: vi.fn(() => mostRecentRootLeaf),
				getLeavesOfType: vi.fn((type: string) => {
					if (type === 'webnovel-workbench' && mostRecentRootLeaf?.view.getViewType() === 'webnovel-workbench') {
						return [mostRecentRootLeaf];
					}
					return [];
				})
			}
		} as unknown as import('obsidian').App;

		(mockPlugin as unknown as { app: unknown }).app = app;

		return {
			app,
			vaultFiles,
			setActiveMarkdown(file: TFile | null) {
				activeFile = file;
				activeItemView = file ? { getViewType: () => 'markdown', file } : null;
				if (file) {
					mostRecentRootLeaf = { view: { getViewType: () => 'markdown', file } };
				}
			},
			setActiveWorkbench(bookPath: string) {
				activeFile = null;
				activeItemView = { getViewType: () => 'webnovel-workbench', currentBookPath: bookPath };
				mostRecentRootLeaf = { view: { getViewType: () => 'webnovel-workbench', currentBookPath: bookPath } };
			},
			setActiveSidebar(viewType = 'writing-status-view') {
				activeFile = null;
				activeItemView = { getViewType: () => viewType };
			},
			setMostRecentRoot(viewType: string | null, currentBookPath = '', file: TFile | null = null) {
				if (viewType === null) {
					mostRecentRootLeaf = null;
				} else {
					mostRecentRootLeaf = { view: { getViewType: () => viewType, currentBookPath, file } };
				}
			},
			closeAllDocuments() {
				activeFile = null;
				activeItemView = null;
				mostRecentRootLeaf = null;
			},
			setDelayedCachedRead(predicate: (file: TFile) => boolean) {
				delayedReadPredicate = predicate;
				delayedReadPromise = new Promise<string>((res) => {
					delayedReadResolve = res;
				});
				return {
					promise: delayedReadPromise,
					resolve: (content: string) => {
						if (delayedReadResolve) delayedReadResolve(content);
					}
				};
			},
			triggerVaultEvent(event: string, file: import('obsidian').TAbstractFile, oldPath?: string) {
				vaultListeners.get(event)?.forEach(fn => fn(file, oldPath));
			},
			triggerMetadataEvent(event: string, file: import('obsidian').TFile) {
				metadataListeners.get(event)?.forEach(fn => fn(file));
			}
		};
	}

	it('当关闭全部文档且侧边栏聚焦时，即使后台有最近工作台 A，依然保留作品 B 但隐藏章节卡片与目标', async () => {
		const getTaskFile = vi.fn(() => null);
		mockPlugin.taskManager = { getTaskFile } as unknown as TaskManager;
		const novelFolderA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});

		const env = createTestEnvironment([novelFolderA, novelFolderB, chapterB1]);
		Object.assign(view, { app: env.app });

		// 1. 激活作品 B Markdown
		env.setActiveMarkdown(chapterB1);
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(false);

		// 2. 关闭全部文档：侧边栏聚焦，但主工作区存在最近工作台 A
		env.setActiveSidebar('writing-status-view');
		env.setMostRecentRoot('webnovel-workbench', '作品A');
		await view.updateData(true);

		// 核心断言：关闭后依然保留作品 B，没有被后台工作台 A 覆盖；但章节卡片与章节目标必须隐藏
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
		expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);
		expect(getTaskFile).toHaveBeenLastCalledWith('作品B');
	});

	it('点击侧边栏保留主区当前章节，打开主页或无关独立笔记时保留作品但隐藏章节卡片与目标', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});
		const homepageFile = Object.assign(new TFile(), {
			name: '创作主页.md',
			basename: '创作主页',
			path: '创作主页.md',
			extension: 'md',
			stat: { mtime: 2000 }
		});
		const nonworkNote = Object.assign(new TFile(), {
			name: 'todo.md',
			basename: 'todo',
			path: 'Notes/todo.md',
			extension: 'md',
			stat: { mtime: 3000 }
		});

		const env = createTestEnvironment([novelFolderB, chapterB1, homepageFile, nonworkNote]);
		Object.assign(view, { app: env.app });

		// 初始选择作品 B
		env.setActiveMarkdown(chapterB1);
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(false);

		// 1. 焦点移动到侧边栏（主工作区仍显示有效章节，应保持章节可见）
		env.setActiveSidebar('writing-status-view');
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(false);
		expect(view.chapterSectionEls.every((el: HTMLElement) => !el.hidden)).toBe(true);
		expect((view as unknown as { currentChapterFile: TFile | null }).currentChapterFile).toBe(chapterB1);
		expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(chapterB1);

		// 2. 打开主页：保留作品 B 上下文，但隐藏章节卡片与目标
		env.setActiveMarkdown(homepageFile);
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
		expect((view as unknown as { currentChapterFile: TFile | null }).currentChapterFile).toBeNull();
		expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);

		// 3. 打开独立非作品笔记：保留作品 B 上下文，但隐藏章节卡片与目标
		env.setActiveMarkdown(nonworkNote);
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
		expect((view as unknown as { currentChapterFile: TFile | null }).currentChapterFile).toBeNull();
		expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);
	});

	it('在 100ms 防抖窗口内快速激活文档后关闭，能同步捕获选中作品并隐藏章节', async () => {
		vi.useFakeTimers();
		try {
			const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
			const chapterB1 = Object.assign(new TFile(), {
				name: '第1章.md',
				basename: '第1章',
				path: '作品B/第1章.md',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelFolderB
			});

			const env = createTestEnvironment([novelFolderB, chapterB1]);
			Object.assign(view, { app: env.app });
			env.setActiveMarkdown(chapterB1);

			// 触发防抖更新 (immediate = false)
			void view.updateData(false);

			// 模拟在 100ms 计时器到达前迅速关闭文档并聚焦侧边栏
			env.closeAllDocuments();
			env.setActiveSidebar('writing-status-view');

			// 前进 100ms 执行防抖回调
			await vi.advanceTimersByTimeAsync(110);

			// 同步捕获应当确保即使关掉了文档，作品 B 依然被捕获并保留，但章节卡片与目标隐藏
			expect(view.workNameEl.innerText).toBe('作品B');
			expect(view.chapterStatusCardEl.hidden).toBe(true);
			expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
			expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);
		} finally {
			vi.useRealTimers();
		}
	});

	it('同一作品下切换到功能笔记、设定笔记或非作品笔记，即使后台有旧章节依然隐藏章节', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});
		const foreshadowingB = Object.assign(new TFile(), {
			name: '伏笔.md',
			basename: '伏笔',
			path: '作品B/伏笔.md',
			extension: 'md',
			stat: { mtime: 1500 },
			parent: novelFolderB
		});
		const loreFolder = Object.assign(new TFolder(), { name: '设定', path: '作品B/设定', parent: novelFolderB });
		const loreFile = Object.assign(new TFile(), {
			name: '角色.md',
			basename: '角色',
			path: '作品B/设定/角色.md',
			extension: 'md',
			stat: { mtime: 1200 },
			parent: loreFolder
		});
		novelFolderB.children = [chapterB1, foreshadowingB, loreFolder];
		loreFolder.children = [loreFile];

		const env = createTestEnvironment([novelFolderB, chapterB1, foreshadowingB, loreFolder, loreFile]);
		Object.assign(view, { app: env.app });

		// 1. 初始打开第1章
		env.setActiveMarkdown(chapterB1);
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(false);

		// 2. 切换到同作品的伏笔功能文件（即使第1章仍在后台 tab）
		env.setActiveMarkdown(foreshadowingB);
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
		expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);

		// 3. 切换到同作品的设定笔记
		env.setActiveMarkdown(loreFile);
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
		expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);
	});

	it('切换到同作品工作台或其它非 Markdown 根视图时隐藏章节卡片与目标', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});

		const env = createTestEnvironment([novelFolderB, chapterB1]);
		Object.assign(view, { app: env.app });

		// 1. 打开第1章
		env.setActiveMarkdown(chapterB1);
		await view.updateData(true);
		expect(view.chapterStatusCardEl.hidden).toBe(false);

		// 2. 切换到同作品的工作台视图
		env.setActiveWorkbench('作品B');
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
		expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);

		// 3. 切换到其它非 Markdown 根视图（如 canvas）
		env.setMostRecentRoot('canvas');
		env.setActiveSidebar('canvas');
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
		expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);
	});

	it('在作品信息或伏笔异步读取挂起期间离开章节，能同步隐藏章节区域', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});
		const nonworkNote = Object.assign(new TFile(), {
			name: 'todo.md',
			basename: 'todo',
			path: 'Notes/todo.md',
			extension: 'md',
			stat: { mtime: 3000 }
		});
		const infoFileB = Object.assign(new TFile(), {
			name: '作品信息.md',
			basename: '作品信息',
			path: '作品B/作品信息.md',
			extension: 'md',
			stat: { mtime: 1000 }
		});

		mockPlugin.homepageManager = {
			...mockPlugin.homepageManager,
			findNovelInfoFile: vi.fn((folder: string) => folder === '作品B' ? infoFileB : null)
		} as unknown as typeof mockPlugin.homepageManager;

		const env = createTestEnvironment([novelFolderB, chapterB1, nonworkNote, infoFileB]);
		Object.assign(view, { app: env.app });

		// 1. 先激活第1章并正常渲染
		env.setActiveMarkdown(chapterB1);
		await view.updateData(true);
		expect(view.chapterStatusCardEl.hidden).toBe(false);

		// 2. 挂起作品信息文件的异步读取
		const delayed = env.setDelayedCachedRead((file) => file.path === '作品B/作品信息.md');

		// 3. 切换到非作品笔记，触发更新
		env.setActiveMarkdown(nonworkNote);
		const updatePromise = view.updateData(true);

		// 核心断言：在异步读取尚未完成前，captureActiveContext 已同步将章节区域隐藏！
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);

		// 4. 异步读取完成
		delayed.resolve('Word Goal: 50000');
		await updatePromise;

		// 依然保持隐藏，作品总字数与目标正常显示
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
		expect(view.workNameEl.innerText).toBe('作品B');
	});

	it.each(['作品B', '作品C'])('切换到 %s 的新章节且作品信息读取挂起时，不残留上一章节区域', async (nextWork) => {
		const bookB = new TFolder('作品B', '作品B');
		const bookC = new TFolder('作品C', '作品C');
		const firstChapter = Object.assign(new TFile('第1章.md', '作品B/第1章.md'), { parent: bookB });
		const nextChapter = Object.assign(new TFile('第2章.md', `${nextWork}/第2章.md`), { parent: nextWork === '作品B' ? bookB : bookC });
		const infoFile = new TFile('作品信息.md', `${nextWork}/作品信息.md`);
		mockPlugin.homepageManager = {
			...mockPlugin.homepageManager,
			findNovelInfoFile: vi.fn(folder => folder === nextWork ? infoFile : null)
		} as typeof mockPlugin.homepageManager;
		const env = createTestEnvironment([bookB, bookC, firstChapter, nextChapter, infoFile]);
		Object.assign(view, { app: env.app });
		env.setActiveMarkdown(firstChapter);
		await view.updateData(true);
		expect(view.chapterStatusCardEl.hidden).toBe(false);
		expect(view.chapterSectionEls.every(el => !el.hidden)).toBe(true);

		const delayed = env.setDelayedCachedRead(file => file.path === infoFile.path);
		env.setActiveMarkdown(nextChapter);
		const pending = view.updateData(true);
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every(el => el.hidden)).toBe(true);
		delayed.resolve('Word Goal: 50000');
		await pending;
		expect(view.workNameEl.innerText).toBe(nextWork);
		expect(view.chapterTitleEl.innerText).toBe('第2章');
		expect(view.chapterStatusCardEl.hidden).toBe(false);
	});

	it('离开章节后再重新进入相同章节，能够正常重新渲染而非被旧缓存阻挡', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});
		const nonworkNote = Object.assign(new TFile(), {
			name: 'todo.md',
			basename: 'todo',
			path: 'Notes/todo.md',
			extension: 'md',
			stat: { mtime: 3000 }
		});

		const env = createTestEnvironment([novelFolderB, chapterB1, nonworkNote]);
		Object.assign(view, { app: env.app });

		// 1. 首次进入第1章
		env.setActiveMarkdown(chapterB1);
		await view.updateData(true);
		expect(view.chapterTitleEl.innerText).toBe('第1章');
		expect(view.chapterStatusCardEl.hidden).toBe(false);

		// 2. 离开第1章到非作品笔记（章节卡片隐藏，清理陈旧渲染身份）
		env.setActiveMarkdown(nonworkNote);
		await view.updateData(true);
		expect(view.chapterStatusCardEl.hidden).toBe(true);

		// 3. 重新切回第1章（具有完全相同的 mtime 与元数据）
		env.setActiveMarkdown(chapterB1);
		await view.updateData(true);

		// 核心断言：必须重新正常渲染，章节卡片重新可见且标题正确
		expect(view.chapterStatusCardEl.hidden).toBe(false);
		expect(view.chapterTitleEl.innerText).toBe('第1章');
		expect(view.chapterSectionEls.every((el: HTMLElement) => !el.hidden)).toBe(true);
		expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(chapterB1);
	});

	it('同一作品内离开章节后，挂起的旧章节异步伏笔读取完成时不复活章节卡片与徽章', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});
		const nonworkNote = Object.assign(new TFile(), {
			name: 'todo.md',
			basename: 'todo',
			path: 'Notes/todo.md',
			extension: 'md',
			stat: { mtime: 3000 }
		});
		const foreshadowingB = Object.assign(new TFile(), {
			name: '伏笔.md',
			basename: '伏笔',
			path: '作品B/伏笔.md',
			extension: 'md',
			stat: { mtime: 1500 }
		});

		mockPlugin.foreshadowingManager = {
			findForeshadowingFile: vi.fn((folder: string) => folder === '作品B' ? foreshadowingB : null),
			parseEntries: vi.fn((): ParsedForeshadowingEntry[] => [
				{ description: '伏笔条目1', status: ForeshadowingStatus.Pending, sourceFile: '第1章', contents: [], createdAt: '', tags: [] }
			])
		};

		const env = createTestEnvironment([novelFolderB, chapterB1, nonworkNote, foreshadowingB]);
		Object.assign(view, { app: env.app });

		env.setActiveMarkdown(chapterB1);
		const delayed = env.setDelayedCachedRead((file) => file.path === '作品B/伏笔.md');

		// 1. 启动第1章更新（伏笔读取挂起）
		const p1 = view.updateData(true);

		// 2. 挂起期间用户切换到非作品笔记
		env.setActiveMarkdown(nonworkNote);
		await view.updateData(true);
		expect(view.chapterStatusCardEl.hidden).toBe(true);

		// 3. 旧章节的异步伏笔读取完成
		delayed.resolve('伏笔内容');
		await p1;

		// 核心断言：旧异步读取不得复活章节卡片或残留徽章
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
		expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);
	});

	it('明确激活作品 C 工作台时切换到作品 C，并隐藏章节卡片与章节目标（无章节历史）', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const novelFolderC = Object.assign(new TFolder(), { name: '作品C', path: '作品C' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});

		const env = createTestEnvironment([novelFolderB, novelFolderC, chapterB1]);
		Object.assign(view, { app: env.app });

		// 1. 初始选择作品 B
		env.setActiveMarkdown(chapterB1);
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(false);

		// 2. 明确激活作品 C 工作台（关闭当前 markdown，激活工作台 leaf）
		env.setActiveWorkbench('作品C');
		await view.updateData(true);

		// 应该切换到作品 C
		expect(view.workNameEl.innerText).toBe('作品C');
		// 跨作品隔离：作品 C 尚无打开的章节，严禁混入作品 B 的章节卡片和章节目标！
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
	});

	it('切到不同作品再切回无选中章节的工作台时，隐藏章节卡片和目标（不保留跨作品章节历史）', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const novelFolderC = Object.assign(new TFolder(), { name: '作品C', path: '作品C' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});
		const chapterC1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品C/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderC
		});

		const env = createTestEnvironment([novelFolderB, novelFolderC, chapterB1, chapterC1]);
		Object.assign(view, { app: env.app });

		// 1. 在作品 B 打开章节 B1
		env.setActiveMarkdown(chapterB1);
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(false);

		// 2. 切换到作品 C 打开章节 C1
		env.setActiveMarkdown(chapterC1);
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品C');
		expect(view.chapterStatusCardEl.hidden).toBe(false);

		// 3. 通过工作台切回作品 B（无任何章节被激活）
		env.setActiveWorkbench('作品B');
		await view.updateData(true);

		// 核心断言：切回作品 B 时由于没有打开章节，严禁依赖跨作品章节记忆恢复 B1，必须隐藏卡片与章节目标！
		expect(view.workNameEl.innerText).toBe('作品B');
		expect(view.chapterStatusCardEl.hidden).toBe(true);
		expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
	});

	it('保留的章节文件若在 Vault 中已被删除，应清空保留并隐藏章节卡片', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});

		const env = createTestEnvironment([novelFolderB, chapterB1]);
		Object.assign(view, { app: env.app });

		// 1. 初始选择章节 B1
		env.setActiveMarkdown(chapterB1);
		await view.updateData(true);
		expect(view.chapterStatusCardEl.hidden).toBe(false);

		// 2. 文档关闭，侧边栏获得焦点
		env.setActiveSidebar();

		// 3. 此时 Vault 中该章节文件被外部删除
		env.vaultFiles.delete('作品B/第1章.md');

		await view.updateData(true);
		// 章节已被删除，不应继续显示过期的章节卡片
		expect(view.chapterStatusCardEl.hidden).toBe(true);
	});

	it('两个元数据完全相同的不同章节切换时，正确更新章节标题而非命中缓存早退', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});
		const chapterB2 = Object.assign(new TFile(), {
			name: '第2章.md',
			basename: '第2章',
			path: '作品B/第2章.md',
			extension: 'md',
			stat: { mtime: 1000 }, // 相同 mtime
			parent: novelFolderB
		});

		const env = createTestEnvironment([novelFolderB, chapterB1, chapterB2]);
		Object.assign(view, { app: env.app });

		// 1. 打开第1章
		env.setActiveMarkdown(chapterB1);
		await view.updateData(true);
		expect(view.chapterTitleEl.innerText).toBe('第1章');

		// 2. 打开第2章（具有完全相同的 mtime、status 和 synopsis）
		env.setActiveMarkdown(chapterB2);
		await view.updateData(true);

		// 核心断言：由于文件身份发生变化，必须渲染第2章，不可被旧缓存阻挡
		expect(view.chapterTitleEl.innerText).toBe('第2章');
	});

	it('同一章节异步读取伏笔挂起期间重复触发刷新，不因缓存早退而永久丢失伏笔徽章', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});
		const foreshadowingB = Object.assign(new TFile(), {
			name: '伏笔.md',
			basename: '伏笔',
			path: '作品B/伏笔.md',
			extension: 'md',
			stat: { mtime: 1500 }
		});

		mockPlugin.foreshadowingManager = {
			findForeshadowingFile: vi.fn((folder: string) => folder === '作品B' ? foreshadowingB : null),
			parseEntries: vi.fn((): ParsedForeshadowingEntry[] => [
				{ description: '伏笔条目1', status: ForeshadowingStatus.Pending, sourceFile: '第1章', contents: [], createdAt: '', tags: [] }
			])
		};

		const env = createTestEnvironment([novelFolderB, chapterB1, foreshadowingB]);
		Object.assign(view, { app: env.app });
		env.setActiveMarkdown(chapterB1);

		const delayed = env.setDelayedCachedRead((file) => file.path === '作品B/伏笔.md');

		// 1. 启动第一次更新（伏笔读取挂起）
		const p1 = view.updateData(true);

		// 2. 挂起期间高频按键触发了第二次刷新
		const p2 = view.updateData(true);

		// 3. 此时异步伏笔读取完成
		delayed.resolve('伏笔内容');
		await Promise.all([p1, p2]);

		// 核心断言：不能因为 p1 提前写入缓存导致 p2 早退而丢弃伏笔徽章！
		expect(view.chapterBadgesContainer.children.length).toBeGreaterThan(0);
	});

	it('切换作品时丢弃上一代（旧作品）的异步伏笔与文件读取，防止脏覆盖', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const novelFolderC = Object.assign(new TFolder(), { name: '作品C', path: '作品C' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});
		const foreshadowingB = Object.assign(new TFile(), {
			name: '伏笔.md',
			basename: '伏笔',
			path: '作品B/伏笔.md',
			extension: 'md',
			stat: { mtime: 1500 }
		});

		mockPlugin.foreshadowingManager = {
			findForeshadowingFile: vi.fn((folder: string) => folder === '作品B' ? foreshadowingB : null),
			parseEntries: vi.fn((): ParsedForeshadowingEntry[] => [
				{ description: '旧作品B伏笔', status: ForeshadowingStatus.Pending, sourceFile: '第1章', contents: [], createdAt: '', tags: [] }
			])
		};

		const env = createTestEnvironment([novelFolderB, novelFolderC, chapterB1, foreshadowingB]);
		Object.assign(view, { app: env.app });

		env.setActiveMarkdown(chapterB1);
		const delayed = env.setDelayedCachedRead((file) => file.path === '作品B/伏笔.md');

		// 1. 启动作品 B 的更新（此时伏笔 cachedRead 被 hang 挂起）
		const updatePromise1 = view.updateData(true);

		// 2. 在 update1 异步挂起期间，用户明确切换到作品 C 工作台并触发更新
		env.setActiveWorkbench('作品C');
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品C');

		// 3. 此时旧作品 B 的伏笔读取终于完成
		delayed.resolve('f1');
		await updatePromise1;

		// 应该维持作品 C，且绝不能渲染出旧作品 B 的伏笔内容与章节卡片
		expect(view.workNameEl.innerText).toBe('作品C');
		expect(view.chapterStatusCardEl.hidden).toBe(true);
	});

	it('视图关闭（onClose）应递增 generation 终止正在进行的伏笔异步读取，防止晚期写入', async () => {
		const novelFolderB = Object.assign(new TFolder(), { name: '作品B', path: '作品B' });
		const chapterB1 = Object.assign(new TFile(), {
			name: '第1章.md',
			basename: '第1章',
			path: '作品B/第1章.md',
			extension: 'md',
			stat: { mtime: 1000 },
			parent: novelFolderB
		});
		const foreshadowingB = Object.assign(new TFile(), {
			name: '伏笔.md',
			basename: '伏笔',
			path: '作品B/伏笔.md',
			extension: 'md',
			stat: { mtime: 1500 }
		});

		mockPlugin.foreshadowingManager = {
			findForeshadowingFile: vi.fn((folder: string) => folder === '作品B' ? foreshadowingB : null),
			parseEntries: vi.fn((): ParsedForeshadowingEntry[] => [
				{ description: '伏笔1', status: ForeshadowingStatus.Pending, sourceFile: '第1章', contents: [], createdAt: '', tags: [] }
			])
		};

		const env = createTestEnvironment([novelFolderB, chapterB1, foreshadowingB]);
		Object.assign(view, { app: env.app });
		env.setActiveMarkdown(chapterB1);

		const delayed = env.setDelayedCachedRead((file) => file.path === '作品B/伏笔.md');
		const updatePromise = view.updateData(true);

		// 挂起期间关闭视图
		await view.onClose();

		// 异步读取完成
		delayed.resolve('伏笔内容');
		await updatePromise;

		// 验证：关闭后不得有晚期写入
		expect(view.chapterBadgesContainer.children.length).toBe(0);
	});

	it('新会话且没有任何历史选择时，允许使用兜底默认作品', async () => {
		const novelFolderA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });

		const env = createTestEnvironment([novelFolderA]);
		Object.assign(view, { app: env.app });

		// 新视图首次更新，无此前选择记忆，允许使用默认首个作品
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品A');
		env.setMostRecentRoot('webnovel-workbench', '作品C');
		await view.updateData(true);
		expect(view.workNameEl.innerText).toBe('作品A');
	});

	it('saves the last closed document work in layout state and restores it before the default work', async () => {
		const bookB = new TFolder('作品B', '作品B');
		const chapterB = Object.assign(new TFile('第1章.md', '作品B/第1章.md'), { parent: bookB });
		const env = createTestEnvironment([new TFolder('作品A', '作品A'), bookB, chapterB]);
		Object.assign(view, { app: env.app });
		env.setActiveMarkdown(chapterB);
		await view.updateData(true);
		expect(env.app.workspace.requestSaveLayout).toHaveBeenCalledTimes(1);
		env.setActiveSidebar();
		await view.updateData(true);
		const serialized = JSON.parse(JSON.stringify(view.getState())) as Record<string, unknown>;
		expect(serialized.currentBookPath).toBe('作品B');
		await view.onClose();
		expect(env.app.workspace.requestSaveLayout.run).toHaveBeenCalledOnce();

		const restored = new WritingStatusView(mockLeaf as unknown as import('obsidian').WorkspaceLeaf, mockPlugin);
		Object.assign(restored, { app: env.app });
		attachMockElements(restored);
		// onOpen 可能先绘制默认作品，随后 Obsidian 才恢复布局状态。
		await restored.updateData(true);
		expect(restored.workNameEl.innerText).toBe('作品A');
		env.setMostRecentRoot('webnovel-workbench', '作品A');
		await restored.setState(serialized, { history: false });
		expect(restored.workNameEl.innerText).toBe('作品B');
		expect(restored.chapterStatusCardEl.hidden).toBe(true);
		await restored.updateData(true);
		expect(restored.workNameEl.innerText).toBe('作品B');
	});

	it('accepts restored state before the view DOM is opened', async () => {
		const env = createTestEnvironment([new TFolder('作品B', '作品B')]);
		const restored = new WritingStatusView(mockLeaf as unknown as import('obsidian').WorkspaceLeaf, mockPlugin);
		Object.assign(restored, { app: env.app });
		await restored.setState({ currentBookPath: '作品B' }, { history: false });
		attachMockElements(restored);
		await restored.updateData(true);
		expect(restored.workNameEl.innerText).toBe('作品B');
	});

	it('lets an active document or workbench override restored work and saves only changed selections', async () => {
		const bookB = new TFolder('作品B', '作品B');
		const chapterB = Object.assign(new TFile('第1章.md', '作品B/第1章.md'), { parent: bookB });
		const env = createTestEnvironment([bookB, chapterB, new TFolder('作品C', '作品C')]);
		Object.assign(view, { app: env.app });
		env.setActiveMarkdown(chapterB);
		await view.setState({ currentBookPath: '作品C' }, { history: false });
		expect(view.workNameEl.innerText).toBe('作品B');
		await view.updateData(true);
		expect(env.app.workspace.requestSaveLayout).toHaveBeenCalledTimes(1);
		env.setActiveWorkbench('作品C');
		await view.updateData(true);
		expect(view.getState().currentBookPath).toBe('作品C');
		expect(env.app.workspace.requestSaveLayout).toHaveBeenCalledTimes(2);
		expect(view.chapterStatusCardEl.hidden).toBe(true);
	});

	it.each([undefined, null, {}, { currentBookPath: 42 }, { currentBookPath: '/' }, { currentBookPath: 'Missing' }, { currentBookPath: 'Notes' }, { currentBookPath: 'Notes/todo.md' }])(
		'ignores invalid saved state %j and keeps the initial fallback usable', async state => {
			const env = createTestEnvironment([new TFolder('作品A', '作品A'), new TFolder('Notes', 'Notes'), new TFile('todo.md', 'Notes/todo.md')]);
			Object.assign(view, { app: env.app });
			await view.setState(state, { history: false });
			await view.updateData(true);
			expect(view.workNameEl.innerText).toBe('作品A');
		});

	describe('batch 3b statistics refresh optimizations', () => {
		it.each([true, false])('exposes the shared focus tracking control and updates its state (mobile=%s)', async mobile => {
			const wasMobile = Platform.isMobile;
			Platform.isMobile = mobile;
			try {
				const env = createTestEnvironment([]);
				Object.assign(view, { app: env.app });
				const container = new MockElement();
				(view as unknown as { createGoalCard(container: Element): void }).createGoalCard(container as unknown as Element);
				const badge = container.querySelector('.wn-status-title-badge');
				expect(badge).not.toBeNull();
				expect(badge!.getAttribute('role')).toBe('button');
				expect(badge!.getAttribute('tabindex')).toBe('0');
				expect(badge!.getAttribute('aria-label')).toBe(t('common.click-to-toggle-status'));
				expect(badge!.getAttribute('title')).toBeNull();
				attachMockElements(view);
				vi.mocked(mockPlugin.startTracking).mockImplementation(() => { mockPlugin.isTracking = true; });
				vi.mocked(mockPlugin.stopTracking).mockImplementation(() => { mockPlugin.isTracking = false; });
				badge!.dispatchEvent('click', { stopPropagation: vi.fn() });
				expect(mockPlugin.startTracking).toHaveBeenCalledOnce();
				await view.updateData(true);
				expect(view.statusBadgeEl.innerText).toBe(t('status.recording'));
				expect(badge!.getAttribute('aria-pressed')).toBe('true');
				const preventDefault = vi.fn();
				badge!.dispatchEvent('keydown', { key: ' ', preventDefault, stopPropagation: vi.fn() });
				expect(mockPlugin.stopTracking).toHaveBeenCalledOnce();
				expect(preventDefault).toHaveBeenCalledOnce();
				await view.updateData(true);
				expect(view.statusBadgeEl.innerText).toBe(t('status.paused'));
				expect(badge!.getAttribute('aria-pressed')).toBe('false');
				badge!.dispatchEvent('keydown', { key: 'Enter', preventDefault, stopPropagation: vi.fn() });
				expect(mockPlugin.startTracking).toHaveBeenCalledTimes(2);
			} finally { Platform.isMobile = wasMobile; }
		});

		it('creates and refreshes focus statistics on mobile, including full data refreshes', async () => {
			const wasMobile = Platform.isMobile;
			Platform.isMobile = true;
			try {
				const env = createTestEnvironment([]);
				Object.assign(view, { app: env.app });
				const container = new MockElement();
				(view as unknown as { createTimeCard(container: Element): void }).createTimeCard(container as unknown as Element);
				expect(container.children).toHaveLength(1);
				attachMockElements(view);
				mockPlugin.focusMs = 60000;
				mockPlugin.slackMs = 30000;
				vi.mocked(mockPlugin.statisticsManager.getSessionSpeed).mockReturnValue(900);
				view.updateTimer();
				expect(view.focusTimeEl.innerText).toBe('00:01:00');
				expect(view.slackTimeEl.innerText).toBe('00:00:30');
				expect(view.totalTimeEl.innerText).toBe('00:01:30');
				expect(view.sessionSpeedEl.innerText).toBe('900');
				const timer = vi.spyOn(view, 'updateTimer');
				await view.updateData(true);
				expect(timer).toHaveBeenCalled();
			} finally {
				Platform.isMobile = wasMobile;
			}
		});

		it('refreshes task and metadata changes in the selected work without polling other works', () => {
			const env = createTestEnvironment([new TFolder('作品A', '作品A')]);
			const vaultHandlers = new Map<string, (file: TFile, oldPath?: string) => void>();
			const metadataHandlers = new Map<string, (file: TFile) => void>();
			Object.assign(env.app.vault, { on: vi.fn((event: string, callback: (file: TFile, oldPath?: string) => void) => {
				vaultHandlers.set(event, callback);
				return {};
			}) });
			Object.assign(env.app.metadataCache, { on: vi.fn((event: string, callback: (file: TFile) => void) => {
				metadataHandlers.set(event, callback);
				return {};
			}) });
			Object.assign(view, { app: env.app, lastActiveFolderPath: '作品A', registerEvent: vi.fn() });
			(view as unknown as { registerDataEvents(): void }).registerDataEvents();
			const refresh = vi.spyOn(view, 'updateData').mockResolvedValue(undefined);
			vaultHandlers.get('modify')!(new TFile('限时任务.md', '作品A/限时任务.md'));
			metadataHandlers.get('changed')!(new TFile('第1章.md', '作品A/第1章.md'));
			expect(refresh).toHaveBeenCalledTimes(2);
			vaultHandlers.get('modify')!(new TFile('限时任务.md', '作品B/限时任务.md'));
			expect(refresh).toHaveBeenCalledTimes(2);
			vaultHandlers.get('rename')!(new TFile('第1章.md', '作品B/第1章.md'), '作品A/第1章.md');
			expect(refresh).toHaveBeenCalledTimes(3);
		});

		it('stable ticks update displayed timers without task IO or history traversal', () => {
			const env = createTestEnvironment([new TFolder('作品A', '作品A')]);
			Object.assign(view, { app: env.app });
			attachMockElements(view);

			mockPlugin.focusMs = 3600000; // 1 hour = 01:00:00
			mockPlugin.slackMs = 120000;  // 2 minutes = 00:02:00

			vi.mocked(mockPlugin.statisticsManager.getSessionSpeed).mockReturnValue(1234);

			// Call updateTimer
			view.updateTimer();

			expect(view.focusTimeEl.innerText).toBe('01:00:00');
			expect(view.slackTimeEl.innerText).toBe('00:02:00');
			expect(view.totalTimeEl.innerText).toBe('01:02:00');
			expect(view.sessionSpeedEl.innerText).toBe('1234');
			expect(mockPlugin.statisticsManager.getCoreStats).not.toHaveBeenCalled();

			// Must not perform task IO or history traversal
			expect(mockTaskManager.loadEntries).not.toHaveBeenCalled();
			expect(mockTaskManager.getTaskFile).not.toHaveBeenCalled();
			expect(mockPlugin.historyManager.getHistory).not.toHaveBeenCalled();
		});

		it('clock ticks do not increment generations or invalidate in-flight full updates', async () => {
			const env = createTestEnvironment([new TFolder('作品A', '作品A')]);
			Object.assign(view, { app: env.app });
			attachMockElements(view);

			// Start debounced updateData
			void view.updateData(false);
			const currentGeneration = (view as unknown as { updateGeneration: number }).updateGeneration;
			const initialTimer = (view as unknown as { updateDebounceTimer: number | null }).updateDebounceTimer;
			expect(initialTimer).not.toBeNull();

			// Timer tick occurs while updateData is pending
			mockPlugin.focusMs = 60000;
			mockPlugin.slackMs = 0;
			view.updateTimer();

			// Generation must not advance and debounce timer must not be cleared or canceled
			expect((view as unknown as { updateGeneration: number }).updateGeneration).toBe(currentGeneration);
			expect((view as unknown as { updateDebounceTimer: number | null }).updateDebounceTimer).toBe(initialTimer);
			expect(view.focusTimeEl.innerText).toBe('00:01:00');

			// Clean up timer
			await view.onClose();
		});

		it('triggers full refresh when updateTimer detects a midnight date rollover', async () => {
			let currentDate = '2026-10-17';
			Object.assign(window, { moment: (input?: string) => moment(input ?? currentDate) });

			const env = createTestEnvironment([new TFolder('作品A', '作品A')]);
			Object.assign(view, { app: env.app });
			attachMockElements(view);

			// Initial render on 2026-10-17
			await view.updateData(true);
			const initialGen = (view as unknown as { updateGeneration: number }).updateGeneration;

			// Advance date to next day
			currentDate = '2026-10-18';
			const updateDataSpy = vi.spyOn(view, 'updateData').mockResolvedValue(undefined);

			view.updateTimer();
			view.updateTimer();

			expect(updateDataSpy).toHaveBeenCalledWith(false);
			expect(updateDataSpy).toHaveBeenCalledTimes(1);
		});

		it('shows seven calendar days with zero-filled gaps and a matching seven-day summary', () => {
			Object.assign(window, { moment: (input?: string) => moment(input ?? '2026-10-18') });
			const stat = (addedWords: number): DailyStat => ({ addedWords, focusMs: 0, slackMs: 0 });
			const history = Object.freeze({
				'2026-09-15': stat(2900),
				'2026-09-26': stat(28),
				'2026-10-11': stat(10000),
				'2026-10-12': stat(-7),
				'2026-10-16': stat(21),
				'2026-10-19': stat(99999)
			});
			mockPlugin.historyManager.getHistory = vi.fn(() => history);
			mockPlugin.statisticsManager.calcDailyAverage = vi.fn(StatisticsManager.prototype.calcDailyAverage);

			view.renderMiniChart();

			const columns = Array.from(view.miniChartEl.children);
			expect(columns).toHaveLength(7);
			expect(columns.map(col => col.children[1].textContent)).toEqual(['10-12', '10-13', '10-14', '10-15', '10-16', '10-17', '10-18']);
			expect(columns.map(col => col.children[2].textContent)).toEqual(['-7', '0', '0', '0', '21', '0', '0']);
			expect(columns[0].children[0].className).toContain('wn-mini-chart-bar-track');
			expect(columns[0].children[0].children[0].className).toContain('wn-bar-negative');
			const average = vi.mocked(mockPlugin.statisticsManager.calcDailyAverage);
			const [summaryHistory, start, end] = average.mock.calls[0];
			expect(Object.keys(summaryHistory)).toEqual(['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18']);
			expect([start, end]).toEqual(['2026-10-12', '2026-10-18']);
			expect(average.mock.results[0].value).toBe(2);
			expect(mockPlugin.statisticsManager.calcFocusRate).toHaveBeenCalledWith(summaryHistory, start, end);
			expect(mockPlugin.statisticsManager.calcWritingSpeed).toHaveBeenCalledWith(summaryHistory, start, end);
			expect(Object.keys(history)).toHaveLength(6);
		});

		it('renders seven zero columns without adding records when history is empty', () => {
			Object.assign(window, { moment: (input?: string) => moment(input ?? '2026-10-18') });
			const history = Object.freeze({});
			mockPlugin.historyManager.getHistory = vi.fn(() => history);
			view.renderMiniChart();
			const columns = Array.from(view.miniChartEl.children);
			expect(columns).toHaveLength(7);
			expect(columns.map(col => col.children[2].textContent)).toEqual(Array<string>(7).fill('0'));
			expect(history).toEqual({});
		});

		it.each([
			['2026-11-02', ['10-27', '10-28', '10-29', '10-30', '10-31', '11-01', '11-02']],
			['2027-01-03', ['12-28', '12-29', '12-30', '12-31', '01-01', '01-02', '01-03']],
			['2024-03-02', ['02-25', '02-26', '02-27', '02-28', '02-29', '03-01', '03-02']]
		])('keeps calendar ordering across boundaries ending on %s', (today, labels) => {
			Object.assign(window, { moment: (input?: string) => moment(input ?? today) });
			view.renderMiniChart();
			expect(Array.from(view.miniChartEl.children).map(col => col.children[1].textContent)).toEqual(labels);
		});

		it('advances the seven-day window after midnight without a history revision', () => {
			let today = '2026-10-18';
			Object.assign(window, { moment: (input?: string) => moment(input ?? today) });
			view.renderMiniChart();
			const columns = Array.from(view.miniChartEl.children);
			view.renderMiniChart();
			expect(Array.from(view.miniChartEl.children)).toEqual(columns);
			today = '2026-10-19';
			view.renderMiniChart();
			expect(Array.from(view.miniChartEl.children).map(col => col.children[1].textContent)).toEqual(['10-13', '10-14', '10-15', '10-16', '10-17', '10-18', '10-19']);
		});

		it('caches word totals and mini-chart preparation by wordRevision + date, avoiding full scans on focus-only updates', async () => {
			const historyRecords = {
				'2026-10-17': { addedWords: 1500, focusMs: 3600000, slackMs: 600000 }
			};
			let currentRevision = 1;
			mockPlugin.historyManager.getHistory = vi.fn(() => historyRecords as never);
			mockPlugin.historyManager.getWordRevision = vi.fn(() => currentRevision);

			const env = createTestEnvironment([new TFolder('作品A', '作品A')]);
			Object.assign(view, { app: env.app });
			attachMockElements(view);

			// 1. First full update scans history and populates totals
			await view.updateData(true);
			expect(mockPlugin.historyManager.getHistory).toHaveBeenCalled();
			expect(view.historyTotalWordEl.innerText).toBe('1,500');

			const initialGetHistoryCount = vi.mocked(mockPlugin.historyManager.getHistory).mock.calls.length;

			// 2. Focus-only write (revision does NOT change, date does NOT change)
			mockPlugin.focusMs += 1000;
			await view.updateData(true);

			// History must not be traversed again for word totals / mini-chart
			expect(vi.mocked(mockPlugin.historyManager.getHistory).mock.calls.length).toBe(initialGetHistoryCount);

			// 3. Word revision increments (e.g. user typed words or history restored)
			currentRevision = 2;
			historyRecords['2026-10-17'].addedWords = 2000;
			await view.updateData(true);

			expect(vi.mocked(mockPlugin.historyManager.getHistory).mock.calls.length).toBeGreaterThan(initialGetHistoryCount);
			expect(view.historyTotalWordEl.innerText).toBe('2,000');

			// 4. Force refresh explicitly invalidates cache
			const preForceCount = vi.mocked(mockPlugin.historyManager.getHistory).mock.calls.length;
			await view.updateData(true, true);
			expect(vi.mocked(mockPlugin.historyManager.getHistory).mock.calls.length).toBeGreaterThan(preForceCount);
		});
	});

	it('fails safely without direct frontmatter mutation when writingJourneyService is missing in WritingStatusView and ChapterCard', async () => {
		const processFrontMatter = vi.fn();
		const chapterFile = new TFile('第1章.md', '作品A/第1章.md');
		const env = createTestEnvironment([new TFolder('作品A', '作品A'), chapterFile]);
		Object.assign(env.app, { fileManager: { processFrontMatter } });
		Object.assign(view, { app: env.app, currentChapterFile: chapterFile });
		mockPlugin.writingJourneyService = undefined;

		let capturedCallbacks: Array<() => Promise<void> | void> = [];
		const addItemSpy = vi.spyOn(Menu.prototype, 'addItem').mockImplementation(function (this: Menu, cb) {
			const item = {
				setTitle: () => item,
				setChecked: () => item,
				setIcon: () => item,
				onClick: (fn?: () => Promise<void> | void) => {
					if (fn) capturedCallbacks.push(fn);
					return item;
				}
			};
			cb(item);
			return this;
		});

		try {
			// 1. WritingStatusView status badge click
			const statusContainer = createTestEl();
			(view as unknown as { createChapterStatusCard(el: Element): void }).createChapterStatusCard(statusContainer);
			const badgeListeners = vi.mocked(view.chapterStatusBadgeEl.addEventListener).mock.calls;
			const clickHandler = badgeListeners.find(([type]) => type === 'click')?.[1] as ((e: MouseEvent) => void) | undefined;
			expect(clickHandler).toBeDefined();
			clickHandler!({ stopPropagation: vi.fn() } as unknown as MouseEvent);
			expect(capturedCallbacks.length).toBeGreaterThan(0);
			for (const fn of capturedCallbacks) {
				await fn();
			}
			expect(processFrontMatter).not.toHaveBeenCalled();

			// 2. ChapterCard status click
			capturedCallbacks = [];
			const grid = new MockElement();
			const cardEl = ChapterCard.render(
				grid as unknown as HTMLElement,
				chapterFile as unknown as import('obsidian').TFile,
				env.app,
				{
					...mockPlugin,
					writingJourneyService: undefined,
					menuManager: { toggleExcludeFromWordCount: vi.fn() },
					cacheManager: { getFileCache: vi.fn(() => null) },
					calculateAccurateWords: vi.fn(() => 0)
				} as unknown as ChapterCardPlugin
			) as unknown as InstanceType<typeof MockElement>;
			const statusEl = cardEl.querySelector('.wn-corkboard-card-status')!;
			(statusEl.onclick as unknown as (e: MouseEvent) => void)({} as MouseEvent);
			expect(capturedCallbacks.length).toBeGreaterThan(0);
			for (const fn of capturedCallbacks) {
				await fn();
			}
			expect(processFrontMatter).not.toHaveBeenCalled();
		} finally {
			addItemSpy.mockRestore();
		}
	});

	describe('WritingStatusView live writing chapter word counts without novel markers', () => {
		const realCacheManager = Object.create(CacheManager.prototype) as CacheManager;
		Object.assign(realCacheManager, {
			plugin: mockPlugin,
			_loreCandidatesCache: null,
			_dictPathsCache: null,
			_normalizedWorkspaceFolders: null,
			_normalizedStrictExceptions: null,
		});

		function syncRealEligibility(): void {
			Object.assign(realCacheManager, { plugin: mockPlugin });
			realCacheManager.resetLoreCache();
			mockPlugin.cacheManager.isEligibleForWordCount = (file: import('obsidian').TFile) => {
				return realCacheManager.isEligibleForWordCount(file);
			};
		}

		it('1. 严格模式：按命名规则识别有效章节并显示字数与父目录，拒绝非章节普通文档、工作区外文档及显式排除文档', async () => {
			mockPlugin.settings.enableStrictChapterMode = true;
			mockPlugin.settings.workspaceFolders = ['StandFolderB'];
			syncRealEligibility();

			const folderB = new TFolder('StandFolderB', 'StandFolderB');
			const outsideFolder = new TFolder('OutsideFolder', 'OutsideFolder');
			const namedChapter = Object.assign(new TFile('第1章.md', 'StandFolderB/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: folderB
			});
			const plainDoc = Object.assign(new TFile('draft-notes.md', 'StandFolderB/draft-notes.md'), {
				basename: 'draft-notes',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: folderB
			});
			const outsideChapter = Object.assign(new TFile('第1章.md', 'OutsideFolder/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: outsideFolder
			});
			const excludedChapter = Object.assign(new TFile('第2章.md', 'StandFolderB/第2章.md'), {
				basename: '第2章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: folderB,
				frontmatter: { 'exclude-word-count': true }
			});

			const env = createTestEnvironment([folderB, outsideFolder, namedChapter, plainDoc, outsideChapter, excludedChapter], { disableSynthesizedNovelInfo: true });
			Object.assign(view, { app: env.app });
			mockPlugin.cacheManager.getFolderWordCount = vi.fn((f: string) => f === 'StandFolderB' ? 3500 : 0);

			// 激活工作区内且符合命名规则的有效章节
			env.setActiveMarkdown(namedChapter);
			await view.updateData(true);

			// 断言：顶部显示直接父目录及字数
			expect(view.workNameEl.innerText).toBe('StandFolderB');
			expect(view.workWordCountEl.innerText).toBe('3,500字');
			// 断言：章节卡片与章节目标行正常显示，且字数取自该章节
			expect(view.chapterStatusCardEl.hidden).toBe(false);
			expect(view.chapterSectionEls.every((el: HTMLElement) => !el.hidden)).toBe(true);
			expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(namedChapter);
			expect(view.todayWordEl.innerText).toBe('2,000');
			expect(view.goalWordEl.innerText).toBe('2,000');

			// 切换到同目录下非章节普通文档：在严格模式下应被拒绝
			env.setActiveMarkdown(plainDoc);
			await view.updateData(true);
			expect(view.chapterStatusCardEl.hidden).toBe(true);
			expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
			expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);
			expect(view.todayWordEl.innerText).toBe('0');

			// 切换到工作区外的命名章节：即使符合严格章节命名，也应被真实 isFileInWorkspace 拒绝
			env.setActiveMarkdown(outsideChapter);
			await view.updateData(true);
			expect(view.chapterStatusCardEl.hidden).toBe(true);
			expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
			expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);

			// 切换到带 frontmatter exclude-word-count 的章节：被真实 isExcludedFromWordCount 拒绝
			env.setActiveMarkdown(excludedChapter);
			await view.updateData(true);
			expect(view.chapterStatusCardEl.hidden).toBe(true);
			expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
			expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);
		});

		it('2. 非严格模式：普通无标记 Markdown 文档亦可作为有效正文显示章节统计，但工作区外文档被拒绝', async () => {
			mockPlugin.settings.enableStrictChapterMode = false;
			mockPlugin.settings.workspaceFolders = ['StandFolderB'];
			syncRealEligibility();

			const folderB = new TFolder('StandFolderB', 'StandFolderB');
			const outsideFolder = new TFolder('OutsideFolder', 'OutsideFolder');
			const plainDoc = Object.assign(new TFile('plain-article.md', 'StandFolderB/plain-article.md'), {
				basename: 'plain-article',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: folderB
			});
			const outsideDoc = Object.assign(new TFile('plain-article.md', 'OutsideFolder/plain-article.md'), {
				basename: 'plain-article',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: outsideFolder
			});

			const env = createTestEnvironment([folderB, outsideFolder, plainDoc, outsideDoc], { disableSynthesizedNovelInfo: true });
			Object.assign(view, { app: env.app });
			mockPlugin.cacheManager.getFolderWordCount = vi.fn((f: string) => f === 'StandFolderB' ? 1200 : 0);

			env.setActiveMarkdown(plainDoc);
			await view.updateData(true);

			expect(view.workNameEl.innerText).toBe('StandFolderB');
			expect(view.chapterStatusCardEl.hidden).toBe(false);
			expect(view.chapterSectionEls.every((el: HTMLElement) => !el.hidden)).toBe(true);
			expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(plainDoc);

			// 切换到工作区外普通文档：被拒绝
			env.setActiveMarkdown(outsideDoc);
			await view.updateData(true);
			expect(view.chapterStatusCardEl.hidden).toBe(true);
			expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
			expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);
		});

		it('3. 无任何既有保留作品时：独立无标记章节独立展示字数，不凭空捏造作品或任务，保留状态为 null', async () => {
			mockPlugin.settings.enableStrictChapterMode = true;
			mockPlugin.settings.workspaceFolders = [];
			syncRealEligibility();

			const folderB = new TFolder('StandFolderB', 'StandFolderB');
			const chapterB = Object.assign(new TFile('第1章.md', 'StandFolderB/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: folderB
			});

			const env = createTestEnvironment([folderB, chapterB], { disableSynthesizedNovelInfo: true });
			Object.assign(view, { app: env.app });
			mockPlugin.cacheManager.getFolderWordCount = vi.fn((f: string) => f === 'StandFolderB' ? 2500 : 0);

			(view as unknown as { lastActiveFolderPath: string | null }).lastActiveFolderPath = null;
			env.setActiveMarkdown(chapterB);
			await view.updateData(true);

			expect(view.workNameEl.innerText).toBe('StandFolderB');
			expect(view.workGoalEl.hidden).toBe(true);
			expect(view.taskSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
			expect(view.chapterStatusCardEl.hidden).toBe(false);
			expect(view.chapterSectionEls.every((el: HTMLElement) => !el.hidden)).toBe(true);
			expect(view.getState().currentBookPath).toBeNull();
		});

		it('4. 标记作品 A -> 无标记独立章节 B -> 侧边栏 -> 工作台/关闭：无跨作品泄漏且作品记忆维持 A', async () => {
			mockPlugin.settings.enableStrictChapterMode = true;
			mockPlugin.settings.workspaceFolders = ['NovelA', 'StandFolderB'];
			syncRealEligibility();

			const novelA = new TFolder('NovelA', 'NovelA');
			const infoFileA = Object.assign(new TFile('作品信息.md', 'NovelA/作品信息.md'), {
				basename: '作品信息',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const chapterA = Object.assign(new TFile('第1章.md', 'NovelA/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});

			const standFolderB = new TFolder('StandFolderB', 'StandFolderB');
			const chapterB = Object.assign(new TFile('第1章.md', 'StandFolderB/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: standFolderB
			});

			const env = createTestEnvironment([novelA, infoFileA, chapterA, standFolderB, chapterB], { disableSynthesizedNovelInfo: true });
			env.app.vault.cachedRead = vi.fn((file: import('obsidian').TFile) => {
				if (file.path === 'NovelA/作品信息.md') return Promise.resolve('Word Goal: 80000');
				return Promise.resolve('');
			});
			Object.assign(view, { app: env.app });
			mockPlugin.homepageManager = {
				...mockPlugin.homepageManager,
				findNovelInfoFile: vi.fn((f: string) => f === 'NovelA' ? infoFileA : null)
			} as unknown as typeof mockPlugin.homepageManager;
			mockPlugin.cacheManager.getFolderWordCount = vi.fn((f: string) => f === 'NovelA' ? 60000 : (f === 'StandFolderB' ? 4000 : 0));

			const taskFileA = Object.assign(new TFile('任务.md', 'NovelA/任务.md'), { parent: novelA });
			mockPlugin.taskManager = {
				...mockTaskManager,
				getTaskFile: vi.fn((f: string) => f === 'NovelA' ? taskFileA : null),
				loadEntries: vi.fn().mockResolvedValue([{ period: '2026-10-17', wordTarget: 5000, completedWords: 1000, endDate: '2026-10-20' }]),
				getActiveTask: vi.fn((entries: TaskEntry[]) => entries[0]),
				calcProgress: vi.fn(() => 1000)
			} as unknown as TaskManager;

			// 步骤 1：激活作品 A
			env.setActiveMarkdown(chapterA);
			await view.updateData(true);
			expect(view.workNameEl.innerText).toBe('NovelA');
			expect(view.workGoalEl.hidden).toBe(false);
			expect(view.taskSectionEls.every((el: HTMLElement) => !el.hidden)).toBe(true);
			expect(view.getState().currentBookPath).toBe('NovelA');

			// 步骤 2：切换到无标记独立章节 B
			env.setActiveMarkdown(chapterB);
			await view.updateData(true);

			// 顶部展示当前 B 的直接父目录与字数
			expect(view.workNameEl.innerText).toBe('StandFolderB');
			expect(view.workWordCountEl.innerText).toBe('4,000字');
			// 严格隔离：不泄露 A 的总目标进度与任务
			expect(view.workGoalEl.hidden).toBe(true);
			expect(view.taskSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
			// 章节卡片与字数正确显示 B
			expect(view.chapterStatusCardEl.hidden).toBe(false);
			expect(view.chapterSectionEls.every((el: HTMLElement) => !el.hidden)).toBe(true);
			expect(view.chapterTitleEl.innerText).toBe('第1章');
			// 核心状态记忆保持为 A（不被临时展示目录覆盖）
			expect(view.getState().currentBookPath).toBe('NovelA');

			// 步骤 3：点击侧边栏（主工作区保留活跃文档 B）
			env.setActiveSidebar('writing-status-view');
			await view.updateData(true);
			expect(view.workNameEl.innerText).toBe('StandFolderB');
			expect(view.chapterStatusCardEl.hidden).toBe(false);
			expect(view.getState().currentBookPath).toBe('NovelA');

			// 步骤 4：切换到工作台
			env.setActiveWorkbench('NovelA');
			await view.updateData(true);
			expect(view.workNameEl.innerText).toBe('NovelA');
			expect(view.chapterStatusCardEl.hidden).toBe(true);
			expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);

			// 步骤 5：切回无标记章节 B
			env.setActiveMarkdown(chapterB);
			await view.updateData(true);
			expect(view.workNameEl.innerText).toBe('StandFolderB');
			expect(view.chapterStatusCardEl.hidden).toBe(false);

			// 步骤 6：关闭所有文档
			env.closeAllDocuments();
			await view.updateData(true);
			expect(view.workNameEl.innerText).toBe('NovelA');
			expect(view.chapterStatusCardEl.hidden).toBe(true);
			expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
			expect(view.getState().currentBookPath).toBe('NovelA');
		});

		it.each([false, true])('5. 已识别作品的卷内章节展示作品范围，无标记根目录章节保留兜底（strict=%s）', async (strict) => {
			mockPlugin.settings.enableStrictChapterMode = strict;
			mockPlugin.settings.workspaceFolders = [];
			syncRealEligibility();

			const novelA = new TFolder('NovelA', 'NovelA');
			const volume1 = Object.assign(new TFolder('第一卷', 'NovelA/第一卷'), { parent: novelA });
			const section = Object.assign(new TFolder('Section', 'NovelA/第一卷/Section'), { parent: volume1 });
			const infoFileA = Object.assign(new TFile('作品信息.md', 'NovelA/作品信息.md'), {
				basename: '作品信息',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const chapterV1 = Object.assign(new TFile('第1章.md', 'NovelA/第一卷/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: volume1
			});
			const rootChapter = Object.assign(new TFile('第1章.md', '第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: new TFolder('/', '/')
			});
			const nestedChapter = Object.assign(new TFile('第2章.md', 'NovelA/第一卷/Section/第2章.md'), {
				basename: '第2章', extension: 'md', stat: { mtime: 1000 }, parent: section
			});

			const env = createTestEnvironment([novelA, volume1, section, infoFileA, chapterV1, nestedChapter, rootChapter], { disableSynthesizedNovelInfo: true });
			env.app.vault.cachedRead = vi.fn((file: TFile) => Promise.resolve(file === infoFileA ? 'Word Goal: 100000' : ''));
			Object.assign(view, { app: env.app });
			mockPlugin.homepageManager = {
				...mockPlugin.homepageManager,
				findNovelInfoFile: vi.fn((f: string) => f === 'NovelA' ? infoFileA : null)
			} as unknown as typeof mockPlugin.homepageManager;
			mockPlugin.cacheManager.getFolderWordCount = vi.fn((f: string) => {
				if (f === 'NovelA/第一卷') return 8000;
				if (f === 'NovelA') return 60000;
				if (f === '/' || f === '') return 15000;
				return 0;
			});

			const taskFileA = Object.assign(new TFile('任务.md', 'NovelA/任务.md'), { parent: novelA });
			mockPlugin.taskManager = {
				...mockTaskManager,
				getTaskFile: vi.fn((f: string) => f === 'NovelA' ? taskFileA : null),
				loadEntries: vi.fn().mockResolvedValue([{ period: '2026-10-17', wordTarget: 5000, completedWords: 2000, endDate: '2026-10-20' }]),
				getActiveTask: vi.fn((entries: TaskEntry[]) => entries[0]),
				calcProgress: vi.fn(() => 2000)
			} as unknown as TaskManager;

			// 1. 激活卷子目录章节
			env.setActiveMarkdown(chapterV1);
			await view.updateData(true);

			// 已识别作品时，名称、总字数和目标保持同一作品范围。
			expect(view.workNameEl.innerText).toBe('NovelA');
			expect(view.workWordCountEl.innerText).toBe('60,000字');
			expect(view.workGoalEl.hidden).toBe(false);
			// 作品级任务依然正确保留
			expect(view.taskSectionEls.every((el: HTMLElement) => !el.hidden)).toBe(true);
			expect(mockPlugin.taskManager.getTaskFile).toHaveBeenCalledWith('NovelA');
			// 章节行与章节卡片可见
			expect(view.chapterStatusCardEl.hidden).toBe(false);
			expect(view.chapterSectionEls.every((el: HTMLElement) => !el.hidden)).toBe(true);

			// 同一作品更深层目录的章节也保持作品范围。
			env.setActiveMarkdown(nestedChapter);
			await view.updateData(true);
			expect(view.workNameEl.innerText).toBe('NovelA');
			expect(view.workWordCountEl.innerText).toBe('60,000字');
			expect(view.workGoalEl.hidden).toBe(false);
			expect(view.chapterTitleEl.innerText).toBe('第2章');
			expect(view.getState().currentBookPath).toBe('NovelA');

			// 2. 激活根目录直接章节
			env.setActiveMarkdown(rootChapter);
			await view.updateData(true);

			// 顶部显示本地化的根目录名称
			expect(view.workNameEl.innerText).toBe('根目录');
			expect(view.workWordCountEl.innerText).toBe('15,000字');
			expect(view.workGoalEl.hidden).toBe(true);
			expect(view.chapterStatusCardEl.hidden).toBe(false);
			expect(view.chapterSectionEls.every((el: HTMLElement) => !el.hidden)).toBe(true);
		});

		it('6. 功能性排除项检验：设定、伏笔、主页及正文字数排除前置属性均被真实 CacheManager 拒绝', async () => {
			mockPlugin.settings.enableStrictChapterMode = true;
			mockPlugin.settings.workspaceFolders = ['NovelA'];
			mockPlugin.settings.loreFolderName = '设定';
			syncRealEligibility();

			const novelA = new TFolder('NovelA', 'NovelA');
			const loreFolder = Object.assign(new TFolder('设定', 'NovelA/设定'), { parent: novelA });
			const loreFile = Object.assign(new TFile('人物.md', 'NovelA/设定/人物.md'), { parent: loreFolder, extension: 'md' });
			const foreshadowingFile = Object.assign(new TFile('伏笔.md', 'NovelA/伏笔.md'), { parent: novelA, extension: 'md' });
			const homepageFile = Object.assign(new TFile('创作主页.md', '创作主页.md'), { extension: 'md' });
			const excludedChapter = Object.assign(new TFile('第2章.md', 'NovelA/第2章.md'), {
				parent: novelA,
				extension: 'md',
				frontmatter: { 'exclude-word-count': true }
			});

			const env = createTestEnvironment([novelA, loreFolder, loreFile, foreshadowingFile, homepageFile, excludedChapter], { disableSynthesizedNovelInfo: true });
			Object.assign(view, { app: env.app });

			mockPlugin.characterManager.isLorePath = vi.fn((_book: string, parentPath: string) => parentPath.includes('设定'));
			mockPlugin.foreshadowingManager = {
				findForeshadowingFile: vi.fn((folder: string) => folder === 'NovelA' ? foreshadowingFile : null)
			} as unknown as typeof mockPlugin.foreshadowingManager;
			mockPlugin.homepageManager = {
				...mockPlugin.homepageManager,
				getHomepageFilePath: vi.fn(() => '创作主页.md')
			} as unknown as typeof mockPlugin.homepageManager;

			for (const file of [loreFile, foreshadowingFile, homepageFile, excludedChapter]) {
				env.setActiveMarkdown(file);
				await view.updateData(true);
				expect(view.chapterStatusCardEl.hidden).toBe(true);
				expect(view.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
				expect(mockPlugin.statisticsManager.getCoreStats).toHaveBeenLastCalledWith(null);
			}
		});

		it('7. 切换时作品 A 异步挂起读取不阻塞独立章节 B 的字数渲染，完成时不污染 B', async () => {
			mockPlugin.settings.enableStrictChapterMode = true;
			mockPlugin.settings.workspaceFolders = ['NovelA', 'StandFolderB'];
			syncRealEligibility();

			const novelA = new TFolder('NovelA', 'NovelA');
			const infoFileA = Object.assign(new TFile('作品信息.md', 'NovelA/作品信息.md'), {
				basename: '作品信息',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const chapterA = Object.assign(new TFile('第1章.md', 'NovelA/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const folderB = new TFolder('StandFolderB', 'StandFolderB');
			const chapterB = Object.assign(new TFile('第1章.md', 'StandFolderB/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: folderB
			});

			const env = createTestEnvironment([novelA, infoFileA, chapterA, folderB, chapterB], { disableSynthesizedNovelInfo: true });
			Object.assign(view, { app: env.app });
			mockPlugin.homepageManager = {
				...mockPlugin.homepageManager,
				findNovelInfoFile: vi.fn((f: string) => f === 'NovelA' ? infoFileA : null)
			} as unknown as typeof mockPlugin.homepageManager;
			mockPlugin.cacheManager.getFolderWordCount = vi.fn((f: string) => f === 'StandFolderB' ? 4200 : 50000);

			// 1. 先激活 A
			env.setActiveMarkdown(chapterA);
			await view.updateData(true);
			expect(view.workNameEl.innerText).toBe('NovelA');

			// 2. 挂起 A 的作品信息读取
			const delayed = env.setDelayedCachedRead(f => f.path === 'NovelA/作品信息.md');

			// 3. 在 A 活跃时启动带 force 的 updateData，确认 cachedRead(infoFileA) 触发且 Promise 尚未 resolve
			const pendingUpdateA = view.updateData(true);
			expect(env.app.vault.cachedRead).toHaveBeenCalledWith(infoFileA);

			// 4. 切换到独立章节 B：由于 B 无作品信息，无需等待 A 的挂起读取即可直接完成渲染
			env.setActiveMarkdown(chapterB);
			const updatePromiseB = view.updateData(true);

			// B 的章节及字数立刻渲染
			await updatePromiseB;
			expect(view.workNameEl.innerText).toBe('StandFolderB');
			expect(view.todayWordEl.innerText).toBe('2,000');
			expect(view.chapterStatusCardEl.hidden).toBe(false);
			expect(view.workGoalEl.hidden).toBe(true);

			// 5. A 的挂起读取晚到 resolve，并等待 pendingUpdateA 完成
			delayed.resolve('Word Goal: 80000');
			await pendingUpdateA;

			// 验证 B 依然维持自身展示，A 的晚到回调不破坏 B
			expect(view.workNameEl.innerText).toBe('StandFolderB');
			expect(view.todayWordEl.innerText).toBe('2,000');
			expect(view.chapterStatusCardEl.hidden).toBe(false);
			expect(view.workGoalEl.hidden).toBe(true);
			expect(view.taskSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);
			expect(view.getState().currentBookPath).toBe('NovelA');
		});

		it('8. 独立章节文件在当前目录或跨目录重命名/移动时，能够正确触发事件刷新', async () => {
			vi.useFakeTimers();
			mockPlugin.settings.enableStrictChapterMode = true;
			mockPlugin.settings.workspaceFolders = [];
			syncRealEligibility();

			const folderB = new TFolder('StandFolderB', 'StandFolderB');
			const folderC = new TFolder('StandFolderC', 'StandFolderC');
			const chapterB1 = Object.assign(new TFile('第1章.md', 'StandFolderB/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: folderB
			});

			const deepNovel = new TFolder('DeepNovel', 'DeepNovel');
			const deepVolume = Object.assign(new TFolder('第一卷', 'DeepNovel/第一卷'), { parent: deepNovel });
			const chapterDeep = Object.assign(new TFile('第1章.md', 'DeepNovel/第一卷/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: deepVolume
			});

			const env = createTestEnvironment([folderB, folderC, chapterB1, deepNovel, deepVolume, chapterDeep], { disableSynthesizedNovelInfo: true });
			(mockLeaf as unknown as { app: unknown }).app = env.app;
			const newView = new WritingStatusView(mockLeaf as unknown as import('obsidian').WorkspaceLeaf, mockPlugin);
			attachMockElements(newView);
			Object.assign(newView, { app: env.app });

			mockPlugin.cacheManager.getFolderWordCount = vi.fn((f: string) => {
				if (f === 'StandFolderB') return 3000;
				if (f === 'StandFolderC') return 9900;
				if (f === 'DeepNovel/第一卷') return 5500;
				if (f === 'DeepNovel_Renamed/第一卷') return 6600;
				return 0;
			});

			try {
				env.setActiveMarkdown(chapterB1);
				await newView.updateData(true);
				expect(newView.workNameEl.innerText).toBe('StandFolderB');
				expect(newView.chapterTitleEl.innerText).toBe('第1章');

				// 子用例 1：同一 TFile 跨目录重命名/移动，仅触发 rename 事件，不手动调用 updateData
				const oldPathA = chapterB1.path;
				chapterB1.name = '第2章.md';
				chapterB1.basename = '第2章';
				chapterB1.path = 'StandFolderC/第2章.md';
				chapterB1.parent = folderC;
				env.vaultFiles.delete(oldPathA);
				env.vaultFiles.set(chapterB1.path, chapterB1);

				env.triggerVaultEvent?.('rename', chapterB1, oldPathA);
				await vi.advanceTimersByTimeAsync(150);

				expect(newView.workNameEl.innerText).toBe('StandFolderC');
				expect(newView.workWordCountEl.innerText).toBe('9,900字');
				expect(newView.chapterTitleEl.innerText).toBe('第2章');
				expect(newView.chapterStatusCardEl.hidden).toBe(false);

				// 子用例 2：祖先目录重命名（DeepNovel -> DeepNovel_Renamed）
				env.setActiveMarkdown(chapterDeep);
				await newView.updateData(true);
				expect(newView.workNameEl.innerText).toBe('第一卷');
				expect(newView.chapterTitleEl.innerText).toBe('第1章');

				const oldDeepPath = 'DeepNovel';
				deepNovel.name = 'DeepNovel_Renamed';
				deepNovel.path = 'DeepNovel_Renamed';
				deepVolume.path = 'DeepNovel_Renamed/第一卷';
				const oldChapterPath = chapterDeep.path;
				chapterDeep.path = 'DeepNovel_Renamed/第一卷/第1章.md';
				env.vaultFiles.delete(oldChapterPath);
				env.vaultFiles.set(chapterDeep.path, chapterDeep);
				env.vaultFiles.delete(oldDeepPath);
				env.vaultFiles.set(deepNovel.path, deepNovel);

				env.triggerVaultEvent?.('rename', deepNovel, oldDeepPath);
				await vi.advanceTimersByTimeAsync(150);

				expect(newView.workNameEl.innerText).toBe('第一卷');
				expect(newView.chapterTitleEl.innerText).toBe('第1章');
				expect(newView.chapterStatusCardEl.hidden).toBe(false);
				expect(newView.workWordCountEl.innerText).toBe('6,600字');

				// 子用例 3：有效章节重命名为普通文档（第1章.md -> notes.md），通过真实 eligibility 隐藏章节卡片
				const oldCPath = chapterDeep.path;
				chapterDeep.name = 'notes.md';
				chapterDeep.basename = 'notes';
				chapterDeep.path = 'DeepNovel_Renamed/第一卷/notes.md';
				env.vaultFiles.delete(oldCPath);
				env.vaultFiles.set(chapterDeep.path, chapterDeep);

				env.triggerVaultEvent?.('rename', chapterDeep, oldCPath);
				await vi.advanceTimersByTimeAsync(150);

				expect(newView.chapterStatusCardEl.hidden).toBe(true);
				expect(newView.chapterSectionEls.every((el: HTMLElement) => el.hidden)).toBe(true);

				// 子用例 4：普通笔记重命名为有效章节（notes.md -> 第3章.md），此时原 currentChapterFile 为 null，事件依然触发刷新
				const oldDPath = chapterDeep.path;
				chapterDeep.name = '第3章.md';
				chapterDeep.basename = '第3章';
				chapterDeep.path = 'DeepNovel_Renamed/第一卷/第3章.md';
				env.vaultFiles.delete(oldDPath);
				env.vaultFiles.set(chapterDeep.path, chapterDeep);

				env.triggerVaultEvent?.('rename', chapterDeep, oldDPath);
				await vi.advanceTimersByTimeAsync(150);

				expect(newView.chapterStatusCardEl.hidden).toBe(false);
				expect(newView.chapterSectionEls.every((el: HTMLElement) => !el.hidden)).toBe(true);
				expect(newView.chapterTitleEl.innerText).toBe('第3章');
			} finally {
				vi.useRealTimers();
				await newView.onClose();
			}
		});

		it('refreshes the loose chapter folder total when a sibling chapter changes', async () => {
			vi.useFakeTimers();
			mockPlugin.settings.workspaceFolders = [];
			syncRealEligibility();
			const folder = new TFolder('Drafts', 'Drafts');
			const chapter = Object.assign(new TFile('第1章.md', 'Drafts/第1章.md'), { parent: folder });
			const sibling = Object.assign(new TFile('第2章.md', 'Drafts/第2章.md'), { parent: folder });
			const env = createTestEnvironment([folder, chapter, sibling], { disableSynthesizedNovelInfo: true });
			(mockLeaf as unknown as { app: unknown }).app = env.app;
			const liveView = new WritingStatusView(mockLeaf as unknown as import('obsidian').WorkspaceLeaf, mockPlugin);
			attachMockElements(liveView);
			const folderWords = vi.fn(() => 2000);
			mockPlugin.cacheManager.getFolderWordCount = folderWords;
			try {
				env.setActiveMarkdown(chapter);
				await liveView.updateData(true);
				expect(liveView.workWordCountEl.innerText).toBe('2,000字');
				folderWords.mockReturnValue(2500);
				env.triggerMetadataEvent?.('changed', sibling);
				await vi.advanceTimersByTimeAsync(150);
				expect(liveView.workWordCountEl.innerText).toBe('2,500字');
				expect(liveView.getState().currentBookPath).toBeNull();
			} finally {
				await liveView.onClose();
				vi.useRealTimers();
			}
		});

		it('9. 活跃于独立章节 B 时，新工作台通过 preferStatusViewContext 依然继承保留作品 A', async () => {
			mockPlugin.settings.enableStrictChapterMode = true;
			mockPlugin.settings.workspaceFolders = ['NovelA', 'StandFolderB'];
			syncRealEligibility();

			const novelA = new TFolder('NovelA', 'NovelA');
			const infoFileA = Object.assign(new TFile('作品信息.md', 'NovelA/作品信息.md'), {
				basename: '作品信息',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const chapterA = Object.assign(new TFile('第1章.md', 'NovelA/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const folderB = new TFolder('StandFolderB', 'StandFolderB');
			const chapterB = Object.assign(new TFile('第1章.md', 'StandFolderB/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: folderB
			});

			const env = createTestEnvironment([novelA, infoFileA, chapterA, folderB, chapterB], { disableSynthesizedNovelInfo: true });
			Object.assign(view, { app: env.app });

			// 访问作品 A
			env.setActiveMarkdown(chapterA);
			await view.updateData(true);
			expect(view.getState().currentBookPath).toBe('NovelA');

			// 切换到独立章节 B（处于 workspaceFolders 内，但无任何作品标记）
			env.setActiveMarkdown(chapterB);
			await view.updateData(true);
			expect(view.workNameEl.innerText).toBe('StandFolderB');
			expect(view.getState().currentBookPath).toBe('NovelA');

			// mock leaf of writing-status-view in app.workspace (严格类型，无 any)
			vi.spyOn(env.app.workspace, 'getLeavesOfType').mockImplementation((type: string) => {
				if (type === 'writing-status-view') {
					return [{ view } as unknown as import('obsidian').WorkspaceLeaf];
				}
				return [];
			});

			// 新工作台打开时请求 preferStatusViewContext，正确解析为保留作品 A
			const resolvedContext = getCurrentBookContext(env.app, mockPlugin, { preferStatusViewContext: true });
			expect(resolvedContext).toBe('NovelA');
		});
	});

	describe('WritingStatusView timeline section rendering and original-text jump', () => {
		it('renders associated timeline nodes and events with jump capability', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const chapterA = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const timelineFile = Object.assign(new TFile('时间线.md', '作品A/时间线.md'), {
				basename: '时间线',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});

			const timelineContent = `## 2023-01-01
- 事件1 [[第1章]] <!-- origin: 具体的第1章原文 -->
- 事件2 [[第1章]]
`;
			const env = createTestEnvironment([novelA, infoFileA, chapterA, timelineFile], { disableSynthesizedNovelInfo: true });
			(env.app.vault.cachedRead as ReturnType<typeof vi.fn>).mockImplementation((file: TFile) => {
				if (file.path === timelineFile.path) return Promise.resolve(timelineContent);
				return Promise.resolve('');
			});

			mockPlugin.timelineManager = {
				findTimelineFile: vi.fn((folder: string) => folder === '作品A' ? timelineFile : null),
				parseEntries: vi.fn(() => [
					{
						time: '2023-01-01',
						type: '主线',
						description: '事件1\n事件2',
						chapter: '[[第1章]]',
						rawBlock: '',
						items: [
							{ description: '事件1', chapter: '[[第1章]]', origin: '具体的第1章原文' },
							{ description: '事件2', chapter: '[[第1章]]' }
						]
					}
				]),
				getTimelineNodesForChapter: vi.fn(() => [
					{
						time: '2023-01-01',
						type: '主线',
						items: [
							{ description: '事件1', chapter: '[[第1章]]', origin: '具体的第1章原文' },
							{ description: '事件2', chapter: '[[第1章]]' }
						],
						entry: { time: 'Day 1', description: '', chapter: '', rawBlock: '' }
					}
				])
			};

			Object.assign(view, { app: env.app });
			env.setActiveMarkdown(chapterA);

			const locateSpy = vi.spyOn(LeafUtils, 'smartLocateAndHighlight').mockResolvedValue(true);

			await view.updateData(true);

			// Should render timeline section
			const timelineSection = Array.from(view.chapterBadgesContainer.children).find(
				child => child.className?.includes('is-timeline')
			);
			expect(timelineSection).toBeDefined();

			// Should find node time
			const nodeTimes = Array.from(timelineSection!.children).flatMap(c =>
				Array.from(c.children)?.filter(sub => sub.className?.includes('wn-chapter-timeline-node-time')) || []
			);
			expect(nodeTimes).toHaveLength(1);
			expect(nodeTimes[0].textContent).toContain('2023-01-01');

			// Should find items
			const items = Array.from(timelineSection!.children).flatMap(c =>
				Array.from(c.children)?.filter(sub => sub.className?.includes('wn-chapter-status-item')) || []
			);
			expect(items).toHaveLength(2);

			// Item 1 has origin -> wn-clickable and click triggers jump with exact origin
			const item1 = items[0];
			const item1TextEl = Array.from(item1.children).find(c => c.className?.includes('wn-chapter-timeline-item-text'));
			expect(item1TextEl?.textContent).toBe('事件1');
			expect(item1.className).toContain('wn-clickable');
			const clickHandlers1 = (item1.addEventListener as ReturnType<typeof vi.fn>).mock.calls.filter(call => call[0] === 'click');
			expect(clickHandlers1.length).toBeGreaterThan(0);
			const clickEvt1 = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
			clickHandlers1[0][1](clickEvt1);
			expect(locateSpy).toHaveBeenCalledWith(env.app, chapterA, ['具体的第1章原文']);

			// Item 2 has no origin -> stays informational, NO wn-clickable, no click listener for jump
			const item2 = items[1];
			const item2TextEl = Array.from(item2.children).find(c => c.className?.includes('wn-chapter-timeline-item-text'));
			expect(item2TextEl?.textContent).toBe('事件2');
			expect(item2.className).not.toContain('wn-clickable');
			const clickHandlers2 = (item2.addEventListener as ReturnType<typeof vi.fn>).mock.calls.filter(call => call[0] === 'click');
			expect(clickHandlers2.length).toBe(0);

			locateSpy.mockRestore();
		});

		it('refreshes timeline section on mtime change, file deletion, and file creation', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const chapterA = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const timelineFile = Object.assign(new TFile('时间线.md', '作品A/时间线.md'), {
				basename: '时间线',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});

			const env = createTestEnvironment([novelA, infoFileA, chapterA, timelineFile], { disableSynthesizedNovelInfo: true });
			Object.assign(view, { app: env.app });
			env.setActiveMarkdown(chapterA);

			let timelineNodes = [
				{
					time: '2023-01-01',
					items: [{ description: '事件版本1', chapter: '[[第1章]]' }],
					entry: { time: 'Day 1', description: '', chapter: '', rawBlock: '' }
				}
			];
			let hasTimelineFile = true;

			mockPlugin.timelineManager = {
				findTimelineFile: vi.fn((folder: string) => hasTimelineFile && folder === '作品A' ? timelineFile : null),
				parseEntries: vi.fn(() => []),
				getTimelineNodesForChapter: vi.fn(() => timelineNodes)
			};

			// 1. Initial render
			await view.updateData(true);
			let timelineSection = Array.from(view.chapterBadgesContainer.children).find(
				child => child.className?.includes('is-timeline')
			);
			expect(timelineSection).toBeDefined();

			// 2. Only timeline mtime changed (chapter mtime unchanged)
			timelineFile.stat.mtime = 2000;
			timelineNodes = [
				{
					time: '2023-01-01',
					items: [{ description: '事件版本2', chapter: '[[第1章]]' }],
					entry: { time: 'Day 1', description: '', chapter: '', rawBlock: '' }
				}
			];
			await view.updateData(true);
			timelineSection = Array.from(view.chapterBadgesContainer.children).find(
				child => child.className?.includes('is-timeline')
			);
			const items = Array.from(timelineSection!.children).flatMap(c =>
				Array.from(c.children)?.filter(sub => sub.className?.includes('wn-chapter-status-item')) || []
			);
			const itemTextEl = Array.from(items[0].children).find(c => c.className?.includes('wn-chapter-timeline-item-text'));
			expect(itemTextEl?.textContent).toBe('事件版本2');

			// 3. Timeline file deleted
			hasTimelineFile = false;
			await view.updateData(true);
			timelineSection = Array.from(view.chapterBadgesContainer.children).find(
				child => child.className?.includes('is-timeline')
			);
			expect(timelineSection).toBeUndefined();

			// 4. Missing-file recovery (timeline file created)
			hasTimelineFile = true;
			timelineFile.stat.mtime = 3000;
			await view.updateData(true);
			timelineSection = Array.from(view.chapterBadgesContainer.children).find(
				child => child.className?.includes('is-timeline')
			);
			expect(timelineSection).toBeDefined();
		});

		it('does not display timeline section or stale associations for unmarked chapters', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const chapterA = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const timelineFile = Object.assign(new TFile('时间线.md', '作品A/时间线.md'), {
				basename: '时间线',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});

			const unmarkedFolder = Object.assign(new TFolder(), { name: '未标记目录', path: '未标记目录' });
			const unmarkedChapter = Object.assign(new TFile('第1章.md', '未标记目录/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: unmarkedFolder
			});

			const env = createTestEnvironment([novelA, infoFileA, chapterA, timelineFile, unmarkedFolder, unmarkedChapter], { disableSynthesizedNovelInfo: true });
			Object.assign(view, { app: env.app });

			mockPlugin.timelineManager = {
				findTimelineFile: vi.fn((folder: string) => folder === '作品A' ? timelineFile : null),
				parseEntries: vi.fn(() => []),
				getTimelineNodesForChapter: vi.fn(() => [
					{
						time: '2023-01-01',
						items: [{ description: '作品A时间事件', chapter: '[[第1章]]' }],
						entry: { time: 'Day 1', description: '', chapter: '', rawBlock: '' }
					}
				])
			};

			// 1. Visit novelA chapter
			env.setActiveMarkdown(chapterA);
			await view.updateData(true);
			let timelineSection = Array.from(view.chapterBadgesContainer.children).find(
				child => child.className?.includes('is-timeline')
			);
			expect(timelineSection).toBeDefined();

			// 2. Switch to unmarked chapter outside any recognized book
			env.setActiveMarkdown(unmarkedChapter);
			await view.updateData(true);

			// Unmarked chapter should show card but have NO timeline section
			timelineSection = Array.from(view.chapterBadgesContainer.children).find(
				child => child.className?.includes('is-timeline')
			);
			expect(timelineSection).toBeUndefined();
		});

		it('handles delayed timeline read and async read failure safely without overwriting or breaking other status', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const chapterA1 = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const chapterA2 = Object.assign(new TFile('第2章.md', '作品A/第2章.md'), {
				basename: '第2章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const timelineFile = Object.assign(new TFile('时间线.md', '作品A/时间线.md'), {
				basename: '时间线',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});

			const env = createTestEnvironment([novelA, infoFileA, chapterA1, chapterA2, timelineFile], { disableSynthesizedNovelInfo: true });
			Object.assign(view, { app: env.app });

			mockPlugin.timelineManager = {
				findTimelineFile: vi.fn((folder: string) => folder === '作品A' ? timelineFile : null),
				parseEntries: vi.fn(() => []),
				getTimelineNodesForChapter: vi.fn((file: TFile) => {
					if (file.path === chapterA1.path) {
						return [{ time: '2023-01-01', items: [{ description: '第1章事件', chapter: '[[第1章]]' }], entry: { time: 'Day 1', description: '', chapter: '', rawBlock: '' } }];
					}
					return [];
				})
			};

			// Case 1: Delayed read during rapid chapter switch
			env.setActiveMarkdown(chapterA1);
			let readCallCount = 0;
			const delayed = env.setDelayedCachedRead((file) => {
				readCallCount++;
				return readCallCount === 1 && file.path === timelineFile.path;
			});

			// Start update on chapterA1 (hangs at cachedRead)
			const promise1 = view.updateData(true);
			await vi.waitFor(() => expect(env.app.vault.cachedRead).toHaveBeenCalledWith(timelineFile));

			// Immediately switch to chapterA2
			env.setActiveMarkdown(chapterA2);
			await view.updateData(true);

			// Now resolve delayed chapterA1 timeline read
			delayed.resolve('## 2023-01-01\n- 第1章事件 [[第1章]]');
			await promise1;

			// Active chapter is chapterA2; chapterA1's delayed timeline read must NOT overwrite it
			expect(view.chapterTitleEl.innerText).toBe('第2章');
			const timelineSection = Array.from(view.chapterBadgesContainer.children).find(
				child => child.className?.includes('is-timeline')
			);
			expect(timelineSection).toBeUndefined();

			// Case 2: Read failure does not throw or prevent chapter synopsis/status display
			const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
			(env.app.vault.cachedRead as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Timeline disk failure'));

			env.setActiveMarkdown(chapterA1);
			await expect(view.updateData(true)).resolves.not.toThrow();

			expect(view.chapterStatusCardEl.hidden).toBe(false);
			expect(view.chapterTitleEl.innerText).toBe('第1章');
			// A transient read failure must retry even without another file modification.
			await view.updateData(true);
			expect(Array.from(view.chapterBadgesContainer.children).some(child => child.className.includes('is-timeline'))).toBe(true);
			consoleSpy.mockRestore();
		});
	});

	describe('7-day mini-bar chart daily stats triggers', () => {
		it('opens DailyStatsModal on column click/Enter/Space without bubbling to HistoryStatsModal', () => {
			(globalThis as unknown as { window: { moment: typeof moment } }).window = { moment };
			const today = moment().format('YYYY-MM-DD');

			mockPlugin.historyManager = {
				getHistory: vi.fn(() => ({
					[today]: { focusMs: 1800000, slackMs: 0, addedWords: 400 }
				})),
				getWordRevision: vi.fn(() => 7)
			};

			const miniChartEl = new MockElement('wn-mini-chart-container');
			const historyModalSpy = vi.spyOn(HistoryStatsModal.prototype, 'open').mockImplementation(() => {});
			const dailyModalSpy = vi.spyOn(DailyStatsModal.prototype, 'open').mockImplementation(() => {});
			miniChartEl.onclick = () => {
				new HistoryStatsModal(mockLeaf as never, mockPlugin).open();
			};

			view.miniChartEl = miniChartEl as unknown as HTMLElement;
			view.efficiencySummaryEl = new MockElement('wn-mini-efficiency-summary') as unknown as HTMLElement;
			view.renderMiniChart(true);

			const cols = miniChartEl.children;
			expect(cols).toHaveLength(7);
			const todayCol = cols[6];
			expect(todayCol.hasClass('wn-daily-stats-trigger')).toBe(true);
			expect(todayCol.getAttribute('role')).toBe('button');
			expect(todayCol.getAttribute('tabindex')).toBe('0');
			expect(todayCol.children[0]?.hasClass('wn-mini-chart-bar-track')).toBe(true);
			expect(todayCol.children[0]?.children[0]?.hasClass('wn-mini-chart-bar')).toBe(true);
			expect(todayCol.children[0]?.children[0]?.getAttribute('title')).toBeNull();

			const stopProp = vi.fn();
			todayCol.dispatchEvent('click', { stopPropagation: stopProp });
			expect(stopProp).toHaveBeenCalledOnce();
			expect(dailyModalSpy).toHaveBeenCalledTimes(1);
			expect(historyModalSpy).not.toHaveBeenCalled();

			const enterEvt = { key: 'Enter', preventDefault: vi.fn(), stopPropagation: vi.fn() };
			todayCol.dispatchEvent('keydown', enterEvt);
			expect(enterEvt.preventDefault).toHaveBeenCalledOnce();
			expect(enterEvt.stopPropagation).toHaveBeenCalledOnce();
			expect(dailyModalSpy).toHaveBeenCalledTimes(2);

			historyModalSpy.mockRestore();
			dailyModalSpy.mockRestore();
		});
	});

	describe('ImmersiveChapterStatusView (chapter-only mode)', () => {
		const createImmersiveView = (app: import('obsidian').App, plugin: WritingStatusViewPlugin) => {
			if (typeof (globalThis.window as unknown as { setTimeout?: unknown })?.setTimeout !== 'function') {
				Object.assign(globalThis.window, {
					setTimeout: globalThis.setTimeout.bind(globalThis),
					clearTimeout: globalThis.clearTimeout.bind(globalThis)
				});
			}
			const leaf = new WorkspaceLeaf();
			const immersiveView = new ImmersiveChapterStatusView(leaf as unknown as import('obsidian').WorkspaceLeaf, plugin);
			const rootEl = new MockElement('view-container');
			const headerEl = new MockElement('view-header');
			const contentEl = new MockElement('view-content');
			const origCreateDiv = contentEl.createDiv.bind(contentEl);
			contentEl.createDiv = (...args: Parameters<MockElement['createDiv']>) => {
				const el = origCreateDiv(...args);
				el.hide = function () { (this as unknown as { hidden: boolean }).hidden = true; return this; };
				el.show = function () { (this as unknown as { hidden: boolean }).hidden = false; return this; };
				return el;
			};
			rootEl.children = [headerEl, contentEl];
			Object.assign(immersiveView, { app, containerEl: rootEl });
			(immersiveView as unknown as { registerDataEvents(): void }).registerDataEvents();
			return immersiveView;
		};

		it('renders only the shared chapter status card and skips stats/tasks/timer/chart work', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const chapter1 = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});

			const env = createTestEnvironment([novelA, infoFileA, chapter1], { disableSynthesizedNovelInfo: true });
			const mainLeaf = {
				view: {
					getViewType: () => 'markdown',
					file: chapter1
				}
			} as unknown as import('obsidian').WorkspaceLeaf;

			const immersivePlugin: WritingStatusViewPlugin = {
				...mockPlugin,
				immersiveModeManager: {
					isMobileDataIsolationActive: () => false,
					getDataScopedMainFile: () => null,
					getMainEditorLeaf: vi.fn(() => mainLeaf)
				}
			};

			const immersiveView = createImmersiveView(env.app, immersivePlugin);

			expect(immersiveView.getViewType()).toBe(VIEW_TYPES.IMMERSIVE_CHAPTER_STATUS);
			expect(immersiveView.getDisplayText()).toBe(t('view.immersive-chapter-status'));
			expect(immersiveView.getIcon()).toBe('file-check');

			await immersiveView.onOpen();
			await new Promise(resolve => setTimeout(resolve, 0));

			const container = immersiveView.containerEl.children[1] as unknown as MockElement;
			const cards = container.children.filter(c => c.className?.includes('wn-status-card'));
			expect(cards).toHaveLength(1);
			expect(immersiveView.workNameEl).toBeUndefined();
			expect(immersiveView.miniChartEl).toBeUndefined();

			expect(immersivePlugin.statisticsManager.getCoreStats).not.toHaveBeenCalled();
			expect(mockTaskManager.reconcileTasks).not.toHaveBeenCalled();
			expect(mockTaskManager.loadEntries).not.toHaveBeenCalled();

			immersiveView.updateTimer();
			immersiveView.renderMiniChart(true);
			expect(immersivePlugin.statisticsManager.getSessionSpeed).not.toHaveBeenCalled();

			await immersiveView.onClose();
		});

		it('always targets main editor chapter (including valid unmarked chapters) and ignores active reference or fallback', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const mainChapter = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const refFile = Object.assign(new TFile('设定集.md', '作品B/设定集.md'), {
				basename: '设定集',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: Object.assign(new TFolder(), { name: '作品B', path: '作品B' })
			});
			const unmarkedFolder = Object.assign(new TFolder(), { name: '随笔', path: '随笔' });
			const unmarkedChapter = Object.assign(new TFile('第2章.md', '随笔/第2章.md'), {
				basename: '第2章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: unmarkedFolder
			});

			const env = createTestEnvironment([novelA, infoFileA, mainChapter, refFile, unmarkedFolder, unmarkedChapter], { disableSynthesizedNovelInfo: true });
			const frontmatterByPath: Record<string, Record<string, unknown>> = {
				[mainChapter.path]: { status: 'draft', synopsis: '主章简介' },
				[refFile.path]: { status: 'completed', synopsis: '参考文档简介' }
			};
			vi.mocked(env.app.metadataCache.getFileCache).mockImplementation((file: import('obsidian').TFile) => ({
				frontmatter: frontmatterByPath[file.path] ?? {}
			}));

			let currentMainFile: import('obsidian').TFile | null = mainChapter as unknown as import('obsidian').TFile;
			let currentMainLeaf: import('obsidian').WorkspaceLeaf | null = {
				view: { getViewType: () => 'markdown', file: currentMainFile }
			} as unknown as import('obsidian').WorkspaceLeaf;

			const immersivePlugin: WritingStatusViewPlugin = {
				...mockPlugin,
				immersiveModeManager: {
					isMobileDataIsolationActive: () => false,
					getDataScopedMainFile: () => null,
					getMainEditorLeaf: vi.fn(() => currentMainLeaf)
				}
			};

			const immersiveView = createImmersiveView(env.app, immersivePlugin);
			await immersiveView.onOpen();

			// Focus is on reference file or auxiliary panel, NOT main chapter
			env.setActiveMarkdown(refFile);
			await immersiveView.updateData(true);
			expect(immersiveView.chapterStatusCardEl.hidden).toBe(false);
			expect(immersiveView.chapterTitleEl.textContent).toBe('第1章');
			expect((immersiveView.chapterSubInfoEl as unknown as MockElement).querySelector('.wn-chapter-synopsis-text')?.textContent).toBe('主章简介');

			// Focus moves to auxiliary panel (no active markdown), still follows main
			env.setActiveSidebar(VIEW_TYPES.IMMERSIVE_CHAPTER_STATUS);
			await immersiveView.updateData(true);
			expect(immersiveView.chapterTitleEl.textContent).toBe('第1章');

			// Switch main to valid unmarked chapter
			currentMainFile = unmarkedChapter as unknown as import('obsidian').TFile;
			currentMainLeaf = {
				view: { getViewType: () => 'markdown', file: currentMainFile }
			} as unknown as import('obsidian').WorkspaceLeaf;
			await immersiveView.updateData(true);
			expect(immersiveView.chapterStatusCardEl.hidden).toBe(false);
			expect(immersiveView.chapterTitleEl.textContent).toBe('第2章');

			// No valid main chapter -> hides card even if reference file is active
			currentMainFile = null;
			currentMainLeaf = null;
			env.setActiveMarkdown(refFile);
			await immersiveView.updateData(true);
			expect(immersiveView.chapterStatusCardEl.hidden).toBe(true);

			await immersiveView.onClose();
		});

		it('refreshes on metadata/vault changes without workNameEl, mutates status via writingJourneyService, and suppresses stale async reads or closed timers', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const chapter1 = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const chapter2 = Object.assign(new TFile('第2章.md', '作品A/第2章.md'), {
				basename: '第2章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const timelineFile = Object.assign(new TFile('时间线.md', '作品A/时间线.md'), {
				basename: '时间线',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});

			const env = createTestEnvironment([novelA, infoFileA, chapter1, chapter2, timelineFile], { disableSynthesizedNovelInfo: true });
			const frontmatterByPath: Record<string, Record<string, unknown>> = {
				[chapter1.path]: { status: 'draft', synopsis: '初始简介' }
			};
			vi.mocked(env.app.metadataCache.getFileCache).mockImplementation((file: import('obsidian').TFile) => ({
				frontmatter: frontmatterByPath[file.path] ?? {}
			}));

			let currentMainFile: import('obsidian').TFile = chapter1 as unknown as import('obsidian').TFile;
			const changeChapterStatus = vi.fn().mockResolvedValue({ success: true, changed: true });

			const immersivePlugin: WritingStatusViewPlugin = {
				...mockPlugin,
				timelineManager: {
					findTimelineFile: vi.fn((folder: string) => folder === '作品A' ? (timelineFile as unknown as import('obsidian').TFile) : null),
					parseEntries: vi.fn(() => []),
					getTimelineNodesForChapter: vi.fn((file: import('obsidian').TFile) =>
						file.path === chapter1.path
							? [{ time: '2024-01-01', items: [{ description: '第1章事件', origin: '原文', chapter: '[[第1章]]' }], entry: { time: 'Day 1', description: '', chapter: '', rawBlock: '' } }]
							: []
					)
				},
				writingJourneyService: { changeChapterStatus },
				immersiveModeManager: {
					isMobileDataIsolationActive: () => false,
					getDataScopedMainFile: () => null,
					getMainEditorLeaf: vi.fn(() => ({ view: { getViewType: () => 'markdown', file: currentMainFile } }) as unknown as import('obsidian').WorkspaceLeaf)
				}
			};

			const immersiveView = createImmersiveView(env.app, immersivePlugin);
			await immersiveView.onOpen();
			await immersiveView.setState({}, { history: false });

			// Status badge uses writingJourneyService.changeChapterStatus
			const menuItems: Array<{ setTitle: (t: string) => unknown; setChecked: (c: boolean) => unknown; onClick: (cb: () => Promise<void>) => unknown }> = [];
			const addItemSpy = vi.spyOn(Menu.prototype, 'addItem').mockImplementation((cb) => {
				const item = {
					setTitle: vi.fn().mockReturnThis(),
					setChecked: vi.fn().mockReturnThis(),
					onClick: vi.fn((handler: () => Promise<void>) => {
						menuItems.push({ ...item, onClick: handler } as never);
						return item;
					})
				};
				cb(item as never);
				return Menu.prototype;
			});

			(immersiveView.chapterStatusBadgeEl as unknown as MockElement).dispatchEvent('click', { stopPropagation: vi.fn(), clientX: 10 });
			expect(menuItems.length).toBeGreaterThan(1);
			await (menuItems[1].onClick as unknown as () => Promise<void>)();
			expect(changeChapterStatus).toHaveBeenCalledWith(expect.objectContaining({
				file: chapter1,
				bookPath: '作品A'
			}));
			addItemSpy.mockRestore();

			// Metadata change refreshes without workNameEl
			frontmatterByPath[chapter1.path] = { status: 'completed', synopsis: '更新简介' };
			chapter1.stat.mtime = 2000;
			env.triggerMetadataEvent?.('changed', chapter1 as unknown as import('obsidian').TFile);
			await new Promise(resolve => setTimeout(resolve, 150));
			expect((immersiveView.chapterSubInfoEl as unknown as MockElement).querySelector('.wn-chapter-synopsis-text')?.textContent).toBe('更新简介');

			// Async stale read suppression when switching main chapter
			timelineFile.stat.mtime = 3000;
			let readCount = 0;
			const delayed = env.setDelayedCachedRead((file) => {
				readCount++;
				return readCount === 1 && file.path === timelineFile.path;
			});
			const p1 = immersiveView.updateData(true);
			await vi.waitFor(() => expect(env.app.vault.cachedRead).toHaveBeenCalledWith(timelineFile));
			currentMainFile = chapter2 as unknown as import('obsidian').TFile;
			await immersiveView.updateData(true);
			delayed.resolve('## 2024-01-01\n- 第1章事件 [[第1章]]');
			await p1;
			expect(immersiveView.chapterTitleEl.textContent).toBe('第2章');

			// Close cancels pending debounce timer
			void immersiveView.updateData(false);
			await immersiveView.onClose();
			expect((immersiveView as unknown as { updateDebounceTimer: number | null }).updateDebounceTimer).toBeNull();
		});

		it('uses single setTooltip (no HTML title), preserves accessible name, and opens menu via showAtPosition with ownerDocument on Enter/Space', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const chapter1 = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});

			const env = createTestEnvironment([novelA, infoFileA, chapter1], { disableSynthesizedNovelInfo: true });
			vi.mocked(env.app.metadataCache.getFileCache).mockImplementation((file: import('obsidian').TFile) => ({
				frontmatter: file.path === chapter1.path ? { status: 'draft' } : {}
			}));

			const changeChapterStatus = vi.fn().mockResolvedValue({ success: true, changed: true });
			const mainLeaf = {
				view: { getViewType: () => 'markdown', file: chapter1 }
			} as unknown as import('obsidian').WorkspaceLeaf;

			const immersivePlugin: WritingStatusViewPlugin = {
				...mockPlugin,
				writingJourneyService: { changeChapterStatus },
				immersiveModeManager: {
					isMobileDataIsolationActive: () => false,
					getDataScopedMainFile: () => null,
					getMainEditorLeaf: vi.fn(() => mainLeaf)
				}
			};

			const immersiveView = createImmersiveView(env.app, immersivePlugin);
			await immersiveView.onOpen();
			await immersiveView.updateData(true);

			const badge = immersiveView.chapterStatusBadgeEl as unknown as MockElement & {
				title?: string;
				getBoundingClientRect?: () => { left: number; bottom: number };
				ownerDocument?: Document;
			};

			// Single tooltip mechanism: no HTML title, accessible role/tabindex/aria-label preserved
			expect(badge.title).toBeUndefined();
			expect(badge.getAttribute('title')).toBeNull();
			expect(badge.getAttribute('role')).toBe('button');
			expect(badge.getAttribute('tabindex')).toBe('0');
			const ariaLabel = badge.getAttribute('aria-label');
			expect(ariaLabel).toContain(t('corkboard.click-to-change-status'));
			expect(ariaLabel).toContain('草稿');

			const fakeDoc = { nodeType: 9 } as unknown as Document;
			badge.ownerDocument = fakeDoc;
			badge.getBoundingClientRect = () => ({ left: 120, bottom: 240 });

			const menuItems: Array<{ onClick: () => Promise<void> }> = [];
			const addItemSpy = vi.spyOn(Menu.prototype, 'addItem').mockImplementation((cb) => {
				const item = {
					setTitle: vi.fn().mockReturnThis(),
					setChecked: vi.fn().mockReturnThis(),
					onClick: vi.fn((handler: () => Promise<void>) => {
						menuItems.push({ onClick: handler });
						return item;
					})
				};
				cb(item as never);
				return Menu.prototype;
			});
			const showAtPosSpy = vi.spyOn(Menu.prototype, 'showAtPosition');
			const showAtMouseSpy = vi.spyOn(Menu.prototype, 'showAtMouseEvent');

			// Enter opens menu at badge position with ownerDocument
			const enterPrevent = vi.fn();
			const enterStop = vi.fn();
			badge.dispatchEvent('keydown', { key: 'Enter', preventDefault: enterPrevent, stopPropagation: enterStop });
			expect(enterPrevent).toHaveBeenCalledOnce();
			expect(enterStop).toHaveBeenCalledOnce();
			expect(showAtPosSpy).toHaveBeenCalledWith({ x: 120, y: 240 }, fakeDoc);
			expect(showAtMouseSpy).not.toHaveBeenCalled();

			// Selecting menu item mutates current chapter status
			await menuItems[1].onClick();
			expect(changeChapterStatus).toHaveBeenCalledWith(expect.objectContaining({
				file: chapter1,
				bookPath: '作品A'
			}));

			// Space also opens menu via showAtPosition
			showAtPosSpy.mockClear();
			const spacePrevent = vi.fn();
			const spaceStop = vi.fn();
			badge.dispatchEvent('keydown', { key: ' ', preventDefault: spacePrevent, stopPropagation: spaceStop });
			expect(spacePrevent).toHaveBeenCalledOnce();
			expect(spaceStop).toHaveBeenCalledOnce();
			expect(showAtPosSpy).toHaveBeenCalledWith({ x: 120, y: 240 }, fakeDoc);

			// Pointer click still uses showAtMouseEvent
			const mouseEvt = { stopPropagation: vi.fn(), clientX: 50, clientY: 60 };
			badge.dispatchEvent('click', mouseEvt);
			expect(showAtMouseSpy).toHaveBeenCalledWith(mouseEvt);

			addItemSpy.mockRestore();
			showAtPosSpy.mockRestore();
			showAtMouseSpy.mockRestore();
			await immersiveView.onClose();
		});

		it('hides chapter card and shows empty state when mainLeaf is null or non-markdown even if saved/reference files exist', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const savedChapter = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});
			const refFile = Object.assign(new TFile('设定.md', '作品A/设定.md'), {
				basename: '设定',
				extension: 'md',
				stat: { mtime: 1000 },
				parent: novelA
			});

			const env = createTestEnvironment([novelA, infoFileA, savedChapter, refFile], { disableSynthesizedNovelInfo: true });
			env.setActiveMarkdown(refFile);

			let currentMainLeaf: import('obsidian').WorkspaceLeaf | null = null;
			const immersivePlugin: WritingStatusViewPlugin = {
				...mockPlugin,
				immersiveModeManager: {
					isMobileDataIsolationActive: () => false,
					getDataScopedMainFile: () => null,
					getMainEditorLeaf: vi.fn(() => currentMainLeaf),
					// Simulate stale savedActiveFile returned by manager if anyone wrongly called getMainEditorFile
					getMainEditorFile: vi.fn(() => savedChapter as unknown as import('obsidian').TFile)
				} as unknown as WritingStatusViewPlugin['immersiveModeManager']
			};

			const immersiveView = createImmersiveView(env.app, immersivePlugin);
			await immersiveView.onOpen();
			await immersiveView.updateData(true);

			// mainLeaf === null -> must hide card and show empty state, never fall back to getMainEditorFile or active reference
			expect(immersiveView.chapterStatusCardEl.hidden).toBe(true);
			expect((immersiveView as unknown as { chapterEmptyStateEl: MockElement & { hidden: boolean } }).chapterEmptyStateEl.hidden).toBe(false);

			// Non-markdown mainLeaf -> must also hide card and show empty state
			currentMainLeaf = {
				view: { getViewType: () => 'canvas', file: savedChapter }
			} as unknown as import('obsidian').WorkspaceLeaf;
			await immersiveView.updateData(true);
			expect(immersiveView.chapterStatusCardEl.hidden).toBe(true);
			expect((immersiveView as unknown as { chapterEmptyStateEl: MockElement & { hidden: boolean } }).chapterEmptyStateEl.hidden).toBe(false);

			await immersiveView.onClose();
		});

		it('reuses chapter association across chapter mtime and metadata updates while invalidating on source, replacement, character cache, or error', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const fFile = Object.assign(new TFile('伏笔.md', '作品A/伏笔.md'), {
				basename: '伏笔',
				extension: 'md',
				stat: { mtime: 100, size: 50 },
				parent: novelA
			});
			const tlFile = Object.assign(new TFile('时间线.md', '作品A/时间线.md'), {
				basename: '时间线',
				extension: 'md',
				stat: { mtime: 100, size: 50 },
				parent: novelA
			});
			let chapter = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000, size: 100 },
				parent: novelA,
				frontmatter: { status: 'writing', synopsis: '初始摘要', lore: ['角色甲'] }
			});

			const env = createTestEnvironment([novelA, infoFileA, fFile, tlFile, chapter], { disableSynthesizedNovelInfo: true });
			const mainLeaf = { view: { getViewType: () => 'markdown', file: chapter } } as unknown as import('obsidian').WorkspaceLeaf;

			const cachedReadSpy = env.app.vault.cachedRead as ReturnType<typeof vi.fn>;
			cachedReadSpy.mockImplementation(async (f: TFile) => {
				if (f.path === fFile.path) return 'fs-content';
				if (f.path === tlFile.path) return 'tl-content';
				return '';
			});

			const parseForeshadowing = vi.fn((): ParsedForeshadowingEntry[] => [{
				sourceFile: '第1章',
				createdAt: 'Day 1',
				description: '伏笔A',
				status: ForeshadowingStatus.Pending,
				tags: [],
				contents: [{ source: '第1章', time: 'Day 1', text: '原文A' }],
				rawBlock: ''
			}]);
			const parseTimeline = vi.fn(() => [{ time: 'Day 1', type: '事件', description: '事件A', chapter: '第1章', rawBlock: '', items: [{ description: '事件A', chapter: '第1章', origin: '原文TL' }] }]);
			const getTimelineNodesForChapter = vi.fn(() => [{
				time: 'Day 1',
				type: '事件',
				entry: { time: 'Day 1', type: '事件', description: '事件A', chapter: '第1章', rawBlock: '' },
				items: [{ description: '事件A', chapter: '第1章', origin: '原文TL' }]
			}]);
			const createRefIndexSpy = vi.spyOn(ChapterSorter, 'createReferenceIndex');

			let charCacheVersion = 1;
			const immersivePlugin: WritingStatusViewPlugin = {
				...mockPlugin,
				cacheManager: {
					...mockPlugin.cacheManager,
					isEligibleForWordCount: vi.fn(() => true)
				},
				getVaultMarkdownFiles: vi.fn(() => [chapter]),
				getTrackedMarkdownFiles: vi.fn(() => [chapter]),
				foreshadowingManager: {
					findForeshadowingFile: vi.fn(() => fFile as unknown as import('obsidian').TFile),
					parseEntries: parseForeshadowing
				} as unknown as WritingStatusViewPlugin['foreshadowingManager'],
				timelineManager: {
					findTimelineFile: vi.fn(() => tlFile as unknown as import('obsidian').TFile),
					parseEntries: parseTimeline,
					getTimelineNodesForChapter
				} as unknown as WritingStatusViewPlugin['timelineManager'],
				characterManager: {
					...mockPlugin.characterManager,
					get cacheVersion() { return charCacheVersion; }
				} as unknown as WritingStatusViewPlugin['characterManager'],
				immersiveModeManager: {
					isMobileDataIsolationActive: () => false,
					getDataScopedMainFile: () => null,
					getMainEditorLeaf: vi.fn(() => mainLeaf),
					getMainEditorFile: vi.fn(() => chapter as unknown as import('obsidian').TFile)
				} as unknown as WritingStatusViewPlugin['immersiveModeManager']
			};

			const immersiveView = createImmersiveView(env.app, immersivePlugin);
			await immersiveView.onOpen();
			await immersiveView.updateData(true);
			cachedReadSpy.mockClear();
			parseForeshadowing.mockClear();
			parseTimeline.mockClear();
			createRefIndexSpy.mockClear();

			// 20 chapter-only updates changing chapter mtime while sources remain fixed
			for (let i = 0; i < 20; i++) {
				chapter.stat.mtime = 1001 + i;
				await immersiveView.updateData(true);
			}

			expect(cachedReadSpy).toHaveBeenCalledTimes(0);
			expect(parseForeshadowing).toHaveBeenCalledTimes(0);
			expect(parseTimeline).toHaveBeenCalledTimes(0);
			expect(createRefIndexSpy).toHaveBeenCalledTimes(0);

			// Status / synopsis / lore frontmatter updates refresh UI without re-reading or re-parsing sources
			(chapter as unknown as { frontmatter: Record<string, unknown> }).frontmatter = {
				status: 'completed',
				synopsis: '更新摘要',
				lore: ['角色乙']
			};
			await immersiveView.updateData(true);

			expect(cachedReadSpy).toHaveBeenCalledTimes(0);
			expect(parseForeshadowing).toHaveBeenCalledTimes(0);
			expect(parseTimeline).toHaveBeenCalledTimes(0);
			expect(createRefIndexSpy).toHaveBeenCalledTimes(0);
			expect((immersiveView.chapterStatusCardEl as unknown as MockElement).querySelector('.wn-chapter-synopsis-text')?.textContent).toBe('更新摘要');
			expect((immersiveView.chapterStatusCardEl as unknown as MockElement).querySelector('.wn-badge-lore')?.textContent).toBe('角色乙');

			// Alias changes can redirect chapter references without modifying either source file.
			Object.assign((chapter as unknown as { frontmatter: Record<string, unknown> }).frontmatter, { aliases: ['Alternate chapter'] });
			await immersiveView.updateData(true);
			expect(cachedReadSpy).toHaveBeenCalledTimes(2);
			const sibling = Object.assign(new TFile('第2章.md', '作品A/第2章.md'), { parent: novelA, extension: 'md' });
			env.vaultFiles.set(sibling.path, sibling);
			env.triggerMetadataEvent?.('changed', sibling);
			await immersiveView.updateData(true);
			expect(cachedReadSpy).toHaveBeenCalledTimes(4);
			cachedReadSpy.mockClear();
			parseForeshadowing.mockClear();
			parseTimeline.mockClear();

			// Source mtime change invalidates and re-reads only when source changes
			fFile.stat.mtime = 200;
			await immersiveView.updateData(true);
			expect(cachedReadSpy).toHaveBeenCalledTimes(2);
			expect(parseForeshadowing).toHaveBeenCalledTimes(1);

			// characterManager cacheVersion change invalidates timeline/association
			charCacheVersion = 2;
			await immersiveView.updateData(true);
			expect(cachedReadSpy).toHaveBeenCalledTimes(4);

			// Same-path chapter file replacement invalidates association
			const replacementChapter = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1020, size: 100 },
				parent: novelA,
				frontmatter: { status: 'completed', synopsis: '更新摘要', lore: ['角色乙'] }
			});
			chapter = replacementChapter;
			env.vaultFiles.set(replacementChapter.path, replacementChapter);
			(mainLeaf.view as unknown as { file: TFile }).file = replacementChapter;
			await immersiveView.updateData(true);
			expect(cachedReadSpy).toHaveBeenCalledTimes(6);

			// Read error must NOT cache failed association, allowing retry
			fFile.stat.mtime = 300;
			cachedReadSpy.mockRejectedValueOnce(new Error('transient read error'));
			await immersiveView.updateData(true);
			expect(cachedReadSpy).toHaveBeenCalledTimes(8);
			await immersiveView.updateData(true);
			expect(cachedReadSpy).toHaveBeenCalledTimes(10);

			createRefIndexSpy.mockRestore();
			await immersiveView.onClose();
		});

		it('opens ForeshadowingRecoveryModal with current chapter and selected editor text when clicking an expected recovery reminder', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const fFile = Object.assign(new TFile('伏笔.md', '作品A/伏笔.md'), {
				basename: '伏笔',
				extension: 'md',
				stat: { mtime: 100, size: 50 },
				parent: novelA
			});
			const chapter = Object.assign(new TFile('第10章.md', '作品A/第10章.md'), {
				basename: '第10章',
				extension: 'md',
				stat: { mtime: 1000, size: 100 },
				parent: novelA,
				frontmatter: { status: 'writing' }
			});

			const env = createTestEnvironment([novelA, infoFileA, fFile, chapter], { disableSynthesizedNovelInfo: true });
			const mainLeaf = {
				view: {
					getViewType: () => 'markdown',
					file: chapter,
					editor: { getSelection: () => '  主角终于取出尘封的青铜钥匙  ' }
				}
			} as unknown as import('obsidian').WorkspaceLeaf;
			(env.app.workspace.getActiveViewOfType as ReturnType<typeof vi.fn>).mockReturnValue(mainLeaf.view);
			(env.app.vault.cachedRead as ReturnType<typeof vi.fn>).mockResolvedValue('fs-content');

			const markAsRecovered = vi.fn().mockResolvedValue(true);
			const markAsPartiallyRecovered = vi.fn().mockResolvedValue(true);
			const smartLocateSpy = vi.spyOn(LeafUtils, 'smartLocateAndHighlight').mockResolvedValue(false);

			let capturedModal: ForeshadowingRecoveryModal | null = null;
			const openSpy = vi.spyOn(ForeshadowingRecoveryModal.prototype, 'open').mockImplementation(function (this: ForeshadowingRecoveryModal) {
				capturedModal = this;
				(this as unknown as { contentEl: MockElement }).contentEl = new MockElement('modal-content');
				this.onOpen();
			});

			const immersivePlugin: WritingStatusViewPlugin = {
				...mockPlugin,
				cacheManager: {
					...mockPlugin.cacheManager,
					isEligibleForWordCount: vi.fn(() => true)
				},
				getVaultMarkdownFiles: vi.fn(() => [chapter]),
				getTrackedMarkdownFiles: vi.fn(() => [chapter]),
				foreshadowingManager: {
					findForeshadowingFile: vi.fn(() => fFile as unknown as import('obsidian').TFile),
					parseEntries: vi.fn((): ParsedForeshadowingEntry[] => [{
						sourceFile: '第1章',
						createdAt: '2026-01-01',
						description: '青铜钥匙之谜',
						status: ForeshadowingStatus.Pending,
						tags: [],
						contents: [{ source: '第1章', time: '2026-01-01', text: '旧钥匙' }],
						expectedRecovery: { kind: 'chapter', startChapter: 10 },
						rawBlock: ''
					}]),
					markAsRecovered,
					markAsPartiallyRecovered
				} as unknown as WritingStatusViewPlugin['foreshadowingManager'],
				immersiveModeManager: {
					isMobileDataIsolationActive: () => false,
					getDataScopedMainFile: () => null,
					getMainEditorLeaf: vi.fn(() => mainLeaf),
					getMainEditorFile: vi.fn(() => chapter as unknown as import('obsidian').TFile)
				} as unknown as WritingStatusViewPlugin['immersiveModeManager']
			};

			const immersiveView = createImmersiveView(env.app, immersivePlugin);
			await immersiveView.onOpen();
			await immersiveView.updateData(true);

			const reminderItem = (immersiveView.chapterBadgesContainer as unknown as MockElement)
				.querySelector('.wn-chapter-expected-item')!;
			expect(reminderItem).not.toBeNull();
			expect(reminderItem.getAttribute('aria-label')).toBe(t('common.mark-recovered'));

			reminderItem.dispatchEvent('click', { stopPropagation: vi.fn(), preventDefault: vi.fn() });

			expect(smartLocateSpy).not.toHaveBeenCalled();
			expect(openSpy).toHaveBeenCalledTimes(1);
			expect(capturedModal).not.toBeNull();

			const modalInternals = capturedModal as unknown as {
				inputEl: MockElement;
				noteEl: MockElement;
				quoteEl: MockElement;
				submit: () => void;
			};
			expect(modalInternals.inputEl.value).toBe('第10章');
			expect(modalInternals.quoteEl.value).toBe('主角终于取出尘封的青铜钥匙');

			modalInternals.noteEl.value = '在密室中解开机关';
			modalInternals.submit();
			await Promise.resolve();
			await Promise.resolve();

			expect(markAsRecovered).toHaveBeenCalledWith(
				fFile,
				'青铜钥匙之谜',
				['第10章'],
				'在密室中解开机关',
				'主角终于取出尘封的青铜钥匙'
			);

			openSpy.mockRestore();
			smartLocateSpy.mockRestore();
			await immersiveView.onClose();
		});

		it('renders foreshadowing tags on status rows and colors timeline items consistently with timeline board', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const fFile = Object.assign(new TFile('伏笔.md', '作品A/伏笔.md'), {
				basename: '伏笔',
				extension: 'md',
				stat: { mtime: 100, size: 50 },
				parent: novelA
			});
			const tlFile = Object.assign(new TFile('时间线.md', '作品A/时间线.md'), {
				basename: '时间线',
				extension: 'md',
				stat: { mtime: 100, size: 50 },
				parent: novelA
			});
			const chapter = Object.assign(new TFile('第10章.md', '作品A/第10章.md'), {
				basename: '第10章',
				extension: 'md',
				stat: { mtime: 1000, size: 100 },
				parent: novelA,
				frontmatter: { status: 'writing' }
			});

			const env = createTestEnvironment([novelA, infoFileA, fFile, tlFile, chapter], { disableSynthesizedNovelInfo: true });
			const mainLeaf = { view: { getViewType: () => 'markdown', file: chapter } } as unknown as import('obsidian').WorkspaceLeaf;
			(env.app.vault.cachedRead as ReturnType<typeof vi.fn>).mockImplementation(async (f: TFile) => {
				if (f.path === fFile.path) return 'fs-content';
				if (f.path === tlFile.path) return 'tl-content';
				return '';
			});

			const parsedTimelineEntries = [
				{
					time: 'Day 1',
					type: '主线',
					description: '',
					chapter: '第10章',
					rawBlock: '',
					items: [
						{ description: '主线冲突爆发', chapter: '第10章', type: '主线' },
						{ description: '支线暗中推进', chapter: '第10章', type: '支线' },
						{ description: '普通背景记录', chapter: '第10章', type: '' }
					]
				}
			];

			const immersivePlugin: WritingStatusViewPlugin = {
				...mockPlugin,
				settings: {
					...mockPlugin.settings,
					timeline: { fileName: '时间线', defaultTypes: ['主线', '支线'] }
				},
				cacheManager: {
					...mockPlugin.cacheManager,
					isEligibleForWordCount: vi.fn(() => true)
				},
				getVaultMarkdownFiles: vi.fn(() => [chapter]),
				getTrackedMarkdownFiles: vi.fn(() => [chapter]),
				foreshadowingManager: {
					findForeshadowingFile: vi.fn(() => fFile as unknown as import('obsidian').TFile),
					parseEntries: vi.fn((): ParsedForeshadowingEntry[] => [
						{
							sourceFile: '第10章',
							createdAt: '2026-01-01',
							description: '密室暗格伏笔',
							status: ForeshadowingStatus.Pending,
							tags: ['悬疑', '道具'],
							contents: [{ source: '第10章', time: '2026-01-01', text: '墙砖微微松动' }],
							expectedRecovery: { kind: 'chapter', startChapter: 10 },
							rawBlock: ''
						}
					])
				} as unknown as WritingStatusViewPlugin['foreshadowingManager'],
				timelineManager: {
					findTimelineFile: vi.fn(() => tlFile as unknown as import('obsidian').TFile),
					parseEntries: vi.fn(() => parsedTimelineEntries),
					getTimelineNodesForChapter: vi.fn(() => [
						{
							time: 'Day 1',
							type: '主线',
							entry: parsedTimelineEntries[0],
							items: parsedTimelineEntries[0].items
						}
					])
				} as unknown as WritingStatusViewPlugin['timelineManager'],
				immersiveModeManager: {
					isMobileDataIsolationActive: () => false,
					getDataScopedMainFile: () => null,
					getMainEditorLeaf: vi.fn(() => mainLeaf)
				} as unknown as WritingStatusViewPlugin['immersiveModeManager']
			};

			const immersiveView = createImmersiveView(env.app, immersivePlugin);
			await immersiveView.onOpen();
			await immersiveView.updateData(true);

			const badgesContainer = immersiveView.chapterBadgesContainer as unknown as MockElement;
			const expectedHead = badgesContainer.querySelector('.wn-chapter-expected-item-head')!;
			const expectedTags = expectedHead.querySelectorAll('.wn-chapter-foreshadowing-tag-chip').map(el => el.textContent);
			expect(expectedTags).toEqual(['#悬疑', '#道具']);

			const fsHead = badgesContainer.querySelector('.wn-chapter-foreshadowing-item-head')!;
			const fsTags = fsHead.querySelectorAll('.wn-chapter-foreshadowing-tag-chip').map(el => el.textContent);
			expect(fsTags).toEqual(['#悬疑', '#道具']);

			const tlItems = badgesContainer.querySelectorAll('.wn-chapter-timeline-item');
			expect(tlItems).toHaveLength(3);

			const expectedMainColor = getTimelineTypeColor('主线', ['主线', '支线'], ['主线', '支线']);
			const expectedSubColor = getTimelineTypeColor('支线', ['主线', '支线'], ['主线', '支线']);

			expect(tlItems[0].hasClass('has-type-color')).toBe(true);
			expect(tlItems[0].style['--wn-timeline-type-color']).toBe(expectedMainColor);
			expect(tlItems[0].querySelector('.wn-chapter-timeline-item-type')?.textContent).toBe('主线');

			expect(tlItems[1].hasClass('has-type-color')).toBe(true);
			expect(tlItems[1].style['--wn-timeline-type-color']).toBe(expectedSubColor);
			expect(tlItems[1].querySelector('.wn-chapter-timeline-item-type')?.textContent).toBe('支线');

			expect(tlItems[2].hasClass('has-type-color')).toBe(false);
			expect(tlItems[2].querySelector('.wn-chapter-timeline-item-type')).toBeNull();

			await immersiveView.onClose();
		});

		it('retains saved inline synopsis across consecutive edits without switching chapters', async () => {
			const novelA = Object.assign(new TFolder(), { name: '作品A', path: '作品A' });
			const infoFileA = Object.assign(new TFile('作品信息.md', '作品A/作品信息.md'), { parent: novelA });
			const chapter = Object.assign(new TFile('第1章.md', '作品A/第1章.md'), {
				basename: '第1章',
				extension: 'md',
				stat: { mtime: 1000, size: 100 },
				parent: novelA,
				frontmatter: { status: 'writing' }
			});

			const env = createTestEnvironment([novelA, infoFileA, chapter], { disableSynthesizedNovelInfo: true });
			const processFrontMatter = vi.fn(async (file: import('obsidian').TFile, cb: (fm: Record<string, unknown>) => void) => {
				const fm = (file as unknown as { frontmatter: Record<string, unknown> }).frontmatter;
				cb(fm);
			});
			Object.assign(env.app, { fileManager: { processFrontMatter } });

			const mainLeaf = { view: { getViewType: () => 'markdown', file: chapter } } as unknown as import('obsidian').WorkspaceLeaf;
			const immersivePlugin: WritingStatusViewPlugin = {
				...mockPlugin,
				cacheManager: {
					...mockPlugin.cacheManager,
					isEligibleForWordCount: vi.fn(() => true)
				},
				getVaultMarkdownFiles: vi.fn(() => [chapter]),
				getTrackedMarkdownFiles: vi.fn(() => [chapter]),
				immersiveModeManager: {
					isMobileDataIsolationActive: () => false,
					getDataScopedMainFile: () => null,
					getMainEditorLeaf: vi.fn(() => mainLeaf)
				} as unknown as WritingStatusViewPlugin['immersiveModeManager']
			};

			const immersiveView = createImmersiveView(env.app, immersivePlugin);
			await immersiveView.onOpen();
			await immersiveView.updateData(true);

			const subInfo = immersiveView.chapterSubInfoEl as unknown as MockElement;
			const getSynopsisEl = () => subInfo.querySelector('.wn-chapter-synopsis-text')!;
			const getEditor = () => subInfo.querySelector('.wn-chapter-synopsis-editor');
			const clickEvent = { stopPropagation: vi.fn() };

			// 1. Start from empty synopsis, write and save
			expect(getSynopsisEl().hasClass('is-empty')).toBe(true);
			getSynopsisEl().dispatchEvent('click', clickEvent);
			const firstEditor = getEditor()!;
			expect(firstEditor.value).toBe('');
			firstEditor.value = '第一版摘要';
			firstEditor.dispatchEvent('blur');
			await new Promise(resolve => setTimeout(resolve, 0));

			expect(processFrontMatter).toHaveBeenCalledTimes(1);
			expect((chapter as unknown as { frontmatter: Record<string, unknown> }).frontmatter.synopsis).toBe('第一版摘要');
			expect(getSynopsisEl().textContent).toBe('第一版摘要');
			expect(getSynopsisEl().hasClass('is-empty')).toBe(false);

			// Metadata refresh hits early-return signature match without re-rendering synopsisEl
			await immersiveView.updateData(true);

			// 2. Re-open inline editor immediately: must show '第一版摘要', NOT blank
			getSynopsisEl().dispatchEvent('click', clickEvent);
			const secondEditor = getEditor()!;
			expect(secondEditor.value).toBe('第一版摘要');

			// Edit to a second value and save
			secondEditor.value = '第二版摘要';
			secondEditor.dispatchEvent('blur');
			await new Promise(resolve => setTimeout(resolve, 0));
			expect((chapter as unknown as { frontmatter: Record<string, unknown> }).frontmatter.synopsis).toBe('第二版摘要');

			// 3. Re-open again: must show '第二版摘要'; failed save rolls back both text and next-edit value
			const win = globalThis.window as unknown as { console?: Console };
			const prevWinConsole = win.console;
			win.console = console;
			const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				processFrontMatter.mockRejectedValueOnce(new Error('disk full'));
				getSynopsisEl().dispatchEvent('click', clickEvent);
				const thirdEditor = getEditor()!;
				expect(thirdEditor.value).toBe('第二版摘要');
				thirdEditor.value = '失败摘要';
				thirdEditor.dispatchEvent('blur');
				await new Promise(resolve => setTimeout(resolve, 0));
			} finally {
				consoleErrorSpy.mockRestore();
				win.console = prevWinConsole;
			}

			expect(getSynopsisEl().textContent).toBe('第二版摘要');
			getSynopsisEl().dispatchEvent('click', clickEvent);
			const fourthEditor = getEditor()!;
			expect(fourthEditor.value).toBe('第二版摘要');

			// 4. Clear synopsis to empty and save; next edit opens blank
			fourthEditor.value = '';
			fourthEditor.dispatchEvent('blur');
			await new Promise(resolve => setTimeout(resolve, 0));
			expect((chapter as unknown as { frontmatter: Record<string, unknown> }).frontmatter.synopsis).toBeUndefined();
			expect(getSynopsisEl().hasClass('is-empty')).toBe(true);

			getSynopsisEl().dispatchEvent('click', clickEvent);
			expect(getEditor()!.value).toBe('');

			await immersiveView.onClose();
		});
	});
});
