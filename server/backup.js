// A consistent copy of the database, taken while Lantern runs:
//   DATA_DIR=/var/lib/lantern node server/backup.js > lantern.db
// VACUUM INTO writes a snapshot next to the database, which is streamed and removed. scripts/backup.sh also saves the
// files and the settings.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * Writes all of `data`, also to a pipe that does not block: when its reader is slower than this script, the pipe is full
 * and a write answers EAGAIN. Then wait a moment and go on.
 */
function writeAll(fd, data) {
  for (let done = 0; done < data.length;) {
    try {
      done += fs.writeSync(fd, data, done)
    } catch (err) {
      if (err.code !== 'EAGAIN') throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
    }
  }
}

/** `out` is a file's path or an open file descriptor (stdout). */
export function backupTo(dbFile, out) {
  const tmp = path.join(path.dirname(dbFile), `.backup-${process.pid}-${Date.now()}.sqlite`)
  try {
    const db = new DatabaseSync(dbFile, { readOnly: true })
    try {
      db.prepare('VACUUM INTO ?').run(tmp)
    } finally {
      db.close()
    }
    const data = fs.readFileSync(tmp)
    if (typeof out === 'number') writeAll(out, data)
    else fs.writeFileSync(out, data)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

if (import.meta.main) { // also when started through a link, as /opt/lantern/current is
  const dataDir = path.resolve(process.env.DATA_DIR || 'data')
  const file = path.join(dataDir, 'lantern.db')
  if (!fs.existsSync(file)) { console.error(`lantern backup: ${file} does not exist`); process.exit(1) }
  backupTo(file, 1) // stdout; not process.stdout.fd: reading process.stdout makes the pipe one that does not block
}
