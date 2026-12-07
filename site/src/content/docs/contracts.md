---
title: Contracts
description: How the hub compares each new version of an app's manifest, which rules a change breaks, how `koopla test` catches it in CI, and what happens when a breaking change reaches the hub anyway.
---

An app's contract is its `koopla.json`. Other apps' rules depend on its actions, events and fields. Koopla checks a contract three times: on your machine and in CI with `koopla test`, and on the hub when the app publishes it.

## Breaking and safe changes

The hub compares each new version with the one it replaces, field by field. A change is **breaking** when a call or an event that worked before can fail after it. An action's input is what the app accepts, so accepting less is breaking. An output or a payload is what the app gives, so giving more is breaking.

| Breaking                                    | Safe                                         |
| ------------------------------------------- | -------------------------------------------- |
| Remove an action, an event or a field       | Add an action or an event                    |
| Change a field's type                       | Add an optional input field                  |
| Make an input field required                | Add a field to an output or a payload        |
| Make an output or payload field optional    | Make an input field optional                 |
| Narrow what an input field accepts          | Widen what an input field accepts            |
| Widen what an output or payload field gives | Narrow what an output or payload field gives |

[Spec §6](/spec/0.1/#6-versioning-and-compatibility) is the full table, with what "narrow" and "widen" compare. Descriptions, examples, defaults and `format` aren't compared. A breaking change needs a new major version.

## Which rules a change breaks

A breaking change matters to a rule only when the rule uses what changed. A rule uses:

- the event in its `on` and the action in its `call`
- every payload field its map reads, with the fields around it and inside it. A map that may read anything, such as `$string($)`, reads the whole payload
- every input field its map sets
- whether the input's fields are required: a newly required field breaks every rule that calls the action

A breaking change that no rule uses still needs a major version, but breaks nothing on the hub.

## koopla test

[`koopla test`](/docs/cli/test/) sends the app's `koopla.json` to the hub and asks what publishing it would do. The hub compares it with the live version and the rules that use the app. Nothing changes on the hub.

```console
$ npx koopla test

  invoicer@1.3.0 against hub.local · 1 rule uses this app

✓ Compared with v1.2.0, live on hub.local
  Didn't compare with the code · install the app's dependencies to compare

  ✕ create_invoice    input.currency  any value → "EUR", "USD"    breaking
  ✓ create_invoice    output          matches

  Rules this would break
  ✕ invoice-on-order   maps $.currency → create_invoice.currency

  Two ways to fix it
  1  Keep the old fields and add the new ones beside them (safe)
  2  Release 2.0.0 and update the rules  npx koopla rules apply

✕ 1 breaking change · 1 passed · <0.1s
exit code 1 · koopla.dev/docs/contracts
```

- **It fails** with exit code 1 when a rule on the hub uses a field the change breaks, or when the version is already published with a different contract.
- **A breaking change no rule uses** is a warning, with [`W-MAJOR-VERSION-NEEDED`](/docs/errors/major-version-needed/) when the version isn't a new major one. It doesn't fail the run.
- **It reads the app's code** too, as `koopla init` does, when the app's dependencies are installed. When `koopla.json` is behind the code, it warns with [`W-MANIFEST-DRIFT`](/docs/errors/manifest-drift/): run `koopla init`, then `koopla test` again.
- **On your machine** it uses the app token that `koopla pair` saved in `.env.local`.

## Contract tests in CI

Run `koopla test` on every pull request, so a change can't break another app on deploy.

**1. Make a CI token.** A CI token checks one app's contract and can do nothing else. In the dashboard, open **Settings › Pairing and tokens**, press **Create CI token**, and choose the app. Copy the secret, `kpl_ci_` and 64 hex characters: it is shown only once. Make one per app.

**2. Store it.** In the repository's settings on GitHub, add the secret `KOOPLA_CI_TOKEN` with the CI token, and the variable `KOOPLA_HUB` with the hub's address, such as `https://hub.example.com`.

**3. Add the workflow:**

```yaml title=".github/workflows/koopla.yml"
name: Koopla contracts
on: pull_request
jobs:
  koopla-test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npx --yes koopla test --format github
        env:
          KOOPLA_HUB: ${{ vars.KOOPLA_HUB }}
          KOOPLA_TOKEN: ${{ secrets.KOOPLA_CI_TOKEN }}
```

- **`--format github`** adds annotations to the pull request: each breaking change shows on its line in `koopla.json`, with the rules it would break.
- **The install step** lets `koopla test` compare `koopla.json` with the code. Without it the contract check still runs, and the job is faster. For an app in a subfolder, add `working-directory` to both steps.
- **Exit codes:** 0 when nothing breaks, 1 when the check fails or can't run, 2 for a wrong flag, and 3 when the hub can't be reached.

:::warning
Never put the operator token in CI. It can change everything on the hub. A CI token can only check one app's contract.
:::

The hub must be reachable from the runner. GitHub's hosted runners are on the internet, so a hub on your laptop or office network isn't, and the job ends with exit code 3, [`E-HUB-UNREACHABLE`](/docs/errors/hub-unreachable/). Give the hub a public HTTPS address ([Self-hosting](/docs/self-hosting/)), or run the job on a self-hosted runner inside its network.

## When a breaking change reaches the hub

The hub runs the same comparison whenever an app publishes a new version, through `koopla pair` or the SDK's `connect()`. If a breaking change touches a field that an active rule uses, the hub **pauses exactly those rules**, in the same step that makes the version current.

:::events
::event[invoicer published contract v2.0.0 with 1 breaking change]{kind="breaking" time="11:20"}
::event[Hub paused `invoice-on-order` until it is fixed or pinned]{kind="paused" time="11:20"}
:::

- **Nothing is lost.** A paused rule's events are held, not mapped and not sent, and spend no attempts. They wait up to 72 hours after their event, then fail as `expired`, and can still be [replayed](/docs/cli/replay/) for the rest of the hub's 7 days.
- **People are told.** The app shows as breaking on the dashboard's Overview, the Contracts page shows the change and the rules it paused, and the audit log records `rule.paused`. `koopla pair` stops with [`E-RULES-INCOMPATIBLE`](/docs/errors/rules-incompatible/) and names each rule.
- **Safe changes never pause.** Neither do failed calls: a pause comes only from what a manifest declares.

## How a paused rule resumes

A rule resumes, and its held events run with the rule as it is then, when:

- **the app publishes a version the rule works with again,** such as one that restores the field
- **the rule changes in an apply.** The apply already checked it against the current versions
- **someone pins it** to the version it worked with, at the app that paused it
- **someone resumes it** from the dashboard. The hub checks the rule against the contracts it is held to first, and refuses if it would still fail

Re-applying an unchanged rule doesn't resume it.

## Pins

A pin holds one rule to an earlier version of one app, while you fix the rule or the app. The hub checks the rule's input against the pinned version instead of the current one. Everything else about the call uses the current version.

Pin a rule only when the app still accepts the old input. The hub can't know that: if the app refuses a call, it fails, and shows on the Events page. A pin ends when someone removes it, when the rule changes, or when the app's current version works for the rule again.

Pin and resume from the dashboard's Contracts and Rules pages. Scripts can use the hub's API: `POST /api/v1/rules/{rule}/pause` and `/resume`, and `PUT` or `DELETE /api/v1/rules/{rule}/pins/{app}` with `{ "version": "1.2.0" }` ([Hub API](/docs/hub-api/)).
