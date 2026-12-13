import type { App } from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { problemTitle } from "../../api/errors.js";
import { appsQuery } from "../../api/queries.js";
import { count } from "../../features/apps/format.js";
import { LiveRegion, useAnnouncer } from "../../features/pairing/announce.js";
import { NoApps } from "../../features/pairing/NoApps.js";
import { RoleNote } from "../../features/roles/RoleNote.js";
import { useClock } from "../../ui/clock.js";
import { LoadError, useShownAfterDelay } from "../../ui/LoadStates.js";
import { AppList } from "./AppList.js";
import { CardSkeleton, ContractCard } from "./ContractCard.js";
import type { ContractsSearch } from "./search.js";
import { compareContracts, headerCounts } from "./status.js";

/** A change to the URL's search: undefined clears a member. */
export type SearchPatch = Partial<ContractsSearch>;

/**
 * Contracts (Contracts.dc.html, BORG-413 spec, ADR-0023): every app's
 * contract, problems first, and the selected app's versions, changes,
 * schema diff and the rules that use it.
 */
export function ContractsPage() {
  const params: { app?: string } = useParams({ strict: false });
  const search: ContractsSearch = useSearch({ strict: false });
  const navigate = useNavigate();
  const apps = useQuery(appsQuery);
  const now = useClock(60_000);
  const [message, announce] = useAnnouncer();

  const list = useMemo(
    () => (apps.data ? [...apps.data].sort(compareContracts) : undefined),
    [apps.data],
  );
  const named = params.app;
  const app: App | undefined =
    named === undefined ? list?.[0] : list?.find((a) => a.app === named);

  const select = useCallback(
    (id: string) => {
      void navigate({
        to: "/contracts/$app",
        params: { app: id },
        search: {},
        replace: true,
      });
    },
    [navigate],
  );
  const setSearch = useCallback(
    (patch: SearchPatch) => {
      if (app === undefined) return;
      void navigate({
        to: "/contracts/$app",
        params: { app: app.app },
        search: (s: ContractsSearch) => clean({ ...s, ...patch }),
        replace: true,
      });
    },
    [navigate, app],
  );

  // A publish while open says so (spec §9).
  const [seen, setSeen] = useState<{ app: string; version: string }>();
  if (app && (seen?.app !== app.app || seen.version !== app.current.version)) {
    if (seen?.app === app.app)
      announce(`${app.app} v${app.current.version} was published.`);
    setSeen({ app: app.app, version: app.current.version });
  }

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-16">
        <div>
          <h1
            tabIndex={-1}
            className="m-0 text-24 font-semibold tracking--25 outline-none"
          >
            Contracts
          </h1>
          <Counts apps={list} />
          <RoleNote />
        </div>
      </div>
      {apps.isError && list === undefined ? (
        <LoadError
          title="Couldn't load contracts."
          detail={problemTitle(apps.error)}
          onRetry={() => void apps.refetch()}
        />
      ) : list?.length === 0 ? (
        <NoApps />
      ) : (
        <div className="grid grid-cols-1 items-start gap-14 wide:grid-cols-contracts">
          {list === undefined ? (
            <ListSkeleton />
          ) : (
            <AppList
              apps={list}
              selected={app?.app}
              now={now}
              onSelect={select}
            />
          )}
          {list === undefined ? (
            <CardSkeleton />
          ) : app === undefined ? (
            <NotFound name={named ?? ""} first={list[0]?.app} />
          ) : (
            <ContractCard
              key={app.app}
              app={app}
              search={search}
              setSearch={setSearch}
              announce={announce}
              now={now}
            />
          )}
        </div>
      )}
      <LiveRegion message={message} />
    </>
  );
}

/** Leaves out the members a patch cleared, so the URL stays short. */
function clean(search: SearchPatch): ContractsSearch {
  return Object.fromEntries(
    Object.entries(search).filter(([, v]) => v !== undefined),
  );
}

/**
 * "56 apps · 55 passing · 1 breaking · checked on every deploy" (spec §1).
 * Empty while the apps load.
 */
function Counts({ apps }: { apps: readonly App[] | undefined }) {
  const c = apps && headerCounts(apps);
  const breakingTone =
    c === undefined || c.breaking === 0
      ? "text-text-primary"
      : c.paused > 0
        ? "text-status-danger"
        : "text-status-warning";
  return (
    <p className="m-0 mt-6 flex min-h-16 flex-wrap gap-14 text-13 text-text-muted">
      {c && (
        <>
          <span>
            <span className="text-text-primary">{count(c.apps)}</span>{" "}
            {c.apps === 1 ? "app" : "apps"}
          </span>
          {c.apps > 0 && (
            <>
              <span>
                <span className="text-accent-fg">{count(c.passing)}</span>{" "}
                passing
              </span>
              <span>
                <span className={breakingTone}>{count(c.breaking)}</span>{" "}
                breaking
              </span>
              <span>checked on every deploy</span>
            </>
          )}
        </>
      )}
    </p>
  );
}

/** "No app called old-crm" (spec §9). */
function NotFound({
  name,
  first,
}: {
  name: string;
  first: string | undefined;
}) {
  return (
    <section className="flex flex-col items-start gap-8 rounded-16 border border-border-default bg-bg-surface px-20 py-18">
      <h2 className="m-0 text-20 font-semibold tracking--20 wrap-anywhere">
        No app called {name}
      </h2>
      <p className="m-0 text-13 text-text-muted">
        It may have been removed, or the link has a typo.
      </p>
      {first !== undefined && (
        <Link
          to="/contracts/$app"
          params={{ app: first }}
          className="focus-ring rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover"
        >
          Show {first} →
        </Link>
      )}
    </section>
  );
}

/** 6 skeleton rows after 300 ms (spec §9). */
function ListSkeleton() {
  const shown = useShownAfterDelay();
  if (!shown) return <div />;
  return (
    <section
      aria-busy="true"
      aria-label="Apps"
      className="overflow-hidden rounded-16 border border-border-default bg-bg-surface"
    >
      <p className="m-0 border-b border-border-row px-14 py-12 text-12 text-text-subtle">
        Problems first, then most recently changed
      </p>
      {Array.from({ length: 6 }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className="flex items-center gap-12 border-b border-border-divider px-14 py-11"
        >
          <span className="size-contract-mark rounded-4 bg-bg-control" />
          <span className="flex flex-1 flex-col gap-6">
            <span className="block h-10 w-skeleton-long rounded-4 bg-bg-control" />
            <span className="block h-8 w-skeleton-long rounded-4 bg-bg-control" />
          </span>
        </div>
      ))}
    </section>
  );
}
