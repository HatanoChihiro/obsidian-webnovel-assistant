import {
	areScopesEqual,
	cloneRelationItem,
	cloneScopeBinding,
	type LoreRelationItem
} from './LoreEvolutionModel';

export interface BidirectionalTargetPlan {
	targetName: string;
	prevBiItems: LoreRelationItem[];
	nextBiItems: LoreRelationItem[];
}

export interface ApplyMirrorRelationsParams {
	sourceName: string;
	oldSourceName: string;
	prevBiItems: readonly LoreRelationItem[];
	nextBiItems: readonly LoreRelationItem[];
}

export interface ApplyMirrorRelationsResult {
	nextRelations: LoreRelationItem[];
	changed: boolean;
}

function normalizeName(name: string): string {
	return name.trim().toLowerCase();
}

function splitTargets(rawTarget: string): string[] {
	return rawTarget
		.split(/[,，、]/)
		.map(s => s.trim())
		.filter(Boolean);
}

function areRelationFieldsEqual(a: LoreRelationItem, b: LoreRelationItem): boolean {
	return a.label.trim() === b.label.trim()
		&& Boolean(a.removed) === Boolean(b.removed)
		&& Boolean(a.important) === Boolean(b.important)
		&& Boolean(a.showOnTimeline) === Boolean(b.showOnTimeline)
		&& Boolean(a.showRemovedOnTimeline) === Boolean(b.showRemovedOnTimeline)
		&& Boolean(a.bidirectional) === Boolean(b.bidirectional)
		&& areScopesEqual(a.scope, b.scope)
		&& areScopesEqual(a.removedAt, b.removedAt);
}

function buildMirrorItem(rel: LoreRelationItem, sourceName: string): LoreRelationItem {
	const mirror: LoreRelationItem = {
		label: rel.label.trim(),
		target: sourceName.trim(),
		bidirectional: true
	};
	if (rel.scope) {
		mirror.scope = cloneScopeBinding(rel.scope);
	}
	if (rel.removed) {
		mirror.removed = true;
	}
	if (rel.removedAt) {
		mirror.removedAt = cloneScopeBinding(rel.removedAt);
	}
	if (rel.showOnTimeline !== undefined) {
		mirror.showOnTimeline = rel.showOnTimeline;
	}
	if (rel.showRemovedOnTimeline !== undefined) {
		mirror.showRemovedOnTimeline = rel.showRemovedOnTimeline;
	}
	if (rel.important) {
		mirror.important = true;
	}
	return mirror;
}

function areBiListsEqual(
	prevItems: readonly LoreRelationItem[],
	nextItems: readonly LoreRelationItem[]
): boolean {
	if (prevItems.length !== nextItems.length) return false;
	for (let i = 0; i < prevItems.length; i++) {
		if (!areRelationFieldsEqual(prevItems[i], nextItems[i])) {
			return false;
		}
	}
	return true;
}

/**
 * Plans which target lore entries require bidirectional mirror synchronization.
 * Groups bidirectional relations by normalized target name (skipping blank and self references).
 */
export function planBidirectionalTargets(params: {
	sourceName: string;
	oldSourceName: string;
	previousRelations: readonly LoreRelationItem[];
	nextRelations: readonly LoreRelationItem[];
}): BidirectionalTargetPlan[] {
	const { sourceName, oldSourceName, previousRelations, nextRelations } = params;
	const normSource = normalizeName(sourceName);
	const normOldSource = normalizeName(oldSourceName);
	const isRenamed = Boolean(normOldSource && normSource && normOldSource !== normSource);

	const targetDisplayNames = new Map<string, string>();
	const prevByTarget = new Map<string, LoreRelationItem[]>();
	const nextByTarget = new Map<string, LoreRelationItem[]>();

	const collect = (items: readonly LoreRelationItem[], bucket: Map<string, LoreRelationItem[]>) => {
		for (const rel of items) {
			if (!rel.bidirectional || !rel.label.trim() || !rel.target.trim()) continue;
			for (const singleTarget of splitTargets(rel.target)) {
				const norm = normalizeName(singleTarget);
				if (!norm) continue;
				if (norm === normSource || norm === normOldSource) continue;
				if (!targetDisplayNames.has(norm)) {
					targetDisplayNames.set(norm, singleTarget);
				}
				const list = bucket.get(norm) ?? [];
				list.push({ ...cloneRelationItem(rel), target: singleTarget });
				bucket.set(norm, list);
			}
		}
	};

	collect(previousRelations, prevByTarget);
	collect(nextRelations, nextByTarget);

	const plans: BidirectionalTargetPlan[] = [];
	const allKeys = new Set<string>([...prevByTarget.keys(), ...nextByTarget.keys()]);
	for (const key of allKeys) {
		const prevBiItems = prevByTarget.get(key) ?? [];
		const nextBiItems = nextByTarget.get(key) ?? [];
		if (!isRenamed && areBiListsEqual(prevBiItems, nextBiItems)) {
			continue;
		}
		const targetName = targetDisplayNames.get(key);
		if (!targetName) continue;
		plans.push({
			targetName,
			prevBiItems,
			nextBiItems
		});
	}

	return plans;
}

/**
 * Pure mirror reconciliation for a single target lore entry's relations list.
 * - Matches previous bidirectional items 1-to-1 against target's entries pointing at `sourceName`/`oldSourceName`
 *   (preferring entries already marked `bidirectional`).
 * - Updates matching slots or existing identical `(source, label, scope)` entries in place (idempotent).
 * - Inserts new mirror items near the existing `source` relation group (or appends at end).
 * - Deletes consumed previous slots that have no replacement (handles delete and unchecking bidirectional).
 */
export function applyMirrorRelationsForTarget(
	targetRelations: readonly LoreRelationItem[],
	params: ApplyMirrorRelationsParams
): ApplyMirrorRelationsResult {
	const { sourceName, oldSourceName, prevBiItems, nextBiItems } = params;
	const cleanSource = sourceName.trim();
	const normSource = normalizeName(cleanSource);
	const normOldSource = normalizeName(oldSourceName);

	const working: LoreRelationItem[] = targetRelations.map(cloneRelationItem);
	const targetsSource = (rel: LoreRelationItem): boolean => {
		const normT = normalizeName(rel.target);
		return normT === normSource || (Boolean(normOldSource) && normT === normOldSource);
	};

	// Step 1: Identify slots matching previous bidirectional items
	const consumedIndices = new Set<number>();
	const findMatchingSlot = (candidate: LoreRelationItem, exclude: ReadonlySet<number>): number => {
		const label = candidate.label.trim();
		let fallbackIdx = -1;
		for (let i = 0; i < working.length; i++) {
			if (exclude.has(i)) continue;
			const r = working[i];
			if (!targetsSource(r)) continue;
			if (r.label.trim() !== label) continue;
			if (!areScopesEqual(r.scope, candidate.scope)) continue;
			if (r.bidirectional) {
				return i;
			}
			if (fallbackIdx === -1) {
				fallbackIdx = i;
			}
		}
		return fallbackIdx;
	};

	const prevSlots: number[] = [];
	for (const prev of prevBiItems) {
		const idx = findMatchingSlot(prev, consumedIndices);
		if (idx !== -1) {
			consumedIndices.add(idx);
			prevSlots.push(idx);
		}
	}

	// Step 2: Match next bidirectional items to either consumed previous slots or existing unconsumed duplicates
	const usedForUpdate = new Set<number>();
	const reusedIndices = new Set<number>();
	const toInsert: LoreRelationItem[] = [];
	let changed = false;

	const findExactInSet = (
		candidate: LoreRelationItem,
		allowed: ReadonlySet<number>
	): number => {
		const label = candidate.label.trim();
		let fallbackIdx = -1;
		for (const idx of allowed) {
			if (usedForUpdate.has(idx)) continue;
			const r = working[idx];
			if (r.label.trim() !== label) continue;
			if (!areScopesEqual(r.scope, candidate.scope)) continue;
			if (r.bidirectional) return idx;
			if (fallbackIdx === -1) fallbackIdx = idx;
		}
		return fallbackIdx;
	};

	for (const nextItem of nextBiItems) {
		const mirror = buildMirrorItem(nextItem, cleanSource);

		// Prefer matching one of the previously owned slots
		let targetIdx = findExactInSet(nextItem, consumedIndices);
		// Otherwise check if target already has an unconsumed identical relation (idempotent / legacy upgrade)
		if (targetIdx === -1) {
			const excludeSet = new Set<number>([...consumedIndices, ...usedForUpdate]);
			targetIdx = findMatchingSlot(nextItem, excludeSet);
		}

		if (targetIdx !== -1) {
			usedForUpdate.add(targetIdx);
			reusedIndices.add(targetIdx);
			const existing = working[targetIdx];
			if (
				!areRelationFieldsEqual(existing, mirror)
				|| normalizeName(existing.target) !== normSource
				|| existing.target.trim() !== cleanSource
			) {
				working[targetIdx] = mirror;
				changed = true;
			}
		} else {
			toInsert.push(mirror);
		}
	}

	// Step 3: Remove consumed previous slots that are no longer referenced
	const toRemove = new Set<number>();
	for (const idx of consumedIndices) {
		if (!reusedIndices.has(idx)) {
			toRemove.add(idx);
		}
	}

	if (toRemove.size === 0 && toInsert.length === 0) {
		return { nextRelations: working, changed };
	}

	// Determine insertion anchor: first removed slot, else after the last existing relation to source, else end
	let insertAfterIdx = -1;
	if (toRemove.size > 0) {
		const firstRemoved = Math.min(...toRemove);
		insertAfterIdx = firstRemoved - 1;
	} else {
		for (let i = working.length - 1; i >= 0; i--) {
			if (targetsSource(working[i])) {
				insertAfterIdx = i;
				break;
			}
		}
	}

	const nextRelations: LoreRelationItem[] = [];
	if (toInsert.length > 0 && insertAfterIdx === -1 && toRemove.size > 0) {
		nextRelations.push(...toInsert);
	}
	for (let i = 0; i < working.length; i++) {
		if (!toRemove.has(i)) {
			nextRelations.push(working[i]);
		}
		if (toInsert.length > 0 && i === insertAfterIdx) {
			nextRelations.push(...toInsert);
		}
	}
	if (toInsert.length > 0 && insertAfterIdx === -1 && toRemove.size === 0) {
		nextRelations.push(...toInsert);
	}

	return {
		nextRelations,
		changed: true
	};
}
