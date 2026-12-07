---
title: The hub doesn't know this pairing code
---

## Why it happens

The hub has no pairing code with that text. Most often the code was mistyped, or it was created on another hub. A code also stops existing a day after it expires, so a very old code lands here rather than on [expired](/docs/errors/pairing-code-expired/).

`koopla pair` checks a code's shape before it sends it, so a code that can't be one (too short, or with letters codes never use) is asked again and never reaches the hub. The hub sends this one for a well-formed code it doesn't have.

An API client calling `POST /api/v1/pairings` gets `400` with the code `pairing_code_invalid`. Each such failure spends one of the hub's pairing attempts, and too many lead to [too many attempts](/docs/errors/too-many-attempts/).

## What to try

The code isn't spent, and no file was changed.

- Compare it with the one in the dashboard, under Settings › Pairing. Codes look like `KPL-7Q4-M2X`. Case, spaces and hyphens don't matter.
- Make sure the CLI talks to the hub that made the code. The error names the address it used. Pass `--hub` if it's the wrong one:

  ```console
  $ npx koopla pair --hub https://hub.acme.internal --code KPL-7Q4-M2X
  ```

- Or create a new code in Settings › Pairing and run `koopla pair` again.
