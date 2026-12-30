import { Setting } from 'obsidian';
import type { SettingsTabContext } from './types';
import { showPluginNotice, showWarningNotice } from '../../services/PluginNoticeService';
import { t } from '../../i18n';
import { getProofreadingTypeLabel } from '../../i18n/data-keys';
import { DEFAULT_PROOFREADING_SETTINGS } from '../../constants';
import { formatIgnoredContextSnippet } from '../../utils/proofreadingHelpers';
import { applyDestructiveButtonStyle } from '../../utils/ui';

export function renderProofreadingSettings(ctx: SettingsTabContext, containerEl: HTMLElement): void {
		// 启用校对总开关
		new Setting(containerEl)
			.setName(t('setting.proofreading-enable'))
			.setDesc(t('setting.proofreading-enable-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.proofreading?.enabled ?? false)
				.onChange(async (value: boolean) => {
					if (!ctx.plugin.proofreadingManager) return;

					try {
						if (value) {
							const success = await ctx.plugin.proofreadingManager.enable();
							if (!success) {
								showWarningNotice(t('notice.proofreading-enable-failed'));
							}
						} else {
							await ctx.plugin.proofreadingManager.disable();
						}
					} catch {
						showWarningNotice(t('notice.proofreading-enable-failed'));
					} finally {
						ctx.renderActiveTabContent();
					}
				}));

		// 全库生效开关
		new Setting(containerEl)
			.setName(t('setting.proofreading-enable-global'))
			.setDesc(t('setting.proofreading-enable-global-desc'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.proofreading?.enableGlobal ?? false)
				.onChange(async (value: boolean) => {
					if (!ctx.plugin.settings.proofreading) {
						ctx.plugin.settings.proofreading = {
							...DEFAULT_PROOFREADING_SETTINGS
						};
					}
					ctx.plugin.settings.proofreading.enableGlobal = value;
					await ctx.plugin.saveSettings();
					ctx.plugin.proofreadingManager?.notifyRefresh();
				}));

		const currentDictPath = ctx.plugin.settings.proofreading?.dictionaryPath || '';

		// 词典目录路径设置
		const folderDesc = createFragment((frag) => {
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
					if (!ctx.plugin.proofreadingManager) return;

					const success = await ctx.plugin.proofreadingManager.renameDictionaryFolder(tempName);
					if (success) {
						showPluginNotice(t('notice.proofreading-rename-success'));
						ctx.renderActiveTabContent();
					} else {
						showWarningNotice(t('notice.proofreading-rename-failed'));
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
					if (!ctx.plugin.proofreadingManager) return;
					try {
						await ctx.waitForWorkspaceSave();
						await ctx.plugin.proofreadingManager.regenerateMissingTemplates();
						showPluginNotice(t('notice.proofreading-templates-regenerated'));
						ctx.renderActiveTabContent();
					} catch {
						showWarningNotice(t('notice.proofreading-regenerate-failed'));
					}
				}));

		// 标点符号检查开关
		new Setting(containerEl)
			.setName(t('setting.proofreading-enable-punctuation'))
			.addToggle(toggle => toggle
				.setValue(ctx.plugin.settings.proofreading?.enablePunctuation === true)
				.onChange(async (value: boolean) => {
					if (!ctx.plugin.settings.proofreading) {
						ctx.plugin.settings.proofreading = {
							...DEFAULT_PROOFREADING_SETTINGS
						};
					}
					ctx.plugin.settings.proofreading.enablePunctuation = value;
					await ctx.plugin.saveSettings();
				}));

		// 的/地/得检查实验开关
		const dedideDictInfo = ctx.plugin.proofreadingManager?.getDeDiDeDictInfo();
		const isDeDiDeDownloaded = dedideDictInfo?.source === 'online_cache' && (dedideDictInfo?.count ?? 0) > 0;

		new Setting(containerEl)
			.setName(t('setting.proofreading-enable-dedide'))
			.setDesc(t('setting.proofreading-enable-dedide-desc'))
			.addToggle(toggle => toggle
				.setValue(isDeDiDeDownloaded ? (ctx.plugin.settings.proofreading?.enableDeDiDe ?? false) : false)
				.setDisabled(!isDeDiDeDownloaded)
				.onChange(async (value: boolean) => {
					if (value && !isDeDiDeDownloaded) {
						toggle.setValue(false);
						showPluginNotice(t('notice.proofreading-dedide-not-downloaded'));
						return;
					}
					if (!ctx.plugin.settings.proofreading) {
						ctx.plugin.settings.proofreading = {
							...DEFAULT_PROOFREADING_SETTINGS
						};
					}
					ctx.plugin.settings.proofreading.enableDeDiDe = value;
					await ctx.plugin.saveSettings();
					if (ctx.plugin.proofreadingManager) {
						await ctx.plugin.proofreadingManager.loadDictionaries();
					}
				}));

		// 基本错词库与手动更新
		const basicDictInfo = ctx.plugin.proofreadingManager?.getBasicDictInfo();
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
					if (!ctx.plugin.proofreadingManager) return;
					btn.setDisabled(true);
					btn.setButtonText(t('setting.btn-updating-basic-dict'));

					try {
						const res = await ctx.plugin.proofreadingManager.updateBasicDictionary();
						if (res.status === 'updated') {
							showPluginNotice(t('notice.proofreading-dict-updated', {
								version: res.version || '',
								count: String(res.count ?? 0)
							}));
							if (res.isLarge) {
								showWarningNotice(t('notice.proofreading-dict-large-warn', {
									count: String(res.count ?? 0)
								}));
							}
						} else if (res.status === 'already-current') {
							showPluginNotice(t('notice.proofreading-dict-already-latest', {
								version: res.version || ''
							}));
						} else {
							if (res.failureReason === 'network_error') {
								showWarningNotice(t('notice.proofreading-dict-network-error', { error: res.errorMessage || '' }));
							} else if (res.failureReason === 'validation_error' || res.failureReason === 'corrupt_data') {
								showWarningNotice(t('notice.proofreading-dict-validation-error', { error: res.errorMessage || '' }));
							} else if (res.failureReason === 'disk_error') {
								showWarningNotice(t('notice.proofreading-dict-persist-error', { error: res.errorMessage || '' }));
							} else {
								showWarningNotice(t('notice.proofreading-dict-network-error', { error: res.errorMessage || '' }));
							}
						}
					} catch (e) {
						showWarningNotice(t('notice.proofreading-dict-network-error', { error: e instanceof Error ? e.message : String(e) }));
					} finally {
						ctx.renderActiveTabContent();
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
					if (!ctx.plugin.proofreadingManager) return;
					btn.setDisabled(true);
					btn.setButtonText(t('setting.btn-updating-basic-dict'));

					try {
						const res = await ctx.plugin.proofreadingManager.updateDeDiDeLexicon();
						if (res.status === 'updated') {
							showPluginNotice(t('notice.proofreading-dict-updated', {
								version: res.version || '',
								count: String(res.count ?? 0)
							}));
							if (res.isLarge) {
								showWarningNotice(t('notice.proofreading-dict-large-warn', {
									count: String(res.count ?? 0)
								}));
							}
						} else if (res.status === 'already-current') {
							showPluginNotice(t('notice.proofreading-dict-already-latest', {
								version: res.version || ''
							}));
						} else {
							if (res.failureReason === 'network_error') {
								showWarningNotice(t('notice.proofreading-dict-network-error', { error: res.errorMessage || '' }));
							} else if (res.failureReason === 'validation_error' || res.failureReason === 'corrupt_data') {
								showWarningNotice(t('notice.proofreading-dict-validation-error', { error: res.errorMessage || '' }));
							} else if (res.failureReason === 'disk_error') {
								showWarningNotice(t('notice.proofreading-dict-persist-error', { error: res.errorMessage || '' }));
							} else {
								showWarningNotice(t('notice.proofreading-dict-network-error', { error: res.errorMessage || '' }));
							}
						}
					} catch (e) {
						showWarningNotice(t('notice.proofreading-dict-network-error', { error: e instanceof Error ? e.message : String(e) }));
					} finally {
						ctx.renderActiveTabContent();
					}
				}));

		// 已忽略内容管理
		new Setting(containerEl).setName(t('setting.proofreading-ignored-heading')).setHeading();

		const wordsCount = ctx.plugin.proofreadingManager?.getIgnoredWordsCount() ?? 0;
		const contextsCount = ctx.plugin.proofreadingManager?.getIgnoredContextsCount() ?? 0;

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
					if (!ctx.plugin.proofreadingManager) return;
					await ctx.plugin.proofreadingManager.clearIgnored('all');
					showPluginNotice(t('notice.proofreading-ignored-cleared'));
					ctx.renderActiveTabContent();
				}));

		// 1. 已忽略词汇列表 (全局白名单)
		const wordsSetting = new Setting(containerEl)
			.setName(t('setting.proofreading-ignored-words-list'));

		if (wordsCount > 0) {
			wordsSetting.addButton(btn => btn
				.setButtonText(t('setting.btn-clear-ignored-words'))
				.onClick(async () => {
					if (!ctx.plugin.proofreadingManager) return;
					await ctx.plugin.proofreadingManager.clearIgnored('words');
					showPluginNotice(t('notice.proofreading-ignored-words-cleared'));
					ctx.renderActiveTabContent();
				}));
		}

		const ignoredWords = ctx.plugin.proofreadingManager?.getIgnoredWords() ?? [];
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
						if (!ctx.plugin.proofreadingManager) return;
						await ctx.plugin.proofreadingManager.unignoreWord(word);
						showPluginNotice(t('notice.proofreading-word-unignored', { word }));
						ctx.renderActiveTabContent();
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
			.setName(t('setting.proofreading-ignored-contexts-list'));

		if (contextsCount > 0) {
			contextsSetting.addButton(btn => btn
				.setButtonText(t('setting.btn-clear-ignored-contexts'))
				.onClick(async () => {
					if (!ctx.plugin.proofreadingManager) return;
					await ctx.plugin.proofreadingManager.clearIgnored('contexts');
					showPluginNotice(t('notice.proofreading-ignored-contexts-cleared'));
					ctx.renderActiveTabContent();
				}));
		}

		const ignoredInstances = ctx.plugin.proofreadingManager?.getIgnoredInstances() ?? [];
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
							if (!ctx.plugin.proofreadingManager) return;
							await ctx.plugin.proofreadingManager.unignoreInstance(item.fingerprint);
							showPluginNotice(t('notice.proofreading-context-unignored'));
							ctx.renderActiveTabContent();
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
