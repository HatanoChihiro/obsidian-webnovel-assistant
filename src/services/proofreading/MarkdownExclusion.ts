/**
 * Markdown 语法元素排除工具
 *
 * 用于在校对扫描时精确排除非正文区域：
 * - YAML frontmatter
 * - 围栏代码块 (fenced code blocks) 与行内代码 (`code`)
 * - HTML 标签与注释
 * - 嵌入路径（图片、附件等）
 * - 链接目标路径（保留链接可见文字进行检测）
 */

const FRONTMATTER_REGEX = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const FENCED_CODE_BLOCK_REGEX = /^ {0,3}(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?\r?\n {0,3}\1[ \t]*(?=\r?\n|$)/gm;
const INLINE_CODE_REGEX = /`[^`\r\n]+`/g;
const HTML_COMMENT_REGEX = /<!--[\s\S]*?-->/g;
const HTML_SCRIPT_STYLE_REGEX = /<(script|style)[^>]*>[\s\S]*?<\/\1>/gi;
const HTML_TAG_REGEX = /<[a-zA-Z/][^>]*>/g;
const OBSIDIAN_EMBED_REGEX = /!\[\[[\s\S]*?\]\]/g;
const MD_IMAGE_REGEX = /!\[[^\]]*\]\([^)]*\)/g;
const OBSIDIAN_LINK_REGEX = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
const MD_LINK_REGEX = /\[([^\]]*)\]\(([^)]*)\)/g;
const REF_DEF_REGEX = /^[ \t]*\[[^\]]+\]:\s*.*$/gm;
const FOOTNOTE_REGEX = /\[\^[^\]]+\]:?/g;

/**
 * 提取文本中所有需要排除扫描的 UTF-16 区间
 */
export function extractMarkdownExclusions(text: string): Array<[number, number]> {
	if (!text) return [];

	const rawIntervals: Array<[number, number]> = [];
	let match: RegExpExecArray | null;

	// 1. YAML Frontmatter（仅在文档开头）
	if (text.startsWith('---')) {
		const fmMatch = FRONTMATTER_REGEX.exec(text);
		if (fmMatch) {
			rawIntervals.push([0, fmMatch[0].length]);
		}
	}

	const hasBacktick = text.includes('`');
	const hasTilde = text.includes('~~~');
	const hasAngle = text.includes('<');
	const hasBracket = text.includes('[');

	// 2. 围栏代码块 (``` 或 ~~~，锚定行首避免把正文波浪号误判为代码块)
	if ((hasBacktick && text.includes('```')) || hasTilde) {
		FENCED_CODE_BLOCK_REGEX.lastIndex = 0;
		while ((match = FENCED_CODE_BLOCK_REGEX.exec(text)) !== null) {
			rawIntervals.push([match.index, match.index + match[0].length]);
		}
	}

	// 3. 行内代码 (`...`)
	if (hasBacktick) {
		INLINE_CODE_REGEX.lastIndex = 0;
		while ((match = INLINE_CODE_REGEX.exec(text)) !== null) {
			rawIntervals.push([match.index, match.index + match[0].length]);
		}
	}

	// 4. HTML 注释与特殊块
	if (hasAngle) {
		HTML_COMMENT_REGEX.lastIndex = 0;
		while ((match = HTML_COMMENT_REGEX.exec(text)) !== null) {
			rawIntervals.push([match.index, match.index + match[0].length]);
		}
		HTML_SCRIPT_STYLE_REGEX.lastIndex = 0;
		while ((match = HTML_SCRIPT_STYLE_REGEX.exec(text)) !== null) {
			rawIntervals.push([match.index, match.index + match[0].length]);
		}
		HTML_TAG_REGEX.lastIndex = 0;
		while ((match = HTML_TAG_REGEX.exec(text)) !== null) {
			rawIntervals.push([match.index, match.index + match[0].length]);
		}
	}

	// 5. 嵌入资源与链接
	if (hasBracket) {
		// 5.1 Obsidian 嵌入 resource: ![[...]] -> 全部排除
		if (text.includes('![[')) {
			OBSIDIAN_EMBED_REGEX.lastIndex = 0;
			while ((match = OBSIDIAN_EMBED_REGEX.exec(text)) !== null) {
				rawIntervals.push([match.index, match.index + match[0].length]);
			}
		}

		// 5.2 Markdown 嵌入图片: ![alt](url) -> 全部排除
		if (text.includes('![')) {
			MD_IMAGE_REGEX.lastIndex = 0;
			while ((match = MD_IMAGE_REGEX.exec(text)) !== null) {
				rawIntervals.push([match.index, match.index + match[0].length]);
			}
		}

		// 5.3 Obsidian 内部链接: [[target|visible]] 或 [[target]]
		if (text.includes('[[')) {
			OBSIDIAN_LINK_REGEX.lastIndex = 0;
			while ((match = OBSIDIAN_LINK_REGEX.exec(text)) !== null) {
				const fullMatch = match[0];
				const target = match[1];
				const alias = match[2];
				const matchStart = match.index;

				if (alias !== undefined) {
					const prefixLen = 2 + target.length + 1;
					rawIntervals.push([matchStart, matchStart + prefixLen]);
					const suffixStart = matchStart + prefixLen + alias.length;
					rawIntervals.push([suffixStart, matchStart + fullMatch.length]);
				} else {
					rawIntervals.push([matchStart, matchStart + fullMatch.length]);
				}
			}
		}

		// 5.4 Markdown 链接: [visible](url)
		if (text.includes('](')) {
			MD_LINK_REGEX.lastIndex = 0;
			while ((match = MD_LINK_REGEX.exec(text)) !== null) {
				const visibleText = match[1];
				const matchStart = match.index;
				const fullLen = match[0].length;
				rawIntervals.push([matchStart, matchStart + 1]);
				const urlPartStart = matchStart + 1 + visibleText.length;
				rawIntervals.push([urlPartStart, matchStart + fullLen]);
			}
		}

		// 5.5 Markdown 引用链接定义: [ref]: url
		if (text.includes(']:')) {
			REF_DEF_REGEX.lastIndex = 0;
			while ((match = REF_DEF_REGEX.exec(text)) !== null) {
				rawIntervals.push([match.index, match.index + match[0].length]);
			}
		}

		// 5.6 脚注标记: [^1] 或 [^1]:
		if (text.includes('[^')) {
			FOOTNOTE_REGEX.lastIndex = 0;
			while ((match = FOOTNOTE_REGEX.exec(text)) !== null) {
				rawIntervals.push([match.index, match.index + match[0].length]);
			}
		}
	}

	return mergeIntervals(rawIntervals);
}

/**
 * 合并重叠或相邻的区间
 */
export function mergeIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
	if (intervals.length <= 1) return intervals;

	// 按起始偏移量排序
	intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

	const merged: Array<[number, number]> = [intervals[0]];

	for (let i = 1; i < intervals.length; i++) {
		const current = intervals[i];
		const last = merged[merged.length - 1];

		if (current[0] <= last[1]) {
			// 重叠或相邻，扩展右边界
			last[1] = Math.max(last[1], current[1]);
		} else {
			merged.push(current);
		}
	}

	return merged;
}

/**
 * 检查指定 [from, to] 区间是否与排除区间重叠
 */
export function isRangeExcluded(
	from: number,
	to: number,
	excludedIntervals: Array<[number, number]>
): boolean {
	if (!excludedIntervals || excludedIntervals.length === 0) return false;

	// 使用二分查找快速定位
	let low = 0;
	let high = excludedIntervals.length - 1;

	while (low <= high) {
		const mid = (low + high) >> 1;
		const [start, end] = excludedIntervals[mid];

		if (from < end && to > start) {
			// 存在交集
			return true;
		}

		if (to <= start) {
			high = mid - 1;
		} else {
			low = mid + 1;
		}
	}

	return false;
}
