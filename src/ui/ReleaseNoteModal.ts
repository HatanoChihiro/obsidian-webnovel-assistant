import { Modal, Setting, type App } from 'obsidian';
import { t } from '../i18n';
import {
	parseTextWithUrl,
	splitReleaseNoteBlocks,
	type ReleaseAnnouncementConfig,
} from '../services/ReleaseAnnouncementService';

/**
 * 版本更新公告弹窗
 * 在用户未看过当前公告 ID 时弹出一次，支持自动适配当前语言。
 */
export class ReleaseNoteModal extends Modal {
	private acknowledged = false;
	private suppressAcknowledgeOnClose = false;

	constructor(
		app: App,
		private readonly announcement: ReleaseAnnouncementConfig,
		private readonly onAcknowledge: () => void
	) {
		super(app);
		this.modalEl.addClass(
			'wn-plugin-modal',
			'wn-modal-content-heading',
			'wn-modal-pinned-shell',
			'wn-release-note-modal'
		);
	}

	/**
	 * 插件卸载时静默关闭，不将未读公告标记为已读。
	 */
	closeWithoutAcknowledge(): void {
		this.suppressAcknowledgeOnClose = true;
		this.close();
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl)
			.setHeading()
			.setName(t(this.announcement.titleKey, { version: this.announcement.versionLabel }));

		const bodyEl = contentEl.createDiv({ cls: 'wn-modal-scroll-body wn-release-note-body' });
		const blocks = splitReleaseNoteBlocks(t(this.announcement.bodyKey));
		blocks.forEach((lines, blockIndex) => {
			const isClosing = blockIndex === blocks.length - 1 && blocks.length > 1;
			const blockEl = bodyEl.createDiv({
				cls: isClosing ? 'wn-release-note-block wn-release-note-closing' : 'wn-release-note-block',
			});
			for (const line of lines) {
				const pEl = blockEl.createEl('p', { cls: 'wn-release-note-line' });
				const segments = parseTextWithUrl(line, this.announcement.websiteUrl);
				for (const segment of segments) {
					if (segment.type === 'link') {
						pEl.createEl('a', {
							cls: 'external-link wn-release-note-link',
							text: segment.value,
							attr: {
								href: segment.value,
								target: '_blank',
								rel: 'noopener noreferrer',
							},
						});
					} else {
						pEl.appendText(segment.value);
					}
				}
			}
		});

		const footerEl = contentEl.createDiv({ cls: 'wn-modal-pinned-footer wn-release-note-footer' });
		if (this.announcement.changelogUrl && this.announcement.changelogKey) {
			footerEl.createEl('a', {
				cls: 'wn-release-note-changelog-btn',
				text: t(this.announcement.changelogKey),
				attr: {
					href: this.announcement.changelogUrl,
					target: '_blank',
					rel: 'noopener noreferrer',
				},
			});
		}
		const confirmBtn = footerEl.createEl('button', {
			cls: 'mod-cta wn-release-note-confirm-btn',
			text: t(this.announcement.confirmKey),
			attr: { type: 'button' },
		});
		confirmBtn.addEventListener('click', () => {
			this.close();
		});
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.suppressAcknowledgeOnClose && !this.acknowledged) {
			this.acknowledged = true;
			this.onAcknowledge();
		}
	}
}
