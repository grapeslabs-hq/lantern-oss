# Changelog

What changes in Lantern, in plain words. To update, run `git pull && sudo ./scripts/deploy.sh` on the server
([README](README.md#updating-and-rolling-back)). Your settings and data stay as they are.

## 2026-12-24

### Security

- A request body is now at most 256 KB (16 KB for a form; file uploads have their own limit). A larger one is read to its end and thrown away, so that a
  connection the web server reuses is not left stuck.
- A body that does not arrive in time is now written to the log.

### Passphrase

- Lantern suggests five words in your language. You can also write your own, once, where you can see it.
- Unlocking ignores capitals, accents, hyphens and extra spaces. A passphrase you already have works as before.
- At the end of the setup, your passphrase and your recovery code are shown together.

### Emails

- Every email has a new design, with its pictures inside the message. Nothing is loaded from anywhere.
- A notice about a change you did not make leads to your Account page.

### Easier to read

- A deeper amber in the light theme, clearer accent colors, and a keyboard focus ring you can see on the dark parts.

### Fixed

- The front page's "How it works" and "You choose the rhythm" parts are laid out properly: their headings were squeezed
  into narrow columns.

### If you roll back

`sudo ./scripts/deploy.sh --rollback` works, and your data opens. A passphrase chosen **after** this update is kept
in a simplified form, so on the older version type it in small letters, without accents (ß as ss, ø as o, ł as l),
with one space between words, also where it had hyphens, dots, commas or underscores. The recovery code works as
before, and with a Hindi passphrase it is the easiest way in: some words are kept slightly differently from how they
are written.
