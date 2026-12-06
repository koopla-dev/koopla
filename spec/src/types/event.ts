// Generated from event.schema.json by scripts/types.ts. Do not edit:
// change the schema and run `pnpm --filter @koopla/spec generate`.

/**
 * The message an app sends to publish one of its events. The hub assigns the event's id and time, and checks payload against the event's payload schema. Specification: https://github.com/koopla-dev/koopla/blob/main/spec/README.md#publishing-an-event
 */
export interface EventMessage {
  /**
   * The event's name as the app's manifest declares it, without the app id: order.paid.
   */
  event: string;
  /**
   * The event's data. Any JSON value; the event's payload schema decides what is valid.
   */
  payload:
    | {
        [k: string]: unknown;
      }
    | unknown[]
    | string
    | number
    | boolean
    | null;
}
