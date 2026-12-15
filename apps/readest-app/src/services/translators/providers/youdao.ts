import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';
import { stubTranslation as _ } from '@/utils/misc';
import { normalizeToShortLang } from '@/utils/lang';
import { TranslationProvider } from '../types';
import { splitTextIntoChunks } from '../utils';

const YOUDAO_JSONAPI_URL = 'https://dict.youdao.com/jsonapi_s';
const YOUDAO_MOBILE_URL = 'https://m.youdao.com/translate';
const MAX_CHARS_PER_REQUEST = 800;
const MAX_CONCURRENT = 4;

let active = 0;
const queue: Array<() => void> = [];

const httpFetch = (input: string, init?: RequestInit) =>
  isTauriAppPlatform() ? tauriFetch(input, init) : window.fetch(input, init);

const withLimit = async <T>(fn: () => Promise<T>): Promise<T> => {
  if (active < MAX_CONCURRENT) {
    active++;
  } else {
    await new Promise<void>((resolve) => queue.push(resolve));
  }
  try {
    return await fn();
  } finally {
    const next = queue.shift();
    if (next) next();
    else active--;
  }
};

const mapYoudaoPair = (sourceLang: string, targetLang: string): { le: string; type: string } => {
  const s = normalizeToShortLang(sourceLang).toLowerCase();
  const t = normalizeToShortLang(targetLang).toLowerCase();
  const isZh = (code: string) => code.startsWith('zh');

  if (isZh(t)) {
    if (s === 'ja') return { le: 'jap', type: 'JA2ZH_CN' };
    if (s === 'ko') return { le: 'ko', type: 'KR2ZH_CN' };
    if (s === 'fr') return { le: 'fr', type: 'FR2ZH_CN' };
    if (s === 'de') return { le: 'de', type: 'DE2ZH_CN' };
    if (s === 'ru') return { le: 'ru', type: 'RU2ZH_CN' };
    if (s === 'es') return { le: 'es', type: 'SP2ZH_CN' };
    return { le: 'en', type: 'AUTO' };
  }
  if (isZh(s)) {
    if (t === 'en') return { le: 'en', type: 'ZH_CN2EN' };
    if (t === 'ja') return { le: 'jap', type: 'ZH_CN2JA' };
    if (t === 'ko') return { le: 'ko', type: 'ZH_CN2KR' };
    if (t === 'fr') return { le: 'fr', type: 'ZH_CN2FR' };
    if (t === 'de') return { le: 'de', type: 'ZH_CN2DE' };
    if (t === 'ru') return { le: 'ru', type: 'ZH_CN2RU' };
    if (t === 'es') return { le: 'es', type: 'ZH_CN2SP' };
  }
  return { le: 'en', type: 'AUTO' };
};

async function translateViaJsonApi(chunk: string, le: string): Promise<string | null> {
  const url = new URL(YOUDAO_JSONAPI_URL);
  url.searchParams.set('doctype', 'json');
  url.searchParams.set('jsonversion', '4');
  url.searchParams.set('le', le);
  url.searchParams.set('q', chunk);

  const resp = await withLimit(() =>
    httpFetch(url.toString(), {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    }),
  );
  if (!resp.ok) return null;

  const data = (await resp.json().catch(() => null)) as {
    fanyi?: { tran?: string };
    ec?: {
      word?: Array<{
        trs?: Array<{ tr?: Array<{ l?: { i?: string[] } }> }>;
      }>;
    };
  } | null;

  if (data?.fanyi?.tran) {
    return data.fanyi.tran;
  }
  // Single word lookup fallback from dict entry
  const firstDef = data?.ec?.word?.[0]?.trs?.[0]?.tr?.[0]?.l?.i?.[0];
  if (typeof firstDef === 'string' && firstDef.trim()) {
    return firstDef.trim();
  }
  return null;
}

async function translateViaMobileWeb(chunk: string, type: string): Promise<string> {
  const resp = await withLimit(() =>
    httpFetch(YOUDAO_MOBILE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
      },
      body: new URLSearchParams({
        inputtext: chunk,
        type,
      }).toString(),
    }),
  );
  if (!resp.ok) {
    throw new Error(`Youdao Translate failed with status ${resp.status}`);
  }
  const html = await resp.text();
  const match = html.match(/<ul id="translateResult">\s*<li>([\s\S]*?)<\/li>/);
  if (!match?.[1]) {
    throw new Error('Youdao Translate returned empty result');
  }
  return match[1].trim();
}

async function translateChunk(
  chunk: string,
  sourceLang: string,
  targetLang: string,
): Promise<string> {
  const { le, type } = mapYoudaoPair(sourceLang, targetLang);
  const fromJson = await translateViaJsonApi(chunk, le).catch(() => null);
  if (fromJson) return fromJson;
  return translateViaMobileWeb(chunk, type);
}

export const youdaoProvider: TranslationProvider = {
  name: 'youdao',
  label: _('Youdao Translate (CN Free)'),
  preservesMarkup: false,
  translate: async (text: string[], sourceLang: string, targetLang: string): Promise<string[]> => {
    if (!text.length) return [];
    const results = [...text];

    await Promise.all(
      text.map(async (line, idx) => {
        if (!line?.trim().length) return;
        const translated = await Promise.all(
          splitTextIntoChunks(line, MAX_CHARS_PER_REQUEST).map((chunk) =>
            translateChunk(chunk, sourceLang, targetLang),
          ),
        );
        results[idx] = translated.join('');
      }),
    );
    return results;
  },
};
