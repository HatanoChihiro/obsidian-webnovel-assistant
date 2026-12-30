import type { App } from 'obsidian';
import type { WebNovelAssistantPlugin } from '../../types/plugin';

export interface SettingsTabContext {
	readonly app: App;
	readonly plugin: WebNovelAssistantPlugin;
	getActiveTab(): string;
	renderSettings(): void;
	renderActiveTabContent(): void;
	refreshOpenEditors(): void;
	enqueueWorkspaceSave(task: () => Promise<void>): Promise<void>;
	waitForWorkspaceSave(): Promise<void>;
}
