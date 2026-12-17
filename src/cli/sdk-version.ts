import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";

/**
 * The version of `@hitchapps/sdk`, read through the package's own name so it doesn't depend on
 * where this file sits (source tree, bundle or installed package).
 */
export function sdkVersion(): string {
  const file = createRequire(import.meta.url).resolve("@hitchapps/sdk/package.json");
  return (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version;
}

/** The installed `@hitchapps/sdk`'s folder, found the same way as {@link sdkVersion}. */
export function sdkRoot(): string {
  return dirname(createRequire(import.meta.url).resolve("@hitchapps/sdk/package.json"));
}
