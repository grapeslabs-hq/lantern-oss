// Every email Lantern sends is a row in the database (table `outbox`) until the mail server has accepted it or trying
// again cannot help. queue() writes it, attempt() makes one try, and after a temporary failure (see server/mail.js) retryDue(), run at every tick of the schedule, tries again with the SAME message under
// the SAME key (it gives the same Message-ID, so a mail server that did take it can tell).
// A restart loses nothing: the rows are in the database.
//
// What the owner sees is in the Activity: each message's result is an event ('sent', 'retrying' when the first try
// failed for a temporary reason, 'failed' when it gave up or could not succeed, 'skipped' when email is off).
// A message that warns the owner (`warns`) tells the schedule when the mail server accepts it (onWarned): only then does the
// Lantern's period before the next step begin (server/schedule.js).
//
// No log line holds an address, a message body or the key.

/**
 * When to try again after the n-th try failed for a temporary reason (minutes): about two days in all, then the message
 * is "failed". These are mails people must get (a warning, "it is open"), so the patience is long. A Retry-After from
 * the mail server that is later wins.
 */
export const RETRY_MINUTES = [1, 5, 15, 60, 180, 360, 720, 1440]
/** A message that could not even be tried (the mail server asked to wait) gives up after this long. */
const MAX_WAIT = 72 * 3600e3

export function createOutbox({ db, mailer, onWarned = () => {}, now = Date.now, log = console }) {
  let busy = false

  const record = (row, result) => db.event(row.vault_id, row.audience === 'owner' ? 'mail_owner' : 'mail_contact',
    { contactId: row.contact_id, contactName: row.contact_name, detail: `${row.kind}:${result}` })

  function finish(row, status) {
    db.deleteMail(row.id)
    record(row, status)
    if (status === 'sent' && row.warns) onWarned(row.vault_id, row.phase)
    if (status === 'failed') log.error(`lantern: ${row.kind} email of Lantern ${row.vault_id} could not be sent${row.warns ? '; the owner is not warned yet, so the Lantern stays where it is' : ''}`)
    return status
  }

  return {
    /**
     * Queues a message ({ vaultId, audience: 'owner' | 'contact', kind, contactId, contactName, to, subject, text, language,
     * idempotencyKey, warns, phase }) and answers its id, or null when email is off (the Activity says "skipped"). It
     * can run inside db.transaction(); attempt() then runs after it.
     */
    queue(m) {
      if (!mailer.enabled || !m.to) {
        record({ vault_id: m.vaultId, audience: m.audience, contact_id: m.contactId ?? null, contact_name: m.contactName ?? null, kind: m.kind }, 'skipped')
        return null
      }
      // The first retry is not before a minute, so retryDue() does not race the try that follows queue().
      return db.queueMail(m, now(), now() + 60e3)
    },

    /** One try for one queued message; answers 'sent', 'failed', 'retrying', 'skipped' or 'gone'. */
    async attempt(id) {
      const row = id && db.mail(id)
      if (!row) return 'gone'
      const r = await mailer.send({ to: row.to_email, subject: row.subject, text: row.body, html: row.html || undefined, language: row.language, idempotencyKey: row.idempotency_key })
      if (r.status !== 'retry') return finish(row, r.status)
      const attempts = row.attempts + (r.tried ? 1 : 0)
      if (attempts > RETRY_MINUTES.length || now() - row.first_at > MAX_WAIT) {
        log.error(`lantern: ${row.kind} email of Lantern ${row.vault_id} not accepted after ${attempts} tries: given up`)
        return finish(row, 'failed')
      }
      const backoff = r.tried ? RETRY_MINUTES[attempts - 1] * 60e3 : 60e3
      db.retryMail(row.id, attempts, Math.max(r.retryAt || 0, now() + backoff))
      if (!row.noted) record(row, 'retrying')
      return 'retrying'
    },

    /** Queues and tries once. */
    async send(m) {
      const id = this.queue(m)
      return id ? this.attempt(id) : 'skipped'
    },

    /** Tries every message whose time has come, oldest first, one at a time. */
    async retryDue() {
      if (busy || !mailer.enabled) return
      busy = true
      try {
        for (const id of db.dueMail(now(), 50)) await this.attempt(id)
      } finally { busy = false }
    },
  }
}
