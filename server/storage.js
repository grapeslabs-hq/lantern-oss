// The files attached to entries, kept on this server's disk (DATA_DIR/files). The browser seals each file before it
// sends it (public/file-crypto.js), so what is stored here is ciphertext: no name, no type, no key.
//
// server/files.js asks for a ticket, the browser PUTs the sealed bytes to the address in it, and complete checks their
// length and SHA-256. Upload and download addresses carry a signature and an expiry: only the server, after checking
// who asks, hands one out. Each person has a limit (STORAGE_LIMIT_MB) across their uploads.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'

export const PROBLEMS = Object.freeze({ quota: 'quota', notUploaded: 'not_uploaded', mismatch: 'mismatch' })
const UPLOAD_MS = 3600e3
const DOWNLOAD_MS = 5 * 60e3
const ID = /^[A-Za-z0-9_-]{22}$/
/** The sealed size of one chunk (public/file-crypto.js): 1 MiB and its tag. */
const CHUNK = 1048576 + 16

export function createStorage({ dir, publicUrl, limitBytes, maxFileBytes, usedBy, now = Date.now }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  // uploads that a restart interrupted
  for (const name of fs.readdirSync(dir)) if (name.endsWith('.part')) fs.rmSync(path.join(dir, name), { force: true })
  const secret = randomBytes(32) // addresses handed out before a restart stop working
  const pending = new Map() // id -> { userID, size, sha256, expires, busy }
  const at = (id) => path.join(dir, id)
  const sweep = () => {
    for (const [id, p] of pending) if (p.expires < now() && !p.busy) { pending.delete(id); fs.rmSync(at(`${id}.part`), { force: true }) }
  }

  const sign = (action, id, exp) => createHmac('sha256', secret).update(`${action}:${id}:${exp}`).digest('base64url')
  const address = (action, id, ms) => {
    const exp = now() + ms
    return `${publicUrl}/files/${action}/${id}?exp=${exp}&sig=${sign(action, id, exp)}`
  }
  const signed = (action, id, url) => {
    const exp = Number(url.searchParams.get('exp'))
    const want = Buffer.from(sign(action, id, exp))
    const got = Buffer.from(url.searchParams.get('sig') || '')
    return exp >= now() && got.length === want.length && timingSafeEqual(got, want)
  }
  /** What a person holds and has been promised, in bytes. */
  const used = (userID) => usedBy(userID) + [...pending.values()].filter((p) => p.userID === userID).reduce((n, p) => n + p.size, 0)

  async function receive(req, res, id) {
    const reply = (status) => { res.writeHead(status, { 'Cache-Control': 'no-store' }); res.end() }
    const p = pending.get(id)
    if (!p || p.busy) return reply(409)
    if (Number(req.headers['content-length']) !== p.size) return reply(400)
    p.busy = true
    p.req = req
    p.got = undefined // a second upload replaces the first: what is checked is what arrives now
    let size = 0
    const hash = createHash('sha256')
    const count = new Transform({
      transform(chunk, _enc, done) {
        size += chunk.length
        if (size > p.size) return done(new Error('too large'))
        hash.update(chunk)
        done(null, chunk)
      },
    })
    const part = at(`${id}.part`)
    try {
      await pipeline(req, count, fs.createWriteStream(part, { mode: 0o600 }))
      p.got = { size, sha256: hash.digest('hex') }
      reply(200)
    } catch {
      fs.rmSync(part, { force: true })
      if (!res.destroyed) reply(400)
    } finally { p.busy = false; p.req = null }
  }

  function give(res, id) {
    let stat
    try { stat = fs.statSync(at(id)) } catch { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end() }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': stat.size, 'Content-Disposition': 'attachment', 'Cache-Control': 'no-store' })
    pipeline(fs.createReadStream(at(id)), res).catch(() => {})
  }

  return {
    /** PUT /files/upload/<id> and GET /files/download/<id>: true when the request was one of them (answered). */
    handle(req, res, url) {
      const m = /^\/files\/(upload|download)\/([A-Za-z0-9_-]{22})$/.exec(url.pathname)
      if (!m || req.method !== (m[1] === 'upload' ? 'PUT' : 'GET')) return false
      if (!signed(m[1], m[2], url)) { res.writeHead(403, { 'Cache-Control': 'no-store' }); res.end(); return true }
      if (m[1] === 'upload') void receive(req, res, m[2]); else give(res, m[2])
      return true
    },
    enabled: true,
    settings: () => ({ uploadsAvailable: true, filesOrigin: publicUrl, maxFileBytes }),
    refreshSettings: async () => true,
    async createUpload({ userID, size, sha256 }) {
      sweep()
      const have = used(userID)
      if (have + size > limitBytes) return { ok: false, status: 409, type: PROBLEMS.quota, problem: { usedBytes: have, limitBytes } }
      if (size > Math.ceil(maxFileBytes / 1048576) * CHUNK) return { ok: false, status: 413 }
      const objectID = randomBytes(16).toString('base64url')
      pending.set(objectID, { userID, size, sha256, expires: now() + UPLOAD_MS, busy: false })
      return { ok: true, ticket: { objectID, uploadURL: address('upload', objectID, UPLOAD_MS), headers: { 'Content-Type': 'application/octet-stream' } } }
    },
    async completeUpload(id) {
      const p = pending.get(id)
      if (!p) return { ok: false, status: 404 }
      if (p.busy || !p.got) return { ok: false, status: 409, type: PROBLEMS.notUploaded }
      pending.delete(id)
      if (p.got.size !== p.size || p.got.sha256 !== p.sha256) {
        fs.rmSync(at(`${id}.part`), { force: true })
        return { ok: false, status: 422, type: PROBLEMS.mismatch }
      }
      fs.renameSync(at(`${id}.part`), at(id))
      return { ok: true }
    },
    async link(id) {
      if (!ID.test(id) || !fs.existsSync(at(id))) return { url: null, missing: true }
      return { url: address('download', id, DOWNLOAD_MS) }
    },
    async deleteObject(id) {
      if (!ID.test(id)) return { ok: true }
      pending.get(id)?.req?.destroy() // an upload still running stops, and gives back its room on disk
      pending.delete(id)
      try {
        fs.rmSync(at(id), { force: true })
        fs.rmSync(at(`${id}.part`), { force: true })
        return { ok: true }
      } catch { return { ok: false, status: 500 } }
    },
    async usage(userID) { return { usedBytes: used(userID), limitBytes } },
  }
}
