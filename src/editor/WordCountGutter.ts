import type { Extension, RangeSet, EditorState } from '@codemirror/state';
import { StateField, RangeSetBuilder, StateEffect } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import { GutterMarker, gutter, ViewPlugin } from '@codemirror/view';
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
		const wrapper = doc.createDiv({ cls: 'webnovel-word-count-marker-wrapper' });
		wrapper.appendChild(doc.createTextNode('\u200B'));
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
		return state.field(editorInfoField).file || null;
	} catch {
		return null;
	}
}

export const forceWordCountGutterUpdate = StateEffect.define<null>();

function computeMarkers(state: EditorState, plugin: WordCountGutterPlugin): RangeSet<WordCountMarker> {
	const builder = new RangeSetBuilder<WordCountMarker>();

	if (!plugin.settings.enableWordCountGutter) return builder.finish();

	const file = getFileFromState(state);
	if (!file || !plugin.cacheManager.isEligibleForWordCount(file)) return builder.finish();

	const interval = plugin.settings.wordCountInterval || 2000;
	const doc = state.doc;
	const docText = doc.toString();

	// 使用全局精确逐行拆解算法（自动切除 Frontmatter 与代码块，消除跨行统计偏差）
	const wordsPerLine = plugin.wordCounter.calculateWordsPerLine(docText, plugin.settings.wordCountMethod, plugin.settings.includeFootnotes);

	let currentTotal = 0;
	let nextTarget = interval;

	for (let i = 1; i <= doc.lines; i++) {
		const lineWords = wordsPerLine[i - 1] || 0;
		currentTotal += lineWords;

		if (currentTotal >= nextTarget && lineWords > 0) {
			const reachedTarget = Math.floor(currentTotal / interval) * interval;
			const line = doc.line(i);
			builder.add(line.from, line.from, new WordCountMarker(reachedTarget));
			nextTarget = reachedTarget + interval;
		}
	}

	return builder.finish();
}

export function createWordCountGutter(plugin: WordCountGutterPlugin): Extension {
	const wordCountStateField = StateField.define<RangeSet<WordCountMarker>>({
		create(state) {
			return computeMarkers(state, plugin);
		},
		update(value, tr) {
			let forceUpdate = false;
			for (const e of tr.effects) {
				if (e.is(forceWordCountGutterUpdate)) {
					forceUpdate = true;
				}
			}
			if (!forceUpdate) return tr.docChanged ? value.map(tr.changes) : value;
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
		private lastFilePath: string | null = null;

		constructor(view: EditorView) {
			this.ownerWindow = view.dom?.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
			this.lastFilePath = getFileFromView(view)?.path ?? null;
			this.updateClass(view);
		}

		private clearDebounce(): void {
			if (this.debounceTimer !== null) {
				this.ownerWindow?.clearTimeout(this.debounceTimer);
				this.debounceTimer = null;
			}
		}

		update(update: ViewUpdate) {
			const hasForceEffect = update.transactions.some(tr =>
				tr.effects.some(e => e.is(forceWordCountGutterUpdate))
			);
			const currentFilePath = getFileFromView(update.view)?.path ?? null;
			const fileChanged = currentFilePath !== this.lastFilePath;
			if (update.docChanged || update.viewportChanged || update.focusChanged || fileChanged || hasForceEffect) {
				this.lastFilePath = currentFilePath;
				this.updateClass(update.view);
			}

			if (update.docChanged) {
				this.clearDebounce();
				if (this.ownerWindow) {
					this.debounceTimer = this.ownerWindow.setTimeout(() => {
						this.debounceTimer = null;
						update.view.dispatch({
							effects: forceWordCountGutterUpdate.of(null)
						});
					}, 150);
				}
			}
		}

		destroy() {
			this.clearDebounce();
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
	});

	return [
		wordCountStateField,
		wordCountGutter,
		wordCountWorkspacePlugin
	];
}

function getFileFromView(view: EditorView): TFile | null {
	try {
		return view.state.field(editorInfoField).file || null;
	} catch {
		const v = view as unknown as { file?: TFile };
		if (v.file) return v.file;
		return null;
	}
}
