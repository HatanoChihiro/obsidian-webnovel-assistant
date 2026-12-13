import type { App, WorkspaceLeaf } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { ForeshadowingView, type ForeshadowingViewPlugin } from '../src/ui/ForeshadowingView';
import { ForeshadowingEditModal } from '../src/ui/ForeshadowingEditModal';
import { ForeshadowingStatus, type ParsedForeshadowingEntry } from '../src/types/foreshadowing';
import { TouchDragPolyfill } from '../src/utils/TouchDragPolyfill';
import { MockElement } from './mocks/MockElement';

vi.mock('../src/utils/TouchDragPolyfill', () => ({
	TouchDragPolyfill: { register: vi.fn() }
}));

function setupMockContainer(view: ForeshadowingView, ownerWin?: unknown) {
	const container = new MockElement('workspace-leaf-content');
	const headerEl = new MockElement('view-header');
	const contentEl = new MockElement('view-content');
	container.children.push(headerEl, contentEl);
	headerEl.parentElement = container;
	contentEl.parentElement = container;
	if (ownerWin) {
		Object.assign(container, { ownerDocument: { defaultView: ownerWin } });
	}
	Object.assign(view, { containerEl: container });
	return { container, contentEl };
}

describe('ForeshadowingView', () => {
	it('runs the CreativeView touch cleanup when closed', async () => {
		const app = {
			workspace: {
				on: vi.fn(),
				getActiveFile: vi.fn().mockReturnValue(null),
				getLeavesOfType: vi.fn().mockReturnValue([]),
				getMostRecentLeaf: vi.fn().mockReturnValue(null)
			},
			vault: { on: vi.fn() }
		};
		const plugin = {
			settings: { foreshadowing: {}, workspaceFolders: [] },
			foreshadowingManager: {
				findForeshadowingFile: vi.fn(),
				parseEntries: vi.fn().mockReturnValue([])
			}
		} as unknown as ForeshadowingViewPlugin;
		const cleanup = vi.fn();
		vi.mocked(TouchDragPolyfill.register).mockReturnValue(cleanup);

		const view = new ForeshadowingView({ app } as unknown as WorkspaceLeaf, plugin);
		view.registerEvent = vi.fn();
		await view.onOpen();
		expect(TouchDragPolyfill.register).toHaveBeenCalledWith(view.containerEl);

		await view.onClose();
		expect(cleanup).toHaveBeenCalledTimes(1);
	});

	it('discards delayed entries when switching folder', async () => {
		let resolveA!: (content: string) => void;
		const readPromiseA = new Promise<string>((resolve) => { resolveA = resolve; });

		const app = {
			workspace: {
				on: vi.fn(),
				trigger: vi.fn(),
				getActiveFile: vi.fn().mockReturnValue(null),
				getLeavesOfType: vi.fn().mockReturnValue([]),
				getMostRecentLeaf: vi.fn().mockReturnValue(null)
			},
			vault: {
				on: vi.fn(),
				read: vi.fn().mockImplementation((file: { path: string }) => {
					if (file.path.includes('BookA')) return readPromiseA;
					return Promise.resolve('## 伏笔B\n');
				})
			},
			metadataCache: { getFileCache: vi.fn().mockReturnValue(null) }
		};

		const plugin = {
			settings: { foreshadowing: { fileName: '伏笔' }, workspaceFolders: [] },
			foreshadowingManager: {
				getForeshadowingFileByFolder: vi.fn().mockImplementation((f: string) => ({ path: `${f}/伏笔.md` })),
				parseEntries: vi.fn().mockImplementation((content: string) => {
					return [{
						description: content.trim(),
						status: 'pending',
						sourceFile: 'Chapter1',
						tags: [],
						contents: []
					}];
				})
			}
		} as unknown as ForeshadowingViewPlugin;

		const view = new ForeshadowingView({ app } as unknown as WorkspaceLeaf, plugin);
		setupMockContainer(view);
		view.registerEvent = vi.fn();
		view.currentFolder = 'BookA';

		const refreshA = view.refresh();

		// Switch to BookB and refresh completes
		view.currentFolder = 'BookB';
		await view.refresh();

		const contentEl = view.containerEl.children[1] as HTMLElement;
		expect(contentEl.querySelector('.wn-foreshadowing-view-folder')?.textContent).toBe('BookB');

		// Resolve delayed read for A
		resolveA('## 伏笔A\n');
		await refreshA;

		// Should not be overwritten with BookA
		expect(contentEl.querySelector('.wn-foreshadowing-view-folder')?.textContent).toBe('BookB');
	});

	it('discards pending read and does not render when closed', async () => {
		let resolveRead!: (content: string) => void;
		const app = {
			workspace: { on: vi.fn(), trigger: vi.fn() },
			vault: {
				on: vi.fn(),
				read: vi.fn().mockImplementation(() => new Promise<string>((res) => { resolveRead = res; }))
			},
			metadataCache: { getFileCache: vi.fn().mockReturnValue(null) }
		};
		const plugin = {
			settings: { foreshadowing: {}, workspaceFolders: [] },
			foreshadowingManager: {
				getForeshadowingFileByFolder: vi.fn().mockReturnValue({ path: '伏笔.md' }),
				parseEntries: vi.fn().mockReturnValue([{ description: 'F1', status: 'pending', sourceFile: 'Ch1', tags: [], contents: [] }])
			}
		} as unknown as ForeshadowingViewPlugin;

		const view = new ForeshadowingView({ app } as unknown as WorkspaceLeaf, plugin);
		setupMockContainer(view);
		view.registerEvent = vi.fn();
		view.currentFolder = 'BookA';

		const refreshPromise = view.refresh();
		await view.onClose();

		resolveRead('## 伏笔\n');
		await refreshPromise;

		const contentEl = view.containerEl.children[1] as HTMLElement;
		expect(contentEl.querySelectorAll('.wn-foreshadowing-entry-card')).toHaveLength(0);
	});

	it('cancels pending refresh timer on owner window when closed', async () => {
		const mockClearTimeout = vi.fn();
		const mockOwnerWin = {
			setTimeout: vi.fn().mockReturnValue(123),
			clearTimeout: mockClearTimeout
		};
		const app = {
			workspace: { on: vi.fn(), trigger: vi.fn() },
			vault: { on: vi.fn() },
			metadataCache: { getFileCache: vi.fn().mockReturnValue(null) }
		};
		const plugin = {
			settings: { foreshadowing: {}, workspaceFolders: [] },
			foreshadowingManager: {
				getForeshadowingFileByFolder: vi.fn().mockReturnValue(null),
				parseEntries: vi.fn().mockReturnValue([])
			}
		} as unknown as ForeshadowingViewPlugin;

		const view = new ForeshadowingView({ app } as unknown as WorkspaceLeaf, plugin);
		setupMockContainer(view, mockOwnerWin);
		(view as unknown as { schedulePendingRefresh: () => void }).schedulePendingRefresh();

		expect(mockOwnerWin.setTimeout).toHaveBeenCalled();
		await view.onClose();
		expect(mockClearTimeout).toHaveBeenCalledWith(123);
	});

	it('discards older read when switching A -> B -> A before older read completes', async () => {
		let resolveFirstA!: (content: string) => void;
		const firstReadPromise = new Promise<string>((resolve) => { resolveFirstA = resolve; });

		const app = {
			workspace: { on: vi.fn(), trigger: vi.fn() },
			vault: {
				on: vi.fn(),
				read: vi.fn().mockImplementation((file: { path: string }) => {
					if (file.path.includes('BookA_1')) return firstReadPromise;
					if (file.path.includes('BookB')) return Promise.resolve('## 伏笔B\n');
					return Promise.resolve('## 伏笔A_New\n');
				})
			},
			metadataCache: { getFileCache: vi.fn().mockReturnValue(null) }
		};

		let callCount = 0;
		const plugin = {
			settings: { foreshadowing: { fileName: '伏笔' }, workspaceFolders: [] },
			foreshadowingManager: {
				getForeshadowingFileByFolder: vi.fn().mockImplementation((f: string) => {
					if (f === 'BookA') {
						callCount++;
						return { path: callCount === 1 ? 'BookA_1/伏笔.md' : 'BookA_2/伏笔.md' };
					}
					return { path: `${f}/伏笔.md` };
				}),
				parseEntries: vi.fn().mockImplementation((content: string) => {
					return [{
						description: content.trim(),
						status: 'pending',
						sourceFile: 'Chapter1',
						tags: [],
						contents: []
					}];
				})
			}
		} as unknown as ForeshadowingViewPlugin;

		const view = new ForeshadowingView({ app } as unknown as WorkspaceLeaf, plugin);
		setupMockContainer(view);
		view.registerEvent = vi.fn();
		view.currentFolder = 'BookA';

		const firstRefresh = view.refresh();

		// Switch to B, then back to A
		view.currentFolder = 'BookB';
		await view.refresh();

		view.currentFolder = 'BookA';
		await view.refresh();

		const contentEl = view.containerEl.children[1] as HTMLElement;
		const descBefore = contentEl.querySelector('.wn-foreshadowing-entry-desc-text')?.textContent;
		expect(descBefore).toBe('## 伏笔A_New');

		// Resolve first read
		resolveFirstA('## 伏笔A_Old\n');
		await firstRefresh;

		// Stale read must NOT append or replace A_Old
		const allDescs = contentEl.querySelectorAll('.wn-foreshadowing-entry-desc-text');
		expect(allDescs).toHaveLength(1);
		expect(allDescs[0]?.textContent).toBe('## 伏笔A_New');
	});
	it('keeps action writes in their original work and ignores completion after A -> B -> A', async () => {
		let finishWrite!: (success: boolean) => void;
		const write = new Promise<boolean>(resolve => { finishWrite = resolve; });
		const owner = { setTimeout: vi.fn(), clearTimeout: vi.fn() };
		const app = { workspace: { trigger: vi.fn() }, vault: { read: vi.fn().mockResolvedValue('entry') } };
		const plugin = {
			settings: { foreshadowing: {}, workspaceFolders: [] },
			foreshadowingManager: {
				getForeshadowingFileByFolder: vi.fn((folder: string) => ({ path: folder + '/伏笔.md' })),
				parseEntries: vi.fn().mockReturnValue([{ description: 'entry', status: 'pending', sourceFile: '', tags: [], contents: [] }]),
				markAsDeprecated: vi.fn(() => write)
			}
		} as unknown as ForeshadowingViewPlugin;
		const view = new ForeshadowingView({ app } as unknown as WorkspaceLeaf, plugin);
		const { contentEl } = setupMockContainer(view, owner);
		view.currentFolder = 'A';
		await view.refresh();
		(contentEl.querySelector('.wn-foreshadowing-deprecate-btn') as unknown as MockElement).click();
		view.currentFolder = 'B';
		await view.refresh();
		view.currentFolder = 'A';
		await view.refresh();
		finishWrite(true);
		await write;
		await Promise.resolve();
		expect(plugin.foreshadowingManager.markAsDeprecated).toHaveBeenCalledWith({ path: 'A/伏笔.md' }, 'entry');
		expect(owner.setTimeout).not.toHaveBeenCalled();
	});

	it('ignores an old timer callback without losing the current owner-window timer', async () => {
		const callbacks: Array<() => void> = [];
		const owner = {
			setTimeout: vi.fn((callback: () => void) => { callbacks.push(callback); return callbacks.length; }),
			clearTimeout: vi.fn()
		};
		const view = new ForeshadowingView({ app: {} } as unknown as WorkspaceLeaf, {} as ForeshadowingViewPlugin);
		setupMockContainer(view, owner);
		const schedule = () => (view as unknown as { schedulePendingRefresh(): void }).schedulePendingRefresh();
		schedule();
		schedule();
		const refresh = vi.spyOn(view, 'refresh').mockResolvedValue(undefined);
		callbacks[0]();
		await view.onClose();
		expect(refresh).not.toHaveBeenCalled();
		expect(owner.clearTimeout.mock.calls.map(([id]) => id)).toEqual([1, 2]);
	});

	it('renders workbench-style search bar with important toggle and history, and filters by keyword, tags, and importance', async () => {
		const scheduledTimers: Array<{ id: number; fn: () => void; cleared: boolean }> = [];
		let nextTimerId = 1;
		const owner = {
			setTimeout: vi.fn((fn: () => void) => {
				const entry = { id: nextTimerId++, fn, cleared: false };
				scheduledTimers.push(entry);
				return entry.id;
			}),
			clearTimeout: vi.fn((id: number) => {
				const entry = scheduledTimers.find(t => t.id === id);
				if (entry) entry.cleared = true;
			}),
			requestAnimationFrame: vi.fn((cb: () => void) => { cb(); return 1; }),
			cancelAnimationFrame: vi.fn()
		};
		const app = {
			workspace: { on: vi.fn(), trigger: vi.fn() },
			vault: { read: vi.fn().mockResolvedValue('raw') },
			metadataCache: { getFileCache: vi.fn().mockReturnValue(null) }
		};
		const saveSettings = vi.fn().mockResolvedValue(undefined);
		const plugin = {
			settings: { foreshadowing: { fileName: '伏笔' }, workspaceFolders: [], workbenchSearchHistory: [] },
			saveSettings,
			foreshadowingManager: {
				getForeshadowingFileByFolder: vi.fn().mockReturnValue({ path: 'BookA/伏笔.md' }),
				parseEntries: vi.fn().mockReturnValue([
					{
						description: '地下室的铜钥匙',
						status: 'pending',
						important: true,
						sourceFile: '第1章',
						tags: ['道具'],
						contents: [{ text: '桌上放着一把生锈的铜钥匙', source: '第1章', time: '2026-01-01' }]
					},
					{
						description: '失踪的怀表',
						status: 'pending',
						important: false,
						sourceFile: '第2章',
						tags: ['道具'],
						contents: [{ text: '表盖内侧刻着缩写', source: '第2章', time: '2026-01-02' }]
					}
				])
			}
		} as unknown as ForeshadowingViewPlugin;

		const view = new ForeshadowingView({ app } as unknown as WorkspaceLeaf, plugin);
		const { contentEl } = setupMockContainer(view, owner);
		view.currentFolder = 'BookA';
		await view.refresh();

		expect(contentEl.querySelector('.wn-foreshadowing-view-search-bar')).not.toBeNull();
		const importantToggle = contentEl.querySelector('.wn-workbench-filter-important-toggle') as unknown as MockElement;
		expect(importantToggle).not.toBeNull();
		expect(contentEl.querySelectorAll('.wn-foreshadowing-entry-card')).toHaveLength(2);

		// Press Enter to pin a keyword tag chip, persist history, and filter
		const input = contentEl.querySelector('.wn-workbench-filter-input') as unknown as MockElement;
		input.value = '铜钥匙';
		input.dispatchEvent('keydown', { key: 'Enter', preventDefault: vi.fn() });
		const latestTimer = scheduledTimers[scheduledTimers.length - 1];
		expect(latestTimer?.cleared).toBe(false);
		latestTimer.fn();
		await Promise.resolve();
		await Promise.resolve();

		expect(contentEl.querySelectorAll('.wn-workbench-filter-tag')).toHaveLength(1);
		expect(contentEl.querySelectorAll('.wn-workbench-filter-history-item')).toHaveLength(1);
		expect(plugin.settings.workbenchSearchHistory).toEqual(['铜钥匙']);
		expect(saveSettings).toHaveBeenCalled();
		expect(contentEl.querySelectorAll('.wn-foreshadowing-entry-card')).toHaveLength(1);
		expect(contentEl.querySelector('.wn-foreshadowing-entry-desc-text')?.textContent).toBe('地下室的铜钥匙');

		// Clear via clear button restores all entries
		const clearBtn = contentEl.querySelector('.wn-workbench-filter-clear') as unknown as MockElement;
		clearBtn.click();
		const clearTimer = scheduledTimers[scheduledTimers.length - 1];
		clearTimer.fn();
		await Promise.resolve();
		await Promise.resolve();

		expect(contentEl.querySelectorAll('.wn-workbench-filter-tag')).toHaveLength(0);
		expect(contentEl.querySelectorAll('.wn-foreshadowing-entry-card')).toHaveLength(2);

		// Toggle important-only filters to important entry only
		(contentEl.querySelector('.wn-workbench-filter-important-toggle') as unknown as MockElement).click();
		await Promise.resolve();
		await Promise.resolve();
		expect(contentEl.querySelectorAll('.wn-foreshadowing-entry-card')).toHaveLength(1);
		expect(contentEl.querySelector('.wn-foreshadowing-entry-desc-text')?.textContent).toBe('地下室的铜钥匙');
	});

	it('renders card star button in side panel, toggles importance, and refreshes when un-starring under important-only filter', async () => {
		const scheduledTimers: Array<{ id: number; fn: () => void }> = [];
		const owner = {
			setTimeout: vi.fn((fn: () => void) => {
				const id = scheduledTimers.length + 1;
				scheduledTimers.push({ id, fn });
				return id;
			}),
			clearTimeout: vi.fn(),
			requestAnimationFrame: vi.fn((cb: () => void) => { cb(); return 1; }),
			cancelAnimationFrame: vi.fn()
		};
		const fFile = { path: 'BookA/伏笔.md' };
		const entries: ParsedForeshadowingEntry[] = [
			{
				description: '地下室的铜钥匙',
				status: ForeshadowingStatus.Pending,
				important: false,
				sourceFile: '第1章',
				createdAt: '2026-01-01',
				tags: [],
				contents: []
			}
		];
		const toggleImportance = vi.fn(async () => {
			entries[0].important = !entries[0].important;
			return Boolean(entries[0].important);
		});
		const plugin = {
			settings: { foreshadowing: { fileName: '伏笔', defaultTags: [], showEditorReferences: false }, workspaceFolders: [] },
			foreshadowingManager: {
				getForeshadowingFileByFolder: vi.fn().mockReturnValue(fFile),
				parseEntries: vi.fn(() => entries),
				toggleImportance
			}
		} as unknown as ForeshadowingViewPlugin;
		const app = {
			workspace: { on: vi.fn(), trigger: vi.fn() },
			vault: { read: vi.fn().mockResolvedValue('raw') },
			metadataCache: { getFileCache: vi.fn().mockReturnValue(null) }
		};

		const view = new ForeshadowingView({ app } as unknown as WorkspaceLeaf, plugin);
		const { contentEl } = setupMockContainer(view, owner);
		view.currentFolder = 'BookA';
		await view.refresh();

		const card = contentEl.querySelector('.wn-foreshadowing-entry-card') as unknown as MockElement;
		const starBtn = card.querySelector('.wn-card-importance-btn') as unknown as MockElement;
		expect(starBtn).not.toBeNull();
		expect(starBtn.getAttribute('aria-pressed')).toBe('false');

		// Star card -> calls toggleImportance and updates card/button state
		await (starBtn.onclick as unknown as (e: { stopPropagation: () => void; preventDefault: () => void }) => Promise<void>)({
			stopPropagation: vi.fn(),
			preventDefault: vi.fn()
		});
		expect(toggleImportance).toHaveBeenCalledWith(fFile, '地下室的铜钥匙');
		expect(entries[0].important).toBe(true);
		expect(card.hasClass('is-important')).toBe(true);

		// Enable important-only filter, then un-star -> schedules refresh and hides un-starred card
		(contentEl.querySelector('.wn-workbench-filter-important-toggle') as unknown as MockElement).click();
		await Promise.resolve();
		await Promise.resolve();
		expect(contentEl.querySelectorAll('.wn-foreshadowing-entry-card')).toHaveLength(1);

		const starBtnFiltered = contentEl.querySelector('.wn-card-importance-btn') as unknown as MockElement;
		await (starBtnFiltered.onclick as unknown as (e: { stopPropagation: () => void; preventDefault: () => void }) => Promise<void>)({
			stopPropagation: vi.fn(),
			preventDefault: vi.fn()
		});
		expect(entries[0].important).toBe(false);
		expect(scheduledTimers.length).toBeGreaterThan(0);
		scheduledTimers[scheduledTimers.length - 1].fn();
		await Promise.resolve();
		await Promise.resolve();
		expect(contentEl.querySelectorAll('.wn-foreshadowing-entry-card')).toHaveLength(0);
	});

	it('ForeshadowingEditModal does not expose an importance toggle and omits important from submit data', async () => {
		const onSubmit = vi.fn().mockResolvedValue(true);
		const modal = new ForeshadowingEditModal({
			app: {} as unknown as App,
			plugin: { settings: { foreshadowing: { defaultTags: [] } } },
			folderPath: 'BookA',
			mode: 'edit',
			entry: {
				description: '旧伏笔',
				status: ForeshadowingStatus.Pending,
				important: true,
				sourceFile: '第1章',
				createdAt: '2026-01-01',
				tags: ['线索'],
				contents: []
			},
			onSubmit
		});
		const contentEl = new MockElement('modal-content');
		(modal as unknown as { contentEl: MockElement }).contentEl = contentEl;
		modal.open();

		expect(contentEl.querySelector('.checkbox-container')).toBeNull();
		await (modal as unknown as { submit: () => Promise<void> }).submit();
		expect(onSubmit).toHaveBeenCalledTimes(1);
		const payload = onSubmit.mock.calls[0][0] as Record<string, unknown>;
		expect('important' in payload).toBe(false);
	});

	it('ForeshadowingEditModal preserves timelineManager receiver when loading expected recovery nodes', async () => {
		class ReceiverBoundTimelineManager {
			private readonly prefix = 'BookA';
			public receivedFolder: string | null = null;

			async loadEntries(folder: string) {
				this.receivedFolder = `${this.prefix}:${folder}`;
				return [
					{
						time: '节点一·入京',
						nodeId: 'node-1',
						description: '',
						chapter: '',
						rawBlock: ''
					}
				];
			}
		}

		const timelineManager = new ReceiverBoundTimelineManager();
		const modal = new ForeshadowingEditModal({
			app: {} as unknown as App,
			plugin: {
				settings: { foreshadowing: { defaultTags: [] } },
				timelineManager
			},
			folderPath: '/',
			mode: 'create',
			entry: {
				description: '',
				status: ForeshadowingStatus.Planned,
				sourceFile: '',
				createdAt: '2026-01-01',
				tags: [],
				contents: [],
				expectedRecovery: { kind: 'timeline-node', startNode: '节点一·入京', startNodeId: 'node-1' }
			},
			onSubmit: vi.fn().mockResolvedValue(true)
		});
		const contentEl = new MockElement('modal-content');
		(modal as unknown as { contentEl: MockElement }).contentEl = contentEl;
		modal.open();
		await Promise.resolve();
		await Promise.resolve();

		expect(timelineManager.receivedFolder).toBe('BookA:');
		const nodeSelectInput = contentEl.querySelector('.wn-searchable-select-input') as unknown as MockElement;
		expect(nodeSelectInput).not.toBeNull();
		nodeSelectInput.dispatchEvent('focus');
		const options = contentEl.querySelectorAll('.wn-searchable-select-option');
		expect(options.some(opt => opt.getAttribute('data-option-value') === 'node-1')).toBe(true);
	});
});
