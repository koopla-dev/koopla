// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { APPS, hint, wires } from "../../src/components/landing/graph.ts";
import { enhanceTrace } from "../../src/scripts/trace.ts";
import { get } from "../support/dom.ts";

beforeEach(() => {
  document.body.innerHTML = `
    <div data-trace>
      <svg>${wires()
        .map((w) => `<path data-wire="${w.app}"></path>`)
        .join("")}</svg>
      <div role="group">${APPS.map(
        (a) =>
          `<button data-app="${a.id}" aria-pressed="false" disabled>${a.name}</button>`,
      ).join("")}</div>
      <p data-trace-hint aria-live="polite" hidden>${hint(undefined)}</p>
    </div>`;
  enhanceTrace();
});

const chip = (id: string) => get(`[data-app="${id}"]`, HTMLButtonElement);
const wire = (id: string) => get(`[data-wire="${id}"]`, Element);
const hintText = () => document.querySelector("[data-trace-hint]")?.textContent;

describe("enhanceTrace", () => {
  it("enables the chips and shows the hint", () => {
    expect(chip("shop").disabled).toBe(false);
    expect(
      document.querySelector<HTMLElement>("[data-trace-hint]")?.hidden,
    ).toBe(false);
  });

  it("traces a pressed app: its wire runs, the others dim", () => {
    chip("invoicer").click();
    expect(chip("invoicer").getAttribute("aria-pressed")).toBe("true");
    expect(chip("shop").getAttribute("aria-pressed")).toBe("false");
    expect(chip("shop").hasAttribute("data-dim")).toBe(true);
    expect(chip("invoicer").hasAttribute("data-dim")).toBe(false);
    expect(wire("invoicer").hasAttribute("data-active")).toBe(true);
    expect(wire("shop").hasAttribute("data-dim")).toBe(true);
    expect(hintText()).toBe("Tracing Invoicer · click again to show all wires");
  });

  it("moves the trace to another chip", () => {
    chip("invoicer").click();
    chip("mailer").click();
    expect(chip("invoicer").getAttribute("aria-pressed")).toBe("false");
    expect(chip("mailer").getAttribute("aria-pressed")).toBe("true");
    expect(hintText()).toBe("Tracing Mailer · click again to show all wires");
  });

  it("clears when the traced chip is pressed again", () => {
    chip("invoicer").click();
    chip("invoicer").click();
    expect(chip("invoicer").getAttribute("aria-pressed")).toBe("false");
    expect(chip("shop").hasAttribute("data-dim")).toBe(false);
    expect(wire("shop").hasAttribute("data-dim")).toBe(false);
    expect(hintText()).toBe("Click an app to trace its wires");
  });

  it("clears on Escape", () => {
    chip("budget").click();
    chip("budget").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape" }),
    );
    expect(chip("budget").getAttribute("aria-pressed")).toBe("false");
  });
});

describe("the graph's data", () => {
  it("has eight apps, each with one wire into the hub", () => {
    expect(APPS).toHaveLength(8);
    expect(wires().map((w) => w.app)).toEqual(APPS.map((a) => a.id));
    expect(wires()[0]).toMatchObject({
      d: "M240 70 C 400 70, 380 210, 510 210",
      duration: "2.30s",
      delay: "0.00s",
    });
  });
});
