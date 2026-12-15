import { HardwarePageTurnerSettings, KeyBinding, KeyGesture } from '@/types/settings';
import { stubTranslation as _ } from '@/utils/misc';

export const DEFAULT_DOUBLE_PRESS_INTERVAL_MS = 300;
export const DEFAULT_LONG_PRESS_DURATION_MS = 500;
export const MIN_GESTURE_MS = 50;
export const MAX_GESTURE_MS = 5000;

export const clampGestureMs = (value: number | undefined, fallback: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(MAX_GESTURE_MS, Math.max(MIN_GESTURE_MS, Math.round(value)));
};

export const normalizeKeyGesture = (gesture?: KeyGesture): KeyGesture => gesture ?? 'single';

export type KeyCandidate = Pick<
  KeyBinding,
  'source' | 'id' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'altGraphKey' | 'gesture'
>;
// `refresh` is an e-ink-only action (full screen refresh to clear ghosting);
// the others navigate. All share the same key-binding machinery.
export type PageTurnAction = 'pagePrev' | 'pageNext' | 'sectionPrev' | 'sectionNext' | 'refresh';

export const PAGE_TURN_ACTIONS: PageTurnAction[] = [
  'pagePrev',
  'pageNext',
  'sectionPrev',
  'sectionNext',
  'refresh',
];

const NATIVE_KEY_LABELS: Record<string, string> = {
  MediaNext: _('Media Next'),
  MediaPrevious: _('Media Previous'),
  MediaPlayPause: _('Media Play/Pause'),
  MediaFastForward: _('Media Fast Forward'),
  MediaRewind: _('Media Rewind'),
  VolumeUp: _('Volume Up'),
  VolumeDown: _('Volume Down'),
  PencilDoubleTap: _('Pencil Double Tap'),
  PencilSqueeze: _('Pencil Squeeze'),
  PenSqueeze: _('Pen Squeeze'),
  PenSlideUp: _('Pen Slide Up'),
  PenSlideDown: _('Pen Slide Down'),
};

// Stylus gestures forwarded by the native bridge. Apple Pencil comes from the
// iOS bridge (#5501); Pen* gestures come from Android pen engines (#7875). They
// ride the native-key channel but must not trigger media-key interception,
// which claims MPRemoteCommandCenter and affects Now Playing (see usePagination).
const PENCIL_NATIVE_KEYS = new Set([
  'PencilDoubleTap',
  'PencilSqueeze',
  'PenSqueeze',
  'PenSlideUp',
  'PenSlideDown',
]);

export const isPencilNativeKey = (id: string): boolean => PENCIL_NATIVE_KEYS.has(id);

const DOM_KEY_LABELS: Record<string, string> = {
  ArrowLeft: _('Arrow Left'),
  ArrowRight: _('Arrow Right'),
  ArrowUp: _('Arrow Up'),
  ArrowDown: _('Arrow Down'),
  PageUp: _('Page Up'),
  PageDown: _('Page Down'),
  Space: _('Space'),
  Enter: _('Enter'),
  MediaTrackNext: _('Media Next'),
  MediaTrackPrevious: _('Media Previous'),
  MediaPlayPause: _('Media Play/Pause'),
};

const DOM_MODIFIERS = [
  ['ctrlKey', 'Ctrl', 'Control'],
  ['altKey', 'Alt', 'Alt'],
  ['altGraphKey', 'AltGraph', 'Alt'],
  ['shiftKey', 'Shift', 'Shift'],
  ['metaKey', 'Meta', 'Meta'],
] as const;

type DomKeyEventLike = Partial<
  Pick<
    KeyboardEvent,
    'code' | 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'getModifierState'
  >
> & { altGraphKey?: boolean };

/** Normalize a native key name (from the OS bridge) into a `KeyBinding`. */
export const normalizeNativeKey = (name: string): KeyBinding => ({
  source: 'native',
  id: name,
  label: NATIVE_KEY_LABELS[name] ?? name,
});

/** True while the recorder is seeing a modifier press, before the chord's main key. */
export const isModifierKeyEvent = (event: Pick<KeyboardEvent, 'code' | 'key'>): boolean =>
  /^(Control|Shift|Alt|Meta)(Left|Right)$/.test(event.code) ||
  ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(event.key);

/** Normalize a DOM keyboard event (including modifiers) into a `KeyBinding`. */
export const normalizeDomKeyEvent = (event: DomKeyEventLike): KeyBinding => {
  const id = event.code || event.key || '';
  const key = event.key || '';
  const baseLabel = DOM_KEY_LABELS[id] ?? (key.length === 1 ? key.toUpperCase() : id);
  // Browsers commonly expose AltGraph as AltRight with synthetic Ctrl+Alt
  // flags. Those flags describe the modifier itself, not an additional chord.
  const isAltGraph =
    key === 'AltGraph' || !!event.altGraphKey || event.getModifierState?.('AltGraph') === true;
  const modifiers = new Set(
    DOM_MODIFIERS.filter(
      ([field, , keyPrefix]) =>
        (field === 'altGraphKey' ? isAltGraph : event[field]) &&
        !id.startsWith(keyPrefix) &&
        !(isAltGraph && (field === 'ctrlKey' || field === 'altKey')),
    ).map(([field]) => field),
  );
  return {
    source: 'dom',
    id,
    label: baseLabel,
    ...(modifiers.has('ctrlKey') ? { ctrlKey: true } : {}),
    ...(modifiers.has('altKey') ? { altKey: true } : {}),
    ...(modifiers.has('shiftKey') ? { shiftKey: true } : {}),
    ...(modifiers.has('metaKey') ? { metaKey: true } : {}),
    ...(modifiers.has('altGraphKey') ? { altGraphKey: true } : {}),
  };
};

/** Render a binding label by translating each part of a modifier chord independently. */
export const formatKeyBindingLabel = (
  binding: KeyBinding,
  translate: (value: string) => string,
): string => {
  const base = [
    ...DOM_MODIFIERS.filter(([field]) => !!binding[field]).map(([, label]) => translate(label)),
    translate(binding.label),
  ].join(' + ');
  if (binding.gesture === 'double') return `${base} (${translate('Double Press')})`;
  if (binding.gesture === 'long') return `${base} (${translate('Long Press')})`;
  return base;
};

/** True when `candidate` is the same physical key and modifier chord as `binding` (ignoring gesture). */
export const matchesPhysicalKey = (
  binding: KeyBinding | null | undefined,
  candidate: KeyCandidate,
): boolean =>
  !!binding &&
  binding.source === candidate.source &&
  binding.id === candidate.id &&
  DOM_MODIFIERS.every(([field]) => !!binding[field] === !!candidate[field]);

/** True when `candidate` is the exact key + gesture described by `binding`. */
export const matchesBinding = (
  binding: KeyBinding | null | undefined,
  candidate: KeyCandidate,
): boolean =>
  matchesPhysicalKey(binding, candidate) &&
  normalizeKeyGesture(binding?.gesture) === normalizeKeyGesture(candidate.gesture);

export interface BoundGesturesForKey {
  single: boolean;
  double: boolean;
  long: boolean;
  any: boolean;
}

/**
 * Inspect which active gestures are bound to a physical key under `settings`.
 * Inactive gestures (e.g. a saved `double` binding while `doublePressEnabled` is
 * off) are excluded so they neither trigger nor delay single presses.
 */
export const getBoundGesturesForKey = (
  settings: HardwarePageTurnerSettings,
  candidate: KeyCandidate,
  filterAction?: (action: PageTurnAction) => boolean,
): BoundGesturesForKey => {
  const result: BoundGesturesForKey = { single: false, double: false, long: false, any: false };
  if (!settings.enabled) return result;

  for (const action of PAGE_TURN_ACTIONS) {
    const binding = settings.bindings[action];
    if (!matchesPhysicalKey(binding, candidate)) continue;
    if (filterAction && !filterAction(action)) continue;
    const gesture = normalizeKeyGesture(binding?.gesture);
    if (gesture === 'single') result.single = true;
    else if (gesture === 'double' && settings.doublePressEnabled) result.double = true;
    else if (gesture === 'long' && settings.longPressEnabled) result.long = true;
  }

  result.any = result.single || result.double || result.long;
  return result;
};

/**
 * Decide which page-turn action an incoming key + gesture triggers. Returns the
 * action, or `null` when the feature/gesture is disabled or the key is unbound.
 */
export const resolvePageTurn = (
  settings: HardwarePageTurnerSettings,
  candidate: KeyCandidate,
): PageTurnAction | null => {
  if (!settings.enabled) return null;
  const gesture = normalizeKeyGesture(candidate.gesture);
  if (gesture === 'double' && !settings.doublePressEnabled) return null;
  if (gesture === 'long' && !settings.longPressEnabled) return null;
  for (const action of PAGE_TURN_ACTIONS) {
    if (matchesBinding(settings.bindings[action], candidate)) return action;
  }
  return null;
};

export interface KeyGestureConfig {
  doubleEnabled: boolean;
  doubleIntervalMs: number;
  longEnabled: boolean;
  longDurationMs: number;
}

export interface KeyGestureRecognizerOptions<T extends KeyCandidate = KeyCandidate> {
  getConfig: (candidate: T) => KeyGestureConfig;
  onGesture: (candidate: T & { gesture: KeyGesture }) => void;
  /**
   * When a different key is pressed while another key has a pending single tap:
   * - `true` (default, runtime): flush the previous key's single tap immediately.
   * - `false` (learn mode): cancel the previous key's pending tap without firing it.
   */
  flushPendingOnOtherKey?: boolean;
}

export interface KeyGestureRecognizer<T extends KeyCandidate = KeyCandidate> {
  handleKeyDown: (candidate: T, repeat?: boolean) => void;
  handleKeyUp: (candidate: Pick<KeyCandidate, 'source' | 'id'>) => void;
  reset: () => void;
}

const getPhysicalKeyId = (candidate: Pick<KeyCandidate, 'source' | 'id'>): string =>
  `${candidate.source}:${candidate.id}`;

const getChordKeyId = (candidate: KeyCandidate): string =>
  `${candidate.source}:${candidate.id}:${candidate.ctrlKey ? 1 : 0}${candidate.altKey ? 1 : 0}${candidate.shiftKey ? 1 : 0}${candidate.metaKey ? 1 : 0}${candidate.altGraphKey ? 1 : 0}`;

/**
 * Isolates single, double, and long press gestures for the same physical key:
 * - Long press (>= `longDurationMs`): fires once on hold threshold; release and repeats are ignored.
 * - Double press (< `doubleIntervalMs` between presses): cancels pending single tap, fires once on
 *   the second keydown; second release and repeats are ignored (cannot trigger long or single).
 * - Single press: fires immediately when neither double nor long is enabled for that key, on keyup
 *   when only long is enabled, or after `doubleIntervalMs` when double is enabled.
 */
export const createKeyGestureRecognizer = <T extends KeyCandidate = KeyCandidate>(
  options: KeyGestureRecognizerOptions<T>,
): KeyGestureRecognizer<T> => {
  const { getConfig, onGesture, flushPendingOnOtherKey = true } = options;

  interface ActiveDownState {
    candidate: T;
    chordId: string;
    longTimer: ReturnType<typeof setTimeout> | null;
    longFired: boolean;
    doubleFired: boolean;
    doubleEnabled: boolean;
    doubleIntervalMs: number;
  }

  interface PendingSingleState {
    candidate: T;
    timer: ReturnType<typeof setTimeout>;
    timestamp: number;
  }

  const activeDown = new Map<string, ActiveDownState>();
  const pendingSingle = new Map<string, PendingSingleState>();

  const schedulePendingSingle = (chordId: string, candidate: T, intervalMs: number) => {
    const existing = pendingSingle.get(chordId);
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      pendingSingle.delete(chordId);
      onGesture({ ...candidate, gesture: 'single' });
    }, intervalMs);
    pendingSingle.set(chordId, { candidate, timer, timestamp: Date.now() });
  };

  const handleOtherPending = (currentChordId: string) => {
    for (const [chordId, pending] of Array.from(pendingSingle.entries())) {
      if (chordId === currentChordId) continue;
      clearTimeout(pending.timer);
      pendingSingle.delete(chordId);
      if (flushPendingOnOtherKey) {
        onGesture({ ...pending.candidate, gesture: 'single' });
      }
    }
  };

  const handleKeyDown = (candidate: T, repeat = false) => {
    if (repeat) return;

    const physId = getPhysicalKeyId(candidate);
    const chordId = getChordKeyId(candidate);
    if (activeDown.has(physId)) return;

    handleOtherPending(chordId);

    const cfg = getConfig(candidate);
    const doubleIntervalMs = clampGestureMs(cfg.doubleIntervalMs, DEFAULT_DOUBLE_PRESS_INTERVAL_MS);
    const longDurationMs = clampGestureMs(cfg.longDurationMs, DEFAULT_LONG_PRESS_DURATION_MS);

    // If a first tap is already pending for this exact chord and double-press is enabled,
    // a second press within the interval immediately resolves as a double press.
    const pending = pendingSingle.get(chordId);
    if (pending && cfg.doubleEnabled) {
      clearTimeout(pending.timer);
      pendingSingle.delete(chordId);
      if (Date.now() - pending.timestamp < doubleIntervalMs) {
        if (cfg.longEnabled) {
          // Track down state so releasing/holding the 2nd press cannot fire long or single.
          activeDown.set(physId, {
            candidate,
            chordId,
            longTimer: null,
            longFired: false,
            doubleFired: true,
            doubleEnabled: cfg.doubleEnabled,
            doubleIntervalMs,
          });
        }
        onGesture({ ...candidate, gesture: 'double' });
        return;
      }
    }

    // Fast path: neither double nor long press is active for this key.
    if (!cfg.longEnabled && !cfg.doubleEnabled) {
      onGesture({ ...candidate, gesture: 'single' });
      return;
    }

    // Double-press only (long-press off): start the double-press window immediately on keydown
    // so keys/devices that don't emit keyup still work cleanly.
    if (!cfg.longEnabled && cfg.doubleEnabled) {
      schedulePendingSingle(chordId, candidate, doubleIntervalMs);
      return;
    }

    // Long-press enabled (with or without double-press): wait for hold threshold or keyup.
    const state: ActiveDownState = {
      candidate,
      chordId,
      longTimer: null,
      longFired: false,
      doubleFired: false,
      doubleEnabled: cfg.doubleEnabled,
      doubleIntervalMs,
    };
    state.longTimer = setTimeout(() => {
      state.longTimer = null;
      state.longFired = true;
      onGesture({ ...state.candidate, gesture: 'long' });
    }, longDurationMs);
    activeDown.set(physId, state);
  };

  const handleKeyUp = (candidate: Pick<KeyCandidate, 'source' | 'id'>) => {
    const physId = getPhysicalKeyId(candidate);
    const state = activeDown.get(physId);
    if (!state) return;

    activeDown.delete(physId);
    if (state.longTimer) {
      clearTimeout(state.longTimer);
      state.longTimer = null;
    }
    if (state.longFired || state.doubleFired) {
      return;
    }

    if (state.doubleEnabled) {
      schedulePendingSingle(state.chordId, state.candidate, state.doubleIntervalMs);
    } else {
      onGesture({ ...state.candidate, gesture: 'single' });
    }
  };

  const reset = () => {
    for (const state of activeDown.values()) {
      if (state.longTimer) clearTimeout(state.longTimer);
    }
    activeDown.clear();
    for (const pending of pendingSingle.values()) {
      clearTimeout(pending.timer);
    }
    pendingSingle.clear();
  };

  return { handleKeyDown, handleKeyUp, reset };
};
