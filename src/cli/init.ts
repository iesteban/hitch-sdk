// `hitch init <folder> --template <name>`: the arguments, the questions for what is missing and the outcome
// as output or a CliError. It reads `io` only; the file system is scaffold.ts's (docs/architecture.md A9).
// odd/tasks/developer-experience.md, ## Design, "`hitch init` and the templates (S7)".

import { CliError } from "./errors";
import { type CreateDeps, createProject, isTemplate, TEMPLATES, type Template } from "./scaffold";

/** What `hitch init` uses of the CLI's `io`. */
export type InitIo = {
  cwd: string;
  stdinIsTTY: boolean;
  /** Asks one question on the terminal and resolves with the line typed, without the newline. */
  ask(question: string): Promise<string>;
  stdout: { write(text: string): unknown };
};

export type InitArgs =
  | { kind: "ok"; dir: string | null; template: Template | null }
  | { kind: "help" }
  | { kind: "usage"; message: string };

/**
 * Names `npx @hitchapps/sdk@next init <folder> --template quiz` (from the parent folder, or `.` inside an
 * empty one), `hitch init <folder> --template <quiz|game|form>` (only where the SDK is installed: an npx
 * in front of it elsewhere fetches the unrelated npm package `hitch`) and the templates. `@next` is a literal
 * until `latest` starts (ADR 0042 D4).
 */
export const INIT_USAGE = `Usage: npx @hitchapps/sdk@next init <folder> --template ${TEMPLATES[0]}
       hitch init <folder> --template <${TEMPLATES.join("|")}>   (inside a project with @hitchapps/sdk installed)

Templates: ${TEMPLATES.join(", ")}`;

const usage = (problem: string): InitArgs => ({
  kind: "usage",
  message: `${problem}\n${INIT_USAGE}`,
});

export function parseInitArgs(argv: readonly string[]): InitArgs {
  let dir: string | null = null;
  let template: Template | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--help" || arg === "-h") {
      return { kind: "help" };
    }
    if (arg === "--template" || arg.startsWith("--template=")) {
      const value = arg === "--template" ? argv[++i] : arg.slice("--template=".length);
      if (value === undefined || value === "") {
        return usage("--template needs a value.");
      }
      if (!isTemplate(value)) {
        return usage(`Unknown template ${JSON.stringify(value)}.`);
      }
      template = value;
    } else if (arg.startsWith("-")) {
      return usage(`Unknown option ${arg}.`);
    } else if (dir === null) {
      dir = arg;
    } else {
      return usage(`Unexpected argument ${JSON.stringify(arg)}: one folder only.`);
    }
  }
  return { kind: "ok", dir, template };
}

/** What is missing from the arguments, named for the usage error. */
function missing(dir: string | null, template: Template | null): string {
  if (dir === null && template === null) {
    return "Missing the folder and the template.";
  }
  return dir === null ? "Missing the folder." : "Missing the template.";
}

/** The path as typed into `cd`: quoted when it has spaces, and no `cd` at all for the current folder. */
function cdStep(dir: string): string {
  if (dir === "." || dir === "./") {
    return "";
  }
  return `  cd ${/\s/.test(dir) ? JSON.stringify(dir) : dir}\n`;
}

/** `hitch init`: asks on a terminal for what is missing, creates the project, prints the next steps. */
export async function init(io: InitIo, deps: CreateDeps, args: readonly string[]): Promise<void> {
  const parsed = parseInitArgs(args);
  if (parsed.kind === "help") {
    io.stdout.write(`${INIT_USAGE}\n`);
    return;
  }
  if (parsed.kind === "usage") {
    throw new CliError(parsed.message);
  }
  let { dir, template } = parsed;

  if (dir === null || template === null) {
    if (!io.stdinIsTTY) {
      throw new CliError(`${missing(dir, template)}\n${INIT_USAGE}`);
    }
    dir ??= (await io.ask("Folder (it names the app): ")).trim();
    if (template === null) {
      const answer = (await io.ask(`Template (${TEMPLATES.join(", ")}): `)).trim();
      if (!isTemplate(answer)) {
        throw new CliError(`Unknown template ${JSON.stringify(answer)}.\n${INIT_USAGE}`);
      }
      template = answer;
    }
  }
  if (dir === "") {
    throw new CliError(`Missing the folder.\n${INIT_USAGE}`);
  }

  const outcome = createProject(deps, { cwd: io.cwd, dir, template });
  switch (outcome.kind) {
    case "invalid_name":
      throw new CliError(outcome.message);
    case "not_empty":
      throw new CliError(`${outcome.dir} isn't empty. Choose another folder.`);
    case "not_a_folder":
      throw new CliError(`${outcome.dir} is a file, not a folder. Choose another folder.`);
    case "created":
      io.stdout.write(
        `Created ${outcome.name} from the ${outcome.template} template in ${outcome.dir}.\n\nNext steps:\n${cdStep(dir)}  npm install\n  npm run dev                   # hitch dev: the app at http://127.0.0.1:8787/mcp\n\nDeploying needs hosting, which opens with production:\n  npx --no-install hitch login  # once per machine, from the app folder\n  npm run deploy                # hitch deploy\n\nThe hitch-app and hitch-ci skills are in .agents/skills and .claude/skills: your coding agent reads them.\n`,
      );
  }
}
