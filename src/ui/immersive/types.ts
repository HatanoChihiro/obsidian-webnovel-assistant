import type { EditorPosition, EditorSelection, WorkspaceItem, WorkspaceLeaf, WorkspaceSplit } from 'obsidian';
import type { ImmersiveAuxiliaryRegion } from '../../types/settings';

export interface CaretRestoreOptions {
	targetFilePath?: string;
	cursor?: EditorPosition | null;
	selections?: EditorSelection[] | null;
}

/** Obsidian 的内部 Tabs/Split 共享此结构；公开类型未暴露 Tabs.children。 */
export interface PreservedWorkspaceItem {
	size?: number;
	containerEl?: HTMLElement;
	setDimension?(size: number): void;
	parent?: PreservedWorkspaceItem;
	children?: PreservedWorkspaceItem[];
}

export interface RegionBranchInfo {
	region: ImmersiveAuxiliaryRegion;
	branchItem: WorkspaceItem;
	parentSplit: WorkspaceSplit;
	firstLeaf: WorkspaceLeaf;
}
