// <ui-sidebar-foot>: About, User guide, Settings and the theme button.
(function () {
  'use strict';
  if (typeof customElements === 'undefined' || customElements.get('ui-sidebar-foot')) return;

  // [About, Theme, Light, Dark, System]
  var TEXT = {
    en: ['About', 'Theme', 'Light', 'Dark', 'System'],
    es: ['Acerca de', 'Tema', 'Claro', 'Oscuro', 'Sistema'],
    fr: ['À propos', 'Thème', 'Clair', 'Sombre', 'Système'],
    pt: ['Sobre', 'Tema', 'Claro', 'Escuro', 'Sistema'],
    it: ['Info', 'Tema', 'Chiaro', 'Scuro', 'Sistema'],
    de: ['Über', 'Design', 'Hell', 'Dunkel', 'System'],
    sv: ['Om', 'Tema', 'Ljust', 'Mörkt', 'System'],
    da: ['Om', 'Tema', 'Lyst', 'Mørkt', 'System'],
    hi: ['परिचय', 'थीम', 'हल्का', 'गहरा', 'सिस्टम'],
    pl: ['O aplikacji', 'Motyw', 'Jasny', 'Ciemny', 'System'],
  };
  var NS = 'http://www.w3.org/2000/svg';
  var ICONS = {
    about: 'M12 11v5M12 8h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
    light: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
    dark: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
    system: 'M3 5h18v11H3zM8 20h8M12 16v4',
  };

  function pageLang() {
    var lang = String(document.documentElement.getAttribute('lang') || '').toLowerCase().split(/[-_]/)[0];
    return TEXT[lang] ? lang : 'en';
  }
  function icon(name, size) {
    var s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size);
    s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
    p.setAttribute('d', ICONS[name]); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.7'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
    s.appendChild(p);
    return s;
  }
  function mode(v) { return v === 'light' || v === 'dark' ? v : 'system'; }

  customElements.define('ui-sidebar-foot', class extends HTMLElement {
    static get observedAttributes() { return ['about-href', 'settings-for', 'theme', 'effective', 'guide-src', 'guide-label']; }

    connectedCallback() {
      if (!this.uiBuilt) {
        this.uiBuilt = true;
        var self = this, grid = document.createElement('div');
        grid.className = 'sbf';
        this.uiAbout = document.createElement('a');
        this.uiAbout.className = 'sbf-about';
        this.uiGuide = document.createElement('ui-guide');
        this.uiGuide.setAttribute('launcher', ''); this.uiGuide.setAttribute('compact', '');
        this.uiGuide.className = 'sbf-guide';
        this.uiSettings = document.createElement('ui-settings');
        this.uiSettings.className = 'sbf-settings';
        this.uiTheme = document.createElement('button');
        this.uiTheme.type = 'button'; this.uiTheme.className = 'sbf-theme';
        this.uiTheme.addEventListener('click', function () { self.dispatchEvent(new CustomEvent('ui-theme-cycle', { bubbles: true })); });
        grid.appendChild(this.uiAbout); grid.appendChild(this.uiGuide); grid.appendChild(this.uiSettings); grid.appendChild(this.uiTheme);
        this.appendChild(grid);
        new MutationObserver(function () { self.uiDraw(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
      }
      this.uiDraw();
    }
    attributeChangedCallback() { if (this.uiBuilt) this.uiDraw(); }

    uiDraw() {
      var s = TEXT[pageLang()], self = this;
      this.uiAbout.setAttribute('href', this.getAttribute('about-href') || '/about');
      this.uiAbout.textContent = '';
      var ic = document.createElement('span');
      ic.className = 'sbf-ic';
      ic.appendChild(icon('about', '16'));
      this.uiAbout.appendChild(ic);
      this.uiAbout.appendChild(document.createTextNode(s[0]));
      var f = this.getAttribute('settings-for');
      if (f) this.uiSettings.setAttribute('for', f); else this.uiSettings.removeAttribute('for');
      var g = this.uiGuide;
      [['guide-src', 'src'], ['guide-label', 'label']].forEach(function (m) {
        if (self.hasAttribute(m[0])) { if (g.getAttribute(m[1]) !== self.getAttribute(m[0])) g.setAttribute(m[1], self.getAttribute(m[0])); }
        else if (g.hasAttribute(m[1])) g.removeAttribute(m[1]);
      });
      var m = mode(this.getAttribute('theme')), eff = this.getAttribute('effective') === 'dark' ? s[3] : s[2];
      var name = m === 'light' ? s[2] : m === 'dark' ? s[3] : s[4] + ' (' + eff + ')';
      var label = s[1] + ': ' + name;
      this.uiTheme.setAttribute('aria-label', label); this.uiTheme.setAttribute('title', label);
      this.uiTheme.textContent = '';
      this.uiTheme.appendChild(icon(m, '14'));
    }
  });
})();
