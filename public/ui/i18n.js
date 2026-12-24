// Translations for server and browser: the languages, choosing one, and t(key, params).
/** The languages, English (the source) first. Code: the name shown in the language picker. */
export const LANGUAGES = Object.freeze({
  en: 'English', es: 'Español', fr: 'Français', pt: 'Português', it: 'Italiano',
  de: 'Deutsch', sv: 'Svenska', da: 'Dansk', hi: 'हिन्दी', pl: 'Polski',
});
export const SOURCE = 'en';
/** The cookie the footer's language picker sets (for the app's host; one year). */
export const COOKIE = 'ui_lang';

const RTL = new Set(['ar', 'fa', 'he', 'ur', 'ps', 'sd', 'yi', 'dv', 'ug', 'ckb']);

/** 'ltr' or 'rtl', for <html dir>. */
export function dirOf(lang) {
  return RTL.has(String(lang || '').toLowerCase().split('-')[0]) ? 'rtl' : 'ltr';
}

/** The supported language a tag such as 'pt-BR', 'PT' or 'es-419' stands for, or null. */
export function matchLanguage(tag, supported = Object.keys(LANGUAGES)) {
  if (typeof tag !== 'string') return null;
  const t = tag.trim().toLowerCase();
  if (!t) return null;
  if (supported.includes(t)) return t;
  const base = t.split(/[-_]/)[0];
  return supported.includes(base) ? base : null;
}

/** The languages of an Accept-Language header, best first: 'es-ES,es;q=0.9,en;q=0.5' -> ['es-ES', 'es', 'en']. */
export function parseAcceptLanguage(header) {
  if (typeof header !== 'string') return [];
  return header.split(',')
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const weight = q ? Number(q.slice(2)) : 1;
      return { tag: tag.trim(), weight: Number.isFinite(weight) ? weight : 0, i };
    })
    .filter((x) => x.tag && x.tag !== '*' && x.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.i - b.i)
    .map((x) => x.tag);
}

/**
 * The first supported language among the candidates, in the order translations.md gives (address, picker cookie,
 * the person's language, the browser's languages); English when none is. A candidate may be a tag, an array of tags
 * (navigator.languages) or a whole Accept-Language header.
 */
export function pickLanguage(candidates, supported = Object.keys(LANGUAGES)) {
  for (const c of candidates || []) {
    const tags = Array.isArray(c) ? c : (typeof c === 'string' && c.includes(',') || /;q=/.test(c || '')) ? parseAcceptLanguage(c) : [c];
    for (const tag of tags) {
      const lang = matchLanguage(tag, supported);
      if (lang) return lang;
    }
  }
  return supported.includes(SOURCE) ? SOURCE : supported[0];
}

/** The header a page's own API calls carry, so the server answers in the page's language. */
export const HEADER = 'X-UI-Lang';

/** Headers for fetch(): { 'X-UI-Lang': <the page's lang> } (browser), merged into other headers. */
export function langHeaders(headers = {}, lang = typeof document !== 'undefined' ? document.documentElement.lang : '') {
  return lang ? { ...headers, [HEADER]: lang } : { ...headers };
}

/** The value of the language picker's cookie in a Cookie header (server) or document.cookie (browser), or null. */
export function cookieLanguage(cookieHeader) {
  const m = /(?:^|;\s*)ui_lang=([A-Za-z-]{2,12})(?:;|$)/.exec(String(cookieHeader || ''));
  return m ? m[1] : null;
}

/**
 * A function t(key, params) for one language. messages: that language's locales/<lang>.json; fallback: en.json.
 * A plural text has a key per CLDR category ('<key>.one', '<key>.other', ...): t('<key>', { count }) picks it.
 * {name} placeholders are replaced from params; numbers are formatted for the language. A key missing everywhere
 * returns the key itself, so it shows up (check-locales.mjs fails on it before that).
 */
export function translator(lang, messages, fallback = {}) {
  const own = messages || {};
  const plural = new Intl.PluralRules(lang);
  const number = new Intl.NumberFormat(lang);
  const find = (key) => (Object.prototype.hasOwnProperty.call(own, key) ? own[key]
    : Object.prototype.hasOwnProperty.call(fallback, key) ? fallback[key] : undefined);
  return function t(key, params) {
    let text;
    if (params && typeof params.count === 'number') {
      text = find(`${key}.${plural.select(params.count)}`);
      if (text === undefined) text = find(`${key}.other`);
    }
    if (text === undefined) text = find(key);
    if (text === undefined) return key;
    if (!params) return text;
    return text.replace(/\{([A-Za-z0-9_]+)\}/g, (whole, name) => {
      if (!Object.prototype.hasOwnProperty.call(params, name)) return whole;
      const v = params[name];
      return typeof v === 'number' ? number.format(v) : String(v);
    });
  };
}
