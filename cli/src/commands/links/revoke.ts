// koopla links revoke: the team operator unlinks someone's local hub
// (ADR-0035 §4, spec cli-link §7.3). The team hub keeps its apps and holds
// their calls.
import { HubError, HubProblemError } from "../../hub/index.js";
import { defineCommand, done, type Context } from "../../router/index.js";
import { isLinkName } from "../shared/link.js";
import {
  kept,
  linkAgain,
  NOTHING_TO_REVOKE,
  notLinked,
  revoked,
  revokedDetails,
  revokeQuestion,
  stillWorks,
} from "./copy.js";
import { badLinkName, LinkNotFoundError } from "./errors.js";
import { hubFlag, linksOf, teamOf, type Team } from "./team.js";

const flags = hubFlag;
type Flags = typeof flags;

export const revoke = defineCommand({
  path: ["links", "revoke"],
  group: "hub",
  summary: "Unlink someone's local hub from this hub",
  args: [{ name: "name", help: "The link's name", required: true }],
  flags,
  run: (ctx) => revokeLink(ctx),
});

async function revokeLink(ctx: Context<Flags>) {
  const { ui } = ctx;
  const name = ctx.args[0] ?? "";
  if (!isLinkName(name)) throw badLinkName(name, "links revoke");
  const argv = ["links", "revoke", name];
  const team = await teamOf(ctx, ctx.flags.hub, { name: "links revoke", argv });
  const { links } = await linksOf(team, argv);
  const listed = links.find((l) => l.name === name);
  const apps = [...(listed?.apps ?? [])];
  const result = (done_: boolean) => ({
    hub: team.hub,
    link: name,
    revoked: done_,
    apps: done_ ? apps : [],
  });

  if (listed === undefined) {
    await send(
      team,
      name,
      links.map((l) => l.name),
      argv,
    );
    ui.line("done", notLinked(name), [NOTHING_TO_REVOKE]);
    return done(result(false));
  }
  const yes = await ui.confirm({
    message: revokeQuestion(name, team.name, apps.length),
    default: false,
  });
  ui.blank();
  if (!yes) {
    ui.aside(stillWorks(name), { quiet: true });
    return done(result(false));
  }
  await send(
    team,
    name,
    links.map((l) => l.name),
    argv,
  );
  ui.line("done", revoked(name, team.name), revokedDetails(apps.length), {
    spaced: true,
  });
  ui.blank();
  const keeps = kept(team.name, apps);
  if (keeps !== undefined) ui.aside(keeps);
  ui.aside(linkAgain(name));
  return done(result(true));
}

/** DELETE /api/v1/links/{name}; a name the hub never had is E-LINK-NOT-FOUND. */
async function send(
  team: Team,
  name: string,
  names: readonly string[],
  argv: readonly string[],
): Promise<void> {
  try {
    await team.as(() => team.client.revokeLink(name, team.options));
  } catch (error) {
    if (!(error instanceof HubProblemError)) throw error;
    if (error.problem.code === "link_not_found")
      throw new LinkNotFoundError(name, team.name, names);
    throw new HubError(error.title, error.problem, {
      name: "links revoke",
      argv,
    });
  }
}
