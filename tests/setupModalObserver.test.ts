import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeModalState } from '../src/utils/modalObserver';

function setup() {
	const callbacks: MutationCallback[] = [];
	const disconnects: ReturnType<typeof vi.fn>[] = [];
	const observes: ReturnType<typeof vi.fn>[] = [];
	vi.stubGlobal('MutationObserver', class {
		disconnect = vi.fn();
		observe = vi.fn();
		constructor(cb: MutationCallback) {
			callbacks.push(cb);
			disconnects.push(this.disconnect);
			observes.push(this.observe);
		}
	});
	let frame: FrameRequestCallback | null = null;
	const query = vi.fn().mockReturnValue(null);
	const contains = vi.fn().mockReturnValue(false);
	const toggle = vi.fn();
	const cancel = vi.fn();
	const body = { querySelector: query, classList: { contains, toggle, remove: vi.fn() } };
	const doc = { body, defaultView: {
		requestAnimationFrame: vi.fn((cb: FrameRequestCallback) => { frame = cb; return 1; }),
		cancelAnimationFrame: cancel
	} } as unknown as Document;
	const cleanup = observeModalState(doc);
	const element = (modal: boolean, nested = false) => ({
		nodeType: 1, childElementCount: nested ? 1 : 0,
		matches: () => modal, querySelector: () => nested ? {} : null
	}) as unknown as Node;
	const mutate = (added: Node[] = [], removed: Node[] = []) => callbacks[0]([
		{ addedNodes: added, removedNodes: removed } as unknown as MutationRecord
	], {} as MutationObserver);
	return { query, contains, toggle, cleanup, disconnects, observes, cancel, element, mutate,
		flush: () => { const cb = frame; frame = null; cb?.(0); },
		bodyChanged: () => callbacks[1]([], {} as MutationObserver) };
}

afterEach(() => vi.unstubAllGlobals());

describe('modal observer', () => {
	it('observes direct body children without subtree and batches nested modal additions and removal', () => {
		const state = setup();
		expect(state.observes[0]).toHaveBeenCalledWith(expect.anything(), { childList: true });
		expect(state.query).toHaveBeenCalledTimes(1);
		state.query.mockClear();
		state.mutate([state.element(false)]);
		state.flush();
		expect(state.query).not.toHaveBeenCalled();
		state.query.mockReturnValue({});
		state.mutate([state.element(false, true)]);
		state.mutate([state.element(true)]);
		state.flush();
		expect(state.query).toHaveBeenCalledTimes(1);
		expect(state.toggle).toHaveBeenLastCalledWith('webnovel-modal-active', true);
		state.query.mockReturnValue(null);
		state.mutate([], [state.element(false, true)]);
		state.flush();
		expect(state.toggle).toHaveBeenLastCalledWith('webnovel-modal-active', false);
		state.cleanup();
	});

	it('tracks popout body state and cancels scheduled work on cleanup', () => {
		const state = setup();
		state.query.mockClear();
		state.bodyChanged();
		state.flush();
		expect(state.query).not.toHaveBeenCalled();
		state.contains.mockReturnValue(true);
		state.bodyChanged();
		state.flush();
		expect(state.toggle).toHaveBeenLastCalledWith('webnovel-modal-active', true);
		state.mutate([state.element(true)]);
		state.cleanup();
		expect(state.cancel).toHaveBeenCalledWith(1);
		for (const disconnect of state.disconnects) expect(disconnect).toHaveBeenCalledOnce();
		state.query.mockClear();
		state.flush();
		expect(state.query).not.toHaveBeenCalled();
	});

	it('tracks Capacitor keyboard show/hide events when visualViewport height does not shrink on Android', () => {
		vi.stubGlobal('MutationObserver', class {
			disconnect = vi.fn();
			observe = vi.fn();
		});
		const winListeners = new Map<string, Set<(evt: Event) => void>>();
		const vvListeners = new Map<string, Set<(evt: Event) => void>>();
		const docListeners = new Map<string, Set<(evt: Event) => void>>();
		const cssVars = new Map<string, string>();
		const bodyClasses = new Set<string>();
		const body = {
			querySelector: vi.fn(() => ({})),
			style: {
				setProperty: vi.fn((k: string, v: string) => cssVars.set(k, v)),
				removeProperty: vi.fn((k: string) => cssVars.delete(k))
			},
			classList: {
				contains: vi.fn((c: string) => bodyClasses.has(c)),
				toggle: vi.fn((c: string, force?: boolean) => {
					const next = force !== undefined ? force : !bodyClasses.has(c);
					if (next) bodyClasses.add(c); else bodyClasses.delete(c);
					return next;
				}),
				remove: vi.fn((c: string) => bodyClasses.delete(c))
			}
		};
		const vv = {
			height: 844,
			offsetTop: 0,
			addEventListener: vi.fn((evt: string, fn: (e: Event) => void) => {
				const set = vvListeners.get(evt) ?? new Set();
				set.add(fn);
				vvListeners.set(evt, set);
			}),
			removeEventListener: vi.fn((evt: string, fn: (e: Event) => void) => {
				vvListeners.get(evt)?.delete(fn);
			})
		};
		const win = {
			innerWidth: 390,
			innerHeight: 844,
			visualViewport: vv,
			requestAnimationFrame: vi.fn(() => 1),
			cancelAnimationFrame: vi.fn(),
			addEventListener: vi.fn((evt: string, fn: (e: Event) => void) => {
				const set = winListeners.get(evt) ?? new Set();
				set.add(fn);
				winListeners.set(evt, set);
			}),
			removeEventListener: vi.fn((evt: string, fn: (e: Event) => void) => {
				winListeners.get(evt)?.delete(fn);
			})
		};
		const doc = {
			body,
			activeElement: null,
			defaultView: win,
			addEventListener: vi.fn((evt: string, fn: (e: Event) => void) => {
				const set = docListeners.get(evt) ?? new Set();
				set.add(fn);
				docListeners.set(evt, set);
			}),
			removeEventListener: vi.fn((evt: string, fn: (e: Event) => void) => {
				docListeners.get(evt)?.delete(fn);
			})
		} as unknown as Document;

		const cleanup = observeModalState(doc);
		expect(bodyClasses.has('wn-modal-keyboard-open')).toBe(false);

		for (const fn of winListeners.get('keyboardDidShow') ?? []) {
			fn({ keyboardHeight: 320 } as unknown as Event);
		}
		expect(cssVars.get('--wn-modal-kb-inset')).toBe('320px');
		expect(cssVars.get('--wn-modal-vv-height')).toBe('524px');
		expect(bodyClasses.has('wn-modal-keyboard-open')).toBe(true);

		for (const fn of winListeners.get('keyboardWillHide') ?? []) {
			fn({} as unknown as Event);
		}
		expect(cssVars.get('--wn-modal-kb-inset')).toBe('0px');
		expect(cssVars.get('--wn-modal-vv-height')).toBe('844px');
		expect(bodyClasses.has('wn-modal-keyboard-open')).toBe(false);

		cleanup();
		expect(win.removeEventListener).toHaveBeenCalledWith('keyboardDidShow', expect.any(Function));
		expect(win.removeEventListener).toHaveBeenCalledWith('keyboardWillHide', expect.any(Function));
	});
});