// Seals and opens files off the page's thread (public/file-crypto.js). One worker per file: public/entry-files.js ends it
// when the work is done or cancelled.
import { sealFile, openFile } from './file-crypto.js'

self.onmessage = async ({ data }) => {
  const onProgress = (progress) => self.postMessage({ progress })
  try {
    const result = data.op === 'seal'
      ? await sealFile(data.file, { id: data.id, onProgress })
      : await openFile(data.file, data.meta, { onProgress })
    self.postMessage({ ok: true, result })
  } catch (e) {
    self.postMessage({ ok: false, code: e?.code || 'failed', message: String(e?.message || e) })
  }
}
