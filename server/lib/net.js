// Whose X-Forwarded-* headers to trust (TRUST_PROXY), and the key a rate limit counts an address under.
import { isIPv4, isIPv6 } from 'node:net'

export const isLoopback = (a = '') => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'

/**
 * Loopback or a private address (RFC 1918 IPv4, IPv6 unique-local fc00::/7). A reverse proxy on a private network reaches
 * the app from such an address.
 */
export function isPrivate(addr = '') {
  const a = String(addr).toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '')
  if (a === '::1') return true
  const v4 = a.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/)
  if (v4) {
    const x = Number(v4[1]), y = Number(v4[2])
    return x === 127 || x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168)
  }
  return /^f[cd][0-9a-f]{2}:/.test(a)
}

const normalize = (addr = '') => String(addr).toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '')

/**
 * Whose X-Forwarded-* headers to trust (TRUST_PROXY):
 *   loopback | private | always | never   fixed rules (private = any private address: every container on the network)
 *   anything else                         comma-separated host names or IP addresses of the proxy itself, for example
 *                                         "caddy": only that container is trusted. Names are resolved at start and
 *                                         every minute; if a name does not resolve, nothing is trusted (fail closed).
 * Returns { trusts(addr), refresh() }; refresh() resolves names once and returns a promise.
 */
export function proxyTrust(spec = 'loopback', { lookup } = {}) {
  const mode = String(spec).trim().toLowerCase()
  if (mode === 'always') return { trusts: () => true, refresh: async () => {} }
  if (mode === 'never') return { trusts: () => false, refresh: async () => {} }
  if (mode === 'loopback') return { trusts: (a) => isLoopback(normalize(a)) || isLoopback(a), refresh: async () => {} }
  if (mode === 'private') return { trusts: (a) => isPrivate(a), refresh: async () => {} }
  const names = mode.split(',').map((s) => s.trim()).filter(Boolean)
  let ips = new Set(names.filter((n) => /^[\d.]+$|:/.test(n)).map(normalize))
  const refresh = async () => {
    const next = new Set()
    for (const n of names) {
      if (/^[\d.]+$|:/.test(n)) { next.add(normalize(n)); continue }
      try { for (const r of await lookup(n, { all: true })) next.add(normalize(r.address)) } catch { /* not resolvable: not trusted */ }
    }
    ips = next
  }
  return { trusts: (a) => ips.has(normalize(a)), refresh }
}

/**
 * The key a rate limit counts a client address under. An IPv4 address is its own key. An IPv6 address counts as its /64
 * (its first four groups, lower case without leading zeros, as "2001:db8:0:1::/64"): one client usually holds a whole /64
 * and could otherwise step through its addresses to escape a limit. An IPv4-mapped IPv6 address (::ffff:192.0.2.1)
 * counts as the IPv4 address. Anything else (a zone index aside) is returned unchanged.
 */
export function rateLimitKey(addr = '') {
  const raw = String(addr ?? '').trim()
  if (isIPv4(raw)) return raw
  const a = raw.toLowerCase().replace(/%.*$/, '')
  if (!isIPv6(a)) return raw
  // Expand "::" and a dotted IPv4 tail into eight 16-bit groups.
  let text = a
  const tail = text.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (tail) {
    const [b1, b2, b3, b4] = tail.slice(1).map(Number)
    text = `${text.slice(0, tail.index)}${((b1 << 8) | b2).toString(16)}:${((b3 << 8) | b4).toString(16)}`
  }
  const [head, rest] = text.split('::')
  const left = head ? head.split(':') : []
  const right = rest === undefined ? [] : rest ? rest.split(':') : []
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right].map((g) => parseInt(g, 16))
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join('.')
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`
}
