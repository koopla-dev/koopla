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

export default defineConfig(
  globalIgnores(["**/dist/", "**/coverage/"]),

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
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@koopla/spec/conformance",
              message:
                "The conformance runner is test support: import it only from test/ (ADR-0004 §4).",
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

  prettier,
);
