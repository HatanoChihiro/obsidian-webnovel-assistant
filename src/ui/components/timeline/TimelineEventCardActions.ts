import type { App, TFile } from 'obsidian';
import { t } from '../../../i18n';
import type { ChapterSorterContext } from '../../../services/ChapterSorter';
import { Logger } from '../../../utils/Logger';
import {
	TimelineChapterPickerModal,
	TimelineLorePickerModal,
	TimelineTypePickerModal,
	buildTimelineChapterPickerData
} from '../../TimelineTypePickerModal';
import {
	setupStickyNoteParagraphEditor,
	teardownStickyNoteParagraphEditor
} from '../StickyNoteParagraphEditor';
import {
	focusTimelineDescriptionEnd,
	getPlaintextContent
} from './TimelineBoardTypes';

interface TimelinePickerActionBase {
	pendingInlineSaves: Set<Promise<unknown>>;
	awaitPendingInlineSaves: () => Promise<boolean>;
	onSaveStateChange: (saving: boolean) => void;
	reloadBoard: () => void;
	errorMessage: string;
}

interface TimelinePickerSaveTask {
	promise: Promise<unknown>;
	onCommitted?: () => void;
}

async function runTimelinePickerAction(
	base: TimelinePickerActionBase,
	execute: () => TimelinePickerSaveTask | null
): Promise<void> {
	if (base.pendingInlineSaves.size > 0 && !(await base.awaitPendingInlineSaves())) {
		return;
	}
	const task = execute();
	if (!task) return;
	base.onSaveStateChange(true);
	try {
		await task.promise;
		task.onCommitted?.();
	} catch (err) {
		Logger.error(base.errorMessage, err);
	} finally {
		base.onSaveStateChange(false);
		base.reloadBoard();
	}
}

/**
 * 打开时间线事件类型选择器并执行保存与刷新
 */
export function openTimelineTypePickerModal(
	options: TimelinePickerActionBase & {
		app: App;
		typeOptions: string[];
		currentType?: string;
		onSave: (nextType: string | undefined) => TimelinePickerSaveTask | null;
	}
): void {
	new TimelineTypePickerModal(options.app, {
		title: t('timeline.change-event-type'),
		typeOptions: options.typeOptions,
		currentType: options.currentType,
		onSelect: (nextType) => runTimelinePickerAction(options, () => options.onSave(nextType))
	}).open();
}

/**
 * 打开时间线事件关联设定选择器并执行保存与刷新
 */
export function openTimelineLorePickerModal(
	options: TimelinePickerActionBase & {
		app: App;
		loreOptions: string[];
		selectedLores: string[];
		onSave: (nextLores: string[]) => TimelinePickerSaveTask | null;
	}
): void {
	new TimelineLorePickerModal(options.app, {
		title: t('timeline.edit-event-lore'),
		loreOptions: options.loreOptions,
		selectedLores: options.selectedLores,
		onConfirm: (nextLores) => runTimelinePickerAction(options, () => options.onSave(nextLores))
	}).open();
}

/**
 * 打开时间线事件关联章节选择器并执行保存与刷新
 */
export function openTimelineChapterPickerModal(
	options: TimelinePickerActionBase & {
		app: App;
		plugin: ChapterSorterContext;
		bookFolder: string;
		chapterFiles: TFile[];
		currentChapterValue?: string;
		timelineFilePath?: string;
		onSave: (selectedLinkTexts: string[]) => TimelinePickerSaveTask | null;
	}
): void {
	const { chapterOptions, selectedIds } = buildTimelineChapterPickerData(
		options.app,
		options.plugin,
		options.bookFolder,
		options.chapterFiles,
		options.currentChapterValue,
		options.timelineFilePath
	);
	new TimelineChapterPickerModal(options.app, {
		title: t('timeline.link-chapters'),
		chapterOptions,
		selectedIds,
		onConfirm: (selectedLinkTexts) => runTimelinePickerAction(options, () => options.onSave(selectedLinkTexts))
	}).open();
}

/**
 * 为时间线事件描述元素绑定点击即编辑（StickyNoteParagraphEditor）交互与失焦保存队列
 */
export function bindTimelineInlineDescriptionEditor(options: {
	descEl: HTMLElement;
	getCurrentDescription: () => string;
	preserveScroll?: boolean;
	errorMessage: string;
	onSaveStateChange: (saving: boolean) => void;
	registerPendingInlineSave: (promise: Promise<boolean>) => void;
	reloadBoard: () => void;
	canSave?: () => boolean;
	saveDescription: (newVal: string) => Promise<void>;
}): void {
	const { descEl } = options;
	descEl.onclick = (e: MouseEvent) => {
		e.stopPropagation();
		if (descEl.hasClass('is-editing') || descEl.getAttribute('contenteditable') === 'plaintext-only') return;

		const currentDesc = options.getCurrentDescription();
		let prevScrollTop = 0;
		let wasNearBottom = true;
		if (options.preserveScroll) {
			prevScrollTop = descEl.scrollTop ?? 0;
			const prevScrollHeight = descEl.scrollHeight ?? 0;
			const clientHeight = descEl.clientHeight ?? 0;
			const maxScrollBefore = Math.max(0, prevScrollHeight - clientHeight);
			wasNearBottom = maxScrollBefore <= 0 || prevScrollTop >= maxScrollBefore - 8;
		}

		descEl.empty();
		descEl.removeClass('is-empty');
		descEl.addClass('is-editing');
		setupStickyNoteParagraphEditor(descEl, currentDesc);
		focusTimelineDescriptionEnd(descEl);

		if (options.preserveScroll) {
			const applyScroll = () => {
				const newMaxScroll = Math.max(0, (descEl.scrollHeight ?? 0) - (descEl.clientHeight ?? 0));
				if (wasNearBottom) {
					descEl.scrollTop = newMaxScroll;
				} else {
					descEl.scrollTop = Math.min(prevScrollTop, newMaxScroll);
				}
			};
			applyScroll();
			const ownerWindow = descEl.ownerDocument?.defaultView;
			if (ownerWindow?.requestAnimationFrame) {
				ownerWindow.requestAnimationFrame(() => {
					if (descEl.isConnected === false) return;
					applyScroll();
				});
			}
		}

		let currentSavePromise: Promise<boolean> | null = null;
		const finishEditing = (displayVal: string) => {
			teardownStickyNoteParagraphEditor(descEl);
			descEl.removeClass('is-editing');
			if (!displayVal) {
				descEl.addClass('is-empty');
				descEl.setText(t('modal.describe-event-placeholder'));
			}
		};

		const saveDesc = (): Promise<boolean> => {
			if (currentSavePromise) return currentSavePromise;

			const savePromise = (async (): Promise<boolean> => {
				const newVal = getPlaintextContent(descEl).trim();
				if (newVal === currentDesc) {
					finishEditing(currentDesc);
					return true;
				}
				if (options.canSave && !options.canSave()) {
					return false;
				}

				options.onSaveStateChange(true);
				try {
					await options.saveDescription(newVal);
					finishEditing(newVal);
					return true;
				} catch (err) {
					currentSavePromise = null;
					Logger.error(options.errorMessage, err);
					return false;
				} finally {
					options.onSaveStateChange(false);
				}
			})();

			const trackedPromise: Promise<boolean> = savePromise.finally(() => {
				if (currentSavePromise === trackedPromise) {
					currentSavePromise = null;
				}
			});
			currentSavePromise = trackedPromise;
			options.registerPendingInlineSave(currentSavePromise);

			void currentSavePromise.then((success) => {
				if (success) {
					options.reloadBoard();
				}
			});

			return currentSavePromise;
		};

		descEl.onblur = () => saveDesc();
	};
}
