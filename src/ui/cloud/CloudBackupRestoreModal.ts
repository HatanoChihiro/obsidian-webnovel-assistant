import type { App } from 'obsidian';
import { Modal, Setting } from 'obsidian';
import type { CloudBackupMeta } from '../../types/cloudSnapshot';
import type { CloudDataBackupService } from '../../services/cloud/CloudDataBackupService';
import { showImportantNotice } from '../../services/PluginNoticeService';
import { getDestructiveButtonClass } from '../../utils/ui';
import { t } from '../../i18n';

function formatBackupTime(ts: number): string {
	const d = new Date(ts);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatSizeKb(bytes: number): string {
	if (bytes <= 0) return '0 KB';
	return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * 云端重要数据备份浏览与分块安全恢复弹窗
 */
export class CloudBackupRestoreModal extends Modal {
	private readonly backupService: CloudDataBackupService;
	private backups: CloudBackupMeta[] = [];
	private selectedKey: string | null = null;
	private restoreHistory = true;
	private restoreNotes = true;
	private restoreSettings = false;
	private exportCoreDocs = false;
	private exportOtherDocs = false;
	private isBusy = false;

	private listEl: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private restoreBtn: HTMLButtonElement | null = null;
	private exportDocsToggle: { setDisabled(disabled: boolean): void; setValue(value: boolean): void } | null = null;
	private exportOtherDocsToggle: { setDisabled(disabled: boolean): void; setValue(value: boolean): void } | null = null;

	constructor(app: App, backupService: CloudDataBackupService) {
		super(app);
		this.backupService = backupService;
		this.modalEl?.addClass?.('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell', 'wn-cloud-restore-modal');
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		// Header
		const headerEl = contentEl.createDiv({ cls: 'wn-modal-pinned-header' });
		new Setting(headerEl)
			.setHeading()
			.setName(t('cloud.backup-modal-title'));

		const toolbar = headerEl.createDiv({ cls: 'wn-cloud-restore-toolbar' });
		const refreshBtn = toolbar.createEl('button', {
			type: 'button',
			text: t('cloud.backup-refresh-btn'),
		});
		const backupNowBtn = toolbar.createEl('button', {
			type: 'button',
			text: t('cloud.backup-now-btn'),
			cls: 'mod-cta',
		});
		this.statusEl = toolbar.createDiv({ cls: 'wn-cloud-inline-status' });

		refreshBtn.addEventListener('click', () => {
			void this.refreshList();
		});
		backupNowBtn.addEventListener('click', () => {
			void this.runBackupNow(backupNowBtn);
		});

		// Body
		const bodyEl = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });
		bodyEl.createDiv({
			cls: 'wn-cloud-notice-banner',
			text: t('cloud.backup-restore-safety-note'),
		});

		this.listEl = bodyEl.createDiv({ cls: 'wn-cloud-backup-list' });

		const optionsEl = bodyEl.createDiv({ cls: 'wn-cloud-restore-options' });
		new Setting(optionsEl)
			.setName(t('cloud.restore-opt-history'))
			.setDesc(t('cloud.restore-opt-history-desc'))
			.addToggle(toggle => toggle
				.setValue(this.restoreHistory)
				.onChange(val => {
					this.restoreHistory = val;
					this.updateRestoreButtonState();
				}));

		new Setting(optionsEl)
			.setName(t('cloud.restore-opt-notes'))
			.setDesc(t('cloud.restore-opt-notes-desc'))
			.addToggle(toggle => toggle
				.setValue(this.restoreNotes)
				.onChange(val => {
					this.restoreNotes = val;
					this.updateRestoreButtonState();
				}));

		new Setting(optionsEl)
			.setName(t('cloud.restore-opt-settings'))
			.setDesc(t('cloud.restore-opt-settings-desc'))
			.addToggle(toggle => toggle
				.setValue(this.restoreSettings)
				.onChange(val => {
					this.restoreSettings = val;
					this.updateRestoreButtonState();
				}));

		new Setting(optionsEl)
			.setName(t('cloud.restore-opt-core-docs'))
			.setDesc(t('cloud.restore-opt-core-docs-desc'))
			.addToggle(toggle => {
				this.exportDocsToggle = toggle;
				toggle
					.setValue(this.exportCoreDocs)
					.setDisabled(true)
					.onChange(val => {
						this.exportCoreDocs = val;
						this.updateRestoreButtonState();
					});
			});

		new Setting(optionsEl)
			.setName(t('cloud.restore-opt-other-docs'))
			.setDesc(t('cloud.restore-opt-other-docs-desc'))
			.addToggle(toggle => {
				this.exportOtherDocsToggle = toggle;
				toggle
					.setValue(this.exportOtherDocs)
					.setDisabled(true)
					.onChange(val => {
						this.exportOtherDocs = val;
						this.updateRestoreButtonState();
					});
			});

		// Footer
		const btnContainer = contentEl.createDiv({ cls: 'wn-base-button-container wn-modal-pinned-footer' });
		const cancelBtn = btnContainer.createEl('button', {
			type: 'button',
			text: t('common.cancel'),
		});
		cancelBtn.addEventListener('click', () => this.close());

		this.restoreBtn = btnContainer.createEl('button', {
			type: 'button',
			text: t('cloud.backup-restore-confirm-btn'),
			cls: getDestructiveButtonClass(),
		});
		this.restoreBtn.disabled = true;
		this.restoreBtn.addEventListener('click', () => {
			void this.runRestore();
		});

		void this.refreshList();
	}

	private setStatus(message: string, isError: boolean): void {
		if (!this.statusEl) return;
		this.statusEl.setText(message);
		this.statusEl.toggleClass('mod-warning', isError);
	}

	private getSelectedBackup(): CloudBackupMeta | undefined {
		return this.backups.find(b => b.objectKey === this.selectedKey);
	}

	private updateRestoreButtonState(): void {
		const selected = this.getSelectedBackup();
		const hasDocs = Boolean(selected && selected.coreDocsCount > 0);
		const hasOtherDocs = Boolean(selected && (selected.otherDocsCount ?? 0) > 0);
		if (this.exportDocsToggle) {
			this.exportDocsToggle.setDisabled(!hasDocs);
			if (!hasDocs && this.exportCoreDocs) {
				this.exportCoreDocs = false;
				this.exportDocsToggle.setValue(false);
			}
		}
		if (this.exportOtherDocsToggle) {
			this.exportOtherDocsToggle.setDisabled(!hasOtherDocs);
			if (!hasOtherDocs && this.exportOtherDocs) {
				this.exportOtherDocs = false;
				this.exportOtherDocsToggle.setValue(false);
			}
		}
		const hasSelection = Boolean(selected);
		const hasAction =
			this.restoreHistory ||
			this.restoreNotes ||
			this.restoreSettings ||
			(this.exportCoreDocs && hasDocs) ||
			(this.exportOtherDocs && hasOtherDocs);
		if (this.restoreBtn) {
			this.restoreBtn.disabled = this.isBusy || !hasSelection || !hasAction;
		}
	}

	private renderList(): void {
		if (!this.listEl) return;
		this.listEl.empty();

		if (this.backups.length === 0) {
			this.listEl.createDiv({
				cls: 'wn-cloud-backup-empty',
				text: t('cloud.backup-list-empty'),
			});
			this.updateRestoreButtonState();
			return;
		}

		for (const item of this.backups) {
			const row = this.listEl.createDiv({
				cls: 'wn-cloud-backup-item',
				attr: { role: 'button', tabindex: '0' },
			});
			if (item.objectKey === this.selectedKey) {
				row.addClass('is-selected');
			}

			row.createDiv({
				cls: 'wn-cloud-backup-item-title',
				text: formatBackupTime(item.ts),
			});
			const otherDocsCount = item.otherDocsCount ?? 0;
			row.createDiv({
				cls: 'wn-cloud-backup-item-meta',
				text: otherDocsCount > 0
					? t('cloud.backup-item-meta-with-other', {
						device: item.deviceTag,
						days: String(item.historyDays),
						notes: String(item.notesCount),
						docs: String(item.coreDocsCount),
						otherDocs: String(otherDocsCount),
						size: formatSizeKb(item.size),
					})
					: t('cloud.backup-item-meta', {
						device: item.deviceTag,
						days: String(item.historyDays),
						notes: String(item.notesCount),
						docs: String(item.coreDocsCount),
						size: formatSizeKb(item.size),
					}),
			});

			const selectRow = () => {
				this.selectedKey = item.objectKey;
				this.renderList();
			};
			row.addEventListener('click', selectRow);
			row.addEventListener('keydown', (e: KeyboardEvent) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					selectRow();
				}
			});
		}

		this.updateRestoreButtonState();
	}

	private async refreshList(options?: { selectLatest?: boolean }): Promise<void> {
		this.setStatus(t('cloud.backup-loading'), false);
		try {
			this.backups = await this.backupService.listBackups(50);
			if (options?.selectLatest && this.backups.length > 0) {
				this.selectedKey = this.backups[0].objectKey;
			} else if (!this.selectedKey && this.backups.length > 0) {
				this.selectedKey = this.backups[0].objectKey;
			} else if (this.selectedKey && !this.backups.some(b => b.objectKey === this.selectedKey)) {
				this.selectedKey = this.backups[0]?.objectKey ?? null;
			}
			this.renderList();
			this.setStatus(
				this.backups.length > 0
					? t('cloud.backup-count-loaded', { count: String(this.backups.length) })
					: '',
				false
			);
		} catch (err) {
			this.backups = [];
			this.selectedKey = null;
			this.renderList();
			const message = err instanceof Error ? err.message : String(err);
			this.setStatus(t('cloud.backup-load-failed', { error: message }), true);
		}
	}

	private async runBackupNow(btn: HTMLButtonElement): Promise<void> {
		if (this.isBusy) return;
		this.isBusy = true;
		btn.disabled = true;
		this.updateRestoreButtonState();
		this.setStatus(t('cloud.backup-uploading'), false);
		try {
			await this.backupService.createBackupNow({ force: true });
			showImportantNotice(t('notice.cloud-backup-success'));
			await this.refreshList({ selectLatest: true });
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			this.setStatus(t('notice.cloud-backup-failed', { error: message }), true);
		} finally {
			this.isBusy = false;
			btn.disabled = false;
			this.updateRestoreButtonState();
		}
	}

	private async runRestore(): Promise<void> {
		const selected = this.getSelectedBackup();
		if (!selected || this.isBusy) return;

		this.isBusy = true;
		this.updateRestoreButtonState();
		this.setStatus(t('cloud.backup-restoring'), false);
		try {
			const result = await this.backupService.restoreBackup(selected.objectKey, {
				restoreHistory: this.restoreHistory,
				restoreNotes: this.restoreNotes,
				restoreSettings: this.restoreSettings,
				exportCoreDocs: this.exportCoreDocs && selected.coreDocsCount > 0,
				exportOtherDocs: this.exportOtherDocs && (selected.otherDocsCount ?? 0) > 0,
			});
			const totalExported = result.exportedCoreDocPaths.length + (result.exportedOtherDocPaths?.length ?? 0);
			const docNote = totalExported > 0
				? t('notice.cloud-backup-restore-docs-suffix', { count: String(totalExported) })
				: '';
			showImportantNotice(t('notice.cloud-backup-restore-success', { docs: docNote }));
			this.close();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			this.setStatus(t('notice.cloud-backup-restore-failed', { error: message }), true);
		} finally {
			this.isBusy = false;
			this.updateRestoreButtonState();
		}
	}

	onClose(): void {
		this.contentEl.empty();
		this.listEl = null;
		this.statusEl = null;
		this.restoreBtn = null;
		this.exportDocsToggle = null;
	}
}
