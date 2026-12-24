// Files attached to entries, through the real request handler and the file store on disk (server/storage.js), with the
// browser's own sealing (public/crypto.js, public/file-crypto.js): the signed addresses, what is checked about the
// bytes, the limits, who may open what, and every way a file is deleted from disk.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import * as C from '../public/crypto.js'
import { sealFile, openFile, sealedSize, CHUNK } from '../public/file-crypto.js'
import { start, signIn, OWNER, SISTER, STRANGER, DAY } from './helpers.js'

const FAST = { iterations: 100_000 }
const SEALED = sealedSize(1)
const sha = (b) => createHash('sha256').update(b).digest('hex')

/** The store's addresses start with PUBLIC_URL, which in tests has no port. */
async function app(options) {
  const t = await start(options)
  t.here = (url) => url.replace(t.config.publicUrl, t.base)
  t.stored = () => fs.readdirSync(path.join(t.dataDir, 'files')).sort()
  return t
}

async function setup(settings = {}) {
  const t = await app({ settings })
  const close = async () => { await t.files.flushDeletes(); await t.close() }
  return { t, close }
}

async function lantern(t, identity = OWNER) {
  const owner = await signIn(t, identity)
  const keys = await C.createVaultKeys('a long enough passphrase', FAST)
  const made = await owner.api('POST', '/api/vault', { crypto: keys.crypto, proof: await C.proofOf(keys.master), name: 'Olive', checkinDays: 30, graceDays: 7, waitDays: 2, allowRequests: true })
  assert.equal(made.status, 201)
  return { owner, keys, master: keys.master }
}

async function person(owner, master, name = 'Sam') {
  const id = C.newId()
  const envelope = await C.newEnvelope(master, id)
  const r = await owner.api('POST', '/api/contacts', { id, name, email: `${name.toLowerCase()}@example.test`, relation: '', ...envelope.stored, grants: {}, notify: false })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return { id, envelope }
}

/** A sealed file and the ticket to send it with. */
async function ticketFor(t, owner, data) {
  const id = C.newId()
  const sealed = await sealFile(new Blob([data]), { id })
  const ticket = await owner.api('POST', '/api/files', { id, size: sealed.blob.size, sha256: sealed.sha256 })
  assert.equal(ticket.status, 201, JSON.stringify(ticket.data))
  return { id, sealed, url: t.here(ticket.data.uploadURL), headers: ticket.data.headers }
}

/** What the browser does with one chosen file: seal, ticket, PUT, complete. */
async function upload(t, owner, data) {
  const { id, sealed, url, headers } = await ticketFor(t, owner, data)
  const put = await fetch(url, { method: 'PUT', headers, body: sealed.blob })
  assert.equal(put.status, 200)
  const done = await owner.api('POST', `/api/files/${id}/complete`)
  assert.equal(done.status, 200, JSON.stringify(done.data))
  return { id, meta: { ...sealed.meta, name: 'letter.pdf', type: 'application/pdf' }, data }
}

/** Saves an entry holding `files`, shared with `people`. */
async function save(owner, master, { id = C.newId(), files = [], keep = files.map((f) => f.id), remove = [], people = [], ek } = {}) {
  const envelopes = Object.fromEntries(people.map((p) => [p.id, p.envelope.env]))
  const s = await C.sealEntry(master, id, { category: 'letters', title: 'For you', text: 'x', files: files.map((f) => f.meta) }, envelopes, ek)
  const all = (await owner.api('GET', '/api/vault')).data.contacts.length
  const audience = people.length || all ? 'some' : 'all'
  const r = await owner.api('PUT', `/api/entries/${id}`, { body: s.body, ownerKey: s.ownerKey, audience, grants: s.grants, files: keep, removeFiles: remove })
  return { id, ek: s.ek, r }
}

/** Downloads from a signed address and opens the bytes as the browser does. */
async function opened(t, url, file) {
  const r = await fetch(t.here(url))
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'application/octet-stream')
  assert.equal(r.headers.get('content-disposition'), 'attachment')
  const plain = await openFile(await r.blob(), file.meta)
  assert.equal(sha(new Uint8Array(await plain.arrayBuffer())), sha(file.data))
}

test('a file is stored sealed on disk and comes back whole; its addresses are signed and expire', async () => {
  const { t, close } = await setup()
  try {
    const { owner, master } = await lantern(t)
    const data = Buffer.from('the plain words of a will '.repeat(100))
    const file = await upload(t, owner, data)
    assert.equal((await save(owner, master, { files: [file] })).r.status, 201)
    const [name] = t.stored()
    const onDisk = fs.readFileSync(path.join(t.dataDir, 'files', name))
    assert.equal(onDisk.length, SEALED)
    assert.equal(onDisk.includes('the plain words'), false)

    const link = await owner.api('GET', `/api/files/${file.id}/link`)
    assert.equal(link.status, 200)
    await opened(t, link.data.url, file)
    const url = new URL(t.here(link.data.url))
    const get = (change) => { const u = new URL(url); change(u); return fetch(u).then((r) => r.status) }
    assert.equal(await get((u) => u.searchParams.set('sig', 'A'.repeat(43))), 403)
    assert.equal(await get((u) => u.searchParams.delete('sig')), 403)
    assert.equal(await get((u) => u.searchParams.set('exp', String(Number(u.searchParams.get('exp')) + 60_000))), 403)
    assert.equal(await get((u) => { u.pathname = u.pathname.replace(/[^/]+$/, 'B'.repeat(22)) }), 403)
    assert.equal((await fetch(url, { method: 'PUT', body: 'x' })).status, 404, 'a download address takes no upload')
    t.advance(6 * 60_000)
    assert.equal(await get(() => {}), 403, 'expired')
  } finally { await close() }
})

test('bytes that are not what was declared never become part of an entry', async () => {
  const { t, close } = await setup()
  try {
    const { owner, master } = await lantern(t)
    const { id, sealed, url, headers } = await ticketFor(t, owner, randomBytes(100))
    assert.equal((await owner.api('POST', `/api/files/${id}/complete`)).data.error, 'not_uploaded')
    assert.equal((await fetch(url, { method: 'PUT', headers, body: 'short' })).status, 400)
    assert.equal((await fetch(url, { method: 'PUT', headers, body: Buffer.alloc(sealed.blob.size + 1) })).status, 400)
    const wrong = Buffer.from(await sealed.blob.arrayBuffer())
    wrong[5] ^= 1
    assert.equal((await fetch(url, { method: 'PUT', headers, body: wrong })).status, 200)
    const done = await owner.api('POST', `/api/files/${id}/complete`)
    assert.equal(done.status, 422)
    assert.equal(done.data.error, 'file_mismatch')
    assert.equal(t.db.file(id), null)
    assert.deepEqual(t.stored(), [])
    const { r } = await save(owner, master, { files: [{ id, meta: { ...sealed.meta, name: 'a.pdf', type: 'application/pdf' } }] })
    assert.equal(r.data.error, 'files_missing')
  } finally { await close() }
})

/** A PUT that sends all but the last byte and then waits. */
function stalled(url, headers, bytes) {
  let cut
  const request = new Promise((resolve) => {
    const r = http.request(url, { method: 'PUT', headers: { ...headers, 'content-length': bytes.length } }, (res) => resolve(res.statusCode))
    r.on('error', () => resolve('cut'))
    r.on('close', () => resolve('cut'))
    r.write(bytes.subarray(0, -1))
    cut = () => r.destroy()
  })
  return { request, cut: () => cut() }
}
const soon = () => new Promise((r) => setTimeout(r, 100))

test('an upload still running cannot be confirmed, and taking the file back stops it and frees the disk', async () => {
  const { t, close } = await setup()
  try {
    const { owner } = await lantern(t)
    const { id, sealed, url, headers } = await ticketFor(t, owner, randomBytes(100))
    const bytes = Buffer.from(await sealed.blob.arrayBuffer())
    assert.equal((await fetch(url, { method: 'PUT', headers, body: bytes })).status, 200)
    const again = stalled(url, headers, bytes) // a second upload over an accepted one
    await soon()
    assert.equal((await owner.api('POST', `/api/files/${id}/complete`)).data.error, 'not_uploaded')
    assert.equal(t.stored().length, 1)
    assert.equal((await owner.api('DELETE', `/api/files/${id}`)).status, 200)
    await t.files.flushDeletes()
    assert.equal(await again.request, 'cut')
    await soon()
    assert.deepEqual(t.stored(), [])
  } finally { await close() }
})

test('limits: whole sealed chunks only, the size and number of files, the room each person has', async () => {
  const { t, close } = await setup({ maxFiles: 2, maxFileMb: 2, storageLimitMb: 4 })
  try {
    const { owner } = await lantern(t)
    const ask = (size, extra = {}) => owner.api('POST', '/api/files', { id: C.newId(), size, sha256: 'a'.repeat(64), ...extra })
    for (const size of [0, 1000, SEALED - 1, SEALED + 1, -SEALED, 1.5, '1048592']) assert.equal((await ask(size)).status, 400, String(size))
    assert.equal((await ask(SEALED, { sha256: 'A'.repeat(64) })).status, 400)
    assert.equal((await ask(SEALED, { id: 'short' })).status, 400)
    assert.equal((await ask(SEALED * 3)).data.error, 'file_too_large')
    assert.equal((await owner.api('GET', '/api/files')).data.maxBytes, 2 * CHUNK)
    assert.equal((await ask(SEALED * 2)).status, 201)
    const over = await ask(SEALED * 2)
    assert.equal(over.data.error, 'storage_quota', 'what is promised counts against the room too')
    assert.equal((await ask(SEALED)).status, 201)
    assert.equal((await ask(SEALED)).data.error, 'too_many_files')
  } finally { await close() }
})

test('a chosen person gets a file only when it is open, with their card, and only from an entry given to them', async () => {
  const { t, close } = await setup()
  try {
    const { owner, master } = await lantern(t)
    const sam = await person(owner, master, 'Sam')
    const eve = await person(owner, master, 'Eve')
    const forSam = await upload(t, owner, randomBytes(2000))
    const forEve = await upload(t, owner, randomBytes(2000))
    assert.equal((await save(owner, master, { files: [forSam], people: [sam] })).r.status, 201)
    assert.equal((await save(owner, master, { files: [forEve], people: [eve] })).r.status, 201)

    const held = await signIn(t, SISTER, `/k/${sam.id}`)
    const keyCheck = await C.keyCheck(C.cardBytes(sam.envelope.card))
    const ask = (file, key = keyCheck) => held.api('POST', `/api/held/${sam.id}/file`, { keyCheck: key, file })
    assert.equal((await ask(forSam.id)).data.error, 'not_open')
    assert.equal((await ask(forSam.id, 'A'.repeat(43))).status, 403)

    const v = t.db.vaultOf(OWNER.sub)
    t.db.setState(v.id, 'open')
    const open = await held.api('POST', `/api/held/${sam.id}/open`, { keyCheck })
    assert.deepEqual(open.data.files.map((f) => f.id), [forSam.id])
    const link = await ask(forSam.id)
    assert.equal(link.status, 200)
    await opened(t, link.data.url, forSam)
    // not theirs, and no such file: the same answer
    const theirs = await ask(forEve.id)
    const none = await ask(C.newId())
    assert.equal(theirs.status, 404)
    assert.deepEqual(theirs.data, none.data)
    // another account, with the right card
    const stranger = await signIn(t, STRANGER, `/k/${sam.id}`)
    assert.equal((await stranger.api('POST', `/api/held/${sam.id}/file`, { keyCheck, file: forSam.id })).status, 403)
    // closed again: no more links
    t.db.setState(v.id, 'active')
    assert.equal((await ask(forSam.id)).data.error, 'not_open')
  } finally { await close() }
})

test('one Lantern cannot reach, confirm, take or delete another\'s file', async () => {
  const { t, close } = await setup()
  try {
    const mine = await lantern(t)
    const file = await upload(t, mine.owner, randomBytes(10))
    assert.equal((await save(mine.owner, mine.master, { files: [file] })).r.status, 201)
    const pending = await upload(t, mine.owner, randomBytes(10))
    const theirs = await lantern(t, SISTER)
    for (const [method, p] of [['GET', `/api/files/${file.id}/link`], ['POST', `/api/files/${file.id}/complete`], ['DELETE', `/api/files/${pending.id}`]]) {
      assert.equal((await theirs.owner.api(method, p)).status, 404, p)
    }
    const taken = await save(theirs.owner, theirs.master, { files: [], keep: [pending.id] })
    assert.equal(taken.r.data.error, 'files_missing')
    assert.equal((await theirs.owner.api('POST', '/api/files', { id: file.id, size: SEALED, sha256: 'a'.repeat(64) })).status, 409)
    assert.equal(t.stored().length, 2)
  } finally { await close() }
})

test('every way a file goes deletes it from disk: taken out, its entry, the Lantern, the account, an upload nobody saved', async () => {
  const { t, close } = await setup()
  const gone = async (n) => { await t.files.flushDeletes(); assert.equal(t.stored().length, n) }
  try {
    let l = await lantern(t)
    const make = async (n) => { const out = []; for (let i = 0; i < n; i++) out.push(await upload(t, l.owner, randomBytes(10))); return out }

    let [a, b] = await make(2)
    const entry = await save(l.owner, l.master, { files: [a, b] })
    await gone(2)
    assert.equal((await save(l.owner, l.master, { id: entry.id, ek: entry.ek, files: [b], remove: [a.id] })).r.status, 200)
    await gone(1)
    assert.equal((await l.owner.api('DELETE', `/api/entries/${entry.id}`)).status, 200)
    await gone(0)

    ;[a] = await make(1)
    await save(l.owner, l.master, { files: [a] })
    await make(1) // one never saved goes with it
    assert.equal((await l.owner.api('DELETE', '/api/vault', { confirm: 'delete', proof: await C.proofOf(l.master) })).status, 200)
    await gone(0)

    l = await lantern(t)
    ;[a] = await make(1)
    await save(l.owner, l.master, { files: [a] })
    t.db.deletePerson(OWNER.sub)
    await gone(0)

    // cancelled in the editor; and uploads nobody saved, swept after a day (not confirmed: after two hours)
    l = await lantern(t, SISTER)
    ;[a] = await make(1)
    assert.equal((await l.owner.api('DELETE', `/api/files/${a.id}`)).status, 200)
    await gone(0)
    const [kept] = await make(1)
    await save(l.owner, l.master, { files: [kept] })
    assert.equal((await l.owner.api('DELETE', `/api/files/${kept.id}`)).status, 404, 'a file of an entry goes only by saving the entry')
    await make(1)
    assert.equal((await l.owner.api('POST', '/api/files', { id: C.newId(), size: SEALED, sha256: 'a'.repeat(64) })).status, 201)
    t.advance(3 * 3600e3)
    assert.equal(t.files.sweep(), 1)
    await gone(2)
    t.advance(DAY)
    assert.equal(t.files.sweep(), 1)
    await gone(1)
    t.advance(365 * DAY)
    assert.equal(t.files.sweep(), 0, 'what an entry holds is never swept')
  } finally { await close() }
})

test('a file that is gone from disk says so and is logged', async () => {
  const { t, close } = await setup()
  try {
    const { owner, master } = await lantern(t)
    const a = await upload(t, owner, randomBytes(10))
    await save(owner, master, { files: [a] })
    fs.rmSync(path.join(t.dataDir, 'files', t.db.file(a.id).object_id))
    const lost = await owner.api('GET', `/api/files/${a.id}/link`)
    assert.equal(lost.status, 404)
    assert.equal(lost.data.error, 'file_missing')
    assert.ok(t.events.includes('files.missing'))
    assert.equal(t.db.filesOfVault(t.db.vaultOf(OWNER.sub).id).length, 1, 'the record stays')
  } finally { await close() }
})

test('FILES_ENABLED=false after files were added: nothing new is added; what is there is listed, opened and removed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lantern-off-'))
  const dbFile = path.join(dir, 'lantern.db')
  try {
    let t = await app({ dbFile, dataDir: dir })
    const l = await lantern(t)
    const file = await upload(t, l.owner, randomBytes(3000))
    const entry = await save(l.owner, l.master, { files: [file] })
    const unsaved = await upload(t, l.owner, randomBytes(10))
    await t.close()
    t.db.close()

    t = await app({ dbFile, dataDir: dir, settings: { filesEnabled: false } })
    try {
      const owner = await signIn(t, OWNER)
      assert.equal((await owner.api('POST', '/api/files', { id: C.newId(), size: SEALED, sha256: 'a'.repeat(64) })).status, 404)
      assert.equal((await owner.api('GET', '/api/files')).status, 404)
      assert.equal((await owner.api('POST', `/api/files/${unsaved.id}/complete`)).status, 404)
      assert.equal((await owner.api('GET', '/api/me')).data.files, false)
      const link = await owner.api('GET', `/api/files/${file.id}/link`)
      assert.equal(link.status, 200)
      await opened(t, link.data.url, file)
      assert.match((await owner.get('/app')).headers.get('content-security-policy'), /img-src 'self' data: blob:/)
      assert.equal((await owner.api('DELETE', `/api/files/${unsaved.id}`)).status, 200)
      assert.equal((await save(owner, l.master, { id: entry.id, ek: entry.ek, remove: [file.id] })).r.status, 200)
      await t.files.flushDeletes()
      assert.deepEqual(t.stored(), [])
    } finally { await t.close(); t.db.close() }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
