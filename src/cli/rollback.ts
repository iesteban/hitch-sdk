import { API_ENDPOINTS, rollbackResponseSchema } from "../server/contract-api";
import { type ApiIo, callApi } from "./api-client";
import { resolveApiUrl } from "./api-url";
import { authChangeWarning, isConnectorUrlOf } from "./connector";
import { readAppName } from "./hitch-json";

/** What {@link rollback} needs from the CLI's io. */
type RollbackIo = ApiIo & { cwd: string; stdout: { write(text: string): unknown } };

/** The rollback runs the check again before it goes live, like a deploy. */
const ROLLBACK_TIMEOUT_MS = 300_000;

/** `hitch rollback [deploymentId]`: goes back to an earlier deployment of the app in `hitch.json`. */
export async function rollback(deploymentId: string | undefined, io: RollbackIo): Promise<void> {
  // A bad API URL or a missing hitch.json fails before any request. Only the app's name is read:
  // the rollback uses the stored bundle, so a broken local build doesn't block it.
  resolveApiUrl(io.env);
  const name = readAppName(io.cwd);
  const response = await callApi(io, API_ENDPOINTS.rollback, {
    params: { name },
    json: deploymentId === undefined ? {} : { deploymentId },
    // A url that isn't this app's connector URL is "not understood", like any other bad answer.
    schema: rollbackResponseSchema.refine(({ url }) => isConnectorUrlOf(name, url)),
    timeoutMs: ROLLBACK_TIMEOUT_MS,
    timeoutMessage: (apiUrl) =>
      `The Hitch API at ${apiUrl} didn't answer in time, but the rollback may still finish. Check the dashboard's Deployments page before you run "hitch rollback" again.`,
  });
  io.stdout.write(`Rolled back to ${response.rolledBackTo} as ${response.deploymentId}.\n`);
  const warning = authChangeWarning(response.previousAuth, response.auth);
  if (warning) io.stderr.write(warning);
  io.stdout.write(`${response.url}\n`);
}
