import { showPluginNotice, showWarningNotice } from '../../services/PluginNoticeService';
import { Component, FuzzySuggestModal, MarkdownRenderer, TFile, setIcon, type App } from 'obsidian';
import type { StickyNoteState, ThemeScheme } from '../../types/settings';
import { t } from '../../i18n';
import { ConfirmCloseModal, SaveStickyNoteModal } from '../StickyNote';
import { isDesktop, isMobile } from '../../utils/platform';
import { resolveNoteSlotIndex } from '../../utils/format';
import { Logger } from '../../utils/Logger';
import { injectSoftBreakIndentPlaceholders } from '../../utils/softBreakIndent';
import {
	createStickyNoteParagraphEditor,
	getStickyNoteEditorContent,
	setStickyNoteEditorContent
} from './StickyNoteParagraphEditor';

export { getStickyNoteEditorContent } from './StickyNoteParagraphEditor';

export type StickyNoteListMode = 'immersive' | 'side-panel';

const FALLBACK_NOTE_THEMES: readonly ThemeScheme[] = [{ bg: '#FDF3B8', text: '#2C3E50' }];

interface StickyNoteListRendererOptions {
	mode: StickyNoteListMode;
	showToolbar?: boolean;
}

export interface StickyNoteListSettings {
	nextNoteThemeIndex?: number;
	noteThemes?: ThemeScheme[];
	immersive: {
		immersiveNoteFontSize?: number;
	};
	stickyNoteAutoSave?: boolean;
}

export interface StickyNoteListManager {
	getNotes(): StickyNoteState[];
	updateNote(note: StickyNoteState, debounceSave?: boolean): void;
	saveNotes(notes: StickyNoteState[]): Promise<void>;
	removeNoteAndWait(id: string): Promise<void>;
}

export interface StickyNoteListDebounceManager {
	debounceFixed(key: string, fn: () => void, delay: number): void;
	cancel?(key: string): void;
}

export interface StickyNoteListRendererPlugin {
	settings: StickyNoteListSettings;
	stickyNoteManager: StickyNoteListManager;
	adaptiveDebounceManager: StickyNoteListDebounceManager;
	getVaultMarkdownFiles(): TFile[];
	saveSettings(): Promise<void>;
}

export function getStickyNoteFileCandidates(
	plugin: Pick<StickyNoteListRendererPlugin, 'getVaultMarkdownFiles'>
): TFile[] {
	return plugin.getVaultMarkdownFiles();
}

class FileSuggestModal extends FuzzySuggestModal<TFile> {
	constructor(
		app: App,
		private readonly plugin: Pick<StickyNoteListRendererPlugin, 'getVaultMarkdownFiles'>,
		private readonly onChoose: (file: TFile) => void
	) {
		super(app);
		this.setPlaceholder(t('immersive.search-file-placeholder'));
	}

	getItems(): TFile[] {
		return getStickyNoteFileCandidates(this.plugin);
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile, _evt: MouseEvent | KeyboardEvent): void {
		this.onChoose(file);
	}
}

/**
 * 便签列表的共享渲染器。
 * 沉浸模式与侧面板共用阅读、编辑、保存和关闭逻辑，移动端侧面板不会显示悬浮便签。
 */
export class StickyNoteListRenderer {
	private static nextInstanceId = 0;
	private readonly syncKey = `sticky-note-list-sync-${++StickyNoteListRenderer.nextInstanceId}`;
	private readonly mode: StickyNoteListMode;
	private readonly showToolbar: boolean;
	private readonly lastSavedContents = new Map<string, string>();
	private readonly cardComponents = new Map<string, Component>();
	private isSelfEditing = false;
	private isDestroyed = false;
	private resizeObserver: ResizeObserver | null = null;
	private pendingFocusRaf: { win: Window; id: number } | null = null;
	private activePaletteCleanup: (() => void) | null = null;
	private activePaletteNoteId: string | null = null;

	private cancelPendingFocusRaf(): void {
		if (!this.pendingFocusRaf) return;
		this.pendingFocusRaf.win.cancelAnimationFrame?.(this.pendingFocusRaf.id);
		this.pendingFocusRaf = null;
	}

	private scheduleEditorFocus(editor: HTMLElement): void {
		this.cancelPendingFocusRaf();
		const win = editor.ownerDocument?.defaultView ?? window;
		this.pendingFocusRaf = {
			win,
			id: win.requestAnimationFrame(() => {
				this.pendingFocusRaf = null;
				if (!this.isDestroyed && editor.isConnected !== false) {
					editor.focus();
				}
			})
		};
	}

	constructor(
		private readonly app: App,
		private readonly plugin: StickyNoteListRendererPlugin,
		private readonly container: HTMLElement,
		options: StickyNoteListRendererOptions
	) {
		this.mode = options.mode;
		this.showToolbar = options.showToolbar ?? true;
	}

	render(): void {
		if (this.isDestroyed) return;

		this.closePalettePopover();
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		for (const comp of this.cardComponents.values()) {
			comp.unload();
		}
		this.cardComponents.clear();

		this.container.empty();
		this.container.addClass('wn-sticky-note-list-container');
		if (this.mode === 'immersive') {
			this.container.addClass('webnovel-immersive-sticky-container');
		} else {
			this.container.addClass('wn-sticky-note-list-side-panel');
		}

		if (this.showToolbar) {
			this.createToolbar();
		}
		const dockContainer = this.container.createDiv({
			cls: this.mode === 'immersive'
				? 'wn-immersive-sticky-dock webnovel-immersive-dock'
				: 'wn-sticky-note-list-grid'
		});
		if (this.mode === 'immersive') {
			this.observeImmersiveGrid(dockContainer);
		} else {
			this.observeSidePanelGrid(dockContainer);
		}

		const notes = this.plugin.stickyNoteManager.getNotes();
		if (notes.length === 0) {
			dockContainer.createEl('p', {
				text: t('immersive.no-notes-hint'),
				cls: this.mode === 'immersive' ? 'wn-immersive-empty-text' : 'wn-sticky-note-list-empty'
			});
			return;
		}

		for (const noteData of notes) {
			this.renderNoteCard(dockContainer, noteData);
		}
	}

	destroy(): void {
		this.isDestroyed = true;
		this.closePalettePopover();
		this.cancelPendingFocusRaf();
		this.plugin.adaptiveDebounceManager.cancel?.(this.syncKey);
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		for (const comp of this.cardComponents.values()) {
			comp.unload();
		}
		this.cardComponents.clear();
		this.lastSavedContents.clear();
	}

	private observeImmersiveGrid(dockContainer: HTMLElement): void {
		const win = dockContainer.ownerDocument?.defaultView;
		const ResizeObserverCtor = (win as (Window & { ResizeObserver?: typeof ResizeObserver }) | null | undefined)?.ResizeObserver
			?? (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined);
		if (!ResizeObserverCtor) return;

		this.resizeObserver = new ResizeObserverCtor(() => this.updateImmersiveGrid(dockContainer));
		this.resizeObserver.observe(dockContainer, { box: 'border-box' });
		this.updateImmersiveGrid(dockContainer);
	}

	private observeSidePanelGrid(dockContainer: HTMLElement): void {
		const win = dockContainer.ownerDocument?.defaultView;
		const ResizeObserverCtor = (win as (Window & { ResizeObserver?: typeof ResizeObserver }) | null | undefined)?.ResizeObserver
			?? (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined);
		if (!ResizeObserverCtor) return;

		this.resizeObserver = new ResizeObserverCtor(() => this.updateSidePanelGrid(dockContainer));
		this.resizeObserver.observe(dockContainer, { box: 'border-box' });
		this.updateSidePanelGrid(dockContainer);
	}

	private updateSidePanelGrid(dockContainer: HTMLElement): void {
		if (isMobile()) {
			dockContainer.setCssProps({
				'--wn-side-note-grid-columns': '1',
				'--wn-side-note-grid-size': 'auto'
			});
			return;
		}

		const gap = 10;
		const padding = 20;
		const minimumNoteSize = 200;
		const availableWidth = Math.max(1, dockContainer.getBoundingClientRect().width - padding);
		const columnCount = Math.max(1, Math.floor((availableWidth + gap) / (minimumNoteSize + gap)));
		const noteSize = Math.max(
			1,
			Math.floor((availableWidth - (columnCount - 1) * gap) / columnCount)
		);

		dockContainer.setCssProps({
			'--wn-side-note-grid-columns': String(columnCount),
			'--wn-side-note-grid-size': `${noteSize}px`
		});
	}

	private updateImmersiveGrid(dockContainer: HTMLElement): void {
		const isHorizontal = !!dockContainer.closest('.webnovel-immersive-slot-horizontal');
		const gap = 10;
		const padding = 20;
		const minimumNoteSize = 240;
		const maximumNoteSize = 300;
		const containerRect = dockContainer.getBoundingClientRect();
		const availablePrimarySize = Math.max(
			1,
			(isHorizontal ? containerRect.height : containerRect.width) - padding
		);
		const lineCount = Math.max(1, Math.floor((availablePrimarySize + gap) / (minimumNoteSize + gap)));
		const noteSize = Math.max(
			1,
			Math.min(
				maximumNoteSize,
				Math.floor((availablePrimarySize - (lineCount - 1) * gap) / lineCount)
			)
		);

		dockContainer.setCssProps({
			'--wn-immersive-note-grid-lines': String(lineCount),
			'--wn-immersive-note-grid-size': `${noteSize}px`
		});
	}

	syncNotesFromManager(): void {
		if (this.isDestroyed || this.isSelfEditing) return;

		const currentNotes = this.plugin.stickyNoteManager.getNotes();
		const dockContainer = this.container.querySelector('.wn-immersive-sticky-dock, .wn-sticky-note-list-grid');
		if (!dockContainer) {
			this.render();
			return;
		}

		const cards = dockContainer.querySelectorAll<HTMLElement>('.wn-sticky-note-list-card');
		const cardNoteIds = Array.from(cards)
			.map(card => card.dataset.noteId)
			.filter((id): id is string => !!id);
		const currentNoteIds = currentNotes.map(note => note.id);
		const idsMatch = cardNoteIds.length === currentNoteIds.length
			&& cardNoteIds.every((id, index) => id === currentNoteIds[index]);

		if (!idsMatch) {
			const activeEl = this.container.ownerDocument.activeElement;
			if (activeEl?.classList.contains('wn-sticky-note-paragraph-editor') && this.container.contains(activeEl)) {
				this.plugin.adaptiveDebounceManager.debounceFixed(
					this.syncKey,
					() => this.render(),
					1000
				);
				return;
			}
			this.render();
			return;
		}

		cards.forEach(card => {
			const noteId = card.dataset.noteId;
			if (!noteId) return;
			const note = currentNotes.find(item => item.id === noteId);
			if (!note) return;

			const slotIndex = resolveNoteSlotIndex(note, this.plugin.settings.noteThemes || []);
			if (slotIndex >= 0) {
				card.dataset.noteSlot = String(slotIndex + 1);
			} else {
				delete card.dataset.noteSlot;
			}
			card.setCssProps({
				'--wn-note-fallback-bg': note.color || '#FDF3B8',
				'--wn-note-fallback-text': note.textColor || '#2C3E50'
			});

			const fontSize = `${this.plugin.settings.immersive?.immersiveNoteFontSize || 14}px`;
			card.setCssProps({ '--wn-sticky-note-font-size': fontSize });

			const titleSpan = card.querySelector('.webnovel-immersive-note-title span');
			const title = note.title || t('immersive.note-default-title');
			if (titleSpan && titleSpan.textContent !== title) titleSpan.textContent = title;

			const floatBtn = card.querySelector<HTMLButtonElement>('button[data-action="toggle-floating"]');
			if (floatBtn) {
				const isFloating = note.isFloating !== false;
				const floatLabel = isFloating ? t('common.note-hide-floating') : t('common.note-show-floating');
				floatBtn.classList.toggle('is-active', isFloating);
				floatBtn.setAttribute('aria-label', floatLabel);
			}

			const isNoteEditing = !!note.isEditing;
			const hasEditorInDOM = card.querySelector('.wn-sticky-note-paragraph-editor') !== null;
			const hadFilePath = card.dataset.hasFilePath === '1';
			const hasFilePath = Boolean(note.filePath);

			if (hadFilePath !== hasFilePath || isNoteEditing !== hasEditorInDOM) {
				this.renderNoteCard(dockContainer as HTMLElement, note, card);
				return;
			}

			const saveBtn = card.querySelector<HTMLButtonElement>('button[data-action="save-note"]');
			if (saveBtn && !isNoteEditing) {
				saveBtn.classList.remove('is-active');
			}

			if (isNoteEditing) {
				const editor = card.querySelector<HTMLElement>('.wn-sticky-note-paragraph-editor');
				if (editor) {
					editor.setCssStyles({ fontSize });
					if (this.container.ownerDocument.activeElement !== editor) {
						const displayContent = this.getDisplayContent(note.content || '');
						if (getStickyNoteEditorContent(editor) !== displayContent) {
							setStickyNoteEditorContent(editor, displayContent);
						}
					}
				}
			} else {
				const readingEl = card.querySelector<HTMLElement>('.wn-sticky-note-reading-content');
				if (readingEl) {
					readingEl.setCssStyles({ fontSize });
				}
				const lastSaved = this.lastSavedContents.get(noteId);
				if (lastSaved !== (note.content || '')) {
					this.lastSavedContents.set(noteId, note.content || '');
					this.renderNoteCard(dockContainer as HTMLElement, note, card);
				}
			}
		});
	}

	private createToolbar(): HTMLElement {
		if (this.mode === 'immersive' && !isMobile()) {
			const hoverTrigger = this.container.createDiv({ cls: 'wn-immersive-sticky-trigger webnovel-immersive-hover-trigger' });
			const toolbar = this.container.createDiv({ cls: 'wn-immersive-sticky-toolbar webnovel-immersive-toolbar' });

			const showToolbar = () => this.container.addClass('is-toolbar-visible');
			const hideToolbar = () => this.container.removeClass('is-toolbar-visible');
			hoverTrigger.addEventListener('mouseenter', showToolbar);
			hoverTrigger.addEventListener('mouseleave', hideToolbar);
			toolbar.addEventListener('mouseenter', showToolbar);
			toolbar.addEventListener('mouseleave', hideToolbar);
			this.addToolbarButtons(toolbar);
			return toolbar;
		}

		const toolbar = this.container.createDiv({ cls: 'wn-sticky-note-list-toolbar' });
		this.addToolbarButtons(toolbar);
		return toolbar;
	}

	private addToolbarButtons(toolbar: HTMLElement): void {
		const newBlankButton = toolbar.createEl('button', {
			cls: 'clickable-icon wn-sticky-note-toolbar-button'
		});
		setIcon(newBlankButton, 'plus');
		newBlankButton.setAttribute('aria-label', t('immersive.new-blank-note'));
		newBlankButton.onclick = () => this.createNewNote();

		const openFileButton = toolbar.createEl('button', {
			cls: 'clickable-icon wn-sticky-note-toolbar-button'
		});
		setIcon(openFileButton, 'folder-open');
		openFileButton.setAttribute('aria-label', t('immersive.open-file-as-note'));
		openFileButton.onclick = () => {
			new FileSuggestModal(this.app, this.plugin, file => {
				void this.app.vault.read(file)
					.then(content => this.createNewNote(file.path, content, file.basename))
					.catch(error => {
						Logger.error('[StickyNoteListRenderer] 读取便签文件失败:', error);
						showWarningNotice(t('modal.save-failed', { error: String(error) }));
					});
			}).open();
		};
	}

	public createNewNote(filePath?: string, content?: string, title?: string): void {
		const themeIndex = this.plugin.settings.nextNoteThemeIndex || 0;
		const themes = this.plugin.settings.noteThemes || [];
		const theme = themes[themeIndex] || { bg: '#FDF3B8', text: '#2C3E50' };
		this.plugin.settings.nextNoteThemeIndex = (themeIndex + 1) % Math.max(1, themes.length);

		const resolvedThemeIndex = themes.length > 0 ? themeIndex % themes.length : -1;
		const note: StickyNoteState = {
			id: Date.now().toString(36) + Math.random().toString(36).substring(2, 7),
			filePath,
			content: content || '',
			title: title || t('immersive.new-note-title'),
			top: '100px',
			left: '100px',
			width: '300px',
			height: '300px',
			color: theme.bg,
			textColor: theme.text,
			...(resolvedThemeIndex >= 0 ? { themeIndex: resolvedThemeIndex } : {}),
			isEditing: true
		};

		this.plugin.stickyNoteManager.updateNote(note);
		this.lastSavedContents.set(note.id, note.content || '');
		void this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes())
			.then(() => {
				if (this.isDestroyed) return;
				this.render();
				const dock = this.container.querySelector('.wn-immersive-sticky-dock, .wn-sticky-note-list-grid');
				const editor = dock?.querySelector<HTMLElement>(`[data-note-id="${note.id}"] .wn-sticky-note-paragraph-editor`);
				if (editor) {
					this.scheduleEditorFocus(editor);
				}
			})
			.catch(error => {
				if (this.isDestroyed) return;
				Logger.error('[StickyNoteListRenderer] 保存便签失败:', error);
				showWarningNotice(t('modal.save-failed', { error: String(error) }));
			});
		void this.plugin.saveSettings();
	}

	private renderNoteCard(
		dockContainer: HTMLElement,
		noteData: StickyNoteState,
		existingCard?: HTMLElement
	): HTMLElement {
		if (this.isDestroyed) {
			return existingCard ?? dockContainer;
		}

		if (!this.lastSavedContents.has(noteData.id)) {
			this.lastSavedContents.set(noteData.id, noteData.content || '');
		}

		const existingComponent = this.cardComponents.get(noteData.id);
		if (existingComponent) {
			existingComponent.unload();
			this.cardComponents.delete(noteData.id);
		}

		const noteCard = existingCard ?? dockContainer.createDiv();
		noteCard.empty();

		noteCard.className = 'wn-immersive-sticky-card webnovel-immersive-note-card wn-sticky-note-list-card';
		noteCard.dataset.noteId = noteData.id;
		noteCard.dataset.hasFilePath = noteData.filePath ? '1' : '0';
		const slotIndex = resolveNoteSlotIndex(noteData, this.plugin.settings.noteThemes || []);
		if (slotIndex >= 0) {
			noteCard.dataset.noteSlot = String(slotIndex + 1);
		} else {
			delete noteCard.dataset.noteSlot;
		}
		noteCard.setCssProps({
			'--wn-note-fallback-bg': noteData.color || '#FDF3B8',
			'--wn-note-fallback-text': noteData.textColor || '#2C3E50'
		});

		const fontSize = `${this.plugin.settings.immersive?.immersiveNoteFontSize || 14}px`;
		noteCard.setCssProps({ '--wn-sticky-note-font-size': fontSize });

		const titleEl = noteCard.createDiv({ cls: 'wn-immersive-sticky-title webnovel-immersive-note-title' });
		titleEl.createSpan({ text: noteData.title || t('immersive.note-default-title'), cls: 'webnovel-ellipsis' });

		const actionsEl = titleEl.createDiv({ cls: 'wn-sticky-note-card-actions' });

		if (isDesktop()) {
			const isFloating = noteData.isFloating !== false;
			const floatBtn = actionsEl.createEl('button', {
				cls: `clickable-icon wn-sticky-note-card-action-btn${isFloating ? ' is-active' : ''}`
			});
			floatBtn.dataset.action = 'toggle-floating';
			setIcon(floatBtn, 'picture-in-picture-2');
			const floatLabel = isFloating ? t('common.note-hide-floating') : t('common.note-show-floating');
			floatBtn.setAttribute('aria-label', floatLabel);
			floatBtn.onclick = (e: MouseEvent) => {
				e.stopPropagation();
				this.toggleNoteFloating(noteData.id);
			};
		}

		const isEditing = !!noteData.isEditing;
		const lastSaved = this.lastSavedContents.get(noteData.id) ?? (noteData.content || '');
		const isDirty = !this.plugin.settings.stickyNoteAutoSave && (noteData.content || '') !== lastSaved;
		const saveBtn = actionsEl.createEl('button', {
			cls: `clickable-icon wn-sticky-note-card-action-btn wn-sticky-note-save${isDirty ? ' is-active' : ''}`,
			attr: { type: 'button' }
		});
		saveBtn.dataset.action = 'save-note';
		setIcon(saveBtn, 'save');
		saveBtn.setAttribute('aria-label', t('common.note-save-content'));
		saveBtn.onclick = (e: MouseEvent) => {
			e.stopPropagation();
			void this.saveNote(noteData.id);
		};

		if (noteData.filePath) {
			const syncBtn = actionsEl.createEl('button', {
				cls: 'clickable-icon wn-sticky-note-card-action-btn wn-sticky-note-sync'
			});
			setIcon(syncBtn, 'refresh-cw');
			syncBtn.setAttribute('aria-label', t('common.note-sync-from-doc'));
			syncBtn.onclick = (e: MouseEvent) => {
				e.stopPropagation();
				void this.syncNoteFromFile(noteData.id);
			};
		}

		const toggleBtn = actionsEl.createEl('button', {
			cls: 'clickable-icon wn-sticky-note-card-action-btn wn-sticky-note-edit-toggle'
		});
		const toggleLabel = isEditing ? t('immersive.done-editing-tooltip') : t('immersive.edit-note-tooltip');
		setIcon(toggleBtn, isEditing ? 'eye' : 'pencil');
		toggleBtn.setAttribute('aria-label', toggleLabel);

		const paletteBtn = actionsEl.createEl('button', {
			cls: 'clickable-icon wn-sticky-note-card-action-btn wn-sticky-note-palette',
			attr: {
				type: 'button',
				'aria-haspopup': 'menu',
				'aria-expanded': 'false'
			}
		});
		paletteBtn.dataset.action = 'change-color';
		setIcon(paletteBtn, 'palette');
		paletteBtn.setAttribute('aria-label', t('common.note-change-color'));
		paletteBtn.onclick = (e: MouseEvent) => {
			e.stopPropagation();
			this.togglePalettePopover(noteData.id, paletteBtn);
		};

		const closeBtn = actionsEl.createEl('button', {
			cls: 'clickable-icon wn-sticky-note-card-action-btn webnovel-immersive-note-close'
		});
		setIcon(closeBtn, 'x');
		const closeLabel = t('immersive.close-note-tooltip');
		closeBtn.setAttribute('aria-label', closeLabel);
		closeBtn.onclick = (e: MouseEvent) => {
			e.stopPropagation();
			this.closeNote(noteData);
		};

		if (isEditing) {
			const displayContent = this.getDisplayContent(noteData.content || '');
			const editor = createStickyNoteParagraphEditor(
				noteCard,
				displayContent,
				'webnovel-immersive-note-textarea'
			);
			editor.setCssStyles({ fontSize });

			const stopPropagation = (e: Event) => e.stopPropagation();
			editor.addEventListener('keydown', stopPropagation);
			editor.addEventListener('keyup', stopPropagation);
			editor.addEventListener('keypress', stopPropagation);

			editor.addEventListener('input', () => {
				this.isSelfEditing = true;
				try {
					const currentNote = this.plugin.stickyNoteManager.getNotes().find(note => note.id === noteData.id) || noteData;
					const frontmatter = this.getFrontmatter(currentNote.content || '');
					const updatedNote: StickyNoteState = {
						...currentNote,
						content: frontmatter + getStickyNoteEditorContent(editor)
					};
					this.plugin.stickyNoteManager.updateNote(updatedNote, true);

					const isNowDirty = !this.plugin.settings.stickyNoteAutoSave
						&& (updatedNote.content || '') !== (this.lastSavedContents.get(updatedNote.id) ?? '');
					saveBtn.classList.toggle('is-active', isNowDirty);

					if (this.plugin.settings.stickyNoteAutoSave) {
						this.plugin.adaptiveDebounceManager.debounceFixed(`sticky-note-list-save-${updatedNote.id}`, () => {
							void this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes());
							if (!this.isDestroyed) {
								this.lastSavedContents.set(updatedNote.id, updatedNote.content || '');
								saveBtn.classList.remove('is-active');
							}
							if (updatedNote.filePath) {
								const file = this.app.vault.getAbstractFileByPath(updatedNote.filePath);
								if (file instanceof TFile) void this.app.vault.process(file, () => updatedNote.content || '');
							}
						}, 500);
					}
				} finally {
					queueMicrotask(() => { this.isSelfEditing = false; });
				}
			});

			toggleBtn.onclick = (e: MouseEvent) => {
				e.stopPropagation();
				void this.finishEditingNote(noteData.id, editor);
			};
		} else {
			const contentEl = noteCard.createDiv({
				cls: 'wn-my-sticky-content markdown-rendered wn-sticky-note-reading-content'
			});
			contentEl.tabIndex = -1;
			contentEl.setCssStyles({ fontSize });

			const cardComponent = new Component();
			this.cardComponents.set(noteData.id, cardComponent);
			cardComponent.load();

			const displayContent = this.getDisplayContent(noteData.content || '');
			void MarkdownRenderer.render(
				this.app,
				displayContent,
				contentEl,
				noteData.filePath || '',
				cardComponent
			).then(() => {
				if (this.isDestroyed || this.cardComponents.get(noteData.id) !== cardComponent) {
					cardComponent.unload();
					return;
				}
				if (contentEl.isConnected) {
					injectSoftBreakIndentPlaceholders(contentEl, false);
				}
			}).catch(error => {
				if (this.isDestroyed || this.cardComponents.get(noteData.id) !== cardComponent) {
					cardComponent.unload();
					return;
				}
				Logger.error('[StickyNoteListRenderer] 渲染 Markdown 失败:', error);
			});

			toggleBtn.onclick = (e: MouseEvent) => {
				e.stopPropagation();
				this.startEditingNote(noteData.id);
			};
		}

		return noteCard;
	}

	private async saveNote(noteId: string): Promise<void> {
		try {
			const currentNote = this.plugin.stickyNoteManager.getNotes().find(item => item.id === noteId);
			if (!currentNote) return;

			const dock = this.container.querySelector('.wn-immersive-sticky-dock, .wn-sticky-note-list-grid');
			const card = dock?.querySelector<HTMLElement>(`[data-note-id="${noteId}"]`);
			const editor = card?.querySelector<HTMLElement>('.wn-sticky-note-paragraph-editor');
			const frontmatter = this.getFrontmatter(currentNote.content || '');
			const fullContent = editor
				? frontmatter + getStickyNoteEditorContent(editor)
				: (currentNote.content || '');

			if (currentNote.filePath) {
				const file = this.app.vault.getAbstractFileByPath(currentNote.filePath);
				if (!(file instanceof TFile)) {
					showWarningNotice(t('modal.save-failed', { error: currentNote.filePath }));
					return;
				}

				const updatedNote: StickyNoteState = {
					...currentNote,
					content: fullContent
				};
				this.plugin.stickyNoteManager.updateNote(updatedNote);
				await this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes());
				await this.app.vault.process(file, () => fullContent);
				if (this.isDestroyed) return;

				this.lastSavedContents.set(noteId, fullContent);
				card?.querySelector<HTMLButtonElement>('button[data-action="save-note"]')?.classList.remove('is-active');
				showPluginNotice(t('modal.note-synced-to-doc'));
				return;
			}

			if (fullContent !== (currentNote.content || '')) {
				this.plugin.stickyNoteManager.updateNote({ ...currentNote, content: fullContent });
			}

			new SaveStickyNoteModal(this.app, async (fileName: string, folderPath: string) => {
				const normalizedName = fileName.endsWith('.md') ? fileName : `${fileName}.md`;
				const fullPath = folderPath ? `${folderPath}/${normalizedName}` : normalizedName;
				if (this.app.vault.getAbstractFileByPath(fullPath)) {
					showWarningNotice(t('modal.file-already-exists', { path: fullPath }));
					return;
				}

				const file = await this.app.vault.create(fullPath, fullContent);
				const latestNote = this.plugin.stickyNoteManager.getNotes().find(item => item.id === noteId) || currentNote;
				const linkedNote: StickyNoteState = {
					...latestNote,
					filePath: file.path,
					title: file.basename,
					content: fullContent
				};
				this.plugin.stickyNoteManager.updateNote(linkedNote);
				await this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes());
				if (!this.isDestroyed) {
					this.lastSavedContents.set(noteId, fullContent);
					const latestDock = this.container.querySelector('.wn-immersive-sticky-dock, .wn-sticky-note-list-grid');
					const latestCard = latestDock?.querySelector<HTMLElement>(`[data-note-id="${noteId}"]`);
					if (latestDock && latestCard) {
						this.renderNoteCard(latestDock as HTMLElement, linkedNote, latestCard);
					} else {
						this.render();
					}
				}
				showPluginNotice(t('modal.saved-as', { path: fullPath }));
			}).open();
		} catch (error) {
			if (this.isDestroyed) return;
			Logger.error('[StickyNoteListRenderer] 保存便签失败:', error);
			showWarningNotice(t('modal.save-failed', { error: String(error) }));
		}
	}

	private closePalettePopover(): void {
		const cleanup = this.activePaletteCleanup;
		this.activePaletteCleanup = null;
		this.activePaletteNoteId = null;
		cleanup?.();
	}

	private togglePalettePopover(noteId: string, anchorEl: HTMLButtonElement): void {
		if (this.activePaletteNoteId === noteId) {
			this.closePalettePopover();
			return;
		}
		this.closePalettePopover();

		const doc = anchorEl.ownerDocument;
		const win = doc?.defaultView ?? window;
		if (!doc?.body) return;

		const currentNote = this.plugin.stickyNoteManager.getNotes().find(item => item.id === noteId);
		if (!currentNote) return;

		const themes = this.plugin.settings.noteThemes?.length
			? this.plugin.settings.noteThemes
			: FALLBACK_NOTE_THEMES;
		const activeSlotIndex = resolveNoteSlotIndex(currentNote, themes);

		const popoverEl = doc.body.createDiv({
			cls: 'wn-sticky-note-list-palette-popup',
			attr: {
				role: 'menu',
				'aria-label': t('common.note-change-color')
			}
		});

		themes.forEach((theme, index) => {
			const swatch = popoverEl.createEl('button', {
				cls: `wn-my-sticky-swatch wn-sticky-note-list-swatch${index === activeSlotIndex ? ' is-selected' : ''}`,
				text: 'Aa',
				attr: {
					type: 'button',
					role: 'menuitem',
					'aria-label': t('setting.theme-note-preset', { index: String(index + 1) })
				}
			});
			swatch.dataset.noteSlot = String(index + 1);
			swatch.setCssProps({
				'--wn-note-fallback-bg': theme.bg,
				'--wn-note-fallback-text': theme.text
			});
			swatch.onclick = (e: MouseEvent) => {
				e.stopPropagation();
				this.applyNoteTheme(noteId, theme, index);
				this.closePalettePopover();
			};
		});

		this.positionPalettePopover(anchorEl, popoverEl, win);
		anchorEl.setAttribute('aria-expanded', 'true');
		this.activePaletteNoteId = noteId;

		const onPointerDown = (event: PointerEvent) => {
			const target = event.target && typeof event.target === 'object' && 'nodeType' in event.target
				? (event.target as Node)
				: null;
			if (target && (popoverEl.contains(target) || anchorEl.contains(target))) {
				return;
			}
			this.closePalettePopover();
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				event.preventDefault();
				this.closePalettePopover();
				anchorEl.focus?.({ preventScroll: true });
			}
		};
		const onScroll = (event: Event) => {
			const target = event.target && typeof event.target === 'object' && 'nodeType' in event.target
				? (event.target as Node)
				: null;
			if (target && popoverEl.contains(target)) return;
			this.closePalettePopover();
		};
		const onResize = () => this.closePalettePopover();
		const onWindowUnload = () => this.closePalettePopover();

		doc.addEventListener('pointerdown', onPointerDown, true);
		doc.addEventListener('keydown', onKeyDown);
		win.addEventListener('scroll', onScroll, true);
		win.addEventListener('resize', onResize);
		win.addEventListener('unload', onWindowUnload);

		this.activePaletteCleanup = () => {
			doc.removeEventListener('pointerdown', onPointerDown, true);
			doc.removeEventListener('keydown', onKeyDown);
			win.removeEventListener('scroll', onScroll, true);
			win.removeEventListener('resize', onResize);
			win.removeEventListener('unload', onWindowUnload);
			if (anchorEl.isConnected !== false) {
				anchorEl.setAttribute('aria-expanded', 'false');
			}
			popoverEl.remove();
		};
	}

	private positionPalettePopover(anchorEl: HTMLElement, popoverEl: HTMLElement, win: Window): void {
		if (typeof anchorEl.getBoundingClientRect !== 'function') return;

		const rect = anchorEl.getBoundingClientRect();
		const padding = 8;
		const gap = 4;
		const estimatedWidth = 114;
		const estimatedHeight = 114;
		const viewportWidth = win.innerWidth || 360;
		const viewportHeight = win.innerHeight || 640;

		const preferredLeft = rect.right - estimatedWidth;
		const left = Math.max(padding, Math.min(preferredLeft, viewportWidth - estimatedWidth - padding));
		const spaceBelow = Math.max(0, viewportHeight - rect.bottom - gap - padding);
		const spaceAbove = Math.max(0, rect.top - gap - padding);
		const openBelow = spaceBelow >= estimatedHeight || spaceBelow >= spaceAbove;

		const props: Record<string, string> = {
			'--wn-palette-left': `${Math.round(left)}px`
		};
		if (openBelow) {
			props['--wn-palette-top'] = `${Math.round(rect.bottom + gap)}px`;
		} else {
			props['--wn-palette-bottom'] = `${Math.round(viewportHeight - rect.top + gap)}px`;
		}
		popoverEl.toggleClass('is-dropup', !openBelow);
		popoverEl.setCssProps(props);
	}

	private applyNoteTheme(noteId: string, theme: ThemeScheme, index: number): void {
		const currentNote = this.plugin.stickyNoteManager.getNotes().find(item => item.id === noteId);
		if (!currentNote) return;

		const updatedNote: StickyNoteState = {
			...currentNote,
			color: theme.bg,
			textColor: theme.text,
			themeIndex: index
		};
		this.plugin.stickyNoteManager.updateNote(updatedNote);
		void this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes())
			.catch(error => {
				Logger.error('[StickyNoteListRenderer] 保存便签主题失败:', error);
			});
		this.syncNotesFromManager();
	}

	private async syncNoteFromFile(noteId: string): Promise<void> {
		try {
			const note = this.plugin.stickyNoteManager.getNotes().find(item => item.id === noteId);
			if (!note?.filePath) return;

			const file = this.app.vault.getAbstractFileByPath(note.filePath);
			if (!(file instanceof TFile)) return;

			const content = await this.app.vault.read(file);
			const latestNote = this.plugin.stickyNoteManager.getNotes().find(item => item.id === noteId);
			if (!latestNote || latestNote.filePath !== file.path) return;

			const updatedNote: StickyNoteState = {
				...latestNote,
				content
			};
			this.plugin.stickyNoteManager.updateNote(updatedNote);
			await this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes());
			if (this.isDestroyed) return;
			this.lastSavedContents.set(noteId, content);

			const dock = this.container.querySelector('.wn-immersive-sticky-dock, .wn-sticky-note-list-grid');
			const existingCard = dock?.querySelector<HTMLElement>(`[data-note-id="${noteId}"]`);
			if (dock && existingCard) {
				this.renderNoteCard(dock as HTMLElement, updatedNote, existingCard);
			} else {
				this.render();
			}

			showPluginNotice(t('modal.note-synced'));
		} catch (error) {
			if (this.isDestroyed) return;
			Logger.error('[StickyNoteListRenderer] 从关联文档同步便签失败:', error);
			showWarningNotice(t('modal.save-failed', { error: String(error) }));
		}
	}

	private startEditingNote(noteId: string): void {
		const currentNote = this.plugin.stickyNoteManager.getNotes().find(n => n.id === noteId);
		if (!currentNote) return;

		const updatedNote: StickyNoteState = {
			...currentNote,
			isEditing: true
		};
		this.plugin.stickyNoteManager.updateNote(updatedNote);

		const dock = this.container.querySelector('.wn-immersive-sticky-dock, .wn-sticky-note-list-grid');
		if (!dock) {
			this.render();
			return;
		}

		const existingCard = dock.querySelector<HTMLElement>(`[data-note-id="${noteId}"]`);
		if (existingCard) {
			const newCard = this.renderNoteCard(dock as HTMLElement, updatedNote, existingCard);
			const editor = newCard.querySelector<HTMLElement>('.wn-sticky-note-paragraph-editor');
			if (editor) {
				this.scheduleEditorFocus(editor);
			}
		} else {
			this.render();
		}
	}

	private async finishEditingNote(noteId: string, editor: HTMLElement): Promise<void> {
		try {
			const currentNote = this.plugin.stickyNoteManager.getNotes().find(n => n.id === noteId);
			if (!currentNote) {
				if (!this.isDestroyed) this.render();
				return;
			}

			const frontmatter = this.getFrontmatter(currentNote.content || '');
			const editorContent = getStickyNoteEditorContent(editor);
			const fullContent = frontmatter + editorContent;

			const updatedNote: StickyNoteState = {
				...currentNote,
				content: fullContent,
				isEditing: false
			};
			this.plugin.stickyNoteManager.updateNote(updatedNote);
			await this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes());

			if (updatedNote.filePath) {
				const file = this.app.vault.getAbstractFileByPath(updatedNote.filePath);
				if (file instanceof TFile) {
					await this.app.vault.process(file, () => fullContent);
				}
			}

			if (this.isDestroyed) return;
			this.lastSavedContents.set(updatedNote.id, fullContent);

			const dock = this.container.querySelector('.wn-immersive-sticky-dock, .wn-sticky-note-list-grid');
			if (!dock) {
				this.render();
				return;
			}

			const existingCard = dock.querySelector<HTMLElement>(`[data-note-id="${noteId}"]`);
			if (existingCard) {
				this.renderNoteCard(dock as HTMLElement, updatedNote, existingCard);
			} else {
				this.render();
			}
		} catch (error) {
			if (this.isDestroyed) return;
			Logger.error('[StickyNoteListRenderer] 完成便签编辑保存失败:', error);
			showWarningNotice(t('modal.save-failed', { error: String(error) }));
		}
	}

	private closeNote(noteData: StickyNoteState): void {
		const latestNote = this.plugin.stickyNoteManager.getNotes().find(note => note.id === noteData.id) || noteData;
		const isEditing = !!latestNote.isEditing;
		const dock = this.container.querySelector('.wn-immersive-sticky-dock, .wn-sticky-note-list-grid');
		const editor = dock?.querySelector<HTMLElement>(`[data-note-id="${latestNote.id}"] .wn-sticky-note-paragraph-editor`);

		let currentContent = latestNote.content || '';
		if (isEditing && editor) {
			const frontmatter = this.getFrontmatter(latestNote.content || '');
			currentContent = frontmatter + getStickyNoteEditorContent(editor);
		}

		const lastSaved = this.lastSavedContents.get(latestNote.id) || '';
		const shouldPrompt = (!latestNote.filePath && currentContent.trim().length > 0)
			|| (!!latestNote.filePath && currentContent !== lastSaved);

		const performRemove = async () => {
			this.cardComponents.get(latestNote.id)?.unload();
			this.cardComponents.delete(latestNote.id);
			await this.plugin.stickyNoteManager.removeNoteAndWait(latestNote.id);
			this.lastSavedContents.delete(latestNote.id);
			if (this.isDestroyed) return;
			this.render();
		};

		if (!shouldPrompt) {
			void performRemove();
			return;
		}

		new ConfirmCloseModal(this.app, async shouldSave => {
			if (!shouldSave) {
				await performRemove();
				return;
			}

			if (latestNote.filePath) {
				const file = this.app.vault.getAbstractFileByPath(latestNote.filePath);
				if (!(file instanceof TFile)) throw new Error(`Linked note file not found: ${latestNote.filePath}`);
				await this.app.vault.process(file, () => currentContent);
				showPluginNotice(t('modal.note-saved'));
				await performRemove();
				return;
			}

			new SaveStickyNoteModal(this.app, async (fileName: string, folderPath: string) => {
				const fullPath = `${folderPath ? `${folderPath}/` : ''}${fileName.endsWith('.md') ? fileName : `${fileName}.md`}`;
				if (this.app.vault.getAbstractFileByPath(fullPath)) {
					showWarningNotice(t('modal.file-already-exists', { path: fullPath }));
					return;
				}
				await this.app.vault.create(fullPath, currentContent);
				showPluginNotice(t('modal.saved-as', { path: fullPath }));
				await performRemove();
			}).open();
		}).open();
	}

	private toggleNoteFloating(noteId: string): void {
		const notes = this.plugin.stickyNoteManager.getNotes();
		const note = notes.find(item => item.id === noteId);
		if (!note) return;

		note.isFloating = note.isFloating === false;
		this.plugin.stickyNoteManager.updateNote(note);
		void this.plugin.stickyNoteManager.saveNotes(this.plugin.stickyNoteManager.getNotes())
			.catch(error => {
				Logger.error('[StickyNoteListRenderer] 切换悬浮便签状态失败:', error);
			});
		this.syncNotesFromManager();
	}

	private getFrontmatter(content: string): string {
		const match = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
		return match?.[0] || '';
	}

	private getDisplayContent(content: string): string {
		const frontmatter = this.getFrontmatter(content);
		return frontmatter ? content.substring(frontmatter.length) : content;
	}
}
