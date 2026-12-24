// Password hashes: scrypt (built into Node) with a random salt, stored as "scrypt$N$r$p$salt$hash".
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

export const MIN_PASSWORD = 10
export const MAX_PASSWORD = 200
const N = 2 ** 15, R = 8, P = 3, LENGTH = 32

const derive = (password, salt, n, r, p) => new Promise((resolve, reject) => {
  scrypt(String(password).normalize('NFKC'), salt, LENGTH, { N: n, r, p, maxmem: 256 * n * r }, (err, key) => (err ? reject(err) : resolve(key)))
})

export const passwordOk = (password) => typeof password === 'string' && password.length >= MIN_PASSWORD && password.length <= MAX_PASSWORD

export async function hashPassword(password) {
  const salt = randomBytes(16)
  const key = await derive(password, salt, N, R, P)
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`
}

// Checked when there is no account, so that an unknown address takes as long as a wrong password.
const DUMMY = hashPassword(randomBytes(16).toString('hex'))

export async function checkPassword(password, stored) {
  const [kind, n, r, p, salt, hash] = String(stored || await DUMMY).split('$')
  if (kind !== 'scrypt' || typeof password !== 'string' || password.length > MAX_PASSWORD) return false
  const key = await derive(password, Buffer.from(salt, 'base64url'), Number(n), Number(r), Number(p))
  const want = Buffer.from(hash, 'base64url')
  return Boolean(stored) && key.length === want.length && timingSafeEqual(key, want)
}
