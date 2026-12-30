import { showWarningNotice } from '../services/PluginNoticeService';
import { Modal, Setting, TFile } from 'obsidian';
import type { App, TFolder, ButtonComponent } from 'obsidian';
import {
	collectExistingLoreTypes,
	type CharacterManager,
	type LoreCategoryOption,
	type LoreEvolutionStage,
	type LoreExitInfo,
	type LoreRelationItem
} from '../services/CharacterManager';
import { t } from '../i18n';
import { FileSuggestModal } from './FileSuggestModal';
import {
	parseLoreTemplate,
	normalizeLoreTemplateHistory,
	rememberLoreTemplatePath,
	removeLoreTemplatePath,
	type ParsedTemplate
} from '../services/LoreTemplateService';
import type { AccurateCountSettings } from '../types/settings';
import { Logger } from '../utils/Logger';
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
import type { LoreEditTabId } from './LoreEditModal';

export type { LoreRelationItem };

export interface AddLorePlugin extends LoreScopeDataPluginLike {
	characterManager: Pick<CharacterManager, 'findLoreFolder' | 'getLoreEntriesInFileOrder' | 'createLoreEntry' | 'getAvailableLoreCategories'>
		& Partial<Pick<CharacterManager, 'getAvailableLoreFolders'>>;
	settings: Pick<AccurateCountSettings, 'loreTemplateHistory'> & Partial<AccurateCountSettings>;
	saveSettings(): Promise<void>;
}

interface TemplateDraftCacheEntry {
	content: string;
	values: Record<string, string>;
}

export class AddLoreModal extends Modal {
	private plugin: AddLorePlugin;
	private loreName: string;
	private loreCategory: string;
	private loreType: string;
	private loreAliases: string;
	private loreDescription: string;
	private loreRelations: LoreRelationItem[];
	private loreEvolutions: LoreEvolutionStage[];
	private loreExit?: LoreExitInfo;
	private activeTab: LoreEditTabId = 'base';
	private evolutionAttrSuggestions: string[] = [];
	private refreshEvolutionListView: (() => void) | null = null;
	private bookPath: string;
	private isSingleFileMode: boolean = false;
	private availableCategories: LoreCategoryOption[] = [];
	private availableFolders: LoreCategoryOption[] = [];
	private selectedTargetFile: TFile | null = null;
	private selectedTargetFolderPath: string | null = null;
	private categorySetting: Setting | null = null;

	private selectedTemplateFile: TFile | null = null;
	private parsedTemplate: ParsedTemplate | null = null;
	private templateDraftCache = new Map<string, TemplateDraftCacheEntry>();
	private templateReadToken: number = 0;
	private isReadingTemplate: boolean = false;
	private isUpdatingHistory: boolean = false;
	private isSaving: boolean = false;
	private isModalClosed: boolean = false;

	private templateSetting: Setting | null = null;
	private selectTemplateBtn: ButtonComponent | null = null;
	private clearTemplateBtn: ButtonComponent | null = null;
	private templateHistoryContainerEl: HTMLElement | null = null;
	private historyButtons: Array<{ button: ButtonComponent; action: 'use' | 'remove'; isAvailable?: boolean }> = [];
	private templateContainerEl: HTMLElement | null = null;
	private descriptionSetting: Setting | null = null;
	private applyRecentEditOrder: (() => void) | null = null;
	private saveSetting: Setting | null = null;
	private saveButton: ButtonComponent | null = null;

	constructor(app: App, plugin: AddLorePlugin, initialName: string, bookPath: string) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal');
		this.modalEl.addClass('wn-modal-content-heading');
		this.modalEl.addClass('wn-lore-edit-modal-shell');
		this.plugin = plugin;
		this.loreName = initialName;
		this.loreCategory = '';
		this.loreType = '';
		this.loreAliases = '';
		this.loreDescription = '';
		this.loreRelations = [];
		this.loreEvolutions = [];
		this.bookPath = bookPath;
	}

	/**
	 * 查找设定文件夹（支持多语言文件夹名）
	 */
	findLoreFolder(): TFolder | null {
		return this.plugin.characterManager.findLoreFolder(this.bookPath);
	}

	private isHistoryActionDisabled(): boolean {
		return this.isModalClosed || this.isSaving || this.isReadingTemplate || this.isUpdatingHistory;
	}

	private updateSaveButtonState(): void {
		if (this.saveButton) {
			this.saveButton.setDisabled(this.isSaving || this.isReadingTemplate || this.isUpdatingHistory);
		}
	}

	private updateTemplateActionButtonsState(): void {
		const disabled = this.isSaving || this.isReadingTemplate || this.isUpdatingHistory;
		if (this.selectTemplateBtn) {
			this.selectTemplateBtn.setDisabled(disabled);
		}
		if (this.clearTemplateBtn) {
			this.clearTemplateBtn.setDisabled(disabled);
		}
	}

	private updateHistoryButtonsState(): void {
		const disabled = this.isHistoryActionDisabled();
		for (const item of this.historyButtons) {
			if (item.action === 'use') {
				item.button.setDisabled(disabled || !item.isAvailable);
			} else {
				item.button.setDisabled(disabled);
			}
		}
	}

	private updateAllButtonsState(): void {
		this.updateSaveButtonState();
		this.updateTemplateActionButtonsState();
		this.updateHistoryButtonsState();
	}

	private updateTemplateSettingUI(): void {
		if (!this.templateSetting) return;

		const hint = t('modal.lore-template-desc');
		const pathText = this.selectedTemplateFile ? ` (${this.selectedTemplateFile.path})` : '';
		this.templateSetting.setDesc(`${hint}${pathText}`);

		if (this.selectTemplateBtn) {
			this.selectTemplateBtn.setButtonText(
				this.selectedTemplateFile ? t('modal.lore-template-change') : t('modal.lore-template-select')
			);
		}

		if (this.clearTemplateBtn) {
			if (this.selectedTemplateFile) {
				this.clearTemplateBtn.buttonEl.show();
			} else {
				this.clearTemplateBtn.buttonEl.hide();
			}
		}
	}

	private renderTemplateHistory(): void {
		if (!this.templateHistoryContainerEl) {
			return;
		}

		this.templateHistoryContainerEl.empty();
		this.historyButtons = [];

		const rawHistory = this.plugin.settings?.loreTemplateHistory;
		const history = normalizeLoreTemplateHistory(rawHistory);

		if (history.length === 0) {
			return;
		}

		for (const path of history) {
			const abstractFile = this.app.vault.getAbstractFileByPath(path);
			const isAvailable = abstractFile instanceof TFile;
			const filename = path.split('/').pop() || path;

			const entrySetting = new Setting(this.templateHistoryContainerEl)
				.setName(filename);

			entrySetting.settingEl.addClass('wn-lore-template-history-item');

			if (isAvailable) {
				entrySetting.setDesc(path);
			} else {
				entrySetting.settingEl.addClass('is-unavailable');
				entrySetting.setDesc(`${path} (${t('modal.lore-template-unavailable')})`);
			}

			entrySetting.addButton(btn => {
				btn.setButtonText(t('modal.lore-template-use'))
					.setDisabled(!isAvailable || this.isHistoryActionDisabled())
					.onClick(() => {
						if (abstractFile instanceof TFile) {
							void this.onSelectTemplate(abstractFile);
						}
					});
				this.historyButtons.push({ button: btn, action: 'use', isAvailable });
			});

			entrySetting.addButton(btn => {
				btn.setButtonText(t('modal.lore-template-remove-record'))
					.setDisabled(this.isHistoryActionDisabled())
					.onClick(() => {
						void this.onRemoveHistoryEntry(path);
					});
				this.historyButtons.push({ button: btn, action: 'remove' });
			});
		}
	}

	private async commitHistoryUpdate(
		updateFn: (currentHistory: string[]) => string[]
	): Promise<void> {
		if (this.isModalClosed || this.isUpdatingHistory) {
			return;
		}

		this.isUpdatingHistory = true;
		this.updateAllButtonsState();

		const prevHistory = this.plugin.settings?.loreTemplateHistory ?? [];
		const nextHistory = updateFn(prevHistory);

		this.plugin.settings.loreTemplateHistory = nextHistory;

		if (!this.isModalClosed) {
			this.renderTemplateHistory();
		}

		try {
			await this.plugin.saveSettings();
		} catch (error) {
			Logger.error('[AddLoreModal] 保存设定模板历史记录失败:', error);
			showWarningNotice(t('notice.lore-template-history-save-failed'));

			// Restore previous history on failure only if it is still the exact operation's array reference
			if (this.plugin.settings.loreTemplateHistory === nextHistory) {
				this.plugin.settings.loreTemplateHistory = prevHistory;
				if (!this.isModalClosed) {
					this.renderTemplateHistory();
				}
			}
		} finally {
			this.isUpdatingHistory = false;
			if (!this.isModalClosed) {
				this.updateAllButtonsState();
			}
		}
	}

	private async onRemoveHistoryEntry(path: string): Promise<void> {
		if (this.isHistoryActionDisabled()) {
			return;
		}
		await this.commitHistoryUpdate(h => removeLoreTemplatePath(h, path));
	}

	private async onSelectTemplate(file: TFile): Promise<void> {
		if (this.isModalClosed || this.isSaving || this.isUpdatingHistory) {
			return;
		}

		const currentToken = ++this.templateReadToken;
		this.isReadingTemplate = true;
		this.updateAllButtonsState();

		try {
			const content = await this.app.vault.cachedRead(file);
			if (this.isModalClosed || currentToken !== this.templateReadToken) {
				return;
			}

			// 解析并准备数据，确保解析失败时不覆盖现有已选模板
			const parsed = parseLoreTemplate(content);

			let draftValues: Record<string, string> = {};
			const cachedDraft = this.templateDraftCache.get(file.path);
			if (cachedDraft && cachedDraft.content === content) {
				draftValues = { ...cachedDraft.values };
			} else {
				for (const field of parsed.fields) {
					draftValues[field.id] = field.defaultValue;
				}
			}

			for (const field of parsed.fields) {
				if (draftValues[field.id] === undefined) {
					draftValues[field.id] = field.defaultValue;
				}
			}

			this.templateDraftCache.set(file.path, { content, values: draftValues });
			this.selectedTemplateFile = file;
			this.parsedTemplate = parsed;

			this.updateTemplateSettingUI();
			this.renderTemplateFields();
			this.refreshEvolutionAttrSuggestions();
			this.updateDescriptionPosition();

			// Committed template read succeeded. Reset isReadingTemplate before awaiting history persistence.
			this.isReadingTemplate = false;

			// Integrate history update after successful committed template read
			await this.commitHistoryUpdate(h => rememberLoreTemplatePath(h, file.path));
		} catch {
			if (this.isModalClosed || currentToken !== this.templateReadToken) {
				return;
			}
			showWarningNotice(t('notice.lore-template-read-failed'));
		} finally {
			if (!this.isModalClosed && currentToken === this.templateReadToken) {
				this.isReadingTemplate = false;
				this.updateAllButtonsState();
			}
		}
	}

	private clearTemplate(): void {
		this.templateReadToken++;
		this.isReadingTemplate = false;
		this.selectedTemplateFile = null;
		this.parsedTemplate = null;
		this.refreshEvolutionAttrSuggestions();
		this.updateAllButtonsState();
		this.updateTemplateSettingUI();
		if (this.templateContainerEl) {
			this.templateContainerEl.empty();
		}
		this.updateDescriptionPosition();
	}

	private updateDescriptionPosition(): void {
		const descEl = this.descriptionSetting?.settingEl;
		const templateEl = this.templateSetting?.settingEl;
		const parent = templateEl?.parentElement;
		if (!descEl || !templateEl || !parent) {
			return;
		}
		if (this.selectedTemplateFile) {
			const templateContainer = this.templateContainerEl;
			if (templateContainer && templateContainer.parentElement === parent) {
				parent.insertBefore(descEl, templateContainer.nextSibling);
			}
			return;
		}
		parent.insertBefore(descEl, templateEl);
	}

	private renderTemplateFields(): void {
		if (!this.templateContainerEl || !this.parsedTemplate || !this.selectedTemplateFile) {
			return;
		}

		this.templateContainerEl.empty();
		const cached = this.templateDraftCache.get(this.selectedTemplateFile.path);
		const draftValues = cached ? cached.values : {};
		let lastSectionHeading: string | undefined = undefined;

		for (const field of this.parsedTemplate.fields) {
			if (field.sectionHeading && field.sectionHeading !== lastSectionHeading && field.type !== 'heading_section') {
				lastSectionHeading = field.sectionHeading;
				this.templateContainerEl.createDiv({
					cls: 'wn-lore-template-section-title',
					text: field.sectionHeading,
				});
			}

			const setting = new Setting(this.templateContainerEl)
				.setName(field.label);

			const currentVal = draftValues[field.id] !== undefined ? draftValues[field.id] : field.defaultValue;

			// 所有动态控件均使用多行文本域以支持多行输入
			setting.addTextArea(text => {
				text.inputEl.rows = field.isMultiline ? 3 : 1;
				text.setValue(currentVal).onChange(value => {
					draftValues[field.id] = value;
				});
			});
		}
	}

	private refreshEvolutionAttrSuggestions(): void {
		if (!this.parsedTemplate) {
			this.evolutionAttrSuggestions = [];
		} else {
			this.evolutionAttrSuggestions = Array.from(new Set(
				this.parsedTemplate.fields
					.filter(f => f.type === 'colon_field' && f.label.trim())
					.map(f => f.label.trim())
			));
		}
		this.refreshEvolutionListView?.();
	}

	async onOpen() {
		this.isModalClosed = false;
		const { contentEl } = this;
		SingleSelectDropdown.closeInside(contentEl);
		contentEl.empty();
		contentEl.addClass('wn-add-lore-modal');
		contentEl.addClass('wn-edit-lore-modal');

		new Setting(contentEl).setName(t('modal.add-new-lore')).setHeading();

		// Tab bar: 基础档案 | 关系 | 状态演变（与编辑设定弹窗保持一致）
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
		// 设定名称
		const nameSetting = new Setting(basePanel)
			.setName(t('modal.lore-name'))
			.addText(text => text
				.setValue(this.loreName)
				.onChange(value => {
					this.loreName = value;
				}));
		nameSetting.settingEl.addClass('wn-lore-inline-setting');

		// 获取可用分类列表（包含本地分类与同系列公共分类）
		this.isSingleFileMode = Boolean(this.plugin.settings.addLoreSingleFile);
		this.availableCategories = await this.plugin.characterManager.getAvailableLoreCategories(this.bookPath);
		if (this.isModalClosed) return;
		this.availableFolders = typeof this.plugin.characterManager.getAvailableLoreFolders === 'function'
			? await this.plugin.characterManager.getAvailableLoreFolders(this.bookPath)
			: [];
		if (this.isModalClosed) return;

		const selectDefaultFileCategory = () => {
			if (this.availableCategories.length > 0) {
				const defaultOpt = this.availableCategories.find(c => !c.isBorrowed) || this.availableCategories[0];
				this.loreCategory = defaultOpt.baseName;
				this.selectedTargetFile = defaultOpt.file ?? null;
			} else {
				this.loreCategory = '';
				this.selectedTargetFile = null;
			}
			this.selectedTargetFolderPath = null;
		};

		const selectDefaultFolderCategory = () => {
			if (this.availableFolders.length > 0) {
				const defaultFolder = this.availableFolders.find(f => !f.isBorrowed) || this.availableFolders[0];
				this.loreCategory = defaultFolder.baseName;
				this.selectedTargetFolderPath = defaultFolder.folderPath ?? null;
			} else {
				this.loreCategory = '';
				this.selectedTargetFolderPath = null;
			}
			this.selectedTargetFile = null;
		};

		if (this.isSingleFileMode) {
			selectDefaultFolderCategory();
		} else {
			selectDefaultFileCategory();
		}

		// 顶层模式切换：作为单文件设定（位于设定分类上方，勾选后分类才切换为设定文件夹）
		const singleFileSetting = new Setting(basePanel)
			.setName(t('modal.lore-single-file'))
			.setDesc(t('modal.lore-single-file-desc'))
			.addToggle(toggle => toggle
				.setValue(this.isSingleFileMode)
				.onChange(value => {
					const previousFile = this.selectedTargetFile;
					const previousFolderPath = this.selectedTargetFolderPath;
					this.isSingleFileMode = value;
					this.plugin.settings.addLoreSingleFile = value;
					void this.plugin.saveSettings();

					if (value) {
						const parentPath = previousFile?.parent?.path;
						const matchedFolder = parentPath
							? this.availableFolders.find(f => f.folderPath === parentPath)
							: undefined;
						if (matchedFolder) {
							this.loreCategory = matchedFolder.baseName;
							this.selectedTargetFolderPath = matchedFolder.folderPath ?? null;
							this.selectedTargetFile = null;
						} else {
							selectDefaultFolderCategory();
						}
					} else {
						const matchedFile = previousFolderPath
							? this.availableCategories.find(c => c.file?.parent?.path === previousFolderPath)
							: undefined;
						if (matchedFile) {
							this.loreCategory = matchedFile.baseName;
							this.selectedTargetFile = matchedFile.file ?? null;
							this.selectedTargetFolderPath = null;
						} else {
							selectDefaultFileCategory();
						}
					}

					renderCategoryControl();
				}));
		singleFileSetting.settingEl.addClass('wn-lore-inline-setting');

		const categorySetting = new Setting(basePanel)
			.setName(t('modal.lore-category'));
		categorySetting.settingEl.addClass('wn-lore-inline-setting');
		this.categorySetting = categorySetting;

		const renderCategoryControl = () => {
			if (!this.categorySetting) return;
			SingleSelectDropdown.closeInside(this.categorySetting.controlEl);
			this.categorySetting.controlEl.empty();

			if (this.isSingleFileMode) {
				this.categorySetting.setDesc(t('modal.lore-category-folder-desc'));
				new SearchableSelect({
					container: this.categorySetting.controlEl,
					cls: 'wn-lore-category-select',
					ariaLabel: t('modal.lore-category'),
					placeholder: t('modal.new-folder-category-placeholder'),
					allowCustomValue: true,
					options: this.availableFolders.map(opt => ({
						value: opt.id,
						label: opt.displayName,
						displayText: opt.displayName
					})),
					value: this.selectedTargetFolderPath ?? '',
					onChange: (val, opt) => {
						const trimmed = val.trim();
						const chosen = opt
							? this.availableFolders.find(c => c.id === opt.value)
							: this.availableFolders.find(c => c.displayName === trimmed || (trimmed !== '' && c.baseName === trimmed));
						if (chosen) {
							this.selectedTargetFolderPath = chosen.folderPath ?? null;
							this.loreCategory = chosen.baseName;
						} else {
							this.selectedTargetFolderPath = null;
							this.loreCategory = trimmed;
						}
					}
				});
			} else {
				this.categorySetting.setDesc(t('modal.lore-category-desc'));
				new SearchableSelect({
					container: this.categorySetting.controlEl,
					cls: 'wn-lore-category-select',
					ariaLabel: t('modal.lore-category'),
					placeholder: t('modal.new-category-placeholder'),
					allowCustomValue: true,
					options: this.availableCategories.map(opt => ({
						value: opt.id,
						label: opt.displayName,
						displayText: opt.displayName
					})),
					value: this.selectedTargetFile ? this.selectedTargetFile.path : '',
					onChange: (val, opt) => {
						const trimmed = val.trim();
						const chosen = opt
							? this.availableCategories.find(c => c.id === opt.value)
							: this.availableCategories.find(c => c.displayName === trimmed || c.baseName === trimmed);
						if (chosen) {
							this.selectedTargetFile = chosen.file ?? null;
							this.loreCategory = chosen.baseName;
						} else {
							this.selectedTargetFile = null;
							this.loreCategory = trimmed;
						}
					}
				});
			}
		};

		renderCategoryControl();

		// 类型（支持从已有类型中选择或直接输入新建）
		const existingFiles = this.availableCategories
			.map(c => c.file)
			.filter((f): f is TFile => f instanceof TFile);
		const existingTypes = await collectExistingLoreTypes(this.app.vault, existingFiles);
		if (this.isModalClosed) return;

		this.loreType = '';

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
			options: existingTypes.map(typeStr => ({ value: typeStr, label: typeStr })),
			value: this.loreType,
			onChange: (val) => {
				this.loreType = val.trim();
			}
		});

		// 别名
		const aliasSetting = new Setting(basePanel)
			.setName(t('modal.lore-aliases'))
			.setDesc(t('modal.lore-aliases-desc'))
			.addText(text => text
				.setValue(this.loreAliases)
				.onChange(value => {
					this.loreAliases = value;
				}));
		aliasSetting.settingEl.addClass('wn-lore-inline-setting');

		// 设定描述
		this.descriptionSetting = new Setting(basePanel)
			.setName(t('modal.lore-description'))
			.addTextArea(text => {
				text.inputEl.rows = 3;
				text.setValue(this.loreDescription)
					.onChange(value => {
						this.loreDescription = value;
					});
			});

		// 设定模板选择与动态表单
		this.templateSetting = new Setting(basePanel)
			.setName(t('modal.lore-template'));

		this.templateSetting.addButton(btn => {
			this.selectTemplateBtn = btn;
			btn.setButtonText(this.selectedTemplateFile ? t('modal.lore-template-change') : t('modal.lore-template-select'))
				.onClick(() => {
					new FileSuggestModal(this.app, (file: TFile) => {
						void this.onSelectTemplate(file);
					}).open();
				});
		});

		this.templateSetting.addButton(btn => {
			this.clearTemplateBtn = btn;
			btn.setButtonText(t('modal.lore-template-clear'))
				.onClick(() => {
					this.clearTemplate();
				});
			if (!this.selectedTemplateFile) {
				btn.buttonEl.hide();
			}
		});

		this.updateTemplateSettingUI();

		this.templateHistoryContainerEl = basePanel.createDiv({ cls: 'wn-lore-template-history-container' });
		this.renderTemplateHistory();

		this.templateContainerEl = basePanel.createDiv({ cls: 'wn-lore-template-container' });

		// 收集当前书籍所有的设定名称，用于目标设定的下拉自动补全
		const existingLoreEntries = this.plugin.characterManager.getLoreEntriesInFileOrder(this.bookPath);
		const existingLoreNames = Array.from(new Set(existingLoreEntries.map(e => e.heading).filter(Boolean)));

		const scopePickerData = await loadLoreScopePickerData(this.app, this.plugin, this.bookPath);
		if (this.isModalClosed) return;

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
		this.refreshEvolutionAttrSuggestions();
		const { refreshEvolutionList, applyRecentEditOrder } = renderLoreModalRelationsAndEvolutionTabs({
			relationsPanel,
			evolutionPanel,
			panelsWrap,
			relations: this.loreRelations,
			evolutions: this.loreEvolutions,
			existingLoreNames,
			scopePickerData,
			getAttributeSuggestions: () => this.evolutionAttrSuggestions,
			onChanged: refreshTabLabels
		});
		this.refreshEvolutionListView = refreshEvolutionList;
		this.applyRecentEditOrder = applyRecentEditOrder;

		setActiveTab(this.activeTab);

		// 保存按钮
		this.saveSetting = new Setting(contentEl);
		this.saveSetting.settingEl?.addClass?.('wn-lore-edit-footer');
		this.saveSetting
			.addButton(btn => {
				this.saveButton = btn;
				btn.setButtonText(t('common.save'))
					.setCta()
					.onClick(async () => {
						if (this.isSaving || this.isReadingTemplate) {
							return;
						}
						if (!this.loreName.trim()) {
							showWarningNotice(t('notice.lore-name-invalid'));
							return;
						}
						if (!this.isSingleFileMode && !this.loreCategory.trim()) {
							return;
						}
						this.isSaving = true;
						this.updateSaveButtonState();
						this.updateTemplateActionButtonsState();
						try {
							const success = await this.saveLore();
							if (success && !this.isModalClosed) {
								this.close();
							} else if (!success && !this.isModalClosed) {
								showWarningNotice(t('notice.lore-save-failed'));
							}
						} catch {
							if (!this.isModalClosed) {
								showWarningNotice(t('notice.lore-save-failed'));
							}
						} finally {
							this.isSaving = false;
							if (!this.isModalClosed) {
								this.updateSaveButtonState();
								this.updateTemplateActionButtonsState();
							}
						}
					});
				this.updateSaveButtonState();
			});
	}

	onClose() {
		this.isModalClosed = true;
		this.templateReadToken++;
		this.isReadingTemplate = false;
		this.isSaving = false;

		this.templateSetting = null;
		this.selectTemplateBtn = null;
		this.clearTemplateBtn = null;
		this.templateHistoryContainerEl = null;
		this.historyButtons = [];
		this.templateContainerEl = null;
		this.descriptionSetting = null;
		this.categorySetting = null;
		this.refreshEvolutionListView = null;
		this.applyRecentEditOrder = null;
		this.evolutionAttrSuggestions = [];
		this.saveSetting = null;
		this.saveButton = null;

		const { contentEl } = this;
		SingleSelectDropdown.closeInside(contentEl);
		contentEl.empty();
	}

	async saveLore(): Promise<boolean> {
		this.applyRecentEditOrder?.();
		let templateBody: string | undefined = undefined;
		if (this.parsedTemplate && this.selectedTemplateFile) {
			const cached = this.templateDraftCache.get(this.selectedTemplateFile.path);
			const draftValues = cached ? cached.values : {};
			templateBody = this.parsedTemplate.render(draftValues);
		}

		const validEvolutions = this.loreEvolutions.filter(
			s => s.title.trim() || s.attributes.some(a => a.key.trim()) || s.note?.trim()
		);
		if (this.isSingleFileMode) {
			return this.plugin.characterManager.createLoreEntry(
				this.bookPath,
				this.loreCategory,
				this.loreName,
				this.loreAliases,
				this.loreType,
				this.loreDescription,
				this.loreRelations,
				undefined,
				templateBody,
				validEvolutions.length > 0 ? validEvolutions : undefined,
				this.loreExit?.exited ? this.loreExit : undefined,
				{
					singleFile: true,
					targetFolderPath: this.selectedTargetFolderPath ?? undefined
				}
			);
		}
		if (this.loreExit?.exited) {
			return this.plugin.characterManager.createLoreEntry(
				this.bookPath,
				this.loreCategory,
				this.loreName,
				this.loreAliases,
				this.loreType,
				this.loreDescription,
				this.loreRelations,
				this.selectedTargetFile?.path,
				templateBody,
				validEvolutions.length > 0 ? validEvolutions : undefined,
				this.loreExit
			);
		}
		if (validEvolutions.length > 0) {
			return this.plugin.characterManager.createLoreEntry(
				this.bookPath,
				this.loreCategory,
				this.loreName,
				this.loreAliases,
				this.loreType,
				this.loreDescription,
				this.loreRelations,
				this.selectedTargetFile?.path,
				templateBody,
				validEvolutions
			);
		}

		return this.plugin.characterManager.createLoreEntry(
			this.bookPath,
			this.loreCategory,
			this.loreName,
			this.loreAliases,
			this.loreType,
			this.loreDescription,
			this.loreRelations,
			this.selectedTargetFile?.path,
			templateBody
		);
	}
}
