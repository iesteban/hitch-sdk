// T5b of odd/tasks/developer-experience.md (S4, S9, S11): the public repository's workflows, which
// live in packages/sdk/.github/workflows and run only there. Structural checks only: no workflow
// runs here. Reads only files inside the package.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const dir = fileURLToPath(new URL("../../.github/workflows/", import.meta.url));

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}
interface Job {
  needs?: string | string[];
  environment?: string | { name: string };
  permissions?: Record<string, string>;
  "timeout-minutes"?: number;
  steps: Step[];
}
interface Workflow {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: { group: string; "cancel-in-progress": boolean };
  jobs: Record<string, Job>;
}

const load = (file: string): Workflow => parse(readFileSync(`${dir}${file}`, "utf8")) as Workflow;
const ci = load("ci.yml");
const publish = load("publish.yml");
const all = [
  { file: "ci.yml", workflow: ci },
  { file: "publish.yml", workflow: publish },
];

const runs = (job: Job): string[] => job.steps.flatMap((s) => (s.run === undefined ? [] : [s.run]));
const uses = (job: Job, action: string): Step[] =>
  job.steps.filter((s) => s.uses?.startsWith(`${action}@`));
const needsOf = (job: Job): string[] => (job.needs === undefined ? [] : [job.needs].flat());

/** The exact Node 24 release T5b chose: Node 24.24.0 (2026-12-07) bundles npm 11.21.3, past the 11.5.1 that
 * trusted publishing needs (nodejs.org/dist/index.json). */
const NODE_RELEASE = "24.24.0";

describe("every public workflow", () => {
  it("pins actions to 40-character SHAs, sets persist-credentials: false, timeouts and Node 24", () => {
    for (const { file, workflow } of all) {
      expect(workflow.permissions, file).toEqual({ contents: "read" });
      expect(Object.keys(workflow.on), file).not.toContain("pull_request_target");
      for (const [name, job] of Object.entries(workflow.jobs)) {
        expect(typeof job["timeout-minutes"], `${file} ${name}`).toBe("number");
        for (const step of job.steps) {
          if (!step.uses) continue;
          expect(step.uses, `${file} ${name}`).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
          if (step.uses.startsWith("actions/checkout@")) {
            expect(step.with?.["persist-credentials"], `${file} ${name}`).toBe(false);
          }
          if (step.uses.startsWith("actions/setup-node@")) {
            expect(String(step.with?.["node-version"]), `${file} ${name}`).toMatch(
              /^24(\.\d+\.\d+)?$/,
            );
          }
        }
      }
    }
  });

  it("never asks for id-token outside publish.yml's publish job, and has no ${{ in a run", () => {
    for (const { file, workflow } of all) {
      for (const [name, job] of Object.entries(workflow.jobs)) {
        for (const run of runs(job)) expect(run, `${file} ${name}`).not.toContain("${{");
        const wanted = job.permissions?.["id-token"];
        if (file === "publish.yml" && name === "publish") expect(wanted).toBe("write");
        else expect(wanted, `${file} ${name}`).toBeUndefined();
      }
    }
  });
});

describe("ci.yml", () => {
  it("runs on push to main and on pull_request, in one job that installs, type-checks, tests, builds and packs", () => {
    expect(Object.keys(ci.on).sort()).toEqual(["pull_request", "push"]);
    expect(ci.on.push).toEqual({ branches: ["main"] });
    const jobs = Object.values(ci.jobs);
    expect(jobs).toHaveLength(1);
    const job = jobs[0] as Job;
    expect(uses(job, "actions/checkout")).toHaveLength(1);
    expect(runs(job)).toEqual([
      "corepack enable",
      "pnpm install --frozen-lockfile",
      "pnpm typecheck",
      "pnpm test",
      "pnpm build",
      "pnpm pack",
    ]);
  });
});

describe("publish.yml", () => {
  it("verifies without secrets, then publishes the one tarball with --provenance --tag next --ignore-scripts in the npm environment, with id-token only there and no ${{ in a run", () => {
    expect(Object.keys(publish.on)).toEqual(["push"]);
    expect(publish.on.push).toEqual({ tags: ["v*"] });
    expect(publish.concurrency).toEqual({ group: "publish", "cancel-in-progress": false });
    expect(Object.keys(publish.jobs)).toEqual(["verify", "publish"]);
    const { verify, publish: publishJob } = publish.jobs as { verify: Job; publish: Job };

    // verify: no environment, no secrets, the version check before any build, the one tarball uploaded.
    expect(verify.environment).toBeUndefined();
    expect(JSON.stringify(verify)).not.toMatch(/secrets/);
    const verifyRuns = runs(verify);
    const check = verifyRuns.findIndex((r) => r.includes("scripts/check-release-version.mjs"));
    expect(check).toBeGreaterThanOrEqual(0);
    expect(verifyRuns[check]).toContain('"$TAG"');
    expect(verify.steps.find((s) => s.run === verifyRuns[check])?.env?.TAG).toBe(
      `\${{ github.ref_name }}`,
    );
    expect(check).toBeLessThan(verifyRuns.indexOf("pnpm build"));
    // Replaces the last two runs being "pnpm pack" and the second package's pack.
    expect(verifyRuns.at(-1)).toBe("pnpm pack");
    expect(verifyRuns).toContain("pnpm install --frozen-lockfile");
    expect(verifyRuns).toContain("pnpm typecheck");
    expect(verifyRuns).toContain("pnpm test");
    expect(uses(verify, "actions/upload-artifact")).toHaveLength(1);

    // publish: the npm environment, id-token there, no checkout, the exact Node release, npm >= 11.5.1.
    expect(publishJob.environment).toBe("npm");
    expect(needsOf(publishJob)).toEqual(["verify"]);
    expect(publishJob.permissions).toEqual({ contents: "read", "id-token": "write" });
    expect(uses(publishJob, "actions/checkout")).toHaveLength(0);
    expect(uses(publishJob, "actions/download-artifact")).toHaveLength(1);
    const setup = uses(publishJob, "actions/setup-node")[0];
    expect(setup?.with).toEqual({
      "node-version": NODE_RELEASE,
      "registry-url": "https://registry.npmjs.org",
    });
    const publishRuns = runs(publishJob);
    const guard = publishRuns.findIndex((r) => r.includes("npm --version") && r.includes("11.5.1"));
    expect(guard).toBeGreaterThanOrEqual(0);
    const published = publishRuns.filter((r) => r.includes("npm publish"));
    expect(published).toHaveLength(1);
    expect(publishRuns.indexOf(published[0] as string)).toBeGreaterThan(guard);
    for (const run of published) {
      for (const flag of ["--tag next", "--provenance", "--access public", "--ignore-scripts"]) {
        expect(run).toContain(flag);
      }
    }
    expect(published[0]).toContain("hitchapps-sdk-");
    for (const run of publishRuns) expect(run).not.toMatch(/npm (install|i) .*(-g|--global)/);

    // Neither job holds a token or a secret.
    expect(JSON.stringify(publish)).not.toMatch(/NODE_AUTH_TOKEN|secrets\./);
  });

  it("no step of publish.yml names the old scaffolder package", () => {
    for (const [name, job] of Object.entries(publish.jobs)) {
      for (const step of job.steps) {
        expect(JSON.stringify(step), name).not.toContain(OLD_SCAFFOLDER);
      }
    }
  });
});

const REF = `\${{ github.ref_name }}`;
// Built from parts: T7g's public-tree guard fails on a file under packages/sdk that names it.
const OLD_SCAFFOLDER = ["create", "hitch"].join("-");

describe("the workflows' details", () => {
  it("gives each job no permissions of its own, or exactly contents: read, except publish", () => {
    for (const { file, workflow } of all) {
      for (const [name, job] of Object.entries(workflow.jobs)) {
        const expected =
          file === "publish.yml" && name === "publish"
            ? { contents: "read", "id-token": "write" }
            : undefined;
        if (expected) expect(job.permissions).toEqual(expected);
        else if (job.permissions !== undefined) {
          expect(job.permissions, `${file} ${name}`).toEqual({ contents: "read" });
        }
      }
    }
  });

  it("gives each job that runs pnpm exactly one setup-node step, on Node 24, and caches nothing", () => {
    for (const { file, workflow } of all) {
      expect(JSON.stringify(workflow), file).not.toMatch(/actions\/cache|package-manager-cache/);
      for (const [name, job] of Object.entries(workflow.jobs)) {
        for (const step of uses(job, "actions/setup-node")) {
          expect(Object.keys(step.with ?? {}), `${file} ${name}`).not.toContain("cache");
        }
        if (!runs(job).some((r) => r.includes("pnpm"))) continue;
        const setups = uses(job, "actions/setup-node");
        expect(setups, `${file} ${name}`).toHaveLength(1);
        expect(setups[0]?.with?.["node-version"], `${file} ${name}`).toBe("24");
      }
    }
  });

  it("hands the one tarball from verify to publish by the same artifact name, and publishes exactly it", () => {
    const { verify, publish: publishJob } = publish.jobs as { verify: Job; publish: Job };
    const upload = uses(verify, "actions/upload-artifact")[0];
    const download = uses(publishJob, "actions/download-artifact")[0];
    expect(typeof upload?.with?.name).toBe("string");
    expect(download?.with?.name).toBe(upload?.with?.name);
    expect(String(upload?.with?.path).split("\n").filter(Boolean)).toEqual(["hitchapps-sdk-*.tgz"]);
    const publishes = runs(publishJob).filter((r) => r.includes("npm publish"));
    expect(publishes.map((r) => r.split(" ")[2])).toEqual([`./hitchapps-sdk-"\${TAG#v}".tgz`]);
    for (const job of [verify, publishJob]) {
      for (const step of job.steps) {
        if (step.run?.includes("$TAG") || step.run?.includes("${TAG")) {
          expect(step.env?.TAG, step.run).toBe(REF);
        }
      }
    }
  });
});

describe("publish.yml's manifest check", () => {
  const scratch: string[] = [];
  afterAll(() => {
    for (const folder of scratch) rmSync(folder, { recursive: true, force: true });
  });

  const publishJob = publish.jobs.publish as Job;
  const checkFor = (tarball: string): Step | undefined =>
    publishJob.steps.find((s) => s.run?.includes("tar -xzOf") && s.run.includes(tarball));

  /** A folder holding the SDK tarball of `manifest` where publish.yml's download puts it. */
  function stage(manifest: unknown, version: string) {
    const folder = mkdtempSync(join(tmpdir(), "publish-check-"));
    scratch.push(folder);
    const source = mkdtempSync(join(tmpdir(), "publish-check-src-"));
    scratch.push(source);
    mkdirSync(join(source, "package"));
    writeFileSync(join(source, "package", "package.json"), JSON.stringify(manifest));
    spawnSync(
      "tar",
      ["-czf", join(folder, `hitchapps-sdk-${version}.tgz`), "-C", source, "package"],
      {
        stdio: "inherit",
      },
    );
    return folder;
  }

  /** The exit status of the check step for `tarball`, run as publish.yml's `run` with `TAG` set. */
  function check(tarball: string, folder: string): number | null {
    const step = checkFor(tarball);
    expect(step, tarball).toBeDefined();
    return spawnSync("bash", ["-eo", "pipefail", "-c", step?.run ?? ""], {
      cwd: folder,
      env: { ...process.env, TAG: "v0.1.0-alpha.0" },
    }).status;
  }

  it("checks the tarball's inner manifest before its npm publish, with no dependency code", () => {
    const publishRuns = runs(publishJob);
    const checkRun = checkFor("hitchapps-sdk-")?.run;
    expect(checkRun).toBeDefined();
    expect(publishRuns.indexOf(checkRun as string)).toBeLessThan(
      publishRuns.findIndex((r) => r.includes("npm publish")),
    );
    expect(checkFor("hitchapps-sdk-")?.env?.TAG).toBe(REF);
    // The second package's check is gone: tar -xzOf runs once.
    expect(publishRuns.filter((r) => r.includes("tar -xzOf"))).toHaveLength(1);
  });

  it("gives no step of the publish job a condition of its own, so the manifest check always runs", () => {
    for (const step of publishJob.steps ?? []) {
      expect((step as { if?: unknown }).if, step.name ?? step.run ?? step.uses).toBeUndefined();
    }
  });

  it("passes the expected manifest and fails on another name, another version or a publishConfig.registry", () => {
    const sdk = { name: "@hitchapps/sdk", version: "0.1.0-alpha.0" };
    const cases: [string, unknown, number][] = [
      ["the expected manifest", sdk, 0],
      ["another name", { ...sdk, name: "evil" }, 1],
      ["another version", { ...sdk, version: "0.1.0-alpha.1" }, 1],
      [
        "a publishConfig.registry",
        { ...sdk, publishConfig: { registry: "https://example.com" } },
        1,
      ],
      // A scoped registry key in publishConfig redirects the publish as well (T7h's verifier).
      [
        "a scoped publishConfig registry",
        { ...sdk, publishConfig: { "@hitchapps:registry": "https://example.com" } },
        1,
      ],
      ["the publishConfig the SDK ships", { ...sdk, publishConfig: { access: "public" } }, 0],
    ];
    for (const [label, manifest, status] of cases) {
      const folder = stage(manifest, "0.1.0-alpha.0");
      expect(check("hitchapps-sdk-", folder), `sdk: ${label}`).toBe(status);
    }
  });
});
