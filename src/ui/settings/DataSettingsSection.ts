import { Modal, Setting, type App } from 'obsidian';
import type { SettingsTabContext } from './types';
import { showImportantNotice, showPluginNotice, showWarningNotice } from '../../services/PluginNoticeService';
import { t } from '../../i18n';
import { isDesktop } from '../../utils/platform';
import { ObsOverlayServer } from '../../services/ObsServer';
import { MobileFloatingStats } from '../MobileFloatingStats';
import type { MobileDashboardStatKey, ThemeScheme } from '../../types/settings';
import { sanitizeMobileDashboardItems, toggleMobileDashboardItem } from '../../services/MobileDashboardStats';
import { detectInstalledFastNoteSyncConfig } from '../../services/FastNoteSyncSnapshotClient';
import { getFileRecoveryDisplayOptions, openObsidianSettingsTab } from '../../services/ObsidianInternals';
import { DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS } from '../../types/cloudSnapshot';
import { renderCloudS3SnapshotSettings } from '../cloud/CloudSnapshotSettingsRenderer';
import { Logger } from '../../utils/Logger';
import { VALIDATION_RULES } from '../../constants';
import { attachLegacySliderValue, getDestructiveButtonClass } from '../../utils/ui';

class HistoryRestoreConfirmModal extends Modal {
	constructor(app: App, private onConfirm: () => Promise<void>) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading');
	}

	onOpen(): void {
		new Setting(this.contentEl)
			.setName(t('setting.history-restore-confirm-title'))
			.setDesc(t('setting.history-restore-confirm-desc'))
			.setHeading();

		const actions = this.contentEl.createDiv({ cls: 'wn-base-button-container' });
		const cancel = actions.createEl('button', { type: 'button', text: t('common.cancel') });
		cancel.onclick = () => this.close();
		const confirm = actions.createEl('button', {
			type: 'button',
			text: t('setting.history-restore-button'),
			cls: getDestructiveButtonClass()
		});
		confirm.onclick = async () => {
			confirm.disabled = true;
			try {
				await this.onConfirm();
				this.close();
			} catch (error) {
				Logger.error('[SettingsTab] 恢复历史数据失败:', error);
				showWarningNotice(t('notice.history-restore-failed'));
				confirm.disabled = false;
			}
		};
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export function renderDataSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName(t('setting.history-backup-actions'))
			.setDesc(t('setting.history-backup-actions-desc'))
			.addButton(button => button
				.setButtonText(t('setting.history-export-button'))
				.onClick(() => exportHistoryData(ctx, containerEl.ownerDocument)))
			.addButton(button => button
				.setButtonText(t('setting.history-restore-button'))
				.onClick(() => openHistoryRestorePicker(ctx, containerEl.ownerDocument)));

		new Setting(containerEl)
			.setName(t('setting.snapshot-section-heading'))
			.setHeading();
		renderSnapshotSourceSettings(ctx, containerEl);

		if (isDesktop()) {
			renderObsSettings(ctx, containerEl);
		}
	}

export function renderMobileFloatingStatsSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.mobile-floating-stats-title')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.show-floating-stats'))
			.setDesc(t('setting.show-floating-stats-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.showMobileFloatingStats)
				.onChange(async (value) => {
					ctx.plugin.settings.showMobileFloatingStats = value;
					await ctx.plugin.saveSettings();
					if (value) {
						if (!ctx.plugin.mobileFloatingStats) {
							ctx.plugin.mobileFloatingStats = new MobileFloatingStats(ctx.app, ctx.plugin);
						}
						ctx.plugin.mobileFloatingStats.load();
						ctx.plugin.mobileFloatingStats.update();
					} else {
						ctx.plugin.mobileFloatingStats?.unload();
					}
					ctx.renderActiveTabContent();
				}));

		if (ctx.plugin.settings.showMobileFloatingStats) {
			const currentFloatingItems = ctx.plugin.settings.mobileFloatingStatsItems !== undefined
				? ctx.plugin.settings.mobileFloatingStatsItems
				: ctx.plugin.settings.immersive.mobileDashboardItems;
			const initialSelected = sanitizeMobileDashboardItems(currentFloatingItems);

			const bindFloatingToggle = (labelKey: string, key: MobileDashboardStatKey) => {
				new Setting(containerEl)
					.setName(t(labelKey))
					.addToggle(toggle => toggle
						.setValue(initialSelected.includes(key))
						.onChange(async (value) => {
							const base = ctx.plugin.settings.mobileFloatingStatsItems !== undefined
								? ctx.plugin.settings.mobileFloatingStatsItems
								: ctx.plugin.settings.immersive.mobileDashboardItems;
							ctx.plugin.settings.mobileFloatingStatsItems = toggleMobileDashboardItem(base, key, value);
							await ctx.plugin.saveSettings();
							ctx.plugin.mobileFloatingStats?.update?.();
						}));
			};

			bindFloatingToggle('setting.show-total-time', 'totalTime');
			bindFloatingToggle('setting.show-focus-time', 'focusTime');
			bindFloatingToggle('setting.show-slack-time', 'slackTime');
			bindFloatingToggle('setting.show-chapter-progress', 'chapterProgress');
			bindFloatingToggle('setting.show-daily-progress', 'dailyProgress');
			bindFloatingToggle('setting.show-task-progress', 'taskProgress');
			bindFloatingToggle('setting.show-session-words', 'sessionWords');
			bindFloatingToggle('setting.show-session-speed', 'sessionSpeed');
			bindFloatingToggle('setting.show-current-time', 'currentTime');
		}
	}

function ensureSnapshotSettings(ctx: SettingsTabContext) {
		if (!ctx.plugin.settings.snapshot) {
			ctx.plugin.settings.snapshot = {
				provider: 'file-recovery',
				fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
				cloudS3: { ...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS }
			};
		}
		if (!ctx.plugin.settings.snapshot.fastNoteSync) {
			ctx.plugin.settings.snapshot.fastNoteSync = { serverUrl: '', vaultName: '', apiToken: '' };
		}
		if (!ctx.plugin.settings.snapshot.cloudS3) {
			ctx.plugin.settings.snapshot.cloudS3 = { ...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS };
		} else {
			ctx.plugin.settings.snapshot.cloudS3 = {
				...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
				...ctx.plugin.settings.snapshot.cloudS3
			};
		}
		return ctx.plugin.settings.snapshot;
	}

function renderSnapshotSourceSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		const snapshotSettings = ensureSnapshotSettings(ctx);
		const clearCloudCache = () => {
			const nativeService = ctx.plugin.services?.getOptional?.('NativeSnapshotService') ?? ctx.plugin.nativeSnapshotService;
			nativeService?.clearCloudCache?.();
		};

		new Setting(containerEl)
			.setName(t('setting.snapshot-provider'))
			.setDesc(t('setting.snapshot-provider-desc'))
			.addDropdown(dropdown => dropdown
				.addOption('file-recovery', t('setting.snapshot-provider-local'))
				.addOption('cloud-s3', t('setting.snapshot-provider-cloud-s3'))
				.addOption('fast-note-sync', t('setting.snapshot-provider-fast-note-sync'))
				.setValue(snapshotSettings.provider)
				.onChange(async (value) => {
					if (value === 'fast-note-sync') {
						snapshotSettings.provider = 'fast-note-sync';
					} else if (value === 'cloud-s3') {
						snapshotSettings.provider = 'cloud-s3';
						const cloudS3 = snapshotSettings.cloudS3;
						const credentialStore = ctx.plugin.services?.getOptional?.('LocalCredentialStore');
						const hasCustomS3Config = Boolean(
							cloudS3?.endpoint?.trim() ||
							cloudS3?.bucket?.trim() ||
							credentialStore?.getCloudS3Credentials().accessKeyId
						);
						if (cloudS3 && !hasCustomS3Config) {
							cloudS3.mode = 'official';
						}
					} else {
						snapshotSettings.provider = 'file-recovery';
					}
					clearCloudCache();
					await ctx.plugin.saveSettings();
					ctx.renderActiveTabContent();
				}));

		if (snapshotSettings.provider === 'file-recovery') {
			renderLocalFileRecoveryStatus(ctx, containerEl);
			return;
		}

		if (snapshotSettings.provider === 'cloud-s3') {
			renderCloudS3SnapshotSettings(containerEl, {
				app: ctx.app,
				snapshotSettings,
				credentialStore: ctx.plugin.services?.getOptional?.('LocalCredentialStore'),
				cloudSnapshotService: ctx.plugin.services?.getOptional?.('CloudSnapshotService'),
				cloudDataBackupService: ctx.plugin.services?.getOptional?.('CloudDataBackupService'),
				cloudChapterRelayService: ctx.plugin.services?.getOptional?.('CloudChapterRelayService'),
				cloudDataSyncService: ctx.plugin.services?.getOptional?.('CloudDataSyncService'),
				getEligibleChapterFiles: () => ctx.app.vault
					.getMarkdownFiles()
					.filter(file => ctx.plugin.cacheManager.isEligibleForChapterList(file)),
				clearCloudCache,
				saveSettings: () => ctx.plugin.saveSettings(),
				rerender: () => ctx.renderActiveTabContent(),
			});
			return;
		}

		if (snapshotSettings.provider !== 'fast-note-sync') {
			return;
		}

		new Setting(containerEl)
			.setName(t('setting.snapshot-fns-server-url'))
			.addText(text => text
				.setPlaceholder(t('setting.snapshot-fns-server-url-placeholder'))
				.setValue(snapshotSettings.fastNoteSync.serverUrl)
				.onChange(async (value) => {
					snapshotSettings.fastNoteSync.serverUrl = value.trim();
					clearCloudCache();
					await ctx.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName(t('setting.snapshot-fns-vault'))
			.addText(text => text
				.setPlaceholder(t('setting.snapshot-fns-vault-placeholder'))
				.setValue(snapshotSettings.fastNoteSync.vaultName)
				.onChange(async (value) => {
					snapshotSettings.fastNoteSync.vaultName = value.trim();
					clearCloudCache();
					await ctx.plugin.saveSettings();
				}));

		const fnsCredentialStore = ctx.plugin.services?.getOptional?.('LocalCredentialStore');
		new Setting(containerEl)
			.setName(t('setting.snapshot-fns-token'))
			.setDesc(t('setting.snapshot-fns-token-desc'))
			.addText(text => {
				text.inputEl.type = 'password';
				const currentToken = fnsCredentialStore?.getFastNoteSyncApiToken() || snapshotSettings.fastNoteSync.apiToken;
				text.setPlaceholder(t('setting.snapshot-fns-token-placeholder'))
					.setValue(currentToken)
					.onChange(async (value) => {
						const trimmed = value.trim();
						if (fnsCredentialStore) {
							fnsCredentialStore.saveFastNoteSyncApiToken(trimmed);
							snapshotSettings.fastNoteSync.apiToken = '';
						} else {
							snapshotSettings.fastNoteSync.apiToken = trimmed;
						}
						clearCloudCache();
						await ctx.plugin.saveSettings();
					});
			});

		const actionSetting = new Setting(containerEl)
			.setName(t('setting.snapshot-fns-actions'));

		const statusEl = actionSetting.descEl.createDiv({ cls: 'wn-snapshot-fns-status' });
		const setInlineStatus = (message: string, isError: boolean) => {
			statusEl.setText(message);
			statusEl.toggleClass('mod-warning', isError);
		};

		actionSetting
			.addButton(button => button
				.setButtonText(t('setting.snapshot-fns-detect-btn'))
				.onClick(async () => {
					const detected = detectInstalledFastNoteSyncConfig(ctx.app);
					if (!detected) {
						const msg = t('notice.snapshot-fns-not-found');
						setInlineStatus(msg, true);
						showImportantNotice(msg);
						return;
					}
					if (detected.serverUrl) snapshotSettings.fastNoteSync.serverUrl = detected.serverUrl;
					if (detected.vaultName) snapshotSettings.fastNoteSync.vaultName = detected.vaultName;
					if (detected.apiToken) {
						if (fnsCredentialStore) {
							fnsCredentialStore.saveFastNoteSyncApiToken(detected.apiToken);
							snapshotSettings.fastNoteSync.apiToken = '';
						} else {
							snapshotSettings.fastNoteSync.apiToken = detected.apiToken;
						}
					}
					clearCloudCache();
					await ctx.plugin.saveSettings();
					showImportantNotice(t('notice.snapshot-fns-detected'));
					ctx.renderActiveTabContent();
				}))
			.addButton(button => button
				.setButtonText(t('setting.snapshot-fns-test-btn'))
				.onClick(async () => {
					const nativeService = ctx.plugin.services?.getOptional?.('NativeSnapshotService') ?? ctx.plugin.nativeSnapshotService;
					if (!nativeService?.testCloudConnection) {
						const msg = t('notice.snapshot-fns-test-failed', { error: 'Service unavailable' });
						setInlineStatus(msg, true);
						showImportantNotice(msg);
						return;
					}
					button.setDisabled(true);
					try {
						const result = await nativeService.testCloudConnection(snapshotSettings.fastNoteSync);
						if (result.ok) {
							const msg = t('notice.snapshot-fns-test-success');
							setInlineStatus(msg, false);
							showImportantNotice(msg);
						} else {
							const msg = t('notice.snapshot-fns-test-failed', { error: result.error ?? 'Unknown error' });
							setInlineStatus(msg, true);
							showImportantNotice(msg);
						}
					} finally {
						button.setDisabled(false);
					}
				}));
	}

function renderLocalFileRecoveryStatus(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		const nativeService = ctx.plugin.services?.getOptional?.('NativeSnapshotService') ?? ctx.plugin.nativeSnapshotService;
		const status = nativeService?.checkLocalFileRecoveryStatus?.();
		if (!status) return;

		const stateMap = {
			available: {
				cls: 'is-ready',
				badgeKey: 'setting.snapshot-local-badge-ready',
				textKey: 'setting.snapshot-local-status-ready',
				targetTab: 'file-recovery' as const,
				btnKey: 'setting.snapshot-local-open-settings-btn',
				cta: false,
			},
			disabled: {
				cls: 'is-disabled',
				badgeKey: 'setting.snapshot-local-badge-disabled',
				textKey: 'setting.snapshot-local-status-disabled',
				targetTab: 'core-plugins' as const,
				btnKey: 'setting.snapshot-local-enable-core-btn',
				cta: true,
			},
			'not-ready': {
				cls: 'is-not-ready',
				badgeKey: 'setting.snapshot-local-badge-not-ready',
				textKey: 'setting.snapshot-local-status-not-ready',
				targetTab: 'file-recovery' as const,
				btnKey: 'setting.snapshot-local-open-settings-btn',
				cta: false,
			},
			unsupported: {
				cls: 'is-unsupported',
				badgeKey: 'setting.snapshot-local-badge-unsupported',
				textKey: 'setting.snapshot-local-status-unsupported',
				targetTab: null,
				btnKey: null,
				cta: false,
			},
		};

		const meta = status.status === 'not-configured'
			? stateMap.unsupported
			: stateMap[status.status];
		const cardEl = containerEl.createDiv({ cls: `wn-local-snapshot-card ${meta.cls}` });
		const infoEl = cardEl.createDiv({ cls: 'wn-local-snapshot-info' });
		const headEl = infoEl.createDiv({ cls: 'wn-local-snapshot-head' });
		headEl.createSpan({ cls: 'wn-local-snapshot-badge', text: t(meta.badgeKey) });
		headEl.createSpan({ cls: 'wn-local-snapshot-text', text: t(meta.textKey) });

		if (status.status === 'available') {
			const opts = getFileRecoveryDisplayOptions(ctx.app);
			if (opts?.intervalMinutes !== undefined && opts.historyDays !== undefined) {
				infoEl.createDiv({
					cls: 'wn-local-snapshot-meta',
					text: t('setting.snapshot-local-options-summary', {
						interval: String(opts.intervalMinutes),
						days: String(opts.historyDays),
					}),
				});
			}
		}

		if (meta.targetTab && meta.btnKey) {
			const targetTab = meta.targetTab;
			const actionsEl = cardEl.createDiv({ cls: 'wn-local-snapshot-actions' });
			const btn = actionsEl.createEl('button', {
				type: 'button',
				text: t(meta.btnKey),
				...(meta.cta ? { cls: 'mod-cta' } : {}),
			});
			btn.addEventListener('click', () => {
				if (!openObsidianSettingsTab(ctx.app, targetTab)) {
					showPluginNotice(t('notice.snapshot-local-open-settings-fallback'));
				}
			});
		}
	}

function exportHistoryData(ctx: SettingsTabContext, ownerDocument: Document): void {
		try {
			const content = ctx.plugin.historyManager.createHistoryBackup();
			const blob = new Blob([content], { type: 'application/json' });
			const objectUrl = URL.createObjectURL(blob);
			const anchor = ownerDocument.body.createEl('a');
			anchor.href = objectUrl;
			anchor.download = `webnovel-assistant-history-${new Date().toISOString().slice(0, 10)}.json`;
			anchor.click();
			anchor.remove();
			ownerDocument.win.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
			showPluginNotice(t('notice.history-export-success'));
		} catch (error) {
			Logger.error('[SettingsTab] 导出历史数据失败:', error);
			showWarningNotice(t('notice.history-export-failed'));
		}
	}

function openHistoryRestorePicker(ctx: SettingsTabContext, ownerDocument: Document): void {
		const input = ownerDocument.body.createEl('input');
		input.type = 'file';
		input.accept = '.json,application/json';
		input.hidden = true;
		input.addEventListener('change', () => {
			const file = input.files?.[0];
			input.remove();
			if (!file) return;
			void file.text().then(content => {
				new HistoryRestoreConfirmModal(ctx.app, async () => {
					const count = await ctx.plugin.historyManager.restoreHistoryBackup(content);
					ctx.plugin.refreshStatusViews(true);
					showPluginNotice(t('notice.history-restore-success', { count: String(count) }));
				}).open();
			}).catch(error => {
				Logger.error('[SettingsTab] 读取历史数据备份失败:', error);
				showWarningNotice(t('notice.history-restore-failed'));
			});
		}, { once: true });
		input.addEventListener('cancel', () => input.remove(), { once: true });
		input.click();
	}

function renderObsSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.obs-overlay')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.enable-obs-overlay'))
			.setDesc(t('setting.enable-obs-overlay-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.obs.enableObs)
				.onChange(async (value) => {
					ctx.plugin.settings.obs.enableObs = value;
					await ctx.plugin.saveSettings();
					if (value) {
						if (ctx.plugin.obsServer) {
							await ctx.plugin.obsServer.stop();
						}
						ctx.plugin.obsServer = new ObsOverlayServer(ctx.plugin, ctx.plugin.settings.obs.obsPort);
						ctx.plugin.obsServer.start();
					} else {
						await ctx.plugin.obsServer?.stop();
						ctx.plugin.obsServer = null;
					}
					ctx.renderActiveTabContent();
				}));

		if (ctx.plugin.settings.obs.enableObs) {
			new Setting(containerEl)
				.setName(t('setting.overlay-port'))
				.setDesc(t('setting.overlay-port-desc'))
				.addText(text => text
					.setValue(ctx.plugin.settings.obs.obsPort.toString())
					.onChange(async (value) => {
						const parsed = parseInt(value, 10);
						if (parsed >= VALIDATION_RULES.PORT_RANGE.min &&
							parsed <= VALIDATION_RULES.PORT_RANGE.max) {
							ctx.plugin.settings.obs.obsPort = parsed;
							await ctx.plugin.saveSettings();

							if (ctx.plugin.settings.obs.enableObs && ctx.plugin.obsServer) {
								await ctx.plugin.obsServer.stop();
								ctx.plugin.obsServer = new ObsOverlayServer(ctx.plugin, ctx.plugin.settings.obs.obsPort);
								ctx.plugin.obsServer.start();
								showPluginNotice(t('notice.obs-overlay-restarted', { port: String(parsed) }));
							}
						} else if (!isNaN(parsed)) {
							showWarningNotice(t('notice.port-range-invalid', { min: String(VALIDATION_RULES.PORT_RANGE.min), max: String(VALIDATION_RULES.PORT_RANGE.max) }));
						}
					}));

			new Setting(containerEl)
				.setName(t('setting.overlay-opacity'))
				.addSlider(slider => slider
					.setLimits(0, 1, 0.05)
					.setValue(ctx.plugin.settings.obs.obsOverlayOpacity ?? 0.85)
					.then(attachLegacySliderValue)
					.onChange(async (value) => {
						ctx.plugin.settings.obs.obsOverlayOpacity = value;
						await ctx.plugin.saveSettings();
					}));

			new Setting(containerEl)
				.setName(t('setting.custom-css'))
				.addTextArea(text => {
					text.setPlaceholder(t('common.custom-css-placeholder'))
						.setValue(ctx.plugin.settings.obs.obsCustomCss)
						.onChange(async (value) => {
							ctx.plugin.settings.obs.obsCustomCss = value;
							await ctx.plugin.saveSettings();
						});
					text.inputEl.addClass('webnovel-obs-css-input');
					return text;
				});

			new Setting(containerEl)
				.setName(t('setting.overlay-theme'))
				.addDropdown(dropdown => {
					dropdown.addOption('dark', t('setting.theme-dark'));
					dropdown.addOption('light', t('setting.theme-light'));
					ctx.plugin.settings.noteThemes.forEach((_theme: ThemeScheme, index: number) => {
						dropdown.addOption(`note-${index}`, t('setting.theme-note-preset', { index: String(index + 1) }));
					});
					dropdown.setValue(ctx.plugin.settings.obs.obsOverlayTheme);
					dropdown.onChange(async (value) => {
						ctx.plugin.settings.obs.obsOverlayTheme = value;
						await ctx.plugin.saveSettings();
					});
				});

			new Setting(containerEl)
				.setName(t('obs.total-time'))
				.addToggle(toggle => toggle.setValue(ctx.plugin.settings.obs.obsShowTotalTime).onChange(async (v) => {
					ctx.plugin.settings.obs.obsShowTotalTime = v;
					await ctx.plugin.saveSettings();
				}));

			new Setting(containerEl)
				.setName(t('obs.focus-time'))
				.addToggle(toggle => toggle.setValue(ctx.plugin.settings.obs.obsShowFocusTime).onChange(async (v) => {
					ctx.plugin.settings.obs.obsShowFocusTime = v;
					await ctx.plugin.saveSettings();
				}));

			new Setting(containerEl)
				.setName(t('obs.slack-time'))
				.addToggle(toggle => toggle.setValue(ctx.plugin.settings.obs.obsShowSlackTime).onChange(async (v) => {
					ctx.plugin.settings.obs.obsShowSlackTime = v;
					await ctx.plugin.saveSettings();
				}));

			new Setting(containerEl)
				.setName(t('obs.daily-goal'))
				.addToggle(toggle => toggle.setValue(ctx.plugin.settings.obs.obsShowDailyGoal ?? true).onChange(async (v) => {
					ctx.plugin.settings.obs.obsShowDailyGoal = v;
					await ctx.plugin.saveSettings();
				}));

			new Setting(containerEl)
				.setName(t('obs.chapter-goal'))
				.addToggle(toggle => toggle.setValue(ctx.plugin.settings.obs.obsShowTodayWords).onChange(async (v) => {
					ctx.plugin.settings.obs.obsShowTodayWords = v;
					await ctx.plugin.saveSettings();
				}));

			new Setting(containerEl)
				.setName(t('obs.session-words'))
				.addToggle(toggle => toggle.setValue(ctx.plugin.settings.obs.obsShowSessionWords).onChange(async (v) => {
					ctx.plugin.settings.obs.obsShowSessionWords = v;
					await ctx.plugin.saveSettings();
				}));

			new Setting(containerEl)
				.setName(t('obs.session-speed'))
				.addToggle(toggle => toggle.setValue(ctx.plugin.settings.obs.obsShowSessionSpeed ?? false).onChange(async (v) => {
					ctx.plugin.settings.obs.obsShowSessionSpeed = v;
					await ctx.plugin.saveSettings();
				}));

			new Setting(containerEl)
				.setName(t('setting.copy-obs-url'))
				.setDesc(t('setting.copy-obs-url-desc'))
				.addButton(btn => btn
					.setButtonText(t('setting.btn-copy-url'))
					.onClick(() => {
						const url = `http://127.0.0.1:${ctx.plugin.settings.obs.obsPort}/`;
						void navigator.clipboard.writeText(url);
						showPluginNotice(t('notice.obs-url-copied', { url }));
					}));
		}
	}

	// ── 排版设置 ──
