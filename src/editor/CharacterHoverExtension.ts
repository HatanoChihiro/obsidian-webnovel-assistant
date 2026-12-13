import type { App, TFile } from 'obsidian';
import { editorInfoField } from 'obsidian';
import { Prec, type Extension } from '@codemirror/state';
import { ViewPlugin, Decoration, EditorView, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { AccurateCountSettings } from '../types/settings';
import type { CharacterManager } from '../services/CharacterManager';
import { isLorePopoverEnabled } from '../utils/platform';
import { LoreHoverPopover, type LoreHoverPopoverPlugin } from '../ui/LoreHoverPopover';

export interface CharacterHoverPlugin extends LoreHoverPopoverPlugin {
	characterManager: Pick<CharacterManager, 'cacheVersion' | 'getBookPathForFile' | 'getCharactersForBook' | 'getCharacterFile'>;
	settings: Pick<AccurateCountSettings, 'enableLorePopover' | 'enableMobileLorePopover' | 'lorePopoverCollapse'>;
}

const touchStateMap = new WeakMap<EditorView, {startX: number, startY: number}>();


/**
 * 构造角色名悬停的 CodeMirror 扩展
 */
export function buildCharacterHoverExtension(_app: App, plugin: CharacterHoverPlugin): Extension {
	
	// 构建 ViewPlugin
	const hoverPlugin = ViewPlugin.fromClass(class {
		decorations: DecorationSet;
		private cachedPattern: RegExp | null = null;
		private cachedBookPath: string | null = null;
		private patternVersion: number = -1;
		private lastSourcePath: string | undefined;
		private lastCacheVersion: number = -1;

		constructor(view: EditorView) {
			this.lastCacheVersion = plugin.characterManager?.cacheVersion || 0;
			this.decorations = this.buildDecorations(view);
		}

		update(update: ViewUpdate) {
			if (!isLorePopoverEnabled(plugin.settings)) {
				if (this.decorations !== Decoration.none) {
					this.decorations = Decoration.none;
				}
				return;
			}
			const currentVersion = plugin.characterManager?.cacheVersion || 0;
			const file = this.getFile(update.view);
			if (update.docChanged || update.viewportChanged || this.lastCacheVersion !== currentVersion || this.lastSourcePath !== file?.path) {
				this.lastCacheVersion = currentVersion;
				this.decorations = this.buildDecorations(update.view, file);
			}
		}

		private getFile(view: EditorView): TFile | null {
			return view.state.field(editorInfoField, false)?.file ?? null;
		}

		buildDecorations(view: EditorView, activeFile = this.getFile(view)): DecorationSet {
			if (!isLorePopoverEnabled(plugin.settings)) {
				return Decoration.none;
			}
			const builder = [];
			this.lastSourcePath = activeFile?.path;

			if (!activeFile) {
				return Decoration.none;
			}

			if (!plugin.characterManager) return Decoration.none;
			
			const bookPath = plugin.characterManager.getBookPathForFile(activeFile);
			if (!bookPath) return Decoration.none;

			// 名称和正则随作品及设定索引版本更新，输入与视口变化复用同一份结果。
			const version = plugin.characterManager.cacheVersion;
			if (this.cachedBookPath !== bookPath || this.patternVersion !== version) {
				const characters = plugin.characterManager.getCharactersForBook(bookPath);
				const escapeRegExp = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				// 安全措施：过滤空字符串，防止编译出匹配空串的正则导致无限循环
				const validChars = characters.filter(c => c.length > 0);
				this.cachedPattern = validChars.length ? new RegExp(`(${validChars.map(escapeRegExp).join('|')})`, 'g') : null;
				this.cachedBookPath = bookPath;
				this.patternVersion = version;
			}
			const pattern = this.cachedPattern;
			if (!pattern) return Decoration.none;

			// 只扫描当前视口内的文本
			for (const { from, to } of view.visibleRanges) {
				pattern.lastIndex = 0; // 必须重置，因为我们在循环里重用同一个带 /g 的正则
				const text = view.state.doc.sliceString(from, to);
				let match;
				while ((match = pattern.exec(text)) !== null) {
					// 安全网：防止零长度匹配导致死循环
					if (match[0].length === 0) { pattern.lastIndex++; continue; }
					const start = from + match.index;
					const end = start + match[0].length;
					
					// 为每个匹配项挂载专属 class 和数据属性，以便 hover 事件读取
					builder.push(Decoration.mark({
						class: 'wn-character-match',
						attributes: { 
							'data-character': match[0], 
							// 区分同名词的每次出现，避免嵌套高亮在输入期间复用另一处的 DOM。
							'data-character-occurrence': `${start}:${end}`,
							'data-bookpath': bookPath,
							'data-sourcepath': activeFile.path
						}
					}).range(start, end));
				}
			}

			// 需要排序后提供给 DecorationSet
			return Decoration.set(builder.sort((a, b) => a.from - b.from));
		}
	}, {
		// 短词标记嵌在默认优先级的外框内，避免切开整段对话的边框。
		provide: instance => Prec.high(EditorView.decorations.of(view => view.plugin(instance)?.decorations ?? Decoration.none)),
		eventHandlers: {
			mouseover(e: MouseEvent, view: EditorView) {
				const target = (e.target as HTMLElement)?.closest('.wn-character-match') as HTMLElement;
				if (!target) return;
				if (!isLorePopoverEnabled(plugin.settings)) return;

				const characterName = target.getAttribute('data-character');
				const bookPath = target.getAttribute('data-bookpath');

				if (characterName && bookPath && plugin.characterManager) {
					const charEntry = plugin.characterManager.getCharacterFile(bookPath, characterName);
					if (charEntry) {
						const chapterFile = view?.state?.field?.(editorInfoField, false)?.file ?? null;
						new LoreHoverPopover(target, charEntry, plugin, false, bookPath, { chapterFile });
					}
				}
			},
			click(e: MouseEvent, view: EditorView) {
				const target = (e.target as HTMLElement)?.closest('.wn-character-match') as HTMLElement;
				if (!target) return;
				if (!isLorePopoverEnabled(plugin.settings)) return;

				const characterName = target.getAttribute('data-character');
				const bookPath = target.getAttribute('data-bookpath');

				if (characterName && bookPath && plugin.characterManager) {
					const charEntry = plugin.characterManager.getCharacterFile(bookPath, characterName);
					if (charEntry) {
						const chapterFile = view?.state?.field?.(editorInfoField, false)?.file ?? null;
						new LoreHoverPopover(target, charEntry, plugin, true, bookPath, { chapterFile });
					}
				}
			},
			touchstart(e: TouchEvent, view: EditorView) {
				if (!isLorePopoverEnabled(plugin.settings)) return;
				if (e.touches.length > 0) {
					touchStateMap.set(view, {
						startX: e.touches[0].clientX,
						startY: e.touches[0].clientY
					});
				}
			},
			touchend(e: TouchEvent, view: EditorView) {
				if (!isLorePopoverEnabled(plugin.settings)) return;
				const state = touchStateMap.get(view);
				if (!state) return;

				const { startX, startY } = state;
				touchStateMap.delete(view);

				if (e.changedTouches.length > 0) {
					const dx = e.changedTouches[0].clientX - startX;
					const dy = e.changedTouches[0].clientY - startY;
					// 如果移动距离小于 10 像素，认为是轻点 (Tap)
					if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
						const target = (e.target as HTMLElement)?.closest('.wn-character-match') as HTMLElement;
						if (target) {
							const characterName = target.getAttribute('data-character');
							const bookPath = target.getAttribute('data-bookpath');
							
							if (characterName && bookPath && plugin.characterManager) {
								const charEntry = plugin.characterManager.getCharacterFile(bookPath, characterName);
								if (charEntry) {
									const chapterFile = view?.state?.field?.(editorInfoField, false)?.file ?? null;
									new LoreHoverPopover(target, charEntry, plugin, true, bookPath, { chapterFile });
								}
							}
						}
					}
				}
			}
		}
	});

	return hoverPlugin;
}
