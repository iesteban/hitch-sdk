import { execFileSync } from "node:child_process";
import { deployManifestSchema } from "../server/contract-api";

/** A git call that hangs (a stuck credential helper, a huge repository) gives no git fields. */
const GIT_TIMEOUT_MS = 5000;

/** What `hitch deploy` sends about the folder's git state. `branch` is absent on a detached HEAD. */
export type GitInfo = { commit: string; branch?: string; dirty: boolean };

/** Runs `git <args>` in `cwd` and answers its trimmed-free stdout, or `null` when it fails. */
export type RunGit = (args: readonly string[], cwd: string) => string | null;

const runGit: RunGit = (args, cwd) => {
  try {
    return execFileSync("git", [...args], {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
};

/**
 * The commit, branch and dirty state of the git repository holding `cwd`, or `null` outside one
 * (also with no commit yet, or when git isn't installed). The build's `.hitch/` never counts as a change.
 */
export function readGitInfo(cwd: string, run: RunGit = runGit): GitInfo | null {
  try {
    const commit = run(["rev-parse", "HEAD"], cwd)?.trim();
    if (!commit) return null;
    const status = run(
      // Explicit, so a `status.showUntrackedFiles=no` setting can't hide files the bundle includes.
      ["status", "--porcelain", "--untracked-files=normal", "--", ".", ":(exclude).hitch"],
      cwd,
    );
    if (status === null) return null;
    const named = run(["symbolic-ref", "--short", "-q", "HEAD"], cwd)?.trim();
    // A branch name the API would refuse is left out, so it can't fail the whole deploy.
    const branch = deployManifestSchema.shape.branch.safeParse(named).success ? named : undefined;
    return { commit, ...(branch ? { branch } : {}), dirty: status.trim() !== "" };
  } catch {
    return null;
  }
}
