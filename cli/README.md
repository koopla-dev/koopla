# @koopla/cli

`koopla`, the command line for [Koopla](https://koopla.dev): describe an app in `koopla.json`, pair it with a hub, apply rules from git, and test contracts before you deploy.

```sh
npx @koopla/cli --help
```

| Command                 | What it does                                     |
| ----------------------- | ------------------------------------------------ |
| `koopla init`           | Describe this app in `koopla.json`               |
| `koopla pair`           | Connect this app to a hub                        |
| `koopla pair --mcp`     | Connect an MCP server to a hub, as an app        |
| `koopla rules apply`    | Apply rule files to the hub                      |
| `koopla rules rollback` | Restore the rules from before the last apply     |
| `koopla test`           | Check this app against its live contract         |
| `koopla audit verify`   | Check that no audit entry was changed or removed |

Every command takes `--json` for one JSON object on stdout, and `--help` for its options. Docs: [koopla.dev/docs/cli](https://koopla.dev/docs/cli).

## Contract tests in CI

`koopla test` sends this app's `koopla.json` to the hub and asks what publishing it would do. It fails, with exit code 1, when a rule on the hub uses a field the change breaks, or when the version is already published with a different contract. Run it on every pull request, so a change can't break another app on deploy. The check changes nothing on the hub.

### 1. Make a CI token

A CI token checks one app's contract and can do nothing else. Make one with the hub's operator token, once per app:

```sh
curl -X POST "$KOOPLA_HUB/api/v1/tokens" \
  -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "kind": "ci", "app": "budget" }'
```

The answer holds the token's `secret`, `kpl_ci_` and 64 hex characters. It is shown only once. Revoke it in the dashboard's Settings, under its app, or with `DELETE /api/v1/tokens/{id}`.

Never put the operator token in CI: it can change everything on the hub.

### 2. Store it

In the repository's settings on GitHub:

- the secret `KOOPLA_CI_TOKEN`: the CI token;
- the variable `KOOPLA_HUB`: the hub's address, such as `https://hub.example.com`.

In a monorepo, make one CI token per app and one secret for each.

### 3. Add the workflow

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
      - run: npx --yes @koopla/cli test --format github
        env:
          KOOPLA_HUB: ${{ vars.KOOPLA_HUB }}
          KOOPLA_TOKEN: ${{ secrets.KOOPLA_CI_TOKEN }}
```

- **No install step.** `koopla.json` is the whole input, so the job needs neither the app's dependencies nor a build. For an app in a subfolder, add `working-directory: apps/budget` to the step.
- **`--format github`** adds annotations to the pull request: each breaking change shows on its line in `koopla.json`, with the rules it would break. The log reads as it does in a terminal.
- **Exit codes:** 0 when nothing breaks, 1 when the check fails or `koopla test` can't run it (a missing or refused token, for example), 2 for a wrong flag, and 3 when the hub can't be reached.

### The hub must be reachable from the runner

GitHub's hosted runners are on the internet. A hub on your laptop or your office network isn't reachable from them, and the job ends with exit code 3, `E-HUB-UNREACHABLE`, which tells it apart from a failed check. Either give the hub a public HTTPS address, or run the job on a [self-hosted runner](https://docs.github.com/en/actions/hosting-your-own-runners) inside the network the hub is on.

Without `KOOPLA_HUB`, `koopla test` tries `http://localhost:7400`, which on a runner is never your hub: set it in the job's `env`.

## Licence

MIT
