'use client';

import type { ReactNode } from 'react';

// Local fork: PostHog telemetry is completely stripped to simplify bundle size and privacy.
export const initPostHog = () => {};

export const CSPostHogProvider = ({ children }: { children: ReactNode }) => {
  return <>{children}</>;
};
