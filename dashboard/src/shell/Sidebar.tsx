import { Logo } from "../ui/Logo.js";
import { HubCard } from "./HubCard.js";
import { Nav } from "./Nav.js";
import type { ShellPage } from "./pages.js";

export const DOCS_URL = "https://koopla.dev/docs";

/**
 * The sidebar from the Overview artboard: brand, hub card, nav and footer.
 * Sticky at full height when beside the page; stacked above it when narrow.
 */
export function Sidebar({ pages }: { pages: readonly ShellPage[] }) {
  return (
    <aside className="flex w-full shrink-0 flex-col gap-22 border-b border-border-pane bg-bg-sidebar px-14 py-20 wide:sticky wide:top-0 wide:h-screen wide:w-sidebar wide:border-r wide:border-b-0">
      <div className="flex items-center gap-10 px-8 text-18 font-semibold tracking--20">
        <Logo />
        koopla
      </div>
      <HubCard />
      <Nav pages={pages} />
      <div className="mt-auto flex flex-col gap-6 border-t border-border-pane px-10 pt-14 text-13">
        <a
          href={DOCS_URL}
          className="focus-ring rounded-4 text-text-muted no-underline hover:text-text-primary"
        >
          Docs and spec
        </a>
        <span className="font-mono text-12 text-text-subtle">
          AGPL-3.0 · open source
        </span>
      </div>
    </aside>
  );
}
