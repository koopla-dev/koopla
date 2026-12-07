// How finders derive names, never asking for them (ADR-0014 §2).

/** "createDiscount" → "create_discount", "order-items" → "order_items". */
export function snakeCase(text: string): string {
  return text
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^[^a-z]+|_+$/gu, "");
}

/**
 * "orders" → "order", "categories" → "category", "boxes" → "box". Words
 * ending in -us, -is or -ss are left alone: "status", "analysis".
 */
export function singular(word: string): string {
  if (/(?:us|is|ss)$/u.test(word)) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(?:ss|x|ch|sh|z)es$/u.test(word)) return word.slice(0, -2);
  if (/[^s]s$/u.test(word)) return word.slice(0, -1);
  return word;
}

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export const METHODS: readonly Method[] = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
];

/** A route's path, split: static words, and parameters by name. */
export type Segment =
  | { readonly kind: "static"; readonly text: string }
  | { readonly kind: "param"; readonly name: string; readonly rest: boolean };

/**
 * A route's action name (ADR-0014 §2): list_<plural>, get_<singular>,
 * create_<singular>, update_<singular>, delete_<singular>, and
 * <verb>_<singular> for a POST to /<plural>/[id]/<verb>. Other shapes read
 * as <method>_<words>. "api" is never part of a name.
 */
export function routeName(
  method: Method,
  segments: readonly Segment[],
): string {
  const parts = segments.filter(
    (s) => !(s.kind === "static" && s.text === "api"),
  );
  const last = parts.at(-1);
  const before = parts.at(-2);
  const third = parts.at(-3);
  const words = parts
    .filter(
      (s): s is Extract<Segment, { kind: "static" }> => s.kind === "static",
    )
    .map((s) => snakeCase(s.text))
    .filter((w) => w !== "");
  const fallback = [method.toLowerCase(), ...words].join("_");
  if (last === undefined) return fallback;
  if (last.kind === "static") {
    const plural = snakeCase(last.text);
    if (
      method === "POST" &&
      before?.kind === "param" &&
      third?.kind === "static"
    ) {
      return `${plural}_${singular(snakeCase(third.text))}`;
    }
    if (method === "GET") return `list_${plural}`;
    if (method === "POST") return `create_${singular(plural)}`;
    return fallback;
  }
  if (before?.kind !== "static") return fallback;
  const one = singular(snakeCase(before.text));
  switch (method) {
    case "GET":
      return `get_${one}`;
    case "PUT":
    case "PATCH":
      return `update_${one}`;
    case "DELETE":
      return `delete_${one}`;
    case "POST":
      return fallback;
  }
}

/**
 * Whether a first run chooses a route by default (spec cli-init §2): writes
 * and single-item reads yes; collection reads and deletes no.
 */
export function routeSuggested(
  method: Method,
  segments: readonly Segment[],
): boolean {
  if (method === "DELETE") return false;
  if (method === "GET") return segments.at(-1)?.kind === "param";
  return true;
}

/** Later candidates with a name already taken get _2, _3 and so on. */
export function numbered<T extends { readonly name: string }>(
  items: readonly T[],
): T[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const n = (seen.get(item.name) ?? 0) + 1;
    seen.set(item.name, n);
    return n === 1 ? item : { ...item, name: `${item.name}_${String(n)}` };
  });
}
