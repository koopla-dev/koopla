`koopla daemon stop` stops the local hub and removes its login entry, so it doesn't start at the next login either. Its home folder stays as it is: the database, the operator token and the log are there when you run `koopla daemon start` again.

## Examples

```console
$ koopla daemon stop

✓ Stopped the local hub · it won't start at login

koopla daemon start runs it again, now and at every login
```

When only the login entry was there, it removes it and says `✓ The local hub won't start at login · it wasn't running`. When neither the hub nor its entry is there, it says `The local hub isn't running · nothing to stop` and exits 0.

### Exit codes

| Code | When                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------ |
| 0    | The hub is stopped and its entry removed, or there was nothing to stop                                 |
| 1    | The hub was still running 10 seconds later: [`E-DAEMON-STOP-FAILED`](/docs/errors/daemon-stop-failed/) |

### JSON

With `--json`, the same object as `koopla daemon status`, with `running: false` and `change` set to `stopped` or `unchanged`.
