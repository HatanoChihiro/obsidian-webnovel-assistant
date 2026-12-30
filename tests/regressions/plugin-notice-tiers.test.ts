import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Notice } from 'obsidian';
import {
	configurePluginNotices,
	showImportantNotice,
	showPluginNotice,
	showWarningNotice
} from '../../src/services/PluginNoticeService';

describe('PluginNoticeService tiered notices', () => {
	let release: (() => void) | null = null;
	let noticeSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		noticeSpy = vi.spyOn(Notice.prototype, 'hide').mockImplementation(() => {});
		vi.clearAllMocks();
	});

	afterEach(() => {
		release?.();
		release = null;
		noticeSpy.mockRestore();
	});

	it('suppresses routine notices when showNotices is false but still shows warning notices', () => {
		release = configurePluginNotices(() => false, () => true);

		const routine = showPluginNotice('Saved successfully');
		const warning = showWarningNotice('Cross-file drag not supported');
		const important = showImportantNotice('Critical alert');

		expect(routine).toBeUndefined();
		expect(warning).toBeInstanceOf(Notice);
		expect(important).toBeInstanceOf(Notice);
	});

	it('shows both routine and warning notices when showNotices is true', () => {
		release = configurePluginNotices(() => true, () => true);

		expect(showPluginNotice('Saved successfully')).toBeInstanceOf(Notice);
		expect(showWarningNotice('Invalid lore name')).toBeInstanceOf(Notice);
	});

	it('suppresses warning notices when plugin is unloading/inactive', () => {
		release = configurePluginNotices(() => true, () => false);

		expect(showWarningNotice('Should not appear after unload')).toBeUndefined();
	});
});
