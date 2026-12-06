// Long and odd data (OUTPUT.md §8 and §10), in all five modes.
import { describe, expect, it } from "vitest";
import { count, t, type Ui } from "../../src/kit/index.js";
import { scenario } from "../support/commands.js";
import { capture, render, snapshot } from "../support/modes.js";

const longPath =
  `apps/${"very-long-folder-name/".repeat(6)}src/handlers/refunds/created.ts`.slice(
    0,
    140,
  );

async function show(
  name: string,
  body: (ui: Ui) => void,
  columns?: number,
): Promise<void> {
  await snapshot(`odd-${name}`, [name], {
    commands: [scenario(name, body)],
    ...(columns === undefined ? {} : { columns }),
  });
}

const wideLine = (ui: Ui): void => {
  ui.line(
    "done",
    [
      "Found ",
      t.subject("14"),
      " routes and ",
      t.subject("3"),
      " server actions in the app router and the pages folder",
    ],
    ["in 0.4s", "2 skipped", "1 needs a look", "cached"],
  );
  ui.line("done", ["wrote ", t.subject(longPath)], ["3 actions", "2 events"]);
  ui.line("attention", [
    "Rule ",
    t.subject("notify-on-refund"),
    " maps a field that the app doesn't publish any more, so the hub will skip it",
  ]);
};

describe("long and odd data", () => {
  it("is 140 characters long", () => {
    expect(longPath).toHaveLength(140);
  });

  it("drops details, then wraps, at width 60", async () => {
    await show("width-60", wideLine, 60);
  });

  it("drops details, then wraps, at width 80", async () => {
    await show("width-80", wideLine, 80);
  });

  it("caps the width at 100 on a 200-column terminal", async () => {
    await show("width-200", wideLine, 200);
  });

  it("strips ANSI and escapes control characters in data", async () => {
    await show("injection", (ui) => {
      ui.line(
        "live",
        [t.subject("shop\u001b[2J"), " is paired"],
        ["\u001b]8;;https://evil.example\u0007link\u001b]8;;\u0007"],
      );
      ui.section(null, [
        { cells: ["rule\u0007\r\nforged", t.detail("tab\there")] },
      ]);
    });
  });

  it("measures wide characters and emoji in cells", async () => {
    await show("wide-characters", (ui) => {
      ui.section("Apps", [
        { symbol: "live", cells: ["ショップ", t.detail("日本の店")] },
        { symbol: "live", cells: ["mailer 📬", t.detail("sends mail")] },
        {
          symbol: "offline",
          cells: ["café", t.detail("e with a combining accent")],
        },
      ]);
    });
  });

  it("prints none for empty values", async () => {
    await show("empty", (ui) => {
      ui.fields([
        ["name", "shop"],
        ["description", ""],
      ]);
    });
  });

  it("counts 0, 1 and 2", async () => {
    await show("counts", (ui) => {
      for (const n of [0, 1, 2])
        ui.line(
          "done",
          ["Published ", t.subject("shop")],
          [count(n, "action"), count(n, "event")],
        );
    });
  });

  it("lists 60 items without hiding any", async () => {
    await show("long-list", (ui) => {
      ui.section(
        "Rules",
        Array.from({ length: 60 }, (_, i) => ({
          cells: [
            `rule-${String(i + 1)}`,
            t.detail(`maps field ${String(i + 1)}`),
          ],
        })),
      );
    });
  });

  it("keeps a name longer than 32 cells on its own row", async () => {
    await show("long-name", (ui) => {
      ui.section(null, [
        { cells: ["short", t.detail("aligned")] },
        {
          cells: [
            "a-rule-name-that-is-longer-than-the-cap",
            t.detail("keeps a two-space gap"),
          ],
        },
        { cells: ["mid-length-name", t.detail("aligned")] },
      ]);
    });
  });

  it("never shortens or wraps plain output", async () => {
    const { host } = await capture(["width-60"], "piped", {
      commands: [scenario("width-60", wideLine)],
      columns: 60,
    });
    for (const line of host.text("stdout").split("\n"))
      expect(line).not.toContain("…");
    expect(host.text("stdout")).toContain(
      "in 0.4s, 2 skipped, 1 needs a look, cached",
    );
  });

  it("uses words for symbols without a UTF-8 locale", async () => {
    const captured = await capture(["counts"], "pretty", {
      commands: [
        scenario("counts", (ui) => {
          ui.line("done", "ok");
          ui.next([{ command: t.koopla("dev") }]);
        }),
      ],
      env: { LANG: "C", LC_ALL: "C" },
    });
    expect(render("pretty", captured)).toBe(
      "\n{g}ok{/}    ok\n\n{g}next{/}  {g}koopla dev{/}\n\n[exit 0]\n",
    );
  });
});
