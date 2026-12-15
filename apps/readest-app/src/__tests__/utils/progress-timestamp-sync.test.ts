import { describe, expect, it } from 'vitest';
import type { Book, BookConfig } from '@/types/book';
import {
  mergeBookConfig,
  mergeBookMetadata,
  preserveFresherProgress,
  resolveProgressTimestamp,
} from '@/services/sync/file/merge';
import { buildRemotePayload } from '@/services/sync/file/wire';

const makeBook = (overrides: Partial<Book> = {}): Book => ({
  hash: 'book-hash-1',
  format: 'EPUB',
  title: 'Test Book',
  author: 'Author',
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides,
});

describe('independent reading progress timestamp & race protection', () => {
  it('keeps newer local reading progress even when remote config.updatedAt is newer (e.g. note edit)', () => {
    const local: BookConfig = {
      location: 'epubcfi(/6/20!/4/2)',
      progress: [200, 400],
      progressUpdatedAt: 5000,
      updatedAt: 5000,
      booknotes: [],
    };
    const remoteConfig: BookConfig = {
      location: 'epubcfi(/6/4!/4/2)',
      progress: [40, 400],
      progressUpdatedAt: 2000,
      updatedAt: 9000, // bumped by note/settings edit on another device
      booknotes: [],
    };
    const remote = buildRemotePayload(makeBook(), remoteConfig, 'other-device');
    const { config } = mergeBookConfig(local, remote);

    expect(config.location).toBe('epubcfi(/6/20!/4/2)');
    expect(config.progress).toEqual([200, 400]);
    expect(config.progressUpdatedAt).toBe(5000);
  });

  it('adopts remote progress only when remote progressUpdatedAt is strictly newer', () => {
    const local: BookConfig = {
      location: 'epubcfi(/6/4!/4/2)',
      progress: [40, 400],
      progressUpdatedAt: 2000,
      updatedAt: 9500, // local updatedAt bumped by note edit
      booknotes: [],
    };
    const remoteConfig: BookConfig = {
      location: 'epubcfi(/6/30!/4/2)',
      progress: [300, 400],
      progressUpdatedAt: 6000,
      updatedAt: 6000,
      booknotes: [],
    };
    const remote = buildRemotePayload(makeBook(), remoteConfig, 'other-device');
    const { config } = mergeBookConfig(local, remote);

    expect(config.location).toBe('epubcfi(/6/30!/4/2)');
    expect(config.progress).toEqual([300, 400]);
    expect(config.progressUpdatedAt).toBe(6000);
  });

  it('keeps local progress on equal progressUpdatedAt tie', () => {
    const local: BookConfig = {
      location: 'local-cfi',
      progress: [100, 200],
      progressUpdatedAt: 5000,
      updatedAt: 5000,
      booknotes: [],
    };
    const remote = buildRemotePayload(
      makeBook(),
      {
        location: 'remote-cfi',
        progress: [99, 200],
        progressUpdatedAt: 5000,
        updatedAt: 8000,
        booknotes: [],
      },
      'other-device',
    );
    const { config } = mergeBookConfig(local, remote);
    expect(config.location).toBe('local-cfi');
  });

  it('preserveFresherProgress blocks stale sync snapshot from overwriting pages turned mid-flight', () => {
    const liveAfterUserTurnedPage: BookConfig = {
      location: 'page-205',
      progress: [205, 400],
      progressUpdatedAt: 7000,
      updatedAt: 7000,
      booknotes: [],
    };
    const staleSyncPayload: BookConfig = {
      location: 'page-200',
      progress: [200, 400],
      progressUpdatedAt: 6000,
      updatedAt: 7500,
      booknotes: [{ id: 'n1', type: 'bookmark', cfi: 'c1', note: '', createdAt: 1, updatedAt: 1 }],
    };

    const safe = preserveFresherProgress(liveAfterUserTurnedPage, staleSyncPayload);
    expect(safe.location).toBe('page-205');
    expect(safe.progress).toEqual([205, 400]);
    expect(safe.progressUpdatedAt).toBe(7000);
    expect(safe.booknotes).toHaveLength(1);
    expect(resolveProgressTimestamp(safe)).toBe(7000);
  });

  it('mergeBookMetadata protects shelf progress with independent progressUpdatedAt', () => {
    const local = makeBook({
      progress: [250, 500],
      progressUpdatedAt: 8000,
      updatedAt: 8000,
    });
    const remote = makeBook({
      title: 'Renamed Title',
      progress: [50, 500],
      progressUpdatedAt: 3000,
      updatedAt: 9500,
    });
    const merged = mergeBookMetadata(local, remote);
    expect(merged.title).toBe('Renamed Title');
    expect(merged.progress).toEqual([250, 500]);
    expect(merged.progressUpdatedAt).toBe(8000);
  });
});
