import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

/**
 * The oldest miniflare that supports the contract: the SDK's dev dependency and the template's dev
 * dependency are exactly this, and the optional peer is `^` this.
 */
export const MINIFLARE_VERSION = "5.20261208.1";

export interface DevRuntimeOptions {
  /** Absolute path of `.hitch/dev/worker.mjs`, passed as the one ESModule. */
  workerPath: string;
  /** The text of `workerPath` at build time: the module the runtime loads. */
  contents: string;
  compatibilityDate: string;
  compatibilityFlags: readonly string[];
  bindings: Readonly<Record<string, string>>;
  port: number;
  /** Every app log line. */
  onLog(line: string): void;
}

export interface DevServer {
  /** `http://127.0.0.1:<port>/` */
  url: URL;
  reload(options: DevRuntimeOptions): Promise<void>;
  stop(): Promise<void>;
}

export interface DevRuntime {
  start(options: DevRuntimeOptions): Promise<DevServer>;
}

export type MiniflareLoad =
  | { kind: "ok"; runtime: DevRuntime }
  | { kind: "missing" }
  | { kind: "outdated"; installed: string };

/** `major.minor.patch` of a version string, or null when it has none. */
function parts(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Whether `installed` is the pinned major at or above the pinned `major.minor.patch`. */
function isSupported(installed: string): boolean {
  const have = parts(installed);
  const need = parts(MINIFLARE_VERSION);
  if (have === null || need === null || have[0] !== need[0]) return false;
  return have[1] !== need[1] ? have[1] > need[1] : have[2] >= need[2];
}

/** import("miniflare") and its version check. The runtime's host is always 127.0.0.1. */
export async function loadMiniflareRuntime(): Promise<MiniflareLoad> {
  let installed: string;
  try {
    const manifest = createRequire(import.meta.url).resolve("miniflare/package.json");
    installed = (JSON.parse(readFileSync(manifest, "utf8")) as { version: string }).version;
  } catch (error) {
    if ((error as { code?: string }).code === "MODULE_NOT_FOUND") return { kind: "missing" };
    throw error;
  }
  if (!isSupported(installed)) return { kind: "outdated", installed };
  const { Miniflare } = await import("miniflare");

  /** The Miniflare options of one run. No `upstream` (it rewrites Host), no persistence. */
  const configure = (options: DevRuntimeOptions) => ({
    host: "127.0.0.1",
    port: options.port,
    enableDevRegistry: false,
    unsafeLocalExplorer: false,
    unsafeTriggerHandlers: false,
    handleStructuredLogs: (log: { message: string }) => options.onLog(log.message),
    workers: [
      {
        config: {
          name: "app",
          compatibilityDate: options.compatibilityDate,
          compatibilityFlags: [...options.compatibilityFlags],
          manifest: {
            mainModule: "worker.mjs",
            modules: {
              "worker.mjs": {
                type: "esm" as const,
                contents: options.contents,
              },
            },
          },
          env: Object.fromEntries(
            Object.entries(options.bindings).map(([name, value]) => [
              name,
              { type: "text" as const, value },
            ]),
          ),
        },
      },
    ],
  });

  return {
    kind: "ok",
    runtime: {
      async start(options) {
        const miniflare = new Miniflare(configure(options));
        try {
          const url = await miniflare.ready;
          return {
            url,
            reload: (next) => miniflare.setOptions(configure(next)),
            stop: () => miniflare.dispose(),
          };
        } catch (error) {
          await miniflare.dispose();
          throw error;
        }
      },
    },
  };
}
