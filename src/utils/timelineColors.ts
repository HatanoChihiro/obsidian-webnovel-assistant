import type { PendingTimelineEvent, TimelineEntry } from '../services/TimelineManager';
import { getTimelineEntryTypes } from '../services/TimelineManager';

const GOLDEN_ANGLE_DEG = 137.508;

interface PaletteSpec {
	hueOffset: number;
	lightnessDelta: number;
}

const TIMELINE_TYPE_BASE_HUE_OFFSETS = [0, 150, 240, 65, 300, 195, 110, 330] as const;

const TIMELINE_TYPE_SPECS: readonly PaletteSpec[] = Array.from({ length: 24 }, (_, idx) => {
	if (idx < TIMELINE_TYPE_BASE_HUE_OFFSETS.length) {
		return { hueOffset: TIMELINE_TYPE_BASE_HUE_OFFSETS[idx], lightnessDelta: 0 };
	}
	const step = idx - TIMELINE_TYPE_BASE_HUE_OFFSETS.length + 1;
	const hueOffset = Math.round(((330 + step * GOLDEN_ANGLE_DEG) % 360) * 10) / 10;
	const lightnessDelta = idx < 16 ? 0.06 : -0.06;
	return { hueOffset, lightnessDelta };
});

const TIMELINE_LORE_BASE_HUE_OFFSETS = [
	0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5,
	180, 202.5, 225, 247.5, 270, 292.5, 315, 337.5
] as const;

const TIMELINE_LORE_SPECS: readonly PaletteSpec[] = Array.from({ length: 32 }, (_, idx) => {
	if (idx < TIMELINE_LORE_BASE_HUE_OFFSETS.length) {
		return { hueOffset: TIMELINE_LORE_BASE_HUE_OFFSETS[idx], lightnessDelta: 0 };
	}
	const step = idx - TIMELINE_LORE_BASE_HUE_OFFSETS.length;
	const hueOffset = Math.round(((11.25 + step * GOLDEN_ANGLE_DEG) % 360) * 10) / 10;
	const lightnessDelta = idx % 2 === 0 ? 0.05 : -0.05;
	return { hueOffset, lightnessDelta };
});

const BASE_TYPE_FALLBACK_VARS = [
	'var(--interactive-accent)',
	'var(--color-green)',
	'var(--color-orange)',
	'var(--color-purple)',
	'var(--color-red)',
	'var(--color-cyan)',
	'var(--color-pink)',
	'var(--color-yellow)'
] as const;

const BASE_LORE_FALLBACK_VARS = [
	'var(--color-blue)',
	'var(--color-cyan)',
	'var(--color-green)',
	'var(--color-yellow)',
	'var(--color-orange)',
	'var(--color-red)',
	'var(--color-pink)',
	'var(--color-purple)'
] as const;

const TIMELINE_TYPE_FALLBACK_VARS: readonly string[] = TIMELINE_TYPE_SPECS.map(
	(_, idx) => (idx === 0 ? 'var(--interactive-accent)' : BASE_TYPE_FALLBACK_VARS[idx % BASE_TYPE_FALLBACK_VARS.length])
);

const TIMELINE_LORE_FALLBACK_VARS: readonly string[] = TIMELINE_LORE_SPECS.map(
	(_, idx) => BASE_LORE_FALLBACK_VARS[idx % BASE_LORE_FALLBACK_VARS.length]
);

function buildOklchExpr(spec: PaletteSpec, chromaMinVar: string, chromaMaxVar: string, defaultMin: number, defaultMax: number): string {
	const lExpr = spec.lightnessDelta === 0
		? 'l'
		: spec.lightnessDelta > 0
			? `clamp(0.42, calc(l + ${spec.lightnessDelta}), 0.78)`
			: `clamp(0.42, calc(l - ${Math.abs(spec.lightnessDelta)}), 0.78)`;
	const hExpr = spec.hueOffset === 0 ? 'h' : `calc(h + ${spec.hueOffset})`;
	return `oklch(from var(--wn-palette-anchor, var(--interactive-accent)) ${lExpr} clamp(var(${chromaMinVar}, ${defaultMin}), c, var(${chromaMaxVar}, ${defaultMax})) ${hExpr})`;
}

export const TIMELINE_TYPE_THEME_COLORS: readonly string[] = TIMELINE_TYPE_SPECS.map((spec, idx) =>
	idx === 0
		? 'var(--wn-palette-anchor, var(--interactive-accent))'
		: buildOklchExpr(spec, '--wn-palette-chroma-min', '--wn-palette-chroma-max', 0.09, 0.16)
);

export const TIMELINE_LORE_THEME_COLORS: readonly string[] = TIMELINE_LORE_SPECS.map((spec) =>
	buildOklchExpr(spec, '--wn-palette-lore-chroma-min', '--wn-palette-lore-chroma-max', 0.08, 0.14)
);

const TIMELINE_EVO_FALLBACK_VARS = {
	state: 'var(--color-cyan)',
	relation: 'var(--color-pink)'
} as const;

const TIMELINE_EVO_THEME_COLORS = {
	state: 'oklch(from var(--wn-palette-anchor, var(--interactive-accent)) clamp(0.45, l, 0.72) max(c, 0.14) calc(h + 32))',
	relation: 'oklch(from var(--wn-palette-anchor, var(--interactive-accent)) clamp(0.45, l, 0.72) max(c, 0.14) calc(h + 218))'
} as const;

let cachedRelativeOklchSupport: boolean | null = null;
let cachedAccentKey: string | null = null;
let cachedFallbackTypePalette: readonly string[] | null = null;
let cachedFallbackLorePalette: readonly string[] | null = null;
let cachedFallbackEvoPalette: { state: string; relation: string } | null = null;

export function resetTimelineColorCache(): void {
	cachedRelativeOklchSupport = null;
	cachedAccentKey = null;
	cachedFallbackTypePalette = null;
	cachedFallbackLorePalette = null;
	cachedFallbackEvoPalette = null;
}

export function supportsRelativeOklchColor(): boolean {
	if (cachedRelativeOklchSupport !== null) return cachedRelativeOklchSupport;
	try {
		const cssApi = typeof CSS !== 'undefined' ? CSS : undefined;
		if (!cssApi || typeof cssApi.supports !== 'function') {
			return true;
		}
		cachedRelativeOklchSupport = cssApi.supports(
			'color',
			'oklch(from rgb(120, 80, 200) l clamp(0.09, c, 0.16) calc(h + 150))'
		);
		return cachedRelativeOklchSupport;
	} catch {
		cachedRelativeOklchSupport = false;
		return false;
	}
}

function srgbChannelToLinear(channel255: number): number {
	const v = channel255 / 255;
	return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearChannelToSrgb(linear: number): number {
	const clamped = Math.max(0, Math.min(1, linear));
	const s = clamped <= 0.0031308
		? 12.92 * clamped
		: 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
	return Math.round(s * 255);
}

function srgbToOklch(r: number, g: number, b: number): [number, number, number] {
	const lr = srgbChannelToLinear(r);
	const lg = srgbChannelToLinear(g);
	const lb = srgbChannelToLinear(b);

	const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
	const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
	const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

	const lCube = Math.cbrt(l);
	const mCube = Math.cbrt(m);
	const sCube = Math.cbrt(s);

	const L = 0.2104542553 * lCube + 0.7936177850 * mCube - 0.0040720468 * sCube;
	const A = 1.9779984951 * lCube - 2.4285922050 * mCube + 0.4505937099 * sCube;
	const B = 0.0259040371 * lCube + 0.7827717662 * mCube - 0.8086757660 * sCube;

	const C = Math.hypot(A, B);
	const H = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
	return [L, C, H];
}

function oklchToSrgbCss(L: number, C: number, H: number): string {
	const rad = (H * Math.PI) / 180;
	const a = C * Math.cos(rad);
	const b = C * Math.sin(rad);

	const lCube = L + 0.3963377774 * a + 0.2158037573 * b;
	const mCube = L - 0.1055613458 * a - 0.0638541728 * b;
	const sCube = L - 0.0894841775 * a - 1.2914855480 * b;

	const l = lCube * lCube * lCube;
	const m = mCube * mCube * mCube;
	const s = sCube * sCube * sCube;

	const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
	const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
	const lb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

	return `rgb(${linearChannelToSrgb(lr)}, ${linearChannelToSrgb(lg)}, ${linearChannelToSrgb(lb)})`;
}

function parseRgbColor(raw: string): [number, number, number] | null {
	const trimmed = raw.trim();
	const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
	if (hexMatch) {
		const hex = hexMatch[1];
		if (hex.length === 3) {
			return [
				parseInt(hex[0] + hex[0], 16),
				parseInt(hex[1] + hex[1], 16),
				parseInt(hex[2] + hex[2], 16)
			];
		}
		return [
			parseInt(hex.slice(0, 2), 16),
			parseInt(hex.slice(2, 4), 16),
			parseInt(hex.slice(4, 6), 16)
		];
	}

	const rgbMatch = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i.exec(trimmed);
	if (rgbMatch) {
		return [
			Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1])))),
			Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2])))),
			Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3]))))
		];
	}

	const hslMatch = /^hsla?\(\s*([\d.]+)(?:deg)?\s*[,\s]\s*([\d.]+)%\s*[,\s]\s*([\d.]+)%/i.exec(trimmed);
	if (hslMatch) {
		const h = ((Number(hslMatch[1]) % 360) + 360) % 360;
		const s = Math.max(0, Math.min(100, Number(hslMatch[2]))) / 100;
		const l = Math.max(0, Math.min(100, Number(hslMatch[3]))) / 100;
		const c = (1 - Math.abs(2 * l - 1)) * s;
		const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
		const m = l - c / 2;
		let r1 = 0, g1 = 0, b1 = 0;
		if (h < 60) { r1 = c; g1 = x; }
		else if (h < 120) { r1 = x; g1 = c; }
		else if (h < 180) { g1 = c; b1 = x; }
		else if (h < 240) { g1 = x; b1 = c; }
		else if (h < 300) { r1 = x; b1 = c; }
		else { r1 = c; b1 = x; }
		return [
			Math.round((r1 + m) * 255),
			Math.round((g1 + m) * 255),
			Math.round((b1 + m) * 255)
		];
	}

	return null;
}

function resolveComputedAccentRgb(
	doc: Document | undefined,
	win: Window | undefined,
	rawAccent: string
): [number, number, number] | null {
	const direct = parseRgbColor(rawAccent);
	if (direct) return direct;

	const body = doc?.body;
	if (!body || !win || typeof win.getComputedStyle !== 'function' || typeof body.createSpan !== 'function') {
		return null;
	}

	let probe: HTMLSpanElement | null = null;
	try {
		const colorExpr = rawAccent || 'var(--interactive-accent)';
		probe = body.createSpan();
		probe.setCssStyles({ color: colorExpr });
		const resolved = win.getComputedStyle(probe).color;
		return parseRgbColor(resolved);
	} catch {
		return null;
	} finally {
		probe?.remove();
	}
}

function ensureFallbackPalettes(): {
	typePalette: readonly string[];
	lorePalette: readonly string[];
	evoPalette: { state: string; relation: string };
} {
	const win = typeof activeWindow !== 'undefined' ? activeWindow : undefined;
	const doc = typeof activeDocument !== 'undefined' ? activeDocument : win?.document;
	const bodyStyle = doc?.body && win && typeof win.getComputedStyle === 'function'
		? win.getComputedStyle(doc.body)
		: null;

	const parseChromaBound = (prop: string, fallback: number): number => {
		const raw = bodyStyle?.getPropertyValue(prop).trim() || '';
		if (!raw) return fallback;
		const parsed = Number(raw);
		return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
	};

	const rawAnchor = bodyStyle?.getPropertyValue('--wn-palette-anchor').trim() || '';
	const rawAccent = rawAnchor || bodyStyle?.getPropertyValue('--interactive-accent').trim() || '';
	const chromaMinRaw = parseChromaBound('--wn-palette-chroma-min', 0.09);
	const chromaMaxRaw = parseChromaBound('--wn-palette-chroma-max', 0.16);
	const loreChromaMinRaw = parseChromaBound('--wn-palette-lore-chroma-min', 0.08);
	const loreChromaMaxRaw = parseChromaBound('--wn-palette-lore-chroma-max', 0.14);
	const accentH = bodyStyle?.getPropertyValue('--accent-h').trim() || '';
	const accentS = bodyStyle?.getPropertyValue('--accent-s').trim() || '';
	const accentL = bodyStyle?.getPropertyValue('--accent-l').trim() || '';
	const themeMode = doc?.body?.classList?.contains('theme-dark') ? 'dark' : 'light';
	const key = `${themeMode}|${rawAccent}|${accentH}|${accentS}|${accentL}|${chromaMinRaw}|${chromaMaxRaw}|${loreChromaMinRaw}|${loreChromaMaxRaw}`;

	if (cachedAccentKey === key && cachedFallbackTypePalette && cachedFallbackLorePalette && cachedFallbackEvoPalette) {
		return {
			typePalette: cachedFallbackTypePalette,
			lorePalette: cachedFallbackLorePalette,
			evoPalette: cachedFallbackEvoPalette
		};
	}

	const accentRgb = resolveComputedAccentRgb(doc, win, rawAccent);
	if (!accentRgb) {
		return {
			typePalette: TIMELINE_TYPE_FALLBACK_VARS,
			lorePalette: TIMELINE_LORE_FALLBACK_VARS,
			evoPalette: TIMELINE_EVO_FALLBACK_VARS
		};
	}

	const [L, C, H] = srgbToOklch(accentRgb[0], accentRgb[1], accentRgb[2]);
	const typeMin = Math.min(chromaMinRaw, chromaMaxRaw);
	const typeMax = Math.max(chromaMinRaw, chromaMaxRaw);
	const loreMin = Math.min(loreChromaMinRaw, loreChromaMaxRaw);
	const loreMax = Math.max(loreChromaMinRaw, loreChromaMaxRaw);
	const typeC = Math.max(typeMin, Math.min(typeMax, C));
	const loreC = Math.max(loreMin, Math.min(loreMax, C));
	const evoL = Math.max(0.45, Math.min(0.72, L));
	const evoC = Math.max(0.14, C);
	const resolveSpecL = (delta: number) => delta === 0 ? L : Math.max(0.42, Math.min(0.78, L + delta));

	cachedAccentKey = key;
	cachedFallbackTypePalette = TIMELINE_TYPE_SPECS.map((spec, idx) =>
		idx === 0 ? (rawAnchor ? rawAnchor : 'var(--interactive-accent)') : oklchToSrgbCss(resolveSpecL(spec.lightnessDelta), typeC, (H + spec.hueOffset) % 360)
	);
	cachedFallbackLorePalette = TIMELINE_LORE_SPECS.map((spec) =>
		oklchToSrgbCss(resolveSpecL(spec.lightnessDelta), loreC, (H + spec.hueOffset) % 360)
	);
	cachedFallbackEvoPalette = {
		state: oklchToSrgbCss(evoL, evoC, (H + 32) % 360),
		relation: oklchToSrgbCss(evoL, evoC, (H + 218) % 360)
	};

	return {
		typePalette: cachedFallbackTypePalette,
		lorePalette: cachedFallbackLorePalette,
		evoPalette: cachedFallbackEvoPalette
	};
}

export function getTimelineEvolutionColor(kind: 'state' | 'relation'): string {
	return supportsRelativeOklchColor()
		? TIMELINE_EVO_THEME_COLORS[kind]
		: ensureFallbackPalettes().evoPalette[kind];
}

export function getTimelineTypeThemeColors(): readonly string[] {
	return supportsRelativeOklchColor()
		? TIMELINE_TYPE_THEME_COLORS
		: ensureFallbackPalettes().typePalette;
}

export function getTimelineLoreThemeColors(): readonly string[] {
	return supportsRelativeOklchColor()
		? TIMELINE_LORE_THEME_COLORS
		: ensureFallbackPalettes().lorePalette;
}

export function getTimelineLoreColor(loreName: string | undefined): string {
	const clean = loreName?.split('×')[0].trim() || '';
	if (!clean) return '';
	const palette = getTimelineLoreThemeColors();
	return palette[stableTypeHash(clean) % palette.length];
}

export function collectTimelineTypeOptions(
	defaultTypes: readonly string[] = [],
	entries: readonly Pick<TimelineEntry, 'type' | 'items'>[] = [],
	pendingEvents: readonly Pick<PendingTimelineEvent, 'type'>[] = []
): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	const push = (raw?: string) => {
		const trimmed = raw?.trim() || '';
		if (trimmed && !seen.has(trimmed)) {
			seen.add(trimmed);
			result.push(trimmed);
		}
	};

	for (const type of defaultTypes) push(type);
	for (const entry of entries) {
		for (const type of getTimelineEntryTypes(entry)) push(type);
	}
	for (const pending of pendingEvents) push(pending.type);
	return result;
}

export function getTimelineTypeColor(
	type: string | undefined,
	orderedTypes: readonly string[] = [],
	extraTypes: readonly string[] = []
): string {
	const clean = type?.trim() || '';
	if (!clean) return '';

	const palette = getTimelineTypeThemeColors();
	const directIdx = orderedTypes.indexOf(clean);
	if (directIdx !== -1) {
		return palette[directIdx % palette.length];
	}

	const extraPool = [...new Set(extraTypes.map(t => t.trim()).filter(t => t && !orderedTypes.includes(t)))].sort();
	const extraIdx = extraPool.indexOf(clean);
	const resolvedIdx = extraIdx !== -1
		? orderedTypes.length + extraIdx
		: orderedTypes.length + stableTypeHash(clean);
	return palette[resolvedIdx % palette.length];
}

function stableTypeHash(input: string): number {
	let hash = 0;
	for (let i = 0; i < input.length; i++) {
		hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
	}
	return Math.abs(hash);
}
