import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { TFile, TFolder, type App } from 'obsidian';
import { TimelineManager } from '../../src/services/TimelineManager';
import { ForeshadowingManager } from '../../src/services/ForeshadowingManager';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';

interface MockVaultHarness {
	app: App;
	plugin: WebNovelAssistantPlugin;
	files: Map<string, { file: TFile; content: string }>;
	folders: Map<string, TFolder>;
	frontmatterByPath: Map<string, Record<string, unknown>>;
	processCountByPath: Map<string, number>;
	addFile: (path: string, content: string) => TFile;
	renameFileDirect: (oldPath: string, newPath: string, options?: { simulateObsidianLinkUpdate?: (content: string) => string; targetLinkDocPath?: string }) => TFile;
	deleteFileDirect: (path: string) => TFile;
	emitCreate: (path: string, content: string) => TFile;
	getContent: (path: string) => string;
}

function createFolder(path: string, parent: TFolder | null = null): TFolder {
	const folder = new TFolder();
	folder.path = path;
	folder.name = path === '/' ? '' : (path.split('/').pop() || path);
	folder.parent = parent;
	folder.children = [];
	folder.isRoot = () => path === '/' || path === '';
	return folder;
}

function createMockHarness(): MockVaultHarness {
	const root = createFolder('/');
	const folders = new Map<string, TFolder>([['/', root]]);
	const files = new Map<string, { file: TFile; content: string }>();
	const frontmatterByPath = new Map<string, Record<string, unknown>>();
	const processCountByPath = new Map<string, number>();

	const listeners = new Map<string, Array<(...args: unknown[]) => void>>();

	const ensureFolder = (folderPath: string): TFolder => {
		const norm = folderPath.replace(/^\/+|\/+$/g, '');
		if (!norm) return root;
		const existing = folders.get(norm);
		if (existing) return existing;
		const parts = norm.split('/');
		let parent = root;
		let curr = '';
		for (const part of parts) {
			curr = curr ? `${curr}/${part}` : part;
			let f = folders.get(curr);
			if (!f) {
				f = createFolder(curr, parent);
				folders.set(curr, f);
				parent.children.push(f);
			}
			parent = f;
		}
		return parent;
	};

	const emit = (event: string, ...args: unknown[]) => {
		const list = listeners.get(event) || [];
		for (const fn of list) {
			fn(...args);
		}
	};

	const addFile = (path: string, content: string): TFile => {
		const norm = path.replace(/^\/+/, '');
		const slash = norm.lastIndexOf('/');
		const dir = slash >= 0 ? norm.slice(0, slash) : '';
		const name = slash >= 0 ? norm.slice(slash + 1) : norm;
		const parent = ensureFolder(dir);
		const file = new TFile();
		file.path = norm;
		file.name = name;
		file.basename = name.replace(/\.md$/i, '');
		file.extension = 'md';
		file.parent = parent;
		file.stat = { ctime: 1000, mtime: Date.now(), size: content.length };
		parent.children.push(file);
		files.set(norm, { file, content });
		return file;
	};

	const detachFromParent = (file: TFile) => {
		if (file.parent?.children) {
			file.parent.children = file.parent.children.filter(c => c !== file);
		}
	};

	const renameFileDirect = (
		oldPath: string,
		newPath: string,
		options?: { simulateObsidianLinkUpdate?: (content: string) => string; targetLinkDocPath?: string }
	): TFile => {
		const entry = files.get(oldPath);
		if (!entry) throw new Error(`File not found: ${oldPath}`);
		const { file } = entry;
		detachFromParent(file);
		files.delete(oldPath);

		const normNew = newPath.replace(/^\/+/, '');
		const slash = normNew.lastIndexOf('/');
		const dir = slash >= 0 ? normNew.slice(0, slash) : '';
		const name = slash >= 0 ? normNew.slice(slash + 1) : normNew;
		const newParent = ensureFolder(dir);

		file.path = normNew;
		file.name = name;
		file.basename = name.replace(/\.md$/i, '');
		file.parent = newParent;
		newParent.children.push(file);
		files.set(normNew, entry);

		const fm = frontmatterByPath.get(oldPath);
		if (fm) {
			frontmatterByPath.delete(oldPath);
			frontmatterByPath.set(normNew, fm);
		}

		if (options?.simulateObsidianLinkUpdate && options.targetLinkDocPath) {
			const doc = files.get(options.targetLinkDocPath);
			if (doc) {
				doc.content = options.simulateObsidianLinkUpdate(doc.content);
				doc.file.stat = { ctime: 1000, mtime: Date.now() + 1, size: doc.content.length };
			}
		}

		emit('rename', file, oldPath);
		return file;
	};

	const deleteFileDirect = (path: string): TFile => {
		const entry = files.get(path);
		if (!entry) throw new Error(`File not found: ${path}`);
		detachFromParent(entry.file);
		files.delete(path);
		frontmatterByPath.delete(path);
		emit('delete', entry.file);
		return entry.file;
	};

	const emitCreate = (path: string, content: string): TFile => {
		const file = addFile(path, content);
		emit('create', file);
		return file;
	};

	const app = {
		workspace: {
			layoutReady: true
		},
		vault: {
			on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
				const list = listeners.get(event) || [];
				list.push(cb);
				listeners.set(event, list);
				return { event, cb };
			}),
			offref: vi.fn(),
			getRoot: () => root,
			getAbstractFileByPath: vi.fn((path: string) => {
				const norm = path.replace(/^\/+|\/+$/g, '');
				if (!norm) return root;
				return files.get(norm)?.file ?? folders.get(norm) ?? null;
			}),
			read: vi.fn(async (file: TFile) => files.get(file.path)?.content ?? ''),
			cachedRead: vi.fn(async (file: TFile) => files.get(file.path)?.content ?? ''),
			process: vi.fn(async (file: TFile, fn: (data: string) => string) => {
				const rec = files.get(file.path);
				if (!rec) throw new Error(`Missing file: ${file.path}`);
				const next = fn(rec.content);
				if (next !== rec.content) {
					rec.content = next;
					rec.file.stat = { ctime: 1000, mtime: (rec.file.stat?.mtime ?? 1000) + 10, size: next.length };
					processCountByPath.set(file.path, (processCountByPath.get(file.path) ?? 0) + 1);
				}
				return next;
			}),
			create: vi.fn(async (path: string, content: string) => addFile(path, content)),
			createFolder: vi.fn(async (path: string) => ensureFolder(path))
		},
		metadataCache: {
			getFirstLinkpathDest: vi.fn((linkpath: string) => {
				const clean = linkpath.replace(/\.md$/i, '');
				const direct = files.get(`${clean}.md`);
				if (direct) return direct.file;
				for (const { file } of files.values()) {
					if (file.basename === clean) return file;
				}
				return null;
			}),
			getFileCache: vi.fn((file: TFile) => {
				const fm = frontmatterByPath.get(file.path);
				return fm ? { frontmatter: fm } : {};
			}),
			fileToLinktext: vi.fn((file: TFile) => file.path.replace(/\.md$/i, ''))
		},
		fileManager: {
			renameFile: vi.fn(),
			processFrontMatter: vi.fn(async (file: TFile, cb: (fm: Record<string, unknown>) => void) => {
				const fm = frontmatterByPath.get(file.path) || {};
				cb(fm);
				frontmatterByPath.set(file.path, fm);
			})
		}
	} as unknown as App;

	const settings = {
		workspaceFolders: [] as string[],
		loreFolderName: 'Lore',
		homepagePath: 'Home.md',
		enableStrictChapterMode: false,
		strictChapterExceptions: [] as string[],
		customSortOrder: {},
		timeline: { fileName: 'Timeline' },
		foreshadowing: { fileName: 'Foreshadowing' },
		novelInfo: { fileName: 'NovelInfo' },
		task: { fileName: 'Tasks' }
	};

	const plugin = {
		app,
		settings,
		registerEvent: vi.fn(),
		getTrackedMarkdownFiles: vi.fn(() => Array.from(files.values()).map(v => v.file)),
		getVaultMarkdownFiles: vi.fn(() => Array.from(files.values()).map(v => v.file)),
		isFileInStrictChapterException: vi.fn(() => false),
		isPluginGeneratedFile: vi.fn(() => false),
		cacheManager: {
			isEligibleForChapterList: vi.fn((f: TFile) => {
				return !['Timeline', 'Foreshadowing', 'NovelInfo', 'Tasks'].includes(f.basename);
			})
		}
	} as unknown as WebNovelAssistantPlugin;

	return {
		app,
		plugin,
		files,
		folders,
		frontmatterByPath,
		processCountByPath,
		addFile,
		renameFileDirect,
		deleteFileDirect,
		emitCreate,
		getContent: (path: string) => files.get(path)?.content ?? ''
	};
}

describe('Chapter rename & delete link sync (Timeline & Foreshadowing)', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('TimelineManager', () => {
		it('updates main entries and pending events on chapter rename when Obsidian did not update links', async () => {
			const h = createMockHarness();
			h.addFile('BookA/Ch01 Old.md', 'content');
			h.addFile('BookA/Ch02 Keep.md', 'content');
			h.addFile('BookB/Ch01 Old.md', 'other book content');
			h.addFile('BookA/Timeline.md', [
				'## Day 1',
				'',
				'- Hero arrives [[Ch01 Old]] [[Ch02 Keep]] <!-- wn-type: Main -->',
				'',
				'---',
				'',
				'<!-- wn-pending-events:start -->',
				'## Pending Events',
				'',
				'- Follow-up clue [[Ch01 Old]] <!-- wn-pending-id: pe_1 -->',
				'<!-- wn-pending-events:end -->',
				''
			].join('\n'));
			h.addFile('BookB/Timeline.md', [
				'## Day 1',
				'',
				'- Other book event [[Ch01 Old]]',
				'',
				'---',
				''
			].join('\n'));

			const tm = new TimelineManager(h.app, h.plugin);
			h.renameFileDirect('BookA/Ch01 Old.md', 'BookA/Ch01 Renamed.md');

			await vi.advanceTimersByTimeAsync(250);
			await tm.destroy();

			const bookATimeline = h.getContent('BookA/Timeline.md');
			expect(bookATimeline).toContain('[[Ch01 Renamed]]');
			expect(bookATimeline).toContain('[[Ch02 Keep]]');
			expect(bookATimeline).not.toContain('[[Ch01 Old]]');
			expect(h.frontmatterByPath.get('BookA/Ch01 Renamed.md')?.timeline).toBe('Day 1');

			// BookB timeline must remain untouched
			expect(h.getContent('BookB/Timeline.md')).toContain('[[Ch01 Old]]');
		});

		it('is idempotent when Obsidian already updated the link, and cleans stale aliases left by Obsidian', async () => {
			const h = createMockHarness();
			h.addFile('BookA/Ch01 Old.md', 'content');
			h.addFile('BookA/Timeline.md', '## Day 1\n\n- Event A [[Ch01 Old]]\n\n---\n');

			const tm = new TimelineManager(h.app, h.plugin);
			// Case 1: Obsidian already updated cleanly -> zero redundant writes
			h.renameFileDirect('BookA/Ch01 Old.md', 'BookA/Ch01 Clean.md', {
				targetLinkDocPath: 'BookA/Timeline.md',
				simulateObsidianLinkUpdate: (c) => c.replace('[[Ch01 Old]]', '[[Ch01 Clean]]')
			});
			await vi.advanceTimersByTimeAsync(250);
			expect(h.processCountByPath.get('BookA/Timeline.md') ?? 0).toBe(0);

			// Case 2: Obsidian updated path but preserved stale alias |Ch01 Clean
			h.renameFileDirect('BookA/Ch01 Clean.md', 'BookA/Ch01 Final.md', {
				targetLinkDocPath: 'BookA/Timeline.md',
				simulateObsidianLinkUpdate: (c) => c.replace('[[Ch01 Clean]]', '[[BookA/Ch01 Final|Ch01 Clean]]')
			});
			await vi.advanceTimersByTimeAsync(250);
			await tm.destroy();

			const updated = h.getContent('BookA/Timeline.md');
			expect(updated).toContain('[[Ch01 Final]]');
			expect(updated).not.toContain('|Ch01 Clean');
		});

		it('folds chained two-phase renames (A -> tmp -> B) without leaking temporary filenames', async () => {
			const h = createMockHarness();
			h.addFile('BookA/Ch01.md', 'content');
			h.addFile('BookA/Timeline.md', '## Day 1\n\n- Event A [[Ch01]]\n\n---\n');

			const tm = new TimelineManager(h.app, h.plugin);
			h.renameFileDirect('BookA/Ch01.md', 'BookA/.__wn_tmp_123.md');
			h.renameFileDirect('BookA/.__wn_tmp_123.md', 'BookA/Ch02.md');

			await vi.advanceTimersByTimeAsync(250);
			await tm.destroy();

			const updated = h.getContent('BookA/Timeline.md');
			expect(updated).toContain('[[Ch02]]');
			expect(updated).not.toContain('__wn_tmp_123');
			expect(updated).not.toContain('[[Ch01]]');
		});

		it('does not corrupt ambiguous bare links when another volume still has the old basename', async () => {
			const h = createMockHarness();
			h.addFile('BookA/Vol1/Ch01.md', 'v1');
			h.addFile('BookA/Vol2/Ch01.md', 'v2');
			h.addFile('BookA/Timeline.md', [
				'## Day 1',
				'',
				'- Explicit vol1 [[Vol1/Ch01]]',
				'- Explicit vol2 [[Vol2/Ch01]]',
				'- Ambiguous bare [[Ch01]]',
				'',
				'---',
				''
			].join('\n'));

			const tm = new TimelineManager(h.app, h.plugin);
			h.renameFileDirect('BookA/Vol1/Ch01.md', 'BookA/Vol1/Ch01 New.md');

			await vi.advanceTimersByTimeAsync(250);
			await tm.destroy();

			const updated = h.getContent('BookA/Timeline.md');
			expect(updated).toContain('- Explicit vol1 [[Ch01 New]]');
			expect(updated).toContain('- Explicit vol2 [[Vol2/Ch01]]');
			expect(updated).toContain('- Ambiguous bare [[Ch01]]');
		});

		it('removes chapter link on runtime delete while preserving the event and other chapters, and cancels if recreated quickly', async () => {
			const h = createMockHarness();
			h.addFile('BookA/Ch01.md', 'c1');
			h.addFile('BookA/Ch02.md', 'c2');
			h.addFile('BookA/Ch03.md', 'c3');
			h.addFile('BookA/Timeline.md', [
				'## Day 1',
				'',
				'- Shared event [[Ch01]] [[Ch02]] <!-- wn-type: Main -->',
				'- Recreated event [[Ch03]]',
				'',
				'---',
				'',
				'<!-- wn-pending-events:start -->',
				'## Pending Events',
				'',
				'- Pending event [[Ch01]] <!-- wn-pending-id: pe_1 -->',
				'<!-- wn-pending-events:end -->',
				''
			].join('\n'));

			const tm = new TimelineManager(h.app, h.plugin);
			h.deleteFileDirect('BookA/Ch01.md');
			// Simulate external atomic replace (delete + immediate create on Ch03)
			h.deleteFileDirect('BookA/Ch03.md');
			await vi.advanceTimersByTimeAsync(50);
			h.emitCreate('BookA/Ch03.md', 'c3 replaced');

			await vi.advanceTimersByTimeAsync(300);
			await tm.destroy();

			const updated = h.getContent('BookA/Timeline.md');
			expect(updated).toContain('Shared event [[Ch02]]');
			expect(updated).not.toContain('[[Ch01]]');
			expect(updated).toContain('Pending event');
			expect(updated).toContain('Recreated event [[Ch03]]');
		});

		it('detects and one-click prunes stale broken chapter links left by offline external deletions', async () => {
			const h = createMockHarness();
			h.addFile('BookA/Ch02 Live.md', 'live');
			h.addFile('BookA/Timeline.md', [
				'## Day 1',
				'',
				'- Event 1 [[Ch01 Deleted Offline]] [[Ch02 Live]]',
				'- Event 2 [[Vol1/Gone Chapter]]',
				'',
				'---',
				'',
				'<!-- wn-pending-events:start -->',
				'## Pending Events',
				'',
				'- Pending [[Ch99 Missing]] <!-- wn-pending-id: pe_1 -->',
				'<!-- wn-pending-events:end -->',
				''
			].join('\n'));

			const tm = new TimelineManager(h.app, h.plugin);
			const raw = h.getContent('BookA/Timeline.md');
			const report = tm.findBrokenChapterLinks(raw, 'BookA');
			expect(report.brokenLinkCount).toBe(3);
			expect(report.brokenLinks).toEqual(['Ch01 Deleted Offline', 'Vol1/Gone Chapter', 'Ch99 Missing']);

			const pruned = await tm.pruneBrokenChapterLinks('BookA');
			expect(pruned.removedLinks).toBe(3);
			expect(pruned.affectedItems).toBe(3);

			const after = h.getContent('BookA/Timeline.md');
			expect(after).toContain('Event 1 [[Ch02 Live]]');
			expect(after).toContain('- Event 2');
			expect(after).toContain('- Pending <!-- wn-pending-id: pe_1 -->');
			expect(after).not.toContain('Ch01 Deleted Offline');
			expect(after).not.toContain('Gone Chapter');
			expect(after).not.toContain('Ch99 Missing');

			await tm.destroy();
		});
	});

	describe('ForeshadowingManager', () => {
		it('updates source quotes, recovery logs, legacy heading/recovery links and stale aliases on chapter rename without touching quote body text', async () => {
			const h = createMockHarness();
			h.addFile('BookA/Ch01 Old.md', 'content');
			h.addFile('BookA/Foreshadowing.md', [
				'## Secret Key',
				'',
				'> [[Ch01 Old]] - 2026-01-01 10:00',
				'> She whispered about [[Ch01 Old]] inside the quote text.',
				'',
				'**Status**：Resolved',
				'',
				'**Resolved in**：',
				'- [Stage] [[Ch01 Old]] - 2026-01-02 10:00：clue',
				'  > Quote mentions [[Ch01 Old]] verbatim',
				'- [Final] [[BookA/Ch01 Old|Ch01 Old]] - 2026-01-03 10:00：revealed',
				'',
				'---',
				'',
				'## [[Ch01 Old]] - 2026-01-01 09:00',
				'',
				'> Legacy quote line',
				'',
				'**Description**：Legacy clue',
				'**Status**：Resolved',
				'**Recovered at**：[[Ch01 Old]] - 2026-01-04 12:00',
				'',
				'---',
				''
			].join('\n'));

			const fm = new ForeshadowingManager(h.app, h.plugin);
			h.renameFileDirect('BookA/Ch01 Old.md', 'BookA/Ch01 Renamed.md');

			await vi.advanceTimersByTimeAsync(250);
			await fm.destroy();

			const updated = h.getContent('BookA/Foreshadowing.md');
			expect(updated).toContain('> [[Ch01 Renamed]] - 2026-01-01 10:00');
			// Quote body text must NOT be altered
			expect(updated).toContain('> She whispered about [[Ch01 Old]] inside the quote text.');
			expect(updated).toContain('  > Quote mentions [[Ch01 Old]] verbatim');
			// Recovery logs & legacy fields updated cleanly without stale alias
			expect(updated).toContain('- [Stage] [[Ch01 Renamed]] - 2026-01-02 10:00：clue');
			expect(updated).toContain('- [Final] [[Ch01 Renamed]] - 2026-01-03 10:00：revealed');
			expect(updated).toContain('## [[Ch01 Renamed]] - 2026-01-01 09:00');
			expect(updated).toContain('**Recovered at**：[[Ch01 Renamed]] - 2026-01-04 12:00');
		});

		it('refreshes stale alias left by Obsidian on same-name multi-volume foreshadowing links', async () => {
			const h = createMockHarness();
			h.addFile('BookA/Vol1/Ch01.md', 'v1');
			h.addFile('BookA/Vol2/Ch01.md', 'v2');
			h.addFile('BookA/Foreshadowing.md', [
				'## Mystery',
				'',
				'> [[BookA/Vol1/Ch01|Ch01]] - 2026-01-01 10:00',
				'> Quote text',
				'',
				'**Status**：Unresolved',
				'',
				'---',
				''
			].join('\n'));

			const fm = new ForeshadowingManager(h.app, h.plugin);
			h.renameFileDirect('BookA/Vol1/Ch01.md', 'BookA/Vol1/Ch01 Dawn.md', {
				targetLinkDocPath: 'BookA/Foreshadowing.md',
				simulateObsidianLinkUpdate: (c) => c.replace('[[BookA/Vol1/Ch01|Ch01]]', '[[BookA/Vol1/Ch01 Dawn|Ch01]]')
			});

			await vi.advanceTimersByTimeAsync(250);
			await fm.destroy();

			const updated = h.getContent('BookA/Foreshadowing.md');
			expect(updated).toContain('> [[Ch01 Dawn]] - 2026-01-01 10:00');
			expect(updated).not.toContain('|Ch01]]');
		});

		it('preserves foreshadowing quotes and recovery logs when a chapter is deleted', async () => {
			const h = createMockHarness();
			h.addFile('BookA/Ch01.md', 'content');
			const original = [
				'## Important Clue',
				'',
				'> [[Ch01]] - 2026-01-01 10:00',
				'> Precious excerpt',
				'',
				'**Status**：Unresolved',
				'',
				'---',
				''
			].join('\n');
			h.addFile('BookA/Foreshadowing.md', original);

			const fm = new ForeshadowingManager(h.app, h.plugin);
			h.deleteFileDirect('BookA/Ch01.md');

			await vi.advanceTimersByTimeAsync(300);
			await fm.destroy();

			expect(h.getContent('BookA/Foreshadowing.md')).toBe(original);
		});
	});
});
