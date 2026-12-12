// The selected app's details, in the right pane (spec cli-dev §5.2): name
// and version, how the hub reaches it, then its actions, events, contract
// and the last 5 minutes; or, while it hasn't connected, what to do.
import { itemsOf, t } from "../../../kit/index.js";
import {
  APP_REACH,
  CONTRACT_OFFLINE,
  NONE,
  SECTIONS,
  actionItem,
  appVersion,
  contractBreaks,
  contractPassing,
  findingChange,
  findingPath,
  lastFive,
  moreFindings,
  offlineLine,
  waitingFor,
} from "../copy.js";
import type { AppDetails } from "../model/index.js";
import { BLANK, type Line } from "./lines.js";
import { joined, saidText, toned } from "./text.js";

/** Findings shown without focus; with more, one fewer and "… and n more". */
const FINDINGS = 3;

/** A dim section label with one blank line before it. */
const section = (label: string): Line[] => [
  BLANK,
  { text: label, tone: "detail" },
];

const items = (names: readonly string[]): Line[] =>
  names.length === 0
    ? [{ text: NONE, indent: 2, tone: "detail" }]
    : names.map((name) => ({ text: name, indent: 2 }));

/** The names a manifest lists under a key, such as its actions. */
function namesIn(
  manifest: Record<string, unknown> | undefined,
  key: string,
): string[] | null {
  const value = manifest?.[key];
  return typeof value === "object" && value !== null
    ? Object.keys(value)
    : null;
}

/** focused: the pane has focus, so every contract finding shows. */
export function appDetailLines(d: AppDetails, focused: boolean): Line[] {
  const { app } = d;
  const lines: Line[] = [
    { text: [t.subject(app.app), " ", t.detail(appVersion(app))] },
    { text: APP_REACH[app.transport.kind], tone: "detail" },
  ];
  if (d.offlineMs !== null && !d.waiting)
    lines.push({
      text: saidText(offlineLine(d.offlineMs, d.held), {
        gap: " · ",
        details: null,
      }),
      tone: "detail",
    });
  if (d.waiting) {
    const words = waitingFor(app.app);
    lines.push(
      BLANK,
      { text: t.subject(words.title) },
      { text: words.body, hang: 0 },
    );
    return lines;
  }
  const manifest = d.detail?.manifest?.manifest;
  const actions = namesIn(manifest, "actions");
  const events = namesIn(manifest, "events");
  if (actions !== null)
    lines.push(...section(SECTIONS.actions), ...items(actions.map(actionItem)));
  if (events !== null)
    lines.push(...section(SECTIONS.events), ...items(events));
  lines.push(...section(SECTIONS.contract), ...contract(d, focused));
  const last = d.lastFive;
  lines.push(...section(SECTIONS.lastFive), {
    text: joined(
      lastFive(last?.ok ?? 0, last?.failed ?? 0, last?.p95 ?? null),
      "  ",
    ),
    indent: 2,
  });
  return lines;
}

function contract(d: AppDetails, focused: boolean): Line[] {
  const { app } = d;
  const said = (s: Parameters<typeof saidText>[0]): Line => ({
    text: saidText(s, { gap: " · ", details: null }),
    indent: 2,
  });
  if (app.presence.status === "offline") return [said(CONTRACT_OFFLINE)];
  const paused = app.contract?.paused.length ?? 0;
  if (paused === 0) return [said(contractPassing(app.current.version))];
  const findings = (d.detail?.check?.report.findings ?? []).filter(
    (f) => f.effect === "breaking",
  );
  const all = focused || findings.length <= FINDINGS;
  const shown = all ? findings : findings.slice(0, FINDINGS - 1);
  return [
    said(contractBreaks(app.current.version, paused)),
    ...shown.map((f): Line => ({
      text: [
        findingPath(f),
        "  ",
        ...itemsOf(toned(findingChange(f), "detail")),
      ],
      indent: 4,
    })),
    ...(all
      ? []
      : [
          {
            text: moreFindings(findings.length - shown.length),
            indent: 4,
            tone: "detail",
          } satisfies Line,
        ]),
  ];
}
