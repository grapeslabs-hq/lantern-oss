// The files of an entry, in the page (public/app.js): adding them in the editor, opening and saving them, and listing
// them on the page a chosen person reads and prints. Each file is sealed before it is uploaded and opened after it is
// downloaded, here (public/file-worker.js): the server only sees sealed bytes. Opened files live in
// blob: addresses that release() forgets when the view changes or the Lantern locks.
import { newId } from './crypto.js'
import { accepted, typeOf, safeName, extensionOf } from './file-types.js'

const ICONS = { pdf: '📄', image: '🖼️', audio: '🎙️', video: '🎬' }
const cancelled = () => new DOMException('cancelled', 'AbortError')

/** One seal or open in a worker of its own, ended when done or cancelled. */
function inWorker(message, { signal, onProgress }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled())
    const worker = new Worker('/file-worker.js', { type: 'module' })
    const end = () => { worker.terminate(); signal.removeEventListener('abort', stop) }
    const stop = () => { end(); reject(cancelled()) }
    signal.addEventListener('abort', stop)
    worker.onerror = (e) => { end(); reject(new Error(e.message || 'the file worker failed')) }
    worker.onmessage = ({ data }) => {
      if (data.progress !== undefined) return onProgress(data.progress)
      end()
      if (data.ok) resolve(data.result)
      else reject(Object.assign(new Error(data.message), { code: data.code }))
    }
    worker.postMessage(message)
  })
}

/** The sealed bytes to or from the file store, with progress (fetch cannot report an upload's). */
function transfer(method, url, { headers = {}, body = null, signal, onProgress }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled())
    const x = new XMLHttpRequest()
    x.open(method, url)
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v)
    x.responseType = method === 'GET' ? 'blob' : 'text'
    const progress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total) }
    if (method === 'GET') x.onprogress = progress
    else x.upload.onprogress = progress
    const failed = () => reject(Object.assign(new Error(`file store ${x.status}`), { code: 'transfer' }))
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve(x.response) : failed())
    x.onerror = failed
    x.onabort = () => reject(cancelled())
    signal.addEventListener('abort', () => x.abort(), { once: true })
    x.send(body)
  })
}

export function fileViews({ h, t, lang, api, keepAlive, ApiError }) {
  const urls = new Set()
  const running = new Set()

  /** Forgets the opened files and stops what is under way (the view changes, or the Lantern locks). */
  function release() {
    for (const c of running) c.abort()
    running.clear()
    for (const url of urls) URL.revokeObjectURL(url)
    urls.clear()
  }
  const task = () => { const c = new AbortController(); running.add(c); return c }

  const number = (value, options) => new Intl.NumberFormat(lang, options).format(value)
  function size(bytes) {
    const [value, unit] = bytes >= 1073741824 ? [bytes / 1073741824, 'gigabyte'] : bytes >= 1048576 ? [bytes / 1048576, 'megabyte'] : [bytes > 0 ? Math.max(1, Math.round(bytes / 1024)) : 0, 'kilobyte']
    return number(value, { style: 'unit', unit, maximumFractionDigits: 1 })
  }
  const percent = (p) => number(p, { style: 'percent', maximumFractionDigits: 0 })
  const kindOf = (meta) => (/^(image|audio|video)\//.exec(meta.type || '')?.[1]) || (extensionOf(meta.name) === 'pdf' ? 'pdf' : null)
  const nameLine = (meta) => [
    h('span', { class: 'file-icon', 'aria-hidden': 'true' }, ICONS[kindOf(meta)] || '📎'),
    h('span', { class: 'file-name', dir: 'auto' }, safeName(meta.name)),
    h('span', { class: 'hint' }, size(meta.size)),
  ]

  // ---- opening one file

  /** The preview of an opened file, by what its bytes are (never by what is stored beside it). */
  function preview(kind, url, meta) {
    const cannot = () => h('p', { class: 'hint' }, t('files.cannot_show'))
    let el = null
    if (kind === 'image') el = h('img', { src: url, alt: safeName(meta.name) })
    else if (kind === 'audio') el = h('audio', { src: url, controls: true, preload: 'metadata' })
    else if (kind === 'video') el = h('video', { src: url, controls: true, preload: 'metadata', playsinline: true })
    el?.addEventListener('error', () => el.replaceWith(cannot()))
    return el
  }

  /**
   * A button that fetches the file (`link()` answers { url }), opens it and shows it, with a link to save a copy under
   * its name. 
   */
  function opener(meta, link, status, shown) {
    const button = h('button', { type: 'button', class: 'button small ghost' }, t('files.open'))
    button.addEventListener('click', async () => {
      button.disabled = true
      status.className = 'file-status hint'
      const name = safeName(meta.name)
      const c = task()
      const step = (key) => (p) => { keepAlive(); status.textContent = t(key, { name, percent: percent(p) }) }
      try {
        step('files.downloading')(0)
        const { url } = await link()
        const sealed = await transfer('GET', url, { signal: c.signal, onProgress: step('files.downloading') })
        step('files.opening')(0)
        const plain = await inWorker({ op: 'open', file: sealed, meta }, { signal: c.signal, onProgress: step('files.opening') })
        const found = typeOf(meta.name, new Uint8Array(await plain.slice(0, 64).arrayBuffer()))
        if (c.signal.aborted) return
        const at = URL.createObjectURL(new Blob([plain], { type: found?.type || 'application/octet-stream' }))
        urls.add(at)
        const view = preview(found?.kind, at, meta)
        shown.replaceChildren(...[view, h('p', {}, h('a', { class: 'button small', href: at, download: name }, t('files.save_copy')))].filter(Boolean))
        status.textContent = ''
        button.remove()
      } catch (e) {
        button.disabled = false
        if (e?.name === 'AbortError') return
        status.className = 'file-status error'
        status.textContent = e?.code === 'integrity' ? t('files.broken') : e instanceof ApiError ? e.message : t('files.download_failed')
      } finally { running.delete(c) }
    })
    return button
  }

  /** A stored file in a list: its name, then Open, or why it cannot be opened now. `extra` sits beside the button. */
  function stored(meta, { link, note = null, extra = [] }) {
    const status = h('p', { class: 'file-status hint', role: 'status' }, note || '')
    const shown = h('div', { class: 'file-preview no-print' })
    return h('li', { class: 'file' },
      h('p', { class: 'file-head' }, nameLine(meta), h('span', { class: 'print-only' }, ` (${t('files.saved_separately')})`)),
      h('p', { class: 'file-actions no-print' }, link ? opener(meta, link, status, shown) : null, extra),
      status, shown)
  }

  // ---- the page a chosen person reads

  /** The files of one entry. `held`: the ids the server holds for it; `link(id)` answers { url }. */
  function readerList(metas, { held, link }) {
    if (!metas?.length) return null
    return h('div', { class: 'files' },
      h('h4', {}, t('files.title')),
      h('ul', { class: 'file-list' }, metas.map((m) => stored(m, held.has(m.id) ? { link: () => link(m.id) } : { note: t('files.missing') }))))
  }

  // ---- the editor

  /**
   * The Files part of an entry's editor. `previous`: the files sealed in the entry; `rows`: the ids the server holds for
   * it; `on`: files can be added (FILES_ENABLED; what is there is opened, saved and removed either way). Returns
   * { node, commit(), reset() }: commit() seals and uploads what was added and answers what the save needs; reset()
   * forgets the uploads, when the server says they are gone.
   */
  function editor({ previous, rows, on }) {
    const removed = new Set()
    const added = [] // { file, name, type, meta (once uploaded), row, status }
    const inEntry = new Set(rows)
    let info = null

    const list = h('ul', { class: 'file-list' })
    const newList = h('ul', { class: 'file-list' })
    const adder = h('div', { class: 'file-adder' })
    const problems = h('div', { role: 'alert' })
    const usage = h('p', { class: 'hint' })

    function renderPrevious() {
      list.replaceChildren(...previous.map((m) => {
        if (removed.has(m.id)) {
          return h('li', { class: 'file removed' }, h('p', { class: 'file-head' }, nameLine(m)),
            h('p', { class: 'file-actions' }, h('span', { class: 'hint' }, t('files.removing')), h('button', { type: 'button', class: 'link', onclick: () => { removed.delete(m.id); renderPrevious() } }, t('files.keep'))))
        }
        const remove = h('button', { type: 'button', class: 'link', onclick: () => { removed.add(m.id); renderPrevious() } }, t('files.remove'))
        return stored(m, inEntry.has(m.id) ? { link: () => api('GET', `/api/files/${m.id}/link`), extra: [remove] } : { note: t('files.missing'), extra: [remove] })
      }))
    }

    function renderAdded() {
      newList.replaceChildren(...added.map((item) => item.row))
    }

    function add(file, name, type) {
      const status = h('p', { class: 'file-status hint', role: 'status' }, t('files.on_save'))
      const item = { file, name, type, meta: null, status }
      const remove = h('button', { type: 'button', class: 'link', onclick: () => {
        added.splice(added.indexOf(item), 1)
        if (item.meta) api('DELETE', `/api/files/${item.meta.id}`).catch(() => {})
        renderAdded()
      } }, t('files.remove'))
      item.row = h('li', { class: 'file' }, h('p', { class: 'file-head' }, nameLine({ name, type, size: file.size })), h('p', { class: 'file-actions' }, remove), status)
      added.push(item)
    }

    async function choose(chosen) {
      const refused = []
      for (const file of chosen) {
        const name = safeName(file.name)
        const count = info.count - removed.size + added.length
        if (!file.size) { refused.push(t('files.empty', { name })); continue }
        if (file.size > info.maxBytes) { refused.push(t('files.too_big', { name, size: size(info.maxBytes) })); continue }
        let kind = null
        try { kind = accepted(name, new Uint8Array(await file.slice(0, 64).arrayBuffer())) } catch { refused.push(t('files.changed', { name })); continue }
        if (!kind) { refused.push(t('files.bad_type', { name })); continue }
        if (count >= info.maxCount) { refused.push(t('api.too_many_files', { count: info.maxCount })); break }
        add(file, name, kind.type)
      }
      problems.replaceChildren(...refused.map((text) => h('p', { class: 'notice error' }, text)))
      renderAdded()
    }

    function renderAdder() {
      node.hidden = false
      if (!info.available) return adder.replaceChildren(h('p', { class: 'notice info' }, t('api.files_unavailable')))
      const input = h('input', { type: 'file', multiple: true, accept: '.pdf,image/*,audio/*,video/*,.m4a,.opus,.amr,.mkv,.heic' })
      input.addEventListener('change', async () => {
        const chosen = [...input.files]
        input.value = ''
        await choose(chosen)
      })
      adder.replaceChildren(h('label', { class: 'field' }, h('span', { class: 'label' }, t('files.add')), input, h('span', { class: 'hint' }, t('files.add_hint', { size: size(info.maxBytes) }))), usage)
      usage.textContent = [
        t('files.count', { count: info.count, max: info.maxCount }),
        info.usage ? t('files.usage', { used: size(info.usage.usedBytes), limit: size(info.usage.limitBytes) }) : '',
      ].filter(Boolean).join(' ')
    }

    const node = on || previous.length
      ? h('fieldset', { class: 'files' }, h('legend', {}, t('files.title')), on ? h('p', { class: 'hint' }, t('files.hint')) : null, list, newList, problems, adder)
      : null
    renderPrevious()
    function loadInfo() {
      return api('GET', '/api/files').then((answer) => { info = answer; renderAdder() })
        .catch((e) => { node.hidden = false; adder.replaceChildren(h('p', { class: 'notice info' }, e instanceof ApiError ? e.message : t('app.error.generic'))) })
    }
    if (on) {
      node.hidden = !previous.length // until the server says who may add files
      loadInfo()
    }

    /** Seals and uploads one file; answers what the entry keeps of it. */
    async function upload(item, signal) {
      const id = newId()
      const step = (key) => (p) => { keepAlive(); item.status.textContent = t(key, { name: item.name, percent: percent(p) }) }
      try {
        step('files.sealing')(0)
        const sealed = await inWorker({ op: 'seal', file: item.file, id }, { signal, onProgress: step('files.sealing') })
        const ticket = await api('POST', '/api/files', { id, size: sealed.blob.size, sha256: sealed.sha256 })
        try {
          step('files.uploading')(0)
          await transfer('PUT', ticket.uploadURL, { headers: ticket.headers, body: sealed.blob, signal, onProgress: step('files.uploading') })
          await api('POST', `/api/files/${id}/complete`)
        } catch (e) {
          api('DELETE', `/api/files/${id}`).catch(() => {}) // the place it took; the next try takes a new one
          throw e
        }
        item.status.textContent = t('files.ready')
        return { ...sealed.meta, name: item.name, type: item.type }
      } catch (e) {
        item.status.textContent = t('files.on_save')
        if (e?.name === 'AbortError' || e instanceof ApiError) throw e
        throw new ApiError(0, e?.code || 'failed', t(e?.code === 'changed' ? 'files.changed' : 'files.upload_failed', { name: item.name }))
      }
    }

    async function commit() {
      const c = task()
      const warn = (ev) => ev.preventDefault()
      window.addEventListener('beforeunload', warn)
      if (node) node.disabled = true // nothing is added or removed while it is being sent
      try {
        for (const item of added) if (!item.meta) item.meta = await upload(item, c.signal)
        if (c.signal.aborted) throw cancelled()
      } finally {
        window.removeEventListener('beforeunload', warn)
        if (node) node.disabled = false
        running.delete(c)
      }
      return {
        content: [...previous.filter((m) => !removed.has(m.id)), ...added.map((item) => item.meta)],
        files: [...rows.filter((id) => !removed.has(id)), ...added.map((item) => item.meta.id)],
        removeFiles: rows.filter((id) => removed.has(id)),
      }
    }

    function reset() {
      for (const item of added) { item.meta = null; item.status.textContent = t('files.on_save') }
    }

    return { node, commit, reset }
  }

  return { editor, readerList, release }
}
