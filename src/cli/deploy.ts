import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isAppName } from "../server/contract";
import { API_ENDPOINTS, deployResponseSchema } from "../server/contract-api";
import { type ApiIo, callApi, findToken } from "./api-client";
import { resolveApiUrl } from "./api-url";
import { build, builtLine } from "./build";
import { authChangeWarning, isConnectorUrlOf } from "./connector";
import { readGitInfo } from "./git";
import { printable } from "./printable";

/** What {@link deploy} needs from the CLI's io. */
type DeployIo = ApiIo & { cwd: string; stdout: { write(text: string): unknown } };

/** How long the deploy request may take: the API builds and checks the app before it answers. */
const DEPLOY_TIMEOUT_MS = 300_000;

/** A pause's end as the warnings print it: `YYYY-MM-DD HH:MM UTC`. */
function utcMinute(epochMs: number): string {
  const iso = new Date(epochMs).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** The one warning line for an account whose apps are paused by a quota; the raw quota is never printed. */
function quotaPauseWarning({ quota, until }: { quota: string; until: number }): string {
  const when = utcMinute(until);
  const effect =
    "They answer 503 until then and come back on their own; this deployment goes live then.";
  if (quota === "requests") {
    return `Warning: this account's apps are paused until ${when} because the account used its plan's requests for this month. ${effect}\n`;
  }
  if (quota === "storage") {
    return `Warning: this account's apps are paused until ${when} because the account reached its plan's storage limit. ${effect}\n`;
  }
  return `Warning: this account's apps are paused by a quota until ${when}. ${effect}\n`;
}

/** The warning line for another app that this deploy left paused by its share of the requests. */
function sharePauseWarning(
  { app, until }: { app: string; until: number },
  deployed: string,
): string {
  // The copy names a valid app bare; anything else from the server goes through `printable`.
  const name = isAppName(app) ? app : printable(app);
  return `Warning: ${name} is paused until ${utcMinute(until)} because it used its share of this month's requests. Deleting ${deployed} doesn't lift it; it comes back on its own then.\n`;
}

/** `hitch deploy`: builds the app, uploads the manifest and the Worker, prints the connector URL. */
export async function deploy(io: DeployIo): Promise<void> {
  // A bad API URL or a missing token fails before any build or request.
  findToken(io.env, resolveApiUrl(io.env));
  const result = await build({ cwd: io.cwd });
  io.stdout.write(builtLine(io.cwd, result));
  const built = readFileSync(join(result.outDir, "manifest.json"));
  const { auth } = JSON.parse(built.toString("utf8")) as { auth?: string };
  // Git fields travel with the deploy only; `hitch build` leaves manifest.json as it was.
  const git = readGitInfo(io.cwd);
  const manifest = git
    ? Buffer.from(JSON.stringify({ ...JSON.parse(built.toString("utf8")), ...git }))
    : built;
  const worker = readFileSync(join(result.outDir, "worker.mjs"));
  const form = new FormData();
  form.append("manifest", new Blob([manifest], { type: "application/json" }), "manifest.json");
  form.append(
    "worker",
    new Blob([worker], { type: "application/javascript+module" }),
    "worker.mjs",
  );
  const response = await callApi(io, API_ENDPOINTS.deploy, {
    params: { name: result.name },
    form,
    // A url that isn't this app's connector URL is "not understood", like any other bad answer.
    schema: deployResponseSchema.refine(({ url }) => isConnectorUrlOf(result.name, url)),
    timeoutMs: DEPLOY_TIMEOUT_MS,
    timeoutMessage: (apiUrl) =>
      `The Hitch API at ${apiUrl} didn't answer in time, but the deploy may still finish. Check the connector URL, or run "hitch deploy" again in a minute.`,
  });
  const warning = authChangeWarning(response.previousAuth, auth);
  if (warning) io.stderr.write(warning);
  if (response.undeclaredSecrets?.length) {
    io.stderr.write(
      `Note: the app still holds secrets that hitch.json doesn't declare: ${response.undeclaredSecrets.map(printable).join(", ")}. If your code no longer reads one, remove it with "hitch secret delete NAME".\n`,
    );
  }
  if (response.quotaPause) io.stderr.write(quotaPauseWarning(response.quotaPause));
  if (response.sharePause) io.stderr.write(sharePauseWarning(response.sharePause, result.name));
  io.stdout.write(`${response.url}\n`);
}
