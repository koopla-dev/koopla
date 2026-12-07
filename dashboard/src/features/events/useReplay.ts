import type { Replay } from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { replayQuery } from "../../api/queries.js";
import { useActivity } from "../../live/live.js";
import { running } from "./replay.js";

/** The most often a replay is read again (spec §12.6, audit spec §3.14). */
export const REPLAY_READ_MS = 2_000;

/**
 * A replay and its progress, read each time it is shown, then again on each
 * activity message, at most every 2 s, while its calls still run. Nothing
 * publishes replays: rows move through activity (ADR-0024 §5). initial is
 * what the start answered, shown until the first read.
 */
export function useReplay(id: string | undefined, initial?: Replay) {
  const query = useQuery({
    ...replayQuery(id ?? ""),
    enabled: id !== undefined,
    refetchOnMount: "always",
    ...(initial !== undefined && { placeholderData: initial }),
  });
  const { data, refetch } = query;
  const settled = data !== undefined && running(data) === 0;
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  useActivity(() => {
    if (id === undefined || settled || timer.current !== undefined) return;
    const wait = Math.max(0, last.current + REPLAY_READ_MS - Date.now());
    timer.current = setTimeout(() => {
      timer.current = undefined;
      last.current = Date.now();
      void refetch();
    }, wait);
  });
  return query;
}
