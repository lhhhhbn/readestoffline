'use client';

import '@/utils/polyfill';
import i18n from '@/i18n/i18n';
import { useEffect, useRef } from 'react';
import { IconContext } from 'react-icons';
import { AuthProvider } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import WindowResizeHandles from '@/components/WindowResizeHandles';
import WindowOutline from '@/components/WindowOutline';
import { CSPostHogProvider } from '@/context/PHContext';
import { SyncProvider } from '@/context/SyncContext';
import { initSystemThemeListener, loadDataTheme } from '@/store/themeStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useCustomTextureStore } from '@/store/customTextureStore';
import { useSafeAreaInsets } from '@/hooks/useSafeAreaInsets';
import { useSettingsSync } from '@/hooks/useSettingsSync';
import { useDefaultIconSize } from '@/hooks/useResponsiveSize';
import { useBackgroundTexture } from '@/hooks/useBackgroundTexture';
import { useEinkMode } from '@/hooks/useEinkMode';
import { getLocale } from '@/utils/misc';
import { getDirFromUILanguage } from '@/utils/rtl';
import { getAndroidPatchedViewportContent } from '@/utils/viewport';
import { getLibraryViewSettings } from '@/helpers/settings';
import { DropdownProvider } from '@/context/DropdownContext';
import { CommandPaletteProvider, CommandPalette } from '@/components/command-palette';
import AtmosphereOverlay from '@/components/AtmosphereOverlay';
import AppLockScreen from '@/components/AppLockScreen';
import CarMediaLibraryBridge from '@/components/CarMediaLibraryBridge';
import AppLockDialog from '@/components/settings/AppLockDialog';
import PassphrasePrompt from '@/components/PassphrasePrompt';
import { upgradeToKeychainIfAvailable } from '@/libs/crypto/passphrase';
import { cryptoSession } from '@/libs/crypto/session';
import { useAppLockStore } from '@/store/appLockStore';
import { initSettingsSync } from '@/services/sync/replicaSettingsSync';
import { isTauriAppPlatform } from '@/services/environment';
import {
  buildTrayMenuLabels,
  captureAndSaveReaderWindowBounds,
  FULLSCREEN_CHANGE_EVENT,
  loadSavedReaderWindowBounds,
  tauriHandleExitFullScreen,
  tauriHandleToggleFullScreen,
  tauriSyncMinimizeToTray,
} from '@/utils/window';
import { eventDispatcher } from '@/utils/event';

const Providers = ({ children }: { children: React.ReactNode }) => {
  const { envConfig, appService } = useEnv();
  const { applyUILanguage } = useSettingsStore();
  const traySettingsLoadedRef = useRef(false);
  const { applyBackgroundTexture } = useBackgroundTexture();
  const { applyEinkMode } = useEinkMode();
  const {
    isInitialized: isLockInitialized,
    isUnlocked,
    initialize: initializeAppLock,
  } = useAppLockStore();
  const iconSize = useDefaultIconSize();
  useSafeAreaInsets(); // Initialize safe area insets
  useSettingsSync(); // Adopt global settings broadcast by other windows (#4580)

  useEffect(() => {
    const handlerLanguageChanged = (lng: string) => {
      document.documentElement.lang = lng;
      // Set RTL class on document for targeted styling without affecting layout
      const dir = getDirFromUILanguage();
      if (dir === 'rtl') {
        document.documentElement.classList.add('ui-rtl');
      } else {
        document.documentElement.classList.remove('ui-rtl');
      }
      if (isTauriAppPlatform() && appService?.isWindowsApp && traySettingsLoadedRef.current) {
        const current = useSettingsStore.getState().settings;
        void tauriSyncMinimizeToTray(
          !!current.minimizeToTray,
          current.minimizeToTrayBehavior ?? 'close',
          buildTrayMenuLabels((key) => i18n.t(key, { defaultValue: key })),
        );
      }
    };

    const locale = getLocale();
    handlerLanguageChanged(locale);
    i18n.on('languageChanged', handlerLanguageChanged);
    return () => {
      i18n.off('languageChanged', handlerLanguageChanged);
    };
  }, [appService?.isWindowsApp]);

  useEffect(() => {
    loadDataTheme();
    if (appService) {
      initSystemThemeListener(appService);
      // Windows: the main window is created hidden and only mapped once the
      // themed page is painted (the shell listens for this event) — see
      // lib.rs. Other platforms ignore it.
      import('@tauri-apps/api/event')
        .then(({ emit }) => {
          // Emit only after the themed frame has actually been painted
          // (two rAFs = one full render). Hidden windows never fire rAF,
          // so race a short fallback timer — beyond it, the page is
          // painted anyway and emitting immediately is the pre-existing
          // verified behavior.
          const painted = new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          });
          Promise.race([painted, new Promise<void>((r) => setTimeout(r, 100))]).then(() =>
            emit('window-themed').catch(() => {}),
          );
        })
        .catch(() => {});
      appService.loadSettings().then(async (settings) => {
        const globalViewSettings = settings.globalViewSettings;
        applyUILanguage(globalViewSettings.uiLanguage);
        // Seed the customTextureStore with the disk-loaded textures (preserving
        // their saved ids) so the boot-time applyBackgroundTexture below can
        // resolve a custom textureId. Without this, the store is empty until
        // ThemePanel or the replica-pull seed runs — and the in-hook addTexture
        // fallback re-derives the id from name, which mismatches whenever the
        // saved id wasn't computed from the current name (legacy imports,
        // cross-device sync, name-based id collisions).
        if (settings.customTextures?.length) {
          useCustomTextureStore.getState().setTextures(settings.customTextures);
        }
        // The app boots onto the library, so apply the library background
        // (which inherits the reader/global texture until decoupled). The
        // reader re-applies its own texture when a book opens (issue #4743).
        applyBackgroundTexture(envConfig, getLibraryViewSettings(settings));
        if (globalViewSettings.isEink) {
          applyEinkMode(true);
        }
        // Initialize the app-lock gate from on-disk settings. Until
        // this runs, the gate renders nothing — guarantees the
        // library can't flash on screen before the lock screen does.
        initializeAppLock({
          enabled: !!settings.pinCodeEnabled,
          hash: settings.pinCodeHash,
          salt: settings.pinCodeSalt,
          biometricUnlockEnabled: !!settings.biometricUnlockEnabled,
        });
        // Subscribe the bundled-settings publisher to settingsStore
        // changes, AFTER priming the publish snapshot from the just-
        // loaded disk settings. Without this priming, the very first
        // setSettings(disk_default) at boot (typically from library
        // page's initLibrary) would diff every whitelisted field
        // against `undefined`, treat them all as "new", and push the
        // local defaults to the server with a fresh HLC — overwriting
        // the cross-device authoritative values another device set.
        // Idempotent — safe to call on remount.
        initSettingsSync(settings);
        if (isTauriAppPlatform() && appService.isWindowsApp) {
          traySettingsLoadedRef.current = true;
          void tauriSyncMinimizeToTray(
            !!settings.minimizeToTray,
            settings.minimizeToTrayBehavior ?? 'close',
            buildTrayMenuLabels((key) => i18n.t(key, { defaultValue: key })),
          );
        }
      });
    }
  }, [
    envConfig,
    appService,
    applyUILanguage,
    applyBackgroundTexture,
    applyEinkMode,
    initializeAppLock,
  ]);

  // Sync-passphrase boot path: upgrade the passphrase store from
  // ephemeral to OS keychain on Tauri (probe is async — must run after
  // the platform check resolves), then attempt a silent unlock from
  // the saved passphrase. Failures are silent — the gate prompts on
  // first encrypted-field operation if we couldn't restore.
  useEffect(() => {
    void (async () => {
      await upgradeToKeychainIfAvailable();
      await cryptoSession.tryRestoreFromStore();
    })();
  }, []);

  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (!meta) return;
    const updated = getAndroidPatchedViewportContent(navigator.userAgent, meta.content);
    if (updated) meta.content = updated;
  }, []);

  // Windows: reveal hidden reader windows smoothly once painted, persist their
  // bounds on move/resize, and wire F11 (toggle fullscreen) + Esc (exit fullscreen)
  // for every focused Readest window.
  useEffect(() => {
    if (!isTauriAppPlatform() || !appService?.isWindowsApp) return;
    let disposed = false;
    let isFullscreen = false;
    let saveBoundsTimer: ReturnType<typeof setTimeout> | null = null;
    const unlisteners: Array<() => void> = [];

    const scheduleSaveBounds = () => {
      if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
      saveBoundsTimer = setTimeout(() => {
        saveBoundsTimer = null;
        void captureAndSaveReaderWindowBounds();
      }, 200);
    };

    const onFullscreenEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ fullscreen?: boolean }>).detail;
      if (typeof detail?.fullscreen === 'boolean') {
        isFullscreen = detail.fullscreen;
      }
    };
    window.addEventListener(FULLSCREEN_CHANGE_EVENT, onFullscreenEvent);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === 'F11') {
        e.preventDefault();
        e.stopPropagation();
        void tauriHandleToggleFullScreen();
      } else if (e.key === 'Escape' && isFullscreen) {
        e.preventDefault();
        e.stopPropagation();
        void tauriHandleExitFullScreen();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);

    const onIframeMessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        key?: string;
        ctrlKey?: boolean;
        altKey?: boolean;
        metaKey?: boolean;
        handled?: boolean;
      } | null;
      if (!data || data.type !== 'iframe-keydown' || data.ctrlKey || data.altKey || data.metaKey) {
        return;
      }
      if (data.key === 'F11' && !data.handled) {
        void tauriHandleToggleFullScreen();
      } else if (data.key === 'Escape' && isFullscreen) {
        void tauriHandleExitFullScreen();
      }
    };
    window.addEventListener('message', onIframeMessage);

    void import('@tauri-apps/api/window')
      .then(async ({ getCurrentWindow }) => {
        if (disposed) return;
        const win = getCurrentWindow();
        isFullscreen = await win.isFullscreen().catch(() => false);

        const syncFs = async () => {
          isFullscreen = await win.isFullscreen().catch(() => false);
        };

        const isReaderWin = win.label.startsWith('reader');
        if (isReaderWin) {
          // Reveal hidden Windows reader window only after theme & first paint
          // settle, eliminating the 800x600 / blank flash on book open.
          const painted = new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          });
          await Promise.race([painted, new Promise<void>((r) => setTimeout(r, 150))]);
          if (disposed) return;
          const saved = loadSavedReaderWindowBounds();
          if (saved?.maximized) {
            await win.maximize().catch(() => {});
          }
          await win.show().catch(() => {});
          await win.setFocus().catch(() => {});

          const unlistenMove = await win.onMoved(() => {
            scheduleSaveBounds();
          });
          if (disposed) unlistenMove();
          else unlisteners.push(unlistenMove);
        }

        const unlistenResize = await win.onResized(() => {
          void syncFs();
          if (isReaderWin) scheduleSaveBounds();
        });
        if (disposed) unlistenResize();
        else unlisteners.push(unlistenResize);
      })
      .catch(() => {});

    // Handle graceful quit initiated from the Windows system tray menu so
    // every open window flushes reading progress and stops narration before exit.
    void Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/core')])
      .then(async ([{ listen }, { invoke }]) => {
        if (disposed) return;
        const unlistenTrayQuit = await listen('readest-tray-quit-requested', async () => {
          try {
            await eventDispatcher.dispatch('quit-app');
          } finally {
            await invoke('confirm_tray_quit').catch(() => {});
          }
        });
        if (disposed) unlistenTrayQuit();
        else unlisteners.push(unlistenTrayQuit);
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
      window.removeEventListener(FULLSCREEN_CHANGE_EVENT, onFullscreenEvent);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('message', onIframeMessage);
      for (const unlisten of unlisteners) unlisten();
    };
  }, [appService?.isWindowsApp]);

  // Make sure appService is available in all children components
  if (!appService) return;

  // App-lock gate. While the lock store is uninitialized we render
  // nothing — without this guard the library would flash on screen
  // for a few hundred ms before `loadSettings` resolved and let the
  // lock store decide whether to lock.
  const showAppLockScreen = isLockInitialized && !isUnlocked;
  const appShellHidden = !isLockInitialized || !isUnlocked;

  return (
    <CSPostHogProvider>
      <CarMediaLibraryBridge />
      <AuthProvider>
        <IconContext.Provider value={{ size: `${iconSize}px` }}>
          <SyncProvider>
            <DropdownProvider>
              <CommandPaletteProvider>
                <div
                  aria-hidden={appShellHidden}
                  style={appShellHidden ? { display: 'none' } : undefined}
                >
                  {children}
                  <CommandPalette />
                  <AtmosphereOverlay />
                  <PassphrasePrompt />
                  <WindowResizeHandles />
                </div>
                <AppLockDialog />
                {showAppLockScreen && <AppLockScreen />}
                <WindowOutline />
              </CommandPaletteProvider>
            </DropdownProvider>
          </SyncProvider>
        </IconContext.Provider>
      </AuthProvider>
    </CSPostHogProvider>
  );
};

export default Providers;
