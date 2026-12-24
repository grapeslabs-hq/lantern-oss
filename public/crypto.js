// Lantern's cryptography. Runs in the browser (and in Node for the tests); the server never sees a key or a plaintext.
// ES module, no outside dependencies: the Web Crypto API only (AES-256-GCM, PBKDF2-SHA-256, HKDF-SHA-256, SHA-256).
//
// The keys, in one paragraph (README "How Lantern keeps it sealed" says the same for people):
//   master   32 random bytes, the owner's key. Stored only wrapped: by a key derived from their passphrase (PBKDF2,
//            600 000 iterations) and by their recovery code (HKDF; the code is 128 random bits).
//   entry    32 random bytes per entry. The entry's text is sealed with it; the entry key is sealed with `master` (for
//            the owner) and with the envelope key of every person allowed to read it.
//   envelope per trusted person: HKDF(serverHalf || card). `serverHalf` (32 random bytes) is kept by the server and handed
//            out only once the Lantern is open; `card` (16 random bytes) is on the key card the owner gives that
//            person and never reaches the server. Neither half opens anything alone. The owner keeps the envelope key
//            sealed with `master`, so they can share new entries without the card.
//   keyCheck SHA-256 of the card (domain-separated). The server stores it, so a person can confirm their card is right
//            and the server hands out its half only to someone who holds the card.
// Every sealed value carries additional data naming what it is (an entry's id, a person's id), so the server cannot
// swap one sealed value for another unnoticed.

import { plainPassphrase } from './passphrase.js'

const subtle = globalThis.crypto.subtle
const te = new TextEncoder()
const td = new TextDecoder()

export const PBKDF2_ITERATIONS = 600_000
const VERSION = 'v1'

// ---- bytes and text

export function randomBytes(n) {
  return globalThis.crypto.getRandomValues(new Uint8Array(n))
}

export function toB64(bytes) {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromB64(text) {
  const s = String(text).replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let i = 0
  for (const p of parts) { out.set(p, i); i += p.length }
  return out
}

/** A new random id (16 bytes, base64url: 22 characters), for entries and people. */
export const newId = () => toB64(randomBytes(16))
export const ID = /^[A-Za-z0-9_-]{22}$/

// ---- codes people write down: the recovery code and the key on a key card
// 16 random bytes as 26 Crockford base32 characters (0-9, A-Z without I L O U), shown in groups: XXXXX-XXXXX-...-X.
// Typing is forgiving: case, spaces and dashes are ignored; O reads as 0, I and L as 1.

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

function base32(bytes) {
  let bits = 0
  let value = 0
  let out = ''
  for (const b of bytes) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5 }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

/** The 16 bytes a code stands for, or null when it is not a complete code. */
export function codeBytes(code) {
  const s = String(code || '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  if (s.length !== 26 || /[^0-9A-Z]/.test(s)) return null
  let bits = 0
  let value = 0
  const out = []
  for (const ch of s) {
    const v = B32.indexOf(ch)
    if (v < 0) return null
    value = (value << 5) | v
    bits += 5
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8 }
  }
  if (out.length !== 16) return null
  return new Uint8Array(out)
}

/** A code as people see it: 26 characters in groups of five (the last group has six). */
export function formatCode(bytes) {
  const s = base32(bytes)
  return [s.slice(0, 5), s.slice(5, 10), s.slice(10, 15), s.slice(15, 20), s.slice(20)].join('-')
}

// ---- keys

async function aesKey(raw) {
  return subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

/** HKDF-SHA-256 of `ikm` for `purpose`: 32 bytes. */
export async function hkdf(ikm, purpose) {
  const base = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode(`lantern/${purpose}/${VERSION}`) }, base, 256)
  return new Uint8Array(bits)
}

/** The key a passphrase stands for, exactly as given, with its salt: PBKDF2-SHA-256. 32 bytes. */
export async function passphraseKey(passphrase, salt, iterations = PBKDF2_ITERATIONS) {
  const base = await subtle.importKey('raw', te.encode(String(passphrase).normalize('NFC')), 'PBKDF2', false, ['deriveBits'])
  const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 256)
  return new Uint8Array(bits)
}

/** The key a recovery code stands for (the code has 128 random bits: no stretching needed). */
export const recoveryKey = (codeRaw) => hkdf(codeRaw, 'recovery')

/** The envelope key of one trusted person: both halves are needed. */
export const envelopeKey = (serverHalf, card) => hkdf(concat(serverHalf, card), 'envelope')

/**
 * The proof that the owner holds the master key: base64url of HKDF(master). The server keeps only a hash of it and asks for
 * it before anything that cannot be undone (delete, a new card, shorter periods, new keys), so a stolen session alone
 * cannot do those. It tells the server nothing about the master key.
 */
export const proofOf = async (master) => toB64(await hkdf(master, 'owner-proof'))

/** What the server keeps to recognise a card: base64url of SHA-256 over the card, domain-separated. */
export async function keyCheck(card) {
  const digest = await subtle.digest('SHA-256', concat(te.encode(`lantern/key-check/${VERSION}/`), card))
  return toB64(new Uint8Array(digest))
}

// ---- sealing: AES-256-GCM, 12-byte random IV, "v1.<iv>.<ciphertext>" in base64url, with additional data `label`

export async function seal(keyRaw, bytes, label) {
  const iv = randomBytes(12)
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(label) }, await aesKey(keyRaw), bytes)
  return `${VERSION}.${toB64(iv)}.${toB64(new Uint8Array(ct))}`
}

/** The bytes inside `sealed`; throws when the key or the label is wrong, or the value was changed. */
export async function unseal(keyRaw, sealed, label) {
  const [v, iv, ct] = String(sealed || '').split('.')
  if (v !== VERSION || !iv || !ct) throw new Error('not a sealed value')
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv), additionalData: te.encode(label) }, await aesKey(keyRaw), fromB64(ct))
  return new Uint8Array(pt)
}

export const sealJson = (keyRaw, value, label) => seal(keyRaw, te.encode(JSON.stringify(value)), label)
export const unsealJson = async (keyRaw, sealed, label) => JSON.parse(td.decode(await unseal(keyRaw, sealed, label)))

// The labels (additional data) of each kind of sealed value.
export const LABEL = {
  masterByPassphrase: 'lantern/master/passphrase',
  masterByRecovery: 'lantern/master/recovery',
  entry: (id) => `lantern/entry/${id}`,
  entryKey: (id) => `lantern/entry-key/${id}`,
  envelope: (contactId) => `lantern/envelope/${contactId}`,
  card: (contactId) => `lantern/card/${contactId}`,
  profile: 'lantern/profile',
}

// ---- the owner's Lantern

/**
 * A new Lantern: a master key, sealed by the passphrase and by a new recovery code.
 * Returns { master, recoveryCode (to show once), crypto (what the server stores) }.
 */
export async function createVaultKeys(passphrase, { iterations = PBKDF2_ITERATIONS } = {}) {
  const master = randomBytes(32)
  const recovery = randomBytes(16)
  const crypto = await wrapMaster(master, passphrase, recovery, { iterations })
  return { master, recoveryCode: formatCode(recovery), crypto }
}

/** The stored description of how `master` is sealed: by a passphrase and by a recovery code (either may be kept). */
export async function wrapMaster(master, passphrase, recoveryRaw, { iterations = PBKDF2_ITERATIONS, keep = null } = {}) {
  const salt = randomBytes(16)
  return {
    v: 1,
    kdf: passphrase === null ? keep.kdf : { name: 'PBKDF2-SHA-256', salt: toB64(salt), iterations },
    passphrase: passphrase === null ? keep.passphrase : await seal(await passphraseKey(plainPassphrase(passphrase), salt, iterations), master, LABEL.masterByPassphrase),
    recovery: recoveryRaw === null ? keep.recovery : await seal(await recoveryKey(recoveryRaw), master, LABEL.masterByRecovery),
  }
}

/**
 * The master key, from the passphrase; null when the passphrase is wrong. It is read as plainPassphrase() does and, when
 * that is not it, exactly as typed: a passphrase set before that reading existed is sealed with its own capitals, accents and spaces.
 */
export async function unlockWithPassphrase(crypto, passphrase) {
  for (const text of new Set([plainPassphrase(passphrase), String(passphrase)])) {
    try {
      const key = await passphraseKey(text, fromB64(crypto.kdf.salt), crypto.kdf.iterations)
      return await unseal(key, crypto.passphrase, LABEL.masterByPassphrase)
    } catch { /* not this one */ }
  }
  return null
}

/** The master key, from the recovery code; null when the code is wrong or incomplete. */
export async function unlockWithRecovery(crypto, code) {
  const raw = codeBytes(code)
  if (!raw) return null
  try { return await unseal(await recoveryKey(raw), crypto.recovery, LABEL.masterByRecovery) } catch { return null }
}

// ---- entries

/**
 * A sealed entry: its text with a new entry key, that key for the owner and for each envelope in `envelopes`
 * ({ contactId: envelopeKey }). `ek` reuses an existing entry key (an edit). Returns { body, ownerKey, grants, ek }.
 */
export async function sealEntry(master, id, content, envelopes = {}, ek = randomBytes(32)) {
  const grants = {}
  for (const [contactId, env] of Object.entries(envelopes)) grants[contactId] = await seal(env, ek, LABEL.entryKey(id))
  return {
    body: await sealJson(ek, content, LABEL.entry(id)),
    ownerKey: await seal(master, ek, LABEL.entryKey(id)),
    grants,
    ek,
  }
}

export const entryKeyFor = (keyRaw, id, sealedKey) => unseal(keyRaw, sealedKey, LABEL.entryKey(id))
export const openEntry = (ek, id, body) => unsealJson(ek, body, LABEL.entry(id))

// ---- trusted people

/**
 * A new key for one person: the two halves, the envelope key, what the server stores (serverHalf, keyCheck, and the
 * envelope sealed for the owner) and the code for the key card.
 */
export async function newEnvelope(master, contactId) {
  const serverHalf = randomBytes(32)
  const card = randomBytes(16)
  const env = await envelopeKey(serverHalf, card)
  return {
    env,
    cardCode: formatCode(card),
    card: toB64(card),
    stored: {
      serverHalf: toB64(serverHalf),
      keyCheck: await keyCheck(card),
      ownerWrap: await seal(master, env, LABEL.envelope(contactId)),
      // The card, sealed for the owner, so they can print it again later.
      cardWrap: await seal(master, card, LABEL.card(contactId)),
    },
  }
}

/** The owner's copy of a person's card: its code and its link value. */
export async function ownerCard(master, contactId, cardWrap) {
  const card = await unseal(master, cardWrap, LABEL.card(contactId))
  return { cardCode: formatCode(card), card: toB64(card) }
}

/** The owner's copy of a person's envelope key. */
export const ownerEnvelope = (master, contactId, ownerWrap) => unseal(master, ownerWrap, LABEL.envelope(contactId))

/** A card as written in a link (base64url) or typed (a code): its 16 bytes, or null. */
export function cardBytes(value) {
  const s = String(value || '').trim()
  if (/^[A-Za-z0-9_-]{22}$/.test(s)) {
    try { const b = fromB64(s); if (b.length === 16) return b } catch { /* not base64url */ }
  }
  return codeBytes(s)
}
