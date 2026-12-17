import { defineProject } from "vitest/config";

// The hitch CLI runs in Node (it drives Vite and esbuild), unlike the server code (workerd).
export default defineProject({
  test: {
    name: "sdk-cli",
    environment: "node",
    include: ["src/cli/**/*.test.ts"],
  },
});
