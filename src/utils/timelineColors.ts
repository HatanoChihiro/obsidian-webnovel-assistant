import type { PendingTimelineEvent, TimelineEntry } from '../services/TimelineManager';
import { getTimelineEntryTypes } from '../services/TimelineManager';

export const TIMELINE_TYPE_THEME_COLORS = [
	'var(--color-blue)',
	'var(--color-green)',
	'var(--color-orange)',
	'var(--color-purple)',
	'var(--color-red)',
	'var(--color-cyan)',
	'var(--color-pink)',
	'var(--color-yellow)'
] as const;

export const TIMELINE_LORE_THEME_COLORS = [
	'var(--color-blue)',
	'var(--color-cyan)',
	'var(--color-green)',
	'var(--color-yellow)',
	'var(--color-orange)',
	'var(--color-red)',
	'var(--color-pink)',
	'var(--color-purple)',
	'color-mix(in srgb, var(--color-blue) 50%, var(--color-cyan) 50%)',
	'color-mix(in srgb, var(--color-cyan) 50%, var(--color-green) 50%)',
	'color-mix(in srgb, var(--color-green) 50%, var(--color-yellow) 50%)',
	'color-mix(in srgb, var(--color-yellow) 50%, var(--color-orange) 50%)',
	'color-mix(in srgb, var(--color-orange) 50%, var(--color-red) 50%)',
	'color-mix(in srgb, var(--color-red) 50%, var(--color-pink) 50%)',
	'color-mix(in srgb, var(--color-pink) 50%, var(--color-purple) 50%)',
	'color-mix(in srgb, var(--color-purple) 50%, var(--color-blue) 50%)'
] as const;

export function getTimelineLoreColor(loreName: string | undefined): string {
	const clean = loreName?.split('×')[0].trim() || '';
	if (!clean) return '';
	return TIMELINE_LORE_THEME_COLORS[stableTypeHash(clean) % TIMELINE_LORE_THEME_COLORS.length];
}

export function collectTimelineTypeOptions(
	defaultTypes: readonly string[] = [],
	entries: readonly Pick<TimelineEntry, 'type' | 'items'>[] = [],
	pendingEvents: readonly Pick<PendingTimelineEvent, 'type'>[] = []
): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	const push = (raw?: string) => {
		const trimmed = raw?.trim() || '';
		if (trimmed && !seen.has(trimmed)) {
			seen.add(trimmed);
			result.push(trimmed);
		}
	};

	for (const type of defaultTypes) push(type);
	for (const entry of entries) {
		for (const type of getTimelineEntryTypes(entry)) push(type);
	}
	for (const pending of pendingEvents) push(pending.type);
	return result;
}

export function getTimelineTypeColor(
	type: string | undefined,
	orderedTypes: readonly string[] = [],
	extraTypes: readonly string[] = []
): string {
	const clean = type?.trim() || '';
	if (!clean) return '';

	const directIdx = orderedTypes.indexOf(clean);
	if (directIdx !== -1) {
		return TIMELINE_TYPE_THEME_COLORS[directIdx % TIMELINE_TYPE_THEME_COLORS.length];
	}

	const extraPool = [...new Set(extraTypes.map(t => t.trim()).filter(t => t && !orderedTypes.includes(t)))].sort();
	const extraIdx = extraPool.indexOf(clean);
	const resolvedIdx = extraIdx !== -1
		? orderedTypes.length + extraIdx
		: orderedTypes.length + stableTypeHash(clean);
	return TIMELINE_TYPE_THEME_COLORS[resolvedIdx % TIMELINE_TYPE_THEME_COLORS.length];
}

function stableTypeHash(input: string): number {
	let hash = 0;
	for (let i = 0; i < input.length; i++) {
		hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
	}
	return Math.abs(hash);
}
