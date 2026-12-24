// <ui-footer languages="en es fr ..." [language-path]>: the language picker at the foot of every page. Choosing one sets
// the ui_lang cookie and dispatches a cancelable ui-language-change event (detail: { lang }); unless a listener calls
// preventDefault(), the page reloads, or with language-path (the landing page, one address per language) goes to /<code>/.
(function () {
  'use strict';
  if (typeof customElements === 'undefined' || customElements.get('ui-footer')) return;

  var NAMES = { en: 'English', es: 'Español', fr: 'Français', pt: 'Português', it: 'Italiano', de: 'Deutsch',
    sv: 'Svenska', da: 'Dansk', hi: 'हिन्दी', pl: 'Polski' };
  var LABEL = { en: 'Language', es: 'Idioma', fr: 'Langue', pt: 'Idioma', it: 'Lingua', de: 'Sprache', sv: 'Språk', da: 'Sprog', hi: 'भाषा', pl: 'Język' };

  function pageLang() {
    var lang = String(document.documentElement.getAttribute('lang') || '').toLowerCase().split(/[-_]/)[0];
    return NAMES[lang] ? lang : 'en';
  }

  function choose(footer, lang) {
    var secure = location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = 'ui_lang=' + lang + '; Path=/; Max-Age=31536000; SameSite=Lax' + secure;
    var ev = new CustomEvent('ui-language-change', { bubbles: true, cancelable: true, detail: { lang: lang } });
    if (!footer.dispatchEvent(ev)) return;
    if (!footer.hasAttribute('language-path')) { location.reload(); return; }
    // / is English, /<code>/... the others
    var rest = location.pathname.replace(/^\//, '');
    var first = rest.split('/')[0];
    if (NAMES[first] && rest.charAt(first.length) === '/') rest = rest.slice(first.length + 1);
    location.assign('/' + (lang === 'en' ? '' : lang + '/') + rest + location.search + location.hash);
  }

  customElements.define('ui-footer', class extends HTMLElement {
    connectedCallback() {
      if (this.querySelector('select')) return;
      var self = this;
      var langs = String(this.getAttribute('languages') || '').toLowerCase().split(/\s+/).filter(function (l) { return NAMES[l]; });
      if (langs.length < 2) return;
      var select = document.createElement('select');
      select.className = 'ftr-lang';
      select.setAttribute('aria-label', LABEL[pageLang()]);
      select.title = LABEL[pageLang()];
      langs.forEach(function (l) {
        var o = document.createElement('option');
        o.value = l; o.lang = l; o.textContent = NAMES[l];
        select.appendChild(o);
      });
      select.value = pageLang();
      select.addEventListener('change', function () { choose(self, select.value); });
      var footer = document.createElement('footer');
      footer.className = 'ftr';
      footer.appendChild(select);
      this.appendChild(footer);
    }
  });
})();
