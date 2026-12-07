// The favicon: the logo's two rings, in the token colours (spec §2).
import tokens from "@koopla/design/tokens.json" with { type: "json" };

export function GET(): Response {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 20"><circle cx="10" cy="10" r="7" fill="none" stroke="${tokens.color.text.primary.$value}" stroke-width="2.2"/><circle cx="18" cy="10" r="7" fill="none" stroke="${tokens.color.accent.default.$value}" stroke-width="2.2"/></svg>`;
  return new Response(svg, { headers: { "Content-Type": "image/svg+xml" } });
}
