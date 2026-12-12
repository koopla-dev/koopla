// What a hub with a home says about itself: hub.json, spec's LocalHub
// (ADR-0032 §2), and the operator token it keeps beside it.
import { readFile } from "node:fs/promises";
import type { LocalHub } from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import type { Home } from "./home.js";

/** hub.json, or undefined when it is missing or isn't a LocalHub. */
export async function readLocalHub(home: Home): Promise<LocalHub | undefined> {
  const text = await readOptional(home.state);
  if (text === undefined) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  return checkHubAPI("LocalHub", body).length === 0
    ? (body as LocalHub)
    : undefined;
}

/** The operator token the file holds, or undefined when it can't be read. */
export async function readOperatorToken(
  home: Home,
): Promise<string | undefined> {
  const text = (await readOptional(home.operatorToken))?.trim();
  return text === undefined || text === "" ? undefined : text;
}

/** A file's text, or undefined when it doesn't exist or can't be read. */
export async function readOptional(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}
