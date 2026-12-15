import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GLOBAL_SYNC_CONTROLS,
  resolveGlobalSyncControls,
  isSyncTargetEnabled,
  isSyncTriggerEnabled,
} from '@/services/sync/file/syncControls';
import { clearRemoteAppFiles } from '@/services/sync/file/engine';
import type { FileSyncProvider } from '@/services/sync/file/provider';

describe('globalSyncControls & clearRemoteAppFiles', () => {
  it('defaults all sync triggers and targets to enabled and respects overrides', () => {
    const defaults = resolveGlobalSyncControls(undefined);
    expect(defaults).toEqual(DEFAULT_GLOBAL_SYNC_CONTROLS);

    const customSettings = {
      globalSyncControls: {
        triggers: { onProgressChange: false, onWindowFocus: false },
        targets: { bookCovers: false, bookFiles: false },
      },
    };
    expect(isSyncTriggerEnabled('onProgressChange', customSettings)).toBe(false);
    expect(isSyncTriggerEnabled('onBookOpen', customSettings)).toBe(true);
    expect(isSyncTargetEnabled('bookCovers', customSettings)).toBe(false);
    expect(isSyncTargetEnabled('readingProgress', customSettings)).toBe(true);
  });

  it('clearRemoteAppFiles deletes only <rootPath>/Readest', async () => {
    const deleteDir = vi.fn().mockResolvedValue(undefined);
    const provider = {
      rootPath: '/my-drive',
      deleteDir,
    } as unknown as FileSyncProvider;

    const res = await clearRemoteAppFiles(provider, 'webdav');
    expect(res).toEqual({ ok: true });
    expect(deleteDir).toHaveBeenCalledTimes(1);
    expect(deleteDir).toHaveBeenCalledWith('/my-drive/Readest');
  });
});
