import { parseArgs } from "node:util";
import { resolveApiUrl } from "./api-url";
import { build, builtLine } from "./build";
import { readStoredToken } from "./credentials";
import { deploy } from "./deploy";
import { dev } from "./dev";
import type { MiniflareLoad } from "./dev-runtime";
import { CliError, failureMessage } from "./errors";
import { init } from "./init";
import { login } from "./login";
import { logout } from "./logout";
import { rollback } from "./rollback";
import { sdkRoot, sdkVersion } from "./sdk-version";
import { secret } from "./secret";
import { SKILL_DIRS, syncSkills } from "./skills";

/** Where the CLI reads and writes; tests pass their own. */
export type CliIo = {
  cwd: string;
  /** The environment variables the CLI may read (`HITCH_API_URL`, `HITCH_TOKEN`, `HOME`, ...). */
  env: Record<string, string | undefined>;
  /** What the developer pipes in (`hitch secret put`). */
  stdin: AsyncIterable<Uint8Array | string>;
  /** Whether stdin is a terminal: `hitch secret put` then asks with a hidden prompt. */
  stdinIsTTY: boolean;
  /** Asks for a value without echoing it and resolves with it, without the newline. */
  readSecret(prompt: string): Promise<string>;
  fetch: typeof fetch;
  /** Waits; tests pass an instant one (`hitch login` polling). */
  sleep(ms: number): Promise<void>;
  /** Loads the optional `miniflare` package for `hitch dev`. */
  loadDevRuntime(): Promise<MiniflareLoad>;
  /** Watches `dir` recursively and calls `onChange` with the changed path; returns the stop function. */
  watch(dir: string, onChange: (path: string) => void): () => void;
  /**
   * Resolves on the first SIGINT or SIGTERM. Call it after `runtime.start`: it replaces the signal
   * listeners present then (Miniflare's), and a second signal exits with 130.
   */
  waitForInterrupt(): Promise<void>;
  /** Asks one question on the terminal (shown on stderr) and resolves with the line typed, without the newline. */
  ask(question: string): Promise<string>;
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
};

const USAGE = `Usage: hitch <command>

Commands:
  login                     Sign in with GitHub
  logout                    Sign out
  init <folder>             Create an app from a template (--template quiz, game or form)
  build [--out-dir <dir>]   Build the app into one Worker module
  dev [--port <port>]       Run the app on this machine, on 127.0.0.1 (default port 8787)
  deploy                    Build and deploy the app
  rollback [deploymentId]   Go back to an earlier deployment. The ID is on the dashboard's Deployments page;
                            without one, it goes to the version live before the current one
  secret <put|list|delete>  Manage the app's secrets
  skills sync               Replace ${SKILL_DIRS[0]}/<name> and ${SKILL_DIRS[1]}/<name> in the current folder
                            with this SDK version's skills

Options:
  -h, --help                Print this help
  --version                 Print the version of @hitchapps/sdk
`;

/** What an unexpected error message must not print as a token: `HITCH_TOKEN` and the stored one. */
function secrets(io: CliIo): (string | undefined)[] {
  let stored: string | undefined;
  try {
    stored = readStoredToken(io.env, resolveApiUrl(io.env));
  } catch {
    // A broken credentials file or URL has no token to hide, and must not hide the real error.
  }
  return [io.env.HITCH_TOKEN, stored];
}

/** The `--port` of `hitch dev`: a whole number from 1 to 65535, 8787 when left out. */
function parsePort(value: string | undefined): number {
  if (value === undefined) return 8787;
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new CliError(`--port must be a whole number from 1 to 65535.\n${USAGE}`);
  }
  return port;
}

/** `--port -1` as `--port=-1`: parseArgs reads a value starting with a dash as another option. */
function attachPortValue(args: readonly string[]): string[] {
  const at = args.indexOf("--port");
  const value = args[at + 1];
  if (at < 0 || value === undefined) return [...args];
  return [...args.slice(0, at), `--port=${value}`, ...args.slice(at + 2)];
}

/** Runs the `hitch` CLI and returns its exit code. */
export async function run(argv: readonly string[], io: CliIo): Promise<number> {
  const [command, ...rest] = argv;
  // Secret values read by `hitch secret put`, to keep out of an unexpected error's message.
  const values: string[] = [];
  try {
    if (command === "--version") {
      io.stdout.write(`${sdkVersion()}\n`);
      return 0;
    }
    if (command === "build") {
      const { values } = parseArgs({
        args: rest,
        options: { "out-dir": { type: "string" } },
        allowPositionals: false,
      });
      const result = await build({ cwd: io.cwd, outDir: values["out-dir"] });
      io.stdout.write(builtLine(io.cwd, result));
      return 0;
    }
    if (command === "dev") {
      const { values } = parseArgs({
        args: attachPortValue(rest),
        options: { port: { type: "string" } },
        allowPositionals: false,
      });
      await dev(io, { port: parsePort(values.port) });
      return 0;
    }
    if (command === "deploy") {
      parseArgs({ args: rest, options: {}, allowPositionals: false });
      await deploy(io);
      return 0;
    }
    if (command === "rollback") {
      const { positionals } = parseArgs({ args: rest, options: {}, allowPositionals: true });
      if (positionals.length > 1) {
        throw new CliError(`hitch rollback takes at most one deployment ID.\n${USAGE}`);
      }
      await rollback(positionals[0], io);
      return 0;
    }
    if (command === "login" || command === "logout") {
      parseArgs({ args: rest, options: {}, allowPositionals: false });
      await (command === "login" ? login : logout)(io);
      return 0;
    }
    if (command === "init") {
      await init(io, { sdkRoot: sdkRoot(), sdkVersion: sdkVersion() }, rest);
      return 0;
    }
    if (command === "secret") {
      await secret(rest, io, (value) => values.push(value));
      return 0;
    }
    if (command === "skills") {
      const { positionals } = parseArgs({ args: rest, options: {}, allowPositionals: true });
      const [subcommand, ...extra] = positionals;
      if (subcommand === undefined) {
        io.stderr.write(USAGE);
        return 1;
      }
      if (subcommand !== "sync") {
        throw new CliError(`Unknown skills command ${JSON.stringify(subcommand)}.\n${USAGE}`);
      }
      if (extra.length > 0) {
        throw new CliError(`hitch skills sync takes no arguments.\n${USAGE}`);
      }
      const to = sdkVersion();
      const where = `in ${SKILL_DIRS.join(" and ")}`;
      for (const skill of syncSkills({ cwd: io.cwd, sdkRoot: sdkRoot(), sdkVersion: to })) {
        const { name, previous, unversioned } = skill;
        io.stdout.write(
          `${
            unversioned
              ? `Replaced ${name} (no version recorded) with ${to}`
              : previous === null
                ? `Added ${name} ${to}`
                : previous === to
                  ? `Reinstalled ${name} ${to}`
                  : `Updated ${name} from ${previous} to ${to}`
          } ${where}\n`,
        );
      }
      return 0;
    }
    if (command === "--help" || command === "-h") {
      io.stdout.write(USAGE);
      return 0;
    }
    io.stderr.write(
      command === undefined ? USAGE : `Unknown command ${JSON.stringify(command)}.\n${USAGE}`,
    );
    return 1;
  } catch (error) {
    if (error instanceof CliError) {
      io.stderr.write(`${error.message}\n`);
    } else if (
      error instanceof TypeError &&
      (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")
    ) {
      io.stderr.write(`${error.message}\n${USAGE}`);
    } else {
      io.stderr.write(
        `${failureMessage(
          command === "skills" ? "skills sync" : (command ?? ""),
          error,
          secrets(io),
          values,
        )}\n`,
      );
    }
    return 1;
  }
}
