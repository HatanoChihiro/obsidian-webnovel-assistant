/**
 * 数据层 key 映射
 * 用于 Markdown 文件解析/生成时的标签切换
 * 写入时使用当前语言的 key，读取时同时识别中文和英文 key（向后兼容）
 */

import type { Locale } from './index';
import { getLocale, t } from './index';

export function getProofreadingTypeLabel(type: string): string {
	switch (type) {
		case 'wrong_word':
			return t('proofreading.type-wrong');
		case 'sensitive':
			return t('proofreading.type-sensitive');
		case 'synonym':
			return t('proofreading.type-synonym');
		case 'grammar':
			return t('proofreading.type-grammar');
		case 'punctuation':
			return t('proofreading.type-punctuation');
		default:
			return t('proofreading.type-wrong');
	}
}

// ==========================================
// 伏笔文件字段标签
// ==========================================
const FORESHADOWING_LABELS = {
	'zh-CN': {
		description: '说明',
		tags: '标签',
		status: '状态',
		recoveredAt: '回收于',
		expectedRecovery: '预计回收',
	},
	'zh-TW': {
		description: '說明',
		tags: '標籤',
		status: '狀態',
		recoveredAt: '回收於',
		expectedRecovery: '預計回收',
	},
	'en': {
		description: 'Description',
		tags: 'Tags',
		status: 'Status',
		recoveredAt: 'Resolved in',
		expectedRecovery: 'Planned Resolution',
	},
	'ja': {
		description: '説明',
		tags: 'タグ',
		status: 'ステータス',
		recoveredAt: '回収章',
		expectedRecovery: '回収予定',
	},
} as const;

// ==========================================
// 伏笔状态值
// ==========================================
const FORESHADOWING_STATUS = {
	'zh-CN': {
		planned: '待埋设',
		pending: '未回收',
		partially_recovered: '阶段回收中',
		recovered: '已回收',
		deprecated: '已废弃',
	},
	'zh-TW': {
		planned: '待埋設',
		pending: '未回收',
		partially_recovered: '階段回收中',
		recovered: '已回收',
		deprecated: '已廢棄',
	},
	'en': {
		planned: 'Planned',
		pending: 'Unresolved',
		partially_recovered: 'Resolution in Progress',
		recovered: 'Resolved',
		deprecated: 'Abandoned',
	},
	'ja': {
		planned: '設置予定',
		pending: '未回収',
		partially_recovered: '段階的回収中',
		recovered: '回収済み',
		deprecated: '破棄済み',
	},
} as const;

/** 伏笔状态双向解析映射（中文值 → 内部 key，英文值 → 内部 key） */
export const FORESHADOWING_STATUS_MAP: Record<string, string> = {
	// 英文 key（新版）
	'planned': 'planned',
	'pending': 'pending',
	'partially_recovered': 'partially_recovered',
	'recovered': 'recovered',
	'deprecated': 'deprecated',
	// 英文本地化值（首字母大写）
	'Planned': 'planned',
	'Unresolved': 'pending',
	'Resolution in Progress': 'partially_recovered',
	'Staged Progress': 'partially_recovered',
	'StagedProgress': 'partially_recovered',
	'In Progress': 'partially_recovered',
	'InProgress': 'partially_recovered',
	'Partially Recovered': 'partially_recovered',
	'PartiallyRecovered': 'partially_recovered',
	'Partially recovered': 'partially_recovered',
	'Resolved': 'recovered',
	'Abandoned': 'deprecated',
	'Pending': 'pending',
	'Recovered': 'recovered',
	'Deprecated': 'deprecated',
	// 中文值（旧版兼容）
	'待埋设': 'planned',
	'未回收': 'pending',
	'阶段回收中': 'partially_recovered',
	'阶段回收': 'partially_recovered',
	'已回收': 'recovered',
	'已废弃': 'deprecated',
	// 繁體中文值
	'待埋設': 'planned',
	'階段回收中': 'partially_recovered',
	'已廢棄': 'deprecated',
	// 日本語値
	'設置予定': 'planned',
	'未回収': 'pending',
	'段階的回収中': 'partially_recovered',
	'回収済み': 'recovered',
	'破棄済み': 'deprecated',
};

// ==========================================
// 时间线文件字段标签
// ==========================================
const TIMELINE_LABELS = {
	'zh-CN': {
		type: '类型',
		timePending: '时间待定',
		pendingSection: '待排事件',
		spansSection: '大事件',
	},
	'zh-TW': {
		type: '類型',
		timePending: '時間待定',
		pendingSection: '待排事件',
		spansSection: '大事件',
	},
	'en': {
		type: 'Type',
		timePending: 'Time TBD',
		pendingSection: 'Pending Events',
		spansSection: 'Major Events',
	},
	'ja': {
		type: '分類',
		timePending: '日時未定',
		pendingSection: '未定イベント',
		spansSection: '大イベント',
	},
} as const;

// ==========================================
// 限时任务文件字段标签
// ==========================================
// 限时任务（内部仍用 task 命名，待后续重构改为 task）
const TASK_LABELS = {
	'zh-CN': {
		platform: '名称',
		position: '详情',
		taskType: '任务类型',
		wordTarget: '字数要求',
		startDate: '起始时间',
		endDate: '结束时间',
		startSnapshot: '起始字数',
		completedWords: '完成字数',
		status: '状态',
		periodPrefix: '第',
		periodSuffix: '期',
	},
	'zh-TW': {
		platform: '名稱',
		position: '詳情',
		taskType: '任務類型',
		wordTarget: '字數要求',
		startDate: '起始時間',
		endDate: '結束時間',
		startSnapshot: '起始字數',
		completedWords: '完成字數',
		status: '狀態',
		periodPrefix: '第',
		periodSuffix: '期',
	},
	'en': {
		platform: 'Name',
		position: 'Details',
		taskType: 'Task Type',
		wordTarget: 'Word Target',
		startDate: 'Start Date',
		endDate: 'End Date',
		startSnapshot: 'Start Words',
		completedWords: 'Completed Words',
		status: 'Status',
		periodPrefix: 'Period ',
		periodSuffix: '',
	},
	'ja': {
		platform: '名前',
		position: '詳細',
		taskType: 'タスク分類',
		wordTarget: '目標文字数',
		startDate: '開始日時',
		endDate: '終了日時',
		startSnapshot: '開始時文字数',
		completedWords: '達成文字数',
		status: 'ステータス',
		periodPrefix: '第',
		periodSuffix: '期',
	},
} as const;

// ==========================================
// 限时任务类型
// ==========================================
const TASK_TYPE = {
	'zh-CN': {
		wordCount: '字数任务',
		event: '事件任务',
	},
	'zh-TW': {
		wordCount: '字數任務',
		event: '事件任務',
	},
	'en': {
		wordCount: 'Word Count Task',
		event: 'Event Task',
	},
	'ja': {
		wordCount: '文字数タスク',
		event: 'イベントタスク',
	},
} as const;

/** 限时任务类型双向解析映射 */
export const TASK_TYPE_MAP: Record<string, string> = {
	'wordCount': 'wordCount',
	'event': 'event',
	'Word Count Task': 'wordCount',
	'Event Task': 'event',
	'Word Count': 'wordCount',
	'Event': 'event',
	'字数任务': 'wordCount',
	'事件任务': 'event',
	'字數任務': 'wordCount',
	'事件任務': 'event',
	'文字数タスク': 'wordCount',
	'イベントタスク': 'event',
};

// ==========================================
// 限时任务状态值
// ==========================================
// 限时任务状态
const TASK_STATUS = {
	'zh-CN': {
		active: '进行中',
		completed: '已完成',
		incomplete: '未完成',
		notStarted: '未开始',
		abandoned: '已放弃',
	},
	'zh-TW': {
		active: '進行中',
		completed: '已完成',
		incomplete: '未完成',
		notStarted: '未開始',
		abandoned: '已放棄',
	},
	'en': {
		active: 'Active',
		completed: 'Completed',
		incomplete: 'Incomplete',
		notStarted: 'Not Started',
		abandoned: 'Abandoned',
	},
	'ja': {
		active: '進行中',
		completed: '完了',
		incomplete: '未完了',
		notStarted: '未開始',
		abandoned: '中止',
	},
} as const;

/** 限时任务状态双向解析映射 */
export const TASK_STATUS_MAP: Record<string, string> = {
	'active': 'active',
	'completed': 'completed',
	'incomplete': 'incomplete',
	'notStarted': 'notStarted',
	'abandoned': 'abandoned',
		'Active': 'active',
		'Completed': 'completed',
		'Incomplete': 'incomplete',
		'Not Started': 'notStarted',
		'Abandoned': 'abandoned',
	'进行中': 'active',
	'已完成': 'completed',
	'未完成': 'incomplete',
	'未开始': 'notStarted',
	'已放弃': 'abandoned',
	'進行中': 'active',
	'未開始': 'notStarted',
	'已放棄': 'abandoned',
	'完了': 'completed',
	'未完了': 'incomplete',
	'中止': 'abandoned',
};

// ==========================================
// 限时任务字段标签双向解析映射
// ==========================================
export const TASK_LABEL_MAP: Record<string, string> = {
	// 英文 key（新版）
	'Name': 'platform',
		'Platform': 'platform',
	'Details': 'position',
		'Position': 'position',
	'Task Type': 'taskType',
	'Type': 'taskType',
	'Word Target': 'wordTarget',
	'Start Date': 'startDate',
	'End Date': 'endDate',
	'Start Words': 'startSnapshot',
	'Completed Words': 'completedWords',
	'Status': 'status',
	// 中文 key（旧版兼容）
	'名称': 'platform',
		'平台': 'platform',
	'详情': 'position',
		'位置': 'position',
	'任务类型': 'taskType',
	'类型': 'taskType',
	'字数要求': 'wordTarget',
	'起始时间': 'startDate',
	'结束时间': 'endDate',
	'起始字数': 'startSnapshot',
	'完成字数': 'completedWords',
	'状态': 'status',
	// 繁體中文
	'名稱': 'platform',
	'詳情': 'position',
	'任務類型': 'taskType',
	'字數要求': 'wordTarget',
	'起始時間': 'startDate',
	'結束時間': 'endDate',
	'起始字數': 'startSnapshot',
	'完成字數': 'completedWords',
	'狀態': 'status',
	// 日本語
	'名前': 'platform',
	'詳細': 'position',
	'タスク分類': 'taskType',
	'分類': 'taskType',
	'目標文字数': 'wordTarget',
	'開始日時': 'startDate',
	'終了日時': 'endDate',
	'開始時文字数': 'startSnapshot',
	'達成文字数': 'completedWords',
	'ステータス': 'status',
};

// ==========================================
// 作品信息字段标签
// ==========================================
const NOVEL_INFO_LABELS = {
	'zh-CN': {
		series: '系列',
		status: '状态',
		synopsis: '简介',
		protagonist: '主角',
		genre: '类型',
		wordGoal: '目标字数',
		startDate: '开始日期',
		endDate: '完结日期',
	},
	'zh-TW': {
		series: '系列',
		status: '狀態',
		synopsis: '簡介',
		protagonist: '主角',
		genre: '類型',
		wordGoal: '目標字數',
		startDate: '開始日期',
		endDate: '完結日期',
	},
	'en': {
		series: 'Series',
		status: 'Status',
		synopsis: 'Synopsis',
		protagonist: 'Protagonist',
		genre: 'Genre',
		wordGoal: 'Word Goal',
		startDate: 'Start Date',
		endDate: 'End Date',
	},
	'ja': {
		series: 'シリーズ',
		status: 'ステータス',
		synopsis: 'あらすじ',
		protagonist: '主人公',
		genre: 'ジャンル',
		wordGoal: '目標文字数',
		startDate: '開始日',
		endDate: '完結日',
	},
} as const;

/** 作品信息字段标签双向解析映射 */
export const NOVEL_INFO_LABEL_MAP: Record<string, string> = {
	'Series': 'series',
	'series': 'series',
	'系列': 'series',
	'Status': 'status',
	'Synopsis': 'synopsis',
	'Protagonist': 'protagonist',
	'Genre': 'genre',
	'Word Goal': 'wordGoal',
	'Start Date': 'startDate',
	'End Date': 'endDate',
	'状态': 'status',
	'简介': 'synopsis',
	'主角': 'protagonist',
	'类型': 'genre',
	'目标字数': 'wordGoal',
	'开始日期': 'startDate',
	'完结日期': 'endDate',
	'狀態': 'status',
	'簡介': 'synopsis',
	'類型': 'genre',
	'目標字數': 'wordGoal',
	'開始日期': 'startDate',
	'完結日期': 'endDate',
	'シリーズ': 'series',
	'ステータス': 'status',
	'あらすじ': 'synopsis',
	'主人公': 'protagonist',
	'ジャンル': 'genre',
	'目標文字数': 'wordGoal',
	'開始日': 'startDate',
	'完結日': 'endDate',
};

// ==========================================
// 作品状态值
// ==========================================
const NOVEL_STATUS = {
	'zh-CN': {
		ongoing: '连载中',
		stockpiling: '存稿中',
		paused: '已暂停',
		completed: '已完结',
	},
	'zh-TW': {
		ongoing: '連載中',
		stockpiling: '存稿中',
		paused: '已暫停',
		completed: '已完結',
	},
	'en': {
		ongoing: 'Ongoing',
		stockpiling: 'Stockpiling',
		paused: 'Paused',
		completed: 'Completed',
	},
	'ja': {
		ongoing: '連載中',
		stockpiling: 'ストック中',
		paused: '休止中',
		completed: '完結済み',
	},
} as const;

/** 作品状态双向解析映射 */
export const NOVEL_STATUS_MAP: Record<string, string> = {
	'ongoing': 'ongoing',
	'stockpiling': 'stockpiling',
	'paused': 'paused',
	'completed': 'completed',
		'Ongoing': 'ongoing',
		'Stockpiling': 'stockpiling',
		'Paused': 'paused',
		'Completed': 'completed',
	'连载中': 'ongoing',
	'存稿中': 'stockpiling',
	'已暂停': 'paused',
	'已完结': 'completed',
	'連載中': 'ongoing',
	'已暫停': 'paused',
	'已完結': 'completed',
	'ストック中': 'stockpiling',
	'休止中': 'paused',
	'完結済み': 'completed',
};

// ==========================================
// 章节卡片状态值 (CorkboardView)
// ==========================================
const CORKBOARD_STATUS = {
	'zh-CN': {
		unwritten: '待写',
		outline: '大纲',
		draft: '草稿',
		revising: '修稿中',
		final: '已完稿',
	},
	'zh-TW': {
		unwritten: '待寫',
		outline: '大綱',
		draft: '草稿',
		revising: '修稿中',
		final: '已完稿',
	},
	'en': {
		unwritten: 'Unwritten',
		outline: 'Outline',
		draft: 'Draft',
		revising: 'Revising',
		final: 'Final',
	},
	'ja': {
		unwritten: '未執筆',
		outline: 'プロット',
		draft: '下書き',
		revising: '改稿中',
		final: '完稿済み',
	},
} as const;

/** 章节卡片状态双向解析映射 */
export const CORKBOARD_STATUS_MAP: Record<string, string> = {
	'unwritten': 'unwritten',
	'outline': 'outline',
	'draft': 'draft',
	'revising': 'revising',
	'final': 'final',
		'Unwritten': 'unwritten',
		'Outline': 'outline',
		'Draft': 'draft',
		'Revising': 'revising',
		'Final': 'final',
	'待写': 'unwritten',
	'大纲': 'outline',
	'草稿': 'draft',
	'修稿中': 'revising',
	'已完稿': 'final',
	'待寫': 'unwritten',
	'大綱': 'outline',
	'未執筆': 'unwritten',
	'プロット': 'outline',
	'下書き': 'draft',
	'改稿中': 'revising',
	'完稿済み': 'final',
};

// ==========================================
// 辅助函数：获取当前语言的标签
// ==========================================


// ==========================================
// 设定文档字段标签
// ==========================================
const LORE_LABELS = {
	'zh-CN': {
		alias: '别名',
		type: '类型',
		exit: '退场',
		exitYes: '是',
		relation: '关系',
		evolution: '演变',
		scopeChapter: '章节',
		scopeVolume: '卷',
		scopeTimeline: '时间线',
		scopeRemoved: '解除',
		scopeFinalChapter: '最终章',
		scopeFinalNode: '最终节点',
	},
	'zh-TW': {
		alias: '別名',
		type: '類型',
		exit: '退場',
		exitYes: '是',
		relation: '關係',
		evolution: '演變',
		scopeChapter: '章節',
		scopeVolume: '卷',
		scopeTimeline: '時間線',
		scopeRemoved: '解除',
		scopeFinalChapter: '最終章',
		scopeFinalNode: '最終節點',
	},
	'en': {
		alias: 'Alias',
		type: 'Type',
		exit: 'Exit',
		exitYes: 'Yes',
		relation: 'Relation',
		evolution: 'Evolution',
		scopeChapter: 'Chapter',
		scopeVolume: 'Volume',
		scopeTimeline: 'Timeline',
		scopeRemoved: 'End',
		scopeFinalChapter: 'Final chapter',
		scopeFinalNode: 'Final node',
	},
	'ja': {
		alias: '別名',
		type: '分類',
		exit: '退場',
		exitYes: 'はい',
		relation: '関係性',
		evolution: '変遷',
		scopeChapter: '章',
		scopeVolume: '巻',
		scopeTimeline: 'タイムライン',
		scopeRemoved: '解除',
		scopeFinalChapter: '最終章',
		scopeFinalNode: '最終ノード',
	},
} as const;

/** 获取设定文档的字段标签 */
export function getLoreLabel(field: keyof typeof LORE_LABELS['zh-CN']): string {
	return LORE_LABELS[getLocale()][field];
}
/** 获取伏笔文件的字段标签 */
export function getForeshadowingLabel(field: keyof typeof FORESHADOWING_LABELS['zh-CN']): string {
	return FORESHADOWING_LABELS[getLocale()][field];
}

/** 获取伏笔状态显示文本 */
export function getForeshadowingStatusText(statusKey: string): string {
	return FORESHADOWING_STATUS[getLocale()][statusKey as keyof typeof FORESHADOWING_STATUS['zh-CN']] ?? statusKey;
}

/** 获取时间线文件的字段标签 */
export function getTimelineLabel(field: keyof typeof TIMELINE_LABELS['zh-CN']): string {
	return TIMELINE_LABELS[getLocale()][field];
}

/** 获取限时任务文件的字段标签 */
export function getTaskLabel(field: keyof typeof TASK_LABELS['zh-CN']): string {
	return TASK_LABELS[getLocale()][field];
}

/** 获取任务期数标题 */
export function getTaskPeriodTitle(period: number): string {
	const labels = TASK_LABELS[getLocale()];
	return `${labels.periodPrefix}${period}${labels.periodSuffix}`;
}

/** 获取限时任务状态显示文本 */
export function getTaskStatusText(statusKey: string): string {
	return TASK_STATUS[getLocale()][statusKey as keyof typeof TASK_STATUS['zh-CN']] ?? statusKey;
}

/** 获取限时任务类型显示文本 */
export function getTaskTypeText(typeKey?: string): string {
	const key = typeKey ?? 'wordCount';
	return TASK_TYPE[getLocale()][key as keyof typeof TASK_TYPE['zh-CN']] ?? key;
}

/** 获取作品信息字段标签 */
export function getNovelInfoLabel(field: keyof typeof NOVEL_INFO_LABELS['zh-CN']): string {
	return NOVEL_INFO_LABELS[getLocale()][field];
}

/** 获取作品状态显示文本 */
export function getNovelStatusText(statusKey: string): string {
	return NOVEL_STATUS[getLocale()][statusKey as keyof typeof NOVEL_STATUS['zh-CN']] ?? statusKey;
}

/** 获取章节卡片状态显示文本 */
export function getCorkboardStatusText(statusKey: string): string {
	return CORKBOARD_STATUS[getLocale()][statusKey as keyof typeof CORKBOARD_STATUS['zh-CN']] ?? statusKey;
}

/** 获取所有章节卡片状态的 key 列表 */
export function getCorkboardStatusKeys(): string[] {
	return Object.keys(CORKBOARD_STATUS['zh-CN']);
}

// ==========================================
// 默认文件名/标签/类型的语言映射
// ==========================================
const DEFAULT_NAMES = {
	'zh-CN': {
		foreshadowingFileName: '伏笔',
		timelineFileName: '时间线',
		taskFileName: '限时任务',
		novelInfoFileName: '作品信息',
		loreFolderName: '设定',
		seriesLoreFolderName: '系列',
		homepageWelcome: '欢迎回到创作中心',
	},
	'zh-TW': {
		foreshadowingFileName: '伏筆',
		timelineFileName: '時間線',
		taskFileName: '限時任務',
		novelInfoFileName: '作品資訊',
		loreFolderName: '設定',
		seriesLoreFolderName: '系列',
		homepageWelcome: '歡迎回到創作中心',
	},
	'en': {
		foreshadowingFileName: 'Foreshadowing',
		timelineFileName: 'Timeline',
		taskFileName: 'Time-limited Task',
		novelInfoFileName: 'Novel Info',
		loreFolderName: 'Lore',
		seriesLoreFolderName: 'Series',
		homepageWelcome: 'Welcome back to your creative space',
	},
	'ja': {
		foreshadowingFileName: '伏線',
		timelineFileName: 'タイムライン',
		taskFileName: '執筆タスク',
		novelInfoFileName: '作品情報',
		loreFolderName: '設定',
		seriesLoreFolderName: 'シリーズ',
		homepageWelcome: '執筆ダッシュボードへようこそ',
	},
} as const;

const DEFAULT_TAGS = {
	'zh-CN': ['人物', '情节', '世界观', '道具', '线索'],
	'zh-TW': ['人物', '情節', '世界觀', '道具', '線索'],
	'en': ['Character', 'Plot', 'Worldbuilding', 'Artifact', 'Clue'],
	'ja': ['人物', 'プロット', '世界観', 'アイテム', '手がかり'],
} as const;

const DEFAULT_TYPES = {
	'zh-CN': ['主线', '支线', '回忆', '伏笔线', '暗线'],
	'zh-TW': ['主線', '支線', '回憶', '伏筆線', '暗線'],
	'en': ['Main', 'Subplot', 'Flashback', 'Foreshadowing', 'Hidden'],
	'ja': ['メイン', 'サブ', '回想', '伏線', '暗線'],
} as const;

/** 默认文件名键类型 */
export type DefaultFileNameKey = keyof typeof DEFAULT_NAMES['zh-CN'];

/** 获取当前语言的默认文件名 */
export function getDefaultFileName(field: DefaultFileNameKey): string {
	return DEFAULT_NAMES[getLocale()][field];
}

const LEGACY_DEFAULT_FILE_NAMES: Partial<Record<DefaultFileNameKey, readonly string[]>> = {
	taskFileName: ['榜单记录', 'Task'],
	foreshadowingFileName: ['伏笔'],
	timelineFileName: ['时间线'],
	novelInfoFileName: ['作品信息'],
	loreFolderName: ['设定'],
	seriesLoreFolderName: ['系列', 'Series'],
};

const DEFAULT_FILE_NAME_CANDIDATES_CACHE: Partial<Record<DefaultFileNameKey, string[]>> = {};

/** 获取所有语言的默认文件名候选列表（用于文件查找的 fallback） */
export function getDefaultFileNameCandidates(field: DefaultFileNameKey): string[] {
	const cached = DEFAULT_FILE_NAME_CANDIDATES_CACHE[field];
	if (cached) return cached;

	const seen = new Set<string>();
	const candidates: string[] = [];
	for (const names of Object.values(DEFAULT_NAMES)) {
		const value = names[field];
		if (!seen.has(value)) {
			seen.add(value);
			candidates.push(value);
		}
	}
	const legacy = LEGACY_DEFAULT_FILE_NAMES[field];
	if (legacy) {
		for (const name of legacy) {
			if (!seen.has(name)) {
				seen.add(name);
				candidates.push(name);
			}
		}
	}
	DEFAULT_FILE_NAME_CANDIDATES_CACHE[field] = candidates;
	return candidates;
}

/**
 * 根据当前语言覆盖默认设置中的中文值
 * 仅在首次安装（无旧数据）时使用
 */
export function getLocalizedDefaults(locale?: Locale): {
	foreshadowingFileName: string;
	timelineFileName: string;
	taskFileName: string;
	novelInfoFileName: string;
	loreFolderName: string;
	seriesLoreFolderName: string;
	homepageWelcome: string;
	defaultTags: string[];
	defaultTypes: string[];
} {
	const effectiveLocale = locale || getLocale();
	return {
		foreshadowingFileName: DEFAULT_NAMES[effectiveLocale].foreshadowingFileName,
		timelineFileName: DEFAULT_NAMES[effectiveLocale].timelineFileName,
		taskFileName: DEFAULT_NAMES[effectiveLocale].taskFileName,
		novelInfoFileName: DEFAULT_NAMES[effectiveLocale].novelInfoFileName,
		loreFolderName: DEFAULT_NAMES[effectiveLocale].loreFolderName,
		seriesLoreFolderName: DEFAULT_NAMES[effectiveLocale].seriesLoreFolderName,
		homepageWelcome: DEFAULT_NAMES[effectiveLocale].homepageWelcome,
		defaultTags: DEFAULT_TAGS[effectiveLocale].slice(),
		defaultTypes: DEFAULT_TYPES[effectiveLocale].slice(),
	};
}
