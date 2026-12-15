import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';
import { stubTranslation as _ } from '@/utils/misc';
import { normalizeToShortLang } from '@/utils/lang';
import { TranslationProvider } from '../types';
import { splitTextIntoChunks } from '../utils';

const VOLC_TRANSLATE_URL = 'https://translate.volcengine.com/crx/translate/v1';
const MAX_CHARS_PER_REQUEST = 1500;
const MAX_CONCURRENT = 5;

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

const mapVolcLang = (lang: string, isSource: boolean): string => {
  const lower = lang.trim().toLowerCase();
  if (!lower || lower === 'auto') return isSource ? 'detect' : 'zh';
  if (lower === 'zh-cn' || lower === 'zh-hans' || lower === 'zh') return 'zh';
  if (lower === 'zh-tw' || lower === 'zh-hant' || lower === 'zh-hk') return 'zh-Hant';
  return normalizeToShortLang(lang).toLowerCase();
};

async function translateChunk(chunk: string, from: string, to: string): Promise<string> {
  const resp = await withLimit(() =>
    httpFetch(VOLC_TRANSLATE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      body: JSON.stringify({
        source_language: from,
        target_language: to,
        text: chunk,
      }),
    }),
  );

  if (!resp.ok) {
    throw new Error(`Volcengine Translate failed with status ${resp.status}`);
  }

  const data = (await resp.json().catch(() => null)) as {
    translation?: string;
    base_resp?: { status_code?: number; status_message?: string };
  } | null;

  if (!data || typeof data.translation !== 'string') {
    const errMsg = data?.base_resp?.status_message || 'malformed response';
    throw new Error(`Volcengine Translate failed: ${errMsg}`);
  }

  return data.translation || chunk;
}

export const volcengineProvider: TranslationProvider = {
  name: 'volcengine',
  label: _('Volcengine Translate (CN Free)'),
  preservesMarkup: false,
  translate: async (text: string[], sourceLang: string, targetLang: string): Promise<string[]> => {
    if (!text.length) return [];
    const from = mapVolcLang(sourceLang, true);
    const to = mapVolcLang(targetLang, false);
    const results = [...text];

    await Promise.all(
      text.map(async (line, idx) => {
        if (!line?.trim().length) return;
        const translated = await Promise.all(
          splitTextIntoChunks(line, MAX_CHARS_PER_REQUEST).map((chunk) =>
            translateChunk(chunk, from, to),
          ),
        );
        results[idx] = translated.join('');
      }),
    );
    return results;
  },
};
