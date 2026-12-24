// The suggested passphrase, the rule for one a person writes, and the word lists (public/passphrase.js, public/words/).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CODES } from '../server/i18n.js'
import * as P from '../public/passphrase.js'

const list = (code) => P.parseWords(fs.readFileSync(new URL(`../public/words/${code}.txt`, import.meta.url), 'utf8'))

test('every language has its own list of 1 024 words, short and typed the way they are written', () => {
  const seen = new Set()
  for (const code of CODES) {
    const words = list(code)
    // five words of 1 024 are 50 bits: a shorter list, or one with repeats, would be a weaker passphrase
    assert.equal(words.length, 1024, code)
    assert.equal(new Set(words).size, 1024, `${code} has a word twice`)
    for (const w of words) {
      // a to z only: an accent that is missing here is one people would write down, and then not get in
      assert.match(w, code === 'hi' ? /^[\u0900-\u097F]{2,8}$/ : /^[a-z]{4,8}$/, `${code}: ${w}`)
    }
    assert.equal(new Set(words.map(P.plainPassphrase)).size, 1024, `${code} has two words that count as the same`)
    seen.add(words.join(' '))
  }
  assert.equal(seen.size, CODES.length, 'no language has the list of another')
})

test('a suggestion is five different words of the list, drawn evenly', () => {
  const words = list('en')
  const many = new Set()
  for (let i = 0; i < 300; i++) {
    const s = P.suggest(words)
    const parts = s.split(' ')
    assert.equal(parts.length, 5)
    assert.equal(new Set(parts).size, 5)
    for (const w of parts) assert.ok(words.includes(w), w)
    assert.equal(P.judge(s).ok, true, `${s} would be accepted if someone typed it`)
    many.add(s)
  }
  assert.equal(many.size, 300, 'never the same twice')
  // every word of a small list turns up about as often as the others
  const count = {}
  const small = ['aa', 'bb', 'cc', 'dd', 'ee', 'ff', 'gg']
  for (let i = 0; i < 7000; i++) for (const w of P.suggest(small).split(' ')) count[w] = (count[w] || 0) + 1
  for (const w of small) assert.ok(Math.abs(count[w] - 5000) < 400, `${w}: ${count[w]}`)
  assert.throws(() => P.suggest(['one', 'two', 'two', 'two', 'two', 'two']), /not enough/)
  assert.throws(() => P.suggest([]), /not enough/)
})

test('a passphrase of one\'s own: several words, or a password manager\'s password', () => {
  const kind = (s) => { const j = P.judge(s); return `${j.kind} ${j.words} ${j.ok}` }
  assert.equal(kind(''), 'empty 0 false')
  assert.equal(kind('   '), 'empty 0 false')
  assert.equal(kind('hunter2'), 'count 1 false')
  assert.equal(kind('correcthorsebatterystaplecorrect'), 'count 1 false', 'long, but one word')
  assert.equal(kind('river lantern maple coffee'), 'count 4 false', 'four words, enough characters')
  assert.equal(kind('a b c d e'), 'short 4 false', 'five words, too few characters')
  assert.equal(kind('river lantern maple coffee sunrise'), 'words 5 true')
  assert.equal(kind('  river   lantern maple coffee sunrise  '), 'words 5 true', 'extra spaces are not words')
  assert.equal(kind('river-lantern-maple-coffee-sunrise'), 'words 5 true', 'hyphens separate words too')
  assert.equal(kind('रात दीपक नदी सुबह चाय बारिश'), 'words 5 true', 'other scripts')
  // what Safari and Chrome suggest has no spaces
  assert.equal(kind('dubwaX-1rypqo-hyxkem'), 'manager 5 true')
  assert.equal(kind('gT7kPz2QmV9xLw4'), 'manager 5 true')
  // what people make to look like one is not one
  for (const s of ['Password12345678', 'Aaaaaaaaaaaaaaa1', 'Abcdefghijklmno1', 'ILoveLantern2024', 'Password-Password-12-12-1980', 'John.Smith.01.01.1980', 'AnnaMariaRossi1975', 'JohnSmith1980!London', 'ILoveMyCat2024!', 'Summer2024!Winter2025!', 'Password1!Password1!', 'gT7kPz2QmV9xL']) assert.equal(P.judge(s).ok, false, s)
  // one word many times, or numbers, are not five words
  assert.equal(kind('password password password password password'), 'count 1 false')
  assert.equal(kind('1111-1111-1111-1111-1111'), 'count 0 false')
  assert.equal(kind('1234 5678 9012 3456 7890'), 'count 0 false')
  assert.equal(kind('Café cafe CAFE river lantern maple'), 'count 4 false')
})

test('what password managers make is accepted: Safari, Chrome, Bitwarden', () => {
  const any = (set, n) => Array.from({ length: n }, () => set[Math.floor(Math.random() * set.length)]).join('')
  const small = 'abcdefghijklmnopqrstuvwxyz'
  const mixed = `${small}${small.toUpperCase()}0123456789`
  const share = (make, n = 4000) => { let ok = 0; for (let i = 0; i < n; i++) if (P.judge(make()).ok) ok++; return ok / n }
  // one capital and one digit among three groups of six
  const safari = () => { const s = any(small, 18).split(''); s[3] = s[3].toUpperCase(); s[11] = '7'; return `${s.slice(0, 6).join('')}-${s.slice(6, 12).join('')}-${s.slice(12).join('')}` }
  assert.ok(share(safari) > 0.99, 'Safari')
  // theirs always have a small letter, a capital and a digit
  assert.ok(share(() => `${any(mixed, 12)}aB7`) > 0.95, 'Chrome, 15 characters')
  assert.ok(share(() => `k${any(mixed, 11)}Q4`) > 0.95, 'Bitwarden, 14 characters')
})

test('a long key that is pasted does not stop the page', () => {
  // no five characters come twice in it: looking for a repeat in all of it would take seconds
  const signs = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ3456789'
  let x = 1
  const long = Array.from({ length: 2048 }, () => signs[(x = (x * 48271) % 2147483647) % signs.length]).join('')
  const start = performance.now()
  P.judge(long)
  assert.ok(performance.now() - start < 500, `${Math.round(performance.now() - start)} ms`)
})

test('a list that did not arrive whole is not used', () => {
  const words = list('en')
  assert.equal(P.parseWords(words.join('\n')).length, 1024)
  assert.deepEqual(P.parseWords(words.slice(0, 1000).join(' ')), [])
  assert.deepEqual(P.parseWords(''), [])
  assert.deepEqual(P.parseWords('<!doctype html><title>Not found</title>'), [])
})

test('the plain form: capitals, accents, spaces and hyphens do not matter; anything else does', () => {
  const plain = P.plainPassphrase
  assert.equal(plain('  Café-Río,  ÅNGSTRÖM_maple\u00a0tea '), 'cafe rio angstrom maple tea')
  assert.equal(plain('\u0130stanbul'), 'istanbul')
  assert.equal(plain('\uff43\uff41\uff46\uff45'), 'cafe', 'full-width letters')
  // Hindi with and without the dot, written as one sign or two, and either sign for the nasal
  assert.equal(plain('बाज़ार'), plain('बाजार'))
  assert.equal(plain('\u095b'), plain('\u091c\u093c'))
  assert.equal(plain('चाँद'), plain('चांद'))
  // an apostrophe typed, or turned into a curly one by an app it was pasted from
  for (const s of ['l\u2019été', 'l\u2018été', 'l\u00b4été', 'l`été', 'L\u02bcÉTÉ']) assert.equal(plain(s), "l'ete", s)
  // what is there but cannot be seen: joiners, a soft hyphen, a zero-width space
  assert.equal(plain('क्\u200dया'), plain('क्या'))
  assert.equal(plain('ri\u00adver\u200b lan\ufe0ftern'), 'river lantern')
  // letters a keyboard may not have
  assert.equal(plain('Straße cœur rødgrød Æble żółw đ \u0131'), 'strasse coeur rodgrod aeble zolw d i')
  // vowel signs are not accents
  assert.notEqual(plain('दिन'), plain('दीन'))
  assert.notEqual(plain('river lantern'), plain('riverlantern'))
  // applied twice it is the same, whatever the character: else a passphrase could not be typed as it was read
  for (let c = 0; c < 0x30000; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue
    const once = plain(`a${String.fromCodePoint(c)}b`)
    if (plain(once) !== once) assert.fail(`U+${c.toString(16)}: ${once}`)
  }
})
