// PowerShell on Windows (ADR-0032 §5). Every registry and process call goes
// through powershell.exe -EncodedCommand: exec runs through cmd.exe on
// Windows, which would split a quoted path again, and an encoded script
// crosses it as one plain argument. Pure.

/** The program and its arguments that run script. */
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
      Buffer.from(script, "utf16le").toString("base64"),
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

/** A PowerShell string literal: single quotes, with each one doubled. */
export function quoted(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
