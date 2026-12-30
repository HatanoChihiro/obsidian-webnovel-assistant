import { describe, it, expect } from 'vitest';
import {
	CURRENT_RELEASE_ANNOUNCEMENT,
	parseTextWithUrl,
	shouldShowReleaseAnnouncement,
	splitReleaseNoteBlocks,
} from '../../src/services/ReleaseAnnouncementService';
import zhCN from '../../src/i18n/zh-CN.json';
import zhTW from '../../src/i18n/zh-TW.json';
import en from '../../src/i18n/en.json';
import ja from '../../src/i18n/ja.json';

describe('ReleaseAnnouncementService', () => {
	it('shows current announcement once for unseen users and hides after acknowledged', () => {
		expect(CURRENT_RELEASE_ANNOUNCEMENT).not.toBeNull();
		const active = CURRENT_RELEASE_ANNOUNCEMENT!;
		expect(active.changelogUrl).toBe('https://github.com/HatanoChihiro/obsidian-webnovel-assistant/releases/tag/4.3.6');

		// Fresh install and upgrading users without a recorded ID should see it
		expect(shouldShowReleaseAnnouncement(undefined, active)).toBe(true);
		expect(shouldShowReleaseAnnouncement('', active)).toBe(true);

		// Once acknowledged, the same announcement ID is not shown again
		expect(shouldShowReleaseAnnouncement(active.id, active)).toBe(false);
		expect(shouldShowReleaseAnnouncement(` ${active.id} `, active)).toBe(false);

		// Bumping the announcement ID for a future release shows it once again
		expect(shouldShowReleaseAnnouncement('4.3.6', { ...active, id: '4.4.0', versionLabel: 'v4.4.0' })).toBe(true);
	});

	it('does not show announcement when disabled, blank, or settings load failed', () => {
		const active = CURRENT_RELEASE_ANNOUNCEMENT!;
		expect(shouldShowReleaseAnnouncement('', null)).toBe(false);
		expect(shouldShowReleaseAnnouncement('', { ...active, id: '   ' })).toBe(false);
		expect(shouldShowReleaseAnnouncement('', active, { loadFailed: true })).toBe(false);
	});

	it('splits body blocks and lines cleanly', () => {
		const blocks = splitReleaseNoteBlocks('Line 1\r\nLine 2\r\n\r\n  Closing line!  \r\n\r\n');
		expect(blocks).toEqual([
			['Line 1', 'Line 2'],
			['Closing line!'],
		]);
	});

	it('turns configured website URL into link segments without dropping surrounding punctuation', () => {
		const url = 'https://studio.chihirokk.online';
		expect(parseTextWithUrl(`官网（${url}）注册体验。`, url)).toEqual([
			{ type: 'text', value: '官网（' },
			{ type: 'link', value: url },
			{ type: 'text', value: '）注册体验。' },
		]);
		expect(parseTextWithUrl(`visit (${url}) now.`, url)).toEqual([
			{ type: 'text', value: 'visit (' },
			{ type: 'link', value: url },
			{ type: 'text', value: ') now.' },
		]);
		expect(parseTextWithUrl('No link here.', url)).toEqual([
			{ type: 'text', value: 'No link here.' },
		]);
	});

	it('provides complete release-note i18n entries across all 4 locales', () => {
		const locales = [
			['zh-CN', zhCN],
			['zh-TW', zhTW],
			['en', en],
			['ja', ja],
		] as const;

		for (const [name, dict] of locales) {
			expect(dict['release-note.title'], `${name} title`).toBe('WebNovel Assistant {version}');
			expect(dict['release-note.body'], `${name} body`).toContain('https://studio.chihirokk.online');
			expect(dict['release-note.body'].trim().length, `${name} body length`).toBeGreaterThan(100);
			expect(dict['release-note.confirm'].trim().length, `${name} confirm`).toBeGreaterThan(0);
			expect(dict['release-note.view-changelog'].trim().length, `${name} view-changelog`).toBeGreaterThan(0);
		}
	});
});
