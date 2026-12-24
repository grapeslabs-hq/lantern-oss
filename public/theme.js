// The light or dark choice made with the theme button of the page's foot (<ui-sidebar-foot>): this browser's. Loaded in
// <head> without `defer`, so the stored choice shows before the first paint (the pages run under script-src 'self': no
// inline script). 'light' and 'dark' set html[data-ui-theme], 'system' removes it (the system's).
(function () {
  'use strict'
  var KEY = 'lantern-theme'
  var root = document.documentElement
  var valid = function (v) { return v === 'light' || v === 'dark' || v === 'system' }
  function saved() { try { var v = localStorage.getItem(KEY); return valid(v) ? v : null } catch (e) { return null } }
  function apply(mode) { if (mode === 'light' || mode === 'dark') root.setAttribute('data-ui-theme', mode); else root.removeAttribute('data-ui-theme') }
  window.lanternTheme = {
    saved: saved,
    apply: apply,
    /** What the page follows now: this browser's choice, else the system. */
    current: function () { return saved() || 'system' },
    /** light or dark: what the page shows now. */
    effective: function () {
      var m = this.current()
      return m === 'system' ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : m
    },
    save: function (mode) { try { localStorage.setItem(KEY, mode) } catch (e) { /* private mode: the choice lasts until the page closes */ } apply(mode) },
  }
  var own = saved()
  if (own) apply(own)
})()
