import { describe, expect, it } from "vitest";
import { SseParser } from "../src/live/sse.js";

const feed = (chunks: string[]) => {
  const p = new SseParser();
  return chunks.flatMap((c) => p.push(c));
};

describe("SseParser", () => {
  it("returns each message's data once its blank line arrives", () => {
    expect(feed(['data: {"a":1}\n\ndata: {"b":2}\n\n'])).toEqual([
      '{"a":1}',
      '{"b":2}',
    ]);
  });

  it("joins lines split across chunks", () => {
    expect(feed(["da", 'ta: {"type":', '"hub"}', "\n", "\n"])).toEqual([
      '{"type":"hub"}',
    ]);
  });

  it("waits for the blank line", () => {
    const p = new SseParser();
    expect(p.push("data: x\n")).toEqual([]);
    expect(p.push("\n")).toEqual(["x"]);
  });

  it("skips comments, such as keep-alives", () => {
    expect(feed([": keep-alive\n\n", "data: x\n\n"])).toEqual(["x"]);
  });

  it("accepts CRLF and CR line endings, even split between chunks", () => {
    expect(feed(["data: a\r", "\n\r\n", "data: b\r\r"])).toEqual(["a", "b"]);
  });

  it("joins several data lines with a newline", () => {
    expect(feed(["data: a\ndata: b\n\n"])).toEqual(["a\nb"]);
  });

  it("removes only one space after the colon", () => {
    expect(feed(["data:x\n\n", "data:  y\n\n"])).toEqual(["x", " y"]);
  });

  it("ignores other fields and messages without data", () => {
    expect(feed(["event: ping\nid: 4\n\n", "retry: 10\ndata: z\n\n"])).toEqual([
      "z",
    ]);
  });
});
