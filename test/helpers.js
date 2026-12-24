// Test helpers: the app with an in-memory database, a mailer that records instead of sending, a file store in a
// temporary folder, and a clock the test moves.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { createApp, SESSION_COOKIE } from '../server/app.js'
import * as net from '../server/lib/net.js'
import { createSession } from '../server/lib/session.js'
import { openDb } from '../server/db.js'
import { createScheduler } from '../server/schedule.js'
import { createFiles } from '../server/files.js'
import { createStorage } from '../server/storage.js'
import { setupCode } from '../server/auth.js'

/**
 * A mailer that records instead of sending. `result` is what each send() answers (a status, or { status, retryAt, tried },
 * or a function of the message); `sent` holds every request made (retries included), `accepted` the messages answered 'sent'.
 */
export function fakeMailer({ result = 'sent' } = {}) {
  const sent = []
  const mailer = {
    enabled: result !== 'skipped', from: 'Lantern <lantern@example.test>', sent, result,
    get accepted() { return sent.filter((m) => m.status === 'sent') },
    async send(m) {
      // the kind of email is in the key: lantern-<vault>-[<person>-]<kind>-<period>
      const kind = /^lantern-\d+-(?:[^-]+-)?([a-z_]+)-/.exec(m.idempotencyKey || '')?.[1]
      let r = typeof mailer.result === 'function' ? mailer.result({ ...m, kind }) : mailer.result
      if (typeof r === 'string') r = { status: r, ...(r === 'retry' ? { tried: true } : {}) }
      sent.push({ ...m, kind, status: r.status })
      return r
    },
  }
  return mailer
}

export const OWNER = { sub: '1001', name: 'Olive', email: 'olive@example.test' }
export const SISTER = { sub: '2002', name: 'Sam', email: 'sam@example.test' }
export const STRANGER = { sub: '3003', name: 'Eve', email: 'eve@example.test' }

/** What a browser adds to a form post from one of Lantern's own pages (server/lib/session.js createCsrfCheck reads it). */
export const SAME_ORIGIN = Object.freeze({ 'sec-fetch-site': 'same-origin' })

export const DAY = 86_400_000
/** The tests' schedule ticks once an hour (pass() below), so a silence of three hours is downtime. */
export const TICK = 3600e3

/**
 * `trustProxy`: believe X-Forwarded-For, so a test can be several callers; `atRestKey`: LANTERN_AT_REST_KEY; `dbFile`: a
 * database on disk, for a test that restarts the app; `dataDir`: keep the files and the setup code there; `settings`:
 * anything else of readConfig() (allowSignup, filesEnabled, maxFiles, maxFileMb, storageLimitMb).
 */
export async function start({ mailer = fakeMailer(), onServer = false, trustProxy = false, atRestKey = '', dbFile = ':memory:', dataDir = null, settings = {}, storage: given, bodyMs } = {}) {
  const clock = { now: Date.UTC(2026, 0, 1) }
  const now = () => clock.now
  const logs = []
  const events = [] // the `event` of each line that has one
  const line = (m, fields) => { logs.push(String(m)); if (fields?.event) events.push(fields.event) }
  const log = { log: line, info: line, error: (m, f) => { line(m, f); if (process.env.TEST_LOG) process.stderr.write(`${m?.stack || m}\n`) }, warn: line }
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'lantern-test-'))
  const db = openDb(dbFile, { now, log, atRestKey })
  const config = { publicUrl: 'http://127.0.0.1', dataDir: dir, sessionDays: 14, filesEnabled: true, maxFiles: 50, maxFileMb: 200, storageLimitMb: 2048, allowSignup: false, ...settings }
  const scheduler = createScheduler({ db, mailer, publicUrl: config.publicUrl, now, log, tickMs: TICK })
  const storage = given || createStorage({ dir: path.join(dir, 'files'), publicUrl: config.publicUrl, limitBytes: config.storageLimitMb * 1048576, maxFileBytes: config.maxFileMb * 1048576, usedBy: db.storedBytes, now })
  const files = createFiles({ db, storage, settings: config, log, now })
  const code = setupCode(db, dir)
  const web = createApp({ ...(bodyMs ? { bodyMs } : {}),
    db, mailer, config, log, now, scheduler, storage, files,
    // onServer: APP_ENV production (cookies __Host- and Secure); trustProxy: every caller is the proxy (TRUST_PROXY=always)
    session: createSession({ net, cookie: SESSION_COOKIE, appEnv: onServer ? 'production' : '', trustProxy: trustProxy ? 'always' : 'never' }),
  })
  await new Promise((r) => web.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${web.address().port}`
  return {
    db, mailer, logs, log, events, base, clock, scheduler, files, storage, config, dataDir: dir, code,
    advance: (ms) => { clock.now += ms },
    /** Lets `ms` pass the way it does for real: the schedule ticks every TICK. */
    async pass(ms) {
      for (let left = ms; left > 0; left -= TICK) { clock.now += Math.min(TICK, left); await scheduler.tick() }
    },
    close: () => new Promise((r) => { web.close(() => { if (!dataDir) fs.rmSync(dir, { recursive: true, force: true }); r() }); web.closeAllConnections?.() }),
    req: (p, opts = {}) => fetch(base + p, { redirect: 'manual', ...opts }),
  }
}

export const cookieHeader = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('='))

/**
 * Signs `identity` in (creating their account the first time) without going through the password form, which
 * test/auth.test.js covers; returns a browser-like helper with its session.
 */
export async function signIn(t, identity, next = '/app', { ip = null } = {}) {
  if (!t.db.user(identity.sub)) t.db.createUser({ id: identity.sub, email: identity.email, name: identity.name, password: 'none', verified: true })
  const csrf = randomBytes(24).toString('base64url')
  const sid = t.db.createSession({ sub: identity.sub, csrf }, 14 * DAY)
  const cookie = `lantern_sid=${sid}`
  const call = async (method, p, body) => {
    const r = await t.req(p, {
      method,
      headers: { cookie, 'x-lantern-csrf': csrf, ...(ip ? { 'x-forwarded-for': ip } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const data = await r.json().catch(() => null)
    return { status: r.status, data }
  }
  return { cookie, csrf, get: (p, headers = {}) => t.req(p, { headers: { cookie, ...headers } }), api: call }
}
