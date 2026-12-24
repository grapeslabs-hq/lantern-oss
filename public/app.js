// Lantern in the browser: the owner's workspace (/app) and a trusted person's page (/k/<id>). Everything a Lantern holds
// is sealed and opened here (public/crypto.js); the server only ever receives sealed values. The master key lives in
// this page's memory while it is unlocked, and is forgotten when the page closes, on "Lock", or after a quiet while.
import { translator, langHeaders } from './ui/i18n.js'
import * as C from './crypto.js'
import { CATEGORIES } from './categories.js'
import { fileViews } from './entry-files.js'
import * as P from './passphrase.js'

const lang = document.documentElement.lang || 'en'
const loadLocale = (code) => fetch(`/locales/${code}.json`).then((r) => r.json())
const [own, en] = await Promise.all([loadLocale(lang), lang === 'en' ? null : loadLocale('en')])
const t = translator(lang, own, en || own)
const csrf = document.querySelector('meta[name="lantern-csrf"]')?.content || ''
const main = document.getElementById('app')
const mode = document.body.dataset.mode
const LOCK_AFTER_MS = 20 * 60e3

// ---- small helpers

/** An element: h('p', { class: 'x', onclick: fn }, 'text', child). Text is always set as text, never as HTML. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v)
    else if (k === 'class') el.className = v
    else if (k === 'value') el.value = v
    else if (k === 'checked') el.checked = !!v
    else el.setAttribute(k, v === true ? '' : String(v))
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue
    el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  }
  return el
}


const dayFmt = new Intl.DateTimeFormat(lang, { dateStyle: 'long' })
const timeFmt = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' })
const day = (ms) => dayFmt.format(ms)
const when = (ms) => timeFmt.format(ms)

class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code }
}

async function api(method, path, body) {
  let r
  try {
    r = await fetch(path, {
      method,
      headers: langHeaders({ ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'X-Lantern-CSRF': csrf } : {}) }),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError(0, 'offline', t('app.error.offline'))
  }
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new ApiError(r.status, data.error || 'error', data.message || t('app.error.generic'))
  return data
}

function setTitle(text) { document.title = `${text} · Lantern` }

const files = fileViews({ h, t, lang, api, keepAlive: () => keepAlive(), ApiError })

/** Shows the view `nodes` in <main>, with a notice above when there is one, and moves focus to its heading. */
let notice = null
let views = 0 // how many views were shown: what was waiting for something sees that another one came
function show(...nodes) {
  const parts = nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false)
  views++
  files.release() // the view goes: opened files are forgotten, uploads and downloads stop
  main.replaceChildren(...(notice ? [h('p', { class: `notice ${notice.kind}`, role: notice.kind === 'error' ? 'alert' : 'status' }, notice.text)] : []), ...parts)
  notice = null
  main.querySelector('h1')?.focus?.({ preventScroll: true })
  window.scrollTo(0, 0)
  if (S.master && S.data) fillSettings()
  syncFoot()
}
const say = (text, kind = 'ok') => { notice = { text, kind } }

/** A button that shows `busy` while `fn` runs, and the error it throws above the view. */
function action(label, fn, cls = 'button') {
  const b = h('button', { type: 'button', class: cls }, label)
  b.addEventListener('click', async () => {
    if (b.disabled) return
    b.disabled = true
    const old = b.textContent
    b.textContent = t('app.working')
    try { await fn() } catch (e) { report(e) } finally { b.disabled = false; b.textContent = old }
  })
  return b
}

function report(e) {
  if (e?.name === 'AbortError') return // cancelled by leaving the view or locking
  if (!(e instanceof ApiError)) console.error(e)
  if (e?.status === 401) { window.location.href = document.body.dataset.signin || '/app'; return }
  const text = e instanceof ApiError ? e.message : t('app.error.generic')
  const p = h('p', { class: 'notice error', role: 'alert' }, text)
  // in the Settings dialog while it is open, else above the view
  const host = settingsDialog()?.isOpen ? settingsDialog() : main
  host.querySelector(':scope > .notice')?.remove()
  host.prepend(p)
  p.scrollIntoView({ block: 'nearest' })
}

/** Enter in a form's field presses its first button (its save button), as people expect; never one of the files'. */
function submitWithFirstButton(ev) {
  ev.preventDefault()
  const b = [...ev.target.querySelectorAll('button:not(.chip):not(:disabled)')].find((x) => !x.closest('.files'))
  if (b && !b.closest('.confirm')) b.click()
}

/** A two-step button for what cannot be undone: the first press asks, the second does it. */
function confirmAction(label, confirmLabel, fn, cls = 'button danger') {
  const wrap = h('span', { class: 'confirm' })
  const first = h('button', { type: 'button', class: cls }, label)
  first.addEventListener('click', () => {
    wrap.replaceChildren(action(confirmLabel, fn, cls), h('button', { type: 'button', class: 'link', onclick: () => wrap.replaceChildren(first) }, t('app.cancel')))
  })
  wrap.append(first)
  return wrap
}

const field = (label, input, hint) => h('label', { class: 'field' }, h('span', { class: 'label' }, label), input, hint ? h('span', { class: 'hint' }, hint) : null)
const catName = (id) => t(`cat.${id}.name`)

// ======================================================================================================================
// The owner
// ======================================================================================================================

const S = {
  me: null, // /api/me
  data: null, // /api/vault: { vault, entries, contacts, events, mail }
  master: null, // Uint8Array while unlocked
  open: new Map(), // entry id -> { content: { category, title, text, files? }, ek }
  envelopes: new Map(), // contact id -> envelope key
}

let lockTimer = null
let returnTo = null // where Back and Save lead from an entry or a card while the setup guide is in use (#/start)
const backTo = () => returnTo || '#/'

function lock(reason) {
  files.release()
  closeSettings()
  S.master = null
  S.open.clear()
  S.envelopes.clear()
  clearTimeout(lockTimer)
  if (reason) say(reason)
  route()
}
function keepAlive() {
  if (!S.master) return
  clearTimeout(lockTimer)
  lockTimer = setTimeout(() => lock(t('app.locked_idle')), LOCK_AFTER_MS)
}
for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, keepAlive, { passive: true })

/** Takes a fresh copy of the Lantern from the server and opens what changed. */
async function apply(data) {
  S.data = data
  if (!S.master) return
  const ids = new Set()
  for (const e of data.entries) {
    ids.add(e.id)
    const known = S.open.get(e.id)
    if (known && known.updatedAt === e.updatedAt) continue
    const ek = await C.entryKeyFor(S.master, e.id, e.ownerKey)
    S.open.set(e.id, { content: await C.openEntry(ek, e.id, e.body), ek, updatedAt: e.updatedAt })
  }
  for (const id of [...S.open.keys()]) if (!ids.has(id)) S.open.delete(id)
  for (const c of data.contacts) if (!S.envelopes.has(c.id)) S.envelopes.set(c.id, await C.ownerEnvelope(S.master, c.id, c.ownerWrap))
  for (const id of [...S.envelopes.keys()]) if (!data.contacts.some((c) => c.id === id)) S.envelopes.delete(id)
}

/** The proof of the master key that the server asks for before what cannot be undone (public/crypto.js proofOf). */
const proof = () => C.proofOf(S.master)

async function unlocked(master) {
  S.master = master
  S.open.clear()
  S.envelopes.clear()
  await apply(S.data)
  keepAlive()
  // A Lantern made before proofs existed gets its proof now, the first time it is unlocked.
  if (!S.data.vault.proof) {
    try { await apply(await api('PUT', '/api/vault/proof', { proof: await proof() })) } catch (e) { console.error(e) }
  }
}

async function startOwner() {
  try {
    S.me = await api('GET', '/api/me')
    if (S.me.vault) S.data = await api('GET', '/api/vault')
  } catch (e) { return report(e) }
  window.addEventListener('hashchange', route)
  route()
}

function route() {
  if (!S.me) return
  if (!S.data) return viewSetup()
  if (!S.master) return viewUnlock()
  const [, name, id] = (location.hash || '#/').split('/')
  if (!['new', 'entry', 'person', 'card', 'start'].includes(name)) returnTo = null
  if (name === 'start') return viewStart(id)
  if (name === 'entry') return viewEntry(id)
  if (name === 'new') return viewEntry(null, id)
  if (name === 'people') return viewPeople()
  if (name === 'person') return viewPerson(id)
  if (name === 'card') return viewCard(id)
  if (name === 'settings') return viewSettings()
  if (name === 'activity') return viewActivity()
  return viewHome()
}
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash }

/**
 * The app's main navigation: Home, People, Activity, Lock, and Settings last: <ui-settings variant="nav" for="settings">
 * (public/ui/settings.js) opens the <ui-dialog id="settings"> the server put on the page (server/views.js shellPage), which
 * fillSettings keeps filled with Lantern's options. #/settings, typed, shows the same options as a page. No account
 * entry here: the account is only the name at the top right (server/views.js).
 */
function nav(current, { locked = false } = {}) {
  const item = ([hash, label, key, icon]) => h('a', {
    href: hash,
    class: current === key ? 'current' : null,
    'aria-current': current === key ? 'page' : null,
    'aria-disabled': locked && key !== 'home' ? 'true' : null,
    title: locked && key !== 'home' ? t('app.nav.locked') : null,
    // Locked: the other pages need the passphrase, so a tap on them goes to the passphrase field.
    onclick: locked ? (ev) => { ev.preventDefault(); document.getElementById('unlock-input')?.focus() } : null,
  }, h('span', { class: 'nav-icon', 'aria-hidden': 'true' }, icon), h('span', {}, label))
  if (!locked) fillSettings()
  return h('nav', { class: 'app-nav', 'aria-label': t('app.nav.label') },
    [['#/', t('app.nav.home'), 'home', '🏠'], ['#/people', t('app.nav.people'), 'people', '👥'], ['#/activity', t('app.nav.activity'), 'activity', '🕘']].map(item),
    locked ? null : h('button', { type: 'button', class: 'link lock', onclick: () => lock(t('app.locked')) }, h('span', { class: 'nav-icon', 'aria-hidden': 'true' }, '🔒'), h('span', {}, t('app.nav.lock'))))
}

// ---- held keys (shown to everyone signed in)
function heldList() {
  if (!S.me?.held?.length) return null
  const label = { closed: t('held.state.closed'), waiting: t('held.state.waiting'), open: t('held.state.open') }
  return h('section', { class: 'panel held' },
    h('h2', {}, t('app.held.title')),
    h('ul', { class: 'plain' }, S.me.held.map((x) => h('li', {}, h('a', { href: `/k/${x.id}` }, t('app.held.item', { owner: x.ownerName })), ' ', h('span', { class: `pill ${x.state}` }, label[x.state])))))
}

// ---- a passphrase: choosing one, and typing it

/** A field for a passphrase: shown as text, it must not be corrected, capitalised or sent to a spelling service. */
const passInput = (attrs) => h('input', { autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', ...attrs })

/** "Show" / "Hide" for a passphrase field. */
function showToggle(input) {
  const b = h('button', { type: 'button', class: 'linklike show-pass', 'aria-controls': input.id })
  const paint = () => { b.textContent = input.type === 'password' ? t('setup.pass.show') : t('setup.pass.hide') }
  b.addEventListener('click', () => { input.type = input.type === 'password' ? 'text' : 'password'; paint() })
  paint()
  return b
}

/** The words to suggest from, in the page's language; [] when they cannot be loaded (then people write their own). */
let words = null
function loadWords() {
  if (words) return words
  const stop = new AbortController() // not AbortSignal.timeout: Safari 15 has none
  const timer = setTimeout(() => stop.abort(), 4000)
  words = fetch(`/words/${lang}.txt`, { signal: stop.signal })
    .then((r) => (r.ok ? r.text() : '')).then(P.parseWords).catch((e) => { console.error(e); return [] })
    .then((list) => { clearTimeout(timer); if (!list.length) words = null; return list }) // the next time asks again
  return words
}

/**
 * Choosing a passphrase: words Lantern suggests, or one's own, which is typed once and stays visible. `draft` keeps the
 * choice while the person moves between steps: { pass, words, own }. `before` and `after` are what the step shows around it
 * (their fields keep what was typed), `use` the words of the button for the suggested ones, `check(suggested)` may refuse with
 * an ApiError, `done(passphrase)` gets the result. `reread`: one's own passphrase is not shown again later, so one that was
 * hidden while typing is shown before it is used. Returns the nodes to show.
 */
async function choosePassphrase({ draft, before = [], after = [], actions = [], kept = null, use, next, reread = false, check = () => {}, done }) {
  const list = await loadWords()
  if (!list.length) draft.own = true
  const lead = h('p', { class: 'lead' })
  const form = h('form', { class: 'stack', novalidate: true })
  let value = () => ''
  let refuse = () => {}
  let reveal = () => false
  const turn = (own) => { draft.own = own; paint(); form.querySelector(own ? '#new-pass' : '.words')?.focus() }

  function suggested() {
    draft.words ||= P.suggest(list)
    const text = h('output', { class: 'words', translate: 'no', tabindex: -1 }, draft.words)
    let copy = copyButton(() => draft.words, t('setup.words.copy'))
    const otherWords = () => {
      draft.words = P.suggest(list)
      text.textContent = draft.words
      const fresh = copyButton(() => draft.words, t('setup.words.copy')) // "Copied" was about the words before these
      copy.replaceWith(fresh)
      copy = fresh
      if (kept) kept.querySelector('input').checked = false // they kept the words before these
    }
    value = () => draft.words
    lead.textContent = t('setup.words.lead', { count: P.SUGGESTED_WORDS })
    return [
      h('div', { class: 'field' },
        h('span', { class: 'label' }, t('setup.pass.label')),
        h('div', { class: 'code-block' }, text,
          h('div', { class: 'actions' },
            h('button', { type: 'button', class: 'button ghost', onclick: otherWords }, t('setup.words.again')),
            copy)),
        h('span', { class: 'hint' }, t('setup.words.keep'))),
      kept,
      h('div', { class: 'actions' }, h('button', { class: 'button big' }, use),
        h('button', { type: 'button', class: 'linklike', onclick: () => turn(true) }, t('setup.words.own')), actions),
    ]
  }

  function ownWords() {
    const input = passInput({ id: 'new-pass', type: 'text', autocomplete: 'new-password', enterkeyhint: 'done', value: draft.pass, 'aria-describedby': 'meter-text' })
    const bars = h('span', { class: 'meter-bars', 'aria-hidden': 'true' }, Array.from({ length: P.MIN_WORDS }, () => h('span')))
    const meter = h('span', { id: 'meter-text', class: 'hint', 'aria-live': 'polite' })
    const update = () => {
      const j = P.judge(input.value)
      draft.pass = input.value
      bars.classList.toggle('full', j.ok)
      ;[...bars.children].forEach((bar, i) => bar.classList.toggle('on', i < j.words))
      meter.textContent = passText(j)
      meter.className = `hint${j.ok ? ' good' : ''}`
      input.removeAttribute('aria-invalid')
    }
    // what is missing, beside the field: a notice above the form would move it while the person types
    refuse = (j) => {
      meter.textContent = j.kind === 'short' ? passText(j) : t('setup.meter.empty', { words: P.MIN_WORDS })
      meter.className = 'hint bad'
      input.setAttribute('aria-invalid', 'true')
      input.focus()
    }
    const toggle = showToggle(input)
    reveal = () => {
      if (input.type === 'text') return false
      toggle.click()
      meter.textContent = t('newpass.check')
      meter.className = 'hint bad'
      input.focus()
      return true
    }
    input.addEventListener('input', update)
    update()
    value = () => input.value
    lead.textContent = t('setup.own.lead')
    return [
      h('div', { class: 'field' }, h('span', { class: 'label-row' }, h('label', { class: 'label', for: 'new-pass' }, t('setup.pass.label')), toggle), input, bars, meter),
      h('div', { class: 'actions' }, h('button', { class: 'button big' }, next),
        list.length ? h('button', { type: 'button', class: 'linklike', onclick: () => turn(false) }, t('setup.words.suggest')) : null, actions),
    ]
  }

  const paint = () => form.replaceChildren(...[before, draft.own ? ownWords() : suggested(), after].flat(Infinity).filter(Boolean))
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const button = form.querySelector('.button.big')
    if (button.disabled) return
    button.disabled = true
    main.querySelector(':scope > .notice.error')?.remove()
    try {
      check(!draft.own)
      const j = P.judge(value())
      if (draft.own && !j.ok) return refuse(j)
      if (draft.own && reread && reveal()) return
      await done(value())
    } catch (e) { report(e) } finally { button.disabled = false }
  })
  paint()
  return [lead, form]
}

/** What to say about a passphrase someone writes (P.judge). */
function passText({ kind, words: have }) {
  if (kind === 'manager') return t('setup.meter.manager')
  if (kind === 'words') return t('setup.meter.ok')
  if (kind === 'short') return t('setup.meter.longer')
  if (kind === 'count') return t('setup.meter.count', { have, words: P.MIN_WORDS })
  return t('setup.meter.empty', { words: P.MIN_WORDS })
}

// ---- creating a Lantern

const SETUP_STEPS = 4

/** "Step 2 of 4" and four dots: where the person is in creating their Lantern (the dots are only decoration). */
function stepHead(n) {
  return h('div', { class: 'setup-steps' },
    h('p', { class: 'step-label' }, t('setup.step', { n, total: SETUP_STEPS })),
    h('span', { class: 'step-dots', 'aria-hidden': 'true' }, Array.from({ length: SETUP_STEPS }, (_, i) => h('span', { class: i + 1 < n ? 'done' : i + 1 === n ? 'now' : '' }))))
}

/**
 * Creating a Lantern, in four short steps: a welcome that says what this is, the name and passphrase, the check-in rhythm
 * (with what it means, day by day), and the passphrase once more beside the recovery code, to write both down. Nothing is sent to the server until the last step: the keys are
 * made here from the passphrase, which never leaves this page.
 */
function viewSetup() {
  const user = S.me.user || {}
  const full = (user.fullName || user.name || '').trim()
  const draft = { name: full.includes('@') ? '' : full, pass: '', words: '', own: false, chosen: '', days: S.me.defaults.checkin }
  const first = draft.name.split(/\s+/)[0]

  // Say who is signed in, and let them sign out to use another account.
  const signedIn = () => h('p', { class: 'signed-in hint' },
    t('setup.signed_in', { name: user.name || '', email: user.email || '' }), ' ',
    h('form', { method: 'post', action: '/logout', class: 'inline' },
      h('input', { type: 'hidden', name: 'csrf', value: csrf }),
      h('button', { class: 'linklike' }, t('setup.switch_account'))))

  function welcome() {
    setTitle(t('setup.title'))
    loadWords() // the next step suggests a passphrase from them
    const how = [
      ['✍️', t('setup.how.write.title'), t('setup.how.write.text')],
      ['🤝', t('setup.how.people.title'), t('setup.how.people.text')],
      ['🔒', t('setup.how.closed.title'), t('setup.how.closed.text')],
    ]
    show(
      stepHead(1),
      h('section', { class: 'welcome' },
        h('img', { class: 'welcome-lantern', src: '/lantern.svg', alt: '', width: 72, height: 72 }),
        h('h1', { tabindex: -1 }, first ? t('setup.welcome.title', { name: first }) : t('setup.welcome.title_anon')),
        h('p', { class: 'lead' }, t('setup.welcome.lead')),
        h('p', { class: 'welcome-cta' }, h('button', { type: 'button', class: 'button big', onclick: (ev) => { ev.currentTarget.disabled = true; secure() } }, t('setup.begin'))),
        h('p', { class: 'hint' }, t('setup.welcome.time'))),
      h('ol', { class: 'how' }, how.map(([icon, title, text]) => h('li', {},
        h('span', { class: 'how-icon', 'aria-hidden': 'true' }, icon),
        h('div', {}, h('h2', {}, title), h('p', {}, text))))),
      h('div', { class: 'holds' },
        h('h2', {}, t('setup.holds.title')),
        h('ul', { class: 'cat-chips' }, CATEGORIES.map((c) => h('li', {}, h('span', { 'aria-hidden': 'true' }, c.icon), ' ', catName(c.id))))),
      h('p', { class: 'hint trust' }, '🔐 ', t('setup.welcome.trust')),
      signedIn(),
      heldList())
  }

  async function secure() {
    const at = views
    const name = h('input', { type: 'text', maxlength: 100, autocomplete: 'name', autocapitalize: 'words', enterkeyhint: 'next', value: draft.name, required: true })
    name.addEventListener('input', () => { draft.name = name.value.trim() })
    const choice = await choosePassphrase({
      draft,
      before: [field(t('setup.name.label'), name, t('setup.name.hint'))],
      after: [h('details', { class: 'why' }, h('summary', {}, t('setup.why.summary')), h('p', {}, t('setup.why.text')))],
      actions: [h('button', { type: 'button', class: 'button ghost', onclick: () => welcome() }, t('common.back'))],
      use: t('setup.words.use'),
      next: t('setup.next'),
      check: () => { if (!draft.name) throw new ApiError(400, 'name', t('api.name_required')) },
      done: (pass) => { draft.chosen = pass; rhythm() },
    })
    if (views !== at) return // another view came while the words were loading
    setTitle(t('setup.secure.title'))
    show(stepHead(2), h('h1', { tabindex: -1 }, t('setup.secure.title')), choice)
  }

  function rhythm() {
    setTitle(t('setup.rhythm.title'))
    const grace = S.me.defaults.grace
    const wait = S.me.defaults.wait
    const every = h('strong', { class: 'tl-value' })
    const paintEvery = () => { every.textContent = t('settings.every_days', { count: draft.days }) }
    const choices = S.me.choices.checkin.map((d) => {
      const input = h('input', { type: 'radio', name: 'rhythm', value: d, checked: d === draft.days })
      input.addEventListener('change', () => { draft.days = d; paintEvery() })
      return h('label', { class: 'choice' }, input, h('span', { class: 'choice-text' }, t('settings.every_days', { count: d })), d === S.me.defaults.checkin ? h('span', { class: 'pill ok' }, t('setup.rhythm.recommended')) : null)
    })
    paintEvery()
    const line = (cls, title, text, value) => h('li', { class: cls }, h('h3', {}, title, ' ', value), h('p', {}, text))
    const form = h('form', { class: 'stack', novalidate: true },
      h('fieldset', { class: 'choices' }, h('legend', {}, t('setup.rhythm.label')), choices, h('span', { class: 'hint' }, t('setup.rhythm.tradeoff'))),
      h('div', { class: 'panel' },
        h('h2', {}, t('setup.tl.title')),
        h('ol', { class: 'tl-list' },
          line('', t('setup.tl.check.title'), t('setup.tl.check.text'), every),
          line('', t('setup.tl.grace.title'), t('setup.tl.grace.text'), h('strong', { class: 'tl-value' }, t('settings.days', { count: grace }))),
          line('', t('setup.tl.wait.title'), t('setup.tl.wait.text'), h('strong', { class: 'tl-value' }, t('settings.days', { count: wait }))),
          line('tl-open', t('setup.tl.open.title'), t('setup.tl.open.text')))),
      h('p', { class: 'hint' }, t('setup.rhythm.hint')),
      h('p', { class: 'actions' },
        h('button', { class: 'button big' }, t('setup.create')),
        h('button', { type: 'button', class: 'button ghost', onclick: () => secure() }, t('common.back'))))
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault()
      const button = form.querySelector('button')
      button.disabled = true
      button.textContent = t('setup.sealing')
      try {
        const pass = draft.chosen
        const keys = await C.createVaultKeys(pass)
        const settings = { name: draft.name, checkinDays: draft.days }
        draft.pass = draft.words = draft.chosen = ''
        viewKeys(keys, settings, pass)
      } catch (e) { report(e); button.disabled = false; button.textContent = t('setup.create') }
    })
    const why = [
      ['💡', t('setup.rhythm.why.title'), t('setup.rhythm.why.text')],
      ['👥', t('setup.rhythm.who.title'), t('setup.rhythm.who.text')],
    ]
    show(
      stepHead(3),
      h('h1', { tabindex: -1 }, t('setup.rhythm.title')),
      h('p', { class: 'lead' }, t('setup.rhythm.lead')),
      h('ul', { class: 'how' }, why.map(([icon, title, text]) => h('li', {},
        h('span', { class: 'how-icon', 'aria-hidden': 'true' }, icon),
        h('div', {}, h('h2', {}, title), h('p', {}, text))))),
      form)
  }

  welcome()
}

/**
 * The passphrase once more and the recovery code, which is shown only now: people write both down in one go. The Lantern
 * is created only after the owner says they kept them.
 */
function viewKeys(keys, settings, pass) {
  setTitle(t('keys.title'))
  const ok = h('input', { type: 'checkbox' })
  const one = (label, value, cls, ...hints) => h('div', {}, h('h2', {}, label), h('p', { class: cls, translate: 'no' }, value), hints.map((text) => h('p', { class: 'hint' }, text)))
  show(
    stepHead(SETUP_STEPS),
    h('h1', { tabindex: -1 }, t('keys.title')),
    h('p', { class: 'lead' }, t('keys.lead')),
    h('div', { class: 'panel two-keys' },
      one(t('setup.pass.label'), pass, 'words', t('keys.pass')),
      one(t('recovery.code_label'), keys.recoveryCode, 'code', t('keys.code'), t('recovery.once'))),
    h('p', { class: 'hint' }, t('keys.where')),
    h('p', { class: 'actions no-print' }, copyButton(() => keys.recoveryCode, t('recovery.copy')), h('button', { type: 'button', class: 'button ghost', onclick: () => window.print() }, t('app.print'))),
    h('label', { class: 'check no-print' }, ok, ' ', t('keys.confirm')),
    h('p', { class: 'no-print' }, action(t('recovery.continue'), async () => {
      if (!ok.checked) throw new ApiError(400, 'confirm', t('keys.confirm_first'))
      const data = await api('POST', '/api/vault', { crypto: keys.crypto, proof: await C.proofOf(keys.master), name: settings.name, checkinDays: settings.checkinDays, graceDays: S.me.defaults.grace, waitDays: S.me.defaults.wait, allowRequests: true })
      S.me = await api('GET', '/api/me')
      S.data = data
      await unlocked(keys.master)
      say(t('setup.done'))
      go('#/start')
    }, 'button big')))
}

/** A button that copies what `text()` gives (on a phone, selecting a code by hand is the hard part). */
function copyButton(text, label) {
  const b = h('button', { type: 'button', class: 'button ghost' }, label)
  b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text()); b.textContent = t('card.copied') } catch { b.textContent = t('recovery.copy_failed') }
  })
  return b
}

function codeBlock(code, label) {
  return h('figure', { class: 'code-block' }, h('figcaption', {}, label), h('code', { class: 'code', translate: 'no' }, code))
}

// ---- unlocking

function viewUnlock(useRecovery = false) {
  setTitle(t('unlock.title'))
  const input = useRecovery
    ? h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go', class: 'mono', placeholder: 'XXXXX-XXXXX-XXXXX-XXXXX-XXXXXX', required: true })
    // macOS turns every keyboard but the Latin ones off in a hidden field, and the words suggested in Hindi are in Devanagari
    : passInput({ type: lang === 'hi' ? 'text' : 'password', autocomplete: 'current-password', enterkeyhint: 'go', required: true })
  input.id = 'unlock-input'
  const form = h('form', { class: 'stack narrow' },
    useRecovery
      ? field(t('unlock.recovery.label'), input)
      : h('div', { class: 'field' }, h('span', { class: 'label-row' }, h('label', { class: 'label', for: input.id }, t('unlock.pass.label')), showToggle(input)), input),
    h('p', {}, h('button', { class: 'button big' }, t('unlock.button'))))
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const button = form.querySelector('.button.big') // not the first button: that is the field's Show
    button.disabled = true
    button.textContent = t('unlock.opening')
    const crypto = S.data.vault.crypto
    const master = useRecovery ? await C.unlockWithRecovery(crypto, input.value) : await C.unlockWithPassphrase(crypto, input.value)
    if (!master) {
      button.disabled = false
      button.textContent = t('unlock.button')
      input.select()
      return report(new ApiError(403, 'wrong', useRecovery ? t('unlock.recovery.wrong') : input.type === 'password' ? t('unlock.pass.wrong') : t('unlock.pass.wrong_shown')))
    }
    try {
      await unlocked(master)
      if (useRecovery) return await viewNewPassphrase(true)
      route()
    } catch (e) { report(e) }
  })
  show(
    nav('home', { locked: true }),
    h('h1', { tabindex: -1 }, t('home.title', { name: S.data.vault.ownerName })),
    statusCard(),
    tiles(true),
    h('section', { class: 'panel unlock-panel' },
      h('h2', {}, t('unlock.title')),
      h('p', { class: 'hint' }, t('unlock.sealed')),
      h('p', {}, useRecovery ? t('unlock.recovery.lead') : t('unlock.lead')),
      form,
      h('p', {}, h('button', { type: 'button', class: 'link', onclick: () => viewUnlock(!useRecovery) }, useRecovery ? t('unlock.use_pass') : t('unlock.use_recovery')))),
    heldList())
  input.focus()
}

// ---- the state of the Lantern, with what the owner can do about it

function statusCard() {
  const v = S.data.vault
  const card = (cls, title, text, ...actions) => h('section', { class: `status ${cls}` }, h('h2', {}, title), h('p', {}, text), actions.length ? h('p', { class: 'actions' }, actions) : null)
  if (v.state === 'waiting') {
    return card('waiting',
      v.waitReason === 'request' ? t('status.waiting.request_title', { name: v.requestedBy || '' }) : t('status.waiting.silence_title'),
      t('status.waiting.text', { date: day(v.opensAt) }),
      action(t('status.waiting.keep_closed'), async () => { await apply(await api('POST', '/api/vault/checkin')); say(t('status.checked_in')); route() }),
      confirmAction(t('status.waiting.open_now'), t('status.waiting.open_now_confirm'), async () => { await apply(await api('POST', '/api/vault/open-now')); route() }, 'button ghost'))
  }
  if (v.state === 'open') {
    return card('open', t('status.open.title'), t('status.open.text'),
      action(t('status.open.close'), async () => { await apply(await api('POST', '/api/vault/checkin')); say(t('status.closed_again')); route() }))
  }
  return card('active', t('status.active.title'), t('status.active.text', { date: day(v.dueAt) }))
}

// ---- home

/** Three numbers and a date: what the server knows without the passphrase (counts, people, schedule). Locked: not links. */
function tiles(locked) {
  const { vault, entries, contacts } = S.data
  const names = new Intl.ListFormat(lang, { type: 'conjunction' }).format(contacts.map((c) => c.name))
  const short = new Intl.DateTimeFormat(lang, { dateStyle: 'medium' })
  const tile = (icon, title, value, note, href) => {
    const body = [h('span', { class: 'tile-title' }, h('span', { 'aria-hidden': 'true' }, icon), ' ', title), h('strong', { class: 'tile-value' }, value), h('span', { class: 'tile-note' }, note)]
    return h('li', {}, href && !locked ? h('a', { class: 'tile', href }, body) : h('div', { class: 'tile' }, body))
  }
  const [checkTitle, checkValue] = vault.state === 'waiting' ? [t('home.tile.checkin.opens'), short.format(vault.opensAt)]
    : vault.state === 'open' ? [t('home.tile.checkin.status'), t('held.state.open')]
    : [t('home.tile.checkin.title'), short.format(vault.dueAt)]
  return h('ul', { class: 'tiles' },
    tile('🗂️', t('home.tile.entries.title'), entries.length, entries.length ? t('home.tile.entries.note') : t('home.tile.entries.none')),
    tile('👥', t('home.tile.people.title'), contacts.length, contacts.length ? names : t('home.tile.people.none'), '#/people'),
    tile('🔔', checkTitle, checkValue, t('home.tile.checkin.note', { days: t('settings.days', { count: vault.checkinDays }) }), '#/settings'))
}

/** The first thing still missing before the Lantern is worth having: something in it, and someone to receive it. */
function nextStep() {
  const { entries, contacts } = S.data
  if (!entries.length) return { key: 'entries', href: '#/start' }
  if (!contacts.length) return { key: 'people', href: '#/start/people' }
  return null
}

/** The eight sections, each with what is in it. `leave` runs when a link is followed (the guide uses it to come back). */
function sectionCards() {
  const { contacts } = S.data
  const byCat = new Map(CATEGORIES.map((c) => [c.id, []]))
  for (const [id, e] of S.open) (byCat.get(e.content.category) || byCat.get('documents')).push({ id, ...e })
  const audience = (id) => {
    const e = S.data.entries.find((x) => x.id === id)
    if (!e || !contacts.length) return t('home.entry.nobody')
    if (e.audience === 'all') return t('home.entry.everyone')
    const names = contacts.filter((c) => e.grants.includes(c.id)).map((c) => c.name)
    return names.length ? t('home.entry.some', { names: new Intl.ListFormat(lang, { type: 'conjunction' }).format(names) }) : t('home.entry.nobody')
  }
  return h('ul', { class: 'sections' }, CATEGORIES.map((c) => {
    const items = byCat.get(c.id).sort((a, b) => a.content.title.localeCompare(b.content.title, lang))
    return h('li', { class: `section${items.length ? ' started' : ''}` },
      h('div', { class: 'section-head' }, h('span', { class: 'cat-icon', 'aria-hidden': 'true' }, c.icon), h('div', {}, h('h3', {}, catName(c.id)), h('p', { class: 'hint' }, t(`cat.${c.id}.hint`)))),
      items.length ? h('ul', { class: 'entries' }, items.map((e) => h('li', {}, h('a', { href: `#/entry/${e.id}` }, e.content.title || t('entry.untitled')), h('span', { class: 'hint' }, audience(e.id))))) : null,
      h('a', { class: 'add', href: `#/new/${c.id}` }, t('home.add', { section: catName(c.id) })))
  }))
}

function viewHome() {
  setTitle(t('app.title'))
  const { vault } = S.data
  const next = nextStep()
  show(
    nav('home'),
    h('h1', { tabindex: -1 }, t('home.title', { name: vault.ownerName })),
    statusCard(),
    S.data.mail ? null : h('p', { class: 'notice info' }, t('home.mail_off')),
    tiles(false),
    next ? h('section', { class: 'panel nudge next-step' }, h('h2', {}, t('home.next.title')), h('p', {}, next.key === 'entries' ? t('home.next.entries') : t('home.next.people')), h('p', {}, h('a', { class: 'button', href: next.href }, t('home.next.button')))) : null,
    h('h2', { class: 'sections-title' }, t('home.sections.title')),
    sectionCards(),
    heldList())
}

// ---- the setup guide: sections, people, review. Any step can be left and come back to; people and sections can be added at any time.

const START_STEPS = ['sections', 'people', 'review']

function viewStart(step) {
  const n = Math.max(1, START_STEPS.indexOf(step) + 1)
  returnTo = n === 1 ? '#/start' : `#/start/${START_STEPS[n - 1]}`
  setTitle([t('start.sections.title'), t('start.people.title'), t('start.review.title')][n - 1])
  const head = h('div', { class: 'start-head' },
    h('p', { class: 'step-label' }, t('setup.step', { n, total: START_STEPS.length })),
    h('nav', { class: 'start-steps', 'aria-label': t('start.steps') }, START_STEPS.map((id, i) => [t('start.s1'), t('start.s2'), t('start.s3')][i]).map((label, i) => h('a', {
      href: i ? `#/start/${START_STEPS[i]}` : '#/start', class: i + 1 === n ? 'now' : i + 1 < n ? 'done' : null, 'aria-current': i + 1 === n ? 'step' : null,
    }, h('span', { class: 'start-n', 'aria-hidden': 'true' }, i + 1 < n ? '✓' : i + 1), ' ', label))))
  const foot = (nextHref, nextLabel) => h('p', { class: 'actions start-foot' },
    h('a', { class: 'button big', href: nextHref }, nextLabel),
    n > 1 ? h('a', { class: 'button ghost', href: n === 2 ? '#/start' : '#/start/people' }, t('common.back')) : null,
    h('a', { class: 'link', href: '#/' }, t('start.later')))
  if (n === 1) {
    show(nav('home'), head, h('h1', { tabindex: -1 }, t('start.sections.title')), h('p', { class: 'lead' }, t('start.sections.lead')),
      S.data.entries.length ? null : h('p', { class: 'hint' }, t('start.sections.none')),
      sectionCards(), foot('#/start/people', t('setup.next')))
  } else if (n === 2) {
    const list = S.data.contacts
    show(nav('home'), head, h('h1', { tabindex: -1 }, t('start.people.title')), h('p', { class: 'lead' }, t('start.people.lead')),
      keycardHelp(list.length === 0), peopleList(list), addPersonPanel(), foot('#/start/review', t('setup.next')))
  } else {
    show(nav('home'), head, h('h1', { tabindex: -1 }, t('start.review.title')), h('p', { class: 'lead' }, t('start.review.lead')), reviewPanels(),
      h('p', { class: 'actions start-foot' },
        h('button', { type: 'button', class: 'button big', onclick: () => { say(t('home.setup_done')); go('#/') } }, t('start.finish')),
        h('a', { class: 'button ghost', href: '#/start/people' }, t('common.back'))))
  }
}

/** What the Lantern holds and does, with a way to fix whatever is missing. */
function reviewPanels() {
  const { vault, entries, contacts } = S.data
  const warn = (text, href, fix) => h('p', { class: 'notice warn', role: 'status' }, text, ' ', h('a', { href }, fix))
  const unshared = entries.find((e) => contacts.length && !e.grants.length)
  return h('div', { class: 'review' },
    !entries.length ? warn(t('start.review.warn.entries'), '#/start', t('start.review.fix.entries')) : null,
    !contacts.length ? warn(t('start.review.warn.people'), '#/start/people', t('people.add_title')) : null,
    unshared ? warn(t('start.review.warn.unshared'), `#/entry/${unshared.id}`, t('start.review.fix.unshared')) : null,
    h('dl', { class: 'facts' },
      h('div', {}, h('dt', {}, t('home.tile.entries.title')), h('dd', {}, entries.length, ' ', h('a', { href: '#/start' }, t('start.review.change')))),
      h('div', {}, h('dt', {}, t('settings.checkin')), h('dd', {}, t('settings.every_days', { count: vault.checkinDays }), ' ', h('a', { href: '#/settings' }, t('start.review.change'))))),
    contacts.length ? h('section', { class: 'panel' },
      h('h2', {}, t('start.review.people')),
      h('ul', { class: 'plain review-people' }, contacts.map((c) => h('li', {},
        h('span', {}, h('strong', {}, c.name), ' ', h('span', { class: 'hint' }, t('person.can_read', { count: entries.filter((e) => e.grants.includes(c.id)).length }))),
        h('a', { class: 'button small ghost', href: `#/card/${c.id}` }, t('people.card'))))),
      h('p', { class: 'hint' }, t('start.review.cards'))) : null,
    h('section', { class: 'panel' }, h('h2', {}, t('start.review.next.title')), h('p', {}, t('start.review.next.text'))))
}

// ---- an entry

function viewEntry(id, newCategory) {
  const existing = id ? S.open.get(id) : null
  if (id && !existing) return go(backTo())
  const record = id ? S.data.entries.find((e) => e.id === id) : null
  const contacts = S.data.contacts
  const category = existing?.content.category || (CATEGORIES.some((c) => c.id === newCategory) ? newCategory : 'documents')
  setTitle(existing ? existing.content.title : t('entry.new_title'))

  const cat = h('select', {}, CATEGORIES.map((c) => h('option', { value: c.id, selected: c.id === category }, catName(c.id))))
  const title = h('input', { type: 'text', maxlength: 200, value: existing?.content.title || '', required: true })
  const text = h('textarea', { rows: 14, value: existing?.content.text || '' })
  text.value = existing?.content.text || ''
  const everyone = h('input', { type: 'radio', name: 'audience', value: 'all', checked: !record || record.audience === 'all' })
  const some = h('input', { type: 'radio', name: 'audience', value: 'some', checked: record?.audience === 'some' })
  const picks = contacts.map((c) => ({ c, box: h('input', { type: 'checkbox', value: c.id, checked: record ? record.grants.includes(c.id) : true }) }))
  const pickList = h('div', { class: 'picks' }, picks.map(({ c, box }) => h('label', { class: 'check' }, box, ' ', c.name, c.relation ? h('span', { class: 'hint' }, ` · ${c.relation}`) : null)))
  const syncPicks = () => { pickList.hidden = !some.checked }
  everyone.addEventListener('change', syncPicks)
  some.addEventListener('change', syncPicks)
  syncPicks()

  const ideas = () => {
    const c = CATEGORIES.find((x) => x.id === cat.value)
    return h('p', { class: 'ideas' }, h('span', { class: 'hint' }, t('entry.ideas')), ' ',
      Array.from({ length: c.ideas }, (_, i) => h('button', { type: 'button', class: 'chip', onclick: (ev) => { title.value = ev.target.textContent; text.focus() } }, t(`cat.${c.id}.idea.${i + 1}`))))
  }
  const ideasSlot = h('div', {}, existing ? null : ideas())
  cat.addEventListener('change', () => { if (!existing) ideasSlot.replaceChildren(ideas()) })

  // Files: the names and keys are sealed in the entry (content.files), the server lists which ids it holds for it.
  const rows = (S.data.files || []).filter((f) => f.entry === id).map((f) => f.id)
  const attached = files.editor({ previous: existing?.content.files || [], rows, on: S.me.files === true })
  const newEntryId = id || C.newId()

  const save = action(t('entry.save'), async () => {
    const titled = () => { if (!title.value.trim()) throw new ApiError(400, 'title', t('entry.title_required')) }
    titled()
    const sent = await attached.commit() // seals and uploads what was added
    titled()
    // Read after the uploads: they can take minutes, and what was typed meanwhile is saved too.
    const content = { category: cat.value, title: title.value.trim(), text: text.value }
    if (sent.content.length) content.files = sent.content
    if (!S.master) return
    const entryId = newEntryId
    const audience = some.checked ? 'some' : 'all'
    const chosen = audience === 'all' ? contacts : picks.filter((p) => p.box.checked).map((p) => p.c)
    const envelopes = Object.fromEntries(chosen.map((c) => [c.id, S.envelopes.get(c.id)]))
    const s = await C.sealEntry(S.master, entryId, content, envelopes, existing?.ek)
    try {
      await apply(await api('PUT', `/api/entries/${entryId}`, { body: s.body, ownerKey: s.ownerKey, audience, grants: s.grants, files: sent.files, removeFiles: sent.removeFiles }))
    } catch (e) {
      if (e.code === 'files_missing') attached.reset() // upload them again at the next try
      throw e
    }
    say(t('entry.saved'))
    go(backTo())
  }, 'button big')

  show(
    nav('home'),
    h('p', {}, h('a', { href: backTo(), class: 'back' }, t('app.back'))),
    h('h1', { tabindex: -1 }, existing ? t('entry.edit_title') : t('entry.new_title')),
    h('form', { class: 'stack', onsubmit: submitWithFirstButton },
      field(t('entry.category'), cat),
      field(t('entry.title'), title),
      ideasSlot,
      field(t('entry.text'), text, t('entry.text_hint')),
      h('fieldset', { class: 'audience' },
        h('legend', {}, t('entry.audience')),
        contacts.length
          ? [h('label', { class: 'check' }, everyone, ' ', t('entry.audience_all')), h('label', { class: 'check' }, some, ' ', t('entry.audience_some')), pickList]
          : h('p', { class: 'hint' }, t('entry.audience_none'))),
      attached.node,
      h('p', { class: 'actions' }, save, existing ? confirmAction(t('entry.delete'), rows.length ? t('entry.delete_confirm_files') : t('entry.delete_confirm'), async () => {
        await apply(await api('DELETE', `/api/entries/${id}`))
        say(t('entry.deleted'))
        go(backTo())
      }) : null)))
  // On a phone the keyboard would cover the ideas and the form at once: the person taps the title when ready.
  if (!existing && !matchMedia('(pointer: coarse)').matches) title.focus()
}

// ---- people

/** "What is a key card, and who is it for?": open for someone adding their first person, one tap away after that. */
function keycardHelp(open) {
  return h('details', { class: 'why keycard-help', open },
    h('summary', {}, t('people.keycard.summary')),
    h('ul', { class: 'how' }, [
      ['🔑', t('people.keycard.what.title'), t('people.keycard.what.text')],
      ['⏳', t('people.keycard.now.title'), t('people.keycard.now.text')],
      ['📬', t('people.keycard.later.title'), t('people.keycard.later.text')],
    ].map(([icon, title, text]) => h('li', {}, h('span', { class: 'how-icon', 'aria-hidden': 'true' }, icon), h('div', {}, h('h2', {}, title), h('p', {}, text))))),
    h('p', { class: 'hint' }, t('people.keycard.recovery')))
}

function peopleList(list) {
  return list.length
    ? h('ul', { class: 'people' }, list.map((c) => h('li', { class: 'person' },
        h('div', {}, h('strong', {}, c.name), c.relation ? h('span', { class: 'hint' }, ` · ${c.relation}`) : null, h('br'), h('span', { class: 'hint' }, c.email)),
        h('div', { class: 'person-state' },
          h('span', { class: `pill ${c.accepted ? 'ok' : 'wait'}` }, c.accepted ? t('people.accepted') : t('people.not_accepted')),
          c.lastOpenedAt ? h('span', { class: 'hint' }, t('people.last_opened', { date: when(c.lastOpenedAt) })) : null),
        h('p', { class: 'actions' }, h('a', { class: 'button small', href: `#/card/${c.id}` }, t('people.card')), h('a', { class: 'button small ghost', href: `#/person/${c.id}` }, t('people.manage'))))))
    : h('p', { class: 'empty' }, t('people.empty'))
}

/** The form that adds a person and goes on to their key card. */
function addPersonPanel() {
  const name = h('input', { type: 'text', maxlength: 100, required: true, autocomplete: 'off', autocapitalize: 'words' })
  const email = h('input', { type: 'email', maxlength: 254, required: true, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' })
  const relation = h('input', { type: 'text', maxlength: 60, placeholder: t('people.relation_placeholder') })
  const notify = h('input', { type: 'checkbox', checked: true })
  const add = action(t('people.add_button'), async () => {
    const id = C.newId()
    const envelope = await C.newEnvelope(S.master, id)
    // Everything shared with everyone is sealed for the new person too.
    const grants = {}
    for (const e of S.data.entries.filter((x) => x.audience === 'all')) {
      grants[e.id] = await C.seal(envelope.env, S.open.get(e.id).ek, C.LABEL.entryKey(e.id))
    }
    const added = await api('POST', '/api/contacts', { id, name: name.value, email: email.value, relation: relation.value, ...envelope.stored, grants, notify: notify.checked, lang })
    await apply(added)
    // Too many invitations today (or to that address): the person is added and has their card, but no email went.
    say(added.invite === 'limited' ? t('people.added_not_invited', { name: name.value.trim() }) : t('people.added', { name: name.value.trim() }))
    go(`#/card/${id}`)
  }, 'button')
  return h('section', { class: 'panel' },
    h('h2', {}, t('people.add_title')),
    h('form', { class: 'stack', onsubmit: submitWithFirstButton },
      field(t('people.name'), name),
      field(t('people.email'), email, t('people.email_hint')),
      field(t('people.relation'), relation),
      h('label', { class: 'check' }, notify, ' ', t('people.notify')),
      h('p', {}, add)))
}

function viewPeople() {
  setTitle(t('people.title'))
  const list = S.data.contacts
  show(
    nav('people'),
    h('h1', { tabindex: -1 }, t('people.title')),
    h('p', { class: 'lead' }, t('people.lead')),
    keycardHelp(list.length === 0),
    peopleList(list),
    addPersonPanel())
}

function viewPerson(id) {
  const c = S.data.contacts.find((x) => x.id === id)
  if (!c) return go('#/people')
  setTitle(c.name)
  const name = h('input', { type: 'text', maxlength: 100, value: c.name })
  const email = h('input', { type: 'email', maxlength: 254, value: c.email, autocapitalize: 'off', spellcheck: 'false' })
  const relation = h('input', { type: 'text', maxlength: 60, value: c.relation })
  const readable = S.data.entries.filter((e) => e.grants.includes(c.id)).map((e) => S.open.get(e.id)?.content.title).filter(Boolean)
  show(
    nav('people'),
    h('p', {}, h('a', { href: '#/people', class: 'back' }, t('app.back'))),
    h('h1', { tabindex: -1 }, c.name),
    h('p', {}, c.accepted ? t('person.accepted', { date: day(c.acceptedAt) }) : t('person.not_accepted')),
    h('section', { class: 'panel' }, h('h2', {}, t('person.can_read', { count: readable.length })),
      readable.length ? h('ul', {}, readable.map((x) => h('li', {}, x))) : h('p', { class: 'hint' }, t('person.can_read_none'))),
    h('section', { class: 'panel' },
      h('h2', {}, t('person.details')),
      h('form', { class: 'stack', onsubmit: submitWithFirstButton },
        field(t('people.name'), name), field(t('people.email'), email), field(t('people.relation'), relation),
        h('p', {}, action(t('person.save'), async () => {
          await apply(await api('PUT', `/api/contacts/${c.id}`, { name: name.value, email: email.value, relation: relation.value }))
          say(t('person.saved'))
          go('#/people')
        })))),
    h('section', { class: 'panel' },
      h('h2', {}, t('person.new_card.title')),
      h('p', {}, t('person.new_card.text', { name: c.name })),
      h('p', {}, confirmAction(t('person.new_card.button'), t('person.new_card.confirm'), async () => {
        const envelope = await C.newEnvelope(S.master, c.id)
        const grants = {}
        for (const e of S.data.entries.filter((x) => x.grants.includes(c.id))) grants[e.id] = await C.seal(envelope.env, S.open.get(e.id).ek, C.LABEL.entryKey(e.id))
        S.envelopes.delete(c.id)
        await apply(await api('POST', `/api/contacts/${c.id}/rekey`, { ...envelope.stored, grants, proof: await proof() }))
        say(t('person.new_card.done'))
        go(`#/card/${c.id}`)
      }, 'button ghost'))),
    h('section', { class: 'panel danger-zone' },
      h('h2', {}, t('person.remove.title')),
      h('p', {}, t('person.remove.text', { name: c.name })),
      h('p', {}, confirmAction(t('person.remove.button'), t('person.remove.confirm'), async () => {
        await apply(await api('DELETE', `/api/contacts/${c.id}`, { proof: await proof() }))
        say(t('person.removed', { name: c.name }))
        go('#/people')
      }))))
}

/** A person's key card, to print or to send. The card holds half the key; the link carries it after the #, which browsers never send to a server. */
async function viewCard(id) {
  const c = S.data.contacts.find((x) => x.id === id)
  if (!c) return go('#/people')
  setTitle(t('card.title', { name: c.name }))
  const { cardCode, card } = await C.ownerCard(S.master, c.id, c.cardWrap)
  const link = `${location.origin}/k/${c.id}#${card}`
  const copy = h('button', { type: 'button', class: 'button ghost' }, t('card.copy'))
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(link); copy.textContent = t('card.copied') } catch { copy.textContent = t('card.copy_failed') }
  })
  show(
    nav('people'),
    h('p', { class: 'no-print' }, h('a', { href: '#/people', class: 'back' }, t('app.back'))),
    h('h1', { class: 'no-print', tabindex: -1 }, t('card.title', { name: c.name })),
    h('p', { class: 'lead no-print' }, t('card.lead', { name: c.name })),
    h('ul', { class: 'how no-print' }, [
      ['🔑', t('card.what.title'), t('card.what.text', { name: c.name })],
      ['⏳', t('card.now.title', { name: c.name }), t('card.now.text', { name: c.name })],
      ['📬', t('card.later.title'), t('card.later.text', { name: c.name })],
    ].map(([icon, title, text]) => h('li', {}, h('span', { class: 'how-icon', 'aria-hidden': 'true' }, icon), h('div', {}, h('h2', {}, title), h('p', {}, text))))),
    h('p', { class: 'hint no-print' }, t('card.notrecovery')),
    h('article', { class: 'keycard' },
      h('header', {}, h('span', { class: 'keycard-brand' }, 'Lantern'), h('span', { class: 'hint' }, t('card.kind'))),
      h('p', { class: 'keycard-for' }, t('card.for', { name: c.name, owner: S.data.vault.ownerName })),
      h('p', {}, t('card.instructions', { owner: S.data.vault.ownerName })),
      h('p', { class: 'keycard-steps' }, t('card.steps_title')),
      h('ol', {}, h('li', {}, t('card.step1', { address: `${location.host}/k/${c.id}` })), h('li', {}, t('card.step2')), h('li', {}, t('card.step3'))),
      codeBlock(cardCode, t('card.key_label')),
      h('p', { class: 'keycard-link' }, h('span', { class: 'hint' }, t('card.link_label')), h('br'), h('code', { translate: 'no' }, link)),
      h('p', { class: 'hint' }, t('card.keep_safe'))),
    h('p', { class: 'actions no-print' }, h('button', { type: 'button', class: 'button', onclick: () => window.print() }, t('card.print')), copy),
    h('p', { class: 'hint no-print' }, t('card.warning', { name: c.name })),
    h('p', { class: 'no-print' }, h('a', { class: 'button big', href: returnTo || '#/people' }, returnTo ? t('card.back_setup') : t('card.done'))))
}

// ---- settings

/**
 * Lantern's own options (the account's are on the Account page): the rhythm, the passphrase, the recovery code and
 * deleting this Lantern.
 * `leave()` closes the Settings dialog before an action shows a view or a notice in <main>. `level`: the panels' heading.
 */
function settingsPanels(leave, level = 'h2') {
  const v = S.data.vault
  const choices = S.me.choices
  const select = (list, value, label) => h('select', {}, list.map((d) => h('option', { value: d, selected: d === value }, label(d))))
  const name = h('input', { type: 'text', maxlength: 100, value: v.ownerName })
  const checkin = select(choices.checkin, v.checkinDays, (d) => t('settings.every_days', { count: d }))
  const grace = select(choices.grace, v.graceDays, (d) => t('settings.days', { count: d }))
  const wait = select(choices.wait, v.waitDays, (d) => t('settings.days', { count: d }))
  const requests = h('input', { type: 'checkbox', checked: v.allowRequests })
  return [
    h('section', { class: 'panel' },
      h(level, {}, t('settings.rhythm.title')),
      h('p', { class: 'hint' }, t('settings.rhythm.lead')),
      h('form', { class: 'stack', onsubmit: submitWithFirstButton },
        field(t('settings.name'), name, t('settings.name_hint')),
        field(t('settings.checkin'), checkin, t('settings.checkin_hint')),
        field(t('settings.grace'), grace, t('settings.grace_hint')),
        field(t('settings.wait'), wait, t('settings.wait_hint')),
        h('label', { class: 'check' }, requests, ' ', t('settings.requests')),
        h('p', {}, action(t('settings.save'), async () => {
          await apply(await api('PUT', '/api/vault/settings', { name: name.value, checkinDays: Number(checkin.value), graceDays: Number(grace.value), waitDays: Number(wait.value), allowRequests: requests.checked, proof: await proof() }))
          leave()
          say(t('settings.saved'))
          route()
        })))),
    h('section', { class: 'panel' },
      h(level, {}, t('settings.pass.title')),
      h('p', { class: 'hint' }, t('settings.pass.lead')),
      h('p', {}, h('button', { type: 'button', class: 'button ghost', onclick: () => { leave(); viewNewPassphrase(false) } }, t('settings.pass.button')))),
    h('section', { class: 'panel' },
      h(level, {}, t('settings.recovery.title')),
      h('p', { class: 'hint' }, t('settings.recovery.lead')),
      h('p', {}, confirmAction(t('settings.recovery.button'), t('settings.recovery.confirm'), async () => {
        const raw = C.randomBytes(16)
        const crypto = await C.wrapMaster(S.master, null, raw, { keep: S.data.vault.crypto })
        await apply(await api('PUT', '/api/vault/crypto', { crypto, kind: 'recovery_changed', proof: await proof() }))
        leave()
        setTitle(t('recovery.title'))
        show(nav('settings'), h('h1', { tabindex: -1 }, t('settings.recovery.new_title')), h('p', { class: 'lead' }, t('settings.recovery.new_lead')),
          codeBlock(C.formatCode(raw), t('recovery.code_label')),
          h('p', { class: 'actions no-print' }, h('button', { type: 'button', class: 'button ghost', onclick: () => window.print() }, t('app.print')), h('a', { class: 'button', href: '#/' }, t('settings.recovery.done'))))
      }, 'button ghost'))),
    h('section', { class: 'panel danger-zone' },
      h(level, {}, t('settings.delete.title')),
      h('p', {}, S.data.files?.length ? t('settings.delete.text_files') : t('settings.delete.text')),
      h('p', {}, confirmAction(t('settings.delete.button'), t('settings.delete.confirm'), async () => {
        await api('DELETE', '/api/vault', { confirm: 'delete', proof: await proof() })
        S.data = null
        S.me = await api('GET', '/api/me')
        lock(t('settings.delete.done'))
      }))),
  ]
}

/**
 * The foot of the page: <ui-sidebar-foot> in #app-foot, below <main>, holds About (the landing page), Settings, the User
 * guide and the theme button. Settings exists only while the Lantern is unlocked (nothing in it works without the key), and
 * the foot cannot hide Settings: so the unlocked pages get the foot, and the others (the unlock page, the setup before a
 * Lantern exists) get only the guide's own button (<ui-guide launcher compact>). UIGuide.open(topic) opens the guide in
 * either. The theme button only asks (ui-theme-cycle); the choice is public/theme.js's, this browser's.
 */
function syncFoot() {
  const host = document.getElementById('app-foot')
  if (!host) return
  const full = Boolean(S.master && S.data && settingsDialog())
  const wanted = full ? 'ui-sidebar-foot' : 'ui-guide'
  let el = host.firstElementChild
  if (el?.localName !== wanted) {
    el = document.createElement(wanted)
    if (full) el.addEventListener('ui-theme-cycle', cycleTheme)
    else { el.setAttribute('launcher', ''); el.setAttribute('compact', '') }
    host.replaceChildren(el)
  }
  if (full) {
    el.setAttribute('about-href', lang === 'en' ? '/about' : `/${lang}/about`)
    el.setAttribute('settings-for', 'settings')
    el.setAttribute('theme', window.lanternTheme?.current() || 'system')
    el.setAttribute('effective', window.lanternTheme?.effective() || 'light')
  }
}
function cycleTheme() {
  const theme = window.lanternTheme
  if (!theme) return
  theme.save({ system: 'light', light: 'dark', dark: 'system' }[theme.current()])
  syncFoot()
}
// "System" follows the system: the foot shows what it is now
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => syncFoot())

/** Settings as a page: #/settings (the Settings link opened in a new tab, or typed). */
function viewSettings() {
  setTitle(t('settings.title'))
  show(nav('settings'), h('h1', { tabindex: -1 }, t('settings.title')), settingsPanels(() => {}))
}

/**
 * Settings as a dialog: the <ui-dialog id="settings"> on the page (ui-dialog.js draws the frame, its heading, Close,
 * Escape and the backdrop), opened by the navigation's <ui-settings>. Its children are Lantern's panels, built afresh
 * from the current Lantern whenever a view draws the navigation (never while it is open, so nothing typed is lost).
 */
const settingsDialog = () => document.getElementById('settings')
function fillSettings() {
  const dialog = settingsDialog()
  if (!dialog || dialog.isOpen) return
  dialog.replaceChildren(...settingsPanels(() => dialog.close(), 'h3'))
}
// Closed without saving: the next opening shows the Lantern as it is, not what was typed and left.
document.addEventListener('ui-dialog-close', (ev) => { if (ev.target === settingsDialog() && S.master && S.data) fillSettings() })
/** Locking closes Settings and empties it: its actions need the unlocked key. */
function closeSettings() {
  const dialog = settingsDialog()
  if (!dialog) return
  dialog.close()
  dialog.replaceChildren()
}

/**
 * A new passphrase (from settings, or after unlocking with the recovery code). The recovery code stays as it is. Suggested
 * words are not shown again after this, so the person first says they kept them.
 */
async function viewNewPassphrase(afterRecovery) {
  const at = views
  const kept = h('input', { type: 'checkbox' })
  const choice = await choosePassphrase({
    draft: { pass: '', words: '', own: false },
    kept: h('label', { class: 'check' }, kept, ' ', t('newpass.kept')),
    use: t('setup.words.use'),
    next: t('newpass.save'),
    reread: true,
    check: (suggested) => { if (suggested && !kept.checked) throw new ApiError(400, 'confirm', t('newpass.kept_first')) },
    done: async (pass) => {
      const crypto = await C.wrapMaster(S.master, pass, null, { keep: S.data.vault.crypto })
      await apply(await api('PUT', '/api/vault/crypto', { crypto, kind: 'passphrase_changed', proof: await proof() }))
      say(t('newpass.saved'))
      go('#/')
    },
  })
  if (!S.master || views !== at) return // locked, or somewhere else, while the words were loading
  setTitle(t('newpass.title'))
  show(
    afterRecovery ? null : nav('settings'),
    h('h1', { tabindex: -1 }, t('newpass.title')),
    h('p', {}, afterRecovery ? t('newpass.after_recovery') : t('newpass.lead')),
    choice)
}

// ---- activity

function eventText(e) {
  const p = { contact: e.contact || '' }
  const [kind, result] = String(e.detail || '').split(':')
  const results = { sent: t('event.result.sent'), failed: t('event.result.failed'), skipped: t('event.result.skipped'), limited: t('event.result.limited'), retrying: t('event.result.retrying') }
  if (e.kind === 'mail_owner') return t('event.mail_owner', { result: results[result] || result || '', kind: mailKind(kind) })
  if (e.kind === 'mail_contact') return t('event.mail_contact', { ...p, result: results[result] || result || '', kind: mailKind(kind) })
  const known = ['created', 'settings', 'passphrase_changed', 'recovery_changed', 'checkin', 'closed', 'overdue', 'waiting', 'request', 'request_declined', 'opened',
    'contact_added', 'contact_rekeyed', 'contact_removed', 'contact_accepted', 'contact_opened']
  return known.includes(e.kind) ? t(`event.${e.kind}`, p) : e.kind
}
function mailKind(kind) {
  const kinds = ['due', 'reminder', 'waiting_silence', 'waiting_request', 'waiting_reminder', 'opened', 'invite', 'open', 'request_received', 'request_declined',
    'deleted', 'person_removed', 'card_replaced', 'opens_sooner', 'keys_changed']
  return kinds.includes(kind) ? t(`event.mail.${kind}`) : kind
}

function viewActivity() {
  setTitle(t('activity.title'))
  const events = S.data.events
  show(
    nav('activity'),
    h('h1', { tabindex: -1 }, t('activity.title')),
    h('p', { class: 'lead' }, t('activity.lead')),
    events.length
      ? h('ol', { class: 'activity' }, events.map((e) => h('li', {}, h('time', { datetime: new Date(e.at).toISOString() }, when(e.at)), h('span', {}, eventText(e)))))
      : h('p', { class: 'empty' }, t('activity.empty')))
}

// ======================================================================================================================
// A trusted person: /k/<id>
// ======================================================================================================================

async function startHeld() {
  const id = document.body.dataset.contact
  const storeKey = `lantern-card-${id}`
  // The card arrives after the # (never sent to a server). Keep it for this tab, through the sign-in round trip, and
  // take it out of the address bar.
  if (location.hash.length > 1) {
    const fromLink = C.cardBytes(decodeURIComponent(location.hash.slice(1)))
    if (fromLink) sessionStorage.setItem(storeKey, C.formatCode(fromLink)) // shown as on the card
    history.replaceState(null, '', location.pathname)
  }
  const signedIn = !!csrf
  if (!signedIn) {
    setTitle(t('held.title'))
    return show(
      h('div', { class: 'held-intro' },
        h('h1', { tabindex: -1 }, t('held.intro.title')),
        h('p', { class: 'lead' }, t('held.intro.lead')),
        h('p', {}, t('held.intro.account')),
        h('p', {}, h('a', { class: 'button big', href: document.body.dataset.signin }, t('held.intro.sign_in')))))
  }
  let info
  try { info = await api('GET', `/api/held/${id}`) } catch (e) {
    setTitle(t('held.title'))
    show(h('h1', { tabindex: -1 }, t('held.title')))
    return report(e)
  }
  viewHeld(id, info, storeKey)
}

function viewHeld(id, info, storeKey) {
  setTitle(t('held.page_title', { owner: info.ownerName }))
  const keyInput = h('input', { type: 'text', class: 'mono', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go', placeholder: 'XXXXX-XXXXX-XXXXX-XXXXX-XXXXXX', value: sessionStorage.getItem(storeKey) || '' })
  const card = () => {
    const bytes = C.cardBytes(keyInput.value)
    if (!bytes) throw new ApiError(400, 'key', t('held.error.key_format'))
    sessionStorage.setItem(storeKey, keyInput.value.trim())
    return bytes
  }
  const post = async (what) => api('POST', `/api/held/${id}/${what}`, { keyCheck: await C.keyCheck(card()) })
  const stateText = info.state === 'open'
    ? t('held.state_text.open', { owner: info.ownerName })
    : info.state === 'waiting'
      ? (info.requestedByMe ? t('held.state_text.requested', { owner: info.ownerName, date: day(info.opensAt) }) : t('held.state_text.waiting', { owner: info.ownerName, date: day(info.opensAt) }))
      : t('held.state_text.closed', { owner: info.ownerName })
  show(
    h('h1', { tabindex: -1 }, t('held.page_title', { owner: info.ownerName })),
    h('section', { class: `status ${info.state === 'closed' ? 'active' : info.state}` }, h('p', {}, stateText)),
    h('section', { class: 'panel' },
      h('h2', {}, t('held.key.title')),
      h('p', { class: 'hint' }, info.accepted ? t('held.key.accepted') : t('held.key.lead', { owner: info.ownerName })),
      field(t('held.key.label'), keyInput),
      h('p', { class: 'actions' },
        info.state === 'open'
          ? action(t('held.open'), async () => openHeld(id, card(), await post('open')), 'button big')
          : info.accepted ? null : action(t('held.accept'), async () => { const next = await post('accept'); say(t('held.accepted')); viewHeld(id, next, storeKey) }))),
    info.state === 'closed' && info.canRequest ? h('section', { class: 'panel' },
      h('h2', {}, t('held.request.title')),
      h('p', {}, t('held.request.text', { owner: info.ownerName })),
      h('p', {}, confirmAction(t('held.request.button'), t('held.request.confirm'), async () => {
        const next = await post('request')
        say(t('held.request.sent', { owner: info.ownerName }))
        viewHeld(id, next, storeKey)
      }, 'button ghost'))) : null,
    h('p', { class: 'hint' }, t('held.privacy')))
}

/** Opens what the owner left for this person: their envelope key from both halves, then each entry. */
async function openHeld(id, cardRaw, data) {
  const env = await C.envelopeKey(C.fromB64(data.serverHalf), cardRaw)
  // Each file is asked for with the proof of the card, as opening is.
  const keyCheck = await C.keyCheck(cardRaw)
  const link = (file) => api('POST', `/api/held/${id}/file`, { keyCheck, file })
  const held = (entryId) => new Set((data.files || []).filter((f) => f.entry === entryId).map((f) => f.id))
  const entries = []
  for (const e of data.entries) {
    try {
      const ek = await C.entryKeyFor(env, e.id, e.key)
      entries.push({ ...e, content: await C.openEntry(ek, e.id, e.body) })
    } catch { entries.push({ ...e, content: null }) }
  }
  setTitle(t('read.title', { owner: data.ownerName }))
  const byCat = CATEGORIES.map((c) => [c, entries.filter((e) => e.content?.category === c.id)]).filter(([, list]) => list.length)
  const broken = entries.filter((e) => !e.content).length
  show(
    h('h1', { tabindex: -1 }, t('read.title', { owner: data.ownerName })),
    h('p', { class: 'lead' }, t('read.lead', { owner: data.ownerName })),
    h('p', { class: 'actions no-print' }, h('button', { type: 'button', class: 'button ghost', onclick: () => window.print() }, t('read.print'))),
    broken ? h('p', { class: 'notice error' }, t('read.broken', { count: broken })) : null,
    entries.length ? null : h('p', { class: 'empty' }, t('read.empty', { owner: data.ownerName })),
    byCat.map(([c, list]) => h('section', { class: 'read-section' },
      h('h2', {}, h('span', { 'aria-hidden': 'true' }, `${c.icon} `), catName(c.id)),
      list.map((e) => h('article', { class: 'read-entry' }, h('h3', {}, e.content.title), h('div', { class: 'read-text', dir: 'auto' }, e.content.text || ''),
        files.readerList(e.content.files, { held: held(e.id), link }),
        h('p', { class: 'hint' }, t('read.updated', { date: day(e.updatedAt) })))))))
}

// ---- start
main.replaceChildren()
if (mode === 'owner') startOwner()
else startHeld()
