'use client';

import clsx from 'clsx';
import React, { useCallback, useEffect, useState } from 'react';
import {
  MdAdd,
  MdArrowBack,
  MdBookmarkBorder,
  MdClose,
  MdDeleteOutline,
  MdDownload,
  MdFolderOpen,
  MdHistory,
  MdKey,
  MdLanguage,
  MdOpenInNew,
  MdPause,
  MdPlayArrow,
  MdRefresh,
  MdVisibility,
  MdVisibilityOff,
} from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { ingestFile } from '@/services/ingestService';
import {
  SEARCH_ENGINES,
  normalizeBrowserUrl,
  useBrowserStore,
  type ClearBrowsingDataRange,
  type SearchEngineId,
} from '@/services/webBrowser/browserStore';
import {
  browserDownloadAction,
  clearBrowserBrowsingData,
  deleteBrowserDownloadFile,
  getBrowserDownloadDir,
  isSupportedBookDownload,
  listBrowserDownloadTasks,
  listBrowserDownloads,
  openBrowserDownloadDir,
  openWebBrowser,
  type BrowserDiskFile,
} from '@/services/webBrowser/webBrowser';
import { getWebBrowserOptions } from '@/services/webBrowser/webBrowserOptions';
import { eventDispatcher } from '@/utils/event';
import {
  BoxedList,
  NavigationRow,
  SectionTitle,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
} from './primitives';
import { useSettingsSubPageBack } from './settingsSubPageBack';

type BrowserSubView = 'main' | 'downloads' | 'bookmarks' | 'history' | 'passwords' | 'clearData';

const SubPageBackGuard: React.FC<{ onBack: () => void; page: string }> = ({ onBack, page }) => {
  useSettingsSubPageBack(onBack, page);
  return null;
};

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const BrowserPanel: React.FC = () => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { user } = useAuth();
  const {
    settings,
    bookmarks,
    history,
    downloads,
    downloadTasks,
    credentials,
    setDownloadTasks,
    saveCredential,
    removeCredential,
    clearCredentials,
    updateSettings,
    addBookmark,
    removeBookmark,
    removeHistoryItem,
    clearHistory,
    removeDownloadRecord,
    clearDownloads,
  } = useBrowserStore();

  const [subView, setSubView] = useState<BrowserSubView>('main');
  const [homeDraft, setHomeDraft] = useState(settings.homePage);
  const [customSearchDraft, setCustomSearchDraft] = useState(settings.customSearchUrl);
  const [resolvedDir, setResolvedDir] = useState(settings.downloadDir || '');
  const [diskFiles, setDiskFiles] = useState<BrowserDiskFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);

  // Add bookmark form
  const [bmTitle, setBmTitle] = useState('');
  const [bmUrl, setBmUrl] = useState('');

  // Saved passwords form & visibility
  const [pwOrigin, setPwOrigin] = useState('');
  const [pwUser, setPwUser] = useState('');
  const [pwPass, setPwPass] = useState('');
  const [visiblePwIds, setVisiblePwIds] = useState<Record<string, boolean>>({});

  // Clear browsing data state
  const [clearRange, setClearRange] = useState<ClearBrowsingDataRange>('24h');
  const [clearItems, setClearItems] = useState({
    history: true,
    downloads: true,
    cookies: false,
    cache: true,
    passwords: false,
  });
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    setHomeDraft(settings.homePage);
  }, [settings.homePage]);

  useEffect(() => {
    setCustomSearchDraft(settings.customSearchUrl);
  }, [settings.customSearchUrl]);

  const refreshDownloadDir = useCallback(async () => {
    try {
      const dir = await getBrowserDownloadDir(settings.downloadDir || undefined);
      setResolvedDir(dir);
    } catch {
      setResolvedDir(settings.downloadDir || '');
    }
  }, [settings.downloadDir]);

  const refreshDiskFiles = useCallback(async () => {
    setLoadingFiles(true);
    try {
      const [files, tasks] = await Promise.all([
        listBrowserDownloads(settings.downloadDir || undefined),
        listBrowserDownloadTasks().catch(() => null),
      ]);
      setDiskFiles(files);
      if (tasks && tasks.length > 0) setDownloadTasks(tasks);
    } catch {
      setDiskFiles([]);
    } finally {
      setLoadingFiles(false);
    }
  }, [settings.downloadDir, setDownloadTasks]);

  useEffect(() => {
    void refreshDownloadDir();
  }, [refreshDownloadDir]);

  useEffect(() => {
    if (subView === 'downloads') {
      void refreshDiskFiles();
    }
  }, [subView, refreshDiskFiles]);

  const handleSaveHomePage = () => {
    const normalized = normalizeBrowserUrl(homeDraft);
    setHomeDraft(normalized);
    updateSettings({ homePage: normalized });
  };

  const handleSaveCustomSearch = () => {
    const trimmed = customSearchDraft.trim();
    updateSettings({ customSearchUrl: trimmed });
  };

  const handleSelectDownloadDir = async () => {
    if (!appService?.selectDirectory) return;
    try {
      const selected = await appService.selectDirectory('write');
      if (selected) {
        updateSettings({ downloadDir: selected });
      }
    } catch (err) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: err instanceof Error ? err.message : _('Failed to select directory'),
        timeout: 3000,
      });
    }
  };

  const handleOpenInBrowser = async (url: string) => {
    try {
      await openWebBrowser(url, getWebBrowserOptions(_, !!appService?.isEink));
    } catch (err) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
        timeout: 3000,
      });
    }
  };

  const handleManualImport = async (file: BrowserDiskFile) => {
    if (!appService) return;
    try {
      const { settings: appSettings } = useSettingsStore.getState();
      const { library } = useLibraryStore.getState();
      const book = await ingestFile(
        { file: file.path, books: library },
        { appService, settings: appSettings, isLoggedIn: !!user },
      );
      if (!book) throw new Error(_('Import produced no book'));
      await useLibraryStore.getState().updateBooks(envConfig, [book]);
      eventDispatcher.dispatch('toast', {
        type: 'success',
        message: _('Saved “{{title}}” to your library.', { title: book.title || file.name }),
        timeout: 3000,
      });
      if (settings.deleteAfterImport) {
        await deleteBrowserDownloadFile(file.path, settings.downloadDir || undefined);
        void refreshDiskFiles();
      }
    } catch (err) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: err instanceof Error ? err.message : _('Import failed'),
        timeout: 3500,
      });
    }
  };

  const handleDeleteDiskFile = async (file: BrowserDiskFile) => {
    try {
      await deleteBrowserDownloadFile(file.path, settings.downloadDir || undefined);
      setDiskFiles((prev) => prev.filter((f) => f.path !== file.path));
    } catch (err) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: err instanceof Error ? err.message : _('Delete failed'),
        timeout: 3000,
      });
    }
  };

  const handleAddBookmark = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeBrowserUrl(bmUrl);
    if (!normalized) return;
    addBookmark(bmTitle.trim() || normalized, normalized);
    setBmTitle('');
    setBmUrl('');
  };

  const handleClearBrowsingData = async () => {
    if (clearing) return;
    if (
      !clearItems.history &&
      !clearItems.downloads &&
      !clearItems.cookies &&
      !clearItems.cache &&
      !clearItems.passwords
    ) {
      return;
    }
    setClearing(true);
    try {
      if (clearItems.history) clearHistory(clearRange);
      if (clearItems.downloads) clearDownloads(clearRange);
      if (clearItems.passwords) clearCredentials();
      if (clearItems.cookies || clearItems.cache) {
        await clearBrowserBrowsingData(clearItems, clearRange);
      }
      eventDispatcher.dispatch('toast', {
        type: 'success',
        message: _('Browsing data cleared'),
        timeout: 2500,
      });
    } catch (err) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: err instanceof Error ? err.message : _('Failed to clear data'),
        timeout: 3000,
      });
    } finally {
      setClearing(false);
    }
  };

  const renderSubHeader = (title: string, trailing?: React.ReactNode) => (
    <div className='mb-3 flex items-center justify-between gap-2'>
      <SubPageBackGuard onBack={() => setSubView('main')} page={subView} />
      <button
        type='button'
        onClick={() => setSubView('main')}
        className='btn btn-ghost btn-sm gap-1.5 px-2'
      >
        <MdArrowBack className='h-4 w-4' />
        <span className='font-medium'>{title}</span>
      </button>
      {trailing}
    </div>
  );

  if (subView === 'downloads') {
    return (
      <div className='w-full py-2'>
        {renderSubHeader(
          _('Downloads'),
          <div className='flex items-center gap-1'>
            {!appService?.isMobileApp && (
              <button
                type='button'
                onClick={() => void openBrowserDownloadDir(settings.downloadDir || undefined)}
                className='btn btn-ghost btn-xs gap-1'
              >
                <MdFolderOpen className='h-4 w-4' />
                {_('Open Folder')}
              </button>
            )}
            <button
              type='button'
              onClick={() => void refreshDiskFiles()}
              className='btn btn-ghost btn-xs'
              aria-label={_('Refresh')}
            >
              <MdRefresh className={clsx('h-4 w-4', loadingFiles && 'animate-spin')} />
            </button>
          </div>,
        )}

        {downloadTasks.length > 0 && (
          <div className='mb-4'>
            <SectionTitle>{_('Download Tasks')}</SectionTitle>
            <BoxedList>
              {downloadTasks.map((task) => {
                const pct =
                  task.totalBytes && task.totalBytes > 0
                    ? Math.min(100, Math.round((task.downloadedBytes / task.totalBytes) * 100))
                    : 0;
                const statusLabel =
                  task.status === 'downloading'
                    ? _('Downloading')
                    : task.status === 'paused'
                      ? _('Paused')
                      : task.status === 'completed'
                        ? _('Completed')
                        : task.status === 'cancelled'
                          ? _('Cancelled')
                          : _('Import failed');
                return (
                  <div key={task.id} className='flex flex-col gap-1.5 py-2.5 pe-3'>
                    <div className='flex items-center justify-between gap-2'>
                      <div className='min-w-0 flex-1'>
                        <div className='truncate text-sm font-medium'>{task.filename}</div>
                        <div className='text-base-content/55 text-xs'>
                          {task.totalBytes
                            ? `${formatBytes(task.downloadedBytes) || '0 B'} / ${formatBytes(task.totalBytes)} (${pct}%)`
                            : formatBytes(task.downloadedBytes) || '0 B'}{' '}
                          · {statusLabel}
                        </div>
                      </div>
                      <div className='flex shrink-0 items-center gap-1'>
                        {task.status === 'downloading' && (
                          <>
                            <button
                              type='button'
                              onClick={() => void browserDownloadAction(task.id, 'pause')}
                              className='btn btn-ghost btn-xs'
                              title={_('Pause')}
                              aria-label={_('Pause')}
                            >
                              <MdPause className='h-4 w-4' />
                            </button>
                            <button
                              type='button'
                              onClick={() => void browserDownloadAction(task.id, 'cancel')}
                              className='btn btn-ghost btn-xs text-error'
                              title={_('Cancel')}
                              aria-label={_('Cancel')}
                            >
                              <MdClose className='h-4 w-4' />
                            </button>
                          </>
                        )}
                        {task.status === 'paused' && (
                          <>
                            <button
                              type='button'
                              onClick={() => void browserDownloadAction(task.id, 'resume')}
                              className='btn btn-ghost btn-xs text-primary'
                              title={_('Resume')}
                              aria-label={_('Resume')}
                            >
                              <MdPlayArrow className='h-4 w-4' />
                            </button>
                            <button
                              type='button'
                              onClick={() => void browserDownloadAction(task.id, 'cancel')}
                              className='btn btn-ghost btn-xs text-error'
                              title={_('Cancel')}
                              aria-label={_('Cancel')}
                            >
                              <MdClose className='h-4 w-4' />
                            </button>
                          </>
                        )}
                        {(task.status === 'failed' || task.status === 'cancelled') && (
                          <button
                            type='button'
                            onClick={() => void browserDownloadAction(task.id, 'retry')}
                            className='btn btn-ghost btn-xs text-primary'
                            title={_('Retry')}
                            aria-label={_('Retry')}
                          >
                            <MdRefresh className='h-4 w-4' />
                          </button>
                        )}
                      </div>
                    </div>
                    {(task.status === 'downloading' || task.status === 'paused') &&
                      (task.totalBytes && task.totalBytes > 0 ? (
                        <progress
                          className='progress progress-primary h-1.5 w-full'
                          value={pct}
                          max='100'
                        />
                      ) : (
                        <progress className='progress progress-primary h-1.5 w-full' />
                      ))}
                  </div>
                );
              })}
            </BoxedList>
          </div>
        )}

        <SectionTitle>{_('Downloaded Files')}</SectionTitle>
        <BoxedList>
          {diskFiles.length === 0 ? (
            <div className='text-base-content/55 px-4 py-6 text-center text-sm'>
              {_('No downloads')}
            </div>
          ) : (
            diskFiles.map((file) => (
              <div key={file.path} className='flex items-center justify-between gap-2 py-2.5 pe-3'>
                <div className='min-w-0 flex-1'>
                  <div className='truncate text-sm font-medium'>{file.name}</div>
                  <div className='text-base-content/55 text-xs'>{formatBytes(file.size)}</div>
                </div>
                <div className='flex shrink-0 items-center gap-1'>
                  {isSupportedBookDownload(file.name) && (
                    <button
                      type='button'
                      onClick={() => void handleManualImport(file)}
                      className='btn btn-ghost btn-xs text-primary'
                    >
                      {_('Import')}
                    </button>
                  )}
                  <button
                    type='button'
                    onClick={() => void handleDeleteDiskFile(file)}
                    className='btn btn-ghost btn-xs text-error'
                    aria-label={_('Delete')}
                  >
                    <MdDeleteOutline className='h-4 w-4' />
                  </button>
                </div>
              </div>
            ))
          )}
        </BoxedList>

        {downloads.length > 0 && (
          <div className='mt-4'>
            <div className='flex items-center justify-between'>
              <SectionTitle>{_('Download History')}</SectionTitle>
              <button
                type='button'
                onClick={() => clearDownloads('all')}
                className='btn btn-ghost btn-xs text-base-content/70'
              >
                {_('Clear')}
              </button>
            </div>
            <BoxedList>
              {downloads.slice(0, 30).map((rec) => (
                <div key={rec.id} className='flex items-center justify-between gap-2 py-2.5 pe-3'>
                  <div className='min-w-0 flex-1'>
                    <div className='truncate text-sm'>{rec.filename}</div>
                    <div className='text-base-content/55 text-xs'>
                      {rec.status}
                      {rec.size ? ` · ${formatBytes(rec.size)}` : ''}
                    </div>
                  </div>
                  <button
                    type='button'
                    onClick={() => removeDownloadRecord(rec.id)}
                    className='btn btn-ghost btn-xs text-base-content/60'
                    aria-label={_('Delete')}
                  >
                    <MdDeleteOutline className='h-4 w-4' />
                  </button>
                </div>
              ))}
            </BoxedList>
          </div>
        )}
      </div>
    );
  }

  if (subView === 'bookmarks') {
    return (
      <div className='w-full py-2'>
        {renderSubHeader(_('Bookmarks'))}
        <form onSubmit={handleAddBookmark} className='mb-4 flex flex-col gap-2'>
          <div className='flex gap-2'>
            <input
              type='text'
              value={bmTitle}
              onChange={(e) => setBmTitle(e.target.value)}
              placeholder={_('Title')}
              className='input input-sm input-bordered w-1/3'
            />
            <input
              type='text'
              value={bmUrl}
              onChange={(e) => setBmUrl(e.target.value)}
              placeholder='https://...'
              className='input input-sm input-bordered flex-1'
            />
            <button
              type='submit'
              disabled={!bmUrl.trim()}
              className='btn btn-primary btn-sm shrink-0 gap-1'
            >
              <MdAdd className='h-4 w-4' />
              {_('Add')}
            </button>
          </div>
        </form>

        <BoxedList>
          {bookmarks.length === 0 ? (
            <div className='text-base-content/55 px-4 py-6 text-center text-sm'>
              {_('No bookmarks')}
            </div>
          ) : (
            bookmarks.map((bm) => (
              <div key={bm.id} className='flex items-center justify-between gap-2 py-2.5 pe-3'>
                <div className='min-w-0 flex-1'>
                  <div className='truncate text-sm font-medium'>{bm.title}</div>
                  <div className='text-base-content/55 truncate text-xs'>{bm.url}</div>
                </div>
                <div className='flex shrink-0 items-center gap-1'>
                  <button
                    type='button'
                    onClick={() => void handleOpenInBrowser(bm.url)}
                    className='btn btn-ghost btn-xs'
                    aria-label={_('Open')}
                  >
                    <MdOpenInNew className='h-4 w-4' />
                  </button>
                  <button
                    type='button'
                    onClick={() => removeBookmark(bm.id)}
                    className='btn btn-ghost btn-xs text-error'
                    aria-label={_('Delete')}
                  >
                    <MdDeleteOutline className='h-4 w-4' />
                  </button>
                </div>
              </div>
            ))
          )}
        </BoxedList>
      </div>
    );
  }

  if (subView === 'history') {
    return (
      <div className='w-full py-2'>
        {renderSubHeader(
          _('Browsing History'),
          history.length > 0 ? (
            <button
              type='button'
              onClick={() => clearHistory('all')}
              className='btn btn-ghost btn-xs text-error'
            >
              {_('Clear History')}
            </button>
          ) : null,
        )}
        <BoxedList>
          {history.length === 0 ? (
            <div className='text-base-content/55 px-4 py-6 text-center text-sm'>
              {_('No history')}
            </div>
          ) : (
            history.slice(0, 100).map((item) => (
              <div key={item.id} className='flex items-center justify-between gap-2 py-2.5 pe-3'>
                <div className='min-w-0 flex-1'>
                  <div className='truncate text-sm font-medium'>{item.title}</div>
                  <div className='text-base-content/55 truncate text-xs'>{item.url}</div>
                </div>
                <div className='flex shrink-0 items-center gap-1'>
                  <button
                    type='button'
                    onClick={() => void handleOpenInBrowser(item.url)}
                    className='btn btn-ghost btn-xs'
                    aria-label={_('Open')}
                  >
                    <MdOpenInNew className='h-4 w-4' />
                  </button>
                  <button
                    type='button'
                    onClick={() => removeHistoryItem(item.id)}
                    className='btn btn-ghost btn-xs text-base-content/60'
                    aria-label={_('Delete')}
                  >
                    <MdDeleteOutline className='h-4 w-4' />
                  </button>
                </div>
              </div>
            ))
          )}
        </BoxedList>
      </div>
    );
  }

  if (subView === 'passwords') {
    const handleAddCredential = (e: React.FormEvent) => {
      e.preventDefault();
      const normalized = normalizeBrowserUrl(pwOrigin);
      if (!normalized || !pwUser.trim() || !pwPass) return;
      let origin = normalized;
      try {
        origin = new URL(normalized).origin;
      } catch {
        // keep normalized
      }
      saveCredential(origin, pwUser.trim(), pwPass);
      setPwOrigin('');
      setPwUser('');
      setPwPass('');
    };
    return (
      <div className='w-full py-2'>
        {renderSubHeader(
          _('Saved Passwords'),
          credentials.length > 0 ? (
            <button
              type='button'
              onClick={() => clearCredentials()}
              className='btn btn-ghost btn-xs text-error'
            >
              {_('Clear')}
            </button>
          ) : null,
        )}
        <form onSubmit={handleAddCredential} className='mb-4 flex flex-col gap-2'>
          <input
            type='text'
            value={pwOrigin}
            onChange={(e) => setPwOrigin(e.target.value)}
            placeholder='https://example.com'
            className='input input-sm input-bordered w-full'
          />
          <div className='flex gap-2'>
            <input
              type='text'
              value={pwUser}
              onChange={(e) => setPwUser(e.target.value)}
              placeholder={_('Username')}
              className='input input-sm input-bordered flex-1'
            />
            <input
              type='password'
              value={pwPass}
              onChange={(e) => setPwPass(e.target.value)}
              placeholder={_('Password')}
              className='input input-sm input-bordered flex-1'
            />
            <button
              type='submit'
              disabled={!pwOrigin.trim() || !pwUser.trim() || !pwPass}
              className='btn btn-primary btn-sm shrink-0 gap-1'
            >
              <MdAdd className='h-4 w-4' />
              {_('Add')}
            </button>
          </div>
        </form>
        <BoxedList>
          {credentials.length === 0 ? (
            <div className='text-base-content/55 px-4 py-6 text-center text-sm'>
              {_('No saved passwords')}
            </div>
          ) : (
            credentials.map((cred) => {
              const shown = !!visiblePwIds[cred.id];
              return (
                <div key={cred.id} className='flex items-center justify-between gap-2 py-2.5 pe-3'>
                  <div className='min-w-0 flex-1'>
                    <div className='truncate text-sm font-medium'>{cred.origin}</div>
                    <div className='text-base-content/65 truncate text-xs'>
                      {cred.username} · {shown ? cred.password : '••••••••'}
                    </div>
                  </div>
                  <div className='flex shrink-0 items-center gap-1'>
                    <button
                      type='button'
                      onClick={() =>
                        setVisiblePwIds((prev) => ({ ...prev, [cred.id]: !prev[cred.id] }))
                      }
                      className='btn btn-ghost btn-xs'
                      aria-label={shown ? _('Hide') : _('Show')}
                    >
                      {shown ? (
                        <MdVisibilityOff className='h-4 w-4' />
                      ) : (
                        <MdVisibility className='h-4 w-4' />
                      )}
                    </button>
                    <button
                      type='button'
                      onClick={() => removeCredential(cred.id)}
                      className='btn btn-ghost btn-xs text-error'
                      aria-label={_('Delete')}
                    >
                      <MdDeleteOutline className='h-4 w-4' />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </BoxedList>
      </div>
    );
  }

  if (subView === 'clearData') {
    return (
      <div className='w-full py-2'>
        {renderSubHeader(_('Clear Browsing Data'))}
        <BoxedList>
          <SettingsRow label={_('Time Range')}>
            <SettingsSelect
              value={clearRange}
              onChange={(e) => setClearRange(e.target.value as ClearBrowsingDataRange)}
              options={[
                { value: '1h', label: _('Last hour') },
                { value: '24h', label: _('Last 24 hours') },
                { value: '7d', label: _('Last 7 days') },
                { value: '4w', label: _('Last 4 weeks') },
                { value: 'all', label: _('All time') },
              ]}
            />
          </SettingsRow>
          <SettingsSwitchRow
            label={_('Browsing History')}
            checked={clearItems.history}
            onChange={() => setClearItems((p) => ({ ...p, history: !p.history }))}
          />
          <SettingsSwitchRow
            label={_('Download History')}
            checked={clearItems.downloads}
            onChange={() => setClearItems((p) => ({ ...p, downloads: !p.downloads }))}
          />
          <SettingsSwitchRow
            label={_('Cookies & Site Data')}
            checked={clearItems.cookies}
            onChange={() => setClearItems((p) => ({ ...p, cookies: !p.cookies }))}
          />
          <SettingsSwitchRow
            label={_('Cached Files')}
            checked={clearItems.cache}
            onChange={() => setClearItems((p) => ({ ...p, cache: !p.cache }))}
          />
          <SettingsSwitchRow
            label={_('Saved Passwords')}
            checked={clearItems.passwords}
            onChange={() => setClearItems((p) => ({ ...p, passwords: !p.passwords }))}
          />
        </BoxedList>
        <div className='mt-4 flex justify-end'>
          <button
            type='button'
            disabled={
              clearing ||
              (!clearItems.history &&
                !clearItems.downloads &&
                !clearItems.cookies &&
                !clearItems.cache &&
                !clearItems.passwords)
            }
            onClick={() => void handleClearBrowsingData()}
            className='btn btn-error btn-sm'
          >
            {_('Clear Data')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className='flex w-full flex-col gap-4 py-2'>
      <div>
        <SectionTitle>{_('General')}</SectionTitle>
        <BoxedList>
          <SettingsRow label={_('Homepage')}>
            <div className='flex max-w-[62%] items-center gap-1.5'>
              <input
                type='text'
                value={homeDraft}
                onChange={(e) => setHomeDraft(e.target.value)}
                onBlur={handleSaveHomePage}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                placeholder={_('Blank Page')}
                className='input input-sm input-ghost w-44 max-w-full text-end focus:bg-base-200/60 sm:w-56'
              />
            </div>
          </SettingsRow>
          <SettingsRow label={_('Search Engine')}>
            <SettingsSelect
              value={settings.searchEngineId}
              onChange={(e) => updateSettings({ searchEngineId: e.target.value as SearchEngineId })}
              options={SEARCH_ENGINES.map((eng) => ({
                value: eng.id,
                label: eng.id === 'custom' ? _('Custom') : eng.name,
              }))}
            />
          </SettingsRow>
          {settings.searchEngineId === 'custom' && (
            <SettingsRow label={_('Custom Search URL')}>
              <input
                type='text'
                value={customSearchDraft}
                onChange={(e) => setCustomSearchDraft(e.target.value)}
                onBlur={handleSaveCustomSearch}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                placeholder='https://example.com/?q=%s'
                className='input input-sm input-ghost w-48 max-w-full text-end focus:bg-base-200/60 sm:w-60'
              />
            </SettingsRow>
          )}
          {appService?.isAndroidApp && (
            <SettingsSwitchRow
              label={_('Desktop Site')}
              checked={settings.desktopMode}
              onChange={() => updateSettings({ desktopMode: !settings.desktopMode })}
            />
          )}
          <SettingsSwitchRow
            label={_('Auto-fill Passwords')}
            checked={settings.autofillPasswords}
            onChange={() => updateSettings({ autofillPasswords: !settings.autofillPasswords })}
          />
        </BoxedList>
      </div>

      <div>
        <SectionTitle>{_('Downloads')}</SectionTitle>
        <BoxedList>
          <SettingsRow label={_('Download Directory')} description={resolvedDir || undefined}>
            <div className='flex shrink-0 items-center gap-1'>
              {appService?.selectDirectory && (
                <button
                  type='button'
                  onClick={() => void handleSelectDownloadDir()}
                  className='btn btn-ghost btn-xs'
                >
                  {_('Change')}
                </button>
              )}
              {settings.downloadDir && (
                <button
                  type='button'
                  onClick={() => updateSettings({ downloadDir: '' })}
                  className='btn btn-ghost btn-xs text-base-content/70'
                >
                  {_('Reset')}
                </button>
              )}
              {!appService?.isMobileApp && (
                <button
                  type='button'
                  onClick={() => void openBrowserDownloadDir(settings.downloadDir || undefined)}
                  className='btn btn-ghost btn-xs'
                  aria-label={_('Open Folder')}
                >
                  <MdFolderOpen className='h-4 w-4' />
                </button>
              )}
            </div>
          </SettingsRow>
          <SettingsSwitchRow
            label={_('Auto-import Supported Books')}
            checked={settings.autoImportDownloads}
            onChange={() => updateSettings({ autoImportDownloads: !settings.autoImportDownloads })}
          />
          <SettingsSwitchRow
            label={_('Delete Original After Import')}
            checked={settings.deleteAfterImport}
            disabled={!settings.autoImportDownloads}
            onChange={() => updateSettings({ deleteAfterImport: !settings.deleteAfterImport })}
          />
          <NavigationRow
            icon={MdDownload}
            title={_('Manage Downloads')}
            onClick={() => setSubView('downloads')}
          />
        </BoxedList>
      </div>

      <div>
        <SectionTitle>{_('Data & Privacy')}</SectionTitle>
        <BoxedList>
          <NavigationRow
            icon={MdBookmarkBorder}
            title={_('Manage Bookmarks')}
            badge={bookmarks.length > 0 ? String(bookmarks.length) : undefined}
            onClick={() => setSubView('bookmarks')}
          />
          <NavigationRow
            icon={MdHistory}
            title={_('Browsing History')}
            badge={history.length > 0 ? String(history.length) : undefined}
            onClick={() => setSubView('history')}
          />
          <NavigationRow
            icon={MdKey}
            title={_('Saved Passwords')}
            badge={credentials.length > 0 ? String(credentials.length) : undefined}
            onClick={() => setSubView('passwords')}
          />
          <NavigationRow
            icon={MdDeleteOutline}
            title={_('Clear Browsing Data')}
            onClick={() => setSubView('clearData')}
          />
        </BoxedList>
      </div>

      <div className='flex justify-end'>
        <button
          type='button'
          onClick={() => void handleOpenInBrowser(settings.homePage || 'about:blank')}
          className='btn btn-primary btn-sm gap-1.5'
        >
          <MdLanguage className='h-4 w-4' />
          {_('Open Browser')}
        </button>
      </div>
    </div>
  );
};

export default BrowserPanel;
