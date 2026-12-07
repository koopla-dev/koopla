// /spec/<version>/<name>.schema.json: the schema byte for byte, at its $id
// (ADR-0028 §4).
import type { APIRoute, GetStaticPaths } from "astro";
import { specVersions } from "../../../spec.ts";

export const getStaticPaths = (() =>
  specVersions().flatMap((spec) =>
    spec.source.schemas.map((schema) => ({
      params: { version: spec.version, schema: schema.name },
      props: { text: schema.text },
    })),
  )) satisfies GetStaticPaths;

export const GET: APIRoute<{ text: string }> = ({ props }) =>
  new Response(props.text, {
    headers: { "content-type": "application/schema+json" },
  });
