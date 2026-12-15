import type {
  GlobalSyncControls,
  GlobalSyncTargetToggles,
  GlobalSyncTriggerToggles,
  SystemSettings,
} from '@/types/settings';
import { useSettingsStore } from '@/store/settingsStore';

export type SyncTriggerKey = keyof GlobalSyncTriggerToggles;
export type SyncTargetKey = keyof GlobalSyncTargetToggles;
export type GlobalFileSyncStrategy = 'silent' | 'send' | 'receive';

export const SYNC_TRIGGER_KEYS: readonly SyncTriggerKey[] = [
  'onLibraryChange',
  'onBookOpen',
  'onProgressChange',
  'onNotesChange',
  'onWindowFocus',
  'onWindowBlur',
  'onBookClose',
];

export const SYNC_TARGET_KEYS: readonly SyncTargetKey[] = [
  'libraryIndex',
  'bookFiles',
  'bookCovers',
  'readingProgress',
  'bookNotes',
  'customFonts',
  'ttsCache',
  'browserBookmarks',
];

export interface ResolvedGlobalSyncControls {
  strategy: GlobalFileSyncStrategy;
  fullSync: boolean;
  triggers: Required<GlobalSyncTriggerToggles>;
  targets: Required<GlobalSyncTargetToggles>;
}

export const DEFAULT_GLOBAL_SYNC_CONTROLS: ResolvedGlobalSyncControls = {
  strategy: 'silent',
  fullSync: false,
  triggers: {
    onLibraryChange: true,
    onBookOpen: true,
    onProgressChange: true,
    onNotesChange: true,
    onWindowFocus: true,
    onWindowBlur: true,
    onBookClose: true,
  },
  targets: {
    libraryIndex: true,
    bookFiles: true,
    bookCovers: true,
    readingProgress: true,
    bookNotes: true,
    customFonts: true,
    ttsCache: true,
    browserBookmarks: true,
  },
};

const normalizeStrategy = (raw?: string | null): GlobalFileSyncStrategy => {
  if (raw === 'send' || raw === 'receive') return raw;
  return 'silent';
};

export const resolveGlobalSyncControls = (
  controls?: GlobalSyncControls | null,
): ResolvedGlobalSyncControls => ({
  strategy: normalizeStrategy(controls?.strategy),
  fullSync: Boolean(controls?.fullSync),
  triggers: {
    ...DEFAULT_GLOBAL_SYNC_CONTROLS.triggers,
    ...(controls?.triggers ?? {}),
  },
  targets: {
    ...DEFAULT_GLOBAL_SYNC_CONTROLS.targets,
    ...(controls?.targets ?? {}),
  },
});

export const getGlobalSyncControls = (
  settings?: Pick<SystemSettings, 'globalSyncControls'> | null,
): ResolvedGlobalSyncControls => {
  const src = settings ?? useSettingsStore.getState().settings;
  return resolveGlobalSyncControls(src?.globalSyncControls);
};

export const getGlobalSyncStrategy = (
  settings?: Pick<SystemSettings, 'globalSyncControls'> | null,
): GlobalFileSyncStrategy => getGlobalSyncControls(settings).strategy;

export const isGlobalFullSyncEnabled = (
  settings?: Pick<SystemSettings, 'globalSyncControls'> | null,
): boolean => getGlobalSyncControls(settings).fullSync;

export const isSyncTriggerEnabled = (
  trigger: SyncTriggerKey,
  settings?: Pick<SystemSettings, 'globalSyncControls'> | null,
): boolean => getGlobalSyncControls(settings).triggers[trigger];

export const isSyncTargetEnabled = (
  target: SyncTargetKey,
  settings?: Pick<SystemSettings, 'globalSyncControls'> | null,
): boolean => getGlobalSyncControls(settings).targets[target];
