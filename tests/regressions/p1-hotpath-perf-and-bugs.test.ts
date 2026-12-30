import { describe, it, expect, vi, afterEach } from 'vitest';
import { ACMatcher, resolveOverlaps } from '../../src/services/proofreading/AhoCorasick';
import { extractMarkdownExclusions } from '../../src/services/proofreading/MarkdownExclusion';
import { DeDiDeScanner } from '../../src/services/proofreading/DeDiDeRule';
import { PunctuationScanner } from '../../src/services/proofreading/PunctuationRule';
import { ForceLayoutEngine } from '../../src/services/ForceLayoutEngine';
import type { ProofreadingDiagnostic } from '../../src/types/proofreading';

describe('Batch 3a Hot-Path Performance & Correctness Regressions', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('AhoCorasick UTF-16 indexing & O(K log K) overlap resolution', () => {
		it('matches supplementary Unicode / CJK Extension-B characters with exact UTF-16 offsets', () => {
			const matcher = new ACMatcher();
			const rareWord = '𠀀测试';
			matcher.insert(rareWord, 'user_wrong', 'r1', { word: rareWord, suggestion: '正确' } as never);
			matcher.build();

			const text = `前导${rareWord}结尾`;
			const matches = matcher.match(text, []);
			expect(matches).toHaveLength(1);
			expect(matches[0].original).toBe(rareWord);
			expect(text.slice(matches[0].from, matches[0].to)).toBe(rareWord);
		});

		it('resolves 250 overlapping diagnostics deterministically without overlaps', () => {
			const diagnostics: ProofreadingDiagnostic[] = [];
			for (let i = 0; i < 250; i++) {
				diagnostics.push({
					ruleId: `r-${i}`,
					type: 'wrong_word',
					source: i % 2 === 0 ? 'user_wrong' : 'builtin',
					from: i * 2,
					to: i * 2 + (i % 5 === 0 ? 6 : 3),
					original: 'x'.repeat(i % 5 === 0 ? 6 : 3),
					suggestions: [`s-${i}`],
					message: `m-${i}`,
					severity: 'warning',
					confidence: 'high',
				});
			}

			const resolved = resolveOverlaps(diagnostics);
			expect(resolved.length).toBeGreaterThan(0);
			for (let i = 1; i < resolved.length; i++) {
				expect(resolved[i].from).toBeGreaterThanOrEqual(resolved[i - 1].to);
			}
		});
	});

	describe('MarkdownExclusion unanchored tilde fix & fast-path', () => {
		it('does NOT swallow Chinese dialogue containing inline ~~~ tildes as a fenced code block', () => {
			const dialogue = '“别走嘛~~~”\n她拉住衣袖说。\n“快回来~~~”';
			expect(extractMarkdownExclusions(dialogue)).toEqual([]);
		});

		it('still excludes line-start fenced ~~~ and ``` code blocks', () => {
			const text = '正文开头。\n~~~\nconst a = 1;\n~~~\n正文结尾。';
			const exclusions = extractMarkdownExclusions(text);
			expect(exclusions).toHaveLength(1);
			const excluded = text.slice(exclusions[0][0], exclusions[0][1]);
			expect(excluded).toContain('const a = 1;');
			expect(excluded).not.toContain('正文开头');
			expect(excluded).not.toContain('正文结尾');
		});
	});

	describe('DeDiDeScanner & PunctuationScanner repeated-call correctness', () => {
		it('skips cleanly when no 的/地/得 present and finds errors consistently across repeated scans', () => {
			const scanner = new DeDiDeScanner({
				schemaVersion: 1,
				dictionaryVersion: 'test',
				updatedAt: '2026-12-28',
				license: 'MIT',
				adverbialModifiers: ['慢慢'],
				actionVerbs: ['走'],
				actionNominalFollowers: [],
				degreePredicates: [],
				degreeComplementPrefixes: [],
				degreeComplementAdjectives: [],
				degreeComplementPhrases: [],
				comparativeAdjectives: [],
				comparativeWords: [],
				nounLookaheadExclusions: [],
				attributiveAdjectives: [],
				attributiveNouns: [],
			});

			expect(scanner.scan('今天天气真不错，阳光洒在窗台上。', [])).toEqual([]);
			const first = scanner.scan('他慢慢的走过去。', []);
			const second = scanner.scan('她慢慢的走回来。', []);
			expect(first).toHaveLength(1);
			expect(first[0].suggestions[0]).toBe('慢慢地走');
			expect(second).toHaveLength(1);
			expect(second[0].suggestions[0]).toBe('慢慢地走');
		});

		it('protects URLs and emails reliably across repeated multiline scans', () => {
			const scanner = new PunctuationScanner();
			const sample = [
				'访问 https://example.com/a,b 查看详情。',
				'联系 user@example.com 获取支持。',
				'再次访问 https://test.org/c,d 确认。',
			].join('\n');

			const first = scanner.scan(sample, []);
			const second = scanner.scan(sample, []);
			expect(first).toEqual(second);
		});
	});

	describe('ForceLayoutEngine.resize()', () => {
		it('updates gravityX and gravityY forces alongside center force on resize', () => {
			const engine = new ForceLayoutEngine(
				[{ id: 'a', isProtagonist: false, x: 10, y: 10, vx: 0, vy: 0, pinned: false }],
				[],
				400,
				300
			);

			engine.resize(1200, 900);

			const sim = (engine as unknown as {
				simulation: {
					force: (name: string) => {
						x: () => number | ((d: unknown) => number);
						y: () => number | ((d: unknown) => number);
					} | undefined;
				};
			}).simulation;

			const gx = sim.force('gravityX')?.x();
			const gy = sim.force('gravityY')?.y();
			expect(sim.force('center')?.x()).toBe(600);
			expect(sim.force('center')?.y()).toBe(450);
			expect(typeof gx === 'function' ? gx({}) : gx).toBe(600);
			expect(typeof gy === 'function' ? gy({}) : gy).toBe(450);
		});
	});
});
