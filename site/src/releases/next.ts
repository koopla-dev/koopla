// The changelog's "Coming next" card (ADR-0028 §5, spec §6.5): an optional
// src/data/next.yaml that the Product Manager keeps current.
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { ReleaseFormatError } from "./format.ts";

export const nextSchema = z
  .object({
    version: z.string().regex(/^\d+\.\d+\.\d+$/u, "semver without a leading v"),
    title: z.string().trim().min(1),
    summary: z.string().trim().min(1),
    items: z
      .array(
        z
          .object({
            label: z.string().trim().min(1),
            progress: z.number().int().min(0).max(100),
          })
          .strict(),
      )
      .min(1)
      .max(5),
  })
  .strict();
export type Next = z.infer<typeof nextSchema>;

/** Reads next.yaml; file names it in the error. */
export function parseNext(file: string, source: string): Next {
  const result = nextSchema.safeParse(parseYaml(source) as unknown);
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  throw new ReleaseFormatError(
    file,
    issue === undefined || issue.path.length === 0
      ? "next.yaml"
      : issue.path.join("."),
    issue?.message ?? "invalid",
  );
}

/** "0.2.0" → "v0.2", as the card's eyebrow writes it. */
export const shortVersion = (version: string): string =>
  `v${version.split(".").slice(0, 2).join(".")}`;
