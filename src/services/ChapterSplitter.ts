import { showPluginNotice, showWarningNotice } from './PluginNoticeService';
import { MarkdownView, TFile, type App, type Editor, type TFolder } from 'obsidian';
import { Logger } from '../utils/Logger';
import { t } from '../i18n';
import { ChapterSorter } from './ChapterSorter';
import { resolveChapterTemplateContent, type ChapterTemplateSettings } from '../utils/template';

const activeFiles = new Set<TFile>();

export interface SplitAnalysis {
	canSplit: boolean;
	rejectReason?: 'frontmatter' | 'malformed-frontmatter' | 'empty-body';
	sourceFm: string;
	bodyPrefix: string;
	bodySuffix: string;
	prefix: string;
	suffix: string;
}

export interface FilenameValidation {
	valid: boolean;
	basename?: string;
	errorKey?: string;
}

import { findBookRoot, type CurrentBookContextPlugin } from '../utils/path';

export interface ChapterCascadeRenameOp {
	file: TFile;
	oldBasename: string;
	newBasename: string;
	oldPath: string;
	newPath: string;
}

export interface ChapterCascadePlan {
	canCascade: boolean;
	targetBaseName: string;
	targetPath: string;
	operations: ChapterCascadeRenameOp[];
	collisionPath?: string;
}

export type ChapterSplitCollisionResult =
	| { action: 'rename'; basename: string }
	| { action: 'cascade' };

export interface ChapterSplitOptions {
	app: App;
	view: MarkdownView;
	editor: Editor;
	settings: ChapterTemplateSettings;
	onRequestName?: (
		suggestedName: string,
		folder: TFolder | null,
		reason: 'unrecognized' | 'collision',
		cascadePlan?: ChapterCascadePlan | null
	) => Promise<string | ChapterSplitCollisionResult | null>;
	onRefreshExplorer?: () => void;
	writingJourneyService?: {
		markHandledCreate(path: string): void;
		markHandledRename?(oldPath: string, newPath: string): void;
		recordChapterCreated(bookPath: string, path: string, title: string, source?: string): Promise<void>;
		recordChapterRenamed?(
			bookPath: string,
			oldPath: string,
			newPath: string,
			oldTitle: string,
			newTitle: string
		): Promise<void>;
	};
	plugin?: CurrentBookContextPlugin & {
		cacheManager: { isEligibleForChapterList(file: TFile): boolean };
	};
	onStructuralEdit?: (file: TFile, preContent: string, postContent: string) => void;
}

/**
 * Calculates character offset for a 0-indexed line/ch cursor position in text.
 */
export function calculateOffset(text: string, pos: { line: number; ch: number }): number {
	const lines = text.split('\n');
	if (pos.line < 0) return 0;
	if (pos.line >= lines.length) return text.length;
	let offset = 0;
	for (let i = 0; i < pos.line; i++) {
		offset += lines[i].length + 1;
	}
	const currentLine = lines[pos.line];
	const maxCh = currentLine.endsWith('\r') ? Math.max(0, currentLine.length - 1) : currentLine.length;
	const effectiveCh = Math.min(Math.max(0, pos.ch), maxCh);
	return Math.min(offset + effectiveCh, text.length);
}

/**
 * Converts character offset to 0-indexed line and ch in text.
 */
export function calculatePosition(text: string, offset: number): { line: number; ch: number } {
	const clamped = Math.max(0, Math.min(offset, text.length));
	const lines = text.slice(0, clamped).split('\n');
	const line = lines.length - 1;
	const lastLine = lines[line];
	const ch = lastLine.endsWith('\r') ? Math.max(0, lastLine.length - 1) : lastLine.length;
	return { line, ch };
}

/**
 * Pure analyzer for frontmatter boundaries and body split viability.
 */
export function analyzeSplitContent(text: string, cursorOffset: number): SplitAnalysis {
	const hasFmStart = /^---(?:\r?\n|$)/.test(text);
	const fmMatch = /^---\r?\n([\s\S]*?\r?\n)?(?:---|\.\.\.)(?:\r?\n|$)/.exec(text);

	if (hasFmStart && !fmMatch) {
		return {
			canSplit: false,
			rejectReason: 'malformed-frontmatter',
			sourceFm: '',
			bodyPrefix: '',
			bodySuffix: '',
			prefix: '',
			suffix: ''
		};
	}

	let sourceFm = '';
	let fmEnd = 0;
	if (fmMatch) {
		sourceFm = fmMatch[0];
		fmEnd = sourceFm.length;
		if (cursorOffset < fmEnd) {
			return {
				canSplit: false,
				rejectReason: 'frontmatter',
				sourceFm,
				bodyPrefix: '',
				bodySuffix: '',
				prefix: '',
				suffix: ''
			};
		}
	}

	const bodyPrefix = text.slice(fmEnd, cursorOffset);
	const bodySuffix = text.slice(cursorOffset);

	if (bodyPrefix.trim().length === 0 || bodySuffix.trim().length === 0) {
		return {
			canSplit: false,
			rejectReason: 'empty-body',
			sourceFm,
			bodyPrefix,
			bodySuffix,
			prefix: text.slice(0, cursorOffset),
			suffix: text.slice(cursorOffset)
		};
	}

	return {
		canSplit: true,
		sourceFm,
		bodyPrefix,
		bodySuffix,
		prefix: text.slice(0, cursorOffset),
		suffix: text.slice(cursorOffset)
	};
}

export function countTrailingLineEndings(str: string): number {
	let count = 0;
	let i = str.length;
	while (i > 0) {
		if (str[i - 1] === '\n') {
			count++;
			i--;
			if (i > 0 && str[i - 1] === '\r') {
				i--;
			}
		} else {
			break;
		}
	}
	return count;
}

export function countLeadingLineEndings(str: string): number {
	let count = 0;
	let i = 0;
	while (i < str.length) {
		if (str[i] === '\r' && i + 1 < str.length && str[i + 1] === '\n') {
			count++;
			i += 2;
		} else if (str[i] === '\n') {
			count++;
			i++;
		} else {
			break;
		}
	}
	return count;
}

/**
 * Combines template content and split suffix according to project rules:
 * - No template => exact suffix, cursor at start of moved text.
 * - Template => preserves template including properties/body, adds only necessary blank-line separator
 *   (at least two line endings at join; does not trim either original template or suffix),
 *   appends untouched suffix, and positions cursor at the first moved text.
 */
export function combineTemplateAndSuffix(
	template: string | null | undefined,
	suffix: string
): { content: string; targetCursorPos: { line: number; ch: number } } {
	if (!template) {
		let focusOffset = 0;
		while (focusOffset < suffix.length && (suffix[focusOffset] === '\r' || suffix[focusOffset] === '\n')) {
			focusOffset++;
		}
		return {
			content: suffix,
			targetCursorPos: calculatePosition(suffix, focusOffset)
		};
	}

	const trailing = countTrailingLineEndings(template);
	const leading = countLeadingLineEndings(suffix);
	const total = trailing + leading;
	const needed = Math.max(0, 2 - total);

	const isCrlf = template.includes('\r\n') || suffix.includes('\r\n');
	const newline = isCrlf ? '\r\n' : '\n';
	const separator = newline.repeat(needed);

	const content = template + separator + suffix;
	const movedTextStart = template.length + separator.length;
	let focusOffset = movedTextStart;
	while (focusOffset < content.length && (content[focusOffset] === '\r' || content[focusOffset] === '\n')) {
		focusOffset++;
	}

	return {
		content,
		targetCursorPos: calculatePosition(content, focusOffset)
	};
}

function hasInvalidFilenameChars(name: string): boolean {
	for (let i = 0; i < name.length; i++) {
		const code = name.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) {
			return true;
		}
	}
	return /[:*?"<>|]/.test(name);
}

/**
 * Validates user-entered chapter name against traversal, reserved names, invalid chars and collisions.
 */
export function validateChapterBasename(input: string, app: App, folder: TFolder | null): FilenameValidation {
	let cleanName = input.trim();
	if (!cleanName) {
		return { valid: false, errorKey: 'modal.split-chapter-name-empty' };
	}

	if (cleanName.toLowerCase().endsWith('.md')) {
		cleanName = cleanName.slice(0, -3).trim();
	}

	if (!cleanName) {
		return { valid: false, errorKey: 'modal.split-chapter-name-empty' };
	}

	if (cleanName === '.' || cleanName === '..' || cleanName.includes('/') || cleanName.includes('\\')) {
		return { valid: false, errorKey: 'modal.split-chapter-invalid-chars' };
	}

	if (hasInvalidFilenameChars(cleanName) || cleanName.endsWith('.')) {
		return { valid: false, errorKey: 'modal.split-chapter-invalid-chars' };
	}

	if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i.test(cleanName)) {
		return { valid: false, errorKey: 'modal.split-chapter-reserved-name' };
	}

	const targetPath = folder && !folder.isRoot() ? `${folder.path}/${cleanName}.md` : `${cleanName}.md`;
	const existing = app.vault.getAbstractFileByPath(targetPath);
	if (existing !== null) {
		return { valid: false, errorKey: 'modal.split-chapter-already-exists' };
	}

	return { valid: true, basename: cleanName };
}

/**
 * Builds a consecutive cascade renumbering plan for inserting a split chapter as the next chapter.
 * Stops at the first gap in chapter numbering (Scheme A).
 */
export function buildCascadeRenamePlan(
	initialFile: TFile,
	targetBaseName: string,
	folder: TFolder | null,
	app: App
): ChapterCascadePlan | null {
	if (!folder || !targetBaseName) return null;

	const currentExt = ChapterSorter.extractChapterNumber(initialFile.name);
	if (!currentExt || currentExt.number < 0 || currentExt.isDecimal) {
		return null;
	}

	const nextNum = currentExt.number + 1;
	const folderPath = !folder.isRoot() ? folder.path : '';
	const targetPath = folderPath ? `${folderPath}/${targetBaseName}.md` : `${targetBaseName}.md`;

	const byNumber = new Map<number, TFile[]>();
	for (const child of folder.children) {
		if (!(child instanceof TFile) || child.extension !== 'md' || child === initialFile || child.path === initialFile.path) {
			continue;
		}
		const ext = ChapterSorter.extractChapterNumber(child.name);
		if (!ext || ext.number < nextNum || ext.isDecimal || ext.ruleIndex !== currentExt.ruleIndex) {
			continue;
		}
		const bucket = byNumber.get(ext.number);
		if (bucket) {
			bucket.push(child);
		} else {
			byNumber.set(ext.number, [child]);
		}
	}

	if (!byNumber.has(nextNum)) {
		return null;
	}

	const operations: ChapterCascadeRenameOp[] = [];
	let num = nextNum;
	while (byNumber.has(num)) {
		const filesAtNum = byNumber.get(num)!;
		for (const file of filesAtNum) {
			const newBasename = ChapterSorter.replaceChapterNumber(file.basename, num + 1);
			if (!newBasename) {
				return {
					canCascade: false,
					targetBaseName,
					targetPath,
					operations: []
				};
			}
			const newPath = folderPath ? `${folderPath}/${newBasename}.md` : `${newBasename}.md`;
			operations.push({
				file,
				oldBasename: file.basename,
				newBasename,
				oldPath: file.path,
				newPath
			});
		}
		num++;
	}

	const sourcePaths = new Set(operations.map((op) => op.oldPath));
	const seenNewPaths = new Set<string>([targetPath]);

	const existingAtTarget = app.vault.getAbstractFileByPath(targetPath);
	if (existingAtTarget !== null && !sourcePaths.has(targetPath)) {
		return {
			canCascade: false,
			targetBaseName,
			targetPath,
			operations,
			collisionPath: targetPath
		};
	}

	for (const op of operations) {
		if (seenNewPaths.has(op.newPath)) {
			return {
				canCascade: false,
				targetBaseName,
				targetPath,
				operations,
				collisionPath: op.newPath
			};
		}
		seenNewPaths.add(op.newPath);

		const existing = app.vault.getAbstractFileByPath(op.newPath);
		if (existing !== null && !sourcePaths.has(op.newPath)) {
			return {
				canCascade: false,
				targetBaseName,
				targetPath,
				operations,
				collisionPath: op.newPath
			};
		}
	}

	return {
		canCascade: operations.length > 0,
		targetBaseName,
		targetPath,
		operations
	};
}

async function executeTwoPhaseRenames(
	app: App,
	operations: readonly ChapterCascadeRenameOp[],
	writingJourneyService?: ChapterSplitOptions['writingJourneyService']
): Promise<void> {
	const batchId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
	const tempOps = operations.map((op, index) => {
		const parentPath = op.file.parent && !op.file.parent.isRoot() ? op.file.parent.path : '';
		const tempName = `__wn_split_tmp_${batchId}_${index}_${op.file.name}`;
		const tempPath = parentPath ? `${parentPath}/${tempName}` : tempName;
		return { ...op, tempPath };
	});

	const completedStep1: Array<{ file: TFile; originalPath: string }> = [];
	try {
		for (const op of tempOps) {
			writingJourneyService?.markHandledRename?.(op.oldPath, op.tempPath);
			await app.fileManager.renameFile(op.file, op.tempPath);
			completedStep1.push({ file: op.file, originalPath: op.oldPath });
		}
	} catch (step1Err) {
		for (const { file, originalPath } of completedStep1.reverse()) {
			try {
				writingJourneyService?.markHandledRename?.(file.path, originalPath);
				await app.fileManager.renameFile(file, originalPath);
			} catch {
				// rollback best effort
			}
		}
		throw step1Err;
	}

	const completedStep2: Array<{ file: TFile; tempPath: string }> = [];
	try {
		for (const op of tempOps) {
			writingJourneyService?.markHandledRename?.(op.tempPath, op.newPath);
			await app.fileManager.renameFile(op.file, op.newPath);
			completedStep2.push({ file: op.file, tempPath: op.tempPath });
		}
	} catch (step2Err) {
		for (const { file, tempPath } of completedStep2.reverse()) {
			try {
				writingJourneyService?.markHandledRename?.(file.path, tempPath);
				await app.fileManager.renameFile(file, tempPath);
			} catch {
				// rollback best effort
			}
		}
		for (const { file, originalPath } of completedStep1.reverse()) {
			try {
				writingJourneyService?.markHandledRename?.(file.path, originalPath);
				await app.fileManager.renameFile(file, originalPath);
			} catch {
				// rollback best effort
			}
		}
		throw step2Err;
	}
}

async function rollbackAppliedCascadeRenames(
	app: App,
	operations: readonly ChapterCascadeRenameOp[],
	writingJourneyService?: ChapterSplitOptions['writingJourneyService']
): Promise<void> {
	const reverseOps: ChapterCascadeRenameOp[] = [...operations].reverse().map((op) => ({
		file: op.file,
		oldBasename: op.newBasename,
		newBasename: op.oldBasename,
		oldPath: op.newPath,
		newPath: op.oldPath
	}));
	try {
		await executeTwoPhaseRenames(app, reverseOps, writingJourneyService);
	} catch (rollbackErr) {
		Logger.error('[ChapterSplitter] Failed to rollback cascade renames after create failure:', rollbackErr);
	}
}

/**
 * Core business workflow for splitting a chapter at cursor.
 */
export async function splitChapterAtCursor(options: ChapterSplitOptions): Promise<boolean> {
	const { app, view, editor } = options;

	const initialFile = view.file;
	if (!(initialFile instanceof TFile)) {
		return false;
	}
	const initialFilePath = initialFile.path;

	if (activeFiles.has(initialFile)) {
		showPluginNotice(t('notice.split-chapter-in-progress'));
		return false;
	}

	activeFiles.add(initialFile);
	try {
		if (editor.somethingSelected()) {
			showWarningNotice(t('notice.split-chapter-no-selection'));
			return false;
		}
		const selections = editor.listSelections();
		if (selections.length > 1) {
			showWarningNotice(t('notice.split-chapter-no-selection'));
			return false;
		}
		if (selections.length === 1) {
			const sel = selections[0];
			if (sel.anchor.line !== sel.head.line || sel.anchor.ch !== sel.head.ch) {
				showWarningNotice(t('notice.split-chapter-no-selection'));
				return false;
			}
		}

		const initialContent = editor.getValue();
		const cursor = editor.getCursor();
		const cursorOffset = calculateOffset(initialContent, cursor);

		const analysis = analyzeSplitContent(initialContent, cursorOffset);
		if (!analysis.canSplit) {
			if (analysis.rejectReason === 'frontmatter' || analysis.rejectReason === 'malformed-frontmatter') {
				showWarningNotice(t('notice.split-chapter-invalid-cursor'));
			} else if (analysis.rejectReason === 'empty-body') {
				showWarningNotice(t('notice.split-chapter-empty-body'));
			}
			return false;
		}

		const folder = initialFile.parent;
		const siblingNames = folder
			? folder.children
				.filter((f): f is TFile => f instanceof TFile && f.extension === 'md')
				.map((f) => f.basename)
			: [];

		const folderPath = folder && !folder.isRoot() ? folder.path : '';
		const suggestedFileName = ChapterSorter.getNextChapterName(initialFile.basename, siblingNames);
		let targetBaseName = suggestedFileName
			? (suggestedFileName.endsWith('.md') ? suggestedFileName.slice(0, -3) : suggestedFileName).trimEnd()
			: '';

		let useCascadeInsert = false;
		if (!targetBaseName) {
			if (!options.onRequestName) {
				return false;
			}
			const choice = await options.onRequestName('', folder, 'unrecognized');
			const chosenName = typeof choice === 'string'
				? choice
				: (choice?.action === 'rename' ? choice.basename : null);
			if (!chosenName) {
				return false;
			}
			const validation = validateChapterBasename(chosenName, app, folder);
			if (!validation.valid || !validation.basename) {
				showWarningNotice(t(validation.errorKey ?? 'modal.split-chapter-invalid-chars'));
				return false;
			}
			targetBaseName = validation.basename;
		}

		let targetPath = folderPath ? `${folderPath}/${targetBaseName}.md` : `${targetBaseName}.md`;

		const existingAbstract = app.vault.getAbstractFileByPath(targetPath);
		const initialCascadePlan = suggestedFileName
			? buildCascadeRenamePlan(initialFile, targetBaseName, folder, app)
			: null;
		const hasNextChapterCollision = existingAbstract !== null || (initialCascadePlan !== null && initialCascadePlan.operations.length > 0);

		if (hasNextChapterCollision) {
			if (!options.onRequestName) {
				showPluginNotice(t('notice.split-chapter-collision', { name: targetBaseName }));
				return false;
			}
			const choice = initialCascadePlan
				? await options.onRequestName(targetBaseName, folder, 'collision', initialCascadePlan)
				: await options.onRequestName(targetBaseName, folder, 'collision');
			if (!choice) {
				return false;
			}
			if (typeof choice !== 'string' && choice.action === 'cascade') {
				if (!initialCascadePlan || !initialCascadePlan.canCascade) {
					showPluginNotice(t('notice.split-chapter-cascade-collision', {
						name: initialCascadePlan?.collisionPath ?? targetBaseName
					}));
					return false;
				}
				useCascadeInsert = true;
			} else {
				const chosenName = typeof choice === 'string' ? choice : choice.basename;
				const validation = validateChapterBasename(chosenName, app, folder);
				if (!validation.valid || !validation.basename) {
					showWarningNotice(t(validation.errorKey ?? 'modal.split-chapter-invalid-chars'));
					return false;
				}
				targetBaseName = validation.basename;
				targetPath = folderPath ? `${folderPath}/${targetBaseName}.md` : `${targetBaseName}.md`;
			}
		}

		if (view.file !== initialFile || view.file.path !== initialFilePath || editor.getValue() !== initialContent) {
			showPluginNotice(t('notice.split-chapter-aborted-stale'));
			return false;
		}

		let templateContent = '';
		try {
			const resolved = await resolveChapterTemplateContent(app, options.settings);
			if (resolved === null) {
				return false;
			}
			templateContent = resolved;
		} catch (templateError) {
			Logger.error('[ChapterSplitter] Failed to resolve chapter template:', templateError);
			showWarningNotice(t('notice.split-chapter-create-failed', { error: String(templateError) }));
			return false;
		}

		if (view.file !== initialFile || view.file.path !== initialFilePath || editor.getValue() !== initialContent) {
			showPluginNotice(t('notice.split-chapter-aborted-stale'));
			return false;
		}

		try {
			await view.save();
		} catch (saveError) {
			Logger.error('[ChapterSplitter] Failed to save source before split:', saveError);
			showWarningNotice(t('notice.split-chapter-save-before-split-failed'));
			return false;
		}

		if (view.file !== initialFile || view.file.path !== initialFilePath || editor.getValue() !== initialContent) {
			showPluginNotice(t('notice.split-chapter-aborted-stale'));
			return false;
		}

		let appliedCascadeOps: ChapterCascadeRenameOp[] = [];
		if (useCascadeInsert) {
			const freshPlan = buildCascadeRenamePlan(initialFile, targetBaseName, folder, app);
			if (!freshPlan || !freshPlan.canCascade) {
				showPluginNotice(t('notice.split-chapter-cascade-collision', {
					name: freshPlan?.collisionPath ?? targetBaseName
				}));
				return false;
			}
			try {
				await executeTwoPhaseRenames(app, freshPlan.operations, options.writingJourneyService);
				appliedCascadeOps = freshPlan.operations;
			} catch (renameErr) {
				Logger.error('[ChapterSplitter] Failed to cascade rename subsequent chapters:', renameErr);
				showWarningNotice(t('notice.split-chapter-cascade-failed', { error: String(renameErr) }));
				return false;
			}
		}

		if (app.vault.getAbstractFileByPath(targetPath) !== null) {
			if (appliedCascadeOps.length > 0) {
				await rollbackAppliedCascadeRenames(app, appliedCascadeOps, options.writingJourneyService);
			}
			showPluginNotice(t('notice.split-chapter-collision', { name: targetBaseName }));
			return false;
		}

		const combined = combineTemplateAndSuffix(templateContent, analysis.suffix);

		let newFile: TFile;
		try {
			options.writingJourneyService?.markHandledCreate(targetPath);
			newFile = await app.vault.create(targetPath, combined.content);
			if (options.writingJourneyService && options.plugin?.cacheManager.isEligibleForChapterList(newFile)) {
				const bookRoot = findBookRoot(app, options.plugin, newFile, true);
				if (bookRoot) {
					if (appliedCascadeOps.length > 0 && options.writingJourneyService.recordChapterRenamed) {
						for (const op of appliedCascadeOps) {
							try {
								await options.writingJourneyService.recordChapterRenamed(
									bookRoot,
									op.oldPath,
									op.newPath,
									op.oldBasename,
									op.newBasename
								);
							} catch (journeyRenameErr) {
								Logger.error('[ChapterSplitter] Failed to record cascade rename journey event:', journeyRenameErr);
							}
						}
					}
					try {
						await options.writingJourneyService.recordChapterCreated(bookRoot, targetPath, targetBaseName, 'split');
					} catch (journeyErr) {
						Logger.error('[ChapterSplitter] Failed to record journey chapter split:', journeyErr);
					}
				}
			}
		} catch (createError) {
			if (appliedCascadeOps.length > 0) {
				await rollbackAppliedCascadeRenames(app, appliedCascadeOps, options.writingJourneyService);
			}
			Logger.error('[ChapterSplitter] Failed to create target chapter file:', createError);
			showWarningNotice(t('notice.split-chapter-create-failed', { error: String(createError) }));
			return false;
		}

		if (view.file !== initialFile || view.file.path !== initialFilePath || editor.getValue() !== initialContent) {
			showPluginNotice(t('notice.split-chapter-target-created-source-changed'));
			return false;
		}

		const notifyStructuralEdit = (previousContent: string): void => {
			try {
				options.onStructuralEdit?.(initialFile, previousContent, editor.getValue());
			} catch (error) {
				Logger.error('[ChapterSplitter] Failed to update statistics after structural edit:', error);
			}
		};
		const lastLine = editor.lastLine();
		const lastLineLength = editor.getLine(lastLine).length;
		editor.replaceRange('', cursor, { line: lastLine, ch: lastLineLength });
		notifyStructuralEdit(initialContent);

		try {
			await view.save();
		} catch (saveAfterCutError) {
			Logger.error('[ChapterSplitter] Failed to save source after cut:', saveAfterCutError);
			if (view.file === initialFile && view.file.path === initialFilePath && editor.getValue() === analysis.prefix) {
				try {
					editor.replaceRange(analysis.suffix, cursor);
					notifyStructuralEdit(analysis.prefix);
					await view.save();
				} catch (restoreError) {
					Logger.error('[ChapterSplitter] Failed to restore suffix in editor:', restoreError);
				}
			}
			showWarningNotice(t('notice.split-chapter-save-source-failed'));
			return false;
		}

		if (view.file !== initialFile || view.file.path !== initialFilePath || editor.getValue() !== analysis.prefix) {
			showPluginNotice(t('notice.split-chapter-success-no-nav'));
			return true;
		}

		try {
			await view.leaf.openFile(newFile);
			if (view.leaf.view instanceof MarkdownView && view.leaf.view.file === newFile && view.leaf.view.editor) {
				const newEditor = view.leaf.view.editor;
				newEditor.focus();
				newEditor.setCursor(combined.targetCursorPos);
			}
		} catch (openError) {
			Logger.error('[ChapterSplitter] Failed to open new chapter leaf:', openError);
			showWarningNotice(t('notice.split-chapter-open-failed', { name: targetBaseName }));
			return true;
		}

		options.onRefreshExplorer?.();
		if (appliedCascadeOps.length > 0) {
			showPluginNotice(t('notice.split-chapter-cascade-success', {
				name: targetBaseName,
				count: appliedCascadeOps.length
			}));
		} else {
			showPluginNotice(t('notice.split-chapter-success', { name: targetBaseName }));
		}
		return true;
	} finally {
		activeFiles.delete(initialFile);
	}
}
