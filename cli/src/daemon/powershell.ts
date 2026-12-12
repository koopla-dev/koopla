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

/** A PowerShell string literal: single quotes, with each one doubled. */
export function quoted(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
