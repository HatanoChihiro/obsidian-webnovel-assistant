import { describe, it, expect, vi } from 'vitest';
import type { App } from 'obsidian';
import { HomepageManager } from '../../src/services/HomepageManager';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';

describe('HomepageManager', () => {
	it('should route refresh paths correctly per leaf without redundancy', async () => {
		const mockRerender1 = vi.fn();
		const mockRerender2 = vi.fn();
		const mockRootEl1 = {}; // has root

		const mockLeaf1 = {
			view: {
				getViewType: () => 'markdown',
				file: { path: 'NovelA/创作主页.md' },
				previewMode: { rerender: mockRerender1 },
				containerEl: { querySelectorAll: vi.fn().mockReturnValue([mockRootEl1]) }
			}
		};
		const mockLeaf2 = {
			view: {
				getViewType: () => 'markdown',
				file: { path: 'NovelA/创作主页.md' },
				previewMode: { rerender: mockRerender2 },
				containerEl: { querySelectorAll: vi.fn().mockReturnValue([]) }
			}
		};

		const mockApp = {
			workspace: {
				iterateAllLeaves: vi.fn((cb: (leaf: typeof mockLeaf1) => void) => {
					cb(mockLeaf1);
					cb(mockLeaf2);
				})
			}
		};

		const mockPlugin = {
			app: mockApp,
			settings: { homepagePath: '创作主页.md', workspaceFolders: ['NovelA'] }
		};

		const manager = new HomepageManager(
			mockApp as unknown as App,
			mockPlugin as unknown as WebNovelAssistantPlugin
		);

		const mockRenderHomepage = vi.fn().mockResolvedValue(undefined);
		manager.registerRenderChild({ containerEl: mockRootEl1, render: mockRenderHomepage, dispose: vi.fn() } as never);
		await manager.refreshHomepageViews();
		expect(mockRenderHomepage).toHaveBeenCalledOnce();
		expect(mockRerender1).not.toHaveBeenCalled(); // Successful render, no fallback
		expect(mockRerender2).toHaveBeenCalledTimes(1); // Missing root, fallback once

		// Case 2: Error thrown during renderHomepage -> fallback
		mockRenderHomepage.mockReset();
		mockRerender1.mockReset();
		mockRerender2.mockReset();
		mockRenderHomepage.mockRejectedValue(new Error('test error'));
		await manager.refreshHomepageViews();
		expect(mockRenderHomepage).toHaveBeenCalledOnce();
		expect(mockRerender1).toHaveBeenCalledTimes(1); // Render failed, fallback once
		expect(mockRerender2).toHaveBeenCalledTimes(1); // Missing root, fallback once
	});

	it('skips vault.process in ensureHomepageExists and refreshHomepage when cachedRead content matches', async () => {
		const { TFile } = await import('obsidian');
		const homepageFile = Object.assign(new TFile(), { path: 'NovelA/创作主页.md', name: '创作主页.md', basename: '创作主页', extension: 'md' });
		const mockVault = {
			getAbstractFileByPath: vi.fn().mockReturnValue(homepageFile),
			cachedRead: vi.fn(),
			process: vi.fn()
		};
		const mockApp = { vault: mockVault };
		const mockPlugin = {
			app: mockApp,
			settings: { homepagePath: '创作主页.md', workspaceFolders: ['NovelA'] }
		};
		const manager = new HomepageManager(
			mockApp as unknown as App,
			mockPlugin as unknown as WebNovelAssistantPlugin
		);
		mockVault.cachedRead.mockResolvedValue(manager.generateHomepageContent());

		await manager.ensureHomepageExists();
		await manager.refreshHomepage();

		expect(mockVault.cachedRead).toHaveBeenCalledTimes(2);
		expect(mockVault.process).not.toHaveBeenCalled();

		// When content differs, vault.process is invoked
		mockVault.cachedRead.mockResolvedValue('outdated');
		await manager.refreshHomepage();
		expect(mockVault.process).toHaveBeenCalledTimes(1);
	});

	it('ignores TFolder delete/rename events outside configured workspaceFolders', async () => {
		const { TFolder } = await import('obsidian');
		const handlers: Record<string, (...args: unknown[]) => void> = {};
		const mockApp = {
			vault: {
				on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
					handlers[event] = cb;
					return { event, cb };
				})
			}
		};
		const mockPlugin = {
			app: mockApp,
			registerEvent: vi.fn(),
			settings: { homepagePath: '创作主页.md', workspaceFolders: ['Works'] },
			characterManager: { refreshSeriesMembership: vi.fn().mockResolvedValue(false) }
		};
		const manager = new HomepageManager(
			mockApp as unknown as App,
			mockPlugin as unknown as WebNovelAssistantPlugin
		);
		const invalidateSpy = vi.spyOn(manager, 'invalidateMetadataCache');
		const refreshSpy = vi.spyOn(manager, 'refreshSeriesMembership').mockResolvedValue();

		const outsideFolder = Object.assign(new TFolder(), { path: 'PersonalNotes/Archive', name: 'Archive' });
		handlers['delete'](outsideFolder);
		handlers['rename'](outsideFolder, 'PersonalNotes/OldArchive');
		expect(invalidateSpy).not.toHaveBeenCalled();
		expect(refreshSpy).not.toHaveBeenCalled();

		const insideFolder = Object.assign(new TFolder(), { path: 'Works/BookA', name: 'BookA' });
		handlers['delete'](insideFolder);
		expect(invalidateSpy).toHaveBeenCalledTimes(1);
		expect(refreshSpy).toHaveBeenCalledTimes(1);
	});
});
