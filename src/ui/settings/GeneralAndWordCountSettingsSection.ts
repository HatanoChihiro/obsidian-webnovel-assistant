import { Setting, TFile, type TextAreaComponent } from 'obsidian';
import type { SettingsTabContext } from './types';
import { renderSortingRules } from './CreativeSettingsSection';
import { renderMobileFloatingStatsSettings } from './DataSettingsSection';
import { showPluginNotice } from '../../services/PluginNoticeService';
import { t, setLocale, detectLocale, type Locale } from '../../i18n';
import { getDefaultFileName } from '../../i18n/data-keys';
import { Logger } from '../../utils/Logger';
import { isDesktop, getPlatformTier } from '../../utils/platform';
import { WORKBENCH_BOARD_IDS, getWorkbenchBoardLabel } from '../workbenchBoards';
import { FolderSuggestModal } from '../FolderSuggestModal';
import { FileSuggestModal } from '../FileSuggestModal';
import { attachLegacySliderValue } from '../../utils/ui';
import { parseDirectorySettingLines, formatDirectorySettingLines } from '../../utils/settingHelpers';

export function renderGeneralSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		// 语言切换
		new Setting(containerEl).setName(t('setting.language'))
			.addDropdown(dropdown => {
				dropdown.addOption('zh-CN', '中文 (Chinese)');
				dropdown.addOption('zh-TW', '繁體中文 (Traditional Chinese)');
				dropdown.addOption('ja', '日本語 (Japanese)');
				dropdown.addOption('en', 'English');
				dropdown.addOption('auto', t('setting.language-auto'));
				dropdown.setValue(ctx.plugin.settings.language || 'auto');
				dropdown.onChange(async (value: string) => {
					const locale = value === 'auto' ? detectLocale() : value as Locale;
					ctx.plugin.settings.language = value as Locale | 'auto';
					await setLocale(locale);
					void ctx.plugin.saveSettings();
					// 语言切换后刷新设置面板
					ctx.renderSettings();
				});
			});

		new Setting(containerEl)
			.setName(t('setting.show-notices'))
			.setDesc(t('setting.show-notices-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.showNotices)
				.onChange(async value => {
					ctx.plugin.settings.showNotices = value;
					await ctx.plugin.saveSettings();
				}));

		// 调试模式（全平台可见）
		new Setting(containerEl)
			.setName(t('setting.debug-mode'))
			.setDesc(t('setting.debug-mode-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.debugMode ?? false)
				.onChange(async (value) => {
					if (!value) {
						Logger.info('[WebNovel Assistant] Debug mode disabled');
					}
					ctx.plugin.settings.debugMode = value;
					if (value) {
						Logger.info('[WebNovel Assistant] Debug mode enabled');
					}
					await ctx.plugin.saveSettings();
				}));

		new Setting(containerEl).setName(t('setting.workspace-and-chapters')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.novel-info-filename'))
			.setDesc(t('setting.novel-info-filename-desc'))
			.addText(text => {
				const oldName = ctx.plugin.settings.novelInfo?.fileName || getDefaultFileName('novelInfoFileName');
				text.setPlaceholder(getDefaultFileName('novelInfoFileName'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value) => { tempValue = value.trim().replace(/.md$/i, ''); });

				const saveAction = async () => {
					const newName = tempValue || getDefaultFileName('novelInfoFileName');
					if (newName === oldName) return;
					if (!ctx.plugin.settings.novelInfo) { ctx.plugin.settings.novelInfo = { fileName: newName }; }
					else { ctx.plugin.settings.novelInfo.fileName = newName; }
					await ctx.plugin.saveSettings();
					const count = await ctx.plugin.renameAllFunctionalFiles(oldName, newName, 'file', 'novelInfoFileName');
					if (count > 0) showPluginNotice(t('notice.files-renamed', { count: String(count) }));
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			});
		new Setting(containerEl)
			.setName(t('setting.enable-homepage'))
			.setDesc(t('setting.enable-homepage-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.enableHomepage)
				.onChange(async (value) => {
					ctx.plugin.settings.enableHomepage = value;
					await ctx.plugin.saveSettings();
					if (value) {
						ctx.plugin.homepageManager?.ensureHomepageExists().catch(err => console.error('主页创建失败:', err));
						ctx.plugin.homepageManager?.ensureNovelInfoFiles().catch(err => console.error('作品信息创建失败:', err));
					} else {
						ctx.plugin.homepageManager?.deleteHomepage().catch(err => console.error('主页删除失败:', err));
					}
					ctx.renderActiveTabContent();
				}));

		if (ctx.plugin.settings.enableHomepage) {
			new Setting(containerEl)
				.setName(t('setting.open-homepage-on-startup'))
				.addToggle(toggle => toggle
					.setValue(ctx.plugin.settings.openHomepageOnStartup)
					.onChange(async (value) => {
						ctx.plugin.settings.openHomepageOnStartup = value;
						await ctx.plugin.saveSettings();
					}));

			new Setting(containerEl)
				.setName(t('setting.custom-homepage-filename'))
				.setDesc(t('setting.custom-homepage-filename-desc'))
				.addText(text => {
					const currentPath = ctx.plugin.homepageManager?.getHomepageFilePath() || `${t('common.default-homepage-name')}.md`;
					const currentName = currentPath.split('/').pop()?.replace(/\.md$/, '') || t('common.default-homepage-name');

					text.setPlaceholder(t('setting.homepage-filename-placeholder'))
						.setValue(currentName);

					let tempValue = text.getValue();
					text.onChange((value) => { tempValue = value; });

					const saveAction = async () => {
						const basename = tempValue.trim() || t('common.default-homepage-name');
						const oldPath = ctx.plugin.homepageManager?.getHomepageFilePath() || `${t('common.default-homepage-name')}.md`;

						const lastSlash = oldPath.lastIndexOf('/');
						const oldDir = lastSlash >= 0 ? oldPath.substring(0, lastSlash + 1) : '';
						const newPath = oldDir + basename + '.md';

						if (newPath !== oldPath) {
							ctx.plugin.settings.homepagePath = newPath;
							await ctx.plugin.saveSettings();
							ctx.plugin.homepageManager?.renameHomepageFile(oldPath, newPath).catch(console.error);
							showPluginNotice(t('notice.homepage-renamed', { name: basename }));
						}
					};

					text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
					// 按回车也可以保存
					text.inputEl.addEventListener('keydown', (e) => {
						if (e.key === 'Enter') {
							e.preventDefault();
							text.inputEl.blur();
						}
					});
				});

			new Setting(containerEl)
				.setName(t('setting.custom-welcome'))
				.setDesc(t('setting.custom-welcome-desc'))
				.addText(text => text
					.setPlaceholder(t('common.default-welcome'))
					.setValue(ctx.plugin.settings.homepageWelcome || '')
					.onChange(async (value) => {
						ctx.plugin.settings.homepageWelcome = value.trim();
						await ctx.plugin.saveSettings();
						void ctx.plugin.homepageManager?.refreshHomepageViews();
					}));

			new Setting(containerEl)
				.setName(t('setting.homepage-pin-position'))
				.addDropdown(dropdown => dropdown
					.addOptions({
						'none': t('setting.pin-none'),
						'top': t('setting.pin-top'),
						'bottom': t('setting.pin-bottom')
					})
					.setValue(ctx.plugin.settings.homepagePinPosition || 'top')
					.onChange(async (value: string) => {
						ctx.plugin.settings.homepagePinPosition = value as 'none' | 'top' | 'bottom';
						await ctx.plugin.saveSettings();
						if (value !== 'none' || ctx.plugin.settings.enableSmartChapterSort) {
							ctx.plugin.fileExplorerPatcher.enable();
						} else {
							ctx.plugin.fileExplorerPatcher.disable();
						}
						// 触发文件树刷新
						ctx.app.workspace.getLeavesOfType('file-explorer').forEach(leaf => {
							const view = leaf.view as unknown as Record<string, unknown>;
							if (view && typeof view.sort === 'function') {
								try { (view.sort as () => void)(); } catch { /* 内部 API，容错处理 */ }
							}
						});
					}));
		}

		let workspaceTextComponent: TextAreaComponent | null = null;
		let workspaceTempValue = formatDirectorySettingLines(ctx.plugin.settings.workspaceFolders || []);

		const saveWorkspaceAction = (): Promise<void> => {
			return ctx.enqueueWorkspaceSave(async () => {
					const oldFolders = ctx.plugin.settings.workspaceFolders || [];
					const oldFirst = oldFolders.length > 0 ? oldFolders[0].replace(/^\/+|\/+$/g, '') : '';

					// 记录在改变 workspaceFolders 之前的旧主页路径
					const currentPath = ctx.plugin.homepageManager?.getHomepageFilePath();

					const parsedFolders = parseDirectorySettingLines(workspaceTempValue);

					if (JSON.stringify(oldFolders) === JSON.stringify(parsedFolders)) {
						return;
					}

					ctx.plugin.settings.workspaceFolders = parsedFolders;
					const newFolders = ctx.plugin.settings.workspaceFolders;
					const newFirst = newFolders.length > 0 ? newFolders[0].replace(/^\/+|\/+$/g, '') : '';
					let dictionaryRelocated = false;

					if (oldFirst !== newFirst) {
						if (currentPath) {
							const basename = currentPath.split('/').pop() || `${t('common.default-homepage-name')}.md`;
							const expectedOldPath = oldFirst ? `${oldFirst}/${basename}` : basename;

							// 如果当前主页在原工作区根目录下，自动跟随移动到新工作区
							if (currentPath === expectedOldPath) {
								const newPath = newFirst ? `${newFirst}/${basename}` : basename;
								ctx.plugin.settings.homepagePath = newPath;
								ctx.plugin.homepageManager?.renameHomepageFile(currentPath, newPath).catch(console.error);
							}
						}

						if (ctx.plugin.proofreadingManager) {
							dictionaryRelocated = await ctx.plugin.proofreadingManager.relocateDefaultDictionary(oldFirst, newFirst);
						}
					}

					await ctx.plugin.saveSettings();
					ctx.plugin.cacheManager?.resetLoreCache();
					ctx.plugin.cacheManager?.clearCache();
					ctx.plugin.workerManager.reevaluateScope();
					ctx.plugin.updateWordCount();
					if (ctx.plugin.settings.showExplorerCounts) {
						void ctx.plugin.buildFolderCache();
					}
					void ctx.plugin.homepageManager?.refreshHomepageViews();
					if (dictionaryRelocated && ctx.getActiveTab() === 'proofreading') {
						ctx.renderActiveTabContent();
					}
				});
		};

		new Setting(containerEl)
			.setName(t('setting.workspace-folders'))
			.setDesc(t('setting.workspace-folders-desc'))
			.addExtraButton(btn => btn
				.setIcon('folder')
				.setTooltip(t('setting.select-folder-tooltip'))
				.onClick(() => {
					new FolderSuggestModal(ctx.app, (folder) => {
						const currentArr = parseDirectorySettingLines(workspaceTempValue);
						if (!currentArr.includes(folder.path)) {
							currentArr.push(folder.path);
							workspaceTempValue = formatDirectorySettingLines(currentArr);
							workspaceTextComponent?.setValue(workspaceTempValue);
							saveWorkspaceAction().catch(console.error);
						}
					}).open();
				}))
			.addTextArea(text => {
				workspaceTextComponent = text;
				text.setPlaceholder(t('setting.workspace-folders-placeholder'))
					.setValue(workspaceTempValue);

				text.onChange((value) => {
					workspaceTempValue = value;
				});

				text.inputEl.addEventListener('change', () => { saveWorkspaceAction().catch(console.error); });
				text.inputEl.addClass('webnovel-settings-input-full');
			});

		new Setting(containerEl)
			.setName(t('setting.strict-chapter-mode'))
			.setDesc(t('setting.strict-chapter-mode-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.enableStrictChapterMode)
				.onChange(async (value) => {
					ctx.plugin.settings.enableStrictChapterMode = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.cacheManager?.resetLoreCache();
					ctx.plugin.cacheManager?.clearCache();
					ctx.plugin.updateWordCount();
					if (ctx.plugin.settings.showExplorerCounts) {
						void ctx.plugin.buildFolderCache();
					}
					void ctx.plugin.homepageManager?.refreshHomepageViews();
					ctx.renderActiveTabContent();
				}));
		if (ctx.plugin.settings.enableStrictChapterMode) {
			let exceptionTextComponent: TextAreaComponent | null = null;
			let exceptionTempValue = formatDirectorySettingLines(ctx.plugin.settings.strictChapterExceptions || []);

			const saveExceptionAction = async () => {
				const oldExceptions = ctx.plugin.settings.strictChapterExceptions || [];
				const parsedExceptions = parseDirectorySettingLines(exceptionTempValue);

				if (JSON.stringify(oldExceptions) === JSON.stringify(parsedExceptions)) {
					return;
				}

				ctx.plugin.settings.strictChapterExceptions = parsedExceptions;
				await ctx.plugin.saveSettings();
				ctx.plugin.cacheManager?.resetLoreCache();
				ctx.plugin.cacheManager?.clearCache();
				ctx.plugin.updateWordCount();
				if (ctx.plugin.settings.showExplorerCounts) {
					void ctx.plugin.buildFolderCache();
				}
				void ctx.plugin.homepageManager?.refreshHomepageViews();
			};

			new Setting(containerEl)
				.setName(t('setting.exception-directories'))
				.setDesc(t('setting.exception-directories-desc'))
				.addExtraButton(btn => btn
					.setIcon('folder')
					.setTooltip(t('setting.select-folder-tooltip'))
					.onClick(() => {
						new FolderSuggestModal(ctx.app, (folder) => {
							const currentArr = parseDirectorySettingLines(exceptionTempValue);
							if (!currentArr.includes(folder.path)) {
								currentArr.push(folder.path);
								exceptionTempValue = formatDirectorySettingLines(currentArr);
								exceptionTextComponent?.setValue(exceptionTempValue);
								saveExceptionAction().catch(console.error);
							}
						}).open();
					}))
				.addTextArea(text => {
					exceptionTextComponent = text;
					text
						.setPlaceholder(t('setting.exception-directories-placeholder'))
						.setValue(exceptionTempValue);

					text.onChange((value) => {
						exceptionTempValue = value;
					});

					text.inputEl.addEventListener('change', () => { saveExceptionAction().catch(console.error); });
					text.inputEl.addClass('webnovel-settings-input-full');
				});
		}

		new Setting(containerEl)
			.setName(t('setting.chapter-template'))
			.setDesc(t('setting.chapter-template-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.enableChapterTemplate)
				.onChange(async (value) => {
					ctx.plugin.settings.enableChapterTemplate = value;
					await ctx.plugin.saveSettings();
					ctx.renderActiveTabContent();
				}));

		if (ctx.plugin.settings.enableChapterTemplate) {
			if (!Array.isArray(ctx.plugin.settings.chapterTemplatePaths)) {
				ctx.plugin.settings.chapterTemplatePaths = [];
			}
			if (ctx.plugin.settings.chapterTemplatePath && !ctx.plugin.settings.chapterTemplatePaths.includes(ctx.plugin.settings.chapterTemplatePath)) {
				ctx.plugin.settings.chapterTemplatePaths.push(ctx.plugin.settings.chapterTemplatePath);
			}

			const templatePaths = ctx.plugin.settings.chapterTemplatePaths;

			new Setting(containerEl)
				.setName(t('setting.chapter-template-list'))
				.addButton(btn => btn
					.setButtonText(t('setting.btn-add-template-file'))
					.setCta()
					.onClick(() => {
						new FileSuggestModal(ctx.app, (file) => {
							if (!ctx.plugin.settings.chapterTemplatePaths.includes(file.path)) {
								ctx.plugin.settings.chapterTemplatePaths.push(file.path);
								ctx.plugin.settings.chapterTemplatePath = ctx.plugin.settings.chapterTemplatePaths[0] || '';
								void ctx.plugin.saveSettings();
								ctx.renderActiveTabContent();
							}
						}).open();
					}));

			if (templatePaths.length === 0) {
				new Setting(containerEl)
					.setDesc(t('setting.chapter-template-list-empty'));
			} else {
				templatePaths.forEach((path, index) => {
					const file = ctx.app.vault.getAbstractFileByPath(path);
					const displayName: string = (file instanceof TFile) ? file.basename : path;
					new Setting(containerEl)
						.setName(`${index + 1}. ${displayName}`)
						.setDesc(path)
						.addExtraButton(btn => btn
							.setIcon('trash')
							.setTooltip(t('setting.remove-template-file-tooltip'))
							.onClick(async () => {
								ctx.plugin.settings.chapterTemplatePaths.splice(index, 1);
								ctx.plugin.settings.chapterTemplatePath = ctx.plugin.settings.chapterTemplatePaths[0] || '';
								await ctx.plugin.saveSettings();
								ctx.renderActiveTabContent();
							}));
				});
			}
		}

		new Setting(containerEl)
			.setName(t('setting.smart-chapter-sort'))
			.setDesc(t('setting.smart-chapter-sort-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.enableSmartChapterSort)
				.onChange(async (value) => {
					ctx.plugin.settings.enableSmartChapterSort = value;
					await ctx.plugin.saveSettings();
					if (value || ctx.plugin.settings.homepagePinPosition !== 'none') ctx.plugin.fileExplorerPatcher.enable();
					else ctx.plugin.fileExplorerPatcher.disable();
					ctx.renderActiveTabContent();
				}));

		if (ctx.plugin.settings.enableSmartChapterSort) {
			renderSortingRules(ctx, containerEl);
		}

		new Setting(containerEl)
			.setName(t('setting.workbench-boards-visibility'))
			.setHeading();

		const currentVisibility = ctx.plugin.settings.workbenchBoardVisibility || {
			default: true,
			timeline: true,
			lore: true,
			foreshadowing: true,
			task: true,
			journey: true
		};

		WORKBENCH_BOARD_IDS.forEach(boardId => {
			new Setting(containerEl)
				.setName(getWorkbenchBoardLabel(boardId))
				.addToggle(toggle => toggle
					.setValue(currentVisibility[boardId] ?? true)
					.onChange(async (value) => {
						if (!ctx.plugin.settings.workbenchBoardVisibility) {
							ctx.plugin.settings.workbenchBoardVisibility = {
								default: true,
								timeline: true,
								lore: true,
								foreshadowing: true,
								task: true,
								journey: true
							};
						}
						ctx.plugin.settings.workbenchBoardVisibility[boardId] = value;
						await ctx.plugin.saveSettings();
						ctx.app.workspace.trigger('webnovel-workbench-boards-changed');
					}));
		});
	}

	// ── 字数统计设置 ──
async function refreshWordCountConfiguration(ctx: SettingsTabContext): Promise<void> {
		showPluginNotice(t('notice.word-count-recalculating'));
		ctx.plugin.cacheManager.clearCache();
		if (ctx.plugin.settings.showExplorerCounts) {
			await ctx.plugin.cacheManager.buildInitialCache(
				ctx.plugin.app.vault,
				ctx.plugin.calculateAccurateWords.bind(ctx.plugin),
				ctx.plugin.cacheManager.isEligibleForTotalWordCount.bind(ctx.plugin.cacheManager)
			);
			ctx.plugin.refreshFolderCounts();
		} else {
			await ctx.plugin.cacheManager.saveCache();
		}

		if (ctx.plugin.editorTracker) {
			await ctx.plugin.editorTracker.handleFileChange();
		} else {
			ctx.plugin.updateWordCount();
		}

		ctx.app.workspace.trigger('webnovel:word-count-gutter-settings-changed');
		ctx.plugin.refreshStatusViews(true, true);
		ctx.plugin.mobileFloatingStats?.update();
		if (ctx.plugin.settings.enableHomepage) {
			void ctx.plugin.homepageManager?.refreshHomepageViews();
		}
	}

export function renderWordCountSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName(t('setting.word-count-mode'))
			.setDesc(t('setting.word-count-mode-desc'))
			.addDropdown(drop => drop
				.addOption('webnovel', t('setting.mode-webnovel'))
				.addOption('standard', t('setting.mode-standard'))
				.addOption('obsidian', t('setting.mode-obsidian'))
				.setValue(ctx.plugin.settings.wordCountMethod)
				.onChange(async (value: string) => {
					ctx.plugin.settings.wordCountMethod = value as 'webnovel' | 'standard' | 'obsidian';
					await ctx.plugin.saveSettings();
					await refreshWordCountConfiguration(ctx);
				}));

		new Setting(containerEl)
			.setName(t('setting.include-footnotes'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.includeFootnotes ?? false)
				.onChange(async (value: boolean) => {
					ctx.plugin.settings.includeFootnotes = value;
					await ctx.plugin.saveSettings();
					await refreshWordCountConfiguration(ctx);
				}));

		new Setting(containerEl)
			.setName(t('setting.idle-threshold'))
			.setDesc(t('setting.idle-threshold-desc'))
			.addSlider(slider => slider
				.setLimits(30, 600, 30)
				.setValue(ctx.plugin.settings.idleTimeoutThreshold / 1000)
				.then(s => attachLegacySliderValue(s, t('setting.unit-seconds')))
				.onChange(async (value) => {
					ctx.plugin.settings.idleTimeoutThreshold = value * 1000;
					await ctx.plugin.saveSettings();
				}));

		new Setting(containerEl).setName(t('setting.word-count-display')).setHeading();

		if (getPlatformTier() !== 'mobile') {
			new Setting(containerEl)
				.setName(t('setting.show-status-bar-progress'))
				.addToggle(toggle => toggle
					.setValue(ctx.plugin.settings.showGoal)
					.onChange(async (value) => {
						ctx.plugin.settings.showGoal = value;
						await ctx.plugin.saveSettings();
						ctx.plugin.updateWordCount();
					}));
		}

		new Setting(containerEl)
			.setName(t('setting.show-explorer-counts'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.showExplorerCounts)
				.onChange(async (value) => {
					ctx.plugin.settings.showExplorerCounts = value;
					await ctx.plugin.saveSettings();
					if (value) await ctx.plugin.buildFolderCache();
					else ctx.plugin.refreshFolderCounts();
				}));

		new Setting(containerEl)
			.setName(t('setting.enable-selection-count'))
			.setDesc(t('setting.enable-selection-count-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.enableSelectionWordCount)
				.onChange(async (value) => {
					ctx.plugin.settings.enableSelectionWordCount = value;
					await ctx.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName(t('setting.word-count-gutter'))
			.setDesc(t('setting.word-count-gutter-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.enableWordCountGutter)
				.onChange(async (value) => {
					ctx.plugin.settings.enableWordCountGutter = value;
					await ctx.plugin.saveSettings();
					ctx.app.workspace.trigger('webnovel:word-count-gutter-settings-changed');
					ctx.renderActiveTabContent(); // 刷新界面以显示/隐藏间隔输入框
				}));

		if (ctx.plugin.settings.enableWordCountGutter) {
			new Setting(containerEl)
				.setName(t('setting.word-count-interval'))
				.addText(text => text
					.setValue((ctx.plugin.settings.wordCountInterval || 2000).toString())
					.onChange(async (v) => {
						const p = parseInt(v, 10);
						if (!isNaN(p) && p > 0) {
							ctx.plugin.settings.wordCountInterval = p;
							await ctx.plugin.saveSettings();
							ctx.app.workspace.trigger('webnovel:word-count-gutter-settings-changed');
						}
					}));
		}

		new Setting(containerEl).setName(t('setting.writing-goals')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.default-chapter-goal'))
			.addText(text => text.setValue(ctx.plugin.settings.defaultGoal.toString()).onChange(async (v) => {
				const p = parseInt(v, 10); if (!isNaN(p)) { ctx.plugin.settings.defaultGoal = p; await ctx.plugin.saveSettings(); }
			}));

		new Setting(containerEl)
			.setName(t('setting.daily-goal'))
			.addText(text => text.setValue((ctx.plugin.settings.dailyGoal || 5000).toString()).onChange(async (v) => {
				const p = parseInt(v, 10); if (!isNaN(p)) { ctx.plugin.settings.dailyGoal = p; await ctx.plugin.saveSettings(); }
			}));

		if (!isDesktop()) {
			renderMobileFloatingStatsSettings(ctx, containerEl);
		}
	}

	// ── 创作辅助设置 ──
