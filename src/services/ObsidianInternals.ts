import { Logger } from '../utils/Logger';

/**
 * 文件浏览器内部 API Item 节点结构
 */
export interface FileExplorerItemInternal {
	el?: HTMLElement;
	selfEl?: HTMLElement;
	titleEl?: HTMLElement;
	titleInnerEl?: HTMLElement;
	file?: { path: string; name: string };
}

/**
 * 文件浏览器视图内部结构
 */
export interface FileExplorerInternals {
	tree?: { headerEl?: HTMLElement };
	fileItems?: Record<string, FileExplorerItemInternal>;
	containerEl?: HTMLElement;
}

/**
 * 安全获取文件浏览器内部 API 引用
 * 提供运行时存在性判断，若 API 发生变化或不存在则优雅降级为 null
 *
 * @param view 目标 FileExplorer 视图对象
 * @returns 类型安全的 FileExplorerInternals，或者 null
 */
export function getFileExplorerInternals(view: unknown): FileExplorerInternals | null {
	if (!view || typeof view !== 'object') return null;
	const v = view as Record<string, unknown>;

	// 检查最关键的 fileItems 属性是否存在且为 Object
	if (!('fileItems' in v) || typeof v.fileItems !== 'object') {
		Logger.warn('[ObsidianInternals] FileExplorer fileItems API 不可用，降级跳过');
		return null;
	}

	return v;
}

/**
 * Electron BrowserWindow 接口剪裁定义（仅声明用到的方法）
 */
export interface ElectronBrowserWindowInternal {
	setAlwaysOnTop?: (flag: boolean, level?: string) => void;
	isAlwaysOnTop?: () => boolean;
	setKiosk?: (flag: boolean) => void;
}

/**
 * 安全获取当前窗口的 Electron BrowserWindow 引用
 * 兼容 Desktop (Electron) 与 Mobile (iOS/Android 降级返回 null)
 */
export function getElectronWindow(): ElectronBrowserWindowInternal | null {
	try {
		if (typeof window === 'undefined') return null;
		const win = window as unknown as { require?: (mod: string) => unknown };
		if (typeof win.require !== 'function') return null;

		const electron = win.require('electron') as {
			remote?: { getCurrentWindow?: () => ElectronBrowserWindowInternal };
			BrowserWindow?: { getFocusedWindow?: () => ElectronBrowserWindowInternal };
		};

		if (!electron) return null;
		if (electron.remote && typeof electron.remote.getCurrentWindow === 'function') {
			return electron.remote.getCurrentWindow();
		}
		if (electron.BrowserWindow && typeof electron.BrowserWindow.getFocusedWindow === 'function') {
			return electron.BrowserWindow.getFocusedWindow();
		}
		return null;
	} catch {
		return null;
	}
}

/**
 * 锁定键盘 Escape 键，防止 HTML5 全屏被 Esc 键退出
 */
export async function lockKeyboardEscape(): Promise<void> {
	try {
		const nav = navigator as unknown as { keyboard?: { lock?: (keys?: string[]) => Promise<void> } };
		if (nav?.keyboard && typeof nav.keyboard.lock === 'function') {
			await nav.keyboard.lock(['Escape']);
		}
	} catch {
		/* ignored */
	}
}

/**
 * 解锁键盘 Escape 键
 */
export function unlockKeyboardEscape(): void {
	try {
		const nav = navigator as unknown as { keyboard?: { unlock?: () => void } };
		if (nav?.keyboard && typeof nav.keyboard.unlock === 'function') {
			nav.keyboard.unlock();
		}
	} catch {
		/* ignored */
	}
}

interface CapacitorStatusBarInternal {
	hide?: () => Promise<void> | void;
	show?: (options?: { animation?: string }) => Promise<void> | void;
}

interface CapacitorRuntimeInternal {
	isNativePlatform?: () => boolean;
	getPlatform?: () => string;
	Plugins?: {
		StatusBar?: CapacitorStatusBarInternal;
	};
}

interface MobileNavbarButtonsInternal {
	setHidden?: (hidden: boolean) => unknown;
}

interface MobileNavbarInternal {
	isVisible?: boolean;
	onScroll?: (...args: unknown[]) => unknown;
	hideNavigation?: (...args: unknown[]) => unknown;
	restoreNavigation?: (...args: unknown[]) => unknown;
	hide?: () => unknown;
	show?: () => unknown;
	buttons?: MobileNavbarButtonsInternal | null;
}

type MobileNavbarSuppressibleKey = 'onScroll' | 'hideNavigation' | 'restoreNavigation' | 'show';

export interface MobileFullscreenHandle {
	readonly isNativeFullscreen: boolean;
	release: () => void;
}

/**
 * 复用 Obsidian 移动端阅读全屏的 Capacitor StatusBar 与原生导航栏桥接能力：
 * - 在沉浸会话期间隐藏系统顶部状态栏与新版原生底部导航栏（`has-native-chrome`），并添加 `wn-immersive-mobile-fullscreen`
 * - 暂时抑制 `app.mobileNavbar` 的滚动/点击/键盘收起自动恢复，防止点击屏幕、收起键盘或切章时将原生导航栏弹回
 * - 切回前台或收起软键盘后重新确认隐藏，退出沉浸时恢复方法、原生底栏与系统状态栏
 */
export function enterMobileNativeFullscreen(app: unknown, ownerDocument: Document): MobileFullscreenHandle {
	const ownerWindow = ownerDocument.defaultView;
	const cap = (ownerWindow as unknown as { Capacitor?: CapacitorRuntimeInternal } | null)?.Capacitor;
	const isNativePlatform = cap
		? (typeof cap.getPlatform === 'function'
			? cap.getPlatform() !== 'web'
			: (typeof cap.isNativePlatform === 'function' ? cap.isNativePlatform() : Boolean(cap.Plugins?.StatusBar)))
		: false;
	const statusBar = isNativePlatform ? cap?.Plugins?.StatusBar : undefined;
	if (typeof statusBar?.hide !== 'function' || typeof statusBar.show !== 'function') {
		return { isNativeFullscreen: false, release: () => {} };
	}

	const mobileNavbar = (app && typeof app === 'object')
		? (app as { mobileNavbar?: MobileNavbarInternal | null }).mobileNavbar ?? null
		: null;

	const origHide = (mobileNavbar && typeof mobileNavbar.hide === 'function') ? mobileNavbar.hide : null;
	const origShow = (mobileNavbar && typeof mobileNavbar.show === 'function') ? mobileNavbar.show : null;
	const canToggleNativeNavbar = Boolean(origHide && origShow);

	const savedNavbarProps: Array<{
		key: MobileNavbarSuppressibleKey;
		hadOwn: boolean;
		value: MobileNavbarInternal[MobileNavbarSuppressibleKey];
		noop: (...args: unknown[]) => void;
	}> = [];

	if (mobileNavbar && typeof mobileNavbar === 'object') {
		const keysToSuppress: MobileNavbarSuppressibleKey[] = canToggleNativeNavbar
			? ['onScroll', 'hideNavigation', 'restoreNavigation', 'show']
			: ['onScroll', 'hideNavigation', 'restoreNavigation'];
		for (const key of keysToSuppress) {
			const hadOwn = Object.prototype.hasOwnProperty.call(mobileNavbar, key);
			const value = mobileNavbar[key];
			const noop = () => { /* suppressed while mobile immersive session is active */ };
			try {
				mobileNavbar[key] = noop;
				savedNavbarProps.push({ key, hadOwn, value, noop });
			} catch {
				/* ignored if non-writable */
			}
		}
	}

	// 移除原生滚动隐藏标记，避免全局 mousedown / active-leaf-change 触发 StatusBar.show()
	ownerDocument.body?.classList?.remove('is-hidden-nav');

	const hideStatusBarSafely = () => {
		if (!statusBar.hide) return;
		try {
			void Promise.resolve(statusBar.hide()).catch(() => {});
		} catch {
			/* ignored */
		}
	};

	const hideNativeNavbarSafely = () => {
		if (!canToggleNativeNavbar || !mobileNavbar || !origHide) return;
		try {
			origHide.call(mobileNavbar);
		} catch {
			/* ignored */
		}
		try {
			mobileNavbar.buttons?.setHidden?.(true);
		} catch {
			/* ignored */
		}
	};

	ownerDocument.body?.classList?.add('wn-immersive-mobile-fullscreen');
	hideStatusBarSafely();
	hideNativeNavbarSafely();

	let released = false;
	const onVisibilityChange = () => {
		if (released) return;
		if (ownerDocument.visibilityState === 'visible') {
			ownerDocument.body?.classList?.remove('is-hidden-nav');
			hideStatusBarSafely();
			hideNativeNavbarSafely();
		}
	};
	const onKeyboardHide = () => {
		if (released) return;
		ownerDocument.body?.classList?.remove('is-hidden-nav');
		hideStatusBarSafely();
		hideNativeNavbarSafely();
	};

	ownerDocument.addEventListener?.('visibilitychange', onVisibilityChange);
	ownerWindow?.addEventListener?.('keyboardWillHide', onKeyboardHide);
	ownerWindow?.addEventListener?.('keyboardDidHide', onKeyboardHide);

	return {
		isNativeFullscreen: true,
		release: () => {
			if (released) return;
			released = true;
			ownerDocument.removeEventListener?.('visibilitychange', onVisibilityChange);
			ownerWindow?.removeEventListener?.('keyboardWillHide', onKeyboardHide);
			ownerWindow?.removeEventListener?.('keyboardDidHide', onKeyboardHide);
			ownerDocument.body?.classList?.remove('wn-immersive-mobile-fullscreen');
			ownerDocument.body?.classList?.remove('is-hidden-nav');
			if (mobileNavbar && typeof mobileNavbar === 'object') {
				for (const item of savedNavbarProps) {
					try {
						if (mobileNavbar[item.key] === item.noop) {
							if (item.hadOwn) {
								mobileNavbar[item.key] = item.value;
							} else {
								delete mobileNavbar[item.key];
							}
						}
					} catch {
						/* ignored */
					}
				}
				if (canToggleNativeNavbar && origShow) {
					try {
						origShow.call(mobileNavbar);
					} catch {
						/* ignored */
					}
					if (mobileNavbar.isVisible === true) {
						try {
							mobileNavbar.buttons?.setHidden?.(false);
						} catch {
							/* ignored */
						}
					}
				}
			}
			if (typeof statusBar.show === 'function') {
				try {
					void Promise.resolve(statusBar.show({ animation: 'FADE' })).catch(() => {});
				} catch {
					/* ignored */
				}
			}
		}
	};
}

export interface FileRecoveryDisplayOptions {
	intervalMinutes?: number;
	historyDays?: number;
}

/**
 * 安全只读提取 Obsidian 核心插件「文件恢复」的当前间隔与保留天数，不修改任何内部状态
 */
export function getFileRecoveryDisplayOptions(app: unknown): FileRecoveryDisplayOptions | null {
	if (!app || typeof app !== 'object') return null;
	const appAny = app as {
		internalPlugins?: {
			getEnabledPluginById?: (id: string) => unknown;
		};
	};
	const plugin = appAny.internalPlugins?.getEnabledPluginById?.('file-recovery');
	if (!plugin || typeof plugin !== 'object') return null;
	const options = (plugin as { options?: unknown }).options;
	if (!options || typeof options !== 'object') return null;

	const raw = options as Record<string, unknown>;
	const intervalMinutes = typeof raw.interval === 'number' && Number.isFinite(raw.interval) && raw.interval > 0
		? raw.interval
		: undefined;
	const historyDays = typeof raw.historyLength === 'number' && Number.isFinite(raw.historyLength) && raw.historyLength > 0
		? raw.historyLength
		: undefined;

	if (intervalMinutes === undefined && historyDays === undefined) {
		return null;
	}
	return {
		...(intervalMinutes !== undefined ? { intervalMinutes } : {}),
		...(historyDays !== undefined ? { historyDays } : {}),
	};
}

/**
 * 在当前 Obsidian 设置窗口中跳转到指定内置设置页（仅导航，不修改任何开关或配置）
 */
export function openObsidianSettingsTab(app: unknown, tabId: 'file-recovery' | 'core-plugins'): boolean {
	if (!app || typeof app !== 'object') return false;
	const setting = (app as {
		setting?: {
			open?: () => void;
			openTabById?: (id: string) => void;
		};
	}).setting;
	if (!setting || typeof setting.openTabById !== 'function') {
		return false;
	}
	try {
		setting.open?.();
		setting.openTabById(tabId);
		return true;
	} catch (err) {
		Logger.warn(`[ObsidianInternals] 无法打开设置页 ${tabId}:`, err);
		return false;
	}
}
