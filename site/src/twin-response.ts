// A Markdown twin's response (ADR-0028 §9).
export const markdown = (text: string): Response =>
  new Response(text, {
    headers: { "content-type": "text/markdown; charset=utf-8" },
  });
