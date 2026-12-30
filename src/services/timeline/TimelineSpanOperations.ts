import type { TFile } from 'obsidian';
import { showWarningNotice } from '../PluginNoticeService';
import { t } from '../../i18n';
import {
	createTimelineEntityId,
	deepCloneSpan,
	deepFreezeEntry,
	resolveTimelineSpanIndex,
	type PendingTimelineEvent,
	type TimelineEntry,
	type TimelineSpan
} from './TimelineModel';

export interface TimelineSpanOpsContext {
	enqueue: <T>(task: () => Promise<T>) => Promise<T>;
	normalizeFolderPath: (folderPath?: string) => string;
	getTimelineFile: (folderPath?: string) => TFile | null;
	createTimelineFile: (folderPath?: string) => Promise<TFile>;
	processTimelineFile: (file: TFile, transform: (content: string) => string) => Promise<string>;
	parseEntries: (content: string, folderPath?: string) => TimelineEntry[];
	parsePendingEvents: (content: string, folderPath?: string) => PendingTimelineEvent[];
	parseSpans: (content: string) => TimelineSpan[];
	ensureStableNodeRef: (entries: TimelineEntry[], ref: string) => { resolvedRef: string; mutated: boolean };
	serializeDocument: (
		entries: readonly TimelineEntry[],
		pendingEvents: readonly PendingTimelineEvent[],
		spans: readonly TimelineSpan[]
	) => string;
	replaceSpansSection: (content: string, spans: readonly TimelineSpan[]) => string;
}

export async function addSpanOp(
	ctx: TimelineSpanOpsContext,
	input: Omit<TimelineSpan, 'id'> & { id?: string },
	folderPath?: string
): Promise<{ content: string; span: TimelineSpan }> {
	const folder = ctx.normalizeFolderPath(folderPath);
	const title = (input.title || '').trim();
	const description = input.description?.trim() || undefined;
	const startNode = (input.startNode || '').trim();
	const endNode = (input.endNode || startNode).trim();
	const type = input.type?.trim() || undefined;
	const important = input.important ? true : undefined;

	const createdSpan: TimelineSpan = {
		id: input.id?.trim() || createTimelineEntityId('sp'),
		title,
		description,
		startNode,
		endNode,
		type,
		important
	};
	const frozenSpan = deepFreezeEntry(deepCloneSpan(createdSpan));

	return ctx.enqueue(async () => {
		let file = ctx.getTimelineFile(folder);
		if (!file) file = await ctx.createTimelineFile(folder);

		let finalContent = '';
		let savedSpan = deepCloneSpan(frozenSpan);
		await ctx.processTimelineFile(file, (existing) => {
			const latestEntries = ctx.parseEntries(existing, folder);
			const pendingEvents = ctx.parsePendingEvents(existing, folder);
			const spans = ctx.parseSpans(existing);

			const startResolved = ctx.ensureStableNodeRef(latestEntries, savedSpan.startNode);
			const endResolved = ctx.ensureStableNodeRef(latestEntries, savedSpan.endNode);
			savedSpan = {
				...savedSpan,
				startNode: startResolved.resolvedRef,
				endNode: endResolved.resolvedRef || startResolved.resolvedRef
			};
			spans.push(deepCloneSpan(savedSpan));

			if (startResolved.mutated || endResolved.mutated) {
				finalContent = ctx.serializeDocument(latestEntries, pendingEvents, spans);
			} else {
				finalContent = ctx.replaceSpansSection(existing, spans);
			}
			return finalContent;
		});
		return { content: finalContent, span: deepCloneSpan(savedSpan) };
	});
}

export async function updateSpanOp(
	ctx: TimelineSpanOpsContext,
	spanId: string,
	patch: Partial<Omit<TimelineSpan, 'id'>>,
	folderPath?: string,
	expectedSpan?: TimelineSpan
): Promise<string> {
	const folder = ctx.normalizeFolderPath(folderPath);
	const frozenExpected = expectedSpan ? deepFreezeEntry(deepCloneSpan(expectedSpan)) : undefined;

	return ctx.enqueue(async () => {
		const file = ctx.getTimelineFile(folder);
		if (!file) {
			showWarningNotice(t('timeline.conflict-notice'));
			throw new Error(t('timeline.conflict-notice'));
		}

		let finalContent = '';
		await ctx.processTimelineFile(file, (existing) => {
			const latestEntries = ctx.parseEntries(existing, folder);
			const pendingEvents = ctx.parsePendingEvents(existing, folder);
			const spans = ctx.parseSpans(existing);
			const targetIdx = resolveTimelineSpanIndex(spans, spanId, frozenExpected);
			if (targetIdx === -1) {
				showWarningNotice(t('timeline.conflict-notice'));
				throw new Error(t('timeline.conflict-notice'));
			}
			const current = spans[targetIdx];
			const nextTitle = patch.title !== undefined ? patch.title.trim() : current.title;
			const nextDesc = patch.description !== undefined ? (patch.description.trim() || undefined) : current.description;
			const rawStart = patch.startNode !== undefined ? patch.startNode.trim() : current.startNode;
			const rawEnd = patch.endNode !== undefined ? patch.endNode.trim() : current.endNode;
			const nextType = patch.type !== undefined ? (patch.type.trim() || undefined) : current.type;
			const nextImportant = patch.important !== undefined ? (patch.important ? true : undefined) : current.important;

			const startResolved = ctx.ensureStableNodeRef(latestEntries, rawStart);
			const endResolved = ctx.ensureStableNodeRef(latestEntries, rawEnd || rawStart);

			spans[targetIdx] = {
				id: current.id,
				title: nextTitle,
				description: nextDesc,
				startNode: startResolved.resolvedRef,
				endNode: endResolved.resolvedRef || startResolved.resolvedRef,
				type: nextType,
				important: nextImportant
			};

			if (startResolved.mutated || endResolved.mutated) {
				finalContent = ctx.serializeDocument(latestEntries, pendingEvents, spans);
			} else {
				finalContent = ctx.replaceSpansSection(existing, spans);
			}
			return finalContent;
		});
		return finalContent;
	});
}

export async function deleteSpanOp(
	ctx: TimelineSpanOpsContext,
	spanId: string,
	folderPath?: string,
	expectedSpan?: TimelineSpan
): Promise<string> {
	const folder = ctx.normalizeFolderPath(folderPath);
	const frozenExpected = expectedSpan ? deepFreezeEntry(deepCloneSpan(expectedSpan)) : undefined;

	return ctx.enqueue(async () => {
		const file = ctx.getTimelineFile(folder);
		if (!file) {
			showWarningNotice(t('timeline.conflict-notice'));
			throw new Error(t('timeline.conflict-notice'));
		}

		let finalContent = '';
		await ctx.processTimelineFile(file, (existing) => {
			const spans = ctx.parseSpans(existing);
			const targetIdx = resolveTimelineSpanIndex(spans, spanId, frozenExpected);
			if (targetIdx === -1) {
				showWarningNotice(t('timeline.conflict-notice'));
				throw new Error(t('timeline.conflict-notice'));
			}
			spans.splice(targetIdx, 1);
			finalContent = ctx.replaceSpansSection(existing, spans);
			return finalContent;
		});
		return finalContent;
	});
}
