// <ui-account-menu>: the signed-in person's menu (Account, Sign out).
(function () {
  'use strict';
  if (typeof customElements === 'undefined' || customElements.get('ui-account-menu')) return;

  // [Account, Sign out]; the button's accessible name is "<Account>: <name>"
  var TEXT = {
    en: ['Account', 'Sign out'],
    es: ['Cuenta', 'Cerrar sesión'],
    fr: ['Compte', 'Se déconnecter'],
    pt: ['Conta', 'Sair'],
    it: ['Account', 'Esci'],
    de: ['Konto', 'Abmelden'],
    sv: ['Konto', 'Logga ut'],
    da: ['Konto', 'Log ud'],
    hi: ['खाता', 'साइन आउट करें'],
    pl: ['Konto', 'Wyloguj się'],
  };

  var PERSON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">'
    + '<circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="1.8"/>'
    + '<path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  function pageLang() {
    var lang = String(document.documentElement.getAttribute('lang') || '').toLowerCase().split(/[-_]/)[0];
    return TEXT[lang] ? lang : 'en';
  }

  var menus = [];
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(function () { menus.forEach(function (m) { m.uiDraw(); }); })
      .observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  }
  // A press or tap outside closes the menu. pointerdown as well as click: iOS Safari sends no click for a tap on a
  // plain (not clickable) area, so the menu would stay open.
  function closeOutside(e) {
    menus.forEach(function (m) { if (!m.contains(e.target)) m.uiClose(false); });
  }
  document.addEventListener('click', closeOutside);
  document.addEventListener('pointerdown', closeOutside);
  var seq = 0;

  customElements.define('ui-account-menu', class extends HTMLElement {
    static get observedAttributes() {
      return ['account-href', 'account-name', 'signout-href', 'signout-method', 'signout-csrf', 'variant'];
    }

    connectedCallback() {
      if (!this.uiBuilt) this.uiBuild();
      this.uiDraw();
      if (menus.indexOf(this) === -1) menus.push(this);
    }
    disconnectedCallback() {
      var i = menus.indexOf(this);
      if (i !== -1) menus.splice(i, 1);
      if (this.uiBuilt) this.uiClose(false);
    }
    attributeChangedCallback() { if (this.uiBuilt) this.uiDraw(); }

    uiBuild() {
      var self = this, id = 'acm-' + (++seq);
      this.uiBuilt = true;

      var wrap = el('div', 'acm');
      var button = el('button', 'acm-btn');
      button.type = 'button';
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-controls', id + '-menu');
      var avatar = el('span', 'acm-avatar');
      avatar.setAttribute('aria-hidden', 'true');
      var shown = el('span', 'acm-name');
      button.appendChild(avatar); button.appendChild(shown);

      // The panel holds the name (a label, outside the menu's items) and the menu with its two items.
      var panel = el('div', 'acm-panel');
      panel.hidden = true;
      var who = el('p', 'acm-who');
      who.id = id + '-who';
      var menu = el('div', 'acm-menu');
      menu.id = id + '-menu';
      menu.setAttribute('role', 'menu');
      var account = el('a', 'acm-item acm-account');
      account.setAttribute('role', 'menuitem');
      account.tabIndex = -1;
      var out = el('button', 'acm-item acm-signout');
      out.type = 'button';
      out.setAttribute('role', 'menuitem');
      out.tabIndex = -1;
      menu.appendChild(account); menu.appendChild(out);
      panel.appendChild(who); panel.appendChild(menu);
      wrap.appendChild(button); wrap.appendChild(panel);
      this.appendChild(wrap);

      this.uiWrap = wrap; this.uiButton = button; this.uiAvatar = avatar; this.uiShown = shown;
      this.uiPanel = panel; this.uiWho = who; this.uiMenuEl = menu; this.uiAccountItem = account; this.uiOut = out;
      var items = [account, out];

      function open(focusLast) {
        panel.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        items[focusLast ? items.length - 1 : 0].focus();
      }
      button.addEventListener('click', function () {
        if (panel.hidden) open(false); else self.uiClose(false);
      });
      button.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(e.key === 'ArrowUp'); }
      });
      menu.addEventListener('keydown', function (e) {
        var i = items.indexOf(document.activeElement);
        if (e.key === 'Escape') { e.preventDefault(); self.uiClose(true); }
        else if (e.key === 'Tab') self.uiClose(false);
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
        } else if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault();
          items[e.key === 'Home' ? 0 : items.length - 1].focus();
        } else if (e.key === ' ' && document.activeElement === account) {
          e.preventDefault();
          account.click();
        }
      });
      wrap.addEventListener('focusout', function (e) {
        if (e.relatedTarget && !wrap.contains(e.relatedTarget)) self.uiClose(false);
      });
      account.addEventListener('click', function () { self.uiClose(false); });
      out.addEventListener('click', function () { self.uiClose(false); self.uiSignOut(); });
    }

    uiClose(focus) {
      if (!this.uiPanel || this.uiPanel.hidden) return;
      this.uiPanel.hidden = true;
      this.uiButton.setAttribute('aria-expanded', 'false');
      if (focus) this.uiButton.focus();
    }

    uiSignOut() {
      var href = this.getAttribute('signout-href');
      var ev = new CustomEvent('ui-sign-out', { bubbles: true, cancelable: true });
      if (!this.dispatchEvent(ev) || !href) return;
      if (String(this.getAttribute('signout-method') || '').toLowerCase() === 'post') {
        var form = document.createElement('form');
        form.method = 'post'; form.action = href; form.hidden = true;
        var csrf = this.getAttribute('signout-csrf');
        if (csrf) {
          var field = document.createElement('input');
          field.type = 'hidden'; field.name = 'csrf'; field.value = csrf;
          form.appendChild(field);
        }
        document.body.appendChild(form);
        form.submit();
      } else {
        location.assign(href);
      }
    }

    uiDraw() {
      var lang = pageLang(), s = TEXT[lang];
      var href = this.getAttribute('account-href');
      var name = String(this.getAttribute('account-name') || '').trim();
      var icon = this.getAttribute('variant') === 'icon';
      this.uiWrap.hidden = !href;
      if (!href) this.uiClose(false);

      this.uiButton.setAttribute('aria-label', name ? s[0] + ': ' + name : s[0]);
      this.uiButton.title = name || s[0];
      var initial = !icon && name ? Array.from(name)[0].toLocaleUpperCase(lang) : '';
      if (initial) this.uiAvatar.textContent = initial;
      else if (!this.uiAvatar.querySelector('svg')) this.uiAvatar.innerHTML = PERSON;
      this.uiAvatar.classList.toggle('acm-initial', !!initial);
      this.uiShown.textContent = icon ? '' : name;
      this.uiShown.hidden = icon || !name;

      this.uiWho.textContent = name;
      this.uiWho.hidden = !name;
      if (name) { this.uiMenuEl.setAttribute('aria-labelledby', this.uiWho.id); this.uiMenuEl.removeAttribute('aria-label'); }
      else { this.uiMenuEl.removeAttribute('aria-labelledby'); this.uiMenuEl.setAttribute('aria-label', s[0]); }
      this.uiAccountItem.textContent = s[0];
      if (href) this.uiAccountItem.setAttribute('href', href); else this.uiAccountItem.removeAttribute('href');
      this.uiOut.textContent = s[1];
    }
  });

  function el(tag, cls) { var e = document.createElement(tag); e.className = cls; return e; }
})();
