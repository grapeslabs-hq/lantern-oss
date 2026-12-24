// The pages around the Lantern: error pages, titles and colour schemes, the User guide, and the words of the steps
// people are led through, in every language.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { start, signIn, OWNER, SAME_ORIGIN } from './helpers.js'
import { CODES } from '../server/i18n.js'

const HTML = { accept: 'text/html,application/xhtml+xml' }
const locale = (code) => JSON.parse(fs.readFileSync(new URL(`../locales/${code}.json`, import.meta.url), 'utf8'))

test('every script and stylesheet a page asks for is served, and no page loads anything from another site', async () => {
  const t = await start()
  try {
    const owner = await signIn(t, OWNER)
    const pages = { '/': await t.req('/'), '/signin': await t.req('/signin'), '/signup': await t.req('/signup'), '/forgot': await t.req('/forgot'), '/guide': await t.req('/guide'), '/app': await owner.get('/app'), '/account': await owner.get('/account'), '/checkin': await t.req('/checkin?v=1&t=x'), '/nope': await t.req('/nope', { headers: HTML }) }
    const seen = new Set()
    for (const [path, r] of Object.entries(pages)) {
      const html = await r.text()
      assert.match(html, /<title>[^<]+ · Lantern<\/title>/, path)
      assert.match(html, /<meta name="color-scheme" content="light dark">/, path)
      assert.match(html, /<meta name="robots" content="noindex/, path)
      for (const [, src] of html.matchAll(/<(?:script[^>]* src|link[^>]* href)="([^"]+)"/g)) {
        assert.ok(src.startsWith('/') && !src.startsWith('//'), `${path} loads ${src}`)
        seen.add(src)
      }
    }
    // and what those scripts import
    for (const src of seen) {
      const r = await t.req(src)
      assert.equal(r.status, 200, src)
      if (!src.endsWith('.js')) continue
      for (const [, spec] of (await r.text()).matchAll(/^\s*import [^'"]*['"](\.[^'"]+)['"]/gm)) {
        const next = new URL(spec, `http://x${src}`).pathname
        assert.equal((await t.req(next)).status, 200, `${src} imports ${spec}`)
      }
    }
  } finally { await t.close() }
})

test('an unknown address is a 404 page in the visitor\'s language with a way home; other clients get Problem Details', async () => {
  const t = await start()
  try {
    const r = await t.req('/no-such-page', { headers: HTML })
    assert.equal(r.status, 404)
    assert.match(await r.text(), /<h1 data-ui-error-title>Page not found<\/h1>/)
    const de = await (await t.req('/nichts', { headers: { ...HTML, cookie: 'ui_lang=de' } })).text()
    assert.match(de, /<h1 data-ui-error-title>Seite nicht gefunden<\/h1>/)
    assert.match(de, /<a href="\/de\/" data-ui-error-home>Zur Startseite<\/a>/)
    const plain = await t.req('/no-such-page')
    assert.equal(plain.headers.get('content-type'), 'application/problem+json')
    assert.deepEqual(await plain.json(), { type: 'about:blank', title: 'Not Found', status: 404 })
  } finally { await t.close() }
})

test('a server error says so and nothing about the error', async () => {
  const t = await start()
  try {
    t.db.countUsers = () => { throw new Error('secret detail') }
    const r = await t.req('/', { headers: HTML })
    assert.equal(r.status, 500)
    const html = await r.text()
    assert.match(html, /data-ui-error="500"/)
    assert.doesNotMatch(html, /secret detail/)
  } finally { await t.close() }
})

test('the User guide compiles in all ten languages and is served; /guide is a page for anyone', async () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/build-guide.mjs', import.meta.url))], { stdio: 'pipe' })
  const t = await start()
  try {
    for (const code of CODES) {
      const r = await t.req(`/guide/${code}.json`)
      assert.equal(r.status, 200, code)
      assert.match((await r.json()).title, /Lantern/, code)
    }
    assert.equal((await t.req('/guide/xx.json')).status, 404)
    const page = await (await t.req('/guide', { headers: { cookie: 'ui_lang=fr' } })).text()
    assert.match(page, /<html lang="fr"/)
    assert.match(page, /<ui-guide /)
  } finally { await t.close() }
})

test('API errors are Problem Details that keep Lantern\'s error and message (what public/app.js reads); the language save answers one with saved: false', async () => {
  const t = await start()
  try {
    const out = await t.req('/api/me', { headers: { accept: 'application/json' } })
    assert.equal(out.status, 401)
    assert.equal(out.headers.get('content-type'), 'application/problem+json')
    assert.equal(out.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await out.json(), { type: 'about:blank', title: 'Unauthorized', status: 401, detail: 'You are signed out. Please sign in again.', error: 'signed_out', message: 'You are signed out. Please sign in again.' })
    const owner = await signIn(t, OWNER)
    const missing = await owner.api('GET', '/api/nothing')
    assert.equal(missing.status, 404)
    assert.equal(missing.data.error, 'no_vault')
    assert.equal(missing.data.message, missing.data.detail)
    const lang = await t.req('/api/language', { method: 'POST', headers: { cookie: owner.cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'csrf=wrong&language=fr' })
    assert.equal(lang.status, 403)
    assert.equal(lang.headers.get('content-type'), 'application/problem+json')
    assert.deepEqual(await lang.json(), { type: 'about:blank', title: 'Forbidden', status: 403, saved: false })
  } finally { await t.close() }
})

test('a signed-in person with no Lantern yet is told who they are signed in as and can sign out to use another account', async () => {
  const src = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  // the first screen (public/app.js viewSetup) has the note and a POST /logout form carrying the CSRF token
  const setup = /function viewSetup\(\) \{[^]*?\n\}\n/.exec(src)[0]
  assert.match(setup, /t\('setup\.signed_in', \{ name: [^}]*email: [^}]*\}\)/)
  assert.match(setup, /method: 'post', action: '\/logout'/)
  assert.match(setup, /name: 'csrf', value: csrf/)
  assert.match(setup, /t\('setup\.switch_account'\)/)
  // the words exist in every language, with the placeholders the code passes
  for (const code of CODES) {
    const m = locale(code)
    assert.match(m['setup.signed_in'], /\{name\}/, code)
    assert.match(m['setup.signed_in'], /\{email\}/, code)
    assert.ok(m['setup.switch_account'], code)
  }
  // and the form works: the session ends
  const t = await start()
  try {
    const me = await signIn(t, OWNER)
    const out = await t.req('/logout', { method: 'POST', headers: { cookie: me.cookie, ...SAME_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: `csrf=${encodeURIComponent(me.csrf)}` })
    assert.equal(out.status, 303)
    assert.equal(out.headers.get('location'), '/')
    assert.equal((await t.req('/app', { headers: { cookie: me.cookie } })).status, 303)
  } finally { await t.close() }
})

test('creating a Lantern is four short steps: a welcome, the passphrase, the check-in rhythm and the two keys, in every language', () => {
  const src = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  const setup = /function viewSetup\(\) \{[^]*?\n\}\n/.exec(src)[0]
  const recovery = /function viewKeys\([^)]*\) \{[^]*?\n\}\n/.exec(src)[0]
  // the steps, in order, each with its progress header; the last one is the recovery code
  assert.match(src, /const SETUP_STEPS = 4\n/)
  for (const n of [1, 2, 3]) assert.match(setup, new RegExp(`stepHead\\(${n}\\)`), `step ${n}`)
  assert.match(recovery, /stepHead\(SETUP_STEPS\)/)
  // the passphrase is shown once more beside the recovery code, each with what it is for, where to keep them and whom they
  // are for, and that the code is shown once
  assert.match(recovery, /t\('setup\.pass\.label'\), pass,/)
  for (const k of ['keys.pass', 'keys.code', 'keys.where', 'recovery.once']) assert.match(recovery, new RegExp(`t\\('${k.replaceAll('.', '\\.')}'\\)`), k)
  // the welcome names the person (first name only, never an email address), shows what a Lantern holds and a way to begin
  assert.match(setup, /includes\('@'\)/)
  assert.match(setup, /CATEGORIES\.map/)
  assert.match(setup, /t\('setup\.begin'\)/)
  // nothing is sent to the server before the last step: the keys are made here, the passphrase is forgotten after
  assert.doesNotMatch(setup, /api\(/)
  assert.match(setup, /draft\.pass = draft\.words = draft\.chosen = ''/)
  // the rhythm shows what each period means with the real defaults
  assert.match(setup, /S\.me\.defaults\.grace/)
  assert.match(setup, /S\.me\.defaults\.wait/)
  assert.match(setup, /S\.me\.choices\.checkin/)
  // the rhythm step says what a check-in is, why it is needed and who is involved, before it asks for a choice
  for (const k of ['setup.rhythm.lead', 'setup.rhythm.why.title', 'setup.rhythm.who.title', 'setup.rhythm.tradeoff']) assert.match(setup, new RegExp(`t\\('${k.replaceAll('.', '\\.')}'\\)`), k)
  assert.doesNotMatch(setup, /class: 'sr-only' \}, t\('setup\.rhythm\.label/, 'the question above the choices is visible')
  // fields a phone fills well: 16 px comes from the stylesheet, the keyboard hints from here
  assert.match(setup, /autocomplete: 'name'/)
  // no inline handlers or styles: the page's policy allows scripts and styles from the app only
  assert.doesNotMatch(setup, /style: |\bonclick="|innerHTML/)
  const keys = [...new Set([...setup.matchAll(/t\('(setup\.[a-z_.]+)'/g)].map((m) => m[1]))]
  assert.ok(keys.length > 25, `the steps use ${keys.length} setup texts`)
  for (const code of CODES) {
    const m = locale(code)
    for (const k of keys) assert.ok(m[k], `${code} has ${k}`)
    assert.match(m['setup.step'], /\{n\}[^]*\{total\}/, code)
    assert.match(m['setup.welcome.title'], /\{name\}/, code)
  }
})

test('a passphrase is suggested, or written once and visible, wherever one is chosen; unlocking can show what is typed', async () => {
  const src = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  const choose = /async function choosePassphrase\([^]*?\n\}\n/.exec(src)[0]
  // creating a Lantern and changing the passphrase use the same choice
  assert.equal((src.match(/await choosePassphrase\(/g) || []).length, 2)
  // one field, shown as text, and never corrected, capitalised or sent to a spelling service
  assert.equal((choose.match(/passInput\(/g) || []).length, 1)
  assert.match(choose, /type: 'text', autocomplete: 'new-password'/)
  assert.match(src, /const passInput = [^\n]*autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false'/)
  // no words to suggest from (the list did not load): people write their own
  assert.match(choose, /if \(!list\.length\) draft\.own = true/)
  // a new passphrase from Settings is not shown again: suggested words are confirmed as kept
  // and one's own, if it was hidden while typing, is shown before it is saved
  const change = /async function viewNewPassphrase\([^]*?\n\}\n/.exec(src)[0]
  assert.match(change, /suggested && !kept\.checked/)
  assert.match(change, /reread: true/)
  assert.match(choose, /reread && reveal\(\)/)
  // the list has a time limit, without what Safari 15 lacks: there the setup would be an empty page
  assert.doesNotMatch(src, /AbortSignal\.timeout\(/)
  // other words, another Copy: "Copied" was about the words before
  assert.match(choose, /copy\.replaceWith\(fresh\)/)
  const unlock = /function viewUnlock\([^]*?\n\}\n/.exec(src)[0]
  // hidden, but for Hindi: macOS lets only Latin keyboards write in a hidden field
  assert.match(unlock, /passInput\(\{ type: lang === 'hi' \? 'text' : 'password', autocomplete: 'current-password'/)
  assert.match(unlock, /showToggle\(input\)/)
  // while it opens, the form's own button says so, not the Show beside the field
  assert.match(unlock, /const button = form\.querySelector\('\.button\.big'\)/)
  const keys = [...new Set([...src.matchAll(/t\('((?:keys|newpass|setup\.(?:words|own|pass|meter))\.[a-z_.]+)'/g)].map((m) => m[1]))]
  assert.ok(keys.length > 20, `${keys.length} texts`)
  for (const code of CODES) {
    const m = locale(code)
    for (const k of keys) assert.ok(m[k], `${code} has ${k}`)
    // what the unlock screen says names the button as it is labelled
    assert.ok(m['unlock.pass.wrong'].includes(m['setup.pass.show']), code)
  }
})

test('the page loads the words of its own language', async () => {
  const app = await start()
  try {
    for (const code of CODES) {
      const r = await app.req(`/words/${code}.txt`)
      assert.equal(r.status, 200, code)
      assert.match(r.headers.get('content-type'), /^text\/plain; charset=utf-8$/)
      assert.equal(await r.text(), fs.readFileSync(new URL(`../public/words/${code}.txt`, import.meta.url), 'utf8'))
    }
    assert.equal((await app.req('/words/xx.txt')).status, 404)
  } finally { await app.close() }
})

test('key cards are explained: on the People page, on the card screen and on the printed card, in every language', () => {
  const src = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  const people = /function keycardHelp\(open\) \{[^]*?\n\}\n/.exec(src)[0]
  assert.match(/function viewPeople\(\) \{[^]*?\n\}\n/.exec(src)[0], /keycardHelp\(list\.length === 0\)/, 'open until the first person is added')
  assert.match(/function viewStart\(step\) \{[^]*?\n\}\n/.exec(src)[0], /keycardHelp\(list\.length === 0\)/, 'and in the setup guide')
  const card = /async function viewCard\(id\) \{[^]*?\n\}\n/.exec(src)[0]
  // the People page explains what a key card is, and the explanation is open until the first person is added
  assert.match(people, /class: 'why keycard-help', open/)
  for (const k of ['people.keycard.summary', 'people.keycard.what.title', 'people.keycard.now.title', 'people.keycard.later.title', 'people.keycard.recovery']) assert.match(people, new RegExp(`t\\('${k.replaceAll('.', '\\.')}'\\)`), k)
  // the card screen answers "can they open it now?" and says it is not the recovery code; the printed card tells its holder what to do and when
  for (const k of ['card.what.title', 'card.now.text', 'card.later.title', 'card.notrecovery', 'card.steps_title', 'card.instructions']) assert.match(card, new RegExp(`t\\('${k.replaceAll('.', '\\.')}'`), k)
  assert.match(card, /class: 'how no-print'/)
  for (const code of CODES) {
    const m = locale(code)
    for (const k of ['card.what.text', 'card.now.title', 'card.now.text', 'card.later.text', 'card.lead']) assert.match(m[k], /\{name\}/, `${code} ${k}`)
    assert.match(m['card.instructions'], /\{owner\}/, code)
    assert.doesNotMatch(m['people.notify'], /\{/, code)
  }
})

test('after creating a Lantern the setup guide leads on: sections, people, review, each reachable at any time, with a way back from entries and key cards', () => {
  const src = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
  assert.match(src, /say\(t\('setup\.done'\)\)\n\s+go\('#\/start'\)/, 'creating a Lantern lands in the guide, not on an empty overview')
  assert.match(src, /const START_STEPS = \['sections', 'people', 'review'\]/)
  const start = /function viewStart\(step\) \{[^]*?\n\}\n/.exec(src)[0]
  // every step is a link in the stepper (any can be visited at any time), and Finish later leaves it
  assert.match(start, /href: i \? `#\/start\/\$\{START_STEPS\[i\]\}` : '#\/start'/)
  assert.match(start, /t\('start\.later'\)/)
  // entries and key cards go back to where they were opened from, and nowhere else
  assert.match(src, /let returnTo = null/)
  assert.match(src, /if \(!\['new', 'entry', 'person', 'card', 'start'\]\.includes\(name\)\) returnTo = null/)
  assert.equal((src.match(/go\(backTo\(\)\)/g) || []).length >= 2, true, 'save and delete')
  assert.match(src, /returnTo \? t\('card\.back_setup'\) : t\('card\.done'\)/)
  // the review warns about what is missing and links to fix it
  const review = /function reviewPanels\(\) \{[^]*?\n\}\n/.exec(src)[0]
  for (const k of ['start.review.warn.entries', 'start.review.warn.people', 'start.review.warn.unshared']) assert.match(review, new RegExp(`t\\('${k.replaceAll('.', '\\.')}'\\)`), k)
  // the overview shows three numbers and the next step; locked, the same numbers (what the server knows) are the page
  const lockedView = /function viewUnlock\([^)]*\) \{[^]*?\n\}\n/.exec(src)[0]
  assert.match(lockedView, /tiles\(true\)/)
  assert.match(lockedView, /nav\('home', \{ locked: true \}\)/)
  assert.match(/function viewHome\(\) \{[^]*?\n\}\n/.exec(src)[0], /tiles\(false\)[^]*nextStep|nextStep\(\)[^]*tiles\(false\)/)
  // what the locked page shows needs no key: counts, names and dates only, never an entry's title or text
  const tilesFn = /function tiles\(locked\) \{[^]*?\n\}\n/.exec(src)[0]
  assert.doesNotMatch(tilesFn, /S\.open|content\./)
  for (const code of CODES) {
    const m = locale(code)
    assert.match(m['home.tile.checkin.note'], /\{days\}/, code)
    for (const k of ['start.s1', 'start.s2', 'start.s3', 'start.finish', 'card.back_setup', 'unlock.sealed']) assert.ok(m[k], `${code} ${k}`)
  }
})
