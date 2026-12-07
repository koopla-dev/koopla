// /changelog.md: every release, as Markdown (ADR-0028 §9).
import type { APIRoute } from "astro";
import { releases } from "../releases/load.ts";
import { markdown } from "../twin-response.ts";
import { changelogTwin } from "../twins.ts";

export const GET: APIRoute = async () =>
  markdown(await changelogTwin(releases()));
