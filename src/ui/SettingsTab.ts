import type { App, SettingDefinitionItem } from 'obsidian';
import { PluginSettingTab, SearchComponent, MarkdownView, setIcon } from 'obsidian';
import type { Plugin } from 'obsidian';
import { getPlatformTier } from '../utils/platform';
import {
	searchSettingsCatalogue,
	type SettingCatalogueEntry
} from '../services/SettingsSearchService';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import { t } from '../i18n';
import type { SettingsTabContext } from './settings/types';
import { renderGeneralSettings, renderWordCountSettings } from './settings/GeneralAndWordCountSettingsSection';
import { renderCreativeSettings } from './settings/CreativeSettingsSection';
import { renderProofreadingSettings } from './settings/ProofreadingSettingsSection';
import { renderImmersiveModeSettings } from './settings/ImmersiveSettingsSection';
import { renderDataSettings } from './settings/DataSettingsSection';
import { renderTypographySettings } from './settings/TypographySettingsSection';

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
	private tabContentEl: HTMLElement | null = null;
	private tabButtonEls = new Map<string, HTMLElement>();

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
		this.tabContentEl = null;
		this.tabButtonEls?.clear();
		this.expandedSections.clear();
		super.hide();
	}

	display(): void {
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

		this.tabButtonEls?.clear();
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
			this.tabButtonEls.set(tab.id, tabEl);
			const selectTab = () => {
				this.activeTab = tab.id;
				this.renderActiveTabContent();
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
		this.tabContentEl = tabContentEl;
		this.populateActiveTabContent(tabContentEl);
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

	private populateActiveTabContent(tabContentEl: HTMLElement): void {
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
	}

	private renderActiveTabContent(): void {
		if (!this.tabContentEl || !this.tabContentEl.isConnected) {
			this.renderSettings();
			return;
		}
		const { containerEl } = this;
		const scrollTop = containerEl.scrollTop;
		this.clearSearchHighlight(true);

		for (const [id, tabEl] of this.tabButtonEls.entries()) {
			const isSelected = id === this.activeTab;
			tabEl.toggleClass('is-active', isSelected);
			tabEl.setAttribute('aria-pressed', String(isSelected));
		}

		this.tabContentEl.empty();
		this.populateActiveTabContent(this.tabContentEl);
		this.applyCollapsibleSections(this.tabContentEl);

		if (typeof containerEl.scrollTo === 'function') {
			containerEl.scrollTo(0, scrollTop);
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

	private createSectionContext(): SettingsTabContext {
		return {
			app: this.app,
			plugin: this.plugin,
			getActiveTab: () => this.activeTab,
			renderSettings: () => this.renderSettings(),
			renderActiveTabContent: () => this.renderActiveTabContent(),
			refreshOpenEditors: () => this.refreshOpenEditors(),
			enqueueWorkspaceSave: (task: () => Promise<void>) => {
				const nextSave = this.workspaceSaveQueue
					.catch(() => undefined)
					.then(task);
				this.workspaceSaveQueue = nextSave.catch((err) => {
					console.error(err);
				});
				return nextSave;
			},
			waitForWorkspaceSave: () => this.workspaceSaveQueue.then(() => undefined),
		};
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

	private displayGeneralSettings(containerEl: HTMLElement): void {
		renderGeneralSettings(this.createSectionContext(), containerEl);
	}

	private displayWordCountSettings(containerEl: HTMLElement): void {
		renderWordCountSettings(this.createSectionContext(), containerEl);
	}

	private displayCreativeSettings(containerEl: HTMLElement): void {
		renderCreativeSettings(this.createSectionContext(), containerEl);
	}

	private displayProofreadingSettings(containerEl: HTMLElement): void {
		renderProofreadingSettings(this.createSectionContext(), containerEl);
	}

	private displayImmersiveModeSettings(containerEl: HTMLElement): void {
		renderImmersiveModeSettings(this.createSectionContext(), containerEl);
	}

	private displayDataSettings(containerEl: HTMLElement): void {
		renderDataSettings(this.createSectionContext(), containerEl);
	}

	private displayTypographySettings(containerEl: HTMLElement): void {
		renderTypographySettings(this.createSectionContext(), containerEl);
	}
}
