#!/usr/bin/env node
// The workspace launcher: runs the CLI straight from its TypeScript source. Node strips the types,
// and a hook adds the ".ts" the extensionless relative imports of this package lack. npm users run
// dist/cli/hitch.js instead, built from src/cli/hitch.ts, which holds the same Node check.

// The version check comes first, and nothing is imported statically: an older Node can't link
// `registerHooks`, and would fail with a stack trace instead of this message.
if (Number.parseInt(process.versions.node, 10) < 24) {
  process.stderr.write(
    `hitch needs Node 24 or later, but this is Node ${process.versions.node}. Install a newer Node and try again.\n`,
  );
  process.exit(1);
}

const { registerHooks } = await import("node:module");

// Only this package's own sources get the ".ts" rule: user code that the CLI loads resolves as
// written.
const packageSrc = new URL("../src/", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      /^\.\.?\//.test(specifier) &&
      !/\.[cm]?[jt]s$/.test(specifier) &&
      context.parentURL?.startsWith(packageSrc)
    ) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // Not a TypeScript file: resolve it as written.
      }
    }
    return nextResolve(specifier, context);
  },
});

await import("../src/cli/bin.ts");
