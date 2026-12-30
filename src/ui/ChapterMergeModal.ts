import { showPluginNotice, showWarningNotice } from '../services/PluginNoticeService';
import { ChapterMergePreview } from './ChapterMergePreview';
import type { App, TFolder } from 'obsidian';
import { Modal, setIcon, setTooltip } from 'obsidian';
import { t } from '../i18n';
import type { ChapterMergeItem, ChapterMergeManager } from '../services/ChapterMergeManager';
import { ChapterMergeSelection } from '../services/ChapterMergeSelection';
import type { TypographyManager } from '../services/TypographyManager';
import { highlightPersistentTarget, cancelHighlightTracker } from '../utils/preciseTextHighlight';
import { Logger } from '../utils/Logger';

/**
 * 选中文本右键修改弹窗 (SelectionRevisionModal)
 */
class SelectionRevisionModal extends Modal {
	private focusTimer: number | null = null;
	private focusTimerWindow: Window | null = null;

	constructor(
		app: App,
		private originalText: string,
		private onSubmit: (newText: string, noteText: string) => void
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-pinned-shell');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('wn-merge-selection-modal');

		const header = contentEl.createDiv({ cls: 'wn-merge-modal-header' });
		header.createDiv({ text: t('merge.selection-title'), cls: 'wn-merge-modal-title' });

		const body = contentEl.createDiv({ cls: 'wn-merge-selection-body wn-modal-scroll-body' });

		// 1. 原文展示
		const origBox = body.createDiv({ cls: 'wn-merge-rev-orig-text' });
		origBox.createSpan({ text: t('merge.revision-original', { text: this.originalText }) });

		// 2. 修改后新文本
		body.createEl('label', { text: t('merge.revision-new-label'), cls: 'wn-setting-label' });
		const newInput = body.createEl('textarea', { cls: 'wn-merge-revision-input' });
		newInput.value = this.originalText;

		// 3. 修稿思考备注
		body.createEl('label', { text: t('merge.revision-note-label'), cls: 'wn-setting-label' });
		const noteInput = body.createEl('textarea', { cls: 'wn-merge-revision-note-textarea' });
		noteInput.placeholder = t('merge.revision-note-placeholder');

		// 4. 按钮组
		const btnRow = contentEl.createDiv({ cls: 'wn-base-button-container wn-modal-pinned-footer' });
		const cancelBtn = btnRow.createEl('button', { text: t('common.cancel') });
		cancelBtn.onclick = () => this.close();

		const confirmBtn = btnRow.createEl('button', { text: t('common.confirm'), cls: 'mod-cta' });
		confirmBtn.onclick = () => {
			const val = newInput.value.trim();
			if (val && val !== this.originalText) {
				this.onSubmit(val, noteInput.value.trim());
				this.close();
			} else {
				showPluginNotice(t('notice.select-text-first'));
			}
		};

		const ownerWin = contentEl.ownerDocument?.defaultView ?? window;
		this.focusTimerWindow = ownerWin;
		this.focusTimer = ownerWin.setTimeout(() => {
			this.focusTimer = null;
			newInput.focus();
			newInput.select();
		}, 50);
	}

	onClose(): void {
		if (this.focusTimer !== null) {
			(this.focusTimerWindow ?? window).clearTimeout(this.focusTimer);
			this.focusTimer = null;
			this.focusTimerWindow = null;
		}
		this.contentEl.empty();
	}
}

/**
 * 精准词句级修订记录结构 (Explicit Snippet Revision)
 */
export interface ExplicitRevisionRecord {
	/** 唯一修订 ID */
	id: string;
	/** 属于哪个章节条目 */
	item: ChapterMergeItem;
	/** 修改前选中的原文片段 */
	originalText: string;
	/** 修改后的新文本片段 */
	currentText: string;
	/** 作者思考/批注备注 */
	noteText: string;
	/** 创建时间戳 */
	timestamp: number;
}

export interface ChapterMergeModalPlugin {
	typographyManager: Pick<TypographyManager, 'registerPreviewElement' | 'unregisterPreviewElement'>;
	chapterMergeManager: Pick<
		ChapterMergeManager,
		'loadFolderChapters' | 'loadDraft' | 'saveDraft' | 'saveToOriginalFiles' | 'clearDraft' | 'exportMergedDocument'
	>;
	calculateAccurateWords(text: string): number;
}

/**
 * 章节合并与原稿无缝预览 Modal (ChapterMergeModal)
 *
 * 【Word 风格修订模式与三栏设计】
 * 1. 左栏 (220px): 目录大纲 (TOC Navigator)，支持平滑滚动定位、搜索过滤与修改标记。
 * 2. 中栏 (Flex 1): 原稿正文无缝流 (Seamless Content Stream)，纯粹高保真文本阅读与精准选中文本右键标注；
 *    仅针对被修改的具体词句进行下划高亮 Target Span 包裹，绝不下划包裹整段。
 * 3. 右栏 (320px): Word 风格批注侧栏 (Track Changes Revision Sidebar)，
 *    点击修订卡片可精准将正文高亮处滚动至中央并触发脉冲高亮闪烁，界面整洁无虚线干扰。
 * 4. 底部 Footer: 钉底固定在 modalEl 根节点，保证【应用覆盖原文】【导出合并文档】100% 显眼固定。
 */
export class ChapterMergeModal extends Modal {
	private plugin: ChapterMergeModalPlugin;
	private folder: TFolder;
	private items: ChapterMergeItem[] = [];
	private filteredItems: ChapterMergeItem[] = [];
	private chapterSelection: ChapterMergeSelection = new ChapterMergeSelection();
	private searchQuery: string = '';
	/** 是否合并文档标题 (默认开启) */
	private includeTitles: boolean = true;

	/** 内存记录的词句级精准修订映射 (itemFilePath -> ExplicitRevisionRecord[]) */
	private explicitRevisionsMap: Map<string, ExplicitRevisionRecord[]> = new Map();

	// DOM 引用
	private statsEl!: HTMLElement;
	private selectionCountEl!: HTMLElement;
	private bulkSelectBtn!: HTMLButtonElement;
	private bulkDeselectBtn!: HTMLButtonElement;
	private exportBtn!: HTMLButtonElement;
	private applyExportBtn!: HTMLButtonElement;
	private tocContainerEl!: HTMLElement;
	private previewContainerEl!: HTMLElement;
	private annotationContainerEl!: HTMLElement;
	private bodyContainerEl!: HTMLElement;
	/** 当前中栏视口正文对应的章节文件路径 key */
	private scrollObserver: IntersectionObserver | null = null;
	private activeChapterFilePath: string = '';

	/** 是否正在执行提交保存操作，防止重复关闭拦截 */
	private isSubmitting: boolean = false;
	private typographyPreviewElement: HTMLElement | null = null;
	private loadController: AbortController | null = null;
	private preview: ChapterMergePreview | null = null;
	private wordCounts = new Map<string, { body: string; count: number }>();

	private getWordCount(item: ChapterMergeItem): number {
		const cached = this.wordCounts.get(item.file.path);
		if (cached?.body === item.currentBody) return cached.count;
		const count = this.plugin.calculateAccurateWords(item.currentBody);
		this.wordCounts.set(item.file.path, { body: item.currentBody, count });
		return count;
	}

	constructor(app: App, plugin: ChapterMergeModalPlugin, folder: TFolder) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-pinned-shell');
		this.plugin = plugin;
		this.folder = folder;
	}

	async onOpen(): Promise<void> {
		const { contentEl, modalEl } = this;
		contentEl.empty();

		// 为 Modal 根容器添加三栏宽屏 CSS 类名，并接入排版设置实时刷新
		modalEl.addClass('wn-merge-modal-window');
		contentEl.addClass('wn-merge-modal-content');
		this.typographyPreviewElement = modalEl;
		this.plugin.typographyManager.registerPreviewElement(modalEl);

		// 加载章节数据
		const controller = new AbortController();
		this.loadController?.abort();
		this.loadController = controller;
		this.renderHeader(contentEl);
		const loading = contentEl.createDiv({ cls: 'wn-merge-loading', text: t('merge.loading') });
		loading.setAttribute('role', 'status');
		try {
			const items = await this.plugin.chapterMergeManager.loadFolderChapters(this.folder, controller.signal);
			if (controller.signal.aborted || this.loadController !== controller) return;
			this.items = items;
			await this.checkAndApplyDraft(controller.signal);
			if (controller.signal.aborted || this.loadController !== controller) return;
		} catch (error) {
			if (controller.signal.aborted || this.loadController !== controller) return;
			Logger.error('[ChapterMerge] Load failed:', error);
			loading.setText(t('merge.load-failed'));
			return;
		}
		loading.remove?.();
		this.filteredItems = [...this.items];
		this.chapterSelection.initialize(this.items);
		if (this.items.length > 0) {
			this.activeChapterFilePath = encodeURIComponent(this.items[0].file.path);
		}


		// 2. 渲染主三栏内容区 (左:大纲 | 中:正文流 | 右:Word风格修订侧栏)
		this.bodyContainerEl = contentEl.createDiv({ cls: 'wn-merge-modal-body' });
		this.renderTocPane(this.bodyContainerEl);
		this.renderPreviewPane(this.bodyContainerEl);
		this.renderAnnotationPane(this.bodyContainerEl);

		// 3. 渲染底部按钮栏（直接挂载在 modalEl 根节点，绝对不被滚动遮挡）
		this.renderFooter(modalEl);

		// 初始化数据统计显示
		this.updateStats();
	}

	/**
	 * 检查并静默自动恢复草稿（含修改正文与词句级批注修订卡片）
	 */
	private async checkAndApplyDraft(signal: AbortSignal): Promise<void> {
		const draft = await this.plugin.chapterMergeManager.loadDraft(this.folder.path);
		if (signal.aborted || !draft || (!draft.items && !draft.revisions)) return;

		if (draft.items) {
			for (const item of this.items) {
				const saved = draft.items[item.file.path];
				if (saved) {
					item.currentBody = saved.currentBody;
					item.annotation = saved.annotation;
					item.isModified = (item.currentBody !== item.originalBody || item.annotation !== item.originalAnnotation);
				}
			}
		}

		// 恢复词句级精准修订卡片与批注
		if (draft.revisions) {
			this.explicitRevisionsMap.clear();
			for (const item of this.items) {
				const revs = draft.revisions[item.file.path];
				if (revs && revs.length > 0) {
					const restoredRevs: ExplicitRevisionRecord[] = revs.map(r => ({
						id: r.id,
						item,
						originalText: r.originalText,
						currentText: r.currentText,
						noteText: r.noteText,
						timestamp: r.timestamp
					}));
					this.explicitRevisionsMap.set(item.file.path, restoredRevs);
					item.isModified = true;
				}
			}
		}
	}

	/**
	 * 渲染头部统计与标题
	 */
	private renderHeader(container: HTMLElement): void {
		const headerEl = container.createDiv({ cls: 'wn-merge-modal-header' });

		const titleEl = headerEl.createDiv({
			text: t('merge.modal-title', { name: this.folder.name }),
			cls: 'wn-merge-modal-title'
		});
		setIcon(titleEl.createSpan({ cls: 'wn-merge-title-icon' }), 'book-open');

		this.statsEl = headerEl.createDiv({ cls: 'wn-merge-stats-badge' });
	}

	/**
	 * 1. 渲染左侧目录大纲栏 (TOC Pane)
	 */
	private renderTocPane(container: HTMLElement): void {
		const tocPane = container.createDiv({ cls: 'wn-merge-toc-pane' });

		// 搜索过滤框
		const searchWrapper = tocPane.createDiv({ cls: 'wn-merge-search-wrapper' });
		const searchIcon = searchWrapper.createSpan({ cls: 'wn-merge-search-icon' });
		setIcon(searchIcon, 'search');

		const searchInput = searchWrapper.createEl('input', {
			type: 'text',
			placeholder: t('merge.search-placeholder'),
			cls: 'wn-merge-search-input'
		});

		searchInput.oninput = () => {
			this.searchQuery = searchInput.value.trim().toLowerCase();
			this.filterTocList();
		};

		// 批量操作与已选计数工具条
		const toolbar = tocPane.createDiv({ cls: 'wn-merge-toc-toolbar' });

		this.selectionCountEl = toolbar.createSpan({ cls: 'wn-merge-selection-counter' });

		const btnGroup = toolbar.createDiv({ cls: 'wn-merge-bulk-actions' });
		this.bulkSelectBtn = btnGroup.createEl('button', { cls: 'wn-merge-btn-bulk' });
		this.bulkDeselectBtn = btnGroup.createEl('button', { cls: 'wn-merge-btn-bulk' });

		this.bulkSelectBtn.onclick = () => {
			this.chapterSelection.selectAll(this.filteredItems);
			this.updateTocCheckboxes();
			this.updateSelectionUI();
		};

		this.bulkDeselectBtn.onclick = () => {
			this.chapterSelection.deselectAll(this.filteredItems);
			this.updateTocCheckboxes();
			this.updateSelectionUI();
		};

		this.updateBulkToolbar();

		// 目录列表容器
		this.tocContainerEl = tocPane.createDiv({ cls: 'wn-merge-toc-list' });
		this.renderTocItems();
		this.updateSelectionUI();
	}

	/**
	 * 过滤目录大纲列表
	 */
	private filterTocList(): void {
		if (!this.searchQuery) {
			this.filteredItems = [...this.items];
		} else {
			this.filteredItems = this.items.filter(item =>
				item.title.toLowerCase().includes(this.searchQuery) ||
				item.volumeName.toLowerCase().includes(this.searchQuery)
			);
		}
		this.chapterSelection.resetAnchor();
		this.updateBulkToolbar();
		this.renderTocItems();
	}

	/**
	 * 更新批量选择按钮文案与提示
	 */
	private updateBulkToolbar(): void {
		const isFiltered = this.searchQuery.length > 0;
		if (this.bulkSelectBtn) {
			this.bulkSelectBtn.setText(isFiltered ? t('merge.bulk-select-filtered') : t('merge.bulk-select-all'));
			setTooltip(this.bulkSelectBtn, isFiltered ? t('merge.bulk-filtered-hint') : t('merge.bulk-all-hint'));
		}
		if (this.bulkDeselectBtn) {
			this.bulkDeselectBtn.setText(isFiltered ? t('merge.bulk-deselect-filtered') : t('merge.bulk-deselect-all'));
			setTooltip(this.bulkDeselectBtn, isFiltered ? t('merge.bulk-filtered-hint') : t('merge.bulk-all-hint'));
		}
	}

	/**
	 * 渲染目录大纲项列表
	 */
	private renderTocItems(): void {
		this.tocContainerEl.empty();
		let lastVolume = '';

		for (const item of this.filteredItems) {
			// 卷标题分隔
			if (item.volumeName && item.volumeName !== lastVolume) {
				lastVolume = item.volumeName;
				const volEl = this.tocContainerEl.createDiv({ cls: 'wn-merge-toc-volume' });
				const volIcon = volEl.createSpan({ cls: 'wn-merge-vol-icon' });
				setIcon(volIcon, 'folder');
				volEl.createSpan({ text: lastVolume });
			}

			// 章节条目
			const pathKey = encodeURIComponent(item.file.path);
			const itemEl = this.tocContainerEl.createDiv({ cls: 'wn-merge-toc-item' });
			itemEl.setAttribute('data-filepath', pathKey);

			if (pathKey === this.activeChapterFilePath) {
				itemEl.addClass('is-active');
			}
			if (item.isModified) {
				itemEl.addClass('is-modified');
			}

			// 复选框
			const checkbox = itemEl.createEl('input', {
				type: 'checkbox',
				cls: 'wn-merge-toc-checkbox'
			});
			checkbox.checked = this.chapterSelection.isSelected(item.file.path);
			checkbox.setAttribute('aria-label', t('merge.select-chapter', { title: item.title }));

			checkbox.onclick = (e: MouseEvent) => {
				e.stopPropagation();
				this.handleChapterCheckboxClick(item.file.path, checkbox.checked, e.shiftKey);
			};

			const dotEl = itemEl.createSpan({ cls: 'wn-merge-status-dot' });
			if (item.isModified) {
				dotEl.addClass('active');
			}

			itemEl.createSpan({ text: item.title, cls: 'wn-merge-toc-title' });
			if (item.isModified) {
				itemEl.createSpan({ text: t('merge.status-modified'), cls: 'wn-merge-toc-mod-tag' });
			}

			// 点击平滑定位中间正文及右侧批注
			itemEl.onclick = () => {
				this.activeChapterFilePath = pathKey;
				this.updateActiveTocHighlight();
				const cardEl = this.preview?.ensure(item.file.path);
				if (cardEl) {
					cardEl.scrollIntoView({ behavior: 'auto', block: 'start' });
				}
				const annoCard = this.annotationContainerEl.querySelector(`[data-anno-filepath="${pathKey}"]`);
				if (annoCard) {
					annoCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
				}
			};
		}
	}

	/**
	 * 单个章节复选框点击处理（包含 Shift 区间连选）
	 */
	private handleChapterCheckboxClick(path: string, isChecked: boolean, isShift: boolean): void {
		this.chapterSelection.handleCheckboxClick(path, isShift, this.filteredItems, isChecked);
		this.updateTocCheckboxes();
		this.updateSelectionUI();
	}

	/**
	 * 仅同步更新 TOC 中所有复选框状态（不重绘正文流）
	 */
	private updateTocCheckboxes(): void {
		if (!this.tocContainerEl) return;
		const items = this.tocContainerEl.querySelectorAll<HTMLElement>('.wn-merge-toc-item');
		items.forEach(el => {
			const pathKey = el.getAttribute('data-filepath');
			if (!pathKey) return;
			const filePath = decodeURIComponent(pathKey);
			const cb = el.querySelector<HTMLInputElement>('.wn-merge-toc-checkbox');
			if (cb) {
				cb.checked = this.chapterSelection.isSelected(filePath);
			}
		});
	}

	/**
	 * 更新底部导出按钮与计数器状态
	 */
	private updateSelectionUI(): void {
		const selectedCount = this.chapterSelection.getSelectedCount();
		const totalCount = this.items.length;

		if (this.selectionCountEl) {
			this.selectionCountEl.setText(t('merge.selected-counter', {
				selected: String(selectedCount),
				total: String(totalCount)
			}));
		}

		if (this.exportBtn) {
			this.exportBtn.disabled = this.isSubmitting || selectedCount === 0;
		}
		if (this.applyExportBtn) {
			this.applyExportBtn.disabled = this.isSubmitting || selectedCount === 0;
		}
	}

	/**
	 * 2. 渲染中间无缝正文预览流 (Main Preview Stream)
	 */
	private renderPreviewPane(container: HTMLElement): void {
		this.previewContainerEl = container.createDiv({ cls: 'wn-merge-preview-pane' });
		this.renderPreviewCards();
		this.setupTocScrollSync();
	}

	/**
	 * 设置正文流滚动与左侧 TOC 大纲的实时当前章节高亮联动
	 */
	private setupTocScrollSync(): void {
		this.scrollObserver?.disconnect();
		const Observer = this.previewContainerEl.ownerDocument?.defaultView?.IntersectionObserver;
		if (!Observer) return;
		const visible = new Set<HTMLElement>();
		const observer = new Observer(entries => {
			if (this.scrollObserver !== observer || this.loadController?.signal.aborted) return;
			for (const entry of entries) {
				if (entry.isIntersecting) visible.add(entry.target as HTMLElement);
				else visible.delete(entry.target as HTMLElement);
			}
			const top = this.previewContainerEl.getBoundingClientRect().top;
			let current: HTMLElement | undefined;
			let minDistance = Infinity;
			for (const el of visible) {
				const distance = Math.abs(el.getBoundingClientRect().top - top);
				if (distance < minDistance) {
					minDistance = distance;
					current = el;
				}
			}
			const path = current?.getAttribute('data-filepath');
			if (path && path !== this.activeChapterFilePath) {
				this.activeChapterFilePath = path;
				this.updateActiveTocHighlight();
			}
		}, { root: this.previewContainerEl, rootMargin: '0px 0px -70% 0px' });
		this.scrollObserver = observer;
		this.previewContainerEl.querySelectorAll('.wn-merge-chapter-card').forEach(card => this.scrollObserver?.observe(card));
	}

	/**
	 * 更新左侧 TOC 目录高亮与平滑滚动可见性
	 */
	private updateActiveTocHighlight(): void {
		if (!this.tocContainerEl) return;

		const allItems = this.tocContainerEl.querySelectorAll<HTMLElement>('.wn-merge-toc-item');
		allItems.forEach(el => {
			const path = el.getAttribute('data-filepath');
			if (path === this.activeChapterFilePath) {
				el.addClass('is-active');
				el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
			} else {
				el.removeClass('is-active');
			}
		});
	}

	/**
	 * 绑定全章节正文选中文本右键菜单修改事件
	 */
	private bindContextMenuRevision(containerEl: HTMLElement, item: ChapterMergeItem): void {
		containerEl.oncontextmenu = (e: MouseEvent) => {
			const sel = activeWindow.getSelection() || window.getSelection();
			const selectedText = sel ? sel.toString().trim() : '';

			if (selectedText && selectedText.length > 0) {
				e.preventDefault();
				e.stopPropagation();

				new SelectionRevisionModal(this.app, selectedText, (newText, noteText) => {
					// 1. 将正文中选中的具体词句替换为 newText
					item.currentBody = item.currentBody.replace(selectedText, newText);
					if (noteText) {
						item.annotation = noteText;
					}
					item.isModified = (item.currentBody !== item.originalBody || item.annotation !== item.originalAnnotation);

					// 2. 添加精准的词句级修订记录
					const revs = this.explicitRevisionsMap.get(item.file.path) || [];
					const newRev: ExplicitRevisionRecord = {
						id: `rev-${encodeURIComponent(item.file.path)}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
						item,
						originalText: selectedText,
						currentText: newText,
						noteText,
						timestamp: Date.now()
					};
					revs.push(newRev);
					this.explicitRevisionsMap.set(item.file.path, revs);

					this.updateStats();
					this.renderTocItems();
					this.refreshChapter(item);
					this.renderRevisionCards();
					this.plugin.chapterMergeManager.saveDraft(this.folder.path, this.items, this.explicitRevisionsMap);
				}).open();
			}
		};
	}

	/**
	 * 渲染正文高亮 Target Span 与段落（精准高亮被修改的具体词句，绝不下划包裹一整段）
	 */
	private renderChapterRenderView(containerEl: HTMLElement, item: ChapterMergeItem): void {
		containerEl.empty();

		const chapRevisions = this.explicitRevisionsMap.get(item.file.path) || [];
		const lines = item.currentBody.split(/\r?\n/);

		// 如果本章没有精准修订记录，按标准段落 `<p class="wn-merge-para">` 渲染（支持真实 CSS 缩进与选中文本）
		if (chapRevisions.length === 0) {
			for (const line of lines) {
				const p = containerEl.createEl('p', { cls: 'wn-merge-para' });
				if (line.trim().length > 0) {
					p.setText(line);
				} else {
					p.addClass('wn-merge-para-empty');
					p.setText('\u00A0');
				}
			}
			this.bindContextMenuRevision(containerEl, item);
			return;
		}

		// 如果存在精准词句修订，仅在段落中将 `rev.currentText` 精准包裹在 `<span class="wn-manuscript-inline-revision-target">`
		for (const line of lines) {
			const p = containerEl.createEl('p', { cls: 'wn-merge-para' });
			if (!line.trim()) {
				p.addClass('wn-merge-para-empty');
				p.setText('\u00A0');
				continue;
			}

			// 匹配行中是否存在任何 `currentText`
			const lineRevs = chapRevisions.filter(r => r.currentText.trim() && line.includes(r.currentText.trim()));

			if (lineRevs.length > 0) {
				// 按匹配的修订渲染节点
				let remainingLine = line;
				for (const rev of lineRevs) {
					const targetText = rev.currentText.trim();
					const parts = remainingLine.split(targetText);
					if (parts.length > 1) {
						p.createSpan({ text: parts[0] });
						const targetSpan = p.createSpan({
							text: targetText,
							cls: 'wn-manuscript-inline-revision-target'
						});
						targetSpan.setAttribute('data-rev-id', rev.id);
						remainingLine = parts.slice(1).join(targetText);
					}
				}
				if (remainingLine) {
					p.createSpan({ text: remainingLine });
				}
			} else {
				p.setText(line);
			}
		}

		this.bindContextMenuRevision(containerEl, item);
	}

	/**
	 * 渲染中间正文卡片列表（单章节唯一 DOM 节点）
	 */
	private renderPreviewCards(): void {
		if (this.previewContainerEl) {
			cancelHighlightTracker(this.previewContainerEl);
		}
		this.preview?.dispose();
		this.previewContainerEl.empty();
		this.preview = new ChapterMergePreview(this.previewContainerEl);
		this.previewContainerEl.toggleClass?.('is-without-titles', !this.includeTitles);
		let lastVolume = '';

		for (const item of this.items) {
			// 卷标题分割 (仅在开启合并文档标题时渲染)
			if (item.volumeName && item.volumeName !== lastVolume) {
				lastVolume = item.volumeName;
				const volDivider = this.previewContainerEl.createDiv({ cls: 'wn-merge-preview-vol-divider' });
				volDivider.createDiv({ text: lastVolume, cls: 'wn-merge-vol-divider-title' });
			}

			// 章节预览编辑卡片
			const cardEl = this.previewContainerEl.createDiv({ cls: 'wn-merge-chapter-card' });
			cardEl.setAttribute('data-filepath', encodeURIComponent(item.file.path));

			// 1. 卡片头部栏
			const cardHeader = cardEl.createDiv({ cls: 'wn-merge-card-header' });

			const titleInfo = cardHeader.createDiv({ cls: 'wn-merge-card-title-group' });
			const fileIcon = titleInfo.createSpan({ cls: 'wn-merge-card-icon' });
			setIcon(fileIcon, 'file-text');

			titleInfo.createSpan({ text: item.title, cls: 'wn-merge-card-title' });

			const wordBadge = titleInfo.createSpan({ cls: 'wn-merge-card-badge' });

			if (item.isModified) {
				titleInfo.createSpan({ text: t('merge.status-modified'), cls: 'wn-merge-card-mod-tag' });
			}

			// 重置还原按钮
			const btnGroup = cardHeader.createDiv({ cls: 'wn-merge-card-actions' });

			const resetBtn = btnGroup.createEl('button', { cls: 'wn-merge-card-btn-reset' });
			setIcon(resetBtn, 'rotate-ccw');
			setTooltip(resetBtn, t('merge.btn-reset-chapter'));
			if (!item.isModified) {
				resetBtn.disabled = true;
			}

			// 2. 正文主体容器：高保真原稿阅读渲染，无缝文本选择与右键标注
			const bodyContainer = cardEl.createDiv({ cls: 'wn-merge-card-body-wrapper' });
			const renderViewEl = bodyContainer.createDiv({ cls: 'wn-merge-card-render-view' });
			this.preview.add(item.file.path, cardEl, renderViewEl, item.currentBody, () => {
				this.renderChapterRenderView(renderViewEl, item);
				wordBadge.setText(`${this.getWordCount(item).toLocaleString()} ${t('common.word-char')}`);
			});

			resetBtn.onclick = () => {
				item.currentBody = item.originalBody;
				item.annotation = item.originalAnnotation;
				item.isModified = false;
				this.explicitRevisionsMap.delete(item.file.path);
				this.onItemContentChanged(item, wordBadge, resetBtn);
				this.refreshChapter(item);
			};
		}
	}

	private refreshChapter(item: ChapterMergeItem): void {
		cancelHighlightTracker(this.previewContainerEl);
		const card = this.preview?.ensure(item.file.path);
		const body = card?.querySelector<HTMLElement>('.wn-merge-card-render-view');
		if (body) this.renderChapterRenderView(body, item);
		const badge = card?.querySelector<HTMLElement>('.wn-merge-card-badge');
		badge?.setText(`${this.getWordCount(item).toLocaleString()} ${t('common.word-char')}`);
		const reset = card?.querySelector<HTMLButtonElement>('.wn-merge-card-btn-reset');
		if (reset) reset.disabled = !item.isModified;
		card?.querySelector('.wn-merge-card-mod-tag')?.remove();
		if (item.isModified) card?.querySelector('.wn-merge-card-title-group')?.createSpan({ text: t('merge.status-modified'), cls: 'wn-merge-card-mod-tag' });
	}

	/**
	 * 3. 渲染右侧 Word 风格词句级修订与批注侧栏 (Explicit Revision Sidebar Pane)
	 */
	private renderAnnotationPane(container: HTMLElement): void {
		const annoPane = container.createDiv({ cls: 'wn-merge-annotation-pane' });

		// 侧栏头部
		const header = annoPane.createDiv({ cls: 'wn-merge-anno-pane-header' });
		const iconSpan = header.createSpan({ cls: 'wn-merge-anno-pane-icon' });
		setIcon(iconSpan, 'file-diff');
		header.createSpan({ text: t('merge.revision-title'), cls: 'wn-merge-anno-pane-title' });

		// 修订卡片列表容器
		this.annotationContainerEl = annoPane.createDiv({ cls: 'wn-merge-anno-card-list' });
		this.renderRevisionCards();
	}

	/**
	 * 获取全书所有的精准词句级修订条目
	 */
	private computeAllRevisions(): ExplicitRevisionRecord[] {
		const revisions: ExplicitRevisionRecord[] = [];
		for (const item of this.items) {
			const revs = this.explicitRevisionsMap.get(item.file.path) || [];
			revisions.push(...revs);
		}
		return revisions;
	}

	/**
	 * 渲染右侧 Word 风格精准词句级修订与原文对照卡片
	 */
	private renderRevisionCards(): void {
		this.annotationContainerEl.empty();

		const revisions = this.computeAllRevisions();

		if (revisions.length === 0) {
			const emptyState = this.annotationContainerEl.createDiv({ cls: 'wn-merge-revision-empty' });
			const emptyIcon = emptyState.createDiv({ cls: 'wn-merge-empty-icon' });
			setIcon(emptyIcon, 'check-check');
			emptyState.createDiv({ text: t('merge.no-revisions'), cls: 'wn-merge-empty-text' });
			return;
		}

		for (const rev of revisions) {
			const card = this.annotationContainerEl.createDiv({ cls: 'wn-merge-revision-card' });
			card.setAttribute('data-rev-id', rev.id);
			card.setAttribute('data-anno-filepath', encodeURIComponent(rev.item.file.path));

			// 1. 修订头：章节名 + 定位与单项还原按钮
			const cardHeader = card.createDiv({ cls: 'wn-merge-revision-card-header' });

			const titleGroup = cardHeader.createDiv({ cls: 'wn-merge-rev-title-group' });
			titleGroup.createSpan({ text: rev.item.title, cls: 'wn-merge-rev-chap-title' });

			const btnActions = cardHeader.createDiv({ cls: 'wn-merge-rev-card-actions' });

			// 【定位到此处】按钮
			const locateBtn = btnActions.createEl('button', { cls: 'wn-merge-rev-btn-locate' });
			setIcon(locateBtn, 'crosshair');
			setTooltip(locateBtn, t('merge.revision-locate'));
			locateBtn.onclick = (e) => {
				e.stopPropagation();
				this.locateAndHighlightSentence(rev);
			};

			// 【还原此项】按钮
			const revertBtn = btnActions.createEl('button', { cls: 'wn-merge-rev-btn-revert' });
			setIcon(revertBtn, 'undo-2');
			setTooltip(revertBtn, t('merge.revision-revert'));

			revertBtn.onclick = (e) => {
				e.stopPropagation();
				this.revertSingleRevision(rev);
			};

			// 点击卡片整体平滑定位
			card.onclick = () => {
				this.locateAndHighlightSentence(rev);
			};

			// 2. 原文片段与修改后片段对比（显著样式区分）
			const diffBox = card.createDiv({ cls: 'wn-merge-revision-diff-box' });

			if (rev.originalText.trim()) {
				const origBox = diffBox.createDiv({ cls: 'wn-merge-rev-orig-box' });
				origBox.createSpan({ text: '原: ', cls: 'wn-merge-rev-tag-orig' });
				const delEl = origBox.createEl('s', { cls: 'wn-merge-rev-orig-text' });
				delEl.setText(rev.originalText.trim());
			}

			if (rev.currentText.trim()) {
				const currBox = diffBox.createDiv({ cls: 'wn-merge-rev-curr-box' });
				currBox.createSpan({ text: '改: ', cls: 'wn-merge-rev-tag-curr' });
				const insEl = currBox.createSpan({ cls: 'wn-merge-rev-curr-text' });
				insEl.setText(rev.currentText.trim());
			}

			// 3. 作者思考/备注框
			if (rev.noteText) {
				const noteBox = card.createDiv({ cls: 'wn-merge-rev-note-box' });
				noteBox.createSpan({ text: `💭 ${rev.noteText}`, cls: 'wn-merge-rev-note-text' });
			}
		}
	}

	/**
	 * 精准定位选中正文中修改的具体词句，并在预览区进行持久高亮选中，直到定位下一个修订项
	 */
	private locateAndHighlightSentence(rev: ExplicitRevisionRecord): void {
		this.preview?.ensure(rev.item.file.path);
		const targetSpan = this.previewContainerEl.querySelector<HTMLElement>(
			`.wn-manuscript-inline-revision-target[data-rev-id="${rev.id}"]`
		);

		if (targetSpan) {
			targetSpan.scrollIntoView({ behavior: 'auto', block: 'center' });
			highlightPersistentTarget(this.previewContainerEl, targetSpan);
		} else {
			const cardEl = this.previewContainerEl.querySelector<HTMLElement>(
				`[data-filepath="${encodeURIComponent(rev.item.file.path)}"]`
			);
			if (cardEl) {
				cardEl.scrollIntoView({ behavior: 'auto', block: 'start' });
			}
		}
	}

	/**
	 * 还原单项精准词句修改
	 */
	private revertSingleRevision(rev: ExplicitRevisionRecord): void {
		rev.item.currentBody = rev.item.currentBody.replace(rev.currentText, rev.originalText);

		let revs = this.explicitRevisionsMap.get(rev.item.file.path) || [];
		revs = revs.filter(r => r.id !== rev.id);
		this.explicitRevisionsMap.set(rev.item.file.path, revs);

		rev.item.isModified = (rev.item.currentBody !== rev.item.originalBody || rev.item.annotation !== rev.item.originalAnnotation);

		this.updateStats();
		this.renderTocItems();
		this.refreshChapter(rev.item);
		this.renderRevisionCards();
		this.plugin.chapterMergeManager.saveDraft(this.folder.path, this.items, this.explicitRevisionsMap);
	}

	/**
	 * 单章正文变动后的响应回调
	 */
	private onItemContentChanged(
		item: ChapterMergeItem,
		wordBadge: HTMLElement,
		resetBtn: HTMLButtonElement
	): void {
		item.isModified = (item.currentBody !== item.originalBody || item.annotation !== item.originalAnnotation);
		resetBtn.disabled = !item.isModified;

		const words = this.getWordCount(item);
		wordBadge.setText(`${words.toLocaleString()} ${t('common.word-char')}`);

		// 刷新全局统计、TOC 状态与 Word 风格修订卡片列表
		this.updateStats();
		this.renderTocItems();
		this.renderRevisionCards();

		// 异步暂存草稿
		this.plugin.chapterMergeManager.saveDraft(this.folder.path, this.items, this.explicitRevisionsMap);
	}

	/**
	 * 更新全书字数与修改统计
	 */
	private updateStats(): void {
		let totalWords = 0;
		let modifiedCount = 0;

		for (const item of this.items) {
			totalWords += this.getWordCount(item);
			if (item.isModified) modifiedCount++;
		}

		this.statsEl.setText(t('merge.stats-info', {
			chapters: String(this.items.length),
			words: totalWords.toLocaleString(),
			modified: String(modifiedCount)
		}));
	}

	/**
	 * 刷新整体 UI
	 */
	private refreshUI(): void {
		this.updateStats();
		this.updateSelectionUI();
		this.renderTocItems();
		this.renderPreviewCards();
		this.renderRevisionCards();
		this.setupTocScrollSync();
	}

	/**
	 * 渲染底部操作按钮组（钉底固定在最下方）
	 */
	private renderFooter(container: HTMLElement): void {
		const footerEl = container.createDiv({ cls: 'wn-merge-modal-footer' });

		const leftGroup = footerEl.createDiv({ cls: 'wn-merge-footer-left' });

		// 是否合并文档标题复选框 (默认开启)
		const titleLabel = leftGroup.createEl('label', { cls: 'wn-merge-checkbox-label' });
		const titleCheckbox = titleLabel.createEl('input', { type: 'checkbox', cls: 'wn-merge-checkbox-input' });
		titleCheckbox.checked = this.includeTitles;
		titleLabel.createSpan({ text: t('merge.include-titles'), cls: 'wn-merge-checkbox-text' });

		titleCheckbox.onchange = () => {
			this.includeTitles = titleCheckbox.checked;
			this.previewContainerEl.toggleClass('is-without-titles', !this.includeTitles);
		};

		// 1. 应用覆盖原文
		const applyBtn = leftGroup.createEl('button', { text: t('merge.btn-apply-originals'), cls: 'wn-btn-apply' });
		applyBtn.onclick = () => void this.handleApplyOriginals();

		const rightGroup = footerEl.createDiv({ cls: 'wn-merge-footer-right' });

		// 2. 取消 / 关闭（置于主操作左侧）
		const cancelBtn = rightGroup.createEl('button', { text: t('common.cancel'), cls: 'wn-btn-cancel' });
		cancelBtn.onclick = () => this.close();

		// 3. 应用并导出
		this.applyExportBtn = rightGroup.createEl('button', { text: t('merge.btn-apply-and-export'), cls: 'wn-btn-apply-export' });
		this.applyExportBtn.onclick = () => void this.handleApplyAndExport();

		// 4. 导出合并文档 (主要按钮 mod-cta)
		this.exportBtn = rightGroup.createEl('button', { text: t('merge.btn-export-merged'), cls: 'mod-cta wn-btn-export' });
		this.exportBtn.onclick = () => void this.handleExportMerged();

		this.updateSelectionUI();
	}

	/**
	 * 处理“应用覆盖原文”
	 */
	private async handleApplyOriginals(): Promise<void> {
		const count = await this.plugin.chapterMergeManager.saveToOriginalFiles(this.items);
		this.plugin.chapterMergeManager.clearDraft(this.folder.path);
		showPluginNotice(t('notice.apply-originals-success', { count: String(count) }));
		this.refreshUI();
	}

	/**
	 * 处理“导出合并文档”
	 */
	private async handleExportMerged(): Promise<void> {
		if (this.isSubmitting) return;

		const selectedItems = this.chapterSelection.getSelectedItems(this.items);
		if (selectedItems.length === 0) return;

		// 捕获入口时刻的选择快照，后续草稿清理/保留严格基于快照判定
		const selectedPathSet = new Set(selectedItems.map(item => item.file.path));
		const unselectedItems = this.items.filter(item => !selectedPathSet.has(item.file.path));
		const unselectedRevisions = new Map<string, ExplicitRevisionRecord[]>();
		for (const item of unselectedItems) {
			const revs = this.explicitRevisionsMap.get(item.file.path);
			if (revs && revs.length > 0) {
				unselectedRevisions.set(item.file.path, revs);
			}
		}

		try {
			this.isSubmitting = true;
			if (this.exportBtn) this.exportBtn.disabled = true;
			if (this.applyExportBtn) this.applyExportBtn.disabled = true;

			const { file: mergedFile, wordCount } = await this.plugin.chapterMergeManager.exportMergedDocument(
				this.folder,
				selectedItems,
				this.includeTitles
			);

			// 严格基于入口快照保护未导出的修改正文与修订批注
			const hasUnselectedDraft = unselectedItems.some(i => i.isModified) || unselectedRevisions.size > 0;
			if (hasUnselectedDraft) {
				this.plugin.chapterMergeManager.saveDraft(this.folder.path, unselectedItems, unselectedRevisions);
			} else {
				this.plugin.chapterMergeManager.clearDraft(this.folder.path);
			}

			showPluginNotice(t('notice.merge-success', {
				count: String(selectedItems.length),
				words: wordCount.toLocaleString(),
				overwriteHint: ''
			}));

			await this.app.workspace.getLeaf(false).openFile(mergedFile);
			this.close();
		} catch (error) {
			this.isSubmitting = false;
			this.updateSelectionUI();
			Logger.error('[ChapterMergeModal] Export merged failed:', error);
			showWarningNotice(t('notice.merge-failed'));
		}
	}

	/**
	 * 处理“应用并导出”
	 */
	private async handleApplyAndExport(): Promise<void> {
		if (this.isSubmitting) return;

		const selectedItems = this.chapterSelection.getSelectedItems(this.items);
		if (selectedItems.length === 0) return;

		try {
			this.isSubmitting = true;
			if (this.exportBtn) this.exportBtn.disabled = true;
			if (this.applyExportBtn) this.applyExportBtn.disabled = true;

			const updatedCount = await this.plugin.chapterMergeManager.saveToOriginalFiles(this.items);
			const { file: mergedFile, wordCount } = await this.plugin.chapterMergeManager.exportMergedDocument(
				this.folder,
				selectedItems,
				this.includeTitles
			);
			this.plugin.chapterMergeManager.clearDraft(this.folder.path);

			showPluginNotice(t('notice.apply-originals-success', { count: String(updatedCount) }));
			showPluginNotice(t('notice.merge-success', {
				count: String(selectedItems.length),
				words: wordCount.toLocaleString(),
				overwriteHint: ''
			}));
			await this.app.workspace.getLeaf(false).openFile(mergedFile);
			this.close();
		} catch (error) {
			this.isSubmitting = false;
			this.updateSelectionUI();
			Logger.error('[ChapterMergeModal] Apply and export failed:', error);
			showWarningNotice(t('notice.merge-failed'));
		}
	}

	/**
	 * 关闭时的二次确认防护逻辑
	 */
	onClose(): void {
		this.loadController?.abort();
		this.preview?.dispose();
		this.wordCounts.clear();
		this.scrollObserver?.disconnect();
		this.scrollObserver = null;
		if (this.previewContainerEl) {
			cancelHighlightTracker(this.previewContainerEl);
		}

		if (this.typographyPreviewElement) {
			this.plugin.typographyManager.unregisterPreviewElement(this.typographyPreviewElement);
			this.typographyPreviewElement = null;
		}

		// 如果正在提交保存，直接清理
		if (this.isSubmitting) {
			this.contentEl.empty();
			return;
		}

		const hasUnsaved = this.items.some(item => item.isModified);
		if (hasUnsaved) {
			// 将当前草稿写入持久暂存
			this.plugin.chapterMergeManager.saveDraft(this.folder.path, this.items, this.explicitRevisionsMap);
		}

		this.contentEl.empty();
	}

}
