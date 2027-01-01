import type { App, TFile } from 'obsidian';
import { Platform, Setting } from 'obsidian';
import {
	DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
	type CloudConfigBundlePayload,
	type CloudOrphanScanResult,
	type CloudS3ProviderPreset,
	type CloudS3SnapshotSettings,
	type CloudStorageMode,
	type OfficialCloudAccountStatus,
	type OfficialCloudAccountStatusDto,
} from '../../types/cloudSnapshot';
import type { SnapshotSettings } from '../../types/settings';
import type { LocalCredentialStore } from '../../services/cloud/LocalCredentialStore';
import type { CloudSnapshotService } from '../../services/cloud/CloudSnapshotService';
import type { CloudDataBackupService } from '../../services/cloud/CloudDataBackupService';
import type { CloudChapterRelayService } from '../../services/cloud/CloudChapterRelayService';
import type { CloudDataSyncService } from '../../services/cloud/CloudDataSyncService';
import {
	OfficialCloudError,
	OfficialCloudStorageAdapter,
	getOfficialCloudUrls,
	normalizeOfficialVaultPrefix,
} from '../../services/cloud/OfficialCloudStorageAdapter';
import { showImportantNotice } from '../../services/PluginNoticeService';
import { getDestructiveButtonClass } from '../../utils/ui';
import { CloudConfigBundleModal } from './CloudConfigBundleModal';
import { CloudBackupRestoreModal } from './CloudBackupRestoreModal';
import { CloudLatestChapterSyncModal } from './CloudLatestChapterSyncModal';
import { CloudDataSyncModal } from './CloudDataSyncModal';
import { getLocale, t } from '../../i18n';

export interface CloudS3SettingsRenderContext {
	app: App;
	snapshotSettings: SnapshotSettings;
	credentialStore?: LocalCredentialStore;
	cloudSnapshotService?: CloudSnapshotService;
	cloudDataBackupService?: CloudDataBackupService;
	cloudChapterRelayService?: CloudChapterRelayService;
	cloudDataSyncService?: CloudDataSyncService;
	getEligibleChapterFiles?: () => TFile[];
	clearCloudCache: () => void;
	saveSettings: () => Promise<void>;
	rerender: () => void;
}

let selectedOfficialLoginMethod: 'connect-code' | 'email-otp' = 'connect-code';
let retentionPushTimer: number | null = null;
let lastPolicyRefreshTarget = '';
let lastPolicyRefreshAt = 0;
const POLICY_REFRESH_COOLDOWN_MS = 3_000;

function parseNonNegativeInt(raw: string, fallback: number, max = 100_000): number {
	const parsed = Number.parseInt(raw.trim(), 10);
	if (!Number.isFinite(parsed) || parsed < 0) return fallback;
	return Math.min(parsed, max);
}

function getEndpointPlaceholder(preset: CloudS3ProviderPreset): string {
	if (preset === 'aliyun-oss') return 'https://oss-cn-hangzhou.aliyuncs.com';
	if (preset === 'cloudflare-r2') return 'https://<AccountID>.r2.cloudflarestorage.com';
	return 'https://s3.example.com';
}

function ensureCloudS3(snapshotSettings: SnapshotSettings): CloudS3SnapshotSettings {
	if (!snapshotSettings.cloudS3) {
		snapshotSettings.cloudS3 = { ...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS };
	} else {
		snapshotSettings.cloudS3 = {
			...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
			...snapshotSettings.cloudS3,
		};
	}
	return snapshotSettings.cloudS3;
}

function formatBytesMb(bytes: number): string {
	const mb = Math.max(0, bytes) / (1024 * 1024);
	return mb >= 100 ? `${mb.toFixed(0)} MB` : `${mb.toFixed(1)} MB`;
}

function formatDateYmd(ts: number): string {
	if (!ts || !Number.isFinite(ts)) return '-';
	const d = new Date(ts);
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, '0');
	const day = String(d.getDate()).padStart(2, '0');
	return `${y}-${m}-${day}`;
}

function getClientDeviceName(app: App): string {
	const os = Platform.isMacOS
		? 'macOS'
		: Platform.isWin
			? 'Windows'
			: Platform.isLinux
				? 'Linux'
				: Platform.isIosApp
					? 'iOS'
					: Platform.isAndroidApp
						? 'Android'
						: '';
	const kind = Platform.isMobile ? 'Obsidian Mobile' : 'Obsidian Desktop';
	const vaultName = typeof app.vault?.getName === 'function' ? app.vault.getName().trim() : '';
	const base = os ? `${kind} (${os})` : kind;
	return (vaultName ? `${base} - ${vaultName}` : base).slice(0, 120);
}

function getOfficialStatusLabel(status: OfficialCloudAccountStatus): string {
	switch (status) {
		case 'trial':
			return t('setting.cloud-official-status-trial');
		case 'active':
			return t('setting.cloud-official-status-active');
		case 'grace':
			return t('setting.cloud-official-status-grace');
		case 'expired':
		default:
			return t('setting.cloud-official-status-expired');
	}
}

export function formatOfficialCloudPlanName(
	plan: string | null | undefined,
	planLabel?: { zh?: string; en?: string } | null
): string {
	const apiLocale: 'zh' | 'en' = getLocale().toLowerCase().startsWith('zh') ? 'zh' : 'en';
	const serverLabel = typeof planLabel?.[apiLocale] === 'string' ? planLabel[apiLocale].trim() : '';
	if (serverLabel) return serverLabel;

	const raw = (plan ?? '').trim();
	if (!raw) return '';
	switch (raw.toLowerCase()) {
		case 'trial':
			return t('setting.cloud-official-plan-trial');
		case 'wna_pro_1y':
			return t('setting.cloud-official-plan-wna-pro-1y');
		case 'wna_gift_1m':
			return t('setting.cloud-official-plan-wna-gift-1m');
		default:
			return raw;
	}
}

function formatOfficialCloudErrorCode(code: string | undefined, fallback: string): string {
	switch (code) {
		case 'TOKEN_EXPIRED':
		case 'UNAUTHORIZED':
			return t('notice.cloud-official-err-unauthorized');
		case 'PLAN_EXPIRED_GRACE':
			return t('notice.cloud-official-err-grace');
		case 'PLAN_EXPIRED_HARD':
			return t('notice.cloud-official-err-expired');
		case 'OBJECT_TOO_LARGE':
			return t('notice.cloud-official-err-too-large');
		case 'QUOTA_EXCEEDED':
			return t('notice.cloud-official-err-quota');
		case 'RATE_LIMITED':
			return t('notice.cloud-official-err-rate-limit');
		case 'STORAGE_NOT_CONFIGURED':
			return t('notice.cloud-official-err-not-configured');
		case 'INVALID_OTP':
			return t('notice.cloud-official-err-invalid-otp');
		case 'INVALID_CONNECT_CODE':
			return t('notice.cloud-official-err-invalid-connect-code');
		case 'DEVICE_LIMIT_REACHED':
			return t('notice.cloud-official-err-device-limit');
		default:
			return fallback;
	}
}

function formatOfficialCloudError(err: unknown): string {
	if (err instanceof OfficialCloudError) {
		return formatOfficialCloudErrorCode(err.code, err.message);
	}
	return err instanceof Error ? err.message : String(err);
}

function createExternalLink(parent: HTMLElement, href: string, text: string): HTMLAnchorElement {
	return parent.createEl('a', {
		href,
		text,
		attr: {
			target: '_blank',
			rel: 'noopener noreferrer',
		},
	});
}

function resolveOfficialClient(
	ctx: CloudS3SettingsRenderContext,
	cloud: CloudS3SnapshotSettings
): OfficialCloudStorageAdapter | null {
	if (ctx.cloudSnapshotService) {
		return ctx.cloudSnapshotService.getOfficialClient();
	}
	if (!ctx.credentialStore) return null;
	return new OfficialCloudStorageAdapter({
		apiBaseUrl: cloud.officialApiBaseUrl,
		prefix: cloud.prefix,
		credentialStore: ctx.credentialStore,
	});
}

export function resolveOfficialDisplayName(
	status: OfficialCloudAccountStatusDto | null | undefined,
	creds: { nickname?: string; email?: string } | undefined
): string {
	const nickname = status?.nickname?.trim() || creds?.nickname?.trim() || '';
	const email = status?.email?.trim() || creds?.email?.trim() || '';
	if (nickname && email && nickname.toLowerCase() !== email.toLowerCase()) {
		return `${nickname} (${email})`;
	}
	return nickname || email || t('setting.cloud-official-account-fallback');
}

function renderOfficialCloudSection(
	containerEl: HTMLElement,
	cloud: CloudS3SnapshotSettings,
	ctx: CloudS3SettingsRenderContext
): void {
	const locale = getLocale();
	const apiLocale: 'zh' | 'en' = locale.toLowerCase().startsWith('zh') ? 'zh' : 'en';
	const urls = getOfficialCloudUrls(locale);
	const officialCreds = ctx.credentialStore?.getOfficialCloudCredentials();
	const isLoggedIn = Boolean(officialCreds?.accessToken && officialCreds?.refreshToken);
	const officialClient = resolveOfficialClient(ctx, cloud);

	if (!isLoggedIn) {
		const introSetting = new Setting(containerEl)
			.setName(t('setting.cloud-official-intro-title'))
			.setDesc(t('setting.cloud-official-intro-desc'));
		const introLinks = introSetting.descEl.createDiv({ cls: 'wn-cloud-official-links' });
		createExternalLink(introLinks, urls.intro, t('setting.cloud-official-link-intro'));
		createExternalLink(introLinks, urls.privacy, t('setting.cloud-official-link-privacy'));
		createExternalLink(introLinks, urls.account, t('setting.cloud-official-link-account'));

		new Setting(containerEl)
			.setName(t('setting.cloud-official-login-method'))
			.setDesc(t('setting.cloud-official-login-method-desc'))
			.addDropdown(dropdown => dropdown
				.addOption('connect-code', t('setting.cloud-official-connect-code'))
				.addOption('email-otp', t('setting.cloud-official-email'))
				.setValue(selectedOfficialLoginMethod)
				.onChange(value => {
					selectedOfficialLoginMethod = value === 'email-otp' ? 'email-otp' : 'connect-code';
					renderLoginForm();
				}));

		const loginFormEl = containerEl.createDiv();
		const renderLoginForm = () => {
			loginFormEl.empty();

			if (selectedOfficialLoginMethod === 'connect-code') {
				let connectCodeValue = '';
				new Setting(loginFormEl)
					.setName(t('setting.cloud-official-connect-code'))
					.setDesc(t('setting.cloud-official-connect-code-desc'))
					.addText(text => text
						.setPlaceholder(t('setting.cloud-official-connect-code-placeholder'))
						.onChange(value => {
							connectCodeValue = value.trim();
						}))
					.addButton(button => button
						.setButtonText(t('setting.cloud-official-login-btn'))
						.onClick(async () => {
							if (!officialClient || !connectCodeValue) {
								setAuthFeedback(t('notice.cloud-official-err-invalid-connect-code'), true);
								return;
							}
							button.setDisabled(true);
							try {
								await officialClient.exchangeLogin({
									code: connectCodeValue,
									deviceName: getClientDeviceName(ctx.app),
								});
								ctx.clearCloudCache();
								showImportantNotice(t('notice.cloud-official-login-success'));
								ctx.rerender();
							} catch (err) {
								const msg = formatOfficialCloudError(err);
								setAuthFeedback(msg, true);
								showImportantNotice(msg);
							} finally {
								button.setDisabled(false);
							}
						}));
			} else {
				let emailValue = '';
				let otpValue = '';
				new Setting(loginFormEl)
					.setName(t('setting.cloud-official-email'))
					.setDesc(t('setting.cloud-official-email-desc'))
					.addText(text => text
						.setPlaceholder(t('setting.cloud-official-email-placeholder'))
						.onChange(value => {
							emailValue = value.trim();
						}))
					.addButton(button => button
						.setButtonText(t('setting.cloud-official-send-otp-btn'))
						.onClick(async () => {
							if (!officialClient || !emailValue || !emailValue.includes('@')) {
								setAuthFeedback(t('notice.cloud-official-err-invalid-email'), true);
								return;
							}
							button.setDisabled(true);
							try {
								await officialClient.requestEmailOtp(emailValue, apiLocale);
								const msg = t('notice.cloud-official-otp-sent');
								setAuthFeedback(msg, false);
								showImportantNotice(msg);
							} catch (err) {
								const msg = formatOfficialCloudError(err);
								setAuthFeedback(msg, true);
								showImportantNotice(msg);
							} finally {
								button.setDisabled(false);
							}
						}));

				new Setting(loginFormEl)
					.setName(t('setting.cloud-official-otp'))
					.addText(text => text
						.setPlaceholder(t('setting.cloud-official-otp-placeholder'))
						.onChange(value => {
							otpValue = value.trim();
						}))
					.addButton(button => button
						.setButtonText(t('setting.cloud-official-login-btn'))
						.onClick(async () => {
							if (!officialClient || !emailValue || !otpValue) {
								setAuthFeedback(t('notice.cloud-official-err-invalid-otp'), true);
								return;
							}
							button.setDisabled(true);
							try {
								await officialClient.exchangeLogin({
									email: emailValue,
									code: otpValue,
									deviceName: getClientDeviceName(ctx.app),
								});
								ctx.clearCloudCache();
								showImportantNotice(t('notice.cloud-official-login-success'));
								ctx.rerender();
							} catch (err) {
								const msg = formatOfficialCloudError(err);
								setAuthFeedback(msg, true);
								showImportantNotice(msg);
							} finally {
								button.setDisabled(false);
							}
						}));
			}

			const authFeedbackEl = loginFormEl.createDiv({ cls: 'wn-cloud-inline-status' });
			setAuthFeedback = (message: string, isError: boolean) => {
				authFeedbackEl.setText(message);
				authFeedbackEl.toggleClass('mod-warning', isError);
			};
		};

		let setAuthFeedback: (message: string, isError: boolean) => void = () => undefined;
		renderLoginForm();
	} else {
		const cached = ctx.cloudSnapshotService?.getCachedOfficialStatus();
		const cardEl = containerEl.createDiv({ cls: 'wn-cloud-official-card' });
		const headerEl = cardEl.createDiv({ cls: 'wn-cloud-official-card-header' });
		const identityEl = headerEl.createDiv({
			cls: 'wn-cloud-official-identity',
			text: resolveOfficialDisplayName(cached, officialCreds),
		});
		const badgeEl = headerEl.createSpan({
			cls: 'wn-cloud-status-badge',
			text: t('setting.cloud-official-status-loading'),
		});

		const planEl = cardEl.createDiv({ cls: 'wn-cloud-plan-meta' });
		const quotaMetaEl = cardEl.createDiv({
			cls: 'wn-cloud-quota-meta',
			text: t('setting.cloud-official-status-loading'),
		});
		const quotaTrackEl = cardEl.createDiv({ cls: 'wn-cloud-quota-track' });
		const quotaFillEl = quotaTrackEl.createDiv({ cls: 'wn-cloud-quota-fill' });
		const graceNoteEl = cardEl.createDiv({ cls: 'wn-cloud-grace-note' });
		const cardStatusEl = cardEl.createDiv({ cls: 'wn-cloud-inline-status' });

		const footerEl = cardEl.createDiv({ cls: 'wn-cloud-official-card-footer' });
		const linksEl = footerEl.createDiv({ cls: 'wn-cloud-official-links' });
		createExternalLink(linksEl, urls.account, t('setting.cloud-official-link-account'));
		createExternalLink(linksEl, urls.privacy, t('setting.cloud-official-link-privacy'));

		const actionsEl = footerEl.createDiv({ cls: 'wn-cloud-official-links' });
		const refreshBtn = actionsEl.createEl('button', {
			text: t('setting.cloud-official-refresh-btn'),
		});
		const logoutBtn = actionsEl.createEl('button', {
			text: t('setting.cloud-official-logout-btn'),
		});

		const applyStatus = (status: OfficialCloudAccountStatusDto) => {
			identityEl.setText(
				resolveOfficialDisplayName(status, ctx.credentialStore?.getOfficialCloudCredentials())
			);
			cardEl.removeClass('is-trial', 'is-active', 'is-grace', 'is-expired');
			cardEl.addClass(`is-${status.status}`);
			badgeEl.setText(getOfficialStatusLabel(status.status));
			planEl.setText(formatOfficialCloudPlanName(status.plan, status.planLabel));

			const quota = Math.max(0, status.quotaBytes);
			const used = Math.max(0, status.usedBytes);
			const pct = quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : 0;
			quotaFillEl.setCssProps({ '--wn-cloud-quota-pct': `${pct}%` });
			quotaMetaEl.setText(
				t('setting.cloud-official-quota-summary', {
					used: formatBytesMb(used),
					quota: formatBytesMb(quota),
					expires: formatDateYmd(status.expiresAt),
				})
			);

			if (status.status === 'grace') {
				graceNoteEl.setText(
					t('setting.cloud-official-grace-note', {
						graceUntil: formatDateYmd(status.graceUntil),
					})
				);
			} else if (status.status === 'expired') {
				graceNoteEl.setText(t('notice.cloud-official-err-expired'));
			} else {
				graceNoteEl.setText('');
			}
		};

		if (cached) {
			applyStatus(cached);
		} else {
			planEl.setText('');
			quotaFillEl.setCssProps({ '--wn-cloud-quota-pct': '0%' });
			graceNoteEl.setText('');
		}

		const refreshStatus = async (notifyOnSuccess: boolean) => {
			if (!officialClient) return;
			refreshBtn.disabled = true;
			try {
				const latest = await officialClient.getAccountStatus();
				if (!cardEl.isConnected) return;
				applyStatus(latest);
				cardStatusEl.setText('');
				cardStatusEl.removeClass('mod-warning');
				if (notifyOnSuccess) {
					showImportantNotice(t('notice.cloud-official-status-refreshed'));
				}
			} catch (err) {
				if (!cardEl.isConnected) return;
				if (err instanceof OfficialCloudError && err.status === 401) {
					ctx.clearCloudCache();
					ctx.rerender();
					return;
				}
				const msg = formatOfficialCloudError(err);
				cardStatusEl.setText(msg);
				cardStatusEl.addClass('mod-warning');
			} finally {
				if (cardEl.isConnected) {
					refreshBtn.disabled = false;
				}
			}
		};

		refreshBtn.addEventListener('click', () => {
			void refreshStatus(true);
		});
		logoutBtn.addEventListener('click', () => {
			if (!officialClient) return;
			logoutBtn.disabled = true;
			void officialClient.logout().finally(() => {
				selectedOfficialLoginMethod = 'connect-code';
				ctx.clearCloudCache();
				showImportantNotice(t('notice.cloud-official-logout-success'));
				ctx.rerender();
			});
		});

		void refreshStatus(false);
	}

	const prefixSetting = new Setting(containerEl)
		.setName(t('setting.cloud-official-prefix'))
		.setDesc(t('setting.cloud-official-prefix-desc'));
	const prefixWarnEl = prefixSetting.descEl.createDiv({ cls: 'wn-cloud-inline-status mod-warning' });
	const initialPrefixCheck = normalizeOfficialVaultPrefix(cloud.prefix);
	prefixWarnEl.setText(initialPrefixCheck.ok ? '' : t('setting.cloud-official-prefix-invalid'));
	prefixSetting.addText(text => text
		.setPlaceholder('webnovel-assistant')
		.setValue(cloud.prefix)
		.onChange(async value => {
			const trimmed = value.trim();
			cloud.prefix = trimmed;
			const check = normalizeOfficialVaultPrefix(trimmed);
			prefixWarnEl.setText(check.ok ? '' : t('setting.cloud-official-prefix-invalid'));
			ctx.clearCloudCache();
			await ctx.saveSettings();
		}));
}

/**
 * 渲染融合在「快照源」下拉框下方的云端快照（官方云 / 自建 S3）与重要数据备份配置区
 */
export function renderCloudS3SnapshotSettings(
	containerEl: HTMLElement,
	ctx: CloudS3SettingsRenderContext
): void {
	const cloud = ensureCloudS3(ctx.snapshotSettings);
	const mode: CloudStorageMode = cloud.mode === 'official' ? 'official' : 'custom-s3';
	const creds = ctx.credentialStore?.getCloudS3Credentials() ?? {
		accessKeyId: '',
		secretAccessKey: '',
		encryptionPassphrase: '',
	};

	containerEl.createDiv({
		cls: 'wn-cloud-notice-banner',
		text: t('setting.cloud-s3-positioning-note'),
	});

	containerEl.createDiv({
		cls: 'wn-cloud-group-label',
		text: t('setting.cloud-group-connection'),
	});

	new Setting(containerEl)
		.setName(t('setting.cloud-mode'))
		.setDesc(t('setting.cloud-mode-desc'))
		.addDropdown(dropdown => dropdown
			.addOption('official', t('setting.cloud-mode-official'))
			.addOption('custom-s3', t('setting.cloud-mode-custom-s3'))
			.setValue(mode)
			.onChange(async value => {
				cloud.mode = value === 'official' ? 'official' : 'custom-s3';
				if (cloud.mode === 'official') {
					cloud.encryptEnabled = true;
					selectedOfficialLoginMethod = 'connect-code';
				}
				ctx.clearCloudCache();
				await ctx.saveSettings();
				ctx.rerender();
			}));

	if (mode === 'official') {
		renderOfficialCloudSection(containerEl, cloud, ctx);
	} else {
		// 1. 自建对象存储服务商预设与连接配置
		new Setting(containerEl)
			.setName(t('setting.cloud-s3-preset'))
			.setDesc(t('setting.cloud-s3-preset-desc'))
			.addDropdown(dropdown => dropdown
				.addOption('cloudflare-r2', t('setting.cloud-s3-preset-r2'))
				.addOption('aliyun-oss', t('setting.cloud-s3-preset-oss'))
				.addOption('custom-s3', t('setting.cloud-s3-preset-custom'))
				.setValue(cloud.preset)
				.onChange(async value => {
					const preset: CloudS3ProviderPreset =
						value === 'aliyun-oss' || value === 'custom-s3' ? value : 'cloudflare-r2';
					cloud.preset = preset;
					cloud.addressingStyle = preset === 'aliyun-oss' ? 'virtual-hosted' : 'path';
					ctx.clearCloudCache();
					await ctx.saveSettings();
					ctx.rerender();
				}));

		new Setting(containerEl)
			.setName(t('setting.cloud-s3-endpoint'))
			.setDesc(t('setting.cloud-s3-endpoint-desc'))
			.addText(text => text
				.setPlaceholder(getEndpointPlaceholder(cloud.preset))
				.setValue(cloud.endpoint)
				.onChange(async value => {
					cloud.endpoint = value.trim();
					ctx.clearCloudCache();
					await ctx.saveSettings();
				}));

		new Setting(containerEl)
			.setName(t('setting.cloud-s3-bucket'))
			.addText(text => text
				.setPlaceholder(t('setting.cloud-s3-bucket-placeholder'))
				.setValue(cloud.bucket)
				.onChange(async value => {
					cloud.bucket = value.trim();
					ctx.clearCloudCache();
					await ctx.saveSettings();
				}));

		if (cloud.preset === 'custom-s3') {
			new Setting(containerEl)
				.setName(t('setting.cloud-s3-region'))
				.setDesc(t('setting.cloud-s3-region-desc'))
				.addText(text => text
					.setPlaceholder('us-east-1')
					.setValue(cloud.region)
					.onChange(async value => {
						cloud.region = value.trim();
						ctx.clearCloudCache();
						await ctx.saveSettings();
					}));

			new Setting(containerEl)
				.setName(t('setting.cloud-s3-addressing-style'))
				.setDesc(t('setting.cloud-s3-addressing-style-desc'))
				.addDropdown(dropdown => dropdown
					.addOption('path', 'Path-Style')
					.addOption('virtual-hosted', 'Virtual-Hosted')
					.setValue(cloud.addressingStyle)
					.onChange(async value => {
						cloud.addressingStyle = value === 'virtual-hosted' ? 'virtual-hosted' : 'path';
						ctx.clearCloudCache();
						await ctx.saveSettings();
					}));
		}

		new Setting(containerEl)
			.setName(t('setting.cloud-s3-access-key'))
			.setDesc(t('setting.cloud-s3-credentials-local-desc'))
			.addText(text => text
				.setPlaceholder(t('setting.cloud-s3-access-key-placeholder'))
				.setValue(creds.accessKeyId)
				.onChange(value => {
					ctx.credentialStore?.saveCloudS3Credentials({ accessKeyId: value });
					ctx.clearCloudCache();
				}));

		new Setting(containerEl)
			.setName(t('setting.cloud-s3-secret-key'))
			.setDesc(t('setting.cloud-s3-credentials-local-desc'))
			.addText(text => {
				text.inputEl.type = 'password';
				text
					.setPlaceholder(t('setting.cloud-s3-secret-key-placeholder'))
					.setValue(creds.secretAccessKey)
					.onChange(value => {
						ctx.credentialStore?.saveCloudS3Credentials({ secretAccessKey: value });
						ctx.clearCloudCache();
					});
			});

		new Setting(containerEl)
			.setName(t('setting.cloud-s3-prefix'))
			.setDesc(t('setting.cloud-s3-prefix-desc'))
			.addText(text => text
				.setPlaceholder('webnovel-assistant')
				.setValue(cloud.prefix)
				.onChange(async value => {
					cloud.prefix = value.trim();
					ctx.clearCloudCache();
					await ctx.saveSettings();
				}));
	}

	// 2. 端到端加密（E2EE，官方云强制开启并隐藏开关，自建 S3 可选）
	const isOfficialMode = mode === 'official';
	if (!isOfficialMode) {
		new Setting(containerEl)
			.setName(t('setting.cloud-s3-encrypt'))
			.setDesc(t('setting.cloud-s3-encrypt-desc'))
			.addToggle(toggle => toggle
				.setValue(cloud.encryptEnabled)
				.onChange(async value => {
					cloud.encryptEnabled = value;
					ctx.clearCloudCache();
					await ctx.saveSettings();
					ctx.rerender();
				}));
	}

	if (isOfficialMode || cloud.encryptEnabled) {
		new Setting(containerEl)
			.setName(t('setting.cloud-s3-passphrase'))
			.setDesc(isOfficialMode ? t('setting.cloud-official-encrypt-locked-desc') : t('setting.cloud-s3-passphrase-desc'))
			.addText(text => {
				text.inputEl.type = 'password';
				text
					.setPlaceholder(t('setting.cloud-s3-passphrase-placeholder'))
					.setValue(creds.encryptionPassphrase)
					.onChange(value => {
						ctx.credentialStore?.saveCloudS3Credentials({ encryptionPassphrase: value });
						ctx.clearCloudCache();
					});
			});
	}

	// 3. 连通性校验 & 自建 S3 一键导入/导出配置串
	const actionSetting = new Setting(containerEl)
		.setName(mode === 'official' ? t('setting.cloud-official-test-heading') : t('setting.cloud-s3-actions'))
		.setDesc(mode === 'official' ? t('setting.cloud-official-test-desc') : t('setting.cloud-s3-actions-desc'));

	const statusEl = actionSetting.descEl.createDiv({ cls: 'wn-cloud-inline-status' });
	const setInlineStatus = (message: string, isError: boolean) => {
		statusEl.setText(message);
		statusEl.toggleClass('mod-warning', isError);
	};

	if (mode !== 'official') {
		actionSetting
			.addButton(button => button
				.setButtonText(t('setting.cloud-s3-export-btn'))
				.onClick(() => {
					new CloudConfigBundleModal(ctx.app, 'export', {
						getExportBundle: (): CloudConfigBundlePayload => {
							const latestCreds = ctx.credentialStore?.getCloudS3Credentials() ?? {
								accessKeyId: '',
								secretAccessKey: '',
								encryptionPassphrase: '',
							};
							return {
								version: 1,
								settings: {
									preset: cloud.preset,
									endpoint: cloud.endpoint,
									bucket: cloud.bucket,
									region: cloud.region,
									addressingStyle: cloud.addressingStyle,
									prefix: cloud.prefix,
									encryptEnabled: cloud.encryptEnabled,
								},
								credentials: latestCreds,
							};
						},
					}).open();
				}))
			.addButton(button => button
				.setButtonText(t('setting.cloud-s3-import-btn'))
				.onClick(() => {
					new CloudConfigBundleModal(ctx.app, 'import', {
						onImportBundle: async (bundle: CloudConfigBundlePayload) => {
							Object.assign(cloud, bundle.settings);
							ctx.credentialStore?.saveCloudS3Credentials(bundle.credentials);
							ctx.clearCloudCache();
							await ctx.saveSettings();
							ctx.rerender();
						},
					}).open();
				}));
	}

	actionSetting.addButton(button => button
		.setButtonText(t('setting.cloud-s3-test-btn'))
		.onClick(async () => {
			if (!ctx.cloudSnapshotService) {
				const msg = t('notice.cloud-s3-test-failed', { error: 'Service unavailable' });
				setInlineStatus(msg, true);
				showImportantNotice(msg);
				return;
			}
			button.setDisabled(true);
			try {
				const result = await ctx.cloudSnapshotService.testConnection();
				if (result.ok) {
					const msg = t('notice.cloud-s3-test-success');
					setInlineStatus(msg, false);
					showImportantNotice(msg);
				} else {
					const detail = mode === 'official'
						? formatOfficialCloudErrorCode(result.code, result.error ?? 'Unknown error')
						: (result.error ?? 'Unknown error');
					const msg = t('notice.cloud-s3-test-failed', { error: detail });
					setInlineStatus(msg, true);
					showImportantNotice(msg);
				}
			} finally {
				button.setDisabled(false);
			}
		}));

	// 4. 全量初始化备份与单端最新章接力
	containerEl.createDiv({
		cls: 'wn-cloud-group-label',
		text: t('setting.cloud-group-snapshots'),
	});

	const initHintEl = containerEl.createDiv({ cls: 'wn-cloud-init-hint' });
	if (ctx.cloudSnapshotService?.getAvailability().ok) {
		void ctx.cloudSnapshotService.hasAnyRemoteSnapshots().then(hasAny => {
			if (!initHintEl.isConnected) return;
			initHintEl.setText(hasAny ? '' : t('setting.cloud-bulk-init-empty-hint'));
		}).catch(() => undefined);
	}

	let bulkSignal: { cancelled: boolean } | null = null;
	const bulkSetting = new Setting(containerEl)
		.setName(t('setting.cloud-bulk-init'))
		.setDesc(t('setting.cloud-bulk-init-desc'));
	const bulkTrackEl = bulkSetting.descEl.createDiv({ cls: 'wn-cloud-quota-track' });
	const bulkFillEl = bulkTrackEl.createDiv({ cls: 'wn-cloud-quota-fill' });
	bulkFillEl.setCssProps({ '--wn-cloud-quota-pct': '0%' });
	const bulkStatusEl = bulkSetting.descEl.createDiv({ cls: 'wn-cloud-inline-status' });

	bulkSetting.addButton(button => button
		.setButtonText(t('setting.cloud-bulk-init-btn'))
		.onClick(async () => {
			if (bulkSignal) {
				bulkSignal.cancelled = true;
				button.setDisabled(true);
				return;
			}
			if (!ctx.cloudSnapshotService || !ctx.getEligibleChapterFiles) {
				bulkStatusEl.setText(t('notice.cloud-bulk-init-failed', { error: 'Service unavailable' }));
				bulkStatusEl.addClass('mod-warning');
				return;
			}
			const signal = { cancelled: false };
			bulkSignal = signal;
			button.setButtonText(t('common.cancel'));
			bulkStatusEl.removeClass('mod-warning');
			bulkFillEl.setCssProps({ '--wn-cloud-quota-pct': '0%' });
			try {
				const res = await ctx.cloudSnapshotService.backupAllChaptersInitial({
					getEligibleFiles: ctx.getEligibleChapterFiles,
					signal,
					onProgress: (p) => {
						if (!bulkStatusEl.isConnected) return;
						const pct = p.total > 0 ? Math.min(100, Math.round((p.processed / p.total) * 100)) : 0;
						bulkFillEl.setCssProps({ '--wn-cloud-quota-pct': `${pct}%` });
						bulkStatusEl.setText(
							t('setting.cloud-bulk-init-progress', {
								processed: p.processed,
								total: p.total,
								uploaded: p.uploaded,
								skipped: p.skipped,
							})
						);
					},
				});
				initHintEl.setText('');
				const msg = res.cancelled
					? t('notice.cloud-bulk-init-cancelled', { uploaded: res.uploaded, skipped: res.skipped })
					: t('notice.cloud-bulk-init-done', {
						uploaded: res.uploaded,
						skipped: res.skipped,
						failed: res.failed,
					});
				bulkStatusEl.setText(msg);
				bulkStatusEl.toggleClass('mod-warning', res.failed > 0);
				showImportantNotice(msg);
			} catch (err) {
				const msg = t('notice.cloud-bulk-init-failed', {
					error: mode === 'official'
						? formatOfficialCloudError(err)
						: (err instanceof Error ? err.message : String(err)),
				});
				bulkStatusEl.setText(msg);
				bulkStatusEl.addClass('mod-warning');
				showImportantNotice(msg);
			} finally {
				bulkSignal = null;
				if (bulkStatusEl.isConnected) {
					button.setDisabled(false);
					button.setButtonText(t('setting.cloud-bulk-init-btn'));
				}
			}
		}));

	if (ctx.cloudChapterRelayService) {
		const relayService = ctx.cloudChapterRelayService;
		new Setting(containerEl)
			.setName(t('setting.cloud-relay-auto-toggle'))
			.setDesc(t('setting.cloud-relay-auto-toggle-desc'))
			.addToggle(toggle => toggle
				.setValue(relayService.isAutoSyncEnabled())
				.onChange(value => {
					relayService.setAutoSyncEnabled(value);
				}));

		new Setting(containerEl)
			.setName(t('setting.cloud-relay-manual'))
			.setDesc(t('setting.cloud-relay-manual-desc'))
			.addButton(button => button
				.setButtonText(t('setting.cloud-relay-manual-btn'))
				.onClick(() => {
					if (!ctx.cloudSnapshotService) return;
					new CloudLatestChapterSyncModal(
						ctx.app,
						ctx.cloudSnapshotService,
						relayService
					).open();
				}));
	}

	// 5. 章节快照触发与保留策略
	new Setting(containerEl)
		.setName(t('setting.cloud-s3-auto-interval'))
		.setDesc(t('setting.cloud-s3-auto-interval-desc'))
		.addText(text => text
			.setValue(String(cloud.autoSnapshotIntervalMinutes))
			.onChange(async value => {
				cloud.autoSnapshotIntervalMinutes = parseNonNegativeInt(value, cloud.autoSnapshotIntervalMinutes, 1440);
				await ctx.saveSettings();
			}));

	new Setting(containerEl)
		.setName(t('setting.cloud-s3-auto-word-delta'))
		.setDesc(t('setting.cloud-s3-auto-word-delta-desc'))
		.addText(text => text
			.setValue(String(cloud.autoSnapshotWordDelta))
			.onChange(async value => {
				cloud.autoSnapshotWordDelta = parseNonNegativeInt(value, cloud.autoSnapshotWordDelta, 10000);
				await ctx.saveSettings();
			}));

	new Setting(containerEl)
		.setName(t('setting.cloud-s3-on-switch'))
		.setDesc(t('setting.cloud-s3-on-switch-desc'))
		.addToggle(toggle => toggle
			.setValue(cloud.snapshotOnChapterSwitch)
			.onChange(async value => {
				cloud.snapshotOnChapterSwitch = value;
				await ctx.saveSettings();
			}));

	const retentionStatusEl = containerEl.createDiv({
		cls: 'wn-cloud-inline-status',
		text: t('setting.cloud-retention-shared-hint'),
	});
	const setRetentionStatus = (message: string, isError = false) => {
		if (!retentionStatusEl.isConnected) return;
		retentionStatusEl.setText(message);
		retentionStatusEl.toggleClass('mod-warning', isError);
	};
	const scheduleRetentionPolicyPush = () => {
		if (retentionPushTimer !== null) {
			window.clearTimeout(retentionPushTimer);
			retentionPushTimer = null;
		}
		if (!ctx.cloudSnapshotService?.getAvailability().ok) return;
		const snapService = ctx.cloudSnapshotService;
		retentionPushTimer = window.setTimeout(() => {
			retentionPushTimer = null;
			if (!snapService.getAvailability().ok) return;
			void snapService.saveVaultRetentionPolicy({
				maxSnapshotsPerChapter: cloud.maxSnapshotsPerChapter,
				retentionDays: cloud.retentionDays,
				maxBackups: cloud.maxBackups,
				updatedAt: cloud.retentionPolicyUpdatedAt ?? Date.now(),
			}).then(() => {
				setRetentionStatus(t('setting.cloud-retention-synced'), false);
			}).catch(err => {
				const msg = mode === 'official'
					? formatOfficialCloudError(err)
					: (err instanceof Error ? err.message : String(err));
				setRetentionStatus(t('setting.cloud-retention-sync-failed', { error: msg }), true);
			});
		}, 600);
	};

	const refreshTargetKey = `${mode}|${cloud.endpoint}|${cloud.bucket}|${cloud.prefix}`;
	if (
		ctx.cloudSnapshotService?.getAvailability().ok &&
		(lastPolicyRefreshTarget !== refreshTargetKey || Date.now() - lastPolicyRefreshAt > POLICY_REFRESH_COOLDOWN_MS)
	) {
		lastPolicyRefreshTarget = refreshTargetKey;
		lastPolicyRefreshAt = Date.now();
		void ctx.cloudSnapshotService.refreshVaultRetentionPolicy({ force: true }).then(policy => {
			if (!policy || !retentionStatusEl.isConnected) return;
			const changed =
				cloud.maxSnapshotsPerChapter !== policy.maxSnapshotsPerChapter ||
				cloud.retentionDays !== policy.retentionDays ||
				cloud.maxBackups !== policy.maxBackups;
			if (changed && (cloud.retentionPolicyUpdatedAt ?? 0) <= policy.updatedAt) {
				cloud.maxSnapshotsPerChapter = policy.maxSnapshotsPerChapter;
				cloud.retentionDays = policy.retentionDays;
				cloud.maxBackups = policy.maxBackups;
				cloud.retentionPolicyUpdatedAt = policy.updatedAt;
				void ctx.saveSettings().then(() => {
					if (retentionStatusEl.isConnected) {
						ctx.rerender();
					}
				});
			}
		}).catch(() => {
			// 离线或凭据未就绪时静默回退本地值
		});
	}

	new Setting(containerEl)
		.setName(t('setting.cloud-s3-max-per-chapter'))
		.setDesc(t('setting.cloud-s3-max-per-chapter-desc'))
		.addText(text => text
			.setValue(String(cloud.maxSnapshotsPerChapter))
			.onChange(async value => {
				cloud.maxSnapshotsPerChapter = parseNonNegativeInt(value, cloud.maxSnapshotsPerChapter, 5000);
				cloud.retentionPolicyUpdatedAt = Date.now();
				await ctx.saveSettings();
				scheduleRetentionPolicyPush();
			}));

	new Setting(containerEl)
		.setName(t('setting.cloud-s3-retention-days'))
		.setDesc(t('setting.cloud-s3-retention-days-desc'))
		.addText(text => text
			.setValue(String(cloud.retentionDays))
			.onChange(async value => {
				cloud.retentionDays = parseNonNegativeInt(value, cloud.retentionDays, 3650);
				cloud.retentionPolicyUpdatedAt = Date.now();
				await ctx.saveSettings();
				scheduleRetentionPolicyPush();
			}));

	if (ctx.cloudSnapshotService && ctx.getEligibleChapterFiles) {
		let pendingOrphanScan: CloudOrphanScanResult | null = null;
		let orphanBusy = false;
		let scanBtnRef: HTMLButtonElement | null = null;
		let deleteBtnRef: HTMLButtonElement | null = null;

		const orphanSetting = new Setting(containerEl)
			.setName(t('setting.cloud-orphan-cleanup'))
			.setDesc(t('setting.cloud-orphan-cleanup-desc'));

		const orphanStatusEl = orphanSetting.descEl.createDiv({ cls: 'wn-cloud-inline-status' });

		const syncOrphanButtons = () => {
			if (scanBtnRef) {
				scanBtnRef.disabled = orphanBusy;
			}
			if (deleteBtnRef) {
				const hasOrphans = Boolean(pendingOrphanScan && pendingOrphanScan.orphanGroups.length > 0);
				deleteBtnRef.disabled = orphanBusy || !hasOrphans;
				deleteBtnRef.toggleClass('wn-cloud-hidden', !hasOrphans);
			}
		};

		orphanSetting.addButton(button => {
			scanBtnRef = button.buttonEl;
			button
				.setButtonText(t('setting.cloud-orphan-scan-btn'))
				.onClick(async () => {
					if (orphanBusy || !ctx.cloudSnapshotService || !ctx.getEligibleChapterFiles) return;
					orphanBusy = true;
					pendingOrphanScan = null;
					syncOrphanButtons();
					orphanStatusEl.removeClass('mod-warning');
					orphanStatusEl.setText(t('setting.cloud-orphan-scanning'));
					try {
						const activePaths = ctx.getEligibleChapterFiles().map(f => f.path);
						const scan = await ctx.cloudSnapshotService.scanOrphanSnapshots(activePaths);
						if (!orphanStatusEl.isConnected) return;
						pendingOrphanScan = scan;
						if (scan.orphanGroups.length === 0) {
							orphanStatusEl.setText(
								scan.protectedRecentGroups > 0
									? t('setting.cloud-orphan-none-protected', {
										protected: scan.protectedRecentGroups,
									})
									: t('setting.cloud-orphan-none')
							);
						} else {
							const sizeLabel = formatBytesMb(scan.orphanTotalBytes);
							orphanStatusEl.setText(
								scan.protectedRecentGroups > 0
									? t('setting.cloud-orphan-found-protected', {
										chapters: scan.orphanGroups.length,
										snapshots: scan.orphanSnapshotCount,
										size: sizeLabel,
										protected: scan.protectedRecentGroups,
									})
									: t('setting.cloud-orphan-found', {
										chapters: scan.orphanGroups.length,
										snapshots: scan.orphanSnapshotCount,
										size: sizeLabel,
									})
							);
						}
					} catch (err) {
						if (!orphanStatusEl.isConnected) return;
						const msg = t('notice.cloud-orphan-cleanup-failed', {
							error: mode === 'official'
								? formatOfficialCloudError(err)
								: (err instanceof Error ? err.message : String(err)),
						});
						orphanStatusEl.addClass('mod-warning');
						orphanStatusEl.setText(msg);
						showImportantNotice(msg);
					} finally {
						orphanBusy = false;
						if (orphanStatusEl.isConnected) {
							syncOrphanButtons();
						}
					}
				});
		});

		orphanSetting.addButton(button => {
			deleteBtnRef = button.buttonEl;
			button
				.setButtonText(t('setting.cloud-orphan-delete-btn'))
				.setClass(getDestructiveButtonClass())
				.onClick(async () => {
					if (orphanBusy || !pendingOrphanScan || pendingOrphanScan.orphanGroups.length === 0 || !ctx.cloudSnapshotService) {
						return;
					}
					const groups = pendingOrphanScan.orphanGroups;
					orphanBusy = true;
					syncOrphanButtons();
					orphanStatusEl.removeClass('mod-warning');
					orphanStatusEl.setText(t('setting.cloud-orphan-deleting'));
					try {
						const res = await ctx.cloudSnapshotService.deleteOrphanSnapshots(groups);
						pendingOrphanScan = null;
						if (!orphanStatusEl.isConnected) return;
						const msg = t('notice.cloud-orphan-cleanup-done', {
							chapters: res.deletedGroups,
							snapshots: res.deletedObjects,
							size: formatBytesMb(res.freedBytes),
						});
						orphanStatusEl.setText(msg);
						showImportantNotice(msg);
					} catch (err) {
						if (!orphanStatusEl.isConnected) return;
						const msg = t('notice.cloud-orphan-cleanup-failed', {
							error: mode === 'official'
								? formatOfficialCloudError(err)
								: (err instanceof Error ? err.message : String(err)),
						});
						orphanStatusEl.addClass('mod-warning');
						orphanStatusEl.setText(msg);
						showImportantNotice(msg);
					} finally {
						orphanBusy = false;
						if (orphanStatusEl.isConnected) {
							syncOrphanButtons();
						}
					}
				});
		});

		syncOrphanButtons();
	}

	// 5. 重要数据自动备份与分块恢复
	containerEl.createDiv({
		cls: 'wn-cloud-group-label',
		text: t('setting.cloud-group-backup'),
	});

	new Setting(containerEl)
		.setName(t('setting.cloud-backup-enabled'))
		.setDesc(t('setting.cloud-backup-enabled-desc'))
		.addToggle(toggle => toggle
			.setValue(cloud.autoBackupEnabled)
			.onChange(async value => {
				cloud.autoBackupEnabled = value;
				await ctx.saveSettings();
				ctx.rerender();
			}));

	if (cloud.autoBackupEnabled) {
		new Setting(containerEl)
			.setName(t('setting.cloud-backup-interval'))
			.setDesc(t('setting.cloud-backup-interval-desc'))
			.addText(text => text
				.setValue(String(cloud.autoBackupIntervalMinutes))
				.onChange(async value => {
					cloud.autoBackupIntervalMinutes = Math.max(5, parseNonNegativeInt(value, cloud.autoBackupIntervalMinutes, 10080));
					await ctx.saveSettings();
				}));
	}

	new Setting(containerEl)
		.setName(t('setting.cloud-backup-max-count'))
		.setDesc(t('setting.cloud-backup-max-count-desc'))
		.addText(text => text
			.setValue(String(cloud.maxBackups))
			.onChange(async value => {
				cloud.maxBackups = parseNonNegativeInt(value, cloud.maxBackups, 500);
				cloud.retentionPolicyUpdatedAt = Date.now();
				await ctx.saveSettings();
				scheduleRetentionPolicyPush();
			}));

	new Setting(containerEl)
		.setName(t('setting.cloud-backup-include-docs'))
		.setDesc(t('setting.cloud-backup-include-docs-desc'))
		.addToggle(toggle => toggle
			.setValue(cloud.backupIncludeCoreDocs)
			.onChange(async value => {
				cloud.backupIncludeCoreDocs = value;
				await ctx.saveSettings();
				ctx.rerender();
			}));

	new Setting(containerEl)
		.setName(t('setting.cloud-backup-include-other-docs'))
		.setDesc(t('setting.cloud-backup-include-other-docs-desc'))
		.addToggle(toggle => toggle
			.setValue(cloud.backupIncludeOtherDocs)
			.onChange(async value => {
				cloud.backupIncludeOtherDocs = value;
				await ctx.saveSettings();
				ctx.rerender();
			}));

	if (cloud.autoBackupEnabled && ctx.cloudDataSyncService) {
		const dataSyncService = ctx.cloudDataSyncService;
		const syncConfig = dataSyncService.getConfig();

		new Setting(containerEl)
			.setName(t('setting.cloud-data-sync-auto-toggle'))
			.setDesc(t('setting.cloud-data-sync-auto-toggle-desc'))
			.addToggle(toggle => toggle
				.setValue(syncConfig.enabled)
				.onChange(value => {
					dataSyncService.setConfig({ enabled: value });
					ctx.rerender();
				}));

		if (syncConfig.enabled) {
			const subEl = containerEl.createDiv({ cls: 'wn-cloud-sync-suboptions' });

			new Setting(subEl)
				.setName(t('setting.cloud-data-sync-history'))
				.setDesc(t('setting.cloud-data-sync-history-desc'))
				.addToggle(toggle => toggle
					.setValue(syncConfig.syncHistory)
					.onChange(value => {
						dataSyncService.setConfig({ syncHistory: value });
					}));

			new Setting(subEl)
				.setName(t('setting.cloud-data-sync-notes'))
				.setDesc(t('setting.cloud-data-sync-notes-desc'))
				.addToggle(toggle => toggle
					.setValue(syncConfig.syncNotes)
					.onChange(value => {
						dataSyncService.setConfig({ syncNotes: value });
					}));

			new Setting(subEl)
				.setName(t('setting.cloud-data-sync-docs'))
				.setDesc(
					cloud.backupIncludeCoreDocs
						? t('setting.cloud-data-sync-docs-desc')
						: t('setting.cloud-data-sync-docs-requires-backup')
				)
				.addToggle(toggle => toggle
					.setValue(cloud.backupIncludeCoreDocs && syncConfig.syncCoreDocs)
					.setDisabled(!cloud.backupIncludeCoreDocs)
					.onChange(value => {
						dataSyncService.setConfig({ syncCoreDocs: value });
					}));

			new Setting(subEl)
				.setName(t('setting.cloud-data-sync-other-docs'))
				.setDesc(
					cloud.backupIncludeOtherDocs
						? t('setting.cloud-data-sync-other-docs-desc')
						: t('setting.cloud-data-sync-other-docs-requires-backup')
				)
				.addToggle(toggle => toggle
					.setValue(cloud.backupIncludeOtherDocs && syncConfig.syncOtherDocs)
					.setDisabled(!cloud.backupIncludeOtherDocs)
					.onChange(value => {
						dataSyncService.setConfig({ syncOtherDocs: value });
					}));
		}

		new Setting(containerEl)
			.setName(t('setting.cloud-data-sync-manual'))
			.setDesc(t('setting.cloud-data-sync-manual-desc'))
			.addButton(button => button
				.setButtonText(t('setting.cloud-data-sync-manual-btn'))
				.onClick(() => {
					new CloudDataSyncModal(ctx.app, dataSyncService).open();
				}));
	}

	const backupActionSetting = new Setting(containerEl)
		.setName(t('setting.cloud-backup-actions'));

	const backupStatusEl = backupActionSetting.descEl.createDiv({ cls: 'wn-cloud-inline-status' });
	const setBackupStatus = (message: string, isError: boolean) => {
		backupStatusEl.setText(message);
		backupStatusEl.toggleClass('mod-warning', isError);
	};

	backupActionSetting
		.addButton(button => button
			.setButtonText(t('cloud.backup-now-btn'))
			.onClick(async () => {
				if (!ctx.cloudDataBackupService) {
					setBackupStatus(t('notice.cloud-backup-failed', { error: 'Service unavailable' }), true);
					return;
				}
				button.setDisabled(true);
				try {
					await ctx.cloudDataBackupService.createBackupNow({ force: true });
					const msg = t('notice.cloud-backup-success');
					setBackupStatus(msg, false);
					showImportantNotice(msg);
				} catch (err) {
					const msg = t('notice.cloud-backup-failed', {
						error: mode === 'official'
							? formatOfficialCloudError(err)
							: (err instanceof Error ? err.message : String(err)),
					});
					setBackupStatus(msg, true);
					showImportantNotice(msg);
				} finally {
					button.setDisabled(false);
				}
			}))
		.addButton(button => button
			.setButtonText(t('setting.cloud-backup-manage-btn'))
			.onClick(() => {
				if (!ctx.cloudDataBackupService) return;
				new CloudBackupRestoreModal(ctx.app, ctx.cloudDataBackupService).open();
			}));
}
