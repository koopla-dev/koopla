// koopla links list: the local hubs linked to this hub, each with its apps
// and how many are connected (ADR-0035 §4, spec cli-link §7.2).
import { t } from "../../kit/index.js";
import { defineCommand, done, type Context } from "../../router/index.js";
import { linkRows, linksOn, noLinks, REVOKE_ONE } from "./copy.js";
import { hubFlag, linksOf, teamOf } from "./team.js";

const flags = hubFlag;
type Flags = typeof flags;

export const list = defineCommand({
  path: ["links", "list"],
  group: "hub",
  summary: "Show the local hubs linked to this hub",
  flags,
  run: (ctx) => listLinks(ctx),
});

async function listLinks(ctx: Context<Flags>) {
  const { ui } = ctx;
  const argv = ["links", "list"];
  const team = await teamOf(ctx, ctx.flags.hub, { name: "links list", argv });
  const { links } = await linksOf(team, argv);
  const sorted = [...links].sort((a, b) => (a.name < b.name ? -1 : 1));
  const result = {
    hub: team.hub,
    links: sorted.map((l) => ({
      name: l.name,
      token_id: l.tokenId,
      prefix: l.prefix,
      created_at: l.createdAt,
      last_used_at: l.lastUsedAt,
      apps: [...l.apps],
      connected: l.connected,
    })),
  };
  if (sorted.length === 0) {
    ui.line("done", noLinks(team.name));
    ui.next([{ command: { role: "koopla", text: "links code <name>" } }]);
    return done(result);
  }
  ui.line(null, linksOn(team.name), [t.detail(String(sorted.length))], {
    spaced: true,
    indent: 2,
  });
  ui.blank();
  const now = ctx.now();
  ui.section(
    null,
    sorted.flatMap((l) => linkRows(l, now)),
    { indent: 2 },
  );
  ui.blank();
  ui.note(REVOKE_ONE);
  return done(result);
}
