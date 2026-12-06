// One value per row of ADR-0014 §4. schema.test.ts builds a schema for the
// type of each `declare const`, by name.

// Primitives, literals and unions.
export declare const text: string;
export declare const amount: number;
export declare const flag: boolean;
export declare const nothing: null;
export declare const literal: "paid";
export declare const literals: "open" | "paid" | "refunded";
export declare const primitives: string | number | null;
export declare const mixed: { id: string } | string[];

// Objects: optional properties, `| undefined`, methods left out, docs.
export declare const object: {
  /** The order's id. */
  id: string;
  note?: string;
  maybe: number | undefined;
  print(): void;
};

// Arrays, tuples, index signatures and Record.
export declare const list: string[];
export declare const pair: [string, number];
export declare const index: { [key: string]: number };
export declare const record: Record<string, boolean>;

// toJSON, enums.
export declare const when: Date;
export enum Status {
  Open = "open",
  Done = "done",
}
export declare const status: Status;

// Named, non-generic types go in schemas; generic instantiations inline.
/** A line on an order. */
export interface Line {
  sku: string;
  qty: number;
}
export declare const line: Line;
export interface Page<T> {
  items: T[];
}
export declare const page: Page<number>;
export type Money = { amount: number; currency: string };
export declare const money: Money;

// Gaps.
export declare const anything: any;
export declare const unknownValue: unknown;
export declare const big: bigint;
export declare const sym: symbol;
export declare const map: Map<string, number>;
export declare const set: Set<string>;
export declare const fn: () => void;
export declare const tree: { name: string; parent: typeof tree };
export declare const holder: { inner: { value: any } };
