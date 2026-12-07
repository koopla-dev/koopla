// The CLI's registry and the two code catalogues, as the docs pages need
// them (ADR-0028 §6). Both come from the code that uses them.
import { reference, type ReferenceCode } from "@koopla/cli/reference";
import problemCodes from "@koopla/spec/problem-codes.json" with { type: "json" };

export const cli = reference();

export type Sender = "hub" | "app";

/** A hub or SDK problem code, from spec/problem-codes.json. */
export interface ProblemCode {
  readonly code: string;
  readonly summary: string;
  /** Who sends it, and with which HTTP status. */
  readonly status: Readonly<Partial<Record<Sender, number>>>;
  readonly slug: string;
}

export const problems: readonly ProblemCode[] = Object.entries(
  problemCodes.codes as Record<
    string,
    { status: Partial<Record<Sender, number>>; summary: string }
  >,
).map(([code, entry]) => ({
  code,
  summary: entry.summary,
  status: entry.status,
  slug: code.replaceAll("_", "-"),
}));

/** One error page: every code, from either catalogue, with its slug. */
export interface ErrorSlug {
  readonly slug: string;
  readonly cli: readonly ReferenceCode[];
  readonly problems: readonly ProblemCode[];
}

/** Every slug, sorted, with the codes it covers (ADR-0028 §6). */
export function errorSlugs(): ErrorSlug[] {
  const slugs = new Set([
    ...cli.codes.map((c) => c.slug),
    ...problems.map((p) => p.slug),
  ]);
  return [...slugs].sort().map((slug) => ({
    slug,
    cli: cli.codes.filter((c) => c.slug === slug),
    problems: problems.filter((p) => p.slug === slug),
  }));
}

/** "Hub", "SDK" or "Hub, SDK" (spec §9.1). */
export const senders = (p: ProblemCode): string =>
  [
    ...(p.status.hub === undefined ? [] : ["Hub"]),
    ...(p.status.app === undefined ? [] : ["SDK"]),
  ].join(", ");

/** "HTTP 422", or "HTTP 413" when hub and SDK agree. */
export const httpStatus = (p: ProblemCode): string =>
  [...new Set(Object.values(p.status))]
    .map((s) => `HTTP ${String(s)}`)
    .join(", ");
