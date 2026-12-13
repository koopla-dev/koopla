// manifest/: turns an app's code into koopla.json (ADR-0014 §1). No Ui, no
// prompts, no process. This file is its public API: the only file other
// folders import. P2's koopla test reuses it.
export {
  appIdFrom,
  appIdOf,
  isAppId,
  majorOf,
  readProject,
  resolves,
  transportUrlOf,
  versionFrom,
  versionOfApp,
} from "./project.js";
export {
  isPythonFolder,
  PYTHON_MARKERS,
  pythonMajorOf,
  readPythonProject,
} from "./python-project.js";
export type {
  PythonFramework,
  PythonPackageManager,
  PythonProject,
} from "./python-project.js";
export {
  foundOf,
  generatePython,
  interpreterOf,
  pythonTransportUrl,
  SCAN_MARKER,
  scanDocumentOf,
} from "./python.js";
export type {
  Interpreter,
  ScanDocument,
  ScanError,
  ScanFound,
  ScanPlace,
  Scanned,
} from "./python.js";
export type {
  AppIdOf,
  Framework,
  Language,
  PackageManager,
  Project,
  ProjectRead,
} from "./project.js";
export { createScan, loadTypeScript, pathOf } from "./program.js";
export type { Scan, TypeScript } from "./program.js";
export {
  appliesTo,
  findCandidates,
  ROUTE_FINDERS,
  sdkReadable,
} from "./finders/index.js";
export type { Found } from "./finders/index.js";
export type { Unread } from "./finders/sdk-unread.js";
export type {
  ActionCandidate,
  Candidate,
  EventCandidate,
  GapReason,
  Origin,
} from "./finders/finder.js";
export { generateEntries } from "./schema.js";
export type { Gap } from "./schema.js";
export { merge } from "./merge.js";
export { chosenOf, offersOf } from "./offers.js";
export { driftOf } from "./drift.js";
export type { Drift, Drifted, DriftSkipped } from "./drift.js";
export type { Offer, OfferOptions, Offered } from "./offers.js";
export type { Change, Detail, EntryKind, Generated, Merged } from "./merge.js";
export {
  checkDocument,
  DEFAULT_FORMAT,
  MANIFEST_FILE,
  readManifest,
  writeAtomic,
  writeManifest,
} from "./file.js";
export type { Format, ManifestRead } from "./file.js";
export { deepEqual, valueAt } from "./json.js";
export { ManifestInvalidError, ManifestYamlError } from "./errors.js";
export type { Recovery, Unreadable } from "./errors.js";
export { pointer } from "./pointer.js";
