import { watch } from "node:fs";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { loadMiniflareRuntime } from "./dev-runtime";
import { run } from "./index";
import { readHidden } from "./prompt";

/** The real terminal for the hidden prompt: stdin to read, stderr for the prompt. */
const terminal = {
  setRawMode: (mode: boolean) => process.stdin.setRawMode?.(mode),
  on: (event: string, listener: Parameters<typeof process.stdin.on>[1]) =>
    process.stdin.on(event, listener),
  off: (event: string, listener: Parameters<typeof process.stdin.on>[1]) =>
    process.stdin.off(event, listener),
  resume: () => process.stdin.resume(),
  pause: () => process.stdin.pause(),
  write: (text: string) => process.stderr.write(text),
};

const readSecret = (prompt: string): Promise<string> =>
  readHidden(terminal, prompt, {
    exit: (code) => process.exit(code),
    signals: process,
    timers: {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    },
  });

/** One question on stderr, so stdout holds only the next steps; one interface per question, closed after the answer. */
async function ask(question: string): Promise<string> {
  const prompts = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await prompts.question(question);
  } finally {
    prompts.close();
  }
}

// The one place the CLI reads the real process: everything else goes through `io`.
process.exitCode = await run(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  stdin: process.stdin,
  stdinIsTTY: process.stdin.isTTY === true,
  readSecret,
  ask,
  fetch,
  stdout: process.stdout,
  stderr: process.stderr,
  sleep: (ms) => sleep(ms),
  loadDevRuntime: loadMiniflareRuntime,
  watch: (dir, onChange) => {
    const watcher = watch(dir, { recursive: true }, (_event, name) => onChange(name ?? ""));
    return () => watcher.close();
  },
  waitForInterrupt: () =>
    new Promise<void>((resolve) => {
      // Miniflare's own handlers for these signals exit with 130 before `hitch dev` can stop its
      // server and exit 0, so the ones present now are replaced by this one. A later signal
      // (a second Ctrl-C while stopping) exits 130, which runs Miniflare's exit hook and kills workerd.
      const signals = ["SIGINT", "SIGTERM"] as const;
      for (const signal of signals) {
        for (const listener of process.listeners(signal)) process.off(signal, listener);
      }
      let interrupted = false;
      const onSignal = () => {
        if (interrupted) process.exit(130);
        interrupted = true;
        // Exit explicitly once the loop is empty: a natural exit's teardown restores the default
        // signal action, and a second Ctrl-C landing then would kill the process by the signal.
        process.once("beforeExit", () => process.exit());
        resolve();
      };
      for (const signal of signals) process.on(signal, onSignal);
    }),
});
