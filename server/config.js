// Every setting of the server, read once from the environment (and, when there is one, from .env next to package.json).
// .env.example lists them with what they do.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Reads KEY=value lines into `env`, without overriding what is set. LANTERN_ENV_FILE names another file than .env. */
export function loadEnvFile(file = process.env.LANTERN_ENV_FILE || path.join(ROOT, '.env'), env = process.env) {
  if (!fs.existsSync(file)) return
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)
    if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
}

const YES = /^(1|true|yes|on)$/i
const NO = /^(0|false|no|off)$/i

/** The settings, or an Error that says which one is wrong. */
export function readConfig(env = process.env) {
  const bool = (name, dflt) => {
    const v = String(env[name] ?? '').trim()
    if (!v) return dflt
    if (YES.test(v)) return true
    if (NO.test(v)) return false
    throw new Error(`${name} must be true or false`)
  }
  const whole = (name, dflt, min, max) => {
    const v = String(env[name] ?? '').trim()
    if (!v) return dflt
    const n = Number(v)
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`)
    return n
  }
  const production = env.APP_ENV === 'production'
  const port = whole('PORT', 3000, 0, 65535)
  const given = String(env.PUBLIC_URL || '').trim()
  if (production && !given) throw new Error('PUBLIC_URL is not set: the address people open, such as https://lantern.example.org')
  let url
  try { url = new URL(given || `http://localhost:${port}`) } catch { throw new Error('PUBLIC_URL is not an address') }
  if (url.pathname !== '/' || url.search || url.hash) throw new Error('PUBLIC_URL must be an address without a path, such as https://lantern.example.org')
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('PUBLIC_URL must use https: browsers only allow the encryption Lantern needs over HTTPS (or on localhost)')
  }
  const host = String(env.SMTP_HOST || '').trim()
  const from = String(env.MAIL_FROM || '').trim()
  if (host && !/^[^\s@<>]+@[^\s@<>]+$/.test(from)) throw new Error('MAIL_FROM must be the address emails come from, such as lantern@example.org')
  const smtpPort = whole('SMTP_PORT', 587, 1, 65535)
  return {
    production,
    host: env.HOST || '127.0.0.1',
    port,
    publicUrl: url.origin,
    dataDir: path.resolve(env.DATA_DIR || path.join(ROOT, 'data')),
    trustProxy: env.TRUST_PROXY || 'loopback',
    smtp: host
      ? { host, port: smtpPort, secure: bool('SMTP_SECURE', smtpPort === 465), requireTls: bool('SMTP_REQUIRE_TLS', !['localhost', '127.0.0.1', '::1'].includes(host)), user: env.SMTP_USER || '', password: env.SMTP_PASSWORD || '', from }
      : null,
    replyTo: String(env.MAIL_REPLY_TO || '').trim(),
    allowSignup: bool('ALLOW_SIGNUP', false),
    filesEnabled: bool('FILES_ENABLED', true),
    maxFileMb: whole('MAX_FILE_MB', 200, 1, 1024),
    maxFiles: whole('MAX_FILES', 50, 0, 500),
    storageLimitMb: whole('STORAGE_LIMIT_MB', 2048, 1, 1_000_000),
    atRestKey: env.LANTERN_AT_REST_KEY || '',
    sessionDays: whole('SESSION_DAYS', 14, 1, 365),
    tickSeconds: whole('SCHEDULE_TICK_SECONDS', 300, 10, 86400),
  }
}
