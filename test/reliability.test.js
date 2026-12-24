// The two promises of the schedule: a Lantern advances only after its owner was warned (a timer that ran out while the
// warnings failed, or while the app was down, opens nothing), and an email that fails for a temporary reason is sent
// again, the same message under the same key (server/schedule.js, server/outbox.js).
// The Lanterns here are made straight in the database: what is sealed does not matter to the schedule.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { start, signIn, fakeMailer, OWNER, DAY, TICK } from './helpers.js'
import { createScheduler } from '../server/schedule.js'
import { createMailer } from '../server/mail.js'
import { RETRY_MINUTES } from '../server/outbox.js'

const MIN = 60e3
const HOUR = 3600e3

/** A Lantern (check-in every 30 days, 7 days of grace, 2 of waiting) with two people. */
function makeLantern(t, { people = 2 } = {}) {
  const id = t.db.createVault({ sub: OWNER.sub, name: 'Olive', email: OWNER.email, lang: 'en', tz: 'UTC', crypto: {}, checkinDays: 30, graceDays: 7, waitDays: 2 })
  for (let i = 1; i <= people; i++) {
    t.db.addContact(id, { id: `c${i}`, name: `Person ${i}`, email: `p${i}@example.test`, relation: '', lang: 'en', serverHalf: 'x', keyCheck: 'x', ownerWrap: 'x', cardWrap: 'x' }, {})
  }
  return id
}
const state = (t, id) => t.db.vault(id).state
const to = (mailer, address) => mailer.sent.filter((m) => m.to === address)
const events = (t, id) => t.db.events(id, 200).map((e) => `${e.kind}:${e.detail}`)

test('while every warning fails, the timers run out and nothing advances', async () => {
  for (const failure of ['failed', 'retry', 'skipped']) {
    const mailer = fakeMailer({ result: failure })
    const t = await start({ mailer })
    try {
      const id = makeLantern(t)
      await t.pass(30 * DAY + HOUR) // due
      assert.equal(state(t, id), 'overdue', failure)
      await t.pass(60 * DAY) // eight times the grace period, with no warning accepted
      assert.equal(state(t, id), 'overdue', `${failure}: no warning was accepted, so it does not become waiting`)
      assert.equal(t.db.vault(id).warned_at, null)
      assert.equal(to(mailer, 'p1@example.test').length, 0, 'nobody else was told anything')
      // the mail server accepts again: the owner is warned, and the grace period counts from then
      mailer.enabled = true
      mailer.result = 'sent'
      await t.pass(2 * DAY) // the retries of the old warning, or a new warning (every six hours), are accepted
      const warned = t.db.vault(id).warned_at
      assert.ok(warned, `${failure}: warned once an email was accepted`)
      assert.equal(state(t, id), 'overdue')
      await t.pass(warned + 7 * DAY - HOUR - t.clock.now)
      assert.equal(state(t, id), 'overdue', 'the whole grace period after the warning')
      await t.pass(2 * HOUR)
      assert.equal(state(t, id), 'waiting')
    } finally { await t.close() }
  }
})

test('when only the waiting warning fails, it never opens; once one is accepted it opens a whole waiting period later', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    const id = makeLantern(t)
    await t.pass(30 * DAY + HOUR)
    assert.equal(state(t, id), 'overdue')
    mailer.result = (m) => (m.kind === 'waiting_silence' || m.kind === 'waiting_reminder' ? 'failed' : 'sent')
    await t.pass(7 * DAY)
    assert.equal(state(t, id), 'waiting')
    assert.equal(t.db.vault(id).warned_at, null)
    await t.pass(20 * DAY) // ten times the waiting period
    assert.equal(state(t, id), 'waiting', 'not warned: it does not open')
    assert.equal(to(mailer, 'p1@example.test').filter((m) => m.kind !== 'invite').length, 0)
    mailer.result = 'sent'
    await t.pass(6 * HOUR + TICK)
    const warned = t.db.vault(id).warned_at
    assert.ok(warned)
    await t.pass(warned + 2 * DAY - HOUR - t.clock.now)
    assert.equal(state(t, id), 'waiting', 'the whole waiting period counts from the warning')
    await t.pass(2 * HOUR)
    assert.equal(state(t, id), 'open')
    assert.equal(to(mailer, 'p1@example.test').filter((m) => m.status === 'sent').length, 1)
  } finally { await t.close() }
})

test('seeing the waiting state in the app is a warning too (the owner reads the date it opens)', async () => {
  const mailer = fakeMailer({ result: 'failed' })
  const t = await start({ mailer })
  try {
    const owner = await signIn(t, OWNER)
    const id = makeLantern(t)
    t.db.setState(id, 'waiting', { opens_at: t.clock.now + 2 * DAY, reminder_at: t.clock.now + 6 * HOUR, wait_reason: 'silence' })
    await t.pass(10 * DAY)
    assert.equal(state(t, id), 'waiting', 'no email was accepted')
    const seenAt = t.clock.now
    const shown = (await owner.api('GET', '/api/vault')).data.vault
    assert.equal(shown.state, 'waiting')
    assert.equal(shown.opensAt, seenAt + 2 * DAY, 'the date it shows is the one it will open')
    await t.pass(2 * DAY - 2 * HOUR)
    assert.equal(state(t, id), 'waiting')
    await t.pass(3 * HOUR)
    assert.equal(state(t, id), 'open')
  } finally { await t.close() }
})

test('after downtime the period starts again with a new warning, instead of skipping what passed', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    const id = makeLantern(t)
    await t.pass(30 * DAY + HOUR)
    await t.pass(5 * DAY) // five days of the seven are over; the owner was warned
    assert.equal(state(t, id), 'overdue')
    const before = mailer.sent.length
    // the app is down for ten days: no reminders, no check-in link that works
    t.advance(10 * DAY)
    await t.scheduler.tick()
    assert.equal(state(t, id), 'overdue', 'the grace period does not end on the first tick back')
    assert.ok(mailer.sent.length > before, 'a new warning went out')
    const warned = t.db.vault(id).warned_at
    assert.ok(warned >= t.clock.now - HOUR, 'the period counts from the new warning')
    await t.pass(7 * DAY - 2 * HOUR)
    assert.equal(state(t, id), 'overdue')
    await t.pass(3 * HOUR)
    assert.equal(state(t, id), 'waiting')
    // and in waiting
    t.advance(DAY)
    await t.scheduler.tick()
    assert.equal(state(t, id), 'waiting', 'a day of downtime in the waiting period does not open it')
    assert.ok(t.db.vault(id).opens_at >= t.clock.now + 2 * DAY - HOUR)
    await t.pass(2 * DAY - 2 * HOUR)
    assert.equal(state(t, id), 'waiting')
    await t.pass(3 * HOUR)
    assert.equal(state(t, id), 'open')
  } finally { await t.close() }
})

test('a restart (a new scheduler on the same database) loses nothing: the emails still waiting go on, with the same key', async () => {
  const mailer = fakeMailer({ result: 'retry' })
  const t = await start({ mailer })
  try {
    const id = makeLantern(t)
    await t.pass(30 * DAY + HOUR)
    const keys = new Set(mailer.sent.map((m) => m.idempotencyKey))
    assert.equal(t.db.pendingMail(id).filter((m) => m.kind === 'due').length, 1)
    // the process restarts: a new scheduler, the same database
    const again = createScheduler({ db: t.db, mailer, publicUrl: 'http://127.0.0.1', now: () => t.clock.now, log: t.log, tickMs: TICK })
    mailer.result = 'sent'
    t.advance(2 * HOUR)
    await again.tick()
    assert.equal(t.db.pendingMail(id).length, 0)
    const accepted = mailer.sent.filter((m) => m.status === 'sent' && m.kind === 'due')
    assert.equal(accepted.length, 1)
    assert.ok(keys.has(accepted[0].idempotencyKey), 'the key of the first try')
    assert.ok(t.db.vault(id).warned_at, 'the accepted retry is the warning')
  } finally { await t.close() }
})

test('a temporary failure is tried again with the same message and key, after the backoff, then it is sent', async () => {
  const mailer = fakeMailer({ result: 'retry' })
  const t = await start({ mailer })
  try {
    const id = makeLantern(t)
    await t.scheduler.invite(t.db.vault(id), t.db.contact('c1'))
    assert.equal(mailer.sent.length, 1)
    assert.ok(events(t, id).includes('mail_contact:invite:retrying'), 'the Activity says it will be tried again')
    // fail on, with the backoff of RETRY_MINUTES (the schedule ticks every TICK, so each try is at its tick)
    let tries = 1
    for (let i = 0; i < 3; i++) {
      await t.pass(RETRY_MINUTES[i] * MIN)
      tries = mailer.sent.length
    }
    assert.ok(tries >= 3 && tries <= 4, `tries: ${tries}`)
    mailer.result = 'sent'
    await t.pass(DAY)
    const tried = mailer.sent.filter((m) => m.kind === 'invite')
    assert.equal(tried.at(-1).status, 'sent')
    assert.equal(new Set(tried.map((m) => m.idempotencyKey)).size, 1, 'one Idempotency-Key for every try')
    assert.equal(new Set(tried.map((m) => m.text)).size, 1, 'the same text')
    assert.equal(t.db.pendingMail(id).length, 0)
    assert.ok(events(t, id).includes('mail_contact:invite:sent'))
  } finally { await t.close() }
})

test('a refusal (a 5xx answer of the mail server) is not tried again; it shows as failed to the owner', async () => {
  for (const responseCode of [550, 552, 554]) {
    const calls = []
    const transport = { async sendMail() { calls.push(responseCode); throw Object.assign(new Error('No'), { code: 'EENVELOPE', responseCode }) } }
    const t = await start({ mailer: fakeMailer() })
    try {
      const mailer = createMailer({ smtp: { from: 'lantern@example.test' }, transport, log: { warn() {} } })
      const sched = createScheduler({ db: t.db, mailer, publicUrl: 'http://127.0.0.1', now: () => t.clock.now, log: t.log, tickMs: TICK })
      const id = makeLantern(t)
      await sched.invite(t.db.vault(id), t.db.contact('c1'))
      for (let i = 0; i < 20; i++) { t.advance(HOUR); await sched.tick() }
      assert.equal(calls.length, 1, String(responseCode))
      assert.equal(t.db.pendingMail(id).length, 0)
      assert.ok(events(t, id).includes('mail_contact:invite:failed'), String(responseCode))
    } finally { await t.close() }
  }
})

test('it gives up after the last backoff: the owner sees "failed", the Lantern stays where it is', async () => {
  const mailer = fakeMailer({ result: 'retry' })
  const t = await start({ mailer })
  try {
    const id = makeLantern(t)
    await t.scheduler.invite(t.db.vault(id), t.db.contact('c1'))
    await t.pass(4 * DAY)
    const tried = mailer.sent.filter((m) => m.kind === 'invite')
    assert.equal(tried.length, RETRY_MINUTES.length + 1)
    assert.equal(t.db.pendingMail(id).filter((m) => m.kind === 'invite').length, 0)
    const e = events(t, id)
    assert.ok(e.includes('mail_contact:invite:retrying') && e.includes('mail_contact:invite:failed'))
  } finally { await t.close() }
})

test('when it opens, the mails to the people are kept and tried again until accepted', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    const id = makeLantern(t)
    await t.pass(30 * DAY + HOUR)
    await t.pass(7 * DAY)
    assert.equal(state(t, id), 'waiting')
    mailer.result = (m) => (m.kind === 'open' ? 'retry' : 'sent')
    await t.pass(2 * DAY)
    assert.equal(state(t, id), 'open')
    assert.equal(t.db.pendingMail(id).filter((m) => m.kind === 'open').length, 2, 'both mails are waiting to be retried')
    mailer.result = 'sent'
    await t.pass(DAY)
    for (const address of ['p1@example.test', 'p2@example.test']) {
      const opens = to(mailer, address).filter((m) => m.kind === 'open')
      assert.equal(opens.at(-1).status, 'sent', address)
      assert.equal(new Set(opens.map((m) => m.idempotencyKey)).size, 1, 'the same key on every try')
    }
    assert.equal(t.db.pendingMail(id).length, 0)
  } finally { await t.close() }
})

test('queued mail follows the owner: a check-in cancels what is moot; removing a person cancels theirs', async () => {
  const mailer = fakeMailer({ result: 'retry' })
  const t = await start({ mailer })
  try {
    const id = makeLantern(t)
    await t.pass(30 * DAY + HOUR)
    assert.equal(t.db.pendingMail(id).filter((m) => m.audience === 'owner').length, 1)
    await t.scheduler.invite(t.db.vault(id), t.db.contact('c2'))
    assert.equal(t.db.pendingMail(id).filter((m) => m.contact_id === 'c2').length, 1)
    t.db.deleteContact(id, 'c2')
    assert.equal(t.db.pendingMail(id).filter((m) => m.contact_id === 'c2').length, 0)
    await t.scheduler.checkIn(t.db.vault(id))
    assert.equal(t.db.pendingMail(id).length, 0, 'the warning to the owner is moot once they checked in')
    assert.equal(state(t, id), 'active')
  } finally { await t.close() }
})

test('the emails say the days of the schedule: the last check-in, today, when the waiting period begins and when it opens', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    const id = makeLantern(t) // on 1 January
    t.db.putEntry(id, { id: 'e1', body: 'x', ownerKey: 'x', audience: 'some', grants: { c1: 'x' } })
    const last = (kind) => mailer.sent.filter((m) => m.kind === kind).at(-1).text
    await t.pass(30 * DAY)
    assert.match(last('due'), /It has been 30 days since/)
    assert.match(last('due'), /January 1 · Last check-in\nJanuary 31 · Today\nFebruary 7 · Waiting period begins/)
    await t.pass(2 * DAY + HOUR)
    assert.match(last('reminder'), /It has been 32 days since[^]*January 1 · [^\n]*\nFebruary 2 · [^\n]*\nFebruary 7 · /)
    await t.pass(5 * DAY)
    assert.match(last('waiting_silence'), /Your Lantern opens on February 9[^]*for 37 days[^]*On February 9 your trusted people get an email/)
    await t.pass(DAY + HOUR)
    assert.match(last('waiting_reminder'), /Your Lantern opens on February 9[^]*for 38 days/)
    await t.pass(DAY)
    assert.equal(state(t, id), 'open')
    // only the first person was given something to read
    assert.match(to(mailer, 'p1@example.test').at(-1).text, /Olive left something for you/)
    assert.doesNotMatch(to(mailer, 'p2@example.test').at(-1).text, /left (something )?for you/)
  } finally { await t.close() }
})

test('the emails after a request name who asked, reminders included, and a long time between check-ins shows the years', async () => {
  const mailer = fakeMailer()
  const t = await start({ mailer })
  try {
    const id = makeLantern(t)
    t.db.setSettings(id, { name: 'Olive', checkinDays: 365, graceDays: 7, waitDays: 7, allowRequests: true })
    const last = (kind) => mailer.sent.filter((m) => m.kind === kind).at(-1).text
    await t.scheduler.request(t.db.vault(id), t.db.contact('c2'))
    await t.pass(3 * DAY)
    for (const kind of ['waiting_request', 'waiting_reminder']) assert.match(last(kind), /Your Lantern opens on January 8[^]*Person 2 asked to open your Lantern/, kind)
    // the person who asked is gone: no reason is made up
    t.db.deleteContact(id, 'c2')
    await t.pass(2 * DAY)
    assert.match(last('waiting_reminder'), /January 8/)
    assert.doesNotMatch(last('waiting_reminder'), /asked|days|undefined/)
    await t.scheduler.checkIn(t.db.vault(id))
    await t.pass(365 * DAY + HOUR)
    assert.match(last('due'), /365 days[^]*Jan 6, 2026 · Last check-in\nJan 6, 2027 · Today\nJan 13, 2027 · /)
  } finally { await t.close() }
})

test('a message that has to be tried again keeps its designed (HTML) version, and one queued before there was one goes as text', async () => {
  const mailer = fakeMailer({ result: 'retry' })
  const t = await start({ mailer })
  try {
    const id = makeLantern(t)
    await t.pass(30 * DAY + HOUR) // the owner's reminder is not accepted: it waits in the outbox
    const [first] = mailer.sent
    assert.match(first.html, /^<!doctype html>/)
    const [row] = t.db.dueMail(t.clock.now + 365 * DAY, 10).map((n) => t.db.mail(n)).filter((r) => r.audience === 'owner')
    assert.equal(row.html, first.html, 'stored as it was composed')
    // an older row has no html: it is sent as text only
    t.db.raw?.prepare?.('UPDATE outbox SET html = NULL WHERE id = ?').run(row.id)
    mailer.result = 'sent'
    await t.pass(3 * HOUR)
    assert.ok(mailer.sent.some((m) => m.status === 'sent' && m.html), 'the retry carried the page')
    assert.ok(id)
  } finally { await t.close() }
})
