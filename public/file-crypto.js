// Sealing and opening a file, in the browser (public/file-worker.js; Node runs it in the tests). The server only ever
// sees the sealed bytes.
//
// The format (v 1). Each file has its own random key `fk` (32 bytes) and nonce prefix `iv` (8 bytes), kept with its name
// inside the entry's sealed content, so only who can read the entry can open the file, and a new key card needs no work on
// files. The file is cut in chunks of `chunk` bytes (1 MiB), the last one padded with zeros to a whole chunk (so the
// server learns the size only to the MiB). Chunk i is sealed with AES-256-GCM, nonce iv ‖ i (4 bytes, big endian),
// additional data `lantern/file/<id>/<i>/<last>`; the sealed file is the chunks and their tags one after the other, with
// nothing else in it. So a changed byte, a chunk moved, dropped, repeated or taken from another file, and a file cut
// short or extended are all refused. The SHA-256 of the whole file is kept too and checked after opening: what comes out
// is what went in, or nothing comes out at all.
import { fromB64, toB64, randomBytes, ID } from './crypto.js'
import { createSha256 } from './sha256.js'

export const CHUNK = 1024 * 1024
export const TAG = 16
const MAX_CHUNK = 16 * CHUNK
const te = new TextEncoder()
const subtle = globalThis.crypto.subtle

/** The sealed file is not the one that was sealed: damaged, cut short, mixed up, or opened with another file's details. */
export class FileIntegrityError extends Error {
  constructor(what) { super(`the file failed its integrity check (${what})`); this.name = 'FileIntegrityError'; this.code = 'integrity' }
}
/** The file being added could not be read whole (changed or removed while it was read). */
export class FileReadError extends Error {
  constructor() { super('the file changed while it was read'); this.name = 'FileReadError'; this.code = 'changed' }
}

export const chunkCount = (size, chunk = CHUNK) => Math.max(1, Math.ceil(size / chunk))
/** The length of the sealed file for `size` bytes. */
export const sealedSize = (size, chunk = CHUNK) => chunkCount(size, chunk) * (chunk + TAG)

function nonce(iv, index) {
  const out = new Uint8Array(12)
  out.set(iv)
  new DataView(out.buffer).setUint32(8, index)
  return out
}
const label = (id, index, last) => te.encode(`lantern/file/${id}/${index}/${last ? 1 : 0}`)

/**
 * Seals `file` (a Blob) under the id `id`. Returns { meta, blob, sha256 }: `meta` goes into the entry's sealed content
 * (with the name and type), `blob` is what is uploaded, `sha256` (hex) is its hash, which the upload declares.
 * One chunk of the file is in memory at a time.
 */
export async function sealFile(file, { id, chunk = CHUNK, onProgress } = {}) {
  if (!ID.test(id)) throw new Error('a file needs an id')
  const size = file.size
  if (!size) throw new FileReadError()
  const fk = randomBytes(32)
  const iv = randomBytes(8)
  const key = await subtle.importKey('raw', fk, 'AES-GCM', false, ['encrypt'])
  const n = chunkCount(size, chunk)
  const plain = createSha256()
  const sealed = createSha256()
  const parts = []
  for (let i = 0; i < n; i++) {
    const length = Math.min(chunk, size - i * chunk)
    let bytes
    try { bytes = new Uint8Array(await file.slice(i * chunk, i * chunk + length).arrayBuffer()) } catch { throw new FileReadError() }
    if (bytes.length !== length) throw new FileReadError()
    plain.update(bytes)
    const padded = length === chunk ? bytes : new Uint8Array(chunk)
    if (length !== chunk) padded.set(bytes)
    const out = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce(iv, i), additionalData: label(id, i, i === n - 1) }, key, padded))
    sealed.update(out)
    parts.push(new Blob([out])) // handed to the browser's blob store, which can keep it on disk
    onProgress?.((i + 1) / n)
  }
  const blob = new Blob(parts, { type: 'application/octet-stream' })
  return {
    meta: { v: 1, id, size, chunk, fk: toB64(fk), iv: toB64(iv), sha256: toB64(plain.digest()) },
    blob,
    sha256: [...sealed.digest()].map((b) => b.toString(16).padStart(2, '0')).join(''),
  }
}

/** The stored details of a file, checked before any byte is used. */
function checked(meta) {
  if (!meta || meta.v !== 1 || !ID.test(meta.id) || !Number.isSafeInteger(meta.size) || meta.size < 1) throw new FileIntegrityError('details')
  if (!Number.isSafeInteger(meta.chunk) || meta.chunk < 1 || meta.chunk > MAX_CHUNK || chunkCount(meta.size, meta.chunk) > 2 ** 20) throw new FileIntegrityError('details')
  let fk, iv
  try { fk = fromB64(meta.fk); iv = fromB64(meta.iv) } catch { throw new FileIntegrityError('details') }
  if (fk.length !== 32 || iv.length !== 8 || typeof meta.sha256 !== 'string' || meta.sha256.length !== 43) throw new FileIntegrityError('details')
  return { fk, iv }
}

/**
 * The file again, from its sealed bytes (`sealed`, a Blob) and its details. Every chunk and then the whole are checked;
 * any failure throws FileIntegrityError and gives nothing.
 */
export async function openFile(sealed, meta, { onProgress } = {}) {
  const { fk, iv } = checked(meta)
  const { id, size, chunk } = meta
  const n = chunkCount(size, chunk)
  if (sealed.size !== sealedSize(size, chunk)) throw new FileIntegrityError('length')
  const key = await subtle.importKey('raw', fk, 'AES-GCM', false, ['decrypt'])
  const hash = createSha256()
  const parts = []
  for (let i = 0; i < n; i++) {
    const at = i * (chunk + TAG)
    const bytes = await sealed.slice(at, at + chunk + TAG).arrayBuffer()
    let out
    try { out = await subtle.decrypt({ name: 'AES-GCM', iv: nonce(iv, i), additionalData: label(id, i, i === n - 1) }, key, bytes) } catch { throw new FileIntegrityError(`part ${i + 1}`) }
    const piece = new Uint8Array(out, 0, Math.min(chunk, size - i * chunk))
    hash.update(piece)
    parts.push(new Blob([piece]))
    onProgress?.((i + 1) / n)
  }
  if (toB64(hash.digest()) !== meta.sha256) throw new FileIntegrityError('the whole file')
  return new Blob(parts)
}
