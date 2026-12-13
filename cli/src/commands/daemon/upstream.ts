// The local hub's link to a team hub as daemon status and daemon link show
// it (ADR-0035 §8, spec cli-link §2, §3): its state line, its fields, the
// shared apps, and its JSON. The words are copy.ts's.
import type { Upstream } from "@koopla/spec/types";
import { HubClient, TIMEOUTS, type CommandLine } from "../../hub/index.js";
import {
  CancelledError,
  type JsonObject,
  type Row,
  type Ui,
} from "../../kit/index.js";
import { OperatorTokenMissingError } from "../../operator.js";
import { localDaemon, type LocalDaemon } from "../../daemon/index.js";
import type { Context, FlagSpecs } from "../../router/index.js";
import { hostIn } from "../shared/link.js";
import { ago, lasted, until } from "../shared/time.js";
import {
  downFor,
  linkedFor,
  linkedLine,
  linkFields,
  nextTry,
  NOT_LINKED,
  NOT_LINKED_ADVICE,
  reconnectingLine,
  revokedWarning,
  SHARED_APPS,
  sharedAppDetail,
  sharedAs,
} from "./copy.js";

/** The local hub, running, with a client that acts as its operator. */
export interface LocalHub {
  readonly daemon: LocalDaemon;
  readonly client: HubClient;
}

/**
 * The local hub and its client, or undefined when it doesn't run: no
 * hub.json, or its process has gone (ADR-0032 §7). It is reached at
 * hub.json's address, with the token in its home.
 */
export async function localHubOf<F extends FlagSpecs>(
  ctx: Context<F>,
  command: CommandLine,
): Promise<LocalHub | undefined> {
  const daemon = await localDaemon(ctx);
  if (daemon === undefined) return undefined;
  if (daemon.token === undefined)
    throw new OperatorTokenMissingError("link the local hub");
  const client = new HubClient(daemon.state.url, {
    fetch: ctx.fetch,
    signal: ctx.signal,
    command,
    token: daemon.token,
  });
  return { daemon, client };
}

/** The local hub's requests' options: it is on this machine. */
export const LOCAL = { timeout: TIMEOUTS.read } as const;

/** The state line and the facts under it (spec cli-link §3). */
export function showLink(ui: Ui, state: Upstream, now: number): void {
  const host = state.hub === null ? undefined : hostIn(state.hub);
  const since = state.since === null ? undefined : Date.parse(state.since);
  if (state.state === "unlinked") {
    if (state.reason === "revoked")
      ui.warn(
        revokedWarning({
          host,
          hub: state.hub,
          link: state.link,
          when: since === undefined ? undefined : ago(since, now),
        }),
      );
    else ui.line("offline", NOT_LINKED, [NOT_LINKED_ADVICE], { spaced: true });
    return;
  }
  if (host === undefined || state.hub === null || state.link === null) return;
  const span = since === undefined ? undefined : lasted(since, now);
  if (state.state === "linked")
    ui.line("live", linkedLine(host, state.link), [linkedFor(span)], {
      spaced: true,
    });
  else
    ui.line(
      "offline",
      reconnectingLine(host, state.link),
      [
        downFor(span),
        ...(state.retryAt === null
          ? []
          : [nextTry(until(Date.parse(state.retryAt), now))]),
      ],
      { spaced: true },
    );
  ui.blank();
  ui.fields(
    linkFields({
      hub: state.hub,
      host,
      why: state.error?.detail,
      waiting: state.outbox.waiting,
      failed: state.outbox.failed,
    }),
  );
  showSharedApps(ui, state);
}

/** The Shared apps section, after a blank line, when any are shared. */
export function showSharedApps(ui: Ui, state: Upstream): void {
  if (state.apps.length === 0 || state.hub === null) return;
  const host = hostIn(state.hub);
  const rows: Row[] = [...state.apps].sort(byApp).map((app) => {
    const detail = sharedAppDetail(app.online, app.session, host);
    return {
      symbol: app.online && app.session ? "live" : "offline",
      cells: [app.app, sharedAs(app.as)],
      ...(detail === undefined ? {} : { details: [detail] }),
    };
  });
  ui.blank();
  ui.section(SHARED_APPS, rows, { flush: true });
}

/** The state in --json: Upstream in snake_case (spec cli-link §3.5). */
export function linkJson(state: Upstream): JsonObject {
  return {
    state: state.state,
    since: state.since,
    hub: state.hub,
    link: state.link,
    apps: [...state.apps].sort(byApp).map((app) => ({
      app: app.app,
      as: app.as,
      online: app.online,
      session: app.session,
    })),
    outbox: { waiting: state.outbox.waiting, failed: state.outbox.failed },
    reason: state.reason,
    error:
      state.error === null
        ? null
        : { code: state.error.code, detail: state.error.detail },
    retry_at: state.retryAt,
  };
}

/** Shared apps in id order, by code point, as the hub sorts them. */
function byApp(
  a: { readonly app: string },
  b: { readonly app: string },
): number {
  return a.app < b.app ? -1 : a.app > b.app ? 1 : 0;
}

/**
 * The local hub's link for daemon status, or undefined when it can't say:
 * a local hub from before links, or one that doesn't answer as it should.
 * Status changes nothing and never fails on it (spec cli-link §3).
 */
export async function linkOf(local: LocalHub): Promise<Upstream | undefined> {
  try {
    return await local.client.upstream(LOCAL);
  } catch (error) {
    if (error instanceof CancelledError) throw error;
    return undefined;
  }
}
