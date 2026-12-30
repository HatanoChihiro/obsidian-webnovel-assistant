import { TFolder, type App, type FileExplorerView } from 'obsidian';

export interface FileTreePathOrderOptions {
	customSortOrder?: Record<string, number>;
	/** 当关闭智能排序（原生文件树不读取 customSortOrder）时，优先按 customSortOrder 排序 */
	preferCustomSortOrder?: boolean;
}

function normalizeTreePath(rawPath: string): string {
	if (!rawPath || rawPath === '/') return '';
	return rawPath.replace(/^\/+|\/+$/g, '');
}

/**
 * 安全获取当前工作区中首个具备 getSortedFolderItems 的 file-explorer 视图。
 */
function findFileExplorerView(app: App): FileExplorerView | null {
	const leaves = app?.workspace?.getLeavesOfType?.('file-explorer');
	if (!Array.isArray(leaves)) return null;
	for (const leaf of leaves) {
		const view = leaf?.view as Partial<FileExplorerView> | undefined;
		if (view && typeof view.getSortedFolderItems === 'function') {
			return view as FileExplorerView;
		}
	}
	return null;
}

/**
 * 创建与文件树视觉 DFS 顺序一致的路径比较器。
 * 优先级：
 * 1. 实时 `file-explorer.getSortedFolderItems` 同级顺序（只读，不修改原数组）；
 * 2. 兜底规则（与 FileExplorerPatcher.sortEntities 一致）：customSortOrder → 文件夹优先于文件 → 名称自然升序。
 */
export function createFileTreePathComparator(
	app: App,
	options: FileTreePathOrderOptions = {}
): (pathA: string, pathB: string) => number {
	const customOrder = options.customSortOrder || {};
	const preferCustomSortOrder = Boolean(options.preferCustomSortOrder);
	const explorerView = findFileExplorerView(app);
	const rankCache = new Map<string, Map<string, number> | null>();

	const getSiblingRankMap = (parentPath: string): Map<string, number> | null => {
		if (!explorerView) return null;
		if (rankCache.has(parentPath)) {
			return rankCache.get(parentPath) ?? null;
		}

		let rankMap: Map<string, number> | null = null;
		try {
			const folder = parentPath === ''
				? app?.vault?.getRoot?.()
				: app?.vault?.getAbstractFileByPath?.(parentPath);
			if (folder instanceof TFolder) {
				const sortedItems = explorerView.getSortedFolderItems(folder);
				if (Array.isArray(sortedItems) && sortedItems.length > 0) {
					rankMap = new Map<string, number>();
					for (let i = 0; i < sortedItems.length; i++) {
						const itemPath = sortedItems[i]?.file?.path;
						if (itemPath && !rankMap.has(itemPath)) {
							rankMap.set(itemPath, i);
						}
					}
				}
			}
		} catch {
			rankMap = null;
		}

		rankCache.set(parentPath, rankMap);
		return rankMap;
	};

	const isFolderPath = (childPath: string, hasMoreSegments: boolean): boolean => {
		if (hasMoreSegments) return true;
		const abstractFile = app?.vault?.getAbstractFileByPath?.(childPath);
		return abstractFile instanceof TFolder;
	};

	return (pathA: string, pathB: string): number => {
		const normA = normalizeTreePath(pathA);
		const normB = normalizeTreePath(pathB);
		if (normA === normB) return 0;
		if (normA === '') return -1;
		if (normB === '') return 1;

		const segsA = normA.split('/');
		const segsB = normB.split('/');
		const minLen = Math.min(segsA.length, segsB.length);

		for (let i = 0; i < minLen; i++) {
			const segA = segsA[i];
			const segB = segsB[i];
			if (segA === segB) continue;

			const parentPath = segsA.slice(0, i).join('/');
			const childPathA = parentPath ? `${parentPath}/${segA}` : segA;
			const childPathB = parentPath ? `${parentPath}/${segB}` : segB;

			const compareCustomOrder = (): number | null => {
				const orderA = customOrder[childPathA];
				const orderB = customOrder[childPathB];
				if (orderA !== undefined && orderB !== undefined) {
					if (orderA !== orderB) return orderA - orderB;
					return null;
				}
				if (orderA !== undefined) return -1;
				if (orderB !== undefined) return 1;
				return null;
			};

			if (preferCustomSortOrder) {
				const customCmp = compareCustomOrder();
				if (customCmp !== null) return customCmp;
			}

			// 1. 优先读取实时 file-explorer 的同级顺序
			const rankMap = getSiblingRankMap(parentPath);
			if (rankMap) {
				const rankA = rankMap.get(childPathA);
				const rankB = rankMap.get(childPathB);
				if (rankA !== undefined && rankB !== undefined) {
					if (rankA !== rankB) return rankA - rankB;
				}
			}

			// 2. 确定性兜底：customSortOrder → 文件夹优先于文件 → 名称自然升序
			if (!preferCustomSortOrder) {
				const customCmp = compareCustomOrder();
				if (customCmp !== null) return customCmp;
			}

			const isFolderA = isFolderPath(childPathA, i < segsA.length - 1);
			const isFolderB = isFolderPath(childPathB, i < segsB.length - 1);
			if (isFolderA !== isFolderB) {
				return isFolderA ? -1 : 1;
			}

			return segA.localeCompare(segB, undefined, { numeric: true });
		}

		return segsA.length - segsB.length;
	};
}
