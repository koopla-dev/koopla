// RFC 6901 JSON Pointers over parsed JSON values.

/** Builds a pointer from its reference tokens. No tokens is the root, "". */
export function pointer(...tokens: readonly string[]): string {
  return tokens
    .map((token) => "/" + token.replaceAll("~", "~0").replaceAll("/", "~1"))
    .join("");
}

/**
 * Splits a pointer into its unescaped reference tokens, or returns undefined
 * if it is neither "" nor starts with "/".
 */
export function tokens(ptr: string): string[] | undefined {
  if (ptr === "") {
    return [];
  }
  if (!ptr.startsWith("/")) {
    return undefined;
  }
  return ptr
    .slice(1)
    .split("/")
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** What a pointer names in a document, if anything. */
export type Resolved =
  { readonly found: true; readonly value: unknown } | { readonly found: false };

/** Returns the value ptr names in doc. */
export function resolve(doc: unknown, ptr: string): Resolved {
  const parts = tokens(ptr);
  if (parts === undefined) {
    return { found: false };
  }
  let value = doc;
  for (const token of parts) {
    if (Array.isArray(value)) {
      const index = Number(token);
      if (!/^(0|[1-9][0-9]*)$/.test(token) || index >= value.length) {
        return { found: false };
      }
      value = value[index] as unknown;
    } else if (isObject(value) && Object.hasOwn(value, token)) {
      value = value[token];
    } else {
      return { found: false };
    }
  }
  return { found: true, value };
}

/** A JSON object, as opposed to an array, null or a scalar. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
