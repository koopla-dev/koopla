// The shop's one page: the test orders, each with a Pay button. Paying is a
// plain form post, so the page needs no client JavaScript (ADR-0018 §3).
import type { KooplaErrorCode } from "@koopla/sdk";
import type { ReactNode } from "react";
import { orders, type Order } from "../src/orders";

// The orders change when one is paid, so the page is never prerendered.
export const dynamic = "force-dynamic";

const hub = process.env["KOOPLA_HUB"] ?? "http://localhost:7400";

interface Search {
  paid?: string;
  event?: string;
  failed?: string;
  reason?: string;
}

export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<Search>;
}): Promise<ReactNode> {
  const search = await searchParams;
  return (
    <main>
      <header>
        <h1>Shop</h1>
        <p className="lead">
          Paying an order publishes <code>order.paid</code> to the Koopla hub.
          The hub’s rule then asks the invoicer to bill the customer.
        </p>
      </header>
      <Outcome search={search} />
      <div className="orders">
        <table>
          <caption className="visually-hidden">Test orders</caption>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Customer</th>
              <th scope="col">Item</th>
              <th scope="col" className="number">
                Total
              </th>
              <th scope="col" className="action">
                <span className="visually-hidden">Payment</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {[...orders.values()].map((order) => (
              <OrderRow key={order.id} order={order} />
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}

function OrderRow({ order }: { order: Order }): ReactNode {
  return (
    <tr>
      <td>
        <code>{order.id}</code>
      </td>
      <td>
        {order.customer.name}
        <span className="detail">{order.customer.email}</span>
      </td>
      <td>{order.item}</td>
      <td className="number">{money(order.total, order.currency)}</td>
      <td className="action">
        {order.paidEvent === undefined ? (
          <form method="post" action={`/orders/${order.id}/pay`}>
            <button type="submit" aria-label={`Pay ${order.id}`}>
              Pay
            </button>
          </form>
        ) : (
          <a href={eventUrl(order.paidEvent)}>
            Paid · view event
            <span className="visually-hidden"> for {order.id}</span>
          </a>
        )}
      </td>
    </tr>
  );
}

function Outcome({ search }: { search: Search }): ReactNode {
  if (search.paid !== undefined && search.event !== undefined) {
    return (
      <p role="status" className="outcome ok">
        Order <code>{search.paid}</code> is paid, and the hub received{" "}
        <code>order.paid</code>.{" "}
        <a href={eventUrl(search.event)}>See the event in the dashboard</a>.
      </p>
    );
  }
  if (search.failed !== undefined) {
    return (
      <p role="alert" className="outcome failed">
        Order <code>{search.failed}</code> wasn’t paid. {failure(search.reason)}
      </p>
    );
  }
  return null;
}

/** What to do about each way publishing order.paid can fail. */
function failure(reason: string | undefined): ReactNode {
  switch (reason as KooplaErrorCode | undefined) {
    case "hub_unreachable":
      return (
        <>
          The shop can’t reach the hub at <code>{hub}</code>. Start the hub,
          then pay again.
        </>
      );
    case "config_invalid":
    case "unauthenticated":
      return (
        <>
          The shop isn’t paired with the hub. Run <code>pnpm koopla pair</code>{" "}
          in <code>examples/shop</code>, restart the shop, then pay again.
        </>
      );
    default:
      return (
        <>
          The hub refused <code>order.paid</code>
          {reason === undefined ? "" : <> ({reason})</>}. The shop’s log says
          why.
        </>
      );
  }
}

function eventUrl(event: string): string {
  return `${hub}/events?${new URLSearchParams({ event }).toString()}`;
}

function money(amount: number, currency: string): string {
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(
    amount,
  );
}
