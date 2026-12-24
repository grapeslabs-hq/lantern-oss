// <ui-topbar>: the landing page's top bar. The page writes its logo and name (data-tpb="brand") and its section links
// (data-tpb="sections"); the bar adds the account icon (<ui-account-menu>, when account-href is set) and, on narrow
// screens, a button that opens the section links.
(function () {
  'use strict';
  if (typeof customElements === 'undefined' || customElements.get('ui-topbar')) return;

  var MENU = { en: 'Menu', es: 'Menú', fr: 'Menu', pt: 'Menu', it: 'Menu', de: 'Menü', sv: 'Meny', da: 'Menu', hi: 'मेन्यू', pl: 'Menu' };
  var FORWARD = ['account-href', 'account-name', 'signout-href', 'signout-method', 'signout-csrf'];
  var BARS = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">'
    + '<path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  function word() { return MENU[String(document.documentElement.getAttribute('lang') || '').toLowerCase().split(/[-_]/)[0]] || MENU.en; }

  customElements.define('ui-topbar', class extends HTMLElement {
    static get observedAttributes() { return FORWARD; }

    connectedCallback() {
      if (!this.uiBuilt) this.uiBuild();
      this.uiDraw();
    }
    attributeChangedCallback() { if (this.uiBuilt) this.uiDraw(); }

    uiBuild() {
      var self = this;
      this.uiBuilt = true;

      var account = document.createElement('ui-account-menu');
      account.setAttribute('variant', 'icon');
      this.uiAccount = account;

      var toggle = document.createElement('button');
      toggle.className = 'tpb-toggle';
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.innerHTML = BARS;
      this.uiToggle = toggle;

      this.appendChild(account);
      this.appendChild(toggle);

      function setOpen(open) {
        self.toggleAttribute('open', open);
        toggle.setAttribute('aria-expanded', String(open));
      }
      toggle.addEventListener('click', function () { setOpen(!self.hasAttribute('open')); });
      this.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && self.hasAttribute('open')) { setOpen(false); toggle.focus(); }
      });
      // a section link closes the narrow-screen menu; one open menu at a time with the account menu
      this.addEventListener('click', function (e) {
        var t = e.target && e.target.closest ? e.target : null;
        if (t && (t.closest('[data-tpb="sections"] a') || t.closest('ui-account-menu'))) setOpen(false);
      });
      // a tap anywhere else closes it (pointerdown: iOS Safari sends no click for a tap on a plain area)
      document.addEventListener('pointerdown', function (e) {
        if (self.hasAttribute('open') && !self.contains(e.target)) setOpen(false);
      });
    }

    uiDraw() {
      for (var i = 0; i < FORWARD.length; i++) {
        var v = this.getAttribute(FORWARD[i]);
        if (v === null) this.uiAccount.removeAttribute(FORWARD[i]);
        else if (this.uiAccount.getAttribute(FORWARD[i]) !== v) this.uiAccount.setAttribute(FORWARD[i], v);
      }
      this.uiToggle.setAttribute('aria-label', word());
      this.uiToggle.title = word();
    }
  });
})();
