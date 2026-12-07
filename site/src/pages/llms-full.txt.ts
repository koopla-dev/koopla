// /llms-full.txt: the docs and the current spec in one file (ADR-0028 §9).
import type { APIRoute } from "astro";
import { llmsFullTxt } from "../llms.ts";

export const GET: APIRoute = async () =>
  new Response(await llmsFullTxt(), {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
