// Lantern's buttons and links are readable in both themes: the colors are read from public/style.css.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8')
const rgb = (hex) => { const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) }
const luminance = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
/** The colors that the block starting with `start` sets. */
const colors = (start) => { const at = css.indexOf(start); assert.ok(at >= 0, start); return Object.fromEntries([...css.slice(at, css.indexOf('}', at)).matchAll(/--([a-z0-9-]+): (#[0-9a-f]{3,6})\b/gi)].map(([, name, hex]) => [name, rgb(hex)])) }
const themes = { light: colors(':root {'), dark: colors(':root[data-ui-theme="dark"] {') }

test('the text of a button and the text of a link are readable, light and dark', () => {
  const brighter = Number(css.match(/\.button:hover \{ filter: brightness\(([\d.]+)\); \}/)[1])
  const lit = (c) => c.map((v) => Math.min(255, v * brighter))
  for (const [theme, c] of Object.entries(themes)) {
    const pairs = {
      'a button': [c['accent-fg'], c.accent],
      'a button under the pointer': [lit(c['accent-fg']), lit(c.accent)],
      'a link on the page': [c.accent, c.paper],
      'a link on a card': [c.accent, c.card],
      'the sign-in card\'s text': [c.muted, c.card],
    }
    // (a card's accent words keep these values only while the text around them is not see-through)
    assert.match(css, /\n\.ui-card-text \{[^}]*opacity: 1;/)
    for (const [name, [text, behind]] of Object.entries(pairs)) assert.ok(contrast(text, behind) >= 4.5, `${theme}: ${name} ${contrast(text, behind).toFixed(2)}`)
  }
})
