// What a file is, from its first bytes and its name. Lantern takes PDFs, photos, audio and video; the type a file is
// shown with always comes from its bytes, never from what was stored beside it, so nothing is ever opened as a page or a
// script (an SVG or HTML file is none of these).

const EXTENSIONS = {
  pdf: 'pdf',
  jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', webp: 'image', heic: 'image', heif: 'image', avif: 'image', tif: 'image', tiff: 'image', bmp: 'image',
  mp3: 'audio', m4a: 'audio', aac: 'audio', wav: 'audio', ogg: 'audio', oga: 'audio', opus: 'audio', flac: 'audio', amr: 'audio', weba: 'audio', caf: 'audio', aif: 'audio', aiff: 'audio',
  mp4: 'video', m4v: 'video', mov: 'video', webm: 'video', mkv: 'video', '3gp': 'video', '3g2': 'video', avi: 'video', ogv: 'video', mpg: 'video', mpeg: 'video', wmv: 'video',
}

export const extensionOf = (name) => (/\.([a-z0-9]{1,5})$/i.exec(String(name || ''))?.[1] || '').toLowerCase()

/** { kind: 'pdf'|'image'|'audio'|'video', type, also } from the first 64 bytes, or null. `also`: other kinds the same container can hold. */
export function sniff(head) {
  const at = (i, text) => [...text].every((c, k) => head[i + k] === c.charCodeAt(0))
  const starts = (...bytes) => bytes.every((b, i) => head[i] === b)
  const is = (kind, type, also = []) => ({ kind, type, also })
  if (at(0, '%PDF-')) return is('pdf', 'application/pdf')
  if (starts(0xff, 0xd8, 0xff)) return is('image', 'image/jpeg')
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return is('image', 'image/png')
  if (at(0, 'GIF87a') || at(0, 'GIF89a')) return is('image', 'image/gif')
  if (at(0, 'RIFF') && at(8, 'WEBP')) return is('image', 'image/webp')
  if (at(0, 'RIFF') && at(8, 'WAVE')) return is('audio', 'audio/wav')
  if (at(0, 'RIFF') && at(8, 'AVI ')) return is('video', 'video/x-msvideo')
  if (starts(0x49, 0x49, 0x2a, 0x00) || starts(0x4d, 0x4d, 0x00, 0x2a)) return is('image', 'image/tiff')
  if (at(0, 'BM')) return is('image', 'image/bmp')
  if (at(0, 'FORM') && (at(8, 'AIFF') || at(8, 'AIFC'))) return is('audio', 'audio/aiff')
  if (at(4, 'ftyp')) {
    if (['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1'].some((b) => at(8, b))) return is('image', 'image/heic')
    if (at(8, 'avif') || at(8, 'avis')) return is('image', 'image/avif')
    if (at(8, 'M4A ') || at(8, 'M4B ')) return is('audio', 'audio/mp4', ['video'])
    if (at(8, 'qt  ')) return is('video', 'video/quicktime')
    return is('video', 'video/mp4', ['audio'])
  }
  if (['moov', 'mdat', 'wide', 'free', 'skip'].some((a) => at(4, a))) return is('video', 'video/quicktime') // old QuickTime
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) return is('video', 'video/webm', ['audio'])
  if (at(0, 'OggS')) return is('audio', 'audio/ogg', ['video'])
  if (at(0, 'fLaC')) return is('audio', 'audio/flac')
  if (at(0, '#!AMR')) return is('audio', 'audio/amr')
  if (at(0, 'caff')) return is('audio', 'audio/x-caf')
  if (at(0, 'ID3')) return is('audio', 'audio/mpeg')
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) return is('audio', 'audio/aac') // ADTS
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && (head[1] & 0x06) !== 0) return is('audio', 'audio/mpeg')
  if (starts(0x00, 0x00, 0x01, 0xba) || starts(0x00, 0x00, 0x01, 0xb3)) return is('video', 'video/mpeg')
  if (starts(0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11)) return is('video', 'video/x-ms-wmv', ['audio'])
  return null
}

/** The type to show the file with: from its bytes, the name only telling audio from video in a shared container. */
export function typeOf(name, head) {
  const found = sniff(head)
  if (!found) return null
  const named = EXTENSIONS[extensionOf(name)]
  if (named && named !== found.kind && found.also.includes(named)) return { kind: named, type: found.type.replace(/^[a-z]+\//, `${named}/`) }
  return { kind: found.kind, type: found.type }
}

/** Whether a person may add it: its name ends like a PDF, photo, audio or video file and its bytes agree. */
export function accepted(name, head) {
  const named = EXTENSIONS[extensionOf(name)]
  const found = sniff(head)
  if (!named || !found || (found.kind !== named && !found.also.includes(named))) return null
  return typeOf(name, head)
}

/** A file name safe to offer for saving: no path, no control or direction-changing characters, not too long. */
export function safeName(name) {
  let s = String(name || '').replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '').replace(/[/\\:*?"<>|]/g, '_').replace(/^[.\s]+/, '').trim()
  if (s.length > 120) {
    const ext = extensionOf(s)
    s = ext ? `${s.slice(0, 119 - ext.length)}.${ext}` : s.slice(0, 120)
  }
  return s || 'file'
}
