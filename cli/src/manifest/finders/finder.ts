// What a finder is (ADR-0014 §2): it knows one framework or library, finds
// candidate actions or events, and says where each one's types are. It never
// builds a schema and never asks anything.
import type { Node, Type } from "typescript";
import type { Scan } from "../program.js";
import type { Project } from "../project.js";

export interface Finder {
  /** "next-routes" */
  readonly id: string;
  /** Reads package.json and files only, before TypeScript loads. */
  applies(project: Project): boolean;
  find(scan: Scan): Promise<readonly Candidate[]>;
}

/**
 * S is where a candidate's types are: a TypeSource for TypeScript, or a
 * place in the Python scan's document (ADR-0033 §12).
 */
export type Candidate<S = TypeSource> = ActionCandidate<S> | EventCandidate<S>;

export interface ActionCandidate<S = TypeSource> {
  readonly kind: "action";
  /** Matches the spec's actionName: refund_order */
  readonly name: string;
  readonly origin: Origin;
  /** Chosen by default on a first run (spec cli-init §2). */
  readonly suggested: boolean;
  /** GET routes. */
  readonly idempotent?: true;
  /** The handler's doc comment. */
  readonly description?: string;
  readonly input: S;
  readonly output: S;
}

export interface EventCandidate<S = TypeSource> {
  readonly kind: "event";
  /** Matches the spec's eventName: order.paid */
  readonly name: string;
  readonly origin: Origin;
  readonly suggested: boolean;
  readonly description?: string;
  readonly payload: S;
}

export interface Origin {
  readonly kind: "sdk" | "route" | "server-action" | "db-write";
  /** "POST /api/orders/[id]/refund", "POST /orders/{order_id}", "server action", "app.action" */
  readonly label: string;
  /** Relative to the app root, with "/". */
  readonly file: string;
  readonly line: number;
}

/** Why a type can't be described (spec cli-init §4). */
export type GapReason =
  | "any"
  | "unknown"
  | "never"
  | "bigint"
  | "symbol"
  | "map"
  | "set"
  | "function"
  | "recursive"
  | "missing"
  /** Python: a type Pydantic can't describe (ADR-0033 §12). */
  | "unsupported";

export type TypeSource =
  | { readonly kind: "type"; readonly type: Type; readonly node: Node }
  /** Path parameters and a body, as one object. */
  | { readonly kind: "object"; readonly properties: readonly PropertySource[] }
  /** Several types, such as every NextResponse.json(x): one union. */
  | {
      readonly kind: "union";
      readonly types: readonly Type[];
      readonly node: Node;
    }
  | { readonly kind: "missing"; readonly node: Node };

export type PropertySource =
  /** A path parameter: a string, or a string array for [...rest]. */
  | {
      readonly kind: "param";
      readonly name: string;
      readonly rest: boolean;
      readonly node: Node;
    }
  | {
      readonly kind: "property";
      readonly name: string;
      readonly type: Type;
      readonly node: Node;
      readonly optional: boolean;
    }
  /** Every property of an object type, such as a request body's. */
  | { readonly kind: "spread"; readonly type: Type; readonly node: Node }
  | { readonly kind: "missing"; readonly name: string; readonly node: Node };
