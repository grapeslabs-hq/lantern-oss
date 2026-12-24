// Errors as RFC 9457 Problem Details (application/problem+json). Never put a stack trace or a secret in `detail`.
export const CONTENT_TYPE = 'application/problem+json'

/** The standard title of each status an app answers with; any other status is titled 'Error'. */
export const TITLES = Object.freeze({
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed',
  406: 'Not Acceptable', 409: 'Conflict', 410: 'Gone', 412: 'Precondition Failed', 413: 'Content Too Large',
  415: 'Unsupported Media Type', 422: 'Unprocessable Content', 429: 'Too Many Requests', 500: 'Internal Server Error',
  501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout',
})

// The members problem() sets itself: extensions cannot replace them.
const OWN = new Set(['type', 'title', 'status', 'detail', 'instance'])

/**
 * A Problem Details body: { type: 'about:blank', title, status, detail? }, then any extension members (`extra`, for
 * example { errors: [...] } or { retry_after: 30 }). Without a title, the status's standard one. `type` replaces
 * about:blank only for a problem type the app's API contract names (a URI clients branch on, for example
 * 'urn:app:quota-exceeded'); most errors need none.
 */
export function problem(status, title, detail, extra, type) {
  const body = { type: type || 'about:blank', title: title || TITLES[status] || 'Error', status, ...(detail ? { detail } : {}) }
  if (extra && typeof extra === 'object') for (const [k, v] of Object.entries(extra)) if (!OWN.has(k)) body[k] = v
  return body
}

/**
 * The whole answer, for routers that are not Node http (Hono, Fastify, a test): { status, headers, body }. The
 * headers say application/problem+json and Cache-Control: no-store, plus `headers` (Allow for a 405, Retry-After for a
 * 429, WWW-Authenticate for a 401). `type`: the problem type, as in problem().
 */
export function problemAnswer(status, title, detail, { headers = {}, extra, type } = {}) {
  return {
    status,
    headers: { 'Content-Type': CONTENT_TYPE, 'Cache-Control': 'no-store', ...headers },
    body: JSON.stringify(problem(status, title, detail, extra, type)),
  }
}

/** Sends a Problem Details answer on a Node http or Express response (only a body for a HEAD request is left out). */
export function sendProblem(res, status, title, detail, options = {}) {
  const a = problemAnswer(status, title, detail, options)
  if (res.headersSent) { res.end(); return }
  res.writeHead(a.status, a.headers)
  res.end(options.method === 'HEAD' || res.req?.method === 'HEAD' ? undefined : a.body)
}

/**
 * Whether a request is a browser asking for a page (Accept names text/html): it gets the app's error page (public/ui/error.js
 * web/errors/), every other client gets Problem Details.
 */
export const wantsHtml = (req) => /\btext\/html\b/i.test(String(req?.headers?.accept || ''))
