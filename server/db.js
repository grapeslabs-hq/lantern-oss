// Storage: one SQLite file (node:sqlite, built in): the accounts, the Lanterns (one per account), their sealed entries,
// the people they trust, what happened (events) and sign-in sessions. Nothing written in a Lantern can be read without the
// keys people hold: entries are sealed in the browser (public/crypto.js). In clear: the account's name and email, the names
// and emails of the owner's people (to tell them when it opens), the check-in settings and dates, and which person may read
// which entry.
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createAtRest, isSealed } from './atrest.js'

const hashId = (sid) => createHash('sha256').update(String(sid)).digest('base64url')
/** The proof of the master key as stored: only a hash of it (public/crypto.js proofOf). */
export const proofHash = (proof) => createHash('sha256').update(`lantern/proof/${proof}`).digest('base64url')
/** An address as the invitation counters know it: lower case, without a +tag, and only its hash is kept. */
const addressKey = (email) => createHash('sha256').update(String(email).trim().toLowerCase().replace(/\+[^@]*(?=@)/, '')).digest('base64url')
const DAY = 86_400_000
/** Mail to the owner about a change (server/schedule.js notifyOwner): it survives a change of state; the old state's emails do not. */
export const NOTICE_KINDS = ['deleted', 'person_removed', 'card_replaced', 'opens_sooner', 'keys_changed']

export const STATES = ['active', 'overdue', 'waiting', 'open']

/**
 * `atRestKey` (LANTERN_AT_REST_KEY, server/atrest.js) seals the server halves and card checks of the people; without it
 * they stay as they are and `log.warn` says so. Throws when sealed values exist and the key is missing or wrong.
 */
export function openDb(file, { now = Date.now, atRestKey = '', log = console } = {}) {
  const atRest = createAtRest(atRestKey)
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS vaults (
      id INTEGER PRIMARY KEY,
      owner_sub TEXT NOT NULL UNIQUE,
      owner_name TEXT NOT NULL,
      owner_email TEXT,
      lang TEXT NOT NULL DEFAULT 'en',
      tz TEXT,
      crypto TEXT NOT NULL,
      checkin_days INTEGER NOT NULL,
      grace_days INTEGER NOT NULL,
      wait_days INTEGER NOT NULL,
      allow_requests INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL DEFAULT 'active',
      state_since INTEGER NOT NULL,
      last_checkin_at INTEGER NOT NULL,
      reminder_at INTEGER,
      opens_at INTEGER,
      wait_reason TEXT,
      requested_by TEXT,
      checkin_token TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      warned_at INTEGER,
      proof_hash TEXT
    );
    CREATE TABLE IF NOT EXISTS entries (
      id TEXT PRIMARY KEY,
      vault_id INTEGER NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      owner_key TEXT NOT NULL,
      audience TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS entries_vault ON entries (vault_id, created_at);
    CREATE TABLE IF NOT EXISTS contacts (
      id TEXT PRIMARY KEY,
      vault_id INTEGER NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      relation TEXT NOT NULL DEFAULT '',
      lang TEXT,
      server_half TEXT NOT NULL,
      key_check TEXT NOT NULL,
      owner_wrap TEXT NOT NULL,
      card_wrap TEXT NOT NULL,
      signup_sub TEXT, -- the account made from this card's page (server/auth.js): one per card
      linked_sub TEXT,
      accepted_at INTEGER,
      last_opened_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS contacts_vault ON contacts (vault_id, created_at);
    CREATE INDEX IF NOT EXISTS contacts_linked ON contacts (linked_sub);
    CREATE TABLE IF NOT EXISTS grants (
      entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
      contact_id TEXT NOT NULL REFERENCES contacts (id) ON DELETE CASCADE,
      sealed_key TEXT NOT NULL,
      PRIMARY KEY (entry_id, contact_id)
    );
    CREATE INDEX IF NOT EXISTS grants_contact ON grants (contact_id);
    -- Files attached to entries (server/files.js). The bytes are sealed in the browser and kept in the file store; here
    -- only the ids, the sealed size and where the file belongs. entry_id is empty until the entry it was uploaded for is
    -- saved. Every way a row goes, cascades included, queues the object for deletion (the trigger).
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      object_id TEXT NOT NULL UNIQUE,
      vault_id INTEGER NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
      entry_id TEXT REFERENCES entries (id) ON DELETE CASCADE,
      size INTEGER NOT NULL,
      completed_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS files_vault ON files (vault_id, created_at);
    CREATE INDEX IF NOT EXISTS files_entry ON files (entry_id);
    CREATE TABLE IF NOT EXISTS file_deletes (
      object_id TEXT PRIMARY KEY
    );
    CREATE TRIGGER IF NOT EXISTS files_queue_delete AFTER DELETE ON files BEGIN
      INSERT OR IGNORE INTO file_deletes (object_id) VALUES (OLD.object_id);
    END;
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY,
      vault_id INTEGER NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      contact_id TEXT,
      contact_name TEXT,
      detail TEXT,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_vault ON events (vault_id, at DESC);
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      password TEXT NOT NULL,
      language TEXT,
      tz TEXT,
      verified_at INTEGER,
      entered_at INTEGER,
      created_at INTEGER NOT NULL
    );
    -- Links sent by email (confirm an address, choose a new password): only the hash of each, used once.
    CREATE TABLE IF NOT EXISTS tokens (
      hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    -- Emails that have not been accepted yet (server/outbox.js): kept here so a restart loses none and a retry sends the
    -- same message under the same idempotency key. A row leaves the table once its result is final (the Activity keeps it).
    CREATE TABLE IF NOT EXISTS outbox (
      id INTEGER PRIMARY KEY,
      vault_id INTEGER NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
      audience TEXT NOT NULL,
      kind TEXT NOT NULL,
      contact_id TEXT,
      contact_name TEXT,
      to_email TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      html TEXT, -- the designed version of the same words (server/mail-html.js)
      language TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      warns INTEGER NOT NULL DEFAULT 0,
      phase INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      noted INTEGER NOT NULL DEFAULT 0,
      first_at INTEGER NOT NULL,
      next_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS outbox_due ON outbox (next_at);
    CREATE INDEX IF NOT EXISTS outbox_vault ON outbox (vault_id);
    CREATE TABLE IF NOT EXISTS meta (
      name TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    -- Invitations sent, to count them (takeInvite). Not tied to a Lantern or a person: deleting either must not free the
    -- allowance. Only a hash of the address is kept, and rows older than two days are dropped.
    CREATE TABLE IF NOT EXISTS invites (
      owner_sub TEXT NOT NULL,
      addr TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS invites_owner ON invites (owner_sub, at);
    CREATE INDEX IF NOT EXISTS invites_addr ON invites (addr, at);
  `)
  // The people's server halves and card checks are sealed with LANTERN_AT_REST_KEY (see server/atrest.js). Done at every
  // start: rows written before the key was set are sealed now; a missing or wrong key for sealed rows stops the start.
  const place = (id, column) => `contact/${id}/${column}`
  {
    const rows = db.prepare('SELECT id, server_half, key_check FROM contacts').all()
    const sealedRows = rows.filter((r) => isSealed(r.server_half) || isSealed(r.key_check))
    if (sealedRows.length) atRest.open(sealedRows[0].server_half, place(sealedRows[0].id, 'server_half')) // throws: no key, or the wrong one
    if (!atRest.enabled) {
      log.warn('lantern: LANTERN_AT_REST_KEY is not set: the server halves and card checks of the people are stored in plain text in the database and its backups. Set it (see .env.example); the next start encrypts what is stored')
    } else {
      const plain = rows.filter((r) => !isSealed(r.server_half) || !isSealed(r.key_check))
      if (plain.length) {
        db.exec('BEGIN IMMEDIATE')
        try {
          const upd = db.prepare('UPDATE contacts SET server_half = ?, key_check = ? WHERE id = ?')
          for (const r of plain) upd.run(atRest.seal(atRest.open(r.server_half, place(r.id, 'server_half')), place(r.id, 'server_half')), atRest.seal(atRest.open(r.key_check, place(r.id, 'key_check')), place(r.id, 'key_check')), r.id)
          db.exec('COMMIT')
        } catch (e) { db.exec('ROLLBACK'); throw e }
        log.log(`lantern: ${plain.length} stored key half(s) encrypted with LANTERN_AT_REST_KEY`)
      }
    }
  }
  // A person as the code uses them: the sealed halves opened.
  const reveal = (c) => c && { ...c, server_half: atRest.open(c.server_half, place(c.id, 'server_half')), key_check: atRest.open(c.key_check, place(c.id, 'key_check')) }

  const tx = (fn) => (...args) => {
    db.exec('BEGIN IMMEDIATE')
    try { const r = fn(...args); db.exec('COMMIT'); return r } catch (e) { db.exec('ROLLBACK'); throw e }
  }
  const token = () => randomBytes(24).toString('base64url')

  const q = {
    vaultBySub: db.prepare('SELECT * FROM vaults WHERE owner_sub = ?'),
    vaultById: db.prepare('SELECT * FROM vaults WHERE id = ?'),
    entries: db.prepare('SELECT id, body, owner_key, audience, created_at, updated_at FROM entries WHERE vault_id = ? ORDER BY created_at, id'),
    entry: db.prepare('SELECT * FROM entries WHERE id = ? AND vault_id = ?'),
    grantsOfVault: db.prepare('SELECT g.entry_id, g.contact_id FROM grants g JOIN entries e ON e.id = g.entry_id WHERE e.vault_id = ?'),
    contacts: db.prepare('SELECT * FROM contacts WHERE vault_id = ? ORDER BY created_at, id'),
    contact: db.prepare('SELECT * FROM contacts WHERE id = ?'),
    heldBy: db.prepare(`SELECT c.id, c.vault_id, v.owner_name, v.state, v.opens_at FROM contacts c JOIN vaults v ON v.id = c.vault_id
      WHERE c.linked_sub = ? ORDER BY c.accepted_at`),
    events: db.prepare('SELECT kind, contact_name, detail, at FROM events WHERE vault_id = ? ORDER BY at DESC, id DESC LIMIT ?'),
    addEvent: db.prepare('INSERT INTO events (vault_id, kind, contact_id, contact_name, detail, at) VALUES (?, ?, ?, ?, ?, ?)'),
    sessionPut: db.prepare('INSERT INTO sessions (id, data, expires_at) VALUES (?, ?, ?)'),
    sessionGet: db.prepare('SELECT data, expires_at FROM sessions WHERE id = ?'),
    sessionDel: db.prepare('DELETE FROM sessions WHERE id = ?'),
    sessionSet: db.prepare('UPDATE sessions SET data = ? WHERE id = ?'),
    sessionPurge: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
  }

  /** Removes a person from a Lantern: their key card, the entry keys sealed for them, their mail; the Activity says so. */
  const removeContact = (vaultId, id) => {
    const c = q.contact.get(id)
    if (!c || c.vault_id !== vaultId) return false
    db.prepare('DELETE FROM contacts WHERE id = ?').run(id)
    db.prepare('DELETE FROM outbox WHERE contact_id = ?').run(id)
    q.addEvent.run(vaultId, 'contact_removed', null, c.name, null, now())
    return true
  }

  const api = {
    // ---- Lanterns
    vaultOf: (sub) => q.vaultBySub.get(sub) ?? null,
    vault: (id) => q.vaultById.get(id) ?? null,

    createVault: tx(({ sub, name, email, lang, tz, crypto, checkinDays, graceDays, waitDays, proof = null }) => {
      const t = now()
      const r = db.prepare(`INSERT INTO vaults (owner_sub, owner_name, owner_email, lang, tz, crypto, checkin_days, grace_days, wait_days,
        state, state_since, last_checkin_at, checkin_token, created_at, updated_at, proof_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`)
        .run(sub, name, email ?? null, lang, tz ?? null, JSON.stringify(crypto), checkinDays, graceDays, waitDays, t, t, token(), t, t, proof ? proofHash(proof) : null)
      const id = Number(r.lastInsertRowid)
      q.addEvent.run(id, 'created', null, null, null, t)
      return id
    }),

    /** The owner's own details, refreshed at each visit: name, email, language and time zone for their emails. */
    touchOwner(id, { name, email, lang, tz }) {
      db.prepare('UPDATE vaults SET owner_email = COALESCE(?, owner_email), lang = COALESCE(?, lang), tz = COALESCE(?, tz) WHERE id = ?')
        .run(email ?? null, lang ?? null, tz ?? null, id)
      if (email) db.prepare("UPDATE outbox SET to_email = ? WHERE vault_id = ? AND audience = 'owner'").run(email, id)
      if (name) db.prepare("UPDATE vaults SET owner_name = ? WHERE id = ? AND owner_name = ''").run(name, id)
    },

    setSettings(id, { name, checkinDays, graceDays, waitDays, allowRequests }) {
      db.prepare('UPDATE vaults SET owner_name = ?, checkin_days = ?, grace_days = ?, wait_days = ?, allow_requests = ?, updated_at = ? WHERE id = ?')
        .run(name, checkinDays, graceDays, waitDays, allowRequests ? 1 : 0, now(), id)
      q.addEvent.run(id, 'settings', null, null, null, now())
    },

    /**
     * The proof of the master key a Lantern asks for before something that cannot be undone. A Lantern made before proofs
     * existed gets its proof the first time its owner unlocks it (only while it has none); it never changes after that.
     */
    setProof(id, proof) {
      return db.prepare('UPDATE vaults SET proof_hash = ? WHERE id = ? AND proof_hash IS NULL').run(proofHash(proof), id).changes === 1
    },
    /** Is `proof` the owner's proof of the master key? */
    proofOk(id, proof) {
      const stored = q.vaultById.get(id)?.proof_hash
      if (!stored || typeof proof !== 'string') return false
      const a = Buffer.from(stored)
      const b = Buffer.from(proofHash(proof))
      return a.length === b.length && timingSafeEqual(a, b)
    },

    setCrypto(id, crypto, kind) {
      db.prepare('UPDATE vaults SET crypto = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(crypto), now(), id)
      q.addEvent.run(id, kind, null, null, null, now())
    },

    /** Moves a Lantern to another state (server/schedule.js decides which); `fields` are the columns that change with it. */
    setState(id, state, fields = {}) {
      const cols = { state, state_since: now(), reminder_at: null, opens_at: null, wait_reason: null, requested_by: null, warned_at: null, ...fields }
      // An open Lantern gets a new check-in token: the links in the owner's old emails no longer close it again (the owner
      // does that, signed in, and checkIn() makes another token then).
      if (state === 'open' && !fields.checkin_token) cols.checkin_token = token()
      const names = Object.keys(cols)
      db.prepare(`UPDATE vaults SET ${names.map((n) => `${n} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...names.map((n) => cols[n]), now(), id)
      // What was waiting to go out for the old state is moot: the owner's emails, and the person's "it is open" and
      // "request received". Mail queued after this call belongs to the new state.
      db.prepare(`DELETE FROM outbox WHERE vault_id = ? AND ((audience = 'owner' AND kind NOT IN (${NOTICE_KINDS.map((k) => `'${k}'`).join(', ')})) OR kind IN ('open', 'request_received'))`).run(id)
    },

    /** Runs `fn` as one transaction (no other transaction function inside it). */
    transaction: (fn) => tx(fn)(),

    /**
     * The owner was warned (an email accepted, or the warning shown in the app) for the state that began at `phase`:
     * the period before the next step starts now, and `reminderAt` is the next reminder. In waiting it also moves opens_at to at least `at` + the waiting period.
     * True only the first time in a state.
     */
    markWarned(id, phase, at, reminderAt) {
      const v = q.vaultById.get(id)
      if (!v || v.state_since !== phase || v.warned_at !== null || !['overdue', 'waiting'].includes(v.state)) return false
      db.prepare('UPDATE vaults SET warned_at = ?, reminder_at = ?, opens_at = CASE WHEN state = \'waiting\' THEN MAX(COALESCE(opens_at, 0), ?) ELSE opens_at END WHERE id = ?')
        .run(at, reminderAt, at + v.wait_days * 86_400_000, id)
      return true
    },

    /**
     * After downtime nobody was reminded and nobody could check in: every overdue or waiting Lantern starts its period
     * again, with a new warning (warned_at empty, a warning due now), and opens no sooner than a whole waiting period away.
     */
    restartPeriods(at) {
      return db.prepare(`UPDATE vaults SET warned_at = NULL, reminder_at = ?,
        opens_at = CASE WHEN state = 'waiting' THEN MAX(COALESCE(opens_at, 0), ? + wait_days * 86400000) ELSE opens_at END
        WHERE state IN ('overdue', 'waiting')`).run(at, at).changes
    },

    meta: (name) => db.prepare('SELECT value FROM meta WHERE name = ?').get(name)?.value ?? null,
    setMeta: (name, value) => db.prepare('INSERT INTO meta (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value').run(name, String(value)),

    // ---- the outbox (server/outbox.js)
    queueMail(m, first, next) {
      const r = db.prepare(`INSERT OR IGNORE INTO outbox (vault_id, audience, kind, contact_id, contact_name, to_email, subject, body, html, language, idempotency_key, warns, phase, first_at, next_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(m.vaultId, m.audience, m.kind, m.contactId ?? null, m.contactName ?? null, m.to, m.subject, m.text, m.html ?? null, m.language, m.idempotencyKey, m.warns ? 1 : 0, m.phase ?? null, first, next)
      return r.changes ? Number(r.lastInsertRowid) : (db.prepare('SELECT id FROM outbox WHERE idempotency_key = ?').get(m.idempotencyKey)?.id ?? null)
    },
    mail: (id) => db.prepare('SELECT * FROM outbox WHERE id = ?').get(id) ?? null,
    // The owner's emails (warnings, notices of changes) come before everything else: invitations never hold them back.
    dueMail: (t, limit) => db.prepare("SELECT id FROM outbox WHERE next_at <= ? ORDER BY audience = 'owner' DESC, next_at, id LIMIT ?").all(t, limit).map((r) => r.id),
    retryMail: (id, attempts, nextAt) => db.prepare('UPDATE outbox SET attempts = ?, next_at = ?, noted = 1 WHERE id = ?').run(attempts, nextAt, id),
    deleteMail: (id) => db.prepare('DELETE FROM outbox WHERE id = ?').run(id),
    /** Is an owner warning for the state that began at `phase` still waiting to go out? */
    warningPending: (vaultId, phase) => !!db.prepare('SELECT 1 FROM outbox WHERE vault_id = ? AND warns = 1 AND phase = ?').get(vaultId, phase),
    pendingMail: (vaultId) => db.prepare('SELECT kind, audience, contact_id, attempts, next_at FROM outbox WHERE vault_id = ? ORDER BY id').all(vaultId),
    setReminder: (id, at) => db.prepare('UPDATE vaults SET reminder_at = ? WHERE id = ?').run(at, id),

    /** The owner is here: back to active from any state, the check-in clock restarts, and old check-in links stop working. */
    checkIn(id) {
      api.setState(id, 'active', { last_checkin_at: now(), checkin_token: token() })
    },

    /** Lanterns with something to do (server/schedule.js): every one that is not active, and the active ones that are due. */
    dueVaults(t) {
      return db.prepare(`SELECT * FROM vaults WHERE state IN ('overdue', 'waiting')
        OR (state = 'active' AND last_checkin_at + checkin_days * 86400000 <= ?)`).all(t)
    },

    deleteVault: (id) => db.prepare('DELETE FROM vaults WHERE id = ?').run(id),

    // ---- entries
    entries: (vaultId) => q.entries.all(vaultId),
    entry: (vaultId, id) => q.entry.get(id, vaultId) ?? null,
    countEntries: (vaultId) => Number(db.prepare('SELECT COUNT(*) AS n FROM entries WHERE vault_id = ?').get(vaultId).n),
    /** { entryId: [contactId, ...] } */
    grantsOfVault(vaultId) {
      const out = {}
      for (const g of q.grantsOfVault.all(vaultId)) (out[g.entry_id] ||= []).push(g.contact_id)
      return out
    },

    /**
     * Creates or replaces an entry with exactly these grants ({ contactId: sealedKey }). `keepFiles` and `removeFiles`:
     * the ids of the files the entry now holds and of those taken out of it (server/app.js has checked them).
     */
    putEntry: tx((vaultId, { id, body, ownerKey, audience, grants, keepFiles = [], removeFiles = [] }) => {
      const t = now()
      const existing = q.entry.get(id, vaultId)
      if (existing) {
        db.prepare('UPDATE entries SET body = ?, owner_key = ?, audience = ?, updated_at = ? WHERE id = ?').run(body, ownerKey, audience, t, id)
        db.prepare('DELETE FROM grants WHERE entry_id = ?').run(id)
      } else {
        db.prepare('INSERT INTO entries (id, vault_id, body, owner_key, audience, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, vaultId, body, ownerKey, audience, t, t)
      }
      const ins = db.prepare('INSERT INTO grants (entry_id, contact_id, sealed_key) VALUES (?, ?, ?)')
      for (const [contactId, sealed] of Object.entries(grants)) ins.run(id, contactId, sealed)
      const link = db.prepare('UPDATE files SET entry_id = ? WHERE id = ? AND vault_id = ?')
      for (const fileId of keepFiles) link.run(id, fileId, vaultId)
      const unlink = db.prepare('DELETE FROM files WHERE id = ? AND entry_id = ?')
      for (const fileId of removeFiles) unlink.run(fileId, id)
      return !existing
    }),
    deleteEntry: (vaultId, id) => db.prepare('DELETE FROM entries WHERE id = ? AND vault_id = ?').run(id, vaultId).changes > 0,

    // ---- files (server/files.js)
    file: (id) => db.prepare('SELECT * FROM files WHERE id = ?').get(String(id)) ?? null,
    addFile({ id, objectId, vaultId, size }) {
      db.prepare('INSERT INTO files (id, object_id, vault_id, size, created_at) VALUES (?, ?, ?, ?, ?)').run(id, objectId, vaultId, size, now())
    },
    /** Whether any file was ever attached here and is still kept (server/app.js: the pages that may have to open one). */
    anyFiles: () => !!db.prepare('SELECT 1 FROM files LIMIT 1').get(),
    completeFile: (id) => db.prepare('UPDATE files SET completed_at = ? WHERE id = ?').run(now(), id).changes === 1,
    deleteFile: (id) => db.prepare('DELETE FROM files WHERE id = ?').run(id).changes === 1,
    /** Every file of the Lantern, uploads in progress included (the limit on their number). */
    countFiles: (vaultId) => Number(db.prepare('SELECT COUNT(*) AS n FROM files WHERE vault_id = ?').get(vaultId).n),
    /** The files that are part of an entry: [{ id, entry_id, size }]. */
    filesOfVault: (vaultId) => db.prepare('SELECT id, entry_id, size FROM files WHERE vault_id = ? AND entry_id IS NOT NULL ORDER BY created_at, id').all(vaultId),
    filesOfEntry: (vaultId, entryId) => db.prepare('SELECT id FROM files WHERE vault_id = ? AND entry_id = ?').all(vaultId, entryId).map((f) => f.id),
    /** The file, only when it is in an entry this person was given; null otherwise. */
    fileFor: (contactId, fileId) => db.prepare('SELECT f.* FROM files f JOIN grants g ON g.entry_id = f.entry_id WHERE g.contact_id = ? AND f.id = ?').get(contactId, String(fileId)) ?? null,
    /** The files of the entries this person was given: [{ id, entry_id, size }]. */
    filesFor: (contactId) => db.prepare('SELECT f.id, f.entry_id, f.size FROM files f JOIN grants g ON g.entry_id = f.entry_id WHERE g.contact_id = ? ORDER BY f.created_at, f.id').all(contactId),
    /** Uploads that never became part of an entry: not confirmed since `unfinished`, or confirmed before `unsaved`. */
    sweepFiles: (unfinished, unsaved) => Number(db.prepare('DELETE FROM files WHERE entry_id IS NULL AND ((completed_at IS NULL AND created_at < ?) OR completed_at < ?)').run(unfinished, unsaved).changes),
    queueFileDelete: (objectId) => db.prepare('INSERT OR IGNORE INTO file_deletes (object_id) VALUES (?)').run(objectId),
    queuedFileDeletes: (limit) => db.prepare('SELECT object_id FROM file_deletes LIMIT ?').all(limit).map((r) => r.object_id),
    dequeueFileDelete: (objectId) => db.prepare('DELETE FROM file_deletes WHERE object_id = ?').run(objectId),

    // ---- people
    contacts: (vaultId) => q.contacts.all(vaultId).map(reveal),
    contact: (id) => reveal(q.contact.get(id)) ?? null,
    /**
     * One more invitation email: allowed (and counted) or not. The counters outlive the Lanterns and the people, so
     * deleting a person or a Lantern frees nothing: `caps` = { owner, address, app } per 24 hours, for the account, for
     * the address (across every Lantern) and for the whole app (so one account cannot use up mail server's allowance, which the owner's warnings need). Answers 'ok', 'owner', 'address' or 'app'.
     */
    takeInvite: tx((sub, email, caps) => {
      const t = now()
      const since = t - DAY
      db.prepare('DELETE FROM invites WHERE at < ?').run(t - 2 * DAY)
      const addr = addressKey(email)
      const n = (sql, ...args) => Number(db.prepare(sql).get(...args).n)
      if (n('SELECT COUNT(*) AS n FROM invites WHERE owner_sub = ? AND at > ?', String(sub), since) >= caps.owner) return 'owner'
      if (n('SELECT COUNT(*) AS n FROM invites WHERE addr = ? AND at > ?', addr, since) >= caps.address) return 'address'
      if (n('SELECT COUNT(*) AS n FROM invites WHERE at > ?', since) >= caps.app) return 'app'
      db.prepare('INSERT INTO invites (owner_sub, addr, at) VALUES (?, ?, ?)').run(String(sub), addr, t)
      return 'ok'
    }),
    countContacts: (vaultId) => Number(db.prepare('SELECT COUNT(*) AS n FROM contacts WHERE vault_id = ?').get(vaultId).n),

    /** A new person, with the entry keys sealed for them ({ entryId: sealedKey }). */
    addContact: tx((vaultId, c, grants) => {
      const t = now()
      db.prepare(`INSERT INTO contacts (id, vault_id, name, email, relation, lang, server_half, key_check, owner_wrap, card_wrap, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.id, vaultId, c.name, c.email, c.relation, c.lang ?? null,
        atRest.seal(c.serverHalf, place(c.id, 'server_half')), atRest.seal(c.keyCheck, place(c.id, 'key_check')), c.ownerWrap, c.cardWrap, t, t)
      const ins = db.prepare('INSERT INTO grants (entry_id, contact_id, sealed_key) VALUES (?, ?, ?)')
      for (const [entryId, sealed] of Object.entries(grants)) ins.run(entryId, c.id, sealed)
      q.addEvent.run(vaultId, 'contact_added', c.id, c.name, null, t)
    }),

    updateContact: tx((id, { name, email, relation }) => {
      const before = q.contact.get(id)
      db.prepare('UPDATE contacts SET name = ?, email = ?, relation = ?, updated_at = ? WHERE id = ?').run(name, email, relation, now(), id)
      // An invitation still waiting is not redirected to another address: that one was never counted (takeInvite).
      if (before && before.email !== email) db.prepare("DELETE FROM outbox WHERE contact_id = ? AND kind = 'invite'").run(id)
      db.prepare('UPDATE outbox SET to_email = ? WHERE contact_id = ?').run(email, id)
    }),

    /**
     * A new key card for a person: new halves, and every entry key they may read sealed again for the new envelope. The
     * account that confirmed the old card is unlinked: the new card has to be confirmed again, by whoever holds it.
     */
    rekeyContact: tx((vaultId, id, { serverHalf, keyCheck, ownerWrap, cardWrap }, grants) => {
      const t = now()
      db.prepare('UPDATE contacts SET server_half = ?, key_check = ?, owner_wrap = ?, card_wrap = ?, linked_sub = NULL, accepted_at = NULL, signup_sub = NULL, updated_at = ? WHERE id = ?')
        .run(atRest.seal(serverHalf, place(id, 'server_half')), atRest.seal(keyCheck, place(id, 'key_check')), ownerWrap, cardWrap, t, id)
      db.prepare('DELETE FROM grants WHERE contact_id = ?').run(id)
      const ins = db.prepare('INSERT INTO grants (entry_id, contact_id, sealed_key) VALUES (?, ?, ?)')
      for (const [entryId, sealed] of Object.entries(grants)) ins.run(entryId, id, sealed)
      const c = q.contact.get(id)
      q.addEvent.run(vaultId, 'contact_rekeyed', id, c?.name ?? null, null, t)
    }),

    deleteContact: tx((vaultId, id) => removeContact(vaultId, id)),
    setCardSignup: (id, userId) => db.prepare('UPDATE contacts SET signup_sub = ? WHERE id = ?').run(userId, id),

    /** The person holding the card signed in and confirmed it: their account is now the only one that can use it. */
    acceptContact(id, sub, lang) {
      db.prepare('UPDATE contacts SET linked_sub = ?, lang = COALESCE(?, lang), accepted_at = COALESCE(accepted_at, ?), updated_at = ? WHERE id = ?').run(sub, lang ?? null, now(), now(), id)
    },
    markOpened: (id) => db.prepare('UPDATE contacts SET last_opened_at = ? WHERE id = ?').run(now(), id),

    /** What a person may read once it is open: their sealed entry keys with the sealed entries. */
    entriesFor(contactId) {
      return db.prepare(`SELECT e.id, e.body, g.sealed_key, e.updated_at FROM grants g JOIN entries e ON e.id = g.entry_id
        WHERE g.contact_id = ? ORDER BY e.created_at, e.id`).all(contactId)
    },
    /** The Lanterns this account holds a key to. */
    heldBy: (sub) => q.heldBy.all(sub),

    // ---- events
    event: (vaultId, kind, { contactId = null, contactName = null, detail = null } = {}) => q.addEvent.run(vaultId, kind, contactId, contactName, detail, now()),
    events: (vaultId, limit = 100) => q.events.all(vaultId, limit),

    // ---- sessions: the browser holds a random id; only its hash is stored.
    createSession(data, ttlMs) {
      const sid = randomBytes(32).toString('base64url')
      q.sessionPut.run(hashId(sid), JSON.stringify(data), now() + ttlMs)
      return sid
    },
    getSession(sid) {
      if (!sid) return null
      const row = q.sessionGet.get(hashId(sid))
      if (!row) return null
      if (row.expires_at < now()) { q.sessionDel.run(hashId(sid)); return null }
      return JSON.parse(row.data)
    },
    deleteSession: (sid) => { if (sid) q.sessionDel.run(hashId(sid)) },
    /** Replaces what a session holds (its expiry stays). */
    updateSession: (sid, data) => { if (sid) q.sessionSet.run(JSON.stringify(data), hashId(sid)) },
    purgeSessions: () => q.sessionPurge.run(now()),
    // ---- accounts
    countUsers: () => Number(db.prepare('SELECT COUNT(*) AS n FROM users').get().n),
    user: (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(String(id)) ?? null,
    userByEmail: (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim()) ?? null,
    users: () => db.prepare('SELECT id, email, name, verified_at, created_at FROM users ORDER BY created_at, email').all(),
    /** A new account; returns its id. Throws when the email is taken. */
    createUser({ email, name, password, language = null, tz = null, verified = false, id = randomBytes(16).toString('base64url') }) {
      db.prepare('INSERT INTO users (id, email, name, password, language, tz, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, String(email).trim(), name, password, language, tz, verified ? now() : null, now())
      return id
    },
    /** Changes name, password, language, tz or email (only what is given). A new email also reaches their Lantern. */
    updateUser: tx((id, fields) => {
      for (const column of ['name', 'password', 'language', 'tz', 'email']) {
        if (fields[column] !== undefined) db.prepare(`UPDATE users SET ${column} = ? WHERE id = ?`).run(fields[column], String(id))
      }
      if (fields.email !== undefined) db.prepare('UPDATE vaults SET owner_email = ? WHERE owner_sub = ?').run(fields.email, String(id))
    }),
    verifyUser: (id) => db.prepare('UPDATE users SET verified_at = COALESCE(verified_at, ?) WHERE id = ?').run(now(), String(id)),
    /** When this person first entered Lantern (ms), or null. */
    enteredAt: (id) => db.prepare('SELECT entered_at FROM users WHERE id = ?').get(String(id))?.entered_at ?? null,
    enter: (id) => db.prepare('UPDATE users SET entered_at = ? WHERE id = ? AND entered_at IS NULL').run(now(), String(id)),
    /** A link's secret for `kind` ('verify' or 'reset'), replacing any earlier one of that kind. */
    createToken(userId, kind, ttlMs) {
      const secret = randomBytes(32).toString('base64url')
      db.prepare('DELETE FROM tokens WHERE (user_id = ? AND kind = ?) OR expires_at < ?').run(String(userId), kind, now())
      db.prepare('INSERT INTO tokens (hash, user_id, kind, expires_at) VALUES (?, ?, ?, ?)').run(hashId(secret), String(userId), kind, now() + ttlMs)
      return secret
    },
    /** The account a link's secret belongs to, or null. It stays usable until useToken(). */
    tokenUser: (secret, kind) => db.prepare('SELECT u.* FROM tokens k JOIN users u ON u.id = k.user_id WHERE k.hash = ? AND k.kind = ? AND k.expires_at >= ?').get(hashId(secret), kind, now()) ?? null,
    useToken: (secret) => db.prepare('DELETE FROM tokens WHERE hash = ?').run(hashId(secret)),
    /** Forgets every link sent to a person (a new password makes the earlier ones useless). */
    dropTokens: (id) => db.prepare('DELETE FROM tokens WHERE user_id = ?').run(String(id)),
    /** Signs a person out everywhere, except the session `keep` (its cookie value). */
    endSessions: (id, keep = null) => db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.sub') = ? AND id <> ?").run(String(id), keep ? hashId(keep) : ''),
    /**
     * Deletes an account: their Lantern with everything in it, their places in other people's Lanterns (removed as the
     * owner removes a person: the card stops working and the owner's Activity says so) and their sessions. The invitation
     * counters lose the account but keep counting the addresses.
     */
    deletePerson: tx((sub) => {
      const id = String(sub)
      const vaults = Number(db.prepare('DELETE FROM vaults WHERE owner_sub = ?').run(id).changes)
      let held = 0
      for (const c of db.prepare('SELECT id, vault_id FROM contacts WHERE linked_sub = ?').all(id)) if (removeContact(c.vault_id, c.id)) held++
      db.prepare("UPDATE invites SET owner_sub = '' WHERE owner_sub = ?").run(id)
      db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.sub') = ?").run(id)
      db.prepare('DELETE FROM users WHERE id = ?').run(id)
      return { vaults, held }
    }),
    /** The bytes of a person's uploaded files (sealed sizes); uploads in progress are counted by server/storage.js. */
    storedBytes: (sub) => Number(db.prepare('SELECT COALESCE(SUM(f.size), 0) AS n FROM files f JOIN vaults v ON v.id = f.vault_id WHERE v.owner_sub = ? AND f.completed_at IS NOT NULL').get(String(sub)).n),

    close: () => db.close(),
  }
  return api
}
