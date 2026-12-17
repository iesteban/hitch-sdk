import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { parseEnv } from "node:util";
import { COMPATIBILITY_DATE, COMPATIBILITY_FLAGS, encodeSecretNames } from "../server/contract";
import { build } from "./build";
import { type DevRuntimeOptions, MINIFLARE_VERSION, type MiniflareLoad } from "./dev-runtime";
import { CliError, failureMessage } from "./errors";
import { readHitchJson } from "./hitch-json";
import { sdkVersion } from "./sdk-version";
import { skillVersionWarnings } from "./skills";

/** What `hitch dev` uses of the CLI's `io`. */
export type DevIo = {
  cwd: string;
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
  loadDevRuntime(): Promise<MiniflareLoad>;
  /** Calls `onChange` with the path of every change under `dir`; the returned function stops it. */
  watch(dir: string, onChange: (path: string) => void): () => void;
  waitForInterrupt(): Promise<void>;
};

export type DevOptions = { port: number };

const IGNORED_DIRS = new Set([".hitch", "node_modules", ".git"]);
const DEBOUNCE_MS = 100;
const SECRETS_FILE = ".dev.vars";
const INSTALL = `Install it with "npm install --save-dev miniflare@${MINIFLARE_VERSION}", then run "hitch dev" again.`;
const AUTH_NONE_NOTE =
  'This app has "auth": "none": ctx.user is "dev-user" here, but a deployed app gets no ctx.user.';

/** The entries of the app folder's secrets file, in dotenv format; none when the file is absent. */
function readSecretsFile(cwd: string): Record<string, string> {
  const file = join(cwd, SECRETS_FILE);
  if (!existsSync(file)) return {};
  const vars = parseEnv(readFileSync(file, "utf8")) as Record<string, string>;
  for (const name of Object.keys(vars)) {
    if (name.startsWith("HITCH_")) {
      throw new CliError(
        `${SECRETS_FILE} can't set ${name}: names starting with "HITCH_" belong to Hitch. Rename it.`,
      );
    }
  }
  return vars;
}

/** Whether a changed path is inside a folder the build writes to or that never holds source. */
function isIgnored(cwd: string, path: string): boolean {
  if (path === "") return false;
  const [first] = relative(cwd, isAbsolute(path) ? path : join(cwd, path)).split(sep);
  return first !== undefined && IGNORED_DIRS.has(first);
}

/** The message `hitch build` prints for a failed build. */
function buildFailure(error: unknown): string {
  return error instanceof CliError ? error.message : failureMessage("build", error, []);
}

/** `hitch dev`: builds the app into .hitch/dev, serves it on loopback and runs until the interrupt. */
export async function dev(io: DevIo, { port }: DevOptions): Promise<void> {
  const { manifest } = readHitchJson(io.cwd, sdkVersion());
  const load = await io.loadDevRuntime();
  if (load.kind === "missing") {
    throw new CliError(`hitch dev needs the "miniflare" package. ${INSTALL}`);
  }
  if (load.kind === "outdated") {
    throw new CliError(
      `miniflare ${load.installed} is installed, but hitch dev needs ${MINIFLARE_VERSION}. ${INSTALL}`,
    );
  }
  for (const warning of skillVersionWarnings({ cwd: io.cwd, sdkVersion: sdkVersion() })) {
    io.stderr.write(`${warning}\n`);
  }
  const vars = readSecretsFile(io.cwd);
  const buildOptions = async (): Promise<DevRuntimeOptions> => {
    const result = await build({ cwd: io.cwd, outDir: join(".hitch", "dev") });
    const workerPath = join(result.outDir, "worker.mjs");
    return {
      workerPath,
      contents: readFileSync(workerPath, "utf8"),
      compatibilityDate: COMPATIBILITY_DATE,
      compatibilityFlags: COMPATIBILITY_FLAGS,
      bindings: {
        HITCH_ENVIRONMENT: "development",
        HITCH_APP_NAME: manifest.name,
        ...vars,
        HITCH_SECRET_NAMES: encodeSecretNames(Object.keys(vars)),
      },
      port,
      onLog: (line) => io.stderr.write(`${line}\n`),
    };
  };
  let good = await buildOptions();
  const server = await load.runtime.start(good);
  if (manifest.auth === "none") io.stderr.write(`${AUTH_NONE_NOTE}\n`);
  io.stdout.write(`${server.url}mcp\n`);

  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let queued = false;

  const rebuild = async (): Promise<void> => {
    let next: DevRuntimeOptions;
    try {
      next = await buildOptions();
    } catch (error) {
      io.stderr.write(`${buildFailure(error)}\n`);
      return;
    }
    if (stopped) return;
    try {
      await server.reload(next);
    } catch (error) {
      io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      try {
        await server.reload(good);
      } catch (restoreError) {
        io.stderr.write(
          `${restoreError instanceof Error ? restoreError.message : String(restoreError)}\n`,
        );
      }
      return;
    }
    good = next;
    io.stderr.write(`Rebuilt ${new Date().toTimeString().slice(0, 8)}\n`);
  };

  const schedule = () => {
    if (stopped) return;
    if (running !== undefined) {
      queued = true;
      return;
    }
    running = rebuild().finally(() => {
      running = undefined;
      if (queued) {
        queued = false;
        // The queued rebuild reads every change already written, so a debounce still pending
        // for one of them would only start a redundant rebuild after it.
        clearTimeout(timer);
        schedule();
      }
    });
  };

  const unwatch = io.watch(io.cwd, (path) => {
    if (stopped || isIgnored(io.cwd, path)) return;
    clearTimeout(timer);
    timer = setTimeout(schedule, DEBOUNCE_MS);
  });
  await io.waitForInterrupt();
  unwatch();
  stopped = true;
  clearTimeout(timer);
  while (running !== undefined) await running;
  await server.stop();
}
