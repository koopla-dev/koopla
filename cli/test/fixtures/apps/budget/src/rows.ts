import { app } from "./koopla.js";
import { typed } from "./typed.js";

/** Where a row's money goes. */
export interface Category {
  name: string;
}

export interface Synced {
  synced: boolean;
  at: string;
  by: string;
}

/** Adds a row to this month's budget. */
app.action(
  "add_row",
  typed<{ amount: string; category: Category; note?: string }>(),
  async () => ({ id: "r_1" }),
);

/** Syncs a row with the bank. */
app.action(
  "sync_row",
  typed<{ rowId: number }>(),
  async (): Promise<Synced> => ({ synced: true, at: "", by: "" }),
);
