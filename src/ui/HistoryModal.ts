import type { App } from 'obsidian';
import { Modal, Setting, setTooltip } from 'obsidian';
import { formatCount, formatDuration } from '../utils/format';
import { t } from '../i18n';
import { bindDailyStatsTrigger } from './DailyStatsModal';
import { SingleSelectDropdown } from './components/SingleSelectDropdown';

// 热力图等级 CSS 类名
export const HEAT_LEVELS = [
	{ min: 0, cls: 'wn-heat-0' },
	{ min: 1, cls: 'wn-heat-1' },
	{ min: 1000, cls: 'wn-heat-2' },
	{ min: 3000, cls: 'wn-heat-3' },
];

export function getHeatClass(words: number): string {
	if (words < 0) return "wn-heat-negative";
if (words === 0) return HEAT_LEVELS[0].cls;
	for (let i = HEAT_LEVELS.length - 1; i >= 0; i--) {
		if (words >= HEAT_LEVELS[i].min) return HEAT_LEVELS[i].cls;
	}
	return HEAT_LEVELS[0].cls;
}

function getCurrentKey(tab: string): string {
	const now = window.moment();
	if (tab === 'day') return now.format('YYYY-MM-DD');
	if (tab === 'week') return `${now.isoWeekYear()}-W${String(now.isoWeek()).padStart(2, '0')}`;
	if (tab === 'month') return now.format('YYYY-MM');
	if (tab === 'year') return now.format('YYYY');
	return '';
}

import type { AccurateCountSettings } from '../types/settings';
import type { HistoryDataManager } from '../services/HistoryDataManager';
import type { StatisticsManager } from '../services/StatisticsManager';
import type { HomepageManager } from '../services/HomepageManager';

export type HistoryStatsSettings = Pick<
	AccurateCountSettings,
	'heatmapStartDate' | 'heatmapEndDate'
>;

export type HistoryStatsHistoryManager = Pick<
	HistoryDataManager,
	'getHistory' | 'getWordRevision'
>;

export type HistoryStatsStatisticsManager = Pick<
	StatisticsManager,
	| 'calcStreak'
	| 'calcFocusRate'
	| 'calcActiveHours'
	| 'calcDailyAverage'
	| 'calcWritingSpeed'
	| 'calcTaskCompletion'
	| 'calcNovelCompletionRate'
	| 'aggregateHistoryData'
	| 'getDailyStats'
>;

export type HistoryStatsHomepageManager = Pick<
	HomepageManager,
	'refreshHomepageViews' | 'getNovelFolders' | 'getNovelMetadata'
>;

export interface HistoryStatsModalPlugin {
	settings: HistoryStatsSettings;
	historyManager: HistoryStatsHistoryManager;
	statisticsManager: HistoryStatsStatisticsManager;
	homepageManager?: HistoryStatsHomepageManager;
	saveSettings(): Promise<void>;
}

export class HistoryStatsModal extends Modal {
	plugin: HistoryStatsModalPlugin;
	get history() { return this.plugin.historyManager.getHistory(); }
	currentTab: 'day' | 'week' | 'month' | 'year' = 'day';
	currentMetric: 'words' | 'totalTime' | 'focusTime' | 'slackTime' = 'words';
	chartContainer!: HTMLElement;
	scrollWrapper!: HTMLElement;
	heatContainer!: HTMLElement;
	heatHeadingEl!: HTMLElement;
	heatDateRowEl!: HTMLElement;
	heatStartInput!: HTMLInputElement;
	heatEndInput!: HTMLInputElement;
	efficiencyContainer!: HTMLElement;
	tabGroupEl!: HTMLElement;
	metricGroupEl!: HTMLElement;
	private mobileFilterDropdowns: SingleSelectDropdown[] = [];
	private trendOverlayRaf: { win: Window; id: number } | null = null;
	private initialScrollRaf: { win: Window; id: number } | null = null;

	private cancelTrendOverlayRaf(): void {
		if (!this.trendOverlayRaf) return;
		this.trendOverlayRaf.win.cancelAnimationFrame?.(this.trendOverlayRaf.id);
		this.trendOverlayRaf = null;
	}

	private cancelInitialScrollRaf(): void {
		if (!this.initialScrollRaf) return;
		this.initialScrollRaf.win.cancelAnimationFrame?.(this.initialScrollRaf.id);
		this.initialScrollRaf = null;
	}

	constructor(app: App, plugin: HistoryStatsModalPlugin) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading', 'wn-modal-pinned-shell');
		this.plugin = plugin;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('wn-history-stats-modal');
		this.modalEl.addClass('wn-history-stats-modal-wide');

		new Setting(contentEl).setName(t('modal.writing-data-tracking')).setHeading();

		const body = contentEl.createDiv({ cls: 'wn-modal-scroll-body' });

		// === 效率总览 ===
		this.efficiencyContainer = body.createDiv({ cls: 'wn-stats-efficiency-row' });
		this.renderEfficiency();

		// === 热力图 ===
		const heatHeading = new Setting(body).setName(t('modal.heatmap')).setHeading();
		heatHeading.settingEl.addClass('wn-stats-subheading');
		this.heatHeadingEl = heatHeading.settingEl;

		this.heatDateRowEl = body.createDiv({ cls: 'wn-stats-heat-date-row' });
		const inputsWrapper = this.heatDateRowEl.createDiv({ cls: 'wn-stats-heat-inputs-wrapper' });
		const startField = inputsWrapper.createEl('label', { cls: 'wn-stats-heat-date-field' });
		startField.createSpan({ cls: 'wn-stats-heat-date-label', text: t('modal.start-date-label') });
		const defaultStart = window.moment().clone().startOf('year').format('YYYY-MM-DD');
		const defaultEnd = window.moment().clone().endOf('year').format('YYYY-MM-DD');
		this.heatStartInput = startField.createEl('input', {
			type: 'date',
			cls: 'wn-stats-heat-date-input'
		});
		this.heatStartInput.value = this.plugin.settings.heatmapStartDate || defaultStart;
		const endField = inputsWrapper.createEl('label', { cls: 'wn-stats-heat-date-field' });
		endField.createSpan({ cls: 'wn-stats-heat-date-label', text: t('modal.end-date-label') });
		this.heatEndInput = endField.createEl('input', {
			type: 'date',
			cls: 'wn-stats-heat-date-input'
		});
		this.heatEndInput.value = this.plugin.settings.heatmapEndDate || defaultEnd;

		const resetBtn = inputsWrapper.createEl('button', { text: t('modal.this-year'), cls: 'wn-stats-heat-today-btn' });
		resetBtn.onclick = async () => {
			this.plugin.settings.heatmapStartDate = '';
			this.plugin.settings.heatmapEndDate = '';
			await this.plugin.saveSettings();
			void this.plugin.homepageManager?.refreshHomepageViews();
			const now = window.moment();
			this.heatStartInput.value = now.clone().startOf('year').format('YYYY-MM-DD');
			this.heatEndInput.value = now.clone().endOf('year').format('YYYY-MM-DD');
			this.renderHeatmap();
			this.renderEfficiency();
		};

		this.heatStartInput.onchange = async () => {
			const val = this.heatStartInput.value;
			if (val) {
				this.plugin.settings.heatmapStartDate = val;
				this.plugin.settings.heatmapEndDate = window.moment(val).add(1, 'year').format('YYYY-MM-DD');
				this.heatEndInput.value = this.plugin.settings.heatmapEndDate;
			} else {
				this.plugin.settings.heatmapStartDate = '';
				this.plugin.settings.heatmapEndDate = '';
			}
			await this.plugin.saveSettings();
			void this.plugin.homepageManager?.refreshHomepageViews();
			this.renderHeatmap();
			this.renderEfficiency();
		};

		this.heatEndInput.onchange = async () => {
			const val = this.heatEndInput.value;
			if (val) {
				this.plugin.settings.heatmapEndDate = val;
				this.plugin.settings.heatmapStartDate = window.moment(val).subtract(1, 'year').format('YYYY-MM-DD');
				this.heatStartInput.value = this.plugin.settings.heatmapStartDate;
			} else {
				this.plugin.settings.heatmapStartDate = '';
				this.plugin.settings.heatmapEndDate = '';
			}
			await this.plugin.saveSettings();
			void this.plugin.homepageManager?.refreshHomepageViews();
			this.renderHeatmap();
			this.renderEfficiency();
		};

		this.heatContainer = body.createDiv({ cls: 'wn-stats-heatmap-container' });
		this.renderHeatmap();

		// === 详细统计 ===
		const detailedHeading = new Setting(body).setName(t('modal.detailed-stats')).setHeading();
		detailedHeading.settingEl.addClass('wn-stats-subheading', 'wn-stats-detailed-heading');

		const filterRow = body.createDiv({ cls: "wn-stats-filter-row" });

		this.tabGroupEl = filterRow.createDiv({ cls: "wn-stats-time-tabs" });
		const tabs = [
			{ id: "day", name: t("modal.last-30-days") },
			{ id: "week", name: t("modal.by-week") },
			{ id: "month", name: t("modal.by-month") },
			{ id: "year", name: t("modal.by-year") }
		];

		this.metricGroupEl = filterRow.createDiv({ cls: "wn-stats-metric-tabs" });
		const metricTabs = [
			{ id: "words", name: t("modal.metric-words") },
			{ id: "totalTime", name: t("modal.metric-total-time") },
			{ id: "focusTime", name: t("modal.metric-focus-time") },
			{ id: "slackTime", name: t("modal.metric-slack-time") }
		];

		this.mobileFilterDropdowns.forEach(d => d.close());
		this.mobileFilterDropdowns = [];
		const mobileFilterGroup = detailedHeading.settingEl.createDiv({ cls: "wn-stats-filter-mobile" });
		const timeDropdown = new SingleSelectDropdown({
			container: mobileFilterGroup,
			cls: "wn-stats-filter-select",
			ariaLabel: t("modal.detailed-stats"),
			options: tabs.map(tab => ({ value: tab.id, label: tab.name })),
			value: this.currentTab,
			onChange: (nextVal) => {
				this.currentTab = nextVal as typeof this.currentTab;
				syncTabButtons(nextVal);
				this.renderData();
			}
		});
		const metricDropdown = new SingleSelectDropdown({
			container: mobileFilterGroup,
			cls: "wn-stats-filter-select",
			ariaLabel: t("modal.metric-words"),
			options: metricTabs.map(tab => ({ value: tab.id, label: tab.name })),
			value: this.currentMetric,
			onChange: (nextVal) => {
				this.currentMetric = nextVal as typeof this.currentMetric;
				syncMetricButtons(nextVal);
				this.renderData({ preserveScroll: true });
			}
		});
		this.mobileFilterDropdowns.push(timeDropdown, metricDropdown);

		const syncTabButtons = (activeId: string) => {
			this.tabGroupEl.querySelectorAll(".wn-stats-tab-btn").forEach((b) => {
				const isMatch = b.getAttribute("data-tab-id") === activeId;
				b.toggleClass("is-active", isMatch);
				b.setAttribute("aria-pressed", String(isMatch));
			});
			timeDropdown.setValue(activeId);
		};

		const syncMetricButtons = (activeId: string) => {
			this.metricGroupEl.querySelectorAll(".wn-stats-tab-btn").forEach((b) => {
				const isMatch = b.getAttribute("data-metric-id") === activeId;
				b.toggleClass("is-active", isMatch);
				b.setAttribute("aria-pressed", String(isMatch));
			});
			metricDropdown.setValue(activeId);
		};

		tabs.forEach(tab => {
			const isSelected = this.currentTab === tab.id;
			const btn = this.tabGroupEl.createEl("button", {
				type: "button",
				text: tab.name,
				cls: "wn-stats-tab-btn",
				attr: { "aria-pressed": String(isSelected), "data-tab-id": tab.id }
			});
			if (isSelected) btn.addClass("is-active");
			btn.onclick = () => {
				this.currentTab = tab.id as typeof this.currentTab;
				syncTabButtons(tab.id);
				this.renderData();
			};
		});

		metricTabs.forEach(tab => {
			const isSelected = this.currentMetric === tab.id;
			const btn = this.metricGroupEl.createEl("button", {
				type: "button",
				text: tab.name,
				cls: "wn-stats-tab-btn",
				attr: { "aria-pressed": String(isSelected), "data-metric-id": tab.id }
			});
			if (isSelected) btn.addClass("is-active");
			btn.onclick = () => {
				this.currentMetric = tab.id as typeof this.currentMetric;
				syncMetricButtons(tab.id);
				this.renderData({ preserveScroll: true });
			};
		});
this.scrollWrapper = body.createDiv({ cls: 'wn-stats-chart-scroll-wrapper' });
		this.chartContainer = this.scrollWrapper.createDiv({ cls: 'wn-stats-large-chart-container' });
		this.renderData({ deferScroll: true });

		this.scrollWrapper.addEventListener('wheel', (evt: WheelEvent) => {
			if (evt.shiftKey) return;
			evt.preventDefault();
			this.scrollWrapper.scrollLeft += evt.deltaY;
		}, { passive: false });
	}

	private renderEfficiency(): void {
		this.efficiencyContainer.empty();

		const rangeStart = this.plugin.settings.heatmapStartDate || window.moment().clone().startOf('year').format('YYYY-MM-DD');
		const rangeEnd = this.plugin.settings.heatmapEndDate || window.moment().format('YYYY-MM-DD');

		const streak = this.plugin.statisticsManager.calcStreak(this.history);
		const focusRate = this.plugin.statisticsManager.calcFocusRate(this.history, rangeStart, rangeEnd);
		const activeHours = this.plugin.statisticsManager.calcActiveHours(this.history, rangeStart, rangeEnd);
		const dailyAvg = this.plugin.statisticsManager.calcDailyAverage(this.history, rangeStart, rangeEnd);
		const speed = this.plugin.statisticsManager.calcWritingSpeed(this.history, rangeStart, rangeEnd);

		let totalWords = 0;
		for (const stat of Object.values(this.history)) { totalWords += stat.addedWords || 0; }

		const metrics: { label: string; value: string }[] = [
			{ label: t('common.consecutive-creation'), value: t('common.consecutive-days', { count: streak }) },
			{ label: t('common.active-period'), value: activeHours || '--' },
			{ label: t('common.focus-efficiency'), value: `${focusRate}%` },
			{ label: t('common.writing-speed'), value: speed > 0 ? formatCount(speed) : '--' },
			{ label: t('common.daily-word-average'), value: formatCount(dailyAvg) },
			{ label: t('common.accumulated-words'), value: formatCount(totalWords) },
			{ label: t('common.task-completion'), value: '--' },
			{ label: t('common.novel-completion'), value: '--' },
		];

		metrics.forEach(m => {
			const card = this.efficiencyContainer.createDiv({ cls: 'wn-stats-efficiency-card' });
			card.createDiv({ cls: 'wn-stats-efficiency-label', text: m.label });
			card.createDiv({ cls: 'wn-stats-efficiency-value', text: m.value });
		});

		void (async () => {
			if (!this.plugin.homepageManager) return;
			const folders = this.plugin.homepageManager.getNovelFolders();
			for (const novel of folders) {
				if (!novel.metadata) {
					novel.metadata = await this.plugin.homepageManager.getNovelMetadata(novel.folderPath);
				}
			}
			const taskComp = await this.plugin.statisticsManager.calcTaskCompletion(folders);
			const novelRate = this.plugin.statisticsManager.calcNovelCompletionRate(folders);

			const taskVal = taskComp.total > 0 ? `${taskComp.completed}/${taskComp.total}` : '--';
			const novelVal = folders.length > 0 ? `${novelRate}%` : '--';

			const cards = this.efficiencyContainer.querySelectorAll('.wn-stats-efficiency-card');
			if (cards.length >= 8) {
				const taskValEl = cards[6].querySelector('.wn-stats-efficiency-value');
				if (taskValEl) taskValEl.textContent = taskVal;

				const novelValEl = cards[7].querySelector('.wn-stats-efficiency-value');
				if (novelValEl) novelValEl.textContent = novelVal;
			}
		})();
	}

	private renderHeatmap(): void {
		this.heatContainer.empty();

		const now = window.moment();
		const rangeStart = this.plugin.settings.heatmapStartDate
			? window.moment(this.plugin.settings.heatmapStartDate)
			: now.clone().startOf('year');
		const rangeEnd = this.plugin.settings.heatmapEndDate
			? window.moment(this.plugin.settings.heatmapEndDate)
			: now.clone().endOf('year');

		const alignedStart = rangeStart.clone().isoWeekday(1);
		const alignedEnd = rangeEnd.clone().isoWeekday(7);

		const totalWeeks = Math.ceil(alignedEnd.diff(alignedStart, 'days') / 7) + 1;

			// 图例放右上角，先清除旧的
		const existingLegend = this.heatHeadingEl.querySelector(".wn-stats-heatmap-legend-inline");
		if (existingLegend) existingLegend.remove();
		const legendRow = this.heatHeadingEl.createDiv({ cls: 'wn-stats-heatmap-legend-inline' });
		const negCell = legendRow.createDiv({ cls: "wn-stats-heatmap-legend-cell wn-heat-negative" });
		setTooltip(negCell, t('modal.legend-negative'));

		HEAT_LEVELS.forEach(level => {
			const cell = legendRow.createDiv({ cls: `wn-stats-heatmap-legend-cell ${level.cls}` });
			const nextLevel = HEAT_LEVELS[HEAT_LEVELS.indexOf(level) + 1];
			if (level.min === 0) {
				setTooltip(cell, t('modal.legend-0'));
			} else if (nextLevel) {
				setTooltip(cell, t('modal.legend-range', { min: level.min, max: nextLevel.min - 1 }));
			} else {
				setTooltip(cell, t('modal.legend-plus', { min: level.min }));
			}
		});

			// 月份标注区
		const monthRow = this.heatContainer.createDiv({ cls: 'wn-stats-heatmap-months' });
		const totalMonths = rangeEnd.diff(rangeStart, 'months') + 1;
		for (let m = 0; m < totalMonths; m++) {
			const monthStart = rangeStart.clone().add(m, 'months').startOf('month');
			if (monthStart.isAfter(rangeEnd)) continue;
			const w = Math.floor(monthStart.clone().isoWeekday(1).add(7, 'days').diff(alignedStart, 'days') / 7);
			if (w >= 0 && w < totalWeeks) {
				const spacer = monthRow.createDiv({ cls: 'wn-stats-heatmap-month-label' });
				spacer.setText(monthStart.format('MMM'));
				spacer.setCssProps({ left: `${(w / totalWeeks) * 100}%` });
			}
		}

		const isDetached = typeof createDiv === 'function';
		const gridContainer = isDetached
			? createDiv({ cls: 'wn-stats-heatmap-grid' })
			: this.heatContainer.createDiv({ cls: 'wn-stats-heatmap-grid' });
		const dayLabels = t('common.heatmap-day-labels').split('');

		for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek++) {
			const row = gridContainer.createDiv({ cls: 'wn-stats-heatmap-row' });
			const labelEl = row.createDiv({ cls: 'wn-stats-heatmap-day-label' });
			labelEl.setText(dayLabels[dayOfWeek]);

			for (let w = 0; w < totalWeeks; w++) {
				const cellDate = alignedStart.clone().add(w, 'weeks').add(dayOfWeek, 'days');
				const dateStr = cellDate.format('YYYY-MM-DD');
				const stat = this.history[dateStr];

				const cell = row.createDiv({ cls: 'wn-stats-heatmap-cell' });

				if (cellDate.isSame(now, 'day')) {
					cell.addClass('wn-stats-heatmap-today');
				}

				const isFuture = cellDate.isAfter(now, 'day');

				if (stat) {
					const words = stat.addedWords || 0;
					cell.addClass(getHeatClass(words));
					const focusH = ((stat.focusMs || 0) / 3600000).toFixed(1);
					const details = `${t('modal.metric-words')}: ${words}\n${t('modal.metric-focus-time')}: ${focusH}h`;
					if (isFuture) {
						cell.addClass('wn-stats-heatmap-future');
						setTooltip(cell, `${dateStr}\n${details}`, { classes: ['wn-tooltip-left'] });
					} else {
						bindDailyStatsTrigger(cell, {
							app: this.app,
							plugin: this.plugin,
							date: dateStr,
							details
						});
					}
				} else if (isFuture) {
					cell.addClass('wn-stats-heatmap-future');
					setTooltip(cell, dateStr);
				} else {
					cell.addClass('wn-heat-0');
					bindDailyStatsTrigger(cell, {
						app: this.app,
						plugin: this.plugin,
						date: dateStr
					});
				}
			}
		}
		if (isDetached) {
			this.heatContainer.appendChild(gridContainer);
		}
	}

	renderData(options?: { preserveScroll?: boolean; deferScroll?: boolean }) {
		this.cancelTrendOverlayRaf();
		this.cancelInitialScrollRaf();
		const prevScrollLeft = this.scrollWrapper.scrollLeft;
		this.chartContainer.empty();
		const aggregated = this.aggregateData();
		const keys = Object.keys(aggregated).sort();
		const currentKey = getCurrentKey(this.currentTab);

		let displayKeys = keys;
		if (this.currentTab === 'day') {
			if (keys.length === 0) {
				displayKeys = [];
			} else {
				const today = window.moment().startOf('day');
				const calendarKeys: string[] = [];
				for (let offset = 29; offset >= 0; offset--) {
					const dayKey = today.clone().subtract(offset, 'days').format('YYYY-MM-DD');
					if (!aggregated[dayKey]) {
						aggregated[dayKey] = { words: 0, focusMs: 0, slackMs: 0 };
					}
					calendarKeys.push(dayKey);
				}
				displayKeys = calendarKeys;
			}
		}

		if (displayKeys.length === 0) {
			this.chartContainer.createDiv({ text: t('modal.no-data'), cls: 'wn-stats-empty-msg' });
			return;
		}

		const getValue = (data: { words: number, focusMs: number, slackMs: number }) => {
			if (this.currentMetric === 'words') return data.words;
			if (this.currentMetric === 'focusTime') return data.focusMs;
			if (this.currentMetric === 'slackTime') return data.slackMs;
			if (this.currentMetric === 'totalTime') return data.focusMs + data.slackMs;
			return 0;
		};

		this.renderBarChart(
			displayKeys,
			aggregated,
			getValue,
			currentKey,
			Boolean(options?.preserveScroll),
			prevScrollLeft,
			Boolean(options?.deferScroll)
		);
	}

	private renderBarChart(
		displayKeys: string[],
		aggregated: Record<string, { words: number, focusMs: number, slackMs: number }>,
		getValue: (data: { words: number, focusMs: number, slackMs: number }) => number,
		currentKey: string,
		preserveScroll: boolean,
		prevScrollLeft: number,
		deferScroll: boolean
	): void {
		this.chartContainer.addClass('wn-stats-bar-mode');
		
		const maxAbsValue = Math.max(...displayKeys.map(k => Math.abs(getValue(aggregated[k]))), 1);

		displayKeys.forEach((key) => {
			const data = aggregated[key];
			const col = this.chartContainer.createDiv({ cls: 'wn-stats-large-col' });
			const track = col.createDiv({ cls: 'wn-stats-bar-track' });

			const val = getValue(data);
			const heightPercent = val === 0 ? 2 : Math.max(4, (Math.abs(val) / maxAbsValue) * 100);
			const bar = track.createDiv({ cls: 'wn-stats-large-bar' });
			bar.setCssProps({ height: `${heightPercent}%` });


			if (val < 0) {
				bar.addClass('wn-bar-negative');
			} else {
				const ratio = val / maxAbsValue;
				if (ratio >= 0.8) bar.addClass('wn-bar-high');
				else if (ratio >= 0.5) bar.addClass('wn-bar-medium');
				else if (ratio >= 0.2) bar.addClass('wn-bar-low');
				else bar.addClass('wn-bar-minimal');
			}

			const totalMs = data.focusMs + data.slackMs;
			const details = `${t('common.accumulated-words')}: ${data.words.toLocaleString()}
${t('modal.metric-total-time')}: ${formatDuration(totalMs)}
${t('modal.metric-focus-time')}: ${formatDuration(data.focusMs)}
${t('modal.metric-slack-time')}: ${formatDuration(data.slackMs)}`;
			if (this.currentTab === 'day') {
				bindDailyStatsTrigger(col, {
					app: this.app,
					plugin: this.plugin,
					date: key,
					details
				});
			} else {
				setTooltip(bar, `${t('modal.metric-words')}: ${key}\n${details}`, { classes: ['wn-tooltip-left'] });
			}

			col.createDiv({ cls: 'wn-stats-large-label', text: this.formatLabel(key, key === currentKey) });

			let displayStr = '';
			if (this.currentMetric === 'words') {
				displayStr = formatCount(val);
			} else {
				displayStr = formatDuration(val);
			}

			const valueEl = col.createDiv({ cls: 'wn-stats-large-value', text: displayStr });
			if (val < 0) {
				valueEl.addClass('wn-bar-negative-text');
			}
		});

		
		this.renderTrendOverlay(displayKeys, aggregated, getValue);
		if (deferScroll) {
			const win = this.contentEl.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : undefined);
			if (typeof win?.requestAnimationFrame === 'function') {
				this.initialScrollRaf = {
					win,
					id: win.requestAnimationFrame(() => {
						this.initialScrollRaf = null;
						if (!this.chartContainer || this.chartContainer.isConnected === false) return;
						this.scrollToCurrent(displayKeys, currentKey, preserveScroll, prevScrollLeft);
					})
				};
				return;
			}
		}
		this.scrollToCurrent(displayKeys, currentKey, preserveScroll, prevScrollLeft);
	}

	private tryRenderTrendOverlay(
		displayKeys: string[],
		aggregated: Record<string, { words: number, focusMs: number, slackMs: number }>,
		getValue: (data: { words: number, focusMs: number, slackMs: number }) => number
	): boolean {
		const container = this.chartContainer;
		if (!container || container.isConnected === false) return false;
		if (typeof container.getBoundingClientRect !== 'function') return false;
		const doc = this.contentEl.ownerDocument ?? (typeof activeDocument !== 'undefined' ? activeDocument : undefined);
		const createElementNS = doc?.['createElementNS'];
		if (typeof createElementNS !== 'function') return false;
		const bars = container.querySelectorAll('.wn-stats-large-bar');
		if (bars.length < 2) return false;

		const containerRect = container.getBoundingClientRect();
		const containerH = container.offsetHeight;
		if (containerH <= 0 || containerRect.width <= 0) return false;

		const points: { x: number, y: number, val: number }[] = [];
		let baseline = 0;
		bars.forEach((bar, i) => {
			const barRect = bar.getBoundingClientRect();
			const x = barRect.left - containerRect.left + barRect.width / 2;
			const yShift = barRect.top - containerRect.top + 6;
			baseline = barRect.bottom - containerRect.top;
			const val = getValue(aggregated[displayKeys[i]]);
			points.push({ x, y: yShift, val });
		});

		// Clamp: trend line must not go below bar baseline
		baseline = Math.round(baseline);
		points.forEach(p => { p.y = Math.min(p.y, baseline); });
		// If all points clamped to baseline, trend line has no useful shape - skip overlay
		const allClamped = points.every(p => p.y >= baseline - 2);
		if (allClamped) return true;

		const totalW = container.scrollWidth;
		const svgW = Math.max(totalW, container.offsetWidth);

		const svgNS = 'http://www.w3.org/2000/svg';
		const svgEl = doc['createElementNS'](svgNS, 'svg');
		svgEl.setAttribute('class', 'wn-stats-trend-overlay');
		svgEl.setAttribute('viewBox', `0 0 ${svgW} ${containerH}`);
		svgEl.setAttribute('preserveAspectRatio', 'none');
		svgEl.setCssStyles({ width: `${svgW}px` });
		svgEl.setCssStyles({ height: `${containerH}px` });

		const defsEl = doc['createElementNS'](svgNS, 'defs');

		const linearGradient = doc['createElementNS'](svgNS, 'linearGradient');
		linearGradient.setAttribute('id', 'trendGrad');
		linearGradient.setAttribute('x1', '0');
		linearGradient.setAttribute('y1', '0');
		linearGradient.setAttribute('x2', '0');
		linearGradient.setAttribute('y2', '1');

		const stop1 = doc['createElementNS'](svgNS, 'stop');
		stop1.setAttribute('offset', '0%');
		stop1.setAttribute('stop-color', 'var(--interactive-accent)');
		stop1.setAttribute('stop-opacity', '0.25');
		linearGradient.appendChild(stop1);

		const stop2 = doc['createElementNS'](svgNS, 'stop');
		stop2.setAttribute('offset', '50%');
		stop2.setAttribute('stop-color', 'var(--interactive-accent)');
		stop2.setAttribute('stop-opacity', '0.08');
		linearGradient.appendChild(stop2);

		const stop3 = doc['createElementNS'](svgNS, 'stop');
		stop3.setAttribute('offset', '100%');
		stop3.setAttribute('stop-color', 'var(--interactive-accent)');
		stop3.setAttribute('stop-opacity', '0');
		linearGradient.appendChild(stop3);
		defsEl.appendChild(linearGradient);

		const clipPath = doc['createElementNS'](svgNS, 'clipPath');
		clipPath.setAttribute('id', 'trendClip');
		const rect = doc['createElementNS'](svgNS, 'rect');
		rect.setAttribute('x', '0');
		rect.setAttribute('y', '0');
		rect.setAttribute('width', svgW.toString());
		rect.setAttribute('height', baseline.toString());
		clipPath.appendChild(rect);
		defsEl.appendChild(clipPath);

		svgEl.appendChild(defsEl);

		const curvePath = this.buildSmoothCurvePath(points);
		const bottomY = baseline;
		const fillClose = ` L${points[points.length - 1].x.toFixed(1)},${bottomY} L${points[0].x.toFixed(1)},${bottomY} Z`;

		const path1 = doc['createElementNS'](svgNS, 'path');
		path1.setAttribute('d', curvePath + fillClose);
		path1.setAttribute('fill', 'url(#trendGrad)');
		path1.setAttribute('clip-path', 'url(#trendClip)');
		svgEl.appendChild(path1);

		const path2 = doc['createElementNS'](svgNS, 'path');
		path2.setAttribute('d', curvePath);
		path2.setAttribute('fill', 'none');
		path2.setAttribute('stroke', 'var(--interactive-accent)');
		path2.setAttribute('stroke-width', '1.2');
		path2.setAttribute('stroke-dasharray', '6,4');
		path2.setAttribute('opacity', '0.35');
		path2.setAttribute('clip-path', 'url(#trendClip)');
		svgEl.appendChild(path2);

		const existing = container.querySelector('.wn-stats-trend-overlay-wrapper');
		if (existing) existing.remove();

		const wrapper = container.createDiv({ cls: 'wn-stats-trend-overlay-wrapper' });
		wrapper.appendChild(svgEl);
		return true;
	}

	private renderTrendOverlay(
		displayKeys: string[],
		aggregated: Record<string, { words: number, focusMs: number, slackMs: number }>,
		getValue: (data: { words: number, focusMs: number, slackMs: number }) => number
	): void {
		this.cancelTrendOverlayRaf();
		if (displayKeys.length < 2) return;

		if (this.tryRenderTrendOverlay(displayKeys, aggregated, getValue)) {
			return;
		}

		const win = this.contentEl.ownerDocument?.defaultView ?? window;
		this.trendOverlayRaf = {
			win,
			id: win.requestAnimationFrame(() => {
				this.trendOverlayRaf = null;
				this.tryRenderTrendOverlay(displayKeys, aggregated, getValue);
			})
		};
	}

		private buildSmoothCurvePath(points: { x: number, y: number }[]): string {
		if (points.length < 2) return '';
		if (points.length === 2) {
			return `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)} L${points[1].x.toFixed(1)},${points[1].y.toFixed(1)}`;
		}

		// Catmull-Rom to Cubic Bezier conversion
		// For each segment i→i+1, compute control points from surrounding points
		const hTension = 0.4;
const vTension = 0.2;
		let path = `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;

		for (let i = 0; i < points.length - 1; i++) {
			const p0 = points[Math.max(0, i - 1)];
			const p1 = points[i];
			const p2 = points[i + 1];
			const p3 = points[Math.min(points.length - 1, i + 2)];

			const cp1x = p1.x + (p2.x - p0.x) * hTension;
			const cp1y = p1.y + (p2.y - p0.y) * vTension;
			const cp2x = p2.x - (p3.x - p1.x) * hTension;
			const cp2y = p2.y - (p3.y - p1.y) * vTension;

			path += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
		}

		return path;
	}
	private scrollToCurrent(
		displayKeys: string[],
		currentKey: string,
		preserveScroll: boolean,
		prevScrollLeft: number
	): void {
		const wrapper = this.scrollWrapper;
		if (preserveScroll) {
			wrapper.scrollLeft = prevScrollLeft;
			return;
		}

		const idx = displayKeys.indexOf(currentKey);
		if (idx <= 0) {
			wrapper.scrollLeft = 0;
			return;
		}

		const container = this.chartContainer;
		const cols = container.querySelectorAll('.wn-stats-large-col');
		if (cols[idx]) {
			const colEl = cols[idx] as HTMLElement;
			const scrollTarget = colEl.offsetLeft - wrapper.offsetWidth / 2 + colEl.offsetWidth / 2;
			wrapper.scrollLeft = Math.max(0, scrollTarget);
		}
	}

	aggregateData() {
		return this.plugin.statisticsManager.aggregateHistoryData(this.history, this.currentTab);
	}

	formatLabel(key: string, isCurrent: boolean): string {
		if (isCurrent) {
		if (this.currentTab === 'day') return t('common.today');
		if (this.currentTab === 'week') return t('common.this-week');
		if (this.currentTab === 'month') return t('common.this-month');
		if (this.currentTab === 'year') return t('common.this-year');
		}
		if (this.currentTab === 'day') return key.substring(5);
		if (this.currentTab === 'month') return key.substring(2);
		if (this.currentTab === 'week') {
			const match = key.match(/(\d{4})-W(\d+)/);
			return match ? `${match[1].substring(2)}W${match[2]}` : key;
		}
		return key;
	}

	onClose() {
		this.cancelTrendOverlayRaf();
		this.cancelInitialScrollRaf();
		this.mobileFilterDropdowns.forEach(d => d.close());
		this.mobileFilterDropdowns = [];
		this.contentEl.empty();
	}
}
