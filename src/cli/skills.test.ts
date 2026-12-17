// T6 of odd/tasks/developer-experience.md (S5): `hitch skills sync`, through run().
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { capture } from "../../test/fixtures/cli-project";
import { run } from "./index";
import { readSkillVersion, skillVersionWarnings, syncSkills } from "./skills";

const sdkDir = fileURLToPath(new URL("../..", import.meta.url));
const sdkVersion = (
  JSON.parse(readFileSync(join(sdkDir, "package.json"), "utf8")) as { version: string }
).version;
const shipped = readdirSync(join(sdkDir, "skills"), { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(sdkDir, "skills", e.name, "SKILL.md")))
  .map((e) => e.name);

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "hitch-skills-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

async function hitch(argv: string[]) {
  const io = capture();
  const code = await run(argv, { cwd, ...io });
  return { code, out: io.out(), err: io.err() };
}

const skill = (version: string) =>
  `---\nname: hitch-app\ndescription: x\nmetadata:\n  hitch-sdk-version: "${version}"\n---\n\nold\n`;

function seed(dir: string, name: string, version: string, extra?: string) {
  mkdirSync(join(cwd, dir, name), { recursive: true });
  writeFileSync(join(cwd, dir, name, "SKILL.md"), skill(version));
  if (extra) writeFileSync(join(cwd, dir, name, extra), "stale");
}

describe("hitch skills sync (S5)", () => {
  it("hitch skills sync replaces .agents/skills/hitch-app and .claude/skills/hitch-app and reports the versions", async () => {
    seed(".agents/skills", "hitch-app", "0.0.1", "stale.md");
    seed(".claude/skills", "hitch-app", "0.0.1", "stale.md");

    const r = await hitch(["skills", "sync"]);

    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    // One line per skill (S5), naming where it went.
    expect(r.out).toBe(
      [
        `Updated hitch-app from 0.0.1 to ${sdkVersion} in .agents/skills and .claude/skills`,
        `Added hitch-ci ${sdkVersion} in .agents/skills and .claude/skills`,
        "",
      ].join("\n"),
    );
    for (const dir of [".agents/skills", ".claude/skills"]) {
      const target = join(cwd, dir, "hitch-app");
      expect(existsSync(join(target, "stale.md"))).toBe(false);
      expect(readFileSync(join(target, "SKILL.md"), "utf8")).toBe(
        readFileSync(join(sdkDir, "skills", "hitch-app", "SKILL.md"), "utf8"),
      );
      expect(existsSync(join(target, "references"))).toBe(true);
      expect(existsSync(join(cwd, dir, "hitch-ci", "SKILL.md"))).toBe(true);
    }
  });

  it("reports a skill that wasn't there as added, with the installed version", async () => {
    const r = await hitch(["skills", "sync"]);

    expect(r.code).toBe(0);
    expect(r.out.split("\n").filter((line) => line !== "")).toEqual(
      shipped.map((name) => `Added ${name} ${sdkVersion} in .agents/skills and .claude/skills`),
    );
  });

  it("skips skills/.claude-plugin, which has no SKILL.md", () => {
    const root = mkdtempSync(join(tmpdir(), "hitch-sdkroot-"));
    try {
      mkdirSync(join(root, "skills", "demo"), { recursive: true });
      writeFileSync(join(root, "skills", "demo", "SKILL.md"), skill("1.0.0"));
      mkdirSync(join(root, "skills", ".claude-plugin"), { recursive: true });
      writeFileSync(join(root, "skills", ".claude-plugin", "plugin.json"), "{}");
      mkdirSync(join(root, "skills", "notaskill"), { recursive: true });
      writeFileSync(join(root, "skills", "notaskill", "README.md"), "x");

      const result = syncSkills({ cwd, sdkRoot: root, sdkVersion: "1.0.0" });

      expect(result).toEqual([{ name: "demo", previous: null, version: "1.0.0" }]);
      for (const dir of [".agents/skills", ".claude/skills"]) {
        expect(readdirSync(join(cwd, dir))).toEqual(["demo"]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("touches only folders named after an SDK skill", async () => {
    seed(".agents/skills", "mine", "9.9.9");
    seed(".claude/skills", "mine", "9.9.9");

    await hitch(["skills", "sync"]);

    for (const dir of [".agents/skills", ".claude/skills"]) {
      expect(readFileSync(join(cwd, dir, "mine", "SKILL.md"), "utf8")).toBe(skill("9.9.9"));
    }
  });

  it.each([[["skills"]], [["skills", "bogus"]], [["skills", "sync", "--force"]]])(
    "%j is a usage error and writes nothing",
    async (argv) => {
      const r = await hitch(argv);

      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toContain("Usage: hitch");
      expect(existsSync(join(cwd, ".agents"))).toBe(false);
      expect(existsSync(join(cwd, ".claude"))).toBe(false);
    },
  );

  it("the usage lists skills sync", async () => {
    const r = await hitch(["--help"]);

    expect(r.out).toContain("skills sync");
  });

  it("the help line for skills sync says it replaces the folders and writes into the current folder", async () => {
    const r = await hitch(["--help"]);

    const line = r.out.split("\n").find((l) => l.includes("skills sync"));
    expect(line).toContain("Replace");
    expect(line).toContain("current folder");
  });

  it("hitch skills prints the general usage, exit 1, nothing written", async () => {
    const r = await hitch(["skills"]);

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err.split("\n")[0]).toBe("Usage: hitch <command>");
    expect(existsSync(join(cwd, ".agents"))).toBe(false);
  });

  it("hitch skills bogus names the unknown command, then the usage", async () => {
    const r = await hitch(["skills", "bogus"]);

    expect(r.code).toBe(1);
    expect(r.err.split("\n")[0]).toBe('Unknown skills command "bogus".');
    expect(r.err).toContain("Usage: hitch <command>");
    expect(existsSync(join(cwd, ".agents"))).toBe(false);
  });

  it("hitch skills sync extra says it takes no arguments, then the usage", async () => {
    const r = await hitch(["skills", "sync", "extra"]);

    expect(r.code).toBe(1);
    expect(r.err.split("\n")[0]).toBe("hitch skills sync takes no arguments.");
    expect(r.err).toContain("Usage: hitch <command>");
    expect(existsSync(join(cwd, ".agents"))).toBe(false);
  });
});

describe("hitch skills sync output lines (S5)", () => {
  const where = "in .agents/skills and .claude/skills";
  const lineFor = (out: string, name: string) =>
    out.split("\n").find((l) => l.includes(` ${name} `));

  it("reports the same version found as Reinstalled", async () => {
    seed(".agents/skills", "hitch-app", sdkVersion);
    seed(".claude/skills", "hitch-app", sdkVersion);

    const r = await hitch(["skills", "sync"]);

    expect(r.code).toBe(0);
    expect(lineFor(r.out, "hitch-app")).toBe(`Reinstalled hitch-app ${sdkVersion} ${where}`);
  });

  it("reports a folder with no recorded version as Replaced", async () => {
    for (const dir of [".agents/skills", ".claude/skills"]) {
      mkdirSync(join(cwd, dir, "hitch-app"), { recursive: true });
      writeFileSync(join(cwd, dir, "hitch-app", "SKILL.md"), "---\nname: hitch-app\n---\n\nold\n");
    }

    const r = await hitch(["skills", "sync"]);

    expect(r.code).toBe(0);
    expect(lineFor(r.out, "hitch-app")).toBe(
      `Replaced hitch-app (no version recorded) with ${sdkVersion} ${where}`,
    );
  });

  it("reports the .agents/skills version as previous when the two copies differ", async () => {
    seed(".agents/skills", "hitch-app", "0.0.1");
    seed(".claude/skills", "hitch-app", "0.0.2");

    const r = await hitch(["skills", "sync"]);

    expect(lineFor(r.out, "hitch-app")).toBe(
      `Updated hitch-app from 0.0.1 to ${sdkVersion} ${where}`,
    );
  });

  it("falls back to the .claude/skills version when only that copy exists", async () => {
    seed(".claude/skills", "hitch-app", "0.0.2");

    const r = await hitch(["skills", "sync"]);

    expect(lineFor(r.out, "hitch-app")).toBe(
      `Updated hitch-app from 0.0.2 to ${sdkVersion} ${where}`,
    );
  });
});

describe("hitch skills sync with links and failures (S5)", () => {
  it("with .claude/skills a symlink to ../.agents/skills, a first install says Added and keeps the link", async () => {
    mkdirSync(join(cwd, ".agents", "skills"), { recursive: true });
    mkdirSync(join(cwd, ".claude"), { recursive: true });
    symlinkSync("../.agents/skills", join(cwd, ".claude", "skills"));

    const r = await hitch(["skills", "sync"]);

    expect(r.code).toBe(0);
    expect(r.out.split("\n").filter((l) => l !== "")).toEqual(
      shipped.map((name) => `Added ${name} ${sdkVersion} in .agents/skills and .claude/skills`),
    );
    expect(lstatSync(join(cwd, ".claude", "skills")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(cwd, ".claude", "skills"))).toBe("../.agents/skills");
    expect(readFileSync(join(cwd, ".claude", "skills", "hitch-app", "SKILL.md"), "utf8")).toBe(
      readFileSync(join(sdkDir, "skills", "hitch-app", "SKILL.md"), "utf8"),
    );
  });

  it("keeps .claude/skills/<name> a symlink to ../../.agents/skills/<name>, with the new content visible through it", async () => {
    seed(".agents/skills", "hitch-app", "0.0.1");
    mkdirSync(join(cwd, ".claude", "skills"), { recursive: true });
    symlinkSync("../../.agents/skills/hitch-app", join(cwd, ".claude", "skills", "hitch-app"));

    const r = await hitch(["skills", "sync"]);

    expect(r.code).toBe(0);
    expect(r.out).toContain(`Updated hitch-app from 0.0.1 to ${sdkVersion}`);
    const link = join(cwd, ".claude", "skills", "hitch-app");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe("../../.agents/skills/hitch-app");
    expect(readFileSync(join(link, "SKILL.md"), "utf8")).toBe(
      readFileSync(join(sdkDir, "skills", "hitch-app", "SKILL.md"), "utf8"),
    );
    expect(lstatSync(join(cwd, ".agents", "skills", "hitch-app")).isSymbolicLink()).toBe(false);
  });

  it("with both copies linked to one folder outside the project, both are replaced and the outside folder is untouched", async () => {
    const outside = mkdtempSync(join(tmpdir(), "hitch-skills-shared-"));
    try {
      writeFileSync(join(outside, "SKILL.md"), skill("0.0.0-old"));
      for (const dir of [".agents/skills", ".claude/skills"]) {
        mkdirSync(join(cwd, dir), { recursive: true });
        symlinkSync(outside, join(cwd, dir, "hitch-app"));
      }

      const r = await hitch(["skills", "sync"]);

      expect(r.code).toBe(0);
      expect(r.out).toContain(
        `Updated hitch-app from 0.0.0-old to ${sdkVersion} in .agents/skills and .claude/skills`,
      );
      for (const dir of [".agents/skills", ".claude/skills"]) {
        expect(readFileSync(join(cwd, dir, "hitch-app", "SKILL.md"), "utf8")).toBe(
          readFileSync(join(sdkDir, "skills", "hitch-app", "SKILL.md"), "utf8"),
        );
      }
      expect(readFileSync(join(outside, "SKILL.md"), "utf8")).toBe(skill("0.0.0-old"));
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("with .claude/skills a link to ../.agents/skills and the .agents copy a link outside, every skill is installed once", async () => {
    const outside = mkdtempSync(join(tmpdir(), "hitch-skills-shared-"));
    try {
      writeFileSync(join(outside, "SKILL.md"), skill("0.0.0-old"));
      mkdirSync(join(cwd, ".agents", "skills"), { recursive: true });
      symlinkSync(outside, join(cwd, ".agents", "skills", "hitch-app"));
      mkdirSync(join(cwd, ".claude"), { recursive: true });
      symlinkSync("../.agents/skills", join(cwd, ".claude", "skills"));

      const r = await hitch(["skills", "sync"]);

      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      expect(r.out.split("\n").filter((l) => l !== "")).toEqual(
        shipped.map((name) =>
          name === "hitch-app"
            ? `Updated hitch-app from 0.0.0-old to ${sdkVersion} in .agents/skills and .claude/skills`
            : `Added ${name} ${sdkVersion} in .agents/skills and .claude/skills`,
        ),
      );
      for (const name of shipped) {
        expect(readFileSync(join(cwd, ".claude", "skills", name, "SKILL.md"), "utf8")).toBe(
          readFileSync(join(sdkDir, "skills", name, "SKILL.md"), "utf8"),
        );
      }
      expect(lstatSync(join(cwd, ".claude", "skills")).isSymbolicLink()).toBe(true);
      expect(readFileSync(join(outside, "SKILL.md"), "utf8")).toBe(skill("0.0.0-old"));
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("refuses a target that is a link to the SDK's own skills folder, touching nothing", async () => {
    const own = join(sdkDir, "skills", "hitch-app");
    const before = readFileSync(join(own, "SKILL.md"), "utf8");
    mkdirSync(join(cwd, ".agents", "skills"), { recursive: true });
    const link = join(cwd, ".agents", "skills", "hitch-app");
    symlinkSync(own, link);

    const r = await hitch(["skills", "sync"]);

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain(link);
    expect(r.err).toContain("remove the link");
    expect(readFileSync(join(own, "SKILL.md"), "utf8")).toBe(before);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(existsSync(join(cwd, ".claude"))).toBe(false);
  });

  it("a failure partway leaves no skill deleted and says hitch skills sync failed:", async () => {
    seed(".agents/skills", "hitch-app", "0.0.1", "stale.md");
    seed(".claude/skills", "hitch-app", "0.0.1", "stale.md");
    const readOnly = join(cwd, ".claude", "skills");
    chmodSync(readOnly, 0o555);
    try {
      const r = await hitch(["skills", "sync"]);

      expect(r.code).toBe(1);
      expect(r.err.startsWith("hitch skills sync failed:")).toBe(true);
      for (const dir of [".agents/skills", ".claude/skills"]) {
        expect(existsSync(join(cwd, dir, "hitch-app", "SKILL.md")), dir).toBe(true);
      }
      // All old or all new: the two copies agree.
      expect(readFileSync(join(cwd, ".agents/skills/hitch-app/SKILL.md"), "utf8")).toBe(
        readFileSync(join(cwd, ".claude/skills/hitch-app/SKILL.md"), "utf8"),
      );
      expect(existsSync(join(cwd, ".agents/skills/hitch-app/stale.md"))).toBe(
        existsSync(join(cwd, ".claude/skills/hitch-app/stale.md")),
      );
    } finally {
      chmodSync(readOnly, 0o755);
    }
  });
});

describe("skill versions (S5)", () => {
  it("readSkillVersion reads metadata.hitch-sdk-version, or null when absent", () => {
    expect(readSkillVersion(skill("1.2.3-alpha.0"))).toBe("1.2.3-alpha.0");
    expect(readSkillVersion("---\nname: x\n---\nbody\n")).toBeNull();
  });

  it("skillVersionWarnings names each project skill from another version", () => {
    seed(".agents/skills", "hitch-app", "0.0.1");
    seed(".claude/skills", "hitch-app", "0.0.2");

    const warnings = skillVersionWarnings({ cwd, sdkVersion: "0.0.3" });

    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toBe(
      'The hitch-app skill in .agents/skills is for @hitchapps/sdk 0.0.1, but 0.0.3 is installed. Run "hitch skills sync" to update it.',
    );
    expect(warnings[1]).toContain("in .claude/skills is for @hitchapps/sdk 0.0.2");
    expect(skillVersionWarnings({ cwd, sdkVersion: "0.0.1" })).toHaveLength(1);
    expect(skillVersionWarnings({ cwd: join(cwd, "none"), sdkVersion: "0.0.1" })).toEqual([]);
  });
});
