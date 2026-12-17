import { API_ENDPOINTS } from "../server/contract-api";
import { type ApiIo, callApi, UnauthorizedError } from "./api-client";
import { resolveApiUrl } from "./api-url";
import { readStoredToken, removeToken } from "./credentials";
import { CliError } from "./errors";

/** What `hitch logout` needs from the CLI's io. */
type LogoutIo = ApiIo & { stdout: { write(text: string): unknown } };

/**
 * `hitch logout`: revokes the stored token for this API URL and removes its entry. `HITCH_TOKEN`
 * is never sent: a CI token is revoked in the dashboard.
 */
export async function logout(io: LogoutIo): Promise<void> {
  const apiUrl = resolveApiUrl(io.env);
  if (readStoredToken(io.env, apiUrl) === undefined) {
    io.stdout.write(
      io.env.HITCH_TOKEN
        ? `No stored sign-in for ${apiUrl}. HITCH_TOKEN is not revoked by "hitch logout": revoke it in the dashboard.\n`
        : `You are not signed in to ${apiUrl}.\n`,
    );
    return;
  }
  try {
    // Without HITCH_TOKEN the client signs with the stored token.
    await callApi({ ...io, env: { ...io.env, HITCH_TOKEN: undefined } }, API_ENDPOINTS.logout);
  } catch (error) {
    // A refused token is already dead: signing out is done.
    if (!(error instanceof UnauthorizedError)) {
      if (error instanceof CliError) {
        throw new CliError(
          `${error.message}\nYou are still signed in to ${apiUrl}. Run "hitch logout" again.`,
        );
      }
      throw error;
    }
  }
  removeToken(io.env, apiUrl);
  io.stdout.write(`You are signed out of ${apiUrl}.\n`);
}
