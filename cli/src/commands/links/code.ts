// koopla links code: the team operator makes a link code for one name, to
// hand to the developer whose local hub it links (ADR-0035 §4, spec
// cli-link §7.1).
import { HubError, HubProblemError, isLoopback } from "../../hub/index.js";
import { t } from "../../kit/index.js";
import { defineCommand, done, type Context } from "../../router/index.js";
import { isLinkName, templateCommand } from "../shared/link.js";
import { lasted } from "../shared/time.js";
import {
  cantMake,
  made,
  madeDetails,
  replaces,
  runOn,
  useTheirAddress,
} from "./copy.js";
import { badLinkName } from "./errors.js";
import { hubFlag, linksOf, teamOf } from "./team.js";

const flags = hubFlag;
type Flags = typeof flags;

export const code = defineCommand({
  path: ["links", "code"],
  group: "hub",
  summary: "Make a code that links someone's local hub",
  args: [
    {
      name: "name",
      help: "The link's name, which its apps' ids start with: ada, bo",
      required: true,
    },
  ],
  flags,
  run: (ctx) => makeCode(ctx),
});

async function makeCode(ctx: Context<Flags>) {
  const { ui } = ctx;
  const name = ctx.args[0] ?? "";
  if (!isLinkName(name)) throw badLinkName(name, "links code");
  const argv = ["links", "code", name];
  const team = await teamOf(ctx, ctx.flags.hub, { name: "links code", argv });
  const { links } = await linksOf(team, argv);
  const linked = links.some((l) => l.name === name);

  let created;
  try {
    created = await team.as(() =>
      team.client.createLinkCode(name, team.options),
    );
  } catch (error) {
    if (!(error instanceof HubProblemError)) throw error;
    if (error.problem.code === "link_name_invalid")
      throw badLinkName(name, "links code");
    throw new HubError(cantMake(name, team.name), error.problem, {
      name: "links code",
      argv,
    });
  }
  const text = created.code ?? "";
  const expires = lasted(ctx.now(), Date.parse(created.expiresAt));
  ui.line("done", made(name, team.name), madeDetails(expires), {
    spaced: true,
  });
  ui.blank();
  ui.fields([["code", t.subject(text)]]);
  if (linked) {
    ui.blank();
    ui.aside(replaces(name));
  }
  const loopback = isLoopback(team.hub);
  const command = loopback
    ? templateCommand("daemon", "link", "<team-hub-url>", "--code", text)
    : t.koopla("daemon", "link", team.hub, "--code", text);
  ui.next([{ label: runOn(name), command }], { wide: true });
  if (loopback) ui.aside(useTheirAddress(name));
  return done({
    hub: team.hub,
    link: name,
    code: text,
    expires_at: created.expiresAt,
    replaces: linked,
  });
}
