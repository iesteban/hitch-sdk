import { describe, expect, expectTypeOf, it } from "vitest";
import {
  API_ENDPOINTS,
  type ApiEndpoint,
  type DeployResponse,
  deployResponseSchema,
  secretListResponseSchema,
} from "../server/contract-api";
import { type ApiIo, callApi } from "./api-client";

// E9 (L53): signedIn is required on ApiEndpoint and a literal per entry.
const literalEntries = () => {
  expectTypeOf(API_ENDPOINTS.loginStart.signedIn).toEqualTypeOf<false>();
  expectTypeOf(API_ENDPOINTS.loginPoll.signedIn).toEqualTypeOf<false>();
  expectTypeOf(API_ENDPOINTS.deploy.signedIn).toEqualTypeOf<true>();
  expectTypeOf(API_ENDPOINTS.logout.signedIn).toEqualTypeOf<true>();
  // @ts-expect-error signedIn is required on an ApiEndpoint
  const missing: ApiEndpoint = { method: "POST", path: "/logout" };
  return missing;
};

// L39 C1: callApi is typed from the endpoint's literal path and the response schema. Every call
// below sits in a function that is never run: only `pnpm typecheck` (tsconfig.cli.json) checks it.
declare const io: ApiIo;

/** Never called; each `@ts-expect-error` must be a real error, or the typecheck fails. */
async function compileTimeChecks() {
  // @ts-expect-error secretList needs :name, so it needs options with params
  await callApi(io, API_ENDPOINTS.secretList);
  // @ts-expect-error options without the params of a path that has :name
  await callApi(io, API_ENDPOINTS.secretList, { schema: secretListResponseSchema });
  // @ts-expect-error a misspelled parameter
  await callApi(io, API_ENDPOINTS.deploy, { params: { app: "lingo" } });
  // @ts-expect-error secretDelete also needs :secret
  await callApi(io, API_ENDPOINTS.secretDelete, { params: { name: "lingo" } });
  // @ts-expect-error logout has no parameters
  await callApi(io, API_ENDPOINTS.logout, { params: { name: "lingo" } });
  // @ts-expect-error a parameter must be a string
  await callApi(io, API_ENDPOINTS.deploy, { params: { name: 1 } });

  // @ts-expect-error L49: whether a call is signed comes from the endpoint, not from an option
  await callApi(io, API_ENDPOINTS.logout, { auth: false });

  // @ts-expect-error G7: json and form are mutually exclusive
  await callApi(io, API_ENDPOINTS.deploy, {
    params: { name: "lingo" },
    json: {},
    form: new FormData(),
  });

  // These compile: the exact parameters, none for logout and loginStart.
  await callApi(io, API_ENDPOINTS.logout);
  await callApi(io, API_ENDPOINTS.loginStart, { json: {} });
  await callApi(io, API_ENDPOINTS.secretDelete, { params: { name: "a", secret: "B" } });

  const deployed = await callApi(io, API_ENDPOINTS.deploy, {
    params: { name: "lingo" },
    schema: deployResponseSchema,
  });
  expectTypeOf(deployed).toEqualTypeOf<DeployResponse>();
  const listed = await callApi(io, API_ENDPOINTS.secretList, {
    params: { name: "lingo" },
    schema: secretListResponseSchema,
  });
  expectTypeOf(listed).toEqualTypeOf<{ names: string[] }>();
}

describe("callApi types (L39 C1)", () => {
  it("takes exactly the endpoint's parameters and types its result from the schema", () => {
    // The checks are the compile-time ones above; the function is only referenced, not run.
    expect(compileTimeChecks).toBeTypeOf("function");
    expect(literalEntries).toBeTypeOf("function");
  });
});
