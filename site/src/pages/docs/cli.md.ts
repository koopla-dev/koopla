// /docs/cli.md: the CLI index's twin (ADR-0028 §9).
import type { APIRoute } from "astro";
import { markdown } from "../../twin-response.ts";
import { cliIndexTwin } from "../../twins.ts";

export const GET: APIRoute = () => markdown(cliIndexTwin());
