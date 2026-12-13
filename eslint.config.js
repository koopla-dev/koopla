// One flat config for every TS package, run once from the root with
// --max-warnings 0 (ADR-0001 §4).
import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import eslint from "@eslint/js";
import prettier from "eslint-config-prettier";
import astro from "eslint-plugin-astro";
import tailwind from "eslint-plugin-better-tailwindcss";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";
import tokens from "./design/tokens.json" with { type: "json" };

const conformanceRunner = {
  name: "@koopla/spec/conformance",
  message:
    "The conformance runner is test support: import it only from test/ (ADR-0004 §4).",
};

// The CLI prints only through its output kit (ADR-0006 §8).
const onlyMain = (name) => ({
  name,
  message: "Only cli/src/main.ts touches the process (ADR-0006 §4).",
});
const processModules = ["node:process", "process", "node:tty", "tty"].map(
  onlyMain,
);
const readlineModules = ["node:readline", "readline"].map((name) => ({
  name,
  message:
    "Prompts go through the kit's ui.confirm, ui.input and ui.choose (ADR-0006 §3.3).",
}));
const kitThroughIndex = {
  group: ["**/kit/*", "!**/kit/index.js"],
  message: "Import the output kit only through kit/index.js (ADR-0006 §1).",
};
// TypeScript is a heavy runtime dependency: only manifest/program.ts loads it
// (ADR-0014 §3). Everything else imports its types.
const typescriptOnlyTypes = {
  name: "typescript",
  allowTypeImports: true,
  message:
    "Only cli/src/manifest/program.ts loads typescript; take it from the Scan (ADR-0014 §3).",
};
const outputGlyphs = "[\\u001b✓✕↻●○┃◉◯◌❚]";
const printThroughKit = {
  message:
    "Escape sequences and status glyphs belong to the kit: use ctx.ui's blocks and t.symbol() (ADR-0006 §8).",
};
const glyphSelectors = [
  { selector: `Literal[value=/${outputGlyphs}/]`, ...printThroughKit },
  {
    selector: `TemplateElement[value.cooked=/${outputGlyphs}/]`,
    ...printThroughKit,
  },
];

export default defineConfig(
  globalIgnores(["**/dist/", "**/coverage/"]),
  // Generated from the schemas by spec/scripts/types.ts (ADR-0003 §4). A test
  // keeps them in step; they are not edited by hand.
  globalIgnores(["spec/src/types/"]),
  // Apps koopla init runs on in tests: their code is test data.
  globalIgnores(["cli/test/fixtures/apps/"]),
  // What Next.js generates for the example shop.
  globalIgnores(["examples/shop/.next/", "examples/shop/next-env.d.ts"]),
  // What Astro and Lighthouse CI generate for the site (ADR-0027).
  globalIgnores(["site/.astro/", "site/.lighthouseci/", "site/e2e-output/"]),
  // The uv workspace's environment (ADR-0033): installed packages ship their
  // own JS. ESLint's flat config doesn't read .gitignore.
  globalIgnores(["**/.venv/"]),

  eslint.configs.recommended,
  comments.recommended,
  {
    rules: {
      "@eslint-community/eslint-comments/require-description": "error",
      "@eslint-community/eslint-comments/no-unlimited-disable": "error",
    },
  },

  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  {
    // The conformance runner is test support (ADR-0004 §4).
    files: ["**/*.{ts,tsx}"],
    ignores: ["**/test/**"],
    rules: {
      "no-restricted-imports": ["error", { paths: [conformanceRunner] }],
    },
  },

  {
    files: ["cli/src/**/*.ts"],
    rules: {
      "no-console": "error",
      "no-restricted-globals": [
        "error",
        {
          name: "process",
          message: "Only cli/src/main.ts touches the process (ADR-0006 §4).",
        },
        {
          name: "fetch",
          message:
            "Only cli/src/main.ts touches the network: commands hand ctx.fetch to hub/'s client (ADR-0016 §1).",
        },
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [
            conformanceRunner,
            ...processModules,
            ...readlineModules,
            typescriptOnlyTypes,
          ],
          patterns: [kitThroughIndex],
        },
      ],
      "no-restricted-syntax": [
        "error",
        ...glyphSelectors,
        {
          selector: "CallExpression[callee.property.name='fetch']",
          message:
            "Only hub/'s client sends requests: hand ctx.fetch to HubClient (ADR-0016 §1).",
        },
      ],
    },
  },
  {
    files: ["cli/src/hub/**/*.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...glyphSelectors],
    },
  },
  {
    files: ["cli/src/manifest/program.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [conformanceRunner, ...processModules, ...readlineModules],
          patterns: [kitThroughIndex],
        },
      ],
    },
  },
  {
    files: ["cli/src/main.ts"],
    rules: {
      "no-restricted-globals": "off",
      "no-restricted-imports": [
        "error",
        { paths: [conformanceRunner], patterns: [kitThroughIndex] },
      ],
    },
  },
  {
    files: ["cli/src/kit/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [conformanceRunner, ...processModules],
          patterns: [
            {
              group: ["../*"],
              message:
                "The kit knows nothing about commands or the hub: it imports only from kit/ (ADR-0006 §1).",
            },
          ],
        },
      ],
      "no-restricted-syntax": "off",
    },
  },
  {
    // kit/screen is inside the kit: its parent folder is kit/ (ADR-0036 §6).
    files: ["cli/src/kit/screen/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [conformanceRunner, ...processModules],
          patterns: [
            {
              group: ["../../*"],
              message:
                "The kit knows nothing about commands or the hub: it imports only from kit/ (ADR-0006 §1).",
            },
          ],
        },
      ],
    },
  },

  {
    files: ["**/*.js"],
    languageOptions: { globals: globals.node },
  },

  {
    // Runs in the browser next to the exported artboards (design/README.md).
    files: ["design/source/support.js"],
    languageOptions: { globals: globals.browser },
  },

  {
    files: ["dashboard/**/*.{ts,tsx}"],
    extends: [
      reactHooks.configs.flat["recommended-latest"],
      jsxA11y.flatConfigs.strict,
    ],
    languageOptions: { globals: globals.browser },
  },
  {
    // The example shop's pages get the dashboard's React rules (ADR-0018 §2).
    files: ["examples/shop/**/*.tsx"],
    extends: [
      reactHooks.configs.flat["recommended-latest"],
      jsxA11y.flatConfigs.strict,
    ],
  },
  {
    // theme.js runs before the app, as a classic script (ADR-0008 §8).
    files: ["dashboard/public/*.js"],
    languageOptions: { globals: globals.browser, sourceType: "script" },
  },

  // The dashboard's folders import inward only (ADR-0008 §6).
  ...dashboardFolders(),

  {
    // Only token utilities: no class that produces nothing, no arbitrary
    // value, and no bare value that isn't a token key (ADR-0008 §7).
    files: ["dashboard/src/**/*.tsx"],
    plugins: { "better-tailwindcss": tailwind },
    settings: {
      "better-tailwindcss": {
        // Tailwind is the dashboard's dependency, not the root's.
        cwd: "dashboard",
        entryPoint: "src/styles/index.css",
      },
    },
    rules: {
      "better-tailwindcss/no-unknown-classes": "error",
      "better-tailwindcss/no-restricted-classes": [
        "error",
        { restrict: restrictedClasses() },
      ],
    },
  },

  {
    // The site's pages: Astro's rules and jsx-a11y strict. Type-aware rules
    // stay on .ts files, which hold the logic (ADR-0027 §8).
    files: ["site/**/*.astro"],
    extends: [
      astro.configs["flat/recommended"],
      astro.configs["flat/jsx-a11y-strict"],
    ],
    rules: {
      // A code scroller is a named region you can focus, so it scrolls by
      // keyboard (spec §7.3; axe's scrollable-region-focusable).
      "astro/jsx-a11y/no-noninteractive-tabindex": [
        "error",
        { roles: ["tabpanel", "region"], tags: [] },
      ],
    },
  },
  {
    // A <script> in an .astro file is parsed as its own virtual .ts file,
    // outside every tsconfig: no type-aware rules there.
    files: ["site/**/*.astro/*.ts"],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: ["site/src/**/*.ts", "site/e2e/**/*.ts"],
    languageOptions: { globals: globals.browser },
  },
  {
    // Only token utilities, as in the dashboard (ADR-0027 §4).
    files: ["site/src/**/*.{astro,ts}"],
    plugins: { "better-tailwindcss": tailwind },
    settings: {
      "better-tailwindcss": {
        cwd: "site",
        entryPoint: "src/styles/index.css",
      },
    },
    rules: {
      "better-tailwindcss/no-unknown-classes": "error",
      "better-tailwindcss/no-restricted-classes": [
        "error",
        { restrict: restrictedClasses() },
      ],
    },
  },

  prettier,
);

/**
 * One no-restricted-imports override per dashboard folder, from ADR-0008
 * §6's table. Each folder may import the folders listed, itself and
 * packages; everything else under src/ is refused.
 */
function dashboardFolders() {
  const allowed = {
    api: [],
    live: ["api"],
    theme: [],
    ui: [],
    shell: ["api", "live", "theme", "ui"],
    // ADR-0012 §8: data-reading code that more than one page needs.
    features: ["api", "live", "ui"],
    pages: ["api", "live", "ui", "features"],
  };
  const folders = Object.keys(allowed);
  return folders.map((folder) => {
    const refused = folders.filter(
      (f) => f !== folder && !allowed[folder].includes(f),
    );
    const patterns = [
      {
        group: [
          ...refused.map((f) => `**/${f}/*`),
          "**/routes.js",
          "**/main.js",
        ],
        message: `dashboard/src/${folder} may import only ${allowed[folder].join(", ") || "packages"} (ADR-0008 §6).`,
      },
    ];
    if (folder === "api") {
      patterns.push({
        regex: "^@koopla/spec(?!/types$)",
        message: "api/ imports only @koopla/spec/types (ADR-0008 §6).",
      });
    }
    if (folder === "features") {
      // roles/ is the one feature the others may read: who is asking is the
      // context of every control (settings spec §6).
      patterns.push({
        regex: "^\\.\\./(?!\\.\\./|roles/)",
        message:
          "A feature never imports another feature, except roles/ (ADR-0012 §8).",
      });
    }
    if (folder === "pages") {
      patterns.push({
        regex: "^\\.\\./(?!\\.\\./)",
        message: "A page never imports another page (ADR-0008 §6).",
      });
    }
    return {
      files: [`dashboard/src/${folder}/**/*.{ts,tsx}`],
      rules: {
        "no-restricted-imports": [
          "error",
          { paths: [conformanceRunner], patterns },
        ],
      },
    };
  });
}

/**
 * Tailwind classes the dashboard may not use: arbitrary values, and bare
 * values for duration, delay and opacity that aren't token keys.
 */
function restrictedClasses() {
  const keys = (group) => Object.keys(group).filter((k) => !k.startsWith("$"));
  const durations = keys(tokens.motion.duration).join("|");
  const opacities = keys(tokens.opacity).join("|");
  return [
    {
      pattern: "^.*(?:\\[.*\\]|\\(.*\\)).*$",
      message:
        "$0: arbitrary values are not allowed; use a token (ADR-0002 §4).",
    },
    {
      pattern: `^(?:.*:)?(?:duration|delay)-(?!(?:${durations})$).*$`,
      message: "$0: not a motion.duration token (ADR-0008 §7).",
    },
    {
      pattern: `^(?:.*:)?opacity-(?!(?:${opacities})$).*$`,
      message: "$0: not an opacity token (ADR-0008 §7).",
    },
    {
      pattern: `^[^/]+/(?!(?:${opacities})$).+$`,
      message: "$0: not an opacity token (ADR-0008 §7).",
    },
  ];
}
