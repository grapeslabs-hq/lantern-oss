// Accounts kept by Lantern itself (server/auth.js, server/password.js, server/cli.js): the setup code, who may sign up,
// confirming an address, signing in, resetting and changing a password, deleting an account, and what is refused.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashPassword, checkPassword, passwordOk } from '../server/password.js'
import { safeNext, setupCode } from '../server/auth.js'
import { openDb } from '../server/db.js'
import { start, fakeMailer, cookieHeader, SAME_ORIGIN, DAY } from './helpers.js'

const PASSWORD = 'correct horse battery'
const noMail = () => fakeMailer({ result: 'skipped' })

const post = (t, path_, fields, headers = {}) => t.req(path_, {
  method: 'POST', body: new URLSearchParams(fields),
  headers: { ...SAME_ORIGIN, 'content-type': 'application/x-www-form-urlencoded', ...headers },
})
const session = (res) => cookieHeader(res).find((c) => c.startsWith('lantern_sid=')) || null
const account = async (t, email, password = PASSWORD) => t.db.createUser({ email, name: 'Olive', password: await hashPassword(password), verified: true })
const signInAs = async (t, email, password = PASSWORD) => session(await post(t, '/signin', { email, password }))
/** The link of the last email to `to`, as a path on the test server. */
const linkIn = (t, to) => {
  const mail = t.mailer.sent.filter((m) => m.to === to).at(-1)
  return /http:\/\/127\.0\.0\.1(\/\S+)/.exec(mail.text)[1]
}
const tokenOf = (link) => new URL(link, 'http://x').searchParams.get('token')
const tick = () => new Promise((r) => setTimeout(r, 20)) // mail is sent without the answer waiting for it

test('passwords are salted scrypt hashes; only the right one opens, and too short or too long is refused', async () => {
  const a = await hashPassword(PASSWORD)
  const b = await hashPassword(PASSWORD)
  assert.notEqual(a, b)
  assert.match(a, /^scrypt\$/)
  assert.equal(await checkPassword(PASSWORD, a), true)
  assert.equal(await checkPassword('correct horse batterz', a), false)
  assert.equal(await checkPassword(PASSWORD, undefined), false)
  assert.equal(await checkPassword(PASSWORD, 'none'), false)
  assert.equal(passwordOk('123456789'), false)
  assert.equal(passwordOk('1234567890'), true)
  assert.equal(passwordOk('x'.repeat(201)), false)
})

test('after signing in you land on the app, the account page or a key card, never another site', () => {
  const card = `/k/${'a'.repeat(22)}`
  assert.equal(safeNext(card), card)
  assert.equal(safeNext('/account'), '/account')
  for (const v of ['//evil.test', 'https://evil.test', '/\\evil.test', `${card}/../..`, '', null, undefined]) assert.equal(safeNext(v), '/app', String(v))
})

test('the first account needs the setup code; then the code is gone and new accounts are closed', async () => {
  const t = await start({ mailer: noMail() })
  try {
    const file = path.join(t.dataDir, 'setup-code')
    assert.equal(fs.readFileSync(file, 'utf8').trim(), t.code)
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    assert.match(await (await t.req('/signup')).text(), /name="code"/)
    const me = { name: 'Olive', email: 'olive@example.test', password: PASSWORD }
    for (const code of ['', 'wrong-code', `${t.code}x`]) {
      const r = await post(t, '/signup', { ...me, code })
      assert.equal(r.status, 403)
      assert.equal(session(r), null)
    }
    assert.equal(t.db.countUsers(), 0)
    const ok = await post(t, '/signup', { ...me, code: t.code })
    assert.equal(ok.status, 303)
    assert.equal(ok.headers.get('location'), '/app')
    assert.ok(session(ok))
    assert.equal(fs.existsSync(file), false)
    const late = await post(t, '/signup', { ...me, email: 'eve@example.test', code: t.code })
    assert.equal(late.status, 403)
    assert.equal((await t.req('/signup')).status, 403)
    assert.equal(t.db.countUsers(), 1)
  } finally { await t.close() }
})

test('with ALLOW_SIGNUP anyone may make an account; what is missing is said', async () => {
  const t = await start({ mailer: noMail(), settings: { allowSignup: true } })
  try {
    await account(t, 'first@example.test')
    const me = { name: 'Sam', email: 'sam@example.test', password: PASSWORD }
    assert.equal((await post(t, '/signup', { ...me, name: ' ' })).status, 400)
    assert.equal((await post(t, '/signup', { ...me, email: 'sam' })).status, 400)
    assert.equal((await post(t, '/signup', { ...me, password: 'short' })).status, 400)
    assert.equal((await post(t, '/signup', me)).status, 303)
    assert.equal((await post(t, '/signup', { ...me, email: 'SAM@example.test' })).status, 409, 'addresses ignore capitals')
  } finally { await t.close() }
})

test('the person named on a key card can always make an account, from that card only, until someone confirms it', async () => {
  const t = await start({ mailer: noMail() })
  try {
    const owner = await account(t, 'olive@example.test')
    const vault = t.db.createVault({ sub: owner, name: 'Olive', email: 'olive@example.test', lang: 'en', tz: 'UTC', crypto: {}, checkinDays: 30, graceDays: 7, waitDays: 2 })
    const card = 'c'.repeat(22)
    t.db.addContact(vault, { id: card, name: 'Sam', email: 'sam@example.test', relation: '', lang: 'en', serverHalf: 'x', keyCheck: 'x', ownerWrap: 'x', cardWrap: 'x' }, {})
    const me = { name: 'Sam', email: 'sam@example.test', password: PASSWORD }
    assert.equal((await post(t, '/signup', me)).status, 403)
    assert.equal((await post(t, '/signup', { ...me, next: `/k/${'d'.repeat(22)}` })).status, 403)
    const made = await post(t, '/signup', { ...me, next: `/k/${card}` })
    assert.equal(made.status, 303)
    assert.equal(made.headers.get('location'), `/k/${card}`)
    // one card, one account
    assert.equal((await post(t, '/signup', { ...me, email: 'eve@example.test', next: `/k/${card}` })).status, 403)
    assert.equal(t.db.countUsers(), 2)
    t.db.acceptContact(card, t.db.userByEmail(me.email).id)
    assert.equal((await post(t, '/signup', { ...me, email: 'eve@example.test', next: `/k/${card}` })).status, 403)
  } finally { await t.close() }
})

test('with email on, an address is confirmed with the link and the password before it can sign in', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer, settings: { allowSignup: true } })
  try {
    await account(t, 'first@example.test')
    const signup = await post(t, '/signup', { name: 'Sam', email: 'sam@example.test', password: PASSWORD })
    assert.equal(signup.status, 200)
    assert.equal(session(signup), null)
    const early = await post(t, '/signin', { email: 'sam@example.test', password: PASSWORD })
    assert.equal(session(early), null)
    const wrong = await post(t, '/signin', { email: 'sam@example.test', password: 'another password' })
    assert.deepEqual([early.status, await early.text()], [wrong.status, await wrong.text()], 'not told apart from a wrong password')
    await tick()
    assert.equal(mailer.sent.filter((m) => m.to === 'sam@example.test').length, 2, 'signing in sends the link again')
    const link = linkIn(t, 'sam@example.test')
    assert.equal((await t.req(link)).status, 200)
    assert.equal(t.db.userByEmail('sam@example.test').verified_at, null, 'opening the link confirms nothing')
    const token = tokenOf(link)
    assert.equal(session(await post(t, '/verify', { token, password: 'another password' })), null)
    const ok = await post(t, '/verify', { token, password: PASSWORD })
    assert.equal(ok.status, 303)
    assert.ok(session(ok))
    assert.equal((await post(t, '/verify', { token, password: PASSWORD })).status, 404, 'used once')
    assert.ok(await signInAs(t, 'sam@example.test'))
  } finally { await t.close() }
})

test('a confirmation link is good for a day', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer, settings: { allowSignup: true } })
  try {
    await account(t, 'first@example.test')
    await post(t, '/signup', { name: 'Sam', email: 'sam@example.test', password: PASSWORD })
    await tick()
    const link = linkIn(t, 'sam@example.test')
    t.advance(DAY + 1000)
    assert.equal((await t.req(link)).status, 404)
    assert.equal((await post(t, '/verify', { token: tokenOf(link), password: PASSWORD })).status, 404)
  } finally { await t.close() }
})

test('while email is on, no page says whether an address has an account', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer, settings: { allowSignup: true } })
  try {
    await account(t, 'taken@example.test')
    const strip = (html) => html.replace(/(taken|free|nobody)@example\.test/g, 'X')
    const signup = (email) => post(t, '/signup', { name: 'Eve', email, password: PASSWORD }).then(async (r) => [r.status, strip(await r.text())])
    assert.deepEqual(await signup('taken@example.test'), await signup('free@example.test'))
    const forgot = (email) => post(t, '/forgot', { email }).then(async (r) => [r.status, strip(await r.text())])
    assert.deepEqual(await forgot('taken@example.test'), await forgot('nobody@example.test'))
    await tick()
    assert.equal(mailer.sent.filter((m) => m.to === 'nobody@example.test').length, 0)
    // the owner of the address is told, and their password still works
    assert.match(mailer.sent.find((m) => m.to === 'taken@example.test').text, /\/forgot/)
    assert.ok(await signInAs(t, 'taken@example.test'))
    // and nobody can fill their inbox
    for (let i = 0; i < 10; i++) await post(t, '/forgot', { email: 'taken@example.test' })
    await tick()
    assert.ok(mailer.sent.filter((m) => m.to === 'taken@example.test').length <= 3)
  } finally { await t.close() }
})

test('a reset link sets a new password once and signs every other browser out', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    await account(t, 'olive@example.test')
    const old = await signInAs(t, 'olive@example.test')
    await post(t, '/forgot', { email: 'olive@example.test' })
    await tick()
    const link = linkIn(t, 'olive@example.test')
    assert.equal((await t.req(link)).status, 200)
    const token = tokenOf(link)
    assert.equal((await post(t, '/reset', { token, password: 'short' })).status, 400)
    assert.equal((await post(t, '/reset', { token, password: 'a brand new password' })).status, 200)
    assert.equal((await t.req('/app', { headers: { cookie: old } })).status, 303)
    assert.equal(await signInAs(t, 'olive@example.test'), null)
    assert.ok(await signInAs(t, 'olive@example.test', 'a brand new password'))
    assert.equal((await post(t, '/reset', { token, password: 'yet another one' })).status, 404)
  } finally { await t.close() }
})

test('the account page changes the name and password (other browsers out, old links dead) and deletes the account', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    const id = await account(t, 'olive@example.test')
    const here = await signInAs(t, 'olive@example.test')
    const there = await signInAs(t, 'olive@example.test')
    const csrf = async () => /name="csrf" value="([^"]+)"/.exec(await (await t.req('/account', { headers: { cookie: here } })).text())[1]
    const form = async (path_, fields) => post(t, path_, { csrf: await csrf(), ...fields }, { cookie: here })

    assert.equal((await post(t, '/account', { name: 'Mallory' }, { cookie: here })).status, 403, 'no token')
    assert.equal((await form('/account', { name: 'Olivia' })).status, 303)
    assert.equal(t.db.user(id).name, 'Olivia')

    await post(t, '/forgot', { email: 'olive@example.test' })
    await tick()
    const link = linkIn(t, 'olive@example.test')
    assert.equal((await form('/account/password', { current: 'wrong password', password: 'a brand new password' })).status, 403)
    assert.equal((await form('/account/password', { current: PASSWORD, password: 'a brand new password' })).status, 303)
    assert.equal((await t.req('/app', { headers: { cookie: here } })).status, 200)
    assert.equal((await t.req('/app', { headers: { cookie: there } })).status, 303)
    assert.equal((await t.req(link)).status, 404)

    assert.equal((await form('/account/delete', { current: 'a brand new password' })).status, 400, 'not confirmed')
    assert.equal((await form('/account/delete', { current: 'wrong password', confirm: 'yes' })).status, 403)
    assert.equal((await form('/account/delete', { current: 'a brand new password', confirm: 'yes' })).status, 303)
    assert.equal(t.db.countUsers(), 0)
    assert.equal((await t.req('/app', { headers: { cookie: here } })).status, 303)
  } finally { await t.close() }
})

test('ten wrong passwords lock that caller out of the address for an hour, not other callers', async () => {
  const t = await start({ mailer: noMail(), trustProxy: true })
  try {
    await account(t, 'olive@example.test')
    const from = (ip, password) => post(t, '/signin', { email: 'olive@example.test', password }, { 'x-forwarded-for': ip })
    for (let i = 0; i < 10; i++) assert.equal((await from('192.0.2.1', 'wrong password')).status, 403)
    assert.equal((await from('192.0.2.1', PASSWORD)).status, 429)
    assert.equal((await from('192.0.2.2', PASSWORD)).status, 303)
  } finally { await t.close() }
})

test('guesses sent all at once cannot pass the lockout', async () => {
  const t = await start({ mailer: noMail() })
  try {
    await account(t, 'olive@example.test')
    const all = await Promise.all(Array.from({ length: 25 }, () => post(t, '/signin', { email: 'olive@example.test', password: 'wrong password' })))
    assert.equal(all.filter((r) => r.status === 403).length, 10)
    assert.equal(all.filter((r) => r.status === 429).length, 15)
  } finally { await t.close() }
})

test('asking again and again for a reset does not end the links already sent', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    await account(t, 'olive@example.test')
    for (let i = 0; i < 6; i++) await post(t, '/forgot', { email: 'olive@example.test' })
    await tick()
    assert.equal((await t.req(linkIn(t, 'olive@example.test'))).status, 200, 'the last link that was mailed works')
  } finally { await t.close() }
})

test('a form larger than any of Lantern\'s is not read', async () => {
  const t = await start({ mailer: noMail() })
  try {
    await account(t, 'olive@example.test')
    const here = await signInAs(t, 'olive@example.test')
    const csrf = /name="csrf" value="([^"]+)"/.exec(await (await t.req('/account', { headers: { cookie: here } })).text())[1]
    assert.equal((await post(t, '/logout', { csrf, filler: 'y'.repeat(20_000) }, { cookie: here })).status, 403)
    assert.equal((await t.req('/app', { headers: { cookie: here } })).status, 200, 'still signed in')
    assert.equal((await post(t, '/logout', { csrf }, { cookie: here })).status, 303)
  } finally { await t.close() }
})

test('a setup code made after the server started is the one that counts', async () => {
  const t = await start({ mailer: noMail() })
  try {
    const me = { name: 'Olive', email: 'olive@example.test', password: PASSWORD }
    assert.equal((await post(t, '/signup', { ...me, code: t.code })).status, 303)
    t.db.deletePerson(t.db.userByEmail(me.email).id)
    const code = setupCode(t.db, t.dataDir) // as `cli.js setup-code` does
    assert.equal((await post(t, '/signup', { ...me, code })).status, 303)
  } finally { await t.close() }
})

test('a form sent from another site is refused', async () => {
  const t = await start({ mailer: noMail() })
  try {
    await account(t, 'olive@example.test')
    for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': '', origin: 'https://evil.test' }]) {
      const r = await post(t, '/signin', { email: 'olive@example.test', password: PASSWORD }, headers)
      assert.equal(r.status, 400, JSON.stringify(headers))
      assert.equal(session(r), null)
    }
  } finally { await t.close() }
})

test('cli.js: the setup code, add, list, a new password, change the address, remove', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lantern-cli-'))
  const run = promisify(execFile)
  const script = fileURLToPath(new URL('../server/cli.js', import.meta.url))
  const cli = async (...args) => (await run(process.execPath, [script, ...args], { cwd: dir, env: { PATH: process.env.PATH, DATA_DIR: dir } })).stdout
  const db = () => openDb(path.join(dir, 'lantern.db'), { log: { warn() {}, log() {}, info() {}, error() {} } })
  try {
    const code = (await cli('setup-code')).trim()
    assert.match(code, /^[A-Za-z0-9_-]{12}$/)
    const password = /: (\S+)\s*$/.exec(await cli('add', 'olive@example.test', 'Olive', 'Oak'))[1]
    let d = db()
    assert.equal(await checkPassword(password, d.userByEmail('olive@example.test').password), true)
    d.close()
    assert.match(await cli('users'), /olive@example\.test\tOlive Oak\tconfirmed/)
    await assert.rejects(cli('add', 'olive@example.test', 'Again'))
    const next = /: (\S+)\s*$/.exec(await cli('password', 'olive@example.test'))[1]
    assert.notEqual(next, password)
    await cli('email', 'olive@example.test', 'olivia@example.test')
    await assert.rejects(cli('remove', 'olivia@example.test'), 'needs --yes')
    await cli('remove', 'olivia@example.test', '--yes')
    d = db()
    assert.equal(d.countUsers(), 0)
    d.close()
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
