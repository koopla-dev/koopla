/**
 * `@koopla/sdk`: what a JavaScript or TypeScript web app uses to join a
 * Koopla hub (ADR-0011). This file is the public API, and holds no logic.
 *
 * @module
 */
export { koopla, type App, type Event } from "./app.js";
export type { KooplaOptions, Logger } from "./config.js";
export {
  ActionError,
  BodyConsumedError,
  ConfigError,
  DeclarationError,
  ForbiddenError,
  HubError,
  HubUnreachableError,
  KooplaError,
  ManifestInvalidError,
  ManifestMismatchError,
  PayloadInvalidError,
  UnauthenticatedError,
  VersionConflictError,
  type KooplaErrorCode,
  type Mismatch,
  type Problem,
} from "./errors.js";
export type { EventReceipt } from "./hub.js";
export type { Call } from "./serve.js";

/** The version of this SDK package. A test keeps it equal to package.json. */
export const VERSION = "0.0.0";
