import { TFile, parseYaml, stringifyYaml, type App } from 'obsidian';
import {
	DEFAULT_CLOUD_DATA_SYNC_CONFIG,
	type CloudBackupRestoreOptions,
	type CloudDataBackupPayload,
	type CloudDataSyncConfig,
	type CloudDataSyncDocConflict,
	type CloudDataSyncNoteConflict,
	type CloudDataSyncResult,
} from '../../types/cloudSnapshot';
import type { AccurateCountSettings, DailyStat, SnapshotSettings, StickyNoteState } from '../../types/settings';
import {
	WRITING_JOURNEY_YAML_KEY,
	parseWritingJourneyLog,
	type WritingJourneyEvent,
	type WritingJourneyLog,
} from '../../types/writingJourney';
import { sha256Hex } from './CloudCryptoHelper';
import { validateRelayChapterPath } from './CloudChapterRelayService';
import type { CloudDataBackupService } from './CloudDataBackupService';
import type { CloudSnapshotService } from './CloudSnapshotService';
import { Logger } from '../../utils/Logger';

export const CLOUD_DATA_SYNC_CONFIG_KEY = 'webnovel-assistant:cloud-data-sync:config';
export const CLOUD_DATA_SYNC_STATE_KEY = 'webnovel-assistant:cloud-data-sync:state';

const AUTO_SYNC_COOLDOWN_MS = 60_000;
const MAX_HISTORY_BASELINE_DAYS = 500;
const MAX_CORE_DOC_BASELINE_ENTRIES = 500;
const MAX_HOURLY_MS = 3_600_000;

interface ObsidianAppLocalStorageLike {
	loadLocalStorage?: (key: string) => unknown;
	saveLocalStorage?: (key: string, value: unknown) => void;
}

interface CoreDocBaselineEntry {
	digest: string;
	ts: number;
	syncedAt: number;
}

interface CloudDataSyncPersistedState {
	lastSyncedBackupKeyByCategory: {
		history?: string;
		notes?: string;
		coreDocs?: string;
		otherDocs?: string;
	};
	historyBaseline: Record<string, DailyStat>;
	notesBaseline: Record<string, string>;
	coreDocsBaseline: Record<string, CoreDocBaselineEntry>;
	otherDocsBaseline: Record<string, CoreDocBaselineEntry>;
	hasInitializedNotesBaseline: boolean;
	hasInitializedHistoryBaseline: boolean;
}

function emptyPersistedState(): CloudDataSyncPersistedState {
	return {
		lastSyncedBackupKeyByCategory: {},
		historyBaseline: {},
		notesBaseline: {},
		coreDocsBaseline: {},
		otherDocsBaseline: {},
		hasInitializedNotesBaseline: false,
		hasInitializedHistoryBaseline: false,
	};
}

function normalizeText(text: string): string {
	return text.replace(/\r\n/g, '\n');
}

function deepCloneJson<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function formatCopyTimestamp(ts: number): string {
	const d = new Date(ts);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function isFiniteNonNegative(val: unknown): number {
	return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

function compactDailyStat(stat: DailyStat): DailyStat {
	const result: DailyStat = {
		focusMs: isFiniteNonNegative(stat.focusMs),
		slackMs: isFiniteNonNegative(stat.slackMs),
		addedWords: isFiniteNonNegative(stat.addedWords),
	};
	if (Array.isArray(stat.hourlyFocus) && stat.hourlyFocus.some(v => isFiniteNonNegative(v) > 0)) {
		result.hourlyFocus = Array.from({ length: 24 }, (_, i) => isFiniteNonNegative(stat.hourlyFocus?.[i]));
	}
	if (Array.isArray(stat.hourlySlack) && stat.hourlySlack.some(v => isFiniteNonNegative(v) > 0)) {
		result.hourlySlack = Array.from({ length: 24 }, (_, i) => isFiniteNonNegative(stat.hourlySlack?.[i]));
	}
	return result;
}

function hourlyArraysEqual(a?: number[], b?: number[]): boolean {
	const hasA = Array.isArray(a) && a.some(v => isFiniteNonNegative(v) > 0);
	const hasB = Array.isArray(b) && b.some(v => isFiniteNonNegative(v) > 0);
	if (!hasA && !hasB) return true;
	if (hasA !== hasB) return false;
	for (let i = 0; i < 24; i++) {
		if (isFiniteNonNegative(a?.[i]) !== isFiniteNonNegative(b?.[i])) return false;
	}
	return true;
}

function dailyStatEquals(a: DailyStat, b: DailyStat): boolean {
	return (
		isFiniteNonNegative(a.focusMs) === isFiniteNonNegative(b.focusMs) &&
		isFiniteNonNegative(a.slackMs) === isFiniteNonNegative(b.slackMs) &&
		isFiniteNonNegative(a.addedWords) === isFiniteNonNegative(b.addedWords) &&
		hourlyArraysEqual(a.hourlyFocus, b.hourlyFocus) &&
		hourlyArraysEqual(a.hourlySlack, b.hourlySlack)
	);
}

function mergeHourlyThreeWay(
	localArr?: number[],
	cloudArr?: number[],
	baseArr?: number[]
): number[] | undefined {
	const hasAny =
		(Array.isArray(localArr) && localArr.some(v => isFiniteNonNegative(v) > 0)) ||
		(Array.isArray(cloudArr) && cloudArr.some(v => isFiniteNonNegative(v) > 0));
	if (!hasAny) return undefined;

	const out: number[] = [];
	for (let i = 0; i < 24; i++) {
		const l = isFiniteNonNegative(localArr?.[i]);
		const c = isFiniteNonNegative(cloudArr?.[i]);
		if (baseArr) {
			const b = isFiniteNonNegative(baseArr[i]);
			out.push(Math.min(MAX_HOURLY_MS, b + Math.max(0, l - b) + Math.max(0, c - b)));
		} else {
			out.push(Math.min(MAX_HOURLY_MS, Math.max(l, c)));
		}
	}
	return out;
}

export function mergeHistoryDataThreeWay(
	local: Record<string, DailyStat>,
	cloud: Record<string, DailyStat>,
	baseline: Record<string, DailyStat>
): {
	merged: Record<string, DailyStat>;
	changedDays: number;
	hasLocalSuperset: boolean;
} {
	const merged: Record<string, DailyStat> = {};
	const allDays = new Set([...Object.keys(local), ...Object.keys(cloud)]);
	let changedDays = 0;
	let hasLocalSuperset = false;

	for (const day of allDays) {
		const localRaw = local[day];
		const cloudRaw = cloud[day];
		const baseRaw = baseline[day];

		if (cloudRaw && !localRaw) {
			merged[day] = compactDailyStat(cloudRaw);
			changedDays += 1;
			continue;
		}
		if (localRaw && !cloudRaw) {
			merged[day] = compactDailyStat(localRaw);
			hasLocalSuperset = true;
			continue;
		}
		if (!localRaw || !cloudRaw) continue;

		const localDay = compactDailyStat(localRaw);
		const cloudDay = compactDailyStat(cloudRaw);
		const baseDay = baseRaw ? compactDailyStat(baseRaw) : undefined;

		if (dailyStatEquals(localDay, cloudDay)) {
			merged[day] = localDay;
			continue;
		}
		if (baseDay && dailyStatEquals(localDay, baseDay)) {
			merged[day] = cloudDay;
			changedDays += 1;
			continue;
		}
		if (baseDay && dailyStatEquals(cloudDay, baseDay)) {
			merged[day] = localDay;
			hasLocalSuperset = true;
			continue;
		}

		// 同日两端均有新增或首次无基线碰撞
		const mergedDay: DailyStat = baseDay
			? {
				focusMs: baseDay.focusMs + Math.max(0, localDay.focusMs - baseDay.focusMs) + Math.max(0, cloudDay.focusMs - baseDay.focusMs),
				slackMs: baseDay.slackMs + Math.max(0, localDay.slackMs - baseDay.slackMs) + Math.max(0, cloudDay.slackMs - baseDay.slackMs),
				addedWords: baseDay.addedWords + Math.max(0, localDay.addedWords - baseDay.addedWords) + Math.max(0, cloudDay.addedWords - baseDay.addedWords),
			}
			: {
				focusMs: Math.max(localDay.focusMs, cloudDay.focusMs),
				slackMs: Math.max(localDay.slackMs, cloudDay.slackMs),
				addedWords: Math.max(localDay.addedWords, cloudDay.addedWords),
			};

		const hourlyFocus = mergeHourlyThreeWay(localDay.hourlyFocus, cloudDay.hourlyFocus, baseDay?.hourlyFocus);
		const hourlySlack = mergeHourlyThreeWay(localDay.hourlySlack, cloudDay.hourlySlack, baseDay?.hourlySlack);
		if (hourlyFocus) mergedDay.hourlyFocus = hourlyFocus;
		if (hourlySlack) mergedDay.hourlySlack = hourlySlack;

		merged[day] = mergedDay;
		if (!dailyStatEquals(mergedDay, localDay)) {
			changedDays += 1;
		}
		if (!dailyStatEquals(mergedDay, cloudDay)) {
			hasLocalSuperset = true;
		}
	}

	return { merged, changedDays, hasLocalSuperset };
}

export async function computeStickyNoteSemanticDigest(note: StickyNoteState): Promise<string> {
	const canonical = JSON.stringify({
		title: typeof note.title === 'string' ? note.title : '',
		content: typeof note.content === 'string' ? normalizeText(note.content) : '',
		filePath: typeof note.filePath === 'string' ? note.filePath : '',
		color: typeof note.color === 'string' ? note.color : '',
		textColor: typeof note.textColor === 'string' ? note.textColor : '',
		themeIndex: typeof note.themeIndex === 'number' ? note.themeIndex : null,
	});
	return sha256Hex(canonical);
}

function applyCloudNoteSemantics(local: StickyNoteState, cloud: StickyNoteState): StickyNoteState {
	const next: StickyNoteState = {
		...local,
		color: cloud.color,
	};
	if (cloud.title !== undefined) next.title = cloud.title;
	else delete next.title;
	if (cloud.content !== undefined) next.content = cloud.content;
	else delete next.content;
	if (cloud.filePath !== undefined) next.filePath = cloud.filePath;
	else delete next.filePath;
	if (cloud.textColor !== undefined) next.textColor = cloud.textColor;
	else delete next.textColor;
	if (cloud.themeIndex !== undefined) next.themeIndex = cloud.themeIndex;
	else delete next.themeIndex;
	return next;
}

export async function mergeStickyNotesThreeWay(
	localNotes: readonly StickyNoteState[],
	cloudNotes: readonly StickyNoteState[],
	baseline: Readonly<Record<string, string>>,
	hasBaseline: boolean,
	backupKey: string,
	backupTs: number
): Promise<{
	mergedNotes: StickyNoteState[];
	nextBaseline: Record<string, string>;
	added: number;
	updated: number;
	deleted: number;
	conflicts: CloudDataSyncNoteConflict[];
	hasLocalSuperset: boolean;
}> {
	const localMap = new Map<string, StickyNoteState>();
	for (const note of localNotes) {
		if (note && typeof note.id === 'string' && note.id.length > 0) {
			localMap.set(note.id, note);
		}
	}
	const cloudMap = new Map<string, StickyNoteState>();
	for (const note of cloudNotes) {
		if (note && typeof note.id === 'string' && note.id.length > 0) {
			cloudMap.set(note.id, note);
		}
	}

	const localDigests = new Map<string, string>();
	const cloudDigests = new Map<string, string>();
	for (const [id, note] of localMap) {
		localDigests.set(id, await computeStickyNoteSemanticDigest(note));
	}
	for (const [id, note] of cloudMap) {
		cloudDigests.set(id, await computeStickyNoteSemanticDigest(note));
	}

	const allIds: string[] = [];
	const seen = new Set<string>();
	for (const note of localNotes) {
		if (note?.id && !seen.has(note.id)) {
			seen.add(note.id);
			allIds.push(note.id);
		}
	}
	for (const note of cloudNotes) {
		if (note?.id && !seen.has(note.id)) {
			seen.add(note.id);
			allIds.push(note.id);
		}
	}

	const mergedNotes: StickyNoteState[] = [];
	const nextBaseline: Record<string, string> = {};
	const conflicts: CloudDataSyncNoteConflict[] = [];
	let added = 0;
	let updated = 0;
	let deleted = 0;
	let hasLocalSuperset = false;

	for (const id of allIds) {
		const local = localMap.get(id);
		const cloud = cloudMap.get(id);
		const localDigest = localDigests.get(id);
		const cloudDigest = cloudDigests.get(id);
		const baseDigest = baseline[id];

		// 仅云端存在
		if (cloud && !local && cloudDigest) {
			if (baseDigest) {
				if (cloudDigest === baseDigest) {
					// 本地已删除且云端未改：尊重本地删除
					hasLocalSuperset = true;
				} else {
					conflicts.push({
						kind: 'note',
						noteId: id,
						title: cloud.title || id,
						reason: 'deleted-locally-modified-remotely',
						cloudNote: deepCloneJson(cloud),
						backupTs,
						backupKey,
					});
					nextBaseline[id] = baseDigest;
				}
			} else {
				mergedNotes.push(deepCloneJson(cloud));
				nextBaseline[id] = cloudDigest;
				added += 1;
			}
			continue;
		}

		// 仅本地存在
		if (local && !cloud && localDigest) {
			if (!hasBaseline || !baseDigest) {
				mergedNotes.push(deepCloneJson(local));
				hasLocalSuperset = true;
				continue;
			}
			if (local.isEditing) {
				mergedNotes.push(deepCloneJson(local));
				nextBaseline[id] = baseDigest;
				conflicts.push({
					kind: 'note',
					noteId: id,
					title: local.title || id,
					reason: 'editing-locally',
					localNote: deepCloneJson(local),
					backupTs,
					backupKey,
				});
				continue;
			}
			if (localDigest === baseDigest) {
				// 远端已删除且本地未修改：自动同步删除
				deleted += 1;
			} else {
				mergedNotes.push(deepCloneJson(local));
				nextBaseline[id] = baseDigest;
				conflicts.push({
					kind: 'note',
					noteId: id,
					title: local.title || id,
					reason: 'deleted-remotely-modified-locally',
					localNote: deepCloneJson(local),
					backupTs,
					backupKey,
				});
			}
			continue;
		}

		// 两端均存在
		if (!local || !cloud || !localDigest || !cloudDigest) continue;

		if (localDigest === cloudDigest) {
			mergedNotes.push(deepCloneJson(local));
			nextBaseline[id] = localDigest;
			continue;
		}
		if (local.isEditing) {
			mergedNotes.push(deepCloneJson(local));
			if (baseDigest) nextBaseline[id] = baseDigest;
			conflicts.push({
				kind: 'note',
				noteId: id,
				title: local.title || cloud.title || id,
				reason: 'editing-locally',
				localNote: deepCloneJson(local),
				cloudNote: deepCloneJson(cloud),
				backupTs,
				backupKey,
			});
			continue;
		}
		if (baseDigest && localDigest === baseDigest) {
			// 本地未改、云端已改：保留本机窗口几何状态，仅更新语义内容
			mergedNotes.push(applyCloudNoteSemantics(deepCloneJson(local), cloud));
			nextBaseline[id] = cloudDigest;
			updated += 1;
			continue;
		}
		if (baseDigest && cloudDigest === baseDigest) {
			mergedNotes.push(deepCloneJson(local));
			nextBaseline[id] = baseDigest;
			hasLocalSuperset = true;
			continue;
		}

		mergedNotes.push(deepCloneJson(local));
		if (baseDigest) nextBaseline[id] = baseDigest;
		conflicts.push({
			kind: 'note',
			noteId: id,
			title: local.title || cloud.title || id,
			reason: 'both-modified',
			localNote: deepCloneJson(local),
			cloudNote: deepCloneJson(cloud),
			backupTs,
			backupKey,
		});
	}

	return {
		mergedNotes,
		nextBaseline,
		added,
		updated,
		deleted,
		conflicts,
		hasLocalSuperset,
	};
}

function splitFrontmatterDoc(content: string): { yamlText: string; body: string } | null {
	const normalized = normalizeText(content);
	const match = /^---\n([\s\S]*?\n)?(?:---|\.\.\.)(?:\n|$)/.exec(normalized);
	if (!match) return null;
	return {
		yamlText: match[1] ?? '',
		body: normalized.slice(match[0].length),
	};
}

function canonicalizeJsonValue(value: unknown): string {
	if (value === null || value === undefined) return 'null';
	if (typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) {
		return `[${value.map(v => canonicalizeJsonValue(v)).join(',')}]`;
	}
	const rec = value as Record<string, unknown>;
	const keys = Object.keys(rec).filter(k => rec[k] !== undefined).sort();
	return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalizeJsonValue(rec[k])}`).join(',')}}`;
}

function pickPreferredJourneyEvent(a: WritingJourneyEvent, b: WritingJourneyEvent): WritingJourneyEvent {
	if (a.type === 'chapter.status_changed' && b.type === 'chapter.status_changed') {
		const aHasSnap = Boolean(a.snapshot);
		const bHasSnap = Boolean(b.snapshot);
		if (bHasSnap && !aHasSnap) return b;
		if (aHasSnap && !bHasSnap) return a;
	}
	return a;
}

export function mergeWritingJourneyLogs(
	localLog: WritingJourneyLog,
	cloudLog: WritingJourneyLog
): {
	mergedLog: WritingJourneyLog;
	addedFromCloud: boolean;
	hasLocalSuperset: boolean;
} {
	const byId = new Map<string, WritingJourneyEvent>();
	for (const ev of localLog.events) {
		byId.set(ev.id, ev);
	}
	for (const ev of cloudLog.events) {
		const prev = byId.get(ev.id);
		byId.set(ev.id, prev ? pickPreferredJourneyEvent(prev, ev) : ev);
	}

	const mergedEvents = Array.from(byId.values()).sort(
		(a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id)
	);
	const mergedVersion = Math.max(localLog.version, cloudLog.version) as 1 | 2;
	const mergedLog: WritingJourneyLog = {
		version: mergedVersion,
		events: mergedEvents,
	};

	const localCanonical = canonicalizeJsonValue(localLog);
	const cloudCanonical = canonicalizeJsonValue(cloudLog);
	const mergedCanonical = canonicalizeJsonValue(mergedLog);

	return {
		mergedLog,
		addedFromCloud: mergedCanonical !== localCanonical,
		hasLocalSuperset: mergedCanonical !== cloudCanonical,
	};
}

function formatFrontmatterDoc(frontmatter: Record<string, unknown>, body: string): string {
	const yamlBlock = stringifyYaml(frontmatter).trimEnd();
	return `---\n${yamlBlock}\n---\n${body}`;
}

export function tryMergeWritingJourneyDoc(
	localContent: string,
	cloudContent: string,
	yamlParser: (text: string) => unknown = parseYaml
): {
	mergedLog: WritingJourneyLog;
	mergedFrontmatter: Record<string, unknown>;
	body: string;
	addedFromCloud: boolean;
	hasLocalSuperset: boolean;
} | null {
	const localSplit = splitFrontmatterDoc(localContent);
	const cloudSplit = splitFrontmatterDoc(cloudContent);
	if (!localSplit || !cloudSplit) return null;
	if (localSplit.body !== cloudSplit.body) return null;

	let localFmRaw: unknown;
	let cloudFmRaw: unknown;
	try {
		localFmRaw = localSplit.yamlText ? yamlParser(localSplit.yamlText) : {};
		cloudFmRaw = cloudSplit.yamlText ? yamlParser(cloudSplit.yamlText) : {};
	} catch {
		return null;
	}
	if (
		!localFmRaw ||
		typeof localFmRaw !== 'object' ||
		Array.isArray(localFmRaw) ||
		!cloudFmRaw ||
		typeof cloudFmRaw !== 'object' ||
		Array.isArray(cloudFmRaw)
	) {
		return null;
	}

	const localFm = localFmRaw as Record<string, unknown>;
	const cloudFm = cloudFmRaw as Record<string, unknown>;
	if (!(WRITING_JOURNEY_YAML_KEY in localFm) && !(WRITING_JOURNEY_YAML_KEY in cloudFm)) {
		return null;
	}

	const localParsed = parseWritingJourneyLog(localFm[WRITING_JOURNEY_YAML_KEY]);
	const cloudParsed = parseWritingJourneyLog(cloudFm[WRITING_JOURNEY_YAML_KEY]);
	if (localParsed.status === 'malformed' || cloudParsed.status === 'malformed') {
		return null;
	}

	const localOther = { ...localFm };
	const cloudOther = { ...cloudFm };
	delete localOther[WRITING_JOURNEY_YAML_KEY];
	delete cloudOther[WRITING_JOURNEY_YAML_KEY];
	if (canonicalizeJsonValue(localOther) !== canonicalizeJsonValue(cloudOther)) {
		return null;
	}

	const localLog: WritingJourneyLog = localParsed.log ?? { version: 2, events: [] };
	const cloudLog: WritingJourneyLog = cloudParsed.log ?? { version: 2, events: [] };
	const mergeRes = mergeWritingJourneyLogs(localLog, cloudLog);

	return {
		mergedLog: mergeRes.mergedLog,
		mergedFrontmatter: {
			...localOther,
			[WRITING_JOURNEY_YAML_KEY]: mergeRes.mergedLog,
		},
		body: localSplit.body,
		addedFromCloud: mergeRes.addedFromCloud,
		hasLocalSuperset: mergeRes.hasLocalSuperset,
	};
}

function trimHistoryBaseline(baseline: Record<string, DailyStat>): Record<string, DailyStat> {
	const days = Object.keys(baseline).sort();
	if (days.length <= MAX_HISTORY_BASELINE_DAYS) {
		return baseline;
	}
	const kept: Record<string, DailyStat> = {};
	for (const day of days.slice(days.length - MAX_HISTORY_BASELINE_DAYS)) {
		kept[day] = baseline[day];
	}
	return kept;
}

function trimCoreDocsBaseline(baseline: Record<string, CoreDocBaselineEntry>): Record<string, CoreDocBaselineEntry> {
	const entries = Object.entries(baseline);
	if (entries.length <= MAX_CORE_DOC_BASELINE_ENTRIES) {
		return baseline;
	}
	entries.sort((a, b) => b[1].syncedAt - a[1].syncedAt);
	const kept: Record<string, CoreDocBaselineEntry> = {};
	for (const [p, entry] of entries.slice(0, MAX_CORE_DOC_BASELINE_ENTRIES)) {
		kept[p] = entry;
	}
	return kept;
}

export interface CloudDataSyncPatch {
	historyData?: Record<string, DailyStat>;
	notesData?: StickyNoteState[];
}

export interface CloudDataSyncServiceDeps {
	app: App;
	cloudSnapshotService: CloudSnapshotService;
	cloudDataBackupService: CloudDataBackupService;
	getSnapshotSettings: () => SnapshotSettings | undefined;
	getSettings: () => AccurateCountSettings | undefined;
	isSettingsHealthy: () => boolean;
	writeLocalRescueBackup: (tag?: string) => Promise<string | null>;
	cleanupLocalRescueBackups?: (tag: string, keepLatest?: number) => Promise<number | void>;
	applySyncedData: (patch: CloudDataSyncPatch) => Promise<void>;
	now?: () => number;
}

/**
 * 客户端本机重要数据（写作数据、便签、功能文档）三方安全同步服务
 *
 * 所有配置与基线均仅保存在当前设备本机 app.saveLocalStorage，绝不写入 data.json。
 */
export class CloudDataSyncService {
	private app: App;
	private cloudSnapshotService: CloudSnapshotService;
	private cloudDataBackupService: CloudDataBackupService;
	private getSnapshotSettings: () => SnapshotSettings | undefined;
	private getSettings: () => AccurateCountSettings | undefined;
	private isSettingsHealthy: () => boolean;
	private writeLocalRescueBackup: (tag?: string) => Promise<string | null>;
	private cleanupLocalRescueBackups?: (tag: string, keepLatest?: number) => Promise<number | void>;
	private applySyncedData: (patch: CloudDataSyncPatch) => Promise<void>;
	private now: () => number;

	private memoryFallback = new Map<string, unknown>();
	private inFlightSync: Promise<CloudDataSyncResult> | null = null;
	private lastAutoSyncTs = 0;
	private isDestroyed = false;

	constructor(deps: CloudDataSyncServiceDeps) {
		this.app = deps.app;
		this.cloudSnapshotService = deps.cloudSnapshotService;
		this.cloudDataBackupService = deps.cloudDataBackupService;
		this.getSnapshotSettings = deps.getSnapshotSettings;
		this.getSettings = deps.getSettings;
		this.isSettingsHealthy = deps.isSettingsHealthy;
		this.writeLocalRescueBackup = deps.writeLocalRescueBackup;
		this.cleanupLocalRescueBackups = deps.cleanupLocalRescueBackups;
		this.applySyncedData = deps.applySyncedData;
		this.now = deps.now ?? (() => Date.now());
	}

	private async applySyncedDataWithRescue(patch: CloudDataSyncPatch): Promise<void> {
		await this.writeLocalRescueBackup('cloud-data-sync');
		await this.applySyncedData(patch);
		// 合并写入成功后再删除临时救援文件（含历史堆积），合并失败则保留兜底；常规 data.json.bak 始终保留
		if (this.cleanupLocalRescueBackups) {
			try {
				await this.cleanupLocalRescueBackups('cloud-data-sync', 0);
			} catch (err) {
				Logger.warn('[CloudDataSyncService] Failed to clean up sync rescue backups:', err);
			}
		}
	}

	private readLocal(key: string): unknown {
		const storage = this.app as unknown as ObsidianAppLocalStorageLike;
		if (typeof storage.loadLocalStorage === 'function') {
			try {
				return storage.loadLocalStorage(key);
			} catch {
				// 降级到实例内存
			}
		}
		return this.memoryFallback.get(key) ?? null;
	}

	private writeLocal(key: string, value: unknown): void {
		const storage = this.app as unknown as ObsidianAppLocalStorageLike;
		if (typeof storage.saveLocalStorage === 'function') {
			try {
				storage.saveLocalStorage(key, value);
				return;
			} catch {
				// 降级到实例内存
			}
		}
		if (value === null || value === undefined) {
			this.memoryFallback.delete(key);
		} else {
			this.memoryFallback.set(key, value);
		}
	}

	public getConfig(): CloudDataSyncConfig {
		const raw = this.readLocal(CLOUD_DATA_SYNC_CONFIG_KEY);
		if (typeof raw !== 'string' || raw.trim().length === 0) {
			return { ...DEFAULT_CLOUD_DATA_SYNC_CONFIG };
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				return { ...DEFAULT_CLOUD_DATA_SYNC_CONFIG };
			}
			const rec = parsed as Record<string, unknown>;
			return {
				enabled: rec.enabled === true,
				syncHistory: rec.syncHistory !== false,
				syncNotes: rec.syncNotes !== false,
				syncCoreDocs: rec.syncCoreDocs === true,
				syncOtherDocs: rec.syncOtherDocs === true,
			};
		} catch {
			return { ...DEFAULT_CLOUD_DATA_SYNC_CONFIG };
		}
	}

	public setConfig(patch: Partial<CloudDataSyncConfig>): CloudDataSyncConfig {
		const next: CloudDataSyncConfig = {
			...this.getConfig(),
			...patch,
		};
		this.writeLocal(CLOUD_DATA_SYNC_CONFIG_KEY, JSON.stringify(next));
		return next;
	}

	public isAutoSyncEnabled(): boolean {
		return this.getConfig().enabled;
	}

	private loadState(): CloudDataSyncPersistedState {
		const raw = this.readLocal(CLOUD_DATA_SYNC_STATE_KEY);
		if (typeof raw !== 'string' || raw.trim().length === 0) {
			return emptyPersistedState();
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				return emptyPersistedState();
			}
			const rec = parsed as Record<string, unknown>;
			const lastKeysRaw = rec.lastSyncedBackupKeyByCategory;
			const lastKeys: CloudDataSyncPersistedState['lastSyncedBackupKeyByCategory'] = {};
			if (lastKeysRaw && typeof lastKeysRaw === 'object' && !Array.isArray(lastKeysRaw)) {
				const lk = lastKeysRaw as Record<string, unknown>;
				if (typeof lk.history === 'string') lastKeys.history = lk.history;
				if (typeof lk.notes === 'string') lastKeys.notes = lk.notes;
				if (typeof lk.coreDocs === 'string') lastKeys.coreDocs = lk.coreDocs;
				if (typeof lk.otherDocs === 'string') lastKeys.otherDocs = lk.otherDocs;
			}
			const historyBaseline =
				rec.historyBaseline && typeof rec.historyBaseline === 'object' && !Array.isArray(rec.historyBaseline)
					? (rec.historyBaseline as Record<string, DailyStat>)
					: {};
			const notesBaseline =
				rec.notesBaseline && typeof rec.notesBaseline === 'object' && !Array.isArray(rec.notesBaseline)
					? (rec.notesBaseline as Record<string, string>)
					: {};
			const coreDocsBaseline =
				rec.coreDocsBaseline && typeof rec.coreDocsBaseline === 'object' && !Array.isArray(rec.coreDocsBaseline)
					? (rec.coreDocsBaseline as Record<string, CoreDocBaselineEntry>)
					: {};
			const otherDocsBaseline =
				rec.otherDocsBaseline && typeof rec.otherDocsBaseline === 'object' && !Array.isArray(rec.otherDocsBaseline)
					? (rec.otherDocsBaseline as Record<string, CoreDocBaselineEntry>)
					: {};
			return {
				lastSyncedBackupKeyByCategory: lastKeys,
				historyBaseline,
				notesBaseline,
				coreDocsBaseline,
				otherDocsBaseline,
				hasInitializedNotesBaseline: rec.hasInitializedNotesBaseline === true,
				hasInitializedHistoryBaseline: rec.hasInitializedHistoryBaseline === true,
			};
		} catch {
			return emptyPersistedState();
		}
	}

	private saveState(state: CloudDataSyncPersistedState): void {
		const trimmed: CloudDataSyncPersistedState = {
			...state,
			historyBaseline: trimHistoryBaseline(state.historyBaseline),
			coreDocsBaseline: trimCoreDocsBaseline(state.coreDocsBaseline),
			otherDocsBaseline: trimCoreDocsBaseline(state.otherDocsBaseline),
		};
		this.writeLocal(CLOUD_DATA_SYNC_STATE_KEY, JSON.stringify(trimmed));
	}

	private async ensureParentFolders(filePath: string): Promise<void> {
		const lastSlash = filePath.lastIndexOf('/');
		if (lastSlash <= 0) return;
		const segments = filePath.slice(0, lastSlash).split('/').filter(Boolean);
		let current = '';
		for (const seg of segments) {
			current = current ? `${current}/${seg}` : seg;
			const existing = this.app.vault.getAbstractFileByPath(current);
			if (!existing && typeof this.app.vault.createFolder === 'function') {
				try {
					await this.app.vault.createFolder(current);
				} catch {
					// 目录可能已被并发创建
				}
			}
		}
	}

	private resolveNonCollidingCopyPath(originalPath: string): string {
		const lastSlash = originalPath.lastIndexOf('/');
		const dir = lastSlash >= 0 ? originalPath.slice(0, lastSlash + 1) : '';
		const filename = lastSlash >= 0 ? originalPath.slice(lastSlash + 1) : originalPath;
		const base = filename.endsWith('.md') ? filename.slice(0, -3) : filename;
		const tag = formatCopyTimestamp(this.now());

		let candidate = `${dir}${base} (cloud ${tag}).md`;
		let index = 1;
		while (this.app.vault.getAbstractFileByPath(candidate) !== null) {
			candidate = `${dir}${base} (cloud ${tag}-${index}).md`;
			index += 1;
		}
		return candidate;
	}

	private runLocked<T>(fn: () => Promise<T>): Promise<T> {
		if (typeof this.cloudDataBackupService.runExclusive === 'function') {
			return this.cloudDataBackupService.runExclusive(fn);
		}
		return fn();
	}

	private async syncLatestBackupUnlocked(options?: {
		autoApplySafe?: boolean;
		forceCheck?: boolean;
	}): Promise<CloudDataSyncResult> {
		if (this.inFlightSync) {
			return this.inFlightSync;
		}

		const task = this.executeSyncLatestBackup(options);
		this.inFlightSync = task;
		try {
			return await task;
		} finally {
			if (this.inFlightSync === task) {
				this.inFlightSync = null;
			}
		}
	}

	public async syncLatestBackup(options?: {
		autoApplySafe?: boolean;
		forceCheck?: boolean;
	}): Promise<CloudDataSyncResult> {
		return this.runLocked(() => this.syncLatestBackupUnlocked(options));
	}

	private async executeSyncLatestBackup(options?: {
		autoApplySafe?: boolean;
		forceCheck?: boolean;
	}): Promise<CloudDataSyncResult> {
		const emptyResult: CloudDataSyncResult = {
			backupKey: null,
			backupTs: 0,
			skippedAlreadySynced: false,
			historyDaysMerged: 0,
			notesAdded: 0,
			notesUpdated: 0,
			notesDeleted: 0,
			docsCreated: 0,
			docsUpdated: 0,
			conflicts: [],
			errors: [],
		};

		if (this.isDestroyed || !this.isSettingsHealthy()) {
			return emptyResult;
		}
		const settings = this.getSettings();
		if (!settings) return emptyResult;

		const config = this.getConfig();
		const cloudSettings = this.cloudSnapshotService.getCloudS3Settings();
		const syncHistory = config.syncHistory;
		const syncNotes = config.syncNotes;
		const syncCoreDocs = config.syncCoreDocs && cloudSettings.backupIncludeCoreDocs;
		const syncOtherDocs = config.syncOtherDocs && cloudSettings.backupIncludeOtherDocs;
		if (!syncHistory && !syncNotes && !syncCoreDocs && !syncOtherDocs) {
			return emptyResult;
		}

		const backups = await this.cloudDataBackupService.listBackups(1);
		if (backups.length === 0) {
			return emptyResult;
		}
		const latest = backups[0];
		const state = this.loadState();

		const historyUpToDate = !syncHistory || state.lastSyncedBackupKeyByCategory.history === latest.objectKey;
		const notesUpToDate = !syncNotes || state.lastSyncedBackupKeyByCategory.notes === latest.objectKey;
		const docsUpToDate = !syncCoreDocs || state.lastSyncedBackupKeyByCategory.coreDocs === latest.objectKey;
		const otherDocsUpToDate = !syncOtherDocs || state.lastSyncedBackupKeyByCategory.otherDocs === latest.objectKey;

		if (!options?.forceCheck && historyUpToDate && notesUpToDate && docsUpToDate && otherDocsUpToDate) {
			return {
				...emptyResult,
				backupKey: latest.objectKey,
				backupTs: latest.ts,
				skippedAlreadySynced: true,
			};
		}

		const payload = await this.cloudDataBackupService.readBackupPayload(latest.objectKey);
		// Re-fetch settings after async network download so concurrent edits are never clobbered.
		const latestSettings = this.getSettings();
		if (this.isDestroyed || !this.isSettingsHealthy() || !latestSettings) {
			return emptyResult;
		}
		const autoApplySafe = options?.autoApplySafe === true;
		const result: CloudDataSyncResult = {
			...emptyResult,
			backupKey: latest.objectKey,
			backupTs: latest.ts,
		};

		const patch: CloudDataSyncPatch = {};
		let hasLocalSuperset = false;

		// 1. 写作数据（historyData）
		if (syncHistory) {
			const localHistory = latestSettings.historyData ?? {};
			const cloudHistory = payload.historyData as Record<string, DailyStat>;
			const historyRes = mergeHistoryDataThreeWay(localHistory, cloudHistory, state.historyBaseline);
			if (historyRes.hasLocalSuperset) hasLocalSuperset = true;
			if (autoApplySafe) {
				if (historyRes.changedDays > 0) {
					patch.historyData = historyRes.merged;
					result.historyDaysMerged = historyRes.changedDays;
				}
				state.historyBaseline = historyRes.merged;
				state.hasInitializedHistoryBaseline = true;
				state.lastSyncedBackupKeyByCategory.history = latest.objectKey;
			}
		}

		// 2. 便签（notesData）
		let pendingNotesBaseline: Record<string, string> | null = null;
		let notesHadConflicts = false;
		if (syncNotes) {
			const localNotes = Array.isArray(latestSettings.notesData) ? latestSettings.notesData : [];
			const cloudNotes = Array.isArray(payload.notesData) ? (payload.notesData as StickyNoteState[]) : [];
			const notesRes = await mergeStickyNotesThreeWay(
				localNotes,
				cloudNotes,
				state.notesBaseline,
				state.hasInitializedNotesBaseline,
				latest.objectKey,
				latest.ts
			);
			if (notesRes.hasLocalSuperset) hasLocalSuperset = true;
			notesHadConflicts = notesRes.conflicts.length > 0;
			result.conflicts.push(...notesRes.conflicts);

			if (autoApplySafe) {
				if (notesRes.added > 0 || notesRes.updated > 0 || notesRes.deleted > 0) {
					patch.notesData = notesRes.mergedNotes;
					result.notesAdded = notesRes.added;
					result.notesUpdated = notesRes.updated;
					result.notesDeleted = notesRes.deleted;
				}
				pendingNotesBaseline = notesRes.nextBaseline;
				if (!notesHadConflicts) {
					state.lastSyncedBackupKeyByCategory.notes = latest.objectKey;
				}
			}
		}

		// 若即将写入插件数据（写作数据或便签），强制先保存本地救援备份，写入成功后自动清理临时备份
		if (autoApplySafe && (patch.historyData !== undefined || patch.notesData !== undefined)) {
			await this.applySyncedDataWithRescue(patch);
		}
		if (autoApplySafe && pendingNotesBaseline !== null) {
			state.notesBaseline = pendingNotesBaseline;
			state.hasInitializedNotesBaseline = true;
		}
		// Immediately persist history/notes baselines before entering doc sync loops
		if (autoApplySafe) {
			this.saveState(state);
		}

		// 3. 功能文档（coreDocs，永不自动删除本地文件）
		try {
		let docsHadConflicts = false;
		if (syncCoreDocs && Array.isArray(payload.coreDocs)) {
			const configDir = this.app.vault?.configDir;
			for (const doc of payload.coreDocs) {
				const validation = validateRelayChapterPath(doc.path, configDir);
				if (!validation.ok) {
					Logger.warn(`[CloudDataSyncService] Skipping unsafe core doc path: ${doc.path}`);
					continue;
				}
				const targetPath = validation.path;
				const normalizedCloud = normalizeText(doc.content);
				const cloudDigest = await sha256Hex(normalizedCloud);
				const existing = this.app.vault.getAbstractFileByPath(targetPath);

				if (!existing) {
					if (autoApplySafe) {
						try {
							await this.ensureParentFolders(targetPath);
							await this.app.vault.create(targetPath, normalizedCloud);
							state.coreDocsBaseline[targetPath] = {
								digest: cloudDigest,
								ts: latest.ts,
								syncedAt: this.now(),
							};
							result.docsCreated += 1;
						} catch (err) {
							result.errors.push({
								target: targetPath,
								error: err instanceof Error ? err.message : String(err),
							});
						}
					} else {
						result.conflicts.push({
							kind: 'doc',
							docCategory: 'core',
							path: targetPath,
							status: 'new-file',
							cloudContent: normalizedCloud,
							cloudDigest,
							cloudCharCount: normalizedCloud.length,
							backupTs: latest.ts,
							backupKey: latest.objectKey,
						});
					}
					continue;
				}

				if (!(existing instanceof TFile)) {
					continue;
				}

				const localRaw = await this.app.vault.read(existing);
				const localNormalized = normalizeText(localRaw);
				const localDigest = await sha256Hex(localNormalized);
				const baseline = state.coreDocsBaseline[targetPath];

				if (localDigest === cloudDigest) {
					if (autoApplySafe) {
						state.coreDocsBaseline[targetPath] = {
							digest: cloudDigest,
							ts: latest.ts,
							syncedAt: this.now(),
						};
					}
					continue;
				}

				if (baseline && baseline.digest === localDigest && latest.ts > baseline.ts) {
					if (autoApplySafe) {
						try {
							await this.cloudSnapshotService.markChapterSyncedFromCloud(targetPath, normalizedCloud);
							await this.app.vault.modify(existing, normalizedCloud);
							state.coreDocsBaseline[targetPath] = {
								digest: cloudDigest,
								ts: latest.ts,
								syncedAt: this.now(),
							};
							result.docsUpdated += 1;
						} catch (err) {
							result.errors.push({
								target: targetPath,
								error: err instanceof Error ? err.message : String(err),
							});
						}
					} else {
						result.conflicts.push({
							kind: 'doc',
							docCategory: 'core',
							path: targetPath,
							status: 'auto-updatable',
							cloudContent: normalizedCloud,
							cloudDigest,
							localDigest,
							localCharCount: localNormalized.length,
							cloudCharCount: normalizedCloud.length,
							backupTs: latest.ts,
							backupKey: latest.objectKey,
						});
					}
					continue;
				}

				const journeyMerge = tryMergeWritingJourneyDoc(localNormalized, normalizedCloud);
				if (journeyMerge) {
					if (journeyMerge.hasLocalSuperset) {
						hasLocalSuperset = true;
					}
					if (!journeyMerge.addedFromCloud) {
						if (autoApplySafe) {
							state.coreDocsBaseline[targetPath] = {
								digest: localDigest,
								ts: Math.max(latest.ts, this.now()),
								syncedAt: this.now(),
							};
						}
						continue;
					}
					if (autoApplySafe) {
						try {
							let preSuppressedContent = normalizedCloud;
							try {
								preSuppressedContent = formatFrontmatterDoc(journeyMerge.mergedFrontmatter, journeyMerge.body);
							} catch {
								// Fallback to raw cloud text for pre-write suppression
							}
							await this.cloudSnapshotService.markChapterSyncedFromCloud(targetPath, preSuppressedContent);
							if (typeof this.app.fileManager?.processFrontMatter === 'function') {
								await this.app.fileManager.processFrontMatter(existing, (fm: Record<string, unknown>) => {
									fm[WRITING_JOURNEY_YAML_KEY] = journeyMerge.mergedLog;
								});
							} else {
								const rebuilt = formatFrontmatterDoc(journeyMerge.mergedFrontmatter, journeyMerge.body);
								await this.app.vault.modify(existing, rebuilt);
							}
							const finalRaw = await this.app.vault.read(existing);
							const finalNormalized = normalizeText(finalRaw);
							const finalDigest = await sha256Hex(finalNormalized);
							await this.cloudSnapshotService.markChapterSyncedFromCloud(targetPath, finalNormalized);
							state.coreDocsBaseline[targetPath] = {
								digest: finalDigest,
								ts: Math.max(latest.ts, this.now()),
								syncedAt: this.now(),
							};
							result.docsUpdated += 1;
						} catch (err) {
							result.errors.push({
								target: targetPath,
								error: err instanceof Error ? err.message : String(err),
							});
						}
						continue;
					}

					let mergedPreview = normalizedCloud;
					let mergedDigest = cloudDigest;
					try {
						mergedPreview = formatFrontmatterDoc(journeyMerge.mergedFrontmatter, journeyMerge.body);
						mergedDigest = await sha256Hex(mergedPreview);
					} catch {
						// 预览格式化失败时回退到云端原文
					}
					result.conflicts.push({
						kind: 'doc',
						docCategory: 'core',
						path: targetPath,
						status: 'auto-updatable',
						cloudContent: mergedPreview,
						cloudDigest: mergedDigest,
						localDigest,
						localCharCount: localNormalized.length,
						cloudCharCount: mergedPreview.length,
						backupTs: latest.ts,
						backupKey: latest.objectKey,
					});
					continue;
				}

				docsHadConflicts = true;
				result.conflicts.push({
					kind: 'doc',
					docCategory: 'core',
					path: targetPath,
					status: 'conflict',
					cloudContent: normalizedCloud,
					cloudDigest,
					localDigest,
					localCharCount: localNormalized.length,
					cloudCharCount: normalizedCloud.length,
					backupTs: latest.ts,
					backupKey: latest.objectKey,
				});
			}

			if (autoApplySafe && !docsHadConflicts && result.errors.length === 0) {
				state.lastSyncedBackupKeyByCategory.coreDocs = latest.objectKey;
			}
		} else if (syncCoreDocs && autoApplySafe) {
			state.lastSyncedBackupKeyByCategory.coreDocs = latest.objectKey;
		}

		// 4. 其他文档（otherDocs，永不自动删除本地文件）
		let otherDocsHadConflicts = false;
		if (syncOtherDocs && Array.isArray(payload.otherDocs)) {
			const configDir = this.app.vault?.configDir;
			for (const doc of payload.otherDocs) {
				const validation = validateRelayChapterPath(doc.path, configDir);
				if (!validation.ok) {
					Logger.warn(`[CloudDataSyncService] Skipping unsafe other doc path: ${doc.path}`);
					continue;
				}
				const targetPath = validation.path;
				const normalizedCloud = normalizeText(doc.content);
				const cloudDigest = await sha256Hex(normalizedCloud);
				const existing = this.app.vault.getAbstractFileByPath(targetPath);

				if (!existing) {
					if (autoApplySafe) {
						try {
							await this.ensureParentFolders(targetPath);
							await this.app.vault.create(targetPath, normalizedCloud);
							state.otherDocsBaseline[targetPath] = {
								digest: cloudDigest,
								ts: latest.ts,
								syncedAt: this.now(),
							};
							result.docsCreated += 1;
						} catch (err) {
							result.errors.push({
								target: targetPath,
								error: err instanceof Error ? err.message : String(err),
							});
						}
					} else {
						result.conflicts.push({
							kind: 'doc',
							docCategory: 'other',
							path: targetPath,
							status: 'new-file',
							cloudContent: normalizedCloud,
							cloudDigest,
							cloudCharCount: normalizedCloud.length,
							backupTs: latest.ts,
							backupKey: latest.objectKey,
						});
					}
					continue;
				}

				if (!(existing instanceof TFile)) {
					continue;
				}

				const localRaw = await this.app.vault.read(existing);
				const localNormalized = normalizeText(localRaw);
				const localDigest = await sha256Hex(localNormalized);
				const baseline = state.otherDocsBaseline[targetPath];

				if (localDigest === cloudDigest) {
					if (autoApplySafe) {
						state.otherDocsBaseline[targetPath] = {
							digest: cloudDigest,
							ts: latest.ts,
							syncedAt: this.now(),
						};
					}
					continue;
				}

				if (baseline && baseline.digest === localDigest && latest.ts > baseline.ts) {
					if (autoApplySafe) {
						try {
							await this.app.vault.modify(existing, normalizedCloud);
							state.otherDocsBaseline[targetPath] = {
								digest: cloudDigest,
								ts: latest.ts,
								syncedAt: this.now(),
							};
							result.docsUpdated += 1;
						} catch (err) {
							result.errors.push({
								target: targetPath,
								error: err instanceof Error ? err.message : String(err),
							});
						}
					} else {
						result.conflicts.push({
							kind: 'doc',
							docCategory: 'other',
							path: targetPath,
							status: 'auto-updatable',
							cloudContent: normalizedCloud,
							cloudDigest,
							localDigest,
							localCharCount: localNormalized.length,
							cloudCharCount: normalizedCloud.length,
							backupTs: latest.ts,
							backupKey: latest.objectKey,
						});
					}
					continue;
				}

				otherDocsHadConflicts = true;
				result.conflicts.push({
					kind: 'doc',
					docCategory: 'other',
					path: targetPath,
					status: 'conflict',
					cloudContent: normalizedCloud,
					cloudDigest,
					localDigest,
					localCharCount: localNormalized.length,
					cloudCharCount: normalizedCloud.length,
					backupTs: latest.ts,
					backupKey: latest.objectKey,
				});
			}

			if (autoApplySafe && !otherDocsHadConflicts && result.errors.length === 0) {
				state.lastSyncedBackupKeyByCategory.otherDocs = latest.objectKey;
			}
		} else if (syncOtherDocs && autoApplySafe) {
			state.lastSyncedBackupKeyByCategory.otherDocs = latest.objectKey;
		}
		} finally {
			if (autoApplySafe) {
				this.saveState(state);
			}
		}

		if (autoApplySafe) {
			// 若所有启用的分类无冲突且无本地超集，抑制立即重复上传回声
			if (result.conflicts.length === 0 && !hasLocalSuperset && result.errors.length === 0) {
				try {
					await this.cloudDataBackupService.markCurrentDataAsSynced(latest.ts);
				} catch (err) {
					Logger.warn('[CloudDataSyncService] Failed to update backup echo digest:', err);
				}
			}
		}

		return result;
	}

	public async resolveNoteConflict(
		conflict: CloudDataSyncNoteConflict,
		action: 'overwrite' | 'save-copy' | 'keep-local'
	): Promise<void> {
		return this.runLocked(() => this.resolveNoteConflictUnlocked(conflict, action));
	}

	private async resolveNoteConflictUnlocked(
		conflict: CloudDataSyncNoteConflict,
		action: 'overwrite' | 'save-copy' | 'keep-local'
	): Promise<void> {
		if (this.isDestroyed || !this.isSettingsHealthy()) {
			throw new Error('Cannot resolve note conflict while settings are not healthy');
		}
		const settings = this.getSettings();
		if (!settings) return;
		const currentNotes = Array.isArray(settings.notesData) ? deepCloneJson(settings.notesData) : [];
		const state = this.loadState();
		const idx = currentNotes.findIndex(n => n.id === conflict.noteId);

		if (action === 'keep-local') {
			if (idx >= 0) {
				state.notesBaseline[conflict.noteId] = await computeStickyNoteSemanticDigest(currentNotes[idx]);
			} else {
				delete state.notesBaseline[conflict.noteId];
			}
			this.saveState(state);
			return;
		}

		if (action === 'save-copy') {
			if (!conflict.cloudNote) return;
			const copy = deepCloneJson(conflict.cloudNote);
			copy.id = `note-${this.now()}-${Math.random().toString(36).slice(2, 8)}`;
			copy.isEditing = false;
			if (copy.title) {
				copy.title = `${copy.title} (cloud)`;
			}
			currentNotes.push(copy);
			await this.applySyncedDataWithRescue({ notesData: currentNotes });

			if (idx >= 0) {
				state.notesBaseline[conflict.noteId] = await computeStickyNoteSemanticDigest(currentNotes[idx]);
			}
			state.notesBaseline[copy.id] = await computeStickyNoteSemanticDigest(copy);
			this.saveState(state);
			return;
		}

		// overwrite
		if (!conflict.cloudNote) {
			// 云端已删除：移除本地便签
			if (idx >= 0) {
				currentNotes.splice(idx, 1);
				await this.applySyncedDataWithRescue({ notesData: currentNotes });
			}
			delete state.notesBaseline[conflict.noteId];
			this.saveState(state);
			return;
		}

		const nextNote = idx >= 0
			? applyCloudNoteSemantics(currentNotes[idx], conflict.cloudNote)
			: deepCloneJson(conflict.cloudNote);
		if (idx >= 0) {
			currentNotes[idx] = nextNote;
		} else {
			currentNotes.push(nextNote);
		}
		await this.applySyncedDataWithRescue({ notesData: currentNotes });
		state.notesBaseline[conflict.noteId] = await computeStickyNoteSemanticDigest(nextNote);
		this.saveState(state);
	}

	public async resolveDocConflict(
		conflict: CloudDataSyncDocConflict,
		action: 'overwrite' | 'save-copy' | 'keep-local'
	): Promise<{ appliedPath: string | null }> {
		return this.runLocked(() => this.resolveDocConflictUnlocked(conflict, action));
	}

	private async resolveDocConflictUnlocked(
		conflict: CloudDataSyncDocConflict,
		action: 'overwrite' | 'save-copy' | 'keep-local'
	): Promise<{ appliedPath: string | null }> {
		const validation = validateRelayChapterPath(conflict.path, this.app.vault?.configDir);
		if (!validation.ok) {
			throw new Error(`Invalid doc path: ${validation.reason}`);
		}
		const targetPath = validation.path;
		const isOtherDoc = conflict.docCategory === 'other';
		const state = this.loadState();
		const targetBaseline = isOtherDoc ? state.otherDocsBaseline : state.coreDocsBaseline;

		if (action === 'keep-local') {
			const existing = this.app.vault.getAbstractFileByPath(targetPath);
			if (existing instanceof TFile) {
				const localRaw = await this.app.vault.read(existing);
				const localDigest = await sha256Hex(normalizeText(localRaw));
				targetBaseline[targetPath] = {
					digest: localDigest,
					ts: conflict.backupTs,
					syncedAt: this.now(),
				};
				this.saveState(state);
			}
			return { appliedPath: null };
		}

		if (action === 'save-copy') {
			await this.ensureParentFolders(targetPath);
			const copyPath = this.resolveNonCollidingCopyPath(targetPath);
			await this.app.vault.create(copyPath, conflict.cloudContent);
			return { appliedPath: copyPath };
		}

		if (!isOtherDoc) {
			await this.cloudSnapshotService.markChapterSyncedFromCloud(targetPath, conflict.cloudContent);
		}
		await this.ensureParentFolders(targetPath);
		const existing = this.app.vault.getAbstractFileByPath(targetPath);
		if (existing instanceof TFile) {
			await this.app.vault.modify(existing, conflict.cloudContent);
		} else {
			await this.app.vault.create(targetPath, conflict.cloudContent);
		}
		targetBaseline[targetPath] = {
			digest: conflict.cloudDigest,
			ts: conflict.backupTs,
			syncedAt: this.now(),
		};
		this.saveState(state);
		return { appliedPath: targetPath };
	}

	public async maybeRunAutoSync(options?: {
		force?: boolean;
		onResult?: (res: CloudDataSyncResult) => void;
	}): Promise<CloudDataSyncResult | null> {
		if (this.isDestroyed || !this.isSettingsHealthy()) return null;
		if (!this.isAutoSyncEnabled()) return null;
		if (this.getSnapshotSettings()?.provider !== 'cloud-s3') return null;
		const cloudSettings = this.cloudSnapshotService.getCloudS3Settings();
		if (!cloudSettings.autoBackupEnabled) return null;
		if (!this.cloudSnapshotService.getAvailability().ok) return null;

		const nowMs = this.now();
		if (!options?.force && this.lastAutoSyncTs > 0 && nowMs - this.lastAutoSyncTs < AUTO_SYNC_COOLDOWN_MS) {
			return null;
		}
		this.lastAutoSyncTs = nowMs;

		try {
			const res = await this.syncLatestBackup({ autoApplySafe: true });
			options?.onResult?.(res);
			return res;
		} catch (err) {
			Logger.warn('[CloudDataSyncService] Auto sync failed:', err);
			return null;
		}
	}

	/**
	 * 自动备份上传前先拉取并安全合并远端最新备份（Pull-before-Push），
	 * 避免双端同时在线时用旧状态遮蔽另一端已上传的新备份。
	 */
	public async prepareForAutoBackup(): Promise<'proceed' | 'defer-conflict'> {
		if (this.isDestroyed || !this.isSettingsHealthy() || !this.isAutoSyncEnabled()) {
			return 'proceed';
		}
		if (this.getSnapshotSettings()?.provider !== 'cloud-s3') {
			return 'proceed';
		}
		if (!this.cloudSnapshotService.getAvailability().ok) {
			return 'proceed';
		}

		// Runs inside CloudDataBackupService.executeCreateBackup() mutex — call unlocked to avoid deadlock.
		const res = await this.syncLatestBackupUnlocked({ autoApplySafe: true });
		return res.conflicts.length > 0 ? 'defer-conflict' : 'proceed';
	}

	/**
	 * Updates local sync baselines immediately after a manual cloud restore so auto-sync
	 * does not silently revert the restored backup.
	 */
	public async recordLocalRestoreCompleted(info: {
		objectKey: string;
		payload: CloudDataBackupPayload;
		options: CloudBackupRestoreOptions;
	}): Promise<void> {
		if (this.isDestroyed) return;
		const settings = this.getSettings();
		if (!settings) return;
		const state = this.loadState();

		if (info.options.restoreHistory) {
			const nextHistoryBaseline: Record<string, DailyStat> = {};
			if (settings.historyData && typeof settings.historyData === 'object') {
				for (const [day, stat] of Object.entries(settings.historyData)) {
					if (stat && typeof stat === 'object') {
						nextHistoryBaseline[day] = compactDailyStat(stat);
					}
				}
			}
			state.historyBaseline = nextHistoryBaseline;
			state.hasInitializedHistoryBaseline = true;
			state.lastSyncedBackupKeyByCategory.history = info.objectKey;
		}

		if (info.options.restoreNotes) {
			const nextNotesBaseline: Record<string, string> = {};
			if (Array.isArray(settings.notesData)) {
				for (const note of settings.notesData) {
					if (note && typeof note.id === 'string' && note.id.length > 0) {
						nextNotesBaseline[note.id] = await computeStickyNoteSemanticDigest(note);
					}
				}
			}
			state.notesBaseline = nextNotesBaseline;
			state.hasInitializedNotesBaseline = true;
			state.lastSyncedBackupKeyByCategory.notes = info.objectKey;
		}

		this.saveState(state);
	}

	/**
	 * 本地成功上传新备份后记录同步基线与最新备份键，避免下次拉取时与自身上传产生假冲突。
	 */
	public async recordLocalBackupUploaded(info: {
		objectKey: string;
		ts: number;
		payload: CloudDataBackupPayload;
	}): Promise<void> {
		if (this.isDestroyed || !this.isAutoSyncEnabled()) return;
		const state = this.loadState();

		state.lastSyncedBackupKeyByCategory.history = info.objectKey;
		state.lastSyncedBackupKeyByCategory.notes = info.objectKey;

		const rawHistory = info.payload.historyData as Record<string, DailyStat> | undefined;
		const nextHistoryBaseline: Record<string, DailyStat> = {};
		if (rawHistory && typeof rawHistory === 'object') {
			for (const [day, stat] of Object.entries(rawHistory)) {
				if (stat && typeof stat === 'object') {
					nextHistoryBaseline[day] = compactDailyStat(stat);
				}
			}
		}
		state.historyBaseline = nextHistoryBaseline;
		state.hasInitializedHistoryBaseline = true;

		const nextNotesBaseline: Record<string, string> = {};
		if (Array.isArray(info.payload.notesData)) {
			for (const rawNote of info.payload.notesData as StickyNoteState[]) {
				if (rawNote && typeof rawNote.id === 'string' && rawNote.id.length > 0) {
					nextNotesBaseline[rawNote.id] = await computeStickyNoteSemanticDigest(rawNote);
				}
			}
		}
		state.notesBaseline = nextNotesBaseline;
		state.hasInitializedNotesBaseline = true;

		if (Array.isArray(info.payload.coreDocs)) {
			state.lastSyncedBackupKeyByCategory.coreDocs = info.objectKey;
			const configDir = this.app.vault?.configDir;
			const nowMs = this.now();
			for (const doc of info.payload.coreDocs) {
				const validation = validateRelayChapterPath(doc.path, configDir);
				if (!validation.ok) continue;
				const digest = await sha256Hex(normalizeText(doc.content));
				state.coreDocsBaseline[validation.path] = {
					digest,
					ts: info.ts,
					syncedAt: nowMs,
				};
			}
		}

		if (Array.isArray(info.payload.otherDocs)) {
			state.lastSyncedBackupKeyByCategory.otherDocs = info.objectKey;
			const configDir = this.app.vault?.configDir;
			const nowMs = this.now();
			for (const doc of info.payload.otherDocs) {
				const validation = validateRelayChapterPath(doc.path, configDir);
				if (!validation.ok) continue;
				const digest = await sha256Hex(normalizeText(doc.content));
				state.otherDocsBaseline[validation.path] = {
					digest,
					ts: info.ts,
					syncedAt: nowMs,
				};
			}
		}

		this.saveState(state);
	}

	public destroy(): void {
		this.isDestroyed = true;
	}
}
