import type { App } from 'obsidian';
import { Modal, Setting } from 'obsidian';
import type { CloudConfigBundlePayload } from '../../types/cloudSnapshot';
import { exportEncryptedConfigString, importEncryptedConfigString } from '../../services/cloud/CloudCryptoHelper';
import { showImportantNotice } from '../../services/PluginNoticeService';
import { t } from '../../i18n';

export type CloudConfigBundleMode = 'export' | 'import';

export interface CloudConfigBundleModalOptions {
	getExportBundle?: () => CloudConfigBundlePayload;
	onImportBundle?: (bundle: CloudConfigBundlePayload) => Promise<void>;
}

/**
 * 一键导出 / 导入加密配置串弹窗（方便手机端免手打 S3 凭据与口令）
 */
export class CloudConfigBundleModal extends Modal {
	private readonly mode: CloudConfigBundleMode;
	private readonly opts: CloudConfigBundleModalOptions;

	constructor(app: App, mode: CloudConfigBundleMode, opts: CloudConfigBundleModalOptions) {
		super(app);
		this.mode = mode;
		this.opts = opts;
		this.modalEl?.addClass?.('wn-plugin-modal', 'wn-modal-content-heading', 'wn-cloud-config-modal');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		if (this.mode === 'export') {
			this.renderExportView(contentEl);
		} else {
			this.renderImportView(contentEl);
		}
	}

	private renderExportView(contentEl: HTMLElement): void {
		new Setting(contentEl)
			.setHeading()
			.setName(t('cloud.config-export-title'));

		contentEl.createEl('p', {
			cls: 'wn-cloud-modal-desc',
			text: t('cloud.config-export-desc'),
		});

		let transferPassphrase = '';
		new Setting(contentEl)
			.setName(t('cloud.config-transfer-passphrase'))
			.addText(text => {
				text.inputEl.type = 'password';
				text
					.setPlaceholder(t('cloud.config-transfer-passphrase-placeholder'))
					.onChange(value => {
						transferPassphrase = value;
					});
			});

		const statusEl = contentEl.createDiv({ cls: 'wn-cloud-inline-status' });
		const outputArea = contentEl.createEl('textarea', {
			cls: 'wn-cloud-config-textarea',
			attr: { readonly: 'true', rows: '5' },
		});
		outputArea.placeholder = t('cloud.config-output-placeholder');

		const setStatus = (message: string, isError: boolean) => {
			statusEl.setText(message);
			statusEl.toggleClass('mod-warning', isError);
		};

		const btnContainer = contentEl.createDiv({ cls: 'wn-base-button-container wn-cloud-modal-actions' });
		const copyBtn = btnContainer.createEl('button', {
			type: 'button',
			text: t('cloud.config-copy-btn'),
		});
		copyBtn.disabled = true;

		const generateBtn = btnContainer.createEl('button', {
			type: 'button',
			text: t('cloud.config-export-generate-btn'),
			cls: 'mod-cta',
		});

		generateBtn.addEventListener('click', () => {
			void (async () => {
				if (!transferPassphrase) {
					setStatus(t('cloud.config-error-empty-passphrase'), true);
					return;
				}
				const bundle = this.opts.getExportBundle?.();
				if (!bundle) {
					setStatus(t('cloud.config-error-missing-config'), true);
					return;
				}
				generateBtn.disabled = true;
				try {
					const encoded = await exportEncryptedConfigString(bundle, transferPassphrase);
					outputArea.value = encoded;
					copyBtn.disabled = false;
					setStatus(t('cloud.config-export-ready'), false);
				} catch (err) {
					setStatus(err instanceof Error ? err.message : String(err), true);
				} finally {
					generateBtn.disabled = false;
				}
			})();
		});

		copyBtn.addEventListener('click', () => {
			void (async () => {
				const value = outputArea.value.trim();
				if (!value) return;
				try {
					const clipboard = this.containerEl.ownerDocument.defaultView?.navigator?.clipboard;
					if (!clipboard || typeof clipboard.writeText !== 'function') {
						outputArea.select();
						setStatus(t('cloud.config-copy-manual'), true);
						return;
					}
					await clipboard.writeText(value);
					showImportantNotice(t('notice.cloud-config-copied'));
					setStatus(t('notice.cloud-config-copied'), false);
				} catch {
					outputArea.select();
					setStatus(t('cloud.config-copy-manual'), true);
				}
			})();
		});
	}

	private renderImportView(contentEl: HTMLElement): void {
		new Setting(contentEl)
			.setHeading()
			.setName(t('cloud.config-import-title'));

		contentEl.createEl('p', {
			cls: 'wn-cloud-modal-desc',
			text: t('cloud.config-import-desc'),
		});

		const inputArea = contentEl.createEl('textarea', {
			cls: 'wn-cloud-config-textarea',
			attr: { rows: '5' },
		});
		inputArea.placeholder = t('cloud.config-paste-placeholder');

		let transferPassphrase = '';
		new Setting(contentEl)
			.setName(t('cloud.config-transfer-passphrase'))
			.addText(text => {
				text.inputEl.type = 'password';
				text
					.setPlaceholder(t('cloud.config-transfer-passphrase-placeholder'))
					.onChange(value => {
						transferPassphrase = value;
					});
			});

		const statusEl = contentEl.createDiv({ cls: 'wn-cloud-inline-status' });
		const setStatus = (message: string, isError: boolean) => {
			statusEl.setText(message);
			statusEl.toggleClass('mod-warning', isError);
		};

		const btnContainer = contentEl.createDiv({ cls: 'wn-base-button-container wn-cloud-modal-actions' });
		const cancelBtn = btnContainer.createEl('button', {
			type: 'button',
			text: t('common.cancel'),
		});
		cancelBtn.addEventListener('click', () => this.close());

		const applyBtn = btnContainer.createEl('button', {
			type: 'button',
			text: t('cloud.config-import-apply-btn'),
			cls: 'mod-cta',
		});

		applyBtn.addEventListener('click', () => {
			void (async () => {
				const raw = inputArea.value.trim();
				if (!raw) {
					setStatus(t('cloud.config-error-empty-bundle'), true);
					return;
				}
				if (!transferPassphrase) {
					setStatus(t('cloud.config-error-empty-passphrase'), true);
					return;
				}
				applyBtn.disabled = true;
				try {
					const bundle = await importEncryptedConfigString(raw, transferPassphrase);
					await this.opts.onImportBundle?.(bundle);
					showImportantNotice(t('notice.cloud-config-imported'));
					this.close();
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					setStatus(t('cloud.config-import-failed', { error: message }), true);
				} finally {
					applyBtn.disabled = false;
				}
			})();
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
