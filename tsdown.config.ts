import { defineConfig } from "tsdown";

// The published build (ADR 0037 D5). The workspace runs the .ts sources; only `pnpm pack` points at dist/
// through publishConfig. One config, so every module is emitted exactly once:
// - unbundle: one output file per source module, so /server and /react share one dist/core/types.d.ts
//   (one `unique symbol`) and dist/react imports the one dist/widget module;
// - root "src": src/x/y.ts always becomes dist/x/y.js, the paths publishConfig names;
// - dependencies and peers stay external, tsdown's default; platform "neutral" resolves no Node
//   builtin, so the code imports them only as node:*.
// odd/tasks/developer-experience.md, ## Design, "Package shape".
export default defineConfig({
  entry: [
    "src/server/index.ts",
    "src/server/contract.ts",
    "src/server/contract-api.ts",
    "src/widget/index.ts",
    "src/react/index.ts",
    "src/cli/hitch.ts",
  ],
  unbundle: true,
  root: "src",
  outDir: "dist",
  platform: "neutral",
  format: "esm",
  fixedExtension: false,
  clean: false,
  dts: { tsconfig: "tsconfig.build.json" },
  deps: { neverBundle: [/^virtual:hitch\//, /^cloudflare:/, /^node:/] },
});
