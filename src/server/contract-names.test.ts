import { describe, expect, it } from "vitest";
import * as contract from "./contract";
import { createApp } from "./index";

describe("contract: the app name rule (ADR 0024 D5)", () => {
  it.each(["a", "lingo", "my-app2", "a--b", "abc--d", "9lives", "x".repeat(63)])(
    "accepts the name %j",
    (name) => {
      expect(contract.isAppName(name)).toBe(true);
      expect(() => contract.checkAppName(name)).not.toThrow();
    },
  );

  it.each([
    "",
    "My App",
    "my_app",
    "-app",
    "app-",
    "a".repeat(64),
    "xn--abc",
    "ck--123",
    "zz--zz",
    "app.name",
    "app name",
  ])("refuses the name %j", (name) => {
    expect(contract.isAppName(name)).toBe(false);
    expect(() => contract.checkAppName(name)).toThrow(TypeError);
  });

  it("refuses a value that isn't a string", () => {
    expect(contract.isAppName(42)).toBe(false);
    expect(contract.isAppName(undefined)).toBe(false);
  });

  it("explains the refusal in plain language, quoting the name", () => {
    expect(() => contract.checkAppName("xn--abc")).toThrow(
      /Invalid app name "xn--abc": an app name must be a lowercase DNS label, 1-63 characters of a-z, 0-9 and "-", not starting or ending with "-" and without "--" as its third and fourth characters\./,
    );
  });

  it("says how to fix the name (C9)", () => {
    expect(() => contract.checkAppName("xn--abc")).toThrow(/hitch\.json/);
    expect(contract.APP_NAME_MESSAGES.invalid("xn--abc")).toContain('"xn--abc"');
    expect(contract.APP_NAME_MESSAGES.invalid("xn--abc")).toContain("hitch.json");
  });
});

describe("contract: reserved labels (ADR 0024 D5)", () => {
  it.each([
    "app",
    "auth",
    "www",
    "api",
    "admin",
    "docs",
    "status",
    "mail",
    "email",
    "api-staging",
    "dashboard",
    "help",
    "support",
    "blog",
    "hitch",
    "staging",
    "cdn",
    "static",
    "login",
    "account",
    "billing",
  ])("reserves %j", (name) => {
    expect(contract.isReservedAppName(name)).toBe(true);
    expect(contract.RESERVED_APP_NAMES).toContain(name);
  });

  it("does not reserve an ordinary name", () => {
    expect(contract.isReservedAppName("lingo")).toBe(false);
  });

  it("keeps the reserved list apart from the name rule: reserved labels are valid names", () => {
    expect(contract.isAppName("auth")).toBe(true);
    expect(contract.isAppName("api-staging")).toBe(true);
  });

  it("only lists labels that satisfy the name rule", () => {
    for (const name of contract.RESERVED_APP_NAMES) expect(contract.isAppName(name)).toBe(true);
  });

  it("reserves every label added in C7, and each is itself a valid name", () => {
    const added = [
      "mcp",
      "oauth",
      "sso",
      "id",
      "accounts",
      "signin",
      "signup",
      "register",
      "logout",
      "apps",
      "marketplace",
      "console",
      "portal",
      "dev",
      "preview",
      "prod",
      "production",
      "test",
      "sandbox",
      "autodiscover",
      "autoconfig",
      "wpad",
      "isatap",
      "smtp",
      "imap",
      "pop",
      "webmail",
      "mx",
      "ns1",
      "ns2",
      "security",
      "abuse",
      "legal",
      "privacy",
      "terms",
      "pricing",
      "assets",
      "media",
      "files",
      "gateway",
      "connect",
    ];
    for (const name of added) {
      expect(contract.isReservedAppName(name), name).toBe(true);
      expect(contract.RESERVED_APP_NAMES, name).toContain(name);
      expect(contract.isAppName(name), name).toBe(true);
    }
  });
});

describe("contract: checkRegistrableAppName (C9)", () => {
  it("accepts a valid, unreserved name", () => {
    expect(() => contract.checkRegistrableAppName("lingo")).not.toThrow();
  });

  it.each(["xn--abc", "My App", "", 42, undefined])(
    "refuses the invalid name %j with the name-rule message, as a TypeError",
    (name) => {
      expect(() => contract.checkRegistrableAppName(name)).toThrow(TypeError);
      expect(() => contract.checkRegistrableAppName(name)).toThrow(/Invalid app name/);
    },
  );

  it("uses the name-rule message from APP_NAME_MESSAGES", () => {
    expect(() => contract.checkRegistrableAppName("xn--abc")).toThrow(
      contract.APP_NAME_MESSAGES.invalid("xn--abc"),
    );
  });

  it("refuses a reserved label with the reserved message, as a TypeError", () => {
    expect(() => contract.checkRegistrableAppName("auth")).toThrow(TypeError);
    expect(() => contract.checkRegistrableAppName("auth")).toThrow(
      'The name "auth" is reserved by Hitch. Choose another "name" in hitch.json and createApp.',
    );
    expect(() => contract.checkRegistrableAppName("auth")).toThrow(
      contract.APP_NAME_MESSAGES.reserved("auth"),
    );
  });

  it("no longer exports checkAppNameAvailable (renamed)", () => {
    expect("checkAppNameAvailable" in contract).toBe(false);
  });
});

describe("contract: the app ID shape (ADR 0024 D2)", () => {
  it("accepts 32 characters and refuses 33 (C2)", () => {
    expect(contract.isAppId("a".repeat(32))).toBe(true);
    expect(contract.isAppId("a".repeat(33))).toBe(false);
  });

  it.each(["a1b2c3", "0", "x".repeat(26), "abc123def456ghi789"])("accepts the ID %j", (id) => {
    expect(contract.isAppId(id)).toBe(true);
  });

  it.each(["", "A1", "a:b", "a.b", "a-b", "a_b", "a b", "a/b", "é"])("refuses the ID %j", (id) => {
    expect(contract.isAppId(id)).toBe(false);
  });

  it("refuses a value that isn't a string", () => {
    expect(contract.isAppId(1)).toBe(false);
    expect(contract.isAppId(null)).toBe(false);
  });
});

describe("createApp uses the contract's name rule (one source)", () => {
  it.each(["lingo", "my-app2", "a", "a--b", "x".repeat(63)])(
    "still loads with the name %j, accepted before",
    (name) => {
      expect(createApp({ name }).name).toBe(name);
    },
  );

  it.each(["xn--abc", "ck--123"])(
    "now refuses the name %j, with -- in the third and fourth positions",
    (name) => {
      expect(() => createApp({ name })).toThrow(/app name/i);
      expect(() => createApp({ name })).toThrow(JSON.stringify(name));
    },
  );

  it("pins createApp's full error for a name invalid before T2, from the shared message (C13)", () => {
    expect(() => createApp({ name: "My App" })).toThrow(TypeError);
    expect(() => createApp({ name: "My App" })).toThrow(
      contract.APP_NAME_MESSAGES.invalid("My App"),
    );
    expect(() => createApp({ name: "xn--abc" })).toThrow(
      contract.APP_NAME_MESSAGES.invalid("xn--abc"),
    );
  });

  it.each(["auth", "www", "api-staging"])(
    "does not refuse the reserved label %j in local development",
    (name) => {
      expect(createApp({ name }).name).toBe(name);
    },
  );
});
