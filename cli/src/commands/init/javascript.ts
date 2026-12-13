// A JavaScript or TypeScript app: the compiler reads its code without
// running it (ADR-0014 §1).
import { t, type NextStep } from "../../kit/index.js";
import {
  appIdOf,
  appliesTo,
  createScan,
  findCandidates,
  generateEntries,
  loadTypeScript,
  resolves,
  ROUTE_FINDERS,
  transportUrlOf,
  versionOfApp,
  type Found,
  type Project,
} from "../../manifest/index.js";
import { agentsBlock } from "./agents-md.js";
import { detected, JAVASCRIPT_COPY } from "./copy.js";
import { FrameworkUnsupportedError } from "./errors.js";
import { addCommand, installAllCommand, SDK } from "./install.js";
import type { Language, Scan, ScanContext } from "./language.js";

export function javascript(project: Project): Language {
  const installAll = installAllCommand(project.packageManager);
  return {
    root: project.root,
    detected: detected(project),
    frameworks: project.frameworks.map((f) => ({ ...f })),
    packageManager: project.packageManager,
    appId: appIdOf(project),
    nameFile: "package.json",
    version: versionOfApp(project),
    copy: JAVASCRIPT_COPY,
    installAll,
    unsupported: () =>
      appliesTo(project).some((finder) => ROUTE_FINDERS.includes(finder.id))
        ? undefined
        : new FrameworkUnsupportedError(
            ["package.json"],
            project.dependencies.has("next"),
          ),
    scan: async ({ ui }: ScanContext): Promise<Scan> => {
      const { scan, found } = await ui.step(
        "Scanning routes and server actions",
        async () => {
          const ts = await loadTypeScript();
          const scan = createScan(ts, project);
          return { scan, found: await findCandidates(scan) };
        },
      );
      return {
        found,
        files: scan.files.length,
        transportUrl: transportUrlOf(
          project,
          scan.files.map((f) => f.text),
        ),
        // A framework's id is its npm package's name.
        notInstalled: project.frameworks.some(
          (f) => !resolves(project.root, f.id),
        ),
        sdk: {
          name: SDK,
          present: project.dependencies.has(SDK),
          add: addCommand(project.packageManager),
        },
        resultFields: {},
        generate: (actions, events) =>
          generateEntries(
            scan,
            found.actions.filter((a) => actions.has(a.name)),
            found.events.filter((e) => events.has(e.name)),
          ),
      };
    },
    rerunSteps: (found: Found<unknown>, adding: boolean): NextStep[] => {
      if (found.unread.length === 0) return [];
      const install: NextStep[] = project.dependencies.has(SDK)
        ? [{ label: "Install packages", command: t.command(installAll) }]
        : adding
          ? []
          : [
              {
                label: "Add the SDK",
                command: t.command(addCommand(project.packageManager).line),
              },
            ];
      return [
        ...install,
        { label: "Run init again", command: t.koopla("init") },
      ];
    },
    agentsBlock: () => agentsBlock(project.frameworks.map((f) => f.id)),
  };
}
