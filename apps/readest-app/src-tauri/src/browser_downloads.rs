//! Managed resumable download tasks for the in-app browser.
//!
//! Desktop: `reqwest` streaming into `<dest>.part` with HTTP `Range` resume,
//! per-task Pause / Resume / Cancel / Retry, and confirmation before download.
//! Mobile: control actions (`pause` / `resume` / `cancel` / `retry`) delegate
//! to `tauri-plugin-native-bridge` (`WebBrowserController.kt`).

use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, Runtime};

#[cfg(desktop)]
use futures_util::StreamExt;
#[cfg(desktop)]
use tokio::io::AsyncWriteExt;

#[cfg(desktop)]
const SIGNAL_RUN: u8 = 0;
#[cfg(desktop)]
const SIGNAL_PAUSE: u8 = 1;
#[cfg(desktop)]
const SIGNAL_CANCEL: u8 = 2;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BrowserDownloadTask {
    pub id: String,
    pub url: String,
    pub filename: String,
    pub path: String,
    pub download_dir: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    pub downloaded_bytes: u64,
    /// `downloading` | `paused` | `completed` | `cancelled` | `failed`
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub created_at: u64,
}

#[derive(Clone, Debug)]
pub struct PendingDownloadConfirm {
    pub id: String,
    pub url: String,
    pub filename: String,
    pub download_dir: PathBuf,
    pub total_bytes: Option<u64>,
    pub cookie_header: Option<String>,
}

struct ManagedTask {
    task: BrowserDownloadTask,
    cookie_header: Option<String>,
    signal: Arc<AtomicU8>,
}

pub struct BrowserDownloadManager {
    counter: AtomicU64,
    pending: Mutex<HashMap<String, PendingDownloadConfirm>>,
    tasks: Mutex<HashMap<String, ManagedTask>>,
}

impl Default for BrowserDownloadManager {
    fn default() -> Self {
        Self {
            counter: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            tasks: Mutex::new(HashMap::new()),
        }
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sanitize_filename(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').to_string();
    if cleaned.is_empty() {
        "download".into()
    } else {
        cleaned
    }
}

fn part_path_for(dest: &PathBuf) -> PathBuf {
    let mut os = dest.as_os_str().to_os_string();
    os.push(".part");
    PathBuf::from(os)
}

#[cfg(desktop)]
fn emit_task_progress<R: Runtime>(app: &AppHandle<R>, task: &BrowserDownloadTask) {
    let _ = app.emit("web-browser-download-progress", task);
    if let Ok(json) = serde_json::to_string(task) {
        let js = format!(
            "window.__readestChrome && window.__readestChrome.updateDownloadTask({json});"
        );
        for (label, wv) in app.webviews() {
            if label.starts_with("browser-") && label.ends_with("-chrome") {
                let _ = wv.eval(&js);
            }
        }
    }
}

impl BrowserDownloadManager {
    fn next_id(&self, prefix: &str) -> String {
        let n = self.counter.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}-{}-{n}", now_ms())
    }

    pub fn register_pending(
        &self,
        url: String,
        filename: String,
        download_dir: PathBuf,
        total_bytes: Option<u64>,
        cookie_header: Option<String>,
    ) -> PendingDownloadConfirm {
        let id = self.next_id("pend");
        let item = PendingDownloadConfirm {
            id: id.clone(),
            url,
            filename: sanitize_filename(&filename),
            download_dir,
            total_bytes,
            cookie_header,
        };
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, item.clone());
        item
    }

    pub fn cancel_pending(&self, pending_id: &str) {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(pending_id);
    }

    #[cfg(desktop)]
    pub fn confirm_pending<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        pending_id: &str,
        edited_filename: Option<&str>,
    ) -> Result<BrowserDownloadTask, String> {
        let pending = self
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(pending_id)
            .ok_or_else(|| "Download request expired".to_string())?;

        let final_name = edited_filename
            .map(sanitize_filename)
            .filter(|s| !s.is_empty())
            .unwrap_or(pending.filename);
        let _ = std::fs::create_dir_all(&pending.download_dir);
        let dest = crate::web_browser::unique_path(&pending.download_dir, &final_name);
        let actual_name = dest
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&final_name)
            .to_string();

        let id = self.next_id("dl");
        let task = BrowserDownloadTask {
            id: id.clone(),
            url: pending.url,
            filename: actual_name,
            path: dest.to_string_lossy().into_owned(),
            download_dir: pending.download_dir.to_string_lossy().into_owned(),
            total_bytes: pending.total_bytes,
            downloaded_bytes: 0,
            status: "downloading".into(),
            error: None,
            created_at: now_ms(),
        };
        let signal = Arc::new(AtomicU8::new(SIGNAL_RUN));
        self.tasks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                id.clone(),
                ManagedTask {
                    task: task.clone(),
                    cookie_header: pending.cookie_header,
                    signal: signal.clone(),
                },
            );

        emit_task_progress(app, &task);
        spawn_download_worker(app.clone(), id, false);
        Ok(task)
    }

    #[cfg(desktop)]
    pub fn control<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        id: &str,
        action: &str,
    ) -> Result<(), String> {
        match action {
            "pause" => {
                let mut guard = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
                let entry = guard.get_mut(id).ok_or("Task not found")?;
                if entry.task.status == "downloading" {
                    entry.signal.store(SIGNAL_PAUSE, Ordering::SeqCst);
                    entry.task.status = "paused".into();
                    emit_task_progress(app, &entry.task);
                }
                Ok(())
            }
            "cancel" => {
                let mut guard = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
                let entry = guard.get_mut(id).ok_or("Task not found")?;
                entry.signal.store(SIGNAL_CANCEL, Ordering::SeqCst);
                let part = part_path_for(&PathBuf::from(&entry.task.path));
                let _ = std::fs::remove_file(&part);
                entry.task.status = "cancelled".into();
                entry.task.error = None;
                emit_task_progress(app, &entry.task);
                Ok(())
            }
            "resume" => {
                {
                    let mut guard = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
                    let entry = guard.get_mut(id).ok_or("Task not found")?;
                    if entry.task.status == "downloading" || entry.task.status == "completed" {
                        return Ok(());
                    }
                    entry.signal = Arc::new(AtomicU8::new(SIGNAL_RUN));
                    entry.task.status = "downloading".into();
                    entry.task.error = None;
                    emit_task_progress(app, &entry.task);
                }
                spawn_download_worker(app.clone(), id.to_string(), true);
                Ok(())
            }
            "retry" => {
                {
                    let mut guard = self.tasks.lock().unwrap_or_else(|e| e.into_inner());
                    let entry = guard.get_mut(id).ok_or("Task not found")?;
                    entry.signal.store(SIGNAL_CANCEL, Ordering::SeqCst);
                    let dest = PathBuf::from(&entry.task.path);
                    let _ = std::fs::remove_file(part_path_for(&dest));
                    entry.signal = Arc::new(AtomicU8::new(SIGNAL_RUN));
                    entry.task.downloaded_bytes = 0;
                    entry.task.status = "downloading".into();
                    entry.task.error = None;
                    emit_task_progress(app, &entry.task);
                }
                spawn_download_worker(app.clone(), id.to_string(), false);
                Ok(())
            }
            _ => Err(format!("Unknown action: {action}")),
        }
    }

    pub fn list_tasks(&self) -> Vec<BrowserDownloadTask> {
        let mut list: Vec<_> = self
            .tasks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(|m| m.task.clone())
            .collect();
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        list
    }
}

#[cfg(desktop)]
fn spawn_download_worker<R: Runtime>(app: AppHandle<R>, id: String, resume: bool) {
    tauri::async_runtime::spawn(async move {
        let (url, dest_path, cookie_header, signal) = {
            let mgr = app.state::<BrowserDownloadManager>();
            let guard = mgr.tasks.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = guard.get(&id) else {
                return;
            };
            (
                entry.task.url.clone(),
                PathBuf::from(&entry.task.path),
                entry.cookie_header.clone(),
                entry.signal.clone(),
            )
        };

        let part_path = part_path_for(&dest_path);
        let existing_offset = if resume {
            std::fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0)
        } else {
            let _ = std::fs::remove_file(&part_path);
            0
        };

        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::limited(10))
            .build();
        let client = match client {
            Ok(c) => c,
            Err(err) => {
                finish_task_error(&app, &id, err.to_string());
                return;
            }
        };

        let mut req = client.get(&url);
        if let Some(ref cookie) = cookie_header {
            if !cookie.is_empty() {
                req = req.header(reqwest::header::COOKIE, cookie);
            }
        }
        if existing_offset > 0 {
            req = req.header(reqwest::header::RANGE, format!("bytes={existing_offset}-"));
        }

        let resp = match req.send().await {
            Ok(r) => r,
            Err(err) => {
                if signal.load(Ordering::SeqCst) == SIGNAL_RUN {
                    finish_task_error(&app, &id, err.to_string());
                }
                return;
            }
        };

        let status_code = resp.status();
        if !status_code.is_success() {
            finish_task_error(&app, &id, format!("HTTP {}", status_code.as_u16()));
            return;
        }

        let is_partial = status_code == reqwest::StatusCode::PARTIAL_CONTENT;
        let mut downloaded = if is_partial { existing_offset } else { 0 };
        let content_len = resp.content_length();
        let total = content_len.map(|len| if is_partial { existing_offset + len } else { len });

        let mut file = match tokio::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(is_partial)
            .truncate(!is_partial)
            .open(&part_path)
            .await
        {
            Ok(f) => f,
            Err(err) => {
                finish_task_error(&app, &id, err.to_string());
                return;
            }
        };

        {
            let mgr = app.state::<BrowserDownloadManager>();
            let mut guard = mgr.tasks.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = guard.get_mut(&id) {
                if total.is_some() {
                    entry.task.total_bytes = total;
                }
                entry.task.downloaded_bytes = downloaded;
                emit_task_progress(&app, &entry.task);
            }
        }

        let mut stream = resp.bytes_stream();
        let mut last_emit = std::time::Instant::now();

        while let Some(chunk_res) = stream.next().await {
            let sig = signal.load(Ordering::SeqCst);
            if sig == SIGNAL_PAUSE {
                let _ = file.flush().await;
                let mgr = app.state::<BrowserDownloadManager>();
                let mut guard = mgr.tasks.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(entry) = guard.get_mut(&id) {
                    entry.task.downloaded_bytes = downloaded;
                    entry.task.status = "paused".into();
                    emit_task_progress(&app, &entry.task);
                }
                return;
            }
            if sig == SIGNAL_CANCEL {
                drop(file);
                let _ = std::fs::remove_file(&part_path);
                return;
            }

            let chunk = match chunk_res {
                Ok(c) => c,
                Err(err) => {
                    if signal.load(Ordering::SeqCst) == SIGNAL_RUN {
                        finish_task_error(&app, &id, err.to_string());
                    }
                    return;
                }
            };

            if let Err(err) = file.write_all(&chunk).await {
                finish_task_error(&app, &id, err.to_string());
                return;
            }
            downloaded += chunk.len() as u64;

            if last_emit.elapsed().as_millis() >= 150 {
                last_emit = std::time::Instant::now();
                let mgr = app.state::<BrowserDownloadManager>();
                let mut guard = mgr.tasks.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(entry) = guard.get_mut(&id) {
                    entry.task.downloaded_bytes = downloaded;
                    emit_task_progress(&app, &entry.task);
                }
            }
        }

        if let Err(err) = file.flush().await {
            finish_task_error(&app, &id, err.to_string());
            return;
        }
        drop(file);

        if signal.load(Ordering::SeqCst) != SIGNAL_RUN {
            if signal.load(Ordering::SeqCst) == SIGNAL_CANCEL {
                let _ = std::fs::remove_file(&part_path);
            }
            return;
        }

        if let Err(err) = std::fs::rename(&part_path, &dest_path) {
            finish_task_error(&app, &id, err.to_string());
            return;
        }

        let completed_task = {
            let mgr = app.state::<BrowserDownloadManager>();
            let mut guard = mgr.tasks.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = guard.get_mut(&id) {
                entry.task.downloaded_bytes = downloaded;
                entry.task.total_bytes = Some(downloaded);
                entry.task.status = "completed".into();
                entry.task.error = None;
                emit_task_progress(&app, &entry.task);
                Some(entry.task.clone())
            } else {
                None
            }
        };

        if let Some(task) = completed_task {
            let _ = app.emit(
                "web-browser-download",
                crate::web_browser::WebBrowserDownload {
                    url: task.url,
                    path: task.path,
                    filename: task.filename,
                    success: true,
                    error: None,
                    size: Some(downloaded),
                },
            );
        }
    });
}

#[cfg(desktop)]
fn finish_task_error<R: Runtime>(app: &AppHandle<R>, id: &str, err: String) {
    let mgr = app.state::<BrowserDownloadManager>();
    let mut guard = mgr.tasks.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(entry) = guard.get_mut(id) {
        entry.task.status = "failed".into();
        entry.task.error = Some(err.clone());
        emit_task_progress(app, &entry.task);
    }
}

/// Probe remote URL with HEAD (short timeout) to obtain Content-Length before
/// showing the download confirmation dialog.
#[cfg(desktop)]
pub async fn probe_download_size(url: &str, cookie_header: Option<&str>) -> Option<u64> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .ok()?;
    let mut req = client.head(url);
    if let Some(cookie) = cookie_header {
        if !cookie.is_empty() {
            req = req.header(reqwest::header::COOKIE, cookie);
        }
    }
    let resp = req.send().await.ok()?;
    resp.headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok())
}

#[tauri::command]
pub async fn browser_download_action<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    action: String,
) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let mgr = app.state::<BrowserDownloadManager>();
        mgr.control(&app, &id, &action)
    }
    #[cfg(mobile)]
    {
        use tauri_plugin_native_bridge::{BrowserDownloadActionRequest, NativeBridgeExt};
        tauri::async_runtime::spawn_blocking(move || {
            app.native_bridge()
                .browser_download_action(BrowserDownloadActionRequest { id, action })
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

#[tauri::command]
pub fn browser_download_list_tasks<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<BrowserDownloadTask>, String> {
    let mgr = app.state::<BrowserDownloadManager>();
    Ok(mgr.list_tasks())
}
