import { describe, expect, it } from "vitest";
import { API_ENDPOINTS, loginStartResponseSchema } from "./contract-api";

// L49 and L53 (hitch-deploy): each endpoint says whether it needs a signed-in user (`signedIn`,
// not `auth`, which is an app's auth mode), so callApi and T6's middleware both read it.
describe("API_ENDPOINTS signedIn flag (S12, L49, L53)", () => {
  it("every entry has a boolean signedIn flag and no auth property", () => {
    for (const [name, endpoint] of Object.entries(API_ENDPOINTS)) {
      expect(typeof (endpoint as { signedIn?: unknown }).signedIn, name).toBe("boolean");
      expect("auth" in endpoint, name).toBe(false);
    }
  });

  it("loginStart and loginPoll are signedIn: false and every other endpoint is signedIn: true", () => {
    const flags = Object.fromEntries(
      Object.entries(API_ENDPOINTS).map(([name, e]) => [
        name,
        (e as { signedIn?: boolean }).signedIn,
      ]),
    );

    expect(flags).toEqual({
      loginStart: false,
      loginPoll: false,
      logout: true,
      deploy: true,
      secretPut: true,
      secretList: true,
      secretDelete: true,
      rollback: true,
    });
  });
});

// E3 (L53, security M1): the start response may only show GitHub's device page and a short code.
describe("loginStartResponseSchema (E3, L53)", () => {
  const start = {
    handle: "test-handle-1",
    userCode: "WDJB-MJHT",
    verificationUri: "https://github.com/login/device",
    expiresIn: 900,
    interval: 5,
  };

  it("accepts https://github.com/login/device and a code like WDJB-MJHT", () => {
    expect(loginStartResponseSchema.safeParse(start).success).toBe(true);
  });

  it.each([
    ["another host", { verificationUri: "https://evil.example/login/device" }],
    ["a look-alike host", { verificationUri: "https://github.com.evil.example/login/device" }],
    ["userinfo", { verificationUri: "https://github.com@evil.example/login/device" }],
    ["http", { verificationUri: "http://github.com/login/device" }],
    [
      "control characters in the URI",
      { verificationUri: "https://github.com/login/device\u001b[2J" },
    ],
    ["a newline in the URI", { verificationUri: "https://github.com/login/device\nSpoof" }],
    ["control characters in the code", { userCode: "WDJB\u001b[2J" }],
    ["a newline in the code", { userCode: "WDJB\nMJHT" }],
    ["lowercase letters in the code", { userCode: "wdjb-mjht" }],
    ["a space in the code", { userCode: "WDJB MJHT" }],
    ["an empty code", { userCode: "" }],
  ])("refuses %s", (_n, patch) => {
    expect(loginStartResponseSchema.safeParse({ ...start, ...patch }).success).toBe(false);
  });
});
