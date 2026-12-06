import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../src/App.js";

afterEach(cleanup);

describe("App", () => {
  it("renders the Koopla heading inside the main landmark", () => {
    render(<App />);

    const main = screen.getByRole("main");
    expect(main.querySelector("h1")?.textContent).toBe("Koopla");
  });
});
