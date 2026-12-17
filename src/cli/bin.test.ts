import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { capture } from "../../test/fixtures/cli-project";
import { run } from "./index";

const sdkDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
const COMMANDS = ["login", "logout", "build", "deploy", "secret"];

/** Runs the bin the package declares, as a child process in the workspace. */
function bin(args: string[]) {
  const pkg = JSON.parse(readFileSync(join(sdkDir, "package.json"), "utf8")) as {
    bin?: Record<string, string>;
  };
  const rel = pkg.bin?.hitch;
  expect(rel, "packages/sdk/package.json declares bin.hitch").toBeTypeOf("string");
  const r = spawnSync(process.execPath, [join(sdkDir, rel as string), ...args], {
    cwd: sdkDir,
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("the hitch bin", () => {
  it("package.json declares a hitch bin", () => {
    const pkg = JSON.parse(readFileSync(join(sdkDir, "package.json"), "utf8"));

    expect(pkg.bin?.hitch).toBeTypeOf("string");
  });

  it("--help prints the usage with every command on stdout and exits 0", () => {
    const r = bin(["--help"]);

    expect(r.code).toBe(0);
    expect(r.out).toContain("Usage: hitch");
    for (const command of COMMANDS) expect(r.out).toContain(command);
    expect(r.err).toBe("");
  });

  it("with no command prints the usage on stderr and exits 1", () => {
    const r = bin([]);

    expect(r.code).toBe(1);
    expect(r.err).toContain("Usage: hitch");
    for (const command of COMMANDS) expect(r.err).toContain(command);
  });

  // T7g (S7): the bin builds `CliIo.ask` and reaches `hitch init`; a piped stdin is no terminal, so it asks nothing.
  it("init with no folder and no template, from a pipe, exits 1 naming both and printing the init usage", () => {
    const r = bin(["init"]);

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("Missing the folder and the template.");
    expect(r.err).toContain("npx @hitchapps/sdk@next init <folder> --template quiz");
  });

  it("an unknown command exits 1 with the message on stderr", () => {
    const r = bin(["frobnicate"]);

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain('Unknown command "frobnicate".');
  });
});

describe("hitch usage", () => {
  it("lists login, logout, build, deploy and secret", async () => {
    const io = capture();
    const code = await run(["--help"], {
      ...io,
      cwd: process.cwd(),
      env: {},
      stdin: (async function* () {})(),
      fetch: (async () => new Response(null, { status: 500 })) as typeof fetch,
      sleep: async () => {},
    });

    expect(code).toBe(0);
    for (const command of COMMANDS) expect(io.out()).toContain(command);
  });
});

describe("the bin's resolve hook (L39 C10)", () => {
  const scratchDirs: string[] = [];
  afterEach(() => {
    for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** Runs `entry.mjs` from a scratch folder; it loads the bin, then imports ./dep like user code. */
  function runFromOutside(withBin: boolean) {
    const dir = mkdtempSync(join(tmpdir(), "hitch-bin-"));
    scratchDirs.push(dir);
    const pkg = JSON.parse(readFileSync(join(sdkDir, "package.json"), "utf8")) as {
      bin: Record<string, string>;
    };
    writeFileSync(join(dir, "dep.ts"), "export const value: number = 1;\n");
    writeFileSync(
      join(dir, "entry.mjs"),
      `${withBin ? `process.argv[2] = "--help"; await import(${JSON.stringify(join(sdkDir, pkg.bin.hitch ?? ""))});` : ""}
try {
  await import("./dep");
  console.log("RESOLVED");
} catch {
  console.log("NOT RESOLVED");
}
`,
    );
    const r = spawnSync(process.execPath, [join(dir, "entry.mjs"), "--help"], {
      cwd: dir,
      encoding: "utf8",
      timeout: 30_000,
    });
    return { out: r.stdout, err: r.stderr };
  }

  it("control: without the bin an extensionless import of a .ts file does not resolve", () => {
    const r = runFromOutside(false);

    expect(r.out).toContain("NOT RESOLVED");
  });

  it("does not append .ts to an extensionless import whose parent is outside the package", () => {
    const r = runFromOutside(true);

    expect(r.out).toContain("Usage: hitch");
    expect(r.out).toContain("NOT RESOLVED");
    expect(r.out).not.toMatch(/^RESOLVED/m);
  });
});

describe("the bin on an older Node (L39 C10)", () => {
  it("prints 'hitch needs Node 24 or later' and exits 1, with no stack trace", () => {
    const dir = mkdtempSync(join(tmpdir(), "hitch-bin-"));
    try {
      // The seam: a preload that makes this Node report an old version, so the check is observable
      // on any machine.
      const preload = join(dir, "old-node.mjs");
      writeFileSync(
        preload,
        `Object.defineProperty(process.versions, "node", { value: "20.18.0" });
Object.defineProperty(process, "version", { value: "v20.18.0" });
`,
      );
      mkdirSync(join(dir, "empty"));
      const pkg = JSON.parse(readFileSync(join(sdkDir, "package.json"), "utf8")) as {
        bin: Record<string, string>;
      };
      const r = spawnSync(
        process.execPath,
        ["--import", preload, join(sdkDir, pkg.bin.hitch ?? ""), "--help"],
        { cwd: dir, encoding: "utf8", timeout: 30_000 },
      );

      expect(r.status).toBe(1);
      // The same message as the published bin's, dist/cli/hitch.js (test/package/packed-package.test.ts).
      expect(r.stderr).toBe(
        "hitch needs Node 24 or later, but this is Node 20.18.0. Install a newer Node and try again.\n",
      );
      expect(r.stdout).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("no command is a placeholder any more (T4f)", () => {
  it("hitch secret without a subcommand prints usage, not 'is not available yet'", async () => {
    const io = capture();

    const code = await run(["secret"], { ...io, cwd: process.cwd() });

    expect(code).toBe(1);
    expect(io.out()).toBe("");
    expect(io.err()).not.toContain("not available yet");
    for (const sub of ["put", "list", "delete"]) expect(io.err()).toContain(sub);
  });
});
