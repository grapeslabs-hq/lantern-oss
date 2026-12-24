// public/crypto.js, run in Node (the same Web Crypto API as the browser).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as C from '../public/crypto.js'

const FAST = { iterations: 100_000 } // the smallest the server accepts: keeps the tests quick

test('codes round-trip, and typing them is forgiving', () => {
  const raw = C.randomBytes(16)
  const code = C.formatCode(raw)
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}-[0-9A-HJKMNP-TV-Z]{6}$/)
  assert.deepEqual(C.codeBytes(code), raw)
  assert.deepEqual(C.codeBytes(code.toLowerCase().replace(/-/g, ' ')), raw)
  assert.deepEqual(C.codeBytes(code.replace(/0/g, 'O').replace(/1/g, 'I')), raw)
  assert.equal(C.codeBytes(code.slice(0, -1)), null)
  assert.equal(C.codeBytes('not a code at all, sorry!!'), null)
  // a card in a link (base64url) or typed (a code) is the same card
  assert.deepEqual(C.cardBytes(C.toB64(raw)), raw)
  assert.deepEqual(C.cardBytes(code), raw)
})

test('a Lantern opens with its passphrase or its recovery code, and not otherwise', async () => {
  const { master, recoveryCode, crypto } = await C.createVaultKeys('correct horse battery staple', FAST)
  assert.deepEqual(await C.unlockWithPassphrase(crypto, 'correct horse battery staple'), master)
  assert.equal(await C.unlockWithPassphrase(crypto, 'wrong horse battery staple'), null)
  assert.deepEqual(await C.unlockWithRecovery(crypto, recoveryCode), master)
  assert.equal(await C.unlockWithRecovery(crypto, C.formatCode(C.randomBytes(16))), null)
  // a new passphrase keeps the recovery code, and a new recovery code keeps the passphrase
  const changed = await C.wrapMaster(master, 'a brand new passphrase', null, { ...FAST, keep: crypto })
  assert.equal(changed.recovery, crypto.recovery)
  assert.deepEqual(await C.unlockWithPassphrase(changed, 'a brand new passphrase'), master)
  assert.deepEqual(await C.unlockWithRecovery(changed, recoveryCode), master)
  const recovery = C.randomBytes(16)
  const rotated = await C.wrapMaster(master, null, recovery, { keep: changed })
  assert.equal(rotated.passphrase, changed.passphrase)
  assert.equal(await C.unlockWithRecovery(rotated, recoveryCode), null)
  assert.deepEqual(await C.unlockWithRecovery(rotated, C.formatCode(recovery)), master)
})

test('capitals, accents, hyphens and extra spaces do not lock anyone out; a passphrase set before that was so still opens its Lantern', async () => {
  const { master, crypto } = await C.createVaultKeys('  River lantern  Maple coffee sunrise ', FAST)
  for (const typed of ['river lantern maple coffee sunrise', 'river-lantern-maple-coffee-sunrise', 'Rivér lantern maple coffee sunrise', 'River lantern maple coffee sunrise ', 'RIVER LANTERN MAPLE COFFEE SUNRISE', 'river\u00a0lantern maple\tcoffee sunrise']) {
    assert.deepEqual(await C.unlockWithPassphrase(crypto, typed), master, typed)
  }
  assert.equal(await C.unlockWithPassphrase(crypto, 'river lantern maple coffee sunset'), null)
  assert.equal(await C.unlockWithPassphrase(crypto, 'lantern river maple coffee sunrise'), null, 'the order counts')
  // the same letters written in two ways (one code point, or a letter and its accent) are the same passphrase
  const accents = await C.createVaultKeys('caf\u00e9 cr\u00e8me', FAST)
  assert.deepEqual(await C.unlockWithPassphrase(accents.crypto, 'Cafe\u0301 cre\u0300me'), accents.master)
  // before: the key was made from exactly what was typed
  const old = 'My  Old-Passphrasé '
  const salt = C.randomBytes(16)
  const wrapped = await C.seal(await C.passphraseKey(old, salt, FAST.iterations), master, C.LABEL.masterByPassphrase)
  const before = { ...crypto, kdf: { ...crypto.kdf, salt: C.toB64(salt) }, passphrase: wrapped }
  assert.deepEqual(await C.unlockWithPassphrase(before, old), master)
  assert.equal(await C.unlockWithPassphrase(before, 'my old passphrase'), null, 'it is still the exact one')
})

test('an entry opens for the owner and for the people it is shared with, through both halves of their key', async () => {
  const master = C.randomBytes(32)
  const id = C.newId()
  const sam = await C.newEnvelope(master, 'S'.repeat(22))
  const content = { category: 'money', title: 'Bank', text: 'Account at the corner bank.\nAsk for Ana.' }
  const s = await C.sealEntry(master, id, content, { ['S'.repeat(22)]: sam.env })
  // the owner
  assert.deepEqual(await C.openEntry(await C.entryKeyFor(master, id, s.ownerKey), id, s.body), content)
  // the person: server half + card
  const env = await C.envelopeKey(C.fromB64(sam.stored.serverHalf), C.cardBytes(sam.cardCode))
  assert.deepEqual(await C.openEntry(await C.entryKeyFor(env, id, s.grants['S'.repeat(22)]), id, s.body), content)
  // the card alone, or the server half alone, opens nothing
  const cardOnly = await C.envelopeKey(new Uint8Array(32), C.cardBytes(sam.cardCode))
  await assert.rejects(C.entryKeyFor(cardOnly, id, s.grants['S'.repeat(22)]))
  const serverOnly = await C.envelopeKey(C.fromB64(sam.stored.serverHalf), new Uint8Array(16))
  await assert.rejects(C.entryKeyFor(serverOnly, id, s.grants['S'.repeat(22)]))
  // the server cannot move a sealed value to another entry
  await assert.rejects(C.openEntry(await C.entryKeyFor(master, id, s.ownerKey), C.newId(), s.body))
  // the owner can print the card again, and recognise the envelope
  assert.equal((await C.ownerCard(master, 'S'.repeat(22), sam.stored.cardWrap)).cardCode, sam.cardCode)
  assert.deepEqual(await C.ownerEnvelope(master, 'S'.repeat(22), sam.stored.ownerWrap), sam.env)
  // the key check is what the server keeps; it does not reveal the card
  assert.equal(sam.stored.keyCheck, await C.keyCheck(C.cardBytes(sam.cardCode)))
  assert.notEqual(sam.stored.keyCheck, sam.card)
})
