import { describe, it, expect, vi } from 'vitest';
import { enterMobileNativeFullscreen } from '../../src/services/ObsidianInternals';

function createMockMobileEnvironment() {
	const bodyClasses = new Set<string>();
	const docListeners = new Map<string, Set<() => void>>();
	const winListeners = new Map<string, Set<() => void>>();

	const statusBarHide = vi.fn().mockResolvedValue(undefined);
	const statusBarShow = vi.fn().mockResolvedValue(undefined);

	const mockWin = {
		Capacitor: {
			getPlatform: () => 'android',
			isNativePlatform: () => true,
			Plugins: {
				StatusBar: {
					hide: statusBarHide,
					show: statusBarShow,
				},
			},
		},
		addEventListener: (type: string, fn: () => void) => {
			const set = winListeners.get(type) ?? new Set<() => void>();
			set.add(fn);
			winListeners.set(type, set);
		},
		removeEventListener: (type: string, fn: () => void) => {
			winListeners.get(type)?.delete(fn);
		},
		emit: (type: string) => {
			for (const fn of winListeners.get(type) ?? []) fn();
		},
	};

	const mockDoc = {
		visibilityState: 'visible',
		defaultView: mockWin,
		body: {
			classList: {
				add: (...cls: string[]) => cls.forEach(c => bodyClasses.add(c)),
				remove: (...cls: string[]) => cls.forEach(c => bodyClasses.delete(c)),
				contains: (c: string) => bodyClasses.has(c),
			},
		},
		addEventListener: (type: string, fn: () => void) => {
			const set = docListeners.get(type) ?? new Set<() => void>();
			set.add(fn);
			docListeners.set(type, set);
		},
		removeEventListener: (type: string, fn: () => void) => {
			docListeners.get(type)?.delete(fn);
		},
		emit: (type: string) => {
			for (const fn of docListeners.get(type) ?? []) fn();
		},
	};

	return { mockDoc, mockWin, bodyClasses, statusBarHide, statusBarShow };
}

describe('enterMobileNativeFullscreen native bottom navbar handling', () => {
	it('hides Obsidian 1.11+ native chrome bottom navbar on enter, suppresses show during session, and restores on exit', () => {
		const env = createMockMobileEnvironment();
		const setHidden = vi.fn();
		const detach = vi.fn();
		const appendChild = vi.fn();

		class FakeMobileNavbar {
			isVisible = true;
			containerEl = { detach };
			buttons = { setHidden };
			onScroll = vi.fn();
			hideNavigation = vi.fn();
			restoreNavigation = vi.fn();

			hide() {
				if (this.isVisible) {
					this.isVisible = false;
					this.containerEl.detach();
					this.buttons.setHidden(true);
				}
			}

			show() {
				if (!this.isVisible) {
					this.isVisible = true;
					appendChild(this.containerEl);
					this.buttons.setHidden(false);
				}
			}
		}

		const mobileNavbar = new FakeMobileNavbar();
		const app = { mobileNavbar };

		const handle = enterMobileNativeFullscreen(app, env.mockDoc as unknown as Document);
		expect(handle.isNativeFullscreen).toBe(true);
		expect(mobileNavbar.isVisible).toBe(false);
		expect(detach).toHaveBeenCalledTimes(1);
		expect(setHidden).toHaveBeenCalledWith(true);

		// Calling show() while immersive mode is active must be suppressed
		mobileNavbar.show();
		expect(mobileNavbar.isVisible).toBe(false);
		expect(appendChild).not.toHaveBeenCalled();

		// Keyboard hide and foreground resume keep native bottom buttons hidden
		setHidden.mockClear();
		env.mockWin.emit('keyboardWillHide');
		env.mockWin.emit('keyboardDidHide');
		env.mockDoc.emit('visibilitychange');
		expect(mobileNavbar.isVisible).toBe(false);
		expect(setHidden).toHaveBeenCalledWith(true);

		// Release restores prototype show() and brings native bottom navbar back
		setHidden.mockClear();
		handle.release();
		expect(Object.prototype.hasOwnProperty.call(mobileNavbar, 'show')).toBe(false);
		expect(mobileNavbar.isVisible).toBe(true);
		expect(appendChild).toHaveBeenCalledTimes(1);
		expect(setHidden).toHaveBeenCalledWith(false);
	});

	it('does not irreversibly hide mobileNavbar when show() is unavailable', () => {
		const env = createMockMobileEnvironment();
		const hide = vi.fn();
		const setHidden = vi.fn();
		const mobileNavbar = {
			isVisible: true,
			hide,
			buttons: { setHidden },
			onScroll: vi.fn(),
			hideNavigation: vi.fn(),
			restoreNavigation: vi.fn(),
		};

		const handle = enterMobileNativeFullscreen({ mobileNavbar }, env.mockDoc as unknown as Document);
		expect(handle.isNativeFullscreen).toBe(true);
		expect(hide).not.toHaveBeenCalled();
		expect(setHidden).not.toHaveBeenCalled();

		handle.release();
	});
});
