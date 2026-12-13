---
title: The team hub refused the link code
---

## Why it happens

The team hub checked the code in `--code` and refused it. `details.reason` says why:

- `invalid`: the team hub doesn't know the code. It may be mistyped, or made on another hub. The code isn't spent.
- `expired`: a link code lasts 10 minutes.
- `used`: a link code links one local hub, once.
- `wrong_kind`: it's a pairing code for an app, made with `koopla pair` or the dashboard. Linking takes a link code, made with `koopla links code`. The code isn't spent.

Only the team hub's operator can make a link code.

## What to try

Check the code you typed. Otherwise ask the team hub's operator for a new one: they run `koopla links code <name>` and send you the command it prints. Then run it:

```console
$ koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X
```

[Linking to a team hub](/docs/team-hub-link/#make-a-link-code) shows both sides.
