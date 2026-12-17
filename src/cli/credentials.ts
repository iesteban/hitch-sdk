import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, win32 } from "node:path";
import { z } from "zod";
import { CliError } from "./errors";

type Env = Record<string, string | undefined>;

/** A bearer token goes into a header: non-empty, printable ASCII without spaces. */
export const tokenSchema = z.string().regex(/^[\x21-\x7e]+$/);

const credentialsSchema = z.strictObject({
  version: z.literal(1),
  tokens: z.record(z.string(), tokenSchema),
});

/**
 * `credentials.json` in the `hitch/` folder of the user's config directory: `$XDG_CONFIG_HOME`
 * when absolute, `%APPDATA%` on Windows, otherwise `$HOME/.config` (macOS included).
 */
export function credentialsFile(env: Env, platform: NodeJS.Platform = process.platform): string {
  const windows = platform === "win32";
  const absolute = windows ? win32.isAbsolute : isAbsolute;
  const joinPath = windows ? win32.join : join;
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg !== undefined && absolute(xdg)) return joinPath(xdg, "hitch", "credentials.json");
  if (windows && env.APPDATA && absolute(env.APPDATA)) {
    return joinPath(env.APPDATA, "hitch", "credentials.json");
  }
  const home = env.HOME || env.USERPROFILE;
  if (!home || !absolute(home)) {
    throw new CliError(
      windows
        ? "Hitch can't find a config folder: set APPDATA (or HOME) to an absolute path."
        : "Hitch can't find a config folder: set HOME (or XDG_CONFIG_HOME) to an absolute path.",
    );
  }
  return joinPath(home, ".config", "hitch", "credentials.json");
}

/** The file exists but can't be read; unlike invalid content, it is never overwritten. */
class UnreadableCredentials extends CliError {}

/** Reads the file; `undefined` when it doesn't exist, a {@link CliError} when it is invalid. */
function readCredentials(file: string): z.infer<typeof credentialsSchema> | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    if (code === "EACCES" || code === "EPERM" || code === "EISDIR") {
      throw new UnreadableCredentials(
        `Hitch can't read ${file} (${code}). Fix its permissions, or remove it and run "hitch login".`,
      );
    }
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  const parsed = credentialsSchema.safeParse(json);
  if (!parsed.success) {
    throw new CliError(
      `${file} isn't a valid Hitch credentials file. Run "hitch login" to rewrite it.`,
    );
  }
  return parsed.data;
}

/** The stored token for exactly this API URL, if any. */
export function readStoredToken(env: Env, apiUrl: string): string | undefined {
  const tokens = readCredentials(credentialsFile(env))?.tokens;
  return tokens !== undefined && Object.hasOwn(tokens, apiUrl) ? tokens[apiUrl] : undefined;
}

/** Rewrites the file with these tokens; folder 0700, file 0600, never through a planted file. */
function writeCredentials(file: string, tokens: Record<string, string>): void {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  // Exclusive create under a random name: never writes through a file or link planted there.
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify({ version: 1, tokens }, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  chmodSync(file, 0o600);
}

/** Stores the token for this API URL, keeping the others; folder 0700, file 0600. */
export function storeToken(env: Env, apiUrl: string, token: string): void {
  if (!tokenSchema.safeParse(token).success) {
    throw new CliError("The token is empty or has characters a token never has; it was not saved.");
  }
  const file = credentialsFile(env);
  let tokens: Record<string, string> = {};
  try {
    tokens = readCredentials(file)?.tokens ?? {};
  } catch (error) {
    // A file with invalid content is rewritten: that is what its error message tells the developer
    // to do. One that can't be read may hold other tokens, so it is left alone.
    if (!(error instanceof CliError) || error instanceof UnreadableCredentials) throw error;
  }
  tokens[apiUrl] = token;
  writeCredentials(file, tokens);
}

/** Removes this API URL's token, keeping the others; a no-op when there is none. */
export function removeToken(env: Env, apiUrl: string): void {
  const file = credentialsFile(env);
  const tokens = readCredentials(file)?.tokens;
  if (tokens === undefined || !Object.hasOwn(tokens, apiUrl)) return;
  const { [apiUrl]: _removed, ...rest } = tokens;
  writeCredentials(file, rest);
}
