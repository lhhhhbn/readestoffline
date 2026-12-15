mod explorer_thumbnails;
pub mod tray;

use std::sync::Arc;
use tauri::{AppHandle, Manager, Runtime};

#[tauri::command]
pub fn get_explorer_thumbnails_enabled() -> Result<bool, String> {
    explorer_thumbnails::get_explorer_thumbnails_enabled()
}

#[tauri::command]
pub fn set_explorer_thumbnails_enabled(enabled: bool) -> Result<(), String> {
    explorer_thumbnails::set_explorer_thumbnails_enabled(enabled)
}

#[tauri::command]
pub fn set_minimize_to_tray<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
    behavior: Option<String>,
    labels: Option<tray::TrayMenuLabels>,
) -> Result<(), String> {
    let parsed_behavior = behavior.as_deref().map(tray::TrayBehavior::from_str_lossy);
    if let Some(daemon) = app.try_state::<Arc<tray::WindowsTrayDaemon>>() {
        daemon.configure(&app, enabled, parsed_behavior, labels)
    } else {
        Ok(())
    }
}

#[tauri::command]
pub fn is_window_hidden_in_tray<R: Runtime>(app: AppHandle<R>, label: String) -> bool {
    app.try_state::<Arc<tray::WindowsTrayDaemon>>()
        .map(|daemon| daemon.is_window_hidden(&label))
        .unwrap_or(false)
}

#[tauri::command]
pub fn try_hide_window_to_tray_on_close<R: Runtime>(app: AppHandle<R>, label: String) -> bool {
    app.try_state::<Arc<tray::WindowsTrayDaemon>>()
        .map(|daemon| daemon.try_hide_on_close(&app, &label))
        .unwrap_or(false)
}

#[tauri::command]
pub fn quit_app_from_tray<R: Runtime>(app: AppHandle<R>) {
    if let Some(daemon) = app.try_state::<Arc<tray::WindowsTrayDaemon>>() {
        daemon.quit_immediately(&app);
    } else {
        app.exit(0);
    }
}

#[tauri::command]
pub fn confirm_tray_quit<R: Runtime>(app: AppHandle<R>) {
    if let Some(daemon) = app.try_state::<Arc<tray::WindowsTrayDaemon>>() {
        daemon.acknowledge_quit(&app);
    }
}
