// The system's browser opener (ADR-0034 §12): which program opens an
// address on each platform. It always runs with an argument array and no
// shell, so nothing in the address, such as a query's &, is a shell's to
// read. Opening is best effort: the address is printed too, so a failure
// isn't an error. main.ts starts the program; this file touches no process.

/** A program to run and its arguments. */
export interface Opener {
  readonly command: string;
  readonly args: readonly string[];
}

/**
 * Starts a program detached, with no shell, and says whether it started
 * and didn't fail at once. main.ts gives it.
 */
export type Launch = (
  command: string,
  args: readonly string[],
) => Promise<boolean>;

/**
 * The opener for a platform, as node's process.platform names it: open on
 * macOS, rundll32's FileProtocolHandler on Windows, where cmd /c start
 * would read the address's & as the end of a command, and xdg-open
 * everywhere else.
 */
export function openerFor(platform: string, url: string): Opener {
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
 * Opens an http:// or https:// address in the person's browser. False when
 * it's another kind of address, which an opener could run as a program, or
 * when the opener didn't start. Never throws.
 */
export async function openBrowser(
  url: string,
  platform: string,
  launch: Launch,
): Promise<boolean> {
  const protocol = URL.parse(url)?.protocol;
  if (protocol !== "http:" && protocol !== "https:") return false;
  const { command, args } = openerFor(platform, url);
  try {
    return await launch(command, args);
  } catch {
    return false;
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
