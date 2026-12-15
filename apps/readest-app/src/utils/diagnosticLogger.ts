export type DiagLevel = 'error' | 'warn' | 'info' | 'debug' | 'trace';

export type DiagScope =
  | 'sync'
  | 'book-open'
  | 'page-turn'
  | 'pdf-render'
  | 'reader-ui'
  | 'web-browser'
  | 'other';

export const DIAG_LEVELS: readonly DiagLevel[] = ['error', 'warn', 'info', 'debug', 'trace'];

export const DIAG_SCOPES: readonly DiagScope[] = [
  'sync',
  'book-open',
  'page-turn',
  'pdf-render',
  'reader-ui',
  'web-browser',
  'other',
];

export const DIAG_MAX_ENTRIES_OPTIONS = [5000, 15000, 30000, 50000] as const;

const LEVEL_SHORT: Record<DiagLevel, string> = {
  error: 'E',
  warn: 'W',
  info: 'I',
  debug: 'D',
  trace: 'T',
};

export interface DiagnosticEntry {
  seq: number;
  ts?: string;
  t: number;
  level: DiagLevel;
  scope: DiagScope;
  cat: string;
  event: string;
  durMs?: number;
  data?: Record<string, unknown>;
}

export interface DiagLoggerConfig {
  enabled: boolean;
  compact: boolean;
  maxEntries: number;
  levels: Record<DiagLevel, boolean>;
  scopes: Record<DiagScope, boolean>;
}

export interface DiagQueryOptions {
  limit?: number;
  level?: DiagLevel | 'all';
  scope?: DiagScope | 'all';
  search?: string;
}

export interface DiagQueryResult {
  entries: DiagnosticEntry[];
  totalMatched: number;
}

export type DiagLogFn = (
  cat: string,
  event: string,
  data?: Record<string, unknown>,
  durMs?: number,
  level?: DiagLevel,
) => void;

declare global {
  var __readestDiagLog: DiagLogFn | undefined;
}

const LEGACY_STORAGE_KEY = 'readest_diag_logger_enabled';
const CONFIG_STORAGE_KEY = 'readest_diag_logger_config_v2';
const DEFAULT_MAX_ENTRIES = 15000;
const MAX_STRING_LEN_COMPACT = 160;
const MAX_STRING_LEN_ERROR = 2000;
const NOTIFY_COALESCE_MS = 250;

const createDefaultConfig = (): DiagLoggerConfig => ({
  enabled: true,
  compact: true,
  maxEntries: DEFAULT_MAX_ENTRIES,
  levels: {
    error: true,
    warn: true,
    info: true,
    debug: true,
    trace: false,
  },
  scopes: {
    sync: true,
    'book-open': true,
    'page-turn': true,
    'pdf-render': true,
    'reader-ui': true,
    'web-browser': true,
    other: true,
  },
});

let configCache: DiagLoggerConfig | null = null;
// O(1) ring buffer storage to avoid periodic array slicing / GC churn.
let ring: (DiagnosticEntry | undefined)[] = [];
let ringCapacity = 0;
let ringHead = 0;
let ringSize = 0;
let nextSeq = 1;
let droppedCount = 0;
const sessionOriginMs = Date.now();
const sessionOriginIso = new Date(sessionOriginMs).toISOString();
const listeners = new Set<() => void>();
let notifyTimer: ReturnType<typeof setTimeout> | null = null;

// Memoize category -> scope resolution to keep hot-path lookups O(1).
const scopeCache = new Map<string, DiagScope>();

const roundMs = (value: number): number => Math.round(value * 100) / 100;

export const diagNow = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now() - sessionOriginMs;

export const resolveDiagScope = (cat: string): DiagScope => {
  const cached = scopeCache.get(cat);
  if (cached !== undefined) return cached;
  let scope: DiagScope = 'other';
  if (cat === 'sync' || cat.startsWith('sync:') || cat.startsWith('sync-')) {
    scope = 'sync';
  } else if (cat === 'book-open') {
    scope = 'book-open';
  } else if (cat === 'tap' || cat === 'turn' || cat === 'native-paper' || cat === 'page-turn') {
    scope = 'page-turn';
  } else if (cat === 'pdf' || cat === 'pdf-render') {
    scope = 'pdf-render';
  } else if (cat === 'ui' || cat === 'reader-ui') {
    scope = 'reader-ui';
  } else if (cat === 'web-browser' || cat.startsWith('browser')) {
    scope = 'web-browser';
  }
  if (scopeCache.size < 256) scopeCache.set(cat, scope);
  return scope;
};

const inferDefaultLevel = (cat: string, event: string): DiagLevel => {
  if (event.includes('error') || event.includes('fail')) return 'error';
  if (event.includes('warn') || event.includes('abort') || event.includes('retry')) return 'warn';
  if (
    event === 'detail-skip' ||
    event === 'detail-schedule' ||
    event === 'render-skip' ||
    event === 'prepare-capture-trigger'
  ) {
    return 'trace';
  }
  if (cat === 'native-paper' && (event === 'op:idle' || event === 'op:cover')) {
    return 'debug';
  }
  return 'info';
};

const simplifyData = (
  data: Record<string, unknown> | undefined,
  compact: boolean,
  level: DiagLevel = 'info',
): Record<string, unknown> | undefined => {
  if (!data) return undefined;
  if (!compact) return data;
  const maxLen =
    level === 'error' || level === 'warn' ? MAX_STRING_LEN_ERROR : MAX_STRING_LEN_COMPACT;
  let out: Record<string, unknown> | undefined;
  for (const key in data) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
    const value = data[key];
    if (value === undefined || value === null) continue;
    let normalized: unknown = value;
    if (typeof value === 'string') {
      if (value.length > maxLen) {
        normalized = `${value.slice(0, maxLen)}…(+${value.length - maxLen})`;
      }
    } else if (typeof value === 'number') {
      normalized = Number.isFinite(value) ? roundMs(value) : String(value);
    } else if (typeof value === 'object' && !Array.isArray(value)) {
      let empty = true;
      for (const k in value as Record<string, unknown>) {
        if (Object.prototype.hasOwnProperty.call(value, k)) {
          empty = false;
          break;
        }
      }
      if (empty) continue;
    }
    if (!out) out = {};
    out[key] = normalized;
  }
  return out;
};

const readStoredConfig = (): DiagLoggerConfig => {
  const defaults = createDefaultConfig();
  try {
    if (typeof localStorage === 'undefined') return defaults;
    const rawV2 = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<DiagLoggerConfig>;
      return {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : defaults.enabled,
        compact: typeof parsed.compact === 'boolean' ? parsed.compact : defaults.compact,
        maxEntries:
          typeof parsed.maxEntries === 'number' && parsed.maxEntries >= 100
            ? Math.min(100000, Math.floor(parsed.maxEntries))
            : defaults.maxEntries,
        levels: {
          ...defaults.levels,
          ...(parsed.levels ?? {}),
        },
        scopes: {
          ...defaults.scopes,
          ...(parsed.scopes ?? {}),
        },
      };
    }
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacy === '0' || legacy === 'false') {
      return { ...defaults, enabled: false };
    }
    return defaults;
  } catch {
    return defaults;
  }
};

const persistConfig = (cfg: DiagLoggerConfig): void => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg));
      localStorage.setItem(LEGACY_STORAGE_KEY, cfg.enabled ? '1' : '0');
    }
  } catch {
    // Ignore storage write errors in restricted environments.
  }
};

const ensureConfig = (): DiagLoggerConfig => {
  if (!configCache) {
    configCache = readStoredConfig();
  }
  return configCache;
};

const flushListeners = () => {
  notifyTimer = null;
  if (listeners.size === 0) return;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors so logging never breaks caller flows.
    }
  }
};

const notifyListeners = (immediate = false) => {
  if (listeners.size === 0) return;
  if (immediate) {
    if (notifyTimer !== null) {
      clearTimeout(notifyTimer);
      notifyTimer = null;
    }
    flushListeners();
    return;
  }
  if (notifyTimer !== null) return;
  notifyTimer = setTimeout(flushListeners, NOTIFY_COALESCE_MS);
};

const resizeRing = (newCapacity: number) => {
  const cap = Math.max(1, Math.floor(newCapacity));
  if (cap === ringCapacity && ring.length === cap) return;
  const next = new Array<DiagnosticEntry | undefined>(cap);
  const keepCount = Math.min(ringSize, cap);
  const skip = ringSize - keepCount;
  if (skip > 0) droppedCount += skip;
  for (let i = 0; i < keepCount; i++) {
    next[i] = ring[(ringHead + skip + i) % ringCapacity];
  }
  ring = next;
  ringCapacity = cap;
  ringHead = 0;
  ringSize = keepCount;
};

const pushRing = (entry: DiagnosticEntry, maxEntries: number) => {
  if (ringCapacity !== maxEntries) {
    resizeRing(maxEntries);
  }
  if (ringSize < ringCapacity) {
    ring[(ringHead + ringSize) % ringCapacity] = entry;
    ringSize++;
  } else {
    ring[ringHead] = entry;
    ringHead = (ringHead + 1) % ringCapacity;
    droppedCount++;
  }
};

export const getDiagConfig = (): DiagLoggerConfig => {
  const cfg = ensureConfig();
  return {
    ...cfg,
    levels: { ...cfg.levels },
    scopes: { ...cfg.scopes },
  };
};

export const updateDiagConfig = (patch: Partial<DiagLoggerConfig>): DiagLoggerConfig => {
  const current = ensureConfig();
  const next: DiagLoggerConfig = {
    enabled: patch.enabled ?? current.enabled,
    compact: patch.compact ?? current.compact,
    maxEntries:
      patch.maxEntries !== undefined
        ? Math.max(1, Math.min(100000, Math.floor(patch.maxEntries)))
        : current.maxEntries,
    levels: patch.levels ? { ...current.levels, ...patch.levels } : { ...current.levels },
    scopes: patch.scopes ? { ...current.scopes, ...patch.scopes } : { ...current.scopes },
  };
  configCache = next;
  if (ringCapacity > 0 && ringCapacity !== next.maxEntries) {
    resizeRing(next.maxEntries);
  }
  persistConfig(next);
  notifyListeners(true);
  return getDiagConfig();
};

export const isDiagEnabled = (): boolean => ensureConfig().enabled;

export const setDiagEnabled = (enabled: boolean): void => {
  updateDiagConfig({ enabled });
};

export const setDiagCompact = (compact: boolean): void => {
  updateDiagConfig({ compact });
};

export const setDiagMaxEntries = (limit: number): void => {
  updateDiagConfig({ maxEntries: limit });
};

export const setDiagLevelEnabled = (level: DiagLevel, enabled: boolean): void => {
  const current = ensureConfig();
  updateDiagConfig({ levels: { ...current.levels, [level]: enabled } });
};

export const setDiagScopeEnabled = (scope: DiagScope, enabled: boolean): void => {
  const current = ensureConfig();
  updateDiagConfig({ scopes: { ...current.scopes, [scope]: enabled } });
};

export const isDiagLevelEnabled = (level: DiagLevel): boolean => ensureConfig().levels[level];

export const isDiagScopeEnabled = (scope: DiagScope): boolean => ensureConfig().scopes[scope];

export const diagLog: DiagLogFn = (cat, event, data, durMs, level) => {
  const cfg = ensureConfig();
  if (!cfg.enabled) return;
  const resolvedLevel = level ?? inferDefaultLevel(cat, event);
  if (!cfg.levels[resolvedLevel]) return;
  const scope = resolveDiagScope(cat);
  // Always record error-level events regardless of scope filter so app errors are never lost.
  if (resolvedLevel !== 'error' && !cfg.scopes[scope]) return;

  const cleanedData = simplifyData(data, cfg.compact, resolvedLevel);
  const entry: DiagnosticEntry = {
    seq: nextSeq++,
    t: roundMs(diagNow()),
    level: resolvedLevel,
    scope,
    cat,
    event,
    ...(durMs !== undefined ? { durMs: roundMs(durMs) } : {}),
    ...(cleanedData !== undefined ? { data: cleanedData } : {}),
  };

  pushRing(entry, cfg.maxEntries);
  notifyListeners(false);
};

export const diagError = (
  cat: string,
  event: string,
  data?: Record<string, unknown>,
  durMs?: number,
) => diagLog(cat, event, data, durMs, 'error');

export const diagWarn = (
  cat: string,
  event: string,
  data?: Record<string, unknown>,
  durMs?: number,
) => diagLog(cat, event, data, durMs, 'warn');

export const diagInfo = (
  cat: string,
  event: string,
  data?: Record<string, unknown>,
  durMs?: number,
) => diagLog(cat, event, data, durMs, 'info');

export const diagDebug = (
  cat: string,
  event: string,
  data?: Record<string, unknown>,
  durMs?: number,
) => diagLog(cat, event, data, durMs, 'debug');

export const diagTrace = (
  cat: string,
  event: string,
  data?: Record<string, unknown>,
  durMs?: number,
) => diagLog(cat, event, data, durMs, 'trace');

export const getDiagEntries = (): readonly DiagnosticEntry[] => {
  if (ringSize === 0) return [];
  const out = new Array<DiagnosticEntry>(ringSize);
  for (let i = 0; i < ringSize; i++) {
    out[i] = ring[(ringHead + i) % ringCapacity]!;
  }
  return out;
};

/**
 * Fast reverse-scan query for log preview UI: scans newest-first and only
 * collects up to `limit` matching entries without copying the whole ring.
 */
export const queryDiagEntries = (options: DiagQueryOptions = {}): DiagQueryResult => {
  const limit = Math.max(1, Math.min(2000, options.limit ?? 150));
  const levelFilter = options.level && options.level !== 'all' ? options.level : null;
  const scopeFilter = options.scope && options.scope !== 'all' ? options.scope : null;
  const needle = options.search?.trim().toLowerCase() ?? '';

  const entries: DiagnosticEntry[] = [];
  let totalMatched = 0;

  for (let i = ringSize - 1; i >= 0; i--) {
    const entry = ring[(ringHead + i) % ringCapacity];
    if (!entry) continue;
    if (levelFilter && entry.level !== levelFilter) continue;
    if (scopeFilter && entry.scope !== scopeFilter) continue;
    if (needle) {
      const hay =
        `${entry.cat} ${entry.event} ${entry.data ? JSON.stringify(entry.data) : ''}`.toLowerCase();
      if (!hay.includes(needle)) continue;
    }
    totalMatched++;
    if (entries.length < limit) {
      entries.push(entry);
    }
  }
  return { entries, totalMatched };
};

export const getDiagEntryCount = (): number => ringSize;

export const getDiagDroppedCount = (): number => droppedCount;

export const clearDiagLogs = (): void => {
  ring = [];
  ringCapacity = 0;
  ringHead = 0;
  ringSize = 0;
  droppedCount = 0;
  notifyListeners(true);
};

export const subscribeDiagLogs = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && notifyTimer !== null) {
      clearTimeout(notifyTimer);
      notifyTimer = null;
    }
  };
};

export const setDiagMaxEntriesForTest = (limit: number): void => {
  const cfg = ensureConfig();
  cfg.maxEntries = Math.max(1, Math.floor(limit));
  if (ringCapacity > 0) {
    resizeRing(cfg.maxEntries);
  }
};

export const resetDiagLoggerForTest = (): void => {
  if (notifyTimer !== null) {
    clearTimeout(notifyTimer);
    notifyTimer = null;
  }
  configCache = createDefaultConfig();
  ring = [];
  ringCapacity = 0;
  ringHead = 0;
  ringSize = 0;
  nextSeq = 1;
  droppedCount = 0;
  listeners.clear();
};

const collectEnvMeta = (): Record<string, unknown> => {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const win = typeof window !== 'undefined' ? window : undefined;
  const ua = nav?.userAgent ?? '';
  const maxTouchPoints = nav?.maxTouchPoints ?? 0;
  const isMobileWebView =
    /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
  const vv = win?.visualViewport;
  return {
    userAgent: ua,
    maxTouchPoints,
    isMobileWebView,
    devicePixelRatio: win?.devicePixelRatio ?? null,
    innerWidth: win?.innerWidth ?? null,
    innerHeight: win?.innerHeight ?? null,
    screenWidth: win?.screen?.width ?? null,
    screenHeight: win?.screen?.height ?? null,
    visualViewport: vv
      ? {
          width: roundMs(vv.width),
          height: roundMs(vv.height),
          scale: roundMs(vv.scale),
        }
      : null,
  };
};

export const formatDiagEntryLine = (entry: DiagnosticEntry, compact = true): string => {
  if (compact) {
    const compactRow: Record<string, unknown> = {
      seq: entry.seq,
      t: entry.t,
      lvl: LEVEL_SHORT[entry.level],
      cat: entry.cat,
      event: entry.event,
    };
    if (entry.durMs !== undefined) compactRow['durMs'] = entry.durMs;
    if (entry.data !== undefined) compactRow['data'] = entry.data;
    return JSON.stringify(compactRow);
  }
  return JSON.stringify({
    ...entry,
    ts: entry.ts ?? new Date(sessionOriginMs + entry.t).toISOString(),
  });
};

export const formatDiagLogsJsonl = (extraMeta?: Record<string, unknown>): string => {
  const cfg = ensureConfig();
  const header = {
    type: 'session_meta',
    sessionOriginIso,
    exportedAt: new Date().toISOString(),
    enabled: cfg.enabled,
    compact: cfg.compact,
    levels: cfg.levels,
    scopes: cfg.scopes,
    entryCount: ringSize,
    droppedCount,
    maxEntries: cfg.maxEntries,
    env: collectEnvMeta(),
    ...(extraMeta ? { meta: extraMeta } : {}),
  };
  const lines = new Array<string>(ringSize + 1);
  lines[0] = JSON.stringify(header);
  for (let i = 0; i < ringSize; i++) {
    const entry = ring[(ringHead + i) % ringCapacity]!;
    lines[i + 1] = formatDiagEntryLine(entry, cfg.compact);
  }
  return `${lines.join('\n')}\n`;
};

export const buildDiagFilename = (now = new Date()): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = now.getFullYear();
  const m = pad(now.getMonth() + 1);
  const d = pad(now.getDate());
  const hh = pad(now.getHours());
  const mm = pad(now.getMinutes());
  const ss = pad(now.getSeconds());
  return `readest-diag-${y}${m}${d}-${hh}${mm}${ss}.jsonl`;
};

// Expose a zero-dependency hook for submodules such as packages/foliate-js/pdf.js.
if (typeof globalThis !== 'undefined') {
  globalThis.__readestDiagLog = diagLog;
}

let globalErrorCaptureInstalled = false;
let inConsoleCapture = false;

const formatConsoleArgs = (args: unknown[]): { message: string; stack?: string } => {
  let stack: string | undefined;
  const parts = args.map((arg) => {
    if (arg instanceof Error) {
      if (!stack && arg.stack) stack = arg.stack.slice(0, 1800);
      const cause = 'cause' in arg && arg.cause ? ` (cause: ${String(arg.cause)})` : '';
      return `${arg.name}: ${arg.message}${cause}`;
    }
    if (typeof arg === 'string') return arg;
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  });
  return { message: parts.join(' ').slice(0, 1800), ...(stack ? { stack } : {}) };
};

/**
 * Capture all uncaught JS errors, unhandled Promise rejections, and console.error /
 * console.warn calls into the diagnostic ring buffer so exported logs always
 * contain every application error.
 */
export const installGlobalErrorCapture = (): void => {
  if (globalErrorCaptureInstalled || typeof window === 'undefined') return;
  if (typeof process !== 'undefined' && process.env?.['VITEST']) return;
  globalErrorCaptureInstalled = true;

  window.addEventListener(
    'error',
    (event: ErrorEvent) => {
      const err = event.error;
      diagLog(
        'runtime',
        'window-error',
        {
          message: event.message || (err instanceof Error ? err.message : 'Unknown error'),
          filename: event.filename || undefined,
          lineno: event.lineno || undefined,
          colno: event.colno || undefined,
          stack: err instanceof Error && err.stack ? err.stack.slice(0, 600) : undefined,
        },
        undefined,
        'error',
      );
    },
    true,
  );

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    diagLog(
      'runtime',
      'unhandled-rejection',
      {
        message: reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason),
        stack: reason instanceof Error && reason.stack ? reason.stack.slice(0, 600) : undefined,
      },
      undefined,
      'error',
    );
  });

  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    origError(...args);
    if (inConsoleCapture) return;
    inConsoleCapture = true;
    try {
      const formatted = formatConsoleArgs(args);
      diagLog('console', 'console-error', formatted, undefined, 'error');
    } finally {
      inConsoleCapture = false;
    }
  };

  const origWarn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    origWarn(...args);
    if (inConsoleCapture) return;
    inConsoleCapture = true;
    try {
      const formatted = formatConsoleArgs(args);
      diagLog('console', 'console-warn', formatted, undefined, 'warn');
    } finally {
      inConsoleCapture = false;
    }
  };
};

installGlobalErrorCapture();
