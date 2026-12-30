import { MarkdownView, TFile, setIcon, type App, type WorkspaceLeaf } from 'obsidian';
import { Logger } from '../../utils/Logger';
import { t } from '../../i18n';
import { showWarningNotice } from '../../services/PluginNoticeService';
import type { ImmersiveReferenceManager } from '../../services/ImmersiveReferenceManager';
import { ImmersiveReferenceSearchModal } from '../ImmersiveReferenceSearchModal';
import type { MobileImmersiveController } from '../MobileImmersiveController';
import type { CaretRestoreOptions } from './types';

export interface ImmersiveReferenceContext {
	app: App;
	getVaultMarkdownFiles?: () => TFile[];
	referenceManager: Pick<ImmersiveReferenceManager, 'getWorkPath' | 'getReferenceFilePath' | 'setReferenceFilePath'>;
	mobileController: MobileImmersiveController | null;
	sessionMode: 'desktop' | 'mobile' | null;
	isImmersiveActive: boolean;
	isExiting: boolean;
	layoutGeneration: number;
	currentMainWorkPath: string;
	referenceSwitchSeq: number;
	activeSearchModal: ImmersiveReferenceSearchModal | null;
	activeSearchModalLeaf: WorkspaceLeaf | null;
	lastReferenceLeaf: WorkspaceLeaf | null;
	leafOperationQueues: Map<WorkspaceLeaf, Promise<void>>;
	leafSwitchSeqs: WeakMap<WorkspaceLeaf, number>;
	programmaticReferenceLeaves: WeakSet<WorkspaceLeaf>;
	refToolbarCleanups: Map<WorkspaceLeaf, { toolbarEl: HTMLElement; cleanup: () => void }>;
	isReferenceSessionCurrent: (generation: number) => boolean;
	isOwnedReferenceLeaf: (leaf: WorkspaceLeaf | null | undefined) => boolean;
	getMainEditorLeaf: () => WorkspaceLeaf | null;
	getMainEditorFile: () => TFile | null;
	getReferenceLeaves: () => WorkspaceLeaf[];
	restoreMainEditorFocus: (caretRestore?: CaretRestoreOptions) => void;
}

export function invalidateReferenceLeafOp(
	ctx: ImmersiveReferenceContext,
	leaf: WorkspaceLeaf
): Promise<void> {
	ctx.leafSwitchSeqs.set(leaf, (ctx.leafSwitchSeqs.get(leaf) ?? 0) + 1);
	const existingToolbar = ctx.refToolbarCleanups.get(leaf);
	if (existingToolbar) {
		try {
			existingToolbar.cleanup();
		} catch { /* ignored */ }
		ctx.refToolbarCleanups.delete(leaf);
	}
	if (ctx.activeSearchModal && ctx.activeSearchModalLeaf === leaf) {
		const modal = ctx.activeSearchModal;
		ctx.activeSearchModal = null;
		ctx.activeSearchModalLeaf = null;
		try {
			modal.close();
		} catch { /* ignored */ }
	}
	if (ctx.lastReferenceLeaf === leaf) {
		ctx.lastReferenceLeaf = null;
	}
	const pending = ctx.leafOperationQueues.get(leaf);
	return pending ? pending.catch(() => {}) : Promise.resolve();
}

export function attachReferenceToolbarOp(
	ctx: ImmersiveReferenceContext,
	leaf: WorkspaceLeaf,
	openReferenceFile: (file: TFile, leaf?: WorkspaceLeaf | null, caretRestore?: CaretRestoreOptions) => Promise<void>
): void {
	if (!leaf?.containerEl || !ctx.isImmersiveActive || ctx.isExiting) return;
	if (ctx.sessionMode === 'mobile' && !ctx.isOwnedReferenceLeaf(leaf)) return;
	if (!leaf.containerEl.classList?.contains('wn-immersive-reference-view')) return;

	const ownerDoc = leaf.containerEl.ownerDocument;
	if (!ownerDoc) return;

	const hostEl = leaf.containerEl.querySelector('.workspace-leaf-content') ?? leaf.containerEl;
	if (typeof hostEl.createDiv !== 'function') return;

	const existingToolbar = ctx.refToolbarCleanups.get(leaf);
	if (existingToolbar?.toolbarEl.parentElement === hostEl) return;
	if (existingToolbar) {
		existingToolbar.cleanup();
		ctx.refToolbarCleanups.delete(leaf);
	}

	const toolbarEl = hostEl.createDiv({ cls: 'wn-immersive-ref-toolbar' });

	const searchBtn = toolbarEl.createEl('button', {
		cls: 'clickable-icon',
		attr: {
			'aria-label': t('immersive.search-reference-tooltip'),
			type: 'button'
		}
	});
	setIcon(searchBtn, 'search');

	const openSearch = (evt: Event) => {
		evt.preventDefault();
		evt.stopPropagation();

		if (!ctx.isImmersiveActive || ctx.isExiting) return;

		const mainLeaf = ctx.getMainEditorLeaf();
		const mdView = mainLeaf?.view instanceof MarkdownView ? mainLeaf.view : null;
		const editor = mdView?.editor;
		const cursor = editor ? editor.getCursor() : null;
		const selections = editor ? editor.listSelections() : null;

		const generation = ctx.layoutGeneration;
		const caret = { cursor, selections, targetFilePath: mdView?.file?.path };
		const onCancel = () => {
			if (ctx.activeSearchModal !== modal) return;
			ctx.activeSearchModal = null;
			ctx.activeSearchModalLeaf = null;
			if (ctx.isReferenceSessionCurrent(generation) && ctx.sessionMode !== 'mobile') {
				ctx.restoreMainEditorFocus(caret);
			}
		};

		const onChoose = (file: TFile) => {
			if (ctx.activeSearchModal === modal) {
				ctx.activeSearchModal = null;
				ctx.activeSearchModalLeaf = null;
			}
			if (ctx.isReferenceSessionCurrent(generation) && ctx.isOwnedReferenceLeaf(leaf)) {
				void openReferenceFile(file, leaf, caret);
			}
		};

		const modal = new ImmersiveReferenceSearchModal(
			ctx.app,
			{
				getVaultMarkdownFiles: () =>
					typeof ctx.getVaultMarkdownFiles === 'function'
						? ctx.getVaultMarkdownFiles()
						: []
			},
			onChoose,
			onCancel
		);
		const previousModal = ctx.activeSearchModal;
		ctx.activeSearchModal = modal;
		ctx.activeSearchModalLeaf = leaf;
		previousModal?.close();
		modal.open();
	};

	searchBtn.addEventListener('click', openSearch);

	const cleanup = () => {
		searchBtn.removeEventListener('click', openSearch);
		toolbarEl.remove();
	};

	ctx.refToolbarCleanups.set(leaf, { toolbarEl, cleanup });
}

export function queueReferenceOpenOp(
	ctx: ImmersiveReferenceContext,
	leaf: WorkspaceLeaf,
	file: TFile | null,
	workPath: string,
	persist: boolean,
	attachReferenceToolbar: (leaf: WorkspaceLeaf) => void,
	caretRestore?: CaretRestoreOptions
): Promise<void> {
	const generation = ctx.layoutGeneration;
	const workSequence = ctx.referenceSwitchSeq;
	const sequence = (ctx.leafSwitchSeqs.get(leaf) ?? 0) + 1;
	ctx.leafSwitchSeqs.set(leaf, sequence);
	const isCurrent = () => ctx.isReferenceSessionCurrent(generation)
		&& workSequence === ctx.referenceSwitchSeq
		&& sequence === ctx.leafSwitchSeqs.get(leaf)
		&& ctx.isOwnedReferenceLeaf(leaf);
	const previous = ctx.leafOperationQueues.get(leaf) ?? Promise.resolve();
	const operation = previous.catch(() => {}).then(async () => {
		if (!isCurrent()) return;
		ctx.programmaticReferenceLeaves.add(leaf);
		try {
			if (file) {
				const currentFile = ctx.app.vault.getAbstractFileByPath(file.path);
				if (!(currentFile instanceof TFile) || currentFile.extension !== 'md') {
					showWarningNotice(t('immersive.reference-file-invalid'));
					return;
				}
				await leaf.openFile(currentFile, { active: false, state: { mode: 'preview' } });
			} else {
				await leaf.setViewState({ type: 'empty' });
			}
			await leaf.loadIfDeferred?.();
			if (!isCurrent()) return;
			leaf.containerEl.classList.add('wn-immersive-reference-view');
			if (ctx.sessionMode === 'mobile') {
				ctx.mobileController?.handleReferenceOpened(file, leaf);
			}
			attachReferenceToolbar(leaf);
			if (persist && file) {
				ctx.lastReferenceLeaf = leaf;
				if (ctx.sessionMode !== 'mobile') {
					ctx.restoreMainEditorFocus(caretRestore);
				}
				await ctx.referenceManager.setReferenceFilePath(workPath, file.path);
			}
			if (isCurrent()) {
				ctx.app.workspace.trigger('webnovel:immersive-reference-ready');
			}
		} catch (error) {
			Logger.warn('[ImmersiveModeManager] 打开参考文档失败:', error);
			if (isCurrent()) {
				showWarningNotice(t('immersive.reference-open-failed'));
				if (ctx.sessionMode !== 'mobile') {
					ctx.restoreMainEditorFocus(caretRestore);
				}
			}
		} finally {
			ctx.programmaticReferenceLeaves.delete(leaf);
		}
	});
	ctx.leafOperationQueues.set(leaf, operation);
	return operation.finally(() => {
		if (ctx.leafOperationQueues.get(leaf) === operation) ctx.leafOperationQueues.delete(leaf);
	});
}

export function updateLastReferenceFilePathOp(ctx: ImmersiveReferenceContext): void {
	const workPath = ctx.referenceManager.getWorkPath(ctx.getMainEditorFile());
	if (workPath !== ctx.currentMainWorkPath) return;
	const leaves = ctx.getReferenceLeaves();
	const leaf = ctx.lastReferenceLeaf && leaves.includes(ctx.lastReferenceLeaf) ? ctx.lastReferenceLeaf : leaves[0];
	if (!leaf || ctx.leafOperationQueues.has(leaf)) return;
	const file = (leaf.view as MarkdownView).file;
	if (file instanceof TFile && file.extension === 'md') {
		if (ctx.sessionMode === 'mobile' && file.path !== ctx.mobileController?.getExpectedReferencePath()) {
			return;
		}
		void ctx.referenceManager.setReferenceFilePath(workPath, file.path);
	}
}
