// Vitest globalSetup of the sdk-package project: builds the SDK once and packs it, so the packed-package
// test files never race on dist/ (odd/tasks/developer-experience.md, ## Design, "The packed-package tests").
// The tarball path reaches each test file through `provide`/`inject` (test/package/packed.ts).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";

const sdkDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

declare module "vitest" {
  export interface ProvidedContext {
    /** The tarball `pnpm pack` made of @hitchapps/sdk, built once for the whole run. */
    sdkTarball: string;
  }
}

export default function setup(project: TestProject): () => void {
  const scratch = mkdtempSync(join(tmpdir(), "hitch-sdk-tarball-"));
  const run = (args: string[]): void => {
    execFileSync("pnpm", args, {
      cwd: sdkDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  };
  try {
    run(["run", "build"]);
    run(["pack", "--pack-destination", scratch]);
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true });
    throw error;
  }
  const [tarball = ""] = readdirSync(scratch);
  project.provide("sdkTarball", join(scratch, tarball));
  return () => rmSync(scratch, { recursive: true, force: true });
}
