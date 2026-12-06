import type { ReactNode } from "react";
import { useLocation } from "@tanstack/react-router";
import { PageHeader } from "../../ui/PageHeader.js";
import { isMac } from "../../ui/palette.js";

/** Any path that isn't a page, inside the shell (spec §7). */
export function NotFoundPage(): ReactNode {
  const { pathname } = useLocation();
  const key = isMac() ? "⌘K" : "Ctrl+K";
  return (
    <PageHeader
      title="Page not found."
      subtitle={`There's nothing at ${pathname}. Pick a page on the left or press ${key}.`}
    />
  );
}
