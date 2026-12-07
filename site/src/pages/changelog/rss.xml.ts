// /changelog/rss.xml: one item per release (ADR-0028 §5, spec §6.3).
import rss from "@astrojs/rss";
import type { APIContext } from "astro";
import { renderHtml } from "../../markdown/pipeline.ts";
import { releaseId } from "../../releases/format.ts";
import { releases } from "../../releases/load.ts";
import { releaseNotes } from "../../releases/notes.ts";

export async function GET(context: APIContext): Promise<Response> {
  const site = context.site ?? new URL("https://koopla.dev");
  const items = await Promise.all(
    releases().map(async (release) => ({
      title: `v${release.version}: ${release.title}`,
      link: new URL(`/changelog/#${releaseId(release.version)}`, site).href,
      pubDate: new Date(`${release.date}T00:00:00Z`),
      description: (
        await renderHtml(await releaseNotes(release), {
          kind: "release",
          path: `site/src/content/releases/${release.version}.md`,
        })
      ).html,
    })),
  );
  return rss({
    title: "Koopla changelog",
    description: "New in the hub, CLI, SDKs and spec.",
    site,
    items,
  });
}
