// <ui-settings>: the button that opens the Settings dialog.
(function () {
  'use strict';
  if (typeof customElements === 'undefined' || customElements.get('ui-settings')) return;

  // [Settings] (ux.md)
  var TEXT = {
    en: ['Settings'],
    es: ['Ajustes'],
    fr: ['Paramètres'],
    pt: ['Configurações'],
    it: ['Impostazioni'],
    de: ['Einstellungen'],
    sv: ['Inställningar'],
    da: ['Indstillinger'],
    hi: ['सेटिंग्स'],
    pl: ['Ustawienia'],
  };

  var GEAR = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">'
    + '<circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/>'
    + '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"'
    + ' fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function pageLang() {
    var lang = String(document.documentElement.getAttribute('lang') || '').toLowerCase().split(/[-_]/)[0];
    return TEXT[lang] ? lang : 'en';
  }

  var entries = [];
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(function () { entries.forEach(function (s) { s.uiDraw(); }); })
      .observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  }
  // aria-expanded follows the <ui-dialog> the entry opens.
  function follow(e) {
    var id = e.target && e.target.id;
    if (!id) return;
    entries.forEach(function (s) {
      if (s.getAttribute('for') === id) s.uiButton.setAttribute('aria-expanded', String(e.type === 'ui-dialog-open'));
    });
  }
  document.addEventListener('ui-dialog-open', follow);
  document.addEventListener('ui-dialog-close', follow);

  customElements.define('ui-settings', class extends HTMLElement {
    static get observedAttributes() { return ['for', 'variant']; }

    connectedCallback() {
      if (!this.uiBuilt) this.uiBuild();
      this.uiDraw();
      if (entries.indexOf(this) === -1) entries.push(this);
    }
    disconnectedCallback() {
      var i = entries.indexOf(this);
      if (i !== -1) entries.splice(i, 1);
    }
    attributeChangedCallback() { if (this.uiBuilt) this.uiDraw(); }

    uiBuild() {
      var self = this;
      this.uiBuilt = true;
      var button = el('button', 'gls-btn');
      button.type = 'button';
      button.setAttribute('aria-haspopup', 'dialog');
      var icon = el('span', 'gls-icon');
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = GEAR;
      var label = el('span', 'gls-label');
      button.appendChild(icon); button.appendChild(label);
      this.appendChild(button);
      this.uiButton = button; this.uiLabel = label;
      button.addEventListener('click', function () { self.uiActivate(); });
    }

    // Opens the dialog named by for; otherwise tells the app.
    uiActivate() {
      var id = this.getAttribute('for');
      var target = id ? document.getElementById(id) : null;
      if (!target) {
        if (id) console.warn('ui-settings: no element with id "' + id + '"; dispatching ui-settings-open instead');
        this.dispatchEvent(new CustomEvent('ui-settings-open', { bubbles: true }));
        return;
      }
      this.uiButton.focus(); // the dialog gives focus back here when it closes (Safari does not focus a clicked button)
      if (typeof target.open === 'function') {
        target.open(); // <ui-dialog>
      } else if (typeof target.showModal === 'function' && !target.open) {
        var button = this.uiButton;
        target.showModal(); // a native <dialog>
        button.setAttribute('aria-expanded', 'true');
        target.addEventListener('close', function () { button.setAttribute('aria-expanded', 'false'); }, { once: true });
      }
    }

    uiDraw() {
      var s = TEXT[pageLang()], id = this.getAttribute('for');
      var target = id ? document.getElementById(id) : null;
      this.uiLabel.textContent = s[0];
      this.uiButton.title = this.getAttribute('variant') === 'icon' ? s[0] : '';
      if (id) this.uiButton.setAttribute('aria-controls', id); else this.uiButton.removeAttribute('aria-controls');
      var open = !!(target && (target.isOpen === true || target.open === true));
      if (id) this.uiButton.setAttribute('aria-expanded', String(open)); else this.uiButton.removeAttribute('aria-expanded');
    }
  });

  function el(tag, cls) { var e = document.createElement(tag); e.className = cls; return e; }
})();
