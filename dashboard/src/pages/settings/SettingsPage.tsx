import { useQuery } from "@tanstack/react-query";
import { Link, Outlet } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { settingsQuery } from "../../api/queries.js";
import { useHubStatus } from "../../live/live.js";
import { PageHeader } from "../../ui/PageHeader.js";
import { versionText } from "../../ui/version.js";

/**
 * Settings (Settings.dc.html; BORG-438 spec §1; design/specs/
 * dashboard-settings.md §1.1): the header, the sections' sub-nav in the
 * board's order and the current section. Every role sees every item; only a
 * single-user hub has no Members (ADR-0037 §2).
 */
// The return type is written out: Link's paths come from the router, which
// imports this page, so inferring it would make the types circular.
export function SettingsPage(): ReactNode {
  const hub = useHubStatus().hub;
  const settings = useQuery(settingsQuery);
  const subtitle = [
    hub?.name ?? "this hub",
    "self-hosted",
    ...(hub ? [versionText(hub.version)] : []),
  ].join(" · ");
  const sections = [
    { to: "/settings/general", label: "General" },
    { to: "/settings/pairing", label: "Pairing and tokens" },
    ...(settings.data?.singleUser === true
      ? []
      : [{ to: "/settings/members", label: "Members" }]),
    { to: "/settings/notifications", label: "Notifications" },
  ] as const;

  return (
    <>
      <PageHeader title="Settings" subtitle={subtitle} />
      <div className="grid grid-cols-1 items-start gap-20 wide:grid-cols-settings">
        <nav aria-label="Settings sections" className="flex flex-col gap-2">
          {sections.map((section) => (
            <Link
              key={section.to}
              to={section.to}
              className="focus-ring rounded-9 px-12 py-9 text-14 no-underline transition-colors duration-200"
              activeProps={{
                "aria-current": "page",
                className: "forced-current bg-bg-selected text-text-primary",
              }}
              inactiveProps={{
                className:
                  "text-text-muted hover:bg-bg-hover hover:text-text-primary",
              }}
            >
              {section.label}
            </Link>
          ))}
        </nav>
        <div className="flex max-w-settings min-w-0 flex-col gap-14">
          <Outlet />
        </div>
      </div>
    </>
  );
}
