import { hostname } from "node:os";
import {
  API_ENDPOINTS,
  loginPollResponseSchema,
  loginStartResponseSchema,
} from "../server/contract-api";
import { type ApiIo, callApi } from "./api-client";
import { resolveApiUrl } from "./api-url";
import { storeToken, tokenSchema } from "./credentials";
import { CliError } from "./errors";

/** What `hitch login` needs from the CLI's io. */
type LoginIo = ApiIo & {
  sleep(ms: number): Promise<void>;
  stdout: { write(text: string): unknown };
};

/** The API's `interval` and `expiresIn` are clamped, so a server can't drive a busy loop or an endless login. */
const MIN_INTERVAL_S = 1;
const MAX_INTERVAL_S = 60;
const MAX_EXPIRES_IN_S = 1800;

/** `hitch login`: GitHub's device flow through the deploy API; never reads `HITCH_TOKEN`. */
export async function login(io: LoginIo): Promise<void> {
  const apiUrl = resolveApiUrl(io.env);
  const start = await callApi(io, API_ENDPOINTS.loginStart, { schema: loginStartResponseSchema });
  io.stdout.write(
    `To sign in, open ${start.verificationUri} and enter the code ${start.userCode}.\n`,
  );
  const interval = Math.min(Math.max(start.interval, MIN_INTERVAL_S), MAX_INTERVAL_S);
  const expiresIn = Math.min(start.expiresIn, MAX_EXPIRES_IN_S);
  const name = hostname().slice(0, 64);
  let waited = 0;
  while (waited < expiresIn) {
    await io.sleep(interval * 1000);
    waited += interval;
    const poll = await callApi(io, API_ENDPOINTS.loginPoll, {
      json: { handle: start.handle, ...(name ? { name } : {}) },
      schema: loginPollResponseSchema,
    });
    if (poll.status === "complete") {
      // Only a token that breaks the token rule is the API's fault; a credentials file hitch
      // can't read or write keeps storeToken's own message, which names the file.
      if (!tokenSchema.safeParse(poll.token).success) {
        throw new CliError(
          `The Hitch API at ${apiUrl} sent a token hitch can't store, so you are not signed in. Run "hitch login" again.`,
        );
      }
      storeToken(io.env, apiUrl, poll.token);
      io.stdout.write(`You are signed in to ${apiUrl}.\n`);
      return;
    }
    if (poll.status === "denied") {
      throw new CliError('The sign-in was denied on GitHub. Run "hitch login" to try again.');
    }
    if (poll.status === "expired") break;
  }
  throw new CliError('The sign-in code expired. Run "hitch login" to get a new one.');
}
