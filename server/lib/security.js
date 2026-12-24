// The security headers of every answer: a strict Content-Security-Policy (nothing from any other site, no inline
// script or style) and friends.

// A source must be one token: a ';', ',' or white space would end the directive or the header (header injection).
const SOURCE = /^[^\s;,]+$/

// The base policy, in the order the header lists it.
const BASE = () => ({
  'default-src': ["'none'"],
  'script-src': ["'self'"],
  'style-src': ["'self'"],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'connect-src': ["'self'"],
  'frame-src': ["'none'"],
  'worker-src': ["'self'"],
  'manifest-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'none'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'none'"],
})

/** The Content-Security-Policy value; `add` is { directive: [sources] } on top of the base. */
export function contentSecurityPolicy({ add = {} } = {}) {
  const d = BASE()
  for (const [name, sources] of Object.entries(add)) {
    const list = d[name] || (d[name] = [])
    for (const s of sources) {
      if (typeof s !== 'string' || !SOURCE.test(s)) throw new TypeError(`content security policy: ${name} source ${JSON.stringify(s)} is not one token`)
      if (!list.includes(s)) list.push(s)
    }
    // a directive with other sources cannot also say 'none'
    if (list.length > 1 && list.includes("'none'")) list.splice(list.indexOf("'none'"), 1)
  }
  return Object.entries(d).map(([name, list]) => `${name} ${list.join(' ')}`).join('; ')
}

/** Every security header, the policy included (options as contentSecurityPolicy). */
export function securityHeaders(options = {}) {
  return {
    'Content-Security-Policy': contentSecurityPolicy(options),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  }
}
