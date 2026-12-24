// The whole path through the real request handler, with the browser's cryptography (public/crypto.js) in the test:
// an owner starts a Lantern, writes, adds a person and their key card; the person confirms the card; it stays shut until
// it opens (silence, or a request and the owner's silence), and then the person reads exactly what was shared with them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as C from '../public/crypto.js'
import { hashPassword } from '../server/password.js'
import { start, signIn, OWNER, SISTER, STRANGER, DAY, fakeMailer, SAME_ORIGIN } from './helpers.js'

const FAST = { iterations: 100_000 }

/** What the browser does to start a Lantern; returns the master key and the recovery code. */
async function createLantern(owner, { checkinDays = 30, graceDays = 7, waitDays = 2 } = {}) {
  const keys = await C.createVaultKeys('a long enough passphrase', FAST)
  const r = await owner.api('POST', '/api/vault', { crypto: keys.crypto, proof: await C.proofOf(keys.master), name: 'Olive', checkinDays, graceDays, waitDays, allowRequests: true })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return keys
}

async function addPerson(owner, master, data, { name = 'Sam', email = 'sam@example.test', notify = false } = {}) {
  const id = C.newId()
  const envelope = await C.newEnvelope(master, id)
  const grants = {}
  for (const e of data.entries.filter((x) => x.audience === 'all')) grants[e.id] = await C.seal(envelope.env, await C.entryKeyFor(master, e.id, e.ownerKey), C.LABEL.entryKey(e.id))
  const r = await owner.api('POST', '/api/contacts', { id, name, email, relation: 'sister', ...envelope.stored, grants, notify })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return { id, envelope, data: r.data }
}

async function writeEntry(owner, master, data, content, { audience = 'all', only = [] } = {}) {
  const id = C.newId()
  const people = audience === 'all' ? data.contacts : data.contacts.filter((c) => only.includes(c.id))
  const envelopes = {}
  for (const c of people) envelopes[c.id] = await C.ownerEnvelope(master, c.id, c.ownerWrap)
  const s = await C.sealEntry(master, id, content, envelopes)
  const r = await owner.api('PUT', `/api/entries/${id}`, { body: s.body, ownerKey: s.ownerKey, audience, grants: s.grants })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return { id, data: r.data }
}

test('the landing page is real HTML in every language and nothing is indexed; the app needs a sign-in, a key card\'s page does not', async () => {
  const t = await start()
  try {
    const r = await t.req('/')
    assert.equal(r.status, 200)
    const html = await r.text()
    assert.match(html, /<html lang="en"/)
    assert.match(html, /<h1>Leave a light on for the people <em>you love<\/em>\.<\/h1>/)
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/)
    assert.match(html, /href="\/signup\?[^"]*"/)
    assert.doesNotMatch(html, /https?:\/\/(?!127\.0\.0\.1|www\.w3\.org)/, 'the page points nowhere else')
    for (const lang of ['de', 'hi', 'pl']) {
      const page = await t.req(`/${lang}/`)
      assert.equal(page.status, 200)
      assert.match(await page.text(), new RegExp(`<html lang="${lang}"`))
    }
    assert.equal((await t.req('/de')).headers.get('location'), '/de/')
    // someone who picked German in the footer gets the German page at /
    assert.equal((await t.req('/', { headers: { cookie: 'ui_lang=de' } })).headers.get('location'), '/de/')
    assert.match(await (await t.req('/robots.txt')).text(), /Disallow: \/\n/)
    assert.equal((await t.req('/nope')).status, 404)
    assert.match((await t.req('/app')).headers.get('location'), /^\/signin/)
    const k = await t.req(`/k/${C.newId()}`)
    assert.equal(k.status, 200)
    assert.match(await k.text(), /<meta name="robots" content="noindex, nofollow">/)
    assert.equal((await t.req('/healthz')).status, 200)
    // scripts are revalidated on every load, so an upgrade never leaves old code running against the new API
    const js = await t.req('/app.js')
    assert.equal(js.headers.get('cache-control'), 'no-cache')
    assert.equal((await t.req('/app.js', { headers: { 'if-none-match': js.headers.get('etag') } })).status, 304)
  } finally { await t.close() }
})

test('cookies are __Host- and Secure in production; the API refuses calls without the CSRF token or a session', async () => {
  const t = await start({ onServer: true })
  try {
    t.db.createUser({ email: OWNER.email, name: OWNER.name, password: await hashPassword('correct horse battery'), verified: true })
    const signedIn = await t.req('/signin', { method: 'POST', headers: { ...SAME_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email: OWNER.email, password: 'correct horse battery' }) })
    assert.equal(signedIn.status, 303)
    assert.match(signedIn.headers.getSetCookie().join('\n'), /^__Host-lantern_sid=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Secure; Max-Age=\d+$/)
    const owner = await signIn(t, SISTER)
    assert.equal((await t.req('/api/me')).status, 401)
    const noToken = await t.req('/api/vault', { method: 'POST', headers: { cookie: owner.cookie.replace('lantern_sid', '__Host-lantern_sid'), ...SAME_ORIGIN, 'content-type': 'application/json' }, body: '{}' })
    assert.equal(noToken.status, 403)
    const otherSite = await t.req('/api/vault', { method: 'POST', headers: { cookie: owner.cookie.replace('lantern_sid', '__Host-lantern_sid'), 'x-lantern-csrf': owner.csrf, origin: 'https://evil.test', 'content-type': 'application/json' }, body: '{}' })
    assert.equal(otherSite.status, 403)
  } finally { await t.close() }
})

test('an owner writes and shares; a person confirms their card, waits while it is closed, asks, and reads once it opens', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    const owner = await signIn(t, OWNER)
    assert.equal((await owner.api('GET', '/api/me')).data.vault, null)
    const { master } = await createLantern(owner)
    let data = (await owner.api('GET', '/api/vault')).data
    assert.equal(data.vault.state, 'active')

    // an entry for everyone, written before anyone was added: the new person gets it too
    const bank = await writeEntry(owner, master, data, { category: 'money', title: 'Bank', text: 'Corner bank, ask for Ana.' })
    data = bank.data
    const sam = await addPerson(owner, master, data, { notify: true })
    data = sam.data
    assert.equal(mailer.sent.at(-1).to, 'sam@example.test')
    assert.equal(mailer.sent.at(-1).subject, 'You were chosen as a trusted person in a Lantern')
    assert.match(mailer.sent.at(-1).text, /Olive trusts you with a key/)
    assert.doesNotMatch(mailer.sent.at(-1).text, new RegExp(sam.envelope.cardCode))
    const ben = await addPerson(owner, master, data, { name: 'Ben', email: 'ben@example.test' })
    data = ben.data
    // a letter only for Sam, and an entry for everyone
    const letter = await writeEntry(owner, master, data, { category: 'letters', title: 'To Sam', text: 'Dear Sam.' }, { audience: 'some', only: [sam.id] })
    data = letter.data
    const will = await writeEntry(owner, master, data, { category: 'documents', title: 'Will', text: 'Top drawer.' })
    data = will.data
    assert.deepEqual(data.entries.find((e) => e.id === letter.id).grants, [sam.id])
    // "everyone" must really be everyone: a page that missed a person is told to reload
    const stale = await C.sealEntry(master, C.newId(), { category: 'home', title: 'x', text: '' }, { [sam.id]: await C.ownerEnvelope(master, sam.id, data.contacts.find((c) => c.id === sam.id).ownerWrap) })
    assert.equal((await owner.api('PUT', `/api/entries/${C.newId()}`, { body: stale.body, ownerKey: stale.ownerKey, audience: 'all', grants: stale.grants })).status, 409)

    // the person signs in with the card
    const sister = await signIn(t, SISTER, `/k/${sam.id}`)
    const check = await C.keyCheck(C.cardBytes(sam.envelope.cardCode))
    let info = (await sister.api('GET', `/api/held/${sam.id}`)).data
    assert.equal(info.ownerName, 'Olive')
    assert.equal(info.state, 'closed')
    assert.equal((await sister.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: 'A'.repeat(43) })).status, 403)
    assert.equal((await sister.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: check })).status, 200)
    assert.deepEqual((await sister.api('GET', '/api/me')).data.held.map((h) => h.id), [sam.id])
    // closed: nothing to read, and the server half is not handed out
    const early = await sister.api('POST', `/api/held/${sam.id}/open`, { keyCheck: check })
    assert.equal(early.status, 409)
    assert.equal(early.data.serverHalf, undefined)
    // another account cannot use the confirmed card, even with the key
    const stranger = await signIn(t, STRANGER)
    assert.equal((await stranger.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: check })).status, 403)
    // the owner cannot be their own person
    assert.equal((await owner.api('GET', `/api/held/${sam.id}`)).status, 403)

    // Sam asks; Olive is emailed; it waits
    const asked = await sister.api('POST', `/api/held/${sam.id}/request`, { keyCheck: check })
    assert.equal(asked.status, 200)
    assert.equal(asked.data.state, 'waiting')
    assert.ok(mailer.sent.some((m) => m.to === 'olive@example.test' && /Sam asked to open your Lantern/.test(m.text)))
    assert.ok(mailer.sent.some((m) => m.to === 'sam@example.test' && m.subject === 'Your request to open a Lantern'))
    // the owner opening the app does not silently cancel a request: they choose
    assert.equal((await owner.api('GET', '/api/vault')).data.vault.state, 'waiting')
    // the waiting period passes in silence: it opens, and everyone is told
    await t.pass(2 * DAY + 1000)
    assert.equal(t.db.vaultOf(OWNER.sub).state, 'open')
    assert.ok(mailer.sent.some((m) => m.to === 'ben@example.test' && m.subject === 'A Lantern has opened for you'))

    // Sam reads: both halves, then each entry shared with Sam
    const opened = await sister.api('POST', `/api/held/${sam.id}/open`, { keyCheck: check })
    assert.equal(opened.status, 200)
    const env = await C.envelopeKey(C.fromB64(opened.data.serverHalf), C.cardBytes(sam.envelope.cardCode))
    const read = []
    for (const e of opened.data.entries) read.push(await C.openEntry(await C.entryKeyFor(env, e.id, e.key), e.id, e.body))
    assert.deepEqual(read.map((x) => x.title).sort(), ['Bank', 'To Sam', 'Will'])
    // Ben (never confirmed) reads with his card, and not Sam's letter
    const benAccount = await signIn(t, { ...STRANGER, userID: '4004', sub: '4004', email: 'ben@example.test' })
    const benCheck = await C.keyCheck(C.cardBytes(ben.envelope.cardCode))
    const benOpen = await benAccount.api('POST', `/api/held/${ben.id}/open`, { keyCheck: benCheck })
    assert.equal(benOpen.status, 200)
    assert.deepEqual(benOpen.data.entries.map((e) => e.id).sort(), [bank.id, will.id].sort())
    const benEnv = await C.envelopeKey(C.fromB64(benOpen.data.serverHalf), C.cardBytes(ben.envelope.cardCode))
    await assert.rejects(C.entryKeyFor(benEnv, letter.id, opened.data.entries.find((e) => e.id === letter.id).key))

    // the owner sees what happened, and closes it again
    const events = (await owner.api('GET', '/api/vault')).data.events.map((e) => e.kind)
    for (const k of ['request', 'opened', 'contact_opened', 'contact_accepted']) assert.ok(events.includes(k), k)
    assert.equal((await owner.api('POST', '/api/vault/checkin')).data.vault.state, 'active')
    assert.equal((await sister.api('POST', `/api/held/${sam.id}/open`, { keyCheck: check })).status, 409)
  } finally { await t.close() }
})

test('silence: due, reminders, the waiting period, then open; one click from an email keeps it closed', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    const owner = await signIn(t, OWNER)
    await createLantern(owner, { checkinDays: 30, graceDays: 7, waitDays: 2 })
    const v = () => t.db.vaultOf(OWNER.sub)
    await t.pass(29 * DAY)
    assert.equal(v().state, 'active')
    await t.pass(1 * DAY)
    assert.equal(v().state, 'overdue')
    assert.equal(mailer.sent.at(-1).subject, 'Time to check in with Lantern')
    const link = /http:\/\/127\.0\.0\.1(\/checkin\?v=\d+&t=[^\s]+)/.exec(mailer.sent.at(-1).text)[1]
    // reminders during the grace period (every 2 days for 7)
    await t.pass(2 * DAY)
    assert.equal(mailer.sent.at(-1).subject, 'Reminder: please check in with Lantern')
    // the link shows a button; following it changes nothing (link checkers follow links)
    const page = await t.req(link)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /<form method="post" action="\/checkin">/)
    assert.equal(v().state, 'overdue')
    // grace over: waiting, then open
    await t.pass(5 * DAY)
    assert.equal(v().state, 'waiting')
    assert.match(mailer.sent.at(-1).subject, /^Your Lantern opens on /)
    // pressing the button keeps it closed, and the old link stops working
    const u = new URL(link, 'http://x')
    const post = await t.req('/checkin', { method: 'POST', headers: { ...SAME_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ v: u.searchParams.get('v'), t: u.searchParams.get('t') }).toString() })
    assert.equal(post.status, 200)
    assert.equal(v().state, 'active')
    assert.equal((await t.req(link)).status, 404)
    // overdue again; this time the owner simply signs in and opens the app: that is a check-in
    await t.pass(30 * DAY)
    assert.equal(v().state, 'overdue')
    assert.equal((await owner.api('GET', '/api/vault')).status, 401) // the session ended long ago
    const again = await signIn(t, OWNER)
    assert.equal((await again.api('GET', '/api/vault')).data.vault.state, 'active')
    // and in full silence it opens
    await t.pass(30 * DAY) // overdue
    await t.pass(7 * DAY) // waiting
    await t.pass(2 * DAY) // open
    assert.equal(v().state, 'open')
    assert.equal(mailer.sent.at(-1).subject, 'Your Lantern is open')
  } finally { await t.close() }
})

test('a new card replaces the old one; removing a person ends their access; wrong keys are limited per card', async () => {
  const t = await start()
  try {
    const owner = await signIn(t, OWNER)
    const { master } = await createLantern(owner)
    let data = (await owner.api('GET', '/api/vault')).data
    const sam = await addPerson(owner, master, data)
    data = (await writeEntry(owner, master, sam.data, { category: 'wishes', title: 'Music', text: 'Something cheerful.' })).data
    // a new card: the entries Sam could read are sealed again for it
    const fresh = await C.newEnvelope(master, sam.id)
    const ek = await C.entryKeyFor(master, data.entries[0].id, data.entries[0].ownerKey)
    const grants = { [data.entries[0].id]: await C.seal(fresh.env, ek, C.LABEL.entryKey(data.entries[0].id)) }
    const proof = await C.proofOf(master)
    assert.equal((await owner.api('POST', `/api/contacts/${sam.id}/rekey`, { ...fresh.stored, grants: {}, proof })).status, 409)
    assert.equal((await owner.api('POST', `/api/contacts/${sam.id}/rekey`, { ...fresh.stored, grants })).status, 403, 'a session alone cannot make a new card')
    assert.equal((await owner.api('POST', `/api/contacts/${sam.id}/rekey`, { ...fresh.stored, grants, proof })).status, 200)
    const sister = await signIn(t, SISTER)
    const oldCheck = await C.keyCheck(C.cardBytes(sam.envelope.cardCode))
    const newCheck = await C.keyCheck(C.cardBytes(fresh.cardCode))
    assert.equal((await sister.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: oldCheck })).status, 403)
    for (let i = 0; i < 9; i++) await sister.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: oldCheck })
    // ten wrong keys: even the right one waits an hour
    assert.equal((await sister.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: newCheck })).status, 429)
    t.advance(3600e3 + 1)
    assert.equal((await sister.api('POST', `/api/held/${sam.id}/accept`, { keyCheck: newCheck })).status, 200)
    // removed: the card leads nowhere
    assert.equal((await owner.api('DELETE', `/api/contacts/${sam.id}`)).status, 403, 'a session alone cannot remove a person')
    assert.equal((await owner.api('DELETE', `/api/contacts/${sam.id}`, { proof })).status, 200)
    assert.equal((await sister.api('GET', `/api/held/${sam.id}`)).status, 404)
    // the owner deletes everything
    assert.equal((await owner.api('DELETE', '/api/vault', { confirm: 'nope', proof })).status, 400)
    assert.equal((await owner.api('DELETE', '/api/vault', { confirm: 'delete' })).status, 403, 'a session alone cannot delete a Lantern')
    assert.equal((await owner.api('DELETE', '/api/vault', { confirm: 'delete', proof })).status, 200)
    assert.equal((await owner.api('GET', '/api/me')).data.vault, null)
  } finally { await t.close() }
})

test('the server refuses what it cannot check: a weak key derivation, unsealed text, someone else\'s entry', async () => {
  const t = await start()
  try {
    const owner = await signIn(t, OWNER)
    const keys = await C.createVaultKeys('a long enough passphrase', FAST)
    assert.equal((await owner.api('POST', '/api/vault', { crypto: { ...keys.crypto, kdf: { ...keys.crypto.kdf, iterations: 1000 } } })).status, 400)
    await createLantern(owner)
    assert.equal((await owner.api('POST', '/api/vault', { crypto: keys.crypto })).status, 409)
    const id = C.newId()
    assert.equal((await owner.api('PUT', `/api/entries/${id}`, { body: 'my bank is X', ownerKey: 'x', audience: 'all', grants: {} })).status, 400)
    // another owner cannot overwrite this entry by its id
    const data = (await owner.api('GET', '/api/vault')).data
    const mine = await writeEntry(owner, keys.master, data, { category: 'home', title: 'Keys', text: '' })
    const other = await signIn(t, STRANGER)
    const otherKeys = await createLantern(other)
    const s = await C.sealEntry(otherKeys.master, mine.id, { category: 'home', title: 'x', text: '' })
    assert.equal((await other.api('PUT', `/api/entries/${mine.id}`, { body: s.body, ownerKey: s.ownerKey, audience: 'all', grants: {} })).status, 400)
  } finally { await t.close() }
})
