// Installs the packed @hitchapps/sdk (ADR 0037 D5) in a scratch node_modules outside the workspace: no
// workspace resolution, no network, no src/ to fall back to. The build and the pack run once for the whole
// run, in the globalSetup test/setup/pack.ts, which hands the tarball's path to each test file.
// Shared by the packed-package tests (odd/tasks/developer-experience.md, ## Design, "The packed-package tests").
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inject } from "vitest";

/** packages/sdk */
export const sdkDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** The TypeScript compiler `pnpm typecheck` runs, resolved as Node would, so it is found in the
 * monorepo today and in the standalone public repository after T5a. */
export const tscPath = createRequire(import.meta.url).resolve("typescript/bin/tsc");

export interface PackedSdk {
  /** The scratch folder: a consumer project whose node_modules holds the packed SDK. */
  root: string;
  /** `<root>/node_modules/@hitchapps/sdk`, the extracted tarball. */
  packageDir: string;
  /** Every file in the tarball, relative to the package root, sorted. */
  files: string[];
  /** Removes the scratch folder. */
  remove(): void;
}

interface PackageJson {
  dependencies?: Record<string, string>;
}

// What a consumer installs beside the package's own dependencies: the peers for /react, and Node's
// types, which the MCP SDK's declarations need (they name Buffer) under skipLibCheck false.
const CONSUMER_PEERS = ["react", "react-dom", "@types/react", "@types/react-dom", "@types/node"];

/** Extracts the tarball the globalSetup packed into a fresh `mktemp -d` folder, with the SDK's
 * dependencies and the consumer's peers linked beside it; the folder is removed here if any step fails. */
export function packSdk(): PackedSdk {
  const root = mkdtempSync(join(tmpdir(), "hitch-sdk-packed-"));
  const remove = (): void => rmSync(root, { recursive: true, force: true });
  try {
    return { ...install(root), remove };
  } catch (error) {
    remove();
    throw error;
  }
}

function install(root: string): Omit<PackedSdk, "remove"> {
  const run = (command: string, args: string[], cwd: string): string =>
    execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

  const tarballPath = inject("sdkTarball");

  const packageDir = join(root, "node_modules", "@hitchapps", "sdk");
  mkdirSync(packageDir, { recursive: true });
  run("tar", ["-xzf", tarballPath, "-C", packageDir, "--strip-components=1"], root);
  const files = run("tar", ["-tzf", tarballPath], root)
    .split("\n")
    .filter((line) => line !== "" && !line.endsWith("/"))
    .map((line) => line.replace(/^package\//, ""))
    .sort();

  const manifest = JSON.parse(
    readFileSync(join(packageDir, "package.json"), "utf8"),
  ) as PackageJson;
  for (const name of [...Object.keys(manifest.dependencies ?? {}), ...CONSUMER_PEERS]) {
    const target = join(root, "node_modules", name);
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(realpathSync(join(sdkDir, "node_modules", name)), target, "dir");
  }

  return { root, packageDir, files };
}
