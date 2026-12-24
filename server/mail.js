// Outgoing mail through your own SMTP server (SMTP_HOST, MAIL_FROM, ...: .env.example), and the texts of every email
// Lantern sends. Without SMTP_HOST nothing is sent and every message counts as "skipped"; a Lantern whose owner cannot be
// warned by email never moves on by itself (server/schedule.js). Trying again is server/outbox.js's job.
//
// No email ever holds a key, a card or anything from inside a Lantern: only names, dates and links.
import { createHash } from 'node:crypto'
import { createTransport } from 'nodemailer'
import { translatorFor, CODES, SOURCE } from './i18n.js'
import { emailHtml } from './mail-html.js'

/**
 * Lantern's mailer. send() answers { status, tried? }: 'sent' (the SMTP server accepted it), 'failed' (it refused it for
 * good: a 5xx answer), 'retry' (it could not be reached or asked to try later) or 'skipped' (email is off).
 * `smtp`: readConfig().smtp, or null.
 */
export function createMailer({ smtp = null, replyTo = '', transport = null, log = console } = {}) {
  const out = transport || (smtp && createTransport({
    // without TLS from the start, insist on STARTTLS: else whoever sits in between can remove it and read along
    host: smtp.host, port: smtp.port, secure: smtp.secure, requireTLS: !smtp.secure && !!smtp.requireTls,
    ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.password } } : {}),
    connectionTimeout: 15e3, greetingTimeout: 15e3, socketTimeout: 30e3,
  }))
  const from = smtp?.from || ''
  return {
    enabled: !!out,
    async send({ to, subject, text, html, idempotencyKey }) {
      if (!out) return { status: 'skipped' }
      // The same message keeps the same Message-ID on a retry, so a mail server that did take it can recognise it.
      const id = idempotencyKey && `<${createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 32)}@${from.split('@')[1] || 'lantern'}>`
      try {
        await out.sendMail({
          from: { name: 'Lantern', address: from }, to, subject, text: `${text}\n\n-- \nLantern`, ...(html ? { html } : {}),
          ...(replyTo ? { replyTo } : {}), ...(id ? { messageId: id } : {}),
        })
        return { status: 'sent' }
      } catch (e) {
        const code = Number(e.responseCode) || 0
        // no address and no body in the log
        log.warn(`lantern: the mail server did not take an email (${e.code || 'error'}${code ? ` ${code}` : ''})`)
        // a wrong password (EAUTH) or no TLS (ETLS) is the operator's to fix: keep the message and try again
        return code >= 500 && e.code !== 'EAUTH' && e.code !== 'ETLS' ? { status: 'failed' } : { status: 'retry', tried: true }
      }
    },
  }
}

/** A day as an email shows it, in the reader's language and the owner's time zone (UTC when unknown). */
export function formatDay(ms, lang, tz) {
  const opts = { dateStyle: 'long', timeZone: 'UTC' }
  try { if (tz) { new Intl.DateTimeFormat('en', { timeZone: tz }); opts.timeZone = tz } } catch { /* unknown zone: UTC */ }
  return new Intl.DateTimeFormat(lang, opts).format(ms)
}

/**
 * A name as an email shows it. The owner types their own name and their people's names, and Lantern then mails those
 * people: free text there would turn an invitation into a message of the owner's choosing. Links, addresses and
 * anything but letters, digits, spaces and . ' - are dropped, and what is left is short. "Lantern" stands in when nothing is.
 */
export function mailName(value, max = 40) {
  const s = String(value ?? '').normalize('NFKC')
    .replace(/\S*(?:[a-z][a-z0-9+.-]*:\/\/|www\.|@)\S*/gi, ' ')
    .replace(/\S*\p{L}\.\p{L}{2,}\S*/gu, ' ')
    .replace(/[^\p{L}\p{M}\p{N} '’.-]/gu, ' ')
    .replace(/\s+/g, ' ').trim()
  return Array.from(s).slice(0, max).join('').trim() || 'Lantern'
}

/**
 * The email of one kind, in `lang`: { subject, text, html, language } (`language` is the one the text is in).
 * `p` holds what the text needs: name (the reader), owner, date, days, link, contact.
 * Each kind is one subject and one body; sentences are never built from pieces.
 */
export function email(kind, lang, p) {
  const t = translatorFor(lang)
  p = { ...p, ...(p.name && { name: mailName(p.name) }), ...(p.owner && { owner: mailName(p.owner) }), ...(p.contact && { contact: mailName(p.contact) }) }
  const hello = p.name ? t('mail.greeting', { name: p.name }) : t('mail.greeting_anonymous')
  const texts = {
    // to the owner
    due: () => [t('mail.due.subject'), t('mail.due.body', { days: p.days, link: p.link, date: p.date })],
    reminder: () => [t('mail.reminder.subject'), t('mail.reminder.body', { link: p.link, date: p.date })],
    waiting_silence: () => [t('mail.waiting.subject', { date: p.date }), t('mail.waiting.body_silence', { days: p.days, date: p.date, link: p.link })],
    waiting_request: () => [t('mail.waiting.subject', { date: p.date }), t('mail.waiting.body_request', { contact: p.contact, date: p.date, link: p.link })],
    waiting_reminder: () => [t('mail.waiting.reminder_subject', { date: p.date }), t('mail.waiting.reminder_body', { date: p.date, link: p.link })],
    opened: () => [t('mail.opened.subject'), t('mail.opened.body', { link: p.link })],
    // to the owner, after a change only they can make: done with the session and the proof of the master key (server/app.js)
    deleted: () => [t('mail.change.subject'), t('mail.change.deleted', { date: p.date })],
    person_removed: () => [t('mail.change.subject'), t('mail.change.person_removed', { contact: p.contact, date: p.date, link: p.link })],
    card_replaced: () => [t('mail.change.subject'), t('mail.change.card_replaced', { contact: p.contact, date: p.date, link: p.link })],
    opens_sooner: () => [t('mail.change.subject'), t('mail.change.opens_sooner', { date: p.date, link: p.link })],
    keys_changed: () => [t('mail.change.subject'), t('mail.change.keys_changed', { date: p.date, link: p.link })],
    // to a trusted person (the owner's name is in the body, never in the subject: it is free text)
    invite: () => [t('mail.invite.subject'), t('mail.invite.body', { owner: p.owner, link: p.link })],
    open: () => [t('mail.open.subject'), t('mail.open.body', { owner: p.owner, link: p.link })],
    request_received: () => [t('mail.request_received.subject'), t('mail.request_received.body', { owner: p.owner, date: p.date })],
    request_declined: () => [t('mail.request_declined.subject'), t('mail.request_declined.body', { owner: p.owner })],
    // about the account itself (server/auth.js)
    verify: () => [t('mail.verify.subject'), t('mail.verify.body', { link: p.link })],
    reset: () => [t('mail.reset.subject'), t('mail.reset.body', { link: p.link })],
    exists: () => [t('mail.exists.subject'), t('mail.exists.body', { link: p.link })],
  }
  if (!Object.hasOwn(texts, kind)) throw new Error(`no email of kind ${kind}`)
  const [subject, body] = texts[kind]()
  const language = CODES.includes(lang) ? lang : SOURCE
  // the same words twice: as plain text, and as the designed page (server/mail-html.js)
  return { subject, text: `${hello}\n\n${body}`, html: emailHtml({ t, kind, subject, hello, paragraphs: body.split('\n\n'), p }), language }
}
