import type { RuleSet } from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import { useBlocker, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  appsQuery,
  ruleDraftsQuery,
  rulesQuery,
  ruleStatesQuery,
  trafficQuery,
} from "../../api/queries.js";
import { LiveRegion, useAnnouncer } from "../../features/pairing/announce.js";
import { RoleNote } from "../../features/roles/RoleNote.js";
import { useEditingClosed } from "../../features/roles/useRoleChange.js";
import { useCan } from "../../features/roles/useYou.js";
import { statesById } from "../../features/rules/status.js";
import { useClock } from "../../ui/clock.js";
import { ago, count } from "../../ui/format.js";
import { useFillHeight } from "../../ui/useFillHeight.js";
import { DeployPanel } from "./DeployPanel.js";
import { Detail, type DetailProps, type Selection } from "./Detail.js";
import { DiscardDialog } from "./DiscardDialog.js";
import type { Version } from "./DraftBar.js";
import { isDirty, NEW, startEdit, startNew, type EditState } from "./edit.js";
import {
  countsOf,
  itemsOf,
  passesFilter,
  passesSearch,
  type Counts,
  type RuleItem,
} from "./model.js";
import { ACCENT, reason, RetryButton, SMALL } from "./parts.js";
import { footerText, RuleList, Toolbar } from "./RuleList.js";
import type { RuleFilter, RulesSearch } from "./search.js";

/** The detail waits this long after a key moves the selection (spec §12). */
const KEY_DELAY_MS = 150;

/** The docs the empty page links to (spec §11). */
const DOCS_URL = "https://koopla.dev/docs";

/** A change to the URL: undefined clears a member. */
type SearchPatch = { [K in keyof RulesSearch]?: RulesSearch[K] | undefined };

/** Leaves out the members a patch cleared, so the URL stays short. */
function clean(search: SearchPatch): RulesSearch {
  return Object.fromEntries(
    Object.entries(search).filter(([, v]) => v !== undefined),
  );
}

/**
 * Rules (Rules.dc.html, design/specs/dashboard-rules.md, ADR-0026): the
 * header's numbers, the list of every rule and draft, and the selected
 * rule's detail, where it is edited as a draft.
 */
export function RulesPage() {
  const search = useSearch({ from: "/rules" });
  const navigate = useNavigate({ from: "/rules" });
  // Set while the page itself navigates away from an edit it ended.
  const bypass = useRef(false);
  const setSearch = (patch: SearchPatch, skipBlock = false) => {
    if (skipBlock) bypass.current = true;
    void navigate({
      search: (s) => clean({ ...s, ...patch }),
      replace: true,
    }).finally(() => {
      bypass.current = false;
    });
  };

  const rules = useQuery(rulesQuery);
  const states = useQuery(ruleStatesQuery);
  const traffic = useQuery(trafficQuery);
  const drafts = useQuery(ruleDraftsQuery);
  const apps = useQuery(appsQuery);
  const now = useClock(60_000);
  const [message, announce] = useAnnouncer();
  // Changing rules is for editors and owners (settings spec §6.2). A person
  // demoted mid-edit loses the edit, and the live region says so (§6.5).
  const mayEdit = useCan()("editor");
  useEditingClosed(announce);

  const items = useMemo(
    () =>
      rules.data === undefined
        ? []
        : itemsOf({
            rules: rules.data.rules,
            states: statesById(states.data),
            traffic: traffic.data,
            drafts: drafts.data,
          }),
    [rules.data, states.data, traffic.data, drafts.data],
  );
  const counts = countsOf(items);

  // A rule seen on this page and then gone was removed in git (§11).
  const [seen] = useState(() => new Set<string>());
  for (const r of rules.data?.rules ?? []) seen.add(r.rule);

  // Edit mode (§6). It ends when the selection changes.
  const [edit, setEdit] = useState<EditState | undefined>(() =>
    search.new === 1 && mayEdit ? startNew() : undefined,
  );
  const selKey = search.new === 1 ? NEW : search.rule;
  if (edit !== undefined && (!mayEdit || edit.key !== selKey))
    setEdit(undefined);
  else if (edit === undefined && mayEdit && search.new === 1)
    setEdit(startNew());
  const dirty = edit !== undefined && isDirty(edit);
  const [focus, setFocus] = useState<DetailProps["focus"]>(
    search.new === 1 ? { target: "id", n: 0 } : undefined,
  );
  const focusOn = (target: NonNullable<DetailProps["focus"]>["target"]) => {
    setFocus((f) => ({ target, n: (f?.n ?? 0) + 1 }));
  };

  // The list: filtered, with the selected row kept while it's selected,
  // until the filter or search changes (§3.2).
  const passes = (i: RuleItem) =>
    passesFilter(i, search.filter) && passesSearch(i, search.q);
  const filterKey = JSON.stringify([search.filter, search.q]);
  const selected = items.find((i) => i.id === search.rule);
  const [kept, setKept] = useState<{ key: string; id: string }>();
  if (
    selected !== undefined &&
    passes(selected) &&
    (kept?.key !== filterKey || kept.id !== selected.id)
  )
    setKept({ key: filterKey, id: selected.id });
  const visible = items.filter(
    (i) =>
      passes(i) ||
      (i.id === search.rule && kept?.key === filterKey && kept.id === i.id),
  );
  const filtered = search.filter !== undefined || search.q !== undefined;

  // After a filter or search change, say how many rules show (§3.3).
  const [said, setSaid] = useState({ key: filterKey, text: "" });
  if (rules.data !== undefined && said.key !== filterKey)
    setSaid({
      key: filterKey,
      text: footerText(visible.length, items.length, filtered),
    });

  // The detail follows the keyboard 150 ms late, a click at once (§12).
  const [keyedId, setKeyedId] = useState<string | undefined>(undefined);
  const keyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(keyTimer.current);
    },
    [],
  );
  const [keyed, setKeyed] = useState(false);
  const detailId = keyed ? keyedId : search.rule;
  const select = (id: string, viaKeys: boolean) => {
    clearTimeout(keyTimer.current);
    if (viaKeys) {
      if (!keyed) setKeyedId(detailId);
      setKeyed(true);
      keyTimer.current = setTimeout(() => {
        setKeyedId(id);
        setKeyed(false);
      }, KEY_DELAY_MS);
    } else setKeyed(false);
    if (id !== search.rule)
      setSearch({ rule: id, new: undefined, version: undefined });
  };

  // Leaving an edit with changes asks first (§6.6); the tab closing too.
  const latest = useRef({ dirty, items, key: edit?.key });
  useEffect(() => {
    latest.current = { dirty, items, key: edit?.key };
  });
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => {
      const now = latest.current;
      if (!now.dirty || bypass.current) return false;
      if (next.pathname !== current.pathname) return true;
      const c = current.search as RulesSearch;
      const n = next.search as RulesSearch;
      if (c.rule !== n.rule || c.new !== n.new) return true;
      if (c.filter === n.filter && c.q === n.q) return false;
      // A filter or search the edited rule wouldn't pass leaves it (§6.6).
      const it = now.items.find((i) => i.id === now.key);
      return (
        it !== undefined &&
        !(passesFilter(it, n.filter) && passesSearch(it, n.q))
      );
    },
    enableBeforeUnload: () => latest.current.dirty,
    withResolver: true,
  });
  const [asking, setAsking] = useState(false);
  // An edit that ended (a demotion) leaves nothing to keep or discard: a
  // navigation it had held up goes ahead.
  const nothingToLose = edit === undefined;
  useEffect(() => {
    if (nothingToLose && blocker.status === "blocked") blocker.proceed();
  }, [nothingToLose, blocker]);

  const endEdit = () => {
    if (edit?.key === NEW) setSearch({ new: undefined }, true);
    else {
      setEdit(undefined);
      focusOn("edit");
    }
  };

  let selection: Selection = { kind: "none" };
  if (search.new === 1 && edit !== undefined) selection = { kind: "new" };
  else if (detailId !== undefined) {
    const item = items.find((i) => i.id === detailId);
    if (item !== undefined) selection = { kind: "rule", item };
    else if (rules.data !== undefined && drafts.data !== undefined)
      selection = {
        kind: "unknown",
        id: detailId,
        removed: seen.has(detailId),
      };
  }

  const { ref: paneRef, style: paneStyle } = useFillHeight();
  const version: Version = search.version === "draft" ? "draft" : "deployed";
  const draftList = useMemo(
    () =>
      [...(drafts.data ?? [])].sort((a, b) =>
        b.savedAt.localeCompare(a.savedAt),
      ),
    [drafts.data],
  );
  const newRule = () => {
    setSearch({
      new: 1,
      rule: undefined,
      version: undefined,
      tab: undefined,
    });
    focusOn("id");
  };
  const clearFilters = () => {
    setSearch({ q: undefined, filter: undefined });
  };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-16">
        <div>
          <h1
            tabIndex={-1}
            className="m-0 text-24 font-semibold tracking--25 outline-none"
          >
            Rules
          </h1>
          <StatsLine set={rules.data} counts={counts} now={now} />
          <RoleNote />
        </div>
        <div className="flex flex-wrap gap-10">
          <DeployPanel
            drafts={drafts.data === undefined ? undefined : draftList}
            appliedAt={rules.data?.appliedAt}
            commit={rules.data?.commit ?? ""}
            now={now}
            announce={announce}
          />
          {mayEdit && (
            <button
              type="button"
              onClick={newRule}
              className={`${ACCENT} h-field px-16 text-14`}
            >
              + New rule
            </button>
          )}
        </div>
      </div>
      <div
        ref={paneRef}
        className="grid grid-cols-1 gap-14 wide:grid-cols-rules"
      >
        <section
          aria-label="Rule list"
          className="flex h-rules-narrow min-h-events-pane flex-col overflow-hidden rounded-16 border border-border-default bg-bg-surface"
          style={paneStyle}
        >
          <Toolbar
            q={search.q}
            filter={search.filter}
            drafts={(drafts.data?.length ?? 0) > 0}
            onSearch={(q) => {
              setSearch({ q });
            }}
            onFilter={(filter: RuleFilter | undefined) => {
              setSearch({ filter });
            }}
          />
          <RuleList
            items={visible}
            selected={search.new === 1 ? undefined : search.rule}
            onSelect={select}
            ordered={!rules.isPending && !traffic.isPending}
            unsaved={
              edit?.key === NEW && search.new === 1
                ? { id: edit.form.id }
                : undefined
            }
            empty={
              <ListState
                loading={rules.isPending}
                error={rules.isError ? rules.error : undefined}
                onRetry={() => void rules.refetch()}
                hubEmpty={items.length === 0}
                filter={search.filter}
                searching={search.q !== undefined}
                onClear={clearFilters}
                onNew={mayEdit ? newRule : undefined}
              />
            }
          />
          {rules.data !== undefined && items.length > 0 && (
            <p className="m-0 border-t border-border-row px-14 py-12 text-12 text-text-subtle">
              {footerText(visible.length, items.length, filtered)}
            </p>
          )}
        </section>
        <Detail
          selection={selection}
          version={version}
          tab={search.tab}
          onTab={(tab) => {
            setSearch({ tab });
          }}
          onVersion={(v) => {
            setSearch({ version: v === "draft" ? "draft" : undefined });
          }}
          edit={edit}
          setEdit={(update) => {
            setEdit(update);
          }}
          onStartEdit={(item, fromDraft, focusId) => {
            setEdit(startEdit(item, fromDraft));
            setSearch({ tab: undefined });
            focusOn(focusId ? "id" : "expr");
          }}
          onCancel={() => {
            if (dirty) setAsking(true);
            else endEdit();
          }}
          onSaved={(rule) => {
            if (search.new !== 1) setEdit(undefined);
            setSearch(
              { rule, version: "draft", new: undefined, tab: undefined },
              true,
            );
            focusOn("draftBar");
          }}
          onDiscarded={(item) => {
            setSearch(
              item.active === undefined
                ? { rule: undefined, version: undefined }
                : { version: undefined },
            );
          }}
          onShowAll={() => {
            setSearch({ rule: undefined, version: undefined, tab: undefined });
          }}
          focus={focus}
          apps={apps.data}
          taken={{
            rules: new Set(rules.data?.rules.map((r) => r.rule)),
            drafts: new Set(drafts.data?.map((d) => d.rule)),
          }}
          statesError={states.isError}
          onRetryStates={() => void states.refetch()}
          now={now}
          announce={announce}
          style={paneStyle}
        />
      </div>
      {edit !== undefined && (blocker.status === "blocked" || asking) && (
        <DiscardDialog
          rule={edit.form.id}
          onKeep={() => {
            setAsking(false);
            if (blocker.status === "blocked") blocker.reset();
          }}
          onDiscard={() => {
            if (blocker.status === "blocked") {
              setEdit(undefined);
              blocker.proceed();
            } else {
              setAsking(false);
              endEdit();
            }
          }}
        />
      )}
      <div role="status" className="sr-only">
        {said.text}
      </div>
      <LiveRegion message={message} />
    </>
  );
}

/**
 * The header's numbers (spec §2): rules from git, the set's commit, and
 * paused, failing, retrying and drafts, each only above 0.
 */
function StatsLine({
  set,
  counts,
  now,
}: {
  set: RuleSet | undefined;
  counts: Counts;
  now: number;
}) {
  if (set === undefined)
    return (
      <p aria-hidden="true" className="m-0 mt-6 text-13 text-text-muted">
        {" "}
      </p>
    );
  const part = (n: number, words: string, tone = "text-text-primary") =>
    n > 0 && (
      <span>
        <span className={tone}>{count(n)}</span> {words}
      </span>
    );
  return (
    <p className="m-0 mt-6 flex flex-wrap gap-14 text-13 text-text-muted">
      <span>
        <span className="text-text-primary">{count(counts.rules)}</span>{" "}
        {counts.rules === 1 ? "rule" : "rules"} from git
      </span>
      {set.commit !== "" && (
        <span
          className="font-mono"
          title={
            set.appliedAt === null
              ? undefined
              : `Deployed ${ago(now - Date.parse(set.appliedAt))} by koopla rules apply`
          }
        >
          {set.commit}
        </span>
      )}
      {part(counts.paused, "paused")}
      {part(counts.failing, "failing", "text-status-danger")}
      {part(counts.retrying, "retrying")}
      {counts.drafts > 0 && (
        <span>
          <span className="text-text-primary">{count(counts.drafts)}</span>{" "}
          {counts.drafts === 1 ? "draft" : "drafts"}
          {counts.stale > 0 && (
            <>
              {" · "}
              <span className="text-status-warning">
                {count(counts.stale)} stale
              </span>
            </>
          )}
        </span>
      )}
    </p>
  );
}

/** What the list shows with no rows (spec §11). */
function ListState({
  loading,
  error,
  onRetry,
  hubEmpty,
  filter,
  searching,
  onClear,
  onNew,
}: {
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  hubEmpty: boolean;
  filter: RuleFilter | undefined;
  searching: boolean;
  onClear: () => void;
  /** Undefined for a viewer: they can't start a rule. */
  onNew: (() => void) | undefined;
}) {
  if (loading) return <Skeleton />;
  if (error !== undefined)
    return (
      <State title="Couldn't load rules.">
        <p className="m-0 text-13 text-text-muted">{reason(error)}</p>
        <RetryButton onClick={onRetry} />
      </State>
    );
  if (hubEmpty)
    return (
      <State title="No rules yet" heading>
        <p className="m-0 text-13 text-text-muted">
          Rules live in git, one file each. Add one to{" "}
          <code className="font-mono">rules/</code> and run{" "}
          <code className="font-mono">npx koopla rules apply</code>
          {onNew === undefined ? "." : ", or start one here."}
        </p>
        <div className="flex flex-wrap items-center gap-12">
          {onNew !== undefined && (
            <button
              type="button"
              onClick={onNew}
              className={`${ACCENT} h-control px-12 text-13`}
            >
              + New rule
            </button>
          )}
          <a
            href={DOCS_URL}
            className="focus-ring rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover"
          >
            How rules work
          </a>
        </div>
      </State>
    );
  const clear = (
    <button type="button" onClick={onClear} className={SMALL}>
      Clear filters
    </button>
  );
  if (!searching && filter !== undefined && filter !== "active") {
    const words = {
      paused: "No paused rules.",
      failing: "No failing or retrying rules.",
      drafts: "No drafts.",
    }[filter];
    return <State title={words}>{clear}</State>;
  }
  return <State title="No rules match.">{clear}</State>;
}

function State({
  title,
  heading = false,
  children,
}: {
  title: string;
  heading?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-10 px-14 py-20">
      {heading ? (
        <h2 className="m-0 text-14 font-semibold text-text-primary">{title}</h2>
      ) : (
        <p className="m-0 text-13 text-text-primary">{title}</p>
      )}
      {children}
    </div>
  );
}

/** Nothing for 300 ms, then 8 skeleton rows (§11). */
function Skeleton() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      setShown(true);
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, []);
  return (
    <div aria-busy="true" aria-label="Loading rules" role="status">
      {shown &&
        Array.from({ length: 8 }, (_, i) => (
          <div
            key={i}
            aria-hidden="true"
            className="flex h-rule-row items-center gap-12 border-b border-border-divider px-14"
          >
            <span className="block size-dot rounded-circle bg-bg-control" />
            <span className="flex flex-1 flex-col gap-6">
              <span className="block h-12 w-160 rounded-4 bg-bg-control" />
              <span className="block h-10 w-120 rounded-4 bg-bg-control" />
            </span>
          </div>
        ))}
    </div>
  );
}
