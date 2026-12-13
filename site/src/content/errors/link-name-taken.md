---
title: The link name is taken
---

## Why it happens

A link owns every app id that starts with its name and a hyphen. This hub already has an app whose id would belong to the new link, such as `cy-notes` for a link named `cy`, and no link of that name made it. Linking under that name would hand the app to whoever holds the link.

An API client calling `POST /api/v1/pairing-codes` with that `link` gets `409` with the code `link_name_taken`, and the problem's `app` names the app. No code was made.

## What to try

Choose another name for the link:

```console
$ koopla links code cyril
```

Or, if the app is no longer needed, delete it and make the code again.
