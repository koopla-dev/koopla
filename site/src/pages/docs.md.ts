// /docs.md: the Introduction's twin (ADR-0028 §9).
import type { APIRoute } from "astro";
import { docsById } from "../docs.ts";
import { markdown } from "../twin-response.ts";
import { docsTwin } from "../twins.ts";

export const GET: APIRoute = async () => {
  const page = docsById().get("index");
  if (page === undefined)
    throw new Error("site/src/content/docs/index.md: missing");
  return markdown(await docsTwin(page));
};
