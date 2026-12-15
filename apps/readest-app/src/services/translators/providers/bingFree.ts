import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';
import { stubTranslation as _ } from '@/utils/misc';
import { normalizeToShortLang } from '@/utils/lang';
import { TranslationProvider } from '../types';
import { splitTextIntoChunks } from '../utils';
import { BING_USER_AGENT, BingAuthParams, parseBingAuthParams } from './azureShared';

const CN_BING_ORIGIN = 'https://cn.bing.com';
const CN_BING_TRANSLATOR_URL = `${CN_BING_ORIGIN}/translator`;
const CN_BING_TRANSLATE_URL = `${CN_BING_ORIGIN}/ttranslatev3`;
const MAX_CHARS_PER_REQUEST = 1000;
const MAX_CONCURRENT = 6;

const CN_BING_HEADERS = {
  'Content-Type': 'application/x-www-form-urlencoded',
  'User-Agent': BING_USER_AGENT,
  Referer: CN_BING_TRANSLATOR_URL,
};

let cachedAuth: BingAuthParams | null = null;
let authPromise: Promise<BingAuthParams> | null = null;
let activeRequests = 0;
const requestQueue: Array<() => void> = [];

const httpFetch = (input: string, init?: RequestInit) =>
  isTauriAppPlatform() ? tauriFetch(input, init) : window.fetch(input, init);

async function withRequestLimit<T>(task: () => Promise<T>): Promise<T> {
  if (activeRequests < MAX_CONCURRENT) {
    activeRequests++;
  } else {
    await new Promise<void>((resolve) => requestQueue.push(resolve));
  }
  try {
    return await task();
  } finally {
    const next = requestQueue.shift();
    if (next) next();
    else activeRequests--;
  }
}

const mapBingLang = (lang: string): string => {
  const normalized = lang ? normalizeToShortLang(lang) : '';
  if (!normalized || normalized.toLowerCase() === 'auto') return 'auto-detect';
  return normalized;
};

async function fetchAuthParams(): Promise<BingAuthParams> {
  const resp = await withRequestLimit(() =>
    httpFetch(CN_BING_TRANSLATOR_URL, {
      method: 'GET',
      headers: { 'User-Agent': BING_USER_AGENT },
    }),
  );
  if (!resp.ok) {
    throw new Error(`Bing CN auth failed with status ${resp.status}`);
  }
  return parseBingAuthParams(await resp.text(), Date.now());
}

async function getAuthParams(): Promise<BingAuthParams> {
  if (cachedAuth && cachedAuth.expiresAt > Date.now()) {
    return cachedAuth;
  }
  authPromise ??= fetchAuthParams()
    .then((auth) => {
      cachedAuth = auth;
      return auth;
    })
    .finally(() => {
      authPromise = null;
    });
  return authPromise;
}

async function translateChunk(
  chunk: string,
  fromLang: string,
  toLang: string,
  retryAuth = true,
): Promise<string> {
  const auth = await getAuthParams();
  const query = new URLSearchParams({
    isVertical: '1',
    IG: auth.ig,
    IID: `${auth.iid}.1`,
  });
  const body = new URLSearchParams({
    fromLang,
    text: chunk,
    to: toLang,
    token: auth.token,
    key: auth.key,
  });

  const resp = await withRequestLimit(() =>
    httpFetch(`${CN_BING_TRANSLATE_URL}?${query.toString()}`, {
      method: 'POST',
      headers: CN_BING_HEADERS,
      body: body.toString(),
    }),
  );
  if (!resp.ok) {
    throw new Error(`Bing CN Translate failed with status ${resp.status}`);
  }

  const data = await resp.json().catch(() => {
    throw new Error('Bing CN Translate failed: malformed response');
  });
  const statusCode = typeof data?.statusCode === 'number' ? data.statusCode : null;
  if (statusCode !== null && statusCode !== 200) {
    if (statusCode === 205 && retryAuth) {
      if (cachedAuth?.token === auth.token) cachedAuth = null;
      return translateChunk(chunk, fromLang, toLang, false);
    }
    throw new Error(`Bing CN Translate failed with status ${statusCode}`);
  }

  if (Array.isArray(data) && data.length > 0 && data[0]?.translations?.[0]?.text) {
    return data[0].translations[0].text;
  }
  return chunk;
}

export const bingFreeProvider: TranslationProvider = {
  name: 'bing-free',
  label: _('Bing Translate (CN Free)'),
  preservesMarkup: true,
  translate: async (text: string[], sourceLang: string, targetLang: string): Promise<string[]> => {
    if (!text.length) return [];
    const fromLang = mapBingLang(sourceLang);
    const toLang = normalizeToShortLang(targetLang) || 'zh-Hans';

    const results: string[] = [...text];
    await Promise.all(
      text.map(async (line, idx) => {
        if (!line?.trim().length) return;
        const translated = await Promise.all(
          splitTextIntoChunks(line, MAX_CHARS_PER_REQUEST).map((chunk) =>
            translateChunk(chunk, fromLang, toLang),
          ),
        );
        results[idx] = translated.join('');
      }),
    );
    return results;
  },
};
