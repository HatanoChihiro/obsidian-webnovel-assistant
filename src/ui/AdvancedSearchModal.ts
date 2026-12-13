import type { App, TAbstractFile, WorkspaceLeaf } from 'obsidian';
import { Modal, Setting, TFolder, TFile, Vault, MarkdownView } from 'obsidian';
import type { AccurateCountSettings } from '../types/settings';
import { ChapterSorter } from '../services/ChapterSorter';
import { t } from '../i18n';
import { findBookRoot, type FindBookRootPlugin } from '../utils/path';
import { getMarkdownBodyRange, smartLocateAndHighlight } from '../utils/leaf';
import { Logger } from '../utils/Logger';

export type AdvancedSearchSettings = Pick<
	AccurateCountSettings,
	'advancedSearchQuery' | 'customSortOrder' | 'workspaceFolders' | 'loreFolderName' | 'timeline' | 'foreshadowing' | 'novelInfo'
>;

export interface AdvancedSearchModalPlugin extends FindBookRootPlugin {
	settings: AdvancedSearchSettings;
	lastFilePath?: string;
	saveSettings(): Promise<void>;
	getVaultMarkdownFiles(): TFile[];
	getTrackedMarkdownFiles(includeLore?: boolean): TFile[];
}

function buildLineStarts(content: string): number[] {
	const starts = [0];
	for (let i = 0; i < content.length; i++) {
		if (content.charCodeAt(i) === 10) {
			starts.push(i + 1);
		}
	}
	return starts;
}

interface PendingYieldWait {
	win: Window;
	timerId: number;
	resolve: () => void;
}

const SEARCH_RESULTS_PAGE_SIZE = 50;

export class AdvancedSearchModal extends Modal {
	plugin: AdvancedSearchModalPlugin;
	query: string = '';
	searchScope: 'global' | 'current' | 'custom' = 'current';
	selectedFolders: Set<string> = new Set();
	resultsContainer!: HTMLElement;
	customScopeContainer!: HTMLElement;
	private activeSearchId: number = 0;
	private pendingYields: Set<PendingYieldWait> = new Set();
	
	constructor(app: App, plugin: AdvancedSearchModalPlugin, private sourceLeaf: WorkspaceLeaf | null = null) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.plugin = plugin;
		this.query = this.plugin.settings.advancedSearchQuery || '';
	}

	private getOwnerWindow(): Window | null {
		return this.contentEl?.ownerDocument?.defaultView ?? null;
	}

	private cancelActiveSearch(): void {
		this.activeSearchId++;
		if (this.pendingYields.size > 0) {
			const pending = Array.from(this.pendingYields);
			this.pendingYields.clear();
			for (const entry of pending) {
				if (entry.timerId) {
					entry.win.clearTimeout(entry.timerId);
				}
				entry.resolve();
			}
		}
	}

	private async yieldToEventLoop(searchId: number): Promise<void> {
		if (searchId !== this.activeSearchId) return;
		const win = this.getOwnerWindow();
		if (!win) return;

		await new Promise<void>(resolve => {
			const entry: PendingYieldWait = {
				win,
				timerId: 0,
				resolve: () => {
					this.pendingYields.delete(entry);
					resolve();
				}
			};
			this.pendingYields.add(entry);
			entry.timerId = win.setTimeout(entry.resolve, 0);
		});
	}

	onOpen() {
		this.cancelActiveSearch();
		this.containerEl.addClass('wn-corner-modal-container');
		this.modalEl.addClass('wn-corner-modal');
		this.modalEl.addClass('wn-advanced-search-modal');
		Logger.info('[WebNovel-Debug] 高级搜索模态窗已开启, 当前搜索词:', this.query);
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(t('modal.advanced-search')).setHeading();

		const pinnedHeader = contentEl.createDiv({ cls: 'wn-modal-pinned-header' });

		// 搜索关键词
		new Setting(pinnedHeader)
			.setName(t('modal.search-keyword'))
			.setDesc(t('modal.search-keyword-desc'))
			.addText(text => {
				text.setPlaceholder(t('modal.search-keyword-placeholder'))
				.setValue(this.query)
				.onChange(value => {
					this.query = value;
				});
				
				text.inputEl.addEventListener('keydown', (e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						void this.executeSearch();
					}
				});
			});

		// 搜索范围选择
		new Setting(pinnedHeader)
			.setName(t('modal.search-scope'))
			.addDropdown(dropdown => {
				dropdown.addOption('global', t('modal.scope-global'));
				dropdown.addOption('current', t('modal.scope-current'));
				dropdown.addOption('custom', t('modal.scope-custom'));
				dropdown.setValue(this.searchScope);
				dropdown.onChange(value => {
					this.searchScope = value as 'global' | 'current' | 'custom';
					this.renderCustomScopeSettings(this.customScopeContainer);
				});
			});

		// 搜索按钮
		new Setting(pinnedHeader)
			.addButton(btn => btn
				.setButtonText(t('modal.start-search'))
				.setCta()
				.onClick(() => {
					void this.executeSearch();
				})
			);

		const body = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });

		// 自定义范围的选择区域
		this.customScopeContainer = body.createDiv('wn-advanced-search-custom-scope');
		this.renderCustomScopeSettings(this.customScopeContainer);

		// 搜索结果容器
		this.resultsContainer = body.createDiv('wn-advanced-search-results-container');
	}

	private renderCustomScopeSettings(container: HTMLElement) {
		container.empty();
		
		if (this.searchScope !== 'custom') {
			container.hide();
			return;
		}

		container.show();
		new Setting(container).setName(t('modal.select-folders-hint')).setHeading();
		
		const items = this.getTopLevelItems();
		
		if (items.length === 0) {
			container.createEl('p', { text: t('modal.no-top-level-folders'), cls: 'setting-item-description' });
			return;
		}

		// 为每个目录创建一个树形选择器
		const listContainer = container.createDiv({ cls: 'wn-advanced-search-folder-list' });

		for (const item of items) {
			if (item instanceof TFolder) {
				this.renderFolderTree(listContainer, item);
			} else if (item instanceof TFile) {
				this.renderFileTreeItem(listContainer, item);
			}
		}
		
		this.updateCheckboxStates();
	}

	private renderFolderTree(container: HTMLElement, folder: TFolder) {
		const hasChildren = folder.children.some(f => f instanceof TFolder || (f instanceof TFile && f.extension === 'md'));

		const itemContainer = container.createDiv({ cls: 'wn-advanced-search-tree-item' });
		
		const headerEl = itemContainer.createDiv({ cls: 'wn-advanced-search-tree-header' });
		
		let childrenContainer: HTMLElement | null = null;
		let childrenRendered = false;
		
		if (hasChildren) {
			const arrow = headerEl.createSpan({ text: '▶ ', cls: 'wn-advanced-search-tree-arrow' });
			
			childrenContainer = itemContainer.createDiv({ cls: 'wn-advanced-search-tree-children' });
			childrenContainer.hidden = true;

			arrow.addEventListener('click', () => {
				if (!childrenContainer) return;
				const isHidden = childrenContainer.hidden;
				if (isHidden) {
					if (!childrenRendered) {
						childrenRendered = true;
						const children = folder.children
							.filter(f => f instanceof TFolder || (f instanceof TFile && f.extension === 'md'))
							.sort((a, b) => this.compareFiles(a, b));
						for (const child of children) {
							if (child instanceof TFolder) {
								this.renderFolderTree(childrenContainer, child);
							} else if (child instanceof TFile) {
								this.renderFileTreeItem(childrenContainer, child);
							}
						}
						this.updateCheckboxStates(childrenContainer);
					}
					childrenContainer.hidden = false;
					arrow.innerText = '▼ ';
				} else {
					childrenContainer.hidden = true;
					arrow.innerText = '▶ ';
				}
			});
		} else {
			// 文件占位符，保持对齐
			headerEl.createSpan({ cls: 'wn-advanced-search-tree-spacer' });
		}
		
		const displayName = folder.isRoot() ? '/' : folder.name;
		const label = headerEl.createSpan({ text: displayName, cls: 'wn-advanced-search-tree-name' });
		if (folder instanceof TFolder) {
			label.addClass('wn-advanced-search-folder-name');
		}
		
		const checkbox = headerEl.createEl('input');
		checkbox.type = 'checkbox';
		checkbox.dataset.path = folder.path;
		checkbox.addClass('wn-advanced-search-checkbox');
		
		checkbox.addEventListener('change', () => {
			this.toggleSelection(folder, checkbox.checked);
		});
	}

	private renderFileTreeItem(container: HTMLElement, file: TFile) {
		const fileItem = container.createDiv({ cls: 'wn-advanced-search-tree-item' });
		const fileHeader = fileItem.createDiv({ cls: 'wn-advanced-search-tree-header' });
		
		fileHeader.createSpan({ cls: 'wn-advanced-search-tree-spacer' });
		
		const fileLabel = fileHeader.createSpan({ text: file.name, cls: 'wn-advanced-search-tree-name' });
		fileLabel.addClass('wn-advanced-search-file-name');
		
		const fileCheckbox = fileHeader.createEl('input');
		fileCheckbox.type = 'checkbox';
		fileCheckbox.dataset.path = file.path;
		fileCheckbox.addClass('wn-advanced-search-checkbox');
		
		fileCheckbox.addEventListener('change', () => {
			this.toggleSelection(file, fileCheckbox.checked);
		});
	}

	private toggleSelection(item: TAbstractFile, isChecked: boolean) {
		if (isChecked) {
			// 勾选该项及其所有子项
			const checkRecursively = (fileOrFolder: TAbstractFile) => {
				this.selectedFolders.add(fileOrFolder.path);
				if (fileOrFolder instanceof TFolder) {
					for (const child of fileOrFolder.children) {
						if (child instanceof TFolder || (child instanceof TFile && child.extension === 'md')) {
							checkRecursively(child);
						}
					}
				}
			};
			checkRecursively(item);
		} else {
			// 取消勾选该项及其所有子项
			const uncheckRecursively = (fileOrFolder: TAbstractFile) => {
				this.selectedFolders.delete(fileOrFolder.path);
				if (fileOrFolder instanceof TFolder) {
					for (const child of fileOrFolder.children) {
						if (child instanceof TFolder || (child instanceof TFile && child.extension === 'md')) {
							uncheckRecursively(child);
						}
					}
				}
			};
			uncheckRecursively(item);
			
			// 取消勾选所有父级目录（因为子项不再完整）
			let currentPath = item.path;
			while (currentPath.includes('/')) {
				currentPath = currentPath.substring(0, currentPath.lastIndexOf('/'));
				if (currentPath === '') break;
				this.selectedFolders.delete(currentPath);
			}
			this.selectedFolders.delete('/');
		}
		
		this.updateCheckboxStates();
	}

	private updateCheckboxStates(scopeEl: HTMLElement | null = this.customScopeContainer) {
		if (!scopeEl) return;
		const checkboxes = scopeEl.querySelectorAll('.wn-advanced-search-checkbox');
		checkboxes.forEach((cb: Element) => {
			const checkbox = cb as HTMLInputElement;
			const path = checkbox.dataset.path;
			if (!path) return;
			
			checkbox.checked = this.selectedFolders.has(path);
			checkbox.disabled = false;
			checkbox.title = '';
		});
	}

	private getTopLevelItems(): TAbstractFile[] {
		// 自定义范围应始终显示整个库的所有顶层文件夹和MD文件，让用户可以自由选择
		const rootItems: TAbstractFile[] = [];
		const root = this.app.vault.getRoot();
		
		for (const child of root.children) {
			if (child instanceof TFolder && !child.name.startsWith('.')) {
				rootItems.push(child);
			} else if (child instanceof TFile && child.extension === 'md' && !child.name.startsWith('.')) {
				rootItems.push(child);
			}
		}
		
		return rootItems;
	}

	private getSourceMarkdownView(): MarkdownView | null {
		const view = this.sourceLeaf?.view as (MarkdownView & { getViewType?: () => string }) | undefined;
		if (!view) return null;
		if (typeof view.getViewType === 'function' && view.getViewType() !== 'markdown') return null;
		return view.file ? view : null;
	}

	private getCurrentBookPath(): string | null {
		let activeView = this.getSourceMarkdownView();
		if (!activeView) {
			activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
		}
		
		if (!activeView) {
			const mdLeaves = this.app.workspace.getLeavesOfType('markdown');
			if (mdLeaves.length > 0) {
				const activeFile = this.app.workspace.getActiveFile();
				if (activeFile) {
					activeView = mdLeaves.find(l => (l.view as MarkdownView).file?.path === activeFile.path)?.view as MarkdownView;
				}
				if (!activeView && this.plugin.lastFilePath) {
					activeView = mdLeaves.find(l => (l.view as MarkdownView).file?.path === this.plugin.lastFilePath)?.view as MarkdownView;
				}
				if (!activeView) {
					activeView = (mdLeaves.find(l => (l.view as MarkdownView).file) || mdLeaves[0])?.view as MarkdownView;
				}
			}
		}

		if (!activeView || !activeView.file) return null;
		
		const root = findBookRoot(this.app, this.plugin, activeView.file);
		return root || null;
	}

	private getSearchLeaf(): WorkspaceLeaf | null {
		if (this.sourceLeaf && this.getSourceMarkdownView()) return this.sourceLeaf;
		const markdownLeaves = this.app.workspace.getLeavesOfType('markdown');
		return markdownLeaves.find(leaf => leaf.active) || markdownLeaves[0] || this.app.workspace.getLeaf(false);
	}

	private openSearchResult(file: TFile, snippet: {
		linesBefore: number;
		highlight: string;
		matchStart: number;
		matchEnd: number;
		startLoc: { line: number; ch: number };
		endLoc: { line: number; ch: number };
		prefix?: string;
		suffix?: string;
		contextPrefix?: string;
		contextSuffix?: string;
		occurrenceIndex?: number;
	}): void {
		Logger.info('[WebNovel-Debug] 点击搜索结果项:', {
			file: file.path,
			highlight: snippet.highlight,
			linesBefore: snippet.linesBefore,
			matchStart: snippet.matchStart,
			matchEnd: snippet.matchEnd,
			startLoc: snippet.startLoc,
			endLoc: snippet.endLoc,
			prefix: snippet.prefix,
			suffix: snippet.suffix,
			occurrenceIndex: snippet.occurrenceIndex,
			contextPrefix: snippet.contextPrefix,
			contextSuffix: snippet.contextSuffix
		});
		const leaf = this.getSearchLeaf();
		void smartLocateAndHighlight(this.app, file, [snippet.highlight], {
			preferredLeaf: leaf || undefined,
			fallbackLine: snippet.linesBefore,
			matchStartGlobal: snippet.matchStart,
			focusEditor: false,
			exactMatchState: {
				targetLine: snippet.linesBefore,
				matchStartGlobal: snippet.matchStart,
				matchEndGlobal: snippet.matchEnd,
				matchStartLoc: snippet.startLoc,
				matchEndLoc: snippet.endLoc,
				matchText: snippet.highlight,
				contextPrefix: snippet.contextPrefix,
				contextSuffix: snippet.contextSuffix,
				occurrenceIndex: snippet.occurrenceIndex
			}
		});
	}

	private async executeSearch() {
		this.cancelActiveSearch();
		const searchId = this.activeSearchId;

		if (this.query !== this.plugin.settings.advancedSearchQuery) {
			this.plugin.settings.advancedSearchQuery = this.query;
			Promise.resolve()
				.then(() => this.plugin.saveSettings())
				.catch(err => {
					Logger.error('[WebNovel-Debug] 保存高级搜索配置失败:', err);
				});
		}

		if (!this.query.trim()) {
			this.resultsContainer.empty();
			this.resultsContainer.createDiv({ text: t('modal.please-enter-keyword'), cls: 'wn-advanced-search-empty' });
			return;
		}

		this.resultsContainer.empty();
		this.resultsContainer.createDiv({ text: t('modal.searching'), cls: 'wn-advanced-search-loading' });

		try {
			// 1. 获取目标文件列表（按作用域直接枚举，避免非全局搜索时全库扫描）
			let targetFiles: TFile[] = [];

			if (this.searchScope === 'global') {
				targetFiles = this.plugin.getVaultMarkdownFiles();
			} else if (this.searchScope === 'current') {
				const bookPath = this.getCurrentBookPath();
				if (bookPath && bookPath !== '/') {
					const bookFolder = this.app.vault.getAbstractFileByPath(bookPath);
					if (bookFolder instanceof TFolder) {
						const list: TFile[] = [];
						Vault.recurseChildren(bookFolder, (child: TAbstractFile) => {
							if (child instanceof TFile && child.extension === 'md') {
								list.push(child);
							}
						});
						targetFiles = list;
					}
				} else {
					targetFiles = this.plugin.getTrackedMarkdownFiles(); // fallback
				}
			} else if (this.searchScope === 'custom') {
				if (this.selectedFolders.size > 0) {
					if (this.selectedFolders.has('/')) {
						targetFiles = this.plugin.getVaultMarkdownFiles();
					} else {
						const sortedPaths = Array.from(this.selectedFolders).sort((a, b) => a.length - b.length);
						const topLevelPaths: string[] = [];
						for (const p of sortedPaths) {
							if (!topLevelPaths.some(ancestor => p === ancestor || p.startsWith(ancestor + '/'))) {
								topLevelPaths.push(p);
							}
						}
						const seenPaths = new Set<string>();
						const list: TFile[] = [];
						for (const selectedPath of topLevelPaths) {
							const node = this.app.vault.getAbstractFileByPath(selectedPath);
							if (node instanceof TFolder) {
								Vault.recurseChildren(node, (child: TAbstractFile) => {
									if (child instanceof TFile && child.extension === 'md' && !seenPaths.has(child.path)) {
										seenPaths.add(child.path);
										list.push(child);
									}
								});
							} else if (node instanceof TFile && node.extension === 'md' && !seenPaths.has(node.path)) {
								seenPaths.add(node.path);
								list.push(node);
							}
						}
						targetFiles = list;
					}
				}
			}

			if (targetFiles.length === 0) {
				if (searchId !== this.activeSearchId) return;
				this.resultsContainer.empty();
				this.resultsContainer.createDiv({ text: t('modal.no-files-in-scope'), cls: 'wn-advanced-search-empty' });
				return;
			}

			// 2. 对目标文件进行排序（按章节或自定义顺序），保证搜索结果是有序的
			targetFiles.sort((a, b) => this.compareFiles(a, b));

			// 3. 执行全量文本搜索（仅限正文，自动排除 YAML Frontmatter）
			const cleanQuery = this.query.trim();
			const escapedQuery = cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			const searchPattern = escapedQuery.replace(/\s+/g, '\\s+');
			const searchRegex = new RegExp(searchPattern, 'gi');

			const results: {
				file: TFile;
				snippets: {
					linesBefore: number;
					prefix: string;
					highlight: string;
					suffix: string;
					matchStart: number;
					matchEnd: number;
					startLoc: { line: number; ch: number };
					endLoc: { line: number; ch: number };
					contextPrefix: string;
					contextSuffix: string;
					occurrenceIndex: number;
				}[];
				totalMatches: number;
			}[] = [];

			let filesSinceYield = 0;
			let matchesSinceYield = 0;

			for (let i = 0; i < targetFiles.length; i++) {
				if (searchId !== this.activeSearchId) return;
				const file = targetFiles[i];
				const rawContent = await this.app.vault.cachedRead(file);
				if (searchId !== this.activeSearchId) return;

				searchRegex.lastIndex = 0;
				if (!searchRegex.test(rawContent)) {
					filesSinceYield++;
					if (filesSinceYield >= 25) {
						filesSinceYield = 0;
						await this.yieldToEventLoop(searchId);
						if (searchId !== this.activeSearchId) return;
					}
					continue;
				}

				const content = rawContent.replace(/\r\n/g, '\n');
				const bodyRange = getMarkdownBodyRange(content);
				const lineStarts = buildLineStarts(content);
				let lineCursor = 0;

				searchRegex.lastIndex = 0;
				const snippets: {
					linesBefore: number;
					prefix: string;
					highlight: string;
					suffix: string;
					matchStart: number;
					matchEnd: number;
					startLoc: { line: number; ch: number };
					endLoc: { line: number; ch: number };
					contextPrefix: string;
					contextSuffix: string;
					occurrenceIndex: number;
				}[] = [];

				let execMatch: RegExpExecArray | null = null;
				let occurrenceIdx = 0;

				while ((execMatch = searchRegex.exec(content)) !== null) {
					const start = execMatch.index;
					const text = execMatch[0];
					const end = start + text.length;

					if (start >= bodyRange.startOffset) {
						while (lineCursor + 1 < lineStarts.length && lineStarts[lineCursor + 1] <= start) {
							lineCursor++;
						}
						const targetLine = lineCursor;
						const startCh = start - lineStarts[targetLine];

						let newlineCount = 0;
						for (let j = 0; j < text.length; j++) {
							if (text.charCodeAt(j) === 10) newlineCount++;
						}
						const endLine = targetLine + newlineCount;
						const lastNl = text.lastIndexOf('\n');
						const endCh = newlineCount === 0 ? startCh + text.length : text.length - 1 - lastNl;

						const snippetStart = Math.max(bodyRange.startOffset, start - 20);
						const snippetEnd = Math.min(content.length, end + 20);

						const prefix = content.substring(snippetStart, start).replace(/\n/g, ' ');
						const highlight = text.replace(/\n/g, ' ');
						const suffix = content.substring(end, snippetEnd).replace(/\n/g, ' ');

						const contextPrefixStart = Math.max(bodyRange.startOffset, start - 30);
						const contextPrefix = content.substring(contextPrefixStart, start).replace(/\n/g, ' ');
						const contextSuffix = content.substring(end, Math.min(content.length, end + 30)).replace(/\n/g, ' ');

						snippets.push({
							linesBefore: targetLine,
							prefix,
							highlight,
							suffix,
							matchStart: start,
							matchEnd: end,
							startLoc: { line: targetLine, ch: startCh },
							endLoc: { line: endLine, ch: endCh },
							contextPrefix,
							contextSuffix,
							occurrenceIndex: occurrenceIdx++
						});

						if (snippets.length % 50 === 0) {
							await this.yieldToEventLoop(searchId);
							if (searchId !== this.activeSearchId) return;
						}
					}

					if (text.length === 0) {
						searchRegex.lastIndex++;
					}
				}

				if (snippets.length > 0) {
					results.push({ file, snippets, totalMatches: snippets.length });
				}

				matchesSinceYield += snippets.length;
				filesSinceYield++;
				if (filesSinceYield >= 25 || matchesSinceYield >= 50) {
					filesSinceYield = 0;
					matchesSinceYield = 0;
					await this.yieldToEventLoop(searchId);
					if (searchId !== this.activeSearchId) return;
				}
			}

			if (searchId !== this.activeSearchId) return;

			// 4. 渲染结果
			this.renderSearchResults(results, searchId);
		} catch (err) {
			if (searchId !== this.activeSearchId) return;
			Logger.error('[WebNovel-Debug] 高级搜索执行失败:', err);
			this.resultsContainer.empty();
			this.resultsContainer.createDiv({ text: t('common.error-loading'), cls: 'wn-advanced-search-empty' });
		}
	}

	private renderSearchResults(
		results: {
			file: TFile;
			snippets: {
				linesBefore: number;
				prefix: string;
				highlight: string;
				suffix: string;
				matchStart: number;
				matchEnd: number;
				startLoc: { line: number; ch: number };
				endLoc: { line: number; ch: number };
				contextPrefix?: string;
				contextSuffix?: string;
				occurrenceIndex?: number;
			}[];
			totalMatches: number;
		}[],
		searchId?: number
	): void {
		if (searchId !== undefined && searchId !== this.activeSearchId) return;
		this.resultsContainer.empty();

		if (results.length === 0) {
			this.resultsContainer.createDiv({ text: t('modal.no-results'), cls: 'wn-advanced-search-empty' });
			return;
		}

		this.resultsContainer.createDiv({
			text: t('modal.found-matching-files', { count: results.length }),
			cls: 'wn-advanced-search-summary'
		});

		const listEl = this.resultsContainer.createDiv({ cls: 'wn-advanced-search-results-list' });
		const totalRenderableMatches = results.reduce((sum, item) => sum + item.snippets.length, 0);
		let fileIndex = 0;
		let snippetIndex = 0;
		let renderedMatches = 0;
		let currentFileEl: HTMLElement | null = null;
		let currentFileIdx = -1;
		let loadMoreWrap: HTMLElement | null = null;

		const renderNextPage = (): void => {
			if (searchId !== undefined && searchId !== this.activeSearchId) return;
			if (loadMoreWrap) {
				loadMoreWrap.remove();
				loadMoreWrap = null;
			}

			let pageRendered = 0;
			while (fileIndex < results.length && pageRendered < SEARCH_RESULTS_PAGE_SIZE) {
				const result = results[fileIndex];
				if (currentFileIdx !== fileIndex || !currentFileEl) {
					currentFileEl = listEl.createDiv({ cls: 'wn-advanced-search-file-item' });
					currentFileEl.createDiv({
						text: `${result.file.basename} (${t('modal.matches-count', { count: result.totalMatches })})`,
						cls: 'wn-advanced-search-file-title'
					});
					currentFileIdx = fileIndex;
				}

				while (snippetIndex < result.snippets.length && pageRendered < SEARCH_RESULTS_PAGE_SIZE) {
					const snippet = result.snippets[snippetIndex];
					const matchEl = currentFileEl.createDiv({ cls: 'wn-advanced-search-match-item' });
					matchEl.createSpan({ text: '...' + snippet.prefix });
					matchEl.createSpan({ text: snippet.highlight, cls: 'wn-advanced-search-highlight' });
					matchEl.createSpan({ text: snippet.suffix + '...' });

					// 点击跳转
					matchEl.addEventListener('click', (e) => {
						e.stopPropagation();
						this.resultsContainer.querySelectorAll('.wn-advanced-search-match-item.is-selected').forEach(el => el.classList.remove('is-selected'));
						matchEl.classList.add('is-selected');
						this.openSearchResult(result.file, snippet);
					});

					snippetIndex++;
					renderedMatches++;
					pageRendered++;
				}

				if (snippetIndex >= result.snippets.length) {
					if (result.totalMatches > result.snippets.length) {
						currentFileEl.createDiv({
							text: t('modal.more-matches', { count: result.totalMatches - result.snippets.length }),
							cls: 'wn-advanced-search-match-more'
						});
					}
					fileIndex++;
					snippetIndex = 0;
					currentFileEl = null;
					currentFileIdx = -1;
				}
			}

			const remaining = totalRenderableMatches - renderedMatches;
			if (remaining > 0) {
				loadMoreWrap = this.resultsContainer.createDiv({ cls: 'wn-advanced-search-load-more-wrap' });
				const loadMoreBtn = loadMoreWrap.createEl('button', {
					cls: 'wn-advanced-search-load-more',
					text: t('modal.load-more-results', { remaining })
				});
				loadMoreBtn.type = 'button';
				loadMoreBtn.addEventListener('click', () => {
					renderNextPage();
				});
			}
		};

		renderNextPage();
	}

	onClose() {
		this.cancelActiveSearch();
		const { contentEl } = this;
		contentEl.empty();
	}

	/**
	 * 统一的排序逻辑，用于搜索结果和自定义范围的目录树
	 */
	private compareFiles(a: TAbstractFile, b: TAbstractFile): number {
		// 1. 自定义拖拽排序优先
		const customOrder = this.plugin.settings.customSortOrder || {};
		const orderA = customOrder[a.path];
		const orderB = customOrder[b.path];
		
		if (orderA !== undefined && orderB !== undefined) return orderA - orderB;
		if (orderA !== undefined) return -1;
		if (orderB !== undefined) return 1;

		// 2. 智能章节排序 (自带文件夹优先判断)
		const chapterCompare = ChapterSorter.compareFiles(a, b);
		if (chapterCompare !== 0) {
			return chapterCompare;
		}

		// 3. 自然排序兜底
		return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
	}
}
