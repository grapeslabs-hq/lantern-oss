// Encryption at rest for the few values the database holds that anyone who read it (a stolen backup, a copied volume)
// could use: the server's half of each person's key and the check of their card. AES-256-GCM with a key derived
// from the LANTERN_AT_REST_KEY environment variable (never in Git, never in the database or its backups), and the value's
// own place (table, row, column) as associated data, so a sealed value cannot be moved to another row. Entries and every
// owner key are sealed in the browser and do not need this.
//
// Format: "enc1.<iv>.<ciphertext and tag>", base64url. Without a key, values are stored and read as they are (and the
// server logs a warning at start); a value already sealed cannot be read without the key, and a wrong key is refused.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

const PREFIX = 'enc1.'
export const MIN_KEY_LENGTH = 32

export const isSealed = (value) => typeof value === 'string' && value.startsWith(PREFIX)

export function createAtRest(secret = '') {
  const text = String(secret || '')
  if (text && text.length < MIN_KEY_LENGTH) throw new Error(`LANTERN_AT_REST_KEY must be at least ${MIN_KEY_LENGTH} characters (for example the output of: openssl rand -base64 32)`)
  const key = text ? Buffer.from(hkdfSync('sha256', text, 'lantern-at-rest', 'lantern/at-rest/v1', 32)) : null
  return {
    enabled: !!key,
    /** `value` sealed for `place`, or unchanged when there is no key. */
    seal(value, place) {
      if (!key) return value
      const iv = randomBytes(12)
      const c = createCipheriv('aes-256-gcm', key, iv)
      c.setAAD(Buffer.from(place))
      const ct = Buffer.concat([c.update(String(value), 'utf8'), c.final(), c.getAuthTag()])
      return `${PREFIX}${iv.toString('base64url')}.${ct.toString('base64url')}`
    },
    /** The value as it was before sealing; a value that was never sealed is returned as it is. Throws when it cannot be opened. */
    open(value, place) {
      if (!isSealed(value)) return value
      if (!key) throw new Error('stored values are encrypted but LANTERN_AT_REST_KEY is not set')
      const [iv, ct] = value.slice(PREFIX.length).split('.')
      try {
        const raw = Buffer.from(ct || '', 'base64url')
        const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv || '', 'base64url'))
        d.setAAD(Buffer.from(place))
        d.setAuthTag(raw.subarray(raw.length - 16))
        return Buffer.concat([d.update(raw.subarray(0, raw.length - 16)), d.final()]).toString('utf8')
      } catch { throw new Error('a stored value could not be decrypted: is LANTERN_AT_REST_KEY the one it was encrypted with?') }
    },
  }
}
