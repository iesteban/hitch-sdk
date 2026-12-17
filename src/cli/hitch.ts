#!/usr/bin/env node
// The published bin (ADR 0037 D5): tsdown compiles it to dist/cli/hitch.js, which publishConfig.bin
// names. The workspace runs bin/hitch.mjs instead, straight from the TypeScript sources.

// The version check comes first, and nothing is imported statically: an older Node would fail to
// link the CLI's modules with a stack trace instead of printing this message. The Node 24 floor has
// two more copies: bin/hitch.mjs's check (the same message, pinned by both bins' tests) and
// engines.node in package.json.
if (Number.parseInt(process.versions.node, 10) < 24) {
  process.stderr.write(
    `hitch needs Node 24 or later, but this is Node ${process.versions.node}. Install a newer Node and try again.\n`,
  );
  process.exit(1);
}

await import("./bin");

// Makes this file a module, which the top-level await needs.
export {};
