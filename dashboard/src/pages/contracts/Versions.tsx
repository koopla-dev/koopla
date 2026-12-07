import type { App, ManifestSummary } from "@koopla/spec/types";
import type { UseQueryResult } from "@tanstack/react-query";
import { useId, useRef, type KeyboardEvent } from "react";
import { problemTitle } from "../../api/errors.js";
import { ago } from "../../features/apps/format.js";
import { RetryButton, useShownAfterDelay } from "../../ui/LoadStates.js";
import { versionText } from "../../ui/version.js";
import { useWide } from "../../ui/wide.js";
import { DOT } from "./marks.js";
import { contractStatus } from "./status.js";

/** Versions on the line, wide and narrow (spec §3.2). */
const SHOWN_WIDE = 6;
const SHOWN_NARROW = 3;

/**
 * The version line (Contracts.dc.html, spec §3.2): oldest on the left by
 * precedence. Each version other than the current one is a radio that
 * makes it from; the rest of a long history is in a select.
 */
export function Versions({
  app,
  versions,
  from,
  now,
  onPick,
}: {
  app: App;
  versions: UseQueryResult<ManifestSummary[]>;
  from: string | undefined;
  now: number;
  onPick: (version: string | undefined) => void;
}) {
  const wide = useWide();
  const caption = useId();
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const current = app.current.version;
  const against = app.contract?.against;

  if (versions.data === undefined)
    return (
      <div className="px-20 pt-18 pb-6">
        {versions.isError ? (
          <div className="flex flex-wrap items-center gap-12 pb-12">
            <p className="m-0 text-13 text-text-muted">
              Couldn&apos;t load versions. {problemTitle(versions.error)}
            </p>
            <RetryButton onClick={() => void versions.refetch()} />
          </div>
        ) : (
          <VersionsSkeleton />
        )}
      </div>
    );

  // The API lists highest precedence first.
  const all = [...versions.data].reverse();
  const newest = all.at(-1)?.version;
  const limit = wide ? SHOWN_WIDE : SHOWN_NARROW;
  const wanted = [
    current,
    from,
    against,
    ...all.map((v) => v.version).reverse(),
  ];
  const keep = new Set<string>();
  for (const v of wanted)
    if (
      v !== undefined &&
      keep.size < limit &&
      all.some((m) => m.version === v)
    )
      keep.add(v);
  const shown = all.filter((v) => keep.has(v.version));
  const hidden = all.filter(
    (v) => !keep.has(v.version) && v.version !== current,
  );
  const radios = shown.filter((v) => v.version !== current);
  const stop = radios.find((v) => v.version === from) ?? radios[0];

  const first = app.contract === undefined;
  const captionText = first
    ? "Versions · this is the first one, so there is nothing to compare yet"
    : newest !== current
      ? `Versions · ${versionText(current)} is current · click one to compare with it`
      : `Versions · click one to compare with ${versionText(current)}`;

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const at = radios.findIndex((v) => v.version === from);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[
      e.key
    ];
    if (step === undefined || radios.length === 0) return;
    e.preventDefault();
    const i = at === -1 ? 0 : (at + step + radios.length) % radios.length;
    const next = radios[i];
    if (!next) return;
    onPick(next.version);
    refs.current.get(next.version)?.focus();
  };

  const status = contractStatus(app);
  return (
    <div className="px-20 pt-18 pb-6">
      <p id={caption} className="m-0 mb-12 text-12 text-text-subtle">
        {captionText}
      </p>
      <div className="flex items-start gap-12">
        {hidden.length > 0 && (
          <label className="flex shrink-0 items-center gap-6">
            <span className="sr-only">Earlier versions</span>
            <select
              value=""
              onChange={(e) => {
                if (e.target.value !== "") onPick(e.target.value);
              }}
              className="focus-ring h-24 max-w-version-label rounded-6 border border-border-control bg-bg-surface px-4 font-mono text-12 text-text-muted"
            >
              <option value="">{`${String(hidden.length)} more…`}</option>
              {[...hidden].reverse().map((v) => (
                <option key={v.version} value={v.version}>
                  {`${versionText(v.version)} · ${ago(now - Date.parse(v.publishedAt))}`}
                </option>
              ))}
            </select>
            <span aria-hidden="true" className="text-text-subtle">
              ⋯
            </span>
          </label>
        )}
        <div
          role="radiogroup"
          aria-labelledby={caption}
          className="relative flex min-w-0 flex-1 items-start justify-between gap-8"
        >
          <span
            aria-hidden="true"
            className="absolute inset-x-6 top-6 h-version-track bg-border-control"
          />
          {shown.map((v, i) => {
            const isCurrent = v.version === current;
            const isFrom = v.version === from;
            const align =
              i === 0
                ? "items-start text-left"
                : i === shown.length - 1
                  ? "items-end text-right"
                  : "items-center text-center";
            const when = ago(now - Date.parse(v.publishedAt));
            const dot = isCurrent
              ? DOT[status]
              : isFrom
                ? "border-text-primary bg-text-primary"
                : "border-border-field bg-bg-surface";
            const body = (
              <>
                <span
                  aria-hidden="true"
                  className={`dot-ease size-version-dot rounded-circle border-2 ${dot} ${isCurrent || isFrom ? "dot-picked" : ""}`}
                />
                <span
                  title={versionText(v.version)}
                  className={`max-w-version-label truncate font-mono text-12-5 ${isCurrent || isFrom ? "text-text-primary" : "text-text-subtle"}`}
                >
                  {versionText(v.version)}
                </span>
                <span className="text-11-5 text-text-subtle">{when}</span>
              </>
            );
            if (isCurrent)
              return (
                <span
                  key={v.version}
                  aria-label={`${versionText(v.version)}, current, published ${when}`}
                  className={`relative flex flex-col gap-8 ${align}`}
                >
                  {body}
                </span>
              );
            return (
              <button
                key={v.version}
                ref={(el) => {
                  if (el) refs.current.set(v.version, el);
                  else refs.current.delete(v.version);
                }}
                type="button"
                role="radio"
                aria-checked={isFrom}
                aria-label={`${versionText(v.version)}, published ${when}`}
                tabIndex={v === stop ? 0 : -1}
                onKeyDown={onKeyDown}
                onClick={() => {
                  onPick(v.version);
                }}
                className={`focus-ring relative flex min-h-24 cursor-pointer flex-col gap-8 rounded-4 ${align}`}
              >
                {body}
              </button>
            );
          })}
        </div>
      </div>
      {against !== undefined && from !== against && (
        <p className="m-0 mt-12 text-12 text-text-subtle">
          The publish compared {versionText(against)} with{" "}
          {versionText(current)}.{" "}
          <button
            type="button"
            onClick={() => {
              onPick(undefined);
            }}
            className="focus-ring rounded-2 text-accent-fg hover:text-accent-hover"
          >
            Show that
          </button>
        </p>
      )}
    </div>
  );
}

/** The version line's skeleton after 300 ms (spec §9). */
function VersionsSkeleton() {
  const shown = useShownAfterDelay();
  return (
    <div
      aria-busy="true"
      aria-label="Versions"
      role="region"
      className="flex justify-between pb-12"
    >
      {shown &&
        Array.from({ length: 4 }, (_, i) => (
          <span
            key={i}
            aria-hidden="true"
            className="size-version-dot rounded-circle bg-bg-control"
          />
        ))}
    </div>
  );
}
