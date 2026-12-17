import { defineProject } from "vitest/config";

// The packed-package tests build and pack the SDK inside their own setup (test/package/packed.ts) and
// check the tarball installed outside the workspace. This is the one place a build runs in CI;
// typecheck, lint and every other test run on source (odd/tasks/developer-experience.md, ## Design).
export default defineProject({
  test: {
    name: "sdk-package",
    environment: "node",
    include: ["test/package/**/*.test.ts"],
    // Builds and packs once, so two test files never race on dist/ (test/setup/pack.ts).
    globalSetup: ["test/setup/pack.ts"],
    testTimeout: 120_000,
    // The build, the pack and the consumer type-checks load the CPU; run after every other project
    // so they never push another project's test past its timeout (T2's TDD review).
    sequence: { groupOrder: 1 },
    hookTimeout: 300_000,
  },
});
