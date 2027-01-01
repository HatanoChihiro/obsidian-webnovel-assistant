import type { App, Component, TFile, WorkspaceLeaf } from 'obsidian';
import { Modal, Setting } from 'obsidian';
import type { ParsedForeshadowingEntry } from '../../../types/foreshadowing';
import type { AccurateCountSettings } from '../../../types/settings';
import type { CharacterManager } from '../../../services/CharacterManager';
import type {
	PendingTimelineEvent,
	TimelineEntry,
	TimelineInsertAnchor,
	TimelineManager,
	TimelineSpan
} from '../../../services/TimelineManager';
import type { TimelineFormContext, TimelineFormSettings } from '../TimelineFormComponent';
import type { ChapterCardPlugin } from '../ChapterCard';
import type { TrajectoryLaneMode } from '../TrajectoryBoardRenderer';
import { getStickyNoteEditorContent } from '../StickyNoteParagraphEditor';
import { getDestructiveButtonClass } from '../../../utils/ui';
import { t } from '../../../i18n';

export const DRAG_MIME_CHAPTER = 'application/wn-chapter-path';
export const DRAG_MIME_EVENT_TIME = 'application/wn-timeline-event-time';
export const DRAG_MIME_ENTRY_INDEX = 'application/wn-timeline-entry-index';
export const DRAG_MIME_EVENT_INDEX = 'application/wn-timeline-event-index';
export const DRAG_MIME_PENDING_ID = 'application/wn-timeline-pending-id';
export const DRAG_MIME_NODE_INDEX = 'application/wn-timeline-node-index';

export type TimelineDragKind = 'node' | 'pending' | 'event' | 'chapter' | null;

export interface TimelineEventRef {
	time: string;
	itemIndex: number;
	entryIndex: number;
}

export type TimelineInsertAnchorProvider = TimelineInsertAnchor | (() => TimelineInsertAnchor);

export interface TimelineDropzoneConfig {
	pendingInsertAnchor?: TimelineInsertAnchorProvider;
	pendingInsertTarget?: { entryIndex: number; itemIndex?: number };
	acceptScheduledEventToPending?: boolean;
	allowChapterDrop?: boolean;
}

export function getTimelineDragKind(dataTransfer: DataTransfer | null): TimelineDragKind {
	if (!dataTransfer?.types) return null;
	if (dataTransfer.types.includes(DRAG_MIME_NODE_INDEX)) return 'node';
	if (dataTransfer.types.includes(DRAG_MIME_PENDING_ID)) return 'pending';
	if (dataTransfer.types.includes(DRAG_MIME_ENTRY_INDEX) || dataTransfer.types.includes(DRAG_MIME_EVENT_TIME)) return 'event';
	if (dataTransfer.types.includes(DRAG_MIME_CHAPTER)) return 'chapter';
	return null;
}

export class ConfirmDeleteEventModal extends Modal {
	constructor(
		app: App,
		private title: string,
		private onConfirm: () => void,
		private description?: string
	) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading');
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		new Setting(contentEl)
			.setHeading()
			.setName(this.title);
		if (this.description) {
			contentEl.createEl('p', { text: this.description, cls: 'wn-timeline-delete-description' });
		}

		const btnContainer = contentEl.createDiv({ cls: 'wn-base-button-container' });

		const cancelBtn = btnContainer.createEl('button', { type: 'button', text: t('common.cancel') });
		cancelBtn.onclick = () => this.close();

		const confirmBtn = btnContainer.createEl('button', {
			type: 'button',
			text: t('common.confirm'),
			cls: getDestructiveButtonClass()
		});
		confirmBtn.onclick = () => {
			this.onConfirm();
			this.close();
		};
	}

	onClose() {
		this.contentEl.empty();
	}
}

export function getPlaintextContent(el: HTMLElement): string {
	if (el.querySelector('.wn-sticky-note-editor-line')) {
		return getStickyNoteEditorContent(el);
	}
	const raw = (el.innerText !== undefined && el.innerText !== null) ? el.innerText : (el.textContent ?? '');
	return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function focusTimelineDescriptionEnd(editor: HTMLElement): void {
	editor.focus({ preventScroll: true });
	const doc = editor.ownerDocument;
	const selection = doc.defaultView?.getSelection();
	if (!selection) return;

	const range = doc.createRange();
	range.selectNodeContents(editor);
	range.collapse(false);
	selection.removeAllRanges();
	selection.addRange(range);
}

export type TimelineBoardTimelineManager = Pick<
	TimelineManager,
	| 'loadEntries'
	| 'getTimelineFile'
	| 'createTimelineFile'
	| 'syncChapterToEventItem'
	| 'moveEventItem'
	| 'deleteEntry'
	| 'updateEntry'
	| 'getTimelineFilePath'
	| 'findEntryHeadingOffset'
	| 'appendEntry'
> & Partial<Pick<
	TimelineManager,
	| 'loadDocument'
	| 'addPendingEvent'
	| 'updatePendingEvent'
	| 'deletePendingEvent'
	| 'placePendingEventIntoNode'
	| 'createNodeFromPendingEvent'
	| 'createNodeFromEventItem'
	| 'moveEventToPending'
	| 'moveEntry'
	| 'addSpan'
	| 'updateSpan'
	| 'deleteSpan'
	| 'findBrokenChapterLinks'
	| 'pruneBrokenChapterLinks'
>>;

export type TimelineBoardCharacterManager = Pick<
	CharacterManager,
	| 'getCharacterFile'
	| 'findLoreFolder'
	| 'createLoreEntry'
	| 'getLoreContent'
	| 'updateLoreContent'
	| 'getCharactersForBook'
	| 'getLoreEntriesInFileOrder'
> & Partial<Pick<
	CharacterManager,
	| 'getLoreSnapshot'
	| 'updateLoreEntry'
	| 'toggleLoreEvolutionCardImportance'
	| 'getAvailableLoreCategories'
	| 'isBorrowedLoreEntry'
>>;

export type TimelineBoardSettings = TimelineFormSettings &
	Pick<AccurateCountSettings, 'enableLorePopover' | 'enableMobileLorePopover' | 'lorePopoverCollapse' | 'enableSmartChapterSort' | 'customSortOrder'>;

export interface TimelineBoardPlugin
	extends Omit<TimelineFormContext, 'settings' | 'characterManager'>,
		Omit<ChapterCardPlugin, 'settings' | 'characterManager'> {
	settings: TimelineBoardSettings;
	timelineManager: TimelineBoardTimelineManager;
	characterManager: TimelineBoardCharacterManager;
}

export interface TimelineBoardOptions {
	app: App;
	plugin: TimelineBoardPlugin;
	ownerComponent: Component;
	sourceLeaf?: WorkspaceLeaf;
	container: HTMLElement;
	files: TFile[];
	foreshadowingMap: Map<string, ParsedForeshadowingEntry[]>;
	currentBookPath: string;
	loadedEntries?: TimelineEntry[] | null;
	loadedPendingEvents?: PendingTimelineEvent[];
	loadedSpans?: TimelineSpan[];
	currentTimelineFilter?: readonly string[];
	currentTimelineLoreFilter?: readonly string[] | Set<string>;
	onSaveStateChange: (isSaving: boolean) => void;
	reloadBoard: () => void;
	getChapterEvents: (file: TFile, fallbackMap: Map<string, string[]>) => string[];
	isDescending?: boolean;
	isUnscheduledDescending?: boolean;
	onToggleUnscheduledSort?: () => void;
	isSidebarCollapsed?: boolean;
	onToggleSidebarCollapse?: () => void;
	pendingInputDraft?: string;
	onPendingInputDraftChange?: (draft: string) => void;
	onRequestPendingInputFocus?: () => void;
	isTrajectoryMode?: boolean;
	trajectoryLaneMode?: TrajectoryLaneMode;
	onToggleTrajectoryLaneMode?: () => void;
	showTrajectoryChapterSummary?: boolean;
	onToggleTrajectoryChapterSummary?: () => void;
	onRegisterAddNodeAction?: (handler: () => Promise<void>) => void;
}
