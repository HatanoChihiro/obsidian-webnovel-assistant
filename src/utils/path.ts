import type { App } from 'obsidian';
import { ItemView, MarkdownView, TFile, TFolder } from 'obsidian';
import type { AccurateCountSettings } from '../types/settings';
import type { HomepageManager } from '../services/HomepageManager';
import type { WorkbenchView } from '../ui/WorkbenchView';
import { getDefaultFileName, getDefaultFileNameCandidates, type DefaultFileNameKey } from '../i18n/data-keys';

export interface FindBookRootPlugin {
	settings: Pick<AccurateCountSettings, 'workspaceFolders' | 'loreFolderName' | 'timeline' | 'foreshadowing' | 'novelInfo'>;
}

export interface CurrentBookContextPlugin extends FindBookRootPlugin {
	homepageManager?: Pick<HomepageManager, 'getNovelFolders'> & {
		getHomepageFilePath?: () => string;
	};
	immersiveModeManager?: {
		isMobileDataIsolationActive: () => boolean;
		getDataScopedMainFile: () => TFile | null;
	};
}

export interface CurrentBookContextOptions {
	/**
	 * 若为 false，只在当前存在明确活动的 Markdown 章节或被激活的工作台时返回作品路径；
	 * 不再兜底寻找后台打开的工作台或全库首个作品，允许调用方保留已有作品选择记忆。
	 * 默认值为 true，保持其他视图既有兜底行为不变。
	 */
	fallback?: boolean;
	/** 工作台首次打开时，优先沿用状态面板记忆，再使用后台工作台或默认作品。 */
	preferStatusViewContext?: boolean;
}

/**
 * 获取指定文件/文件夹类型的所有候选名称集合（包含用户配置名称与多语言默认/历史名称）
 */
export function getCandidateNames(configuredName: string | undefined, defaultKey: DefaultFileNameKey): Set<string> {
	const candidates = new Set<string>();
	const configured = configuredName?.trim();
	if (configured) {
		candidates.add(configured);
	} else {
		candidates.add(getDefaultFileName(defaultKey));
	}
	for (const name of getDefaultFileNameCandidates(defaultKey)) {
		if (name) candidates.add(name);
	}
	return candidates;
}

/**
 * 检查目标路径是否位于指定作品目录下的任一候选文件夹（或其嵌套子文件夹）内
 */
export function isCandidateSubpath(bookPath: string, targetPath: string, candidates: Iterable<string>): boolean {
	const normBook = (bookPath === '/' || bookPath === '') ? '' : bookPath.replace(/^\/+|\/+$/g, '');
	const normTarget = targetPath.replace(/^\/+|\/+$/g, '');

	for (const candidate of candidates) {
		if (!candidate) continue;
		const expectedRoot = normBook ? `${normBook}/${candidate}` : candidate;
		if (normTarget === expectedRoot || normTarget.startsWith(`${expectedRoot}/`)) {
			return true;
		}
	}
	return false;
}

/**
 * 判断位于设定目录内的文件是否被用户「显式」配置在严格章节模式例外目录中。
 * 约束：
 * 1. 仅在开启严格章节模式（enableStrictChapterMode === true）时生效；
 * 2. 匹配到的例外条目本身必须指向设定目录或其内部子路径（路径段中包含任一设定目录候选名），
 *    防止将作品目录或上层分类目录设为严格模式例外时，误伤其内部的设定文件夹。
 */
export function isLoreFileExplicitlyInStrictException(
	filePath: string,
	settings?: Partial<Pick<AccurateCountSettings, 'enableStrictChapterMode' | 'strictChapterExceptions' | 'loreFolderName'>> | null
): boolean {
	if (!filePath || !settings?.enableStrictChapterMode) return false;
	const exceptions = settings.strictChapterExceptions;
	if (!exceptions || exceptions.length === 0) return false;

	const loreCandidates = getCandidateNames(settings.loreFolderName, 'loreFolderName');
	if (loreCandidates.size === 0) return false;

	const normalizedFilePath = filePath.replace(/^\/+|\/+$/g, '');
	for (const rawEntry of exceptions) {
		const normalizedEntry = rawEntry.trim().replace(/^\/+|\/+$/g, '');
		if (!normalizedEntry) continue;

		const matchesFile =
			normalizedFilePath === `${normalizedEntry}.md` ||
			normalizedFilePath.startsWith(`${normalizedEntry}/`);
		if (!matchesFile) continue;

		const entrySegments = normalizedEntry.split('/');
		if (entrySegments.some(segment => loreCandidates.has(segment))) {
			return true;
		}
	}

	return false;
}

/**
 * 智能解析当前文件所在的“小说根目录”（支持跨卷递归冒泡查找）
 * 查找优先级：
 * 1. 向上查找到指定的工作区文件夹（workspaceFolders）
 * 2. 向上查找到包含 lore 设定文件夹、timeline.md 或 伏笔.md 的那一级目录
 * 3. 都没有找到，回退到顶级目录（根目录下的第一级文件夹），保持向后兼容
 *
 * @param app Obsidian App 实例
 * @param plugin 插件实例（用于读取设置）
 * @param file 触发查找的源文件，如果是 null 则返回空
 */
export function findBookRoot(app: App, plugin: FindBookRootPlugin, file: TFile | TFolder | null, strict: boolean = false): string {
	if (!file) return '';

	const folder = file instanceof TFolder ? file : file.parent;
	if (!folder || folder.isRoot()) return '';

	const workspaceFolders = plugin.settings.workspaceFolders || [];

	// 如果设置了工作区文件夹，则首先校验文件是否位于任一工作区文件夹内部
	if (workspaceFolders.length > 0) {
		const isFileInWorkspace = workspaceFolders.some(ws => {
			const normWs = ws.replace(/^\/+|\/+$/g, '');
			return !normWs || folder.path === normWs || folder.path.startsWith(normWs + '/');
		});
		// 工作区之外的文件一律不当作作品处理！
		if (!isFileInWorkspace) {
			return '';
		}
	}

	// 缓存一下候选文件名，减少循环内重新计算
	const loreCandidates = getCandidateNames(plugin.settings.loreFolderName, 'loreFolderName');
	const timelineCandidates = getCandidateNames(plugin.settings.timeline?.fileName, 'timelineFileName');
	const foreshadowingCandidates = getCandidateNames(plugin.settings.foreshadowing?.fileName, 'foreshadowingFileName');
	const novelInfoCandidates = getCandidateNames(plugin.settings.novelInfo?.fileName, 'novelInfoFileName');

	let currentFolder: TFolder | null = folder;

	while (currentFolder && !currentFolder.isRoot()) {
		const folderPath = currentFolder.path;
		let foundMarker = false;

		// 检查 lore
		for (const loreName of loreCandidates) {
			const path = folderPath + '/' + loreName;
			const absFile = app.vault.getAbstractFileByPath(path);
			if (absFile instanceof TFolder) { foundMarker = true; break; }
		}

		// 检查 timeline
		if (!foundMarker) {
			for (const tlName of timelineCandidates) {
				const path = folderPath + '/' + tlName + '.md';
				const absFile = app.vault.getAbstractFileByPath(path);
				if (absFile instanceof TFile) { foundMarker = true; break; }
			}
		}

		// 检查 foreshadowing
		if (!foundMarker) {
			for (const fsName of foreshadowingCandidates) {
				const path = folderPath + '/' + fsName + '.md';
				const absFile = app.vault.getAbstractFileByPath(path);
				if (absFile instanceof TFile) { foundMarker = true; break; }
			}
		}

		// 检查 novelInfo
		if (!foundMarker) {
			for (const infoName of novelInfoCandidates) {
				const path = folderPath + '/' + infoName + '.md';
				const absFile = app.vault.getAbstractFileByPath(path);
				if (absFile instanceof TFile) { foundMarker = true; break; }
			}
		}

		// 如果找到了地标，这就是小说的根目录
		if (foundMarker) {
			return folderPath;
		}

		// 如果匹配了工作区目录，非严格模式下直接返回，严格模式下继续向上或要求地标
		if (workspaceFolders.length > 0) {
			const parent = currentFolder.parent;
			if (parent && workspaceFolders.includes(parent.path)) {
				if (!strict) return currentFolder.path;
			}
			if (workspaceFolders.includes(currentFolder.path)) {
				if (!strict) return currentFolder.path;
			}
		}

		// 继续往上冒泡
		currentFolder = currentFolder.parent;
	}

	// 3. 如果没有任何地标，根据严格模式决定是否回退
	if (strict) return '';
	
	// 允许用户在任意位置新建地标文件（如时间线），且之后可以自由移动而不影响逻辑
	return folder.path === '/' ? '' : folder.path;
}

/**
 * 从已按工作台确定性升序排列的章节列表中获取最终章节所在的目录路径。
 * 若最终章节位于作品内的卷或其子目录中，则返回该目录；若无卷层级或无章节时返回作品根目录。
 */
export function getLatestChapterFolderPath(bookPath: string, files: TFile[]): string {
	const normalizedBookPath = (!bookPath || bookPath === '/') ? '/' : bookPath.replace(/\/+$/, '');

	for (let i = files.length - 1; i >= 0; i--) {
		const file = files[i];
		let parentPath = '';
		if (file.parent) {
			parentPath = (!file.parent.path || file.parent.path === '/') ? '/' : file.parent.path.replace(/\/+$/, '');
		} else if (file.path) {
			const lastSlash = file.path.lastIndexOf('/');
			parentPath = lastSlash === -1 ? '/' : (file.path.substring(0, lastSlash) || '/');
		} else {
			continue;
		}

		if (normalizedBookPath === '/') {
			return parentPath;
		}

		if (parentPath === normalizedBookPath || parentPath.startsWith(normalizedBookPath + '/')) {
			return parentPath;
		}
	}

	return normalizedBookPath;
}



/**
 * 智能获取当前全局作品上下文
 * 避免因点击侧边栏（activeLeaf 改变）或非作品文件导致作品上下文被覆盖
 */
export function getCurrentBookContext(
	app: App,
	plugin: CurrentBookContextPlugin,
	options?: CurrentBookContextOptions
): string | null {
	const imm = plugin.immersiveModeManager;
	if (imm?.isMobileDataIsolationActive()) {
		const mainFile = imm?.getDataScopedMainFile() ?? null;
		if (!mainFile) return null;
		const homepagePath = plugin.homepageManager?.getHomepageFilePath?.();
		const isHomepage = (homepagePath && mainFile.path === homepagePath) || mainFile.name === '创作主页.md';
		if (isHomepage) return null;
		const bookPath = findBookRoot(app, plugin, mainFile, true);
		return bookPath || null;
	}

	if (options?.fallback === false) {
		const activeMarkdown = app.workspace.getActiveViewOfType(MarkdownView);
		if (activeMarkdown?.file) {
			const homepagePath = plugin.homepageManager?.getHomepageFilePath?.();
			const isHomepage = (homepagePath && activeMarkdown.file.path === homepagePath) || activeMarkdown.file.name === '创作主页.md';
			if (!isHomepage) {
				const bookPath = findBookRoot(app, plugin, activeMarkdown.file, true);
				if (bookPath) return bookPath;
			}
			return null;
		}

		const activeItemView = app.workspace.getActiveViewOfType(ItemView);
		if (activeItemView && activeItemView.getViewType() === 'webnovel-workbench') {
			const candidate = activeItemView as unknown as { currentBookPath?: unknown };
			if (typeof candidate.currentBookPath === 'string' && candidate.currentBookPath && candidate.currentBookPath !== '/') {
				return candidate.currentBookPath;
			}
		}

		return null;
	}

	if (options?.preferStatusViewContext) {
		const activeContext = getCurrentBookContext(app, plugin, { fallback: false });
		if (activeContext) return activeContext;
		for (const leaf of app.workspace.getLeavesOfType('writing-status-view')) {
			const bookPath = leaf.view.getState().currentBookPath;
			if (typeof bookPath !== 'string' || !bookPath || bookPath === '/') continue;
			const folder = app.vault.getAbstractFileByPath(bookPath);
			if (folder instanceof TFolder && findBookRoot(app, plugin, folder, true) === bookPath) return bookPath;
		}
	}

	const activeLeaf = app.workspace.getMostRecentLeaf();
	
	// 1. 优先检查当前活动 Leaf（如果是工作台，以工作台自身的 currentBookPath 为准）
	if (activeLeaf) {
		if (activeLeaf.view.getViewType() === 'webnovel-workbench') {
			const bookPath = (activeLeaf.view as WorkbenchView).currentBookPath;
			if (bookPath && bookPath !== '/' && bookPath !== '') return bookPath;
		}
		if (activeLeaf.view.getViewType() === 'markdown') {
			const file = app.workspace.getActiveFile();
			if (file) {
				const bookPath = findBookRoot(app, plugin, file, true);
				if (bookPath) return bookPath;
			}
		}
	}

	// 2. 侧面板获得焦点时，优先沿用系统最后活跃的作品 Markdown。
	// 避免任意一个已打开但未聚焦的工作台覆盖当前作品上下文。
	const file = app.workspace.getActiveFile();
	if (file) {
		const bookPath = findBookRoot(app, plugin, file, true);
		if (bookPath) return bookPath;
	}

	// 3. 没有可用 Markdown 上下文时，再寻找打开的有效作品工作台
	const workbenches = app.workspace.getLeavesOfType('webnovel-workbench');
	for (const leaf of workbenches) {
		const bookPath = (leaf.view as WorkbenchView).currentBookPath;
		if (bookPath && bookPath !== '/' && bookPath !== '') return bookPath;
	}

	// 4. 兜底：取全库注册的第一个作品目录
	const novels = plugin.homepageManager?.getNovelFolders() || [];
	if (novels.length > 0) {
		return novels[0].folderPath;
	}

	return null;
}
