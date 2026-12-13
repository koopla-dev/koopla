// koopla init in a Python app, in every state of spec cli-init §12.9, each
// in pretty, no-color and json, on recorded scans (ADR-0033 §12). The
// Designer reviews the pretty snapshots against the spec.
import { afterAll, describe, expect, it } from "vitest";
import { init } from "../../src/commands/init/index.js";
import { checkDocument } from "../../src/manifest/index.js";
import {
  cleanApps,
  copyApp,
  edit,
  read,
  remove,
  write,
} from "../support/apps.js";
import { fakeHost } from "../support/host.js";
import { snapshot, VERSION, type Invocation } from "../support/modes.js";
import {
  copyPythonApp,
  recorded,
  recordedScans,
  scanError,
} from "../support/python.js";
import { run } from "../../src/cli.js";

const npx = { npm_command: "exec" };

interface State {
  /** Arguments after init, in a terminal. */
  readonly argv?: readonly string[];
  /** Arguments after init with --json, where nothing can be asked. */
  readonly json?: readonly string[];
  readonly answers?: readonly string[];
  readonly app: () => string;
  readonly exec: Invocation["exec"];
}

/** Snapshots one state of init in pretty, no-color and json. */
async function state(name: string, s: State): Promise<void> {
  const base: Invocation = {
    commands: [init],
    env: npx,
    cwd: s.app,
    ...(s.answers === undefined ? {} : { answers: s.answers }),
    ...(s.exec === undefined ? {} : { exec: s.exec }),
  };
  await snapshot(`commands/init.${name}`, ["init", ...(s.argv ?? [])], base, [
    "pretty",
    "no-color",
  ]);
  await snapshot(
    `commands/init.${name}`,
    ["init", ...(s.json ?? s.argv ?? [])],
    base,
    ["json"],
  );
}

/** fastapi-orders with pip: requirements.txt pins FastAPI, and no lockfile. */
function pipOrders(): string {
  const app = copyPythonApp("fastapi-orders");
  remove(app, "uv.lock");
  edit(
    app,
    "pyproject.toml",
    'dependencies = ["fastapi>=0.115", "uvicorn>=0.30"]',
    "dependencies = []",
  );
  write(app, "requirements.txt", "fastapi==0.115.6\nuvicorn>=0.30\n");
  return app;
}

/** A scan of fastapi-orders in a Python where koopla doesn't import. */
const ORDERS_WITHOUT_KOOPLA = {
  ...(recorded("fastapi-orders") as object),
  koopla: false,
};

const ORDERS_CHOICES = ["--actions", "create_order,get_order", "--yes"];

afterAll(cleanApps);

describe("koopla init in a Python app: first runs", () => {
  it("python-first-run: FastAPI with uv", async () => {
    await state("python-first-run", {
      app: () => copyPythonApp("fastapi-orders"),
      exec: recordedScans("fastapi-orders"),
      answers: ["\r"],
      json: ORDERS_CHOICES,
    });
  });

  it("python-first-run-pip: neither listed nor importable", async () => {
    await state("python-first-run-pip", {
      app: pipOrders,
      exec: recordedScans("fastapi-orders", { scan: ORDERS_WITHOUT_KOOPLA }),
      answers: ["\r"],
      json: ORDERS_CHOICES,
    });
  });

  it("python-first-run-flask: a factory, Flask's origins and a body", async () => {
    await state("python-first-run-flask", {
      app: () => copyPythonApp("flask-shop"),
      exec: recordedScans("flask-shop"),
      answers: ["\r"],
      json: ["--actions", "get_order,refund_order", "--yes"],
    });
  });

  it("python-first-run-sdk: one action and one event declared", async () => {
    await state("python-first-run-sdk", {
      app: () => copyPythonApp("fastapi-sdk"),
      exec: recordedScans("fastapi-sdk"),
      answers: ["\r", "\r"],
      json: ["--yes"],
    });
  });

  it("python-target: --target names one of two apps", async () => {
    await state("python-target", {
      app: () => copyPythonApp("fastapi-two"),
      exec: recordedScans("fastapi-two"),
      argv: ["--target", "shop.main:api"],
      answers: ["\r"],
      json: ["--target", "shop.main:api", "--yes"],
    });
  });

  it("python-schema-unsupported: a type Pydantic can't describe", async () => {
    await state("python-schema-unsupported", {
      app: () => copyPythonApp("fastapi-unsupported"),
      exec: recordedScans("fastapi-unsupported"),
      argv: ["--actions", "get_job"],
      json: ["--actions", "get_job", "--yes"],
    });
  });

  it("python-nothing-found: no routes", async () => {
    await state("python-nothing-found", {
      app: () => copyPythonApp("fastapi-empty"),
      exec: recordedScans("fastapi-empty"),
      json: ["--yes"],
    });
  });
});

describe("koopla init in a Python app: later runs", () => {
  it("python-later-nothing: examples/invoicer-py with --yes", async () => {
    await state("python-later-nothing", {
      app: () => copyPythonApp("invoicer-py"),
      exec: recordedScans("invoicer-py"),
      argv: ["--yes"],
    });
  });
});

describe("koopla init in a Python app: E-PYTHON-ENV", () => {
  it("python-env-no-python: nothing to run the scan in", async () => {
    await state("python-env-no-python", {
      app: () => copyPythonApp("fastapi-orders", { venv: false }),
      exec: recordedScans("fastapi-orders", { notStarted: true }),
    });
  });

  it("python-env-old-python: Python 3.9 in .venv", async () => {
    await state("python-env-old-python", {
      app: () => copyPythonApp("fastapi-orders"),
      exec: recordedScans("fastapi-orders", {
        discover: scanError({ reason: "old_python", python: "3.9.6" }),
      }),
    });
  });

  it("python-env-packages: fastapi doesn't import", async () => {
    await state("python-env-packages", {
      app: () => copyPythonApp("fastapi-orders"),
      exec: recordedScans("fastapi-orders", {
        scan: scanError({
          reason: "packages_missing",
          python: "3.13.1",
          module: "fastapi",
        }),
      }),
    });
  });

  it("python-env-koopla: the code imports koopla, which isn't installed", async () => {
    await state("python-env-koopla", {
      app: () => copyPythonApp("fastapi-orders"),
      exec: recordedScans("fastapi-orders", {
        scan: scanError({
          reason: "koopla_missing",
          python: "3.13.1",
          module: "koopla",
          file: "app/koopla.py",
        }),
      }),
    });
  });
});

describe("koopla init in a Python app: E-PYTHON-APP", () => {
  it("python-app-not-found: no FastAPI object", async () => {
    await state("python-app-not-found", {
      app: () => copyPythonApp("fastapi-none"),
      exec: recordedScans("fastapi-none"),
    });
  });

  it("python-app-not-found-flask: no Flask object or factory", async () => {
    await state("python-app-not-found-flask", {
      app: () => {
        const app = copyPythonApp("fastapi-none");
        edit(app, "pyproject.toml", '"fastapi>=0.115"', '"flask>=3"');
        return app;
      },
      exec: recordedScans("fastapi-none"),
    });
  });

  it("python-app-target-missing: --target names a module that isn't there", async () => {
    await state("python-app-target-missing", {
      app: () => copyPythonApp("fastapi-orders"),
      exec: recordedScans("fastapi-orders"),
      argv: ["--target", "app.mian:app"],
    });
  });

  it("python-app-ambiguous: two FastAPI objects", async () => {
    await state("python-app-ambiguous", {
      app: () => copyPythonApp("fastapi-two"),
      exec: recordedScans("fastapi-two"),
    });
  });

  it("python-app-several-sdk: two Koopla objects", async () => {
    await state("python-app-several-sdk", {
      app: () => copyPythonApp("fastapi-two-sdk"),
      exec: recordedScans("fastapi-two-sdk"),
    });
  });

  it("python-app-import-failed: the import raises KeyError", async () => {
    await state("python-app-import-failed", {
      app: () => copyPythonApp("fastapi-broken"),
      exec: recordedScans("fastapi-broken"),
    });
  });
});

describe("koopla init in a Python app: §8's and §5's new copy", () => {
  it("framework-unsupported-python: neither FastAPI nor Flask", async () => {
    await state("framework-unsupported-python", {
      app: () => {
        const app = copyPythonApp("fastapi-orders");
        edit(app, "pyproject.toml", '"fastapi>=0.115", ', "");
        return app;
      },
      exec: recordedScans("fastapi-orders"),
    });
  });

  it("target-in-javascript: --target in a Next.js app", async () => {
    await state("target-in-javascript", {
      app: () => copyApp("next-shop"),
      exec: undefined,
      argv: ["--target", "app.main:app"],
    });
  });
});

describe("koopla init in a Python app: what it writes and runs", () => {
  /** Runs init in an app with no terminal; the host shows what ran. */
  async function runIn(
    app: string,
    argv: readonly string[],
    exec: NonNullable<Invocation["exec"]>,
    env: Readonly<Record<string, string>> = npx,
  ) {
    const host = fakeHost({ cwd: app, exec, env });
    const exit = await run(["init", ...argv], VERSION, host, [init]);
    return { exit, host };
  }

  it("writes a koopla.json the spec's checker accepts", async () => {
    const app = copyPythonApp("fastapi-orders");
    const { exit } = await runIn(
      app,
      ORDERS_CHOICES,
      recordedScans("fastapi-orders"),
    );
    expect(exit).toBe(0);
    const document = JSON.parse(read(app, "koopla.json")) as unknown;
    expect(checkDocument(document)).toEqual([]);
    expect(document).toMatchObject({
      app: "orders",
      version: "0.3.0",
      transport: { kind: "http", url: "http://localhost:8000/koopla" },
    });
  });

  it("runs the scanner in .venv's Python, without KOOPLA_*, then uv add koopla", async () => {
    const app = copyPythonApp("fastapi-orders");
    const { exit, host } = await runIn(
      app,
      ORDERS_CHOICES,
      recordedScans("fastapi-orders"),
      { ...npx, KOOPLA_HUB: "http://localhost:7400", KOOPLA_TOKEN: "t" },
    );
    expect(exit).toBe(0);
    const [discover, scan, add] = host.execs;
    expect(discover?.command).toBe(`${app}/.venv/bin/python`);
    expect(discover?.args).toEqual([
      "-m",
      "koopla_scan",
      "--root",
      app,
      "--framework",
      "fastapi",
      "--discover",
    ]);
    expect(scan?.args).not.toContain("--discover");
    for (const ran of [discover, scan]) {
      expect(ran?.env?.["KOOPLA_HUB"]).toBeUndefined();
      expect(ran?.env?.["KOOPLA_TOKEN"]).toBeUndefined();
      expect(ran?.env?.["PYTHONPATH"]).toMatch(/\/cli\/python$/u);
    }
    expect(add).toMatchObject({ command: "uv", args: ["add", "koopla"] });
  });

  it("runs $VIRTUAL_ENV's Python, and names it with ~", async () => {
    const app = copyPythonApp("fastapi-orders", { venv: false });
    const { host } = await runIn(
      app,
      [...ORDERS_CHOICES, "--no-install"],
      recordedScans("fastapi-orders"),
      { ...npx, HOME: "/home/ada", VIRTUAL_ENV: "/home/ada/envs/orders" },
    );
    expect(host.execs[0]?.command).toBe("/home/ada/envs/orders/bin/python");
    expect(host.text("stdout") + host.text("stderr")).toContain(
      "~/envs/orders",
    );
  });

  it("puts --target in AGENTS.md's init command", async () => {
    const app = copyPythonApp("fastapi-two");
    const { exit } = await runIn(
      app,
      ["--target", "shop.main:api", "--yes", "--no-install"],
      recordedScans("fastapi-two"),
    );
    expect(exit).toBe(0);
    expect(read(app, "AGENTS.md")).toContain(
      "`npx koopla init --yes --target shop.main:api`",
    );
  });

  it("never runs pip", async () => {
    const { host } = await runIn(
      pipOrders(),
      ORDERS_CHOICES,
      recordedScans("fastapi-orders", { scan: ORDERS_WITHOUT_KOOPLA }),
    );
    expect(host.execs.map((e) => e.command)).not.toContain("pip");
    expect(host.execs.filter((e) => !e.args.includes("koopla_scan"))).toEqual(
      [],
    );
  });
});
