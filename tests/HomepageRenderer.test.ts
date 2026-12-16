import { describe, expect, it, vi } from 'vitest';
import moment from 'moment';
import { MockElement } from './mocks/MockElement';
import { HomepageRenderChild, HomepageRenderer, type HomepageRendererPlugin } from '../src/ui/components/HomepageRenderer';
import { DailyStatsModal } from '../src/ui/DailyStatsModal';
import type { NovelFolderInfo } from '../src/types/homepage';

describe('HomepageRenderer render-cycle data loading', () => {
	it('loads novel folders once for all homepage sections', async () => {
		const renderer = new HomepageRenderer({} as never, {} as never);
		const novelsPromise = Promise.resolve<NovelFolderInfo[]>([]);
		const getAllNovels = vi.spyOn(
			renderer as unknown as { getAllNovelsWithMetadata(): Promise<NovelFolderInfo[]> },
			'getAllNovelsWithMetadata'
		).mockReturnValue(novelsPromise);

		vi.spyOn(renderer, 'renderWelcome').mockResolvedValue(undefined);
		const renderOngoing = vi.spyOn(renderer, 'renderOngoing').mockResolvedValue(undefined);
		const renderDrafting = vi.spyOn(renderer, 'renderDrafting').mockResolvedValue(undefined);
		const renderPaused = vi.spyOn(renderer, 'renderPaused').mockResolvedValue(undefined);
		const renderCompleted = vi.spyOn(renderer, 'renderCompleted').mockResolvedValue(undefined);
		const renderStatsSummary = vi.spyOn(renderer, 'renderStatsSummary').mockResolvedValue(undefined);
		vi.spyOn(renderer, 'renderHeatmap').mockReturnValue(undefined);
		vi.spyOn(renderer, 'renderBarChart').mockReturnValue(undefined);

		const container = {
			clientWidth: 1200,
			classList: { toggle: vi.fn() },
			empty: vi.fn(),
			createDiv: vi.fn(function (this: HTMLElement) { return this; }),
			addClass: vi.fn(),
			removeClass: vi.fn(),
			closest: vi.fn(() => null)
		} as unknown as HTMLElement;

		await renderer.renderHomepage(container);

		expect(getAllNovels).toHaveBeenCalledOnce();
		for (const section of [renderOngoing, renderDrafting, renderPaused, renderCompleted, renderStatsSummary]) {
			expect(section).toHaveBeenCalledWith(container, novelsPromise);
		}
	});

	it('navigates to novel by reusing existing leaf and awaiting delayed reveal before focusing', async () => {
		let resolveReveal: () => void = () => {};
		const delayedRevealPromise = new Promise<void>((resolve) => {
			resolveReveal = resolve;
		});

		const setBookPathMock = vi.fn();
		const existingLeaf = {
			view: {
				getViewType: () => 'webnovel-workbench',
				setBookPath: setBookPathMock,
				containerEl: {
					ownerDocument: {
						defaultView: {
							setTimeout: (cb: () => void) => { cb(); return 0; }
						}
					}
				}
			}
		};

		const revealLeafMock = vi.fn().mockImplementation(() => delayedRevealPromise);
		const setActiveLeafMock = vi.fn();

		const mockApp = {
			workspace: {
				getLeavesOfType: vi.fn((type: string) => {
					if (type === 'webnovel-workbench') return [existingLeaf];
					return [];
				}),
				revealLeaf: revealLeafMock,
				setActiveLeaf: setActiveLeafMock
			}
		};

		const renderer = new HomepageRenderer(mockApp as never, {} as never);
		const navPromise = renderer.navigateToNovel('Novels/MyNovel');

		expect(setBookPathMock).toHaveBeenCalledWith('Novels/MyNovel');

		// Let microtask past win.setTimeout advance to revealLeaf
		await Promise.resolve();

		expect(revealLeafMock).toHaveBeenCalledWith(existingLeaf);
		// While revealLeaf is still pending, setActiveLeaf must not have been called
		expect(setActiveLeafMock).not.toHaveBeenCalled();

		resolveReveal();
		await navPromise;

		expect(setActiveLeafMock).toHaveBeenCalledWith(existingLeaf, { focus: true });
	});

	it('navigates to novel by creating a new leaf when none exists and reveals then focuses', async () => {
		const setBookPathMock = vi.fn();
		const setViewStateMock = vi.fn().mockResolvedValue(undefined);
		const newLeaf = {
			setViewState: setViewStateMock,
			view: {
				getViewType: () => 'webnovel-workbench',
				setBookPath: setBookPathMock,
				containerEl: {
					ownerDocument: {
						defaultView: {
							setTimeout: (cb: () => void) => { cb(); return 0; }
						}
					}
				}
			}
		};

		const getLeafMock = vi.fn().mockReturnValue(newLeaf);
		const revealLeafMock = vi.fn().mockResolvedValue(undefined);
		const setActiveLeafMock = vi.fn();

		const mockApp = {
			workspace: {
				getLeavesOfType: vi.fn(() => []),
				getLeaf: getLeafMock,
				revealLeaf: revealLeafMock,
				setActiveLeaf: setActiveLeafMock
			}
		};

		const renderer = new HomepageRenderer(mockApp as never, {} as never);
		await renderer.navigateToNovel('Novels/NewNovel');

		expect(getLeafMock).toHaveBeenCalledWith('tab');
		expect(setViewStateMock).toHaveBeenCalledWith({ type: 'webnovel-workbench', active: true });
		expect(setBookPathMock).toHaveBeenCalledWith('Novels/NewNovel');
		expect(revealLeafMock).toHaveBeenCalledWith(newLeaf);
		expect(setActiveLeafMock).toHaveBeenCalledWith(newLeaf, { focus: true });
	});
});

describe('HomepageRenderer daily stats triggers', () => {
	function findAllByClass(root: MockElement, cls: string): MockElement[] {
		const results: MockElement[] = [];
		const walk = (node: MockElement) => {
			if (node.hasClass(cls)) results.push(node);
			for (const child of node.children) walk(child);
		};
		walk(root);
		return results;
	}

	it('wires heatmap (excluding future dates) and 30-day bars to open DailyStatsModal on click and Enter/Space', () => {
		(globalThis as unknown as { window: { moment: typeof moment } }).window = { moment };

		const pastDate = moment().subtract(1, 'day').format('YYYY-MM-DD');
		const futureDate = moment().add(1, 'day').format('YYYY-MM-DD');
		const start = moment().subtract(3, 'days').format('YYYY-MM-DD');
		const end = moment().add(3, 'days').format('YYYY-MM-DD');

		const mockPlugin = {
			settings: {
				heatmapStartDate: start,
				heatmapEndDate: end
			},
			historyManager: {
				getHistory: vi.fn(() => ({
					[pastDate]: { focusMs: 1800000, slackMs: 0, addedWords: 500 },
					[futureDate]: { focusMs: 1800000, slackMs: 0, addedWords: 200 }
				}))
			},
			statisticsManager: {
				getDailyStats: vi.fn()
			}
		} as unknown as HomepageRendererPlugin;

		const openSpy = vi.spyOn(DailyStatsModal.prototype, 'open').mockImplementation(() => {});

		const renderer = new HomepageRenderer({} as never, mockPlugin);

		const heatContainer = new MockElement();
		renderer.renderHeatmap(heatContainer as unknown as HTMLElement);

		const futureCells = findAllByClass(heatContainer, 'wn-stats-heatmap-future');
		expect(futureCells.length).toBeGreaterThanOrEqual(3);
		for (const cell of futureCells) {
			expect(cell.hasClass('wn-daily-stats-trigger')).toBe(false);
			expect(cell.getAttribute('role')).toBeNull();
			expect(cell.getAttribute('tabindex')).toBeNull();
		}

		const heatTriggers = findAllByClass(heatContainer, 'wn-daily-stats-trigger');
		for (const cell of heatTriggers) {
			expect(cell.getAttribute('aria-label') || '').not.toContain(futureDate);
		}
		const pastHeatCell = heatTriggers.find(c => (c.getAttribute('aria-label') || '').includes(pastDate));
		expect(pastHeatCell).toBeDefined();
		expect(pastHeatCell!.getAttribute('title')).toBeNull();
		pastHeatCell!.dispatchEvent('click', { stopPropagation: vi.fn() });
		expect(openSpy).toHaveBeenCalledTimes(1);

		const barContainer = new MockElement();
		renderer.renderBarChart(barContainer as unknown as HTMLElement);
		const bars = findAllByClass(barContainer, 'wn-homepage-chart-bar');
		expect(bars).toHaveLength(30);
		const targetBar = bars.find(b => (b.getAttribute('aria-label') || '').includes(pastDate));
		expect(targetBar).toBeDefined();
		expect(targetBar!.getAttribute('title')).toBeNull();

		const spaceEvt = { key: ' ', preventDefault: vi.fn(), stopPropagation: vi.fn() };
		targetBar!.dispatchEvent('keydown', spaceEvt);
		expect(spaceEvt.preventDefault).toHaveBeenCalledOnce();
		expect(openSpy).toHaveBeenCalledTimes(2);

		openSpy.mockRestore();
	});
});

describe('HomepageRenderChild observer lifecycle', () => {
	function createRenderChild() {
		const renderer = new HomepageRenderer({} as never, {} as never);
		const observe = vi.fn();
		const disconnect = vi.fn();
		const observerCreated = vi.fn();
		const container = {
			clientWidth: 1200,
			classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
			empty: vi.fn(),
			createDiv: vi.fn(() => container),
			closest: vi.fn().mockReturnValue(null),
			isConnected: true,
			ownerDocument: { defaultView: { ResizeObserver: class {
				observe = observe;
				disconnect = disconnect;
				constructor() { observerCreated(); }
			} } }
		};
		let resumeWelcome!: () => void;
		const welcome = new Promise<void>(resolve => { resumeWelcome = resolve; });
		vi.spyOn(renderer, 'renderWelcome').mockReturnValueOnce(welcome).mockResolvedValue(undefined);
		const ongoing = vi.spyOn(renderer, 'renderOngoing').mockResolvedValue(undefined);
		vi.spyOn(renderer, 'renderDrafting').mockResolvedValue(undefined);
		vi.spyOn(renderer, 'renderPaused').mockResolvedValue(undefined);
		vi.spyOn(renderer, 'renderCompleted').mockResolvedValue(undefined);
		vi.spyOn(renderer, 'renderStatsSummary').mockResolvedValue(undefined);
		vi.spyOn(renderer, 'renderHeatmap').mockReturnValue(undefined);
		vi.spyOn(renderer, 'renderBarChart').mockReturnValue(undefined);
		const onDispose = vi.fn();
		const child = new HomepageRenderChild(container as unknown as HTMLElement, renderer, onDispose);
		return { child, resumeWelcome, ongoing, observe, disconnect, observerCreated, onDispose, container };
	}

	it('does not continue rendering or observe a connected root after its child unloads', async () => {
		const { child, resumeWelcome, ongoing, observerCreated, onDispose } = createRenderChild();
		const pending = child.render();
		child.onunload();
		resumeWelcome();
		await pending;
		expect(observerCreated).not.toHaveBeenCalled();
		expect(ongoing).not.toHaveBeenCalled();
		expect(onDispose).toHaveBeenCalledOnce();
	});

	it('only observes the latest render and disconnects it on unload', async () => {
		const { child, resumeWelcome, observe, disconnect, observerCreated, container } = createRenderChild();
		const pending = child.render();
		await child.render();
		resumeWelcome();
		await pending;
		expect(observe).toHaveBeenCalledWith(container);
		expect(observerCreated).toHaveBeenCalledOnce();
		child.onunload();
		expect(disconnect).toHaveBeenCalledOnce();
	});

	it('removes native trailing padding until the last homepage child leaves the reading view', async () => {
		const style = { paddingBottom: '320px', width: '100%' };
		const sizer = {
			style,
			matches: vi.fn().mockReturnValue(true),
			setCssStyles: (styles: Partial<typeof style>) => { Object.assign(style, styles); }
		};
		const observe = vi.fn();
		const disconnect = vi.fn();
		let onStyleChange: () => void = () => {};
		class PreviewMutationObserver {
			observe = observe;
			disconnect = disconnect;
			constructor(onChange: () => void) { onStyleChange = onChange; }
		}
		const first = createRenderChild();
		const second = createRenderChild();
		for (const { child, container, resumeWelcome } of [first, second]) {
			container.closest.mockImplementation((selector: string) => selector === '.markdown-preview-sizer' ? sizer : null);
			Object.assign(container.ownerDocument.defaultView, { MutationObserver: PreviewMutationObserver });
			const render = child.render();
			resumeWelcome();
			await render;
		}
		expect(style.paddingBottom).toBe('');
		expect(style.width).toBe('100%');
		expect(observe).toHaveBeenCalledExactlyOnceWith(sizer, { attributes: true, attributeFilter: ['style'] });

		first.child.onunload();
		expect(disconnect).not.toHaveBeenCalled();
		style.paddingBottom = '280px';
		onStyleChange();
		expect(style.paddingBottom).toBe('');

		second.child.onunload();
		expect(disconnect).toHaveBeenCalledOnce();
		expect(style.paddingBottom).toBe('280px');
	});
});

describe('HomepageRenderer horizontal novel grid wheel scroll', () => {
	it('captures wheel scrolling across overflowing novel grids without leaking to page scroll', async () => {
		const renderer = new HomepageRenderer({} as never, {} as never);
		const container = new MockElement();
		const completedNovel: NovelFolderInfo = {
			folderPath: 'Novels/CompletedStory',
			folderName: 'CompletedStory',
			wordCount: 120000,
			metadata: {
				name: 'CompletedStory',
				status: 'completed',
				synopsis: '',
				protagonist: '',
				wordGoal: 0,
				genre: 'Fantasy',
				startDate: '2026-01-01',
				endDate: '2026-06-01'
			}
		};

		await renderer.renderCompleted(
			container as unknown as HTMLElement,
			Promise.resolve([completedNovel])
		);

		const grid = container.querySelector('.wn-homepage-completed-grid') as MockElement & {
			scrollWidth: number;
			clientWidth: number;
			scrollLeft: number;
		};
		expect(grid).not.toBeNull();

		// 1. Overflowing grid at start boundary: backward wheel tick must still prevent page scroll
		grid.scrollWidth = 600;
		grid.clientWidth = 300;
		grid.scrollLeft = 0;

		const atStartEvent = {
			deltaX: 0,
			deltaY: -40,
			preventDefault: vi.fn(),
			stopPropagation: vi.fn()
		};
		grid.dispatchEvent('wheel', atStartEvent);
		expect(atStartEvent.preventDefault).toHaveBeenCalledOnce();
		expect(atStartEvent.stopPropagation).toHaveBeenCalledOnce();

		// 2. Forward vertical wheel tick scrolls horizontally and prevents page scroll
		const forwardEvent = {
			deltaX: 0,
			deltaY: 80,
			preventDefault: vi.fn(),
			stopPropagation: vi.fn()
		};
		grid.dispatchEvent('wheel', forwardEvent);
		expect(forwardEvent.preventDefault).toHaveBeenCalledOnce();
		expect(forwardEvent.stopPropagation).toHaveBeenCalledOnce();
		expect(grid.scrollLeft).toBe(40);

		// 3. Diagonal horizontal trackpad swipe prevents vertical drift and uses deltaX
		const diagonalEvent = {
			deltaX: 50,
			deltaY: 15,
			preventDefault: vi.fn(),
			stopPropagation: vi.fn()
		};
		grid.dispatchEvent('wheel', diagonalEvent);
		expect(diagonalEvent.preventDefault).toHaveBeenCalledOnce();
		expect(diagonalEvent.stopPropagation).toHaveBeenCalledOnce();
		expect(grid.scrollLeft).toBe(90);

		// 4. Non-overflowing grid allows normal vertical page scrolling
		grid.scrollWidth = 300;
		grid.clientWidth = 300;
		const nonOverflowEvent = {
			deltaX: 0,
			deltaY: 60,
			preventDefault: vi.fn(),
			stopPropagation: vi.fn()
		};
		grid.dispatchEvent('wheel', nonOverflowEvent);
		expect(nonOverflowEvent.preventDefault).not.toHaveBeenCalled();
		expect(nonOverflowEvent.stopPropagation).not.toHaveBeenCalled();
	});
});

describe('HomepageRenderer adaptive heatmap month labels', () => {
	it('renders month labels scoped to displayed weeks when cropped and full range when expanded', () => {
		(globalThis as unknown as { window: { moment: typeof moment } }).window = { moment };

		const mockPlugin = {
			settings: {
				heatmapStartDate: '2026-01-01',
				heatmapEndDate: '2026-12-31'
			},
			historyManager: {
				getHistory: vi.fn(() => ({}))
			},
			statisticsManager: {
				getDailyStats: vi.fn()
			}
		} as unknown as HomepageRendererPlugin;

		const renderer = new HomepageRenderer({} as never, mockPlugin);

		// Cropped to 16 weeks (only months within the displayed ~16-week slice should appear)
		const croppedContainer = new MockElement();
		renderer.renderHeatmap(croppedContainer as unknown as HTMLElement, { maxWeeks: 16 });
		const croppedMonthRow = croppedContainer.querySelector('.wn-stats-heatmap-months');
		expect(croppedMonthRow).not.toBeNull();
		const croppedLabels = croppedMonthRow!.children.map(el => el.textContent);
		expect(croppedLabels.length).toBeGreaterThanOrEqual(2);
		expect(croppedLabels.length).toBeLessThanOrEqual(5);
		for (const el of croppedMonthRow!.children) {
			const left = parseFloat(el.style.left || '-1');
			expect(left).toBeGreaterThanOrEqual(0);
			expect(left).toBeLessThan(100);
		}

		// Full year (un-cropped) shows the full year's month sequence
		const fullContainer = new MockElement();
		renderer.renderHeatmap(fullContainer as unknown as HTMLElement);
		const fullMonthRow = fullContainer.querySelector('.wn-stats-heatmap-months');
		expect(fullMonthRow).not.toBeNull();
		expect(fullMonthRow!.children.length).toBeGreaterThanOrEqual(11);
		expect(fullMonthRow!.children.length).toBeLessThanOrEqual(12);
	});
});
