// The output kit's public API (ADR-0006 §3). The only kit file other folders
// import.
export { t, count, duration, itemsOf, shellQuote } from "./text.js";
export type { Role, Span, SymbolName, Text } from "./text.js";
export {
  ExitCode,
  codeSlug,
  errorCodes,
  warningCodes,
  docsUrl,
} from "./codes.js";
export type { ErrorCode, WarningCode } from "./codes.js";
export {
  CliError,
  UnknownCommandError,
  UnknownFlagError,
  BadArgumentError,
  FormatError,
  NeedsAnswerError,
  HubUnreachableError,
  InternalError,
  CancelledError,
  exitCodeOf,
  plainText,
} from "./errors.js";
export type {
  CancelSignal,
  ErrorParts,
  JsonObject,
  JsonValue,
  ListGroup,
  Try,
  Unreachable,
  UnreachableContext,
} from "./errors.js";
export { detectModes, utf8Locale } from "./mode.js";
export type { InputStream, Modes, OutputStream, StreamMode } from "./mode.js";
export { COLUMN_CAP } from "./blocks.js";
export { cells } from "./render.js";
export type {
  FieldValue,
  NextStep,
  PlanItem,
  Row,
  SectionOptions,
} from "./blocks.js";
export type { Choice } from "./prompt.js";
export { formatUses, outputFormats } from "./annotations.js";
export type { Annotation, OutputFormat } from "./annotations.js";
export { createUi } from "./ui.js";
export type {
  AsideOptions,
  BrowseLead,
  NoteOptions,
  ChoosePrompt,
  ConfirmPrompt,
  InputPrompt,
  LineOptions,
  SecretPrompt,
  Step,
  StepOptions,
  Unaskable,
  Ui,
  UiOptions,
  UiSession,
  Warning,
} from "./ui.js";
export { envelope, errorJson, failureJson, warningJson } from "./envelope.js";
export type { CheckFailure } from "./envelope.js";
export { runnerOf } from "./runner.js";
export { readPiped } from "./stdin.js";
export { clockText, clockTime } from "./log.js";
export type { ClockTime, LogLine, LogProblem } from "./log.js";
export { hiddenCounts, markText, sparkline, spinnerFrame } from "./symbols.js";
export type { MarkName } from "./symbols.js";
// The full screen (ADR-0036 §6): knows nothing about Koopla.
export { Grid, measure, PLAIN } from "./screen/grid.js";
export type {
  Cell,
  CellStyle,
  Ground,
  GridOptions,
  Rect,
  StyledRun,
  WrapOptions,
  WriteOptions,
} from "./screen/grid.js";
export { drawFrame, innerOf, linesOf } from "./screen/frame.js";
export type { FrameOptions } from "./screen/frame.js";
export type { FrameLines } from "./symbols.js";
export { paintScreen, attributesOf } from "./screen/paint.js";
export type { Attributes, PaintOptions } from "./screen/paint.js";
export { KeyDecoder, ESCAPE_WAIT_MS } from "./screen/keys.js";
export type { Key, KeyName } from "./screen/keys.js";
export { FrameClock, FRAME_MS } from "./screen/clock.js";
export { ENTER_SCREEN, LEAVE_SCREEN } from "./screen/terminal.js";
export { canOpenBrowser, openBrowser, openerFor } from "./browser.js";
export type { Launch, Opener } from "./browser.js";
