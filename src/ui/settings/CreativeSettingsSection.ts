import { Setting, setTooltip } from 'obsidian';
import type { SettingsTabContext } from './types';
import { renderEditorTypewriterSettings, renderStickyNoteSettings } from './ImmersiveSettingsSection';
import { showPluginNotice, showWarningNotice } from '../../services/PluginNoticeService';
import { t } from '../../i18n';
import { getDefaultFileName } from '../../i18n/data-keys';
import { isDesktop, getPlatformTier, isLorePopoverEnabled, resolveHoverCardDelay } from '../../utils/platform';
import { ChapterSorter } from '../../services/ChapterSorter';
import type { HoverCardDelayKey } from '../../types/settings';
import {
	DEFAULT_HOVER_CARD_DELAYS,
	HOVER_CARD_DELAY_MIN_MS,
	HOVER_CARD_DELAY_MAX_MS,
	HOVER_CARD_DELAY_STEP_MS,
	VIEW_TYPES
} from '../../constants';
import { LoreCardPreview } from '../components/LoreCardPreview';
import { LoreHoverPopover } from '../LoreHoverPopover';
import { Logger } from '../../utils/Logger';
import { applyDestructiveButtonStyle, attachLegacySliderValue } from '../../utils/ui';

export function renderCreativeSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		renderEditorTypewriterSettings(ctx, containerEl);
		renderStickyNoteSettings(ctx, containerEl);
		renderForeshadowingSettings(ctx, containerEl);
		renderTimelineSettings(ctx, containerEl);
		renderTaskSettings(ctx, containerEl);
		renderLoreSettings(ctx, containerEl);
		if (isDesktop()) {
			renderHoverCardDelaySettings(ctx, containerEl);
		}
	}

	// ── 悬停卡片显示延迟设置 ──
function renderHoverCardDelaySettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName(t('setting.hover-card-delays'))
			.setDesc(t('setting.hover-card-delays-desc'))
			.setHeading();

		const items: Array<{ key: HoverCardDelayKey; nameKey: string; descKey?: string }> = [
			{
				key: 'editorLoreAndRef',
				nameKey: 'setting.hover-delay-editor-lore-ref',
				descKey: 'setting.hover-delay-editor-lore-ref-desc'
			},
			{
				key: 'boardLore',
				nameKey: 'setting.hover-delay-board-lore',
				descKey: 'setting.hover-delay-board-lore-desc'
			},
			{
				key: 'loreCardPreview',
				nameKey: 'setting.hover-delay-lore-card-preview'
			},
			{
				key: 'proofreading',
				nameKey: 'setting.hover-delay-proofreading',
				descKey: 'setting.hover-delay-proofreading-desc'
			}
		];

		for (const item of items) {
			const delaySetting = new Setting(containerEl)
				.setName(t(item.nameKey));
			if (item.descKey) {
				delaySetting.setDesc(t(item.descKey));
			}
			delaySetting.addSlider(slider => slider
				.setLimits(HOVER_CARD_DELAY_MIN_MS, HOVER_CARD_DELAY_MAX_MS, HOVER_CARD_DELAY_STEP_MS)
				.setValue(resolveHoverCardDelay(ctx.plugin.settings, item.key))
				.then(s => attachLegacySliderValue(s, 'ms'))
				.onChange(async (value: number) => {
					ctx.plugin.settings.hoverCardDelays = {
						...DEFAULT_HOVER_CARD_DELAYS,
						...ctx.plugin.settings.hoverCardDelays,
						[item.key]: value
					};
					await ctx.plugin.saveSettings();
				}));
		}

		new Setting(containerEl)
			.setName(t('setting.hover-card-delays-reset'))
			.setDesc(t('setting.hover-card-delays-reset-desc'))
			.addButton(btn => btn
				.setButtonText(t('setting.hover-card-delays-reset-btn'))
				.onClick(async () => {
					ctx.plugin.settings.hoverCardDelays = { ...DEFAULT_HOVER_CARD_DELAYS };
					await ctx.plugin.saveSettings();
					ctx.renderActiveTabContent();
				}));
	}

	// ── 校对设置 ──

function renderTaskSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.task-tracking')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.task-filename'))
			.setDesc(t('setting.task-filename-desc'))
			.addText(text => {
				const oldName = ctx.plugin.settings.task?.fileName || getDefaultFileName('taskFileName');
				text.setPlaceholder(t('common.default-task-filename'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value) => { tempValue = value.trim().replace(/.md$/i, ''); });

				const saveAction = async () => {
					const newName = tempValue || getDefaultFileName('taskFileName');
					if (newName === oldName) return;
					if (!ctx.plugin.settings.task) { ctx.plugin.settings.task = { fileName: newName }; }
					else { ctx.plugin.settings.task.fileName = newName; }
					await ctx.plugin.saveSettings();
					const count = await ctx.plugin.renameAllFunctionalFiles(oldName, newName, 'file', 'taskFileName');
					if (count > 0) showPluginNotice(t('notice.files-renamed', { count: String(count) }));
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			})

	}

	// ── 排序规则 ──

export function renderSortingRules(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName(t('setting.sorting-rules'))
			.setHeading();

		const rulesContainer = containerEl.createDiv();
		rulesContainer.addClass('webnovel-settings-rules-container');

		const renderRules = () => {
			rulesContainer.empty();
			ctx.plugin.settings.chapterNamingRules.forEach((rule, index) => {
				const s = new Setting(rulesContainer);
				s.settingEl.addClass('webnovel-settings-rule-item');

				s.infoEl.remove();

				const rules = ctx.plugin.settings.chapterNamingRules;
				const orderBtns = s.settingEl.createDiv({ cls: 'wn-settings-order-btns' });
				const upBtn = orderBtns.createEl('button', { text: '▲', cls: 'wn-settings-order-btn' });
				const downBtn = orderBtns.createEl('button', { text: '▼', cls: 'wn-settings-order-btn' });
				setTooltip(upBtn, t('setting.move-up'));
				setTooltip(downBtn, t('setting.move-down'));
				if (index === 0) upBtn.disabled = true;
				if (index === rules.length - 1) downBtn.disabled = true;
				upBtn.onclick = async () => {
					[rules[index - 1], rules[index]] = [rules[index], rules[index - 1]];
					await ctx.plugin.saveSettings();
					ChapterSorter.setCustomRules(rules);
					ctx.plugin.fileExplorerPatcher.refreshManually();
					renderRules();
				};
				downBtn.onclick = async () => {
					[rules[index + 1], rules[index]] = [rules[index], rules[index + 1]];
					await ctx.plugin.saveSettings();
					ChapterSorter.setCustomRules(ctx.plugin.settings.chapterNamingRules);
					ctx.plugin.fileExplorerPatcher.refreshManually();
					renderRules();
				};

				s.addToggle(chk => chk
					.setValue(rule.enabled)
					.onChange(async (value) => {
						rule.enabled = value;
						await ctx.plugin.saveSettings();
						ChapterSorter.setCustomRules(ctx.plugin.settings.chapterNamingRules);
						ctx.plugin.fileExplorerPatcher.refreshManually();
					}));

				s.addText(text => {
					text.setValue(rule.name)
						.setPlaceholder(t('common.rule-name-placeholder'))
						.onChange(async (value) => {
							rule.name = value;
							await ctx.plugin.saveSettings();
						});
					text.inputEl.addClass('webnovel-rule-name-input');
				});

				s.addText(text => {
					text.setValue(rule.pattern)
						.setPlaceholder(t('common.rule-pattern-placeholder'))
						.onChange(async (value) => {
							// [安全] ReDoS 防护：长度限制
							if (value.length > 200) {
								showWarningNotice(t('notice.regex-too-long'));
								return;
							}

							// [安全] ReDoS 防护：禁止嵌套量词（如 (a+)+、(a*)*）
							if (/([+*])\)?[+*]/.test(value)) {
								showPluginNotice(t('notice.regex-nested-quantifier'));
								return;
							}

							// [安全] 语法校验
							try {
								new RegExp(value, 'i');
							} catch {
								showWarningNotice(t('notice.regex-invalid'));
								return;
							}

							rule.pattern = value;
							await ctx.plugin.saveSettings();
							ChapterSorter.setCustomRules(ctx.plugin.settings.chapterNamingRules);
							ctx.plugin.fileExplorerPatcher.refreshManually();
						});
					text.inputEl.addClass('webnovel-rule-pattern-input');
				});

				s.addButton(btn => btn
					.setButtonText(t('common.delete'))
					.then(applyDestructiveButtonStyle)
					.onClick(async () => {
						ctx.plugin.settings.chapterNamingRules.splice(index, 1);
						await ctx.plugin.saveSettings();
						ChapterSorter.setCustomRules(ctx.plugin.settings.chapterNamingRules);
						ctx.plugin.fileExplorerPatcher.refreshManually();
						renderRules();
					}));
			});

			const addBtnRow = new Setting(rulesContainer);
			addBtnRow.infoEl.remove();
			addBtnRow.settingEl.addClass('webnovel-add-btn-row');
			addBtnRow.addButton(btn => btn
				.setButtonText(t('common.add-new-rule'))
				.onClick(async () => {
					ctx.plugin.settings.chapterNamingRules.push({ name: t('common.new-rule'), pattern: '^(\\d+)', enabled: true });
					await ctx.plugin.saveSettings();
					renderRules();
				}).buttonEl.addClass('webnovel-settings-btn-full'));
		};
		renderRules();
	}


async function refreshLoreViews(ctx: SettingsTabContext): Promise<void> {
		const leaves = [
			...ctx.app.workspace.getLeavesOfType(VIEW_TYPES.WORKBENCH),
			...ctx.app.workspace.getLeavesOfType(VIEW_TYPES.LORE_OVERVIEW)
		];
		const results = await Promise.allSettled(leaves.map(async leaf => {
			const view = leaf.view as { reloadBoard?: () => Promise<void> | void } | undefined;
			if (typeof view?.reloadBoard === 'function') {
				await view.reloadBoard();
			}
		}));
		for (const result of results) {
			if (result.status === 'rejected') {
				Logger.error('[SettingsTab] 设定看板异步重载失败:', result.reason);
			}
		}
	}

	// ── 普通编辑打字机设置 ──

function renderForeshadowingSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.foreshadowing')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.foreshadowing-filename'))
			.setDesc(t('setting.foreshadowing-filename-desc'))
			.addText(text => {
				const oldName = ctx.plugin.settings.foreshadowing?.fileName || getDefaultFileName('foreshadowingFileName');
				text.setPlaceholder(t('common.default-foreshadowing-filename'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value) => { tempValue = value.trim().replace(/.md$/i, ''); });

				const saveAction = async () => {
					const newName = tempValue || getDefaultFileName('foreshadowingFileName');
					if (newName === oldName) return;
					if (!ctx.plugin.settings.foreshadowing) { ctx.plugin.settings.foreshadowing = { fileName: newName, defaultTags: [] }; }
					else { ctx.plugin.settings.foreshadowing.fileName = newName; }
					await ctx.plugin.saveSettings();
					const count = await ctx.plugin.renameAllFunctionalFiles(oldName, newName, 'file', 'foreshadowingFileName');
					if (count > 0) showPluginNotice(t('notice.files-renamed', { count: String(count) }));
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			})



		new Setting(containerEl)
			.setName(t('setting.common-tags'))
			.setDesc(t('setting.common-tags-desc'))
			.addText(text => {
				const tags = ctx.plugin.settings.foreshadowing?.defaultTags || [];
				text
					.setPlaceholder(t('common.foreshadowing-tags-default'))
					.setValue(tags.join(', '))
					.onChange(async (value) => {
						if (!ctx.plugin.settings.foreshadowing) {
							ctx.plugin.settings.foreshadowing = { fileName: getDefaultFileName('foreshadowingFileName'), defaultTags: [] };
						}
						ctx.plugin.settings.foreshadowing.defaultTags = value.trim()
							? value.trim().split(/[,，\s]+/).filter(Boolean)
							: [];
						await ctx.plugin.saveSettings();
					});
				text.inputEl.addClass('webnovel-settings-input-full');
			});

		new Setting(containerEl)
			.setName(t('setting.foreshadowing-show-editor-references'))
			.setDesc(t('setting.foreshadowing-show-editor-references-desc'))
			.addToggle(toggle => toggle
				.setValue(Boolean(ctx.plugin.settings.foreshadowing?.showEditorReferences))
				.onChange(async (value: boolean) => {
					if (!ctx.plugin.settings.foreshadowing) {
						ctx.plugin.settings.foreshadowing = { fileName: getDefaultFileName('foreshadowingFileName'), defaultTags: [], showEditorReferences: false };
					}
					ctx.plugin.settings.foreshadowing.showEditorReferences = value;
					ctx.plugin.chapterReferenceService?.notifyRefresh();
					await ctx.plugin.saveSettings();
				}));
	}

	// ── 设定速查设置 ──

function renderLoreSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.lore-lookup')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.lore-folder-name'))
			.setDesc(t('setting.lore-folder-name-desc'))
			.addText(text => {
				const oldName = ctx.plugin.settings.loreFolderName || getDefaultFileName('loreFolderName');
				text.setPlaceholder(t('setting.lore-folder-name-placeholder'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value: string) => { tempValue = value.trim(); });

				const saveAction = async () => {
					const newName = tempValue || getDefaultFileName('loreFolderName');
					if (newName === oldName) return;
					ctx.plugin.settings.loreFolderName = newName;
					await ctx.plugin.saveSettings();
					ctx.plugin.cacheManager?.resetLoreCache();
					const count = await ctx.plugin.renameAllFunctionalFiles(oldName, newName, 'folder', 'loreFolderName');
					if (count > 0) showPluginNotice(t('notice.files-renamed', { count: String(count) }));
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			});

		new Setting(containerEl)
			.setName(t('setting.series-lore-folder-name'))
			.setDesc(t('setting.series-lore-folder-name-desc'))
			.addText(text => {
				const oldName = ctx.plugin.settings.seriesLoreFolderName || getDefaultFileName('seriesLoreFolderName');
				text.setPlaceholder(t('setting.series-lore-folder-name-placeholder'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value: string) => { tempValue = value.trim(); });

				const saveAction = async () => {
					const currentOldName = ctx.plugin.settings.seriesLoreFolderName || getDefaultFileName('seriesLoreFolderName');
					const newName = tempValue || getDefaultFileName('seriesLoreFolderName');
					if (newName === currentOldName) return;

					if (newName.includes('..') || newName.includes('/') || newName.includes('\\')) {
						showWarningNotice(t('corkboard.rename-failed') || '重命名失败，名称非法');
						text.setValue(currentOldName);
						return;
					}

					const result = await ctx.plugin.renameAllSeriesLoreFolders(currentOldName, newName);
					if (result.failed > 0) {
						if (result.renamed > 0) {
							// 部分作品重命名成功，部分作品失败/遗留：提示部分完成，绝不宣称全部重命名
							ctx.plugin.settings.seriesLoreFolderName = newName;
							await ctx.plugin.saveSettings();
							showPluginNotice(t('notice.files-renamed', { count: String(result.renamed) }) + ` (${result.renamed}/${result.total})`);
						} else {
							// 全部作品重命名失败：为防止设定失效且数据不可访问，不更新配置
							text.setValue(currentOldName);
							showWarningNotice(t('corkboard.rename-failed') || '重命名失败');
							await ctx.plugin.characterManager?.rebuildCache();
							return;
						}
					} else {
						// 全部重命名成功或无旧文件夹需重命名
						ctx.plugin.settings.seriesLoreFolderName = newName;
						await ctx.plugin.saveSettings();
						if (result.renamed > 0) {
							showPluginNotice(t('notice.files-renamed', { count: String(result.renamed) }));
						}
					}
					await ctx.plugin.characterManager?.rebuildCache();
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			});

		// 设定悬浮卡片开关（全平台生效）
		new Setting(containerEl)
			.setName(t('setting.enable-lore-popover'))
			.setDesc(t('setting.enable-lore-popover-desc'))
			.addToggle(toggle => toggle
				.setValue(isLorePopoverEnabled(ctx.plugin.settings))
				.onChange(async (value: boolean) => {
					ctx.plugin.settings.enableLorePopover = value;
					if (!value) {
						LoreHoverPopover.closeAll();
					}
					await ctx.plugin.saveSettings();
					ctx.renderActiveTabContent();
				}));

		if (isLorePopoverEnabled(ctx.plugin.settings)) {
			// 设定卡片子标题折叠开关（全平台生效）
			new Setting(containerEl)
				.setName(t('setting.lore-popover-collapse'))
				.setDesc(t('setting.lore-popover-collapse-desc'))
				.addToggle(toggle => toggle
					.setValue(ctx.plugin.settings.lorePopoverCollapse)
					.onChange(async (value: boolean) => {
						ctx.plugin.settings.lorePopoverCollapse = value;
						await ctx.plugin.saveSettings();
					}));
		}

		// 设定卡片大预览总开关
		new Setting(containerEl)
			.setName(t('setting.lore-card-preview-enabled'))
			.setDesc(t('setting.lore-card-preview-enabled-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.loreCardPreviewEnabled)
				.onChange(async (value: boolean) => {
					ctx.plugin.settings.loreCardPreviewEnabled = value;
					if (!value) {
						LoreCardPreview.closeAll();
					}
					try {
						await ctx.plugin.saveSettings();
						await refreshLoreViews(ctx);
					} catch (error) {
						Logger.error('[SettingsTab] 保存设定卡片预览设置或刷新视图失败:', error);
					} finally {
						ctx.renderActiveTabContent();
					}
				}));

		if (ctx.plugin.settings.loreCardPreviewEnabled) {
			if (getPlatformTier() !== 'mobile') {
				// 设定卡片悬停大预览开关（桌面与平板生效，手机无悬停交互）
				new Setting(containerEl)
					.setName(t('setting.lore-card-hover-preview'))
					.setDesc(t('setting.lore-card-hover-preview-desc'))
					.addToggle(toggle => toggle
						.setValue(ctx.plugin.settings.loreCardHoverPreview)
						.onChange(async (value: boolean) => {
							ctx.plugin.settings.loreCardHoverPreview = value;
							await ctx.plugin.saveSettings();
						}));
			}

			// 预览面板常驻与数量上限
			new Setting(containerEl)
				.setName(t('setting.lore-card-preview-persistent'))
				.setDesc(t('setting.lore-card-preview-persistent-desc'))
				.addToggle(toggle => toggle
					.setValue(ctx.plugin.settings.loreCardPreviewPersistent)
					.onChange(async (value: boolean) => {
						ctx.plugin.settings.loreCardPreviewPersistent = value;
						await ctx.plugin.saveSettings();
					}));

			new Setting(containerEl)
				.setName(t('setting.lore-card-preview-max-count'))
				.setDesc(t('setting.lore-card-preview-max-count-desc'))
				.addSlider(slider => slider
					.setLimits(1, 10, 1)
					.setValue(ctx.plugin.settings.loreCardPreviewMaxCount || 3)
					.then(attachLegacySliderValue)
					.onChange(async (value: number) => {
						ctx.plugin.settings.loreCardPreviewMaxCount = value;
						await ctx.plugin.saveSettings();
					}));
		}
	}

	// ── 时间线设置 ──

function renderTimelineSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.timeline')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.timeline-filename'))
			.setDesc(t('setting.timeline-filename-desc'))
			.addText(text => {
				const oldName = ctx.plugin.settings.timeline?.fileName || getDefaultFileName('timelineFileName');
				text.setPlaceholder(t('common.default-timeline-filename'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value) => { tempValue = value.trim().replace(/.md$/i, ''); });

				const saveAction = async () => {
					const newName = tempValue || getDefaultFileName('timelineFileName');
					if (newName === oldName) return;
					if (!ctx.plugin.settings.timeline) { ctx.plugin.settings.timeline = { fileName: newName, defaultTypes: [] }; }
					else { ctx.plugin.settings.timeline.fileName = newName; }
					await ctx.plugin.saveSettings();
					const count = await ctx.plugin.renameAllFunctionalFiles(oldName, newName, 'file', 'timelineFileName');
					if (count > 0) showPluginNotice(t('notice.files-renamed', { count: String(count) }));
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			})

		new Setting(containerEl)
			.setName(t('setting.timeline-default-types'))
			.setDesc(t('setting.timeline-default-types-desc'))
			.addText(text => {
				const types = ctx.plugin.settings.timeline?.defaultTypes || [];
				text
					.setPlaceholder(t('common.timeline-types-default'))
					.setValue(types.join(', '))
					.onChange(async (value) => {
						if (!ctx.plugin.settings.timeline) {
							ctx.plugin.settings.timeline = { fileName: getDefaultFileName('timelineFileName'), defaultTypes: [] };
						}
						ctx.plugin.settings.timeline.defaultTypes = value.trim()
							? value.trim().split(/[,，\s]+/).filter(Boolean)
							: [];
						await ctx.plugin.saveSettings();
					});
				text.inputEl.addClass('webnovel-settings-input-full');
			});

		new Setting(containerEl)
			.setName(t('setting.timeline-show-editor-references'))
			.setDesc(t('setting.timeline-show-editor-references-desc'))
			.addToggle(toggle => toggle
				.setValue(Boolean(ctx.plugin.settings.timeline?.showEditorReferences))
				.onChange(async (value: boolean) => {
					if (!ctx.plugin.settings.timeline) {
						ctx.plugin.settings.timeline = { fileName: getDefaultFileName('timelineFileName'), defaultTypes: [], showEditorReferences: false };
					}
					ctx.plugin.settings.timeline.showEditorReferences = value;
					ctx.plugin.chapterReferenceService?.notifyRefresh();
					await ctx.plugin.saveSettings();
				}));
	}

	// ── 数据与备份设置 ──
