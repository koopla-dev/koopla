import type { AuditWebhook, AuditWebhookRequest } from "@koopla/spec/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import {
  auditWebhookQuery,
  queryKeys,
  saveAuditWebhook,
} from "../../api/queries.js";
import { ApiError, problemTitle } from "../../api/errors.js";
import { count } from "../../features/apps/format.js";
import type { Announce } from "../../features/pairing/announce.js";
import {
  announceForbidden,
  Forbidden,
  useGuard,
} from "../../features/roles/guard.js";
import { useClock } from "../../ui/clock.js";
import { hoursMinutes } from "../../ui/time.js";
import { RetryButton } from "../../ui/LoadStates.js";
import { shortTime } from "./time.js";

/** Why entry sentSeq + 1 can't be delivered, one sentence a code (spec §6). */
export function failureReason(error: AuditWebhook["lastError"]): string {
  switch (error?.code) {
    case "timeout":
      return "The endpoint took longer than 10 s to answer.";
    case "http_status":
      return error.httpStatus === undefined
        ? "The endpoint answered with an HTTP error."
        : `The endpoint answered HTTP ${String(error.httpStatus)}.`;
    case "url_not_allowed":
      return "The hub isn't allowed to call this address. It never calls private network addresses, and calls plain http only on localhost.";
    case "unreachable":
    case undefined:
      return "The endpoint didn't answer.";
  }
}

/** "3 entries are waiting. The hub keeps trying, …" (spec §6). */
function waiting(behind: number): string {
  const n =
    behind === 1
      ? "1 entry is waiting."
      : `${count(behind)} entries are waiting.`;
  return `${n} The hub keeps trying, at least once an hour, and sends them in order.`;
}

/** Whether a URL is one the page sends: absolute http:// or https://. */
function valid(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && u.host !== "";
  } catch {
    return false;
  }
}

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The off track: bg.toggle-off is 1.68:1 on bg.surface in the light theme,
 * under 1.4.11's 3:1, so it gets spec §11's fallback, a 1px border.hover
 * edge. An inset ring, so the knob doesn't move.
 */
const OFF_TRACK = "bg-bg-toggle-off ring-1 ring-border-hover ring-inset";

/** Plain http to anything but localhost: the hub refuses it unless told. */
function plainHttp(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" && !LOCAL.has(u.hostname);
  } catch {
    return false;
  }
}

/** The status line and what a screen reader hears of it, without times. */
function status(
  w: AuditWebhook,
  now: number,
): { line: string; spoken: string; failing: boolean } {
  if (w.state === "failing") {
    const since =
      w.failingSince === null
        ? ""
        : ` · failing since ${at(w.failingSince, now)}`;
    const head = `Can't deliver entry #${String(w.sentSeq + 1)}`;
    return { line: `${head}${since}`, spoken: head, failing: true };
  }
  if (w.behind > 0) {
    const line = `Sending · ${w.behind === 1 ? "1 entry" : `${count(w.behind)} entries`} to go`;
    return { line, spoken: line, failing: false };
  }
  if (w.lastSentAt === null)
    return {
      line: "Streaming · the next change is sent first",
      spoken: "Streaming",
      failing: false,
    };
  return {
    line: `Streaming · last entry sent at ${at(w.lastSentAt, now)}`,
    spoken: "Streaming",
    failing: false,
  };
}

const at = (iso: string, now: number) => {
  const ms = Date.parse(iso);
  return shortTime(ms, now, hoursMinutes(ms));
};

type Problem =
  { kind: "invalid" } | { kind: "save"; title: string; forbidden: boolean };

/**
 * Stream to a webhook (Audit.dc.html, spec §6): a switch, the Endpoint
 * field, the status of the stream, and the note on the chain.
 */
export function WebhookCard({ announce }: { announce: Announce }) {
  const queryClient = useQueryClient();
  const guard = useGuard();
  const settings = useQuery(auditWebhookQuery);
  const saved = settings.data;
  const now = useClock(60_000);
  // Turned on with no URL saved: the field shows, nothing is saved yet.
  const [firstTime, setFirstTime] = useState(false);
  // The field's text while it differs from the saved URL.
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);
  const switchRef = useRef<HTMLButtonElement>(null);
  const [focusField, setFocusField] = useState(0);
  const ids = { field: useId(), problem: useId(), note: useId() };

  const save = useMutation({
    mutationFn: (request: AuditWebhookRequest) =>
      guard(() => saveAuditWebhook(request)),
    onSuccess: (w) => {
      queryClient.setQueryData(queryKeys.auditWebhook, w);
      // The change wrote a settings.changed entry.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.audit,
        predicate: (q) => q.queryKey[1] !== "webhook",
      });
      setFirstTime(false);
      setDraft(undefined);
    },
    onError: (error, request) => {
      announceForbidden(error, announce);
      setProblem({
        kind: "save",
        title: problemTitle(error),
        forbidden: error instanceof Forbidden,
      });
      // The switch and the field go back to what is saved. A first URL
      // stays in the field, so it can be fixed.
      if (!firstTime) setDraft(undefined);
      if (firstTime || saved?.enabled === true || !request.enabled)
        setFocusField((n) => n + 1);
      else switchRef.current?.focus();
    },
  });

  // Focus the field after the render that shows it (spec §10).
  useEffect(() => {
    if (focusField > 0) field.current?.focus();
  }, [focusField]);

  const loaded = saved !== undefined;
  const pending = save.isPending ? save.variables : undefined;
  const on = pending ? pending.enabled : firstTime || saved?.enabled === true;
  const savedUrl = saved?.url ?? "";
  const value = draft ?? (firstTime ? "" : savedUrl);
  const editing =
    saved?.enabled === true &&
    !firstTime &&
    draft !== undefined &&
    draft !== savedUrl;

  const toggle = () => {
    if (!loaded || save.isPending) return;
    setProblem(undefined);
    if (on) {
      if (firstTime) {
        setFirstTime(false);
        setDraft(undefined);
        return;
      }
      setDraft(undefined);
      save.mutate({
        ...(saved.url !== null && { url: saved.url }),
        enabled: false,
      });
      return;
    }
    if (saved.url === null) {
      setFirstTime(true);
      setFocusField((n) => n + 1);
      return;
    }
    save.mutate({ url: saved.url, enabled: true });
  };

  const submit = () => {
    if (save.isPending) return;
    const url = value.trim();
    if (!valid(url)) {
      setProblem({ kind: "invalid" });
      field.current?.focus();
      return;
    }
    setProblem(undefined);
    save.mutate({ url, enabled: true });
  };

  const cancel = () => {
    setDraft(undefined);
    setProblem(undefined);
  };

  const shown = status(saved ?? offWebhook, now);
  const problemText =
    problem?.kind === "invalid"
      ? "Enter a full address that starts with https://."
      : problem?.kind === "save"
        ? problem.forbidden
          ? problem.title
          : `Couldn't save. ${problem.title}`
        : undefined;
  const warn = plainHttp(value);

  // A person who isn't an owner got here before the role was read: the
  // card goes (settings spec §6.4).
  if (settings.error instanceof ApiError && settings.error.status === 403)
    return null;

  return (
    <section
      aria-labelledby="audit-webhook"
      className="flex flex-col gap-14 rounded-16 border border-border-default bg-bg-surface p-18"
    >
      <div className="flex items-center justify-between gap-12">
        <div>
          <h2 id="audit-webhook" className="m-0 text-14 font-medium">
            Stream to a webhook
          </h2>
          <p className="m-0 mt-4 text-12-5 text-text-subtle">
            Send every entry to your log system as it happens.
          </p>
        </div>
        <button
          ref={switchRef}
          type="button"
          role="switch"
          aria-checked={loaded && on}
          aria-disabled={!loaded || save.isPending}
          aria-label="Stream audit entries to a webhook"
          onClick={toggle}
          className={`focus-ring relative h-switch w-switch shrink-0 rounded-pill transition-colors duration-250 motion-reduce:transition-none aria-disabled:cursor-default ${loaded && on ? "bg-accent-default" : OFF_TRACK}`}
        >
          <span
            aria-hidden="true"
            className={`switch-ease absolute top-3 left-3 size-16 rounded-circle ${loaded && on ? "translate-x-16 bg-text-on-accent" : "bg-text-subtle"}`}
          />
        </button>
      </div>
      {settings.isError && !loaded && (
        <div className="flex flex-col items-start gap-8">
          <p className="m-0 text-12-5 text-text-muted">
            Couldn't load the webhook settings.
          </p>
          <RetryButton onClick={() => void settings.refetch()} />
        </div>
      )}
      {loaded && on && (
        <div className="flex animate-details flex-col gap-6 motion-reduce:animate-none">
          <label htmlFor={ids.field} className="text-12 text-text-subtle">
            Endpoint
          </label>
          <input
            ref={field}
            id={ids.field}
            type="url"
            value={value}
            maxLength={2048}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://logs.example.com/koopla"
            aria-invalid={problem?.kind === "invalid"}
            aria-describedby={describedBy(
              problemText === undefined ? undefined : ids.problem,
              warn ? ids.note : undefined,
            )}
            readOnly={save.isPending}
            onChange={(e) => {
              setDraft(e.target.value);
              if (problem?.kind === "invalid") setProblem(undefined);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (firstTime || editing)) {
                e.preventDefault();
                submit();
              } else if (e.key === "Escape" && editing) {
                e.preventDefault();
                cancel();
              }
            }}
            className="h-endpoint rounded-8 border border-border-field bg-bg-canvas px-10 font-mono text-12 text-text-primary outline-none placeholder:text-text-subtle focus-visible:border-accent-fg"
          />
          {problemText !== undefined && (
            <p id={ids.problem} className="m-0 text-12 text-status-danger">
              {problemText}
            </p>
          )}
          {warn && (
            <p id={ids.note} className="m-0 text-12 text-text-muted">
              The hub sends to plain http only on localhost, unless it runs with
              --allow-http-apps.
            </p>
          )}
          {firstTime && (
            <button
              type="button"
              onClick={submit}
              disabled={save.isPending}
              className="focus-ring btn-lift mt-4 h-control self-start rounded-8 border border-border-control px-12 text-12 text-text-primary hover:border-border-hover disabled:cursor-default"
            >
              {save.isPending ? "Saving…" : "Start streaming"}
            </button>
          )}
          {editing && (
            <div className="flex gap-8">
              <button
                type="button"
                onClick={submit}
                disabled={save.isPending}
                className="focus-ring h-24 rounded-4 px-4 text-12 text-text-primary underline decoration-dotted underline-offset-2 hover:decoration-solid disabled:cursor-default"
              >
                {save.isPending ? "Saving…" : "Save"}
              </button>
              <button
                type="button"
                onClick={cancel}
                disabled={save.isPending}
                className="focus-ring h-24 rounded-4 px-4 text-12 text-text-muted hover:text-text-primary disabled:cursor-default"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
      {loaded && !on && problemText !== undefined && (
        <p className="m-0 text-12 text-status-danger">{problemText}</p>
      )}
      {saved?.enabled === true && !firstTime && (
        <div className="flex flex-col gap-4">
          <div role="status" className="sr-only">
            {shown.spoken}
          </div>
          <p
            className={`m-0 flex items-center gap-8 text-12-5 ${shown.failing ? "text-status-danger" : "text-text-muted"}`}
          >
            <span
              aria-hidden="true"
              className={`size-status-dot shrink-0 rounded-circle ${shown.failing ? "bg-status-danger" : "animate-beat bg-accent-fg motion-reduce:animate-none"}`}
            />
            {shown.line}
          </p>
          {shown.failing && (
            <p className="m-0 text-12 text-text-muted">
              {failureReason(saved.lastError)} {waiting(saved.behind)}
            </p>
          )}
        </div>
      )}
      <p className="m-0 border-t border-border-row pt-12 text-12-5 leading-160 text-text-subtle">
        Entries can't be edited or deleted. Each one is hash-chained to the one
        before, so gaps are detectable. Check the chain with{" "}
        <code className="font-mono text-12 text-text-secondary">
          koopla audit verify
        </code>
        .
      </p>
    </section>
  );
}

/** The ids an input is described by, or none. */
function describedBy(...ids: (string | undefined)[]): string | undefined {
  const set = ids.filter((id) => id !== undefined);
  return set.length === 0 ? undefined : set.join(" ");
}

const offWebhook: AuditWebhook = {
  url: null,
  enabled: false,
  state: "off",
  sentSeq: 0,
  behind: 0,
  lastSentAt: null,
  failingSince: null,
  lastError: null,
};
