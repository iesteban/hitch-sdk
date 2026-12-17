import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { CliError } from "./errors";

/** The folders, relative to a project, that hold its copy of the SDK's skills. */
export const SKILL_DIRS = [".agents/skills", ".claude/skills"] as const;

/**
 * What syncing one skill did: `previous` is the version found before (the `.agents` copy's, else
 * `.claude`'s), and `unversioned` is set only when a folder existed but recorded no version.
 */
export type SkillSync = {
  name: string;
  previous: string | null;
  version: string;
  unversioned?: true;
};

/** `metadata.hitch-sdk-version` from a SKILL.md, or null when absent. */
export function readSkillVersion(skillMarkdown: string): string | null {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillMarkdown)?.[1] ?? "";
  const match = /^[ \t]+hitch-sdk-version:[ \t]*["']?([^"'\r\n]+?)["']?[ \t]*$/m.exec(front);
  return match?.[1] ?? null;
}

function readVersionAt(skillDir: string): string | null {
  const file = join(skillDir, "SKILL.md");
  return existsSync(file) ? readSkillVersion(readFileSync(file, "utf8")) : null;
}

/** The skills the SDK ships: direct subfolders of `<sdkRoot>/skills` that hold a SKILL.md. */
function shippedSkills(sdkRoot: string): string[] {
  const root = join(sdkRoot, "skills");
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, "SKILL.md")))
    .map((entry) => entry.name)
    .sort();
}

/** The real path of `path`, or of its nearest existing ancestor plus the rest when it is missing. */
function resolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(resolved(parent), basename(path));
  }
}

const present = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** Replaces `target` with the staged copy `staged`, removing the old one only once the new one is in. */
function swapIn(staged: string, target: string): void {
  if (!present(target)) {
    renameSync(staged, target);
    return;
  }
  if (lstatSync(target).isSymbolicLink()) {
    rmSync(target, { force: true });
    renameSync(staged, target);
    return;
  }
  const old = `${staged}-old`;
  renameSync(target, old);
  try {
    renameSync(staged, target);
  } catch (error) {
    renameSync(old, target);
    throw error;
  }
  rmSync(old, { recursive: true, force: true });
}

/**
 * Copies `<sdkRoot>/skills/<name>/` over the project's copies, replacing each one whole. Every copy
 * is staged beside its target first, so a failure leaves the old ones in place; a target that is
 * already the other copy (a link) is left alone.
 */
export function syncSkills(input: {
  cwd: string;
  sdkRoot: string;
  sdkVersion: string;
}): SkillSync[] {
  const names = shippedSkills(input.sdkRoot);
  const targetsOf = (name: string) => SKILL_DIRS.map((dir) => join(input.cwd, dir, name));
  // Refuse before touching anything: a target that is the SDK's own folder would be overwritten.
  for (const name of names) {
    const own = realpathSync(join(input.sdkRoot, "skills", name));
    for (const target of targetsOf(name)) {
      if (resolved(target) === own) {
        throw new CliError(
          `${target} is the SDK's own ${name} skill folder, reached through a link: remove the link and run "hitch skills sync" again.`,
        );
      }
    }
  }
  return names.map((name) => {
    const targets = targetsOf(name);
    const versions = targets.map(readVersionAt);
    const previous = versions.find((version) => version !== null) ?? null;
    const existed = targets.some(present);
    // A later target is skipped when it is the first target's own place, reached through a linked
    // parent folder or as a link to it; never when both are links to a third folder: the first
    // becomes a real folder, so the other must too.
    const first = targets[0] as string;
    const firstPlace = join(resolved(dirname(first)), basename(first));
    const toWrite = targets.filter(
      (target, index) =>
        index === 0 ||
        (resolved(target) !== firstPlace &&
          join(resolved(dirname(target)), basename(target)) !== firstPlace),
    );
    const source = join(input.sdkRoot, "skills", name);
    const staged: [string, string][] = [];
    try {
      for (const target of toWrite) {
        mkdirSync(dirname(target), { recursive: true });
        const copy = join(dirname(target), `.${name}.hitch-new`);
        rmSync(copy, { recursive: true, force: true });
        cpSync(source, copy, { recursive: true });
        staged.push([copy, target]);
      }
    } catch (error) {
      for (const [copy] of staged) rmSync(copy, { recursive: true, force: true });
      throw error;
    }
    for (const [copy, target] of staged) swapIn(copy, target);
    return {
      name,
      previous,
      version: input.sdkVersion,
      ...(existed && previous === null ? { unversioned: true as const } : {}),
    };
  });
}

/** One warning per project skill whose version differs from `sdkVersion`; [] when none. */
export function skillVersionWarnings(input: { cwd: string; sdkVersion: string }): string[] {
  const warnings: string[] = [];
  for (const dir of SKILL_DIRS) {
    const root = join(input.cwd, dir);
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const version = readVersionAt(join(root, entry.name));
      if (version !== null && version !== input.sdkVersion) {
        warnings.push(
          `The ${entry.name} skill in ${dir} is for @hitchapps/sdk ${version}, but ${input.sdkVersion} is installed. Run "hitch skills sync" to update it.`,
        );
      }
    }
  }
  return warnings;
}
