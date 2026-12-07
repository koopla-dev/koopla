`koopla test` sends this app's `koopla.json` to the hub and asks what publishing it would do. The hub compares it with the live contract and with every rule that uses the app. The check changes nothing on the hub. Run it before you deploy, and on every pull request, so a change can't break another app. See [Contracts](/docs/contracts/) for how changes are judged.

It runs in the app's folder, where `koopla.json` is. It finds the hub in `--hub`, then `KOOPLA_HUB` in the environment or in `.env.local`, then `http://localhost:7400`. It checks with `KOOPLA_TOKEN`, from the environment or from `.env.local`: the app token that `koopla pair` saved, or a CI token. Nothing is asked and nothing is written.

It also reads the app's code, as `koopla init` does, and warns when `koopla.json` is behind it.

## Examples

Check the app in this folder against the hub it is paired with:

```console
$ npx koopla test
```

Check against another hub:

```console
$ npx koopla test --hub https://hub.example.com
```

In a GitHub Actions job, with annotations on the pull request:

```console
$ npx koopla test --format github
```

## What it prints

A change that breaks no rule:

```console
$ npx koopla test

  budget@3.0.2 against hub.local · 2 rules use this app

✓ Compared with v3.0.2, live on hub.local
  Didn't compare with the code · no package.json beside koopla.json

  ✓ add_row     input   matches
  ✓ add_row     output  matches
  ✓ sync_row    input   matches
  ✓ sync_row    output  matches

✓ No changes · 4 passed · 0.6s
exit code 0 · koopla.dev/docs/contracts
```

A change that breaks rules lists each breaking field, the rules it would break, and two ways to fix it:

```console
$ npx koopla test

  budget@3.1.0 against hub.local · 2 rules use this app

✓ Compared with v3.0.2, live on hub.local
  Didn't compare with the code · no package.json beside koopla.json

  ✕ add_row     input.amount    number → string     breaking
  ✕ add_row     input.category  now required        breaking
  ✕ add_row     input.currency  removed             breaking
  ✓ add_row     output          matches
  ! sync_row    input.rowId     string → integer    breaking · no rule uses it
  ✓ sync_row    output          2 safe additions

  Rules this would break
  ✕ invoice-to-budget    maps $.amount → add_row.amount
                         doesn't set add_row.category, now required
  ✕ expenses-to-budget   doesn't set add_row.category, now required
                         maps $.currency → add_row.currency

  Two ways to fix it
  1  Keep the old fields and add the new ones beside them (safe)
  2  Release 4.0.0 and update the rules  npx koopla rules apply

✕ 4 breaking changes · 2 passed · 0.6s
exit code 1 · koopla.dev/docs/contracts
```

These pages explain the outcomes and warnings it can end with:

- [Rules would break](/docs/errors/rules-incompatible/): a rule uses a field the change breaks. Exit 1.
- [Version already published](/docs/errors/version-conflict/): the hub has this version with a different contract. Exit 1.
- [A new major version is needed](/docs/errors/major-version-needed/): a breaking change that no rule uses. Exit 0.
- [koopla.json is behind the code](/docs/errors/manifest-drift/): the check compared an older contract than the code serves. Exit 0.
- An app the hub doesn't have yet prints `Nothing to compare`: its first deploy adds it. Exit 0.

### Exit codes

| Code | When                                                                                   |
| ---- | -------------------------------------------------------------------------------------- |
| 0    | Nothing breaks. Warnings never change the exit code                                    |
| 1    | A rule would break, the version conflicts, or the check couldn't run (a missing token) |
| 2    | A wrong flag, such as `--format xml`                                                   |
| 3    | The hub can't be reached                                                               |

### JSON

With `--json`, one object goes to stdout. It holds `app`, `version`, `hub` (`url` and `name`), `live` (the live version, or `null`), `publish` (`new`, `unchanged` or `conflict`), `next_version`, `rules` (`using` and the `affected` rules), `findings` (each with `code`, `effect`, `at`, `path`, `reason`, the `rules` that use it and its `location` in `koopla.json`) and `drift`. A failed check adds `error`. An excerpt of the failing run above:

```json
{
  "ok": false,
  "app": "budget",
  "version": "3.1.0",
  "live": "3.0.2",
  "publish": "new",
  "next_version": "4.0.0",
  "error": {
    "code": "E-RULES-INCOMPATIBLE",
    "message": "4 breaking changes, 2 rules would break on hub.local",
    "docs": "https://koopla.dev/docs/errors/rules-incompatible"
  }
}
```

`--json` and `--format github` can't be used together.

## In CI

### Make a CI token

A CI token checks one app's contract and can do nothing else on the hub. In the dashboard, open **Settings › Pairing and tokens** and press **Create CI token** in App tokens. Choose the app and copy the secret: `kpl_ci_` and 64 hex characters. It is shown only once. Make one per app.

:::warning
Never put the operator token in CI: it can change everything on the hub. `koopla test` refuses it.
:::

### Store it

In the repository's settings on GitHub, add the secret `KOOPLA_CI_TOKEN` with the CI token, and the variable `KOOPLA_HUB` with the hub's address, such as `https://hub.example.com`.

### Add the workflow

`.github/workflows/koopla.yml`:

```yaml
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
      - run: npx --yes @koopla/cli test --format github
        env:
          KOOPLA_HUB: ${{ vars.KOOPLA_HUB }}
          KOOPLA_TOKEN: ${{ secrets.KOOPLA_CI_TOKEN }}
```

- **The install step** lets `koopla test` read the app's code against its dependencies, to tell whether `koopla.json` is behind it. Use the app's own package manager. Without it the contract check still runs, and the log, which is in plain form, says `Didn't compare with the code, install the app's dependencies to compare`. For an app in a subfolder, add `working-directory: apps/budget` to both steps.
- **`--format github`** adds annotations: each breaking change shows on its line in `koopla.json` with the rules it would break, and each entry behind the code shows as a warning. The failure shows on the run's summary page, titled with its code. The log reads as it does in a terminal.

### The hub must be reachable from the runner

GitHub's hosted runners are on the internet. A hub on your laptop or office network isn't reachable from them, and the job ends with exit code 3, [`E-HUB-UNREACHABLE`](/docs/errors/hub-unreachable/), which tells it apart from a failed check. Give the hub a public HTTPS address, or run the job on a self-hosted runner inside the hub's network. See [Self-hosting](/docs/self-hosting/).

Without `KOOPLA_HUB`, `koopla test` tries `http://localhost:7400`, which on a runner is never your hub.
