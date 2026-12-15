import { describe, expect, it } from 'vitest';
import { resolveFixedLayoutDisplayPage } from '@/utils/progress';
import {
  DEFAULT_GLOBAL_SYNC_CONTROLS,
  getGlobalSyncStrategy,
  isGlobalFullSyncEnabled,
  resolveGlobalSyncControls,
} from '@/services/sync/file/syncControls';
import { getTranslators } from '@/services/translators/providers';

describe('resolveFixedLayoutDisplayPage', () => {
  it('returns the furthest (highest index) visible page in two-page LTR spread for fixed-layout formats', () => {
    const result = resolveFixedLayoutDisplayPage(
      { current: 375, total: 414 },
      [375, 376],
      true,
      false,
    );
    expect(result).toEqual({ current: 376, total: 414 });
  });

  it('returns the furthest visible page in two-page RTL spread regardless of array order', () => {
    const result = resolveFixedLayoutDisplayPage(
      { current: 10, total: 200 },
      [11, 10],
      true,
      false,
    );
    expect(result).toEqual({ current: 11, total: 200 });
  });

  it('keeps single-page or cover-page index unchanged', () => {
    const section = { current: 0, total: 414 };
    expect(resolveFixedLayoutDisplayPage(section, [0], true, false)).toBe(section);
  });

  it('does not alter scrolled mode or reflowable formats', () => {
    const section = { current: 10, total: 100 };
    expect(resolveFixedLayoutDisplayPage(section, [10, 11], true, true)).toBe(section);
    expect(resolveFixedLayoutDisplayPage(section, [10, 11], false, false)).toBe(section);
  });
});

describe('global sync policy controls', () => {
  it('defaults to bidirectional silent strategy and incremental sync', () => {
    expect(DEFAULT_GLOBAL_SYNC_CONTROLS.strategy).toBe('silent');
    expect(DEFAULT_GLOBAL_SYNC_CONTROLS.fullSync).toBe(false);
    expect(getGlobalSyncStrategy({})).toBe('silent');
    expect(isGlobalFullSyncEnabled({})).toBe(false);
  });

  it('resolves custom global strategy and fullSync flag', () => {
    const resolved = resolveGlobalSyncControls({
      strategy: 'send',
      fullSync: true,
      targets: { bookFiles: false, customFonts: false },
    });
    expect(resolved.strategy).toBe('send');
    expect(resolved.fullSync).toBe(true);
    expect(resolved.targets.bookFiles).toBe(false);
    expect(resolved.targets.customFonts).toBe(false);
  });
});

describe('built-in translation providers', () => {
  it('excludes login-required DeepL and includes China-accessible free providers', () => {
    const names = getTranslators().map((t) => t.name);
    expect(names).not.toContain('deepl');
    expect(names).toContain('bing-free');
    expect(names).toContain('volcengine');
    expect(names).toContain('youdao');
  });
});
