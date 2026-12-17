import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeFetch, jsonResponse, type Scratch, scratch } from "../../test/fixtures/cli-api";
import { capture, createProject, type Project } from "../../test/fixtures/cli-project";
import { type RunGit, readGitInfo } from "./git";
import { run } from "./index";

const TOKEN = "test-deploy-token-value";
const SHA = "0123456789abcdef0123456789abcdef01234567";

let project: Project;
let s: Scratch;
beforeEach(() => {
  project = createProject();
  s = scratch();
});
afterEach(() => {
  project.remove();
  s.remove();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } },
  ).trim();

async function deployManifest(): Promise<Record<string, unknown>> {
  const io = capture();
  const fake = fakeFetch(() =>
    jsonResponse(201, {
      url: "https://hello.hitchhub.org/mcp",
      deploymentId: "dep-1",
      previousAuth: null,
    }),
  );
  const code = await run(["deploy"], {
    ...io,
    cwd: project.dir,
    env: s.env({ HITCH_TOKEN: TOKEN }),
    fetch: fake.fetch,
  });
  expect(code, io.err()).toBe(0);
  const init = fake.calls[0]?.init as RequestInit;
  const form = await new Request("http://hitch.test/", {
    method: "POST",
    headers: init.headers ?? {},
    body: init.body as NonNullable<RequestInit["body"]>,
  }).formData();
  expect(io.err()).toBe("");
  return JSON.parse(await (form.get("manifest") as File).text());
}

describe("hitch deploy and git (S12)", { timeout: 60_000 }, () => {
  it("deploy sends commit, branch and dirty inside a git repository and none outside", async () => {
    // Outside a repository (the scratch project is under the OS temp dir): no fields, no output.
    const outside = await deployManifest();
    expect(outside).not.toHaveProperty("commit");
    expect(outside).not.toHaveProperty("branch");
    expect(outside).not.toHaveProperty("dirty");

    // Inside a clean repository on a branch.
    project.write(".gitignore", "node_modules\n.hitch\n");
    git(project.dir, "init", "-q", "-b", "feature/x");
    git(project.dir, "add", "-A");
    git(project.dir, "commit", "-q", "-m", "first");
    const head = git(project.dir, "rev-parse", "HEAD");
    const clean = await deployManifest();
    expect(clean).toMatchObject({ commit: head, branch: "feature/x", dirty: false });
    expect(clean.name).toBe("hello");

    // An uncommitted change makes it dirty; the build's .hitch/ alone never does.
    writeFileSync(join(project.dir, "src", "notes.txt"), "change");
    const dirty = await deployManifest();
    expect(dirty).toMatchObject({ commit: head, dirty: true });
  });

  it("a detached HEAD sends the commit without a branch", async () => {
    project.write(".gitignore", "node_modules\n");
    git(project.dir, "init", "-q", "-b", "main");
    git(project.dir, "add", "-A");
    git(project.dir, "commit", "-q", "-m", "first");
    git(project.dir, "checkout", "-q", "--detach");

    const manifest = await deployManifest();

    expect(manifest).toMatchObject({ commit: git(project.dir, "rev-parse", "HEAD"), dirty: false });
    expect(manifest).not.toHaveProperty("branch");
  });

  it("the build's .hitch/ folder alone does not make the folder dirty", async () => {
    project.write(".gitignore", "node_modules\n");
    git(project.dir, "init", "-q", "-b", "main");
    git(project.dir, "add", "-A");
    git(project.dir, "commit", "-q", "-m", "first");

    const manifest = await deployManifest();

    expect(manifest.dirty).toBe(false);
  });

  it("an unborn HEAD sends no git fields", async () => {
    git(project.dir, "init", "-q", "-b", "main");

    const manifest = await deployManifest();

    expect(manifest).not.toHaveProperty("commit");
    expect(manifest).not.toHaveProperty("dirty");
  });

  it("hitch build writes the same manifest.json inside a repository as before (no git fields)", async () => {
    project.write(".gitignore", "node_modules\n");
    git(project.dir, "init", "-q", "-b", "main");
    git(project.dir, "add", "-A");
    git(project.dir, "commit", "-q", "-m", "first");
    const io = capture();

    const code = await run(["build"], { ...io, cwd: project.dir });

    expect(code).toBe(0);
    const built = JSON.parse(
      readFileSync(join(project.dir, ".hitch", "build", "manifest.json"), "utf8"),
    );
    expect(built).not.toHaveProperty("commit");
    expect(built).not.toHaveProperty("dirty");
  });
});

describe("readGitInfo (S12)", () => {
  const answers =
    (map: Record<string, string | null>): RunGit =>
    (args) =>
      map[args.join(" ")] ?? null;
  const STATUS = "status --porcelain --untracked-files=normal -- . :(exclude).hitch";

  it("reads the commit, the branch and a clean status", () => {
    const calls: string[] = [];
    const run: RunGit = (args, cwd) => {
      calls.push(`${cwd}|${args.join(" ")}`);
      return answers({
        "rev-parse HEAD": `${SHA}\n`,
        "symbolic-ref --short -q HEAD": "main\n",
        [STATUS]: "",
      })(args, cwd);
    };

    expect(readGitInfo("/app", run)).toEqual({ commit: SHA, branch: "main", dirty: false });
    expect(calls).toContain("/app|rev-parse HEAD");
    expect(calls).toContain("/app|symbolic-ref --short -q HEAD");
    expect(calls).toContain(`/app|${STATUS}`);
  });

  it("is dirty when the status lists a change", () => {
    const run = answers({
      "rev-parse HEAD": SHA,
      "symbolic-ref --short -q HEAD": "main",
      [STATUS]: " M src/server.ts\n",
    });

    expect(readGitInfo("/app", run)).toEqual({ commit: SHA, branch: "main", dirty: true });
  });

  it("a detached HEAD has no branch", () => {
    const run = answers({ "rev-parse HEAD": SHA, [STATUS]: "" });

    const info = readGitInfo("/app", run);

    expect(info).toEqual({ commit: SHA, dirty: false });
    expect(info).not.toHaveProperty("branch");
  });

  it("answers null when rev-parse fails, and never throws", () => {
    expect(readGitInfo("/app", () => null)).toBeNull();
    expect(
      readGitInfo("/app", () => {
        throw new Error("git is not installed");
      }),
    ).toBeNull();
  });

  it("answers null when the status fails", () => {
    expect(readGitInfo("/app", answers({ "rev-parse HEAD": SHA }))).toBeNull();
  });

  it("a folder that is not in a repository answers null with the real git", () => {
    const dir = mkdtempSync(join(tmpdir(), "hitch-nogit-"));
    try {
      expect(readGitInfo(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an untracked file makes it dirty even when git is set to hide untracked files", () => {
    const dir = mkdtempSync(join(tmpdir(), "hitch-untracked-"));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: dir,
        stdio: "pipe",
      });
    try {
      git("init", "-q");
      writeFileSync(join(dir, "hitch.json"), "{}");
      git("add", "hitch.json");
      git("commit", "-q", "-m", "first");
      git("config", "status.showUntrackedFiles", "no");
      writeFileSync(join(dir, "extra.ts"), "export {};");

      expect(readGitInfo(dir)).toMatchObject({ dirty: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("readGitInfo: the 5 s timeout (S12)", () => {
  it("the default git runner gives every git call a timeout of 5000 ms", async () => {
    vi.resetModules();
    const execFileSync = vi.fn(() => "");
    vi.doMock("node:child_process", () => ({ execFileSync }));
    try {
      const { readGitInfo: read } = await import("./git");
      read("/app");
      expect(execFileSync).toHaveBeenCalled();
      for (const call of execFileSync.mock.calls as unknown[][]) {
        expect(call[0]).toBe("git");
        expect(call[2]).toMatchObject({ timeout: 5000 });
      }
    } finally {
      vi.doUnmock("node:child_process");
      vi.resetModules();
    }
  });

  it("a git call that times out gives no git fields, and the deploy goes on", async () => {
    vi.resetModules();
    vi.doMock("node:child_process", () => ({
      execFileSync: () => {
        throw Object.assign(new Error("spawnSync git ETIMEDOUT"), { code: "ETIMEDOUT" });
      },
    }));
    try {
      const { readGitInfo: read } = await import("./git");
      expect(read("/app")).toBeNull();
    } finally {
      vi.doUnmock("node:child_process");
      vi.resetModules();
    }
  });
});

describe("hitch deploy: a branch the server would refuse (S12)", () => {
  it.each([
    ["over 255 characters", `feature/${"x".repeat(250)}`],
    ["a C1 control character", "feature/\u0085x"],
  ])(
    "a branch name %s is dropped: commit and dirty are sent, branch is not",
    async (_n, branch) => {
      project.write(".gitignore", "node_modules\n.hitch\n");
      git(project.dir, "init", "-q", "-b", "main");
      git(project.dir, "add", "-A");
      git(project.dir, "commit", "-q", "-m", "first");
      git(project.dir, "branch", "-m", branch);

      const manifest = await deployManifest();

      expect(manifest).toMatchObject({
        commit: git(project.dir, "rev-parse", "HEAD"),
        dirty: false,
      });
      expect(manifest).not.toHaveProperty("branch");
    },
  );
});
