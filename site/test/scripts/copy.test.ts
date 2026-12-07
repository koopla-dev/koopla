// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COPY_RESET, COPY_TEXT, enhanceCopy } from "../../src/scripts/copy.ts";
import { get } from "../support/dom.ts";

function render(): HTMLElement {
  document.body.innerHTML = `
    <div data-copy-box>
      <code data-copy-source>docker run \\\n    image</code>
      <button data-copy="docker run image" aria-label="Copy the docker command" hidden>
        <span data-copy-label>Copy</span>
      </button>
      <span data-copy-status role="status"></span>
    </div>`;
  return document.body;
}

const button = () => get("button", HTMLButtonElement);
const label = () => document.querySelector("[data-copy-label]")?.textContent;
const status = () => document.querySelector("[role=status]")?.textContent;

describe("enhanceCopy", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the button, which is hidden without JS", () => {
    enhanceCopy(render(), { clipboard: undefined });
    expect(button().hidden).toBe(false);
  });

  it("copies the one-line command and says Copied for 1.6 s", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    enhanceCopy(render(), { clipboard: { writeText } });
    button().click();
    await vi.waitFor(() => {
      expect(label()).toBe(COPY_TEXT.copied);
    });
    expect(writeText).toHaveBeenCalledWith("docker run image");
    expect(status()).toBe("Copied");
    expect(button().hasAttribute("data-copied")).toBe(true);
    expect(button().getAttribute("aria-label")).toBe("Copy the docker command");
    vi.advanceTimersByTime(COPY_RESET.copied);
    expect(label()).toBe("Copy");
    expect(status()).toBe("");
    expect(button().hasAttribute("data-copied")).toBe(false);
  });

  it("selects the command and says how to copy it when the clipboard refuses", async () => {
    const writeText = vi.fn(() => Promise.reject(new Error("denied")));
    enhanceCopy(render(), { clipboard: { writeText } });
    button().click();
    await vi.waitFor(() => {
      expect(label()).toBe("Select it");
    });
    expect(status()).toBe(
      "Couldn't copy. The command is selected: press Ctrl+C, or ⌘C on a Mac.",
    );
    expect(document.getSelection()?.toString()).toContain("docker run");
    expect(button().hasAttribute("data-failed")).toBe(true);
    vi.advanceTimersByTime(COPY_RESET.failed);
    expect(label()).toBe("Copy");
  });

  it("fails the same way with no clipboard at all", async () => {
    enhanceCopy(render(), { clipboard: undefined });
    button().click();
    await vi.waitFor(() => {
      expect(label()).toBe("Select it");
    });
  });

  it("names what it selected, and returns to the box's own idle word", async () => {
    document.body.innerHTML = `
      <div data-copy-box="code">
        <button data-copy="{}" hidden><span data-copy-label>Copy link</span></button>
        <pre><code data-copy-source>{}</code></pre>
        <span data-copy-status role="status"></span>
      </div>`;
    enhanceCopy(document.body, { clipboard: undefined });
    button().click();
    await vi.waitFor(() => {
      expect(status()).toBe(COPY_TEXT.failedStatus("code"));
    });
    expect(status()).toContain("The code is selected");
    vi.advanceTimersByTime(COPY_RESET.failed);
    expect(label()).toBe("Copy link");
  });

  it("says it can't copy when there is no source to select", async () => {
    document.body.innerHTML = `
      <div data-copy-box="link">
        <button data-copy="https://koopla.dev/x" hidden><span data-copy-label>Copy link</span></button>
        <span data-copy-status role="status"></span>
      </div>`;
    enhanceCopy(document.body, { clipboard: undefined });
    button().click();
    await vi.waitFor(() => {
      expect(label()).toBe(COPY_TEXT.refused);
    });
    expect(status()).toBe("Couldn't copy the link.");
    expect(button().hasAttribute("data-failed")).toBe(true);
  });

  it("does nothing where there is no copy box", () => {
    document.body.innerHTML = "<p>nothing</p>";
    expect(() => {
      enhanceCopy(document.body, { clipboard: undefined });
    }).not.toThrow();
  });
});
