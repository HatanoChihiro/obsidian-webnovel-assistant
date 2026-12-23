import { Logger } from '../utils/Logger';
import type { MarkdownView, App, WorkspaceLeaf } from 'obsidian';
import { TFile, normalizePath, TFolder, Vault } from 'obsidian';
import type { WebNovelAssistantPlugin } from '../types/plugin';
import type { NovelMetadata, NovelFolderInfo } from '../types/homepage';
import { NOVEL_INFO_LABEL_MAP, NOVEL_STATUS_MAP, getNovelInfoLabel, getNovelStatusText, getDefaultFileName, getDefaultFileNameCandidates } from '../i18n/data-keys';
import { t } from '../i18n';
import type { HomepageRenderChild } from '../ui/components/HomepageRenderer';

interface LeafViewModeState {
	mode: 'source' | 'preview';
	source: boolean;
}

const DEFAULT_NOVEL_META: NovelMetadata = {
	name: '',
	series: '',
	status: 'ongoing',
	synopsis: '',
	protagonist: '',
	wordGoal: 0,
	genre: '',
	startDate: '',
	endDate: '',
};

// Use NOVEL_INFO_LABEL_MAP from data-keys.ts for bidirectional parsing
// (supports both Chinese and English labels in markdown files)

export class HomepageManager {
	private app: App;
	private plugin: WebNovelAssistantPlugin;
	private readonly renderChildren = new Map<HTMLElement, HomepageRenderChild>();
	private metadataCache = new Map<string, NovelMetadata>();
	private activeRefreshPromise: Promise<void> | null = null;
	private pendingMembershipFolders = new Set<string>();
	private refreshAllMembershipPending = false;
	private pendingCallbacks: Array<{ resolve: () => void; reject: (err: unknown) => void }> = [];

	constructor(app: App, plugin: WebNovelAssistantPlugin) {
		this.app = app;
		this.plugin = plugin;
		if (typeof this.plugin?.registerEvent === 'function' && typeof this.app?.vault?.on === 'function') {
			this.setupVaultEvents();
		}
	}

	public refreshSeriesMembership(folders?: string | string[]): Promise<void> {
		if (!folders) {
			this.refreshAllMembershipPending = true;
		} else {
			const list = Array.isArray(folders) ? folders : [folders];
			for (const f of list) {
				const norm = (!f || f === '/') ? '/' : f.replace(/^\/+|\/+$/g, '');
				this.pendingMembershipFolders.add(norm);
			}
		}

		return new Promise<void>((resolve, reject) => {
			this.pendingCallbacks.push({ resolve, reject });
			this.scheduleMembershipRefresh();
		});
	}

	private scheduleMembershipRefresh(): void {
		if (this.activeRefreshPromise) {
			return;
		}

		this.activeRefreshPromise = (async () => {
			await Promise.resolve();
			while (this.pendingCallbacks.length > 0) {
				const refreshAll = this.refreshAllMembershipPending;
				const targets = refreshAll ? null : Array.from(this.pendingMembershipFolders);
				const callbacks = this.pendingCallbacks;
				this.refreshAllMembershipPending = false;
				this.pendingMembershipFolders.clear();
				this.pendingCallbacks = [];

				try {
					await this.processPendingMembershipRefresh(refreshAll, targets);
					for (const cb of callbacks) {
						cb.resolve();
					}
				} catch (err) {
					for (const cb of callbacks) {
						cb.reject(err);
					}
				}
			}
		})().finally(() => {
			this.activeRefreshPromise = null;
			if (this.pendingCallbacks.length > 0) {
				this.scheduleMembershipRefresh();
			}
		});
	}

	private async processPendingMembershipRefresh(refreshAll: boolean, targets: string[] | null): Promise<void> {
		if (refreshAll) {
			this.invalidateMetadataCache();
		} else if (targets) {
			for (const folder of targets) {
				this.invalidateMetadataCache(folder);
			}
		}

		let changed = false;
		if (this.plugin.characterManager) {
			changed = await this.plugin.characterManager.refreshSeriesMembership(targets ?? undefined);
		}

		if (changed) {
			await this.refreshHomepage();
			await this.refreshHomepageViews();
		}
	}

	private setupVaultEvents(): void {
		this.plugin.registerEvent(this.app.vault.on('create', (file) => {
			if (file instanceof TFile && file.extension === 'md' && this.isNovelInfoFile(file)) {
				const folderPath = file.parent?.path ?? this.getFolderPathForFile(file.path);
				this.invalidateMetadataCache(folderPath);
				this.refreshSeriesMembership(folderPath).catch((e) => {
					Logger.error('[HomepageManager] 刷新系列从属失败:', e);
				});
			}
		}));

		this.plugin.registerEvent(this.app.vault.on('modify', (file) => {
			if (file instanceof TFile && file.extension === 'md' && this.isNovelInfoFile(file)) {
				const folderPath = file.parent?.path ?? this.getFolderPathForFile(file.path);
				this.invalidateMetadataCache(folderPath);
				this.refreshSeriesMembership(folderPath).catch((e) => {
					Logger.error('[HomepageManager] 刷新系列从属失败:', e);
				});
			}
		}));

		this.plugin.registerEvent(this.app.vault.on('delete', (file) => {
			if (file instanceof TFile && (this.isNovelInfoFile(file) || this.isNovelInfoPath(file.path))) {
				const folderPath = file.parent?.path ?? this.getFolderPathForFile(file.path);
				this.invalidateMetadataCache(folderPath);
				this.refreshSeriesMembership(folderPath).catch((e) => {
					Logger.error('[HomepageManager] 刷新系列从属失败:', e);
				});
			} else if (file instanceof TFolder) {
				if (!this.isFolderInWorkspaceScope(file.path)) return;
				this.invalidateMetadataCache();
				this.refreshSeriesMembership().catch((e) => {
					Logger.error('[HomepageManager] 刷新系列从属失败:', e);
				});
			}
		}));

		this.plugin.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
			if (file instanceof TFile) {
				const wasInfo = this.isNovelInfoPath(oldPath);
				const isInfo = this.isNovelInfoFile(file) || this.isNovelInfoPath(file.path);
				if (wasInfo || isInfo) {
					const oldFolder = this.getFolderPathForFile(oldPath);
					const newFolder = file.parent?.path ?? this.getFolderPathForFile(file.path);
					const folders = oldFolder === newFolder ? [newFolder] : [oldFolder, newFolder];
					for (const folder of folders) {
						this.invalidateMetadataCache(folder);
					}
					this.refreshSeriesMembership(folders).catch((e) => {
						Logger.error('[HomepageManager] 刷新系列从属失败:', e);
					});
				}
			} else if (file instanceof TFolder) {
				if (!this.isFolderInWorkspaceScope(file.path) && !this.isFolderInWorkspaceScope(oldPath)) return;
				this.invalidateMetadataCache();
				this.refreshSeriesMembership().catch((e) => {
					Logger.error('[HomepageManager] 刷新系列从属失败:', e);
				});
			}
		}));
	}

	private isFolderInWorkspaceScope(folderPath: string): boolean {
		const workspaceFolders = this.plugin.settings?.workspaceFolders;
		if (!workspaceFolders || workspaceFolders.length === 0) {
			return true;
		}
		const normalized = folderPath.replace(/^\/+|\/+$/g, '');
		return workspaceFolders.some(ws => {
			const normWs = ws.replace(/^\/+|\/+$/g, '');
			if (!normWs) return true;
			return normalized === normWs
				|| normalized.startsWith(`${normWs}/`)
				|| normWs.startsWith(`${normalized}/`);
		});
	}

	private isNovelInfoPath(path: string): boolean {
		if (!path.endsWith('.md')) return false;
		const name = path.split('/').pop() || path;
		const basename = name.replace(/\.md$/, '');
		const candidates = getDefaultFileNameCandidates('novelInfoFileName');
		candidates.push(this.getNovelInfoFileName());
		return candidates.includes(basename);
	}

	private getFolderPathForFile(path: string): string {
		const lastSlash = path.lastIndexOf('/');
		return lastSlash !== -1 ? path.substring(0, lastSlash) : '';
	}

	isNovelInfoFile(file: TFile): boolean {
		if (file.extension !== 'md') return false;
		const candidates = getDefaultFileNameCandidates('novelInfoFileName');
		candidates.push(this.getNovelInfoFileName());
		const basename = file.basename || file.name?.replace(/\.md$/, '') || '';
		return candidates.includes(basename);
	}

	invalidateMetadataCache(folderPath?: string): void {
		if (folderPath) {
			const normalized = (!folderPath || folderPath === '/') ? '' : folderPath.replace(/^\/+|\/+$/g, '');
			if (!normalized) {
				this.metadataCache.clear();
				return;
			}
			this.metadataCache.delete(normalized);
			const prefix = `${normalized}/`;
			for (const key of this.metadataCache.keys()) {
				if (key.startsWith(prefix)) {
					this.metadataCache.delete(key);
				}
			}
		} else {
			this.metadataCache.clear();
		}
	}

	getHomepageFilePath(): string {
		let basename = `${t('common.default-homepage-name')}.md`;
		
		// 如果用户自定义了路径或文件名，提取其文件名部分
		if (this.plugin.settings.homepagePath) {
			basename = this.plugin.settings.homepagePath.split('/').pop() || basename;
		}

		// 永远动态放在当前第一个工作区文件夹下，抛弃旧的硬编码目录
		const folders = this.plugin.settings.workspaceFolders;
		if (folders && folders.length > 0) {
			const first = folders[0].replace(/^\/+|\/+$/g, '');
			if (first) return normalizePath(`${first}/${basename}`);
		}
		
		return basename;
	}

	getHomepageFile(): TFile | null {
		const path = this.getHomepageFilePath();
		const file = this.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile ? file : null;
	}

	getNovelInfoFileName(): string {
		return this.plugin.settings.novelInfo?.fileName || getDefaultFileName('novelInfoFileName');
	}

	private async syncHomepageFileContent(file: TFile): Promise<void> {
		const newContent = this.generateHomepageContent();
		if (typeof this.app.vault.cachedRead === 'function') {
			const currentContent = await this.app.vault.cachedRead(file);
			if (currentContent === newContent) {
				return;
			}
		}
		await this.app.vault.process(file, (oldContent) => {
			return oldContent !== newContent ? newContent : oldContent;
		});
	}

	async ensureHomepageExists(): Promise<TFile> {
		const existing = this.getHomepageFile();
		if (existing) {
			await this.syncHomepageFileContent(existing);
			return existing;
		}

		try {
			const filePath = this.getHomepageFilePath();
			const dir = filePath.substring(0, filePath.lastIndexOf('/'));
			if (dir) {
				try { await this.app.vault.createFolder(dir); } catch { /* folder already exists */ } 
			}
			const content = this.generateHomepageContent();
			const file = await this.app.vault.create(filePath, content);
			return file;
		} catch (e) {
			const existing = this.getHomepageFile();
			if (existing) {
				await this.syncHomepageFileContent(existing);
				return existing;
			}
			throw e;
		}
	}

	async refreshHomepage(): Promise<void> {
		const file = this.getHomepageFile();
		if (!file) return;
		await this.syncHomepageFileContent(file);
	}

	generateHomepageContent(): string {
		return [
			'---',
			'homepage: true',
			'cssclasses: webnovel-homepage',
			'---',
			'',
			'```webnovel-homepage',
			'```',
			'',
		].join('\n');
	}

	getNovelFolders(candidateFolders?: Iterable<TFolder>): NovelFolderInfo[] {
		const folders: NovelFolderInfo[] = [];
		const seenPaths = new Set<string>();
		const workspaceFolders = this.plugin.settings.workspaceFolders;

		const checkAndAddFolder = (folder: TFolder) => {
			if (folder.isRoot()) return;
			const name = folder.name;
			// 排除以 _ 或 . 开头的辅助文件夹
			if (name.startsWith('_') || name.startsWith('.')) return;
			if (seenPaths.has(folder.path)) return;

			// 仅加载包含作品信息文件的目录（支持多语言文件名查找）
			if (this.findNovelInfoFile(folder.path)) {
				seenPaths.add(folder.path);
				folders.push({
					folderPath: folder.path,
					folderName: name,
					metadata: null,
					wordCount: this.plugin.cacheManager?.getFolderWordCount(folder.path) || 0,
				});
			}
		};

		if (candidateFolders) {
			for (const folder of candidateFolders) {
				checkAndAddFolder(folder);
			}
			return folders;
		}

		if (workspaceFolders && workspaceFolders.length > 0) {
			for (const folderPath of workspaceFolders) {
				const normalized = folderPath.replace(/^\/+|\/+$/g, '');
				const abstractFile = normalized ? this.app.vault.getAbstractFileByPath(normalized) : this.app.vault.getRoot();
				if (abstractFile instanceof TFolder) {
					checkAndAddFolder(abstractFile);
					Vault.recurseChildren(abstractFile, (child) => {
						if (child instanceof TFolder) {
							checkAndAddFolder(child);
						}
					});
				}
			}
		} else {
			const root = this.app.vault.getRoot();
			Vault.recurseChildren(root, (child) => {
				if (child instanceof TFolder) {
					checkAndAddFolder(child);
				}
			});
		}

		return folders;
	}

	findNovelInfoFile(folderPath: string): TFile | null {
		// 按优先级尝试：当前设置值 → 当前语言默认值 → 其他语言默认值
		const candidates = new Set<string>();
		const primary = this.getNovelInfoFileName();
		candidates.add(primary);
		for (const name of getDefaultFileNameCandidates('novelInfoFileName')) {
			candidates.add(name);
		}
		for (const fileName of candidates) {
			const filePath = folderPath ? normalizePath(`${folderPath}/${fileName}.md`) : `${fileName}.md`;
			const file = this.app.vault.getAbstractFileByPath(filePath);
			if (file instanceof TFile) return file;
		}
		return null;
	}

	isRecognizedNovelFolder(folder: TFolder | string): boolean {
		const folderObj = typeof folder === 'string'
			? this.app.vault.getAbstractFileByPath(folder.replace(/^\/+|\/+$/g, ''))
			: folder;

		if (!(folderObj instanceof TFolder) || folderObj.isRoot()) {
			return false;
		}

		if (folderObj.name.startsWith('_') || folderObj.name.startsWith('.')) {
			return false;
		}

		const workspaceFolders = this.plugin.settings.workspaceFolders;
		if (workspaceFolders && workspaceFolders.length > 0) {
			const normalized = folderObj.path.replace(/^\/+|\/+$/g, '');
			const inScope = workspaceFolders.some(ws => {
				const normWs = ws.replace(/^\/+|\/+$/g, '');
				return !normWs || normalized === normWs || normalized.startsWith(normWs + '/');
			});
			if (!inScope) {
				return false;
			}
		}

		return !!this.findNovelInfoFile(folderObj.path);
	}

	async getNovelMetadata(folderPath: string): Promise<NovelMetadata | null> {
		const normalized = folderPath.replace(/^\/+|\/+$/g, '');
		const cached = this.metadataCache.get(normalized);
		if (cached) return cached;

		const infoFile = this.findNovelInfoFile(folderPath);
		if (!infoFile) return null;

		const content = await this.app.vault.cachedRead(infoFile);
		const meta = this.parseNovelInfoContent(content, folderPath);
		this.metadataCache.set(normalized, meta);
		return meta;
	}

	// 解析 **label**：value Markdown 格式
	parseNovelInfoContent(content: string, folderPath?: string): NovelMetadata {
		const meta: NovelMetadata = {
			...DEFAULT_NOVEL_META,
			name: folderPath ? folderPath.split('/').pop() || folderPath : '',
		};

		const lines = content.split(/\r?\n/);
		for (const line of lines) {
			const match = line.match(/\*\*(.+?)\*\*[：:]\s*(.*)/);
			if (!match) continue;
			const label = match[1];
			const value = match[2].trim();
			const key = NOVEL_INFO_LABEL_MAP[label];
			if (!key) continue;

			switch (key) {
				case 'status': {
					const mapped = NOVEL_STATUS_MAP[value];
					meta.status = mapped ? mapped as NovelMetadata['status'] : 'ongoing';
					break;
				}
				case 'wordGoal': meta.wordGoal = parseInt(value) || 0; break;
				case 'series': meta.series = value; break;
				default: (meta as unknown as Record<string, unknown>)[key] = value; break;
			}
		}

		return meta;
	}

	async createNovelInfoFile(folderPath: string, overrides?: Partial<NovelMetadata>): Promise<TFile> {
		const folder = this.app.vault.getAbstractFileByPath(folderPath);
		if (!(folder instanceof TFolder)) {
			await this.app.vault.createFolder(folderPath);
		}

		// 检查是否已有作品信息文件（多语言查找）
		const existing = this.findNovelInfoFile(folderPath);
		if (existing) {
			// 如果找到的文件名与当前设置不一致，自动重命名
			const expectedName = this.getNovelInfoFileName();
			if (existing.name !== expectedName + '.md') {
				const newPath = normalizePath(folderPath + '/' + expectedName + '.md');
				try {
					await this.app.fileManager.renameFile(existing, newPath);
				} catch (e) {
					Logger.warn('[HomepageManager] 重命名作品信息文件失败:', e);
				}
			}
			const found = this.app.vault.getAbstractFileByPath(normalizePath(folderPath + '/' + expectedName + '.md'));
				return found instanceof TFile ? found : existing;
		}

		// 新建时优先使用用户设置，fallback 到当前语言的默认文件名
		const fileName = this.getNovelInfoFileName();
		const filePath = normalizePath(`${folderPath}/${fileName}.md`);

		const today = new Date().toISOString().slice(0, 10);
		const folderName = folderPath.split('/').pop() || folderPath;
		const meta = { ...DEFAULT_NOVEL_META, name: folderName, startDate: today, ...overrides };

		const lines = [
			`**${getNovelInfoLabel('series')}**：${meta.series || ''}`,
			`**${getNovelInfoLabel('status')}**：${getNovelStatusText(meta.status)}`,
			`**${getNovelInfoLabel('synopsis')}**：${meta.synopsis}`,
			`**${getNovelInfoLabel('protagonist')}**：${meta.protagonist}`,
			`**${getNovelInfoLabel('genre')}**：${meta.genre}`,
			`**${getNovelInfoLabel('wordGoal')}**：${meta.wordGoal || ''}`,
			`**${getNovelInfoLabel('startDate')}**：${meta.startDate}`,
			`**${getNovelInfoLabel('endDate')}**：${meta.endDate || ''}`,
			'',
		];
		const file = await this.app.vault.create(filePath, lines.join('\n'));
		this.invalidateMetadataCache(folderPath);
		return file;
	}

	applySeriesToContent(content: string, series: string): string {
		const trimmedSeries = series.trim();
		const newline = content.includes('\r\n') ? '\r\n' : '\n';
		const lines = content.split(/\r?\n/);
		let seriesLineIndex = -1;
		let seriesIndent = '';
		let seriesLabel = getNovelInfoLabel('series');
		let seriesSep = '：';

		for (let i = 0; i < lines.length; i++) {
			const match = lines[i].match(/^(\s*)\*\*(.+?)\*\*([：:])\s*(.*)/);
			if (!match) continue;
			const key = NOVEL_INFO_LABEL_MAP[match[2]];
			if (key === 'series') {
				seriesLineIndex = i;
				seriesIndent = match[1];
				seriesLabel = match[2];
				seriesSep = match[3];
				break;
			}
		}

		if (seriesLineIndex !== -1) {
			if (trimmedSeries) {
				lines[seriesLineIndex] = `${seriesIndent}**${seriesLabel}**${seriesSep}${seriesSep === ':' ? ' ' : ''}${trimmedSeries}`;
			} else {
				lines[seriesLineIndex] = `${seriesIndent}**${seriesLabel}**${seriesSep}`;
			}
			return lines.join(newline);
		}

		if (!trimmedSeries) {
			return content;
		}

		let insertIndex = -1;
		let insertIndent = '';
		for (let i = 0; i < lines.length; i++) {
			const match = lines[i].match(/^(\s*)\*\*(.+?)\*\*([：:])/);
			if (match && NOVEL_INFO_LABEL_MAP[match[2]]) {
				insertIndex = i;
				insertIndent = match[1];
				break;
			}
		}

		const newLine = `${insertIndent}**${getNovelInfoLabel('series')}**：${trimmedSeries}`;
		if (insertIndex !== -1) {
			lines.splice(insertIndex, 0, newLine);
		} else {
			lines.unshift(newLine);
		}
		return lines.join(newline);
	}

	async getAllSeries(): Promise<string[]> {
		const folders = this.getNovelFolders();
		const seriesSet = new Set<string>();
		for (const folder of folders) {
			const meta = await this.getNovelMetadata(folder.folderPath);
			const s = meta?.series?.trim();
			if (s) {
				seriesSet.add(s);
			}
		}
		return Array.from(seriesSet).sort();
	}

	async getSeriesNovels(seriesName: string): Promise<NovelFolderInfo[]> {
		const targetSeries = seriesName.trim();
		if (!targetSeries) return [];

		const folders = this.getNovelFolders();
		const result: NovelFolderInfo[] = [];
		for (const folder of folders) {
			const meta = await this.getNovelMetadata(folder.folderPath);
			if (meta?.series?.trim() === targetSeries) {
				result.push({
					...folder,
					metadata: meta
				});
			}
		}
		return result;
	}

	async getNovelSeries(folderPath: string): Promise<string> {
		const meta = await this.getNovelMetadata(folderPath);
		return meta?.series?.trim() || '';
	}

	async updateNovelSeries(folderPath: string, seriesName: string): Promise<void> {
		const infoFile = this.findNovelInfoFile(folderPath);
		if (!infoFile) return;

		const trimmed = seriesName.trim();
		await this.app.vault.process(infoFile, (content) => {
			return this.applySeriesToContent(content, trimmed);
		});

		await this.refreshSeriesMembership(folderPath);
	}

	async ensureNovelInfoFiles(): Promise<void> {
		const folders = this.plugin.settings.workspaceFolders;

		if (folders && folders.length > 0) {
			for (const folderPath of folders) {
				const normalized = folderPath.replace(/^\/+|\/+$/g, '');
				const abstractFile = this.app.vault.getAbstractFileByPath(normalized);
				if (!(abstractFile instanceof TFolder)) continue;
				for (const child of abstractFile.children) {
					if (!(child instanceof TFolder)) continue;
					if (child.name.startsWith('_') || child.name.startsWith('.')) continue;
					const infoFile = this.findNovelInfoFile(child.path);
					if (!infoFile) {
						await this.createNovelInfoFile(child.path);
					}
				}
			}
		} else {
			const root = this.app.vault.getRoot();
			for (const child of root.children) {
				if (!(child instanceof TFolder)) continue;
				if (child.name.startsWith('_') || child.name.startsWith('.')) continue;
				const infoFile = this.findNovelInfoFile(child.path);
				if (!infoFile) {
					await this.createNovelInfoFile(child.path);
				}
			}
		}
	}

	async createNewNovel(novelName: string, overrides?: Partial<NovelMetadata>): Promise<{ folderPath: string; infoFile: TFile }> {
		// 新作品默认建立在第一个 workspaceFolder 下面
		const workspaceFolders = this.plugin.settings.workspaceFolders;
		const parentFolder = workspaceFolders && workspaceFolders.length > 0
			? workspaceFolders[0].replace(/^\/+|\/+$/g, '')
			: '';
		const folderPath = parentFolder ? normalizePath(`${parentFolder}/${novelName}`) : novelName;

		const infoFile = await this.createNovelInfoFile(folderPath, { name: novelName, ...overrides });

		if (this.plugin.writingJourneyService) {
			await this.plugin.writingJourneyService.recordWorkCreated(folderPath, novelName);
		}

		await this.refreshHomepage();

		return { folderPath, infoFile };
	}

		async deleteHomepage(): Promise<void> {
		const file = this.getHomepageFile();
		if (file) {
			await this.app.fileManager.trashFile(file);
		}
	}

	async renameHomepageFile(oldPath: string, newPath: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(oldPath);
		if (file instanceof TFile) {
			const dir = newPath.substring(0, newPath.lastIndexOf('/'));
			if (dir) {
				try { await this.app.vault.createFolder(dir); } catch { /* folder already exists */ }
			}
			await this.app.fileManager.renameFile(file, newPath);
		} else {
			Logger.warn(`[HomepageManager] 找不到旧主页文件: ${oldPath}，将仅更新设置。`);
		}
	}

	registerRenderChild(child: HomepageRenderChild): void {
		this.renderChildren.get(child.containerEl)?.dispose();
		this.renderChildren.set(child.containerEl, child);
	}

	unregisterRenderChild(child: HomepageRenderChild): void {
		if (this.renderChildren.get(child.containerEl) === child) this.renderChildren.delete(child.containerEl);
	}

	async refreshHomepageViews(): Promise<void> {
		if (this.plugin.isUnloading) return;
		const homepagePath = this.getHomepageFilePath();
		const renders: Promise<void>[] = [];
		this.app.workspace.iterateAllLeaves(leaf => {
			const view = leaf.view;
			if (view?.getViewType() !== 'markdown') return;
			const mdView = view as MarkdownView;
			if (mdView.file?.path !== homepagePath || !mdView.previewMode) return;
			const roots = mdView.containerEl.querySelectorAll<HTMLElement>('.webnovel-homepage-root');
			const children = Array.from(roots, root => this.renderChildren.get(root));
			if (children.length === 0 || children.some(child => !child)) {
				mdView.previewMode.rerender(true);
				return;
			}
			for (const child of children) {
				if (!child) continue;
				renders.push(child.render().catch(error => {
					Logger.error('[HomepageManager] renderHomepage failed:', error);
					if (!this.plugin.isUnloading && this.renderChildren.get(child.containerEl) === child && mdView.file?.path === homepagePath) {
						mdView.previewMode.rerender(true);
					}
				}));
			}
		});
		await Promise.all(renders);
	}

	private _homeLeaves = new WeakSet<WorkspaceLeaf>();
	private _leafPrevModes = new WeakMap<WorkspaceLeaf, LeafViewModeState>();
	private _leafLastNonHomeModes = new WeakMap<WorkspaceLeaf, LeafViewModeState>();
	private _fileLastModes = new Map<string, LeafViewModeState>();
	private _homepageTimer: number | null = null;
	private _pendingHomepageRefresh = false;

	private getDefaultViewMode(): LeafViewModeState {
		const getConfig = typeof this.app.vault.getConfig === 'function'
			? (key: string) => this.app.vault.getConfig(key)
			: null;
		const mode: 'source' | 'preview' = getConfig?.('defaultViewMode') === 'preview' ? 'preview' : 'source';
		const source = mode === 'source' ? getConfig?.('livePreview') === false : false;
		return { mode, source };
	}

	public handleViewMode(trigger: 'file-open' | 'active-leaf-change' | 'layout-change' = 'active-leaf-change'): void {
		if (this.plugin.isUnloading || !this.plugin.settings.enableHomepage) return;
		const homepagePath = this.getHomepageFilePath();
		if (!homepagePath) return;

		if (trigger === 'active-leaf-change' || trigger === 'file-open') {
			this._pendingHomepageRefresh = true;
		}
		if (this._homepageTimer !== null) {
			window.clearTimeout(this._homepageTimer);
		}
		this._homepageTimer = window.setTimeout(() => {
			this._homepageTimer = null;
			const shouldRefresh = this._pendingHomepageRefresh;
			this._pendingHomepageRefresh = false;
			this.enforceViewMode(homepagePath, shouldRefresh);
		}, 60);
	}

	private enforceViewMode(homepagePath: string, shouldRefresh: boolean): void {
		if (this.plugin.isUnloading || !this.plugin.settings.enableHomepage) return;

		let hasVisibleHomepage = false;
		let enteredHomepage = false;

		this.app.workspace.iterateAllLeaves(leaf => {
			const view = leaf.view;
			if (view?.getViewType?.() !== 'markdown') {
				if (this._homeLeaves.has(leaf)) {
					this._homeLeaves.delete(leaf);
					this._leafPrevModes.delete(leaf);
					const leafContent = view?.containerEl?.closest?.('.workspace-leaf-content') || view?.containerEl;
					leafContent?.classList?.remove('is-webnovel-homepage');
				}
				return;
			}

			const mdView = view as MarkdownView;
			const filePath = mdView.file?.path;
			if (!filePath) return;

			const viewState = typeof leaf.getViewState === 'function' ? leaf.getViewState() : null;
			const state = viewState?.state;
			if (!viewState || !state) return;
			const rawMode = state.mode;
			if (rawMode !== 'source' && rawMode !== 'preview') return;

			const curMode: LeafViewModeState = { mode: rawMode, source: Boolean(state.source) };
			const leafContent = mdView.containerEl?.closest?.('.workspace-leaf-content') || mdView.containerEl;

			if (filePath === homepagePath) {
				hasVisibleHomepage = true;
				leafContent?.classList?.add('is-webnovel-homepage');

				if (!this._homeLeaves.has(leaf)) {
					enteredHomepage = true;
					if (curMode.mode !== 'preview') {
						this._leafPrevModes.set(leaf, curMode);
					} else {
						const lastNonHome = this._leafLastNonHomeModes.get(leaf);
						if (lastNonHome && lastNonHome.mode !== 'preview') {
							this._leafPrevModes.set(leaf, lastNonHome);
						}
					}
					this._homeLeaves.add(leaf);
				}

				if (curMode.mode !== 'preview') {
					const nextState: Record<string, unknown> = { ...state, mode: 'preview' };
					delete nextState.source;
					void leaf.setViewState({ ...viewState, state: nextState });
				}
			} else if (this._homeLeaves.has(leaf)) {
				leafContent?.classList?.remove('is-webnovel-homepage');
				this._homeLeaves.delete(leaf);

				const target = this._fileLastModes.get(filePath)
					?? this._leafPrevModes.get(leaf)
					?? this.getDefaultViewMode();
				this._leafPrevModes.delete(leaf);

				const needRestore = curMode.mode !== target.mode
					|| (target.mode === 'source' && curMode.source !== target.source);
				if (needRestore) {
					const nextState: Record<string, unknown> = { ...state, mode: target.mode };
					if (target.mode === 'source') {
						nextState.source = target.source;
					} else {
						delete nextState.source;
					}
					void leaf.setViewState({ ...viewState, state: nextState });
				}

				this._leafLastNonHomeModes.set(leaf, target);
				this._fileLastModes.set(filePath, target);
			} else {
				leafContent?.classList?.remove('is-webnovel-homepage');
				this._leafLastNonHomeModes.set(leaf, curMode);
				this._fileLastModes.set(filePath, curMode);
			}
		});

		if (hasVisibleHomepage && (enteredHomepage || shouldRefresh)) {
			void this.refreshHomepageViews();
		}
	}

	public cleanup(): void {
		for (const child of this.renderChildren.values()) child.dispose();
		this.renderChildren.clear();
		if (this._homepageTimer !== null) {
			window.clearTimeout(this._homepageTimer);
			this._homepageTimer = null;
		}
		this._pendingHomepageRefresh = false;
		this._homeLeaves = new WeakSet();
		this._leafPrevModes = new WeakMap();
		this._leafLastNonHomeModes = new WeakMap();
		this._fileLastModes.clear();
	}

	/**
	 * 更新指定章节文件的目标字数 FrontMatter (`word-goal`)
	 */
	async setChapterWordGoal(file: TFile, goal: number): Promise<void> {
		await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
			const fm = frontmatter as Record<string, unknown>;
			if (isNaN(goal) || goal <= 0) {
				delete fm['word-goal'];
			} else {
				fm['word-goal'] = goal;
			}
		});
	}
}
