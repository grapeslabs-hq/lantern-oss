// Sealing files (public/file-crypto.js): what comes out is what went in, or nothing comes out. A damaged, cut, extended,
// reordered or mixed-up file is refused, never opened in part. And public/sha256.js against Node's SHA-256.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createSha256 } from '../public/sha256.js'
import { sealFile, openFile, sealedSize, chunkCount, FileIntegrityError, FileReadError, CHUNK, TAG } from '../public/file-crypto.js'
import { sniff, accepted, typeOf, safeName } from '../public/file-types.js'
import { newId } from '../public/crypto.js'

const node = (b) => createHash('sha256').update(b).digest('hex')
const hex = (b) => Buffer.from(b).toString('hex')
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer())
const same = async (blob, data) => assert.equal(node(await bytesOf(blob)), node(data))
const refused = (promise) => assert.rejects(promise, FileIntegrityError)

test('SHA-256 piece by piece is Node\'s, for every length around the block edges and any split', () => {
  for (const length of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000, 70_001]) {
    const data = randomBytes(length)
    for (const step of [1, 7, 63, 64, 65, 4096, Infinity]) {
      if (step < 7 && length > 2000) continue
      const h = createSha256()
      for (let at = 0; at < length; at += step) h.update(data.subarray(at, Math.min(length, at + step)))
      assert.equal(hex(h.digest()), node(data), `${length} by ${step}`)
    }
  }
})

test('a file sealed and opened is the same file; the sealed length says the size only to the chunk', async () => {
  const chunk = 64
  for (const size of [1, 63, 64, 65, 127, 128, 129, 1000]) {
    const data = randomBytes(size)
    const id = newId()
    const { meta, blob, sha256 } = await sealFile(new Blob([data]), { id, chunk })
    assert.equal(blob.size, sealedSize(size, chunk))
    assert.equal(blob.size, chunkCount(size, chunk) * (chunk + TAG))
    assert.equal(sha256, node(await bytesOf(blob)), 'the hash declared at upload is that of the sealed bytes')
    assert.equal(meta.size, size)
    assert.deepEqual(Object.keys(meta).sort(), ['chunk', 'fk', 'id', 'iv', 'sha256', 'size', 'v'])
    await same(await openFile(blob, meta), data)
  }
  const a = await sealFile(new Blob([randomBytes(1)]), { id: newId(), chunk })
  const b = await sealFile(new Blob([randomBytes(chunk)]), { id: newId(), chunk })
  assert.equal(a.blob.size, b.blob.size)
})

test('with the real 1 MiB chunks: progress, a key of its own for each file, nothing of the plain file in the sealed one', async () => {
  const data = Buffer.concat([Buffer.from('Dear Sam, '.repeat(1000)), randomBytes(CHUNK * 2)])
  const file = new Blob([data])
  const steps = []
  const one = await sealFile(file, { id: newId(), onProgress: (p) => steps.push(p) })
  const two = await sealFile(file, { id: newId() })
  assert.equal(one.meta.chunk, CHUNK)
  assert.equal(one.blob.size, 3 * (CHUNK + TAG))
  assert.deepEqual(steps, [1 / 3, 2 / 3, 1])
  assert.notEqual(one.meta.fk, two.meta.fk)
  assert.notEqual(one.sha256, two.sha256)
  assert.equal(Buffer.from(await bytesOf(one.blob)).includes('Dear Sam, '), false)
  const back = []
  await same(await openFile(one.blob, one.meta, { onProgress: (p) => back.push(p) }), data)
  assert.deepEqual(back, [1 / 3, 2 / 3, 1])
})

test('a changed, cut, extended, reordered, repeated or borrowed part is refused: never a partial file', async () => {
  const chunk = 32
  const part = chunk + TAG
  const data = randomBytes(chunk * 3 + 5) // four chunks
  const id = newId()
  const { meta, blob } = await sealFile(new Blob([data]), { id, chunk })
  const sealed = Buffer.from(await bytesOf(blob))
  const parts = [0, 1, 2, 3].map((i) => sealed.subarray(i * part, (i + 1) * part))
  const open = (bytes, m = meta) => openFile(new Blob([bytes]), m)

  // tampered: one bit anywhere, the data or a tag
  for (let at = 0; at < sealed.length; at += 7) {
    const bad = Buffer.from(sealed)
    bad[at] ^= 1
    await refused(open(bad))
  }
  // truncated: at any length, a whole chunk or part of one
  for (const length of [0, 1, part - 1, part, part * 2, part * 3, sealed.length - 1]) await refused(open(sealed.subarray(0, length)))
  // extended
  await refused(open(Buffer.concat([sealed, Buffer.alloc(1)])))
  await refused(open(Buffer.concat([sealed, parts[3]])))
  // reordered, repeated, dropped from the middle
  await refused(open(Buffer.concat([parts[1], parts[0], parts[2], parts[3]])))
  await refused(open(Buffer.concat([parts[0], parts[1], parts[3], parts[2]])))
  await refused(open(Buffer.concat([parts[0], parts[0], parts[2], parts[3]])))
  await refused(open(Buffer.concat([parts[0], parts[2], parts[3]])))
  // a chunk of another file, even one sealed with the same details
  const other = await sealFile(new Blob([data]), { id, chunk })
  const theirs = Buffer.from(await bytesOf(other.blob))
  await refused(open(Buffer.concat([parts[0], theirs.subarray(part, part * 2), parts[2], parts[3]])))
  // cut short with details that claim it: the last chunk left says it is not the last
  await refused(open(sealed.subarray(0, part * 3), { ...meta, size: chunk * 3 }))
  // details that do not fit: another id, another key, a size one byte off (caught by the hash of the whole), a wrong hash
  await refused(open(sealed, { ...meta, id: newId() }))
  await refused(open(sealed, { ...meta, fk: other.meta.fk }))
  await refused(open(sealed, { ...meta, size: meta.size - 1 }))
  await refused(open(sealed, { ...meta, size: meta.size + 1 }))
  await refused(open(sealed, { ...meta, sha256: other.meta.sha256.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) }))
  for (const bad of [null, {}, { ...meta, v: 2 }, { ...meta, size: 0 }, { ...meta, chunk: 0 }, { ...meta, iv: 'x' }]) await refused(openFile(blob, bad))
  // and the untouched one still opens
  await same(await open(sealed), data)
})

test('a file that changes or cannot be read while it is added is not sealed short', async () => {
  const shrunk = { size: 100, slice: () => new Blob([new Uint8Array(10)]) }
  await assert.rejects(sealFile(shrunk, { id: newId(), chunk: 64 }), FileReadError)
  const gone = { size: 100, slice: () => ({ arrayBuffer: async () => { throw new Error('NotReadableError') } }) }
  await assert.rejects(sealFile(gone, { id: newId(), chunk: 64 }), FileReadError)
  await assert.rejects(sealFile(new Blob([]), { id: newId() }), FileReadError)
})

test('only PDFs, photos, audio and video are taken, by name and bytes; the shown type comes from the bytes', () => {
  const head = (...parts) => new Uint8Array(Buffer.concat([...parts.map((p) => Buffer.from(p)), Buffer.alloc(32)]))
  const pdf = head('%PDF-1.7')
  const jpg = head([0xff, 0xd8, 0xff, 0xe0])
  const m4a = head([0, 0, 0, 32], 'ftypM4A ')
  const mp4 = head([0, 0, 0, 32], 'ftypisom')
  const mov = head([0, 0, 0, 20], 'ftypqt  ')
  const heic = head([0, 0, 0, 24], 'ftypheic')
  assert.deepEqual(accepted('will.PDF', pdf), { kind: 'pdf', type: 'application/pdf' })
  assert.equal(accepted('photo.jpeg', jpg).type, 'image/jpeg')
  assert.equal(accepted('IMG_1.HEIC', heic).type, 'image/heic')
  assert.equal(accepted('memo.m4a', m4a).kind, 'audio')
  assert.deepEqual(accepted('memo.m4a', mp4), { kind: 'audio', type: 'audio/mp4' })
  assert.equal(accepted('film.mp4', mp4).kind, 'video')
  assert.equal(accepted('film.mov', mov).type, 'video/quicktime')
  assert.equal(accepted('film.webm', head([0x1a, 0x45, 0xdf, 0xa3])).kind, 'video')
  assert.equal(accepted('song.mp3', head('ID3')).type, 'audio/mpeg')
  assert.equal(accepted('voice.ogg', head('OggS')).kind, 'audio')
  // a name and bytes that disagree, and anything that could run as a page
  assert.equal(accepted('will.pdf', jpg), null)
  assert.equal(accepted('photo.jpg', head('<html><script>')), null)
  assert.equal(accepted('drawing.svg', head('<svg xmlns=')), null)
  assert.equal(accepted('page.html', head('<!doctype html>')), null)
  assert.equal(accepted('notes.txt', head('hello')), null)
  assert.equal(accepted('noextension', pdf), null)
  assert.equal(typeOf('evil.jpg', head('<html>')), null)
  assert.equal(sniff(new Uint8Array(0)), null)
  assert.equal(safeName('../../etc/passwd'), '_.._etc_passwd')
  assert.equal(safeName('letter‮gpj.exe'), 'lettergpj.exe')
  assert.equal(safeName(''), 'file')
  assert.equal(safeName(`${'a'.repeat(300)}.pdf`).length, 120)
})
