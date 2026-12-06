import { EmptyCard } from "./EmptyCard.js";
import { PageHeader } from "./PageHeader.js";
import type { ReactNode } from "react";

interface PlaceholderProps {
  title: string;
  /** The hub's name, for the subtitle. */
  hub: string;
  actions?: ReactNode;
}

/** A page that isn't built yet (spec §7). */
export function Placeholder({ title, hub, actions }: PlaceholderProps) {
  return (
    <>
      <PageHeader
        title={title}
        subtitle={`${title} for ${hub}.`}
        actions={actions}
      />
      <EmptyCard title="Nothing here yet">This page is being built.</EmptyCard>
    </>
  );
}
