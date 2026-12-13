// A fake of the hub's members, invites, settings and notifications endpoints
// (ADR-0037 §8), for the Settings tests. Each test sets its state and reads
// the requests it got.
import type {
  Invite,
  InviteCreated,
  Member,
  NotificationChannel,
  NotificationChannelName,
  NotificationChannelRequest,
  Role,
  Settings,
  SettingsRequest,
} from "@koopla/spec/types";
import { problem } from "./hub-api.js";

type Answer = Response | Error | "never";

/** The link an invite or a reset shows once: tests look for it where it mustn't be. */
export const INVITE_LINK = `https://hub.acme.internal/invite#kpl_inv_${"9c1e".repeat(16)}`;

export function member(
  name: string,
  email: string,
  role: Role,
  n: number,
): Member {
  return {
    id: `mem_${n.toString(16).padStart(16, "0")}`,
    email,
    name,
    role,
    joinedAt: "2026-12-01T09:00:00.000Z",
    removedAt: null,
  };
}

export function invite(
  email: string,
  patch: Partial<Invite> = {},
  n = 1,
): Invite {
  return {
    id: `inv_${n.toString(16).padStart(16, "0")}`,
    email,
    role: "viewer",
    createdAt: "2026-12-13T12:00:00.000Z",
    expiresAt: "2026-12-20T12:00:00.000Z",
    member: null,
    ...patch,
  };
}

export function channel(
  name: NotificationChannelName,
  patch: Partial<NotificationChannel> = {},
): NotificationChannel {
  return {
    channel: name,
    enabled: false,
    kinds: ["contract_broke", "rule_failing"],
    configured: false,
    origin: null,
    state: "off",
    lastError: null,
    ...patch,
  };
}

export const ALEX = member("Alex N.", "alex@acme.io", "owner", 1);
export const MIRA = member("Mira K.", "mira@acme.io", "editor", 2);

const body = (init?: RequestInit): Record<string, unknown> =>
  JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
    string,
    unknown
  >;

type Overrides =
  | "membersAnswer"
  | "settingsAnswer"
  | "notificationsAnswer"
  | "putSettingsAnswer"
  | "putChannelAnswer"
  | "inviteAnswer"
  | "revokeAnswer"
  | "roleAnswer"
  | "removeAnswer"
  | "resetAnswer";

export class FakeMembersApi {
  members: Member[] = [ALEX, MIRA];
  invites: Invite[] = [];
  settings: Settings = {
    name: "hub.local",
    eventRetentionDays: 30,
    publicUrl: "https://hub.acme.internal",
    singleUser: false,
    email: { configured: true, from: "koopla@acme.io" },
  };
  channels: NotificationChannel[] = [
    channel("email", { configured: true }),
    channel("slack"),
    channel("webhook"),
  ];
  /** Override each route's answer: a read's until cleared, a write's once. */
  membersAnswer: Answer | undefined;
  settingsAnswer: Answer | undefined;
  notificationsAnswer: Answer | undefined;
  putSettingsAnswer: Answer | undefined;
  putChannelAnswer: Answer | undefined;
  inviteAnswer: Answer | undefined;
  revokeAnswer: Answer | undefined;
  roleAnswer: Answer | undefined;
  removeAnswer: Answer | undefined;
  resetAnswer: Answer | undefined;
  /** Who GET /api/v1/hub says the person is now, after a 403. */
  nowRole: Role = "viewer";
  /** What an invite or a reset answers with, over the defaults. */
  created: Partial<InviteCreated> = {};
  /** Every request, as "METHOD url". */
  readonly requests: string[] = [];
  /** The bodies the writes got, by "METHOD url". */
  readonly bodies = new Map<string, unknown[]>();

  /** The bodies a write got. */
  sent(method: string, url: string): unknown[] {
    return this.bodies.get(`${method} ${url}`) ?? [];
  }

  readonly handle = (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    this.requests.push(`${method} ${url}`);
    if (method !== "GET")
      this.bodies.set(`${method} ${url}`, [
        ...this.sent(method, url),
        body(init),
      ]);
    // A write's override answers once; a read's answers every time, as a
    // query retries a 500.
    const answer = (key: Overrides, fallback: () => Response) => {
      const a = this[key];
      if (method !== "GET") this[key] = undefined;
      if (a === "never") return new Promise<Response>(() => undefined);
      if (a instanceof Error) return Promise.reject(a);
      return Promise.resolve(a?.clone() ?? fallback());
    };
    const none = () => new Response(null, { status: 204 });

    if (method === "GET" && url === "/api/v1/hub")
      return Promise.resolve(
        Response.json({
          name: this.settings.name,
          version: "0.1.0",
          health: { status: "ok", checks: [] },
          you: { kind: "operator", role: this.nowRole, member: null },
        }),
      );
    if (method === "GET" && url === "/api/v1/members")
      return answer("membersAnswer", () =>
        Response.json({ members: this.members, invites: this.invites }),
      );
    if (method === "GET" && url === "/api/v1/settings")
      return answer("settingsAnswer", () => Response.json(this.settings));
    if (method === "GET" && url === "/api/v1/notifications")
      return answer("notificationsAnswer", () =>
        Response.json({ channels: this.channels }),
      );

    if (method === "PUT" && url === "/api/v1/settings")
      return answer("putSettingsAnswer", () => {
        this.settings = {
          ...this.settings,
          ...(body(init) as SettingsRequest),
        };
        return Response.json(this.settings);
      });

    const put = /^\/api\/v1\/notifications\/(email|slack|webhook)$/.exec(url);
    if (method === "PUT" && put) {
      const name = put[1] as NotificationChannelName;
      return answer("putChannelAnswer", () => {
        const request = body(init) as unknown as NotificationChannelRequest;
        const current = this.channels.find((c) => c.channel === name);
        if (!current) return problem(404, "not_found", "No such channel.");
        if (name === "email" && request.enabled && !current.configured)
          return problem(409, "email_not_configured", "No SMTP.");
        const next: NotificationChannel = {
          ...current,
          enabled: request.enabled,
          kinds: request.kinds,
          ...(request.url !== undefined && {
            configured: true,
            origin: new URL(request.url).origin,
          }),
          state: request.enabled ? "live" : "off",
        };
        this.channels = this.channels.map((c) =>
          c.channel === name ? next : c,
        );
        return Response.json(next);
      });
    }

    if (method === "POST" && url === "/api/v1/invites")
      return answer("inviteAnswer", () => {
        const request = body(init) as { email: string; role?: Role };
        if (this.members.some((m) => m.email === request.email))
          return problem(409, "member_exists", "Already a member.");
        const made = invite(
          request.email,
          { role: request.role ?? "viewer" },
          this.invites.length + 10,
        );
        this.invites = [
          made,
          ...this.invites.filter((i) => i.email !== request.email),
        ];
        return Response.json(
          {
            invite: made,
            link: INVITE_LINK,
            emailed: true,
            ...this.created,
          } satisfies InviteCreated,
          { status: 201 },
        );
      });

    const revoke = /^\/api\/v1\/invites\/([^/]+)$/.exec(url);
    if (method === "DELETE" && revoke)
      return answer("revokeAnswer", () => {
        this.invites = this.invites.filter((i) => i.id !== revoke[1]);
        return none();
      });

    const role = /^\/api\/v1\/members\/([^/]+)\/role$/.exec(url);
    if (method === "PUT" && role)
      return answer("roleAnswer", () => {
        const target = this.members.find((m) => m.id === role[1]);
        if (!target) return problem(404, "member_not_found", "No member.");
        const next = (body(init) as { role: Role }).role;
        const owners = this.members.filter((m) => m.role === "owner");
        if (target.role === "owner" && next !== "owner" && owners.length === 1)
          return problem(409, "last_owner", "The hub's only owner.");
        const changed = { ...target, role: next };
        this.members = this.members.map((m) => (m === target ? changed : m));
        return Response.json(changed);
      });

    const reset = /^\/api\/v1\/members\/([^/]+)\/sign-in-reset$/.exec(url);
    if (method === "POST" && reset)
      return answer("resetAnswer", () => {
        const target = this.members.find((m) => m.id === reset[1]);
        if (!target) return problem(404, "member_not_found", "No member.");
        const made = invite(
          target.email,
          { role: target.role, member: target.id },
          this.invites.length + 10,
        );
        this.invites = [made, ...this.invites];
        return Response.json(
          {
            invite: made,
            link: INVITE_LINK,
            emailed: true,
            ...this.created,
          } satisfies InviteCreated,
          { status: 201 },
        );
      });

    const remove = /^\/api\/v1\/members\/([^/]+)$/.exec(url);
    if (method === "DELETE" && remove)
      return answer("removeAnswer", () => {
        const target = this.members.find((m) => m.id === remove[1]);
        if (!target) return problem(404, "member_not_found", "No member.");
        const owners = this.members.filter((m) => m.role === "owner");
        if (target.role === "owner" && owners.length === 1)
          return problem(409, "last_owner", "The hub's only owner.");
        this.members = this.members.filter((m) => m !== target);
        return none();
      });

    return Promise.resolve(problem(404, "not_found", `No ${method} ${url}.`));
  };
}

/** A 403 as the hub sends it: the least role the request needed. */
export function forbidden(role: "editor" | "owner"): Response {
  return problem(403, "forbidden", "Not allowed.", { role });
}
