/** Stroke icons, with the paths from the Overview artboard (Dashboard.dc.html). */
const PATHS = {
  overview: "M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z",
  apps: "M5 6h14M5 12h14M5 18h9",
  rules:
    "M6 4a2 2 0 1 0 0 4a2 2 0 1 0 0-4M18 16a2 2 0 1 0 0 4a2 2 0 1 0 0-4M8 6h3a3 3 0 0 1 3 3v6a3 3 0 0 0 3 3",
  events: "M3 12h4l3-7 4 14 3-7h4",
  contracts: "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6zM9 12l2 2 4-4",
  audit: "M6 3h9l4 4v14H6zM9 12h7M9 16h7",
  settings:
    "M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2",
  search: "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14M20 20l-4-4",
  close: "M6 6l12 12M18 6L6 18",
  check: "M5 12l5 5L20 7",
  theme: "M12 3a9 9 0 1 0 9 9a7 7 0 0 1-9-9",
  retry: "M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4",
  // Not on the canvas: Settings has no copy control (BORG-438 spec §2).
  copy: "M9 9h10v10H9zM5 15V5h10",
  // Not on the canvas: "Deploy from git" and History's deploys (Rules spec §2, §9).
  commit: "M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6M3 12h6M15 12h6",
  // Not on the canvas: the Contracts spec's inlining note (§6.4).
  info: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 11v5M12 8h.01",
} as const;

export type IconName = keyof typeof PATHS;

interface IconProps {
  name: IconName;
  /** Width and height in px, as on the artboard. */
  size: number;
  /** The artboard draws nav icons at 1.7 and its search icon at 2. */
  stroke?: number;
}

/** A decorative icon: it inherits the text colour and is hidden from readers. */
export function Icon({ name, size, stroke = 1.7 }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
