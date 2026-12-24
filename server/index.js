// Lantern web server: what a family needs if someone is gone, sealed in the browser (public/crypto.js) and opened for
// the people they chose, only when it is needed (server/schedule.js). Settings: .env.example.
import { log } from './lib/log.js' // first: it turns every console call into a JSON line
import fs from 'node:fs'
import path from 'node:path'
import { createApp, SESSION_COOKIE } from './app.js'
import { setupCode } from './auth.js'
import { loadEnvFile, readConfig } from './config.js'
import { openDb } from './db.js'
import { createFiles } from './files.js'
import { createMailer } from './mail.js'
import { createScheduler } from './schedule.js'
import { createStorage } from './storage.js'
import * as net from './lib/net.js'
import { createSession } from './lib/session.js'

const fail = (msg) => { console.error(`lantern: ${msg}`); process.exit(1) }

loadEnvFile()
let config
try { config = readConfig() } catch (e) { fail(e.message) }

fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
// LANTERN_AT_REST_KEY (secret, never in Git): encrypts the people's server halves and card checks in the database and its
// backups (server/atrest.js). Without it they stay plain and the start logs a warning; once rows are encrypted the key
// must stay set (and the same), or the server refuses to start.
let db
try { db = openDb(path.join(config.dataDir, 'lantern.db'), { atRestKey: config.atRestKey }) } catch (e) { fail(e.message) }
db.purgeSessions()
setInterval(() => db.purgeSessions(), 3600e3).unref()

const mailer = createMailer({ smtp: config.smtp, replyTo: config.replyTo })
if (!mailer.enabled) {
  console.warn('lantern: SMTP_HOST is not set: no email is sent. Check-in reminders do not reach anyone, so a Lantern never opens by itself')
}

const storage = createStorage({
  dir: path.join(config.dataDir, 'files'),
  publicUrl: config.publicUrl,
  limitBytes: config.storageLimitMb * 1048576,
  maxFileBytes: config.maxFileMb * 1048576,
  usedBy: db.storedBytes,
})
const files = createFiles({ db, storage, settings: config, log })
files.start() // deletes what was removed, whatever FILES_ENABLED says

// Whose X-Forwarded-* to believe (TRUST_PROXY, resolved now and every minute) and the session cookie.
const session = createSession({ net, cookie: SESSION_COOKIE, maxAge: config.sessionDays * 86400, trustProxy: config.trustProxy })
await session.start()

const tickMs = config.tickSeconds * 1000
const scheduler = createScheduler({ db, mailer, publicUrl: config.publicUrl, tickMs })
const tick = () => scheduler.tick().catch((e) => console.error(`lantern: schedule: ${e.message}`))
const ticker = setInterval(tick, tickMs)
setTimeout(tick, 5000).unref()

const code = setupCode(db, config.dataDir)
const server = createApp({ db, mailer, config, session, scheduler, storage, files, log: console })
// a large file over a slow line takes longer than Node's default of five minutes (headers still have to arrive in one)
server.requestTimeout = 3600e3

server.listen(config.port, config.host, () => {
  log.info(`lantern: listening on http://${config.host}:${config.port}/ for ${config.publicUrl} (mail ${mailer.enabled ? 'on' : 'off'}; files ${config.filesEnabled ? 'on' : 'off'})`, { event: 'app.started', port: config.port })
  if (code) log.info(`lantern: no account yet. Open ${config.publicUrl}/signup and use the setup code ${code}`, { event: 'app.setup' })
})

let stopping = false
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (stopping) return
    stopping = true
    log.info(`lantern: ${sig}, shutting down`, { event: 'app.stopping', signal: sig })
    clearInterval(ticker)
    files.stop()
    server.close(() => { db.close(); process.exit(0) })
    server.closeIdleConnections?.()
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
