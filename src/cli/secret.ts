import { parseArgs } from "node:util";
import {
  API_ENDPOINTS,
  secretDeleteRequestSchema,
  secretDeleteResponseSchema,
  secretListResponseSchema,
  secretPutRequestSchema,
  secretPutResponseSchema,
} from "../server/contract-api";
import { type ApiIo, callApi, findToken } from "./api-client";
import { resolveApiUrl } from "./api-url";
import { CliError } from "./errors";
import { readHitchJson } from "./hitch-json";
import { printable } from "./printable";
import { sdkVersion } from "./sdk-version";

/** What {@link secret} needs from the CLI's io. */
type SecretIo = ApiIo & {
  cwd: string;
  stdin: AsyncIterable<Uint8Array | string>;
  stdinIsTTY: boolean;
  readSecret(prompt: string): Promise<string>;
  stdout: { write(text: string): unknown };
};

const USAGE = `Usage: hitch secret <command>

Commands:
  put <NAME>      Set a declared secret; the value comes from stdin or a hidden prompt, never an argument
  list            List the names of the app's secrets
  delete <NAME>   Delete a secret
`;

/** The most a secret value may hold, in bytes (the contract's limit). */
const MAX_VALUE_BYTES = 5120;
/** What a pipe is read up to: the value plus a `\r\n`; past it the value is too long anyway. */
const PIPE_LIMIT = MAX_VALUE_BYTES + 2;
/** A value with fewer characters (code points) than this is set, with a warning. */
const SHORT_VALUE_CHARS = 4;

const shortValueWarning = (name: string) =>
  `Warning: the value for ${name} is shorter than ${SHORT_VALUE_CHARS} characters. Hitch replaces secret values with [REDACTED] in your app's logs, so a value this short makes every log line that contains it hard to read.\n`;

/** What the developer should do instead of putting a value in the command line. */
const VALUE_HINT =
  "The value comes from stdin or the hidden prompt, never an argument: run `hitch secret put NAME` in a terminal, or pipe it with `hitch secret put NAME < file`.";

/** The one positional of `put` and `delete`, or a usage error. */
function nameArgument(subcommand: string, args: readonly string[]): string {
  const hint = subcommand === "put" ? ` ${VALUE_HINT}` : "";
  let positionals: string[];
  try {
    positionals = parseArgs({ args: [...args], options: {}, allowPositionals: true }).positionals;
  } catch {
    throw new CliError(`hitch secret ${subcommand} takes only a secret name.${hint}\n${USAGE}`);
  }
  const [name, ...extra] = positionals;
  if (name === undefined || extra.length > 0) {
    throw new CliError(`hitch secret ${subcommand} takes one secret name.${hint}\n${USAGE}`);
  }
  return name;
}

/** Throws a {@link CliError} saying what is wrong with a value of `bytes` bytes and what to do. */
function checkSize(name: string, bytes: number): void {
  const rule = `a secret value must be 1 to ${MAX_VALUE_BYTES} bytes (UTF-8)`;
  if (bytes === 0) {
    throw new CliError(
      `The value for ${name} is empty (${rule}). Pipe a value in (hitch secret put ${name} < file) or run the command in a terminal to type it.`,
    );
  }
  if (bytes > MAX_VALUE_BYTES) {
    throw new CliError(
      `The value for ${name} is ${bytes > PIPE_LIMIT ? `over ${MAX_VALUE_BYTES}` : bytes} bytes; ${rule}.`,
    );
  }
}

/** What a pipe holds: at most {@link PIPE_LIMIT} bytes read, valid UTF-8, minus one trailing newline. */
async function readStdin(stdin: SecretIo["stdin"], name: string): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stdin) {
    const bytes = Buffer.from(chunk);
    chunks.push(bytes);
    size += bytes.length;
    if (size > PIPE_LIMIT) checkSize(name, size);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true })
      .decode(Buffer.concat(chunks))
      .replace(/\r?\n$/, "");
  } catch {
    throw new CliError(`The value for ${name} isn't valid UTF-8. Nothing was sent.`);
  }
}

/** `hitch secret put | list | delete`; `onValue` receives the secret value as soon as it is read. */
export async function secret(
  args: readonly string[],
  io: SecretIo,
  onValue: (value: string) => void,
): Promise<void> {
  const [subcommand, ...rest] = args;
  if (subcommand === "help" || args.some((a) => a === "--help" || a === "-h")) {
    io.stdout.write(USAGE);
    return;
  }
  if (subcommand === "list") {
    try {
      parseArgs({ args: [...rest], options: {}, allowPositionals: false });
    } catch {
      throw new CliError(`hitch secret list takes no arguments.\n${USAGE}`);
    }
  } else if (subcommand !== "put" && subcommand !== "delete") {
    throw new CliError(
      subcommand === undefined
        ? USAGE
        : `Unknown secret command ${JSON.stringify(subcommand)}.\n${USAGE}`,
    );
  }
  const name = subcommand === "list" ? undefined : nameArgument(subcommand, rest);

  const { manifest } = readHitchJson(io.cwd, sdkVersion());
  if (subcommand === "put" && name !== undefined && !manifest.secrets.includes(name)) {
    throw new CliError(
      `The secret ${JSON.stringify(name)} isn't declared in hitch.json → secrets. Add it there, run "hitch deploy", then run "hitch secret put ${name}" again.`,
    );
  }
  if (subcommand === "delete") {
    // The API checks any other rule; a name no longer declared is still deletable.
    if (!secretDeleteRequestSchema.safeParse({ name }).success) {
      throw new CliError(
        `${JSON.stringify(name)} isn't a valid secret name: A-Z, 0-9 and _, starting with a letter, at most 64 characters, without the "HITCH_" prefix. Run "hitch secret list" to see the names.`,
      );
    }
  }
  // A bad API URL or a missing token fails before the prompt or any request.
  findToken(io.env, resolveApiUrl(io.env));
  const params = { name: manifest.name };

  if (subcommand === "list") {
    const { names } = await callApi(io, API_ENDPOINTS.secretList, {
      params,
      schema: secretListResponseSchema,
    });
    io.stdout.write(
      names.length === 0
        ? `No secrets are set for ${manifest.name}.\n`
        : names.map((n) => `${printable(n)}\n`).join(""),
    );
    return;
  }
  if (subcommand === "delete") {
    await callApi(io, API_ENDPOINTS.secretDelete, {
      params: { ...params, secret: name as string },
      schema: secretDeleteResponseSchema,
    });
    io.stdout.write(`Deleted ${name}.\n`);
    return;
  }
  const value = io.stdinIsTTY
    ? await io.readSecret(`Value of ${name} (hidden): `)
    : await readStdin(io.stdin, name as string);
  onValue(value);
  checkSize(name as string, Buffer.byteLength(value));
  const request = secretPutRequestSchema.safeParse({ name, value });
  if (!request.success) throw new CliError(request.error.issues[0]?.message ?? "Bad secret.");
  if ([...value].length < SHORT_VALUE_CHARS) io.stderr.write(shortValueWarning(name as string));
  await callApi(io, API_ENDPOINTS.secretPut, {
    params,
    json: request.data,
    redact: [{ value, label: "[value]" }],
    schema: secretPutResponseSchema,
  });
  io.stdout.write(`Set ${name}.\n`);
}
