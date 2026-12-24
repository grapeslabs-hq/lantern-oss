// HTML pages, rendered on the server in the request's language (server/i18n.js, t()). The landing page is the public
// page (one address per language, readable without JavaScript); the app itself (/app) and a person's page (/k/<id>) are
// shells for public/app.js, because everything inside a Lantern is sealed and opened in the browser.
import { t, currentLanguage, dirOf, landingPath, CODES, SOURCE } from './i18n.js'
import { CATEGORIES } from '../public/categories.js'
import { MIN_PASSWORD, MAX_PASSWORD } from './password.js'

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** A translated text as HTML: escaped, its *emphasis* as <em>. */
const rich = (text) => esc(text).replace(/\*([^*]+)\*/g, '<em>$1</em>')

const FOOTER_LANGUAGES = CODES.join(' ')

/** The sign-in link: back to `next` afterwards, in this page's language. */
export function signInHref(next = '/app', page = '/signin') {
  const q = new URLSearchParams()
  if (next && next !== '/') q.set('next', next)
  q.set('lang', currentLanguage())
  return `${page}?${q}`
}

const LOGO = `<svg class="logo" viewBox="0 0 64 64" width="28" height="28" aria-hidden="true" focusable="false"><circle cx="32" cy="38" r="22" fill="#f6a43a" fill-opacity=".22"/><path d="M24 14h16l-2 6H26z" fill="#e9c27a"/><rect x="22" y="20" width="20" height="30" rx="5" fill="none" stroke="#e9c27a" stroke-width="3"/><path d="M32 28c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11z" fill="#ffc861"/><path d="M20 50h24l-2 5H22z" fill="#e9c27a"/><path d="M27 14a5 5 0 0 1 10 0" fill="none" stroke="#e9c27a" stroke-width="3"/></svg>`

/** The address of the landing page that is always shown: /about, /<code>/about. */
export const aboutPath = (lang) => `${landingPath(lang)}about`

/**
 * The account control at the end of the signed-in app's top bar: <ui-account-menu> (public/ui/account-menu.js), the
 * person's initial and name, opening a menu with Account and Sign out. Sign out POSTs to /logout with the CSRF token.
 * Signed out there is no control: the landing page's card is the way in.
 */
const accountControl = (user) => (user ? `<div class="who"><ui-account-menu${accountAttrs(user)}></ui-account-menu></div>` : '')

/** The account attributes of <ui-account-menu>, and of the landing page's <ui-topbar>, which hands them to its own. */
const accountAttrs = (user) => ` account-href="${esc(user.account || '')}" account-name="${esc(user.name || user.username || '')}" signout-href="/logout" signout-method="post" signout-csrf="${esc(user.csrf)}"`

/** The landing page's sections, in page order: [id, label key]. The top bar links them in the same order. */
const SECTIONS = [['what', 'landing.nav.what'], ['how', 'landing.nav.how'], ['security', 'landing.nav.security'], ['faq', 'landing.nav.faq']]

/**
 * The landing page's top bar: <ui-topbar> (public/ui/topbar.js) with Lantern's logo and name and the section links, and,
 * signed in, the account icon.
 */
function landingTopbar({ user }) {
  const lang = currentLanguage()
  const links = SECTIONS.map(([id, key]) => `<a href="#${id}">${esc(t(key))}</a>`).join(' ')
  return `<header class="top landing-top">
  <ui-topbar${user ? accountAttrs(user) : ''}>
    <a data-tpb="brand" class="brand" href="${landingPath(lang)}">${LOGO}<span>Lantern</span></a>
    <nav data-tpb="sections" aria-label="Lantern">${links}</nav>
  </ui-topbar>
</header>`
}

/**
 * The page around `body`. `title`: the page's own words; the <title> is "<title> · Lantern", or `fullTitle`. `landing`: the
 * landing page (its top bar with the section links, a description). No page is indexed: this is a private server.
 * `user`: the signed-in person (name, csrf, account). `error`: 404 or 500 (public/ui/error.*). `settings`: the page has
 * Settings (<ui-settings> opening a <ui-dialog>) and the foot (<ui-sidebar-foot>: About, Settings, User guide, theme).
 * `guide`: the page shows the User guide itself. A signed-in page loads public/theme.js in <head>.
 */
function layout({ title, fullTitle: given = null, body, user = null, landing = false, bodyClass = '', script = null, data = {}, error = null, settings = false, guide = false }) {
  const lang = currentLanguage()
  const fullTitle = given || t('common.page_title', { title })
  const head = [...(landing ? [`<meta name="description" content="${esc(t('landing.meta.description'))}">`] : []), '<meta name="robots" content="noindex, nofollow">'].join('\n')
  const attrs = Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('')
  const account = Boolean(user || landing)
  const ui = (name) => `/ui/${name}`
  const styles = [...(error ? [ui('error.css')] : []), ...(landing ? [ui('topbar.css'), ui('landing.css')] : []), ...(account ? [ui('account-menu.css')] : []), ...(settings ? [ui('dialog.css'), ui('settings.css')] : []), ...(settings || guide ? [ui('guide.css')] : []), ...(settings ? [ui('sidebar-foot.css')] : []), '/style.css', ui('footer.css')]
  const scripts = [...(error ? [ui('error.js')] : []), ...(account ? [ui('account-menu.js')] : []), ...(landing ? [ui('topbar.js')] : []), ...(settings ? [ui('dialog.js'), ui('settings.js')] : []), ...(settings || guide ? [ui('guide.js')] : []), ...(settings ? [ui('sidebar-foot.js')] : []), ui('footer.js'), '/tz.js']
  const header = landing
    ? landingTopbar({ user })
    : `<header class="top">
  <a class="brand" href="${user ? '/app' : landingPath(lang)}">${LOGO}<span>Lantern</span></a>
  ${accountControl(user)}
</header>`
  // The top bar is night blue in both schemes, so the browser's bar is too; the rest of the page follows the scheme.
  return `<!doctype html>
<html lang="${lang}" dir="${dirOf(lang)}"${error ? ` data-ui-error="${error}" data-app="Lantern"` : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(fullTitle)}</title>
${head}
${user ? '<script src="/theme.js"></script>\n' : ''}<meta name="theme-color" media="(prefers-color-scheme: light)" content="#14122b">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#14122b">
<link rel="icon" href="/lantern.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
${styles.map((href) => `<link rel="stylesheet" href="${href}">`).join('\n')}
${scripts.map((src) => `<script src="${src}" defer></script>`).join('\n')}
<script type="module" src="/lang.js"></script>
${script ? `<script type="module" src="${esc(script)}"></script>\n` : ''}${user ? `<meta name="lantern-csrf" content="${esc(user.csrf)}">\n` : ''}</head>
<body class="${esc(bodyClass)}"${attrs}>
${header}
${body}
<ui-footer languages="${FOOTER_LANGUAGES}"${landing ? ' language-path' : ''}></ui-footer>
</body>
</html>`
}

const HERO_LANTERN = `<svg class="hero-lantern" viewBox="0 0 240 320" width="240" height="320" aria-hidden="true" focusable="false">
  <defs>
    <radialGradient id="glow" cx="50%" cy="58%" r="50%"><stop offset="0" stop-color="#ffd27a" stop-opacity=".95"/><stop offset=".45" stop-color="#f6a43a" stop-opacity=".35"/><stop offset="1" stop-color="#f6a43a" stop-opacity="0"/></radialGradient>
    <linearGradient id="flame" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#ff9d2e"/><stop offset=".6" stop-color="#ffd36b"/><stop offset="1" stop-color="#fff4cf"/></linearGradient>
    <linearGradient id="glass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe7b0" stop-opacity=".28"/><stop offset="1" stop-color="#ffb347" stop-opacity=".18"/></linearGradient>
  </defs>
  <circle class="halo" cx="120" cy="185" r="120" fill="url(#glow)"/>
  <path d="M120 18c-14 0-22 9-22 20v8h44v-8c0-11-8-20-22-20z" fill="none" stroke="#e9c27a" stroke-width="6" stroke-linecap="round"/>
  <path d="M78 58h84l-8 22H86z" fill="#2a2550" stroke="#e9c27a" stroke-width="4" stroke-linejoin="round"/>
  <rect x="84" y="80" width="72" height="150" rx="14" fill="url(#glass)" stroke="#e9c27a" stroke-width="4"/>
  <path d="M120 84v142M96 84v142M144 84v142" stroke="#e9c27a" stroke-opacity=".35" stroke-width="2"/>
  <path class="flame" d="M120 128c12 16 20 28 20 42a20 20 0 0 1-40 0c0-14 8-26 20-42z" fill="url(#flame)"/>
  <path d="M74 230h92l-6 18H80z" fill="#2a2550" stroke="#e9c27a" stroke-width="4" stroke-linejoin="round"/>
</svg>`

/**
 * The landing page's card (public/ui/landing.css, `.ui-card`). Signed out: sign in, and creating an account while this
 * server takes new ones. Signed in (`user`): Enter Lantern, a form POST that records the date and opens the app.
 */
function card({ user, canSignUp }) {
  if (user) {
    return `<div class="ui-card">
    <h2 class="ui-card-title">${esc(t('signin.card.title'))}</h2>
    <p class="ui-card-text">${esc(t('landing.enter.text'))}</p>
    <form method="post" action="/enter" class="enter-form"><input type="hidden" name="csrf" value="${esc(user.csrf)}"><button class="ui-btn ui-btn-primary ui-card-enter">${esc(t('landing.enter.button'))}</button></form>
  </div>`
  }
  return `<div class="ui-card">
    <h2 class="ui-card-title">${esc(t('signin.card.title'))}</h2>
    <p class="ui-card-text">${rich(t('signin.card.intro'))}</p>
    <a class="ui-btn ui-btn-primary" href="${esc(signInHref('/app'))}" rel="nofollow">${esc(t('auth.signin.button'))}</a>
    ${canSignUp ? `<p class="ui-card-alt">${esc(t('signin.card.new'))} <a href="${esc(signInHref('/app', '/signup'))}" rel="nofollow">${esc(t('signin.card.create'))}</a></p>` : `<p class="ui-card-text ui-card-small">${esc(t('auth.signup.closed_card'))}</p>`}
  </div>`
}

/**
 * The landing page: `/` (English) and `/<code>/` for people who are signed out or never entered, and `/about`,
 * `/<code>/about` for anyone. `files`: whether files can be attached (FILES_ENABLED).
 */
export function landingPage({ user = null, files = false, canSignUp = false }) {
  const cats = CATEGORIES.map((c) => `<li class="cat cat-${esc(c.id)}"><span class="cat-icon" aria-hidden="true">${c.icon}</span><h3>${esc(t(`cat.${c.id}.name`))}</h3><p>${esc(t(`cat.${c.id}.hint`))}</p></li>`).join('')
  const faq = ['will', 'read', 'forget', 'lost_card', 'holiday', ...(files ? ['files'] : [])].map((k) => `<details><summary>${esc(t(`landing.faq.${k}.q`))}</summary><p>${esc(t(`landing.faq.${k}.a`))}</p></details>`).join('')
  return layout({
    title: t('landing.meta.title'),
    landing: true,
    user,
    bodyClass: 'landing',
    body: `<main class="ui-landing">
<section class="ui-landing-hero hero">
  <div class="hero-text">
    <p class="eyebrow">${esc(t('landing.hero.eyebrow'))}</p>
    <h1>${rich(t('landing.hero.title'))}</h1>
    <p class="lead">${esc(t('landing.hero.lead'))}</p>
    <p class="cta-row"><a class="button big ghost" href="#how">${esc(t('landing.cta.how'))}</a></p>
    <p class="note">${esc(t('landing.hero.note'))}</p>
  </div>
  <div class="hero-side">${HERO_LANTERN}</div>
</section>

<aside class="ui-landing-signin" id="signin">
  ${card({ user, canSignUp })}
</aside>

<div class="ui-landing-sections">
<section class="ui-landing-section what" id="what">
  <div class="questions">
    <h2>${esc(t('landing.questions.title'))}</h2>
    <ul class="bubbles">${['q1', 'q2', 'q3', 'q4', 'q5'].map((q) => `<li>${esc(t(`landing.questions.${q}`))}</li>`).join('')}</ul>
    <p class="lead">${esc(t('landing.questions.lead'))}</p>
  </div>
  <div class="include">
    <h2>${esc(t('landing.include.title'))}</h2>
    <p class="lead">${esc(t('landing.include.lead'))}</p>
    <ul class="cats">${cats}</ul>
  </div>
</section>

<section class="ui-landing-section how" id="how">
  <h2>${esc(t('landing.how.title'))}</h2>
  <ol class="steps">
    ${[1, 2, 3].map((n) => `<li><span class="step-n" aria-hidden="true">${n}</span><h3>${esc(t(`landing.how.step${n}.title`))}</h3><p>${esc(t(`landing.how.step${n}.text`))}</p></li>`).join('')}
  </ol>
  <div class="rhythm">
    <h2>${esc(t('landing.rhythm.title'))}</h2>
    <p class="lead">${esc(t('landing.rhythm.lead'))}</p>
    <ol class="timeline">
      ${['checkin', 'grace', 'waiting', 'open'].map((k) => `<li class="tl-${k}"><h3>${esc(t(`landing.rhythm.${k}.title`))}</h3><p>${esc(t(`landing.rhythm.${k}.text`))}</p></li>`).join('')}
    </ol>
  </div>
</section>

<section class="ui-landing-section security" id="security">
  <div class="security-head">
    <h2>${esc(t('landing.security.title'))}</h2>
    <p class="lead">${esc(t('landing.security.lead'))}</p>
  </div>
  <div class="split-card" aria-hidden="true">
    <div class="half half-a"><span>${esc(t('landing.security.half_card'))}</span></div>
    <div class="half half-b"><span>${esc(t('landing.security.half_lantern'))}</span></div>
  </div>
  <ul class="points">
    ${['halves', 'early', 'emails', 'control'].map((k) => `<li><h3>${esc(t(`landing.security.${k}.title`))}</h3><p>${esc(t(`landing.security.${k}.text`))}</p></li>`).join('')}
  </ul>
</section>

<section class="ui-landing-section faq" id="faq">
  <h2>${esc(t('landing.faq.title'))}</h2>
  ${faq}
  <div class="final">
    <h2>${esc(t('landing.final.title'))}</h2>
    <p class="lead">${esc(t('landing.final.text'))}</p>
    <p><a class="button big" href="#signin">${esc(user ? t('landing.enter.button') : t('landing.cta.start'))}</a></p>
  </div>
</section>
</div>
</main>`,
  })
}

/**
 * The app (/app) and a trusted person's page (/k/<id>): public/app.js fills <main>. The owner's app has Settings: Lantern has no left panel, so the foot (<ui-sidebar-foot>: About, Settings,
 * User guide, theme) sits at the bottom of the page, in #app-foot, which public/app.js fills (syncFoot): with Settings, which
 * opens this <ui-dialog> (filled with Lantern's own options), only while the Lantern is unlocked; locked, just the guide's button.
 */
export function shellPage({ user, mode, contactId = '', signIn = '' }) {
  const owner = mode === 'owner'
  return layout({
    title: owner ? t('app.title') : t('held.title'),
    user,
    settings: owner,
    bodyClass: `app mode-${mode}`,
    script: '/app.js',
    data: { mode, contact: contactId, signin: signIn },
    body: `<main id="app" class="app-main" aria-live="polite">
<noscript><p class="notice">${esc(t('app.noscript'))}</p></noscript>
<p class="loading">${esc(t('app.loading'))}</p>
</main>${owner ? `\n<div id="app-foot" class="app-foot"></div>\n<ui-dialog id="settings" size="wide" heading="${esc(t('settings.title'))}"></ui-dialog>` : ''}`,
  })
}

/**
 * The User guide as a page of its own, /guide: <ui-guide history> shows the topics, the topic being in the address after
 * the #. `title`: the compiled guide's own ("User guide · Lantern").
 */
export function guidePage({ user = null, title }) {
  return layout({
    title: t('settings.guide.title'),
    fullTitle: title,
    user,
    guide: true,
    bodyClass: 'page guide-page',
    body: `<main class="narrow-page">
<h1>${esc(t('settings.guide.title'))}</h1>
<ui-guide history></ui-guide>
</main>`,
  })
}

/** The check-in page an email links to: a button, so a link checker that follows links checks nobody in. */
export function checkinPage({ vaultId, token, state, ownerName }) {
  return layout({
    title: t('checkin.title'),
    bodyClass: 'page',
    body: `<main class="narrow-page">
<h1>${esc(t('checkin.title'))}</h1>
<p>${esc(state === 'open' ? t('checkin.open_text', { name: ownerName }) : t('checkin.text', { name: ownerName }))}</p>
<form method="post" action="/checkin">
  <input type="hidden" name="v" value="${esc(vaultId)}">
  <input type="hidden" name="t" value="${esc(token)}">
  <button class="button big">${esc(state === 'open' ? t('checkin.close_button') : t('checkin.button'))}</button>
</form>
<p class="hint">${esc(t('checkin.hint'))}</p>
</main>`,
  })
}

/** A page with a title, one paragraph and a way back. */
export function messagePage({ title, message, status = 200, user = null, back = null }) {
  const lang = currentLanguage()
  return {
    status,
    html: layout({
      title,
      user,
      bodyClass: 'page',
      body: `<main class="narrow-page"><h1>${esc(title)}</h1><p>${esc(message)}</p><p><a href="${esc(back || (user ? '/app' : landingPath(lang)))}">${esc(t('common.back'))}</a></p></main>`,
    }),
  }
}

/**
 * The error page: 404 "Page not found" or 500 "Something went wrong", in the app's
 * look and the request's language, with a link to the home page. Its words are ui/error.js's, which fills them again in
 * the browser; no detail of the error is ever shown.
 */
export function errorPage({ status = 404, user = null }) {
  const kind = status >= 500 ? 500 : 404
  const [title, text] = kind === 500 ? [t('common.error_title'), t('common.internal_error')] : [t('common.not_found_title'), t('common.not_found')]
  return layout({
    title,
    user,
    error: kind,
    bodyClass: 'ui-error-page',
    body: `<main class="ui-error">
<h1 data-ui-error-title>${esc(title)}</h1>
<p data-ui-error-text>${esc(text)}</p>
<p><a href="${esc(user ? '/app' : landingPath(currentLanguage()))}" data-ui-error-home>${esc(t('common.go_home'))}</a></p>
</main>`,
  })
}

// ---- accounts (server/auth.js)

const input = (name, label, { type = 'text', value = '', autocomplete = 'off', extra = '', id = `auth-${name}` } = {}) =>
  `<p class="auth-field"><label for="${id}">${esc(label)}</label><input id="${id}" name="${name}" type="${type}" value="${esc(value)}" autocomplete="${autocomplete}" required ${extra}></p>`
const newPassword = (name = 'password') => input(name, t('auth.password.new'), { type: 'password', autocomplete: 'new-password', extra: `minlength="${MIN_PASSWORD}" maxlength="${MAX_PASSWORD}" aria-describedby="auth-${name}-hint"` })
  + `<p class="hint" id="auth-${name}-hint">${esc(t('auth.password.hint', { count: MIN_PASSWORD }))}</p>`
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${esc(value)}">`
const problem = (error) => (error ? `<p class="notice" role="alert">${esc(error)}</p>` : '')
const link = (href, words) => `<a href="${esc(href)}">${esc(words)}</a>`
const form = (action, fields, button) => `<form method="post" action="${action}" class="auth-form">${fields}<p><button class="button big">${esc(button)}</button></p></form>`
const authPage = (title, body, user = null) => layout({ title, user, bodyClass: 'page auth-page', body: `<main class="narrow-page">\n<h1>${esc(title)}</h1>\n${body}\n</main>` })

export function signInPage({ next = '/app', email = '', error = '', canSignUp = false }) {
  return authPage(t('auth.signin.title'), `${problem(error)}${form('/signin', hidden('next', next) + hidden('tz', '')
    + input('email', t('auth.email'), { type: 'email', value: email, autocomplete: 'username' })
    + input('password', t('auth.password'), { type: 'password', autocomplete: 'current-password' }), t('auth.signin.button'))}
<p>${link('/forgot', t('auth.forgot.link'))}</p>${canSignUp ? `\n<p>${esc(t('signin.card.new'))} ${link(signInHref(next, '/signup'), t('signin.card.create'))}</p>` : ''}`)
}

export function signUpPage({ next = '/app', name = '', email = '', error = '', needCode = false }) {
  return authPage(t('auth.signup.title'), `${problem(error)}${form('/signup', hidden('next', next) + hidden('tz', '') + hidden('lang', currentLanguage())
    + (needCode ? input('code', t('auth.signup.code')) + `<p class="hint">${esc(t('auth.signup.code_hint'))}</p>` : '')
    + input('name', t('auth.name'), { value: name, autocomplete: 'name', extra: 'maxlength="100"' })
    + input('email', t('auth.email'), { type: 'email', value: email, autocomplete: 'username', extra: 'maxlength="254"' })
    + newPassword(), t('auth.signup.button'))}
<p>${link(signInHref(next), t('auth.signin.have_account'))}</p>`)
}

export const signUpClosedPage = ({ next = '/app' } = {}) => authPage(t('auth.signup.title'), `<p>${esc(t('auth.signup.closed'))}</p>\n<p>${link(signInHref(next), t('auth.signin.button'))}</p>`)

export const checkMailPage = ({ email }) => authPage(t('auth.check_mail.title'), `<p>${esc(t('auth.check_mail.text', { email }))}</p>\n<p>${link(signInHref('/app'), t('auth.signin.button'))}</p>`)

export function verifyPage({ token, next = '/app', email, error = '' }) {
  return authPage(t('auth.verify.title'), `${problem(error)}<p>${esc(t('auth.verify.text', { email }))}</p>
${form('/verify', hidden('token', token) + hidden('next', next) + input('password', t('auth.password'), { type: 'password', autocomplete: 'current-password' }), t('auth.verify.button'))}
<p>${link('/forgot', t('auth.forgot.link'))}</p>`)
}

export function forgotPage({ mail = true, error = '', sent = '' }) {
  if (!mail) return authPage(t('auth.forgot.title'), `<p>${esc(t('auth.forgot.no_mail'))}</p>\n<p>${link(signInHref('/app'), t('auth.signin.button'))}</p>`)
  if (sent) return authPage(t('auth.forgot.title'), `<p>${esc(t('auth.forgot.sent', { email: sent }))}</p>\n<p>${link(signInHref('/app'), t('auth.signin.button'))}</p>`)
  return authPage(t('auth.forgot.title'), `${problem(error)}<p>${esc(t('auth.forgot.text'))}</p>
${form('/forgot', input('email', t('auth.email'), { type: 'email', autocomplete: 'username' }), t('auth.forgot.button'))}`)
}

export const resetPage = ({ token, error = '' }) => authPage(t('auth.reset.title'), `${problem(error)}${form('/reset', hidden('token', token) + newPassword(), t('auth.reset.button'))}`)
export const resetDonePage = () => authPage(t('auth.reset.title'), `<p>${esc(t('auth.reset.done'))}</p>\n<p>${link(signInHref('/app'), t('auth.signin.button'))}</p>`)
export const linkExpiredPage = () => authPage(t('auth.expired.title'), `<p>${esc(t('auth.expired.text'))}</p>\n<p>${link(signInHref('/app'), t('auth.signin.button'))}</p>`)

/** The Account page: the person's name, password, and deleting the account with their Lantern. */
export function accountPage({ user, profile, saved = '', error = '' }) {
  const csrf = hidden('csrf', user.csrf)
  const done = saved === 'password' ? t('auth.account.password_saved') : saved === 'profile' ? t('auth.account.saved') : ''
  return authPage(t('auth.account.title'), `${problem(error)}${done ? `<p class="notice" role="status">${esc(done)}</p>` : ''}
<p class="hint">${esc(profile.email)}</p>
${form('/account', csrf + input('name', t('auth.name'), { value: profile.name, autocomplete: 'name', extra: 'maxlength="100"' }), t('auth.account.save'))}
<h2>${esc(t('auth.account.password_title'))}</h2>
${form('/account/password', csrf + `<input type="hidden" autocomplete="username" value="${esc(profile.email)}">` + input('current', t('auth.account.current'), { type: 'password', autocomplete: 'current-password' }) + newPassword(), t('auth.account.password_button'))}
<h2>${esc(t('auth.account.delete_title'))}</h2>
<p>${esc(t('auth.account.delete_text'))}</p>
${form('/account/delete', csrf + input('current', t('auth.account.current'), { type: 'password', autocomplete: 'current-password', id: 'auth-delete' }) + `<p><label class="check"><input type="checkbox" name="confirm" value="yes" required> ${esc(t('auth.account.delete_check'))}</label></p>`, t('auth.account.delete_button'))}
<p><a href="/app">${esc(t('common.back'))}</a></p>`, user)
}
