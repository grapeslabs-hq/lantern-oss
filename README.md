<div align="center">

<img src="public/lantern.svg" alt="" width="84" height="84">

# Lantern

**What your family needs if you're gone: sealed in your browser, and opened for the people you chose only when it is
needed.**

[![Tests](https://github.com/grapeslabs-hq/lantern-oss/actions/workflows/test.yml/badge.svg)](https://github.com/grapeslabs-hq/lantern-oss/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-informational)](LICENSE)
![Node.js 26+](https://img.shields.io/badge/Node.js-26%2B-339933)
![Self-hosted](https://img.shields.io/badge/self--hosted-Ubuntu-E95420)

[Quick start](#quick-start) · [Screenshots](#screenshots) · [Configuration](#configuration) ·
[Security](#security-and-privacy) · [Changelog](CHANGELOG.md)

<img src=".github/readme/overview.png" alt="The Lantern overview: entries sealed, two people chosen, the next check-in date" width="880">

</div>

If something happened to you tomorrow, would your family know where to start? Lantern is a small web app you run on
your own server. It keeps what they will need, from bank accounts to last wishes, encrypted with keys the server never
receives, and hands it to the people you chose only after you stop answering.

## Features

- **Write it down, at your pace.** Eight sections (people to call, money, home, insurance, documents, digital life,
  wishes, letters), each with ideas to start from. Add documents, photos, voice and video letters.
- **Choose your people.** Each gets a key card, printed or as a private link. Share everything with everyone, or one
  letter with one person.
- **It opens only when it is needed.** Lantern checks in every one to twelve months. Silence brings reminders, then a
  waiting period, then it opens, and only after you were actually warned: if the warning emails cannot be delivered, or
  the server was down, nothing opens. A person can ask to open it; you are told and can say no.
- **Made to be used.** Ten languages, a built-in user guide, light and dark, works on a phone.
- **Simple to run.** One Node.js process, one SQLite database, one script to install and one to update. No containers;
  the app itself calls nothing outside your server but your mail server.

## Screenshots

| Your people | Writing an entry |
| --- | --- |
| ![The people chosen to receive the Lantern, each with a key card](.github/readme/people.png) | ![A new entry, with ideas to start from](.github/readme/editor.png) |

<div align="center">
<img src=".github/readme/landing.png" alt="The front page: Leave a light on for the people you love" width="880">
</div>

## Quick start

You need:

- an Ubuntu server (x64 or arm64); a small one is enough;
- a domain name pointing to it, because browsers only allow the encryption over HTTPS;
- a mail server (SMTP) to send from: your own, your provider's, or a transactional email service. **Without email no
  reminder is sent, so a Lantern never opens by itself**, and a forgotten password can only be reset on the server.

On the server:

```bash
git clone https://github.com/grapeslabs-hq/lantern-oss.git
cd lantern-oss
sudo ./scripts/setup-server.sh --domain lantern.example.org
sudo nano /etc/lantern/lantern.env      # set SMTP_HOST, SMTP_USER, SMTP_PASSWORD, MAIL_FROM
sudo ./scripts/deploy.sh
```

The deploy ends with a **setup code**. Open `https://lantern.example.org/signup` and use it to create the first
account. Then copy `LANTERN_AT_REST_KEY` from `/etc/lantern/lantern.env` somewhere safe: a database does not open
without it.

`setup-server.sh` installs Node.js (checked against its published checksum) and Caddy, which gets the HTTPS
certificate. If you already run a reverse proxy, use `--public-url https://lantern.example.org` instead and point it at
`127.0.0.1:3000`; it must pass `X-Forwarded-For` and `X-Forwarded-Proto`, and allow uploads of a few hundred MB.

### Accounts

Nobody can sign up on their own unless you set `ALLOW_SIGNUP=true`. The people you choose in your Lantern can always
create an account, from the page of their key card. On the server:

```bash
sudo lantern-cli users                      # every account
sudo lantern-cli add ada@example.org Ada    # a new account, with a password shown once
sudo lantern-cli password ada@example.org   # a new password, shown once
sudo lantern-cli verify ada@example.org     # confirm an address when email does not arrive
sudo lantern-cli setup-code                 # the code for the first account
```

## Updating and rolling back

```bash
git pull && sudo ./scripts/deploy.sh        # on the server
./scripts/deploy.sh --host you@server       # or from your computer: sends your last commit
sudo ./scripts/deploy.sh --rollback         # the release before
```

If a new release does not answer its health check, the previous one is put back by itself. What each update changes is
in [CHANGELOG.md](CHANGELOG.md).

## Backups

```bash
sudo ./scripts/backup.sh                    # database, files and settings, into /var/backups/lantern
sudo ./scripts/restore.sh <archive> --yes
```

The archive holds your secrets: keep it private and copy it off the server. To back up every night, put
`15 3 * * * /path/to/lantern-oss/scripts/backup.sh` in root's crontab, and remove old archives as you see fit.

## Configuration

On a server the settings are in `/etc/lantern/lantern.env`; after a change run `sudo systemctl restart lantern`. Logs:
`journalctl -u lantern`. Every setting is described in [.env.example](.env.example); these are the ones you are most
likely to change.

| Setting | What it does | Default |
| --- | --- | --- |
| `PUBLIC_URL` | The address people open; HTTPS unless it is localhost | set by the installer |
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` | Where email is sent from | none: no email |
| `LANTERN_AT_REST_KEY` | Encrypts the server's half of each person's key in the database and backups | set by the installer |
| `ALLOW_SIGNUP` | Whether anyone may create an account | `false` |
| `FILES_ENABLED` | Whether files can be attached to entries | `true` |
| `MAX_FILE_MB`, `MAX_FILES`, `STORAGE_LIMIT_MB` | Limits on attached files | `200`, `50`, `2048` |

## Security and privacy

Entries and files are encrypted in the browser with keys the server never receives. Each person's key is split: half is
on their card, half is kept by the server and handed out only once the Lantern is open, to the holder of the card.

Know what that does and does not cover:

- A stolen database or backup does not show what was written.
- **Whoever runs the server is trusted.** They could change the program the browser loads. Run it yourself, or use a
  server run by someone you would trust with the contents.
- A lost passphrase **and** recovery code cannot be recovered by anyone.
- Keep your own copies of important files.

## Development

With Node.js 26 or newer:

```bash
cp .env.example .env
./scripts/build.sh
npm start                                   # http://localhost:3000, the setup code is in the output
./scripts/test.sh                           # every test
```

## Project layout

| Path | What |
| --- | --- |
| `server/` | the web server: accounts, the check-in clock, email, files |
| `public/` | the app in the browser; `crypto.js` and `file-crypto.js` do the sealing |
| `locales/`, `guide/` | the words and the user guide, one file per language |
| `scripts/`, `deploy/` | build, test, server setup, deploy, backup |
| `test/` | the tests |

## License

[MIT](LICENSE) © 2026 Grapes Labs.
