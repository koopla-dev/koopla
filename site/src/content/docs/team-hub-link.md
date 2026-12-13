---
title: Linking to a team hub
description: Link the local hub on your machine to your team's hub, so apps you run locally take part in the team's shared rules. The team hub never connects to your machine.
---

Your [local hub](/docs/local-daemon/) runs your apps' rules on your machine. Your team's hub runs the rules you share, from the team's git. Linking the two lets the apps you choose take part in those shared rules: their events can start a shared rule, and a shared rule can call their actions. Everything else stays local.

The link is a connection your local hub opens to the team hub. The team hub never connects to your machine, and your local hub still serves only your machine.

Linking needs `koopla-hub` 0.2 or later on both hubs.

:::steps

## Make a link code

The team hub's operator makes a link code with your link's name. The name is lowercase letters and digits, starting with a letter, up to 20 characters, such as `ada`. It is in front of every app you share.

```console
$ koopla links code ada

✓ Made a link code for ada on hub.team.dev  expires in 10 minutes · single use

    code   KPL-7Q4-M2X

┃ Next  Run on ada's machine
┃       koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X
```

They run it as the team hub's operator, as they run `koopla rules apply`. The code lasts 10 minutes and links one local hub, once. The team hub refuses a name that apps it already has start with, such as `shop` when it has `shop-orders`, so a link never takes over an app.

## Link your local hub

You link your local hub with the code, and choose which local apps to share:

```console
$ koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X

Which local apps should join hub.team.dev's shared rules?
  ◯ budget-sync    1.2.0 · closed
  ◉ notes          0.3.0 · running
  space to toggle · a for all · enter to confirm
› 1 of 2 selected ✓

✓ Linked to hub.team.dev as ada  in 1.4s

  Shared apps
    ● notes          as ada-notes

Shared rules call this app ada-notes · koopla.dev/docs/team-hub-link
```

Nothing is chosen for you: sharing an app lets the team's rules call it. Without a terminal to ask in, name each app with `--app notes`. The local hub must be running ([`koopla daemon start`](/docs/cli/daemon-start/)).

:::

Your local hub makes the link itself, and keeps the link's token sealed in its home folder. The CLI never sees it. You link once: after a restart, a sleep or a new network, the local hub links again on its own.

To change which apps you share, run `koopla daemon link https://hub.team.dev` again without `--code`. The apps you share now start selected.

## What the team sees

Each app you share is an app of its own on the team hub, named with your link's name in front: Ada's `notes` is `ada-notes`, and Bo's `notes` is `bo-notes`. Two people who share apps with the same id never get each other's calls, and neither can act for the other's apps: only the local hub with Ada's link can publish as `ada-notes` or take its calls.

On the team's dashboard, `ada-notes` is a [desktop app](/docs/desktop-apps/) with your local app's contract. It is online while your local hub is linked and `notes` runs on your machine, and offline while either is closed. While it is offline, the team hub holds its calls, with no attempt spent and nothing failing, and sends them when it is back, for up to 72 hours. A changed contract on your machine is a changed contract on the team hub, with the same checks and pauses as any app's.

Once a link named `ada` exists, the team hub keeps app ids that start with `ada-` for it, so no one can pair an app with such an id.

## Name your apps in shared rules

A shared rule names a linked app by its name on the team hub. It always says whose app it means:

```yaml title="rules/notes-to-crm.yaml" check="rule"
rule: ada-notes-to-crm
on: ada-notes.note.saved
call: crm.log_activity
map:
  subject: $.title
```

For every developer whose app should take part, write one rule. A rule can be applied once the link has published the app, because the team hub checks the rule against its contract.

## How events and calls cross

**Events go up, once.** When a shared app publishes an event, your local hub records it and runs your local rules, then sends it to the team hub, which runs the shared rules. The team hub records it once, even when the local hub has to send it again after a lost answer.

**Calls come down.** A shared rule's call reaches your app through the link, and its answer goes back as your app sent it. Both hubs log the call: the team hub in its Events, and your local hub in yours.

**Nothing comes back.** The team hub never sends its events to your local hub, and an event your local hub sent is never sent again. So a rule on each hub can't make an event go round between them. Team apps never appear on your local hub: to have a team app take part, write a shared rule.

## When the link drops

The link drops when your machine sleeps or changes network, when the team hub restarts, or when your local hub stops. Your local apps and rules carry on.

| What                                       | What happens                                                                                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A call on its way to your app              | ends `interrupted` on the team hub. If the action is idempotent, it is tried again once the link is back. Otherwise it is a failed call you can replay |
| Calls for your apps while the link is down | wait on the team hub, with no attempt spent, and arrive when the link is back. They wait up to 72 hours, then fail, and can be replayed                |
| Events your shared apps publish            | are recorded and run by your local rules, and wait to send. Each is sent once when the link is back                                                    |

Your local hub tries again on its own. `koopla daemon status` shows the link:

```console
$ koopla daemon status

● The local hub is running · koopla-hub 0.2.0 · pid 4242

    url     http://localhost:7400

○ Reconnecting to hub.team.dev as ada  down for 3 minutes · next try in 8s

    team hub   https://hub.team.dev
    why        Can't reach hub.team.dev: connection refused
    outbox     2 events waiting to send

  Shared apps
    ○ notes          as ada-notes · reconnecting
```

The connection is your local hub's, not your shell's. A VPN or proxy that only your terminal uses doesn't help it reach the team hub: the machine itself must reach it.

### Events the team hub refused

`koopla daemon status` can say `1 event refused by hub.team.dev`. The team hub answered that event with a problem it would give again, such as an event that broke the app's contract there during a contract change, or the event waited to send for more than 72 hours. A refused event is never sent. It stays on your local hub, which ran your local rules for it: find it on your local hub's Events page by its app and time, and publish it again from the app if the team's rules still need it.

### When the link can't deliver a call

When the team hub's call reaches your local hub but your local hub can't hand it to your app, because the app is no longer shared or it refused the call before running it, the team hub records the answer as an app error with the JSON-RPC code `-32001`, "Not delivered by the linked hub". Its `data` has the outcome your local hub recorded. The action didn't run, so the team hub tries it again as it does any app error.

## Unlink

```console
$ koopla daemon unlink

› Unlink from hub.team.dev? Linking again takes a new link code (y/N) yes

✓ Unlinked from hub.team.dev  ada · sent 3 waiting events · revoked the link

  hub.team.dev holds calls for ada-notes and ada-budget-sync until this
  local hub links again.
```

Your local hub first sends the events waiting to send, then closes the link and revokes its token on the team hub. Both hubs keep working on their own, and no call is lost: the team hub keeps `ada-notes` and the rules that name it, and holds their calls until you link again, with a new code for the same name.

When the team hub can't be reached, unlinking stops and leaves the link as it was. `koopla daemon unlink --force` unlinks your machine only: the waiting events are dropped, and the link's token stays valid on the team hub until its operator revokes it with `koopla links revoke ada`.

## Revoke a link

The team hub's operator sees every link with `koopla links list`, and revokes one with `koopla links revoke ada`. The link's apps go offline, and the team hub keeps them and holds their calls.

A revoked local hub doesn't try again. `koopla daemon status` says `hub.team.dev revoked this link` and how to link again: with a new link code from the operator. A new code for the same name, used on another machine, also revokes the link on the first one.
