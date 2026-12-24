// <ui-guide>: the User guide, in a dialog or in the page (guide/<code>.md, compiled by scripts/build-guide.mjs).
(function () {
  'use strict';
  if (typeof customElements === 'undefined' || customElements.get('ui-guide')) return;

  // [Back to topics, Loading, The guide could not be loaded, Try again, User guide]
  var TEXT = {
    en: ['Back to topics', 'Loading…', 'The guide could not be loaded.', 'Try again', 'User guide'],
    es: ['Volver a los temas', 'Cargando…', 'No se pudo cargar la guía.', 'Reintentar', 'Guía de uso'],
    fr: ['Retour aux sujets', 'Chargement…', 'Le guide n’a pas pu être chargé.', 'Réessayer', 'Guide d’utilisation'],
    pt: ['Voltar aos tópicos', 'Carregando…', 'Não foi possível carregar o guia.', 'Tentar de novo', 'Guia de uso'],
    it: ['Torna agli argomenti', 'Caricamento…', 'Impossibile caricare la guida.', 'Riprova', 'Guida'],
    de: ['Zurück zu den Themen', 'Wird geladen …', 'Das Handbuch konnte nicht geladen werden.', 'Erneut versuchen', 'Benutzerhandbuch'],
    sv: ['Tillbaka till ämnen', 'Laddar …', 'Guiden kunde inte laddas.', 'Försök igen', 'Användarguide'],
    da: ['Tilbage til emner', 'Indlæser …', 'Vejledningen kunne ikke indlæses.', 'Prøv igen', 'Brugervejledning'],
    hi: ['विषयों पर वापस', 'लोड हो रहा है…', 'गाइड लोड नहीं हो सकी।', 'फिर कोशिश करें', 'उपयोग गाइड'],
    pl: ['Wróć do tematów', 'Wczytywanie…', 'Nie udało się wczytać przewodnika.', 'Spróbuj ponownie', 'Przewodnik'],
  };

  var TAGS = { P: 1, UL: 1, OL: 1, LI: 1, H3: 1, STRONG: 1, EM: 1, CODE: 1, A: 1 };
  var cache = {};
  var elements = [];

  function pageLang() {
    var lang = String(document.documentElement.getAttribute('lang') || '').toLowerCase().split(/[-_]/)[0];
    return TEXT[lang] ? lang : 'en';
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // Copies the compiler's HTML into a fragment, keeping only the allowed tags and attributes.
  function clean(html) {
    var tpl = document.createElement('template');
    tpl.innerHTML = html;
    var out = document.createDocumentFragment();
    (function walk(from, to) {
      for (var n = from.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3) { to.appendChild(document.createTextNode(n.nodeValue)); continue; }
        if (n.nodeType !== 1 || !TAGS[n.tagName]) continue;
        var c = document.createElement(n.tagName.toLowerCase());
        var cls = n.getAttribute('class');
        if (cls && /^(glg-[a-z-]+ ?)+$/.test(cls)) c.className = cls;
        if (n.tagName === 'A') {
          var href = n.getAttribute('href') || '';
          var topic = n.getAttribute('data-ui-guide-topic');
          if (topic && /^[a-z][a-z0-9-]*$/.test(topic)) { c.setAttribute('href', '#' + topic); c.setAttribute('data-ui-guide-topic', topic); }
          else if (/^\/(?!\/)[^\s]*$/.test(href)) c.setAttribute('href', href);
          else { walk(n, to); continue; }
        }
        if (n.getAttribute('aria-hidden') === 'true') c.setAttribute('aria-hidden', 'true');
        walk(n, c);
        to.appendChild(c);
      }
    })(tpl.content, out);
    return out;
  }

  function bookIcon() {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '14'); s.setAttribute('height', '14');
    s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false'); s.setAttribute('class', 'glg-icon');
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', 'M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5zM4 5.5V21.5M8 7h8');
    p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', '1.7');
    p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
    s.appendChild(p);
    return s;
  }
  function narrow() { return typeof matchMedia !== 'undefined' && matchMedia('(max-width: 640px)').matches; }

  customElements.define('ui-guide', class extends HTMLElement {
    static get observedAttributes() { return ['topic', 'label']; }

    connectedCallback() {
      if (this.hasAttribute('launcher')) {
        if (!this.uiBuilt) {
          this.uiBuilt = true;
          var me = this;
          this.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('.glg-launch')) me.uiOpenDialog(''); });
        }
        if (elements.indexOf(this) === -1) elements.push(this);
        this.uiDrawLauncher();
        return;
      }
      if (!this.uiBuilt) {
        this.uiBuilt = true;
        this.uiState = 'idle'; // idle, loading, ready, failed
        var self = this;
        this.addEventListener('click', function (e) { self.uiClick(e); });
        if (typeof IntersectionObserver !== 'undefined') {
          this.uiObserver = new IntersectionObserver(function (entries) {
            var visible = entries.some(function (x) { return x.isIntersecting; });
            self.uiVisible(visible);
          });
        }
      }
      if (this.uiObserver) this.uiObserver.observe(this); else this.uiVisible(true);
      if (elements.indexOf(this) === -1) elements.push(this);
      if (this.hasAttribute('history')) this.uiFromHash();
    }
    disconnectedCallback() {
      if (this.hasAttribute('launcher') && this.uiDialog) { this.uiDialog.remove(); this.uiDialog = null; this.uiInner = null; }
      if (this.uiObserver) this.uiObserver.unobserve(this);
      this.uiStopRead();
      var i = elements.indexOf(this);
      if (i !== -1) elements.splice(i, 1);
    }
    attributeChangedCallback(name) {
      if (!this.uiBuilt) return;
      if (this.hasAttribute('launcher')) {
        if (name === 'label') this.uiDrawLauncher();
        return;
      }
      if (name === 'topic') this.uiDraw();
    }

    get topic() { return this.getAttribute('topic') || ''; }
    set topic(v) { if (v) this.setAttribute('topic', v); else this.removeAttribute('topic'); }
    /** Shows a topic, or the list with no argument. */
    show(id) {
      if (this.hasAttribute('launcher')) { this.uiOpenDialog(id || ''); return; }
      if (this.hasAttribute('history')) {
        var hash = id ? '#' + id : location.pathname + location.search;
        if (id) location.hash = id; else history.pushState(null, '', hash);
      }
      this.topic = id || '';
      this.uiDraw();
      if (id && this.hasAttribute('split') && !narrow()) this.uiMove('.glg-topic-btn[data-id="' + id + '"]');
      else if (id) this.uiMove('.glg-title'); else this.uiMove('.glg-topic-btn[data-id="' + this.uiLast + '"]', '.glg-topic-btn');
    }
    uiLabel() { return this.getAttribute('label') || TEXT[pageLang()][4]; }
    uiDrawLauncher() {
      var b = el('button', 'glg-topic-btn glg-launch');
      b.type = 'button';
      b.setAttribute('aria-haspopup', 'dialog');
      if (this.hasAttribute('compact')) b.appendChild(bookIcon());
      b.appendChild(el('span', 'glg-topic-name', this.uiLabel()));
      if (!this.hasAttribute('compact')) b.appendChild(el('span', 'glg-chev'));
      this.textContent = '';
      this.appendChild(b);
    }
    uiCopyAttrs(to) {
      var self = this;
      ['src'].forEach(function (a) {
        if (self.hasAttribute(a)) to.setAttribute(a, self.getAttribute(a)); else to.removeAttribute(a);
      });
    }
    /** launcher: opens the guide in a dialog of its own (over Settings), on a topic or on the list. */
    uiOpenDialog(id) {
      if (!customElements.get('ui-dialog')) { window.open(this.getAttribute('page') || '/guide', '_blank', 'noopener'); return; }
      if (!this.uiDialog) {
        var dlg = document.createElement('ui-dialog'), g = document.createElement('ui-guide');
        dlg.setAttribute('size', 'xl');
        dlg.className = 'glg-dialog';
        g.setAttribute('split', '');
        g.uiOwner = this;
        this.uiCopyAttrs(g);
        dlg.appendChild(g);
        document.body.appendChild(dlg);
        this.uiDialog = dlg; this.uiInner = g;
      }
      this.uiDialog.setAttribute('heading', this.uiLabel());
      this.uiCopyAttrs(this.uiInner);
      this.uiInner.show(id || '');
      this.uiDialog.open();
    }
    uiFromHash() {
      var self = this;
      var apply = function () { var id = location.hash.slice(1); self.topic = /^[a-z][a-z0-9-]*$/.test(id) ? id : ''; self.uiDraw(); };
      if (!this.uiHashBound) { this.uiHashBound = true; window.addEventListener('hashchange', apply); }
      apply();
    }

    uiVisible(visible) {
      if (visible === this.uiShown) return;
      this.uiShown = visible;
      if (!visible) { this.uiStopRead(); return; }
      this.dispatchEvent(new CustomEvent('ui-guide-open', { bubbles: true }));
      if (this.uiState === 'idle' || this.uiState === 'failed') this.uiLoad();
      this.uiStartRead();
    }

    uiUrl() {
      return (this.getAttribute('src') || '/guide/{lang}.json').replace('{lang}', this.uiLang = pageLang());
    }
    uiLoad() {
      var self = this, url = this.uiUrl();
      var token = this.uiToken = (this.uiToken || 0) + 1;
      this.uiState = 'loading';
      this.uiDraw();
      var done = cache[url] ? Promise.resolve(cache[url]) : fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(function (r) { if (!r.ok) throw new Error('guide ' + r.status); return r.json(); })
        .then(function (g) { if (!g || !Array.isArray(g.topics)) throw new Error('guide shape'); cache[url] = g; return g; });
      done.then(function (g) {
        if (token !== self.uiToken) return; // the language changed meanwhile
        self.uiGuide = g; self.uiState = 'ready'; self.uiDraw(); self.uiStartRead();
      }, function () { if (token === self.uiToken) { self.uiState = 'failed'; self.uiDraw(); } });
    }

    uiDraw() {
      if (!this.uiBuilt) return;
      var s = TEXT[pageLang()];
      this.setAttribute('lang', pageLang());
      var wrap = el('div', 'glg');
      if (this.uiState === 'loading' || this.uiState === 'idle') {
        wrap.appendChild(el('p', 'glg-status', s[1]));
        wrap.setAttribute('aria-busy', 'true');
      } else if (this.uiState === 'failed') {
        var p = el('p', 'glg-status', s[2]);
        var retry = el('button', 'glg-btn', s[3]);
        retry.type = 'button';
        var self = this;
        retry.addEventListener('click', function () { self.uiLoad(); });
        wrap.appendChild(p); wrap.appendChild(retry);
      } else {
        var id = this.topic, g = this.uiGuide, t = null;
        for (var i = 0; i < g.topics.length; i++) if (g.topics[i].id === id) t = g.topics[i];
        if (this.hasAttribute('split')) {
          var sel = t || g.topics[0];
          wrap.className = 'glg glg-split';
          wrap.setAttribute('data-view', t ? 'article' : 'list');
          wrap.appendChild(this.uiList(g, sel && sel.id));
          if (sel) wrap.appendChild(this.uiArticle(sel, s));
        } else if (t) wrap.appendChild(this.uiArticle(t, s)); else wrap.appendChild(this.uiList(g));
      }
      this.textContent = '';
      this.appendChild(wrap);
      this.uiStopRead(); this.uiStartRead();
      if (this.uiState === 'ready' && this.topic && this.uiShown) this.dispatchEvent(new CustomEvent('ui-guide-topic', { bubbles: true, detail: { topic: this.topic } }));
    }

    uiList(g, current) {
      var self = this, nav = el('nav', 'glg-topics');
      nav.setAttribute('aria-label', g.title || '');
      var ul = el('ul', 'glg-list');
      g.topics.forEach(function (t) {
        var li = el('li');
        var b = el('button', 'glg-topic-btn');
        b.type = 'button'; b.setAttribute('data-id', t.id);
        if (current === t.id) b.setAttribute('aria-current', 'true');
        b.appendChild(el('span', 'glg-topic-name', t.title));
        b.appendChild(el('span', 'glg-chev'));
        b.lastChild.setAttribute('aria-hidden', 'true');
        b.addEventListener('click', function () { self.uiLast = t.id; self.show(t.id); });
        li.appendChild(b); ul.appendChild(li);
      });
      nav.appendChild(ul);
      return nav;
    }

    uiArticle(t, s) {
      var self = this, art = el('article', 'glg-article');
      var back = el('button', 'glg-back');
      back.type = 'button';
      back.appendChild(el('span', 'glg-back-arrow', '‹')); back.lastChild.setAttribute('aria-hidden', 'true');
      back.appendChild(el('span', '', s[0]));
      back.addEventListener('click', function () { self.show(''); });
      var h = el('h2', 'glg-title', t.title);
      h.tabIndex = -1;
      var body = el('div', 'glg-body');
      body.appendChild(clean(t.html));
      art.appendChild(back); art.appendChild(h); art.appendChild(body);
      return art;
    }

    uiMove(selector, fallback) {
      var self = this;
      setTimeout(function () {
        var target = self.querySelector(selector) || (fallback && self.querySelector(fallback));
        if (target && typeof target.focus === 'function') target.focus();
      }, 0);
    }

    uiStartRead() {
      this.uiStopRead();
      if (!this.uiShown || this.uiState !== 'ready' || !this.topic) return;
      var self = this, id = this.topic;
      this.uiTimer = setTimeout(function () { self.dispatchEvent(new CustomEvent('ui-guide-read', { bubbles: true, detail: { topic: id } })); }, 5000);
    }
    uiStopRead() { if (this.uiTimer) { clearTimeout(this.uiTimer); this.uiTimer = null; } }

    uiClick(e) {
      var a = e.target && e.target.closest ? e.target.closest('a') : null;
      if (!a || !this.contains(a)) return;
      var topic = a.getAttribute('data-ui-guide-topic');
      if (topic) { e.preventDefault(); this.uiLast = topic; this.show(topic); }
    }
  });

  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(function () {
      elements.forEach(function (g) { if (g.hasAttribute('launcher')) { g.uiDrawLauncher(); return; } if (g.uiState === 'ready') { g.uiState = 'idle'; if (g.uiShown) g.uiLoad(); else g.uiDraw(); } else g.uiDraw(); });
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  }

  window.UIGuide = {
    open: function (topic) {
      var id = /^[a-z][a-z0-9-]*$/.test(String(topic || '')) ? topic : '';
      document.dispatchEvent(new CustomEvent('ui-guide-request', { detail: { topic: id } }));
      elements.forEach(function (g) { g.show(id); });
    },
  };
})();
