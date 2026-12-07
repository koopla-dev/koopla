// /docs/cli/<command>.md: a command page's twin (ADR-0028 §9).
import type { ReferenceCommand } from "@koopla/cli/reference";
import type { APIRoute, GetStaticPaths } from "astro";
import { cli } from "../../../reference.ts";
import { cliProse } from "../../../sources/load.ts";
import type { CliProse } from "../../../sources/schema.ts";
import { markdown } from "../../../twin-response.ts";
import { commandTwin } from "../../../twins.ts";

export const getStaticPaths = (() => {
  const prose = new Map(cliProse().map((p) => [p.id, p]));
  return cli.commands.flatMap((command) => {
    const page = prose.get(command.slug);
    return page === undefined
      ? []
      : [{ params: { command: command.slug }, props: { command, page } }];
  });
}) satisfies GetStaticPaths;

export const GET: APIRoute<{
  command: ReferenceCommand;
  page: CliProse;
}> = async ({ props }) =>
  markdown(await commandTwin(props.command, props.page));
