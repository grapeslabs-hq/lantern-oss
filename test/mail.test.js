// server/mail.js: when Lantern sends, what goes to the SMTP server, how each of its answers counts in the owner's
// Activity, and what the emails say.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import { createMailer, email } from '../server/mail.js'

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

// ---- the HTML version of every email (server/mail-html.js)

const KINDS = ['due', 'reminder', 'waiting_silence', 'waiting_request', 'waiting_reminder', 'opened', 'invite', 'open', 'request_received', 'request_declined',
  'deleted', 'person_removed', 'card_replaced', 'opens_sooner', 'keys_changed']
const LANGS = fs.readdirSync(new URL('../locales/', import.meta.url)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\'/g, '&#39;')

test('every email has a designed HTML version next to its text, in every language: the same words, one button for its link, nothing that loads from elsewhere', () => {
  const link = 'https://lantern.example/k/abc'
  const p = { name: 'Sam', owner: 'Olive', date: '11 December 2026', days: 30, link, contact: 'Pat' }
  for (const lang of LANGS) for (const kind of KINDS) {
    const m = email(kind, lang, p)
    const where = `${lang} ${kind}`
    assert.match(m.html, /^<!doctype html>/, where)
    assert.ok(m.html.includes(`<h1 `) && m.html.includes(esc(m.subject)), `${where}: the subject is the headline`)
    assert.ok(m.html.includes(esc(m.text.split('\n\n')[0])), `${where}: the greeting`)
    // every paragraph of the text is in the page (the invitation shows its middle paragraph as three steps instead, in the same words' place)
    if (kind !== 'invite') for (const para of m.text.split('\n\n').slice(1)) if (para !== link) assert.ok(m.html.includes(esc(para).replace(/\n/g, '<br>').split(esc(link)).join(`<a href="${link}"`).split('<a href')[0]), `${where}: ${para.slice(0, 30)}`)
    // the link is only ever an href, and only the owner's own link: no other address, no images, scripts, styles from elsewhere
    const hrefs = [...m.html.matchAll(/href="([^"]*)"/g)].map((x) => x[1])
    for (const h of hrefs) assert.equal(h, link, where)
    assert.equal(hrefs.length > 0, m.text.includes(link), `${where}: a link in the text is a link in the page`)
    assert.doesNotMatch(m.html.replace(link, ''), /https?:\/\/|<script|<img|<iframe|<link|<style|@import|url\(|\son\w+=/i, where)
    if (m.text.includes(link)) assert.ok(/<a href="[^"]*" style="display:inline-block;padding:14px 28px/.test(m.html) || kind === 'invite', `${where}: the link is a button`)
    assert.ok(m.html.length < 20_000, `${where}: small enough for any client (${m.html.length})`)
  }
})

test('the invitation shows what happens as three steps, in the reader\'s language', () => {
  for (const lang of LANGS) {
    const m = email('invite', lang, { name: 'Sam', owner: 'Olive', link: 'https://lantern.example/k/abc' })
    assert.equal((m.html.match(/border-radius:14px;background:#f5a623/g) || []).length, 3, lang)
  }
})

test('what is not ours is escaped in the HTML, and a link that is not http(s) is no link', () => {
  const nasty = '<script>alert(1)</script> "x" & \'y\''
  const m = email('due', 'en', { name: nasty, days: '<b>3</b>', date: '"><img src=x onerror=alert(1)>', link: 'javascript:alert(1)' })
  // shown as text, never as markup or a link
  assert.doesNotMatch(m.html, /<script|<img|<b>|href=/i)
  assert.ok(m.html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'the date is escaped, not dropped')
  const ok = email('due', 'en', { name: 'Sam', days: 3, date: 'D', link: 'https://lantern.example/app"onclick="x' })
  assert.doesNotMatch(ok.html, /onclick="|href=|<a /)
  assert.ok(ok.html.includes('onclick=&quot;x'), 'shown as text')
})
