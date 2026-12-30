import { TFile, type App } from 'obsidian';
import type { ParsedForeshadowingEntry } from '../../types/foreshadowing';
import { ChapterCard, type ChapterCardPlugin } from '../components/ChapterCard';

export interface WorkbenchCardUpdaterContext {
	app: App;
	plugin: ChapterCardPlugin;
	container: HTMLElement | null;
	isClosed: boolean;
	isReloadingBoard: boolean;
	hasPendingReload: boolean;
	sortMode: string | null;
	isChapterImportantOnly: boolean;
	isDescending: boolean;
	currentBookPath: string | null;
	currentRenderId: number;
	pendingCardUpdates: Set<string>;
	cachedForeshadowingMap: Map<string, ParsedForeshadowingEntry[]> | null;
	hasActiveFilter: (mode: 'default') => boolean;
	reloadBoard: () => Promise<void>;
	findCardElement: (filePath: string) => HTMLElement | null;
	getCardEditorElement: (card: HTMLElement) => HTMLElement | null;
	deferCardUpdateUntilBlur: (filePath: string, editorEl: HTMLElement) => void;
	handleSaveStateChange: (isSaving: boolean) => void;
}

export async function flushPendingCardUpdatesOp(ctx: WorkbenchCardUpdaterContext): Promise<void> {
	if (ctx.isClosed || !ctx.container) {
		ctx.pendingCardUpdates.clear();
		return;
	}

	if (ctx.isReloadingBoard) {
		ctx.pendingCardUpdates.clear();
		ctx.hasPendingReload = true;
		return;
	}

	if (ctx.sortMode !== 'default' || ctx.hasActiveFilter('default') || ctx.isChapterImportantOnly) {
		ctx.pendingCardUpdates.clear();
		void ctx.reloadBoard();
		return;
	}

	const pathsToProcess = Array.from(ctx.pendingCardUpdates);
	ctx.pendingCardUpdates.clear();

	const bookPathAtStart = ctx.currentBookPath;
	const renderIdAtStart = ctx.currentRenderId;

	let cardElMap: Map<string, HTMLElement> | null = null;
	if (pathsToProcess.length > 1) {
		cardElMap = new Map<string, HTMLElement>();
		const cards = ctx.container.querySelectorAll('.wn-corkboard-card');
		for (let i = 0; i < cards.length; i++) {
			const card = cards[i] as HTMLElement;
			const dp = card.getAttribute('data-path');
			if (dp) cardElMap.set(dp, card);
		}
	}

	for (const filePath of pathsToProcess) {
		if (ctx.isClosed || ctx.currentBookPath !== bookPathAtStart || ctx.currentRenderId !== renderIdAtStart) {
			return;
		}

		const oldCard = cardElMap ? (cardElMap.get(filePath) ?? null) : ctx.findCardElement(filePath);
		if (!oldCard) {
			void ctx.reloadBoard();
			return;
		}

		const editorEl = ctx.getCardEditorElement(oldCard);
		if (editorEl) {
			ctx.deferCardUpdateUntilBlur(filePath, editorEl);
			continue;
		}

		const file = ctx.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) {
			void ctx.reloadBoard();
			return;
		}

		const doc = ctx.container.ownerDocument;
		const detached = (doc.win as unknown as Window & { createDiv(cls?: string): HTMLDivElement }).createDiv();
		const cardForeshadowings = ctx.cachedForeshadowingMap?.get(filePath) || [];

		const newCard = ChapterCard.render(
			detached,
			file,
			ctx.app,
			ctx.plugin,
			cardForeshadowings,
			{
				draggable: !ctx.isDescending,
				currentBookPath: ctx.currentBookPath || '',
				onSaveStateChange: (isSaving) => { ctx.handleSaveStateChange(isSaving); }
			}
		);

		if (ctx.isClosed || ctx.currentBookPath !== bookPathAtStart || ctx.currentRenderId !== renderIdAtStart) {
			return;
		}

		if (oldCard.hasClass('is-volume-collapsed')) {
			newCard.addClass('is-volume-collapsed');
		}
		oldCard.replaceWith(newCard);
		if (cardElMap) {
			cardElMap.set(filePath, newCard);
		}
	}
}

export function getChapterMetadataKey(app: App, file: TFile): string | undefined {
	const cache = app.metadataCache.getFileCache(file);
	if (!cache) return undefined;
	try {
		return JSON.stringify(cache.frontmatter ?? null);
	} catch {
		return undefined;
	}
}

export function getLoreGraphChapterMetadataKey(app: App, file: TFile): string | undefined {
	const cache = app.metadataCache.getFileCache(file);
	if (!cache) return undefined;
	try {
		const fm = cache.frontmatter;
		if (!fm) return 'null';
		const normalized: Record<string, unknown> = { ...fm };
		if (Array.isArray(fm.lore)) {
			const names = new Set<string>();
			for (const item of fm.lore) {
				if (typeof item !== 'string') continue;
				const cleaned = item.replace(/\s*[×x]\s*\d+$/i, '').trim();
				if (cleaned) names.add(cleaned);
			}
			normalized.lore = Array.from(names).sort();
		}
		return JSON.stringify(normalized);
	} catch {
		return undefined;
	}
}
