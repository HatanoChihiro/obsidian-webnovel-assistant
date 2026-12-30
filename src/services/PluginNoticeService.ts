import { Notice } from 'obsidian';

// This module is private to the plugin bundle; native and other plugins' notices are untouched.
let noticesEnabled: () => boolean = () => false;
let pluginActive: () => boolean = () => true;

/** Bind the current plugin settings and release the captured host on unload. */
export function configurePluginNotices(isEnabled: () => boolean, isActive: () => boolean = () => true): () => void {
	noticesEnabled = isEnabled;
	pluginActive = isActive;
	return () => {
		if (noticesEnabled === isEnabled) noticesEnabled = () => false;
		if (pluginActive === isActive) pluginActive = () => true;
	};
}

/** Keep the native Notice instance for progress cleanup and clickable messages. */
export function showPluginNotice(message: string | DocumentFragment, duration?: number): Notice | undefined {
	if (!noticesEnabled()) return undefined;
	return duration === undefined ? new Notice(message) : new Notice(message, duration);
}

/** Always show warning, error, validation, and failure notices even when regular notices are disabled, unless the plugin is unloading. */
export function showWarningNotice(message: string | DocumentFragment, duration?: number): Notice | undefined {
	if (!pluginActive()) return undefined;
	return duration === undefined ? new Notice(message) : new Notice(message, duration);
}

/** Always show critical errors and explicit user-triggered test feedback even when regular notices are disabled. */
export function showImportantNotice(message: string | DocumentFragment, duration?: number): Notice {
	return duration === undefined ? new Notice(message) : new Notice(message, duration);
}
