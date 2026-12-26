// T8a of odd/tasks/developer-experience.md (S7), moved here by T7g: `hitch init <folder> --template quiz|game|form`.
// The argument tests are the old scaffolder's, adapted to `parseInitArgs`; the `run(["init", …])` tests are T7g's.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { capture } from "../../test/fixtures/cli-project";
import { RESERVED_APP_NAMES } from "../server/contract";
import { run } from "./index";
import { INIT_USAGE, parseInitArgs } from "./init";

describe("parseInitArgs (S7)", () => {
  it("reads the folder and --template", () => {
    expect(parseInitArgs(["my-quiz", "--template", "quiz"])).toEqual({
      kind: "ok",
      dir: "my-quiz",
      template: "quiz",
    });
    expect(parseInitArgs(["--template", "quiz", "my-quiz"])).toEqual({
      kind: "ok",
      dir: "my-quiz",
      template: "quiz",
    });
  });

  it("leaves a missing folder or template as null, for init to ask for on a terminal", () => {
    expect(parseInitArgs([])).toEqual({ kind: "ok", dir: null, template: null });
    expect(parseInitArgs(["my-quiz"])).toEqual({ kind: "ok", dir: "my-quiz", template: null });
    expect(parseInitArgs(["--template", "quiz"])).toEqual({
      kind: "ok",
      dir: null,
      template: "quiz",
    });
  });

  it("refuses an unknown template with a usage message that names the templates", () => {
    const outcome = parseInitArgs(["my-quiz", "--template", "nope"]);

    expect(outcome.kind).toBe("usage");
    if (outcome.kind === "usage") {
      expect(outcome.message).toContain("nope");
      expect(outcome.message).toContain("quiz");
      expect(outcome.message).toContain("game");
      expect(outcome.message).toContain("form");
      expect(outcome.message.endsWith(INIT_USAGE)).toBe(true);
    }
  });

  it("accepts the game template", () => {
    expect(parseInitArgs(["my-game", "--template", "game"])).toEqual({
      kind: "ok",
      dir: "my-game",
      template: "game",
    });
  });

  it("accepts the form template", () => {
    expect(parseInitArgs(["my-form", "--template", "form"])).toEqual({
      kind: "ok",
      dir: "my-form",
      template: "form",
    });
  });

  it("accepts --template=<name>", () => {
    expect(parseInitArgs(["my-quiz", "--template=quiz"])).toEqual({
      kind: "ok",
      dir: "my-quiz",
      template: "quiz",
    });
  });

  it("refuses an unknown option, and a --template without a value", () => {
    const unknown = parseInitArgs(["my-quiz", "--wat"]);
    expect(unknown.kind).toBe("usage");
    if (unknown.kind === "usage") {
      expect(unknown.message).toContain("--wat");
      expect(unknown.message.endsWith(INIT_USAGE)).toBe(true);
    }

    expect(parseInitArgs(["my-quiz", "--template"]).kind).toBe("usage");
  });

  it("refuses a second folder", () => {
    expect(parseInitArgs(["one", "two", "--template", "quiz"]).kind).toBe("usage");
  });

  it("answers --help and -h with the help outcome", () => {
    expect(parseInitArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseInitArgs(["my-quiz", "-h"])).toEqual({ kind: "help" });
  });
});

describe("INIT_USAGE (S7)", () => {
  it("names npx @hitchapps/sdk@next init, hitch init and the three templates", () => {
    expect(INIT_USAGE).toContain("npx @hitchapps/sdk@next init <folder> --template quiz");
    expect(INIT_USAGE).toContain("hitch init <folder> --template <quiz|game|form>");
    // The bare form needs the SDK installed: put npx before it elsewhere and npx fetches the unrelated
    // npm package hitch (T7g review, security N1).
    expect(INIT_USAGE).toContain(
      "hitch init <folder> --template <quiz|game|form>   (inside a project with @hitchapps/sdk installed)",
    );
    for (const template of ["quiz", "game", "form"]) {
      expect(INIT_USAGE).toContain(template);
    }
  });
});

describe("hitch init, through run() (T7g, S7)", () => {
  let scratch: string;
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), "hitch-init-"));
  });
  afterAll(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  const fresh = (): string => mkdtempSync(join(scratch, "cwd-"));
  const sdkVersion = (
    JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      version: string;
    }
  ).version;

  /** Runs `hitch init` with the answers a person would type, in order; `null` is no terminal. */
  async function init(cwd: string, args: string[], answers: string[] | null = null) {
    const io = capture();
    const questions: string[] = [];
    const queue = [...(answers ?? [])];
    const code = await run(["init", ...args], {
      cwd,
      ...io,
      stdinIsTTY: answers !== null,
      ask: async (question: string) => {
        questions.push(question);
        const answer = queue.shift();
        if (answer === undefined) throw new Error("This test ran out of answers.");
        return answer;
      },
    });
    return { code, out: io.out(), err: io.err(), questions };
  }

  it("on a terminal, hitch init asks for the folder, then the template, and creates the project", async () => {
    const cwd = fresh();

    const r = await init(cwd, [], ["  my-quiz ", " quiz "]);

    expect(r.questions).toEqual(["Folder (it names the app): ", "Template (quiz, game, form): "]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    const project = join(cwd, "my-quiz");
    expect(r.out).toContain(`Created my-quiz from the quiz template in ${project}.`);
    expect(existsSync(join(project, "hitch.json"))).toBe(true);
    expect(existsSync(join(project, ".agents/skills/hitch-app/SKILL.md"))).toBe(true);
    expect(existsSync(join(project, ".claude/skills/hitch-ci/SKILL.md"))).toBe(true);
    const manifest = JSON.parse(readFileSync(join(project, "package.json"), "utf8")) as {
      name: string;
      dependencies: Record<string, string>;
    };
    expect(manifest.name).toBe("my-quiz");
    expect(manifest.dependencies["@hitchapps/sdk"]).toBe(sdkVersion);
  });

  it("on a terminal, asks only for what the arguments leave out", async () => {
    const cwd = fresh();
    const onlyTemplate = await init(cwd, ["a-game"], ["game"]);
    expect(onlyTemplate.questions).toEqual(["Template (quiz, game, form): "]);
    expect(onlyTemplate.code).toBe(0);
    expect(existsSync(join(cwd, "a-game/hitch.json"))).toBe(true);

    const onlyFolder = await init(cwd, ["--template", "form"], ["a-form"]);
    expect(onlyFolder.questions).toEqual(["Folder (it names the app): "]);
    expect(onlyFolder.code).toBe(0);
    expect(existsSync(join(cwd, "a-form/hitch.json"))).toBe(true);

    const nothingMissing = await init(cwd, ["a-quiz", "--template", "quiz"], []);
    expect(nothingMissing.questions).toEqual([]);
    expect(nothingMissing.code).toBe(0);
  });

  it.each([
    [[], "Missing the folder and the template."],
    [["my-quiz"], "Missing the template."],
    [["--template", "quiz"], "Missing the folder."],
  ])(
    "without a terminal, hitch init %j exits 1 naming what is missing, with the usage on stderr",
    async (args, message) => {
      const cwd = fresh();

      const r = await init(cwd, args);

      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err).toBe(`${message}\n${INIT_USAGE}\n`);
      expect(r.questions).toEqual([]);
    },
  );

  it("without a terminal, hitch init with no folder and no template exits 1 naming both, with the usage on stderr", async () => {
    const r = await init(fresh(), []);

    expect(r.code).toBe(1);
    expect(r.err).toContain("Missing the folder and the template.");
    expect(r.err).toContain(INIT_USAGE);
    expect(r.out).toBe("");
  });

  it("on a terminal, an empty folder answer is Missing the folder. and nothing is created", async () => {
    const cwd = fresh();

    const r = await init(cwd, [], ["   ", "quiz"]);

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toBe(`Missing the folder.\n${INIT_USAGE}\n`);
    expect(existsSync(join(cwd, "hitch.json"))).toBe(false);
  });

  it('on a terminal, an unknown template answer is Unknown template "<x>". and nothing is created', async () => {
    const cwd = fresh();

    const r = await init(cwd, [], ["my-quiz", "nope"]);

    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toBe(`Unknown template "nope".\n${INIT_USAGE}\n`);
    expect(existsSync(join(cwd, "my-quiz"))).toBe(false);
  });

  it("a usage error (an unknown option, an unknown template, a second folder) is exit 1 with the usage on stderr and nothing on stdout", async () => {
    for (const args of [
      ["my-quiz", "--wat"],
      ["my-quiz", "--template", "nope"],
      ["one", "two", "--template", "quiz"],
      ["my-quiz", "--template"],
    ]) {
      const cwd = fresh();
      const r = await init(cwd, args, []);

      expect(r.code, args.join(" ")).toBe(1);
      expect(r.out, args.join(" ")).toBe("");
      expect(r.err, args.join(" ")).toContain(INIT_USAGE);
      expect(existsSync(join(cwd, "my-quiz")), args.join(" ")).toBe(false);
    }
  });

  it.each([["--help"], ["-h"]])(
    "hitch init %s prints INIT_USAGE on stdout and exits 0",
    async (flag) => {
      const cwd = fresh();

      const r = await init(cwd, [flag]);

      expect(r.code).toBe(0);
      expect(r.err).toBe("");
      expect(r.out).toContain(INIT_USAGE);
    },
  );

  it("refuses a folder name that isn't an app name, with the message worded for the folder and nothing on stdout", async () => {
    const cwd = fresh();
    for (const name of ["Bad_Name", RESERVED_APP_NAMES[0] as string]) {
      const r = await init(cwd, [name, "--template", "quiz"]);

      expect(r.code, name).toBe(1);
      expect(r.out, name).toBe("");
      expect(r.err, name).toContain(`The folder name "${name}" becomes the app name, and `);
      expect(existsSync(join(cwd, name)), name).toBe(false);
    }
  });

  it("refuses a folder that isn't empty, and a file, with nothing on stdout and the existing content untouched", async () => {
    const cwd = fresh();
    mkdirSync(join(cwd, "taken"));
    writeFileSync(join(cwd, "taken/keep.txt"), "mine");
    writeFileSync(join(cwd, "afile"), "mine");

    const full = await init(cwd, ["taken", "--template", "quiz"]);
    expect(full.code).toBe(1);
    expect(full.out).toBe("");
    expect(full.err).toBe(`${join(cwd, "taken")} isn't empty. Choose another folder.\n`);
    expect(readFileSync(join(cwd, "taken/keep.txt"), "utf8")).toBe("mine");
    expect(existsSync(join(cwd, "taken/hitch.json"))).toBe(false);

    const file = await init(cwd, ["afile", "--template", "quiz"]);
    expect(file.code).toBe(1);
    expect(file.out).toBe("");
    expect(file.err).toBe(
      `${join(cwd, "afile")} is a file, not a folder. Choose another folder.\n`,
    );
    expect(readFileSync(join(cwd, "afile"), "utf8")).toBe("mine");
  });

  it("prints next steps that run every hitch command from the app folder, never a bare npx hitch", async () => {
    const cwd = fresh();

    const r = await init(cwd, ["my-quiz", "--template", "quiz"]);

    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain("Next steps:");
    expect(r.out).toContain("  cd my-quiz\n");
    expect(r.out).toContain("  npm install\n");
    expect(r.out).toContain("  npm run dev");
    expect(r.out).toContain("npx --no-install hitch login");
    // "app folder": the README's term since L130, as the packed next-steps test asserts.
    expect(r.out).toContain("from the app folder");
    expect(r.out.indexOf("npx --no-install hitch login")).toBeLessThan(
      r.out.indexOf("npm run deploy"),
    );
    expect(r.out).toContain(".agents/skills and .claude/skills");
    expect(r.out).not.toMatch(/npx hitch/);
  });

  it("says that deploying needs hosting, which opens with production, between hitch dev and the deploy steps", async () => {
    // Until production opens (roadmap feature 12), which removes this line and this test.
    const cwd = fresh();

    const r = await init(cwd, ["my-quiz", "--template", "quiz"]);

    expect(r.code).toBe(0);
    const note = r.out.indexOf("\nDeploying needs hosting, which opens with production:\n");
    expect(note).toBeGreaterThan(r.out.indexOf("  npm run dev"));
    expect(note).toBeLessThan(r.out.indexOf("npx --no-install hitch login"));
    expect(note).toBeLessThan(r.out.indexOf("npm run deploy"));
  });

  it("quotes the cd path when it has a space, and leaves cd out for the current folder", async () => {
    const cwd = fresh();
    const spaced = await init(cwd, ["with space/my-quiz", "--template", "quiz"]);
    expect(spaced.code).toBe(0);
    expect(spaced.out).toContain('  cd "with space/my-quiz"\n');

    const empty = join(cwd, "dot-app");
    mkdirSync(empty);
    const here = await init(empty, [".", "--template", "game"]);
    expect(here.code).toBe(0);
    expect(here.out).toContain("Created dot-app from the game template");
    expect(here.out).not.toMatch(/^ {2}cd /m);
    expect(existsSync(join(empty, "hitch.json"))).toBe(true);
  });

  it("an unexpected multi-line error prints whole after hitch init failed:, with exit 1 and nothing on stdout", async () => {
    const io = capture();

    const code = await run(["init"], {
      cwd: fresh(),
      ...io,
      stdinIsTTY: true,
      ask: () => Promise.reject(new Error("the terminal closed\nsecond line")),
    });

    expect(code).toBe(1);
    expect(io.out()).toBe("");
    expect(io.err()).toBe("hitch init failed: the terminal closed\nsecond line\n");
  });

  it("hitch --help lists the init row in the command column, with the three templates", async () => {
    const io = capture();

    const code = await run(["--help"], { cwd: process.cwd(), ...io });

    expect(code).toBe(0);
    expect(io.err()).toBe("");
    const commands = io.out().split("\nCommands:\n")[1]?.split("\n\n")[0] ?? "";
    const row =
      /^ {2}init <folder> +Create an app from a template \(--template quiz, game or form\)$/m;
    expect(commands).toMatch(row);
    // The description starts in the same column as the other rows' (26 characters after the two spaces).
    const line = commands.split("\n").find((l) => l.startsWith("  init <folder>")) as string;
    const login = commands.split("\n").find((l) => l.startsWith("  login")) as string;
    expect(line.indexOf("Create an app")).toBe(login.indexOf("Sign in with GitHub"));
  });
});
