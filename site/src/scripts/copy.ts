/**
 * Copy buttons for commands, code and links (landing spec §4.1, docs spec
 * §1.2; ADR-0027 §5, ADR-0028 §3). The markup:
 *
 *   [data-copy-box="command"]            what is copied, for the failure message
 *     [data-copy-source]                 the text, selectable; optional
 *     button[data-copy="…"][hidden]      what to copy; shown by this script
 *       [data-copy-label]                "Copy", or "Copy link": the idle word
 *     [data-copy-status]                 a polite live region
 *
 * When the clipboard refuses, the source is selected so it can be copied by
 * hand. A box with no source (a link that isn't on the page) says so instead.
 */

export const COPY_TEXT = {
  copied: "Copied",
  failed: "Select it",
  refused: "Can't copy",
  copiedStatus: "Copied",
  failedStatus: (what: string) =>
    `Couldn't copy. The ${what} is selected: press Ctrl+C, or ⌘C on a Mac.`,
  refusedStatus: (what: string) => `Couldn't copy the ${what}.`,
} as const;

/** How long each result shows, in ms (landing spec §4.1). */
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
    if (!button || !label || !status) continue;
    const source = box.querySelector<HTMLElement>("[data-copy-source]");
    // data-copy-box with no value is the landing page's: a command.
    const named = box.dataset["copyBox"] ?? "";
    const what = named === "" ? "command" : named;
    const idle = label.textContent;
    button.hidden = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const show = (state: "copied" | "failed"): void => {
      clearTimeout(timer);
      button.toggleAttribute("data-copied", state === "copied");
      button.toggleAttribute("data-failed", state === "failed");
      if (state === "copied") {
        label.textContent = COPY_TEXT.copied;
        status.textContent = COPY_TEXT.copiedStatus;
      } else if (source) {
        label.textContent = COPY_TEXT.failed;
        status.textContent = COPY_TEXT.failedStatus(what);
      } else {
        label.textContent = COPY_TEXT.refused;
        status.textContent = COPY_TEXT.refusedStatus(what);
      }
      timer = setTimeout(() => {
        button.removeAttribute("data-copied");
        button.removeAttribute("data-failed");
        label.textContent = idle;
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
          if (source) select(source);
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
