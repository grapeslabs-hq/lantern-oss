// The whole copy through a pipe (server/backup.js, as scripts/backup.sh runs it), to a reader slower than the script: a
// copy over 64 KB is more than a pipe holds.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../server/backup.js', import.meta.url))
const NON_BLOCKING = 'data:text/javascript,import net from "node:net"; new net.Socket({ fd: 1, readable: false, writable: true })'

for (const [pipe, args] of [['as it is run', []], ['a pipe that does not block', ['--import', NON_BLOCKING]]]) test(`a database larger than a pipe holds arrives whole, also when the reader is slow: ${pipe}`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lantern-backup-'))
  try {
    const db = new DatabaseSync(join(dir, 'lantern.db'))
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, data BLOB)')
    const add = db.prepare('INSERT INTO t (data) VALUES (randomblob(100000))')
    for (let i = 0; i < 30; i++) add.run()
    db.close()
    const child = spawn(process.execPath, [...args, SCRIPT], { env: { ...process.env, DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'] })
    let errors = ''
    child.stderr.on('data', (d) => { errors += d })
    const closed = once(child, 'close')
    await new Promise((r) => setTimeout(r, 500)) // the pipe is full long before anybody reads
    const chunks = []
    child.stdout.on('data', (d) => chunks.push(d))
    const [code] = await closed
    assert.equal(code, 0, errors)
    const copy = join(dir, 'copy.sqlite')
    writeFileSync(copy, Buffer.concat(chunks))
    const read = new DatabaseSync(copy, { readOnly: true })
    assert.equal(read.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.equal(read.prepare('SELECT count(*) AS n FROM t WHERE length(data) = 100000').get().n, 30)
    read.close()
    assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith('.backup-')), [], 'nothing left behind')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('it also runs through a link to the release, as on a server', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lantern-backup-'))
  try {
    new DatabaseSync(join(dir, 'lantern.db')).exec('CREATE TABLE t (id INTEGER)')
    symlinkSync(fileURLToPath(new URL('..', import.meta.url)), join(dir, 'current'))
    const child = spawn(process.execPath, [join(dir, 'current', 'server', 'backup.js')], { env: { ...process.env, DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'inherit'] })
    const chunks = []
    child.stdout.on('data', (d) => chunks.push(d))
    const [code] = await once(child, 'close')
    assert.equal(code, 0)
    assert.equal(Buffer.concat(chunks).subarray(0, 15).toString(), 'SQLite format 3')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
