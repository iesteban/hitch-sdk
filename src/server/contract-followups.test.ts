import { describe, expect, it } from "vitest";
import * as contract from "./contract";
import * as api from "./contract-api";

const manifest = {
  name: "lingo",
  auth: "hitch",
  secrets: ["OPENAI_API_KEY"],
  contractVersion: 1,
  sdkVersion: "0.1.0",
};

describe("responses tolerate what a newer API may send (F2)", () => {
  it("responses accept an auth mode and IDs a newer API may send", () => {
    const base = { url: "https://lingo.hitchhub.org/mcp", deploymentId: "dep-1_X" };

    expect(api.deployResponseSchema.safeParse({ ...base, previousAuth: "app" }).success).toBe(true);
    expect(api.deployResponseSchema.safeParse({ ...base, previousAuth: "future" }).success).toBe(
      true,
    );
    expect(api.deployResponseSchema.safeParse({ ...base, previousAuth: null }).success).toBe(true);
    expect(api.deployResponseSchema.safeParse({ ...base, previousAuth: 3 }).success).toBe(false);
  });

  it("response secret names are plain strings, requests still refuse them", () => {
    for (const name of ["lower_case", "HITCH_RESERVED", "x".repeat(80)]) {
      expect(api.secretListResponseSchema.safeParse({ names: [name] }).success).toBe(true);
      expect(api.secretPutResponseSchema.safeParse({ name }).success).toBe(true);
      expect(api.secretDeleteResponseSchema.safeParse({ name }).success).toBe(true);
      expect(api.secretPutRequestSchema.safeParse({ name, value: "v" }).success).toBe(false);
      expect(api.secretDeleteRequestSchema.safeParse({ name }).success).toBe(false);
    }
  });

  it("still refuses a non-string secret name in a response", () => {
    expect(api.secretListResponseSchema.safeParse({ names: [1] }).success).toBe(false);
  });

  it("loginPollResponseSchema has no catch-all: an unknown status fails to parse", () => {
    expect(api.loginPollResponseSchema.safeParse({ status: "slow_down" }).success).toBe(false);
    expect(api.loginPollResponseSchema.safeParse({ status: "pending" }).success).toBe(true);
  });
});

describe("duplicate secret names (F4)", () => {
  it("reports one issue per duplicated name, not per repeat", () => {
    const parsed = api.deployManifestSchema.safeParse({
      ...manifest,
      secrets: ["A_KEY", "A_KEY", "A_KEY", "B_KEY", "B_KEY"],
    });

    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const messages = parsed.error.issues.map((i) => i.message);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("A_KEY");
    expect(messages[1]).toContain("B_KEY");
  });

  it("decodeSecretNames gives one message for non-JSON and for a non-array", () => {
    const messageOf = (value: string) => {
      try {
        contract.decodeSecretNames(value);
      } catch (error) {
        return (error as Error).message;
      }
      return undefined;
    };

    expect(messageOf("{not json")).toBeDefined();
    expect(messageOf("{not json")).toBe(messageOf('{"a":1}'));
    expect(messageOf("{not json")).toBe(messageOf("[1]"));
  });
});

describe("isWidgetName (F12, contract half)", () => {
  it("is exported from the contract and applies WIDGET_NAME_RULE", () => {
    expect(contract.isWidgetName("greeting")).toBe(true);
    expect(contract.isWidgetName("__proto__")).toBe(true);
    expect(contract.isWidgetName("a".repeat(128))).toBe(true);
    expect(contract.isWidgetName("a".repeat(129))).toBe(false);
    expect(contract.isWidgetName("")).toBe(false);
    expect(contract.isWidgetName("my widget")).toBe(false);
    expect(contract.isWidgetName(42)).toBe(false);
    expect(contract.isWidgetName(undefined)).toBe(false);
  });

  it("has one shared message that names the bad name and the rule", () => {
    const message = contract.WIDGET_NAME_MESSAGES.invalid("my widget");

    expect(message).toContain('"my widget"');
    expect(message).toContain("1-128");
  });
});
