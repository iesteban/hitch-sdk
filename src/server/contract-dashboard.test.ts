import { describe, expect, it } from "vitest";
import * as api from "./contract-api";

// T3 (dashboard S2, S7, S12, S13): the contract additions the dashboard API and the CLI share.
const SHA1 = "0123456789abcdef0123456789abcdef01234567";
const SHA256 = SHA1 + "0123456789abcdef0123456789abcdef0123456789abcdef".slice(0, 24);
const base = {
  name: "hello",
  auth: "hitch",
  secrets: [],
  contractVersion: 1,
  sdkVersion: "0.0.0",
};

describe("rollback endpoint and schemas (S7)", () => {
  it("API_ENDPOINTS.rollback is POST /apps/:name/rollbacks and signed in", () => {
    const endpoint = (api.API_ENDPOINTS as Record<string, api.ApiEndpoint>).rollback;

    expect(endpoint).toEqual({ method: "POST", path: "/apps/:name/rollbacks", signedIn: true });
    expect(api.apiPath(api.API_ENDPOINTS.rollback, { name: "hello" })).toBe(
      "/apps/hello/rollbacks",
    );
  });

  it("rollbackRequestSchema takes an optional deploymentId of 1 to 64 characters and nothing else", () => {
    const schema = api.rollbackRequestSchema;

    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ deploymentId: "dep-1" }).success).toBe(true);
    expect(schema.safeParse({ deploymentId: "x".repeat(64) }).success).toBe(true);
    expect(schema.safeParse({ deploymentId: "" }).success).toBe(false);
    expect(schema.safeParse({ deploymentId: "x".repeat(65) }).success).toBe(false);
    expect(schema.safeParse({ deploymentId: "dep-1", extra: 1 }).success).toBe(false);
  });

  it("rollbackResponseSchema is the deploy response plus rolledBackTo and auth", () => {
    const ok = {
      url: "https://hello.hitchhub.org/mcp",
      deploymentId: "dep-2",
      previousAuth: "none",
      rolledBackTo: "dep-1",
      auth: "hitch",
    };

    expect(api.rollbackResponseSchema.parse(ok)).toMatchObject(ok);
    expect(api.rollbackResponseSchema.safeParse({ ...ok, rolledBackTo: undefined }).success).toBe(
      false,
    );
    expect(api.rollbackResponseSchema.safeParse({ ...ok, auth: "Hitch!" }).success).toBe(false);
    expect(api.rollbackResponseSchema.safeParse({ ...ok, url: "http://x.test/mcp" }).success).toBe(
      false,
    );
  });
});

describe("rollback deployment IDs (S7)", () => {
  const ok = {
    url: "https://hello.hitchhub.org/mcp",
    deploymentId: "dep-2",
    previousAuth: "none",
    rolledBackTo: "dep-1",
    auth: "hitch",
  };
  const badIds = [
    ["a control character", "dep-1\u001b[2K"],
    ["a newline", "dep-1\nforged line"],
    ["a C1 character", "dep-\u009b1"],
    ["a space", "dep 1"],
    ["a slash", "dep/1"],
    ["more than 64 characters", "x".repeat(65)],
  ] as const;

  it.each(badIds)("rollbackResponseSchema refuses a rolledBackTo with %s", (_n, id) => {
    expect(api.rollbackResponseSchema.safeParse({ ...ok, rolledBackTo: id }).success).toBe(false);
  });

  it.each(badIds)("rollbackResponseSchema refuses a deploymentId with %s", (_n, id) => {
    expect(api.rollbackResponseSchema.safeParse({ ...ok, deploymentId: id }).success).toBe(false);
  });

  it.each(badIds)("rollbackRequestSchema refuses a deploymentId with %s", (_n, id) => {
    expect(api.rollbackRequestSchema.safeParse({ deploymentId: id }).success).toBe(false);
  });

  it("the IDs the contract already uses still pass", () => {
    for (const id of ["dep-1", "d1a2b3", "dep-1_X", "a".repeat(32), "x".repeat(64)]) {
      expect(
        api.rollbackResponseSchema.safeParse({ ...ok, deploymentId: id, rolledBackTo: id }).success,
      ).toBe(true);
      expect(api.rollbackRequestSchema.safeParse({ deploymentId: id }).success).toBe(true);
    }
  });
});

describe("manifest refinement messages (S12)", () => {
  const issues = (extra: Record<string, unknown>) => {
    const result = api.deployManifestSchema.safeParse({ ...base, ...extra });
    return result.success ? [] : result.error.issues;
  };

  it("commit without dirty (and dirty without commit) says to send them together and to update the SDK, with a path", () => {
    for (const extra of [{ commit: SHA1 }, { dirty: true }]) {
      const found = issues(extra);
      expect(found).toHaveLength(1);
      expect(found[0]?.message).toBe(
        "The manifest's `commit` and `dirty` fields must be sent together. Update @hitchapps/sdk.",
      );
      expect(found[0]?.path.length).toBeGreaterThan(0);
    }
  });

  it("branch without a commit says the branch needs a commit and to update the SDK, with a path", () => {
    const found = issues({ branch: "main" });
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toBe(
      "The manifest's `branch` field must be sent with `commit` and `dirty`. Update @hitchapps/sdk.",
    );
    expect(found[0]?.path).toEqual(["branch"]);
  });
});

describe("API_ERROR_CODES (F16, S7)", () => {
  it.each([
    "rate_limited",
    "github_unavailable",
    "claim_limit",
    "internal_error",
    "rollback_unavailable",
  ])("lists %s and keeps the existing codes", (code) => {
    expect(api.API_ERROR_CODES).toContain(code);
    for (const existing of ["unauthorized", "deploy_in_progress", "check_failed", "deploy_first"]) {
      expect(api.API_ERROR_CODES).toContain(existing);
    }
  });
});

describe("deployManifestSchema git fields (S12)", () => {
  it("still accepts a manifest without git fields", () => {
    expect(api.deployManifestSchema.safeParse(base).success).toBe(true);
  });

  it("accepts commit with dirty, and branch with commit", () => {
    expect(
      api.deployManifestSchema.safeParse({ ...base, commit: SHA1, dirty: false }).success,
    ).toBe(true);
    expect(
      api.deployManifestSchema.safeParse({ ...base, commit: SHA256, branch: "main", dirty: true })
        .success,
    ).toBe(true);
  });

  it.each([
    ["commit without dirty", { commit: SHA1 }],
    ["dirty without commit", { dirty: true }],
    ["branch without commit", { branch: "main" }],
    ["a short commit", { commit: "abc123", dirty: false }],
    ["an uppercase commit", { commit: SHA1.toUpperCase(), dirty: false }],
    ["an empty branch", { commit: SHA1, dirty: false, branch: "" }],
    ["a 256-character branch", { commit: SHA1, dirty: false, branch: "b".repeat(256) }],
    ["a branch with a control character", { commit: SHA1, dirty: false, branch: "ma\nin" }],
    ["a non-boolean dirty", { commit: SHA1, dirty: "yes" }],
  ])("refuses %s", (_n, extra) => {
    expect(api.deployManifestSchema.safeParse({ ...base, ...extra }).success).toBe(false);
  });

  it("accepts a 255-character branch and still refuses unknown fields", () => {
    expect(
      api.deployManifestSchema.safeParse({
        ...base,
        commit: SHA1,
        dirty: false,
        branch: "b".repeat(255),
      }).success,
    ).toBe(true);
    expect(api.deployManifestSchema.safeParse({ ...base, other: 1 }).success).toBe(false);
  });
});

describe("loginPollRequestSchema name (S2)", () => {
  it("accepts handle alone, as an older CLI sends it", () => {
    expect(api.loginPollRequestSchema.safeParse({ handle: "h" }).success).toBe(true);
  });

  it("accepts a name of 1 to 64 characters", () => {
    expect(api.loginPollRequestSchema.safeParse({ handle: "h", name: "laptop" }).success).toBe(
      true,
    );
    expect(
      api.loginPollRequestSchema.safeParse({ handle: "h", name: "n".repeat(64) }).success,
    ).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["65 characters", "n".repeat(65)],
    ["a control character", "lap\ttop"],
  ])("refuses a name that is %s", (_n, name) => {
    expect(api.loginPollRequestSchema.safeParse({ handle: "h", name }).success).toBe(false);
  });

  it("still refuses unknown fields", () => {
    expect(api.loginPollRequestSchema.safeParse({ handle: "h", extra: 1 }).success).toBe(false);
  });
});
