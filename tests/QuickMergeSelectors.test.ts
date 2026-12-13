import { describe, it, expect, vi } from 'vitest';
import type { App, TFile } from 'obsidian';
import moment from 'moment';
import { MockElement } from './mocks/MockElement';
import { createMockDom } from './mocks/dom';
import { TimelineFormComponent, TimelineChapterSuggestModal, type TimelineFormContext } from '../src/ui/components/TimelineFormComponent';
import { TimelineAddModal } from '../src/ui/TimelineAddModal';
import { ForeshadowingInputModal, ForeshadowingRecoveryModal, type ForeshadowingInputModalPlugin, type ForeshadowingRecoveryModalPlugin } from '../src/ui/ForeshadowingModal';
import { ForeshadowingStatus, type ParsedForeshadowingEntry } from '../src/types/foreshadowing';
import { SearchableSelect } from '../src/ui/components/SearchableSelect';
import { SingleSelectDropdown } from '../src/ui/components/SingleSelectDropdown';
import { MultiSelectDropdownPopover } from '../src/ui/components/MultiSelectDropdown';
import { HistoryStatsModal, type HistoryStatsModalPlugin } from '../src/ui/HistoryModal';

function openSearchableOptions(wrapper: MockElement): MockElement[] {
	const input = wrapper.querySelector('.wn-searchable-select-input')!;
	input.dispatchEvent('focus');
	return wrapper.querySelectorAll('.wn-searchable-select-option');
}

function selectSearchableOption(wrapper: MockElement, value: string): void {
	const options = openSearchableOptions(wrapper);
	const target = options.find(opt => opt.getAttribute('data-option-value') === value);
	expect(target).toBeDefined();
	target!.click();
}

describe('QuickMergeSelectors', () => {
		describe('TimelineFormComponent existing node selector', () => {
		it('stores the selected type on child events inside a same-name node', () => {
			const container = new MockElement('container');
			const onSubmit = vi.fn();
			new TimelineFormComponent({
				container: container as unknown as HTMLElement,
				app: { vault: { getAbstractFileByPath: () => null } } as unknown as App,
				context: { settings: { timeline: { defaultTypes: ['主线', '支线'] } }, getVaultMarkdownFiles: () => [] } as unknown as TimelineFormContext,
				folderPath: 'Book 1', initialEntry: { time: '同名节点', description: '子事件' },
				typeOptions: ['主线', '支线'], existingNodes: ['同名节点'], onCancel: vi.fn(), onSubmit
			}).render();
			const typeSelect = container.querySelector('.wn-timeline-event-type-select');
			expect(typeSelect).not.toBeNull();
			typeSelect!.value = '支线';
			const save = container.querySelector('.mod-cta');
			save?.onclick?.();
			expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ time: '同名节点', type: '支线' }));
			expect(onSubmit.mock.calls[0][0].items[0].type).toBe('支线');
		});

		it('uses searchable chapter picker button instead of native select and submits chosen chapter', () => {
			const container = new MockElement('container');
			const onSubmit = vi.fn();
			const openSpy = vi.spyOn(TimelineChapterSuggestModal.prototype, 'open').mockImplementation(function (this: TimelineChapterSuggestModal) {
				const items = this.getItems();
				const target = items.find(opt => opt.value === '第一章');
				if (target) this.onChooseItem(target);
			});
			try {
				new TimelineFormComponent({
					container: container as unknown as HTMLElement,
					app: { vault: { getAbstractFileByPath: () => null } } as unknown as App,
					context: {
						settings: { timeline: { defaultTypes: ['主线'] } },
						isPluginGeneratedFile: () => false,
						getVaultMarkdownFiles: () => [{ path: 'Book 1/第一章.md', basename: '第一章', name: '第一章.md', extension: 'md' }]
					} as unknown as TimelineFormContext,
					folderPath: 'Book 1',
					initialEntry: { time: '第一天', description: '事件一' },
					typeOptions: ['主线'],
					onCancel: vi.fn(),
					onSubmit
				}).render();

				expect(container.querySelectorAll('.wn-timeline-chapter-list select')).toHaveLength(0);
				const pickerBtn = container.querySelector('.wn-timeline-chapter-picker-btn');
				expect(pickerBtn).not.toBeNull();
				expect(pickerBtn?.hasClass('is-placeholder')).toBe(true);

				pickerBtn?.onclick?.();
				expect(openSpy).toHaveBeenCalledTimes(1);
				expect(pickerBtn?.hasClass('is-placeholder')).toBe(false);
				expect(pickerBtn?.getAttribute('data-chapter-value')).toBe('第一章');

				const save = container.querySelector('.mod-cta');
				save?.onclick?.();
				expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
					time: '第一天',
					chapter: '第一章'
				}));
			} finally {
				openSpy.mockRestore();
			}
		});

		it('deduplicates same-name existing nodes with matching lores and allows picking per-event type', () => {
			const container = new MockElement('container');
			new TimelineFormComponent({
				container: container as unknown as HTMLElement,
				app: { vault: { getAbstractFileByPath: () => null } } as unknown as App,
				context: { settings: { timeline: { defaultTypes: ['主线', '支线'] } }, getVaultMarkdownFiles: () => [] } as unknown as TimelineFormContext,
				folderPath: 'Book 1', typeOptions: ['主线', '支线'],
				existingNodes: [{ time: '第一天', type: '主线' }, { time: '第一天', type: '支线' }],
				onCancel: vi.fn(), onSubmit: vi.fn()
			}).render();
			const nodeSelect = container.querySelector('.wn-timeline-node-select')!;
			const options = openSearchableOptions(nodeSelect);
			expect(options).toHaveLength(2);
			expect(options[1].querySelector('.wn-searchable-select-option-label')?.textContent).toBe('第一天');
			const eventTypeSelect = container.querySelector('.wn-timeline-event-type-select')!;
			eventTypeSelect.value = '支线';
			expect(eventTypeSelect.value).toBe('支线');
		});
		it('deduplicates same-name existing nodes and submits per-event lores', () => {
			const container = new MockElement('container');
			const onSubmit = vi.fn();
			new TimelineFormComponent({
				container: container as unknown as HTMLElement,
				app: { vault: { getAbstractFileByPath: () => null } } as unknown as App,
				context: { settings: { timeline: { defaultTypes: ['主线'] } }, getVaultMarkdownFiles: () => [], characterManager: { getCharactersForBook: () => ['甲', '乙', '丙'] } } as unknown as TimelineFormContext,
				folderPath: 'Book 1', typeOptions: ['主线'],
				initialEntry: { time: '第一天', type: '主线', lores: ['甲', '乙'], description: '事件一' },
				existingNodes: [
					{ time: '第一天', type: '主线', lores: ['甲', '乙'] },
					{ time: '第一天', type: '主线', lores: ['丙'] }
				],
				onCancel: vi.fn(), onSubmit
			}).render();
			const nodeSelect = container.querySelector('.wn-timeline-node-select')!;
			expect(openSearchableOptions(nodeSelect)).toHaveLength(2);
			expect(container.querySelectorAll('.wn-timeline-lore-select').map(select => select.getAttribute('data-value'))).toEqual(['甲', '乙']);
			const eventTypeSelect = container.querySelector('.wn-timeline-event-type-select')!;
			eventTypeSelect.value = '主线';
			container.querySelector('.mod-cta')?.onclick?.();
			expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ time: '第一天', type: '主线', lores: ['甲', '乙'] }));
		});
		it('should render deduplicated existing nodes in searchable selector with blank default and filter by keyword', () => {
			const container = new MockElement('container');
			const onSubmit = vi.fn();
			const onCancel = vi.fn();

			const component = new TimelineFormComponent({
				container: container as unknown as HTMLElement,
				app: { vault: { getAbstractFileByPath: () => null } } as unknown as App,
				context: {
					settings: {
						timeline: { defaultTypes: ['主线', '支线'] }
					},
					getVaultMarkdownFiles: () => []
				} as unknown as TimelineFormContext,
				folderPath: 'Book 1',
				initialEntry: {
					description: 'Selected manuscript quote',
					chapter: 'Chapter 1',
					origin: 'Selected manuscript quote'
				},
				typeOptions: ['主线'],
				existingNodes: [' Day 1 ', 'Day 2', 'Day 1', '   ', 'Day 3'],
				onCancel,
				onSubmit
			});

			component.render();

			const nodeSelect = container.querySelector('.wn-timeline-node-select');
			expect(nodeSelect).not.toBeNull();

			// Options: blank default + Day 1 + Day 2 + Day 3
			const options = openSearchableOptions(nodeSelect!);
			expect(options.length).toBe(4);
			expect(options[0].getAttribute('data-option-value')).toBe('');
			expect(options[1].getAttribute('data-option-value')).toBe('1');
			expect(options[2].getAttribute('data-option-value')).toBe('2');
			expect(options[3].getAttribute('data-option-value')).toBe('3');

			// Keyword filtering narrows options live
			const searchInput = nodeSelect!.querySelector('.wn-searchable-select-input')!;
			searchInput.value = 'day 2';
			searchInput.dispatchEvent('input');
			const filtered = nodeSelect!.querySelectorAll('.wn-searchable-select-option');
			expect(filtered.map(el => el.getAttribute('data-option-value'))).toEqual(['2']);

			// Find time input (non-searchable input)
			const inputs = container.querySelectorAll('.wn-timeline-form-input');
			const timeInput = inputs.find(el => el.type === 'text' && !el.hasClass('wn-searchable-select-input'));
			expect(timeInput).toBeDefined();

			// Selecting Day 2 should fill timeInput
			filtered[0].click();
			expect(timeInput!.value).toBe('Day 2');
			expect(nodeSelect!.getAttribute('data-value')).toBe('2');

			// Selecting blank should clear timeInput
			selectSearchableOption(nodeSelect!, '');
			expect(timeInput!.value).toBe('');
			expect(nodeSelect!.getAttribute('data-value')).toBe('');

			// Typing into timeInput syncs selector if exact match
			timeInput!.value = 'Day 3';
			timeInput!.dispatchEvent('input');
			expect(nodeSelect!.getAttribute('data-value')).toBe('3');

			// Typing something else resets selector to blank
			timeInput!.value = 'New Custom Node';
			timeInput!.dispatchEvent('input');
			expect(nodeSelect!.getAttribute('data-value')).toBe('');
		});

		it('should not render selector when existingNodes is empty or omitted', () => {
			const container = new MockElement('container');
			const component = new TimelineFormComponent({
				container: container as unknown as HTMLElement,
				app: { vault: { getAbstractFileByPath: () => null } } as unknown as App,
				context: { settings: {}, getVaultMarkdownFiles: () => [] } as unknown as TimelineFormContext,
				folderPath: 'Book 1',
				typeOptions: [],
				onCancel: vi.fn(),
				onSubmit: vi.fn()
			});

			component.render();
			expect(container.querySelector('.wn-timeline-node-select')).toBeNull();
		});
	});

	describe('TimelineAddModal passing existingNodes', () => {
		it('should pass existingNodes through to TimelineFormComponent', () => {
			const app = {} as unknown as App;
			const context = { settings: {} } as unknown as TimelineFormContext;
			const modal = new TimelineAddModal(
				app,
				context,
				'Initial Text',
				'Chapter 1',
				'Book 1',
				vi.fn(),
				false,
				['主线'],
				'Initial Text',
				'Title',
				['Day 1', 'Day 2']
			);

			expect((modal as unknown as { existingNodes: string[] }).existingNodes).toEqual(['Day 1', 'Day 2']);
		});
	});

	describe('ForeshadowingInputModal existing descriptions selector', () => {
		it('should deduplicate existing descriptions, populate dropdown, fill description on selection, and sync typing', () => {
			const app = {} as unknown as App;
			const plugin: ForeshadowingInputModalPlugin = {
				settings: {
					foreshadowing: { defaultTags: ['人物', '线索'] }
				}
			};
			const onSubmit = vi.fn();
			const modal = new ForeshadowingInputModal(
				app,
				plugin,
				'Chapter 1',
				'Selected content text',
				onSubmit,
				['ExtraTag'],
				[' 宝库钥匙下落 ', '神秘老人身份', '宝库钥匙下落', '  ']
			);
			const contentEl = new MockElement('modal-content');
			(modal as unknown as { contentEl: MockElement }).contentEl = contentEl;

			modal.open();

			const descSelect = contentEl.querySelector('.wn-foreshadowing-desc-select');
			expect(descSelect).not.toBeNull();

			// Options: blank default + 宝库钥匙下落 + 神秘老人身份
			const options = openSearchableOptions(descSelect!);
			expect(options.length).toBe(3);
			expect(options[0].getAttribute('data-option-value')).toBe('');
			expect(options[1].getAttribute('data-option-value')).toBe('宝库钥匙下落');
			expect(options[2].getAttribute('data-option-value')).toBe('神秘老人身份');

			const descriptionEl = (modal as unknown as { descriptionEl: MockElement }).descriptionEl;
			expect(descriptionEl).toBeDefined();
			expect(descriptionEl.value).toBe('');

			// Filtering by keyword narrows list and clicking fills descriptionEl
			const searchInput = descSelect!.querySelector('.wn-searchable-select-input')!;
			searchInput.value = '钥匙';
			searchInput.dispatchEvent('input');
			const matched = descSelect!.querySelectorAll('.wn-searchable-select-option');
			expect(matched.map(el => el.getAttribute('data-option-value'))).toEqual(['宝库钥匙下落']);
			matched[0].click();
			expect(descriptionEl.value).toBe('宝库钥匙下落');

			// Clicking clear resets selection and clears descriptionEl
			const clearBtn = descSelect!.querySelector('.wn-searchable-select-clear')!;
			clearBtn.click();
			expect(descriptionEl.value).toBe('');
			expect(descSelect!.getAttribute('data-value')).toBe('');

			// Typing existing description in textarea syncs descSelect
			descriptionEl.value = '神秘老人身份';
			descriptionEl.dispatchEvent('input');
			expect(descSelect!.getAttribute('data-value')).toBe('神秘老人身份');

			// Typing non-matching description in textarea resets descSelect to blank
			descriptionEl.value = '全新自定义伏笔说明';
			descriptionEl.dispatchEvent('input');
			expect(descSelect!.getAttribute('data-value')).toBe('');

			// Select again and submit
			selectSearchableOption(descSelect!, '宝库钥匙下落');
			(modal as unknown as { submit: () => void }).submit();
			expect(onSubmit).toHaveBeenCalledWith('宝库钥匙下落', []);
		});

		it('should not throw and render normally when existingDescriptions is empty', () => {
			const app = {} as unknown as App;
			const plugin: ForeshadowingInputModalPlugin = {
				settings: {
					foreshadowing: { defaultTags: [] }
				}
			};
			const onSubmit = vi.fn();
			const modal = new ForeshadowingInputModal(
				app,
				plugin,
				'Chapter 1',
				'Selected content text',
				onSubmit,
				[]
			);
			const contentEl = new MockElement('modal-content');
			(modal as unknown as { contentEl: MockElement }).contentEl = contentEl;

			modal.open();
			expect(contentEl.querySelector('.wn-foreshadowing-desc-select')).toBeNull();
			const descriptionEl = (modal as unknown as { descriptionEl: MockElement }).descriptionEl;
			expect(descriptionEl).toBeDefined();
		});
	});

	describe('SearchableSelect core interactions', () => {
		it('supports multi-keyword matching, keyboard selection, and empty state', () => {
			const container = new MockElement('container');
			const onChange = vi.fn();
			const select = new SearchableSelect({
				container: container as unknown as HTMLElement,
				options: [
					{ value: 'c1', label: '第一章 破晓之战' },
					{ value: 'c2', label: '第二章 秘境试炼' },
					{ value: 'c3', label: '第三章 破晓试炼' }
				],
				emptyOptionLabel: '未选择',
				noMatchText: '无匹配',
				onChange
			});

			const input = select.inputEl as unknown as MockElement;
			input.dispatchEvent('focus');
			input.value = '破晓 试炼';
			input.dispatchEvent('input');

			const matched = container.querySelectorAll('.wn-searchable-select-option');
			expect(matched.map(el => el.getAttribute('data-option-value'))).toEqual(['c3']);

			// Enter selects active filtered option
			input.dispatchEvent('keydown', { key: 'Enter', isComposing: false, preventDefault: vi.fn() });
			expect(select.getValue()).toBe('c3');
			expect(onChange).toHaveBeenCalledWith('c3', { value: 'c3', label: '第三章 破晓试炼' });

			// Non-matching query shows empty hint
			input.dispatchEvent('focus');
			input.value = '不存在的关键词';
			input.dispatchEvent('input');
			expect(container.querySelectorAll('.wn-searchable-select-option')).toHaveLength(0);
			expect(container.querySelector('.wn-searchable-select-empty')?.textContent).toBe('无匹配');

			// Escape closes dropdown and restores previous selected label
			const stopPropagation = vi.fn();
			input.dispatchEvent('keydown', { key: 'Escape', preventDefault: vi.fn(), stopPropagation });
			expect(stopPropagation).toHaveBeenCalledTimes(1);
			expect(input.value).toBe('第三章 破晓试炼');
		});

		it('supports allowCustomValue combobox mode for lore relation targets', () => {
			const container = new MockElement('container');
			const onChange = vi.fn();
			const select = new SearchableSelect({
				container: container as unknown as HTMLElement,
				options: [
					{ value: '林渊', label: '林渊' },
					{ value: '苏清浅', label: '苏清浅' }
				],
				allowCustomValue: true,
				onChange
			});

			const input = select.inputEl as unknown as MockElement;
			input.dispatchEvent('focus');
			input.value = '自定义新角色';
			input.dispatchEvent('input');
			expect(select.getValue()).toBe('自定义新角色');
			expect(onChange).toHaveBeenLastCalledWith('自定义新角色', undefined);

			// Blur keeps custom value instead of reverting
			input.dispatchEvent('blur');
			expect(input.value).toBe('自定义新角色');
			expect(select.getValue()).toBe('自定义新角色');
		});
	});

	describe('ForeshadowingRecoveryModal selectable entries mode', () => {
		it('renders searchable foreshadowing selector, filters by description/tag/quote, validates empty selection, and submits stage/final recovery', () => {
			const bookFolder = {
				name: 'BookA',
				path: 'BookA',
				isRoot: () => false,
				parent: null
			};
			const chapterFile = {
				name: '第12章.md',
				basename: '第12章',
				path: 'BookA/第12章.md',
				extension: 'md',
				parent: bookFolder
			} as unknown as TFile;
			const app = {
				vault: {
					getAbstractFileByPath: () => null
				},
				workspace: {
					getActiveViewOfType: () => null,
					getLeavesOfType: () => []
				}
			} as unknown as App;
			const plugin: ForeshadowingRecoveryModalPlugin = {
				settings: {
					homepagePath: '',
					loreFolderName: '设定',
					enableStrictChapterMode: false,
					customSortOrder: {}
				},
				getVaultMarkdownFiles: () => [chapterFile],
				getTrackedMarkdownFiles: () => [chapterFile],
				isFileInStrictChapterException: () => false,
				isPluginGeneratedFile: () => false
			};
			const selectableEntries: ParsedForeshadowingEntry[] = [
				{
					description: '神秘黑袍人的身份',
					status: ForeshadowingStatus.Pending,
					sourceFile: '第1章',
					createdAt: '2026-01-01',
					tags: ['反派', '身份'],
					contents: [{ source: '第1章', time: '2026-01-01', text: '雨夜里黑袍人袖口露出半枚残印' }]
				},
				{
					description: '古剑断裂之因',
					status: ForeshadowingStatus.PartiallyRecovered,
					sourceFile: '第3章',
					createdAt: '2026-01-02',
					tags: ['兵器'],
					contents: [{ source: '第3章', time: '2026-01-02', text: '剑脊浮现细密裂纹' }]
				}
			];

			const onSelectSubmit = vi.fn();
			const modal = new ForeshadowingRecoveryModal(
				app,
				plugin,
				'',
				'BookA',
				() => {},
				'selectable',
				'他摘下兜帽，露出了那半枚残印。',
				{
					defaultChapterFile: chapterFile,
					selectableEntries,
					onSelectSubmit
				}
			);
			const contentEl = new MockElement('modal-content');
			(modal as unknown as { contentEl: MockElement }).contentEl = contentEl;
			modal.open();

			const selectWrapper = contentEl.querySelector('.wn-foreshadowing-desc-select');
			expect(selectWrapper).not.toBeNull();
			expect(contentEl.querySelector('.wn-foreshadowing-preview')).toBeNull();

			const modalInternals = modal as unknown as {
				inputEl: MockElement;
				noteEl: MockElement;
				quoteEl: MockElement;
				submit: () => void;
			};
			expect(modalInternals.inputEl.value).toBe('第12章');
			expect(modalInternals.quoteEl.value).toBe('他摘下兜帽，露出了那半枚残印。');

			// Submitting without selecting a foreshadowing must fail validation
			modalInternals.submit();
			expect(onSelectSubmit).not.toHaveBeenCalled();

			// Filter by quote/tag keyword and pick matching entry
			const searchInput = selectWrapper!.querySelector('.wn-searchable-select-input')!;
			searchInput.dispatchEvent('focus');
			searchInput.value = '残印';
			searchInput.dispatchEvent('input');
			const filteredOpts = selectWrapper!.querySelectorAll('.wn-searchable-select-option');
			expect(filteredOpts.map(el => el.getAttribute('data-option-value'))).toEqual(['神秘黑袍人的身份']);
			filteredOpts[0].click();

			// Switch to stage recovery mode and submit
			const radioGroup = contentEl.querySelector('.webnovel-radio-group')!;
			const stageRadio = radioGroup.children[0].children[0];
			expect(stageRadio.value).toBe('stage');
			stageRadio.checked = true;
			(stageRadio as unknown as { onchange?: () => void }).onchange?.();
			modalInternals.noteEl.value = '确认其为前朝暗卫';
			modalInternals.submit();

			expect(onSelectSubmit).toHaveBeenCalledWith(
				'神秘黑袍人的身份',
				['第12章'],
				true,
				'确认其为前朝暗卫',
				'他摘下兜帽，露出了那半枚残印。'
			);
		});
	});

	describe('Popover and modal teardown lifecycle', () => {
		function setupDomWithWindow() {
			const dom = createMockDom();
			const winListeners = new Map<string, Set<(event: unknown) => void>>();
			let nextRafId = 1;
			const rafCallbacks = new Map<number, FrameRequestCallback>();
			const win = {
				innerWidth: 1024,
				innerHeight: 768,
				addEventListener: (type: string, cb: (event: unknown) => void) => {
					const set = winListeners.get(type) ?? new Set();
					set.add(cb);
					winListeners.set(type, set);
				},
				removeEventListener: (type: string, cb: (event: unknown) => void) => {
					winListeners.get(type)?.delete(cb);
				},
				dispatchEvent: (type: string, event: unknown = { type }) => {
					for (const cb of Array.from(winListeners.get(type) ?? [])) cb(event);
				},
				requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => {
					const id = nextRafId++;
					rafCallbacks.set(id, cb);
					return id;
				}),
				cancelAnimationFrame: vi.fn((id: number) => {
					rafCallbacks.delete(id);
				})
			};
			(dom.document as unknown as { defaultView: unknown }).defaultView = win;
			return { dom, win, winListeners, rafCallbacks };
		}

		it('SingleSelectDropdown closes via closeAll, closeInside, window unload, and disconnected keydown', () => {
			const { dom, win, winListeners } = setupDomWithWindow();
			const containerA = dom.body.createDiv();
			const containerB = dom.body.createDiv();

			const ddA = new SingleSelectDropdown({
				container: containerA as unknown as HTMLElement,
				options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
				value: 'a',
				onChange: vi.fn()
			});
			const ddB = new SingleSelectDropdown({
				container: containerB as unknown as HTMLElement,
				options: [{ value: 'x', label: 'X' }],
				value: 'x',
				onChange: vi.fn()
			});

			ddA.open();
			ddB.open();
			expect(ddA.isDropdownOpen()).toBe(true);
			expect(ddB.isDropdownOpen()).toBe(true);
			expect(dom.body.querySelectorAll('.wn-multiselect-popover')).toHaveLength(2);

			// closeInside only closes dropdown inside containerA
			SingleSelectDropdown.closeInside(containerA as unknown as HTMLElement);
			expect(ddA.isDropdownOpen()).toBe(false);
			expect(ddB.isDropdownOpen()).toBe(true);

			// closeAll cleans remaining open dropdowns
			SingleSelectDropdown.closeAll();
			expect(ddB.isDropdownOpen()).toBe(false);
			expect(dom.body.querySelectorAll('.wn-multiselect-popover')).toHaveLength(0);
			expect(winListeners.get('unload')?.size ?? 0).toBe(0);

			// window unload closes open dropdown and removes listeners
			ddA.open();
			expect(ddA.isDropdownOpen()).toBe(true);
			win.dispatchEvent('unload');
			expect(ddA.isDropdownOpen()).toBe(false);
			expect(winListeners.get('unload')?.size ?? 0).toBe(0);

			// keydown when button is disconnected closes dropdown cleanly
			ddB.open();
			(ddB.buttonEl as unknown as { isConnected: boolean }).isConnected = false;
			(dom.document as unknown as { dispatchEvent: (t: string, e?: unknown) => void }).dispatchEvent('keydown', { key: 'a' });
			expect(ddB.isDropdownOpen()).toBe(false);
		});

		it('MultiSelectDropdownPopover closes via closeAll, window unload, and disconnected anchor guards', () => {
			const { dom, win, winListeners } = setupDomWithWindow();
			const anchor = dom.body.createEl('button', { text: 'Filter' });
			const popover = new MultiSelectDropdownPopover();
			const onClose = vi.fn();

			popover.open(anchor as unknown as HTMLElement, {
				allLabel: 'All',
				options: ['主线', '支线'],
				selected: [],
				onChange: vi.fn(),
				onClose
			});
			expect(popover.isDropdownOpen()).toBe(true);

			MultiSelectDropdownPopover.closeAll();
			expect(popover.isDropdownOpen()).toBe(false);
			expect(onClose).toHaveBeenCalledTimes(1);
			expect(winListeners.get('unload')?.size ?? 0).toBe(0);

			// window unload closes popover
			popover.open(anchor as unknown as HTMLElement, {
				allLabel: 'All',
				options: ['主线'],
				selected: [],
				onChange: vi.fn()
			});
			expect(popover.isDropdownOpen()).toBe(true);
			win.dispatchEvent('unload');
			expect(popover.isDropdownOpen()).toBe(false);

			// disconnected anchor closes on resize
			popover.open(anchor as unknown as HTMLElement, {
				allLabel: 'All',
				options: ['主线'],
				selected: [],
				onChange: vi.fn()
			});
			anchor.isConnected = false;
			win.dispatchEvent('resize');
			expect(popover.isDropdownOpen()).toBe(false);
		});

		it('HistoryStatsModal cancels pending trendOverlay rAF on re-render and onClose', () => {
			const winObj = globalThis.window as unknown as { moment?: typeof moment };
			const origMoment = winObj.moment;
			winObj.moment = moment;
			try {
				const { dom, win, rafCallbacks } = setupDomWithWindow();
				const modalPlugin = {
					settings: {},
					historyManager: { getHistory: () => ({}), getWordRevision: () => 0 },
					statisticsManager: {
						calcStreak: () => 0,
						calcFocusRate: () => 0,
						calcActiveHours: () => '--',
						calcDailyAverage: () => 0,
						calcWritingSpeed: () => 0,
						calcTaskCompletion: async () => ({ completed: 0, total: 0 }),
						calcNovelCompletionRate: () => 0,
						aggregateHistoryData: () => ({
							'2026-12-11': { words: 100, focusMs: 1000, slackMs: 0 },
							'2026-12-12': { words: 200, focusMs: 2000, slackMs: 0 }
						}),
						getDailyStats: () => []
					},
					saveSettings: vi.fn(async () => undefined)
				} as unknown as HistoryStatsModalPlugin;

				const modal = new HistoryStatsModal({} as App, modalPlugin);
				const contentEl = dom.body.createDiv();
				const chartContainer = contentEl.createDiv();
				const scrollWrapper = contentEl.createDiv();
				(scrollWrapper as unknown as { scrollTo: () => void }).scrollTo = vi.fn();
				modal.contentEl = contentEl as unknown as HTMLElement;
				modal.chartContainer = chartContainer as unknown as HTMLElement;
				modal.scrollWrapper = scrollWrapper as unknown as HTMLElement;

				// Rapid double renderData cancels the first pending rAF
				modal.renderData();
				expect(win.requestAnimationFrame).toHaveBeenCalledTimes(1);
				expect(rafCallbacks.size).toBe(1);

				modal.renderData();
				expect(win.cancelAnimationFrame).toHaveBeenCalledTimes(1);
				expect(win.requestAnimationFrame).toHaveBeenCalledTimes(2);
				expect(rafCallbacks.size).toBe(1);

				// onClose cancels the pending rAF so nothing executes after modal closes
				modal.onClose();
				expect(win.cancelAnimationFrame).toHaveBeenCalledTimes(2);
				expect(rafCallbacks.size).toBe(0);
			} finally {
				winObj.moment = origMoment;
			}
		});

		it('SearchableSelect portals dropdown to body, opens downward when viewport allows, responds to resize/kb inset, and restores on closeAll', () => {
			const { dom, win, winListeners } = setupDomWithWindow();
			const modalWrapper = dom.body.createDiv();
			const select = new SearchableSelect({
				container: modalWrapper as unknown as HTMLElement,
				options: [
					{ value: 'n1', label: '进山第五日' },
					{ value: 'n2', label: '回家第二周' }
				],
				emptyOptionLabel: '不设置结束节点',
				value: 'n2'
			});

			const input = select.inputEl as unknown as {
				getBoundingClientRect: () => DOMRect;
				dispatchEvent: (t: string, e?: unknown) => void;
			};
			input.getBoundingClientRect = () => ({
				top: 180,
				left: 40,
				right: 340,
				bottom: 212,
				width: 300,
				height: 32,
				x: 40,
				y: 180,
				toJSON: () => ({})
			});

			input.dispatchEvent('focus');

			const portaled = dom.body.children.find(el => el.hasClass('wn-searchable-select-dropdown'));
			expect(portaled).toBeDefined();
			expect(portaled!.hasClass('is-portal')).toBe(true);
			expect(portaled!.hasClass('is-dropup')).toBe(false);
			expect(portaled!.hidden).toBe(false);
			expect(portaled!.style['--wn-select-top']).toBe('214px');
			expect((select.rootEl as unknown as { hasClass: (c: string) => boolean }).hasClass('is-dropup')).toBe(false);

			// Simulating mobile keyboard inset pushing bottom space below threshold flips to dropup
			dom.body.style['--wn-modal-kb-inset'] = '580px';
			(dom.body.style as unknown as { getPropertyValue: (name: string) => string }).getPropertyValue =
				(name: string) => dom.body.style[name] ?? '';
			win.dispatchEvent('resize');
			expect(portaled!.hasClass('is-dropup')).toBe(true);
			expect(portaled!.style['--wn-select-bottom']).toBe('590px');
			expect((select.rootEl as unknown as { hasClass: (c: string) => boolean }).hasClass('is-dropup')).toBe(true);

			// Closing via closeAll restores dropdown back into rootEl and unregisters listeners
			SearchableSelect.closeAll();
			expect(portaled!.hasClass('is-portal')).toBe(false);
			expect(portaled!.hasClass('is-dropup')).toBe(false);
			expect(portaled!.hidden).toBe(true);
			expect(dom.body.children.some(el => el.hasClass('wn-searchable-select-dropdown'))).toBe(false);
			expect((select.rootEl as unknown as { children: unknown[] }).children).toContain(portaled);
			expect(winListeners.get('unload')?.size ?? 0).toBe(0);
		});
	});
});
