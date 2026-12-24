// <ui-dialog>: a modal dialog.
(function () {
  'use strict';
  if (typeof customElements === 'undefined' || customElements.get('ui-dialog')) return;

  // [Close] (the close button's accessible name, as the Account window's)
  var TEXT = {
    en: ['Close'],
    es: ['Cerrar'],
    fr: ['Fermer'],
    pt: ['Fechar'],
    it: ['Chiudi'],
    de: ['Schließen'],
    sv: ['Stäng'],
    da: ['Luk'],
    hi: ['बंद करें'],
    pl: ['Zamknij'],
  };

  var CROSS = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">'
    + '<path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  var FOCUSABLE = 'a[href], button, input, select, textarea, summary, iframe, [contenteditable], [tabindex]';

  function pageLang() {
    var lang = String(document.documentElement.getAttribute('lang') || '').toLowerCase().split(/[-_]/)[0];
    return TEXT[lang] ? lang : 'en';
  }

  var dialogs = [], shown = [], seq = 0;
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(function () { dialogs.forEach(function (d) { d.uiLabel(); }); })
      .observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  }
  // The page does not scroll while any dialog is open.
  function lock() {
    var html = document.documentElement;
    if (shown.length) html.classList.add('ui-dialog-open'); else html.classList.remove('ui-dialog-open');
  }
  function forget(d) {
    var i = shown.indexOf(d);
    if (i === -1) return false;
    shown.splice(i, 1);
    lock();
    return true;
  }
  function giveBack(node) {
    if (node && node.isConnected !== false && typeof node.focus === 'function') node.focus();
  }

  var UIDialog = class extends HTMLElement {
    static get observedAttributes() { return ['heading', 'open']; }

    connectedCallback() {
      this.uiBuild();
      if (dialogs.indexOf(this) === -1) dialogs.push(this);
      this.uiSlots();
      this.uiLabel();
      this.uiSync();
    }
    disconnectedCallback() {
      var i = dialogs.indexOf(this);
      if (i !== -1) dialogs.splice(i, 1);
      if (!this.uiDialog || !forget(this)) return;
      // Removed while open: close without events; focus goes back unless the element was only moved.
      var self = this, opener = this.uiOpener;
      this.uiOpener = null;
      this.uiDialog.close();
      Promise.resolve().then(function () { if (!self.isConnected) giveBack(opener); });
    }
    attributeChangedCallback(name) {
      if (!this.uiDialog) return;
      if (name === 'heading') this.uiLabel(); else this.uiSync();
    }

    get isOpen() { return !!(this.uiDialog && this.uiDialog.open); }
    close() { this.removeAttribute('open'); }

    uiBuild() {
      if (this.uiDialog) return;
      var self = this, id = 'gldlg-' + (++seq);
      var root = this.shadowRoot || this.attachShadow({ mode: 'open' });

      var dialog = part('dialog', 'dialog');
      dialog.setAttribute('aria-labelledby', id + '-h');
      var frame = part('div', 'frame');
      var header = part('div', 'header');
      var heading = part('h2', 'heading');
      heading.id = id + '-h';
      heading.setAttribute('tabindex', '-1');
      var close = part('button', 'close');
      close.type = 'button';
      close.innerHTML = CROSS;
      var body = part('div', 'body');
      body.appendChild(document.createElement('slot'));
      var footer = part('div', 'footer');
      var footerSlot = document.createElement('slot');
      footerSlot.setAttribute('name', 'footer');
      footer.appendChild(footerSlot);
      footer.hidden = true;
      header.appendChild(heading); header.appendChild(close);
      frame.appendChild(header); frame.appendChild(body); frame.appendChild(footer);
      dialog.appendChild(frame);
      root.appendChild(dialog);
      this.uiDialog = dialog; this.uiHeading = heading; this.uiCloseButton = close; this.uiFooter = footer;

      close.addEventListener('click', function () { self.close(); });
      // A click on the backdrop (outside the frame) closes it; a press that started inside (selecting text) does not.
      var downOutside = false;
      dialog.addEventListener('pointerdown', function (e) { downOutside = e.target === dialog; });
      dialog.addEventListener('click', function (e) {
        if (e.target === dialog && downOutside) self.close();
        downOutside = false;
      });
      // Escape (the native dialog closes itself), close() and the open attribute all end here.
      dialog.addEventListener('close', function () {
        if (dialog.open || !forget(self)) return;
        if (self.hasAttribute('open')) self.removeAttribute('open');
        var opener = self.uiOpener;
        self.uiOpener = null;
        giveBack(opener);
        self.dispatchEvent(new CustomEvent('ui-dialog-close', { bubbles: true }));
      });
      if (typeof MutationObserver !== 'undefined') {
        new MutationObserver(function () { self.uiSlots(); })
          .observe(this, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-ui-dialog-footer', 'slot'] });
      }
    }

    // Children with data-ui-dialog-footer go to the footer; the footer shows only when it holds something.
    uiSlots() {
      var any = false;
      for (var c = this.firstElementChild; c; c = c.nextElementSibling) {
        if (c.hasAttribute('data-ui-dialog-footer') && c.getAttribute('slot') !== 'footer') c.setAttribute('slot', 'footer');
        if (c.getAttribute('slot') === 'footer') any = true;
      }
      if (this.uiFooter && this.uiFooter.hidden === any) this.uiFooter.hidden = !any;
    }

    uiLabel() {
      if (!this.uiDialog) return;
      var s = TEXT[pageLang()];
      this.uiHeading.textContent = String(this.getAttribute('heading') || '');
      this.uiCloseButton.setAttribute('aria-label', s[0]);
      this.uiCloseButton.title = s[0];
    }

    // Opens or closes the native dialog to match the open attribute.
    uiSync() {
      var dialog = this.uiDialog;
      var want = this.hasAttribute('open') && this.isConnected;
      if (want && !dialog.open) {
        this.uiOpener = document.activeElement;
        this.uiLabel();
        if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
        shown.push(this);
        lock();
        this.uiFocus();
        this.dispatchEvent(new CustomEvent('ui-dialog-open', { bubbles: true }));
      } else if (!want && dialog.open && this.isConnected) {
        if (typeof dialog.close === 'function') dialog.close();
        else { dialog.removeAttribute('open'); dialog.dispatchEvent(new CustomEvent('close')); }
      }
    }

    // The child with autofocus, else the first focusable child outside the footer, else the heading.
    uiFocus() {
      var list = this.querySelectorAll(FOCUSABLE), first = null, auto = null;
      for (var i = 0; i < list.length; i++) {
        var n = list[i];
        if (n.disabled || n.getAttribute('tabindex') === '-1' || (n.getClientRects && !n.getClientRects().length)) continue;
        if (!auto && n.hasAttribute('autofocus')) auto = n;
        if (!first && !inFooter(this, n)) first = n;
      }
      (auto || first || this.uiHeading).focus();
    }
  };

  // el.open() opens; el.open = true (or '') / false opens or closes (React 19 assigns props that exist on the element).
  Object.defineProperty(UIDialog.prototype, 'open', {
    configurable: true,
    get: function () {
      var self = this;
      return this.uiOpenFn || (this.uiOpenFn = function () { self.setAttribute('open', ''); });
    },
    set: function (value) {
      if (typeof value === 'function') return;
      if (value || value === '') this.setAttribute('open', ''); else this.removeAttribute('open');
    },
  });

  customElements.define('ui-dialog', UIDialog);

  function inFooter(host, node) {
    for (var n = node; n && n !== host; n = n.parentNode) if (n.getAttribute && n.getAttribute('slot') === 'footer') return true;
    return false;
  }

  function part(tag, name) { var e = document.createElement(tag); e.setAttribute('part', name); return e; }
})();
