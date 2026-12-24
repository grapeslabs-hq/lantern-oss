// Manage accounts from the server's shell:
//   node server/cli.js setup-code                 the code the first account needs
//   node server/cli.js users                      every account
//   node server/cli.js add <email> <name>         a new account (prints its password)
//   node server/cli.js password <email>           a new password for them (prints it) and signs them out
//   node server/cli.js verify <email>             mark their address as confirmed
//   node server/cli.js email <email> <new-email>  change their address
//   node server/cli.js remove <email> --yes       delete the account and their Lantern, for good
// The same settings as the server (.env or the environment). Passwords are never read from the command line.
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { loadEnvFile, readConfig } from './config.js'
import { openDb } from './db.js'
import { setupCode, EMAIL } from './auth.js'
import { hashPassword } from './password.js'

const [command = '', ...args] = process.argv.slice(2)
const stop = (message) => { process.stderr.write(`${message}\n`); process.exit(1) }
const say = (line) => process.stdout.write(`${line}\n`)
const USAGE = 'usage: cli.js setup-code | users | add <email> <name> | password <email> | verify <email> | email <email> <new-email> | remove <email> --yes'

loadEnvFile()
let config, db
try {
  config = readConfig()
  db = openDb(path.join(config.dataDir, 'lantern.db'), { atRestKey: config.atRestKey, log: { warn() {}, log() {}, info() {}, error: console.error } })
} catch (e) { stop(e.message) }

const account = (address) => db.userByEmail(address || '') || stop(`no account with the address ${address || '(none given)'}`)
const newPassword = () => randomBytes(15).toString('base64url')

switch (command) {
  case 'setup-code': {
    const code = setupCode(db, config.dataDir)
    say(code || 'There is an account already: no setup code is needed.')
    break
  }
  case 'users': {
    const users = db.users()
    if (!users.length) say('No accounts yet.')
    for (const u of users) say(`${u.email}\t${u.name}\t${u.verified_at ? 'confirmed' : 'not confirmed'}\tsince ${new Date(u.created_at).toISOString().slice(0, 10)}`)
    break
  }
  case 'add': {
    const [address, ...name] = args
    if (!EMAIL.test(address || '') || !name.join(' ').trim()) stop(USAGE)
    if (db.userByEmail(address)) stop(`there is an account with ${address} already`)
    const password = newPassword()
    db.createUser({ email: address, name: name.join(' ').trim().slice(0, 100), password: await hashPassword(password), verified: true })
    say(`Account created. Password (shown once, change it on the Account page): ${password}`)
    break
  }
  case 'password': {
    const user = account(args[0])
    const password = newPassword()
    db.updateUser(user.id, { password: await hashPassword(password) })
    db.verifyUser(user.id)
    db.endSessions(user.id)
    db.dropTokens(user.id)
    say(`New password (shown once, change it on the Account page): ${password}`)
    break
  }
  case 'verify': {
    db.verifyUser(account(args[0]).id)
    say('Confirmed.')
    break
  }
  case 'email': {
    const user = account(args[0])
    if (!EMAIL.test(args[1] || '')) stop(USAGE)
    if (db.userByEmail(args[1]) && db.userByEmail(args[1]).id !== user.id) stop(`there is an account with ${args[1]} already`)
    db.updateUser(user.id, { email: args[1] })
    db.dropTokens(user.id)
    say('Changed.')
    break
  }
  case 'remove': {
    const user = account(args[0])
    if (!args.includes('--yes')) stop(`This deletes ${user.email} and their Lantern for good. Run it again with --yes to do it.`)
    db.deletePerson(user.id)
    say('Removed. Their files are deleted from disk by the running server within a few minutes.')
    break
  }
  default:
    stop(USAGE)
}
db.close()
