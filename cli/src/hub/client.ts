// HubClient: one fetch per call, with a timeout over the whole request
// (ADR-0016 §3). The only code that turns a network failure into
// HubUnreachableError. Nothing is retried.
import type {
  App,
  AppCheck,
  AppList,
  AuditVerification,
  ContractCheck,
  EventDetail,
  EventPage,
  EventQuery,
  EventStats,
  EventStatsQuery,
  Hub,
  LinkList,
  ManifestDetail,
  ManifestPairingRequest,
  McpPairingRequest,
  McpSync,
  Pairing,
  PairingPending,
  PairingCode,
  PairingRequest,
  Problem,
  Replay,
  ReplayPlan,
  ReplayRequest,
  ReplayStarted,
  RuleDrafts,
  RulePlan,
  RulePreview,
  RulePreviewRequest1,
  RuleSet,
  RuleSetRequest,
  RuleStates,
  SignInLink,
  Upstream,
  UpstreamRequest,
  UpstreamUnlinked,
} from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import {
  CancelledError,
  HubUnreachableError,
  type CliError,
  type JsonObject,
  type Unreachable,
  type UnreachableContext,
} from "../kit/index.js";
import type { Fetch } from "../router/index.js";
import {
  type CommandLine,
  commandName,
  ForbiddenError,
  HubError,
  HubProblemError,
  ManifestRefusedError,
  mcpArgv,
  NotAHubError,
  pairingError,
  replayError,
  rulesError,
  TokenRefusedError,
} from "./errors.js";
import { StreamDecoder, type StreamEvent } from "./stream.js";

/** The timeouts of ADR-0016 §3, in milliseconds. */
export const TIMEOUTS = {
  /** The probe of http://localhost:7400. */
  localProbe: 1000,
  /** The probe of an address from a flag, the environment or an answer. */
  probe: 5000,
  /** POST /api/v1/pairings. */
  exchange: 30_000,
  /** An operator's GET, such as GET /api/v1/rules (ADR-0017 §2). */
  read: 10_000,
  /** POST /api/v1/rules/plan and PUT /api/v1/rules. */
  rules: 30_000,
  /** GET /api/v1/audit/verify, which reads the whole log (ADR-0019 §5). */
  audit: 60_000,
  /** POST /api/v1/manifests/check (ADR-0021 §4.1). */
  check: 30_000,
  /** POST /api/v1/replays/plan and POST /api/v1/replays (ADR-0024 §10). */
  replay: 30_000,
  /**
   * PUT and DELETE /api/v1/upstream: the local hub asks the team hub in
   * turn, and an unlink sends waiting events for up to 30 s (ADR-0035 §7).
   */
  link: 45_000,
  /** GET /api/v1/stream's headers: the body then runs until it ends. */
  stream: 5000,
} as const;

/** The operator's reads that answer 200 with one definition. */
type ReadDef =
  | "Hub"
  | "RuleSet"
  | "RuleDrafts"
  | "AuditVerification"
  | "App"
  | "AppList"
  | "AppCheck"
  | "ManifestDetail"
  | "EventDetail"
  | "EventPage"
  | "EventStats"
  | "RuleStates";

export interface ClientOptions {
  readonly fetch: Fetch;
  /** The run's signal: Ctrl-C aborts the request and ends in CancelledError. */
  readonly signal: AbortSignal;
  /** The koopla command using the client, for errors' copy: "pair". */
  readonly command: CommandLine;
  /** The operator's or app's token, sent as a bearer token on every request. */
  readonly token?: string;
}

export interface RequestOptions {
  readonly timeout: number;
  /** What the command says about an address that doesn't answer. */
  readonly unreachable?: (reason: Unreachable) => UnreachableContext;
}

/** What pair knows when it sends a code. */
export interface Exchange<R extends PairingRequest = PairingRequest> {
  readonly request: R;
  /** The code in its canonical form, for errors: KPL-7Q4-M2X. */
  readonly code: string;
  readonly app: string;
  /** koopla.json's version; an MCP server's is the hub's to pick. */
  readonly version?: string;
}

/** A manifest pairing's 201: it holds the token's secret. */
export type ManifestPairing = Pairing & { readonly secret: string };

/** An MCP pairing's 201: no secret, and the sync that published the tools. */
export type McpPairing = Omit<Pairing, "secret"> & { readonly mcp: McpSync };

export class HubClient {
  constructor(
    /** The normalised address, such as http://localhost:7400. */
    readonly hub: string,
    private readonly options: ClientOptions,
  ) {}

  /**
   * Checks that a Koopla hub answers: GET /api/v1/hub with no credential
   * must be a 401 unauthenticated problem (ADR-0016 §2). Fails with
   * HubUnreachableError or NotAHubError.
   */
  async probe(options: RequestOptions): Promise<void> {
    const response = await this.send("/api/v1/hub", { method: "GET" }, options);
    const redirect = redirectOf(response, this.hub);
    if (redirect !== undefined)
      throw new NotAHubError(
        this.hub,
        { kind: "redirect", to: redirect },
        this.options.command,
      );
    const body = await this.read(response, options);
    if (
      response.status !== 401 ||
      problemOf(body)?.code !== "unauthenticated"
    ) {
      throw new NotAHubError(
        this.hub,
        { kind: "status", status: response.status },
        this.options.command,
      );
    }
  }

  /**
   * Trades a pairing code for an app token, publishing the manifest
   * (ADR-0007 §4), or the tools of the MCP server the request names
   * (ADR-0025 §7). Fails with the CliErrors of hub/errors.ts, or with
   * ManifestRefusedError when the hub refuses the manifest.
   */
  async pair(
    exchange: Exchange<ManifestPairingRequest>,
    options: RequestOptions,
  ): Promise<ManifestPairing>;
  async pair(
    exchange: Exchange<McpPairingRequest>,
    options: RequestOptions,
  ): Promise<McpPairing>;
  async pair(
    exchange: Exchange,
    options: RequestOptions,
  ): Promise<ManifestPairing | McpPairing> {
    return this.exchange(exchange, options, false);
  }

  /**
   * Pairs an MCP server that the hub signs in to with OAuth (ADR-0034 §6):
   * mcp.oauth {} starts the sign-in, { consent } asks how it stands. The
   * Pairing once the hub has it, or the PairingPending of a 202 while it
   * waits. Fails as pair does, and with OAuthUnavailableError and
   * ConsentFailedError.
   */
  async signIn(
    exchange: Exchange<McpPairingRequest>,
    options: RequestOptions,
  ): Promise<McpPairing | PairingPending> {
    return (await this.exchange(exchange, options, true)) as
      McpPairing | PairingPending;
  }

  /** POST /api/v1/pairings; a 202 PairingPending only when pending. */
  private async exchange(
    exchange: Exchange,
    options: RequestOptions,
    pending: false,
  ): Promise<ManifestPairing | McpPairing>;
  private async exchange(
    exchange: Exchange,
    options: RequestOptions,
    pending: true,
  ): Promise<ManifestPairing | McpPairing | PairingPending>;
  private async exchange(
    exchange: Exchange,
    options: RequestOptions,
    pending: boolean,
  ): Promise<ManifestPairing | McpPairing | PairingPending> {
    const response = await this.send(
      "/api/v1/pairings",
      { method: "POST", body: JSON.stringify(exchange.request) },
      options,
    );
    const server =
      "mcp" in exchange.request ? exchange.request.mcp.url : undefined;
    // An MCP pairing runs again with its address and app id (spec cli-pair §9.4).
    const again: CommandLine =
      server === undefined
        ? this.options.command
        : {
            name: commandName(this.options.command),
            argv: mcpArgv({ server, app: exchange.app }),
          };
    const failed = (code: string, detail: string): HubError =>
      new HubError(
        `The hub couldn't pair ${exchange.app}`,
        { code, detail },
        again,
      );
    const redirect = redirectOf(response, this.hub);
    if (redirect !== undefined)
      throw new NotAHubError(
        this.hub,
        { kind: "redirect", to: redirect },
        again,
      );
    const body = await this.read(response, options);
    if (response.status === 201) {
      const pairing = body as Pairing;
      // The schema allows either form: the answer must be the one asked for.
      const form = server === undefined ? "secret" : "mcp";
      if (checkHubAPI("Pairing", body).length > 0 || !(form in pairing))
        throw failed(
          "response_invalid",
          server === undefined
            ? "Its answer isn't a pairing koopla can read, so the token can't be saved."
            : "Its answer isn't an MCP pairing koopla can read.",
        );
      return pairing as ManifestPairing | McpPairing;
    }
    if (pending && response.status === 202) {
      if (checkHubAPI("PairingPending", body).length > 0)
        throw failed(
          "response_invalid",
          "Its answer isn't a sign-in koopla can read.",
        );
      return body as PairingPending;
    }
    const problem = problemOf(body);
    if (problem === undefined)
      throw failed(
        `http_${String(response.status)}`,
        `It answered ${String(response.status)} without a problem.`,
      );
    throw pairingError(problem, {
      hub: this.hub,
      code: exchange.code,
      app: exchange.app,
      version: exchange.version,
      server,
      retryAfter: retryAfterOf(response),
      command: this.options.command,
      signIn: pending,
    });
  }

  /**
   * POST /api/v1/pairing-codes as the operator, with the default scopes: a
   * code for one pairing, as Settings › Pairing makes (ADR-0032 §7). Fails
   * with TokenRefusedError on 401 unauthenticated.
   */
  async createPairingCode(options: RequestOptions): Promise<string> {
    const response = await this.send(
      "/api/v1/pairing-codes",
      { method: "POST", body: "{}" },
      options,
    );
    this.refuseRedirect(response);
    const body = await this.read(response, options);
    const code =
      response.status === 201 && checkHubAPI("PairingCode", body).length === 0
        ? (body as PairingCode).code
        : undefined;
    if (code !== undefined) return code;
    if (problemOf(body)?.code === "unauthenticated")
      throw new TokenRefusedError(this.hub);
    throw this.problemError(
      response,
      body,
      "The hub couldn't make a pairing code",
    );
  }

  /**
   * GET /api/v1/hub as the operator: the hub's name. The first request of a
   * rules command, so it also tells a hub from anything else (ADR-0017 §2).
   * Fails with TokenRefusedError on 401 unauthenticated, and NotAHubError
   * for any other answer that isn't a Hub.
   */
  async hubInfo(options: RequestOptions): Promise<Hub> {
    const body = await this.operatorGet("/api/v1/hub", "Hub", options, true);
    return body as Hub;
  }

  /** GET /api/v1/rules: the active rule set. */
  async activeRules(options: RequestOptions): Promise<RuleSet> {
    return (await this.operatorGet(
      "/api/v1/rules",
      "RuleSet",
      options,
    )) as RuleSet;
  }

  /**
   * GET /api/v1/rule-drafts: every draft saved in the dashboard (ADR-0026
   * §2). failed titles a problem the hub answers with.
   */
  async ruleDrafts(
    options: RequestOptions & { readonly failed: string },
  ): Promise<RuleDrafts> {
    return (await this.operatorGet(
      "/api/v1/rule-drafts",
      "RuleDrafts",
      options,
      false,
      options.failed,
    )) as RuleDrafts;
  }

  /**
   * GET /api/v1/audit/verify: the hub checks its audit log's hash chain
   * (ADR-0019 §5). failed titles a problem the hub answers with.
   */
  async auditVerify(
    options: RequestOptions & { readonly failed: string },
  ): Promise<AuditVerification> {
    return (await this.operatorGet(
      "/api/v1/audit/verify",
      "AuditVerification",
      options,
      false,
      options.failed,
    )) as AuditVerification;
  }

  /**
   * POST /api/v1/manifests/check: what publishing the manifest would do,
   * with nothing stored (ADR-0021 §1). The first and only request of
   * koopla test, so it also tells a hub from anything else. Fails with
   * TokenRefusedError, ForbiddenError or ManifestRefusedError for the
   * problems the command words itself, NotAHubError for an answer no hub
   * gives, and HubError for any other problem, titled failed.
   */
  async check(
    manifest: JsonObject,
    options: RequestOptions & { readonly failed: string },
  ): Promise<ContractCheck> {
    const response = await this.send(
      "/api/v1/manifests/check",
      { method: "POST", body: JSON.stringify(manifest) },
      options,
    );
    this.refuseRedirect(response);
    const body = await this.read(response, options);
    if (response.status === 200 && body !== undefined) {
      if (checkHubAPI("ContractCheck", body).length > 0)
        throw new HubError(
          options.failed,
          {
            code: "response_invalid",
            detail: "Its answer isn't a check koopla can read.",
          },
          this.options.command,
        );
      return body as ContractCheck;
    }
    const problem = problemOf(body);
    if (problem === undefined)
      throw new NotAHubError(
        this.hub,
        { kind: "status", status: response.status },
        this.options.command,
      );
    switch (problem.code) {
      case "unauthenticated":
        throw new TokenRefusedError(this.hub);
      case "forbidden":
        throw new ForbiddenError(problem.scope, problem.app);
      case "manifest_invalid":
        throw new ManifestRefusedError(problem.problems ?? []);
    }
    throw new HubError(options.failed, problem, this.options.command);
  }

  /** GET /api/v1/rules/revisions/{revision}: one revision, 0 the empty one. */
  async ruleRevision(
    revision: number,
    options: RequestOptions,
  ): Promise<RuleSet> {
    return (await this.operatorGet(
      `/api/v1/rules/revisions/${String(revision)}`,
      "RuleSet",
      options,
    )) as RuleSet;
  }

  /**
   * POST /api/v1/rules/plan, or PUT /api/v1/rules when apply is set. Fails
   * with RulesRefusedError, RulesConflictError or TokenRefusedError for the
   * problems a command words itself, and HubError for any other.
   */
  async rules(
    request: RuleSetRequest,
    apply: boolean,
    options: RequestOptions & { readonly failed: string },
  ): Promise<RulePlan> {
    const response = await this.send(
      apply ? "/api/v1/rules" : "/api/v1/rules/plan",
      { method: apply ? "PUT" : "POST", body: JSON.stringify(request) },
      options,
    );
    this.refuseRedirect(response);
    const body = await this.read(response, options);
    if (response.status === 200) {
      if (checkHubAPI("RulePlan", body).length > 0)
        throw new HubError(
          options.failed,
          {
            code: "response_invalid",
            detail: "Its answer isn't a plan koopla can read.",
          },
          this.options.command,
        );
      return body as RulePlan;
    }
    throw this.problemError(response, body, options.failed);
  }

  /** GET /api/v1/events/{id}: one event with its deliveries. */
  async event(id: string, options: RequestOptions): Promise<EventDetail> {
    return (await this.operatorGet(
      `/api/v1/events/${encodeURIComponent(id)}`,
      "EventDetail",
      options,
      false,
      "The hub couldn't read the event",
    )) as EventDetail;
  }

  /** GET /api/v1/apps as the operator: every app the hub has. */
  async apps(options: RequestOptions): Promise<AppList> {
    return (await this.operatorGet(
      "/api/v1/apps",
      "AppList",
      options,
      false,
      "The hub couldn't list its apps",
    )) as AppList;
  }

  /**
   * GET /api/v1/upstream: a local hub's link to a team hub (ADR-0035 §8),
   * or undefined from a hub without the route, which answers 404
   * not_found: a team hub, or a local hub from before links.
   */
  async upstream(options: RequestOptions): Promise<Upstream | undefined> {
    const answer = await this.ask(
      "/api/v1/upstream",
      { method: "GET" },
      200,
      "Upstream",
      options,
    );
    if (answer.ok) return answer.body as Upstream;
    if (answer.problem.code === "not_found") return undefined;
    throw this.answerError(
      answer,
      "The local hub couldn't say how it's linked",
    );
  }

  /**
   * PUT /api/v1/upstream: links, gives the link a new token, or changes the
   * shared apps (ADR-0035 §8). A problem, the team hub's own included,
   * fails with HubProblemError for the command to word.
   */
  async setUpstream(
    request: UpstreamRequest,
    options: RequestOptions,
  ): Promise<Upstream> {
    const answer = await this.ask(
      "/api/v1/upstream",
      { method: "PUT", body: JSON.stringify(request) },
      200,
      "Upstream",
      options,
    );
    if (answer.ok) return answer.body as Upstream;
    throw this.answerError(answer, "The local hub couldn't link");
  }

  /** DELETE /api/v1/upstream: unlinks (ADR-0035 §7), failing as setUpstream. */
  async unlink(
    force: boolean,
    options: RequestOptions,
  ): Promise<UpstreamUnlinked> {
    const answer = await this.ask(
      force ? "/api/v1/upstream?force=true" : "/api/v1/upstream",
      { method: "DELETE" },
      200,
      "UpstreamUnlinked",
      options,
    );
    if (answer.ok) return answer.body as UpstreamUnlinked;
    throw this.answerError(answer, "The local hub couldn't unlink");
  }

  /**
   * POST /api/v1/pairing-codes with a link's name: a link code (ADR-0035
   * §4). A problem fails with HubProblemError.
   */
  async createLinkCode(
    link: string,
    options: RequestOptions,
  ): Promise<PairingCode> {
    const answer = await this.ask(
      "/api/v1/pairing-codes",
      { method: "POST", body: JSON.stringify({ link }) },
      201,
      "PairingCode",
      options,
    );
    if (answer.ok) return answer.body as PairingCode;
    throw this.answerError(answer, "The hub couldn't make a link code");
  }

  /**
   * GET /api/v1/links: every link with an active token (ADR-0035 §4), or
   * undefined from a hub older than links, which answers 404 not_found.
   */
  async links(options: RequestOptions): Promise<LinkList | undefined> {
    const answer = await this.ask(
      "/api/v1/links",
      { method: "GET" },
      200,
      "LinkList",
      options,
    );
    if (answer.ok) return answer.body as LinkList;
    if (answer.problem.code === "not_found") return undefined;
    throw this.answerError(answer, "The hub couldn't list its links");
  }

  /**
   * DELETE /api/v1/links/{name}: revokes the link's tokens, 204 also when
   * they already were. link_not_found fails with HubProblemError.
   */
  async revokeLink(name: string, options: RequestOptions): Promise<void> {
    const answer = await this.ask(
      `/api/v1/links/${encodeURIComponent(name)}`,
      { method: "DELETE" },
      204,
      undefined,
      options,
    );
    if (answer.ok) return;
    throw this.answerError(answer, "The hub couldn't revoke the link");
  }

  /**
   * One request whose success is status with a body of def, if any. A 401
   * fails with TokenRefusedError and a redirect with NotAHubError; anything
   * else that isn't the success comes back as its problem, or fails with
   * HubError when it isn't one.
   */
  private async ask(
    path: string,
    init: {
      readonly method: "GET" | "POST" | "PUT" | "DELETE";
      readonly body?: string;
    },
    status: number,
    def: HubAPIDef | undefined,
    options: RequestOptions,
  ): Promise<
    | { readonly ok: true; readonly body: unknown }
    | {
        readonly ok: false;
        readonly status: number;
        readonly problem: Problem;
        readonly retryAfter: number | undefined;
      }
  > {
    const response = await this.send(path, init, options);
    this.refuseRedirect(response);
    const body = await this.read(response, options);
    if (response.status === status) {
      if (def === undefined || checkHubAPI(def, body).length === 0)
        return { ok: true, body };
      throw new HubError(
        "The hub answered something koopla can't read",
        {
          code: "response_invalid",
          detail: `Its answer to ${init.method} ${path} isn't a ${def}.`,
        },
        this.options.command,
      );
    }
    const problem = problemOf(body);
    if (problem?.code === "unauthenticated")
      throw new TokenRefusedError(this.hub);
    if (problem === undefined)
      throw new HubError(
        "The hub answered something koopla can't read",
        {
          code: `http_${String(response.status)}`,
          detail: `It answered ${String(response.status)} without a problem.`,
        },
        this.options.command,
      );
    return {
      ok: false,
      status: response.status,
      problem,
      retryAfter: retryAfterOf(response),
    };
  }

  /** A problem the command words itself. */
  private answerError(
    answer: {
      readonly status: number;
      readonly problem: Problem;
      readonly retryAfter: number | undefined;
    },
    title: string,
  ): HubProblemError {
    return new HubProblemError(
      title,
      answer.problem,
      answer.status,
      answer.retryAfter,
    );
  }

  /** GET /api/v1/apps/{app}: one app, with its presence. */
  async app(id: string, options: RequestOptions): Promise<App> {
    return (await this.operatorGet(
      `/api/v1/apps/${encodeURIComponent(id)}`,
      "App",
      options,
      false,
      "The hub couldn't read the app",
    )) as App;
  }

  /** GET /api/v1/apps/{app}/check: its current version against the one before. */
  async appCheck(app: string, options: RequestOptions): Promise<AppCheck> {
    return (await this.operatorGet(
      `/api/v1/apps/${encodeURIComponent(app)}/check`,
      "AppCheck",
      options,
      false,
      "The hub couldn't check the app",
    )) as AppCheck;
  }

  /** GET /api/v1/apps/{app}/manifests/{version}: one version, with its document. */
  async manifest(
    app: string,
    version: string,
    options: RequestOptions,
  ): Promise<ManifestDetail> {
    return (await this.operatorGet(
      `/api/v1/apps/${encodeURIComponent(app)}/manifests/${encodeURIComponent(version)}`,
      "ManifestDetail",
      options,
      false,
      "The hub couldn't read the manifest",
    )) as ManifestDetail;
  }

  /**
   * GET /api/v1/events: a page of events, newest first, such as the newest
   * 200 after a gap, or the newest a rule listens for ({ on, limit: 1 }).
   */
  async events(query: EventQuery, options: RequestOptions): Promise<EventPage> {
    return (await this.operatorGet(
      `/api/v1/events${queryOf(query)}`,
      "EventPage",
      options,
      false,
      "The hub couldn't list its events",
    )) as EventPage;
  }

  /** GET /api/v1/event-stats: how many events, and of those failed, in range. */
  async eventStats(
    query: EventStatsQuery,
    options: RequestOptions,
  ): Promise<EventStats> {
    return (await this.operatorGet(
      `/api/v1/event-stats${queryOf(query)}`,
      "EventStats",
      options,
      false,
      "The hub couldn't count its events",
    )) as EventStats;
  }

  /** GET /api/v1/rules/state: whether each active rule runs, and why not. */
  async ruleStates(options: RequestOptions): Promise<RuleStates> {
    return (await this.operatorGet(
      "/api/v1/rules/state",
      "RuleStates",
      options,
    )) as RuleStates;
  }

  /**
   * POST /api/v1/rules/preview: the hub's check of one rule and its map on
   * an event, sending nothing (ADR-0026 §4). Fails as rules() does.
   */
  async previewRule(
    request: RulePreviewRequest1,
    options: RequestOptions & { readonly failed: string },
  ): Promise<RulePreview> {
    return (await this.created(
      "/api/v1/rules/preview",
      200,
      "RulePreview",
      request,
      options,
    )) as RulePreview;
  }

  /**
   * POST /api/v1/sign-in-links: a secret that signs a browser in to the
   * dashboard once, within 60 seconds (ADR-0036 §9). Never printed.
   */
  async signInLink(
    options: RequestOptions & { readonly failed: string },
  ): Promise<SignInLink> {
    return (await this.created(
      "/api/v1/sign-in-links",
      201,
      "SignInLink",
      {},
      options,
    )) as SignInLink;
  }

  /**
   * GET /api/v1/stream: the live stream, as messages until the hub ends it
   * or signal aborts, when the iteration simply ends (ADR-0036 §5). Only
   * waiting for the headers has a timeout. Fails as the operator's reads
   * do, and with HubUnreachableError when the body breaks off.
   */
  async stream(
    signal: AbortSignal,
    options: RequestOptions,
  ): Promise<AsyncIterable<StreamEvent>> {
    const connected = new AbortController();
    const headers = AbortSignal.timeout(options.timeout);
    const onTimeout = (): void => {
      connected.abort(headers.reason);
    };
    headers.addEventListener("abort", onTimeout, { once: true });
    const ended = AbortSignal.any([
      this.options.signal,
      signal,
      connected.signal,
    ]);
    let response: Response;
    try {
      response = await this.options.fetch(`${this.hub}/api/v1/stream`, {
        method: "GET",
        headers: {
          accept: "text/event-stream",
          ...(this.options.token === undefined
            ? {}
            : { authorization: `Bearer ${this.options.token}` }),
        },
        redirect: "manual",
        signal: ended,
      });
    } catch (error) {
      throw this.failure(error, options);
    } finally {
      headers.removeEventListener("abort", onTimeout);
    }
    this.refuseRedirect(response);
    if (response.status !== 200 || response.body === null) {
      const body = await this.read(response, options);
      if (problemOf(body)?.code === "unauthenticated")
        throw new TokenRefusedError(this.hub);
      throw this.problemError(response, body, "The hub refused its stream");
    }
    return this.messages(response.body, ended, options);
  }

  private async *messages(
    body: ReadableStream<Uint8Array>,
    ended: AbortSignal,
    options: RequestOptions,
  ): AsyncGenerator<StreamEvent> {
    const reader = body.getReader();
    const decoder = new StreamDecoder();
    // A pending read ends at once, whatever the fetch does with the signal.
    const cancel = (): void => {
      void reader.cancel().catch(() => undefined);
    };
    ended.addEventListener("abort", cancel, { once: true });
    try {
      for (;;) {
        let read: Awaited<ReturnType<typeof reader.read>>;
        try {
          read = await reader.read();
        } catch (error) {
          if (ended.aborted && !this.options.signal.aborted) return;
          throw this.failure(error, options);
        }
        if (this.options.signal.aborted)
          throw this.failure(this.options.signal.reason, options);
        if (read.done || ended.aborted) return;
        yield* decoder.push(read.value);
      }
    } finally {
      ended.removeEventListener("abort", cancel);
      reader.releaseLock();
    }
  }

  /** A POST whose success is status with one definition, failing as rules() does. */
  private async created(
    path: string,
    status: 200 | 201,
    def: "RulePreview" | "SignInLink",
    request: object,
    options: RequestOptions & { readonly failed: string },
  ): Promise<unknown> {
    const response = await this.send(
      path,
      { method: "POST", body: JSON.stringify(request) },
      options,
    );
    this.refuseRedirect(response);
    const body = await this.read(response, options);
    if (response.status === status) {
      if (checkHubAPI(def, body).length > 0)
        throw new HubError(
          options.failed,
          {
            code: "response_invalid",
            detail: "Its answer isn't one koopla can read.",
          },
          this.options.command,
        );
      return body;
    }
    throw this.problemError(response, body, options.failed);
  }

  /**
   * POST /api/v1/replays/plan: what a replay would take (ADR-0024 §9). Fails
   * with ReplayRefusedError or TokenRefusedError for the problems a command
   * words itself, and HubError for any other.
   */
  async replayPlan(
    request: ReplayRequest,
    options: RequestOptions & { readonly failed: string },
  ): Promise<ReplayPlan> {
    return (await this.replayPost(
      "/api/v1/replays/plan",
      200,
      "ReplayPlan",
      request,
      options,
    )) as ReplayPlan;
  }

  /** POST /api/v1/replays: starts the replay, failing as replayPlan does. */
  async startReplay(
    request: ReplayRequest,
    options: RequestOptions & { readonly failed: string },
  ): Promise<ReplayStarted> {
    return (await this.replayPost(
      "/api/v1/replays",
      201,
      "ReplayStarted",
      request,
      options,
    )) as ReplayStarted;
  }

  /** GET /api/v1/replays/{id}: the replay and how its calls stand now. */
  async replay(
    id: string,
    options: RequestOptions & { readonly failed: string },
  ): Promise<Replay> {
    const response = await this.send(
      `/api/v1/replays/${encodeURIComponent(id)}`,
      { method: "GET" },
      options,
    );
    this.refuseRedirect(response);
    const body = await this.read(response, options);
    if (response.status === 200 && checkHubAPI("Replay", body).length === 0)
      return body as Replay;
    throw this.replayProblem(response, body, options.failed);
  }

  private async replayPost(
    path: string,
    status: 200 | 201,
    def: "ReplayPlan" | "ReplayStarted",
    request: ReplayRequest,
    options: RequestOptions & { readonly failed: string },
  ): Promise<unknown> {
    const response = await this.send(
      path,
      { method: "POST", body: JSON.stringify(request) },
      options,
    );
    this.refuseRedirect(response);
    const body = await this.read(response, options);
    if (response.status === status) {
      if (checkHubAPI(def, body).length > 0)
        throw new HubError(
          options.failed,
          {
            code: "response_invalid",
            detail: "Its answer isn't a replay koopla can read.",
          },
          this.options.command,
        );
      return body;
    }
    throw this.replayProblem(response, body, options.failed);
  }

  /** The error for a replay request's problem, or an answer that isn't one. */
  private replayProblem(
    response: Response,
    body: unknown,
    failed: string,
  ): Error {
    const problem = problemOf(body);
    if (problem === undefined)
      return new HubError(
        failed,
        {
          code: `http_${String(response.status)}`,
          detail: `It answered ${String(response.status)} without a problem.`,
        },
        this.options.command,
      );
    return replayError(problem, this.hub, failed, this.options.command);
  }

  private async operatorGet(
    path: string,
    def: ReadDef,
    options: RequestOptions,
    first = false,
    failed = "The hub couldn't read its rules",
  ): Promise<unknown> {
    const response = await this.send(path, { method: "GET" }, options);
    this.refuseRedirect(response);
    const body = await this.read(response, options);
    if (response.status === 200 && checkHubAPI(def, body).length === 0)
      return body;
    const problem = problemOf(body);
    if (problem?.code === "unauthenticated")
      throw new TokenRefusedError(this.hub);
    if (first || problem === undefined)
      throw new NotAHubError(
        this.hub,
        { kind: "status", status: response.status },
        this.options.command,
      );
    throw this.problemError(response, body, failed);
  }

  private refuseRedirect(response: Response): void {
    const redirect = redirectOf(response, this.hub);
    if (redirect !== undefined)
      throw new NotAHubError(
        this.hub,
        { kind: "redirect", to: redirect },
        this.options.command,
      );
  }

  /** The error for a rules request's problem, or an answer that isn't one. */
  private problemError(
    response: Response,
    body: unknown,
    failed: string,
  ): Error {
    const problem = problemOf(body);
    if (problem === undefined)
      return new HubError(
        failed,
        {
          code: `http_${String(response.status)}`,
          detail: `It answered ${String(response.status)} without a problem.`,
        },
        this.options.command,
      );
    return rulesError(problem, this.hub, failed, this.options.command);
  }

  private async send(
    path: string,
    init: {
      readonly method: "GET" | "POST" | "PUT" | "DELETE";
      readonly body?: string;
    },
    options: RequestOptions,
  ): Promise<Response> {
    const signal = AbortSignal.any([
      this.options.signal,
      AbortSignal.timeout(options.timeout),
    ]);
    try {
      return await this.options.fetch(`${this.hub}${path}`, {
        method: init.method,
        headers: {
          accept: "application/json",
          ...(this.options.token === undefined
            ? {}
            : { authorization: `Bearer ${this.options.token}` }),
          ...(init.body === undefined
            ? {}
            : { "content-type": "application/json" }),
        },
        ...(init.body === undefined ? {} : { body: init.body }),
        redirect: "manual",
        signal,
      });
    } catch (error) {
      throw this.failure(error, options);
    }
  }

  /** The body as JSON, or undefined when it isn't JSON. */
  private async read(
    response: Response,
    options: RequestOptions,
  ): Promise<unknown> {
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw this.failure(error, options);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  }

  /** A request that failed: cancelled, timed out, or never answered. */
  private failure(
    error: unknown,
    options: RequestOptions,
  ): CliError | CancelledError {
    const { signal } = this.options;
    if (signal.aborted)
      return new CancelledError(
        signal.reason === "SIGTERM" ? "SIGTERM" : "SIGINT",
      );
    const reason = unreachableOf(error);
    return new HubUnreachableError(
      this.hub,
      reason,
      options.unreachable?.(reason),
      { cause: error },
    );
  }
}

/** A query as URL parameters, leaving out what isn't set: "?limit=200". */
function queryOf(query: object): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query))
    if (value !== undefined) params.set(name, String(value));
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

/** Where a 3xx points, resolved against the hub. */
function redirectOf(response: Response, hub: string): string | undefined {
  if (response.status < 300 || response.status > 399) return undefined;
  const location = response.headers.get("location");
  if (location === null) return `a ${String(response.status)} with no location`;
  return URL.parse(location, `${hub}/`)?.href ?? location;
}

function problemOf(body: unknown): Problem | undefined {
  return checkHubAPI("Problem", body).length === 0
    ? (body as Problem)
    : undefined;
}

type HubAPIDef = Parameters<typeof checkHubAPI>[0];

function retryAfterOf(response: Response): number | undefined {
  const value = Number(response.headers.get("retry-after") ?? "");
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

const DNS = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "EAI_NONAME"]);
const TIMEOUT = new Set([
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);
const TLS = /^(?:ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_)/u;

/**
 * Why a request got no answer, from what fetch rejected with: a
 * TimeoutError, or a TypeError whose cause has a system error code.
 */
export function unreachableOf(error: unknown): Unreachable {
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  const code = codeOf(error instanceof Error ? error.cause : undefined);
  if (code === undefined) return "refused";
  if (DNS.has(code)) return "dns";
  if (TIMEOUT.has(code)) return "timeout";
  if (TLS.test(code) || code === "EPROTO") return "tls";
  return "refused";
}

function codeOf(cause: unknown): string | undefined {
  if (typeof cause !== "object" || cause === null) return undefined;
  if ("code" in cause && typeof cause.code === "string") return cause.code;
  // Several addresses, such as ::1 and 127.0.0.1 for localhost.
  if ("errors" in cause && Array.isArray(cause.errors))
    return codeOf(cause.errors[0]);
  return undefined;
}
