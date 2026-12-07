/**
 * Tracing an app's wires in the hub graph (spec §5.2; ADR-0027 §5). Without
 * this script the chips stay disabled and the hint hidden. The markup:
 *
 *   [data-trace]
 *     button[data-app=<id>][aria-pressed][disabled]   the eight chips
 *     [data-wire=<id>]                                 each app's moving dot
 *     [data-trace-hint][hidden]                        a polite live region
 */
import { APPS, hint } from "../components/landing/graph.ts";

export function enhanceTrace(root: ParentNode = document): void {
  for (const graph of root.querySelectorAll<HTMLElement>("[data-trace]")) {
    const chips = [
      ...graph.querySelectorAll<HTMLButtonElement>("button[data-app]"),
    ];
    const wires = [...graph.querySelectorAll("[data-wire]")];
    const hintLine = graph.querySelector<HTMLElement>("[data-trace-hint]");
    if (chips.length === 0 || !hintLine) continue;
    let traced: string | undefined;

    const trace = (app: string | undefined): void => {
      traced = app;
      for (const chip of chips) {
        const id = chip.dataset["app"];
        chip.setAttribute("aria-pressed", String(id === app));
        chip.toggleAttribute("data-dim", app !== undefined && id !== app);
      }
      for (const wire of wires) {
        const id = wire.getAttribute("data-wire") ?? undefined;
        wire.toggleAttribute("data-active", app !== undefined && id === app);
        wire.toggleAttribute("data-dim", app !== undefined && id !== app);
      }
      hintLine.textContent = hint(APPS.find((a) => a.id === app));
    };

    for (const chip of chips) {
      chip.disabled = false;
      chip.addEventListener("click", () => {
        const id = chip.dataset["app"];
        trace(id === traced ? undefined : id);
      });
      chip.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && traced !== undefined) trace(undefined);
      });
    }
    hintLine.hidden = false;
  }
}
