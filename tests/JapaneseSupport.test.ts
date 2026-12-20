import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TFile, type App, type CachedMetadata } from 'obsidian';
import { DEFAULT_SETTINGS } from '../src/constants';
import { SettingsManager } from '../src/core/SettingsManager';
import { CharacterManager, collectExistingLoreTypes, type LoreEntry } from '../src/services/CharacterManager';
import { ForeshadowingManager } from '../src/services/ForeshadowingManager';
import { RelationGraphManager } from '../src/services/RelationGraphManager';
import { TimelineManager, type TimelineEntry } from '../src/services/TimelineManager';
import { ChapterSorter } from '../src/services/ChapterSorter';
import { detectLocale, getSupportedLocales, setLocale, t } from '../src/i18n';
import { ForeshadowingStatus, type ForeshadowingEntry } from '../src/types/foreshadowing';
import type { WebNovelAssistantPlugin } from '../src/types/plugin';
import { ForeshadowingParser } from '../src/utils/ForeshadowingParser';

interface CharacterManagerTestBridge {
	parseLoreFile(file: TFile): Promise<Array<{ key: string; entry: LoreEntry }>>;
}

const originalMoment = window.moment;

function installMomentLocale(locale: string): void {
	const momentMock = Object.assign(
		() => ({ format: () => '2026-11-30 12:00' }),
		{ locale: () => locale }
	);
	window.moment = momentMock as unknown as typeof window.moment;
}

function createFile(path: string): TFile {
	const name = path.split('/').pop() || '';
	return Object.assign(new TFile(), {
		name,
		path,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md'
	});
}

describe('Japanese locale support', () => {
	let app: App;
	let plugin: WebNovelAssistantPlugin;

	beforeEach(() => {
		installMomentLocale('en');
		app = {
			vault: {
				cachedRead: vi.fn(),
				getAbstractFileByPath: vi.fn(),
				on: vi.fn(),
				process: vi.fn()
			},
			metadataCache: {
				getFileCache: vi.fn(),
				on: vi.fn()
			},
			workspace: {
				iterateAllLeaves: vi.fn(),
				trigger: vi.fn()
			}
		} as unknown as App;
		plugin = {
			settings: structuredClone(DEFAULT_SETTINGS),
			registerEvent: vi.fn()
		} as unknown as WebNovelAssistantPlugin;
	});

	afterEach(async () => {
		window.moment = originalMoment;
		ChapterSorter.setCustomRules(DEFAULT_SETTINGS.chapterNamingRules);
		await setLocale('zh-CN');
		vi.restoreAllMocks();
	});

	it('detects ja / ja-JP, exposes ja as selectable, and loads Japanese translations', async () => {
		installMomentLocale('ja');
		expect(detectLocale()).toBe('ja');
		installMomentLocale('ja-JP');
		expect(detectLocale()).toBe('ja');
		expect(getSupportedLocales()).toContain('ja');

		await setLocale('ja');
		expect(t('common.heatmap-day-labels')).toBe('月火水木金土日');
		expect(t('immersive.manuscript-quick-title')).toBe('原稿に表示する章');
		expect(t('timeline.edit-event-lore')).toBe('関連する設定を編集');
	});

	it('applies Japanese defaults and chapter rules on first install', () => {
		installMomentLocale('ja');
		const manager = new SettingsManager(plugin, structuredClone(DEFAULT_SETTINGS));
		const settings = manager['settings'];

		expect(settings.loreFolderName).toBe('設定');
		expect(settings.timeline.fileName).toBe('タイムライン');
		expect(settings.task.fileName).toBe('執筆タスク');
		ChapterSorter.setCustomRules(settings.chapterNamingRules);
		expect(ChapterSorter.isChapterFile('第1話')).toBe(true);
		expect(ChapterSorter.isChapterFile('第一話')).toBe(true);
		expect(ChapterSorter.isChapterFile('第1章')).toBe(true);
		expect(ChapterSorter.isChapterFile('第一章')).toBe(true);
	});

	it('round-trips Japanese foreshadowing fields, statuses, and recovery logs', async () => {
		await setLocale('ja');
		const entry: ForeshadowingEntry = {
			sourceFile: '第一話',
			createdAt: '2026-11-30 12:00',
			description: '古い鍵の行方',
			content: '本文の引用',
			tags: ['アイテム', '手がかり'],
			status: ForeshadowingStatus.PartiallyRecovered,
			recoveryLogs: [{
				stageType: 'stage',
				file: '第二話',
				time: '2026-11-30 13:00',
				note: '箱を見つけた'
			}]
		};

		const formatted = ForeshadowingParser.formatEntry(entry);
		const parsed = ForeshadowingParser.parseEntries(formatted);

		expect(formatted).toContain('**タグ**：`アイテム` `手がかり`');
		expect(formatted).toContain('**ステータス**：段階的回収中');
		expect(formatted).toContain('**回収章**：');
		expect(formatted).toContain('- [段階] [[第二話]]');
		expect(parsed).toHaveLength(1);
		expect(parsed[0].tags).toEqual(['アイテム', '手がかり']);
		expect(parsed[0].status).toBe(ForeshadowingStatus.PartiallyRecovered);
		expect(parsed[0].recoveryLogs?.[0]).toMatchObject({
			stageType: 'stage',
			file: '第二話',
			note: '箱を見つけた'
		});
	});

	it('mutates Japanese foreshadowing statuses cleanly', async () => {
		await setLocale('ja');
		const manager = new ForeshadowingManager(app, plugin);
		const targetFile = createFile('伏線.md');
		let content = '## 古い鍵の行方\n\n> [[第一話]] - 2026-11-30 12:00\n> 本文の引用\n\n**タグ**：#手がかり\n\n**ステータス**：未回収\n\n---\n';
		vi.mocked(app.vault.process).mockImplementation(async (_file, transform) => {
			content = transform(content);
			return content;
		});

		expect(await manager.markAsDeprecated(targetFile, '古い鍵の行方')).toBe(true);
		expect(content).toContain('**ステータス**：破棄済み');
		expect(await manager.markAsPending(targetFile, '古い鍵の行方')).toBe(true);
		expect(content).toContain('**ステータス**：未回収');
	});

	it('reads Japanese lore aliases and builds explicit relationship graphs', async () => {
		await setLocale('ja');
		const charManager = new CharacterManager(app, plugin);
		const graphManager = new RelationGraphManager(app, plugin);
		const file = createFile('設定/人物.md');
		const lines = [
			'## 佐藤健太',
			'**分類**：主人公',
			'**別名**：ケン、健ちゃん',
			'### 関係性',
			'**師匠**：鈴木一郎',
			'## 鈴木一郎'
		];
		const cache = {
			headings: [
				{ level: 2, heading: '佐藤健太', position: { start: { line: 0 }, end: { line: 0 } } },
				{ level: 3, heading: '関係性', position: { start: { line: 3 }, end: { line: 3 } } },
				{ level: 2, heading: '鈴木一郎', position: { start: { line: 5 }, end: { line: 5 } } }
			]
		} as unknown as CachedMetadata;
		vi.mocked(app.metadataCache.getFileCache).mockReturnValue(cache);
		vi.mocked(app.vault.cachedRead).mockResolvedValue(lines.join('\n'));

		const entries = await (charManager as unknown as CharacterManagerTestBridge).parseLoreFile(file);
		expect(entries.map(item => item.key)).toEqual(['佐藤健太', 'ケン', '健ちゃん', '鈴木一郎']);
		expect(await collectExistingLoreTypes(app.vault, [file])).toEqual(['主人公']);

		const graph = await graphManager.buildGraphData(file, { enableGlobal: false, autoLinkMentions: false });
		expect(graph.nodes.map(node => ({ id: node.id, type: node.nodeType, isProtagonist: node.isProtagonist, aliases: node.aliases }))).toEqual([
			{ id: '佐藤健太', type: '主人公', isProtagonist: true, aliases: ['ケン', '健ちゃん'] },
			{ id: '鈴木一郎', type: undefined, isProtagonist: false, aliases: undefined }
		]);
		expect(graph.edges).toEqual([{ source: '佐藤健太', target: '鈴木一郎', label: '師匠', type: 'explicit' }]);
	});

	it('round-trips the Japanese timeline type label', async () => {
		await setLocale('ja');
		const manager = new TimelineManager(app, plugin);
		const entry: TimelineEntry = {
			time: '1日目',
			type: 'メイン',
			description: '手がかりを発見',
			chapter: '第一話',
			rawBlock: '',
			items: [{ description: '手がかりを発見', chapter: '第一話' }]
		};
		const formatted = manager.formatEntry(entry);

		expect(formatted).toContain('<!-- wn-type: メイン -->');
		expect(manager.parseEntries(formatted)[0].type).toBe('メイン');
		// Legacy Japanese section-header format remains backward-compatible
		const legacyParsed = manager.parseEntries('## 1日目\n\n**分類**：メイン\n\n- 手がかりを発見 [[第一話]]\n\n---\n');
		expect(legacyParsed[0].type).toBe('メイン');
	});
});
