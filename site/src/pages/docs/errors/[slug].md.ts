// /docs/errors/<slug>.md: an error page's twin (ADR-0028 §9).
import type { APIRoute, GetStaticPaths } from "astro";
import { errorSlugs, type ErrorSlug } from "../../../reference.ts";
import { errorPages } from "../../../sources/load.ts";
import type { ErrorPage } from "../../../sources/schema.ts";
import { markdown } from "../../../twin-response.ts";
import { errorTwin } from "../../../twins.ts";

export const getStaticPaths = (() => {
  const bodies = new Map(errorPages().map((p) => [p.id, p]));
  return errorSlugs().flatMap((codes) => {
    const body = bodies.get(codes.slug);
    return body === undefined
      ? []
      : [{ params: { slug: codes.slug }, props: { codes, body } }];
  });
}) satisfies GetStaticPaths;

export const GET: APIRoute<{ codes: ErrorSlug; body: ErrorPage }> = async ({
  props,
}) => markdown(await errorTwin(props.codes, props.body));
