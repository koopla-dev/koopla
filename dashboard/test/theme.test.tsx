import { act, cleanup, renderHook } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readTheme,
  saveTheme,
  THEME_KEY,
  useTheme,
} from "../src/theme/theme.js";

const root = document.documentElement;

beforeEach(() => {
  localStorage.clear();
  delete root.dataset["theme"];
});
afterEach(cleanup);

describe("the saved theme", () => {
  it("is system unless light or dark was saved", () => {
    expect(readTheme(localStorage)).toBe("system");
    localStorage.setItem(THEME_KEY, "sepia");
    expect(readTheme(localStorage)).toBe("system");
    localStorage.setItem(THEME_KEY, "light");
    expect(readTheme(localStorage)).toBe("light");
  });

  it("is saved and applied, and system removes both", () => {
    saveTheme("dark", localStorage, root);
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
    expect(root.dataset["theme"]).toBe("dark");
    saveTheme("system", localStorage, root);
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
    expect(root.dataset["theme"]).toBeUndefined();
  });

  it("follows other tabs", () => {
    const { result } = renderHook(() => useTheme());
    expect(result.current[0]).toBe("system");
    act(() => {
      localStorage.setItem(THEME_KEY, "light");
      window.dispatchEvent(
        new StorageEvent("storage", { key: THEME_KEY, newValue: "light" }),
      );
    });
    expect(result.current[0]).toBe("light");
    expect(root.dataset["theme"]).toBe("light");
  });

  it("changes from the hook", () => {
    const { result } = renderHook(() => useTheme());
    act(() => {
      result.current[1]("dark");
    });
    expect(result.current[0]).toBe("dark");
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
  });
});

describe("public/theme.js", () => {
  const script = readFileSync(
    join(import.meta.dirname, "../public/theme.js"),
    "utf8",
  );
  const run = () => {
    // It is a classic script that runs in <head> before the stylesheet.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs the shipped file as the browser would
    (new Function(script) as () => void)();
  };

  it("applies a saved choice before first paint", () => {
    localStorage.setItem(THEME_KEY, "light");
    run();
    expect(root.dataset["theme"]).toBe("light");
  });

  it("leaves the system theme to CSS", () => {
    localStorage.setItem(THEME_KEY, "nonsense");
    run();
    expect(root.dataset["theme"]).toBeUndefined();
  });

  it("uses the same key as the app", () => {
    expect(script).toContain(`"${THEME_KEY}"`);
  });
});
