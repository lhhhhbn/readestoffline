// Independent Desktop Browser Chrome UI (#5775 + Multi-Webview Overhaul).
// Runs inside the dedicated top child webview (`browser-N-chrome`) so it NEVER
// reloads or disappears regardless of what the remote web page is doing.
(function (OPTIONS) {
  if (window.__readestChrome) return;

  var L = OPTIONS.labels || {};
  var BG = OPTIONS.background || '#1f2024';
  var FG = OPTIONS.foreground || '#f5f5f7';
  var EINK = !!OPTIONS.isEink;
  var SENTINEL = 'https://readest-browser.invalid/';
  var BAR_H = 48;

  function label(key, fallback) {
    return L[key] || fallback;
  }

  var DEFAULT_ENGINES = [
    { id: 'bing', name: 'Bing', urlTemplate: 'https://www.bing.com/search?q=%s' },
    { id: 'baidu', name: '百度', urlTemplate: 'https://www.baidu.com/s?wd=%s' },
    { id: 'google', name: 'Google', urlTemplate: 'https://www.google.com/search?q=%s' },
    { id: 'duckduckgo', name: 'DuckDuckGo', urlTemplate: 'https://duckduckgo.com/?q=%s' },
    { id: 'custom', name: label('custom', 'Custom'), urlTemplate: OPTIONS.customSearchUrl || '' },
  ];

  var engines =
    Array.isArray(OPTIONS.searchEngines) && OPTIONS.searchEngines.length
      ? OPTIONS.searchEngines
      : DEFAULT_ENGINES;

  var state = {
    currentUrl: OPTIONS.initialUrl || 'about:blank',
    currentTitle: '',
    loading: false,
    engineId: OPTIONS.searchEngineId || 'bing',
    customSearchUrl: OPTIONS.customSearchUrl || '',
    homePage: OPTIONS.homePage || '',
    bookmarks: Array.isArray(OPTIONS.bookmarks) ? OPTIONS.bookmarks.slice() : [],
    history: Array.isArray(OPTIONS.history) ? OPTIONS.history.slice() : [],
    tasks: [],
    menuOpen: false,
    engineMenuOpen: false,
    drawerTab: null,
    findOpen: false,
    pendingDownload: null,
    pendingCredential: null,
    expanded: false,
    hideTimer: null,
  };

  var refs = {};

  function isBlankUrl(u) {
    return !u || u === 'about:blank' || u.indexOf('about:') === 0;
  }

  function isHttpUrl(u) {
    return !!u && (u.indexOf('http://') === 0 || u.indexOf('https://') === 0);
  }

  function formatBytes(bytes) {
    if (bytes == null || bytes < 0) return label('unknownSize', 'Unknown size');
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function activeEngine() {
    for (var i = 0; i < engines.length; i++) {
      if (engines[i].id === state.engineId) return engines[i];
    }
    return engines[0];
  }

  function engineShortLabel(eng) {
    if (!eng) return 'Bing';
    if (eng.id === 'baidu') return '百度';
    if (eng.id === 'bing') return 'Bing';
    if (eng.id === 'google') return 'Google';
    if (eng.id === 'duckduckgo') return 'DDG';
    return eng.name || 'Web';
  }

  function resolveInput(raw) {
    var trimmed = (raw || '').trim();
    if (!trimmed || /^about:blank$/i.test(trimmed)) return 'about:blank';
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    var looksLikeUrl =
      !/\s/.test(trimmed) &&
      (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(:\d+)?(\/.*)?$/.test(trimmed) ||
        /^localhost(:\d+)?(\/.*)?$/i.test(trimmed) ||
        /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(trimmed));
    if (looksLikeUrl) {
      if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(trimmed)) {
        return 'http://' + trimmed;
      }
      return 'https://' + trimmed;
    }
    var eng = activeEngine();
    var tpl =
      eng && eng.id === 'custom'
        ? state.customSearchUrl || eng.urlTemplate || 'https://www.bing.com/search?q=%s'
        : (eng && eng.urlTemplate) || 'https://www.bing.com/search?q=%s';
    var q = encodeURIComponent(trimmed);
    return tpl.indexOf('%s') !== -1 ? tpl.replace(/%s/g, q) : tpl + q;
  }

  var sentinelQueue = [];
  var sentinelFlushing = false;
  function flushSentinelQueue() {
    if (!sentinelQueue.length) {
      sentinelFlushing = false;
      return;
    }
    sentinelFlushing = true;
    var nextPath = sentinelQueue.shift();
    try {
      location.href = SENTINEL + nextPath;
    } catch (_) {}
    setTimeout(function () {
      if (sentinelQueue.length) {
        flushSentinelQueue();
      } else {
        sentinelFlushing = false;
      }
    }, 25);
  }

  function sendSentinel(path) {
    sentinelQueue.push(path);
    if (!sentinelFlushing) flushSentinelQueue();
  }

  function syncExpanded() {
    var needExpand = !!(
      state.menuOpen ||
      state.engineMenuOpen ||
      state.drawerTab ||
      state.findOpen ||
      state.pendingDownload ||
      state.pendingCredential
    );
    if (needExpand !== state.expanded) {
      state.expanded = needExpand;
      if (refs.backdrop) refs.backdrop.classList.toggle('show', needExpand && !state.findOpen);
      sendSentinel(needExpand ? 'chrome/expand' : 'chrome/collapse');
    } else if (refs.backdrop) {
      refs.backdrop.classList.toggle('show', needExpand && !state.findOpen);
    }
  }

  function closeAllOverlays() {
    state.menuOpen = false;
    state.engineMenuOpen = false;
    state.drawerTab = null;
    state.findOpen = false;
    if (state.pendingDownload) {
      var pid = state.pendingDownload.id;
      state.pendingDownload = null;
      sendSentinel('download/cancel?id=' + encodeURIComponent(pid));
    }
    state.pendingCredential = null;
    if (refs.menu) refs.menu.classList.remove('open');
    if (refs.engineMenu) refs.engineMenu.classList.remove('open');
    if (refs.drawer) refs.drawer.classList.remove('open');
    if (refs.find) refs.find.classList.remove('open');
    if (refs.dlModal) refs.dlModal.classList.remove('open');
    if (refs.pwModal) refs.pwModal.classList.remove('open');
    syncExpanded();
  }

  function isBookmarked(url) {
    if (!url) return false;
    var norm = url.replace(/\/$/, '');
    for (var i = 0; i < state.bookmarks.length; i++) {
      if ((state.bookmarks[i].url || '').replace(/\/$/, '') === norm) return true;
    }
    return false;
  }

  function toggleBookmark() {
    if (!isHttpUrl(state.currentUrl)) return;
    var url = state.currentUrl;
    var title = (state.currentTitle || url).trim();
    if (isBookmarked(url)) {
      var norm = url.replace(/\/$/, '');
      state.bookmarks = state.bookmarks.filter(function (b) {
        return (b.url || '').replace(/\/$/, '') !== norm;
      });
      sendSentinel('state/bookmark-remove?url=' + encodeURIComponent(url));
      showInlineStatus(label('removedFromBookmarks', 'Removed from bookmarks'));
    } else {
      state.bookmarks.unshift({ id: String(Date.now()), title: title, url: url });
      sendSentinel(
        'state/bookmark-add?url=' + encodeURIComponent(url) + '&title=' + encodeURIComponent(title),
      );
      showInlineStatus(label('addedToBookmarks', 'Added to bookmarks'));
    }
    updateToolbarState();
    if (state.drawerTab === 'bookmarks') renderDrawerContent();
  }

  function setSearchEngine(id) {
    state.engineId = id;
    state.engineMenuOpen = false;
    if (refs.engineMenu) refs.engineMenu.classList.remove('open');
    if (refs.engineBtn) refs.engineBtn.textContent = engineShortLabel(activeEngine()) + ' ▾';
    sendSentinel('state/search-engine?id=' + encodeURIComponent(id));
    syncExpanded();
  }

  function navigateContent(targetUrl) {
    closeAllOverlays();
    sendSentinel('nav/go?url=' + encodeURIComponent(targetUrl));
  }

  function css() {
    var border = EINK ? FG : 'color-mix(in srgb, ' + FG + ' 14%, transparent)';
    var surface = EINK ? BG : 'color-mix(in srgb, ' + FG + ' 8%, ' + BG + ')';
    var hover = EINK ? 'transparent' : 'color-mix(in srgb, ' + FG + ' 13%, transparent)';
    var muted = EINK ? FG : 'color-mix(in srgb, ' + FG + ' 62%, transparent)';
    var shadow = EINK ? 'none' : '0 10px 30px rgba(0,0,0,.28)';
    return (
      '*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;}' +
      'html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden;user-select:none;-webkit-user-select:none;}' +
      '.bar{position:fixed;top:0;left:0;right:0;height:' +
      BAR_H +
      'px;z-index:100;display:flex;align-items:center;gap:6px;padding:0 10px;' +
      'background:' +
      BG +
      ';color:' +
      FG +
      ';border-bottom:1px solid ' +
      border +
      ';}' +
      '.prog{position:fixed;top:' +
      (BAR_H - 2) +
      'px;left:0;height:2px;width:0;z-index:101;background:' +
      FG +
      ';transition:width .25s ease,opacity .2s ease;opacity:0;}' +
      '.prog.loading{width:72%;opacity:.85;}' +
      '.backdrop{display:none;position:fixed;top:' +
      BAR_H +
      'px;left:0;right:0;bottom:0;z-index:10;background:rgba(0,0,0,.28);}' +
      '.backdrop.show{display:block;}' +
      '.btn{appearance:none;border:0;background:transparent;color:' +
      FG +
      ';width:32px;height:32px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;font-size:15px;padding:0;flex:none;}' +
      '.btn:hover{background:' +
      hover +
      ';}' +
      '.btn.active{color:#3b82f6;}' +
      '.omni{flex:1 1 auto;min-width:120px;height:34px;display:flex;align-items:center;gap:4px;' +
      'background:' +
      surface +
      ';border:1px solid ' +
      border +
      ';border-radius:999px;padding:0 6px 0 4px;}' +
      '.omni:focus-within{border-color:' +
      (EINK ? FG : 'color-mix(in srgb, ' + FG + ' 42%, transparent)') +
      ';}' +
      '.eng-btn{appearance:none;border:0;background:transparent;color:' +
      muted +
      ';height:26px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:600;cursor:pointer;flex:none;white-space:nowrap;}' +
      '.eng-btn:hover{background:' +
      hover +
      ';color:' +
      FG +
      ';}' +
      '.addr{flex:1 1 auto;min-width:0;border:0;outline:none;background:transparent;color:' +
      FG +
      ';font-size:13px;line-height:1.2;padding:0 4px;user-select:text;-webkit-user-select:text;}' +
      '.addr::placeholder{color:' +
      muted +
      ';}' +
      '.clip-btn{appearance:none;border:1px solid ' +
      border +
      ';background:' +
      surface +
      ';color:' +
      FG +
      ';height:30px;padding:0 11px;border-radius:999px;font-size:12px;font-weight:600;cursor:pointer;flex:none;white-space:nowrap;}' +
      '.clip-btn:hover{background:' +
      hover +
      ';}' +
      '.status-pill{display:none;align-items:center;gap:6px;padding:0 10px;height:28px;border-radius:999px;background:' +
      surface +
      ';border:1px solid ' +
      border +
      ';font-size:12px;max-width:240px;flex:0 1 auto;}' +
      '.status-pill.show{display:inline-flex;}' +
      '.status-txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;}' +
      '.pill-btn{appearance:none;border:0;border-radius:999px;padding:2px 9px;background:' +
      FG +
      ';color:' +
      BG +
      ';font-size:11px;font-weight:600;cursor:pointer;flex:none;}' +
      '.menu,.eng-menu{display:none;position:fixed;top:' +
      (BAR_H + 6) +
      'px;z-index:120;padding:6px;border-radius:12px;background:' +
      BG +
      ';color:' +
      FG +
      ';border:1px solid ' +
      border +
      ';box-shadow:' +
      shadow +
      ';flex-direction:column;gap:2px;}' +
      '.menu{right:10px;min-width:210px;}' +
      '.eng-menu{left:140px;min-width:150px;}' +
      '.menu.open,.eng-menu.open{display:flex;}' +
      '.m-item{appearance:none;border:0;background:transparent;color:' +
      FG +
      ';text-align:left;padding:8px 10px;border-radius:8px;font-size:13px;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:10px;}' +
      '.m-item:hover{background:' +
      hover +
      ';}' +
      '.m-sep{height:1px;background:' +
      border +
      ';margin:4px 0;}' +
      '.drawer{display:none;position:fixed;top:' +
      BAR_H +
      'px;right:0;bottom:0;width:min(360px,92vw);z-index:115;background:' +
      BG +
      ';color:' +
      FG +
      ';border-left:1px solid ' +
      border +
      ';box-shadow:' +
      shadow +
      ';flex-direction:column;}' +
      '.drawer.open{display:flex;}' +
      '.d-head{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid ' +
      border +
      ';gap:6px;}' +
      '.d-tabs{display:flex;gap:4px;}' +
      '.d-tab{appearance:none;border:0;background:transparent;color:' +
      muted +
      ';padding:5px 10px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;}' +
      '.d-tab.active{background:' +
      surface +
      ';color:' +
      FG +
      ';}' +
      '.d-body{flex:1 1 auto;overflow:auto;padding:8px;}' +
      '.d-row{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;cursor:pointer;}' +
      '.d-row:hover{background:' +
      hover +
      ';}' +
      '.d-meta{flex:1 1 auto;min-width:0;}' +
      '.d-title{font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}' +
      '.d-url{font-size:11px;color:' +
      muted +
      ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px;}' +
      '.d-empty{padding:28px 12px;text-align:center;font-size:13px;color:' +
      muted +
      ';}' +
      '.dl-card{padding:10px;border-radius:10px;border:1px solid ' +
      border +
      ';background:' +
      surface +
      ';margin-bottom:8px;display:flex;flex-direction:column;gap:6px;}' +
      '.dl-bar{height:4px;border-radius:999px;background:' +
      border +
      ';overflow:hidden;}' +
      '.dl-bar-fill{height:100%;background:' +
      FG +
      ';transition:width .15s linear;}' +
      '.dl-actions{display:flex;gap:6px;justify-content:flex-end;}' +
      '.dl-act{appearance:none;border:1px solid ' +
      border +
      ';background:transparent;color:' +
      FG +
      ';border-radius:6px;padding:3px 9px;font-size:11px;cursor:pointer;}' +
      '.dl-act:hover{background:' +
      hover +
      ';}' +
      '.find{display:none;position:fixed;top:' +
      (BAR_H + 6) +
      'px;right:14px;z-index:120;align-items:center;gap:4px;padding:4px 8px;border-radius:10px;background:' +
      BG +
      ';color:' +
      FG +
      ';border:1px solid ' +
      border +
      ';box-shadow:' +
      shadow +
      ';}' +
      '.find.open{display:flex;}' +
      '.find input{width:180px;border:0;outline:none;background:transparent;color:' +
      FG +
      ';font-size:13px;padding:4px;user-select:text;}' +
      '.modal{display:none;position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:130;width:min(420px,92vw);padding:18px;border-radius:14px;background:' +
      BG +
      ';color:' +
      FG +
      ';border:1px solid ' +
      border +
      ';box-shadow:' +
      shadow +
      ';flex-direction:column;gap:12px;}' +
      '.modal.open{display:flex;}' +
      '.modal-title{font-size:15px;font-weight:600;}' +
      '.modal-field{display:flex;flex-direction:column;gap:4px;}' +
      '.modal-label{font-size:12px;color:' +
      muted +
      ';}' +
      '.modal-input{width:100%;padding:8px 10px;border-radius:8px;border:1px solid ' +
      border +
      ';background:' +
      surface +
      ';color:' +
      FG +
      ';font-size:13px;outline:none;user-select:text;}' +
      '.modal-meta{font-size:12px;color:' +
      muted +
      ';word-break:break-all;}' +
      '.modal-btns{display:flex;justify-content:flex-end;gap:8px;margin-top:4px;}' +
      '.m-btn{appearance:none;border:1px solid ' +
      border +
      ';background:transparent;color:' +
      FG +
      ';padding:7px 14px;border-radius:8px;font-size:13px;font-weight:500;cursor:pointer;}' +
      '.m-btn.primary{background:' +
      FG +
      ';color:' +
      BG +
      ';border-color:' +
      FG +
      ';}'
    );
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  var ICONS = {
    back: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    forward:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>',
    reload:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>',
    stop: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    home: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/></svg>',
    starOutline:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
    starFilled:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
    more: '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="12" cy="19" r="1.75"/></svg>',
    up: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 15l-6-6-6 6"/></svg>',
    down: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
  };

  function iconBtn(key, iconName, fallback, onClick) {
    var b = el('button', 'btn');
    b.innerHTML = ICONS[iconName] || iconName;
    b.type = 'button';
    b.title = label(key, fallback);
    b.setAttribute('aria-label', label(key, fallback));
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      onClick(b);
    });
    return b;
  }

  function updateToolbarState() {
    if (!refs.addr) return;
    if (!document.hasFocus() || document.activeElement !== refs.addr) {
      refs.addr.value = isBlankUrl(state.currentUrl) ? '' : state.currentUrl;
    }
    if (refs.reload) {
      refs.reload.innerHTML = state.loading ? ICONS.stop : ICONS.reload;
      refs.reload.title = state.loading ? label('stop', 'Stop') : label('reload', 'Reload');
    }
    if (refs.prog) {
      refs.prog.classList.toggle('loading', state.loading);
    }
    if (refs.star) {
      var onHttp = isHttpUrl(state.currentUrl);
      var active = onHttp && isBookmarked(state.currentUrl);
      refs.star.innerHTML = active ? ICONS.starFilled : ICONS.starOutline;
      refs.star.classList.toggle('active', active);
      refs.star.style.display = onHttp ? 'inline-flex' : 'none';
    }
    if (refs.clipMenuItem) {
      refs.clipMenuItem.style.display =
        !OPTIONS.selectImage && isHttpUrl(state.currentUrl) ? 'flex' : 'none';
    }
  }

  function showInlineStatus(text, bookHash, persistent) {
    if (!refs.statusPill) return;
    if (state.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
    refs.statusTxt.textContent = text;
    refs.statusPill.classList.add('show');
    if (bookHash) {
      refs.statusOpen.hidden = false;
      refs.statusOpen.onclick = function () {
        sendSentinel('open/' + encodeURIComponent(bookHash));
      };
    } else {
      refs.statusOpen.hidden = true;
      refs.statusOpen.onclick = null;
    }
    if (!persistent) {
      state.hideTimer = setTimeout(function () {
        refs.statusPill.classList.remove('show');
      }, 5000);
    }
  }

  function openDrawer(tab) {
    state.menuOpen = false;
    state.engineMenuOpen = false;
    state.findOpen = false;
    if (refs.menu) refs.menu.classList.remove('open');
    if (refs.engineMenu) refs.engineMenu.classList.remove('open');
    if (refs.find) refs.find.classList.remove('open');
    state.drawerTab = tab;
    refs.drawer.classList.add('open');
    syncExpanded();
    renderDrawerContent();
  }

  function renderDrawerContent() {
    if (!refs.drawerBody) return;
    var tabs = refs.drawerTabs.querySelectorAll('.d-tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle('active', tabs[i].dataset.tab === state.drawerTab);
    }
    refs.drawerBody.innerHTML = '';

    if (state.drawerTab === 'bookmarks') {
      if (!state.bookmarks.length) {
        refs.drawerBody.appendChild(el('div', 'd-empty', label('noBookmarks', 'No bookmarks')));
        return;
      }
      state.bookmarks.forEach(function (item) {
        var row = el('div', 'd-row');
        var meta = el('div', 'd-meta');
        meta.appendChild(el('div', 'd-title', item.title || item.url));
        meta.appendChild(el('div', 'd-url', item.url));
        var del = iconBtn('delete', '×', 'Delete', function () {
          state.bookmarks = state.bookmarks.filter(function (b) {
            return b.url !== item.url;
          });
          sendSentinel('state/bookmark-remove?url=' + encodeURIComponent(item.url));
          updateToolbarState();
          renderDrawerContent();
        });
        row.appendChild(meta);
        row.appendChild(del);
        row.addEventListener('click', function () {
          navigateContent(item.url);
        });
        refs.drawerBody.appendChild(row);
      });
    } else if (state.drawerTab === 'history') {
      if (!state.history.length) {
        refs.drawerBody.appendChild(el('div', 'd-empty', label('noHistory', 'No history')));
        return;
      }
      var clearBtn = el('button', 'm-item', label('clearHistory', 'Clear History'));
      clearBtn.style.width = '100%';
      clearBtn.style.marginBottom = '6px';
      clearBtn.onclick = function () {
        state.history = [];
        sendSentinel('state/history-clear');
        renderDrawerContent();
      };
      refs.drawerBody.appendChild(clearBtn);
      state.history.forEach(function (item) {
        var row = el('div', 'd-row');
        var meta = el('div', 'd-meta');
        meta.appendChild(el('div', 'd-title', item.title || item.url));
        meta.appendChild(el('div', 'd-url', item.url));
        row.appendChild(meta);
        row.addEventListener('click', function () {
          navigateContent(item.url);
        });
        refs.drawerBody.appendChild(row);
      });
    } else if (state.drawerTab === 'downloads') {
      if (!state.tasks.length) {
        refs.drawerBody.appendChild(el('div', 'd-empty', label('noDownloads', 'No downloads')));
        return;
      }
      state.tasks.forEach(function (task) {
        var card = el('div', 'dl-card');
        card.appendChild(el('div', 'd-title', task.filename));
        var sub =
          (task.totalBytes
            ? formatBytes(task.downloadedBytes) + ' / ' + formatBytes(task.totalBytes)
            : formatBytes(task.downloadedBytes)) +
          ' · ' +
          label(task.status, task.status);
        card.appendChild(el('div', 'd-url', sub));

        if (task.status === 'downloading' || task.status === 'paused') {
          var bar = el('div', 'dl-bar');
          var fill = el('div', 'dl-bar-fill');
          var pct =
            task.totalBytes && task.totalBytes > 0
              ? Math.min(100, Math.round((task.downloadedBytes / task.totalBytes) * 100))
              : 0;
          fill.style.width = pct + '%';
          bar.appendChild(fill);
          card.appendChild(bar);
        }

        var acts = el('div', 'dl-actions');
        if (task.status === 'downloading') {
          var pauseB = el('button', 'dl-act', label('pause', 'Pause'));
          pauseB.onclick = function () {
            sendSentinel('download/action?id=' + encodeURIComponent(task.id) + '&action=pause');
          };
          var cancelB = el('button', 'dl-act', label('cancel', 'Cancel'));
          cancelB.onclick = function () {
            sendSentinel('download/action?id=' + encodeURIComponent(task.id) + '&action=cancel');
          };
          acts.appendChild(pauseB);
          acts.appendChild(cancelB);
        } else if (task.status === 'paused') {
          var resB = el('button', 'dl-act', label('resume', 'Resume'));
          resB.onclick = function () {
            sendSentinel('download/action?id=' + encodeURIComponent(task.id) + '&action=resume');
          };
          var canB = el('button', 'dl-act', label('cancel', 'Cancel'));
          canB.onclick = function () {
            sendSentinel('download/action?id=' + encodeURIComponent(task.id) + '&action=cancel');
          };
          acts.appendChild(resB);
          acts.appendChild(canB);
        } else if (task.status === 'failed' || task.status === 'cancelled') {
          var retryB = el('button', 'dl-act', label('retry', 'Retry'));
          retryB.onclick = function () {
            sendSentinel('download/action?id=' + encodeURIComponent(task.id) + '&action=retry');
          };
          acts.appendChild(retryB);
        }
        if (acts.childNodes.length) card.appendChild(acts);
        refs.drawerBody.appendChild(card);
      });
    }
  }

  function showDownloadConfirm(info) {
    state.menuOpen = false;
    state.engineMenuOpen = false;
    state.drawerTab = null;
    state.findOpen = false;
    if (refs.menu) refs.menu.classList.remove('open');
    if (refs.engineMenu) refs.engineMenu.classList.remove('open');
    if (refs.drawer) refs.drawer.classList.remove('open');
    if (refs.find) refs.find.classList.remove('open');

    state.pendingDownload = info;
    refs.dlNameInput.value = info.filename || 'download';
    refs.dlSizeMeta.textContent = label('fileSize', 'Size') + ': ' + formatBytes(info.size);
    refs.dlDirMeta.textContent =
      label('downloadDirectory', 'Save to') + ': ' + (info.downloadDir || '');
    refs.dlModal.classList.add('open');
    syncExpanded();
    refs.dlNameInput.focus();
    refs.dlNameInput.select();
  }

  function showSavePasswordPrompt(info) {
    if (!info || !info.origin || !info.username || !info.password) return;
    if (!refs.mounted) mount();
    state.menuOpen = false;
    state.engineMenuOpen = false;
    state.drawerTab = null;
    state.findOpen = false;
    if (refs.menu) refs.menu.classList.remove('open');
    if (refs.engineMenu) refs.engineMenu.classList.remove('open');
    if (refs.drawer) refs.drawer.classList.remove('open');
    if (refs.find) refs.find.classList.remove('open');
    state.pendingCredential = info;
    refs.pwOriginMeta.textContent = info.origin;
    refs.pwUserMeta.textContent = info.username;
    refs.pwModal.classList.add('open');
    syncExpanded();
  }

  function updateDownloadTask(task) {
    var idx = -1;
    for (var i = 0; i < state.tasks.length; i++) {
      if (state.tasks[i].id === task.id) {
        idx = i;
        break;
      }
    }
    if (idx >= 0) state.tasks[idx] = task;
    else state.tasks.unshift(task);
    if (state.drawerTab === 'downloads') renderDrawerContent();
  }

  function setPageState(patch) {
    if (patch.url != null) {
      state.currentUrl = patch.url;
      if (isHttpUrl(patch.url)) {
        var exists = state.history.length > 0 && state.history[0].url === patch.url;
        if (!exists) {
          state.history.unshift({
            id: String(Date.now()),
            title: patch.title || patch.url,
            url: patch.url,
            visitedAt: Date.now(),
          });
          if (state.history.length > 200) state.history.length = 200;
        }
      }
    }
    if (patch.title != null) state.currentTitle = patch.title;
    if (typeof patch.loading === 'boolean') state.loading = patch.loading;
    updateToolbarState();
  }

  function setStatus(status) {
    if (status.state === 'failed' && refs.clipMenuItem) refs.clipMenuItem.disabled = false;
    var fallback = {
      downloading: 'Downloading',
      importing: 'Importing',
      added: 'Added to library',
      downloaded: 'Downloaded',
      failed: 'Import failed',
      unsupported: 'Not a supported book format',
    };
    var text = label(status.state, fallback[status.state] || status.state);
    if (status.filename) text += ' · ' + status.filename;
    showInlineStatus(
      text,
      status.state === 'added' ? status.bookHash : null,
      status.state === 'downloading' || status.state === 'importing',
    );
  }

  function mount() {
    if (refs.mounted) return;
    refs.mounted = true;
    if (!document.body && document.documentElement) {
      document.documentElement.appendChild(document.createElement('body'));
    }
    document.head.appendChild(el('style', null, css()));

    refs.backdrop = el('div', 'backdrop');
    refs.backdrop.addEventListener('click', closeAllOverlays);

    var bar = el('div', 'bar');
    bar.setAttribute('role', 'toolbar');

    refs.back = iconBtn('back', 'back', 'Back', function () {
      sendSentinel('nav/back');
    });
    refs.forward = iconBtn('forward', 'forward', 'Forward', function () {
      sendSentinel('nav/forward');
    });
    refs.reload = iconBtn('reload', 'reload', 'Reload', function () {
      sendSentinel(state.loading ? 'nav/stop' : 'nav/reload');
    });
    refs.home = iconBtn('home', 'home', 'Home', function () {
      var target = state.homePage ? resolveInput(state.homePage) : 'about:blank';
      navigateContent(target);
    });

    var omni = el('div', 'omni');
    refs.engineBtn = el('button', 'eng-btn', engineShortLabel(activeEngine()) + ' ▾');
    refs.engineBtn.type = 'button';
    refs.engineBtn.title = label('searchEngine', 'Search Engine');
    refs.engineBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var rect = refs.engineBtn.getBoundingClientRect();
      refs.engineMenu.style.left = Math.max(8, rect.left) + 'px';
      state.engineMenuOpen = !state.engineMenuOpen;
      state.menuOpen = false;
      state.drawerTab = null;
      refs.menu.classList.remove('open');
      refs.drawer.classList.remove('open');
      refs.engineMenu.classList.toggle('open', state.engineMenuOpen);
      syncExpanded();
    });

    refs.addr = el('input', 'addr');
    refs.addr.type = 'text';
    refs.addr.placeholder = label('searchOrEnterAddress', 'Search or enter URL');
    refs.addr.addEventListener('focus', function () {
      refs.addr.select();
    });
    refs.addr.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var target = resolveInput(refs.addr.value);
        refs.addr.blur();
        navigateContent(target);
      } else if (e.key === 'Escape') {
        refs.addr.value = isBlankUrl(state.currentUrl) ? '' : state.currentUrl;
        refs.addr.blur();
      }
    });

    refs.star = iconBtn('addBookmark', 'starOutline', 'Add to Bookmarks', toggleBookmark);
    omni.appendChild(refs.engineBtn);
    omni.appendChild(refs.addr);
    omni.appendChild(refs.star);

    refs.statusPill = el('span', 'status-pill');
    refs.statusTxt = el('span', 'status-txt');
    refs.statusOpen = el('button', 'pill-btn', label('open', 'Open'));
    refs.statusOpen.type = 'button';
    refs.statusOpen.hidden = true;
    refs.statusPill.appendChild(refs.statusTxt);
    refs.statusPill.appendChild(refs.statusOpen);

    refs.menuBtn = iconBtn('menu', 'more', 'More', function () {
      state.menuOpen = !state.menuOpen;
      state.engineMenuOpen = false;
      state.drawerTab = null;
      refs.engineMenu.classList.remove('open');
      refs.drawer.classList.remove('open');
      refs.menu.classList.toggle('open', state.menuOpen);
      syncExpanded();
    });

    bar.appendChild(refs.back);
    bar.appendChild(refs.forward);
    bar.appendChild(refs.reload);
    bar.appendChild(refs.home);
    bar.appendChild(omni);
    bar.appendChild(refs.statusPill);
    bar.appendChild(refs.menuBtn);

    refs.prog = el('div', 'prog');

    // Engine dropdown
    refs.engineMenu = el('div', 'eng-menu');
    engines.forEach(function (eng) {
      if (eng.id === 'custom' && !state.customSearchUrl && !eng.urlTemplate) return;
      var item = el('button', 'm-item', eng.name);
      item.type = 'button';
      item.onclick = function () {
        setSearchEngine(eng.id);
      };
      refs.engineMenu.appendChild(item);
    });

    // Overflow menu
    refs.menu = el('div', 'menu');
    function addMenuItem(text, fn) {
      var b = el('button', 'm-item', text);
      b.type = 'button';
      b.onclick = function () {
        state.menuOpen = false;
        refs.menu.classList.remove('open');
        fn();
      };
      refs.menu.appendChild(b);
    }
    addMenuItem(label('bookmarks', 'Bookmarks'), function () {
      openDrawer('bookmarks');
    });
    addMenuItem(label('history', 'History'), function () {
      openDrawer('history');
    });
    addMenuItem(label('downloads', 'Downloads'), function () {
      openDrawer('downloads');
    });
    refs.menu.appendChild(el('div', 'm-sep'));
    addMenuItem(label('findInPage', 'Find in Page'), function () {
      state.findOpen = true;
      refs.find.classList.add('open');
      syncExpanded();
      refs.findInput.focus();
      refs.findInput.select();
    });
    refs.clipMenuItem = el('button', 'm-item', label('clipPage', 'Clip Page'));
    refs.clipMenuItem.type = 'button';
    refs.clipMenuItem.onclick = function () {
      state.menuOpen = false;
      refs.menu.classList.remove('open');
      refs.clipMenuItem.disabled = true;
      syncExpanded();
      sendSentinel('capture');
    };
    refs.menu.appendChild(refs.clipMenuItem);
    addMenuItem(label('copyLink', 'Copy Link'), function () {
      if (isHttpUrl(state.currentUrl) && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(state.currentUrl).catch(function () {});
        showInlineStatus(label('linkCopied', 'Link copied'));
      }
      syncExpanded();
    });
    addMenuItem(label('openInBrowser', 'Open in Browser'), function () {
      if (isHttpUrl(state.currentUrl)) {
        sendSentinel('external?url=' + encodeURIComponent(state.currentUrl));
      }
      syncExpanded();
    });
    refs.menu.appendChild(el('div', 'm-sep'));
    addMenuItem(label('browserSettings', 'Browser Settings'), function () {
      sendSentinel('open-settings');
    });
    addMenuItem(label('close', 'Close'), function () {
      sendSentinel('close');
    });

    // Drawer
    refs.drawer = el('div', 'drawer');
    var dHead = el('div', 'd-head');
    refs.drawerTabs = el('div', 'd-tabs');
    [
      ['bookmarks', label('bookmarks', 'Bookmarks')],
      ['history', label('history', 'History')],
      ['downloads', label('downloads', 'Downloads')],
    ].forEach(function (pair) {
      var t = el('button', 'd-tab', pair[1]);
      t.type = 'button';
      t.dataset.tab = pair[0];
      t.onclick = function () {
        state.drawerTab = pair[0];
        renderDrawerContent();
      };
      refs.drawerTabs.appendChild(t);
    });
    dHead.appendChild(refs.drawerTabs);
    dHead.appendChild(iconBtn('close', 'stop', 'Close', closeAllOverlays));
    refs.drawerBody = el('div', 'd-body');
    refs.drawer.appendChild(dHead);
    refs.drawer.appendChild(refs.drawerBody);

    // Find bar
    refs.find = el('div', 'find');
    refs.findInput = el('input');
    refs.findInput.type = 'text';
    refs.findInput.placeholder = label('findInPage', 'Find in Page');
    refs.findInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        sendSentinel(
          'find/query?q=' +
            encodeURIComponent(refs.findInput.value) +
            '&back=' +
            (e.shiftKey ? '1' : '0'),
        );
      } else if (e.key === 'Escape') {
        closeAllOverlays();
      }
    });
    refs.find.appendChild(refs.findInput);
    refs.find.appendChild(
      iconBtn('previous', 'up', 'Previous', function () {
        sendSentinel('find/query?q=' + encodeURIComponent(refs.findInput.value) + '&back=1');
      }),
    );
    refs.find.appendChild(
      iconBtn('next', 'down', 'Next', function () {
        sendSentinel('find/query?q=' + encodeURIComponent(refs.findInput.value) + '&back=0');
      }),
    );
    refs.find.appendChild(iconBtn('close', 'stop', 'Close', closeAllOverlays));

    // Download confirmation modal
    refs.dlModal = el('div', 'modal');
    refs.dlModal.appendChild(
      el('div', 'modal-title', label('downloadConfirmTitle', 'Download File')),
    );
    var field = el('div', 'modal-field');
    field.appendChild(el('div', 'modal-label', label('fileName', 'File Name')));
    refs.dlNameInput = el('input', 'modal-input');
    refs.dlNameInput.type = 'text';
    field.appendChild(refs.dlNameInput);
    refs.dlModal.appendChild(field);
    refs.dlSizeMeta = el('div', 'modal-meta');
    refs.dlDirMeta = el('div', 'modal-meta');
    refs.dlModal.appendChild(refs.dlSizeMeta);
    refs.dlModal.appendChild(refs.dlDirMeta);
    var btns = el('div', 'modal-btns');
    var cancelBtn = el('button', 'm-btn', label('cancel', 'Cancel'));
    cancelBtn.type = 'button';
    cancelBtn.onclick = closeAllOverlays;
    var okBtn = el('button', 'm-btn primary', label('download', 'Download'));
    okBtn.type = 'button';
    okBtn.onclick = function () {
      if (!state.pendingDownload) return;
      var pid = state.pendingDownload.id;
      var fname = refs.dlNameInput.value.trim() || state.pendingDownload.filename;
      state.pendingDownload = null;
      refs.dlModal.classList.remove('open');
      sendSentinel(
        'download/confirm?id=' + encodeURIComponent(pid) + '&filename=' + encodeURIComponent(fname),
      );
      openDrawer('downloads');
    };
    btns.appendChild(cancelBtn);
    btns.appendChild(okBtn);
    refs.dlModal.appendChild(btns);

    // Save Password modal
    refs.pwModal = el('div', 'modal');
    refs.pwModal.appendChild(el('div', 'modal-title', label('savePasswordTitle', 'Save Password')));
    refs.pwModal.appendChild(
      el('div', 'modal-meta', label('savePasswordPrompt', 'Save password for this site?')),
    );
    refs.pwOriginMeta = el('div', 'modal-meta');
    refs.pwUserMeta = el('div', 'd-title');
    refs.pwModal.appendChild(refs.pwOriginMeta);
    refs.pwModal.appendChild(refs.pwUserMeta);
    var pwBtns = el('div', 'modal-btns');
    var pwCancel = el('button', 'm-btn', label('notNow', 'Not now'));
    pwCancel.type = 'button';
    pwCancel.onclick = closeAllOverlays;
    var pwSave = el('button', 'm-btn primary', label('save', 'Save'));
    pwSave.type = 'button';
    pwSave.onclick = function () {
      if (!state.pendingCredential) return;
      var c = state.pendingCredential;
      state.pendingCredential = null;
      refs.pwModal.classList.remove('open');
      sendSentinel(
        'credential/save?origin=' +
          encodeURIComponent(c.origin) +
          '&u=' +
          encodeURIComponent(c.username) +
          '&p=' +
          encodeURIComponent(c.password),
      );
      syncExpanded();
      showInlineStatus(label('passwordSaved', 'Password saved'));
    };
    pwBtns.appendChild(pwCancel);
    pwBtns.appendChild(pwSave);
    refs.pwModal.appendChild(pwBtns);

    document.body.appendChild(refs.backdrop);
    document.body.appendChild(bar);
    document.body.appendChild(refs.prog);
    document.body.appendChild(refs.engineMenu);
    document.body.appendChild(refs.menu);
    document.body.appendChild(refs.drawer);
    document.body.appendChild(refs.find);
    document.body.appendChild(refs.dlModal);
    document.body.appendChild(refs.pwModal);

    updateToolbarState();
    window.addEventListener('blur', function () {
      if (refs.addr && document.activeElement === refs.addr) {
        refs.addr.blur();
      }
      updateToolbarState();
    });
  }

  window.__readestChrome = {
    setPageState: setPageState,
    setStatus: setStatus,
    showDownloadConfirm: showDownloadConfirm,
    showSavePasswordPrompt: showSavePasswordPrompt,
    updateDownloadTask: updateDownloadTask,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }
})(__READEST_BROWSER_OPTIONS__);
