import { useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { isTauriAppPlatform } from '@/services/environment';
import { ingestFile } from '@/services/ingestService';
import {
  deleteBrowserDownloadFile,
  extractWebBrowserArchive,
  isBookArchiveDownload,
  isSupportedBookDownload,
  setWebBrowserStatus,
  subscribeWebBrowserDiagEvents,
  subscribeWebBrowserDownloadProgress,
  subscribeWebBrowserDownloads,
  subscribeWebBrowserStateEvents,
  type WebBrowserDownload,
  type WebBrowserStateEvent,
} from '@/services/webBrowser/webBrowser';
import { useBrowserStore, type SearchEngineId } from '@/services/webBrowser/browserStore';
import { diagLog } from '@/utils/diagnosticLogger';
import { eventDispatcher } from '@/utils/event';
import { useTranslation } from './useTranslation';

/**
 * Imports files downloaded inside the in-app web browser (#5775), syncs
 * browser state events (bookmarks, history, search engine, desktop mode),
 * and mirrors download outcomes into the browser chrome.
 */
export function useWebBrowserDownloads() {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { user } = useAuth();
  const searchParams = useSearchParams();

  const handleStateEvent = useCallback((event: WebBrowserStateEvent) => {
    const store = useBrowserStore.getState();
    diagLog('web-browser', `state:${event.kind}`, {
      url: event.url,
      searchEngineId: event.searchEngineId,
      desktopMode: event.desktopMode,
    });
    switch (event.kind) {
      case 'history-visit':
        if (event.url) store.recordHistory(event.title || event.url, event.url);
        break;
      case 'bookmark-add':
        if (event.url) store.addBookmark(event.title || event.url, event.url);
        break;
      case 'bookmark-remove':
        if (event.url) store.removeBookmarkByUrl(event.url);
        break;
      case 'history-clear':
        store.clearHistory('all');
        break;
      case 'search-engine-change':
        if (event.searchEngineId) {
          store.updateSettings({
            searchEngineId: event.searchEngineId as SearchEngineId,
          });
        }
        break;
      case 'desktop-mode-change':
        if (typeof event.desktopMode === 'boolean') {
          store.updateSettings({ desktopMode: event.desktopMode });
        }
        break;
      case 'open-settings': {
        const { setRequestedPanel, setSettingsDialogOpen } = useSettingsStore.getState();
        setRequestedPanel('Browser');
        setSettingsDialogOpen(true);
        break;
      }
      case 'credential-save':
        if (event.url && event.username && event.password) {
          store.saveCredential(event.url, event.username, event.password);
        }
        break;
    }
  }, []);

  const handleDownload = useCallback(
    async (download: WebBrowserDownload) => {
      if (!appService) return;
      const { filename } = download;
      const browserStore = useBrowserStore.getState();
      const browserSettings = browserStore.settings;

      diagLog('web-browser', 'download-received', {
        filename,
        success: download.success,
        size: download.size,
        autoImport: browserSettings.autoImportDownloads,
        deleteAfterImport: browserSettings.deleteAfterImport,
      });

      if (!download.success) {
        browserStore.recordDownload({
          filename,
          url: download.url,
          path: download.path,
          size: download.size,
          status: 'failed',
        });
        await setWebBrowserStatus({ state: 'failed', filename });
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: download.error || _('Download failed'),
          timeout: 3500,
        });
        return;
      }

      if (!isSupportedBookDownload(filename)) {
        browserStore.recordDownload({
          filename,
          url: download.url,
          path: download.path,
          size: download.size,
          status: 'downloaded',
        });
        await setWebBrowserStatus({ state: 'unsupported', filename });
        return;
      }

      if (!browserSettings.autoImportDownloads) {
        browserStore.recordDownload({
          filename,
          url: download.url,
          path: download.path,
          size: download.size,
          status: 'downloaded',
        });
        diagLog('web-browser', 'download-auto-import-skipped', { filename });
        await setWebBrowserStatus({ state: 'downloaded', filename });
        eventDispatcher.dispatch('toast', {
          type: 'info',
          message: _('Downloaded {{filename}}', { filename }),
          timeout: 3000,
        });
        return;
      }

      await setWebBrowserStatus({ state: 'importing', filename });
      try {
        const { settings } = useSettingsStore.getState();
        const groupId = searchParams?.get('group') || undefined;
        const groupName = groupId
          ? useLibraryStore.getState().library.find((b) => b.groupId === groupId)?.groupName
          : undefined;
        const extracted = isBookArchiveDownload(filename)
          ? browserSettings.downloadDir
            ? await extractWebBrowserArchive(download.path, browserSettings.downloadDir)
            : await extractWebBrowserArchive(download.path)
          : [];
        const filesToImport = extracted.length ? extracted : [download.path];
        let lastBookHash: string | undefined;
        for (const file of filesToImport) {
          const { library } = useLibraryStore.getState();
          const book = await ingestFile(
            { file, books: library, groupId, groupName },
            { appService, settings, isLoggedIn: !!user },
          );
          if (!book) throw new Error(_('Import produced no book'));
          lastBookHash = book.hash;
          await useLibraryStore.getState().updateBooks(envConfig, [book]);
          await setWebBrowserStatus({ state: 'added', filename, bookHash: book.hash });
          eventDispatcher.dispatch('toast', {
            type: 'success',
            message: _('Saved “{{title}}” to your library.', { title: book.title || filename }),
            timeout: 3000,
          });
        }
        browserStore.recordDownload({
          filename,
          url: download.url,
          path: download.path,
          size: download.size,
          status: 'imported',
          bookHash: lastBookHash,
        });
        if (browserSettings.deleteAfterImport) {
          for (const file of filesToImport) {
            try {
              await deleteBrowserDownloadFile(file, browserSettings.downloadDir || undefined);
              diagLog('web-browser', 'download-deleted-after-import', { file });
            } catch (delErr) {
              diagLog(
                'web-browser',
                'download-delete-after-import-error',
                { file, error: delErr instanceof Error ? delErr.message : String(delErr) },
                undefined,
                'warn',
              );
            }
          }
        }
      } catch (err) {
        browserStore.recordDownload({
          filename,
          url: download.url,
          path: download.path,
          size: download.size,
          status: 'failed',
        });
        diagLog(
          'web-browser',
          'download-import-error',
          { filename, error: err instanceof Error ? err.message : String(err) },
          undefined,
          'error',
        );
        await setWebBrowserStatus({ state: 'failed', filename });
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: err instanceof Error ? err.message : _('Import failed'),
          timeout: 3500,
        });
      }
    },
    [appService, envConfig, user, searchParams, _],
  );

  // Register once per appService; dispatch to the latest handler.
  const handlerRef = useRef(handleDownload);
  handlerRef.current = handleDownload;
  const stateHandlerRef = useRef(handleStateEvent);
  stateHandlerRef.current = handleStateEvent;

  useEffect(() => {
    if (!isTauriAppPlatform() || !appService) return;
    let disposeDownloads: (() => void) | null = null;
    let disposeProgress: (() => void) | null = null;
    let disposeState: (() => void) | null = null;
    let disposeDiag: (() => void) | null = null;
    let cancelled = false;
    const isMobile = !!appService.isMobileApp;

    subscribeWebBrowserDownloads(isMobile, (download) => {
      void handlerRef.current(download);
    })
      .then((fn) => {
        if (cancelled) fn();
        else disposeDownloads = fn;
      })
      .catch((err) => {
        console.warn('[browser] failed to subscribe to web browser downloads', err);
      });

    subscribeWebBrowserDownloadProgress(isMobile, (task) => {
      useBrowserStore.getState().upsertDownloadTask(task);
    })
      .then((fn) => {
        if (cancelled) fn();
        else disposeProgress = fn;
      })
      .catch((err) => {
        console.warn('[browser] failed to subscribe to web browser download progress', err);
      });

    subscribeWebBrowserStateEvents(isMobile, (event) => {
      stateHandlerRef.current(event);
    })
      .then((fn) => {
        if (cancelled) fn();
        else disposeState = fn;
      })
      .catch((err) => {
        console.warn('[browser] failed to subscribe to web browser state events', err);
      });

    subscribeWebBrowserDiagEvents(isMobile, (ev) => {
      diagLog('web-browser', `native:${ev.event}`, ev.data, undefined, ev.level);
    })
      .then((fn) => {
        if (cancelled) fn();
        else disposeDiag = fn;
      })
      .catch((err) => {
        console.warn('[browser] failed to subscribe to web browser diag events', err);
      });

    return () => {
      cancelled = true;
      disposeDownloads?.();
      disposeProgress?.();
      disposeState?.();
      disposeDiag?.();
    };
  }, [appService]);
}
