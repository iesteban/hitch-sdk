// T4b of odd/tasks/developer-experience.md (S3): what the public repository and the npm package show
// their users. The denylist (e2e/src/sdk-public-tree.test.ts) keeps internal content out; these tests
// check what must be there.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { sdkDir } from "./packed";

const read = (path: string) => readFileSync(join(sdkDir, path), "utf8");

/**
 * Runs `hitch` through a runner that may fetch and run the unrelated npm package `hitch`: a bare
 * `npx hitch`, `npx -y hitch`, `npm exec hitch`, `pnpm dlx hitch`… `npx --no-install hitch` and
 * `npx @hitchapps/sdk@next` don't match.
 */
const FETCHING_HITCH =
  /\b(?:npx|bunx|npm\s+(?:exec|x)|(?:pnpm|yarn)\s+dlx)\s+(?:(?!--no-install\b|--no\b)-\S+\s+)*hitch\b/;

/** Every file under skills/, as paths relative to the package. */
function skillFiles(): string[] {
  return readdirSync(join(sdkDir, "skills"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(sdkDir, join(entry.parentPath, entry.name)));
}

describe("@hitchapps/sdk's public content (S3)", () => {
  it("LICENSE is the MIT license of The Hitch authors", () => {
    const license = read("LICENSE");
    expect(license.startsWith("MIT License\n\nCopyright (c) 2026 The Hitch authors\n\n")).toBe(
      true,
    );
    expect(license).toContain(
      "Permission is hereby granted, free of charge, to any person obtaining a copy",
    );
    expect(license).toContain('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND');
  });

  it("the README is for users: install, the hitch commands, HITCH_API_URL with no value, the skills and the license", () => {
    const readme = read("README.md");
    expect(readme).not.toContain("placeholder while");
    for (const text of [
      "npx @hitchapps/sdk@next init my-app --template quiz",
      "cd my-app",
      "npx --no-install hitch login",
      "npx --no-install hitch deploy",
      "npm install @hitchapps/sdk@next",
      "@hitchapps/sdk/server",
      "@hitchapps/sdk/react",
      "hitch login",
      "hitch logout",
      "hitch build",
      "hitch deploy",
      "hitch rollback",
      "hitch secret",
      "hitch --help",
      "hitch --version",
      "hitch skills sync",
      "/plugin marketplace add iesteban/hitch-sdk",
      "`pnpm pack`",
      "MIT",
    ]) {
      expect(readme, text).toContain(text);
    }
    expect(readme).toMatch(/`HITCH_API_URL`/);
    expect(readme).not.toMatch(/HITCH_API_URL=\S/);
  });

  it("the README, the templates' READMEs and the hitch-app skill never tell anyone to run a bare npx hitch", () => {
    // A bare `npx hitch` fetches the unrelated npm package `hitch` when the local bin is missing.
    // `npx --no-install hitch` and `npx @hitchapps/sdk@next` don't match the pattern.
    const templateReadmes = ["quiz", "game", "form"].map((name) => `templates/${name}/README.md`);
    for (const path of ["README.md", ...templateReadmes, "skills/hitch-app/SKILL.md"]) {
      expect(read(path), path).not.toMatch(FETCHING_HITCH);
    }
    for (const path of ["README.md", ...templateReadmes]) {
      expect(read(path), path).toContain("npx --no-install hitch login");
    }
  });

  it("no text under packages/sdk runs hitch through a runner that can fetch the npm package hitch", () => {
    const skipped = new Set(["node_modules", "dist", ".hitch", "test"]);
    const texts = /\.(md|ts|tsx|mjs|cjs|js|json|ya?ml|txt)$/;
    const files = readdirSync(sdkDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && texts.test(entry.name))
      .map((entry) => relative(sdkDir, join(entry.parentPath, entry.name)))
      .filter((path) => !path.split("/").some((part) => skipped.has(part)))
      .filter((path) => !/\.test\.tsx?$/.test(path));
    expect(files).toContain("README.md");
    expect(files).toContain("skills/hitch-ci/SKILL.md");
    for (const path of files) {
      expect(read(path), path).not.toMatch(FETCHING_HITCH);
    }
  });

  it("the README's quick start runs hitch init first, then cd and install, and its skills paragraph says hitch init copies them", () => {
    const readme = read("README.md");
    const init = readme.indexOf("npx @hitchapps/sdk@next init my-app --template quiz");
    expect(init).toBeGreaterThan(-1);
    expect(readme.indexOf("cd my-app", init)).toBeGreaterThan(init);
    expect(readme.indexOf("npm install", init)).toBeGreaterThan(init);
    expect(readme.indexOf("npx --no-install hitch login", init)).toBeGreaterThan(init);
    expect(readme).toContain("`hitch init` copies them");
  });

  it("the templates' READMEs say they were made with hitch init", () => {
    for (const name of ["quiz", "game", "form"]) {
      expect(read(`templates/${name}/README.md`), name).toContain("made with `hitch init`");
    }
  });

  it("the README says why the flag is there: npx would fetch the npm package hitch and run it", () => {
    expect(read("README.md")).toContain("and runs it, without asking when there is no terminal");
  });

  it("the templates' READMEs line up their comments", () => {
    for (const name of ["quiz", "game", "form"]) {
      const columns = read(`templates/${name}/README.md`)
        .split("\n")
        .filter((line) => /^(npm|npx) .*\s#\s/.test(line))
        .map((line) => line.indexOf("#"));
      expect(new Set(columns).size, name).toBe(1);
    }
  });

  it("no skill names an internal file, or a command or entry point that doesn't exist", () => {
    // A monorepo path, not a URL's: `docs/` after a `/` is part of a link such as claude.com/docs/.
    // The internal skill's name is built from parts: written whole, this file would match the public
    // denylist it ships under (e2e/sdk-public-denylist.txt).
    const internalSkill = ["mcp", "apps", "protocol"].join("-");
    const internal = new RegExp(
      `(^|[^/\\w.])(docs|odd)/|\\.agents/roles|AGENTS\\.md|packages/|${internalSkill}|hitch dev --tunnel|@hitchapps/sdk/testing`,
    );
    const files = skillFiles();
    expect(files).toContain("skills/hitch-app/SKILL.md");
    const hits = files.flatMap((file) =>
      read(file)
        .split("\n")
        .flatMap((line, index) => (internal.test(line) ? [`${file}:${index + 1}`] : [])),
    );
    expect(hits).toEqual([]);
  });

  it.each(["hitch-app", "hitch-ci"])(
    "skills/%s works in any project: a Gotchas section, and no paths, fork or injected shell command",
    (name) => {
      // `hitch skills sync` copies the skill into the developer's project, whose layout isn't ours,
      // and other agents read it as plain text: no activation globs, no subagent, nothing that runs
      // a command on the developer's machine when the skill loads.
      const text = read(`skills/${name}/SKILL.md`);
      const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";
      expect(front).not.toMatch(/^(paths|context|agent|allowed-tools):/m);
      expect(text).not.toMatch(/(^|\s)!`|^```!/m);
      expect(text).toMatch(/^## Gotchas$/m);
    },
  );
});

// T7g of odd/tasks/developer-experience.md (S7; ADR 0042 D4): a new app starts with `hitch init`, which the
// skill teaches, and no public file names the old scaffolder.
describe("starting a new app (S7, T7g)", () => {
  it("the README's CLI reference lists hitch init, run from the parent folder through the scoped package (T7g review)", () => {
    const readme = read("README.md");
    const reference = readme.slice(readme.indexOf("## The `hitch` CLI"));
    expect(reference).toContain("`hitch init <folder> --template <quiz|game|form>`");
    expect(reference).toContain("from the parent folder");
    expect(reference).toContain("`npx @hitchapps/sdk@next init");
  });

  it("the skill's init example can be run as written: a literal folder and template, no shell pipe (T7g review)", () => {
    const skill = read("skills/hitch-app/SKILL.md");
    // `--template quiz|game|form` in a shell block pipes into commands named game and form.
    expect(skill).not.toMatch(/--template\s+\w+\|/);
    expect(skill).toContain("npx @hitchapps/sdk@next init my-quiz --template quiz");
    // An agent's working folder is rarely empty (.git, AGENTS.md): it creates a new folder by default.
    expect(skill).toContain("new folder");
    expect(skill).not.toMatch(/with `\.` inside an empty folder/);
    // The commands list points to init too.
    const develop = skill.slice(skill.indexOf("## Develop, test, deploy"));
    expect(develop).toContain("hitch init");
  });

  it("the hitch-app skill tells the agent to start a new app with npx @hitchapps/sdk@next init", () => {
    const skill = read("skills/hitch-app/SKILL.md");

    expect(skill).toContain("npx @hitchapps/sdk@next init");
    expect(skill).toContain("--template");
    expect(skill).toMatch(/starting a new app/i);
    // Before "Project layout", where the agent decides how to start.
    const section = skill.search(/starting a new app/i);
    const layout = skill.indexOf("Project layout");
    expect(layout).toBeGreaterThan(-1);
    expect(section).toBeGreaterThan(-1);
    expect(section).toBeLessThan(layout);
    // Every template by what it is for, both arguments given (an agent has no terminal to answer), and
    // every later command from the new folder as an npm script or `npx --no-install hitch <command>`.
    for (const template of ["quiz", "game", "form"]) {
      expect(skill, template).toContain(template);
    }
    expect(skill).toContain("npm install");
    expect(skill).toContain("--no-install");
    expect(skill).not.toMatch(/npx hitch/);
    expect(skill).not.toMatch(FETCHING_HITCH);
  });

  it("no file of the public tree names the old scaffolder package, hyphenated or as an npm create command", () => {
    // Both patterns are built from parts, so this file never matches itself (the denylist tests do the same).
    const hyphenated = ["create", "hitch"].join("-");
    // `npm create hitch`, `npm init hitch`, `pnpm create hitch`, `yarn create hitch`, `bun create hitch`
    // all run the old package (T7g review, security N2).
    const runner = new RegExp(
      ["\\b(?:npm|pnpm|yarn|bun)\\s+(?:create|init)\\s+", "hitch", "(?:@\\S*)?(?:\\s|$)"].join(""),
      "im",
    );
    const skipped = new Set(["node_modules", "dist", ".hitch"]);
    const files = readdirSync(sdkDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(sdkDir, join(entry.parentPath, entry.name)))
      .filter((path) => !path.split("/").some((part) => skipped.has(part)));
    expect(files).toContain("README.md");
    expect(files).toContain("skills/hitch-app/SKILL.md");
    expect(files).toContain("src/cli/index.ts");
    const hits = files.filter((path) => {
      const text = readFileSync(join(sdkDir, path), "utf8");
      return text.toLowerCase().includes(hyphenated) || runner.test(text);
    });
    expect(hits).toEqual([]);
  });
});
