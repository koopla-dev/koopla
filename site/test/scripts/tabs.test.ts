// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { enhanceTabs } from "../../src/scripts/tabs.ts";
import { get } from "./dom.ts";

const ids = ["manifest", "rule", "test"];

beforeEach(() => {
  document.body.innerHTML = `
    <div data-tabs>
      <div role="tablist" aria-label="Example files" hidden>
        ${ids
          .map(
            (id, i) =>
              `<button role="tab" id="tab-${id}" aria-controls="panel-${id}"
                aria-selected="${String(i === 0)}" tabindex="${i === 0 ? "0" : "-1"}">${id}</button>`,
          )
          .join("")}
      </div>
      ${ids
        .map(
          (id) =>
            `<div id="panel-${id}" role="region" aria-labelledby="heading-${id}" tabindex="0">
              <h3 id="heading-${id}" data-tab-heading>${id}</h3></div>`,
        )
        .join("")}
    </div>`;
  enhanceTabs();
});

const tab = (id: string) => get(`#tab-${id}`, HTMLElement);
const panel = (id: string) => get(`#panel-${id}`, HTMLElement);
const press = (id: string, key: string) =>
  tab(id).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
const selected = () =>
  ids.filter((id) => tab(id).getAttribute("aria-selected") === "true");

describe("enhanceTabs", () => {
  it("shows the tab list and only the first panel, labelled by its tab", () => {
    expect(document.querySelector<HTMLElement>("[role=tablist]")?.hidden).toBe(
      false,
    );
    expect(selected()).toEqual(["manifest"]);
    expect(panel("manifest").hidden).toBe(false);
    expect(panel("rule").hidden).toBe(true);
    expect(panel("manifest").getAttribute("role")).toBe("tabpanel");
    expect(panel("manifest").getAttribute("aria-labelledby")).toBe(
      "tab-manifest",
    );
  });

  it("hides the no-JS headings visually only", () => {
    const heading = document.getElementById("heading-rule");
    expect(heading?.classList.contains("sr-only")).toBe(true);
  });

  it("doesn't make the first panel rise on load", () => {
    expect(panel("manifest").hasAttribute("data-rise")).toBe(false);
  });

  it("selects on click, and the new panel rises in", () => {
    tab("rule").click();
    expect(selected()).toEqual(["rule"]);
    expect(panel("rule").hidden).toBe(false);
    expect(panel("manifest").hidden).toBe(true);
    expect(panel("rule").hasAttribute("data-rise")).toBe(true);
  });

  it("moves with the arrows, wrapping, and with Home and End", () => {
    press("manifest", "ArrowRight");
    expect(selected()).toEqual(["rule"]);
    expect(document.activeElement).toBe(tab("rule"));
    press("rule", "End");
    expect(selected()).toEqual(["test"]);
    press("test", "ArrowRight");
    expect(selected()).toEqual(["manifest"]);
    press("manifest", "ArrowLeft");
    expect(selected()).toEqual(["test"]);
    press("test", "Home");
    expect(selected()).toEqual(["manifest"]);
  });

  it("keeps a roving tabindex", () => {
    press("manifest", "ArrowRight");
    expect(ids.map((id) => tab(id).tabIndex)).toEqual([-1, 0, -1]);
  });

  it("does nothing where there are no tabs", () => {
    document.body.innerHTML = "<p>nothing</p>";
    expect(() => {
      enhanceTabs();
    }).not.toThrow();
  });
});
