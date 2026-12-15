/**
 * In-app web browser as a book source (#5775).
 *
 * `openWebBrowser` resolves when the user closes the browser. Files the
 * user downloads inside it arrive as `web-browser-download` events on
 * every platform (a Tauri window event on desktop, a native-bridge plugin
 * event on mobile); `useWebBrowserDownloads` imports them and reports the
 * outcome back to the browser chrome through `setWebBrowserStatus`.
 */

import { addPluginListener, invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { SUPPORTED_BOOK_EXTS } from '@/services/constants';
import { diagLog, diagNow } from '@/utils/diagnosticLogger';
import type { WebBrowserOptions } from './webBrowserOptions';
import type { ClearBrowsingDataRange, ClearBrowsingDataTypes } from './browserStore';

export const WEB_BROWSER_DOWNLOAD_EVENT = 'web-browser-download';
export const WEB_BROWSER_DOWNLOAD_PROGRESS_EVENT = 'web-browser-download-progress';
export const WEB_BROWSER_STATE_EVENT = 'web-browser-state';
export const WEB_BROWSER_DIAG_EVENT = 'web-browser-diag';

export interface BrowserDownloadTask {
  id: string;
  url: string;
  filename: string;
  path: string;
  downloadDir: string;
  totalBytes?: number;
  downloadedBytes: number;
  status: 'downloading' | 'paused' | 'completed' | 'cancelled' | 'failed';
  error?: string;
  createdAt: number;
}

export interface WebBrowserDiagEvent {
  event: string;
  level?: 'error' | 'warn' | 'info' | 'debug' | 'trace';
  data?: Record<string, unknown>;
}

export interface WebBrowserDownload {
  url: string;
  path: string;
  filename: string;
  success: boolean;
  size?: number;
  error?: string;
}

export interface WebBrowserStateEvent {
  kind:
    | 'history-visit'
    | 'bookmark-add'
    | 'bookmark-remove'
    | 'search-engine-change'
    | 'desktop-mode-change'
    | 'history-clear'
    | 'open-settings'
    | 'credential-save';
  url?: string;
  title?: string;
  searchEngineId?: string;
  desktopMode?: boolean;
  username?: string;
  password?: string;
}

export interface WebBrowserStatus {
  state: 'importing' | 'added' | 'failed' | 'unsupported' | 'downloaded';
  filename: string;
  /** The chrome's [Open] button hands this back through `openWebBrowser`. */
  bookHash?: string;
}

export interface WebBrowserResult {
  openBookHash?: string;
  /** Rendered page at the moment the user chooses Clip Page. */
  page?: WebBrowserPage;
  /** Explicitly selected HTTP(S) image and the page displaying it. */
  image?: { url: string; pageUrl: string };
}

export interface WebBrowserPage {
  url: string;
  html: string;
}

export interface BrowserDiskFile {
  name: string;
  path: string;
  size: number;
  modifiedAt: number;
}

export async function openWebBrowser(
  url: string,
  options: WebBrowserOptions,
): Promise<WebBrowserResult> {
  const target = url.trim() || 'about:blank';
  const start = diagNow();
  diagLog('web-browser', 'open-start', {
    url: target,
    searchEngineId: options.searchEngineId,
    desktopMode: options.desktopMode,
    downloadDir: options.downloadDir || 'default',
  });
  try {
    const result = await invoke<WebBrowserResult | null>('open_web_browser', {
      url: target,
      options,
    });
    const resolved = result ?? {};
    diagLog(
      'web-browser',
      'open-close',
      {
        hasBookHash: !!resolved.openBookHash,
        hasPage: !!resolved.page,
        hasImage: !!resolved.image,
      },
      diagNow() - start,
    );
    return resolved;
  } catch (err) {
    diagLog(
      'web-browser',
      'open-error',
      { url: target, error: err instanceof Error ? err.message : String(err) },
      diagNow() - start,
      'error',
    );
    throw err;
  }
}

export async function setWebBrowserStatus(status: WebBrowserStatus): Promise<void> {
  try {
    await invoke('set_web_browser_status', { status });
  } catch (err) {
    // The browser may already be closed; the library toast still reports the outcome.
    console.warn('[browser] set_web_browser_status failed', err);
  }
}

export async function getBrowserDownloadDir(customDir?: string): Promise<string> {
  return invoke<string>('get_browser_download_dir', { customDir: customDir || null });
}

export async function listBrowserDownloads(customDir?: string): Promise<BrowserDiskFile[]> {
  return invoke<BrowserDiskFile[]>('list_browser_downloads', { customDir: customDir || null });
}

export async function deleteBrowserDownloadFile(path: string, customDir?: string): Promise<void> {
  diagLog('web-browser', 'delete-download-file', { path });
  await invoke('delete_browser_download_file', { path, customDir: customDir || null });
}

export async function openBrowserDownloadDir(customDir?: string): Promise<void> {
  diagLog('web-browser', 'open-download-dir', { customDir: customDir || 'default' });
  await invoke('open_browser_download_dir', { customDir: customDir || null });
}

export async function clearBrowserBrowsingData(
  types: ClearBrowsingDataTypes,
  range: ClearBrowsingDataRange,
): Promise<void> {
  diagLog('web-browser', 'clear-browsing-data', { ...types, range });
  await invoke('clear_browser_browsing_data', {
    cookies: types.cookies,
    cache: types.cache,
    range,
  });
}

export async function browserDownloadAction(
  id: string,
  action: 'pause' | 'resume' | 'cancel' | 'retry',
): Promise<void> {
  diagLog('web-browser', 'download-action', { id, action });
  await invoke('browser_download_action', { id, action });
}

export async function listBrowserDownloadTasks(): Promise<BrowserDownloadTask[]> {
  return invoke<BrowserDownloadTask[]>('browser_download_list_tasks');
}

export async function subscribeWebBrowserDownloadProgress(
  isMobile: boolean,
  onProgress: (task: BrowserDownloadTask) => void,
): Promise<() => void> {
  if (isMobile) {
    const listener = await addPluginListener<BrowserDownloadTask>(
      'native-bridge',
      WEB_BROWSER_DOWNLOAD_PROGRESS_EVENT,
      onProgress,
    );
    return () => {
      void listener.unregister();
    };
  }
  const unlisten = await getCurrentWindow().listen<BrowserDownloadTask>(
    WEB_BROWSER_DOWNLOAD_PROGRESS_EVENT,
    ({ payload }) => onProgress(payload),
  );
  return unlisten;
}

export async function subscribeWebBrowserDownloads(
  isMobile: boolean,
  onDownload: (download: WebBrowserDownload) => void,
): Promise<() => void> {
  if (isMobile) {
    const listener = await addPluginListener<WebBrowserDownload>(
      'native-bridge',
      WEB_BROWSER_DOWNLOAD_EVENT,
      onDownload,
    );
    return () => {
      void listener.unregister();
    };
  }
  const unlisten = await getCurrentWindow().listen<WebBrowserDownload>(
    WEB_BROWSER_DOWNLOAD_EVENT,
    ({ payload }) => onDownload(payload),
  );
  return unlisten;
}

export async function subscribeWebBrowserStateEvents(
  isMobile: boolean,
  onEvent: (event: WebBrowserStateEvent) => void,
): Promise<() => void> {
  if (isMobile) {
    const listener = await addPluginListener<WebBrowserStateEvent>(
      'native-bridge',
      WEB_BROWSER_STATE_EVENT,
      onEvent,
    );
    return () => {
      void listener.unregister();
    };
  }
  const unlisten = await getCurrentWindow().listen<WebBrowserStateEvent>(
    WEB_BROWSER_STATE_EVENT,
    ({ payload }) => onEvent(payload),
  );
  return unlisten;
}

export async function subscribeWebBrowserDiagEvents(
  isMobile: boolean,
  onEvent: (event: WebBrowserDiagEvent) => void,
): Promise<() => void> {
  if (isMobile) {
    const listener = await addPluginListener<WebBrowserDiagEvent>(
      'native-bridge',
      WEB_BROWSER_DIAG_EVENT,
      onEvent,
    );
    return () => {
      void listener.unregister();
    };
  }
  const unlisten = await getCurrentWindow().listen<WebBrowserDiagEvent>(
    WEB_BROWSER_DIAG_EVENT,
    ({ payload }) => onEvent(payload),
  );
  return unlisten;
}

export function isSupportedBookDownload(filename: string): boolean {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return false;
  return SUPPORTED_BOOK_EXTS.includes(filename.slice(dot + 1).toLowerCase());
}

/** A plain `.zip` that may hold books; `.fb2.zip` is a book format of its own. */
export function isBookArchiveDownload(filename: string): boolean {
  return /\.zip$/i.test(filename) && !/\.fb2?\.zip$/i.test(filename);
}

// Audiobookshelf keeps `desc.txt` / `reader.txt` metadata beside the books.
const ARCHIVE_BOOK_EXTS = SUPPORTED_BOOK_EXTS.filter((ext) => !['zip', 'txt', 'md'].includes(ext));

/**
 * Unpack the books in a downloaded archive (Audiobookshelf serves every folder
 * item as `<title>.zip`). Returns their paths, or `[]` when the archive holds
 * none, e.g. an EPUB saved under a `.zip` name.
 */
export async function extractWebBrowserArchive(
  path: string,
  customDir?: string,
): Promise<string[]> {
  return invoke<string[]>('extract_web_browser_archive', {
    path,
    exts: ARCHIVE_BOOK_EXTS,
    customDir: customDir || null,
  });
}
