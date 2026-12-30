/**
 * 设置相关类型定义
 * 
 * 本文件包含插件设置、主题配置和便签状态相关的类型定义
 */
import type { ForeshadowingSettings } from './foreshadowing';
import type { TaskSettings } from './task';
import type { NovelInfoSettings } from './homepage';
import type { ProofreadingSettings } from './proofreading';
import type { Locale } from '../i18n';
import type { GraphCategoryShape } from '../services/lore/LoreGraphProjectionService';
import type { CloudS3SnapshotSettings } from './cloudSnapshot';

/** 排版功能相关设置 */
export interface TypographySettings {
	/** 排版功能总开关 */
	enabled: boolean;
	/** 是否全库生效（对所有普通文档生效，不受工作区限制；功能文档与卡片保持独立控制） */
	enableGlobal?: boolean;
	/** 是否对章节文档生效 */
	applyToChapters: boolean;
	/** 是否对设定文档生效 */
	applyToLore: boolean;
	/** 是否对作品信息文档生效 */
	applyToNovelInfo: boolean;
	/** 是否对时间线文档生效 */
	applyToTimeline: boolean;
	/** 是否对伏笔记录文档生效 */
	applyToForeshadowing: boolean;
	/** 是否对限时任务文档生效 */
	applyToTask: boolean;
	/** 是否对其他文档（工作区内非章节和非功能性的文档）生效 */
	applyToOther: boolean;
	/** 是否对卡片正文（便签、设定卡片、章节卡片、时间线事件卡片）应用首行缩进 */
	applyToCards: boolean;
	/** 标题对齐方式 */
	headerAlignment: 'left' | 'center' | 'right';
	/** 是否由插件接管正文文字大小 */
	enableBodyFontSize: boolean;
	/** 正文文字大小 (px) */
	bodyFontSize: number;
	/** 是否开启首行缩进 */
	enableIndent: boolean;
	/** 首行缩进值 (如 "2em") */
	indentSize: string;
	/** 行高 (如 1.8) */
	lineHeight: number;
	/** 段前距 (如 "0em") */
	paragraphSpacingBefore: string;
	/** 段后距 (如 "0.5em"，沿用旧段间距字段) */
	paragraphSpacing: string;
	/** 字间距 (如 "0.05em") */
	letterSpacing: string;
	/** 最大行宽限制 (如 "700px" 或 "40em"，为空表示不限制) */
	maxLineWidth: string;
	/** 是否开启两端对齐 */
	justifyText: boolean;
	/** 是否开启阅读模式兼容 */
	enableReadingModeCompat: boolean;
}

/** 时间线功能相关设置 */
export interface TimelineSettings {
	/** 时间线文件名（不含 .md 后缀，默认：时间线） */
	fileName: string;
	/** 默认类型标签列表 */
	defaultTypes: string[];
	/** 是否在编辑器中显示关联到当前章节的时间线原文样式与悬浮展示 */
	showEditorReferences?: boolean;
}

/**
 * 每日统计数据
 */
export interface DailyStat {
	/** 专注时长(毫秒) */
	focusMs: number;
	/** 摸鱼时长(毫秒) */
	slackMs: number;
	/** 新增字数 */
	addedWords: number;
	hourlyFocus?: number[];
	hourlySlack?: number[];
}

/**
 * 主题配色方案
 */
export interface ThemeScheme {
	/** 背景色(十六进制) */
	bg: string;
	/** 文字颜色(十六进制) */
	text: string;
}

/**
 * 悬浮便签状态
 */
export interface StickyNoteState {
	/** 便签唯一标识符 */
	id: string;
	/** 关联的文件路径(可选) */
	filePath?: string;
	/** 便签内容(可选) */
	content?: string;
	/** 便签标题(可选) */
	title?: string;
	/** 顶部位置(CSS 值) */
	top: string;
	/** 左侧位置(CSS 值) */
	left: string;
	/** 宽度(CSS 值) */
	width: string;
	/** 高度(CSS 值) */
	height: string;
	/** 背景颜色(十六进制) */
	color: string;
	/** 文字颜色(十六进制,可选) */
	textColor?: string;
	/** 关联的便签预设色槽索引（0-based，可选；缺省时按颜色匹配回退） */
	themeIndex?: number;
	/** 是否处于编辑模式 */
	isEditing: boolean;
	/** 是否已钉住(禁止拖拽和缩放) */
	isPinned?: boolean;
	/** 是否在桌面端顶层悬浮显示（缺省或 true 表示悬浮显示，false 表示仅在便签列表显示） */
	isFloating?: boolean;
	/** 文字缩放级别 */
	zoomLevel?: number;
}

/** 章节命名规则 */
export interface ChapterNamingRule {
	/** 规则名称 */
	name: string;
	/** 正则表达式模式 */
	pattern: string;
	/** 是否启用 */
	enabled: boolean;
}

/** 沉浸模式辅助区域 */
export type ImmersiveAuxiliaryRegion = 'top' | 'bottom' | 'left' | 'right';

/** 移动端沉浸数据栏与浮动统计小窗支持的数据项键名 */
export type MobileDashboardStatKey =
	| 'totalTime'
	| 'focusTime'
	| 'slackTime'
	| 'chapterProgress'
	| 'dailyProgress'
	| 'taskProgress'
	| 'sessionWords'
	| 'sessionSpeed'
	| 'currentTime';

/** 移动端沉浸模式悬浮辅助面板支持的组件 ID（排除独立章节目录） */
export type MobileImmersiveAuxViewType =
	| 'immersive-chapter-status-view'
	| 'immersive-sticky-notes-view'
	| 'reference-view'
	| 'foreshadowing-view'
	| 'wn-timeline-view'
	| 'webnovel-lore-overview'
	| 'webnovel-corkboard'
	| 'outline';

/** 移动端沉浸模式悬浮辅助面板持久化状态 */
export interface MobileImmersiveAuxPanelState {
	/** 当前选中的辅助组件 */
	viewType: MobileImmersiveAuxViewType;
	/** 面板是否打开显示 */
	isOpen: boolean;
	/** 面板是否最小化 */
	isMinimized: boolean;
	/** 面板是否锁定（禁止拖拽与缩放） */
	isLocked: boolean;
	/** 平板辅助窗是否贴靠主编辑区右侧（手机忽略此偏好） */
	isDocked: boolean;
	/** 首选 X 坐标（像素） */
	x: number;
	/** 首选 Y 坐标（像素） */
	y: number;
	/** 首选宽度（像素） */
	width: number;
	/** 首选高度（像素） */
	height: number;
}

/** 沉浸原稿模式支持按章节状态筛选的标准状态键 */
export type ManuscriptChapterStatusKey =
	| 'unwritten'
	| 'outline'
	| 'draft'
	| 'revising'
	| 'final';

/** 沉浸原稿模式单章显示覆盖规则（优先级高于全局章节状态勾选） */
export type ManuscriptChapterOverride = 'include' | 'exclude';

/** 沉浸原稿模式记忆的最后有效写作位置 */
export interface PersistedManuscriptPosition {
	/** 章节文件路径 */
	filePath: string;
	/** 所属作品根目录路径（根目录或非作品为空字符串） */
	workPath: string;
	/** 光标行号（从 0 开始） */
	cursorLine: number;
	/** 光标列号（从 0 开始） */
	cursorCh: number;
	/** 章节内相对滚动偏移（像素） */
	chapterRelativeScroll?: number;
	/** 文档锚点行号（从 0 开始） */
	anchorLine?: number;
	/** 当前可视视口所在章节路径（可与正在编辑的活跃章节不同） */
	viewportFilePath?: string;
	/** 视口锚点所在物理行号（从 0 开始） */
	viewportLine?: number;
	/** 视口相对锚点行顶部的像素偏移 */
	viewportLineOffset?: number;
}

/** 沉浸模式设置 */
export interface ImmersiveModeSettings {
	/** 沉浸模式：顶部插槽组件 ID 列表 */
	immersiveTopSlots: string[];
	/** 沉浸模式：底部插槽组件 ID 列表 */
	immersiveBottomSlots: string[];
	/** 沉浸模式：左侧插槽组件 ID 列表 */
	immersiveLeftSlots: string[];
	/** 沉浸模式：右侧插槽组件 ID 列表 */
	immersiveRightSlots: string[];
	
	/** 顶部区域占比 */
	immersiveTopSize: number;
	/** 底部区域占比 */
	immersiveBottomSize: number;
	/** 左侧区域占比 */
	immersiveLeftSize: number;
	/** 右侧区域占比 */
	immersiveRightSize: number;

	/** 内部组件占比 */
	immersiveTopInternalSizes: number[];
	immersiveBottomInternalSizes: number[];
	immersiveLeftInternalSizes: number[];
	immersiveRightInternalSizes: number[];

	/** 各辅助区域独立折叠状态 (top/bottom/left/right) */
	collapsedRegions: Record<ImmersiveAuxiliaryRegion, boolean>;
	/** 是否全局隐藏所有辅助区域 */
	allRegionsHidden: boolean;

	/** 数据仪表盘：是否显示总计时间 */
	immersiveShowTotalTime: boolean;
	/** 数据仪表盘：是否显示专注时间 */
	immersiveShowFocusTime: boolean;
	/** 数据仪表盘：是否显示摸鱼时间 */
	immersiveShowSlackTime: boolean;
	/** 数据仪表盘：是否显示章节目标进度 */
	immersiveShowChapterProgress: boolean;
	/** 数据仪表盘：是否显示今日目标进度 */
	immersiveShowDailyProgress: boolean;
	/** 数据仪表盘：是否显示本场净增字数 */
	immersiveShowSessionWords: boolean;
	/** 数据仪表盘：是否显示本场时速 */
	immersiveShowSessionSpeed: boolean;
	/** 数据仪表盘：是否显示任务进度 */
	immersiveShowTaskProgress: boolean;
	/** 数据仪表盘：是否显示当前时间 */
	immersiveShowCurrentTime: boolean;

	/** 是否隐藏笔记属性面板 */
	immersiveHideProperties: boolean;

	/** 便签字体大小 (px) */
	immersiveNoteFontSize: number;
	/** 记忆参考文档的路径（向后兼容旧设置） */
	lastReferenceFilePath?: string;
	/** 各作品独立记忆的参考文档路径映射 (作品文件夹完整路径 -> 参考文档完整路径) */
	workReferencePaths?: Record<string, string>;

	/** 是否启用沉浸模式打字机居中与淡化功能 */
	typewriterEnabled: boolean;
	/** 是否显示顶部仪表盘中的打字机滚动控件 */
	immersiveShowTypewriterControls: boolean;
	/** 在桌面端沉浸顶栏显示原稿模式开关 */
	immersiveShowManuscriptControl: boolean;
	/** 打字机模式中心垂直偏移量 (%) (-30 到 30) */
	typewriterCenterOffset: number;
	/** 打字机模式未聚焦行淡化不透明度 (0.1 到 1.0) */
	typewriterUnfocusedOpacity: number;

	/** 是否启用番茄钟提醒 */
	pomodoroEnabled: boolean;
	/** 番茄钟提醒间隔 (分钟) */
	pomodoroInterval: number;

	/** 是否启用沉浸原稿模式（连续章节瀑布流编辑） */
	manuscriptModeEnabled?: boolean;
	/** 沉浸原稿模式下勾选显示的章节状态列表（至少保留一项） */
	manuscriptVisibleStatuses?: ManuscriptChapterStatusKey[];
	/** 沉浸原稿模式单章覆盖规则（章节路径 -> 强制显示或强制屏蔽，优先级高于状态勾选） */
	manuscriptChapterOverrides?: Record<string, ManuscriptChapterOverride>;
	/** 上次有效的原稿写作位置 */
	lastManuscriptPosition?: PersistedManuscriptPosition;
	/** 各作品独立记忆的原稿写作位置映射 */
	workManuscriptPositions?: Record<string, PersistedManuscriptPosition>;
	/** 移动端沉浸模式悬浮辅助面板状态（独立于桌面端四区域布局） */
	mobileAuxPanel?: MobileImmersiveAuxPanelState;
	/** 移动端沉浸数据栏与浮动统计小窗共用的显示项（独立于桌面端） */
	mobileDashboardItems?: MobileDashboardStatKey[];
	/** 移动端沉浸模式：是否开启兼容左侧挖孔避让 */
	mobileCutoutAvoidance?: boolean;
	/** 移动端沉浸模式：左侧挖孔避让偏移量 (px) */
	mobileCutoutLeftOffset?: number;
}

/** 普通编辑器打字机设置 */
export interface EditorTypewriterSettings {
	/** 是否启用普通编辑打字机居中与淡化功能 */
	enabled: boolean;
	/** 普通打字机模式中心垂直偏移量 (%) (-30 到 30) */
	centerOffset: number;
	/** 普通打字机模式未聚焦行淡化不透明度 (0.1 到 1.0) */
	unfocusedOpacity: number;
}

/** 章节快照数据源类型 */
export type SnapshotProviderType = 'file-recovery' | 'fast-note-sync' | 'cloud-s3';

/** Fast Note Sync 云端快照配置 */
export interface FastNoteSyncSnapshotSettings {
	/** Fast Note Sync 服务端地址，例如 https://sync.example.com */
	serverUrl: string;
	/** 云端仓库名称（留空则自动使用当前 Obsidian 仓库名） */
	vaultName: string;
	/** 鉴权 API Token（随插件设置同步） */
	apiToken: string;
}

/** 章节快照设置 */
export interface SnapshotSettings {
	/** 当前激活的快照数据源 */
	provider: SnapshotProviderType;
	/** Fast Note Sync 云端快照配置 */
	fastNoteSync: FastNoteSyncSnapshotSettings;
	/** 云端 S3 快照存放配置（非敏感字段；密钥与口令仅存本机凭据层） */
	cloudS3?: CloudS3SnapshotSettings;
}

/** OBS 数据输出设置 */
export interface ObsSettings {
	/** 是否启用 OBS HTTP 服务器叠加层 */
	enableObs: boolean;
	/** OBS HTTP 服务器端口 */
	obsPort: number;
	/** OBS 叠加层主题 */
	obsOverlayTheme: string;
	/** OBS 叠加层不透明度(0.1-1.0) */
	obsOverlayOpacity: number;
	/** OBS 叠加层自定义 CSS */
	obsCustomCss: string;
	/** OBS 叠加层是否显示专注时长 */
	obsShowFocusTime: boolean;
	/** OBS 叠加层是否显示摸鱼时长 */
	obsShowSlackTime: boolean;
	/** OBS 叠加层是否显示总计时长 */
	obsShowTotalTime: boolean;
	/** OBS 叠加层是否显示今日字数 */
	obsShowTodayWords: boolean;
	/** OBS 叠加层是否显示今日目标进度 */
	obsShowDailyGoal: boolean;
	/** OBS 叠加层是否显示本场净增字数 */
	obsShowSessionWords: boolean;
	/** OBS 叠加层是否显示本场时速 */
	obsShowSessionSpeed: boolean;
}

/**
 * 插件设置接口
 */
export type HoverCardDelayKey =
	| 'editorLoreAndRef'
	| 'boardLore'
	| 'loreCardPreview'
	| 'proofreading';

export type HoverCardDelaySettings = Record<HoverCardDelayKey, number>;

export interface AccurateCountSettings {
	/** 界面语言 */
	language: Locale | 'auto';
	/** 是否显示本插件的通知条（不影响提醒和确认弹窗） */
	showNotices: boolean;
	/** 字数统计方式 */
	wordCountMethod: 'webnovel' | 'standard' | 'obsidian';
	/** 是否在字数统计和纯净文本复制中包含脚注及 Obsidian 注释 */
	includeFootnotes: boolean;
	/** 默认目标字数 */
	defaultGoal: number;
	/** 今日目标字数（今日新增总字数目标） */
	dailyGoal: number;
	/** 是否在状态栏显示字数、章节进度及专注计时动态 */
	showGoal: boolean;
	/** 是否在文件浏览器中显示字数统计 */
	showExplorerCounts: boolean;
	/** 是否启用智能章节排序 */
	enableSmartChapterSort: boolean;
	/** 章节命名规则列表（用于自定义排序和合并） */
	chapterNamingRules: ChapterNamingRule[];
	/** 工作区文件夹路径（留空则全局生效） */
	workspaceFolders: string[];
	/** 是否显示所有悬浮便签 */
	showFloatingNotes: boolean;
	/** 便签不透明度(0.1-1.0) */
	noteOpacity: number;
	/** 便签主题配色列表 */
	noteThemes: ThemeScheme[];
	/** 空闲超时阈值(毫秒) */
	idleTimeoutThreshold: number;
	/** 伏笔标注功能设置 */
	foreshadowing: ForeshadowingSettings;
	/** 时间线功能设置 */
	timeline: TimelineSettings;
	/** 限时任务追踪功能设置 */
	task: TaskSettings;
	/** 护眼模式：是否启用编辑区绿色背景 */
	eyeCareEnabled: boolean;
	/** 护眼模式背景色（浅色主题，十六进制） */
	eyeCareColor: string;
	/** 护眼模式背景色（深色主题，十六进制） */
	eyeCareDarkColor: string;
	/** 排版功能设置 */
	typography: TypographySettings;
	/** 是否显示移动端浮动字数统计窗口 */
	showMobileFloatingStats: boolean;
	/** 移动端浮动统计小窗独立显示的统计项列表 */
	mobileFloatingStatsItems?: MobileDashboardStatKey[];
	/** 移动端浮动窗口状态 (x, y) */
	mobileFloatingStatsState: { x: number; y: number; isDocked?: boolean; dockEdge?: 'left' | 'right' } | null;

	/** 严格章节模式：只在章节文档中计算字数、进度和提醒 */
	enableStrictChapterMode: boolean;
	/** 严格章节模式例外目录：这些目录下的文件不受严格章节模式限制，始终计入字数 */
	strictChapterExceptions: string[];


	/** 便签是否自动保存（全局设置） */
	stickyNoteAutoSave: boolean;
	/** 是否启用字数实时提醒（在左侧行号区显示累计字数） */
	enableWordCountGutter: boolean;
	/** 字数实时提醒的字数间隔 */
	wordCountInterval: number;
	/** 是否启用选区字数统计悬浮窗 */
	enableSelectionWordCount: boolean;

	/** 下一个新建便签的主题索引（用于颜色轮换） */
	nextNoteThemeIndex: number;

	/** 历史数据 (仅持久化时存在，不包含在默认设置中) */
	historyData?: Record<string, DailyStat>;

	/** 便签数据 (仅持久化时存在，不包含在默认设置中) */
	notesData?: StickyNoteState[];

	// === 嵌套子设置 ===
	/** 普通编辑器打字机设置 */
	editorTypewriter: EditorTypewriterSettings;
	/** 沉浸模式设置 */
	immersive: ImmersiveModeSettings;
	/** OBS 数据输出设置 */
	obs: ObsSettings;
	/** 章节快照源设置 */
	snapshot: SnapshotSettings;
	/** 是否启用创作主页 */
	enableHomepage: boolean;
	/** 是否在启动时自动打开创作主页 */
	openHomepageOnStartup: boolean;
	/** 创作主页文件路径（Vault 相对路径，默认：创作主页.md） */
	homepagePath: string;
	/** 作品信息文件设置 */
	novelInfo: NovelInfoSettings;
	/** 主页欢迎语 */
	homepageWelcome: string;
	/** 最近一次已阅读的更新公告 ID（用于版本更新弹窗去重） */
	lastSeenReleaseNoteVersion: string;
	/** 热力图自定义开始日期 */
	heatmapStartDate: string;
	/** 热力图自定义结束日期 */
	heatmapEndDate: string;
	/** 创作主页文件在文件树中的置顶位置 */
	homepagePinPosition: 'none' | 'top' | 'bottom';
	/** 非章节文件自定义排序（路径 → 排序位置） */
	customSortOrder: Record<string, number>;
	
	/** 设定文件夹名称（相对作品根目录，用于人物卡悬停） */
	loreFolderName: string;

	/** 系列公共设定子文件夹名称（相对设定文件夹，默认：系列） */
	seriesLoreFolderName: string;

	/** 设定速查悬浮卡片中子标题是否默认折叠 */
	lorePopoverCollapse: boolean;

	/** 设定卡片大预览总开关：开启后卡片展开按钮与悬停大预览功能可用 */
	loreCardPreviewEnabled: boolean;

	/** 设定看板卡片视图：悬停卡片时是否弹出大尺寸只读预览面板 */
	loreCardHoverPreview: boolean;

	/** 预览面板常驻：开启后仅在手动关闭（关闭按钮 / Esc / 点击面板外）时关闭，滚动与窗口缩放不再自动关闭 */
	loreCardPreviewPersistent: boolean;

	/** 预览面板同时常驻的数量上限 */
	loreCardPreviewMaxCount: number;

	/** 是否启用设定悬浮卡片（全平台总开关，未设置时保留桌面开启与移动端旧配置） */
	enableLorePopover?: boolean;

	/** 移动端是否启用设定悬浮/点击卡片 */
	enableMobileLorePopover: boolean;

	/** 悬停卡片显示延迟设置（毫秒，0 表示立即弹出） */
	hoverCardDelays?: Partial<HoverCardDelaySettings>;

	/** 章节一览面板的排序模式（保留 sticky 兼容旧版配置） */
	corkboardSortMode?: 'default' | 'timeline' | 'lore' | 'task' | 'sticky' | 'foreshadowing' | 'journey';

	/** 写作工作台各看板显示状态 */
	workbenchBoardVisibility?: WorkbenchBoardVisibilitySettings;

	/** 写作工作台搜索历史关键字（上限 20） */
	workbenchSearchHistory?: string[];

	/** 设定看板展示布局 */
	loreBoardLayout?: 'table' | 'cards' | 'graph';

	/** 设定看板卡片视图：当前激活的设定文件路径（空字符串 = 全部） */
	loreBoardActiveFile?: string;

	/** 设定看板筛选与排序持久状态（仅按钮类筛选与排序） */
	loreBoardState?: LoreBoardPersistState;

	/** 设定关系图谱按作品保存的视图与筛选偏好 */
	loreGraphState?: Record<string, LoreGraphBookPersistState>;

	/** 最近使用的设定模板路径列表（Vault 相对路径，上限 10） */
	loreTemplateHistory: string[];

	/** 添加新设定弹窗：是否默认作为单文件设定（记住上次勾选状态） */
	addLoreSingleFile: boolean;

	/** 高级搜索：自动记忆的上一次搜索词 */
	advancedSearchQuery: string;

	/** 是否启用章节模板 */
	enableChapterTemplate: boolean;

	/** 默认章节模板路径（旧版兼容） */
	chapterTemplatePath: string;

	/** 章节模板路径列表 */
	chapterTemplatePaths: string[];

	/** 是否开启调试模式（在控制台输出详细日志） */
	debugMode: boolean;

	/** 沉浸模式布局快照（JSON 字符串），用于异常退出后恢复 */
	_savedImmersiveLayout?: string | null;
	/** 校对功能设置 */
	proofreading: ProofreadingSettings;
}

export type WebNovelAssistantSettings = AccurateCountSettings;

export type WorkbenchBoardId = 'default' | 'timeline' | 'lore' | 'foreshadowing' | 'task' | 'journey';

export interface WorkbenchBoardVisibilitySettings {
	default: boolean;
	timeline: boolean;
	lore: boolean;
	foreshadowing: boolean;
	task: boolean;
	journey?: boolean;
}

export type LoreBoardCardSortKey =
	| 'default'
	| 'totalMentions'
	| 'chapterCount'
	| 'firstAppearance'
	| 'lastAppearance'
	| 'absentGap';

export type LoreBoardAppearanceSortKey = LoreBoardCardSortKey;

export type LoreBoardSortDirection = 'asc' | 'desc';

export interface LoreBoardPersistState {
	/** 设定看板顶部「仅显示重要」星标筛选 */
	importantOnly?: boolean;
	/** 卡片总览排序字段 */
	cardSortKey?: LoreBoardCardSortKey;
	/** 卡片总览排序方向 */
	cardSortDir?: LoreBoardSortDirection;
	/** 出场统计排序字段 */
	appearanceSortKey?: LoreBoardAppearanceSortKey;
	/** 出场统计排序方向 */
	appearanceSortDir?: LoreBoardSortDirection;
	/** 出场统计：是否包含未出场设定 */
	includeZeroAppearance?: boolean;
}

export interface LoreGraphBookPersistState {
	/** 时间视角（关键节点不跨会话持久化，默认回退到上次基准态） */
	timeMode?: 'initial' | 'current' | 'latest';
	/** 勾选的分类键列表（未设置表示全选） */
	selectedCategories?: string[];
	/** 是否按当前节点隐藏未出场设定 */
	hideUnappeared?: boolean;
	/** 是否隐藏已退场设定（默认淡化显示） */
	hideExited?: boolean;
	/** 是否隐藏孤立节点 */
	hideIsolated?: boolean;
	/** 是否显示正文提及连线 */
	showMentions?: boolean;
	/** 是否显示左下角图例 */
	showLegend?: boolean;
	/** 按分类键记忆的节点形状映射 */
	categoryShapes?: Record<string, GraphCategoryShape>;
}
