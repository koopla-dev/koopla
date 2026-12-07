---
title: The app's endpoint takes POST only
---

## Why it happens

The hub calls an app's actions with `POST` requests to the app's Koopla endpoint. An app on the SDK answers any other method with `405`, an `Allow: POST` header and the code `method_not_allowed`, and runs nothing.

You see it when you open the endpoint in a browser, which sends `GET`, or when a health check or a monitor probes it. The hub itself only sends `POST`, and it doesn't follow redirects, so a call from the hub gets this answer only when something in front of the app changes the method.

## What to try

- Nothing, if you were checking the endpoint by hand: the answer shows the SDK is serving it.
- Point health checks at another path of your app.
- If the hub's calls fail with HTTP status 405, check the proxy or platform in front of the app. Also check that `transport.url` in the published manifest is the endpoint itself, with no redirect: `KOOPLA_APP_URL` replaces it when set. See [web apps](/docs/web-apps/).
