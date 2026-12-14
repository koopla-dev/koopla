# @koopla/adapter-openapi

Bring an API that publishes an OpenAPI 3 document into a [Koopla](https://koopla.dev) hub, without changing the API. Rules can then call its operations, and the hub checks the contract like any app's.

```text
shop ── order.paid ──▶ hub ──▶ koopla-openapi run ──▶ POST /invoices ──▶ your API
                                (app: billing)                          (no Koopla code)
```

`koopla-openapi` is an ordinary Koopla app that dials out to the hub over a WebSocket, so it needs no open port. One adapter serves one API.

## Use it

In a folder of its own, write `koopla-openapi.json`: the operations to expose, and nothing else is.

```json
{
  "app": "billing",
  "group": "Finance",
  "openapi": "http://127.0.0.1:8000/openapi.json",
  "headers": { "X-Api-Key": "${BILLING_API_KEY}" },
  "actions": {
    "create_invoice": { "operation": "POST /invoices" },
    "get_invoice": {
      "operation": "GET /invoices/{invoice_id}",
      "timeoutMs": 5000
    }
  }
}
```

```sh
npm install @koopla/adapter-openapi  # in that folder: the adapter and its bin
npx koopla-openapi generate          # writes koopla.json: commit it
npx koopla pair                      # as for any app: saves KOOPLA_TOKEN to .env.local
npx koopla rules apply rules         # rules in git, as for any app
npx koopla-openapi run               # joins the hub and serves calls
```

| Field     | Meaning                                                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`     | The app id in the hub                                                                                                                              |
| `group`   | A label that groups apps in the dashboard                                                                                                          |
| `openapi` | The OpenAPI 3.0 or 3.1 document: a path next to the config, or an `http(s)` URL. JSON or YAML                                                      |
| `server`  | The API's base URL. Default: the document's first server, resolved against its URL                                                                 |
| `headers` | Sent with every request. `${NAME}` is read from the environment, or `.env.local`, when `run` starts                                                |
| `actions` | Action name → `{ operation, description?, idempotent?, timeoutMs? }`. `operation` is an `operationId`, or `METHOD /path` as the document writes it |

- **Only the listed operations are exposed.** The adapter holds the API's credentials, so it never exposes the rest.
- **Rules see one input shape.** Path and query parameters are fields under their own names, and the JSON request body is the field `body`.
- **`generate --check`** writes nothing and exits 1 when `koopla.json` would change: run it in CI.
- **`run` refuses to start when `koopla.json` no longer matches the document.** For a document at a URL it reads it again every 5 minutes, and stops when it has drifted, so the hub holds its calls rather than send them to an API whose contract changed. Run `generate`, bump `version` as `koopla test` advises, and start `run` again.
- **`idempotent`** defaults to `true` for `GET` and `HEAD`, and `false` for everything else. The hub retries only idempotent actions that time out, so a `POST` that may have run is never sent twice.

Read [ADR-0037](https://github.com/koopla-dev/koopla/blob/main/docs/adr/0037-adapters-openapi-first-an-sdk-app-per-upstream.md) for the rules of the translation and what is not supported yet (form bodies, header and cookie parameters, objects in the query).

## License

MIT
