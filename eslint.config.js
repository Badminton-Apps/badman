const { FlatCompat } = require("@eslint/eslintrc");
const js = require("@eslint/js");
const tsParser = require("@typescript-eslint/parser");
const tsPlugin = require("@typescript-eslint/eslint-plugin");
const unusedImports = require("eslint-plugin-unused-imports");
const eslintComments = require("@eslint-community/eslint-plugin-eslint-comments");

const compat = new FlatCompat({
  baseDirectory: __dirname,
  recommendedConfig: js.configs.recommended,
});

module.exports = [
  {
    // Never lint build output or caches — dist/ now lives inside each package.
    // specs/ holds point-in-time feature records, not maintained source.
    // Migrations are append-only historical records (also excluded from
    // prettier); CI never lints them, only the pre-commit hook would.
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/.turbo/**",
      "**/coverage/**",
      "**/i18n.generated.ts",
      "specs/**",
      "**/*.md",
      "database/migrations/**",
    ],
  },
  { plugins: { "unused-imports": unusedImports } },
  {
    files: [
      "**/*.ts",
      "**/*.tsx",
      "**/*.js",
      "**/*.jsx",
      "**/*.cts",
      "**/*.mts",
      "**/*.cjs",
      "**/*.mjs",
    ],
    rules: {
      // Auto-removable: unused imports. Reported separately from the
      // typescript-eslint rule so eslint --fix can strip them.
      "unused-imports/no-unused-imports": "warn",
    },
  },
  // TypeScript (was plugin:@nx/typescript — typescript-eslint recommended)
  {
    files: ["**/*.ts", "**/*.tsx", "**/*.cts", "**/*.mts"],
    languageOptions: {
      parser: tsParser,
      sourceType: "module",
    },
    plugins: { "@typescript-eslint": tsPlugin },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      // Parity with the previous plugin:@nx/typescript baseline (FR-004): the
      // codebase passed lint with these relaxed; tightening them is a separate
      // initiative, not part of the build-tool migration.
      "@typescript-eslint/no-explicit-any": "warn",
      "@typescript-eslint/no-require-imports": "off",
      "@/no-extra-semi": "error",
      "no-extra-semi": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          caughtErrors: "none",
        },
      ],
    },
  },
  // JavaScript (was plugin:@nx/javascript — eslint recommended + node globals)
  ...compat.config({ env: { node: true, es2022: true } }).map((config) => ({
    ...config,
    files: ["**/*.js", "**/*.jsx", "**/*.cjs", "**/*.mjs"],
    rules: {
      ...config.rules,
      ...js.configs.recommended.rules,
      "@/no-extra-semi": "error",
      "no-extra-semi": "off",
      // Base no-unused-vars (with _-prefix opt-out + catch-clause skip) handles JS.
      // The TS-ESLint variant has no parser context here and double-reports —
      // disable it on .js so the base rule is authoritative.
      "@typescript-eslint/no-unused-vars": "off",
      "no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          caughtErrors: "none",
        },
      ],
    },
  })),
  // Production code logs through the Nest Logger (the shared winston logger), so log lines carry
  // the request id and the configured level (BAD-473). Code that runs in a browser page
  // (puppeteer `evaluate`) disables this per line.
  {
    files: ["**/src/**/*.ts"],
    ignores: ["**/*.spec.ts", "**/_testing/**", "**/__tests__/**"],
    rules: { "no-console": "error" },
  },
  // Production code has no `any` (spec 041, FR-039, BAD-477): use a real type, or `unknown`
  // and narrow it. Tests may still use `any` for partial mocks. A comment cannot switch the
  // rule off: only `eslint-disable-next-line` with named rules is allowed, never for this one.
  // `**/*.ts` includes `.d.ts` files.
  {
    files: ["**/src/**/*.ts"],
    ignores: [
      "**/*.spec.ts",
      "**/*.test.ts",
      "**/_testing/**",
      "**/__tests__/**",
      "**/__integration__/**",
    ],
    plugins: { "@eslint-community/eslint-comments": eslintComments },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@eslint-community/eslint-comments/no-restricted-disable": [
        "error",
        "@typescript-eslint/no-explicit-any",
      ],
      "@eslint-community/eslint-comments/no-unlimited-disable": "error",
      "@eslint-community/eslint-comments/no-use": [
        "error",
        { allow: ["eslint-disable-next-line"] },
      ],
    },
  },
  // Job handlers use @ProcessJob, which gives every job a request id in its logs and Sentry
  // events (BAD-473). process-job.ts is the one place that wraps @Process.
  {
    files: ["**/*.ts"],
    ignores: ["**/process-job.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@nestjs/bull",
              importNames: ["Process"],
              message:
                "Use @ProcessJob from @badman/backend-queue, so the job carries a request id.",
            },
          ],
        },
      ],
    },
  },
  ...compat.config({ env: { jest: true, node: true } }).map((config) => ({
    ...config,
    files: ["**/*.spec.ts", "**/*.spec.tsx", "**/*.spec.js", "**/*.spec.jsx"],
    rules: {
      ...config.rules,
    },
  })),
];
