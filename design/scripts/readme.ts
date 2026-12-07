// Generates the README's images in .github/readme/ (design/specs/readme.md
// §3, §4): the hero and the demo, one SVG per theme, from the tokens, the
// fonts and the demo's transcript. The output is committed, and
// test/readme.test.ts fails when it is stale. Run it with
// `pnpm --filter @koopla/design readme` after a change to the tokens or the
// transcript; `make readme-demo` captures a new transcript first.
import { readFile, writeFile } from "node:fs/promises";
import { demo, type Transcript } from "./readme/demo.ts";
import { hero } from "./readme/hero.ts";

export const readmeDir = new URL("../../.github/readme/", import.meta.url);
export const transcriptFile = new URL("demo.transcript.json", readmeDir);

export async function readTranscript(): Promise<Transcript> {
  return JSON.parse(await readFile(transcriptFile, "utf8")) as Transcript;
}

/** Every image, by its file name in .github/readme/. */
export async function generate(): Promise<Record<string, string>> {
  const transcript = await readTranscript();
  return {
    "hero-dark.svg": await hero("dark"),
    "hero-light.svg": await hero("light"),
    "demo-dark.svg": await demo("dark", transcript),
    "demo-light.svg": await demo("light", transcript),
  };
}

if (import.meta.main) {
  for (const [name, svg] of Object.entries(await generate())) {
    await writeFile(new URL(name, readmeDir), svg);
    console.log(`Wrote .github/readme/${name} (${String(svg.length)} bytes)`);
  }
}
