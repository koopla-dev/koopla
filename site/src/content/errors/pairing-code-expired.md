---
title: The pairing code has expired
---

## Why it happens

A pairing code works for 10 minutes after the operator creates it. The hub got this code after that. It keeps an expired code for a day, so it can tell you why it failed.

An API client calling `POST /api/v1/pairings` gets `410` with the code `pairing_code_expired`. The failure spends one of the hub's pairing attempts.

## What to try

Create a new code in the dashboard, under Settings › Pairing, and pair within 10 minutes:

```console
$ npx koopla pair --code KPL-7Q4-M2X
```

Nothing was published and no file was written, so you can run the command again as it is with the new code.

:::tip
If you hand codes to someone else, create the code just before they run `koopla pair`. A code isn't tied to an app: whichever manifest comes with it decides which app it pairs.
:::
