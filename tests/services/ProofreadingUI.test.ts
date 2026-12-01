import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	isSelectionEligibleForAnnotate,
	validateSynonymGroupInput,
	expandAndMergeRanges,
	isReplacementStale,
	computeDiagnosticContextFingerprint,
	isDiagnosticIgnored,
	formatIgnoredContextSnippet
} from '../../src/utils/proofreadingHelpers';
import type { SynonymGroup } from '../../src/types/proofreading';
import { ProofreadingManager } from '../../src/services/ProofreadingManager';
import { forceProofreadingUpdate } from '../../src/editor/ProofreadingExtension';
import { ACMatcher } from '../../src/services/proofreading/AhoCorasick';
import { DeDiDeScanner } from '../../src/services/proofreading/DeDiDeRule';
import { PunctuationScanner } from '../../src/services/proofreading/PunctuationRule';
import type { DeDiDeLexicon } from '../../src/types/proofreading';
import { getProofreadingDiagnosticDisplayMessage, computeProofreadingPopoverPosition, ProofreadingPopover } from '../../src/ui/ProofreadingPopover';
import { ChapterReferencePopover } from '../../src/ui/ChapterReferencePopover';
import type { ProofreadingDiagnostic } from '../../src/types/proofreading';
import type { EditorView } from '@codemirror/view';
import { createMockDom } from '../mocks/dom';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';
import { TFile, TFolder, Component, type App, type Vault } from 'obsidian';
import { setLocale } from '../../src/i18n';

function createMockTFile(path: string): TFile {
	const name = path.split('/').pop() || '';
	return Object.assign(new TFile(), {
		name,
		path,
		basename: name.replace(/\.[^/.]+$/, ''),
		extension: name.includes('.') ? name.split('.').pop() || 'md' : 'md'
	});
}

function createMockTFolder(path: string): TFolder {
	const name = path.split('/').pop() || '';
	return Object.assign(new TFolder(), {
		name,
		path,
		children: []
	});
}

describe('Proofreading Helpers & UI Pure Functions', () => {
	it('should localize empty user-dictionary descriptions when the popover is shown in English', async () => {
		const matcher = new ACMatcher();
		matcher.insert('teh', 'user_wrong', 'wrong-en', {
			word: 'teh',
			suggestion: 'the',
			description: ''
		});
		matcher.insert('test', 'user_sensitive', 'sen-en', {
			word: 'test',
			suggestions: [],
			severity: 'info',
			exceptions: [],
			description: ''
		});
		matcher.insert('quick', 'user_synonym', 'syn-en', {
			group: { words: ['quick', 'fast'], description: '' },
			suggestions: ['fast']
		});
		matcher.build();

		const matches = matcher.match('A teh test is quick.', []);
		expect(matches).toHaveLength(3);
		expect(matches.every(match => match.message === '')).toBe(true);

		await setLocale('en');
		try {
			expect(matches.map(getProofreadingDiagnosticDisplayMessage)).toEqual([
				'Suggested replacement: "the"',
				'Contains sensitive word "test"',
				'Synonym recommendations'
			]);
		} finally {
			await setLocale('zh-CN');
		}
	});

	it('should display localized DeDiDe diagnostic messages in popover for all three categories in zh and en', async () => {
		const testLexicon: DeDiDeLexicon = {
			schemaVersion: 1,
			dictionaryVersion: 'test',
			updatedAt: '2026-08-23',
			license: 'MIT',
			adverbialModifiers: ['飞快'],
			actionVerbs: ['跑'],
			degreePredicates: ['笑'],
			degreeComplementPrefixes: [],
			degreeComplementAdjectives: [],
			degreeComplementPhrases: ['不行'],
			comparativeAdjectives: [],
			comparativeWords: [],
			nounLookaheadExclusions: [],
			attributiveAdjectives: ['美丽'],
			attributiveNouns: ['姑娘']
		};

		const scanner = new DeDiDeScanner(testLexicon);
		const text = '飞快的跑，笑的不行，美丽地姑娘';

		// 1. zh-CN
		await setLocale('zh-CN');
		const diagsZh = scanner.scan(text, []);
		expect(diagsZh).toHaveLength(3);
		expect(diagsZh.map(getProofreadingDiagnosticDisplayMessage)).toEqual([
			'可能误用：“飞快的跑”中修饰动作，建议使用“地”',
			'可能误用：“笑的不行”后接程度补语，建议使用“得”',
			'可能误用：“美丽地姑娘”修饰名词，建议使用“的”'
		]);

		// 2. en
		await setLocale('en');
		try {
			const diagsEn = scanner.scan(text, []);
			expect(diagsEn).toHaveLength(3);
			expect(diagsEn.map(getProofreadingDiagnosticDisplayMessage)).toEqual([
				'Possible misuse: modifying an action in "飞快的跑", suggest using "地"',
				'Possible misuse: followed by a degree complement in "笑的不行", suggest using "得"',
				'Possible misuse: modifying a noun in "美丽地姑娘", suggest using "的"'
			]);
		} finally {
			await setLocale('zh-CN');
		}
	});

	describe('isSelectionEligibleForAnnotate', () => {
		const mockEligibleFile = createMockTFile('NovelBook/Chapter1.md');
		const isInsideDict = (fileOrPath: TFile | string) => {
			const p = typeof fileOrPath === 'string' ? fileOrPath : fileOrPath.path;
			return p.startsWith('NovelBook/校对词典');
		};

		it('should return true for valid single-line selection in any Markdown file', () => {
			const res = isSelectionEligibleForAnnotate(
				'迫不急待',
				mockEligibleFile,
				isInsideDict
			);
			expect(res).toBe(true);
			expect(isSelectionEligibleForAnnotate('灵感', createMockTFile('Other/Note.md'), isInsideDict)).toBe(true);
		});

		it('should return false for multiline selection', () => {
			const res = isSelectionEligibleForAnnotate(
				'第一行\n第二行',
				mockEligibleFile,
				isInsideDict
			);
			expect(res).toBe(false);
		});

		it('should return false for empty or whitespace-only selection', () => {
			expect(isSelectionEligibleForAnnotate('', mockEligibleFile, isInsideDict)).toBe(false);
			expect(isSelectionEligibleForAnnotate('   ', mockEligibleFile, isInsideDict)).toBe(false);
			expect(isSelectionEligibleForAnnotate(null, mockEligibleFile, isInsideDict)).toBe(false);
		});

		it('should return false for selection length >= 50', () => {
			const longStr = '一'.repeat(50);
			const res = isSelectionEligibleForAnnotate(longStr, mockEligibleFile, isInsideDict);
			expect(res).toBe(false);
		});

		it('should return false for a file inside the dictionary directory', () => {
			const dictFile = createMockTFile('NovelBook/校对词典/错词.md');
			expect(isSelectionEligibleForAnnotate('错词', dictFile, isInsideDict)).toBe(false);
		});
	});

	describe('validateSynonymGroupInput', () => {
		it('should accept valid synonym group with >= 2 unique words separated by dunhao or commas', () => {
			const existing = new Map<string, { group: SynonymGroup }>();
			const res = validateSynonymGroupInput('高兴、快乐, 开心，愉悦', '高兴', existing);
			expect(res.valid).toBe(true);
			expect(res.words).toEqual(['高兴', '快乐', '开心', '愉悦']);
			expect(res.errorCode).toBeUndefined();
		});

		it('should reject empty input with EMPTY_INPUT errorCode', () => {
			const existing = new Map<string, { group: SynonymGroup }>();
			const res = validateSynonymGroupInput('', '高兴', existing);
			expect(res.valid).toBe(false);
			expect(res.errorCode).toBe('EMPTY_INPUT');
		});

		it('should reject input with less than 2 unique words with LESS_THAN_TWO errorCode', () => {
			const existing = new Map<string, { group: SynonymGroup }>();
			const res1 = validateSynonymGroupInput('高兴', '高兴', existing);
			expect(res1.valid).toBe(false);
			expect(res1.errorCode).toBe('LESS_THAN_TWO');

			const res2 = validateSynonymGroupInput('高兴、高兴', '高兴', existing);
			expect(res2.valid).toBe(false);
			expect(res2.errorCode).toBe('LESS_THAN_TWO');
		});

		it('should reject input when any word belongs to another existing group with CROSS_GROUP_COLLISION and conflictWord', () => {
			const groupA: SynonymGroup = { words: ['高兴', '快乐'], description: '组A' };
			const groupB: SynonymGroup = { words: ['悲伤', '难过'], description: '组B' };

			const existing = new Map<string, { group: SynonymGroup }>();
			existing.set('高兴', { group: groupA });
			existing.set('快乐', { group: groupA });
			existing.set('悲伤', { group: groupB });
			existing.set('难过', { group: groupB });

			// 尝试为“高兴”所在组添加“难过”，由于“难过”属于 groupB，应拒绝
			const res = validateSynonymGroupInput('高兴、快乐、难过', '高兴', existing);
			expect(res.valid).toBe(false);
			expect(res.errorCode).toBe('CROSS_GROUP_COLLISION');
			expect(res.conflictWord).toBe('难过');
		});

		it('should allow editing within the same existing group', () => {
			const groupA: SynonymGroup = { words: ['高兴', '快乐'], description: '组A' };
			const existing = new Map<string, { group: SynonymGroup }>();
			existing.set('高兴', { group: groupA });
			existing.set('快乐', { group: groupA });

			const res = validateSynonymGroupInput('高兴、快乐、愉悦', '高兴', existing);
			expect(res.valid).toBe(true);
			expect(res.words).toEqual(['高兴', '快乐', '愉悦']);
			expect(res.errorCode).toBeUndefined();
		});
	});

	describe('expandAndMergeRanges', () => {
		it('should expand ranges by maxLen and clamp to document boundaries', () => {
			const ranges = [{ from: 10, to: 20 }];
			const docLen = 100;
			const maxLen = 5;
			const expanded = expandAndMergeRanges(ranges, maxLen, docLen);
			expect(expanded).toEqual([{ from: 5, to: 25 }]);
		});

		it('should merge overlapping or contiguous expanded ranges', () => {
			const ranges = [
				{ from: 10, to: 20 },
				{ from: 25, to: 35 }
			];
			const docLen = 100;
			const maxLen = 10;
			const merged = expandAndMergeRanges(ranges, maxLen, docLen);
			expect(merged).toEqual([{ from: 0, to: 45 }]);
		});

		it('should keep distinct ranges separate if they do not overlap after expansion', () => {
			const ranges = [
				{ from: 10, to: 20 },
				{ from: 80, to: 90 }
			];
			const docLen = 100;
			const maxLen = 5;
			const merged = expandAndMergeRanges(ranges, maxLen, docLen);
			expect(merged).toEqual([
				{ from: 5, to: 25 },
				{ from: 75, to: 95 }
			]);
		});
	});

	describe('isReplacementStale', () => {
		it('should return false when target text exactly matches expected original', () => {
			const docText = '这是测试迫不急待的正文。';
			const from = 4;
			const to = 8;
			const expected = '迫不急待';
			expect(isReplacementStale(docText, from, to, expected)).toBe(false);
		});

		it('should return true when target text has changed', () => {
			const docText = '这是测试迫不及待的正文。';
			const from = 4;
			const to = 8;
			const expected = '迫不急待';
			expect(isReplacementStale(docText, from, to, expected)).toBe(true);
		});

		it('should return true when offsets are out of bounds', () => {
			const docText = '正文';
			expect(isReplacementStale(docText, -1, 2, '正文')).toBe(true);
			expect(isReplacementStale(docText, 0, 10, '正文')).toBe(true);
			expect(isReplacementStale(docText, 5, 2, '正文')).toBe(true);
		});
	});

	describe('forceProofreadingUpdate StateEffect definition', () => {
		it('should define a valid CodeMirror StateEffect', () => {
			expect(forceProofreadingUpdate).toBeDefined();
			const effect = forceProofreadingUpdate.of(null);
			expect(effect.is(forceProofreadingUpdate)).toBe(true);
		});
	});
});

describe('ProofreadingManager prepareDictionaryForEditing, isFileInsideDictionary & getMaxPatternLength', () => {
	let app: App;
	let plugin: WebNovelAssistantPlugin;
	let manager: ProofreadingManager;
	let virtualFiles: Map<string, string>;
	let virtualFolders: Set<string>;
	let vaultMock: {
		adapter: Record<string, ReturnType<typeof vi.fn>>;
		on: ReturnType<typeof vi.fn>;
		offref: ReturnType<typeof vi.fn>;
		getAbstractFileByPath: ReturnType<typeof vi.fn>;
		create: ReturnType<typeof vi.fn>;
		createFolder: ReturnType<typeof vi.fn>;
		read: ReturnType<typeof vi.fn>;
		process: ReturnType<typeof vi.fn>;
	};

	beforeEach(() => {
		virtualFiles = new Map();
		virtualFolders = new Set(['NovelBook']);

		const adapterMock = {
			exists: vi.fn().mockImplementation((p: string) => Promise.resolve(virtualFiles.has(p))),
			read: vi.fn().mockImplementation((p: string) => {
				if (!virtualFiles.has(p)) return Promise.reject(new Error('File not found in storage'));
				return Promise.resolve(virtualFiles.get(p) || '');
			}),
			write: vi.fn().mockImplementation((p: string, content: string) => {
				virtualFiles.set(p, content);
				return Promise.resolve();
			}),
			remove: vi.fn().mockImplementation((p: string) => {
				virtualFiles.delete(p);
				return Promise.resolve();
			}),
			mkdir: vi.fn().mockImplementation((p: string) => {
				virtualFolders.add(p);
				return Promise.resolve();
			})
		};

		vaultMock = {
			adapter: adapterMock,
			on: vi.fn().mockImplementation(() => ({})),
			offref: vi.fn(),
			getAbstractFileByPath: vi.fn().mockImplementation((path: string) => {
				if (virtualFiles.has(path)) {
					return createMockTFile(path);
				}
				if (virtualFolders.has(path)) {
					return createMockTFolder(path);
				}
				return null;
			}),
			create: vi.fn().mockImplementation((path: string, content: string) => {
				virtualFiles.set(path, content);
				return Promise.resolve(createMockTFile(path));
			}),
			createFolder: vi.fn().mockImplementation((path: string) => {
				virtualFolders.add(path);
				return Promise.resolve(createMockTFolder(path));
			}),
			read: vi.fn().mockImplementation((file: TFile) => {
				return Promise.resolve(virtualFiles.get(file.path) || '');
			}),
			process: vi.fn().mockImplementation(async (file: TFile, fn: (data: string) => string) => {
				const current = virtualFiles.get(file.path) || '';
				const updated = fn(current);
				virtualFiles.set(file.path, updated);
				return Promise.resolve(updated);
			})
		};

		app = {
			vault: vaultMock as unknown as Vault,
			fileManager: {
				renameFile: vi.fn().mockResolvedValue(undefined)
			},
			workspace: {
				trigger: vi.fn()
			}
		} as unknown as App;

		plugin = {
			manifest: {
				id: 'obsidian-webnovel-assistant',
				dir: '.obsidian/plugins/WebNovel Assistant'
			},
			settings: {
				proofreading: {
					enabled: false,
					dictionaryPath: '',
					enableBuiltin: true,
					enableUserDict: true,
					enableSensitive: true,
					enableSynonyms: true,
					enableDeDiDe: false
				},
				workspaceFolders: ['NovelBook']
			} as unknown as WebNovelAssistantPlugin['settings'],
			saveSettings: vi.fn().mockResolvedValue(undefined),
			isFileInWorkspace: vi.fn().mockReturnValue(true)
		} as unknown as WebNovelAssistantPlugin;

		manager = new ProofreadingManager(app, plugin);
	});

	it('prepareDictionaryForEditing should create folder and template files without enabling proofreading', async () => {
		const dictPath = await manager.prepareDictionaryForEditing();
		expect(dictPath).toBe('NovelBook/校对词典');
		expect(virtualFolders.has('NovelBook/校对词典')).toBe(true);
		expect(virtualFiles.has('NovelBook/校对词典/错词.md')).toBe(true);
		expect(virtualFiles.has('NovelBook/校对词典/近义词.md')).toBe(true);
		expect(virtualFiles.has('NovelBook/校对词典/敏感词.md')).toBe(true);

		// 确保 enabled 依然保持为 false
		expect(plugin.settings.proofreading.enabled).toBe(false);
	});

	it('prepareDictionaryForEditing in English locale should create English folder and English template files without enabling proofreading', async () => {
		await setLocale('en');
		const dictPath = await manager.prepareDictionaryForEditing();
		expect(dictPath).toBe('NovelBook/Proofreading Dictionaries');
		expect(virtualFolders.has('NovelBook/Proofreading Dictionaries')).toBe(true);
		expect(virtualFiles.has('NovelBook/Proofreading Dictionaries/Typos.md')).toBe(true);
		expect(virtualFiles.has('NovelBook/Proofreading Dictionaries/Synonyms.md')).toBe(true);
		expect(virtualFiles.has('NovelBook/Proofreading Dictionaries/Sensitive Words.md')).toBe(true);
		expect(plugin.settings.proofreading.enabled).toBe(false);
		await setLocale('zh-CN');
	});

	it('prepareDictionaryForEditing should propagate error if createFolder fails and not persist invalid path', async () => {
		plugin.settings.proofreading.dictionaryPath = '';
		vaultMock.createFolder.mockRejectedValueOnce(new Error('Permission denied'));
		await expect(manager.prepareDictionaryForEditing()).rejects.toThrow('Permission denied');
		// 失败时绝不留下已保存的无效 path
		expect(plugin.settings.proofreading.dictionaryPath).toBe('');
	});

	it('prepareDictionaryForEditing should preload existing synonyms into snapshot when proofreading is disabled', async () => {
		plugin.settings.proofreading.enabled = false;
		plugin.settings.proofreading.dictionaryPath = '';

		virtualFiles.set(
			'NovelBook/校对词典/近义词.md',
			`| 近义词组 | 说明 |\n| --- | --- |\n| 高兴、快乐、开心 | 喜悦词组 |`
		);

		await manager.prepareDictionaryForEditing();

		// 验证快照正确预载已存在的近义词组
		const snapshot = manager.getDictSnapshot();
		const existingGroup = snapshot.synonyms.get('高兴');
		expect(existingGroup).toBeDefined();
		expect(existingGroup?.group.words).toEqual(['高兴', '快乐', '开心']);
		expect(existingGroup?.group.description).toBe('喜悦词组');
	});

	it('isFileInsideDictionary should work for both TFile objects and string paths', () => {
		plugin.settings.proofreading.dictionaryPath = 'NovelBook/校对词典';

		const dictFile = createMockTFile('NovelBook/校对词典/错词.md');
		const normalFile = createMockTFile('NovelBook/Chapter1.md');

		expect(manager.isFileInsideDictionary(dictFile)).toBe(true);
		expect(manager.isFileInsideDictionary(normalFile)).toBe(false);
		expect(manager.isFileInsideDictionary('NovelBook/校对词典/近义词.md')).toBe(true);
		expect(manager.isFileInsideDictionary('NovelBook/Chapter1.md')).toBe(false);
		expect(manager.isFileInsideDictionary(null)).toBe(false);
		expect(manager.isFileInsideDictionary(undefined)).toBe(false);
	});

	it('getMaxPatternLength should return maximum pattern length in active dictionary with minimum 50', async () => {
		expect(manager.getMaxPatternLength()).toBe(50);

		// 加载一条超长词条
		const longWord = '超'.repeat(65);
		virtualFiles.set(
			'NovelBook/校对词典/错词.md',
			`| 错词 | 建议 | 说明 |\n| --- | --- | --- |\n| ${longWord} | 修复 | 说明 |`
		);
		plugin.settings.proofreading.dictionaryPath = 'NovelBook/校对词典';
		await manager.loadDictionaries();

		expect(manager.getMaxPatternLength()).toBe(65);
	});

	it('computeDiagnosticContextFingerprint should create stable fingerprints for string and text rope', () => {
		const sentence = '这是一个关于飞快地奔跑和高兴得跳起来的测试句子。';
		// "得" at index 17, length 1
		const from = sentence.indexOf('得');
		const to = from + 1;
		const ruleId = 'dedide:de3';

		const fpString = computeDiagnosticContextFingerprint(sentence, from, to, ruleId, '得');
		expect(fpString).toBe('dedide:de3::一个关于飞快地奔跑和高兴[得]跳起来的测试句子。');

		// 模拟 CodeMirror Text 对象的 sliceString 接口
		const textRope = {
			length: sentence.length,
			sliceString: (s: number, e: number) => sentence.slice(s, e)
		};
		const fpRope = computeDiagnosticContextFingerprint(textRope, from, to, ruleId, '得');
		expect(fpRope).toBe(fpString);

		// 边界测试：靠近开头的词
		const fpStart = computeDiagnosticContextFingerprint(sentence, 0, 2, 'typo:1', '这是');
		expect(fpStart).toBe('typo:1::[这是]一个关于飞快地奔跑和高兴');
	});

	it('isDiagnosticIgnored should correctly evaluate ignored words and context fingerprints', () => {
		const wordsSet = new Set(['萧炎', '斗气']);
		const contextsSet = new Set(['rule1::前缀[测试]后缀']);

		// 1. 命中忽略词
		expect(isDiagnosticIgnored('萧炎', undefined, wordsSet, contextsSet)).toBe(true);
		expect(isDiagnosticIgnored('斗气', 'other::fingerprint', wordsSet, contextsSet)).toBe(true);

		// 2. 命中上下文指纹
		expect(isDiagnosticIgnored('测试', 'rule1::前缀[测试]后缀', wordsSet, contextsSet)).toBe(true);

		// 3. 未忽略项
		expect(isDiagnosticIgnored('未知词', undefined, wordsSet, contextsSet)).toBe(false);
		expect(isDiagnosticIgnored('测试', 'rule1::其他[测试]语境', wordsSet, contextsSet)).toBe(false);
	});

	it('isDiagnosticIgnored should suppress diagnostic when user continues typing after ignoring at end of input', () => {
		const wordsSet = new Set<string>();
		const contextsSet = new Set<string>(['dedide:de1::他飞快[得]']);
		const entries = [{
			original: '得',
			ruleId: 'dedide:de1',
			prefix: '他飞快',
			suffix: '' // 录入时正处于行尾，suffix 为空
		}];

		// 用户继续打字：“他飞快得跑向前方。”
		// 此时新的 prefix 是“他飞快”，target 是“得”，suffix 变成了“跑向前方。”
		const newContextDetails = {
			ruleId: 'dedide:de1',
			prefix: '他飞快',
			suffix: '跑向前方。'
		};

		// 静态指纹此时因后缀改变无法精确命中，但 contextDetails 容差匹配应成功抑制
		expect(isDiagnosticIgnored('得', 'dedide:de1::他飞快[得]跑向前方。', wordsSet, contextsSet, newContextDetails, entries)).toBe(true);

		// 若前缀完全无关，则不应误判抑制
		const unrelatedDetails = {
			ruleId: 'dedide:de1',
			prefix: '完全不同的语境',
			suffix: '跑向前方。'
		};
		expect(isDiagnosticIgnored('得', 'dedide:de1::完全不同的语境[得]跑向前方。', wordsSet, contextsSet, unrelatedDetails, entries)).toBe(false);
	});

	it('live mapPos tracking should keep dismissed range valid when user types before or after it', () => {
		// 模拟 CodeMirror ChangeSet 与 mapPos 行为
		let dismissed = { from: 10, to: 11, ruleId: 'dedide:de1', original: '得' };

		// 场景 A：在被忽略词后面继续打字（如在 pos 11 插入 5 个字符）
		// mapPos(from, 1) 应保持 10；mapPos(to, -1) 应保持 11
		const mapAfter = (pos: number, assoc: number) => {
			if (pos <= 11 && assoc === -1) return pos;
			if (pos < 11) return pos;
			return pos + 5;
		};
		let newFrom = mapAfter(dismissed.from, 1);
		let newTo = mapAfter(dismissed.to, -1);
		expect(newFrom).toBe(10);
		expect(newTo).toBe(11);

		// 场景 B：在被忽略词前面输入 3 个字符（在 pos 0 插入 3 字符）
		const mapBefore = (pos: number) => pos + 3;
		dismissed = {
			from: mapBefore(dismissed.from),
			to: mapBefore(dismissed.to),
			ruleId: dismissed.ruleId,
			original: dismissed.original
		};
		expect(dismissed.from).toBe(13);
		expect(dismissed.to).toBe(14);
	});

	it('PunctuationRule should use static ruleId without embedding dynamic offset', () => {
		const scanner = new PunctuationScanner();
		// 无论标点前有多少字符，同一类型的标点 ruleId 必须稳定一致
		const diags1 = scanner.scan('短文,测试', []);
		const diags2 = scanner.scan('很长很长很长很长很长很长的一段前置正文,测试', []);

		const comma1 = diags1.find(d => d.original === ',');
		const comma2 = diags2.find(d => d.original === ',');

		expect(comma1).toBeDefined();
		expect(comma2).toBeDefined();
		expect(comma1?.ruleId).toBe('punctuation_cn_,');
		expect(comma2?.ruleId).toBe('punctuation_cn_,');
		expect(comma1?.ruleId).toBe(comma2?.ruleId);
	});

	it('should not flag full-width punctuation after English words in Chinese sentences (mixed context protection)', () => {
		const scanner = new PunctuationScanner();
		// 1. 常见网文属性与等级后缀
		const text1 = '技能等级Lv1。';
		expect(scanner.scan(text1, [])).toHaveLength(0);

		// 2. 占位符与引号
		const text2 = '“我认为xx。”';
		expect(scanner.scan(text2, [])).toHaveLength(0);

		// 3. 感叹号与问号
		const text3 = '他喊道：“小心Boss！”战力达到SSS级？';
		expect(scanner.scan(text3, [])).toHaveLength(0);

		// 4. 中文句子中的逗号与英文专有名词
		const text4 = '这是iPhone 16，性能很强。';
		expect(scanner.scan(text4, [])).toHaveLength(0);

		// 5. 反向对比：纯英文句子中的全角句号和问号仍应准确提示转为半角
		const enText = 'Hello world。How are you？';
		const enDiags = scanner.scan(enText, []);
		expect(enDiags).toHaveLength(2);
		expect(enDiags[0].original).toBe('。');
		expect(enDiags[0].suggestions).toEqual(['.']);
		expect(enDiags[1].original).toBe('？');
		expect(enDiags[1].suggestions).toEqual(['?']);
	});

	describe('formatIgnoredContextSnippet', () => {
		it('should safely parse multi-line context snippet and flatten spaces', () => {
			const rawContext = " 过去 第一天\n---\n[坐无虚席]\n测试\n测试\n\n\n";
			const result = formatIgnoredContextSnippet(rawContext, '坐无虚席', 'builtin_wrong_坐无虚席');

			expect(result.type).toBe('wrong_word');
			expect(result.target).toBe('坐无虚席');
			expect(result.prefix).toBe('过去 第一天 ---');
			expect(result.suffix).toBe('测试 测试');
		});

		it('should identify diagnostic types from various ruleId prefixes', () => {
			const punc = formatIgnoredContextSnippet('“我认为xx[。]”', '。', 'punctuation_en_。');
			expect(punc.type).toBe('punctuation');

			const syn = formatIgnoredContextSnippet('坐无虚席\n[节约]\n\n', '节约', 'synonym_节约');
			expect(syn.type).toBe('synonym');

			const grammar = formatIgnoredContextSnippet('飞快[地]奔跑', '地', 'dedide:adv_verb');
			expect(grammar.type).toBe('grammar');

			const sensitive = formatIgnoredContextSnippet('包含[敏感]内容', '敏感', 'sensitive_1');
			expect(sensitive.type).toBe('sensitive');

			const unknown = formatIgnoredContextSnippet('测试[未知]', '未知', 'custom_rule');
			expect(unknown.type).toBe('other');
		});

		it('should gracefully fallback when context lacks bracket markers', () => {
			const fallback = formatIgnoredContextSnippet('没有中括号的原始段落\n第二行', '原始段落', 'builtin_wrong_1');
			expect(fallback.type).toBe('wrong_word');
			expect(fallback.prefix).toBe('');
			expect(fallback.target).toBe('没有中括号的原始段落 第二行');
			expect(fallback.suffix).toBe('');
		});
	});

	describe('computeProofreadingPopoverPosition', () => {
		it('should position below when capped desired height fits below', () => {
			const res = computeProofreadingPopoverPosition({
				targetRect: { top: 100, bottom: 120, left: 50 },
				popoverWidth: 260,
				popoverHeight: 140,
				naturalHeight: 140,
				windowWidth: 1000,
				windowHeight: 800,
				platformMaxHeight: 350
			});

			expect(res.placement).toBe('below');
			expect(res.top).toBe(126); // 120 + 6
			expect(res.left).toBe(50);
			expect(res.maxHeight).toBe(350);
		});

		it('should position below when tall synonym list capped at platformMaxHeight fits below', () => {
			const res = computeProofreadingPopoverPosition({
				targetRect: { top: 200, bottom: 220, left: 50 },
				popoverWidth: 260,
				popoverHeight: 350,
				naturalHeight: 600, // 20 suggestions
				windowWidth: 1000,
				windowHeight: 800,
				platformMaxHeight: 350
			});

			// spaceBelow = (800 - 10) - (220 + 6) = 564px >= 350
			expect(res.placement).toBe('below');
			expect(res.top).toBe(226);
			expect(res.maxHeight).toBe(350);
			// 226 + 350 = 576 <= 790 (stays safely within viewport)
			expect(res.top + res.maxHeight).toBeLessThanOrEqual(800 - 10);
		});

		it('should flip above when capped desired height does not fit below but above has more space', () => {
			const res = computeProofreadingPopoverPosition({
				targetRect: { top: 550, bottom: 570, left: 50 },
				popoverWidth: 260,
				popoverHeight: 350,
				naturalHeight: 600,
				windowWidth: 1000,
				windowHeight: 800,
				platformMaxHeight: 350
			});

			// spaceBelow = 790 - 576 = 214px (< 350)
			// spaceAbove = 544 - 10 = 534px (> 214)
			expect(res.placement).toBe('above');
			expect(res.maxHeight).toBe(350);
			// actualHeight = 350, top = 550 - 6 - 350 = 194
			expect(res.top).toBe(194);
			expect(res.top).toBeGreaterThanOrEqual(10);
			expect(res.top + res.maxHeight).toBe(544); // 6px above target top 550
		});

		it('should choose the side with more space and constrain maxHeight strictly when neither side fits full platform height', () => {
			// Small window 400px high, target at top 240, bottom 260
			const res = computeProofreadingPopoverPosition({
				targetRect: { top: 240, bottom: 260, left: 50 },
				popoverWidth: 260,
				popoverHeight: 350,
				naturalHeight: 500,
				windowWidth: 800,
				windowHeight: 400,
				platformMaxHeight: 350
			});

			// spaceBelow = (400 - 10) - (260 + 6) = 124px
			// spaceAbove = (240 - 6) - 10 = 224px
			// spaceAbove (224) > spaceBelow (124) => choose above
			expect(res.placement).toBe('above');
			expect(res.maxHeight).toBe(224);
			// top = 240 - 6 - 224 = 10
			expect(res.top).toBe(10);
			expect(res.top).toBeGreaterThanOrEqual(10);
			expect(res.top + res.maxHeight).toBeLessThanOrEqual(400 - 10);
		});

		it('should choose below and constrain maxHeight when below has more space than above but cannot fit full platform height', () => {
			// Small window 400px high, target at top 140, bottom 160
			const res = computeProofreadingPopoverPosition({
				targetRect: { top: 140, bottom: 160, left: 50 },
				popoverWidth: 260,
				popoverHeight: 350,
				naturalHeight: 500,
				windowWidth: 800,
				windowHeight: 400,
				platformMaxHeight: 350
			});

			// spaceBelow = (400 - 10) - (160 + 6) = 224px
			// spaceAbove = (140 - 6) - 10 = 124px
			// spaceBelow (224) > spaceAbove (124) => choose below
			expect(res.placement).toBe('below');
			expect(res.maxHeight).toBe(224);
			expect(res.top).toBe(166);
			expect(res.top + res.maxHeight).toBe(390); // 400 - 10
			expect(res.top + res.maxHeight).toBeLessThanOrEqual(400 - 10);
		});

		it('should enforce phone platform max height of 240px and constrain properly', () => {
			// Phone screen 600px high, platformMaxHeight = 240
			const res = computeProofreadingPopoverPosition({
				targetRect: { top: 100, bottom: 120, left: 30 },
				popoverWidth: 240,
				popoverHeight: 240,
				naturalHeight: 500,
				windowWidth: 360,
				windowHeight: 600,
				platformMaxHeight: 240
			});

			expect(res.placement).toBe('below');
			expect(res.top).toBe(126);
			expect(res.maxHeight).toBe(240);
			expect(res.top + res.maxHeight).toBeLessThanOrEqual(600 - 10);
		});

		it('should maintain horizontal bounds within viewport padding', () => {
			// Popover overflowing on right
			const resRight = computeProofreadingPopoverPosition({
				targetRect: { top: 100, bottom: 120, left: 900 },
				popoverWidth: 260,
				popoverHeight: 120,
				naturalHeight: 120,
				windowWidth: 1000,
				windowHeight: 800,
				platformMaxHeight: 350
			});
			// 1000 - 260 - 10 = 730
			expect(resRight.left).toBe(730);

			// Popover overflowing on left
			const resLeft = computeProofreadingPopoverPosition({
				targetRect: { top: 100, bottom: 120, left: -20 },
				popoverWidth: 260,
				popoverHeight: 120,
				naturalHeight: 120,
				windowWidth: 1000,
				windowHeight: 800,
				platformMaxHeight: 350
			});
			expect(resLeft.left).toBe(10);
		});
	});

	describe('ProofreadingPopover lifecycle', () => {
		const loadedMap = new WeakMap<object, boolean>();
		const origLoad = (Component.prototype as { load?: () => void }).load;
		const origUnload = (Component.prototype as { unload?: () => void }).unload;
		const origOnunload = (Component.prototype as { onunload?: () => void }).onunload;

		beforeEach(() => {
			const proto = Component.prototype as { load?: () => void; unload?: () => void; onunload?: () => void };
			proto.load = function () {
				loadedMap.set(this, true);
			};
			proto.unload = function () {
				if (!loadedMap.get(this)) return;
				loadedMap.set(this, false);
				this.onunload?.();
			};
			if (!proto.onunload) {
				proto.onunload = function () {};
			}
		});

		afterEach(() => {
			const proto = Component.prototype as { load?: () => void; unload?: () => void; onunload?: () => void };
			proto.load = origLoad;
			proto.unload = origUnload;
			proto.onunload = origOnunload;
		});

		function createPopoverHost() {
			const { document: ownerDocument, body } = createMockDom();
			let nextRafId = 1;
			const activeRafs = new Map<number, FrameRequestCallback>();

			const ownerWindow = {
				innerWidth: 1000,
				innerHeight: 800,
				setTimeout: (fn: () => void, ms?: number) => globalThis.setTimeout(fn, ms) as unknown as number,
				clearTimeout: (id: number) => globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
				requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
					const id = nextRafId++;
					activeRafs.set(id, cb);
					return id;
				}),
				cancelAnimationFrame: vi.fn((id: number) => {
					activeRafs.delete(id);
				})
			} as unknown as Window;

			ownerDocument.defaultView = ownerWindow;
			body.classList = { contains: vi.fn(() => false) };
			const hoveredEls = new Set<unknown>();
			const origCreateDiv = body.createDiv.bind(body);
			const createDivSpy = vi.fn((opts?: string | { cls?: string; text?: string }) => {
				const child = origCreateDiv(opts);
				child.matches = (sel: string) => sel === ':hover' ? hoveredEls.has(child) : false;
				return child;
			});
			body.createDiv = createDivSpy;

			const targetEl = origCreateDiv({ cls: 'wn-proofreading-mark' });
			targetEl.matches = (sel: string) => sel === ':hover' ? hoveredEls.has(targetEl) : false;
			hoveredEls.add(targetEl);
			vi.spyOn(targetEl, 'removeEventListener');

			const flushRafFrames = (count: number) => {
				for (let i = 0; i < count; i++) {
					const entries = Array.from(activeRafs.entries());
					if (entries.length === 0) break;
					for (const [id, cb] of entries) {
						activeRafs.delete(id);
						cb(performance.now());
					}
				}
			};

			const diag: ProofreadingDiagnostic = {
				from: 0,
				to: 2,
				type: 'wrong_word',
				severity: 'warning',
				confidence: 'high',
				original: 'ab',
				message: 'test message',
				suggestions: ['cd'],
				ruleId: 'r1',
				source: 'builtin'
			};
			const view = {
				state: { doc: { toString: () => 'ab', length: 2, sliceString: () => '' } },
				dispatch: vi.fn(),
				focus: vi.fn()
			} as unknown as EditorView;
			const plugin = {} as unknown as WebNovelAssistantPlugin;

			return {
				ownerWindow,
				ownerDocument: ownerDocument as unknown as Document & { dispatchEvent: (type: string, evt?: unknown) => void },
				body,
				createDivSpy,
				targetEl: targetEl as unknown as HTMLElement & { isConnected: boolean; dispatchEvent: (type: string, evt?: unknown) => void },
				hoveredEls,
				activeRafs,
				flushRafFrames,
				diag,
				view,
				plugin
			};
		}

		it('ends lifecycle, disconnects ancestor observer/listeners without RAF polling, and fires onHide once on pre-show mouseleave', () => {
			vi.useFakeTimers();
			try {
				const host = createPopoverHost();
				const observe = vi.fn();
				const disconnect = vi.fn();
				let observerCallback: MutationCallback | null = null;
				Object.assign(host.ownerWindow, {
					MutationObserver: class {
						constructor(cb: MutationCallback) { observerCallback = cb; }
						observe = observe;
						disconnect = disconnect;
					}
				});
				const onHide = vi.fn();
				new ProofreadingPopover(host.targetEl, host.diag, host.view, host.plugin, false, onHide);

				expect(host.activeRafs.size).toBe(0);
				expect(host.ownerWindow.requestAnimationFrame).not.toHaveBeenCalled();
				expect(observe).toHaveBeenCalled();
				expect(observerCallback).not.toBeNull();
				host.hoveredEls.delete(host.targetEl);
				host.targetEl.dispatchEvent('mouseleave');

				expect(disconnect).toHaveBeenCalledTimes(1);
				expect(host.createDivSpy).not.toHaveBeenCalled();
				expect(host.targetEl.removeEventListener).toHaveBeenCalledWith('mouseleave', expect.any(Function));
				expect(host.targetEl.removeEventListener).toHaveBeenCalledWith('mouseenter', expect.any(Function));
				expect(onHide).toHaveBeenCalledTimes(1);

				vi.advanceTimersByTime(500);
				expect(host.createDivSpy).not.toHaveBeenCalled();
				expect(onHide).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		});

		it('auto-hides when ancestor MutationObserver detects target detachment', () => {
			vi.useFakeTimers();
			try {
				const host = createPopoverHost();
				const observe = vi.fn();
				const disconnect = vi.fn();
				let observerCallback: MutationCallback | undefined;
				Object.assign(host.ownerWindow, {
					MutationObserver: class {
						constructor(cb: MutationCallback) { observerCallback = cb; }
						observe = observe;
						disconnect = disconnect;
					}
				});
				const onHide = vi.fn();
				new ProofreadingPopover(host.targetEl, host.diag, host.view, host.plugin, true, onHide);
				expect(host.createDivSpy).toHaveBeenCalledTimes(1);

				host.targetEl.isConnected = false;
				const triggerObserver = observerCallback as MutationCallback | undefined;
				triggerObserver?.([{ removedNodes: [host.targetEl] } as unknown as MutationRecord], {} as MutationObserver);

				expect(disconnect).toHaveBeenCalledTimes(1);
				expect(onHide).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		});

		it('ends lifecycle and fires onHide once when show timer fires on unhovered or detached target', () => {
			vi.useFakeTimers();
			try {
				const host1 = createPopoverHost();
				const onHide1 = vi.fn();
				new ProofreadingPopover(host1.targetEl, host1.diag, host1.view, host1.plugin, false, onHide1);
				host1.hoveredEls.delete(host1.targetEl);
				vi.advanceTimersByTime(300);

				expect(host1.activeRafs.size).toBe(0);
				expect(host1.createDivSpy).not.toHaveBeenCalled();
				expect(onHide1).toHaveBeenCalledTimes(1);

				const host2 = createPopoverHost();
				const onHide2 = vi.fn();
				new ProofreadingPopover(host2.targetEl, host2.diag, host2.view, host2.plugin, false, onHide2);
				host2.targetEl.isConnected = false;
				vi.advanceTimersByTime(300);

				expect(host2.activeRafs.size).toBe(0);
				expect(host2.createDivSpy).not.toHaveBeenCalled();
				expect(onHide2).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		});

		it('closes visible proofreading only when a reference card appears in the same window', () => {
			vi.useFakeTimers();
			class ReferencePopover extends ChapterReferencePopover {
				override registerDomEvent(): void {}
			}
			const host = createPopoverHost();
			const otherHost = createPopoverHost();
			const onHide = vi.fn();
			const onHideOther = vi.fn();
			Object.assign(host.ownerWindow, { MutationObserver: class { observe(): void {} disconnect(): void {} } });
			const anchor = host.body.createDiv({ cls: 'wn-reference-match' });
			host.hoveredEls.add(anchor);
			const proof = new ProofreadingPopover(host.targetEl, host.diag, host.view, host.plugin, true, onHide);
			const otherProof = new ProofreadingPopover(otherHost.targetEl, otherHost.diag, otherHost.view, otherHost.plugin, true, onHideOther);
			const reference = new ReferencePopover(anchor as unknown as HTMLElement, [], {} as App);
			try {
				vi.advanceTimersByTime(999);
				expect(onHide).not.toHaveBeenCalled();
				vi.advanceTimersByTime(1);
				expect(host.body.querySelector('.wn-reference-popover')).not.toBeNull();
				expect(onHide).toHaveBeenCalledOnce();
				expect(onHideOther).not.toHaveBeenCalled();
			} finally {
				reference.hide();
				proof.hide();
				otherProof.hide();
				vi.useRealTimers();
			}
		});

		it('preserves shown hover grace, immediate click dismissal, and per-document isolation', () => {
			vi.useFakeTimers();
			try {
				const host1 = createPopoverHost();
				const onHide1 = vi.fn();

				new ProofreadingPopover(host1.targetEl, host1.diag, host1.view, host1.plugin, false, onHide1);
				vi.advanceTimersByTime(300);
				expect(host1.createDivSpy).toHaveBeenCalledTimes(1);
				const popover1 = host1.body.children.find(c => c.className.includes('wn-proofreading-popover'))!;
				expect(popover1).toBeDefined();

				// Mouse leaves target, enters popover within 200ms grace -> stays open
				host1.hoveredEls.delete(host1.targetEl);
				host1.targetEl.dispatchEvent('mouseleave');
				vi.advanceTimersByTime(100);
				host1.hoveredEls.add(popover1);
				popover1.dispatchEvent('mouseenter');
				vi.advanceTimersByTime(200);
				expect(onHide1).not.toHaveBeenCalled();

				// Separate document popover does not close host1
				const host2 = createPopoverHost();
				const onHide2 = vi.fn();
				new ProofreadingPopover(host2.targetEl, host2.diag, host2.view, host2.plugin, true, onHide2);
				expect(onHide1).not.toHaveBeenCalled();

				// Immediate popover closes on outside global click
				vi.advanceTimersByTime(0);
				host2.ownerDocument.dispatchEvent('click', { target: host2.body });
				expect(onHide2).toHaveBeenCalledTimes(1);
				expect(host2.activeRafs.size).toBe(0);

				// Leaving popover on host1 closes after 200ms
				host1.hoveredEls.delete(popover1);
				popover1.dispatchEvent('mouseleave');
				vi.advanceTimersByTime(200);
				expect(onHide1).toHaveBeenCalledTimes(1);
				expect(host1.activeRafs.size).toBe(0);
			} finally {
				vi.useRealTimers();
			}
		});
	});
});
