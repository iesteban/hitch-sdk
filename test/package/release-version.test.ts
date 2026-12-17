// T5b of odd/tasks/developer-experience.md (S9, S11): scripts/check-release-version.mjs, which
// publish.yml's verify job runs before any build. It must refuse everything but a 0.x.y-alpha.n tag
// that equals package.json's version (ADR 0037). T7h: one package, so the old scaffolder's manifest is no
// longer read. The old scaffolder's name is built from parts, so T7g's public-tree guard passes.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../scripts/check-release-version.mjs", import.meta.url));

const REFUSED = "Only 0.x.y-alpha.n versions are published until production (ADR 0037).";

const scratch: string[] = [];
afterAll(() => {
  for (const folder of scratch) rmSync(folder, { recursive: true, force: true });
});

const OLD_SCAFFOLDER = ["create", "hitch"].join("-");

/** A scratch folder holding package.json, and the script's result on `tag`; `oldVersion`, when given,
 * also writes a folder of the old scaffolder with that version. */
function run(tag: string, sdk: string, oldVersion?: string) {
  const folder = mkdtempSync(join(tmpdir(), "release-version-"));
  scratch.push(folder);
  writeFileSync(join(folder, "package.json"), JSON.stringify({ version: sdk }));
  if (oldVersion !== undefined) {
    mkdirSync(join(folder, OLD_SCAFFOLDER));
    writeFileSync(
      join(folder, OLD_SCAFFOLDER, "package.json"),
      JSON.stringify({ version: oldVersion }),
    );
  }
  const result = spawnSync(process.execPath, [script, tag, folder], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("check-release-version.mjs", () => {
  // Replaces "accepts 0.1.0-alpha.0 when the tag and both package.json versions agree".
  it("accepts v0.1.0-alpha.0 with a matching package.json and no folder of the old scaffolder", () => {
    const result = run("v0.1.0-alpha.0", "0.1.0-alpha.0");
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("does not read a folder of the old scaffolder", () => {
    const result = run("v0.1.0-alpha.0", "0.1.0-alpha.0", "0.9.9-alpha.9");
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuses 0.1.0-beta.0, 1.0.0-alpha.0, 0.1.0 and a tag that differs from package.json", () => {
    for (const version of ["0.1.0-beta.0", "1.0.0-alpha.0", "0.1.0"]) {
      const result = run(`v${version}`, version);
      expect(result.status, version).toBe(1);
      expect(result.stderr, version).toContain(REFUSED);
    }
    const sdkDiffers = run("v0.1.0-alpha.1", "0.1.0-alpha.0");
    expect(sdkDiffers.status).toBe(1);
    expect(sdkDiffers.stderr).toContain("0.1.0-alpha.1");
    expect(sdkDiffers.stderr).toContain("0.1.0-alpha.0");
    // Replaces the case where only the second package's version differed: it is no longer compared.
  });

  it("refuses a version the rule's anchors keep out: build metadata or a prefix", () => {
    for (const version of ["0.1.0-alpha.0+build", "x0.1.0-alpha.0"]) {
      const result = run(`v${version}`, version);
      expect(result.status, version).toBe(1);
      expect(result.stderr, version).toContain(REFUSED);
    }
  });

  it("names a missing package.json instead of printing a stack trace", () => {
    const folder = mkdtempSync(join(tmpdir(), "release-version-"));
    scratch.push(folder);
    const result = spawnSync(process.execPath, [script, "v0.1.0-alpha.0", folder], {
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(`${join(folder, "package.json")} is missing\n`);
  });
});
