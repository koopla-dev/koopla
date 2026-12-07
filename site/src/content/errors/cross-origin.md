---
title: A browser on another site sent this
---

## Why it happens

The hub takes writes from browsers on its own origin only. When a browser sends a `POST`, `PUT` or `DELETE` from a page on another origin, the hub answers `403` with the code `cross_origin` and changes nothing. It tells from the `Sec-Fetch-Site` and `Origin` headers browsers send. Reads (`GET`) aren't refused this way.

This protects the dashboard: a page on another site can't use your signed-in session to change rules or tokens.

You see it when:

- A web page calls the hub's API from the browser, from its own domain.
- The dashboard is served through a proxy on another host name than the one it requests, so the `Origin` doesn't match.

Servers, the CLI and the SDK don't send these headers, so they never get this code.

## What to try

- Call the hub from your app's server, not from the browser. Apps talk to the hub through the SDK on the server: see [web apps](/docs/web-apps/).
- Behind a proxy, open the dashboard on the hub's own address, and make the proxy pass the `Host` header through unchanged. See [self-hosting](/docs/self-hosting/).
