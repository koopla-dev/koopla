// @vitest-environment jsdom
// filter.ts: the spec's compatibility chips (spec §4.5) and the changelog's
// area chips (spec §6.4).
import { beforeEach, describe, expect, it } from "vitest";
import { enhanceFilters } from "../../src/scripts/filter.ts";

const chips = (label: string, kind: string, values: [string, string][]) => `
  <div role="group" aria-label="${label}" data-filter-group data-filter-kind="${kind}" hidden>
    ${values
      .map(
        ([value, text], i) =>
          `<button type="button" aria-pressed="${String(i === 0)}" data-filter-value="${value}">${text}</button>`,
      )
      .join("")}
  </div>
  <p role="status" data-filter-status></p>`;

const specTable = `
  <div data-filter>
    ${chips("Show changes", "changes", [
      ["all", "All changes"],
      ["breaking", "Breaking"],
      ["safe", "Safe"],
    ])}
    <table><tbody>
      <tr data-filter-item="breaking"><td>Remove an action</td></tr>
      <tr data-filter-item="breaking"><td>Rename a field</td></tr>
      <tr data-filter-item="safe"><td>Add an action</td></tr>
    </tbody></table>
  </div>`;

const changelog = `
  <div data-filter>
    ${chips("Filter changes by area", "areas", [
      ["all", "All"],
      ["hub", "Hub"],
      ["cli", "CLI"],
      ["sdk", "SDKs"],
      ["spec", "Spec"],
    ])}
    <section data-filter-scope id="v2">
      <p>Summary</p>
      <div data-filter-container id="v2-breaking">
        <h3>Breaking changes</h3>
        <ul><li data-filter-item="hub">hub break</li></ul>
      </div>
      <div data-filter-container id="v2-added">
        <h3>Added</h3>
        <ul>
          <li data-filter-item="cli">cli one</li>
          <li data-filter-item="cli">cli two</li>
          <li data-filter-item="sdk">sdk one</li>
        </ul>
      </div>
      <p data-filter-empty hidden></p>
    </section>
    <section data-filter-scope id="v1">
      <p>Summary</p>
      <div data-filter-container id="v1-added">
        <h3>Added</h3>
        <ul><li data-filter-item="hub">hub one</li><li data-filter-item="cli">cli three</li></ul>
      </div>
      <p data-filter-empty hidden></p>
    </section>
  </div>`;

const $ = (selector: string): HTMLElement => {
  const element = document.querySelector<HTMLElement>(selector);
  if (element === null) throw new Error(`no ${selector}`);
  return element;
};
const press = (value: string) => {
  $(`[data-filter-value="${value}"]`).click();
};
const visible = (selector: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)]
    .filter((element) => !element.hidden)
    .map((element) => element.textContent);
const status = () => $("[data-filter-status]").textContent;

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("enhanceFilters", () => {
  it("does nothing on a page with no filter", () => {
    document.body.innerHTML = "<p>Nothing to filter</p>";
    expect(() => {
      enhanceFilters(document);
    }).not.toThrow();
    expect(document.body.innerHTML).toBe("<p>Nothing to filter</p>");
  });

  it("shows the chips and changes nothing else until one is pressed", () => {
    document.body.innerHTML = specTable;
    enhanceFilters(document);
    expect($("[data-filter-group]").hidden).toBe(false);
    expect(visible("[data-filter-item]")).toHaveLength(3);
    expect(status()).toBe("");
  });

  describe("the compatibility table (spec §4.5)", () => {
    beforeEach(() => {
      document.body.innerHTML = specTable;
      enhanceFilters(document);
    });

    it("shows only the pressed kind and announces the count", () => {
      press("breaking");
      expect(visible("[data-filter-item]")).toEqual([
        "Remove an action",
        "Rename a field",
      ]);
      expect(status()).toBe("Showing 2 breaking changes");
      expect(
        $(`[data-filter-value="breaking"]`).getAttribute("aria-pressed"),
      ).toBe("true");
      expect($(`[data-filter-value="all"]`).getAttribute("aria-pressed")).toBe(
        "false",
      );
    });

    it("uses the singular for one change", () => {
      press("safe");
      expect(visible("[data-filter-item]")).toEqual(["Add an action"]);
      expect(status()).toBe("Showing 1 safe change");
    });

    it("shows every row again for All", () => {
      press("safe");
      press("all");
      expect(visible("[data-filter-item]")).toHaveLength(3);
      expect(status()).toBe("Showing all 3 changes");
      expect(
        [...document.querySelectorAll("[aria-pressed=true]")].map(
          (button) => button.textContent,
        ),
      ).toEqual(["All changes"]);
    });
  });

  describe("the changelog's areas (spec §6.4)", () => {
    beforeEach(() => {
      document.body.innerHTML = changelog;
      enhanceFilters(document);
    });

    it("shows one area's changes and counts the releases that have any", () => {
      press("cli");
      expect(visible("[data-filter-item]")).toEqual([
        "cli one",
        "cli two",
        "cli three",
      ]);
      expect(status()).toBe("Showing CLI changes: 3 in 2 releases");
    });

    it("hides a group or the breaking box with nothing left", () => {
      press("cli");
      expect($("#v2-breaking").hidden).toBe(true);
      expect($("#v2-added").hidden).toBe(false);
    });

    it("says so in a release with nothing left, naming the area as its chip does", () => {
      press("sdk");
      const empty = $("#v1 [data-filter-empty]");
      expect(empty.hidden).toBe(false);
      expect(empty.textContent).toBe("No SDKs changes in this release.");
      expect($("#v1-added").hidden).toBe(true);
      expect($("#v2 [data-filter-empty]").hidden).toBe(true);
      expect(status()).toBe("Showing SDKs changes: 1 in 1 release");
    });

    it("restores everything for All", () => {
      press("sdk");
      press("all");
      expect(visible("[data-filter-item]")).toHaveLength(6);
      expect(visible("[data-filter-container]")).toHaveLength(3);
      expect(visible("[data-filter-empty]")).toHaveLength(0);
      expect(status()).toBe("Showing all changes");
    });
  });

  it("keeps two filters on one page apart", () => {
    document.body.innerHTML = specTable + changelog;
    enhanceFilters(document);
    press("breaking");
    expect(visible("li[data-filter-item]")).toHaveLength(6);
  });
});
