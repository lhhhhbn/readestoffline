import { create } from 'zustand';
import { useSettingsStore } from '@/store/settingsStore';

export type SearchEngineId = 'bing' | 'baidu' | 'google' | 'duckduckgo' | 'custom';

export interface SearchEnginePreset {
  id: SearchEngineId;
  name: string;
  shortName: string;
  /** URL template with `%s` placeholder for encoded query. */
  urlTemplate: string;
}

export const SEARCH_ENGINES: readonly SearchEnginePreset[] = [
  {
    id: 'bing',
    name: 'Bing',
    shortName: 'Bing',
    urlTemplate: 'https://www.bing.com/search?q=%s',
  },
  {
    id: 'baidu',
    name: '百度',
    shortName: '百度',
    urlTemplate: 'https://www.baidu.com/s?wd=%s',
  },
  {
    id: 'google',
    name: 'Google',
    shortName: 'Google',
    urlTemplate: 'https://www.google.com/search?q=%s',
  },
  {
    id: 'duckduckgo',
    name: 'DuckDuckGo',
    shortName: 'DDG',
    urlTemplate: 'https://duckduckgo.com/?q=%s',
  },
  {
    id: 'custom',
    name: 'Custom',
    shortName: 'Custom',
    urlTemplate: '',
  },
];

export interface BrowserSettings {
  /** Empty string opens the built-in blank start page (`about:blank`). */
  homePage: string;
  searchEngineId: SearchEngineId;
  customSearchUrl: string;
  /** Empty string uses the platform default browser downloads directory. */
  downloadDir: string;
  autoImportDownloads: boolean;
  /** Only effective when `autoImportDownloads` is true. */
  deleteAfterImport: boolean;
  /** Android desktop site mode default. */
  desktopMode: boolean;
  /** Auto-fill saved website credentials in the in-app browser. */
  autofillPasswords: boolean;
}

export interface BrowserCredential {
  id: string;
  origin: string;
  username: string;
  password: string;
  updatedAt: number;
}

export interface BrowserBookmark {
  id: string;
  title: string;
  url: string;
  createdAt: number;
  updatedAt?: number;
}

export interface BrowserHistoryItem {
  id: string;
  title: string;
  url: string;
  visitedAt: number;
}

export interface BrowserDownloadTaskState {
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

export interface BrowserDownloadRecord {
  id: string;
  filename: string;
  path: string;
  url: string;
  size?: number;
  status: 'downloaded' | 'imported' | 'failed';
  bookHash?: string;
  error?: string;
  createdAt: number;
}

export type ClearBrowsingDataRange = '1h' | '24h' | '7d' | '4w' | 'all';

export interface ClearBrowsingDataTypes {
  history: boolean;
  downloads: boolean;
  cookies: boolean;
  cache: boolean;
  passwords?: boolean;
}

export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = {
  homePage: '',
  searchEngineId: 'bing',
  customSearchUrl: 'https://www.bing.com/search?q=%s',
  downloadDir: '',
  autoImportDownloads: true,
  deleteAfterImport: false,
  desktopMode: false,
  autofillPasswords: true,
};

const STORAGE_SETTINGS_KEY = 'readest_browser_settings_v1';
const STORAGE_BOOKMARKS_KEY = 'readest_browser_bookmarks_v1';
const STORAGE_BOOKMARK_TOMBSTONES_KEY = 'readest_browser_bookmark_tombstones_v1';
const STORAGE_HISTORY_KEY = 'readest_browser_history_v1';
const STORAGE_DOWNLOADS_KEY = 'readest_browser_downloads_v1';
const STORAGE_CREDENTIALS_KEY = 'readest_browser_credentials_v1';
const STORAGE_MIGRATED_KEY = 'readest_browser_websources_migrated_v1';

const MAX_HISTORY_ITEMS = 500;
const MAX_DOWNLOAD_RECORDS = 200;

function safeReadJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore quota errors
  }
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** Normalize a URL for display/storage; returns empty string when blank. */
export function normalizeBrowserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'about:blank') return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

/**
 * Resolve omnibox input to a navigable URL:
 * - `about:blank` -> `about:blank`
 * - explicit http(s) URL -> as-is
 * - host/domain/IP/localhost without spaces -> `https://...`
 * - otherwise -> search URL using selected search engine
 */
export function resolveAddressInput(
  input: string,
  engineId: SearchEngineId = 'bing',
  customSearchUrl = '',
): string {
  const trimmed = input.trim();
  if (!trimmed) return 'about:blank';
  if (trimmed.toLowerCase() === 'about:blank') return 'about:blank';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;

  const hasSpace = /\s/.test(trimmed);
  if (!hasSpace) {
    const isLocalhost = /^localhost(:\d+)?(\/.*)?$/i.test(trimmed);
    const isIp = /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(trimmed);
    const looksLikeDomain = /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(trimmed);
    if (isLocalhost || isIp || looksLikeDomain) {
      return isLocalhost || isIp ? `http://${trimmed}` : `https://${trimmed}`;
    }
  }

  const preset = SEARCH_ENGINES.find((e) => e.id === engineId);
  const template =
    engineId === 'custom' && customSearchUrl.trim()
      ? customSearchUrl.trim()
      : preset?.urlTemplate || SEARCH_ENGINES[0]!.urlTemplate;

  const encoded = encodeURIComponent(trimmed);
  if (template.includes('%s')) {
    return template.replace(/%s/g, encoded);
  }
  return `${template}${encoded}`;
}

export function getClearRangeCutoffMs(range: ClearBrowsingDataRange, now = Date.now()): number {
  switch (range) {
    case '1h':
      return now - 60 * 60 * 1000;
    case '24h':
      return now - 24 * 60 * 60 * 1000;
    case '7d':
      return now - 7 * 24 * 60 * 60 * 1000;
    case '4w':
      return now - 28 * 24 * 60 * 60 * 1000;
    case 'all':
      return 0;
  }
}

function loadInitialSettings(): BrowserSettings {
  const saved = safeReadJson<Partial<BrowserSettings>>(STORAGE_SETTINGS_KEY, {});
  return {
    ...DEFAULT_BROWSER_SETTINGS,
    ...saved,
  };
}

function loadInitialBookmarks(): BrowserBookmark[] {
  const saved = safeReadJson<BrowserBookmark[]>(STORAGE_BOOKMARKS_KEY, []);
  if (
    typeof window !== 'undefined' &&
    typeof localStorage !== 'undefined' &&
    !localStorage.getItem(STORAGE_MIGRATED_KEY)
  ) {
    try {
      localStorage.setItem(STORAGE_MIGRATED_KEY, '1');
      const legacySources = useSettingsStore.getState().settings?.webSources ?? [];
      if (legacySources.length > 0) {
        const existingUrls = new Set(saved.map((b) => b.url));
        const migrated: BrowserBookmark[] = [...saved];
        for (const src of legacySources) {
          if (src.url && !existingUrls.has(src.url)) {
            migrated.push({
              id: src.id || genId('bm'),
              title: src.name || src.url,
              url: src.url,
              createdAt: Date.now(),
            });
            existingUrls.add(src.url);
          }
        }
        if (migrated.length !== saved.length) {
          safeWriteJson(STORAGE_BOOKMARKS_KEY, migrated);
          return migrated;
        }
      }
    } catch {
      // ignore migration error
    }
  }
  return saved;
}

interface BrowserStoreState {
  settings: BrowserSettings;
  bookmarks: BrowserBookmark[];
  deletedBookmarkUrls: Record<string, number>;
  history: BrowserHistoryItem[];
  downloads: BrowserDownloadRecord[];
  downloadTasks: BrowserDownloadTaskState[];
  credentials: BrowserCredential[];
  upsertDownloadTask: (task: BrowserDownloadTaskState) => void;
  setDownloadTasks: (tasks: BrowserDownloadTaskState[]) => void;
  saveCredential: (origin: string, username: string, password: string) => void;
  removeCredential: (id: string) => void;
  clearCredentials: () => void;
  updateSettings: (patch: Partial<BrowserSettings>) => void;
  addBookmark: (title: string, url: string) => BrowserBookmark;
  updateBookmark: (id: string, title: string, url: string) => void;
  removeBookmark: (id: string) => void;
  removeBookmarkByUrl: (url: string) => void;
  replaceBookmarksFromSync: (
    bookmarks: BrowserBookmark[],
    deletedBookmarkUrls: Record<string, number>,
  ) => void;
  recordHistory: (title: string, url: string) => void;
  removeHistoryItem: (id: string) => void;
  clearHistory: (range: ClearBrowsingDataRange) => void;
  recordDownload: (item: Omit<BrowserDownloadRecord, 'id' | 'createdAt'>) => BrowserDownloadRecord;
  updateDownloadStatus: (
    path: string,
    patch: Partial<Pick<BrowserDownloadRecord, 'status' | 'bookHash' | 'error' | 'size'>>,
  ) => void;
  removeDownloadRecord: (id: string) => void;
  clearDownloads: (range: ClearBrowsingDataRange) => void;
}

export const useBrowserStore = create<BrowserStoreState>((set, get) => ({
  settings: loadInitialSettings(),
  bookmarks: loadInitialBookmarks(),
  deletedBookmarkUrls: safeReadJson<Record<string, number>>(STORAGE_BOOKMARK_TOMBSTONES_KEY, {}),
  history: safeReadJson<BrowserHistoryItem[]>(STORAGE_HISTORY_KEY, []),
  downloads: safeReadJson<BrowserDownloadRecord[]>(STORAGE_DOWNLOADS_KEY, []),
  downloadTasks: [],
  credentials: safeReadJson<BrowserCredential[]>(STORAGE_CREDENTIALS_KEY, []),

  upsertDownloadTask: (task) => {
    const current = get().downloadTasks;
    const idx = current.findIndex((t) => t.id === task.id);
    const next =
      idx >= 0 ? current.map((t, i) => (i === idx ? task : t)) : [task, ...current].slice(0, 100);
    set({ downloadTasks: next });
  },

  setDownloadTasks: (tasks) => {
    set({ downloadTasks: tasks });
  },

  saveCredential: (origin, username, password) => {
    let cleanOrigin = origin.trim().replace(/\/+$/, '');
    try {
      const parsed = new URL(cleanOrigin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        cleanOrigin = parsed.origin.toLowerCase();
      }
    } catch {
      cleanOrigin = cleanOrigin.toLowerCase();
    }
    const cleanUser = username.trim();
    if (!cleanOrigin || !cleanUser || !password) return;
    const now = Date.now();
    const current = get().credentials;
    const existing = current.find(
      (c) => c.origin.toLowerCase() === cleanOrigin && c.username === cleanUser,
    );
    const next = existing
      ? [{ ...existing, password, updatedAt: now }, ...current.filter((c) => c.id !== existing.id)]
      : [
          { id: genId('cred'), origin: cleanOrigin, username: cleanUser, password, updatedAt: now },
          ...current,
        ];
    safeWriteJson(STORAGE_CREDENTIALS_KEY, next);
    set({ credentials: next });
  },

  removeCredential: (id) => {
    const next = get().credentials.filter((c) => c.id !== id);
    safeWriteJson(STORAGE_CREDENTIALS_KEY, next);
    set({ credentials: next });
  },

  clearCredentials: () => {
    safeWriteJson(STORAGE_CREDENTIALS_KEY, []);
    set({ credentials: [] });
  },

  updateSettings: (patch) => {
    const next = { ...get().settings, ...patch };
    if (!next.autoImportDownloads) {
      next.deleteAfterImport = false;
    }
    safeWriteJson(STORAGE_SETTINGS_KEY, next);
    set({ settings: next });
  },

  addBookmark: (title, url) => {
    const normalizedUrl = normalizeBrowserUrl(url);
    const cleanTitle = title.trim() || normalizedUrl;
    const now = Date.now();
    const current = get().bookmarks;
    const tombstones = { ...get().deletedBookmarkUrls };
    delete tombstones[normalizedUrl];
    safeWriteJson(STORAGE_BOOKMARK_TOMBSTONES_KEY, tombstones);
    const existing = current.find((b) => b.url === normalizedUrl);
    if (existing) {
      const updated = current.map((b) =>
        b.id === existing.id ? { ...b, title: cleanTitle, updatedAt: now } : b,
      );
      safeWriteJson(STORAGE_BOOKMARKS_KEY, updated);
      set({ bookmarks: updated, deletedBookmarkUrls: tombstones });
      return { ...existing, title: cleanTitle, updatedAt: now };
    }
    const created: BrowserBookmark = {
      id: genId('bm'),
      title: cleanTitle,
      url: normalizedUrl,
      createdAt: now,
      updatedAt: now,
    };
    const next = [created, ...current];
    safeWriteJson(STORAGE_BOOKMARKS_KEY, next);
    set({ bookmarks: next, deletedBookmarkUrls: tombstones });
    return created;
  },

  updateBookmark: (id, title, url) => {
    const normalizedUrl = normalizeBrowserUrl(url);
    if (!normalizedUrl) return;
    const now = Date.now();
    const next = get().bookmarks.map((b) =>
      b.id === id
        ? { ...b, title: title.trim() || normalizedUrl, url: normalizedUrl, updatedAt: now }
        : b,
    );
    safeWriteJson(STORAGE_BOOKMARKS_KEY, next);
    set({ bookmarks: next });
  },

  removeBookmark: (id) => {
    const target = get().bookmarks.find((b) => b.id === id);
    const next = get().bookmarks.filter((b) => b.id !== id);
    const tombstones = { ...get().deletedBookmarkUrls };
    if (target?.url) {
      tombstones[normalizeBrowserUrl(target.url) || target.url] = Date.now();
      safeWriteJson(STORAGE_BOOKMARK_TOMBSTONES_KEY, tombstones);
    }
    safeWriteJson(STORAGE_BOOKMARKS_KEY, next);
    set({ bookmarks: next, deletedBookmarkUrls: tombstones });
  },

  removeBookmarkByUrl: (url) => {
    const normalizedUrl = normalizeBrowserUrl(url);
    const next = get().bookmarks.filter((b) => b.url !== url && b.url !== normalizedUrl);
    const tombstones = { ...get().deletedBookmarkUrls };
    const key = normalizedUrl || url;
    if (key) {
      tombstones[key] = Date.now();
      safeWriteJson(STORAGE_BOOKMARK_TOMBSTONES_KEY, tombstones);
    }
    safeWriteJson(STORAGE_BOOKMARKS_KEY, next);
    set({ bookmarks: next, deletedBookmarkUrls: tombstones });
  },

  replaceBookmarksFromSync: (bookmarks, deletedBookmarkUrls) => {
    safeWriteJson(STORAGE_BOOKMARKS_KEY, bookmarks);
    safeWriteJson(STORAGE_BOOKMARK_TOMBSTONES_KEY, deletedBookmarkUrls);
    set({ bookmarks, deletedBookmarkUrls });
  },

  recordHistory: (title, url) => {
    if (!url || !/^https?:\/\//i.test(url)) return;
    const now = Date.now();
    const current = get().history;
    // Deduplicate immediate consecutive visits to the same URL within 60s
    const filtered = current.filter(
      (item, idx) => !(idx === 0 && item.url === url && now - item.visitedAt < 60_000),
    );
    const next: BrowserHistoryItem[] = [
      { id: genId('his'), title: title.trim() || url, url, visitedAt: now },
      ...filtered,
    ].slice(0, MAX_HISTORY_ITEMS);
    safeWriteJson(STORAGE_HISTORY_KEY, next);
    set({ history: next });
  },

  removeHistoryItem: (id) => {
    const next = get().history.filter((h) => h.id !== id);
    safeWriteJson(STORAGE_HISTORY_KEY, next);
    set({ history: next });
  },

  clearHistory: (range) => {
    const cutoff = getClearRangeCutoffMs(range);
    const next = cutoff === 0 ? [] : get().history.filter((h) => h.visitedAt < cutoff);
    safeWriteJson(STORAGE_HISTORY_KEY, next);
    set({ history: next });
  },

  recordDownload: (item) => {
    const created: BrowserDownloadRecord = {
      ...item,
      id: genId('dl'),
      createdAt: Date.now(),
    };
    const next = [created, ...get().downloads].slice(0, MAX_DOWNLOAD_RECORDS);
    safeWriteJson(STORAGE_DOWNLOADS_KEY, next);
    set({ downloads: next });
    return created;
  },

  updateDownloadStatus: (path, patch) => {
    const current = get().downloads;
    const idx = current.findIndex((d) => d.path === path);
    if (idx < 0) return;
    const next = current.map((d, i) => (i === idx ? { ...d, ...patch } : d));
    safeWriteJson(STORAGE_DOWNLOADS_KEY, next);
    set({ downloads: next });
  },

  removeDownloadRecord: (id) => {
    const next = get().downloads.filter((d) => d.id !== id);
    safeWriteJson(STORAGE_DOWNLOADS_KEY, next);
    set({ downloads: next });
  },

  clearDownloads: (range) => {
    const cutoff = getClearRangeCutoffMs(range);
    const next = cutoff === 0 ? [] : get().downloads.filter((d) => d.createdAt < cutoff);
    safeWriteJson(STORAGE_DOWNLOADS_KEY, next);
    set({ downloads: next });
  },
}));
