// The hub's calls to the shop. The shop serves no actions yet, but its
// koopla.json names this address, so the hub can reach it once it does.
import { app } from "../../../src/koopla";

export const POST = app.fetch;
