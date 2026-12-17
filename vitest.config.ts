import { defineConfig } from "vitest/config";

// The root of the public repository, where packages/sdk stands alone (developer-experience S4).
// In the monorepo the root vitest.config.ts runs the same project files through its
// packages/*/vitest.*.config.ts glob, which this file's name doesn't match.
export default defineConfig({
  test: {
    projects: ["vitest.*.config.ts"],
  },
});
