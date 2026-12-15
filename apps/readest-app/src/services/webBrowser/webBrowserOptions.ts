/**
 * Options handed to `open_web_browser` so the native / injected chrome
 * matches Readest's theme and UI language. Native code has no i18n: every
 * label it renders comes from here. Each `_()` call is a literal so the
 * i18next scanner extracts it (same pattern as `send/clipOptions.ts`).
 */

import { getThemeCode } from '@/utils/style';
import {
  SEARCH_ENGINES,
  useBrowserStore,
  type BrowserBookmark,
  type BrowserCredential,
  type BrowserDownloadRecord,
  type BrowserHistoryItem,
  type SearchEngineId,
} from './browserStore';

type Translate = (key: string) => string;

export type WebBrowserLabelKey =
  | 'close'
  | 'clipPage'
  | 'selectImage'
  | 'imageSelectionHint'
  | 'imageSelectionUnavailable'
  | 'useImage'
  | 'cancel'
  | 'bookCover'
  | 'imageBrowseHint'
  | 'imageSelected'
  | 'imageConfirmHint'
  | 'chooseAnother'
  | 'back'
  | 'forward'
  | 'reload'
  | 'stop'
  | 'home'
  | 'menu'
  | 'openInBrowser'
  | 'copyLink'
  | 'signOut'
  | 'notSecure'
  | 'downloading'
  | 'importing'
  | 'added'
  | 'failed'
  | 'unsupported'
  | 'open'
  | 'downloaded'
  | 'addressPlaceholder'
  | 'bookmarks'
  | 'addBookmark'
  | 'removeBookmark'
  | 'history'
  | 'downloads'
  | 'findInPage'
  | 'desktopSite'
  | 'searchEngine'
  | 'noBookmarks'
  | 'noHistory'
  | 'noDownloads'
  | 'clearHistory'
  | 'startPageTitle'
  | 'browserSettings'
  | 'searchOrEnterAddress'
  | 'addedToBookmarks'
  | 'removedFromBookmarks'
  | 'linkCopied'
  | 'newTab'
  | 'go'
  | 'historyCleared'
  | 'custom'
  | 'downloadConfirmTitle'
  | 'fileName'
  | 'fileSize'
  | 'downloadDirectory'
  | 'unknownSize'
  | 'download'
  | 'pause'
  | 'resume'
  | 'retry'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'savePasswordTitle'
  | 'savePasswordPrompt'
  | 'save'
  | 'notNow'
  | 'passwordSaved';

export interface WebBrowserOptions {
  /** `#rrggbb` — theme base-100. */
  background: string;
  /** `#rrggbb` — theme base-content. */
  foreground: string;
  isEink: boolean;
  direction?: 'ltr' | 'rtl';
  /** Browse normally until the user explicitly arms image selection. */
  selectImage?: boolean;
  /** Custom download directory override; empty uses platform default. */
  downloadDir?: string;
  homePage?: string;
  searchEngineId?: SearchEngineId;
  customSearchUrl?: string;
  desktopMode?: boolean;
  autofillPasswords?: boolean;
  credentials?: Array<Pick<BrowserCredential, 'origin' | 'username' | 'password'>>;
  searchEngines?: Array<{ id: string; name: string; shortName: string; urlTemplate: string }>;
  bookmarks?: Array<Pick<BrowserBookmark, 'id' | 'title' | 'url'>>;
  history?: Array<Pick<BrowserHistoryItem, 'id' | 'title' | 'url' | 'visitedAt'>>;
  downloads?: Array<Pick<BrowserDownloadRecord, 'id' | 'filename' | 'status' | 'createdAt'>>;
  labels: Record<WebBrowserLabelKey, string>;
}

export function getWebBrowserOptions(_: Translate, isEink: boolean): WebBrowserOptions {
  const { bg, fg } = getThemeCode();
  const { settings, bookmarks, history, downloads, credentials } = useBrowserStore.getState();
  return {
    background: bg,
    foreground: fg,
    isEink,
    direction:
      typeof document !== 'undefined' && document.documentElement.dir === 'rtl' ? 'rtl' : 'ltr',
    downloadDir: settings.downloadDir || undefined,
    homePage: settings.homePage || '',
    searchEngineId: settings.searchEngineId,
    customSearchUrl: settings.customSearchUrl,
    desktopMode: settings.desktopMode,
    autofillPasswords: settings.autofillPasswords,
    credentials: credentials.slice(0, 200).map((c) => ({
      origin: c.origin,
      username: c.username,
      password: c.password,
    })),
    searchEngines: SEARCH_ENGINES.map((e) => ({
      id: e.id,
      name: e.id === 'custom' ? _('Custom') : e.name,
      shortName: e.id === 'custom' ? _('Custom') : e.shortName,
      urlTemplate: e.id === 'custom' ? settings.customSearchUrl : e.urlTemplate,
    })),
    bookmarks: bookmarks.slice(0, 100).map((b) => ({ id: b.id, title: b.title, url: b.url })),
    history: history.slice(0, 100).map((h) => ({
      id: h.id,
      title: h.title,
      url: h.url,
      visitedAt: h.visitedAt,
    })),
    downloads: downloads.slice(0, 50).map((d) => ({
      id: d.id,
      filename: d.filename,
      status: d.status,
      createdAt: d.createdAt,
    })),
    labels: {
      close: _('Close'),
      clipPage: _('Clip Page'),
      selectImage: _('Choose cover'),
      imageSelectionHint: _('Choose an image on this page.'),
      imageSelectionUnavailable: _(
        'Open the full-size image preview, then choose the cover again.',
      ),
      useImage: _('Use this cover'),
      cancel: _('Cancel'),
      bookCover: _('Book cover'),
      imageBrowseHint: _('Browse for a cover, then choose it here.'),
      imageSelected: _('Cover selected'),
      imageConfirmHint: _('Use this image as the book cover?'),
      chooseAnother: _('Choose another'),
      back: _('Back'),
      forward: _('Forward'),
      reload: _('Reload'),
      stop: _('Stop'),
      home: _('Home'),
      menu: _('More'),
      openInBrowser: _('Open in Browser'),
      copyLink: _('Copy Link'),
      signOut: _('Sign out of this site'),
      notSecure: _('Not secure'),
      downloading: _('Downloading'),
      importing: _('Importing'),
      added: _('Added to library'),
      failed: _('Import failed'),
      unsupported: _('Not a supported book format'),
      open: _('Open'),
      downloaded: _('Downloaded'),
      addressPlaceholder: _('Search or enter URL'),
      bookmarks: _('Bookmarks'),
      addBookmark: _('Add to Bookmarks'),
      removeBookmark: _('Remove Bookmark'),
      history: _('History'),
      downloads: _('Downloads'),
      findInPage: _('Find in Page'),
      desktopSite: _('Desktop Site'),
      searchEngine: _('Search Engine'),
      noBookmarks: _('No bookmarks'),
      noHistory: _('No history'),
      noDownloads: _('No downloads'),
      clearHistory: _('Clear History'),
      startPageTitle: _('Web Browser'),
      browserSettings: _('Browser Settings'),
      searchOrEnterAddress: _('Search or enter URL'),
      addedToBookmarks: _('Added to bookmarks'),
      removedFromBookmarks: _('Removed from bookmarks'),
      linkCopied: _('Link copied'),
      newTab: _('New Tab'),
      go: _('Go'),
      historyCleared: _('History cleared'),
      custom: _('Custom'),
      downloadConfirmTitle: _('Download File'),
      fileName: _('File Name'),
      fileSize: _('Size'),
      downloadDirectory: _('Save to'),
      unknownSize: _('Unknown size'),
      download: _('Download'),
      pause: _('Pause'),
      resume: _('Resume'),
      retry: _('Retry'),
      paused: _('Paused'),
      completed: _('Completed'),
      cancelled: _('Cancelled'),
      savePasswordTitle: _('Save Password'),
      savePasswordPrompt: _('Save password for this site?'),
      save: _('Save'),
      notNow: _('Not now'),
      passwordSaved: _('Password saved'),
    },
  };
}
