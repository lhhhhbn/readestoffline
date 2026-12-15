import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const AUTOFILL_SCRIPT_PATH = path.resolve(
  __dirname,
  '../../../../src-tauri/src/web_browser_autofill.js',
);
const AUTOFILL_SCRIPT_SOURCE = fs.readFileSync(AUTOFILL_SCRIPT_PATH, 'utf8');

interface AutofillConfig {
  enabled?: boolean;
  credentials?: Array<{ origin: string; username: string; password: string }>;
}

interface AutofillWindowApi {
  updateConfig: (cfg: AutofillConfig) => void;
  mergeConfig: (cfg: AutofillConfig) => void;
  mergeCredentials: (list: Array<{ origin: string; username: string; password: string }>) => void;
  tryAutofill: () => void;
  destroy?: () => void;
}

function getWindowRecord(): Record<string, unknown> {
  return window as unknown as Record<string, unknown>;
}

function teardownAutofill() {
  const rec = getWindowRecord();
  const api = rec['__readestAutofill'] as AutofillWindowApi | undefined;
  api?.destroy?.();
  delete rec['__readestAutofillInstalled'];
  delete rec['__readestAutofill'];
  delete rec['__readestAutofillBridge'];
}

function runAutofillScript(cfg: AutofillConfig) {
  const code = AUTOFILL_SCRIPT_SOURCE.replace('__READEST_AUTOFILL_CONFIG__', JSON.stringify(cfg));
  // Execute in global window context as WebView does.
  // eslint-disable-next-line no-eval
  (0, eval)(code);
}

function makeVisible(el: HTMLElement) {
  Object.defineProperty(el, 'getClientRects', {
    configurable: true,
    value: () => [{ width: 200, height: 32 }],
  });
  Object.defineProperty(el, 'offsetParent', {
    configurable: true,
    value: document.body,
  });
}

function makeFixedVisible(el: HTMLElement) {
  // Elements in `position: fixed` containers have `offsetParent === null` in real browsers.
  Object.defineProperty(el, 'getClientRects', {
    configurable: true,
    value: () => [{ width: 200, height: 32 }],
  });
  Object.defineProperty(el, 'offsetParent', {
    configurable: true,
    value: null,
  });
}

function makeHidden(el: HTMLElement) {
  el.style.display = 'none';
  Object.defineProperty(el, 'getClientRects', {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(el, 'offsetParent', {
    configurable: true,
    value: null,
  });
}

function buildZLibraryLoginForm(container: HTMLElement) {
  container.innerHTML = `
    <form data-action="login" method="POST" action="/login" accept-charset="UTF-8" id="loginForm">
      <div class="form-group">
        <input type="text" class="form-control validation-field" name="email" placeholder="Email">
        <div id="suggestion" class="email_suggestion"></div>
      </div>
      <div class="form-group" style="position: relative;">
        <input type="password" class="form-control form-control-password validation-field" name="password" placeholder="密码">
        <span class="glyphicon glyphicon-eye-close btn-show-password"></span>
      </div>
      <input type="hidden" name="site_mode" value="books">
      <div class="form-error validation-error"></div>
      <button type="submit" name="submit" value="true" class="btn btn-info btn-block">登录</button>
      <input type="hidden" name="action" value="login">
      <input type="hidden" name="redirectUrl" value="/">
    </form>
  `;
  const form = container.querySelector('#loginForm') as HTMLFormElement;
  const email = form.querySelector('input[name="email"]') as HTMLInputElement;
  const password = form.querySelector('input[name="password"]') as HTMLInputElement;
  const submitBtn = form.querySelector('button[type="submit"]') as HTMLButtonElement;
  return { form, email, password, submitBtn };
}

describe('web_browser_autofill.js', () => {
  const originalOpen = window.open;
  let openSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    teardownAutofill();
    document.body.innerHTML = '';

    openSpy = vi.fn(() => null);
    window.open = openSpy as unknown as typeof window.open;

    // jsdom defaults to http://localhost/; switch to https://zh.z101.by/login
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL('https://zh.z101.by/login?redirectUrl=%252F'),
    });
  });

  afterEach(() => {
    teardownAutofill();
    vi.useRealTimers();
    window.open = originalOpen;
    document.body.innerHTML = '';
  });

  it('attaches MutationObserver even when documentElement & body are null at script startup (Desktop WebView2)', async () => {
    const realDocEl = document.documentElement;
    const realBody = document.body;
    let domAvailable = false;
    let readyState: DocumentReadyState = 'loading';

    Object.defineProperty(document, 'documentElement', {
      configurable: true,
      get: () => (domAvailable ? realDocEl : null),
    });
    Object.defineProperty(document, 'body', {
      configurable: true,
      get: () => (domAvailable ? realBody : null),
    });
    Object.defineProperty(document, 'readyState', {
      configurable: true,
      get: () => readyState,
    });

    try {
      runAutofillScript({
        enabled: true,
        credentials: [
          { origin: 'https://zh.z101.by', username: 'reader@example.com', password: 'secret-pw' },
        ],
      });

      // Now parser creates documentElement/body and finishes DOMContentLoaded (no login form yet)
      domAvailable = true;
      readyState = 'interactive';
      document.dispatchEvent(new Event('DOMContentLoaded'));

      // Later user clicks "登录" and Z-Library dynamically injects #zlibrary-modal-auth
      const modal = document.createElement('div');
      modal.id = 'zlibrary-modal-auth';
      modal.className = 'modal fade in';
      const { email, password } = buildZLibraryLoginForm(modal);
      makeFixedVisible(email);
      makeFixedVisible(password);
      document.body.appendChild(modal);

      await vi.advanceTimersByTimeAsync(350);

      expect(email.value).toBe('reader@example.com');
      expect(password.value).toBe('secret-pw');
    } finally {
      Object.defineProperty(document, 'documentElement', {
        configurable: true,
        value: realDocEl,
      });
      Object.defineProperty(document, 'body', {
        configurable: true,
        value: realBody,
      });
      Object.defineProperty(document, 'readyState', {
        configurable: true,
        value: 'complete',
      });
    }
  });

  it('waits for hidden modal inputs to become visible instead of permanently skipping email autofill', async () => {
    const modal = document.createElement('div');
    modal.id = 'zlibrary-modal-auth';
    modal.className = 'modal fade';
    const { email, password } = buildZLibraryLoginForm(modal);
    makeHidden(email);
    makeHidden(password);
    document.body.appendChild(modal);

    runAutofillScript({
      enabled: true,
      credentials: [
        { origin: 'https://zh.z101.by', username: 'reader@example.com', password: 'secret-pw' },
      ],
    });

    await vi.advanceTimersByTimeAsync(300);
    // Still hidden -> should NOT have poisoned filledSet
    expect(email.value).toBe('');
    expect(password.value).toBe('');

    // Bootstrap modal transitions to visible
    email.style.display = '';
    password.style.display = '';
    makeFixedVisible(email);
    makeFixedVisible(password);
    modal.className = 'modal fade in';

    await vi.advanceTimersByTimeAsync(350);
    expect(email.value).toBe('reader@example.com');
    expect(password.value).toBe('secret-pw');
  });

  it('autofills on zh.z101.by using same-site credential saved on z101.by while preferring exact origin', () => {
    const { email, password } = buildZLibraryLoginForm(document.body);
    makeVisible(email);
    makeVisible(password);

    runAutofillScript({
      enabled: true,
      credentials: [
        { origin: 'https://z101.by', username: 'base@example.com', password: 'base-pw' },
      ],
    });

    expect(email.value).toBe('base@example.com');
    expect(password.value).toBe('base-pw');
  });

  it('never leaks HTTPS credentials to HTTP or across shared multi-tenant hosts', () => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL('http://zh.z101.by/login'),
    });
    const { email, password } = buildZLibraryLoginForm(document.body);
    makeVisible(email);
    makeVisible(password);

    runAutofillScript({
      enabled: true,
      credentials: [
        { origin: 'https://zh.z101.by', username: 'secure@example.com', password: 'secret' },
      ],
    });

    expect(email.value).toBe('');
    expect(password.value).toBe('');

    // Multi-tenant host isolation (a.github.io must not autofill b.github.io)
    teardownAutofill();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL('https://b.github.io/login'),
    });
    runAutofillScript({
      enabled: true,
      credentials: [{ origin: 'https://a.github.io', username: 'tenantA', password: 'pwA' }],
    });

    expect(email.value).toBe('');
    expect(password.value).toBe('');
  });

  it('triggers Desktop save prompt via native window.open (not broken hidden iframe) on Z-Library XHR submit', () => {
    const { form, email, password, submitBtn } = buildZLibraryLoginForm(document.body);
    makeFixedVisible(email);
    makeFixedVisible(password);

    runAutofillScript({ enabled: true, credentials: [] });

    // Even if the website overrides window.open later, saved nativeOpen still works.
    window.open = vi.fn(() => null) as unknown as typeof window.open;

    email.value = 'user@zlibrary.test';
    password.value = 'my-secret-123';

    // Simulate Z-Library disabling fields on submit and preventing native navigation
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      email.disabled = true;
      password.disabled = true;
    });

    submitBtn.click();
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    // Must NOT rely on hidden iframe (which WebView2 NavigationStarting & Android ignore)
    expect(document.querySelectorAll('iframe').length).toBe(0);

    // Must invoke original native window.open exactly once with credential/prompt sentinel
    expect(openSpy).toHaveBeenCalledTimes(1);
    const [promptUrl, target] = openSpy.mock.calls[0]!;
    expect(target).toBe('_blank');
    const parsed = new URL(promptUrl);
    expect(parsed.origin).toBe('https://readest-browser.invalid');
    expect(parsed.pathname).toBe('/credential/prompt');
    expect(parsed.searchParams.get('origin')).toBe('https://zh.z101.by');
    expect(parsed.searchParams.get('u')).toBe('user@zlibrary.test');
    expect(parsed.searchParams.get('p')).toBe('my-secret-123');
  });

  it('triggers Android native JavascriptInterface bridge instead of iframe or window.open', () => {
    const promptSavePassword = vi.fn();
    getWindowRecord()['__readestAutofillBridge'] = {
      promptSavePassword,
    };

    const { email, password, submitBtn } = buildZLibraryLoginForm(document.body);
    makeVisible(email);
    makeVisible(password);

    runAutofillScript({ enabled: true, credentials: [] });

    email.value = 'android@zlibrary.test';
    password.value = 'android-pw';
    submitBtn.click();

    expect(promptSavePassword).toHaveBeenCalledTimes(1);
    expect(promptSavePassword).toHaveBeenCalledWith(
      'https://zh.z101.by',
      'android@zlibrary.test',
      'android-pw',
    );
    expect(openSpy).not.toHaveBeenCalled();
    expect(document.querySelectorAll('iframe').length).toBe(0);
  });

  it('still captures password when user revealed it via Z-Library show-password toggle', () => {
    const { form, email, password, submitBtn } = buildZLibraryLoginForm(document.body);
    makeVisible(email);
    makeVisible(password);

    runAutofillScript({ enabled: true, credentials: [] });

    email.value = 'revealed@zlibrary.test';
    password.value = 'visible-pass';
    // User clicks eye icon, changing input type from password -> text
    password.type = 'text';

    form.addEventListener('submit', (e) => e.preventDefault());
    submitBtn.click();

    expect(openSpy).toHaveBeenCalledTimes(1);
    const parsed = new URL(openSpy.mock.calls[0]![0]);
    expect(parsed.searchParams.get('u')).toBe('revealed@zlibrary.test');
    expect(parsed.searchParams.get('p')).toBe('visible-pass');
  });

  it('captures on Enter pressed in email or password field and supports live credential merging', async () => {
    const { email, password } = buildZLibraryLoginForm(document.body);
    makeVisible(email);
    makeVisible(password);

    runAutofillScript({ enabled: true, credentials: [] });

    email.value = 'enter@zlibrary.test';
    password.value = 'enter-pass';
    email.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(openSpy).toHaveBeenCalledTimes(1);

    // After saving in the same session, host merges credentials -> re-submitting does not re-prompt
    const api = getWindowRecord()['__readestAutofill'] as AutofillWindowApi | undefined;
    expect(api).toBeDefined();
    api!.mergeCredentials([
      { origin: 'https://zh.z101.by', username: 'enter@zlibrary.test', password: 'enter-pass' },
    ]);

    // Mount a fresh form in the same session -> should autofill immediately
    document.body.innerHTML = '';
    const second = buildZLibraryLoginForm(document.body);
    makeVisible(second.email);
    makeVisible(second.password);
    await vi.advanceTimersByTimeAsync(300);

    expect(second.email.value).toBe('enter@zlibrary.test');
    expect(second.password.value).toBe('enter-pass');
  });

  it('autofills and captures login forms inside open Shadow DOM', () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const wrap = document.createElement('div');
    const { email, password, submitBtn } = buildZLibraryLoginForm(wrap);
    shadow.appendChild(wrap);
    document.body.appendChild(host);
    makeVisible(email);
    makeVisible(password);

    runAutofillScript({
      enabled: true,
      credentials: [
        { origin: 'https://zh.z101.by', username: 'shadow@example.com', password: 'shadow-pw' },
      ],
    });

    expect(email.value).toBe('shadow@example.com');
    expect(password.value).toBe('shadow-pw');

    // Change password and submit inside shadow root -> triggers save prompt
    password.value = 'shadow-pw-new';
    submitBtn.click();

    expect(openSpy).toHaveBeenCalledTimes(1);
    const parsed = new URL(openSpy.mock.calls[0]![0]);
    expect(parsed.searchParams.get('u')).toBe('shadow@example.com');
    expect(parsed.searchParams.get('p')).toBe('shadow-pw-new');
  });
});
