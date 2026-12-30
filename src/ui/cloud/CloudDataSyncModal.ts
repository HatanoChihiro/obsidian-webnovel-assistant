import type { App } from 'obsidian';
import { Modal, Setting, TFile } from 'obsidian';
import { renderCloudDiff } from './cloudDiffRenderer';
import type {
	CloudDataSyncConflictItem,
	CloudDataSyncResult,
} from '../../types/cloudSnapshot';
import type { StickyNoteState } from '../../types/settings';
import type { CloudDataSyncService } from '../../services/cloud/CloudDataSyncService';
import { showImportantNotice } from '../../services/PluginNoticeService';
import { getDestructiveButtonClass } from '../../utils/ui';
import { t } from '../../i18n';

function formatSyncTime(ts: number): string {
	if (!ts || !Number.isFinite(ts)) return '-';
	const d = new Date(ts);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getItemKey(item: CloudDataSyncConflictItem): string {
	return item.kind === 'note' ? `note:${item.noteId}` : `doc:${item.docCategory ?? 'core'}:${item.path}`;
}

function isConflictItem(item: CloudDataSyncConflictItem): boolean {
	return item.kind === 'note' || item.status === 'conflict';
}

function getItemTitle(item: CloudDataSyncConflictItem): string {
	return item.kind === 'note' ? item.title : item.path;
}

function getItemBadgeLabel(item: CloudDataSyncConflictItem): string {
	if (item.kind === 'note') {
		switch (item.reason) {
			case 'editing-locally':
				return t('cloud.data-sync-status-editing');
			case 'deleted-remotely-modified-locally':
				return t('cloud.data-sync-status-deleted-remote');
			case 'deleted-locally-modified-remotely':
				return t('cloud.data-sync-status-deleted-local');
			case 'both-modified':
			default:
				return t('cloud.relay-status-conflict');
		}
	}
	switch (item.status) {
		case 'new-file':
			return t('cloud.relay-status-new');
		case 'auto-updatable':
			return t('cloud.relay-status-updatable');
		case 'conflict':
			return t('cloud.relay-status-conflict');
		case 'up-to-date':
		default:
			return t('cloud.relay-status-synced');
	}
}

function getItemStatusClass(item: CloudDataSyncConflictItem): string {
	if (item.kind === 'doc') {
		if (item.status === 'new-file') return 'is-new';
		if (item.status === 'auto-updatable') return 'is-updatable';
		if (item.status === 'conflict') return 'is-conflict';
		return 'is-up-to-date';
	}
	return 'is-conflict';
}

function formatNoteForDiff(note?: StickyNoteState): string {
	if (!note) return '';
	const header = note.title ? `${note.title}\n\n` : '';
	return `${header}${note.content ?? ''}`;
}

/**
 * 云端重要数据（便签、功能文档）手动检查与冲突对比处理弹窗
 */
export class CloudDataSyncModal extends Modal {
	private readonly syncService: CloudDataSyncService;
	private items: CloudDataSyncConflictItem[] = [];
	private selectedKey: string | null = null;
	private isBusy = false;
	private diffRenderSeq = 0;
	private readonly initialResult?: CloudDataSyncResult;

	private listEl: HTMLElement | null = null;
	private diffEl: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private syncSafeBtn: HTMLButtonElement | null = null;
	private overwriteBtn: HTMLButtonElement | null = null;
	private saveCopyBtn: HTMLButtonElement | null = null;
	private keepLocalBtn: HTMLButtonElement | null = null;

	constructor(
		app: App,
		syncService: CloudDataSyncService,
		initialResult?: CloudDataSyncResult
	) {
		super(app);
		this.syncService = syncService;
		this.initialResult = initialResult;
		this.modalEl?.addClass?.(
			'wn-plugin-modal',
			'wn-modal-content-heading',
			'wn-modal-pinned-shell',
			'wn-cloud-relay-modal',
			'wn-cloud-data-sync-modal'
		);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		const headerEl = contentEl.createDiv({ cls: 'wn-modal-pinned-header' });
		new Setting(headerEl)
			.setHeading()
			.setName(t('cloud.data-sync-modal-title'));

		const toolbar = headerEl.createDiv({ cls: 'wn-cloud-restore-toolbar' });
		const refreshBtn = toolbar.createEl('button', {
			type: 'button',
			text: t('cloud.backup-refresh-btn'),
		});
		this.syncSafeBtn = toolbar.createEl('button', {
			type: 'button',
			text: t('cloud.data-sync-pull-safe-btn'),
			cls: 'mod-cta',
		});
		this.statusEl = toolbar.createDiv({ cls: 'wn-cloud-inline-status' });

		refreshBtn.addEventListener('click', () => {
			void this.refreshList();
		});
		this.syncSafeBtn.addEventListener('click', () => {
			void this.runSafeSync();
		});

		const bodyEl = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });
		bodyEl.createDiv({
			cls: 'wn-cloud-notice-banner',
			text: t('cloud.data-sync-modal-safety-note'),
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
			void this.handleAction('overwrite');
		});

		if (this.initialResult && this.initialResult.conflicts.length > 0) {
			this.items = [...this.initialResult.conflicts];
			const visible = this.getVisibleItems();
			this.selectedKey = visible[0] ? getItemKey(visible[0]) : null;
			this.renderList();
			void this.renderSelectedDiff();
			this.updateStatusSummary();
			this.updateActionButtons();
		} else {
			this.updateActionButtons();
			void this.refreshList();
		}
	}

	private setStatus(text: string, isError = false): void {
		if (!this.statusEl) return;
		this.statusEl.setText(text);
		this.statusEl.toggleClass('mod-warning', isError);
	}

	private getVisibleItems(): CloudDataSyncConflictItem[] {
		const conflicts = this.items.filter(isConflictItem);
		return conflicts.length > 0 ? conflicts : this.items;
	}

	private updateStatusSummary(): void {
		const conflictCount = this.items.filter(isConflictItem).length;
		if (conflictCount > 0) {
			this.setStatus(t('cloud.data-sync-conflicts-count', { count: conflictCount }), true);
		} else if (this.items.length > 0) {
			this.setStatus(t('cloud.data-sync-pending-count', { count: this.items.length }));
		} else {
			this.setStatus(t('cloud.data-sync-all-synced'));
		}
	}

	private getSelectedItem(): CloudDataSyncConflictItem | null {
		if (!this.selectedKey) return null;
		return this.getVisibleItems().find(item => getItemKey(item) === this.selectedKey) ?? null;
	}

	private updateActionButtons(): void {
		const selected = this.getSelectedItem();
		const canSaveCopy = Boolean(
			selected && (selected.kind === 'doc' || selected.cloudNote !== undefined)
		);
		if (this.syncSafeBtn) {
			this.syncSafeBtn.disabled = this.isBusy;
		}
		if (this.overwriteBtn) {
			this.overwriteBtn.disabled = this.isBusy || !selected;
		}
		if (this.saveCopyBtn) {
			this.saveCopyBtn.disabled = this.isBusy || !canSaveCopy;
		}
		if (this.keepLocalBtn) {
			this.keepLocalBtn.disabled = this.isBusy || !selected;
		}
	}

	private async refreshList(): Promise<void> {
		if (this.isBusy) return;
		this.isBusy = true;
		this.updateActionButtons();
		this.setStatus(t('cloud.data-sync-loading'));
		try {
			const res = await this.syncService.syncLatestBackup({
				autoApplySafe: false,
				forceCheck: true,
			});
			this.items = res.conflicts;
			const visible = this.getVisibleItems();
			if (!this.selectedKey || !visible.some(i => getItemKey(i) === this.selectedKey)) {
				this.selectedKey = visible[0] ? getItemKey(visible[0]) : null;
			}
			this.renderList();
			void this.renderSelectedDiff();
			if (!res.backupKey) {
				this.setStatus(t('cloud.backup-list-empty'));
			} else {
				this.updateStatusSummary();
			}
		} catch (err) {
			this.setStatus(err instanceof Error ? err.message : String(err), true);
		} finally {
			this.isBusy = false;
			this.updateActionButtons();
		}
	}

	private async runSafeSync(): Promise<void> {
		if (this.isBusy) return;
		this.isBusy = true;
		this.updateActionButtons();
		this.setStatus(t('cloud.data-sync-loading'));
		try {
			const res = await this.syncService.syncLatestBackup({
				autoApplySafe: true,
				forceCheck: true,
			});
			this.items = res.conflicts;
			const visible = this.getVisibleItems();
			this.selectedKey = visible[0] ? getItemKey(visible[0]) : null;
			this.renderList();
			void this.renderSelectedDiff();

			const changedCount =
				res.historyDaysMerged +
				res.notesAdded +
				res.notesUpdated +
				res.notesDeleted +
				res.docsCreated +
				res.docsUpdated;
			const conflictCount = res.conflicts.filter(isConflictItem).length;
			if (conflictCount > 0) {
				const msg = t('cloud.data-sync-conflicts-count', { count: conflictCount });
				this.setStatus(msg, true);
				showImportantNotice(msg);
			} else if (changedCount > 0) {
				const msg = t('notice.cloud-data-sync-done', {
					history: res.historyDaysMerged,
					notes: res.notesAdded + res.notesUpdated + res.notesDeleted,
					docs: res.docsCreated + res.docsUpdated,
				});
				this.setStatus(msg);
				showImportantNotice(msg);
			} else {
				this.setStatus(t('cloud.data-sync-all-synced'));
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.setStatus(msg, true);
			showImportantNotice(msg);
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
				text: t('cloud.data-sync-all-synced'),
			});
			return;
		}

		for (const item of visible) {
			const key = getItemKey(item);
			const rowEl = listEl.createDiv({
				cls: `wn-cloud-relay-item ${getItemStatusClass(item)}`,
			});
			rowEl.toggleClass('is-selected', key === this.selectedKey);

			const headEl = rowEl.createDiv({ cls: 'wn-cloud-relay-item-head' });
			headEl.createDiv({
				cls: 'wn-cloud-backup-item-title',
				text: getItemTitle(item),
			});

			const badgesEl = headEl.createDiv({ cls: 'wn-cloud-sync-badges' });
			badgesEl.createSpan({
				cls: 'wn-cloud-sync-kind-badge',
				text: item.kind === 'note'
					? t('cloud.data-sync-kind-note')
					: item.docCategory === 'other'
						? t('cloud.data-sync-kind-other-doc')
						: t('cloud.data-sync-kind-doc'),
			});
			badgesEl.createSpan({
				cls: 'wn-cloud-relay-badge',
				text: getItemBadgeLabel(item),
			});

			const metaParts = [formatSyncTime(item.backupTs)];
			if (item.kind === 'doc') {
				metaParts.push(`${item.cloudCharCount} chars`);
				if (item.localCharCount !== undefined) {
					const delta = item.cloudCharCount - item.localCharCount;
					const sign = delta > 0 ? '+' : '';
					metaParts.push(`Δ ${sign}${delta}`);
				}
			}
			rowEl.createDiv({
				cls: 'wn-cloud-backup-item-meta',
				text: metaParts.join(' · '),
			});

			rowEl.addEventListener('click', () => {
				this.selectedKey = key;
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

		const selected = this.getSelectedItem();
		if (!selected) {
			return;
		}

		const requestKey = getItemKey(selected);
		const isStale = () => seq !== this.diffRenderSeq || !diffEl.isConnected || this.selectedKey !== requestKey;
		diffEl.createDiv({
			cls: 'wn-cloud-inline-status',
			text: t('cloud.relay-diff-loading'),
		});

		let localText = '';
		let cloudText = '';
		if (selected.kind === 'note') {
			localText = formatNoteForDiff(selected.localNote);
			cloudText = formatNoteForDiff(selected.cloudNote);
		} else {
			cloudText = selected.cloudContent;
			const file = this.app.vault.getAbstractFileByPath(selected.path);
			if (file instanceof TFile) {
				try {
					localText = (await this.app.vault.read(file)).replace(/\r\n/g, '\n');
				} catch {
					localText = '';
				}
			}
		}

		if (isStale()) return;

		await renderCloudDiff(diffEl, localText, cloudText, {
			isCancelled: isStale,
		});
	}

	private async handleAction(action: 'overwrite' | 'save-copy' | 'keep-local'): Promise<void> {
		const selected = this.getSelectedItem();
		if (!selected || this.isBusy) return;
		this.isBusy = true;
		this.updateActionButtons();
		try {
			if (selected.kind === 'note') {
				await this.syncService.resolveNoteConflict(selected, action);
			} else {
				await this.syncService.resolveDocConflict(selected, action);
			}
			const resolvedKey = getItemKey(selected);
			this.items = this.items.filter(item => getItemKey(item) !== resolvedKey);
			const visible = this.getVisibleItems();
			this.selectedKey = visible[0] ? getItemKey(visible[0]) : null;
			this.renderList();
			void this.renderSelectedDiff();
			this.updateStatusSummary();
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.setStatus(msg, true);
			showImportantNotice(msg);
		} finally {
			this.isBusy = false;
			this.updateActionButtons();
		}
	}

	onClose(): void {
		this.diffRenderSeq += 1;
		this.contentEl.empty();
	}
}
