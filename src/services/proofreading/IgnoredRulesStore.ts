import { DEFAULT_PROOFREADING_SETTINGS } from '../../constants';
import type { ProofreadingDiagnostic } from '../../types/proofreading';
import type { AccurateCountSettings } from '../../types/settings';
import { isDiagnosticIgnored, type IgnoredContextDetails } from '../../utils/proofreadingHelpers';

export interface IgnoredRulesContext {
	isDisposed: boolean;
	ignoredWordsSet: Set<string>;
	ignoredContextsSet: Set<string>;
	ignoredContextEntriesByOriginal: Map<string, Array<{
		original: string;
		ruleId?: string;
		prefix?: string;
		suffix?: string;
	}>>;
	settings: Pick<AccurateCountSettings, 'proofreading'>;
	saveSettings: () => Promise<void>;
	notifyRefresh: () => void;
}

export function syncIgnoredSetsOp(ctx: IgnoredRulesContext): void {
	if (ctx.isDisposed) return;
	ctx.ignoredWordsSet.clear();
	for (const w of ctx.settings.proofreading?.ignoredWords ?? []) {
		if (w) ctx.ignoredWordsSet.add(w);
	}

	ctx.ignoredContextsSet.clear();
	ctx.ignoredContextEntriesByOriginal.clear();
	const contexts = ctx.settings.proofreading?.ignoredContexts;
	if (contexts) {
		for (const [key, entry] of Object.entries(contexts)) {
			if (key) ctx.ignoredContextsSet.add(key);
			if (entry && entry.original) {
				let list = ctx.ignoredContextEntriesByOriginal.get(entry.original);
				if (!list) {
					list = [];
					ctx.ignoredContextEntriesByOriginal.set(entry.original, list);
				}
				list.push({
					original: entry.original,
					ruleId: entry.ruleId,
					prefix: entry.prefix,
					suffix: entry.suffix
				});
			}
		}
	}
}

export function isDiagnosticIgnoredOp(
	ctx: IgnoredRulesContext,
	diag: ProofreadingDiagnostic,
	contextFingerprint?: string,
	contextDetails?: IgnoredContextDetails
): boolean {
	const entries = ctx.ignoredContextEntriesByOriginal.get(diag.original);
	return isDiagnosticIgnored(
		diag.original,
		contextFingerprint,
		ctx.ignoredWordsSet,
		ctx.ignoredContextsSet,
		contextDetails,
		entries
	);
}

export async function executeIgnoreWordOp(ctx: IgnoredRulesContext, word: string): Promise<void> {
	if (!word || word.trim() === '') return;
	const cleanWord = word.trim();
	if (!ctx.settings.proofreading) {
		ctx.settings.proofreading = { ...DEFAULT_PROOFREADING_SETTINGS };
	}
	if (!ctx.settings.proofreading.ignoredWords) {
		ctx.settings.proofreading.ignoredWords = [];
	}
	if (!ctx.settings.proofreading.ignoredWords.includes(cleanWord)) {
		ctx.settings.proofreading.ignoredWords.push(cleanWord);
		syncIgnoredSetsOp(ctx);
		await ctx.saveSettings();
		ctx.notifyRefresh();
	}
}

export async function executeUnignoreWordOp(ctx: IgnoredRulesContext, word: string): Promise<void> {
	if (!ctx.settings.proofreading?.ignoredWords) return;
	const idx = ctx.settings.proofreading.ignoredWords.indexOf(word);
	if (idx !== -1) {
		ctx.settings.proofreading.ignoredWords.splice(idx, 1);
		syncIgnoredSetsOp(ctx);
		await ctx.saveSettings();
		ctx.notifyRefresh();
	}
}

export async function executeIgnoreInstanceOp(
	ctx: IgnoredRulesContext,
	fingerprint: string,
	original: string,
	contextSnippet: string,
	details?: { ruleId?: string; prefix?: string; suffix?: string }
): Promise<void> {
	if (!fingerprint) return;
	if (!ctx.settings.proofreading) {
		ctx.settings.proofreading = { ...DEFAULT_PROOFREADING_SETTINGS };
	}
	if (!ctx.settings.proofreading.ignoredContexts) {
		ctx.settings.proofreading.ignoredContexts = {};
	}

	const contexts = ctx.settings.proofreading.ignoredContexts;
	const keys = Object.keys(contexts);
	if (keys.length >= 2000) {
		const oldestKey = keys.sort((a, b) => (contexts[a]?.timestamp ?? 0) - (contexts[b]?.timestamp ?? 0))[0];
		if (oldestKey) delete contexts[oldestKey];
	}

	contexts[fingerprint] = {
		original,
		context: contextSnippet,
		timestamp: Date.now(),
		ruleId: details?.ruleId,
		prefix: details?.prefix,
		suffix: details?.suffix
	};

	syncIgnoredSetsOp(ctx);
	await ctx.saveSettings();
	ctx.notifyRefresh();
}

export function getIgnoredInstancesOp(ctx: IgnoredRulesContext): Array<{
	fingerprint: string;
	original: string;
	context: string;
	timestamp: number;
	ruleId?: string;
}> {
	if (!ctx.settings.proofreading?.ignoredContexts) return [];
	const contexts = ctx.settings.proofreading.ignoredContexts;
	return Object.entries(contexts).map(([fingerprint, entry]) => ({
		fingerprint,
		original: entry.original,
		context: entry.context,
		timestamp: entry.timestamp,
		ruleId: entry.ruleId
	})).sort((a, b) => b.timestamp - a.timestamp);
}

export async function executeUnignoreInstanceOp(ctx: IgnoredRulesContext, fingerprint: string): Promise<void> {
	if (!ctx.settings.proofreading?.ignoredContexts) return;
	if (ctx.settings.proofreading.ignoredContexts[fingerprint]) {
		delete ctx.settings.proofreading.ignoredContexts[fingerprint];
		syncIgnoredSetsOp(ctx);
		await ctx.saveSettings();
		ctx.notifyRefresh();
	}
}

export async function executeClearIgnoredOp(
	ctx: IgnoredRulesContext,
	scope: 'all' | 'words' | 'contexts' = 'all'
): Promise<void> {
	if (!ctx.settings.proofreading) return;
	if (scope === 'all' || scope === 'words') {
		ctx.settings.proofreading.ignoredWords = [];
	}
	if (scope === 'all' || scope === 'contexts') {
		ctx.settings.proofreading.ignoredContexts = {};
	}
	syncIgnoredSetsOp(ctx);
	await ctx.saveSettings();
	ctx.notifyRefresh();
}
