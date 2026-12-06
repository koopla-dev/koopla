// The Events feed on its own (ADR-0015 §11, §13): merging by changes,
// resets, the hold limit, pause and rows that arrive before the first page.
import type { EventPage, EventSummary } from "@koopla/spec/types";
import { describe, expect, it, vi } from "vitest";
import type { EventsQuery } from "../src/api/queries.js";
import { EventFeed, MAX_WAITING } from "../src/features/events/feed.js";
import { event, eventId, page, schemaMismatch } from "./events-data.js";

const never = () => new Promise<EventPage>(() => undefined);

function feed(
  filter: EventsQuery = {},
  opts: { hold?: number; paused?: boolean; fetchOlder?: typeof never } = {},
) {
  return new EventFeed(filter, {
    hold: opts.hold ?? 500,
    paused: opts.paused ?? false,
    fetchOlder: opts.fetchOlder ?? never,
  });
}

const ids = (f: EventFeed) => f.getSnapshot().rows.map((r) => r.id);
const changesOf = (f: EventFeed, n: number) =>
  f.getSnapshot().rows.find((r) => r.id === eventId(n))?.changes;
let stamp = 0;
const nextStamp = () => ++stamp;

describe("merging by changes", () => {
  it("keeps the newer copy when the stream's row arrives after the page", () => {
    const f = feed();
    f.receivePage(page([event(1, { changes: 1 })]), nextStamp());
    f.receiveRows([event(1, { changes: 3 })]);
    expect(changesOf(f, 1)).toBe(3);
  });

  it("keeps the newer copy when the page arrives after the stream's row", () => {
    const f = feed();
    f.receivePage(page([event(1, { changes: 1 })]), nextStamp());
    f.receiveRows([event(1, { changes: 4 })]);
    f.receivePage(page([event(1, { changes: 2 })]), nextStamp());
    expect(changesOf(f, 1)).toBe(4);
  });

  it("never takes an older copy from the stream", () => {
    const f = feed();
    f.receivePage(page([event(1, { changes: 5 })]), nextStamp());
    f.receiveRows([event(1, { changes: 2, status: "retrying" })]);
    expect(changesOf(f, 1)).toBe(5);
    expect(f.getSnapshot().rows[0]?.status).toBe("delivered");
  });

  it("adds new rows newest first, in id order", () => {
    const f = feed();
    f.receivePage(page([event(1), event(3)]), nextStamp());
    f.receiveRows([event(4), event(2)]);
    expect(ids(f)).toEqual([eventId(4), eventId(3), eventId(2), eventId(1)]);
  });

  it("ignores a page it has seen", () => {
    const f = feed({}, { paused: true });
    const p = page([event(1)]);
    f.receivePage(p, 7);
    f.receivePage(p, 7);
    expect(f.getSnapshot().newCount).toBe(0);
  });
});

describe("rows that arrive before the first page", () => {
  it("merge into it", () => {
    const f = feed();
    f.receiveRows([event(3, { changes: 2 }), event(9)]);
    expect(f.getSnapshot().loaded).toBe(false);
    expect(ids(f)).toEqual([]);
    f.receivePage(page([event(3, { changes: 1 }), event(2)]), nextStamp());
    expect(ids(f)).toEqual([eventId(9), eventId(3), eventId(2)]);
    expect(changesOf(f, 3)).toBe(2);
  });

  it("wait for their page when older than every row and more are older", () => {
    const f = feed();
    f.receiveRows([event(1)]);
    f.receivePage(page([event(5)], eventId(5)), nextStamp());
    expect(ids(f)).toEqual([eventId(5)]);
  });
});

describe("stream rows and the filter", () => {
  it("adds only rows that match", () => {
    const f = feed({ status: ["failed"] });
    f.receivePage(page([]), nextStamp());
    f.receiveRows([
      event(1),
      event(2, { status: "failed", deliveries: [schemaMismatch()] }),
    ]);
    expect(ids(f)).toEqual([eventId(2)]);
  });

  it("lets a row that stopped matching leave, unless it is kept", () => {
    const f = feed({ status: ["retrying"] });
    f.receivePage(
      page([
        event(1, { status: "retrying" }),
        event(2, { status: "retrying" }),
      ]),
      nextStamp(),
    );
    f.setKeep([eventId(2)]);
    f.receiveRows([
      event(1, { status: "delivered", changes: 2 }),
      event(2, { status: "delivered", changes: 2 }),
    ]);
    expect(ids(f)).toEqual([eventId(2)]);
    f.setKeep([]);
    expect(ids(f)).toEqual([]);
  });

  it("leaves rows older than every held row to paging while more are older", () => {
    const f = feed();
    f.receivePage(page([event(5)], eventId(5)), nextStamp());
    f.receiveRows([event(2)]);
    expect(ids(f)).toEqual([eventId(5)]);
  });

  it("adds older rows when it holds everything", () => {
    const f = feed();
    f.receivePage(page([event(5)]), nextStamp());
    f.receiveRows([event(2)]);
    expect(ids(f)).toEqual([eventId(5), eventId(2)]);
  });
});

describe("resets", () => {
  it("reset to a refetched page, keeping newer stream rows", () => {
    const f = feed();
    f.receivePage(page([event(1), event(2)]), nextStamp());
    f.receiveRows([event(9)]);
    f.receivePage(page([event(3), event(2)], eventId(2)), nextStamp());
    expect(ids(f)).toEqual([eventId(9), eventId(3), eventId(2)]);
    expect(f.getSnapshot().next).toBe(eventId(2));
  });

  it("drop a page of older rows that lands after a reset", async () => {
    let answer: (p: EventPage) => void = () => undefined;
    const f = feed(
      {},
      {
        fetchOlder: () =>
          new Promise<EventPage>((resolve) => {
            answer = resolve;
          }),
      },
    );
    f.receivePage(page([event(5)], eventId(5)), nextStamp());
    const loading = f.loadOlder();
    expect(f.getSnapshot().loadingOlder).toBe(true);
    f.receivePage(page([event(6)], eventId(6)), nextStamp());
    answer(page([event(1)]));
    await loading;
    expect(ids(f)).toEqual([eventId(6)]);
    expect(f.getSnapshot().loadingOlder).toBe(false);
  });
});

describe("loadOlder", () => {
  it("adds the next page at the bottom and moves next", async () => {
    const fetchOlder = vi.fn(() =>
      Promise.resolve(page([event(3), event(2)], eventId(2))),
    );
    const f = feed({}, { fetchOlder });
    f.receivePage(page([event(5), event(4)], eventId(4)), nextStamp());
    await f.loadOlder();
    expect(fetchOlder).toHaveBeenCalledWith(eventId(4));
    expect(ids(f)).toEqual([4, 5, 3, 2].map(eventId).sort().reverse());
    expect(f.getSnapshot().next).toBe(eventId(2));
  });

  it("counts short pages that add nothing", async () => {
    const f = feed(
      {},
      { fetchOlder: () => Promise.resolve(page([], eventId(1))) },
    );
    f.receivePage(page([], eventId(9)), nextStamp());
    expect(f.getSnapshot().fruitless).toBe(1);
    await f.loadOlder();
    await f.loadOlder();
    expect(f.getSnapshot().fruitless).toBe(3);
    f.searchFurther();
    expect(f.getSnapshot().fruitless).toBe(0);
  });

  it("keeps the error for Retry", async () => {
    const f = feed({}, { fetchOlder: () => Promise.reject(new Error("down")) });
    f.receivePage(page([event(5)], eventId(5)), nextStamp());
    await f.loadOlder();
    expect(f.getSnapshot().olderError?.message).toBe("down");
    expect(f.getSnapshot().loadingOlder).toBe(false);
  });
});

describe("the hold limit", () => {
  it("drops rows past it from the bottom while live at the top", () => {
    const f = feed({}, { hold: 3 });
    f.receivePage(page([event(1), event(2), event(3)]), nextStamp());
    f.receiveRows([event(4), event(5)]);
    expect(ids(f)).toEqual([eventId(5), eventId(4), eventId(3)]);
    expect(f.getSnapshot().next).toBe(eventId(3));
  });

  it("never drops a kept row", () => {
    const f = feed({}, { hold: 2 });
    f.receivePage(page([event(1), event(2)]), nextStamp());
    f.setKeep([eventId(1)]);
    f.receiveRows([event(3)]);
    expect(ids(f)).toEqual([eventId(3), eventId(2), eventId(1)]);
  });

  it("keeps every row while scrolled down, and counts those above", () => {
    const f = feed({}, { hold: 2 });
    f.receivePage(page([event(1), event(2)]), nextStamp());
    f.setAtTop(false);
    f.receiveRows([event(3), event(4)]);
    expect(ids(f)).toHaveLength(4);
    expect(f.getSnapshot().newCount).toBe(2);
    f.setAtTop(true);
    expect(ids(f)).toEqual([eventId(4), eventId(3)]);
    expect(f.getSnapshot().newCount).toBe(0);
  });
});

describe("pause", () => {
  const paused = () => {
    const f = feed();
    f.receivePage(page([event(1), event(2)]), nextStamp());
    f.setPaused(true);
    return f;
  };

  it("counts new rows instead of adding them", () => {
    const f = paused();
    f.receiveRows([event(3), event(4)]);
    expect(ids(f)).toEqual([eventId(2), eventId(1)]);
    expect(f.getSnapshot().newCount).toBe(2);
  });

  it("still updates a shown row's status in place", () => {
    const f = paused();
    f.receiveRows([event(1, { status: "failed", changes: 2 })]);
    expect(ids(f)).toEqual([eventId(2), eventId(1)]);
    expect(f.getSnapshot().rows[1]?.status).toBe("failed");
  });

  it("keeps a row that stopped matching until it resumes", () => {
    const f = feed({ status: ["retrying"] });
    f.receivePage(page([event(1, { status: "retrying" })]), nextStamp());
    f.setPaused(true);
    f.receiveRows([event(1, { status: "delivered", changes: 2 })]);
    expect(ids(f)).toEqual([eventId(1)]);
    f.setPaused(false);
    expect(ids(f)).toEqual([]);
  });

  it("defers a refetch's reset, and the count becomes unknown", () => {
    const f = paused();
    f.receivePage(page([event(7), event(6)]), nextStamp());
    expect(ids(f)).toEqual([eventId(2), eventId(1)]);
    expect(f.getSnapshot().newCount).toBeUndefined();
    f.receiveRows([event(8)]);
    f.setPaused(false);
    expect(ids(f)).toEqual([eventId(8), eventId(7), eventId(6)]);
    expect(f.getSnapshot().newCount).toBe(0);
  });

  it("makes the count unknown on a gap", () => {
    const f = paused();
    f.receiveGap();
    expect(f.getSnapshot().newCount).toBeUndefined();
  });

  it("adds the counted rows on Resume", () => {
    const f = paused();
    f.receiveRows([event(3)]);
    expect(f.setPaused(false)).toBe(false);
    expect(ids(f)).toEqual([eventId(3), eventId(2), eventId(1)]);
  });

  const many = (from: number, n: number): EventSummary[] =>
    Array.from({ length: n }, (_, i) => event(from + i));

  it("holds at most 1,000 new rows, then drops them and reads 999+", () => {
    const f = paused();
    f.receiveRows(many(3, MAX_WAITING));
    expect(f.getSnapshot().newCount).toBe(MAX_WAITING);
    f.receiveRows(many(3 + MAX_WAITING, 500));
    expect(f.getSnapshot().newCount).toBe(MAX_WAITING);
    expect(ids(f)).toEqual([eventId(2), eventId(1)]);
  });

  it("asks for the first page on Resume after dropping rows, and adds none", () => {
    const f = paused();
    f.receiveRows(many(3, MAX_WAITING + 1));
    expect(f.setPaused(false)).toBe(true);
    expect(ids(f)).toEqual([eventId(2), eventId(1)]);
    expect(f.getSnapshot().newCount).toBe(0);
    f.receivePage(page(many(3, 5).reverse()), nextStamp());
    expect(ids(f)[0]).toBe(eventId(7));
  });

  it("needs no refetch when a deferred page already replaced the list", () => {
    const f = paused();
    f.receiveRows(many(3, MAX_WAITING + 1));
    f.receivePage(page([event(9)]), nextStamp());
    expect(f.setPaused(false)).toBe(false);
    expect(ids(f)[0]).toBe(eventId(9));
  });
});

describe("scrolled down past the cap", () => {
  it("holds at most 1,000 new rows, and asks for the first page back at the top", () => {
    const f = feed({}, { hold: 1 });
    f.receivePage(page([event(1)]), nextStamp());
    f.setAtTop(false);
    f.receiveRows([event(2), event(3), event(4)]);
    f.receiveRows(
      Array.from({ length: MAX_WAITING + 1 }, (_, i) => event(10 + i)),
    );
    expect(f.getSnapshot().newCount).toBe(3 + MAX_WAITING);
    expect(f.setAtTop(true)).toBe(true);
  });
});

describe("the new-row batch", () => {
  const rows = (from: number, n: number): EventSummary[] =>
    Array.from({ length: n }, (_, i) => event(from + i));

  it("names up to 5 rows added at the top while live", () => {
    const f = feed();
    f.receivePage(page([event(1)]), nextStamp());
    f.receiveRows(rows(2, 3));
    expect([...f.getSnapshot().batch.ids].sort()).toEqual(
      [2, 3, 4].map(eventId),
    );
  });

  it("names none past 5 rows, or for a status change", () => {
    const f = feed();
    f.receivePage(page([event(1)]), nextStamp());
    f.receiveRows(rows(2, 6));
    expect(f.getSnapshot().batch.ids.size).toBe(0);
    f.receiveRows([event(1, { changes: 9 })]);
    expect(f.getSnapshot().batch.ids.size).toBe(0);
  });

  it("names none while scrolled down", () => {
    const f = feed();
    f.receivePage(page([event(1)]), nextStamp());
    f.setAtTop(false);
    f.receiveRows(rows(2, 2));
    expect(f.getSnapshot().batch.ids.size).toBe(0);
  });
});
