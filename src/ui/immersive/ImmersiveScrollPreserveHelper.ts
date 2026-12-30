import type { App, EventRef, WorkspaceLeaf } from 'obsidian';
import { MarkdownView } from 'obsidian';
import { EditorView } from '@codemirror/view';
import type { StateEffect } from '@codemirror/state';
import type { PreservedWorkspaceItem } from './types';

export interface EntryScrollAnchor {
	view: EditorView;
	doc: EditorView['state']['doc'];
	position: number;
	yMargin: number;
	effect: StateEffect<unknown>;
}

export interface BackgroundScrollPosition {
	view: MarkdownView;
	filePath: string;
	scroll: number;
	ownerDocument: Document;
	cleanup?: () => void;
}

export interface ImmersiveScrollPreserveContext {
	app: App;
	isImmersiveActive: boolean;
	isTransitioning: boolean;
	entryScrollAnchor: EntryScrollAnchor | null;
	preservedMainLeaf: WorkspaceLeaf | null;
	preservedBranches: Set<HTMLElement>;
	preservedDimensions: Map<PreservedWorkspaceItem, {
		size: number | undefined;
		styles?: Record<string, string>;
	}>;
	backgroundScrollPositions: Map<WorkspaceLeaf, BackgroundScrollPosition>;
	backgroundScrollLeafRef: EventRef | null;
	backgroundScrollLayoutRef: EventRef | null;
	backgroundScrollFrame: { leaf: WorkspaceLeaf; ownerWindow: Window; id: number; timer?: number } | null;
	createdImmersiveLeaves: Set<WorkspaceLeaf>;
	discardBackgroundScroll: (leaf: WorkspaceLeaf) => void;
	pruneBackgroundScrollPositions: () => void;
	cancelBackgroundScrollFrame: (forLeaf?: WorkspaceLeaf) => void;
}

/** 用屏幕上真实可见的文字和偏移量作锚点，避免留白变化或旧进度缓存带来累计偏移。 */
export function captureEditorScrollEffectOp(
	ctx: ImmersiveScrollPreserveContext,
	view: MarkdownView | undefined
): StateEffect<unknown> | undefined {
	const cm = view?.editor?.cm;
	if (!ctx.isImmersiveActive) ctx.entryScrollAnchor = null;
	if (!cm) return undefined;
	if (cm.scrollDOM?.clientHeight && cm.scrollDOM.scrollTop > 0 && cm.posAtCoords && cm.coordsAtPos && cm.contentDOM) {
		const viewport = cm.scrollDOM.getBoundingClientRect();
		const entry = ctx.entryScrollAnchor;
		if (ctx.isImmersiveActive && entry?.view === cm && cm.state?.doc === entry.doc) {
			const coords = cm.coordsAtPos(entry.position);
			if (coords && Math.abs(coords.top - viewport.top - entry.yMargin) <= 1) return entry.effect;
		}
		const position = cm.posAtCoords({
			x: Math.max(viewport.left, cm.contentDOM.getBoundingClientRect().left) + 2,
			y: viewport.top + Math.min(cm.defaultLineHeight || 24, cm.scrollDOM.clientHeight / 2)
		});
		const coords = position === null ? null : cm.coordsAtPos(position);
		if (position !== null && coords) {
			const yMargin = Math.max(0, coords.top - viewport.top);
			const effect = EditorView.scrollIntoView(position, { y: 'start', yMargin });
			if (!ctx.isImmersiveActive && cm.state?.doc) {
				ctx.entryScrollAnchor = { view: cm, doc: cm.state.doc, position, yMargin, effect };
			}
			return effect;
		}
	}
	return cm.scrollSnapshot?.();
}

/** 等 Banner 等异步内容排版稳定后，按正文位置恢复，避免首次测量的像素偏差。 */
export async function restoreLogicalScrollOp(
	view: MarkdownView,
	logicalScroll: number,
	left: number
): Promise<void> {
	const cm = view.editor?.cm;
	if (!cm?.scrollDOM) return;
	const ownerWindow = cm.dom.ownerDocument?.defaultView || window;
	const filePath = view.file?.path;
	const doc = cm.state?.doc;
	let cancelled = false;
	const cancel = () => { cancelled = true; };
	const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
	for (const event of events) cm.dom.addEventListener(event, cancel, { capture: true, passive: true });
	try {
		let previousGeometry = '';
		let stableSamples = 0;
		for (let attempt = 0; attempt < 20 && stableSamples < 3; attempt++) {
			await new Promise<void>(resolve => ownerWindow.setTimeout(resolve, 50));
			if (cancelled || view.file?.path !== filePath || cm.state?.doc !== doc) return;
			const geometry = [
				cm.contentHeight,
				cm.scrollDOM.scrollHeight,
				cm.scrollDOM.clientWidth,
				cm.scrollDOM.clientHeight,
				cm.documentPadding.top,
				cm.documentPadding.bottom
			].join(',');
			stableSamples = geometry === previousGeometry ? stableSamples + 1 : 0;
			previousGeometry = geometry;
		}
		view.setEphemeralState({ scroll: logicalScroll });
		view.editor.scrollTo(left, null);
	} finally {
		for (const event of events) cm.dom.removeEventListener(event, cancel, true);
	}
}

/** 暂时隐藏主编辑器之外的普通分支，沿用原 Leaf、编辑器和第三方插件 DOM。 */
export function preserveNormalWorkspaceOp(
	ctx: ImmersiveScrollPreserveContext,
	mainLeaf: WorkspaceLeaf
): void {
	restoreNormalWorkspaceOp(ctx);
	rememberBackgroundScrollPositionsOp(ctx, mainLeaf);
	ctx.preservedMainLeaf = mainLeaf;
	let item = mainLeaf as unknown as PreservedWorkspaceItem;
	let parent = item.parent;
	while (parent?.children) {
		for (const child of parent.children) {
			if (!ctx.preservedDimensions.has(child)) {
				const style = child.containerEl?.style;
				ctx.preservedDimensions.set(child, {
					size: child.size,
					styles: style ? {
						width: style.width || '',
						height: style.height || '',
						flex: style.flex || '',
						'flex-grow': style.flexGrow || '',
						'flex-basis': style.flexBasis || ''
					} : undefined
				});
			}
			if (child !== item && child.containerEl) {
				child.containerEl.classList.add('wn-immersive-preserved-branch');
				ctx.preservedBranches.add(child.containerEl);
				for (const handle of [child.containerEl.previousElementSibling, child.containerEl.nextElementSibling]) {
					if (handle?.classList.contains('workspace-leaf-resize-handle')) {
						handle.classList.add('wn-immersive-preserved-branch');
						ctx.preservedBranches.add(handle as HTMLElement);
					}
				}
			}
		}
		if (parent === (ctx.app.workspace.rootSplit as unknown as PreservedWorkspaceItem)) break;
		item = parent;
		parent = parent.parent;
	}
}

export function restoreNormalWorkspaceOp(ctx: ImmersiveScrollPreserveContext): void {
	for (const element of ctx.preservedBranches) element.classList.remove('wn-immersive-preserved-branch');
	ctx.preservedBranches.clear();
	for (const [item, state] of ctx.preservedDimensions) {
		item.size = state.size;
		if (typeof state.size === 'number') item.setDimension?.(state.size);
		if (state.styles) item.containerEl?.setCssProps(state.styles);
	}
	ctx.preservedDimensions.clear();
	ctx.preservedMainLeaf = null;
}

/** 隐藏编辑器的 scrollTop 是 0，必须使用视图保存的正文位置，并保留到标签重新显示。 */
export function rememberBackgroundScrollPositionsOp(
	ctx: ImmersiveScrollPreserveContext,
	mainLeaf: WorkspaceLeaf
): void {
	const ownerDocument = mainLeaf.containerEl?.ownerDocument;
	for (const leaf of ctx.backgroundScrollPositions.keys()) {
		if (leaf.containerEl?.ownerDocument !== ownerDocument) ctx.discardBackgroundScroll(leaf);
	}
	ctx.pruneBackgroundScrollPositions();
	ctx.discardBackgroundScroll(mainLeaf);
	for (const leaf of ctx.app.workspace.getLeavesOfType('markdown')) {
		if (leaf === mainLeaf || ctx.createdImmersiveLeaves.has(leaf) || ctx.backgroundScrollPositions.has(leaf)) continue;
		if (leaf.containerEl?.ownerDocument !== ownerDocument) continue;
		const view = leaf.view as MarkdownView;
		const scroll = view.getEphemeralState?.().scroll;
		if (view.file && typeof scroll === 'number' && Number.isFinite(scroll)) {
			const target = leaf.containerEl;
			const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
			const onUserIntent = () => {
				if (ctx.isImmersiveActive || ctx.isTransitioning) return;
				ctx.discardBackgroundScroll(leaf);
			};
			let cleanup: (() => void) | undefined;
			if (target && typeof target.addEventListener === 'function') {
				for (const event of events) target.addEventListener(event, onUserIntent, { capture: true, passive: true });
				cleanup = () => {
					for (const event of events) target.removeEventListener(event, onUserIntent, true);
				};
			}
			ctx.backgroundScrollPositions.set(leaf, { view, filePath: view.file.path, scroll, ownerDocument, cleanup });
		}
	}
	if (ctx.backgroundScrollPositions.size && !ctx.backgroundScrollLeafRef) {
		ctx.backgroundScrollLeafRef = ctx.app.workspace.on('active-leaf-change', leaf => {
			ctx.cancelBackgroundScrollFrame();
			if (!leaf || ctx.isImmersiveActive || ctx.isTransitioning) return;
			ctx.pruneBackgroundScrollPositions();
			const position = ctx.backgroundScrollPositions.get(leaf);
			if (!position) return;
			const ownerWindow = leaf.containerEl?.ownerDocument?.defaultView || window;
			const id = ownerWindow.requestAnimationFrame(() => {
				ctx.backgroundScrollFrame = null;
				if (ctx.isImmersiveActive || ctx.isTransitioning || ctx.app.workspace.getActiveViewOfType(MarkdownView) !== position.view) return;
				if (ctx.backgroundScrollPositions.get(leaf) !== position || leaf.view !== position.view || position.view.file?.path !== position.filePath) return;
				if (leaf.containerEl?.ownerDocument !== position.ownerDocument) {
					ctx.discardBackgroundScroll(leaf);
					return;
				}
				position.view.setEphemeralState({ scroll: position.scroll });
				const timer = ownerWindow.setTimeout(() => {
					ctx.backgroundScrollFrame = null;
					if (ctx.isImmersiveActive || ctx.isTransitioning || ctx.app.workspace.getActiveViewOfType(MarkdownView) !== position.view) return;
					if (ctx.backgroundScrollPositions.get(leaf) !== position || leaf.view !== position.view || position.view.file?.path !== position.filePath) return;
					if (leaf.containerEl?.ownerDocument !== position.ownerDocument) {
						ctx.discardBackgroundScroll(leaf);
						return;
					}
					position.view.setEphemeralState({ scroll: position.scroll });
					ctx.discardBackgroundScroll(leaf);
				}, 60);
				ctx.backgroundScrollFrame = { leaf, ownerWindow, id: 0, timer };
			});
			ctx.backgroundScrollFrame = { leaf, ownerWindow, id };
		});
		ctx.backgroundScrollLayoutRef = ctx.app.workspace.on('layout-change', () => {
			if (!ctx.isTransitioning) ctx.pruneBackgroundScrollPositions();
		});
	}
}
