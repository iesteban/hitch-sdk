import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineProject } from "vitest/config";

// Server code runs inside the real Workers runtime (workerd via Miniflare).
export default defineProject({
  plugins: [
    cloudflareTest({ remoteBindings: false, miniflare: { compatibilityDate: "2026-10-01" } }),
  ],
  resolve: {
    alias: [
      // The asset map is a build-provided virtual module (docs/sdk-design.md §5.1); tests use a fixture.
      {
        find: "virtual:hitch/assets",
        replacement: fileURLToPath(new URL("./test/fixtures/assets.ts", import.meta.url)),
      },
      // A template's nearest package.json is its own and it has no node_modules, so its behavior tests run
      // against the SDK's source. Its type-check and build use the packed package (test/package/templates.test.ts).
      {
        find: /^@hitchapps\/sdk\/server$/,
        replacement: fileURLToPath(new URL("./src/server/index.ts", import.meta.url)),
      },
    ],
  },
  test: {
    name: "sdk-server",
    include: ["src/{core,server}/**/*.test.ts", "test/templates/**/*.test.ts"],
  },
});
