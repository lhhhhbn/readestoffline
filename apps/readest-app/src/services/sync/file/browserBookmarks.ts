/**
 * File-based sync for in-app browser bookmarks (`Readest/browser-bookmarks.json`).
 *
 * Uses per-URL Last-Write-Wins merging with tombstones (`deleted`) so adds,
 * renames, and deletions converge cleanly across devices on WebDAV, Google Drive,
 * S3, OneDrive, and iCloud.
 */
import type { FileSyncProvider } from '@/services/sync/file/provider';
import { buildBrowserBookmarksPath } from '@/services/sync/file/layout';
import type { SyncStrategy } from '@/services/sync/file/engine';
import {
  normalizeBrowserUrl,
  useBrowserStore,
  type BrowserBookmark,
} from '@/services/webBrowser/browserStore';

interface RemoteBookmarksPayload {
  version: 1;
  bookmarks: BrowserBookmark[];
  deleted: Record<string, number>;
}

const parseRemotePayload = (raw: string | null): RemoteBookmarksPayload => {
  if (!raw) return { version: 1, bookmarks: [], deleted: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<RemoteBookmarksPayload>;
    const bookmarks = Array.isArray(parsed.bookmarks)
      ? parsed.bookmarks.filter(
          (b): b is BrowserBookmark => !!b && typeof b.url === 'string' && b.url.trim().length > 0,
        )
      : [];
    const deleted: Record<string, number> = {};
    if (parsed.deleted && typeof parsed.deleted === 'object') {
      for (const [k, v] of Object.entries(parsed.deleted)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          deleted[k] = v;
        }
      }
    }
    return { version: 1, bookmarks, deleted };
  } catch {
    return { version: 1, bookmarks: [], deleted: {} };
  }
};

const bookmarkTimestamp = (bm: BrowserBookmark): number => bm.updatedAt ?? bm.createdAt ?? 0;

const canonicalUrl = (url: string): string => normalizeBrowserUrl(url) || url.trim();

export const mergeBrowserBookmarks = (
  localBookmarks: BrowserBookmark[],
  localDeleted: Record<string, number>,
  remoteBookmarks: BrowserBookmark[],
  remoteDeleted: Record<string, number>,
): { bookmarks: BrowserBookmark[]; deleted: Record<string, number> } => {
  const urls = new Set<string>();
  const localMap = new Map<string, BrowserBookmark>();
  const remoteMap = new Map<string, BrowserBookmark>();

  for (const bm of localBookmarks) {
    const key = canonicalUrl(bm.url);
    if (!key) continue;
    urls.add(key);
    localMap.set(key, { ...bm, url: key });
  }
  for (const bm of remoteBookmarks) {
    const key = canonicalUrl(bm.url);
    if (!key) continue;
    urls.add(key);
    remoteMap.set(key, { ...bm, url: key });
  }
  for (const key of Object.keys(localDeleted)) urls.add(canonicalUrl(key));
  for (const key of Object.keys(remoteDeleted)) urls.add(canonicalUrl(key));

  const mergedBookmarks: BrowserBookmark[] = [];
  const mergedDeleted: Record<string, number> = {};

  for (const url of urls) {
    if (!url) continue;
    const localBm = localMap.get(url);
    const remoteBm = remoteMap.get(url);
    const delAt = Math.max(localDeleted[url] ?? 0, remoteDeleted[url] ?? 0);

    let winner: BrowserBookmark | null = null;
    if (localBm && remoteBm) {
      winner = bookmarkTimestamp(localBm) >= bookmarkTimestamp(remoteBm) ? localBm : remoteBm;
    } else {
      winner = localBm ?? remoteBm ?? null;
    }

    const winAt = winner ? bookmarkTimestamp(winner) : 0;
    if (delAt > winAt) {
      mergedDeleted[url] = delAt;
    } else if (winner) {
      mergedBookmarks.push(winner);
    }
  }

  mergedBookmarks.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return { bookmarks: mergedBookmarks, deleted: mergedDeleted };
};

export const syncBrowserBookmarks = async (
  provider: FileSyncProvider,
  strategy: SyncStrategy,
): Promise<void> => {
  const indexPath = buildBrowserBookmarksPath(provider.rootPath);
  const store = useBrowserStore.getState();

  if (strategy === 'send') {
    const payload: RemoteBookmarksPayload = {
      version: 1,
      bookmarks: store.bookmarks,
      deleted: store.deletedBookmarkUrls,
    };
    await provider.writeText(indexPath, JSON.stringify(payload, null, 2));
    return;
  }

  const remoteRaw = await provider.readText(indexPath);
  const remote = parseRemotePayload(remoteRaw);

  if (strategy === 'receive') {
    if (remoteRaw !== null) {
      store.replaceBookmarksFromSync(remote.bookmarks, remote.deleted);
    }
    return;
  }

  const merged = mergeBrowserBookmarks(
    store.bookmarks,
    store.deletedBookmarkUrls,
    remote.bookmarks,
    remote.deleted,
  );

  const localBefore = JSON.stringify({
    bookmarks: store.bookmarks,
    deleted: store.deletedBookmarkUrls,
  });
  const mergedJson = JSON.stringify({
    bookmarks: merged.bookmarks,
    deleted: merged.deleted,
  });
  if (localBefore !== mergedJson) {
    store.replaceBookmarksFromSync(merged.bookmarks, merged.deleted);
  }

  const remoteBefore = JSON.stringify({
    bookmarks: remote.bookmarks,
    deleted: remote.deleted,
  });
  if (remoteRaw === null ? merged.bookmarks.length > 0 : remoteBefore !== mergedJson) {
    const payload: RemoteBookmarksPayload = {
      version: 1,
      bookmarks: merged.bookmarks,
      deleted: merged.deleted,
    };
    await provider.writeText(indexPath, JSON.stringify(payload, null, 2));
  }
};
