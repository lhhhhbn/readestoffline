// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import { jwtDecode } from 'jwt-decode';
import {
  getCustomizationPurchased,
  isAnkiAllowed,
  isCustomizationAllowed,
  isCustomTranslatorAllowed,
  isSelfHosted,
} from '@/utils/access';

vi.mock('jwt-decode', () => ({ jwtDecode: vi.fn() }));

const mockToken = (claims: Record<string, unknown>) => {
  (jwtDecode as unknown as ReturnType<typeof vi.fn>).mockReturnValue(claims);
  return 'token';
};

describe('getCustomizationPurchased', () => {
  it('reads the claim minted by custom_access_token_hook', () => {
    expect(getCustomizationPurchased(mockToken({ customization_purchased: true }))).toBe(true);
  });

  it('is false when the claim is absent, so old tokens do not unlock it', () => {
    expect(getCustomizationPurchased(mockToken({ plan: 'free' }))).toBe(false);
  });
});

describe('isCustomizationAllowed', () => {
  it('always allows locally available customization features regardless of plan or purchase', () => {
    expect(isCustomizationAllowed('free', true)).toBe(true);
    expect(isCustomizationAllowed('plus', false)).toBe(true);
    expect(isCustomizationAllowed('pro', false)).toBe(true);
    expect(isCustomizationAllowed('purchase', false)).toBe(true);
    expect(isCustomizationAllowed('free', false)).toBe(true);
  });
});

// A self-hosted deployment has no store to buy from, and the operator already
// runs the infrastructure the paywall funds, so everything is unlocked.
describe('self-hosted deployments', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is off by default', () => {
    expect(isSelfHosted()).toBe(false);
  });

  it('unlocks premium for a signed-in free user with no purchase', () => {
    vi.stubEnv('SELF_HOSTED', 'true');
    expect(isCustomizationAllowed('free', false)).toBe(true);
  });

  it('unlocks premium with no login at all, where the plan reads free', () => {
    vi.stubEnv('NEXT_PUBLIC_SELF_HOSTED', 'true');
    expect(isCustomizationAllowed('free', false)).toBe(true);
  });

  // `??` stops at an empty string, so a blank SELF_HOSTED would mask the
  // public variable and silently re-lock a self-hosted deployment.
  it('falls through an explicitly empty SELF_HOSTED', () => {
    vi.stubEnv('SELF_HOSTED', '');
    vi.stubEnv('NEXT_PUBLIC_SELF_HOSTED', 'true');
    expect(isSelfHosted()).toBe(true);
  });
});

describe('isCustomTranslatorAllowed', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('always allows custom translators with or without a token', () => {
    expect(isCustomTranslatorAllowed(mockToken({ plan: 'plus' }))).toBe(true);
    expect(isCustomTranslatorAllowed(mockToken({ customization_purchased: true }))).toBe(true);
    expect(isCustomTranslatorAllowed(mockToken({ plan: 'free' }))).toBe(true);
    expect(
      isCustomTranslatorAllowed(mockToken({ plan: 'free', storage_purchased_bytes: 1e9 })),
    ).toBe(true);
    expect(isCustomTranslatorAllowed(null)).toBe(true);
  });
});

describe('isAnkiAllowed', () => {
  it('is always allowed without login or paid plan', () => {
    expect(isAnkiAllowed('free', false)).toBe(true);
    expect(isAnkiAllowed('plus', false)).toBe(true);
    expect(isAnkiAllowed('pro', false)).toBe(true);
    expect(isAnkiAllowed('free', true)).toBe(true);
    expect(isAnkiAllowed('purchase', false)).toBe(true);
  });
});
