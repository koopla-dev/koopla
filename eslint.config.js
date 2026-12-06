// One flat config for every TS package, run once from the root with
// --max-warnings 0 (ADR-0001 §4).
import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import eslint from "@eslint/js";
import prettier from "eslint-config-prettier";
import jsxA11y from "eslint-plugin-jsx-a11y";
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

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
const outputGlyphs = "[\\u001b✓✕↻●○┃◉◯]";
const printThroughKit = {
  message:
    "Escape sequences and status glyphs belong to the kit: use ctx.ui's blocks and t.symbol() (ADR-0006 §8).",
};

export default defineConfig(
  globalIgnores(["**/dist/", "**/coverage/"]),
  // Generated from the schemas by spec/scripts/types.ts (ADR-0003 §4). A test
  // keeps them in step; they are not edited by hand.
  globalIgnores(["spec/src/types/"]),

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
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [conformanceRunner, ...processModules, ...readlineModules],
          patterns: [kitThroughIndex],
        },
      ],
      "no-restricted-syntax": [
        "error",
        { selector: `Literal[value=/${outputGlyphs}/]`, ...printThroughKit },
        {
          selector: `TemplateElement[value.cooked=/${outputGlyphs}/]`,
          ...printThroughKit,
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

  prettier,
);
