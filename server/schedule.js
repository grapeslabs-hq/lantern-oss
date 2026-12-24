// When a Lantern opens. Each Lantern is in one state:
//
//   active   the owner checked in within their interval (checkin_days). Visiting Lantern signed in counts as a check-in.
//   overdue  the interval passed without a check-in: the owner is emailed at once, then reminded during the grace period
//            (grace_days).
//   waiting  the grace period passed in silence, or a trusted person asked to open it (allowed by the owner): it opens
//            wait_days after the owner was warned, unless the owner checks in first. The owner is reminded meanwhile.
//   open     its people can read what the owner shared with them, with their key card. The owner can close it again.
//
// A state is left only after the owner was warned in it. The owner is warned when the mail server accepted one of the
// emails of that state (server/outbox.js tells onWarned), or, in waiting, when the owner opened the app and saw the
// state (seen()). That moment is `warned_at`, and the grace or waiting period counts from it, not from when the state
// began: while the warnings fail (mail server down, a wrong key, a limit) the Lantern stays where it is, a new warning is tried
// every WARN_RETRY, and nothing opens. With email off an overdue Lantern never advances, because it cannot
// warn anyone. After downtime (the schedule did not run for a while, so nobody was reminded and nobody could check in)
// every overdue or waiting Lantern starts its period again with a new warning, rather than skipping what passed.
// Emails that fail temporarily are tried again by server/outbox.js with the same Idempotency-Key.
//
// The owner checking in (signed in, or from the link in an email) returns it to active from any state but open, where
// closing it again is an explicit choice. tick() runs every few minutes and moves Lanterns along; every step reads the
// state it acts on, so a restart in between loses nothing (what is to be sent is already in the outbox).
import { email, formatDay } from './mail.js'
import { createOutbox } from './outbox.js'

export const DAY = 86_400_000
export const CHOICES = Object.freeze({ checkin: [30, 60, 90, 180, 365], grace: [7, 14, 30], wait: [2, 7, 14, 30] })
export const DEFAULTS = Object.freeze({ checkin: 90, grace: 14, wait: 7 })
/** While the owner has not been warned in a state, a new warning is tried this often (when none is waiting to be retried). */
export const WARN_RETRY = 6 * 3600e3

/** When the owner's next check-in is due. */
export const dueAt = (v) => v.last_checkin_at + v.checkin_days * DAY
/** When an overdue Lantern starts its waiting period: the grace period after the owner was warned (not before). */
export const graceEndsAt = (v) => (v.warned_at ?? v.state_since) + v.grace_days * DAY
/** How often the owner is reminded during a period of `days`: three reminders at most, at least a day apart. */
export const reminderStep = (days) => Math.max(1, Math.floor(days / 3)) * DAY

export function createScheduler({ db, mailer, publicUrl, now = Date.now, log = console, tickMs = 300_000 }) {
  const PUBLIC_URL = publicUrl.replace(/\/+$/, '')
  const checkinLink = (v) => `${PUBLIC_URL}/checkin?v=${v.id}&t=${encodeURIComponent(v.checkin_token)}`
  const appLink = `${PUBLIC_URL}/app`
  const cardLink = (contactId) => `${PUBLIC_URL}/k/${contactId}`
  /** No tick for this long means the app was not running (an upgrade takes minutes; this is more). */
  const downtimeMs = Math.max(3 * tickMs, 15 * 60e3)

  /** The owner was warned in the state that began at `phase`: the next period starts now. */
  function onWarned(vaultId, phase) {
    const v = db.vault(vaultId)
    if (!v) return
    const t = now()
    const days = v.state === 'waiting' ? v.wait_days : v.grace_days
    if (db.markWarned(vaultId, phase, t, t + reminderStep(days))) log.log(`lantern: the owner of Lantern ${vaultId} was warned (${v.state})`)
  }
  const outbox = createOutbox({ db, mailer, onWarned, now, log })

  /** The message to the owner. `warns`: its acceptance by the mail server is the warning that lets the next step happen. */
  const ownerMsg = (v, kind, p, key, warns = false) => ({
    vaultId: v.id, audience: 'owner', kind, to: v.owner_email,
    ...email(kind, v.lang, { name: v.owner_name, link: checkinLink(v), ...p }),
    idempotencyKey: `lantern-${v.id}-${kind}-${key}`, warns, phase: v.state_since,
  })

  const contactMsg = (v, c, kind, p = {}, key = '') => ({
    vaultId: v.id, audience: 'contact', kind, contactId: c.id, contactName: c.name, to: c.email,
    ...email(kind, c.lang || v.lang, { name: c.name, owner: v.owner_name, link: cardLink(c.id), ...p }),
    idempotencyKey: `lantern-${v.id}-${c.id}-${kind}-${key}`,
  })

  const day = (v, ms, lang = v.lang) => formatDay(ms, lang, v.tz)
  const silentDays = (v) => Math.round((now() - v.last_checkin_at) / DAY)
  /** What "Are you there?" says: the days since the last check-in, and that day, today and the day the waiting period begins. */
  function missed(v, begins) {
    // With check-ins half a year or more apart, a day and a month alone would not say which year.
    const year = begins - v.last_checkin_at > 180 * DAY
    const [last, today, start] = [v.last_checkin_at, now(), begins].map((ms) => formatDay(ms, v.lang, v.tz, { year }))
    return { days: silentDays(v), last, today, begins: start, date: day(v, begins) }
  }
  /** What "Your Lantern opens on" says: the day, what happens then (nothing, when there are no people), and why: a person asked, or the silence. */
  const opening = (v, opensAt) => ({
    date: day(v, opensAt), people: db.countContacts(v.id),
    ...(v.wait_reason === 'request' ? { contact: db.contact(v.requested_by)?.name } : { days: silentDays(v) }),
  })

  /**
   * Moves a Lantern to another state, writes its event and queues the emails of the new state, all in one transaction (a
   * crash cannot leave the state changed with nothing to send), then makes the first try of each.
   * `messages(fresh)` gets the Lantern as it is in the new state.
   */
  async function enter(v, state, fields, event, messages) {
    const t = now()
    const ids = db.transaction(() => {
      db.setState(v.id, state, { state_since: t, ...fields })
      db.event(v.id, event.kind, event)
      return messages(db.vault(v.id)).map((m) => outbox.queue(m))
    })
    for (const id of ids) if (id) await outbox.attempt(id)
    return db.vault(v.id)
  }

  /** Starts the waiting period: it opens wait_days after the owner was warned, unless the owner checks in. */
  function startWaiting(v, reason, requester = null) {
    const t = now()
    const opensAt = t + v.wait_days * DAY
    return enter(v, 'waiting',
      { opens_at: opensAt, reminder_at: t + WARN_RETRY, wait_reason: reason, requested_by: requester?.id ?? null },
      { kind: reason === 'request' ? 'request' : 'waiting', contactId: requester?.id ?? null, contactName: requester?.name ?? null },
      (fresh) => reason === 'request'
        ? [ownerMsg(fresh, 'waiting_request', opening(fresh, opensAt), String(t), true),
          contactMsg(fresh, requester, 'request_received', { date: day(v, opensAt, requester.lang || v.lang) }, String(t))]
        : [ownerMsg(fresh, 'waiting_silence', opening(fresh, opensAt), String(t), true)])
  }

  /** Opens the Lantern: its people are told, and the owner too (in case it is a mistake). */
  function open(v) {
    const t = now()
    const readers = new Set(Object.values(db.grantsOfVault(v.id)).flat())
    return enter(v, 'open', {}, { kind: 'opened' }, (fresh) => [
      ...db.contacts(v.id).map((c) => contactMsg(fresh, c, 'open', { shared: readers.has(c.id) }, String(t))),
      ownerMsg(fresh, 'opened', { link: appLink }, String(t)),
    ]).then((fresh) => { log.log(`lantern: Lantern ${v.id} opened`); return fresh })
  }

  /**
   * The owner has not been warned in this state yet, and no warning is waiting to be retried: try a new one (not more
   * often than WARN_RETRY). Without email there is nobody to warn this way; nothing is tried and the state holds.
   */
  async function warnAgain(v) {
    const t = now()
    if (!mailer.enabled || !v.owner_email) return
    if (db.warningPending(v.id, v.state_since) || t < (v.reminder_at ?? 0)) return
    db.setReminder(v.id, t + WARN_RETRY)
    log.error(`lantern: the owner of Lantern ${v.id} (${v.state}) has not been warned yet: trying another warning; it does not advance before one is accepted`)
    const waiting = v.state === 'waiting'
    const p = waiting ? opening(v, Math.max(v.opens_at ?? 0, t + v.wait_days * DAY)) : missed(v, t + v.grace_days * DAY)
    await outbox.send(ownerMsg(v, waiting ? 'waiting_reminder' : 'reminder', p, `w${t}`, true))
  }

  /** One step for one Lantern, if one is due. */
  async function step(v) {
    const t = now()
    if (v.state === 'active' && t >= dueAt(v)) {
      await enter(v, 'overdue', { reminder_at: t + WARN_RETRY }, { kind: 'overdue' },
        (fresh) => [ownerMsg(fresh, 'due', missed(fresh, t + v.grace_days * DAY), String(t), true)])
    } else if (v.state === 'overdue') {
      if (v.warned_at === null) await warnAgain(v)
      else if (t >= graceEndsAt(v)) await startWaiting(v, 'silence')
      else if (v.reminder_at && t >= v.reminder_at) {
        db.setReminder(v.id, t + reminderStep(v.grace_days))
        await outbox.send(ownerMsg(v, 'reminder', missed(v, graceEndsAt(v)), String(v.reminder_at)))
      }
    } else if (v.state === 'waiting') {
      if (v.warned_at === null) await warnAgain(v)
      else if (t >= v.opens_at) await open(v)
      else if (v.reminder_at && t >= v.reminder_at) {
        db.setReminder(v.id, Math.min(v.opens_at, t + reminderStep(v.wait_days)))
        await outbox.send(ownerMsg(v, 'waiting_reminder', opening(v, v.opens_at), String(v.reminder_at)))
      }
    }
  }

  let running = false
  /**
   * Retries the emails that are due, then moves every due Lantern one step (a Lantern that needs two steps gets the
   * second at the next tick). A long silence since the last tick is downtime: see the top of this file.
   */
  async function tick() {
    if (running) return
    running = true
    try {
      const t = now()
      const last = Number(db.meta('last_tick')) || 0
      db.setMeta('last_tick', t)
      if (last && t - last > downtimeMs) {
        const n = db.restartPeriods(t)
        if (n) log.error(`lantern: no schedule ran for ${Math.round((t - last) / 60e3)} minutes: ${n} Lantern(s) that were overdue or waiting start their period again, with a new warning`)
      }
      try { await outbox.retryDue() } catch (e) { log.error(`lantern: email retries failed: ${e.message}`) }
      for (const v of db.dueVaults(now())) {
        try { await step(db.vault(v.id)) } catch (e) { log.error(`lantern: schedule step failed for Lantern ${v.id}: ${e.message}`) }
      }
    } finally { running = false }
  }

  /** The owner is here. From waiting on a person's request, that person is told it stays closed. */
  async function checkIn(v) {
    const requester = v.state === 'waiting' && v.wait_reason === 'request' && v.requested_by ? db.contact(v.requested_by) : null
    db.checkIn(v.id)
    if (v.state !== 'active') db.event(v.id, v.state === 'open' ? 'closed' : 'checkin')
    if (requester) {
      db.event(v.id, 'request_declined', { contactId: requester.id, contactName: requester.name })
      await outbox.send(contactMsg(db.vault(v.id), requester, 'request_declined', {}, String(now())))
    }
    return db.vault(v.id)
  }

  /** A trusted person asks to open it. Only while the owner allows it and it is active or overdue. */
  async function request(v, contact) {
    if (!v.allow_requests || !['active', 'overdue'].includes(v.state)) return null
    return startWaiting(v, 'request', contact)
  }

  /** The owner lets it open now (from waiting). */
  const openNow = (v) => (v.state === 'waiting' ? open(v) : v)

  /**
   * The owner opened the app and was shown the state it is in. In waiting, that is a warning (the one with the date it
   * opens): from now the whole waiting period counts, as it does after an accepted email.
   */
  function seen(v) {
    if (v.state === 'waiting' && v.warned_at === null) {
      const t = now()
      db.markWarned(v.id, v.state_since, t, t + reminderStep(v.wait_days))
      return db.vault(v.id)
    }
    return v
  }

  /** Tells a new person they were added (no key: the owner hands over the card). */
  const invite = (v, c) => outbox.send(contactMsg(v, c, 'invite', {}, String(c.created_at)))

  /**
   * Tells the owner that something that cannot be undone was done in their Lantern (`kind`: deleted, person_removed,
   * card_replaced, opens_sooner or keys_changed; `contact`: the name of the person it was about). In case it was not them:
   * a session alone is not enough for these (server/app.js), but the owner should know at once. Never throws: a failing
   * email must not fail the change. A deleted Lantern has no outbox (its rows go with it): that notice gets one try.
   */
  async function notifyOwner(v, kind, { contact } = {}) {
    try {
      const t = now()
      const m = { ...ownerMsg(v, kind, { contact, date: day(v, t), link: appLink, account: `${PUBLIC_URL}/account` }, String(t)), contactName: null }
      if (kind !== 'deleted') return await outbox.send(m)
      if (!mailer.enabled || !m.to) return 'skipped'
      const r = await mailer.send({ to: m.to, subject: m.subject, text: m.text, html: m.html, language: m.language, idempotencyKey: m.idempotencyKey })
      if (r.status !== 'sent') log.error(`lantern: the owner of Lantern ${v.id} could not be told that it was deleted (${r.status})`)
      return r.status
    } catch (e) {
      log.error(`lantern: notice to the owner of Lantern ${v.id} failed: ${e.message}`)
      return 'failed'
    }
  }

  return { tick, step, checkIn, request, openNow, invite, notifyOwner, seen, outbox }
}
