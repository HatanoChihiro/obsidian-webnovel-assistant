import { describe, it, expect, vi } from 'vitest';
import { getFileRecoveryDisplayOptions, openObsidianSettingsTab } from '../../src/services/ObsidianInternals';

describe('Local File Recovery read-only helpers', () => {
	it('extracts positive finite interval and historyLength safely', () => {
		expect(getFileRecoveryDisplayOptions({
			internalPlugins: {
				getEnabledPluginById: (id: string) => id === 'file-recovery'
					? { options: { interval: 5, historyLength: 7 } }
					: null,
			},
		})).toEqual({ intervalMinutes: 5, historyDays: 7 });

		expect(getFileRecoveryDisplayOptions({
			internalPlugins: {
				getEnabledPluginById: () => ({ options: { interval: 0, historyLength: -1 } }),
			},
		})).toBeNull();

		expect(getFileRecoveryDisplayOptions({
			internalPlugins: {
				getEnabledPluginById: () => ({ options: { interval: 10, historyLength: '30' } }),
			},
		})).toEqual({ intervalMinutes: 10 });

		expect(getFileRecoveryDisplayOptions({})).toBeNull();
		expect(getFileRecoveryDisplayOptions(null)).toBeNull();
	});

	it('opens built-in settings tabs safely and falls back to false when unavailable', () => {
		const open = vi.fn();
		const openTabById = vi.fn();
		const app = { setting: { open, openTabById } };

		expect(openObsidianSettingsTab(app, 'file-recovery')).toBe(true);
		expect(open).toHaveBeenCalledTimes(1);
		expect(openTabById).toHaveBeenCalledWith('file-recovery');

		expect(openObsidianSettingsTab(app, 'core-plugins')).toBe(true);
		expect(openTabById).toHaveBeenCalledWith('core-plugins');

		expect(openObsidianSettingsTab({}, 'file-recovery')).toBe(false);
		expect(openObsidianSettingsTab(null, 'core-plugins')).toBe(false);
	});
});
