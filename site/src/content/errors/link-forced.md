---
title: The link still works on the team hub
---

## Why it happens

`koopla daemon unlink --force` unlinked this machine without telling the team hub, usually because it couldn't be reached. The local hub forgot the link and dropped the events waiting to send, but the link's token is still valid on the team hub until its operator revokes it.

## What to try

Ask the team hub's operator to revoke it. The warning names the link:

```console
$ koopla links revoke ada
```

Until then, the team hub lists the link with `koopla links list`.
