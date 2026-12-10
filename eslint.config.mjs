// BARQ light lint gate (audit batch 1, 2026-12-10).
// Warn-only on existing debt: CI fails on test failures, not on style debt.
// Tighten levels only as the debt is paid down.
export default [
  {
    files: ["js/**/*.js"],
    ignores: ["js/vendor/**", "js/geo-data.js"],
    languageOptions: { ecmaVersion: 2022, sourceType: "script" },
    rules: {
      complexity: ["warn", 20],
      "no-unused-vars": ["warn", { args: "none", vars: "local" }],
      "no-unreachable": "warn",
      "no-dupe-keys": "warn",
      "no-constant-condition": "warn"
    }
  }
];
