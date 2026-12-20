import { t } from '../i18n';
import type { WorkbenchBoardId } from '../types/settings';

export const WORKBENCH_BOARD_IDS: readonly WorkbenchBoardId[] = [
	'default',
	'lore',
	'timeline',
	'foreshadowing',
	'task',
	'journey'
] as const;

export const WORKBENCH_BOARD_LABEL_KEYS: Record<WorkbenchBoardId, string> = {
	default: 'corkboard.sort-default',
	lore: 'corkboard.sort-lore',
	timeline: 'corkboard.sort-timeline',
	foreshadowing: 'corkboard.sort-foreshadowing',
	task: 'view.task',
	journey: 'corkboard.sort-journey'
};

export function getWorkbenchBoardLabel(boardId: WorkbenchBoardId): string {
	return t(WORKBENCH_BOARD_LABEL_KEYS[boardId]);
}
