import { showPluginNotice, showWarningNotice } from '../services/PluginNoticeService';
import { Logger } from '../utils/Logger';
import type { App } from 'obsidian';
import { Component, MarkdownRenderer, TFile, setIcon, setTooltip, Modal, Setting } from 'obsidian';
import type { StickyNoteState, ThemeScheme } from '../types/settings';
import { hexToRgba, resolveNoteSlotIndex } from '../utils/format';
import { isDesktop } from '../utils/platform';
import { t } from '../i18n';
import {
	createStickyNoteParagraphEditor,
	type StickyNoteParagraphEditor
} from './components/StickyNoteParagraphEditor';
import { injectSoftBreakIndentPlaceholders } from '../utils/softBreakIndent';

export interface FloatingStickyNoteSettings {
	noteThemes: ThemeScheme[];
	nextNoteThemeIndex: number;
	noteOpacity: number;
	stickyNoteAutoSave: boolean;
	immersive: {
		immersiveNoteFontSize: number;
	};
}

export interface FloatingStickyNoteManager {
	getNotes(): StickyNoteState[];
	saveNotes(notes: StickyNoteState[]): Promise<void>;
	updateNote(state: StickyNoteState, debounceSave?: boolean): void;
	createNoteFile(fullPath: string, content: string): Promise<TFile>;
	removeNote(id: string): void;
}

export interface FloatingStickyNoteDebounceManager {
	debounceFixed(key: string, fn: () => void, delay: number): void;
}

export interface FloatingStickyNotePlugin {
	settings: FloatingStickyNoteSettings;
	saveSettings(): Promise<void>;
	activeNotes: FloatingStickyNote[];
	stickyNoteManager: FloatingStickyNoteManager;
	adaptiveDebounceManager: FloatingStickyNoteDebounceManager;
}

/**
 * 保存便签对话框
 */
export class SaveStickyNoteModal extends Modal {
	onSubmit: (fileName: string, folderPath: string) => void | Promise<void>;
	fileNameInput!: HTMLInputElement;
	folderPathInput!: HTMLInputElement;
	private focusTimer: number | null = null;
	private focusTimerWindow: Window | null = null;

	constructor(app: App, onSubmit: (fileName: string, folderPath: string) => void | Promise<void>) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.onSubmit = onSubmit;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		
		new Setting(contentEl).setName(t('modal.save-sticky-note')).setHeading();

		const body = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });

		// 获取当前活动文件的文件夹路径
		const activeFile = this.app.workspace.getActiveFile();
		const defaultFolder = activeFile?.parent?.path || '';
		
		// 文件名输入
		new Setting(body)
			.setName(t('modal.filename'))
			.setDesc(t('modal.filename-desc'))
			.addText(text => {
				this.fileNameInput = text.inputEl;
				text.setValue(`${t('common.new-note-prefix')}${window.moment().format('YYYYMMDD_HHmmss')}`)
					.onChange(() => {
						// 实时验证文件名
						const fileName = this.fileNameInput.value.trim();
						if (!fileName) {
							this.fileNameInput.addClass('wn-border-error');
						} else {
							this.fileNameInput.removeClass('wn-border-error');
						}
					});
				text.inputEl.addClass('webnovel-settings-input-full');
				
				// 自动选中文件名（不包括时间戳）
				const ownerWin = contentEl.ownerDocument?.defaultView ?? window;
				this.focusTimerWindow = ownerWin;
				this.focusTimer = ownerWin.setTimeout(() => {
					this.focusTimer = null;
					const underscoreIndex = text.inputEl.value.indexOf('_');
					if (underscoreIndex > 0) {
						text.inputEl.setSelectionRange(0, underscoreIndex);
					} else {
						text.inputEl.select();
					}
					text.inputEl.focus();
				}, 50);
			});
		
		// 文件夹路径输入
		new Setting(body)
			.setName(t('modal.save-location'))
			.setDesc(t('modal.save-location-desc'))
			.addText(text => {
				this.folderPathInput = text.inputEl;
				text.setValue(defaultFolder)
					.setPlaceholder(t('modal.save-location-placeholder'));
				text.inputEl.addClass('webnovel-settings-input-full');
			});
		
		// 提示信息
		body.createEl('p', { 
			text: t('modal.save-hint'),
			cls: 'setting-item-description'
		});
		
		// 按钮
		const buttonContainer = contentEl.createDiv({ cls: 'modal-button-container' });
		buttonContainer.addClass('webnovel-btn-container-end', 'wn-modal-pinned-footer');
		
		const cancelBtn = buttonContainer.createEl('button', { type: 'button', text: t('common.cancel') });
		cancelBtn.onclick = () => this.close();
		
		const saveBtn = buttonContainer.createEl('button', { 
			type: 'button',
			text: t('common.save'),
			cls: 'mod-cta'
		});
		saveBtn.onclick = async () => {
			const fileName = this.fileNameInput.value.trim();
			const folderPath = this.folderPathInput.value.trim();
			
			if (!fileName) {
				showWarningNotice(t('modal.please-enter-filename'));
				this.fileNameInput.focus();
				return;
			}
			
			saveBtn.disabled = true;
			try {
				await this.onSubmit(fileName, folderPath);
				this.close();
			} catch (error) {
				Logger.error('保存便签失败:', error);
				showWarningNotice(t('modal.save-failed', { error: String(error) }));
				saveBtn.disabled = false;
			}
		};
		
		// 回车键保存
		this.fileNameInput.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				saveBtn.click();
			}
		});
	}

	onClose() {
		if (this.focusTimer !== null) {
			(this.focusTimerWindow ?? window).clearTimeout(this.focusTimer);
			this.focusTimer = null;
			this.focusTimerWindow = null;
		}
		const { contentEl } = this;
		contentEl.empty();
	}
}

/**
 * 确认关闭便签对话框
 */
export class ConfirmCloseModal extends Modal {
	onSubmit: (shouldSave: boolean) => void | Promise<void>;

	constructor(app: App, onSubmit: (shouldSave: boolean) => void | Promise<void>) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.onSubmit = onSubmit;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		
		new Setting(contentEl).setName(t('modal.unsaved-changes')).setHeading();
		
		contentEl.createEl('p', { 
			text: t('modal.unsaved-changes-desc')
		});
		
		// 按钮
		const buttonContainer = contentEl.createDiv({ cls: 'modal-button-container' });
		buttonContainer.addClass('webnovel-btn-container-end');
		
		const dontSaveBtn = buttonContainer.createEl('button', { type: 'button', text: t('modal.do-not-save') });
		dontSaveBtn.onclick = async () => {
			try {
				await this.onSubmit(false);
				this.close();
			} catch (error) {
				Logger.error('关闭便签失败:', error);
				showWarningNotice(t('modal.save-failed', { error: String(error) }));
			}
		};
		
		const cancelBtn = buttonContainer.createEl('button', { type: 'button', text: t('common.cancel') });
		cancelBtn.onclick = () => this.close();
		
		const saveBtn = buttonContainer.createEl('button', { 
			type: 'button',
			text: t('common.save'),
			cls: 'mod-cta'
		});
		saveBtn.onclick = async () => {
			saveBtn.disabled = true;
			try {
				await this.onSubmit(true);
				this.close();
			} catch (error) {
				Logger.error('保存并关闭便签失败:', error);
				showWarningNotice(t('modal.save-failed', { error: String(error) }));
				saveBtn.disabled = false;
			}
		};
		
		// ESC 键取消
		contentEl.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				this.close();
			}
		});
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}

/**
 * 悬浮便签组件
 * 可拖拽、可缩放、可自定义主题的浮动便签
 */
export class FloatingStickyNote extends Component {
	app: App;
	plugin: FloatingStickyNotePlugin;
	state: StickyNoteState;
	containerEl!: HTMLElement;
	contentContainer!: HTMLDivElement;
	textareaEl!: StickyNoteParagraphEditor;
	lastSavedContent: string = ""; // 最后一次保存的内容
	private resizeObserver: ResizeObserver | null = null; // ResizeObserver 实例
	private resizeTimer: number | null = null;           // ResizeObserver 防抖计时器
	private _isUnloaded: boolean = false;
	private readingComponent: Component | null = null;
	private contentRenderId: number = 0;
	private toggleEditBtn: HTMLButtonElement | null = null;
	private syncBtn: HTMLButtonElement | null = null;
	private focusRafId: number | null = null;
	private focusRafWindow: Window | null = null;

	constructor(app: App, plugin: FloatingStickyNotePlugin, options: { file?: TFile, content?: string, title?: string, state?: StickyNoteState }) {
		super();
		this.app = app;
		this.plugin = plugin;
		
		if (options.state) {
			this.state = { ...options.state };
			if (!this.state.zoomLevel) this.state.zoomLevel = 1;
			if (!this.state.textColor) this.state.textColor = '#2C3E50'; 
		} else {
			// 获取当前主题并轮转索引
			const themes = this.plugin.settings.noteThemes;
			const themeIndex = (this.plugin.settings.nextNoteThemeIndex || 0) % themes.length;
			const theme = themes[themeIndex];

			this.state = {
				id: crypto.randomUUID().substring(0, 8),
				filePath: options.file?.path,
				content: options.content || "",
				title: options.title || (options.file ? options.file.basename : t('notice.new-note-title')),
				top: "150px",
				left: "150px",
				width: "320px",
				height: "450px",
				color: theme.bg,
				textColor: theme.text,
				themeIndex,
				isEditing: !options.file && !options.content,
				isPinned: false,
				zoomLevel: 1 
			};

			// 更新下一次的索引并持久化
			this.plugin.settings.nextNoteThemeIndex = (themeIndex + 1) % themes.length;
			this.plugin.saveSettings().catch(err => {
				Logger.error('[StickyNote] 更新颜色索引失败:', err);
			});
		}
	}

	/**
	 * 静默销毁实例（通常由同步逻辑调用）
	 * 不触发保存提示，不从 settings 中删除，仅清理 DOM 和监听器
	 */
	destroy() {
		this.unload();
	}

	/**
	 * 从另一个状态对象更新当前便签的显示（通常由同步逻辑调用）
	 */
	updateFromState(newState: StickyNoteState) {
		const isEditingChanged = this.state.isEditing !== newState.isEditing;
		const contentChanged = (this.state.content || '') !== (newState.content || '');
		const titleChanged = this.state.title !== newState.title;

		this.state = { ...this.state, ...newState };
		this.lastSavedContent = this.state.content || "";

		const titleEl = this.containerEl?.querySelector('.wn-my-sticky-title') as HTMLElement;
		if (titleEl && titleChanged && this.state.title) {
			titleEl.innerText = this.state.title;
		}

		this.updateVisuals();
		this.syncBtn?.toggleClass('wn-hidden', !this.state.filePath);

		if (isEditingChanged) {
			this.updateToggleEditButton();
			void this.renderContent();
		} else if (this.state.isEditing) {
			const doc = this.containerEl?.ownerDocument || activeDocument;
			if (this.textareaEl && doc.activeElement !== this.textareaEl && this.state.content !== this.textareaEl.value) {
				this.textareaEl.value = this.state.content || "";
			}
		} else if (contentChanged) {
			void this.renderContent();
		}
	}

	onunload() {
		this._isUnloaded = true;
		this.contentRenderId++;
		this.toggleEditBtn = null;
		this.syncBtn = null;
		if (this.readingComponent) {
			this.readingComponent.unload();
			this.readingComponent = null;
		}
		// [L-P7] 确保在组件卸载时移除所有可能的全局拖拽监听器
		this.cleanupDragging();
		// 清理 ResizeObserver
		if (this.resizeObserver) {
			this.resizeObserver.disconnect();
			this.resizeObserver = null;
		}

		// [BUGFIX] 清理可能尚在延迟中的 resize 防抖计时器，防止其在实例销毁后还尝试操作 DOM。
		if (this.resizeTimer !== null) {
			const timerWin = this.containerEl?.ownerDocument?.defaultView ?? window;
			timerWin.clearTimeout(this.resizeTimer);
			this.resizeTimer = null;
		}
		if (this.focusRafId !== null) {
			const rafWin = this.focusRafWindow ?? (typeof window !== 'undefined' ? window : null);
			rafWin?.cancelAnimationFrame?.(this.focusRafId);
			this.focusRafId = null;
			this.focusRafWindow = null;
		}
		
		if (this.containerEl) {
			this.containerEl.remove();
		}
		
		// 从插件的 activeNotes 列表中移除自身
		const index = this.plugin.activeNotes.indexOf(this);
		if (index !== -1) {
			this.plugin.activeNotes.splice(index, 1);
		}
	}

	onload() {
		// 终极防御：非桌面端禁止加载浮动 UI
		if (!isDesktop()) {
			return;
		}
		this.plugin.activeNotes.push(this);
		
		// 确保便签永远挂载在 Obsidian 主工作区窗口 (Main Workspace Window)，绝不挂载到设置/Popout 弹窗中
		const mainDoc = this.app.workspace.containerEl?.ownerDocument || activeDocument;
		const modalEl = mainDoc.body.querySelector('.modal-container, .modal.mod-settings, .vertical-tabs-container, .modal-bg');
		this.containerEl = mainDoc.body.createDiv({ cls: 'wn-my-floating-sticky-note' });
		this.containerEl.setAttribute?.('tabindex', '-1');

		if (modalEl) {
			mainDoc.body.insertBefore(this.containerEl, modalEl);
		} else {
			mainDoc.body.prepend(this.containerEl);
		}
		
		void (async () => {
			if (this.state.filePath && !this.state.content) {
				const file = this.app.vault.getAbstractFileByPath(this.state.filePath);
				if (file instanceof TFile) {
					this.state.content = await this.app.vault.read(file);
				}
			}
			if (this._isUnloaded) return;
			
			// 初始化最后保存的内容
			this.lastSavedContent = this.state.content || "";

			this.updateVisuals();

			this.createHeader();
			await this.renderContent();
			
			const notes = this.plugin.stickyNoteManager.getNotes();
			if (!notes.find((n: StickyNoteState) => n.id === this.state.id)) {
				notes.push(this.state);
				this.plugin.stickyNoteManager.saveNotes(notes).catch(err => {
					Logger.error('[StickyNote] 保存便签列表失败:', err);
				});
			}
		})();
	}

	private createHeader() {
		const headerEl = this.containerEl.createDiv({ cls: 'wn-my-sticky-header' });
		
		const titleWrapper = headerEl.createDiv({ cls: 'wn-my-sticky-title-wrapper' });
		const titleIcon = titleWrapper.createSpan({ cls: 'wn-my-sticky-title-icon' });
		setIcon(titleIcon, 'sticky-note');
		titleWrapper.createSpan({ text: this.state.title || '', cls: 'wn-my-sticky-title' });
		
		const controlsEl = headerEl.createDiv({ cls: 'wn-my-sticky-controls' });
		
		// 创建按钮
		const pinBtn = this.createButton(controlsEl, 'pin', this.state.isPinned);
		const floatingBtn = this.createButton(controlsEl, 'picture-in-picture-2', this.state.isFloating !== false);
		floatingBtn.setAttribute('aria-label', t('common.note-hide-floating'));
		const saveBtn = this.createButton(controlsEl, 'save');
		setTooltip(saveBtn, t('common.note-save-content'));
		saveBtn.removeClass('is-active');
		const syncBtn = this.createButton(controlsEl, 'refresh-cw');
		setTooltip(syncBtn, t('common.note-sync-from-doc'));
		syncBtn.toggleClass('wn-hidden', !this.state.filePath);
		this.syncBtn = syncBtn;
		const toggleEditBtn = this.createButton(controlsEl, this.state.isEditing ? 'eye' : 'pencil');
		this.toggleEditBtn = toggleEditBtn;
		const paletteBtn = this.createButton(controlsEl, 'palette', false, 'wn-palette-btn-target');
		setTooltip(paletteBtn, t('common.note-change-color'));
		const closeBtn = controlsEl.createEl('button', { cls: 'wn-my-sticky-close' });
		setIcon(closeBtn, 'x');

		// 创建内容区域
		this.contentContainer = this.containerEl.createDiv({ cls: 'wn-my-sticky-content markdown-rendered' });
		// 防止 contentContainer 接收焦点
		this.contentContainer.tabIndex = -1;
		this.textareaEl = createStickyNoteParagraphEditor(
			this.containerEl,
			this.state.content || '',
			'wn-my-sticky-textarea'
		);

		// 1. 只需要在 textarea 级别阻止普通的事件冒泡即可
		const stopPropagation = (e: Event) => e.stopPropagation();
		this.textareaEl.addEventListener('keydown', stopPropagation);
		this.textareaEl.addEventListener('keyup', stopPropagation);
		this.textareaEl.addEventListener('keypress', stopPropagation);
		
		// 阻止 mousedown 事件冒泡，防止触发标题栏的拖拽
		this.textareaEl.addEventListener('mousedown', (e) => {
			e.stopPropagation();
		});

		// 监听输入以实现自动保存和视觉反馈
		this.textareaEl.addEventListener('input', () => {
			// 始终同步内存中的 content，确保 onunload 时数据不丢失
			this.state.content = this.textareaEl.value;
			// 实时同步数据管理器（防抖保存文件）
			this.plugin.stickyNoteManager.updateNote(this.state, true);

			// 视觉反馈：如果内容与最后保存的不一致，高亮保存按钮
			const isDirty = this.textareaEl.value !== this.lastSavedContent;
			if (isDirty && !this.plugin.settings.stickyNoteAutoSave) {
				saveBtn.addClass('is-active');
			} else {
				saveBtn.removeClass('is-active');
			}

			if (this.plugin.settings.stickyNoteAutoSave) {
				const debounceKey = `save-note-${this.state.id}`;
				this.plugin.adaptiveDebounceManager.debounceFixed(debounceKey, () => {
					this.state.content = this.textareaEl.value;
					this.saveState();
					
					// 如果关联了文件，同步写入文件
					if (this.state.filePath) {
						const file = this.app.vault.getAbstractFileByPath(this.state.filePath);
						if (file instanceof TFile) {
							void this.app.vault.process(file, () => this.state.content || '');
							this.lastSavedContent = this.state.content || ""; // 同步后更新“最后保存”内容
						}
					}
					// 自动保存后恢复按钮状态
					saveBtn.removeClass('is-active');
					
				}, 500);
			}
		});

		// 创建调色板弹窗
		const popupEl = this.createPalettePopup(controlsEl);

		// 绑定事件
		this.bindHeaderEvents(pinBtn, floatingBtn, saveBtn, syncBtn, toggleEditBtn, paletteBtn, closeBtn, popupEl, titleWrapper);
		this.setupDragging(headerEl);
		this.setupResizing();
	}

	private updateToggleEditButton() {
		if (this.toggleEditBtn) {
			setIcon(this.toggleEditBtn, this.state.isEditing ? 'eye' : 'pencil');
		}
	}

	private createButton(parent: HTMLElement, icon: string, isActive = false, extraClass = ''): HTMLButtonElement {
		const btn = parent.createEl('button', { cls: `wn-my-sticky-btn ${extraClass}` });
		setIcon(btn, icon);
		if (isActive) btn.classList.add('is-active');
		return btn;
	}

	private createPalettePopup(parent: HTMLElement): HTMLElement {
		const popupEl = parent.createDiv({ cls: 'wn-my-sticky-palette-popup' });
		this.plugin.settings.noteThemes.forEach((theme: ThemeScheme, index: number) => {
			const swatch = popupEl.createDiv({ cls: 'wn-my-sticky-swatch' });
			swatch.dataset.noteSlot = String(index + 1);
			swatch.setCssProps({
				'--wn-note-fallback-bg': theme.bg,
				'--wn-note-fallback-text': theme.text
			});
			swatch.innerText = "Aa"; 
			
			swatch.onclick = (e) => { 
				e.stopPropagation();
				this.state.color = theme.bg; 
				this.state.textColor = theme.text; 
				this.state.themeIndex = index;
				this.updateVisuals(); 
				this.saveState(); 
				popupEl.classList.remove('is-active'); 
			};
		});

		this.containerEl.addEventListener('click', (e) => {
			if (!(e.target as HTMLElement).closest('.wn-my-sticky-palette-popup') &&
			    !(e.target as HTMLElement).closest('.wn-palette-btn-target')) {
				popupEl.classList.remove('is-active');
			}
		});

		return popupEl;
	}

	private bindHeaderEvents(
		pinBtn: HTMLButtonElement,
		floatingBtn: HTMLButtonElement,
		saveBtn: HTMLButtonElement,
		syncBtn: HTMLButtonElement | null,
		toggleEditBtn: HTMLButtonElement,
		paletteBtn: HTMLButtonElement,
		closeBtn: HTMLButtonElement,
		popupEl: HTMLElement,
		titleWrapper: HTMLElement
	) {
		paletteBtn.onclick = (e) => { 
			e.stopPropagation(); 
			popupEl.classList.toggle('is-active'); 
		};

		pinBtn.onclick = () => {
			this.state.isPinned = !this.state.isPinned;
			pinBtn.classList.toggle('is-active', this.state.isPinned);
			this.updateVisuals();
			this.saveState();
		};

		floatingBtn.onclick = () => {
			this.state.content = this.textareaEl.value;
			this.state.isFloating = false;
			this.saveState();
			this.destroy();
		};

		if (syncBtn) {
			syncBtn.onclick = () => { void (async () => {
				if (this.state.filePath) {
					const file = this.app.vault.getAbstractFileByPath(this.state.filePath);
					if (file instanceof TFile) {
						this.state.content = await this.app.vault.read(file);
						if (this._isUnloaded) return;
						this.lastSavedContent = this.state.content;
						if (this.state.isEditing) this.textareaEl.value = this.state.content || '';
						await this.renderContent();
						showPluginNotice(t('modal.note-synced'));
					}
				}
			})();
			};
		}

		toggleEditBtn.onclick = () => { void (async () => {
			if (this.state.isEditing) {
				this.state.content = this.textareaEl.value;
				if (this.state.filePath) {
					const file = this.app.vault.getAbstractFileByPath(this.state.filePath);
					if (file instanceof TFile) await this.app.vault.process(file, () => this.state.content || '');
				}
				this.state.isEditing = false;
				this.updateToggleEditButton();
			} else {
				if (this.state.filePath) {
					const file = this.app.vault.getAbstractFileByPath(this.state.filePath);
					if (file instanceof TFile) {
						this.state.content = await this.app.vault.read(file);
						if (this._isUnloaded) return;
					}
				}
				this.state.isEditing = true;
				this.updateToggleEditButton();
			}
			await this.renderContent();
			this.saveState();
			
			// 确保编辑模式下焦点在 textarea
			if (this.state.isEditing && !this._isUnloaded) {
				const ownerWin = this.containerEl?.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
				if (this.focusRafId !== null) {
					(this.focusRafWindow ?? ownerWin)?.cancelAnimationFrame?.(this.focusRafId);
					this.focusRafId = null;
					this.focusRafWindow = null;
				}
				if (ownerWin && typeof ownerWin.requestAnimationFrame === 'function') {
					this.focusRafWindow = ownerWin;
					// 使用 requestAnimationFrame 确保在下一帧设置焦点
					this.focusRafId = ownerWin.requestAnimationFrame(() => {
						this.focusRafId = null;
						this.focusRafWindow = null;
						if (this._isUnloaded) return;
						this.textareaEl.focus();
					});
				}
			}
		})();
		};

		saveBtn.onclick = () => { void (async () => {
			if (this.state.isEditing) {
				this.state.content = this.textareaEl.value;
			}
			
			// 如果已经关联了文件，直接保存
			if (this.state.filePath) { 
				const file = this.app.vault.getAbstractFileByPath(this.state.filePath);
				if (file instanceof TFile) {
					await this.app.vault.process(file, () => this.state.content || '');
					this.lastSavedContent = this.state.content || ""; // 更新最后保存的内容
					saveBtn.removeClass('is-active');
					showPluginNotice(t('modal.note-synced-to-doc'));
				}
				return; 
			}
			
			// 新便签：弹出对话框让用户自定义文件名和保存位置
			const modal = new SaveStickyNoteModal(this.app, (fileName: string, folderPath: string) => {
				void (async () => {
					try {
						// 确保文件名以 .md 结尾
						if (!fileName.endsWith('.md')) {
							fileName += '.md';
						}

						// 构建完整路径
						const fullPath = folderPath ? `${folderPath}/${fileName}` : fileName;

						// 检查文件是否已存在
						if (this.app.vault.getAbstractFileByPath(fullPath)) {
							showWarningNotice(t('modal.file-already-exists', { path: fullPath }));
							return;
						}

						// 创建文件
						const file = await this.plugin.stickyNoteManager.createNoteFile(fullPath, this.state.content || "");
						this.state.filePath = file.path;
						this.state.title = file.basename;
						this.lastSavedContent = this.state.content || ""; // 更新最后保存的内容

						// 更新标题显示
						const titleEl = titleWrapper.querySelector('.wn-my-sticky-title') as HTMLElement;
						if (titleEl) titleEl.innerText = this.state.title;

						saveBtn.removeClass('is-active');
						this.syncBtn?.removeClass('wn-hidden');
						this.saveState();
						showPluginNotice(t('modal.saved-as', { path: fullPath }));
					} catch (error) {
						Logger.error('保存便签失败:', error);
						showWarningNotice(t('modal.save-failed', { error: String(error) }));
					}
				})();
			});
			modal.open();
		})();
		};

		closeBtn.onclick = () => {
			// 检查是否需要提示保存
			// 1. 如果没有关联文件（新便签或抽出的内容），且有内容，则提示保存
			// 2. 如果有关联文件，检查是否有未保存的更改
			const currentContent = this.state.isEditing ? this.textareaEl.value : this.state.content;
			const hasContent = (currentContent || "").trim().length > 0;
			const hasUnsavedChanges = currentContent !== this.lastSavedContent;
			
			// 需要提示的情况：
			// - 没有关联文件且有内容（新便签/抽出的内容）
			// - 有关联文件但有未保存的更改
			const shouldPrompt = (!this.state.filePath && hasContent) || (this.state.filePath && hasUnsavedChanges);
			
			if (shouldPrompt) {
				// 弹出确认对话框
				const modal = new ConfirmCloseModal(this.app, (shouldSave: boolean) => {
					void (async () => {
						if (shouldSave) {
							// 用户选择保存
							if (this.state.isEditing) {
								this.state.content = this.textareaEl.value;
							}
							
							// 如果已经关联了文件，直接保存
							if (this.state.filePath) {
								const file = this.app.vault.getAbstractFileByPath(this.state.filePath);
								if (file instanceof TFile) {
									await this.app.vault.process(file, () => this.state.content || '');
									showPluginNotice(t('modal.note-saved'));
								}
								this.close();
							} else {
								// 新便签，弹出保存对话框
								const saveModal = new SaveStickyNoteModal(this.app, (fileName: string, folderPath: string) => {
									void (async () => {
										try {
											if (!fileName.endsWith('.md')) {
												fileName += '.md';
											}
											const fullPath = folderPath ? `${folderPath}/${fileName}` : fileName;
											if (this.app.vault.getAbstractFileByPath(fullPath)) {
												showWarningNotice(t('modal.file-already-exists', { path: fullPath }));
												return;
											}
											await this.plugin.stickyNoteManager.createNoteFile(fullPath, this.state.content || "");
											showPluginNotice(t('modal.saved-as', { path: fullPath }));
											this.close();
										} catch (error) {
											Logger.error('保存便签失败:', error);
											showWarningNotice(t('modal.save-failed', { error: String(error) }));
										}
									})();
								});
								saveModal.open();
							}
						} else {
							// 用户选择不保存，直接关闭
							this.close();
						}
					})();
				});
				modal.open();
			} else {
				// 不需要提示，直接关闭
				this.close();
			}
		};
	}

	updateVisuals() {
		this.containerEl.setCssProps({ top: this.state.top, left: this.state.left, width: this.state.width, height: this.state.height });

		const bgWithAlpha = hexToRgba(this.state.color, this.plugin.settings.noteOpacity);
		const configuredFontSize = this.plugin.settings.immersive.immersiveNoteFontSize;
		const fontSize = Number.isFinite(configuredFontSize) && configuredFontSize > 0
			? configuredFontSize
			: 14;

		const slotIndex = resolveNoteSlotIndex(this.state, this.plugin.settings.noteThemes);
		if (slotIndex >= 0) {
			this.containerEl.dataset.noteSlot = String(slotIndex + 1);
		} else {
			delete this.containerEl.dataset.noteSlot;
		}

		// CSS 自定义属性通过 setCssProps 注入回退值与透明度，避免内联覆盖主题色槽
		this.containerEl.setCssProps({
			"--wn-sticky-note-font-size": `${fontSize}px`,
			"--wn-note-fallback-bg": this.state.color,
			"--wn-note-fallback-bg-alpha": bgWithAlpha,
			"--wn-note-fallback-text": this.state.textColor || "#2C3E50",
			"--wn-note-opacity": String(this.plugin.settings.noteOpacity),
		});
		this.containerEl.classList.toggle('is-pinned', this.state.isPinned);
	}

	async renderContent() {
		const renderId = ++this.contentRenderId;

		if (this.state.isEditing) {
			if (this.readingComponent) {
				this.readingComponent.unload();
				this.readingComponent = null;
			}
			this.contentContainer.addClass('wn-hidden');
			this.contentContainer.removeClass('wn-show-block');
			this.textareaEl.removeClass('wn-hidden');
			this.textareaEl.addClass('wn-show-block');
			
			// 核心修复：如果当前文本框正处于聚焦状态（用户正在输入），不要强行覆盖它的值
			// 否则会打断中文输入法 (IME) 的组合过程
			const doc = this.containerEl?.ownerDocument || activeDocument;
			if (doc.activeElement !== this.textareaEl) {
				const newContent = this.state.content || "";
				if (this.textareaEl.value !== newContent) {
					this.textareaEl.value = newContent;
				}
			}
		} else {
			this.textareaEl.addClass('wn-hidden');
			this.textareaEl.removeClass('wn-show-block');
			this.contentContainer.removeClass('wn-hidden');
			this.contentContainer.addClass('wn-show-block');

			let text = this.state.content || "";
			if (this.state.filePath) {
				const file = this.app.vault.getAbstractFileByPath(this.state.filePath);
				if (file instanceof TFile) text = await this.app.vault.read(file);
			}
			if (this._isUnloaded || this.contentRenderId !== renderId) return;

			const renderComponent = new Component();
			renderComponent.load();
			try {
				const buffer = createDiv();
				await MarkdownRenderer.render(this.app, text, buffer, this.state.filePath || '', renderComponent);
				if (this._isUnloaded || this.contentRenderId !== renderId) {
					renderComponent.unload();
					return;
				}
				injectSoftBreakIndentPlaceholders(buffer, false);

				this.contentContainer.empty();
				while (buffer.firstChild) {
					this.contentContainer.appendChild(buffer.firstChild);
				}
				const prevComponent = this.readingComponent;
				this.readingComponent = renderComponent;
				prevComponent?.unload();
			} catch (err) {
				renderComponent.unload();
				throw err;
			}
		}
	}

	saveState() {
		this.plugin.stickyNoteManager.updateNote(this.state);
		this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes()).catch(err => {
			Logger.error('[StickyNote] 保存状态失败:', err);
		});
	}

	close() {
		this.plugin.stickyNoteManager.removeNote(this.state.id);
		this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes()).catch(err => {
			Logger.error('[StickyNote] 移除便签失败:', err);
		});
		this.unload();
	}


	private currentMouseMove: ((e: MouseEvent) => void) | null = null;
	private currentMouseUp: (() => void) | null = null;
	private dragDocument: Document | null = null;

	private cleanupDragging() {
		const dragDocument = this.dragDocument;
		if (this.currentMouseMove) {
			dragDocument?.removeEventListener('mousemove', this.currentMouseMove);
			this.currentMouseMove = null;
		}
		if (this.currentMouseUp) {
			dragDocument?.removeEventListener('mouseup', this.currentMouseUp);
			this.currentMouseUp = null;
		}
		this.dragDocument = null;
	}

	setupDragging(handle: HTMLElement) {
		let pos1 = 0, pos2 = 0, pos3 = 0, pos4 = 0;

		const onMouseMove = (e: MouseEvent) => {
			pos1 = pos3 - e.clientX;
			pos2 = pos4 - e.clientY;
			pos3 = e.clientX;
			pos4 = e.clientY;
			this.state.top  = (this.containerEl.offsetTop  - pos2) + "px";
			this.state.left = (this.containerEl.offsetLeft - pos1) + "px";
					this.containerEl.setCssProps({ top: this.state.top, left: this.state.left });
		};

		const onMouseUp = () => {
			this.cleanupDragging();
			this.saveState();
		};

		// [L-P7] 使用 registerDomEvent 注册 mousedown，这会在组件 unload 时自动清理
		this.registerDomEvent(handle, 'mousedown', (e: MouseEvent) => {
			if (this.state.isPinned) return;
			const target = e.target as HTMLElement;
			if (target.tagName === 'BUTTON' || target.closest('.wn-my-sticky-btn') || target.closest('.wn-my-sticky-close')) return;
			
			pos3 = e.clientX; 
			pos4 = e.clientY;
			
			this.cleanupDragging(); // 先清理旧的（如果有）
			this.currentMouseMove = onMouseMove;
			this.currentMouseUp = onMouseUp;
			this.dragDocument = handle.ownerDocument;

			this.dragDocument.addEventListener('mousemove', onMouseMove);
			this.dragDocument.addEventListener('mouseup', onMouseUp);
		});
	}

	setupResizing() {
		const win = this.containerEl?.ownerDocument?.defaultView ?? window;
		const ResizeObserverCtor = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
			?? (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined);
		if (!ResizeObserverCtor) return;
		this.resizeObserver = new ResizeObserverCtor(() => {
			if (this.state.isPinned) return;

			// [BUGFIX] 添加 300ms 防抖：ResizeObserver 在用户拖动调整大小时每帧触发一次，
			// 如果每帧都执行 saveState()（内含文件 I/O）会导致每秒最高 60 次文件写入。
			if (this.resizeTimer !== null) {
				win.clearTimeout(this.resizeTimer);
			}
			this.resizeTimer = win.setTimeout(() => {
				this.resizeTimer = null;

				// 如果元素当前被隐藏（如在沉浸模式下），不保存 0x0 的尺寸
				if (this.containerEl.offsetWidth > 0 && this.containerEl.offsetHeight > 0) {
					this.state.width  = `${this.containerEl.offsetWidth}px`;
					this.state.height = `${this.containerEl.offsetHeight}px`;
					this.saveState();
				}
			}, 300);
		});
		this.resizeObserver.observe(this.containerEl);
	}

}
