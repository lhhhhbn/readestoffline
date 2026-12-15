use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuBuilder, MenuEvent, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime, Window, WindowEvent};

pub const TRAY_ID: &str = "readest-windows-tray";
pub const MENU_SHOW_ALL_ID: &str = "readest-tray-show-all";
pub const MENU_HIDE_ALL_ID: &str = "readest-tray-hide-all";
pub const MENU_QUIT_ID: &str = "readest-tray-quit";
pub const TRAY_QUIT_REQUESTED_EVENT: &str = "readest-tray-quit-requested";

const GUARDIAN_POLL_INTERVAL: Duration = Duration::from_millis(400);
const RESTORE_GRACE_WINDOW: Duration = Duration::from_millis(600);
const QUIT_FLUSH_TIMEOUT: Duration = Duration::from_millis(800);

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrayBehavior {
    Close,
    Minimize,
    Both,
}

impl Default for TrayBehavior {
    fn default() -> Self {
        Self::Close
    }
}

impl TrayBehavior {
    pub fn from_str_lossy(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "minimize" => Self::Minimize,
            "both" => Self::Both,
            _ => Self::Close,
        }
    }

    pub fn intercepts_close(self) -> bool {
        matches!(self, Self::Close | Self::Both)
    }

    pub fn intercepts_minimize(self) -> bool {
        matches!(self, Self::Minimize | Self::Both)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayMenuLabels {
    pub tooltip: String,
    pub show_all: String,
    pub hide_all: String,
    pub quit: String,
}

impl TrayMenuLabels {
    pub fn defaults_for_lang(lang: Option<&str>) -> Self {
        let is_zh = lang
            .map(|l| l.trim().to_ascii_lowercase().starts_with("zh"))
            .unwrap_or(false);
        if is_zh {
            Self {
                tooltip: "Readest".to_string(),
                show_all: "显示所有窗口".to_string(),
                hide_all: "隐藏所有窗口".to_string(),
                quit: "退出 Readest".to_string(),
            }
        } else {
            Self {
                tooltip: "Readest".to_string(),
                show_all: "Show All Windows".to_string(),
                hide_all: "Hide All Windows".to_string(),
                quit: "Quit Readest".to_string(),
            }
        }
    }
}

impl Default for TrayMenuLabels {
    fn default() -> Self {
        Self::defaults_for_lang(None)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayStartupConfig {
    pub enabled: bool,
    pub behavior: TrayBehavior,
    pub labels: TrayMenuLabels,
}

impl Default for TrayStartupConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            behavior: TrayBehavior::Close,
            labels: TrayMenuLabels::default(),
        }
    }
}

/// Parse persisted tray preferences from `settings.json` so the Windows tray
/// daemon is active immediately at startup before the frontend finishes loading.
pub fn parse_startup_config(json: &str) -> TrayStartupConfig {
    let Ok(root) = serde_json::from_str::<serde_json::Value>(json) else {
        return TrayStartupConfig::default();
    };
    let enabled = root
        .get("minimizeToTray")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let behavior = root
        .get("minimizeToTrayBehavior")
        .and_then(serde_json::Value::as_str)
        .map(TrayBehavior::from_str_lossy)
        .unwrap_or_default();
    let ui_lang = root
        .get("globalViewSettings")
        .and_then(|v| v.get("uiLanguage"))
        .and_then(serde_json::Value::as_str);
    let labels = TrayMenuLabels::defaults_for_lang(ui_lang);
    TrayStartupConfig {
        enabled,
        behavior,
        labels,
    }
}

/// Top-level user windows covered by the Windows tray daemon.
/// Excludes ephemeral hidden helper windows such as `clip-*`.
pub fn is_managed_window(label: &str) -> bool {
    label == "main"
        || label == "reader"
        || label.starts_with("reader-")
        || label.starts_with("browser-")
}

/// Decide whether a `WindowEvent::CloseRequested` on `label` should hide the
/// window to the system tray instead of closing/destroying it.
///
/// - `main`: hides to tray while close-to-tray is active so the bookshelf stays
///   ready in the background.
/// - `reader` / `reader-*`: always closes and destroys normally (saving reading
///   progress); if it was the last visible window, `main` remains hidden in the
///   tray (or `RunEvent::ExitRequested` keeps the daemon alive and recreates
///   `main` on restore) so clicking "Show All Windows" opens the library page.
/// - `browser-*`: always closes normally so `open_web_browser` resolves cleanly;
///   if it was the last visible window, `RunEvent::ExitRequested` keeps the tray
///   daemon alive.
pub fn should_hide_on_close(
    enabled: bool,
    quitting: bool,
    behavior: TrayBehavior,
    label: &str,
) -> bool {
    if !enabled || quitting || !behavior.intercepts_close() || !is_managed_window(label) {
        return false;
    }
    label == "main"
}

/// Decide whether a minimized managed window should be hidden to the system tray.
pub fn should_hide_on_minimize(
    enabled: bool,
    quitting: bool,
    behavior: TrayBehavior,
    label: &str,
    is_visible: bool,
    is_minimized: bool,
    in_restore_grace: bool,
) -> bool {
    enabled
        && !quitting
        && behavior.intercepts_minimize()
        && is_managed_window(label)
        && is_visible
        && is_minimized
        && !in_restore_grace
}

/// Order window labels for restore so that `preferred_top` (the most recently
/// active window, or `"main"` as fallback) is shown and focused last.
pub fn order_windows_for_restore(
    candidates: &[String],
    preferred_top: Option<&str>,
) -> Vec<String> {
    let mut ordered = Vec::with_capacity(candidates.len());
    for label in candidates {
        if !ordered.iter().any(|existing| existing == label) {
            ordered.push(label.clone());
        }
    }
    let top_target = preferred_top
        .filter(|target| ordered.iter().any(|l| l == target))
        .or_else(|| ordered.iter().find(|l| l.as_str() == "main").map(String::as_str))
        .map(str::to_string);
    if let Some(top) = top_target {
        if let Some(pos) = ordered.iter().position(|l| l == &top) {
            let item = ordered.remove(pos);
            ordered.push(item);
        }
    }
    ordered
}

struct DaemonInner {
    enabled: bool,
    behavior: TrayBehavior,
    labels: TrayMenuLabels,
    quitting: bool,
    hidden_windows: Vec<String>,
    last_focused_window: Option<String>,
    restore_grace_until: Option<Instant>,
    guardian_started: bool,
    quit_in_progress: bool,
}

/// Process-wide Windows tray daemon covering every Readest top-level window
/// (`main`, `reader-*`, `browser-*`).
pub struct WindowsTrayDaemon {
    inner: Mutex<DaemonInner>,
    wake_guardian: Condvar,
    expected_quit_acks: AtomicUsize,
    received_quit_acks: AtomicUsize,
    exit_triggered: AtomicBool,
}

impl WindowsTrayDaemon {
    pub fn new(startup: TrayStartupConfig) -> Self {
        Self {
            inner: Mutex::new(DaemonInner {
                enabled: startup.enabled,
                behavior: startup.behavior,
                labels: startup.labels,
                quitting: false,
                hidden_windows: Vec::new(),
                last_focused_window: None,
                restore_grace_until: None,
                guardian_started: false,
                quit_in_progress: false,
            }),
            wake_guardian: Condvar::new(),
            expected_quit_acks: AtomicUsize::new(0),
            received_quit_acks: AtomicUsize::new(0),
            exit_triggered: AtomicBool::new(false),
        }
    }

    pub fn is_enabled(&self) -> bool {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.enabled
    }

    pub fn is_quitting(&self) -> bool {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.quitting
    }

    pub fn is_window_hidden(&self, label: &str) -> bool {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.hidden_windows.iter().any(|l| l == label)
    }

    fn snapshot_labels(&self) -> TrayMenuLabels {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.labels.clone()
    }

    fn record_hidden(&self, label: &str) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.hidden_windows.retain(|l| l != label);
        guard.hidden_windows.push(label.to_string());
    }

    fn remove_hidden(&self, label: &str) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.hidden_windows.retain(|l| l != label);
    }

    fn set_restore_grace(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.restore_grace_until = Some(Instant::now() + RESTORE_GRACE_WINDOW);
    }

    fn build_menu<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        labels: &TrayMenuLabels,
    ) -> tauri::Result<Menu<R>> {
        let show_item = MenuItemBuilder::with_id(MENU_SHOW_ALL_ID, &labels.show_all).build(app)?;
        let hide_item = MenuItemBuilder::with_id(MENU_HIDE_ALL_ID, &labels.hide_all).build(app)?;
        let quit_item = MenuItemBuilder::with_id(MENU_QUIT_ID, &labels.quit).build(app)?;
        MenuBuilder::new(app)
            .item(&show_item)
            .item(&hide_item)
            .separator()
            .item(&quit_item)
            .build()
    }

    pub fn ensure_tray_icon<R: Runtime>(&self, app: &AppHandle<R>) -> Result<(), String> {
        let labels = self.snapshot_labels();
        let menu = self.build_menu(app, &labels).map_err(|e| e.to_string())?;
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_menu(Some(menu));
            let _ = tray.set_tooltip(Some(labels.tooltip));
            let _ = tray.set_visible(true);
            return Ok(());
        }

        let mut builder = TrayIconBuilder::with_id(TRAY_ID)
            .tooltip(&labels.tooltip)
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|tray, event| match event {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
                | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } => {
                    let app = tray.app_handle();
                    if let Some(daemon) = app.try_state::<Arc<WindowsTrayDaemon>>() {
                        daemon.restore_all_windows(app);
                    }
                }
                _ => {}
            });

        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }

        builder.build(app).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove_tray_icon<R: Runtime>(&self, app: &AppHandle<R>) {
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_visible(false);
        }
        let _ = app.remove_tray_by_id(TRAY_ID);
    }

    /// Update daemon configuration live and synchronize tray icon visibility.
    /// If tray mode is turned off while windows are hidden in the tray, those
    /// windows are restored immediately so nothing is stranded invisible.
    pub fn configure<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        enabled: bool,
        behavior: Option<TrayBehavior>,
        labels: Option<TrayMenuLabels>,
    ) -> Result<(), String> {
        let should_restore_hidden = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.enabled = enabled;
            if let Some(b) = behavior {
                guard.behavior = b;
            }
            if let Some(l) = labels {
                guard.labels = l;
            }
            !enabled && !guard.hidden_windows.is_empty()
        };
        self.wake_guardian.notify_all();

        if enabled {
            self.ensure_tray_icon(app)?;
        } else {
            self.remove_tray_icon(app);
            if should_restore_hidden {
                self.restore_all_windows(app);
            }
        }
        Ok(())
    }

    /// Start the lightweight resident guardian thread that watches all managed
    /// windows (`main`, `reader-*`, `browser-*`) and keeps the tray icon healthy.
    /// Sleeps with zero CPU overhead via `Condvar` whenever tray mode is off.
    pub fn start_guardian<R: Runtime>(self: &Arc<Self>, app: AppHandle<R>) {
        {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if guard.guardian_started {
                return;
            }
            guard.guardian_started = true;
        }

        let daemon = Arc::clone(self);
        let sweep_pending = Arc::new(AtomicBool::new(false));
        let _ = std::thread::Builder::new()
            .name("readest-tray-guardian".to_string())
            .spawn(move || loop {
                {
                    let mut guard = daemon.inner.lock().unwrap_or_else(|e| e.into_inner());
                    loop {
                        if guard.quitting {
                            return;
                        }
                        if guard.enabled {
                            break;
                        }
                        guard = daemon
                            .wake_guardian
                            .wait(guard)
                            .unwrap_or_else(|e| e.into_inner());
                    }
                    let (next_guard, _) = daemon
                        .wake_guardian
                        .wait_timeout(guard, GUARDIAN_POLL_INTERVAL)
                        .unwrap_or_else(|e| e.into_inner());
                    if next_guard.quitting {
                        return;
                    }
                    if !next_guard.enabled {
                        continue;
                    }
                }

                if sweep_pending.swap(true, Ordering::AcqRel) {
                    continue;
                }
                let app_for_sweep = app.clone();
                let daemon_for_sweep = Arc::clone(&daemon);
                let pending_for_sweep = Arc::clone(&sweep_pending);
                let dispatched = app.run_on_main_thread(move || {
                    daemon_for_sweep.guardian_sweep(&app_for_sweep);
                    pending_for_sweep.store(false, Ordering::Release);
                });
                if dispatched.is_err() {
                    sweep_pending.store(false, Ordering::Release);
                    return;
                }
            });
    }

    fn guardian_sweep<R: Runtime>(&self, app: &AppHandle<R>) {
        let (enabled, quitting, behavior, in_grace) = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let grace = guard
                .restore_grace_until
                .map(|until| Instant::now() < until)
                .unwrap_or(false);
            (guard.enabled, guard.quitting, guard.behavior, grace)
        };
        if !enabled || quitting {
            return;
        }

        if app.tray_by_id(TRAY_ID).is_none() {
            let _ = self.ensure_tray_icon(app);
        }

        let windows = app.windows();
        let mut to_hide: Vec<Window<R>> = Vec::new();
        let mut visible_labels: Vec<String> = Vec::new();

        for (label, win) in &windows {
            if !is_managed_window(label) {
                continue;
            }
            let visible = win.is_visible().unwrap_or(false);
            let minimized = win.is_minimized().unwrap_or(false);
            if should_hide_on_minimize(
                enabled, quitting, behavior, label, visible, minimized, in_grace,
            ) {
                to_hide.push(win.clone());
            } else if visible && !minimized {
                visible_labels.push(label.clone());
            }
        }

        {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.hidden_windows.retain(|label| {
                windows.contains_key(label) && !visible_labels.iter().any(|v| v == label)
            });
            if let Some(ref focused) = guard.last_focused_window {
                if !windows.contains_key(focused) {
                    guard.last_focused_window = None;
                }
            }
        }

        for win in to_hide {
            let label = win.label().to_string();
            if win.hide().is_ok() {
                self.record_hidden(&label);
            }
        }
    }

    /// Atomically check whether closing `label` should hide it to the system
    /// tray, and if so hide it immediately. Returns `true` when hidden.
    pub fn try_hide_on_close<R: Runtime>(&self, app: &AppHandle<R>, label: &str) -> bool {
        let (enabled, quitting, behavior) = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            (guard.enabled, guard.quitting, guard.behavior)
        };
        if !should_hide_on_close(enabled, quitting, behavior, label) {
            return false;
        }
        let Some(window) = app.get_window(label) else {
            return false;
        };
        self.record_hidden(label);
        if window.hide().is_ok() {
            true
        } else {
            self.remove_hidden(label);
            false
        }
    }

    /// Global `WindowEvent` handler covering every top-level window in the app.
    pub fn handle_window_event<R: Runtime>(&self, window: &Window<R>, event: &WindowEvent) {
        let label = window.label();
        if !is_managed_window(label) {
            return;
        }

        match event {
            WindowEvent::CloseRequested { api, .. } => {
                let (enabled, quitting, behavior) = {
                    let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                    (guard.enabled, guard.quitting, guard.behavior)
                };
                if should_hide_on_close(enabled, quitting, behavior, label) {
                    api.prevent_close();
                    self.record_hidden(label);
                    let _ = window.hide();
                }
            }
            WindowEvent::Resized(size) => {
                if size.width != 0 || size.height != 0 {
                    return;
                }
                let (enabled, quitting, behavior, in_grace) = {
                    let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                    let grace = guard
                        .restore_grace_until
                        .map(|until| Instant::now() < until)
                        .unwrap_or(false);
                    (guard.enabled, guard.quitting, guard.behavior, grace)
                };
                let visible = window.is_visible().unwrap_or(false);
                let minimized = window.is_minimized().unwrap_or(false);
                if should_hide_on_minimize(
                    enabled, quitting, behavior, label, visible, minimized, in_grace,
                ) {
                    self.record_hidden(label);
                    let _ = window.hide();
                }
            }
            WindowEvent::Focused(true) => {
                let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.last_focused_window = Some(label.to_string());
                guard.hidden_windows.retain(|l| l != label);
            }
            WindowEvent::Destroyed => {
                let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.hidden_windows.retain(|l| l != label);
                if guard.last_focused_window.as_deref() == Some(label) {
                    guard.last_focused_window = None;
                }
            }
            _ => {}
        }
    }

    pub fn handle_menu_event<R: Runtime>(&self, app: &AppHandle<R>, event: MenuEvent) {
        match event.id().as_ref() {
            MENU_SHOW_ALL_ID => self.restore_all_windows(app),
            MENU_HIDE_ALL_ID => self.hide_all_windows(app),
            MENU_QUIT_ID => self.request_quit_from_tray(app),
            _ => {}
        }
    }

    /// Hide every currently visible managed window (`main`, `reader-*`,
    /// `browser-*`) into the tray in one shot.
    pub fn hide_all_windows<R: Runtime>(&self, app: &AppHandle<R>) {
        let last_focused = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.last_focused_window.clone()
        };
        let windows = app.windows();
        let mut visible_labels: Vec<String> = windows
            .iter()
            .filter(|(label, win)| is_managed_window(label) && win.is_visible().unwrap_or(false))
            .map(|(label, _)| label.clone())
            .collect();
        visible_labels.sort();
        let ordered = order_windows_for_restore(&visible_labels, last_focused.as_deref());

        for label in ordered {
            if let Some(win) = windows.get(&label) {
                self.record_hidden(&label);
                let _ = win.hide();
            }
        }
    }

    /// Restore all hidden/minimized managed windows (or bring active windows to
    /// front). If every managed window was somehow destroyed while the daemon
    /// stayed resident, recreates the `main` window automatically.
    pub fn restore_all_windows<R: Runtime>(&self, app: &AppHandle<R>) {
        self.set_restore_grace();
        let (hidden_snapshot, last_focused) = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let hidden = std::mem::take(&mut guard.hidden_windows);
            let focused = guard.last_focused_window.clone();
            (hidden, focused)
        };

        let windows = app.windows();
        let mut live_managed: Vec<String> = windows
            .keys()
            .filter(|label| is_managed_window(label))
            .cloned()
            .collect();
        live_managed.sort();

        if live_managed.is_empty() {
            crate::recreate_main_window(app);
            return;
        }

        let mut to_restore: Vec<String> = hidden_snapshot
            .into_iter()
            .filter(|label| windows.contains_key(label))
            .collect();

        for label in &live_managed {
            if let Some(win) = windows.get(label) {
                let hidden_or_min = !win.is_visible().unwrap_or(true)
                    || win.is_minimized().unwrap_or(false);
                if hidden_or_min && !to_restore.iter().any(|l| l == label) {
                    to_restore.push(label.clone());
                }
            }
        }

        let targets = if !to_restore.is_empty() {
            order_windows_for_restore(&to_restore, last_focused.as_deref())
        } else {
            // All managed windows are already visible on desktop — raise the
            // most recently focused window (or main) to the foreground.
            let preferred = last_focused
                .as_deref()
                .filter(|l| windows.contains_key(*l))
                .or_else(|| windows.contains_key("main").then_some("main"))
                .or_else(|| live_managed.first().map(String::as_str));
            preferred.into_iter().map(str::to_string).collect()
        };

        for label in targets {
            if let Some(win) = windows.get(&label) {
                reveal_window(win);
            }
        }
    }

    /// Bring `main` back when a second instance launches (shortcut click, file
    /// association, or deep link) while Readest is running in the tray.
    pub fn restore_for_single_instance<R: Runtime>(&self, app: &AppHandle<R>) {
        self.set_restore_grace();
        self.remove_hidden("main");
        if let Some(win) = app.get_window("main") {
            reveal_window(&win);
        } else {
            crate::recreate_main_window(app);
        }
    }

    /// Initiate a graceful quit from the system tray menu: remove the tray icon
    /// immediately, let all open webviews flush reading progress / stop audio,
    /// then exit once acknowledged (with a hard timeout fallback).
    pub fn request_quit_from_tray<R: Runtime>(&self, app: &AppHandle<R>) {
        {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if guard.quit_in_progress {
                return;
            }
            guard.quitting = true;
            guard.quit_in_progress = true;
        }
        self.wake_guardian.notify_all();
        self.remove_tray_icon(app);

        let webview_count = app.webview_windows().len();
        if webview_count == 0 {
            self.finish_exit(app);
            return;
        }

        self.expected_quit_acks
            .store(webview_count, Ordering::SeqCst);
        self.received_quit_acks.store(0, Ordering::SeqCst);
        let _ = app.emit(TRAY_QUIT_REQUESTED_EVENT, ());

        let app_clone = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(QUIT_FLUSH_TIMEOUT);
            if let Some(daemon) = app_clone.try_state::<Arc<WindowsTrayDaemon>>() {
                daemon.finish_exit(&app_clone);
            } else {
                app_clone.exit(0);
            }
        });
    }

    pub fn acknowledge_quit<R: Runtime>(&self, app: &AppHandle<R>) {
        if !self.is_quitting() {
            return;
        }
        let expected = self.expected_quit_acks.load(Ordering::SeqCst);
        let received = self.received_quit_acks.fetch_add(1, Ordering::SeqCst) + 1;
        if expected == 0 || received >= expected {
            self.finish_exit(app);
        }
    }

    /// Direct exit invoked from frontend `tauriQuitApp()` (e.g. `Ctrl+Q`).
    pub fn quit_immediately<R: Runtime>(&self, app: &AppHandle<R>) {
        {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.quitting = true;
            guard.quit_in_progress = true;
        }
        self.wake_guardian.notify_all();
        self.remove_tray_icon(app);
        self.finish_exit(app);
    }

    fn finish_exit<R: Runtime>(&self, app: &AppHandle<R>) {
        if !self.exit_triggered.swap(true, Ordering::SeqCst) {
            app.exit(0);
        }
    }
}

fn reveal_window<R: Runtime>(window: &Window<R>) {
    // Only call `unminimize()` when actually minimized; calling Win32
    // `SW_RESTORE` on a maximized non-minimized window would unmaximize it.
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.show();
    let _ = window.set_focus();
}

/// Read persisted `settings.json` on startup (checking portable mode next to
/// the executable first, then Tauri's app config/data directories).
pub fn load_startup_config<R: Runtime>(app: &AppHandle<R>) -> TrayStartupConfig {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("settings.json"));
        }
    }
    if let Ok(dir) = app.path().app_config_dir() {
        candidates.push(dir.join("settings.json"));
    }
    if let Ok(dir) = app.path().app_data_dir() {
        let path = dir.join("settings.json");
        if !candidates.contains(&path) {
            candidates.push(path);
        }
    }

    for path in candidates {
        if let Ok(content) = std::fs::read_to_string(&path) {
            return parse_startup_config(&content);
        }
    }
    TrayStartupConfig::default()
}

pub fn init_daemon<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let startup = load_startup_config(app);
    let enabled = startup.enabled;
    let daemon = Arc::new(WindowsTrayDaemon::new(startup));
    app.manage(Arc::clone(&daemon));
    if enabled {
        if let Err(err) = daemon.ensure_tray_icon(app) {
            log::error!("Failed to initialize Windows tray icon on startup: {err}");
        }
    }
    daemon.start_guardian(app.clone());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_startup_config_defaults_and_chinese_labels() {
        let cfg = parse_startup_config("{}");
        assert!(!cfg.enabled);
        assert_eq!(cfg.behavior, TrayBehavior::Close);
        assert_eq!(cfg.labels.quit, "Quit Readest");

        let zh = parse_startup_config(
            r#"{
                "minimizeToTray": true,
                "minimizeToTrayBehavior": "both",
                "globalViewSettings": { "uiLanguage": "zh-CN" }
            }"#,
        );
        assert!(zh.enabled);
        assert_eq!(zh.behavior, TrayBehavior::Both);
        assert_eq!(zh.labels.show_all, "显示所有窗口");
        assert_eq!(zh.labels.hide_all, "隐藏所有窗口");
        assert_eq!(zh.labels.quit, "退出 Readest");
    }

    #[test]
    fn parses_unknown_or_invalid_config_safely() {
        let bad = parse_startup_config("not json");
        assert!(!bad.enabled);
        assert_eq!(bad.behavior, TrayBehavior::Close);

        let unknown_behavior = parse_startup_config(
            r#"{"minimizeToTray": true, "minimizeToTrayBehavior": "invalid"}"#,
        );
        assert!(unknown_behavior.enabled);
        assert_eq!(unknown_behavior.behavior, TrayBehavior::Close);
    }

    #[test]
    fn classifies_managed_windows_and_excludes_clippers() {
        assert!(is_managed_window("main"));
        assert!(is_managed_window("reader"));
        assert!(is_managed_window("reader-0"));
        assert!(is_managed_window("reader-12"));
        assert!(is_managed_window("browser-0"));
        assert!(!is_managed_window("clip-abc123"));
        assert!(!is_managed_window("updater"));
    }

    #[test]
    fn close_policy_hides_main_and_lets_reader_and_browser_windows_close() {
        // Main library window hides when close interception is enabled.
        assert!(should_hide_on_close(true, false, TrayBehavior::Close, "main"));
        assert!(should_hide_on_close(true, false, TrayBehavior::Both, "main"));
        // Disabled or quitting never intercepts.
        assert!(!should_hide_on_close(false, false, TrayBehavior::Close, "main"));
        assert!(!should_hide_on_close(true, true, TrayBehavior::Close, "main"));
        // Minimize-only mode does not intercept Close.
        assert!(!should_hide_on_close(true, false, TrayBehavior::Minimize, "main"));
        // Standalone reader windows always close cleanly so restoring from tray
        // opens the library (`main`) rather than a closed reader window.
        assert!(!should_hide_on_close(true, false, TrayBehavior::Close, "reader-0"));
        assert!(!should_hide_on_close(true, false, TrayBehavior::Both, "reader"));
        // Browser window closes normally so open_web_browser resolves cleanly.
        assert!(!should_hide_on_close(true, false, TrayBehavior::Close, "browser-0"));
        // Hidden clip windows are never intercepted.
        assert!(!should_hide_on_close(true, false, TrayBehavior::Both, "clip-1"));
    }

    #[test]
    fn minimize_policy_covers_all_managed_windows_and_respects_grace_period() {
        assert!(should_hide_on_minimize(true, false, TrayBehavior::Minimize, "main", true, true, false));
        assert!(should_hide_on_minimize(true, false, TrayBehavior::Both, "reader-0", true, true, false));
        assert!(should_hide_on_minimize(true, false, TrayBehavior::Both, "browser-0", true, true, false));
        // Close-only mode does not hide on minimize.
        assert!(!should_hide_on_minimize(true, false, TrayBehavior::Close, "main", true, true, false));
        // Hidden startup windows or non-minimized windows are ignored.
        assert!(!should_hide_on_minimize(true, false, TrayBehavior::Both, "main", false, true, false));
        assert!(!should_hide_on_minimize(true, false, TrayBehavior::Both, "main", true, false, false));
        // Restore grace period prevents bouncing back to tray mid-restore.
        assert!(!should_hide_on_minimize(true, false, TrayBehavior::Both, "main", true, true, true));
        // Clip windows are never intercepted.
        assert!(!should_hide_on_minimize(true, false, TrayBehavior::Both, "clip-1", true, true, false));
    }

    #[test]
    fn orders_restore_windows_with_preferred_or_main_last() {
        let windows = vec![
            "main".to_string(),
            "reader-0".to_string(),
            "browser-0".to_string(),
        ];
        assert_eq!(
            order_windows_for_restore(&windows, Some("reader-0")),
            vec!["main", "browser-0", "reader-0"]
        );
        assert_eq!(
            order_windows_for_restore(&windows, None),
            vec!["reader-0", "browser-0", "main"]
        );
        // Deduplicates repeated labels.
        let dupes = vec![
            "reader-0".to_string(),
            "main".to_string(),
            "reader-0".to_string(),
        ];
        assert_eq!(
            order_windows_for_restore(&dupes, Some("browser-99")),
            vec!["reader-0", "main"]
        );
    }
}
