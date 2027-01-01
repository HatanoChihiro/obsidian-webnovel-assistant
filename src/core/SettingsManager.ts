import { showWarningNotice } from '../services/PluginNoticeService';
import { Logger } from '../utils/Logger';
import { t } from '../i18n';
import { detectLocale } from '../i18n';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import { getLocalizedDefaults } from '../i18n/data-keys';
import type { AccurateCountSettings, ImmersiveModeSettings, ObsSettings } from '../types/settings';
import type { TaskSettings } from '../types/task';
import { VALIDATION_RULES, FLAT_OBS_KEYS, FLAT_IMMERSIVE_KEYS } from '../constants';
import type { ValidationResult } from '../utils/validation';
import { JsonSnapshotStore } from '../utils/JsonSnapshotStore';
import { getPluginDir } from '../utils/platform';
import {
	cleanupOrphanTempFiles,
	tryWriteVaultFileAtomically
} from '../utils/atomicFileWrite';
import { normalizeLoreTemplateHistory } from '../services/LoreTemplateService';
import { sanitizeWorkbenchSearchHistory } from '../services/WorkbenchFilterIndex';
import {
	sanitizeManuscriptChapterOverrides,
	sanitizeManuscriptPosition,
	sanitizeManuscriptVisibleStatuses,
	sanitizeWorkManuscriptPositions
} from '../services/ImmersiveManuscriptManager';
import { sanitizeMobileAuxPanelState, sanitizeMobileCutoutOffset } from '../services/MobileImmersivePanelGeometry';
import { sanitizeMobileDashboardItems } from '../services/MobileDashboardStats';

/**
 * 验证规则接口（支持嵌套路径）
 */
interface ValidationRule {
	path: string;
	validate: (value: unknown) => boolean;
	getErrorMessage: () => string;
}

/**
 * 需要保留的旧数据键（不属于 AccurateCountSettings 但需要保留用于兼容）
 */
const STALE_KEYS = new Set([
	'cacheData', 'dailyHistory', 'openNotes', 'enableMobileFocusTimer',
	...FLAT_OBS_KEYS, ...FLAT_IMMERSIVE_KEYS
]);

const BACKUP_MIN_INTERVAL_MS = 10 * 60 * 1000;
const ORPHAN_TEMP_FILE_PATTERN = /^data\.json.*\.tmp$/;

interface SettingsManagerPersistenceOptions {
	now?: () => number;
	backupIntervalMs?: number;
}

interface DataFilePaths {
	dir: string;
	dataPath: string;
	backupPath: string;
}

/**
 * 设置管理器
 * 负责设置的加载、保存、验证和迁移
 */
export class SettingsManager {
	private plugin: WebNovelAssistantPlugin;
	private settings: AccurateCountSettings;
	private defaultSettings: AccurateCountSettings;

	private store: JsonSnapshotStore<Record<string, unknown>>;
	private loadFailed = false;
	private hasLoaded = false;
	private lastHealthySerialized: string | null = null;
	private lastBackedUpContent: string | null = null;
	private lastBackupAt = 0;
	private lastHealthyMetrics: { historyCount: number; notesCount: number; hasCustomWorkspace: boolean } | null = null;
	private nowFn: () => number;
	private backupIntervalMs: number;

	private validationRules: ValidationRule[] = [
		{
			path: 'obs.obsPort',
			validate: (port) => {
				const p = Number(port);
				return !isNaN(p) && p >= VALIDATION_RULES.PORT_RANGE.min && p <= VALIDATION_RULES.PORT_RANGE.max;
			},
			getErrorMessage: () => t('notice.port-range-invalid', { min: String(VALIDATION_RULES.PORT_RANGE.min), max: String(VALIDATION_RULES.PORT_RANGE.max) })
		},
		{
			path: 'idleTimeoutThreshold',
			validate: (timeout) => {
				const t = Number(timeout);
				const min = VALIDATION_RULES.IDLE_TIMEOUT_RANGE.min * 1000;
				const max = VALIDATION_RULES.IDLE_TIMEOUT_RANGE.max * 1000;
				return !isNaN(t) && t >= min && t <= max;
			},
			getErrorMessage: () => t('validation.range', { fieldName: t('validation.idle-timeout'), min: String(VALIDATION_RULES.IDLE_TIMEOUT_RANGE.min), max: String(VALIDATION_RULES.IDLE_TIMEOUT_RANGE.max) })
		},
		{
			path: 'noteOpacity',
			validate: (opacity) => {
				const o = Number(opacity);
				return !isNaN(o) && o >= VALIDATION_RULES.OPACITY_RANGE.min && o <= VALIDATION_RULES.OPACITY_RANGE.max;
			},
			getErrorMessage: () => t('validation.range', { fieldName: t('validation.opacity'), min: String(VALIDATION_RULES.OPACITY_RANGE.min), max: String(VALIDATION_RULES.OPACITY_RANGE.max) })
		},
		{
			path: 'obs.obsOverlayOpacity',
			validate: (opacity) => {
				const o = Number(opacity);
				return !isNaN(o) && o >= 0 && o <= VALIDATION_RULES.OPACITY_RANGE.max;
			},
			getErrorMessage: () => t('validation.range', { fieldName: t('validation.opacity'), min: '0', max: String(VALIDATION_RULES.OPACITY_RANGE.max) })
		},
		{
			path: 'defaultGoal',
			validate: (goal) => {
				const g = Number(goal);
				return !isNaN(g) && g >= VALIDATION_RULES.MIN_GOAL;
			},
			getErrorMessage: () => t('validation.please-fill', { fieldName: t('setting.default-chapter-goal') })
		},
		{
			path: 'immersive.pomodoroInterval',
			validate: (interval) => {
				const val = Number(interval);
				return Number.isFinite(val) && Number.isInteger(val) && val >= VALIDATION_RULES.IMMERSIVE_POMODORO_INTERVAL.min && val <= VALIDATION_RULES.IMMERSIVE_POMODORO_INTERVAL.max;
			},
			getErrorMessage: () => t('validation.range', {
				fieldName: t('validation.pomodoro-interval'),
				min: String(VALIDATION_RULES.IMMERSIVE_POMODORO_INTERVAL.min),
				max: String(VALIDATION_RULES.IMMERSIVE_POMODORO_INTERVAL.max)
			})
		},
		{
			path: 'immersive.mobileCutoutLeftOffset',
			validate: (offset) => {
				const val = Number(offset);
				return Number.isFinite(val) && val >= VALIDATION_RULES.IMMERSIVE_MOBILE_CUTOUT_OFFSET.min && val <= VALIDATION_RULES.IMMERSIVE_MOBILE_CUTOUT_OFFSET.max;
			},
			getErrorMessage: () => t('validation.range', {
				fieldName: t('setting.immersive-mobile-cutout-offset'),
				min: String(VALIDATION_RULES.IMMERSIVE_MOBILE_CUTOUT_OFFSET.min),
				max: String(VALIDATION_RULES.IMMERSIVE_MOBILE_CUTOUT_OFFSET.max)
			})
		}
	];

	constructor(
		plugin: WebNovelAssistantPlugin,
		defaultSettings: AccurateCountSettings,
		options?: SettingsManagerPersistenceOptions
	) {
		this.plugin = plugin;
		this.defaultSettings = this.adjustDefaultsForLocale(defaultSettings);
		this.settings = { ...this.defaultSettings };
		this.nowFn = options?.now ?? (() => Date.now());
		this.backupIntervalMs = options?.backupIntervalMs ?? BACKUP_MIN_INTERVAL_MS;

		this.store = new JsonSnapshotStore<Record<string, unknown>>({
			write: async (content) => {
				const snapshot = JSON.parse(content) as Record<string, unknown>;
				const nextMetrics = this.extractDataMetrics(snapshot);
				if (this.isSuspiciousDataReset(nextMetrics)) {
					if (this.lastHealthySerialized) {
						await this.writeBackupSafely(this.lastHealthySerialized, true);
						await this.writeEmergencyBackupSafely('recovery', this.lastHealthySerialized);
					}
					Logger.error('[SettingsManager] 检测到疑似异常重置（核心历史/便签数据骤降为空），已自动备份并阻止覆盖 data.json');
					showWarningNotice(t('notice.save-settings-failed'));
					return false;
				}
				if (this.lastHealthySerialized) {
					await this.writeThrottledBackupBeforeSave(this.lastHealthySerialized);
				}
				await this.persistPrimaryData(snapshot);
				this.lastHealthySerialized = content;
				this.lastHealthyMetrics = nextMetrics;
			},
			getSnapshot: () => {
				if (this.plugin.settings) {
					this.settings = this.plugin.settings;
				}
				this.stripStaleKeys(this.settings as unknown as Record<string, unknown>);
				return { ...this.settings };
			},
			onError: (error) => {
				Logger.error('[SettingsManager] 保存数据失败:', error);
				showWarningNotice(t('notice.save-settings-failed'));
			}
		});
	}

	/**
	 * 根据当前语言调整默认设置（仅影响首次安装时的默认值，不覆盖已有用户数据）
	 */
	private adjustDefaultsForLocale(defaults: AccurateCountSettings): AccurateCountSettings {
		const locale = detectLocale();
		if (locale === 'zh-CN') return defaults;

		const adjusted = { ...defaults };
		const localized = getLocalizedDefaults(locale);

		// 调整文件名/文件夹名默认值
		adjusted.novelInfo = { ...defaults.novelInfo, fileName: localized.novelInfoFileName };
		adjusted.foreshadowing = { ...defaults.foreshadowing, fileName: localized.foreshadowingFileName };
		adjusted.timeline = { ...defaults.timeline, fileName: localized.timelineFileName };
		adjusted.task = { ...defaults.task, fileName: localized.taskFileName };
		adjusted.loreFolderName = localized.loreFolderName;
		adjusted.seriesLoreFolderName = localized.seriesLoreFolderName;

		// 调整标签/类型默认值
		adjusted.foreshadowing = { ...adjusted.foreshadowing, defaultTags: localized.defaultTags };
		adjusted.timeline = { ...adjusted.timeline, defaultTypes: localized.defaultTypes };

		// 调整章节命名规则默认值
		if (adjusted.chapterNamingRules && locale === 'zh-TW') {
			adjusted.chapterNamingRules = [
				{ name: '阿拉伯數字（第1章、第01章）', pattern: '^(?:第(\\d+)[章节節回卷部册冊篇]?|第?(\\d+)[章节節回卷部册冊篇])', enabled: true },
				{ name: '中文數字（第一章、第二章）', pattern: '^(?:第([零一二三四五六七八九十百千万萬壹贰貳叁參肆伍陆陸柒捌玖拾佰仟〇]+)[章节節回卷部册冊篇]?|第?([零一二三四五六七八九十百千万萬壹贰貳叁參肆伍陆陸柒捌玖拾佰仟〇]+)[章节節回卷部册冊篇])', enabled: true },
				{ name: '純數字及標題（1、01、001 標題）', pattern: '^(\\d+)(?:[ \\-].*)?$', enabled: true },
				{ name: '英文章節 (Chapter 1, Ch.1)', pattern: '^[Cc]h(?:apter)?\\.?\\s*(\\d+)', enabled: false },
				{ name: '全能括號 ( (1)、【30】 )', pattern: '^[（\\(【「{]([0-9零一二三四五六七八九十百千万萬]+)[）\\)】」}]', enabled: false },
			];
		} else if (adjusted.chapterNamingRules && locale === 'ja') {
			adjusted.chapterNamingRules = [
				{ name: 'アラビア数字（第1話、第1章、第01章）', pattern: '^(?:第(\\d+)[話章节節回卷巻部册冊篇]?|第?(\\d+)[話章节節回卷巻部册冊篇])', enabled: true },
				{ name: '漢数字（第一話、第一章、第二章）', pattern: '^(?:第([零一二三四五六七八九十百千万萬壹贰貳叁參肆伍陆陸柒捌玖拾佰仟〇]+)[話章节節回卷巻部册冊篇]?|第?([零一二三四五六七八九十百千万萬壹贰貳叁參肆伍陆陸柒捌玖拾佰仟〇]+)[話章节節回卷巻部册冊篇])', enabled: true },
				{ name: '数字とタイトル（1、01、001 タイトル）', pattern: '^(\\d+)(?:[ \\-].*)?$', enabled: true },
				{ name: '英文章（Chapter 1、Ch.1）', pattern: '^[Cc]h(?:apter)?\\.?\\s*(\\d+)', enabled: false },
				{ name: '括弧付き番号（(1)、【30】）', pattern: '^[（\\(【「{]([0-9零一二三四五六七八九十百千万萬]+)[）\\)】」}]', enabled: false },
			];
		} else if (adjusted.chapterNamingRules && locale === 'en') {
			// 对于非中文环境，提供英文版本的默认规则，并默认启用英文章节和全能括号
			adjusted.chapterNamingRules = [
				{ name: 'Arabic Numerals (Chinese Format)', pattern: '^(?:第(\\d+)[章节回卷部册篇]?|第?(\\d+)[章节回卷部册篇])', enabled: false },
				{ name: 'Chinese Numerals (Chinese Format)', pattern: '^(?:第([零一二三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟萬〇]+)[章节回卷部册篇]?|第?([零一二三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟萬〇]+)[章节回卷部册篇])', enabled: false },
				{ name: 'Pure Numbers & Titles (1, 01, 001 Title)', pattern: '^(\\d+)(?:[ \\-].*)?$', enabled: true },
				{ name: 'English Chapters (Chapter 1, Ch.1)', pattern: '^[Cc]h(?:apter)?\\.?\\s*(\\d+)', enabled: true },
				{ name: 'Universal Brackets ( (1), 【30】 )', pattern: '^[（\\(【「{]([0-9零一二三四五六七八九十百千万]+)[）\\)】」}]', enabled: true },
			];
		}
		return adjusted;
	}

	private buildNormalizedSettings(data: unknown): AccurateCountSettings {
		let normalized = this.mergeSettings((data || {}) as Record<string, unknown>);
		normalized = this.migrateSettings(normalized, data);
		// 从内存对象中剥离扁平键（deepMerge 会把旧数据的扁平键合并为顶层属性）
		this.stripStaleKeys(normalized as unknown as Record<string, unknown>);
		return normalized;
	}

	public hasLoadFailed(): boolean {
		return this.loadFailed;
	}

	public isHealthy(): boolean {
		return this.hasLoaded && !this.loadFailed;
	}

	public async writeLocalRescueBackup(tag = 'cloud-restore'): Promise<string | null> {
		if (!this.isHealthy()) {
			return null;
		}
		const paths = this.getDataFilePaths();
		if (!paths) {
			return null;
		}
		const serialized = JSON.stringify(this.settings);
		await this.writeBackupSafely(serialized, true);
		const safeTag = tag.replace(/[^a-zA-Z0-9_-]/g, '') || 'cloud-restore';
		const dir = getPluginDir(this.plugin);
		const rescuePath = `${dir}/data.json.${safeTag}-${this.nowFn()}.bak`;
		await this.writeRawFileSafely(rescuePath, serialized);
		if (safeTag !== 'cloud-data-sync') {
			await this.pruneLocalRescueBackups(safeTag, 3);
		}
		return rescuePath;
	}

	/**
	 * 清理插件目录下同 tag 的本地救援备份，仅保留最新 keepLatest 份（0 表示全部清理）。
	 * 绝不触碰主数据文件 data.json 或常规滚动备份 data.json.bak。
	 */
	public async pruneLocalRescueBackups(tag: string, keepLatest = 0): Promise<number> {
		const paths = this.getDataFilePaths();
		const adapter = this.plugin?.app?.vault?.adapter;
		if (
			!paths ||
			!adapter ||
			typeof adapter.list !== 'function' ||
			typeof adapter.remove !== 'function'
		) {
			return 0;
		}
		const safeTag = tag.replace(/[^a-zA-Z0-9_-]/g, '');
		if (!safeTag) return 0;

		const prefix = `data.json.${safeTag}-`;
		const suffix = '.bak';
		let listed: { files: string[]; folders: string[] };
		try {
			listed = await adapter.list(paths.dir);
		} catch (error) {
			Logger.warn(`[SettingsManager] 列出插件目录救援备份失败:`, error);
			return 0;
		}

		const matches: Array<{ path: string; ts: number }> = [];
		for (const filePath of listed.files) {
			const normalized = filePath.replace(/\\/g, '/');
			const slash = normalized.lastIndexOf('/');
			const filename = slash >= 0 ? normalized.slice(slash + 1) : normalized;
			if (!filename.startsWith(prefix) || !filename.endsWith(suffix)) {
				continue;
			}
			const tsPart = filename.slice(prefix.length, -suffix.length);
			if (!/^\d+$/.test(tsPart)) continue;
			const ts = Number.parseInt(tsPart, 10);
			if (!Number.isFinite(ts)) continue;
			matches.push({ path: filePath, ts });
		}

		const keepCount = Math.max(0, Math.floor(keepLatest));
		if (matches.length <= keepCount) {
			return 0;
		}

		matches.sort((a, b) => b.ts - a.ts);
		const toRemove = matches.slice(keepCount);
		let removed = 0;
		for (const item of toRemove) {
			try {
				await adapter.remove(item.path);
				removed += 1;
			} catch (error) {
				Logger.warn(`[SettingsManager] 清理旧救援备份 ${item.path} 失败:`, error);
			}
		}
		return removed;
	}

	private getDataFilePaths(): DataFilePaths | null {
		const adapter = this.plugin?.app?.vault?.adapter;
		const configDir = this.plugin?.app?.vault?.configDir;
		const manifest = this.plugin?.manifest;
		if (
			!adapter ||
			typeof adapter.exists !== 'function' ||
			typeof adapter.read !== 'function' ||
			typeof adapter.write !== 'function' ||
			typeof configDir !== 'string' ||
			!manifest
		) {
			return null;
		}
		const dir = getPluginDir(this.plugin);
		return {
			dir,
			dataPath: `${dir}/data.json`,
			backupPath: `${dir}/data.json.bak`
		};
	}

	private isAllZeroBytes(raw: string): boolean {
		if (!raw || raw.length === 0) return false;
		for (let i = 0; i < raw.length; i++) {
			if (raw.charCodeAt(i) !== 0) return false;
		}
		return true;
	}

	private parseHealthySettingsRaw(raw: string): Record<string, unknown> | null {
		if (!raw || this.isAllZeroBytes(raw)) return null;
		try {
			const parsed: unknown = JSON.parse(raw);
			if (this.isNonEmptyRecord(parsed) && this.hasRecognizedSettingsKey(parsed)) {
				return parsed;
			}
		} catch {
			return null;
		}
		return null;
	}

	private async writeRawFileSafely(relativePath: string, content: string): Promise<void> {
		const adapter = this.plugin.app.vault.adapter;
		const wroteAtomically = await tryWriteVaultFileAtomically(
			adapter,
			relativePath,
			content
		);
		if (!wroteAtomically) {
			await adapter.write(relativePath, content);
		}
	}

	private async persistPrimaryData(snapshot: Record<string, unknown>): Promise<void> {
		await this.plugin.saveData(snapshot);
	}

	private isNonEmptyRecord(value: unknown): value is Record<string, unknown> {
		return Boolean(
			value &&
			typeof value === 'object' &&
			!Array.isArray(value) &&
			Object.keys(value as Record<string, unknown>).length > 0
		);
	}

	private hasRecognizedSettingsKey(data: Record<string, unknown>): boolean {
		for (const key of Object.keys(this.defaultSettings)) {
			if (key in data) return true;
		}
		if (
			'ranking' in data ||
			'dailyHistory' in data ||
			'noteColors' in data ||
			'immersiveShowRankingProgress' in data
		) {
			return true;
		}
		for (const key of FLAT_IMMERSIVE_KEYS) {
			if (key in data) return true;
		}
		for (const key of FLAT_OBS_KEYS) {
			if (key in data) return true;
		}
		return false;
	}

	private async tryReadBackup(): Promise<Record<string, unknown> | null> {
		const paths = this.getDataFilePaths();
		if (!paths) return null;
		const adapter = this.plugin.app.vault.adapter;
		try {
			if (!(await adapter.exists(paths.backupPath))) return null;
			const raw = await adapter.read(paths.backupPath);
			if (this.isAllZeroBytes(raw)) {
				Logger.warn('[SettingsManager] 检测到备份文件 data.json.bak 全零损坏（常见于异常断电）');
				return null;
			}
			return this.parseHealthySettingsRaw(raw);
		} catch (error) {
			Logger.warn('[SettingsManager] 读取 data.json.bak 备份失败:', error);
			return null;
		}
	}

	private extractDataMetrics(data: Record<string, unknown>): {
		historyCount: number;
		notesCount: number;
		hasCustomWorkspace: boolean;
	} {
		const rawHistory = data.historyData;
		const historyCount = rawHistory && typeof rawHistory === 'object' && !Array.isArray(rawHistory)
			? Object.keys(rawHistory).length
			: 0;
		const notesCount = Array.isArray(data.notesData) ? data.notesData.length : 0;
		const hasCustomWorkspace = Array.isArray(data.workspaceFolders)
			&& data.workspaceFolders.length > 0
			&& JSON.stringify(data.workspaceFolders) !== JSON.stringify(this.defaultSettings.workspaceFolders);
		return { historyCount, notesCount, hasCustomWorkspace };
	}

	private isSuspiciousDataReset(nextMetrics: {
		historyCount: number;
		notesCount: number;
		hasCustomWorkspace: boolean;
	}): boolean {
		if (!this.lastHealthyMetrics) return false;
		if (this.lastHealthyMetrics.historyCount > 0 && nextMetrics.historyCount === 0) {
			return true;
		}
		if (
			this.lastHealthyMetrics.notesCount > 0 &&
			this.lastHealthyMetrics.hasCustomWorkspace &&
			nextMetrics.notesCount === 0 &&
			!nextMetrics.hasCustomWorkspace
		) {
			return true;
		}
		return false;
	}

	private formatBackupTimestamp(): string {
		const now = new Date();
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	}

	private async writeEmergencyBackupSafely(prefix: 'recovery' | 'corrupted', rawContent: string): Promise<void> {
		const paths = this.getDataFilePaths();
		if (!paths || !rawContent) return;
		const emergencyPath = `${paths.dir}/data.json.${prefix}-${this.formatBackupTimestamp()}.bak`;
		try {
			await this.writeRawFileSafely(emergencyPath, rawContent);
		} catch (error) {
			Logger.warn(`[SettingsManager] 写入紧急备份 ${emergencyPath} 失败:`, error);
		}
	}

	private async preserveCorruptedDataFileSafely(): Promise<void> {
		const paths = this.getDataFilePaths();
		if (!paths) return;
		try {
			const adapter = this.plugin.app.vault.adapter;
			if (!(await adapter.exists(paths.dataPath))) return;
			const rawDisk = await adapter.read(paths.dataPath);
			if (this.isAllZeroBytes(rawDisk)) {
				Logger.warn(`[SettingsManager] 检测到 data.json 全零字节损坏（常见于异常断电），长度 ${rawDisk.length} 字节`);
			}
			if (rawDisk && rawDisk.length > 0) {
				await this.writeEmergencyBackupSafely('corrupted', rawDisk);
			}
		} catch (error) {
			Logger.warn('[SettingsManager] 保留损坏 data.json 残片失败:', error);
		}
	}

	private async writeBackupSlotSafely(slotPath: string, serialized: string): Promise<boolean> {
		if (!serialized || this.isAllZeroBytes(serialized) || !serialized.trimStart().startsWith('{')) {
			return false;
		}
		try {
			await this.writeRawFileSafely(slotPath, serialized);
			return true;
		} catch (error) {
			Logger.warn(`[SettingsManager] 写入备份文件 ${slotPath} 失败:`, error);
			return false;
		}
	}

	private async writeBackupSafely(serialized: string, force = false): Promise<void> {
		const paths = this.getDataFilePaths();
		if (!paths || !serialized) return;
		if (!force && serialized === this.lastBackedUpContent) return;
		if (await this.writeBackupSlotSafely(paths.backupPath, serialized)) {
			this.lastBackedUpContent = serialized;
			this.lastBackupAt = this.nowFn();
		}
	}

	/**
	 * 节流写入唯一本地原子备份 data.json.bak，避免高频保存时反复触碰备份文件。
	 */
	private async writeThrottledBackupBeforeSave(serialized: string): Promise<void> {
		if (!serialized || serialized === this.lastBackedUpContent) return;
		const now = this.nowFn();
		if (this.lastBackupAt === 0 || now - this.lastBackupAt >= this.backupIntervalMs) {
			await this.writeBackupSafely(serialized);
		}
	}

	private async ensureStartupBackupHealthy(startupSnapshot: string): Promise<void> {
		const paths = this.getDataFilePaths();
		if (!paths || !startupSnapshot || !this.isHealthy()) return;
		const adapter = this.plugin.app.vault.adapter;
		const now = this.nowFn();

		try {
			const exists = await adapter.exists(paths.backupPath);
			if (!exists) {
				if (this.isHealthy() && (await this.writeBackupSlotSafely(paths.backupPath, startupSnapshot))) {
					this.lastBackedUpContent = startupSnapshot;
					this.lastBackupAt = now;
				}
				return;
			}
			const raw = await adapter.read(paths.backupPath);
			if (this.parseHealthySettingsRaw(raw)) {
				if (raw === startupSnapshot) {
					this.lastBackedUpContent = startupSnapshot;
					this.lastBackupAt = now;
				}
			} else if (this.isHealthy() && (await this.writeBackupSlotSafely(paths.backupPath, startupSnapshot))) {
				this.lastBackedUpContent = startupSnapshot;
				this.lastBackupAt = now;
				Logger.warn('[SettingsManager] 启动检测到 data.json.bak 损坏，已使用当前健康配置修复');
			}
		} catch (error) {
			Logger.warn('[SettingsManager] 检查备份 data.json.bak 失败:', error);
		}
	}

	private async restoreFromBackupData(backup: Record<string, unknown>): Promise<AccurateCountSettings> {
		let restored = this.buildNormalizedSettings(backup);
		const validation = this.validateSettings(restored);
		if (!validation.valid) {
			restored = this.fixInvalidSettings(restored);
		}
		this.settings = restored;
		this.plugin.settings = restored;
		this.loadFailed = false;
		this.hasLoaded = true;
		const serialized = JSON.stringify(this.settings);
		this.lastHealthySerialized = serialized;
		this.lastHealthyMetrics = this.extractDataMetrics(this.settings as unknown as Record<string, unknown>);
		this.store.markClean(this.settings as unknown as Record<string, unknown>);
		await this.persistPrimaryData({ ...this.settings });
		Logger.warn('[SettingsManager] 已从 data.json.bak 自动恢复作者数据');
		return this.settings;
	}

	private scheduleStartupMaintenance(task: () => Promise<void>): void {
		const workspace = this.plugin?.app?.workspace;
		if (workspace && typeof workspace.onLayoutReady === 'function') {
			workspace.onLayoutReady(() => {
				if (this.plugin.isUnloading) return;
				const timer = window.setTimeout(() => {
					if (this.plugin.isUnloading) return;
					void task().catch(() => {});
				}, 2000);
				if (typeof this.plugin.register === 'function') {
					this.plugin.register(() => window.clearTimeout(timer));
				}
			});
			return;
		}
		void task().catch(() => {});
	}

	async loadSettings(): Promise<AccurateCountSettings> {
		const paths = this.getDataFilePaths();
		if (paths) {
			this.scheduleStartupMaintenance(() => cleanupOrphanTempFiles(
				this.plugin.app.vault.adapter,
				paths.dir,
				ORPHAN_TEMP_FILE_PATTERN
			));
		}
		try {
			const data: unknown = await this.plugin.loadData();

			if (!this.isNonEmptyRecord(data)) {
				const dataFileExists = paths ? await this.plugin.app.vault.adapter.exists(paths.dataPath) : false;
				if (dataFileExists) {
					const backup = await this.tryReadBackup();
					if (backup) {
						await this.preserveCorruptedDataFileSafely();
						return await this.restoreFromBackupData(backup);
					}
					Logger.warn('[SettingsManager] 检测到已存在的 data.json 为空或无效，且无可用备份，已启用防覆盖写保护');
					showWarningNotice(t('notice.load-settings-failed'));
					this.loadFailed = true;
					this.settings = this.mergeSettings({});
					this.store.markClean(this.settings as unknown as Record<string, unknown>);
					return this.settings;
				}
				if (paths) {
					const backup = await this.tryReadBackup();
					if (backup) {
						return await this.restoreFromBackupData(backup);
					}
				}
			}

			this.settings = this.buildNormalizedSettings(data);
			this.loadFailed = false;
			this.hasLoaded = true;

			const validation = this.validateSettings(this.settings);
			if (!validation.valid) {
				this.store.markClean(this.settings as unknown as Record<string, unknown>);
				Logger.warn('[SettingsManager] 设置验证失败:', validation.errors);
				this.settings = this.fixInvalidSettings(this.settings);
				const fixedSerialized = JSON.stringify(this.settings);
				this.lastHealthySerialized = fixedSerialized;
				this.lastHealthyMetrics = this.extractDataMetrics(this.settings as unknown as Record<string, unknown>);
				await this.saveSettings();
				if (this.isNonEmptyRecord(data) && paths) {
					this.scheduleStartupMaintenance(() => this.ensureStartupBackupHealthy(fixedSerialized));
				}
				return this.settings;
			}

			const serialized = JSON.stringify(this.settings);
			this.store.markClean(this.settings as unknown as Record<string, unknown>, serialized);

			if (this.isNonEmptyRecord(data)) {
				this.lastHealthySerialized = serialized;
				this.lastHealthyMetrics = this.extractDataMetrics(this.settings as unknown as Record<string, unknown>);
				if (paths) {
					this.scheduleStartupMaintenance(() => this.ensureStartupBackupHealthy(serialized));
				}
			}

			return this.settings;
		} catch (error) {
			Logger.error('[SettingsManager] 加载设置失败:', error);
			const backup = await this.tryReadBackup();
			if (backup) {
				await this.preserveCorruptedDataFileSafely();
				return await this.restoreFromBackupData(backup);
			}
			showWarningNotice(t('notice.load-settings-failed'));
			this.loadFailed = true;
			this.settings = this.mergeSettings({});
			this.store.markClean(this.settings as unknown as Record<string, unknown>);
			return this.settings;
		}
	}

	/**
	 * 从磁盘热重载外部同步工具写入的设置，不触发写回以避免多端同步死循环
	 */
	public async reloadExternalSettings(): Promise<boolean> {
		if (this.store.isDirty()) return false;

		let data: unknown;
		try {
			data = await this.plugin.loadData();
		} catch (error) {
			Logger.warn('[SettingsManager] 外部设置重载失败，保留当前内存状态:', error);
			return false;
		}

		// 二次检查：防止 await loadData() 期间本地刚发起新的保存（如退出沉浸模式连续落盘）
		if (this.store.isDirty()) return false;

		if (!this.isNonEmptyRecord(data) || !this.hasRecognizedSettingsKey(data)) {
			Logger.warn('[SettingsManager] 外部设置快照为空或缺少有效设置键，已忽略外部重载');
			return false;
		}

		let next = this.buildNormalizedSettings(data);
		const validation = this.validateSettings(next);
		if (!validation.valid) {
			Logger.warn('[SettingsManager] 外部设置验证失败，已在内存中修复:', validation.errors);
			next = this.fixInvalidSettings(next);
		}

		const current = this.plugin.settings ?? this.settings;
		this.stripStaleKeys(current as unknown as Record<string, unknown>);

		if (!this.loadFailed) {
			const currentHasHistory = Boolean(current.historyData && Object.keys(current.historyData).length > 0);
			const currentHasNotes = Array.isArray(current.notesData) && current.notesData.length > 0;
			const nextHasHistory = Boolean(next.historyData && Object.keys(next.historyData).length > 0);
			const nextHasNotes = Array.isArray(next.notesData) && next.notesData.length > 0;
			if (currentHasHistory && currentHasNotes && !nextHasHistory && !nextHasNotes) {
				Logger.warn('[SettingsManager] 外部设置快照同时清空了历史统计与便签数据，已拒绝覆盖');
				return false;
			}
		}

		if (!this.loadFailed && JSON.stringify(next) === JSON.stringify(current)) {
			return false;
		}

		this.loadFailed = false;
		this.hasLoaded = true;
		this.settings = next;
		this.plugin.settings = next;
		this.lastHealthySerialized = JSON.stringify(this.settings);
		this.lastHealthyMetrics = this.extractDataMetrics(this.settings as unknown as Record<string, unknown>);
		this.store.markClean(this.settings as unknown as Record<string, unknown>);
		return true;
	}

	async saveSettings(): Promise<void> {
		if (!this.hasLoaded) {
			Logger.warn('[SettingsManager] 跳过保存：设置尚未完成初始加载，已启用防覆盖写保护');
			return;
		}
		if (this.loadFailed) {
			Logger.warn('[SettingsManager] 跳过保存：设置加载曾失败，已启用防覆盖写保护');
			return;
		}
		return this.store.save();
	}

	isDirty(): boolean {
		return this.store.isDirty();
	}

	getIsWriting(): boolean {
		return this.store.isWriting;
	}

	async flush(): Promise<void> {
		if (!this.hasLoaded) {
			Logger.warn('[SettingsManager] 跳过保存：设置尚未完成初始加载，已启用防覆盖写保护');
			return;
		}
		if (this.loadFailed) {
			Logger.warn('[SettingsManager] 跳过保存：设置加载曾失败，已启用防覆盖写保护');
			return;
		}
		await this.store.flush();
	}

	private getNestedValue(obj: unknown, path: string): unknown {
		const parts = path.split('.');
		let current: unknown = obj;
		for (const part of parts) {
			if (current === null || current === undefined || typeof current !== 'object') {
				return undefined;
			}
			current = (current as Record<string, unknown>)[part];
		}
		return current;
	}

	private setNestedValue(obj: Record<string, unknown>, path: string, value: unknown): void {
		const parts = path.split('.');
		let current: Record<string, unknown> = obj;
		for (let i = 0; i < parts.length - 1; i++) {
			if (!(parts[i] in current) || typeof current[parts[i]] !== 'object' || current[parts[i]] === null) {
				current[parts[i]] = {};
			}
			current = current[parts[i]] as Record<string, unknown>;
		}
		current[parts[parts.length - 1]] = value;
	}

	validateSettings(settings: Partial<AccurateCountSettings>): ValidationResult {
		const errors: string[] = [];
		for (const rule of this.validationRules) {
			const value = this.getNestedValue(settings, rule.path);
			if (value !== undefined && !rule.validate(value)) {
				errors.push(rule.getErrorMessage());
			}
		}
		return { valid: errors.length === 0, errors };
	}

	private fixInvalidSettings(settings: AccurateCountSettings): AccurateCountSettings {
		let fixed: AccurateCountSettings | null = null;
		for (const rule of this.validationRules) {
			const value = this.getNestedValue(fixed ?? settings, rule.path);
			if (value !== undefined && !rule.validate(value)) {
				if (!fixed) {
					fixed = JSON.parse(JSON.stringify(settings)) as AccurateCountSettings;
				}
				const defaultValue = this.getNestedValue(this.defaultSettings, rule.path);
				this.setNestedValue(
					fixed as unknown as Record<string, unknown>,
					rule.path,
					defaultValue
				);
				const formatVal = (v: unknown): string => {
					if (typeof v === 'string') return v;
					if (typeof v === 'number' || typeof v === 'boolean') return String(v);
					return JSON.stringify(v);
				};
				const strVal = formatVal(value);
				const strDefault = formatVal(defaultValue);
				Logger.warn(`[SettingsManager] 修复无效设置: ${rule.path} = ${strVal} -> ${strDefault}`);
			}
		}
		return fixed ?? settings;
	}

	/**
	 * 从设置对象中剥离已废弃的扁平键
	 * deepMerge 会把旧数据的扁平键合并为顶层属性（TS看不见但JS能spread），必须显式清理
	 */
	private stripStaleKeys(obj: Record<string, unknown>): void {
		for (const key of STALE_KEYS) {
			if (key in obj) {
				delete obj[key];
			}
		}
	}

	private deepMerge<T extends Record<string, unknown>>(defaults: T, source: Partial<T>): T {
		const result = { ...defaults };
		for (const key of Object.keys(source) as (keyof T)[]) {
			const srcVal = source[key];
			const defVal = defaults[key];
			if (
				srcVal !== null &&
				typeof srcVal === 'object' &&
				!Array.isArray(srcVal) &&
				defVal !== null &&
				typeof defVal === 'object' &&
				!Array.isArray(defVal)
			) {
				result[key] = this.deepMerge(
					defVal as Record<string, unknown>,
					srcVal
				) as T[keyof T];
			} else if (srcVal !== undefined && srcVal !== null) {
				result[key] = srcVal as T[keyof T];
			}
		}
		return result;
	}

	/**
	 * 将默认设置与来源数据合并，返回完整的 AccurateCountSettings。
	 * 封装 deepMerge 的类型断言链，使调用方无需重复 as unknown as。
	 */
	private mergeSettings(source: Record<string, unknown>): AccurateCountSettings {
		return this.deepMerge(
			this.defaultSettings as unknown as Record<string, unknown>,
			source
		) as unknown as AccurateCountSettings;
	}

	private migrateSettings(
		settings: AccurateCountSettings,
		oldData: unknown
	): AccurateCountSettings {
		const migrated = settings;

		migrated.loreTemplateHistory = normalizeLoreTemplateHistory(migrated.loreTemplateHistory);
		migrated.workbenchSearchHistory = sanitizeWorkbenchSearchHistory(migrated.workbenchSearchHistory);
		migrated.showNotices = migrated.showNotices === true;
		if (typeof migrated.lastSeenReleaseNoteVersion !== 'string') {
			migrated.lastSeenReleaseNoteVersion = '';
		}

		if (oldData && typeof oldData === 'object' && 'ranking' in oldData) {
			const oldRanking = (oldData as Record<string, unknown>).ranking;
			if (oldRanking && typeof oldRanking === 'object') {
				migrated.task = this.deepMerge(
					this.defaultSettings.task as unknown as Record<string, unknown>,
					oldRanking
				) as unknown as TaskSettings;
			}
		}

		if (oldData && typeof oldData === 'object' && 'immersiveShowRankingProgress' in oldData) {
			const oldVal = (oldData as Record<string, unknown>).immersiveShowRankingProgress;
			if (oldVal !== undefined) {
				migrated.immersive.immersiveShowTaskProgress = Boolean(oldVal);
			}
		}

		if (oldData && typeof oldData === 'object' && 'noteColors' in oldData) {
			const noteColors = (oldData as { noteColors?: string[] }).noteColors;
			if (noteColors && Array.isArray(noteColors) && (!migrated.noteThemes || migrated.noteThemes.length === 0)) {
				migrated.noteThemes = noteColors.map((color: string) => ({
					bg: color,
					text: '#2C3E50'
				}));
			}
		}

		// 清理旧版 homepagePath 默认值，让 getHomepageFilePath() 动态推导到工作区下
		if (migrated.homepagePath === '创作主页.md') {
			migrated.homepagePath = '';
		}

		// 保证排版最大行宽默认非空，默认 700px
		if (migrated.typography) {
			if (!migrated.typography.maxLineWidth || migrated.typography.maxLineWidth.trim() === '') {
				migrated.typography.maxLineWidth = '700px';
			}
			if (!Number.isFinite(migrated.typography.bodyFontSize)) {
				migrated.typography.bodyFontSize = 16;
			} else {
				migrated.typography.bodyFontSize = Math.min(32, Math.max(12, migrated.typography.bodyFontSize));
			}
		}

		// 迁移：将旧的 timeline-view 组件 ID 替换为 wn-timeline-view
		const replaceTimelineView = (slots: string[]) => {
			const idx = slots.indexOf('timeline-view');
			if (idx !== -1) slots[idx] = 'wn-timeline-view';
		};
		if (migrated.immersive) {
			replaceTimelineView(migrated.immersive.immersiveTopSlots);
			replaceTimelineView(migrated.immersive.immersiveBottomSlots);
			replaceTimelineView(migrated.immersive.immersiveLeftSlots);
			replaceTimelineView(migrated.immersive.immersiveRightSlots);
		}

		// 清理弃用的沉浸模式设置字段
		if (migrated.immersive) {
			const obsoleteKeys = [
				'immersiveShowChapterList',
				'immersiveShowReference',
				'immersiveShowStickyNotes',
				'immersiveShowForeshadowing',
				'immersiveShowTimeline',
				'immersivePanelPosition',
				'immersiveShowRankingProgress'
			];
			for (const key of obsoleteKeys) {
				if (key in migrated.immersive) {
					delete (migrated.immersive as unknown as Record<string, unknown>)[key];
				}
			}

			// Migrate corkboard-view back to webnovel-corkboard for compatibility and remove deprecated webnovel-workbench from immersive slots
			const slotsKeys = ['immersiveTopSlots', 'immersiveBottomSlots', 'immersiveLeftSlots', 'immersiveRightSlots'] as const;
			for (const key of slotsKeys) {
				if (Array.isArray(migrated.immersive[key])) {
					migrated.immersive[key] = migrated.immersive[key]
						.map(slot => slot === 'corkboard-view' ? 'webnovel-corkboard' : slot)
						.filter(slot => slot !== 'webnovel-workbench');
				}
			}

			migrated.immersive.manuscriptModeEnabled = Boolean(migrated.immersive.manuscriptModeEnabled);
			migrated.immersive.manuscriptVisibleStatuses = sanitizeManuscriptVisibleStatuses(
				migrated.immersive.manuscriptVisibleStatuses
			);
			migrated.immersive.manuscriptChapterOverrides = sanitizeManuscriptChapterOverrides(
				migrated.immersive.manuscriptChapterOverrides
			);
			const sanitizedLast = sanitizeManuscriptPosition(migrated.immersive.lastManuscriptPosition);
			if (sanitizedLast) {
				migrated.immersive.lastManuscriptPosition = sanitizedLast;
			} else {
				delete migrated.immersive.lastManuscriptPosition;
			}
			migrated.immersive.workManuscriptPositions = sanitizeWorkManuscriptPositions(migrated.immersive.workManuscriptPositions);
			migrated.immersive.mobileAuxPanel = sanitizeMobileAuxPanelState(migrated.immersive.mobileAuxPanel);
			migrated.immersive.mobileDashboardItems = sanitizeMobileDashboardItems(migrated.immersive.mobileDashboardItems);
			const hasPersistedFloatingItems = Boolean(
				oldData && typeof oldData === 'object' && 'mobileFloatingStatsItems' in (oldData as Record<string, unknown>)
			);
			migrated.mobileFloatingStatsItems = sanitizeMobileDashboardItems(
				hasPersistedFloatingItems ? migrated.mobileFloatingStatsItems : migrated.immersive.mobileDashboardItems
			);
			if (typeof migrated.immersive.mobileCutoutAvoidance !== 'boolean') {
				migrated.immersive.mobileCutoutAvoidance = false;
			}
			migrated.immersive.mobileCutoutLeftOffset = sanitizeMobileCutoutOffset(migrated.immersive.mobileCutoutLeftOffset);
		}

		if (oldData && typeof oldData === 'object') {
			const old = oldData as Record<string, unknown>;
			const immersiveKeys = FLAT_IMMERSIVE_KEYS;

			let hasFlatImmersive = false;
			for (const key of immersiveKeys) {
				if (key in old) {
					hasFlatImmersive = true;
					break;
				}
			}

			if (hasFlatImmersive) {
				const immersive: Partial<ImmersiveModeSettings> = {};
				for (const key of immersiveKeys) {
					if (key in old) {
						(immersive as Record<string, unknown>)[key] = old[key];
					}
				}
				migrated.immersive = this.deepMerge(
					this.defaultSettings.immersive as unknown as Record<string, unknown>,
					immersive
				) as unknown as ImmersiveModeSettings;
			}

			const obsKeys = FLAT_OBS_KEYS;

			let hasFlatObs = false;
			for (const key of obsKeys) {
				if (key in old) {
					hasFlatObs = true;
					break;
				}
			}

			if (hasFlatObs) {
				const obs: Partial<ObsSettings> = {};
				for (const key of obsKeys) {
					if (key in old) {
						(obs as Record<string, unknown>)[key] = old[key];
					}
				}
				migrated.obs = this.deepMerge(
					this.defaultSettings.obs as unknown as Record<string, unknown>,
					obs
				) as unknown as ObsSettings;
			}
		}

		return migrated;
	}

	async updateSettings(partial: Partial<AccurateCountSettings>): Promise<void> {
		const plugin = this.plugin;
		this.hasLoaded = true;
		const current = plugin.settings || this.settings;
		const updated = this.deepMerge(
			current as unknown as Record<string, unknown>,
			partial
		) as unknown as AccurateCountSettings;
		const validation = this.validateSettings(updated);
		if (!validation.valid) {
			throw new Error(`设置验证失败: ${validation.errors.join(', ')}`);
		}

		this.settings = updated;
		plugin.settings = updated;
		await this.saveSettings();
	}
}
