import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';

import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useResetViewSettings } from '@/hooks/useResetSettings';
import { SettingsPanelPanelProp } from './SettingsDialog';
import { saveViewSettings } from '@/helpers/settings';
import { validateCSS, formatCSS } from '@/utils/css';
import { getStyles } from '@/utils/style';
import {
  buildDiagFilename,
  clearDiagLogs,
  DIAG_LEVELS,
  DIAG_MAX_ENTRIES_OPTIONS,
  DIAG_SCOPES,
  formatDiagEntryLine,
  formatDiagLogsJsonl,
  getDiagConfig,
  getDiagDroppedCount,
  getDiagEntryCount,
  queryDiagEntries,
  setDiagCompact,
  setDiagEnabled,
  setDiagLevelEnabled,
  setDiagMaxEntries,
  setDiagScopeEnabled,
  subscribeDiagLogs,
  type DiagLevel,
  type DiagLoggerConfig,
  type DiagScope,
  type DiagnosticEntry,
} from '@/utils/diagnosticLogger';
import { BoxedList, SettingsRow, SettingsSelect, SettingsSwitchRow } from './primitives';

type CSSType = 'book' | 'reader';

const MiscPanel: React.FC<SettingsPanelPanelProp> = ({ bookKey, onRegisterReset }) => {
  const _ = useTranslation();
  const { appService, envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const { getView, getViewSettings, setViewSettings } = useReaderStore();
  const viewSettings = getViewSettings(bookKey) || settings.globalViewSettings;

  const [draftContentStylesheet, setDraftContentStylesheet] = useState(viewSettings.userStylesheet);
  const [draftContentStylesheetSaved, setDraftContentStylesheetSaved] = useState(true);
  const [contentError, setContentError] = useState<string | null>(null);
  const [draftUIStylesheet, setDraftUIStylesheet] = useState(viewSettings.userUIStylesheet);
  const [draftUIStylesheetSaved, setDraftUIStylesheetSaved] = useState(true);
  const [uiError, setUIError] = useState<string | null>(null);

  const [inputFocusInAndroid, setInputFocusInAndroid] = useState(false);
  const contentTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const uiTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [diagConfig, setDiagConfig] = useState<DiagLoggerConfig>(() => getDiagConfig());
  const [diagCount, setDiagCount] = useState(() => getDiagEntryCount());
  const [diagDropped, setDiagDropped] = useState(() => getDiagDroppedCount());
  const [diagStatus, setDiagStatus] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLevel, setPreviewLevel] = useState<DiagLevel | 'all'>('all');
  const [previewScope, setPreviewScope] = useState<DiagScope | 'all'>('all');
  const [previewSearch, setPreviewSearch] = useState('');
  const [previewLimit, setPreviewLimit] = useState(150);
  const [previewEntries, setPreviewEntries] = useState<DiagnosticEntry[]>([]);
  const [previewMatched, setPreviewMatched] = useState(0);
  const [expandedSeq, setExpandedSeq] = useState<number | null>(null);
  const [diagTick, setDiagTick] = useState(0);

  useEffect(() => {
    const sync = () => {
      setDiagConfig(getDiagConfig());
      setDiagCount(getDiagEntryCount());
      setDiagDropped(getDiagDroppedCount());
      setDiagTick((v) => v + 1);
    };
    sync();
    return subscribeDiagLogs(sync);
  }, []);

  useEffect(() => {
    if (!previewOpen) return;
    const res = queryDiagEntries({
      limit: previewLimit,
      level: previewLevel,
      scope: previewScope,
      search: previewSearch,
    });
    setPreviewEntries(res.entries);
    setPreviewMatched(res.totalMatched);
  }, [previewOpen, previewLimit, previewLevel, previewScope, previewSearch, diagTick]);

  const handleCopyPreview = async () => {
    if (previewEntries.length === 0) return;
    const text = previewEntries
      .slice()
      .reverse()
      .map((entry) => formatDiagEntryLine(entry, diagConfig.compact))
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setDiagStatus(_('Copied'));
    } catch {
      setDiagStatus(_('Copy failed'));
    }
  };

  const handleToggleDiag = () => {
    setDiagEnabled(!diagConfig.enabled);
    setDiagStatus(null);
  };

  const handleToggleCompact = () => {
    setDiagCompact(!diagConfig.compact);
  };

  const handleMaxEntriesChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = Number(e.target.value);
    if (Number.isFinite(next) && next > 0) {
      setDiagMaxEntries(next);
    }
  };

  const handleToggleLevel = (level: DiagLevel) => {
    setDiagLevelEnabled(level, !diagConfig.levels[level]);
  };

  const handleToggleScope = (scope: DiagScope) => {
    setDiagScopeEnabled(scope, !diagConfig.scopes[scope]);
  };

  const handleExportDiag = async () => {
    if (!appService) return;
    const filename = buildDiagFilename();
    const content = formatDiagLogsJsonl({
      platform: appService.appPlatform,
      isAndroidApp: appService.isAndroidApp,
      isIOSApp: appService.isIOSApp,
      bookKey,
    });
    const ok = await appService.saveFile(filename, content, {
      mimeType: 'text/plain',
      share: appService.isMobileApp,
    });
    setDiagStatus(ok ? `${_('Exported')}: ${filename}` : _('Export cancelled'));
  };

  const handleClearDiag = () => {
    clearDiagLogs();
    setDiagStatus(_('Cleared'));
  };

  const resetToDefaults = useResetViewSettings();

  const handleReset = () => {
    resetToDefaults({
      userStylesheet: setDraftContentStylesheet,
      userUIStylesheet: setDraftUIStylesheet,
    });
    applyStyles('book', true);
    applyStyles('reader', true);
  };

  useEffect(() => {
    onRegisterReset(handleReset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleValidateCSS = (cssInput: string): { isValid: boolean; error?: string } => {
    if (!cssInput.trim()) return { isValid: true };

    try {
      const { isValid, error } = validateCSS(cssInput);
      if (!isValid) {
        return { isValid: false, error: error || 'Invalid CSS' };
      }
      return { isValid: true };
    } catch (err: unknown) {
      if (err instanceof Error) {
        return { isValid: false, error: err.message };
      }
      return { isValid: false, error: 'Invalid CSS: Please check your input.' };
    }
  };

  const handleStylesheetChange = (e: React.ChangeEvent<HTMLTextAreaElement>, type: CSSType) => {
    const cssInput = e.target.value;

    if (type === 'book') {
      setDraftContentStylesheet(cssInput);
      setDraftContentStylesheetSaved(false);

      const { isValid, error } = handleValidateCSS(cssInput);
      setContentError(isValid ? null : error || 'Invalid CSS');
    } else {
      setDraftUIStylesheet(cssInput);
      setDraftUIStylesheetSaved(false);

      const { isValid, error } = handleValidateCSS(cssInput);
      setUIError(isValid ? null : error || 'Invalid CSS');
    }
  };

  const applyStyles = (type: CSSType, clear = false) => {
    const cssInput = type === 'book' ? draftContentStylesheet : draftUIStylesheet;
    const formattedCSS = formatCSS(clear ? '' : cssInput);

    if (type === 'book') {
      setDraftContentStylesheet(formattedCSS);
      setDraftContentStylesheetSaved(true);
      viewSettings.userStylesheet = formattedCSS;
    } else {
      setDraftUIStylesheet(formattedCSS);
      setDraftUIStylesheetSaved(true);
      viewSettings.userUIStylesheet = formattedCSS;
    }

    setViewSettings(bookKey, { ...viewSettings });
    getView(bookKey)?.renderer.setStyles?.(getStyles(viewSettings));
    saveViewSettings(
      envConfig,
      bookKey,
      type === 'book' ? 'userStylesheet' : 'userUIStylesheet',
      formattedCSS,
      false,
      false,
    );
  };

  const handleInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    e.stopPropagation();
    e.nativeEvent.stopImmediatePropagation();
  };

  const handleInputFocus = (textareaRef: React.RefObject<HTMLTextAreaElement | null>) => {
    if (appService?.isAndroidApp) {
      setInputFocusInAndroid(true);
    }
    setTimeout(() => {
      textareaRef.current?.scrollIntoView({
        behavior: 'instant',
        block: 'center',
      });
    }, 300);
  };

  const handleInputBlur = () => {
    if (appService?.isAndroidApp) {
      setTimeout(() => {
        setInputFocusInAndroid(false);
      }, 100);
    }
  };

  const renderCSSEditor = (
    type: CSSType,
    title: string,
    placeholder: string,
    value: string,
    error: string | null,
    saved: boolean,
    textareaRef: React.RefObject<HTMLTextAreaElement | null>,
    settingId?: string,
  ) => (
    <div className='w-full'>
      <BoxedList title={_(title)} data-setting-id={settingId} innerClassName='ps-0!'>
        {/* Single full-width child instead of typical settings rows — the
            textarea owns the whole card surface. Apply button overlays at
            the bottom-trailing corner; visible only when there are unsaved
            edits and no validation error. */}
        <div className={clsx('relative p-1', error && 'ring-error/60 rounded-2xl ring-1')}>
          <textarea
            ref={textareaRef}
            className={clsx(
              'textarea textarea-ghost h-48 w-full border-0 p-3 text-base outline-hidden! sm:text-sm',
              'placeholder:text-base-content/70',
            )}
            placeholder={_(placeholder)}
            spellCheck='false'
            value={value}
            onFocus={() => handleInputFocus(textareaRef)}
            onBlur={handleInputBlur}
            onInput={handleInput}
            onKeyDown={handleInput}
            onKeyUp={handleInput}
            onChange={(e) => handleStylesheetChange(e, type)}
          />
          <button
            className={clsx(
              'hover:bg-base-300 bg-base-200 absolute bottom-2 end-4 h-8 items-center rounded-md px-3 text-xs font-medium transition-colors duration-150',
              'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
              // Tailwind 4 orders `inline-flex` after `hidden`, so the display
              // must be exclusive rather than an override.
              saved ? 'hidden' : 'inline-flex',
              error ? 'pointer-events-none opacity-50' : '',
            )}
            onClick={() => applyStyles(type)}
            disabled={!!error}
          >
            {_('Apply')}
          </button>
        </div>
      </BoxedList>
      {error && <p className='text-error mt-1 ps-4 text-sm'>{error}</p>}
    </div>
  );

  return (
    <div
      className={clsx(
        'my-4 w-full space-y-6',
        inputFocusInAndroid && 'h-[50%] overflow-y-auto pb-[200px]',
      )}
    >
      <div className='w-full'>
        <BoxedList title={_('Diagnostic Logs')} data-setting-id='settings.custom.diagnosticLogs'>
          <SettingsSwitchRow
            label={_('Diagnostic Logging')}
            checked={diagConfig.enabled}
            onChange={handleToggleDiag}
          />
          <SettingsSwitchRow
            label={_('Compact Format')}
            checked={diagConfig.compact}
            onChange={handleToggleCompact}
          />
          <SettingsRow label={_('Max Entries')}>
            <SettingsSelect
              value={String(diagConfig.maxEntries)}
              onChange={handleMaxEntriesChange}
              ariaLabel={_('Max Entries')}
              options={DIAG_MAX_ENTRIES_OPTIONS.map((n) => ({
                value: String(n),
                label: n.toLocaleString(),
              }))}
            />
          </SettingsRow>
          <div className='flex flex-col gap-2 py-2.5 pe-4'>
            <span className='text-sm font-medium'>{_('Log Levels')}</span>
            <div className='flex flex-wrap gap-1.5'>
              {DIAG_LEVELS.map((lvl) => {
                const active = diagConfig.levels[lvl];
                return (
                  <button
                    key={lvl}
                    type='button'
                    onClick={() => handleToggleLevel(lvl)}
                    className={clsx(
                      'btn btn-xs rounded-full uppercase',
                      active ? 'btn-primary' : 'btn-ghost border-base-300 border opacity-60',
                    )}
                  >
                    {lvl}
                  </button>
                );
              })}
            </div>
          </div>
          <div className='flex flex-col gap-2 py-2.5 pe-4'>
            <span className='text-sm font-medium'>{_('Log Targets')}</span>
            <div className='flex flex-wrap gap-1.5'>
              {DIAG_SCOPES.map((scope) => {
                const active = diagConfig.scopes[scope];
                const labelMap: Record<DiagScope, string> = {
                  sync: _('Sync'),
                  'book-open': _('Book Open'),
                  'page-turn': _('Page Turn'),
                  'pdf-render': _('PDF Render'),
                  'reader-ui': _('Reader UI'),
                  'web-browser': _('Browser'),
                  other: _('Other'),
                };
                return (
                  <button
                    key={scope}
                    type='button'
                    onClick={() => handleToggleScope(scope)}
                    className={clsx(
                      'btn btn-xs rounded-full',
                      active ? 'btn-primary' : 'btn-ghost border-base-300 border opacity-60',
                    )}
                  >
                    {labelMap[scope]}
                  </button>
                );
              })}
            </div>
          </div>
          <SettingsRow
            label={`${_('Entries')}: ${diagCount} / ${diagConfig.maxEntries}${diagDropped > 0 ? ` (+${diagDropped})` : ''}`}
          >
            <div className='flex flex-wrap items-center gap-1.5'>
              <button
                type='button'
                className={clsx('btn btn-sm', previewOpen ? 'btn-secondary' : 'btn-ghost')}
                onClick={() => setPreviewOpen((v) => !v)}
                disabled={diagCount === 0 && !previewOpen}
              >
                {previewOpen ? _('Hide') : _('Preview')}
              </button>
              <button
                type='button'
                className='btn btn-sm btn-ghost'
                onClick={handleClearDiag}
                disabled={diagCount === 0}
              >
                {_('Clear')}
              </button>
              <button
                type='button'
                className='btn btn-sm btn-primary'
                onClick={() => void handleExportDiag()}
              >
                {_('Export')}
              </button>
            </div>
          </SettingsRow>
          {previewOpen && (
            <div className='flex flex-col gap-2 py-2.5 pe-4'>
              <div className='flex flex-wrap items-center gap-1.5'>
                <select
                  aria-label={_('Log Levels')}
                  className='select select-xs select-bordered'
                  value={previewLevel}
                  onChange={(e) => setPreviewLevel(e.target.value as DiagLevel | 'all')}
                >
                  <option value='all'>{_('All')}</option>
                  {DIAG_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {lvl.toUpperCase()}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={_('Log Targets')}
                  className='select select-xs select-bordered'
                  value={previewScope}
                  onChange={(e) => setPreviewScope(e.target.value as DiagScope | 'all')}
                >
                  <option value='all'>{_('All')}</option>
                  {DIAG_SCOPES.map((sc) => (
                    <option key={sc} value={sc}>
                      {sc}
                    </option>
                  ))}
                </select>
                <input
                  type='text'
                  value={previewSearch}
                  onChange={(e) => setPreviewSearch(e.target.value)}
                  placeholder={_('Filter...')}
                  className='input input-xs input-bordered min-w-24 flex-1'
                />
                <button
                  type='button'
                  className='btn btn-xs btn-ghost'
                  onClick={() => void handleCopyPreview()}
                  disabled={previewEntries.length === 0}
                >
                  {_('Copy')}
                </button>
              </div>
              <div className='bg-base-200/70 border-base-300 max-h-72 overflow-y-auto rounded-lg border p-2 font-mono text-[11px] leading-snug'>
                {previewEntries.length === 0 ? (
                  <div className='text-base-content/50 py-4 text-center'>{_('No entries')}</div>
                ) : (
                  <div className='divide-base-300/60 divide-y'>
                    {previewEntries.map((entry) => {
                      const expanded = expandedSeq === entry.seq;
                      const levelClass =
                        entry.level === 'error'
                          ? 'text-error font-semibold'
                          : entry.level === 'warn'
                            ? 'text-warning font-semibold'
                            : entry.level === 'info'
                              ? 'text-info'
                              : 'text-base-content/60';
                      return (
                        <div
                          key={entry.seq}
                          className='hover:bg-base-300/40 cursor-pointer py-1'
                          onClick={() => setExpandedSeq(expanded ? null : entry.seq)}
                        >
                          <div className='flex flex-wrap items-baseline gap-1.5'>
                            <span className='text-base-content/40'>#{entry.seq}</span>
                            <span className='text-base-content/50'>{entry.t}ms</span>
                            <span className={levelClass}>{entry.level[0]!.toUpperCase()}</span>
                            <span className='text-primary/90 font-medium'>{entry.cat}</span>
                            <span className='text-base-content'>{entry.event}</span>
                            {entry.durMs !== undefined && (
                              <span className='text-base-content/60'>({entry.durMs}ms)</span>
                            )}
                          </div>
                          {expanded && entry.data && (
                            <pre className='text-base-content/75 mt-1 overflow-x-auto whitespace-pre-wrap break-all text-[10px]'>
                              {JSON.stringify(entry.data, null, 2)}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              {previewMatched > previewEntries.length && (
                <div className='flex items-center justify-between text-xs'>
                  <span className='text-base-content/60'>
                    {previewEntries.length} / {previewMatched}
                  </span>
                  <button
                    type='button'
                    className='btn btn-xs btn-ghost'
                    onClick={() => setPreviewLimit((n) => Math.min(1000, n + 150))}
                  >
                    {_('Load more')}
                  </button>
                </div>
              )}
            </div>
          )}
        </BoxedList>
        {diagStatus && <p className='text-base-content/70 mt-1 ps-4 text-xs'>{diagStatus}</p>}
      </div>

      {renderCSSEditor(
        'book',
        _('Custom Content CSS'),
        _('Enter CSS for book content styling...'),
        draftContentStylesheet,
        contentError,
        draftContentStylesheetSaved,
        contentTextareaRef,
        'settings.custom.contentCss',
      )}

      {renderCSSEditor(
        'reader',
        _('Custom Reader UI CSS'),
        _('Enter CSS for reader interface styling...'),
        draftUIStylesheet,
        uiError,
        draftUIStylesheetSaved,
        uiTextareaRef,
        'settings.custom.readerUiCss',
      )}
    </div>
  );
};

export default MiscPanel;
