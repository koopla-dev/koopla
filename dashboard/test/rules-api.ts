// Builders for the Rules page's bodies (ADR-0022 §9, ADR-0026), and a fake
// of its endpoints. Each test sets the fake's state and answers, and reads
// the requests it got.
import type {
  EventPage,
  EventSummary,
  ManifestDetail,
  ManifestSummary,
  Problem,
  RuleDraft,
  RuleDraftRequest,
  RulePause,
  RulePreview,
  RuleRevision,
  RuleState,
} from "@koopla/spec/types";
import { iso, MIN, NOW } from "./data.js";

const digestOf = (n: number) => `sha256:${n.toString(16).padStart(64, "0")}`;

/** A running rule with no pauses, pins or held events, unless patched. */
export function aState(
  rule: string,
  patch: Partial<RuleState> = {},
): RuleState {
  return { rule, state: "running", pauses: [], pins: [], held: 0, ...patch };
}

/** invoicer v3.1.0 broke the rule; it last worked with v3.0.2. */
export function aContractPause(patch: Partial<RulePause> = {}): RulePause {
  return {
    cause: "contract",
    app: "invoicer",
    good: "3.0.2",
    broken: "3.1.0",
    findings: [
      {
        code: "field_removed",
        effect: "breaking",
        at: "/actions/create_invoice/input",
        path: ["billTo"],
        reason: "was removed",
        rules: [{ rule: "invoice-on-order", fields: ["billTo"] }],
      },
    ],
    at: iso(NOW - 20 * MIN),
    by: null,
    ...patch,
  };
}

/** A rule a contract paused, with 12 events waiting. */
export function pausedState(
  rule: string,
  patch: Partial<RuleState> = {},
): RuleState {
  return aState(rule, {
    state: "paused",
    pauses: [aContractPause()],
    held: 12,
    ...patch,
  });
}

/** A draft saved 10 minutes ago, current, of the deployed digest 0. */
export function aDraft(
  rule: string,
  definition: Record<string, unknown>,
  patch: Partial<RuleDraft> = {},
): RuleDraft {
  return {
    rule,
    source: `rules/${rule}.yaml`,
    base: digestOf(0),
    digest: digestOf(1),
    definition,
    savedAt: iso(NOW - 10 * MIN),
    stale: false,
    ...patch,
  };
}

/** A revision that changed the rule 2 hours ago from main@4f2a91c. */
export function aRevision(
  revision: number,
  patch: Partial<RuleRevision> = {},
): RuleRevision {
  return {
    revision,
    appliedAt: iso(NOW - 120 * MIN),
    commit: "main@4f2a91c",
    change: "changed",
    source: "rules/invoice-on-order.yaml",
    digest: digestOf(0),
    ...patch,
  };
}

/** A preview of invoice-on-order that passes, on a sample. */
export function aPreview(patch: Partial<RulePreview> = {}): RulePreview {
  return {
    against: {
      sample: "one",
      version: "2.4.0",
      payload: { customer: { email: "ada@example.com" }, total: 129 },
    },
    check: {
      change: "unchanged",
      from: "shop@2.4.0",
      to: "invoicer@3.0.2",
      fields: [],
      unchecked: [],
      problems: [],
    },
    run: {
      input: { billTo: "ada@example.com", amount: 129, currency: "EUR" },
      missing: [],
      problems: [],
    },
    ...patch,
  };
}

/** A version of an app's manifest, published days ago. */
export function aManifest(
  app: string,
  version: string,
  days: number,
  manifest: Record<string, unknown> = {},
): ManifestDetail {
  return {
    app,
    version,
    digest: digestOf(days),
    publishedAt: iso(NOW - days * 24 * 60 * MIN),
    actions: Object.keys(
      (manifest["actions"] as Record<string, unknown> | undefined) ?? {},
    ).length,
    events: Object.keys(
      (manifest["events"] as Record<string, unknown> | undefined) ?? {},
    ).length,
    manifest,
  };
}

/** A valid shop.order.paid event, received minutes ago. */
export function anEvent(id: string, minutes: number): EventSummary {
  return {
    id,
    app: "shop",
    event: "order.paid",
    receivedAt: iso(NOW - minutes * MIN),
    valid: true,
    status: "delivered",
    changes: 1,
    deliveries: [],
  };
}

export function problem(
  status: number,
  code: string,
  extra: Partial<Problem> = {},
): Response {
  return new Response(
    JSON.stringify({
      type: `https://koopla.dev/docs/errors/${code}`,
      title: code,
      status,
      detail: code,
      code,
      ...extra,
    } satisfies Problem),
    { status, headers: { "Content-Type": "application/problem+json" } },
  );
}

/** What one endpoint answers: a body, a problem, or nothing ever. */
export type Answer = Response | "never";

/** A preview request as the fake got it, and whether it was aborted. */
export interface PreviewCall {
  body: Record<string, unknown>;
  signal: AbortSignal | undefined;
}

/**
 * A fake of the Rules page's endpoints: rules/state, drafts, revisions,
 * preview, pause, resume, pins, manifests and the recent events.
 */
export class FakeRulesApi {
  states: RuleState[] = [];
  drafts: RuleDraft[] = [];
  revisions = new Map<string, RuleRevision[]>();
  manifests = new Map<string, ManifestDetail[]>();
  events: EventSummary[] = [];
  /** Answers each preview; a sample-based pass by default. */
  preview: (body: Record<string, unknown>) => Answer = () =>
    Response.json(aPreview());
  /** Answers PUT /api/v1/rule-drafts/{rule}, in order; then 200. */
  saveAnswers: Answer[] = [];
  /** Answers POST …/resume, in order; then 200. */
  resumeAnswers: Answer[] = [];
  /** Answers PUT …/pins/{app}, in order; then 200. */
  pinAnswers: Answer[] = [];
  readonly requests: string[] = [];
  readonly previews: PreviewCall[] = [];
  readonly saves: { rule: string; body: RuleDraftRequest }[] = [];

  readonly handle = (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    this.requests.push(`${method} ${url}`);
    const u = new URL(url, "http://hub");
    const path = u.pathname;
    const body = (): Record<string, unknown> =>
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
    const settle = (a: Answer) =>
      a === "never"
        ? new Promise<Response>(() => undefined)
        : Promise.resolve(a.clone());

    if (path === "/api/v1/rules/state")
      return settle(Response.json({ rules: this.states }));
    if (path === "/api/v1/rule-drafts" && method === "GET")
      return settle(Response.json({ drafts: this.drafts }));
    if (path === "/api/v1/rules/revisions")
      return settle(
        Response.json({
          revisions: this.revisions.get(u.searchParams.get("rule") ?? "") ?? [],
        }),
      );
    if (path === "/api/v1/rules/preview") {
      const b = body();
      this.previews.push({ body: b, signal: init?.signal ?? undefined });
      return settle(this.preview(b));
    }
    if (path === "/api/v1/events") {
      const page: EventPage = { events: this.events, next: null };
      return settle(Response.json(page));
    }
    const draft = /^\/api\/v1\/rule-drafts\/(.+)$/.exec(path)?.[1];
    if (draft !== undefined) {
      const rule = decodeURIComponent(draft);
      if (method === "DELETE") {
        this.drafts = this.drafts.filter((d) => d.rule !== rule);
        return settle(new Response(null, { status: 204 }));
      }
      const req = body() as unknown as RuleDraftRequest;
      this.saves.push({ rule, body: req });
      const next = this.saveAnswers.shift();
      if (next !== undefined) return settle(next);
      const saved = aDraft(rule, req.rule, {
        source: req.source,
        base: req.base,
        savedAt: iso(NOW),
      });
      this.drafts = [...this.drafts.filter((d) => d.rule !== rule), saved];
      return settle(Response.json(saved));
    }
    const action = /^\/api\/v1\/rules\/([^/]+)\/(pause|resume)$/.exec(path);
    if (action) {
      const rule = decodeURIComponent(action[1] ?? "");
      const next =
        action[2] === "resume" ? this.resumeAnswers.shift() : undefined;
      if (next !== undefined) return settle(next);
      return settle(Response.json(aState(rule)));
    }
    const pin = /^\/api\/v1\/rules\/([^/]+)\/pins\/([^/]+)$/.exec(path);
    if (pin) {
      const next = method === "PUT" ? this.pinAnswers.shift() : undefined;
      if (next !== undefined) return settle(next);
      return settle(Response.json(aState(decodeURIComponent(pin[1] ?? ""))));
    }
    const list = /^\/api\/v1\/apps\/([^/]+)\/manifests$/.exec(path)?.[1];
    if (list !== undefined)
      return settle(
        Response.json({
          manifests: (this.manifests.get(list) ?? []).map(
            (m): ManifestSummary => ({
              app: m.app,
              version: m.version,
              digest: m.digest,
              publishedAt: m.publishedAt,
              actions: m.actions,
              events: m.events,
            }),
          ),
        }),
      );
    const one = /^\/api\/v1\/apps\/([^/]+)\/manifests\/([^/]+)$/.exec(path);
    if (one) {
      const m = this.manifests
        .get(one[1] ?? "")
        ?.find((x) => x.version === one[2]);
      return settle(m ? Response.json(m) : problem(404, "manifest_not_found"));
    }
    return settle(
      problem(404, "not_found", { detail: `No ${method} ${url}.` }),
    );
  };
}
