// What `hitch init` does to the file system, with no process, prompt or network: copy a template, name the app
// after the folder, pin the SDK to the version it runs from and copy the skills. `init.ts` reads `io`.
// odd/tasks/developer-experience.md, ## Design, "`hitch init` and the templates (S7)".

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { isAppName, isReservedAppName } from "../server/contract";
import { syncSkills } from "./skills";

export type Template = "quiz" | "game" | "form";
/** T8a shipped "quiz", T8b "game" and T8c "form". */
export const TEMPLATES: readonly Template[] = ["quiz", "game", "form"];

export function isTemplate(value: string): value is Template {
  return (TEMPLATES as readonly string[]).includes(value);
}

export type CreateOutcome =
  | { kind: "created"; dir: string; name: string; template: Template }
  | { kind: "invalid_name"; message: string }
  | { kind: "not_empty"; dir: string }
  | { kind: "not_a_folder"; dir: string };

export interface CreateDeps {
  /** The SDK's folder, holding `templates/` and `skills/`: `sdkRoot()`. */
  sdkRoot: string;
  /** The SDK's version, which the new project pins exactly: `sdkVersion()`. */
  sdkVersion: string;
}

export interface CreateInput {
  cwd: string;
  dir: string;
  template: Template;
}

const ENTRY_FILE = "src/index.ts";
/** The one `createApp({ name: "<template>" })` of a template's entry. */
const CREATE_APP_NAME = /(createApp\(\{\s*name:\s*)"[^"]*"/g;

export function createProject(deps: CreateDeps, input: CreateInput): CreateOutcome {
  const project = resolve(input.cwd, input.dir);
  const name = basename(project);
  const problem = nameProblem(name);
  if (problem !== null) {
    return { kind: "invalid_name", message: refusal(name, problem, input.template) };
  }
  if (existsSync(project)) {
    if (!statSync(project).isDirectory()) {
      return { kind: "not_a_folder", dir: project };
    }
    if (readdirSync(project).length > 0) {
      return { kind: "not_empty", dir: project };
    }
  }

  const templateDir = join(deps.sdkRoot, "templates", input.template);
  // Rewritten before anything is written, so a template that breaks the rule leaves no folder behind.
  const entry = renameApp(readFileSync(join(templateDir, ENTRY_FILE), "utf8"), name);

  mkdirSync(project, { recursive: true });
  cpSync(templateDir, project, {
    recursive: true,
    filter: (source) => !isLeftOut(templateDir, source),
  });
  // npm leaves a package's .gitignore out, so the template stores _gitignore.
  renameSync(join(project, "_gitignore"), join(project, ".gitignore"));
  writeFileSync(join(project, ENTRY_FILE), entry);
  rewriteJson(join(project, "hitch.json"), (json) => ({ ...json, name }));
  rewriteJson(join(project, "package.json"), (json) => ({
    ...json,
    name,
    dependencies: { ...asRecord(json.dependencies), "@hitchapps/sdk": deps.sdkVersion },
  }));
  syncSkills({ cwd: project, sdkRoot: deps.sdkRoot, sdkVersion: deps.sdkVersion });

  return { kind: "created", dir: project, name, template: input.template };
}

/** Why the folder's name can't be the app's, or null when it can. */
function nameProblem(name: string): string | null {
  if (!isAppName(name)) {
    return 'it must be a lowercase DNS label: 1-63 characters of a-z, 0-9 and "-", not starting or ending with "-" and without "--" as its third and fourth characters';
  }
  if (isReservedAppName(name)) {
    return "that name is reserved by Hitch";
  }
  return null;
}

function refusal(name: string, problem: string, template: Template): string {
  return `The folder name ${JSON.stringify(name)} becomes the app name, and ${problem}. Choose a folder name like my-${template}.`;
}

/**
 * At any depth and in any case, a segment a template never ships but a local checkout may hold:
 * `node_modules`, a name that starts like a secret file (`.dev.vars*`, `.env*`: `.envrc`, `.env~`
 * and `.dev.vars-old` too), the CLI's state (`.hitch`) or a build (`dist`). A stray one never
 * reaches a new project (T7j, A3).
 */
const LOCAL_ONLY = /^(?:node_modules|\.dev\.vars.*|\.env.*|\.hitch|dist)$/i;

/** `test/` at the top (the template's own tests live in the SDK's test/templates) and LOCAL_ONLY. */
function isLeftOut(templateDir: string, source: string): boolean {
  const parts = relative(templateDir, source).split(sep);
  return parts[0] === "test" || parts.some((part) => LOCAL_ONLY.test(part));
}

function renameApp(source: string, name: string): string {
  const found = source.match(CREATE_APP_NAME)?.length ?? 0;
  if (found !== 1) {
    throw new Error(
      `The template's ${ENTRY_FILE} must hold exactly one createApp({ name: "..." }), found ${found}.`,
    );
  }
  return source.replace(CREATE_APP_NAME, `$1${JSON.stringify(name)}`);
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function rewriteJson(
  file: string,
  change: (json: Record<string, unknown>) => Record<string, unknown>,
): void {
  const json = asRecord(JSON.parse(readFileSync(file, "utf8")));
  writeFileSync(file, `${JSON.stringify(change(json), null, 2)}\n`);
}
