// T2 and T3 of odd/tasks/developer-experience.md (S1, S2): the tarball `pnpm pack` makes, installed
// outside the workspace, is a working package of compiled JavaScript and declarations, with a bin.
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import ts from "typescript";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type PackedSdk, packSdk, sdkDir, tscPath } from "./packed";

// The entry points' module graph (src/x/y.ts → dist/x/y.js), their declaration graph (dist/x/y.d.ts,
// only for modules a public type reaches), the skills, the templates (T7g), the license, the README and package.json. core/types.ts holds
// types only, so it has a declaration and no JavaScript; context, transport and widget have JavaScript
// and no declaration. No src/, no tests, no virtual-assets declaration and no
// bin/hitch.mjs, the workspace launcher.
const PINNED_FILES = [
  "LICENSE",
  "README.md",
  // The CLI (T3): the published entry and every module bin.ts reaches. hitch.ts exports nothing, and
  // no other CLI module is an entry, so the entry's declaration is the only one.
  "dist/cli/api-client.js",
  "dist/cli/api-url.js",
  "dist/cli/bin.js",
  "dist/cli/build.js",
  "dist/cli/bundle.js",
  "dist/cli/connector.js",
  "dist/cli/credentials.js",
  "dist/cli/deploy.js",
  "dist/cli/dev-runtime.js",
  "dist/cli/dev.js",
  "dist/cli/errors.js",
  "dist/cli/git.js",
  "dist/cli/hitch-json.js",
  "dist/cli/hitch.d.ts",
  "dist/cli/hitch.js",
  "dist/cli/index.js",
  "dist/cli/init.js",
  "dist/cli/login.js",
  "dist/cli/logout.js",
  "dist/cli/printable.js",
  "dist/cli/prompt.js",
  "dist/cli/rollback.js",
  "dist/cli/scaffold.js",
  "dist/cli/sdk-version.js",
  "dist/cli/secret.js",
  "dist/cli/skills.js",
  "dist/cli/widgets.js",
  "dist/core/display-modes.js",
  "dist/core/types.d.ts",
  "dist/react/actions.d.ts",
  "dist/react/actions.js",
  "dist/react/index.d.ts",
  "dist/react/index.js",
  "dist/react/provider.d.ts",
  "dist/react/provider.js",
  "dist/react/state-hooks.d.ts",
  "dist/react/state-hooks.js",
  "dist/react/use-call-tool.d.ts",
  "dist/react/use-call-tool.js",
  "dist/server/context.js",
  "dist/server/contract-api.d.ts",
  "dist/server/contract-api.js",
  "dist/server/contract.d.ts",
  "dist/server/contract.js",
  "dist/server/dev-http.js",
  "dist/server/index.d.ts",
  "dist/server/index.js",
  "dist/server/log.d.ts",
  "dist/server/log.js",
  "dist/server/store.d.ts",
  "dist/server/store.js",
  "dist/server/tool.d.ts",
  "dist/server/tool.js",
  "dist/server/transport.js",
  "dist/server/widget.js",
  "dist/widget/client.d.ts",
  "dist/widget/client.js",
  "dist/widget/index.d.ts",
  "dist/widget/index.js",
  "dist/widget/safe-area.d.ts",
  "dist/widget/safe-area.js",
  "dist/widget/tool-call.d.ts",
  "dist/widget/tool-call.js",
  "package.json",
  "templates/form/AGENTS.md",
  "templates/form/README.md",
  "templates/form/_gitignore",
  "templates/form/hitch.json",
  "templates/form/package.json",
  "templates/form/src/index.ts",
  "templates/form/tsconfig.server.json",
  "templates/form/tsconfig.widget.json",
  "templates/form/widgets/form.tsx",
  "templates/game/AGENTS.md",
  "templates/game/README.md",
  "templates/game/_gitignore",
  "templates/game/hitch.json",
  "templates/game/package.json",
  "templates/game/src/index.ts",
  "templates/game/tsconfig.server.json",
  "templates/game/tsconfig.widget.json",
  "templates/game/widgets/game.tsx",
  "templates/quiz/AGENTS.md",
  "templates/quiz/README.md",
  "templates/quiz/_gitignore",
  "templates/quiz/hitch.json",
  "templates/quiz/package.json",
  "templates/quiz/src/index.ts",
  "templates/quiz/tsconfig.server.json",
  "templates/quiz/tsconfig.widget.json",
  "templates/quiz/widgets/quiz.tsx",
  "skills/.claude-plugin/plugin.json",
  "skills/hitch-app/SKILL.md",
  "skills/hitch-app/references/accessibility.md",
  "skills/hitch-ci/SKILL.md",
];

const ENTRY_POINTS: Record<string, string> = {
  "@hitchapps/sdk": "dist/widget/index.js",
  "@hitchapps/sdk/server": "dist/server/index.js",
  "@hitchapps/sdk/contract": "dist/server/contract.js",
  "@hitchapps/sdk/contract/api": "dist/server/contract-api.js",
  "@hitchapps/sdk/react": "dist/react/index.js",
  "@hitchapps/sdk/package.json": "package.json",
};

// /server imports virtual:hitch/assets, which only `hitch build` resolves, so it doesn't load in Node.
const LOADABLE_IN_NODE = [
  "@hitchapps/sdk",
  "@hitchapps/sdk/contract",
  "@hitchapps/sdk/contract/api",
  "@hitchapps/sdk/react",
];

// The same check as test/types/server-to-widget.test-d.ts, through the packed declarations only.
const CONSUMER = `import * as widget from "@hitchapps/sdk";
import * as contract from "@hitchapps/sdk/contract";
import * as contractApi from "@hitchapps/sdk/contract/api";
import { useCallTool, useDisplayMode, useSafeArea, useSendMessage, useToolResult } from "@hitchapps/sdk/react";
import { createApp, z } from "@hitchapps/sdk/server";

const app = createApp({ name: "lingo" });

const nextLesson = app.tool(
  "next_lesson",
  { description: "Opens the lesson card", input: z.object({ language: z.string() }) },
  ({ language }) => ({ text: \`Lesson in \${language}\`, data: { level: 1, language } }),
);

export const data: { level: number; language: string } | undefined = useToolResult<typeof nextLesson>();
// @ts-expect-error the inferred data has no such field, so it isn't any
export const missing = data?.missing;
// useCallTool carries the same handle across, and the widget calls the tool by its name: the input is
// the tool's input schema, and a misspelled name is a type error.
export const call = useCallTool<typeof nextLesson>("next_lesson");
// @ts-expect-error language is a string
void call.call({ language: 1 });
// @ts-expect-error "next_lessn" is not the handle's name
export const misspelled = useCallTool<typeof nextLesson>("next_lessn");
export const lessonData: { level: number; language: string } | undefined = call.data;
export const direct = (client: widget.Widget) =>
  client.callTool<typeof nextLesson>("next_lesson", { language: "es" });
// The host actions (T7e3): a display mode or a list, the host's answer, the safe area and the actions.
export const fullscreen = (client: widget.Widget) => client.requestDisplayMode(["fullscreen", "inline"]);
// @ts-expect-error "sideways" is not a display mode
export const sideways = (client: widget.Widget) => client.requestDisplayMode("sideways");
export const insets = (client: widget.Widget): widget.SafeArea => client.getSafeArea();
export const modes = (client: widget.Widget): ("inline" | "fullscreen" | "pip")[] =>
  client.getAvailableDisplayModes();
export const declared = (client: widget.Widget): boolean => client.supports("openLinks");
export const names: widget.WidgetActionName[] = ["sendMessage", "openLink"];
export const send = (client: widget.Widget) =>
  client.actions.sendMessage({ role: "user", content: [{ type: "text", text: "Next lesson" }] });
export const display = useDisplayMode();
export const mode: "inline" | "fullscreen" | "pip" = display.mode;
export const asked = display.request(["fullscreen", "inline"]);
export const area: widget.SafeArea = useSafeArea();
export const message = useSendMessage();
export const supported: boolean = message.supported;
export const entries = [widget, contract, contractApi];
`;

const LOADER = `import { fileURLToPath } from "node:url";
const resolved = {};
for (const specifier of ${JSON.stringify(Object.keys(ENTRY_POINTS))}) {
  resolved[specifier] = fileURLToPath(import.meta.resolve(specifier));
}
const loaded = {};
for (const specifier of ${JSON.stringify(LOADABLE_IN_NODE)}) {
  loaded[specifier] = Object.keys(await import(specifier)).length;
}
console.log(JSON.stringify({ resolved, loaded }));
`;

/** Every module specifier a JavaScript or declaration file imports, read by TypeScript's own
 * pre-processor: static, dynamic and type imports, re-exports, never a string that only looks like one. */
function specifiers(source: string): string[] {
  return ts.preProcessFile(source, true, true).importedFiles.map((file) => file.fileName);
}

let packed: PackedSdk;

beforeAll(() => {
  packed = packSdk();
});

afterAll(() => {
  packed?.remove();
});

const read = (file: string): string => readFileSync(join(packed.packageDir, file), "utf8");
const distFiles = (): string[] => packed.files.filter((file) => file.startsWith("dist/"));

/**
 * Runs `hitch` through a runner that may fetch and run the unrelated npm package `hitch`: a bare
 * `npx hitch`, `npx -y hitch`, `npm exec hitch`, `pnpm dlx hitch`… `npx --no-install hitch` and
 * `npx @hitchapps/sdk@next` don't match.
 */
const FETCHING_HITCH =
  /\b(?:npx|bunx|npm\s+(?:exec|x)|(?:pnpm|yarn)\s+dlx)\s+(?:(?!--no-install\b|--no\b)-\S+\s+)*hitch\b/;

describe("the packed @hitchapps/sdk (S1)", () => {
  it("the packed tarball holds exactly the pinned file list", () => {
    expect(packed.files).toEqual([...PINNED_FILES].sort());
  });

  it("every entry point resolves into dist/, and the root, /contract, /contract/api and /react load in Node from node_modules", () => {
    writeFileSync(join(packed.root, "load.mjs"), LOADER);
    const output = execFileSync(process.execPath, ["load.mjs"], {
      cwd: packed.root,
      encoding: "utf8",
    });
    const { resolved, loaded } = JSON.parse(output) as {
      resolved: Record<string, string>;
      loaded: Record<string, number>;
    };

    const expected = Object.fromEntries(
      Object.entries(ENTRY_POINTS).map(([specifier, file]) => [
        specifier,
        join(packed.packageDir, file),
      ]),
    );
    expect(resolved).toEqual(expected);
    for (const specifier of LOADABLE_IN_NODE) {
      expect(loaded[specifier], specifier).toBeGreaterThan(0);
    }
  });

  it.each([
    ["bundler", "preserve"],
    ["node16", "node16"],
  ])(
    "useToolResult<typeof tool>() accepts a /server tool handle against the packed declarations (%s, skipLibCheck false)",
    (moduleResolution, module) => {
      writeFileSync(join(packed.root, "package.json"), JSON.stringify({ type: "module" }));
      writeFileSync(join(packed.root, "consumer.ts"), CONSUMER);
      writeFileSync(
        join(packed.root, `tsconfig.${moduleResolution}.json`),
        JSON.stringify({
          compilerOptions: {
            target: "ES2023",
            module,
            moduleResolution,
            lib: ["ES2023", "DOM", "DOM.Iterable"],
            // The MCP SDK's declarations name Buffer, so a consumer that checks them needs Node's types.
            types: ["node"],
            strict: true,
            skipLibCheck: false,
            noEmit: true,
          },
          files: ["consumer.ts"],
        }),
      );

      const result = (() => {
        try {
          execFileSync(process.execPath, [tscPath, "-p", `tsconfig.${moduleResolution}.json`], {
            cwd: packed.root,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          });
          return "";
        } catch (error) {
          return String((error as { stdout?: unknown }).stdout ?? error);
        }
      })();
      expect(result).toBe("");
    },
  );

  // The consumer check above installs Node's types for the MCP SDK's declarations, so it can't see
  // Node types leaking into the SDK's own: this pins that the SDK's declarations need none.
  it("no packed declaration needs Node's types", () => {
    for (const file of distFiles().filter((name) => name.endsWith(".d.ts"))) {
      expect(read(file), file).not.toMatch(/\b(Buffer|NodeJS\.|process\.)/);
    }
  });

  it("no packed declaration names virtual:hitch/assets or holds a reference path", () => {
    const declarations = distFiles().filter((file) => file.endsWith(".d.ts"));
    expect(declarations.length).toBeGreaterThan(0);
    for (const file of declarations) {
      const source = read(file);
      // No declaration imports or declares the module. /contract's ASSET_MAP_MODULE constant holds
      // its name as a string value, which a consumer's type-check never resolves.
      expect(specifiers(source), file).not.toContain("virtual:hitch/assets");
      expect(source, file).not.toMatch(/declare\s+module\s+["']virtual:hitch\/assets["']/);
      expect(source, file).not.toMatch(/\/\/\/\s*<reference\s+path/);
    }
  });

  it("dist/react imports App from dist/widget and holds no copy of it", () => {
    const reactFiles = distFiles().filter((file) => file.startsWith("dist/react/"));
    expect(reactFiles).toEqual([
      "dist/react/actions.d.ts",
      "dist/react/actions.js",
      "dist/react/index.d.ts",
      "dist/react/index.js",
      "dist/react/provider.d.ts",
      "dist/react/provider.js",
      "dist/react/state-hooks.d.ts",
      "dist/react/state-hooks.js",
      "dist/react/use-call-tool.d.ts",
      "dist/react/use-call-tool.js",
    ]);
    // Every module under dist/react: the provider imports the client, none holds a copy of it.
    const modules = reactFiles.filter((file) => file.endsWith(".js")).map((file) => read(file));
    expect(modules.flatMap((source) => specifiers(source))).toContain("../widget/index.js");
    for (const source of modules) {
      expect(source).not.toMatch(/function\s+createWidget\b/);
    }
  });

  it("no packed widget or react declaration names a parameter with a leading underscore", () => {
    const declarations = distFiles().filter(
      (file) => /^dist\/(widget|react)\//.test(file) && file.endsWith(".d.ts"),
    );
    expect(declarations.length).toBeGreaterThan(0);
    const underscored: string[] = [];
    for (const file of declarations) {
      const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node): void => {
        if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.name.text.startsWith("_")) {
          underscored.push(`${file}: ${node.name.text}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(underscored).toEqual([]);
  });

  it("every relative specifier in dist/ ends in .js, and every Node builtin is imported as node:*", () => {
    const builtins = new Set(builtinModules);
    for (const file of distFiles()) {
      for (const specifier of specifiers(read(file))) {
        if (specifier.startsWith(".")) {
          expect(specifier, `${file}: ${specifier}`).toMatch(/\.js$/);
        }
        expect(builtins.has(specifier), `${file}: ${specifier}`).toBe(false);
      }
    }
  });

  it("dist/ imports only the package's dependencies and peers (and the CLI Node builtins), and ext-apps only through its public entry points", () => {
    const manifest = JSON.parse(readFileSync(join(sdkDir, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      peerDependencies: Record<string, string>;
    };
    const allowed = new Set([
      ...Object.keys(manifest.dependencies),
      ...Object.keys(manifest.peerDependencies),
      "virtual:hitch/assets",
    ]);
    const packageName = (specifier: string): string =>
      specifier.startsWith("virtual:")
        ? specifier
        : specifier
            .split("/")
            .slice(0, specifier.startsWith("@") ? 2 : 1)
            .join("/");
    for (const file of distFiles()) {
      for (const specifier of specifiers(read(file))) {
        if (specifier.startsWith(".")) continue;
        // Only the CLI runs in Node; the test above pins that each builtin is spelled node:*.
        if (file.startsWith("dist/cli/") && specifier.startsWith("node:")) continue;
        expect(allowed.has(packageName(specifier)), `${file}: ${specifier}`).toBe(true);
        if (packageName(specifier) === "@modelcontextprotocol/ext-apps") {
          expect(
            [
              "@modelcontextprotocol/ext-apps",
              "@modelcontextprotocol/ext-apps/react",
              "@modelcontextprotocol/ext-apps/server",
            ],
            `${file}: ${specifier}`,
          ).toContain(specifier);
        }
      }
    }
  });
});

// T3 (S2): the bin the packed package.json names, run the way npm's bin link runs it.
describe("the installed hitch (S2)", () => {
  const manifest = (): { version: string; bin?: Record<string, string>; engines?: unknown } =>
    JSON.parse(read("package.json"));
  const binPath = (): string => {
    const bin = manifest().bin?.hitch;
    expect(bin, "the packed package.json names bin.hitch").toBeTypeOf("string");
    return join(packed.packageDir, bin as string);
  };

  /** Runs the installed bin with Node's type stripping off, so it can only run compiled JavaScript. */
  function hitch(args: string[], options: { cwd: string; preload?: string }) {
    const result = spawnSync(
      process.execPath,
      [
        "--no-experimental-strip-types",
        ...(options.preload === undefined ? [] : ["--import", options.preload]),
        binPath(),
        ...args,
      ],
      { cwd: options.cwd, encoding: "utf8", timeout: 120_000 },
    );
    return { code: result.status, out: result.stdout, err: result.stderr };
  }

  it("the packed bin is dist/cli/hitch.js, a Node script, and the package requires Node 24 or later", () => {
    expect(binPath()).toBe(join(packed.packageDir, "dist/cli/hitch.js"));
    expect(read("dist/cli/hitch.js").split("\n")[0]).toBe("#!/usr/bin/env node");
    expect(manifest().engines).toEqual({ node: ">=24" });
  });

  it("the installed hitch --version prints the installed package's version and exits 0", () => {
    const r = hitch(["--version"], { cwd: packed.root });

    expect(r.err).toBe("");
    expect(r.out).toBe(`${manifest().version}\n`);
    expect(r.code).toBe(0);
  });

  it("node_modules/.bin/hitch, the link npm makes, runs the bin through its shebang", () => {
    const link = join(packed.root, "node_modules", ".bin", "hitch");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(binPath(), link);
    // The shebang's env finds this test's Node 24 first; NODE_OPTIONS turns type stripping off.
    const r = spawnSync(link, ["--version"], {
      cwd: packed.root,
      encoding: "utf8",
      timeout: 120_000,
      env: {
        ...process.env,
        PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
        NODE_OPTIONS: "--no-experimental-strip-types",
      },
    });

    expect(r.stderr).toBe("");
    expect(r.stdout).toBe(`${manifest().version}\n`);
    expect(r.status).toBe(0);
  });

  it("the installed hitch builds the hello-app fixture, which imports /server", () => {
    // Beside the scratch node_modules, so the app resolves @hitchapps/sdk to the packed copy only.
    const app = join(packed.root, "hello-app");
    const out = join(packed.root, "hello-app-out");
    cpSync(join(sdkDir, "test/fixtures/hello-app"), app, { recursive: true });
    const appManifest = JSON.parse(readFileSync(join(app, "package.json"), "utf8")) as object;
    writeFileSync(
      join(app, "package.json"),
      JSON.stringify({ ...appManifest, dependencies: { "@hitchapps/sdk": manifest().version } }),
    );

    const r = hitch(["build", "--out-dir", out], { cwd: app });

    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(existsSync(join(out, "worker.mjs"))).toBe(true);
    const worker = readFileSync(join(out, "worker.mjs"), "utf8");
    expect(worker).toContain("WIDGET_MARKER_GREETING");
    expect(worker).toContain("WIDGET_MARKER_CARD");
    expect(worker).not.toContain("virtual:hitch/assets");
  });

  it("on a Node older than 24 the installed hitch prints the Node 24 message and exits 1", () => {
    // The seam: a preload that makes this Node report an old version, as in src/cli/bin.test.ts.
    const preload = join(packed.root, "old-node.mjs");
    writeFileSync(
      preload,
      `Object.defineProperty(process.versions, "node", { value: "20.18.0" });
Object.defineProperty(process, "version", { value: "v20.18.0" });
`,
    );

    const r = hitch(["--version"], { cwd: packed.root, preload });

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toBe(
      "hitch needs Node 24 or later, but this is Node 20.18.0. Install a newer Node and try again.\n",
    );
  });
});

// T7a (S6, L35): the installed hitch dev finds Miniflare the way an installed package does, by
// resolving "miniflare" from the SDK's own location; the scratch node_modules has none unless a test
// plants a stub. Detection runs before the build and before anything starts.
describe("the installed hitch dev detects miniflare (S6)", () => {
  const stub = (): string => join(packed.root, "node_modules", "miniflare");
  const app = (): string => join(packed.root, "dev-app");

  // pnpm sets NODE_PATH to its hoisted store, where require.resolve (not import) would find the
  // workspace's miniflare; a developer's shell has no such path.
  const { NODE_PATH: _hoisted, ...env } = process.env;

  /** `hitch dev` with the packed bin, in a copy of the hello-app that resolves the packed SDK. */
  function hitchDev() {
    if (!existsSync(app())) {
      cpSync(join(sdkDir, "test/fixtures/hello-app"), app(), { recursive: true });
      const appManifest = JSON.parse(readFileSync(join(app(), "package.json"), "utf8")) as object;
      writeFileSync(
        join(app(), "package.json"),
        JSON.stringify({ ...appManifest, dependencies: { "@hitchapps/sdk": "*" } }),
      );
    }
    const bin = JSON.parse(read("package.json")).bin.hitch as string;
    const result = spawnSync(
      process.execPath,
      ["--no-experimental-strip-types", join(packed.packageDir, bin), "dev"],
      { cwd: app(), encoding: "utf8", timeout: 120_000, env },
    );
    return { code: result.status, out: result.stdout, err: result.stderr };
  }

  const plant = (version: string): void => {
    mkdirSync(stub(), { recursive: true });
    writeFileSync(
      join(stub(), "package.json"),
      JSON.stringify({ name: "miniflare", version, main: "index.js" }),
    );
  };
  afterEach(() => rmSync(stub(), { recursive: true, force: true }));

  const install = (version: string) =>
    `Install it with "npm install --save-dev miniflare@${version}", then run "hitch dev" again.`;

  it("with no miniflare installed it prints the pinned install command, exits 1 and builds nothing", async () => {
    const { MINIFLARE_VERSION } = await import("../../src/cli/dev-runtime");
    const r = hitchDev();

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toBe(`hitch dev needs the "miniflare" package. ${install(MINIFLARE_VERSION)}\n`);
    expect(existsSync(join(app(), ".hitch"))).toBe(false);
  });

  it.each([["5.20260101.0"], ["4.20250101.0"]])(
    "with miniflare %s installed it says it is outdated, exits 1 and builds nothing",
    async (installed) => {
      const { MINIFLARE_VERSION } = await import("../../src/cli/dev-runtime");
      plant(installed);
      const r = hitchDev();

      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toBe(
        `miniflare ${installed} is installed, but hitch dev needs ${MINIFLARE_VERSION}. ${install(MINIFLARE_VERSION)}\n`,
      );
      expect(existsSync(join(app(), ".hitch"))).toBe(false);
    },
  );
});

describe("the installed hitch init (S7, T7g)", () => {
  let work: string;

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), "hitch-init-packed-"));
  });

  afterAll(() => {
    if (work !== undefined) {
      rmSync(work, { recursive: true, force: true });
    }
  });

  /** Runs the installed `hitch init` without a TTY and with Node's type stripping off: compiled JavaScript only. */
  function init(args: string[], cwd: string, root = packed.packageDir) {
    const result = spawnSync(
      process.execPath,
      ["--no-experimental-strip-types", join(root, "dist/cli/hitch.js"), "init", ...args],
      { cwd, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] },
    );
    return { code: result.status, out: result.stdout, err: result.stderr };
  }

  it("the tarball holds the templates, their _gitignore and the skills, and no source", () => {
    const files = packed.files;
    expect(files).toContain("templates/quiz/hitch.json");
    // npm leaves .gitignore out of a package, so the template stores _gitignore (D-A1).
    expect(files).toContain("templates/quiz/_gitignore");
    expect(files).toContain("skills/hitch-app/SKILL.md");
    expect(files).toContain("dist/cli/init.js");
    expect(files).toContain("dist/cli/scaffold.js");
    expect(files.some((f) => f.startsWith("src/"))).toBe(false);
    expect(files.some((f) => /^templates\/[^/]+\/test\//.test(f))).toBe(false);
    expect(files.some((f) => f.includes("node_modules"))).toBe(false);
    // The tarball no longer holds the old layout: templates and skills are top-level folders, not under dist/.
    expect(files.some((f) => f.startsWith("dist/templates/") || f.startsWith("dist/skills/"))).toBe(
      false,
    );
  });

  it("the manifest's bin is exactly hitch", () => {
    const source = JSON.parse(readFileSync(join(sdkDir, "package.json"), "utf8")) as {
      publishConfig: { bin: Record<string, string> };
    };
    const packedManifest = JSON.parse(read("package.json")) as { bin: Record<string, string> };

    // One key: npx runs `@hitchapps/sdk@next init` only through a single bin.
    expect(Object.keys(packedManifest.bin)).toEqual(["hitch"]);
    expect(packedManifest.bin).toEqual({ hitch: source.publishConfig.bin.hitch });
  });

  it("packs no template's node_modules", () => {
    // npm's pack would include a template's installed dependencies without the `!templates/**/node_modules` entry.
    expect(packed.files.filter((f) => /^templates\/.*node_modules\//.test(f))).toEqual([]);
  });

  it("the installed hitch init creates a project whose .gitignore lists .dev.vars*, .env*, .hitch/ and node_modules/", () => {
    const cwd = mkdtempSync(join(work, "run-"));

    const r = init(["my-quiz", "--template", "quiz"], cwd);

    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("my-quiz");
    const project = join(cwd, "my-quiz");
    const ignored = readFileSync(join(project, ".gitignore"), "utf8").split("\n");
    for (const line of [".dev.vars*", ".env*", ".hitch/", "node_modules/"]) {
      expect(ignored, line).toContain(line);
    }
    expect(existsSync(join(project, "_gitignore"))).toBe(false);

    // The SDK is pinned to the version of the installed package.
    const sdkVersion = (JSON.parse(read("package.json")) as { version: string }).version;
    const manifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8")) as {
      name: string;
      dependencies: Record<string, string>;
    };
    expect(manifest.name).toBe("my-quiz");
    expect(manifest.dependencies["@hitchapps/sdk"]).toBe(sdkVersion);
    expect(readFileSync(join(project, "hitch.json"), "utf8")).toContain('"my-quiz"');
    expect(existsSync(join(project, ".agents/skills/hitch-app/SKILL.md"))).toBe(true);
    expect(existsSync(join(project, ".claude/skills/hitch-app/SKILL.md"))).toBe(true);
    expect(existsSync(join(project, ".claude/skills/.claude-plugin"))).toBe(false);
    // hitch init installs nothing and runs no scripts (A3).
    expect(existsSync(join(project, "node_modules"))).toBe(false);
  });

  it("the installed hitch init creates a game project from the packed game template", () => {
    const cwd = mkdtempSync(join(work, "run-"));

    const r = init(["my-game", "--template", "game"], cwd);

    expect(packed.files).toContain("templates/game/hitch.json");
    expect(packed.files).toContain("templates/game/_gitignore");
    expect(packed.files).toContain("templates/game/widgets/game.tsx");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const project = join(cwd, "my-game");
    expect(readFileSync(join(project, "hitch.json"), "utf8")).toContain('"my-game"');
    expect(readFileSync(join(project, "src/index.ts"), "utf8")).toMatch(
      /createApp\(\{\s*name:\s*"my-game"/,
    );
    expect(readFileSync(join(project, ".gitignore"), "utf8").split("\n")).toContain(".dev.vars*");
    expect(existsSync(join(project, "_gitignore"))).toBe(false);
    expect(existsSync(join(project, "node_modules"))).toBe(false);
  });

  it("the installed hitch init creates a form project from the packed form template", () => {
    const cwd = mkdtempSync(join(work, "run-"));

    const r = init(["my-form", "--template", "form"], cwd);

    expect(packed.files).toContain("templates/form/hitch.json");
    expect(packed.files).toContain("templates/form/_gitignore");
    expect(packed.files).toContain("templates/form/widgets/form.tsx");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const project = join(cwd, "my-form");
    expect(readFileSync(join(project, "hitch.json"), "utf8")).toContain('"my-form"');
    expect(readFileSync(join(project, "src/index.ts"), "utf8")).toMatch(
      /createApp\(\{\s*name:\s*"my-form"/,
    );
    expect(readFileSync(join(project, ".gitignore"), "utf8").split("\n")).toContain(".dev.vars*");
    expect(existsSync(join(project, "_gitignore"))).toBe(false);
    expect(existsSync(join(project, "node_modules"))).toBe(false);
  });

  const NPX_FORM = "npx @hitchapps/sdk@next init <folder> --template quiz";

  it.each([
    [
      "a folder that isn't empty",
      (cwd: string) => {
        mkdirSync(join(cwd, "taken"));
        writeFileSync(join(cwd, "taken", "a.txt"), "x");
        return ["taken", "--template", "quiz"];
      },
      /isn't empty/,
    ],
    [
      "a regular file at the target",
      (cwd: string) => {
        writeFileSync(join(cwd, "taken"), "x");
        return ["taken", "--template", "quiz"];
      },
      /is a file, not a folder/,
    ],
    [
      "a name the app name rule refuses",
      () => ["My_App", "--template", "quiz"],
      /The folder name "My_App" becomes the app name, and .*Choose a folder name like my-quiz\./,
    ],
    [
      "a reserved name",
      () => ["auth", "--template", "quiz"],
      /The folder name "auth" becomes the app name, and .*reserved.*Choose a folder name like my-quiz\./,
    ],
    [
      "a name the app name rule refuses, for the game template",
      () => ["My_App", "--template", "game"],
      /The folder name "My_App" becomes the app name, and .*Choose a folder name like my-game\./,
    ],
    [
      "a name the app name rule refuses, for the form template",
      () => ["My_App", "--template", "form"],
      /The folder name "My_App" becomes the app name, and .*Choose a folder name like my-form\./,
    ],
    ["an unknown template", () => ["fine", "--template", "nope"], /nope/],
  ])(
    "refuses %s with exit 1, a message on stderr and nothing on stdout",
    (_label, args, message) => {
      const cwd = mkdtempSync(join(work, "run-"));

      const r = init(args(cwd), cwd);

      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toMatch(message);
      expect(readdirSync(cwd).filter((f) => f !== "taken")).toEqual([]);
    },
  );

  it.each([
    ["no folder and no template", [], /Missing the folder and the template\./],
    ["no template", ["my-quiz"], /Missing the template\./],
    ["no folder", ["--template", "quiz"], /Missing the folder\./],
  ])(
    "with %s and without a TTY, it is a usage error that names what is missing and shows the npx form",
    (_label, args, missing) => {
      const cwd = mkdtempSync(join(work, "run-"));

      const r = init(args, cwd);

      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toMatch(missing);
      expect(r.err).toContain(NPX_FORM);
      expect(readdirSync(cwd)).toEqual([]);
    },
  );

  it.each(["--help", "-h"])("init %s prints the usage on stdout and exits 0", (flag) => {
    const cwd = mkdtempSync(join(work, "run-"));

    const r = init([flag], cwd);

    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain("Usage");
    expect(r.out).toContain(NPX_FORM);
    expect(r.out).toContain("quiz");
    expect(r.out).toMatch(/\bform\b/);
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("prints the next steps from the app folder: cd (quoted when it has spaces), install, dev, and npx --no-install hitch login before deploy, never a bare npx hitch", () => {
    const cwd = mkdtempSync(join(work, "run-"));
    mkdirSync(join(cwd, "my projects"));

    const plain = init(["my-quiz", "--template", "quiz"], cwd);
    const spaced = init(["my projects/spaced-quiz", "--template", "quiz"], cwd);

    expect(plain.code).toBe(0);
    expect(plain.out).toMatch(/^\s+cd my-quiz$/m);
    expect(plain.out).toMatch(/^\s+npm install$/m);
    expect(plain.out).toContain("npm run dev");
    // A bare `npx hitch` fetches the unrelated npm package `hitch` when the local bin is missing, so the
    // step is `npx --no-install hitch login`.
    expect(plain.out).toContain("npx --no-install hitch login");
    // "app folder", the README's term for the folder with hitch.json.
    expect(plain.out).toContain("from the app folder");
    const columns = plain.out
      .split("\n")
      .filter((line) => /^\s+(npm|npx) .*\s#\s/.test(line))
      .map((line) => line.indexOf("#"));
    expect(columns.length).toBeGreaterThan(1);
    expect(new Set(columns).size, "the next steps' comments line up").toBe(1);
    expect(plain.out.indexOf("npx --no-install hitch login")).toBeLessThan(
      plain.out.indexOf("npm run deploy"),
    );
    expect(plain.out).not.toMatch(FETCHING_HITCH);
    expect(plain.out).not.toMatch(/npx hitch/);
    expect(spaced.out).not.toMatch(FETCHING_HITCH);
    expect(spaced.code).toBe(0);
    expect(spaced.out).toMatch(/^\s+cd "my projects\/spaced-quiz"$/m);
  });

  it("creating in the current folder prints no cd step", () => {
    const cwd = mkdtempSync(join(work, "run-"));
    const here = join(cwd, "here-quiz");
    mkdirSync(here);

    const r = init([".", "--template", "quiz"], here);

    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/^\s*cd /m);
    expect(r.out).toContain("npm install");
    expect(r.out).toContain("npx --no-install hitch login");
    expect(r.out).not.toMatch(FETCHING_HITCH);
    expect(existsSync(join(here, "hitch.json"))).toBe(true);
  });

  it("pins the SDK to the version of the package it runs from: change the installed version and the pin follows", () => {
    const cwd = mkdtempSync(join(work, "run-"));
    // Under the consumer folder, so the copy resolves the SDK's dependencies from packed.root/node_modules.
    const copy = join(packed.root, "other-version", "sdk");
    cpSync(packed.packageDir, copy, { recursive: true });
    const manifestFile = join(copy, "package.json");
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as Record<string, unknown>;
    writeFileSync(manifestFile, JSON.stringify({ ...manifest, version: "7.7.7-test.1" }));

    const r = init(["my-quiz", "--template", "quiz"], cwd, copy);

    expect(r.code).toBe(0);
    const created = JSON.parse(readFileSync(join(cwd, "my-quiz", "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(created.dependencies["@hitchapps/sdk"]).toBe("7.7.7-test.1");
  });

  it("an unexpected error is hitch init failed: on stderr and exit 1, with no stack", () => {
    const cwd = mkdtempSync(join(work, "run-"));
    // A parent that is a file: mkdir fails with ENOTDIR whoever runs this.
    writeFileSync(join(cwd, "afile"), "x");

    const r = init(["afile/my-quiz", "--template", "quiz"], cwd);

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err.startsWith("hitch init failed: ")).toBe(true);
    // ENOTDIR's message is one line, so the whole message is one line (T7g: the CLI never cuts a message).
    expect(r.err.trimEnd().split("\n")).toHaveLength(1);
    expect(r.err).not.toMatch(/\n\s+at /);
    expect(r.err).toMatch(/ENOTDIR|not a directory/i);
  });
});
