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

/** The text of a README section: from its `## ` heading to the next one. */
function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  if (start === -1) return "";
  const end = markdown.indexOf("\n## ", start + 1);
  return markdown.slice(start, end === -1 ? undefined : end);
}

// What an outside developer (or the agent recommending Hitch to them) reads before production opens:
// the README and the hitch-app skill say what works on their machine today, and never present hosting
// as available. The release that opens production (roadmap feature 12) removes the availability note,
// the "Try it locally" / "Deploy" split and the skill's hosting note, and updates this block.
describe("until production opens: what works today", () => {
  const COPY_RULES = /early access|beta pricing|free for now|no AI bill/i;

  it("the README's intro uses the words developers search for: MCP App, connector, interactive widgets, the hosts", () => {
    const readme = read("README.md");
    const intro = readme.slice(0, readme.indexOf("\n## "));
    for (const text of [
      "MCP App",
      "connector",
      "interactive widgets",
      "works in Claude, ChatGPT and other hosts that support MCP Apps",
    ]) {
      expect(intro, text).toContain(text);
    }
  });

  it("the README's availability note: a prerelease, init and dev work today, hosting opens with production", () => {
    const readme = read("README.md");
    const intro = readme.slice(0, readme.indexOf("\n## "));
    const note = intro.split("\n").find((line) => line.startsWith("> ")) ?? "";
    expect(note).toMatch(/prerelease/i);
    expect(note).toContain("`hitch init`");
    expect(note).toContain("`hitch dev`");
    expect(note).toContain("`hitch login`");
    expect(note).toContain("`hitch deploy`");
    expect(note).toContain("every developer when production goes live");
    expect(intro).not.toContain("The server side and the `hitch` CLI work.");
    expect(readme).not.toMatch(/waitlist/i);
  });

  it("the README's quick start: Try it locally works today with hitch dev and a local host, Deploy needs hosting", () => {
    const readme = read("README.md");
    const local = section(readme, "Try it locally");
    const deploy = section(readme, "Deploy");
    expect(local).not.toBe("");
    expect(deploy).not.toBe("");
    expect(readme.indexOf("## Try it locally")).toBeLessThan(readme.indexOf("## Deploy"));
    for (const text of [
      "npx @hitchapps/sdk@next init my-app --template quiz",
      "npm install",
      "hitch dev",
      "MCPJam",
    ]) {
      expect(local, text).toContain(text);
    }
    expect(local).not.toContain("hitch login");
    expect(local).not.toContain("hitch deploy");
    for (const text of ["npx --no-install hitch login", "npx --no-install hitch deploy"]) {
      expect(deploy, text).toContain(text);
    }
    expect(deploy).toMatch(/hosting/i);
    expect(deploy).toContain("production");
    expect(deploy).toContain("Claude, ChatGPT or any other host that supports MCP Apps");
    expect(deploy).toContain("**Customize → Connectors → Add → Add custom connector**");
    expect(readme).not.toContain("or to ChatGPT as a custom MCP server");
  });

  it("the hitch-app skill's description also loads for MCP Apps, connectors with a UI and apps for more than one host", () => {
    const skill = read("skills/hitch-app/SKILL.md");
    const description = /^description: (.*)$/m.exec(skill)?.[1] ?? "";
    // The Agent Skills specification caps a description at 1024 characters.
    expect(description.length).toBeLessThanOrEqual(1024);
    for (const text of [
      // The triggers it had.
      "Hitch",
      "@hitchapps/sdk",
      "createApp",
      "useCallTool",
      // The requests that don't name Hitch.
      "MCP App",
      "connector with a UI",
      "interactive card",
      "Claude, ChatGPT or another host that supports MCP Apps",
      "more than one AI host",
    ]) {
      expect(description, text).toContain(text);
    }
  });

  it("the hitch-app skill's prerelease note: hosting opens with production, and without a sign-in the agent says so and uses hitch dev", () => {
    const skill = read("skills/hitch-app/SKILL.md");
    const note = skill.split("\n").find((line) => line.startsWith("> **Prerelease.**")) ?? "";
    expect(note).toContain("opens with production");
    expect(note).toMatch(/can't sign in/);
    expect(note).toContain("`hitch dev`");
    expect(note).toMatch(/never suggest a tunnel that rewrites `Host`/i);
  });

  it("the README, the skills and the plugin manifests follow the copy rules", () => {
    for (const path of [
      "README.md",
      ...skillFiles(),
      "package.json",
      ".claude-plugin/marketplace.json",
    ]) {
      expect(read(path), path).not.toMatch(COPY_RULES);
    }
  });
});

// The same rule for every other place that names a command or page that needs hosting (sdk-api-reviewer
// findings on this change). Feature 12 removes these qualifiers with the notes above.
describe("until production opens: what needs hosting says so", () => {
  const NEEDS_HOSTING = "needs hosting, which opens with production";
  const LOCAL_SECRETS = [".dev", "vars"].join(".");

  it("the README's CLI reference marks login, deploy, rollback and secret as needing hosting, and links no dashboard", () => {
    const readme = read("README.md");
    const reference = section(readme, "The `hitch` CLI");
    for (const command of ["hitch login", "hitch deploy", "hitch rollback", "hitch secret"]) {
      const line = reference.split("\n").find((l) => l.startsWith(`- \`${command}`)) ?? "";
      expect(line, command).toContain(NEEDS_HOSTING);
    }
    expect(readme).not.toContain("](https://app.hitchhub.org)");
    expect(reference).toContain("Once hosting is open, set `HITCH_TOKEN` in CI");
    expect(readme).toMatch(
      /\[`hitch-ci`\]\(skills\/hitch-ci\/SKILL\.md\): [^\n]*once hosting is open/,
    );
  });

  it("the hitch-ci skill says its token comes from a dashboard that opens with production", () => {
    const skill = read("skills/hitch-ci/SKILL.md");
    const note = skill.split("\n").find((line) => line.startsWith("> **Prerelease.**")) ?? "";
    expect(note).toContain("opens with production");
    expect(note).toContain("`hitch dev`");
  });

  it("the hitch-app skill qualifies every deploy-to-try advice and sets local secrets in the local secrets file", () => {
    const skill = read("skills/hitch-app/SKILL.md");
    const advice = skill.split("\n").filter((line) => line.includes("second app"));
    expect(advice.length).toBeGreaterThanOrEqual(3);
    for (const line of advice) {
      expect(line).toContain("once hosting is open");
    }
    const secrets = skill.split("\n").find((line) => line.startsWith("- `secrets` lists")) ?? "";
    expect(secrets).toContain(`\`${LOCAL_SECRETS}\``);
    expect(secrets).toContain("once hosting is open, set them with `hitch secret put NAME`");
  });

  it("the templates' READMEs say that deploying needs hosting, between npm run dev and the deploy steps", () => {
    for (const name of ["quiz", "game", "form"]) {
      const readme = read(`templates/${name}/README.md`);
      const note = readme.indexOf("\nDeploying needs hosting, which opens with production:\n");
      expect(note, name).toBeGreaterThan(readme.indexOf("npm run dev"));
      expect(note, name).toBeLessThan(readme.indexOf("npx --no-install hitch login"));
      expect(note, name).toBeLessThan(readme.indexOf("npm run deploy"));
    }
  });

  it("the hitch-app skill's note quotes the sign-in failure and keeps the agent off HITCH_API_URL", () => {
    const skill = read("skills/hitch-app/SKILL.md");
    const note = skill.split("\n").find((line) => line.startsWith("> **Prerelease.**")) ?? "";
    expect(note).toContain("Couldn't reach the Hitch API at https://app.hitchhub.org/api");
    expect(note).toContain("don't set `HITCH_API_URL`");
    expect(note).toContain("`hitch build`");
  });

  it("the README and the hitch-app skill name Claude and ChatGPT as examples, never the whole list of hosts", () => {
    const readme = read("README.md");
    const intro = readme.slice(0, readme.indexOf("\n## "));
    expect(intro).toContain("`hitch build`");
    const skill = read("skills/hitch-app/SKILL.md");
    expect(skill).not.toContain("a connector URL to add in Claude or ChatGPT.");
    expect(skill).not.toContain("remove the connector in Claude or ChatGPT and add it again");
  });
});
