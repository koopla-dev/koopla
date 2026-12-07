// What the form offers (spec §6.2): every event and action in the apps'
// current manifests, and the chosen action's input fields. Pure.
import type { ManifestDetail } from "@koopla/spec/types";
import { splitAddress } from "./model.js";

export interface Catalog {
  /** "shop.order.paid", grouped by app in the apps' order. */
  events: { app: string; address: string }[];
  actions: { app: string; address: string }[];
  manifests: ReadonlyMap<string, ManifestDetail>;
}

type Doc = Record<string, unknown>;
const obj = (v: unknown): Doc | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Doc)
    : undefined;

export function catalogOf(manifests: readonly ManifestDetail[]): Catalog {
  const events: Catalog["events"] = [];
  const actions: Catalog["actions"] = [];
  for (const m of manifests) {
    for (const name of Object.keys(obj(m.manifest["events"]) ?? {}))
      events.push({ app: m.app, address: `${m.app}.${name}` });
    for (const name of Object.keys(obj(m.manifest["actions"]) ?? {}))
      actions.push({ app: m.app, address: `${m.app}.${name}` });
  }
  return {
    events,
    actions,
    manifests: new Map(manifests.map((m) => [m.app, m])),
  };
}

/** An input field the action declares, and whether it requires it. */
export interface InputField {
  name: string;
  required: boolean;
}

/**
 * The input fields of an action, from its schema's properties, through one
 * $ref to the manifest's schemas. Empty for an action the catalog lacks.
 */
export function inputFields(catalog: Catalog, call: string): InputField[] {
  const [app, action] = splitAddress(call);
  const manifest = catalog.manifests.get(app)?.manifest;
  const declared = obj(obj(manifest?.["actions"])?.[action]);
  let input = obj(declared?.["input"]);
  const ref = input?.["$ref"];
  if (typeof ref === "string" && ref.startsWith("#/schemas/"))
    input = obj(obj(manifest?.["schemas"])?.[ref.slice("#/schemas/".length)]);
  const required = new Set(
    Array.isArray(input?.["required"])
      ? input["required"].filter((r): r is string => typeof r === "string")
      : [],
  );
  return Object.keys(obj(input?.["properties"]) ?? {}).map((name) => ({
    name,
    required: required.has(name),
  }));
}
