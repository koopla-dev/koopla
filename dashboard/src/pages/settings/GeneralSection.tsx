import type {
  EventRetentionDays,
  Settings,
  SettingsRequest,
} from "@koopla/spec/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ApiError, NetworkError, problemTitle } from "../../api/errors.js";
import { queryKeys, settingsQuery, updateSettings } from "../../api/queries.js";
import { useCopy } from "./useCopy.js";
import {
  LiveRegion,
  useAnnouncer,
  type Announce,
} from "../../features/pairing/announce.js";
import { CopyButton } from "../../features/pairing/CopyButton.js";
import { useForbidden } from "../../features/roles/forbidden.js";
import { useEditingClosed } from "../../features/roles/useRoleChange.js";
import { useCan } from "../../features/roles/useYou.js";
import { LoadError, useShownAfterDelay } from "../../ui/LoadStates.js";
import { OwnerNote } from "./OwnerNote.js";

/** The retention choices (ADR-0037 §5: the artboard's). */
const RETENTION: readonly EventRetentionDays[] = [7, 30, 90];

/** How long "✓ Saved" and "No changes to save." stay (spec §2.2). */
const NOTICE_MS = 1800;

const days = (n: number) => `${String(n)} days`;

type Field = "name" | "eventRetentionDays";
type Errors = Partial<Record<Field, string>>;

/** What the person has edited and not saved: untouched fields follow the hub. */
interface Draft {
  name?: string;
  eventRetentionDays?: EventRetentionDays;
}

const FIELD_POINTER: Record<string, Field> = {
  "/name": "name",
  "/eventRetentionDays": "eventRetentionDays",
};

const INPUT =
  "focus-ring h-field rounded-9 border border-border-field bg-bg-canvas px-12 text-14 text-text-primary outline-none placeholder:text-text-subtle focus-visible:border-accent-fg read-only:cursor-default";

/** Whether a URL's host is this machine: invite links then work only here. */
function loopback(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return (
      host === "localhost" ||
      host === "[::1]" ||
      /^127(\.\d{1,3}){3}$/.test(host)
    );
  } catch {
    return false;
  }
}

/** The errors but one: the field was edited, so its error no longer holds. */
function without(errors: Errors, field: Field): Errors {
  return Object.fromEntries(
    Object.entries(errors).filter(([key]) => key !== field),
  );
}

/** The checks that run before anything is sent (spec §2.1). */
function nameProblem(name: string): string | undefined {
  if (name === "") return "Give the hub a name.";
  if (/\p{Cc}/u.test(name)) return "Use letters, digits and punctuation only.";
  return undefined;
}

/**
 * Settings › General (Settings.dc.html; design/specs/dashboard-settings.md
 * §2): the hub's name, its public URL (read-only) and how long it keeps
 * events. Owners edit and save; everyone else reads the values (§6.2).
 */
export function GeneralSection(): ReactNode {
  const settings = useQuery(settingsQuery);
  const [message, announce] = useAnnouncer();
  const headingId = useId();
  useEditingClosed(announce, "owner");

  if (settings.isError && settings.data === undefined)
    return (
      <>
        <LiveRegion message={message} />
        <LoadError
          title="Couldn't load the settings."
          detail={settings.error.message}
          onRetry={() => void settings.refetch()}
        />
      </>
    );

  return (
    <>
      <LiveRegion message={message} />
      <section
        aria-labelledby={headingId}
        aria-busy={settings.isPending || undefined}
        className="flex animate-rise flex-col gap-18 rounded-16 border border-border-default bg-bg-surface p-22 motion-reduce:animate-none"
      >
        <div>
          <h2 id={headingId} className="m-0 text-16 font-semibold">
            General
          </h2>
          <OwnerNote />
        </div>
        {settings.data === undefined ? (
          <Skeleton />
        ) : (
          <Values settings={settings.data} announce={announce} />
        )}
      </section>
    </>
  );
}

/** Three field-high bars after 300 ms (spec §2.3). */
function Skeleton() {
  const shown = useShownAfterDelay();
  return (
    <div className="grid grid-cols-1 gap-16 wide:grid-cols-2">
      {shown &&
        [0, 1, 2].map((i) => (
          <span
            key={i}
            aria-hidden="true"
            className="block h-field rounded-9 bg-bg-control"
          />
        ))}
    </div>
  );
}

function Values({
  settings,
  announce,
}: {
  settings: Settings;
  announce: Announce;
}) {
  const may = useCan();
  return may("owner") ? (
    <Form settings={settings} announce={announce} />
  ) : (
    <ReadOnly settings={settings} announce={announce} />
  );
}

/** The Public URL: read-only, with Copy public URL and why (spec §2.1). */
function PublicUrl({ url, announce }: { url: string; announce: Announce }) {
  const labelId = useId();
  const helpId = useId();
  const { text, copied, error, copy } = useCopy(
    url,
    "address",
    "Public URL copied",
    announce,
  );
  return (
    <div className="flex flex-col gap-6">
      <span id={labelId} className="text-13 text-text-muted">
        Public URL
      </span>
      <div className="flex h-field items-center gap-8 rounded-9 border border-border-row pr-6 pl-12">
        <code
          ref={text}
          title={url}
          className="min-w-0 flex-1 truncate font-mono text-13 text-text-primary select-all"
        >
          {url}
        </code>
        <CopyButton
          label="Copy public URL"
          describedBy={helpId}
          copied={copied}
          onCopy={() => void copy()}
        />
      </div>
      <p id={helpId} className="m-0 text-12-5 text-text-subtle">
        Set with{" "}
        <code className="font-mono text-12 text-text-secondary">
          --public-url
        </code>{" "}
        when the hub starts. Invite links use it.
      </p>
      {loopback(url) && (
        <p className="m-0 text-12-5 text-status-warning">
          Invite links point at this machine, so they only work here.
        </p>
      )}
      <div role="alert" className="text-12 text-status-danger empty:hidden">
        {error}
      </div>
    </div>
  );
}

/** A viewer's or editor's General: the values as text, no Save row (§6.2). */
function ReadOnly({
  settings,
  announce,
}: {
  settings: Settings;
  announce: Announce;
}) {
  const ids = { name: useId(), keep: useId() };
  return (
    <div className="grid grid-cols-1 gap-16 wide:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-6">
        <span id={ids.name} className="text-13 text-text-muted">
          Hub name
        </span>
        <p
          aria-labelledby={ids.name}
          className="m-0 text-14 wrap-anywhere text-text-primary"
        >
          <bdi>{settings.name}</bdi>
        </p>
      </div>
      <PublicUrl url={settings.publicUrl} announce={announce} />
      <div className="flex flex-col gap-6">
        <span id={ids.keep} className="text-13 text-text-muted">
          Keep events for
        </span>
        <p aria-labelledby={ids.keep} className="m-0 text-14 text-text-primary">
          {days(settings.eventRetentionDays)}
        </p>
        <p className="m-0 text-12-5 text-text-subtle">
          Events and call records older than this are deleted.
        </p>
      </div>
    </div>
  );
}

/** An owner's General: the fields and the Save row (spec §2.1, §2.2). */
function Form({
  settings,
  announce,
}: {
  settings: Settings;
  announce: Announce;
}) {
  const queryClient = useQueryClient();
  const forbidden = useForbidden();
  const [draft, setDraft] = useState<Draft>({});
  const [errors, setErrors] = useState<Errors>({});
  const [rowError, setRowError] = useState<string>();
  const [notice, setNotice] = useState<"saved" | "unchanged">();
  const nameInput = useRef<HTMLInputElement>(null);
  const keepSelect = useRef<HTMLSelectElement>(null);
  const ids = {
    name: useId(),
    nameError: useId(),
    keep: useId(),
    keepHelp: useId(),
  };

  useEffect(() => {
    if (notice === undefined) return;
    const id = setTimeout(() => {
      setNotice(undefined);
    }, NOTICE_MS);
    return () => {
      clearTimeout(id);
    };
  }, [notice]);

  const focusFirst = (bad: Errors) => {
    const target: RefObject<HTMLElement | null> | undefined =
      bad.name !== undefined
        ? nameInput
        : bad.eventRetentionDays !== undefined
          ? keepSelect
          : undefined;
    target?.current?.focus();
  };

  const save = useMutation({
    mutationFn: (request: SettingsRequest) => updateSettings(request),
    onSuccess: (answer, request) => {
      queryClient.setQueryData(queryKeys.settings, answer);
      // What was saved now is the hub's value; the rest stays as edited.
      setDraft((d) => ({
        ...(request.name === undefined && d.name !== undefined
          ? { name: d.name }
          : {}),
        ...(request.eventRetentionDays === undefined &&
        d.eventRetentionDays !== undefined
          ? { eventRetentionDays: d.eventRetentionDays }
          : {}),
      }));
      setRowError(undefined);
      setErrors({});
      setNotice("saved");
      announce("Settings saved");
    },
    onError: async (error) => {
      const words = await forbidden(error);
      if (words !== undefined) {
        setRowError(words);
        announce(words);
        return;
      }
      if (
        error instanceof ApiError &&
        error.code === "settings_invalid" &&
        error.problem?.problems !== undefined
      ) {
        const bad: Errors = {};
        const rest: string[] = [];
        for (const problem of error.problem.problems) {
          const field = FIELD_POINTER[problem.at];
          if (field === undefined) rest.push(problem.message);
          else bad[field] ??= problem.message;
        }
        setErrors(bad);
        setRowError(rest.length === 0 ? undefined : rest.join(" "));
        focusFirst(bad);
        return;
      }
      setRowError(
        error instanceof NetworkError
          ? "Couldn't reach the hub. Try again."
          : `Couldn't save. ${problemTitle(error)}`,
      );
    },
  });
  const saving = save.isPending;

  const name = draft.name ?? settings.name;
  const keep = draft.eventRetentionDays ?? settings.eventRetentionDays;
  const lowering = keep < settings.eventRetentionDays;

  const submit = () => {
    if (saving) return;
    setRowError(undefined);
    const trimmed = name.trim();
    const bad: Errors = {};
    const problem = nameProblem(trimmed);
    if (problem !== undefined) bad.name = problem;
    setErrors(bad);
    if (Object.keys(bad).length > 0) {
      focusFirst(bad);
      return;
    }
    const request: SettingsRequest = {
      ...(trimmed !== settings.name && { name: trimmed }),
      ...(keep !== settings.eventRetentionDays && {
        eventRetentionDays: keep,
      }),
    };
    if (Object.keys(request).length === 0) {
      setNotice("unchanged");
      return;
    }
    setNotice(undefined);
    save.mutate(request);
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="flex flex-col gap-18"
    >
      <div className="grid grid-cols-1 gap-16 wide:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-6">
          <label htmlFor={ids.name} className="text-13 text-text-muted">
            Hub name
          </label>
          <input
            ref={nameInput}
            id={ids.name}
            type="text"
            value={name}
            maxLength={64}
            spellCheck={false}
            autoComplete="off"
            readOnly={saving}
            aria-invalid={errors.name !== undefined || undefined}
            aria-describedby={
              errors.name === undefined ? undefined : ids.nameError
            }
            onChange={(e) => {
              setDraft((d) => ({ ...d, name: e.target.value }));
              setErrors((x) => without(x, "name"));
            }}
            className={INPUT}
          />
          {errors.name !== undefined && (
            <p id={ids.nameError} className="m-0 text-12-5 text-status-danger">
              {errors.name}
            </p>
          )}
        </div>
        <PublicUrl url={settings.publicUrl} announce={announce} />
        <div className="flex min-w-0 flex-col gap-6">
          <label htmlFor={ids.keep} className="text-13 text-text-muted">
            Keep events for
          </label>
          <select
            ref={keepSelect}
            id={ids.keep}
            value={keep}
            aria-disabled={saving || undefined}
            aria-invalid={errors.eventRetentionDays !== undefined || undefined}
            aria-describedby={ids.keepHelp}
            onChange={(e) => {
              if (saving) return;
              setDraft((d) => ({
                ...d,
                eventRetentionDays: Number(
                  e.target.value,
                ) as EventRetentionDays,
              }));
              setErrors((x) => without(x, "eventRetentionDays"));
            }}
            className={INPUT}
          >
            {RETENTION.map((n) => (
              <option key={n} value={n}>
                {days(n)}
              </option>
            ))}
          </select>
          <p
            id={ids.keepHelp}
            className={`m-0 text-12-5 ${errors.eventRetentionDays !== undefined ? "text-status-danger" : lowering ? "text-status-warning" : "text-text-subtle"}`}
          >
            {errors.eventRetentionDays ??
              (lowering
                ? `Events older than ${days(keep)} will be deleted when you save. This can't be undone.`
                : "Events and call records older than this are deleted.")}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-10">
        <div
          role="alert"
          className="min-w-0 text-12-5 text-status-danger empty:hidden"
        >
          {rowError}
        </div>
        {notice === "saved" && (
          <span
            aria-hidden="true"
            className="animate-fade-in text-12-5 text-accent-fg motion-reduce:animate-none"
          >
            ✓ Saved
          </span>
        )}
        {notice === "unchanged" && (
          <span className="animate-fade-in text-12-5 text-text-muted motion-reduce:animate-none">
            No changes to save.
          </span>
        )}
        <button
          type="submit"
          aria-disabled={saving || undefined}
          className="focus-ring btn-lift h-field rounded-9 bg-accent-default px-18 text-14 font-semibold text-text-on-accent aria-disabled:cursor-progress"
        >
          {saving ? "Saving…" : "Save changes"}
        </button>
      </div>
    </form>
  );
}
