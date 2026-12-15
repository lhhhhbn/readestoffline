import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDiagFilename,
  clearDiagLogs,
  diagDebug,
  diagError,
  diagLog,
  diagTrace,
  formatDiagLogsJsonl,
  getDiagConfig,
  getDiagDroppedCount,
  getDiagEntries,
  getDiagEntryCount,
  isDiagEnabled,
  resetDiagLoggerForTest,
  resolveDiagScope,
  setDiagCompact,
  setDiagEnabled,
  setDiagLevelEnabled,
  setDiagMaxEntriesForTest,
  setDiagScopeEnabled,
  subscribeDiagLogs,
} from '@/utils/diagnosticLogger';

describe('diagnosticLogger', () => {
  beforeEach(() => {
    resetDiagLoggerForTest();
    try {
      localStorage.removeItem('readest_diag_logger_enabled');
      localStorage.removeItem('readest_diag_logger_config_v2');
    } catch {
      // Ignore if localStorage is unavailable.
    }
  });

  it('records structured entries with monotonic seq, scope, level and rounds durMs', () => {
    diagLog('turn', 'start', { style: 'curl' }, 12.3456);
    diagLog('pdf', 'render', { page: 2 });

    const entries = getDiagEntries();
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      seq: 1,
      level: 'info',
      scope: 'page-turn',
      cat: 'turn',
      event: 'start',
      durMs: 12.35,
      data: { style: 'curl' },
    });
    expect(entries[1]).toMatchObject({
      seq: 2,
      level: 'info',
      scope: 'pdf-render',
      cat: 'pdf',
      event: 'render',
      data: { page: 2 },
    });
    expect(entries[1]!.durMs).toBeUndefined();
  });

  it('supports per-level and per-scope toggles', () => {
    // trace is off by default
    diagTrace('sync', 'noisy-trace', { step: 1 });
    expect(getDiagEntryCount()).toBe(0);

    setDiagLevelEnabled('trace', true);
    diagTrace('sync', 'recorded-trace', { step: 2 });
    expect(getDiagEntryCount()).toBe(1);

    setDiagScopeEnabled('sync', false);
    diagError('sync', 'ignored-while-scope-off', { code: 500 });
    expect(getDiagEntryCount()).toBe(1);

    setDiagScopeEnabled('sync', true);
    diagError('sync', 'recorded-error', { code: 500 });
    expect(getDiagEntryCount()).toBe(2);
    expect(resolveDiagScope('sync:webdav')).toBe('sync');
    expect(resolveDiagScope('native-paper')).toBe('page-turn');
  });

  it('enforces ring buffer limit and tracks dropped entries', () => {
    setDiagMaxEntriesForTest(3);
    diagLog('tap', 'e1');
    diagLog('tap', 'e2');
    diagLog('tap', 'e3');
    diagLog('tap', 'e4');
    diagLog('tap', 'e5');

    expect(getDiagEntryCount()).toBe(3);
    expect(getDiagDroppedCount()).toBe(2);
    expect(getDiagEntries().map((e) => e.event)).toEqual(['e3', 'e4', 'e5']);
  });

  it('stops recording when disabled and notifies subscribers', () => {
    const listener = vi.fn();
    const unsub = subscribeDiagLogs(listener);

    setDiagEnabled(false);
    expect(isDiagEnabled()).toBe(false);
    diagLog('turn', 'ignored');
    expect(getDiagEntryCount()).toBe(0);

    setDiagEnabled(true);
    diagLog('turn', 'recorded');
    expect(getDiagEntryCount()).toBe(1);

    clearDiagLogs();
    expect(getDiagEntryCount()).toBe(0);
    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(4);
    unsub();
  });

  it('simplifies data and exports compact or verbose JSONL', () => {
    expect(getDiagConfig().maxEntries).toBe(15000);
    diagDebug('native-paper', 'call', { op: 'capture', empty: {}, missing: undefined }, 45.2);

    const compactJsonl = formatDiagLogsJsonl({ appVersion: '0.12.26' });
    const lines = compactJsonl.trim().split('\n');
    expect(lines).toHaveLength(2);

    const header = JSON.parse(lines[0]!);
    expect(header.type).toBe('session_meta');
    expect(header.entryCount).toBe(1);
    expect(header.compact).toBe(true);
    expect(header.meta).toEqual({ appVersion: '0.12.26' });
    expect(header.env).toBeDefined();

    const row = JSON.parse(lines[1]!);
    expect(row.lvl).toBe('D');
    expect(row.ts).toBeUndefined();
    expect(row.cat).toBe('native-paper');
    expect(row.event).toBe('call');
    expect(row.durMs).toBe(45.2);
    expect(row.data).toEqual({ op: 'capture' });

    setDiagCompact(false);
    const verboseRow = JSON.parse(formatDiagLogsJsonl().trim().split('\n')[1]!);
    expect(verboseRow.level).toBe('debug');
    expect(typeof verboseRow.ts).toBe('string');
  });

  it('registers globalThis.__readestDiagLog hook and builds timestamped filename', () => {
    expect(typeof globalThis.__readestDiagLog).toBe('function');
    globalThis.__readestDiagLog?.('pdf', 'detail-done', { page: 5 }, 33.1);
    expect(getDiagEntries().at(-1)?.event).toBe('detail-done');

    const name = buildDiagFilename(new Date(2026, 10, 28, 15, 5, 9));
    expect(name).toBe('readest-diag-20261128-150509.jsonl');
  });
});
