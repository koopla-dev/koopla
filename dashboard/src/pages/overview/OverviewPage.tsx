import { useNavigate, useSearch } from "@tanstack/react-router";
import { useId, useState } from "react";
import { ApiError } from "../../api/errors.js";
import { clusters, groupApps, groupKey } from "../../features/apps/groups.js";
import { plural } from "../../features/apps/format.js";
import { useAppsView, type AppView } from "../../features/apps/view.js";
import { PairingPanel } from "../../features/pairing/PairingPanel.js";
import { useHubName } from "../../live/live.js";
import { LoadError, LoadingRows } from "../../ui/LoadStates.js";
import { PageHeader } from "../../ui/PageHeader.js";
import { SearchButton } from "../../ui/SearchButton.js";
import { AppPanel, whyFirst, type Why } from "./AppPanel.js";
import { Clusters, GroupPanel, NeedsAttention } from "./Clusters.js";
import { HubPill } from "./HubPill.js";
import { StatCards } from "./StatCards.js";
import { Wiring } from "./Wiring.js";

/**
 * From 9 registered apps, offline ones included, Overview groups them
 * (spec §2b): 8 is the most chips the canvas lays out.
 */
export const GROUPED_FROM = 9;

/** Overview (Dashboard.dc.html and OverviewScale.dc.html, spec §2). */
export function OverviewPage() {
  const hub = useHubName();
  const { apps, views, traffic, now } = useAppsView();
  const large = views !== undefined && views.length >= GROUPED_FROM;
  const grouping = large ? groupApps(views) : undefined;

  const subtitle =
    grouping && views
      ? `${plural(views.length, "app")} in ${plural(grouping.groups.length, grouping.by === "group" ? "group" : "kind")}, live.`
      : `Everything connected to ${hub}, live.`;

  let body;
  if (views === undefined) {
    body = apps.isError ? (
      <LoadError
        title="Couldn't load apps."
        detail={problemTitle(apps.error)}
        onRetry={() => void apps.refetch()}
      />
    ) : (
      <LoadingRows label="Loading apps" />
    );
  } else if (views.length === 0) {
    body = <NoApps />;
  } else if (grouping) {
    body = (
      <LargeOverview
        views={views}
        grouping={grouping}
        hub={hub}
        callsPerMinute={traffic?.hub.callsPerMinute}
        now={now}
      />
    );
  } else {
    body = <SmallOverview views={views} hub={hub} now={now} />;
  }

  return (
    <>
      <PageHeader
        title="Overview"
        subtitle={subtitle}
        actions={
          <>
            <SearchButton />
            <HubPill />
          </>
        }
      />
      {views !== undefined && views.length > 0 && (
        <StatCards views={views} traffic={traffic} large={large} />
      )}
      {body}
    </>
  );
}

function problemTitle(error: Error): string {
  return error instanceof ApiError
    ? (error.problem?.title ?? error.message)
    : error.message;
}

/** 0 apps (spec §2c): one card with the pairing panel. */
function NoApps() {
  return (
    <section className="flex flex-col gap-16 rounded-16 bg-bg-surface p-22">
      <div>
        <h2 className="m-0 text-15 font-semibold">No apps yet</h2>
        <p className="m-0 mt-6 text-13 text-text-muted">
          Pair your first app: create a code, then run{" "}
          <code className="font-mono">koopla pair</code> in the app&apos;s
          folder.
        </p>
      </div>
      <PairingPanel />
    </section>
  );
}

/**
 * The app the panel shows: the one in ?app=, or the first by the ranking.
 * Live updates never move it; the automatic pick is made again only on load,
 * or when its app disappears (spec §2a).
 */
function usePick(
  views: readonly AppView[],
): { view: AppView; why: Why; pick: (id: string) => void } | undefined {
  const { app } = useSearch({ from: "/" });
  const navigate = useNavigate({ from: "/" });
  const first = views[0];
  const [auto, setAuto] = useState(first?.id);
  const autoView = views.find((v) => v.id === auto);
  if (autoView === undefined && first !== undefined && auto !== first.id) {
    setAuto(first.id);
  }
  const picked =
    app === undefined ? undefined : views.find((v) => v.id === app);
  const shown = autoView ?? first;
  const pick = (id: string) => {
    void navigate({ search: (s) => ({ ...s, app: id }), replace: true });
  };
  if (picked) return { view: picked, why: "picked", pick };
  return shown && { view: shown, why: whyFirst(shown), pick };
}

function SmallOverview({
  views,
  hub,
  now,
}: {
  views: readonly AppView[];
  hub: string;
  now: number;
}) {
  const chosen = usePick(views);
  const panelId = useId();
  if (chosen === undefined) return null;
  const { view, why, pick } = chosen;
  return (
    <div className="grid grid-cols-1 gap-14 wide:grid-cols-overview">
      <section
        aria-labelledby="live-wiring"
        className="min-w-0 overflow-hidden rounded-16 border border-border-default bg-bg-surface"
      >
        <div className="flex flex-wrap items-center justify-between gap-12 px-18 py-16">
          <h2 id="live-wiring" className="m-0 text-15 font-semibold">
            Live wiring
          </h2>
          <Legend />
        </div>
        <div className="px-18 pb-18">
          <Wiring
            views={views}
            selected={view.id}
            onSelect={pick}
            hub={hub}
            now={now}
          />
        </div>
      </section>
      <AppPanel view={view} why={why} now={now} id={panelId} />
    </div>
  );
}

/** The legend reads the same shapes the wiring draws (spec §2a). */
function Legend({ square = false }: { square?: boolean }) {
  const shape = square ? "rounded-2" : "rounded-circle";
  return (
    <ul className="m-0 flex list-none flex-wrap gap-14 p-0 text-12 text-text-muted">
      <li className="flex items-center gap-6">
        <span aria-hidden="true" className={`size-dot bg-accent-fg ${shape}`} />
        {square ? "online" : "flowing"}
      </li>
      <li className="flex items-center gap-6">
        <span
          aria-hidden="true"
          className={`size-dot bg-status-danger ${shape}`}
        />
        calls failing
      </li>
      <li className="flex items-center gap-6">
        <span
          aria-hidden="true"
          className={`box-border size-dot mark-hollow ${shape}`}
        />
        offline
      </li>
    </ul>
  );
}

function LargeOverview({
  views,
  grouping,
  hub,
  callsPerMinute,
  now,
}: {
  views: readonly AppView[];
  grouping: ReturnType<typeof groupApps>;
  hub: string;
  callsPerMinute: number | undefined;
  now: number;
}) {
  const list = clusters(grouping.groups);
  const { group } = useSearch({ from: "/" });
  const navigate = useNavigate({ from: "/" });
  const panelId = useId();
  // The cluster with the most attention, then the largest (spec §2b).
  const fallback = [...list].sort(
    (a, b) =>
      b.failing + b.offline - (a.failing + a.offline) ||
      b.apps.length - a.apps.length,
  )[0];
  const selected = list.find((c) => c.key === group) ?? fallback;
  if (selected === undefined) return null;
  return (
    <>
      <div className="grid grid-cols-1 gap-14 wide:grid-cols-overview">
        <section
          aria-labelledby="live-wiring"
          className="min-w-0 overflow-hidden rounded-16 border border-border-default bg-bg-surface"
        >
          <div className="flex flex-wrap items-center justify-between gap-12 px-18 py-16">
            <div>
              <h2 id="live-wiring" className="m-0 text-15 font-semibold">
                Live wiring
              </h2>
              <p className="m-0 mt-4 text-12-5 text-text-subtle">
                One dot per app. Click a{" "}
                {grouping.by === "group" ? "group" : "kind"} to see its apps.
              </p>
            </div>
            <Legend square />
          </div>
          <div className="px-18 pb-18">
            <Clusters
              clusters={list}
              selected={selected.key}
              onSelect={(key) => {
                void navigate({
                  search: (s) => ({ ...s, group: key }),
                  replace: true,
                });
              }}
              hub={hub}
              callsPerMinute={callsPerMinute}
              panelId={panelId}
            />
          </div>
        </section>
        <GroupPanel cluster={selected} by={grouping.by} id={panelId} />
      </div>
      <NeedsAttention
        views={views}
        groupOf={(v) => groupKey(v, grouping.by)}
        now={now}
      />
    </>
  );
}
