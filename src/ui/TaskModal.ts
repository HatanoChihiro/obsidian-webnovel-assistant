// 限时任务新增对话框（内部仍用 Task 命名，待后续重构改为 Task）
import type { App} from 'obsidian';
import { Modal, Setting } from 'obsidian';
import type { TaskEntry, TaskType } from '../types/task';
import type { TaskManager } from '../services/TaskManager';
import { t } from '../i18n';

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export type TaskAddModalManager = Pick<TaskManager, 'loadEntries' | 'getNextPeriod' | 'getChapterWordCount'>;

export class TaskAddModal extends Modal {
	private manager: TaskAddModalManager;
	private defaultPlatform: string;
	private onSubmit: (entry: TaskEntry) => Promise<void>;
	private folderPath: string;

	constructor(
		app: App,
		manager: TaskAddModalManager,
		_defaultPeriod: number,
		defaultPlatform: string,
		onSubmit: (entry: TaskEntry) => Promise<void>,
		folderPath: string
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.manager = manager;
		this.defaultPlatform = defaultPlatform;
		this.onSubmit = onSubmit;
		this.folderPath = folderPath;
	}

	async onOpen() {
		const { contentEl, modalEl } = this;
		contentEl.empty();
		modalEl.addClass('wn-task-modal-window');
		contentEl.addClass('wn-task-modal-content');
		new Setting(contentEl).setName(t('modal.new-task')).setHeading();

		const body = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });

		const existingEntries = (await this.manager.loadEntries(this.folderPath)) || [];

		// 任务名称
		const platformContainer = body.createDiv();
		platformContainer.createEl('label', { text: t('modal.platform'), cls: 'wn-task-modal-label' });
		const platformInput = platformContainer.createEl('input', {
			attr: { placeholder: t('modal.platform-placeholder') },
			cls: 'wn-task-modal-input',
			value: this.defaultPlatform,
		});

		// 任务期数
		const periodContainer = body.createDiv();
		periodContainer.createEl('label', { text: t('modal.task-period'), cls: 'wn-task-modal-label' });
		const initialPeriod = this.manager.getNextPeriod(existingEntries, 'wordCount');
		const periodInput = periodContainer.createEl('input', {
			type: 'number',
			attr: { min: '1' },
			cls: 'wn-task-modal-input',
			value: String(initialPeriod),
		});

		const updatePeriodForType = (type: TaskType) => {
			const nextP = this.manager.getNextPeriod(existingEntries, type);
			periodInput.value = String(nextP);
		};

		// 起始时间
		const today = window.moment().format('YYYY-MM-DD');
		const nextWeek = window.moment().add(6, 'days').format('YYYY-MM-DD');

		const startContainer = body.createDiv();
		startContainer.createEl('label', { text: t('modal.start-date'), cls: 'wn-task-modal-label' });
		const startInput = startContainer.createEl('input', {
			type: 'text',
			attr: { placeholder: 'YYYY-MM-DD' },
			cls: 'wn-task-modal-input',
			value: today,
		});

		// 结束时间
		const endContainer = body.createDiv();
		endContainer.createEl('label', { text: t('modal.end-date'), cls: 'wn-task-modal-label' });
		const endInput = endContainer.createEl('input', {
			type: 'text',
			attr: { placeholder: 'YYYY-MM-DD' },
			cls: 'wn-task-modal-input',
			value: nextWeek,
		});

		// 起始时间变化时自动调整结束时间
		startInput.addEventListener('change', () => {
			const startVal = startInput.value;
			if (DATE_REGEX.test(startVal)) {
				endInput.value = window.moment(startVal).add(6, 'days').format('YYYY-MM-DD');
			}
		});

		// 任务详情
		const positionContainer = body.createDiv();
		positionContainer.createEl('label', { text: t('modal.task-position'), cls: 'wn-task-modal-label' });
		const positionInput = positionContainer.createEl('input', {
			attr: { placeholder: t('modal.task-position-placeholder') },
			cls: 'wn-task-modal-input',
		});

		// 任务类型（双徽章样式选择按钮）
		let selectedType: TaskType = 'wordCount';
		const typeContainer = body.createDiv();
		typeContainer.createEl('label', { text: t('modal.task-type'), cls: 'wn-task-modal-label' });
		const typeGroup = typeContainer.createDiv({ cls: 'wn-task-modal-type-group' });

		const wordCountBadge = typeGroup.createEl('button', {
			type: 'button',
			text: t('modal.task-type-word-count'),
			cls: 'wn-task-modal-type-option is-active',
			attr: { 'aria-pressed': 'true' }
		});
		const eventBadge = typeGroup.createEl('button', {
			type: 'button',
			text: t('modal.task-type-event'),
			cls: 'wn-task-modal-type-option',
			attr: { 'aria-pressed': 'false' }
		});

		// 字数要求
		const targetContainer = body.createDiv();
		targetContainer.createEl('label', { text: t('modal.word-target'), cls: 'wn-task-modal-label' });
		const targetInput = targetContainer.createEl('input', {
			type: 'number',
			attr: { min: '1', placeholder: t('modal.word-target-placeholder') },
			cls: 'wn-task-modal-input',
		});

		// 起始字数（显示当前值，允许修改）
		const snapshotContainer = body.createDiv();
		snapshotContainer.createEl('label', { text: t('modal.starting-word-count'), cls: 'wn-task-modal-label' });
		const currentWords = this.manager.getChapterWordCount(this.folderPath);
		const snapshotInput = snapshotContainer.createEl('input', {
			type: 'number',
			attr: { min: '0' },
			cls: 'wn-task-modal-input',
			value: String(currentWords),
		});
		snapshotContainer.createDiv({ text: t('modal.starting-word-count-hint'), cls: 'wn-task-modal-hint' });

		// 切换徽章事件
		wordCountBadge.onclick = (e) => {
			e.preventDefault();
			selectedType = 'wordCount';
			wordCountBadge.addClass('is-active');
			wordCountBadge.setAttribute('aria-pressed', 'true');
			eventBadge.removeClass('is-active');
			eventBadge.setAttribute('aria-pressed', 'false');
			targetContainer.hidden = false;
			snapshotContainer.hidden = false;
			updatePeriodForType('wordCount');
		};

		eventBadge.onclick = (e) => {
			e.preventDefault();
			selectedType = 'event';
			eventBadge.addClass('is-active');
			eventBadge.setAttribute('aria-pressed', 'true');
			wordCountBadge.removeClass('is-active');
			wordCountBadge.setAttribute('aria-pressed', 'false');
			targetContainer.hidden = true;
			snapshotContainer.hidden = true;
			updatePeriodForType('event');
		};

		// 按钮
		const btnContainer = contentEl.createDiv({ cls: 'wn-base-button-container wn-task-modal-actions wn-modal-pinned-footer' });
		const cancelBtn = btnContainer.createEl('button', { type: 'button', text: t('common.cancel') });
		cancelBtn.onclick = () => this.close();

		const submitBtn = btnContainer.createEl('button', { type: 'button', text: t('common.determine'), cls: 'mod-cta' });
		submitBtn.onclick = async () => {
			const platform = platformInput.value.trim();
			const period = parseInt(periodInput.value, 10);
			const startDate = startInput.value.trim();
			const endDate = endInput.value.trim();
			const position = positionInput.value.trim();
			
			if (!platform || period < 1 || !DATE_REGEX.test(startDate) || !DATE_REGEX.test(endDate) || endDate < startDate || !position) {
				return;
			}

			let wordTarget = 0;
			let startSnapshot = 0;

			if (selectedType === 'wordCount') {
				wordTarget = parseInt(targetInput.value, 10);
				startSnapshot = parseInt(snapshotInput.value, 10) || 0;
				if (isNaN(wordTarget) || wordTarget < 1) {
					return;
				}
			}

			const entry: TaskEntry = {
				period,
				platform,
				position,
				taskType: selectedType,
				wordTarget,
				startDate,
				endDate,
				startSnapshot,
				status: startDate <= today ? 'active' : 'notStarted',
				rawBlock: '',
			};

			await this.onSubmit(entry);
			this.close();
		};
	}

	onClose() {
		this.contentEl.empty();
	}
}
