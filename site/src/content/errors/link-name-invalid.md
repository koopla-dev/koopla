---
title: The link name is not valid
---

## Why it happens

A link name is the prefix of every app a linked local hub shares, as `ada` in `ada-notes`. It is lower-case letters and digits, starting with a letter, up to 20 characters, with no hyphen, so a linked app's id splits at its first hyphen: `ada`, `bo`, `ci2`.

An API client calling `POST /api/v1/pairing-codes` with such a `link` gets `422` with the code `link_name_invalid`. No code was made.

## What to try

Pick a name that fits, often the person's first name:

```console
$ koopla links code ada
```
