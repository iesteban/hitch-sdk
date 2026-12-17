import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, expectTypeOf, it } from "vitest";
import { loadErrors, loadSdkVersion } from "../../test/fixtures/cli-api";
import { capture, createProject } from "../../test/fixtures/cli-project";
import { CliError as CliErrorFromHitchJson, readHitchJson } from "./hitch-json";
import { type CliIo, run } from "./index";

const cliDir = dirname(fileURLToPath(import.meta.url));
const sdkPackage = JSON.parse(readFileSync(join(cliDir, "../../package.json"), "utf8")) as {
  version: string;
};

describe("CliError module (F9)", () => {
  it("CliError lives in its own module (errors.ts)", async () => {
    const { CliError } = await loadErrors();

    expect(new CliError("x")).toBeInstanceOf(Error);
    expect(new CliError("x").message).toBe("x");
  });

  it("hitch-json.ts still throws that same CliError, so run() prints its message", async () => {
    const { CliError } = await loadErrors();
    const project = createProject();
    try {
      project.write("hitch.json", "{ not json");
      let thrown: unknown;
      try {
        readHitchJson(project.dir, "0.0.0");
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(CliError);
      expect(thrown).toBeInstanceOf(CliErrorFromHitchJson);
    } finally {
      project.remove();
    }
  });
});

describe("sdkVersion (F9)", () => {
  it("sdkVersion() in sdk-version.ts is the version of packages/sdk/package.json", async () => {
    const { sdkVersion } = await loadSdkVersion();

    expect(sdkVersion()).toBe(sdkPackage.version);
  });

  it("hitch build writes that version as the manifest's sdkVersion", async () => {
    const project = createProject();
    try {
      const io = capture();
      const code = await run(["build", "--out-dir", project.outDir], {
        ...cliIo(project.dir),
        ...io,
      });
      expect(code).toBe(0);
      const manifest = JSON.parse(readFileSync(join(project.outDir, "manifest.json"), "utf8"));
      expect(manifest.sdkVersion).toBe(sdkPackage.version);
    } finally {
      project.remove();
    }
  }, 60_000);
});

describe("CliIo (F9)", () => {
  it("no CLI source reads process.env or the global fetch; both come through io", () => {
    const offenders: string[] = [];
    for (const file of readdirSync(cliDir)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts") || file === "bin.ts") continue;
      const source = readFileSync(join(cliDir, file), "utf8");
      if (/process\.env|globalThis\.fetch|\bfetch\(/.test(source.replace(/io\.fetch\(/g, ""))) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  // L39 C11: replaces a test that only ran `--help` and asserted nothing about io.
  it("CliIo requires env, stdin, fetch and sleep (type-level)", () => {
    expectTypeOf<CliIo["env"]>().toEqualTypeOf<Record<string, string | undefined>>();
    expectTypeOf<CliIo["fetch"]>().toEqualTypeOf<typeof fetch>();
    expectTypeOf<CliIo["sleep"]>().toEqualTypeOf<(ms: number) => Promise<void>>();
    expectTypeOf<CliIo["stdin"]>().toExtend<AsyncIterable<Uint8Array | string>>();
    expectTypeOf<CliIo>().toHaveProperty("env");
    expectTypeOf<CliIo>().toHaveProperty("stdin");
    expectTypeOf<CliIo>().toHaveProperty("fetch");
    expectTypeOf<CliIo>().toHaveProperty("sleep");
    const without = {
      cwd: "/x",
      stdin: (async function* () {})(),
      fetch: (async () => new Response(null)) as typeof fetch,
      sleep: async () => {},
      stdout: { write: () => true },
      stderr: { write: () => true },
    };
    // @ts-expect-error env is required
    const noEnv: CliIo = without;
    const { fetch: _f, ...noFetch } = { ...without, env: {} };
    // @ts-expect-error fetch is required
    const missingFetch: CliIo = noFetch;
    const { sleep: _s, ...noSleep } = { ...without, env: {} };
    // @ts-expect-error sleep is required
    const missingSleep: CliIo = noSleep;
    const { stdin: _i, ...noStdin } = { ...without, env: {} };
    // @ts-expect-error stdin is required
    const missingStdin: CliIo = noStdin;
    void [noEnv, missingFetch, missingSleep, missingStdin];
  });
});

describe("the catch-all message (L39 C7, C8)", () => {
  it("names the command that failed and the error's message", async () => {
    const { failureMessage } = await loadErrors();

    expect(failureMessage("deploy", new Error("disk full"), [])).toBe(
      "hitch deploy failed: disk full",
    );
    expect(failureMessage("secret", "plain string", [])).toBe("hitch secret failed: plain string");
  });

  it("replaces every secret with [token] and ignores empty and missing ones", async () => {
    const { failureMessage } = await loadErrors();

    const message = failureMessage(
      "build",
      new Error("EACCES: '/x/test-env-token' and '/y/test-stored-token' and test-env-token again"),
      [undefined, "", "test-env-token", "test-stored-token"],
    );

    expect(message).toBe(
      "hitch build failed: EACCES: '/x/[token]' and '/y/[token]' and [token] again",
    );
  });

  it("hitch build keeps printing 'hitch build failed:'", async () => {
    const project = createProject();
    try {
      const blocker = join(project.dir, "blocker");
      writeFileSync(blocker, "a file, not a folder");
      const io = capture();

      const code = await run(["build", "--out-dir", join(blocker, "out")], {
        ...io,
        cwd: project.dir,
      });

      expect(code).toBe(1);
      expect(io.err()).toMatch(/^hitch build failed: /);
    } finally {
      project.remove();
    }
  }, 60_000);

  it("run() redacts HITCH_TOKEN from the catch-all, as the API path does", async () => {
    const project = createProject();
    try {
      const blocker = join(project.dir, "blocker");
      writeFileSync(blocker, "a file, not a folder");
      const io = capture();

      const code = await run(["build", "--out-dir", join(blocker, "test-token-secret-value")], {
        ...io,
        cwd: project.dir,
        env: { HITCH_TOKEN: "test-token-secret-value" },
      });

      expect(code).toBe(1);
      expect(io.err()).toMatch(/^hitch build failed: /);
      expect(io.err()).toContain("[token]");
      expect(io.err()).not.toContain("test-token-secret-value");
    } finally {
      project.remove();
    }
  }, 60_000);
});

/** The CliIo fields T4b adds, all fakes. */
function cliIo(cwd: string) {
  return {
    cwd,
    env: {},
    stdin: (async function* () {})(),
    fetch: (async () => new Response(null, { status: 500 })) as typeof fetch,
    sleep: async () => {},
  };
}
