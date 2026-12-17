import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { capture } from "../../test/fixtures/cli-project";
import { run } from "./index";

async function hitch(argv: string[]) {
  const io = capture();
  const code = await run(argv, { cwd: process.cwd(), ...io });
  return { code, out: io.out(), err: io.err() };
}

describe("hitch command line conventions", () => {
  it.each([["--help"], ["-h"]])("%s prints the usage on stdout and exits 0", async (flag) => {
    const r = await hitch([flag]);

    expect(r.code).toBe(0);
    expect(r.out).toContain("Usage: hitch");
    expect(r.out).toContain("build");
    expect(r.err).toBe("");
  });

  it("with no command prints the usage on stderr and exits 1", async () => {
    const r = await hitch([]);

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("Usage: hitch");
  });

  it("with an unknown command names it, prints the usage on stderr and exits 1", async () => {
    const r = await hitch(["foo"]);

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain('Unknown command "foo".');
    expect(r.err).toContain("Usage: hitch");
  });
});

// T3 of odd/tasks/developer-experience.md (S2).
describe("hitch --version", () => {
  const version = (
    JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      version: string;
    }
  ).version;

  it("hitch --version prints the SDK version and exits 0", async () => {
    const r = await hitch(["--version"]);

    expect(r.code).toBe(0);
    expect(r.out).toBe(`${version}\n`);
    expect(r.err).toBe("");
  });

  it("hitch --help lists --version under Options", async () => {
    const r = await hitch(["--help"]);

    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    const options = r.out.split("\nOptions:\n")[1] ?? "";
    expect(options).toMatch(/^ {2}--version\s+\S/m);
  });
});
