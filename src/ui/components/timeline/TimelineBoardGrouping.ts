import type { TFile } from 'obsidian';
import type { TimelineEntry } from '../../../services/TimelineManager';
import type { TimelineEventRef } from './TimelineBoardTypes';

export interface TimelineChapterGroupingParams {
	files: TFile[];
	timelineFile: TFile | null;
	displayEntries: TimelineEntry[];
	entryIndexByEntry: Map<TimelineEntry, number>;
	displayPositionByEntryIndex: Map<number, number>;
	chapterToEventMap: Map<string, TimelineEventRef[]>;
	getChapterEvents: (file: TFile, fallbackMap: Map<string, string[]>) => string[];
}

export function eventRefKey(event: TimelineEventRef): string {
	return `${event.entryIndex}|${event.itemIndex}`;
}

export function groupTimelineChapters(
	params: TimelineChapterGroupingParams
): { unscheduled: TFile[]; fileGroups: Map<string, TFile[]> } {
	const {
		files,
		timelineFile,
		displayEntries,
		entryIndexByEntry,
		displayPositionByEntryIndex,
		chapterToEventMap,
		getChapterEvents
	} = params;

	const unscheduled: TFile[] = [];
	const fileGroups = new Map<string, TFile[]>();
	let displayEntryByTime: Map<string, TimelineEntry> | null = null;
	if (!timelineFile && displayEntries.length > 0) {
		displayEntryByTime = new Map<string, TimelineEntry>();
		for (const candidate of displayEntries) {
			if (!displayEntryByTime.has(candidate.time)) {
				displayEntryByTime.set(candidate.time, candidate);
			}
		}
	}

	for (const file of files) {
		let eventsFromMD: TimelineEventRef[] = chapterToEventMap.get(file.path) || [];

		if (!timelineFile && eventsFromMD.length === 0) {
			const fmEvents = getChapterEvents(file, new Map());
			eventsFromMD = fmEvents.flatMap(time => {
				const entry = displayEntryByTime?.get(time);
				const entryIndex = entry ? entryIndexByEntry.get(entry) : undefined;
				return entryIndex === undefined ? [] : [{ time, itemIndex: 0, entryIndex }];
			});
		}

		if (eventsFromMD.length > 1 && displayEntries.length > 0) {
			eventsFromMD.sort((a, b) => {
				const idxA = displayPositionByEntryIndex.get(a.entryIndex) ?? -1;
				const idxB = displayPositionByEntryIndex.get(b.entryIndex) ?? -1;
				if (idxA !== -1 && idxB !== -1) {
					if (idxA !== idxB) return idxA - idxB;
					return (a.itemIndex || 0) - (b.itemIndex || 0);
				}
				return 0;
			});
		}

		if (eventsFromMD.length === 0) {
			unscheduled.push(file);
		} else if (eventsFromMD.length === 2) {
			const e1 = eventsFromMD[0];
			const e2 = eventsFromMD[1];

			if (e1.entryIndex === e2.entryIndex) {
				if (Math.abs((e1.itemIndex || 0) - (e2.itemIndex || 0)) === 1) {
					const minIdx = Math.min(e1.itemIndex || 0, e2.itemIndex || 0);
					const maxIdx = Math.max(e1.itemIndex || 0, e2.itemIndex || 0);
					const key = `GAP|${e1.entryIndex}|${minIdx}|${maxIdx}`;
					if (!fileGroups.has(key)) fileGroups.set(key, []);
					fileGroups.get(key)!.push(file);
					continue;
				}
			} else {
				const idx1 = displayPositionByEntryIndex.get(e1.entryIndex) ?? -1;
				const idx2 = displayPositionByEntryIndex.get(e2.entryIndex) ?? -1;
				if (idx1 !== -1 && idx2 !== -1 && Math.abs(idx1 - idx2) === 1) {
					const firstIdx = Math.min(idx1, idx2);
					const secondIdx = Math.max(idx1, idx2);
					const firstEntry = displayEntries[firstIdx];
					const secondEntry = displayEntries[secondIdx];
					const firstItemCount = firstEntry.items && firstEntry.items.length > 0 ? firstEntry.items.length : 1;
					const secondItemCount = secondEntry.items && secondEntry.items.length > 0 ? secondEntry.items.length : 1;

					const firstEvt = firstIdx === idx1 ? e1 : e2;
					const secondEvt = firstIdx === idx1 ? e2 : e1;

					if (
						((firstEvt.itemIndex || 0) === firstItemCount - 1 && (secondEvt.itemIndex || 0) === 0) ||
						((secondEvt.itemIndex || 0) === secondItemCount - 1 && (firstEvt.itemIndex || 0) === 0)
					) {
						const key = `GAP|${firstEvt.entryIndex}|${secondEvt.entryIndex}`;
						if (!fileGroups.has(key)) fileGroups.set(key, []);
						fileGroups.get(key)!.push(file);
						continue;
					}
				}
			}

			const firstEvent = eventsFromMD[0];
			const key = eventRefKey(firstEvent);
			if (!fileGroups.has(key)) fileGroups.set(key, []);
			fileGroups.get(key)!.push(file);
		} else {
			const firstEvent = eventsFromMD[0];
			const key = eventRefKey(firstEvent);
			if (!fileGroups.has(key)) fileGroups.set(key, []);
			fileGroups.get(key)!.push(file);
		}
	}

	return { unscheduled, fileGroups };
}
