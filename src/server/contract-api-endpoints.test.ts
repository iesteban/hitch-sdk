import * as viaPackage from "@hitchapps/sdk/contract/api";
import { describe, expect, it } from "vitest";
import * as api from "./contract-api";

// S12 (hitch-deploy L30): the paths and methods the CLI calls and T6 registers, as constants.
const ROWS = [
  ["POST", "/login/start"],
  ["POST", "/login/poll"],
  ["POST", "/logout"],
  ["POST", "/apps/:name/deployments"],
  ["PUT", "/apps/:name/secrets"],
  ["GET", "/apps/:name/secrets"],
  ["DELETE", "/apps/:name/secrets/:secret"],
  ["POST", "/apps/:name/rollbacks"],
] as const;

describe("API_ENDPOINTS (S12)", () => {
  it("API_ENDPOINTS lists every CLI endpoint with its method and path", () => {
    const listed = Object.values(api.API_ENDPOINTS).map((e) => [e.method, e.path]);

    expect(listed).toHaveLength(ROWS.length);
    expect(listed).toEqual(expect.arrayContaining(ROWS.map((r) => [...r])));
  });

  it("is exported from @hitchapps/sdk/contract/api", () => {
    expect(api.API_ENDPOINTS).toBeDefined();
    expect(viaPackage.API_ENDPOINTS).toBe(api.API_ENDPOINTS);
    expect(viaPackage.apiPath).toBe(api.apiPath);
  });
});

describe("apiPath (S12)", () => {
  // Widened to ApiEndpoint on purpose: the runtime checks below are what protect such a caller.
  const find = (method: string, path: string): api.ApiEndpoint => {
    const entry = Object.values(api.API_ENDPOINTS).find(
      (e) => e.method === method && e.path === path,
    );
    if (!entry) throw new Error(`no endpoint ${method} ${path}`);
    return entry;
  };

  it("apiPath fills :name and :secret and refuses a missing parameter", () => {
    expect(api.apiPath(find("POST", "/login/start"), {})).toBe("/login/start");
    expect(api.apiPath(find("POST", "/apps/:name/deployments"), { name: "lingo" })).toBe(
      "/apps/lingo/deployments",
    );
    expect(
      api.apiPath(find("DELETE", "/apps/:name/secrets/:secret"), {
        name: "lingo",
        secret: "OPENAI_API_KEY",
      }),
    ).toBe("/apps/lingo/secrets/OPENAI_API_KEY");
    expect(() => api.apiPath(find("POST", "/apps/:name/deployments"), {})).toThrow(TypeError);
    expect(() =>
      api.apiPath(find("DELETE", "/apps/:name/secrets/:secret"), { name: "lingo" }),
    ).toThrow(TypeError);
  });

  // sdk-api review of T4a (L35): ".." would collapse the path when resolved as a URL.
  it("refuses an empty, . or .. parameter", () => {
    const deploy = find("POST", "/apps/:name/deployments");
    for (const name of ["", ".", ".."]) {
      expect(() => api.apiPath(deploy, { name })).toThrow(TypeError);
    }
    expect(api.apiPath(deploy, { name: "a.b" })).toBe("/apps/a.b/deployments");
  });

  it("encodes each parameter with encodeURIComponent", () => {
    const path = api.apiPath(find("DELETE", "/apps/:name/secrets/:secret"), {
      name: "a/b",
      secret: "x y?#%",
    });

    expect(path).toBe(`/apps/${encodeURIComponent("a/b")}/secrets/${encodeURIComponent("x y?#%")}`);
    expect(path).not.toContain("a/b");
  });
});

describe("API_ERROR_CODES (S12, F7)", () => {
  it("includes invalid_request and keeps the earlier codes", () => {
    expect(api.API_ERROR_CODES).toContain("invalid_request");
    expect(api.API_ERROR_CODES).toContain("unauthorized");
    expect(api.API_ERROR_CODES).toContain("undeclared_secret");
  });
});
