---
title: init found nothing to offer
---

## Why it happens

`koopla init` read the app and found no routes, server actions, events or `app.action` calls, and `koopla.json` declares none. It still writes `koopla.json` and `AGENTS.md` and adds the SDK, but the manifest offers nothing, so there is nothing to pair yet. In place of the Found line it says why, picking the first reason that applies:

- **The app's dependencies aren't installed**, as in a fresh clone: the framework's package doesn't resolve from the app's root.

  ```console
  ! Found no routes or server actions · this app's dependencies aren't installed
      Install them with npm install, then run npx koopla init again.
  ```

- **Nothing in the code matches**: the app has no routes yet, or serves them in a way init doesn't read, such as routes built at runtime.

  ```console
  ! Found no routes or server actions  6 files in 0.3s
      Declare actions with @koopla/sdk, then run npx koopla init again.
  ```

The detail counts the files init read, so `0 files` means it read nothing at all. The run prints no Next block: the fix line is the next step.

## What to try

- Install the app's dependencies with its package manager, then run `npx koopla init` again.
- Declare what other apps may call with `app.action` and `app.event` from `@koopla/sdk`, then run `npx koopla init` again. The [quickstart](/docs/quickstart/) shows how.
- If the app is a framework init doesn't support yet, write the actions in `koopla.json` by hand. A `koopla.json` with entries never gets this warning.
