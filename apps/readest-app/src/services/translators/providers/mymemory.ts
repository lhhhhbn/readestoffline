import { stubTranslation as _ } from '@/utils/misc';
import { normalizeToShortLang } from '@/utils/lang';
import { TranslationProvider } from '../types';

const MYMEMORY_URL = 'https://api.mymemory.translated.net/get';
const MAX_CONCURRENT = 3;

let active = 0;
const queue: Array<() => void> = [];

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

const mapLang = (lang: string): string => {
  const lower = lang.trim().toLowerCase();
  if (!lower || lower === 'auto') return 'autodetect';
  if (lower === 'zh-cn' || lower === 'zh-hans' || lower === 'zh') return 'zh-CN';
  if (lower === 'zh-tw' || lower === 'zh-hant' || lower === 'zh-hk') return 'zh-TW';
  return normalizeToShortLang(lang).toLowerCase();
};

export const mymemoryProvider: TranslationProvider = {
  name: 'mymemory',
  label: _('MyMemory (Free)'),
  preservesMarkup: false,
  translate: async (text: string[], sourceLang: string, targetLang: string): Promise<string[]> => {
    if (!text.length) return [];
    const src = mapLang(sourceLang);
    const tgt = mapLang(targetLang);
    const results = [...text];

    await Promise.all(
      text.map(async (line, idx) => {
        if (!line?.trim().length) return;
        const url = new URL(MYMEMORY_URL);
        url.searchParams.set('q', line);
        url.searchParams.set('langpair', `${src}|${tgt}`);
        const resp = await withLimit(() => window.fetch(url.toString()));
        if (!resp.ok) {
          throw new Error(`MyMemory failed with status ${resp.status}`);
        }
        const data = (await resp.json()) as {
          responseData?: { translatedText?: string };
          responseStatus?: number;
        };
        const translated = data?.responseData?.translatedText;
        results[idx] = translated || line;
      }),
    );
    return results;
  },
};
