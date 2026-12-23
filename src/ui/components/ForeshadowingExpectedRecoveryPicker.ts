import { setIcon } from 'obsidian';
import { t } from '../../i18n';
import type {
	ForeshadowingExpectedRecovery,
	ForeshadowingExpectedRecoveryKind
} from '../../types/foreshadowing';
import { SearchableSelect, type SearchableSelectOption } from './SearchableSelect';
import { SingleSelectDropdown } from './SingleSelectDropdown';

export interface ExpectedRecoveryTimelineOption {
	time: string;
	nodeId?: string;
}

export interface ExpectedRecoveryPickerOptions {
	container: HTMLElement;
	initialValue?: ForeshadowingExpectedRecovery;
	timelineNodes?: readonly ExpectedRecoveryTimelineOption[];
	onChange?: (value?: ForeshadowingExpectedRecovery) => void;
}

type PickerMode = 'none' | ForeshadowingExpectedRecoveryKind;

function parsePositiveNumber(raw: string): number | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	const num = Number(trimmed);
	if (!Number.isFinite(num) || num <= 0) return undefined;
	return Math.floor(num);
}

/**
 * 伏笔预计回收位置选择器
 * 支持：不指定 / 章节(数字) / 章节范围(数字) / 时间节点 / 时间范围
 */
export class ForeshadowingExpectedRecoveryPicker {
	private rootEl: HTMLElement;
	private modeDropdown: SingleSelectDropdown;
	private detailEl: HTMLElement;
	private timelineNodes: ExpectedRecoveryTimelineOption[];
	private onChange?: (value?: ForeshadowingExpectedRecovery) => void;

	private mode: PickerMode = 'none';
	private startChapterStr = '';
	private endChapterStr = '';
	private startNodeValue = '';
	private endNodeValue = '';

	private startChapterInput: HTMLInputElement | null = null;
	private endChapterInput: HTMLInputElement | null = null;

	constructor(options: ExpectedRecoveryPickerOptions) {
		this.timelineNodes = [...(options.timelineNodes ?? [])];
		this.onChange = options.onChange;

		if (options.initialValue) {
			this.mode = options.initialValue.kind;
			if (options.initialValue.startChapter !== undefined) {
				this.startChapterStr = String(options.initialValue.startChapter);
			}
			if (options.initialValue.endChapter !== undefined) {
				this.endChapterStr = String(options.initialValue.endChapter);
			}
			this.startNodeValue = this.resolveInitialNodeValue(
				options.initialValue.startNodeId,
				options.initialValue.startNode
			);
			this.endNodeValue = this.resolveInitialNodeValue(
				options.initialValue.endNodeId,
				options.initialValue.endNode
			);
		}

		this.rootEl = options.container.createDiv({ cls: 'wn-foreshadowing-expected-picker' });
		const modeRow = this.rootEl.createDiv({ cls: 'wn-foreshadowing-expected-mode-row' });

		const modes: Array<{ value: PickerMode; label: string }> = [
			{ value: 'none', label: t('foreshadowing.expected-none') },
			{ value: 'chapter', label: t('foreshadowing.expected-mode-chapter') },
			{ value: 'chapter-range', label: t('foreshadowing.expected-mode-chapter-range') },
			{ value: 'timeline-node', label: t('foreshadowing.expected-mode-timeline-node') },
			{ value: 'timeline-range', label: t('foreshadowing.expected-mode-timeline-range') }
		];
		this.modeDropdown = new SingleSelectDropdown({
			container: modeRow,
			cls: 'wn-foreshadowing-expected-mode-select',
			ariaLabel: t('foreshadowing.expected-recovery'),
			options: modes,
			value: this.mode,
			onChange: (nextVal) => {
				this.mode = nextVal as PickerMode;
				this.renderDetail();
				this.emitChange();
			}
		});

		this.detailEl = this.rootEl.createDiv({ cls: 'wn-foreshadowing-expected-detail' });
		this.renderDetail();
	}

	public close(): void {
		this.modeDropdown.close();
	}

	/**
	 * 异步加载时间节点后更新可选项（保持已有选中值）
	 */
	public setTimelineNodes(nodes: readonly ExpectedRecoveryTimelineOption[]): void {
		this.timelineNodes = [...nodes];
		if (this.mode === 'timeline-node' || this.mode === 'timeline-range') {
			this.renderDetail();
		}
	}

	private getNodeOptionValue(opt: ExpectedRecoveryTimelineOption): string {
		return opt.nodeId?.trim() || opt.time.trim();
	}

	private resolveInitialNodeValue(nodeId?: string, nodeName?: string): string {
		if (nodeId) {
			const matchById = this.timelineNodes.find(n => n.nodeId === nodeId);
			if (matchById) return this.getNodeOptionValue(matchById);
		}
		if (nodeName) {
			const matchByName = this.timelineNodes.find(n => n.time.trim() === nodeName.trim());
			if (matchByName) return this.getNodeOptionValue(matchByName);
			return nodeName.trim();
		}
		return nodeId?.trim() || '';
	}

	private findNodeByValue(value: string): ExpectedRecoveryTimelineOption | undefined {
		const trimmed = value.trim();
		if (!trimmed) return undefined;
		return this.timelineNodes.find(
			n => (n.nodeId && n.nodeId === trimmed) || n.time.trim() === trimmed
		);
	}

	private buildTimelineOptions(currentValue: string): SearchableSelectOption[] {
		const opts: SearchableSelectOption[] = this.timelineNodes.map(n => ({
			value: this.getNodeOptionValue(n),
			label: n.time,
			searchText: n.time
		}));
		if (currentValue && !opts.some(o => o.value === currentValue)) {
			opts.unshift({
				value: currentValue,
				label: currentValue,
				searchText: currentValue
			});
		}
		return opts;
	}

	private renderDetail(): void {
		this.detailEl.empty();
		this.startChapterInput = null;
		this.endChapterInput = null;

		if (this.mode === 'none') {
			this.detailEl.addClass('is-hidden');
			return;
		}
		this.detailEl.removeClass('is-hidden');

		if (this.mode === 'chapter') {
			const row = this.detailEl.createDiv({ cls: 'wn-foreshadowing-expected-chapter-row' });
			const input = row.createEl('input', {
				type: 'number',
				cls: 'webnovel-modal-input wn-foreshadowing-expected-number-input',
				placeholder: t('foreshadowing.expected-chapter-placeholder'),
				attr: { min: '1', step: '1', inputmode: 'numeric' }
			});
			input.value = this.startChapterStr;
			input.addEventListener('input', () => {
				this.startChapterStr = input.value;
				input.removeClass('wn-border-error');
				this.emitChange();
			});
			this.startChapterInput = input;
			return;
		}

		if (this.mode === 'chapter-range') {
			const row = this.detailEl.createDiv({ cls: 'wn-foreshadowing-expected-chapter-row' });
			const startInput = row.createEl('input', {
				type: 'number',
				cls: 'webnovel-modal-input wn-foreshadowing-expected-number-input',
				placeholder: t('foreshadowing.expected-start-chapter-placeholder'),
				attr: { min: '1', step: '1', inputmode: 'numeric' }
			});
			startInput.value = this.startChapterStr;
			startInput.addEventListener('input', () => {
				this.startChapterStr = startInput.value;
				startInput.removeClass('wn-border-error');
				this.emitChange();
			});
			this.startChapterInput = startInput;

			const sep = row.createSpan({ cls: 'wn-foreshadowing-expected-tilde' });
			sep.setAttr('aria-hidden', 'true');
			setIcon(sep, 'chevron-right');

			const endInput = row.createEl('input', {
				type: 'number',
				cls: 'webnovel-modal-input wn-foreshadowing-expected-number-input',
				placeholder: t('foreshadowing.expected-end-chapter-placeholder'),
				attr: { min: '1', step: '1', inputmode: 'numeric' }
			});
			endInput.value = this.endChapterStr;
			endInput.addEventListener('input', () => {
				this.endChapterStr = endInput.value;
				endInput.removeClass('wn-border-error');
				this.emitChange();
			});
			this.endChapterInput = endInput;
			return;
		}

		if (this.mode === 'timeline-node') {
			if (this.timelineNodes.length === 0 && !this.startNodeValue) {
				this.detailEl.createDiv({
					cls: 'setting-item-description',
					text: t('foreshadowing.expected-no-timeline-nodes')
				});
				return;
			}
			new SearchableSelect({
				container: this.detailEl,
				cls: 'wn-foreshadowing-expected-node-select',
				compact: true,
				ariaLabel: t('foreshadowing.expected-mode-timeline-node'),
				placeholder: t('foreshadowing.expected-select-node-placeholder'),
				emptyOptionLabel: t('foreshadowing.expected-none'),
				noMatchText: t('common.no-matching-entries'),
				value: this.startNodeValue,
				options: this.buildTimelineOptions(this.startNodeValue),
				onChange: (val) => {
					this.startNodeValue = val;
					this.emitChange();
				}
			});
			return;
		}

		if (this.mode === 'timeline-range') {
			if (this.timelineNodes.length === 0 && !this.startNodeValue && !this.endNodeValue) {
				this.detailEl.createDiv({
					cls: 'setting-item-description',
					text: t('foreshadowing.expected-no-timeline-nodes')
				});
				return;
			}
			const rangeEl = this.detailEl.createDiv({ cls: 'wn-foreshadowing-expected-node-range' });
			new SearchableSelect({
				container: rangeEl,
				cls: 'wn-foreshadowing-expected-node-select',
				compact: true,
				ariaLabel: t('foreshadowing.expected-start-node-placeholder'),
				placeholder: t('foreshadowing.expected-start-node-placeholder'),
				emptyOptionLabel: t('foreshadowing.expected-none'),
				noMatchText: t('common.no-matching-entries'),
				value: this.startNodeValue,
				options: this.buildTimelineOptions(this.startNodeValue),
				onChange: (val) => {
					this.startNodeValue = val;
					this.emitChange();
				}
			});
			const sep = rangeEl.createSpan({ cls: 'wn-foreshadowing-expected-tilde' });
			sep.setAttr('aria-hidden', 'true');
			setIcon(sep, 'chevron-right');
			new SearchableSelect({
				container: rangeEl,
				cls: 'wn-foreshadowing-expected-node-select',
				compact: true,
				ariaLabel: t('foreshadowing.expected-end-node-placeholder'),
				placeholder: t('foreshadowing.expected-end-node-placeholder'),
				emptyOptionLabel: t('foreshadowing.expected-none'),
				noMatchText: t('common.no-matching-entries'),
				value: this.endNodeValue,
				options: this.buildTimelineOptions(this.endNodeValue),
				onChange: (val) => {
					this.endNodeValue = val;
					this.emitChange();
				}
			});
		}
	}

	private emitChange(): void {
		this.onChange?.(this.getValue());
	}

	/**
	 * 校验当前预计回收配置；合法返回 null，否则返回错误提示文案
	 */
	public validate(): string | null {
		if (this.mode === 'none') return null;

		if (this.mode === 'chapter') {
			const num = parsePositiveNumber(this.startChapterStr);
			if (num === undefined) {
				this.startChapterInput?.addClass('wn-border-error');
				this.startChapterInput?.focus();
				return t('foreshadowing.expected-invalid-chapter');
			}
			return null;
		}

		if (this.mode === 'chapter-range') {
			const start = parsePositiveNumber(this.startChapterStr);
			const end = parsePositiveNumber(this.endChapterStr);
			if (start === undefined) {
				this.startChapterInput?.addClass('wn-border-error');
				this.startChapterInput?.focus();
				return t('foreshadowing.expected-invalid-chapter-range');
			}
			if (end === undefined) {
				this.endChapterInput?.addClass('wn-border-error');
				this.endChapterInput?.focus();
				return t('foreshadowing.expected-invalid-chapter-range');
			}
			return null;
		}

		if (this.mode === 'timeline-node') {
			if (!this.startNodeValue.trim()) {
				return t('foreshadowing.expected-select-node-required');
			}
			return null;
		}

		if (this.mode === 'timeline-range') {
			if (!this.startNodeValue.trim() || !this.endNodeValue.trim()) {
				return t('foreshadowing.expected-select-node-range-required');
			}
			return null;
		}

		return null;
	}

	/**
	 * 读取当前预计回收配置值（不指定或未填完整时返回 undefined）
	 */
	public getValue(): ForeshadowingExpectedRecovery | undefined {
		if (this.mode === 'none') return undefined;

		if (this.mode === 'chapter') {
			const num = parsePositiveNumber(this.startChapterStr);
			if (num === undefined) return undefined;
			return { kind: 'chapter', startChapter: num };
		}

		if (this.mode === 'chapter-range') {
			const start = parsePositiveNumber(this.startChapterStr);
			const end = parsePositiveNumber(this.endChapterStr);
			if (start === undefined || end === undefined) return undefined;
			return {
				kind: 'chapter-range',
				startChapter: Math.min(start, end),
				endChapter: Math.max(start, end)
			};
		}

		if (this.mode === 'timeline-node') {
			const val = this.startNodeValue.trim();
			if (!val) return undefined;
			const node = this.findNodeByValue(val);
			return {
				kind: 'timeline-node',
				startNode: node ? node.time.trim() : val,
				startNodeId: node?.nodeId
			};
		}

		if (this.mode === 'timeline-range') {
			const sVal = this.startNodeValue.trim();
			const eVal = this.endNodeValue.trim();
			if (!sVal || !eVal) return undefined;
			const sNode = this.findNodeByValue(sVal);
			const eNode = this.findNodeByValue(eVal);
			return {
				kind: 'timeline-range',
				startNode: sNode ? sNode.time.trim() : sVal,
				startNodeId: sNode?.nodeId,
				endNode: eNode ? eNode.time.trim() : eVal,
				endNodeId: eNode?.nodeId
			};
		}

		return undefined;
	}
}
