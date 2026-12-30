import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SETTINGS_SEARCH_CATALOGUE } from '../../src/services/SettingsSearchService';
import { DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS } from '../../src/types/cloudSnapshot';
import { t } from '../../src/i18n';

const renderedSettings: Array<{
	name: string;
	desc: string;
	classes: string[];
	toggle?: { value: boolean; disabled: boolean };
	dropdown?: {
		options: Array<[string, string]>;
		value: string;
		onChange?: (v: string) => unknown;
	};
}> = [];
const createdDivs: Array<{ cls?: string; text?: string }> = [];

vi.mock('obsidian', async () => {
	const actual = await vi.importActual<typeof import('../mocks/obsidian')>('../mocks/obsidian');

	const makeEl = (): Record<string, unknown> => {
		const classes: string[] = [];
		const el: Record<string, unknown> = {
			isConnected: true,
			createDiv: () => makeEl(),
			createSpan: () => makeEl(),
			createEl: () => makeEl(),
			setText: vi.fn(),
			setCssProps: vi.fn(),
			addClass: (cls: string) => {
				classes.push(cls);
			},
			removeClass: vi.fn(),
			toggleClass: vi.fn(),
		};
		el.__classes = classes;
		return el;
	};

	class SpySetting {
		settingEl = makeEl();
		descEl = makeEl();
		private record: {
			name: string;
			desc: string;
			classes: string[];
			toggle?: { value: boolean; disabled: boolean };
			dropdown?: {
				options: Array<[string, string]>;
				value: string;
				onChange?: (v: string) => unknown;
			};
		};

		constructor() {
			this.record = { name: '', desc: '', classes: this.settingEl.__classes as string[] };
			renderedSettings.push(this.record);
		}
		setHeading() { return this; }
		setName(name: string) {
			this.record.name = name;
			return this;
		}
		setDesc(desc: string) {
			this.record.desc = desc;
			return this;
		}
		addDropdown(cb?: (dropdown: {
			addOption: (value: string, display: string) => unknown;
			setValue: (value: string) => unknown;
			onChange: (fn: (value: string) => unknown) => unknown;
		}) => unknown) {
			const state: {
				options: Array<[string, string]>;
				value: string;
				onChange?: (v: string) => unknown;
			} = { options: [], value: '' };
			this.record.dropdown = state;
			const dropdown = {
				addOption: (value: string, display: string) => {
					state.options.push([value, display]);
					return dropdown;
				},
				setValue: (value: string) => {
					state.value = value;
					return dropdown;
				},
				onChange: (fn: (value: string) => unknown) => {
					state.onChange = fn;
					return dropdown;
				},
			};
			cb?.(dropdown);
			return this;
		}
		addToggle(cb?: (toggle: { setValue: (v: boolean) => unknown; setDisabled: (d: boolean) => unknown; onChange: (fn: (v: boolean) => unknown) => unknown }) => unknown) {
			const state = { value: false, disabled: false };
			this.record.toggle = state;
			const toggle = {
				setValue: (v: boolean) => {
					state.value = v;
					return toggle;
				},
				setDisabled: (d: boolean) => {
					state.disabled = d;
					return toggle;
				},
				onChange: () => toggle,
			};
			cb?.(toggle);
			return this;
		}
		addText() { return this; }
		addButton() { return this; }
		addExtraButton() { return this; }
	}

	return {
		...actual,
		Setting: SpySetting,
	};
});

import { renderCloudS3SnapshotSettings } from '../../src/ui/cloud/CloudSnapshotSettingsRenderer';

function makeMockDiv(): Record<string, unknown> {
	return {
		isConnected: true,
		empty: vi.fn(),
		setText: vi.fn(),
		addClass: vi.fn(),
		removeClass: vi.fn(),
		toggleClass: vi.fn(),
		createDiv: () => makeMockDiv(),
		createEl: () => makeMockDiv(),
	};
}

function makeContainer(): HTMLElement {
	return {
		createDiv: (opts?: { cls?: string; text?: string }) => {
			if (opts) createdDivs.push(opts);
			return makeMockDiv();
		},
	} as unknown as HTMLElement;
}

describe('Settings conditional folding & cloud sub-groups', () => {
	beforeEach(() => {
		renderedSettings.length = 0;
		createdDivs.length = 0;
	});

	it('wires fallbackKeys for all newly folded child settings in SETTINGS_SEARCH_CATALOGUE', () => {
		const find = (category: string, titleKey: string) =>
			SETTINGS_SEARCH_CATALOGUE.find(e => e.category === category && e.titleKey === titleKey);

		expect(find('obs', 'setting.cloud-backup-interval')?.fallbackKeys).toEqual([
			'setting.cloud-backup-enabled',
			'setting.snapshot-provider',
		]);
		expect(find('obs', 'setting.overlay-port')?.fallbackKeys).toEqual(['setting.enable-obs-overlay']);
		expect(find('obs', 'setting.copy-obs-url')?.fallbackKeys).toEqual(['setting.enable-obs-overlay']);
		expect(find('wordcount', 'setting.show-total-time')?.fallbackKeys).toEqual(['setting.show-floating-stats']);
		expect(find('wordcount', 'setting.show-current-time')?.fallbackKeys).toEqual(['setting.show-floating-stats']);
		expect(find('creative', 'setting.editor-typewriter-offset')?.fallbackKeys).toEqual(['setting.editor-typewriter-enable']);
		expect(find('creative', 'setting.editor-typewriter-opacity')?.fallbackKeys).toEqual(['setting.editor-typewriter-enable']);
		expect(find('creative', 'setting.lore-popover-collapse')?.fallbackKeys).toEqual(['setting.enable-lore-popover']);
		expect(find('immersive', 'setting.immersive-typewriter-offset')?.fallbackKeys).toEqual(['setting.immersive-typewriter-enable']);
		expect(find('immersive', 'setting.immersive-pomodoro-interval')?.fallbackKeys).toEqual(['setting.immersive-pomodoro-enabled']);
		expect(find('typography', 'setting.typography-indent-size')?.fallbackKeys).toEqual([
			'setting.typography-enable-indent',
			'setting.typography-master-toggle',
		]);
	});

	it('folds only cloud-backup-interval when autoBackupEnabled is false and renders 3 sub-group labels', () => {
		renderCloudS3SnapshotSettings(makeContainer(), {
			app: {} as never,
			snapshotSettings: {
				provider: 'cloud-s3',
				fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
				cloudS3: {
					...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
					autoBackupEnabled: false,
				},
			},
			clearCloudCache: vi.fn(),
			saveSettings: vi.fn().mockResolvedValue(undefined),
			rerender: vi.fn(),
		});

		const names = renderedSettings.map(s => s.name);
		expect(names).not.toContain(t('setting.cloud-backup-interval'));
		expect(names).toContain(t('setting.cloud-backup-max-count'));
		expect(names).toContain(t('setting.cloud-backup-include-docs'));
		expect(names).toContain(t('setting.cloud-backup-actions'));

		const sublabels = createdDivs.filter(d => d.cls === 'wn-cloud-group-label').map(d => d.text);
		expect(sublabels).toEqual([
			t('setting.cloud-group-connection'),
			t('setting.cloud-group-snapshots'),
			t('setting.cloud-group-backup'),
		]);
		expect(names).not.toContain(t('setting.cloud-group-connection'));
		expect(names).not.toContain(t('setting.cloud-group-snapshots'));
		expect(names).not.toContain(t('setting.cloud-group-backup'));
	});

	it('shows cloud-backup-interval when autoBackupEnabled is true', () => {
		renderCloudS3SnapshotSettings(makeContainer(), {
			app: {} as never,
			snapshotSettings: {
				provider: 'cloud-s3',
				fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
				cloudS3: {
					...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
					autoBackupEnabled: true,
				},
			},
			clearCloudCache: vi.fn(),
			saveSettings: vi.fn().mockResolvedValue(undefined),
			rerender: vi.fn(),
		});

		const names = renderedSettings.map(s => s.name);
		expect(names).toContain(t('setting.cloud-backup-interval'));
	});

	it('hides E2EE toggle and always shows passphrase in official mode even if encryptEnabled is false', () => {
		renderCloudS3SnapshotSettings(makeContainer(), {
			app: {} as never,
			snapshotSettings: {
				provider: 'cloud-s3',
				fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
				cloudS3: {
					...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
					mode: 'official',
					encryptEnabled: false,
				},
			},
			clearCloudCache: vi.fn(),
			saveSettings: vi.fn().mockResolvedValue(undefined),
			rerender: vi.fn(),
		});

		expect(renderedSettings.some(s => s.name === t('setting.cloud-s3-encrypt'))).toBe(false);
		const passphraseSetting = renderedSettings.find(s => s.name === t('setting.cloud-s3-passphrase'));
		expect(passphraseSetting).toBeDefined();
		expect(passphraseSetting?.desc).toBe(t('setting.cloud-official-encrypt-locked-desc'));

		renderedSettings.length = 0;
		renderCloudS3SnapshotSettings(makeContainer(), {
			app: {} as never,
			snapshotSettings: {
				provider: 'cloud-s3',
				fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
				cloudS3: {
					...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
					mode: 'custom-s3',
					encryptEnabled: false,
				},
			},
			clearCloudCache: vi.fn(),
			saveSettings: vi.fn().mockResolvedValue(undefined),
			rerender: vi.fn(),
		});

		const customEncrypt = renderedSettings.find(s => s.name === t('setting.cloud-s3-encrypt'));
		expect(customEncrypt?.toggle).toEqual({ value: false, disabled: false });
		expect(customEncrypt?.desc).toBe(t('setting.cloud-s3-encrypt-desc'));
		expect(renderedSettings.some(s => s.name === t('setting.cloud-s3-passphrase'))).toBe(false);
	});

	it('defaults official cloud login method to connect-code and resets it when switching to official mode', async () => {
		const ctx = {
			app: {} as never,
			snapshotSettings: {
				provider: 'cloud-s3' as const,
				fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' },
				cloudS3: {
					...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
					mode: 'official' as const,
				},
			},
			clearCloudCache: vi.fn(),
			saveSettings: vi.fn().mockResolvedValue(undefined),
			rerender: vi.fn(),
		};

		renderCloudS3SnapshotSettings(makeContainer(), ctx);

		const loginMethod = renderedSettings.find(s => s.name === t('setting.cloud-official-login-method'));
		expect(loginMethod?.dropdown?.options.map(([value]) => value)).toEqual(['connect-code', 'email-otp']);
		expect(loginMethod?.dropdown?.value).toBe('connect-code');
		expect(renderedSettings.some(s => s.name === t('setting.cloud-official-connect-code'))).toBe(true);
		expect(renderedSettings.some(s => s.name === t('setting.cloud-official-email'))).toBe(false);
		expect(renderedSettings.some(s => s.name === t('setting.cloud-official-otp'))).toBe(false);

		renderedSettings.length = 0;
		loginMethod?.dropdown?.onChange?.('email-otp');
		expect(renderedSettings.some(s => s.name === t('setting.cloud-official-email'))).toBe(true);
		expect(renderedSettings.some(s => s.name === t('setting.cloud-official-otp'))).toBe(true);

		renderedSettings.length = 0;
		renderCloudS3SnapshotSettings(makeContainer(), ctx);
		const cloudMode = renderedSettings.find(s => s.name === t('setting.cloud-mode'));
		await cloudMode?.dropdown?.onChange?.('official');

		renderedSettings.length = 0;
		renderCloudS3SnapshotSettings(makeContainer(), ctx);
		const resetLoginMethod = renderedSettings.find(s => s.name === t('setting.cloud-official-login-method'));
		expect(resetLoginMethod?.dropdown?.value).toBe('connect-code');
		expect(renderedSettings.some(s => s.name === t('setting.cloud-official-connect-code'))).toBe(true);
		expect(renderedSettings.some(s => s.name === t('setting.cloud-official-email'))).toBe(false);
	});
});
