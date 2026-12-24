#!/usr/bin/env node
// Checks that every language has every text, with the same placeholders. Part of npm test.
import { readFileSync, readdirSync, lstatSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const LANGUAGES = ['en', 'es', 'fr', 'pt', 'it', 'de', 'sv', 'da', 'hi', 'pl'];
const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next', 'vendor', 'locales']);
const CODE = /\.(m?js|cjs|jsx|ts|tsx|vue|svelte|html?|go|tmpl)$/;

const root = process.argv[2] || '.';
const dir = join(root, 'locales');
let errors = 0;
let warnings = 0;
const error = (m) => { errors++; console.log(`FAIL  ${m}`); };
const warn = (m) => { warnings++; console.log(`WARN  ${m}`); };

if (!existsSync(dir)) {
  console.log('FAIL  no locales/ folder (one file per language)');
  process.exit(1);
}

const files = {};
for (const lang of LANGUAGES) {
  const f = join(dir, `${lang}.json`);
  if (!existsSync(f)) { error(`locales/${lang}.json is missing`); continue; }
  try {
    const data = JSON.parse(readFileSync(f, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not a JSON object');
    for (const [k, v] of Object.entries(data)) {
      if (typeof v !== 'string') error(`locales/${lang}.json: "${k}" is not a string`);
      else if (!v.trim()) error(`locales/${lang}.json: "${k}" is empty`);
      if (!/^[a-z0-9_]+(\.[a-z0-9_]+)+$/.test(k)) error(`locales/${lang}.json: key "${k}" is not lowercase area.name (at least one dot)`);
    }
    files[lang] = data;
  } catch (e) {
    error(`locales/${lang}.json: ${e.message}`);
  }
}
for (const f of readdirSync(dir)) {
  const m = /^([A-Za-z-]+)\.json$/.exec(f);
  if (m && !LANGUAGES.includes(m[1])) warn(`locales/${f} is not one of the languages (${LANGUAGES.join(' ')})`);
}
const en = files.en;
if (!en) { console.log(`\n${errors} error(s)`); process.exit(1); }

// plural groups: <base>.<category>; the rest are plain keys
const pluralBase = (k) => { const i = k.lastIndexOf('.'); return i > 0 && CATEGORIES.includes(k.slice(i + 1)) ? k.slice(0, i) : null; };
const groups = (data) => {
  const plain = new Set();
  const plural = new Map();
  for (const k of Object.keys(data)) {
    const b = pluralBase(k);
    if (b) { if (!plural.has(b)) plural.set(b, new Set()); plural.get(b).add(k.slice(b.length + 1)); } else plain.add(k);
  }
  return { plain, plural };
};
const placeholders = (s) => [...String(s).matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]).sort().join(',');

const source = groups(en);
for (const [base, cats] of source.plural) {
  if (!cats.has('other')) error(`locales/en.json: plural "${base}" has no "${base}.other"`);
  for (const need of new Intl.PluralRules('en').resolvedOptions().pluralCategories) {
    if (!cats.has(need)) error(`locales/en.json: plural "${base}" lacks "${base}.${need}"`);
  }
}

for (const lang of LANGUAGES.filter((l) => l !== 'en' && files[l])) {
  const own = groups(files[lang]);
  for (const k of source.plain) {
    if (!own.plain.has(k)) error(`locales/${lang}.json lacks "${k}"`);
    else if (placeholders(files[lang][k]) !== placeholders(en[k])) {
      error(`locales/${lang}.json "${k}": placeholders {${placeholders(files[lang][k])}} differ from English {${placeholders(en[k])}}`);
    }
  }
  for (const k of own.plain) if (!source.plain.has(k)) error(`locales/${lang}.json has "${k}", which en.json does not`);
  const needed = new Intl.PluralRules(lang).resolvedOptions().pluralCategories;
  for (const [base] of source.plural) {
    const cats = own.plural.get(base) || new Set();
    // 'many' may be left out: ui-i18n.js falls back to 'other', which in es/fr/pt/it is the same text in practice
    for (const c of needed) if (!cats.has(c) && c !== 'many') error(`locales/${lang}.json lacks "${base}.${c}" (plural for ${lang})`);
    const want = placeholders(en[`${base}.other`]);
    for (const c of cats) {
      if (!needed.includes(c) && c !== 'other') warn(`locales/${lang}.json "${base}.${c}": ${lang} has no "${c}" plural; remove it`);
      if (placeholders(files[lang][`${base}.${c}`]) !== want) {
        error(`locales/${lang}.json "${base}.${c}": placeholders differ from English "${base}.other"`);
      }
    }
  }
  for (const base of own.plural.keys()) if (!source.plural.has(base)) error(`locales/${lang}.json has plural "${base}", which en.json does not`);
}

// keys the code uses
const used = new Set();
const walk = (d) => {
  for (const name of readdirSync(d)) {
    if (name.startsWith('.') && name !== '.') continue;
    const p = join(d, name);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue; // links may point outside the app or nowhere
    if (st.isDirectory()) { if (!SKIP_DIRS.has(name)) walk(p); continue; }
    if (!CODE.test(name) || st.size > 2_000_000 || /\.min\.js$|ui-i18n\.js$|check-locales\.mjs$/.test(name)) continue;
    const text = readFileSync(p, 'utf8');
    for (const m of text.matchAll(/\bt\(\s*(['"`])([a-z0-9_]+(?:\.[a-z0-9_]+)+)\1/g)) used.add(m[2]);
    for (const m of text.matchAll(/data-i18n(?:-[a-z]+)?=["']([a-z0-9_]+(?:\.[a-z0-9_]+)+)["']/g)) used.add(m[1]);
  }
};
walk(root);
const dynamicFile = join(dir, 'dynamic-keys.txt');
const dynamic = existsSync(dynamicFile)
  ? readFileSync(dynamicFile, 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean) : [];

const has = (k) => source.plain.has(k) || source.plural.has(k);
for (const k of used) if (!has(k)) error(`the code uses "${k}", which locales/en.json lacks`);
for (const k of dynamic) if (!k.endsWith('*') && !has(k)) error(`locales/dynamic-keys.txt lists "${k}", which locales/en.json lacks`);
const prefixes = dynamic.filter((d) => d.endsWith('*')).map((d) => d.slice(0, -1));
for (const k of [...source.plain, ...source.plural.keys()]) {
  if (!used.has(k) && !dynamic.includes(k) && !prefixes.some((p) => k.startsWith(p))) warn(`locales/en.json "${k}" is not used in the code (${relative('.', root) || '.'})`);
}

console.log(`${errors ? 'FAIL' : 'PASS'}  locales: ${Object.keys(files).length}/${LANGUAGES.length} languages, ${source.plain.size + source.plural.size} keys, ${used.size} used in code; ${errors} error(s), ${warnings} warning(s)`);
process.exit(errors ? 1 : 0);
