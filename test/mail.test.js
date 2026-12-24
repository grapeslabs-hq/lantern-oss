// server/mail.js: when Lantern sends, what goes to the SMTP server, how each of its answers counts in the owner's
// Activity, and what the emails say.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import { createMailer, email, formatDay } from '../server/mail.js'
import { emailHtml, mailImages } from '../server/mail-html.js'

const SMTP = { host: '127.0.0.1', port: 587, secure: false, from: 'lantern@example.test' }
const quiet = { warn() {} }
const fake = (answer) => {
  const sent = []
  return { sent, async sendMail(m) { sent.push(m); if (answer instanceof Error) throw answer; return {} } }
}
const smtpError = (responseCode, code = 'EENVELOPE') => Object.assign(new Error('no'), { code, ...(responseCode ? { responseCode } : {}) })

test('without SMTP_HOST nothing is sent: "skipped"', async () => {
  const mailer = createMailer({ log: quiet })
  assert.equal(mailer.enabled, false)
  assert.deepEqual(await mailer.send({ to: 'sam@example.test', subject: 'x', text: 'x' }), { status: 'skipped' })
})

test('a message carries the sender, the signature, the reply address and the same Message-ID when it is tried again', async () => {
  const out = fake()
  const mailer = createMailer({ smtp: SMTP, replyTo: 'help@example.test', transport: out, log: quiet })
  const m = { to: 'sam@example.test', subject: 'Hi', text: 'Hello', html: '<p>Hello</p>', language: 'fr', idempotencyKey: 'lantern-1-due-x' }
  assert.deepEqual(await mailer.send(m), { status: 'sent' })
  await mailer.send(m)
  await mailer.send({ to: 'sam@example.test', subject: 'Hi', text: 'Hello', idempotencyKey: 'other' })
  const [first, again, other] = out.sent
  assert.deepEqual(first.from, { name: 'Lantern', address: 'lantern@example.test' })
  assert.equal(first.text, 'Hello\n\n-- \nLantern')
  assert.equal(first.html, '<p>Hello</p>')
  assert.equal(first.replyTo, 'help@example.test')
  assert.match(first.messageId, /^<[0-9a-f]{32}@example\.test>$/)
  assert.equal(again.messageId, first.messageId)
  assert.notEqual(other.messageId, first.messageId)
  assert.equal('html' in other, false)
})

test('answers: a 5xx is a refusal; a 4xx, a wrong password and no connection are tried again; no address in the log', async () => {
  const cases = [[smtpError(550), 'failed'], [smtpError(554), 'failed'], [smtpError(421), 'retry'], [smtpError(451), 'retry'], [smtpError(535, 'EAUTH'), 'retry'], [smtpError(0, 'ECONNECTION'), 'retry'], [smtpError(0, 'ETIMEDOUT'), 'retry']]
  for (const [error, want] of cases) {
    const warnings = []
    const mailer = createMailer({ smtp: SMTP, transport: fake(error), log: { warn: (m) => warnings.push(m) } })
    const r = await mailer.send({ to: 'sam@example.test', subject: 'x', text: 'x' })
    assert.deepEqual(r, want === 'retry' ? { status: 'retry', tried: true } : { status: 'failed' }, `${error.code} ${error.responseCode}`)
    for (const m of warnings) assert.doesNotMatch(m, /sam@example\.test/, 'a log line shows an address')
  }
})

test('with TLS required, nothing goes to a server that offers none, and the message is kept for later', async () => {
  const lines = []
  const server = net.createServer((socket) => {
    socket.write('220 test ready\r\n')
    socket.on('data', (chunk) => {
      for (const line of chunk.toString().split('\r\n').filter(Boolean)) {
        lines.push(line)
        socket.write(/^STARTTLS/i.test(line) ? '502 not here\r\n' : '250 ok\r\n')
      }
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const mailer = createMailer({ smtp: { ...SMTP, port: server.address().port, requireTls: true, user: 'u', password: 'secret' }, log: quiet })
    assert.deepEqual(await mailer.send({ to: 'sam@example.test', subject: 'x', text: 'x' }), { status: 'retry', tried: true })
    assert.equal(lines.some((l) => /^(AUTH|MAIL|RCPT|DATA)/i.test(l)), false, lines.join())
  } finally { server.close() }
})

test('a message really goes over SMTP', async () => {
  const lines = []
  let data = false
  const server = net.createServer((socket) => {
    let buffer = ''
    socket.write('220 test ready\r\n')
    socket.on('data', (chunk) => {
      buffer += chunk
      for (let end; (end = buffer.indexOf('\r\n')) >= 0;) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        lines.push(line)
        if (data) { if (line === '.') { data = false; socket.write('250 queued\r\n') } continue }
        if (/^DATA/i.test(line)) { data = true; socket.write('354 go on\r\n') } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n')
        else socket.write('250 ok\r\n')
      }
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const mailer = createMailer({ smtp: { ...SMTP, port: server.address().port }, log: quiet })
    assert.deepEqual(await mailer.send({ to: 'sam@example.test', subject: 'Hi there', text: 'Hello Sam', idempotencyKey: 'k' }), { status: 'sent' })
    assert.ok(lines.includes('MAIL FROM:<lantern@example.test>'))
    assert.ok(lines.includes('RCPT TO:<sam@example.test>'))
    assert.ok(lines.includes('Subject: Hi there'))
    assert.ok(lines.includes('Hello Sam'))
  } finally { server.close() }
})

test('every subject in every language is one line', () => {
  const p = { name: 'Sam', owner: 'Olive', date: '11 December 2026', days: 30, link: 'https://lantern.example/app', contact: 'Sam' }
  const kinds = ['due', 'reminder', 'waiting_silence', 'waiting_request', 'waiting_reminder', 'opened', 'invite', 'open', 'request_received', 'request_declined',
    'deleted', 'person_removed', 'card_replaced', 'opens_sooner', 'keys_changed']
  const langs = fs.readdirSync(new URL('../locales/', import.meta.url)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
  assert.ok(langs.length > 1)
  for (const lang of langs) {
    for (const kind of kinds) {
      const { subject, text } = email(kind, lang, p)
      // 1 to 998 characters (the limit of a mail header line), no control characters.
      assert.match(subject, /^[^\x00-\x1F\x7F]{1,998}$/u, `${lang} ${kind}`)
      assert.ok(text.length > 0, `${lang} ${kind}`)
    }
  }
})

test('every email greets the reader in their own language and leaves the signature to the mailer', () => {
  const greetings = { en: 'Hello Ada,', es: 'Hola, Ada:', fr: 'Bonjour Ada,', pt: 'Olá, Ada,', it: 'Ciao Ada,', de: 'Hallo Ada,', sv: 'Hej Ada,', da: 'Hej Ada,', hi: 'नमस्ते Ada,', pl: 'Cześć, Ada,' }
  const bare = { en: 'Hello,', es: 'Hola:', fr: 'Bonjour,', pt: 'Olá,', it: 'Ciao,', de: 'Hallo,', sv: 'Hej,', da: 'Hej,', hi: 'नमस्ते,', pl: 'Cześć,' }
  for (const [lang, hello] of Object.entries(greetings)) {
    const m = email('request_declined', lang, { name: 'Ada', owner: 'Olive' })
    assert.equal(m.language, lang)
    assert.ok(m.text.startsWith(`${hello}\n\n`), lang)
    assert.doesNotMatch(m.text, /\n-- \n/, `${lang}: the mailer adds the signature`)
    assert.ok(email('request_declined', lang, { owner: 'Olive' }).text.startsWith(`${bare[lang]}\n\n`), lang)
  }
  assert.equal(email('request_declined', 'xx', { owner: 'Olive' }).language, 'en', 'an unknown language is English, as its words are')
})

// ---- the page of every email (server/mail-html.js)

const KINDS = ['due', 'reminder', 'waiting_silence', 'waiting_request', 'waiting_reminder', 'opened', 'invite', 'open', 'request_received', 'request_declined',
  'deleted', 'person_removed', 'card_replaced', 'opens_sooner', 'keys_changed']
const LANGS = fs.readdirSync(new URL('../locales/', import.meta.url)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
const LINK = 'https://lantern.example/k/abc'
const ACCOUNT = 'https://account.example/me/'
/** What server/schedule.js passes for each kind. */
const given = (kind, extra = {}) => ({
  name: 'Sam', owner: 'Olive', link: LINK, date: '21 January',
  ...(['due', 'reminder'].includes(kind) ? { days: 30, last: '24 November', today: '24 December', begins: '7 January' } : {}),
  ...(kind.startsWith('waiting') ? { people: 2, ...(kind === 'waiting_request' ? { contact: 'Pat' } : { days: 44 }) } : {}),
  ...(['deleted', 'person_removed', 'card_replaced', 'opens_sooner', 'keys_changed'].includes(kind) ? { contact: 'Pat', account: ACCOUNT } : {}),
  ...extra,
})
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }
/** What a person reads on a page: its text, without the preheader, one space between words. */
const words = (html) => html.slice(html.indexOf('</div>')).replace(/<!--[^]*?-->/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => entities[e]).replace(/\s+/g, ' ')
const hrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])
const title = (html) => /<h1[^>]*>([^<]*)<\/h1>/.exec(html)[1]

test('every email in every language: the page and the text say the same, with no placeholder left and its links in both', () => {
  for (const lang of LANGS) for (const kind of KINDS) {
    const m = email(kind, lang, given(kind))
    const where = `${lang} ${kind}`
    assert.match(m.html, /^<!doctype html>/i, where)
    assert.ok(m.html.includes(`lang="${lang}"`), where)
    assert.doesNotMatch(m.subject + m.text + words(m.html), /\{\w*\}|undefined|\bnull\b|NaN|\bmail\.\w/, where)
    assert.equal((m.html.match(/<h1[ >]/g) || []).length, 1, where)
    // the same words in the same order (the text also writes the links out, and numbers the steps, as the page's badges do)
    const page = words(m.html)
    let at = 0
    for (const line of m.text.split('\n').filter((l) => l && !/^https?:/.test(l))) {
      const said = line.replace(/^\d\. /, '').split(' · ')
      for (const part of said) assert.ok(page.includes(part.replace(/\s+/g, ' ')), `${where}: ${part}`)
    }
    for (const line of m.text.split('\n\n').slice(2)) { // after the greeting and the headline, which change places
      const first = line.split('\n')[0].replace(/^\d\. /, '').split(' · ')[0].replace(/\s+/g, ' ')
      const next = page.indexOf(first, at)
      assert.ok(next >= at, `${where}: "${first}" comes in another order`)
      at = next
    }
    // the links are the same, and each stands on a line of its own in the text
    const wanted = kind.startsWith('request_') ? [] : kind === 'deleted' ? [ACCOUNT] : ['person_removed', 'card_replaced', 'opens_sooner', 'keys_changed'].includes(kind) ? [ACCOUNT, LINK] : [LINK]
    assert.deepEqual(hrefs(m.html), wanted, where)
    assert.deepEqual(m.text.split('\n').filter((l) => /^https?:/.test(l)), wanted, where)
    // the line the inbox shows says more than the subject
    const preheader = /<div[^>]*>([^<&]+)/.exec(m.html)[1].trim()
    assert.ok(preheader && !preheader.includes('{') && preheader !== m.subject, `${where}: ${preheader}`)
  }
})

test('an email loads nothing from anywhere: its pictures travel with it, each with words for who does not see it, and no emoji', () => {
  const looks = { due: 'lit', reminder: 'lit', request_declined: 'lit', waiting_silence: 'low', waiting_request: 'low', waiting_reminder: 'low', request_received: 'low', open: 'open', opened: 'open', invite: 'card' }
  assert.deepEqual([...mailImages.names].sort(), ['card', 'lit', 'logo', 'low', 'open'])
  for (const lang of LANGS) for (const kind of KINDS) {
    const { html, text, subject } = email(kind, lang, given(kind))
    const where = `${lang} ${kind}`
    const images = [...html.matchAll(/<img [^>]*>/g)].map((m) => m[0])
    assert.equal(images.length, 1, where)
    assert.match(images[0], /src="cid:/, where)
    // the logo stands next to Lantern's name, so it needs no words
    const alt = /alt="([^"]*)"/.exec(images[0])[1]
    if (looks[kind]) assert.ok(alt.length > 5, `${where}: ${alt}`)
    else assert.equal(alt, '', where)
    const files = mailImages.attachments(html)
    assert.deepEqual(files.map((f) => f.filename), [`${looks[kind] || 'logo'}.png`], where)
    assert.ok(html.includes(`cid:${files[0].cid}`), where)
    assert.ok(files[0].content.length < 100_000, `${where}: ${files[0].content.length}`)
    assert.doesNotMatch(html, /<script|<iframe|<link|@import|url\(|\son\w+=|src="(?!cid:)|display:\s*(flex|grid)|position:/i, where)
    assert.doesNotMatch(html + text + subject, /\p{Extended_Pictographic}/u, where)
    assert.ok(html.length < 25_000, `${where}: Gmail cuts long messages (${html.length})`)
  }
})

test('days are counted in the words of the language: one day, two days, and the Polish few and many', () => {
  const first = (lang, kind, days) => email(kind, lang, given(kind, { days })).text.split('\n\n')[2]
  assert.match(first('en', 'due', 1), /\b1 day\b/)
  assert.match(first('en', 'due', 2), /\b2 days\b/)
  assert.match(first('en', 'waiting_silence', 1), /\b1 day\b/)
  assert.match(first('en', 'waiting_silence', 44), /\b44 days\b/)
  const polish = [1, 2, 5].map((n) => first('pl', 'due', n).replace(/\d+/, 'N'))
  assert.equal(new Set(polish).size, 3, polish.join(' | '))
  assert.match(first('de', 'due', 1), /\b1 Tag\b/)
})

test('"Your Lantern opens on" gives the reason there is, and promises an email to people only when there are people', () => {
  const asked = email('waiting_reminder', 'en', given('waiting_reminder', { days: undefined, contact: 'Pat' }))
  assert.match(asked.text, /Pat asked to open your Lantern/)
  assert.doesNotMatch(asked.text, /days/)
  const unknown = email('waiting_reminder', 'en', given('waiting_reminder', { days: undefined }))
  assert.doesNotMatch(unknown.text + words(unknown.html), /asked|days|undefined|NaN/)
  assert.match(email('waiting_silence', 'en', given('waiting_silence')).text, /If you do nothing\n/)
  const alone = email('waiting_silence', 'en', given('waiting_silence', { people: 0 }))
  assert.doesNotMatch(alone.text + words(alone.html), /If you do nothing|trusted people/)
})

test('an opened Lantern says that something was left only to a person who has something to read', () => {
  const some = email('open', 'en', given('open', { shared: true }))
  assert.equal(title(some.html), 'Olive left something for you')
  assert.match(some.text, /Read what was left for you/)
  const none = email('open', 'en', given('open', { shared: false }))
  assert.equal(title(none.html), none.subject)
  assert.doesNotMatch(none.text + words(none.html), /left (something )?for you/)
  assert.deepEqual(hrefs(none.html), [LINK])
})

test('"You don\'t need to sign in for this" is said of the check-in link alone', () => {
  for (const kind of KINDS) {
    const m = email(kind, 'en', given(kind))
    const checksIn = ['due', 'reminder', 'waiting_silence', 'waiting_request', 'waiting_reminder'].includes(kind)
    assert.equal(/don’t need to sign in/.test(m.text), checksIn, kind)
    // the link opens a page, and only its button checks in: the email says so
    assert.equal(/press the button on the page/.test(m.text), checksIn, kind)
  }
})

test('what is not ours is escaped on the page, and a link that is not http(s) is no link', () => {
  const nasty = '<b>"x"&'
  for (const kind of KINDS) {
    // names lose their markup before they get here (mailName); dates are ours, and are escaped all the same
    const m = email(kind, 'en', given(kind, { name: nasty, owner: nasty, date: '"><img src=x onerror=alert(1)>', ...(given(kind).contact && { contact: nasty }) }))
    assert.doesNotMatch(m.html, /<b>|<img src=x|"x"/, kind)
    assert.equal((m.html.match(/<img /g) || []).length, 1, kind)
    for (const link of ['javascript:alert(1)', 'data:text/html,x', '']) {
      assert.deepEqual(hrefs(email(kind, 'en', given(kind, { link, account: link })).html), [], `${kind} ${link}`)
    }
    const quoted = email(kind, 'en', given(kind, { link: `${LINK}"onclick="x`, account: `${LINK}"onclick="x` })).html
    assert.doesNotMatch(quoted, /onclick="/, kind)
  }
  const page = emailHtml({ language: 'en', subject: nasty, preheader: nasty, look: 'lit', picture: nasty, title: nasty, hello: nasty, paragraphs: [nasty, nasty], steps: [nasty],
    action: { label: nasty, href: LINK, notes: [nasty] }, points: [{ when: 'now', date: nasty, label: nasty }], section: { title: nasty, text: nasty }, calm: nasty,
    alarm: { title: nasty, text: nasty, label: nasty, href: ACCOUNT }, more: { label: nasty, href: LINK } })
  assert.doesNotMatch(page, /<b>|"x"/)
  assert.ok(page.split('&lt;b&gt;&quot;x&quot;&amp;').length > 15)
})

test('names of any length and script, or none, leave a whole email', () => {
  for (const name of ['', undefined, 'Maximiliana-Alexandrovna Oberhuber-Wohlgemuth von und zu Hohenfels', 'श्वेता शर्मा', '山田 太郎', 'عمر الخيّام']) {
    for (const kind of KINDS) {
      const m = email(kind, 'en', given(kind, { name, owner: name ?? '', ...(given(kind).contact && { contact: name || 'Pat' }) }))
      assert.doesNotMatch(m.text + words(m.html), /undefined|null|\{\w*\}/, `${kind} ${name}`)
      assert.ok(title(m.html).length > 3, `${kind} ${name}`)
    }
  }
})

test('a day is said as the reader says it, in the owner\'s time zone, with the year only when asked', () => {
  const late = Date.UTC(2026, 11, 31, 23, 30)
  assert.equal(formatDay(late, 'en'), 'December 31')
  assert.equal(formatDay(late, 'de', 'Europe/Rome'), '1. Januar')
  assert.equal(formatDay(late, 'pl', 'not/a-zone'), '31 grudnia')
  assert.equal(formatDay(late, 'fr', 'Europe/Rome'), '1er janvier')
  assert.equal(formatDay(late, 'fr'), '31 décembre')
  assert.equal(formatDay(late, 'en', 'Europe/Rome', { year: true }), 'Jan 1, 2027')
})

test('an Italian day has the article it needs: l’8 and l’11, il for every other', () => {
  const at = (day) => { const date = formatDay(Date.UTC(2027, 0, day), 'it', 'UTC'); return email('waiting_silence', 'it', { name: 'Ada', owner: 'Ada', link: 'https://l.example/c', days: 40, people: 2, date }) }
  for (const day of [8, 11]) {
    const { subject, text, html } = at(day)
    assert.equal(subject, `Il tuo Lantern si apre l’${day} gennaio`)
    assert.ok(text.includes(`\nL’${day} gennaio le tue persone`), text)
    assert.ok(html.includes(`l’${day}\u00a0gennaio`) && html.includes(`L’${day}\u00a0gennaio`))
    assert.doesNotMatch(subject + text + html, new RegExp(`il[ \\u00a0]${day}\\b`, 'i'))
  }
  for (const day of [1, 18, 28]) assert.equal(at(day).subject, `Il tuo Lantern si apre il ${day} gennaio`)
})

test('the pictures a page shows go inside the message, at every try; a page without pictures gets none', async () => {
  const out = fake()
  const mailer = createMailer({ smtp: SMTP, transport: out, log: quiet })
  const m = email('due', 'en', given('due'))
  await mailer.send({ to: 'sam@example.test', ...m, idempotencyKey: 'k1' })
  await mailer.send({ to: 'sam@example.test', ...m, idempotencyKey: 'k1' })
  await mailer.send({ to: 'sam@example.test', subject: 'Hi', text: 'Hello', html: '<!doctype html><p>An old one</p>', idempotencyKey: 'k2' })
  await mailer.send({ to: 'sam@example.test', subject: 'Hi', text: 'Hello', idempotencyKey: 'k3' })
  const [first, again, ...others] = out.sent
  const [picture, ...more] = first.attachments
  assert.equal(more.length, 0)
  assert.deepEqual([picture.contentType, picture.encoding, picture.contentDisposition], ['image/png', 'base64', 'inline'])
  assert.deepEqual([...Buffer.from(picture.content, 'base64').subarray(1, 4)], [...Buffer.from('PNG')])
  assert.ok(first.html.includes(`cid:${picture.cid}`))
  assert.deepEqual(again.attachments, first.attachments)
  for (const sent of others) assert.equal('attachments' in sent, false)
})

test('the emails about an account have the same design: what to do, one button for the link, and what else there is to say', () => {
  for (const lang of LANGS) for (const kind of ['verify', 'reset', 'exists']) {
    const m = email(kind, lang, { link: LINK })
    const where = `${lang} ${kind}`
    assert.equal(title(m.html), m.subject.replace(/'/g, '&#39;'), where)
    assert.deepEqual(hrefs(m.html), [LINK], where)
    assert.deepEqual(m.text.split('\n').filter((l) => /^https?:/.test(l)), [LINK], where)
    assert.doesNotMatch(m.subject + m.text + words(m.html), /\{\w*\}|undefined|\bnull\b|\u0000|\bmail\.\w/, where)
    // the words before the link and after it are both there, in the text and on the page
    const parts = m.text.split('\n\n')
    assert.ok(parts.length >= 5, `${where}: ${parts.length}`)
    for (const part of [parts[2], parts.at(-1)]) assert.ok(words(m.html).includes(part.replace(/\s+/g, ' ')), `${where}: ${part}`)
    assert.deepEqual(mailImages.attachments(m.html).map((a) => a.filename), ['logo.png'], where)
  }
})
