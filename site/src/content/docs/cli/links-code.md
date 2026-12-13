`koopla links code` makes a link code on the team hub, for the developer whose local hub it links. You run it as the team hub's operator, as you run `koopla rules apply`. The name is lowercase letters and digits, starting with a letter, up to 20 characters: it goes in front of every app that local hub shares, as in `ada-notes`.

## Examples

```console
$ koopla links code ada --hub https://hub.team.dev

✓ Made a link code for ada on hub.team.dev  expires in 10 minutes · single use

    code   KPL-7Q4-M2X

┃ Next  Run on ada's machine
┃       koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X
```

Send the command to the developer. The code lasts 10 minutes and works once. When `ada` is linked already, a new code replaces that link when it's used, and the old local hub is unlinked. When `--hub` is a loopback address, the command reads `<team-hub-url>`: use the address the developer's machine reaches the hub at.

The team hub refuses a name that apps it already has start with, so a link never takes over an app; the CLI shows its answer as [`E-HUB-ERROR`](/docs/errors/hub-error/).

### Exit codes

| Code | When                                                                                                                                        |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | The code was made                                                                                                                           |
| 1    | The hub refused it, is older than links ([`E-LINK-UNSUPPORTED`](/docs/errors/link-unsupported/)), or the operator token is missing or wrong |
| 2    | The name isn't a link name ([`E-BAD-ARGUMENT`](/docs/errors/bad-argument/))                                                                 |
| 3    | The hub can't be reached                                                                                                                    |

### JSON

With `--json`: the `hub`, the `link`, the `code` and when it `expires_at`, and whether it `replaces` a link. The code is in the result because it's single use and short-lived, unlike a token.

```json
{
  "ok": true,
  "hub": "https://hub.team.dev",
  "link": "ada",
  "code": "KPL-7Q4-M2X",
  "expires_at": "2026-12-12T11:24:03.000Z",
  "replaces": false,
  "warnings": [],
  "next": ["koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X"]
}
```
