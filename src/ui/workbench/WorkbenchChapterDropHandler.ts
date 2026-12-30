import type { App, TFile } from 'obsidian';
import { ChapterSorter } from '../../services/ChapterSorter';
import { showWarningNotice } from '../../services/PluginNoticeService';
import type { WritingJourneyService } from '../../services/WritingJourneyService';
import { getDeterministicChapterDisplayOrder } from '../../utils/chapterDisplayOrder';
import { Logger } from '../../utils/Logger';
import { t } from '../../i18n';
import { ConfirmModal } from './modals';

export interface WorkbenchChapterDropContext {
	app: App;
	containerEl: HTMLElement;
	currentBookPath: string | null;
	isReorderingChapters: boolean;
	isSavingMetadata: boolean;
	settings: {
		enableSmartChapterSort: boolean;
		customSortOrder?: Record<string, number>;
	};
	writingJourneyService?: Pick<WritingJourneyService, 'markHandledRename' | 'recordChapterRenamed'>;
	saveSettings: () => Promise<void>;
	refreshAllExplorers: () => void;
	getBookMarkdownFiles: () => TFile[];
	isEligibleChapterFile: (file: TFile) => boolean;
	reloadBoard: () => Promise<void>;
	setTrackedTimeout: (win: Window, callback: () => void, delay: number) => number;
}

export async function handleChapterDropOp(
	ctx: WorkbenchChapterDropContext,
	fromPath: string,
	toPath: string,
	insertAfter: boolean
): Promise<void> {
	if (ctx.isReorderingChapters) return;
	if (fromPath === toPath) return;

	const fromFolder = fromPath.substring(0, fromPath.lastIndexOf('/'));
	const toFolder = toPath.substring(0, toPath.lastIndexOf('/'));
	if (fromFolder !== toFolder) {
		showWarningNotice(t('error.cross-volume-drag-not-supported'));
		return;
	}

	const rawFiles = ctx.getBookMarkdownFiles().filter((file: TFile) => ctx.isEligibleChapterFile(file));

	const files = getDeterministicChapterDisplayOrder(rawFiles, {
		currentBookPath: ctx.currentBookPath || '',
		isDescending: false,
		enableSmartChapterSort: ctx.settings.enableSmartChapterSort,
		customSortOrder: ctx.settings.customSortOrder
	});

	const fromIdx = files.findIndex((f: TFile) => f.path === fromPath);
	const toIdx = files.findIndex((f: TFile) => f.path === toPath);
	if (fromIdx === -1 || toIdx === -1) return;

	let targetIdx = insertAfter ? toIdx + 1 : toIdx;
	if (fromIdx < targetIdx) targetIdx--;

	if (fromIdx === targetIdx) return;

	const movedFile = files[fromIdx];
	const newFiles = [...files];
	newFiles.splice(fromIdx, 1);
	newFiles.splice(targetIdx, 0, movedFile);

	const startIdx = Math.min(fromIdx, targetIdx);
	const endIdx = Math.max(fromIdx, targetIdx);
	const affectedFiles = newFiles.slice(startIdx, endIdx + 1);

	const renameOperations: { file: TFile; oldName: string; newName: string; newPath: string }[] = [];
	const customOrderUpdates: Record<string, number> = { ...ctx.settings.customSortOrder };

	const originalSlots = files.slice(startIdx, endIdx + 1).map((f: TFile) => ({
		file: f,
		ext: ChapterSorter.extractChapterNumber(f.name)
	}));

	const isMainSequenceDecimal = originalSlots.every(s => Boolean(s.ext?.isDecimal));

	const mainSlots = originalSlots.filter(s => {
		if (!s.ext || s.ext.number === -1) return false;
		if (s.ext.isDecimal && !isMainSequenceDecimal) return false;
		return true;
	});

	const mainFiles = affectedFiles.filter(f => {
		const ext = ChapterSorter.extractChapterNumber(f.name);
		if (!ext || ext.number === -1) return false;
		if (ext.isDecimal && !isMainSequenceDecimal) return false;
		return true;
	});

	if (mainSlots.length === mainFiles.length && mainSlots.length > 0) {
		for (let i = 0; i < mainFiles.length; i++) {
			const file = mainFiles[i];
			const targetSlot = mainSlots[i];

			if (file.path === targetSlot.file.path) continue;

			const ext = ChapterSorter.extractChapterNumber(file.name);
			if (!ext || !ext.numStr || !ext.rulePattern) continue;

			const targetExt = targetSlot.ext;
			if (!targetExt) continue;

			let newNumStr = targetExt.number.toString();
			if (ext.isChinese) {
				newNumStr = ChapterSorter.toChineseNumber(targetExt.number);
			} else if (ext.numStr.startsWith('0') && !newNumStr.startsWith('0')) {
				newNumStr = newNumStr.padStart(ext.numStr.length, '0');
			}

			const numStr = ext.numStr;
			const regex = new RegExp(ext.rulePattern, 'i');
			const newBasename = file.basename.replace(regex, (match: string, p1: string, p2: string) => {
				if (p1 === numStr) return match.replace(p1, newNumStr);
				if (p2 === numStr) return match.replace(p2, newNumStr);
				return match.replace(numStr, newNumStr);
			});

			const newName = `${newBasename}.md`;
			const newPath = file.parent && file.parent.path !== '/' ? `${file.parent.path}/${newName}` : newName;

			if (newPath !== file.path) {
				renameOperations.push({ file, oldName: file.name, newName, newPath });
			}
		}
	}

	let hasCollision = false;
	let collisionMsg = '';
	for (const op of renameOperations) {
		const existing = ctx.app.vault.getAbstractFileByPath(op.newPath);
		if (existing && !renameOperations.some(o => o.file.path === op.newPath)) {
			hasCollision = true;
			collisionMsg = op.newPath;
			break;
		}
	}

	const executeRenames = async () => {
		ctx.isReorderingChapters = true;
		ctx.isSavingMetadata = true;
		try {
			const timestamp = Date.now();
			const tempOps = renameOperations.map((op, idx) => {
				const originalPath = op.file.path;
				const baseWithoutExt = op.newPath.replace(/\.md$/i, '');
				const tempPath = `${baseWithoutExt}_temp_${timestamp}_${idx}.md`;
				return { ...op, originalPath, tempPath };
			});

			const completedStep1: Array<{ file: TFile; originalPath: string }> = [];
			try {
				for (let i = 0; i < tempOps.length; i++) {
					const op = tempOps[i];
					ctx.writingJourneyService?.markHandledRename(op.originalPath, op.tempPath);
					await ctx.app.fileManager.renameFile(op.file, op.tempPath);
					completedStep1.push({ file: op.file, originalPath: op.originalPath });
					if ((i + 1) % 5 === 0) {
						await new Promise<void>(resolve => window.setTimeout(resolve, 0));
					}
				}
			} catch (step1Err) {
				for (const { file, originalPath } of completedStep1.reverse()) {
					try {
						ctx.writingJourneyService?.markHandledRename(file.path, originalPath);
						await ctx.app.fileManager.renameFile(file, originalPath);
					} catch { /* rollback best effort */ }
				}
				throw step1Err;
			}

			const completedStep2: Array<{ file: TFile; tempPath: string }> = [];
			try {
				for (let i = 0; i < tempOps.length; i++) {
					const op = tempOps[i];
					ctx.writingJourneyService?.markHandledRename(op.tempPath, op.newPath);
					await ctx.app.fileManager.renameFile(op.file, op.newPath);
					completedStep2.push({ file: op.file, tempPath: op.tempPath });
					if ((i + 1) % 5 === 0) {
						await new Promise<void>(resolve => window.setTimeout(resolve, 0));
					}
				}
			} catch (step2Err) {
				for (const { file, tempPath } of completedStep2.reverse()) {
					try {
						ctx.writingJourneyService?.markHandledRename(file.path, tempPath);
						await ctx.app.fileManager.renameFile(file, tempPath);
					} catch { /* rollback best effort */ }
				}
				for (const { file, originalPath } of completedStep1.reverse()) {
					try {
						ctx.writingJourneyService?.markHandledRename(file.path, originalPath);
						await ctx.app.fileManager.renameFile(file, originalPath);
					} catch { /* rollback best effort */ }
				}
				throw step2Err;
			}

			if (ctx.currentBookPath && ctx.writingJourneyService) {
				for (const op of tempOps) {
					const oldTitle = op.oldName.replace(/\.md$/, '');
					const newTitle = op.newName.replace(/\.md$/, '');
					try {
						await ctx.writingJourneyService.recordChapterRenamed(
							ctx.currentBookPath,
							op.originalPath,
							op.newPath,
							oldTitle,
							newTitle
						);
					} catch (journeyErr) {
						Logger.error('[WorkbenchView] Failed to record chapter rename journey event:', journeyErr);
					}
				}
			}

			newFiles.forEach((f, idx) => {
				const finalPath = renameOperations.find(op => op.file === f)?.newPath || f.path;
				customOrderUpdates[finalPath] = idx;
			});

			ctx.settings.customSortOrder = customOrderUpdates;
			await ctx.saveSettings();
			ctx.refreshAllExplorers();
			ctx.isSavingMetadata = false;
			await ctx.reloadBoard();
		} catch (e) {
			showWarningNotice(t('workbench.rename-failed', { error: String(e) }) || ('重命名失败: ' + String(e)));
		} finally {
			ctx.isReorderingChapters = false;
			const win = ctx.containerEl.ownerDocument?.defaultView ?? window;
			ctx.setTrackedTimeout(win, () => { ctx.isSavingMetadata = false; }, 500);
		}
	};

	if (hasCollision) {
		new ConfirmModal(
			ctx.app,
			t('workbench.confirm-overwrite-rename', { name: collisionMsg }) || `目标文件 ${collisionMsg} 已存在，是否强制覆盖重命名？`,
			() => {
				void executeRenames();
			}
		).open();
	} else {
		void executeRenames();
	}
}
