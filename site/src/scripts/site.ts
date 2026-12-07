/**
 * The site's one script entry: every behaviour, each a no-op where its
 * markup isn't on the page (ADR-0027 §5). One module keeps the first
 * screen to one script request.
 */
import { enhanceCopy } from "./copy.ts";
import { enhanceMotion } from "./motion.ts";
import { enhanceReplay } from "./replay.ts";
import { enhanceTabs } from "./tabs.ts";
import { enhanceTrace } from "./trace.ts";

enhanceCopy();
enhanceTrace();
enhanceMotion();
enhanceReplay();
enhanceTabs();
