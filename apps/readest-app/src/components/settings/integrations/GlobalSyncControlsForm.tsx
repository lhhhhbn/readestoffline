import React from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { saveSysSettings } from '@/helpers/settings';
import {
  resolveGlobalSyncControls,
  type GlobalFileSyncStrategy,
  type SyncTargetKey,
  type SyncTriggerKey,
} from '@/services/sync/file/syncControls';
import { diagInfo } from '@/utils/diagnosticLogger';
import SubPageHeader from '../SubPageHeader';
import { BoxedList, SettingsRow, SettingsSelect, SettingsSwitchRow } from '../primitives';

interface GlobalSyncControlsFormProps {
  onBack: () => void;
}

const GlobalSyncControlsForm: React.FC<GlobalSyncControlsFormProps> = ({ onBack }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const settings = useSettingsStore((s) => s.settings);
  const resolved = resolveGlobalSyncControls(settings.globalSyncControls);

  const saveControls = async (next: typeof resolved) => {
    await saveSysSettings(envConfig, 'globalSyncControls', next);
  };

  const handleStrategyChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const strategy = e.target.value as GlobalFileSyncStrategy;
    diagInfo('sync', 'global-strategy-change', { strategy });
    await saveControls({ ...resolved, strategy });
  };

  const toggleFullSync = async () => {
    const fullSync = !resolved.fullSync;
    diagInfo('sync', 'global-full-sync-toggle', { fullSync });
    await saveControls({ ...resolved, fullSync });
  };

  const toggleTrigger = async (key: SyncTriggerKey) => {
    const nextValue = !resolved.triggers[key];
    diagInfo('sync', 'global-trigger-toggle', { trigger: key, enabled: nextValue });
    await saveControls({
      ...resolved,
      triggers: { ...resolved.triggers, [key]: nextValue },
    });
  };

  const toggleTarget = async (key: SyncTargetKey) => {
    const nextValue = !resolved.targets[key];
    diagInfo('sync', 'global-target-toggle', { target: key, enabled: nextValue });
    await saveControls({
      ...resolved,
      targets: { ...resolved.targets, [key]: nextValue },
    });
  };

  return (
    <div className='my-4 w-full space-y-6'>
      <SubPageHeader
        parentLabel={_('Integrations')}
        currentLabel={_('Sync Controls')}
        onBack={onBack}
      />

      <BoxedList title={_('Sync Policy')}>
        <SettingsRow label={_('Sync Strategy')}>
          <SettingsSelect
            value={resolved.strategy}
            onChange={(e) => void handleStrategyChange(e)}
            ariaLabel={_('Sync Strategy')}
            options={[
              { value: 'silent', label: _('Send and receive') },
              { value: 'send', label: _('Send only') },
              { value: 'receive', label: _('Receive only') },
            ]}
          />
        </SettingsRow>
        <SettingsSwitchRow
          label={_('Full Sync')}
          checked={resolved.fullSync}
          onChange={() => void toggleFullSync()}
        />
      </BoxedList>

      <BoxedList title={_('Sync Triggers')}>
        <SettingsSwitchRow
          label={_('Library Change')}
          checked={resolved.triggers.onLibraryChange}
          onChange={() => void toggleTrigger('onLibraryChange')}
        />
        <SettingsSwitchRow
          label={_('Book Open')}
          checked={resolved.triggers.onBookOpen}
          onChange={() => void toggleTrigger('onBookOpen')}
        />
        <SettingsSwitchRow
          label={_('Progress Change')}
          checked={resolved.triggers.onProgressChange}
          onChange={() => void toggleTrigger('onProgressChange')}
        />
        <SettingsSwitchRow
          label={_('Notes Change')}
          checked={resolved.triggers.onNotesChange}
          onChange={() => void toggleTrigger('onNotesChange')}
        />
        <SettingsSwitchRow
          label={_('App Foreground')}
          checked={resolved.triggers.onWindowFocus}
          onChange={() => void toggleTrigger('onWindowFocus')}
        />
        <SettingsSwitchRow
          label={_('App Background')}
          checked={resolved.triggers.onWindowBlur}
          onChange={() => void toggleTrigger('onWindowBlur')}
        />
        <SettingsSwitchRow
          label={_('Book Close')}
          checked={resolved.triggers.onBookClose}
          onChange={() => void toggleTrigger('onBookClose')}
        />
      </BoxedList>

      <BoxedList title={_('Sync Targets')}>
        <SettingsSwitchRow
          label={_('Library Index')}
          checked={resolved.targets.libraryIndex}
          onChange={() => void toggleTarget('libraryIndex')}
        />
        <SettingsSwitchRow
          label={_('Book Files')}
          checked={resolved.targets.bookFiles}
          onChange={() => void toggleTarget('bookFiles')}
        />
        <SettingsSwitchRow
          label={_('Book Covers')}
          checked={resolved.targets.bookCovers}
          onChange={() => void toggleTarget('bookCovers')}
        />
        <SettingsSwitchRow
          label={_('Reading Progress')}
          checked={resolved.targets.readingProgress}
          onChange={() => void toggleTarget('readingProgress')}
        />
        <SettingsSwitchRow
          label={_('Notes & Highlights')}
          checked={resolved.targets.bookNotes}
          onChange={() => void toggleTarget('bookNotes')}
        />
        <SettingsSwitchRow
          label={_('Custom Fonts')}
          checked={resolved.targets.customFonts}
          onChange={() => void toggleTarget('customFonts')}
        />
        <SettingsSwitchRow
          label={_('TTS Audio Cache')}
          checked={resolved.targets.ttsCache}
          onChange={() => void toggleTarget('ttsCache')}
        />
        <SettingsSwitchRow
          label={_('Browser Bookmarks')}
          checked={resolved.targets.browserBookmarks}
          onChange={() => void toggleTarget('browserBookmarks')}
        />
      </BoxedList>
    </div>
  );
};

export default GlobalSyncControlsForm;
