import { getLoreLabel } from '../../i18n/data-keys';

export type LoreScopeKind =
	| 'global'
	| 'chapter'
	| 'chapter_range'
	| 'volume'
	| 'timeline'
	| 'timeline_range';

export interface LoreScopeBinding {
	kind: LoreScopeKind;
	/** Start chapter/volume/timeline node display name (human-readable) */
	start?: string;
	/** End chapter/timeline node display name for range bindings */
	end?: string;
	/** Stable timeline node ID (`wn-node`) for start node */
	nodeId?: string;
	/** Stable timeline node ID (`wn-node`) for end node */
	endNodeId?: string;
	/** True when range extends open-endedly to the final chapter / final timeline node (including future chapters) */
	openEnd?: boolean;
}

export interface LoreRelationItem {
	label: string;
	target: string;
	rawTarget?: string;
	rawLine?: string;
	/** Undefined or kind === 'global' means full-book stable relation */
	scope?: LoreScopeBinding;
	/** True when written with strikethrough (`~~...~~`) to end/remove a prior relation */
	removed?: boolean;
	/** Optional chapter or timeline node where this relation ends/is removed */
	removedAt?: LoreScopeBinding;
	/** Explicit toggle for showing on timeline; defaults to false for all scopes */
	showOnTimeline?: boolean;
	/** Independent toggle for showing the `removedAt` removal node on timeline; defaults to false */
	showRemovedOnTimeline?: boolean;
	/** Whether the projected timeline evolution card is marked important */
	important?: boolean;
	/** True when this relation is marked bidirectional (symmetric) and mirrored on target lore */
	bidirectional?: boolean;
}

export interface LoreEvolutionAttributeChange {
	key: string;
	value: string;
	/** True when written with strikethrough (`~~key~~`) to clear an attribute */
	removed?: boolean;
}

export interface LoreEvolutionStage {
	id: string;
	title: string;
	/** Undefined or kind === 'global' means an unbound free stage */
	scope?: LoreScopeBinding;
	attributes: LoreEvolutionAttributeChange[];
	note?: string;
	/** Explicit toggle for showing on timeline; defaults to false for all scopes */
	showOnTimeline?: boolean;
	/** Independent toggle for showing the `removedAt` removal node on timeline; defaults to false */
	showRemovedOnTimeline?: boolean;
	/** Whether the projected timeline evolution card is marked important */
	important?: boolean;
}

export interface LoreExitInfo {
	exited: boolean;
	/** Optional chapter/volume/timeline scope where this lore entry exits */
	scope?: LoreScopeBinding;
	/** Explicit toggle for showing exit event on timeline; defaults to false */
	showOnTimeline?: boolean;
	/** Whether the projected timeline exit card is marked important */
	important?: boolean;
}

export interface ParsedEvolutionSection {
	stages: LoreEvolutionStage[];
	heading: string;
	prose: string;
}

export const LORE_RELATION_HEADING_REGEX = /^#{2,3}\s+(?:关系|關係|関係性?|Relations?)\s*$/i;
export const LORE_EVOLUTION_HEADING_REGEX = /^#{2,3}\s+(?:演变|演變|変遷|Evolutions?)\s*$/i;

const WN_NODE_RANGE_COMMENT_REGEX = /\s*<!--\s*wn-node:\s*([a-zA-Z0-9_-]+)(?:\s*~\s*([a-zA-Z0-9_-]+))?\s*-->\s*$/;
const WN_END_NODE_COMMENT_REGEX = /\s*<!--\s*wn-end-node:\s*([a-zA-Z0-9_-]+)\s*-->\s*$/;
const WN_TIMELINE_SHOW_COMMENT_REGEX = /\s*<!--\s*wn-tl:\s*([01])\s*-->\s*$/;
const WN_END_TIMELINE_SHOW_COMMENT_REGEX = /\s*<!--\s*wn-end-tl:\s*([01])\s*-->\s*$/;
const WN_INLINE_IMPORTANT_COMMENT_REGEX = /\s*<!--\s*wn-important\s*-->\s*$/;
const WN_BIDIRECTIONAL_COMMENT_REGEX = /\s*<!--\s*wn-bi\s*-->\s*$/;
const SCOPE_SUFFIX_REGEX = /\s*[（(]\s*(章节|章節|Chapter|Ch|章|卷|Volume|Vol|巻|时间线|時間線|Timeline|タイムライン)\s*[:：]\s*([^）)]+?)\s*[）)]\s*$/i;
const RELATION_COMBINED_SUFFIX_REGEX = /\s*[（(]\s*([^）)]+?)\s*[）)]\s*$/;
const REMOVED_PREFIX_REGEX = /^(?:解除|End)\s*[:：]\s*(.+)$/i;
const RANGE_SPLIT_REGEX = /\s*(?:~|～|→|->)\s*/;

let evolutionStageSeq = 0;

export function createEvolutionStageId(): string {
	evolutionStageSeq += 1;
	return `ev_${Date.now().toString(36)}_${evolutionStageSeq.toString(36)}`;
}

export function isBoundScope(scope?: LoreScopeBinding): scope is LoreScopeBinding {
	if (!scope || scope.kind === 'global') return false;
	return Boolean(scope.start?.trim() || scope.nodeId?.trim());
}

export function cloneScopeBinding(scope?: LoreScopeBinding): LoreScopeBinding | undefined {
	if (!scope) return undefined;
	return {
		kind: scope.kind,
		...(scope.start !== undefined ? { start: scope.start } : {}),
		...(scope.end !== undefined ? { end: scope.end } : {}),
		...(scope.nodeId !== undefined ? { nodeId: scope.nodeId } : {}),
		...(scope.endNodeId !== undefined ? { endNodeId: scope.endNodeId } : {}),
		...(scope.openEnd ? { openEnd: true } : {})
	};
}

export function resolveDefaultShowOnTimeline(scope?: LoreScopeBinding, explicit?: boolean): boolean {
	if (!isBoundScope(scope)) return false;
	return explicit === true;
}

function stripInlineMetaComments(rawText: string): {
	text: string;
	showOnTimeline?: boolean;
	showRemovedOnTimeline?: boolean;
	important?: boolean;
	bidirectional?: boolean;
} {
	let working = rawText.trimEnd();
	let showOnTimeline: boolean | undefined;
	let showRemovedOnTimeline: boolean | undefined;
	let important: boolean | undefined;
	let bidirectional: boolean | undefined;

	for (let pass = 0; pass < 6; pass++) {
		const biMatch = working.match(WN_BIDIRECTIONAL_COMMENT_REGEX);
		if (biMatch) {
			bidirectional = true;
			working = working.slice(0, biMatch.index).trimEnd();
			continue;
		}
		const impMatch = working.match(WN_INLINE_IMPORTANT_COMMENT_REGEX);
		if (impMatch) {
			important = true;
			working = working.slice(0, impMatch.index).trimEnd();
			continue;
		}
		const endTlMatch = working.match(WN_END_TIMELINE_SHOW_COMMENT_REGEX);
		if (endTlMatch) {
			showRemovedOnTimeline = endTlMatch[1] === '1';
			working = working.slice(0, endTlMatch.index).trimEnd();
			continue;
		}
		const tlMatch = working.match(WN_TIMELINE_SHOW_COMMENT_REGEX);
		if (tlMatch) {
			showOnTimeline = tlMatch[1] === '1';
			working = working.slice(0, tlMatch.index).trimEnd();
			continue;
		}
		break;
	}

	return {
		text: working,
		...(showOnTimeline !== undefined ? { showOnTimeline } : {}),
		...(showRemovedOnTimeline !== undefined ? { showRemovedOnTimeline } : {}),
		...(important ? { important: true } : {}),
		...(bidirectional ? { bidirectional: true } : {})
	};
}

function formatInlineMetaComments(
	scope: LoreScopeBinding | undefined,
	showOnTimeline: boolean | undefined,
	important: boolean | undefined,
	removedAt?: LoreScopeBinding,
	showRemovedOnTimeline?: boolean,
	bidirectional?: boolean
): string {
	let comments = '';
	if (bidirectional) {
		comments += '<!-- wn-bi -->';
	}
	if (showOnTimeline === true && isBoundScope(scope)) {
		comments += '<!-- wn-tl:1 -->';
	}
	if (showRemovedOnTimeline === true && isBoundScope(removedAt)) {
		comments += '<!-- wn-end-tl:1 -->';
	}
	if (important) {
		comments += '<!-- wn-important -->';
	}
	return comments;
}

export function cloneExitInfo(exit?: LoreExitInfo): LoreExitInfo | undefined {
	if (!exit || !exit.exited) return undefined;
	return {
		exited: true,
		...(exit.scope ? { scope: cloneScopeBinding(exit.scope) } : {}),
		...(exit.showOnTimeline !== undefined ? { showOnTimeline: exit.showOnTimeline } : {}),
		...(exit.important ? { important: true } : {})
	};
}

/**
 * Parses a lore exit metadata line, e.g.:
 * - `**退场**：是`
 * - `**退场**：是（章节：第12章）<!-- wn-tl:1 --><!-- wn-important -->`
 */
export function parseExitLine(line: string): LoreExitInfo | null {
	const trimmed = line.trim();
	if (!trimmed) return null;
	const match = trimmed.match(/^(?:[-*]\s+)?(?:\*\*|__)?(?:退场|退場|Exit|Retired)(?:\*\*|__)?\s*[:：]\s*(.+)$/i);
	if (!match) return null;

	const meta = stripInlineMetaComments(match[1].trim());
	const { text: coreText, scope } = parseScopeSuffix(meta.text);
	const normCore = coreText.trim().toLowerCase();
	if (normCore === '否' || normCore === 'no' || normCore === 'false' || normCore === 'いいえ') {
		return null;
	}
	return {
		exited: true,
		...(scope ? { scope: cloneScopeBinding(scope) } : {}),
		...(meta.showOnTimeline !== undefined ? { showOnTimeline: meta.showOnTimeline } : {}),
		...(meta.important ? { important: true } : {})
	};
}

/**
 * Formats a lore exit metadata line in canonical Markdown format.
 */
export function formatExitLine(exit?: LoreExitInfo): string {
	if (!exit || !exit.exited) return '';
	const suffix = formatScopeSuffix(exit.scope);
	const metaComments = formatInlineMetaComments(exit.scope, exit.showOnTimeline, exit.important);
	return `**${getLoreLabel('exit')}**：${getLoreLabel('exitYes')}${suffix}${metaComments}`;
}

export function cloneRelationItem(rel: LoreRelationItem): LoreRelationItem {
	return {
		...rel,
		scope: cloneScopeBinding(rel.scope),
		...(rel.removedAt ? { removedAt: cloneScopeBinding(rel.removedAt) } : {})
	};
}

export function cloneEvolutionStage(stage: LoreEvolutionStage): LoreEvolutionStage {
	return {
		id: stage.id,
		title: stage.title,
		scope: cloneScopeBinding(stage.scope),
		attributes: stage.attributes.map(attr => ({ ...attr })),
		...(stage.note !== undefined ? { note: stage.note } : {}),
		...(stage.showOnTimeline !== undefined ? { showOnTimeline: stage.showOnTimeline } : {}),
		...(stage.important ? { important: true } : {})
	};
}

export function areScopesEqual(a?: LoreScopeBinding, b?: LoreScopeBinding): boolean {
	const kindA = a?.kind ?? 'global';
	const kindB = b?.kind ?? 'global';
	if (kindA !== kindB) return false;
	if (kindA === 'global') return true;
	return (a?.start?.trim() ?? '') === (b?.start?.trim() ?? '')
		&& (a?.end?.trim() ?? '') === (b?.end?.trim() ?? '')
		&& (a?.nodeId?.trim() ?? '') === (b?.nodeId?.trim() ?? '')
		&& (a?.endNodeId?.trim() ?? '') === (b?.endNodeId?.trim() ?? '')
		&& Boolean(a?.openEnd) === Boolean(b?.openEnd);
}

const OPEN_END_CHAPTER_TOKENS = new Set(['最终章', '最終章', 'final chapter']);
const OPEN_END_TIMELINE_TOKENS = new Set(['最终节点', '最終節點', 'final node', '最終ノード']);

function isOpenEndToken(token: string | undefined, kind: 'chapter' | 'timeline'): boolean {
	if (!token) return false;
	const norm = token.trim().toLowerCase();
	return kind === 'chapter'
		? OPEN_END_CHAPTER_TOKENS.has(norm)
		: OPEN_END_TIMELINE_TOKENS.has(norm);
}

/**
 * Parses trailing human-readable scope suffix and optional `<!-- wn-node: ... -->` comment.
 * Examples:
 * - `宗门大比突破（时间线：宗门大比）<!-- wn-node: nd_abc -->`
 * - `寒毒发作（时间线：秘境遇险 ~ 丹宗求药）<!-- wn-node: nd_1~nd_2 -->`
 * - `筑基期（章节：第1章 ~ 第20章）`
 * - `第一卷设定（卷：第一卷）`
 */
export function parseScopeSuffix(rawText: string): { text: string; scope?: LoreScopeBinding } {
	let working = rawText.trimEnd();
	let nodeId: string | undefined;
	let endNodeId: string | undefined;

	const nodeMatch = working.match(WN_NODE_RANGE_COMMENT_REGEX);
	if (nodeMatch) {
		nodeId = nodeMatch[1]?.trim() || undefined;
		endNodeId = nodeMatch[2]?.trim() || undefined;
		working = working.slice(0, nodeMatch.index).trimEnd();
	}

	const scopeMatch = working.match(SCOPE_SUFFIX_REGEX);
	if (!scopeMatch) {
		// Also support bare scope headings without parentheses, e.g. `时间线：节点A ~ 节点B` or `章节：第1章 ~ 第3章`
		const bareScope = parseSingleScopeClause(working, nodeId, endNodeId);
		if (bareScope) {
			return { text: '', scope: bareScope };
		}
		if (nodeId) {
			return {
				text: working.trim(),
				scope: {
					kind: endNodeId ? 'timeline_range' : 'timeline',
					nodeId,
					...(endNodeId ? { endNodeId } : {})
				}
			};
		}
		return { text: working.trim() };
	}

	const rawPrefix = scopeMatch[1].trim().toLowerCase();
	const rawBody = scopeMatch[2].trim();
	const strippedText = working.slice(0, scopeMatch.index).trim();

	const parts = rawBody.split(RANGE_SPLIT_REGEX).map(p => p.trim()).filter(Boolean);
	const start = parts[0] || '';
	const end = parts.length >= 2 ? parts[1] : undefined;

	if (rawPrefix === '卷' || rawPrefix === 'volume' || rawPrefix === 'vol' || rawPrefix === '巻') {
		return {
			text: strippedText,
			scope: start ? { kind: 'volume', start } : undefined
		};
	}

	if (rawPrefix === '时间线' || rawPrefix === '時間線' || rawPrefix === 'timeline' || rawPrefix === 'タイムライン') {
		const openEnd = isOpenEndToken(end, 'timeline');
		const resolvedEnd = openEnd ? undefined : end;
		const resolvedEndNodeId = openEnd ? undefined : endNodeId;
		const isRange = Boolean(openEnd || resolvedEnd || resolvedEndNodeId);
		return {
			text: strippedText,
			scope: (start || nodeId)
				? {
					kind: isRange ? 'timeline_range' : 'timeline',
					...(start ? { start } : {}),
					...(resolvedEnd ? { end: resolvedEnd } : {}),
					...(nodeId ? { nodeId } : {}),
					...(resolvedEndNodeId ? { endNodeId: resolvedEndNodeId } : {}),
					...(openEnd ? { openEnd: true } : {})
				}
				: undefined
		};
	}

	// Chapter / chapter range
	const openEnd = isOpenEndToken(end, 'chapter');
	const resolvedEnd = openEnd ? undefined : end;
	const isRange = Boolean(openEnd || resolvedEnd);
	return {
		text: strippedText,
		scope: start
			? {
				kind: isRange ? 'chapter_range' : 'chapter',
				start,
				...(resolvedEnd ? { end: resolvedEnd } : {}),
				...(openEnd ? { openEnd: true } : {})
			}
			: undefined
	};
}

/**
 * Formats a scope binding into human-readable Markdown suffix (plus optional `<!-- wn-node: ... -->`).
 */
export function formatScopeSuffix(scope?: LoreScopeBinding): string {
	if (!isBoundScope(scope)) return '';

	const start = scope.start?.trim() || '';
	const end = scope.end?.trim() || '';

	if (scope.kind === 'volume') {
		return start ? `（${getLoreLabel('scopeVolume')}：${start}）` : '';
	}

	if (scope.kind === 'chapter') {
		return start ? `（${getLoreLabel('scopeChapter')}：${start}）` : '';
	}

	if (scope.kind === 'chapter_range') {
		if (!start) return '';
		const endLabel = scope.openEnd ? getLoreLabel('scopeFinalChapter') : end;
		return endLabel
			? `（${getLoreLabel('scopeChapter')}：${start} ~ ${endLabel}）`
			: `（${getLoreLabel('scopeChapter')}：${start}）`;
	}

	if (scope.kind === 'timeline' || scope.kind === 'timeline_range') {
		const endLabel = scope.kind === 'timeline_range'
			? (scope.openEnd ? getLoreLabel('scopeFinalNode') : end)
			: '';
		const labelText = endLabel
			? `${start} ~ ${endLabel}`
			: start;
		const readable = labelText ? `（${getLoreLabel('scopeTimeline')}：${labelText}）` : '';
		const comment = scope.nodeId
			? (scope.kind === 'timeline_range' && !scope.openEnd && scope.endNodeId
				? `<!-- wn-node: ${scope.nodeId}~${scope.endNodeId} -->`
				: `<!-- wn-node: ${scope.nodeId} -->`)
			: '';
		return `${readable}${comment}`;
	}

	return '';
}

/**
 * Formats a concise human-readable scope badge label for UI display (without HTML comments).
 */
export function formatScopeDisplayLabel(scope?: LoreScopeBinding): string {
	if (!isBoundScope(scope)) return '';
	const start = scope.start?.trim() || '';
	const end = scope.end?.trim() || '';
	if (scope.kind === 'volume') {
		return start ? `${getLoreLabel('scopeVolume')}：${start}` : '';
	}
	if (scope.kind === 'chapter' || scope.kind === 'chapter_range') {
		if (!start) return '';
		const endLabel = scope.kind === 'chapter_range'
			? (scope.openEnd ? getLoreLabel('scopeFinalChapter') : end)
			: '';
		return endLabel
			? `${getLoreLabel('scopeChapter')}：${start} › ${endLabel}`
			: `${getLoreLabel('scopeChapter')}：${start}`;
	}
	if (scope.kind === 'timeline' || scope.kind === 'timeline_range') {
		if (!start) return '';
		const endLabel = scope.kind === 'timeline_range'
			? (scope.openEnd ? getLoreLabel('scopeFinalNode') : end)
			: '';
		return endLabel
			? `${getLoreLabel('scopeTimeline')}：${start} › ${endLabel}`
			: `${getLoreLabel('scopeTimeline')}：${start}`;
	}
	return '';
}

function stripOuterEmphasis(text: string): string {
	return text.trim().replace(/^(?:\*\*|__)+|(?:\*\*|__)+$/g, '').trim();
}

function parseSingleScopeClause(
	clause: string,
	nodeId?: string,
	endNodeId?: string
): LoreScopeBinding | undefined {
	const m = clause.trim().match(/^(章节|章節|Chapter|Ch|章|卷|Volume|Vol|巻|时间线|時間線|Timeline|タイムライン)\s*[:：]\s*(.+)$/i);
	if (!m) {
		if (nodeId) {
			return {
				kind: endNodeId ? 'timeline_range' : 'timeline',
				nodeId,
				...(endNodeId ? { endNodeId } : {})
			};
		}
		return undefined;
	}
	const rawPrefix = m[1].trim().toLowerCase();
	const rawBody = m[2].trim();
	const parts = rawBody.split(RANGE_SPLIT_REGEX).map(p => p.trim()).filter(Boolean);
	const start = parts[0] || '';
	const end = parts.length >= 2 ? parts[1] : undefined;

	if (rawPrefix === '卷' || rawPrefix === 'volume' || rawPrefix === 'vol' || rawPrefix === '巻') {
		return start ? { kind: 'volume', start } : undefined;
	}
	if (rawPrefix === '时间线' || rawPrefix === '時間線' || rawPrefix === 'timeline' || rawPrefix === 'タイムライン') {
		const openEnd = isOpenEndToken(end, 'timeline');
		const resolvedEnd = openEnd ? undefined : end;
		const resolvedEndNodeId = openEnd ? undefined : endNodeId;
		const isRange = Boolean(openEnd || resolvedEnd || resolvedEndNodeId);
		return (start || nodeId)
			? {
				kind: isRange ? 'timeline_range' : 'timeline',
				...(start ? { start } : {}),
				...(resolvedEnd ? { end: resolvedEnd } : {}),
				...(nodeId ? { nodeId } : {}),
				...(resolvedEndNodeId ? { endNodeId: resolvedEndNodeId } : {}),
				...(openEnd ? { openEnd: true } : {})
			}
			: undefined;
	}
	const openEnd = isOpenEndToken(end, 'chapter');
	const resolvedEnd = openEnd ? undefined : end;
	const isRange = Boolean(openEnd || resolvedEnd);
	return start
		? {
			kind: isRange ? 'chapter_range' : 'chapter',
			start,
			...(resolvedEnd ? { end: resolvedEnd } : {}),
			...(openEnd ? { openEnd: true } : {})
		}
		: undefined;
}

/**
 * Parses trailing relation scope suffix supporting optional start scope AND removal node (`解除：...`).
 */
export function parseRelationSuffix(rawText: string): {
	text: string;
	scope?: LoreScopeBinding;
	removedAt?: LoreScopeBinding;
} {
	let working = rawText.trimEnd();
	let endNodeId: string | undefined;
	let nodeId: string | undefined;
	let rangeEndNodeId: string | undefined;

	// Extract optional `<!-- wn-end-node: ... -->` and `<!-- wn-node: ... -->` in either order
	for (let pass = 0; pass < 2; pass++) {
		const endMatch = working.match(WN_END_NODE_COMMENT_REGEX);
		if (endMatch) {
			endNodeId = endMatch[1]?.trim() || undefined;
			working = working.slice(0, endMatch.index).trimEnd();
			continue;
		}
		const nodeMatch = working.match(WN_NODE_RANGE_COMMENT_REGEX);
		if (nodeMatch) {
			nodeId = nodeMatch[1]?.trim() || undefined;
			rangeEndNodeId = nodeMatch[2]?.trim() || undefined;
			working = working.slice(0, nodeMatch.index).trimEnd();
		}
	}

	const parenMatch = working.match(RELATION_COMBINED_SUFFIX_REGEX);
	if (parenMatch) {
		const inner = parenMatch[1].trim();
		const segments = inner.split(/\s*[｜|]\s*/).map(s => s.trim()).filter(Boolean);
		let parsedScope: LoreScopeBinding | undefined;
		let parsedRemovedAt: LoreScopeBinding | undefined;
		let recognized = false;

		for (const seg of segments) {
			const remMatch = seg.match(REMOVED_PREFIX_REGEX);
			if (remMatch) {
				const remScope = parseSingleScopeClause(remMatch[1], endNodeId);
				if (remScope) {
					parsedRemovedAt = remScope;
					recognized = true;
				}
			} else {
				const mainScope = parseSingleScopeClause(seg, nodeId, rangeEndNodeId);
				if (mainScope) {
					parsedScope = mainScope;
					recognized = true;
				}
			}
		}

		if (recognized) {
			return {
				text: working.slice(0, parenMatch.index).trim(),
				...(parsedScope ? { scope: parsedScope } : {}),
				...(parsedRemovedAt ? { removedAt: parsedRemovedAt } : {})
			};
		}
	}

	// Fallback to standard single-scope parser
	const fallback = parseScopeSuffix(rawText);
	return {
		text: fallback.text,
		...(fallback.scope ? { scope: fallback.scope } : {}),
		...(endNodeId ? { removedAt: { kind: 'timeline', nodeId: endNodeId } } : {})
	};
}

/**
 * Parses a single relation line into one or more LoreRelationItem entries.
 * Supports:
 * - `**师兄**：[[王五]]` / `- 师兄：[[王五]]`
 * - `**宿敌**：[[李四]]（时间线：宗门大比）<!-- wn-node: nd_abc -->`
 * - `~~**师徒**：[[李四]]~~（时间线：宗门大比）<!-- wn-node: nd_abc -->`
 * - `~~**师徒**：[[李四]]~~（解除：时间线：宗门大比）<!-- wn-end-node: nd_abc -->`
 * - `~~**师徒**：[[李四]]~~（时间线：拜师｜解除：时间线：宗门大比）<!-- wn-node: nd_1 --><!-- wn-end-node: nd_2 -->`
 */
export function parseRelationLine(
	line: string,
	extractTargetName: (rawTarget: string) => string
): LoreRelationItem[] | null {
	const trimmed = line.trim();
	if (!trimmed) return null;

	// Strip optional bullet prefix & trailing inline meta comments (`wn-tl`, `wn-important`)
	const withoutBullet = trimmed.replace(/^[-*]\s+/, '');
	const meta = stripInlineMetaComments(withoutBullet);
	const { text: coreText, scope, removedAt } = parseRelationSuffix(meta.text);

	let removed = Boolean(removedAt);
	let relationBody = coreText;

	// Pattern 1: Entire core wrapped in strikethrough: `~~**师徒**：[[李四]]~~` or `~~师徒：[[李四]]~~`
	const fullStrikeMatch = relationBody.match(/^~~([\s\S]+?)~~$/);
	if (fullStrikeMatch) {
		removed = true;
		relationBody = fullStrikeMatch[1].trim();
	}

	const relMatch = relationBody.match(/^([^\n:：]+?)\s*[:：]\s*(.+)$/);
	if (!relMatch) return null;

	let rawLabel = relMatch[1].trim();
	const rawTargetStr = relMatch[2].trim();

	// Pattern 2: Only label wrapped in strikethrough: `~~师徒~~：[[李四]]`
	const labelStrikeMatch = rawLabel.match(/^~~([\s\S]+?)~~$/);
	if (labelStrikeMatch) {
		removed = true;
		rawLabel = labelStrikeMatch[1].trim();
	}

	const label = stripOuterEmphasis(rawLabel);
	if (!label) return null;

	const rawTargets = rawTargetStr.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
	const items: LoreRelationItem[] = [];
	for (const rawT of rawTargets) {
		const cleanTarget = extractTargetName(rawT);
		if (cleanTarget) {
			items.push({
				label,
				target: cleanTarget,
				rawTarget: rawT,
				rawLine: line,
				...(scope ? { scope: cloneScopeBinding(scope) } : {}),
				...(removed ? { removed: true } : {}),
				...(removedAt ? { removedAt: cloneScopeBinding(removedAt) } : {}),
				...(meta.showOnTimeline !== undefined ? { showOnTimeline: meta.showOnTimeline } : {}),
				...(meta.showRemovedOnTimeline !== undefined ? { showRemovedOnTimeline: meta.showRemovedOnTimeline } : {}),
				...(meta.important ? { important: true } : {}),
				...(meta.bidirectional ? { bidirectional: true } : {})
			});
		}
	}

	return items.length > 0 ? items : null;
}

/**
 * Formats a single relation item into canonical Markdown line.
 */
export function formatRelationLine(rel: LoreRelationItem, formattedTarget: string): string {
	const label = rel.label.trim();
	const core = `**${label}**：${formattedTarget}`;
	const wrapped = rel.removed ? `~~${core}~~` : core;
	const metaComments = formatInlineMetaComments(
		rel.scope,
		rel.showOnTimeline,
		rel.important,
		rel.removed ? rel.removedAt : undefined,
		rel.removed ? rel.showRemovedOnTimeline : undefined,
		rel.bidirectional
	);

	if (rel.removed && isBoundScope(rel.removedAt)) {
		const scopePart = formatScopeDisplayLabel(rel.scope);
		const removedPart = `${getLoreLabel('scopeRemoved')}：${formatScopeDisplayLabel(rel.removedAt)}`;
		const readable = scopePart
			? `（${scopePart}｜${removedPart}）`
			: `（${removedPart}）`;

		let comments = '';
		if (rel.scope && (rel.scope.kind === 'timeline' || rel.scope.kind === 'timeline_range') && rel.scope.nodeId) {
			comments += rel.scope.kind === 'timeline_range' && rel.scope.endNodeId
				? `<!-- wn-node: ${rel.scope.nodeId}~${rel.scope.endNodeId} -->`
				: `<!-- wn-node: ${rel.scope.nodeId} -->`;
		}
		if ((rel.removedAt.kind === 'timeline' || rel.removedAt.kind === 'timeline_range') && rel.removedAt.nodeId) {
			comments += `<!-- wn-end-node: ${rel.removedAt.nodeId} -->`;
		}
		return `${wrapped}${readable}${comments}${metaComments}`;
	}

	const suffix = formatScopeSuffix(rel.scope);
	return `${wrapped}${suffix}${metaComments}`;
}

/**
 * Parses lines inside a `### 演变` / `## 演变` section (excluding the section heading itself).
 * Supports both:
 * 1. Attribute-grouped format (canonical):
 *    `#### 境界`
 *    `- 筑基期（时间线：第 1天 ~ 第 2天）<!-- wn-node: nd_1~nd_2 -->`
 *    `- 金丹期（时间线：第 3天）<!-- wn-node: nd_3 -->`
 * 2. Legacy stage-grouped format (backward compatible):
 *    `#### 初期（章节：第1章 ~ 第2章）`
 *    `- 境界：筑基期`
 */
export function parseEvolutionSection(lines: string[], heading: string = ''): ParsedEvolutionSection {
	const stages: LoreEvolutionStage[] = [];
	const proseLines: string[] = [];

	interface RawBlock {
		headingRaw: string;
		headingText: string;
		headingScope?: LoreScopeBinding;
		bodyLines: string[];
	}

	const rawBlocks: RawBlock[] = [];
	let currentBlock: RawBlock | null = null;
	let currentFence: { char: string; length: number } | null = null;

	for (const line of lines) {
		let isFenceLine = false;
		if (!currentFence) {
			const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
			if (m) {
				currentFence = { char: m[1][0], length: m[1].length };
				isFenceLine = true;
			}
		} else {
			isFenceLine = true;
			const m = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
			if (m && m[1][0] === currentFence.char && m[1].length >= currentFence.length) {
				currentFence = null;
			}
		}

		if (!isFenceLine) {
			const stageHeadingMatch = line.match(/^#{3,5}\s+(.+)$/);
			if (stageHeadingMatch) {
				const headingRaw = stageHeadingMatch[1].trim();
				const { text: headingText, scope: headingScope } = parseScopeSuffix(headingRaw);
				currentBlock = {
					headingRaw,
					headingText,
					headingScope,
					bodyLines: []
				};
				rawBlocks.push(currentBlock);
				continue;
			}
		}

		if (!currentBlock) {
			proseLines.push(line);
		} else {
			currentBlock.bodyLines.push(line);
		}
	}

	const parseLegacyStageBlock = (block: RawBlock) => {
		const attrs: LoreEvolutionAttributeChange[] = [];
		const noteLines: string[] = [];
		for (const line of block.bodyLines) {
			const trimmed = line.trim();
			if (!trimmed) {
				if (noteLines.length > 0) noteLines.push('');
				continue;
			}
			const withoutBullet = trimmed.replace(/^[-*]\s+/, '');
			const strikeOnlyMatch = withoutBullet.match(/^~~([\s\S]+?)~~$/);
			if (strikeOnlyMatch) {
				const inner = strikeOnlyMatch[1].trim();
				const colonIdx = inner.search(/[:：]/);
				const key = stripOuterEmphasis(colonIdx >= 0 ? inner.slice(0, colonIdx) : inner);
				if (key) {
					attrs.push({ key, value: '', removed: true });
					continue;
				}
			}
			const kvMatch = withoutBullet.match(/^([^\n:：]+?)\s*[:：]\s*(.*)$/);
			if (kvMatch) {
				const rawKey = kvMatch[1].trim();
				const rawVal = kvMatch[2].trim();
				const keyStrike = rawKey.match(/^~~([\s\S]+?)~~$/);
				if (keyStrike) {
					const key = stripOuterEmphasis(keyStrike[1]);
					if (key) {
						attrs.push({ key, value: '', removed: true });
						continue;
					}
				}
				const key = stripOuterEmphasis(rawKey);
				if (key) {
					attrs.push({ key, value: rawVal });
					continue;
				}
			}
			noteLines.push(line);
		}

		const note = noteLines.join('\n').trim();
		stages.push({
			id: createEvolutionStageId(),
			title: block.headingText,
			...(block.headingScope ? { scope: block.headingScope } : {}),
			attributes: attrs,
			...(note ? { note } : {})
		});
	};

	const parseAttributeGroupedBlock = (block: RawBlock) => {
		const attrKey = stripOuterEmphasis(block.headingText || block.headingRaw);
		if (!attrKey) return;

		for (const line of block.bodyLines) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			const withoutBullet = trimmed.replace(/^[-*]\s+/, '');
			const meta = stripInlineMetaComments(withoutBullet);
			const { text: afterScope, scope } = parseScopeSuffix(meta.text);

			let valPart = afterScope.trim();
			let freeTitle = '';
			if (!scope) {
				// Optional trailing free-stage label in parentheses: `魔尊（后期黑化）`
				const freeMatch = valPart.match(/^(.*?)\s*[（(]([^）)]+)[）)]\s*$/);
				if (freeMatch && freeMatch[1].trim()) {
					valPart = freeMatch[1].trim();
					freeTitle = freeMatch[2].trim();
				}
			}

			const isRemoved = /^~~[\s\S]*~~$/.test(valPart);
			const value = isRemoved ? '' : valPart;

			stages.push({
				id: createEvolutionStageId(),
				title: freeTitle,
				...(scope ? { scope } : {}),
				attributes: [{
					key: attrKey,
					value,
					...(isRemoved ? { removed: true } : {})
				}],
				...(meta.showOnTimeline !== undefined ? { showOnTimeline: meta.showOnTimeline } : {}),
				...(meta.showRemovedOnTimeline !== undefined ? { showRemovedOnTimeline: meta.showRemovedOnTimeline } : {}),
				...(meta.important ? { important: true } : {})
			});
		}
	};

	for (const block of rawBlocks) {
		if (block.headingScope) {
			parseLegacyStageBlock(block);
			continue;
		}
		// Detect whether block uses attribute-grouped lines (lines carry scope suffixes or are plain values without `key: val`)
		const nonEmptyLines = block.bodyLines.map(l => l.trim()).filter(Boolean);
		const isAttrGrouped = nonEmptyLines.length > 0 && nonEmptyLines.every(l => {
			const wb = stripInlineMetaComments(l.replace(/^[-*]\s+/, '')).text;
			const { text, scope } = parseScopeSuffix(wb);
			if (scope) return true;
			if (/^~~[\s\S]*~~$/.test(text.trim())) return true;
			// Plain value without `key：value` colon pair
			return !/^[^\n:：]+?\s*[:：]\s*.+$/.test(text.trim());
		});

		if (isAttrGrouped) {
			parseAttributeGroupedBlock(block);
		} else {
			parseLegacyStageBlock(block);
		}
	}

	return {
		stages,
		heading: heading || getLoreLabel('evolution'),
		prose: proseLines.join('\n').trim()
	};
}

/**
 * Serializes evolution changes grouped by attribute key (`### 演变` -> `#### 属性名` -> `- 新值（范围）`).
 */
export function formatEvolutionSection(
	stages: LoreEvolutionStage[],
	heading?: string,
	prose?: string
): string {
	// Group attribute changes by attribute key while preserving first-seen key order
	const groupedByAttr = new Map<string, Array<{
		value: string;
		removed?: boolean;
		scope?: LoreScopeBinding;
		freeTitle?: string;
		showOnTimeline?: boolean;
		important?: boolean;
	}>>();

	for (const stage of stages) {
		for (const attr of stage.attributes) {
			const key = attr.key.trim();
			if (!key) continue;
			const list = groupedByAttr.get(key) || [];
			list.push({
				value: attr.value.trim(),
				removed: attr.removed,
				scope: stage.scope,
				freeTitle: !isBoundScope(stage.scope) ? stage.title.trim() : '',
				showOnTimeline: stage.showOnTimeline,
				important: stage.important
			});
			groupedByAttr.set(key, list);
		}
	}

	const cleanProse = prose?.trim() || '';
	if (groupedByAttr.size === 0 && !cleanProse) {
		return '';
	}

	const sectionTitle = heading?.trim() || getLoreLabel('evolution');
	const blocks: string[] = [`### ${sectionTitle}`];

	if (cleanProse) {
		blocks.push(cleanProse);
	}

	for (const [attrKey, entries] of groupedByAttr.entries()) {
		const attrLines: string[] = [`#### ${attrKey}`];
		for (const entry of entries) {
			const core = entry.removed ? `~~${attrKey}~~` : entry.value;
			if (!core) continue;
			const metaComments = formatInlineMetaComments(entry.scope, entry.showOnTimeline, entry.important);
			if (isBoundScope(entry.scope)) {
				attrLines.push(`- ${core}${formatScopeSuffix(entry.scope)}${metaComments}`);
			} else if (entry.freeTitle) {
				attrLines.push(`- ${core}（${entry.freeTitle}）${metaComments}`);
			} else {
				attrLines.push(`- ${core}${metaComments}`);
			}
		}
		if (attrLines.length > 1) {
			blocks.push(attrLines.join('\n'));
		}
	}

	return blocks.length > 1 ? blocks.join('\n\n') : '';
}
