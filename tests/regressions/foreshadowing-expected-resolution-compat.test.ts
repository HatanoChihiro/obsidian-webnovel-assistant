import { afterEach, describe, expect, it } from 'vitest';
import { ForeshadowingParser } from '../../src/utils/ForeshadowingParser';
import { ForeshadowingStatus } from '../../src/types/foreshadowing';
import { getLocale, setLocale } from '../../src/i18n';

describe('ForeshadowingParser Planned Resolution compatibility', () => {
	const originalLocale = getLocale();

	afterEach(async () => {
		await setLocale(originalLocale);
	});

	it('parses both legacy Planned Recovery and new Planned Resolution labels', () => {
		const markdown = [
			'## Legacy Entry',
			'',
			'**Status**：Unresolved',
			'',
			'**Planned Recovery**：Ch. 12 <!-- wn-expected-recovery: chapter:12 -->',
			'',
			'---',
			'',
			'## New Entry',
			'',
			'**Status**：Unresolved',
			'',
			'**Planned Resolution**：Ch. 24 <!-- wn-expected-recovery: chapter:24 -->',
			'',
			'---'
		].join('\n');

		const entries = ForeshadowingParser.parseEntries(markdown);
		expect(entries).toHaveLength(2);
		expect(entries[0].expectedRecovery).toEqual({ kind: 'chapter', startChapter: 12 });
		expect(entries[1].expectedRecovery).toEqual({ kind: 'chapter', startChapter: 24 });
	});

	it('serializes Planned Resolution label under en locale', async () => {
		await setLocale('en');
		const output = ForeshadowingParser.formatEntry({
			description: 'Hidden Compass',
			sourceFile: 'Chapter 01',
			content: 'The needle trembled toward the lighthouse.',
			createdAt: '2026-01-01 10:00',
			tags: [],
			status: ForeshadowingStatus.Pending,
			expectedRecovery: { kind: 'chapter', startChapter: 18 }
		});

		expect(output).toContain('**Planned Resolution**：Ch. 18 <!-- wn-expected-recovery: chapter:18 -->');
		const reparsed = ForeshadowingParser.parseEntries(output);
		expect(reparsed).toHaveLength(1);
		expect(reparsed[0].expectedRecovery).toEqual({ kind: 'chapter', startChapter: 18 });
	});
});
