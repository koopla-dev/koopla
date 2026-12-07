// The releases and the "Coming next" card, read and checked (ADR-0028 §5).
import { nextSource, releaseSources } from "../sources/load.ts";
import { orderReleases, parseRelease, type Release } from "./format.ts";
import { parseNext, type Next } from "./next.ts";

/** Every release, newest first. */
export const releases = (): Release[] =>
  orderReleases(
    releaseSources().map(([path, text]) => parseRelease(path, text)),
  );

/** The card, or undefined when next.yaml is absent. */
export function next(): Next | undefined {
  const source = nextSource();
  return source === undefined
    ? undefined
    : parseNext("site/src/data/next.yaml", source);
}
