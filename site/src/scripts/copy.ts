/**
 * Copy buttons for commands and code (spec §4.1; ADR-0027 §5). The markup:
 *
 *   [data-copy-box]
 *     [data-copy-source]                 the command, selectable text
 *     button[data-copy="…"][hidden]      what to copy; shown by this script
 *       [data-copy-label]                "Copy"
 *     [data-copy-status]                 a polite live region
 */

export const COPY_TEXT = {
  idle: "Copy",
  copied: "Copied",
  failed: "Select it",
  copiedStatus: "Copied",
  failedStatus:
    "Couldn't copy. The command is selected: press Ctrl+C, or ⌘C on a Mac.",
} as const;

/** How long each result shows, in ms (spec §4.1). */
export const COPY_RESET = { copied: 1600, failed: 3000 } as const;

export interface CopyDeps {
  readonly clipboard: Pick<Clipboard, "writeText"> | undefined;
}

export function enhanceCopy(
  root: ParentNode = document,
  deps: CopyDeps = { clipboard: navigator.clipboard },
): void {
  for (const box of root.querySelectorAll<HTMLElement>("[data-copy-box]")) {
    const button = box.querySelector<HTMLButtonElement>("button[data-copy]");
    const label = box.querySelector<HTMLElement>("[data-copy-label]");
    const status = box.querySelector<HTMLElement>("[data-copy-status]");
    const source = box.querySelector<HTMLElement>("[data-copy-source]");
    if (!button || !label || !status || !source) continue;
    button.hidden = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const show = (state: "copied" | "failed"): void => {
      clearTimeout(timer);
      button.toggleAttribute("data-copied", state === "copied");
      button.toggleAttribute("data-failed", state === "failed");
      label.textContent = COPY_TEXT[state];
      status.textContent =
        state === "copied" ? COPY_TEXT.copiedStatus : COPY_TEXT.failedStatus;
      timer = setTimeout(() => {
        button.removeAttribute("data-copied");
        button.removeAttribute("data-failed");
        label.textContent = COPY_TEXT.idle;
        status.textContent = "";
      }, COPY_RESET[state]);
    };

    button.addEventListener("click", () => {
      const text = button.dataset["copy"] ?? "";
      const write = deps.clipboard
        ? deps.clipboard.writeText(text)
        : Promise.reject(new Error("No clipboard"));
      write.then(
        () => {
          show("copied");
        },
        () => {
          select(source);
          show("failed");
        },
      );
    });
  }
}

function select(element: HTMLElement): void {
  const selection = element.ownerDocument.getSelection();
  if (!selection) return;
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}
