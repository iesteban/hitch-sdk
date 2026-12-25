// T2 and T4b of odd/tasks/developer-experience.md (S3): the guards that replace `"private": true`, the
// public metadata, and one version across the package and its skills.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { sdkDir } from "./packed";

interface Manifest {
  version: string;
  description?: string;
  keywords?: string[];
  private?: boolean;
  license?: string;
  repository?: unknown;
  homepage?: string;
  bugs?: unknown;
  exports: Record<string, unknown>;
  publishConfig?: { exports?: Record<string, unknown> };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

const manifest = JSON.parse(readFileSync(join(sdkDir, "package.json"), "utf8")) as Manifest;

/** The public repository H1 created (L13); trusted publishing needs `repository` to name it exactly. */
const PUBLIC_REPO = "https://github.com/iesteban/hitch-sdk";

/** A skill is a direct subfolder of skills/ that holds a SKILL.md (## Design, S5). */
function skillNames(): string[] {
  return readdirSync(join(sdkDir, "skills"), { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(sdkDir, "skills", entry.name, "SKILL.md")),
    )
    .map((entry) => entry.name);
}

/** The `metadata` map of a SKILL.md's YAML frontmatter: two-space-indented `key: value` lines. */
function skillMetadata(markdown: string): Record<string, string> {
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(markdown)?.[1] ?? "";
  const block = /^metadata:\n((?: {2}.*\n?)*)/m.exec(frontmatter)?.[1] ?? "";
  return Object.fromEntries(
    [...block.matchAll(/^ {2}([\w.-]+):\s*"?([^"\n]*)"?\s*$/gm)].map((match) => [
      match[1],
      match[2],
    ]),
  );
}

describe("@hitchapps/sdk's package.json (S3)", () => {
  it("publishConfig.exports has every key of exports", () => {
    expect(manifest.private).toBeUndefined();
    expect(Object.keys(manifest.publishConfig?.exports ?? {}).sort()).toEqual(
      Object.keys(manifest.exports).sort(),
    );
  });

  it("names the MIT license and the public repository", () => {
    expect(manifest.license).toBe("MIT");
    expect(manifest.repository).toEqual({ type: "git", url: `git+${PUBLIC_REPO}.git` });
    expect(manifest.homepage).toBe(`${PUBLIC_REPO}#readme`);
    expect(manifest.bugs).toBe(`${PUBLIC_REPO}/issues`);
  });

  it("every skill's metadata.hitch-sdk-version equals the package version", () => {
    const skills = skillNames();
    expect(skills).toEqual(expect.arrayContaining(["hitch-app", "hitch-ci"]));
    for (const name of skills) {
      const markdown = readFileSync(join(sdkDir, "skills", name, "SKILL.md"), "utf8");
      expect(skillMetadata(markdown)["hitch-sdk-version"], name).toBe(manifest.version);
    }
  });

  it("reads metadata.hitch-sdk-version from the frontmatter only", () => {
    const skill = (front: string) =>
      `---\nname: x\n${front}---\n\nmetadata:\n  hitch-sdk-version: "9.9.9"\n`;
    expect(skillMetadata(skill('metadata:\n  hitch-sdk-version: "1.2.3-alpha.0"\n'))).toEqual({
      "hitch-sdk-version": "1.2.3-alpha.0",
    });
    expect(skillMetadata(skill("metadata:\n  hitch-sdk-version: 1.2.3\n  other: x\n"))).toEqual({
      "hitch-sdk-version": "1.2.3",
      other: "x",
    });
    expect(skillMetadata(skill(""))).toEqual({});
  });

  it("a plain npm publish from the source folder fails", () => {
    // A registry nobody listens on: the publish never leaves this machine, whatever happens.
    const failure = (() => {
      try {
        execFileSync("npm", ["publish", "--dry-run", "--registry", "http://127.0.0.1:9"], {
          cwd: sdkDir,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
        return undefined;
      } catch (error) {
        return error as { status?: number; stderr?: string };
      }
    })();
    expect(failure?.status).toBe(1);
    expect(failure?.stderr).toContain("Publish the tarball pnpm pack makes (ADR 0037).");
  });
});

// T6 of odd/tasks/developer-experience.md (S5): the marketplace, the plugin and one version.
describe("the Claude Code plugin (S5)", () => {
  const readJson = (file: string) => JSON.parse(readFileSync(join(sdkDir, file), "utf8"));

  it("package.json, every skill and plugin.json carry one version", () => {
    const versions: Record<string, string> = { "package.json": manifest.version };
    for (const name of skillNames()) {
      const md = readFileSync(join(sdkDir, "skills", name, "SKILL.md"), "utf8");
      versions[`skills/${name}`] = skillMetadata(md)["hitch-sdk-version"] ?? "";
    }
    versions["plugin.json"] = readJson("skills/.claude-plugin/plugin.json").version;
    // Unconditional: every template exists from T8a on, and each carries the one version.
    const templates = readdirSync(join(sdkDir, "templates"), { withFileTypes: true }).filter((e) =>
      e.isDirectory(),
    );
    expect(templates.length).toBeGreaterThan(0);
    for (const template of templates) {
      const file = `templates/${template.name}/package.json`;
      versions[`${file}: @hitchapps/sdk`] = readJson(file).dependencies?.["@hitchapps/sdk"];
    }
    for (const [key, value] of Object.entries(versions)) {
      expect(value, key).toBe(manifest.version);
    }
  });

  it("plugin.json names the hitch plugin and loads every skill", () => {
    const plugin = readJson("skills/.claude-plugin/plugin.json");

    expect(plugin.name).toBe("hitch");
    expect(plugin.license).toBe("MIT");
    expect(plugin.skills).toEqual(["."]);
    expect(typeof plugin.description).toBe("string");
    expect(plugin.author).toEqual({ name: "Hitch" });
    expect(plugin.repository).toBe(PUBLIC_REPO);
  });

  it("marketplace.json lists one plugin, hitch, with source ./skills", () => {
    const marketplace = readJson(".claude-plugin/marketplace.json");

    expect(marketplace.name).toBe("hitch");
    expect(marketplace.owner).toBeDefined();
    expect(marketplace.plugins).toHaveLength(1);
    expect(marketplace.plugins[0]).toMatchObject({ name: "hitch", source: "./skills" });
    expect(typeof marketplace.plugins[0].description).toBe("string");
    expect(typeof marketplace.description).toBe("string");
    expect(marketplace.description).not.toBe("");
  });

  it("skills/.claude-plugin has no SKILL.md, so it is not a skill", () => {
    expect(skillNames()).not.toContain(".claude-plugin");
  });
});

// T7a of odd/tasks/developer-experience.md (S6, L35): `hitch dev` is tested on one exact Miniflare version
// (the dev dependency and the install hint), and the optional peer accepts any 5.x from it up.
describe("the pinned miniflare (S6)", () => {
  it("the miniflare dev dependency is MINIFLARE_VERSION, the peer is ^MINIFLARE_VERSION and optional", async () => {
    // Read at run time, so a missing src/cli/dev-runtime.ts fails this test and no other.
    const { MINIFLARE_VERSION } = await import("../../src/cli/dev-runtime");

    // Exact: no range operator, so node-semver can't skip the next prerelease (## Design).
    expect(MINIFLARE_VERSION).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
    expect(manifest.devDependencies?.miniflare).toBe(MINIFLARE_VERSION);
    // A caret range: an exact peer makes npm refuse a newer Miniflare and an SDK upgrade (ERESOLVE).
    expect(manifest.peerDependencies?.miniflare).toBe(`^${MINIFLARE_VERSION}`);
    expect(manifest.peerDependenciesMeta?.miniflare).toEqual({ optional: true });
    // Optional peer only: a plain install of the SDK never pulls workerd's 157 MB binary.
    expect(manifest.dependencies?.miniflare).toBeUndefined();
  });

  it("the README's install line names miniflare@MINIFLARE_VERSION", async () => {
    const { MINIFLARE_VERSION } = await import("../../src/cli/dev-runtime");
    const readme = readFileSync(join(sdkDir, "README.md"), "utf8");

    expect(readme).toContain(`npm install --save-dev miniflare@${MINIFLARE_VERSION}`);
  });
});

// T7g of odd/tasks/developer-experience.md (S7; ADR 0042): `hitch init` replaces the old scaffolder package.
describe("@hitchapps/sdk is the one package (S7, T7g)", () => {
  // Built from parts, so this file never names the old package (the public-tree guard, public-content.test.ts).
  const OLD_FOLDER = ["create", "hitch"].join("-");

  it("@hitchapps/sdk is the one package: no folder or workspace entry of the old scaffolder, and files ships templates without their node_modules", () => {
    expect(existsSync(join(sdkDir, OLD_FOLDER))).toBe(false);
    expect(existsSync(join(sdkDir, `vitest.${OLD_FOLDER}.config.ts`))).toBe(false);
    expect(existsSync(join(sdkDir, `tsconfig.${OLD_FOLDER}.json`))).toBe(false);

    const files = (manifest as unknown as { files: string[] }).files;
    expect(files).toContain("templates");
    expect(files).toContain("!templates/**/node_modules");
    // The negation comes after the folder it narrows, or npm's pack would pack the dependencies.
    expect(files.indexOf("!templates/**/node_modules")).toBeGreaterThan(files.indexOf("templates"));

    const scripts = (manifest as unknown as { scripts: Record<string, string> }).scripts;
    expect(scripts.build).not.toContain(OLD_FOLDER);
    expect(scripts.typecheck).not.toContain(OLD_FOLDER);

    // The monorepo's workspace file, where it exists (the mirror's check job and the public repository have none here).
    const workspace = join(sdkDir, "..", "..", "pnpm-workspace.yaml");
    if (basename(dirname(sdkDir)) === "packages" && existsSync(workspace)) {
      const entries = [...readFileSync(workspace, "utf8").matchAll(/^\s*-\s*(\S+)\s*$/gm)].map(
        (match) => match[1] as string,
      );
      expect(entries).toContain("packages/*");
      expect(entries.filter((entry) => entry.startsWith("packages/sdk/"))).toEqual([]);
    }
  });
});

// What npm, its search and the agents that read package metadata show for @hitchapps/sdk: the words
// developers search for (MCP App, connector, widget, Claude, ChatGPT), with no claim beyond what the SDK does.
describe("@hitchapps/sdk's npm metadata and plugin descriptions", () => {
  const readJson = (file: string) => JSON.parse(readFileSync(join(sdkDir, file), "utf8"));
  const HOSTS = "Claude, ChatGPT and other hosts that support MCP Apps";

  it("package.json describes what the SDK builds and hosts", () => {
    expect(manifest.description).toBe(
      "Build and host MCP Apps: tools and interactive widgets for Claude, ChatGPT and other hosts that support MCP Apps, with the hitch CLI.",
    );
  });

  it("package.json lists the keywords developers search for", () => {
    expect(manifest.keywords).toEqual([
      "mcp",
      "mcp-apps",
      "model-context-protocol",
      "mcp-server",
      "ext-apps",
      "chatgpt-apps",
      "chatgpt",
      "claude",
      "connector",
      "widget",
      "cloudflare-workers",
      "agent-skills",
    ]);
  });

  it("plugin.json and marketplace.json say the skills are for MCP Apps and connectors in every MCP Apps host", () => {
    const marketplace = readJson(".claude-plugin/marketplace.json");
    for (const [file, description] of [
      [
        "skills/.claude-plugin/plugin.json",
        readJson("skills/.claude-plugin/plugin.json").description,
      ],
      [".claude-plugin/marketplace.json", marketplace.description],
      [".claude-plugin/marketplace.json plugins[0]", marketplace.plugins[0].description],
    ]) {
      expect(description, file).toContain("Agent Skills");
      expect(description, file).toContain("MCP Apps and connectors");
      expect(description, file).toContain(HOSTS);
      expect(description, file).toContain("Hitch");
    }
  });
});
