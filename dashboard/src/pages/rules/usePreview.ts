// The preview behind SAMPLE, TYPE and Test run (ADR-0026 §4, spec §5): which
// event or sample it runs against, and the query.
import type { EventSummary, RulePreview, RuleSample } from "@koopla/spec/types";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError } from "../../api/errors.js";
import {
  recentEventsQuery,
  rulePreviewQuery,
  type PreviewAgainst,
} from "../../api/queries.js";
import type { Definition } from "./model.js";

/** What the person picked; default is the newest valid event (§5.2). */
export type Choice =
  | { kind: "default" }
  | { kind: "event"; id: string }
  | { kind: "sample"; sample: RuleSample };

/** The picker's default looks this far back (ADR-0026 §5). */
const WEEK = 7 * 24 * 60 * 60_000;

/** rule.schema.json's on: <app>.<event>. */
const ON =
  /^[a-z][a-z0-9]*(-[a-z0-9]+)*\.[a-z][a-z0-9]*(_[a-z0-9]+)*\.[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

export interface PreviewView {
  choice: Choice;
  setChoice: (c: Choice) => void;
  /** The recent events of on, for the picker. */
  events: UseQueryResult<EventSummary[]>;
  /** What the preview runs against, once known. */
  against: PreviewAgainst | undefined;
  /** No event in 7 days, so the default is a sample (§5.2). */
  fellBack: boolean;
  /** The picked event is gone; said once (§5.2). */
  gone: boolean;
  preview: UseQueryResult<RulePreview>;
  /** The answer on screen is an older one, kept while a newer loads. */
  stale: boolean;
}

export function usePreview({
  definition,
  versions,
  enabled,
  now,
}: {
  /** Undefined while there is nothing to run, such as a new empty rule. */
  definition: Definition | undefined;
  versions: { on: string | undefined; call: string | undefined };
  enabled: boolean;
  now: number;
}): PreviewView {
  const on = typeof definition?.["on"] === "string" ? definition["on"] : "";
  const ruleId = definition?.["rule"];
  const [choiceState, setChoiceState] = useState<{
    on: string;
    rule: unknown;
    choice: Choice;
    gone: boolean;
  }>({ on, rule: ruleId, choice: { kind: "default" }, gone: false });
  // A new rule or a new on starts from the default (§5.2).
  let { choice, gone } = choiceState;
  if (choiceState.on !== on || choiceState.rule !== ruleId) {
    choice = { kind: "default" };
    gone = false;
    setChoiceState({ on, rule: ruleId, choice, gone });
  }
  const setChoice = (c: Choice) => {
    setChoiceState({ on, rule: ruleId, choice: c, gone: false });
  };

  const validOn = ON.test(on);
  const events = useQuery({
    ...recentEventsQuery(on),
    enabled: enabled && validOn,
    select: (page) => page.events,
  });
  const newest = events.data?.find(
    (e) => e.valid && now - Date.parse(e.receivedAt) <= WEEK,
  );
  let against: PreviewAgainst | undefined;
  let fellBack = false;
  if (choice.kind === "event") against = { event: choice.id };
  else if (choice.kind === "sample") against = { sample: choice.sample };
  else if (events.isSuccess || events.isError) {
    if (newest) against = { event: newest.id };
    else {
      against = { sample: "one" };
      fellBack = events.isSuccess;
    }
  }

  const preview = useQuery({
    ...rulePreviewQuery(
      definition ?? {},
      against ?? { sample: "one" },
      versions,
    ),
    enabled: enabled && definition !== undefined && against !== undefined,
    // Later loads keep the values on screen (§5.3), for the same rule only.
    placeholderData: (previous, query) => {
      const key = query?.queryKey[2] as Definition | undefined;
      return key?.["rule"] === ruleId ? previous : undefined;
    },
  });

  // The picked event is gone: back to the default, and say so once (§5.2).
  const goneNow =
    choice.kind === "event" &&
    preview.error instanceof ApiError &&
    preview.error.code === "event_not_found";
  if (goneNow)
    setChoiceState((s) => ({
      ...s,
      choice: { kind: "default" },
      gone: true,
    }));

  return {
    choice,
    setChoice,
    events,
    against,
    fellBack,
    gone,
    preview,
    stale: preview.isPlaceholderData,
  };
}
