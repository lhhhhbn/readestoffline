package com.readest.native_bridge

import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.util.Log
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import androidx.annotation.Keep
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.tauri.annotation.InvokeArg
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import org.json.JSONArray
import org.json.JSONObject

@InvokeArg
class BrowserSearchEngineArg {
    var id: String? = null
    var name: String? = null
    var urlTemplate: String? = null
}

@InvokeArg
class BrowserBookmarkArg {
    var id: String? = null
    var title: String? = null
    var url: String? = null
}

@InvokeArg
class BrowserHistoryArg {
    var id: String? = null
    var title: String? = null
    var url: String? = null
    var visitedAt: Long? = null
}

@InvokeArg
class BrowserDownloadArg {
    var id: String? = null
    var filename: String? = null
    var path: String? = null
    var status: String? = null
    var bookHash: String? = null
}

@InvokeArg
class ClearBrowserDataArgs {
    var cookies: Boolean? = null
    var cache: Boolean? = null
}

@InvokeArg
class BrowserDownloadActionArgs {
    var id: String? = null
    var action: String? = null
}

data class BrowserDownloadTaskSnapshot(
    val id: String,
    val url: String,
    val filename: String,
    val path: String,
    val downloadDir: String,
    val totalBytes: Long?,
    val downloadedBytes: Long,
    val status: String,
    val error: String?,
    val createdAt: Long,
)

object AndroidBrowserDownloadManager {
    private const val TAG = "WebBrowserDL"
    private const val SIGNAL_RUN = 0
    private const val SIGNAL_PAUSE = 1
    private const val SIGNAL_CANCEL = 2

    private class ManagedTask(
        var snapshot: BrowserDownloadTaskSnapshot,
        val userAgent: String?,
        val cookie: String?,
        @Volatile var signal: java.util.concurrent.atomic.AtomicInteger,
    )

    private val lock = Any()
    private val tasks = LinkedHashMap<String, ManagedTask>()
    private val counter = java.util.concurrent.atomic.AtomicLong(1)

    @Volatile
    var onProgress: ((BrowserDownloadTaskSnapshot) -> Unit)? = null

    @Volatile
    var onCompleted: ((WebBrowserDownloadEvent) -> Unit)? = null

    fun listTasks(): List<BrowserDownloadTaskSnapshot> = synchronized(lock) {
        tasks.values.map { it.snapshot }.sortedByDescending { it.createdAt }
    }

    fun startTask(
        url: String,
        filename: String,
        dir: File,
        totalBytes: Long?,
        userAgent: String?,
        cookie: String?,
    ): BrowserDownloadTaskSnapshot {
        dir.mkdirs()
        val dest = reserveUniqueFile(dir, filename)
        val id = "dl-${System.currentTimeMillis()}-${counter.getAndIncrement()}"
        val snap = BrowserDownloadTaskSnapshot(
            id = id,
            url = url,
            filename = dest.name,
            path = dest.absolutePath,
            downloadDir = dir.absolutePath,
            totalBytes = totalBytes?.takeIf { it > 0L },
            downloadedBytes = 0L,
            status = "downloading",
            error = null,
            createdAt = System.currentTimeMillis(),
        )
        val managed = ManagedTask(snap, userAgent, cookie, java.util.concurrent.atomic.AtomicInteger(SIGNAL_RUN))
        synchronized(lock) { tasks[id] = managed }
        emitProgress(snap)
        spawnWorker(id, resume = false)
        return snap
    }

    fun control(id: String, action: String) {
        when (action) {
            "pause" -> {
                val snap = synchronized(lock) {
                    val m = tasks[id] ?: return
                    if (m.snapshot.status != "downloading") return
                    m.signal.set(SIGNAL_PAUSE)
                    m.snapshot = m.snapshot.copy(status = "paused")
                    m.snapshot
                }
                emitProgress(snap)
            }
            "cancel" -> {
                val snap = synchronized(lock) {
                    val m = tasks[id] ?: return
                    m.signal.set(SIGNAL_CANCEL)
                    File("${m.snapshot.path}.part").delete()
                    m.snapshot = m.snapshot.copy(status = "cancelled", error = null)
                    m.snapshot
                }
                emitProgress(snap)
            }
            "resume" -> {
                val snap = synchronized(lock) {
                    val m = tasks[id] ?: return
                    if (m.snapshot.status == "downloading" || m.snapshot.status == "completed") return
                    m.signal = java.util.concurrent.atomic.AtomicInteger(SIGNAL_RUN)
                    m.snapshot = m.snapshot.copy(status = "downloading", error = null)
                    m.snapshot
                }
                emitProgress(snap)
                spawnWorker(id, resume = true)
            }
            "retry" -> {
                val snap = synchronized(lock) {
                    val m = tasks[id] ?: return
                    m.signal.set(SIGNAL_CANCEL)
                    File("${m.snapshot.path}.part").delete()
                    m.signal = java.util.concurrent.atomic.AtomicInteger(SIGNAL_RUN)
                    m.snapshot = m.snapshot.copy(downloadedBytes = 0L, status = "downloading", error = null)
                    m.snapshot
                }
                emitProgress(snap)
                spawnWorker(id, resume = false)
            }
        }
    }

    private fun spawnWorker(id: String, resume: Boolean) {
        Thread {
            val (snap, ua, cookie, signal) = synchronized(lock) {
                val m = tasks[id] ?: return@Thread
                Quad(m.snapshot, m.userAgent, m.cookie, m.signal)
            }
            val dest = File(snap.path)
            val part = File("${snap.path}.part")
            val existingOffset = if (resume && part.exists()) part.length() else {
                part.delete()
                0L
            }
            try {
                val conn = URL(snap.url).openConnection() as HttpURLConnection
                conn.instanceFollowRedirects = true
                conn.connectTimeout = 15_000
                conn.readTimeout = 60_000
                if (!ua.isNullOrEmpty()) conn.setRequestProperty("User-Agent", ua)
                if (!cookie.isNullOrEmpty()) conn.setRequestProperty("Cookie", cookie)
                if (existingOffset > 0L) {
                    conn.setRequestProperty("Range", "bytes=$existingOffset-")
                }
                val code = conn.responseCode
                if (code !in 200..299) throw IOException("HTTP $code")
                val isPartial = code == 206
                var downloaded = if (isPartial) existingOffset else 0L
                val cl = conn.contentLengthLong
                val total = if (cl > 0L) (if (isPartial) existingOffset + cl else cl) else snap.totalBytes
                updateSnap(id) { it.copy(totalBytes = total, downloadedBytes = downloaded) }

                val out = FileOutputStream(part, isPartial)
                val buf = ByteArray(32 * 1024)
                var lastEmit = System.currentTimeMillis()
                conn.inputStream.use { input ->
                    out.use { output ->
                        while (true) {
                            val sig = signal.get()
                            if (sig == SIGNAL_PAUSE) {
                                output.flush()
                                updateSnap(id) { it.copy(downloadedBytes = downloaded, status = "paused") }
                                return@Thread
                            }
                            if (sig == SIGNAL_CANCEL) {
                                part.delete()
                                return@Thread
                            }
                            val read = input.read(buf)
                            if (read < 0) break
                            output.write(buf, 0, read)
                            downloaded += read
                            val now = System.currentTimeMillis()
                            if (now - lastEmit >= 150L) {
                                lastEmit = now
                                updateSnap(id) { it.copy(downloadedBytes = downloaded) }
                            }
                        }
                        output.flush()
                    }
                }
                if (signal.get() != SIGNAL_RUN) {
                    if (signal.get() == SIGNAL_CANCEL) part.delete()
                    return@Thread
                }
                if (dest.exists()) dest.delete()
                if (!part.renameTo(dest)) {
                    part.copyTo(dest, overwrite = true)
                    part.delete()
                }
                val doneSnap = updateSnap(id) {
                    it.copy(downloadedBytes = downloaded, totalBytes = downloaded, status = "completed", error = null)
                }
                if (doneSnap != null) {
                    onCompleted?.invoke(
                        WebBrowserDownloadEvent(doneSnap.url, doneSnap.path, doneSnap.filename, true, null, downloaded),
                    )
                }
            } catch (e: Exception) {
                Log.w(TAG, "download worker failed id=$id", e)
                if (signal.get() == SIGNAL_RUN) {
                    updateSnap(id) { it.copy(status = "failed", error = e.message ?: "Download failed") }
                }
            }
        }.start()
    }

    private data class Quad<A, B, C, D>(val a: A, val b: B, val c: C, val d: D)

    private fun updateSnap(
        id: String,
        transform: (BrowserDownloadTaskSnapshot) -> BrowserDownloadTaskSnapshot,
    ): BrowserDownloadTaskSnapshot? {
        val next = synchronized(lock) {
            val m = tasks[id] ?: return null
            m.snapshot = transform(m.snapshot)
            m.snapshot
        }
        emitProgress(next)
        return next
    }

    private fun emitProgress(snap: BrowserDownloadTaskSnapshot) {
        onProgress?.invoke(snap)
    }

    private fun reserveUniqueFile(dir: File, name: String): File {
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        var n = 0
        while (true) {
            val candidate = if (n == 0) File(dir, name) else File(dir, "$stem ($n)$ext")
            if (!candidate.exists() && !File("${candidate.absolutePath}.part").exists()) {
                return candidate
            }
            n++
        }
    }
}

/** Mirrors `WebBrowserRequest` in the plugin's models.rs. */
@InvokeArg
class WebBrowserArgs {
    var url: String? = null
    var downloadDir: String? = null
    var captureScript: String? = null
    var selectImage: Boolean? = null
    var imageSelectionScript: String? = null
    var autofillScript: String? = null
    var background: String? = null
    var foreground: String? = null
    var isEink: Boolean? = null
    var labels: Map<String, String>? = null
    var homePage: String? = null
    var searchEngineId: String? = null
    var customSearchUrl: String? = null
    var desktopMode: Boolean? = null
    var searchEngines: Array<BrowserSearchEngineArg>? = null
    var bookmarks: Array<BrowserBookmarkArg>? = null
    var history: Array<BrowserHistoryArg>? = null
    var downloads: Array<BrowserDownloadArg>? = null
}

@InvokeArg
class WebBrowserStatusArgs {
    var state: String? = null
    var filename: String? = null
    var bookHash: String? = null
}

data class WebBrowserDownloadEvent(
    val url: String,
    val path: String,
    val filename: String,
    val success: Boolean,
    val error: String?,
    val size: Long? = null,
)

data class WebBrowserStateEvent(
    val kind: String,
    val url: String? = null,
    val title: String? = null,
    val searchEngineId: String? = null,
    val desktopMode: Boolean? = null,
    val username: String? = null,
    val password: String? = null,
)

data class WebBrowserPage(val url: String, val html: String)
data class WebBrowserImage(val url: String, val pageUrl: String)

private data class EngineItem(val id: String, val name: String, val urlTemplate: String)
private data class BookmarkItem(val title: String, val url: String)
private data class HistoryItem(val title: String, val url: String)
private data class DownloadItem(val filename: String, val status: String, val bookHash: String?)

/**
 * Full-screen in-app browser (#5775 + Browser Overhaul):
 * - Top Omnibox bar with search engine switcher, editable URL/search bar,
 *   bookmark toggle, reload/stop, and overflow menu.
 * - 2 dp progress line, collapsible Find-in-Page bar, import-status banner.
 * - WebView using device default User-Agent (with toggleable Desktop Site mode).
 * - Via-inspired compact bottom navigation bar (Back, Forward, Home, Bookmarks, History, Find).
 */
class WebBrowserController(
    activity: Activity,
    private val args: WebBrowserArgs,
    private val onDownload: (WebBrowserDownloadEvent) -> Unit,
    private val onStateEvent: (WebBrowserStateEvent) -> Unit,
    private val completion: (String?, WebBrowserPage?, WebBrowserImage?) -> Unit,
) {
    companion object {
        private const val TAG = "WebBrowser"
        private const val BAR_HEIGHT_DP = 52
        private const val BOTTOM_BAR_HEIGHT_DP = 44
        private const val BANNER_HIDE_MS = 8_000L
        private const val DESKTOP_USER_AGENT =
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"

        private const val MENU_BOOKMARK_TOGGLE = 1
        private const val MENU_BOOKMARKS = 2
        private const val MENU_HISTORY = 3
        private const val MENU_DOWNLOADS = 4
        private const val MENU_FIND = 5
        private const val MENU_DESKTOP_MODE = 6
        private const val MENU_CLIP_PAGE = 7
        private const val MENU_COPY_LINK = 8
        private const val MENU_OPEN_EXTERNAL = 9
        private const val MENU_SIGN_OUT = 10
        private const val MENU_SETTINGS = 11
    }

    private val activityRef = WeakReference(activity)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val bg = parseHexColor(args.background) ?: Color.parseColor("#1f2024")
    private val fg = parseHexColor(args.foreground) ?: Color.parseColor("#f5f5f7")
    private val eink = args.isEink == true

    private var dialog: Dialog? = null
    private var webView: WebView? = null
    private var defaultUserAgent: String? = null

    private var engineChip: TextView? = null
    private var addressInput: EditText? = null
    private var starButton: TextView? = null
    private var reloadButton: ImageButton? = null
    private var menuButton: ImageButton? = null
    private var progressView: View? = null
    private var progressContainer: FrameLayout? = null
    private var findBar: LinearLayout? = null
    private var findInput: EditText? = null
    private var banner: LinearLayout? = null
    private var bannerText: TextView? = null
    private var bannerOpen: TextView? = null
    private var bottomBackBtn: TextView? = null
    private var bottomForwardBtn: TextView? = null

    private var openBookHash: String? = null
    private var loading = false
    private var finished = false
    private var capturing = false
    private var desktopMode = args.desktopMode == true
    private var activeEngineId = args.searchEngineId?.takeIf { it.isNotBlank() } ?: "bing"
    private val customSearchUrl = args.customSearchUrl ?: ""
    private val homePage = args.homePage ?: ""
    private var currentUrl: String = "about:blank"
    private var currentTitle: String = ""
    private var lastReportedHistoryUrl: String = ""
    private var lastProgressAutofillUrl: String = ""
    private val sessionCredentials = mutableListOf<JSONObject>()
    private var savePasswordDialog: AlertDialog? = null
    private var lastPromptDialogKey: String = ""

    private val engines: List<EngineItem> = buildEngines()
    private val bookmarks: MutableList<BookmarkItem> = (args.bookmarks ?: emptyArray())
        .mapNotNull { b -> b.url?.takeIf { it.isNotBlank() }?.let { BookmarkItem(b.title ?: it, it) } }
        .toMutableList()
    private val history: MutableList<HistoryItem> = (args.history ?: emptyArray())
        .mapNotNull { h -> h.url?.takeIf { it.isNotBlank() }?.let { HistoryItem(h.title ?: it, it) } }
        .toMutableList()
    private val downloads: MutableList<DownloadItem> = (args.downloads ?: emptyArray())
        .mapNotNull { d -> d.filename?.takeIf { it.isNotBlank() }?.let { DownloadItem(it, d.status ?: "", d.bookHash) } }
        .toMutableList()

    private val hideBannerRunnable = Runnable { banner?.visibility = View.GONE }

    private fun buildEngines(): List<EngineItem> {
        val fromArgs = (args.searchEngines ?: emptyArray()).mapNotNull { e ->
            val id = e.id?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val name = e.name?.takeIf { it.isNotBlank() } ?: id
            val tpl = e.urlTemplate ?: ""
            if (id == "custom" && tpl.isBlank() && customSearchUrl.isBlank()) return@mapNotNull null
            EngineItem(id, name, if (id == "custom" && customSearchUrl.isNotBlank()) customSearchUrl else tpl)
        }
        if (fromArgs.isNotEmpty()) return fromArgs
        val defaults = mutableListOf(
            EngineItem("bing", "Bing", "https://www.bing.com/search?q=%s"),
            EngineItem("baidu", "百度", "https://www.baidu.com/s?wd=%s"),
            EngineItem("google", "Google", "https://www.google.com/search?q=%s"),
            EngineItem("duckduckgo", "DuckDuckGo", "https://duckduckgo.com/?q=%s"),
        )
        if (customSearchUrl.isNotBlank()) {
            defaults.add(EngineItem("custom", label("custom", "Custom"), customSearchUrl))
        }
        return defaults
    }

    private fun activeEngine(): EngineItem =
        engines.firstOrNull { it.id == activeEngineId } ?: engines.first()

    private fun engineShortLabel(e: EngineItem): String = when (e.id) {
        "baidu" -> "百度"
        "bing" -> "Bing"
        "google" -> "G"
        "duckduckgo" -> "DDG"
        else -> e.name.take(6)
    }

    private fun label(key: String, fallback: String): String =
        args.labels?.get(key)?.takeIf { it.isNotEmpty() } ?: fallback

    private fun isHttpUrl(url: String?): Boolean =
        !url.isNullOrBlank() && (url.startsWith("http://") || url.startsWith("https://"))

    private fun resolveAddressInput(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed.equals("about:blank", ignoreCase = true)) return "about:blank"
        if (trimmed.startsWith("http://", ignoreCase = true) || trimmed.startsWith("https://", ignoreCase = true)) {
            return trimmed
        }
        val looksLikeUrl = !trimmed.contains(' ') && (
            Regex("^[a-zA-Z0-9-]+(\\.[a-zA-Z0-9-]+)+(:\\d+)?(/.*)?$").matches(trimmed) ||
                Regex("^localhost(:\\d+)?(/.*)?$", RegexOption.IGNORE_CASE).matches(trimmed) ||
                Regex("^\\d{1,3}(\\.\\d{1,3}){3}(:\\d+)?(/.*)?$").matches(trimmed)
            )
        if (looksLikeUrl) return "https://$trimmed"
        val eng = activeEngine()
        val tpl = eng.urlTemplate.ifBlank { "https://www.bing.com/search?q=%s" }
        val q = URLEncoder.encode(trimmed, "UTF-8")
        return if (tpl.contains("%s")) tpl.replace("%s", q) else "$tpl$q"
    }

    fun show() {
        val rawUrl = args.url?.trim().orEmpty()
        val startUrl = if (rawUrl.isEmpty() || rawUrl.equals("about:blank", ignoreCase = true)) {
            "about:blank"
        } else if (isHttpUrl(rawUrl)) {
            rawUrl
        } else {
            "about:blank"
        }
        val act = activityRef.get()
        if (act == null || act.isFinishing || act.isDestroyed) {
            completion(null, null, null)
            return
        }
        Log.d(TAG, "show url=$startUrl desktopMode=$desktopMode engine=$activeEngineId")
        mainHandler.post { present(act, startUrl) }
    }

    private fun present(act: Activity, urlStr: String) {
        val dlg = Dialog(act, android.R.style.Theme_Black_NoTitleBar)
        dlg.setCancelable(false)
        dlg.setCanceledOnTouchOutside(false)
        dlg.window?.also { window ->
            window.setBackgroundDrawable(ColorDrawable(bg))
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                @Suppress("DEPRECATION")
                window.statusBarColor = bg
                @Suppress("DEPRECATION")
                window.navigationBarColor = bg
            }
            val controller = WindowInsetsControllerCompat(window, window.decorView)
            controller.isAppearanceLightStatusBars = isLight(bg)
            controller.isAppearanceLightNavigationBars = isLight(bg)
        }
        dlg.setOnKeyListener { _, keyCode, event ->
            if (keyCode == KeyEvent.KEYCODE_BACK && event.action == KeyEvent.ACTION_UP) {
                if (findBar?.visibility == View.VISIBLE) {
                    closeFindBar()
                    return@setOnKeyListener true
                }
                val wv = webView
                if (wv != null && wv.canGoBack()) wv.goBack() else finish(null)
                true
            } else {
                false
            }
        }

        val root = LinearLayout(act)
        root.orientation = LinearLayout.VERTICAL
        root.setBackgroundColor(bg)
        root.fitsSystemWindows = true

        root.addView(buildTopBar(act), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(act, BAR_HEIGHT_DP)))
        root.addView(buildProgress(act), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(act, 2)))
        root.addView(buildFindBar(act), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(act, 44)))
        root.addView(buildBanner(act), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(act, 44)))

        val wv = WebView(act)
        configureWebView(act, wv)
        root.addView(wv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        webView = wv

        root.addView(buildBottomBar(act), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(act, BOTTOM_BAR_HEIGHT_DP)))

        dlg.setContentView(root)
        dialog = dlg
        dlg.show()
        navigateTo(urlStr)
    }

    private fun navigateTo(urlStr: String) {
        val wv = webView ?: return
        if (urlStr == "about:blank") {
            currentUrl = "about:blank"
            currentTitle = label("newTab", "New Tab")
            addressInput?.setText("")
            updateNavControls()
            wv.loadDataWithBaseURL("about:blank", buildStartPageHtml(), "text/html", "UTF-8", "about:blank")
        } else {
            currentUrl = urlStr
            addressInput?.setText(urlStr)
            updateNavControls()
            wv.loadUrl(urlStr)
        }
    }

    // MARK: chrome

    private fun iconButton(act: Activity, drawable: Int, description: String, sizeDp: Int = 42, onClick: () -> Unit): ImageButton {
        val button = ImageButton(act)
        button.setImageResource(drawable)
        button.imageTintList = ColorStateList.valueOf(fg)
        button.background = null
        button.contentDescription = description
        button.scaleType = android.widget.ImageView.ScaleType.CENTER
        button.layoutParams = LinearLayout.LayoutParams(dp(act, sizeDp), dp(act, sizeDp))
        button.setOnClickListener { onClick() }
        return button
    }

    private fun buildTopBar(act: Activity): View {
        val bar = LinearLayout(act)
        bar.orientation = LinearLayout.HORIZONTAL
        bar.gravity = Gravity.CENTER_VERTICAL
        bar.setBackgroundColor(bg)
        bar.setPaddingRelative(dp(act, 4), dp(act, 4), dp(act, 4), dp(act, 4))

        bar.addView(iconButton(act, R.drawable.ic_browser_close, label("close", "Close"), 40) { finish(null) })

        // Pill omnibox container
        val omni = LinearLayout(act)
        omni.orientation = LinearLayout.HORIZONTAL
        omni.gravity = Gravity.CENTER_VERTICAL
        omni.setPaddingRelative(dp(act, 6), 0, dp(act, 6), 0)
        val pillBg = GradientDrawable().apply {
            setColor(if (eink) bg else Color.argb(20, Color.red(fg), Color.green(fg), Color.blue(fg)))
            cornerRadius = dp(act, 20).toFloat()
            setStroke(dp(act, 1), if (eink) fg else Color.argb(45, Color.red(fg), Color.green(fg), Color.blue(fg)))
        }
        omni.background = pillBg
        omni.layoutParams = LinearLayout.LayoutParams(0, dp(act, 38), 1f).apply {
            marginStart = dp(act, 2)
            marginEnd = dp(act, 4)
        }

        engineChip = TextView(act).apply {
            text = "${engineShortLabel(activeEngine())} ▾"
            setTextColor(if (eink) fg else Color.argb(205, Color.red(fg), Color.green(fg), Color.blue(fg)))
            textSize = 12f
            setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(act, 8), dp(act, 4), dp(act, 6), dp(act, 4))
            setOnClickListener { showSearchEnginePicker(act) }
        }
        omni.addView(engineChip)

        addressInput = EditText(act).apply {
            hint = label("searchOrEnterAddress", "Search or enter URL")
            setTextColor(fg)
            setHintTextColor(if (eink) fg else Color.argb(140, Color.red(fg), Color.green(fg), Color.blue(fg)))
            textSize = 13.5f
            background = null
            isSingleLine = true
            ellipsize = TextUtils.TruncateAt.END
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_GO
            setSelectAllOnFocus(true)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
            setPadding(dp(act, 4), 0, dp(act, 4), 0)
            setOnEditorActionListener { v, actionId, event ->
                val isEnter = actionId == EditorInfo.IME_ACTION_GO ||
                    actionId == EditorInfo.IME_ACTION_SEARCH ||
                    (event != null && event.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN)
                if (isEnter) {
                    val target = resolveAddressInput(v.text.toString())
                    hideKeyboard(act, v)
                    v.clearFocus()
                    navigateTo(target)
                    true
                } else {
                    false
                }
            }
        }
        omni.addView(addressInput)

        starButton = TextView(act).apply {
            text = "☆"
            setTextColor(fg)
            textSize = 17f
            gravity = Gravity.CENTER
            setPadding(dp(act, 6), dp(act, 2), dp(act, 6), dp(act, 2))
            setOnClickListener { toggleBookmark() }
        }
        omni.addView(starButton)

        bar.addView(omni)

        reloadButton = iconButton(act, R.drawable.ic_browser_refresh, label("reload", "Reload"), 38) {
            webView?.let { if (loading) it.stopLoading() else it.reload() }
        }
        bar.addView(reloadButton)

        menuButton = iconButton(act, R.drawable.ic_browser_more, label("menu", "More"), 38) { showMenu(act) }
        bar.addView(menuButton)
        return bar
    }

    private fun buildBottomBar(act: Activity): View {
        val wrap = LinearLayout(act)
        wrap.orientation = LinearLayout.VERTICAL
        wrap.setBackgroundColor(bg)

        val divider = View(act)
        divider.setBackgroundColor(if (eink) fg else Color.argb(32, Color.red(fg), Color.green(fg), Color.blue(fg)))
        wrap.addView(divider, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(act, 1)))

        val row = LinearLayout(act)
        row.orientation = LinearLayout.HORIZONTAL
        row.gravity = Gravity.CENTER_VERTICAL
        row.layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)

        fun navBtn(glyph: String, desc: String, onClick: () -> Unit): TextView = TextView(act).apply {
            text = glyph
            contentDescription = desc
            setTextColor(fg)
            textSize = 18f
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
            setOnClickListener { onClick() }
        }

        bottomBackBtn = navBtn("‹", label("back", "Back")) {
            webView?.let { if (it.canGoBack()) it.goBack() }
        }
        bottomForwardBtn = navBtn("›", label("forward", "Forward")) {
            webView?.let { if (it.canGoForward()) it.goForward() }
        }
        val homeBtn = navBtn("⌂", label("home", "Home")) {
            val target = if (homePage.isNotBlank()) resolveAddressInput(homePage) else "about:blank"
            navigateTo(target)
        }
        val bmBtn = navBtn("☆", label("bookmarks", "Bookmarks")) { showBookmarksDialog(act) }
        val histBtn = navBtn("◷", label("history", "History")) { showHistoryDialog(act) }
        val findBtn = navBtn("⌕", label("findInPage", "Find in Page")) { openFindBar(act) }

        row.addView(bottomBackBtn)
        row.addView(bottomForwardBtn)
        row.addView(homeBtn)
        row.addView(bmBtn)
        row.addView(histBtn)
        row.addView(findBtn)

        wrap.addView(row)
        return wrap
    }

    private fun buildProgress(act: Activity): View {
        val container = FrameLayout(act)
        container.setBackgroundColor(if (eink) fg else Color.argb(28, Color.red(fg), Color.green(fg), Color.blue(fg)))
        val line = View(act)
        line.setBackgroundColor(fg)
        line.layoutParams = FrameLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT)
        container.addView(line)
        progressView = line
        progressContainer = container
        return container
    }

    private fun buildFindBar(act: Activity): View {
        val row = LinearLayout(act)
        row.orientation = LinearLayout.HORIZONTAL
        row.gravity = Gravity.CENTER_VERTICAL
        row.visibility = View.GONE
        row.setBackgroundColor(if (eink) bg else Color.argb(18, Color.red(fg), Color.green(fg), Color.blue(fg)))
        row.setPaddingRelative(dp(act, 12), 0, dp(act, 8), 0)

        findInput = EditText(act).apply {
            hint = label("findInPage", "Find in Page")
            setTextColor(fg)
            setHintTextColor(if (eink) fg else Color.argb(140, Color.red(fg), Color.green(fg), Color.blue(fg)))
            textSize = 14f
            background = null
            isSingleLine = true
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    val q = s?.toString().orEmpty()
                    if (q.isEmpty()) webView?.clearMatches() else webView?.findAllAsync(q)
                }
            })
        }
        row.addView(findInput)

        fun smallBtn(glyph: String, onClick: () -> Unit): TextView = TextView(act).apply {
            text = glyph
            setTextColor(fg)
            textSize = 16f
            gravity = Gravity.CENTER
            setPadding(dp(act, 12), dp(act, 6), dp(act, 12), dp(act, 6))
            setOnClickListener { onClick() }
        }
        row.addView(smallBtn("↑") { webView?.findNext(false) })
        row.addView(smallBtn("↓") { webView?.findNext(true) })
        row.addView(smallBtn("×") { closeFindBar() })
        findBar = row
        return row
    }

    private fun openFindBar(act: Activity) {
        findBar?.visibility = View.VISIBLE
        findInput?.requestFocus()
        val imm = act.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        findInput?.let { imm?.showSoftInput(it, InputMethodManager.SHOW_IMPLICIT) }
    }

    private fun closeFindBar() {
        findBar?.visibility = View.GONE
        findInput?.setText("")
        webView?.clearMatches()
        activityRef.get()?.let { act -> findInput?.let { hideKeyboard(act, it) } }
    }

    private fun buildBanner(act: Activity): View {
        val row = LinearLayout(act)
        row.orientation = LinearLayout.HORIZONTAL
        row.gravity = Gravity.CENTER_VERTICAL
        row.visibility = View.GONE
        row.setPaddingRelative(dp(act, 16), 0, dp(act, 12), 0)
        val background = GradientDrawable()
        background.setColor(if (eink) bg else Color.argb(20, Color.red(fg), Color.green(fg), Color.blue(fg)))
        if (eink) background.setStroke(dp(act, 1), fg)
        row.background = background

        bannerText = TextView(act).apply {
            setTextColor(fg)
            textSize = 13f
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.MIDDLE
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        row.addView(bannerText)

        bannerOpen = TextView(act).apply {
            text = label("open", "Open")
            setTextColor(bg)
            textSize = 13f
            setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(act, 14), dp(act, 6), dp(act, 14), dp(act, 6))
            val pill = GradientDrawable()
            pill.setColor(fg)
            pill.cornerRadius = dp(act, 16).toFloat()
            this.background = pill
            visibility = View.GONE
            setOnClickListener { finish(openBookHash) }
        }
        row.addView(bannerOpen)
        banner = row
        return row
    }

    private fun showMenu(act: Activity) {
        val anchor = menuButton ?: return
        val wv = webView ?: return
        val popup = PopupMenu(act, anchor)
        val onHttp = isHttpUrl(currentUrl)
        if (onHttp) {
            val bmLabel = if (isBookmarked(currentUrl)) label("removeBookmark", "Remove Bookmark") else label("addBookmark", "Add to Bookmarks")
            popup.menu.add(0, MENU_BOOKMARK_TOGGLE, 0, bmLabel)
        }
        popup.menu.add(0, MENU_BOOKMARKS, 1, label("bookmarks", "Bookmarks"))
        popup.menu.add(0, MENU_HISTORY, 2, label("history", "History"))
        popup.menu.add(0, MENU_DOWNLOADS, 3, label("downloads", "Downloads"))
        popup.menu.add(0, MENU_FIND, 4, label("findInPage", "Find in Page"))
        popup.menu.add(0, MENU_DESKTOP_MODE, 5, label("desktopSite", "Desktop Site")).apply {
            isCheckable = true
            isChecked = desktopMode
        }
        if (args.selectImage != true && onHttp) {
            popup.menu.add(0, MENU_CLIP_PAGE, 6, label("clipPage", "Clip Page"))
        }
        if (onHttp) {
            popup.menu.add(0, MENU_COPY_LINK, 7, label("copyLink", "Copy Link"))
            popup.menu.add(0, MENU_OPEN_EXTERNAL, 8, label("openInBrowser", "Open in External Browser"))
            popup.menu.add(0, MENU_SIGN_OUT, 9, label("signOut", "Sign out of this site"))
        }
        popup.menu.add(0, MENU_SETTINGS, 10, label("browserSettings", "Browser Settings"))
        popup.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                MENU_BOOKMARK_TOGGLE -> toggleBookmark()
                MENU_BOOKMARKS -> showBookmarksDialog(act)
                MENU_HISTORY -> showHistoryDialog(act)
                MENU_DOWNLOADS -> showDownloadsDialog(act)
                MENU_FIND -> openFindBar(act)
                MENU_DESKTOP_MODE -> toggleDesktopMode(wv)
                MENU_CLIP_PAGE -> capturePage(wv)
                MENU_COPY_LINK -> {
                    val clipboard = act.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    clipboard.setPrimaryClip(ClipData.newPlainText("url", currentUrl))
                    showQuickBanner(label("linkCopied", "Link copied"))
                }
                MENU_OPEN_EXTERNAL -> openExternal(act, currentUrl)
                MENU_SIGN_OUT -> signOutOfSite(wv)
                MENU_SETTINGS -> {
                    onStateEvent(WebBrowserStateEvent(kind = "open-settings"))
                    finish(null)
                }
            }
            true
        }
        popup.show()
    }

    private fun showSearchEnginePicker(act: Activity) {
        val names = engines.map { it.name }.toTypedArray()
        val checked = engines.indexOfFirst { it.id == activeEngineId }.coerceAtLeast(0)
        AlertDialog.Builder(act)
            .setTitle(label("searchEngine", "Search Engine"))
            .setSingleChoiceItems(names, checked) { dlg, which ->
                val chosen = engines[which]
                activeEngineId = chosen.id
                engineChip?.text = "${engineShortLabel(chosen)} ▾"
                Log.d(TAG, "search engine changed id=${chosen.id}")
                onStateEvent(WebBrowserStateEvent(kind = "search-engine-change", searchEngineId = chosen.id))
                if (currentUrl == "about:blank") {
                    webView?.loadDataWithBaseURL("about:blank", buildStartPageHtml(), "text/html", "UTF-8", "about:blank")
                }
                dlg.dismiss()
            }
            .setNegativeButton(label("close", "Close"), null)
            .show()
    }

    private fun showBookmarksDialog(act: Activity) {
        if (bookmarks.isEmpty()) {
            showQuickBanner(label("noBookmarks", "No bookmarks yet"))
            return
        }
        val items = bookmarks.map { "${it.title}\n${it.url}" }.toTypedArray()
        AlertDialog.Builder(act)
            .setTitle(label("bookmarks", "Bookmarks"))
            .setItems(items) { _, which ->
                navigateTo(bookmarks[which].url)
            }
            .setNegativeButton(label("close", "Close"), null)
            .show()
    }

    private fun showHistoryDialog(act: Activity) {
        if (history.isEmpty()) {
            showQuickBanner(label("noHistory", "No history yet"))
            return
        }
        val items = history.take(50).map { "${it.title}\n${it.url}" }.toTypedArray()
        AlertDialog.Builder(act)
            .setTitle(label("history", "History"))
            .setItems(items) { _, which ->
                navigateTo(history[which].url)
            }
            .setNeutralButton(label("clearHistory", "Clear history")) { _, _ ->
                history.clear()
                onStateEvent(WebBrowserStateEvent(kind = "history-clear"))
                showQuickBanner(label("historyCleared", "History cleared"))
            }
            .setNegativeButton(label("close", "Close"), null)
            .show()
    }

    private fun showDownloadsDialog(act: Activity) {
        val tasks = AndroidBrowserDownloadManager.listTasks()
        if (tasks.isEmpty() && downloads.isEmpty()) {
            showQuickBanner(label("noDownloads", "No downloads"))
            return
        }
        if (tasks.isNotEmpty()) {
            val items = tasks.take(40).map { t ->
                val prog = if (t.totalBytes != null && t.totalBytes > 0) {
                    "${formatBytes(t.downloadedBytes)} / ${formatBytes(t.totalBytes)}"
                } else {
                    formatBytes(t.downloadedBytes)
                }
                "${t.filename}\n$prog · ${label(t.status, t.status)}"
            }.toTypedArray()
            AlertDialog.Builder(act)
                .setTitle(label("downloads", "Downloads"))
                .setItems(items) { _, which ->
                    val task = tasks[which]
                    showTaskActionDialog(act, task)
                }
                .setNegativeButton(label("close", "Close"), null)
                .show()
            return
        }
        val items = downloads.take(50).map { d ->
            if (d.status.isNotBlank()) "${d.filename} (${d.status})" else d.filename
        }.toTypedArray()
        AlertDialog.Builder(act)
            .setTitle(label("downloads", "Downloads"))
            .setItems(items) { _, which ->
                val item = downloads[which]
                if (!item.bookHash.isNullOrBlank()) {
                    finish(item.bookHash)
                }
            }
            .setNegativeButton(label("close", "Close"), null)
            .show()
    }

    private fun showTaskActionDialog(act: Activity, task: BrowserDownloadTaskSnapshot) {
        val actions = mutableListOf<Pair<String, String>>()
        when (task.status) {
            "downloading" -> {
                actions.add(label("pause", "Pause") to "pause")
                actions.add(label("cancel", "Cancel") to "cancel")
            }
            "paused" -> {
                actions.add(label("resume", "Resume") to "resume")
                actions.add(label("cancel", "Cancel") to "cancel")
            }
            "failed", "cancelled" -> {
                actions.add(label("retry", "Retry") to "retry")
            }
        }
        if (actions.isEmpty()) return
        AlertDialog.Builder(act)
            .setTitle(task.filename)
            .setItems(actions.map { it.first }.toTypedArray()) { _, which ->
                AndroidBrowserDownloadManager.control(task.id, actions[which].second)
            }
            .setNegativeButton(label("close", "Close"), null)
            .show()
    }

    private fun formatBytes(bytes: Long): String {
        if (bytes < 0L) return label("unknownSize", "Unknown size")
        if (bytes < 1024L) return "$bytes B"
        if (bytes < 1024L * 1024L) return String.format("%.1f KB", bytes / 1024.0)
        if (bytes < 1024L * 1024L * 1024L) return String.format("%.1f MB", bytes / (1024.0 * 1024.0))
        return String.format("%.2f GB", bytes / (1024.0 * 1024.0 * 1024.0))
    }

    private fun isBookmarked(url: String): Boolean {
        val norm = url.trimEnd('/')
        return bookmarks.any { it.url.trimEnd('/') == norm }
    }

    private fun toggleBookmark() {
        if (!isHttpUrl(currentUrl)) return
        val url = currentUrl
        val title = currentTitle.ifBlank { Uri.parse(url).host ?: url }
        if (isBookmarked(url)) {
            val norm = url.trimEnd('/')
            bookmarks.removeAll { it.url.trimEnd('/') == norm }
            onStateEvent(WebBrowserStateEvent(kind = "bookmark-remove", url = url))
            showQuickBanner(label("removedFromBookmarks", "Removed from bookmarks"))
        } else {
            bookmarks.add(0, BookmarkItem(title, url))
            onStateEvent(WebBrowserStateEvent(kind = "bookmark-add", url = url, title = title))
            showQuickBanner(label("addedToBookmarks", "Added to bookmarks"))
        }
        updateNavControls()
    }

    private fun toggleDesktopMode(wv: WebView) {
        desktopMode = !desktopMode
        applyDesktopMode(wv)
        Log.d(TAG, "toggleDesktopMode desktopMode=$desktopMode")
        onStateEvent(WebBrowserStateEvent(kind = "desktop-mode-change", desktopMode = desktopMode))
        if (isHttpUrl(currentUrl)) {
            wv.reload()
        }
    }

    private fun applyDesktopMode(wv: WebView) {
        val settings = wv.settings
        settings.userAgentString = if (desktopMode) DESKTOP_USER_AGENT else defaultUserAgent
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
    }

    private fun updateNavControls() {
        val wv = webView
        val onHttp = isHttpUrl(currentUrl)
        starButton?.visibility = if (onHttp) View.VISIBLE else View.GONE
        starButton?.text = if (onHttp && isBookmarked(currentUrl)) "★" else "☆"
        bottomBackBtn?.alpha = if (wv?.canGoBack() == true) 1f else 0.35f
        bottomForwardBtn?.alpha = if (wv?.canGoForward() == true) 1f else 0.35f
    }

    private fun showQuickBanner(text: String) {
        mainHandler.removeCallbacks(hideBannerRunnable)
        bannerText?.text = text
        openBookHash = null
        bannerOpen?.visibility = View.GONE
        banner?.visibility = View.VISIBLE
        mainHandler.postDelayed(hideBannerRunnable, 3_000L)
    }

    private fun buildStartPageHtml(): String {
        val bgHex = String.format("#%06X", 0xFFFFFF and bg)
        val fgHex = String.format("#%06X", 0xFFFFFF and fg)
        val titleEsc = escapeHtml(label("newTab", "New Tab"))
        val bmTitle = escapeHtml(label("bookmarks", "Bookmarks"))
        val histTitle = escapeHtml(label("history", "History"))
        val bmHtml = if (bookmarks.isEmpty()) "" else {
            val cards = bookmarks.take(12).joinToString("") { bm ->
                val t = escapeHtml(bm.title)
                val u = escapeHtml(bm.url)
                val host = escapeHtml(bm.url.removePrefix("https://").removePrefix("http://"))
                """<a class="card" href="$u"><div class="ct">$t</div><div class="cu">$host</div></a>"""
            }
            """<div class="sec"><div class="sh">$bmTitle</div><div class="grid">$cards</div></div>"""
        }
        val histHtml = if (history.isEmpty()) "" else {
            val rows = history.take(6).joinToString("") { h ->
                val t = escapeHtml(h.title)
                val u = escapeHtml(h.url)
                """<a class="hrow" href="$u"><div class="ct">$t</div><div class="cu">$u</div></a>"""
            }
            """<div class="sec"><div class="sh">$histTitle</div><div class="list">$rows</div></div>"""
        }
        return """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>$titleEsc</title><style>
            *{box-sizing:border-box}body{margin:0;padding:24px 16px 40px;background:$bgHex;color:$fgHex;font-family:-apple-system,Roboto,sans-serif}
            .sec{margin-bottom:24px}.sh{font-size:13px;font-weight:600;opacity:.65;margin-bottom:10px}
            .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
            .card{display:block;padding:12px;border-radius:12px;text-decoration:none;color:inherit;border:1px solid rgba(128,128,128,.25);background:rgba(128,128,128,.07)}
            .list{display:flex;flex-direction:column;gap:8px}
            .hrow{display:block;padding:10px 12px;border-radius:10px;text-decoration:none;color:inherit;border:1px solid rgba(128,128,128,.2)}
            .ct{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
            .cu{font-size:11px;opacity:.6;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        </style></head><body>$bmHtml$histHtml</body></html>"""
    }

    private fun escapeHtml(s: String): String =
        s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    private fun hideKeyboard(act: Activity, view: View) {
        val imm = act.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.hideSoftInputFromWindow(view.windowToken, 0)
    }

    private fun openExternal(act: Activity, url: String) {
        try {
            act.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (e: Exception) {
            Log.w(TAG, "no activity for $url", e)
        }
    }

    private fun capturePage(wv: WebView) {
        if (finished || capturing) return
        val script = args.captureScript ?: return
        capturing = true
        wv.evaluateJavascript(script) { value ->
            if (finished) return@evaluateJavascript
            capturing = false
            try {
                val page = JSONObject(value)
                val url = page.getString("url")
                val html = page.getString("html")
                require(html.isNotEmpty())
                finish(null, WebBrowserPage(url, html))
            } catch (e: Exception) {
                setStatus("failed", label("clipPage", "Clip Page"), null)
            }
        }
    }

    private fun signOutOfSite(wv: WebView) {
        val url = wv.url ?: return
        val host = Uri.parse(url).host ?: return
        val cm = CookieManager.getInstance()
        val cookies = cm.getCookie(url) ?: ""
        cookies.split(";").forEach { pair ->
            val name = pair.substringBefore("=").trim()
            if (name.isNotEmpty()) {
                cm.setCookie(url, "$name=; Max-Age=0; Path=/")
                cm.setCookie(url, "$name=; Max-Age=0; Path=/; Domain=$host")
            }
        }
        cm.flush()
        wv.reload()
    }

    private fun setProgress(percent: Int) {
        val container = progressContainer ?: return
        val line = progressView ?: return
        val params = line.layoutParams
        params.width = if (percent >= 100) 0 else container.width * percent / 100
        line.layoutParams = params
    }

    private fun setLoading(isLoading: Boolean) {
        loading = isLoading
        reloadButton?.setImageResource(if (isLoading) R.drawable.ic_browser_close else R.drawable.ic_browser_refresh)
        reloadButton?.contentDescription = if (isLoading) label("stop", "Stop") else label("reload", "Reload")
    }

    fun setStatus(state: String, filename: String, bookHash: String?) {
        mainHandler.removeCallbacks(hideBannerRunnable)
        val fallback = mapOf(
            "downloading" to "Downloading",
            "importing" to "Importing",
            "added" to "Added to library",
            "downloaded" to "Downloaded",
            "failed" to "Import failed",
            "unsupported" to "Not a supported book format",
        )
        bannerText?.text = if (filename.isNotEmpty()) "${label(state, fallback[state] ?: state)} · $filename" else label(state, fallback[state] ?: state)
        openBookHash = if (state == "added") bookHash else null
        bannerOpen?.visibility = if (openBookHash != null) View.VISIBLE else View.GONE
        banner?.visibility = View.VISIBLE
        if (filename.isNotEmpty() && (state == "added" || state == "downloaded")) {
            downloads.add(0, DownloadItem(filename, state, bookHash))
        }
        if (state != "downloading" && state != "importing") {
            mainHandler.postDelayed(hideBannerRunnable, BANNER_HIDE_MS)
        }
    }

    // MARK: web view

    @Keep
    private inner class AutofillBridge(private val act: Activity) {
        @Keep
        @JavascriptInterface
        fun promptSavePassword(origin: String?, username: String?, password: String?) {
            val user = username?.trim().orEmpty()
            val pass = password.orEmpty()
            if (user.isEmpty() || pass.isEmpty()) return
            mainHandler.post {
                if (finished || act.isFinishing || act.isDestroyed) return@post
                val cleanOrigin = originOfHttpUrl(origin)
                    ?: originOfHttpUrl(webView?.url)
                    ?: originOfHttpUrl(currentUrl)
                    ?: return@post
                showSavePasswordDialog(act, cleanOrigin, user, pass)
            }
        }
    }

    private fun originOfHttpUrl(raw: String?): String? {
        if (raw.isNullOrBlank()) return null
        val uri = try {
            Uri.parse(raw.trim())
        } catch (_: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https") return null
        val host = uri.host?.lowercase()?.takeIf { it.isNotBlank() } ?: return null
        val port = uri.port
        val defaultPort = (scheme == "http" && port == 80) || (scheme == "https" && port == 443)
        return if (port > 0 && !defaultPort) "$scheme://$host:$port" else "$scheme://$host"
    }

    private fun upsertSessionCredential(origin: String, username: String, password: String) {
        val cleanOrigin = originOfHttpUrl(origin) ?: origin.trim().trimEnd('/').lowercase()
        sessionCredentials.removeAll {
            it.optString("origin").equals(cleanOrigin, ignoreCase = true) &&
                it.optString("username") == username
        }
        sessionCredentials.add(
            0,
            JSONObject().apply {
                put("origin", cleanOrigin)
                put("username", username)
                put("password", password)
            },
        )
    }

    private fun pushSessionCredentials(view: WebView) {
        if (sessionCredentials.isEmpty()) return
        val arr = JSONArray()
        sessionCredentials.forEach { arr.put(it) }
        val js = "if(window.__readestAutofill&&typeof window.__readestAutofill.mergeCredentials==='function'){window.__readestAutofill.mergeCredentials($arr);}"
        view.evaluateJavascript(js, null)
    }

    private fun injectAutofill(view: WebView, url: String?) {
        if (finished || !isHttpUrl(url)) return
        args.autofillScript?.takeIf { it.isNotBlank() }?.let { view.evaluateJavascript(it, null) }
        pushSessionCredentials(view)
    }

    private fun showSavePasswordDialog(act: Activity, origin: String, user: String, pass: String) {
        if (finished || act.isFinishing || act.isDestroyed) return
        val key = "$origin|$user|$pass"
        if (savePasswordDialog?.isShowing == true && lastPromptDialogKey == key) return
        savePasswordDialog?.dismiss()
        lastPromptDialogKey = key
        savePasswordDialog = AlertDialog.Builder(act)
            .setTitle(label("savePasswordTitle", "Save Password"))
            .setMessage("${label("savePasswordPrompt", "Save password for this site?")}\n$origin\n$user")
            .setNegativeButton(label("notNow", "Not now"), null)
            .setPositiveButton(label("save", "Save")) { _, _ ->
                upsertSessionCredential(origin, user, pass)
                onStateEvent(
                    WebBrowserStateEvent(
                        kind = "credential-save",
                        url = origin,
                        username = user,
                        password = pass,
                    ),
                )
                webView?.let { pushSessionCredentials(it) }
                showQuickBanner(label("passwordSaved", "Password saved"))
            }
            .setOnDismissListener {
                savePasswordDialog = null
            }
            .show()
    }

    private fun configureWebView(act: Activity, wv: WebView) {
        val settings: WebSettings = wv.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        // Use device default User-Agent by default; only override when Desktop Site mode is enabled.
        defaultUserAgent = WebSettings.getDefaultUserAgent(act)
        applyDesktopMode(wv)
        settings.loadsImagesAutomatically = true
        settings.mediaPlaybackRequiresUserGesture = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        settings.setSupportMultipleWindows(true)
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        wv.setBackgroundColor(bg)
        wv.addJavascriptInterface(AutofillBridge(act), "__readestAutofillBridge")

        val initAutofill = args.autofillScript?.takeIf { it.isNotBlank() }
        if (initAutofill != null && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            try {
                WebViewCompat.addDocumentStartJavaScript(wv, initAutofill, setOf("*"))
            } catch (e: Exception) {
                Log.w(TAG, "addDocumentStartJavaScript failed", e)
            }
        }

        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(wv, true)

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == "readest-browser.invalid") {
                    if (request.url.path == "/credential/prompt") {
                        val origin = originOfHttpUrl(request.url.getQueryParameter("origin"))
                        val user = request.url.getQueryParameter("u")?.trim()
                        val pass = request.url.getQueryParameter("p")
                        if (!origin.isNullOrBlank() && !user.isNullOrBlank() && !pass.isNullOrBlank()) {
                            mainHandler.post {
                                showSavePasswordDialog(act, origin, user, pass)
                            }
                        }
                        return true
                    }
                    if (args.selectImage == true && request.isForMainFrame && request.url.path == "/image") {
                        val imageUrl = request.url.getQueryParameter("url")
                        val pageUrl = request.url.getQueryParameter("pageUrl")
                        fun isHttp(value: String?): Boolean {
                            val uri = value?.let { Uri.parse(it) } ?: return false
                            return uri.scheme?.lowercase() in listOf("http", "https") && !uri.host.isNullOrEmpty()
                        }
                        if (isHttp(imageUrl) && isHttp(pageUrl)) {
                            mainHandler.post { finish(null, image = WebBrowserImage(imageUrl!!, pageUrl!!)) }
                        }
                    }
                    return true
                }
                val scheme = request.url.scheme?.lowercase() ?: return false
                if (scheme == "http" || scheme == "https" || scheme == "about" || scheme == "blob" || scheme == "data") return false
                openExternal(act, request.url.toString())
                return true
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                if (!url.isNullOrBlank()) {
                    currentUrl = url
                    if (addressInput?.hasFocus() != true) {
                        addressInput?.setText(if (url == "about:blank") "" else url)
                    }
                }
                updateNavControls()
                injectAutofill(view, url)
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                setLoading(true)
                lastProgressAutofillUrl = ""
                if (!url.isNullOrBlank()) {
                    currentUrl = url
                    if (addressInput?.hasFocus() != true) {
                        addressInput?.setText(if (url == "about:blank") "" else url)
                    }
                }
                updateNavControls()
            }

            override fun onPageCommitVisible(view: WebView, url: String?) {
                super.onPageCommitVisible(view, url)
                injectAutofill(view, url)
            }

            override fun onPageFinished(view: WebView, url: String?) {
                setLoading(false)
                setProgress(100)
                if (!url.isNullOrBlank()) {
                    currentUrl = url
                    if (isHttpUrl(url) && url != lastReportedHistoryUrl) {
                        lastReportedHistoryUrl = url
                        val title = view.title?.takeIf { it.isNotBlank() } ?: Uri.parse(url).host ?: url
                        currentTitle = title
                        history.removeAll { it.url == url }
                        history.add(0, HistoryItem(title, url))
                        Log.d(TAG, "pageFinished url=$url title=$title")
                        onStateEvent(WebBrowserStateEvent(kind = "history-visit", url = url, title = title))
                    }
                }
                updateNavControls()
                injectAutofill(view, url)
                if (args.selectImage == true) {
                    args.imageSelectionScript?.let { view.evaluateJavascript(it, null) }
                }
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, newProgress: Int) {
                setProgress(newProgress)
                val pageUrl = view.url
                if (newProgress >= 50 && isHttpUrl(pageUrl) && pageUrl != lastProgressAutofillUrl) {
                    lastProgressAutofillUrl = pageUrl!!
                    injectAutofill(view, pageUrl)
                }
            }

            override fun onReceivedTitle(view: WebView, title: String?) {
                if (!title.isNullOrBlank()) currentTitle = title
            }

            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
                val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
                val temp = WebView(act)
                temp.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                        if (request.url.host == "readest-browser.invalid") {
                            if (request.url.path == "/credential/prompt") {
                                val origin = originOfHttpUrl(request.url.getQueryParameter("origin"))
                                val user = request.url.getQueryParameter("u")?.trim()
                                val pass = request.url.getQueryParameter("p")
                                if (!origin.isNullOrBlank() && !user.isNullOrBlank() && !pass.isNullOrBlank()) {
                                    mainHandler.post {
                                        showSavePasswordDialog(act, origin, user, pass)
                                    }
                                }
                            }
                            mainHandler.post { temp.destroy() }
                            return true
                        }
                        view.loadUrl(request.url.toString())
                        mainHandler.post { temp.destroy() }
                        return true
                    }
                }
                transport.webView = temp
                resultMsg.sendToTarget()
                return true
            }
        }

        wv.setDownloadListener { url, userAgent, contentDisposition, mimeType, contentLength ->
            if (args.selectImage != true) {
                promptDownloadConfirm(act, url, userAgent, contentDisposition, mimeType, contentLength)
            }
        }
    }

    // MARK: downloads

    private fun promptDownloadConfirm(
        act: Activity,
        url: String,
        userAgent: String?,
        contentDisposition: String?,
        mimeType: String?,
        contentLength: Long,
    ) {
        val suggested = sanitizeFilename(URLUtil.guessFileName(url, contentDisposition, mimeType))
        val dirPath = args.downloadDir
        if (dirPath.isNullOrBlank() || url.startsWith("blob:") || url.startsWith("data:")) {
            setStatus("failed", suggested, null)
            onDownload(WebBrowserDownloadEvent(url, "", suggested, false, "Unsupported download URL", null))
            return
        }
        val container = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(act, 18)
            setPadding(pad, dp(act, 12), pad, dp(act, 4))
        }
        val nameLabel = TextView(act).apply {
            text = label("fileName", "File Name")
            textSize = 12f
        }
        val nameInput = EditText(act).apply {
            setText(suggested)
            isSingleLine = true
            setSelection(suggested.length)
        }
        val sizeText = TextView(act).apply {
            text = "${label("fileSize", "Size")}: ${if (contentLength > 0L) formatBytes(contentLength) else label("unknownSize", "Unknown size")}"
            textSize = 13f
            setPadding(0, dp(act, 8), 0, dp(act, 4))
        }
        val dirText = TextView(act).apply {
            text = "${label("downloadDirectory", "Save to")}: $dirPath"
            textSize = 12f
        }
        container.addView(nameLabel)
        container.addView(nameInput)
        container.addView(sizeText)
        container.addView(dirText)

        AlertDialog.Builder(act)
            .setTitle(label("downloadConfirmTitle", "Download File"))
            .setView(container)
            .setNegativeButton(label("cancel", "Cancel"), null)
            .setPositiveButton(label("download", "Download")) { _, _ ->
                val chosen = sanitizeFilename(nameInput.text.toString().ifBlank { suggested })
                val cookie = CookieManager.getInstance().getCookie(url)
                setStatus("downloading", chosen, null)
                AndroidBrowserDownloadManager.startTask(
                    url = url,
                    filename = chosen,
                    dir = File(dirPath),
                    totalBytes = contentLength.takeIf { it > 0L },
                    userAgent = userAgent,
                    cookie = cookie,
                )
            }
            .show()
    }

    private fun sanitizeFilename(raw: String): String {
        val cleaned = raw.map { c ->
            if (c in "/\\:*?\"<>|" || c.code < 32) '_' else c
        }.joinToString("").trim().trim('.')
        return if (cleaned.isEmpty()) "download" else cleaned
    }

    private fun uniqueFile(dir: File, name: String): File {
        val dot = name.lastIndexOf('.')
        val stem = if (dot > 0) name.substring(0, dot) else name
        val ext = if (dot > 0) name.substring(dot) else ""
        var n = 0
        while (true) {
            val candidate = if (n == 0) File(dir, name) else File(dir, "$stem ($n)$ext")
            try {
                if (candidate.createNewFile()) return candidate
            } catch (e: IOException) {
                Log.w(TAG, "reserve failed: ${candidate.name}", e)
            }
            n++
        }
    }

    // MARK: lifecycle

    private fun finish(hash: String?, page: WebBrowserPage? = null, image: WebBrowserImage? = null) {
        if (finished) return
        finished = true
        mainHandler.removeCallbacks(hideBannerRunnable)
        try {
            savePasswordDialog?.dismiss()
        } catch (_: Exception) {}
        savePasswordDialog = null
        try {
            CookieManager.getInstance().flush()
        } catch (e: Exception) {
            Log.w(TAG, "error flushing cookies", e)
        }
        try {
            webView?.stopLoading()
            webView?.webViewClient = WebViewClient()
            webView?.webChromeClient = null
            dialog?.dismiss()
            webView?.destroy()
        } catch (e: Exception) {
            Log.w(TAG, "error tearing down browser", e)
        }
        dialog = null
        webView = null
        completion(hash, page, image)
    }

    private fun isLight(color: Int): Boolean =
        (0.299 * Color.red(color) + 0.587 * Color.green(color) + 0.114 * Color.blue(color)) > 153

    private fun parseHexColor(s: String?): Int? {
        if (s == null) return null
        return try {
            Color.parseColor(s.trim())
        } catch (e: IllegalArgumentException) {
            null
        }
    }
}
