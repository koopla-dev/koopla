import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { ApiError } from "../../api/errors.js";
import { count, perMinute } from "../../features/apps/format.js";
import { groupApps } from "../../features/apps/groups.js";
import { useAppsView, type AppView } from "../../features/apps/view.js";
import { NoApps } from "../../features/pairing/NoApps.js";
import { PairingPanel } from "../../features/pairing/PairingPanel.js";
import { RoleNote } from "../../features/roles/RoleNote.js";
import { useCan } from "../../features/roles/useYou.js";
import { LoadError, LoadingRows } from "../../ui/LoadStates.js";
import { AppList } from "./AppList.js";
import { AppsTable } from "./AppsTable.js";
import { filterApps, hasStatus } from "./filter.js";
import { FocusView } from "./FocusView.js";
import { RuleLanes, type RulesError } from "./RuleLanes.js";
import {
  appsSearch,
  type AppsSearch,
  type AppsStatus,
  type SearchPatch,
} from "./search.js";

/** The Group select and headers show from this many apps (spec §3). */
const GROUPED_FROM = 9;

const VIEWS = [
  { view: "focus", label: "Focus" },
  { view: "lanes", label: "Rule lanes" },
  { view: "table", label: "Table" },
] as const;

type View = (typeof VIEWS)[number]["view"];

/** The URL's view: Focus is the default, so it leaves view out. */
const viewParam = (v: View): AppsSearch["view"] =>
  v === "focus" ? undefined : v;

/**
 * Apps (DashboardScale.dc.html, AppsRules.dc.html and AppsTable.dc.html,
 * spec §3): the filter, the list, and Focus, Rule lanes or Table.
 */
export function AppsPage() {
  const { id } = useParams({ strict: false });
  const search: AppsSearch = useSearch({ strict: false });
  const navigate = useNavigate();
  const { apps, views, traffic, ruleSet, rules, ruleStates } = useAppsView();
  const inputRef = useRef<HTMLInputElement>(null);
  const pairButton = useRef<HTMLButtonElement>(null);
  const pairHeading = useRef<HTMLHeadingElement>(null);
  const pairId = useId();
  const tabsId = useId();
  // Pairing is for editors and owners (settings spec §6.2).
  const mayPair = useCan()("editor");
  const view: View = search.view ?? "focus";

  const setSearch = (patch: SearchPatch, replace: boolean) => {
    void navigate({
      to: id === undefined ? "/apps" : "/apps/$id",
      ...(id !== undefined && { params: { id } }),
      // Other pages share parameter names, so the current search is read
      // again as the Apps page's own (BORG-405).
      search: (s) => strip({ ...appsSearch(s), ...patch }),
      replace,
    });
  };
  const rulesError: RulesError | undefined = ruleSet.isError
    ? {
        detail: problemTitle(ruleSet.error),
        retry: () => void ruleSet.refetch(),
      }
    : undefined;
  const clear = () => {
    setSearch({ q: undefined, group: undefined, status: undefined }, true);
    inputRef.current?.focus();
  };

  // Opening the panel moves focus to its heading; closing returns it.
  const pairOpen = search.pair === true;
  const wasOpen = useRef(pairOpen);
  useEffect(() => {
    if (pairOpen && !wasOpen.current) pairHeading.current?.focus();
    if (!pairOpen && wasOpen.current) pairButton.current?.focus();
    wasOpen.current = pairOpen;
  }, [pairOpen]);

  const grouping = views && groupApps(views);
  const grouped =
    views !== undefined &&
    grouping !== undefined &&
    views.length >= GROUPED_FROM &&
    grouping.groups.length >= 2;
  const shown =
    views && grouping ? filterApps(views, search, grouping.by) : undefined;
  const selected = id ?? (view === "focus" ? shown?.[0]?.id : undefined);
  const focused = views?.find((v) => v.id === selected);

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = VIEWS.findIndex((v) => v.view === view);
    const next = {
      ArrowRight: (i + 1) % VIEWS.length,
      ArrowLeft: (i - 1 + VIEWS.length) % VIEWS.length,
      Home: 0,
      End: VIEWS.length - 1,
    }[e.key];
    const target = next === undefined ? undefined : VIEWS[next];
    if (target === undefined) return;
    e.preventDefault();
    setSearch({ view: viewParam(target.view) }, false);
    document.getElementById(`${tabsId}-${target.view}`)?.focus();
  };

  let content: ReactNode;
  if (views === undefined || shown === undefined || grouping === undefined) {
    content = apps.isError ? (
      <LoadError
        title="Couldn't load apps."
        detail={problemTitle(apps.error)}
        onRetry={() => void apps.refetch()}
      />
    ) : (
      <LoadingRows label="Loading apps" />
    );
  } else if (views.length === 0) {
    // The pairing card is already open: no filters, views or "Pair an app".
    content = <NoApps />;
  } else if (views.length > 0) {
    content = (
      <div className="grid grid-cols-1 gap-14 wide:grid-cols-apps">
        <AppList
          all={views}
          shown={shown}
          grouping={grouping}
          grouped={grouped}
          selected={selected}
          search={search}
          onSearch={setSearch}
          onClear={clear}
          inputRef={inputRef}
        />
        <section
          aria-label={VIEW_REGION[view]}
          // Rule lanes' only controls are its rule ids, so the region itself
          // takes focus to scroll by keyboard (WCAG 2.1.1).
          tabIndex={view === "lanes" ? 0 : undefined}
          className="focus-ring min-w-0 overflow-y-auto rounded-16 border border-border-default bg-bg-surface wide:h-apps-pane"
        >
          {view === "table" ? (
            <AppsTable
              shown={shown}
              total={views.length}
              showGroup={grouping.by === "group"}
              onClear={clear}
              id={`${tabsId}-panel`}
              labelledBy={`${tabsId}-table`}
            />
          ) : view === "lanes" ? (
            <RuleLanes
              rules={rules}
              states={ruleStates}
              error={rulesError}
              shown={shown}
              filtered={shown.length !== views.length}
              onClear={clear}
              id={`${tabsId}-panel`}
              labelledBy={`${tabsId}-lanes`}
            />
          ) : (
            <FocusView
              view={focused}
              views={views}
              rules={{ rules, error: rulesError }}
              missing={id}
              id={`${tabsId}-panel`}
              labelledBy={`${tabsId}-focus`}
            />
          )}
        </section>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-16">
        <div>
          <h1
            tabIndex={-1}
            className="m-0 text-24 font-semibold tracking--25 outline-none"
          >
            Apps
          </h1>
          {views?.length === 0 && (
            <p className="m-0 mt-4 text-13 text-text-muted">0 apps</p>
          )}
          {views !== undefined && views.length > 0 && (
            <Figures
              views={views}
              status={search.status}
              callsPerMinute={traffic?.hub.callsPerMinute}
              onStatus={(status) => {
                setSearch({ status }, false);
              }}
            />
          )}
          <RoleNote />
        </div>
        {views?.length !== 0 && (
          <div className="flex flex-wrap items-center gap-10">
            {mayPair && (
              <button
                ref={pairButton}
                type="button"
                aria-expanded={pairOpen}
                aria-controls={pairId}
                onClick={() => {
                  setSearch({ pair: pairOpen ? undefined : true }, false);
                }}
                className="focus-ring flex h-field items-center rounded-10 border border-border-control px-14 text-13 text-text-secondary hover:border-border-hover hover:text-text-primary"
              >
                Pair an app
              </button>
            )}
            <div
              role="tablist"
              aria-label="View"
              className="flex gap-2 rounded-11 border border-border-default bg-bg-surface p-4"
            >
              {VIEWS.map((v) => {
                const on = v.view === view;
                return (
                  <button
                    key={v.view}
                    id={`${tabsId}-${v.view}`}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    aria-controls={`${tabsId}-panel`}
                    tabIndex={on ? 0 : -1}
                    onKeyDown={onTabKey}
                    onClick={() => {
                      setSearch({ view: viewParam(v.view) }, false);
                    }}
                    className={`focus-ring rounded-8 px-14 py-8 text-13 transition-colors duration-200 ${on ? "bg-accent-default text-text-on-accent" : "text-text-muted hover:text-text-primary"}`}
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
      {pairOpen && views?.length !== 0 && (
        <PairingPanel
          id={pairId}
          headingRef={pairHeading}
          onClose={() => {
            setSearch({ pair: undefined }, false);
          }}
        />
      )}
      {content}
    </>
  );
}

function problemTitle(error: Error): string {
  return error instanceof ApiError
    ? (error.problem?.title ?? error.message)
    : error.message;
}

/** Each view's region, named as its heading. */
const VIEW_REGION: Record<View, string> = {
  focus: "Focus",
  lanes: "Rule lanes",
  table: "All apps",
};

/** Leaves out empty members, so the URL holds only what is set. */
function strip(s: SearchPatch): AppsSearch {
  return Object.fromEntries(
    Object.entries(s).filter(([, v]) => v !== undefined),
  );
}

/**
 * The subtitle's figures, which filter the list (spec §3, a deviation).
 * Pressed adds a tint; the padding is always there, so nothing shifts.
 */
function Figures({
  views,
  status,
  callsPerMinute,
  onStatus,
}: {
  views: readonly AppView[];
  status: AppsStatus | undefined;
  callsPerMinute: number | undefined;
  onStatus: (status: AppsStatus | undefined) => void;
}) {
  const n = (s: AppsStatus) => views.filter((v) => hasStatus(v, s)).length;
  const failing = n("failing");
  const button = (
    pressed: boolean,
    value: AppsStatus | undefined,
    number: number,
    tone: string,
    words: string,
  ) => (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={() => {
        onStatus(value);
      }}
      className={`focus-ring rounded-6 px-6 py-2 text-13 text-text-muted hover:underline ${pressed ? "bg-bg-selected" : ""}`}
    >
      <span className={tone}>{count(number)}</span> {words}
    </button>
  );
  return (
    <p className="m-0 mt-4 -ml-6 flex flex-wrap items-center gap-2 text-13 text-text-muted">
      {button(
        status === undefined,
        undefined,
        views.length,
        "text-text-primary",
        views.length === 1 ? "app" : "apps",
      )}
      {button(
        status === "online",
        "online",
        n("online"),
        "text-accent-fg",
        "online",
      )}
      {button(
        status === "offline",
        "offline",
        n("offline"),
        "text-text-primary",
        "offline",
      )}
      {failing > 0 &&
        button(
          status === "failing",
          "failing",
          failing,
          "text-status-danger",
          "failing",
        )}
      {status === "problems" &&
        button(
          true,
          "problems",
          n("problems"),
          "text-status-danger",
          "need attention",
        )}
      {callsPerMinute !== undefined && (
        <span className="px-6 py-2">
          <span className="text-text-primary">{perMinute(callsPerMinute)}</span>{" "}
          calls/min
        </span>
      )}
    </p>
  );
}
