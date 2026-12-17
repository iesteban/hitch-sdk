import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRegistrableAppName, SUPPORTED_CONTRACT_VERSION } from "../server/contract";
import { type DeployManifest, deployManifestSchema } from "../server/contract-api";
import { CliError } from "./errors";

export { CliError };

/** What `hitch build` needs from `hitch.json`. */
export type HitchJson = { entry: string; manifest: DeployManifest };

const KNOWN_KEYS = ["name", "entry", "auth", "secrets"];

const BUILD_FIELD_MESSAGE =
  'hitch.json has "build", which Hitch doesn\'t run. Run your own build steps before "hitch deploy" (for example in an npm "predeploy" script), then remove "build".';

/**
 * Reads only the app's name from `<root>/hitch.json`, for commands that act on the deployed app
 * (`hitch rollback`) and so don't need the local entry or the rest of the build's fields.
 */
export function readAppName(root: string): string {
  const json = readJsonObject(root);
  checkName(json.name);
  return json.name;
}

/** Reads and validates `<root>/hitch.json`; throws a {@link CliError} in plain language. */
export function readHitchJson(root: string, sdkVersion: string): HitchJson {
  const json = readJsonObject(root);

  if ("build" in json) throw new CliError(BUILD_FIELD_MESSAGE);
  const unknown = Object.keys(json).filter((key) => !KNOWN_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new CliError(
      `hitch.json has ${unknown.map((key) => JSON.stringify(key)).join(", ")}, which Hitch doesn't know. Allowed keys: ${KNOWN_KEYS.join(", ")}. Fix the spelling or remove it.`,
    );
  }
  checkName(json.name);
  if (typeof json.entry !== "string" || json.entry === "") {
    throw new CliError('hitch.json needs an "entry": the path of your server file.');
  }
  if (!existsSync(join(root, json.entry))) {
    throw new CliError(
      `The "entry" of hitch.json, ${json.entry}, doesn't exist. Fix the path in hitch.json.`,
    );
  }

  if (json.auth === null) {
    throw new CliError(
      'hitch.json has "auth": null. Set "auth" to "hitch" (the default, also when you leave "auth" out) or to "none" (no authorization).',
    );
  }
  const parsed = deployManifestSchema.safeParse({
    name: json.name,
    auth: json.auth ?? "hitch",
    secrets: json.secrets ?? [],
    contractVersion: SUPPORTED_CONTRACT_VERSION,
    sdkVersion,
  });
  if (!parsed.success) {
    throw new CliError(
      parsed.error.issues
        .map((issue) => `${fieldPrefix(json, issue.path)}${issue.message}`)
        .join("\n"),
    );
  }
  return { entry: json.entry, manifest: parsed.data };
}

/** `<root>/hitch.json` parsed as a JSON object; a missing file, bad JSON or a non-object throws. */
function readJsonObject(root: string): Record<string, unknown> {
  const file = join(root, "hitch.json");
  if (!existsSync(file)) {
    throw new CliError(
      `hitch.json not found in ${root}. Run this command in the folder that holds hitch.json.`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new CliError(
      `hitch.json isn't valid JSON (${error instanceof Error ? error.message : String(error)}). Fix the syntax and run the command again.`,
    );
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new CliError(
      'hitch.json must be a JSON object, like { "name": "my-app", "entry": "src/server.ts" }.',
    );
  }
  return raw as Record<string, unknown>;
}

/** The app name rules, as a {@link CliError}. */
function checkName(name: unknown): asserts name is string {
  try {
    checkRegistrableAppName(name);
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : String(error));
  }
}

/** Names the field an issue is about: `hitch.json has "auth": "app". ` or `hitch.json secrets.0: `. */
function fieldPrefix(json: Record<string, unknown>, path: PropertyKey[]): string {
  const [key] = path;
  if (typeof key !== "string") return "";
  if (path.length === 1 && typeof json[key] === "string") {
    return `hitch.json has ${JSON.stringify(key)}: ${JSON.stringify(json[key])}. `;
  }
  return `hitch.json ${path.join(".")}: `;
}
