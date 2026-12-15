// @vitest-environment node
import { describe, expect, test } from 'vitest';

import {
  ABS_OFFLINE_REQUIRES_PREMIUM,
  isAbsOfflineAllowed,
  isAbsOfflineInPlan,
} from '@/utils/access';

describe('isAbsOfflineInPlan', () => {
  test('all plans can download Audiobookshelf books for offline use', () => {
    expect(isAbsOfflineInPlan('plus', false)).toBe(true);
    expect(isAbsOfflineInPlan('pro', false)).toBe(true);
    expect(isAbsOfflineInPlan('purchase', false)).toBe(true);
    expect(isAbsOfflineInPlan('free', false)).toBe(true);
  });
});

describe('isAbsOfflineAllowed (ungated)', () => {
  test('offline Audiobookshelf downloads are always allowed without paywall', () => {
    expect(ABS_OFFLINE_REQUIRES_PREMIUM).toBe(false);
    expect(isAbsOfflineAllowed('free', false)).toBe(true);
    expect(isAbsOfflineAllowed('plus', false)).toBe(true);
    expect(isAbsOfflineAllowed('pro', false)).toBe(true);
    expect(isAbsOfflineAllowed('purchase', false)).toBe(true);
    expect(isAbsOfflineAllowed('free', true)).toBe(true);
  });
});
