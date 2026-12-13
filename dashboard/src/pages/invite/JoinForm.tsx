import { useId, useState, type RefObject, type SubmitEvent } from "react";
import { hasControlCharacter, NAME_PROBLEM, type Result } from "./copy.js";

/** The name field's longest value, as the hub's (ADR-0037 §3). */
const NAME_MAX = 80;

/**
 * The joining state (settings spec §5.2): the heading, a line on what Koopla
 * is, the name field and Join. Errors a retry can fix show here; the others
 * replace the form (InvitePage).
 */
export function JoinForm({
  heading,
  join,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  join: (name: string) => Promise<Result>;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [unreachable, setUnreachable] = useState<string>();
  const id = useId();
  const ids = {
    name: `${id}-name`,
    help: `${id}-help`,
    error: `${id}-error`,
  };

  const submit = async (e: SubmitEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    const trimmed = name.trim();
    if (hasControlCharacter(trimmed)) {
      setProblem(NAME_PROBLEM);
      return;
    }
    setBusy(true);
    setProblem(undefined);
    setUnreachable(undefined);
    const result = await join(trimmed);
    // Joined or refused: this form is gone.
    if (result.kind === "joined" || result.kind === "refused") return;
    setBusy(false);
    if (result.kind === "name") setProblem(result.message);
    else
      setUnreachable(
        result.kind === "network"
          ? "Couldn't reach the hub. Try again."
          : `Couldn't join: ${result.message}. Try again.`,
      );
  };

  return (
    <>
      <h1
        ref={heading}
        tabIndex={-1}
        className="m-0 text-24 font-semibold tracking--25 break-words outline-none"
      >
        You&apos;re invited to a Koopla hub
      </h1>
      <p className="m-0 mt-12 text-14 text-text-secondary">
        Koopla connects apps by rules kept in git. Join to see this hub&apos;s
        apps, rules and events.
      </p>
      <form
        noValidate
        aria-busy={busy}
        onSubmit={(e) => void submit(e)}
        className="mt-24 flex flex-col gap-18 rounded-16 border border-border-default bg-bg-surface p-22"
      >
        <div className="flex flex-col">
          <label htmlFor={ids.name} className="text-13 text-text-muted">
            Your name
          </label>
          <input
            id={ids.name}
            type="text"
            name="name"
            value={name}
            maxLength={NAME_MAX}
            autoComplete="name"
            // The name is the one thing to give here (settings spec §5.2).
            // eslint-disable-next-line jsx-a11y/no-autofocus -- see above
            autoFocus
            readOnly={busy}
            aria-invalid={problem === undefined ? undefined : true}
            aria-describedby={
              problem === undefined ? ids.help : `${ids.error} ${ids.help}`
            }
            onChange={(e) => {
              setName(e.target.value);
              setProblem(undefined);
            }}
            className={`focus-ring mt-6 h-field min-w-0 rounded-9 border bg-bg-canvas px-12 text-14 text-text-primary placeholder:text-text-subtle ${problem === undefined ? "border-border-field" : "border-status-danger"}`}
          />
          {problem !== undefined && (
            <p
              id={ids.error}
              role="alert"
              className="m-0 mt-6 text-12-5 text-status-danger"
            >
              {problem}
            </p>
          )}
          <p id={ids.help} className="m-0 mt-6 text-12-5 text-text-subtle">
            Shown to the other people on this hub. You can leave it empty.
          </p>
        </div>
        <div className="flex flex-col items-end gap-8">
          <button
            type="submit"
            aria-disabled={busy}
            className="focus-ring btn-lift h-field rounded-9 bg-accent-default px-18 text-14 font-semibold text-text-on-accent aria-disabled:cursor-progress"
          >
            {busy ? "Joining…" : "Join the hub"}
          </button>
          {unreachable !== undefined && (
            <p
              role="alert"
              className="m-0 self-stretch text-right text-12-5 text-status-danger"
            >
              {unreachable}
            </p>
          )}
        </div>
      </form>
    </>
  );
}
