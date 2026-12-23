import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, WorkspaceLeaf } from 'obsidian';
import { HomepageManager } from '../src/services/HomepageManager';
import type { WebNovelAssistantPlugin } from '../src/types/plugin';

type ViewMode = 'source' | 'preview';

interface MockLeafController {
	leaf: WorkspaceLeaf;
	leafContent: {
		classList: {
			add: ReturnType<typeof vi.fn>;
			remove: ReturnType<typeof vi.fn>;
			contains: (cls: string) => boolean;
		};
	};
	getState: () => { mode: ViewMode; source?: boolean };
	setFile: (path: string | null) => void;
	setViewType: (viewType: string) => void;
	setModeState: (mode: ViewMode, source?: boolean) => void;
	setViewStateSpy: ReturnType<typeof vi.fn>;
}

const HOMEPAGE_PATH = '创作/创作主页.md';
const CHAPTER_1_PATH = '创作/作品A/第1章.md';
const CHAPTER_2_PATH = '创作/作品A/第2章.md';
const LORE_PATH = '创作/作品A/设定.md';

function createMockLeaf(initial: {
	viewType?: string;
	filePath?: string | null;
	mode?: ViewMode;
	source?: boolean;
}): MockLeafController {
	let viewType = initial.viewType ?? 'markdown';
	let filePath: string | null = initial.filePath ?? null;
	const state: Record<string, unknown> = {
		mode: initial.mode ?? 'source',
		...(initial.mode !== 'preview' ? { source: initial.source ?? false } : {}),
	};
	const classes = new Set<string>();
	const classList = {
		add: vi.fn((cls: string) => { classes.add(cls); }),
		remove: vi.fn((cls: string) => { classes.delete(cls); }),
		contains: (cls: string) => classes.has(cls),
	};
	const leafContent = { classList };
	const containerEl = {
		closest: vi.fn((selector: string) => (selector === '.workspace-leaf-content' ? leafContent : null)),
		classList,
	};

	const setViewStateSpy = vi.fn(async (viewState: { type?: string; state?: Record<string, unknown> }) => {
		if (viewState.type) viewType = viewState.type;
		if (viewState.state) {
			for (const key of Object.keys(state)) delete state[key];
			Object.assign(state, viewState.state);
		}
	});

	const leaf = {
		view: {
			getViewType: () => viewType,
			get file() {
				return filePath ? { path: filePath } : null;
			},
			containerEl,
			getState: () => ({ ...state }),
			getMode: () => state.mode,
			previewMode: null,
			get leaf() {
				return leaf;
			},
		},
		getViewState: () => ({ type: viewType, state: { ...state } }),
		setViewState: setViewStateSpy,
	} as unknown as WorkspaceLeaf;

	return {
		leaf,
		leafContent,
		getState: () => ({
			mode: state.mode as ViewMode,
			...(state.source !== undefined ? { source: Boolean(state.source) } : {}),
		}),
		setFile: (path: string | null) => { filePath = path; },
		setViewType: (nextType: string) => { viewType = nextType; },
		setModeState: (mode: ViewMode, source?: boolean) => {
			state.mode = mode;
			if (source !== undefined) state.source = source;
			else delete state.source;
		},
		setViewStateSpy,
	};
}

function createHarness(
	leaves: MockLeafController[],
	config: { defaultViewMode?: string; livePreview?: boolean } = {}
) {
	const getConfig = vi.fn((key: string) => {
		if (key === 'defaultViewMode') return config.defaultViewMode ?? 'source';
		if (key === 'livePreview') return config.livePreview ?? true;
		return undefined;
	});
	const app = {
		vault: {
			getConfig,
			getAbstractFileByPath: vi.fn(),
		},
		workspace: {
			iterateAllLeaves: vi.fn((cb: (leaf: WorkspaceLeaf) => void) => {
				for (const item of leaves) cb(item.leaf);
			}),
			getActiveViewOfType: vi.fn(() => leaves[0]?.leaf.view ?? null),
		},
	} as unknown as App;

	const plugin = {
		isUnloading: false,
		settings: {
			enableHomepage: true,
			homepagePath: HOMEPAGE_PATH,
			workspaceFolders: ['创作'],
		},
	} as unknown as WebNovelAssistantPlugin;

	const manager = new HomepageManager(app, plugin);
	const refreshSpy = vi.spyOn(manager, 'refreshHomepageViews').mockResolvedValue(undefined);

	return { app, plugin, manager, refreshSpy, getConfig };
}

describe('HomepageManager view mode enforcement', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal('window', {
			setTimeout: globalThis.setTimeout.bind(globalThis),
			clearTimeout: globalThis.clearTimeout.bind(globalThis),
		});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('restores Live Preview mode and removes homepage class on same-leaf file-open round-trip', () => {
		const ctrl = createMockLeaf({ filePath: CHAPTER_1_PATH, mode: 'source', source: false });
		const { manager, refreshSpy } = createHarness([ctrl]);

		// Seed initial chapter state
		manager.handleViewMode('layout-change');
		vi.advanceTimersByTime(60);
		expect(ctrl.getState()).toEqual({ mode: 'source', source: false });
		expect(ctrl.leafContent.classList.contains('is-webnovel-homepage')).toBe(false);

		// Navigate to homepage in same leaf via file-open
		ctrl.setFile(HOMEPAGE_PATH);
		manager.handleViewMode('file-open');
		vi.advanceTimersByTime(60);
		expect(ctrl.getState()).toEqual({ mode: 'preview' });
		expect(ctrl.leafContent.classList.contains('is-webnovel-homepage')).toBe(true);
		expect(refreshSpy).toHaveBeenCalledTimes(1);

		// Return to chapter in same leaf via file-open
		ctrl.setFile(CHAPTER_1_PATH);
		// Simulate Obsidian keeping preview mode from homepage
		ctrl.setModeState('preview');
		manager.handleViewMode('file-open');
		vi.advanceTimersByTime(60);
		expect(ctrl.getState()).toEqual({ mode: 'source', source: false });
		expect(ctrl.leafContent.classList.contains('is-webnovel-homepage')).toBe(false);
	});

	it('preserves Source Mode (source: true) on same-leaf round-trip', () => {
		const ctrl = createMockLeaf({ filePath: CHAPTER_1_PATH, mode: 'source', source: true });
		const { manager } = createHarness([ctrl]);

		manager.handleViewMode('layout-change');
		vi.advanceTimersByTime(60);

		ctrl.setFile(HOMEPAGE_PATH);
		manager.handleViewMode('file-open');
		vi.advanceTimersByTime(60);
		expect(ctrl.getState()).toEqual({ mode: 'preview' });

		ctrl.setFile(CHAPTER_1_PATH);
		ctrl.setModeState('preview');
		manager.handleViewMode('file-open');
		vi.advanceTimersByTime(60);
		expect(ctrl.getState()).toEqual({ mode: 'source', source: true });
	});

	it('keeps Reading Mode when returning to a file intentionally viewed in Reading Mode', () => {
		const ctrl = createMockLeaf({ filePath: LORE_PATH, mode: 'preview' });
		const { manager } = createHarness([ctrl]);

		manager.handleViewMode('layout-change');
		vi.advanceTimersByTime(60);

		ctrl.setFile(HOMEPAGE_PATH);
		manager.handleViewMode('file-open');
		vi.advanceTimersByTime(60);

		ctrl.setFile(LORE_PATH);
		ctrl.setModeState('preview');
		ctrl.setViewStateSpy.mockClear();
		manager.handleViewMode('file-open');
		vi.advanceTimersByTime(60);

		expect(ctrl.getState()).toEqual({ mode: 'preview' });
		expect(ctrl.setViewStateSpy).not.toHaveBeenCalled();
		expect(ctrl.leafContent.classList.contains('is-webnovel-homepage')).toBe(false);
	});

	it('falls back to vault defaultViewMode and livePreview when leaving homepage for an unseen file', () => {
		const ctrl = createMockLeaf({ filePath: HOMEPAGE_PATH, mode: 'preview' });
		const { manager, getConfig } = createHarness([ctrl], { defaultViewMode: 'source', livePreview: false });

		manager.handleViewMode('layout-change');
		vi.advanceTimersByTime(60);
		expect(ctrl.leafContent.classList.contains('is-webnovel-homepage')).toBe(true);

		ctrl.setFile(CHAPTER_2_PATH);
		ctrl.setModeState('preview');
		manager.handleViewMode('file-open');
		vi.advanceTimersByTime(60);

		expect(getConfig).toHaveBeenCalledWith('defaultViewMode');
		expect(getConfig).toHaveBeenCalledWith('livePreview');
		expect(ctrl.getState()).toEqual({ mode: 'source', source: true });
		expect(ctrl.leafContent.classList.contains('is-webnovel-homepage')).toBe(false);
	});

	it('clears homepage tracking and class when homepage leaf switches to a non-markdown view', () => {
		const ctrl = createMockLeaf({ filePath: HOMEPAGE_PATH, mode: 'preview' });
		const { manager } = createHarness([ctrl]);

		manager.handleViewMode('layout-change');
		vi.advanceTimersByTime(60);
		expect(ctrl.leafContent.classList.contains('is-webnovel-homepage')).toBe(true);

		ctrl.setViewType('webnovel-workbench');
		ctrl.setFile(null);
		manager.handleViewMode('layout-change');
		vi.advanceTimersByTime(60);
		expect(ctrl.leafContent.classList.contains('is-webnovel-homepage')).toBe(false);

		// Switching back to an unseen markdown file must not apply stale homepage restoration
		ctrl.setViewType('markdown');
		ctrl.setFile(CHAPTER_2_PATH);
		ctrl.setModeState('preview');
		ctrl.setViewStateSpy.mockClear();
		manager.handleViewMode('file-open');
		vi.advanceTimersByTime(60);
		expect(ctrl.setViewStateSpy).not.toHaveBeenCalled();
	});

	it('does not redundantly refresh homepage views on layout-change while already on homepage', () => {
		const ctrl = createMockLeaf({ filePath: HOMEPAGE_PATH, mode: 'preview' });
		const { manager, refreshSpy } = createHarness([ctrl]);

		manager.handleViewMode('layout-change');
		vi.advanceTimersByTime(60);
		expect(refreshSpy).toHaveBeenCalledTimes(1);

		refreshSpy.mockClear();
		manager.handleViewMode('layout-change');
		vi.advanceTimersByTime(60);
		expect(refreshSpy).not.toHaveBeenCalled();
	});

	it('cancels pending enforcement timer and clears tracked state on cleanup()', () => {
		const ctrl = createMockLeaf({ filePath: HOMEPAGE_PATH, mode: 'source', source: false });
		const { manager, refreshSpy } = createHarness([ctrl]);

		manager.handleViewMode('file-open');
		manager.cleanup();
		vi.advanceTimersByTime(120);

		expect(ctrl.setViewStateSpy).not.toHaveBeenCalled();
		expect(refreshSpy).not.toHaveBeenCalled();
	});
});
