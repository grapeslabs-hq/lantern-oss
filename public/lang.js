// Saves a signed-in person's language pick. The footer's picker sets the ui_lang cookie and dispatches
// ui-language-change. For a signed-in person (the page then carries lantern-csrf), the server first saves the choice to
// their account, so their emails follow it; the page reloads in the new language whatever the answer. Signed out, the
// footer does the rest itself (the landing page goes to the language's address, other pages reload).
import { langHeaders } from './ui/i18n.js'

document.addEventListener('ui-language-change', (event) => {
  const csrf = document.querySelector('meta[name="lantern-csrf"]')?.content
  if (!csrf) return
  event.preventDefault()
  fetch('/api/language', {
    method: 'POST',
    headers: langHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' }),
    body: new URLSearchParams({ csrf, language: event.detail.lang }),
    signal: AbortSignal.timeout(4000),
  }).catch(() => {}).finally(() => window.location.reload())
})
