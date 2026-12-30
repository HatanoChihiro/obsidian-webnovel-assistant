import { showWarningNotice } from '../services/PluginNoticeService';
import { Modal, Setting, TFile } from 'obsidian';
import type { App } from 'obsidian';
import {
	collectExistingLoreTypes,
	type CharacterManager,
	type LoreEntry,
	type LoreEvolutionStage,
	type LoreExitInfo,
	type LoreRelationItem,
	type LoreSnapshot
} from '../services/CharacterManager';
import {
	cloneEvolutionStage,
	cloneExitInfo,
	cloneRelationItem
} from '../services/lore/LoreEvolutionModel';
import { parseLoreBodyForEditing } from '../services/LoreTemplateService';
import type { TimelineManager } from '../services/TimelineManager';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import { LoreCardRenderer } from './components/LoreCardRenderer';
import {
	loadLoreScopePickerData,
	type LoreScopeDataPluginLike
} from './components/lore/LoreScopePicker';
import {
	createLoreModalTabsShell,
	renderLoreModalRelationsAndEvolutionTabs
} from './components/lore/LoreModalTabsHelper';
import { renderLoreExitEditor } from './components/lore/LoreExitEditor';
import { SearchableSelect } from './components/SearchableSelect';
import { SingleSelectDropdown } from './components/SingleSelectDropdown';
import { getDestructiveButtonClass } from '../utils/ui';
import { t } from '../i18n';

export type LoreEditTabId = 'base' | 'relations' | 'evolution';

export interface LoreEditModalOptions {
	initialTab?: LoreEditTabId;
	focusStageTitle?: string;
}

export interface LoreEditPlugin extends LoreScopeDataPluginLike {
	app: App;
	settings?: Partial<WebNovelAssistantPlugin['settings']>;
	cacheManager?: Partial<WebNovelAssistantPlugin['cacheManager']>;
	timelineManager?: Partial<Pick<TimelineManager, 'loadEntries' | 'getTimelineFile'>>;
	characterManager: {
		getLoreSnapshot?: CharacterManager['getLoreSnapshot'];
		updateLoreEntry?: CharacterManager['updateLoreEntry'];
		deleteLoreEntry?: CharacterManager['deleteLoreEntry'];
		getLoreEntriesInFileOrder?: CharacterManager['getLoreEntriesInFileOrder'];
		findLoreFolder?: CharacterManager['findLoreFolder'];
		getAvailableLoreCategories?: CharacterManager['getAvailableLoreCategories'];
		isBorrowedLoreEntry?: CharacterManager['isBorrowedLoreEntry'];
	};
}

class LoreDeleteConfirmModal extends Modal {
	private readonly loreName: string;
	private readonly isSingleFile: boolean;
	private readonly onConfirm: () => Promise<void>;
	private isDeleting = false;

	constructor(
		app: App,
		loreName: string,
		isSingleFile: boolean,
		onConfirm: () => Promise<void>
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading');
		this.loreName = loreName;
		this.isSingleFile = isSingleFile;
		this.onConfirm = onConfirm;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl).setName(t('modal.lore-delete-title')).setHeading();

		contentEl.createEl('p', {
			text: this.isSingleFile
				? t('modal.lore-delete-confirm-single', { name: this.loreName })
				: t('modal.lore-delete-confirm-entry', { name: this.loreName }),
			cls: 'setting-item-description'
		});

		const btnContainer = contentEl.createDiv({ cls: 'wn-base-button-container' });
		const cancelBtn = btnContainer.createEl('button', {
			type: 'button',
			text: t('common.cancel')
		});
		cancelBtn.onclick = () => {
			if (!this.isDeleting) this.close();
		};

		const confirmBtn = btnContainer.createEl('button', {
			type: 'button',
			text: t('modal.lore-delete-confirm-btn'),
			cls: getDestructiveButtonClass()
		});
		confirmBtn.onclick = async () => {
			if (this.isDeleting) return;
			this.isDeleting = true;
			confirmBtn.disabled = true;
			cancelBtn.disabled = true;
			try {
				await this.onConfirm();
				this.close();
			} finally {
				this.isDeleting = false;
			}
		};
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class LoreEditModal extends Modal {
	private plugin: LoreEditPlugin;
	private entry: LoreEntry;
	private bookPath: string;
	private options: LoreEditModalOptions;
	private snapshot: LoreSnapshot | null = null;

	private loreName: string = '';
	private loreType: string = '';
	private loreAliases: string = '';
	private loreDescription: string = '';
	private loreRelations: LoreRelationItem[] = [];
	private loreEvolutions: LoreEvolutionStage[] = [];
	private loreExit?: LoreExitInfo;
	private activeTab: LoreEditTabId = 'base';

	private isSaving: boolean = false;
	private isModalClosed: boolean = false;
	private applyRecentEditOrder: (() => void) | null = null;

	constructor(
		app: App,
		plugin: LoreEditPlugin,
		entry: LoreEntry,
		contextBookPath?: string,
		options?: LoreEditModalOptions
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal');
		this.modalEl.addClass('wn-modal-content-heading');
		this.modalEl.addClass('wn-lore-edit-modal-shell');
		this.plugin = plugin;
		this.entry = entry;
		this.bookPath = contextBookPath || '';
		this.options = options ?? {};
		this.activeTab = options?.initialTab ?? 'base';
	}

	async onOpen(): Promise<void> {
		this.isModalClosed = false;
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('wn-add-lore-modal');
		contentEl.addClass('wn-edit-lore-modal');

		new Setting(contentEl).setName(t('modal.edit-lore')).setHeading();

		// Load snapshot
		try {
			this.snapshot = this.plugin.characterManager.getLoreSnapshot
				? await this.plugin.characterManager.getLoreSnapshot(this.entry, this.bookPath)
				: null;
		} catch {
			showWarningNotice(t('notice.lore-save-failed'));
			this.close();
			return;
		}
		if (this.isModalClosed) return;

		if (!this.snapshot) {
			showWarningNotice(t('notice.lore-save-failed'));
			this.close();
			return;
		}

		if (this.snapshot.isBorrowed) {
			showWarningNotice(t('notice.lore-borrowed-readonly'));
			this.close();
			return;
		}

		this.loreName = this.snapshot.name;
		this.loreType = this.snapshot.type;
		this.loreAliases = this.snapshot.aliases;
		this.loreDescription = this.snapshot.body;
		this.loreRelations = this.snapshot.relations.map(cloneRelationItem);
		this.loreEvolutions = (this.snapshot.evolutions ?? []).map(cloneEvolutionStage);
		this.loreExit = cloneExitInfo(this.snapshot.exit);

		const existingLoreEntries = this.plugin.characterManager.getLoreEntriesInFileOrder
			? this.plugin.characterManager.getLoreEntriesInFileOrder(this.bookPath)
			: [];
		const existingLoreNames = Array.from(new Set(existingLoreEntries.map(e => e.heading).filter(Boolean)));
		const categories = await this.plugin.characterManager.getAvailableLoreCategories?.(this.bookPath);
		if (this.isModalClosed) return;
		const existingFiles = (categories ?? []).map(category => category.file).filter((file): file is TFile => file instanceof TFile);
		const existingTypes = new Set(await collectExistingLoreTypes(this.app.vault, existingFiles));
		if (this.isModalClosed) return;
		if (this.loreType) existingTypes.add(this.loreType);

		const scopePickerData = await loadLoreScopePickerData(this.app, this.plugin, this.bookPath);
		if (this.isModalClosed) return;

		// Tab bar: 基础档案 | 状态演变 | 关系
		const {
			panelsWrap,
			basePanel,
			relationsPanel,
			evolutionPanel,
			refreshTabLabels,
			setActiveTab
		} = createLoreModalTabsShell(contentEl, {
			getRelationsCount: () => this.loreRelations.length,
			getEvolutionsCount: () => this.loreEvolutions.length,
			onTabChange: (tabId) => {
				this.activeTab = tabId;
			}
		});

		// ==================== TAB 1: 基础档案 ====================
		new Setting(basePanel)
			.setName(t('modal.lore-category'))
			.setDesc(this.snapshot.categoryDisplayName || this.snapshot.category || '');

		const nameSetting = new Setting(basePanel)
			.setName(t('modal.lore-name'))
			.addText(text => text
				.setValue(this.loreName)
				.onChange(value => {
					this.loreName = value;
				}));
		nameSetting.settingEl.addClass('wn-lore-inline-setting');

		const typeSetting = new Setting(basePanel)
			.setName(t('modal.lore-type'))
			.setDesc(t('modal.lore-type-desc'));
		typeSetting.settingEl.addClass('wn-lore-inline-setting');

		new SearchableSelect({
			container: typeSetting.controlEl,
			cls: 'wn-lore-type-select',
			ariaLabel: t('modal.lore-type'),
			emptyOptionLabel: t('modal.lore-type-none'),
			placeholder: t('modal.new-type-placeholder'),
			allowCustomValue: true,
			options: Array.from(existingTypes, type => ({ value: type, label: type })),
			value: this.loreType,
			onChange: (val) => {
				this.loreType = val.trim();
			}
		});

		const aliasSetting = new Setting(basePanel)
			.setName(t('modal.lore-aliases'))
			.setDesc(t('modal.lore-aliases-desc'))
			.addText(text => text
				.setValue(this.loreAliases)
				.onChange(value => {
					this.loreAliases = value;
				}));
		aliasSetting.settingEl.addClass('wn-lore-inline-setting');

		const parsedBody = parseLoreBodyForEditing(this.loreDescription);
		const baseAttributeKeys = Array.from(new Set(
			parsedBody.fields
				.filter(f => f.type === 'colon_field' && f.label.trim())
				.map(f => f.label.trim())
		));

		const bodyValues: Record<string, string> = {};
		const bodyContainer = basePanel.createDiv({ cls: 'wn-lore-template-container' });
		let lastSectionHeading: string | undefined;
		for (const field of parsedBody.fields) {
			if (field.sectionHeading && field.sectionHeading !== lastSectionHeading && field.type !== 'heading_section') {
				bodyContainer.createDiv({ cls: 'wn-lore-template-section-title', text: field.sectionHeading });
			}
			lastSectionHeading = field.sectionHeading;
			new Setting(bodyContainer)
				.setName(field.label || t('modal.lore-description'))
				.addTextArea(text => {
					text.inputEl.rows = field.isMultiline ? 3 : 1;
					text.setValue(field.defaultValue).onChange(value => {
						bodyValues[field.id] = value;
						this.loreDescription = parsedBody.render(bodyValues);
					});
				});
		}

		// 退场设置（基础档案底部）
		const exitContainerEl = basePanel.createDiv({ cls: 'wn-lore-exit-host' });
		renderLoreExitEditor(exitContainerEl, {
			exit: this.loreExit,
			scopePickerData,
			onChange: (nextExit) => {
				this.loreExit = nextExit;
			}
		});

		// ==================== TAB 2 & 3: 关系与状态演变 ====================
		const { applyRecentEditOrder } = renderLoreModalRelationsAndEvolutionTabs({
			relationsPanel,
			evolutionPanel,
			panelsWrap,
			relations: this.loreRelations,
			evolutions: this.loreEvolutions,
			existingLoreNames,
			scopePickerData,
			getAttributeSuggestions: () => baseAttributeKeys,
			focusStageTitle: this.options.focusStageTitle,
			onChanged: refreshTabLabels
		});
		this.applyRecentEditOrder = applyRecentEditOrder;

		// Activate requested initial tab
		setActiveTab(this.activeTab);

		// Footer bar: destructive Delete on the left, Save CTA on the right
		const footerEl = contentEl.createDiv({ cls: 'wn-lore-edit-footer wn-base-button-container' });
		const leftGroup = footerEl.createDiv({ cls: 'wn-lore-edit-footer-left' });
		const rightGroup = footerEl.createDiv({ cls: 'wn-lore-edit-footer-right' });

		const isBorrowed = Boolean(this.plugin.characterManager.isBorrowedLoreEntry?.(this.entry, this.bookPath));
		if (!isBorrowed && typeof this.plugin.characterManager.deleteLoreEntry === 'function') {
			const deleteBtn = leftGroup.createEl('button', {
				type: 'button',
				text: t('common.delete'),
				cls: getDestructiveButtonClass()
			});
			deleteBtn.onclick = () => {
				if (this.isSaving) return;
				const displayName = (this.snapshot?.heading || this.entry.heading || this.entry.file.basename).trim();
				const isSingleFile = Boolean(this.snapshot?.isSingleFile);
				new LoreDeleteConfirmModal(this.app, displayName, isSingleFile, async () => {
					if (this.isSaving) return;
					this.isSaving = true;
					deleteBtn.disabled = true;
					saveBtn.disabled = true;
					try {
						const deleted = await this.plugin.characterManager.deleteLoreEntry!(this.entry, {
							contextBookPath: this.bookPath,
							expectedSnapshot: this.snapshot ?? undefined
						});
						if (deleted) {
							LoreCardRenderer.clearLoreBodyCache(this.entry.file);
							this.isSaving = false;
							if (!this.isModalClosed) {
								this.close();
							}
							return;
						}
					} catch {
						showWarningNotice(t('notice.lore-delete-failed'));
					} finally {
						this.isSaving = false;
						if (!this.isModalClosed) {
							deleteBtn.disabled = false;
							saveBtn.disabled = false;
						}
					}
				}).open();
			};
		}

		const saveBtn = rightGroup.createEl('button', {
			type: 'button',
			text: t('common.save'),
			cls: 'mod-cta'
		});
		saveBtn.onclick = async () => {
			if (this.isSaving) return;
			if (!this.loreName.trim()) {
				showWarningNotice(t('notice.lore-name-invalid'));
				return;
			}
			this.isSaving = true;
			saveBtn.disabled = true;
			try {
				const success = await this.saveLore();
				if (success) {
					LoreCardRenderer.clearLoreBodyCache(this.entry.file);
					this.isSaving = false;
					if (!this.isModalClosed) {
						this.close();
					}
					return;
				}
				showWarningNotice(t('notice.lore-save-failed'));
			} catch {
				showWarningNotice(t('notice.lore-save-failed'));
			} finally {
				this.isSaving = false;
				if (!this.isModalClosed) {
					saveBtn.disabled = false;
				}
			}
		};
	}

	close(): void {
		if (this.isSaving) return;
		super.close();
	}

	onClose(): void {
		this.isModalClosed = true;
		this.applyRecentEditOrder = null;
		const { contentEl } = this;
		SingleSelectDropdown.closeInside(contentEl);
		contentEl.empty();
	}

	async saveLore(): Promise<boolean> {
		if (!this.plugin.characterManager.updateLoreEntry) return false;
		this.applyRecentEditOrder?.();
		return this.plugin.characterManager.updateLoreEntry(this.entry, {
			oldHeading: this.snapshot ? this.snapshot.heading : this.entry.heading,
			newHeading: this.loreName,
			type: this.loreType,
			aliases: this.loreAliases,
			body: this.loreDescription,
			relations: this.loreRelations,
			evolutions: this.loreEvolutions,
			exit: this.loreExit ?? { exited: false },
			contextBookPath: this.bookPath,
			expectedSnapshot: this.snapshot ?? undefined
		});
	}
}
