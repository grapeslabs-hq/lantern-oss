// Cookies (__Host- and Secure over HTTPS), the client address, the CSRF check and a small rate limiter.
/** Whether APP_ENV says this is the live server. */
export const onServer = (appEnv = process.env.APP_ENV) => String(appEnv || '').trim() === 'production'

/** A cookie's value in a Cookie header (URL-decoded; a value that does not decode is null), or null. */
export function cookieValue(header, name) {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=')
    if (i < 0 || part.slice(0, i).trim() !== name) continue
    try { return decodeURIComponent(part.slice(i + 1).trim()) } catch { return null }
  }
  return null
}

const NAME = /^[A-Za-z0-9_-]{1,64}$/
const SAME_SITE = new Set(['Strict', 'Lax'])

/**
 * Options:
 *   net         the net.js module (import * as net from './net.js'): proxyTrust and rateLimitKey
 *   cookie      the session cookie's base name, such as 'ignite_sid' (letters, digits, '_' and '-')
 *   maxAge      the session cookie's lifetime in seconds (default 30 days)
 *   sameSite    'Lax' (default: the cookie survives following a link to the app) or 'Strict'
 *   trustProxy  default process.env.TRUST_PROXY, else 'loopback'
 *   appEnv      default process.env.APP_ENV
 *   lookup      DNS lookup for a TRUST_PROXY host name (default node:dns/promises lookup, loaded on start())
 */
export function createSession({ net, cookie, maxAge = 30 * 86400, sameSite = 'Lax', trustProxy = process.env.TRUST_PROXY || 'loopback', appEnv = process.env.APP_ENV, lookup } = {}) {
  if (!net || typeof net.proxyTrust !== 'function' || typeof net.rateLimitKey !== 'function') throw new TypeError('createSession needs net: the net.js module (proxyTrust, rateLimitKey)')
  if (!NAME.test(String(cookie || ''))) throw new TypeError('createSession needs cookie: the session cookie\'s base name')
  if (!SAME_SITE.has(sameSite)) throw new TypeError("sameSite is 'Lax' or 'Strict'")
  const server = onServer(appEnv)
  let resolve = lookup
  const proxy = net.proxyTrust(trustProxy, { lookup: (...a) => resolve(...a) })

  /** Resolves TRUST_PROXY's host names now and every minute (a proxy's address may change). */
  async function start() {
    if (!resolve) resolve = (await import('node:dns/promises')).lookup
    await proxy.refresh()
    const timer = setInterval(() => proxy.refresh().catch(() => {}), 60e3)
    timer.unref?.()
    return () => clearInterval(timer)
  }

  const fromProxy = (req) => proxy.trusts(req.socket?.remoteAddress || '')
  /** The client's address: the last X-Forwarded-For entry from the trusted proxy, else the socket's. */
  function clientIp(req) {
    if (fromProxy(req)) {
      const parts = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean)
      if (parts.length) return parts[parts.length - 1]
    }
    return req.socket?.remoteAddress || 'unknown'
  }
  const isHttps = (req) => fromProxy(req) && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
  /** What a rate limit counts this request under: the client address, or the /64 of an IPv6 one. */
  const limitKey = (req) => net.rateLimitKey(clientIp(req))
  const secure = (req) => server || isHttps(req)
  /** A cookie's name for this request: __Host-<base> when Secure, else <base>. */
  const cookieName = (req, base) => (secure(req) ? `__Host-${base}` : base)
  const readCookie = (req, base) => cookieValue(req.headers.cookie, cookieName(req, base))

  /**
   * A Set-Cookie value: HttpOnly, SameSite, Path=/, Secure when secure(req), Max-Age when given (0 removes it). The
   * value is URL-encoded. `httpOnly: false` only for a cookie the page itself must read.
   */
  function setCookie(req, base, value, { maxAge: age, sameSite: site = sameSite, httpOnly = true } = {}) {
    if (!NAME.test(String(base || ''))) throw new TypeError(`cookie name ${JSON.stringify(base)}`)
    if (!SAME_SITE.has(site)) throw new TypeError("sameSite is 'Lax' or 'Strict'")
    const parts = [`${cookieName(req, base)}=${encodeURIComponent(String(value ?? ''))}`, 'Path=/']
    if (httpOnly) parts.push('HttpOnly')
    parts.push(`SameSite=${site}`)
    if (secure(req)) parts.push('Secure')
    if (age !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(age))}`)
    return parts.join('; ')
  }
  const clearCookie = (req, base, options = {}) => setCookie(req, base, '', { ...options, maxAge: 0 })

  return {
    proxy, start, fromProxy, clientIp, isHttps, limitKey, secure, cookieName, readCookie, setCookie, clearCookie,
    /** The session cookie: its name, its value in this request, the Set-Cookie that sets it, and the one that ends it. */
    name: (req) => cookieName(req, cookie),
    read: (req) => readCookie(req, cookie),
    set: (req, token, age = maxAge) => setCookie(req, cookie, token, { maxAge: age }),
    clear: (req) => clearCookie(req, cookie),
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** Whether the request carries an `Authorization: Bearer` header (an API client, not a page: no cookie, no CSRF). */
export const hasBearer = (req) => /^Bearer\s+\S/i.test(String(req.headers?.authorization || ''))

function originsOf(origin) {
  const list = (Array.isArray(origin) ? origin : [origin]).filter((o) => o !== undefined && o !== null && String(o).trim() !== '')
  return list.map((o) => {
    try { return new URL(String(o).trim()).origin } catch { throw new TypeError(`origin ${JSON.stringify(o)} is not an address`) }
  })
}

/**
 * The CSRF check for requests a cookie authenticates: a request that may change something (any method but GET, HEAD and OPTIONS) must come from the app's own pages.
 * Returns check(req): true when the request may go on, false when it must be refused (403).
 *
 *   1. GET, HEAD, OPTIONS, and a request exempt(req) says needs no check (an API route a Bearer token authenticates:
 *      `exempt: hasBearer`), pass.
 *   2. With `header` (a custom one the app's pages add to their API calls), a request without it
 *      fails: another site cannot send a custom header without a CORS preflight.
 *   3. Sec-Fetch-Site, when the browser sends it, must be `same-origin` (this also refuses other sites on the same parent
 *      domain, which are same-site but not same-origin).
 *   4. Origin, when sent, must be one of `origin` (default: PUBLIC_URL's origin, set by ui-routes); with no origin
 *      configured, its host must be the request's Host. `Origin: null` fails.
 *   5. A request with neither header passes only when `header` was required and sent; else it fails.
 *
 * Options:
 *   origin   the app's public origin(s): a URL or a list of them (default process.env.PUBLIC_URL)
 *   exempt   (req) => boolean: requests that need no check, such as hasBearer
 *   header   a header name the app's pages add to every write (optional)
 */
export function createCsrfCheck({ origin = process.env.PUBLIC_URL, exempt, header } = {}) {
  if (exempt !== undefined && typeof exempt !== 'function') throw new TypeError('exempt is a function (req) => boolean')
  if (header !== undefined && !/^[A-Za-z0-9-]{1,64}$/.test(String(header))) throw new TypeError(`header ${JSON.stringify(header)}`)
  const origins = originsOf(origin)
  const need = header ? String(header).toLowerCase() : ''
  return function check(req) {
    const method = String(req.method || 'GET').toUpperCase()
    if (SAFE_METHODS.has(method)) return true
    if (exempt && exempt(req)) return true
    const h = req.headers || {}
    if (need && !String(h[need] || '').trim()) return false
    const site = String(h['sec-fetch-site'] || '').trim().toLowerCase()
    if (site && site !== 'same-origin') return false
    const from = String(h.origin || '').trim()
    if (from) {
      if (from === 'null') return false
      if (origins.length) return origins.includes(from)
      try { return new URL(from).host === String(h.host || '').trim().toLowerCase() } catch { return false }
    }
    return site === 'same-origin' || Boolean(need)
  }
}

/**
 * A fixed-window rate limiter in memory, per key (build keys from session.limitKey(req), plus a username or a route).
 * The table is bounded: when it is full and a new key arrives, expired windows go first, then the oldest; it never
 * clears everything, so a flood of new keys (one per forged address) cannot reset the count of a client already being
 * counted. Two ways to use it:
 *   limited(key, max)        counts this request and says whether it is over max (every request counts)
 *   over(key, max), hit(key) check first and count only failures (failed sign-ins: a right password is never slowed)
 */
export function createRateLimiter({ windowMs = 60e3, maxKeys = 5000, now = Date.now } = {}) {
  const hits = new Map() // key -> { n, reset }
  function makeRoom(t) {
    for (const [k, v] of hits) if (t >= v.reset) hits.delete(k)
    for (const k of hits.keys()) { if (hits.size < maxKeys) break; hits.delete(k) }
  }
  const live = (key, t) => { const h = hits.get(key); return h && t < h.reset ? h : null }
  function hit(key) {
    const t = now()
    let h = live(key, t)
    if (!h) {
      hits.delete(key) // a restarted window goes to the end of the order
      if (hits.size >= maxKeys) makeRoom(t)
      h = { n: 0, reset: t + windowMs }
    }
    h.n++
    hits.set(key, h)
    return h.n
  }
  return {
    hit,
    /** Whether key has already been counted max times in its current window. */
    over: (key, max) => (live(key, now())?.n ?? 0) >= max,
    /** Counts one request for key; true when that makes it more than max in the current window. */
    limited: (key, max) => hit(key) > max,
    /** Seconds until key's window ends (for Retry-After), 0 when it has none. */
    retryAfter(key) { const t = now(); const h = live(key, t); return h ? Math.ceil((h.reset - t) / 1000) : 0 },
    /** Forgets key (a successful sign-in clears its failures). */
    reset: (key) => { hits.delete(key) },
    get size() { return hits.size },
  }
}
