import { stubTranslation as _ } from '@/utils/misc';
import { normalizeToShortLang } from '@/utils/lang';
import { TranslationProvider } from '../types';

const CLIENTS5_URL = 'https://clients5.google.com/translate_a/t';
const MAX_CONCURRENT = 4;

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

export const googleAltProvider: TranslationProvider = {
  name: 'google-alt',
  label: _('Google Translate (Mirror)'),
  preservesMarkup: false,
  translate: async (text: string[], sourceLang: string, targetLang: string): Promise<string[]> => {
    if (!text.length) return [];
    const sl = normalizeToShortLang(sourceLang).toLowerCase() || 'auto';
    const tl = normalizeToShortLang(targetLang).toLowerCase() || 'en';
    const results = [...text];

    await Promise.all(
      text.map(async (line, idx) => {
        if (!line?.trim().length) return;
        const url = new URL(CLIENTS5_URL);
        url.searchParams.set('client', 'dict-chrome-ex');
        url.searchParams.set('sl', sl);
        url.searchParams.set('tl', tl);
        url.searchParams.set('q', line);

        const resp = await withLimit(() => window.fetch(url.toString()));
        if (!resp.ok) {
          throw new Error(`Google Mirror failed with status ${resp.status}`);
        }
        const data = (await resp.json()) as unknown;
        if (Array.isArray(data) && data.length > 0) {
          const first = data[0];
          if (typeof first === 'string') {
            results[idx] = first;
          } else if (Array.isArray(first) && typeof first[0] === 'string') {
            results[idx] = first[0];
          }
        }
      }),
    );
    return results;
  },
};
