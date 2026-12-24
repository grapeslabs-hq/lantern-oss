// The Lantern request handler. Everything it needs comes in through createApp(), so tests can run it with an in-memory
// database, a fake mailer and a clock of their own.
//
// The server never sees a key or anything written inside a Lantern: public/crypto.js seals it in the browser. What the
// server does: keep the sealed values, run the check-in clock (server/schedule.js), send the emails, and hand a trusted
// person the server's half of their key only once the Lantern is open, and only to the holder of the card.
import http from 'node:http'
import fs from 'node:fs'
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto'
import * as views from './views.js'
import { createAuth, safeNext } from './auth.js'
import { CHOICES, DEFAULTS, dueAt, graceEndsAt } from './schedule.js'
import { t, withLanguage, currentLanguage, requestLanguage, addressLanguage, matchLanguage, cookieLanguage, landingPath, CODES, SOURCE } from './i18n.js'
import { languageHeaders } from './lib/i18n-server.js'
import { securityHeaders } from './lib/security.js'
import { createRateLimiter, createCsrfCheck } from './lib/session.js'
import { sendProblem, wantsHtml } from './lib/problem.js'
import { createFiles } from './files.js'

// The files the browser loads: the app's own (public/) and the shared interface parts (public/ui/).
const STATIC = Object.fromEntries([
  ['style.css', 'text/css'], ['app.js', 'text/javascript'], ['crypto.js', 'text/javascript'], ['categories.js', 'text/javascript'],
  ['entry-files.js', 'text/javascript'], ['file-crypto.js', 'text/javascript'], ['file-types.js', 'text/javascript'], ['file-worker.js', 'text/javascript'],
  ['sha256.js', 'text/javascript'], ['theme.js', 'text/javascript'], ['lang.js', 'text/javascript'], ['tz.js', 'text/javascript'],
  ['passphrase.js', 'text/javascript'],
  // the words a passphrase is suggested from, one list per language (public/passphrase.js)
  ...CODES.map((code) => [`words/${code}.txt`, 'text/plain']),
  ['lantern.svg', 'image/svg+xml'], ['apple-touch-icon.png', 'image/png'],
  ...['i18n', 'account-menu', 'topbar', 'footer', 'dialog', 'settings', 'guide', 'sidebar-foot', 'error'].map((n) => [`ui/${n}.js`, 'text/javascript']),
  ...['landing', 'account-menu', 'topbar', 'footer', 'dialog', 'settings', 'guide', 'sidebar-foot', 'error'].map((n) => [`ui/${n}.css`, 'text/css']),
  ...CODES.map((code) => [`guide/${code}.json`, 'application/json']),
].map(([file, type]) => [`/${file}`, { body: fs.readFileSync(new URL(`../public/${file}`, import.meta.url)), type: type.startsWith('image/png') ? type : `${type}; charset=utf-8` }]))
// The User guide, one compiled file per language (guide/<code>.md, scripts/build-guide.mjs): /guide/<code>.json is what
// <ui-guide> fetches, and its `title` ("User guide · Lantern") is the /guide page's <title>.
const GUIDE_TITLES = Object.fromEntries(CODES.map((code) => [code, JSON.parse(STATIC[`/guide/${code}.json`].body).title]))
// The texts the app shows in the browser: /locales/<code>.json.
for (const code of CODES) STATIC[`/locales/${code}.json`] = { body: fs.readFileSync(new URL(`../locales/${code}.json`, import.meta.url)), type: 'application/json; charset=utf-8' }
// Revalidated on every load (no-cache + ETag): after an upgrade, pages never run yesterday's script against today's API.
for (const f of Object.values(STATIC)) f.etag = `"${createHash('sha256').update(f.body).digest('base64url').slice(0, 22)}"`

/** The session cookie's base name (server/ui-session.js makes it __Host-lantern_sid on a server or over HTTPS). */
export const SESSION_COOKIE = 'lantern_sid'
// The largest real request is one long entry, about 210 KB; a stalled caller holds no more than this per request.
const MAX_BODY = 256 * 1024
// Forms are tiny, and anyone may post one: little room for each, and not for long.
const MAX_FORM = 16 * 1024
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/
const ID = /^[A-Za-z0-9_-]{22}$/
const B64 = /^[A-Za-z0-9_-]+$/
const SEALED = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$/
export const LIMITS = Object.freeze({ entries: 500, contacts: 25, body: 200_000, name: 100, email: 254, relation: 60, sealedKey: 200 })
const WRONG_KEYS_PER_HOUR = 10
const WRONG_PROOFS_PER_HOUR = 10
/**
 * Invitation emails, counted over 24 hours however many people are deleted in between: per account, per address (across
 * every Lantern) and for the whole server, so that nobody can use it to mail strangers, or use up what the mail server
 * allows, which the owners' warnings need. The warnings and notices to owners are never counted here.
 */
export const INVITE_CAPS = Object.freeze({ owner: 10, address: 3, app: 500 })
const B64_43 = /^[A-Za-z0-9_-]{43}$/
/** A list of file ids as a saved entry sends them: distinct ids, not absurdly many; [] when left out; else null. */
const idList = (v) => (v === undefined ? [] : Array.isArray(v) && v.length <= 500 && v.every((x) => typeof x === 'string' && ID.test(x)) && new Set(v).size === v.length ? v : null)
const mb = (bytes) => Math.round((bytes / 1048576) * 10) / 10
const sealed = (v, max = LIMITS.body) => typeof v === 'string' && v.length <= max && SEALED.test(v)
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x))

/** The stored description of how a master key is sealed (public/crypto.js wrapMaster), or null when it is not one. */
export function validCrypto(c) {
  if (!c || typeof c !== 'object' || c.v !== 1 || !c.kdf || typeof c.kdf !== 'object') return null
  const { name, salt, iterations } = c.kdf
  if (name !== 'PBKDF2-SHA-256' || typeof salt !== 'string' || !B64.test(salt) || salt.length !== 22) return null
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 10_000_000) return null
  if (!sealed(c.passphrase, LIMITS.sealedKey) || !sealed(c.recovery, LIMITS.sealedKey)) return null
  return { v: 1, kdf: { name, salt, iterations }, passphrase: c.passphrase, recovery: c.recovery }
}

/**
 * `session`: lib/session.js createSession({ net, cookie: SESSION_COOKIE }) (server/index.js): whose X-Forwarded-*
 * to believe (TRUST_PROXY), the client address, and the cookies (__Host- and Secure in production and over HTTPS).
 * `config`: server/config.js readConfig().
 */
export function createApp({ db, mailer, config, session: cookies, scheduler, storage = null, files = createFiles({ db, ...(storage ? { storage } : {}), settings: config, log: console, now: Date.now }), log = console, now = Date.now, bodyMs = 30e3 }) {
  const PUBLIC_URL = config.publicUrl.replace(/\/+$/, '')
  const SESSION_S = Math.floor((config.sessionDays || 14) * 86400)
  // The headers of every answer (server/lib/security.js): a strict policy, nothing from anywhere else.
  const SECURITY_HEADERS = securityHeaders()
  /**
   * The two pages that handle files (/app and /k/<id>) also show the opened file from a blob: address. Uploads and
   * downloads go to this server's own /files/ addresses, which the shared policy already allows.
   */
  function pageHeaders(res, { files: handlesFiles = false } = {}) {
    if (handlesFiles && (files.enabled() || db.anyFiles())) res.setHeader('Content-Security-Policy', securityHeaders({ add: { 'img-src': ['blob:'], 'media-src': ['blob:'] } })['Content-Security-Policy'])
  }

  // ---- sessions: the cookie holds a random id; the account is read on every request, so a deleted one ends at once.
  function readSession(req) {
    const s = db.getSession(cookies.read(req))
    const user = s?.sub && db.user(s.sub)
    return user ? { sub: s.sub, csrf: s.csrf, name: user.name, fullName: user.name, username: user.email, email: user.email, language: user.language, tz: user.tz } : null
  }

  // ---- rate limits (server/ui-session.js createRateLimiter): a fixed window per key, keys from cookies.limitKey(req)
  // (an IPv6 client counts as its /64). A full table drops expired windows and then the oldest, never everything.
  const MAX_KEYS = 10_000
  const perMinute = createRateLimiter({ windowMs: 60e3, maxKeys: MAX_KEYS, now })
  const limited = (key, max = 30) => perMinute.limited(key, max)
  // Failures that lock something for an hour: wrong card keys (per person AND per caller: the address, and the account)
  // and wrong proofs of the master key (per Lantern). Only failures count (over, then hit). A stranger who has a card's
  // address can lock themselves out, not the person.
  const strikes = createRateLimiter({ windowMs: 3600e3, maxKeys: MAX_KEYS, now })
  const struck = (keys, max) => keys.some((k) => strikes.over(k, max))
  const strike = (keys) => { for (const k of keys) strikes.hit(k) }

  // ---- responses
  // (SECURITY_HEADERS are set on every response as it starts: the request handler at the end)
  function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'Cache-Control': 'no-store', ...headers })
    res.end(body)
  }
  const html = (res, status, page, headers = {}) => send(res, status, page, { 'Content-Type': 'text/html; charset=utf-8', ...languageHeaders(currentLanguage()), ...headers })
  const json = (res, status, value) => send(res, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8', 'Content-Language': currentLanguage() })
  // An API error: Problem Details (server/ui-problem.js), with `detail` the text for people, and Lantern's own `error` (a
  // code) and `message` kept as extension members, which is all public/app.js reads (with the status).
  const problemTo = (res, status, detail, extra) => sendProblem(res, status, undefined, detail, { extra, headers: { 'Content-Language': currentLanguage() } })
  const fail = (res, status, code, message) => problemTo(res, status, message, { error: code, message })
  const redirect = (res, location, cookies = []) => send(res, 303, '', { Location: location, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) })
  // The signed-in person as the pages show them: their name, the CSRF token of their forms and the account page.
  const viewer = (session) => session && { name: session.name, username: session.username, csrf: session.csrf, account: '/account' }
  const message = (res, session, title, text, status = 200) => { const p = views.messagePage({ user: viewer(session), title, message: text, status }); return html(res, p.status, p.html) }
  /**
   * An error answer: a browser (Accept: text/html, outside /api/) gets the error page
   * in the app's look; /api/ paths get Problem Details with Lantern's `error` and `message` (what public/app.js reads,
   * fail()); every other client gets plain Problem Details (server/ui-problem.js).
   */
  function errorAnswer(req, res, session, status) {
    const p = new URL(req.url, 'http://x').pathname
    if (!p.startsWith('/api/') && wantsHtml(req)) return html(res, status, views.errorPage({ status, user: viewer(session) }))
    if (p.startsWith('/api/')) return status >= 500 ? fail(res, status, 'internal', t('common.internal_error')) : fail(res, status, 'not_found', t('api.not_found'))
    return sendProblem(res, status, undefined, undefined, { headers: { 'Content-Language': currentLanguage() } })
  }

  /** The request's body as text; null when it is larger than `max`, cut off, or not all here within `bodyMs`. */
  async function readBody(req, max = MAX_BODY) {
    const chunks = []
    let size = 0
    const slow = setTimeout(() => { log.warn('lantern: a request body did not arrive in time, dropped'); req.destroy() }, bodyMs)
    try {
      // Too large is still read to its end, and thrown away: leaving the rest unread would wedge a connection Caddy reuses.
      for await (const c of req) {
        size += c.length
        if (size <= max) chunks.push(c)
      }
    } catch { return null } finally { clearTimeout(slow) }
    return size > max ? null : Buffer.concat(chunks).toString('utf8')
  }
  async function readForm(req) {
    if (!/^application\/x-www-form-urlencoded\b/i.test(req.headers['content-type'] || '')) return null
    const body = await readBody(req, MAX_FORM)
    return body === null ? null : new URLSearchParams(body)
  }
  async function readJson(req) {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return null
    const body = await readBody(req)
    if (body === null) return null
    try { const v = JSON.parse(body || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : null } catch { return null }
  }

  // Same origin (server/ui-session.js createCsrfCheck: Sec-Fetch-Site and Origin must say this app, PUBLIC_URL). On top of
  // it Lantern asks for the session's own CSRF token: in the form, or in X-Lantern-CSRF on an API call (which the shared
  // check also requires, so a call with that header and neither Origin nor Sec-Fetch-Site still reaches the token check).
  const sameOrigin = createCsrfCheck({ origin: PUBLIC_URL })
  const sameOriginApi = createCsrfCheck({ origin: PUBLIC_URL, header: 'x-lantern-csrf' })
  // Secrets compared in constant time: the CSRF token, a card's key check, the check-in link's token.
  const tokenEq = (a, b) => {
    const x = Buffer.from(String(a || ''))
    const y = Buffer.from(String(b || ''))
    return x.length > 0 && x.length === y.length && timingSafeEqual(x, y)
  }
  /** A form post: same origin and the session's CSRF token. */
  const formCsrfOk = (req, session, form) => sameOrigin(req) && tokenEq(form?.get('csrf'), session?.csrf)
  /** An API call that changes something: same origin and the CSRF token in X-Lantern-CSRF. */
  const apiCsrfOk = (req, session) => sameOriginApi(req) && tokenEq(req.headers['x-lantern-csrf'], session?.csrf)

  async function logout(req, res, session) {
    const form = await readForm(req)
    if (!session) return redirect(res, '/')
    if (!formCsrfOk(req, session, form)) return message(res, session, t('common.error_title'), t('common.page_expired'), 403)
    db.deleteSession(cookies.read(req))
    return redirect(res, '/', [cookies.clear(req)])
  }

  /** The footer's language picker, signed in: saved to the account (public/lang.js). */
  async function saveLanguage(req, res, session) {
    const form = await readForm(req)
    if (!form || !formCsrfOk(req, session, form)) return problemTo(res, 403, undefined, { saved: false })
    const language = String(form.get('language') || '')
    if (!CODES.includes(language)) return problemTo(res, 400, undefined, { saved: false })
    db.updateUser(session.sub, { language })
    const v = db.vaultOf(session.sub)
    if (v) db.touchOwner(v.id, { lang: language })
    return json(res, 200, { saved: true })
  }

  // ---- account pages (server/auth.js)
  const auth = createAuth({
    db, mailer, config, log,
    web: {
      cookies, html, redirect, limited, strikes, readForm, sameOrigin: (req) => sameOrigin(req), formCsrfOk: (req, s, f) => formCsrfOk(req, s, f),
      message, viewer, sessionSeconds: SESSION_S, query: (req) => new URL(req.url, 'http://x').searchParams,
      onDelete: () => void files.flushDeletes(),
    },
  })

  // ---- what the browser gets
  const vaultSummary = (v) => v && {
    state: v.state,
    ownerName: v.owner_name,
    checkinDays: v.checkin_days,
    graceDays: v.grace_days,
    waitDays: v.wait_days,
    allowRequests: !!v.allow_requests,
    lastCheckinAt: v.last_checkin_at,
    dueAt: dueAt(v),
    graceEndsAt: v.state === 'overdue' ? graceEndsAt(v) : null,
    opensAt: v.opens_at,
    waitReason: v.wait_reason,
    requestedBy: v.requested_by ? db.contact(v.requested_by)?.name ?? null : null,
    stateSince: v.state_since,
    createdAt: v.created_at,
    proof: !!v.proof_hash, // false until the owner unlocks the Lantern for the first time since proofs exist (public/app.js unlocked())
  }

  function fullVault(v) {
    const grants = db.grantsOfVault(v.id)
    return {
      // What is attached to which entry (ids and sealed sizes: names, types and keys are sealed inside the entry). Sent
      // whatever files.enabled says: the page must know an entry has files before it saves it (PUT /api/entries).
      files: db.filesOfVault(v.id).map((f) => ({ id: f.id, entry: f.entry_id, size: f.size })),
      vault: { ...vaultSummary(v), crypto: JSON.parse(v.crypto) },
      entries: db.entries(v.id).map((e) => ({ id: e.id, body: e.body, ownerKey: e.owner_key, audience: e.audience, grants: grants[e.id] || [], createdAt: e.created_at, updatedAt: e.updated_at })),
      contacts: db.contacts(v.id).map((c) => ({ id: c.id, name: c.name, email: c.email, relation: c.relation, ownerWrap: c.owner_wrap, cardWrap: c.card_wrap, accepted: !!c.accepted_at, acceptedAt: c.accepted_at, lastOpenedAt: c.last_opened_at, createdAt: c.created_at })),
      events: db.events(v.id, 60).map((e) => ({ kind: e.kind, contact: e.contact_name, detail: e.detail, at: e.at })),
      mail: mailer.enabled,
    }
  }

  const heldList = (sub) => db.heldBy(sub).map((h) => ({ id: h.id, ownerName: h.owner_name, state: h.state === 'open' ? 'open' : h.state === 'waiting' ? 'waiting' : 'closed', opensAt: h.state === 'waiting' ? h.opens_at : null }))

  function settingsFrom(body) {
    const pick = (v, list, dflt) => (list.includes(Number(v)) ? Number(v) : dflt)
    return {
      checkinDays: pick(body.checkinDays, CHOICES.checkin, DEFAULTS.checkin),
      graceDays: pick(body.graceDays, CHOICES.grace, DEFAULTS.grace),
      waitDays: pick(body.waitDays, CHOICES.wait, DEFAULTS.wait),
      allowRequests: body.allowRequests !== false,
    }
  }

  /** Grants as sent: { id: sealedKey } with valid ids and sealed values, or null. */
  function grantsFrom(g) {
    if (g === undefined) return {}
    if (!g || typeof g !== 'object' || Array.isArray(g)) return null
    const out = {}
    for (const [k, v] of Object.entries(g)) {
      if (!ID.test(k) || !sealed(v, LIMITS.sealedKey)) return null
      out[k] = v
    }
    return out
  }

  // ---- the owner's API
  /**
   * What cannot be undone (deleting a Lantern or a person, a new card, shorter periods, new keys) needs more than the
   * session: the proof of the master key, which the browser derives only once the owner has unlocked their Lantern
   * (public/crypto.js proofOf; the server keeps a hash of it). A stolen session alone cannot do any of these. Answers true
   * when the proof is right; otherwise it has answered the request. Ten wrong proofs an hour stop for the hour.
   */
  function proven(res, v, body) {
    const keys = [`proof:${v.id}`]
    if (struck(keys, WRONG_PROOFS_PER_HOUR)) { fail(res, 429, 'too_many', t('common.too_many')); return false }
    if (typeof body?.proof === 'string' && B64_43.test(body.proof) && db.proofOk(v.id, body.proof)) return true
    strike(keys)
    log.warn(`lantern: a change to Lantern ${v.id} was refused: no valid proof of the master key`)
    fail(res, 403, 'proof_required', t('api.proof_required'))
    return false
  }

  async function ownerApi(req, res, session, p, m) {
    let v = db.vaultOf(session.sub)
    const conflict = () => fail(res, 409, 'stale', t('api.stale'))
    const bad = () => fail(res, 400, 'invalid', t('api.invalid'))

    if (p === '/api/vault' && m === 'POST') {
      if (v) return fail(res, 409, 'exists', t('api.exists'))
      const body = await readJson(req)
      const crypto = validCrypto(body?.crypto)
      if (!crypto || (body.proof !== undefined && !(typeof body.proof === 'string' && B64_43.test(body.proof)))) return bad()
      const s = settingsFrom(body)
      const id = db.createVault({ sub: session.sub, name: clean(body.name, LIMITS.name) || session.fullName || session.name || session.username || '', email: session.email, lang: currentLanguage(), tz: session.tz, crypto, proof: body.proof, ...s })
      if (!s.allowRequests) db.setSettings(id, { name: db.vault(id).owner_name, ...s })
      log.log(`lantern: Lantern ${id} created`)
      return json(res, 201, fullVault(db.vault(id)))
    }
    if (!v) return fail(res, 404, 'no_vault', t('api.no_vault'))

    if (p === '/api/vault' && m === 'GET') {
      // "Your name" is filled from the profile only while it is empty: the full name (first, middle, surname), which the
      // key cards carry; the display name is only the first name.
      db.touchOwner(v.id, { name: session.fullName || null, email: session.email, lang: currentLanguage(), tz: session.tz })
      if (!v.owner_name && session.fullName) v = db.vault(v.id)
      // Being here is a check-in, unless it is waiting (the owner chooses) or open (closing it again is explicit).
      if (v.state === 'overdue' || (v.state === 'active' && now() - v.last_checkin_at > 3600e3)) v = await scheduler.checkIn(v)
      else v = scheduler.seen(v) // in waiting, seeing the date it opens is the warning
      return json(res, 200, fullVault(db.vault(v.id)))
    }
    if (p === '/api/vault' && m === 'DELETE') {
      const body = await readJson(req)
      if (body?.confirm !== 'delete') return bad()
      if (!proven(res, v, body)) return
      db.deleteVault(v.id)
      void files.flushDeletes()
      log.log(`lantern: Lantern ${v.id} deleted by its owner`)
      await scheduler.notifyOwner(v, 'deleted')
      return json(res, 200, { deleted: true })
    }
    // The proof of the master key, for a Lantern that was made before proofs existed: given once, the first time its owner
    // unlocks it. (Lanterns made now have it from the start.)
    if (p === '/api/vault/proof' && m === 'PUT') {
      const body = await readJson(req)
      if (typeof body?.proof !== 'string' || !B64_43.test(body.proof)) return bad()
      if (!db.setProof(v.id, body.proof)) return conflict()
      return json(res, 200, fullVault(db.vault(v.id)))
    }
    if (p === '/api/vault/settings' && m === 'PUT') {
      const body = await readJson(req)
      if (!body) return bad()
      const name = clean(body.name, LIMITS.name)
      if (!name) return fail(res, 400, 'name', t('api.name_required'))
      const s = settingsFrom(body)
      // A shorter check-in, grace or waiting period, or requests allowed, make it open sooner: proof and a notice to the owner.
      const sooner = s.checkinDays < v.checkin_days || s.graceDays < v.grace_days || s.waitDays < v.wait_days || (s.allowRequests && !v.allow_requests)
      if (sooner && !proven(res, v, body)) return
      db.setSettings(v.id, { name, ...s })
      if (sooner) await scheduler.notifyOwner(db.vault(v.id), 'opens_sooner')
      return json(res, 200, fullVault(db.vault(v.id)))
    }
    if (p === '/api/vault/crypto' && m === 'PUT') {
      const body = await readJson(req)
      const crypto = validCrypto(body?.crypto)
      if (!crypto || !['passphrase_changed', 'recovery_changed'].includes(body.kind)) return bad()
      if (!proven(res, v, body)) return
      db.setCrypto(v.id, crypto, body.kind)
      await scheduler.notifyOwner(v, 'keys_changed')
      return json(res, 200, fullVault(db.vault(v.id)))
    }
    if (p === '/api/vault/checkin' && m === 'POST') {
      await scheduler.checkIn(v)
      return json(res, 200, fullVault(db.vault(v.id)))
    }
    if (p === '/api/vault/open-now' && m === 'POST') {
      if (v.state !== 'waiting') return conflict()
      await scheduler.openNow(v)
      return json(res, 200, fullVault(db.vault(v.id)))
    }

    // entries
    const em = /^\/api\/entries\/([A-Za-z0-9_-]{22})$/.exec(p)
    if (em && m === 'PUT') {
      const body = await readJson(req)
      const grants = grantsFrom(body?.grants)
      if (!body || !grants || !sealed(body.body) || !sealed(body.ownerKey, LIMITS.sealedKey) || !['all', 'some'].includes(body.audience)) return bad()
      const exists = !!db.entry(v.id, em[1])
      if (!exists && db.countEntries(v.id) >= LIMITS.entries) return fail(res, 400, 'too_many', t('api.too_many_entries', { count: LIMITS.entries }))
      if (!exists && db.contact(em[1])) return bad()
      // Every grant names one of this Lantern's people; "all" means exactly all of them (else the page is out of date).
      const people = new Set(db.contacts(v.id).map((c) => c.id))
      const given = new Set(Object.keys(grants))
      if (![...given].every((id) => people.has(id))) return conflict()
      if (body.audience === 'all' && !sameSet(given, people)) return conflict()
      // Files: a save names every file the entry holds (`files`) and every one it takes out (`removeFiles`). A page that
      // does not know of one (another window added it, or an old script) is out of date: saving from it would seal the
      // entry without that file's key, and the file could never be opened again.
      const linked = db.filesOfEntry(v.id, em[1])
      if (linked.length && body.files === undefined) return conflict()
      const keepFiles = idList(body.files)
      const removeFiles = idList(body.removeFiles)
      if (!keepFiles || !removeFiles || removeFiles.some((id) => keepFiles.includes(id))) return bad()
      if (!linked.every((id) => keepFiles.includes(id) || removeFiles.includes(id)) || !removeFiles.every((id) => linked.includes(id))) return conflict()
      for (const id of keepFiles) {
        const f = db.file(id)
        if (!f || f.vault_id !== v.id || f.completed_at === null || (f.entry_id !== null && f.entry_id !== em[1])) return fail(res, 409, 'files_missing', t('api.upload_again'))
      }
      try {
        db.putEntry(v.id, { id: em[1], body: body.body, ownerKey: body.ownerKey, audience: body.audience, grants, keepFiles, removeFiles })
      } catch (e) {
        if (/UNIQUE|PRIMARY/.test(e.message)) return bad() // the id belongs to another Lantern
        throw e
      }
      if (removeFiles.length) void files.flushDeletes()
      return json(res, exists ? 200 : 201, fullVault(db.vault(v.id)))
    }
    if (em && m === 'DELETE') {
      if (!db.deleteEntry(v.id, em[1])) return fail(res, 404, 'not_found', t('api.not_found'))
      void files.flushDeletes()
      return json(res, 200, fullVault(db.vault(v.id)))
    }

    if (p === '/api/files' || p.startsWith('/api/files/')) return filesApi(req, res, session, v, p, m)

    // people
    if (p === '/api/contacts' && m === 'POST') {
      const body = await readJson(req)
      const grants = grantsFrom(body?.grants)
      if (!body || !grants || !ID.test(body.id) || db.contact(body.id) || db.entry(v.id, body.id)) return bad()
      const c = {
        id: body.id, name: clean(body.name, LIMITS.name), email: String(body.email || '').trim().slice(0, LIMITS.email), relation: clean(body.relation, LIMITS.relation),
        serverHalf: body.serverHalf, keyCheck: body.keyCheck, ownerWrap: body.ownerWrap, cardWrap: body.cardWrap, lang: matchLanguage(body.lang) || currentLanguage(),
      }
      if (!c.name) return fail(res, 400, 'name', t('api.name_required'))
      if (!EMAIL.test(c.email)) return fail(res, 400, 'email', t('api.email_invalid'))
      if (typeof c.serverHalf !== 'string' || !B64.test(c.serverHalf) || c.serverHalf.length !== 43) return bad()
      if (typeof c.keyCheck !== 'string' || !B64.test(c.keyCheck) || c.keyCheck.length !== 43 || !sealed(c.ownerWrap, LIMITS.sealedKey) || !sealed(c.cardWrap, LIMITS.sealedKey)) return bad()
      if (db.countContacts(v.id) >= LIMITS.contacts) return fail(res, 400, 'too_many', t('api.too_many_contacts', { count: LIMITS.contacts }))
      // The new person gets every entry shared with everyone, and only entries of this Lantern.
      const entries = db.entries(v.id)
      const ids = new Set(entries.map((e) => e.id))
      const all = new Set(entries.filter((e) => e.audience === 'all').map((e) => e.id))
      const given = new Set(Object.keys(grants))
      if (![...given].every((id) => ids.has(id)) || ![...all].every((id) => given.has(id))) return conflict()
      db.addContact(v.id, c, grants)
      // Entries shared with some people that now include this one stay "some"; nothing else changes.
      // An invitation is an email to any address the owner types: counted per account, per address and for the app
      // (INVITE_CAPS). Over a cap the person is still added, with their key card, and the owner is told no email went.
      let invited = body.notify === true
      if (invited) {
        const verdict = db.takeInvite(session.sub, c.email, INVITE_CAPS)
        if (verdict === 'ok') await scheduler.invite(db.vault(v.id), db.contact(c.id))
        else {
          invited = false
          log.warn(`lantern: invitation of Lantern ${v.id} not sent: ${verdict} limit`)
          db.event(v.id, 'mail_contact', { contactId: c.id, contactName: c.name, detail: 'invite:limited' })
        }
      }
      return json(res, 201, { ...fullVault(db.vault(v.id)), ...(body.notify === true && !invited && { invite: 'limited' }) })
    }
    const cm = /^\/api\/contacts\/([A-Za-z0-9_-]{22})(\/rekey)?$/.exec(p)
    if (cm) {
      const c = db.contact(cm[1])
      if (!c || c.vault_id !== v.id) return fail(res, 404, 'not_found', t('api.not_found'))
      if (!cm[2] && m === 'PUT') {
        const body = await readJson(req)
        if (!body) return bad()
        const name = clean(body.name, LIMITS.name)
        const email = String(body.email || '').trim().slice(0, LIMITS.email)
        if (!name) return fail(res, 400, 'name', t('api.name_required'))
        if (!EMAIL.test(email)) return fail(res, 400, 'email', t('api.email_invalid'))
        db.updateContact(c.id, { name, email, relation: clean(body.relation, LIMITS.relation) })
        return json(res, 200, fullVault(db.vault(v.id)))
      }
      if (!cm[2] && m === 'DELETE') {
        if (!proven(res, v, await readJson(req))) return
        // An entry shared with everyone stays shared with everyone who is left.
        db.deleteContact(v.id, c.id)
        await scheduler.notifyOwner(v, 'person_removed', { contact: c.name })
        return json(res, 200, fullVault(db.vault(v.id)))
      }
      if (cm[2] && m === 'POST') {
        const body = await readJson(req)
        const grants = grantsFrom(body?.grants)
        if (!body || !grants) return bad()
        if (typeof body.serverHalf !== 'string' || !B64.test(body.serverHalf) || body.serverHalf.length !== 43) return bad()
        if (typeof body.keyCheck !== 'string' || !B64.test(body.keyCheck) || body.keyCheck.length !== 43 || !sealed(body.ownerWrap, LIMITS.sealedKey) || !sealed(body.cardWrap, LIMITS.sealedKey)) return bad()
        // Exactly the entries this person may read now, sealed again for the new card.
        const current = new Set(db.entriesFor(c.id).map((e) => e.id))
        if (!sameSet(current, new Set(Object.keys(grants)))) return conflict()
        if (!proven(res, v, body)) return
        db.rekeyContact(v.id, c.id, { serverHalf: body.serverHalf, keyCheck: body.keyCheck, ownerWrap: body.ownerWrap, cardWrap: body.cardWrap }, grants)
        await scheduler.notifyOwner(v, 'card_replaced', { contact: c.name })
        return json(res, 200, fullVault(db.vault(v.id)))
      }
    }
    return fail(res, 404, 'not_found', t('api.not_found'))
  }

  // ---- the owner's files: /api/files[/<id>[/complete|/link]] (server/files.js). files.enabled gates adding only: what the
  // editor's add part asks (GET /api/files), the ticket and complete are 404 while it is off. A link and a removal work
  // whenever the file is there ("Lantern always opens, with its files").
  const FILE_ERRORS = {
    invalid: 'api.invalid', stale: 'api.stale', too_many: 'common.too_many', not_found: 'api.not_found', too_many_files: 'api.too_many_files',
    file_too_large: 'api.file_too_large', storage_quota: 'api.storage_quota', files_unavailable: 'api.files_unavailable',
    not_uploaded: 'api.upload_again', file_mismatch: 'api.upload_again', upload_expired: 'api.upload_again', file_missing: 'api.file_missing',
  }
  function fileAnswer(res, result, status = 200) {
    const { ok, status: failed, code, extra, ...body } = result
    if (ok) return json(res, status, body)
    const params = code === 'storage_quota' ? { used: mb(extra.usedBytes), limit: mb(extra.limitBytes) } : extra
    return fail(res, failed, code, t(FILE_ERRORS[code], params))
  }

  async function filesApi(req, res, session, v, p, m) {
    const off = () => fail(res, 404, 'not_found', t('api.not_found'))
    const fm = /^\/api\/files\/([A-Za-z0-9_-]{22})(?:\/(complete|link))?$/.exec(p)
    const adding = p === '/api/files' || fm?.[2] === 'complete'
    if (adding && !files.enabled()) return off()
    if (p === '/api/files' && m === 'GET') {
      const [available, used] = await Promise.all([files.ready(), files.usage(session.sub)])
      return json(res, 200, {
        available, maxBytes: files.maxBytes(), maxCount: files.maxCount(), count: db.countFiles(v.id),
        usage: used ? { usedBytes: used.usedBytes, limitBytes: used.limitBytes } : null,
      })
    }
    if (p === '/api/files' && m === 'POST') {
      const body = await readJson(req)
      if (!body || typeof body.id !== 'string' || !ID.test(body.id)) return fail(res, 400, 'invalid', t('api.invalid'))
      return fileAnswer(res, await files.reserve({ vaultId: v.id, userID: session.sub, id: body.id, size: body.size, sha256: body.sha256 }), 201)
    }
    if (!fm) return off()
    const [, id, what] = fm
    if (what === 'complete' && m === 'POST') return fileAnswer(res, await files.complete(v.id, id))
    if (what === 'link' && m === 'GET') {
      const row = db.file(id)
      return fileAnswer(res, await files.link(row && row.vault_id === v.id ? row : null))
    }
    if (!what && m === 'DELETE') return fileAnswer(res, files.drop(v.id, id))
    return off()
  }

  // ---- a trusted person's API: /api/held/<contact id>[/accept|/request|/open|/file]
  async function heldApi(req, res, session, id, action) {
    const c = db.contact(id)
    const v = c && db.vault(c.vault_id)
    if (!c || !v) return fail(res, 404, 'not_found', t('held.error.not_found'))
    if (v.owner_sub === session.sub) return fail(res, 403, 'own', t('held.error.own'))
    if (c.linked_sub && c.linked_sub !== session.sub) return fail(res, 403, 'other_account', t('held.error.other_account'))
    const info = () => ({
      ownerName: v.owner_name,
      name: c.name,
      state: v.state === 'open' ? 'open' : v.state === 'waiting' ? 'waiting' : 'closed',
      opensAt: v.state === 'waiting' ? v.opens_at : null,
      requestedByMe: v.state === 'waiting' && v.requested_by === c.id,
      accepted: c.linked_sub === session.sub,
      canRequest: !!v.allow_requests && ['active', 'overdue'].includes(v.state),
    })
    if (!action) return json(res, 200, info())

    // Every action needs the card: the browser proves it holds it with the key check.
    const body = await readJson(req)
    if (!body) return fail(res, 400, 'invalid', t('api.invalid'))
    // Wrong keys count per card AND per caller (the address, and the account): after WRONG_KEYS_PER_HOUR from one caller
    // that caller is refused for the rest of the hour, right key or not. Someone who only has a card's address cannot lock
    // out the person it belongs to: that person is another address and another account.
    const callers = [`key:${c.id}:ip:${cookies.limitKey(req)}`, `key:${c.id}:sub:${session.sub}`]
    if (struck(callers, WRONG_KEYS_PER_HOUR)) return fail(res, 429, 'too_many', t('held.error.too_many'))
    if (!tokenEq(body.keyCheck, c.key_check)) {
      strike(callers)
      log.warn(`lantern: wrong key for person ${c.id} of Lantern ${v.id}`)
      return fail(res, 403, 'wrong_key', t('held.error.wrong_key'))
    }
    const accept = () => {
      if (!c.linked_sub) {
        db.acceptContact(c.id, session.sub, currentLanguage())
        db.event(v.id, 'contact_accepted', { contactId: c.id, contactName: c.name })
        c.linked_sub = session.sub
      }
    }

    if (action === 'accept') {
      accept()
      return json(res, 200, info())
    }
    if (action === 'request') {
      accept()
      const fresh = await scheduler.request(v, db.contact(c.id))
      if (!fresh) return fail(res, 409, 'cannot_request', t('held.error.cannot_request'))
      Object.assign(v, fresh)
      return json(res, 200, info())
    }
    if (action === 'open') {
      if (v.state !== 'open') return fail(res, 409, 'not_open', t('held.error.not_open'))
      accept()
      if (!c.last_opened_at || now() - c.last_opened_at > 3600e3) db.event(v.id, 'contact_opened', { contactId: c.id, contactName: c.name })
      db.markOpened(c.id)
      const theirFiles = db.filesFor(c.id).map((f) => ({ id: f.id, entry: f.entry_id, size: f.size }))
      return json(res, 200, {
        ...info(),
        serverHalf: c.server_half,
        entries: db.entriesFor(c.id).map((e) => ({ id: e.id, body: e.body, key: e.sealed_key, updatedAt: e.updated_at })),
        // whatever files.enabled says; left out only where there is nothing to say
        ...((theirFiles.length > 0 || files.enabled()) && { files: theirFiles }),
      })
    }
    // One file of one of those entries: the same as opening (open, the card), and a grant for the entry it is in. The same 404 for no such file and not yours.
    if (action === 'file') {
      if (v.state !== 'open') return fail(res, 409, 'not_open', t('held.error.not_open'))
      accept()
      return fileAnswer(res, await files.link(db.fileFor(c.id, typeof body.file === 'string' ? body.file : '')))
    }
    return fail(res, 404, 'not_found', t('api.not_found'))
  }

  // ---- check-in from an email: a page with a button (link checkers follow links; they do not press buttons)
  async function checkinRoute(req, res, url, m) {
    if (limited(`checkin:${cookies.limitKey(req)}`, 20)) return message(res, null, t('common.error_title'), t('common.too_many'), 429)
    let vid, token
    if (m === 'POST') {
      const form = await readForm(req)
      if (!form || !sameOrigin(req)) return message(res, null, t('common.error_title'), t('common.page_expired'), 400)
      vid = Number(form.get('v')); token = form.get('t')
    } else {
      vid = Number(url.searchParams.get('v')); token = url.searchParams.get('t')
    }
    const v = Number.isInteger(vid) && vid > 0 ? db.vault(vid) : null
    if (!v || !tokenEq(token, v.checkin_token)) return message(res, null, t('checkin.expired.title'), t('checkin.expired.text'), 404)
    if (m !== 'POST') return html(res, 200, views.checkinPage({ vaultId: v.id, token: v.checkin_token, state: v.state, ownerName: v.owner_name }))
    const wasOpen = v.state === 'open'
    await scheduler.checkIn(v)
    log.log(`lantern: Lantern ${v.id} checked in from an email`)
    return message(res, null, t('checkin.done.title'), wasOpen ? t('checkin.done.closed') : t('checkin.done.text', { days: v.checkin_days }))
  }

  /**
   * The landing page. At `/` and `/<code>/`: signed out, with the sign-in card; signed in but never entered, with Enter
   * Lantern; entered before, the app (302 to /app). At `/about` and `/<code>/about` (`about`): the landing page for anyone.
   * A private server's pages are never indexed (robots.txt and a meta tag).
   */
  function landing(req, res, url, session, { about = false } = {}) {
    if (!about && session && db.enteredAt(session.sub)) return send(res, 302, '', { Location: '/app', Vary: 'Cookie', 'Cache-Control': 'no-cache' })
    // Someone who picked another language in the footer and comes back to `/` gets that language's page.
    const picked = matchLanguage(cookieLanguage(req.headers.cookie)) || (session && matchLanguage(session.language || ''))
    const english = about ? url.pathname === '/about' : url.pathname === '/'
    if (english && picked && picked !== SOURCE) return send(res, 302, '', { Location: `${about ? views.aboutPath(picked) : landingPath(picked)}${url.search}`, Vary: 'Cookie' })
    return html(res, 200, views.landingPage({ user: viewer(session), files: files.enabled(), canSignUp: config.allowSignup || db.countUsers() === 0 }), { 'Cache-Control': 'no-cache', Vary: 'Cookie' })
  }

  /** The User guide as a page, for anyone (it is not private), in the request's language. */
  function guide(req, res, session) {
    return html(res, 200, views.guidePage({ user: viewer(session), title: GUIDE_TITLES[currentLanguage()] || GUIDE_TITLES[SOURCE] }), { Vary: 'Cookie' })
  }

  /** Enter Lantern, the landing page's button for someone signed in who never entered: records the date, opens the app. */
  async function enter(req, res, session) {
    const form = await readForm(req)
    if (!session) return redirect(res, '/')
    if (!formCsrfOk(req, session, form)) return message(res, session, t('common.error_title'), t('common.page_expired'), 403)
    db.enter(session.sub)
    log.log(`lantern: account ${session.sub} entered Lantern`)
    return redirect(res, '/app')
  }

  // ---- routes
  function languageOf(req, url, session) {
    const p = url.pathname
    const asked = ['/signin', '/signup'].includes(p) ? matchLanguage(url.searchParams.get('lang')) : null
    const about = ABOUT.exec(p)
    const address = about ? (about[1] ? addressLanguage(`/${about[1]}/`) : SOURCE) : addressLanguage(p) || (p === '/' ? SOURCE : null)
    return requestLanguage(req, { address: asked || address, language: session?.language })
  }

  // The landing page for anyone: /about (English) and /<code>/about.
  const ABOUT = /^\/(?:([a-z]{2})\/)?about$/

  async function handle(req, res, url, session) {
    const p = url.pathname
    const m = req.method
    const get = m === 'GET' || m === 'HEAD'

    if (p === '/healthz' && get) return send(res, 200, '{"ok":true}', { 'Content-Type': 'application/json' })
    if (STATIC[p] && get) {
      const f = STATIC[p]
      const cache = { ETag: f.etag, 'Cache-Control': 'no-cache' }
      if (req.headers['if-none-match'] === f.etag) return send(res, 304, '', cache)
      return send(res, 200, f.body, { 'Content-Type': f.type, ...cache })
    }
    if (storage?.handle(req, res, url)) return
    if (p === '/favicon.ico' && get) return send(res, 301, '', { Location: '/lantern.svg' })
    if (p === '/robots.txt' && get) return send(res, 200, 'User-agent: *\nDisallow: /\n', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' })
    if (await auth.handle(req, res, url, session)) return
    if (p === '/logout' && m === 'POST') return logout(req, res, session)
    if (p === '/enter' && m === 'POST') return enter(req, res, session)
    if (p === '/guide' && get) return guide(req, res, session)

    if ((p === '/' || addressLanguage(p)) && get) return landing(req, res, url, session)
    const about = ABOUT.exec(p)
    if (about && get && (!about[1] || addressLanguage(`/${about[1]}/`))) return landing(req, res, url, session, { about: true })
    if (get && addressLanguage(`${p}/`)) return send(res, 301, '', { Location: `${p}/${url.search}` })

    if (p === '/app' && get) {
      if (!session) return redirect(res, views.signInHref('/app'))
      pageHeaders(res, { files: true })
      return html(res, 200, views.shellPage({ user: viewer(session), mode: 'owner' }))
    }
    const k = /^\/k\/([A-Za-z0-9_-]{22})$/.exec(p)
    if (k && get) {
      pageHeaders(res, { files: true })
      return html(res, 200, views.shellPage({ user: viewer(session), mode: 'held', contactId: k[1], signIn: views.signInHref(p) }))
    }
    if (p === '/checkin' && (get || m === 'POST')) return checkinRoute(req, res, url, m)

    if (p === '/api/language' && m === 'POST') {
      if (!session) return problemTo(res, 401, undefined, { saved: false })
      return saveLanguage(req, res, session)
    }
    if (p.startsWith('/api/')) {
      if (!session) return fail(res, 401, 'signed_out', t('api.signed_out'))
      if (!get && !apiCsrfOk(req, session)) return fail(res, 403, 'csrf', t('common.page_expired'))
      if (limited(`api:${session.sub}`, 120)) return fail(res, 429, 'too_many', t('common.too_many'))
      if (p === '/api/me' && get) {
        const v = db.vaultOf(session.sub)
        return json(res, 200, {
          user: { name: session.name, fullName: session.name, email: session.email },
          vault: v ? vaultSummary(v) : null,
          held: heldList(session.sub),
          files: files.enabled(),
          choices: CHOICES,
          defaults: DEFAULTS,
        })
      }
      const h = /^\/api\/held\/([A-Za-z0-9_-]{22})(?:\/(accept|request|open|file))?$/.exec(p)
      if (h && (h[2] ? m === 'POST' : get)) return heldApi(req, res, session, h[1], h[2])
      return ownerApi(req, res, session, p, m)
    }

    return errorAnswer(req, res, session, 404)
  }

  const server = http.createServer(async (req, res) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v)
    let session = null
    try { session = readSession(req) } catch (e) { log.error(e) }
    let url
    try { url = new URL(req.url, 'http://x') } catch { return send(res, 400, 'Bad request', { 'Content-Type': 'text/plain; charset=utf-8' }) }
    return withLanguage(languageOf(req, url, session), () => handle(req, res, url, session).catch((e) => {
      log.error(e)
      if (res.headersSent) return res.end()
      try { errorAnswer(req, res, session, 500) } catch (e2) { log.error(e2); send(res, 500, t('common.internal_error'), { 'Content-Type': 'text/plain; charset=utf-8' }) }
    }))
  })
  return server
}
