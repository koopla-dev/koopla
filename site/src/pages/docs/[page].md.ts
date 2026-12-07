// /docs/<page>.md: a docs page's twin (ADR-0028 §9).
import type { APIRoute, GetStaticPaths } from "astro";
import { markdown } from "../../twin-response.ts";
import { docsTwin } from "../../twins.ts";
import { docsPages } from "../../sources/load.ts";
import type { DocsPage } from "../../sources/schema.ts";

export const getStaticPaths = (() =>
  docsPages()
    .filter((page) => page.id !== "index")
    .map((page) => ({
      params: { page: page.id },
      props: { page },
    }))) satisfies GetStaticPaths;

export const GET: APIRoute<{ page: DocsPage }> = async ({ props }) =>
  markdown(await docsTwin(props.page));
