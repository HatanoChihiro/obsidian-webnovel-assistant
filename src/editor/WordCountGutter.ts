import type { Extension, RangeSet, EditorState, Transaction } from '@codemirror/state';
import { StateField, RangeSetBuilder, StateEffect } from '@codemirror/state';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { Decoration, EditorView, GutterMarker, gutter, ViewPlugin } from '@codemirror/view';
import type { TFile } from 'obsidian';
import { editorInfoField } from 'obsidian';
import type { AccurateCountSettings } from '../types/settings';
import type { CacheManager } from '../services/CacheManager';
import type { WordCounter } from '../services/WordCounter';
import { t } from '../i18n';

export interface WordCountGutterPlugin {
	settings: Pick<AccurateCountSettings, 'enableWordCountGutter' | 'wordCountInterval' | 'wordCountMethod' | 'includeFootnotes'>;
	cacheManager: Pick<CacheManager, 'isEligibleForWordCount'>;
	wordCounter: Pick<WordCounter, 'calculateWordsPerLine'>;
}

class WordCountMarker extends GutterMarker {
	count: number;

	constructor(count: number) {
		super();
		this.count = count;
	}

	toDOM(view: EditorView) {
		const doc = view?.dom?.ownerDocument ?? activeDocument;
		const ownerWin = doc.defaultView as (Window & { createDiv?: typeof createDiv }) | null;
		const wrapper = typeof ownerWin?.createDiv === 'function'
			? ownerWin.createDiv({ cls: 'webnovel-word-count-marker-wrapper' })
			: createDiv({ cls: 'webnovel-word-count-marker-wrapper' });
		if (wrapper.ownerDocument !== doc && typeof doc.adoptNode === 'function') {
			doc.adoptNode(wrapper);
		}
		wrapper.appendText('\u200B');
		wrapper.createSpan({
			cls: 'webnovel-word-count-marker',
			text: this.count + t('gutter.word-count'),
		});
		return wrapper;
	}

	eq(other: WordCountMarker) {
		return this.count === other.count;
	}
}

function getFileFromState(state: EditorState): TFile | null {
	try {
		return state.field(editorInfoField, false)?.file || null;
	} catch {
		return null;
	}
}

interface WordCountTargetState {
	filePath: string | null;
	eligible: boolean;
}

function getWordCountTargetState(state: EditorState, plugin: WordCountGutterPlugin): WordCountTargetState {
	if (!plugin.settings.enableWordCountGutter) {
		return { filePath: null, eligible: false };
	}
	const file = getFileFromState(state);
	if (!file) {
		return { filePath: null, eligible: false };
	}
	return {
		filePath: file.path,
		eligible: plugin.cacheManager.isEligibleForWordCount(file),
	};
}

function isSameWordCountTarget(a: WordCountTargetState, b: WordCountTargetState): boolean {
	return a.filePath === b.filePath && a.eligible === b.eligible;
}

function createWordCountMetaField(plugin: WordCountGutterPlugin): StateField<WordCountTargetState> {
	return StateField.define<WordCountTargetState>({
		create(state) {
			return getWordCountTargetState(state, plugin);
		},
		update(value, tr) {
			const next = getWordCountTargetState(tr.state, plugin);
			return isSameWordCountTarget(value, next) ? value : next;
		},
	});
}

function shouldRecomputeOnTransaction(
	tr: Transaction,
	metaField: StateField<WordCountTargetState>,
	plugin: WordCountGutterPlugin
): boolean {
	for (const e of tr.effects) {
		if (e.is(forceWordCountGutterUpdate)) {
			return true;
		}
	}
	if (tr.docChanged && tr.startState.doc.length === 0 && tr.state.doc.length > 0) {
		return true;
	}
	const prevTarget = tr.startState.field(metaField, false);
	const nextTarget = getWordCountTargetState(tr.state, plugin);
	return !prevTarget || !isSameWordCountTarget(prevTarget, nextTarget);
}

export interface WordCountMilestone {
	lineFrom: number;
	count: number;
}

export const forceWordCountGutterUpdate = StateEffect.define<null>();

export function computeWordCountMilestones(state: EditorState, plugin: WordCountGutterPlugin): WordCountMilestone[] {
	if (!plugin.settings.enableWordCountGutter) return [];

	const file = getFileFromState(state);
	if (!file || !plugin.cacheManager.isEligibleForWordCount(file)) return [];

	const interval = plugin.settings.wordCountInterval || 2000;
	const doc = state.doc;
	const docText = doc.toString();

	// 使用全局精确逐行拆解算法（自动切除 Frontmatter 与代码块，消除跨行统计偏差）
	const wordsPerLine = plugin.wordCounter.calculateWordsPerLine(docText, plugin.settings.wordCountMethod, plugin.settings.includeFootnotes);

	const milestones: WordCountMilestone[] = [];
	let currentTotal = 0;
	let nextTarget = interval;

	for (let i = 1; i <= doc.lines; i++) {
		const lineWords = wordsPerLine[i - 1] || 0;
		currentTotal += lineWords;

		if (currentTotal >= nextTarget && lineWords > 0) {
			const reachedTarget = Math.floor(currentTotal / interval) * interval;
			const line = doc.line(i);
			milestones.push({ lineFrom: line.from, count: reachedTarget });
			nextTarget = reachedTarget + interval;
		}
	}

	return milestones;
}

function computeMarkers(state: EditorState, plugin: WordCountGutterPlugin): RangeSet<WordCountMarker> {
	const builder = new RangeSetBuilder<WordCountMarker>();
	for (const milestone of computeWordCountMilestones(state, plugin)) {
		builder.add(milestone.lineFrom, milestone.lineFrom, new WordCountMarker(milestone.count));
	}
	return builder.finish();
}

function computeInlineDecorations(state: EditorState, plugin: WordCountGutterPlugin): DecorationSet {
	const builder = new RangeSetBuilder<Decoration>();
	for (const milestone of computeWordCountMilestones(state, plugin)) {
		builder.add(
			milestone.lineFrom,
			milestone.lineFrom,
			Decoration.line({
				class: 'wn-word-count-inline-line',
				attributes: {
					'data-wn-word-count': milestone.count + t('gutter.word-count'),
				},
			})
		);
	}
	return builder.finish();
}

function mapLineDecorations(value: DecorationSet, tr: Transaction): DecorationSet {
	const mapped = value.map(tr.changes);
	const builder = new RangeSetBuilder<Decoration>();
	const doc = tr.state.doc;
	let lastLineFrom = -1;
	for (const cursor = mapped.iter(); cursor.value; cursor.next()) {
		if (cursor.from > doc.length) continue;
		const lineStart = doc.lineAt(cursor.from).from;
		if (cursor.from !== lineStart || lineStart === lastLineFrom) continue;
		builder.add(lineStart, lineStart, cursor.value);
		lastLineFrom = lineStart;
	}
	return builder.finish();
}

export function createWordCountGutter(plugin: WordCountGutterPlugin): Extension {
	const wordCountMetaField = createWordCountMetaField(plugin);

	const wordCountStateField = StateField.define<RangeSet<WordCountMarker>>({
		create(state) {
			return computeMarkers(state, plugin);
		},
		update(value, tr) {
			if (!shouldRecomputeOnTransaction(tr, wordCountMetaField, plugin)) {
				return tr.docChanged ? value.map(tr.changes) : value;
			}
			return computeMarkers(tr.state, plugin);
		}
	});

	const wordCountGutter = gutter({
		class: 'webnovel-word-count-gutter',
		markers: (view) => {
			return view.state.field(wordCountStateField);
		}
	});

	const wordCountWorkspacePlugin = ViewPlugin.fromClass(class {
		private debounceTimer: number | null = null;
		private ownerWindow: Window | null;
		private viewDom: HTMLElement | null;
		private lastFilePath: string | null = null;
		private lastGutterEnabled: boolean | null = null;
		private destroyed = false;
		private syncQueued = false;
		private pendingRecountAfterComposition = false;

		constructor(view: EditorView) {
			this.viewDom = view.dom ?? null;
			this.ownerWindow = view.dom?.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
			this.lastFilePath = getFileFromView(view)?.path ?? null;
			this.lastGutterEnabled = Boolean(plugin.settings.enableWordCountGutter);
			this.updateClass(view);
			this.syncIfStale(view);
		}

		private clearDebounce(): void {
			if (this.debounceTimer !== null) {
				this.ownerWindow?.clearTimeout(this.debounceTimer);
				this.debounceTimer = null;
			}
		}

		private scheduleRecount(view: EditorView): void {
			this.clearDebounce();
			if (!this.ownerWindow) return;
			const file = getFileFromView(view);
			if (!plugin.settings.enableWordCountGutter || !file || !plugin.cacheManager.isEligibleForWordCount(file)) {
				return;
			}
			this.debounceTimer = this.ownerWindow.setTimeout(() => {
				this.debounceTimer = null;
				if (this.destroyed) return;
				if (view.composing) {
					this.pendingRecountAfterComposition = true;
					return;
				}
				view.dispatch({
					effects: forceWordCountGutterUpdate.of(null)
				});
			}, 150);
		}

		public handleCompositionEnd(view: EditorView): void {
			if (!this.pendingRecountAfterComposition) return;
			this.pendingRecountAfterComposition = false;
			this.scheduleRecount(view);
		}

		private syncIfStale(view: EditorView): void {
			if (this.destroyed || this.syncQueued) return;
			const meta = view.state.field(wordCountMetaField, false);
			if (!meta) return;
			const current = getWordCountTargetState(view.state, plugin);
			if (isSameWordCountTarget(meta, current)) return;
			this.syncQueued = true;
			queueMicrotask(() => {
				this.syncQueued = false;
				if (this.destroyed) return;
				const latestMeta = view.state.field(wordCountMetaField, false);
				if (!latestMeta) return;
				const latestTarget = getWordCountTargetState(view.state, plugin);
				if (isSameWordCountTarget(latestMeta, latestTarget)) return;
				view.dispatch({
					effects: forceWordCountGutterUpdate.of(null)
				});
			});
		}

		update(update: ViewUpdate) {
			const hasForceEffect = update.transactions.some(tr =>
				tr.effects.some(e => e.is(forceWordCountGutterUpdate))
			);
			const currentFilePath = getFileFromView(update.view)?.path ?? null;
			const fileChanged = currentFilePath !== this.lastFilePath;
			const gutterEnabled = Boolean(plugin.settings.enableWordCountGutter);
			const enabledChanged = gutterEnabled !== this.lastGutterEnabled;
			if (update.viewportChanged || update.focusChanged || fileChanged || hasForceEffect || enabledChanged) {
				this.lastFilePath = currentFilePath;
				this.lastGutterEnabled = gutterEnabled;
				this.updateClass(update.view);
			}
			this.syncIfStale(update.view);

			if (update.docChanged) {
				if (update.view.composing) {
					this.pendingRecountAfterComposition = true;
					this.clearDebounce();
				} else {
					this.pendingRecountAfterComposition = false;
					this.scheduleRecount(update.view);
				}
			} else if (this.pendingRecountAfterComposition && !update.view.composing) {
				this.pendingRecountAfterComposition = false;
				this.scheduleRecount(update.view);
			}
		}

		destroy() {
			this.destroyed = true;
			this.clearDebounce();
			if (this.viewDom) {
				this.viewDom.classList.remove('webnovel-show-gutter', 'wn-only-word-count-gutter');
				this.viewDom.querySelector?.('.cm-gutters')?.classList.remove('is-word-count-gutter-hidden');
			}
		}

		updateClass(view: EditorView) {
			const gutters = view.dom.querySelector('.cm-gutters');
			const isHidden = !plugin.settings.enableWordCountGutter;
			
			if (isHidden) {
				view.dom.classList.remove('webnovel-show-gutter');
			} else {
				const file = getFileFromView(view);

				if (file && plugin.cacheManager.isEligibleForWordCount(file)) {
					view.dom.classList.add('webnovel-show-gutter');
				} else {
					view.dom.classList.remove('webnovel-show-gutter');
				}
			}

			// 手动管理 cm-gutters 的类名以替换 :has()
			if (gutters) {
				const onlyChild = gutters.children.length === 1 && gutters.children[0].classList.contains('webnovel-word-count-gutter');
				if (onlyChild) {
					gutters.classList.add('wn-only-word-count-gutter');
					if (!view.dom.classList.contains('webnovel-show-gutter')) {
						gutters.classList.add('is-word-count-gutter-hidden');
					} else {
						gutters.classList.remove('is-word-count-gutter-hidden');
					}
				} else {
					gutters.classList.remove('wn-only-word-count-gutter');
					gutters.classList.remove('is-word-count-gutter-hidden');
				}
			}
		}
	}, {
		eventHandlers: {
			compositionend(_event, view) {
				this.handleCompositionEnd(view);
			}
		}
	});

	return [
		wordCountStateField,
		wordCountGutter,
		wordCountWorkspacePlugin,
		wordCountMetaField
	];
}

export function createWordCountInlineReminder(plugin: WordCountGutterPlugin): Extension {
	const wordCountMetaField = createWordCountMetaField(plugin);

	const inlineDecorationField = StateField.define<DecorationSet>({
		create(state) {
			return computeInlineDecorations(state, plugin);
		},
		update(value, tr) {
			if (!shouldRecomputeOnTransaction(tr, wordCountMetaField, plugin)) {
				return tr.docChanged ? mapLineDecorations(value, tr) : value;
			}
			return computeInlineDecorations(tr.state, plugin);
		},
		provide: (field) => EditorView.decorations.from(field),
	});

	const inlineWorkspacePlugin = ViewPlugin.fromClass(class {
		private debounceTimer: number | null = null;
		private ownerWindow: Window | null;
		private viewDom: HTMLElement | null;
		private lastFilePath: string | null = null;
		private lastGutterEnabled: boolean | null = null;
		private pendingRecountAfterComposition = false;
		private destroyed = false;
		private syncQueued = false;

		constructor(view: EditorView) {
			this.viewDom = view.dom ?? null;
			this.ownerWindow = view.dom?.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
			this.lastFilePath = getFileFromView(view)?.path ?? null;
			this.lastGutterEnabled = Boolean(plugin.settings.enableWordCountGutter);
			this.updateClass(view);
			this.syncIfStale(view);
		}

		private clearDebounce(): void {
			if (this.debounceTimer !== null) {
				this.ownerWindow?.clearTimeout(this.debounceTimer);
				this.debounceTimer = null;
			}
		}

		private syncIfStale(view: EditorView): void {
			if (this.destroyed || this.syncQueued) return;
			const meta = view.state.field(wordCountMetaField, false);
			if (!meta) return;
			const current = getWordCountTargetState(view.state, plugin);
			if (isSameWordCountTarget(meta, current)) return;
			this.syncQueued = true;
			queueMicrotask(() => {
				this.syncQueued = false;
				if (this.destroyed) return;
				const latestMeta = view.state.field(wordCountMetaField, false);
				if (!latestMeta) return;
				const latestTarget = getWordCountTargetState(view.state, plugin);
				if (isSameWordCountTarget(latestMeta, latestTarget)) return;
				view.dispatch({
					effects: forceWordCountGutterUpdate.of(null)
				});
			});
		}

		public scheduleRecount(view: EditorView): void {
			this.clearDebounce();
			if (!this.ownerWindow) return;
			const file = getFileFromView(view);
			if (!plugin.settings.enableWordCountGutter || !file || !plugin.cacheManager.isEligibleForWordCount(file)) {
				return;
			}
			this.debounceTimer = this.ownerWindow.setTimeout(() => {
				this.debounceTimer = null;
				if (this.destroyed) return;
				if (view.composing) {
					this.pendingRecountAfterComposition = true;
					return;
				}
				view.dispatch({
					effects: forceWordCountGutterUpdate.of(null)
				});
			}, 150);
		}

		public handleCompositionEnd(view: EditorView): void {
			if (!this.pendingRecountAfterComposition) return;
			this.pendingRecountAfterComposition = false;
			this.scheduleRecount(view);
		}

		update(update: ViewUpdate) {
			const hasForceEffect = update.transactions.some(tr =>
				tr.effects.some(e => e.is(forceWordCountGutterUpdate))
			);
			const currentFilePath = getFileFromView(update.view)?.path ?? null;
			const fileChanged = currentFilePath !== this.lastFilePath;
			const gutterEnabled = Boolean(plugin.settings.enableWordCountGutter);
			const enabledChanged = gutterEnabled !== this.lastGutterEnabled;
			if (update.viewportChanged || update.focusChanged || fileChanged || hasForceEffect || enabledChanged) {
				this.lastFilePath = currentFilePath;
				this.lastGutterEnabled = gutterEnabled;
				this.updateClass(update.view);
			}
			this.syncIfStale(update.view);

			if (update.docChanged) {
				if (update.view.composing) {
					this.pendingRecountAfterComposition = true;
					this.clearDebounce();
				} else {
					this.pendingRecountAfterComposition = false;
					this.scheduleRecount(update.view);
				}
			} else if (this.pendingRecountAfterComposition && !update.view.composing) {
				this.pendingRecountAfterComposition = false;
				this.scheduleRecount(update.view);
			}
		}

		destroy() {
			this.destroyed = true;
			this.clearDebounce();
			this.viewDom?.classList.remove('wn-word-count-inline-active');
		}

		updateClass(view: EditorView) {
			if (!plugin.settings.enableWordCountGutter) {
				view.dom.classList.remove('wn-word-count-inline-active');
				return;
			}
			const file = getFileFromView(view);
			if (file && plugin.cacheManager.isEligibleForWordCount(file)) {
				view.dom.classList.add('wn-word-count-inline-active');
			} else {
				view.dom.classList.remove('wn-word-count-inline-active');
			}
		}
	}, {
		eventHandlers: {
			compositionend(_event, view) {
				this.handleCompositionEnd(view);
			}
		}
	});

	return [
		inlineDecorationField,
		inlineWorkspacePlugin,
		wordCountMetaField
	];
}

function getFileFromView(view: EditorView): TFile | null {
	try {
		const file = view.state.field(editorInfoField, false)?.file || null;
		if (file) return file;
	} catch {
		// Fall through to legacy view.file fallback
	}
	const v = view as unknown as { file?: TFile };
	if (v.file) return v.file;
	return null;
}
