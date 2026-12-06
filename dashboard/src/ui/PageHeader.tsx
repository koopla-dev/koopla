import type { ReactNode } from "react";

interface PageHeaderProps {
  title: string;
  subtitle: string;
  /** The page's own actions, on the right. */
  actions?: ReactNode;
  /** The h1's id, for a form the heading names. */
  titleId?: string;
}

/**
 * The page's title row (Overview artboard). The h1 takes focus after each
 * client-side navigation, so it has tabIndex -1 and no ring (spec §6).
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  titleId,
}: PageHeaderProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-16">
      <div>
        <h1
          id={titleId}
          tabIndex={-1}
          className="m-0 text-24 font-semibold tracking--25 outline-none"
        >
          {title}
        </h1>
        <p className="m-0 mt-4 text-13 text-text-subtle">{subtitle}</p>
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-10">{actions}</div>
      )}
    </div>
  );
}
