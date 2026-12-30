import { Setting } from 'obsidian';
import type { SettingsTabContext } from './types';
import { t } from '../../i18n';
import { attachLegacySliderValue } from '../../utils/ui';

export function renderTypographySettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		const typo = ctx.plugin.settings.typography;

		new Setting(containerEl)
			.setName(t('setting.typography-master-toggle'))
			.setDesc(t('setting.typography-master-toggle-desc'))
			.addToggle(toggle => toggle
				.setValue(typo.enabled)
				.onChange(async (value) => {
					typo.enabled = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography(true);
					ctx.renderActiveTabContent();
				}));

		if (typo.enabled) {
			// 1. 作用域设置
			new Setting(containerEl).setName(t('setting.typography-scope-heading')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.typography-enable-global'))
			.setDesc(t('setting.typography-enable-global-desc'))
			.addToggle(toggle => toggle
				.setValue(typo.enableGlobal ?? false)
				.onChange(async (value) => {
					typo.enableGlobal = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography(true);
					ctx.renderActiveTabContent();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-chapters'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToChapters)
				.setDisabled(typo.enableGlobal ?? false)
				.onChange(async (value) => {
					typo.applyToChapters = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-other'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToOther ?? false)
				.setDisabled(typo.enableGlobal ?? false)
				.onChange(async (value) => {
					typo.applyToOther = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-cards'))
			.setDesc(t('setting.typography-apply-cards-desc'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToCards ?? false)
				.onChange(async (value) => {
					typo.applyToCards = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-scope-functional'))
			.settingEl.addClass('wn-settings-sublabel');

		new Setting(containerEl)
			.setName(t('setting.typography-apply-lore'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToLore)
				.onChange(async (value) => {
					typo.applyToLore = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-novel-info'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToNovelInfo)
				.onChange(async (value) => {
					typo.applyToNovelInfo = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-timeline'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToTimeline)
				.onChange(async (value) => {
					typo.applyToTimeline = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-foreshadowing'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToForeshadowing)
				.onChange(async (value) => {
					typo.applyToForeshadowing = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-task'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToTask)
				.onChange(async (value) => {
					typo.applyToTask = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography(true);
				}));

		// 3. 详细排版参数
		new Setting(containerEl).setName(t('setting.typography-details-heading')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.typography-header-align'))
			.addDropdown(dropdown => dropdown
				.addOption('left', t('setting.typography-align-left'))
				.addOption('center', t('setting.typography-align-center'))
				.addOption('right', t('setting.typography-align-right'))
				.setValue(typo.headerAlignment || 'center')
				.onChange(async (value) => {
					typo.headerAlignment = value as 'left' | 'center' | 'right';
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-enable-body-font-size'))
			.setDesc(t('setting.typography-enable-body-font-size-desc'))
			.addToggle(toggle => toggle
				.setValue(typo.enableBodyFontSize ?? false)
				.onChange(async (value) => {
					typo.enableBodyFontSize = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography();
					ctx.renderActiveTabContent();
				}));

		if (typo.enableBodyFontSize) {
			new Setting(containerEl)
				.setName(t('setting.typography-body-font-size'))
				.setDesc(t('setting.typography-body-font-size-desc'))
				.addSlider(slider => slider
					.setLimits(12, 32, 1)
					.setValue(typo.bodyFontSize || 16)
					.then(s => attachLegacySliderValue(s, 'px'))
					.onChange(async (value) => {
						typo.bodyFontSize = value;
						await ctx.plugin.saveSettings();
						ctx.plugin.typographyManager.updateTypography();
					}));
		}

		new Setting(containerEl)
			.setName(t('setting.typography-enable-indent'))
			.addToggle(toggle => toggle
				.setValue(typo.enableIndent)
				.onChange(async (value) => {
					typo.enableIndent = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography();
					ctx.renderActiveTabContent();
				}));

		if (typo.enableIndent) {
			new Setting(containerEl)
				.setName(t('setting.typography-indent-size'))
				.addText(text => text
					.setValue(typo.indentSize || '2em')
					.setPlaceholder('2em')
					.onChange(async (value) => {
						typo.indentSize = value.trim() || '2em';
						await ctx.plugin.saveSettings();
						ctx.plugin.typographyManager.updateTypography();
					}));
		}

		new Setting(containerEl)
			.setName(t('setting.typography-line-height'))
			.addText(text => text
				.setValue(String(typo.lineHeight || 1.8))
				.setPlaceholder('1.8')
				.onChange(async (value) => {
					const num = parseFloat(value);
					if (!isNaN(num) && num > 0) {
						typo.lineHeight = num;
						await ctx.plugin.saveSettings();
						ctx.plugin.typographyManager.updateTypography();
					}
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-para-before'))
			.addText(text => text
				.setValue(typo.paragraphSpacingBefore || '0em')
				.setPlaceholder('0em')
				.onChange(async (value) => {
					typo.paragraphSpacingBefore = value.trim() || '0em';
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-para-spacing'))
			.addText(text => text
				.setValue(typo.paragraphSpacing || '0.5em')
				.setPlaceholder('0.5em')
				.onChange(async (value) => {
					typo.paragraphSpacing = value.trim() || '0.5em';
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-letter-spacing'))
			.addText(text => text
				.setValue(typo.letterSpacing || '0.05em')
				.setPlaceholder('0.05em')
				.onChange(async (value) => {
					typo.letterSpacing = value.trim() || '0.05em';
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-max-line-width'))
			.setDesc(t('setting.typography-max-line-width-desc'))
			.addText(text => text
				.setValue(typo.maxLineWidth || '700px')
				.setPlaceholder('700px')
				.onChange(async (value) => {
					typo.maxLineWidth = value.trim() || '700px';
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-justify-text'))
			.addToggle(toggle => toggle
				.setValue(typo.justifyText)
				.onChange(async (value) => {
					typo.justifyText = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.typographyManager.updateTypography();
				}));

			new Setting(containerEl)
				.setName(t('setting.typography-reading-compat'))
				.setDesc(t('setting.typography-reading-compat-desc'))
				.addToggle(toggle => toggle
					.setValue(typo.enableReadingModeCompat)
					.onChange(async (value) => {
						typo.enableReadingModeCompat = value;
						await ctx.plugin.saveSettings();
						ctx.plugin.typographyManager.updateTypography(true);
					}));
		}

		// 护眼模式
		new Setting(containerEl).setName(t('setting.eyecare-mode')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.enable-eyecare'))
			.setDesc(t('setting.enable-eyecare-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.eyeCareEnabled ?? false)
				.onChange(async (value) => {
					ctx.plugin.settings.eyeCareEnabled = value;
					await ctx.plugin.saveSettings();
					if (value) {
						ctx.plugin.applyEyeCare();
					} else {
						ctx.plugin.removeEyeCare();
					}
					ctx.renderActiveTabContent();
				}));

		if (ctx.plugin.settings.eyeCareEnabled) {
			new Setting(containerEl)
				.setName(t('setting.eyecare-bg-color'))
				.addColorPicker(picker => picker
					.setValue(ctx.plugin.settings.eyeCareColor || '#E8F5E9')
					.onChange(async (value) => {
						ctx.plugin.settings.eyeCareColor = value;
						await ctx.plugin.saveSettings();
						if (ctx.plugin.settings.eyeCareEnabled) {
							ctx.plugin.applyEyeCare();
						}
					}))
				.addExtraButton(btn => btn
					.setIcon('reset')
					.setTooltip(t('setting.eyecare-reset-tooltip'))
					.onClick(async () => {
						ctx.plugin.settings.eyeCareColor = '#E8F5E9';
						await ctx.plugin.saveSettings();
						if (ctx.plugin.settings.eyeCareEnabled) {
							ctx.plugin.applyEyeCare();
						}
						ctx.renderActiveTabContent();
					}));

			new Setting(containerEl)
				.setName(t('setting.eyecare-dark-bg-color'))
				.addColorPicker(picker => picker
					.setValue(ctx.plugin.settings.eyeCareDarkColor || '#202B24')
					.onChange(async (value) => {
						ctx.plugin.settings.eyeCareDarkColor = value;
						await ctx.plugin.saveSettings();
						if (ctx.plugin.settings.eyeCareEnabled) {
							ctx.plugin.applyEyeCare();
						}
					}))
				.addExtraButton(btn => btn
					.setIcon('reset')
					.setTooltip(t('setting.eyecare-dark-reset-tooltip'))
					.onClick(async () => {
						ctx.plugin.settings.eyeCareDarkColor = '#202B24';
						await ctx.plugin.saveSettings();
						if (ctx.plugin.settings.eyeCareEnabled) {
							ctx.plugin.applyEyeCare();
						}
						ctx.renderActiveTabContent();
					}));
		}
	}
