// The why of a failed dev hub (ADR-0036 §2): the last level=ERROR line of
// hub.log, its msg and error, as Go's slog text handler writes them.
import { describe, expect, it } from "vitest";
import { lastLoggedError } from "../../src/devhub/index.js";

describe("lastLoggedError", () => {
  it("takes the last ERROR line's msg and error, unquoted", () => {
    const log = [
      'time=2026-12-12T09:14:03.120Z level=ERROR msg="first" error="old"',
      'time=2026-12-12T09:14:03.121Z level=INFO msg="koopla-hub listening" addr=127.0.0.1:7400',
      'time=2026-12-12T09:14:03.122Z level=ERROR msg="koopla-hub can\'t start" error="listen tcp 127.0.0.1:7400: bind: address already in use"',
      "time=2026-12-12T09:14:03.123Z level=INFO msg=stopped",
      "",
    ].join("\n");
    expect(lastLoggedError(log)).toEqual({
      msg: "koopla-hub can't start",
      error: "listen tcp 127.0.0.1:7400: bind: address already in use",
    });
  });

  it("reads bare values, escaped quotes and CRLF lines", () => {
    const log =
      'level=ERROR msg=failed error="open \\"C:\\\\hub.db\\": denied"\r\n';
    expect(lastLoggedError(log)).toEqual({
      msg: "failed",
      error: 'open "C:\\hub.db": denied',
    });
  });

  it("has no error when the line has none", () => {
    expect(lastLoggedError('level=ERROR msg="it broke"\n')).toEqual({
      msg: "it broke",
      error: undefined,
    });
  });

  it("is undefined with no ERROR line, or no log", () => {
    expect(lastLoggedError('level=INFO msg="fine"\n')).toBeUndefined();
    expect(lastLoggedError("")).toBeUndefined();
    expect(lastLoggedError(undefined)).toBeUndefined();
  });

  it("doesn't take an ERROR inside a value", () => {
    expect(
      lastLoggedError('level=INFO msg="saw level=ERROR in a payload"\n'),
    ).toBeUndefined();
  });
});
