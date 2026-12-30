import { MarkdownRenderer, type Component, setIcon, setTooltip, type App, type TFile, type CachedMetadata } from 'obsidian';
import { t } from '../../i18n';
import type { AccurateCountSettings } from '../../types/settings';
import type { LoreEntry, LoreSnapshot, CharacterManager } from '../../services/CharacterManager';
import { cleanLoreHeading } from '../../services/CharacterManager';
import { isBoundScope } from '../../services/lore/LoreEvolutionModel';
import {
	buildLoreProgressContext,
	resolveEffectiveLoreState,
	type LoreProgressContext
} from '../../services/lore/LoreEvolutionService';
import type { TimelineManager } from '../../services/TimelineManager';
import type { TimelineEntry } from '../../services/timeline/TimelineModel';
import type { WebNovelAssistantPlugin } from '../../types/plugin';
import { smartLocateAndHighlight } from '../../utils/leaf';
import { isExplicitSingleFileLoreContent, isSingleFileLoreFrontmatter } from '../../utils/validation';
import { injectSoftBreakIndentPlaceholders } from '../../utils/softBreakIndent';
import { createCardImportanceButton } from './CardImportanceButton';
import type { LoreEditTabId } from '../LoreEditModal';
import {
	attachInlineEvolutionExpanders,
	buildEffectiveMarkdownChunk,
	renderLoreEvolutionStatusBar
} from './lore/LoreCardEvolutionPanel';

export interface LoreCardRendererPlugin {
	app: App;
	settings: Pick<AccurateCountSettings, 'lorePopoverCollapse'> & Partial<AccurateCountSettings>;
	cacheManager?: Partial<WebNovelAssistantPlugin['cacheManager']>;
	timelineManager?: Partial<Pick<TimelineManager, 'loadEntries' | 'getTimelineFile'>>;
	characterManager: {
		toggleLoreImportance?: (entry: LoreEntry) => Promise<boolean>;
		getLoreSnapshot?: CharacterManager['getLoreSnapshot'];
		getBookPathForFile?: CharacterManager['getBookPathForFile'];
	};
}

/** 解析后的词条正文：待渲染的 Markdown 片段与提取出的别名列表 */
export interface ResolvedLoreBody {
	/** 已剥离别名声明行与重要标记的 Markdown 正文（不含标题行） */
	chunk: string;
	/** 别名（大纲模式取别名行，单文件模式合并 Frontmatter 与正文别名行） */
	aliases: string[];
}

interface LoreFileSnapshot {
	content: string;
	lines: string[];
	metadata: CachedMetadata | null;
	sections: Map<string, { start: number; end: number }>;
	isExplicitSingleFile: boolean;
}

/** Shared only during a card-render batch; the caller clears it when the batch ends. */
export type LoreBodyReadCache = Map<TFile, { mtime: number; generation: number; read: Promise<LoreFileSnapshot> }>;

/** 词条正文解析结果缓存上限（条目数） */
const LORE_BODY_CACHE_LIMIT = 200;

interface AliasBadgeLayoutJob {
	prepare: () => void;
	measure: () => void;
	apply: () => void;
	clearQueued: () => void;
}

/**
 * 卡片头部动作按钮的统一规格（展开/编辑按钮共用，避免重复类名提权）
 * 独立类名承载尺寸与交互，可访问性属性由调用方补充
 */
export const LORE_CARD_ACTION_BTN_CLASS = 'wn-lore-card-action-btn';
export const LORE_CARD_EDIT_BTN_CLASS = `${LORE_CARD_ACTION_BTN_CLASS} wn-lore-card-edit-btn`;
export const LORE_CARD_EXPAND_BTN_CLASS = `${LORE_CARD_ACTION_BTN_CLASS} wn-lore-card-expand-btn clickable-icon`;

export class LoreCardRenderer {
	private static readonly aliasBadgeCleanups = new WeakMap<HTMLElement, () => void>();
	private static readonly componentCleanups = new WeakMap<Component, Set<() => void>>();
	private static aliasLayoutSchedulers = new WeakMap<Window, {
		rafId: number | null;
		jobs: Set<AliasBadgeLayoutJob>;
	}>();
	private static aliasResizeObservers = new WeakMap<Window, {
		observer: ResizeObserver;
		callbacks: Map<HTMLElement, () => void>;
	}>();
	private static trackedAliasWindows = new Set<Window>();

	/**
	 * 词条正文解析缓存：键为 `文件路径\u0000词条标题`。
	 * 命中后可直接复用 Markdown 片段，避免卡片与悬停预览重复读取与解析同一词条。
	 * 以文件修改时间为新鲜度凭据，文件被修改时对应文件的全部缓存立即失效。
	 */
	private static readonly loreBodyCache = new Map<string, { chunk: string; aliases: string[]; mtime: number; file: TFile }>();

	private static getCacheKey(entry: LoreEntry): string {
		return `${entry.file.path}\u0000${entry.heading}`;
	}

	private static getEntryMtime(file: TFile): number {
		return file.stat?.mtime ?? 0;
	}

	private static clearGeneration = 0;

	/** 清空词条正文解析缓存；传入文件时仅清空该文件的全部词条缓存 */
	static clearLoreBodyCache(file?: TFile): void {
		LoreCardRenderer.clearGeneration++;
		if (!file) {
			LoreCardRenderer.loreBodyCache.clear();
			for (const win of Array.from(LoreCardRenderer.trackedAliasWindows)) {
				const sched = LoreCardRenderer.aliasLayoutSchedulers.get(win);
				if (sched && sched.rafId !== null) {
					win.cancelAnimationFrame?.(sched.rafId);
					sched.rafId = null;
				}
				sched?.jobs.clear();
				const ro = LoreCardRenderer.aliasResizeObservers.get(win);
				ro?.observer.disconnect();
				ro?.callbacks.clear();
			}
			LoreCardRenderer.aliasLayoutSchedulers = new WeakMap();
			LoreCardRenderer.aliasResizeObservers = new WeakMap();
			LoreCardRenderer.trackedAliasWindows.clear();
			return;
		}
		const prefix = `${file.path}\u0000`;
		for (const key of Array.from(LoreCardRenderer.loreBodyCache.keys())) {
			if (key.startsWith(prefix)) LoreCardRenderer.loreBodyCache.delete(key);
		}
	}

	private static readCache(entry: LoreEntry): ResolvedLoreBody | null {
		const key = LoreCardRenderer.getCacheKey(entry);
		const cached = LoreCardRenderer.loreBodyCache.get(key);
		if (!cached) return null;
		if (cached.file !== entry.file || cached.mtime !== LoreCardRenderer.getEntryMtime(entry.file)) {
			LoreCardRenderer.loreBodyCache.delete(key);
			return null;
		}
		// 命中后重新插入，维持 Map 的插入序即最近使用序
		LoreCardRenderer.loreBodyCache.delete(key);
		LoreCardRenderer.loreBodyCache.set(key, cached);
		return { chunk: cached.chunk, aliases: [...cached.aliases] };
	}

	private static writeCache(
		entry: LoreEntry,
		resolved: ResolvedLoreBody,
		expectedMtime: number,
		targetFile: TFile
	): void {
		if (expectedMtime <= 0) return;
		if (entry.file !== targetFile) return;
		if (LoreCardRenderer.getEntryMtime(entry.file) !== expectedMtime) return;

		const key = LoreCardRenderer.getCacheKey(entry);
		LoreCardRenderer.loreBodyCache.delete(key);
		LoreCardRenderer.loreBodyCache.set(key, {
			chunk: resolved.chunk,
			aliases: [...resolved.aliases],
			mtime: expectedMtime,
			file: targetFile
		});
		while (LoreCardRenderer.loreBodyCache.size > LORE_BODY_CACHE_LIMIT) {
			const oldest = LoreCardRenderer.loreBodyCache.keys().next();
			if (oldest.done) break;
			LoreCardRenderer.loreBodyCache.delete(oldest.value);
		}
	}

	/**
	 * 解析词条正文（切片 + 别名提取 + 标记清理），供卡片正文与悬停预览共用。
	 * 解析结果按 文件修改时间 缓存，同一词条重复渲染不再重新读取与解析。
	 */
	static async resolveLoreBody(entry: LoreEntry, app: App, reads?: LoreBodyReadCache): Promise<ResolvedLoreBody> {
		const cached = LoreCardRenderer.readCache(entry);
		if (cached) return cached;

		const targetFile = entry.file;
		const expectedMtime = LoreCardRenderer.getEntryMtime(targetFile);
		const capturedGeneration = LoreCardRenderer.clearGeneration;

		const resolved = await LoreCardRenderer.parseLoreBody(entry, app, reads);
		if (capturedGeneration === LoreCardRenderer.clearGeneration) {
			LoreCardRenderer.writeCache(entry, resolved, expectedMtime, targetFile);
		}
		return resolved;
	}

	private static parseLoreSectionsFromLines(lines: string[]): Map<string, { start: number; end: number }> {
		const sections = new Map<string, { start: number; end: number }>();
		let frontmatterEndLine = -1;
		if (lines.length > 0 && (lines[0] === '---' || lines[0] === '---\r')) {
			for (let i = 1; i < lines.length; i++) {
				if (lines[i] === '---' || lines[i] === '---\r') {
					frontmatterEndLine = i;
					break;
				}
			}
		}

		const headings: Array<{ level: 1 | 2; title: string; line: number }> = [];
		let currentFence: { char: string; length: number } | null = null;
		const startScanLine = frontmatterEndLine !== -1 ? frontmatterEndLine + 1 : 0;

		for (let i = startScanLine; i < lines.length; i++) {
			const line = lines[i].replace(/\r$/, '');
			if (!currentFence) {
				const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})/);
				if (fenceMatch) {
					currentFence = { char: fenceMatch[1][0], length: fenceMatch[1].length };
					continue;
				}
			} else {
				const fenceEnd = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
				if (fenceEnd && fenceEnd[1][0] === currentFence.char && fenceEnd[1].length >= currentFence.length) {
					currentFence = null;
				}
				continue;
			}

			const hMatch = line.match(/^(#{1,2})\s+(.+?)\s*#*$/);
			if (hMatch) {
				const level = hMatch[1].length as 1 | 2;
				headings.push({ level, title: hMatch[2].trim(), line: i });
			}
		}

		let end = -1;
		for (let i = headings.length - 1; i >= 0; i--) {
			const h = headings[i];
			if (h.level === 2) {
				sections.set(cleanLoreHeading(h.title), { start: h.line + 1, end });
			}
			end = h.line;
		}

		return sections;
	}

	private static async readLoreFile(file: TFile, app: App, reads?: LoreBodyReadCache): Promise<LoreFileSnapshot> {
		const mtime = LoreCardRenderer.getEntryMtime(file);
		const generation = LoreCardRenderer.clearGeneration;
		const cached = reads?.get(file);
		if (mtime > 0 && cached?.mtime === mtime && cached.generation === generation) return cached.read;
		const read = app.vault.cachedRead(file).then(content => {
			const metadata = app.metadataCache.getFileCache(file);
			const lines = content.split('\n');
			const isExplicitSingleFile = isExplicitSingleFileLoreContent(content, metadata?.frontmatter);
			const sections = isExplicitSingleFile
				? new Map<string, { start: number; end: number }>()
				: LoreCardRenderer.parseLoreSectionsFromLines(lines);
			return { content, lines, metadata, sections, isExplicitSingleFile };
		});
		if (mtime > 0) reads?.set(file, { mtime, generation, read });
		try {
			return await read;
		} catch (error) {
			if (reads?.get(file)?.read === read) reads.delete(file);
			throw error;
		}
	}

	private static async parseLoreBody(entry: LoreEntry, app: App, reads?: LoreBodyReadCache): Promise<ResolvedLoreBody> {
		const snapshot = await LoreCardRenderer.readLoreFile(entry.file, app, reads);
		const fileContent = snapshot.content;
		const fileCache = snapshot.metadata;

		let chunk = '';
		const aliases: string[] = [];

		const section = snapshot.sections.get(cleanLoreHeading(entry.heading));
		if (section) {
			const slice = section.end === -1 ? snapshot.lines.slice(section.start) : snapshot.lines.slice(section.start, section.end);
			const rawChunk = slice.join('\n');

			const aliasMatch = rawChunk.match(/^(?:\*\*|__)?(?:别名|Alias)(?:\*\*|__)?\s*[:：]\s*([^\n]+)/im);
			if (aliasMatch && aliasMatch[1]) {
				aliases.push(...aliasMatch[1].split(/[,，、/|;；]/).map(s => s.trim()).filter(Boolean));
				chunk = rawChunk.replace(aliasMatch[0], '').replace(/<!--\s*wn-important\s*-->\r?\n?/g, '').trim();
			} else {
				chunk = rawChunk.replace(/<!--\s*wn-important\s*-->\r?\n?/g, '').trim();
			}
		}

		// 单文件词条模式回退（若无匹配的二级标题且词条名为文件名 basename）
		if (!section && cleanLoreHeading(entry.heading) === cleanLoreHeading(entry.file.basename)) {
			// 1. 从 Frontmatter 中解析别名
			const fm = fileCache?.frontmatter;
			if (fm) {
				const rawFmAliases = (fm['aliases'] ?? fm['alias'] ?? fm['别名']) as unknown;
				if (Array.isArray(rawFmAliases)) {
					for (const a of rawFmAliases) {
						if (typeof a === 'string' || typeof a === 'number') {
							const cleanA = String(a).trim();
							if (cleanA && !aliases.includes(cleanA)) aliases.push(cleanA);
						}
					}
				} else if (typeof rawFmAliases === 'string' && rawFmAliases.trim()) {
					for (const a of rawFmAliases.split(/[,，、/|;；]/)) {
						const cleanA = a.trim();
						if (cleanA && !aliases.includes(cleanA)) aliases.push(cleanA);
					}
				}
			}

			// 2. 移除 Frontmatter
			let bodyText = fileContent;
			if (bodyText.startsWith('---\n') || bodyText.startsWith('---\r\n')) {
				const endMatch = bodyText.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
				if (endMatch) {
					bodyText = bodyText.slice(endMatch[0].length);
				}
			}
			// 移除顶部的 # 一级标题（如果存在）
			bodyText = bodyText.replace(/^\s*#\s+[^\n]*\r?\n/, '');

			// 3. 从正文中解析别名声明行并提取
			const aliasMatches = bodyText.matchAll(/(?:\*\*|__)?(?:别名|Alias)(?:\*\*|__)?\s*[:：]\s*([^\n]+)/gi);
			for (const match of aliasMatches) {
				if (match[1]) {
					const rawAliases = match[1].split(/[,，、/|;；]/);
					for (const a of rawAliases) {
						const cleanA = a.trim();
						if (cleanA && !aliases.includes(cleanA)) {
							aliases.push(cleanA);
						}
					}
				}
			}
			// 从渲染内容中移除别名声明行，避免与顶部 badges 重复
			chunk = bodyText.replace(/^(?:\*\*|__)?(?:别名|Alias)(?:\*\*|__)?\s*[:：]\s*[^\n]+\r?\n?/gim, '').replace(/<!--\s*wn-important\s*-->\r?\n?/g, '').trim();
		}

		return { chunk, aliases };
	}

	private static getComponentCleanups(component: Component): Set<() => void> {
		let activeCleanups = LoreCardRenderer.componentCleanups.get(component);
		if (!activeCleanups) {
			activeCleanups = new Set<() => void>();
			LoreCardRenderer.componentCleanups.set(component, activeCleanups);
			component.register(() => {
				const cleanups = LoreCardRenderer.componentCleanups.get(component);
				if (cleanups) {
					for (const cleanupFn of Array.from(cleanups)) {
						cleanupFn();
					}
					cleanups.clear();
					LoreCardRenderer.componentCleanups.delete(component);
				}
			});
		}
		return activeCleanups;
	}

	private static extractNonEvolutionBodyFromSnapshot(snapshot: LoreSnapshot): ResolvedLoreBody {
		const aliases = snapshot.aliases
			? snapshot.aliases.split(/[,，、/|;；]/).map(s => s.trim()).filter(Boolean)
			: [];
		let bodyText = snapshot.rawChunk || '';
		if (snapshot.isSingleFile) {
			if (bodyText.startsWith('---\n') || bodyText.startsWith('---\r\n')) {
				const endMatch = bodyText.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
				if (endMatch) {
					bodyText = bodyText.slice(endMatch[0].length);
				}
			}
			bodyText = bodyText.replace(/^\s*#\s+[^\n]*\r?\n/, '');
			const chunk = bodyText
				.replace(/^(?:\*\*|__)?(?:别名|別名|Alias)(?:\*\*|__)?\s*[:：]\s*[^\n]+\r?\n?/gim, '')
				.replace(/<!--\s*wn-important\s*-->\r?\n?/g, '')
				.trim();
			return { chunk, aliases };
		}

		bodyText = bodyText.replace(/^\s*##\s+[^\n]*(?:\r?\n|$)/, '');
		const chunk = bodyText
			.replace(/^(?:\*\*|__)?(?:别名|別名|Alias)(?:\*\*|__)?\s*[:：]\s*[^\n]+/im, '')
			.replace(/<!--\s*wn-important\s*-->\r?\n?/g, '')
			.trim();
		return { chunk, aliases };
	}

	private static renderAliasBadges(header: HTMLElement, aliases: string[], component: Component): void {
		LoreCardRenderer.aliasBadgeCleanups.get(header)?.();
		header.querySelector('.wn-lore-card-badges')?.remove();

		if (aliases.length === 0) return;

		const activeCleanups = LoreCardRenderer.getComponentCleanups(component);

		const starBtn = header.querySelector('.wn-card-importance-btn');
		const badgesContainer = header.createDiv({ cls: 'wn-lore-card-badges is-measuring' });
		if (starBtn) header.insertBefore(badgesContainer, starBtn);
		const aliasBadges = aliases.map(alias =>
			badgesContainer.createSpan({ cls: 'wn-lore-card-badge', text: alias })
		);
		const overflowBadge = badgesContainer.createSpan({ cls: 'wn-lore-card-overflow-badge' });
		const ownerWindow = header.ownerDocument?.defaultView ?? null;
		let isCleanedUp = false;
		let isQueued = false;

		interface MeasuredBadgeLayout {
			availableWidth: number;
			gap: number;
			prefixWidths: number[];
			overflowWidthByDigits: Map<number, number>;
		}
		let measured: MeasuredBadgeLayout | null = null;

		const prepareMeasure = () => {
			if (isCleanedUp || !badgesContainer.isConnected) return;
			badgesContainer.hidden = false;
			badgesContainer.addClass('is-measuring');
			for (const badge of aliasBadges) {
				badge.hidden = false;
				badge.removeClass('is-truncated');
			}
			overflowBadge.hidden = false;
		};

		const measureGeometry = () => {
			if (isCleanedUp || !badgesContainer.isConnected) {
				measured = null;
				return;
			}
			const style = ownerWindow?.getComputedStyle(badgesContainer);
			const paddingLeft = Math.ceil(Number.parseFloat(style?.paddingLeft ?? '0'));
			const paddingRight = Math.ceil(Number.parseFloat(style?.paddingRight ?? '0'));
			const gap = Math.ceil(Number.parseFloat(style?.columnGap || style?.gap || '0'));
			const availableWidth = Math.max(0, Math.floor(badgesContainer.clientWidth) - paddingLeft - paddingRight);
			const badgeWidths = aliasBadges.map(badge => Math.ceil(badge.getBoundingClientRect().width));
			const prefixWidths = [0];
			for (const width of badgeWidths) {
				prefixWidths.push(prefixWidths[prefixWidths.length - 1] + width);
			}
			const overflowWidthByDigits = new Map<number, number>();
			if (aliases.length >= 1) {
				const maxDigits = String(aliases.length).length;
				for (let digits = 1; digits <= maxDigits; digits++) {
					const sampleCount = digits === 1 ? Math.min(aliases.length, 9) : Math.pow(10, digits - 1);
					overflowBadge.setText(`+${sampleCount}`);
					overflowWidthByDigits.set(digits, Math.ceil(overflowBadge.getBoundingClientRect().width));
				}
			}
			measured = { availableWidth, gap, prefixWidths, overflowWidthByDigits };
		};

		const applyMeasuredLayout = () => {
			if (isCleanedUp || !badgesContainer.isConnected || !measured) return;
			const { availableWidth, gap, prefixWidths, overflowWidthByDigits } = measured;
			measured = null;

			const allAliasesWidth = prefixWidths[aliases.length] + gap * Math.max(0, aliases.length - 1);
			let visibleCount = -1;
			if (allAliasesWidth <= availableWidth) {
				visibleCount = aliases.length;
				overflowBadge.hidden = true;
			} else if (aliases.length === 1 && availableWidth > 0) {
				visibleCount = 1;
				aliasBadges[0].addClass('is-truncated');
				overflowBadge.hidden = true;
			} else {
				for (let count = aliases.length - 1; count >= 0; count--) {
					const hiddenCount = aliases.length - count;
					const digits = String(hiddenCount).length;
					const overflowWidth = overflowWidthByDigits.get(digits) ?? 0;
					const aliasesWidth = prefixWidths[count] + gap * Math.max(0, count - 1);
					const totalWidth = aliasesWidth + (count > 0 ? gap : 0) + overflowWidth;
					if (totalWidth <= availableWidth) {
						visibleCount = count;
						overflowBadge.setText(`+${hiddenCount}`);
						setTooltip(overflowBadge, aliases.slice(count).join('、'));
						break;
					}
				}
			}

			for (let index = 0; index < aliasBadges.length; index++) {
				aliasBadges[index].hidden = index >= Math.max(0, visibleCount);
			}
			if (visibleCount < 0) {
				overflowBadge.hidden = true;
				badgesContainer.hidden = true;
			}
			badgesContainer.removeClass('is-measuring');
		};

		const job: AliasBadgeLayoutJob = {
			prepare: prepareMeasure,
			measure: measureGeometry,
			apply: applyMeasuredLayout,
			clearQueued: () => { isQueued = false; }
		};

		let winQueue: { rafId: number | null; jobs: Set<AliasBadgeLayoutJob> } | null = null;
		const getOrCreateWinQueue = (win: Window) => {
			let existing = LoreCardRenderer.aliasLayoutSchedulers.get(win);
			if (!existing) {
				existing = {
					rafId: null,
					jobs: new Set<AliasBadgeLayoutJob>()
				};
				LoreCardRenderer.aliasLayoutSchedulers.set(win, existing);
				LoreCardRenderer.trackedAliasWindows.add(win);
			}
			return existing;
		};

		const scheduleLayout = () => {
			if (isCleanedUp) return;
			if (!ownerWindow) {
				prepareMeasure();
				measureGeometry();
				applyMeasuredLayout();
				return;
			}
			const scheduler = getOrCreateWinQueue(ownerWindow);
			winQueue = scheduler;
			if (!isQueued) {
				isQueued = true;
				scheduler.jobs.add(job);
			}
			if (scheduler.rafId === null) {
				scheduler.rafId = ownerWindow.requestAnimationFrame(() => {
					scheduler.rafId = null;
					const batch = Array.from(scheduler.jobs);
					scheduler.jobs.clear();
					for (const item of batch) item.clearQueued();
					for (const item of batch) item.prepare();
					for (const item of batch) item.measure();
					for (const item of batch) item.apply();
				});
			}
		};

		if (ownerWindow?.ResizeObserver) {
			let sharedRo = LoreCardRenderer.aliasResizeObservers.get(ownerWindow);
			if (!sharedRo) {
				const callbacks = new Map<HTMLElement, () => void>();
				const observer = new ownerWindow.ResizeObserver((entries) => {
					if (entries.length > 0) {
						for (const entry of entries) {
							callbacks.get(entry.target as HTMLElement)?.();
						}
					} else {
						for (const cb of callbacks.values()) {
							cb();
						}
					}
				});
				sharedRo = { observer, callbacks };
				LoreCardRenderer.aliasResizeObservers.set(ownerWindow, sharedRo);
				LoreCardRenderer.trackedAliasWindows.add(ownerWindow);
			}
			sharedRo.callbacks.set(header, scheduleLayout);
			sharedRo.observer.observe(header);
		}
		scheduleLayout();

		const cleanup = () => {
			if (isCleanedUp) return;
			isCleanedUp = true;
			activeCleanups.delete(cleanup);
			if (isQueued && winQueue) {
				isQueued = false;
				winQueue.jobs.delete(job);
				if (winQueue.jobs.size === 0 && winQueue.rafId !== null && ownerWindow) {
					ownerWindow.cancelAnimationFrame?.(winQueue.rafId);
					winQueue.rafId = null;
				}
			}
			if (ownerWindow) {
				const sharedRo = LoreCardRenderer.aliasResizeObservers.get(ownerWindow);
				if (sharedRo) {
					sharedRo.callbacks.delete(header);
					(sharedRo.observer as { unobserve?: (target: Element) => void }).unobserve?.(header);
					if (sharedRo.callbacks.size === 0) {
						sharedRo.observer.disconnect();
						LoreCardRenderer.aliasResizeObservers.delete(ownerWindow);
						LoreCardRenderer.trackedAliasWindows.delete(ownerWindow);
					}
				}
			}
			if (LoreCardRenderer.aliasBadgeCleanups.get(header) === cleanup) {
				LoreCardRenderer.aliasBadgeCleanups.delete(header);
			}
		};
		activeCleanups.add(cleanup);
		LoreCardRenderer.aliasBadgeCleanups.set(header, cleanup);
	}

	static async buildCardDOM(
		container: HTMLElement,
		entry: LoreEntry,
		plugin: LoreCardRendererPlugin,
		component: Component,
		options: {
			draggable?: boolean;
			dragDataMimeType?: string;
			onTitleClick?: () => void;
			hideEditButton?: boolean;
			hideImportanceButton?: boolean;
			/** 只读预览模式：隐藏编辑入口并禁用标题跳转，用于悬停大预览面板 */
			readOnly?: boolean;
			/** 卡片头部“展开大预览”按钮回调；未提供时不渲染该按钮 */
			onExpand?: () => void;
			/** 使卡片容器可聚焦，让键盘用户也能触发悬停预览 */
			focusable?: boolean;
			/** 触发快捷编辑弹窗回调；提供时点击编辑按钮调用此回调而非正文行内编辑 */
			onEdit?: (entry: LoreEntry, initialTab?: LoreEditTabId, focusStageTitle?: string) => void | Promise<void>;
			/** 演变状态推算模式：卡片总览默认 'latest'，写作悬停传入 'chapter' */
			evolutionMode?: 'latest' | 'chapter';
			/** 当前正在编辑的章节文件（evolutionMode === 'chapter' 时使用） */
			chapterFile?: TFile | null;
			/** 当前作品路径（用于借用设定判定与进度推算） */
			contextBookPath?: string;
			/** 可选预构建的全书进度上下文，避免批量渲染卡片时重复构建 */
			progressContext?: LoreProgressContext;
			/** 可选懒加载进度上下文提供器（仅当卡片存在演变数据时调用） */
			getProgressContext?: () => Promise<LoreProgressContext | undefined>;
			/** 在卡片内完成演变写回（如「设为本章起生效」）后的刷新回调 */
			onEvolutionUpdated?: () => void | Promise<void>;
		} = {},
		reads?: LoreBodyReadCache
	): Promise<void> {
		const isReadOnly = Boolean(options.readOnly);
		const card = container.createDiv({ cls: `wn-lore-card${entry.important ? ' is-important' : ''}${isReadOnly ? ' is-preview' : ''}` });
		if (options.focusable) {
			container.setAttr('tabindex', '0');
		}
		if (options.draggable) {
			card.setAttribute('draggable', 'true');
			card.setAttribute('data-lore-heading', entry.heading);
			card.addEventListener('dragstart', (e) => {
				if (card.getAttribute('draggable') !== 'true') {
					e.preventDefault();
					return;
				}
				if (e.dataTransfer) {
					e.dataTransfer.effectAllowed = 'all';
					const mime = options.dragDataMimeType || 'application/wn-lore-heading';
					e.dataTransfer.setData(mime, entry.heading);
				}
				window.setTimeout(() => card.addClass('is-dragging'), 0);
			});
			card.addEventListener('dragend', () => {
				card.removeClass('is-dragging');
			});
		}

		// Header area
		const header = card.createDiv({ cls: 'wn-lore-card-header' });
		const titleContainer = header.createDiv({ cls: 'wn-lore-card-title-container' });

		const titleEl = titleContainer.createDiv({ cls: 'wn-lore-card-title' });
		titleEl.setText(entry.heading);
		setTooltip(titleEl, isReadOnly ? entry.heading : t('corkboard.click-to-open-lore'));

		titleEl.onclick = async () => {
			if (isReadOnly) return;
			if (options.onTitleClick) {
				options.onTitleClick();
			}

			// 找到词条对应的行号，并分屏打开
			const fileCache = plugin.app.metadataCache.getFileCache(entry.file);
			if (isSingleFileLoreFrontmatter(fileCache?.frontmatter)) {
				await smartLocateAndHighlight(plugin.app, entry.file, [`# ${entry.heading}`, entry.heading], {
					splitIfNew: true
				});
				return;
			}
			let fallbackLine: number | undefined;
			if (fileCache && fileCache.headings) {
				for (const h of fileCache.headings) {
					const rawHeading = cleanLoreHeading(h.heading);
					if (rawHeading === cleanLoreHeading(entry.heading)) {
						fallbackLine = h.position.start.line;
						break;
					}
				}
			}
			
			await smartLocateAndHighlight(plugin.app, entry.file, [`## ${entry.heading}`, `# ${entry.heading}`, entry.heading], {
				splitIfNew: true,
				fallbackLine
			});
		};

		if (!options.hideEditButton && !isReadOnly && options.onEdit) {
			const editBtn = titleContainer.createEl('button', {
				cls: LORE_CARD_EDIT_BTN_CLASS,
				type: 'button'
			});
			setIcon(editBtn, 'pencil');
			editBtn.setAttr('tabindex', '0');
			editBtn.setAttr('role', 'button');
			editBtn.setAttr('aria-label', t('corkboard.edit-lore'));
			setTooltip(editBtn, t('corkboard.edit-lore'));

			const handleEdit = async (e: Event) => {
				e.stopPropagation();
				e.preventDefault();
				try {
					await options.onEdit!(entry);
				} catch (err) {
					console.error('Failed to handle lore edit:', err);
				}
			};

			editBtn.addEventListener('click', (e) => {
				void handleEdit(e);
			});
			editBtn.addEventListener('keydown', (e: KeyboardEvent) => {
				if (e.key === 'Enter' || e.key === ' ') {
					void handleEdit(e);
				}
			});
		}

		if (!options.hideImportanceButton && plugin.characterManager.toggleLoreImportance) {
			createCardImportanceButton({
				container: header,
				isImportant: !!entry.important,
				cardEl: card,
				onToggle: async (nextState) => {
					await plugin.characterManager.toggleLoreImportance!(entry);
					entry.important = nextState;
				}
			});
		}

		// 展开大预览按钮：桌面端与移动端共用的显式入口（移动端无 hover 时唯一入口）
		if (options.onExpand && !isReadOnly) {
			const expandBtn = titleContainer.createDiv({ cls: LORE_CARD_EXPAND_BTN_CLASS });
			setIcon(expandBtn, 'maximize-2');
			setTooltip(expandBtn, t('corkboard.lore-expand-preview'));
			expandBtn.setAttr('aria-label', t('corkboard.lore-expand-preview'));
			expandBtn.setAttr('role', 'button');
			expandBtn.setAttr('tabindex', '0');
			expandBtn.onclick = (event) => {
				event?.stopPropagation();
				options.onExpand?.();
			};
			expandBtn.addEventListener('keydown', (event) => {
				if (event.key !== 'Enter' && event.key !== ' ') return;
				event.preventDefault();
				event.stopPropagation();
				options.onExpand?.();
			});
		}

		// Body area
		const body = card.createDiv({ cls: 'wn-lore-card-body' });
		body.setAttr('tabindex', '0');
		await LoreCardRenderer.renderBodyContent(body, header, entry, plugin, component, {
			collapseSubheadings: !isReadOnly,
			readOnly: isReadOnly,
			evolutionMode: options.evolutionMode,
			chapterFile: options.chapterFile,
			contextBookPath: options.contextBookPath,
			progressContext: options.progressContext,
			getProgressContext: options.getProgressContext,
			onEdit: options.onEdit,
			onEvolutionUpdated: options.onEvolutionUpdated
		}, reads);
	}

	private static async renderBodyContent(
		body: HTMLElement,
		header: HTMLElement,
		entry: LoreEntry,
		plugin: LoreCardRendererPlugin,
		component: Component,
		options: {
			collapseSubheadings?: boolean;
			readOnly?: boolean;
			evolutionMode?: 'latest' | 'chapter';
			chapterFile?: TFile | null;
			contextBookPath?: string;
			progressContext?: LoreProgressContext;
			getProgressContext?: () => Promise<LoreProgressContext | undefined>;
			onEdit?: (entry: LoreEntry, initialTab?: LoreEditTabId, focusStageTitle?: string) => void | Promise<void>;
			onEvolutionUpdated?: () => void | Promise<void>;
		} = {},
		reads?: LoreBodyReadCache
	): Promise<void> {
		const loadingEl = body.createDiv({ cls: 'wn-lore-card-loading', text: t('common.loading') });
		try {
			const snapshot = plugin.characterManager.getLoreSnapshot
				? await plugin.characterManager.getLoreSnapshot(entry, options.contextBookPath)
				: null;

			const hasEvolutionData = Boolean(
				snapshot
				&& !snapshot.isBorrowed
				&& (
					(snapshot.evolutions && snapshot.evolutions.length > 0)
					|| (snapshot.relations && snapshot.relations.some(r => isBoundScope(r.scope) || r.removed))
				)
			);

			if (snapshot && hasEvolutionData) {
				loadingEl.remove();
				const aliases = snapshot.aliases
					? snapshot.aliases.split(/[,，、/|;；]/).map(s => s.trim()).filter(Boolean)
					: [];
				LoreCardRenderer.renderAliasBadges(header, aliases, component);

				const bookPath = options.contextBookPath
					?? plugin.characterManager.getBookPathForFile?.(entry.file)
					?? '';

				let progressCtx = options.progressContext;
				if (!progressCtx && options.getProgressContext) {
					progressCtx = await options.getProgressContext();
				}
				if (!progressCtx && plugin.cacheManager && plugin.settings) {
					const folder = bookPath === '/' ? '' : bookPath;
					let tlEntries: TimelineEntry[] = [];
					if (plugin.timelineManager?.loadEntries) {
						try {
							tlEntries = (await plugin.timelineManager.loadEntries(folder)) ?? [];
						} catch {
							tlEntries = [];
						}
					}
					progressCtx = buildLoreProgressContext(
						plugin.app,
						plugin,
						folder,
						tlEntries
					);
				}

				const chapterFile = options.chapterFile ?? null;
				const initialMode: 'latest' | 'chapter' = options.evolutionMode === 'chapter' && chapterFile
					? 'chapter'
					: 'latest';
				let currentMode: 'latest' | 'chapter' = initialMode;

				const renderDynamicView = async () => {
					const prevHeight = typeof body.getBoundingClientRect === 'function'
						? Math.ceil(body.getBoundingClientRect().height)
						: 0;
					const shouldLockHeight = prevHeight > 0 && typeof body.setCssStyles === 'function';
					if (shouldLockHeight) {
						body.setCssStyles({ minHeight: `${prevHeight}px` });
					}
					try {
						body.empty();
						const state = resolveEffectiveLoreState({
							baseBody: snapshot.body,
							relations: snapshot.relations,
							evolutions: snapshot.evolutions,
							mode: currentMode,
							chapterPath: chapterFile?.path,
							ctx: progressCtx
						});

						if (initialMode === 'chapter' && chapterFile) {
							renderLoreEvolutionStatusBar(body, {
								mode: currentMode,
								chapterName: chapterFile.basename,
								hasDifferencesFromLatest: state.hasDifferencesFromLatest || currentMode === 'latest',
								onToggleMode: () => {
									currentMode = currentMode === 'chapter' ? 'latest' : 'chapter';
									void renderDynamicView();
								}
							});
						}

						const effectiveChunk = buildEffectiveMarkdownChunk(snapshot, state);
						if (effectiveChunk) {
							const markdownContainer = body.createDiv({ cls: 'wn-lore-markdown' });
							await MarkdownRenderer.render(plugin.app, effectiveChunk, markdownContainer, entry.file.path, component);
							injectSoftBreakIndentPlaceholders(markdownContainer, false);
							attachInlineEvolutionExpanders(markdownContainer, state);
							LoreCardRenderer.applyCollapsibleHeadings(markdownContainer, plugin, options.collapseSubheadings);
						} else {
							body.createDiv({ cls: 'wn-lore-card-empty', text: t('corkboard.lore-empty-content') });
						}
					} finally {
						if (shouldLockHeight) {
							body.setCssStyles({ minHeight: '' });
						}
					}
				};

				await renderDynamicView();
				return;
			}

			const { chunk: chunkToRender, aliases } = snapshot
				? LoreCardRenderer.extractNonEvolutionBodyFromSnapshot(snapshot)
				: await LoreCardRenderer.resolveLoreBody(entry, plugin.app, reads);

			loadingEl.remove();

			LoreCardRenderer.renderAliasBadges(header, aliases, component);

			if (chunkToRender) {
				const markdownContainer = body.createDiv({ cls: 'wn-lore-markdown' });
				await MarkdownRenderer.render(plugin.app, chunkToRender, markdownContainer, entry.file.path, component);
				injectSoftBreakIndentPlaceholders(markdownContainer, false);
				LoreCardRenderer.applyCollapsibleHeadings(markdownContainer, plugin, options.collapseSubheadings);
			} else {
				body.createDiv({ cls: 'wn-lore-card-empty', text: t('corkboard.lore-empty-content') });
			}
		} catch (e) {
			loadingEl.setText(t('common.error-loading'));
			console.error(e);
		}
	}

	private static applyCollapsibleHeadings(
		markdownContainer: HTMLElement,
		plugin: LoreCardRendererPlugin,
		collapseSubheadings?: boolean
	): void {
		if (!plugin.settings.lorePopoverCollapse || collapseSubheadings === false) return;
		const headingEls = Array.from(markdownContainer.querySelectorAll<HTMLElement>('h3, h4, h5, h6'));
		if (headingEls.length === 0) return;

		const updateVisibility = () => {
			const children = Array.from(markdownContainer.children) as HTMLElement[];
			let activeCollapsedLevel = 99;

			for (const child of children) {
				if (child.tagName.match(/^H[3-6]$/i)) {
					const level = parseInt(child.tagName.substring(1), 10);
					if (level <= activeCollapsedLevel) {
						activeCollapsedLevel = 99;
					}

					if (activeCollapsedLevel < level) {
						child.addClass('is-hidden');
					} else {
						child.removeClass('is-hidden');
						if (child.hasClass('is-collapsed')) {
							activeCollapsedLevel = level;
						}
					}
				} else {
					if (activeCollapsedLevel < 99) {
						child.addClass('is-hidden');
					} else {
						child.removeClass('is-hidden');
					}
				}
			}
		};

		for (const el of headingEls) {
			el.addClass('is-collapsible');
			el.addClass('is-collapsed');

			el.addEventListener('click', (e) => {
				e.stopPropagation();
				if (el.hasClass('is-collapsed')) {
					el.removeClass('is-collapsed');
				} else {
					el.addClass('is-collapsed');
				}
				updateVisibility();
			});
		}

		updateVisibility();
	}
}
