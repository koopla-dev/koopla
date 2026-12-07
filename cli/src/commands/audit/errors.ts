// koopla audit verify's error (ADR-0019 §5), with the copy of spec
// dashboard-audit §9.3. The operator token's and the hub's errors are
// shared: src/operator.ts and src/hub/.
import type { AuditVerification } from "@koopla/spec/types";
import { CliError, t, type ListGroup } from "../../kit/index.js";
import {
  brokenTitle,
  brokenWhy,
  breakTitle,
  breakWhen,
  COMPARE,
  entryUrl,
  happened,
  moreBreaks,
  SEE_FIRST,
} from "./copy.js";

export class AuditChainBrokenError extends CliError {
  readonly code = "E-AUDIT-CHAIN-BROKEN";
  /**
   * hub: the hub's address, for the link to the first break; name: the
   * hub's name; zone: the time zone entries' times are shown in.
   */
  constructor(
    verification: AuditVerification,
    hub: string,
    name: string,
    zone: string | undefined,
  ) {
    const { breaks, more } = verification;
    const groups: ListGroup[] = breaks.map((b) => ({
      title: breakTitle(b),
      items: [happened(b), breakWhen(b, zone)],
    }));
    if (more > 0) groups.push({ title: moreBreaks(more), items: [] });
    const [first] = breaks;
    super({
      title: brokenTitle(name, breaks.length + more),
      why: brokenWhy(verification.entries),
      groups,
      tries: [
        ...(first === undefined
          ? []
          : [{ label: SEE_FIRST, command: t.link(entryUrl(hub, first.id)) }]),
        { label: COMPARE },
      ],
    });
  }
}
