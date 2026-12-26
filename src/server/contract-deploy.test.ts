import { describe, expect, it } from "vitest";
import * as contract from "./contract";
import type { ApiError, DeployManifest, DeployResponse } from "./contract-api";
import * as api from "./contract-api";

const manifest = {
  name: "lingo",
  auth: "hitch",
  secrets: ["OPENAI_API_KEY"],
  contractVersion: 1,
  sdkVersion: "0.1.0",
};

describe("contract: the deploy manifest (ADR 0023 D5, ADR 0024 D4)", () => {
  it("parses a valid manifest and returns its fields", () => {
    expect(api.deployManifestSchema.parse(manifest)).toEqual(manifest);
  });

  it("accepts auth none and no secrets", () => {
    const parsed = api.deployManifestSchema.safeParse({
      ...manifest,
      auth: "none",
      secrets: [],
    });
    expect(parsed.success).toBe(true);
  });

  it("refuses auth app with a clear message", () => {
    const parsed = api.deployManifestSchema.safeParse({ ...manifest, auth: "app" });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ["auth"],
        message: 'The auth mode "app" is not yet supported. Use "hitch" or "none".',
      }),
    );
  });

  it("types auth as hitch or none only", () => {
    const auth: DeployManifest["auth"] = "none";
    expect(["hitch", "none"]).toContain(auth);
  });

  it("refuses an unknown auth mode with its own message", () => {
    const parsed = api.deployManifestSchema.safeParse({ ...manifest, auth: "basic" });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ["auth"],
        message: 'Unknown auth mode. Use "hitch" or "none".',
      }),
    );
  });

  it("refuses an invalid app name", () => {
    expect(api.deployManifestSchema.safeParse({ ...manifest, name: "xn--abc" }).success).toBe(
      false,
    );
  });

  it("leaves reserved labels to the registration check, not the manifest schema", () => {
    expect(api.deployManifestSchema.safeParse({ ...manifest, name: "auth" }).success).toBe(true);
  });

  it.each(["lowercase", "1ABC", "HAS-DASH", "HAS SPACE", "", "HITCH_APP_ID"])(
    "refuses the secret name %j, which isn't a usable env name",
    (secret) => {
      expect(api.deployManifestSchema.safeParse({ ...manifest, secrets: [secret] }).success).toBe(
        false,
      );
    },
  );

  it("refuses duplicate secret names", () => {
    expect(
      api.deployManifestSchema.safeParse({ ...manifest, secrets: ["A_KEY", "A_KEY"] }).success,
    ).toBe(false);
  });

  it("refuses undeclared fields (the developer controls nothing but these)", () => {
    expect(
      api.deployManifestSchema.safeParse({ ...manifest, services: [{ binding: "X" }] }).success,
    ).toBe(false);
  });

  it.each(["name", "auth", "secrets", "contractVersion", "sdkVersion"])(
    "refuses a manifest without %s",
    (field) => {
      const { [field]: _omitted, ...rest } = manifest as Record<string, unknown>;
      expect(api.deployManifestSchema.safeParse(rest).success).toBe(false);
    },
  );

  it("refuses a contract version that isn't a positive integer", () => {
    expect(api.deployManifestSchema.safeParse({ ...manifest, contractVersion: 0 }).success).toBe(
      false,
    );
    expect(api.deployManifestSchema.safeParse({ ...manifest, contractVersion: "1" }).success).toBe(
      false,
    );
  });
});

describe("contract: the deploy response (ADR 0023 D5)", () => {
  const response: DeployResponse = {
    url: "https://lingo.hitch.example/mcp",
    deploymentId: "d1a2b3",
    previousAuth: null,
  };

  it("parses the connector URL and the deployment ID", () => {
    expect(api.deployResponseSchema.parse(response)).toEqual(response);
  });

  it("refuses a URL that isn't a URL, and a missing deployment ID", () => {
    expect(api.deployResponseSchema.safeParse({ ...response, url: "nope" }).success).toBe(false);
    expect(api.deployResponseSchema.safeParse({ url: response.url }).success).toBe(false);
  });
});

describe("contract: secrets API (ADR 0023 D6)", () => {
  it("parses a put request with a name and a value", () => {
    const body = { name: "OPENAI_API_KEY", value: "test-secret" };
    expect(api.secretPutRequestSchema.parse(body)).toEqual(body);
  });

  it("refuses a put with an invalid name or a non-string value", () => {
    expect(api.secretPutRequestSchema.safeParse({ name: "lower", value: "x" }).success).toBe(false);
    expect(api.secretPutRequestSchema.safeParse({ name: "A_KEY", value: 1 }).success).toBe(false);
  });

  it("answers a put with the name only, never the value", () => {
    expect(api.secretPutResponseSchema.parse({ name: "A_KEY" })).toEqual({ name: "A_KEY" });
    expect(api.secretPutResponseSchema.parse({ name: "A_KEY", value: "test-secret" })).toEqual({
      name: "A_KEY",
    });
  });

  it("lists names only", () => {
    expect(api.secretListResponseSchema.parse({ names: ["A_KEY", "B_KEY"] })).toEqual({
      names: ["A_KEY", "B_KEY"],
    });
    expect(
      api.secretListResponseSchema.safeParse({
        names: [{ name: "A_KEY", value: "test-secret" }],
      }).success,
    ).toBe(false);
  });

  it("parses a delete request and response by name", () => {
    expect(api.secretDeleteRequestSchema.parse({ name: "A_KEY" })).toEqual({ name: "A_KEY" });
    expect(api.secretDeleteResponseSchema.parse({ name: "A_KEY" })).toEqual({
      name: "A_KEY",
    });
    expect(api.secretDeleteRequestSchema.safeParse({ name: "a key" }).success).toBe(false);
  });
});

describe("contract: login (ADR 0023 D2)", () => {
  const start = {
    handle: "opaque-handle",
    userCode: "WDJB-MJHT",
    verificationUri: "https://github.com/login/device",
    expiresIn: 900,
    interval: 5,
  };

  it("parses the login start response: an opaque handle, the user code and the URL", () => {
    expect(api.loginStartResponseSchema.parse(start)).toEqual(start);
  });

  it("never hands a device code on to the CLI", () => {
    const parsed = api.loginStartResponseSchema.parse({ ...start, deviceCode: "gh-device-code" });
    expect(parsed).toEqual(start);
    expect(parsed).not.toHaveProperty("deviceCode");
  });

  it("parses the poll request by handle", () => {
    expect(api.loginPollRequestSchema.parse({ handle: "opaque-handle" })).toEqual({
      handle: "opaque-handle",
    });
    expect(
      api.loginPollRequestSchema.safeParse({ handle: "opaque-handle", deviceCode: "x" }).success,
    ).toBe(false);
  });

  it("parses each poll answer: pending, complete with a token, denied, expired", () => {
    expect(api.loginPollResponseSchema.parse({ status: "pending" })).toEqual({
      status: "pending",
    });
    expect(api.loginPollResponseSchema.parse({ status: "complete", token: "t" })).toEqual({
      status: "complete",
      token: "t",
    });
    expect(api.loginPollResponseSchema.parse({ status: "denied" })).toEqual({
      status: "denied",
    });
    expect(api.loginPollResponseSchema.parse({ status: "expired" })).toEqual({
      status: "expired",
    });
  });

  it("refuses a complete answer without a token, and an unknown status", () => {
    expect(api.loginPollResponseSchema.safeParse({ status: "complete" }).success).toBe(false);
    expect(api.loginPollResponseSchema.safeParse({ status: "maybe" }).success).toBe(false);
  });
});

describe("contract: the HITCH_* bindings the deploy API sets (ADR 0023 D5, D6)", () => {
  it("names them", () => {
    expect(contract.HITCH_BINDINGS).toEqual({
      appId: "HITCH_APP_ID",
      appName: "HITCH_APP_NAME",
      environment: "HITCH_ENVIRONMENT",
      secretNames: "HITCH_SECRET_NAMES",
    });
  });
});

describe("contract: compatibility date and flags (ADR 0023 D11)", () => {
  it("is a date of at least 2026-08-04, when Node.js compatibility became the default", () => {
    expect(contract.COMPATIBILITY_DATE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(contract.COMPATIBILITY_DATE >= "2026-08-04").toBe(true);
  });

  it("is exactly 2026-10-01 (C3)", () => {
    expect(contract.COMPATIBILITY_DATE).toBe("2026-10-01");
  });

  it("carries exactly global_fetch_strictly_public", () => {
    expect([...contract.COMPATIBILITY_FLAGS]).toEqual(["global_fetch_strictly_public"]);
  });

  it("COMPATIBILITY_FLAGS never holds legacy_error_serialization", () => {
    expect(contract.COMPATIBILITY_FLAGS).not.toContain("legacy_error_serialization");
  });

  it("never turns Node.js compatibility off", () => {
    for (const flag of contract.COMPATIBILITY_FLAGS) {
      expect(flag.startsWith("no_nodejs_compat")).toBe(false);
    }
  });
});

describe("contract: C5, responses tolerate added fields and requests stay strict", () => {
  const cases: [string, { parse: (v: unknown) => unknown }, Record<string, unknown>][] = [
    [
      "deploy response",
      api.deployResponseSchema,
      { url: "https://a.hitch.example/mcp", deploymentId: "d1", previousAuth: "hitch" },
    ],
    ["secret put response", api.secretPutResponseSchema, { name: "A_KEY" }],
    ["secret list response", api.secretListResponseSchema, { names: ["A_KEY"] }],
    ["secret delete response", api.secretDeleteResponseSchema, { name: "A_KEY" }],
    [
      "login start response",
      api.loginStartResponseSchema,
      {
        handle: "h",
        userCode: "C",
        verificationUri: "https://github.com/login/device",
        expiresIn: 900,
        interval: 5,
      },
    ],
    ["login poll pending", api.loginPollResponseSchema, { status: "pending" }],
    ["login poll complete", api.loginPollResponseSchema, { status: "complete", token: "t" }],
    ["login poll denied", api.loginPollResponseSchema, { status: "denied" }],
    ["login poll expired", api.loginPollResponseSchema, { status: "expired" }],
    ["api error", api.apiErrorSchema, { error: "name_taken", message: "m" }],
  ];

  it.each(cases)("a %s with an extra field still parses", (_n, schema, body) => {
    expect(() => schema.parse({ ...body, addedLater: 1 })).not.toThrow();
  });

  it.each([
    ["manifest", api.deployManifestSchema, manifest],
    ["secret put request", api.secretPutRequestSchema, { name: "A_KEY", value: "v" }],
    ["secret delete request", api.secretDeleteRequestSchema, { name: "A_KEY" }],
    ["login poll request", api.loginPollRequestSchema, { handle: "h" }],
  ])("a %s with an extra field is refused", (_n, schema, body) => {
    expect(schema.safeParse(body).success).toBe(true);
    expect(schema.safeParse({ ...body, extra: 1 }).success).toBe(false);
  });
});

describe("contract: C6, previousAuth and API errors", () => {
  const base = { url: "https://a.hitch.example/mcp", deploymentId: "d1" };

  it.each(["hitch", "none", null])("accepts previousAuth %j", (previousAuth) => {
    expect(api.deployResponseSchema.parse({ ...base, previousAuth }).previousAuth).toBe(
      previousAuth,
    );
  });

  // F2 (L16): a response accepts an auth mode a newer API may send, so "app" now parses.
  it("requires previousAuth as a string or null", () => {
    expect(api.deployResponseSchema.safeParse(base).success).toBe(false);
    expect(api.deployResponseSchema.safeParse({ ...base, previousAuth: 1 }).success).toBe(false);
  });

  // G2 (L60): a newer mode still parses, but nothing that could drive a terminal.
  it("accepts a new lowercase previousAuth word", () => {
    expect(api.deployResponseSchema.parse({ ...base, previousAuth: "future" }).previousAuth).toBe(
      "future",
    );
  });

  it.each([
    ["a control character", "hi\u001b[2Kx"],
    ["a newline", "no\nne"],
    ["an uppercase letter", "Hitch"],
    ["a space", "no ne"],
    ["17 characters", "a".repeat(17)],
    ["no characters", ""],
  ])("refuses a previousAuth with %s", (_n, previousAuth) => {
    expect(api.deployResponseSchema.safeParse({ ...base, previousAuth }).success).toBe(false);
  });

  it("accepts a previousAuth of 16 characters", () => {
    const previousAuth = "a".repeat(16);
    expect(api.deployResponseSchema.safeParse({ ...base, previousAuth }).success).toBe(true);
  });

  it("parses an API error and keeps an unknown code", () => {
    const known: ApiError = { error: "name_taken", message: "That name is taken." };
    expect(api.apiErrorSchema.parse(known)).toEqual(known);
    expect(api.apiErrorSchema.parse({ error: "from_the_future", message: "m" }).error).toBe(
      "from_the_future",
    );
    expect(api.apiErrorSchema.safeParse({ error: "name_taken" }).success).toBe(false);
  });

  it("exports the known codes", () => {
    expect([...api.API_ERROR_CODES].sort()).toEqual(
      [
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
      ].sort(),
    );
  });
});

describe("contract: C10, secret limits, https URLs and deployment IDs", () => {
  const put = (value: string) => api.secretPutRequestSchema.safeParse({ name: "A_KEY", value });

  it("refuses an empty secret value", () => {
    const parsed = put("");
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toContainEqual(expect.objectContaining({ path: ["value"] }));
  });

  it("accepts 5,120 UTF-8 bytes and refuses 5,121", () => {
    expect(put("a".repeat(5120)).success).toBe(true);
    expect(put("a".repeat(5121)).success).toBe(false);
  });

  it("counts bytes, not characters", () => {
    expect(put("é".repeat(2560)).success).toBe(true);
    expect(put("é".repeat(2561)).success).toBe(false);
    expect(put("€".repeat(1706)).success).toBe(true);
    expect(put("€".repeat(1707)).success).toBe(false);
  });

  it("accepts a 64-character secret name and refuses 65", () => {
    const name = (n: number) => `A${"B".repeat(n - 1)}`;
    expect(api.secretPutRequestSchema.safeParse({ name: name(64), value: "v" }).success).toBe(true);
    expect(api.secretPutRequestSchema.safeParse({ name: name(65), value: "v" }).success).toBe(
      false,
    );
  });

  it.each(["lowercase", "HITCH_APP_ID"])(
    "names secret %j in the message and says to rename it in hitch.json",
    (secret) => {
      const parsed = api.deployManifestSchema.safeParse({ ...manifest, secrets: [secret] });
      const messages = (parsed.error?.issues ?? []).map((i) => i.message).join("\n");
      expect(messages).toContain(secret);
      expect(messages).toContain("hitch.json");
    },
  );

  it("does the same for a duplicate and for a put", () => {
    const dup = api.deployManifestSchema.safeParse({ ...manifest, secrets: ["A_KEY", "A_KEY"] });
    const dupMessages = (dup.error?.issues ?? []).map((i) => i.message).join("\n");
    expect(dupMessages).toContain("A_KEY");
    expect(dupMessages).toContain("hitch.json");
    const bad = api.secretPutRequestSchema.safeParse({ name: "bad name", value: "v" });
    const badMessages = (bad.error?.issues ?? []).map((i) => i.message).join("\n");
    expect(badMessages).toContain("bad name");
    expect(badMessages).toContain("hitch.json");
  });

  it.each(["javascript:alert(1)", "http://a.hitch.example/mcp"])(
    "refuses the URL %j in a deploy response",
    (url) => {
      expect(
        api.deployResponseSchema.safeParse({ url, deploymentId: "d1", previousAuth: null }).success,
      ).toBe(false);
    },
  );

  it("refuses a non-https verification URI", () => {
    const start = { handle: "h", userCode: "C", expiresIn: 900, interval: 5 };
    for (const verificationUri of ["javascript:alert(1)", "http://github.com/login/device"]) {
      expect(api.loginStartResponseSchema.safeParse({ ...start, verificationUri }).success).toBe(
        false,
      );
    }
  });

  // F2 (L16): a response's IDs are plain strings, so a newer ID format still parses.
  it("requires a non-empty deploymentId string", () => {
    const parse = (deploymentId: string) =>
      api.deployResponseSchema.safeParse({
        url: "https://a.hitch.example/mcp",
        deploymentId,
        previousAuth: null,
      }).success;
    expect(parse("d1a2b3")).toBe(true);
    expect(parse("a".repeat(32))).toBe(true);
    expect(parse("")).toBe(false);
    expect(
      api.deployResponseSchema.safeParse({
        url: "https://a.hitch.example/mcp",
        deploymentId: 1,
        previousAuth: null,
      }).success,
    ).toBe(false);
    expect(
      api.deployResponseSchema.safeParse({ url: "https://a.hitch.example/mcp", previousAuth: null })
        .success,
    ).toBe(false);
  });
});

describe("contract: C11, the HITCH_SECRET_NAMES value", () => {
  it("round-trips a list of names through a JSON array", () => {
    const names = ["OPENAI_API_KEY", "B_KEY"];
    const encoded = contract.encodeSecretNames(names);
    expect(JSON.parse(encoded)).toEqual(names);
    expect(contract.decodeSecretNames(encoded)).toEqual(names);
    expect(contract.decodeSecretNames(contract.encodeSecretNames([]))).toEqual([]);
  });

  it.each(["not json", '{"a":1}', '"A_KEY"', "42", "[1,2]", ""])(
    "throws a TypeError decoding %j",
    (value) => {
      expect(() => contract.decodeSecretNames(value)).toThrow(TypeError);
    },
  );
});

describe("contract: the deploy response's undeclared secrets (F23, L93)", () => {
  const base = { url: "https://a.hitch.example/mcp", deploymentId: "d1", previousAuth: null };

  it("deployResponseSchema keeps undeclaredSecrets and accepts an answer without it", () => {
    const names = ["OLD_KEY", "STRIPE_KEY"];
    expect(api.deployResponseSchema.parse({ ...base, undeclaredSecrets: names })).toEqual({
      ...base,
      undeclaredSecrets: names,
    });
    expect(api.deployResponseSchema.parse({ ...base, undeclaredSecrets: [] })).toEqual({
      ...base,
      undeclaredSecrets: [],
    });
    // An answer from an API older than F23 still parses, and gains no field.
    expect(api.deployResponseSchema.parse(base)).toEqual(base);
    expect(
      api.deployResponseSchema.safeParse({ ...base, undeclaredSecrets: "OLD_KEY" }).success,
    ).toBe(false);
    expect(api.deployResponseSchema.safeParse({ ...base, undeclaredSecrets: [1] }).success).toBe(
      false,
    );
  });

  it("keeps the field string[] | undefined: null is refused (a pin, passes today)", () => {
    expect(api.deployResponseSchema.safeParse({ ...base, undeclaredSecrets: null }).success).toBe(
      false,
    );
  });
});

describe("contract: the deploy response's quotaPause and the app_limit code (quotas T4b)", () => {
  const base = { url: "https://a.hitch.example/mcp", deploymentId: "d1", previousAuth: null };
  const until = Date.UTC(2027, 0, 1);

  it("API_ERROR_CODES lists app_limit", () => {
    expect(api.API_ERROR_CODES).toContain("app_limit");
    expect(api.apiErrorSchema.parse({ error: "app_limit", message: "m" }).error).toBe("app_limit");
  });

  it("a deploy answer without quotaPause stays valid and gains no field", () => {
    const parsed = api.deployResponseSchema.parse(base);
    expect(parsed).toEqual(base);
    expect("quotaPause" in parsed).toBe(false);
  });

  it("keeps quotaPause { quota, until } for requests and storage", () => {
    for (const quota of ["requests", "storage"]) {
      expect(api.deployResponseSchema.parse({ ...base, quotaPause: { quota, until } })).toEqual({
        ...base,
        quotaPause: { quota, until },
      });
    }
  });

  it("accepts a quota string it doesn't know and keeps it in the parsed result", () => {
    const quotaPause = { quota: "seats_from_the_future", until };
    const parsed = api.deployResponseSchema.safeParse({ ...base, quotaPause });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.quotaPause).toEqual(quotaPause);
  });

  it("refuses a quotaPause whose quota isn't a string or whose until isn't a number", () => {
    const bad = [
      { quota: 1, until },
      { quota: "requests", until: "2027-01-01" },
      { quota: "requests" },
      null,
    ];
    for (const quotaPause of bad) {
      expect(api.deployResponseSchema.safeParse({ ...base, quotaPause }).success).toBe(false);
    }
  });
});

describe("contract: the deploy response's sharePause (abuse T38, S17)", () => {
  const base = { url: "https://a.hitch.example/mcp", deploymentId: "d1", previousAuth: null };
  const sharePause = { app: "first-app", until: Date.UTC(2027, 0, 1) };

  it("a deploy answer without sharePause still parses", () => {
    const parsed = api.deployResponseSchema.parse(base);
    expect(parsed).toEqual(base);
    expect("sharePause" in parsed).toBe(false);
  });

  it("keeps sharePause { app, until }", () => {
    expect(api.deployResponseSchema.parse({ ...base, sharePause })).toEqual({
      ...base,
      sharePause,
    });
  });

  it("refuses a sharePause whose app or until is missing, or app isn't a string or until a number", () => {
    const bad = [
      { app: 1, until: sharePause.until },
      { app: "first-app", until: "2027-01-01T00:00:00.000Z" },
      { app: "first-app" },
      { until: sharePause.until },
      null,
    ];
    for (const value of bad) {
      expect(api.deployResponseSchema.safeParse({ ...base, sharePause: value }).success).toBe(
        false,
      );
    }
  });
});
