// Shared password autofill & login-capture script for Desktop & Android WebView.
(function (CFG) {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;

  if (window.__readestAutofillInstalled) {
    if (
      window.__readestAutofill &&
      CFG &&
      typeof window.__readestAutofill.mergeConfig === 'function'
    ) {
      window.__readestAutofill.mergeConfig(CFG);
    }
    return;
  }
  window.__readestAutofillInstalled = true;

  // Capture native window.open before any page script can override it.
  var nativeOpen = typeof window.open === 'function' ? window.open : null;
  var SENTINEL = 'https://readest-browser.invalid/';
  var enabled = CFG && CFG.enabled !== false;
  var creds = Array.isArray(CFG && CFG.credentials) ? CFG.credentials.slice() : [];
  var origin = normalizeOrigin(location.origin);
  var filledUserSet = new WeakSet();
  var filledPwSet = new WeakSet();
  var userEditedSet = new WeakSet();
  var seenPasswordInputs = new WeakSet();
  var lastPromptKey = '';

  var MULTI_PART_SUFFIXES = {
    'co.uk': 1,
    'org.uk': 1,
    'ac.uk': 1,
    'gov.uk': 1,
    'com.cn': 1,
    'net.cn': 1,
    'org.cn': 1,
    'gov.cn': 1,
    'edu.cn': 1,
    'com.hk': 1,
    'com.tw': 1,
    'org.tw': 1,
    'edu.tw': 1,
    'co.jp': 1,
    'ne.jp': 1,
    'or.jp': 1,
    'com.au': 1,
    'net.au': 1,
    'org.au': 1,
    'co.kr': 1,
    'com.sg': 1,
    'com.br': 1,
    'com.mx': 1,
    'co.in': 1,
    'co.nz': 1,
    'co.za': 1,
    'com.tr': 1,
    'com.ua': 1,
    'com.ru': 1,
  };

  // Multi-tenant hosting suffixes where sibling subdomains are independent sites.
  var SHARED_HOST_SUFFIXES = {
    'github.io': 1,
    'gitlab.io': 1,
    'pages.dev': 1,
    'vercel.app': 1,
    'netlify.app': 1,
    'herokuapp.com': 1,
    'appspot.com': 1,
    'workers.dev': 1,
    'blogspot.com': 1,
    'wordpress.com': 1,
    'azurewebsites.net': 1,
    'amazonaws.com': 1,
    'firebaseapp.com': 1,
    'web.app': 1,
    'onrender.com': 1,
    'fly.dev': 1,
    'railway.app': 1,
    'repl.co': 1,
    'glitch.me': 1,
    'eu.org': 1,
  };

  function normalizeOrigin(raw) {
    if (!raw || typeof raw !== 'string') return '';
    var trimmed = raw.trim().replace(/\/+$/, '');
    try {
      var u = new URL(trimmed);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        return u.origin.toLowerCase();
      }
    } catch (_) {}
    return trimmed.toLowerCase();
  }

  function parseOriginParts(raw) {
    try {
      var u = new URL(raw);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return {
        origin: u.origin.toLowerCase(),
        protocol: u.protocol.toLowerCase(),
        hostname: u.hostname.toLowerCase(),
        port: u.port || '',
      };
    } catch (_) {
      return null;
    }
  }

  function isIpOrLocal(host) {
    if (!host) return true;
    if (host === 'localhost' || host.indexOf(':') !== -1) return true;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
    return host.indexOf('.') === -1;
  }

  function registrableSite(host) {
    if (isIpOrLocal(host)) return null;
    var parts = host.split('.');
    if (parts.length < 2) return null;
    var lastTwo = parts.slice(-2).join('.');
    if (SHARED_HOST_SUFFIXES[lastTwo]) return null;
    if (MULTI_PART_SUFFIXES[lastTwo]) {
      return parts.length >= 3 ? parts.slice(-3).join('.') : null;
    }
    return lastTwo;
  }

  function credentialMatchRank(savedOrigin, currentOrigin) {
    var saved = parseOriginParts(savedOrigin);
    var cur = parseOriginParts(currentOrigin);
    if (!saved || !cur) return 0;
    if (saved.origin === cur.origin) return 2;
    // Never downgrade an HTTPS-saved credential onto a plain HTTP page.
    if (saved.protocol === 'https:' && cur.protocol !== 'https:') return 0;
    if (saved.port !== cur.port) return 0;
    var savedSite = registrableSite(saved.hostname);
    var curSite = registrableSite(cur.hostname);
    if (savedSite && curSite && savedSite === curSite) return 1;
    return 0;
  }

  function matchingCreds() {
    var curOrigin = normalizeOrigin(location.origin) || origin;
    var exact = [];
    var sameSite = [];
    for (var i = 0; i < creds.length; i++) {
      var c = creds[i];
      if (!c || !c.origin || !c.username || !c.password) continue;
      var rank = credentialMatchRank(c.origin, curOrigin);
      if (rank === 2) exact.push(c);
      else if (rank === 1) sameSite.push(c);
    }
    return exact.concat(sameSite);
  }

  function isAlreadySaved(u, p) {
    var matches = matchingCreds();
    for (var i = 0; i < matches.length; i++) {
      if (matches[i].username === u && matches[i].password === p) return true;
    }
    return false;
  }

  function setNativeValue(el, value) {
    try {
      var proto = Object.getPrototypeOf(el);
      var desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (_) {
      el.value = value;
    }
  }

  function getEventTarget(e) {
    if (e && typeof e.composedPath === 'function') {
      var path = e.composedPath();
      if (path && path.length > 0 && path[0] instanceof Element) return path[0];
    }
    return e && e.target instanceof Element ? e.target : null;
  }

  function queryAllInputs(root) {
    var result = [];
    if (!root) return result;
    function walk(node) {
      if (!node) return;
      if (node.nodeType === 1) {
        if (node.tagName === 'INPUT') {
          if ((node.type || '').toLowerCase() === 'password') {
            seenPasswordInputs.add(node);
          }
          result.push(node);
        }
        if (node.shadowRoot) {
          walk(node.shadowRoot);
        }
      }
      var children = node.children;
      if (children) {
        for (var i = 0; i < children.length; i++) {
          walk(children[i]);
        }
      }
    }
    walk(root);
    return result;
  }

  function isPasswordInput(inp) {
    if (!inp || inp.tagName !== 'INPUT') return false;
    var t = (inp.type || '').toLowerCase();
    if (t === 'password') {
      seenPasswordInputs.add(inp);
      return true;
    }
    if (seenPasswordInputs.has(inp)) return true;
    var ac = (inp.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.indexOf('password') !== -1) return true;
    return false;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden) return false;
      try {
        var cs = window.getComputedStyle(cur);
        if (
          cs &&
          (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')
        ) {
          return false;
        }
      } catch (_) {}
      cur =
        cur.parentElement ||
        (cur.getRootNode && cur.getRootNode().host ? cur.getRootNode().host : null);
    }
    if (typeof el.getClientRects === 'function') {
      var rects = el.getClientRects();
      if (rects && rects.length > 0) {
        for (var i = 0; i < rects.length; i++) {
          if (rects[i].width > 0 || rects[i].height > 0) return true;
        }
        return false;
      }
    }
    return el.offsetParent !== null || el.offsetWidth > 0 || el.offsetHeight > 0;
  }

  var SEARCH_FIELD_RE = /(^|[-_])(q|query|search|searchfieldx?|keyword|wd)($|[-_])/i;
  var USER_FIELD_RE = /(email|e-mail|user|uname|login|account|phone|mobile|tel|member|nick|id)/i;

  function isSearchInput(inp) {
    var t = (inp.type || 'text').toLowerCase();
    if (t === 'search') return true;
    if ((inp.getAttribute('role') || '').toLowerCase() === 'searchbox') return true;
    var name = inp.name || '';
    var id = inp.id || '';
    if (SEARCH_FIELD_RE.test(name) || SEARCH_FIELD_RE.test(id)) return true;
    return false;
  }

  function usernameScore(inp) {
    var t = (inp.type || 'text').toLowerCase();
    var score = 1;
    if (t === 'email') score += 4;
    var ac = (inp.getAttribute('autocomplete') || '').toLowerCase();
    if (ac === 'username' || ac === 'email') score += 5;
    var hints = [
      inp.name || '',
      inp.id || '',
      inp.placeholder || '',
      inp.getAttribute('aria-label') || '',
    ].join(' ');
    if (USER_FIELD_RE.test(hints)) score += 3;
    return score;
  }

  function findUsernameInRoot(root, pwInput, forCapture) {
    var inputs = queryAllInputs(root);
    var pwIndex = inputs.indexOf(pwInput);
    var beforeCandidates = [];
    var afterStrong = null;

    for (var i = 0; i < inputs.length; i++) {
      var inp = inputs[i];
      if (inp === pwInput) continue;
      if (isPasswordInput(inp)) continue;
      var type = (inp.type || 'text').toLowerCase();
      if (type !== 'text' && type !== 'email' && type !== 'tel') continue;
      if (isSearchInput(inp)) continue;
      if (!forCapture) {
        if (inp.disabled || inp.readOnly || !isElementVisible(inp)) continue;
      }
      if (pwIndex < 0 || i < pwIndex) {
        beforeCandidates.push(inp);
      } else if (!afterStrong && usernameScore(inp) >= 4) {
        afterStrong = inp;
      }
    }

    if (beforeCandidates.length > 0) {
      // Pick the closest preceding candidate with the strongest username/email signal.
      var best = beforeCandidates[beforeCandidates.length - 1];
      var bestScore = usernameScore(best);
      for (var j = beforeCandidates.length - 2; j >= 0; j--) {
        var s = usernameScore(beforeCandidates[j]);
        if (s > bestScore) {
          best = beforeCandidates[j];
          bestScore = s;
        }
      }
      return best;
    }
    return afterStrong;
  }

  function findUsernameInput(pwInput, forCapture) {
    var formRoot = pwInput.form || (pwInput.closest ? pwInput.closest('form') : null);
    if (formRoot) {
      var inForm = findUsernameInRoot(formRoot, pwInput, forCapture);
      if (inForm) return inForm;
    }
    var rootNode = pwInput.getRootNode ? pwInput.getRootNode() : document;
    if (rootNode && rootNode !== formRoot) {
      var inRoot = findUsernameInRoot(rootNode, pwInput, forCapture);
      if (inRoot) return inRoot;
    }
    if (rootNode !== document) {
      return findUsernameInRoot(document, pwInput, forCapture);
    }
    return null;
  }

  var pendingRevealTimers = [];
  function scheduleVisibilityRetries() {
    if (pendingRevealTimers.length > 0) return;
    [250, 650].forEach(function (ms) {
      var id = setTimeout(function () {
        pendingRevealTimers = pendingRevealTimers.filter(function (x) {
          return x !== id;
        });
        tryAutofill();
      }, ms);
      pendingRevealTimers.push(id);
    });
  }

  function tryAutofill() {
    var allInputs = queryAllInputs(document);
    if (!enabled) return;
    var matches = matchingCreds();
    if (!matches.length) return;
    var cred = matches[0];
    var hasHiddenPw = false;

    for (var i = 0; i < allInputs.length; i++) {
      var pw = allInputs[i];
      if (!isPasswordInput(pw)) continue;
      if (pw.disabled || pw.readOnly) continue;
      if (!isElementVisible(pw)) {
        hasHiddenPw = true;
        continue;
      }

      var userInp = findUsernameInput(pw, false);
      if (
        userInp &&
        !filledUserSet.has(userInp) &&
        !userEditedSet.has(userInp) &&
        !userInp.value
      ) {
        setNativeValue(userInp, cred.username);
        filledUserSet.add(userInp);
      }

      if (!filledPwSet.has(pw) && !userEditedSet.has(pw) && !pw.value) {
        setNativeValue(pw, cred.password);
        filledPwSet.add(pw);
      }
    }

    if (hasHiddenPw) {
      scheduleVisibilityRetries();
    }
  }

  function notifySavePrompt(u, p) {
    if (!u || !p) return;
    var curOrigin = normalizeOrigin(location.origin) || origin;
    if (!curOrigin) return;
    if (isAlreadySaved(u, p)) return;
    var key = curOrigin + '|' + u + '|' + p;
    if (key === lastPromptKey) return;
    lastPromptKey = key;

    // 1. Android WebView native @JavascriptInterface bridge (synchronous, CSP-safe).
    try {
      if (
        window.__readestAutofillBridge &&
        typeof window.__readestAutofillBridge.promptSavePassword === 'function'
      ) {
        window.__readestAutofillBridge.promptSavePassword(curOrigin, u, p);
        return;
      }
    } catch (_) {}

    // 2. Desktop WebView (WebView2 / WKWebView / WebKitGTK): route via on_new_window
    // (`window.open(..., '_blank')`) which NEVER cancels main-frame form submit or XHR,
    // NEVER hits CSP frame-src, and ALWAYS reaches Rust's `on_new_window` handler.
    var promptUrl =
      SENTINEL +
      'credential/prompt?origin=' +
      encodeURIComponent(curOrigin) +
      '&u=' +
      encodeURIComponent(u) +
      '&p=' +
      encodeURIComponent(p);
    try {
      if (nativeOpen) {
        nativeOpen.call(window, promptUrl, '_blank');
        return;
      }
    } catch (_) {}
  }

  function captureFromScope(scope) {
    var root = scope || document;
    var inputs = queryAllInputs(root);
    for (var i = 0; i < inputs.length; i++) {
      var pw = inputs[i];
      if (!isPasswordInput(pw)) continue;
      if (!pw.value) continue;
      var userInp = findUsernameInput(pw, true);
      var username = userInp ? (userInp.value || '').trim() : '';
      if (username && pw.value) {
        notifySavePrompt(username, pw.value);
        return;
      }
    }
    if (root !== document) {
      captureFromScope(document);
    }
  }

  var NON_SUBMIT_BTN_RE =
    /\b(close|dismiss|cancel|clear|reset|eye|show[-_]?pass|hide[-_]?pass|toggle[-_]?pass|reveal|visibility|forgot|recover|recovery|register|signup|sign[-_]?up|create[-_]?account|back)\b/i;

  function isIgnoredSubmitButton(btn) {
    if (!btn) return true;
    var tag = btn.tagName ? btn.tagName.toUpperCase() : '';
    var type = (btn.type || '').toLowerCase();
    if ((tag === 'INPUT' || tag === 'BUTTON') && type === 'reset') return true;
    if ((tag === 'INPUT' || tag === 'BUTTON') && type === 'submit') return false;
    if (btn.getAttribute('data-dismiss') || btn.getAttribute('data-bs-dismiss')) return true;
    if (btn.getAttribute('data-auth_modal_toggle')) return true;
    var meta = [
      typeof btn.className === 'string' ? btn.className : '',
      btn.id || '',
      btn.getAttribute('aria-label') || '',
      btn.getAttribute('title') || '',
    ].join(' ');
    return NON_SUBMIT_BTN_RE.test(meta);
  }

  function onInput(e) {
    var target = getEventTarget(e);
    if (!(target instanceof HTMLInputElement)) return;
    if ((target.type || '').toLowerCase() === 'password') {
      seenPasswordInputs.add(target);
    }
    if (e.isTrusted) {
      userEditedSet.add(target);
    }
  }

  function onFocusIn(e) {
    var target = getEventTarget(e);
    if (!(target instanceof HTMLInputElement)) return;
    if ((target.type || '').toLowerCase() === 'password') {
      seenPasswordInputs.add(target);
    }
    tryAutofill();
  }

  function onSubmit(e) {
    var target = getEventTarget(e);
    captureFromScope(target || document);
  }

  function onClick(e) {
    var target = getEventTarget(e);
    if (!target || typeof target.closest !== 'function') return;
    var btn = target.closest(
      'button, input[type="submit"], input[type="image"], [role="button"], a[href="#"], a[href^="javascript:"]',
    );
    if (!btn || isIgnoredSubmitButton(btn)) return;
    var scope = btn.form || (btn.closest ? btn.closest('form') : null) || document;
    captureFromScope(scope);
  }

  function onKeyDown(e) {
    if (e.key !== 'Enter') return;
    var target = getEventTarget(e);
    if (!(target instanceof HTMLInputElement)) return;
    var scope = target.form || (target.closest ? target.closest('form') : null) || document;
    captureFromScope(scope);
  }

  document.addEventListener('input', onInput, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('submit', onSubmit, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);

  var fillTimer = null;
  function scheduleFill() {
    if (fillTimer) clearTimeout(fillTimer);
    fillTimer = setTimeout(tryAutofill, 120);
  }

  var observer = null;
  var observerStarted = false;
  function startObserver() {
    if (observerStarted || typeof MutationObserver === 'undefined') return;
    var root = document.documentElement || document.body;
    if (!root) return;
    observerStarted = true;
    try {
      observer = new MutationObserver(scheduleFill);
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden', 'type'],
      });
    } catch (_) {
      observer = null;
      observerStarted = false;
    }
  }

  function mergeCredentialsList(extra) {
    if (!Array.isArray(extra)) return;
    for (var i = 0; i < extra.length; i++) {
      var c = extra[i];
      if (!c || !c.origin || !c.username || !c.password) continue;
      var cOrig = normalizeOrigin(c.origin);
      var replaced = false;
      for (var j = 0; j < creds.length; j++) {
        if (normalizeOrigin(creds[j].origin) === cOrig && creds[j].username === c.username) {
          creds[j] = { origin: cOrig, username: c.username, password: c.password };
          replaced = true;
          break;
        }
      }
      if (!replaced) {
        creds.unshift({ origin: cOrig, username: c.username, password: c.password });
      }
    }
  }

  function onReady() {
    startObserver();
    tryAutofill();
  }

  function onReadyStateChange() {
    if (document.documentElement) startObserver();
  }

  window.__readestAutofill = {
    updateConfig: function (nextCfg) {
      if (nextCfg && typeof nextCfg.enabled === 'boolean') enabled = nextCfg.enabled;
      if (nextCfg && Array.isArray(nextCfg.credentials)) creds = nextCfg.credentials.slice();
      startObserver();
      tryAutofill();
    },
    mergeConfig: function (nextCfg) {
      if (nextCfg && typeof nextCfg.enabled === 'boolean') enabled = nextCfg.enabled;
      if (nextCfg && Array.isArray(nextCfg.credentials)) mergeCredentialsList(nextCfg.credentials);
      startObserver();
      tryAutofill();
    },
    mergeCredentials: function (extra) {
      mergeCredentialsList(extra);
      startObserver();
      tryAutofill();
    },
    tryAutofill: tryAutofill,
    destroy: function () {
      document.removeEventListener('input', onInput, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('submit', onSubmit, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('DOMContentLoaded', onReady);
      document.removeEventListener('readystatechange', onReadyStateChange);
      window.removeEventListener('load', onReady);
      if (observer) observer.disconnect();
      observer = null;
      observerStarted = false;
      if (fillTimer) clearTimeout(fillTimer);
      pendingRevealTimers.forEach(function (id) {
        clearTimeout(id);
      });
      pendingRevealTimers = [];
      delete window.__readestAutofillInstalled;
      delete window.__readestAutofill;
    },
  };

  startObserver();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady);
    document.addEventListener('readystatechange', onReadyStateChange);
  } else {
    tryAutofill();
  }
  window.addEventListener('load', onReady);
})(__READEST_AUTOFILL_CONFIG__);
