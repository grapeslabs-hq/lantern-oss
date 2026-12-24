// The HTML version of each email Lantern sends (server/mail.js adds it next to the plain text, so a client that shows
// only text still gets every word). Built from the same translated paragraphs: nothing here is a sentence of its own
// except the few labels (`mail.btn.*`, `mail.fact.*`, `mail.invite.steps`), which are in every language.
//
// Email clients are not browsers: tables for layout, inline styles only, no scripts, no web fonts, no remote images
// (no tracking, nothing to block, and an email never loads anything from anywhere). Every value that is not a
// translation of ours (the names, the link) is escaped, and the link must be https or http.

const INK = '#1b1738'
const PAPER = '#f4efe6'
const GOLD = '#f5a623'
const TONES = {
  gold: { accent: GOLD, soft: '#fdf1d9', text: '#8a5a00' },
  amber: { accent: GOLD, soft: '#fdf1d9', text: '#8a5a00' },
  red: { accent: '#c93a3a', soft: '#fbe6e6', text: '#9b2222', onAccent: '#ffffff' },
  green: { accent: '#2e9e6b', soft: '#e1f4ea', text: '#1d6a47' },
  blue: { accent: '#4a7bd8', soft: '#e5edfb', text: '#2c52a0' },
}

/**
 * How each kind looks: its icon and colour, the label of its fact card (a date, when its subject does not already hold it:
 * `by` = check in by, `opens` = when it opens, `when` = when it happened) and of its button (when its text holds the link).
 */
export const LOOKS = {
  due: { icon: '🔔', tone: 'amber', fact: 'by', button: 'checkin' },
  reminder: { icon: '⏰', tone: 'amber', fact: 'by', button: 'checkin' },
  waiting_silence: { icon: '⏳', tone: 'amber', button: 'keep' },
  waiting_request: { icon: '⏳', tone: 'amber', button: 'keep' },
  waiting_reminder: { icon: '⏳', tone: 'amber', button: 'keep' },
  opened: { icon: '🔓', tone: 'red', button: 'open' },
  deleted: { icon: '🗑️', tone: 'red', fact: 'when' },
  person_removed: { icon: '🛡️', tone: 'red', fact: 'when', button: 'open' },
  card_replaced: { icon: '🛡️', tone: 'red', fact: 'when', button: 'open' },
  opens_sooner: { icon: '🛡️', tone: 'red', fact: 'when', button: 'open' },
  keys_changed: { icon: '🛡️', tone: 'red', fact: 'when', button: 'open' },
  invite: { icon: '🏮', tone: 'gold', button: 'about', steps: true },
  open: { icon: '🏮', tone: 'gold', button: 'read' },
  request_received: { icon: '✉️', tone: 'blue', fact: 'opens' },
  request_declined: { icon: '✅', tone: 'green' },
  verify: { icon: '✉️', tone: 'gold', button: 'verify' },
  reset: { icon: '🔑', tone: 'amber', button: 'reset' },
  exists: { icon: '🔑', tone: 'amber', button: 'signin' },
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
const SERIF = "Georgia, 'Times New Roman', serif"

/** A link that is safe to put in an href: https or http only, nothing that could close the attribute. */
const safeLink = (l) => (/^https?:\/\/[^\s"'<>]+$/i.test(String(l ?? '')) ? String(l) : '')

/** One paragraph: escaped, with the link (when it appears in the sentence) made clickable and line breaks kept. */
function paragraph(text, link) {
  let html = esc(text).replace(/\n/g, '<br>')
  if (link) html = html.split(esc(link)).join(`<a href="${esc(link)}" style="color:#8a5a00;word-break:break-all;">${esc(link)}</a>`)
  return `<p style="margin:0 0 16px;font:16px/1.6 ${FONT};color:#2d2a45;">${html}</p>`
}

function button(label, href, tone) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;"><tr>`
    + `<td align="center" bgcolor="${tone.accent}" style="border-radius:999px;">`
    + `<a href="${esc(href)}" style="display:inline-block;padding:14px 28px;font:600 16px/1.2 ${FONT};color:${tone.onAccent || INK};text-decoration:none;border-radius:999px;">${esc(label)}</a>`
    + `</td></tr></table>`
}

function factCard(label, value, tone) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;"><tr>`
    + `<td bgcolor="${tone.soft}" style="border-radius:12px;border-left:4px solid ${tone.accent};padding:14px 18px;">`
    + `<div style="font:600 12px/1.2 ${FONT};letter-spacing:.06em;text-transform:uppercase;color:${tone.text};">${esc(label)}</div>`
    + `<div style="margin-top:6px;font:700 22px/1.25 ${SERIF};color:${INK};">${esc(value)}</div>`
    + `</td></tr></table>`
}

function steps(title, items, tone) {
  const rows = items.map((text, i) => `<tr>`
    + `<td width="40" valign="top" style="padding:0 0 12px;"><div style="width:28px;height:28px;border-radius:14px;background:${tone.accent};color:${INK};font:700 14px/28px ${FONT};text-align:center;">${i + 1}</div></td>`
    + `<td valign="top" style="padding:3px 0 12px;font:15px/1.5 ${FONT};color:#2d2a45;">${esc(text)}</td></tr>`).join('')
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;"><tr>`
    + `<td bgcolor="#faf7f1" style="border-radius:12px;border:1px solid #e8dfcd;padding:18px 18px 6px;">`
    + `<div style="margin:0 0 14px;font:700 17px/1.3 ${SERIF};color:${INK};">${esc(title)}</div>`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table></td></tr></table>`
}

/**
 * The HTML of one email. `t`: the translator of the email's language; `kind`; `subject` (the headline); `hello` (the
 * greeting); `paragraphs`: the translated body split at blank lines; `p`: name, owner, date, link.
 */
export function emailHtml({ t, kind, subject, hello, paragraphs, p }) {
  const look = LOOKS[kind] || { icon: '🏮', tone: 'gold' }
  // literal keys, so that the locale check sees them used
  const factLabel = { by: t('mail.fact.by'), opens: t('mail.fact.opens'), when: t('mail.fact.when') }
  const buttonLabel = { checkin: t('mail.btn.checkin'), keep: t('mail.btn.keep'), open: t('mail.btn.open'), read: t('mail.btn.read'), about: t('mail.btn.about'), verify: t('mail.btn.verify'), reset: t('mail.btn.reset'), signin: t('mail.btn.signin') }
  const tone = TONES[look.tone]
  const link = safeLink(p.link)
  const parts = []
  let body = paragraphs
  if (look.steps) {
    // the invitation: the first paragraph says who chose you; the rest is shown as three steps
    parts.push(paragraph(body[0], ''))
    parts.push(steps(t('mail.invite.steps_title'), [t('mail.invite.step1', { owner: p.owner }), t('mail.invite.step2'), t('mail.invite.step3')], tone))
    body = []
  }
  if (look.fact && p.date) parts.push(factCard(factLabel[look.fact], p.date, tone))
  for (const para of body) {
    if (link && para === link) { if (look.button) parts.push(button(buttonLabel[look.button], link, tone)); else parts.push(paragraph(para, link)) } else parts.push(paragraph(para, link))
  }
  if (look.steps && look.button && link) parts.push(button(buttonLabel[look.button], link, tone))
  const preheader = esc(paragraphs[0] || '').slice(0, 140)
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only"><title>${esc(subject)}</title></head>`
    + `<body style="margin:0;padding:0;background:${PAPER};">`
    + `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${preheader}</div>`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PAPER}"><tr><td align="center" style="padding:24px 12px 8px;">`
    + `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;border-radius:16px;overflow:hidden;background:#ffffff;box-shadow:0 2px 12px rgba(27,23,56,.12);">`
    // the brand band
    + `<tr><td bgcolor="${INK}" style="padding:18px 28px;"><span style="font:700 20px/1 ${SERIF};color:${GOLD};letter-spacing:.02em;">🏮&nbsp; Lantern</span></td></tr>`
    // the hero: the icon, in the colour of the kind, and the subject as the headline
    + `<tr><td align="center" bgcolor="${tone.soft}" style="padding:30px 28px 26px;border-bottom:3px solid ${tone.accent};">`
    + `<div style="width:64px;height:64px;margin:0 auto 14px;border-radius:32px;background:#ffffff;font:32px/64px ${FONT};text-align:center;box-shadow:0 2px 8px rgba(27,23,56,.15);">${look.icon}</div>`
    + `<h1 style="margin:0;font:700 26px/1.25 ${SERIF};color:${INK};">${esc(subject)}</h1></td></tr>`
    // the message
    + `<tr><td style="padding:28px 28px 12px;">${paragraph(hello, '')}${parts.join('')}</td></tr>`
    + `</table></td></tr></table></body></html>`
}
