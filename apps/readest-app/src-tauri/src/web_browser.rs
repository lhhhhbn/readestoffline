//! In-app web browser used as a book source (#5775).
//!
//! Desktop: a top-level `WebviewWindow` on the remote URL with `on_download`
//! interception and chrome injected into the page (see `web_browser_chrome.js`).
//! Mobile: delegated to `tauri-plugin-native-bridge`, which presents a native
//! `WKWebView` / `WebView` controller (`WebBrowserController.swift/.kt`).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::Url;
use tauri_plugin_native_bridge::{WebBrowserImage, WebBrowserPage};

const CAPTURE_JS: &str = include_str!("web_browser_capture.js");
const IMAGE_SELECTION_JS: &str = include_str!("web_browser_image_selection.js");
const AUTOFILL_JS: &str = include_str!("web_browser_autofill.js");

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct WebBrowserOptions {
    pub background: Option<String>,
    pub foreground: Option<String>,
    pub is_eink: Option<bool>,
    pub select_image: Option<bool>,
    pub direction: Option<String>,
    pub labels: HashMap<String, String>,
    pub download_dir: Option<String>,
    pub home_page: Option<String>,
    pub search_engine_id: Option<String>,
    pub custom_search_url: Option<String>,
    pub desktop_mode: Option<bool>,
    pub autofill_passwords: Option<bool>,
    pub credentials: Vec<serde_json::Value>,
    pub search_engines: Vec<serde_json::Value>,
    pub bookmarks: Vec<serde_json::Value>,
    pub history: Vec<serde_json::Value>,
    pub downloads: Vec<serde_json::Value>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WebBrowserDownload {
    pub url: String,
    pub path: String,
    pub filename: String,
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BrowserDiskFile {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified_at: u64,
}

#[derive(Serialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WebBrowserStateEvent {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search_engine_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub desktop_mode: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WebBrowserDiagEvent {
    pub event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<String>,
    pub data: serde_json::Value,
}

#[cfg(desktop)]
fn emit_browser_diag<R: tauri::Runtime>(
    app: &AppHandle<R>,
    event: &str,
    level: Option<&str>,
    data: serde_json::Value,
) {
    eprintln!("[web-browser] {} {}", event, data);
    let _ = app.emit(
        "web-browser-diag",
        WebBrowserDiagEvent {
            event: event.to_string(),
            level: level.map(str::to_string),
            data,
        },
    );
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WebBrowserStatus {
    pub state: String,
    pub filename: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub book_hash: Option<String>,
}

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WebBrowserResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_book_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<WebBrowserPage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<WebBrowserImage>,
}

pub const SENTINEL_HOST: &str = "readest-browser.invalid";

#[derive(Debug, PartialEq)]
pub enum SentinelAction {
    Open(String),
    Close,
    Capture,
    Image(WebBrowserImage),
    OpenExternal(String),
    OpenSettings,
    StateEvent(WebBrowserStateEvent),
    NavGo(String),
    NavBack,
    NavForward,
    NavReload,
    NavStop,
    FindQuery { query: String, backward: bool },
    ChromeExpand,
    ChromeCollapse,
    DownloadConfirm { id: String, filename: String },
    DownloadCancel(String),
    DownloadAction { id: String, action: String },
    CredentialPrompt {
        origin: String,
        username: String,
        password: String,
    },
    CredentialSave {
        origin: String,
        username: String,
        password: String,
    },
}

/// Accept `about:blank` / empty string (opens the built-in blank start page)
/// or any http(s) URL accepted by `parse_browsable_url`.
pub fn parse_browser_entry_url(input: &str) -> Result<Url, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("about:blank") {
        return Url::parse("about:blank").map_err(|_| "Invalid URL".to_string());
    }
    parse_browsable_url(trimmed)
}

/// Accept only http(s). A bare host ("calibre.example.com") gets `https://`.
pub fn parse_browsable_url(input: &str) -> Result<Url, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Invalid URL".into());
    }
    let has_scheme = trimmed
        .split_once(':')
        .map(|(scheme, _)| {
            !scheme.is_empty()
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '-' || c == '.')
                && scheme
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_ascii_alphabetic())
        })
        .unwrap_or(false);
    let candidate = if has_scheme {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let url = Url::parse(&candidate).map_err(|_| "Invalid URL".to_string())?;
    match url.scheme() {
        "http" | "https" if url.host_str().is_some() => Ok(url),
        _ => Err("Invalid URL".into()),
    }
}

/// Filename for an intercepted download: the server's suggested name when
/// present, else the last URL path segment (query stripped), else "download".
/// Path separators and other reserved characters become `_`.
pub fn download_filename(suggested: Option<&str>, url: &Url) -> String {
    let from_suggestion = suggested
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let from_url = url
        .path_segments()
        .and_then(|mut segs| segs.next_back().map(str::to_string))
        .filter(|s| !s.is_empty());
    let raw = from_suggestion
        .or(from_url)
        .unwrap_or_else(|| "download".into());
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

/// `dir/name`, or `dir/name (n).ext` for the first free `n`.
pub fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
        _ => (name.to_string(), String::new()),
    };
    (1..)
        .map(|n| dir.join(format!("{stem} ({n}){ext}")))
        .find(|p| !p.exists())
        .expect("unbounded counter")
}

const MAX_ARCHIVE_EXPANSION: u64 = 20;
// An item download holds a book or two; thousands of tiny ones only exhaust inodes.
const MAX_ARCHIVE_BOOKS: usize = 100;

/// Servers such as Audiobookshelf hand out a multi-file item as a plain zip
/// (`Title.zip` holding `Title.epub`, the cover, audio tracks...). Extract
/// the entries whose extension is in `exts` next to the archive, then drop
/// it. Returns an empty list, leaving the archive in place, when it is an
/// EPUB saved under a `.zip` name or holds no such entry. Entries are
/// streamed to disk, so a large audiobook archive is never held in memory.
pub fn extract_archive_books(archive: &Path, exts: &[String]) -> Result<Vec<PathBuf>, String> {
    let file = std::fs::File::open(archive).map_err(|e| e.to_string())?;
    // Books are stored or already compressed, so a real book archive barely
    // expands; past this ratio it is a zip bomb that would fill the disk.
    let mut budget = file
        .metadata()
        .map_err(|e| e.to_string())?
        .len()
        .saturating_mul(MAX_ARCHIVE_EXPANSION);
    let mut zip = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    if zip.index_for_name("META-INF/container.xml").is_some() {
        return Ok(Vec::new());
    }
    let dir = archive.parent().ok_or("Invalid path")?;
    let mut books = Vec::new();
    let mut extract = || -> Result<(), String> {
        for i in 0..zip.len() {
            let entry = zip.by_index(i).map_err(|e| e.to_string())?;
            let Some(name) = entry
                .enclosed_name()
                .and_then(|p| p.file_name().and_then(|n| n.to_str()).map(str::to_string))
            else {
                continue;
            };
            // Skip `__MACOSX/._Title.epub` resource forks and other dotfiles.
            let is_book = entry.is_file()
                && !name.starts_with('.')
                && name
                    .rsplit_once('.')
                    .is_some_and(|(_, ext)| exts.iter().any(|e| e.eq_ignore_ascii_case(ext)));
            if !is_book {
                continue;
            }
            if books.len() == MAX_ARCHIVE_BOOKS {
                return Err("Archive holds too many books".into());
            }
            let path = unique_path(dir, &name);
            books.push(path.clone());
            let mut out = std::fs::File::create(&path).map_err(|e| e.to_string())?;
            let written = std::io::copy(&mut std::io::Read::take(entry, budget + 1), &mut out)
                .map_err(|e| e.to_string())?;
            if written > budget {
                return Err("Archive expands too much to hold books".into());
            }
            budget -= written;
        }
        Ok(())
    };
    if let Err(error) = extract() {
        for path in &books {
            let _ = std::fs::remove_file(path);
        }
        return Err(error);
    }
    if !books.is_empty() {
        let _ = std::fs::remove_file(archive);
    }
    Ok(books)
}

/// The injected chrome signals "Open book", "Close", "Clip Page", or browser
/// state sync events by navigating to a sentinel host; `on_navigation` blocks
/// the request and acts instead.
pub fn sentinel_action(url: &Url) -> Option<SentinelAction> {
    if url.host_str() != Some(SENTINEL_HOST) {
        return None;
    }
    let mut segs = url.path_segments()?;
    let params: HashMap<_, _> = url.query_pairs().into_owned().collect();
    match (segs.next(), segs.next()) {
        (Some("open"), Some(hash)) if !hash.is_empty() => {
            Some(SentinelAction::Open(hash.to_string()))
        }
        (Some("close"), _) => Some(SentinelAction::Close),
        (Some("capture"), None) => Some(SentinelAction::Capture),
        (Some("image"), None) => {
            let image = WebBrowserImage {
                url: params.get("url")?.clone(),
                page_url: params.get("pageUrl")?.clone(),
            };
            image.is_valid().then_some(SentinelAction::Image(image))
        }
        (Some("open-settings"), None) => Some(SentinelAction::OpenSettings),
        (Some("chrome"), Some("expand")) => Some(SentinelAction::ChromeExpand),
        (Some("chrome"), Some("collapse")) => Some(SentinelAction::ChromeCollapse),
        (Some("nav"), Some("go")) => Some(SentinelAction::NavGo(params.get("url")?.clone())),
        (Some("nav"), Some("back")) => Some(SentinelAction::NavBack),
        (Some("nav"), Some("forward")) => Some(SentinelAction::NavForward),
        (Some("nav"), Some("reload")) => Some(SentinelAction::NavReload),
        (Some("nav"), Some("stop")) => Some(SentinelAction::NavStop),
        (Some("find"), Some("query")) => Some(SentinelAction::FindQuery {
            query: params.get("q").cloned().unwrap_or_default(),
            backward: params.get("back").map(|v| v == "1").unwrap_or(false),
        }),
        (Some("download"), Some("confirm")) => Some(SentinelAction::DownloadConfirm {
            id: params.get("id")?.clone(),
            filename: params.get("filename").cloned().unwrap_or_default(),
        }),
        (Some("download"), Some("cancel")) => {
            Some(SentinelAction::DownloadCancel(params.get("id")?.clone()))
        }
        (Some("download"), Some("action")) => Some(SentinelAction::DownloadAction {
            id: params.get("id")?.clone(),
            action: params.get("action")?.clone(),
        }),
        (Some("credential"), Some("prompt")) => Some(SentinelAction::CredentialPrompt {
            origin: params.get("origin")?.clone(),
            username: params.get("u")?.clone(),
            password: params.get("p")?.clone(),
        }),
        (Some("credential"), Some("save")) => Some(SentinelAction::CredentialSave {
            origin: params.get("origin")?.clone(),
            username: params.get("u")?.clone(),
            password: params.get("p")?.clone(),
        }),
        (Some("external"), None) => {
            let target = params.get("url")?.clone();
            parse_browsable_url(&target)
                .ok()
                .map(|parsed| SentinelAction::OpenExternal(parsed.to_string()))
        }
        (Some("state"), Some(kind)) => match kind {
            "bookmark-add" => {
                let target = params.get("url")?.clone();
                if parse_browsable_url(&target).is_err() {
                    return None;
                }
                Some(SentinelAction::StateEvent(WebBrowserStateEvent {
                    kind: "bookmark-add".into(),
                    url: Some(target),
                    title: params.get("title").cloned(),
                    ..Default::default()
                }))
            }
            "bookmark-remove" => {
                let target = params.get("url")?.clone();
                Some(SentinelAction::StateEvent(WebBrowserStateEvent {
                    kind: "bookmark-remove".into(),
                    url: Some(target),
                    ..Default::default()
                }))
            }
            "history-visit" => {
                let target = params.get("url")?.clone();
                if parse_browsable_url(&target).is_err() {
                    return None;
                }
                Some(SentinelAction::StateEvent(WebBrowserStateEvent {
                    kind: "history-visit".into(),
                    url: Some(target),
                    title: params.get("title").cloned(),
                    ..Default::default()
                }))
            }
            "history-clear" => Some(SentinelAction::StateEvent(WebBrowserStateEvent {
                kind: "history-clear".into(),
                ..Default::default()
            })),
            "search-engine" => {
                let id = params.get("id")?.clone();
                Some(SentinelAction::StateEvent(WebBrowserStateEvent {
                    kind: "search-engine-change".into(),
                    search_engine_id: Some(id),
                    ..Default::default()
                }))
            }
            _ => None,
        },
        _ => None,
    }
}

/// JS snippet that pushes an import status into the independent browser chrome.
pub fn status_eval(status: &WebBrowserStatus) -> String {
    let json = serde_json::to_string(status).unwrap_or_else(|_| "{}".into());
    format!(
        "if(window.__readestChrome)window.__readestChrome.setStatus({json});else if(window.__readestBrowser)window.__readestBrowser.setStatus({json});"
    )
}

#[cfg(desktop)]
const CHROME_JS: &str = include_str!("web_browser_chrome.js");

/// Wraps the chrome script with the JSON-encoded options so translated
/// labels and theme colours cannot break out of the string context.
#[cfg(desktop)]
pub fn chrome_script(options: &WebBrowserOptions) -> String {
    CHROME_JS.replace(
        "__READEST_BROWSER_OPTIONS__",
        &browser_options_json(options),
    )
}

fn autofill_script_from(enabled: bool, credentials: &[serde_json::Value]) -> String {
    let cfg = serde_json::json!({
        "enabled": enabled,
        "credentials": credentials,
    })
    .to_string();
    AUTOFILL_JS.replace("__READEST_AUTOFILL_CONFIG__", &cfg)
}

fn autofill_script(options: &WebBrowserOptions) -> String {
    autofill_script_from(
        options.autofill_passwords.unwrap_or(true),
        &options.credentials,
    )
}

#[cfg(desktop)]
fn autofill_sync_eval(enabled: bool, credentials: &[serde_json::Value]) -> String {
    let cfg = serde_json::json!({
        "enabled": enabled,
        "credentials": credentials,
    })
    .to_string();
    let install = AUTOFILL_JS.replace("__READEST_AUTOFILL_CONFIG__", &cfg);
    format!(
        "if(window.__readestAutofill&&typeof window.__readestAutofill.updateConfig==='function'){{window.__readestAutofill.updateConfig({cfg});}}else{{{install}}}"
    )
}

#[cfg(desktop)]
fn normalize_credential_origin(raw: &str) -> Option<String> {
    let parsed = parse_browsable_url(raw).ok()?;
    Some(parsed.origin().ascii_serialization().to_ascii_lowercase())
}

#[cfg(desktop)]
fn upsert_live_credential(
    creds: &mut Vec<serde_json::Value>,
    origin: &str,
    username: &str,
    password: &str,
) {
    let Some(clean_origin) = normalize_credential_origin(origin) else {
        return;
    };
    let clean_user = username.trim();
    if clean_user.is_empty() || password.is_empty() {
        return;
    }
    creds.retain(|item| {
        let same_origin = item
            .get("origin")
            .and_then(|v| v.as_str())
            .and_then(normalize_credential_origin)
            .is_some_and(|o| o == clean_origin);
        let same_user = item
            .get("username")
            .and_then(|v| v.as_str())
            .is_some_and(|u| u == clean_user);
        !(same_origin && same_user)
    });
    creds.insert(
        0,
        serde_json::json!({
            "origin": clean_origin,
            "username": clean_user,
            "password": password,
        }),
    );
}

#[cfg(desktop)]
fn dispatch_credential_prompt<R: tauri::Runtime>(
    app: &AppHandle<R>,
    chrome_label: &str,
    origin: &str,
    username: &str,
    password: &str,
) {
    let Some(clean_origin) = normalize_credential_origin(origin) else {
        return;
    };
    let clean_user = username.trim();
    if clean_user.is_empty() || password.is_empty() {
        return;
    }
    emit_browser_diag(
        app,
        "credential-prompt",
        Some("info"),
        serde_json::json!({ "origin": clean_origin, "username": clean_user }),
    );
    if let Some(chrome) = app.get_webview(chrome_label) {
        let payload = serde_json::json!({
            "origin": clean_origin,
            "username": clean_user,
            "password": password,
        });
        let js = format!(
            "window.__readestChrome && window.__readestChrome.showSavePasswordPrompt({});",
            payload
        );
        let _ = chrome.eval(&js);
    }
}

#[cfg(desktop)]
fn content_init_script(options: &WebBrowserOptions) -> String {
    let link_rewriter = r#"(function(){if(window.top!==window)return;document.addEventListener('click',function(e){var n=e.target;while(n&&n!==document){if(n.tagName==='A'&&n.href){var t=(n.getAttribute('target')||'').toLowerCase();if(t&&t!=='_self'&&t!=='_top'&&t!=='_parent'){n.setAttribute('target','_self');}break;}n=n.parentNode;}},true);})();"#;
    if options.select_image == Some(true) {
        format!("{link_rewriter}\n{}", image_selection_script(options))
    } else {
        link_rewriter.to_string()
    }
}

fn browser_options_json(options: &WebBrowserOptions) -> String {
    serde_json::json!({
        "background": options.background,
        "foreground": options.foreground,
        "isEink": options.is_eink.unwrap_or(false),
        "selectImage": options.select_image.unwrap_or(false),
        "direction": options.direction.as_deref().unwrap_or("ltr"),
        "labels": options.labels,
        "homePage": options.home_page.as_deref().unwrap_or(""),
        "searchEngineId": options.search_engine_id.as_deref().unwrap_or("bing"),
        "customSearchUrl": options.custom_search_url.as_deref().unwrap_or(""),
        "searchEngines": options.search_engines,
        "bookmarks": options.bookmarks,
        "history": options.history,
        "downloads": options.downloads,
    })
    .to_string()
}

fn image_selection_script(options: &WebBrowserOptions) -> String {
    IMAGE_SELECTION_JS.replace(
        "__READEST_BROWSER_OPTIONS__",
        &browser_options_json(options),
    )
}

#[cfg(desktop)]
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
#[cfg(target_os = "windows")]
use tauri::webview::ScrollBarStyle;
#[cfg(desktop)]
use tauri::{
    webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder},
    window::WindowBuilder,
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WindowEvent,
};
#[cfg(desktop)]
use tauri_plugin_opener::OpenerExt;

#[cfg(desktop)]
fn next_label() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    format!("browser-{}", COUNTER.fetch_add(1, Ordering::Relaxed))
}

#[cfg(desktop)]
fn is_browser_label(label: &str) -> bool {
    label.starts_with("browser-")
}

/// Key under which every browser window's geometry is saved in
/// `.window-state.json`, for `tauri_plugin_window_state::Builder::map_label`
/// (see `lib.rs`).
///
/// Each open gets a fresh `browser-N` label (`next_label`), so without the
/// mapping the window-state plugin files every window under its own key and
/// never finds a saved state to restore: the window came back at the builder's
/// defaults every time. Pooled under one key, it reopens at the size, position
/// and maximized state it was last closed with. Other windows keep their own
/// label and are unaffected.
#[cfg(desktop)]
pub(crate) fn window_state_label(label: &str) -> &str {
    if is_browser_label(label) {
        "browser"
    } else if label == "reader" || label.starts_with("reader-") {
        "reader"
    } else {
        label
    }
}

/// Open `url` in a new top-level browser window. Resolves when the window
/// closes; `open_book_hash` is set when the user pressed [Open] on an
/// imported book. Downloads are emitted as `web-browser-download` events
/// (see `WebBrowserDownload`).
#[cfg(desktop)]
const CHROME_BAR_HEIGHT: f64 = 48.0;

#[cfg(desktop)]
fn sync_chrome_bounds<R: tauri::Runtime>(
    window: &tauri::Window<R>,
    chrome_label: &str,
    content_label: &str,
    expanded: bool,
) {
    let scale = window.scale_factor().unwrap_or(1.0);
    let Ok(inner) = window.inner_size() else {
        return;
    };
    let logical = inner.to_logical::<f64>(scale);
    let w = logical.width.max(1.0);
    let h = logical.height.max(CHROME_BAR_HEIGHT + 1.0);
    if let Some(content) = window.get_webview(content_label) {
        let _ = content.set_position(LogicalPosition::new(0.0, CHROME_BAR_HEIGHT));
        let _ = content.set_size(LogicalSize::new(w, (h - CHROME_BAR_HEIGHT).max(1.0)));
    }
    if let Some(chrome) = window.get_webview(chrome_label) {
        let _ = chrome.set_position(LogicalPosition::new(0.0, 0.0));
        let _ = chrome.set_size(LogicalSize::new(
            w,
            if expanded { h } else { CHROME_BAR_HEIGHT },
        ));
    }
}

#[cfg(desktop)]
fn push_page_state_to_chrome<R: tauri::Runtime>(
    app: &AppHandle<R>,
    chrome_label: &str,
    url: Option<&str>,
    title: Option<&str>,
    loading: Option<bool>,
) {
    let Some(chrome) = app.get_webview(chrome_label) else {
        return;
    };
    let payload = serde_json::json!({
        "url": url,
        "title": title,
        "loading": loading,
    });
    let js = format!(
        "window.__readestChrome && window.__readestChrome.setPageState({});",
        payload
    );
    let _ = chrome.eval(&js);
}

#[cfg(desktop)]
#[tauri::command]
pub async fn open_web_browser<R: tauri::Runtime>(
    app: AppHandle<R>,
    url: String,
    options: Option<WebBrowserOptions>,
) -> Result<WebBrowserResult, String> {
    let parsed = parse_browser_entry_url(&url)?;
    let initial_url_str = parsed.to_string();
    let initial_is_blank = initial_url_str == "about:blank";
    let options = options.unwrap_or_default();
    let label = next_label();
    let chrome_label = format!("{label}-chrome");
    let content_label = format!("{label}-content");
    let download_dir = resolve_download_dir(&app, options.download_dir.as_deref())?;
    std::fs::create_dir_all(&download_dir).map_err(|e| e.to_string())?;
    emit_browser_diag(
        &app,
        "desktop-open",
        Some("info"),
        serde_json::json!({
            "label": label,
            "url": initial_url_str,
            "isBlank": initial_is_blank,
            "downloadDir": download_dir.to_string_lossy(),
            "mode": "multi-webview",
        }),
    );

    let (close_tx, close_rx) = tokio::sync::oneshot::channel::<WebBrowserResult>();
    let close_tx = Arc::new(Mutex::new(Some(close_tx)));
    let result = Arc::new(Mutex::new(WebBrowserResult::default()));
    let chrome_expanded = Arc::new(AtomicBool::new(false));
    let autofill_enabled = options.autofill_passwords.unwrap_or(true);
    let live_credentials = Arc::new(Mutex::new(options.credentials.clone()));

    let title = parsed
        .host_str()
        .map(str::to_string)
        .unwrap_or_else(|| {
            options
                .labels
                .get("startPageTitle")
                .cloned()
                .unwrap_or_else(|| "Readest".to_string())
        });

    let init_w = 1100.0;
    let init_h = 800.0;
    let window = WindowBuilder::new(&app, &label)
        .title(&title)
        .inner_size(init_w, init_h)
        .min_inner_size(480.0, 360.0)
        .center()
        .decorations(true)
        .build()
        .map_err(|e| e.to_string())?;

    let scale = window.scale_factor().unwrap_or(1.0);
    let actual_logical = window
        .inner_size()
        .map(|s| s.to_logical::<f64>(scale))
        .unwrap_or(LogicalSize::new(init_w, init_h));
    let w = actual_logical.width.max(1.0);
    let h = actual_logical.height.max(CHROME_BAR_HEIGHT + 1.0);

    // 1. Content child webview (below the 48px chrome bar)
    let select_image = options.select_image.unwrap_or(false);
    let content_nav_app = app.clone();
    let content_nav_win = label.clone();
    let content_nav_result = result.clone();
    let content_nav_chrome = chrome_label.clone();
    let content_pl_app = app.clone();
    let content_pl_chrome = chrome_label.clone();
    let content_pl_creds = live_credentials.clone();
    let content_nw_app = app.clone();
    let content_nw_content = content_label.clone();
    let content_nw_chrome = chrome_label.clone();
    let content_title_app = app.clone();
    let content_title_win = label.clone();
    let content_title_chrome = chrome_label.clone();
    let content_dl_app = app.clone();
    let content_dl_dir = download_dir.clone();
    let content_dl_chrome = chrome_label.clone();
    let content_dl_content = content_label.clone();

    let mut content_builder = WebviewBuilder::new(&content_label, WebviewUrl::External(parsed))
        .initialization_script(content_init_script(&options))
        .initialization_script_for_all_frames(autofill_script(&options))
        .on_page_load(move |wv, payload| {
            let loaded_url = payload.url().to_string();
            match payload.event() {
                PageLoadEvent::Started => {
                    emit_browser_diag(
                        &content_pl_app,
                        "page-load-started",
                        Some("debug"),
                        serde_json::json!({ "url": loaded_url }),
                    );
                    push_page_state_to_chrome(
                        &content_pl_app,
                        &content_pl_chrome,
                        Some(&loaded_url),
                        None,
                        Some(true),
                    );
                }
                PageLoadEvent::Finished => {
                    emit_browser_diag(
                        &content_pl_app,
                        "page-load-finished",
                        Some("info"),
                        serde_json::json!({ "url": loaded_url }),
                    );
                    push_page_state_to_chrome(
                        &content_pl_app,
                        &content_pl_chrome,
                        Some(&loaded_url),
                        None,
                        Some(false),
                    );
                    if matches!(payload.url().scheme(), "http" | "https")
                        && payload.url().host_str() != Some(SENTINEL_HOST)
                    {
                        let creds_snapshot = content_pl_creds
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .clone();
                        let _ = wv.eval(&autofill_sync_eval(autofill_enabled, &creds_snapshot));
                        let page_title = wv
                            .window()
                            .title()
                            .ok()
                            .filter(|t| !t.trim().is_empty())
                            .or_else(|| payload.url().host_str().map(str::to_string))
                            .unwrap_or_else(|| loaded_url.clone());
                        let _ = content_pl_app.emit(
                            "web-browser-state",
                            WebBrowserStateEvent {
                                kind: "history-visit".into(),
                                url: Some(loaded_url),
                                title: Some(page_title),
                                ..Default::default()
                            },
                        );
                    }
                }
            }
        })
        .on_navigation(move |url| {
            if let Some(action) = sentinel_action(url) {
                match action {
                    SentinelAction::Image(image) => {
                        if select_image {
                            content_nav_result
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .image = Some(image);
                            if let Some(win) = content_nav_app.get_window(&content_nav_win) {
                                tauri::async_runtime::spawn(async move {
                                    let _ = win.close();
                                });
                            }
                        }
                    }
                    SentinelAction::CredentialPrompt {
                        origin,
                        username,
                        password,
                    } => {
                        dispatch_credential_prompt(
                            &content_nav_app,
                            &content_nav_chrome,
                            &origin,
                            &username,
                            &password,
                        );
                    }
                    _ => {}
                }
                return false;
            }
            if url.host_str() == Some(SENTINEL_HOST) {
                return false;
            }
            match url.scheme() {
                "http" | "https" | "about" | "blob" | "data" => {
                    emit_browser_diag(
                        &content_nav_app,
                        "nav-allow",
                        Some("debug"),
                        serde_json::json!({ "url": url.as_str(), "scheme": url.scheme() }),
                    );
                    push_page_state_to_chrome(
                        &content_nav_app,
                        &content_nav_chrome,
                        Some(url.as_str()),
                        None,
                        Some(true),
                    );
                    true
                }
                _ => {
                    emit_browser_diag(
                        &content_nav_app,
                        "nav-external-scheme",
                        Some("info"),
                        serde_json::json!({ "url": url.as_str(), "scheme": url.scheme() }),
                    );
                    let _ = content_nav_app
                        .opener()
                        .open_url(url.to_string(), None::<&str>);
                    false
                }
            }
        })
        .on_new_window(move |url, _features| {
            if let Some(action) = sentinel_action(&url) {
                if let SentinelAction::CredentialPrompt {
                    origin,
                    username,
                    password,
                } = action
                {
                    dispatch_credential_prompt(
                        &content_nw_app,
                        &content_nw_chrome,
                        &origin,
                        &username,
                        &password,
                    );
                }
                return NewWindowResponse::Deny;
            }
            if url.host_str() == Some(SENTINEL_HOST) {
                return NewWindowResponse::Deny;
            }
            let url_str = url.to_string();
            let is_http = matches!(url.scheme(), "http" | "https");
            emit_browser_diag(
                &content_nw_app,
                "new-window-requested",
                Some("info"),
                serde_json::json!({ "url": url_str, "isHttp": is_http }),
            );
            if is_http {
                if let Some(wv) = content_nw_app.get_webview(&content_nw_content) {
                    let diag_app = content_nw_app.clone();
                    let target_str = url.to_string();
                    tauri::async_runtime::spawn(async move {
                        if let Err(err) = wv.navigate(url) {
                            let eval_js = format!(
                                "window.location.href = {};",
                                serde_json::to_string(&target_str)
                                    .unwrap_or_else(|_| "\"\"".into())
                            );
                            let eval_res = wv.eval(&eval_js);
                            emit_browser_diag(
                                &diag_app,
                                "new-window-navigate-fallback",
                                Some("warn"),
                                serde_json::json!({
                                    "url": target_str,
                                    "navigateErr": err.to_string(),
                                    "evalOk": eval_res.is_ok(),
                                }),
                            );
                        }
                    });
                }
            }
            NewWindowResponse::Deny
        })
        .on_document_title_changed(move |_wv, new_title| {
            if !new_title.trim().is_empty() {
                if let Some(win) = content_title_app.get_window(&content_title_win) {
                    let _ = win.set_title(&new_title);
                }
                push_page_state_to_chrome(
                    &content_title_app,
                    &content_title_chrome,
                    None,
                    Some(&new_title),
                    None,
                );
            }
        })
        .on_download(move |_wv, event| match event {
            DownloadEvent::Requested { url, destination } => {
                if select_image {
                    return false;
                }
                let suggested = destination
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(str::to_string);
                let name = download_filename(suggested.as_deref(), &url);
                let app_for_dl = content_dl_app.clone();
                let dir_for_dl = content_dl_dir.clone();
                let chrome_for_dl = content_dl_chrome.clone();
                let content_for_dl = content_dl_content.clone();
                let url_for_cookies = url.clone();
                let url_str = url.to_string();
                emit_browser_diag(
                    &content_dl_app,
                    "download-confirm-prompt",
                    Some("info"),
                    serde_json::json!({ "url": url_str, "filename": name }),
                );
                // NEVER call `cookies_for_url` synchronously inside `on_download`:
                // on WebView2 it deadlocks the UI thread waiting for a COM callback.
                tauri::async_runtime::spawn(async move {
                    let cookie_app = app_for_dl.clone();
                    let cookie_header = tauri::async_runtime::spawn_blocking(move || {
                        cookie_app
                            .get_webview(&content_for_dl)
                            .and_then(|wv| wv.cookies_for_url(url_for_cookies).ok())
                            .map(|list| {
                                list.into_iter()
                                    .map(|c| format!("{}={}", c.name(), c.value()))
                                    .collect::<Vec<_>>()
                                    .join("; ")
                            })
                    })
                    .await
                    .ok()
                    .flatten();

                    let size = crate::browser_downloads::probe_download_size(
                        &url_str,
                        cookie_header.as_deref(),
                    )
                    .await;
                    let mgr = app_for_dl
                        .state::<crate::browser_downloads::BrowserDownloadManager>();
                    let pending = mgr.register_pending(
                        url_str.clone(),
                        name,
                        dir_for_dl.clone(),
                        size,
                        cookie_header,
                    );
                    if let Some(chrome) = app_for_dl.get_webview(&chrome_for_dl) {
                        let payload = serde_json::json!({
                            "id": pending.id,
                            "filename": pending.filename,
                            "size": pending.total_bytes,
                            "downloadDir": dir_for_dl.to_string_lossy(),
                            "url": url_str,
                        });
                        let js = format!(
                            "window.__readestChrome && window.__readestChrome.showDownloadConfirm({});",
                            payload
                        );
                        let _ = chrome.eval(&js);
                    }
                });
                // Always return false so WebView2 never auto-downloads without confirmation.
                false
            }
            _ => false,
        });

    #[cfg(target_os = "windows")]
    {
        content_builder = content_builder.scroll_bar_style(ScrollBarStyle::FluentOverlay);
    }

    window
        .add_child(
            content_builder,
            LogicalPosition::new(0.0, CHROME_BAR_HEIGHT),
            LogicalSize::new(w, (h - CHROME_BAR_HEIGHT).max(1.0)),
        )
        .map_err(|e| e.to_string())?;

    // 2. Independent top Chrome child webview (ALWAYS visible, never reloads)
    let mut chrome_options = options.clone();
    chrome_options
        .labels
        .insert("__initialUrl".into(), initial_url_str.clone());
    let chrome_js = chrome_script(&chrome_options).replace(
        "OPTIONS.initialUrl",
        &serde_json::to_string(&initial_url_str).unwrap_or_else(|_| "\"about:blank\"".into()),
    );
    let chrome_js_fallback = chrome_js.clone();
    let chrome_js_timer = chrome_js.clone();

    let chrome_nav_app = app.clone();
    let chrome_nav_win = label.clone();
    let chrome_nav_chrome = chrome_label.clone();
    let chrome_nav_content = content_label.clone();
    let chrome_nav_result = result.clone();
    let chrome_nav_expanded = chrome_expanded.clone();
    let chrome_nav_creds = live_credentials.clone();
    let chrome_pl_app = app.clone();

    let chrome_url = Url::parse(
        "data:text/html;charset=utf-8,<!doctype%20html><html><head><meta%20charset=utf-8></head><body%20style='margin:0;background:transparent'></body></html>",
    )
    .map_err(|e| e.to_string())?;

    let mut chrome_builder = WebviewBuilder::new(&chrome_label, WebviewUrl::External(chrome_url))
        .transparent(true)
        .initialization_script(chrome_js)
        .on_page_load(move |wv, payload| {
            if let PageLoadEvent::Finished = payload.event() {
                let res = wv.eval(&chrome_js_fallback);
                emit_browser_diag(
                    &chrome_pl_app,
                    "chrome-webview-ready",
                    Some("info"),
                    serde_json::json!({ "ok": res.is_ok() }),
                );
            }
        })
        .on_navigation(move |url| {
            let Some(action) = sentinel_action(url) else {
                return url.scheme() == "data" || url.scheme() == "about";
            };
            match action {
                SentinelAction::ChromeExpand => {
                    chrome_nav_expanded.store(true, Ordering::SeqCst);
                    if let Some(win) = chrome_nav_app.get_window(&chrome_nav_win) {
                        sync_chrome_bounds(&win, &chrome_nav_chrome, &chrome_nav_content, true);
                    }
                }
                SentinelAction::ChromeCollapse => {
                    chrome_nav_expanded.store(false, Ordering::SeqCst);
                    if let Some(win) = chrome_nav_app.get_window(&chrome_nav_win) {
                        sync_chrome_bounds(&win, &chrome_nav_chrome, &chrome_nav_content, false);
                    }
                }
                SentinelAction::NavGo(target) => {
                    if let Ok(parsed_target) = parse_browser_entry_url(&target) {
                        if let Some(content) = chrome_nav_app.get_webview(&chrome_nav_content) {
                            let _ = content.navigate(parsed_target);
                        }
                    }
                }
                SentinelAction::NavBack => {
                    if let Some(content) = chrome_nav_app.get_webview(&chrome_nav_content) {
                        let _ = content.eval("history.back();");
                    }
                }
                SentinelAction::NavForward => {
                    if let Some(content) = chrome_nav_app.get_webview(&chrome_nav_content) {
                        let _ = content.eval("history.forward();");
                    }
                }
                SentinelAction::NavReload => {
                    if let Some(content) = chrome_nav_app.get_webview(&chrome_nav_content) {
                        let _ = content.eval("location.reload();");
                    }
                }
                SentinelAction::NavStop => {
                    if let Some(content) = chrome_nav_app.get_webview(&chrome_nav_content) {
                        let _ = content.eval("window.stop();");
                    }
                }
                SentinelAction::FindQuery { query, backward } => {
                    if let Some(content) = chrome_nav_app.get_webview(&chrome_nav_content) {
                        let q_json =
                            serde_json::to_string(&query).unwrap_or_else(|_| "\"\"".into());
                        let _ = content.eval(&format!(
                            "window.find && window.find({q_json}, false, {backward}, true);"
                        ));
                    }
                }
                SentinelAction::DownloadConfirm { id, filename } => {
                    let mgr = chrome_nav_app
                        .state::<crate::browser_downloads::BrowserDownloadManager>();
                    let _ = mgr.confirm_pending(
                        &chrome_nav_app,
                        &id,
                        (!filename.trim().is_empty()).then_some(filename.as_str()),
                    );
                }
                SentinelAction::DownloadCancel(id) => {
                    let mgr = chrome_nav_app
                        .state::<crate::browser_downloads::BrowserDownloadManager>();
                    mgr.cancel_pending(&id);
                }
                SentinelAction::DownloadAction { id, action } => {
                    let mgr = chrome_nav_app
                        .state::<crate::browser_downloads::BrowserDownloadManager>();
                    let _ = mgr.control(&chrome_nav_app, &id, &action);
                }
                SentinelAction::CredentialSave {
                    origin,
                    username,
                    password,
                } => {
                    let clean_origin =
                        normalize_credential_origin(&origin).unwrap_or_else(|| origin.clone());
                    let creds_snapshot = {
                        let mut guard = chrome_nav_creds
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        upsert_live_credential(&mut guard, &clean_origin, &username, &password);
                        guard.clone()
                    };
                    emit_browser_diag(
                        &chrome_nav_app,
                        "credential-save",
                        Some("info"),
                        serde_json::json!({ "origin": clean_origin, "username": username }),
                    );
                    let _ = chrome_nav_app.emit(
                        "web-browser-state",
                        WebBrowserStateEvent {
                            kind: "credential-save".into(),
                            url: Some(clean_origin),
                            title: None,
                            search_engine_id: None,
                            desktop_mode: None,
                            username: Some(username),
                            password: Some(password),
                        },
                    );
                    if let Some(content) = chrome_nav_app.get_webview(&chrome_nav_content) {
                        let _ = content.eval(&autofill_sync_eval(autofill_enabled, &creds_snapshot));
                    }
                }
                SentinelAction::CredentialPrompt { .. } => {}
                SentinelAction::OpenExternal(target) => {
                    let _ = chrome_nav_app.opener().open_url(target, None::<&str>);
                }
                SentinelAction::StateEvent(event) => {
                    let _ = chrome_nav_app.emit("web-browser-state", event);
                }
                SentinelAction::OpenSettings => {
                    let _ = chrome_nav_app.emit(
                        "web-browser-state",
                        WebBrowserStateEvent {
                            kind: "open-settings".into(),
                            ..Default::default()
                        },
                    );
                    if let Some(win) = chrome_nav_app.get_window(&chrome_nav_win) {
                        tauri::async_runtime::spawn(async move {
                            let _ = win.close();
                        });
                    }
                }
                SentinelAction::Capture => {
                    if !select_image {
                        if let (Some(content), Some(win)) = (
                            chrome_nav_app.get_webview(&chrome_nav_content),
                            chrome_nav_app.get_window(&chrome_nav_win),
                        ) {
                            let chrome_for_fail = chrome_nav_app.get_webview(&chrome_nav_chrome);
                            capture_browser_page(content, win, chrome_for_fail, chrome_nav_result.clone());
                        }
                    }
                }
                SentinelAction::Open(hash) => {
                    chrome_nav_result
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .open_book_hash = Some(hash);
                    if let Some(win) = chrome_nav_app.get_window(&chrome_nav_win) {
                        tauri::async_runtime::spawn(async move {
                            let _ = win.close();
                        });
                    }
                }
                SentinelAction::Close => {
                    if let Some(win) = chrome_nav_app.get_window(&chrome_nav_win) {
                        tauri::async_runtime::spawn(async move {
                            let _ = win.close();
                        });
                    }
                }
                SentinelAction::Image(_) => {}
            }
            false
        });

    #[cfg(target_os = "windows")]
    {
        chrome_builder = chrome_builder.scroll_bar_style(ScrollBarStyle::FluentOverlay);
    }

    let chrome_wv = match window.add_child(
        chrome_builder,
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(w, CHROME_BAR_HEIGHT),
    ) {
        Ok(wv) => wv,
        Err(e) => {
            let _ = window.close();
            return Err(e.to_string());
        }
    };

    // Guaranteed fallback in case WebView2 skips PageLoadEvent::Finished on data: URLs.
    {
        let timer_wv = chrome_wv.clone();
        let timer_app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;
            let res = timer_wv.eval(&chrome_js_timer);
            emit_browser_diag(
                &timer_app,
                "chrome-webview-timer-eval",
                Some("debug"),
                serde_json::json!({ "ok": res.is_ok() }),
            );
        });
    }

    let resize_win = window.clone();
    let resize_chrome = chrome_label.clone();
    let resize_content = content_label.clone();
    let resize_expanded = chrome_expanded.clone();
    let close_diag_app = app.clone();
    let close_diag_label = label.clone();
    let done_tx = close_tx.clone();

    window.on_window_event(move |event| match event {
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            sync_chrome_bounds(
                &resize_win,
                &resize_chrome,
                &resize_content,
                resize_expanded.load(Ordering::SeqCst),
            );
        }
        WindowEvent::Destroyed => {
            emit_browser_diag(
                &close_diag_app,
                "window-destroyed",
                Some("info"),
                serde_json::json!({ "label": close_diag_label }),
            );
            if let Some(tx) = done_tx.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let result =
                    std::mem::take(&mut *result.lock().unwrap_or_else(|e| e.into_inner()));
                let _ = tx.send(result);
            }
        }
        _ => {}
    });

    close_rx
        .await
        .map_err(|_| "Browser window closed".to_string())
}

/// Read the displayed DOM through the native evaluation callback. The remote
/// page gets no Tauri IPC permissions and the HTML never travels over a URL.
#[cfg(desktop)]
fn capture_browser_page<R: tauri::Runtime>(
    content: tauri::Webview<R>,
    window: tauri::Window<R>,
    chrome: Option<tauri::Webview<R>>,
    result: Arc<Mutex<WebBrowserResult>>,
) {
    let failed = status_eval(&WebBrowserStatus {
        state: "failed".into(),
        filename: String::new(),
        book_hash: None,
    });
    let callback_win = window.clone();
    let callback_chrome = chrome.clone();
    let callback_failed = failed.clone();
    if content
        .eval_with_callback(CAPTURE_JS, move |json| {
            if let Ok(page) = serde_json::from_str::<WebBrowserPage>(&json) {
                if parse_browsable_url(&page.url).is_ok() && !page.html.is_empty() {
                    result.lock().unwrap_or_else(|e| e.into_inner()).page = Some(page);
                    let win = callback_win.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = win.close();
                    });
                    return;
                }
            }
            if let Some(ref c) = callback_chrome {
                let _ = c.eval(&callback_failed);
            }
        })
        .is_err()
    {
        if let Some(ref c) = chrome {
            let _ = c.eval(&failed);
        }
    }
}

/// Push an import status (importing / added / failed / unsupported) into
/// every open browser window's independent chrome webview.
#[cfg(desktop)]
#[tauri::command]
pub fn set_web_browser_status<R: tauri::Runtime>(
    app: AppHandle<R>,
    status: WebBrowserStatus,
) -> Result<(), String> {
    let js = status_eval(&status);
    for (label, wv) in app.webviews() {
        if is_browser_label(&label) && label.ends_with("-chrome") {
            let _ = wv.eval(&js);
        }
    }
    Ok(())
}

/// Unpack a downloaded `.zip` that holds books (see `extract_archive_books`).
/// Only the file name of `path` is used, so this never reaches outside the
/// browser download directory.
#[tauri::command]
pub async fn extract_web_browser_archive<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: String,
    exts: Vec<String>,
    custom_dir: Option<String>,
) -> Result<Vec<String>, String> {
    let name = Path::new(&path).file_name().ok_or("Invalid path")?;
    let archive = resolve_download_dir(&app, custom_dir.as_deref())?.join(name);
    let books =
        tauri::async_runtime::spawn_blocking(move || extract_archive_books(&archive, &exts))
            .await
            .map_err(|e| e.to_string())??;
    Ok(books
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect())
}

fn default_browser_downloads_dir<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("browser-downloads"))
}

fn resolve_download_dir<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    custom_dir: Option<&str>,
) -> Result<PathBuf, String> {
    let dir = match custom_dir.map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => default_browser_downloads_dir(app)?,
    };
    let _ = std::fs::create_dir_all(&dir);
    crate::allow_dir_in_scopes(app, &dir);
    Ok(dir)
}

#[tauri::command]
pub fn get_browser_download_dir<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    custom_dir: Option<String>,
) -> Result<String, String> {
    let dir = resolve_download_dir(&app, custom_dir.as_deref())?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn list_browser_downloads<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    custom_dir: Option<String>,
) -> Result<Vec<BrowserDiskFile>, String> {
    let dir = resolve_download_dir(&app, custom_dir.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut items = Vec::new();
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return Ok(items);
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(name) = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(str::to_string)
            else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let modified_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            items.push(BrowserDiskFile {
                name,
                path: path.to_string_lossy().into_owned(),
                size: meta.len(),
                modified_at,
            });
        }
        items.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
        Ok(items)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_browser_download_file<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: String,
    custom_dir: Option<String>,
) -> Result<(), String> {
    let dir = resolve_download_dir(&app, custom_dir.as_deref())?;
    let name = Path::new(&path).file_name().ok_or("Invalid path")?;
    let target = dir.join(name);
    tauri::async_runtime::spawn_blocking(move || {
        if target.exists() {
            std::fs::remove_file(&target).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_browser_download_dir<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    custom_dir: Option<String>,
) -> Result<(), String> {
    let dir = resolve_download_dir(&app, custom_dir.as_deref())?;
    #[cfg(desktop)]
    {
        app.opener()
            .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
            .map_err(|e| e.to_string())?;
    }
    #[cfg(mobile)]
    {
        let _ = dir;
    }
    Ok(())
}

#[tauri::command]
pub async fn clear_browser_browsing_data<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    cookies: bool,
    cache: bool,
    _range: Option<String>,
) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let mut deleted_cookies = 0usize;
        if cookies {
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(all_cookies) = window.cookies() {
                    for cookie in all_cookies {
                        let domain = cookie.domain().unwrap_or_default().to_ascii_lowercase();
                        if domain.is_empty()
                            || domain == "localhost"
                            || domain == "tauri.localhost"
                            || domain.ends_with(".localhost")
                        {
                            continue;
                        }
                        if window.delete_cookie(cookie).is_ok() {
                            deleted_cookies += 1;
                        }
                    }
                }
            }
        }
        eprintln!(
            "[web-browser] clear_browsing_data desktop cookies={} deleted_cookies={} cache={}",
            cookies, deleted_cookies, cache
        );
        Ok(())
    }
    #[cfg(mobile)]
    {
        use tauri_plugin_native_bridge::{ClearBrowserDataRequest, NativeBridgeExt};
        tauri::async_runtime::spawn_blocking(move || {
            app.native_bridge()
                .clear_browser_data(ClearBrowserDataRequest { cookies, cache })
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

/// Mobile: the native-bridge plugin presents `WebBrowserController`.
/// Same JS surface as desktop: resolves when the browser closes.
#[cfg(mobile)]
#[tauri::command]
pub async fn open_web_browser(
    app: tauri::AppHandle,
    url: String,
    options: Option<WebBrowserOptions>,
) -> Result<WebBrowserResult, String> {
    use tauri_plugin_native_bridge::{NativeBridgeExt, WebBrowserRequest};

    let parsed = parse_browser_entry_url(&url)?;
    let options = options.unwrap_or_default();
    let download_dir = resolve_download_dir(&app, options.download_dir.as_deref())?;
    std::fs::create_dir_all(&download_dir).map_err(|e| e.to_string())?;
    let request = WebBrowserRequest {
        url: parsed.to_string(),
        download_dir: download_dir.to_string_lossy().into_owned(),
        capture_script: CAPTURE_JS.to_string(),
        image_selection_script: image_selection_script(&options),
        autofill_script: autofill_script(&options),
        select_image: options.select_image,
        background: options.background,
        foreground: options.foreground,
        is_eink: options.is_eink,
        labels: options.labels,
        home_page: options.home_page,
        search_engine_id: options.search_engine_id,
        custom_search_url: options.custom_search_url,
        desktop_mode: options.desktop_mode,
        search_engines: options.search_engines,
        bookmarks: options.bookmarks,
        history: options.history,
        downloads: options.downloads,
    };
    // `open_web_browser` blocks until the native browser closes, which can be
    // minutes. Run it on the blocking pool so it never parks an async worker.
    let response =
        tauri::async_runtime::spawn_blocking(move || app.native_bridge().open_web_browser(request))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
    Ok(WebBrowserResult {
        open_book_hash: response.open_book_hash,
        page: response.page,
        image: response
            .image
            .filter(|image| options.select_image == Some(true) && image.is_valid()),
    })
}

/// Must stay `async`: on iOS `invoke()` arrives through the `ipc` custom scheme,
/// which WKWebView dispatches on the MAIN thread, and a synchronous command body
/// runs inline there. `run_mobile_plugin` would then park the main thread until
/// the Swift handler replies from the main queue — a deadlock the watchdog ends
/// with `0x8badf00d`. `async` moves the body onto the async runtime instead.
#[cfg(mobile)]
#[tauri::command]
pub async fn set_web_browser_status(
    app: tauri::AppHandle,
    status: WebBrowserStatus,
) -> Result<(), String> {
    use tauri_plugin_native_bridge::{NativeBridgeExt, WebBrowserStatusRequest};
    app.native_bridge()
        .set_web_browser_status(WebBrowserStatusRequest {
            state: status.state,
            filename: status.filename,
            book_hash: status.book_hash,
        })
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sentinel_image_action_validates_both_urls() {
        let valid = Url::parse("https://readest-browser.invalid/image?url=https%3A%2F%2Fcdn.example%2Fcover.jpg%3Fx%3D1%26y%3D2&pageUrl=https%3A%2F%2Fsearch.example%2Fimages").unwrap();
        assert_eq!(
            sentinel_action(&valid),
            Some(SentinelAction::Image(WebBrowserImage {
                url: "https://cdn.example/cover.jpg?x=1&y=2".into(),
                page_url: "https://search.example/images".into(),
            })),
            "explicit image selection must preserve both URLs"
        );
        for missing in [
            "https://readest-browser.invalid/image",
            "https://readest-browser.invalid/image?url=https://example/cover.jpg",
            "https://other.example/image?url=https://example/cover.jpg&pageUrl=https://example/",
        ] {
            assert!(sentinel_action(&Url::parse(missing).unwrap()).is_none());
        }
        for value in [
            "javascript:alert(1)",
            "file:///cover.jpg",
            "data:image/png;base64,AA",
            "blob:https://example/id",
            "example.com/cover.jpg",
            "",
        ] {
            for field in ["url", "pageUrl"] {
                let mut invalid = valid.clone();
                let pairs: Vec<_> = valid
                    .query_pairs()
                    .map(|(key, current)| {
                        let value = if key == field {
                            value.to_string()
                        } else {
                            current.into_owned()
                        };
                        (key.into_owned(), value)
                    })
                    .collect();
                invalid.query_pairs_mut().clear().extend_pairs(pairs);
                assert!(
                    sentinel_action(&invalid).is_none(),
                    "must reject {field}={value}"
                );
            }
        }
    }

    #[test]
    fn parse_browsable_url_accepts_http_and_https_only() {
        assert!(parse_browsable_url("https://calibre.example.com").is_ok());
        assert!(parse_browsable_url("http://192.168.1.10:8083/").is_ok());
        assert!(parse_browsable_url("ftp://example.com").is_err());
        assert!(parse_browsable_url("javascript:alert(1)").is_err());
        assert!(parse_browsable_url("not a url").is_err());
    }

    #[test]
    fn parse_browsable_url_adds_https_when_scheme_is_missing() {
        let url = parse_browsable_url("calibre.example.com/opds").unwrap();
        assert_eq!(url.as_str(), "https://calibre.example.com/opds");
    }

    #[test]
    fn download_filename_prefers_suggested_name_and_sanitises_it() {
        let url = Url::parse("https://x.example/download/42/epub").unwrap();
        assert_eq!(
            download_filename(Some("Dune: Part/One.epub"), &url),
            "Dune_ Part_One.epub"
        );
        assert_eq!(download_filename(Some("  "), &url), "epub");
        assert_eq!(download_filename(None, &url), "epub");
    }

    #[test]
    fn download_filename_falls_back_to_last_path_segment_without_query() {
        let url = Url::parse("https://x.example/books/dune.epub?token=abc").unwrap();
        assert_eq!(download_filename(None, &url), "dune.epub");
        let root = Url::parse("https://x.example/").unwrap();
        assert_eq!(download_filename(None, &root), "download");
    }

    #[test]
    fn unique_path_appends_counter_when_file_exists() {
        let dir = std::env::temp_dir().join(format!("readest-wb-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("dune.epub"), b"x").unwrap();
        std::fs::write(dir.join("dune (1).epub"), b"x").unwrap();
        assert_eq!(unique_path(&dir, "dune.epub"), dir.join("dune (2).epub"));
        assert_eq!(unique_path(&dir, "other.epub"), dir.join("other.epub"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        use std::io::Write;
        let mut w = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        for (name, data) in entries {
            w.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            w.write_all(data).unwrap();
        }
        w.finish().unwrap();
    }

    fn book_exts() -> Vec<String> {
        vec!["epub".into(), "pdf".into()]
    }

    // Audiobookshelf serves every folder item as `<title>.zip`.
    #[test]
    fn extract_archive_books_unpacks_book_files_and_drops_the_archive() {
        let dir = std::env::temp_dir().join(format!("readest-wb-zip-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Dune.epub"), b"older download").unwrap();
        let archive = dir.join("Dune.zip");
        write_zip(
            &archive,
            &[
                ("Dune.epub", b"epub bytes"),
                ("extras/Dune Maps.PDF", b"pdf bytes"),
                ("cover.jpg", b"jpg"),
                ("desc.txt", b"description"),
                ("01 - Chapter.mp3", b"mp3"),
                ("__MACOSX/._Dune.epub", b"resource fork"),
            ],
        );

        let books = extract_archive_books(&archive, &book_exts()).unwrap();

        assert_eq!(
            books,
            vec![dir.join("Dune (1).epub"), dir.join("Dune Maps.PDF")]
        );
        assert_eq!(std::fs::read(&books[0]).unwrap(), b"epub bytes");
        assert_eq!(std::fs::read(&books[1]).unwrap(), b"pdf bytes");
        assert!(!archive.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn extract_archive_books_leaves_non_book_archives_alone() {
        let dir = std::env::temp_dir().join(format!("readest-wb-zip2-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // An EPUB saved under a .zip name is a book in its own right.
        let epub = dir.join("book.zip");
        write_zip(
            &epub,
            &[
                ("mimetype", b"application/epub+zip"),
                ("META-INF/container.xml", b"<container/>"),
                ("OEBPS/bundled.pdf", b"pdf"),
            ],
        );
        let audio = dir.join("audio.zip");
        write_zip(&audio, &[("01.mp3", b"mp3"), ("cover.jpg", b"jpg")]);

        assert!(extract_archive_books(&epub, &book_exts())
            .unwrap()
            .is_empty());
        assert!(extract_archive_books(&audio, &book_exts())
            .unwrap()
            .is_empty());
        assert!(epub.exists() && audio.exists());
        assert!(extract_archive_books(&dir.join("missing.zip"), &book_exts()).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn extract_archive_books_refuses_a_zip_bomb_and_cleans_up() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("readest-wb-zip3-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let archive = dir.join("bomb.zip");
        let mut w = zip::ZipWriter::new(std::fs::File::create(&archive).unwrap());
        let deflated = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        w.start_file("a.epub", deflated).unwrap();
        w.write_all(b"small book").unwrap();
        w.start_file("b.epub", deflated).unwrap();
        w.write_all(&vec![0u8; 8 * 1024 * 1024]).unwrap();
        w.finish().unwrap();

        assert!(extract_archive_books(&archive, &book_exts()).is_err());
        // Nothing half-extracted is left behind, and the archive is kept.
        let left: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        assert_eq!(left, vec![archive.clone()]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn extract_archive_books_refuses_an_archive_of_countless_books() {
        let dir = std::env::temp_dir().join(format!("readest-wb-zip4-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let archive = dir.join("many.zip");
        let names: Vec<String> = (0..=MAX_ARCHIVE_BOOKS)
            .map(|i| format!("{i}.epub"))
            .collect();
        let entries: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b"x"[..])).collect();
        write_zip(&archive, &entries);

        assert!(extract_archive_books(&archive, &book_exts()).is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn sentinel_action_parses_open_and_close() {
        let open = Url::parse("https://readest-browser.invalid/open/abc123").unwrap();
        assert_eq!(
            sentinel_action(&open),
            Some(SentinelAction::Open("abc123".into()))
        );
        let close = Url::parse("https://readest-browser.invalid/close").unwrap();
        assert_eq!(sentinel_action(&close), Some(SentinelAction::Close));
        let capture = Url::parse("https://readest-browser.invalid/capture").unwrap();
        assert_eq!(sentinel_action(&capture), Some(SentinelAction::Capture));
        let other_capture = Url::parse("https://calibre.example.com/capture").unwrap();
        assert_eq!(sentinel_action(&other_capture), None);
        let other = Url::parse("https://calibre.example.com/open/abc").unwrap();
        assert_eq!(sentinel_action(&other), None);
    }

    #[test]
    fn browser_result_preserves_captured_page_and_omits_absent_fields() {
        let page: WebBrowserPage = serde_json::from_str(
            r#"{"url":"https://example.com/members/chapter-2","html":"<article>日本語</article>"}"#,
        )
        .unwrap();
        let result = WebBrowserResult {
            page: Some(page),
            ..Default::default()
        };
        let json = serde_json::to_value(result).unwrap();
        assert_eq!(json["page"]["url"], "https://example.com/members/chapter-2");
        assert_eq!(json["page"]["html"], "<article>日本語</article>");
        assert!(json.get("openBookHash").is_none());
        assert_eq!(
            serde_json::to_value(WebBrowserResult::default()).unwrap(),
            serde_json::json!({})
        );
    }

    #[test]
    fn status_eval_is_a_guarded_json_call() {
        let status = WebBrowserStatus {
            state: "added".into(),
            filename: "du\"ne.epub".into(),
            book_hash: Some("h1".into()),
        };
        let js = status_eval(&status);
        assert!(js.starts_with("window.__readestBrowser && window.__readestBrowser.setStatus("));
        assert!(js.contains("\"state\":\"added\""));
        assert!(js.contains("\"filename\":\"du\\\"ne.epub\""));
        assert!(js.contains("\"bookHash\":\"h1\""));
    }

    #[cfg(desktop)]
    #[test]
    fn chrome_script_inlines_options_as_json() {
        let mut options = WebBrowserOptions::default();
        options.background = Some("#ffffff".into());
        options.labels.insert("back".into(), "Zurück".into());
        let js = chrome_script(&options);
        assert!(!js.contains("__READEST_BROWSER_OPTIONS__"));
        assert!(js.contains("})({"));
        assert!(js.contains("\"background\":\"#ffffff\""));
        assert!(js.contains("\"back\":\"Zurück\""));
        assert!(js.contains("readest-browser.invalid"));
        assert!(js.contains("__readestBrowser"));
    }

    #[cfg(desktop)]
    #[test]
    fn window_state_label_pools_every_browser_window() {
        // Every open gets a new label; all of them share one saved geometry.
        assert_eq!(window_state_label("browser-0"), "browser");
        assert_eq!(window_state_label("browser-42"), "browser");
        // Other windows keep their own state entry.
        assert_eq!(window_state_label("main"), "main");
        assert_eq!(window_state_label("updater"), "updater");
    }

    // Regression guard for #5775: a long download filename must ellipsize the
    // status text instead of clipping the [Open] button. That needs the
    // ellipsis on a shrinkable text child plus a non-shrinking Open button,
    // not `text-overflow` on the flex container, where it has no effect.
    #[cfg(desktop)]
    #[test]
    fn chrome_script_keeps_open_button_from_clipping() {
        let js = chrome_script(&WebBrowserOptions::default());
        // The filename lives in a dedicated span that ellipsizes...
        assert!(js.contains(".status-text{"));
        assert!(js.contains("text-overflow:ellipsis"));
        // ...and the Open button never shrinks away (flex:none in its rule).
        let open_rule = js
            .split(".open{")
            .nth(1)
            .and_then(|rest| rest.split('}').next())
            .expect("chrome CSS defines an .open rule");
        assert!(
            open_rule.contains("flex:none"),
            "the Open button must not shrink/clip: {open_rule}"
        );
    }

    /// Regression guard for the iOS watchdog kill (`0x8badf00d`) that fired on
    /// every finished in-app-browser download: `invoke()` on iOS is a
    /// `fetch("ipc://…")` and WKWebView runs the scheme handler on the MAIN
    /// thread, where a non-`async` `#[tauri::command]` body executes inline.
    /// `run_mobile_plugin` then parks that thread on a channel until the Swift
    /// handler answers — which it does from `DispatchQueue.main.async`, i.e.
    /// never. Any command that reaches the native bridge must be `async` so it
    /// runs on the async runtime instead.
    ///
    /// This is a source scan rather than a type-level assertion because
    /// `pnpm test:rust` builds for the host, where `#[cfg(mobile)]` commands are
    /// not compiled at all.
    #[test]
    fn commands_reaching_the_native_bridge_are_async() {
        let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut offenders = Vec::new();
        for entry in walkdir::WalkDir::new(&src_dir)
            .into_iter()
            .filter_map(Result::ok)
            .filter(|e| e.path().extension().is_some_and(|ext| ext == "rs"))
        {
            let text = std::fs::read_to_string(entry.path()).unwrap();
            // Commands never live in a test module, and this very test mentions
            // the attribute in its prose — stop at `#[cfg(test)]`.
            let text = text.split("\n#[cfg(test)]").next().unwrap();
            // Both spellings are in use here, so normalise before splitting.
            let text = text.replace("#[tauri::command]", "#[command]");
            for chunk in text.split("#[command]").skip(1) {
                // Signature is everything up to the opening brace; the body ends
                // at the first `}` in column 0 (rustfmt puts top-level items there).
                let Some(brace) = chunk.find('{') else {
                    continue;
                };
                let (signature, rest) = chunk.split_at(brace);
                let body = rest.split_once("\n}").map_or(rest, |(b, _)| b);
                if !body.contains(".native_bridge()") || signature.contains("async fn") {
                    continue;
                }
                let name = signature
                    .split("fn ")
                    .nth(1)
                    .and_then(|s| s.split(['(', '<']).next())
                    .unwrap_or("<unknown>")
                    .trim()
                    .to_string();
                offenders.push(format!("{}: {}", entry.path().display(), name));
            }
        }
        assert!(
            offenders.is_empty(),
            "these commands call into the native bridge from a synchronous \
             `#[tauri::command]`, which deadlocks the iOS main thread and gets the \
             app killed by the watchdog — make them `async fn`: {offenders:#?}"
        );
    }

    #[test]
    fn sentinel_credential_prompt_and_save_parse_query_params() {
        let prompt_url = Url::parse(
            "https://readest-browser.invalid/credential/prompt?origin=https%3A%2F%2Fzh.z101.by&u=reader%40example.com&p=s%3D%261",
        )
        .unwrap();
        assert_eq!(
            sentinel_action(&prompt_url),
            Some(SentinelAction::CredentialPrompt {
                origin: "https://zh.z101.by".into(),
                username: "reader@example.com".into(),
                password: "s=&1".into(),
            })
        );

        let save_url = Url::parse(
            "https://readest-browser.invalid/credential/save?origin=https%3A%2F%2Fzh.z101.by&u=reader%40example.com&p=s%3D%261",
        )
        .unwrap();
        assert_eq!(
            sentinel_action(&save_url),
            Some(SentinelAction::CredentialSave {
                origin: "https://zh.z101.by".into(),
                username: "reader@example.com".into(),
                password: "s=&1".into(),
            })
        );
    }

    #[cfg(desktop)]
    #[test]
    fn upsert_live_credential_normalizes_origin_and_replaces_existing() {
        let mut creds = vec![serde_json::json!({
            "origin": "https://zh.z101.by",
            "username": "alice@example.com",
            "password": "old",
        })];
        upsert_live_credential(&mut creds, "HTTPS://ZH.Z101.BY/login", "alice@example.com", "new");
        assert_eq!(creds.len(), 1);
        assert_eq!(creds[0]["origin"], "https://zh.z101.by");
        assert_eq!(creds[0]["password"], "new");
    }
}
