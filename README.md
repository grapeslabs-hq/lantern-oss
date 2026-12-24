# Lantern

What your family needs if you're gone: sealed in your browser, and opened for the people you chose only when it is
needed. A small web app you run on your own server.

- **Write it down, at your pace.** Eight sections (people to call, money, home, insurance, documents, digital life,
  wishes, letters), each with ideas to start from. Add documents, photos, voice and video letters.
- **Choose your people.** Each gets a key card (printed, or a private link). Share everything with everyone, or one
  letter with one person.
- **It opens only when it is needed.** Lantern checks in every one to twelve months. Silence brings reminders, then a
  waiting period, then it opens, and only after you were actually warned: if the warning emails cannot be delivered, or
  the server was down, nothing opens. A person can ask to open it; you are told and can say no.
- **Ten languages**, a built-in user guide, light and dark, works on a phone.

## What protects it

Entries and files are encrypted in the browser with keys the server never receives. Each person's key is split: half is
on their card, half is kept by the server and handed out only once the Lantern is open, to the holder of the card.

Know what that does and does not cover:

- A stolen database or backup does not show what was written.
- **Whoever runs the server is trusted.** They could change the program the browser loads. Run it yourself, or use a
  server run by someone you would trust with the contents.
- A lost passphrase **and** recovery code cannot be recovered by anyone.
- Keep your own copies of important files.

## What you need

- An Ubuntu server (x64 or arm64); a small one is enough.
- A domain name pointing to it. Browsers only allow the encryption over HTTPS.
- A mail server (SMTP) to send from: your own, your provider's, or a transactional email service. **Without email no
  reminder is sent, so a Lantern never opens by itself**, and a forgotten password can only be reset on the server.

## Install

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

## Accounts

Nobody can sign up on their own unless you set `ALLOW_SIGNUP=true`. The people you choose in your Lantern can always
create an account, from the page of their key card.

On the server:

```bash
sudo lantern-cli users                      # every account
sudo lantern-cli add ada@example.org Ada    # a new account, with a password shown once
sudo lantern-cli password ada@example.org   # a new password, shown once
sudo lantern-cli verify ada@example.org     # confirm an address when email does not arrive
sudo lantern-cli setup-code                 # the code for the first account
```

## Update, roll back

```bash
git pull && sudo ./scripts/deploy.sh        # on the server
./scripts/deploy.sh --host you@server       # or from your computer: sends your last commit
sudo ./scripts/deploy.sh --rollback         # the release before
```

If a new release does not answer its health check, the previous one is put back by itself.

What each update changes is in [CHANGELOG.md](CHANGELOG.md).

## Backup and restore

```bash
sudo ./scripts/backup.sh                    # database, files and settings, into /var/backups/lantern
sudo ./scripts/restore.sh <archive> --yes
```

The archive holds your secrets: keep it private and copy it off the server. To back up every night, put
`15 3 * * * /path/to/lantern-oss/scripts/backup.sh` in root's crontab, and remove old archives as you see fit.

## Settings

Every setting and what it does is in [.env.example](.env.example). On a server they are in `/etc/lantern/lantern.env`;
after a change run `sudo systemctl restart lantern`. Logs: `journalctl -u lantern`.

## Run it on your computer

With Node.js 26 or newer:

```bash
cp .env.example .env
./scripts/build.sh
npm start                                   # http://localhost:3000, the setup code is in the output
./scripts/test.sh                           # every test
```

## Where things are

| Path | What |
| --- | --- |
| `server/` | the web server: accounts, the check-in clock, email, files |
| `public/` | the app in the browser; `crypto.js` and `file-crypto.js` do the sealing |
| `locales/`, `guide/` | the words and the user guide, one file per language |
| `scripts/`, `deploy/` | build, test, server setup, deploy, backup |
| `test/` | the tests |

## License

[MIT](LICENSE).
