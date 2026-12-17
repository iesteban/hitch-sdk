import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

// Widget code (root and /react) runs in the host's iframe, simulated with happy-dom.
export default defineProject({
  resolve: {
    alias: [
      // A template's nearest package.json is its own and it has no node_modules, so its card tests run
      // against the SDK's source. Its type-check and build use the packed package (test/package/templates.test.ts).
      {
        find: /^@hitchapps\/sdk\/react$/,
        replacement: fileURLToPath(new URL("./src/react/index.ts", import.meta.url)),
      },
      {
        find: /^@hitchapps\/sdk$/,
        replacement: fileURLToPath(new URL("./src/widget/index.ts", import.meta.url)),
      },
    ],
  },
  test: {
    name: "sdk-widget",
    environment: "happy-dom",
    setupFiles: ["test/widget-setup.ts"],
    include: ["src/{widget,react}/**/*.test.{ts,tsx}", "test/templates/**/*.test.tsx"],
  },
});
