// Test fakes for the ports: a folder in memory, a Mac with shortcuts, a
// person at the dialog, and a scratch folder that remembers what happened.
import type { Exec, ExecResult } from "../src/exec.js";
import type { Files } from "../src/files.js";
import type { Answer, Prompter, Question } from "../src/prompt.js";
import type { Scratch, ScratchDir } from "../src/scratch.js";
import type {
  RunOutcome,
  RunRequest,
  Shortcut,
  Shortcuts,
} from "../src/shortcuts.js";

/** A folder in memory: path → text. */
export class Folder implements Files {
  readonly written: string[] = [];

  constructor(readonly files: Map<string, string> = new Map()) {}

  static of(files: Record<string, unknown>): Folder {
    return new Folder(
      new Map(
        Object.entries(files).map(([path, value]) => [
          path,
          typeof value === "string" ? value : JSON.stringify(value),
        ]),
      ),
    );
  }

  read(path: string): Promise<string | undefined> {
    return Promise.resolve(this.files.get(path));
  }

  write(path: string, text: string): Promise<void> {
    this.files.set(path, text);
    this.written.push(path);
    return Promise.resolve();
  }
}

export const things: Shortcut = {
  name: "Add to Things",
  identifier: "6C3E1F2A-0000-4000-8000-000000000001",
};

export const echo: Shortcut = {
  name: "Koopla Echo",
  identifier: "6C3E1F2A-0000-4000-8000-000000000002",
};

/** A Mac's shortcuts, and what running one does. */
export class FakeShortcuts implements Shortcuts {
  readonly runs: { request: RunRequest; signal: AbortSignal }[] = [];
  listed = 0;
  /** What a run does. Default: done at once. */
  behave: (request: RunRequest, signal: AbortSignal) => Promise<RunOutcome> =
    () => Promise.resolve({ kind: "done" });

  constructor(public shortcuts: Shortcut[] = [things, echo]) {}

  list(): Promise<readonly Shortcut[]> {
    this.listed += 1;
    return Promise.resolve(this.shortcuts);
  }

  run(request: RunRequest, signal: AbortSignal): Promise<RunOutcome> {
    this.runs.push({ request, signal });
    return this.behave(request, signal);
  }
}

/** A person at the Mac: each dialog waits for `answer`. */
export class FakePrompter implements Prompter {
  readonly asked: Question[] = [];
  private readonly waiting: ((answer: Answer) => void)[] = [];

  ask(question: Question): Promise<Answer> {
    this.asked.push(question);
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  /** Answers every dialog that is open. */
  answer(answer: Answer): void {
    for (const resolve of this.waiting.splice(0)) resolve(answer);
  }
}

/** A scratch folder in memory, that says whether it was removed. */
export interface FakeDir extends ScratchDir {
  removed: boolean;
  input: string | undefined;
  output: string | undefined;
}

export class FakeScratch implements Scratch {
  readonly dirs: FakeDir[] = [];

  /** The folder opened last. */
  latest(): FakeDir {
    const dir = this.dirs.at(-1);
    if (dir === undefined) throw new Error("no scratch folder was opened");
    return dir;
  }

  open(): Promise<ScratchDir> {
    const n = this.dirs.length + 1;
    const dir: FakeDir = {
      inputPath: `/scratch/${String(n)}/input.json`,
      outputPath: `/scratch/${String(n)}/output`,
      removed: false,
      input: undefined,
      output: undefined,
      writeInput(text) {
        dir.input = text;
        return Promise.resolve();
      },
      readOutput() {
        return Promise.resolve(dir.output);
      },
      remove() {
        dir.removed = true;
        return Promise.resolve();
      },
    };
    this.dirs.push(dir);
    return Promise.resolve(dir);
  }
}

type ExecAnswer = Partial<ExecResult>;

/** A program runner that records what it was asked to run. */
export function fakeExec(
  result:
    ExecAnswer | ((file: string, args: readonly string[]) => ExecAnswer) = {},
): { exec: Exec; calls: { file: string; args: readonly string[] }[] } {
  const calls: { file: string; args: readonly string[] }[] = [];
  const exec: Exec = (file, args) => {
    calls.push({ file, args });
    const given = typeof result === "function" ? result(file, args) : result;
    return Promise.resolve({
      code: 0,
      stdout: "",
      stderr: "",
      aborted: false,
      ...given,
    });
  };
  return { exec, calls };
}
