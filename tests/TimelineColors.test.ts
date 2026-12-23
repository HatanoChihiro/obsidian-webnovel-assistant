import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	TIMELINE_LORE_THEME_COLORS,
	TIMELINE_TYPE_THEME_COLORS,
	getTimelineEvolutionColor,
	getTimelineLoreColor,
	getTimelineLoreThemeColors,
	getTimelineTypeColor,
	getTimelineTypeThemeColors,
	resetTimelineColorCache
} from '../src/utils/timelineColors';

const originalCSS = globalThis.CSS;
const originalActiveDocument = (globalThis as { activeDocument?: unknown }).activeDocument;
const originalActiveWindow = (globalThis as { activeWindow?: unknown }).activeWindow;

function restoreGlobals(): void {
	resetTimelineColorCache();
	if (originalCSS === undefined) {
		delete (globalThis as { CSS?: unknown }).CSS;
	} else {
		globalThis.CSS = originalCSS;
	}
	if (originalActiveDocument === undefined) {
		delete (globalThis as { activeDocument?: unknown }).activeDocument;
	} else {
		(globalThis as { activeDocument?: unknown }).activeDocument = originalActiveDocument;
	}
	if (originalActiveWindow === undefined) {
		delete (globalThis as { activeWindow?: unknown }).activeWindow;
	} else {
		(globalThis as { activeWindow?: unknown }).activeWindow = originalActiveWindow;
	}
}

describe('timelineColors relative oklch compatibility', () => {
	afterEach(() => {
		restoreGlobals();
	});

	it('uses native oklch(from ...) expressions when CSS.supports confirms support', () => {
		(globalThis as { CSS?: { supports: (prop: string, value: string) => boolean } }).CSS = {
			supports: vi.fn(() => true)
		};
		resetTimelineColorCache();

		expect(getTimelineTypeThemeColors()).toEqual(TIMELINE_TYPE_THEME_COLORS);
		expect(getTimelineLoreThemeColors()).toEqual(TIMELINE_LORE_THEME_COLORS);
		expect(getTimelineTypeColor('支线', ['主线', '支线'])).toBe(TIMELINE_TYPE_THEME_COLORS[1]);
	});

	it('computes sRGB fallback colors from --interactive-accent when relative oklch is unsupported', () => {
		(globalThis as { CSS?: { supports: (prop: string, value: string) => boolean } }).CSS = {
			supports: vi.fn(() => false)
		};

		let currentAccent = '#7f6df2';
		const mockWin = {
			getComputedStyle: vi.fn(() => ({
				getPropertyValue: (prop: string) => (prop === '--interactive-accent' ? currentAccent : ''),
				color: ''
			}))
		};
		const mockDoc = {
			defaultView: mockWin,
			body: {
				classList: { contains: (cls: string) => cls === 'theme-dark' }
			}
		};
		(globalThis as { activeDocument?: unknown }).activeDocument = mockDoc;
		(globalThis as { activeWindow?: unknown }).activeWindow = mockWin;
		resetTimelineColorCache();

		const typeColors = getTimelineTypeThemeColors();
		const loreColors = getTimelineLoreThemeColors();

		expect(typeColors).toHaveLength(TIMELINE_TYPE_THEME_COLORS.length);
		expect(loreColors).toHaveLength(TIMELINE_LORE_THEME_COLORS.length);
		expect(typeColors[0]).toBe('var(--interactive-accent)');
		for (let i = 1; i < typeColors.length; i++) {
			expect(typeColors[i]).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
		}
		for (const c of loreColors) {
			expect(c).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
		}
		expect(new Set(typeColors.slice(1)).size).toBe(typeColors.length - 1);
		expect(getTimelineLoreColor('主角A')).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
		expect(getTimelineEvolutionColor('state')).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
		expect(getTimelineEvolutionColor('relation')).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
		expect(getTimelineEvolutionColor('state')).not.toBe(getTimelineEvolutionColor('relation'));
		expect(typeColors).not.toContain(getTimelineEvolutionColor('state'));
		expect(typeColors).not.toContain(getTimelineEvolutionColor('relation'));

		// Switching theme accent color invalidates the cache and recalculates palette
		const beforeSecond = typeColors[1];
		currentAccent = '#22c55e';
		const afterSecond = getTimelineTypeThemeColors()[1];
		expect(afterSecond).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
		expect(afterSecond).not.toBe(beforeSecond);
	});

	it('falls back to built-in Obsidian color variables when relative oklch is unsupported and DOM accent is unavailable', () => {
		(globalThis as { CSS?: { supports: (prop: string, value: string) => boolean } }).CSS = {
			supports: vi.fn(() => false)
		};
		delete (globalThis as { activeDocument?: unknown }).activeDocument;
		delete (globalThis as { activeWindow?: unknown }).activeWindow;
		resetTimelineColorCache();

		const typeColors = getTimelineTypeThemeColors();
		const loreColors = getTimelineLoreThemeColors();

		expect(typeColors[0]).toBe('var(--interactive-accent)');
		expect(typeColors[1]).toBe('var(--color-green)');
		expect(loreColors[0]).toBe('var(--color-blue)');
		expect(typeColors.every(c => !c.includes('oklch('))).toBe(true);
		expect(loreColors.every(c => !c.includes('oklch('))).toBe(true);
		expect(getTimelineEvolutionColor('state')).toBe('var(--color-cyan)');
		expect(getTimelineEvolutionColor('relation')).toBe('var(--color-pink)');
	});

	it('expands palettes with golden-angle stepping and honors --wn-palette-anchor / chroma knobs in fallback mode', () => {
		expect(TIMELINE_TYPE_THEME_COLORS).toHaveLength(24);
		expect(TIMELINE_LORE_THEME_COLORS).toHaveLength(32);
		expect(TIMELINE_TYPE_THEME_COLORS[0]).toBe('var(--wn-palette-anchor, var(--interactive-accent))');

		(globalThis as { CSS?: { supports: (prop: string, value: string) => boolean } }).CSS = {
			supports: vi.fn(() => false)
		};

		let chromaMax = '0.16';
		const vars: Record<string, string> = {
			'--interactive-accent': '#7f6df2',
			'--wn-palette-anchor': '#4a7ab5',
			'--wn-palette-chroma-min': '0.04'
		};
		const mockWin = {
			getComputedStyle: vi.fn(() => ({
				getPropertyValue: (prop: string) => (prop === '--wn-palette-chroma-max' ? chromaMax : (vars[prop] ?? '')),
				color: ''
			}))
		};
		const mockDoc = {
			defaultView: mockWin,
			body: { classList: { contains: () => false } }
		};
		(globalThis as { activeDocument?: unknown }).activeDocument = mockDoc;
		(globalThis as { activeWindow?: unknown }).activeWindow = mockWin;
		resetTimelineColorCache();

		const vivid = getTimelineTypeThemeColors();
		expect(vivid[0]).toBe('#4a7ab5');
		chromaMax = '0.05';
		const muted = getTimelineTypeThemeColors();
		expect(muted[1]).not.toBe(vivid[1]);
	});
});
