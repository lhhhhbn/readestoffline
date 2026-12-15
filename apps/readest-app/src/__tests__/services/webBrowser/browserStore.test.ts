import { describe, expect, it } from 'vitest';
import {
  getClearRangeCutoffMs,
  normalizeBrowserUrl,
  resolveAddressInput,
  useBrowserStore,
} from '@/services/webBrowser/browserStore';

describe('browserStore helpers', () => {
  it('resolves URLs vs search queries with active search engine', () => {
    expect(resolveAddressInput('', 'bing')).toBe('about:blank');
    expect(resolveAddressInput('about:blank', 'bing')).toBe('about:blank');
    expect(resolveAddressInput('https://example.com/books', 'bing')).toBe(
      'https://example.com/books',
    );
    expect(resolveAddressInput('calibre.example.com/opds', 'bing')).toBe(
      'https://calibre.example.com/opds',
    );
    expect(resolveAddressInput('192.168.1.5:8083', 'bing')).toBe('http://192.168.1.5:8083');
    expect(resolveAddressInput('三体 epub', 'baidu')).toBe(
      'https://www.baidu.com/s?wd=%E4%B8%89%E4%BD%93%20epub',
    );
    expect(resolveAddressInput('dune book', 'google')).toBe(
      'https://www.google.com/search?q=dune%20book',
    );
    expect(
      resolveAddressInput('rust book', 'custom', 'https://search.example.org/?q=%s&lang=zh'),
    ).toBe('https://search.example.org/?q=rust%20book&lang=zh');
  });

  it('normalizes homepage URLs and treats about:blank as empty', () => {
    expect(normalizeBrowserUrl('')).toBe('');
    expect(normalizeBrowserUrl('about:blank')).toBe('');
    expect(normalizeBrowserUrl('example.com')).toBe('https://example.com');
    expect(normalizeBrowserUrl('http://localhost:8080')).toBe('http://localhost:8080');
  });

  it('disables deleteAfterImport automatically when autoImportDownloads is turned off', () => {
    const store = useBrowserStore.getState();
    store.updateSettings({ autoImportDownloads: true, deleteAfterImport: true });
    expect(useBrowserStore.getState().settings.deleteAfterImport).toBe(true);
    store.updateSettings({ autoImportDownloads: false });
    expect(useBrowserStore.getState().settings.autoImportDownloads).toBe(false);
    expect(useBrowserStore.getState().settings.deleteAfterImport).toBe(false);
  });

  it('computes clear-browsing-data range cutoffs accurately', () => {
    const now = 1_700_000_000_000;
    expect(getClearRangeCutoffMs('all', now)).toBe(0);
    expect(getClearRangeCutoffMs('1h', now)).toBe(now - 3_600_000);
    expect(getClearRangeCutoffMs('24h', now)).toBe(now - 86_400_000);
    expect(getClearRangeCutoffMs('7d', now)).toBe(now - 7 * 86_400_000);
    expect(getClearRangeCutoffMs('4w', now)).toBe(now - 28 * 86_400_000);
  });
});
