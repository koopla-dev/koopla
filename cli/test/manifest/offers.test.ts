// What init offers when the SDK declares entries init can't read yet: they
// count as found, so koopla.json keeps them as they are (spec cli-init §1.1).
import { describe, expect, it } from "vitest";
import {
  offersOf,
  type ActionCandidate,
  type Found,
} from "../../src/manifest/index.js";

const route: ActionCandidate = {
  kind: "action",
  name: "get_order",
  origin: {
    kind: "route",
    label: "GET /api/orders/[id]",
    file: "app/api/orders/[id]/route.ts",
    line: 5,
  },
  suggested: true,
  input: { kind: "object", properties: [] },
  output: { kind: "object", properties: [] },
};
const file = {
  actions: { get_order: {}, refund: {}, gone: {} },
  events: { "order.paid": {} },
};

function offered(found: Found, yes = false) {
  const { actions, events } = offersOf(found, file, { yes });
  return {
    actions: actions.map((o) => [o.name, o.chosen, o.stale]),
    events: events.map((o) => [o.name, o.chosen, o.stale]),
  };
}

describe("offersOf", () => {
  it("keeps entries named by SDK calls it can't read, and no others", () => {
    expect(
      offered({
        actions: [route],
        events: [],
        unread: [
          { kind: "action", name: "refund", file: "lib/koopla.ts" },
          { kind: "event", name: "order.paid", file: "lib/koopla.ts" },
          { kind: "action", name: undefined, file: "lib/koopla.ts" },
        ],
      }),
    ).toEqual({
      actions: [
        ["get_order", true, false],
        ["refund", true, false],
        ["gone", false, true],
      ],
      events: [["order.paid", true, false]],
    });
  });

  it("matches names by kind: an event's name keeps no action", () => {
    expect(
      offered({
        actions: [route],
        events: [],
        unread: [{ kind: "event", name: "refund", file: "lib/koopla.ts" }],
      }).actions,
    ).toContainEqual(["refund", false, true]);
  });
});
