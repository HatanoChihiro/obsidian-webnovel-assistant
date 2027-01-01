import type { App } from 'obsidian';
import { Modal, Setting, TFile } from 'obsidian';
import { renderCloudDiff } from './cloudDiffRenderer';
import type { CloudRelayCheckItem, CloudRelayItemStatus } from '../../types/cloudSnapshot';
import type { CloudSnapshotService } from '../../services/cloud/CloudSnapshotService';
import type { CloudChapterRelayService } from '../../services/cloud/CloudChapterRelayService';
import { showImportantNotice } from '../../services/PluginNoticeService';
import { getDestructiveButtonClass } from '../../utils/ui';
import { t } from '../../i18n';

function formatRelayTime(ts: number): string {
	const d = new Date(ts);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getRelayStatusLabel(item: CloudRelayCheckItem): string {
	switch (item.status) {
		case 'new-file':
			return t('cloud.relay-status-new');
		case 'auto-updatable':
			return t('cloud.relay-status-updatable');
		case 'auto-deletable':
			return t('cloud.relay-status-deletable');
		case 'conflict':
			if (item.conflictReason === 'deleted-remotely-modified-locally') {
				return t('cloud.relay-status-conflict-deleted-remote');
			}
			if (item.conflictReason === 'deleted-locally-modified-remotely') {
				return t('cloud.relay-status-conflict-deleted-local');
			}
			return t('cloud.relay-status-conflict');
		case 'up-to-date':
		default:
			return t('cloud.relay-status-synced');
	}
}

function getRelayStatusClass(status: CloudRelayItemStatus): string {
	switch (status) {
		case 'new-file':
			return 'is-new';
		case 'auto-updatable':
			return 'is-updatable';
		case 'auto-deletable':
			return 'is-deletable';
		case 'conflict':
			return 'is-conflict';
		case 'up-to-date':
		default:
			return 'is-up-to-date';
	}
}

function isRemoteDeletionItem(item: CloudRelayCheckItem | null): boolean {
	return Boolean(
		item &&
		(item.status === 'auto-deletable' ||
			item.conflictReason === 'deleted-remotely-modified-locally' ||
			item.deletedEntry)
	);
}

/**
 * 云端最新章节接力与冲突对比弹窗
 */
export class CloudLatestChapterSyncModal extends Modal {
	private readonly cloudSnapshotService: CloudSnapshotService;
	private readonly relayService: CloudChapterRelayService;
	private items: CloudRelayCheckItem[] = [];
	private selectedPath: string | null = null;
	private isBusy = false;
	private diffRenderSeq = 0;

	private listEl: HTMLElement | null = null;
	private diffEl: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private autoPullBtn: HTMLButtonElement | null = null;
	private overwriteBtn: HTMLButtonElement | null = null;
	private saveCopyBtn: HTMLButtonElement | null = null;
	private keepLocalBtn: HTMLButtonElement | null = null;

	constructor(
		app: App,
		cloudSnapshotService: CloudSnapshotService,
		relayService: CloudChapterRelayService
	) {
		super(app);
		this.cloudSnapshotService = cloudSnapshotService;
		this.relayService = relayService;
		this.modalEl?.addClass?.(
			'wn-plugin-modal',
			'wn-modal-content-heading',
			'wn-modal-pinned-shell',
			'wn-cloud-relay-modal'
		);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		const headerEl = contentEl.createDiv({ cls: 'wn-modal-pinned-header' });
		new Setting(headerEl)
			.setHeading()
			.setName(t('cloud.relay-modal-title'));

		const toolbar = headerEl.createDiv({ cls: 'wn-cloud-restore-toolbar' });
		const refreshBtn = toolbar.createEl('button', {
			type: 'button',
			text: t('cloud.backup-refresh-btn'),
		});
		this.autoPullBtn = toolbar.createEl('button', {
			type: 'button',
			text: t('cloud.relay-pull-safe-btn'),
			cls: 'mod-cta',
		});
		this.statusEl = toolbar.createDiv({ cls: 'wn-cloud-inline-status' });

		refreshBtn.addEventListener('click', () => {
			void this.refreshList();
		});
		this.autoPullBtn.addEventListener('click', () => {
			void this.pullSafeItems();
		});

		const bodyEl = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });
		bodyEl.createDiv({
			cls: 'wn-cloud-notice-banner',
			text: t('cloud.relay-modal-safety-note'),
		});
		this.listEl = bodyEl.createDiv({ cls: 'wn-cloud-relay-list' });
		this.diffEl = bodyEl.createDiv({ cls: 'wn-cloud-relay-diff' });

		const footerEl = contentEl.createDiv({ cls: 'wn-modal-pinned-footer wn-base-button-container wn-cloud-modal-actions' });
		const closeBtn = footerEl.createEl('button', {
			type: 'button',
			text: t('common.cancel'),
		});
		this.keepLocalBtn = footerEl.createEl('button', {
			type: 'button',
			text: t('cloud.relay-action-keep-local'),
		});
		this.saveCopyBtn = footerEl.createEl('button', {
			type: 'button',
			text: t('cloud.relay-action-save-copy'),
		});
		this.overwriteBtn = footerEl.createEl('button', {
			type: 'button',
			text: t('cloud.relay-action-overwrite'),
			cls: getDestructiveButtonClass(),
		});

		closeBtn.addEventListener('click', () => this.close());
		this.keepLocalBtn.addEventListener('click', () => {
			void this.handleAction('keep-local');
		});
		this.saveCopyBtn.addEventListener('click', () => {
			void this.handleAction('save-copy');
		});
		this.overwriteBtn.addEventListener('click', () => {
			const selected = this.getSelectedItem();
			void this.handleAction(isRemoteDeletionItem(selected) ? 'trash-local' : 'overwrite');
		});

		this.updateActionButtons();
		void this.refreshList();
	}

	private setStatus(text: string, isError = false): void {
		if (!this.statusEl) return;
		this.statusEl.setText(text);
		this.statusEl.toggleClass('mod-warning', isError);
	}

	private getVisibleItems(): CloudRelayCheckItem[] {
		const conflicts = this.items.filter(item => item.status === 'conflict');
		return conflicts.length > 0 ? conflicts : this.items;
	}

	private getSelectedItem(): CloudRelayCheckItem | null {
		if (!this.selectedPath) return null;
		return this.getVisibleItems().find(item => item.entry.path === this.selectedPath) ?? null;
	}

	private updateActionButtons(): void {
		const selected = this.getSelectedItem();
		const isRemoteDelete = isRemoteDeletionItem(selected);
		const isLocalDeleteConflict =
			selected?.status === 'conflict' &&
			selected.conflictReason === 'deleted-locally-modified-remotely';
		const hasSafe = this.items.some(
			i => i.status === 'new-file' || i.status === 'auto-updatable' || i.status === 'auto-deletable'
		);
		if (this.autoPullBtn) {
			this.autoPullBtn.disabled = this.isBusy || !hasSafe;
		}
		if (this.overwriteBtn) {
			if (isRemoteDelete) {
				this.overwriteBtn.setText(t('cloud.relay-action-trash-local'));
			} else if (isLocalDeleteConflict) {
				this.overwriteBtn.setText(t('cloud.relay-action-restore-cloud'));
			} else {
				this.overwriteBtn.setText(t('cloud.relay-action-overwrite'));
			}
			this.overwriteBtn.disabled = this.isBusy || !selected || selected.status === 'up-to-date';
		}
		if (this.saveCopyBtn) {
			this.saveCopyBtn.disabled = this.isBusy || !selected || isRemoteDelete || !selected.entry.objectKey;
		}
		if (this.keepLocalBtn) {
			this.keepLocalBtn.setText(
				isLocalDeleteConflict ? t('cloud.relay-action-keep-deleted') : t('cloud.relay-action-keep-local')
			);
			this.keepLocalBtn.disabled = this.isBusy || !selected || selected.status !== 'conflict';
		}
	}

	private async refreshList(): Promise<void> {
		if (this.isBusy) return;
		this.isBusy = true;
		this.updateActionButtons();
		this.setStatus(t('cloud.relay-loading'));
		try {
			this.items = await this.relayService.checkRecentChapters();
			const visible = this.getVisibleItems();
			if (!this.selectedPath || !visible.some(i => i.entry.path === this.selectedPath)) {
				const firstActionable =
					visible.find(i => i.status === 'conflict') ??
					visible.find(i => i.status !== 'up-to-date') ??
					visible[0];
				this.selectedPath = firstActionable?.entry.path ?? null;
			}
			this.renderList();
			void this.renderSelectedDiff();
			const hasConflicts = this.items.some(i => i.status === 'conflict');
			if (hasConflicts) {
				this.setStatus(t('cloud.data-sync-conflicts-count', { count: visible.length }), true);
			} else {
				this.setStatus(
					this.items.length === 0 ? t('cloud.relay-empty') : t('cloud.relay-count', { count: this.items.length })
				);
			}
		} catch (err) {
			this.setStatus(err instanceof Error ? err.message : String(err), true);
		} finally {
			this.isBusy = false;
			this.updateActionButtons();
		}
	}

	private renderList(): void {
		const listEl = this.listEl;
		if (!listEl) return;
		listEl.empty();

		const visible = this.getVisibleItems();
		if (visible.length === 0) {
			listEl.createDiv({
				cls: 'wn-cloud-backup-empty',
				text: t('cloud.relay-empty'),
			});
			return;
		}

		for (const item of visible) {
			const rowEl = listEl.createDiv({
				cls: `wn-cloud-relay-item ${getRelayStatusClass(item.status)}`,
			});
			rowEl.toggleClass('is-selected', item.entry.path === this.selectedPath);

			const headEl = rowEl.createDiv({ cls: 'wn-cloud-relay-item-head' });
			headEl.createDiv({
				cls: 'wn-cloud-backup-item-title',
				text: item.entry.path,
			});
			headEl.createSpan({
				cls: 'wn-cloud-relay-badge',
				text: getRelayStatusLabel(item),
			});

			const metaParts = [
				formatRelayTime(item.entry.ts),
				item.entry.deviceTag,
			];
			if (isRemoteDeletionItem(item)) {
				if (item.localCharCount !== undefined) {
					metaParts.push(`${item.localCharCount} chars`);
				}
			} else {
				metaParts.push(`${item.entry.charCount} chars`);
				if (item.localCharCount !== undefined) {
					const delta = item.entry.charCount - item.localCharCount;
					const sign = delta > 0 ? '+' : '';
					metaParts.push(`Δ ${sign}${delta}`);
				}
			}
			rowEl.createDiv({
				cls: 'wn-cloud-backup-item-meta',
				text: metaParts.join(' · '),
			});

			rowEl.addEventListener('click', () => {
				this.selectedPath = item.entry.path;
				this.renderList();
				this.updateActionButtons();
				void this.renderSelectedDiff();
			});
		}
	}

	private async renderSelectedDiff(): Promise<void> {
		const diffEl = this.diffEl;
		if (!diffEl) return;
		const seq = ++this.diffRenderSeq;
		diffEl.empty();

		const item = this.getSelectedItem();
		if (!item) return;

		const requestPath = item.entry.path;
		const isStale = () => seq !== this.diffRenderSeq || !diffEl.isConnected || this.selectedPath !== requestPath;
		diffEl.createDiv({
			cls: 'wn-cloud-inline-status',
			text: t('cloud.relay-diff-loading'),
		});

		try {
			let localText = '';
			const existing = this.app.vault.getAbstractFileByPath(item.entry.path);
			if (existing instanceof TFile) {
				localText = (await this.app.vault.read(existing)).replace(/\r\n/g, '\n');
			}
			if (isStale()) return;

			if (isRemoteDeletionItem(item)) {
				diffEl.empty();
				diffEl.createDiv({
					cls: 'wn-cloud-relay-delete-banner',
					text: t('cloud.relay-diff-remote-deleted-hint'),
				});
				const previewHost = diffEl.createDiv({ cls: 'wn-cloud-relay-diff-inner' });
				await renderCloudDiff(previewHost, localText, '', {
					isCancelled: isStale,
				});
				return;
			}

			const cloudText = await this.cloudSnapshotService.readSnapshotByObjectKey(
				item.entry.objectKey,
				item.entry.digest
			);
			if (isStale()) return;

			if (item.conflictReason === 'deleted-locally-modified-remotely') {
				diffEl.empty();
				diffEl.createDiv({
					cls: 'wn-cloud-relay-delete-banner',
					text: t('cloud.relay-diff-local-deleted-hint'),
				});
				const previewHost = diffEl.createDiv({ cls: 'wn-cloud-relay-diff-inner' });
				await renderCloudDiff(previewHost, '', cloudText, {
					isCancelled: isStale,
				});
				return;
			}

			await renderCloudDiff(diffEl, localText, cloudText, {
				isCancelled: isStale,
			});
		} catch (err) {
			if (isStale()) return;
			diffEl.empty();
			diffEl.createDiv({
				cls: 'wn-cloud-inline-status mod-warning',
				text: err instanceof Error ? err.message : String(err),
			});
		}
	}

	private async pullSafeItems(): Promise<void> {
		if (this.isBusy) return;
		this.isBusy = true;
		this.updateActionButtons();
		try {
			const res = await this.relayService.syncLatestChapters({ autoApplySafe: true });
			const deletedCount = res.autoDeleted.length;
			let msg: string;
			if (res.autoApplied.length > 0 && deletedCount > 0) {
				msg = t('notice.cloud-relay-auto-synced-with-deletes', {
					count: res.autoApplied.length,
					deleted: deletedCount,
				});
			} else if (deletedCount > 0) {
				msg = t('notice.cloud-relay-auto-trashed', { count: deletedCount });
			} else {
				msg = t('notice.cloud-relay-auto-synced', { count: res.autoApplied.length });
			}
			showImportantNotice(msg);
			this.setStatus(msg);
		} catch (err) {
			this.setStatus(err instanceof Error ? err.message : String(err), true);
		} finally {
			this.isBusy = false;
			await this.refreshList();
		}
	}

	private async handleAction(action: 'overwrite' | 'save-copy' | 'keep-local' | 'trash-local'): Promise<void> {
		const selected = this.getSelectedItem();
		if (!selected || this.isBusy) return;
		this.isBusy = true;
		this.updateActionButtons();
		try {
			const res = await this.relayService.applyCloudEntry(selected.entry, action, {
				...(selected.deletedEntry ? { deletedEntry: selected.deletedEntry } : {}),
			});
			let msg: string;
			if (action === 'trash-local') {
				msg = t('notice.cloud-relay-trashed', { path: res.appliedPath ?? selected.entry.path });
			} else if (action === 'keep-local') {
				msg = selected.conflictReason === 'deleted-locally-modified-remotely'
					? t('notice.cloud-relay-kept-deleted', { path: selected.entry.path })
					: t('notice.cloud-relay-kept-local');
			} else {
				msg = t('notice.cloud-relay-applied', { path: res.appliedPath ?? selected.entry.path });
			}
			showImportantNotice(msg);
			this.setStatus(msg);
		} catch (err) {
			this.setStatus(err instanceof Error ? err.message : String(err), true);
		} finally {
			this.isBusy = false;
			await this.refreshList();
		}
	}

	onClose(): void {
		this.diffRenderSeq += 1;
		this.contentEl.empty();
	}
}
