/**
 * 配置验证工具函数
 * 提供端口号、文件路径、数值范围等验证功能
 */

import { t } from '../i18n';

/**
 * 验证结果接口（统一定义，全项目唯一）
 * 
 * - SettingsManager 批量验证时使用 errors 数组收集多个错误
 * - 单项验证函数返回时 errors 数组长度为 0 或 1
 */
export interface ValidationResult {
	/** 验证是否通过 */
	valid: boolean;
	/** 错误消息列表 */
	errors: string[];
}

/**
 * 验证端口号是否有效
 * 端口号必须在 1024-65535 之间
 * @param port - 端口号
 * @returns 验证结果
 * 
 * @example
 * ```typescript
 * validatePort(24816) // { valid: true, errors: [] }
 * validatePort(80) // { valid: false, errors: [t('validation.port-range')] }
 * ```
 */
export function validatePort(port: number): ValidationResult {
	if (port < 1024 || port > 65535) {
		return {
			valid: false,
			errors: [t('validation.port-range')]
		};
	}
	return { valid: true, errors: [] };
}

/**
 * 验证文件路径是否有效
 * @param path - 文件路径
 * @returns 验证结果
 */
export function validatePath(path: string): ValidationResult {
	if (!path || path.trim().length === 0) {
		return {
			valid: false,
			errors: [t('validation.path-empty')]
		};
	}
	return { valid: true, errors: [] };
}

/**
 * 验证数值是否在指定范围内
 * @param value - 要验证的数值
 * @param min - 最小值
 * @param max - 最大值
 * @param fieldName - 字段名称(用于错误消息)
 * @returns 验证结果
 */
export function validateRange(
	value: number,
	min: number,
	max: number,
	fieldName: string
): ValidationResult {
	if (value < min || value > max) {
		return {
			valid: false,
			errors: [t('validation.range', { fieldName, min: String(min), max: String(max) })]
		};
	}
	return { valid: true, errors: [] };
}

/**
 * 验证不透明度值是否有效
 * 不透明度必须在 0.1-1.0 之间
 * @param opacity - 不透明度值
 * @returns 验证结果
 */
export function validateOpacity(opacity: number): ValidationResult {
	return validateRange(opacity, 0.1, 1.0, t('validation.opacity'));
}

/**
 * 验证空闲超时阈值是否有效
 * 超时时间必须在 10-3600 秒之间
 * @param timeoutSeconds - 超时时间(秒)
 * @returns 验证结果
 */
export function validateIdleTimeout(timeoutSeconds: number): ValidationResult {
	return validateRange(timeoutSeconds, 10, 3600, t('validation.idle-timeout'));
}

/**
 * 转义正则表达式特殊字符（公共工具函数）
 * 用于将用户输入安全地嵌入到正则表达式中
 * @param s - 要转义的字符串
 * @returns 转义后的字符串
 */
export function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 安全解析 Frontmatter 中的目标字数
 * 兼容数字、字符串类型，处理 NaN 情况 [M-T4]
 * @param value - frontmatter 中的原始值
 * @returns 解析后的数字，无效时返回 0
 */
export function parseGoal(value: unknown): number {
	if (typeof value === 'number') return Math.max(0, Math.floor(value));
	if (typeof value === 'string') {
		const parsed = parseInt(value, 10);
		return isNaN(parsed) ? 0 : Math.max(0, parsed);
	}
	return 0;
}

/**
 * 检查 Frontmatter 是否标记排除字数统计
 * @param frontmatter - 文件的 frontmatter 对象
 * @returns 是否排除字数统计
 */
export function isExcludedFromWordCount(frontmatter?: Record<string, unknown> | null): boolean {
	if (!frontmatter) return false;
	const val = frontmatter['exclude-word-count'];
	return val === true || val === 'true';
}

export const SINGLE_LORE_FRONTMATTER_KEY = 'single-lore';
export const SINGLE_LORE_FRONTMATTER_ALIASES = ['single-lore', '单文件设定', '單文件設定'] as const;

/**
 * 判断 Frontmatter 是否已显式声明 single-lore 属性（无论 true/false）
 */
export function hasExplicitSingleLoreProperty(frontmatter?: Record<string, unknown> | null): boolean {
	if (!frontmatter || typeof frontmatter !== 'object') return false;
	for (const key of SINGLE_LORE_FRONTMATTER_ALIASES) {
		if (Object.prototype.hasOwnProperty.call(frontmatter, key) && frontmatter[key] !== undefined) {
			return true;
		}
	}
	return false;
}

/**
 * 判断 Frontmatter 是否标记为单文件设定（允许正文内使用 ## 二级标题而不被拆分）
 */
export function isSingleFileLoreFrontmatter(frontmatter?: Record<string, unknown> | null): boolean {
	if (!frontmatter || typeof frontmatter !== 'object') return false;
	for (const key of SINGLE_LORE_FRONTMATTER_ALIASES) {
		const val = frontmatter[key];
		if (val === true || val === 'true') return true;
	}
	return false;
}

/**
 * 从 Markdown 原文头部提取 frontmatter 原文块
 */
function extractFrontmatterBlock(content: string): string | null {
	if (!content || (!content.startsWith('---\n') && !content.startsWith('---\r\n'))) {
		return null;
	}
	const endMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
	return endMatch ? endMatch[1] : null;
}

/**
 * 从 Markdown 原文头部解析 single-lore 属性值（无外部 YAML 解析器依赖，避免 metadataCache 延迟时的瞬态误判）
 */
export function parseFrontmatterRecordFromContent(content: string): Record<string, unknown> | null {
	const block = extractFrontmatterBlock(content);
	if (!block) return null;
	const result: Record<string, unknown> = {};
	for (const rawLine of block.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith('#')) continue;
		const match = line.match(/^(?:'([^']+)'|"([^"]+)"|([^:\s]+))\s*:\s*(.*)$/);
		if (!match) continue;
		const key = match[1] || match[2] || match[3];
		const rawVal = match[4].trim().replace(/^['"]|['"]$/g, '');
		if (rawVal === 'true') result[key] = true;
		else if (rawVal === 'false') result[key] = false;
		else result[key] = rawVal;
	}
	return Object.keys(result).length > 0 ? result : null;
}

/**
 * 结合 metadataCache 与原文 frontmatter 判断文件是否显式标记为单文件设定
 */
export function isExplicitSingleFileLoreContent(
	content: string,
	frontmatter?: Record<string, unknown> | null
): boolean {
	if (isSingleFileLoreFrontmatter(frontmatter)) return true;
	if (hasExplicitSingleLoreProperty(frontmatter)) return false;
	const parsed = parseFrontmatterRecordFromContent(content);
	return isSingleFileLoreFrontmatter(parsed);
}

/**
 * 判断单文件设定文档在移除 frontmatter 与可选顶层 # 标题后是否包含实质正文
 * （用于自动补写 single-lore: true 时跳过刚新建的空白文档）
 */
export function hasMeaningfulSingleLoreBody(content: string): boolean {
	if (!content) return false;
	let body = content;
	if (body.startsWith('---\n') || body.startsWith('---\r\n')) {
		const endMatch = body.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
		if (endMatch) {
			body = body.slice(endMatch[0].length);
		}
	}
	body = body.replace(/^\s*#\s+[^\n]*(?:\r?\n|$)/, '');
	return body.trim().length > 0;
}
