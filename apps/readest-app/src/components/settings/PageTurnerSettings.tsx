import React, { useEffect, useRef, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useDeviceControlStore } from '@/store/deviceStore';
import { saveSysSettings, saveViewSettings } from '@/helpers/settings';
import { useResetViewSettings } from '@/hooks/useResetSettings';
import { eventDispatcher } from '@/utils/event';
import { useEinkRefreshSupported } from '@/hooks/useEinkRefreshSupported';
import {
  normalizeNativeKey,
  normalizeDomKeyEvent,
  formatKeyBindingLabel,
  isModifierKeyEvent,
  matchesBinding,
  createKeyGestureRecognizer,
  clampGestureMs,
  DEFAULT_DOUBLE_PRESS_INTERVAL_MS,
  DEFAULT_LONG_PRESS_DURATION_MS,
  MIN_GESTURE_MS,
  MAX_GESTURE_MS,
  PAGE_TURN_ACTIONS,
  PageTurnAction,
} from '@/utils/keybinding';
import { HardwarePageTurnerSettings, KeyBinding } from '@/types/settings';
import { BoxedList, SettingsInput, SettingsRow, SettingsSwitchRow } from './primitives';
import { useReaderStore } from '@/store/readerStore';

type Slot = PageTurnAction;
const LEARN_TIMEOUT_MS = 8000;

interface PageTurnerSettingsProps {
  bookKey: string;
  onRegisterReset?: (resetFn: () => void) => void;
}

const PageTurnerSettings: React.FC<PageTurnerSettingsProps> = ({ bookKey, onRegisterReset }) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { getViewSettings } = useReaderStore();
  const { setKeyLearnMode } = useDeviceControlStore();
  const { settings } = useSettingsStore();
  const viewSettings = getViewSettings(bookKey) || settings.globalViewSettings;
  const resetToDefaults = useResetViewSettings();

  const [volumeKeysToFlip, setVolumeKeysToFlip] = useState(viewSettings.volumeKeysToFlip);
  const [config, setConfig] = useState<HardwarePageTurnerSettings>(settings.hardwarePageTurner);
  const configRef = useRef(config);
  configRef.current = config;
  const [doubleIntervalInput, setDoubleIntervalInput] = useState(
    String(
      clampGestureMs(
        settings.hardwarePageTurner.doublePressIntervalMs,
        DEFAULT_DOUBLE_PRESS_INTERVAL_MS,
      ),
    ),
  );
  const [longDurationInput, setLongDurationInput] = useState(
    String(
      clampGestureMs(
        settings.hardwarePageTurner.longPressDurationMs,
        DEFAULT_LONG_PRESS_DURATION_MS,
      ),
    ),
  );
  const [listening, setListening] = useState<Slot | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The 'Refresh Page' slot only fires a visible flash where a vendor
  // full-refresh hook actually exists, so hide it (not just no-op) elsewhere.
  const einkRefreshSupported = useEinkRefreshSupported();

  const persist = (next: HardwarePageTurnerSettings) => {
    setConfig(next);
    saveSysSettings(envConfig, 'hardwarePageTurner', next);
  };

  const handleTimingInputChange = (
    field: 'doublePressIntervalMs' | 'longPressDurationMs',
    rawValue: string,
  ) => {
    if (field === 'doublePressIntervalMs') {
      setDoubleIntervalInput(rawValue);
    } else {
      setLongDurationInput(rawValue);
    }
    const parsed = Number(rawValue);
    if (rawValue.trim() !== '' && Number.isFinite(parsed) && parsed >= MIN_GESTURE_MS) {
      const fallback =
        field === 'doublePressIntervalMs'
          ? DEFAULT_DOUBLE_PRESS_INTERVAL_MS
          : DEFAULT_LONG_PRESS_DURATION_MS;
      persist({ ...configRef.current, [field]: clampGestureMs(parsed, fallback) });
    }
  };

  const commitTimingInput = (field: 'doublePressIntervalMs' | 'longPressDurationMs') => {
    const rawValue = field === 'doublePressIntervalMs' ? doubleIntervalInput : longDurationInput;
    const fallback =
      field === 'doublePressIntervalMs'
        ? DEFAULT_DOUBLE_PRESS_INTERVAL_MS
        : DEFAULT_LONG_PRESS_DURATION_MS;
    const parsed = rawValue.trim() === '' ? fallback : Number(rawValue);
    const clamped = clampGestureMs(parsed, fallback);
    if (field === 'doublePressIntervalMs') {
      setDoubleIntervalInput(String(clamped));
    } else {
      setLongDurationInput(String(clamped));
    }
    if (configRef.current[field] !== clamped) {
      persist({ ...configRef.current, [field]: clamped });
    }
  };

  // Native key interception exists only on mobile; on web and desktop
  // learn mode relies on standard DOM keydown events alone.
  const setNativeLearnMode = (enabled: boolean) => {
    if (appService?.isMobileApp) setKeyLearnMode(enabled);
  };

  const stopListening = () => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = null;
    setNativeLearnMode(false);
    setListening(null);
  };

  const captureBinding = (slot: Slot, rawBinding: KeyBinding) => {
    const binding: KeyBinding =
      rawBinding.gesture && rawBinding.gesture !== 'single'
        ? rawBinding
        : (() => {
            const { gesture: _ignored, ...rest } = rawBinding;
            return rest;
          })();
    const current = configRef.current;
    const bindings = { ...current.bindings, [slot]: binding };
    // A key + gesture pair can drive only one action — clear it from every other slot.
    for (const other of PAGE_TURN_ACTIONS) {
      if (other !== slot && matchesBinding(bindings[other], binding)) {
        bindings[other] = null;
      }
    }
    persist({ ...current, bindings });
    stopListening();
  };

  useEffect(() => {
    if (!listening) return;

    let modifierUsedInChord = false;
    const resetLearnTimeout = () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(stopListening, LEARN_TIMEOUT_MS);
    };

    const recognizer = createKeyGestureRecognizer<KeyBinding>({
      flushPendingOnOtherKey: false,
      getConfig: () => ({
        doubleEnabled: !!configRef.current.doublePressEnabled,
        doubleIntervalMs: clampGestureMs(
          configRef.current.doublePressIntervalMs,
          DEFAULT_DOUBLE_PRESS_INTERVAL_MS,
        ),
        longEnabled: !!configRef.current.longPressEnabled,
        longDurationMs: clampGestureMs(
          configRef.current.longPressDurationMs,
          DEFAULT_LONG_PRESS_DURATION_MS,
        ),
      }),
      onGesture: (resolvedBinding) => {
        captureBinding(listening, resolvedBinding);
      },
    });

    const onNativeKey = (msg: CustomEvent) => {
      const keyName = msg.detail?.keyName;
      if (typeof keyName !== 'string') return;
      // Back, and volume keys (which have their own dedicated page-flip
      // toggle), are not bindable here — binding them would be inert or
      // would double-fire alongside the volume-keys handler.
      if (keyName === 'Back' || keyName === 'VolumeUp' || keyName === 'VolumeDown') return;
      resetLearnTimeout();
      recognizer.handleKeyDown(normalizeNativeKey(keyName), false);
    };
    const onNativeKeyUp = (msg: CustomEvent) => {
      const keyName = msg.detail?.keyName;
      if (typeof keyName !== 'string') return;
      if (keyName === 'Back' || keyName === 'VolumeUp' || keyName === 'VolumeDown') return;
      recognizer.handleKeyUp({ source: 'native', id: keyName });
    };
    const onDomKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (isModifierKeyEvent(event)) return;
      modifierUsedInChord = true;
      if (event.repeat) return;
      resetLearnTimeout();
      recognizer.handleKeyDown(normalizeDomKeyEvent(event), false);
    };
    const onDomKeyUp = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (isModifierKeyEvent(event)) {
        if (!modifierUsedInChord) {
          captureBinding(listening, normalizeDomKeyEvent(event));
        } else if (!event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
          modifierUsedInChord = false;
        }
        return;
      }
      const id = event.code || event.key;
      if (id) recognizer.handleKeyUp({ source: 'dom', id });
    };

    setNativeLearnMode(true);
    eventDispatcher.on('native-key-down', onNativeKey);
    eventDispatcher.on('native-key-up', onNativeKeyUp);
    window.addEventListener('keydown', onDomKey, true);
    window.addEventListener('keyup', onDomKeyUp, true);
    resetLearnTimeout();

    return () => {
      recognizer.reset();
      eventDispatcher.off('native-key-down', onNativeKey);
      eventDispatcher.off('native-key-up', onNativeKeyUp);
      window.removeEventListener('keydown', onDomKey, true);
      window.removeEventListener('keyup', onDomKeyUp, true);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
      setNativeLearnMode(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listening]);

  useEffect(() => {
    // The reader and library pagination hooks own the volume-key interception
    // and follow this setting; taking it here too left it held (#7119).
    saveViewSettings(envConfig, bookKey, 'volumeKeysToFlip', volumeKeysToFlip, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [volumeKeysToFlip]);

  useEffect(() => {
    onRegisterReset?.(() => resetToDefaults({ volumeKeysToFlip: setVolumeKeysToFlip }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!config.enabled && listening) stopListening();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.enabled]);

  const renderSlot = (slot: Slot, label: string) => {
    const binding = config.bindings[slot];
    const isListening = listening === slot;
    return (
      <SettingsRow
        label={label}
        disabled={!config.enabled}
        data-setting-id={`settings.control.pageTurner.${slot}`}
      >
        <div className='flex items-center gap-5'>
          {binding && !isListening && (
            <button
              type='button'
              className='text-base-content/70 hover:text-base-content text-end text-[0.85em] focus:outline-hidden'
              disabled={!config.enabled}
              aria-label={`${_('Clear')}: ${label}`}
              onClick={() => persist({ ...config, bindings: { ...config.bindings, [slot]: null } })}
            >
              {_('Clear')}
            </button>
          )}
          <button
            type='button'
            className='text-base-content/70 hover:text-base-content py-1 text-end text-[0.85em] focus:outline-hidden'
            disabled={!config.enabled}
            aria-pressed={isListening}
            aria-label={`${label}: ${isListening ? _('Listening…') : _('Set key')}`}
            onClick={() => (isListening ? stopListening() : setListening(slot))}
          >
            {isListening
              ? _('Listening…')
              : binding
                ? formatKeyBindingLabel(binding, _)
                : _('Set key')}
          </button>
        </div>
      </SettingsRow>
    );
  };

  return (
    <div className='space-y-2' data-shortcut-recording={listening ? 'true' : undefined}>
      <BoxedList
        title={_('Page Turner')}
        data-setting-id='settings.control.pageTurner'
        description={
          appService?.isIOSApp
            ? _(
                'Press a button on your remote controller or keyboard, or use an Apple Pencil gesture, after tapping "Set key".',
              )
            : _('Press a button on your remote controller or keyboard after tapping "Set key".')
        }
      >
        {appService?.isMobileApp && (
          <SettingsSwitchRow
            label={_('Use Volume Keys')}
            checked={volumeKeysToFlip}
            onChange={() => setVolumeKeysToFlip(!volumeKeysToFlip)}
          />
        )}
        <SettingsSwitchRow
          label={_('Custom Page Turner')}
          checked={config.enabled}
          onChange={() => persist({ ...config, enabled: !config.enabled })}
        />
        <SettingsSwitchRow
          label={_('Double Press')}
          disabled={!config.enabled}
          checked={!!config.doublePressEnabled}
          onChange={() =>
            persist({
              ...config,
              doublePressEnabled: !config.doublePressEnabled,
              doublePressIntervalMs: clampGestureMs(
                config.doublePressIntervalMs,
                DEFAULT_DOUBLE_PRESS_INTERVAL_MS,
              ),
            })
          }
        />
        <SettingsRow
          label={_('Double Press Interval')}
          disabled={!config.enabled || !config.doublePressEnabled}
          data-setting-id='settings.control.pageTurner.doublePressIntervalMs'
        >
          <div className='flex items-center gap-1.5'>
            <SettingsInput
              type='number'
              inputMode='numeric'
              min={MIN_GESTURE_MS}
              max={MAX_GESTURE_MS}
              step={50}
              className='w-20 max-w-none'
              disabled={!config.enabled || !config.doublePressEnabled}
              aria-label={_('Double Press Interval (ms)')}
              value={doubleIntervalInput}
              onChange={(e) => handleTimingInputChange('doublePressIntervalMs', e.target.value)}
              onBlur={() => commitTimingInput('doublePressIntervalMs')}
            />
            <span className='text-base-content/65 text-[0.85em]'>ms</span>
          </div>
        </SettingsRow>
        <SettingsSwitchRow
          label={_('Long Press')}
          disabled={!config.enabled}
          checked={!!config.longPressEnabled}
          onChange={() =>
            persist({
              ...config,
              longPressEnabled: !config.longPressEnabled,
              longPressDurationMs: clampGestureMs(
                config.longPressDurationMs,
                DEFAULT_LONG_PRESS_DURATION_MS,
              ),
            })
          }
        />
        <SettingsRow
          label={_('Long Press Duration')}
          disabled={!config.enabled || !config.longPressEnabled}
          data-setting-id='settings.control.pageTurner.longPressDurationMs'
        >
          <div className='flex items-center gap-1.5'>
            <SettingsInput
              type='number'
              inputMode='numeric'
              min={MIN_GESTURE_MS}
              max={MAX_GESTURE_MS}
              step={50}
              className='w-20 max-w-none'
              disabled={!config.enabled || !config.longPressEnabled}
              aria-label={_('Long Press Duration (ms)')}
              value={longDurationInput}
              onChange={(e) => handleTimingInputChange('longPressDurationMs', e.target.value)}
              onBlur={() => commitTimingInput('longPressDurationMs')}
            />
            <span className='text-base-content/65 text-[0.85em]'>ms</span>
          </div>
        </SettingsRow>
        {renderSlot('pagePrev', _('Previous Page'))}
        {renderSlot('pageNext', _('Next Page'))}
        {renderSlot('sectionPrev', _('Previous Section'))}
        {renderSlot('sectionNext', _('Next Section'))}
        {/* Deep e-ink refresh clears ghosting; only meaningful in e-ink mode
            on Android, where the native bridge can drive the panel. */}
        {appService?.isAndroidApp &&
          viewSettings.isEink &&
          einkRefreshSupported &&
          renderSlot('refresh', _('Refresh Page'))}
      </BoxedList>
    </div>
  );
};

export default PageTurnerSettings;
