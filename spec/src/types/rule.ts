// Generated from rule.schema.json by scripts/types.ts. Do not edit:
// change the schema and run `pnpm --filter @koopla/spec generate`.

/**
 * A rule wires one app's event to another app's action, mapping the event's payload to the action's input with JSONata. Rules live in git as YAML, one per file, and tools convert them to JSON. Specification: https://github.com/koopla-dev/koopla/blob/main/spec/README.md#9-rules
 */
export interface Rule {
  /**
   * For editors. The hub ignores it.
   */
  $schema?: string;
  /**
   * The rule's id, unique on the hub. It follows the app id's rules.
   */
  rule: string;
  /**
   * The event, as <app>.<event>: shop.order.paid. The pattern is manifest.schema.json's appId and eventName joined by a dot.
   */
  on: string;
  /**
   * The action, as <app>.<action>: invoicer.create_invoice. The pattern is manifest.schema.json's appId and actionName joined by a dot.
   */
  call: string;
  /**
   * For each input field to set, a JSONata expression over the event's payload. Leaving it out means {}. A literal string needs JSONata's quotes: '"EUR"'.
   */
  map?: {
    [k: string]: string;
  };
  /**
   * How the hub retries a call that fails.
   */
  retry?: {
    /**
     * How many attempts in all, the first included.
     */
    attempts?: number;
    /**
     * How the wait between attempts grows.
     */
    backoff?: "exponential";
  };
}
