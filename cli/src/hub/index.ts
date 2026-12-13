// hub/: the hub client (ADR-0016 §1). No Ui, no prompts, no files. This file
// is its public API: the only file other folders import.
export {
  DEFAULT_HUB,
  hostOf,
  isLoopback,
  isLoopbackHost,
  parseHubAddress,
  portOf,
  sameOrigin,
  shortAddress,
  siteOf,
} from "./address.js";
export type { AddressProblem, ParsedAddress } from "./address.js";
export { HubClient, TIMEOUTS, unreachableOf } from "./client.js";
export type {
  ClientOptions,
  Exchange,
  ManifestPairing,
  McpPairing,
  RequestOptions,
} from "./client.js";
export { SseParser, StreamDecoder, streamEventsOf } from "./stream.js";
export type { StreamEvent } from "./stream.js";
export { candidateOf, probe, unreachableContext } from "./discover.js";
export type { Candidate, CandidateRead, Source } from "./discover.js";
export {
  addressAdvice,
  AppManagedError,
  badAddress,
  ForbiddenError,
  HubError,
  HubProblemError,
  ManifestRefusedError,
  mcpArgv,
  McpUnreachableError,
  NotAHubError,
  PairingCodeExpiredError,
  PairingCodeInvalidError,
  PairingCodeUsedError,
  ScopeMissingError,
  ConsentFailedError,
  McpAuthorizationError,
  McpSignInError,
  McpSignInUnavailableError,
  OAuthUnavailableError,
  PIPED_TOKEN,
  ServerAuthorizationError,
  TooManyAttemptsError,
  VersionConflictError,
  pairingError,
  replayError,
  ReplayRefusedError,
  rulesError,
  RulesConflictError,
  RulesRefusedError,
  TokenRefusedError,
} from "./errors.js";
export type {
  CommandLine,
  McpFacts,
  PairingFacts,
  ReplayConflict,
  OAuthUnavailable,
  ServerAuthorization,
  SignInFailure,
  SignInRoute,
  TokenSource,
} from "./errors.js";
