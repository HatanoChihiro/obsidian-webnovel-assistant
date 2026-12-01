import type { WorkspaceLeaf, TAbstractFile, MarkdownView } from 'obsidian';
import { ItemView, TFile, TFolder, Vault, setIcon, setTooltip } from 'obsidian';
import { VIEW_TYPES } from '../constants';
import type { ParsedForeshadowingEntry } from '../types/foreshadowing';
import { ChapterSorter } from '../services/ChapterSorter';
import { showPluginNotice } from '../services/PluginNoticeService';
import { findBookRoot, type FindBookRootPlugin } from '../utils/path';
import { renderForeshadowingBadges, renderLoreBadges, type LoreBadgePlugin } from '../utils/badge';
import { t } from '../i18n';
import { isMobile } from '../utils/platform';
import type { AccurateCountSettings, ManuscriptChapterOverride } from '../types/settings';
import type { CacheManager } from '../services/CacheManager';
import type { ForeshadowingManager } from '../services/ForeshadowingManager';
import type { ImmersiveManuscriptManager } from '../services/ImmersiveManuscriptManager';
import type { ImmersiveModeManager } from './ImmersiveModeManager';

export type ImmersiveChapterListSettings = Pick<
	AccurateCountSettings,
	| 'enableSmartChapterSort'
	| 'customSortOrder'
	| 'showExplorerCounts'
	| 'lorePopoverCollapse'
	| 'enableLorePopover'
	| 'enableMobileLorePopover'
	| 'workspaceFolders'
	| 'loreFolderName'
	| 'timeline'
	| 'foreshadowing'
	| 'novelInfo'
	| 'immersive'
>;

export type ImmersiveChapterListCacheManager = Pick<
	CacheManager,
	'getFileCache' | 'isEligibleForWordCount'
>;

export type ImmersiveChapterListForeshadowingManager = Pick<
	ForeshadowingManager,
	'buildChapterForeshadowingMap'
>;

export interface ImmersiveChapterListViewPlugin
	extends Omit<LoreBadgePlugin, 'settings'>,
		Omit<FindBookRootPlugin, 'settings'> {
	settings: ImmersiveChapterListSettings;
	cacheManager: ImmersiveChapterListCacheManager;
	foreshadowingManager?: ImmersiveChapterListForeshadowingManager;
	immersiveManuscriptManager?: Pick<ImmersiveManuscriptManager, 'isEligibleManuscriptChapter'> & {
		isChapterVisibleInManuscript?: (file: TFile | null, activeFilePath?: string | null) => boolean;
		getChapterManuscriptOverride?: (file: TFile | string | null) => ManuscriptChapterOverride | undefined;
		toggleChapterManuscriptOverride?: (file: TFile) => Promise<{
			action: 'included' | 'excluded' | 'cleared';
			override: ManuscriptChapterOverride | undefined;
			visible: boolean;
		}>;
	};
	immersiveModeManager?: Pick<ImmersiveModeManager, 'openReferenceFile' | 'registerImmersiveLeaf'> & {
		isManuscriptModeActive?: () => boolean;
		navigateManuscriptChapter?: (file: TFile) => Promise<void>;
		handleManuscriptVisibleStatusesChanged?: () => void;
		isMobileImmersiveSessionActive?: () => boolean;
		getActiveSessionMainLeaf?: () => WorkspaceLeaf | null;
		onMobileDirectoryChapterSelected?: () => void;
	};
	saveSettings(): Promise<void>;
}

export class ImmersiveChapterListView extends ItemView {
	plugin: ImmersiveChapterListViewPlugin;
	private lastScrollTop: number = 0;
	private isInitialLoad: boolean = true;
	private isClosed: boolean = false;
	private refreshGeneration: number = 0;
	private retryTimer: number | null = null;
	private retryWindow: Window | null = null;
	private scrollRafId: number | null = null;
	private scrollRafWindow: Window | null = null;
	private pendingClickTimer: number | null = null;
	private pendingClickWindow: Window | null = null;
	private longPressTimer: number | null = null;
	private longPressWindow: Window | null = null;
	private debouncedRefreshTimer: number | null = null;
	private debouncedRefreshWindow: Window | null = null;
	private renderedCountEls: Map<string, HTMLElement> = new Map();
	private renderedChapterMeta: Map<string, { isFilteredOut: boolean; loreKey: string }> = new Map();

	constructor(leaf: WorkspaceLeaf, plugin: ImmersiveChapterListViewPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPES.IMMERSIVE_CHAPTER_LIST;
	}

	getDisplayText(): string {
		return t('view.immersive-chapter-list');
	}
	
	getIcon(): string {
		return 'list';
	}

	onResize(): void {
		if (!this.isInitialLoad || this.isClosed) return;
		const listContainer = this.containerEl.querySelector<HTMLElement>('.wn-immersive-chapter-list');
		const activeItemEl = this.containerEl.querySelector<HTMLElement>('.wn-immersive-chapter-item.is-active');
		// A hidden or not-yet-mounted panel must retain its pending initial positioning.
		if (!listContainer || listContainer.clientHeight <= 0 || !activeItemEl) return;

		activeItemEl.scrollIntoView({ block: 'center', behavior: 'instant' });
		// Persist synchronously: a refresh can replace the list before its scroll event fires.
		this.lastScrollTop = listContainer.scrollTop;
		this.isInitialLoad = false;
	}

	async onOpen() {
		this.isClosed = false;
		void this.refresh();
		
		// 仅轻量更新主编辑与参考文档高亮，避免全量清空 DOM 导致卡顿
		this.registerEvent(this.app.workspace.on('active-leaf-change', () => { this.updateActiveHighlight(); }));
		this.registerEvent(this.app.workspace.on('file-open', () => { this.updateActiveHighlight(); }));
		this.registerEvent(this.app.workspace.on('webnovel:immersive-reference-ready', () => { this.updateActiveHighlight(); }));
		this.registerEvent(this.app.workspace.on('webnovel:manuscript-filter-changed', () => {
			if (!this.isClosed) {
				void this.refresh();
			}
		}));
		this.registerEvent(this.app.workspace.on('webnovel:file-word-count-updated', (file: TFile, count: number) => {
			this.updateFileWordCount(file, count);
		}));
		this.registerEvent(this.app.vault.on('create', () => { this.scheduleDebouncedRefresh(); }));
		this.registerEvent(this.app.vault.on('delete', () => { this.scheduleDebouncedRefresh(); }));
		this.registerEvent(this.app.vault.on('rename', () => { this.scheduleDebouncedRefresh(); }));
		if (this.app.metadataCache && typeof this.app.metadataCache.on === 'function') {
			this.registerEvent(this.app.metadataCache.on('changed', (file) => {
				if (this.isClosed || !this.isManuscriptMode()) return;
				if (!(file instanceof TFile)) return;
				if (!this.plugin.immersiveManuscriptManager?.isEligibleManuscriptChapter(file)) return;
				const prev = this.renderedChapterMeta.get(file.path);
				if (!prev) return;
				const activeFilePath = this.getMarkdownFile(this.getMainEditorLeaf())?.path ?? null;
				const nextFilteredOut = !this.isVisibleManuscriptChapter(file, activeFilePath);
				const nextLoreKey = this.serializeLoreKey(this.app.metadataCache.getFileCache(file)?.frontmatter?.lore);
				if (prev.isFilteredOut !== nextFilteredOut || prev.loreKey !== nextLoreKey) {
					this.scheduleDebouncedRefresh();
				}
			}));
		}
	}

	private isMobileDirectoryMode(): boolean {
		return isMobile() || Boolean(this.plugin.immersiveModeManager?.isMobileImmersiveSessionActive?.());
	}

	private getMainEditorLeaf(): WorkspaceLeaf | null {
		if (this.plugin.immersiveModeManager?.isMobileImmersiveSessionActive?.()) {
			return this.plugin.immersiveModeManager.getActiveSessionMainLeaf?.() ?? null;
		}
		const { workspace } = this.app;
		let mainLeaf: WorkspaceLeaf | null = null;

		// 1. 优先查带有 immersive-main-editor 标记的叶子
		workspace.iterateAllLeaves(leaf => {
			if (leaf.containerEl && leaf.containerEl.classList.contains('wn-immersive-main-editor')) {
				mainLeaf = leaf;
			}
		});
		if (mainLeaf) return mainLeaf;

		// 2. 查找类型为 markdown 且不属于参考视图的叶子
		workspace.iterateAllLeaves(leaf => {
			if (leaf.view.getViewType() === 'markdown' && (!leaf.containerEl || !leaf.containerEl.classList.contains('wn-immersive-reference-view'))) {
				mainLeaf = leaf;
			}
		});
		if (mainLeaf) return mainLeaf;

		return workspace.getLeavesOfType('markdown')[0] || null;
	}

	private resolveListContext(): { folder: TFolder; folderPath: string } | null {
		const mainLeaf = this.getMainEditorLeaf();
		if (!mainLeaf || mainLeaf.view.getViewType() !== 'markdown') return null;

		const file = (mainLeaf.view as MarkdownView).file;
		if (!file) return null;

		const bookPath = findBookRoot(this.app, this.plugin, file, true);
		const folder = bookPath
			? this.app.vault.getAbstractFileByPath(bookPath)
			: file.parent ?? this.app.vault.getRoot();

		if (!(folder instanceof TFolder)) return null;
		return { folder, folderPath: folder.isRoot() ? '/' : folder.path };
	}

	private getReferenceViewLeaf(): WorkspaceLeaf | null {
		if (this.isMobileDirectoryMode()) {
			return null;
		}
		const { workspace } = this.app;
		let refLeaf: WorkspaceLeaf | null = null;

		// 全量遍历检索带 immersive-reference-view 标记的叶子
		workspace.iterateAllLeaves(leaf => {
			if (leaf.containerEl && leaf.containerEl.classList.contains('wn-immersive-reference-view')) {
				refLeaf = leaf;
			}
		});

		return refLeaf;
	}

	private getMarkdownFile(leaf: WorkspaceLeaf | null): TFile | null {
		if (!leaf || leaf.view.getViewType() !== 'markdown') return null;
		return (leaf.view as MarkdownView).file;
	}

	private updateActiveHighlight(): void {
		const mainFile = this.getMarkdownFile(this.getMainEditorLeaf());
		const referenceFile = this.getMarkdownFile(this.getReferenceViewLeaf());
		const items = this.containerEl.querySelectorAll<HTMLElement>('.wn-immersive-chapter-item');
		items.forEach(itemEl => {
			if (mainFile && itemEl.dataset.path === mainFile.path) {
				itemEl.addClass('is-active');
			} else {
				itemEl.removeClass('is-active');
			}
			if (referenceFile && itemEl.dataset.path === referenceFile.path) {
				itemEl.addClass('is-reference-open');
			} else {
				itemEl.removeClass('is-reference-open');
			}
		});
	}

	public async refresh() {
		this.cancelRetryTimer();
		this.cancelDebouncedRefreshTimer();
		this.cancelScrollRaf();
		this.cancelInteractionTimers();

		const currentGen = ++this.refreshGeneration;
		if (this.isClosed) return;

		this.renderedCountEls.clear();
		this.renderedChapterMeta.clear();

		const { containerEl } = this;
		
		containerEl.empty();
		
		const listContainer = containerEl.createDiv({ cls: 'wn-immersive-chapter-list' });
		listContainer.addEventListener('scroll', () => {
			if (this.isClosed || currentGen !== this.refreshGeneration) return;
			this.lastScrollTop = listContainer.scrollTop;
		}, { passive: true });
		
		const context = this.resolveListContext();
		if (!context) {
			listContainer.createEl('p', { text: t('immersive.loading-folder'), cls: 'wn-immersive-empty-text' });
			const win = this.containerEl?.ownerDocument?.defaultView;
			if (win && !this.isClosed) {
				this.retryWindow = win;
				this.retryTimer = win.setTimeout(() => {
					if (this.isClosed || currentGen !== this.refreshGeneration) return;
					this.retryTimer = null;
					this.retryWindow = null;
					if (this.app.workspace.getActiveFile()) void this.refresh();
				}, 1000);
			}
			return;
		}

		const { folder: currentFolder, folderPath: bookPath } = context;
		const fmFolder = bookPath === '/' ? '' : bookPath;
		const allMdFiles: TFile[] = [];
		Vault.recurseChildren(currentFolder, (child: TAbstractFile) => {
			if (child instanceof TFile && child.extension === 'md') {
				allMdFiles.push(child);
			}
		});

		const foreshadowingMap = this.plugin.foreshadowingManager
			? await this.plugin.foreshadowingManager.buildChapterForeshadowingMap(fmFolder, allMdFiles, this.app.vault)
			: new Map<string, ParsedForeshadowingEntry[]>();

		if (this.isClosed || currentGen !== this.refreshGeneration) {
			return;
		}

		const mainFile = this.getMarkdownFile(this.getMainEditorLeaf());
		const referenceFile = this.getMarkdownFile(this.getReferenceViewLeaf());
		const state = { activeItemEl: null as HTMLElement | null };

		this.renderFolderRecursively(currentFolder, listContainer, foreshadowingMap, mainFile, referenceFile, state, bookPath);

		const win = this.containerEl?.ownerDocument?.defaultView;
		if (win && !this.isClosed && currentGen === this.refreshGeneration) {
			this.scrollRafWindow = win;
			this.scrollRafId = win.requestAnimationFrame(() => {
				if (this.isClosed || currentGen !== this.refreshGeneration) return;
				this.scrollRafId = null;
				this.scrollRafWindow = null;
				if (listContainer) {
					if (this.isInitialLoad && state.activeItemEl) {
						this.onResize();
					} else {
						listContainer.scrollTop = this.lastScrollTop;
					}
				}
			});
		}
	}

	private renderFolderRecursively(
		folder: TFolder,
		container: HTMLElement,
		foreshadowingMap: Map<string, ParsedForeshadowingEntry[]>,
		mainFile: TFile | null,
		referenceFile: TFile | null,
		state: { activeItemEl: HTMLElement | null },
		bookPath: string
	) {
		const activeFilePath = mainFile?.path ?? null;
		const isManuscript = this.isManuscriptMode();
		const isMobileDir = this.isMobileDirectoryMode();
		const children = folder.children.filter(f => {
			if (f instanceof TFolder) {
				return !isManuscript || this.folderHasEligibleChapters(f);
			}
			if (f instanceof TFile && f.extension === 'md') {
				return !isManuscript || Boolean(this.plugin.immersiveManuscriptManager?.isEligibleManuscriptChapter(f));
			}
			return false;
		});

		if (this.plugin.settings.enableSmartChapterSort) {
			const customOrder = this.plugin.settings.customSortOrder || {};
			const comparator = ChapterSorter.createFileComparator(customOrder);
			children.sort(comparator);
		} else {
			children.sort((a, b) => {
				const aIsFolder = a instanceof TFolder;
				const bIsFolder = b instanceof TFolder;
				if (aIsFolder && !bIsFolder) return -1;
				if (!aIsFolder && bIsFolder) return 1;
				return a.name.localeCompare(b.name, undefined, { numeric: true });
			});
		}

		for (const item of children) {
			if (item instanceof TFolder) {
				const details = container.createEl('details', { cls: 'wn-immersive-folder-details' });
				details.setAttribute('open', '');
				
				const summary = details.createEl('summary', { cls: 'wn-immersive-folder-summary' });
				summary.createSpan({ text: item.name, cls: 'wn-immersive-folder-name' });
				
				const childrenContainer = details.createDiv({ cls: 'wn-immersive-folder-children' });
				this.renderFolderRecursively(item, childrenContainer, foreshadowingMap, mainFile, referenceFile, state, bookPath);
			} else if (item instanceof TFile) {
				const file = item;
				const isFilteredOut = isManuscript && !this.isVisibleManuscriptChapter(file, activeFilePath);
				const chapterOverride = isManuscript
					? this.plugin.immersiveManuscriptManager?.getChapterManuscriptOverride?.(file)
					: undefined;

				const itemEl = container.createDiv({ cls: 'wn-immersive-chapter-item' });
				itemEl.dataset.path = file.path;
				if (mainFile && file.path === mainFile.path) {
					itemEl.addClass('is-active');
					state.activeItemEl = itemEl;
				}
				if (referenceFile && file.path === referenceFile.path) {
					itemEl.addClass('is-reference-open');
				}
				if (isFilteredOut) {
					itemEl.addClass('is-manuscript-filtered');
					itemEl.setAttribute?.('aria-disabled', 'true');
				}
				if (chapterOverride === 'include') {
					itemEl.addClass('is-manuscript-pinned');
					setTooltip(
						itemEl,
						t(isMobileDir ? 'immersive.manuscript-override-included-tooltip-mobile' : 'immersive.manuscript-override-included-tooltip')
					);
				} else if (chapterOverride === 'exclude') {
					itemEl.addClass('is-manuscript-excluded');
					setTooltip(
						itemEl,
						t(isMobileDir ? 'immersive.manuscript-override-excluded-tooltip-mobile' : 'immersive.manuscript-override-excluded-tooltip')
					);
				} else if (isFilteredOut) {
					setTooltip(
						itemEl,
						t(isMobileDir ? 'immersive.manuscript-filtered-chapter-tooltip-mobile' : 'immersive.manuscript-filtered-chapter-tooltip')
					);
				}
				
				const leftContainer = itemEl.createDiv({ cls: 'wn-immersive-chapter-left' });
				if (chapterOverride === 'include' || chapterOverride === 'exclude') {
					const overrideIconEl = leftContainer.createSpan({
						cls: `wn-immersive-chapter-override-icon is-${chapterOverride}`
					});
					overrideIconEl.setAttribute?.('aria-hidden', 'true');
					setIcon(overrideIconEl, chapterOverride === 'include' ? 'pin' : 'eye-off');
				}
				leftContainer.createSpan({ text: file.basename, cls: 'wn-immersive-chapter-title' });
				
				const badgesContainer = leftContainer.createSpan({ cls: 'wn-immersive-chapter-badges' });
				const cardForeshadowings = foreshadowingMap.get(file.path) || [];
				
				renderForeshadowingBadges(badgesContainer, cardForeshadowings, file.path, this.plugin);
				
				const cache = this.app.metadataCache.getFileCache(file);
				const frontmatter = cache?.frontmatter;
				const loreArray = frontmatter?.lore as unknown;
				this.renderedChapterMeta.set(file.path, {
					isFilteredOut,
					loreKey: this.serializeLoreKey(loreArray)
				});
				renderLoreBadges(badgesContainer, loreArray, bookPath, this.plugin, false, 3);
				
				const wordCount = this.plugin.cacheManager.getFileCache(file.path) || 0;
				if (this.plugin.settings.showExplorerCounts) {
					let countEl: HTMLElement;
					if (this.plugin.cacheManager.isEligibleForWordCount(file)) {
						countEl = itemEl.createSpan({ text: `${wordCount}${t('common.word-char')}`, cls: 'wn-immersive-chapter-count' });
					} else {
						countEl = itemEl.createSpan({ text: t('corkboard.wordcount-excluded'), cls: 'wn-immersive-chapter-count is-excluded' });
					}
					this.renderedCountEls.set(file.path, countEl);
				}

				const canToggleOverride = isManuscript && typeof this.plugin.immersiveManuscriptManager?.toggleChapterManuscriptOverride === 'function';
				const navigateToChapter = () => {
					if (this.isManuscriptMode() && typeof this.plugin.immersiveModeManager?.navigateManuscriptChapter === 'function') {
						void this.plugin.immersiveModeManager.navigateManuscriptChapter(file);
						this.plugin.immersiveModeManager.onMobileDirectoryChapterSelected?.();
						return;
					}
					const targetLeaf = this.getMainEditorLeaf();
					if (targetLeaf) {
						void targetLeaf.openFile(file, { active: true });
						this.plugin.immersiveModeManager?.onMobileDirectoryChapterSelected?.();
					}
				};

				let longPressTriggered = false;

				itemEl.addEventListener('click', (e) => {
					e.preventDefault();
					if (longPressTriggered) {
						longPressTriggered = false;
						return;
					}
					if (isFilteredOut) {
						return;
					}
					if (canToggleOverride && !isMobileDir) {
						const detail = (e as MouseEvent).detail;
						if (typeof detail === 'number' && detail >= 2) {
							this.cancelPendingClickTimer();
							return;
						}
						const win = this.containerEl?.ownerDocument?.defaultView;
						if (win && typeof win.setTimeout === 'function') {
							this.cancelPendingClickTimer();
							this.pendingClickWindow = win;
							this.pendingClickTimer = win.setTimeout(() => {
								this.pendingClickTimer = null;
								this.pendingClickWindow = null;
								if (!this.isClosed) {
									navigateToChapter();
								}
							}, 220);
							return;
						}
					}
					navigateToChapter();
				});

				if (canToggleOverride && !isMobileDir) {
					itemEl.addEventListener('dblclick', (e) => {
						e.preventDefault();
						e.stopPropagation();
						this.cancelPendingClickTimer();
						void this.handleToggleChapterOverride(file);
					});
				}

				if (canToggleOverride && isMobileDir) {
					let startX = 0;
					let startY = 0;
					const cancelLongPress = () => {
						this.cancelLongPressTimer();
					};
					itemEl.addEventListener('pointerdown', (e) => {
						if (typeof e.button === 'number' && e.button !== 0) return;
						longPressTriggered = false;
						startX = e.clientX ?? 0;
						startY = e.clientY ?? 0;
						this.cancelLongPressTimer();
						const win = this.containerEl?.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
						if (!win || typeof win.setTimeout !== 'function') return;
						this.longPressWindow = win;
						this.longPressTimer = win.setTimeout(() => {
							this.longPressTimer = null;
							this.longPressWindow = null;
							if (this.isClosed) return;
							longPressTriggered = true;
							void this.handleToggleChapterOverride(file);
						}, 500);
					});
					itemEl.addEventListener('pointermove', (e) => {
						if (this.longPressTimer === null) return;
						const dx = (e.clientX ?? startX) - startX;
						const dy = (e.clientY ?? startY) - startY;
						if (dx * dx + dy * dy > 100) {
							cancelLongPress();
						}
					});
					itemEl.addEventListener('pointerup', cancelLongPress);
					itemEl.addEventListener('pointercancel', cancelLongPress);
				}

				itemEl.addEventListener('contextmenu', (e) => {
					e.preventDefault();
					if (this.isMobileDirectoryMode()) {
						return;
					}
					
					let refLeaf = this.getReferenceViewLeaf();

					if (!refLeaf) {
						const mainLeaf = this.getMainEditorLeaf();
						const mdLeaves = this.app.workspace.getLeavesOfType('markdown');
						refLeaf = mdLeaves.find(l => l !== mainLeaf) || null;
					}

					if (!refLeaf) {
						const emptyLeaves = this.app.workspace.getLeavesOfType('empty');
						if (emptyLeaves.length > 0) {
							refLeaf = emptyLeaves[0];
						}
					}

					if (!refLeaf) {
						const mainLeaf = this.getMainEditorLeaf();
						if (mainLeaf) {
							refLeaf = this.app.workspace.createLeafBySplit(mainLeaf, 'vertical', false);
							refLeaf.containerEl.classList.add('wn-immersive-reference-view');
							this.plugin.immersiveModeManager?.registerImmersiveLeaf(refLeaf);
							
							if (!this.plugin.settings.immersive.immersiveRightSlots.includes('reference-view')) {
								this.plugin.settings.immersive.immersiveRightSlots.push('reference-view');
								void this.plugin.saveSettings();
							}
						}
					}
					
					if (refLeaf) {
						refLeaf.containerEl.classList.add('wn-immersive-reference-view');
						const imm = this.plugin.immersiveModeManager;
						if (imm && typeof imm.openReferenceFile === 'function') {
							void imm.openReferenceFile(file, refLeaf);
						} else {
							void refLeaf.openFile(file, { active: false, state: { mode: 'preview' } }).then(() => {
								if (refLeaf) {
									refLeaf.containerEl.classList.add('wn-immersive-reference-view');
									this.updateActiveHighlight();
								}
							});
						}
					}
				});
			}
		}
	}

	private cancelRetryTimer(): void {
		if (this.retryTimer !== null) {
			const win = this.retryWindow ?? this.containerEl?.ownerDocument?.defaultView;
			win?.clearTimeout(this.retryTimer);
			this.retryTimer = null;
			this.retryWindow = null;
		}
	}

	private cancelScrollRaf(): void {
		if (this.scrollRafId !== null) {
			const win = this.scrollRafWindow ?? this.containerEl?.ownerDocument?.defaultView;
			win?.cancelAnimationFrame(this.scrollRafId);
			this.scrollRafId = null;
			this.scrollRafWindow = null;
		}
	}

	private updateFileWordCount(file: TFile, count: number): void {
		if (this.isClosed) return;
		if (!this.plugin.settings.showExplorerCounts) return;

		const countEl = this.renderedCountEls.get(file.path);
		if (!countEl) return;

		if (this.plugin.cacheManager.isEligibleForWordCount(file)) {
			countEl.setText(`${count}${t('common.word-char')}`);
			countEl.removeClass('is-excluded');
		} else {
			countEl.setText(t('corkboard.wordcount-excluded'));
			countEl.addClass('is-excluded');
		}
	}

	async onClose() {
		this.isClosed = true;
		this.refreshGeneration++;
		this.cancelRetryTimer();
		this.cancelDebouncedRefreshTimer();
		this.cancelScrollRaf();
		this.cancelInteractionTimers();
		this.renderedCountEls.clear();
		this.renderedChapterMeta.clear();
	}

	private scheduleDebouncedRefresh(delayMs = 180): void {
		if (this.isClosed) return;
		this.cancelDebouncedRefreshTimer();
		const win = this.containerEl?.ownerDocument?.defaultView;
		if (win && typeof win.setTimeout === 'function') {
			this.debouncedRefreshWindow = win;
			this.debouncedRefreshTimer = win.setTimeout(() => {
				this.debouncedRefreshTimer = null;
				this.debouncedRefreshWindow = null;
				if (!this.isClosed) {
					void this.refresh();
				}
			}, delayMs);
			return;
		}
		void this.refresh();
	}

	private cancelDebouncedRefreshTimer(): void {
		if (this.debouncedRefreshTimer !== null) {
			const win = this.debouncedRefreshWindow ?? this.containerEl?.ownerDocument?.defaultView;
			win?.clearTimeout?.(this.debouncedRefreshTimer);
			this.debouncedRefreshTimer = null;
			this.debouncedRefreshWindow = null;
		}
	}

	private serializeLoreKey(lore: unknown): string {
		if (Array.isArray(lore)) {
			return lore
				.map(item => (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') ? String(item) : '')
				.join('\0');
		}
		if (typeof lore === 'string' || typeof lore === 'number' || typeof lore === 'boolean') {
			return String(lore);
		}
		return '';
	}

	private cancelPendingClickTimer(): void {
		if (this.pendingClickTimer !== null) {
			const win = this.pendingClickWindow ?? this.containerEl?.ownerDocument?.defaultView;
			win?.clearTimeout?.(this.pendingClickTimer);
			this.pendingClickTimer = null;
			this.pendingClickWindow = null;
		}
	}

	private cancelLongPressTimer(): void {
		if (this.longPressTimer !== null) {
			const win = this.longPressWindow ?? this.containerEl?.ownerDocument?.defaultView;
			win?.clearTimeout?.(this.longPressTimer);
			this.longPressTimer = null;
			this.longPressWindow = null;
		}
	}

	private cancelInteractionTimers(): void {
		this.cancelPendingClickTimer();
		this.cancelLongPressTimer();
	}

	private async handleToggleChapterOverride(file: TFile): Promise<void> {
		if (this.isClosed || !this.isManuscriptMode()) return;
		const manager = this.plugin.immersiveManuscriptManager;
		if (!manager?.toggleChapterManuscriptOverride) return;

		const result = await manager.toggleChapterManuscriptOverride(file);
		if (this.isClosed) return;

		if (result.action === 'included') {
			showPluginNotice(t('immersive.manuscript-override-included', { title: file.basename }));
		} else if (result.action === 'excluded') {
			showPluginNotice(t('immersive.manuscript-override-excluded', { title: file.basename }));
		} else {
			showPluginNotice(t('immersive.manuscript-override-cleared', { title: file.basename }));
		}

		this.plugin.immersiveModeManager?.handleManuscriptVisibleStatusesChanged?.();

		if (result.action === 'included' && typeof this.plugin.immersiveModeManager?.navigateManuscriptChapter === 'function') {
			await this.plugin.immersiveModeManager.navigateManuscriptChapter(file);
			this.plugin.immersiveModeManager.onMobileDirectoryChapterSelected?.();
		}
	}

	private isManuscriptMode(): boolean {
		if (!this.plugin.settings.immersive?.manuscriptModeEnabled) return false;
		if (!this.plugin.immersiveManuscriptManager) return false;
		if (typeof this.plugin.immersiveModeManager?.isManuscriptModeActive === 'function') {
			return this.plugin.immersiveModeManager.isManuscriptModeActive();
		}
		return true;
	}

	private isVisibleManuscriptChapter(file: TFile, activeFilePath: string | null): boolean {
		const manager = this.plugin.immersiveManuscriptManager;
		if (!manager) return false;
		if (typeof manager.isChapterVisibleInManuscript === 'function') {
			return manager.isChapterVisibleInManuscript(file, activeFilePath);
		}
		return manager.isEligibleManuscriptChapter(file);
	}

	private folderHasEligibleChapters(folder: TFolder): boolean {
		for (const child of folder.children) {
			if (child instanceof TFile && child.extension === 'md') {
				if (this.plugin.immersiveManuscriptManager?.isEligibleManuscriptChapter(child)) {
					return true;
				}
			} else if (child instanceof TFolder && this.folderHasEligibleChapters(child)) {
				return true;
			}
		}
		return false;
	}
}
