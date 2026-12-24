// Files attached to entries (documents, photos, voice and video letters). The browser seals each file before it leaves the
// device (public/file-crypto.js) and uploads the ciphertext (server/storage.js keeps it in DATA_DIR/files): the server
// never has a key, a name or a type. What the database keeps (table files, server/db.js): the file's random id, the
// stored object's id, the Lantern and the entry it belongs to, and its sealed size (whole MiB, padded in the browser).
//
// Rules:
//   - Every link and delete comes from the files table, never from an object id a browser sends.
//   - Every way a row leaves the table (an entry, a Lantern, Reset & Delete, a removed file, a swept upload) queues its
//     object for deletion (a trigger in server/db.js), and flushDeletes() deletes it from the store, again and again
//     until it is done. That runs whether or not FILES_ENABLED is on: it only ever removes.
import { PROBLEMS } from './storage.js'

export const MIB = 1024 * 1024
/** A file is sealed in chunks of 1 MiB, each with its 16-byte tag, and padded to whole chunks (public/file-crypto.js). */
export const SEALED_CHUNK = MIB + 16
const SWEEP_UNFINISHED_MS = 2 * 3600e3 // an upload never confirmed: the file store drops its reservation after an hour
const SWEEP_UNSAVED_MS = 24 * 3600e3 // confirmed, but the entry it was for was never saved
const RUN_MS = 5 * 60e3
const SHA256 = /^[0-9a-f]{64}$/

/** No store (tests of the app without files): uploads are refused and nothing is called. */
const noStorage = { enabled: false, settings: () => null, refreshSettings: async () => false }

const no = (status, code, extra) => ({ ok: false, status, code, ...(extra && { extra }) })

export function createFiles({ db, storage = noStorage, settings = {}, log, now = Date.now }) {
  const { filesEnabled = true, maxFiles = 50, maxFileMb = 200 } = settings
  const enabled = () => filesEnabled
  const maxCount = () => maxFiles
  /** The largest file a person may add (MAX_FILE_MB). */
  const maxBytes = () => maxFileMb * MIB
  /** Whether the store takes uploads. */
  async function ready() {
    const ok = () => Boolean(storage.settings()?.uploadsAvailable && storage.settings().filesOrigin)
    if (!storage.enabled) return false
    if (!ok()) await storage.refreshSettings()
    return ok()
  }

  const unavailable = (what, fields) => {
    log.warn(`lantern: files are not available (${what})`, { event: 'files.unavailable', operation: what, ...fields })
    return no(503, 'files_unavailable')
  }

  /**
   * A place for one sealed file: { ok, uploadURL, headers }. The caller has checked the person, and FILES_ENABLED.
   * `size` and `sha256` are those of the sealed bytes the browser will send.
   */
  async function reserve({ vaultId, userID, id, size, sha256 }) {
    if (!Number.isSafeInteger(size) || size < SEALED_CHUNK || size % SEALED_CHUNK !== 0 || typeof sha256 !== 'string' || !SHA256.test(sha256)) return no(400, 'invalid')
    const room = () => (db.file(id) ? no(409, 'stale') : db.countFiles(vaultId) >= maxCount() ? no(400, 'too_many_files', { count: maxCount() }) : null)
    const refused = room()
    if (refused) return refused
    if (!(await ready())) return unavailable('upload')
    if (size / SEALED_CHUNK > maxBytes() / MIB) return no(413, 'file_too_large')
    const answer = await storage.createUpload({ userID, size, contentType: 'application/octet-stream', sha256 })
    if (!answer.ok) {
      if (answer.type === PROBLEMS.quota) {
        log.info('lantern: an upload was over the storage limit', { event: 'files.quota_reached' })
        return no(413, 'storage_quota', { usedBytes: Number(answer.problem.usedBytes) || 0, limitBytes: Number(answer.problem.limitBytes) || 0 })
      }
      if (answer.status === 413) return no(413, 'file_too_large')
      if (answer.status === 429) return no(429, 'too_many')
      return unavailable('upload', { status: answer.status })
    }
    const { objectID, uploadURL, headers } = answer.ticket
    // Things may have changed while the file store answered: the Lantern deleted, or other uploads taking the last places.
    if (!db.vault(vaultId) || room()) {
      db.queueFileDelete(objectID)
      void flushDeletes()
      return no(409, 'stale')
    }
    db.addFile({ id, objectId: objectID, vaultId, size })
    return { ok: true, uploadURL, headers }
  }

  /** The browser says the bytes are sent: the file store checks their length and SHA-256. */
  async function complete(vaultId, id) {
    const row = db.file(id)
    if (!row || row.vault_id !== vaultId) return no(404, 'not_found')
    if (row.completed_at !== null) return { ok: true }
    const answer = await storage.completeUpload(row.object_id)
    if (answer.ok) {
      if (!db.completeFile(id)) return no(404, 'upload_expired') // removed or swept meanwhile
      log.info('lantern: a file was stored', { event: 'files.stored', size: row.size })
      return { ok: true }
    }
    if (answer.status === 409 && answer.type === PROBLEMS.notUploaded) return no(409, 'not_uploaded')
    if (answer.status === 422 && answer.type === PROBLEMS.mismatch) {
      db.deleteFile(id)
      log.warn('lantern: an upload did not arrive as it was sent; it was discarded', { event: 'files.mismatch' })
      return no(422, 'file_mismatch')
    }
    if (answer.status === 404) {
      db.deleteFile(id)
      log.warn('lantern: an upload took too long and its reservation is gone', { event: 'files.upload_expired' })
      return no(404, 'upload_expired')
    }
    return unavailable('complete', { status: answer.status })
  }

  /** A short-lived download link for a row the caller has checked the person may read. */
  async function link(row) {
    if (!row || row.completed_at === null) return no(404, 'not_found')
    const answer = await storage.link(row.object_id)
    if (answer.url) return { ok: true, url: answer.url, size: row.size }
    if (answer.missing) {
      // The one copy is gone (or was never there): the operator has to know.
      log.error('lantern: a stored file is not in the file store', { event: 'files.missing' })
      return no(404, 'file_missing')
    }
    return unavailable('link')
  }

  /** An upload no entry holds (cancelled, or a save that failed) goes at once. A file in an entry goes by saving the entry. */
  function drop(vaultId, id) {
    const row = db.file(id)
    if (!row || row.vault_id !== vaultId || row.entry_id !== null) return no(404, 'not_found')
    db.deleteFile(id)
    void flushDeletes()
    return { ok: true }
  }

  /** What this person has stored, and their limit. */
  const usage = async (userID) => (storage.enabled ? storage.usage(userID) : null)

  // ---- deleting: one run at a time; a second call while one runs waits for it and then runs again, so what was queued
  // meanwhile is not left for the next timer.
  let running = null
  let again = false
  function flushDeletes() {
    if (running) { again = true; return running }
    running = (async () => {
      do {
        again = false
        if (!storage.enabled) return
        let deleted = 0
        let failed = 0
        for (const objectID of db.queuedFileDeletes(500)) {
          const answer = await storage.deleteObject(objectID)
          if (answer.ok) { db.dequeueFileDelete(objectID); deleted++; continue }
          failed++
          if (!answer.status || answer.status >= 500) break // not answering: the rest would not be either
        }
        if (deleted) log.info('lantern: files deleted from storage', { event: 'files.deleted', files: deleted })
        if (failed) log.warn('lantern: files could not be deleted from storage; trying again later', { event: 'files.delete_failed', files: failed })
      } while (again)
    })().catch((e) => log.error('lantern: deleting stored files failed', { event: 'files.delete_failed', err: e.message })).finally(() => { running = null })
    return running
  }

  /** Uploads that never became part of an entry. */
  function sweep() {
    const n = db.sweepFiles(now() - SWEEP_UNFINISHED_MS, now() - SWEEP_UNSAVED_MS)
    if (n) log.info('lantern: unfinished uploads removed', { event: 'files.swept', files: n })
    return n
  }

  /** The background work (server/index.js): at start and every few minutes. */
  async function run() {
    sweep()
    await flushDeletes()
  }
  let timer = null
  function start() {
    void run()
    timer = setInterval(() => void run().catch((e) => log.error('lantern: the file jobs failed', { event: 'files.job_failed', err: e.message })), RUN_MS)
    timer.unref()
  }
  const stop = () => clearInterval(timer)

  return { enabled, maxBytes, maxCount, ready, origin: () => storage.settings()?.filesOrigin || null, reserve, complete, link, drop, usage, flushDeletes, sweep, run, start, stop }
}
