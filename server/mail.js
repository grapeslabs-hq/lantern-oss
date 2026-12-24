// Outgoing mail through your own SMTP server (SMTP_HOST, MAIL_FROM, ...: .env.example), and the texts of every email
// Lantern sends. Without SMTP_HOST nothing is sent and every message counts as "skipped"; a Lantern whose owner cannot be
// warned by email never moves on by itself (server/schedule.js). Trying again is server/outbox.js's job.
//
// No email ever holds a key, a card or anything from inside a Lantern: only names, dates and links.
import { createHash } from 'node:crypto'
import { createTransport } from 'nodemailer'
import { translatorFor, CODES, SOURCE } from './i18n.js'
import { emailHtml, mailImages } from './mail-html.js'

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
    /** The pictures `html` shows go inside the message. They are looked up here, at every try, and not kept in the outbox. */
    async send({ to, subject, text, html, idempotencyKey }) {
      if (!out) return { status: 'skipped' }
      // The same message keeps the same Message-ID on a retry, so a mail server that did take it can recognise it.
      const id = idempotencyKey && `<${createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 32)}@${from.split('@')[1] || 'lantern'}>`
      const attachments = mailImages.attachments(html)
      try {
        await out.sendMail({
          from: { name: 'Lantern', address: from }, to, subject, text: `${text}\n\n-- \nLantern`, ...(html ? { html } : {}),
          ...(attachments.length ? { attachments } : {}), ...(replyTo ? { replyTo } : {}), ...(id ? { messageId: id } : {}),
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

/**
 * A day as an email shows it ("21 January"), in the reader's language and the owner's time zone (UTC when unknown).
 * `year`: with the year and a short month ("21 Jan 2027"), where the day alone could be two of them.
 */
export function formatDay(ms, lang, tz, { year = false } = {}) {
  const opts = { day: 'numeric', ...(year ? { month: 'short', year: 'numeric' } : { month: 'long' }), timeZone: 'UTC' }
  try { if (tz) { new Intl.DateTimeFormat('en', { timeZone: tz }); opts.timeZone = tz } } catch { /* unknown zone: UTC */ }
  const date = new Intl.DateTimeFormat(lang, opts).format(ms)
  return lang === 'fr' ? date.replace(/^1(?=\s)/, '1er') : date // "le 1er avril"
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
 * What each kind of email says: its `subject`, the line the inbox shows after it (`preheader`) and the parts of the
 * message, as emailHtml() (server/mail-html.js) names them. Every text is a whole sentence of locales/, never a piece.
 *
 * What the words promise, and what the code does: a check-in link needs no sign-in, but it opens a page with a button, and
 * only that button checks in (server/app.js checkinRoute: mail scanners follow links); a trusted person's page needs an
 * account and the key of their card.
 */
const KINDS = {
  // ---- to the owner
  due: (t, p) => ({ subject: t('mail.due.subject'), preheader: t('mail.due.preheader'), ...areYouThere(t, p) }),
  reminder: (t, p) => ({ subject: t('mail.reminder.subject'), preheader: t('mail.reminder.preheader', { date: p.date }), ...areYouThere(t, p) }),
  waiting_silence: (t, p) => ({ subject: t('mail.waiting.subject', { date: p.date }), ...opensSoon(t, p) }),
  waiting_request: (t, p) => ({ subject: t('mail.waiting.subject', { date: p.date }), ...opensSoon(t, p) }),
  waiting_reminder: (t, p) => ({ subject: t('mail.waiting.reminder_subject', { date: p.date }), ...opensSoon(t, p) }),
  opened: (t, p) => ({
    subject: t('mail.opened.subject'), preheader: t('mail.opened.preheader'), look: 'open', picture: t('mail.picture.open'), title: t('mail.opened.subject'),
    paragraphs: [t('mail.opened.text')], action: { label: t('mail.btn.close'), href: p.link },
  }),
  // ---- to the owner, after a change only they can make: done with the session and the proof of the master key (server/app.js)
  card_replaced: (t, p) => changed(t, p, {
    preheader: t('mail.change.card_replaced.preheader', { contact: p.contact }), title: t('mail.change.card_replaced.title', { contact: p.contact }), text: t('mail.change.card_replaced.text', { date: p.date }),
  }),
  person_removed: (t, p) => changed(t, p, {
    preheader: t('mail.change.person_removed.preheader', { contact: p.contact }), title: t('mail.change.person_removed.title', { contact: p.contact }), text: t('mail.change.person_removed.text', { date: p.date }),
  }),
  opens_sooner: (t, p) => changed(t, p, { preheader: t('mail.change.opens_sooner.preheader'), title: t('mail.change.opens_sooner.title'), text: t('mail.change.opens_sooner.text', { date: p.date }) }),
  keys_changed: (t, p) => changed(t, p, { preheader: t('mail.change.keys_changed.preheader'), title: t('mail.change.keys_changed.title'), text: t('mail.change.keys_changed.text', { date: p.date }) }),
  // (its Activity went with it: nothing to look at)
  deleted: (t, p) => ({ ...changed(t, p, { preheader: t('mail.change.deleted.preheader'), title: t('mail.change.deleted.title'), text: t('mail.change.deleted.text', { date: p.date }) }), more: undefined }),
  // ---- to a trusted person (the owner's name is in the message, never in the subject or the line after it: it is free text)
  invite: (t, p) => ({
    subject: t('mail.invite.subject'), preheader: t('mail.invite.preheader'), look: 'card', picture: t('mail.picture.card'), title: t('mail.invite.title', { owner: p.owner }),
    paragraphs: [t('mail.invite.text', { owner: p.owner })], steps: [t('mail.invite.step1', { owner: p.owner }), t('mail.invite.step2'), t('mail.invite.step3')],
    action: { label: t('mail.btn.about'), href: p.link, quiet: true },
  }),
  // `shared` false: nothing was shared with this person, so the email does not say that something was left for them
  open: (t, p) => ({
    subject: t('mail.open.subject'), preheader: t('mail.open.preheader'), look: 'open', picture: t('mail.picture.open'),
    title: p.shared === false ? t('mail.open.subject') : t('mail.open.title', { owner: p.owner }),
    paragraphs: [t('mail.open.text', { owner: p.owner })], steps: [t('mail.open.step1', { owner: p.owner }), t('mail.open.step2')],
    action: { label: p.shared === false ? t('held.open') : t('mail.btn.read'), href: p.link }, calm: t('mail.open.calm'),
  }),
  request_received: (t, p) => ({
    subject: t('mail.request_received.subject'), preheader: t('mail.request_received.preheader', { date: p.date }), look: 'low', picture: t('mail.picture.low'), title: t('mail.request_received.title'),
    paragraphs: [t('mail.request_received.text', { owner: p.owner })],
    section: { title: t('mail.request_received.next_title'), text: t('mail.request_received.next', { owner: p.owner, date: p.date }) },
  }),
  request_declined: (t, p) => ({
    subject: t('mail.request_declined.subject'), preheader: t('mail.request_declined.nothing'), look: 'lit', picture: t('mail.picture.lit'), title: t('mail.request_declined.title'),
    paragraphs: [t('mail.request_declined.text', { owner: p.owner }), t('mail.request_declined.nothing')],
  }),
  // ---- about the account itself (server/auth.js)
  verify: (t, p) => account(t('mail.verify.body', { link: LINK_HERE }), { subject: t('mail.verify.subject'), label: t('mail.btn.verify'), link: p.link }),
  reset: (t, p) => account(t('mail.reset.body', { link: LINK_HERE }), { subject: t('mail.reset.subject'), label: t('mail.btn.reset'), link: p.link }),
  exists: (t, p) => account(t('mail.exists.body', { link: LINK_HERE }), { subject: t('mail.exists.subject'), label: t('mail.btn.signin'), link: p.link }),
}

// Stands where a text has its {link}, so that the page can show it as a button.
const LINK_HERE = '\u0000'

/** An email about the account. Its words are one translation: what comes before the link, the link itself (here the button), what comes after. */
function account(text, { subject, label, link }) {
  const [before, after] = text.split(LINK_HERE).map((part) => part.trim())
  return { subject, preheader: before, look: 'plain', title: subject, paragraphs: [before], action: { label, href: link, notes: after ? [after] : undefined } }
}

/** A check-in is due, or still missing: the days since the last one, the button, and when the waiting period begins. */
function areYouThere(t, p) {
  return {
    look: 'lit', picture: t('mail.picture.lit'), title: t('checkin.title'),
    paragraphs: [t('mail.due.text', { count: p.days })],
    action: { label: t('checkin.button'), href: p.link, notes: [t('mail.confirm'), t('checkin.hint')] },
    points: [
      { when: 'past', date: p.last, label: t('mail.due.last') },
      { when: 'now', date: p.today, label: t('mail.due.today') },
      { when: 'next', date: p.begins, label: t('mail.due.begins') },
    ],
  }
}

/** It will open on `date`: because `contact` asked, or because of the silence (`days`). `people`: with none, nobody gets an email that day, and that part is left out. */
function opensSoon(t, p) {
  const why = p.contact ? t('mail.waiting.request', { contact: p.contact }) : Number.isFinite(p.days) ? t('mail.waiting.silence', { count: p.days }) : t('mail.waiting.fine')
  return {
    preheader: p.contact ? t('mail.waiting.preheader_request', { contact: p.contact }) : t('mail.waiting.preheader'),
    look: 'low', picture: t('mail.picture.low'), title: t('mail.waiting.subject', { date: p.date }),
    paragraphs: [why],
    action: { label: t('mail.btn.keep'), href: p.link, notes: [t('mail.confirm'), t('checkin.hint')] },
    ...(p.people !== 0 && { section: { title: t('mail.waiting.nothing_title'), text: t('mail.waiting.nothing', { date: p.date }) } }),
  }
}

/** Something changed in the Lantern, and the owner should know in case it was someone else. `account`: the Account page, where the password is changed. */
function changed(t, p, { preheader, title, text }) {
  return {
    subject: t('mail.change.subject'), preheader, look: 'plain', title, paragraphs: [text, t('mail.change.was_you')],
    alarm: { title: t('mail.change.not_me'), text: t('mail.change.not_me_text'), label: t('mail.btn.secure'), href: p.account || p.link },
    more: { label: t('mail.change.look'), href: p.link },
  }
}

/** The same parts as plain text, in the order the page has them, with every link written out. */
function plainText({ hello, title, paragraphs, steps, action, points, section, calm, alarm, more }) {
  return [
    hello, title, ...paragraphs,
    steps?.map((text, i) => `${i + 1}. ${text}`).join('\n'),
    action && `${action.label}\n${action.href}`, action?.notes?.join('\n'),
    points?.map(({ date, label }) => `${date} · ${label}`).join('\n'),
    section && `${section.title}\n${section.text}`, calm,
    alarm && `${alarm.title}\n${alarm.text}`, alarm && `${alarm.label}\n${alarm.href}`, more && `${more.label}\n${more.href}`,
  ].filter(Boolean).join('\n\n')
}

// Italian says "l’8 gennaio" and "l’11 gennaio", every other day "il 9 gennaio": the texts hold "il {date}".
const italian = (t) => (key, vars) => t(key, vars).replace(/\b(i)l[ \u00a0](?=(?:8|11)[ \u00a0]\p{L})/giu, (_, i) => (i === 'I' ? 'L’' : 'l’'))

/**
 * The email of one kind, in `lang`: { subject, text, html, language } (`language` is the one the text is in; the mailer
 * adds the signature, so the text ends with its last paragraph).
 * `p` holds what the kind needs, and server/schedule.js takes each from the Lantern itself: `name` (the reader), `link`,
 * `owner`, `contact`, `date` (when it opens, or when a change was made), `days` (since the last check-in), `last`, `today`
 * and `begins` (the last check-in, now, the start of the waiting period), `people`, `shared`, `account`.
 */
export function email(kind, lang, p) {
  if (!Object.hasOwn(KINDS, kind)) throw new Error(`no email of kind ${kind}`)
  const language = CODES.includes(lang) ? lang : SOURCE
  const t = language === 'it' ? italian(translatorFor(lang)) : translatorFor(lang)
  p = { ...p, ...(p.name && { name: mailName(p.name) }), ...(p.contact && { contact: mailName(p.contact) }), owner: mailName(p.owner) }
  const hello = p.name ? t('mail.greeting', { name: p.name }) : t('mail.greeting_anonymous')
  const { subject, preheader, ...parts } = KINDS[kind](t, p)
  // On the page a day never breaks over two lines ("21" and "January").
  const page = KINDS[kind](t, { ...p, ...(p.date && { date: String(p.date).replaceAll(' ', '\u00a0') }) })
  return { subject, text: plainText({ hello, ...parts }), html: emailHtml({ ...page, language, subject, preheader, hello }), language }
}
