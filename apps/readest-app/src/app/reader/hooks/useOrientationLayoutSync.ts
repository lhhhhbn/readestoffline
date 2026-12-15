import { useEffect, useRef } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { getStyles } from '@/utils/style';
import { getMaxInlineSize } from '@/utils/config';
import { getCurrentRendererLayout } from '@/hooks/useDuoPose';
import { applyPageTurnAttributes } from '@/app/reader/hooks/useCapturedTurn';
import {
  applyOrientationProfileToViewSettings,
  extractOrientationLayoutProfile,
  getScreenOrientation,
  type ScreenOrientationKind,
} from '@/utils/orientationLayout';
import type { ViewSettings } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

export const useOrientationLayoutSync = () => {
  const { envConfig, appService } = useEnv();
  const isMobile = Boolean(appService?.isMobile || appService?.isMobileApp);
  const lastOrientationRef = useRef<ScreenOrientationKind>(getScreenOrientation());

  useEffect(() => {
    if (!isMobile) return;

    const applyToRenderer = (
      bookKey: string,
      nextViewSettings: ViewSettings,
      isFixedLayout: boolean,
    ) => {
      const { getView } = useReaderStore.getState();
      const { getBookData } = useBookDataStore.getState();
      const view = getView(bookKey);
      const bookData = getBookData(bookKey);
      if (!view?.renderer) return;

      view.renderer.setStyles?.(getStyles(nextViewSettings));
      view.renderer.setAttribute('gap', `${nextViewSettings.gapPercent}%`);
      if (nextViewSettings.columnGapPx > 0) {
        view.renderer.setAttribute('column-gap', `${nextViewSettings.columnGapPx}px`);
      } else {
        view.renderer.removeAttribute('column-gap');
      }

      if (isFixedLayout) {
        if (bookData?.bookDoc?.rendition) {
          bookData.bookDoc.rendition.spread = nextViewSettings.spreadMode;
        }
        view.renderer.setAttribute('flow', nextViewSettings.scrolled ? 'scrolled' : 'paginated');
        view.renderer.setAttribute(
          'scroll-direction',
          nextViewSettings.scrolledDirection === 'horizontal' ? 'horizontal' : 'vertical',
        );
        view.renderer.setAttribute('spread', nextViewSettings.spreadMode);
        applyPageTurnAttributes(view, nextViewSettings, true);
      } else {
        const rendererLayout = getCurrentRendererLayout(nextViewSettings);
        view.renderer.setAttribute('max-column-count', `${nextViewSettings.maxColumnCount}`);
        view.renderer.setAttribute(
          'max-inline-size',
          `${getMaxInlineSize(nextViewSettings) || rendererLayout.maxInlineSize}px`,
        );
        view.renderer.setAttribute('max-block-size', `${nextViewSettings.maxBlockSize}px`);
      }
    };

    const syncForOrientation = (nextOrientation: ScreenOrientationKind, isRotation: boolean) => {
      const { settings, setSettings, saveSettings } = useSettingsStore.getState();
      const { bookKeys, getViewSettings, setViewSettings } = useReaderStore.getState();
      const { getBookData, getConfig, saveConfig } = useBookDataStore.getState();
      const separateEnabled = Boolean(settings.separateOrientationLayout);
      const prevOrientation = lastOrientationRef.current;

      let updatedSettings: SystemSettings = settings;
      let settingsChanged = false;

      if (separateEnabled) {
        // Seed previous orientation profile on first rotation if missing so we don't lose current settings.
        if (
          isRotation &&
          prevOrientation !== nextOrientation &&
          !settings.orientationLayouts?.[prevOrientation]
        ) {
          const primaryBookKey = bookKeys[0];
          const primaryView = primaryBookKey
            ? getViewSettings(primaryBookKey)
            : settings.globalViewSettings;
          const primaryBook = primaryBookKey ? getBookData(primaryBookKey) : undefined;
          const primaryIsFixed = Boolean(
            primaryBook?.isFixedLayout ||
              primaryBook?.bookDoc?.rendition?.layout === 'pre-paginated',
          );
          const seededPrev = extractOrientationLayoutProfile(
            primaryView ?? settings.globalViewSettings,
            settings.orientationLayouts?.[prevOrientation],
            primaryIsFixed ? primaryBook?.book?.format : null,
            prevOrientation,
            isMobile,
          );
          updatedSettings = {
            ...updatedSettings,
            orientationLayouts: {
              ...(updatedSettings.orientationLayouts ?? {}),
              [prevOrientation]: seededPrev,
            },
          };
          settingsChanged = true;
        }

        const targetProfile = updatedSettings.orientationLayouts?.[nextOrientation];
        if (targetProfile) {
          const { nextViewSettings: nextGlobal, changed: globalChanged } =
            applyOrientationProfileToViewSettings(
              updatedSettings.globalViewSettings,
              targetProfile,
              {
                orientation: nextOrientation,
                isMobile,
                isFixedLayout: false,
              },
            );
          if (globalChanged) {
            updatedSettings = {
              ...updatedSettings,
              globalViewSettings: nextGlobal,
            };
            settingsChanged = true;
          }
        }
      }

      const targetProfile = separateEnabled
        ? updatedSettings.orientationLayouts?.[nextOrientation]
        : undefined;

      for (const bookKey of bookKeys) {
        const currentViewSettings = getViewSettings(bookKey);
        if (!currentViewSettings) continue;
        const bookData = getBookData(bookKey);
        const isFixedLayout = Boolean(
          bookData?.isFixedLayout || bookData?.bookDoc?.rendition?.layout === 'pre-paginated',
        );
        const { nextViewSettings, changed } = applyOrientationProfileToViewSettings(
          currentViewSettings,
          targetProfile,
          {
            orientation: nextOrientation,
            isMobile,
            isFixedLayout,
            bookFormat: bookData?.book?.format,
          },
        );
        if (!changed) continue;

        setViewSettings(bookKey, nextViewSettings);
        applyToRenderer(bookKey, nextViewSettings, isFixedLayout);

        const config = getConfig(bookKey);
        if (config) {
          config.viewSettings = { ...config.viewSettings, ...nextViewSettings };
          void saveConfig(envConfig, bookKey, config, updatedSettings);
        }
      }

      if (settingsChanged) {
        setSettings(updatedSettings);
        void saveSettings(envConfig, updatedSettings);
      }

      lastOrientationRef.current = nextOrientation;
    };

    const handleOrientationCheck = () => {
      const nextOrientation = getScreenOrientation();
      if (nextOrientation === lastOrientationRef.current) return;
      syncForOrientation(nextOrientation, true);
    };

    window.addEventListener('resize', handleOrientationCheck);
    window.addEventListener('orientationchange', handleOrientationCheck);
    return () => {
      window.removeEventListener('resize', handleOrientationCheck);
      window.removeEventListener('orientationchange', handleOrientationCheck);
    };
  }, [envConfig, isMobile]);
};
