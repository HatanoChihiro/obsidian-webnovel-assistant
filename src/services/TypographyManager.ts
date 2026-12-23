import type { App, TFile, TFolder, WorkspaceLeaf } from 'obsidian';
import { MarkdownView } from 'obsidian';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import { ChapterSorter } from './ChapterSorter';
import { getDefaultFileName, getDefaultFileNameCandidates } from '../i18n/data-keys';

/**
 * 排版管理服务
 * 负责根据作用域判定与配置，在 Markdown 视图上精准注入/移除 CSS 样式类及变量
 */
export class TypographyManager {
	private previewElements = new Set<HTMLElement>();

	constructor(
		private app: App,
		private plugin: WebNovelAssistantPlugin
	) {}

	/**
	 * 刷新所有打开的 Markdown 视图的排版样式
	 */
	updateTypography(forceRerender: boolean = false): void {
		const leaves = this.app.workspace.getLeavesOfType('markdown');
		for (const leaf of leaves) {
			this.applyToLeaf(leaf, forceRerender);
		}
		for (const element of this.previewElements) {
			this.applyTypographyToEl(element);
		}
		this.updateCardTypography();
	}

	/**
	 * 注册不属于 Markdown leaf 的正文预览容器（例如章节合并弹窗）。
	 * 排版设置变化时由 updateTypography() 统一刷新，关闭时必须注销。
	 */
	registerPreviewElement(element: HTMLElement): void {
		this.previewElements.add(element);
		this.applyTypographyToEl(element);
	}

	/** 注销正文预览容器并清理已注入的排版变量。 */
	unregisterPreviewElement(element: HTMLElement): void {
		this.previewElements.delete(element);
		this.removeTypographyFromEl(element);
	}

	/**
	 * 作用于单一 WorkspaceLeaf
	 */
	applyToLeaf(leaf: WorkspaceLeaf, forceRerender: boolean = false): void {
		const containerEl = leaf.containerEl;
		if (!containerEl) return;

		if (!(leaf.view instanceof MarkdownView)) {
			this.removeTypographyFromEl(containerEl);
			return;
		}

		const file = leaf.view.file;
		if (!file) {
			this.removeTypographyFromEl(containerEl);
			return;
		}

		if (this.shouldApplyTypography(file)) {
			this.applyTypographyToEl(containerEl);
		} else {
			this.removeTypographyFromEl(containerEl);
		}

		// 强制触发阅读模式 (MarkdownPreviewView) 重渲染，使阅读模式兼容 (enableReadingModeCompat) 和排版设置即时生效，无需重载 Obsidian
		if (forceRerender && leaf.view instanceof MarkdownView && leaf.view.previewMode) {
			const previewMode = leaf.view.previewMode as { rerender?: (full?: boolean) => void };
			if (typeof previewMode.rerender === 'function') {
				previewMode.rerender(true);
			}
		}
	}

	/**
	 * 判定文件是否应当触发排版控制
	 */
	shouldApplyTypography(file: TFile): boolean {
		const settings = this.plugin.settings;
		const typo = settings.typography;

		// 1. 总开关关闭，则全局不触发
		if (!typo || !typo.enabled) {
			return false;
		}

		// 2. 创作主页（含多语言默认名、自定义路径及 frontmatter homepage: true）绝对强制排除排版
		const dynamicHomepagePath = this.plugin.homepageManager?.getHomepageFilePath?.();
		const configuredHomepagePath = settings.homepagePath || '创作主页.md';
		const isHomepageFrontmatter = Boolean(this.app.metadataCache?.getFileCache?.(file)?.frontmatter?.homepage);
		if (
			(dynamicHomepagePath && file.path === dynamicHomepagePath)
			|| file.path === configuredHomepagePath
			|| file.name === '创作主页.md'
			|| isHomepageFrontmatter
		) {
			return false;
		}

		// 3. 先判定是否在工作区内：非工作区文档一律视为普通文件，不按插件功能性文档拦截
		const isGlobal = Boolean(typo.enableGlobal);
		const isInWorkspace = this.plugin.cacheManager
			? this.plugin.cacheManager.isFileInWorkspace(file)
			: true;
		if (!isInWorkspace) {
			return isGlobal;
		}

		// 4. 工作区内判定功能性文档：设定（递归向上冒泡检查父级文件夹）
		if (this.isLoreFile(file)) {
			return typo.applyToLore;
		}

		// 5. 工作区内判定功能性文档：作品信息（精确文件名匹配）
		if (this.matchesFunctionalFileName(file.name, settings.novelInfo?.fileName, 'novelInfoFileName')) {
			return typo.applyToNovelInfo;
		}

		// 6. 工作区内判定功能性文档：时间线（精确文件名匹配）
		if (this.matchesFunctionalFileName(file.name, settings.timeline?.fileName, 'timelineFileName')) {
			return typo.applyToTimeline;
		}

		// 7. 工作区内判定功能性文档：伏笔（精确文件名匹配）
		if (this.matchesFunctionalFileName(file.name, settings.foreshadowing?.fileName, 'foreshadowingFileName')) {
			return typo.applyToForeshadowing;
		}

		// 8. 工作区内判定功能性文档：限时任务（精确文件名匹配）
		if (this.matchesFunctionalFileName(file.name, settings.task?.fileName, 'taskFileName')) {
			return typo.applyToTask;
		}

		// 9. 若开启了全库生效 (enableGlobal)，工作区内的所有普通文档均应用排版
		if (isGlobal) {
			return true;
		}

		// 10. 非全库生效且在工作区内：判定是否为章节文档
		const isChapter = ChapterSorter.isChapterFile(file.name)
			|| (Boolean(settings.enableStrictChapterMode) && Boolean(this.plugin.isFileInStrictChapterException?.(file)));
		if (isChapter) {
			return typo.applyToChapters;
		}

		// 11. 非全库生效且在工作区内：判定其他文档（工作区内非章节和非功能性的文档，比如合并章节、大纲等未被计入章节规则的文件）
		return typo.applyToOther ?? false;
	}

	/**
	 * 精确匹配功能性文档文件名（避免普通文档标题包含关键词时被误判）
	 */
	private matchesFunctionalFileName(
		fileName: string,
		configuredName: string | undefined,
		defaultKey: Parameters<typeof getDefaultFileName>[0]
	): boolean {
		const candidates = new Set<string>();
		const addCandidate = (name?: string) => {
			const trimmed = name?.trim();
			if (!trimmed) return;
			candidates.add(trimmed.endsWith('.md') ? trimmed : `${trimmed}.md`);
		};
		addCandidate(configuredName);
		addCandidate(getDefaultFileName(defaultKey));
		for (const name of getDefaultFileNameCandidates(defaultKey)) {
			addCandidate(name);
		}
		return candidates.has(fileName);
	}

	/**
	 * 检查文件是否位于设定文件夹或其任意子文件夹内部
	 */
	private isLoreFile(file: TFile): boolean {
		const candidates = new Set<string>();
		if (this.plugin.settings.loreFolderName) {
			candidates.add(this.plugin.settings.loreFolderName);
		}
		candidates.add(getDefaultFileName('loreFolderName'));
		for (const name of getDefaultFileNameCandidates('loreFolderName')) {
			candidates.add(name);
		}

		let current: TFolder | null = file.parent;
		while (current && !current.isRoot()) {
			if (candidates.has(current.name)) {
				return true;
			}
			current = current.parent;
		}
		return false;
	}

	/**
	 * 在元素上注入排版 Class 与 CSS 自定义变量
	 */
	private applyTypographyToEl(el: HTMLElement): void {
		const typo = this.plugin.settings.typography;
		if (!typo) return;

		el.addClass('wn-typography-active');

		if (typo.enableReadingModeCompat) {
			el.addClass('wn-type-reading-compat');
		} else {
			el.removeClass('wn-type-reading-compat');
		}

		// 设置 CSS 自定义变量 (遵从 Obsidian 审查指南，用 style.setProperty 设置变量)
		el.style.setProperty('--wn-type-header-align', typo.headerAlignment || 'center');
		if (typo.enableBodyFontSize) {
			const bodyFontSize = Number.isFinite(typo.bodyFontSize) && typo.bodyFontSize > 0 ? typo.bodyFontSize : 16;
			el.style.setProperty('--wn-type-font-size', `${bodyFontSize}px`);
		} else {
			el.style.removeProperty('--wn-type-font-size');
		}
		el.style.setProperty('--wn-type-indent', typo.enableIndent ? (typo.indentSize || '2em') : '0');
		el.style.setProperty('--wn-type-line-height', String(typo.lineHeight || 1.8));
		el.style.setProperty('--wn-type-para-before', typo.paragraphSpacingBefore || '0em');
		el.style.setProperty('--wn-type-para-spacing', typo.paragraphSpacing || '0.5em');
		el.style.setProperty('--wn-type-letter-spacing', typo.letterSpacing || '0.05em');
		el.style.setProperty('--wn-type-text-align', typo.justifyText ? 'justify' : 'left');

		if (typo.maxLineWidth && typo.maxLineWidth.trim() !== '') {
			const maxW = typo.maxLineWidth.trim();
			el.style.setProperty('--wn-type-max-width', maxW);
			el.style.setProperty('--file-line-width', maxW);
			el.style.setProperty('--line-width', maxW);
		} else {
			el.style.removeProperty('--wn-type-max-width');
			el.style.removeProperty('--file-line-width');
			el.style.removeProperty('--line-width');
		}
	}

	/**
	 * 从元素上移除排版 Class 与 CSS 自定义变量
	 */
	private removeTypographyFromEl(el: HTMLElement): void {
		el.removeClass('wn-typography-active');
		el.removeClass('wn-type-reading-compat');

		el.style.removeProperty('--wn-type-header-align');
		el.style.removeProperty('--wn-type-font-size');
		el.style.removeProperty('--wn-type-indent');
		el.style.removeProperty('--wn-type-line-height');
		el.style.removeProperty('--wn-type-para-before');
		el.style.removeProperty('--wn-type-para-spacing');
		el.style.removeProperty('--wn-type-letter-spacing');
		el.style.removeProperty('--wn-type-text-align');
		el.style.removeProperty('--wn-type-max-width');
		el.style.removeProperty('--file-line-width');
		el.style.removeProperty('--line-width');
	}

	/**
	 * 获取所有当前打开的工作区窗口的 Document 实例（适配多窗口）
	 */
	private getAllDocuments(): Set<Document> {
		const docs = new Set<Document>();
		const mainDoc = this.app?.workspace?.containerEl?.ownerDocument || (typeof activeDocument !== 'undefined' ? activeDocument : null);
		if (mainDoc) docs.add(mainDoc);
		if (this.app?.workspace?.iterateAllLeaves) {
			this.app.workspace.iterateAllLeaves(leaf => {
				const doc = leaf.containerEl?.ownerDocument;
				if (doc) docs.add(doc);
			});
		}
		if (typeof activeDocument !== 'undefined' && activeDocument) {
			docs.add(activeDocument);
		}
		for (const element of this.previewElements) {
			const ownerDocument = element.ownerDocument;
			if (ownerDocument) docs.add(ownerDocument);
		}
		return docs;
	}

	/**
	 * 刷新所有活动窗口文档的卡片首行缩进排版样式
	 */
	updateCardTypography(): void {
		const typo = this.plugin.settings?.typography;
		const isCardIndentActive = Boolean(typo && typo.enabled && typo.applyToCards && typo.enableIndent);
		const isCardReadingCompatActive = Boolean(isCardIndentActive && typo?.enableReadingModeCompat);
		const indentSize = (typo && typo.indentSize) ? typo.indentSize : '2em';

		const docs = this.getAllDocuments();
		for (const doc of docs) {
			if (!doc.body) continue;
			if (isCardIndentActive) {
				doc.body.addClass('wn-card-indent-active');
				doc.body.style.setProperty('--wn-card-indent', indentSize);
			} else {
				doc.body.removeClass('wn-card-indent-active');
				doc.body.style.removeProperty('--wn-card-indent');
			}
			if (isCardReadingCompatActive) {
				doc.body.addClass('wn-card-reading-compat-active');
			} else {
				doc.body.removeClass('wn-card-reading-compat-active');
			}
		}
	}

	/**
	 * 销毁并清理所有注入的全局类与变量
	 */
	destroy(): void {
		const leaves = this.app.workspace.getLeavesOfType('markdown');
		for (const leaf of leaves) {
			if (leaf.containerEl) {
				this.removeTypographyFromEl(leaf.containerEl);
			}
		}
		const docs = this.getAllDocuments();
		for (const doc of docs) {
			if (!doc.body) continue;
			doc.body.removeClass('wn-card-indent-active');
			doc.body.removeClass('wn-card-reading-compat-active');
			doc.body.style.removeProperty('--wn-card-indent');
		}
		for (const element of this.previewElements) {
			this.removeTypographyFromEl(element);
		}
		this.previewElements.clear();
	}
}
