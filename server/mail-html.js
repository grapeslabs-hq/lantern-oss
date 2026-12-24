// How Lantern's emails look: a lantern hanging above a village at night, its headline in the dark under it, and the
// message on warm paper. The words come from email() (server/mail.js), which writes the same ones as plain text: nothing
// here is a sentence. The document, the button and how pictures travel with a message are server/mail-frame.js.
//
// Email clients are not browsers: tables and inline styles, and nothing is loaded from anywhere (the pictures are inside
// the message), so an email never tells anyone that it was opened. Every value goes through escapeHtml and every link
// through safeLink: names are other people's words.
import { fileURLToPath } from 'node:url'
import { button, createMailImages, escapeHtml, mailDocument, safeLink } from './mail-frame.js'

const NIGHT = '#14122b'
const PAPER = '#fbf7f0'
const INK = '#221d33'
const MUTED = '#625b73'
const FLAME = '#f6a43a'
const LINE = '#e4dccd'
const MOON = '#f7f0e3'
const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
const SERIF = "'Iowan Old Style', 'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, serif"

/** The pictures, each drawn from the SVG file next to it. */
export const mailImages = createMailImages(fileURLToPath(new URL('./mail-images', import.meta.url)))

/**
 * The picture of an email, and the colour it ends in, on which the headline stands. `lit`: closed and well, or a check-in is
 * due. `low`: it will open soon. `open`: it is open. `card`: the key card of someone who was chosen. A `look` that is not
 * here (`plain`: a notice about a change) has only the night bar with Lantern's name.
 */
const SCENES = { lit: '#0e0c20', low: '#0e0c20', open: '#1d1a3b', card: NIGHT }

// Phones: smaller headlines, and the night touches the edges of the screen.
const PHONE = '.night{border-radius:0!important}.title{font-size:31px!important}.head{font-size:29px!important}'
  + '.date{font-size:15px!important}.ui-wide a{text-wrap:balance}.alarm{padding:22px 20px!important}.act{padding:18px 0 0!important}'

const table = (rows, { width = '100%', style = '' } = {}) => `<table role="presentation"${width ? ` width="${width}"` : ''} cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;${style}">${rows}</table>`
const type = ({ font = SANS, size, line, weight = 400, color = INK }) => `font-family:${font};font-size:${size}px;line-height:${line};font-weight:${weight};color:${color};`
const p = (html, { size = 17, line = 1.6, top = 0, center = false, ...look } = {}) => `<p style="margin:${top}px 0 0;${type({ size, line, ...look })}${center ? 'text-align:center;text-wrap:balance;' : 'text-wrap:pretty;'}">${html}</p>`
const h2 = (text, size) => `<h2 style="margin:0;${type({ font: SERIF, size, line: 1.25, weight: 600 })}">${escapeHtml(text)}</h2>`
/** What follows the message, under a thin line. */
const under = (html) => table(`<tr><td style="padding:26px 0 0;border-top:1px solid ${LINE};">${html}</td></tr>`, { style: 'margin:32px 0 0;' })

/** Numbered steps, each number in a round night-blue badge. */
function stepList(items) {
  const badge = (n) => table(`<tr><td width="34" height="34" align="center" valign="middle" bgcolor="${NIGHT}" style="width:34px;height:34px;border-radius:17px;${type({ font: SERIF, size: 18, line: '34px', weight: 600, color: '#ffc861' })}">${n}</td></tr>`, { width: '' })
  return table(items.map((text, i) => `<tr><td width="50" valign="top" style="width:50px;padding:${i ? 14 : 22}px 0 0;">${badge(i + 1)}</td>`
    + `<td valign="top" style="padding:${i ? 18 : 26}px 0 0;">${p(escapeHtml(text), { size: 16 })}</td></tr>`).join(''))
}

/** The days that matter, on one line: what was (grey), today (the colour of the flame) and what comes next (a ring). */
function timeline(points) {
  const width = `${Math.floor(100 / points.length)}%`
  const dot = { past: 'background:#b9ad97;', now: `background:${FLAME};`, next: `background:${PAPER};border:3px solid #b4621a;box-sizing:border-box;` }
  const line = table(`<tr><td height="3" bgcolor="${LINE}" style="height:3px;font-size:0;line-height:0;">&nbsp;</td></tr>`)
  const marks = points.map(({ when }, i) => `<td width="${width}" valign="middle">${table(
    `<tr><td width="17" style="width:17px;"><div style="width:17px;height:17px;border-radius:9px;font-size:0;line-height:0;${dot[when]}">&nbsp;</div></td>`
    + `<td valign="middle" style="padding:0 5px;">${i < points.length - 1 ? line : ''}</td></tr>`)}</td>`)
  // Days and labels in rows of their own: where one day takes two lines, the labels still stand side by side.
  const days = points.map(({ date }) => `<td class="date" valign="top" style="padding:10px 6px 0 0;${type({ font: SERIF, size: 18, line: 1.25, weight: 600 })}">${escapeHtml(date)}</td>`)
  const labels = points.map(({ label }) => `<td valign="top" style="padding:2px 6px 0 0;${type({ size: 14, line: 1.4, color: MUTED })}">${escapeHtml(label)}</td>`)
  return under(table(`<tr>${marks.join('')}</tr><tr>${days.join('')}</tr><tr>${labels.join('')}</tr>`, { style: 'table-layout:fixed;' }))
}

/** "That wasn't me": what to do then, on a ground of its own. */
function alarmBox({ title, text, label, href }) {
  const secure = button({ label, href, background: '#a3192e', color: '#ffffff', font: SANS, size: 17, radius: 999, padding: '17px 26px' })
  return table(`<tr><td class="alarm" bgcolor="#f7dfe0" style="background:#f7dfe0;border-radius:14px;padding:24px;">${table(
    `<tr><td class="ui-stack" valign="middle">${h2(title, 21)}${p(escapeHtml(text), { size: 16, top: 4 })}</td>`
    + `<td class="ui-stack act" valign="middle" align="right" width="1%" style="padding:0 0 0 20px;white-space:nowrap;">${secure}</td></tr>`)}</td></tr>`, { style: 'margin:28px 0 0;' })
}

/** The night at the top: the picture with the headline under it, or, without a picture, a bar with Lantern's name. */
function night({ look, picture, title }) {
  const ground = SCENES[look]
  if (!ground) {
    const name = `<tr><td valign="middle">${mailImages.img('logo')}</td><td valign="middle" style="padding:0 0 0 12px;${type({ font: SERIF, size: 20, line: 1.2, weight: 600, color: MOON })}">Lantern</td></tr>`
    return `<tr><td class="night ui-pad" bgcolor="${NIGHT}" style="background:${NIGHT};border-radius:18px;padding:16px 44px;">${table(name, { width: '' })}</td></tr>`
  }
  const scene = mailImages.img(look, { alt: picture, fluid: true, className: 'night', style: 'border-radius:18px 18px 0 0;' })
  return `<tr><td class="night" bgcolor="${NIGHT}" style="background:${NIGHT};border-radius:18px 18px 0 0;">${scene}</td></tr>`
    + `<tr><td class="night ui-pad" align="center" bgcolor="${ground}" style="background:${ground};border-radius:0 0 18px 18px;padding:6px 44px 38px;text-align:center;">`
    + `<h1 class="title" style="margin:0;letter-spacing:-0.01em;overflow-wrap:anywhere;${type({ font: SERIF, size: 40, line: 1.14, weight: 600, color: MOON })}">${escapeHtml(title)}</h1></td></tr>`
}

/**
 * The page of one email, from the words email() wrote: `look` (above) with `picture` (what the drawing shows, for who does
 * not see it), `title`, `hello` (the greeting) and `paragraphs`; then only what the kind has: `steps`, `action` ({ label,
 * href, notes, quiet: an outlined button }), `points` (the timeline: { date, label, when }), `section` ({ title, text }),
 * `calm` (the last words), `alarm` ({ title, text, label, href }) and `more` ({ label, href }: a plain link).
 */
export function emailHtml({ language, subject, preheader, look, picture, title, hello, paragraphs, steps, action, points, section, calm, alarm, more }) {
  const plain = !SCENES[look]
  const press = action && button({
    label: action.label, href: action.href, font: SANS, radius: 999, align: 'center',
    ...(action.quiet ? { color: INK, size: 17, padding: '15px 32px', border: `2px solid ${INK}` } : { background: FLAME, color: NIGHT, size: 18, padding: '18px 36px' }),
  })
  const [first, ...rest] = paragraphs
  const message = [
    plain && `<h1 class="head" style="margin:0;letter-spacing:-0.01em;overflow-wrap:anywhere;${type({ font: SERIF, size: 36, line: 1.16, weight: 600 })}">${escapeHtml(title)}</h1>`,
    p(`${escapeHtml(hello)}<br>${escapeHtml(first)}`, { top: plain ? 16 : 0 }),
    ...rest.map((text) => p(escapeHtml(text), { top: 12 })),
    steps && stepList(steps),
    press && `<div style="padding:28px 0 0;">${press}</div>`,
    press && action.notes && p(action.notes.map(escapeHtml).join('<br>'), { size: 14, line: 1.5, top: 12, color: MUTED, center: true }),
    points && timeline(points),
    section && under(h2(section.title, 20) + p(escapeHtml(section.text), { size: 16, top: 8 })),
    calm && p(escapeHtml(calm), { font: SERIF, size: 20, line: 1.4, top: 30, center: true }),
    alarm && alarmBox(alarm),
    more && safeLink(more.href) && p(`<a href="${escapeHtml(safeLink(more.href))}" target="_blank" style="color:${INK};text-decoration:underline;">${escapeHtml(more.label)}</a>`, { size: 16, line: 1.5, top: 22 }),
  ].filter(Boolean).join('')
  return mailDocument({
    language, subject, preheader, background: PAPER, color: INK, phone: PHONE,
    card: { background: PAPER, padding: '24px 0 0', flush: true, rows: `${night({ look, picture, title })}<tr><td class="ui-pad" style="padding:36px 44px 8px;">${message}</td></tr>` },
    foot: { html: 'Lantern', color: MUTED, font: SANS, padding: '28px 44px 40px' },
  })
}
