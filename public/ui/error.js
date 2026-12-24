// The words of the error page in the person's language.
(function () {
  'use strict';
  // [title, text] per kind, and the home link: plugins/gl/reference/ux.md, word for word
  var TEXT = {
    en: { 404: ['Page not found', 'There is nothing at this address.'], 500: ['Something went wrong', 'Something went wrong on our side. Please try again in a moment.'], home: 'Go to the home page' },
    es: { 404: ['Página no encontrada', 'No hay nada en esta dirección.'], 500: ['Algo ha salido mal', 'Algo ha salido mal por nuestra parte. Vuelve a intentarlo en un momento.'], home: 'Ir a la página de inicio' },
    fr: { 404: ['Page introuvable', 'Il n\'y a rien à cette adresse.'], 500: ['Un problème est survenu', 'Un problème est survenu de notre côté. Réessaie dans un instant.'], home: 'Aller à l\'accueil' },
    pt: { 404: ['Página não encontrada', 'Não há nada neste endereço.'], 500: ['Algo deu errado', 'Algo deu errado do nosso lado. Tente de novo em instantes.'], home: 'Ir para a página inicial' },
    it: { 404: ['Pagina non trovata', 'Non c\'è niente a questo indirizzo.'], 500: ['Qualcosa è andato storto', 'Qualcosa è andato storto da parte nostra. Riprova tra un momento.'], home: 'Vai alla pagina iniziale' },
    de: { 404: ['Seite nicht gefunden', 'Unter dieser Adresse gibt es nichts.'], 500: ['Etwas ist schiefgelaufen', 'Bei uns ist etwas schiefgelaufen. Bitte versuch es gleich noch einmal.'], home: 'Zur Startseite' },
    sv: { 404: ['Sidan hittades inte', 'Det finns inget på den här adressen.'], 500: ['Något gick fel', 'Något gick fel hos oss. Försök igen om en stund.'], home: 'Gå till startsidan' },
    da: { 404: ['Siden blev ikke fundet', 'Der er intet på denne adresse.'], 500: ['Noget gik galt', 'Noget gik galt hos os. Prøv igen om et øjeblik.'], home: 'Gå til forsiden' },
    hi: { 404: ['पेज नहीं मिला', 'इस पते पर कुछ नहीं है।'], 500: ['कुछ गड़बड़ हो गई', 'हमारी ओर से कुछ गड़बड़ हो गई। कृपया थोड़ी देर में फिर से कोशिश करें।'], home: 'होम पेज पर जाएँ' },
    pl: { 404: ['Nie znaleziono strony', 'Pod tym adresem nic nie ma.'], 500: ['Coś poszło nie tak', 'Coś poszło nie tak po naszej stronie. Spróbuj ponownie za chwilę.'], home: 'Przejdź do strony głównej' },
  };

  function known(tag) {
    var t = String(tag || '').trim().toLowerCase();
    if (TEXT[t]) return t;
    t = t.split(/[-_]/)[0];
    return TEXT[t] ? t : null;
  }

  function pick(root) {
    if (!root.hasAttribute('data-ui-error-pick')) return known(root.getAttribute('lang')) || 'en';
    var segs = String(location.pathname || '').split('/').filter(Boolean).slice(0, 2);
    for (var i = 0; i < segs.length; i++) if (TEXT[segs[i]]) return segs[i];
    var m = /(?:^|;\s*)ui_lang=([A-Za-z_-]{2,12})(?:;|$)/.exec(document.cookie || '');
    if (m && known(m[1])) return known(m[1]);
    var langs = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language];
    for (var j = 0; j < langs.length; j++) if (known(langs[j])) return known(langs[j]);
    return 'en';
  }

  function fill() {
    var root = document.documentElement;
    var kind = root.getAttribute('data-ui-error') === '500' ? 500 : 404;
    var lang = pick(root);
    var words = TEXT[lang];
    root.setAttribute('lang', lang);
    var app = root.getAttribute('data-app');
    document.title = words[kind][0] + (app ? ' · ' + app : '');
    var el = document.querySelector('[data-ui-error-title]');
    if (el) el.textContent = words[kind][0];
    el = document.querySelector('[data-ui-error-text]');
    if (el) el.textContent = words[kind][1];
    el = document.querySelector('[data-ui-error-home]');
    if (el) {
      el.textContent = words.home;
      if (lang !== 'en' && el.hasAttribute('data-language-path')) {
        var base = el.getAttribute('href') || '/';
        el.setAttribute('href', base.replace(/\/?$/, '/') + lang + '/');
      }
    }
  }

  if (typeof document === 'undefined') return;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fill);
  else fill();
})();
