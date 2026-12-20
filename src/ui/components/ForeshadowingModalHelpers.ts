import { Setting, type TFile } from 'obsidian';
import { t } from '../../i18n';
import { getForeshadowingStatusText } from '../../i18n/data-keys';
import { showPluginNotice } from '../../services/PluginNoticeService';
import type { TimelineEntry } from '../../services/timeline/TimelineModel';
import { ForeshadowingStatus, type ForeshadowingSettings } from '../../types/foreshadowing';
import type {
	ExpectedRecoveryTimelineOption,
	ForeshadowingExpectedRecoveryPicker
} from './ForeshadowingExpectedRecoveryPicker';

export interface ForeshadowingModalPlugin {
	settings: {
		foreshadowing?: Pick<ForeshadowingSettings, 'defaultTags'>;
	};
	timelineManager?: {
		loadEntries?: (bookFolder: string) => Promise<TimelineEntry[] | null>;
	};
}

export interface ForeshadowingRecoveryExecutor {
	markAsPartiallyRecovered?: (
		file: TFile,
		description: string,
		recoveryChapter: string,
		note?: string,
		quote?: string
	) => Promise<boolean>;
	markAsRecovered?: (
		file: TFile,
		description: string,
		recoveryFiles: string[],
		note?: string,
		quote?: string
	) => Promise<boolean>;
}

/**
 * 异步加载时间线节点并回填预计回收选择器（加载期间若宿主关闭则静默忽略）
 */
export async function loadForeshadowingTimelineNodes(
	plugin: ForeshadowingModalPlugin,
	folderPath: string,
	expectedPicker: ForeshadowingExpectedRecoveryPicker,
	isConnected: () => boolean
): Promise<void> {
	const timelineManager = plugin.timelineManager;
	if (typeof timelineManager?.loadEntries !== 'function') return;
	try {
		const folder = folderPath === '/' ? '' : folderPath;
		const entries = await timelineManager.loadEntries(folder);
		if (!entries || !isConnected()) return;
		const opts: ExpectedRecoveryTimelineOption[] = [];
		for (const item of entries) {
			const label = item.time?.trim();
			if (label) {
				opts.push({ time: label, nodeId: item.nodeId });
			}
		}
		expectedPicker.setTimelineNodes(opts);
	} catch {
		// Graceful fallback
	}
}

/**
 * 渲染伏笔标签输入框与常用快捷标签按钮组
 */
export function renderForeshadowingTagInput(
	body: HTMLElement,
	plugin: ForeshadowingModalPlugin,
	extraTags: readonly string[],
	initialTags?: readonly string[]
): HTMLInputElement {
	new Setting(body)
		.setName(t('modal.tags-optional'))
		.setDesc(t('modal.tags-desc'));

	const tagsEl = body.createEl('input', {
		type: 'text',
		placeholder: t('modal.tags-placeholder'),
		cls: 'wn-foreshadowing-tags-input webnovel-modal-input'
	});
	if (initialTags && initialTags.length > 0) {
		tagsEl.value = initialTags.join(', ');
	}

	const globalTags: string[] = plugin.settings.foreshadowing?.defaultTags || [];
	const allTags = [...new Set([...globalTags, ...extraTags])];
	if (allTags.length > 0) {
		const tagBtnContainer = body.createDiv({
			cls: 'wn-foreshadowing-tag-buttons wn-base-tag-button-container'
		});
		for (const tag of allTags) {
			const btn = tagBtnContainer.createEl('button', {
				type: 'button',
				text: `#${tag}`,
				cls: 'wn-base-tag-button'
			});
			btn.onclick = () => {
				const current = tagsEl.value.trim();
				const existing = current ? current.split(/[,，\s]+/).filter(Boolean) : [];
				if (!existing.includes(tag)) {
					tagsEl.value = [...existing, tag].join(', ');
				}
			};
		}
	}

	return tagsEl;
}

/**
 * 解析逗号/空格分隔的伏笔标签文本（去除首尾反引号、前导 `#` 与残留反引号）
 */
export function parseForeshadowingTagsInput(rawValue: string): string[] {
	const trimmed = rawValue.trim();
	if (!trimmed) return [];
	return trimmed
		.split(/[,，\s]+/)
		.map(s => s.replace(/^`+|`+$/g, '').replace(/^#+/, '').replace(/`/g, '').trim())
		.filter(Boolean);
}

/**
 * 执行伏笔阶段推进或最终回收，统一成功提示与错误日志
 */
export async function executeForeshadowingRecovery(options: {
	manager?: ForeshadowingRecoveryExecutor | null;
	foreshadowingFile: TFile;
	description: string;
	recoveryFileNames: string[];
	isStage: boolean;
	note?: string;
	quote?: string;
	logTag: string;
	onSuccess?: () => void;
}): Promise<boolean> {
	const {
		manager,
		foreshadowingFile,
		description,
		recoveryFileNames,
		isStage,
		note,
		quote,
		logTag,
		onSuccess
	} = options;
	if (!manager) return false;
	try {
		let success = false;
		if (isStage) {
			if (!manager.markAsPartiallyRecovered) return false;
			success = await manager.markAsPartiallyRecovered(
				foreshadowingFile,
				description,
				recoveryFileNames[0] || '',
				note,
				quote
			);
		} else {
			if (!manager.markAsRecovered) return false;
			success = await manager.markAsRecovered(
				foreshadowingFile,
				description,
				recoveryFileNames,
				note,
				quote
			);
		}
		if (success) {
			showPluginNotice(
				isStage
					? t('common.status-updated', {
						status: getForeshadowingStatusText(ForeshadowingStatus.PartiallyRecovered)
					})
					: t('notice.foreshadowing-recovered', {
						links: recoveryFileNames.map(f => `[[${f}]]`).join('、')
					})
			);
			onSuccess?.();
		}
		return success;
	} catch (err) {
		console.error(`${logTag} foreshadowing recovery failed:`, err);
		return false;
	}
}
