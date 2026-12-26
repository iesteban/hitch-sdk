// The deploy API's request and response schemas, shared by the CLI and the platform (ADR 0023,
// ADR 0013). Kept apart from `contract.ts` so the gateway doesn't load Zod. Requests are strict;
// responses tolerate added fields, so an installed CLI survives a newer API.
import { z } from "zod";
import { APP_NAME_MESSAGES, isAppName } from "./contract";

// Cloudflare's "Environment variables" limit is "5 KB" per variable (Workers limits,
// https://developers.cloudflare.com/workers/platform/limits/); Hitch reads 5 KB as 5,120 bytes.
const SECRET_VALUE_MAX_BYTES = 5120;
// Hitch's own cap, not a documented Cloudflare limit: the Workers limits and secrets pages state
// none for names. It keeps names short enough to read in the CLI and the dashboard.
const SECRET_NAME_MAX_LENGTH = 64;

const appNameSchema = z.string().refine(isAppName, {
  error: (issue) => APP_NAME_MESSAGES.invalid(issue.input),
});

// A response carries whatever names the API stores, so it only requires strings; requests use
// `secretNameSchema`.
const secretNameResponseSchema = z.string();

const secretNameSchema = z
  .string()
  .max(SECRET_NAME_MAX_LENGTH, {
    error: (issue) =>
      `The secret name ${JSON.stringify(issue.input)} is longer than ${SECRET_NAME_MAX_LENGTH} characters. Rename it in hitch.json → secrets.`,
  })
  .regex(/^[A-Z][A-Z0-9_]*$/, {
    error: (issue) =>
      `The secret name ${JSON.stringify(issue.input)} must be upper case: A-Z, 0-9 and _, starting with a letter. Rename it in hitch.json → secrets.`,
  })
  .refine((name) => !name.startsWith("HITCH_"), {
    error: (issue) =>
      `The secret name ${JSON.stringify(issue.input)} uses the "HITCH_" prefix, which Hitch reserves. Rename it in hitch.json → secrets.`,
  });

const secretValueSchema = z.string().refine(
  (value) => {
    const bytes = new TextEncoder().encode(value).length;
    return bytes >= 1 && bytes <= SECRET_VALUE_MAX_BYTES;
  },
  { error: `A secret value must be 1 to ${SECRET_VALUE_MAX_BYTES} bytes (UTF-8).` },
);

const httpsUrlSchema = z.url({ protocol: /^https$/ });
// Matched on the raw string: a URL parser would drop the control characters it is meant to refuse.
const githubUriSchema = z.string().regex(/^https:\/\/github\.com\/[\x21-\x7e]*$/, {
  error: "The verification URL must be on github.com.",
});
const AUTH_MODES = ["hitch", "none"] as const;
const authModeSchema = z.enum(AUTH_MODES, {
  error: (issue) =>
    issue.input === "app"
      ? 'The auth mode "app" is not yet supported. Use "hitch" or "none".'
      : 'Unknown auth mode. Use "hitch" or "none".',
});

// A git SHA-1 or SHA-256 object name, in lower case.
const commitSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
// Matched on the raw string, as the other refusals of control characters are.
// biome-ignore lint/suspicious/noControlCharactersInRegex: this is the very set being refused.
const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f-\u009f]*$/;
// A git branch name: 1 to 255 characters, no control characters.
const branchSchema = z.string().min(1).max(255).regex(NO_CONTROL_CHARACTERS);

// A deployment ID: what the dashboard shows and the API accepts, no control characters or spaces.
const deploymentIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** What `hitch deploy` sends with the bundle; the developer controls nothing beyond these fields. */
export const deployManifestSchema = z
  .strictObject({
    name: appNameSchema,
    auth: authModeSchema,
    secrets: z.array(secretNameSchema).superRefine((names, ctx) => {
      const seen = new Set<string>();
      const reported = new Set<string>();
      for (const name of names) {
        if (seen.has(name) && !reported.has(name)) {
          reported.add(name);
          ctx.addIssue({
            code: "custom",
            message: `The secret ${JSON.stringify(name)} is declared twice. Remove the duplicate in hitch.json → secrets.`,
          });
        }
        seen.add(name);
      }
    }),
    contractVersion: z.number().int().positive(),
    sdkVersion: z.string().min(1),
    /** Git fields, sent only from inside a repository: `commit` and `dirty` together, `branch` with them. */
    commit: commitSchema.optional(),
    branch: branchSchema.optional(),
    dirty: z.boolean().optional(),
  })
  .superRefine((manifest, ctx) => {
    const hasCommit = manifest.commit !== undefined;
    if (hasCommit !== (manifest.dirty !== undefined)) {
      ctx.addIssue({
        code: "custom",
        message:
          "The manifest's `commit` and `dirty` fields must be sent together. Update @hitchapps/sdk.",
        path: [hasCommit ? "dirty" : "commit"],
      });
    }
    if (manifest.branch !== undefined && !hasCommit) {
      ctx.addIssue({
        code: "custom",
        message:
          "The manifest's `branch` field must be sent with `commit` and `dirty`. Update @hitchapps/sdk.",
        path: ["branch"],
      });
    }
  });
export type DeployManifest = z.infer<typeof deployManifestSchema>;

/** The deploy API's answer: the connector URL, the deployment's ID, the auth mode it replaced and the secrets it no longer declares. */
export const deployResponseSchema = z.object({
  url: httpsUrlSchema,
  deploymentId: deploymentIdSchema,
  /** The live app's auth mode before this deploy; `null` on the first deploy. */
  previousAuth: z
    .string()
    .regex(/^[a-z]{1,16}$/)
    .nullable(),
  /**
   * Names of secrets the app still holds that this deploy's manifest doesn't declare. They stay
   * set and are redacted from logs. Names only, never values. An empty list when there are none;
   * optional, so an answer from an API that doesn't send it stays valid.
   */
  undeclaredSecrets: z.array(secretNameResponseSchema).optional(),
  /**
   * Present only while the account's apps are paused by a plan quota: `until` is when they come
   * back (epoch milliseconds). `quota` is a string, not an enum, so a quota a newer API adds
   * doesn't break an older CLI.
   */
  quotaPause: z.object({ quota: z.string(), until: z.number() }).optional(),
  /**
   * Present only when this deploy left another of the account's apps paused because it used its
   * share of this month's requests: `app` is its name and `until` when it comes back (epoch
   * milliseconds).
   */
  sharePause: z.object({ app: z.string(), until: z.number() }).optional(),
});
export type DeployResponse = z.infer<typeof deployResponseSchema>;

/** `hitch rollback`: the deployment to go back to; without one, the one before the live one. */
export const rollbackRequestSchema = z.strictObject({
  deploymentId: deploymentIdSchema.optional(),
});
export type RollbackRequest = z.infer<typeof rollbackRequestSchema>;
/**
 * The answer to a rollback: the deploy answer, the deployment it came from and the live auth mode.
 * A rollback never makes another app live, so it never carries `sharePause`.
 */
export const rollbackResponseSchema = deployResponseSchema.extend({
  rolledBackTo: deploymentIdSchema,
  auth: z.string().regex(/^[a-z]{1,16}$/),
});
export type RollbackResponse = z.infer<typeof rollbackResponseSchema>;

/** `hitch secret put`: a declared secret name and its value. */
export const secretPutRequestSchema = z.strictObject({
  name: secretNameSchema,
  value: secretValueSchema,
});
export type SecretPutRequest = z.infer<typeof secretPutRequestSchema>;
/** The answer to a put: the name only, never the value. */
export const secretPutResponseSchema = z.object({ name: secretNameResponseSchema });
export type SecretPutResponse = z.infer<typeof secretPutResponseSchema>;
/** `hitch secret list`: names only. */
export const secretListResponseSchema = z.object({ names: z.array(secretNameResponseSchema) });
export type SecretListResponse = z.infer<typeof secretListResponseSchema>;
/** `hitch secret delete`. */
export const secretDeleteRequestSchema = z.strictObject({ name: secretNameSchema });
export type SecretDeleteRequest = z.infer<typeof secretDeleteRequestSchema>;
/** The answer to a delete: the name. */
export const secretDeleteResponseSchema = z.object({ name: secretNameResponseSchema });
export type SecretDeleteResponse = z.infer<typeof secretDeleteResponseSchema>;

/** `hitch login` step 1: an opaque handle, never GitHub's device code (ADR 0023 D2). */
export const loginStartResponseSchema = z.object({
  handle: z.string().min(1),
  // The CLI prints these, so a malicious API URL must not choose another host or control characters.
  userCode: z.string().regex(/^[A-Z0-9-]{1,32}$/),
  verificationUri: githubUriSchema,
  expiresIn: z.number().int().positive(),
  // 0 is accepted so the CLI can clamp it instead of refusing the whole response.
  interval: z.number().int().nonnegative(),
});
export type LoginStartResponse = z.infer<typeof loginStartResponseSchema>;
/** `hitch login` step 2 request: poll by handle. */
export const loginPollRequestSchema = z.strictObject({
  handle: z.string().min(1),
  /** The terminal's name for the session list (the hostname); an older CLI sends none. */
  name: z.string().min(1).max(64).regex(NO_CONTROL_CHARACTERS).optional(),
});
export type LoginPollRequest = z.infer<typeof loginPollRequestSchema>;
/** `hitch login` step 2 answer: pending, complete with the Hitch token, denied or expired. */
export const loginPollResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("complete"), token: z.string().min(1) }),
  z.object({ status: z.literal("denied") }),
  z.object({ status: z.literal("expired") }),
]);
export type LoginPollResponse = z.infer<typeof loginPollResponseSchema>;

/** The error codes the API answers with. A client must tolerate codes it doesn't know. */
export const API_ERROR_CODES = [
  "unauthorized",
  "forbidden",
  "name_taken",
  "reserved_name",
  "invalid_manifest",
  "too_large",
  "deploy_in_progress",
  "deploy_first",
  "check_failed",
  "undeclared_secret",
  "invalid_request",
  "rate_limited",
  "github_unavailable",
  "claim_limit",
  "app_limit",
  "internal_error",
  "rollback_unavailable",
] as const;
/** One of {@link API_ERROR_CODES}. */
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** The body of every API error: a code for programs and a plain-language message. */
export const apiErrorSchema = z.object({ error: z.string(), message: z.string() });
export type ApiError = z.infer<typeof apiErrorSchema>;

/**
 * One endpoint of the deploy API: its method, its path in Hono's `:param` form and whether it
 * needs a signed-in user (`false` only for the two login steps).
 */
export type ApiEndpoint = {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly path: string;
  readonly signedIn: boolean;
};

/**
 * Every endpoint the `hitch` CLI calls, relative to the API URL (`HITCH_API_URL`). The CLI builds
 * URLs with {@link apiPath}; the dashboard registers its routes from the same values.
 */
export const API_ENDPOINTS = {
  loginStart: { method: "POST", path: "/login/start", signedIn: false },
  loginPoll: { method: "POST", path: "/login/poll", signedIn: false },
  logout: { method: "POST", path: "/logout", signedIn: true },
  deploy: { method: "POST", path: "/apps/:name/deployments", signedIn: true },
  secretPut: { method: "PUT", path: "/apps/:name/secrets", signedIn: true },
  secretList: { method: "GET", path: "/apps/:name/secrets", signedIn: true },
  secretDelete: { method: "DELETE", path: "/apps/:name/secrets/:secret", signedIn: true },
  rollback: { method: "POST", path: "/apps/:name/rollbacks", signedIn: true },
} as const satisfies Record<string, ApiEndpoint>;

/** The `:param` names in a path such as `/apps/:name/secrets/:secret`. */
type PathParams<P extends string> = P extends `${string}:${infer K}/${infer R}`
  ? K | PathParams<`/${R}`>
  : P extends `${string}:${infer K}`
    ? K
    : never;

/** What {@link apiPath} takes after the endpoint: exactly its path's parameters, or none. */
export type ApiPathArgs<P extends string> = string extends P
  ? [params: Readonly<Record<string, string>>]
  : [PathParams<P>] extends [never]
    ? [params?: Readonly<Record<string, never>>]
    : [params: Readonly<Record<PathParams<P>, string>>];

/**
 * Fills each `:param` of `endpoint.path` with its `encodeURIComponent`ed value. For an endpoint
 * from {@link API_ENDPOINTS} the compiler checks the parameters; at run time a missing, empty,
 * `.` or `..` value throws `TypeError`. Append the result to the API URL
 * (`https://app.hitchhub.org/api` + path); `new URL(path, apiUrl)` would drop the `/api`.
 */
export function apiPath<P extends string>(
  endpoint: { readonly method: ApiEndpoint["method"]; readonly path: P },
  ...args: ApiPathArgs<P>
): string {
  const params: Readonly<Record<string, string>> = args[0] ?? {};
  return endpoint.path.replace(/:([A-Za-z0-9_]+)/g, (_, key: string) => {
    const value = Object.hasOwn(params, key) ? params[key] : undefined;
    if (value === undefined)
      throw new TypeError(`Missing the "${key}" parameter for ${endpoint.path}.`);
    if (value === "" || value === "." || value === "..")
      throw new TypeError(
        `The "${key}" parameter for ${endpoint.path} can't be ${JSON.stringify(value)}.`,
      );
    return encodeURIComponent(value);
  });
}
