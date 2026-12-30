import { showPluginNotice, showWarningNotice } from '../services/PluginNoticeService';
import type { App, TFile } from 'obsidian';
import { Modal, Setting, MarkdownView } from 'obsidian';
import type { ForeshadowingExpectedRecovery, ForeshadowingStatus, ParsedForeshadowingEntry } from '../types/foreshadowing';
import type { ChapterSorterContext } from '../services/ChapterSorter';
import { t } from '../i18n';
import { getForeshadowingStatusText } from '../i18n/data-keys';
import { ChapterSorter } from '../services/ChapterSorter';
import { getFileVolumePath } from '../utils/chapterDisplayOrder';
import { SearchableSelect } from './components/SearchableSelect';
import { ForeshadowingExpectedRecoveryPicker } from './components/ForeshadowingExpectedRecoveryPicker';
import {
	loadForeshadowingTimelineNodes,
	parseForeshadowingTagsInput,
	renderForeshadowingTagInput,
	type ForeshadowingModalPlugin
} from './components/ForeshadowingModalHelpers';

export type ForeshadowingInputModalPlugin = ForeshadowingModalPlugin;

export interface ForeshadowingRecoveryModalPlugin extends ChapterSorterContext {
	lastFilePath?: string;
}

// ─────────────────────────────────────────────
// 1. 标注伏笔输入对话框
// ─────────────────────────────────────────────

export type ExistingForeshadowingOption = string | {
	description: string;
	status?: ForeshadowingStatus;
};

/**
 * 标注伏笔时弹出的输入对话框
 * 用户填写补充说明和标签
 */
export class ForeshadowingInputModal extends Modal {
	private plugin: ForeshadowingInputModalPlugin;
	private sourceFileName: string;
	private selectedContent: string;
	private onSubmit: (description: string, tags: string[], expectedRecovery?: ForeshadowingExpectedRecovery) => void;
	private extraTags: string[];
	private existingDescriptions: ExistingForeshadowingOption[];
	private folderPath: string;

	private descriptionEl!: HTMLTextAreaElement;
	private tagsEl!: HTMLInputElement;
	private expectedPicker!: ForeshadowingExpectedRecoveryPicker;
	private focusTimer: { win: Window; id: number } | null = null;

	constructor(
		app: App,
		plugin: ForeshadowingInputModalPlugin,
		sourceFileName: string,
		selectedContent: string,
		onSubmit: (description: string, tags: string[], expectedRecovery?: ForeshadowingExpectedRecovery) => void,
		extraTags: string[] = [],
		existingDescriptions: ExistingForeshadowingOption[] = [],
		folderPath: string = ''
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.plugin = plugin;
		this.sourceFileName = sourceFileName;
		this.selectedContent = selectedContent;
		this.onSubmit = onSubmit;
		this.extraTags = extraTags;
		this.existingDescriptions = existingDescriptions;
		this.folderPath = folderPath;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('wn-foreshadowing-input-modal');

		new Setting(contentEl).setName(t('modal.mark-foreshadowing')).setHeading();

		const body = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });

		// 来源和内容预览
		const infoEl = body.createDiv({ cls: 'wn-foreshadowing-info' });
		infoEl.createDiv({
			text: t('modal.source-label', { name: this.sourceFileName }),
			cls: 'wn-foreshadowing-source'
		});
		const preview = this.selectedContent.length > 80
			? this.selectedContent.slice(0, 80) + '…'
			: this.selectedContent;
		infoEl.createDiv({
			text: t('modal.content-label', { preview }),
			cls: 'wn-foreshadowing-preview'
		});

		// 已有伏笔说明（可选选择器，前置展示进度状态）
		const uniqueEntries: Array<{ description: string; status?: ForeshadowingStatus }> = [];
		const uniqueDescriptions: string[] = [];
		if (this.existingDescriptions && this.existingDescriptions.length > 0) {
			const seenDesc = new Set<string>();
			for (const item of this.existingDescriptions) {
				const rawDesc = typeof item === 'string' ? item : item?.description;
				const trimmed = typeof rawDesc === 'string' ? rawDesc.trim() : '';
				if (trimmed && !seenDesc.has(trimmed)) {
					seenDesc.add(trimmed);
					uniqueDescriptions.push(trimmed);
					uniqueEntries.push({
						description: trimmed,
						status: typeof item === 'string' ? undefined : item.status
					});
				}
			}
		}

		let descSelect: SearchableSelect | null = null;
		if (uniqueEntries.length > 0) {
			new Setting(body)
				.setName(t('modal.existing-foreshadowing-optional'))
				.setDesc(t('modal.existing-foreshadowing-desc'));
			descSelect = new SearchableSelect({
				container: body,
				cls: 'wn-foreshadowing-select-input wn-foreshadowing-desc-select',
				inputCls: 'webnovel-modal-input',
				ariaLabel: t('modal.existing-foreshadowing-optional'),
				placeholder: t('modal.search-existing-foreshadowing'),
				emptyOptionLabel: t('modal.select-existing-foreshadowing'),
				noMatchText: t('common.no-matching-foreshadowing'),
				options: uniqueEntries.map(item => {
					const shortDesc = item.description.length > 50
						? item.description.slice(0, 50) + '…'
						: item.description;
					const statusLabel = item.status ? getForeshadowingStatusText(item.status) : '';
					return {
						value: item.description,
						label: statusLabel ? `[${statusLabel}] ${shortDesc}` : shortDesc,
						searchText: statusLabel ? `${statusLabel} ${item.description}` : item.description
					};
				}),
				onChange: (value) => {
					this.descriptionEl.value = value;
					this.descriptionEl.removeClass('wn-border-error');
				}
			});
		}

		// 补充说明（必填）
		new Setting(body)
			.setName(t('modal.supplementary-note'))
			.setDesc(t('modal.supplementary-note-desc'));

		this.descriptionEl = body.createEl('textarea', {
			cls: 'wn-foreshadowing-description',
			placeholder: t('modal.supplementary-note-placeholder'),
		});
		this.descriptionEl.addClass('webnovel-modal-textarea');

		if (descSelect) {
			this.descriptionEl.addEventListener('input', () => {
				const val = this.descriptionEl.value.trim();
				if (uniqueDescriptions.includes(val)) {
					descSelect.setValue(val, { silent: true });
				} else {
					descSelect.setValue('', { silent: true });
				}
			});
		}
		// 标签（可选）
		this.tagsEl = renderForeshadowingTagInput(body, this.plugin, this.extraTags);

		// 预计回收位置（可选）
		new Setting(body)
			.setName(t('foreshadowing.expected-recovery'))
			.setDesc(t('foreshadowing.expected-recovery-desc'));

		this.expectedPicker = new ForeshadowingExpectedRecoveryPicker({
			container: body,
			timelineNodes: []
		});
		void this.loadTimelineNodes();

		// 按钮区
		const btnContainer = contentEl.createDiv();
		btnContainer.addClass('wn-base-button-container', 'wn-modal-pinned-footer');
		const cancelBtn = btnContainer.createEl('button', { text: t('common.cancel') });
		cancelBtn.onclick = () => this.close();

		const confirmBtn = btnContainer.createEl('button', { text: t('modal.confirm-mark'), cls: 'mod-cta' });
		confirmBtn.onclick = () => this.submit();

		// 聚焦说明输入框
		const focusWin = this.descriptionEl.ownerDocument?.defaultView ?? window;
		this.focusTimer = {
			win: focusWin,
			id: focusWin.setTimeout(() => {
				this.focusTimer = null;
				if (this.descriptionEl.isConnected !== false) {
					this.descriptionEl.focus();
				}
			}, 50)
		};

		// Ctrl+Enter 提交
		contentEl.addEventListener('keydown', (e) => {
			if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
				e.preventDefault();
				this.submit();
			}
		});
	}

	private loadTimelineNodes(): Promise<void> {
		return loadForeshadowingTimelineNodes(
			this.plugin,
			this.folderPath,
			this.expectedPicker,
			() => this.contentEl.isConnected
		);
	}

	private submit() {
		const description = this.descriptionEl.value.trim();
		if (!description) {
			this.descriptionEl.addClass('wn-border-error');
			showWarningNotice(t('modal.please-fill-note'));
			this.descriptionEl.focus();
			return;
		}
		const expectedErr = this.expectedPicker.validate();
		if (expectedErr) {
			showPluginNotice(expectedErr);
			return;
		}
		const tags = parseForeshadowingTagsInput(this.tagsEl.value);
		const expectedRecovery = this.expectedPicker.getValue();
		if (expectedRecovery) {
			this.onSubmit(description, tags, expectedRecovery);
		} else {
			this.onSubmit(description, tags);
		}
		this.close();
	}

	onClose() {
		if (this.focusTimer) {
			this.focusTimer.win.clearTimeout?.(this.focusTimer.id);
			this.focusTimer = null;
		}
		this.expectedPicker?.close();
		this.contentEl.empty();
	}
}

// ─────────────────────────────────────────────
// 2. 标记回收对话框
// ─────────────────────────────────────────────

/**
 * 章节候选对象定义
 */
interface ChapterCandidateOption {
	file: TFile;
	value: string;
	label: string;
}

/**
 * 章节多选建议模态框
 */
class ChapterMultiSelectModal extends Modal {
	private candidates: ChapterCandidateOption[];
	private selectedValues: Set<string> = new Set();
	private onSubmit: (chapters: string[]) => void;
	private listEl!: HTMLElement;

	constructor(app: App, candidates: ChapterCandidateOption[], onSubmit: (chapters: string[]) => void) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.candidates = candidates;
		this.onSubmit = onSubmit;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(t('modal.select-recovery-chapters')).setHeading();
		const pinnedHeader = contentEl.createDiv({ cls: 'wn-modal-pinned-header' });
		pinnedHeader.createEl('p', { 
			text: t('modal.multi-recovery-hint'),
			cls: 'setting-item-description'
		});

		// 搜索框
		const searchInput = pinnedHeader.createEl('input', {
			type: 'text',
			placeholder: t('modal.search-chapters')
		});
		searchInput.addClass('webnovel-modal-input');

		const body = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });

		// 章节列表
		this.listEl = body.createDiv({ cls: 'wn-chapter-multi-select-list' });
		this.listEl.addClass('webnovel-modal-list');
		this.renderChapterList(this.candidates);

		// 搜索功能
		searchInput.addEventListener('input', () => {
			const query = searchInput.value.toLowerCase();
			const filtered = this.candidates.filter(ch => ch.label.toLowerCase().includes(query) || ch.value.toLowerCase().includes(query));
			this.renderChapterList(filtered);
		});

		// 已选择的章节显示
		const selectedEl = body.createDiv({ cls: 'wn-selected-chapters' });
		selectedEl.addClass('webnovel-modal-selected');
		const updateSelected = () => {
			selectedEl.empty();
			if (this.selectedValues.size === 0) {
				selectedEl.createSpan({ text: t('modal.no-chapter-selected'), cls: 'setting-item-description' });
			} else {
				selectedEl.createSpan({ text: t('modal.chapters-selected-count', { count: this.selectedValues.size }), cls: 'setting-item-description' });
				selectedEl.createEl('br');
				Array.from(this.selectedValues).forEach(val => {
					const cand = this.candidates.find(c => c.value === val);
					const tagText = cand ? cand.label : val;
					const tag = selectedEl.createSpan({ text: tagText, cls: 'tag' });
					tag.addClass('webnovel-modal-selected-tag');
				});
			}
		};

		// 按钮区
		const btnContainer = contentEl.createDiv();
		btnContainer.addClass('wn-base-button-container', 'wn-modal-pinned-footer');
		const cancelBtn = btnContainer.createEl('button', { text: t('common.cancel') });
		cancelBtn.onclick = () => this.close();

		const confirmBtn = btnContainer.createEl('button', { text: t('common.confirm'), cls: 'mod-cta' });
		confirmBtn.onclick = () => {
			if (this.selectedValues.size === 0) {
				showWarningNotice(t('modal.please-select-chapter'));
				return;
			}
			this.onSubmit(Array.from(this.selectedValues));
			this.close();
		};

		// 初始化显示
		updateSelected();

		// 监听选择变化
		this.listEl.addEventListener('change', () => updateSelected());
	}

	private renderChapterList(candidates: ChapterCandidateOption[]) {
		this.listEl.empty();
		candidates.forEach(cand => {
			const item = this.listEl.createDiv({ cls: 'wn-chapter-item' });
			item.addClass('webnovel-modal-chapter-item');
			const checkbox = item.createEl('input', { type: 'checkbox' });
			checkbox.checked = this.selectedValues.has(cand.value);
			checkbox.addClass('wn-clickable');
			const label = item.createSpan({ text: cand.label, cls: 'webnovel-chapter-label' });
			const toggle = () => {
				if (this.selectedValues.has(cand.value)) {
					this.selectedValues.delete(cand.value);
					checkbox.checked = false;
				} else {
					this.selectedValues.add(cand.value);
					checkbox.checked = true;
				}
				this.listEl.dispatchEvent(new Event('change'));
			};

			checkbox.addEventListener('change', toggle);
			label.addEventListener('click', toggle);
			item.addEventListener('click', (e) => {
				if (e.target !== checkbox && e.target !== label) toggle();
			});
		});

		if (candidates.length === 0) {
			this.listEl.createDiv({ text: t('modal.no-matching-chapters'), cls: 'setting-item-description webnovel-modal-empty' });
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}

export interface ForeshadowingRecoveryModalOptions {
	defaultChapterFile?: TFile;
	selectableEntries?: ParsedForeshadowingEntry[];
	onSelectSubmit?: (
		selectedDescription: string,
		recoveryFileNames: string[],
		isStage: boolean,
		note: string,
		quote?: string
	) => void;
}

/**
 * 标记伏笔已回收时弹出的对话框
 * 用户选择或输入回收章节文件名（支持多章节）
 */
export class ForeshadowingRecoveryModal extends Modal {
	private plugin: ForeshadowingRecoveryModalPlugin;
	private contentPreview: string;
	private folderPath: string;
	private onSubmit: (recoveryFileNames: string[], isStage: boolean, note: string, quote?: string) => void;
	private initialQuote: string;
	private selectedDescription: string = '';
	private foreshadowingSelect: SearchableSelect | null = null;
	private focusTimer: { win: Window; id: number } | null = null;
	
	private isStage = false;
	private inputEl!: HTMLInputElement;
	private noteEl!: HTMLInputElement;
	private quoteEl!: HTMLTextAreaElement;
	private candidateChapters: ChapterCandidateOption[] = [];

	constructor(
		app: App,
		plugin: ForeshadowingRecoveryModalPlugin,
		contentPreview: string,
		folderPath: string,
		onSubmit: (recoveryFileNames: string[], isStage: boolean, note: string, quote?: string) => void,
		private readonly resolutionMode: 'selectable' | 'final' = 'selectable',
		initialQuote: string = '',
		private readonly options?: ForeshadowingRecoveryModalOptions
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.plugin = plugin;
		this.contentPreview = contentPreview;
		this.folderPath = folderPath;
		this.onSubmit = onSubmit;
		this.initialQuote = initialQuote;
		
		const targetFiles = ChapterSorter.getAllChapters(this.app, this.plugin, this.folderPath);
		this.candidateChapters = targetFiles.map(file => {
			const value = ChapterSorter.generateChapterLinktext(this.app, this.plugin, file, this.folderPath, { eligibleChapters: targetFiles, useAlias: true });
			const volume = getFileVolumePath(file, this.folderPath);
			const label = volume ? `${file.basename} (${volume})` : file.basename;
			return { file, value, label };
		});
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(t('modal.mark-recovered')).setHeading();

		const body = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });

		this.selectedDescription = '';
		this.foreshadowingSelect = null;

		if (this.options?.selectableEntries) {
			const seenDescriptions = new Set<string>();
			const uniqueEntries: ParsedForeshadowingEntry[] = [];
			for (const entry of this.options.selectableEntries) {
				const desc = entry.description.trim();
				if (!desc || seenDescriptions.has(desc)) continue;
				seenDescriptions.add(desc);
				uniqueEntries.push(entry);
			}

			new Setting(body).setName(t('modal.select-foreshadowing-to-recover'));
			this.foreshadowingSelect = new SearchableSelect({
				container: body,
				cls: 'wn-foreshadowing-select-input wn-foreshadowing-desc-select',
				inputCls: 'webnovel-modal-input',
				ariaLabel: t('modal.select-foreshadowing-to-recover'),
				placeholder: t('modal.search-foreshadowing-to-recover'),
				noMatchText: t('common.no-matching-foreshadowing'),
				options: uniqueEntries.map(entry => {
					const shortDesc = entry.description.length > 50
						? entry.description.slice(0, 50) + '…'
						: entry.description;
					const statusLabel = getForeshadowingStatusText(entry.status);
					return {
						value: entry.description,
						label: `[${statusLabel}] ${shortDesc}`,
						searchText: [
							entry.description,
							...entry.tags,
							...entry.contents.map(c => c.text)
						].filter(Boolean).join(' ')
					};
				}),
				onChange: (value) => {
					this.selectedDescription = value;
					this.foreshadowingSelect?.inputEl.removeClass('wn-border-error');
				}
			});
		} else {
			// 内容预览
			const preview = this.contentPreview.length > 60
				? this.contentPreview.slice(0, 60) + '…'
				: this.contentPreview;
			body.createEl('p', {
				text: t('modal.foreshadowing-preview', { preview }),
				cls: 'wn-foreshadowing-preview'
			});
		}

		if (this.resolutionMode === 'selectable') {
			// 回收模式选择 (阶段回收 vs 彻底回收)
			const modeSetting = new Setting(body)
				.setName(t('common.recovery-mode'))
				.setDesc(t('common.recovery-mode-desc'));

			const modeContainer = modeSetting.controlEl.createDiv({ cls: 'webnovel-radio-group' });

			const stageRadioLabel = modeContainer.createEl('label', { cls: 'webnovel-radio-label' });
			const stageRadio = stageRadioLabel.createEl('input', { type: 'radio', value: 'stage' });
			stageRadio.name = 'recovery-mode';
			stageRadio.checked = this.isStage;
			stageRadioLabel.createSpan({ text: t('common.recovery-mode-stage') });

			const finalRadioLabel = modeContainer.createEl('label', { cls: 'webnovel-radio-label' });
			const finalRadio = finalRadioLabel.createEl('input', { type: 'radio', value: 'final' });
			finalRadio.name = 'recovery-mode';
			finalRadio.checked = !this.isStage;
			finalRadioLabel.createSpan({ text: t('common.recovery-mode-final') });

			stageRadio.onchange = () => { if (stageRadio.checked) this.isStage = true; };
			finalRadio.onchange = () => { if (finalRadio.checked) this.isStage = false; };
		}

		// 获取当前活动编辑器的章节文件与划选文本（若焦点在侧边栏，退回至主工作区 Markdown 叶子节点）
		let activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!activeView) {
			const mdLeaves = this.app.workspace.getLeavesOfType('markdown');
			if (mdLeaves.length > 0) {
				// 1. 优先匹配 Obsidian 当前的工作区 activeFile
				const activeFile = this.app.workspace.getActiveFile();
				if (activeFile) {
					const activeFileLeaf = mdLeaves.find(l => (l.view as MarkdownView).file?.path === activeFile.path);
					if (activeFileLeaf) {
						activeView = activeFileLeaf.view as MarkdownView;
					}
				}
				// 2. 备选：匹配插件记录的最后活动文件
				if (!activeView && this.plugin.lastFilePath) {
					const lastActiveLeaf = mdLeaves.find(l => (l.view as MarkdownView).file?.path === this.plugin.lastFilePath);
					if (lastActiveLeaf) {
						activeView = lastActiveLeaf.view as MarkdownView;
					}
				}
				// 3. 兜底：返回最靠近的 / 第一个打开的 Markdown 视图
				if (!activeView) {
					activeView = (mdLeaves.find(l => (l.view as MarkdownView).file) || mdLeaves[0]).view as MarkdownView;
				}
			}
		}
		const activeFile = activeView?.file;
		const activeSelection = activeView?.editor ? activeView.editor.getSelection().trim() : '';

		// 文件选择
		new Setting(body)
			.setName(t('modal.recovery-chapter'))
			.setDesc(t('modal.recovery-chapter-desc'));

		this.inputEl = body.createEl('input', {
			type: 'text',
			placeholder: t('modal.recovery-placeholder'),
		});
		this.inputEl.addClass('webnovel-modal-input');
		const targetChapterFile = this.options?.defaultChapterFile ?? activeFile;
		if (targetChapterFile) {
			this.inputEl.value = ChapterSorter.generateChapterLinktext(this.app, this.plugin, targetChapterFile, this.folderPath, { useAlias: true });
		}

		// 如果有章节文件，显示选择按钮
		if (this.candidateChapters.length > 0) {
			const btnRow = body.createDiv({ cls: 'webnovel-btn-row' });
			const selectBtn = btnRow.createEl('button', { text: t('modal.select-from-list'), cls: 'webnovel-select-btn' });
			selectBtn.onclick = () => {
				new ChapterMultiSelectModal(this.app, this.candidateChapters, (selectedChapters) => {
					if (selectedChapters.length > 0) {
						this.inputEl.value = selectedChapters.join(', ');
						this.noteEl?.focus();
					}
				}).open();
			};
			
			const hint = body.createEl('p', {
				text: t('modal.chapter-count-hint', { count: this.candidateChapters.length }),
				cls: 'setting-item-description'
			});
			hint.addClass('wn-mb-12');
		}

		// 阶段推进说明 / 备注
		new Setting(body)
			.setName(t('common.stage-note'))
			.setDesc(t('common.stage-note-placeholder'));

		this.noteEl = body.createEl('input', {
			type: 'text',
			placeholder: t('common.stage-note-placeholder'),
		});
		this.noteEl.addClass('webnovel-modal-input');

		// 关联原文（可选）
		new Setting(body)
			.setName(t('modal.associated-quote'))
			.setDesc(t('modal.associated-quote-placeholder'));

		this.quoteEl = body.createEl('textarea', {
			placeholder: t('modal.associated-quote-placeholder'),
			cls: 'wn-foreshadowing-quote-input webnovel-modal-textarea'
		});
		const finalQuote = this.initialQuote || activeSelection;
		if (finalQuote) {
			this.quoteEl.value = finalQuote;
		}

		// 按钮区
		const btnContainer = contentEl.createDiv();
		btnContainer.addClass('wn-base-button-container', 'wn-modal-pinned-footer');
		const cancelBtn = btnContainer.createEl('button', { text: t('common.cancel') });
		cancelBtn.onclick = () => this.close();

		const confirmBtn = btnContainer.createEl('button', { text: t('common.confirm'), cls: 'mod-cta' });
		confirmBtn.onclick = () => this.submit();

		const focusWin = this.inputEl.ownerDocument?.defaultView ?? window;
		this.focusTimer = {
			win: focusWin,
			id: focusWin.setTimeout(() => {
				this.focusTimer = null;
				if (this.foreshadowingSelect) {
					if (this.foreshadowingSelect.inputEl.isConnected !== false) {
						this.foreshadowingSelect.inputEl.focus();
					}
				} else if (this.inputEl.isConnected !== false) {
					this.inputEl.focus();
				}
			}, 50)
		};

		this.inputEl.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				this.submit();
			}
		});
	}

	private submit() {
		if (this.options?.selectableEntries && !this.selectedDescription) {
			this.foreshadowingSelect?.inputEl.addClass('wn-border-error');
			showWarningNotice(t('modal.please-select-foreshadowing'));
			this.foreshadowingSelect?.inputEl.focus();
			return;
		}
		const value = this.inputEl.value.trim().replace(/\.md$/gi, '');
		if (!value) {
			this.inputEl.addClass('wn-border-error');
			showWarningNotice(t('modal.please-enter-recovery-chapter'));
			this.inputEl.focus();
			return;
		}
		// 仅支持逗号或换行分隔多个章节，禁止按空格 split 破坏带空格的章节路径
		const chapters = value.split(/[,，\n]+/).filter(Boolean).map(ch => ch.trim());
		const note = this.noteEl.value.trim();
		const quote = this.quoteEl.value.trim();
		if (this.options?.selectableEntries && this.options.onSelectSubmit) {
			this.options.onSelectSubmit(this.selectedDescription, chapters, this.isStage, note, quote || undefined);
		} else {
			this.onSubmit(chapters, this.isStage, note, quote || undefined);
		}
		this.close();
	}

	onClose() {
		if (this.focusTimer) {
			this.focusTimer.win.clearTimeout?.(this.focusTimer.id);
			this.focusTimer = null;
		}
		this.contentEl.empty();
	}
}

// ─────────────────────────────────────────────
// 3. 确认创建伏笔文件对话框
// ─────────────────────────────────────────────

/**
 * 当伏笔文件不存在时，询问用户是否创建
 */
export class ConfirmCreateForeshadowingFileModal extends Modal {
	private fileName: string;
	private folderPath: string;
	private onConfirm: () => void;

	constructor(
		app: App,
		fileName: string,
		folderPath: string,
		onConfirm: () => void
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.fileName = fileName;
		this.folderPath = folderPath;
		this.onConfirm = onConfirm;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(t('modal.create-foreshadowing-file')).setHeading();

		const location = this.folderPath
			? `「${this.folderPath}/${this.fileName}.md」`
			: `「${this.fileName}.md」`;

		contentEl.createEl('p', {
			text: t('modal.foreshadowing-file-not-exist', { location })
		});

		const btnContainer = contentEl.createDiv({ cls: 'webnovel-btn-container-end' });
		const cancelBtn = btnContainer.createEl('button', { text: t('common.cancel') });
		cancelBtn.onclick = () => this.close();

		const confirmBtn = btnContainer.createEl('button', { text: t('modal.create-and-continue'), cls: 'mod-cta' });
		confirmBtn.onclick = () => {
			this.onConfirm();
			this.close();
		};

		// Enter 确认
		contentEl.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				this.onConfirm();
				this.close();
			}
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}
