import { describe, expect, it } from "vitest";
import { loadApiUrl, loadErrors } from "../../test/fixtures/cli-api";

describe("the API URL (S12)", () => {
  it("defaults to https://app.hitchhub.org/api", async () => {
    const { resolveApiUrl } = await loadApiUrl();

    expect(resolveApiUrl({})).toBe("https://app.hitchhub.org/api");
  });

  it("HITCH_API_URL overrides the default", async () => {
    const { resolveApiUrl } = await loadApiUrl();

    expect(resolveApiUrl({ HITCH_API_URL: "https://app.example.com/api" })).toBe(
      "https://app.example.com/api",
    );
  });

  it("drops a trailing slash", async () => {
    const { resolveApiUrl } = await loadApiUrl();

    expect(resolveApiUrl({ HITCH_API_URL: "https://app.example.com/api/" })).toBe(
      "https://app.example.com/api",
    );
  });

  it.each(["http://localhost:8787/api", "http://127.0.0.1:8787/api", "http://[::1]:8787/api"])(
    "accepts http: on loopback: %s",
    async (url) => {
      const { resolveApiUrl } = await loadApiUrl();

      expect(resolveApiUrl({ HITCH_API_URL: url })).toBe(url);
    },
  );

  it.each([
    "http://example.com/api",
    "http://localhost.evil.com/api",
    "http://127.0.0.1.evil.com/api",
    "ftp://app.example.com/api",
    "app.example.com/api",
    "not a url",
  ])("refuses %s, naming HITCH_API_URL", async (url) => {
    const { resolveApiUrl } = await loadApiUrl();
    const { CliError } = await loadErrors();

    let thrown: unknown;
    try {
      resolveApiUrl({ HITCH_API_URL: url });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CliError);
    expect((thrown as Error).message).toContain("HITCH_API_URL");
  });

  // L39 C5: the result is the credentials key, so it is one stable string per server.
  it.each([
    ["HTTPS://App.Example.COM/api", "https://app.example.com/api"],
    ["https://app.example.com:443/api", "https://app.example.com/api"],
    ["http://LOCALHOST:80/api", "http://localhost/api"],
    ["https://app.example.com/api///", "https://app.example.com/api"],
    ["https://app.example.com/", "https://app.example.com"],
    ["https://app.example.com", "https://app.example.com"],
  ])("normalizes %s to origin + path without trailing slashes: %s", async (raw, expected) => {
    const { resolveApiUrl } = await loadApiUrl();

    expect(resolveApiUrl({ HITCH_API_URL: raw })).toBe(expected);
  });

  it.each([
    ["a username", "https://test-user@app.example.com/api"],
    ["a username and password", "https://test-user:test-pass-secret@app.example.com/api"],
    ["only a password", "https://:test-pass-secret@app.example.com/api"],
    ["user info on loopback", "http://test-user:test-pass-secret@localhost:8787/api"],
    ["user info on a refused scheme", "http://test-user:test-pass-secret@example.com/api"],
    ["a query", "https://app.example.com/api?token=1"],
    ["a hash", "https://app.example.com/api#section"],
  ])(
    "refuses a URL with %s, naming HITCH_API_URL and never echoing the user info",
    async (_n, url) => {
      const { resolveApiUrl } = await loadApiUrl();
      const { CliError } = await loadErrors();

      let thrown: unknown;
      try {
        resolveApiUrl({ HITCH_API_URL: url });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(CliError);
      const message = (thrown as Error).message;
      expect(message).toContain("HITCH_API_URL");
      expect(message).not.toContain("test-user");
      expect(message).not.toContain("test-pass-secret");
    },
  );
});
