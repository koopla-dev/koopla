// /spec/<version>.md: the spec's twin, its README with absolute links
// (ADR-0028 §9).
import type { APIRoute, GetStaticPaths } from "astro";
import { specVersions, type SpecVersion } from "../../spec.ts";
import { markdown } from "../../twin-response.ts";
import { specTwin } from "../../twins.ts";

export const getStaticPaths = (() =>
  specVersions().map((spec) => ({
    params: { version: spec.version },
    props: { spec },
  }))) satisfies GetStaticPaths;

export const GET: APIRoute<{ spec: SpecVersion }> = async ({ props }) =>
  markdown(await specTwin(props.spec));
