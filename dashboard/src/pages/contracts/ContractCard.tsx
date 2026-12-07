import type { App } from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import {
  comparisonQuery,
  manifestQuery,
  manifestsQuery,
  rulesQuery,
  ruleStatesQuery,
} from "../../api/queries.js";
import { ago, plural } from "../../features/apps/format.js";
import type { Announce } from "../../features/pairing/announce.js";
import { useShownAfterDelay } from "../../ui/LoadStates.js";
import { versionText } from "../../ui/version.js";
import { ChangesSection } from "./ChangesSection.js";
import { ManifestDialog } from "./ManifestDialog.js";
import { PILL } from "./marks.js";
import { RulesSection } from "./RulesSection.js";
import { usesApp } from "./ruleUse.js";
import type { ContractsSearch } from "./search.js";
import { contractStatus, pillText } from "./status.js";
import { Versions } from "./Versions.js";

/**
 * The selected app's contract (Contracts.dc.html, spec §3–§8): its
 * header, versions, changes with the schema diff, and the rules that use
 * it. to is always the current version; from is the URL's, or the version
 * the publish compared with (ADR-0023 §5).
 */
export function ContractCard({
  app,
  search,
  setSearch,
  announce,
  now,
}: {
  app: App;
  search: ContractsSearch;
  setSearch: (patch: Partial<ContractsSearch>) => void;
  announce: Announce;
  now: number;
}) {
  const id = app.app;
  const to = app.current.version;
  const versions = useQuery(manifestsQuery(id));
  const rules = useQuery(rulesQuery);
  const states = useQuery(ruleStatesQuery);
  const stored = versions.data;

  // A from that isn't a stored version other than the current one falls
  // back to the publish's against, and the URL is rewritten (spec §9).
  const asked = search.from;
  const fromValid =
    asked !== undefined &&
    asked !== to &&
    (stored === undefined || stored.some((v) => v.version === asked));
  const from = fromValid ? asked : app.contract?.against;
  const dropFrom = asked !== undefined && stored !== undefined && !fromValid;
  useEffect(() => {
    if (dropFrom) setSearch({ from: undefined });
  }, [dropFrom, setSearch]);

  const revision = rules.data?.revision ?? 0;
  const comparison = useQuery({
    ...comparisonQuery(id, from ?? to, to, revision),
    enabled: from !== undefined && !rules.isPending,
  });
  const fromDoc = useQuery({
    ...manifestQuery(id, from ?? to),
    enabled: from !== undefined,
  });
  const toDoc = useQuery(manifestQuery(id, to));

  const using =
    rules.data === undefined
      ? undefined
      : rules.data.rules.filter((r) => usesApp(r, id)).length;

  const opener = useRef<HTMLButtonElement>(null);
  const [manifestOpen, setManifestOpen] = useState(false);
  const heading = useId();

  return (
    <section
      aria-labelledby={heading}
      className="min-w-0 overflow-hidden rounded-16 border border-border-default bg-bg-surface"
    >
      <div className="flex flex-wrap items-start justify-between gap-16 border-b border-border-row px-20 py-18">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-10">
            <h2
              id={heading}
              className="m-0 text-20 font-semibold tracking--20 wrap-anywhere"
            >
              {id}
            </h2>
            <span className="font-mono text-13 text-text-muted wrap-anywhere">
              {versionText(to)}
            </span>
            <span
              className={`rounded-pill border px-10 py-3 text-12 ${PILL[contractStatus(app)]}`}
            >
              {pillText(app)}
            </span>
          </div>
          <PublishedLine
            app={app}
            now={now}
            using={rules.isError || states.isError ? undefined : using}
          />
        </div>
        <button
          ref={opener}
          type="button"
          onClick={() => {
            setManifestOpen(true);
          }}
          className="focus-ring btn-lift rounded-4 py-8 text-13 text-accent-fg hover:text-accent-hover"
        >
          Open manifest →
        </button>
      </div>
      <Versions
        app={app}
        versions={versions}
        from={from}
        now={now}
        onPick={(v) => {
          setSearch({ from: v === app.contract?.against ? undefined : v });
        }}
      />
      <ChangesSection
        first={app.contract === undefined && from === undefined}
        from={from}
        to={to}
        comparison={comparison}
        fromDoc={fromDoc}
        toDoc={toDoc}
        search={search}
        setSearch={setSearch}
        announce={announce}
      />
      <RulesSection
        app={id}
        current={to}
        rules={rules}
        states={states}
        report={comparison.data?.report}
        announce={announce}
      />
      {manifestOpen && (
        <ManifestDialog
          app={id}
          version={to}
          doc={toDoc}
          announce={announce}
          onClose={() => {
            setManifestOpen(false);
            opener.current?.focus();
          }}
        />
      )}
    </section>
  );
}

/**
 * "Published 18 min ago · checked against 2 rules" (spec §3.1). The time
 * links to the audit entry, which says who published it (ADR-0023 §10).
 */
function PublishedLine({
  app,
  now,
  using,
}: {
  app: App;
  now: number;
  /** Active rules that use the app; undefined while unknown. */
  using: number | undefined;
}) {
  const at = Date.parse(app.current.publishedAt);
  const rulesText =
    using === undefined
      ? undefined
      : using === 0
        ? "no rules use it yet"
        : app.contract === undefined
          ? `used by ${plural(using, "rule")}`
          : `checked against ${plural(using, "rule")}`;
  return (
    <p className="m-0 mt-6 text-12-5 text-text-subtle">
      <Link
        to="/audit"
        search={{ app: app.app, kind: "contract" }}
        title={fullTime(at)}
        className="focus-ring rounded-2 text-text-subtle underline decoration-border-hover underline-offset-3 hover:text-text-primary"
      >
        Published {ago(now - at)}
      </Link>
      {rulesText !== undefined && ` · ${rulesText}`}
    </p>
  );
}

const FULL = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "Dec 7, 2026, 11:03" (spec §3.1). */
export function fullTime(ms: number): string {
  return FULL.format(ms);
}

/**
 * The card while the apps load (spec §9): a title bar, 4 dots on the
 * track, 2 tab bars and 8 lines in each column, after 300 ms.
 */
export function CardSkeleton() {
  const shown = useShownAfterDelay();
  if (!shown) return <div />;
  const bar = "block rounded-4 bg-bg-control";
  return (
    <section
      aria-busy="true"
      aria-label="Contract"
      className="overflow-hidden rounded-16 border border-border-default bg-bg-surface"
    >
      <div
        aria-hidden="true"
        className="border-b border-border-row px-20 py-18"
      >
        <span className={`${bar} h-20 w-skeleton-short`} />
        <span className={`${bar} mt-8 h-10 w-skeleton-long`} />
      </div>
      <div aria-hidden="true" className="flex justify-between px-20 py-18">
        {Array.from({ length: 4 }, (_, i) => (
          <span
            key={i}
            className="size-version-dot rounded-circle bg-bg-control"
          />
        ))}
      </div>
      <div
        aria-hidden="true"
        className="flex gap-12 border-b border-border-row px-20 py-12"
      >
        <span className={`${bar} h-12 w-skeleton-short`} />
        <span className={`${bar} h-12 w-skeleton-short`} />
      </div>
      <div aria-hidden="true" className="grid grid-cols-2">
        {[0, 1].map((c) => (
          <div key={c} className="flex flex-col gap-10 px-16 py-12">
            {Array.from({ length: 8 }, (_, i) => (
              <span key={i} className={`${bar} h-10`} />
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
