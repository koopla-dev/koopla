import { ActionError } from "@koopla/sdk";
import { describe, expect, it } from "vitest";
import {
  answer,
  excerpt,
  failure,
  maxBodyChars,
  reach,
} from "../src/response.js";

function thrown(call: () => unknown): ActionError {
  try {
    call();
  } catch (error) {
    return error as ActionError;
  }
  throw new Error("did not throw");
}

const op = "POST /invoices";

describe("answer: ADR-0037 §6's table", () => {
  it("answers 2xx with the JSON body", () => {
    expect(answer(op, 201, '{"id":"inv_1"}')).toEqual({ id: "inv_1" });
  });

  it.each(["", "  \n"])("answers 2xx with no content as null: %j", (text) => {
    expect(answer(op, 204, text)).toBeNull();
  });

  it("answers a 2xx body that isn't JSON with 502", () => {
    const error = thrown(() => answer(op, 200, "<html>"));
    expect(error.code).toBe(502);
    expect(error.data).toEqual({ status: 200, body: "<html>" });
  });

  it.each([400, 422])(
    "answers %i with -32602, which the hub never retries",
    (status) => {
      const error = thrown(() => answer(op, status, '{"detail":"bad"}'));
      expect(error.code).toBe(-32602);
      expect(error.data).toEqual({ status, body: { detail: "bad" } });
      expect(error.message).toContain(op);
    },
  );

  it.each([401, 404, 409, 429, 500, 503, 301])(
    "answers %i with its status as the code, which the hub retries",
    (status) => {
      const error = thrown(() => answer(op, status, "nope"));
      expect(error.code).toBe(status);
      expect(error.data).toEqual({ status, body: "nope" });
      expect(error.message).toBe(`${op} answered ${String(status)}`);
    },
  );

  it("cuts a long body to 4 KiB, as text", () => {
    const body = JSON.stringify({ a: "x".repeat(maxBodyChars) });
    const error = thrown(() => answer(op, 500, body));
    const data = error.data as { body: string };
    expect(typeof data.body).toBe("string");
    expect(data.body).toHaveLength(maxBodyChars);
  });
});

describe("excerpt", () => {
  it("parses JSON, and keeps anything else as text", () => {
    expect(excerpt('{"a":1}')).toEqual({ a: 1 });
    expect(excerpt("plain")).toBe("plain");
    expect(excerpt("")).toBe("");
  });
});

describe("reach: whether a failed fetch sent the request", () => {
  const fetchFailed = (code: string): Error =>
    new TypeError("fetch failed", {
      cause: Object.assign(new Error(code), { code }),
    });

  it.each([
    "ECONNREFUSED",
    "ENOTFOUND",
    "EAI_AGAIN",
    "CERT_HAS_EXPIRED",
    "ERR_TLS_CERT_ALTNAME_INVALID",
  ])("says %s did not reach the upstream", (code) => {
    expect(reach(fetchFailed(code))).toBe("not_reached");
  });

  it.each(["ECONNRESET", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "EPIPE"])(
    "says %s may have run the request",
    (code) => {
      expect(reach(fetchFailed(code))).toBe("unknown");
    },
  );

  it("treats a timeout, an abort and anything unknown as unknown", () => {
    expect(reach(new DOMException("timed out", "TimeoutError"))).toBe(
      "unknown",
    );
    expect(reach(new DOMException("aborted", "AbortError"))).toBe("unknown");
    expect(reach("a string")).toBe("unknown");
  });
});

describe("failure", () => {
  it("answers 502 when nothing was reached, and 504 with no answer", () => {
    const refused = failure(op, "not_reached");
    expect(refused.code).toBe(502);
    expect(refused.data).toEqual({ status: null, body: null });
    expect(failure(op, "unknown").code).toBe(504);
  });
});
