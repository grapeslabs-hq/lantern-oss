// The server side of the translations: the request's language and t() over locales/<code>.json.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AsyncLocalStorage } from 'node:async_hooks'

const NEEDS = ['LANGUAGES', 'SOURCE', 'pickLanguage', 'cookieLanguage', 'matchLanguage', 'translator', 'dirOf']

/**
 * Options:
 *   core     the ui-i18n.js module (import * as core from './ui-i18n.js')
 *   locales  the folder that holds <code>.json: a path or a file: URL (new URL('../locales/', import.meta.url))
 *   log      where a missing or broken locale file is reported (default console). Such a file falls back to English
 *            rather than stopping the server; check-locales.mjs fails the app's tests on one.
 */
export function createI18n({ core, locales, log = console } = {}) {
  if (!core || NEEDS.some((k) => core[k] === undefined)) throw new TypeError(`createI18n needs core: the ui-i18n.js module (${NEEDS.join(', ')})`)
  if (!locales) throw new TypeError('createI18n needs locales: the folder of <code>.json files')
  const { LANGUAGES, SOURCE, pickLanguage, cookieLanguage, matchLanguage, translator, dirOf } = core
  const dir = locales instanceof URL || String(locales).startsWith('file:') ? fileURLToPath(locales) : String(locales)
  const codes = Object.keys(LANGUAGES)

  const load = (code) => {
    try {
      const m = JSON.parse(readFileSync(join(dir, `${code}.json`), 'utf8'))
      if (m && typeof m === 'object' && !Array.isArray(m)) return m
      throw new Error('not a JSON object')
    } catch (e) {
      log.error?.(`locales/${code}.json: ${e.message}`)
      return {}
    }
  }
  const messages = Object.fromEntries(codes.map((code) => [code, load(code)]))
  const translators = new Map(codes.map((code) => [code, translator(code, messages[code], messages[SOURCE])]))

  /** One of the languages for a tag such as 'pt-BR' or 'DE', else English. */
  const supported = (lang) => matchLanguage(lang, codes) || SOURCE
  /** t(key, params) in one language (a tag is matched: 'pt-BR' is Portuguese; anything else is English). */
  const translatorFor = (lang) => translators.get(supported(lang))

  // The language of the request being handled, set once per request by withLanguage().
  const current = new AsyncLocalStorage()
  /** Runs fn with lang as the current language: t() anywhere below it, sync or async, answers in it. */
  const withLanguage = (lang, fn) => current.run(supported(lang), fn)
  const currentLanguage = () => current.getStore() || SOURCE
  /** t(key, params) in the language of the current request. */
  const t = (key, params) => translatorFor(currentLanguage())(key, params)

  /**
   * The language of a request. `address`: the language the page's address names (addressLanguage()); `language`:
   * the person's saved language; `locale`: another preference (a tag,
   * ). The app passes them from wherever it keeps them (a session, a user record).
   */
  function requestLanguage(req, { address = null, language = null, locale = null } = {}) {
    const h = req?.headers || {}
    return pickLanguage([address, h['x-ui-lang'], cookieLanguage(h.cookie), language, locale, h['accept-language']], codes)
  }

  /** The language of a landing address: '/de/' -> 'de'. English is '/', so '/en/' is not one. */
  function addressLanguage(pathname) {
    const m = /^\/([a-z]{2})\/$/.exec(String(pathname || ''))
    return m && m[1] !== SOURCE && translators.has(m[1]) ? m[1] : null
  }

  /**
   * A public page's address split into its language and the English address: '/de/about' -> ['de', '/about'],
   * '/de/' -> ['de', '/'], '/about' -> ['en', '/about']. English has no prefix, so '/en/about' stays English's
   * '/en/about' (the app decides whether that page exists).
   */
  function splitAddress(pathname) {
    const p = String(pathname || '/')
    const m = /^\/([a-z]{2})(\/.*)$/.exec(p)
    return m && m[1] !== SOURCE && translators.has(m[1]) ? [m[1], m[2]] : [SOURCE, p]
  }
  /** The address of a page in a language: localPath('de', '/about') -> '/de/about', localPath('en', '/') -> '/'. */
  const localPath = (lang, p = '/') => (translators.has(lang) && lang !== SOURCE ? `/${lang}${p}` : p)

  /**
   * Express middleware: req.lang and req.t, and the rest of the request runs in that language (t() works anywhere).
   * person(req) returns { language, locale } for a signed-in person (or nothing); address(req) the address language.
   */
  function middleware({ person, address } = {}) {
    return (req, res, next) => {
      const lang = requestLanguage(req, { ...(person?.(req) || {}), address: address ? address(req) : null })
      req.lang = lang
      req.t = translatorFor(lang)
      withLanguage(lang, next)
    }
  }

  return {
    codes, source: SOURCE, messages, dirOf, supported, translatorFor, withLanguage, currentLanguage, t, requestLanguage,
    addressLanguage, splitAddress, localPath, middleware,
    /** The landing address of a language: '/' for English, '/de/' for German. */
    landingPath: (lang) => (translators.has(lang) && lang !== SOURCE ? `/${lang}/` : '/'),
  }
}

/**
 * The headers of an answer whose language depends on the request: Content-Language, and Vary on what chose it (merge
 * any Vary the app sends as well).
 */
export const languageHeaders = (lang) => ({ 'Content-Language': lang, Vary: 'Cookie, Accept-Language, X-UI-Lang' })

/**
 * The Set-Cookie value the footer's picker would set (ui_lang, this host, one year, readable by the page): for a
 * server that changes the language itself, such as an /<lang>/ address chosen on purpose.
 */
export function languageCookie(lang, { secure = false } = {}) {
  if (!/^[a-z]{2}(-[A-Za-z0-9]{2,8})?$/.test(String(lang))) throw new TypeError(`not a language: ${JSON.stringify(lang)}`)
  return `ui_lang=${lang}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`
}
