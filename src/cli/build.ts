import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { AssetMap } from "../server/contract";
import { bundleWorker } from "./bundle";
import { readHitchJson } from "./hitch-json";
import { sdkVersion } from "./sdk-version";
import { buildWidget, readSource, scanWidgets } from "./widgets";

export type BuildOptions = { cwd: string; outDir?: string | undefined };
export type BuildResult = { name: string; buildId: string; outDir: string; bytes: number };

/** `hitch build`: validates hitch.json, builds the widgets, bundles the Worker, writes both files. */
export async function build({ cwd, outDir }: BuildOptions): Promise<BuildResult> {
  const { entry, manifest } = readHitchJson(cwd, sdkVersion());

  // Pass 1 finds the app's source files (and checks the bans) with an empty asset map.
  const first = await bundleWorker(cwd, entry, { buildId: "", widgets: {} });
  const widgetEntries = scanWidgets(
    first.appFiles.map((path) => ({ path, source: readSource(join(cwd, path)) })),
  );
  const built: [string, { html: string }][] = [];
  for (const widget of [...widgetEntries].sort((a, b) => a.name.localeCompare(b.name))) {
    built.push([widget.name, { html: await buildWidget(cwd, widget) }]);
  }
  // fromEntries defines own properties, so a widget named "__proto__" is kept like any other.
  const widgets: AssetMap["widgets"] = Object.fromEntries(built);

  const hash = createHash("sha256").update(first.code).update(JSON.stringify(widgets));
  const buildId = hash.digest("hex").slice(0, 16);
  const final = await bundleWorker(cwd, entry, { buildId, widgets });

  const target = outDir === undefined ? join(cwd, ".hitch", "build") : resolve(cwd, outDir);
  clearOutDir(target);
  writeFileSync(join(target, "worker.mjs"), final.code);
  writeFileSync(join(target, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(
    join(target, "build.json"),
    `${JSON.stringify({ widgets: Object.keys(widgets), buildId }, null, 2)}\n`,
  );
  return { name: manifest.name, buildId, outDir: target, bytes: Buffer.byteLength(final.code) };
}

/** The files `hitch build` writes into the out dir. It replaces these and never deletes anything else. */
const OUTPUT_FILES = ["worker.mjs", "manifest.json", "build.json"] as const;

/** Removes this build's own earlier output, so a failed or partial earlier build leaves nothing behind. */
function clearOutDir(target: string): void {
  mkdirSync(target, { recursive: true });
  for (const file of OUTPUT_FILES) rmSync(join(target, file), { force: true });
}

/** The out dir as the developer would type it. */
export const shownPath = (cwd: string, path: string): string => {
  const rel = relative(cwd, path);
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? path : rel;
};

/** The line `hitch build` and `hitch deploy` print when the build is done. */
export const builtLine = (cwd: string, result: BuildResult): string =>
  `Built ${result.name} into ${shownPath(cwd, result.outDir)} (${(result.bytes / 1024).toFixed(1)} KiB, build ${result.buildId})\n`;
