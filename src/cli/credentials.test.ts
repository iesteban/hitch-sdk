import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCredentials, loadErrors, type Scratch, scratch } from "../../test/fixtures/cli-api";

const PROD = "https://app.hitchhub.org/api";
const STAGING = "https://app.example.com/api";

let s: Scratch;
afterEach(() => s?.remove());

const mode = (path: string) => statSync(path).mode & 0o777;

describe("the credentials file (S12, L32)", () => {
  it("is $XDG_CONFIG_HOME/hitch/credentials.json when XDG_CONFIG_HOME is absolute", async () => {
    s = scratch();
    const { credentialsFile } = await loadCredentials();
    const xdg = join(s.dir, "xdg");

    expect(credentialsFile(s.env({ XDG_CONFIG_HOME: xdg }), "linux")).toBe(
      join(xdg, "hitch", "credentials.json"),
    );
  });

  it("ignores a relative XDG_CONFIG_HOME and uses $HOME/.config/hitch", async () => {
    s = scratch();
    const { credentialsFile } = await loadCredentials();

    expect(credentialsFile(s.env({ XDG_CONFIG_HOME: "relative/dir" }), "linux")).toBe(
      join(s.home, ".config", "hitch", "credentials.json"),
    );
  });

  it("uses $HOME/.config/hitch on macOS too", async () => {
    s = scratch();
    const { credentialsFile } = await loadCredentials();

    expect(credentialsFile(s.env(), "darwin")).toBe(
      join(s.home, ".config", "hitch", "credentials.json"),
    );
  });

  it("uses %APPDATA%\\hitch on Windows", async () => {
    s = scratch();
    const { credentialsFile } = await loadCredentials();
    const file = credentialsFile(s.env({ APPDATA: "C:\\Users\\dev\\AppData\\Roaming" }), "win32");

    expect(file.replaceAll("\\", "/")).toBe("C:/Users/dev/AppData/Roaming/hitch/credentials.json");
  });

  it('stores { "version": 1, "tokens": { "<API URL>": "<token>" } }, folder 0700, file 0600', async () => {
    s = scratch();
    const { storeToken, credentialsFile } = await loadCredentials();
    const env = s.env({ XDG_CONFIG_HOME: join(s.dir, "xdg") });

    storeToken(env, STAGING, "test-token-1");

    const file = credentialsFile(env);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      version: 1,
      tokens: { [STAGING]: "test-token-1" },
    });
    expect(mode(join(file, ".."))).toBe(0o700);
    expect(mode(file)).toBe(0o600);
  });

  it("keeps the other API URLs' tokens when it stores one", async () => {
    s = scratch();
    const { storeToken, readStoredToken } = await loadCredentials();
    const env = s.env();

    storeToken(env, PROD, "test-prod");
    storeToken(env, STAGING, "test-staging");

    expect(readStoredToken(env, PROD)).toBe("test-prod");
    expect(readStoredToken(env, STAGING)).toBe("test-staging");
  });

  it("resets the file to 0600 after a write, even if it existed with a wider mode", async () => {
    s = scratch();
    const { storeToken, credentialsFile } = await loadCredentials();
    const env = s.env();
    storeToken(env, PROD, "test-prod");
    const file = credentialsFile(env);
    chmodSync(file, 0o644);

    storeToken(env, PROD, "test-prod-2");

    expect(mode(file)).toBe(0o600);
  });

  it("never returns a staging token for production", async () => {
    s = scratch();
    const { storeToken, readStoredToken } = await loadCredentials();
    const env = s.env();
    storeToken(env, STAGING, "test-staging");

    expect(readStoredToken(env, PROD)).toBeUndefined();
  });

  it("returns undefined when there is no file", async () => {
    s = scratch();
    const { readStoredToken, credentialsFile } = await loadCredentials();
    const env = s.env();

    expect(readStoredToken(env, PROD)).toBeUndefined();
    expect(existsSync(credentialsFile(env))).toBe(false);
  });

  it.each([
    ["not JSON", "{ nope"],
    ["another version", JSON.stringify({ version: 2, tokens: {} })],
    ["tokens that aren't strings", JSON.stringify({ version: 1, tokens: { x: 1 } })],
    ["an array", "[]"],
  ])(
    "fails naming the file and saying to run hitch login when it is %s",
    async (_name, content) => {
      s = scratch();
      const { readStoredToken, credentialsFile } = await loadCredentials();
      const { CliError } = await loadErrors();
      const env = s.env();
      const file = credentialsFile(env);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, content);

      let thrown: unknown;
      try {
        readStoredToken(env, PROD);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(CliError);
      expect((thrown as Error).message).toContain(file);
      expect((thrown as Error).message).toContain("hitch login");
    },
  );
});

/** What `fn` throws, or undefined. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("the credentials file, rewriting and folder mode (L39 C3, C4)", () => {
  it.each([
    ["not JSON", "{ nope"],
    ["another version", JSON.stringify({ version: 2, tokens: {} })],
  ])(
    "storeToken rewrites a file that is %s: valid shape, 0600, readable again",
    async (_n, content) => {
      s = scratch();
      const { storeToken, readStoredToken, credentialsFile } = await loadCredentials();
      const env = s.env();
      const file = credentialsFile(env);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, content);
      chmodSync(file, 0o644);

      storeToken(env, PROD, "test-new");

      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
        version: 1,
        tokens: { [PROD]: "test-new" },
      });
      expect(mode(file)).toBe(0o600);
      expect(readStoredToken(env, PROD)).toBe("test-new");
    },
  );

  it("sets the hitch folder back to 0700 when it existed with a wider mode", async () => {
    s = scratch();
    const { storeToken, credentialsFile } = await loadCredentials();
    const env = s.env();
    const dir = join(credentialsFile(env), "..");
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o755);

    storeToken(env, PROD, "test-prod");

    expect(mode(dir)).toBe(0o700);
  });
});

describe("the config folder (L39 C6, C8)", () => {
  const cannotFind = "can't find a config folder";

  it("with no HOME, USERPROFILE or XDG_CONFIG_HOME fails saying it can't find a config folder and naming HOME", async () => {
    const { credentialsFile } = await loadCredentials();
    const { CliError } = await loadErrors();

    const thrown = thrownBy(() => credentialsFile({}, "linux"));

    expect(thrown).toBeInstanceOf(CliError);
    expect((thrown as Error).message).toContain(cannotFind);
    expect((thrown as Error).message).toContain("HOME");
  });

  it.each([
    ["a relative HOME", { HOME: "relative/home" }],
    ["a relative USERPROFILE", { USERPROFILE: "relative\\home" }],
    ["an empty HOME and a relative USERPROFILE", { HOME: "", USERPROFILE: "home" }],
  ])("%s is refused as no config folder", async (_n, env) => {
    const { credentialsFile } = await loadCredentials();
    const { CliError } = await loadErrors();

    const thrown = thrownBy(() => credentialsFile(env, "linux"));

    expect(thrown).toBeInstanceOf(CliError);
    expect((thrown as Error).message).toContain(cannotFind);
  });

  it("ignores APPDATA off Windows", async () => {
    s = scratch();
    const { credentialsFile } = await loadCredentials();

    expect(credentialsFile(s.env({ APPDATA: "/somewhere/else" }), "linux")).toBe(
      join(s.home, ".config", "hitch", "credentials.json"),
    );
  });

  it("ignores a relative APPDATA on Windows and falls back to USERPROFILE", async () => {
    const { credentialsFile } = await loadCredentials();

    const file = credentialsFile(
      { APPDATA: "Roaming", USERPROFILE: "C:\\Users\\dev" },
      "win32",
    ).replaceAll("\\", "/");

    expect(file).toContain("C:/Users/dev");
    expect(file).not.toContain("Roaming");
  });

  it("on Windows with no usable folder the error names APPDATA", async () => {
    const { credentialsFile } = await loadCredentials();
    const { CliError } = await loadErrors();

    for (const env of [{}, { APPDATA: "Roaming" }]) {
      const thrown = thrownBy(() => credentialsFile(env, "win32"));

      expect(thrown).toBeInstanceOf(CliError);
      expect((thrown as Error).message).toContain(cannotFind);
      expect((thrown as Error).message).toContain("APPDATA");
    }
  });
});

describe("an unreadable credentials file (L39 C7)", () => {
  it("a folder where the file should be (EISDIR) is a CliError naming the file and what to do", async () => {
    s = scratch();
    const { readStoredToken, credentialsFile } = await loadCredentials();
    const { CliError } = await loadErrors();
    const env = s.env();
    const file = credentialsFile(env);
    mkdirSync(file, { recursive: true });

    const thrown = thrownBy(() => readStoredToken(env, PROD));

    expect(thrown).toBeInstanceOf(CliError);
    expect((thrown as Error).message).toContain(file);
    expect((thrown as Error).message).toMatch(/permission|remove|delete|hitch login/i);
  });

  it("a file the user can't read (EACCES) is a CliError naming the file and what to do", async () => {
    s = scratch();
    const { readStoredToken, credentialsFile } = await loadCredentials();
    const { CliError } = await loadErrors();
    const env = s.env();
    const file = credentialsFile(env);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, JSON.stringify({ version: 1, tokens: {} }));
    chmodSync(file, 0o000);
    // Root reads any file: there is nothing to refuse, so there is nothing to assert.
    const unreadable = thrownBy(() => readFileSync(file, "utf8")) !== undefined;

    if (unreadable) {
      const thrown = thrownBy(() => readStoredToken(env, PROD));

      expect(thrown).toBeInstanceOf(CliError);
      expect((thrown as Error).message).toContain(file);
      expect((thrown as Error).message).toMatch(/permission|remove|delete|chmod|hitch login/i);
    }
    chmodSync(file, 0o600);
  });
});

// Native review of cd7d929 (L42): storeToken rewrites a file whose content is invalid, but never
// replaces one it can't read, which may hold other tokens.
describe("storeToken and an unreadable credentials file", () => {
  it("refuses to replace a folder where the file should be (EISDIR), leaving it in place", async () => {
    s = scratch();
    const { storeToken, credentialsFile } = await loadCredentials();
    const { CliError } = await loadErrors();
    const env = s.env();
    const file = credentialsFile(env);
    mkdirSync(join(file, "inside"), { recursive: true });

    const thrown = thrownBy(() => storeToken(env, PROD, "new-token"));

    expect(thrown).toBeInstanceOf(CliError);
    expect((thrown as Error).message).toContain(file);
    expect(statSync(file).isDirectory()).toBe(true);
    expect(existsSync(join(file, "inside"))).toBe(true);
    expect(readdirSync(join(file, "..")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

describe("writing the credentials file safely (L39 C9)", () => {
  it("never writes through a symlink planted where the temp file goes", async () => {
    s = scratch();
    const { storeToken, credentialsFile } = await loadCredentials();
    const env = s.env();
    const file = credentialsFile(env);
    mkdirSync(join(file, ".."), { recursive: true });
    const victim = join(s.dir, "victim.txt");
    writeFileSync(victim, "keep me");
    // The temp name is the implementer's choice; this plants the one a pid-based name would use.
    for (const name of [`${file}.${process.pid}.tmp`, `${file}.tmp`]) symlinkSync(victim, name);

    thrownBy(() => storeToken(env, PROD, "test-prod"));

    expect(readFileSync(victim, "utf8")).toBe("keep me");
  });

  it("leaves no temp file behind when the write fails", async () => {
    s = scratch();
    const { storeToken, credentialsFile } = await loadCredentials();
    const env = s.env();
    const file = credentialsFile(env);
    // A non-empty folder where the file goes: the final rename can't succeed.
    mkdirSync(join(file, "inner"), { recursive: true });

    const thrown = thrownBy(() => storeToken(env, PROD, "test-prod"));

    expect(thrown).toBeInstanceOf(Error);
    expect(readdirSync(join(file, "..")).sort()).toEqual(["credentials.json"]);
  });

  it.each([
    ["empty", ""],
    ["a newline", "test\nvalue"],
    ["a NUL", "test\u0000value"],
    ["a non-ASCII letter", "t\u00e9st-value"],
  ])("storeToken refuses a token with %s and keeps the stored one", async (_n, token) => {
    s = scratch();
    const { storeToken, readStoredToken } = await loadCredentials();
    const { CliError } = await loadErrors();
    const env = s.env();
    storeToken(env, PROD, "test-kept");

    const thrown = thrownBy(() => storeToken(env, PROD, token));

    expect(thrown).toBeInstanceOf(CliError);
    expect((thrown as Error).message).not.toContain(token || "\u0001");
    expect(readStoredToken(env, PROD)).toBe("test-kept");
  });

  it.each([
    ["an empty token", ""],
    ["a token with a newline", "test\nvalue"],
    ["a token with a non-ASCII letter", "t\u00e9st-value"],
  ])(
    "a file with %s is invalid: it names the file and says to run hitch login",
    async (_n, token) => {
      s = scratch();
      const { readStoredToken, credentialsFile } = await loadCredentials();
      const { CliError } = await loadErrors();
      const env = s.env();
      const file = credentialsFile(env);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, JSON.stringify({ version: 1, tokens: { [PROD]: token } }));

      const thrown = thrownBy(() => readStoredToken(env, PROD));

      expect(thrown).toBeInstanceOf(CliError);
      expect((thrown as Error).message).toContain(file);
      expect((thrown as Error).message).toContain("hitch login");
    },
  );
});
