import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  capture,
  createProject,
  type FakeDev,
  fakeDev,
  type Project,
} from "../../test/fixtures/cli-project";
import { COMPATIBILITY_DATE, COMPATIBILITY_FLAGS, encodeSecretNames } from "../server/contract";
import { run } from "./index";
import { sdkVersion } from "./sdk-version";

// T7a of odd/tasks/developer-experience.md (S6), `hitch dev (S6)` in ## Design: `run(["dev", ...], io)`
// with the fake Miniflare of test/fixtures/cli-project.ts (fakeDev). The real Miniflare is exercised by
// test/package/dev-miniflare.test.ts. MINIFLARE_VERSION is read from src/cli/dev-runtime.ts at run
// time, so a missing module fails each test that needs it, not the whole file.
const miniflareVersion = async (): Promise<string> =>
  (await import("./dev-runtime")).MINIFLARE_VERSION;

const INSTALL = (version: string) =>
  `Install it with "npm install --save-dev miniflare@${version}", then run "hitch dev" again.`;
const AUTH_NONE_NOTE =
  'This app has "auth": "none": ctx.user is "dev-user" here, but a deployed app gets no ctx.user.';
// The app folder's secrets file, written by the tests below.
const SECRETS_FILE = [".dev", "vars"].join(".");

let project: Project;
beforeEach(() => {
  project = createProject();
});
afterEach(() => project.remove());

/** Runs `hitch dev` until the fake runtime started (or the command ended); `finish` interrupts it. */
async function dev(args: string[] = [], fake: FakeDev = fakeDev()) {
  const io = capture();
  const done = run(["dev", ...args], { cwd: project.dir, ...io, ...fake.io });
  await Promise.race([fake.started, done]);
  return {
    io,
    fake,
    done,
    finish: async () => {
      fake.interrupt();
      return done;
    },
  };
}

/** The command ended without starting the runtime. */
async function refused(args: string[] = [], fake: FakeDev = fakeDev()) {
  const { io, done } = await dev(args, fake);
  const code = await done;
  return { code, out: io.out(), err: io.err(), fake };
}

describe("hitch dev", { timeout: 60_000 }, () => {
  it("hitch dev builds to .hitch/dev, starts the runtime on 127.0.0.1:8787 with HITCH_ENVIRONMENT=development and prints the /mcp URL last", async () => {
    const { io, fake, finish } = await dev();

    expect(fake.starts).toHaveLength(1);
    const options = fake.starts[0];
    expect(options?.workerPath).toBe(join(project.dir, ".hitch", "dev", "worker.mjs"));
    expect(readFileSync(options?.workerPath ?? "", "utf8")).toContain("WIDGET_MARKER_GREETING");
    expect(existsSync(join(project.dir, ".hitch", "dev", "manifest.json"))).toBe(true);
    expect(options?.port).toBe(8787);
    expect(options?.compatibilityDate).toBe(COMPATIBILITY_DATE);
    expect(options?.compatibilityFlags).toEqual(COMPATIBILITY_FLAGS);
    expect(options?.bindings).toEqual({
      HITCH_ENVIRONMENT: "development",
      HITCH_APP_NAME: "hello",
      HITCH_SECRET_NAMES: encodeSecretNames([]),
    });
    // The URL is the last line of stdout, and the only one: everything else goes to stderr.
    expect(io.out()).toBe("http://127.0.0.1:8787/mcp\n");
    expect(io.err()).not.toContain("auth");
    // The server runs until the interrupt.
    expect(fake.stops()).toBe(0);

    const code = await finish();

    expect(code).toBe(0);
    expect(fake.stops()).toBe(1);
    expect(io.out()).toBe("http://127.0.0.1:8787/mcp\n");
  });

  it("--port serves on that port and prints its URL", async () => {
    const { io, fake, finish } = await dev(["--port", "9123"]);

    expect(fake.starts[0]?.port).toBe(9123);
    expect(io.out()).toBe("http://127.0.0.1:9123/mcp\n");
    expect(await finish()).toBe(0);
  });

  it.each([["0"], ["65536"], ["-1"], ["80.5"], ["abc"], [""]])(
    "--port %j is a usage error and starts nothing",
    async (port) => {
      const { code, out, err, fake } = await refused(["--port", port]);

      expect(code).toBe(1);
      expect(out).toBe("");
      expect(err).toContain("--port must be a whole number from 1 to 65535.");
      expect(err).toContain("Usage: hitch");
      expect(fake.starts).toHaveLength(0);
    },
  );

  it("a missing miniflare prints the pinned install command and exits 1", async () => {
    const version = await miniflareVersion();
    const { code, out, err, fake } = await refused([], fakeDev({ kind: "missing" }));

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe(`hitch dev needs the "miniflare" package. ${INSTALL(version)}\n`);
    expect(fake.starts).toHaveLength(0);
    expect(existsSync(join(project.dir, ".hitch", "dev"))).toBe(false);
  });

  it("an outdated miniflare prints the pinned install command and exits 1", async () => {
    const version = await miniflareVersion();
    const { code, out, err, fake } = await refused(
      [],
      fakeDev({ kind: "outdated", installed: "5.20260101.0" }),
    );

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe(
      `miniflare 5.20260101.0 is installed, but hitch dev needs ${version}. ${INSTALL(version)}\n`,
    );
    expect(fake.starts).toHaveLength(0);
    expect(existsSync(join(project.dir, ".hitch", "dev"))).toBe(false);
  });

  it("an auth none app gets the ctx.user note on stderr before the URL", async () => {
    project.write(
      "hitch.json",
      JSON.stringify({ name: "hello", entry: "src/server.ts", auth: "none" }),
    );
    const events: string[] = [];
    const io = {
      ...capture(),
      stdout: { write: (s: string) => events.push(`out:${s}`) },
      stderr: { write: (s: string) => events.push(`err:${s}`) },
    };
    const fake = fakeDev();
    const done = run(["dev"], { cwd: project.dir, ...io, ...fake.io });
    await Promise.race([fake.started, done]);
    fake.interrupt();
    const code = await done;

    expect(code).toBe(0);
    const note = events.indexOf(`err:${AUTH_NONE_NOTE}\n`);
    const url = events.indexOf("out:http://127.0.0.1:8787/mcp\n");
    expect(note).toBeGreaterThanOrEqual(0);
    expect(url).toBeGreaterThan(note);
    expect(events.filter((e) => e.startsWith("out:"))).toEqual(["out:http://127.0.0.1:8787/mcp\n"]);
  });

  it("an auth hitch app gets no note", async () => {
    const { io, fake, finish } = await dev();

    expect(fake.starts).toHaveLength(1);
    expect(await finish()).toBe(0);
    expect(io.err()).not.toContain("ctx.user");
  });

  it("app logs go to stderr", async () => {
    const { io, fake, finish } = await dev();
    fake.starts[0]?.onLog("[hello] said hi");
    await finish();

    expect(io.err()).toContain("[hello] said hi");
    expect(io.out()).not.toContain("said hi");
    expect(io.out().trimEnd().split("\n").at(-1)).toBe("http://127.0.0.1:8787/mcp");
  });

  it("HITCH_SECRET_NAMES lists the .dev.vars names", async () => {
    project.write(SECRETS_FILE, 'GREETING_SECRET=s3cret-one\nOTHER="two words"\n# comment\n');
    const { io, fake, finish } = await dev();
    await finish();

    expect(fake.starts[0]?.bindings).toEqual({
      HITCH_ENVIRONMENT: "development",
      HITCH_APP_NAME: "hello",
      GREETING_SECRET: "s3cret-one",
      OTHER: "two words",
      HITCH_SECRET_NAMES: encodeSecretNames(["GREETING_SECRET", "OTHER"]),
    });
    expect(io.out() + io.err()).not.toContain("s3cret-one");
    expect(io.out() + io.err()).not.toContain("two words");
  });

  it("a .dev.vars name starting with HITCH_ is refused and nothing starts", async () => {
    project.write(SECRETS_FILE, "HITCH_ENVIRONMENT=production\nGREETING_SECRET=s3cret-one\n");
    const { code, out, err, fake } = await refused();

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe(
      '.dev.vars can\'t set HITCH_ENVIRONMENT: names starting with "HITCH_" belong to Hitch. Rename it.\n',
    );
    expect(err).not.toContain("s3cret-one");
    expect(fake.starts).toHaveLength(0);
  });

  it("a failed first build exits 1 and starts nothing", async () => {
    project.write("src/server.ts", "export default ;\n");
    const { code, out, err, fake } = await refused();

    expect(code).toBe(1);
    expect(out).toBe("");
    // It got as far as the build: the runtime was loaded, and the message is the build's.
    expect(fake.loads()).toBe(1);
    expect(err).not.toBe("");
    expect(err).not.toContain("Unknown command");
    expect(fake.starts).toHaveLength(0);
    expect(fake.stops()).toBe(0);
  });

  it.each([["--port"], ["extra"], ["--bogus"]])(
    "hitch dev %s is a usage error and starts nothing",
    async (arg) => {
      const { code, out, err, fake } = await refused([arg]);

      expect(code).toBe(1);
      expect(out).toBe("");
      expect(err).toContain("Usage: hitch");
      expect(fake.loads()).toBe(0);
      expect(fake.starts).toHaveLength(0);
      expect(existsSync(join(project.dir, ".hitch"))).toBe(false);
    },
  );

  it("a refused secrets-file name is found before the build, so no .hitch/dev is left", async () => {
    project.write(SECRETS_FILE, "HITCH_ENVIRONMENT=production\n");
    const { code, fake } = await refused();

    expect(code).toBe(1);
    expect(fake.starts).toHaveLength(0);
    expect(existsSync(join(project.dir, ".hitch", "dev"))).toBe(false);
  });

  it("a failed first build prints the same error as hitch build for the same project", async () => {
    project.write("src/server.ts", "export default ;\n");
    const build = capture();
    expect(await run(["build"], { cwd: project.dir, ...build })).toBe(1);
    const { code, err } = await refused();

    expect(build.err()).not.toBe("");
    expect(code).toBe(1);
    expect(err).toBe(build.err());
  });

  it("a folder without hitch.json prints the same error as hitch build and starts nothing", async () => {
    rmSync(join(project.dir, "hitch.json"));
    const build = capture();
    expect(await run(["build"], { cwd: project.dir, ...build })).toBe(1);
    const { code, out, err, fake } = await refused();

    expect(build.err()).toContain("hitch.json");
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe(build.err());
    expect(fake.starts).toHaveLength(0);
    expect(existsSync(join(project.dir, ".hitch", "dev"))).toBe(false);
  });

  it("hitch --help lists hitch dev with --port", async () => {
    const io = capture();
    const code = await run(["--help"], { cwd: project.dir, ...io });

    expect(code).toBe(0);
    expect(io.out()).toMatch(/^ {2}dev \[--port <port>\] {2,}.+/m);
  });
});

// T7b of odd/tasks/developer-experience.md (S6, S5): rebuild on change, from `### hitch dev (S6)` "T7b adds".
// `fake.change(path)` is a file change; the debounce and the builds run on real time (the build is esbuild).
const SERVER_FILE = "src/server.ts";
const GOOD_SERVER = (greeting: string) =>
  `import { createApp, z } from "@hitchapps/sdk/server";
const app = createApp({ name: "hello" });
export const sayHello = app.tool(
  "say_hello",
  {
    title: "Say hello",
    description: "Greets someone by name.",
    input: z.object({ name: z.string() }),
    output: z.object({ greeting: z.string() }),
  },
  ({ name }) => ({ text: \`${greeting}, \${name}!\`, data: { greeting: \`${greeting}\` } }),
);
export default app;
`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REBUILT = /^Rebuilt \d{2}:\d{2}:\d{2}$/gm;
const rebuilt = (err: string) => err.match(REBUILT)?.length ?? 0;

describe("hitch dev rebuilds on change", { timeout: 60_000 }, () => {
  const edit = (fake: FakeDev, greeting: string) => {
    project.write(SERVER_FILE, GOOD_SERVER(greeting));
    fake.change(join(project.dir, SERVER_FILE));
  };

  it("watches the app folder and prints the skill version warnings on stderr at start", async () => {
    project.write(
      ".claude/skills/hitch-app/SKILL.md",
      '---\nname: hitch-app\ndescription: x\nmetadata:\n  hitch-sdk-version: "0.0.1"\n---\n\nold\n',
    );
    const { io, fake, finish } = await dev();

    expect(io.err()).toContain(
      `The hitch-app skill in .claude/skills is for @hitchapps/sdk 0.0.1, but ${sdkVersion()} is installed. Run "hitch skills sync" to update it.`,
    );
    expect(fake.watched).toEqual([project.dir]);
    expect(io.out()).toBe("http://127.0.0.1:8787/mcp\n");
    expect(await finish()).toBe(0);
  });

  it("a project without outdated skills prints no skill warning", async () => {
    const { io, finish } = await dev();

    expect(io.err()).not.toContain("hitch skills sync");
    expect(await finish()).toBe(0);
  });

  it("a change rebuilds, reloads with the new build and prints Rebuilt <time> on stderr; stdout stays the URL", async () => {
    const { io, fake, finish } = await dev();
    expect(fake.reloads).toHaveLength(0);

    edit(fake, "Bonjour");
    await vi.waitFor(() => expect(rebuilt(io.err())).toBe(1), { timeout: 30_000 });

    expect(fake.reloads).toHaveLength(1);
    const options = fake.reloads[0];
    expect(options?.workerPath).toBe(join(project.dir, ".hitch", "dev", "worker.mjs"));
    expect(readFileSync(options?.workerPath ?? "", "utf8")).toContain("Bonjour");
    expect(options?.bindings).toEqual(fake.starts[0]?.bindings);
    expect(options?.port).toBe(8787);
    expect(io.out()).toBe("http://127.0.0.1:8787/mcp\n");
    expect(fake.stops()).toBe(0);
    expect(await finish()).toBe(0);
  });

  it("changes under .hitch/, node_modules/ and .git/ are ignored", async () => {
    const { io, fake, finish } = await dev();

    for (const path of [".hitch/dev/worker.mjs", "node_modules/pkg/index.js", ".git/index"]) {
      fake.change(join(project.dir, path));
    }
    await sleep(700);

    expect(fake.reloads).toHaveLength(0);
    expect(io.err()).not.toContain("Rebuilt");

    // The control: the same watcher does react to a source change.
    edit(fake, "Hola");
    await vi.waitFor(() => expect(fake.reloads).toHaveLength(1), { timeout: 30_000 });
    expect(await finish()).toBe(0);
  });

  it("changes within 100 ms of each other are one rebuild", async () => {
    const { io, fake, finish } = await dev();

    edit(fake, "One");
    await sleep(10);
    edit(fake, "Two");
    await sleep(10);
    edit(fake, "Three");
    await vi.waitFor(() => expect(fake.reloads).toHaveLength(1), { timeout: 30_000 });
    await sleep(700);

    expect(fake.reloads).toHaveLength(1);
    expect(rebuilt(io.err())).toBe(1);
    expect(readFileSync(fake.reloads[0]?.workerPath ?? "", "utf8")).toContain("Three");
    expect(await finish()).toBe(0);
  });

  it("a change during a rebuild queues exactly one more", async () => {
    const { io, fake, finish } = await dev();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    // The first reload hangs, so the rebuild is still running while the next changes arrive.
    fake.onReload = () => (++calls === 1 ? gate : Promise.resolve());

    edit(fake, "First");
    await vi.waitFor(() => expect(fake.reloads).toHaveLength(1), { timeout: 30_000 });
    // Past the debounce, three more changes arrive during the running rebuild.
    edit(fake, "Second");
    await sleep(250);
    edit(fake, "Third");
    await sleep(250);
    edit(fake, "Fourth");
    await sleep(250);
    // One rebuild at a time: nothing started a second reload while the first is open.
    expect(fake.reloads).toHaveLength(1);

    release();
    await vi.waitFor(() => expect(fake.reloads).toHaveLength(2), { timeout: 30_000 });
    await vi.waitFor(() => expect(rebuilt(io.err())).toBe(2), { timeout: 30_000 });
    await sleep(700);

    // Exactly one more, not one per change, and it builds the latest source.
    expect(fake.reloads).toHaveLength(2);
    expect(readFileSync(fake.reloads[1]?.workerPath ?? "", "utf8")).toContain("Fourth");
    expect(await finish()).toBe(0);
  });

  it("a change that lands while the queued rebuild starts doesn't add a third", async () => {
    const { io, fake, finish } = await dev();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    // The first reload hangs, so the rebuild is still running while the next changes arrive.
    fake.onReload = () => (++calls === 1 ? gate : Promise.resolve());

    edit(fake, "First");
    await vi.waitFor(() => expect(fake.reloads).toHaveLength(1), { timeout: 30_000 });
    // Past the debounce, this change is queued behind the running rebuild.
    edit(fake, "Second");
    await sleep(250);
    // This one is written, then the running rebuild ends before its debounce fires:
    // the queued rebuild starts at once and already builds it.
    edit(fake, "Third");
    release();

    await vi.waitFor(() => expect(fake.reloads).toHaveLength(2), { timeout: 30_000 });
    await vi.waitFor(() => expect(rebuilt(io.err())).toBe(2), { timeout: 30_000 });
    await sleep(700);

    // Exactly one more, built from the latest source: the pending debounce adds nothing.
    expect(fake.reloads).toHaveLength(2);
    expect(rebuilt(io.err())).toBe(2);
    expect(readFileSync(fake.reloads[1]?.workerPath ?? "", "utf8")).toContain("Third");
    expect(await finish()).toBe(0);
  });

  it("a failed rebuild keeps serving the last good build", async () => {
    const { io, fake, finish } = await dev();
    project.write(SERVER_FILE, "export default ;\n");
    const build = capture();
    expect(await run(["build"], { cwd: project.dir, ...build })).toBe(1);
    expect(build.err()).not.toBe("");

    fake.change(join(project.dir, SERVER_FILE));
    await vi.waitFor(() => expect(io.err()).toContain(build.err().trimEnd()), { timeout: 30_000 });
    await sleep(500);

    // The server stays as it was: no reload, no stop, no Rebuilt, still the URL on stdout only.
    expect(fake.reloads).toHaveLength(0);
    expect(fake.stops()).toBe(0);
    expect(io.err()).not.toContain("Rebuilt");
    expect(io.out()).toBe("http://127.0.0.1:8787/mcp\n");

    // And the next good change is picked up.
    edit(fake, "Fixed");
    await vi.waitFor(() => expect(rebuilt(io.err())).toBe(1), { timeout: 30_000 });
    expect(fake.reloads).toHaveLength(1);
    expect(await finish()).toBe(0);
  });

  it("a build that succeeds but fails to load prints the error and reloads the last good options", async () => {
    const { io, fake, finish } = await dev();

    // A good change first: the fallback is this build, not the one the server started with.
    edit(fake, "Bonjour");
    await vi.waitFor(() => expect(rebuilt(io.err())).toBe(1), { timeout: 30_000 });
    expect(fake.reloads).toHaveLength(1);

    let calls = 0;
    fake.onReload = () =>
      ++calls === 1 ? Promise.reject(new Error("worker failed to load: boom")) : Promise.resolve();
    edit(fake, "Broken");
    await vi.waitFor(() => expect(fake.reloads).toHaveLength(3), { timeout: 30_000 });

    expect(io.err()).toContain("worker failed to load: boom");
    expect(rebuilt(io.err())).toBe(1);
    // The second reload restores the options the server last ran well with.
    expect(fake.reloads[2]).toEqual(fake.reloads[0]);
    expect(fake.reloads[2]?.contents).toContain("Bonjour");
    expect(fake.reloads[1]?.contents).toContain("Broken");
    expect(fake.reloads[2]).not.toEqual(fake.starts[0]);
    expect(io.out()).toBe("http://127.0.0.1:8787/mcp\n");
    expect(fake.stops()).toBe(0);

    // The command is still alive: the next change rebuilds and reloads.
    edit(fake, "Fixed");
    await vi.waitFor(() => expect(rebuilt(io.err())).toBe(2), { timeout: 30_000 });
    expect(await finish()).toBe(0);
  });

  it("when the fallback reload fails too, both errors are printed and the command stays alive", async () => {
    const { io, fake, finish } = await dev();
    let calls = 0;
    fake.onReload = () => Promise.reject(new Error(`reload failed #${++calls}`));

    edit(fake, "Broken");
    await vi.waitFor(() => expect(fake.reloads).toHaveLength(2), { timeout: 30_000 });
    await vi.waitFor(() => expect(io.err()).toContain("reload failed #2"), { timeout: 30_000 });

    expect(io.err()).toContain("reload failed #1");
    expect(io.err()).not.toContain("Rebuilt");
    expect(fake.stops()).toBe(0);
    expect(io.out()).toBe("http://127.0.0.1:8787/mcp\n");

    // Still alive: a later change is rebuilt.
    fake.onReload = () => Promise.resolve();
    edit(fake, "Fixed");
    await vi.waitFor(() => expect(rebuilt(io.err())).toBe(1), { timeout: 30_000 });
    expect(await finish()).toBe(0);
    expect(fake.stops()).toBe(1);
  });

  it("an interrupt during a reload waits for it: the watcher stops at once, the server after the reload", async () => {
    const { io, fake, done } = await (async () => {
      const r = await dev();
      return { ...r };
    })();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fake.onReload = () => gate;

    edit(fake, "Slow");
    await vi.waitFor(() => expect(fake.reloads).toHaveLength(1), { timeout: 30_000 });
    fake.interrupt();
    await sleep(300);

    expect(fake.stops()).toBe(0);
    expect(fake.events).toEqual(["reload", "unwatch"]);

    release();
    expect(await done).toBe(0);
    expect(fake.events).toEqual(["reload", "unwatch", "stop"]);
    expect(io.out()).toBe("http://127.0.0.1:8787/mcp\n");
  });

  it("an interrupt during a build reloads nothing", async () => {
    const { fake, done } = await dev();

    edit(fake, "Late");
    // Past the 100 ms debounce, inside the build (esbuild takes longer than this).
    await sleep(130);
    fake.interrupt();

    expect(await done).toBe(0);
    expect(fake.reloads).toHaveLength(0);
    expect(fake.events).toEqual(["unwatch", "stop"]);
  });

  it("on interrupt the watcher stops before the server does", async () => {
    const { fake, finish } = await dev();

    expect(await finish()).toBe(0);

    expect(fake.unwatched).toEqual([project.dir]);
    expect(fake.events).toEqual(["unwatch", "stop"]);
  });

  it("a change after the interrupt rebuilds nothing", async () => {
    const { fake, finish } = await dev();
    await finish();

    edit(fake, "Late");
    await sleep(500);

    expect(fake.reloads).toHaveLength(0);
  });
});
