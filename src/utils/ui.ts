import { showPluginNotice, showWarningNotice } from '../services/PluginNoticeService';
import { Logger } from '../utils/Logger';
import { requireApiVersion, type ButtonComponent, type SliderComponent } from 'obsidian';
import { t } from '../i18n';
import { cleanForPlainCopy, type MarkdownCleanerOptions } from './markdownCleaner';

/** Return the destructive CSS class supported by the current Obsidian version. */
export function getDestructiveButtonClass(): 'mod-destructive' | 'mod-warning' {
	return requireApiVersion('1.13.0') ? 'mod-destructive' : 'mod-warning';
}

/** Apply destructive styling through the native button API when available. */
export function applyDestructiveButtonStyle(button: ButtonComponent): void {
	if (requireApiVersion('1.13.0')) {
		button.setDestructive();
	} else {
		button.buttonEl.addClass('mod-warning');
	}
}

/**
 * Show an inline numeric value next to a slider on pre-1.13 Obsidian hosts
 * (1.13+ hosts render slider values natively; when a unit is provided, render only the unit suffix).
 */
export function attachLegacySliderValue(slider: SliderComponent, unit = ''): void {
	const sliderEl = slider?.sliderEl;
	const parentEl = sliderEl?.parentElement;
	if (!sliderEl || !parentEl) return;

	if (requireApiVersion('1.13.0')) {
		if (unit) {
			parentEl.createSpan({
				cls: 'wn-slider-unit',
				text: unit
			});
		}
		return;
	}

	const formatValue = (raw: string): string => (unit ? `${raw} ${unit}` : raw);
	const valueEl = parentEl.createSpan({
		cls: 'wn-slider-value',
		text: formatValue(sliderEl.value || String(slider.getValue()))
	});
	sliderEl.addEventListener('input', () => {
		valueEl.textContent = formatValue(sliderEl.value);
	});
}

/**
 * 复制并清理 Markdown 语法，只保留纯文本内容
 */
export async function copyDocumentContent(title: string, rawContent: string, options: MarkdownCleanerOptions = {}): Promise<void> {
	const cleanContent = cleanForPlainCopy(rawContent, options);

	const contentWithTitle = title ? `${title}\n\n${cleanContent.trim()}` : cleanContent.trim();
	try {
		await navigator.clipboard.writeText(contentWithTitle);
		showPluginNotice(t('notice.copy-success'));
	} catch (err) {
		Logger.error('[Plugin] 复制失败:', err);
		showWarningNotice(t('notice.copy-failed'));
	}
}
