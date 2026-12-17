// T8a of odd/tasks/developer-experience.md (S7), moved here by T7g: `createProject` copies a template, names
// the app after the folder, pins the SDK to the version it runs from and copies the skills. Design: "`hitch init`
// and the templates (S7)".
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RESERVED_APP_NAMES } from "../server/contract";
import { createProject, isTemplate, TEMPLATES } from "./scaffold";

const sdkDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const VERSION = "9.8.7";

let scratch: string;
/** The SDK's own folder, which holds `templates/` and `skills/`: `sdkRoot()` in the workspace. */
const realAssets = sdkDir;

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "hitch-create-"));
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const fresh = (): string => mkdtempSync(join(scratch, "cwd-"));
const readJson = (file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
const names = (dir: string): string[] => readdirSync(dir).sort();

/**
 * Runs `hitch` through a runner that may fetch and run the unrelated npm package `hitch`: a bare
 * `npx hitch`, `npx -y hitch`, `npm exec hitch`, `pnpm dlx hitch`… `npx --no-install hitch` and
 * `npx @hitchapps/sdk@next` don't match.
 */
const FETCHING_HITCH =
  /\b(?:npx|bunx|npm\s+(?:exec|x)|(?:pnpm|yarn)\s+dlx)\s+(?:(?!--no-install\b|--no\b)-\S+\s+)*hitch\b/;

describe("TEMPLATES (T8a ships quiz, T8b adds game, T8c form)", () => {
  it("lists the quiz, game and form templates", () => {
    expect(TEMPLATES).toEqual(["quiz", "game", "form"]);
  });
});

describe("isTemplate (moved into scaffold.ts by T7g)", () => {
  it("is true for each template and false for anything else", () => {
    for (const template of TEMPLATES) {
      expect(isTemplate(template)).toBe(true);
    }
    for (const other of ["", "Quiz", "nope", "quiz "]) {
      expect(isTemplate(other), other).toBe(false);
    }
  });
});

describe("createProject (S7)", () => {
  it("creates a quiz app named after its folder, pinned to its own SDK version, with the skills in .agents and .claude and no .claude-plugin", () => {
    const cwd = fresh();

    const outcome = createProject(
      { sdkRoot: realAssets, sdkVersion: VERSION },
      { cwd, dir: "my-quiz", template: "quiz" },
    );

    const project = join(cwd, "my-quiz");
    expect(outcome).toEqual({ kind: "created", dir: project, name: "my-quiz", template: "quiz" });

    // hitch.json and createApp carry the folder's name.
    expect(readJson(join(project, "hitch.json"))).toMatchObject({
      name: "my-quiz",
      entry: "src/index.ts",
    });
    const entry = readFileSync(join(project, "src/index.ts"), "utf8");
    expect(entry.match(/createApp\(\{\s*name:\s*"my-quiz"/g)).toHaveLength(1);
    expect(entry).not.toMatch(/createApp\(\{\s*name:\s*"quiz"/);

    // package.json: the name, and the SDK pinned to exactly the SDK's version.
    const manifest = readJson(join(project, "package.json")) as {
      name: string;
      dependencies: Record<string, string>;
    };
    expect(manifest.name).toBe("my-quiz");
    expect(manifest.dependencies["@hitchapps/sdk"]).toBe(VERSION);

    // The files the template teaches with.
    for (const file of [
      "AGENTS.md",
      "README.md",
      "tsconfig.server.json",
      "tsconfig.widget.json",
      "src/index.ts",
    ]) {
      expect(existsSync(join(project, file)), file).toBe(true);
    }
    expect(readdirSync(join(project, "widgets")).some((f) => f.endsWith(".tsx"))).toBe(true);

    // npm leaves a package's .gitignore out, so the template stores _gitignore and the copy renames it.
    expect(existsSync(join(project, ".gitignore"))).toBe(true);
    expect(existsSync(join(project, "_gitignore"))).toBe(false);

    // Every skill, in both folders; skills/.claude-plugin holds no SKILL.md, so it is not a skill.
    for (const folder of [".agents/skills", ".claude/skills"]) {
      const skills = names(join(project, folder));
      expect(skills, folder).toEqual(["hitch-app", "hitch-ci"]);
      for (const skill of skills) {
        expect(existsSync(join(project, folder, skill, "SKILL.md")), `${folder}/${skill}`).toBe(
          true,
        );
      }
    }
    expect(existsSync(join(project, ".agents/skills/.claude-plugin"))).toBe(false);
    expect(existsSync(join(project, ".claude/skills/.claude-plugin"))).toBe(false);
    expect(existsSync(join(project, ".claude-plugin"))).toBe(false);

    // Nothing is installed and no test or dependency folder is copied.
    expect(existsSync(join(project, "node_modules"))).toBe(false);
    expect(existsSync(join(project, "test"))).toBe(false);
  });

  it("creates a game app named after its folder, with the game's server and card and the app's name in createApp", () => {
    const cwd = fresh();

    const outcome = createProject(
      { sdkRoot: realAssets, sdkVersion: VERSION },
      { cwd, dir: "my-game", template: "game" },
    );

    const project = join(cwd, "my-game");
    expect(outcome).toEqual({ kind: "created", dir: project, name: "my-game", template: "game" });
    expect(readJson(join(project, "hitch.json"))).toMatchObject({
      name: "my-game",
      entry: "src/index.ts",
    });
    const entry = readFileSync(join(project, "src/index.ts"), "utf8");
    expect(entry.match(/createApp\(\{\s*name:\s*"my-game"/g)).toHaveLength(1);
    expect(entry).toContain("make_guess");
    expect(readFileSync(join(project, ".gitignore"), "utf8")).toContain(".dev.vars*");
    expect(existsSync(join(project, "widgets/game.tsx"))).toBe(true);
    const manifest = readJson(join(project, "package.json")) as {
      name: string;
      dependencies: Record<string, string>;
    };
    expect(manifest.name).toBe("my-game");
    expect(manifest.dependencies["@hitchapps/sdk"]).toBe(VERSION);
    expect(names(join(project, ".agents/skills"))).toEqual(["hitch-app", "hitch-ci"]);
    expect(existsSync(join(project, "test"))).toBe(false);
    expect(existsSync(join(project, "node_modules"))).toBe(false);
  });

  it("creates a form app named after its folder, with the form's server and card and the app's name in createApp", () => {
    const cwd = fresh();

    const outcome = createProject(
      { sdkRoot: realAssets, sdkVersion: VERSION },
      { cwd, dir: "my-form", template: "form" },
    );

    const project = join(cwd, "my-form");
    expect(outcome).toEqual({ kind: "created", dir: project, name: "my-form", template: "form" });
    expect(readJson(join(project, "hitch.json"))).toMatchObject({
      name: "my-form",
      entry: "src/index.ts",
    });
    const entry = readFileSync(join(project, "src/index.ts"), "utf8");
    expect(entry.match(/createApp\(\{\s*name:\s*"my-form"/g)).toHaveLength(1);
    expect(entry).toContain("submit_form");
    expect(readFileSync(join(project, ".gitignore"), "utf8")).toContain(".dev.vars*");
    expect(existsSync(join(project, "widgets/form.tsx"))).toBe(true);
    const manifest = readJson(join(project, "package.json")) as {
      name: string;
      dependencies: Record<string, string>;
    };
    expect(manifest.name).toBe("my-form");
    expect(manifest.dependencies["@hitchapps/sdk"]).toBe(VERSION);
    expect(names(join(project, ".agents/skills"))).toEqual(["hitch-app", "hitch-ci"]);
    expect(existsSync(join(project, "test"))).toBe(false);
    expect(existsSync(join(project, "node_modules"))).toBe(false);
  });

  it("a created project's README runs hitch commands as npx --no-install hitch, never a bare npx hitch", () => {
    for (const template of TEMPLATES) {
      const cwd = fresh();

      createProject({ sdkRoot: realAssets, sdkVersion: VERSION }, { cwd, dir: "my-app", template });

      const readme = readFileSync(join(cwd, "my-app", "README.md"), "utf8");
      expect(readme, template).toContain("npx --no-install hitch login");
      expect(readme, template).not.toMatch(FETCHING_HITCH);
    }
  });

  it("names the app after the last segment of a nested folder", () => {
    const cwd = fresh();
    mkdirSync(join(cwd, "apps"));

    const outcome = createProject(
      { sdkRoot: realAssets, sdkVersion: VERSION },
      { cwd, dir: "apps/trivia-night", template: "quiz" },
    );

    expect(outcome).toMatchObject({ kind: "created", name: "trivia-night" });
    expect(readJson(join(cwd, "apps/trivia-night/hitch.json")).name).toBe("trivia-night");
  });

  it.each([
    ["uppercase letters", "My_App"],
    ["a leading hyphen", "-quiz"],
    ["a trailing hyphen", "quiz-"],
    ["a space", "my quiz"],
    ["hyphens in the third and fourth places", "ab--cd"],
    ["64 characters", "a".repeat(64)],
  ])(
    "refuses a folder named with %s as invalid_name, with a message worded for this command, and creates nothing",
    (_label, folder) => {
      const cwd = fresh();

      const outcome = createProject(
        { sdkRoot: realAssets, sdkVersion: VERSION },
        { cwd, dir: folder, template: "quiz" },
      );

      expect(outcome.kind).toBe("invalid_name");
      const message = (outcome as { message: string }).message;
      expect(
        message.startsWith(`The folder name ${JSON.stringify(folder)} becomes the app name, and `),
      ).toBe(true);
      expect(message).toContain("lowercase");
      expect(message.endsWith("Choose a folder name like my-quiz.")).toBe(true);
      // The app name rule's own advice is for hitch.json, which this command writes.
      expect(message).not.toMatch(/hitch\.json|Rename it/);
      expect(names(cwd)).toEqual([]);
    },
  );

  it.each(RESERVED_APP_NAMES.slice(0, 3))(
    "refuses the reserved name %s like an invalid one, in the same words, and creates nothing",
    (folder) => {
      const cwd = fresh();

      const outcome = createProject(
        { sdkRoot: realAssets, sdkVersion: VERSION },
        { cwd, dir: folder, template: "quiz" },
      );

      expect(outcome.kind).toBe("invalid_name");
      const message = (outcome as { message: string }).message;
      expect(
        message.startsWith(`The folder name ${JSON.stringify(folder)} becomes the app name, and `),
      ).toBe(true);
      expect(message).toContain("reserved");
      expect(message.endsWith("Choose a folder name like my-quiz.")).toBe(true);
      expect(message).not.toMatch(/hitch\.json|Rename it/);
      expect(names(cwd)).toEqual([]);
    },
  );

  it.each([
    ["quiz", "My_App", "lowercase", "my-quiz"],
    ["game", "My_App", "lowercase", "my-game"],
    ["form", "My_App", "lowercase", "my-form"],
    ["quiz", RESERVED_APP_NAMES[0] as string, "reserved", "my-quiz"],
    ["game", RESERVED_APP_NAMES[0] as string, "reserved", "my-game"],
    ["form", RESERVED_APP_NAMES[0] as string, "reserved", "my-form"],
  ] as const)(
    "a refused folder name for the %s template (%s) suggests a folder named after the template",
    (template, folder, reason, suggestion) => {
      const cwd = fresh();

      const outcome = createProject(
        { sdkRoot: realAssets, sdkVersion: VERSION },
        { cwd, dir: folder, template },
      );

      expect(outcome.kind).toBe("invalid_name");
      const message = (outcome as { message: string }).message;
      expect(message).toContain(reason);
      expect(message.endsWith(`Choose a folder name like ${suggestion}.`)).toBe(true);
      for (const other of ["my-quiz", "my-game", "my-form"].filter((n) => n !== suggestion)) {
        expect(message).not.toContain(other);
      }
      expect(names(cwd)).toEqual([]);
    },
  );

  it("refuses a regular file at the target, leaves it as it was and creates nothing else", () => {
    const cwd = fresh();
    writeFileSync(join(cwd, "my-quiz"), "i am a file");

    const outcome = createProject(
      { sdkRoot: realAssets, sdkVersion: VERSION },
      { cwd, dir: "my-quiz", template: "quiz" },
    );

    expect(outcome.kind).not.toBe("created");
    expect(readFileSync(join(cwd, "my-quiz"), "utf8")).toBe("i am a file");
    expect(names(cwd)).toEqual(["my-quiz"]);
  });

  it("refuses a folder that exists and isn't empty as not_empty, and leaves it as it was", () => {
    const cwd = fresh();
    const dir = join(cwd, "taken");
    mkdirSync(dir);
    writeFileSync(join(dir, "notes.txt"), "mine");

    const outcome = createProject(
      { sdkRoot: realAssets, sdkVersion: VERSION },
      { cwd, dir: "taken", template: "quiz" },
    );

    expect(outcome).toEqual({ kind: "not_empty", dir });
    expect(names(dir)).toEqual(["notes.txt"]);
    expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("mine");
  });

  it("accepts a folder that exists and is empty", () => {
    const cwd = fresh();
    mkdirSync(join(cwd, "empty-one"));

    const outcome = createProject(
      { sdkRoot: realAssets, sdkVersion: VERSION },
      { cwd, dir: "empty-one", template: "quiz" },
    );

    expect(outcome).toMatchObject({ kind: "created", name: "empty-one" });
    expect(existsSync(join(cwd, "empty-one/hitch.json"))).toBe(true);
  });
});

describe("the real templates (T7j)", () => {
  // The new project's `npm install` runs no script of Hitch's. An allowlist, not a list of hooks:
  // npm runs more lifecycle scripts than the common four (prepublish, preprepare, postprepare,
  // dependencies), so naming the hooks would miss one (T7j review, security N1).
  it("no template's package.json declares an install-time script", () => {
    const allowed = ["build", "deploy", "dev", "typecheck"];
    for (const template of TEMPLATES) {
      const pkg = readJson(join(sdkDir, "templates", template, "package.json"));
      const scripts = Object.keys((pkg.scripts ?? {}) as Record<string, unknown>);
      expect(scripts.length, template).toBeGreaterThan(0);
      for (const script of scripts) {
        expect(allowed, `${template}: ${script}`).toContain(script);
      }
    }
  });

  // Nothing a template ships is left out: every tracked file but top-level test/ reaches the project.
  // A fixed list, not `git ls-files`: the public mirror's check job runs these tests in a copy that
  // isn't a git repository (T7j review, security). A file a template adds joins its list here.
  it("copies every file each template ships, with _gitignore as .gitignore", () => {
    const shared = [
      "AGENTS.md",
      "README.md",
      "_gitignore",
      "hitch.json",
      "package.json",
      "src/index.ts",
      "tsconfig.server.json",
      "tsconfig.widget.json",
    ];
    for (const template of TEMPLATES) {
      const cwd = fresh();
      createProject({ sdkRoot: realAssets, sdkVersion: VERSION }, { cwd, dir: "my-app", template });
      for (const path of [...shared, `widgets/${template}.tsx`]) {
        const copied = path === "_gitignore" ? ".gitignore" : path;
        expect(existsSync(join(cwd, "my-app", copied)), `${template}: ${path}`).toBe(true);
      }
    }
  });
});

describe("what createProject copies and rewrites, with a template of its own", () => {
  /** An assets folder with one template, so the rules can be pinned without the real quiz. */
  function fakeAssets(source: string, extra: Record<string, string> = {}): string {
    const assets = fresh();
    const template = join(assets, "templates", "quiz");
    mkdirSync(join(template, "src"), { recursive: true });
    mkdirSync(join(template, "test"));
    mkdirSync(join(template, "node_modules/dep"), { recursive: true });
    writeFileSync(
      join(template, "hitch.json"),
      JSON.stringify({ name: "quiz", entry: "src/index.ts" }),
    );
    writeFileSync(
      join(template, "package.json"),
      JSON.stringify({
        name: "quiz",
        version: "0.0.0",
        dependencies: { "@hitchapps/sdk": "0.0.0", react: "19.0.0" },
      }),
    );
    writeFileSync(join(template, "src/index.ts"), source);
    writeFileSync(join(template, "_gitignore"), ".env*\n");
    writeFileSync(join(template, "test/quiz.test.ts"), "// not copied");
    writeFileSync(join(template, "node_modules/dep/index.js"), "// not copied");
    for (const [file, content] of Object.entries(extra)) {
      mkdirSync(dirname(join(assets, file)), { recursive: true });
      writeFileSync(join(assets, file), content);
    }
    mkdirSync(join(assets, "skills/one"), { recursive: true });
    writeFileSync(join(assets, "skills/one/SKILL.md"), "---\nname: one\n---\n");
    return assets;
  }

  const ENTRY = `import { createApp } from "@hitchapps/sdk/server";\nconst app = createApp({ name: "quiz" });\nexport default app;\n`;

  it("copies the template without test/ and node_modules/, renames _gitignore, keeps the other dependencies and rewrites only the name and the SDK pin", () => {
    const assets = fakeAssets(ENTRY);
    const cwd = fresh();

    createProject({ sdkRoot: assets, sdkVersion: VERSION }, { cwd, dir: "pup", template: "quiz" });

    const project = join(cwd, "pup");
    expect(names(project).filter((n) => !n.startsWith("."))).toEqual([
      "hitch.json",
      "package.json",
      "src",
    ]);
    expect(readFileSync(join(project, ".gitignore"), "utf8")).toBe(".env*\n");
    expect(existsSync(join(project, "_gitignore"))).toBe(false);
    expect(readJson(join(project, "package.json"))).toEqual({
      name: "pup",
      version: "0.0.0",
      dependencies: { "@hitchapps/sdk": VERSION, react: "19.0.0" },
    });
    expect(readFileSync(join(project, "src/index.ts"), "utf8")).toBe(
      ENTRY.replace('name: "quiz"', 'name: "pup"'),
    );
    expect(existsSync(join(project, ".agents/skills/one/SKILL.md"))).toBe(true);
    expect(existsSync(join(project, ".claude/skills/one/SKILL.md"))).toBe(true);
  });

  // T7j (A3; L117, security-reviewer N3): a stray local file in a template (a secret, a build, the
  // CLI's state) never reaches a new project. Placeholder content only, never a real secret.
  it("leaves node_modules, test, .dev.vars*, .env*, .hitch and dist out of the copy", () => {
    const stray = [
      ".dev.vars",
      ".dev.vars.staging",
      // Any name that starts like a secret file, as `.dev.vars*` and `.env*` say, in any case
      // (T7j review, security B1): direnv, editor backups, a dash or an underscore.
      ".dev.vars~",
      ".dev.vars-old",
      ".env",
      ".env.local",
      ".envrc",
      ".env~",
      ".env_backup",
      ".ENV.local",
      ".hitch/state.json",
      "dist/index.js",
      "Dist/index.js",
      "node_modules/x/index.js",
    ];
    // Names close to a left-out one, which are the template's own code and are copied (T7j review, TDD).
    const nearMisses = [
      "src/distance.ts",
      "src/dist-helpers.ts",
      "src/foo.env.ts",
      "src/environment.ts",
      "src/.hitchrc",
      "src/my.dev.vars.ts",
    ];
    const extra: Record<string, string> = { "templates/quiz/src/widget/card.tsx": "// copied" };
    for (const file of stray) {
      extra[`templates/quiz/${file}`] = "PLACEHOLDER=1\n";
      extra[`templates/quiz/src/${file}`] = "PLACEHOLDER=1\n";
    }
    for (const file of nearMisses) extra[`templates/quiz/${file}`] = "// copied";
    // test/ is left out at the top only, as before: a nested test/ folder is the template's own code.
    extra["templates/quiz/test/a.test.ts"] = "// not copied";
    extra["templates/quiz/src/test/helper.ts"] = "// copied";
    const assets = fakeAssets(ENTRY, extra);
    const cwd = fresh();

    createProject({ sdkRoot: assets, sdkVersion: VERSION }, { cwd, dir: "pup", template: "quiz" });

    const project = join(cwd, "pup");
    for (const file of stray) {
      expect(existsSync(join(project, file)), file).toBe(false);
      expect(existsSync(join(project, "src", file)), `src/${file}`).toBe(false);
    }
    for (const folder of [".hitch", "dist", "node_modules", "test"]) {
      expect(existsSync(join(project, folder)), folder).toBe(false);
    }
    expect(readFileSync(join(project, "src/widget/card.tsx"), "utf8")).toBe("// copied");
    expect(readFileSync(join(project, "src/test/helper.ts"), "utf8")).toBe("// copied");
    for (const file of nearMisses) {
      expect(readFileSync(join(project, file), "utf8"), file).toBe("// copied");
    }
    expect(readFileSync(join(project, ".gitignore"), "utf8")).toBe(".env*\n");
    expect(existsSync(join(project, "hitch.json"))).toBe(true);
  });

  it.each([
    ["no createApp({ name })", `export default {};\n`],
    [
      "two createApp({ name }) calls",
      `import { createApp } from "@hitchapps/sdk/server";\ncreateApp({ name: "quiz" });\ncreateApp({ name: "quiz" });\n`,
    ],
  ])(
    "throws when src/index.ts has %s, as the single rewrite must find exactly one",
    (_label, source) => {
      const assets = fakeAssets(source);
      const cwd = fresh();

      expect(() =>
        createProject(
          { sdkRoot: assets, sdkVersion: VERSION },
          { cwd, dir: "pup", template: "quiz" },
        ),
      ).toThrow(/createApp/);
      // The rewrite runs before anything is written: no folder is left behind.
      expect(existsSync(join(cwd, "pup"))).toBe(false);
    },
  );
});
