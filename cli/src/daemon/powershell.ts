// PowerShell on Windows (ADR-0032 §5). Every registry and process call goes
// through powershell.exe -EncodedCommand: exec runs through cmd.exe on
// Windows, which would split a quoted path again, and an encoded script
// crosses it as one plain argument. Pure.

/**
 * What every script starts with. With its output piped, powershell.exe
 * writes progress, such as "Preparing modules for first use", to stderr as
 * CLIXML, which exec mixes into what the script prints.
 */
export const PRELUDE = "$ProgressPreference = 'SilentlyContinue'\n";

/** The program and its arguments that run script, after PRELUDE. */
export function powershell(script: string): {
  readonly command: string;
  readonly args: readonly string[];
} {
  return {
    command: "powershell.exe",
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(`${PRELUDE}${script}`, "utf16le").toString("base64"),
    ],
  };
}

/**
 * script with its first error ending it: exit 1, the error's message on
 * stderr as one plain line. Without it a failed cmdlet goes on to the next
 * line, and powershell.exe with piped output prints the error as a record
 * the reader can't use.
 */
export function strict(script: string): string {
  const body = script.replaceAll(/^(?=.)/gmu, "  ");
  return `$ErrorActionPreference = 'Stop'
try {
${body}
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}`;
}

/**
 * What a script printed, without the CLIXML records powershell.exe may
 * still write to stderr: each is a "#< CLIXML" line, then one <Objs> line.
 */
export function printed(output: string): string {
  return output.replaceAll(
    /#< CLIXML\r?\n<Objs[^\n]*?<\/Objs>(?:\r?\n)?/gu,
    "",
  );
}

/** A PowerShell string literal: single quotes, with each one doubled. */
export function quoted(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
