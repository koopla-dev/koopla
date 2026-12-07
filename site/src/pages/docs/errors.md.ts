// /docs/errors.md: the error index's twin (ADR-0028 §9).
import type { APIRoute } from "astro";
import { errorSlugs } from "../../reference.ts";
import { markdown } from "../../twin-response.ts";
import { errorsIndexTwin } from "../../twins.ts";

export const GET: APIRoute = () => markdown(errorsIndexTwin(errorSlugs()));
