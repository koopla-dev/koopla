import type { PairingCode } from "@koopla/spec/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { ApiError, NetworkError } from "../../api/errors.js";
import {
  createPairingCode,
  pairingCodeQuery,
  queryKeys,
} from "../../api/queries.js";
import { announceForbidden, Forbidden, useGuard } from "../roles/guard.js";
import { useCan } from "../roles/useYou.js";
import { roundDown, useClock } from "../../ui/clock.js";
import { Icon } from "../../ui/Icon.js";
import { hoursMinutes } from "../../ui/time.js";
import type { Announce } from "./announce.js";
import { CopyButton } from "./CopyButton.js";
import { copyShortcut, countdown, localExpiry, spelled } from "./format.js";
import { useShownCode, type ShownCode } from "./shownCode.js";

const DOTS = "KPL-•••-•••";
const SECOND = 1000;
const ONE_MINUTE = 60 * SECOND;

/** What the card shows (spec §2's table). Creating is a flag beside it. */
type CardState =
  | { kind: "none" }
  | { kind: "active"; code: ShownCode; left: number }
  | { kind: "used"; code: ShownCode; app: string; usedAt: string }
  | { kind: "expired"; code: ShownCode };

/**
 * The state of the shown code. The hub says when it was used, and a used
 * code stays used. It is expired once this browser's countdown reaches
 * 0:00, without waiting for the hub, or when the hub says so or no longer
 * has it (a laptop that slept).
 */
function cardState(
  code: ShownCode | undefined,
  status: PairingCode | undefined,
  gone: boolean,
  now: number,
): CardState {
  if (code === undefined) return { kind: "none" };
  if (status?.status === "used" && status.app && status.usedAt)
    return { kind: "used", code, app: status.app, usedAt: status.usedAt };
  const left = code.expiresAt - now;
  if (left <= 0 || gone || status?.status === "expired")
    return { kind: "expired", code };
  return { kind: "active", code, left };
}

type CreatedCode = PairingCode & { code: string };

async function create(): Promise<CreatedCode> {
  const body = await createPairingCode();
  if (body.code === undefined)
    throw new Error("The hub's answer has no code in it.");
  return { ...body, code: body.code };
}

function createError(err: unknown): string {
  if (err instanceof Forbidden) return err.message;
  if (err instanceof NetworkError) return "Couldn't reach the hub. Try again.";
  return `Couldn't create a code: ${err instanceof Error ? err.message : String(err)}`;
}

export interface PairCardProps {
  announce: Announce;
  /** The Create pairing code button, which the token table may focus. */
  buttonRef?: Ref<HTMLButtonElement>;
  /** Shows a Close button (Overview and Apps, BORG-404 spec §4). */
  onClose?: () => void;
  /** The h2, which takes focus when Apps opens the card. */
  headingRef?: Ref<HTMLHeadingElement>;
  /** The section's id, for the button that opens it. */
  id?: string;
}

/**
 * "Pair a new app" (Settings.dc.html; BORG-438 spec §2). Settings, Overview
 * and Apps show this one card (ADR-0012 §6). A viewer sees it without
 * Create pairing code, and its code field as on the board's empty card
 * (settings spec §6.2).
 */
export function PairCard({
  announce,
  buttonRef,
  onClose,
  headingRef,
  id,
}: PairCardProps) {
  const queryClient = useQueryClient();
  const guard = useGuard();
  const mayCreate = useCan()("editor");
  const [created, setShown] = useShownCode();
  // A code made before a demotion isn't shown to a viewer.
  const shown = mayCreate ? created : undefined;
  const status = useQuery({
    ...pairingCodeQuery(shown?.id ?? ""),
    enabled: shown !== undefined,
  });
  const gone =
    status.error instanceof ApiError &&
    status.error.code === "pairing_code_not_found";
  // Ticks each second while a code counts down; the state decides whether
  // it ticks, and the tick that reaches 0:00 ends it.
  const [ticking, setTicking] = useState(false);
  const now = useClock(SECOND, ticking);
  const state = cardState(shown, status.data, gone, now);
  if (ticking !== (state.kind === "active"))
    setTicking(state.kind === "active");

  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState<"code" | "command">();
  const codeText = useRef<HTMLParagraphElement>(null);
  const commandText = useRef<HTMLSpanElement>(null);

  const mutation = useMutation({
    mutationFn: () => guard(create),
    onSuccess: (body) => {
      const { code, ...withoutCode } = body;
      const received = roundDown(Date.now(), SECOND);
      const expiresAt = localExpiry(received, body);
      queryClient.setQueryData(queryKeys.pairingCode(body.id), withoutCode);
      setShown({
        id: body.id,
        code,
        expiresAt,
        lifetime: expiresAt - received,
      });
      setError(undefined);
      announce(
        `Pairing code ${spelled(code)} created. It expires in 10 minutes.`,
      );
    },
    onError: (err) => {
      announceForbidden(err, announce);
      setError(createError(err));
    },
  });

  useAnnouncements(state, announce);

  useEffect(() => {
    if (copied === undefined) return;
    const id = setTimeout(() => {
      setCopied(undefined);
    }, 1500);
    return () => {
      clearTimeout(id);
    };
  }, [copied]);

  const onCreate = () => {
    if (mutation.isPending) return;
    setError(undefined);
    mutation.mutate();
  };

  const copy = async (what: "code" | "command", text: string) => {
    setError(undefined);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      announce(what === "code" ? "Code copied" : "Command copied");
    } catch {
      // Plain HTTP on a LAN address has no clipboard: select the text instead.
      const target = what === "code" ? codeText.current : commandText.current;
      if (target) window.getSelection()?.selectAllChildren(target);
      setError(
        `Copy didn't work. The ${what} is selected: press ${copyShortcut(navigator.platform)}.`,
      );
    }
  };

  const active = state.kind === "active" ? state : undefined;
  const command = `koopla pair --code ${active?.code.code ?? DOTS}`;
  const buttonLabel = mutation.isPending
    ? "Creating…"
    : active
      ? "New code"
      : "Create pairing code";

  return (
    <section
      id={id}
      aria-labelledby="pair-heading"
      className="relative rounded-16 border border-border-default bg-bg-surface p-22"
    >
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close pairing panel"
          className="focus-ring absolute top-12 right-12 flex size-control items-center justify-center rounded-8 text-text-muted hover:bg-bg-hover hover:text-text-primary"
        >
          <Icon name="close" size={14} stroke={2} />
        </button>
      )}
      {/* With a Close button, the code box keeps clear of it. */}
      <div
        className={`flex flex-wrap items-center justify-between gap-20 ${onClose ? "pr-32" : ""}`}
      >
        <div className="max-w-pair-text min-w-0">
          <h2
            id="pair-heading"
            ref={headingRef}
            tabIndex={-1}
            className="m-0 text-16 font-semibold outline-none"
          >
            Pair a new app
          </h2>
          <p className="m-0 mt-8 text-13-5 leading-160 text-text-muted">
            Create a one-time code, then run this in the app's folder. The app
            gets its own token and connects by itself from then on.
          </p>
          <p className="m-0 mt-12 inline-flex max-w-full items-center gap-8 rounded-8 border border-border-row bg-bg-canvas px-12 py-8 font-mono text-12-5">
            <span className="min-w-0 break-all">
              <span aria-hidden="true" className="text-accent-fg">
                ${" "}
              </span>
              <span ref={commandText}>{command}</span>
            </span>
            {/* Inside the pill's line height, so the pill keeps its size. */}
            {active && (
              <span className="-my-5 flex">
                <CopyButton
                  label="Copy command"
                  copied={copied === "command"}
                  onCopy={() => void copy("command", command)}
                />
              </span>
            )}
          </p>
        </div>
        <div className="flex w-full flex-col gap-8 wide:w-pair-code">
          <CodeBox state={state} codeText={codeText}>
            {active && (
              <CopyButton
                label="Copy code"
                copied={copied === "code"}
                onCopy={() => void copy("code", active.code.code)}
              />
            )}
          </CodeBox>
          {mayCreate && (
            <button
              ref={buttonRef}
              type="button"
              onClick={onCreate}
              aria-disabled={mutation.isPending || undefined}
              className="focus-ring h-pair-button rounded-9 bg-accent-default text-13 font-semibold text-text-on-accent transition duration-200 hover:brightness-110 aria-disabled:cursor-progress"
            >
              {buttonLabel}
            </button>
          )}
          <div
            role="alert"
            className="text-12 text-status-danger empty:sr-only"
          >
            {error}
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * The live region's words when the code's state changes (spec §5): one
 * minute left, used, expired. Nothing on mount, so coming back to the page
 * says nothing.
 */
function useAnnouncements(state: CardState, announce: Announce) {
  const id = state.kind === "none" ? undefined : state.code.id;
  const lastMinute = state.kind === "active" && state.left <= ONE_MINUTE;
  const seen = useRef({ id, kind: state.kind, lastMinute });
  useEffect(() => {
    const before = seen.current;
    seen.current = { id, kind: state.kind, lastMinute };
    if (id === undefined || before.id !== id) return;
    if (state.kind === "used" && before.kind !== "used") {
      announce(`${state.app} paired. Its token is in the list.`);
    } else if (state.kind === "expired" && before.kind !== "expired") {
      announce("The pairing code expired.");
    } else if (lastMinute && !before.lastMinute) {
      announce("The pairing code expires in 1 minute.");
    }
  }, [announce, id, state, lastMinute]);
}

interface CodeBoxProps {
  state: CardState;
  codeText: RefObject<HTMLParagraphElement | null>;
  /** The Copy code button, while the code is active. */
  children?: ReactNode;
}

/** The code, its status line and the countdown bar (spec §2's table). */
function CodeBox({ state, codeText, children }: CodeBoxProps) {
  const border =
    state.kind === "active" ? "border-accent-fg/88" : "border-border-control";
  return (
    <div
      className={`flex flex-col items-center gap-5 rounded-10 border bg-bg-canvas px-14 py-10 transition-colors duration-300 ${border}`}
    >
      {state.kind === "none" ? (
        <>
          <p
            aria-hidden="true"
            className="m-0 font-mono text-18 tracking-100 text-border-hover"
          >
            {DOTS}
          </p>
          <span className="sr-only">No code yet</span>
        </>
      ) : (
        <div className="flex items-center gap-6">
          <p
            ref={codeText}
            className={`m-0 font-mono text-18 tracking-100 select-all ${codeColour(state.kind)}`}
          >
            {state.code.code}
          </p>
          {children}
        </div>
      )}
      <StatusLine state={state} />
    </div>
  );
}

function codeColour(kind: CardState["kind"]): string {
  switch (kind) {
    case "active":
    case "none":
      return "text-text-primary";
    case "used":
      return "text-text-muted";
    case "expired":
      return "text-text-subtle line-through";
  }
}

function StatusLine({ state }: { state: CardState }) {
  switch (state.kind) {
    case "none":
      return null;
    case "active":
      return (
        <>
          <p className="m-0 text-12 text-text-muted">
            Expires in{" "}
            <span className="font-mono text-text-primary">
              {countdown(state.left)}
            </span>{" "}
            · single use
          </p>
          <div
            aria-hidden="true"
            className="h-2 w-full overflow-hidden rounded-1 bg-bg-control"
          >
            <div
              className="h-full origin-left bg-accent-fg transition-transform duration-1000 ease-linear motion-reduce:transition-none"
              style={{
                transform: `scaleX(${(state.left / state.code.lifetime).toFixed(4)})`,
              }}
            />
          </div>
        </>
      );
    case "used":
      return (
        <p className="m-0 text-12 text-text-muted">
          <span aria-hidden="true" className="text-accent-fg">
            ✓{" "}
          </span>
          Used by {state.app} at {hoursMinutes(Date.parse(state.usedAt))}
        </p>
      );
    case "expired":
      return (
        <p className="m-0 text-12 text-text-muted">
          Expired. Create a new code.
        </p>
      );
  }
}
