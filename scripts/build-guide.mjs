#!/usr/bin/env node
// Compiles the User guide, guide/<code>.md in ten languages, to public/guide/<code>.json, which <ui-guide>
// (public/ui/guide.js) shows in Settings and on /guide. Run by npm start, npm test and scripts/build.sh.
//
// The source is a strict subset of Markdown (anything else fails the build, with file:line):
//   ---                       front matter, first lines: app: Lantern (the name shown) and reviewed: 2026-12-21
//   ---
//   ## Title {#topic-id}      a topic; ids are lowercase with dashes and the same in every language
//   ### Heading               a heading inside a topic
//   paragraphs, "- " and "1. " lists, **bold**, *italic*, `code`
//   [words](#topic-id)        another topic     [words](/path)  a page of the app
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGUAGES } from '../public/ui/i18n.js';

export const LIMITS = Object.freeze({ topics: 14, titleEn: 40, titleOther: 56, wordsEn: 350, wordsOther: 480 });
const NAME = { en: 'User guide', es: 'Guía de uso', fr: 'Guide d’utilisation', pt: 'Guia de uso', it: 'Guida', de: 'Benutzerhandbuch', sv: 'Användarguide', da: 'Brugervejledning', hi: 'उपयोग गाइड', pl: 'Przewodnik' };
const ID = /^[a-z][a-z0-9-]*$/;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(text, at, errors, links) {
  if (/https?:\/\//i.test(text)) errors.push(`${at}: an address (http:// or https://): a guide has no external links`);
  if (/<\/?[a-z!]/i.test(text)) errors.push(`${at}: HTML is not allowed`);
  const re = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|`([^`]+)`/g;
  let out = '', last = 0, m;
  while ((m = re.exec(text))) {
    out += esc(text.slice(last, m.index));
    last = re.lastIndex;
    if (m[1] !== undefined) {
      const [, label, target] = m;
      if (target.startsWith('#')) {
        const id = target.slice(1);
        links.push({ id, at });
        out += `<a href="#${esc(id)}" data-ui-guide-topic="${esc(id)}">${esc(label)}</a>`;
      } else if (/^\/(?!\/)[^\s]*$/.test(target)) out += `<a href="${esc(target)}">${esc(label)}</a>`;
      else errors.push(`${at}: link target "${target}" (only #topic and /path)`);
    } else if (m[3] !== undefined) out += `<strong>${esc(m[3])}</strong>`;
    else if (m[4] !== undefined) out += `<em>${esc(m[4])}</em>`;
    else out += `<code>${esc(m[5])}</code>`;
  }
  return out + esc(text.slice(last));
}

const countWords = (s) => (s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '').match(/[^\s]+/g) || []).length;

/** One language: { lang, title, app, reviewed, topics: [{ id, title, html }] }; problems are added to `errors`. */
export function compileLanguage({ code, file, text, errors }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const front = {};
  let i = 0;
  if (lines[0] === '---') {
    for (i = 1; i < lines.length && lines[i] !== '---'; i++) {
      const m = /^([a-z]+):\s*(.+)$/.exec(lines[i]);
      if (m) front[m[1]] = m[2].trim(); else if (lines[i].trim()) errors.push(`${file}:${i + 1}: front matter line "${lines[i]}"`);
    }
    i++;
  }
  if (!front.app) errors.push(`${file}:1: front matter lacks "app: <name shown>"`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(front.reviewed || '')) errors.push(`${file}:1: front matter lacks "reviewed: YYYY-MM-DD"`);
  const topics = [], links = [];
  let topic = null, para = null, list = null;
  const html = (s, n) => { topic.words += countWords(s); return inline(s, `${file}:${n}`, errors, links); };
  const flush = () => {
    if (para) topic.html.push(`<p>${html(para.lines.join(' '), para.line)}</p>`);
    if (list) topic.html.push(`<${list.kind}>${list.items.map((it) => `<li>${html(it.text, it.line)}</li>`).join('')}</${list.kind}>`);
    para = list = null;
  };
  for (; i < lines.length; i++) {
    const raw = lines[i], n = i + 1, line = raw.replace(/\s+$/, '');
    if (!line.trim()) { flush(); continue; }
    let m;
    if ((m = /^## (.+?) \{#([a-z0-9-]+)\}$/.exec(line))) {
      flush();
      if (!ID.test(m[2])) errors.push(`${file}:${n}: topic id "${m[2]}" (lowercase letters, digits and dashes)`);
      if (topics.some((x) => x.id === m[2])) errors.push(`${file}:${n}: topic id "${m[2]}" twice`);
      topic = { id: m[2], title: m[1], line: n, html: [], words: 0 };
      topics.push(topic);
      continue;
    }
    if (!topic) { errors.push(`${file}:${n}: text before the first topic (## Title {#id})`); continue; }
    if ((m = /^### (.+)$/.exec(line))) { flush(); topic.html.push(`<h3>${html(m[1], n)}</h3>`); continue; }
    if (/^(#|```|~~~|>|\||!\[|---|===|<!--)/.test(line)) { errors.push(`${file}:${n}: "${line.slice(0, 12)}" is not in the allowed subset`); continue; }
    if ((m = /^(?:- |(\d+)\. )(.*)$/.exec(line))) {
      const kind = m[1] ? 'ol' : 'ul';
      if (para || (list && list.kind !== kind)) flush();
      list ||= { kind, items: [] };
      list.items.push({ text: m[2], line: n });
      continue;
    }
    if (/^\s+\S/.test(raw) && list) { list.items[list.items.length - 1].text += ' ' + line.trim(); continue; }
    if (list) flush();
    para ||= { lines: [], line: n };
    para.lines.push(line.trim());
  }
  flush();
  const [maxTitle, maxWords] = code === 'en' ? [LIMITS.titleEn, LIMITS.wordsEn] : [LIMITS.titleOther, LIMITS.wordsOther];
  if (topics.length > LIMITS.topics) errors.push(`${file}:1: ${topics.length} topics (at most ${LIMITS.topics})`);
  for (const t of topics) {
    if ([...t.title].length > maxTitle) errors.push(`${file}:${t.line}: topic title "${t.title}" is over ${maxTitle} characters`);
    if (t.words > maxWords) errors.push(`${file}:${t.line}: topic "${t.id}" has ${t.words} words (at most ${maxWords}): split it`);
  }
  for (const l of links) if (!topics.some((t) => t.id === l.id)) errors.push(`${l.at}: link to topic "${l.id}", which does not exist`);
  return {
    lang: code, title: `${NAME[code]} · ${front.app}`, app: front.app, reviewed: front.reviewed,
    topics: topics.map((t) => ({ id: t.id, title: t.title, html: t.html.join('') })),
  };
}

/** Every language of the guide: { files: { <code>: object }, errors }. Nothing is to be written when errors is not empty. */
export function compileGuide(src) {
  const errors = [], files = {};
  for (const code of Object.keys(LANGUAGES)) {
    const file = join(src, `${code}.md`);
    if (!existsSync(file)) { errors.push(`${file}: missing: every guide exists in all ten languages`); continue; }
    files[code] = compileLanguage({ code, file, text: readFileSync(file, 'utf8'), errors });
  }
  const ids = (g) => g.topics.map((t) => t.id).join(',');
  for (const [code, g] of Object.entries(files)) if (files.en && ids(g) !== ids(files.en)) errors.push(`${join(src, `${code}.md`)}: topics differ from en.md: ${ids(g)}`);
  return { files, errors };
}

if (import.meta.main) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const out = join(root, 'public', 'guide');
  const { files, errors } = compileGuide(join(root, 'guide'));
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  mkdirSync(out, { recursive: true });
  for (const [code, obj] of Object.entries(files)) writeFileSync(join(out, `${code}.json`), JSON.stringify(obj));
  console.log(`guide: ${Object.keys(files).length} languages written to public/guide/`);
}
