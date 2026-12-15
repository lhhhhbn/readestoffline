import { stubTranslation as _ } from '@/utils/misc';
import { normalizeToShortLang } from '@/utils/lang';
import { TranslationProvider } from '../types';

const LINGVA_INSTANCES = [
  'https://lingva.ml',
  'https://lingva.lunar.icu',
  'https://translate.plausibility.cloud',
] as const;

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
  if (!lower || lower === 'auto') return 'auto';
  if (lower === 'zh-cn' || lower === 'zh-hans') return 'zh';
  if (lower === 'zh-tw' || lower === 'zh-hant' || lower === 'zh-hk') return 'zh_HANT';
  return normalizeToShortLang(lang).toLowerCase();
};

const translateOne = async (line: string, src: string, tgt: string): Promise<string> => {
  let lastError: unknown;
  const encoded = encodeURIComponent(line);
  for (const base of LINGVA_INSTANCES) {
    try {
      const resp = await withLimit(() => window.fetch(`${base}/api/v1/${src}/${tgt}/${encoded}`));
      if (!resp.ok) {
        lastError = new Error(`Lingva (${base}) HTTP ${resp.status}`);
        continue;
      }
      const data = (await resp.json()) as { translation?: string };
      if (data?.translation) return data.translation;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Lingva translation failed');
};

export const lingvaProvider: TranslationProvider = {
  name: 'lingva',
  label: _('Lingva Translate (Free)'),
  preservesMarkup: false,
  translate: async (text: string[], sourceLang: string, targetLang: string): Promise<string[]> => {
    if (!text.length) return [];
    const src = mapLang(sourceLang);
    const tgt = mapLang(targetLang);
    const results = [...text];
    await Promise.all(
      text.map(async (line, idx) => {
        if (!line?.trim().length) return;
        results[idx] = await translateOne(line, src, tgt);
      }),
    );
    return results;
  },
};
