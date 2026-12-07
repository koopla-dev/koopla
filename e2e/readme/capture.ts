// Captures the README's demo from a real run (design/specs/readme.md §4.3):
// the hub, both example apps paired, the rule applied, then the invoicer
// without currency and koopla test catching it. It writes each scene's
// command and its output, colour included, to the transcript that
// design/scripts/readme.ts renders into the demo SVGs. Run it with
// `make readme-demo`, never in CI: unlike the tests, it writes into the repo.
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { apps, pairApp, type AppName } from "../src/apps.ts";
import { childEnv } from "../src/env.ts";
import { Hub } from "../src/hub.ts";
import { examples, kooplaBin, root } from "../src/paths.ts";
import { freePort } from "../src/ports.ts";
import { Run } from "../src/run.ts";

const transcript = join(root, ".github/readme/demo.transcript.json");

/** What the invoicer's next version drops (examples/invoicer/AGENTS.md). */
const currencyLine = "  currency: z.string().regex(/^[A-Z]{3}$/),\n";

/** The hub's name in the output, as in the CLI's own samples. */
const hubName = "hub.local";

export interface Scene {
  /** What the demo types after the prompt. */
  readonly command: string;
  /** What it printed, stdout and stderr in order, with ANSI colour. */
  readonly output: string;
}

/**
 * Runs a command with stdout and stderr on one file, so the transcript keeps
 * their order, and returns what it wrote.
 */
async function capture(
  command: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>> = {},
): Promise<{ output: string; exitCode: number }> {
  const file = join(cwd, ".capture.out");
  const fd = openSync(file, "w");
  try {
    const proc = spawn(command, args, {
      cwd,
      // A UTF-8 terminal 80 columns wide with colour, as a reader's would be.
      env: childEnv({
        FORCE_COLOR: "1",
        LANG: "en_US.UTF-8",
        COLUMNS: "80",
        ...env,
      }),
      stdio: ["ignore", fd, fd],
    });
    const [exitCode] = (await once(proc, "close")) as [number | null];
    return { output: await readFile(file, "utf8"), exitCode: exitCode ?? -1 };
  } finally {
    closeSync(fd);
  }
}

/**
 * The koopla bin, as npx runs it from the app's node_modules: npx sets
 * npm_command, so the commands the CLI suggests start with npx too.
 */
function koopla(args: readonly string[], cwd: string, env = {}) {
  return capture(process.execPath, [kooplaBin, ...args], cwd, {
    npm_command: "exec",
    ...env,
  });
}

/**
 * Only what changes from run to run, the same way everywhere (§2.1): every
 * duration becomes 0.4s, and the hub's address localhost:7400.
 */
function normalise(output: string, hub: Hub): string {
  return output
    .replaceAll(hub.url, "http://localhost:7400")
    .replaceAll(new URL(hub.url).host, "localhost:7400")
    .replace(/(?<![\d.])(?:<0\.1|\d+\.\d)s\b/gu, "0.4s");
}

/**
 * Runs git in a folder with a fixed author and date, so a commit's id, which
 * the CLI prints, is the same on every run.
 */
async function git(cwd: string, ...args: string[]): Promise<void> {
  const date = "2026-12-01T09:00:00Z";
  await promisify(execFile)(
    "git",
    [
      "-c",
      "user.name=demo",
      "-c",
      "user.email=demo@koopla.dev",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    {
      cwd,
      env: { ...childEnv(), GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    },
  );
}

/** Puts a folder in a new git repo with one commit, as an app's repo. */
async function commitAll(cwd: string, message: string): Promise<void> {
  await git(cwd, "init", "-q");
  await git(cwd, "add", ".");
  await git(cwd, "commit", "-q", "-m", message);
}

function expectExit(step: string, got: number, want: number): void {
  if (got !== want) {
    throw new Error(`${step} exited with ${String(got)}, not ${String(want)}.`);
  }
}

async function main(): Promise<void> {
  const run = await Run.create();
  try {
    const hub = await Hub.start(run.dir, ["--name", hubName]);
    run.track(hub.child);
    const scenes: Scene[] = [];
    const tokens = {} as Record<AppName, string>;
    for (const app of apps) {
      const base = `http://127.0.0.1:${String(await freePort())}`;
      const paired = await pairApp(
        run,
        hub,
        app,
        base,
        await hub.createPairingCode(),
      );
      if (paired.token === "") {
        throw new Error(`koopla pair didn't pair the ${app}: ${run.report()}`);
      }
      tokens[app] = paired.token;
    }

    // Scenes 1 and 2, in the shop's paired copy with the example's rules,
    // in git as an app's rules are.
    const shop = join(run.dir, "shop");
    await cp(join(examples, "rules"), join(shop, "rules"), { recursive: true });
    await writeFile(join(shop, ".gitignore"), ".env.local\n.capture.out\n");
    await commitAll(shop, "shop with the invoice rule");
    const cat = await capture("cat", ["rules/invoice-on-order.yaml"], shop);
    expectExit("cat", cat.exitCode, 0);
    scenes.push({
      command: "cat rules/invoice-on-order.yaml",
      output: cat.output,
    });

    // --yes prints the answered prompt, as answering y at it does.
    const apply = await koopla(["rules", "apply", "rules", "--yes"], shop, {
      KOOPLA_HUB: hub.url,
      KOOPLA_OPERATOR_TOKEN: hub.operatorToken,
    });
    expectExit("koopla rules apply", apply.exitCode, 0);
    scenes.push({
      command: "npx koopla rules apply rules",
      output: normalise(apply.output, hub),
    });

    // Scenes 3 and 4: the invoicer's code in git, its paired token, and the
    // example's node_modules.
    const from = join(examples, "invoicer");
    const invoicer = join(run.dir, "invoicer-code");
    await mkdir(invoicer);
    await cp(join(from, "src"), join(invoicer, "src"), { recursive: true });
    for (const file of ["package.json", "tsconfig.json", "koopla.json"]) {
      await cp(join(from, file), join(invoicer, file));
    }
    await symlink(join(from, "node_modules"), join(invoicer, "node_modules"));
    await cp(
      join(run.dir, "invoicer", ".env.local"),
      join(invoicer, ".env.local"),
    );
    await writeFile(
      join(invoicer, ".gitignore"),
      "node_modules\n.env.local\n.capture.out\n",
    );
    await commitAll(invoicer, "invoicer 1.2.0");

    const code = join(invoicer, "src/invoices.ts");
    const source = await readFile(code, "utf8");
    if (!source.includes(currencyLine)) {
      throw new Error(
        "examples/invoicer/src/invoices.ts no longer declares currency as the demo expects (examples/invoicer/AGENTS.md).",
      );
    }
    await writeFile(code, source.replace(currencyLine, ""));
    // One line of context keeps the scene inside the window's 22 rows.
    const diff = await capture(
      "git",
      [
        "-c",
        "color.diff=always",
        "-c",
        "diff.context=1",
        "diff",
        "src/invoices.ts",
      ],
      invoicer,
    );
    expectExit("git diff", diff.exitCode, 0);
    scenes.push({ command: "git diff src/invoices.ts", output: diff.output });

    // koopla.json follows the code, as the developer's koopla init does,
    // and the developer gives the release its next version.
    const init = await koopla(["init", "--yes", "--no-install"], invoicer);
    expectExit("koopla init", init.exitCode, 0);
    const manifestFile = join(invoicer, "koopla.json");
    const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as {
      version: string;
    };
    manifest.version = "2.0.0";
    await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);

    const test = await koopla(["test"], invoicer, { KOOPLA_HUB: hub.url });
    expectExit("koopla test", test.exitCode, 1);
    scenes.push({
      command: "npx koopla test",
      output: normalise(test.output, hub),
    });

    await writeFile(transcript, `${JSON.stringify({ scenes }, null, 2)}\n`);
    console.log(`Wrote ${transcript}`);
  } catch (error) {
    console.error(run.report());
    throw error;
  } finally {
    await run.close();
  }
}

await main();
