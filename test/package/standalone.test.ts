// The public repository is packages/sdk alone (developer-experience S4): every tsconfig, Vitest config
// and package script must work without the monorepo around it. These tests read only files inside
// the package, so they run the same in the monorepo and in the public repository.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, matchesGlob, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const sdkDir = fileURLToPath(new URL("../..", import.meta.url));

/** Whether `target`, resolved from `fromDir`, lies outside the package. */
function leaves(fromDir: string, target: string): boolean {
  const path = relative(sdkDir, resolve(fromDir, target));
  return path === ".." || path.startsWith("../") || isAbsolute(path);
}

/** A path-like string reaches outside when it is absolute or climbs with a `..` segment. */
function pathLike(value: string): boolean {
  return value.startsWith("/") || /(^|\/)\.\.(\/|$)/.test(value);
}

/** Every string value in a JSON document, at any depth. */
function jsonStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(jsonStrings);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(jsonStrings);
  return [];
}

/** Every string literal ('…', "…" or `…` without interpolation) in a TypeScript source. */
function stringLiterals(source: string): string[] {
  return [...source.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g)].map((match) => match[2] ?? "");
}

/** The configuration files at the package root that the standalone repository runs. */
function configFiles(): { tsconfigs: string[]; scripts: string[] } {
  const names = readdirSync(sdkDir);
  return {
    tsconfigs: names.filter((name) => /^tsconfig(\..+)?\.json$/.test(name)),
    scripts: names.filter((name) => /^(vitest|tsdown)(\..+)?\.config\.ts$/.test(name)),
  };
}

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  packageManager?: string;
}

const packageJson = JSON.parse(readFileSync(join(sdkDir, "package.json"), "utf8")) as PackageJson;

/** Every package the manifest declares, of any kind. */
const declared = new Set(
  [
    packageJson.dependencies,
    packageJson.devDependencies,
    packageJson.peerDependencies,
    packageJson.optionalDependencies,
  ].flatMap((group) => Object.keys(group ?? {})),
);

/** The package a bare specifier names: `@scope/name/sub` gives `@scope/name`, `name/sub` gives `name`. */
function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return (specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)).join("/");
}

/**
 * The command word of each step of a script: `a && b; c | d` gives a, b, c, d. Quoted text is an
 * argument, so a `;` inside `node -e "…"` starts no step, and `FOO=1 vitest` runs `vitest`.
 * `pnpm exec <tool>` runs `<tool>`, and `pnpm dlx` is reported as itself: it fetches a tool the
 * package doesn't declare.
 */
function commands(script: string): string[] {
  return script
    .replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, '""')
    .split(/&&|\|\||;|\|/)
    .map((step) => {
      const words = step
        .trim()
        .split(/\s+/)
        .filter((word) => word !== "");
      const start = words.findIndex((word) => !/^[A-Za-z_]\w*=/.test(word));
      const [command = "", subcommand, ...rest] = start === -1 ? [] : words.slice(start);
      if (command !== "pnpm") return command;
      if (subcommand === "dlx") return "pnpm dlx";
      if (subcommand === "exec") return rest.find((word) => !word.startsWith("-")) ?? "";
      return command;
    })
    .filter((word) => word !== "");
}

/** The executables each devDependency installs, read from its package.json `bin`. */
function devDependencyBins(): Set<string> {
  const bins = new Set<string>();
  for (const name of Object.keys(packageJson.devDependencies ?? {})) {
    const manifest = join(sdkDir, "node_modules", name, "package.json");
    expect(existsSync(manifest), `${name} is not installed`).toBe(true);
    const { bin } = JSON.parse(readFileSync(manifest, "utf8")) as {
      bin?: string | Record<string, string>;
    };
    if (typeof bin === "string") bins.add(name.replace(/^@[^/]+\//, ""));
    else for (const key of Object.keys(bin ?? {})) bins.add(key);
  }
  return bins;
}

// Commands every machine that runs the scripts already has.
const SYSTEM_COMMANDS = new Set(["node", "pnpm", "cd", "rm", "cp", "mkdir", "echo"]);

describe("packages/sdk as a standalone repository", () => {
  it("no tsconfig, Vitest config or script in packages/sdk reaches outside the package", () => {
    const { tsconfigs, scripts } = configFiles();
    const outside: string[] = [];

    for (const name of tsconfigs) {
      const config: unknown = JSON.parse(readFileSync(join(sdkDir, name), "utf8"));
      for (const value of jsonStrings(config)) {
        if (pathLike(value) && leaves(sdkDir, value)) outside.push(`${name}: ${value}`);
      }
    }
    for (const name of scripts) {
      for (const value of stringLiterals(readFileSync(join(sdkDir, name), "utf8"))) {
        if (pathLike(value) && leaves(dirname(join(sdkDir, name)), value)) {
          outside.push(`${name}: ${value}`);
        }
      }
    }
    for (const [script, line] of Object.entries(packageJson.scripts ?? {})) {
      for (const word of line.split(/\s+/)) {
        const value = word.replace(/^["']|["']$/g, "");
        if (pathLike(value) && leaves(sdkDir, value)) outside.push(`scripts.${script}: ${value}`);
      }
      if (/\bpnpm\b.*\s(-w|--workspace-root|--filter|-F|-r|--recursive)(\s|$)/.test(line)) {
        outside.push(`scripts.${script}: a workspace flag`);
      }
    }

    expect(outside).toEqual([]);
    expect(tsconfigs).toContain("tsconfig.base.json");
  });

  it("every command a package script runs comes from a devDependency, and packageManager pins pnpm", () => {
    const bins = devDependencyBins();
    const missing = Object.entries(packageJson.scripts ?? {}).flatMap(([script, line]) =>
      commands(line)
        .filter((word) => !SYSTEM_COMMANDS.has(word) && !bins.has(word))
        .map((word) => `scripts.${script}: ${word}`),
    );

    expect(missing).toEqual([]);
    expect(packageJson.scripts?.test).toBe("vitest run");
    expect(packageJson.scripts?.typecheck).toBeDefined();
    expect(packageJson.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
  });

  it("every tsconfig types entry and every package a config imports is a declared dependency", () => {
    const { tsconfigs, scripts } = configFiles();
    const undeclared: string[] = [];

    for (const name of tsconfigs) {
      const config = JSON.parse(readFileSync(join(sdkDir, name), "utf8")) as {
        compilerOptions?: { types?: string[] };
      };
      for (const entry of config.compilerOptions?.types ?? []) {
        const owner = packageName(entry);
        if (!declared.has(owner) && !declared.has(`@types/${owner}`)) {
          undeclared.push(`${name}: types ${entry}`);
        }
      }
    }
    for (const name of scripts) {
      const source = readFileSync(join(sdkDir, name), "utf8");
      for (const match of source.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g)) {
        const specifier = match[1] ?? "";
        // Relative paths are the first test's; node:, cloudflare: and virtual: are no packages.
        if (specifier.startsWith(".") || specifier.includes(":")) continue;
        if (!declared.has(packageName(specifier))) undeclared.push(`${name}: ${specifier}`);
      }
    }

    expect(undeclared).toEqual([]);
  });

  it("every other tsconfig in packages/sdk extends ./tsconfig.base.json", () => {
    const loose = configFiles()
      .tsconfigs.filter((name) => name !== "tsconfig.base.json")
      .filter((name) => {
        const config = JSON.parse(readFileSync(join(sdkDir, name), "utf8")) as {
          extends?: unknown;
        };
        return config.extends !== "./tsconfig.base.json";
      });
    expect(loose).toEqual([]);
  });

  it("vitest.config.ts runs every vitest.*.config.ts in the package as a project", async () => {
    const { default: config } = (await import(
      pathToFileURL(join(sdkDir, "vitest.config.ts")).href
    )) as {
      default: { test?: { projects?: unknown[] } };
    };
    const globs = (config.test?.projects ?? []).filter(
      (project): project is string => typeof project === "string",
    );
    const projects = configFiles().scripts.filter((name) => /^vitest\..+\.config\.ts$/.test(name));
    const matched = (name: string) => globs.some((glob) => matchesGlob(name, glob));

    expect(projects.length).toBeGreaterThan(0);
    expect(projects.filter((name) => !matched(name))).toEqual([]);
    expect(matched("vitest.config.ts")).toBe(false);
  });
});
