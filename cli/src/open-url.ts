// Opening a URL in the user's browser (ADR-0033 §9): which program does it
// on each OS, and whether this machine can show a browser at all. Pure:
// main.ts runs the opener, and koopla dev asks canOpenBrowser first.

/** The program and arguments that open url, run with no shell. */
export interface Opener {
  readonly command: string;
  readonly args: readonly string[];
}

/**
 * open on macOS, xdg-open on Linux and the other Unixes, and rundll32's
 * FileProtocolHandler on Windows, which keeps the # and & that cmd /c start
 * mangles.
 */
export function openerOf(platform: string, url: string): Opener {
  switch (platform) {
    case "darwin":
      return { command: "open", args: [url] };
    case "win32":
      return {
        command: "rundll32",
        args: ["url.dll,FileProtocolHandler", url],
      };
    default:
      return { command: "xdg-open", args: [url] };
  }
}

/**
 * Whether a browser can open here: not over SSH (SSH_CONNECTION or
 * SSH_TTY), and on Linux not without a display (DISPLAY or
 * WAYLAND_DISPLAY). koopla dev then shows the URL instead (spec cli-dev §9).
 */
export function canOpenBrowser(
  platform: string,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const set = (name: string): boolean => (env[name] ?? "") !== "";
  if (set("SSH_CONNECTION") || set("SSH_TTY")) return false;
  if (platform === "linux") return set("DISPLAY") || set("WAYLAND_DISPLAY");
  return true;
}
