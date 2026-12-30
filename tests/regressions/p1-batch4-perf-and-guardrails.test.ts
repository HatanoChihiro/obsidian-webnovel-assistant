import { describe, it, expect, vi, afterEach } from 'vitest';
import { GraphRenderer, type GraphRenderState, type ThemeColors } from '../../src/ui/components/GraphRenderer';
import { LoreBoardRenderer } from '../../src/ui/components/LoreBoardRenderer';
import { LoreCardRenderer } from '../../src/ui/components/LoreCardRenderer';
import { CharacterManager, type LoreEntry } from '../../src/services/CharacterManager';
import { Component, TFile } from '../mocks/obsidian';
import type { WebNovelAssistantPlugin } from '../../src/types/plugin';

describe('Batch 4 perf & guardrails regressions', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('CharacterManager.updateLoreEntry bidirectional sync single rebuild', () => {
		it('calls rebuildCache only once when updating a lore entry with a bidirectional relation', async () => {
			const loreFile = new TFile('书/设定/人物.md', '书/设定/人物.md');
			let content = [
				'## 林默',
				'- 类型：主角',
				'初入江湖。',
				'',
				'## 苏青',
				'- 类型：同伴',
				'剑修。',
				'',
			].join('\n');

			const app = {
				vault: {
					cachedRead: vi.fn(async () => content),
					read: vi.fn(async () => content),
					modify: vi.fn(async (_f: TFile, next: string) => {
						content = next;
					}),
					process: vi.fn(async (_f: TFile, fn: (data: string) => string) => {
						content = fn(content);
						return content;
					}),
					getAbstractFileByPath: vi.fn((p: string) => (p === loreFile.path ? loreFile : null)),
				},
				metadataCache: {
					getFileCache: vi.fn().mockReturnValue({ headings: [] }),
				},
				workspace: {
					iterateAllLeaves: vi.fn(),
					trigger: vi.fn(),
				},
			};

			const plugin = {
				app,
				settings: { loreFolderName: '设定', seriesLoreFolderName: '系列设定' },
			} as unknown as WebNovelAssistantPlugin;

			const manager = new CharacterManager(app as never, plugin);
			const entryA: LoreEntry = {
				file: loreFile,
				heading: '林默',
				type: '主角',
			};
			const entryB: LoreEntry = {
				file: loreFile,
				heading: '苏青',
				type: '同伴',
			};

			const entriesMap = new Map<string, LoreEntry>([
				['林默', entryA],
				['苏青', entryB],
			]);
			vi.spyOn(manager, 'getCharacterFile').mockImplementation((_book: string, name: string) => entriesMap.get(name) ?? null);
			vi.spyOn(manager as unknown as { updateScopedLoreRelationLinks: () => Promise<boolean> }, 'updateScopedLoreRelationLinks').mockResolvedValue(true);
			const rebuildSpy = vi.spyOn(manager, 'rebuildCache').mockResolvedValue(undefined);

			const ok = await manager.updateLoreEntry(entryA, {
				oldHeading: '林默',
				newHeading: '林默',
				type: '主角',
				aliases: '',
				body: '初入江湖。',
				relations: [{ label: '挚友', target: '苏青', bidirectional: true }],
				evolutions: [],
				contextBookPath: '书',
				silentNotice: true,
			});

			expect(ok).toBe(true);
			// Target entry B should have received the mirrored bidirectional relation
			expect(content).toContain('林默');
			expect(content).toMatch(/###\s*关系[\s\S]*挚友[\s\S]*林默/);
			// rebuildCache should run ONCE after both primary and mirrored writes finish
			expect(rebuildSpy).toHaveBeenCalledTimes(1);
		});
	});

	describe('GraphRenderer.renderEdges stationary layout cache', () => {
		it('reuses computed layout on identical stationary frames and invalidates on position, selection, or scale threshold changes', () => {
			const measureText = vi.fn((text: string) => ({ width: text.length * 6 }));
			const ctx = {
				save: vi.fn(),
				restore: vi.fn(),
				beginPath: vi.fn(),
				closePath: vi.fn(),
				moveTo: vi.fn(),
				lineTo: vi.fn(),
				quadraticCurveTo: vi.fn(),
				arc: vi.fn(),
				fill: vi.fn(),
				stroke: vi.fn(),
				fillRect: vi.fn(),
				strokeRect: vi.fn(),
				fillText: vi.fn(),
				clip: vi.fn(),
				setLineDash: vi.fn(),
				createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
				measureText,
				font: '',
				fillStyle: '',
				strokeStyle: '',
				lineWidth: 1,
				globalAlpha: 1,
				textAlign: 'center',
				textBaseline: 'middle',
			} as unknown as CanvasRenderingContext2D;

			const colors = {
				isDark: true,
				accent: '#7f6df2',
				textNormal: '#dcddde',
				textMuted: '#999999',
				textFaint: '#666666',
				bgPrimary: '#1e1e1e',
				graphNode: '#999999',
				graphLine: '#444444',
				graphText: '#dcddde',
				graphNodeFocused: '#7f6df2',
				protagonistOverlay: 'rgba(224,108,117,0.5)',
				protagonistOverlayHover: 'rgba(224,108,117,0.8)',
				protagonistShadow: 'rgba(224,108,117,0.8)',
				protagonistTypeColor: '#ef4444',
				mentionLineColor: '#666666',
				mentionTextColor: '#999999',
				mentionBorderColor: '#444444',
				mentionLineDash: [4, 4],
				mentionLabelDash: [2, 2],
				typePalette: ['#7f6df2'],
				lineGradientStartAlpha: 0.2,
				lineGradientEndAlpha: 0.8,
				lineBidiMidAlpha: 0.9,
				nodeGap: 6,
				sourceMarker: 'ring',
				targetMarker: 'dot',
				sourceMarkerRadius: 3,
				targetMarkerRadius: 2,
				arrowLength: 6,
				arrowAngleDeg: 30,
				curveOffset: 16,
				lineWidth: 1.5,
				nodeRadius: 5,
				nodeHighlightRadius: 7,
				nodeShadowBlurSelected: 10,
				nodeShadowBlurHover: 6,
				nodeFontSize: 10,
				labelFontSize: 8,
				labelPaddingX: 4,
				labelPaddingY: 3,
				labelGap: 4,
				fontFamily: 'sans-serif',
				pulseColor: '',
				pulsePeriodMs: 2000,
				pulseTrailRatio: 0.3,
				diffChangedColor: '#7f6df2',
				diffRemovedColor: '#ef4444',
				importantBadgeColor: '#eab308',
				importantBadgeStyle: 'dot',
				exitedRingColor: '#999999',
				exitedNodeAlpha: 0.4,
				pulseGlowAlpha: 0.3,
				pulseCoreAlpha: 0.9,
				pulseGlowRatio: 2,
				nodeStrokeWidth: 1,
			} as unknown as ThemeColors;

			const dummyFile = new TFile('书/设定/角色.md', '书/设定/角色.md');
			const nodeA = { id: 'A', file: dummyFile, heading: 'A', pinned: false, x: 0, y: 0, vx: 0, vy: 0, radius: 5 };
			const nodeB = { id: 'B', file: dummyFile, heading: 'B', pinned: false, x: 100, y: 0, vx: 0, vy: 0, radius: 5 };
			const edge = { source: 'A', target: 'B', label: '师徒', type: 'explicit' as const };
			const graphData = { nodes: [nodeA, nodeB], edges: [edge] };

			const state: GraphRenderState = {
				scale: 1,
				panX: 0,
				panY: 0,
				selectedNode: null,
				hoveredNode: null,
				localFocusNode: null,
				edgeDrawModeMap: new Map(),
				edgeOffsetMap: new Map([[edge, 0]]),
				combinedLabelMap: new Map([[edge, '师徒']]),
				graphData,
			};

			// Frame 1: cold cache -> measures text
			GraphRenderer.renderEdges(ctx, colors, state);
			const callsAfterFrame1 = measureText.mock.calls.length;
			expect(callsAfterFrame1).toBeGreaterThan(0);

			// Frame 2: identical stationary frame -> cache hit, 0 new measureText calls
			GraphRenderer.renderEdges(ctx, colors, state);
			expect(measureText.mock.calls.length).toBe(callsAfterFrame1);

			// Frame 3: move node position by 1 -> cache miss, recomputes
			nodeB.x = 101;
			GraphRenderer.renderEdges(ctx, colors, state);
			const callsAfterMove = measureText.mock.calls.length;
			expect(callsAfterMove).toBeGreaterThan(callsAfterFrame1);

			// Frame 4: change selectedNode -> cache miss, recomputes
			state.selectedNode = nodeA;
			GraphRenderer.renderEdges(ctx, colors, state);
			const callsAfterSelect = measureText.mock.calls.length;
			expect(callsAfterSelect).toBeGreaterThan(callsAfterMove);

			// Frame 5: scale drops below 0.7 with no selection -> cache miss, hides global labels
			state.selectedNode = null;
			state.scale = 0.5;
			const tasksLowScale = GraphRenderer.renderEdges(ctx, colors, state);
			expect(tasksLowScale[0].showLabel).toBe(false);
		});
	});

	describe('LoreBoardRenderer.renderCards bounded concurrent batching', () => {
		it('mounts cards in exact orderedItems DOM order while batching buildCardDOM concurrently (<= 12)', async () => {
			let inFlight = 0;
			let peakInFlight = 0;

			vi.spyOn(LoreCardRenderer, 'buildCardDOM').mockImplementation(async (container, entry) => {
				inFlight++;
				if (inFlight > peakInFlight) peakInFlight = inFlight;
				const idx = Number(entry.heading.replace('角色', ''));
				// Earlier items resolve slower than later items to prove DOM order is deterministic
				await new Promise(resolve => setTimeout(resolve, (16 - idx) * 2));
				container.setAttribute('data-rendered-heading', entry.heading);
				inFlight--;
			});

			const children: HTMLElement[] = [];
			const makeEl = (cls?: string): HTMLElement => {
				const attrs: Record<string, string> = {};
				const childList: HTMLElement[] = [];
				const el = {
					className: cls || '',
					children: childList,
					setAttribute: (k: string, v: string) => { attrs[k] = v; },
					getAttribute: (k: string) => attrs[k] ?? null,
					setAttr: (k: string, v: string) => { attrs[k] = v; },
					addClass: vi.fn(),
					removeClass: vi.fn(),
					toggleClass: vi.fn(),
					addEventListener: vi.fn(),
					querySelector: () => null,
					querySelectorAll: () => [],
					createDiv: (arg?: string | { cls?: string }) => {
						const childCls = typeof arg === 'string' ? arg : arg?.cls;
						const c = makeEl(childCls);
						childList.push(c);
						if (childCls === 'wn-lore-card-wrapper') children.push(c);
						return c;
					},
					createSpan: () => makeEl(),
					createEl: () => makeEl(),
					appendChild: (c: HTMLElement) => { childList.push(c); return c; },
					empty: vi.fn(),
				} as unknown as HTMLElement;
				return el;
			};

			const contentArea = makeEl('content');
			const allCharacters: LoreEntry[] = Array.from({ length: 15 }, (_, i) => {
				const name = `角色${i + 1}`;
				const file = new TFile(`书/设定/${name}.md`, `书/设定/${name}.md`);
				return { file, heading: name, type: '配角' };
			});

			const plugin = {
				settings: { loreFolderName: '设定', seriesLoreFolderName: '系列设定', enableLoreHoverPreview: false },
				characterManager: {
					getLoreEntriesInFileOrder: () => allCharacters,
					findLoreFolder: () => null,
					getBookPathForFile: () => '书',
					isBorrowedLoreEntry: () => false,
					getLoreCategoryKey: () => 'default',
					getLoreCategoryLabel: () => '默认',
				},
			} as unknown as WebNovelAssistantPlugin;

			const owner = new Component();
			await (LoreBoardRenderer as unknown as {
				renderCards: (
					contentArea: HTMLElement,
					app: unknown,
					plugin: WebNovelAssistantPlugin,
					currentBookPath: string,
					allCharacters: LoreEntry[],
					matchedLoreHeadings: Set<string> | null,
					reloadBoard: () => Promise<void>,
					ownerComponent: Component
				) => Promise<void>;
			}).renderCards(contentArea, { metadataCache: { getFileCache: () => null } }, plugin, '书', allCharacters, null, async () => {}, owner);

			expect(children.length).toBe(15);
			const renderedOrder = children.map(c => c.getAttribute('data-rendered-heading'));
			expect(renderedOrder).toEqual(allCharacters.map(c => c.heading));
			expect(peakInFlight).toBeGreaterThan(1);
			expect(peakInFlight).toBeLessThanOrEqual(12);
		});
	});
});
