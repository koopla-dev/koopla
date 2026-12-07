// A code fence's meta (ADR-0028 §3): `title="…"`, `file="<repo path>"` and
// `check="manifest"|"rule"`, which GitHub ignores. Anything else is a typo
// that would silently do nothing, so it fails.

export type CodeCheckKind = "manifest" | "rule";

export interface FenceMeta {
  readonly title?: string;
  readonly file?: string;
  readonly check?: CodeCheckKind;
}

/** A fence's meta is not `key="value"` pairs from the set. */
export class FenceMetaError extends Error {
  override readonly name = "FenceMetaError";
}

const pair = /^([a-z]+)="([^"]*)"$/u;

export function parseFenceMeta(meta: string | null | undefined): FenceMeta {
  const result: { title?: string; file?: string; check?: CodeCheckKind } = {};
  const parts = (meta ?? "").match(/[a-z]+="[^"]*"|\S+/gu) ?? [];
  for (const part of parts) {
    const [, key, value = ""] = pair.exec(part) ?? [];
    if (key === undefined) {
      throw new FenceMetaError(`fence meta "${part}" is not key="value"`);
    }
    if (key in result)
      throw new FenceMetaError(`fence meta ${key} is set twice`);
    if (value.trim() === "")
      throw new FenceMetaError(`fence meta ${key} is empty`);
    if (key === "title" || key === "file") result[key] = value;
    else if (key === "check") {
      if (value !== "manifest" && value !== "rule") {
        throw new FenceMetaError(
          `check="${value}" is not one of check="manifest", check="rule"`,
        );
      }
      result.check = value;
    } else {
      throw new FenceMetaError(
        `unknown fence meta ${key}: use title, file or check`,
      );
    }
  }
  return result;
}
