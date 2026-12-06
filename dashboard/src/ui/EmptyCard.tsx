import type { ReactNode } from "react";

/** A card that says why a page has nothing to show (spec §7). */
export function EmptyCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4 rounded-16 border border-border-default bg-bg-surface p-18">
      <h2 className="m-0 text-15 font-semibold">{title}</h2>
      <p className="m-0 text-13 text-text-muted">{children}</p>
    </section>
  );
}
