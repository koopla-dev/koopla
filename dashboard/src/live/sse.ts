/**
 * Parses a text/event-stream (the WHATWG Server-Sent Events format) from
 * text chunks as they arrive. Only `data` fields are used: the hub's stream
 * has no event names or ids (ADR-0008 §3).
 */
export class SseParser {
  private buffer = "";
  /** The last chunk ended with \r, so a leading \n is part of that ending. */
  private afterCR = false;
  private data: string[] = [];

  /** Adds a chunk and returns the data of every message it completed. */
  push(chunk: string): string[] {
    let text = chunk;
    if (this.afterCR && text.startsWith("\n")) text = text.slice(1);
    this.afterCR = text.endsWith("\r");
    this.buffer += text;

    const messages: string[] = [];
    const lines = this.buffer.split(/\r\n|\r|\n/);
    this.buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line === "") {
        if (this.data.length > 0) messages.push(this.data.join("\n"));
        this.data = [];
      } else if (line.startsWith("data:")) {
        const value = line.slice("data:".length);
        this.data.push(value.startsWith(" ") ? value.slice(1) : value);
      }
      // Comments (":") and other fields carry nothing the dashboard uses.
    }
    return messages;
  }
}
