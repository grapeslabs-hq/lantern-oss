// Hardening: invitations cannot be used to spam, the lockout of a
// card cannot be used against its holder, what cannot be undone needs the proof of the master key and tells the owner,
// the people's server halves are encrypted at rest, and a full rate-limit map never forgets everyone at once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as C from '../public/crypto.js'
import { start, signIn, fakeMailer, OWNER, SISTER, STRANGER, DAY, SAME_ORIGIN } from './helpers.js'
import { INVITE_CAPS, LIMITS } from '../server/app.js'
import { openDb } from '../server/db.js'
import { email, mailName } from '../server/mail.js'
import { makeRoom } from '../server/limits.js'
import { createAtRest } from '../server/atrest.js'

const FAST = { iterations: 100_000 }
const KEY = 'k'.repeat(32)
const QUIET = { warn() {}, log() {}, error() {} }

async function createLantern(owner, { name = 'Olive', proof = true } = {}) {
  const keys = await C.createVaultKeys('a long enough passphrase', FAST)
  const r = await owner.api('POST', '/api/vault', { crypto: keys.crypto, name, checkinDays: 30, graceDays: 7, waitDays: 2, allowRequests: true, ...(proof ? { proof: await C.proofOf(keys.master) } : {}) })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return { ...keys, proof: await C.proofOf(keys.master) }
}

async function addPerson(owner, master, { name = 'Sam', email = 'sam@example.test', notify = false } = {}) {
  const id = C.newId()
  const envelope = await C.newEnvelope(master, id)
  const r = await owner.api('POST', '/api/contacts', { id, name, email, relation: '', ...envelope.stored, grants: {}, notify })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return { id, envelope, data: r.data }
}

const invites = (mailer) => mailer.sent.filter((m) => m.subject === 'You were chosen as a trusted person in a Lantern')


test('invitations are capped per account per day, and deleting people frees nothing', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    const owner = await signIn(t, OWNER)
    const { master, proof } = await createLantern(owner)
    for (let i = 0; i < INVITE_CAPS.owner; i++) {
      const p = await addPerson(owner, master, { name: `P${i}`, email: `p${i}@example.test`, notify: true })
      assert.equal(p.data.invite, undefined)
      assert.equal((await owner.api('DELETE', `/api/contacts/${p.id}`, { proof })).status, 200, 'deleting the person does not free the allowance')
    }
    assert.equal(invites(mailer).length, INVITE_CAPS.owner)
    const over = await addPerson(owner, master, { name: 'Late', email: 'late@example.test', notify: true })
    assert.equal(over.data.invite, 'limited', 'the person is added, the owner is told no email went')
    assert.equal(over.data.contacts.some((c) => c.id === over.id), true)
    assert.equal(invites(mailer).length, INVITE_CAPS.owner, 'no email')
    assert.ok(over.data.events.some((e) => e.kind === 'mail_contact' && e.detail === 'invite:limited'))
    // the day passes
    t.advance(DAY + 1000)
    const next = await signIn(t, OWNER)
    const again = await addPerson(next, master, { name: 'Later', email: 'later@example.test', notify: true })
    assert.equal(again.data.invite, undefined)
    assert.equal(invites(mailer).length, INVITE_CAPS.owner + 1)
    // deleting the whole Lantern and starting another does not free it either (the count is per account, not per Lantern)
    for (let i = 0; i < INVITE_CAPS.owner - 1; i++) await addPerson(next, master, { name: `Q${i}`, email: `q${i}@example.test`, notify: true })
    assert.equal(t.db.takeInvite(OWNER.sub, 'z@example.test', INVITE_CAPS), 'owner')
    assert.equal((await next.api('DELETE', '/api/vault', { confirm: 'delete', proof })).status, 200)
    assert.equal(t.db.takeInvite(OWNER.sub, 'z@example.test', INVITE_CAPS), 'owner')
  } finally { await t.close() }
})

test('one address gets few invitations a day whoever sends them; the app has a cap too; rows are not tied to people', () => {
  const db = openDb(':memory:', { log: QUIET })
  const caps = { owner: 100, address: 3, app: 5 }
  for (let i = 0; i < 3; i++) assert.equal(db.takeInvite(`owner${i}`, i % 2 ? 'Target+tag@Example.test' : 'target@example.test', caps), 'ok')
  assert.equal(db.takeInvite('owner9', 'TARGET@example.test', caps), 'address', 'case and +tags do not make another address')
  assert.equal(db.takeInvite('owner1', 'a@example.test', caps), 'ok')
  assert.equal(db.takeInvite('owner2', 'b@example.test', caps), 'ok')
  assert.equal(db.takeInvite('owner3', 'c@example.test', caps), 'app', 'the whole app has a daily cap')
  db.close()
})

test('an address changed while an invitation waits does not redirect it', async () => {
  const mailer = fakeMailer({ result: 'retry' })
  const t = await start({ mailer })
  try {
    const owner = await signIn(t, OWNER)
    const { master } = await createLantern(owner)
    const sam = await addPerson(owner, master, { notify: true })
    assert.equal(t.db.pendingMail(t.db.vaultOf(OWNER.sub).id).filter((m) => m.kind === 'invite').length, 1)
    assert.equal((await owner.api('PUT', `/api/contacts/${sam.id}`, { name: 'Sam', email: 'other@example.test', relation: '' })).status, 200)
    assert.equal(t.db.pendingMail(t.db.vaultOf(OWNER.sub).id).filter((m) => m.kind === 'invite').length, 0)
  } finally { await t.close() }
})

test('the owner\'s name is not in any subject and cannot carry a link or an address into an email body', () => {
  const nasty = 'WIN BIG at https://spam.example/x or mail a@b.example! www.spam.test <b>now</b>'
  for (const lang of ['en', 'de', 'hi', 'pl']) {
    for (const kind of ['invite', 'open', 'request_received', 'request_declined']) {
      const m = email(kind, lang, { name: 'Sam', owner: nasty, link: 'https://lantern.example/k/x', date: 'D' })
      assert.doesNotMatch(m.subject, /WIN|spam|Olive/i, `${lang} ${kind} subject`)
      assert.doesNotMatch(m.text.replace('https://lantern.example/k/x', ''), /https?:|www\.|@|<|spam/i, `${lang} ${kind} body`)
    }
  }
  assert.equal(mailName('  Olive\u0000   Rossi\n'), 'Olive Rossi')
  assert.equal(mailName("Ana-María O'Brien Jr."), "Ana-María O'Brien Jr.")
  assert.equal(mailName('श्वेता शर्मा'), 'श्वेता शर्मा')
  assert.equal(mailName('http://x.test'), 'Lantern')
  assert.equal(mailName('x'.repeat(200)).length, 40)
  // the greeting is a name too
  assert.doesNotMatch(email('invite', 'en', { name: 'visit www.spam.test', owner: 'Olive', link: 'l' }).text, /spam/)
})

test('invitations never hold back the owner\'s mail: warnings come first when both wait, and a full day of invitations does not stop them', async () => {
  const mailer = fakeMailer({ result: 'retry' })
  const t = await start({ mailer })
  try {
    const owner = await signIn(t, OWNER)
    const { master } = await createLantern(owner)
    for (let i = 0; i < 5; i++) await addPerson(owner, master, { name: `P${i}`, email: `p${i}@example.test`, notify: true })
    const vid = t.db.vaultOf(OWNER.sub).id
    // an owner mail queued after the invitations is tried before them
    t.db.queueMail({ vaultId: vid, audience: 'owner', kind: 'reminder', to: 'olive@example.test', subject: 's', text: 't', language: 'en', idempotencyKey: 'lantern-1-reminder-x', warns: false, phase: null }, t.clock.now, t.clock.now)
    const due = t.db.dueMail(t.clock.now + DAY, 50).map((id) => t.db.mail(id).audience)
    assert.equal(due[0], 'owner')
    assert.deepEqual(due.slice(1), Array(5).fill('contact'))
    // the cap is reached: the warning to the owner still goes out
    mailer.result = 'sent'
    for (let i = 0; i < INVITE_CAPS.owner; i++) t.db.takeInvite(OWNER.sub, `x${i}@example.test`, INVITE_CAPS)
    await t.pass(30 * DAY + 3600e3)
    assert.equal(t.db.vaultOf(OWNER.sub).state, 'overdue')
    assert.ok(mailer.accepted.some((m) => m.to === OWNER.email && m.kind === 'due'))
  } finally { await t.close() }
})


test('wrong keys count per card and per caller: a stranger cannot lock the person out', async () => {
  const t = await start({ trustProxy: true })
  try {
    const owner = await signIn(t, OWNER)
    const { master } = await createLantern(owner)
    const sam = await addPerson(owner, master)
    const right = await C.keyCheck(C.cardBytes(sam.envelope.cardCode))
    const wrong = 'A'.repeat(43)
    const eve = await signIn(t, STRANGER, '/app', { ip: '198.51.100.7' })
    const sister = await signIn(t, SISTER, '/app', { ip: '203.0.113.9' })
    for (let i = 0; i < 10; i++) assert.equal((await eve.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: wrong })).status, 403)
    assert.equal((await eve.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: right })).status, 429, 'the stranger is locked, even with the right key')
    // the account counts too: the stranger moving to another address is still locked
    const eveElsewhere = await signIn(t, STRANGER, '/app', { ip: '192.0.2.44' })
    assert.equal((await eveElsewhere.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: wrong })).status, 429)
    // the address counts too: another account from the same address is locked as well (it shares the caller)
    const other = await signIn(t, { ...STRANGER, userID: '5005', sub: '5005', username: 'mal', email: 'mal@example.test' }, '/app', { ip: '198.51.100.7' })
    assert.equal((await other.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: wrong })).status, 429)
    assert.equal((await sister.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: right })).status, 200, 'the person is not locked')
    // and it ends after the hour
    t.advance(3600e3 + 1)
    assert.equal((await eve.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: wrong })).status, 403, 'unlocked, and refused because the card is another account\'s')
  } finally { await t.close() }
})

test('the check-in token changes when the Lantern opens: the old link no longer closes it', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    const owner = await signIn(t, OWNER)
    await createLantern(owner)
    await t.pass(30 * DAY)
    const link = /http:\/\/127\.0\.0\.1(\/checkin\?v=\d+&t=[^\s]+)/.exec(mailer.sent.filter((m) => m.to === OWNER.email).at(-1).text)[1]
    await t.pass(7 * DAY)
    await t.pass(2 * DAY + 3600e3)
    const v = t.db.vaultOf(OWNER.sub)
    assert.equal(v.state, 'open')
    const u = new URL(link, 'http://x')
    assert.notEqual(u.searchParams.get('t'), v.checkin_token)
    const post = await t.req('/checkin', { method: 'POST', headers: { ...SAME_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ v: u.searchParams.get('v'), t: u.searchParams.get('t') }).toString() })
    assert.equal(post.status, 404)
    assert.equal(t.db.vaultOf(OWNER.sub).state, 'open')
    // the owner closes it, signed in (their own explicit choice)
    const again = await signIn(t, OWNER)
    assert.equal((await again.api('POST', '/api/vault/checkin')).data.vault.state, 'active')
  } finally { await t.close() }
})

test('delete, a new card, shorter periods and new keys need the proof of the master key, and tell the owner', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    const owner = await signIn(t, OWNER)
    const { master, proof, crypto } = await createLantern(owner)
    const sam = await addPerson(owner, master)
    const wrongProof = await C.proofOf(C.randomBytes(32))
    const notices = () => mailer.sent.filter((m) => m.to === OWNER.email && ['deleted', 'person_removed', 'card_replaced', 'opens_sooner', 'keys_changed'].includes(m.kind)).map((m) => m.kind)

    // shorter or looser settings: refused with a session alone, with a wrong proof
    const shorter = { name: 'Olive', checkinDays: 30, graceDays: 7, waitDays: 2, allowRequests: true }
    assert.equal((await owner.api('PUT', '/api/vault/settings', { ...shorter, checkinDays: 30 })).status, 200, 'nothing shorter: no proof needed, no notice')
    assert.deepEqual(notices(), [])
    assert.equal((await owner.api('PUT', '/api/vault/settings', { ...shorter, waitDays: 7, graceDays: 14, checkinDays: 90 })).status, 200, 'longer: no proof needed')
    const longer = { ...shorter, checkinDays: 90, graceDays: 14, waitDays: 7 }
    assert.equal((await owner.api('PUT', '/api/vault/settings', { ...longer, waitDays: 2 })).status, 403)
    assert.equal((await owner.api('PUT', '/api/vault/settings', { ...longer, waitDays: 2, proof: wrongProof })).status, 403)
    assert.equal(t.db.vaultOf(OWNER.sub).wait_days, 7)
    assert.equal((await owner.api('PUT', '/api/vault/settings', { ...longer, waitDays: 2, proof })).status, 200)
    assert.equal(t.db.vaultOf(OWNER.sub).wait_days, 2)
    assert.deepEqual(notices(), ['opens_sooner'])
    // requests switched on count as opening sooner
    assert.equal((await owner.api('PUT', '/api/vault/settings', { ...longer, waitDays: 2, allowRequests: false })).status, 200)
    assert.equal((await owner.api('PUT', '/api/vault/settings', { ...longer, waitDays: 2, allowRequests: true })).status, 403)

    // new keys
    const raw = C.randomBytes(16)
    const fresh = await C.wrapMaster(master, null, raw, { keep: crypto })
    assert.equal((await owner.api('PUT', '/api/vault/crypto', { crypto: fresh, kind: 'recovery_changed' })).status, 403)
    assert.equal((await owner.api('PUT', '/api/vault/crypto', { crypto: fresh, kind: 'recovery_changed', proof })).status, 200)
    assert.deepEqual(notices().at(-1), 'keys_changed')

    // a new card unlinks the account that confirmed the old one
    const sister = await signIn(t, SISTER)
    const check = await C.keyCheck(C.cardBytes(sam.envelope.cardCode))
    assert.equal((await sister.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: check })).status, 200)
    assert.equal(t.db.contact(sam.id).linked_sub, SISTER.sub)
    const card = await C.newEnvelope(master, sam.id)
    assert.equal((await owner.api('POST', `/api/contacts/${sam.id}/rekey`, { ...card.stored, grants: {}, proof })).status, 200)
    assert.equal(t.db.contact(sam.id).linked_sub, null, 'the old holder is unlinked')
    assert.equal(t.db.contact(sam.id).accepted_at, null)
    assert.deepEqual((await sister.api('GET', '/api/me')).data.held, [])
    assert.equal(notices().at(-1), 'card_replaced')

    // removing a person, and the Lantern
    assert.equal((await owner.api('DELETE', `/api/contacts/${sam.id}`, { proof: wrongProof })).status, 403)
    assert.equal((await owner.api('DELETE', `/api/contacts/${sam.id}`, { proof })).status, 200)
    assert.equal(notices().at(-1), 'person_removed')
    const removed = mailer.sent.filter((m) => m.kind === 'person_removed').at(-1)
    assert.match(removed.text, /Sam was removed/)
    assert.equal((await owner.api('DELETE', '/api/vault', { confirm: 'delete' })).status, 403)
    assert.equal((await owner.api('DELETE', '/api/vault', { confirm: 'delete', proof })).status, 200)
    assert.equal(notices().at(-1), 'deleted')
    assert.equal(t.db.vaultOf(OWNER.sub), null)
    // "That wasn't me" leads to the Account page, where the password is changed; the Lantern itself only while there is one
    for (const m of mailer.sent.filter((x) => notices().includes(x.kind))) assert.match(m.text, /Secure my account\nhttp:\/\/127\.0\.0\.1\/account(\n|$)/, m.kind)
    assert.match(removed.text, /See what happened in Lantern\nhttp:\/\/127\.0\.0\.1\/app$/)
    assert.doesNotMatch(mailer.sent.at(-1).text, /See what happened/)
    // none of these notices carries a key, a card or the proof
    for (const m of mailer.sent) assert.doesNotMatch(m.text, new RegExp(`${proof}|${sam.envelope.cardCode}`))
  } finally { await t.close() }
})

test('ten wrong proofs stop destructive changes for the hour, the right one too', async () => {
  const t = await start()
  try {
    const owner = await signIn(t, OWNER)
    const { proof } = await createLantern(owner)
    for (let i = 0; i < 10; i++) assert.equal((await owner.api('DELETE', '/api/vault', { confirm: 'delete', proof: await C.proofOf(C.randomBytes(32)) })).status, 403)
    assert.equal((await owner.api('DELETE', '/api/vault', { confirm: 'delete', proof })).status, 429)
    t.advance(3600e3 + 1)
    assert.equal((await owner.api('DELETE', '/api/vault', { confirm: 'delete', proof })).status, 200)
  } finally { await t.close() }
})

test('a Lantern made before proofs existed gets its proof once, at its first unlock; until then nothing destructive', async () => {
  const t = await start()
  try {
    const owner = await signIn(t, OWNER)
    const { master } = await createLantern(owner, { proof: false })
    const proof = await C.proofOf(master)
    assert.equal((await owner.api('GET', '/api/vault')).data.vault.proof, false)
    assert.equal((await owner.api('DELETE', '/api/vault', { confirm: 'delete', proof })).status, 403)
    assert.equal((await owner.api('PUT', '/api/vault/proof', { proof: 'short' })).status, 400)
    assert.equal((await owner.api('PUT', '/api/vault/proof', { proof })).status, 200)
    assert.equal((await owner.api('GET', '/api/vault')).data.vault.proof, true)
    assert.equal((await owner.api('PUT', '/api/vault/proof', { proof: await C.proofOf(C.randomBytes(32)) })).status, 409, 'it never changes')
    assert.equal((await owner.api('DELETE', '/api/vault', { confirm: 'delete', proof })).status, 200)
    assert.doesNotMatch(JSON.stringify(t.logs), new RegExp(proof))
  } finally { await t.close() }
})

test('the server halves and card checks are encrypted at rest with LANTERN_AT_REST_KEY; rows from before are encrypted at the next start', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lantern-test-'))
  const file = path.join(dir, 'l.db')
  const raw = (sql) => { const d = new DatabaseSync(file); try { return d.prepare(sql).all() } finally { d.close() } }
  const person = (id) => ({ id, name: 'Sam', email: 'sam@example.test', relation: '', lang: 'en', serverHalf: `half-${id}`, keyCheck: `check-${id}`, ownerWrap: 'x', cardWrap: 'x' })
  try {
    // before the key exists: plain, with a warning
    const warns = []
    let db = openDb(file, { log: { ...QUIET, warn: (m) => warns.push(m) } })
    assert.match(warns[0], /LANTERN_AT_REST_KEY is not set/)
    assert.doesNotMatch(warns[0], new RegExp(KEY))
    const vid = db.createVault({ sub: '1', name: 'O', email: 'o@example.test', lang: 'en', tz: null, crypto: {}, checkinDays: 30, graceDays: 7, waitDays: 2 })
    db.addContact(vid, person('c1'), {})
    assert.equal(raw('SELECT server_half FROM contacts')[0].server_half, 'half-c1')
    assert.equal(db.contact('c1').server_half, 'half-c1')
    db.close()
    // the key is set: the migration encrypts the existing row, and new ones are encrypted
    const logs = []
    db = openDb(file, { atRestKey: KEY, log: { ...QUIET, log: (m) => logs.push(m) } })
    assert.match(logs[0], /1 stored key half/)
    db.addContact(vid, person('c2'), {})
    for (const r of raw('SELECT id, server_half, key_check FROM contacts')) {
      assert.match(r.server_half, /^enc1\./, r.id)
      assert.match(r.key_check, /^enc1\./, r.id)
      assert.doesNotMatch(r.server_half + r.key_check, /half-|check-/)
    }
    assert.deepEqual([db.contact('c1').server_half, db.contact('c1').key_check, db.contact('c2').server_half], ['half-c1', 'check-c1', 'half-c2'])
    assert.equal(db.contacts(vid).length, 2)
    db.rekeyContact(vid, 'c2', { serverHalf: 'new-half', keyCheck: 'new-check', ownerWrap: 'x', cardWrap: 'x' }, {})
    assert.match(raw("SELECT server_half FROM contacts WHERE id = 'c2'")[0].server_half, /^enc1\./)
    assert.equal(db.contact('c2').server_half, 'new-half')
    db.close()
    // a value cannot be moved to another row
    const d = new DatabaseSync(file)
    d.exec("UPDATE contacts SET server_half = (SELECT server_half FROM contacts WHERE id = 'c1') WHERE id = 'c2'")
    d.close()
    db = openDb(file, { atRestKey: KEY, log: QUIET })
    assert.throws(() => db.contact('c2'), /could not be decrypted/)
    db.close()
    // the key must stay: without it, or with another one, the server does not start
    assert.throws(() => openDb(file, { log: QUIET }), /LANTERN_AT_REST_KEY is not set/)
    assert.throws(() => openDb(file, { atRestKey: 'w'.repeat(32), log: QUIET }), /could not be decrypted/)
    assert.throws(() => openDb(file, { atRestKey: 'short', log: QUIET }), /at least 32 characters/)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  assert.equal(createAtRest('').seal('x', 'p'), 'x')
  const a = createAtRest(KEY)
  assert.notEqual(a.seal('x', 'p'), a.seal('x', 'p'), 'a new nonce each time')
})

test('with the key set, a person still confirms their card and reads once it opens', async () => {
  const t = await start({ atRestKey: KEY })
  try {
    const owner = await signIn(t, OWNER)
    const { master } = await createLantern(owner)
    const sam = await addPerson(owner, master)
    const sister = await signIn(t, SISTER)
    const check = await C.keyCheck(C.cardBytes(sam.envelope.cardCode))
    assert.equal((await sister.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: 'A'.repeat(43) })).status, 403)
    assert.equal((await sister.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: check })).status, 200)
    await t.pass(30 * DAY)
    await t.pass(7 * DAY)
    await t.pass(2 * DAY + 3600e3)
    const open = await (await signIn(t, SISTER)).api('POST', `/api/held/${sam.id}/open`, { keyCheck: check })
    assert.equal(open.status, 200)
    assert.equal(open.data.serverHalf, sam.envelope.stored.serverHalf, 'the half handed out is the one the browser made')
  } finally { await t.close() }
})


test('a full map drops expired entries, then the oldest, never everything', () => {
  const map = new Map()
  for (let i = 0; i < 5; i++) map.set(`k${i}`, { reset: i < 2 ? 10 : 100 }) // k0 and k1 expired at time 50
  makeRoom(map, 5, (v) => v.reset < 50)
  assert.deepEqual([...map.keys()], ['k2', 'k3', 'k4'], 'expired first')
  const live = new Map([['a', { reset: 100 }], ['b', { reset: 100 }], ['c', { reset: 100 }]])
  makeRoom(live, 3, (v) => v.reset < 50)
  assert.deepEqual([...live.keys()], ['b', 'c'], 'then the oldest, one to make room')
  const roomy = new Map([['a', { reset: 1 }]])
  makeRoom(roomy, 3, () => true)
  assert.equal(roomy.size, 1, 'nothing is dropped while there is room')
})

test('the handler never clears a map as a whole', () => {
  const source = fs.readFileSync(new URL('../server/app.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /\.clear\(\)/)
})

test('headers: every answer has the strict policy, with nothing from any other site', async () => {
  const t = await start()
  try {
    for (const path of ['/', '/signin', '/app', '/healthz', '/style.css', '/nowhere', '/api/me']) {
      const r = await t.req(path)
      assert.equal(r.headers.get('content-security-policy'), "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'none'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'", path)
      assert.equal(r.headers.get('x-frame-options'), 'DENY', path)
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff', path)
      assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin', path)
    }
  } finally { await t.close() }
})

test('CSRF: a form post must say it comes from Lantern (Sec-Fetch-Site or Origin); another site, a sibling app or no word at all is refused', async () => {
  const t = await start()
  try {
    const me = await signIn(t, OWNER)
    const logout = (headers) => t.req('/logout', { method: 'POST', headers: { cookie: me.cookie, 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: `csrf=${encodeURIComponent(me.csrf)}` })
    for (const headers of [{}, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' }, { origin: 'null' }, { origin: 'http://127.0.0.1.evil.test' }]) {
      assert.equal((await logout(headers)).status, 403, JSON.stringify(headers))
    }
    assert.equal((await me.get('/app')).status, 200, 'still signed in')
    // an API call carries X-Lantern-CSRF, so it needs neither header (a browser sends them anyway); with another site's, it is refused
    assert.equal((await me.api('GET', '/api/me')).status, 200)
    const other = await t.req('/api/vault/checkin', { method: 'POST', headers: { cookie: me.cookie, 'x-lantern-csrf': me.csrf, 'sec-fetch-site': 'same-site' } })
    assert.equal(other.status, 403)
    assert.equal((await logout({ origin: 'http://127.0.0.1' })).status, 303, 'PUBLIC_URL\'s origin')
  } finally { await t.close() }
})

test('a request body that never finishes is dropped', { timeout: 5000 }, async () => {
  const t = await start({ bodyMs: 100 })
  try {
    const outcome = await new Promise((resolve) => {
      const r = http.request(`${t.base}/logout`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': 1000 } }, (res) => resolve(res.statusCode))
      r.on('error', () => resolve('cut'))
      r.write('csrf=')
    })
    assert.equal(outcome, 'cut')
    assert.ok(t.logs.includes('lantern: a request body did not arrive in time, dropped'))
    assert.equal((await t.req('/healthz')).status, 200)
  } finally { await t.close() }
})

test('after a form that is too large, the same connection still answers', { timeout: 3000 }, async () => {
  const t = await start()
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 }) // as Caddy reuses its connections
  const send = (method, path, body = '') => new Promise((resolve, reject) => {
    const headers = body ? { 'content-type': 'application/x-www-form-urlencoded', 'content-length': body.length } : {}
    const r = http.request(`${t.base}${path}`, { method, agent, headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
    r.on('error', reject)
    r.end(body)
  })
  try {
    assert.equal(await send('POST', '/logout', `filler=${'y'.repeat(200_000)}`), 303)
    assert.equal(await send('GET', '/healthz'), 200)
  } finally { agent.destroy(); await t.close() }
})

test('the longest entry Lantern accepts still fits in a request', async () => {
  const t = await start()
  try {
    const owner = await signIn(t, OWNER)
    const { crypto, master } = await C.createVaultKeys('a long enough passphrase', FAST)
    assert.equal((await owner.api('POST', '/api/vault', { crypto, proof: await C.proofOf(master), name: 'Olive', checkinDays: 30, graceDays: 7, waitDays: 2, allowRequests: true })).status, 201)
    const long = `v1.${'A'.repeat(16)}.${'a'.repeat(LIMITS.body - 20)}`
    const r = await owner.api('PUT', `/api/entries/${C.newId()}`, { body: long, ownerKey: `v1.${'A'.repeat(16)}.${'a'.repeat(64)}`, audience: 'all', grants: {} })
    assert.equal(r.status, 201, JSON.stringify(r.data))
  } finally { await t.close() }
})
