import type { ViewSettings } from '@/types/book';
import type {
  FixedLayoutViewMode,
  OrientationLayoutProfile,
  OrientationLayouts,
} from '@/types/settings';

export type ScreenOrientationKind = 'portrait' | 'landscape';

export const ORIENTATION_PARAGRAPH_KEYS = [
  'useBookLayout',
  'paragraphMargin',
  'lineHeight',
  'wordSpacing',
  'letterSpacing',
  'textIndent',
  'fullJustification',
  'hyphenation',
] as const;

export const ORIENTATION_PAGE_KEYS = [
  'marginTopPx',
  'marginBottomPx',
  'marginLeftPx',
  'marginRightPx',
  'compactMarginTopPx',
  'compactMarginBottomPx',
  'compactMarginLeftPx',
  'compactMarginRightPx',
  'gapPercent',
  'columnGapPx',
  'maxColumnCount',
  'maxInlineSize',
  'maxBlockSize',
] as const;

export const ORIENTATION_LAYOUT_KEYS = [
  ...ORIENTATION_PARAGRAPH_KEYS,
  ...ORIENTATION_PAGE_KEYS,
] as const;

export type OrientationLayoutKey = (typeof ORIENTATION_LAYOUT_KEYS)[number];

const ORIENTATION_LAYOUT_KEY_SET = new Set<string>(ORIENTATION_LAYOUT_KEYS);

export const FIXED_LAYOUT_MODE_KEYS = ['scrolled', 'scrolledDirection', 'spreadMode'] as const;
const FIXED_LAYOUT_MODE_KEY_SET = new Set<string>(FIXED_LAYOUT_MODE_KEYS);

export const isOrientationLayoutKey = (key: keyof ViewSettings): key is OrientationLayoutKey =>
  ORIENTATION_LAYOUT_KEY_SET.has(key);

export const isFixedLayoutModeKey = (key: keyof ViewSettings): boolean =>
  FIXED_LAYOUT_MODE_KEY_SET.has(key);

export const getScreenOrientation = (): ScreenOrientationKind => {
  if (typeof window === 'undefined') return 'portrait';
  return window.innerWidth > window.innerHeight ? 'landscape' : 'portrait';
};

export const normalizeFixedLayoutFormat = (format?: string | null): string => {
  const cleaned = (format || 'FIXED').trim().toUpperCase();
  return cleaned || 'FIXED';
};

export const clampFixedLayoutModeForOrientation = (
  mode: FixedLayoutViewMode,
  orientation: ScreenOrientationKind,
  isMobile: boolean,
): FixedLayoutViewMode => {
  const scrolledDirection: 'vertical' | 'horizontal' =
    mode.scrolledDirection === 'horizontal' ? 'horizontal' : 'vertical';
  let spreadMode: 'auto' | 'none' = mode.spreadMode === 'auto' ? 'auto' : 'none';
  if (isMobile && orientation === 'portrait' && !mode.scrolled && spreadMode === 'auto') {
    spreadMode = 'none';
  }
  return {
    scrolled: Boolean(mode.scrolled),
    scrolledDirection,
    spreadMode,
  };
};

export const extractOrientationLayoutProfile = (
  viewSettings: Partial<ViewSettings> | undefined,
  existingProfile?: OrientationLayoutProfile,
  fixedLayoutFormat?: string | null,
  orientation?: ScreenOrientationKind,
  isMobile = false,
): OrientationLayoutProfile => {
  const next: OrientationLayoutProfile = {
    ...(existingProfile ?? {}),
    fixedLayoutByFormat: existingProfile?.fixedLayoutByFormat
      ? { ...existingProfile.fixedLayoutByFormat }
      : undefined,
  };
  if (viewSettings) {
    for (const key of ORIENTATION_LAYOUT_KEYS) {
      const value = viewSettings[key];
      if (value !== undefined) {
        (next as Record<string, unknown>)[key] = value;
      }
    }
    if (fixedLayoutFormat) {
      const fmt = normalizeFixedLayoutFormat(fixedLayoutFormat);
      const rawMode: FixedLayoutViewMode = {
        scrolled: Boolean(viewSettings.scrolled),
        scrolledDirection:
          viewSettings.scrolledDirection === 'horizontal' ? 'horizontal' : 'vertical',
        spreadMode: viewSettings.spreadMode === 'auto' ? 'auto' : 'none',
      };
      const clamped = orientation
        ? clampFixedLayoutModeForOrientation(rawMode, orientation, isMobile)
        : rawMode;
      next.fixedLayoutByFormat = {
        ...(next.fixedLayoutByFormat ?? {}),
        [fmt]: clamped,
      };
    }
  }
  return next;
};

export const updateOrientationLayoutsForKey = <K extends keyof ViewSettings>(
  orientationLayouts: OrientationLayouts | undefined,
  orientation: ScreenOrientationKind,
  key: K,
  value: ViewSettings[K],
  options?: {
    isFixedLayout?: boolean;
    bookFormat?: string | null;
    currentViewSettings?: Partial<ViewSettings>;
    isMobile?: boolean;
  },
): OrientationLayouts | null => {
  const currentProfile = orientationLayouts?.[orientation] ?? {};

  if (isOrientationLayoutKey(key)) {
    return {
      ...(orientationLayouts ?? {}),
      [orientation]: {
        ...currentProfile,
        [key]: value,
      },
    };
  }

  if (options?.isFixedLayout && isFixedLayoutModeKey(key)) {
    const fmt = normalizeFixedLayoutFormat(options.bookFormat);
    const prevMode = currentProfile.fixedLayoutByFormat?.[fmt];
    const baseMode: FixedLayoutViewMode = {
      scrolled: prevMode?.scrolled ?? Boolean(options.currentViewSettings?.scrolled ?? false),
      scrolledDirection:
        prevMode?.scrolledDirection ??
        (options.currentViewSettings?.scrolledDirection === 'horizontal'
          ? 'horizontal'
          : 'vertical'),
      spreadMode:
        prevMode?.spreadMode ??
        (options.currentViewSettings?.spreadMode === 'auto' ? 'auto' : 'none'),
    };
    const nextRaw: FixedLayoutViewMode = {
      ...baseMode,
      [key]: value,
    };
    const clamped = clampFixedLayoutModeForOrientation(
      nextRaw,
      orientation,
      options.isMobile ?? false,
    );
    return {
      ...(orientationLayouts ?? {}),
      [orientation]: {
        ...currentProfile,
        fixedLayoutByFormat: {
          ...(currentProfile.fixedLayoutByFormat ?? {}),
          [fmt]: clamped,
        },
      },
    };
  }

  return null;
};

export const applyOrientationProfileToViewSettings = (
  viewSettings: ViewSettings,
  profile: OrientationLayoutProfile | undefined,
  options: {
    orientation: ScreenOrientationKind;
    isMobile: boolean;
    isFixedLayout: boolean;
    bookFormat?: string | null;
  },
): { nextViewSettings: ViewSettings; changed: boolean } => {
  const next: ViewSettings = { ...viewSettings };
  let changed = false;

  if (profile) {
    for (const key of ORIENTATION_LAYOUT_KEYS) {
      const value = profile[key];
      if (value !== undefined && next[key] !== value) {
        (next as unknown as Record<string, unknown>)[key] = value;
        changed = true;
      }
    }

    if (options.isFixedLayout) {
      const fmt = normalizeFixedLayoutFormat(options.bookFormat);
      const savedMode = profile.fixedLayoutByFormat?.[fmt];
      if (savedMode) {
        const clamped = clampFixedLayoutModeForOrientation(
          savedMode,
          options.orientation,
          options.isMobile,
        );
        if (next.scrolled !== clamped.scrolled) {
          next.scrolled = clamped.scrolled;
          changed = true;
        }
        if (next.scrolledDirection !== clamped.scrolledDirection) {
          next.scrolledDirection = clamped.scrolledDirection;
          changed = true;
        }
        if (next.spreadMode !== clamped.spreadMode) {
          next.spreadMode = clamped.spreadMode;
          changed = true;
        }
      }
    }
  }

  // Always enforce mobile portrait single-page rule for fixed-layout books.
  if (
    options.isMobile &&
    options.orientation === 'portrait' &&
    options.isFixedLayout &&
    !next.scrolled &&
    next.spreadMode === 'auto'
  ) {
    next.spreadMode = 'none';
    changed = true;
  }

  return { nextViewSettings: next, changed };
};
