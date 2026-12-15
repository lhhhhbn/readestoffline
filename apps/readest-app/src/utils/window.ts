import { getAllWindows, getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, TauriEvent } from '@tauri-apps/api/event';
import { exit } from '@tauri-apps/plugin-process';
import { type as osType, version as osVersion } from '@tauri-apps/plugin-os';
import { AppService } from '@/types/system';
import type { MinimizeToTrayBehavior } from '@/types/settings';
import { useTrafficLightStore } from '@/store/trafficLightStore';
import { eventDispatcher } from './event';

const APP_NAME = 'Readest';
const READER_WINDOW_BOUNDS_KEY = 'readest_reader_window_bounds_v1';
export const FULLSCREEN_CHANGE_EVENT = 'readest-fullscreen-change';

export interface ReaderWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

const isValidBounds = (
  b: Partial<ReaderWindowBounds> | null | undefined,
): b is ReaderWindowBounds =>
  !!b &&
  typeof b.x === 'number' &&
  typeof b.y === 'number' &&
  typeof b.width === 'number' &&
  typeof b.height === 'number' &&
  Number.isFinite(b.x) &&
  Number.isFinite(b.y) &&
  Number.isFinite(b.width) &&
  Number.isFinite(b.height) &&
  b.width >= 400 &&
  b.height >= 300 &&
  b.x > -16000 &&
  b.y > -16000;

export const loadSavedReaderWindowBounds = (): ReaderWindowBounds | null => {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(READER_WINDOW_BOUNDS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ReaderWindowBounds>;
    return isValidBounds(parsed)
      ? {
          x: Math.round(parsed.x),
          y: Math.round(parsed.y),
          width: Math.round(parsed.width),
          height: Math.round(parsed.height),
          maximized: !!parsed.maximized,
        }
      : null;
  } catch {
    return null;
  }
};

export const saveReaderWindowBounds = (bounds: ReaderWindowBounds): void => {
  if (!isValidBounds(bounds)) return;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(READER_WINDOW_BOUNDS_KEY, JSON.stringify(bounds));
    }
  } catch {
    // Ignore storage quota/access errors.
  }
};

/**
 * Snapshot the current reader window's logical position/size and persist it.
 * Skips minimized/fullscreen states; when maximized, preserves the last
 * non-maximized bounds and records `maximized: true`.
 */
export const captureAndSaveReaderWindowBounds = async (): Promise<void> => {
  try {
    const win = getCurrentWindow();
    if (!win.label.startsWith('reader')) return;
    const [minimized, fullscreen, maximized] = await Promise.all([
      win.isMinimized(),
      win.isFullscreen(),
      win.isMaximized(),
    ]);
    if (minimized || fullscreen) return;
    if (maximized) {
      const prev = loadSavedReaderWindowBounds();
      if (prev) {
        saveReaderWindowBounds({ ...prev, maximized: true });
      } else {
        saveReaderWindowBounds({ x: 80, y: 60, width: 1280, height: 800, maximized: true });
      }
      return;
    }
    const [factor, pos, size] = await Promise.all([
      win.scaleFactor(),
      win.outerPosition(),
      win.innerSize(),
    ]);
    if (!factor || factor <= 0) return;
    const width = Math.round(size.width / factor);
    const height = Math.round(size.height / factor);
    const x = Math.round(pos.x / factor);
    const y = Math.round(pos.y / factor);
    saveReaderWindowBounds({ x, y, width, height, maximized: false });
  } catch {
    // Ignore transient Tauri window query errors during teardown.
  }
};

const emitFullscreenChange = (fullscreen: boolean) => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(FULLSCREEN_CHANGE_EVENT, { detail: { fullscreen } }));
  }
};

/**
 * The OS window title, e.g. `Readest - The Hobbit`. It is never drawn in the
 * UI — desktop windows are either decorationless (Windows/Linux) or hide their
 * title text (the macOS overlay title bar) — but window switchers and screen
 * readers announce it, so it has to name the open book to tell windows apart.
 */
export const formatAppWindowTitle = (bookTitle?: string) => {
  const title = bookTitle?.trim();
  return title ? `${APP_NAME} - ${title}` : APP_NAME;
};

/**
 * Whether this webview is the window the OS launched the app into.
 *
 * Cold-start deep links belong to that window alone. tauri-plugin-deep-link
 * keeps the launch URL in process-global state for the whole session — macOS
 * replaces it on every `RunEvent::Opened` and nothing ever clears it — so
 * `getCurrent()` keeps returning it long after the link was acted on. The
 * consume-once guards on the JS side are per-webview (a module flag, a
 * sessionStorage key), so every window the app spawns itself (`reader-N` from
 * showReaderWindow / showLibraryWindow) starts out believing the stale URL is
 * its own cold start and hijacks whatever the user actually opened (#6104).
 * Those windows carry their own intent in their URL, so they never need it.
 */
export const isMainAppWindow = () => {
  try {
    return getCurrentWindow().label === 'main';
  } catch {
    // No Tauri window API (web build): nothing spawns extra webviews there.
    return true;
  }
};

// Windows 10 renders the native shadow of an undecorated window as a 1px
// border on the left, right and bottom edges but not the top, which reads as
// a broken frame (tauri-apps/tauri#13134). Windows 11 draws a uniform border,
// so only there is the shadow worth keeping. Keep in sync with
// `undecorated_shadow_is_symmetric` in src-tauri/src/lib.rs.
const WINDOWS_11_BUILD = 22000;

const undecoratedShadowIsSymmetric = (appService: AppService) => {
  if (!appService.isWindowsApp) return true;
  const build = parseInt(osVersion().split('.')[2] ?? '', 10);
  return Number.isNaN(build) ? true : build >= WINDOWS_11_BUILD;
};

/**
 * Whether the window's own frame fails to give it a visible edge, so the
 * client area has to draw one. On Windows 10 the native shadow is off (see
 * above) and the OS draws nothing else, leaving the window floating without a
 * border against a light desktop.
 */
export const windowNeedsClientOutline = (appService: AppService) =>
  appService.isWindowsApp && !undecoratedShadowIsSymmetric(appService);

export const tauriSetWindowTitle = async (bookTitle?: string) => {
  const title = formatAppWindowTitle(bookTitle);
  // On macOS a new title makes AppKit re-lay out the title bar and restore
  // its standard 28pt container, dropping the traffic lights to their
  // default spot — 8pt above where our header centers them — or bringing
  // them back on screen where the reader had hidden them. Every page sets
  // the title on mount, and a correction sent from here lands an IPC
  // round-trip later, after that default has already been painted, so the
  // buttons flicked between the two positions on each navigation (#6222).
  // The native command sets the title and re-applies our layout in one
  // main-thread pass, so the default is never drawn.
  if (useTrafficLightStore.getState().appService?.hasTrafficLight) {
    await invoke('set_window_title', { title });
    return;
  }
  await getCurrentWindow().setTitle(title);
};

let cachedTauriLogicalPosition: { x: number; y: number } | null = null;
let positionCacheInitStarted = false;

export const getCachedTauriWindowLogicalPosition = () => cachedTauriLogicalPosition;

export const ensureTauriWindowPositionCache = () => {
  if (positionCacheInitStarted) return;
  positionCacheInitStarted = true;
  const refresh = async () => {
    try {
      cachedTauriLogicalPosition = await tauriGetWindowLogicalPosition();
    } catch {
      // ignore
    }
  };
  void refresh();
  try {
    const win = getCurrentWindow();
    void win.onMoved(() => {
      void refresh();
    });
    void win.onResized(() => {
      void refresh();
    });
  } catch {
    // ignore in non-tauri test environments
  }
};

export const tauriGetWindowLogicalPosition = async () => {
  const currentWindow = getCurrentWindow();
  const factor = await currentWindow.scaleFactor();
  const physicalPos = await currentWindow.outerPosition();
  const pos = { x: physicalPos.x / factor, y: physicalPos.y / factor };
  cachedTauriLogicalPosition = pos;
  return pos;
};

export const tauriHandleMinimize = async () => {
  getCurrentWindow().minimize();
};

// workaround to reset transparent background when toggling fullscreen/maximize
const linuxWindowRestoreTransparentBg = async () => {
  const currentSize = await getCurrentWindow().innerSize();
  currentSize.width -= 1;
  currentSize.height -= 1;
  await getCurrentWindow().setSize(currentSize);
  setTimeout(async () => {
    const currentSize = await getCurrentWindow().innerSize();
    currentSize.width += 1;
    currentSize.height += 1;
    await getCurrentWindow().setSize(currentSize);
  }, 100);
};

export const tauriHandleToggleMaximize = async () => {
  const currentWindow = getCurrentWindow();
  const isFullscreen = await currentWindow.isFullscreen();
  if (isFullscreen) {
    await currentWindow.setFullscreen(false);
    await currentWindow.unmaximize();
  } else {
    await currentWindow.toggleMaximize();
  }
  if ((await osType()) === 'linux') {
    linuxWindowRestoreTransparentBg();
  }
};

export const tauriHandleClose = async () => {
  getCurrentWindow().close();
};

export const tauriHandleOnCloseWindow = async (callback: () => void) => {
  const currentWindow = getCurrentWindow();
  return await currentWindow.onCloseRequested(async (event) => {
    event.preventDefault();
    const platform = await osType();
    // On macOS, the main window's close is intercepted by the Rust backend
    // to hide the window (close-to-hide), keeping the app in the dock. Skip
    // the in-app cleanup — the user is just minimizing the window and
    // expects the active book to still be there when the window reopens.
    if (currentWindow.label === 'main' && platform === 'macos') {
      return;
    }
    // On Windows, when the resident tray daemon intercepted CloseRequested
    // and hid this window (main or the last visible reader window), skip
    // teardown and destruction so the open book/library stays intact in tray.
    if (platform === 'windows') {
      const hiddenInTray = await invoke<boolean>('is_window_hidden_in_tray', {
        label: currentWindow.label,
      }).catch(() => false);
      if (hiddenInTray) {
        return;
      }
    }
    await callback();
    if (currentWindow.label.startsWith('reader')) {
      await captureAndSaveReaderWindowBounds();
      await emitTo('main', 'close-reader-window', { label: currentWindow.label });
      setTimeout(() => currentWindow.destroy(), 300);
    } else if (currentWindow.label === 'main') {
      await currentWindow.destroy();
    }
  });
};

// Whether the window was maximized when it last entered fullscreen, so the
// maximized state survives a fullscreen round-trip on Windows.
let wasMaximizedBeforeFullscreen = false;
let fullscreenToggleInFlight = false;

export const tauriHandleExitFullScreen = async (): Promise<boolean> => {
  if (fullscreenToggleInFlight) return false;
  fullscreenToggleInFlight = true;
  try {
    const platform = await osType();
    if (platform === 'android' || platform === 'ios') return false;
    const currentWindow = getCurrentWindow();
    const isFullscreen = await currentWindow.isFullscreen();
    if (!isFullscreen) return false;
    await currentWindow.setFullscreen(false);
    if (wasMaximizedBeforeFullscreen) {
      wasMaximizedBeforeFullscreen = false;
      await currentWindow.maximize();
    }
    emitFullscreenChange(false);
    if (platform === 'linux') {
      linuxWindowRestoreTransparentBg();
    }
    return true;
  } finally {
    fullscreenToggleInFlight = false;
  }
};

export const tauriHandleToggleFullScreen = async () => {
  if (fullscreenToggleInFlight) return;
  fullscreenToggleInFlight = true;
  try {
    // Reader/library shortcuts also run on mobile, where Tauri does not
    // register the desktop fullscreen commands (READEST-10K).
    const platform = await osType();
    if (platform === 'android' || platform === 'ios') return;

    const currentWindow = getCurrentWindow();
    const isFullscreen = await currentWindow.isFullscreen();
    // Toggle fullscreen regardless of the maximized state. Previously a maximized
    // window was only unmaximized here, so the fullscreen button did nothing when
    // the window was maximized, which is always the case on mobile shells like
    // Phosh and common on Windows (issue #4034).
    if (isFullscreen) {
      await currentWindow.setFullscreen(false);
      if (wasMaximizedBeforeFullscreen) {
        wasMaximizedBeforeFullscreen = false;
        await currentWindow.maximize();
      }
      emitFullscreenChange(false);
    } else {
      // On Windows, tao keeps the WS_MAXIMIZE style when a maximized window
      // enters borderless fullscreen, so Windows clamps the window to the work
      // area and the taskbar stays visible but unclickable (issue #5295).
      // Unmaximize first and restore the maximized state on exit. Other
      // platforms must keep entering fullscreen straight from the maximized
      // state (Phosh windows are always maximized).
      wasMaximizedBeforeFullscreen = platform === 'windows' && (await currentWindow.isMaximized());
      if (wasMaximizedBeforeFullscreen) {
        await currentWindow.unmaximize();
      }
      await currentWindow.setFullscreen(true);
      emitFullscreenChange(true);
    }
    if (platform === 'linux') {
      linuxWindowRestoreTransparentBg();
    }
  } finally {
    fullscreenToggleInFlight = false;
  }
};

// The web build has no native window, so its fullscreen is the browser's
// Fullscreen API: on a phone there is no F11 to reach it otherwise (#6892).
// Native mobile webviews don't implement it.
export const canToggleFullScreen = (appService: AppService | null) =>
  !!appService?.hasWindow || (appService?.appPlatform === 'web' && !!document.fullscreenEnabled);

export const toggleFullScreen = async (appService: AppService | null) => {
  if (appService?.hasWindow) return tauriHandleToggleFullScreen();
  try {
    // Requested before any await, while the tap still counts as user activation.
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch (error) {
    console.warn('Failed to toggle fullscreen:', error);
  }
};

export const tauriHandleSetAlwaysOnTop = async (isAlwaysOnTop: boolean) => {
  const windows = await getAllWindows();
  await Promise.all(windows.map((w) => w.setAlwaysOnTop(isAlwaysOnTop)));
};

export const tauriGetAlwaysOnTop = async () => {
  const currentWindow = getCurrentWindow();
  return await currentWindow.isAlwaysOnTop();
};

export const tauriHandleOnWindowFocus = async (callback: () => void) => {
  const currentWindow = getCurrentWindow();
  return currentWindow.listen(TauriEvent.WINDOW_FOCUS, async () => {
    await callback();
  });
};

export interface TrayMenuLabels {
  tooltip: string;
  showAll: string;
  hideAll: string;
  quit: string;
}

export const buildTrayMenuLabels = (t: (key: string) => string): TrayMenuLabels => ({
  tooltip: APP_NAME,
  showAll: t('Show All Windows'),
  hideAll: t('Hide All Windows'),
  quit: t('Quit Readest'),
});

export const tauriSyncMinimizeToTray = async (
  enabled: boolean,
  behavior?: MinimizeToTrayBehavior,
  labels?: TrayMenuLabels,
) => {
  try {
    if ((await osType()) !== 'windows') return;
    await invoke('set_minimize_to_tray', {
      enabled,
      behavior,
      labels,
    });
  } catch (error) {
    console.warn('Failed to sync Windows tray setting:', error);
  }
};

export const tauriQuitApp = async () => {
  await eventDispatcher.dispatch('quit-app');
  try {
    if ((await osType()) === 'windows') {
      await invoke('quit_app_from_tray');
      return;
    }
  } catch {
    // Fall back to plugin-process exit below.
  }
  await exit(0);
};
