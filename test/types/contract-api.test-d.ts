import {
  API_ENDPOINTS,
  type API_ERROR_CODES,
  type ApiErrorCode,
  apiPath,
  type DeployManifest,
} from "@hitchapps/sdk/contract/api";
import { describe, expectTypeOf, it } from "vitest";

describe("contract/api types", () => {
  it("DeployManifest['auth'] is hitch or none and refuses app (F6)", () => {
    expectTypeOf<DeployManifest["auth"]>().toEqualTypeOf<"hitch" | "none">();
    // @ts-expect-error "app" is not an auth mode yet
    const bad: DeployManifest["auth"] = "app";
    void bad;
  });

  it("ApiErrorCode is exported and is the union of API_ERROR_CODES (F7)", () => {
    expectTypeOf<ApiErrorCode>().toEqualTypeOf<(typeof API_ERROR_CODES)[number]>();
    expectTypeOf<"invalid_request">().toExtend<ApiErrorCode>();
  });

  // sdk-api review of T4a (L35): the path's :params are checked at compile time.
  it("apiPath takes exactly the parameters of the endpoint's path", () => {
    expectTypeOf(apiPath(API_ENDPOINTS.logout)).toBeString();
    expectTypeOf(apiPath(API_ENDPOINTS.deploy, { name: "lingo" })).toBeString();
    expectTypeOf(
      apiPath(API_ENDPOINTS.secretDelete, { name: "lingo", secret: "OPENAI_API_KEY" }),
    ).toBeString();
    // @ts-expect-error deploy needs :name
    apiPath(API_ENDPOINTS.deploy);
    // @ts-expect-error a misspelled parameter
    apiPath(API_ENDPOINTS.deploy, { app: "lingo" });
    // @ts-expect-error secretDelete also needs :secret
    apiPath(API_ENDPOINTS.secretDelete, { name: "lingo" });
    // @ts-expect-error logout has no parameters
    apiPath(API_ENDPOINTS.logout, { name: "lingo" });
  });
});
