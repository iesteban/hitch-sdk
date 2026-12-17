import { readFile } from "node:fs/promises";
import { extname, relative } from "node:path";
import { type BuildFailure, build as esbuild, type Message, type Plugin } from "esbuild";
import { ASSET_MAP_MODULE, type AssetMap } from "../server/contract";
import { CliError } from "./errors";

const IN_NODE_MODULES = /(^|[\\/])node_modules[\\/]/;
const LOADERS: Record<string, "ts" | "tsx" | "jsx" | "js"> = {
  ".ts": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".tsx": "tsx",
  ".jsx": "jsx",
};
export const WORKER_PATTERN = /\bnew\s+(?:Shared)?Worker\s*\(/;

/** ADR 0014's message for a web worker in `file`. */
export const workerBanMessage = (file: string): string =>
  `${file}: web workers are not supported (ADR 0014). Do the work in the request handler instead.`;

/** Whether `file` (relative to the project root) is the developer's own source. */
export const isAppFile = (file: string): boolean =>
  !file.startsWith("..") && !IN_NODE_MODULES.test(file);

/** ADR 0014's bans that esbuild would otherwise bundle or fail on obscurely. */
function bansPlugin(root: string, errors: string[]): Plugin {
  return {
    name: "hitch-bans",
    setup(build) {
      build.onResolve({ filter: /\.wasm$/ }, (args) => ({
        errors: [
          {
            text: "WebAssembly (.wasm) imports are not supported (ADR 0014). Write that code in JavaScript instead, or use a pure-JavaScript library.",
            location: { file: relative(root, args.importer) },
          },
        ],
      }));
      build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
        const contents = await readFile(args.path, "utf8");
        const file = relative(root, args.path);
        if (isAppFile(file) && WORKER_PATTERN.test(contents)) {
          errors.push(workerBanMessage(file));
        }
        return { contents, loader: LOADERS[extname(args.path)] ?? "js" };
      });
    },
  };
}

function assetsPlugin(assets: AssetMap): Plugin {
  return {
    name: "hitch-assets",
    setup(build) {
      const filter = new RegExp(`^${ASSET_MAP_MODULE.replace(/[/:.]/g, "\\$&")}$`);
      build.onResolve({ filter }, () => ({ path: ASSET_MAP_MODULE, namespace: "hitch-assets" }));
      build.onLoad({ filter: /.*/, namespace: "hitch-assets" }, () => ({
        // JSON.parse keeps every widget name an own property; an object literal would turn a
        // "__proto__" key into the prototype.
        contents: `export default JSON.parse(${JSON.stringify(JSON.stringify(assets))});`,
        loader: "js",
      }));
    },
  };
}

export type Bundle = { code: string; appFiles: string[] };

/** Bundles the Worker into one ES module; throws a {@link CliError} for banned constructs. */
export async function bundleWorker(root: string, entry: string, assets: AssetMap): Promise<Bundle> {
  const banned: string[] = [];
  let result: Awaited<ReturnType<typeof esbuild>>;
  try {
    result = await esbuild({
      absWorkingDir: root,
      entryPoints: [entry],
      bundle: true,
      write: false,
      metafile: true,
      format: "esm",
      platform: "browser",
      target: "es2022",
      // Drops comments (the bundle must hold no import() text) and keeps names for stack traces.
      minifyWhitespace: true,
      conditions: ["workerd", "worker", "browser"],
      external: ["node:*", "cloudflare:*"],
      outfile: "worker.mjs",
      logLevel: "silent",
      plugins: [bansPlugin(root, banned), assetsPlugin(assets)],
    });
  } catch (error) {
    throw new CliError(formatFailure(error));
  }

  const inputs = result.metafile?.inputs ?? {};
  const appFiles = Object.keys(inputs).filter(
    (file) => isAppFile(file) && !file.startsWith("hitch-assets:"),
  );
  for (const file of appFiles) {
    for (const imported of inputs[file]?.imports ?? []) {
      if (imported.kind === "dynamic-import") {
        banned.push(
          `${file}: dynamic import() is not supported; Hitch bundles one module with no chunks (ADR 0014). Import it statically.`,
        );
      }
    }
  }
  if (banned.length > 0) throw new CliError([...new Set(banned)].join("\n"));

  const code = result.outputFiles?.[0]?.text;
  if (code === undefined) throw new CliError("The bundler produced no output.");
  return { code, appFiles };
}

function formatFailure(error: unknown): string {
  const messages: Message[] = (error as BuildFailure).errors ?? [];
  if (messages.length === 0) return error instanceof Error ? error.message : String(error);
  return messages
    .map((m) => {
      const where = m.location
        ? `${m.location.file}${m.location.line ? `:${m.location.line}` : ""}: `
        : "";
      return `${where}${m.text}`;
    })
    .join("\n");
}
