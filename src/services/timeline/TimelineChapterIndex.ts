import type { App, TFile } from 'obsidian';
import type { WebNovelAssistantPlugin } from '../../types/plugin';
import { ChapterSorter } from '../ChapterSorter';
import {
	parseTimelineChapterList,
	type ChapterTimelineNode,
	type TimelineEntry,
	type TimelineItem
} from './TimelineModel';

export function buildChapterToTimelineNodesMap(
	app: App,
	plugin: WebNovelAssistantPlugin,
	entries: TimelineEntry[],
	folder: string,
	sourcePath: string
): { eligibleChapters: TFile[]; chapterPathToNodes: Map<string, string[]> } {
	const eligibleChapters = ChapterSorter.getAllChapters(app, plugin, folder);
	const referenceIndex = ChapterSorter.createReferenceIndex(app, plugin, folder, {
		eligibleChapters,
		sourcePath
	});
	const chapterPathToNodes = new Map<string, string[]>();

	for (const entry of entries) {
		if (entry.timePending) continue;
		const nodeTime = entry.time?.trim();
		if (!nodeTime) continue;

		const rawLinks: string[] = [];
		if (entry.items && entry.items.length > 0) {
			for (const item of entry.items) {
				if (item.chapter) {
					rawLinks.push(...parseTimelineChapterList(item.chapter));
				}
			}
		} else if (entry.chapter) {
			rawLinks.push(...parseTimelineChapterList(entry.chapter));
		}

		for (const rawLink of rawLinks) {
			const targetFile = referenceIndex.resolve(rawLink);
			if (targetFile) {
				const list = chapterPathToNodes.get(targetFile.path) || [];
				if (!list.includes(nodeTime)) {
					list.push(nodeTime);
				}
				chapterPathToNodes.set(targetFile.path, list);
			}
		}
	}

	return { eligibleChapters, chapterPathToNodes };
}

export function getTimelineNodesForChapterFile(
	app: App,
	plugin: WebNovelAssistantPlugin,
	chapterFile: TFile,
	entries: TimelineEntry[],
	folder: string,
	sourcePath: string
): ChapterTimelineNode[] {
	if (!chapterFile || !entries || entries.length === 0) return [];

	const eligibleChapters = ChapterSorter.getAllChapters(app, plugin, folder);
	const referenceIndex = ChapterSorter.createReferenceIndex(app, plugin, folder, {
		eligibleChapters,
		sourcePath
	});

	const results: ChapterTimelineNode[] = [];

	for (const entry of entries) {
		const nodeTime = entry.time?.trim() || '';
		if (!entry.timePending && !nodeTime) continue;

		const matchedItems: TimelineItem[] = [];

		if (entry.items && entry.items.length > 0) {
			for (const item of entry.items) {
				if (!item.chapter) continue;
				const links = parseTimelineChapterList(item.chapter);
				const isMatch = links.some(link => referenceIndex.resolve(link)?.path === chapterFile.path);
				if (isMatch) {
					matchedItems.push(item);
				}
			}
		} else if (entry.chapter) {
			const links = parseTimelineChapterList(entry.chapter);
			const isMatch = links.some(link => referenceIndex.resolve(link)?.path === chapterFile.path);
			if (isMatch) {
				matchedItems.push({
					description: entry.description,
					chapter: entry.chapter,
					origin: entry.origin,
					important: entry.important,
					type: entry.type
				});
			}
		}

		if (matchedItems.length > 0) {
			results.push({
				time: entry.timePending ? '' : entry.time,
				timePending: entry.timePending ? true : undefined,
				nodeId: entry.nodeId,
				type: entry.type,
				lores: entry.lores,
				items: matchedItems,
				entry
			});
		}
	}

	return results;
}
