// The frame of the HTML emails: the document around them, the button, and pictures sent inside the message. How an email
// looks (colours, type, drawings, words) is server/mail-html.js; what is here is only what every email client forces.
//
// Email clients are not browsers. So: tables for layout, inline styles for everything that matters, a <style> block
// only for phones (a client that drops it still shows a readable email), no scripts, no web fonts, and no picture
// loaded from a server: it would be blocked, or it would tell someone the email was opened. Pictures travel with the
// message (`cid:`), as PNG, because Gmail and Outlook show no SVG.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** Text for HTML, attributes included. Everything that is not markup of ours goes through it. */
export const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/**
 * The address when it is a plain http(s) one, else ''. An email never links to anything else. An apostrophe, which the
 * address of a page may hold (/wiki/Murphy's_law), is written as %27.
 */
export const safeLink = (href) => {
  const url = String(href ?? '').replace(/'/g, '%27')
  return /^https?:\/\/[^\s"<>\\]+$/i.test(url) ? url : ''
}

// A font list for a style attribute: "Avenir Next" in double quotes would end the attribute.
const fonts = (font) => String(font ?? '').replace(/"/g, "'")

/**
 * A button, or '' when the address is not a safe one (the text part still holds the link). The cell has the colour and
 * the link the padding, so that all of it can be pressed; Outlook, which ignores the padding of a link, takes the cell's.
 * On a phone it is as wide as the text (`wide: false` keeps it as it is). Never align="left" on the table: it would
 * float, and what follows would move up next to it.
 */
export function button({ label, href, background, color, font, size = 17, radius = 12, padding = '17px 30px', border = '', align = 'left', wide = true }) {
  const url = safeLink(href)
  if (!url) return ''
  const line = border ? `border:${border};` : ''
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"${align === 'center' ? ' align="center"' : ''}${wide ? ' class="ui-wide"' : ''} style="border-collapse:separate;">`
    + `<tr><td align="center"${background ? ` bgcolor="${background}"` : ''} style="${line}border-radius:${radius}px;mso-padding-alt:${padding};">`
    + `<a href="${escapeHtml(url)}" target="_blank" style="display:block;padding:${padding};font-family:${fonts(font)};font-size:${size}px;line-height:1.25;font-weight:700;color:${color};text-decoration:none;text-align:center;border-radius:${radius}px;">${escapeHtml(label)}</a>`
    + '</td></tr></table>'
}

// After the preview text, blanks that cannot be seen: without them the inbox fills its line with the start of the email.
const BLANKS = '&#847;&zwnj;&nbsp;'.repeat(60)

// What phones get. `ui-pad`: the sides of a block; `ui-wide`: full width; `ui-stack`: a column that goes under the one
// before; `ui-flush`: no round corners and no margin around the card; `ui-hide`: not shown.
const PHONE = '.ui-pad{padding-left:24px!important;padding-right:24px!important}'
  + '.ui-wide{width:100%!important}'
  + '.ui-stack{display:block!important;width:100%!important;box-sizing:border-box!important}'
  + '.ui-flush{border-radius:0!important;padding-left:0!important;padding-right:0!important;padding-top:0!important}'
  + '.ui-hide{display:none!important}'

/**
 * The whole document. `language`, `subject` and `preheader` are escaped; everything else goes in as it is, so nothing a
 * person typed may be in it without escapeHtml.
 * - `language`, `subject`, `preheader`: the language of the text, the title, and the line the inbox shows after the subject.
 * - `background`: the page around the message; `color`: its text.
 * - `card`: the message, `{ rows, background, radius, padding }`: `rows` is a string of `<tr>` elements, `padding` the
 *   space around the card. With `flush: true` it touches the edges of a phone's screen.
 * - `foot`: what follows it, `{ html, color, font, padding, background, align }`: `html` is the app's own last words
 *   (a signature, or why this email came).
 * - `width`: of the message, in pixels; `phone`: more CSS for screens narrower than that.
 */
export function mailDocument({ language = 'en', subject, preheader = '', background = '#ffffff', color = '#1f1f1f', card, foot, phone = '', width = 600 }) {
  const flush = card.flush ? ' class="ui-flush"' : ''
  const radius = card.radius ? `border-radius:${card.radius}px;overflow:hidden;` : ''
  return '<!doctype html>'
    + `<html lang="${escapeHtml(language)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + '<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">'
    + '<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">'
    + `<title>${escapeHtml(subject)}</title>`
    + '<!--[if mso]><style>table{border-collapse:collapse}td,a,p,h1,h2{font-family:Arial,sans-serif!important}</style><![endif]-->'
    + `<style>:root{color-scheme:light}a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}h1,h2{text-wrap:balance}@media (max-width:${width - 1}px){${PHONE}${phone}}</style></head>`
    + `<body style="margin:0;padding:0;width:100%;background:${background};color:${color};-webkit-text-size-adjust:100%;text-size-adjust:100%;">`
    + `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${background};mso-hide:all;">${escapeHtml(preheader)}${BLANKS}</div>`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${background}" style="background:${background};"><tr><td align="center"${flush} style="padding:${card.padding || '0'};">`
    + `<!--[if mso]><table role="presentation" width="${width}" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"${flush} style="width:100%;max-width:${width}px;margin:0 auto;border-collapse:separate;${radius}background:${card.background || '#ffffff'};">${card.rows}</table>`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:${width}px;margin:0 auto;"><tr>`
    + `<td class="ui-pad" align="${foot.align || 'left'}"${foot.background ? ` bgcolor="${foot.background}"` : ''} style="padding:${foot.padding || '28px 40px 40px'};font-family:${fonts(foot.font)};font-size:13px;line-height:1.5;color:${foot.color};text-align:${foot.align || 'left'};">`
    + `${foot.html || ''}</td></tr></table>`
    + '<!--[if mso]></td></tr></table><![endif]-->'
    + '</td></tr></table></body></html>'
}

/** The width and height in a PNG's header, or null when the file is not a PNG. */
function pngSize(file) {
  if (file.length < 24 || file.readUInt32BE(0) !== 0x89504e47 || file.toString('latin1', 12, 16) !== 'IHDR') return null
  return { width: file.readUInt32BE(16), height: file.readUInt32BE(20) }
}

/**
 * The pictures of the emails: every `<name>.png` in `dir`, read once at start. They are drawn at twice their size (from
 * the SVG next to each), so a picture shows at half its pixels.
 */
export function createMailImages(dir) {
  const images = new Map()
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.png')).sort()) {
    const name = file.slice(0, -4)
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`mail image ${file}: the name may hold only a-z, 0-9 and -`)
    const bytes = readFileSync(join(dir, file))
    const size = pngSize(bytes)
    if (!size) throw new Error(`mail image ${file} is not a PNG`)
    images.set(name, { width: Math.round(size.width / 2), height: Math.round(size.height / 2), content: bytes.toString('base64') })
  }
  const used = (html) => [...new Set([...String(html ?? '').matchAll(/src="cid:([a-z0-9-]+)"/g)].map((m) => m[1]))].filter((n) => images.has(n))
  return {
    names: [...images.keys()],
    /**
     * The `<img>` of a picture. `alt` is what people read when pictures are off: '' only for one that says nothing.
     * `fluid`: as wide as its cell (a band across the message); else `width` pixels, by default its own size.
     */
    img(name, { alt = '', width, fluid = false, style = '', className = '' } = {}) {
      const image = images.get(name)
      if (!image) throw new Error(`no mail image '${name}'`)
      const w = width || image.width
      const h = Math.round((image.height * w) / image.width)
      const size = fluid ? 'width:100%;height:auto;' : `width:${w}px;height:${h}px;`
      return `<img src="cid:${name}" width="${w}"${fluid ? '' : ` height="${h}"`} alt="${escapeHtml(alt)}"${className ? ` class="${className}"` : ''} style="display:block;border:0;outline:none;text-decoration:none;${size}${style}">`
    },
    /** The attachments of a message (nodemailer's form): the pictures `html` shows, and no other. */
    attachments(html) {
      return used(html).map((name) => ({ filename: `${name}.png`, contentType: 'image/png', cid: name, content: images.get(name).content, encoding: 'base64', contentDisposition: 'inline' }))
    },
    /** `html` with its pictures inside, to look at in a browser (a preview, a test); never what is sent. */
    preview(html) {
      return used(html).reduce((out, name) => out.replaceAll(`src="cid:${name}"`, `src="data:image/png;base64,${images.get(name).content}"`), String(html))
    },
  }
}
