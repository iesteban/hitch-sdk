import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// S3: the hitch-ci skill ships with the package (ADR 0027 D3), like hitch-app.
const skills = fileURLToPath(new URL("../../skills", import.meta.url));
const file = join(skills, "hitch-ci", "SKILL.md");
const read = () => readFileSync(file, "utf8");

describe("skills/hitch-ci (S3)", () => {
  it("exists next to hitch-app, with a name and a description in its front matter", () => {
    expect(existsSync(join(skills, "hitch-app", "SKILL.md"))).toBe(true);
    expect(existsSync(file)).toBe(true);
    const front = /^---\n([\s\S]*?)\n---\n/.exec(read())?.[1] ?? "";
    expect(front).toMatch(/^name: hitch-ci$/m);
    expect(front).toMatch(/^description: .{40,}/m);
  });

  it("writes a GitHub Actions workflow that runs npx hitch deploy with HITCH_TOKEN from a repository secret", () => {
    const text = read();

    expect(text).toContain(".github/workflows");
    expect(text).toContain("hitch deploy");
    expect(text).toMatch(/HITCH_TOKEN:\s*\$\{\{\s*secrets\.HITCH_TOKEN\s*\}\}/);
  });

  it("runs the CLI with --no-install, never a bare npx hitch, and asks for read-only repository permissions", () => {
    const text = read();

    expect(text).toContain("npx --no-install hitch deploy");
    expect(text).toContain("npx --no-install hitch rollback");
    expect(text).not.toMatch(/npx hitch/);
    expect(text).toMatch(/permissions:\s*\n\s+contents: read/);
  });

  it("says one token covers one app, and that the token is created on the Account page", () => {
    const text = read();

    expect(text).toMatch(/one app per token|one app/i);
    expect(text).toMatch(/Account/);
  });

  it("names the messages a refused CI run prints, not status codes the log never shows", () => {
    // The CLI prints the API's message alone, so an agent searches the run's log for that text.
    const text = read();

    expect(text).toContain("That app belongs to another account, so you can't change it.");
    expect(text).toContain("The Hitch API refused HITCH_TOKEN.");
    expect(text).not.toMatch(/`40[13]/);
  });

  it("never holds a real-looking token", () => {
    expect(read()).not.toMatch(/HITCH_TOKEN:\s*[A-Za-z0-9_-]{20,}/);
  });
});

describe("where a deploymentId comes from (S7)", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const docs = [
    ["skills/hitch-app/SKILL.md", join(root, "skills", "hitch-app", "SKILL.md")],
    ["README.md", join(root, "README.md")],
  ] as const;

  it.each(docs)(
    "%s says the ID is on the dashboard's Deployments page, and what no ID does",
    (_n, path) => {
      const text = readFileSync(path, "utf8");
      const rollback = text.slice(text.indexOf("hitch rollback"));

      expect(rollback).toMatch(/Deployments page/);
      expect(rollback).toMatch(/before the (current|live) one|live before|previous/i);
    },
  );
});
