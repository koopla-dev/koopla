import type { App, CheckProblem, RuleDraft } from "@koopla/spec/types";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { ApiError } from "../../api/errors.js";
import {
  discardRuleDraft,
  manifestQuery,
  pauseRule,
  queryKeys,
  resumeRule,
  ruleRevisionsQuery,
  saveRuleDraft,
} from "../../api/queries.js";
import { OUTCOME_TEXT } from "../../features/apps/health.js";
import type { Announce } from "../../features/pairing/announce.js";
import { count } from "../../ui/format.js";
import { catalogOf, inputFields } from "./catalog.js";
import { Combobox, type ComboOption } from "./Combobox.js";
import {
  announceForbidden,
  Forbidden,
  useGuard,
} from "../../features/roles/guard.js";
import { useCan } from "../../features/roles/useYou.js";
import { DraftBar, LandedBar, type Version } from "./DraftBar.js";
import {
  answerOf,
  idProblem,
  isDirty,
  withForm,
  type EditState,
  type Taken,
} from "./edit.js";
import { EditBar } from "./EditBar.js";
import { definitionOf, emptyRow, rowProblems, type RuleForm } from "./form.js";
import { Header } from "./Header.js";
import { HistoryTab } from "./HistoryTab.js";
import { MappingTab, type MappingEdit } from "./MappingTab.js";
import {
  diffOf,
  splitAddress,
  type Definition,
  type RuleItem,
} from "./model.js";
import { RetryButton, reason } from "./parts.js";
import { PausePanel, PinnedPanel } from "./PausePanel.js";
import { place, problemCount } from "./problems.js";
import type { RuleTab } from "./search.js";
import { Strip } from "./Strip.js";
import { TestRunTab } from "./TestRunTab.js";
import { usePreview } from "./usePreview.js";
import { YamlTab } from "./YamlTab.js";

/** What the detail shows (spec §4, §11). */
export type Selection =
  | { kind: "none" }
  /** ?rule= names no rule; removed when it was seen on this page before. */
  | { kind: "unknown"; id: string; removed: boolean }
  | { kind: "rule"; item: RuleItem }
  /** An unsaved new rule (spec §6.5). */
  | { kind: "new" };

const TABS: readonly { tab: RuleTab | undefined; label: string }[] = [
  { tab: undefined, label: "Mapping" },
  { tab: "yaml", label: "YAML" },
  { tab: "test", label: "Test run" },
  { tab: "history", label: "History" },
];

/** The preview waits this long after typing stops (ADR-0026 §4). */
const PREVIEW_DELAY_MS = 300;
/** The problem count is announced this long after typing stops (§12). */
const COUNT_DELAY_MS = 1_000;

const SECTION =
  "flex min-h-events-pane flex-col overflow-hidden rounded-16 border border-border-default bg-bg-surface";

export interface DetailProps {
  selection: Selection;
  version: Version;
  tab: RuleTab | undefined;
  onTab: (tab: RuleTab | undefined) => void;
  onVersion: (version: Version) => void;
  edit: EditState | undefined;
  setEdit: (
    update: (e: EditState | undefined) => EditState | undefined,
  ) => void;
  /** "✎ Edit rule" or "✎ Edit draft"; focusId for Rename… (§4.2). */
  onStartEdit: (item: RuleItem, fromDraft: boolean, focusId: boolean) => void;
  /** Cancel, which asks first when there are changes (§6.6). */
  onCancel: () => void;
  /** A save landed: the page shows the draft (§6.4). */
  onSaved: (rule: string) => void;
  onDiscarded: (item: RuleItem) => void;
  onShowAll: () => void;
  /** Bumped to move focus: the draft bar after a save, Edit after Cancel. */
  focus: { target: "draftBar" | "edit" | "id" | "expr"; n: number } | undefined;
  apps: readonly App[] | undefined;
  /** The ids a new rule can't take (§6.5). */
  taken: Taken;
  statesError: boolean;
  onRetryStates: () => void;
  now: number;
  announce: Announce;
  style: { height: string } | undefined;
}

export function Detail(props: DetailProps) {
  const { selection, style } = props;
  const mayEdit = useCan()("editor");
  if (selection.kind === "none")
    return (
      <section
        aria-label="Rule"
        className={`${SECTION} items-center justify-center px-20`}
        style={style}
      >
        <p className="m-0 text-center text-13 text-text-subtle">
          Select a rule to see its mapping, try it on a recent event
          {mayEdit ? ", or edit it." : "."}
        </p>
      </section>
    );
  if (selection.kind === "unknown")
    return (
      <Unknown
        id={selection.id}
        removed={selection.removed}
        onShowAll={props.onShowAll}
        style={style}
      />
    );
  return (
    <RuleDetail
      {...props}
      item={selection.kind === "rule" ? selection.item : undefined}
    />
  );
}

/** "No rule called …" (spec §11), with its last deploy when it was removed. */
function Unknown({
  id,
  removed,
  onShowAll,
  style,
}: {
  id: string;
  removed: boolean;
  onShowAll: () => void;
  style: { height: string } | undefined;
}) {
  const headingId = useId();
  const revisions = useQuery({ ...ruleRevisionsQuery(id), enabled: removed });
  const last = revisions.data?.find((r) => r.change !== "removed");
  return (
    <section
      aria-labelledby={headingId}
      className={`${SECTION} px-20 py-18`}
      style={style}
    >
      <h2
        id={headingId}
        className="m-0 text-16 font-semibold wrap-anywhere text-text-primary"
      >
        No rule called <span className="font-mono">{id}</span>
      </h2>
      <p className="m-0 mt-8 text-13 text-text-muted">
        {removed
          ? `${id} was removed in git.`
          : "It may have been removed in git, or never deployed."}
        {removed &&
          last !== undefined &&
          ` It was last deployed ${new Date(last.appliedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}${last.commit === "" ? "" : ` from ${last.commit}`}, revision ${count(last.revision)}.`}
      </p>
      <button
        type="button"
        onClick={onShowAll}
        className="focus-ring mt-14 h-compact w-fit rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
      >
        Show all rules
      </button>
    </section>
  );
}

/**
 * The value after it stops changing for delay ms; at once when not live.
 * The value is JSON, so its text stands for it.
 */
function useSettled<T>(value: T, delay: number, live: boolean): T {
  const text = JSON.stringify(value);
  const [settled, setSettled] = useState(text);
  if (!live && settled !== text) setSettled(text);
  useEffect(() => {
    if (!live || text === settled) return;
    const t = setTimeout(() => {
      setSettled(text);
    }, delay);
    return () => {
      clearTimeout(t);
    };
  }, [live, text, settled, delay]);
  return live ? (JSON.parse(settled) as T) : value;
}

function RuleDetail({
  item,
  version,
  tab,
  onTab,
  onVersion,
  edit,
  setEdit,
  onStartEdit,
  onCancel,
  onSaved,
  onDiscarded,
  focus,
  apps,
  taken,
  statesError,
  onRetryStates,
  now,
  announce,
  style,
}: DetailProps & { item: RuleItem | undefined }) {
  const headingId = useId();
  const tabsId = useId();
  const region = useRef<HTMLElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const pauseButton = useRef<HTMLButtonElement>(null);
  const draftText = useRef<HTMLParagraphElement>(null);
  const idInput = useRef<HTMLInputElement>(null);
  const firstExpr = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const mayEdit = useCan()("editor");
  const guard = useGuard();

  const active = item?.active;
  const draft = item?.draft;
  const editing = edit !== undefined;
  const form = edit?.form;
  const deployedDef = active?.definition;
  const showsDraft =
    editing || (draft !== undefined && (version === "draft" || !active));
  const def: Definition =
    form !== undefined
      ? edit?.showDeployed && deployedDef
        ? deployedDef
        : definitionOf(form)
      : showsDraft && draft
        ? draft.definition
        : (deployedDef ?? {});
  const id = form?.id ?? item?.id ?? "";
  const title = form?.isNew && form.id === "" ? "New rule" : id;
  const isNew = active === undefined;
  const source =
    form?.source ?? (showsDraft ? draft?.source : active?.source) ?? "";

  // The apps' current versions, which the preview's key holds (ADR-0026 §4).
  const current = new Map(apps?.map((a) => [a.app, a.current.version]));
  const on = typeof def["on"] === "string" ? def["on"] : "";
  const call = typeof def["call"] === "string" ? def["call"] : "";
  const [onApp] = splitAddress(on);
  const [callApp] = splitAddress(call);

  const revisions = useQuery({
    ...ruleRevisionsQuery(id),
    enabled: active !== undefined,
  });
  const latest = revisions.data?.[0];

  // The form's lists: every event and action of the apps' current
  // manifests (spec §6.2). Read only while editing.
  const manifests = useQueries({
    queries: (apps ?? []).map((a) => ({
      ...manifestQuery(a.app, a.current.version),
      enabled: editing,
    })),
  });
  const catalog = catalogOf(manifests.flatMap((m) => (m.data ? [m.data] : [])));

  // The preview runs on what shows; while typing, 300 ms after it stops.
  const settled = useSettled(def, PREVIEW_DELAY_MS, editing);
  const waiting = on === "" || call === "";
  const preview = usePreview({
    definition: waiting ? undefined : settled,
    versions: { on: current.get(onApp), call: current.get(callApp) },
    enabled: !waiting,
    now,
  });

  // Pause and resume act on the deployed rule, even while editing (§6.1).
  const [gone, setGone] = useState(false);
  const invalidateStates = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.ruleStates });
  const held = item?.state?.held ?? 0;
  const pause = useMutation({
    mutationFn: () => guard(() => pauseRule(id)),
    onSuccess: () => {
      announce("Paused");
      void invalidateStates();
    },
    onError: (e) => {
      announceForbidden(e, announce);
      if (e instanceof ApiError && e.code === "rule_not_found") setGone(true);
    },
  });
  const resume = useMutation({
    mutationFn: () => guard(() => resumeRule(id)),
    onSuccess: () => {
      announce(
        held === 0
          ? "Resumed"
          : `Resumed. ${count(held)} waiting ${held === 1 ? "event is" : "events are"} being sent.`,
      );
      void invalidateStates();
    },
    onError: (e) => {
      announceForbidden(e, announce);
      if (e instanceof ApiError && e.code === "rule_not_found") setGone(true);
    },
  });
  const resumeError = resume.error;
  const incompatible =
    resumeError instanceof ApiError && resumeError.code === "rule_incompatible"
      ? resumeError
      : undefined;
  const paused = item?.status === "paused";

  // Problems: the preview's, a failed save's, and a failed resume's.
  const extra: CheckProblem[] = [
    ...(edit?.answer?.kind === "invalid" ? edit.answer.problems : []),
    ...(incompatible?.problem?.problems ?? []),
  ];
  const placed = place(preview.stale ? undefined : preview.preview.data, extra);
  const rowsProblems = form ? rowProblems(form.rows) : new Map();
  const duplicate = [...rowsProblems.values()].includes("duplicate");
  const incomplete = edit?.tried
    ? [...rowsProblems.values()].filter((p) => p !== "duplicate").length
    : 0;
  const idIssue = form ? idProblem(form, edit.from, taken) : undefined;
  const shownIdIssue =
    idIssue === "exists" || (idIssue === "pattern" && edit?.tried)
      ? idIssue
      : undefined;
  const problems =
    placed.count +
    incomplete +
    (duplicate ? 1 : 0) +
    (shownIdIssue === undefined ? 0 : 1);

  // The count is announced when it changes, 1 s after typing stops (§12).
  const said = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!editing) {
      said.current = undefined;
      return;
    }
    const t = setTimeout(() => {
      if (said.current !== undefined && said.current !== problems)
        announce(problems === 0 ? "No problems" : problemCount(problems));
      said.current = problems;
    }, COUNT_DELAY_MS);
    return () => {
      clearTimeout(t);
    };
  }, [editing, problems, announce]);

  // "Your draft is deployed": the draft went, and git has its digest (§4.2).
  const [landed, setLanded] = useState<{
    rule: string;
    draft: RuleDraft | undefined;
    commit: string | undefined;
    /** Counts landings, so each is announced once. */
    n: number;
  }>({ rule: id, draft, commit: undefined, n: 0 });
  if (landed.rule !== id)
    setLanded({ rule: id, draft, commit: undefined, n: landed.n });
  else if (landed.draft !== draft) {
    const was = landed.draft;
    const deployed =
      was !== undefined && draft === undefined && active?.digest === was.digest;
    setLanded({
      rule: id,
      draft,
      commit: deployed ? (latest?.commit ?? "") : landed.commit,
      n: deployed ? landed.n + 1 : landed.n,
    });
  }
  const landings = landed.n;
  useEffect(() => {
    if (landings === 0) return;
    announce("Your draft is deployed");
    onVersion("deployed");
    // onVersion writes the URL: once per landing, not per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [landings, announce]);

  // Focus moves the page asks for (§6.4, §12). The target may render a
  // little later, once the URL or the drafts catch up, so it waits a moment.
  const wanted = useRef<{ target: string; until: number } | undefined>(
    undefined,
  );
  useEffect(() => {
    if (focus !== undefined)
      wanted.current = { target: focus.target, until: Date.now() + 2_000 };
  }, [focus]);
  useEffect(() => {
    const want = wanted.current;
    if (want === undefined) return;
    if (Date.now() > want.until) {
      wanted.current = undefined;
      return;
    }
    const el =
      want.target === "draftBar"
        ? draftText.current
        : want.target === "edit"
          ? editButton.current
          : want.target === "id"
            ? idInput.current
            : (firstExpr.current ??
              region.current?.querySelector<HTMLElement>(
                'input[aria-label^="Target field"]',
              ));
    if (el) {
      wanted.current = undefined;
      el.focus();
    }
  });

  // A failed save moves focus to the first problem (§6.4).
  const focusFirstProblem = () => {
    region.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  };
  const answer = edit?.answer;
  useEffect(() => {
    if (answer?.kind === "invalid")
      region.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [answer]);

  // Removing a row focuses the next row's target field, or + Add field.
  const [refocus, setRefocus] = useState<{ index: number; n: number }>();
  useEffect(() => {
    if (refocus === undefined) return;
    const fields = region.current?.querySelectorAll<HTMLElement>(
      'input[aria-label^="Target field"]',
    );
    const el =
      fields?.[refocus.index] ??
      [...(region.current?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent === "+ Add field",
      );
    el?.focus();
  }, [refocus]);

  const change = (patch: Partial<RuleForm>) => {
    setEdit((e) => (e ? withForm(e, patch) : e));
  };

  const save = useMutation({
    mutationFn: (v: { form: RuleForm; base: string | null; from?: string }) =>
      guard(() =>
        saveRuleDraft(v.form.id, {
          source: v.form.source,
          base: v.base,
          rule: definitionOf(v.form),
        }),
      ),
    onSuccess: async (saved, v) => {
      // A renamed new rule: the old draft goes after the new one is saved.
      if (v.from !== undefined && v.from !== saved.rule)
        // If that fails, both stay, and the old one shows in the list.
        await discardRuleDraft(v.from).catch(() => undefined);
      await queryClient.invalidateQueries({ queryKey: queryKeys.ruleDrafts });
      announce("Draft saved");
      onSaved(saved.rule);
    },
    onError: (error) => {
      announceForbidden(error, announce);
      setEdit((e) => (e ? { ...e, answer: answerOf(error) } : e));
    },
  });

  const trySave = (base?: string | null) => {
    if (!edit || !form || save.isPending) return;
    if (duplicate) return;
    setEdit((e) => (e ? { ...e, tried: true, showDeployed: false } : e));
    if (idIssue !== undefined) {
      idInput.current?.focus();
      return;
    }
    save.mutate({
      form,
      base: base === undefined ? form.base : base,
      ...(edit.from !== undefined && { from: edit.from }),
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // ⌘S / Ctrl+S saves while a field of the form has focus (§6.3).
    if (
      editing &&
      (e.metaKey || e.ctrlKey) &&
      e.key.toLowerCase() === "s" &&
      e.target instanceof HTMLInputElement
    ) {
      e.preventDefault();
      trySave();
    }
  };

  const mappingEdit: MappingEdit | undefined =
    form && !edit.showDeployed
      ? {
          form,
          fieldOptions: inputFields(catalog, form.call).map(
            (f): ComboOption => ({
              value: f.name,
              ...(f.required && { hint: "required" }),
            }),
          ),
          rowProblems: rowsProblems,
          showIncomplete: edit.tried,
          setRow: (key, patch) => {
            change({
              rows: form.rows.map((r) =>
                r.key === key ? { ...r, ...patch } : r,
              ),
            });
          },
          removeRow: (key) => {
            const index = form.rows.findIndex((r) => r.key === key);
            change({ rows: form.rows.filter((r) => r.key !== key) });
            setRefocus((r) => ({ index, n: (r?.n ?? 0) + 1 }));
          },
          addRow: () => {
            change({ rows: [...form.rows, emptyRow()] });
            setRefocus((r) => ({
              index: form.rows.length,
              n: (r?.n ?? 0) + 1,
            }));
          },
          firstExpr,
        }
      : undefined;

  const diff =
    showsDraft && deployedDef !== undefined && !edit?.showDeployed
      ? diffOf(def, deployedDef)
      : undefined;
  const failure =
    item?.runs.lastCall != null && item.runs.lastCall.outcome !== "ok"
      ? OUTCOME_TEXT[item.runs.lastCall.outcome]
      : undefined;
  const offline = new Set(
    apps?.filter((a) => a.presence.status === "offline").map((a) => a.app),
  );

  const eventOptions = catalog.events.map((e): ComboOption => ({
    value: e.address,
    group: e.app,
  }));
  const actionOptions = catalog.actions.map((a): ComboOption => ({
    value: a.address,
    group: a.app,
  }));
  const stripEdit =
    form && !edit.showDeployed
      ? {
          when: (
            <Combobox
              label="When this event happens"
              value={form.on}
              options={eventOptions}
              onChange={(v) => {
                change({ on: v });
              }}
              className="mt-6 text-13-5"
            />
          ),
          then: (
            <Combobox
              label="Then call this action"
              value={form.call}
              options={actionOptions}
              onChange={(v) => {
                const next: Partial<RuleForm> = { call: v };
                // A new rule starts with a row per required input field.
                if (
                  form.isNew &&
                  form.rows.every((r) => r.field === "" && r.expr === "")
                ) {
                  const required = inputFields(catalog, v).filter(
                    (f) => f.required,
                  );
                  if (required.length > 0)
                    next.rows = required.map((f) => emptyRow(f.name));
                }
                change(next);
              }}
              className="mt-6 text-13-5"
            />
          ),
          attempts: (
            <>
              <label className="mt-6 flex items-center justify-center gap-6 text-12 text-text-muted">
                Attempts
                <input
                  type="number"
                  min={1}
                  max={10}
                  placeholder="5"
                  value={form.attempts}
                  onChange={(e) => {
                    change({ attempts: e.target.value });
                  }}
                  className="focus-ring h-control w-attempts rounded-8 border border-border-field bg-bg-canvas px-8 font-mono text-12-5 text-text-primary outline-none"
                />
              </label>
              <p className="m-0 mt-4 text-12 text-text-muted">
                exponential backoff
              </p>
            </>
          ),
        }
      : undefined;

  const tabIndex = TABS.findIndex((t) => t.tab === tab);
  const tabKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = Math.max(0, tabIndex);
    const to =
      e.key === "ArrowRight"
        ? (at + 1) % TABS.length
        : e.key === "ArrowLeft"
          ? (at + TABS.length - 1) % TABS.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? TABS.length - 1
              : undefined;
    if (to === undefined) return;
    e.preventDefault();
    onTab(TABS[to]?.tab);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };
  const tabLabel = TABS[Math.max(0, tabIndex)]?.label ?? "Mapping";

  let panel: ReactNode;
  switch (tab) {
    case "yaml":
      panel = (
        <YamlTab
          def={def}
          source={source}
          version={showsDraft ? "draft" : "deployed"}
          isNew={isNew}
          editing={editing}
          announce={announce}
        />
      );
      break;
    case "test":
      panel = (
        <TestRunTab def={def} preview={preview} now={now} announce={announce} />
      );
      break;
    case "history":
      panel = <HistoryTab rule={id} deployed={!isNew} now={now} />;
      break;
    case undefined:
      panel = (
        <MappingTab
          def={def}
          preview={preview}
          placed={placed}
          now={now}
          diff={diff}
          edit={mappingEdit}
          waiting={waiting}
        />
      );
  }

  const failed = pause.error ?? resume.error;
  const state = item?.state;
  const pinnedRunning = state !== undefined && !paused && state.pins.length > 0;
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- ⌘S saves from any field of the form (spec §6.3)
    <section
      ref={region}
      aria-labelledby={headingId}
      onKeyDown={onKeyDown}
      className={SECTION}
      style={style}
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Header
          headingId={headingId}
          title={title}
          status={item?.status}
          runs={
            item?.runs ?? { callsPerMinute: undefined, lastCall: undefined }
          }
          state={state}
          marks={
            form?.isNew && item === undefined ? ["new"] : (item?.marks ?? [])
          }
          source={source}
          isNew={isNew}
          latest={latest}
          editing={editing}
          hasDraft={draft !== undefined}
          mayEdit={mayEdit}
          pause={
            active === undefined || item?.status === undefined
              ? undefined
              : {
                  paused,
                  pending: pause.isPending || resume.isPending,
                  run: () => {
                    if (paused) resume.mutate();
                    else pause.mutate();
                  },
                }
          }
          gone={gone}
          editRef={editButton}
          pauseRef={pauseButton}
          onEdit={() => {
            if (item) onStartEdit(item, draft !== undefined, false);
          }}
          now={now}
          announce={announce}
        />
        {!paused && (pause.isError || resume.isError) && !gone && (
          <p className="m-0 mx-20 mt-10 text-12-5 text-status-danger">
            {failed instanceof Forbidden
              ? failed.message
              : `${pause.isError ? "Couldn't pause the rule." : "Couldn't resume the rule."} ${reason(failed)}`}
          </p>
        )}
        {statesError && active !== undefined && (
          <div className="mx-20 mt-16 flex flex-wrap items-center gap-10 text-12-5 text-text-muted">
            Couldn't load pauses. <RetryButton onClick={onRetryStates} />
          </div>
        )}
        {paused && state !== undefined && (
          <PausePanel
            rule={id}
            state={state}
            apps={[onApp, callApp].filter(
              (a, i, all) => a !== "" && all.indexOf(a) === i,
            )}
            current={current}
            resume={{
              run: () => {
                resume.mutate();
              },
              pending: resume.isPending,
              incompatible:
                incompatible === undefined
                  ? undefined
                  : (incompatible.problem?.version ??
                    state.pauses.find((p) => p.cause === "contract")?.broken ??
                    ""),
              error:
                resume.isError && incompatible === undefined && !gone
                  ? resume.error instanceof Forbidden
                    ? resume.error.message
                    : `Couldn't resume the rule. ${reason(resume.error)}`
                  : undefined,
            }}
            now={now}
            announce={announce}
            onOpenMapping={() => {
              onTab(undefined);
            }}
            onPinned={() => {
              pauseButton.current?.focus();
            }}
          />
        )}
        {pinnedRunning && (
          <PinnedPanel
            rule={id}
            state={state}
            current={current}
            now={now}
            announce={announce}
          />
        )}
        {!editing && draft !== undefined && item !== undefined && (
          <DraftBar
            draft={draft}
            activeDigest={active?.digest}
            latest={latest}
            version={showsDraft ? "draft" : "deployed"}
            onVersion={onVersion}
            onExport={() => {
              onVersion("draft");
              onTab("yaml");
            }}
            onRename={() => {
              onStartEdit(item, true, true);
            }}
            onDiscarded={() => {
              onDiscarded(item);
            }}
            textRef={draftText}
            now={now}
            announce={announce}
          />
        )}
        {!editing && draft === undefined && landed.commit !== undefined && (
          <LandedBar
            commit={landed.commit}
            onClose={() => {
              setLanded((l) => ({ ...l, commit: undefined }));
            }}
          />
        )}
        {form?.isNew && edit?.showDeployed !== true && (
          <NewRuleFields
            form={form}
            issue={shownIdIssue}
            idRef={idInput}
            onChange={change}
          />
        )}
        <Strip
          def={def}
          status={showsDraft ? undefined : item?.status}
          state={showsDraft ? undefined : state}
          failure={failure}
          callOffline={offline.has(callApp)}
          apps={
            apps === undefined ? undefined : new Set(apps.map((a) => a.app))
          }
          draft={showsDraft || isNew}
          changed={{
            on: diff?.on ?? false,
            call: diff?.call ?? false,
            retry: diff?.retry ?? false,
          }}
          {...(stripEdit && { edit: stripEdit })}
        />
        {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus -- the tabs themselves take focus, as the APG tabs pattern does */}
        <div
          role="tablist"
          aria-label="Rule details"
          onKeyDown={tabKeys}
          className="flex gap-4 border-b border-border-row px-20"
        >
          {TABS.map((t, i) => {
            const selected = i === Math.max(0, tabIndex);
            return (
              <button
                key={t.label}
                id={`${tabsId}-${t.label}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${tabsId}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => {
                  onTab(t.tab);
                }}
                className={`focus-ring border-b-2 px-12 py-10 text-13 transition-colors duration-200 ${selected ? "border-accent-fg text-text-primary" : "border-transparent text-text-muted hover:text-text-primary"}`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
        <div
          id={`${tabsId}-panel`}
          role="tabpanel"
          aria-labelledby={`${tabsId}-${tabLabel}`}
          className="min-h-rule-tab px-20 pt-18 pb-22"
        >
          {panel}
        </div>
      </div>
      {edit && (
        <EditBar
          rule={id}
          answer={edit.answer}
          problems={problems}
          dirty={isDirty(edit)}
          saving={save.isPending}
          blocked={duplicate}
          showDeployed={edit.showDeployed}
          latest={latest}
          now={now}
          onCancel={onCancel}
          onSave={() => {
            trySave();
          }}
          onKeep={() => {
            if (edit.answer?.kind === "stale") trySave(edit.answer.digest);
          }}
          onShowDeployed={() => {
            setEdit((e) => (e ? { ...e, showDeployed: !e.showDeployed } : e));
          }}
          onDiscard={() => {
            setEdit(() => undefined);
          }}
          onFirstProblem={focusFirstProblem}
        />
      )}
    </section>
  );
}

/** A new rule's id and file (spec §6.2, §6.5). */
function NewRuleFields({
  form,
  issue,
  idRef,
  onChange,
}: {
  form: RuleForm;
  issue: "pattern" | "exists" | undefined;
  idRef: Ref<HTMLInputElement>;
  onChange: (patch: Partial<RuleForm>) => void;
}) {
  const id = useId();
  const field =
    "focus-ring h-32 w-full rounded-8 border bg-bg-canvas px-10 font-mono text-13 text-text-primary outline-none";
  return (
    <div className="mx-20 mt-16 grid gap-12 wide:grid-cols-2">
      <div>
        <label
          htmlFor={`${id}-id`}
          className="mb-4 block text-12 text-text-muted"
        >
          Rule id
        </label>
        <input
          ref={idRef}
          id={`${id}-id`}
          value={form.id}
          maxLength={63}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          aria-invalid={issue !== undefined || undefined}
          aria-describedby={`${id}-id-hint`}
          onChange={(e) => {
            onChange({ id: e.target.value });
          }}
          className={`${field} ${issue ? "border-status-danger" : "border-border-field"}`}
        />
        <p id={`${id}-id-hint`} className="m-0 mt-4 text-12 text-text-subtle">
          {issue === "pattern" ? (
            <span className="text-status-danger">
              ✕ Use lowercase letters, digits and dashes, starting with a letter
            </span>
          ) : issue === "exists" ? (
            <span className="text-status-danger">
              ✕ {form.id} already exists. Edit it instead, or pick another id.{" "}
              <Link
                to="/rules"
                search={{ rule: form.id }}
                className="focus-ring rounded-4 underline underline-offset-3"
              >
                Edit it
              </Link>
            </span>
          ) : (
            "Lowercase letters, digits and dashes, like invoice-on-order"
          )}
        </p>
      </div>
      <div>
        <label
          htmlFor={`${id}-file`}
          className="mb-4 block text-12 text-text-muted"
        >
          File
        </label>
        <input
          id={`${id}-file`}
          value={form.source}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(e) => {
            onChange({ source: e.target.value, sourceEdited: true });
          }}
          className={`${field} border-border-field`}
        />
      </div>
    </div>
  );
}
