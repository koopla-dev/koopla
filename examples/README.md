# Examples

Two small apps that talk to each other through Koopla, and the quickstart that connects them. When an order is paid in the shop, the invoicer bills the customer. Neither app knows about the other. A rule in the hub connects them.

| Folder                                                       | App                                                                                                 |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| [`shop/`](shop/)                                             | A Next.js shop. It publishes `order.paid` when you pay a test order                                 |
| [`invoicer/`](invoicer/)                                     | An Express server. Its `create_invoice` action creates an invoice                                   |
| [`rules/invoice-on-order.yaml`](rules/invoice-on-order.yaml) | The rule: on `shop.order.paid`, call `invoicer.create_invoice`                                      |
| [`mailer/`](mailer/)                                         | An MCP server. Its `send_receipt` and `send_email` tools become actions. Not part of the quickstart |

Everything in this folder is licensed under [MIT](LICENSE), so you can copy it into your own apps.

## Quickstart

Once the repo is built, it takes about five minutes. Every pull request runs these same steps in CI ([`e2e/`](../e2e/)), so they keep working.

### Before you start

You need Node 24, pnpm 10 or later, and Go 1.27 or later ([CONTRIBUTING.md](../CONTRIBUTING.md#prerequisites)). From the repo root, install and build once:

```sh
make install build
```

That builds the hub with its dashboard in `bin/`, the SDK, and the `koopla` CLI that `pnpm koopla` runs in each app's folder.

### 1. Run the hub

From the repo root:

```sh
bin/koopla-hub
```

At its first start, the hub prints an operator token. Keep it. It is shown only once. Open [http://localhost:7400](http://localhost:7400) and sign in with it.

### 2. Add the SDK

Both apps already have it. Each one declares what it does in `src/koopla.ts`:

- [`shop/src/koopla.ts`](shop/src/koopla.ts) declares the `order.paid` event, and [`shop/app/orders/[id]/pay/route.ts`](shop/app/orders/%5Bid%5D/pay/route.ts) publishes it.
- [`invoicer/src/koopla.ts`](invoicer/src/koopla.ts) declares the `create_invoice` action and its handler.

Each app's `koopla.json` is its contract, written from the code by `pnpm koopla init`.

### 3. Pair each app

In the dashboard, open **Settings › Pairing and tokens** and create a pairing code. Then, in a second terminal at the repo root:

```sh
cd examples/invoicer
pnpm koopla pair
```

`koopla pair` finds the hub on `localhost:7400` and asks for the code. It saves the app's token to `.env.local`, which git ignores.

Create a second code, because each code works once, and pair the shop the same way:

```sh
cd ../shop
pnpm koopla pair
```

### 4. Apply the rule

Still in `examples/shop`, with the operator token from step 1:

```sh
export KOOPLA_OPERATOR_TOKEN=kpl_op_…
pnpm koopla rules apply ../rules
```

The CLI checks the rule against both apps' contracts, shows what it will change and asks before it applies it.

### 5. Watch it run

From the repo root, start each app in its own terminal:

```sh
cd examples/invoicer && pnpm dev    # http://localhost:3001
cd examples/shop && pnpm dev        # http://localhost:3000
```

Open [http://localhost:3000](http://localhost:3000) and press **Pay** on the first order. The shop publishes `order.paid` and links to the event in the dashboard, where you can see the rule's call to the invoicer. The invoice is at [http://localhost:3001/invoices](http://localhost:3001/invoices).

If the shop says the order wasn't paid, it also says why: the hub isn't running, or the shop isn't paired yet. Fix that and press **Pay** again.
