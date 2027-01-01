import { t } from '../i18n';
import type {
	ForeshadowingEntry,
	ParsedForeshadowingEntry,
	ForeshadowingRecoveryLog,
	ForeshadowingExpectedRecovery
} from '../types/foreshadowing';
import { ForeshadowingStatus } from '../types/foreshadowing';
import { escapeRegex } from './validation';
import { FORESHADOWING_STATUS_MAP, getForeshadowingLabel, getForeshadowingStatusText } from '../i18n/data-keys';

export interface ParsedForeshadowingEntrySpan {
	entry: ParsedForeshadowingEntry;
	startPos: number;
	endPos: number;
}

export class ForeshadowingParser {
	/**
	 * 格式化预计回收位置的用户可读文本（同时用于 Markdown 写入与 UI 徽章）
	 */
	static formatExpectedRecoveryText(expected?: ForeshadowingExpectedRecovery): string {
		if (!expected) return '';
		switch (expected.kind) {
			case 'chapter':
				return expected.startChapter !== undefined
					? t('foreshadowing.expected-chapter-fmt', { chapter: expected.startChapter })
					: '';
			case 'chapter-range':
				return expected.startChapter !== undefined && expected.endChapter !== undefined
					? t('foreshadowing.expected-chapter-range-fmt', {
						start: expected.startChapter,
						end: expected.endChapter
					})
					: '';
			case 'timeline-node':
				return expected.startNode?.trim() || '';
			case 'timeline-range': {
				const start = expected.startNode?.trim() || '';
				const end = expected.endNode?.trim() || '';
				if (start && end) return `${start} ~ ${end}`;
				return start || end;
			}
			default:
				return '';
		}
	}

	/**
	 * 序列化预计回收行（人类可读文本 + 结构化 HTML 注释锚点）
	 */
	private static formatExpectedRecoveryLine(expected?: ForeshadowingExpectedRecovery): string | null {
		if (!expected) return null;
		const displayText = this.formatExpectedRecoveryText(expected);
		if (!displayText) return null;

		let marker = '';
		if (expected.kind === 'chapter' && expected.startChapter !== undefined) {
			marker = `chapter:${expected.startChapter}`;
		} else if (expected.kind === 'chapter-range' && expected.startChapter !== undefined && expected.endChapter !== undefined) {
			marker = `chapter-range:${expected.startChapter}-${expected.endChapter}`;
		} else if (expected.kind === 'timeline-node') {
			marker = expected.startNodeId
				? `timeline-node:${expected.startNodeId}`
				: 'timeline-node:';
		} else if (expected.kind === 'timeline-range') {
			marker = `timeline-range:${expected.startNodeId || ''}..${expected.endNodeId || ''}`;
		}

		const suffix = marker ? ` <!-- wn-expected-recovery: ${marker} -->` : '';
		return `**${getForeshadowingLabel('expectedRecovery')}**：${displayText}${suffix}`;
	}

	/**
	 * 解析预计回收行
	 */
	static parseExpectedRecoveryValue(rawValue: string): ForeshadowingExpectedRecovery | undefined {
		const trimmed = rawValue.trim();
		if (!trimmed) return undefined;

		const markerMatch = trimmed.match(/<!--\s*wn-expected-recovery:\s*([^\s>]+)\s*-->/);
		const cleanText = trimmed.replace(/<!--\s*wn-expected-recovery:[\s\S]*?-->/g, '').trim();

		if (markerMatch) {
			const spec = markerMatch[1].trim();
			const colonIdx = spec.indexOf(':');
			const kind = colonIdx >= 0 ? spec.slice(0, colonIdx) : spec;
			const payload = colonIdx >= 0 ? spec.slice(colonIdx + 1) : '';

			if (kind === 'chapter') {
				const num = Number(payload);
				if (Number.isFinite(num) && num > 0) {
					return { kind: 'chapter', startChapter: num };
				}
			} else if (kind === 'chapter-range') {
				const rangeMatch = payload.match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/);
				if (rangeMatch) {
					const start = Number(rangeMatch[1]);
					const end = Number(rangeMatch[2]);
					if (Number.isFinite(start) && Number.isFinite(end) && start > 0 && end > 0) {
						return {
							kind: 'chapter-range',
							startChapter: Math.min(start, end),
							endChapter: Math.max(start, end)
						};
					}
				}
			} else if (kind === 'timeline-node') {
				const startNodeId = payload.trim() || undefined;
				if (cleanText || startNodeId) {
					return {
						kind: 'timeline-node',
						startNode: cleanText || undefined,
						startNodeId
					};
				}
			} else if (kind === 'timeline-range') {
				const [startIdRaw = '', endIdRaw = ''] = payload.split('..');
				const rangeParts = cleanText.split(/\s*[~～—–]\s*/);
				const startNode = rangeParts[0]?.trim() || undefined;
				const endNode = rangeParts.slice(1).join(' ~ ').trim() || undefined;
				const startNodeId = startIdRaw.trim() || undefined;
				const endNodeId = endIdRaw.trim() || undefined;
				if (startNode || endNode || startNodeId || endNodeId) {
					return {
						kind: 'timeline-range',
						startNode,
						startNodeId,
						endNode,
						endNodeId
					};
				}
			}
		}

		// 手动编辑无注释时的智能回退解析
		const chRangeMatch = cleanText.match(/^(?:第\s*|Ch\.?\s*)?(\d+(?:\.\d+)?)\s*(?:[~～\-–—]|到|至)\s*(?:第\s*|Ch\.?\s*)?(\d+(?:\.\d+)?)\s*(?:章|話|话)?$/i);
		if (chRangeMatch) {
			const start = Number(chRangeMatch[1]);
			const end = Number(chRangeMatch[2]);
			if (Number.isFinite(start) && Number.isFinite(end) && start > 0 && end > 0) {
				return {
					kind: 'chapter-range',
					startChapter: Math.min(start, end),
					endChapter: Math.max(start, end)
				};
			}
		}

		const chSingleMatch = cleanText.match(/^(?:第\s*|Ch\.?\s*)?(\d+(?:\.\d+)?)\s*(?:章|話|话)?$/i);
		if (chSingleMatch) {
			const num = Number(chSingleMatch[1]);
			if (Number.isFinite(num) && num > 0) {
				return { kind: 'chapter', startChapter: num };
			}
		}

		const tlRangeParts = cleanText.split(/\s*[~～]\s*/);
		if (tlRangeParts.length === 2 && tlRangeParts[0].trim() && tlRangeParts[1].trim()) {
			return {
				kind: 'timeline-range',
				startNode: tlRangeParts[0].trim(),
				endNode: tlRangeParts[1].trim()
			};
		}

		if (cleanText) {
			return {
				kind: 'timeline-node',
				startNode: cleanText
			};
		}

		return undefined;
	}

	private static formatEntryWithQuotes(
		entry: Pick<
			ForeshadowingEntry,
			'description' | 'important' | 'tags' | 'status' | 'createdAt' | 'expectedRecovery' | 'recoveryLogs' | 'recoveryFiles' | 'recoveredAts' | 'recoveryFile' | 'recoveredAt'
		>,
		quoteBlocks: Array<{ sourceFile: string; timeSuffix: string; text: string }>
	): string {
		const lines: string[] = [];

		// 标题行
		lines.push(`## ${entry.description}`);
		if (entry.important) {
			lines.push('<!-- wn-important -->');
		}

		const validQuoteBlocks = quoteBlocks.filter(b => b.sourceFile.trim() || b.text.trim());
		if (validQuoteBlocks.length === 0 && entry.createdAt) {
			lines.push(`<!-- wn-created: ${entry.createdAt} -->`);
		}
		lines.push('');

		// 引用块（处理多行内容；规划伏笔无正文引用时不输出空引用块）
		for (const block of validQuoteBlocks) {
			lines.push(`> [[${block.sourceFile}]]${block.timeSuffix}`);
			for (const line of block.text.split('\n')) {
				lines.push(`> ${line}`);
			}
			lines.push('');
		}

		// 标签（有标签才显示，使用行内代码胶囊格式，避免污染 Obsidian 原生标签库）
		const formattedTags = this.formatTagTokens(entry.tags);
		if (formattedTags) {
			lines.push(`**${getForeshadowingLabel('tags')}**：${formattedTags}`);
			lines.push('');
		}

		// 状态
		lines.push(`**${getForeshadowingLabel('status')}**：${getForeshadowingStatusText(entry.status)}`);

		// 预计回收（可选）
		const expectedLine = this.formatExpectedRecoveryLine(entry.expectedRecovery);
		if (expectedLine) {
			lines.push('');
			lines.push(expectedLine);
		}

		// 回收信息（已回收或阶段回收中时显示）
		if (entry.status === ForeshadowingStatus.Recovered || entry.status === ForeshadowingStatus.PartiallyRecovered) {
			// 优先使用新格式（阶段日志）
			if (entry.recoveryLogs && entry.recoveryLogs.length > 0) {
				lines.push('');
				lines.push(`**${getForeshadowingLabel('recoveredAt')}**：`);
				entry.recoveryLogs.forEach((log) => {
					const tag = log.stageType === 'stage' ? t('common.tag-stage-log') : t('common.tag-final-log');
					const timeStr = log.time ? ` - ${log.time}` : '';
					const noteStr = log.note ? `：${log.note}` : '';
					lines.push(`- ${tag} [[${log.file}]]${timeStr}${noteStr}`);
					if (log.quote) {
						for (const ql of log.quote.split('\n')) {
							lines.push(`  > ${ql}`);
						}
					}
				});
			}
			// 其次使用旧版多章节列表格式
			else if (entry.recoveryFiles && entry.recoveryFiles.length > 0) {
				lines.push('');
				lines.push(`**${getForeshadowingLabel('recoveredAt')}**：`);
				entry.recoveryFiles.forEach((file, index) => {
					const time = entry.recoveredAts && entry.recoveredAts[index] ? ` - ${entry.recoveredAts[index]}` : '';
					lines.push(`- [[${file}]]${time}`);
				});
			}
			// 向后兼容：如果只有旧格式（单章节）
			else if (entry.recoveryFile) {
				const recoveryTimestamp = entry.recoveredAt ? ` - ${entry.recoveredAt}` : '';
				lines.push('');
				lines.push(`**${getForeshadowingLabel('recoveredAt')}**：[[${entry.recoveryFile}]]${recoveryTimestamp}`);
			}
		}

		lines.push('');
		lines.push('---');
		lines.push('');

		return lines.join('\n');
	}

	/**
	 * 将伏笔条目格式化为 Markdown 字符串
	 */
	static formatEntry(entry: ForeshadowingEntry): string {
		const quoteBlocks = (entry.sourceFile.trim() || entry.content.trim())
			? [{
				sourceFile: entry.sourceFile,
				timeSuffix: entry.createdAt ? ` - ${entry.createdAt}` : '',
				text: entry.content
			}]
			: [];
		return this.formatEntryWithQuotes(entry, quoteBlocks);
	}

	/**
	 * 将已解析的多引用伏笔条目 (ParsedForeshadowingEntry) 格式化为 Markdown 字符串
	 */
	static formatParsedEntry(entry: ParsedForeshadowingEntry): string {
		return this.formatEntryWithQuotes(
			entry,
			entry.contents.map(c => ({
				sourceFile: c.source || entry.sourceFile,
				timeSuffix: c.time ? ` - ${c.time}` : (entry.createdAt ? ` - ${entry.createdAt}` : ''),
				text: c.text
			}))
		);
	}

	/**
	 * 在现有条目中查找相同说明的条目，返回其位置信息
	 * 用于判断是否需要合并
	 */
	static findEntryByDescription(content: string, description: string): {
		found: boolean;
		startPos: number; // 整个条目块的起始位置
		endPos: number;   // 整个条目块的结束位置
		matchedText: string; // 匹配到的旧格式条目的原始内容，供解析后合并
	} {
		// 先尝试匹配新格式的标题行: ## 说明
		// 正则意图：精确匹配开头的二级标题行，提取伏笔描述文本，如 "## 宝库钥匙下落"
		const newTitlePattern = new RegExp(`^## \\s*${escapeRegex(description)}\\s*$`, 'm');
		let match = newTitlePattern.exec(content);
		
		let isNewFormat = true;
		
		// 如果没找到，退化到旧格式：寻找 **说明**：说明
		// 正则意图：多语言兼容匹配旧版说明加粗字段，如 "**说明**：宝库钥匙下落"
		if (!match) {
			const oldDescPattern = new RegExp(`\\*\\*(?:说明|說明|説明|Description|${escapeRegex(t('foreshadowing.description'))})\\*\\*[：:]\\s*${escapeRegex(description)}\\s*$`, 'm');
			match = oldDescPattern.exec(content);
			isNewFormat = false;
		}
		
		if (!match) return { found: false, startPos: -1, endPos: -1, matchedText: '' };

		let startPos = -1;
		if (isNewFormat) {
			startPos = match.index; // 新格式匹配的就是标题行
		} else {
			// 旧格式匹配的是说明行，需要向上找标题行 ## [[...]]
			// 正则意图：向上查找匹配旧格式带有 Obsidian 内部链接的标题行，如 "## [[第1章]]"
			const beforeMatch = content.slice(0, match.index);
			const titleMatch = [...beforeMatch.matchAll(/^## \[\[.+?\]\]/gm)].pop();
			if (titleMatch && titleMatch.index !== undefined) {
				startPos = titleMatch.index;
			}
		}
		
		if (startPos === -1) return { found: false, startPos: -1, endPos: -1, matchedText: '' };
		
		// 向下找下一个条目(## )或文件末尾，或者当前条目的 ---
		const afterStart = content.slice(startPos);
		const endMatch = afterStart.match(/\r?\n---[ \t]*(?:\r?\n|$)/);
		let endPos = -1;
		if (endMatch && endMatch.index !== undefined) {
			endPos = startPos + endMatch.index + endMatch[0].length;
		} else {
			const nextTitleMatch = afterStart.slice(3).match(/^## /m);
			if (nextTitleMatch && nextTitleMatch.index !== undefined) {
				endPos = startPos + 3 + nextTitleMatch.index;
			} else {
				endPos = content.length;
			}
		}
		
		const matchedText = content.slice(startPos, endPos);

		return { found: true, startPos, endPos, matchedText };
	}

	/**
	 * 仅更新单个伏笔块的重要标记，保留原有格式与无关元数据/Markdown。
	 */
	static patchBlockImportance(blockText: string, important: boolean): string {
		const hasMarker = /<!--\s*wn-important\s*-->/.test(blockText);
		if (important) {
			if (hasMarker) return blockText;
			const eol = blockText.includes('\r\n') ? '\r\n' : '\n';
			const firstNewline = blockText.indexOf('\n');
			if (firstNewline === -1) {
				return `${blockText}${eol}<!-- wn-important -->`;
			}
			const headingEnd = firstNewline > 0 && blockText[firstNewline - 1] === '\r' ? firstNewline - 1 : firstNewline;
			return `${blockText.slice(0, headingEnd)}${eol}<!-- wn-important -->${blockText.slice(headingEnd)}`;
		}
		if (!hasMarker) return blockText;
		let next = blockText
			.replace(/^[ \t]*<!--\s*wn-important\s*-->[ \t]*\r?\n/gm, '')
			.replace(/\r?\n[ \t]*<!--\s*wn-important\s*-->[ \t]*$/g, '');
		next = next.replace(/([ \t]*)<!--\s*wn-important\s*-->([ \t]*)/g, (_match, before: string, after: string) =>
			before && after ? ' ' : ''
		);
		return next;
	}

	static matchesRawBlockIgnoringImportance(candidateRaw: string, expectedRaw: string): boolean {
		return ForeshadowingParser.patchBlockImportance(candidateRaw.trim(), false).replace(/\r\n/g, '\n').trim() ===
			ForeshadowingParser.patchBlockImportance(expectedRaw.trim(), false).replace(/\r\n/g, '\n').trim();
	}

	/**
	 * 解析伏笔文件内容为带原文偏移范围的结构化数据
	 */
	static parseEntriesWithSpans(content: string): ParsedForeshadowingEntrySpan[] {
		const spans: ParsedForeshadowingEntrySpan[] = [];

		// 按 --- 分割条目并保留精确块位置
		const segments: Array<{ start: number; end: number }> = [];
		const separatorRegex = /\r?\n---[ \t]*(?:\r?\n|$)/g;
		let lastIndex = 0;
		let sepMatch: RegExpExecArray | null;
		while ((sepMatch = separatorRegex.exec(content)) !== null) {
			segments.push({ start: lastIndex, end: sepMatch.index });
			lastIndex = sepMatch.index + sepMatch[0].length;
		}
		if (lastIndex <= content.length) {
			segments.push({ start: lastIndex, end: content.length });
		}

		const descRegex = new RegExp(`\\*\\*(?:说明|說明|説明|Description|${escapeRegex(t('foreshadowing.description'))})\\*\\*[：:](.+)`);
		const tagsRegex = new RegExp(`\\*\\*(?:标签|標籤|タグ|Tags|${escapeRegex(t('foreshadowing.tags'))})\\*\\*[：:](.+)`);
		const statusRegex = new RegExp(`\\*\\*(?:状态|狀態|ステータス|Status|${escapeRegex(t('foreshadowing.status'))})\\*\\*[：:](.+)`);
		const expectedRecoveryRegex = /\*\*(?:预计回收|預計回收|回収予定|Planned Recovery|Planned Resolution)\*\*[：:](.+)/;
		const recoveredLabel = escapeRegex(t('foreshadowing.recovered-at'));
		const recoveryListRegex = new RegExp(`\\*\\*(?:回收于|回收於|回收记录|回收記錄|回収章|Recovered at|Resolved in|${recoveredLabel})\\*\\*[：:]\\r?\\n([\\s\\S]*?)(?=\\r?\\n\\*\\*|\\r?\\n---|\\r?\\n## |$)`);
		const singleRecoveryRegex = new RegExp(`\\*\\*(?:回收于|回收於|回収章|Recovered at|Resolved in|${recoveredLabel})\\*\\*[：:]\\s*\\[\\[(.+?)\\]\\](?:\\s*-\\s*(.+))?`);

		for (const segment of segments) {
			let blockStart = segment.start;
			let blockEnd = segment.end;
			while (blockStart < blockEnd && /\s/.test(content[blockStart])) blockStart++;
			while (blockEnd > blockStart && /\s/.test(content[blockEnd - 1])) blockEnd--;
			if (blockStart >= blockEnd) continue;

			const trimmed = content.slice(blockStart, blockEnd);
			if (!trimmed || !trimmed.startsWith('## ')) continue;

			// 解析标题行
			const titleMatch = trimmed.match(/^## ([^\r\n]*)/);
			if (!titleMatch) continue;
			
			const titleText = titleMatch[1].trim();
			let sourceFile = '';
			let createdAt = '';
			let parsedTitleDescription = '';
			
			if (titleText.startsWith('[[')) {
				// 旧格式匹配
				// Group 1: 来源文件路径 (如 "第1章 初入江湖")
				// Group 2: 可选的创建时间戳 (如 "2026-08-08 12:00")
				const oldMatch = titleText.match(/^\[\[(.+?)\]\](?:\s*-\s*(.+))?$/);
				if (oldMatch) {
					sourceFile = oldMatch[1];
					createdAt = oldMatch[2]?.trim() || '';
				}
			} else {
				// 新格式
				parsedTitleDescription = titleText;
			}

			// 解析所有引用块（支持多条）
			const contents: { source: string; time: string; text: string }[] = [];
			const lines = trimmed.split(/\r?\n/);
			let i = 0;

			// 跳过标题行
			while (i < lines.length && lines[i].startsWith('## ')) i++;

			// 收集引用块
			while (i < lines.length) {
				const line = lines[i];
				if (line.startsWith('> ')) {
					// 检查上一行是否是来源标注（> [[文件]] - 时间）
					let source = '';
					let time = '';
					const quoteLines: string[] = [];

					// 第一行可能是来源标注
					const sourceLine = line.replace(/^> /, '');
					const sourceMatch = sourceLine.match(/^\[\[(.+?)\]\](?:\s*-\s*(.+))?$/);
					if (sourceMatch) {
						source = sourceMatch[1];
						time = sourceMatch[2]?.trim() || '';
						i++;
						// 收集后续引用行
						while (i < lines.length && lines[i].startsWith('> ')) {
							quoteLines.push(lines[i].replace(/^> /, ''));
							i++;
						}
					} else {
						// 普通引用行（第一条，来源来自标题行）
						while (i < lines.length && lines[i].startsWith('> ')) {
							quoteLines.push(lines[i].replace(/^> /, ''));
							i++;
						}
					}

					if (quoteLines.length > 0) {
						if (!sourceFile && source) sourceFile = source;
						if (!createdAt && time) createdAt = time;
						contents.push({
							source: source || sourceFile,
							time: time || createdAt,
							text: quoteLines.join('\n')
						});
					}
				} else {
					i++;
				}
			}

			// 如果没有解析到引用，用第一个 > 行
			if (contents.length === 0) {
				const firstQuote = lines.find(l => l.startsWith('> '));
				if (firstQuote) {
					contents.push({ source: sourceFile, time: createdAt, text: firstQuote.replace(/^> /, '') });
				}
			}

			// 解析说明
			const descMatch = trimmed.match(descRegex);
			let description = descMatch ? descMatch[1].trim() : '';
			if (!description) description = parsedTitleDescription;

			// 解析标签
			const tagsMatch = trimmed.match(tagsRegex);
			const tags = tagsMatch
				? ForeshadowingParser.parseTagTokens(tagsMatch[1])
				: [];

			// 解析状态
			const statusMatch = trimmed.match(statusRegex);
			const rawStatusText = statusMatch ? statusMatch[1].trim() : '';
			let status = ForeshadowingStatus.Pending;
			if (rawStatusText) {
				const mapped = FORESHADOWING_STATUS_MAP[rawStatusText];
				if (mapped === 'planned') status = ForeshadowingStatus.Planned;
				else if (mapped === 'recovered') status = ForeshadowingStatus.Recovered;
				else if (mapped === 'partially_recovered') status = ForeshadowingStatus.PartiallyRecovered;
				else if (mapped === 'deprecated') status = ForeshadowingStatus.Deprecated;
			}

			// 解析规划创建时间（无正文引用时从注释读取）
			if (!createdAt) {
				const createdCommentMatch = trimmed.match(/<!--\s*wn-created:\s*([^-][^>]*?)\s*-->/);
				if (createdCommentMatch) {
					createdAt = createdCommentMatch[1].trim();
				}
			}

			// 解析预计回收位置
			const expectedMatch = trimmed.match(expectedRecoveryRegex);
			const expectedRecovery = expectedMatch
				? ForeshadowingParser.parseExpectedRecoveryValue(expectedMatch[1])
				: undefined;

			// 解析回收信息（支持阶段日志、多章节、单章节及关联原文 quote）
			const recoveryListMatch = trimmed.match(recoveryListRegex);
			let recoveryLogs: ForeshadowingRecoveryLog[] | undefined;
			let recoveryFiles: string[] | undefined;
			let recoveredAts: string[] | undefined;
			let recoveryFile: string | undefined;
			let recoveredAt: string | undefined;

			if (recoveryListMatch) {
				const textBlock = recoveryListMatch[1].trim();
				recoveryLogs = [];
				recoveryFiles = [];
				recoveredAts = [];

				const rawLines = textBlock.split(/\r?\n/);
				let currentLog: ForeshadowingRecoveryLog | null = null;
				const quoteBuffer: string[] = [];

				const flushLog = () => {
					if (currentLog) {
						if (quoteBuffer.length > 0) {
							currentLog.quote = quoteBuffer.join('\n').trim();
						}
						recoveryLogs!.push(currentLog);
						recoveryFiles!.push(currentLog.file);
						recoveredAts!.push(currentLog.time || '');
						currentLog = null;
						quoteBuffer.length = 0;
					}
				};

				for (const rawLine of rawLines) {
					const line = rawLine.trim();
					if (!line) continue;

					const stageMatch = line.match(/^- \[(阶段|階段|段階|终结|終結|收束|回收|回収|stage|final|resolved)\] \[\[(.+?)\]\](.*)$/i);
					if (stageMatch) {
						flushLog();
						const rawType = stageMatch[1].toLowerCase();
						const stageType = (rawType === 'stage' || rawType === '阶段' || rawType === '階段' || rawType === '段階') ? 'stage' : 'final';
						const file = stageMatch[2];
						let rest = stageMatch[3].trim();
						let time = '';
						let note = '';

						if (rest.startsWith('-')) {
							rest = rest.slice(1).trim();
						}

						if (rest) {
							const timeMatch = rest.match(/^(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)/);
							if (timeMatch) {
								time = timeMatch[1];
								const afterTime = rest.slice(time.length).trim();
								if (afterTime.startsWith('：') || afterTime.startsWith(':')) {
									note = afterTime.slice(1).trim();
								} else {
									note = afterTime;
								}
							} else {
								const colonIdx = rest.search(/[：:]/);
								if (colonIdx !== -1) {
									time = rest.slice(0, colonIdx).trim();
									note = rest.slice(colonIdx + 1).trim();
								} else {
									note = rest;
								}
							}
						}

						currentLog = { stageType, file, time, note: note || undefined };
					} else if (line.startsWith('>')) {
						if (currentLog) {
							const qText = line.replace(/^>\s?/, '');
							quoteBuffer.push(qText);
						}
					} else {
						const oldMatch = line.match(/^- \[\[(.+?)\]\](?:\s*-\s*(.+))?$/);
						if (oldMatch) {
							flushLog();
							const file = oldMatch[1];
							const time = oldMatch[2]?.trim() || '';
							currentLog = { stageType: 'final', file, time };
						}
					}
				}
				flushLog();
			} else {
				// 旧格式（单章节）：**回收于**：[[章节]] - 时间
				const singleRecoveryMatch = trimmed.match(singleRecoveryRegex);
				if (singleRecoveryMatch) {
					recoveryFile = singleRecoveryMatch[1];
					recoveredAt = singleRecoveryMatch[2]?.trim();
					recoveryFiles = [recoveryFile];
					recoveredAts = [recoveredAt || ''];
					recoveryLogs = [{ stageType: 'final', file: recoveryFile, time: recoveredAt || '' }];
				}
			}

			const important = /<!--\s*wn-important\s*-->/.test(trimmed);

			if (description) {
				spans.push({
					entry: {
						sourceFile,
						createdAt,
						contents,
						description,
						tags,
						status,
						recoveryLogs,
						recoveryFiles,
						recoveredAts,
						recoveryFile,
						recoveredAt,
						rawBlock: trimmed,
						important,
						expectedRecovery
					},
					startPos: blockStart,
					endPos: blockEnd
				});
			}
		}

		return spans;
	}

	/**
	 * 解析伏笔标签文本（兼容行内代码 `` `tag` ``、旧格式 `#tag` 与纯文本）
	 */
	static parseTagTokens(rawValue: string): string[] {
		return rawValue
			.trim()
			.split(/[,，\s]+/)
			.map(token => token.replace(/^`+|`+$/g, '').replace(/^#+/, '').replace(/`/g, '').trim())
			.filter(Boolean);
	}

	/**
	 * 将标签列表格式化为行内代码胶囊串（如 `` `tag1` `tag2` ``）
	 */
	static formatTagTokens(tags: readonly string[]): string {
		const cleaned = tags
			.map(tag => tag.replace(/^`+|`+$/g, '').replace(/^#+/, '').replace(/`/g, '').trim())
			.filter(Boolean);
		return cleaned.map(tag => `\`${tag}\``).join(' ');
	}

	/**
	 * 将旧格式伏笔标签行（如 `**标签**：#A, #B` 或 `**标签**： #A #B`）就地规范化为行内代码胶囊格式（`**标签**：\`A\` \`B\``），
	 * 避免污染 Obsidian 原生 Tag。保留原标签语言与冒号，支持 LF/CRLF，幂等无副作用。
	 */
	static normalizeLegacyTagLines(content: string): string {
		const tagsLineRegex = new RegExp(
			`^(\\*\\*(?:标签|標籤|タグ|Tags|${escapeRegex(t('foreshadowing.tags'))})\\*\\*[：:])([^\\r\\n]+)$`,
			'gm'
		);
		return content.replace(tagsLineRegex, (fullMatch, prefix: string, rawValue: string) => {
			const tags = ForeshadowingParser.parseTagTokens(rawValue);
			if (tags.length === 0) return fullMatch;
			const separator = prefix.endsWith(':') ? ' ' : '';
			const normalized = `${prefix}${separator}${ForeshadowingParser.formatTagTokens(tags)}`;
			return normalized === fullMatch ? fullMatch : normalized;
		});
	}

	/**
	 * 解析伏笔文件内容为结构化数据
	 * 统一的解析逻辑，供 View 层调用
	 */
	static parseEntries(content: string): ParsedForeshadowingEntry[] {
		return ForeshadowingParser.parseEntriesWithSpans(content).map(span => span.entry);
	}
}
