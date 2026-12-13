// Unit tests for the kit's tables and helpers (ADR-0006 §7).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  BadArgumentError,
  HubUnreachableError,
  InternalError,
  NeedsAnswerError,
  UnknownCommandError,
  UnknownFlagError,
  count,
  detectModes,
  docsUrl,
  duration,
  errorCodes,
  exitCodeOf,
  runnerOf,
  shellQuote,
  t,
  warningCodes,
  type CheckFailure,
  type CliError,
} from "../../src/kit/index.js";
import {
  FrameworkUnsupportedError,
  InstallFailedError,
  NoPackageJsonError,
} from "../../src/commands/init/errors.js";
import { RulesIncompatibleError } from "../../src/commands/pair/errors.js";
import {
  PythonAppError,
  PythonEnvError,
} from "../../src/commands/init/python-errors.js";
import {
  EnvFileTrackedError,
  FileUnwritableError,
  ManifestMissingError,
} from "../../src/commands/shared/pairing-errors.js";
import {
  ContractsChangedError,
  NothingToRollBackError,
  RuleSyntaxError,
  RulesChangedError,
  RulesInvalidError,
} from "../../src/commands/rules/errors.js";
import {
  OperatorTokenInvalidError,
  OperatorTokenMissingError,
} from "../../src/operator.js";
import { AuditChainBrokenError } from "../../src/commands/audit/errors.js";
import {
  DaemonNotRunningError,
  LinkAppIdTooLongError,
  LinkAppUnknownError,
  LinkCodeError,
  LinkInsecureUrlError,
  LinkOtherHubError,
  LinkUnreachableError,
} from "../../src/commands/daemon/link-errors.js";
import { LinkNotFoundError } from "../../src/commands/links/errors.js";
import { LinkUnsupportedError } from "../../src/commands/shared/link.js";
import {
  DaemonStartFailedError,
  DaemonStopFailedError,
  PortInUseError,
} from "../../src/commands/daemon/errors.js";
import {
  HubBinaryInvalidError,
  HubBinaryMissingError,
  PlatformUnsupportedError,
} from "../../src/daemon/index.js";
import { notWrittenFailure } from "../../src/commands/rules/pull-copy.js";
import {
  DevAlreadyRunningError,
  DevHubStartFailedError,
  DevHubStoppedError,
} from "../../src/commands/dev/errors.js";
import { DevHubStartError } from "../../src/devhub/index.js";
import {
  ReplayFailedError,
  ReplayTooLargeError,
} from "../../src/commands/replay/errors.js";
import {
  TokenInvalidError,
  TokenMissingError,
  TokenOtherAppError,
} from "../../src/commands/test/errors.js";
import {
  AppManagedError,
  ConsentFailedError,
  HubError,
  McpAuthorizationError,
  McpSignInError,
  McpUnreachableError,
  NotAHubError,
  PairingCodeExpiredError,
  PairingCodeInvalidError,
  PairingCodeUsedError,
  ScopeMissingError,
  ServerAuthorizationError,
  TooManyAttemptsError,
  VersionConflictError,
} from "../../src/hub/index.js";
import {
  ManifestInvalidError,
  ManifestYamlError,
} from "../../src/manifest/index.js";
import { sectionLines } from "../../src/kit/blocks.js";
import { CODE_FORMAT } from "../../src/kit/codes.js";
import { escapeData, fit, piecesOf, type Look } from "../../src/kit/render.js";
import { paint, roleColor, sgr } from "../../src/kit/style.js";
import { symbols } from "../../src/kit/symbols.js";

describe("format helpers", () => {
  it.each([
    [0, "0 actions"],
    [1, "1 action"],
    [2, "2 actions"],
    [1000, "1000 actions"],
  ])("count(%i)", (n, expected) => {
    expect(count(n, "action")).toBe(expected);
  });

  it("count takes an irregular plural", () => {
    expect(count(2, "entry", "entries")).toBe("2 entries");
  });

  it.each([
    [0, "<0.1s"],
    [99, "<0.1s"],
    [300, "0.3s"],
    [59_940, "59.9s"],
    [59_960, "1m 0s"],
    [72_000, "1m 12s"],
  ])("duration(%i)", (ms, expected) => {
    expect(duration(ms)).toBe(expected);
  });

  it.each([
    ["rules/", "rules/"],
    ["my rules/", '"my rules/"'],
    ["https://hub.acme.internal", "https://hub.acme.internal"],
    ['say "hi" $HOME', '"say \\"hi\\" \\$HOME"'],
    ["", '""'],
  ])("shellQuote(%j)", (arg, expected) => {
    expect(shellQuote(arg)).toBe(expected);
  });

  it("t.koopla quotes its arguments", () => {
    expect(t.koopla("rules", "apply", "my rules/")).toEqual({
      role: "koopla",
      text: 'rules apply "my rules/"',
    });
  });

  it.each([
    [{ npm_command: "exec" }, "npx koopla"],
    [{ npm_command: "dlx" }, "npx koopla"],
    [{ npm_command: "run-script" }, "koopla"],
    [{}, "koopla"],
  ])("runnerOf(%j)", (env, expected) => {
    expect(runnerOf(env)).toBe(expected);
  });
});

describe("modes, per stream (ADR-0006 §2)", () => {
  const tty = { isTTY: true, columns: 120 };
  const pipe = { isTTY: false };
  const utf8 = { LANG: "en_US.UTF-8" };
  const modes = (overrides: Partial<Parameters<typeof detectModes>[0]>) =>
    detectModes({
      json: false,
      noColor: false,
      env: utf8,
      stdout: tty,
      stderr: tty,
      stdin: tty,
      ...overrides,
    });

  it("pretty and live in a terminal, capped at 100 columns", () => {
    expect(modes({})).toEqual({
      stdout: { kind: "pretty", live: true, glyphs: true, width: 100 },
      stderr: { kind: "pretty", live: true, glyphs: true, width: 100 },
      interactive: true,
    });
  });

  it("narrower terminals keep their width", () => {
    expect(
      modes({ stdout: { isTTY: true, columns: 60 } }).stdout,
    ).toMatchObject({ width: 60 });
  });

  it("--json wins over everything, and is never interactive", () => {
    expect(
      modes({ json: true, noColor: true, env: { ...utf8, FORCE_COLOR: "1" } }),
    ).toEqual({
      stdout: { kind: "json" },
      stderr: { kind: "json" },
      interactive: false,
    });
  });

  it.each([
    ["--no-color", { noColor: true }],
    ["NO_COLOR", { env: { ...utf8, NO_COLOR: "1" } }],
    [
      "NO_COLOR over FORCE_COLOR",
      { env: { ...utf8, NO_COLOR: "1", FORCE_COLOR: "1" } },
    ],
    ["TERM=dumb", { env: { ...utf8, TERM: "dumb" } }],
  ])("plain with %s", (_, overrides) => {
    expect(modes(overrides).stdout).toEqual({ kind: "plain" });
  });

  it("an empty NO_COLOR doesn't count", () => {
    expect(modes({ env: { ...utf8, NO_COLOR: "" } }).stdout.kind).toBe(
      "pretty",
    );
  });

  it("each stream has its own mode", () => {
    const piped = modes({ stdout: pipe });
    expect(piped.stdout).toEqual({ kind: "plain" });
    expect(piped.stderr.kind).toBe("pretty");
    expect(piped.interactive).toBe(true);
  });

  it("FORCE_COLOR colours a pipe, without animation, at 80 columns", () => {
    expect(
      modes({ stdout: pipe, env: { ...utf8, FORCE_COLOR: "1" } }).stdout,
    ).toEqual({
      kind: "pretty",
      live: false,
      glyphs: true,
      width: 80,
    });
    expect(
      modes({ stdout: pipe, env: { ...utf8, FORCE_COLOR: "0" } }).stdout,
    ).toEqual({ kind: "plain" });
  });

  it("FORCE_COLOR colours a dumb terminal too, without animation", () => {
    expect(
      modes({ env: { ...utf8, TERM: "dumb", FORCE_COLOR: "1" } }).stdout,
    ).toEqual({ kind: "pretty", live: false, glyphs: true, width: 80 });
  });

  it("is interactive only when stdin and stderr are terminals", () => {
    expect(modes({ stdin: pipe }).interactive).toBe(false);
    expect(modes({ stderr: pipe }).interactive).toBe(false);
    expect(modes({ stdout: pipe }).interactive).toBe(true);
  });

  it.each([
    [{ LANG: "en_US.UTF-8" }, true],
    [{ LANG: "en_US.utf8" }, true],
    [{ LC_ALL: "C", LANG: "en_US.UTF-8" }, false],
    [{ LC_CTYPE: "UTF-8", LANG: "C" }, true],
    [{}, false],
    [{ WT_SESSION: "1" }, true],
  ])("glyphs follow the effective locale %j", (env, glyphs) => {
    expect(modes({ env }).stdout).toMatchObject({ glyphs });
  });
});

describe("colour", () => {
  it("has a style for exactly the terminal colours in design/tokens.json", () => {
    const require = createRequire(import.meta.url);
    const tokens = JSON.parse(
      readFileSync(require.resolve("@koopla/design/tokens.json"), "utf8"),
    ) as {
      color: { terminal: Record<string, unknown> };
    };
    const names = Object.keys(tokens.color.terminal).filter(
      (key) => !key.startsWith("$"),
    );
    expect(Object.keys(sgr).sort()).toEqual(names.sort());
  });

  it("maps each role and colour to its SGR code (OUTPUT.md §2)", () => {
    expect(sgr).toEqual({
      green: "32",
      red: "31",
      yellow: "33",
      blue: "34",
      "bright-black": "90",
      "bold-white": "1",
    });
    expect(roleColor).toEqual({
      subject: "bold-white",
      detail: "bright-black",
      advice: null,
      command: "green",
      koopla: "green",
      path: "blue",
      link: "blue",
      type: "blue",
      bad: "red",
      good: "green",
      attention: "yellow",
    });
  });

  it("closes every span with a reset", () => {
    expect(paint("✓", "green")).toBe("\u001b[32m✓\u001b[0m");
    expect(paint("koopla.json", "bold-white")).toBe(
      "\u001b[1mkoopla.json\u001b[0m",
    );
    expect(paint("body", null)).toBe("body");
  });

  it("gives every symbol one glyph and one plain word", () => {
    const glyphs = Object.values(symbols).map((s) => s.glyph);
    const words = Object.values(symbols).map((s) => s.word);
    expect(new Set(glyphs).size).toBe(glyphs.length);
    expect(new Set(words).size).toBe(words.length);
    for (const word of words) expect(word.length).toBeLessThan(6);
  });
});

describe("fitting a line to the width (OUTPUT.md §8)", () => {
  const look: Look = {
    pretty: true,
    color: false,
    glyphs: true,
    width: 40,
    runner: "koopla",
  };
  const line = (text: string): string[] =>
    fit({ lead: [], hang: 2, body: piecesOf(text, look) }, look);

  it("wraps at spaces with a hanging indent, keeping the spaces it doesn't break at", () => {
    expect(
      line("/version  must be a semver version, such as 1.2.0 or 2.0.0-beta.1"),
    ).toEqual([
      "/version  must be a semver version, such",
      "  as 1.2.0 or 2.0.0-beta.1",
    ]);
  });

  it("prints a token wider than the line whole, on a line of its own", () => {
    const token = `"^(${"0|[1-9][0-9]*".repeat(4)})$"`;
    expect(line(`/version  must match pattern ${token} here`)).toEqual([
      "/version  must match pattern",
      // The terminal soft-wraps the token; "here" follows where it ends.
      `  ${token} here`,
    ]);
  });

  it("doesn't break before a too-wide token that starts the line", () => {
    const token = "x".repeat(50);
    expect(line(`${token} after`)).toEqual([`${token} after`]);
  });

  it("wraps a section row under its first cell when its last cell can't fit after its columns", () => {
    const rows = [
      {
        symbol: "failed" as const,
        cells: ["x".repeat(20), "input.id", "a → b", "breaking"] as const,
      },
      {
        symbol: "done" as const,
        cells: ["short", "output", "matches"] as const,
      },
    ];
    expect(
      sectionLines(
        null,
        rows,
        { ...look, width: 50 },
        {
          indent: 2,
          gaps: [2, 2, 4],
        },
      ),
    ).toEqual([
      `  ✕ ${"x".repeat(20)}  input.id  a → b`,
      "    breaking",
      `  ✓ short${" ".repeat(17)}output    matches`,
    ]);
  });
});

describe("escaping data", () => {
  it.each([
    ["shop\u001b[2J", "shop"],
    ["\u001b[31mred\u001b[0m", "red"],
    ["\u001b]8;;https://evil.example\u0007link\u001b]8;;\u0007", "link"],
    ["\u001b]0;title\u001b\\", ""],
    ["line\nforged", "line\\x0aforged"],
    ["tab\there", "tab\\x09here"],
    ["bell\u0007", "bell\\x07"],
    ["c1\u009b2J", "c1"],
    ["del\u007f", "del\\x7f"],
    ["lone \u001b", "lone \\x1b"],
    ["ショップ 📬 café", "ショップ 📬 café"],
  ])("escapeData(%j)", (input, expected) => {
    expect(escapeData(input)).toBe(expected);
  });
});

describe("the code catalogue (ADR-0006 §5)", () => {
  const codes = [...Object.keys(errorCodes), ...Object.keys(warningCodes)];

  it.each(codes)("%s is E- or W- and upper-kebab", (code) => {
    expect(code).toMatch(CODE_FORMAT);
  });

  it("derives a unique docs page from each code", () => {
    expect(docsUrl("E-HUB-UNREACHABLE")).toBe(
      "https://koopla.dev/docs/errors/hub-unreachable",
    );
    expect(docsUrl("W-SCHEMA-ANY")).toBe(
      "https://koopla.dev/docs/errors/schema-any",
    );
    const urls = codes.map((code) => docsUrl(code as never));
    expect(new Set(urls).size).toBe(urls.length);
  });

  const errors: readonly CliError[] = [
    new UnknownCommandError("rule apply", "rules apply"),
    new UnknownFlagError("--hbu", "pair", {
      flag: "--hub",
      argv: ["pair", "--hub"],
    }),
    new BadArgumentError("--hub", "isn't a URL"),
    new NeedsAnswerError("Hub address", "hub", true),
    new HubUnreachableError("http://localhost:7400", "refused"),
    new InternalError({ cause: new Error("boom") }, ["pair"]),
    new NoPackageJsonError(".."),
    new FrameworkUnsupportedError(["package.json"]),
    new PythonEnvError("no_python", {
      project: {
        root: "/app",
        name: "shop",
        version: "0.1.0",
        dependencies: new Set(["fastapi"]),
        declaredIn: ["pyproject.toml"],
        listedIn: "pyproject.toml",
        requirements: undefined,
        packageManager: "uv",
        frameworks: [{ id: "fastapi", name: "FastAPI", version: "0.115.6" }],
        pythonVersion: "3.11",
      },
      interpreter: {
        command: "python3",
        environment: undefined,
        pip: "python3 -m pip",
      },
    }),
    new PythonAppError(
      { reason: "not_found", files: 3 },
      { frameworks: ["FastAPI"], packages: "uv sync" },
    ),
    new ManifestInvalidError(
      { kind: "invalid", problems: [] },
      { why: "", tries: [] },
    ),
    new ManifestYamlError("koopla.yaml", { title: "", why: "", tries: [] }),
    new InstallFailedError(
      "@koopla/sdk",
      "pnpm add @koopla/sdk",
      1,
      ["koopla.json"],
      [],
      "",
    ),
    new ManifestMissingError(),
    new NotAHubError(
      "http://localhost:3000",
      { kind: "status", status: 200 },
      "pair",
    ),
    new PairingCodeInvalidError("http://localhost:7400", "KPL-7Q4-M2X"),
    new PairingCodeExpiredError("KPL-7Q4-M2X"),
    new PairingCodeUsedError("KPL-7Q4-M2X"),
    new TooManyAttemptsError(42, "KPL-7Q4-M2X"),
    new ScopeMissingError("events:publish", "shop"),
    new VersionConflictError("shop", "2.4.1", "KPL-7Q4-M2X"),
    new HubError(
      "The hub couldn't pair shop",
      { code: "x", detail: "y" },
      "pair",
    ),
    new EnvFileTrackedError(".env.local"),
    new FileUnwritableError(".env.local", { spent: false, reason: "folder" }),
    new RulesIncompatibleError("shop", "2.4.1", 1, [], false),
    new McpUnreachableError(
      {
        server: "https://mailer.acme.internal/mcp",
        app: "mailer",
        code: "KPL-7Q4-M2X",
      },
      "It didn't answer.",
    ),
    new McpAuthorizationError(
      {
        server: "https://mailer.acme.internal/mcp",
        app: "mailer",
        code: "KPL-7Q4-M2X",
      },
      new ServerAuthorizationError("authorization", "It answered 401."),
      "no-terminal",
    ),
    new McpSignInError(
      {
        server: "https://mailer.acme.internal/mcp",
        app: "mailer",
        code: "KPL-7Q4-M2X",
      },
      "https://auth.acme.internal",
      new ConsentFailedError("denied"),
    ),
    new AppManagedError({
      server: "https://mailer.acme.internal/mcp",
      app: "mailer",
      code: "KPL-7Q4-M2X",
    }),
    new OperatorTokenMissingError(),
    new OperatorTokenInvalidError({ kind: "other", source: "env" }),
    new RuleSyntaxError([], ["rules", "apply"]),
    new RulesInvalidError({
      title: "",
      why: "",
      groups: [],
      tries: [],
      problems: [],
    }),
    new RulesChangedError("hub.local", 9, ["rules", "apply"], false),
    new ContractsChangedError("hub.local", 3, ["rules", "apply"]),
    new NothingToRollBackError("hub.local", "rules/"),
    new AuditChainBrokenError(
      { intact: false, entries: 0, head: null, breaks: [], more: 0 },
      "http://localhost:7400",
      "hub.local",
      "UTC",
    ),
    new ReplayTooLargeError({}),
    new ReplayFailedError({
      count: 0,
      failures: [],
      seeWhy: "http://localhost:7400/events?status=failed",
      again: t.koopla("replay", "--all"),
    }),
    new TokenMissingError("budget"),
    new TokenInvalidError("budget", {
      kind: "malformed",
      looks: "operator",
      source: "env",
    }),
    new TokenOtherAppError("budget", "invoicer", "env_file"),
    new PlatformUnsupportedError("freebsd"),
    new HubBinaryMissingError(false, []),
    new HubBinaryInvalidError("/bin/true", { kind: "timeout" }, ""),
    new PortInUseError("hub", "linux"),
    new DaemonStartFailedError("linux", "/home/ada/.config/koopla/hub.log", []),
    new DaemonStopFailedError("linux", 4242),
    new DaemonNotRunningError("link", ["daemon", "link"]),
    new LinkCodeError(
      "invalid",
      "KPL-7Q4-M2X",
      "https://hub.team.dev",
      "hub.team.dev",
    ),
    new LinkUnreachableError({
      command: "link",
      hub: "https://hub.team.dev",
      detail: "Can't reach hub.team.dev: connection refused",
      code: true,
      argv: ["daemon", "link"],
    }),
    new LinkUnsupportedError(
      "hub.team.dev",
      t.koopla("links", "list"),
      true,
      {},
    ),
    new LinkOtherHubError("https://hub.acme.dev", true, ["daemon", "link"]),
    new LinkInsecureUrlError("http://hub.team.dev", ["daemon", "link"]),
    new LinkAppUnknownError("notse", ["notes"]),
    new LinkAppIdTooLongError("x".repeat(43), undefined),
    new LinkNotFoundError("adda", "hub.team.dev", ["ada"]),
    new DevHubStartFailedError(new DevHubStartError({ kind: "timeout" })),
    new DevHubStoppedError("localhost:7400", "~/invoicer", null),
    new DevAlreadyRunningError(4242, ".env.local"),
  ];

  /** Codes a command returns only as its check's failure, with its copy. */
  const failures: readonly CheckFailure[] = [
    notWrittenFailure(
      [],
      { hubName: "hub.local", hub: "", folder: "rules/", outside: "" },
      false,
    ),
  ];

  it("has one error class or check failure per catalogued code", () => {
    expect([...errors, ...failures].map((e) => e.code).sort()).toEqual(
      Object.keys(errorCodes).sort(),
    );
  });

  it.each(errors.map((e) => [e.code, e] as const))(
    "%s exits with its catalogued code",
    (_, error) => {
      expect(exitCodeOf(error)).toBe(errorCodes[error.code].exit);
    },
  );

  it("maps usage to 2, an unreachable hub to 3 and the rest to 1", () => {
    expect(errorCodes["E-UNKNOWN-COMMAND"].exit).toBe(2);
    expect(errorCodes["E-NEEDS-ANSWER"].exit).toBe(2);
    expect(errorCodes["E-HUB-UNREACHABLE"].exit).toBe(3);
    expect(errorCodes["E-INTERNAL"].exit).toBe(1);
  });

  it.each([
    ["refused", "Nothing is listening on port 7400."],
    ["dns", "No address found for localhost."],
    ["tls", "The TLS handshake with localhost failed."],
    ["timeout", "localhost didn't answer in time."],
  ] as const)("explains an unreachable hub: %s", (reason, why) => {
    expect(new HubUnreachableError("http://localhost:7400", reason).why).toBe(
      why,
    );
  });

  it("Error.message is the plain title", () => {
    expect(
      new BadArgumentError("--hub", ["isn't ", t.subject("a URL")]).message,
    ).toBe("--hub isn't a URL");
  });
});
