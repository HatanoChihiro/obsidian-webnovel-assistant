import { showImportantNotice, showPluginNotice } from '../services/PluginNoticeService';
import type { App, SettingDefinitionItem, TextAreaComponent } from 'obsidian';
import { Modal, PluginSettingTab, SearchComponent, Setting, TFile, MarkdownView, setIcon, setTooltip } from 'obsidian';
import type { Plugin } from 'obsidian';
import { isDesktop, getPlatformTier, isLorePopoverEnabled, resolveHoverCardDelay } from '../utils/platform';
import { ObsOverlayServer } from '../services/ObsServer';
import { ChapterSorter } from '../services/ChapterSorter';
import {
	searchSettingsCatalogue,
	type SettingCatalogueEntry
} from '../services/SettingsSearchService';
import { MobileFloatingStats } from './MobileFloatingStats';
import type { FloatingStickyNote } from './StickyNote';
import type { HoverCardDelayKey, MobileDashboardStatKey, ThemeScheme } from '../types/settings';
import { detectInstalledFastNoteSyncConfig } from '../services/FastNoteSyncSnapshotClient';
import { WORKBENCH_BOARD_IDS, getWorkbenchBoardLabel } from './workbenchBoards';
import {
	VALIDATION_RULES,
	DEFAULT_PROOFREADING_SETTINGS,
	DEFAULT_HOVER_CARD_DELAYS,
	HOVER_CARD_DELAY_MIN_MS,
	HOVER_CARD_DELAY_MAX_MS,
	HOVER_CARD_DELAY_STEP_MS,
	VIEW_TYPES
} from '../constants';
import { renderManuscriptStatusCheckboxes } from './components/ManuscriptStatusCheckboxes';
import { sanitizeMobileDashboardItems, toggleMobileDashboardItem } from '../services/MobileDashboardStats';
import { sanitizeMobileAuxPanelState, sanitizeMobileCutoutOffset } from '../services/MobileImmersivePanelGeometry';
import { MOBILE_AUX_VIEW_LABEL_KEYS } from './MobileImmersiveController';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import { LoreCardPreview } from './components/LoreCardPreview';
import { LoreHoverPopover } from './LoreHoverPopover';
import { t, setLocale, detectLocale, type Locale } from '../i18n';
import { getDefaultFileName, getProofreadingTypeLabel } from '../i18n/data-keys';
import { FolderSuggestModal } from './FolderSuggestModal';
import { FileSuggestModal } from './FileSuggestModal';
import { Logger } from '../utils/Logger';
import { formatIgnoredContextSnippet } from '../utils/proofreadingHelpers';
import { parseDirectorySettingLines, formatDirectorySettingLines } from '../utils/settingHelpers';
import { applyDestructiveButtonStyle, attachLegacySliderValue, getDestructiveButtonClass } from '../utils/ui';

class HistoryRestoreConfirmModal extends Modal {
	constructor(app: App, private onConfirm: () => Promise<void>) {
		super(app);
		this.modalEl.addClass('wn-plugin-modal', 'wn-modal-content-heading');
	}

	onOpen(): void {
		new Setting(this.contentEl)
			.setName(t('setting.history-restore-confirm-title'))
			.setDesc(t('setting.history-restore-confirm-desc'))
			.setHeading();

		const actions = this.contentEl.createDiv({ cls: 'wn-base-button-container' });
		const cancel = actions.createEl('button', { type: 'button', text: t('common.cancel') });
		cancel.onclick = () => this.close();
		const confirm = actions.createEl('button', {
			type: 'button',
			text: t('setting.history-restore-button'),
			cls: getDestructiveButtonClass()
		});
		confirm.onclick = async () => {
			confirm.disabled = true;
			try {
				await this.onConfirm();
				this.close();
			} catch (error) {
				Logger.error('[SettingsTab] 恢复历史数据失败:', error);
				showPluginNotice(t('notice.history-restore-failed'));
				confirm.disabled = false;
			}
		};
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * 插件设置面板
 * 提供所有配置选项的界面
 */
export class AccurateCountSettingTab extends PluginSettingTab {
	plugin: WebNovelAssistantPlugin;
	private activeTab: string = 'general';
	private searchQuery: string = '';
	private isSearchComposing: boolean = false;
	private searchComponent: SearchComponent | null = null;
	private searchResultsRegionEl: HTMLElement | null = null;
	private searchInputListenersCleanup: (() => void) | null = null;
	private highlightTimer: number | null = null;
	private highlightTimerWin: { clearTimeout: (id: number) => void } | null = null;
	private highlightedRowEl: HTMLElement | null = null;
	private fallbackNoticeEl: HTMLElement | null = null;
	private expandedSections = new Set<string>();
	private workspaceSaveQueue: Promise<void> = Promise.resolve();

	constructor(app: App, plugin: WebNovelAssistantPlugin) {
		super(app, plugin as unknown as Plugin);
		this.plugin = plugin;
	}

	public getSettingDefinitions(): SettingDefinitionItem[] {
		// 必须返回「数组」而不是对象：Obsidian 1.15 的 SettingTab.update() 里是
		// `for (let a of n)` 遍历本方法的返回值（app.js 505:57868 的 uz/r），
		// 返回 {} 会抛 TypeError: n is not iterable，令 onload 中断、插件无法启用。
		// 1.14 及更早版本用的是下标循环，不会报错，所以这是个潜伏下来的隐患。
		// 这里刻意返回空数组，使 1.13+ 宿主回落到 legacy display() 入口，以保留自定义多标签与搜索面板。
		return [];
	}

	override hide(): void {
		this.cleanupSearchInputListeners();
		this.clearSearchHighlight(true);
		this.searchQuery = '';
		this.isSearchComposing = false;
		this.searchComponent = null;
		this.searchResultsRegionEl = null;
		super.hide();
	}

	display(): void {
		this.expandedSections.clear();
		this.renderSettings();
	}

	private renderSettings(): void {
		const { containerEl } = this;
		const ownerDoc = containerEl.ownerDocument;
		const prevInputEl = this.searchComponent?.inputEl ?? null;
		const wasSearchFocused = Boolean(prevInputEl && ownerDoc.activeElement === prevInputEl);
		const prevSelectionStart = prevInputEl?.selectionStart ?? null;
		const prevSelectionEnd = prevInputEl?.selectionEnd ?? null;
		const scrollTop = containerEl.scrollTop;

		this.cleanupSearchInputListeners();
		this.clearSearchHighlight(true);
		containerEl.empty();

		// Add GitHub link box
		const githubBox = containerEl.createDiv({
			cls: 'wn-settings-banner'
		});
		githubBox.createSpan({ text: t('setting.github-guide-prefix'), cls: 'text-muted' });
		githubBox.createEl('a', {
			text: 'HatanoChihiro/obsidian-webnovel-assistant',
			href: 'https://github.com/HatanoChihiro/obsidian-webnovel-assistant/releases',
			cls: 'wn-github-link'
		});

		this.renderSearchSection(containerEl);

		// 创建选项卡头部
		const navContainer = containerEl.createDiv({ cls: 'webnovel-settings-tabs' });
		const allTabs = [
			{ id: 'general', name: t('setting.tab-general') },
			{ id: 'typography', name: t('setting.tab-typography'), icon: 'align-left' },
			{ id: 'proofreading', name: t('setting.proofreading-title'), icon: 'spell-check' },
			{ id: 'wordcount', name: t('setting.tab-wordcount') },
			{ id: 'creative', name: t('setting.tab-creative'), icon: 'pen-tool' },
			{ id: 'immersive', name: t('setting.tab-immersive'), icon: 'maximize' },
			{ id: 'obs', name: t('setting.tab-obs') }
		];

		const tabs = allTabs;

		if (!tabs.some(tab => tab.id === this.activeTab)) {
			this.activeTab = 'general';
		}

		tabs.forEach(tab => {
			const isSelected = this.activeTab === tab.id;
			const tabEl = navContainer.createDiv({
				cls: `webnovel-tab-item ${isSelected ? 'is-active' : ''}`,
				text: tab.name,
				attr: {
					role: 'button',
					tabindex: '0',
					'aria-pressed': String(isSelected)
				}
			});
			const selectTab = () => {
				this.activeTab = tab.id;
				this.renderSettings();
			};
			tabEl.onclick = selectTab;
			tabEl.addEventListener('keydown', (e: KeyboardEvent) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					selectTab();
					containerEl.querySelector<HTMLElement>('.webnovel-tab-item.is-active')?.focus({ preventScroll: true });
				}
			});
		});

		// 渲染对应选项卡内容到独立容器，再自动按子标题折叠
		const tabContentEl = containerEl.createDiv({ cls: 'wn-settings-tab-content' });
		if (this.activeTab === 'general') {
			this.displayGeneralSettings(tabContentEl);
		} else if (this.activeTab === 'typography') {
			this.displayTypographySettings(tabContentEl);
		} else if (this.activeTab === 'proofreading') {
			this.displayProofreadingSettings(tabContentEl);
		} else if (this.activeTab === 'wordcount') {
			this.displayWordCountSettings(tabContentEl);
		} else if (this.activeTab === 'creative') {
			this.displayCreativeSettings(tabContentEl);
		} else if (this.activeTab === 'immersive') {
			this.displayImmersiveModeSettings(tabContentEl);
		} else if (this.activeTab === 'obs') {
			this.displayDataSettings(tabContentEl);
		}
		this.applyCollapsibleSections(tabContentEl);

		// 同步恢复滚动位置，在浏览器完成绘制前生效，避免延迟执行导致的画面跳动
		if (typeof containerEl.scrollTo === 'function') {
			containerEl.scrollTo(0, scrollTop);
		}

		if (wasSearchFocused && this.searchComponent?.inputEl) {
			const nextInputEl = this.searchComponent.inputEl;
			nextInputEl.focus({ preventScroll: true });
			if (
				prevSelectionStart !== null &&
				prevSelectionEnd !== null &&
				typeof nextInputEl.setSelectionRange === 'function'
			) {
				nextInputEl.setSelectionRange(prevSelectionStart, prevSelectionEnd);
			}
		}
	}

	private renderSearchSection(containerEl: HTMLElement): void {
		const searchContainer = containerEl.createDiv({ cls: 'wn-settings-search-container' });
		const searchBarEl = searchContainer.createDiv({ cls: 'wn-settings-search-bar' });
		const resultsRegionEl = searchContainer.createDiv({ cls: 'wn-settings-search-results-region is-hidden' });
		resultsRegionEl.hidden = true;
		this.searchResultsRegionEl = resultsRegionEl;

		const searchComponent = new SearchComponent(searchBarEl);
		searchComponent.setPlaceholder(t('setting.search-placeholder'));
		searchComponent.setValue(this.searchQuery);
		this.searchComponent = searchComponent;

		const inputEl = searchComponent.inputEl;
		inputEl.setAttribute('aria-label', t('setting.search-placeholder'));

		const onCompositionStart = () => {
			this.isSearchComposing = true;
		};

		const onCompositionEnd = () => {
			this.isSearchComposing = false;
			this.searchQuery = inputEl.value;
			this.updateSearchResultsRegion();
		};

		const onInputCapture = (event: Event) => {
			const eventIsComposing = 'isComposing' in event && event.isComposing === true;
			if (eventIsComposing) {
				this.isSearchComposing = true;
			}
		};

		const onKeyDown = (event: KeyboardEvent) => {
			const eventIsComposing = 'isComposing' in event && event.isComposing === true;
			if (this.isSearchComposing || eventIsComposing) return;

			if (event.key === 'Escape') {
				if (this.searchQuery.length > 0 || inputEl.value.length > 0) {
					event.preventDefault();
					event.stopPropagation();
					this.clearSearchQueryAndResults(true);
				}
				return;
			}

			if (event.key === 'Enter') {
				if (this.searchQuery.trim().length > 0) {
					event.preventDefault();
					event.stopPropagation();
					const matches = searchSettingsCatalogue(this.searchQuery, { tier: getPlatformTier() });
					if (matches.length > 0) {
						this.navigateToSearchResult(matches[0].entry);
					}
				}
			}
		};

		inputEl.addEventListener('compositionstart', onCompositionStart);
		inputEl.addEventListener('compositionend', onCompositionEnd);
		inputEl.addEventListener('input', onInputCapture, true);
		inputEl.addEventListener('keydown', onKeyDown, true);

		this.searchInputListenersCleanup = () => {
			inputEl.removeEventListener('compositionstart', onCompositionStart);
			inputEl.removeEventListener('compositionend', onCompositionEnd);
			inputEl.removeEventListener('input', onInputCapture, true);
			inputEl.removeEventListener('keydown', onKeyDown, true);
		};

		searchComponent.onChange((value: string) => {
			if (this.isSearchComposing && value.length > 0) {
				return;
			}
			if (value.length === 0) {
				this.isSearchComposing = false;
			}
			this.searchQuery = value;
			this.updateSearchResultsRegion();
		});

		if (this.searchQuery.trim().length > 0) {
			this.updateSearchResultsRegion();
		}
	}

	private cleanupSearchInputListeners(): void {
		if (this.searchInputListenersCleanup) {
			this.searchInputListenersCleanup();
			this.searchInputListenersCleanup = null;
		}
	}

	private clearSearchQueryAndResults(refocusInput: boolean): void {
		this.searchQuery = '';
		this.isSearchComposing = false;
		if (this.searchComponent) {
			this.searchComponent.setValue('');
			if (refocusInput && this.searchComponent.inputEl) {
				this.searchComponent.inputEl.focus({ preventScroll: true });
			}
		}
		this.updateSearchResultsRegion();
	}

	private updateSearchResultsRegion(): void {
		const regionEl = this.searchResultsRegionEl;
		if (!regionEl) return;

		regionEl.empty();
		const trimmed = this.searchQuery.trim();
		if (!trimmed) {
			regionEl.addClass('is-hidden');
			regionEl.hidden = true;
			return;
		}

		regionEl.removeClass('is-hidden');
		regionEl.hidden = false;

		const results = searchSettingsCatalogue(this.searchQuery, { tier: getPlatformTier() });

		const statusEl = regionEl.createDiv({
			cls: 'wn-settings-search-status',
			text: results.length > 0
				? t('setting.search-results-count', { count: results.length })
				: t('setting.search-no-results')
		});
		statusEl.setAttribute('role', 'status');
		statusEl.setAttribute('aria-live', 'polite');

		if (results.length === 0) {
			return;
		}

		const listEl = regionEl.createDiv({
			cls: 'wn-settings-search-list'
		});

		for (const result of results) {
			const itemBtn = listEl.createEl('button', {
				cls: 'wn-settings-search-item',
				type: 'button'
			});
			itemBtn.setAttribute('data-setting-id', result.entry.id);
			itemBtn.setAttribute('data-setting-category', result.entry.category);

			const headerEl = itemBtn.createDiv({ cls: 'wn-settings-search-item-header' });
			const categoryBadgeText =
				result.sectionLabel &&
				result.sectionLabel !== result.categoryLabel &&
				result.sectionLabel !== result.title
					? `${result.categoryLabel} · ${result.sectionLabel}`
					: result.categoryLabel;

			headerEl.createSpan({
				cls: 'wn-settings-search-item-category',
				text: categoryBadgeText
			});
			headerEl.createSpan({
				cls: 'wn-settings-search-item-title',
				text: result.title
			});

			itemBtn.createDiv({
				cls: 'wn-settings-search-item-desc',
				text: result.description
			});

			itemBtn.onclick = () => {
				this.navigateToSearchResult(result.entry);
			};
		}
	}

	private navigateToSearchResult(entry: SettingCatalogueEntry): void {
		this.searchQuery = '';
		this.isSearchComposing = false;
		this.activeTab = entry.category;
		this.renderSettings();

		const resolved = this.resolveSearchTarget(entry);
		if (!resolved) return;

		const targetEl = resolved.element;
		this.expandSectionContaining(targetEl);
		if (typeof targetEl.scrollIntoView === 'function') {
			targetEl.scrollIntoView({ block: 'center' });
		}

		targetEl.addClass('wn-settings-search-highlight');
		if (resolved.isFallback) {
			const fallbackMessage = t('setting.search-conditional-fallback-hint', {
				target: t(entry.titleKey),
				parent: t(resolved.matchedFallbackKey ?? entry.sectionKey ?? entry.categoryNameKey)
			});
			const infoEl = targetEl.querySelector('.setting-item-info') ?? targetEl;
			const noticeEl = infoEl.createDiv({
				cls: 'wn-settings-search-fallback-notice',
				text: fallbackMessage
			});
			noticeEl.setAttribute('role', 'status');
			noticeEl.setAttribute('aria-live', 'polite');
			this.fallbackNoticeEl = noticeEl;
		}

		if (!targetEl.getAttribute('tabindex')) {
			targetEl.setAttribute('tabindex', '-1');
		}
		targetEl.focus({ preventScroll: true });
		this.highlightedRowEl = targetEl;

		const win = this.containerEl.ownerDocument.defaultView;
		if (!win) return;
		this.highlightTimerWin = win;
		this.highlightTimer = win.setTimeout(() => {
			this.highlightTimer = null;
			this.highlightTimerWin = null;
			this.clearSearchHighlight(false);
		}, 2400);
	}

	private resolveSearchTarget(entry: SettingCatalogueEntry): { element: HTMLElement; isFallback: boolean; matchedFallbackKey?: string } | null {
		const items = Array.from(this.containerEl.querySelectorAll<HTMLElement>('.setting-item')).filter(item =>
			!item.classList.contains('webnovel-settings-rule-item') && !item.classList.contains('webnovel-add-btn-row'));
		const find = (titleKey: string, sectionKey?: string, heading?: boolean): HTMLElement | undefined => {
			const matches = items.filter(item =>
				item.querySelector('.setting-item-name')?.textContent?.trim() === t(titleKey).trim() &&
				(heading === undefined || item.classList.contains('setting-item-heading') === heading));
			if (matches.length === 1) return matches[0];
			let inSection = !sectionKey;
			for (const item of items) {
				const title = item.querySelector('.setting-item-name')?.textContent?.trim();
				const isHeading = item.classList.contains('setting-item-heading');
				if (title === t(titleKey).trim() && (heading === undefined || isHeading === heading) && inSection) return item;
				if (sectionKey && title === t(sectionKey).trim()) inSection = true;
				else if (isHeading && sectionKey) inSection = false;
			}
			return undefined;
		};
		const direct = find(entry.titleKey, entry.sectionKey, Boolean(entry.isHeading));
		if (direct) return { element: direct, isFallback: false };
		for (const key of [...(entry.fallbackKeys ?? []), ...(entry.sectionKey ? [entry.sectionKey] : [])]) {
			const fallback = find(key);
			if (fallback) return { element: fallback, isFallback: true, matchedFallbackKey: key };
		}
		return null;
	}

	private clearSearchHighlight(removeFallbackNotice: boolean): void {
		if (this.highlightTimer !== null && this.highlightTimerWin) {
			this.highlightTimerWin.clearTimeout(this.highlightTimer);
		}
		this.highlightTimer = null;
		this.highlightTimerWin = null;

		if (this.highlightedRowEl) {
			this.highlightedRowEl.removeClass('wn-settings-search-highlight');
			this.highlightedRowEl = null;
		}
		if (removeFallbackNotice && this.fallbackNoticeEl) {
			this.fallbackNoticeEl.remove();
			this.fallbackNoticeEl = null;
		}
	}

	/**
	 * 将 tabContentEl 内每个 `.setting-item-heading` 与其后直属条目编组为可折叠分区。
	 * 首个子标题之前的顶层项保持常显；默认折叠，同一会话重绘保留展开状态。
	 */
	private applyCollapsibleSections(tabContentEl: HTMLElement): void {
		const children = Array.from(tabContentEl.children) as HTMLElement[];
		const sections: Array<{ headingEl: HTMLElement; bodyEls: HTMLElement[] }> = [];
		let current: { headingEl: HTMLElement; bodyEls: HTMLElement[] } | null = null;

		for (const child of children) {
			const isHeading =
				child.classList.contains('setting-item') &&
				child.classList.contains('setting-item-heading');
			if (isHeading) {
				current = { headingEl: child, bodyEls: [] };
				sections.push(current);
			} else if (current) {
				current.bodyEls.push(child);
			}
		}

		let sectionIdx = 0;
		for (const { headingEl, bodyEls } of sections) {
			if (bodyEls.length === 0) continue;
			const headingText = headingEl.querySelector('.setting-item-name')?.textContent?.trim() || `section-${sectionIdx}`;
			const sectionKey = `${this.activeTab}::${headingText}`;
			const bodyId = `wn-settings-section-body-${this.activeTab}-${sectionIdx++}`;

			const sectionEl = tabContentEl.createDiv({ cls: 'wn-settings-section' });
			sectionEl.setAttribute('data-section-key', sectionKey);
			tabContentEl.insertBefore(sectionEl, headingEl);
			sectionEl.appendChild(headingEl);

			headingEl.classList.add('wn-settings-section-heading');
			headingEl.setAttribute('role', 'button');
			headingEl.setAttribute('tabindex', '0');
			headingEl.setAttribute('aria-controls', bodyId);

			const infoEl = headingEl.querySelector<HTMLElement>('.setting-item-info');
			const chevronEl = headingEl.createSpan({ cls: 'wn-settings-section-chevron' });
			chevronEl.setAttribute('aria-hidden', 'true');
			setIcon(chevronEl, 'chevron-right');
			if (infoEl) {
				headingEl.insertBefore(chevronEl, infoEl);
			} else {
				headingEl.prepend(chevronEl);
			}

			const bodyEl = sectionEl.createDiv({ cls: 'wn-settings-section-body' });
			bodyEl.id = bodyId;
			let itemCount = 0;
			for (const el of bodyEls) {
				if (
					el.classList.contains('setting-item') &&
					!el.classList.contains('webnovel-settings-rule-item') &&
					!el.classList.contains('webnovel-add-btn-row')
				) {
					itemCount++;
				}
				bodyEl.appendChild(el);
			}

			if (itemCount > 0) {
				const countEl = headingEl.createSpan({
					cls: 'wn-settings-section-count',
					text: String(itemCount)
				});
				if (infoEl && infoEl.nextSibling) {
					headingEl.insertBefore(countEl, infoEl.nextSibling);
				} else if (infoEl) {
					headingEl.appendChild(countEl);
				} else {
					headingEl.appendChild(countEl);
				}
			}

			const applyState = (expanded: boolean) => {
				sectionEl.toggleClass('is-collapsed', !expanded);
				bodyEl.hidden = !expanded;
				headingEl.setAttribute('aria-expanded', expanded ? 'true' : 'false');
			};
			applyState(this.expandedSections.has(sectionKey));

			const toggleSection = () => {
				const nextExpanded = sectionEl.classList.contains('is-collapsed');
				if (nextExpanded) {
					this.expandedSections.add(sectionKey);
				} else {
					this.expandedSections.delete(sectionKey);
				}
				applyState(nextExpanded);
			};

			headingEl.addEventListener('click', (event: MouseEvent) => {
				const eventTarget = event.target as HTMLElement | null;
				if (eventTarget && typeof eventTarget.closest === 'function') {
					const interactive = eventTarget.closest('button, a, input, select, textarea, .clickable-icon');
					if (interactive && interactive !== headingEl) return;
				}
				toggleSection();
			});
			headingEl.addEventListener('keydown', (event: KeyboardEvent) => {
				if (event.key === 'Enter' || event.key === ' ') {
					event.preventDefault();
					toggleSection();
				}
			});
		}
	}

	private expandSectionContaining(targetEl: HTMLElement): void {
		let curr: HTMLElement | null = targetEl;
		while (curr) {
			if (curr.classList?.contains('wn-settings-section')) {
				const sectionKey = curr.getAttribute('data-section-key');
				if (sectionKey) this.expandedSections.add(sectionKey);
				curr.classList.remove('is-collapsed');
				const bodyEl = curr.querySelector<HTMLElement>('.wn-settings-section-body');
				if (bodyEl) bodyEl.hidden = false;
				const headingEl = curr.querySelector<HTMLElement>('.wn-settings-section-heading');
				if (headingEl) headingEl.setAttribute('aria-expanded', 'true');
				break;
			}
			curr = curr.parentElement;
		}
	}

	// ── 通用设置 ──
	private displayGeneralSettings(containerEl: HTMLElement): void {
		// 语言切换
		new Setting(containerEl).setName(t('setting.language'))
			.addDropdown(dropdown => {
				dropdown.addOption('zh-CN', '中文 (Chinese)');
				dropdown.addOption('zh-TW', '繁體中文 (Traditional Chinese)');
				dropdown.addOption('ja', '日本語 (Japanese)');
				dropdown.addOption('en', 'English');
				dropdown.addOption('auto', t('setting.language-auto'));
				dropdown.setValue(this.plugin.settings.language || 'auto');
				dropdown.onChange(async (value: string) => {
					const locale = value === 'auto' ? detectLocale() : value as Locale;
					this.plugin.settings.language = value as Locale | 'auto';
					await setLocale(locale);
					void this.plugin.saveSettings();
					// 语言切换后刷新设置面板
					this.renderSettings();
				});
			});

		new Setting(containerEl)
			.setName(t('setting.show-notices'))
			.setDesc(t('setting.show-notices-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.showNotices)
				.onChange(async value => {
					this.plugin.settings.showNotices = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl).setName(t('setting.workspace-and-chapters')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.novel-info-filename'))
			.setDesc(t('setting.novel-info-filename-desc'))
			.addText(text => {
				const oldName = this.plugin.settings.novelInfo?.fileName || getDefaultFileName('novelInfoFileName');
				text.setPlaceholder(getDefaultFileName('novelInfoFileName'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value) => { tempValue = value.trim().replace(/.md$/i, ''); });

				const saveAction = async () => {
					const newName = tempValue || getDefaultFileName('novelInfoFileName');
					if (newName === oldName) return;
					if (!this.plugin.settings.novelInfo) { this.plugin.settings.novelInfo = { fileName: newName }; }
					else { this.plugin.settings.novelInfo.fileName = newName; }
					await this.plugin.saveSettings();
					const count = await this.plugin.renameAllFunctionalFiles(oldName, newName, 'file', 'novelInfoFileName');
					if (count > 0) showPluginNotice(t('notice.files-renamed', { count: String(count) }));
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			});
		new Setting(containerEl)
			.setName(t('setting.enable-homepage'))
			.setDesc(t('setting.enable-homepage-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enableHomepage)
				.onChange(async (value) => {
					this.plugin.settings.enableHomepage = value;
					await this.plugin.saveSettings();
					if (value) {
						this.plugin.homepageManager?.ensureHomepageExists().catch(err => console.error('主页创建失败:', err));
						this.plugin.homepageManager?.ensureNovelInfoFiles().catch(err => console.error('作品信息创建失败:', err));
					} else {
						this.plugin.homepageManager?.deleteHomepage().catch(err => console.error('主页删除失败:', err));
					}
					this.renderSettings();
				}));

		if (this.plugin.settings.enableHomepage) {
			new Setting(containerEl)
				.setName(t('setting.open-homepage-on-startup'))
				.addToggle(toggle => toggle
					.setValue(this.plugin.settings.openHomepageOnStartup)
					.onChange(async (value) => {
						this.plugin.settings.openHomepageOnStartup = value;
						await this.plugin.saveSettings();
					}));

			new Setting(containerEl)
				.setName(t('setting.custom-homepage-filename'))
				.setDesc(t('setting.custom-homepage-filename-desc'))
				.addText(text => {
					const currentPath = this.plugin.homepageManager?.getHomepageFilePath() || `${t('common.default-homepage-name')}.md`;
					const currentName = currentPath.split('/').pop()?.replace(/\.md$/, '') || t('common.default-homepage-name');

					text.setPlaceholder(t('setting.homepage-filename-placeholder'))
						.setValue(currentName);

					let tempValue = text.getValue();
					text.onChange((value) => { tempValue = value; });

					const saveAction = async () => {
						const basename = tempValue.trim() || t('common.default-homepage-name');
						const oldPath = this.plugin.homepageManager?.getHomepageFilePath() || `${t('common.default-homepage-name')}.md`;

						const lastSlash = oldPath.lastIndexOf('/');
						const oldDir = lastSlash >= 0 ? oldPath.substring(0, lastSlash + 1) : '';
						const newPath = oldDir + basename + '.md';

						if (newPath !== oldPath) {
							this.plugin.settings.homepagePath = newPath;
							await this.plugin.saveSettings();
							this.plugin.homepageManager?.renameHomepageFile(oldPath, newPath).catch(console.error);
							showPluginNotice(t('notice.homepage-renamed', { name: basename }));
						}
					};

					text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
					// 按回车也可以保存
					text.inputEl.addEventListener('keydown', (e) => {
						if (e.key === 'Enter') {
							e.preventDefault();
							text.inputEl.blur();
						}
					});
				});

			new Setting(containerEl)
				.setName(t('setting.custom-welcome'))
				.setDesc(t('setting.custom-welcome-desc'))
				.addText(text => text
					.setPlaceholder(t('common.default-welcome'))
					.setValue(this.plugin.settings.homepageWelcome || '')
					.onChange(async (value) => {
						this.plugin.settings.homepageWelcome = value.trim();
						await this.plugin.saveSettings();
						void this.plugin.homepageManager?.refreshHomepageViews();
					}));

			new Setting(containerEl)
				.setName(t('setting.homepage-pin-position'))
				.setDesc(t('setting.homepage-pin-position-desc'))
				.addDropdown(dropdown => dropdown
					.addOptions({
						'none': t('setting.pin-none'),
						'top': t('setting.pin-top'),
						'bottom': t('setting.pin-bottom')
					})
					.setValue(this.plugin.settings.homepagePinPosition || 'top')
					.onChange(async (value: string) => {
						this.plugin.settings.homepagePinPosition = value as 'none' | 'top' | 'bottom';
						await this.plugin.saveSettings();
						if (value !== 'none' || this.plugin.settings.enableSmartChapterSort) {
							this.plugin.fileExplorerPatcher.enable();
						} else {
							this.plugin.fileExplorerPatcher.disable();
						}
						// 触发文件树刷新
						this.app.workspace.getLeavesOfType('file-explorer').forEach(leaf => {
							const view = leaf.view as unknown as Record<string, unknown>;
							if (view && typeof view.sort === 'function') {
								try { (view.sort as () => void)(); } catch { /* 内部 API，容错处理 */ }
							}
						});
					}));
		}

		let workspaceTextComponent: TextAreaComponent | null = null;
		let workspaceTempValue = formatDirectorySettingLines(this.plugin.settings.workspaceFolders || []);

		const saveWorkspaceAction = (): Promise<void> => {
			const nextSave = this.workspaceSaveQueue
				.catch(() => undefined)
				.then(async () => {
					const oldFolders = this.plugin.settings.workspaceFolders || [];
					const oldFirst = oldFolders.length > 0 ? oldFolders[0].replace(/^\/+|\/+$/g, '') : '';

					// 记录在改变 workspaceFolders 之前的旧主页路径
					const currentPath = this.plugin.homepageManager?.getHomepageFilePath();

					const parsedFolders = parseDirectorySettingLines(workspaceTempValue);

					if (JSON.stringify(oldFolders) === JSON.stringify(parsedFolders)) {
						return;
					}

					this.plugin.settings.workspaceFolders = parsedFolders;
					const newFolders = this.plugin.settings.workspaceFolders;
					const newFirst = newFolders.length > 0 ? newFolders[0].replace(/^\/+|\/+$/g, '') : '';
					let dictionaryRelocated = false;

					if (oldFirst !== newFirst) {
						if (currentPath) {
							const basename = currentPath.split('/').pop() || `${t('common.default-homepage-name')}.md`;
							const expectedOldPath = oldFirst ? `${oldFirst}/${basename}` : basename;

							// 如果当前主页在原工作区根目录下，自动跟随移动到新工作区
							if (currentPath === expectedOldPath) {
								const newPath = newFirst ? `${newFirst}/${basename}` : basename;
								this.plugin.settings.homepagePath = newPath;
								this.plugin.homepageManager?.renameHomepageFile(currentPath, newPath).catch(console.error);
							}
						}

						if (this.plugin.proofreadingManager) {
							dictionaryRelocated = await this.plugin.proofreadingManager.relocateDefaultDictionary(oldFirst, newFirst);
						}
					}

					await this.plugin.saveSettings();
					this.plugin.cacheManager?.resetLoreCache();
					this.plugin.cacheManager?.clearCache();
					this.plugin.workerManager.reevaluateScope();
					this.plugin.updateWordCount();
					if (this.plugin.settings.showExplorerCounts) {
						void this.plugin.buildFolderCache();
					}
					void this.plugin.homepageManager?.refreshHomepageViews();
					if (dictionaryRelocated && this.activeTab === 'proofreading') {
						this.renderSettings();
					}
				});

			this.workspaceSaveQueue = nextSave.catch((err) => {
				console.error(err);
			});
			return nextSave;
		};

		new Setting(containerEl)
			.setName(t('setting.workspace-folders'))
			.setDesc(t('setting.workspace-folders-desc'))
			.addExtraButton(btn => btn
				.setIcon('folder')
				.setTooltip(t('setting.select-folder-tooltip'))
				.onClick(() => {
					new FolderSuggestModal(this.app, (folder) => {
						const currentArr = parseDirectorySettingLines(workspaceTempValue);
						if (!currentArr.includes(folder.path)) {
							currentArr.push(folder.path);
							workspaceTempValue = formatDirectorySettingLines(currentArr);
							workspaceTextComponent?.setValue(workspaceTempValue);
							saveWorkspaceAction().catch(console.error);
						}
					}).open();
				}))
			.addTextArea(text => {
				workspaceTextComponent = text;
				text.setPlaceholder(t('setting.workspace-folders-placeholder'))
					.setValue(workspaceTempValue);

				text.onChange((value) => {
					workspaceTempValue = value;
				});

				text.inputEl.addEventListener('change', () => { saveWorkspaceAction().catch(console.error); });
				text.inputEl.addClass('webnovel-settings-input-full');
			});

		new Setting(containerEl)
			.setName(t('setting.strict-chapter-mode'))
			.setDesc(t('setting.strict-chapter-mode-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enableStrictChapterMode)
				.onChange(async (value) => {
					this.plugin.settings.enableStrictChapterMode = value;
					await this.plugin.saveSettings();
					this.plugin.cacheManager?.resetLoreCache();
					this.plugin.cacheManager?.clearCache();
					this.plugin.updateWordCount();
					if (this.plugin.settings.showExplorerCounts) {
						void this.plugin.buildFolderCache();
					}
					void this.plugin.homepageManager?.refreshHomepageViews();
					this.renderSettings();
				}));
		if (this.plugin.settings.enableStrictChapterMode) {
			let exceptionTextComponent: TextAreaComponent | null = null;
			let exceptionTempValue = formatDirectorySettingLines(this.plugin.settings.strictChapterExceptions || []);

			const saveExceptionAction = async () => {
				const oldExceptions = this.plugin.settings.strictChapterExceptions || [];
				const parsedExceptions = parseDirectorySettingLines(exceptionTempValue);

				if (JSON.stringify(oldExceptions) === JSON.stringify(parsedExceptions)) {
					return;
				}

				this.plugin.settings.strictChapterExceptions = parsedExceptions;
				await this.plugin.saveSettings();
				this.plugin.cacheManager?.resetLoreCache();
				this.plugin.cacheManager?.clearCache();
				this.plugin.updateWordCount();
				if (this.plugin.settings.showExplorerCounts) {
					void this.plugin.buildFolderCache();
				}
				void this.plugin.homepageManager?.refreshHomepageViews();
			};

			new Setting(containerEl)
				.setName(t('setting.exception-directories'))
				.setDesc(t('setting.exception-directories-desc'))
				.addExtraButton(btn => btn
					.setIcon('folder')
					.setTooltip(t('setting.select-folder-tooltip'))
					.onClick(() => {
						new FolderSuggestModal(this.app, (folder) => {
							const currentArr = parseDirectorySettingLines(exceptionTempValue);
							if (!currentArr.includes(folder.path)) {
								currentArr.push(folder.path);
								exceptionTempValue = formatDirectorySettingLines(currentArr);
								exceptionTextComponent?.setValue(exceptionTempValue);
								saveExceptionAction().catch(console.error);
							}
						}).open();
					}))
				.addTextArea(text => {
					exceptionTextComponent = text;
					text
						.setPlaceholder(t('setting.exception-directories-placeholder'))
						.setValue(exceptionTempValue);

					text.onChange((value) => {
						exceptionTempValue = value;
					});

					text.inputEl.addEventListener('change', () => { saveExceptionAction().catch(console.error); });
					text.inputEl.addClass('webnovel-settings-input-full');
				});
		}

		new Setting(containerEl)
			.setName(t('setting.chapter-template'))
			.setDesc(t('setting.chapter-template-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enableChapterTemplate)
				.onChange(async (value) => {
					this.plugin.settings.enableChapterTemplate = value;
					await this.plugin.saveSettings();
					this.renderSettings();
				}));

		if (this.plugin.settings.enableChapterTemplate) {
			if (!Array.isArray(this.plugin.settings.chapterTemplatePaths)) {
				this.plugin.settings.chapterTemplatePaths = [];
			}
			if (this.plugin.settings.chapterTemplatePath && !this.plugin.settings.chapterTemplatePaths.includes(this.plugin.settings.chapterTemplatePath)) {
				this.plugin.settings.chapterTemplatePaths.push(this.plugin.settings.chapterTemplatePath);
			}

			const templatePaths = this.plugin.settings.chapterTemplatePaths;

			new Setting(containerEl)
				.setName(t('setting.chapter-template-list'))
				.setDesc(t('setting.chapter-template-list-desc'))
				.addButton(btn => btn
					.setButtonText(t('setting.btn-add-template-file'))
					.setCta()
					.onClick(() => {
						new FileSuggestModal(this.app, (file) => {
							if (!this.plugin.settings.chapterTemplatePaths.includes(file.path)) {
								this.plugin.settings.chapterTemplatePaths.push(file.path);
								this.plugin.settings.chapterTemplatePath = this.plugin.settings.chapterTemplatePaths[0] || '';
								void this.plugin.saveSettings();
								this.renderSettings();
							}
						}).open();
					}));

			if (templatePaths.length === 0) {
				new Setting(containerEl)
					.setDesc(t('setting.chapter-template-list-empty'));
			} else {
				templatePaths.forEach((path, index) => {
					const file = this.app.vault.getAbstractFileByPath(path);
					const displayName: string = (file instanceof TFile) ? file.basename : path;
					new Setting(containerEl)
						.setName(`${index + 1}. ${displayName}`)
						.setDesc(path)
						.addExtraButton(btn => btn
							.setIcon('trash')
							.setTooltip(t('setting.remove-template-file-tooltip'))
							.onClick(async () => {
								this.plugin.settings.chapterTemplatePaths.splice(index, 1);
								this.plugin.settings.chapterTemplatePath = this.plugin.settings.chapterTemplatePaths[0] || '';
								await this.plugin.saveSettings();
								this.renderSettings();
							}));
				});
			}
		}

		new Setting(containerEl)
			.setName(t('setting.smart-chapter-sort'))
			.setDesc(t('setting.smart-chapter-sort-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enableSmartChapterSort)
				.onChange(async (value) => {
					this.plugin.settings.enableSmartChapterSort = value;
					await this.plugin.saveSettings();
					if (value || this.plugin.settings.homepagePinPosition !== 'none') this.plugin.fileExplorerPatcher.enable();
					else this.plugin.fileExplorerPatcher.disable();
					this.renderSettings();
				}));

		if (this.plugin.settings.enableSmartChapterSort) {
			this.displaySortingRules(containerEl);
		}

		new Setting(containerEl)
			.setName(t('setting.workbench-boards-visibility'))
			.setHeading();

		const currentVisibility = this.plugin.settings.workbenchBoardVisibility || {
			default: true,
			timeline: true,
			lore: true,
			foreshadowing: true,
			task: true,
			journey: true
		};

		WORKBENCH_BOARD_IDS.forEach(boardId => {
			new Setting(containerEl)
				.setName(getWorkbenchBoardLabel(boardId))
				.addToggle(toggle => toggle
					.setValue(currentVisibility[boardId] ?? true)
					.onChange(async (value) => {
						if (!this.plugin.settings.workbenchBoardVisibility) {
							this.plugin.settings.workbenchBoardVisibility = {
								default: true,
								timeline: true,
								lore: true,
								foreshadowing: true,
								task: true,
								journey: true
							};
						}
						this.plugin.settings.workbenchBoardVisibility[boardId] = value;
						await this.plugin.saveSettings();
						this.app.workspace.trigger('webnovel-workbench-boards-changed');
					}));
		});
	}

	// ── 字数统计设置 ──
	private async refreshWordCountConfiguration(): Promise<void> {
		showPluginNotice(t('notice.word-count-recalculating'));
		this.plugin.cacheManager.clearCache();
		if (this.plugin.settings.showExplorerCounts) {
			await this.plugin.cacheManager.buildInitialCache(
				this.plugin.app.vault,
				this.plugin.calculateAccurateWords.bind(this.plugin),
				this.plugin.cacheManager.isEligibleForTotalWordCount.bind(this.plugin.cacheManager)
			);
			this.plugin.refreshFolderCounts();
		} else {
			await this.plugin.cacheManager.saveCache();
		}

		if (this.plugin.editorTracker) {
			await this.plugin.editorTracker.handleFileChange();
		} else {
			this.plugin.updateWordCount();
		}

		this.app.workspace.trigger('webnovel:word-count-gutter-settings-changed');
		this.plugin.refreshStatusViews(true, true);
		this.plugin.mobileFloatingStats?.update();
		if (this.plugin.settings.enableHomepage) {
			void this.plugin.homepageManager?.refreshHomepageViews();
		}
	}

	private displayWordCountSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.word-count-display')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.word-count-mode'))
			.setDesc(t('setting.word-count-mode-desc'))
			.addDropdown(drop => drop
				.addOption('webnovel', t('setting.mode-webnovel'))
				.addOption('standard', t('setting.mode-standard'))
				.addOption('obsidian', t('setting.mode-obsidian'))
				.setValue(this.plugin.settings.wordCountMethod)
				.onChange(async (value: string) => {
					this.plugin.settings.wordCountMethod = value as 'webnovel' | 'standard' | 'obsidian';
					await this.plugin.saveSettings();
					await this.refreshWordCountConfiguration();
				}));

		new Setting(containerEl)
			.setName(t('setting.include-footnotes'))
			.setDesc(t('setting.include-footnotes-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.includeFootnotes ?? false)
				.onChange(async (value: boolean) => {
					this.plugin.settings.includeFootnotes = value;
					await this.plugin.saveSettings();
					await this.refreshWordCountConfiguration();
				}));

		new Setting(containerEl)
			.setName(t('setting.show-status-bar-progress'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.showGoal)
				.onChange(async (value) => {
					this.plugin.settings.showGoal = value;
					await this.plugin.saveSettings();
					this.plugin.updateWordCount();
				}));

		new Setting(containerEl)
			.setName(t('setting.show-explorer-counts'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.showExplorerCounts)
				.onChange(async (value) => {
					this.plugin.settings.showExplorerCounts = value;
					await this.plugin.saveSettings();
					if (value) await this.plugin.buildFolderCache();
					else this.plugin.refreshFolderCounts();
				}));

		new Setting(containerEl)
			.setName(t('setting.enable-selection-count'))
			.setDesc(t('setting.enable-selection-count-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enableSelectionWordCount)
				.onChange(async (value) => {
					this.plugin.settings.enableSelectionWordCount = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName(t('setting.word-count-gutter'))
			.setDesc(t('setting.word-count-gutter-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enableWordCountGutter)
				.onChange(async (value) => {
					this.plugin.settings.enableWordCountGutter = value;
					await this.plugin.saveSettings();
					this.app.workspace.trigger('webnovel:word-count-gutter-settings-changed');
					this.renderSettings(); // 刷新界面以显示/隐藏间隔输入框
				}));

		if (this.plugin.settings.enableWordCountGutter) {
			new Setting(containerEl)
				.setName(t('setting.word-count-interval'))
				.addText(text => text
					.setValue((this.plugin.settings.wordCountInterval || 2000).toString())
					.onChange(async (v) => {
						const p = parseInt(v, 10);
						if (!isNaN(p) && p > 0) {
							this.plugin.settings.wordCountInterval = p;
							await this.plugin.saveSettings();
							this.app.workspace.trigger('webnovel:word-count-gutter-settings-changed');
						}
					}));
		}

		new Setting(containerEl).setName(t('setting.writing-goals')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.default-chapter-goal'))
			.addText(text => text.setValue(this.plugin.settings.defaultGoal.toString()).onChange(async (v) => {
				const p = parseInt(v, 10); if (!isNaN(p)) { this.plugin.settings.defaultGoal = p; await this.plugin.saveSettings(); }
			}));

		new Setting(containerEl)
			.setName(t('setting.daily-goal'))
			.addText(text => text.setValue((this.plugin.settings.dailyGoal || 5000).toString()).onChange(async (v) => {
				const p = parseInt(v, 10); if (!isNaN(p)) { this.plugin.settings.dailyGoal = p; await this.plugin.saveSettings(); }
			}));
	}

	// ── 创作辅助设置 ──
	private displayCreativeSettings(containerEl: HTMLElement): void {
		this.displayEditorTypewriterSettings(containerEl);
		this.displayStickyNoteSettings(containerEl);
		this.displayForeshadowingSettings(containerEl);
		this.displayTimelineSettings(containerEl);
		this.displayTaskSettings(containerEl);
		this.displayLoreSettings(containerEl);
		if (isDesktop()) {
			this.displayHoverCardDelaySettings(containerEl);
		}
	}

	// ── 悬停卡片显示延迟设置 ──
	private displayHoverCardDelaySettings(containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName(t('setting.hover-card-delays'))
			.setDesc(t('setting.hover-card-delays-desc'))
			.setHeading();

		const items: Array<{ key: HoverCardDelayKey; nameKey: string; descKey: string }> = [
			{
				key: 'editorLoreAndRef',
				nameKey: 'setting.hover-delay-editor-lore-ref',
				descKey: 'setting.hover-delay-editor-lore-ref-desc'
			},
			{
				key: 'boardLore',
				nameKey: 'setting.hover-delay-board-lore',
				descKey: 'setting.hover-delay-board-lore-desc'
			},
			{
				key: 'loreCardPreview',
				nameKey: 'setting.hover-delay-lore-card-preview',
				descKey: 'setting.hover-delay-lore-card-preview-desc'
			},
			{
				key: 'proofreading',
				nameKey: 'setting.hover-delay-proofreading',
				descKey: 'setting.hover-delay-proofreading-desc'
			}
		];

		for (const item of items) {
			new Setting(containerEl)
				.setName(t(item.nameKey))
				.setDesc(t(item.descKey))
				.addSlider(slider => slider
					.setLimits(HOVER_CARD_DELAY_MIN_MS, HOVER_CARD_DELAY_MAX_MS, HOVER_CARD_DELAY_STEP_MS)
					.setValue(resolveHoverCardDelay(this.plugin.settings, item.key))
					.then(attachLegacySliderValue)
					.onChange(async (value: number) => {
						this.plugin.settings.hoverCardDelays = {
							...DEFAULT_HOVER_CARD_DELAYS,
							...this.plugin.settings.hoverCardDelays,
							[item.key]: value
						};
						await this.plugin.saveSettings();
					}));
		}

		new Setting(containerEl)
			.setName(t('setting.hover-card-delays-reset'))
			.setDesc(t('setting.hover-card-delays-reset-desc'))
			.addButton(btn => btn
				.setButtonText(t('setting.hover-card-delays-reset-btn'))
				.onClick(async () => {
					this.plugin.settings.hoverCardDelays = { ...DEFAULT_HOVER_CARD_DELAYS };
					await this.plugin.saveSettings();
					this.renderSettings();
				}));
	}

	// ── 校对设置 ──
	private displayProofreadingSettings(containerEl: HTMLElement): void {
		// 启用校对总开关
		new Setting(containerEl)
			.setName(t('setting.proofreading-enable'))
			.setDesc(t('setting.proofreading-enable-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.proofreading?.enabled ?? false)
				.onChange(async (value: boolean) => {
					if (!this.plugin.proofreadingManager) return;

					try {
						if (value) {
							const success = await this.plugin.proofreadingManager.enable();
							if (!success) {
								showPluginNotice(t('notice.proofreading-enable-failed'));
							}
						} else {
							await this.plugin.proofreadingManager.disable();
						}
					} catch {
						showPluginNotice(t('notice.proofreading-enable-failed'));
					} finally {
						this.renderSettings();
					}
				}));

		// 全库生效开关
		new Setting(containerEl)
			.setName(t('setting.proofreading-enable-global'))
			.setDesc(t('setting.proofreading-enable-global-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.proofreading?.enableGlobal ?? false)
				.onChange(async (value: boolean) => {
					if (!this.plugin.settings.proofreading) {
						this.plugin.settings.proofreading = {
							...DEFAULT_PROOFREADING_SETTINGS
						};
					}
					this.plugin.settings.proofreading.enableGlobal = value;
					await this.plugin.saveSettings();
					this.plugin.proofreadingManager?.notifyRefresh();
				}));

		const currentDictPath = this.plugin.settings.proofreading?.dictionaryPath || '';

		// 词典目录路径设置
		const folderDesc = createFragment((frag) => {
			frag.append(t('setting.proofreading-dict-folder-desc'));
			frag.createEl('br');
			frag.createSpan({
				text: `${t('setting.proofreading-current-path-prefix')}: ${currentDictPath || t('common.none')}`,
				cls: 'text-muted'
			});
		});

		new Setting(containerEl)
			.setName(t('setting.proofreading-dict-folder'))
			.setDesc(folderDesc)
			.addText(text => {
				const defaultName = t('setting.proofreading-dict-folder-placeholder');
				const currentBasename = currentDictPath ? currentDictPath.split('/').pop() || '' : defaultName;
				text.setPlaceholder(defaultName)
					.setValue(currentBasename);

				let tempName = currentBasename;
				text.onChange((val: string) => {
					tempName = val.trim();
				});

				const renameAction = async () => {
					if (!tempName || tempName === currentBasename) return;
					if (!this.plugin.proofreadingManager) return;

					const success = await this.plugin.proofreadingManager.renameDictionaryFolder(tempName);
					if (success) {
						showPluginNotice(t('notice.proofreading-rename-success'));
						this.renderSettings();
					} else {
						showPluginNotice(t('notice.proofreading-rename-failed'));
						text.setValue(currentBasename);
					}
				};

				text.inputEl.addEventListener('change', () => { void renameAction(); });
				text.inputEl.addEventListener('keydown', (e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						text.inputEl.blur();
					}
				});
			});

		// 补全缺失模板按钮
		new Setting(containerEl)
			.setName(t('setting.proofreading-regenerate-templates'))
			.setDesc(t('setting.proofreading-regenerate-templates-desc'))
			.addButton(btn => btn
				.setButtonText(t('setting.btn-regenerate-templates'))
				.onClick(async () => {
					if (!this.plugin.proofreadingManager) return;
					try {
						await this.workspaceSaveQueue;
						await this.plugin.proofreadingManager.regenerateMissingTemplates();
						showPluginNotice(t('notice.proofreading-templates-regenerated'));
						this.renderSettings();
					} catch {
						showPluginNotice(t('notice.proofreading-regenerate-failed'));
					}
				}));

		// 标点符号检查开关
		new Setting(containerEl)
			.setName(t('setting.proofreading-enable-punctuation'))
			.setDesc(t('setting.proofreading-enable-punctuation-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.proofreading?.enablePunctuation === true)
				.onChange(async (value: boolean) => {
					if (!this.plugin.settings.proofreading) {
						this.plugin.settings.proofreading = {
							...DEFAULT_PROOFREADING_SETTINGS
						};
					}
					this.plugin.settings.proofreading.enablePunctuation = value;
					await this.plugin.saveSettings();
				}));

		// 的/地/得检查实验开关
		const dedideDictInfo = this.plugin.proofreadingManager?.getDeDiDeDictInfo();
		const isDeDiDeDownloaded = dedideDictInfo?.source === 'online_cache' && (dedideDictInfo?.count ?? 0) > 0;

		new Setting(containerEl)
			.setName(t('setting.proofreading-enable-dedide'))
			.setDesc(t('setting.proofreading-enable-dedide-desc'))
			.addToggle(toggle => toggle
				.setValue(isDeDiDeDownloaded ? (this.plugin.settings.proofreading?.enableDeDiDe ?? false) : false)
				.setDisabled(!isDeDiDeDownloaded)
				.onChange(async (value: boolean) => {
					if (value && !isDeDiDeDownloaded) {
						toggle.setValue(false);
						showPluginNotice(t('notice.proofreading-dedide-not-downloaded'));
						return;
					}
					if (!this.plugin.settings.proofreading) {
						this.plugin.settings.proofreading = {
							...DEFAULT_PROOFREADING_SETTINGS
						};
					}
					this.plugin.settings.proofreading.enableDeDiDe = value;
					await this.plugin.saveSettings();
					if (this.plugin.proofreadingManager) {
						await this.plugin.proofreadingManager.loadDictionaries();
					}
				}));

		// 基本错词库与手动更新
		const basicDictInfo = this.plugin.proofreadingManager?.getBasicDictInfo();
		const isBasicDownloaded = basicDictInfo?.source === 'online_cache';
		const sourceLabel = isBasicDownloaded
			? t('setting.proofreading-basic-dict-source-online')
			: t('setting.proofreading-basic-dict-source-not-downloaded');
		const versionLabel = isBasicDownloaded && basicDictInfo?.version
			? basicDictInfo.version
			: '-';
		const countLabel = String(basicDictInfo?.count ?? 0);

		const basicDictDesc = createFragment((frag) => {
			frag.append(t('setting.proofreading-basic-dict-desc'));
			frag.createEl('br');
			frag.createSpan({
				text: t('setting.proofreading-basic-dict-status', {
					source: sourceLabel,
					version: versionLabel,
					count: countLabel
				}),
				cls: 'text-muted'
			});
			if (basicDictInfo?.isLarge) {
				frag.createEl('br');
				frag.createSpan({
					text: t('setting.proofreading-basic-dict-large-advisory'),
					cls: 'wn-settings-warning'
				});
			}
		});

		new Setting(containerEl)
			.setName(t('setting.proofreading-basic-dict'))
			.setDesc(basicDictDesc)
			.addButton(btn => btn
				.setButtonText(t('setting.btn-update-basic-dict'))
				.onClick(async () => {
					if (!this.plugin.proofreadingManager) return;
					btn.setDisabled(true);
					btn.setButtonText(t('setting.btn-updating-basic-dict'));

					try {
						const res = await this.plugin.proofreadingManager.updateBasicDictionary();
						if (res.status === 'updated') {
							showPluginNotice(t('notice.proofreading-dict-updated', {
								version: res.version || '',
								count: String(res.count ?? 0)
							}));
							if (res.isLarge) {
								showPluginNotice(t('notice.proofreading-dict-large-warn', {
									count: String(res.count ?? 0)
								}));
							}
						} else if (res.status === 'already-current') {
							showPluginNotice(t('notice.proofreading-dict-already-latest', {
								version: res.version || ''
							}));
						} else {
							if (res.failureReason === 'network_error') {
								showPluginNotice(t('notice.proofreading-dict-network-error', { error: res.errorMessage || '' }));
							} else if (res.failureReason === 'validation_error' || res.failureReason === 'corrupt_data') {
								showPluginNotice(t('notice.proofreading-dict-validation-error', { error: res.errorMessage || '' }));
							} else if (res.failureReason === 'disk_error') {
								showPluginNotice(t('notice.proofreading-dict-persist-error', { error: res.errorMessage || '' }));
							} else {
								showPluginNotice(t('notice.proofreading-dict-network-error', { error: res.errorMessage || '' }));
							}
						}
					} catch (e) {
						showPluginNotice(t('notice.proofreading-dict-network-error', { error: e instanceof Error ? e.message : String(e) }));
					} finally {
						this.renderSettings();
					}
				}));

		// DeDiDe 规则词典与手动更新
		const dedideSourceLabel = isDeDiDeDownloaded
			? t('setting.proofreading-basic-dict-source-online')
			: t('setting.proofreading-basic-dict-source-not-downloaded');
		const dedideVersionLabel = isDeDiDeDownloaded && dedideDictInfo?.version
			? dedideDictInfo.version
			: '-';
		const dedideCountLabel = String(dedideDictInfo?.count ?? 0);

		const dedideDictDesc = createFragment((frag) => {
			frag.append(t('setting.proofreading-dedide-dict-desc'));
			frag.createEl('br');
			frag.createSpan({
				text: t('setting.proofreading-basic-dict-status', {
					source: dedideSourceLabel,
					version: dedideVersionLabel,
					count: dedideCountLabel
				}),
				cls: 'text-muted'
			});
			if (dedideDictInfo?.isLarge) {
				frag.createEl('br');
				frag.createSpan({
					text: t('setting.proofreading-basic-dict-large-advisory'),
					cls: 'wn-settings-warning'
				});
			}
		});

		new Setting(containerEl)
			.setName(t('setting.proofreading-dedide-dict'))
			.setDesc(dedideDictDesc)
			.addButton(btn => btn
				.setButtonText(t('setting.btn-update-dedide-dict'))
				.onClick(async () => {
					if (!this.plugin.proofreadingManager) return;
					btn.setDisabled(true);
					btn.setButtonText(t('setting.btn-updating-basic-dict'));

					try {
						const res = await this.plugin.proofreadingManager.updateDeDiDeLexicon();
						if (res.status === 'updated') {
							showPluginNotice(t('notice.proofreading-dict-updated', {
								version: res.version || '',
								count: String(res.count ?? 0)
							}));
							if (res.isLarge) {
								showPluginNotice(t('notice.proofreading-dict-large-warn', {
									count: String(res.count ?? 0)
								}));
							}
						} else if (res.status === 'already-current') {
							showPluginNotice(t('notice.proofreading-dict-already-latest', {
								version: res.version || ''
							}));
						} else {
							if (res.failureReason === 'network_error') {
								showPluginNotice(t('notice.proofreading-dict-network-error', { error: res.errorMessage || '' }));
							} else if (res.failureReason === 'validation_error' || res.failureReason === 'corrupt_data') {
								showPluginNotice(t('notice.proofreading-dict-validation-error', { error: res.errorMessage || '' }));
							} else if (res.failureReason === 'disk_error') {
								showPluginNotice(t('notice.proofreading-dict-persist-error', { error: res.errorMessage || '' }));
							} else {
								showPluginNotice(t('notice.proofreading-dict-network-error', { error: res.errorMessage || '' }));
							}
						}
					} catch (e) {
						showPluginNotice(t('notice.proofreading-dict-network-error', { error: e instanceof Error ? e.message : String(e) }));
					} finally {
						this.renderSettings();
					}
				}));

		// 已忽略内容管理
		new Setting(containerEl).setName(t('setting.proofreading-ignored-heading')).setHeading();

		const wordsCount = this.plugin.proofreadingManager?.getIgnoredWordsCount() ?? 0;
		const contextsCount = this.plugin.proofreadingManager?.getIgnoredContextsCount() ?? 0;

		new Setting(containerEl)
			.setName(t('setting.proofreading-ignored-status'))
			.setDesc(t('setting.proofreading-ignored-status-desc', {
				words: String(wordsCount),
				contexts: String(contextsCount)
			}))
			.addButton(btn => btn
				.setButtonText(t('setting.btn-clear-ignored'))
				.then(applyDestructiveButtonStyle)
				.setDisabled(wordsCount === 0 && contextsCount === 0)
				.onClick(async () => {
					if (!this.plugin.proofreadingManager) return;
					await this.plugin.proofreadingManager.clearIgnored('all');
					showPluginNotice(t('notice.proofreading-ignored-cleared'));
					this.renderSettings();
				}));

		// 1. 已忽略词汇列表 (全局白名单)
		const wordsSetting = new Setting(containerEl)
			.setName(t('setting.proofreading-ignored-words-list'))
			.setDesc(t('setting.proofreading-ignored-words-list-desc'));

		if (wordsCount > 0) {
			wordsSetting.addButton(btn => btn
				.setButtonText(t('setting.btn-clear-ignored-words'))
				.onClick(async () => {
					if (!this.plugin.proofreadingManager) return;
					await this.plugin.proofreadingManager.clearIgnored('words');
					showPluginNotice(t('notice.proofreading-ignored-words-cleared'));
					this.renderSettings();
				}));
		}

		const ignoredWords = this.plugin.proofreadingManager?.getIgnoredWords() ?? [];
		if (ignoredWords.length > 0) {
			const listContainer = containerEl.createDiv({ cls: 'wn-proofreading-ignored-list' });
			for (const word of ignoredWords) {
				const tag = listContainer.createSpan({ cls: 'wn-proofreading-ignored-tag' });
				tag.createSpan({ text: word, cls: 'wn-proofreading-ignored-word-text' });
				const removeBtn = tag.createSpan({ text: '×', cls: 'wn-proofreading-ignored-remove-btn' });
				removeBtn.setAttribute('aria-label', t('setting.proofreading-unignore-word-title', { word }));
				removeBtn.setAttribute('role', 'button');
				removeBtn.addEventListener('click', () => {
					void (async () => {
						if (!this.plugin.proofreadingManager) return;
						await this.plugin.proofreadingManager.unignoreWord(word);
						showPluginNotice(t('notice.proofreading-word-unignored', { word }));
						this.renderSettings();
					})();
				});
			}
		} else {
			containerEl.createDiv({
				cls: 'wn-proofreading-ignored-empty',
				text: t('setting.proofreading-ignored-words-empty')
			});
		}

		// 2. 已忽略特定语境列表 (具体语境实例)
		const contextsSetting = new Setting(containerEl)
			.setName(t('setting.proofreading-ignored-contexts-list'))
			.setDesc(t('setting.proofreading-ignored-contexts-list-desc'));

		if (contextsCount > 0) {
			contextsSetting.addButton(btn => btn
				.setButtonText(t('setting.btn-clear-ignored-contexts'))
				.onClick(async () => {
					if (!this.plugin.proofreadingManager) return;
					await this.plugin.proofreadingManager.clearIgnored('contexts');
					showPluginNotice(t('notice.proofreading-ignored-contexts-cleared'));
					this.renderSettings();
				}));
		}

		const ignoredInstances = this.plugin.proofreadingManager?.getIgnoredInstances() ?? [];
		if (ignoredInstances.length > 0) {
			const filterContainer = containerEl.createDiv({ cls: 'wn-proofreading-ignored-filter-container' });
			const contextListContainer = containerEl.createDiv({ cls: 'wn-proofreading-ignored-context-list' });

			const renderContextItems = (filter: string) => {
				contextListContainer.empty();
				const normalizedFilter = filter.trim().toLowerCase();
				const filtered = ignoredInstances.filter(item => {
					if (!normalizedFilter) return true;
					return item.original.toLowerCase().includes(normalizedFilter) ||
						item.context.toLowerCase().includes(normalizedFilter);
				});

				if (filtered.length === 0) {
					contextListContainer.createDiv({
						cls: 'wn-proofreading-ignored-empty',
						text: t('setting.proofreading-ignored-contexts-empty')
					});
					return;
				}

				for (const item of filtered) {
					const itemEl = contextListContainer.createDiv({ cls: 'wn-proofreading-ignored-context-item' });
					const mainEl = itemEl.createDiv({ cls: 'wn-proofreading-ignored-context-main' });

					const parsed = formatIgnoredContextSnippet(item.context, item.original, item.ruleId);

					mainEl.createSpan({
						cls: `wn-proofreading-ignored-context-badge wn-proofreading-badge-${parsed.type}`,
						text: getProofreadingTypeLabel(parsed.type)
					});

					const snippetEl = mainEl.createDiv({ cls: 'wn-proofreading-ignored-context-snippet' });
					if (parsed.prefix) snippetEl.createSpan({ text: parsed.prefix + ' ' });
					snippetEl.createSpan({ text: parsed.target, cls: 'wn-proofreading-ignored-context-highlight' });
					if (parsed.suffix) snippetEl.createSpan({ text: ' ' + parsed.suffix });

					const removeBtn = itemEl.createSpan({ text: '×', cls: 'wn-proofreading-ignored-remove-btn' });
					removeBtn.setAttribute('aria-label', t('setting.proofreading-unignore-context-title'));
					removeBtn.setAttribute('role', 'button');
					removeBtn.addEventListener('click', () => {
						void (async () => {
							if (!this.plugin.proofreadingManager) return;
							await this.plugin.proofreadingManager.unignoreInstance(item.fingerprint);
							showPluginNotice(t('notice.proofreading-context-unignored'));
							this.renderSettings();
						})();
					});
				}
			};

			if (ignoredInstances.length > 5) {
				const filterInput = filterContainer.createEl('input', {
					type: 'search',
					placeholder: t('setting.proofreading-ignored-search-placeholder'),
					cls: 'wn-proofreading-ignored-filter-input'
				});
				filterInput.addEventListener('input', () => {
					renderContextItems(filterInput.value);
				});
			}

			renderContextItems('');
		} else {
			containerEl.createDiv({
				cls: 'wn-proofreading-ignored-empty',
				text: t('setting.proofreading-ignored-contexts-empty')
			});
		}
	}

	// ── 伏笔设置 ──
	private displayTaskSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.task-tracking')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.task-filename'))
			.setDesc(t('setting.task-filename-desc'))
			.addText(text => {
				const oldName = this.plugin.settings.task?.fileName || getDefaultFileName('taskFileName');
				text.setPlaceholder(t('common.default-task-filename'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value) => { tempValue = value.trim().replace(/.md$/i, ''); });

				const saveAction = async () => {
					const newName = tempValue || getDefaultFileName('taskFileName');
					if (newName === oldName) return;
					if (!this.plugin.settings.task) { this.plugin.settings.task = { fileName: newName }; }
					else { this.plugin.settings.task.fileName = newName; }
					await this.plugin.saveSettings();
					const count = await this.plugin.renameAllFunctionalFiles(oldName, newName, 'file', 'taskFileName');
					if (count > 0) showPluginNotice(t('notice.files-renamed', { count: String(count) }));
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			})

	}

	// ── 排序规则 ──
	private displaySortingRules(containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName(t('setting.sorting-rules'))
			.setHeading();

		const rulesContainer = containerEl.createDiv();
		rulesContainer.addClass('webnovel-settings-rules-container');

		const renderRules = () => {
			rulesContainer.empty();
			this.plugin.settings.chapterNamingRules.forEach((rule, index) => {
				const s = new Setting(rulesContainer);
				s.settingEl.addClass('webnovel-settings-rule-item');

				s.infoEl.remove();

				const rules = this.plugin.settings.chapterNamingRules;
				const orderBtns = s.settingEl.createDiv({ cls: 'wn-settings-order-btns' });
				const upBtn = orderBtns.createEl('button', { text: '▲', cls: 'wn-settings-order-btn' });
				const downBtn = orderBtns.createEl('button', { text: '▼', cls: 'wn-settings-order-btn' });
				setTooltip(upBtn, t('setting.move-up'));
				setTooltip(downBtn, t('setting.move-down'));
				if (index === 0) upBtn.disabled = true;
				if (index === rules.length - 1) downBtn.disabled = true;
				upBtn.onclick = async () => {
					[rules[index - 1], rules[index]] = [rules[index], rules[index - 1]];
					await this.plugin.saveSettings();
					ChapterSorter.setCustomRules(rules);
					this.plugin.fileExplorerPatcher.refreshManually();
					renderRules();
				};
				downBtn.onclick = async () => {
					[rules[index + 1], rules[index]] = [rules[index], rules[index + 1]];
					await this.plugin.saveSettings();
					ChapterSorter.setCustomRules(this.plugin.settings.chapterNamingRules);
					this.plugin.fileExplorerPatcher.refreshManually();
					renderRules();
				};

				s.addToggle(chk => chk
					.setValue(rule.enabled)
					.onChange(async (value) => {
						rule.enabled = value;
						await this.plugin.saveSettings();
						ChapterSorter.setCustomRules(this.plugin.settings.chapterNamingRules);
						this.plugin.fileExplorerPatcher.refreshManually();
					}));

				s.addText(text => {
					text.setValue(rule.name)
						.setPlaceholder(t('common.rule-name-placeholder'))
						.onChange(async (value) => {
							rule.name = value;
							await this.plugin.saveSettings();
						});
					text.inputEl.addClass('webnovel-rule-name-input');
				});

				s.addText(text => {
					text.setValue(rule.pattern)
						.setPlaceholder(t('common.rule-pattern-placeholder'))
						.onChange(async (value) => {
							// [安全] ReDoS 防护：长度限制
							if (value.length > 200) {
								showPluginNotice(t('notice.regex-too-long'));
								return;
							}

							// [安全] ReDoS 防护：禁止嵌套量词（如 (a+)+、(a*)*）
							if (/([+*])\)?[+*]/.test(value)) {
								showPluginNotice(t('notice.regex-nested-quantifier'));
								return;
							}

							// [安全] 语法校验
							try {
								new RegExp(value, 'i');
							} catch {
								showPluginNotice(t('notice.regex-invalid'));
								return;
							}

							rule.pattern = value;
							await this.plugin.saveSettings();
							ChapterSorter.setCustomRules(this.plugin.settings.chapterNamingRules);
							this.plugin.fileExplorerPatcher.refreshManually();
						});
					text.inputEl.addClass('webnovel-rule-pattern-input');
				});

				s.addButton(btn => btn
					.setButtonText(t('common.delete'))
					.then(applyDestructiveButtonStyle)
					.onClick(async () => {
						this.plugin.settings.chapterNamingRules.splice(index, 1);
						await this.plugin.saveSettings();
						ChapterSorter.setCustomRules(this.plugin.settings.chapterNamingRules);
						this.plugin.fileExplorerPatcher.refreshManually();
						renderRules();
					}));
			});

			const addBtnRow = new Setting(rulesContainer);
			addBtnRow.infoEl.remove();
			addBtnRow.settingEl.addClass('webnovel-add-btn-row');
			addBtnRow.addButton(btn => btn
				.setButtonText(t('common.add-new-rule'))
				.onClick(async () => {
					this.plugin.settings.chapterNamingRules.push({ name: t('common.new-rule'), pattern: '^(\\d+)', enabled: true });
					await this.plugin.saveSettings();
					renderRules();
				}).buttonEl.addClass('webnovel-settings-btn-full'));
		};
		renderRules();
	}

	private refreshOpenEditors(): void {
		const leaves = this.app.workspace.getLeavesOfType('markdown');
		for (const leaf of leaves) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.editor) {
				const cm = (view.editor as unknown as { cm?: { dispatch: (tr: Record<string, unknown>) => void } }).cm;
				if (cm && typeof cm.dispatch === 'function') {
					cm.dispatch({});
				}
			}
		}
	}

	private async refreshLoreViews(): Promise<void> {
		const leaves = [
			...this.app.workspace.getLeavesOfType(VIEW_TYPES.WORKBENCH),
			...this.app.workspace.getLeavesOfType(VIEW_TYPES.LORE_OVERVIEW)
		];
		const results = await Promise.allSettled(leaves.map(async leaf => {
			const view = leaf.view as { reloadBoard?: () => Promise<void> | void } | undefined;
			if (typeof view?.reloadBoard === 'function') {
				await view.reloadBoard();
			}
		}));
		for (const result of results) {
			if (result.status === 'rejected') {
				Logger.error('[SettingsTab] 设定看板异步重载失败:', result.reason);
			}
		}
	}

	// ── 普通编辑打字机设置 ──
	private displayEditorTypewriterSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.editor-typewriter-title')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.editor-typewriter-enable'))
			.setDesc(t('setting.editor-typewriter-enable-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.editorTypewriter?.enabled ?? false)
				.onChange(async (value) => {
					if (!this.plugin.settings.editorTypewriter) {
						this.plugin.settings.editorTypewriter = {
							enabled: false,
							centerOffset: 0,
							unfocusedOpacity: 0.4
						};
					}
					this.plugin.settings.editorTypewriter.enabled = value;
					await this.plugin.saveSettings();
					this.refreshOpenEditors();
				}));

		new Setting(containerEl)
			.setName(t('setting.editor-typewriter-offset'))
			.addSlider(slider => slider
				.setLimits(-30, 30, 1)
				.setValue(this.plugin.settings.editorTypewriter?.centerOffset ?? 0)
				.then(attachLegacySliderValue)
				.onChange(async (value) => {
					if (!this.plugin.settings.editorTypewriter) {
						this.plugin.settings.editorTypewriter = {
							enabled: false,
							centerOffset: 0,
							unfocusedOpacity: 0.4
						};
					}
					this.plugin.settings.editorTypewriter.centerOffset = value;
					await this.plugin.saveSettings();
					this.refreshOpenEditors();
				}));

		new Setting(containerEl)
			.setName(t('setting.editor-typewriter-opacity'))
			.addSlider(slider => slider
				.setLimits(0.1, 1.0, 0.05)
				.setValue(this.plugin.settings.editorTypewriter?.unfocusedOpacity ?? 0.4)
				.then(attachLegacySliderValue)
				.onChange(async (value) => {
					if (!this.plugin.settings.editorTypewriter) {
						this.plugin.settings.editorTypewriter = {
							enabled: false,
							centerOffset: 0,
							unfocusedOpacity: 0.4
						};
					}
					this.plugin.settings.editorTypewriter.unfocusedOpacity = value;
					await this.plugin.saveSettings();
					this.refreshOpenEditors();
				}));
	}

	// ── 悬浮便签设置 ──
	private displayStickyNoteSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.sticky-notes')).setHeading();

		if (isDesktop()) {
			new Setting(containerEl)
				.setName(t('setting.idle-opacity'))
				.addSlider(slider => slider.setLimits(0.1, 1, 0.05).setValue(this.plugin.settings.noteOpacity).onChange(async (v) => {
					this.plugin.settings.noteOpacity = v; await this.plugin.saveSettings();
					this.plugin.activeNotes.forEach((n: FloatingStickyNote) => n.updateVisuals());
				}));
		}

		new Setting(containerEl)
			.setName(t('setting.sticky-note-autosave'))
			.setDesc(t('setting.sticky-note-autosave-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.stickyNoteAutoSave)
				.onChange(async (value) => {
					this.plugin.settings.stickyNoteAutoSave = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName(t('setting.sticky-note-list-font-size'))
			.setDesc(t('setting.sticky-note-list-font-size-desc'))
			.addSlider(slider => slider
				.setLimits(10, 30, 1)
				.setValue(this.plugin.settings.immersive.immersiveNoteFontSize || 14)
				.then(attachLegacySliderValue)
				.onChange(async (value) => {
					this.plugin.settings.immersive.immersiveNoteFontSize = value;
					await this.plugin.saveSettings();
					this.plugin.stickyNoteManager.refreshImmersiveNotes();
				}));

		const colorSetting = new Setting(containerEl).setName(t('setting.theme-colors'));
		const colorContainer = colorSetting.controlEl.createDiv({ cls: 'wn-settings-color-grid' });
		this.plugin.settings.noteThemes.forEach((theme: ThemeScheme, index: number) => {
			const themeDiv = colorContainer.createDiv({ cls: 'wn-settings-color-item' });
			const bg = themeDiv.createEl('input', { type: 'color', value: theme.bg });
			const txt = themeDiv.createEl('input', { type: 'color', value: theme.text });
			bg.onchange = async (e) => { this.plugin.settings.noteThemes[index].bg = (e.target as HTMLInputElement).value; await this.plugin.saveSettings(); };
			txt.onchange = async (e) => { this.plugin.settings.noteThemes[index].text = (e.target as HTMLInputElement).value; await this.plugin.saveSettings(); };
		});
	}

	// ── 沉浸模式设置 ──
	private displayImmersiveLayoutBuilder(containerEl: HTMLElement): void {
		const builderContainer = containerEl.createDiv('wn-layout-builder-container');
		this.renderLayoutBuilder(builderContainer);
	}

	private getAvailableViews(): Record<string, string> {
		return {
			'immersive-chapter-list-view': t('setting.layout-view-chapter-list'),
			[VIEW_TYPES.IMMERSIVE_CHAPTER_STATUS]: t(MOBILE_AUX_VIEW_LABEL_KEYS['immersive-chapter-status-view']),
			'webnovel-corkboard': t(MOBILE_AUX_VIEW_LABEL_KEYS['webnovel-corkboard']),
			'webnovel-lore-overview': t(MOBILE_AUX_VIEW_LABEL_KEYS['webnovel-lore-overview']),
			'immersive-sticky-notes-view': t(MOBILE_AUX_VIEW_LABEL_KEYS['immersive-sticky-notes-view']),
			'foreshadowing-view': t(MOBILE_AUX_VIEW_LABEL_KEYS['foreshadowing-view']),
			'wn-timeline-view': t(MOBILE_AUX_VIEW_LABEL_KEYS['wn-timeline-view']),
			'reference-view': t(MOBILE_AUX_VIEW_LABEL_KEYS['reference-view']),
			'outline': t(MOBILE_AUX_VIEW_LABEL_KEYS['outline'])
		};
	}

	private getViewName(id: string): string {
		return this.getAvailableViews()[id] || id;
	}

	private renderLayoutBuilder(container: HTMLElement): void {
		container.empty();
		const immersive = this.plugin.settings.immersive;

		const createSlotEditor = (parent: HTMLElement, title: string, key: 'immersiveTopSlots' | 'immersiveBottomSlots' | 'immersiveLeftSlots' | 'immersiveRightSlots') => {
			const wrapper = parent.createDiv('wn-slot-editor');
			wrapper.createEl('strong', { text: title, cls: 'wn-slot-title' });

			const list = wrapper.createDiv('wn-slot-list');
			const slots = immersive[key] || [];

			if (slots.length === 0) {
				list.createSpan({ text: t('setting.layout-empty'), cls: 'wn-slot-empty' });
			}

			for (let i = 0; i < slots.length; i++) {
				const item = list.createDiv('wn-slot-item');
				item.createSpan({ text: this.getViewName(slots[i]) });
				const delBtn = item.createEl('button', { text: '✕', cls: 'wn-slot-del' });
				delBtn.onclick = async () => {
					slots.splice(i, 1);
					await this.plugin.saveSettings();
					this.renderLayoutBuilder(container);
				};
			}

			const select = wrapper.createEl('select', { cls: 'dropdown' });
			select.createEl('option', { text: t('setting.layout-add-component'), value: '' });
			for (const [id, name] of Object.entries(this.getAvailableViews())) {
				select.createEl('option', { text: name, value: id });
			}
			select.onchange = async () => {
				if (select.value) {
					if (!immersive[key]) immersive[key] = [];
					immersive[key].push(select.value);
					await this.plugin.saveSettings();
					this.renderLayoutBuilder(container);
				}
			};
		};

		const grid = container.createDiv('wn-layout-grid');

		const topArea = grid.createDiv('wn-layout-top');
		createSlotEditor(topArea, t('setting.layout-top'), 'immersiveTopSlots');

		const middleArea = grid.createDiv('wn-layout-middle');

		const leftArea = middleArea.createDiv('wn-layout-left');
		createSlotEditor(leftArea, t('setting.layout-left'), 'immersiveLeftSlots');

		const centerArea = middleArea.createDiv('wn-layout-center');
		centerArea.createDiv({ text: t('setting.layout-center'), cls: 'wn-layout-center-text' });

		const rightArea = middleArea.createDiv('wn-layout-right');
		createSlotEditor(rightArea, t('setting.layout-right'), 'immersiveRightSlots');

		const bottomArea = grid.createDiv('wn-layout-bottom');
		createSlotEditor(bottomArea, t('setting.layout-bottom'), 'immersiveBottomSlots');
	}

	private displayImmersiveModeSettings(containerEl: HTMLElement): void {
		const desktop = isDesktop();
		if (desktop) {
			this.displayImmersiveLayoutBuilder(containerEl);
		} else {
			new Setting(containerEl).setName(t('setting.immersive-mobile-aux-title')).setHeading();

			const auxState = sanitizeMobileAuxPanelState(this.plugin.settings.immersive.mobileAuxPanel);

			new Setting(containerEl)
				.setName(t('setting.immersive-mobile-aux-enabled'))
				.setDesc(t('setting.immersive-mobile-aux-enabled-desc'))
				.addToggle(toggle => toggle
					.setValue(auxState.isOpen)
					.onChange(async (value) => {
						if (this.plugin.immersiveModeManager) {
							await this.plugin.immersiveModeManager.updateMobileAuxPanelSettings({ isOpen: value });
						} else {
							const fresh = sanitizeMobileAuxPanelState(this.plugin.settings.immersive.mobileAuxPanel);
							this.plugin.settings.immersive.mobileAuxPanel = sanitizeMobileAuxPanelState({
								...fresh,
								isOpen: value,
								...(value ? { isMinimized: false } : {})
							});
							await this.plugin.saveSettings();
						}
					}));

			let cutoutSliderSetting: Setting | null = null;
			new Setting(containerEl)
				.setName(t('setting.immersive-mobile-cutout-avoidance'))
				.setDesc(t('setting.immersive-mobile-cutout-avoidance-desc'))
				.addToggle(toggle => toggle
					.setValue(Boolean(this.plugin.settings.immersive.mobileCutoutAvoidance))
					.onChange(async (value) => {
						this.plugin.settings.immersive.mobileCutoutAvoidance = value;
						if (cutoutSliderSetting) {
							cutoutSliderSetting.settingEl.hidden = !value;
							cutoutSliderSetting.settingEl.classList.toggle('is-hidden', !value);
						}
						this.plugin.immersiveModeManager?.getMobileController()?.applyCutoutOffset();
						await this.plugin.saveSettings();
					}));

			const { min, max } = VALIDATION_RULES.IMMERSIVE_MOBILE_CUTOUT_OFFSET;
			const initialOffset = sanitizeMobileCutoutOffset(this.plugin.settings.immersive.mobileCutoutLeftOffset);

			cutoutSliderSetting = new Setting(containerEl)
				.setName(t('setting.immersive-mobile-cutout-offset'))
				.setDesc(`${initialOffset}px`)
				.addSlider(slider => slider
					.setLimits(min, max, 2)
					.setValue(initialOffset)
					.then(attachLegacySliderValue)
					.onChange(async (value) => {
						this.plugin.settings.immersive.mobileCutoutLeftOffset = value;
						cutoutSliderSetting?.setDesc(`${value}px`);
						this.plugin.immersiveModeManager?.getMobileController()?.applyCutoutOffset();
						await this.plugin.saveSettings();
					}));

			cutoutSliderSetting.settingEl.hidden = !this.plugin.settings.immersive.mobileCutoutAvoidance;
			cutoutSliderSetting.settingEl.classList.toggle('is-hidden', !this.plugin.settings.immersive.mobileCutoutAvoidance);
		}

		new Setting(containerEl)
			.setName(t('setting.immersive-hide-properties'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.immersive.immersiveHideProperties)
				.onChange(async (value) => {
					this.plugin.settings.immersive.immersiveHideProperties = value;
					await this.plugin.saveSettings();

					// 如果当前处于沉浸模式则立即生效
					if (activeDocument.body.classList.contains('wn-immersive-mode-active')) {
						if (value) activeDocument.body.classList.add('wn-immersive-hide-properties');
						else activeDocument.body.classList.remove('wn-immersive-hide-properties');
					}
				}));

		const initialManuscriptEnabled = Boolean(this.plugin.settings.immersive.manuscriptModeEnabled);
		let manuscriptStatusSetting: Setting | null = null;
		const syncManuscriptStatusSubsettingVisibility = (visible: boolean) => {
			if (!manuscriptStatusSetting) return;
			manuscriptStatusSetting.settingEl.hidden = !visible;
			manuscriptStatusSetting.settingEl.classList.toggle('is-hidden', !visible);
		};

		new Setting(containerEl)
			.setName(t('setting.immersive-manuscript-mode'))
			.setDesc(t('setting.immersive-manuscript-mode-desc'))
			.addToggle(toggle => toggle
				.setValue(initialManuscriptEnabled)
				.onChange(async (value) => {
					this.plugin.settings.immersive.manuscriptModeEnabled = value;
					await this.plugin.saveSettings();
					let effective = value;
					if (this.plugin.immersiveModeManager) {
						effective = await this.plugin.immersiveModeManager.handleManuscriptModeSettingChanged(value);
						if (effective !== value) {
							toggle.setValue(effective);
						}
					}
					syncManuscriptStatusSubsettingVisibility(effective);
				}));

		manuscriptStatusSetting = new Setting(containerEl)
			.setName(t('setting.immersive-manuscript-visible-statuses'))
			.setDesc(t('setting.immersive-manuscript-visible-statuses-desc'));
		manuscriptStatusSetting.settingEl.addClass('wn-manuscript-status-subsetting');

		renderManuscriptStatusCheckboxes({
			containerEl: manuscriptStatusSetting.controlEl,
			getVisibleStatuses: () => this.plugin.settings.immersive.manuscriptVisibleStatuses,
			setVisibleStatuses: (next) => {
				this.plugin.settings.immersive.manuscriptVisibleStatuses = next;
			},
			onChanged: () => this.plugin.immersiveModeManager?.handleManuscriptVisibleStatusesChanged(),
			saveSettings: () => this.plugin.saveSettings(),
			logPrefix: '[SettingsTab]'
		});
		syncManuscriptStatusSubsettingVisibility(initialManuscriptEnabled);

		new Setting(containerEl).setName(t('setting.immersive-typewriter-title')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.immersive-typewriter-enable'))
			.setDesc(t('setting.immersive-typewriter-enable-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.immersive.typewriterEnabled)
				.onChange(async (value) => {
					this.plugin.settings.immersive.typewriterEnabled = value;
					await this.plugin.saveSettings();

					if (activeDocument.body.classList.contains('wn-immersive-mode-active')) {
						if (value) {
							activeDocument.body.classList.add('wn-typewriter-active');
							activeDocument.body.setCssProps({ '--wn-typewriter-opacity': String(this.plugin.settings.immersive.typewriterUnfocusedOpacity ?? 0.4) });
						} else {
							activeDocument.body.classList.remove('wn-typewriter-active');
						}
					}
					this.refreshOpenEditors();
				}));

		new Setting(containerEl)
			.setName(t('setting.immersive-typewriter-offset'))
			.addSlider(slider => slider
				.setLimits(-30, 30, 1)
				.setValue(this.plugin.settings.immersive.typewriterCenterOffset ?? 0)
				.then(attachLegacySliderValue)
				.onChange(async (value) => {
					this.plugin.settings.immersive.typewriterCenterOffset = value;
					await this.plugin.saveSettings();
					this.refreshOpenEditors();
				}));

		new Setting(containerEl)
			.setName(t('setting.immersive-typewriter-opacity'))
			.addSlider(slider => slider
				.setLimits(0.1, 1.0, 0.05)
				.setValue(this.plugin.settings.immersive.typewriterUnfocusedOpacity ?? 0.4)
				.then(attachLegacySliderValue)
				.onChange(async (value) => {
					this.plugin.settings.immersive.typewriterUnfocusedOpacity = value;
					await this.plugin.saveSettings();

					if (activeDocument.body.classList.contains('wn-immersive-mode-active')) {
						activeDocument.body.setCssProps({ '--wn-typewriter-opacity': String(value) });
					}
					this.refreshOpenEditors();
				}));

		new Setting(containerEl).setName(t('setting.immersive-pomodoro-title')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.immersive-pomodoro-enabled'))
			.setDesc(t('setting.immersive-pomodoro-enabled-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.immersive.pomodoroEnabled ?? false)
				.onChange(async (value) => {
					if (this.plugin.immersiveModeManager) {
						await this.plugin.immersiveModeManager.updatePomodoroSettings({ pomodoroEnabled: value });
					} else {
						this.plugin.settings.immersive.pomodoroEnabled = value;
						await this.plugin.saveSettings();
					}
				}));

		new Setting(containerEl)
			.setName(t('setting.immersive-pomodoro-interval'))
			.addSlider(slider => slider
				.setLimits(20, 180, 5)
				.setValue(this.plugin.settings.immersive.pomodoroInterval ?? 30)
				.then(attachLegacySliderValue)
				.onChange(async (value) => {
					if (this.plugin.immersiveModeManager) {
						await this.plugin.immersiveModeManager.updatePomodoroSettings({ pomodoroInterval: value });
					} else {
						this.plugin.settings.immersive.pomodoroInterval = value;
						await this.plugin.saveSettings();
					}
				}));

		new Setting(containerEl)
			.setName(t('setting.immersive-dashboard-toggles'))
			.setHeading();

		if (desktop) {
			new Setting(containerEl)
				.setName(t('setting.show-manuscript-control'))
				.addToggle(toggle => toggle
					.setValue(this.plugin.settings.immersive.immersiveShowManuscriptControl !== false)
					.onChange(async (value) => {
						this.plugin.settings.immersive.immersiveShowManuscriptControl = value;
						await this.plugin.saveSettings();
					}));

			new Setting(containerEl)
				.setName(t('setting.show-typewriter-controls'))
				.addToggle(toggle => toggle
					.setValue(this.plugin.settings.immersive.immersiveShowTypewriterControls)
					.onChange(async (value) => {
						this.plugin.settings.immersive.immersiveShowTypewriterControls = value;
						await this.plugin.saveSettings();
					}));
		}

		type DesktopDashboardBooleanKey =
			| 'immersiveShowTotalTime'
			| 'immersiveShowFocusTime'
			| 'immersiveShowSlackTime'
			| 'immersiveShowChapterProgress'
			| 'immersiveShowDailyProgress'
			| 'immersiveShowTaskProgress'
			| 'immersiveShowSessionWords'
			| 'immersiveShowSessionSpeed'
			| 'immersiveShowCurrentTime';

		const bindDashboardToggle = (
			setting: Setting,
			mobileKey: MobileDashboardStatKey,
			desktopKey: DesktopDashboardBooleanKey
		) => {
			setting.addToggle(toggle => {
				if (desktop) {
					toggle
						.setValue(Boolean(this.plugin.settings.immersive[desktopKey]))
						.onChange(async (value) => {
							this.plugin.settings.immersive[desktopKey] = value;
							await this.plugin.saveSettings();
						});
					return;
				}

				const initialSelected = sanitizeMobileDashboardItems(this.plugin.settings.immersive.mobileDashboardItems);
				toggle
					.setValue(initialSelected.includes(mobileKey))
					.onChange(async (value) => {
						this.plugin.settings.immersive.mobileDashboardItems = toggleMobileDashboardItem(
							this.plugin.settings.immersive.mobileDashboardItems,
							mobileKey,
							value
						);
						await this.plugin.saveSettings();
						this.plugin.immersiveModeManager?.refreshMobileTopBar?.();
					});
			});
		};

		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-total-time')), 'totalTime', 'immersiveShowTotalTime');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-focus-time')), 'focusTime', 'immersiveShowFocusTime');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-slack-time')), 'slackTime', 'immersiveShowSlackTime');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-chapter-progress')), 'chapterProgress', 'immersiveShowChapterProgress');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-daily-progress')), 'dailyProgress', 'immersiveShowDailyProgress');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-task-progress')), 'taskProgress', 'immersiveShowTaskProgress');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-session-words')), 'sessionWords', 'immersiveShowSessionWords');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-session-speed')), 'sessionSpeed', 'immersiveShowSessionSpeed');
		bindDashboardToggle(new Setting(containerEl).setName(t('setting.show-current-time')), 'currentTime', 'immersiveShowCurrentTime');
	}

	// ── 伏笔标注设置 ──
	private displayForeshadowingSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.foreshadowing')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.foreshadowing-filename'))
			.setDesc(t('setting.foreshadowing-filename-desc'))
			.addText(text => {
				const oldName = this.plugin.settings.foreshadowing?.fileName || getDefaultFileName('foreshadowingFileName');
				text.setPlaceholder(t('common.default-foreshadowing-filename'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value) => { tempValue = value.trim().replace(/.md$/i, ''); });

				const saveAction = async () => {
					const newName = tempValue || getDefaultFileName('foreshadowingFileName');
					if (newName === oldName) return;
					if (!this.plugin.settings.foreshadowing) { this.plugin.settings.foreshadowing = { fileName: newName, defaultTags: [] }; }
					else { this.plugin.settings.foreshadowing.fileName = newName; }
					await this.plugin.saveSettings();
					const count = await this.plugin.renameAllFunctionalFiles(oldName, newName, 'file', 'foreshadowingFileName');
					if (count > 0) showPluginNotice(t('notice.files-renamed', { count: String(count) }));
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			})



		new Setting(containerEl)
			.setName(t('setting.common-tags'))
			.setDesc(t('setting.common-tags-desc'))
			.addText(text => {
				const tags = this.plugin.settings.foreshadowing?.defaultTags || [];
				text
					.setPlaceholder(t('common.foreshadowing-tags-default'))
					.setValue(tags.join(', '))
					.onChange(async (value) => {
						if (!this.plugin.settings.foreshadowing) {
							this.plugin.settings.foreshadowing = { fileName: getDefaultFileName('foreshadowingFileName'), defaultTags: [] };
						}
						this.plugin.settings.foreshadowing.defaultTags = value.trim()
							? value.trim().split(/[,，\s]+/).filter(Boolean)
							: [];
						await this.plugin.saveSettings();
					});
				text.inputEl.addClass('webnovel-settings-input-full');
			});

		new Setting(containerEl)
			.setName(t('setting.foreshadowing-show-editor-references'))
			.setDesc(t('setting.foreshadowing-show-editor-references-desc'))
			.addToggle(toggle => toggle
				.setValue(Boolean(this.plugin.settings.foreshadowing?.showEditorReferences))
				.onChange(async (value: boolean) => {
					if (!this.plugin.settings.foreshadowing) {
						this.plugin.settings.foreshadowing = { fileName: getDefaultFileName('foreshadowingFileName'), defaultTags: [], showEditorReferences: false };
					}
					this.plugin.settings.foreshadowing.showEditorReferences = value;
					this.plugin.chapterReferenceService?.notifyRefresh();
					await this.plugin.saveSettings();
				}));
	}

	// ── 设定速查设置 ──
	private displayLoreSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.lore-lookup')).setHeading();

		const desc = createFragment((frag) => {
			frag.append(
				t('setting.lore-folder-name-desc-prefix'),
				frag.createEl('br'),
				frag.createEl('strong', { text: t('setting.lore-folder-name-desc-hint') }),
				t('setting.lore-folder-name-desc')
			);
		});

		new Setting(containerEl)
			.setName(t('setting.lore-folder-name'))
			.setDesc(desc)
			.addText(text => {
				const oldName = this.plugin.settings.loreFolderName || getDefaultFileName('loreFolderName');
				text.setPlaceholder(t('setting.lore-folder-name-placeholder'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value: string) => { tempValue = value.trim(); });

				const saveAction = async () => {
					const newName = tempValue || getDefaultFileName('loreFolderName');
					if (newName === oldName) return;
					this.plugin.settings.loreFolderName = newName;
					await this.plugin.saveSettings();
					this.plugin.cacheManager?.resetLoreCache();
					const count = await this.plugin.renameAllFunctionalFiles(oldName, newName, 'folder', 'loreFolderName');
					if (count > 0) showPluginNotice(t('notice.files-renamed', { count: String(count) }));
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			});

		new Setting(containerEl)
			.setName(t('setting.series-lore-folder-name'))
			.setDesc(t('setting.series-lore-folder-name-desc'))
			.addText(text => {
				const oldName = this.plugin.settings.seriesLoreFolderName || getDefaultFileName('seriesLoreFolderName');
				text.setPlaceholder(t('setting.series-lore-folder-name-placeholder'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value: string) => { tempValue = value.trim(); });

				const saveAction = async () => {
					const currentOldName = this.plugin.settings.seriesLoreFolderName || getDefaultFileName('seriesLoreFolderName');
					const newName = tempValue || getDefaultFileName('seriesLoreFolderName');
					if (newName === currentOldName) return;

					if (newName.includes('..') || newName.includes('/') || newName.includes('\\')) {
						showPluginNotice(t('corkboard.rename-failed') || '重命名失败，名称非法');
						text.setValue(currentOldName);
						return;
					}

					const result = await this.plugin.renameAllSeriesLoreFolders(currentOldName, newName);
					if (result.failed > 0) {
						if (result.renamed > 0) {
							// 部分作品重命名成功，部分作品失败/遗留：提示部分完成，绝不宣称全部重命名
							this.plugin.settings.seriesLoreFolderName = newName;
							await this.plugin.saveSettings();
							showPluginNotice(t('notice.files-renamed', { count: String(result.renamed) }) + ` (${result.renamed}/${result.total})`);
						} else {
							// 全部作品重命名失败：为防止设定失效且数据不可访问，不更新配置
							text.setValue(currentOldName);
							showPluginNotice(t('corkboard.rename-failed') || '重命名失败');
							await this.plugin.characterManager?.rebuildCache();
							return;
						}
					} else {
						// 全部重命名成功或无旧文件夹需重命名
						this.plugin.settings.seriesLoreFolderName = newName;
						await this.plugin.saveSettings();
						if (result.renamed > 0) {
							showPluginNotice(t('notice.files-renamed', { count: String(result.renamed) }));
						}
					}
					await this.plugin.characterManager?.rebuildCache();
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			});

		// 设定悬浮卡片开关（全平台生效）
		new Setting(containerEl)
			.setName(t('setting.enable-lore-popover'))
			.setDesc(t('setting.enable-lore-popover-desc'))
			.addToggle(toggle => toggle
				.setValue(isLorePopoverEnabled(this.plugin.settings))
				.onChange(async (value: boolean) => {
					this.plugin.settings.enableLorePopover = value;
					if (!value) {
						LoreHoverPopover.closeAll();
					}
					await this.plugin.saveSettings();
				}));

		// 设定卡片子标题折叠开关（全平台生效）
		new Setting(containerEl)
			.setName(t('setting.lore-popover-collapse'))
			.setDesc(t('setting.lore-popover-collapse-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.lorePopoverCollapse)
				.onChange(async (value: boolean) => {
					this.plugin.settings.lorePopoverCollapse = value;
					await this.plugin.saveSettings();
				}));

		// 设定卡片大预览总开关
		new Setting(containerEl)
			.setName(t('setting.lore-card-preview-enabled'))
			.setDesc(t('setting.lore-card-preview-enabled-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.loreCardPreviewEnabled)
				.onChange(async (value: boolean) => {
					this.plugin.settings.loreCardPreviewEnabled = value;
					if (!value) {
						LoreCardPreview.closeAll();
					}
					try {
						await this.plugin.saveSettings();
						await this.refreshLoreViews();
					} catch (error) {
						Logger.error('[SettingsTab] 保存设定卡片预览设置或刷新视图失败:', error);
					} finally {
						this.renderSettings();
					}
				}));

		if (this.plugin.settings.loreCardPreviewEnabled) {
			// 设定卡片悬停大预览开关（全平台生效，受总开关控制，保留用户独立偏好）
			new Setting(containerEl)
				.setName(t('setting.lore-card-hover-preview'))
				.setDesc(t('setting.lore-card-hover-preview-desc'))
				.addToggle(toggle => toggle
					.setValue(this.plugin.settings.loreCardHoverPreview)
					.onChange(async (value: boolean) => {
						this.plugin.settings.loreCardHoverPreview = value;
						await this.plugin.saveSettings();
					}));

			// 预览面板常驻与数量上限
			new Setting(containerEl)
				.setName(t('setting.lore-card-preview-persistent'))
				.setDesc(t('setting.lore-card-preview-persistent-desc'))
				.addToggle(toggle => toggle
					.setValue(this.plugin.settings.loreCardPreviewPersistent)
					.onChange(async (value: boolean) => {
						this.plugin.settings.loreCardPreviewPersistent = value;
						await this.plugin.saveSettings();
					}));

			new Setting(containerEl)
				.setName(t('setting.lore-card-preview-max-count'))
				.setDesc(t('setting.lore-card-preview-max-count-desc'))
				.addSlider(slider => slider
					.setLimits(1, 10, 1)
					.setValue(this.plugin.settings.loreCardPreviewMaxCount || 3)
					.then(attachLegacySliderValue)
					.onChange(async (value: number) => {
						this.plugin.settings.loreCardPreviewMaxCount = value;
						await this.plugin.saveSettings();
					}));
		}

		// 设定图谱是否自动关联提及的设定
		new Setting(containerEl)
			.setName(t('setting.lore-graph-auto-link-mentions'))
			.setDesc(t('setting.lore-graph-auto-link-mentions-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.loreGraphAutoLinkMentions)
				.onChange(async (value: boolean) => {
					this.plugin.settings.loreGraphAutoLinkMentions = value;
					await this.plugin.saveSettings();
					this.app.workspace.trigger('webnovel-workbench-lore-updated');
				}));

		// 启用跨文件图谱关联
		new Setting(containerEl)
			.setName(t('setting.lore-graph-enable-global'))
			.setDesc(t('setting.lore-graph-enable-global-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.loreGraphEnableGlobal)
				.onChange(async (value: boolean) => {
					this.plugin.settings.loreGraphEnableGlobal = value;
					await this.plugin.saveSettings();
				}));
	}

	// ── 时间线设置 ──
	private displayTimelineSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.timeline')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.timeline-filename'))
			.setDesc(t('setting.timeline-filename-desc'))
			.addText(text => {
				const oldName = this.plugin.settings.timeline?.fileName || getDefaultFileName('timelineFileName');
				text.setPlaceholder(t('common.default-timeline-filename'))
					.setValue(oldName);
				let tempValue = oldName;
				text.onChange((value) => { tempValue = value.trim().replace(/.md$/i, ''); });

				const saveAction = async () => {
					const newName = tempValue || getDefaultFileName('timelineFileName');
					if (newName === oldName) return;
					if (!this.plugin.settings.timeline) { this.plugin.settings.timeline = { fileName: newName, defaultTypes: [] }; }
					else { this.plugin.settings.timeline.fileName = newName; }
					await this.plugin.saveSettings();
					const count = await this.plugin.renameAllFunctionalFiles(oldName, newName, 'file', 'timelineFileName');
					if (count > 0) showPluginNotice(t('notice.files-renamed', { count: String(count) }));
				};

				text.inputEl.addEventListener('change', () => { saveAction().catch(console.error); });
				text.inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.inputEl.blur(); } });
			})

		new Setting(containerEl)
			.setName(t('setting.timeline-default-types'))
			.setDesc(t('setting.timeline-default-types-desc'))
			.addText(text => {
				const types = this.plugin.settings.timeline?.defaultTypes || [];
				text
					.setPlaceholder(t('common.timeline-types-default'))
					.setValue(types.join(', '))
					.onChange(async (value) => {
						if (!this.plugin.settings.timeline) {
							this.plugin.settings.timeline = { fileName: getDefaultFileName('timelineFileName'), defaultTypes: [] };
						}
						this.plugin.settings.timeline.defaultTypes = value.trim()
							? value.trim().split(/[,，\s]+/).filter(Boolean)
							: [];
						await this.plugin.saveSettings();
					});
				text.inputEl.addClass('webnovel-settings-input-full');
			});

		new Setting(containerEl)
			.setName(t('setting.timeline-show-editor-references'))
			.setDesc(t('setting.timeline-show-editor-references-desc'))
			.addToggle(toggle => toggle
				.setValue(Boolean(this.plugin.settings.timeline?.showEditorReferences))
				.onChange(async (value: boolean) => {
					if (!this.plugin.settings.timeline) {
						this.plugin.settings.timeline = { fileName: getDefaultFileName('timelineFileName'), defaultTypes: [], showEditorReferences: false };
					}
					this.plugin.settings.timeline.showEditorReferences = value;
					this.plugin.chapterReferenceService?.notifyRefresh();
					await this.plugin.saveSettings();
				}));
	}

	// ── 数据输出设置 ──
	private displayDataSettings(containerEl: HTMLElement): void {
		this.displaySnapshotSourceSettings(containerEl);

		new Setting(containerEl)
			.setName(t('setting.history-backup-actions'))
			.setDesc(t('setting.history-backup-actions-desc'))
			.addButton(button => button
				.setButtonText(t('setting.history-export-button'))
				.onClick(() => this.exportHistoryData(containerEl.ownerDocument)))
			.addButton(button => button
				.setButtonText(t('setting.history-restore-button'))
				.onClick(() => this.openHistoryRestorePicker(containerEl.ownerDocument)));

		new Setting(containerEl)
			.setName(t('setting.idle-threshold'))
			.setDesc(t('setting.idle-threshold-desc'))
			.addSlider(slider => slider
				.setLimits(30, 600, 30)
				.setValue(this.plugin.settings.idleTimeoutThreshold / 1000)
				.then(attachLegacySliderValue)
				.onChange(async (value) => {
					this.plugin.settings.idleTimeoutThreshold = value * 1000;
					await this.plugin.saveSettings();
				}));

		if (isDesktop()) {
			this.displayObsSettings(containerEl);
		} else {
			this.displayMobileFloatingStatsSettings(containerEl);
		}
	}

	private displayMobileFloatingStatsSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.mobile-floating-stats-title')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.show-floating-stats'))
			.setDesc(t('setting.show-floating-stats-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.showMobileFloatingStats)
				.onChange(async (value) => {
					this.plugin.settings.showMobileFloatingStats = value;
					await this.plugin.saveSettings();
					if (value) {
						if (!this.plugin.mobileFloatingStats) {
							this.plugin.mobileFloatingStats = new MobileFloatingStats(this.app, this.plugin);
						}
						this.plugin.mobileFloatingStats.load();
						this.plugin.mobileFloatingStats.update();
					} else {
						this.plugin.mobileFloatingStats?.unload();
					}
				}));

		const currentFloatingItems = this.plugin.settings.mobileFloatingStatsItems !== undefined
			? this.plugin.settings.mobileFloatingStatsItems
			: this.plugin.settings.immersive.mobileDashboardItems;
		const initialSelected = sanitizeMobileDashboardItems(currentFloatingItems);

		const bindFloatingToggle = (labelKey: string, key: MobileDashboardStatKey) => {
			new Setting(containerEl)
				.setName(t(labelKey))
				.addToggle(toggle => toggle
					.setValue(initialSelected.includes(key))
					.onChange(async (value) => {
						const base = this.plugin.settings.mobileFloatingStatsItems !== undefined
							? this.plugin.settings.mobileFloatingStatsItems
							: this.plugin.settings.immersive.mobileDashboardItems;
						this.plugin.settings.mobileFloatingStatsItems = toggleMobileDashboardItem(base, key, value);
						await this.plugin.saveSettings();
						this.plugin.mobileFloatingStats?.update?.();
					}));
		};

		bindFloatingToggle('setting.show-total-time', 'totalTime');
		bindFloatingToggle('setting.show-focus-time', 'focusTime');
		bindFloatingToggle('setting.show-slack-time', 'slackTime');
		bindFloatingToggle('setting.show-chapter-progress', 'chapterProgress');
		bindFloatingToggle('setting.show-daily-progress', 'dailyProgress');
		bindFloatingToggle('setting.show-task-progress', 'taskProgress');
		bindFloatingToggle('setting.show-session-words', 'sessionWords');
		bindFloatingToggle('setting.show-session-speed', 'sessionSpeed');
		bindFloatingToggle('setting.show-current-time', 'currentTime');
	}

	private ensureSnapshotSettings() {
		if (!this.plugin.settings.snapshot) {
			this.plugin.settings.snapshot = {
				provider: 'file-recovery',
				fastNoteSync: { serverUrl: '', vaultName: '', apiToken: '' }
			};
		}
		if (!this.plugin.settings.snapshot.fastNoteSync) {
			this.plugin.settings.snapshot.fastNoteSync = { serverUrl: '', vaultName: '', apiToken: '' };
		}
		return this.plugin.settings.snapshot;
	}

	private displaySnapshotSourceSettings(containerEl: HTMLElement): void {
		const snapshotSettings = this.ensureSnapshotSettings();
		const clearCloudCache = () => {
			const nativeService = this.plugin.services?.getOptional?.('NativeSnapshotService') ?? this.plugin.nativeSnapshotService;
			nativeService?.clearCloudCache?.();
		};

		new Setting(containerEl)
			.setName(t('setting.snapshot-provider'))
			.setDesc(t('setting.snapshot-provider-desc'))
			.addDropdown(dropdown => dropdown
				.addOption('file-recovery', t('setting.snapshot-provider-local'))
				.addOption('fast-note-sync', t('setting.snapshot-provider-fast-note-sync'))
				.setValue(snapshotSettings.provider)
				.onChange(async (value) => {
					snapshotSettings.provider = value === 'fast-note-sync' ? 'fast-note-sync' : 'file-recovery';
					clearCloudCache();
					await this.plugin.saveSettings();
					this.renderSettings();
				}));

		if (snapshotSettings.provider !== 'fast-note-sync') {
			return;
		}

		new Setting(containerEl)
			.setName(t('setting.snapshot-fns-server-url'))
			.setDesc(t('setting.snapshot-fns-server-url-desc'))
			.addText(text => text
				.setPlaceholder(t('setting.snapshot-fns-server-url-placeholder'))
				.setValue(snapshotSettings.fastNoteSync.serverUrl)
				.onChange(async (value) => {
					snapshotSettings.fastNoteSync.serverUrl = value.trim();
					clearCloudCache();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName(t('setting.snapshot-fns-vault'))
			.setDesc(t('setting.snapshot-fns-vault-desc'))
			.addText(text => text
				.setPlaceholder(t('setting.snapshot-fns-vault-placeholder'))
				.setValue(snapshotSettings.fastNoteSync.vaultName)
				.onChange(async (value) => {
					snapshotSettings.fastNoteSync.vaultName = value.trim();
					clearCloudCache();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName(t('setting.snapshot-fns-token'))
			.setDesc(t('setting.snapshot-fns-token-desc'))
			.addText(text => {
				text.inputEl.type = 'password';
				text.setPlaceholder(t('setting.snapshot-fns-token-placeholder'))
					.setValue(snapshotSettings.fastNoteSync.apiToken)
					.onChange(async (value) => {
						snapshotSettings.fastNoteSync.apiToken = value.trim();
						clearCloudCache();
						await this.plugin.saveSettings();
					});
			});

		const actionSetting = new Setting(containerEl)
			.setName(t('setting.snapshot-fns-actions'))
			.setDesc(t('setting.snapshot-fns-actions-desc'));

		const statusEl = actionSetting.descEl.createDiv({ cls: 'wn-snapshot-fns-status' });
		const setInlineStatus = (message: string, isError: boolean) => {
			statusEl.setText(message);
			statusEl.toggleClass('mod-warning', isError);
		};

		actionSetting
			.addButton(button => button
				.setButtonText(t('setting.snapshot-fns-detect-btn'))
				.onClick(async () => {
					const detected = detectInstalledFastNoteSyncConfig(this.app);
					if (!detected) {
						const msg = t('notice.snapshot-fns-not-found');
						setInlineStatus(msg, true);
						showImportantNotice(msg);
						return;
					}
					if (detected.serverUrl) snapshotSettings.fastNoteSync.serverUrl = detected.serverUrl;
					if (detected.vaultName) snapshotSettings.fastNoteSync.vaultName = detected.vaultName;
					if (detected.apiToken) snapshotSettings.fastNoteSync.apiToken = detected.apiToken;
					clearCloudCache();
					await this.plugin.saveSettings();
					showImportantNotice(t('notice.snapshot-fns-detected'));
					this.renderSettings();
				}))
			.addButton(button => button
				.setButtonText(t('setting.snapshot-fns-test-btn'))
				.onClick(async () => {
					const nativeService = this.plugin.services?.getOptional?.('NativeSnapshotService') ?? this.plugin.nativeSnapshotService;
					if (!nativeService?.testCloudConnection) {
						const msg = t('notice.snapshot-fns-test-failed', { error: 'Service unavailable' });
						setInlineStatus(msg, true);
						showImportantNotice(msg);
						return;
					}
					button.setDisabled(true);
					try {
						const result = await nativeService.testCloudConnection(snapshotSettings.fastNoteSync);
						if (result.ok) {
							const msg = t('notice.snapshot-fns-test-success');
							setInlineStatus(msg, false);
							showImportantNotice(msg);
						} else {
							const msg = t('notice.snapshot-fns-test-failed', { error: result.error ?? 'Unknown error' });
							setInlineStatus(msg, true);
							showImportantNotice(msg);
						}
					} finally {
						button.setDisabled(false);
					}
				}));
	}

	private exportHistoryData(ownerDocument: Document): void {
		try {
			const content = this.plugin.historyManager.createHistoryBackup();
			const blob = new Blob([content], { type: 'application/json' });
			const objectUrl = URL.createObjectURL(blob);
			const anchor = ownerDocument.body.createEl('a');
			anchor.href = objectUrl;
			anchor.download = `webnovel-assistant-history-${new Date().toISOString().slice(0, 10)}.json`;
			anchor.click();
			anchor.remove();
			ownerDocument.win.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
			showPluginNotice(t('notice.history-export-success'));
		} catch (error) {
			Logger.error('[SettingsTab] 导出历史数据失败:', error);
			showPluginNotice(t('notice.history-export-failed'));
		}
	}

	private openHistoryRestorePicker(ownerDocument: Document): void {
		const input = ownerDocument.body.createEl('input');
		input.type = 'file';
		input.accept = '.json,application/json';
		input.hidden = true;
		input.addEventListener('change', () => {
			const file = input.files?.[0];
			input.remove();
			if (!file) return;
			void file.text().then(content => {
				new HistoryRestoreConfirmModal(this.app, async () => {
					const count = await this.plugin.historyManager.restoreHistoryBackup(content);
					this.plugin.refreshStatusViews(true);
					showPluginNotice(t('notice.history-restore-success', { count: String(count) }));
				}).open();
			}).catch(error => {
				Logger.error('[SettingsTab] 读取历史数据备份失败:', error);
				showPluginNotice(t('notice.history-restore-failed'));
			});
		}, { once: true });
		input.addEventListener('cancel', () => input.remove(), { once: true });
		input.click();
	}

	private displayObsSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName(t('setting.obs-overlay')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.enable-obs-overlay'))
			.setDesc(t('setting.enable-obs-overlay-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.obs.enableObs)
				.onChange(async (value) => {
					this.plugin.settings.obs.enableObs = value;
					await this.plugin.saveSettings();
					if (value) {
						if (this.plugin.obsServer) {
							await this.plugin.obsServer.stop();
						}
						this.plugin.obsServer = new ObsOverlayServer(this.plugin, this.plugin.settings.obs.obsPort);
						this.plugin.obsServer.start();
					} else {
						await this.plugin.obsServer?.stop();
						this.plugin.obsServer = null;
					}
				}));

		new Setting(containerEl)
			.setName(t('setting.overlay-port'))
			.setDesc(t('setting.overlay-port-desc'))
			.addText(text => text
				.setValue(this.plugin.settings.obs.obsPort.toString())
				.onChange(async (value) => {
					const parsed = parseInt(value, 10);
					if (parsed >= VALIDATION_RULES.PORT_RANGE.min &&
						parsed <= VALIDATION_RULES.PORT_RANGE.max) {
						this.plugin.settings.obs.obsPort = parsed;
						await this.plugin.saveSettings();

						if (this.plugin.settings.obs.enableObs && this.plugin.obsServer) {
							await this.plugin.obsServer.stop();
							this.plugin.obsServer = new ObsOverlayServer(this.plugin, this.plugin.settings.obs.obsPort);
							this.plugin.obsServer.start();
							showPluginNotice(t('notice.obs-overlay-restarted', { port: String(parsed) }));
						}
					} else if (!isNaN(parsed)) {
						showPluginNotice(t('notice.port-range-invalid', { min: String(VALIDATION_RULES.PORT_RANGE.min), max: String(VALIDATION_RULES.PORT_RANGE.max) }));
					}
				}));

		new Setting(containerEl)
			.setName(t('setting.overlay-opacity'))
			.addSlider(slider => slider
				.setLimits(0, 1, 0.05)
				.setValue(this.plugin.settings.obs.obsOverlayOpacity ?? 0.85)
				.then(attachLegacySliderValue)
				.onChange(async (value) => {
					this.plugin.settings.obs.obsOverlayOpacity = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName(t('setting.custom-css'))
			.addTextArea(text => {
				text.setPlaceholder(t('common.custom-css-placeholder'))
					.setValue(this.plugin.settings.obs.obsCustomCss)
					.onChange(async (value) => {
						this.plugin.settings.obs.obsCustomCss = value;
						await this.plugin.saveSettings();
					});
				text.inputEl.addClass('webnovel-obs-css-input');
				return text;
			});

		new Setting(containerEl)
			.setName(t('setting.overlay-theme'))
			.addDropdown(dropdown => {
				dropdown.addOption('dark', t('setting.theme-dark'));
				dropdown.addOption('light', t('setting.theme-light'));
				this.plugin.settings.noteThemes.forEach((_theme: ThemeScheme, index: number) => {
					dropdown.addOption(`note-${index}`, t('setting.theme-note-preset', { index: String(index + 1) }));
				});
				dropdown.setValue(this.plugin.settings.obs.obsOverlayTheme);
				dropdown.onChange(async (value) => {
					this.plugin.settings.obs.obsOverlayTheme = value;
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName(t('obs.total-time'))
			.addToggle(toggle => toggle.setValue(this.plugin.settings.obs.obsShowTotalTime).onChange(async (v) => {
				this.plugin.settings.obs.obsShowTotalTime = v;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName(t('obs.focus-time'))
			.addToggle(toggle => toggle.setValue(this.plugin.settings.obs.obsShowFocusTime).onChange(async (v) => {
				this.plugin.settings.obs.obsShowFocusTime = v;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName(t('obs.slack-time'))
			.addToggle(toggle => toggle.setValue(this.plugin.settings.obs.obsShowSlackTime).onChange(async (v) => {
				this.plugin.settings.obs.obsShowSlackTime = v;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName(t('obs.daily-goal'))
			.addToggle(toggle => toggle.setValue(this.plugin.settings.obs.obsShowDailyGoal ?? true).onChange(async (v) => {
				this.plugin.settings.obs.obsShowDailyGoal = v;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName(t('obs.chapter-goal'))
			.addToggle(toggle => toggle.setValue(this.plugin.settings.obs.obsShowTodayWords).onChange(async (v) => {
				this.plugin.settings.obs.obsShowTodayWords = v;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName(t('obs.session-words'))
			.addToggle(toggle => toggle.setValue(this.plugin.settings.obs.obsShowSessionWords).onChange(async (v) => {
				this.plugin.settings.obs.obsShowSessionWords = v;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName(t('obs.session-speed'))
			.addToggle(toggle => toggle.setValue(this.plugin.settings.obs.obsShowSessionSpeed ?? false).onChange(async (v) => {
				this.plugin.settings.obs.obsShowSessionSpeed = v;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName(t('setting.copy-obs-url'))
			.setDesc(t('setting.copy-obs-url-desc'))
			.addButton(btn => btn
				.setButtonText(t('setting.btn-copy-url'))
				.onClick(() => {
					const url = `http://127.0.0.1:${this.plugin.settings.obs.obsPort}/`;
					void navigator.clipboard.writeText(url);
					showPluginNotice(t('notice.obs-url-copied', { url }));
				}));

		// 调试模式
		new Setting(containerEl)
			.setName(t('setting.debug-mode'))
			.setDesc(t('setting.debug-mode-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.debugMode ?? false)
				.onChange(async (value) => {
					if (!value) {
						Logger.info('[WebNovel Assistant] Debug mode disabled');
					}
					this.plugin.settings.debugMode = value;
					if (value) {
						Logger.info('[WebNovel Assistant] Debug mode enabled');
					}
					await this.plugin.saveSettings();
				}));
	}

	// ── 排版设置 ──
	private displayTypographySettings(containerEl: HTMLElement): void {
		// 1. 护眼模式
		new Setting(containerEl).setName(t('setting.eyecare-mode')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.enable-eyecare'))
			.setDesc(t('setting.enable-eyecare-desc'))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.eyeCareEnabled ?? false)
				.onChange(async (value) => {
					this.plugin.settings.eyeCareEnabled = value;
					await this.plugin.saveSettings();
					if (value) {
						this.plugin.applyEyeCare();
					} else {
						this.plugin.removeEyeCare();
					}
					this.renderSettings();
				}));

		if (this.plugin.settings.eyeCareEnabled) {
			new Setting(containerEl)
				.setName(t('setting.eyecare-bg-color'))
				.addColorPicker(picker => picker
					.setValue(this.plugin.settings.eyeCareColor || '#E8F5E9')
					.onChange(async (value) => {
						this.plugin.settings.eyeCareColor = value;
						await this.plugin.saveSettings();
						if (this.plugin.settings.eyeCareEnabled) {
							this.plugin.applyEyeCare();
						}
					}))
				.addExtraButton(btn => btn
					.setIcon('reset')
					.setTooltip(t('setting.eyecare-reset-tooltip'))
					.onClick(async () => {
						this.plugin.settings.eyeCareColor = '#E8F5E9';
						await this.plugin.saveSettings();
						if (this.plugin.settings.eyeCareEnabled) {
							this.plugin.applyEyeCare();
						}
						this.renderSettings();
					}));

			new Setting(containerEl)
				.setName(t('setting.eyecare-dark-bg-color'))
				.addColorPicker(picker => picker
					.setValue(this.plugin.settings.eyeCareDarkColor || '#202B24')
					.onChange(async (value) => {
						this.plugin.settings.eyeCareDarkColor = value;
						await this.plugin.saveSettings();
						if (this.plugin.settings.eyeCareEnabled) {
							this.plugin.applyEyeCare();
						}
					}))
				.addExtraButton(btn => btn
					.setIcon('reset')
					.setTooltip(t('setting.eyecare-dark-reset-tooltip'))
					.onClick(async () => {
						this.plugin.settings.eyeCareDarkColor = '#202B24';
						await this.plugin.saveSettings();
						if (this.plugin.settings.eyeCareEnabled) {
							this.plugin.applyEyeCare();
						}
						this.renderSettings();
					}));
		}

		// 2. 排版系统开关与作用域
		new Setting(containerEl).setName(t('setting.tab-typography')).setHeading();

		const typo = this.plugin.settings.typography;

		new Setting(containerEl)
			.setName(t('setting.typography-master-toggle'))
			.setDesc(t('setting.typography-master-toggle-desc'))
			.addToggle(toggle => toggle
				.setValue(typo.enabled)
				.onChange(async (value) => {
					typo.enabled = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography(true);
					this.renderSettings();
				}));

		if (!typo.enabled) return;

		new Setting(containerEl)
			.setName(t('setting.typography-enable-global'))
			.setDesc(t('setting.typography-enable-global-desc'))
			.addToggle(toggle => toggle
				.setValue(typo.enableGlobal ?? false)
				.onChange(async (value) => {
					typo.enableGlobal = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography(true);
					this.renderSettings();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-chapters'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToChapters)
				.setDisabled(typo.enableGlobal ?? false)
				.onChange(async (value) => {
					typo.applyToChapters = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-other'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToOther ?? false)
				.setDisabled(typo.enableGlobal ?? false)
				.onChange(async (value) => {
					typo.applyToOther = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-cards'))
			.setDesc(t('setting.typography-apply-cards-desc'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToCards ?? false)
				.onChange(async (value) => {
					typo.applyToCards = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-scope-functional'))
			;

		new Setting(containerEl)
			.setName(t('setting.typography-apply-lore'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToLore)
				.onChange(async (value) => {
					typo.applyToLore = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-novel-info'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToNovelInfo)
				.onChange(async (value) => {
					typo.applyToNovelInfo = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-timeline'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToTimeline)
				.onChange(async (value) => {
					typo.applyToTimeline = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-foreshadowing'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToForeshadowing)
				.onChange(async (value) => {
					typo.applyToForeshadowing = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography(true);
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-apply-task'))
			.addToggle(toggle => toggle
				.setValue(typo.applyToTask)
				.onChange(async (value) => {
					typo.applyToTask = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography(true);
				}));

		// 3. 详细排版参数
		new Setting(containerEl).setName(t('setting.typography-details-heading')).setHeading();

		new Setting(containerEl)
			.setName(t('setting.typography-header-align'))
			.addDropdown(dropdown => dropdown
				.addOption('left', t('setting.typography-align-left'))
				.addOption('center', t('setting.typography-align-center'))
				.addOption('right', t('setting.typography-align-right'))
				.setValue(typo.headerAlignment || 'center')
				.onChange(async (value) => {
					typo.headerAlignment = value as 'left' | 'center' | 'right';
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-enable-body-font-size'))
			.setDesc(t('setting.typography-enable-body-font-size-desc'))
			.addToggle(toggle => toggle
				.setValue(typo.enableBodyFontSize ?? false)
				.onChange(async (value) => {
					typo.enableBodyFontSize = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography();
					this.renderSettings();
				}));

		if (typo.enableBodyFontSize) {
			new Setting(containerEl)
				.setName(t('setting.typography-body-font-size'))
				.setDesc(t('setting.typography-body-font-size-desc'))
				.addSlider(slider => slider
					.setLimits(12, 32, 1)
					.setValue(typo.bodyFontSize || 16)
					.then(attachLegacySliderValue)
					.onChange(async (value) => {
						typo.bodyFontSize = value;
						await this.plugin.saveSettings();
						this.plugin.typographyManager.updateTypography();
					}));
		}

		new Setting(containerEl)
			.setName(t('setting.typography-enable-indent'))
			.addToggle(toggle => toggle
				.setValue(typo.enableIndent)
				.onChange(async (value) => {
					typo.enableIndent = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-indent-size'))
			.setDesc(t('setting.typography-indent-size-desc'))
			.addText(text => text
				.setValue(typo.indentSize || '2em')
				.setPlaceholder('2em')
				.onChange(async (value) => {
					typo.indentSize = value.trim() || '2em';
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-line-height'))
			.setDesc(t('setting.typography-line-height-desc'))
			.addText(text => text
				.setValue(String(typo.lineHeight || 1.8))
				.setPlaceholder('1.8')
				.onChange(async (value) => {
					const num = parseFloat(value);
					if (!isNaN(num) && num > 0) {
						typo.lineHeight = num;
						await this.plugin.saveSettings();
						this.plugin.typographyManager.updateTypography();
					}
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-para-before'))
			.setDesc(t('setting.typography-para-before-desc'))
			.addText(text => text
				.setValue(typo.paragraphSpacingBefore || '0em')
				.setPlaceholder('0em')
				.onChange(async (value) => {
					typo.paragraphSpacingBefore = value.trim() || '0em';
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-para-spacing'))
			.setDesc(t('setting.typography-para-spacing-desc'))
			.addText(text => text
				.setValue(typo.paragraphSpacing || '0.5em')
				.setPlaceholder('0.5em')
				.onChange(async (value) => {
					typo.paragraphSpacing = value.trim() || '0.5em';
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-letter-spacing'))
			.setDesc(t('setting.typography-letter-spacing-desc'))
			.addText(text => text
				.setValue(typo.letterSpacing || '0.05em')
				.setPlaceholder('0.05em')
				.onChange(async (value) => {
					typo.letterSpacing = value.trim() || '0.05em';
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-max-line-width'))
			.setDesc(t('setting.typography-max-line-width-desc'))
			.addText(text => text
				.setValue(typo.maxLineWidth || '700px')
				.setPlaceholder('700px')
				.onChange(async (value) => {
					typo.maxLineWidth = value.trim() || '700px';
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-justify-text'))
			.addToggle(toggle => toggle
				.setValue(typo.justifyText)
				.onChange(async (value) => {
					typo.justifyText = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography();
				}));

		new Setting(containerEl)
			.setName(t('setting.typography-reading-compat'))
			.setDesc(t('setting.typography-reading-compat-desc'))
			.addToggle(toggle => toggle
				.setValue(typo.enableReadingModeCompat)
				.onChange(async (value) => {
					typo.enableReadingModeCompat = value;
					await this.plugin.saveSettings();
					this.plugin.typographyManager.updateTypography(true);
				}));
	}
}
