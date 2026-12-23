import { describe, it, expect, vi } from 'vitest';
import type * as ObsidianModule from 'obsidian';
import type { ButtonComponent } from 'obsidian';
import { MockElement } from './mocks/MockElement';
import type { LoreEvolutionStage, LoreRelationItem } from '../src/services/lore/LoreEvolutionModel';
import {
	promoteEditedEvolutionGroups,
	renderLoreEvolutionEditor
} from '../src/ui/components/lore/LoreEvolutionEditor';
import {
	promoteEditedRelationGroups,
	renderLoreRelationsEditor
} from '../src/ui/components/lore/LoreRelationsEditor';
import { renderLoreModalRelationsAndEvolutionTabs } from '../src/ui/components/lore/LoreModalTabsHelper';
import type { LoreScopePickerData } from '../src/ui/components/lore/LoreScopePicker';

vi.mock('obsidian', async (importOriginal) => {
	const actual = await importOriginal<typeof ObsidianModule>();
	class MockSetting extends actual.Setting {
		override settingEl: HTMLElement;
		override nameEl: HTMLElement;
		override descEl: HTMLElement;
		private container?: MockElement;

		constructor(containerEl?: HTMLElement) {
			super(containerEl ?? (new MockElement() as unknown as HTMLElement));
			const sEl = new MockElement('setting-item');
			const nEl = new MockElement('setting-item-name');
			const dEl = new MockElement('setting-item-description');
			const cEl = new MockElement('setting-item-control');
			sEl.appendChild(nEl);
			sEl.appendChild(dEl);
			sEl.appendChild(cEl);
			this.settingEl = sEl as unknown as HTMLElement;
			this.nameEl = nEl as unknown as HTMLElement;
			this.descEl = dEl as unknown as HTMLElement;
			this.controlEl = cEl as unknown as HTMLElement;
			if (containerEl && typeof (containerEl as unknown as MockElement).appendChild === 'function') {
				this.container = containerEl as unknown as MockElement;
				this.container.appendChild(sEl);
			}
		}

		override setName(name: string): this {
			this.nameEl.textContent = name;
			return this;
		}

		override setDesc(desc: string | DocumentFragment): this {
			this.descEl.textContent = typeof desc === 'string' ? desc : '';
			return this;
		}

		override addButton(cb: (component: ButtonComponent) => unknown): this {
			const btnObj = {
				setButtonText: (_t: string) => btnObj,
				setDisabled: () => btnObj,
				setCta: () => btnObj,
				onClick: (_fn: () => unknown) => btnObj,
				buttonEl: { show: () => {}, hide: () => {} }
			} as unknown as ButtonComponent;
			cb(btnObj);
			return this;
		}
	}

	return {
		...actual,
		Setting: MockSetting,
		setTooltip: vi.fn(),
		setIcon: vi.fn()
	};
});

const EMPTY_SCOPE_DATA: LoreScopePickerData = {
	chapters: [],
	volumes: [],
	timelineNodes: []
};

function getGroupCardKeys(container: MockElement, inputClass: string): string[] {
	return container
		.querySelectorAll('.wn-lore-group-card')
		.map(card => card.querySelector(`.${inputClass}`)?.value ?? '');
}

describe('LoreEvolutionEditor deferred recent-edit pinning and focus', () => {
	it('keeps a non-top group in place on edit and add-change, focuses the new value input, and pins only on save', () => {
		const evolutions: LoreEvolutionStage[] = [
			{ id: 'evo-1', title: '', attributes: [{ key: 'Realm', value: 'Novice' }] },
			{ id: 'evo-2', title: '', attributes: [{ key: 'Weapon', value: 'Iron Sword' }] },
			{ id: 'evo-3', title: '', attributes: [{ key: 'Title', value: 'Wanderer' }] }
		];
		const container = new MockElement('evolution-list');
		const editedKeys: string[] = [];

		renderLoreEvolutionEditor(container as unknown as HTMLElement, {
			evolutions,
			scopePickerData: EMPTY_SCOPE_DATA,
			attributeSuggestions: [],
			onGroupEdited: (nextKey, prevKey) => {
				if (prevKey && prevKey !== nextKey) {
					const prevIdx = editedKeys.indexOf(prevKey.toLowerCase());
					if (prevIdx !== -1) editedKeys.splice(prevIdx, 1);
				}
				const norm = nextKey.trim().toLowerCase();
				if (!norm) return;
				const idx = editedKeys.indexOf(norm);
				if (idx !== -1) editedKeys.splice(idx, 1);
				editedKeys.push(norm);
			}
		});

		// Rendered in reverse document order: newest at top
		expect(getGroupCardKeys(container, 'wn-lore-evolution-attr-group-key')).toEqual([
			'Title',
			'Weapon',
			'Realm'
		]);

		// Edit value in the bottom group ('Realm')
		const bottomCard = container.querySelectorAll('.wn-lore-group-card')[2];
		const realmValInput = bottomCard.querySelector('.wn-lore-evolution-attr-val')!;
		realmValInput.value = 'Adept';
		realmValInput.dispatchEvent('input');

		// Underlying order must not change yet
		expect(evolutions.map(s => s.attributes[0].key)).toEqual(['Realm', 'Weapon', 'Title']);

		// Click '+ add change' on 'Realm'
		const addBtn = bottomCard.querySelector('.wn-lore-evolution-add-attr-btn')!;
		addBtn.dispatchEvent('click', { preventDefault: vi.fn() });

		// Card stays in its original visual position (still at the bottom)
		expect(getGroupCardKeys(container, 'wn-lore-evolution-attr-group-key')).toEqual([
			'Title',
			'Weapon',
			'Realm'
		]);
		expect(evolutions.map(s => s.attributes[0].key)).toEqual([
			'Realm',
			'Realm',
			'Weapon',
			'Title'
		]);

		// Newly created blank value input inside 'Realm' receives focus
		const updatedBottomCard = container.querySelectorAll('.wn-lore-group-card')[2];
		const realmInputs = updatedBottomCard.querySelectorAll('.wn-lore-evolution-attr-val');
		expect(realmInputs).toHaveLength(2);
		expect(realmInputs[0].focus).not.toHaveBeenCalled();
		expect(realmInputs[1].focus).toHaveBeenCalledTimes(1);

		// Defer pinning until save
		promoteEditedEvolutionGroups(evolutions, editedKeys);
		expect(evolutions.map(s => s.attributes[0].key)).toEqual([
			'Weapon',
			'Title',
			'Realm',
			'Realm'
		]);

		// Next open renders the edited group at the top
		renderLoreEvolutionEditor(container as unknown as HTMLElement, {
			evolutions,
			scopePickerData: EMPTY_SCOPE_DATA,
			attributeSuggestions: []
		});
		expect(getGroupCardKeys(container, 'wn-lore-evolution-attr-group-key')).toEqual([
			'Realm',
			'Title',
			'Weapon'
		]);
	});
});

describe('LoreRelationsEditor deferred recent-edit pinning and focus', () => {
	it('keeps a non-top target group in place on add-change, focuses the new label input, and pins only on save', () => {
		const relations: LoreRelationItem[] = [
			{ label: 'Ally', target: 'Alice' },
			{ label: 'Rival', target: 'Bob' },
			{ label: 'Mentor', target: 'Carol' }
		];
		const container = new MockElement('relations-list');
		const editedTargets: string[] = [];

		renderLoreRelationsEditor(container as unknown as HTMLElement, {
			relations,
			existingLoreNames: ['Alice', 'Bob', 'Carol'],
			scopePickerData: EMPTY_SCOPE_DATA,
			onGroupEdited: (nextTarget) => {
				const norm = nextTarget.trim().toLowerCase();
				if (!norm) return;
				const idx = editedTargets.indexOf(norm);
				if (idx !== -1) editedTargets.splice(idx, 1);
				editedTargets.push(norm);
			}
		});

		expect(getGroupCardKeys(container, 'wn-lore-relation-target-input')).toEqual([
			'Carol',
			'Bob',
			'Alice'
		]);

		// Click '+ add change' on 'Alice' (bottom group)
		const aliceCard = container.querySelectorAll('.wn-lore-group-card')[2];
		const addBtn = aliceCard.querySelector('.wn-lore-evolution-add-attr-btn')!;
		addBtn.dispatchEvent('click', { preventDefault: vi.fn() });

		// Card stays in place and array order is unchanged until save
		expect(getGroupCardKeys(container, 'wn-lore-relation-target-input')).toEqual([
			'Carol',
			'Bob',
			'Alice'
		]);
		expect(relations.map(r => r.target)).toEqual(['Alice', 'Alice', 'Bob', 'Carol']);

		// Newly created label input inside 'Alice' receives focus
		const updatedAliceCard = container.querySelectorAll('.wn-lore-group-card')[2];
		const aliceInputs = updatedAliceCard.querySelectorAll('.wn-lore-relation-label-input');
		expect(aliceInputs).toHaveLength(2);
		expect(aliceInputs[0].focus).not.toHaveBeenCalled();
		expect(aliceInputs[1].focus).toHaveBeenCalledTimes(1);

		// Defer pinning until save
		promoteEditedRelationGroups(relations, editedTargets);
		expect(relations.map(r => r.target)).toEqual(['Bob', 'Carol', 'Alice', 'Alice']);

		// Next open renders the edited target group at the top
		renderLoreRelationsEditor(container as unknown as HTMLElement, {
			relations,
			existingLoreNames: ['Alice', 'Bob', 'Carol'],
			scopePickerData: EMPTY_SCOPE_DATA
		});
		expect(getGroupCardKeys(container, 'wn-lore-relation-target-input')).toEqual([
			'Alice',
			'Carol',
			'Bob'
		]);
	});
});

describe('renderLoreModalRelationsAndEvolutionTabs applyRecentEditOrder', () => {
	it('promotes renamed evolution and relation groups to the end only when applyRecentEditOrder is called', () => {
		const relationsPanel = new MockElement('relations-panel');
		const evolutionPanel = new MockElement('evolution-panel');
		const panelsWrap = new MockElement('panels-wrap');
		const relations: LoreRelationItem[] = [
			{ label: 'Ally', target: 'Alice' },
			{ label: 'Rival', target: 'Bob' }
		];
		const evolutions: LoreEvolutionStage[] = [
			{ id: 'evo-1', title: '', attributes: [{ key: 'Realm', value: 'Novice' }] },
			{ id: 'evo-2', title: '', attributes: [{ key: 'Weapon', value: 'Staff' }] }
		];

		const { applyRecentEditOrder } = renderLoreModalRelationsAndEvolutionTabs({
			relationsPanel: relationsPanel as unknown as HTMLElement,
			evolutionPanel: evolutionPanel as unknown as HTMLElement,
			panelsWrap: panelsWrap as unknown as HTMLElement,
			relations,
			evolutions,
			existingLoreNames: ['Alice', 'Bob'],
			scopePickerData: EMPTY_SCOPE_DATA,
			getAttributeSuggestions: () => [],
			onChanged: vi.fn()
		});

		// Rename bottom relation group ('Alice' -> 'Alicia') and edit value
		const relCards = relationsPanel.querySelectorAll('.wn-lore-group-card');
		const aliceCard = relCards[1];
		const targetInput = aliceCard.querySelector('.wn-lore-relation-target-input')!;
		targetInput.value = 'Alicia';
		targetInput.dispatchEvent('input');

		// Rename bottom evolution group ('Realm' -> 'Rank')
		const evoCards = evolutionPanel.querySelectorAll('.wn-lore-group-card');
		const realmCard = evoCards[1];
		const keyInput = realmCard.querySelector('.wn-lore-evolution-attr-group-key')!;
		keyInput.value = 'Rank';
		keyInput.dispatchEvent('input');

		// Before applyRecentEditOrder(), document order is preserved
		expect(relations.map(r => r.target)).toEqual(['Alicia', 'Bob']);
		expect(evolutions.map(s => s.attributes[0].key)).toEqual(['Rank', 'Weapon']);

		// After applyRecentEditOrder(), renamed groups are moved to the end
		applyRecentEditOrder();
		expect(relations.map(r => r.target)).toEqual(['Bob', 'Alicia']);
		expect(evolutions.map(s => s.attributes[0].key)).toEqual(['Weapon', 'Rank']);
	});
});
