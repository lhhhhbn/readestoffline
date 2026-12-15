import { describe, expect, it } from 'vitest';
import type { ViewSettings } from '@/types/book';
import {
  applyOrientationProfileToViewSettings,
  clampFixedLayoutModeForOrientation,
  extractOrientationLayoutProfile,
  updateOrientationLayoutsForKey,
} from '@/utils/orientationLayout';

const makeViewSettings = (overrides: Partial<ViewSettings> = {}): ViewSettings =>
  ({
    useBookLayout: false,
    paragraphMargin: 1,
    lineHeight: 1.6,
    wordSpacing: 0,
    letterSpacing: 0,
    textIndent: 0,
    fullJustification: true,
    hyphenation: true,
    marginTopPx: 44,
    marginBottomPx: 44,
    marginLeftPx: 24,
    marginRightPx: 24,
    compactMarginTopPx: 16,
    compactMarginBottomPx: 16,
    compactMarginLeftPx: 16,
    compactMarginRightPx: 16,
    gapPercent: 5,
    columnGapPx: 0,
    maxColumnCount: 2,
    maxInlineSize: 720,
    maxBlockSize: 1440,
    scrolled: false,
    scrolledDirection: 'vertical',
    spreadMode: 'none',
    ...overrides,
  }) as ViewSettings;

describe('orientationLayout', () => {
  it('stores Paragraph, Page, and per-format fixed-layout 4-way mode independently per orientation', () => {
    let layouts = updateOrientationLayoutsForKey(undefined, 'portrait', 'lineHeight', 1.8);
    layouts = updateOrientationLayoutsForKey(layouts!, 'portrait', 'marginLeftPx', 16);
    layouts = updateOrientationLayoutsForKey(layouts!, 'portrait', 'spreadMode', 'none', {
      isFixedLayout: true,
      bookFormat: 'PDF',
      currentViewSettings: makeViewSettings({ scrolled: false, spreadMode: 'none' }),
      isMobile: true,
    });

    layouts = updateOrientationLayoutsForKey(layouts!, 'landscape', 'lineHeight', 1.4);
    layouts = updateOrientationLayoutsForKey(layouts!, 'landscape', 'marginLeftPx', 48);
    layouts = updateOrientationLayoutsForKey(layouts!, 'landscape', 'spreadMode', 'auto', {
      isFixedLayout: true,
      bookFormat: 'PDF',
      currentViewSettings: makeViewSettings({ scrolled: false, spreadMode: 'auto' }),
      isMobile: true,
    });
    layouts = updateOrientationLayoutsForKey(layouts!, 'landscape', 'scrolled', true, {
      isFixedLayout: true,
      bookFormat: 'CBZ',
      currentViewSettings: makeViewSettings({
        scrolled: true,
        scrolledDirection: 'horizontal',
        spreadMode: 'none',
      }),
      isMobile: true,
    });

    // Switch to landscape PDF -> gets landscape paragraph/page + double page
    const landscapePdf = applyOrientationProfileToViewSettings(
      makeViewSettings(),
      layouts?.landscape,
      { orientation: 'landscape', isMobile: true, isFixedLayout: true, bookFormat: 'PDF' },
    );
    expect(landscapePdf.changed).toBe(true);
    expect(landscapePdf.nextViewSettings.lineHeight).toBe(1.4);
    expect(landscapePdf.nextViewSettings.marginLeftPx).toBe(48);
    expect(landscapePdf.nextViewSettings.spreadMode).toBe('auto');
    expect(landscapePdf.nextViewSettings.scrolled).toBe(false);

    // Switch to portrait PDF -> gets portrait paragraph/page + single page
    const portraitPdf = applyOrientationProfileToViewSettings(
      landscapePdf.nextViewSettings,
      layouts?.portrait,
      { orientation: 'portrait', isMobile: true, isFixedLayout: true, bookFormat: 'PDF' },
    );
    expect(portraitPdf.changed).toBe(true);
    expect(portraitPdf.nextViewSettings.lineHeight).toBe(1.8);
    expect(portraitPdf.nextViewSettings.marginLeftPx).toBe(16);
    expect(portraitPdf.nextViewSettings.spreadMode).toBe('none');
  });

  it('auto-switches fixed-layout double-page to single-page when rotating to mobile portrait even with separate switch OFF', () => {
    const landscapeDoublePage = makeViewSettings({ scrolled: false, spreadMode: 'auto' });
    const rotatedToPortrait = applyOrientationProfileToViewSettings(
      landscapeDoublePage,
      undefined, // separateOrientationLayout is OFF
      { orientation: 'portrait', isMobile: true, isFixedLayout: true, bookFormat: 'PDF' },
    );
    expect(rotatedToPortrait.changed).toBe(true);
    expect(rotatedToPortrait.nextViewSettings.spreadMode).toBe('none');
    expect(rotatedToPortrait.nextViewSettings.scrolled).toBe(false);
  });

  it('clamps portrait double-page to single-page while preserving vertical/horizontal scroll modes', () => {
    expect(
      clampFixedLayoutModeForOrientation(
        { scrolled: false, scrolledDirection: 'vertical', spreadMode: 'auto' },
        'portrait',
        true,
      ),
    ).toEqual({ scrolled: false, scrolledDirection: 'vertical', spreadMode: 'none' });

    expect(
      clampFixedLayoutModeForOrientation(
        { scrolled: true, scrolledDirection: 'horizontal', spreadMode: 'auto' },
        'portrait',
        true,
      ),
    ).toEqual({ scrolled: true, scrolledDirection: 'horizontal', spreadMode: 'auto' });
  });

  it('extracts unified profile for both orientations when turning the switch OFF', () => {
    const current = makeViewSettings({
      lineHeight: 1.9,
      marginTopPx: 60,
      scrolled: false,
      spreadMode: 'auto',
    });
    const portrait = extractOrientationLayoutProfile(current, undefined, 'PDF', 'portrait', true);
    const landscape = extractOrientationLayoutProfile(current, undefined, 'PDF', 'landscape', true);
    expect(portrait.lineHeight).toBe(1.9);
    expect(landscape.lineHeight).toBe(1.9);
    expect(portrait.marginTopPx).toBe(60);
    expect(landscape.marginTopPx).toBe(60);
    expect(portrait.fixedLayoutByFormat?.['PDF']?.spreadMode).toBe('none');
    expect(landscape.fixedLayoutByFormat?.['PDF']?.spreadMode).toBe('auto');
  });
});
