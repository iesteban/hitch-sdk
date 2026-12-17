// T8a of odd/tasks/developer-experience.md (S7): each template type-checks and builds against the packed
// SDK, as a new project would. The packed tarball is the only door: a deep import or a src/ path fails.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type PackedSdk, packSdk, sdkDir, tscPath } from "./packed";

let packed: PackedSdk;

beforeAll(() => {
  packed = packSdk();
});

afterAll(() => {
  packed?.remove();
});

/** What a template's own `npm install` would add beside the packed SDK's dependencies. */
const TEMPLATE_DEV_DEPENDENCIES = ["typescript", "miniflare"];

function stage(template: string): string {
  const project = join(packed.root, "projects", template);
  cpSync(join(sdkDir, "templates", template), project, {
    recursive: true,
    filter: (source) => !source.endsWith("/node_modules"),
  });
  for (const name of TEMPLATE_DEV_DEPENDENCIES) {
    const target = join(project, "node_modules", name);
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(realpathSync(join(sdkDir, "node_modules", name)), target, "dir");
  }
  return project;
}

/** The template's scripts, its type-check and its build, as a new project would run them. */
function checkTemplate(name: string): void {
  {
    const project = stage(name);
    const manifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };

    // The template's scripts, as the Design lists them.
    expect(manifest.scripts.dev).toBe("hitch dev");
    expect(manifest.scripts.build).toBe("hitch build");
    expect(manifest.scripts.deploy).toBe("hitch deploy");
    expect(manifest.scripts.typecheck ?? "").toContain("tsconfig.server.json");
    expect(manifest.scripts.typecheck ?? "").toContain("tsconfig.widget.json");
    expect(Object.keys(manifest.dependencies).sort()).toEqual(
      ["@hitchapps/sdk", "react", "react-dom"].sort(),
    );

    // The template's typecheck script: one `tsc -p` per tsconfig, with this checkout's compiler.
    const configs = [...(manifest.scripts.typecheck ?? "").matchAll(/tsc -p (\S+)/g)].map(
      (m) => m[1],
    );
    expect(configs.sort()).toEqual(["tsconfig.server.json", "tsconfig.widget.json"]);
    for (const config of configs) {
      const tsc = spawnSync(process.execPath, [tscPath, "-p", config as string], {
        cwd: project,
        encoding: "utf8",
      });
      expect(tsc.stdout + tsc.stderr, config).toBe("");
      expect(tsc.status, config).toBe(0);
    }

    // The installed hitch builds it.
    const bin = join(packed.packageDir, "dist/cli/hitch.js");
    const build = spawnSync(process.execPath, ["--no-experimental-strip-types", bin, "build"], {
      cwd: project,
      encoding: "utf8",
      timeout: 240_000,
    });
    expect(build.stderr).toBe("");
    expect(build.status).toBe(0);
    expect(build.stdout).toMatch(new RegExp(`^Built ${name} into `));
    expect(existsSync(join(project, ".hitch", "build"))).toBe(true);
  }
}

describe("the templates against the packed SDK (S7)", () => {
  it("the quiz template type-checks and builds against the packed SDK", () => {
    checkTemplate("quiz");
  });

  it("the game template type-checks and builds against the packed SDK", () => {
    checkTemplate("game");
  });

  it("the form template type-checks and builds against the packed SDK", () => {
    checkTemplate("form");
  });

  it.each(["quiz", "game", "form"])(
    "the %s template's tsconfigs keep server code away from DOM types and widgets away from the server's",
    (template) => {
      const server = JSON.parse(
        execFileSync(
          process.execPath,
          [
            tscPath,
            "-p",
            join(sdkDir, `templates/${template}/tsconfig.server.json`),
            "--showConfig",
          ],
          {
            encoding: "utf8",
          },
        ),
      ) as { compilerOptions: { lib: string[] }; files?: string[] };
      const widget = JSON.parse(
        execFileSync(
          process.execPath,
          [
            tscPath,
            "-p",
            join(sdkDir, `templates/${template}/tsconfig.widget.json`),
            "--showConfig",
          ],
          {
            encoding: "utf8",
          },
        ),
      ) as { compilerOptions: { lib: string[] }; files?: string[] };

      const lib = (c: { compilerOptions: { lib: string[] } }) =>
        c.compilerOptions.lib.map((l) => l.toLowerCase());
      expect(lib(server).some((l) => l.includes("dom"))).toBe(false);
      expect(lib(widget).some((l) => l.includes("dom"))).toBe(true);
      expect((server.files ?? []).every((f) => f.includes("/src/"))).toBe(true);
      expect((widget.files ?? []).every((f) => f.includes("/widgets/"))).toBe(true);
    },
  );
});
