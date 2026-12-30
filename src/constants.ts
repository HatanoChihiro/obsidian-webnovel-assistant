/**
 * 全局常量定义
 * 集中管理所有魔法值，便于维护和调整
 */

/**
 * 悬停卡片显示延迟配置默认值与范围（毫秒）
 */
export const HOVER_CARD_DELAY_MIN_MS = 0;
export const HOVER_CARD_DELAY_MAX_MS = 2000;
export const HOVER_CARD_DELAY_STEP_MS = 50;

export const DEFAULT_HOVER_CARD_DELAYS = {
	editorLoreAndRef: 1000,
	boardLore: 500,
	loreCardPreview: 400,
	proofreading: 300
} as const;

// ==========================================
// 缓存配置
// ==========================================
export const CACHE_CONFIG = {
	/** 最大缓存条目数 */
	MAX_SIZE: 10000,
} as const;

// ==========================================
// 中文数字映射表
// ==========================================
export const CHINESE_NUMBERS = {
	'零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10,
	'〇': 0, '壹': 1, '贰': 2, '貳': 2, '叁': 3, '參': 3, '肆': 4, '伍': 5, '陆': 6, '陸': 6, '柒': 7, '捌': 8, '玖': 9, '拾': 10,
	'百': 100, '佰': 100, '千': 1000, '仟': 1000, '万': 10000, '萬': 10000
} as const;

// ==========================================
// 视图类型常量
// ==========================================
export const VIEW_TYPES = {
	TIMELINE: 'wn-timeline-view',
	LORE_OVERVIEW: 'webnovel-lore-overview',
	WORKBENCH: 'webnovel-workbench',
	IMMERSIVE_CHAPTER_LIST: 'immersive-chapter-list-view',
	IMMERSIVE_CHAPTER_STATUS: 'immersive-chapter-status-view',
	IMMERSIVE_STICKY_NOTES: 'immersive-sticky-notes-view',
	STICKY_NOTE_LIST: 'sticky-note-list-view',
} as const;

// ==========================================
// 平台延迟配置（毫秒）
// ==========================================
export const PLATFORM_DELAYS = {
	/** 桌面端文件浏览器初始化延迟 */
	DESKTOP_EXPLORER_DELAY: 500,
	/** 平板端文件浏览器初始化延迟 */
	TABLET_EXPLORER_DELAY: 1000,
	/** 移动端文件浏览器初始化延迟 */
	MOBILE_EXPLORER_DELAY: 1500,
	/** 移动端/平板端缓存刷新延迟 */
	MOBILE_CACHE_REFRESH_DELAY: 500,
} as const;

// ==========================================
// 正则表达式常量
// ==========================================
export const REGEX_PATTERNS = {
	/** 中文字符（工厂函数，避免 g 标志状态残留） */
	CHINESE: () => /[\u4E00-\u9FFF]/g,

	// Markdown 清理正则（用于字数统计）
	/** Frontmatter（不带 g 标志，只匹配开头） */
	FRONTMATTER: /^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/,
	/** 代码块（工厂函数，避免 g 标志状态残留） */
	CODE_BLOCK: () => /```[\s\S]*?```/g,
	/** 行内代码（工厂函数，避免 g 标志状态残留） */
	INLINE_CODE: () => /`[^`]*`/g,
	/** 标题符号（工厂函数，避免 gm 标志状态残留） */
	HEADING: () => /^#{1,6}\s/gm,
	/** 加粗（工厂函数，避免 g 标志状态残留） */
	BOLD: () => /(\*\*|__)(.*?)\1/g,
	/** 斜体（工厂函数，避免 g 标志状态残留） */
	ITALIC: () => /(\*|_)(.*?)\1/g,
	/** Obsidian 内部链接（工厂函数，避免 g 标志状态残留） */
	INTERNAL_LINK: () => /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
	/** Obsidian 嵌入资源（图片、音频、PDF 等），字数统计时整体忽略 */
	EMBEDDED_INTERNAL_LINK: () => /!\[\[[^\]]+\]\]/g,
	/** 普通链接（工厂函数，避免 g 标志状态残留） */
	LINK: () => /\[([^\]]*)\]\([^)]*\)/g,
	/** 图片（工厂函数，避免 g 标志状态残留） */
	IMAGE: () => /!\[[^\]]*\]\([^)]*\)/g,
	/** HTML 标签（工厂函数，避免 g 标志状态残留） */
	HTML_TAG: () => /<[^>]+>/g,
	/** 引用符号（gm 标志，保持不变） */
	QUOTE: /^>\s?/gm,
	/** 分隔线（gm 标志，保持不变） */
	SEPARATOR: /^[-*_]{3,}\s*$/gm,
	// Line-local whitespace avoids rescanning preserved code-block newlines.
	/** 无序列表符号（gm 标志，保持不变） */
	UNORDERED_LIST: /^[ \t]*[-*+][ \t]/gm,
	/** 有序列表符号（gm 标志，保持不变） */
	ORDERED_LIST: /^[ \t]*\d+\.[ \t]/gm,
	/** 删除线（工厂函数，避免 g 标志状态残留） */
	STRIKETHROUGH: () => /~~(.*?)~~/g,
	/** 任务列表标记（gm 标志，保持不变） */
	TASK_LIST: /^[ \t]*[-*+][ \t]\[[ xX]\][ \t]/gm,
	/** 表格分隔行（gm 标志，保持不变） */
	TABLE_SEPARATOR: /^\|?[ \t:]*-{3,}[ \t:]*(?:\|[ \t:]*-{3,}[ \t:]*)*\|?[ \t]*$/gm,
	/** 空白字符（工厂函数，避免 g 标志状态残留） */
	WHITESPACE: () => /\s+/g,
	/** 中日韩字符（工厂函数，避免 g 标志状态残留） */
	CJK_CHAR: () => /[\u4e00-\u9fa5\u3040-\u309f\u30a0-\u30ff]/g,
	/** 英文单词及数字组合（工厂函数，避免 g 标志状态残留） */
	WORD_TOKEN: () => /[a-zA-Z0-9\u00C0-\u024F\u0400-\u04FF]+/g,
	/** 全角标点（工厂函数，避免 g 标志状态残留） */
	FULLWIDTH_PUNCT: () => /[，。！？、；：“”‘’（）《》【】……——]/g,
} as const;

// ==========================================
// 通知消息常量

// ==========================================
// 验证规则常量
// ==========================================
export const VALIDATION_RULES = {
	/** 端口号范围 */
	PORT_RANGE: { min: 1024, max: 65535 },
	/** 空闲超时范围（秒） */
	IDLE_TIMEOUT_RANGE: { min: 10, max: 3600 },
	/** 不透明度范围 */
	OPACITY_RANGE: { min: 0.1, max: 1.0 },
	/** 目标字数最小值 */
	MIN_GOAL: 0,
	/** 沉浸模式番茄钟提醒间隔范围（分钟） */
	IMMERSIVE_POMODORO_INTERVAL: { min: 20, max: 180 },
	/** 移动端沉浸模式左侧挖孔避让偏移量范围 (px) */
	IMMERSIVE_MOBILE_CUTOUT_OFFSET: { min: 0, max: 150 },
} as const;

import type {
	AccurateCountSettings,
	ManuscriptChapterStatusKey,
	MobileDashboardStatKey,
	MobileImmersiveAuxPanelState,
	MobileImmersiveAuxViewType
} from './types/settings';
import type { ProofreadingSettings } from './types/proofreading';
import { DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS } from './types/cloudSnapshot';

export const DEFAULT_MANUSCRIPT_VISIBLE_STATUSES: readonly ManuscriptChapterStatusKey[] = [
	'unwritten',
	'outline',
	'draft',
	'revising',
	'final'
] as const;

export const DEFAULT_MOBILE_CUTOUT_OFFSET = 36;

export const MOBILE_DASHBOARD_STAT_KEYS: readonly MobileDashboardStatKey[] = [
	'totalTime',
	'focusTime',
	'slackTime',
	'chapterProgress',
	'dailyProgress',
	'taskProgress',
	'sessionWords',
	'sessionSpeed',
	'currentTime'
] as const;

export const DEFAULT_MOBILE_DASHBOARD_ITEMS: readonly MobileDashboardStatKey[] = [
	'focusTime',
	'chapterProgress',
	'dailyProgress',
	'sessionSpeed'
] as const;

export const MOBILE_IMMERSIVE_AUX_VIEW_TYPES: readonly MobileImmersiveAuxViewType[] = [
	VIEW_TYPES.IMMERSIVE_CHAPTER_STATUS,
	VIEW_TYPES.IMMERSIVE_STICKY_NOTES,
	'reference-view',
	'foreshadowing-view',
	VIEW_TYPES.TIMELINE,
	VIEW_TYPES.LORE_OVERVIEW,
	'webnovel-corkboard',
	'outline'
] as const;

export const DEFAULT_MOBILE_IMMERSIVE_AUX_PANEL: MobileImmersiveAuxPanelState = {
	viewType: VIEW_TYPES.IMMERSIVE_CHAPTER_STATUS,
	isOpen: false,
	isMinimized: false,
	isLocked: false,
	isDocked: false,
	x: 16,
	y: 64,
	width: 300,
	height: 280
};
// 已迁移到嵌套结构的扁平化字段名（用于设置迁移和清理）
export const FLAT_OBS_KEYS = [
	'enableObs', 'obsPort',
	'obsOverlayTheme', 'obsOverlayOpacity', 'obsCustomCss',
	'obsShowFocusTime', 'obsShowSlackTime', 'obsShowTotalTime',
	'obsShowTodayWords', 'obsShowDailyGoal', 'obsShowSessionWords'
];

export const FLAT_IMMERSIVE_KEYS = [
	'immersiveTopSlots', 'immersiveBottomSlots', 'immersiveLeftSlots', 'immersiveRightSlots',
	'immersiveTopSize', 'immersiveBottomSize', 'immersiveLeftSize', 'immersiveRightSize',
	'immersiveShowTotalTime',
	'immersiveShowFocusTime', 'immersiveShowSlackTime', 'immersiveShowChapterProgress',
	'immersiveShowDailyProgress', 'immersiveShowSessionWords', 'immersiveShowTaskProgress',
	'immersiveHideProperties',
	'immersiveTopInternalSizes', 'immersiveBottomInternalSizes', 'immersiveLeftInternalSizes', 'immersiveRightInternalSizes',
	'immersiveNoteFontSize', 'immersiveLayout'
];

/**
 * 默认校对设置
 */
export const DEFAULT_PROOFREADING_SETTINGS: ProofreadingSettings = {
	enabled: false,
	dictionaryPath: '',
	enableBuiltin: true,
	enableUserDict: true,
	enableSensitive: true,
	enableSynonyms: true,
	enableDeDiDe: false,
	enablePunctuation: false,
	enableGlobal: false,
	ignoredWords: [],
	ignoredContexts: {},
};

export const DEFAULT_SETTINGS: AccurateCountSettings = {
	language: 'auto',
	showNotices: false,
	wordCountMethod: 'standard',
	includeFootnotes: false,
	defaultGoal: 3000,
	dailyGoal: 5000,
	showGoal: false,
	showExplorerCounts: false, // 默认关闭，避免性能问题
	enableChapterTemplate: false,
	enableSmartChapterSort: false, // 默认关闭，避免与用户习惯冲突
	chapterTemplatePath: '',
	chapterTemplatePaths: [],
	chapterNamingRules: [
		{ name: '阿拉伯数字（第1章、第01章）', pattern: '^(?:第(\\d+)[章节回卷部册篇]?|第?(\\d+)[章节回卷部册篇])', enabled: true },
		{ name: '中文数字（第一章、第二章）', pattern: '^(?:第([零一二三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟萬〇]+)[章节回卷部册篇]?|第?([零一二三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟萬〇]+)[章节回卷部册篇])', enabled: true },
		{ name: '纯数字及标题（1、01、001 标题）', pattern: '^(\\d+)(?:[ \\-].*)?$', enabled: true },
		{ name: '英文章节 (Chapter 1, Ch.1)', pattern: '^[Cc]h(?:apter)?\\.?\\s*(\\d+)', enabled: false },
		{ name: '全能括号 ( (1)、【30】 )', pattern: '^[（\\(【「{]([0-9零一二三四五六七八九十百千万]+)[）\\)】」}]', enabled: false },
	],
	workspaceFolders: [],
	showFloatingNotes: true,
	noteOpacity: 0.9,
	idleTimeoutThreshold: 60 * 1000,
	noteThemes: [
		{ bg: '#FDF3B8', text: '#2C3E50' }, // 鹅黄色
		{ bg: '#FCDDEC', text: '#5D2E46' }, // 樱花粉
		{ bg: '#CCE8CF', text: '#2A4A30' }, // 豆沙绿
		{ bg: '#2C3E50', text: '#F8F9FA' }, // 暗夜蓝
		{ bg: '#E8DFF5', text: '#4A3B69' }, // 薰衣草
		{ bg: '#FDE0C1', text: '#593D2B' }  // 杏仁黄
	],
	foreshadowing: {
		fileName: '伏笔',
		defaultTags: ['人物', '情节', '世界观', '道具', '线索'],
		showEditorReferences: false,
	},
	timeline: {
		fileName: '时间线',
		defaultTypes: ['主线', '支线', '回忆', '伏笔线', '暗线'],
		showEditorReferences: false,
	},
	task: {
		fileName: '限时任务',
	},
	eyeCareEnabled: false,
	eyeCareColor: '#E8F5E9',
	eyeCareDarkColor: '#202B24',
	typography: {
		enabled: false,
		enableGlobal: false,
		applyToChapters: true,
		applyToLore: true,
		applyToNovelInfo: true,
		applyToTimeline: false,
		applyToForeshadowing: false,
		applyToTask: false,
		applyToOther: false,
		applyToCards: false,
		headerAlignment: 'center',
		enableIndent: true,
		indentSize: '2em',
		lineHeight: 1.8,
		paragraphSpacingBefore: '0em',
		paragraphSpacing: '0.5em',
		letterSpacing: '0.05em',
		maxLineWidth: '700px',
		enableBodyFontSize: false,
		bodyFontSize: 16,
		justifyText: true,
		enableReadingModeCompat: false,
	},
	showMobileFloatingStats: false, // 默认不显示移动端浮窗
	mobileFloatingStatsItems: [...DEFAULT_MOBILE_DASHBOARD_ITEMS],
	mobileFloatingStatsState: null, // 默认无保存状态
	enableStrictChapterMode: false, // 严格章节模式，默认关闭
	strictChapterExceptions: [],
	enableWordCountGutter: false,
	wordCountInterval: 2000,
	enableSelectionWordCount: false,
	nextNoteThemeIndex: 0,
	stickyNoteAutoSave: true,

	// 普通编辑器打字机默认设置
	editorTypewriter: {
		enabled: false,
		centerOffset: 0,
		unfocusedOpacity: 0.4,
	},

	// 沉浸模式默认设置
	immersive: {
		immersiveTopSlots: ['immersive-sticky-notes-view', 'foreshadowing-view', 'wn-timeline-view'],
		immersiveBottomSlots: [],
		immersiveLeftSlots: ['immersive-chapter-list-view'],
		immersiveRightSlots: ['reference-view'],
		immersiveTopSize: 20,
		immersiveBottomSize: 20,
		immersiveLeftSize: 20,
		immersiveRightSize: 20,

		immersiveTopInternalSizes: [],
		immersiveBottomInternalSizes: [],
		immersiveLeftInternalSizes: [],
		immersiveRightInternalSizes: [],

		collapsedRegions: {
			top: false,
			bottom: false,
			left: false,
			right: false,
		},
		allRegionsHidden: false,

		immersiveShowTotalTime: true,
		immersiveShowFocusTime: true,
		immersiveShowSlackTime: true,
		immersiveShowChapterProgress: true,
		immersiveShowDailyProgress: true,
		immersiveShowSessionWords: true,
		immersiveShowSessionSpeed: false,
		immersiveShowTaskProgress: true,
		immersiveShowCurrentTime: false,

		immersiveHideProperties: true,

		immersiveNoteFontSize: 14,
		workReferencePaths: {},

		typewriterEnabled: false,
		immersiveShowTypewriterControls: true,
		immersiveShowManuscriptControl: true,
		typewriterCenterOffset: 0,
		typewriterUnfocusedOpacity: 0.4,

		pomodoroEnabled: false,
		pomodoroInterval: 30,

		manuscriptModeEnabled: false,
		manuscriptVisibleStatuses: [...DEFAULT_MANUSCRIPT_VISIBLE_STATUSES],
		manuscriptChapterOverrides: {},
		workManuscriptPositions: {},
		mobileAuxPanel: {
			...DEFAULT_MOBILE_IMMERSIVE_AUX_PANEL
		},
		mobileDashboardItems: [...DEFAULT_MOBILE_DASHBOARD_ITEMS],
		mobileCutoutAvoidance: false,
		mobileCutoutLeftOffset: DEFAULT_MOBILE_CUTOUT_OFFSET,
	},

	// OBS 数据输出默认设置
	obs: {
		enableObs: false,
		obsPort: 24816,
		obsOverlayTheme: 'dark',
		obsOverlayOpacity: 0.85,
		obsCustomCss: '',
		obsShowFocusTime: true,
		obsShowSlackTime: true,
		obsShowTotalTime: true,
		obsShowTodayWords: true,
		obsShowDailyGoal: true,
		obsShowSessionWords: true,
		obsShowSessionSpeed: false,
	},

	// 章节快照源默认设置
	snapshot: {
		provider: 'file-recovery',
		fastNoteSync: {
			serverUrl: '',
			vaultName: '',
			apiToken: '',
		},
		cloudS3: {
			...DEFAULT_CLOUD_S3_SNAPSHOT_SETTINGS,
		},
	},

	// 创作主页默认设置
	enableHomepage: false,
	openHomepageOnStartup: false,
	homepagePath: '',
	homepageWelcome: '',
	lastSeenReleaseNoteVersion: '',
	heatmapStartDate: '',
	heatmapEndDate: '',
	novelInfo: { fileName: '作品信息' },
	homepagePinPosition: 'top',
	customSortOrder: {},
	workbenchBoardVisibility: {
		default: true,
		timeline: true,
		lore: true,
		foreshadowing: true,
		task: true,
		journey: true,
	},
	workbenchSearchHistory: [],
	loreFolderName: '设定',
	seriesLoreFolderName: '系列',
	loreTemplateHistory: [],
	addLoreSingleFile: false,
	lorePopoverCollapse: false,
	loreCardPreviewEnabled: false,
	loreCardHoverPreview: false,
	loreCardPreviewPersistent: false,
	loreCardPreviewMaxCount: 3,
	enableMobileLorePopover: false,
	hoverCardDelays: {
		...DEFAULT_HOVER_CARD_DELAYS
	},
	advancedSearchQuery: '',
	debugMode: false,
	proofreading: {
		...DEFAULT_PROOFREADING_SETTINGS
	}
};

// ==========================================
// 基础错词库远程配置与警告阈值
// ==========================================
export const BASIC_DICT_CONFIG = {
	/** 固定远程下载 URL（发布在独立 dictionary 分支） */
	REMOTE_URL: 'https://raw.githubusercontent.com/HatanoChihiro/obsidian-webnovel-assistant/dictionary/dict/basic-wrong-words.json',
	/** 插件目录下的缓存文件名 */
	CACHE_FILENAME: 'basic-wrong-words.json',
	/** 建议性大词库字节阈值（>1MB 产生性能提示，非阻断性硬限制） */
	ADVISORY_BYTE_THRESHOLD: 1_000_000,
	/** 建议性大词库词条数阈值（>5000 条产生性能提示，非阻断性硬限制） */
	ADVISORY_COUNT_THRESHOLD: 5_000,
	/** 词条最大字数限制 */
	MAX_WORD_LENGTH: 32,
	/** 词条说明最大字数限制 */
	MAX_DESCRIPTION_LENGTH: 200,
	/** 支持的 schemaVersion */
	SUPPORTED_SCHEMA_VERSION: 1,
} as const;

// ==========================================
// 的/地/得词库远程配置与警告阈值
// ==========================================
export const DEDIDE_DICT_CONFIG = {
	/** 固定远程下载 URL（发布在独立 dictionary 分支） */
	REMOTE_URL: 'https://raw.githubusercontent.com/HatanoChihiro/obsidian-webnovel-assistant/dictionary/dict/dedide-lexicon.json',
	/** 插件目录下的缓存文件名 */
	CACHE_FILENAME: 'dedide-lexicon.json',
	/** 建议性大词库字节阈值 */
	ADVISORY_BYTE_THRESHOLD: 1_000_000,
	/** 建议性大词库词条数阈值（单类别） */
	ADVISORY_COUNT_THRESHOLD: 5_000,
	/** 单个词语的最大字符数，防止异常正则分支 */
	MAX_TERM_LENGTH: 32,
	/** 支持的 schemaVersion */
	SUPPORTED_SCHEMA_VERSION: 1,
} as const;
