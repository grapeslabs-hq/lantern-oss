// Choosing a passphrase: the words Lantern suggests, and the rule for one a person writes. ES module, no dependencies,
// nothing here touches the page or the network (public/app.js does; test/passphrase.test.js runs it in Node).
//
// The suggestion is SUGGESTED_WORDS different words drawn at random from the page's language, public/words/<code>.txt:
// LIST_WORDS everyday words each, so five of them are 50 random bits. The Latin lists hold only words that are spelled with
// a to z in their language, so any keyboard can type them and nobody is shown a word that looks misspelt.

export const SUGGESTED_WORDS = 5
export const LIST_WORDS = 1024
// One a person writes is several words, not one password: at least 5 different words and 22 characters...
export const MIN_WORDS = 5
export const MIN_CHARS = 22
// ...or one long mixed string, as password managers make them (Safari's has 20 characters, Chrome's 15, Bitwarden's 14).
const MANAGER_CHARS = 14

/** Letters that are not a letter and an accent, as they are typed on a keyboard without them. */
const LETTERS = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ı: 'i' }
const straight = (text) => text.replace(/[\u2018\u2019\u02bc\u00b4`]/g, "'")

/**
 * A passphrase as the key is made from it: small letters without accents, one space between words. So it does not matter
 * whether someone writes "Café-Río" or "cafe rio", or that a phone adds a capital, a space or a curly apostrophe. Changing
 * this locks people out: every passphrase set since is sealed with this form (public/crypto.js, unlockWithPassphrase).
 */
export const plainPassphrase = (text) => straight(straight(String(text)).normalize('NFKD').toLowerCase().normalize('NFKD'))
  .replace(/[\u0300-\u036f\u093c]|\p{Default_Ignorable_Code_Point}/gu, '') // accents, in Hindi the nukta, and what nobody can see
  .replace(/\u0901/g, '\u0902') // in Hindi, one sign for both nasal dots
  .replace(/[ßæœøłđı]/g, (c) => LETTERS[c])
  .replace(/[\s\-_.,\u2010-\u2015]+/g, ' ').trim()

/** The words of a list file (public/words/<code>.txt), separated by any white space; [] when it is not a whole list. */
export function parseWords(text) {
  const list = [...new Set(String(text).split(/\s+/).filter(Boolean))]
  return list.length >= LIST_WORDS ? list : []
}

/** A random whole number from 0 up to `n`, every one equally likely. */
function pick(n) {
  const limit = Math.floor(2 ** 32 / n) * n
  for (;;) {
    const [v] = globalThis.crypto.getRandomValues(new Uint32Array(1))
    if (v < limit) return v % n
  }
}

/** A passphrase to suggest: SUGGESTED_WORDS different words of `list`, with spaces between them. */
export function suggest(list) {
  if (new Set(list).size < SUGGESTED_WORDS) throw new Error('not enough words to suggest a passphrase')
  const words = new Set()
  while (words.size < SUGGESTED_WORDS) words.add(list[pick(list.length)])
  return [...words].join(' ')
}

/** Four or more characters that follow each other (1234, abcd): people type those, password managers do not. */
function hasSequence(text) {
  let run = 1
  for (let i = 1; i < text.length; i++) {
    run = text.charCodeAt(i) - text.charCodeAt(i - 1) === 1 ? run + 1 : 1
    if (run >= 4) return true
  }
  return false
}

/** How often `text` goes from a small letter to a capital, a digit or a sign, or back: often in a random string, seldom in ILoveLantern2024. */
function turns(text) {
  const kind = (c) => (/[a-z]/.test(c) ? 'a' : /[A-Z]/.test(c) ? 'A' : /\d/.test(c) ? '0' : '!')
  const kinds = [...text.replace(/[-_.,]/g, '')].map(kind)
  return kinds.filter((k, i) => i > 0 && k !== kinds[i - 1]).length
}

/** Safari's own: three groups of six, small letters but for one capital and one digit. */
const fromSafari = (text) => /^[a-zA-Z\d]{6}(-[a-zA-Z\d]{6}){2}$/.test(text) && text.match(/[A-Z]/g)?.length === 1 && text.match(/\d/g)?.length === 1

/** What people put in a password and a random string has not: a year, or the same five characters twice. */
const madeUp = (text) => /(19|20)\d\d/.test(text) || /(.{5,}).*\1/i.test(text.slice(0, 128)) // the start is enough: on a long text this is slow

/** Whether `text` looks like a password manager's: long, no spaces, small and capital letters and digits, well mixed. */
export const looksGenerated = (text) => text.length >= MANAGER_CHARS && !/\s/.test(text) && /[a-z]/.test(text) && /[A-Z]/.test(text) && /\d/.test(text) &&
  new Set(text).size >= 9 && !hasSequence(text) && !madeUp(text) && (fromSafari(text) || turns(text) >= 5)

/**
 * What to say about a passphrase a person writes: { ok, words, kind }. `words` counts the different words (with a letter in
 * them) up to MIN_WORDS; `kind` is 'empty', 'count' (more words are needed), 'short' (enough words, but too few characters),
 * 'words' or 'manager' (both good).
 */
export function judge(text) {
  if (looksGenerated(String(text).trim())) return { ok: true, words: MIN_WORDS, kind: 'manager' }
  const plain = plainPassphrase(text)
  const words = Math.min(new Set(plain.split(' ').filter((w) => /\p{L}/u.test(w))).size, MIN_WORDS)
  if (!plain) return { ok: false, words, kind: 'empty' }
  if (words < MIN_WORDS) return { ok: false, words, kind: 'count' }
  if (plain.length < MIN_CHARS) return { ok: false, words: MIN_WORDS - 1, kind: 'short' }
  return { ok: true, words: MIN_WORDS, kind: 'words' }
}
