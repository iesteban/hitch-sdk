import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DevRuntimeOptions, DevServer, MiniflareLoad } from "../../src/cli/dev-runtime";

const sdkDir = fileURLToPath(new URL("../..", import.meta.url));
const fixtureDir = fileURLToPath(new URL("./hello-app", import.meta.url));

/** A scratch copy of the hello-app fixture, with `@hitchapps/sdk` linked in like an installed dependency. */
export type Project = {
  /** The project root (the folder that holds hitch.json). */
  dir: string;
  /** A fresh output folder for `--out-dir`. */
  outDir: string;
  read(file: string): string;
  write(file: string, content: string): void;
  remove(): void;
};

/**
 * Collects what a CLI run writes. It also supplies the rest of `CliIo` as inert defaults: no
 * environment, no stdin, a `fetch` that fails if called and an instant `sleep`, so a test of a
 * command that needs none of them can spread it into `run()`.
 */
export function capture(): {
  env: Record<string, string | undefined>;
  stdin: AsyncIterable<string>;
  /** Whether stdin is a terminal (`hitch secret put` then prompts instead of reading the pipe). */
  stdinIsTTY: boolean;
  /** Prompts for a value without echoing it (T4f); inert default: fails if called. */
  readSecret(prompt: string): Promise<string>;
  /** Asks one question on the terminal (`hitch init`, T7g); inert default: fails if called. */
  ask(question: string): Promise<string>;
  fetch: typeof fetch;
  sleep(ms: number): Promise<void>;
  /** `hitch dev` (T7a); inert default: fails if called. Use {@link fakeDev} to run it. */
  loadDevRuntime(): Promise<MiniflareLoad>;
  watch(dir: string, onChange: (path: string) => void): () => void;
  waitForInterrupt(): Promise<void>;
  stdout: { write(s: string): unknown };
  stderr: { write(s: string): unknown };
  out: () => string;
  err: () => string;
} {
  let out = "";
  let err = "";
  return {
    env: {},
    stdin: (async function* () {})(),
    stdinIsTTY: false,
    readSecret: () => Promise.reject(new Error("This test made an unexpected prompt.")),
    ask: () => Promise.reject(new Error("This test made an unexpected question.")),
    fetch: () => Promise.reject(new Error("This test made an unexpected network call.")),
    sleep: () => Promise.resolve(),
    loadDevRuntime: () =>
      Promise.reject(new Error("This test made an unexpected dev runtime load.")),
    watch: () => {
      throw new Error("This test made an unexpected file watch.");
    },
    waitForInterrupt: () => Promise.reject(new Error("This test made an unexpected wait.")),
    stdout: { write: (s: string) => (out += s) },
    stderr: { write: (s: string) => (err += s) },
    out: () => out,
    err: () => err,
  };
}

/** Copies the fixture into a temp dir outside the repo and links `@hitchapps/sdk` into its node_modules. */
export function createProject(): Project {
  const root = mkdtempSync(join(tmpdir(), "hitch-cli-"));
  const dir = join(root, "app");
  cpSync(fixtureDir, dir, { recursive: true });
  mkdirSync(join(dir, "node_modules", "@hitchapps"), { recursive: true });
  symlinkSync(sdkDir, join(dir, "node_modules", "@hitchapps", "sdk"), "dir");
  const outDir = join(root, "out");
  return {
    dir,
    outDir,
    read: (file) => readFileSync(join(dir, file), "utf8"),
    write: (file, content) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), content);
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** What {@link fakeDev} makes: the three `CliIo` members of `hitch dev`, and the test's handles on them. */
export type FakeDev = {
  /** Spread after `capture()`: `{ cwd, ...io, ...fake.io }`. */
  io: {
    loadDevRuntime(): Promise<MiniflareLoad>;
    watch(dir: string, onChange: (path: string) => void): () => void;
    waitForInterrupt(): Promise<void>;
  };
  /** The options of every `runtime.start`, in order. */
  starts: DevRuntimeOptions[];
  /** The options of every `server.reload`, in order. */
  reloads: DevRuntimeOptions[];
  /** How many times `server.stop` ran. */
  stops: () => number;
  /** How many times `io.loadDevRuntime` ran. */
  loads: () => number;
  /** Resolves when `runtime.start` has been called. */
  started: Promise<void>;
  /** The directories `io.watch` was called with, and the ones whose watcher was stopped. */
  watched: string[];
  unwatched: string[];
  /** `unwatch`, `reload` (when it is called) and `stop`, in the order they happened. */
  events: string[];
  /** What `server.reload` does after recording the call; a test sets it to reject or to wait. */
  onReload: (options: DevRuntimeOptions) => Promise<void>;
  /** Calls the `onChange` of every live watcher, as a file change would. */
  change(path: string): void;
  /** Resolves `io.waitForInterrupt`, as Ctrl-C does (also if it hasn't been called yet). */
  interrupt(): void;
};

/**
 * A fake Miniflare for `hitch dev`: `runtime.start` records its options and returns a server at
 * `http://127.0.0.1:<port>/` that records `reload` and `stop`; `watch` is triggered by `change`;
 * the interrupt is resolved by `interrupt`. `load` is what `io.loadDevRuntime` reports (default ok).
 */
export function fakeDev(load?: Exclude<MiniflareLoad, { kind: "ok" }>): FakeDev {
  const starts: DevRuntimeOptions[] = [];
  const reloads: DevRuntimeOptions[] = [];
  const watched: string[] = [];
  const unwatched: string[] = [];
  const listeners = new Set<(path: string) => void>();
  const events: string[] = [];
  const fake = {
    onReload: (_options: DevRuntimeOptions): Promise<void> => Promise.resolve(),
  };
  let stops = 0;
  let loads = 0;
  let interrupt!: () => void;
  const interrupted = new Promise<void>((resolve) => {
    interrupt = resolve;
  });
  let started!: () => void;
  const startedPromise = new Promise<void>((resolve) => {
    started = resolve;
  });
  return {
    io: {
      loadDevRuntime: async () => {
        loads += 1;
        if (load !== undefined) return load;
        return {
          kind: "ok",
          runtime: {
            start: async (options) => {
              starts.push(options);
              started();
              const server: DevServer = {
                url: new URL(`http://127.0.0.1:${options.port}/`),
                reload: async (next) => {
                  reloads.push(next);
                  events.push("reload");
                  await fake.onReload(next);
                },
                stop: async () => {
                  events.push("stop");
                  stops += 1;
                },
              };
              return server;
            },
          },
        };
      },
      watch: (dir, onChange) => {
        watched.push(dir);
        listeners.add(onChange);
        return () => {
          unwatched.push(dir);
          events.push("unwatch");
          listeners.delete(onChange);
        };
      },
      waitForInterrupt: () => interrupted,
    },
    starts,
    reloads,
    stops: () => stops,
    loads: () => loads,
    started: startedPromise,
    watched,
    unwatched,
    events,
    get onReload() {
      return fake.onReload;
    },
    set onReload(next) {
      fake.onReload = next;
    },
    change: (path) => {
      for (const listener of [...listeners]) listener(path);
    },
    interrupt,
  };
}
