import { Setting } from 'obsidian';
import type { SettingsTabContext } from './types';
import { t } from '../../i18n';
import { isDesktop } from '../../utils/platform';
import { VALIDATION_RULES, VIEW_TYPES } from '../../constants';
import { attachLegacySliderValue } from '../../utils/ui';
import { renderManuscriptStatusCheckboxes } from '../components/ManuscriptStatusCheckboxes';
import { sanitizeMobileAuxPanelState, sanitizeMobileCutoutOffset } from '../../services/MobileImmersivePanelGeometry';
import { sanitizeMobileDashboardItems, toggleMobileDashboardItem } from '../../services/MobileDashboardStats';
import type { MobileDashboardStatKey, ThemeScheme } from '../../types/settings';
import type { FloatingStickyNote } from '../StickyNote';
import { MOBILE_AUX_VIEW_LABEL_KEYS } from '../MobileImmersiveController';

export function renderEditorTypewriterSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.editor-typewriter-title')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.editor-typewriter-enable'))
			.setDesc(t('setting.editor-typewriter-enable-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.editorTypewriter?.enabled ?? false)
				.onChange(async (value) => {
					if (!ctx.plugin.settings.editorTypewriter) {
						ctx.plugin.settings.editorTypewriter = {
							enabled: false,
							centerOffset: 0,
							unfocusedOpacity: 0.4
						};
					}
					ctx.plugin.settings.editorTypewriter.enabled = value;
					await ctx.plugin.saveSettings();
					ctx.refreshOpenEditors();
					ctx.renderActiveTabContent();
				}));

		if (ctx.plugin.settings.editorTypewriter?.enabled) {
			new Setting(containerEl)
				.setName(t('setting.editor-typewriter-offset'))
				.addSlider(slider => slider
					.setLimits(-30, 30, 1)
					.setValue(ctx.plugin.settings.editorTypewriter?.centerOffset ?? 0)
					.then(s => attachLegacySliderValue(s, '%'))
					.onChange(async (value) => {
						if (!ctx.plugin.settings.editorTypewriter) {
							ctx.plugin.settings.editorTypewriter = {
								enabled: false,
								centerOffset: 0,
								unfocusedOpacity: 0.4
							};
						}
						ctx.plugin.settings.editorTypewriter.centerOffset = value;
						await ctx.plugin.saveSettings();
						ctx.refreshOpenEditors();
					}));

			new Setting(containerEl)
				.setName(t('setting.editor-typewriter-opacity'))
				.addSlider(slider => slider
					.setLimits(0.1, 1.0, 0.05)
					.setValue(ctx.plugin.settings.editorTypewriter?.unfocusedOpacity ?? 0.4)
					.then(attachLegacySliderValue)
					.onChange(async (value) => {
						if (!ctx.plugin.settings.editorTypewriter) {
							ctx.plugin.settings.editorTypewriter = {
								enabled: false,
								centerOffset: 0,
								unfocusedOpacity: 0.4
							};
						}
						ctx.plugin.settings.editorTypewriter.unfocusedOpacity = value;
						await ctx.plugin.saveSettings();
						ctx.refreshOpenEditors();
					}));
		}
	}

	// ── 悬浮便签设置 ──
export function renderStickyNoteSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.sticky-notes')).setHeading();

		if (isDesktop()) {
			new Setting(containerEl)
				.setName(t('setting.idle-opacity'))
				.addSlider(slider => slider.setLimits(0.1, 1, 0.05).setValue(ctx.plugin.settings.noteOpacity).onChange(async (v) => {
					ctx.plugin.settings.noteOpacity = v; await ctx.plugin.saveSettings();
					ctx.plugin.activeNotes.forEach((n: FloatingStickyNote) => n.updateVisuals());
				}));
		}

		new Setting(containerEl)
			.setName(t('setting.sticky-note-autosave'))
			.setDesc(t('setting.sticky-note-autosave-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.stickyNoteAutoSave)
				.onChange(async (value) => {
					ctx.plugin.settings.stickyNoteAutoSave = value;
					await ctx.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName(t('setting.sticky-note-list-font-size'))
			.setDesc(t('setting.sticky-note-list-font-size-desc'))
			.addSlider(slider => slider
				.setLimits(10, 30, 1)
				.setValue(ctx.plugin.settings.immersive.immersiveNoteFontSize || 14)
				.then(s => attachLegacySliderValue(s, 'px'))
				.onChange(async (value) => {
					ctx.plugin.settings.immersive.immersiveNoteFontSize = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.stickyNoteManager.refreshImmersiveNotes();
				}));

		const colorSetting = new Setting(containerEl).setName(t('setting.theme-colors'));
		const colorContainer = colorSetting.controlEl.createDiv({ cls: 'wn-settings-color-grid' });
		ctx.plugin.settings.noteThemes.forEach((theme: ThemeScheme, index: number) => {
			const themeDiv = colorContainer.createDiv({ cls: 'wn-settings-color-item' });
			const bg = themeDiv.createEl('input', { type: 'color', value: theme.bg });
			const txt = themeDiv.createEl('input', { type: 'color', value: theme.text });
			bg.onchange = async (e) => { ctx.plugin.settings.noteThemes[index].bg = (e.target as HTMLInputElement).value; await ctx.plugin.saveSettings(); };
			txt.onchange = async (e) => { ctx.plugin.settings.noteThemes[index].text = (e.target as HTMLInputElement).value; await ctx.plugin.saveSettings(); };
		});
	}

	// ── 沉浸模式设置 ──
function renderImmersiveLayoutBuilder(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		const builderContainer = containerEl.createDiv('wn-layout-builder-container');
		renderLayoutBuilder(ctx, builderContainer);
	}

function getAvailableViews(): Record<string, string> {
		return {
			'immersive-chapter-list-view': t('setting.layout-view-chapter-list'),
			[VIEW_TYPES.IMMERSIVE_CHAPTER_STATUS]: t(MOBILE_AUX_VIEW_LABEL_KEYS['immersive-chapter-status-view']),
			'webnovel-corkboard': t(MOBILE_AUX_VIEW_LABEL_KEYS['webnovel-corkboard']),
			'webnovel-lore-overview': t(MOBILE_AUX_VIEW_LABEL_KEYS['webnovel-lore-overview']),
			'immersive-sticky-notes-view': t(MOBILE_AUX_VIEW_LABEL_KEYS['immersive-sticky-notes-view']),
			'foreshadowing-view': t(MOBILE_AUX_VIEW_LABEL_KEYS['foreshadowing-view']),
			'wn-timeline-view': t(MOBILE_AUX_VIEW_LABEL_KEYS['wn-timeline-view']),
			'reference-view': t(MOBILE_AUX_VIEW_LABEL_KEYS['reference-view']),
			'outline': t(MOBILE_AUX_VIEW_LABEL_KEYS['outline'])
		};
	}

function getViewName(id: string): string {
		return getAvailableViews()[id] || id;
	}

function renderLayoutBuilder(ctx: SettingsTabContext, container: HTMLElement): void {
		container.empty();
		const immersive = ctx.plugin.settings.immersive;

		const createSlotEditor = (parent: HTMLElement, title: string, key: 'immersiveTopSlots' | 'immersiveBottomSlots' | 'immersiveLeftSlots' | 'immersiveRightSlots') => {
			const wrapper = parent.createDiv('wn-slot-editor');
			wrapper.createEl('strong', { text: title, cls: 'wn-slot-title' });

			const list = wrapper.createDiv('wn-slot-list');
			const slots = immersive[key] || [];

			if (slots.length === 0) {
				list.createSpan({ text: t('setting.layout-empty'), cls: 'wn-slot-empty' });
			}

			for (let i = 0; i < slots.length; i++) {
				const item = list.createDiv('wn-slot-item');
				item.createSpan({ text: getViewName(slots[i]) });
				const delBtn = item.createEl('button', { text: '✕', cls: 'wn-slot-del' });
				delBtn.onclick = async () => {
					slots.splice(i, 1);
					await ctx.plugin.saveSettings();
					renderLayoutBuilder(ctx, container);
				};
			}

			const select = wrapper.createEl('select', { cls: 'dropdown' });
			select.createEl('option', { text: t('setting.layout-add-component'), value: '' });
			for (const [id, name] of Object.entries(getAvailableViews())) {
				select.createEl('option', { text: name, value: id });
			}
			select.onchange = async () => {
				if (select.value) {
					if (!immersive[key]) immersive[key] = [];
					immersive[key].push(select.value);
					await ctx.plugin.saveSettings();
					renderLayoutBuilder(ctx, container);
				}
			};
		};

		const grid = container.createDiv('wn-layout-grid');

		const topArea = grid.createDiv('wn-layout-top');
		createSlotEditor(topArea, t('setting.layout-top'), 'immersiveTopSlots');

		const middleArea = grid.createDiv('wn-layout-middle');

		const leftArea = middleArea.createDiv('wn-layout-left');
		createSlotEditor(leftArea, t('setting.layout-left'), 'immersiveLeftSlots');

		const centerArea = middleArea.createDiv('wn-layout-center');
		centerArea.createDiv({ text: t('setting.layout-center'), cls: 'wn-layout-center-text' });

		const rightArea = middleArea.createDiv('wn-layout-right');
		createSlotEditor(rightArea, t('setting.layout-right'), 'immersiveRightSlots');

		const bottomArea = grid.createDiv('wn-layout-bottom');
		createSlotEditor(bottomArea, t('setting.layout-bottom'), 'immersiveBottomSlots');
	}

export function renderImmersiveModeSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		const desktop = isDesktop();
		if (desktop) {
			renderImmersiveLayoutBuilder(ctx, containerEl);
		}

		new Setting(containerEl)
			.setName(t('setting.immersive-hide-properties'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.immersive.immersiveHideProperties)
				.onChange(async (value) => {
					ctx.plugin.settings.immersive.immersiveHideProperties = value;
					await ctx.plugin.saveSettings();

					// 如果当前处于沉浸模式则立即生效
					if (activeDocument.body.classList.contains('wn-immersive-mode-active')) {
						if (value) activeDocument.body.classList.add('wn-immersive-hide-properties');
						else activeDocument.body.classList.remove('wn-immersive-hide-properties');
					}
				}));

		const initialManuscriptEnabled = Boolean(ctx.plugin.settings.immersive.manuscriptModeEnabled);
		let manuscriptStatusSetting: Setting | null = null;
		const syncManuscriptStatusSubsettingVisibility = (visible: boolean) => {
			if (!manuscriptStatusSetting) return;
			manuscriptStatusSetting.settingEl.hidden = !visible;
			manuscriptStatusSetting.settingEl.classList.toggle('is-hidden', !visible);
		};

		new Setting(containerEl)
			.setName(t('setting.immersive-manuscript-mode'))
			.setDesc(t('setting.immersive-manuscript-mode-desc'))
			.addToggle(toggle => toggle
				.setValue(initialManuscriptEnabled)
				.onChange(async (value) => {
					ctx.plugin.settings.immersive.manuscriptModeEnabled = value;
					await ctx.plugin.saveSettings();
					let effective = value;
					if (ctx.plugin.immersiveModeManager) {
						effective = await ctx.plugin.immersiveModeManager.handleManuscriptModeSettingChanged(value);
						if (effective !== value) {
							toggle.setValue(effective);
						}
					}
					syncManuscriptStatusSubsettingVisibility(effective);
				}));

		manuscriptStatusSetting = new Setting(containerEl)
			.setName(t('setting.immersive-manuscript-visible-statuses'))
			.setDesc(t('setting.immersive-manuscript-visible-statuses-desc'));
		manuscriptStatusSetting.settingEl.addClass('wn-manuscript-status-subsetting');

		renderManuscriptStatusCheckboxes({
			containerEl: manuscriptStatusSetting.controlEl,
			getVisibleStatuses: () => ctx.plugin.settings.immersive.manuscriptVisibleStatuses,
			setVisibleStatuses: (next) => {
				ctx.plugin.settings.immersive.manuscriptVisibleStatuses = next;
			},
			onChanged: () => ctx.plugin.immersiveModeManager?.handleManuscriptVisibleStatusesChanged(),
			saveSettings: () => ctx.plugin.saveSettings(),
			logPrefix: '[SettingsTab]'
		});
		syncManuscriptStatusSubsettingVisibility(initialManuscriptEnabled);

		if (!desktop) {
			new Setting(containerEl).setName(t('setting.immersive-mobile-aux-title')).setHeading();

			const auxState = sanitizeMobileAuxPanelState(ctx.plugin.settings.immersive.mobileAuxPanel);

			new Setting(containerEl)
				.setName(t('setting.immersive-mobile-aux-enabled'))
				.addToggle(toggle => toggle
					.setValue(auxState.isOpen)
					.onChange(async (value) => {
						if (ctx.plugin.immersiveModeManager) {
							await ctx.plugin.immersiveModeManager.updateMobileAuxPanelSettings({ isOpen: value });
						} else {
							const fresh = sanitizeMobileAuxPanelState(ctx.plugin.settings.immersive.mobileAuxPanel);
							ctx.plugin.settings.immersive.mobileAuxPanel = sanitizeMobileAuxPanelState({
								...fresh,
								isOpen: value,
								...(value ? { isMinimized: false } : {})
							});
							await ctx.plugin.saveSettings();
						}
					}));

			let cutoutSliderSetting: Setting | null = null;
			new Setting(containerEl)
				.setName(t('setting.immersive-mobile-cutout-avoidance'))
				.setDesc(t('setting.immersive-mobile-cutout-avoidance-desc'))
				.addToggle(toggle => toggle
					.setValue(Boolean(ctx.plugin.settings.immersive.mobileCutoutAvoidance))
					.onChange(async (value) => {
						ctx.plugin.settings.immersive.mobileCutoutAvoidance = value;
						if (cutoutSliderSetting) {
							cutoutSliderSetting.settingEl.hidden = !value;
							cutoutSliderSetting.settingEl.classList.toggle('is-hidden', !value);
						}
						ctx.plugin.immersiveModeManager?.getMobileController()?.applyCutoutOffset();
						await ctx.plugin.saveSettings();
					}));

			const { min, max } = VALIDATION_RULES.IMMERSIVE_MOBILE_CUTOUT_OFFSET;
			const initialOffset = sanitizeMobileCutoutOffset(ctx.plugin.settings.immersive.mobileCutoutLeftOffset);

			cutoutSliderSetting = new Setting(containerEl)
				.setName(t('setting.immersive-mobile-cutout-offset'))
				.addSlider(slider => slider
					.setLimits(min, max, 2)
					.setValue(initialOffset)
					.then(s => attachLegacySliderValue(s, 'px'))
					.onChange(async (value) => {
						ctx.plugin.settings.immersive.mobileCutoutLeftOffset = value;
						ctx.plugin.immersiveModeManager?.getMobileController()?.applyCutoutOffset();
						await ctx.plugin.saveSettings();
					}));

			cutoutSliderSetting.settingEl.hidden = !ctx.plugin.settings.immersive.mobileCutoutAvoidance;
			cutoutSliderSetting.settingEl.classList.toggle('is-hidden', !ctx.plugin.settings.immersive.mobileCutoutAvoidance);
		}

		new Setting(containerEl).setName(t('setting.immersive-typewriter-title')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.immersive-typewriter-enable'))
			.setDesc(t('setting.immersive-typewriter-enable-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.immersive.typewriterEnabled)
				.onChange(async (value) => {
					ctx.plugin.settings.immersive.typewriterEnabled = value;
					await ctx.plugin.saveSettings();

					if (activeDocument.body.classList.contains('wn-immersive-mode-active')) {
						if (value) {
							activeDocument.body.classList.add('wn-typewriter-active');
							activeDocument.body.setCssProps({ '--wn-typewriter-opacity': String(ctx.plugin.settings.immersive.typewriterUnfocusedOpacity ?? 0.4) });
						} else {
							activeDocument.body.classList.remove('wn-typewriter-active');
						}
					}
					ctx.refreshOpenEditors();
					ctx.renderActiveTabContent();
				}));

		if (ctx.plugin.settings.immersive.typewriterEnabled) {
			new Setting(containerEl)
				.setName(t('setting.immersive-typewriter-offset'))
				.addSlider(slider => slider
					.setLimits(-30, 30, 1)
					.setValue(ctx.plugin.settings.immersive.typewriterCenterOffset ?? 0)
					.then(s => attachLegacySliderValue(s, '%'))
					.onChange(async (value) => {
						ctx.plugin.settings.immersive.typewriterCenterOffset = value;
						await ctx.plugin.saveSettings();
						ctx.refreshOpenEditors();
					}));

			new Setting(containerEl)
				.setName(t('setting.immersive-typewriter-opacity'))
				.addSlider(slider => slider
					.setLimits(0.1, 1.0, 0.05)
					.setValue(ctx.plugin.settings.immersive.typewriterUnfocusedOpacity ?? 0.4)
					.then(attachLegacySliderValue)
					.onChange(async (value) => {
						ctx.plugin.settings.immersive.typewriterUnfocusedOpacity = value;
						await ctx.plugin.saveSettings();

						if (activeDocument.body.classList.contains('wn-immersive-mode-active')) {
							activeDocument.body.setCssProps({ '--wn-typewriter-opacity': String(value) });
						}
						ctx.refreshOpenEditors();
					}));
		}

		new Setting(containerEl).setName(t('setting.immersive-pomodoro-title')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.immersive-pomodoro-enabled'))
			.setDesc(t('setting.immersive-pomodoro-enabled-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.immersive.pomodoroEnabled ?? false)
				.onChange(async (value) => {
					if (ctx.plugin.immersiveModeManager) {
						await ctx.plugin.immersiveModeManager.updatePomodoroSettings({ pomodoroEnabled: value });
					} else {
						ctx.plugin.settings.immersive.pomodoroEnabled = value;
						await ctx.plugin.saveSettings();
					}
					ctx.renderActiveTabContent();
				}));

		if (ctx.plugin.settings.immersive.pomodoroEnabled) {
			new Setting(containerEl)
				.setName(t('setting.immersive-pomodoro-interval'))
				.addSlider(slider => slider
					.setLimits(20, 180, 5)
					.setValue(ctx.plugin.settings.immersive.pomodoroInterval ?? 30)
					.then(s => attachLegacySliderValue(s, t('setting.unit-minutes')))
					.onChange(async (value) => {
						if (ctx.plugin.immersiveModeManager) {
							await ctx.plugin.immersiveModeManager.updatePomodoroSettings({ pomodoroInterval: value });
						} else {
							ctx.plugin.settings.immersive.pomodoroInterval = value;
							await ctx.plugin.saveSettings();
						}
					}));
		}

		new Setting(containerEl)
			.setName(t('setting.immersive-dashboard-toggles'))
			.setHeading();

		if (desktop) {
			new Setting(containerEl)
				.setName(t('setting.show-manuscript-control'))
				.addToggle(toggle => toggle
					.setValue(ctx.plugin.settings.immersive.immersiveShowManuscriptControl !== false)
					.onChange(async (value) => {
						ctx.plugin.settings.immersive.immersiveShowManuscriptControl = value;
						await ctx.plugin.saveSettings();
					}));

			new Setting(containerEl)
				.setName(t('setting.show-typewriter-controls'))
				.addToggle(toggle => toggle
					.setValue(ctx.plugin.settings.immersive.immersiveShowTypewriterControls)
					.onChange(async (value) => {
						ctx.plugin.settings.immersive.immersiveShowTypewriterControls = value;
						await ctx.plugin.saveSettings();
					}));
		}

		type DesktopDashboardBooleanKey =
			| 'immersiveShowTotalTime'
			| 'immersiveShowFocusTime'
			| 'immersiveShowSlackTime'
			| 'immersiveShowChapterProgress'
			| 'immersiveShowDailyProgress'
			| 'immersiveShowTaskProgress'
			| 'immersiveShowSessionWords'
			| 'immersiveShowSessionSpeed'
			| 'immersiveShowCurrentTime';

		const bindDashboardToggle = (
			setting: Setting,
			mobileKey: MobileDashboardStatKey,
			desktopKey: DesktopDashboardBooleanKey
		) => {
			setting.addToggle(toggle => {
				if (desktop) {
					toggle
						.setValue(Boolean(ctx.plugin.settings.immersive[desktopKey]))
						.onChange(async (value) => {
							ctx.plugin.settings.immersive[desktopKey] = value;
							await ctx.plugin.saveSettings();
						});
					return;
				}

				const initialSelected = sanitizeMobileDashboardItems(ctx.plugin.settings.immersive.mobileDashboardItems);
				toggle
					.setValue(initialSelected.includes(mobileKey))
					.onChange(async (value) => {
						ctx.plugin.settings.immersive.mobileDashboardItems = toggleMobileDashboardItem(
							ctx.plugin.settings.immersive.mobileDashboardItems,
							mobileKey,
							value
						);
						await ctx.plugin.saveSettings();
						ctx.plugin.immersiveModeManager?.refreshMobileTopBar?.();
					});
			});
		};

		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-total-time')), 'totalTime', 'immersiveShowTotalTime');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-focus-time')), 'focusTime', 'immersiveShowFocusTime');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-slack-time')), 'slackTime', 'immersiveShowSlackTime');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-chapter-progress')), 'chapterProgress', 'immersiveShowChapterProgress');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-daily-progress')), 'dailyProgress', 'immersiveShowDailyProgress');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-task-progress')), 'taskProgress', 'immersiveShowTaskProgress');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-session-words')), 'sessionWords', 'immersiveShowSessionWords');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-session-speed')), 'sessionSpeed', 'immersiveShowSessionSpeed');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-current-time')), 'currentTime', 'immersiveShowCurrentTime');
	}

	// ── 伏笔标注设置 ──
